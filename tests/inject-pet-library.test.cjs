'use strict';
/* v554 宠物素材库的主进程接线（specs/pet-library.md §6 / §10；inject-main.cjs 的 pet-library 段）：
 * 冷启动装配真实 pet-library.cjs（临时库根）、请求经 deliverPluginRequest 回执、模块缺席回 kind:"unavailable"、
 * 能力旗标 petLibrary 只在模块已加载时为 true（VM 切片沙箱里没有模块级绑定也不得抛错）、
 * pollPluginRequests 按 pet-lib-/pet-config- 前缀分发且不打扰既有动作、热换/退出/窗口销毁三处生命周期接线在场、
 * 库/配置变更帧在装配处扇出到每个可信主窗口（远端页被 petPush 的门挡住）、主帧导航与本窗销毁同样作废在途任务。 */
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
/* 宿主页夹具：窗口 URL 与 resourcesPath 必须同盘、带盘符（同 tests/inject-quota-detail.test.cjs 的 FX 写法）——
 * 页门按 path.relative(resourcesPath, fileURLToPath(url)) 判内外，win32 下无盘符的 file:///fixture/… 解析成 UNC 路径，
 * 页门判「越出」后请求全被跳过（2026-12-02 Windows CI 实证：路由结果为空数组）。 */
const { pathToFileURL } = require('url');
const FX = process.platform === 'win32' ? path.resolve(path.sep, 'fixture') : '/fixture';
const HOST_PAGE = pathToFileURL(path.join(FX, 'resources', 'app.asar', 'index.html')).href;
const plain = (x) => JSON.parse(JSON.stringify(x));
const PET_SEGMENT = sliceInject('function petPush(wc, msg) {', '/* 目标发现独立于 DB 事件', { inclusiveEnd: false });
const settle = () => new Promise((r) => setTimeout(r, 30));
async function waitFor(fn, ms = 5000) {
  const t0 = Date.now();
  for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('waitFor timeout'); await settle(); }
}

/* 装配段沙箱：真实 pet-library.cjs（库根指到临时目录）+ 回执/推送记录器。
 * 两个可信主窗口（wc 7 / wc2 8）与一个远端页窗口（remote 9，isLocalHostPage 为 false）。
 * executeJavaScript 记录每条推送；WebP 解码请求（脚本含 createImageBitmap）返回窗口上的 decode 替身结果。 */
function bootPetSegment(tmp, opts = {}) {
  const deliveries = [], pushes = [], logs = [];
  const mkWc = (id) => {
    const w = { id, decode: null, isDestroyed: () => false, executeJavaScript: (js) => {
      if (js.indexOf('createImageBitmap(') > 0) return Promise.resolve(w.decode);
      pushes.push({ wc: w, js });
      return Promise.resolve(true);
    } };
    return w;
  };
  const wc = mkWc(7);
  const wc2 = mkWc(8);
  const remote = mkWc(9);
  const real = require(path.join(ROOT, 'pet-library.cjs'));
  const sandbox = {
    Promise, JSON, Object, Array, String, Number, Boolean, Math, Date, Error, Map, Set,
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) }) },
    dialog: { showOpenDialog: async () => (opts.pick ? { canceled: false, filePaths: [opts.pick] } : { canceled: true }) },
    BrowserWindow: Object.assign(function BrowserWindow() { }, { fromWebContents: (wc) => ({ id: wc.id }) }),
    webContents: { getAllWebContents: () => [wc, wc2, remote] },
    isMainWindowState: () => true,
    isLocalHostPage: (w) => w !== remote,
    loadedHashes: {},
    LOG: (...a) => { logs.push(a.map(String).join(' ')); },
    deliverPluginRequest: (w, requestId, result) => { deliveries.push({ requestId, result: plain(result) }); return Promise.resolve(true); },
    require: (id) => {
      if (id !== './pet-library.cjs') throw new Error('unexpected require: ' + id);
      if (opts.moduleMissing) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { createPetLibraryDefault: (o) => real.createPetLibraryDefault(Object.assign({ root: tmp, builtinSeed: false }, o)) };
    },
    __deliveries: deliveries, __pushes: pushes, __logs: logs, __wc: wc, __real: real,
  };
  vm.createContext(sandbox);
  vm.runInContext(PET_SEGMENT, sandbox);
  const byId = (id) => deliveries.filter((d) => d.requestId === id).pop();
  const frames = (w) => pushes.filter((p) => p.wc === w).map((p) => JSON.parse(p.js.slice(p.js.indexOf('(') + 1, p.js.lastIndexOf(')'))));
  return { sandbox, deliveries, pushes, logs, wc, wc2, remote, byId, frames };
}

