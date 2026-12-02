'use strict';
/* v550 宠物素材库的主进程接线（specs/pet-library.md §6 / §10；inject-main.cjs 的 pet-library 段）：
 * 冷启动装配真实 pet-library.cjs（临时库根）、请求经 deliverPluginRequest 回执、模块缺席回 kind:"unavailable"、
 * 能力旗标 petLibrary 只在模块已加载时为 true（VM 切片沙箱里没有模块级绑定也不得抛错）、
 * pollPluginRequests 按 pet-lib-/pet-config- 前缀分发且不打扰既有动作、热换/退出/窗口销毁三处生命周期接线在场。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { sliceInject, getInjectSlice } = require('./helpers/overlay-extract.cjs');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = readFileSync(path.join(ROOT, 'inject-main.cjs'), 'utf8');
const HOST_PAGE = 'file:///fixture/resources/app.asar/index.html';
const plain = (x) => JSON.parse(JSON.stringify(x));
const PET_SEGMENT = sliceInject('function petPush(wc, msg) {', '/* 目标发现独立于 DB 事件', { inclusiveEnd: false });
const settle = () => new Promise((r) => setTimeout(r, 30));

/* 装配段沙箱：真实 pet-library.cjs（库根指到临时目录）+ 回执/推送记录器 */
function bootPetSegment(tmp, opts = {}) {
  const deliveries = [], pushes = [], logs = [];
  const wc = { id: 7, isDestroyed: () => false, executeJavaScript: (js) => { pushes.push(js); return Promise.resolve(true); } };
  const real = require(path.join(ROOT, 'pet-library.cjs'));
  const sandbox = {
    Promise, JSON, Object, Array, String, Number, Boolean, Math, Date, Error, Map, Set,
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) }) },
    dialog: { showOpenDialog: async () => ({ canceled: true }) },
    BrowserWindow: function BrowserWindow() { },
    isMainWindowState: () => true,
    isLocalHostPage: () => true,
    loadedHashes: {},
    LOG: (...a) => { logs.push(a.map(String).join(' ')); },
    deliverPluginRequest: (w, requestId, result) => { deliveries.push({ requestId, result: plain(result) }); return Promise.resolve(true); },
    require: (id) => {
      if (id !== './pet-library.cjs') throw new Error('unexpected require: ' + id);
      if (opts.moduleMissing) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { createPetLibraryDefault: (o) => real.createPetLibraryDefault(Object.assign({ root: tmp }, o)) };
    },
    __deliveries: deliveries, __pushes: pushes, __logs: logs, __wc: wc, __real: real,
  };
  vm.createContext(sandbox);
  vm.runInContext(PET_SEGMENT, sandbox);
  return { sandbox, deliveries, pushes, logs, wc };
}

test('pet library: cold boot assembles the real module; list/config replies go through deliverPluginRequest', { timeout: 15000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-wire-'));
  try {
    const h = bootPetSegment(tmp);
    assert.equal(h.logs.length, 0, 'no assembly error is logged');
    assert.equal(typeof h.sandbox.petLibrary, 'object');
    const st = h.sandbox.petLibrary.status();
    assert.equal(st.protocol, 1);
    h.sandbox.handlePetLibraryRequest({ action: 'pet-lib-list', requestId: 'r-list' }, h.wc);
    h.sandbox.handlePetLibraryRequest({ action: 'pet-config-get', requestId: 'r-cfg' }, h.wc);
    h.sandbox.handlePetLibraryRequest({ action: 'pet-config-set', requestId: 'r-bad', expectedRevision: 0, patch: { nope: 1 } }, h.wc);
    h.sandbox.handlePetLibraryRequest({ action: 'pet-lib-bogus', requestId: 'r-unk' }, h.wc);
    await settle();
    const byId = Object.fromEntries(h.deliveries.map((d) => [d.requestId, d.result]));
    assert.deepEqual(Object.keys(byId).sort(), ['r-bad', 'r-cfg', 'r-list', 'r-unk']);
    assert.equal(byId['r-list'].ok, true);
    assert.equal(byId['r-list'].protocol, 1);
    assert.deepEqual(byId['r-list'].packages, [], 'fresh library root is empty');
    assert.deepEqual([byId['r-list'].caps.maxVisible, byId['r-list'].caps.maxPackages, byId['r-list'].caps.maxTotalBytes], [8, 50, 134217728]);
    assert.deepEqual(byId['r-cfg'].config, { schemaVersion: 1, revision: 0, enabledCustomIds: [], placement: 'composer', lookEnabled: true, hoverEnabled: true, radius: 220, scalePercent: 100, freePositions: {} });
    assert.deepEqual([byId['r-bad'].ok, byId['r-bad'].error], [false, 'invalid'], 'unknown config keys are rejected by the module');
    assert.deepEqual([byId['r-unk'].ok, byId['r-unk'].kind, byId['r-unk'].error], [false, 'unsupported', 'unsupported']);
    // 库根落在我们给 injected root 的临时目录里，默认根（~/.zcode/zusage-pets）不被触碰
    assert.equal(fs.existsSync(path.join(tmp, 'config.json')), true, 'config lives under the injected root');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('pet library: module missing → unavailable reply, no throw, logged once; later assembly succeeds', { timeout: 15000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-wire-'));
  try {
    const h = bootPetSegment(tmp, { moduleMissing: true });
    assert.equal(h.sandbox.petLibrary, null);
    assert.equal(h.logs.length, 1);
    assert.match(h.logs[0], /pet library unavailable/);
    h.sandbox.handlePetLibraryRequest({ action: 'pet-lib-list', requestId: 'u1' }, h.wc);
    await settle();
    assert.deepEqual(h.deliveries.map((d) => [d.requestId, d.result.ok, d.result.kind, d.result.error]), [['u1', false, 'unavailable', 'restart required']]);
    // 模块文件随后补齐：再调 initPetLibrary 即装配成功（热换轮询的补齐路径同款）
    const ok = bootPetSegment(tmp);
    assert.equal(typeof ok.sandbox.petLibrary, 'object');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('pet library: a throwing handler is contained — logged, generic io_error reply, process keeps running', { timeout: 10000 }, async () => {
  const deliveries = [], logs = [];
  const sandbox = {
    Promise, LOG: (...a) => { logs.push(a.map(String).join(' ')); },
    deliverPluginRequest: (w, requestId, result) => { deliveries.push({ requestId, result: plain(result) }); },
  };
  vm.createContext(sandbox);
  vm.runInContext(PET_SEGMENT.replace('initPetLibrary();\n', '') + '\npetLibrary = { handle: function () { throw new Error("boom secret-detail"); } };', sandbox);
  sandbox.handlePetLibraryRequest({ action: 'pet-lib-list', requestId: 'x1' }, { id: 1 });
  await settle();
  assert.deepEqual(deliveries, [{ requestId: 'x1', result: { ok: false, error: 'io_error' } }], 'generic error only: no internals leak to the renderer');
  assert.equal(logs.length, 1);
  assert.match(logs[0], /pet library request failed/);
});

test('pet library: pushPluginState carries petLibrary:true only while the module is loaded; sandbox without the binding stays false', () => {
  const psSlice = getInjectSlice('pushPluginState');
  const run = (extra) => {
    const pushed = [];
    vm.runInNewContext(psSlice + '\npushPluginState(wc, { supported: true });', Object.assign({
      wc: { isDestroyed: () => false, executeJavaScript: (js) => { pushed.push(js); return Promise.resolve(); } },
      isMainWindowState: () => true, isLocalHostPage: () => true,
      readCfgCached: () => ({}), pythonArgv: () => ({ exe: 'python3', pre: [], source: 'stub', epoch: 0 }), quotaEnabled: () => true, resetBadgeEnabled: () => true, enhanceEnabled: () => true,
      suggestEnabled: () => true, insightsEntryEnabled: () => true,
      enhanceProviderView: () => ({ available: false, version: 1, revision: 0, mode: 'default', keyConfigured: false }),
      enhanceContextView: () => ({ capability: 0, readable: true, enabled: false, turns: 3, maxChars: 12000, allowFallback: false, revision: '0000000000000000', grantCount: 0 }),
      mobileEnabled: () => false, quotaClient: null, enginePatcher: null,
      quotaDetailPrefs: () => ({ tool: true, mcp: false, local: true }),
    }, extra || {}));
    return JSON.parse(pushed[0].slice(pushed[0].indexOf('(') + 1, -1)).petLibrary;
  };
  assert.equal(run({ petLibrary: { handle() {} } }), true, 'module loaded → true');
  assert.equal(run({ petLibrary: null }), false, 'module missing → false');
  assert.equal(run(), false, 'no binding at all (old slice sandbox / old loader) → false, never a ReferenceError');
  // 非主窗口/非本地页不推送（petPush 与 pushPluginState 共用同一道门）
  const pushes = [];
  const petOnly = sliceInject('function petPush(wc, msg) {', 'function initPetLibrary() {', { inclusiveEnd: false });
  const secondary = { isDestroyed: () => false, executeJavaScript: (js) => { pushes.push('secondary:' + js); return Promise.resolve(true); } };
  const destroyed = { isDestroyed: () => true, executeJavaScript: () => { pushes.push('never'); return Promise.resolve(true); } };
  const mainWin = { isDestroyed: () => false, executeJavaScript: (js) => { pushes.push(js); return Promise.resolve(true); } };
  const remotePage = { isDestroyed: () => false, executeJavaScript: (js) => { pushes.push('remote:' + js); return Promise.resolve(true); } };
  vm.runInNewContext(petOnly + '\nvoid petPush(secondary, { protocol: 1 }); void petPush(destroyed, { protocol: 1 }); void petPush(mainWin, { protocol: 1, kind: "view" }); void petPush(remotePage, { protocol: 1 });', {
    secondary, destroyed, mainWin, remotePage,
    isMainWindowState: (w) => w === mainWin || w === remotePage, isLocalHostPage: (w) => w !== remotePage,
  });
  assert.equal(pushes.length, 1, 'only trusted main windows on the local host page receive pushes');
  assert.match(pushes[0], /window\.__zusagePetLib && window\.__zusagePetLib\(\{"protocol":1,"kind":"view"\}\)/);
});

test('pet library: pollPluginRequests routes pet-lib-/pet-config- prefixes without disturbing existing actions', async () => {
  const slice = getInjectSlice('pollPluginRequests');
  assert.ok(slice.indexOf('req.action.indexOf("pet-lib-") === 0 || req.action.indexOf("pet-config-") === 0') > 0, 'pet prefix branch must live in the dispatcher');
  const petRouted = [], quotaRouted = [], deliveries = [];
  const wc = { isDestroyed: () => false, getURL: () => HOST_PAGE, executeJavaScript: async () => [
    { action: 'pet-lib-list', requestId: 'p-1' },
    { action: 'quota-detail-caps', requestId: 'qd-1' },
    { action: 'pet-config-set', requestId: 'p-3', expectedRevision: 0, patch: {} },
    { action: 'pet-lib-list' },                       // 无 requestId 无处投递：不进 pet 分支
    { action: 'petlib-list', requestId: 'np' },       // 形近前缀不算（必须带连字符）
    { action: 'pet-lib-cancel', requestId: 'p-2', taskId: 't' },
  ] };
  vm.runInNewContext(slice + '\npollPluginRequests();', {
    path, console: { log: () => {} }, process: { platform: process.platform, resourcesPath: '/fixture/resources' },
    fileURLToPath: require('url').fileURLToPath, webContents: { getAllWebContents: () => [wc] },
    isMainWindowState: () => true,
    handlePetLibraryRequest: (r) => { petRouted.push(r); return Promise.resolve(); },
    handleQuotaDetailRequest: (r) => { quotaRouted.push(r); return Promise.resolve(); },
    deliverPluginRequest: (w, id, result) => { deliveries.push({ id, result }); },
    LOG: () => {}, pluginRequestBusy: false, pluginUpdater: null, setTimeout, clearTimeout, Promise, Array, String, JSON,
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(petRouted.map((r) => r.requestId), ['p-1', 'p-3', 'p-2'], 'pet actions route by requestId');
  assert.deepEqual(quotaRouted.map((r) => r.requestId), ['qd-1'], 'quota-detail routing does not regress');
  assert.deepEqual(deliveries.map((d) => [d.id, d.result.error]), [['np', 'unknown action: petlib-list']], 'look-alike prefix falls through to the generic unknown-action reply');
});

test('pet library: hot swap, quit and window-destroy hooks are wired; module is a registered hot module and fingerprint target', () => {
  assert.ok(/const HOT_MAIN_MODULES = \[[^\]]*"pet-library\.cjs"/.test(SOURCE), 'HOT_MAIN_MODULES lists pet-library.cjs');
  assert.ok(SOURCE.indexOf('if (changed.includes("pet-library.cjs")) {') > 0 && SOURCE.indexOf('ok["pet-library.cjs"] = !!initPetLibrary();') > 0, 'hot swap rebuilds the pet library');
  const hot = SOURCE.slice(SOURCE.indexOf('const HOT_MAIN_MODULES'), SOURCE.indexOf('const HOT_MAIN_MODULES') + 20000);
  assert.ok(hot.indexOf('purge("pet-library.cjs");') > 0, 'hot swap clears the require cache entry');
  const destroyHook = SOURCE.slice(SOURCE.indexOf('wc.on("destroyed", () => {'), SOURCE.indexOf('wc.on("did-start-navigation"'));
  assert.ok(destroyHook.indexOf('petLibrary.cancelByWc(wc.id)') > 0, 'window destroy cancels this window\'s tasks and tokens');
  const quitFn = sliceInject('function disposePluginOnQuit(', '\n}\n', { inclusiveEnd: true });
  assert.ok(quitFn.indexOf('petLibrary.disposeAll()') > 0, 'quit disposes the library');
  assert.ok(SOURCE.indexOf('if (typeof module === "object" && module && module.exports) {') > 0);
  const seam = SOURCE.slice(SOURCE.indexOf('module.exports.__zusageTest = {'));
  assert.ok(seam.indexOf('initPetLibrary, petLibraryState:') > 0, 'test seam exposes assembly and status');
});