/* 最小 stored 条目 ZIP（根布局两文件）与 VP8X+VP8L 图集头部（尺寸 1536×1872），只供装配接线用例 */
function storedZip(entries) {
  const crc = petMod.petZipCrc32;
  const parts = [], centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'latin1');
    const c = crc(e.data);
    const lh = Buffer.alloc(30 + name.length);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(c, 14);
    lh.writeUInt32LE(e.data.length, 18); lh.writeUInt32LE(e.data.length, 22); lh.writeUInt16LE(name.length, 26);
    name.copy(lh, 30);
    parts.push(lh, e.data);
    const ce = Buffer.alloc(46 + name.length);
    ce.writeUInt32LE(0x02014b50, 0); ce.writeUInt16LE(20, 6); ce.writeUInt32LE(c, 16);
    ce.writeUInt32LE(e.data.length, 20); ce.writeUInt32LE(e.data.length, 24); ce.writeUInt16LE(name.length, 28); ce.writeUInt32LE(offset, 42);
    name.copy(ce, 46);
    centrals.push(ce);
    offset += lh.length + e.data.length;
  }
  const cd = Buffer.concat(centrals);
  parts.push(cd);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  parts.push(eocd);
  return Buffer.concat(parts);
}
function vp8xWebp(width, height) {
  const payload = Buffer.alloc(10);
  payload[0] = 0x10;
  payload.writeUIntLE(width - 1, 4, 3);
  payload.writeUIntLE(height - 1, 7, 3);
  const bits = (width - 1) + ((height - 1) * 16384);
  const img = Buffer.from([0x2f, bits & 0xFF, (bits >>> 8) & 0xFF, (bits >>> 16) & 0xFF, (bits >>> 24) & 0xFF]);
  const chunk = (tag, len) => { const h = Buffer.alloc(8); h.write(tag, 0, 'latin1'); h.writeUInt32LE(len, 4); return h; };
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), chunk('VP8X', 10), payload, chunk('VP8L', img.length), img]);
  const out = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), body]);
  out.writeUInt32LE(body.length, 4);
  return out;
}
const petMod = require('./helpers/pet_load.cjs').loadPetLibrary();   // 测试收尾导出全部顶层绑定（含 petZipCrc32）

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
    assert.deepEqual([byId['r-list'].caps.maxVisible, byId['r-list'].caps.maxPackages, byId['r-list'].caps.maxTotalBytes], [16, 50, 134217728]);   // v557 起上限 16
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

test('pet library: install / remove / config-set frames fan out to every trusted window and never to a remote page', { timeout: 20000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-wire-'));
  const zipPath = path.join(tmp, 'local.zip');
  fs.writeFileSync(zipPath, storedZip([
    { name: 'pet.json', data: Buffer.from(JSON.stringify({ id: 'wiregirl', displayName: 'Wire Girl', spritesheetPath: 'spritesheet.webp', spriteVersionNumber: 1 })) },
    { name: 'spritesheet.webp', data: vp8xWebp(1536, 1872) },
  ]));
  try {
    const h = bootPetSegment(tmp, { pick: zipPath });
    h.wc.decode = { width: 1536, height: 1872 };   // 发起窗口渲染端的解码结果（宽高须与图集头部一致）
    assert.equal(h.sandbox.petLibrary.status().broadcast, true, 'assembly derives the fan-out from electron.webContents');
    // install（本地导入 → 安装）：view 帧两个可信窗口各一份
    h.sandbox.handlePetLibraryRequest({ action: 'pet-lib-import-local', requestId: 'imp' }, h.wc);
    const imp = (await waitFor(() => h.byId('imp'))).result;
    assert.equal(imp.ok, true, JSON.stringify(imp));
    h.sandbox.handlePetLibraryRequest({ action: 'pet-lib-install', requestId: 'ins', token: imp.plan.token }, h.wc);
    const ins = (await waitFor(() => h.byId('ins'))).result;
    assert.equal(ins.ok, true, JSON.stringify(ins));
    const ofKind = (w, kind) => h.frames(w).filter((f) => f.kind === kind);
    assert.deepEqual(ofKind(h.wc, 'view').map((f) => f.packages.map((p) => p.key)), [['local-wiregirl']], 'initiating window gets the view frame');
    assert.deepEqual(ofKind(h.wc2, 'view').map((f) => f.packages.map((p) => p.key)), [['local-wiregirl']], 'the other window gets the same view frame');
    assert.equal(h.frames(h.remote).length, 0, 'remote pages are gated by petPush');
    assert.ok(ofKind(h.wc, 'progress').length >= 1, 'progress frames go to the initiating window');
    assert.equal(ofKind(h.wc2, 'progress').length, 0, 'progress is never broadcast');
    // config-set（从窗口 2 发起）：config 帧两个窗口各一份
    h.sandbox.handlePetLibraryRequest({ action: 'pet-config-set', requestId: 'cfg', expectedRevision: 0, patch: { radius: 300 } }, h.wc2);
    const cfg = (await waitFor(() => h.byId('cfg'))).result;
    assert.equal(cfg.ok, true, JSON.stringify(cfg));
    assert.deepEqual([ofKind(h.wc, 'config').length, ofKind(h.wc2, 'config').length, ofKind(h.remote, 'config').length], [1, 1, 0]);
    assert.equal(ofKind(h.wc, 'config')[0].config.radius, 300);
    assert.equal(ofKind(h.wc, 'config')[0].revision, cfg.revision);
    // remove（从窗口 2 发起）：view + config 帧再次两个窗口各一份
    h.sandbox.handlePetLibraryRequest({ action: 'pet-lib-remove', requestId: 'rm', key: 'local-wiregirl', expectedRevision: ofKind(h.wc, 'view')[0].revision }, h.wc2);
    const rm = (await waitFor(() => h.byId('rm'))).result;
    assert.equal(rm.ok, true, JSON.stringify(rm));
    await settle();
    assert.deepEqual([ofKind(h.wc, 'view').length, ofKind(h.wc2, 'view').length], [2, 2]);
    assert.deepEqual(ofKind(h.wc, 'view')[1].packages, []);
    assert.deepEqual(ofKind(h.wc2, 'view')[1].packages, []);
    assert.deepEqual([ofKind(h.wc, 'config').length, ofKind(h.wc2, 'config').length], [2, 2]);
    assert.equal(h.frames(h.remote).length, 0, 'remote page still received nothing');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('pet library: a main-frame navigation cancels this window\'s in-flight pet work exactly like window destroy', () => {
  const start = SOURCE.indexOf('wc.on("did-start-navigation", (event, url, inPlace, isMainFrame) => {');
  assert.ok(start > 0);
  const end = SOURCE.indexOf('});', SOURCE.indexOf('syncQuotaProviders();', start)) + 3;   // 处理函数体末行之后才是 `});`
  let handler = null;
  const cancelled = [];
  vm.runInNewContext(SOURCE.slice(start, end) + '\nvoid 0;', {
    wc: { id: 42, on: (name, fn) => { assert.equal(name, 'did-start-navigation'); handler = fn; } },
    petLibrary: { cancelByWc: (id) => cancelled.push(id) },
    mobileTarget: null, mobileDiscovery: 0, revokeMobileTarget() {}, sentRevByWc: new Map(), invalidateWants() {},
    invalidateWindowPush() {},
    windowQuotaSelections: new Map(), syncQuotaProviders() {},
  });
  handler({}, 'file:///next', false, true);    // 主帧整页导航 → 作废
  handler({}, 'file:///next', true, true);     // 同页导航 → 不动
  handler({}, 'file:///frame', false, false);  // 子框架 → 不动
  assert.deepEqual(cancelled, [42]);
  // 模块缺席（旧 loader 混载）时同一段不抛错
  let handler2 = null;
  vm.runInNewContext(SOURCE.slice(start, end) + '\nvoid 0;', {
    wc: { id: 43, on: (name, fn) => { handler2 = fn; } },
    mobileTarget: null, sentRevByWc: new Map(), invalidateWants() {}, windowQuotaSelections: new Map(), syncQuotaProviders() {},
    invalidateWindowPush() {},
  });
  assert.doesNotThrow(() => handler2({}, 'file:///next', false, true));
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
      suggestEnabled: () => true, insightsEntryEnabled: () => true, healSecondJumpEnabled: () => false,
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
    path, console: { log: () => {} }, process: { platform: process.platform, resourcesPath: path.join(FX, 'resources') },
    fileURLToPath: require('url').fileURLToPath, webContents: { getAllWebContents: () => [wc] },
    isMainWindowState: () => true,
    handlePetLibraryRequest: (r) => { petRouted.push(r); return Promise.resolve(); },
    domainActionRoute: (action) => (action.indexOf("quota-detail-") === 0 ? ["quota-detail-", "quota-detail", {}, {}] : null),   // 域动作改走登记表：桩与内核同形
    domainInvoke: (group, method, args) => { quotaRouted.push(args[0]); return Promise.resolve(); },
    deliverPluginRequest: (w, id, result) => { deliveries.push({ id, result }); },
    LOG: () => {}, pluginRequestBusy: false, pluginUpdater: null, setTimeout, clearTimeout, Promise, Array, String, JSON,
  });
  // 分发经 executeJavaScript 的 Promise 链异步完成：等条件而不是掐固定 20ms（慢 runner 上 20ms 不够，
  // 2026-12-02 Windows CI 实测为空数组）
  for (let i = 0; i < 250 && petRouted.length < 3; i++) await new Promise((r) => setTimeout(r, 20));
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
