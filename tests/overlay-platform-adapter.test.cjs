/* 平台适配接线集成回归（statusbar-cross-platform-architecture.md（git 历史） A 阶段）：
 * 用本次源码现场组装两端脚本——桌面 overlay 由 src/overlay 分片拼接，手机脚本由 src/mobile
 * 分片拼接并内嵌同一份桌面源码；不读根目录构建产物。夹具的脚本节点在执行内嵌代码期间
 * 挂 document.currentScript（模拟合规脚本管理器）；真实远控页面的函数传递方式仍按待验证
 * 接线处理，实机验收前不宣称该路径已验证。 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const OVERLAY_DIR = path.join(__dirname, '..', 'src', 'overlay');
const MOBILE_DIR = path.join(__dirname, '..', 'src', 'mobile');

const desktopSource = fs.readdirSync(OVERLAY_DIR).filter(name => /^\d\d-.*\.js$/.test(name)).sort()
  .map(name => fs.readFileSync(path.join(OVERLAY_DIR, name), 'utf8')).join('')
  .replace(/\}\)\(\);\s*$/, () => 'window.__testQuotaFeature = function () { return { enabled: state.quotaEnabled, reset: state.resetBadge, sources: state.quotaSources }; }; window.__testQuotaRequest = pluginRequest; window.__testQuotaReport = reportQuotaSelections; window.__testEnhanceFeature = function () { return state.enhanceEnabled; }; window.__testSuggestFeature = function () { return state.suggestEnabled; }; window.__testSupportsPromptEnhance = function () { return zuFeatureEnabled("promptEnhance"); }; window.__testEnhanceRequest = pluginRequest; window.__testEnginePatch = function () { return state.enginePatch; }; window.__testFeatureState = function () { return { ctxEnh: state.ctxEnh, ctxBkd: state.ctxBkd, ctxCpt: state.ctxCpt }; }; window.__testRequestHostAction = requestHostAction; window.__testOpenHelpUrl = openHelpUrl; window.__testOpenProjectFolder = openProjFolder; window.__testSavePrefs = function (lang, theme) { state.lang = lang; persist(); setBarTheme(theme); }; window.__testRateLine = function () { return state.rateLine; }; window.__testFeatureClearHidden = function (id) { return zuFeatureClearHidden(id); }; window.__testRestartNotice = function () { return state.restartNotice; }; window.__testMobileRelay = function () { return { enabled: state.mobileRelayEnabled, supported: state.mobileRelaySupported }; }; })();');
/* 与 scripts/build_mobile_userscript.py 同语义的占位符替换。JS 的 String.replace 字符串
 * 替换会展开 $&/$' 等特殊序列，而桌面源码里就有 '$&' 字面量（07 分片速率提醒）——必须用
 * 函数式替换（Python str.replace 无 $ 语义，两端等价的前提是这里不用模式替换）。转义差异：
 * 构建只把 </ 转成 <\/，这里把全部 < 转成 \u003c——JSON 解码等价、字节不同，本测试只执行
 * 内嵌代码不做逐字节比对，逐字节一致性由 test_mobile_userscript_build.py 守护。 */
const mobileSource = fs.readdirSync(MOBILE_DIR).filter(name => /^\d\d-.*\.js$/.test(name)).sort()
  .map(name => fs.readFileSync(path.join(MOBILE_DIR, name), 'utf8')).join('')
  .replace('var DEBUG_BUILD = __ZM_DEBUG__;', () => 'var DEBUG_BUILD = false;')
  .replace('var OVERLAY_CODE = __ZM_OVERLAY_SOURCE__;',
    () => 'var OVERLAY_CODE = ' + JSON.stringify(desktopSource).replace(/</g, '\\u003c') + ';');

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.style = {};
    this.style.setProperty = (k, v) => { this.style[k] = v; };
    this.listeners = new Map(); this.classes = new Set();
    this.classList = { contains: k => this.classes.has(k), add: k => this.classes.add(k), remove: k => this.classes.delete(k),
      toggle: (k, on) => { if (on) this.classes.add(k); else this.classes.delete(k); } };
    this.textContent = ''; this.innerHTML = ''; this.isConnected = true;
  }
  setAttribute(k, v) { this.dataset[k] = String(v); }
  removeAttribute(k) { delete this.dataset[k]; }
  getAttribute(k) { return this.dataset[k] ?? null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.dataset, k); }
  addEventListener(type, fn) { const a = this.listeners.get(type) || []; a.push(fn); this.listeners.set(type, a); }
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) || []).filter(f => f !== fn)); }
  emit(type, extra = {}) { for (const fn of [...(this.listeners.get(type) || [])]) fn.call(this, { currentTarget: this, target: this, ...extra }); }
  appendChild(el) {
    if (el.parentElement || el.parentNode) this.removeChild(el);
    this.children.push(el); el.parentElement = this; el.parentNode = this; el.isConnected = true;
    /* 模拟合规脚本管理器：内嵌代码同步执行期间 document.currentScript 指向本节点。
     * stripAdapter=页面隔离导致节点属性不可读；overrideAdapter=新代 loader 交付未知契约。 */
    if (el.tagName === 'SCRIPT' && context && currentDocument) {
      const previous = currentDocument.currentScript;
      if (harnessOptions.stripAdapter && el.__zusagePlatformApi) delete el.__zusagePlatformApi;
      if (harnessOptions.overrideAdapter) el.__zusagePlatformApi = harnessOptions.overrideAdapter;
      currentDocument.currentScript = el;
      try { vm.runInContext(el.textContent, context, { filename: 'embedded-overlay.js' }); }
      finally { currentDocument.currentScript = previous; }
    }
    return el;
  }
  removeChild(el) { this.children = this.children.filter(c => c !== el); el.parentElement = null; el.parentNode = null; el.isConnected = false; }
  remove() { if (this.parentElement) this.parentElement.removeChild(this); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  contains(el) { return el === this || this.children.some(e => e.contains(el)); }
  closest() { return null; }
  getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; }
  getElementById() { return null; }
}

let harnessOptions = {};
let context = null;
let currentDocument = null;

function harness({ stored = {}, desktop = false, noBody = false, readyState = 'complete',
  stripAdapter = false, overrideAdapter = null, initialSysmonWant = false, initialPluginState = null } = {}) {
  harnessOptions = { stripAdapter, overrideAdapter };
  const storage = new Map(Object.entries(stored));
  let timerId = 0;
  const timers = new Map(), frames = new Map(), observers = [];
  const body = new Element('body'), root = new Element('html'), head = new Element('head');
  const document = new Element();
  currentDocument = document;
  Object.assign(document, { body: noBody ? null : body, documentElement: root, head, readyState, currentScript: null,
    createElement: tag => new Element(tag) });
  const pageListeners = new Map(), opened = [];
  class WS extends Element {
    static OPEN = 1;
    constructor(url) { super(); this._url = url; this.readyState = 1; this.sent = []; }
    get url() { return this._url; }
    send(data) { const cfg = JSON.parse(data).payload?.zuCfg; if (cfg) this.sent.push(cfg); }
    close() { this.readyState = 3; this.emit('close'); }
  }
  class Worker { constructor(url) { this.url = url; } }
  const sandbox = {
    document, Element, console: { info() {}, warn() {}, error() {} },
    location: { href: desktop ? 'file:///fixture' : 'https://zcode.z.ai/remote/', reload() {} },
    localStorage: { getItem: key => storage.has(key) ? storage.get(key) : null, setItem: (key, value) => storage.set(key, String(value)),
      removeItem: key => storage.delete(key) },
    addEventListener(type, fn) { const a = pageListeners.get(type) || []; a.push(fn); pageListeners.set(type, a); },
    removeEventListener(type, fn) { pageListeners.set(type, (pageListeners.get(type) || []).filter(f => f !== fn)); },
    emit(type, extra) { for (const fn of [...(pageListeners.get(type) || [])]) fn.call(this, { currentTarget: this, target: this, ...(extra || {}) }); },
    atob: text => Buffer.from(text, 'base64').toString('binary'),
    performance: { now: () => 0 },
    getComputedStyle: el => ({ borderTopWidth: '1px', backgroundColor: 'black', opacity: el.style.opacity ?? '1', display: el.style.display ?? 'block', visibility: el.style.visibility ?? 'visible' }),
    setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms, interval: false }); return timerId; },
    clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { timers.set(++timerId, { fn, ms, interval: true }); return timerId; },
    clearInterval: n => timers.delete(n),
    requestAnimationFrame: fn => { frames.set(++timerId, fn); return timerId; },
    cancelAnimationFrame: n => frames.delete(n),
    MutationObserver: class { constructor(fn) { this.fn = fn; this.connected = false; observers.push(this); } observe() { this.connected = true; } disconnect() { this.connected = false; } },
    WebSocket: WS, Worker, SharedWorker: Worker, URL,
    open(url, target, features) { opened.push({ url, target, features }); return {}; },
    __zusageSysmonWant: initialSysmonWant,
    __zusagePluginState: initialPluginState,
    fetch() { throw new Error('network code download forbidden'); },
    innerHeight: 800, innerWidth: 1000,
  };
  sandbox.window = sandbox;
  context = vm.createContext(sandbox);
  /* 与 mobile-userscript-behavior.test.cjs 同款尾部注入：暴露 readOverlayPrefs 供上行契约断言。 */
  const code = desktop ? desktopSource
    : mobileSource.replace(/\}\)\(\);\s*$/, () => 'window.__testPrefs = readOverlayPrefs; window.__testNoteDownlink = noteDownlink; })();');
  vm.runInContext(code, context, { filename: desktop ? 'desktop-overlay.js' : 'mobile-shards.js' });
  return {
    sandbox, document, body, head, storage, timers, opened,
    fireDomReady() { document.emit('DOMContentLoaded'); },
    pageHide() { sandbox.emit('pagehide'); },
    pageShow(persisted) { sandbox.emit('pageshow', { persisted }); },
  };
}

const FEATURE_KEY = 'zusage3.featureEnabled.manageRelayPush';

test('saved mobile display preferences send once to capable sockets and wait for a new handshake on resume', async () => {
  const h = harness();
  const win = h.sandbox;
  const a = new win.WebSocket('wss://zcode.z.ai/api/v1/remote/ws2');
  const b = new win.WebSocket('wss://zcode.z.ai/api/v1/remote/ws2');
  const ping = '{"type":"ping"}', cap = cfgGen => ({ zuUpCap: 2, cfgGen });
  a.send(ping); b.send(ping);

  win.__testSavePrefs('en', 'pill');
  await Promise.resolve();
  assert.deepEqual(a.sent, []);
  win.__testNoteDownlink(cap(0), a);
  assert.equal(a.sent[0].prefs.lang, 'en');
  win.__testSavePrefs('zh', 'compact');
  await Promise.resolve();
  assert.deepEqual(a.sent.map(config => config.gen), [1, 2]);
  assert.deepEqual(Object.keys(a.sent[1].prefs).sort(), ['cnNum', 'forceKmb', 'just', 'lang', 'show', 'theme']);
  assert.equal(a.sent[1].prefs.lang, 'zh');
  assert.equal(a.sent[1].prefs.theme, 'compact');
  win.__testSavePrefs('zh', 'compact');
  await Promise.resolve();
  assert.equal(a.sent.length, 2);

  win.__testSavePrefs('en', 'default');
  h.pageHide();
  h.pageShow(true);
  await Promise.resolve();
  a.send(ping); b.send(ping);
  assert.equal(a.sent.length, 2);
  assert.deepEqual(b.sent, []);
  win.__testNoteDownlink(cap(2), a);
  assert.equal(a.sent[2].gen, 3);
  assert.equal(a.sent[2].prefs.theme, 'default');
  assert.deepEqual(b.sent, []);
});

test('mobile closes prompt enhancement locally and blocks enhancement, history and model-pull requests', () => {
  const h = harness({ stored: { 'zusage3.featureEnabled.promptEnhance': '1' } });
  const win = h.sandbox.window;
  assert.equal(h.storage.get('zusage3.featureEnabled.promptEnhance'), '0', 'hidden prompt enhancement is persisted locally');
  assert.equal(win.__testEnhanceFeature(), false, 'enhancement is disabled before UI initialization');
  assert.deepEqual(JSON.parse(JSON.stringify(win.__testFeatureState())), { ctxEnh: 0, ctxBkd: 0, ctxCpt: 0 },
    'native context and compaction display preferences are closed before rendering');
  /* v544/v545 审查修复：nativeContext / compactAction 已有本地开关键（zusage3.ctxEnh/ctxBkd/ctxCpt），
   * 隐藏只沿原键落盘，不再重复写 featureEnabled 专属键——否则恢复支持后专属键会把开关永久锁死。 */
  assert.equal(h.storage.get('zusage3.featureEnabled.nativeContext'), undefined,
    'native context keeps its own key and never writes the hidden-feature key');
  assert.equal(h.storage.get('zusage3.featureEnabled.compactAction'), undefined,
    'compaction keeps its own key and never writes the hidden-feature key');
  assert.equal(h.storage.get('zusage3.featureEnabled.openProjectFolder'), '0', 'openProjectFolder records the local hidden-feature value');
  assert.equal(h.storage.get('zusage3.ctxEnh'), '0');
  assert.equal(h.storage.get('zusage3.ctxBkd'), '0');
  assert.equal(h.storage.get('zusage3.ctxCpt'), '0');
  /* 旧/桌面插件状态广播不得覆盖本端隐藏决定：增强与建议提示词在本端关闭。 */
  win.__zusagePluginUpdate({ enhanceEnabled: true, suggestEnabled: true, rateLine: true,
    enhanceProvider: { available: true, mode: 'default' } });
  assert.equal(win.__testEnhanceFeature(), false, 'a late desktop broadcast cannot re-enable enhancement');
  assert.equal(win.__zusagePluginState.enhanceEnabled, undefined, 'enhancement fields are stripped from the cached plugin-state projection');
  assert.equal(win.__testRequestHostAction('nativeContext', 'open-ext-view', { viewId: 'context' }), '',
    'unsupported desktop action is not enqueued');
  let folderOpens = 0;
  win.zcode = { openInFileManager() { folderOpens++; } };
  win.__testOpenProjectFolder('/fixture');
  assert.equal(folderOpens, 0, 'hidden local-folder action never calls the host bridge');
  assert.equal(win.__testOpenHelpUrl('http://example.test'), false, 'non-HTTPS help links are rejected');
  assert.equal(win.__testOpenHelpUrl('https://example.test/help'), true, 'approved HTTPS help links remain available');
  assert.deepEqual(h.opened[0], { url: 'https://example.test/help', target: '_blank', features: 'noopener' });
  const actions = ['enhance', 'enhance-provider-save', 'enhance-provider-list', 'enhance-provider-models',
    'enhance-history-add', 'enhance-history-list', 'enhance-history-clear', 'enhance-history-delete',
    'prompt-enhance', 'prompt-enhance-v2', 'prompt-enhance-cancel', 'model-pull-list', 'model-pull-fetch',
    'model-pull-probe', 'model-pull-apply'];
  for (const action of actions) assert.equal(win.__testEnhanceRequest(action), '', action + ' is rejected before enqueue');
  assert.equal(win.__zusagePluginRequests.some(request => actions.includes(request.action)), false,
    'no enhancement, history or model-pull action reaches the desktop queue');
  /* 回答统计行：广播的 rateLine 不能把本端隐藏的决定翻回开。 */
  assert.equal(win.__testRateLine(), false, 'a late desktop broadcast cannot re-enable the reply stats line');
});

test('a feature restored to support can be enabled again by the user (the hidden marker is cleared)', () => {
  /* v544/v545 审查修复：恢复支持后，用户在设置里打开开关必须清掉 featureEnabled 关闭标记，
   * 否则 UI 渲染（只看 supportsFeature）与事件处理（看 zuFeatureEnabled）不一致，开关永远点不开。 */
  const stored = {};
  for (const id of ['turnStatsLine', 'planQuota', 'promptEnhance', 'pluginUpdates']) stored['zusage3.featureEnabled.' + id] = '0';
  /* 平台已把 turnStatsLine 重新登记为支持：读回关闭态（rateLine 保持关），标记清除后才放行 */
  const restored = { apiVersion: 1, functions: {
    supportsFeature: id => id === 'mobileScriptLink' || id === 'turnStatsLine',
    prepareFrame: d => d, selectView: () => null,
    publishPaneDemand() {}, startLiveSpeed: () => () => {}, onDisplayPrefsChanged() {},
  } };
  const h = harness({ stored, overrideAdapter: restored });
  const win = h.sandbox.window;
  assert.equal(win.__testRateLine(), false, 'the read-back keeps the reply stats line closed on recovery');
  win.__zusagePluginUpdate({ rateLine: true });
  assert.equal(win.__testRateLine(), false, 'a broadcast cannot bypass the read-back while the marker is still set');
  for (const id of ['turnStatsLine', 'planQuota', 'promptEnhance', 'pluginUpdates']) {
    win.__testFeatureClearHidden(id);
    assert.equal(h.storage.has('zusage3.featureEnabled.' + id), false, id + ': clearing removes the marker key');
  }
  /* 广播入口对「内容未变」的帧按序列化去重早退，所以用一帧不同的真值验证门已放行
   * （产品路径上用户打开开关走 change 处理器的乐观更新，不依赖广播重放）。 */
  win.__zusagePluginUpdate({ rateLine: true, feedbackVersion: 1 });
  assert.equal(win.__testRateLine(), true, 'once the user has enabled it, the real value flows again');
  win.__testFeatureClearHidden('nativeContext');
  assert.equal(h.storage.has('zusage3.featureEnabled.nativeContext'), false, 'clearing an own-key feature is a no-op');
});

test('every marker-based feature can be unlocked after the platform restores support, and a same-shape broadcast is not swallowed', () => {
  /* v545 审查修复：6 项专属键功能逐项且分单字段覆盖「隐藏态收广播 → 清标记 → 再收同形广播真值必须流入」，
   * 避免合并帧中某一个字段被剥离掩盖另一个字段漏剥（例如 suggestEnabled/enhanceContext/restartNotice）。 */
  const base = { apiVersion: 1, functions: {
    prepareFrame: d => d, selectView: () => null,
    publishPaneDemand() {}, startLiveSpeed: () => () => {}, onDisplayPrefsChanged() {},
  } };
  const cases = [
    { id: 'turnStatsLine', label: 'turnStatsLine.rateLine', frame: { rateLine: true }, read: win => win.__testRateLine(), hidden: false, open: true },
    { id: 'promptEnhance', label: 'promptEnhance.enhanceEnabled', frame: { enhanceEnabled: true }, read: win => win.__testEnhanceFeature(), hidden: false, open: true },
    { id: 'promptEnhance', label: 'promptEnhance.suggestEnabled', frame: { suggestEnabled: true }, read: win => win.__testSuggestFeature(), hidden: false, open: true },
    { id: 'promptEnhance', label: 'promptEnhance.enhanceContext', frame: { enhanceContext: { capability: 1, readable: true, enabled: true } },
      read: win => !!(win.__zusagePluginState && win.__zusagePluginState.enhanceContext && win.__zusagePluginState.enhanceContext.enabled), hidden: false, open: true },
    { id: 'pluginUpdates', label: 'pluginUpdates.restartNotice', frame: { restartNotice: true }, read: win => win.__testRestartNotice(), hidden: false, open: true },
    { id: 'pluginUpdates', label: 'pluginUpdates.secondaryFields',
      frame: { supported: true, auto: true, phase: 'current', channel: 'release', markerAt: 12345, skipped: ['overlay.js'] },
      read: win => ({
        auto: !!(win.__zusagePluginState && win.__zusagePluginState.auto),
        channel: (win.__zusagePluginState && win.__zusagePluginState.channel) || '',
        markerAt: (win.__zusagePluginState && win.__zusagePluginState.markerAt) || 0,
        skipped: (win.__zusagePluginState && win.__zusagePluginState.skipped) || [],
      }),
      hidden: { auto: false, channel: '', markerAt: 0, skipped: [] },
      open: { auto: true, channel: 'release', markerAt: 12345, skipped: ['overlay.js'] } },
    { id: 'planQuota', label: 'planQuota.quotaEnabled', frame: { quotaEnabled: true, resetBadgeEnabled: true }, read: win => win.__testQuotaFeature().enabled, hidden: false, open: true },
    { id: 'autoCompactThreshold', label: 'autoCompactThreshold.enginePatch', frame: { enginePatch: { enabled: true, state: 'applied' } }, read: win => !!win.__testEnginePatch(), hidden: false, open: true },
    { id: 'manageRelayPush', label: 'manageRelayPush.mobileRelayEnabled', frame: { mobileRelayEnabled: true, mobileRelaySupported: true }, read: win => win.__testMobileRelay().enabled, hidden: false, open: true },
  ];
  for (const c of cases) {
    const stored = {}; stored['zusage3.featureEnabled.' + c.id] = '0';
    const restored = { apiVersion: 1, functions: Object.assign({}, base.functions, {
      supportsFeature: id => id === 'mobileScriptLink' || id === c.id }) };
    const h = harness({ stored, overrideAdapter: restored });
    const win = h.sandbox.window;
    assert.equal(win.__zusageDiag.platBind, undefined, c.label + ': a restored adapter binds cleanly');
    /* 隐藏态收广播：内存保持关，缓存投影必须是收敛后的 */
    win.__zusagePluginUpdate(c.frame);
    assert.deepEqual(JSON.parse(JSON.stringify(c.read(win))), c.hidden, c.label + ': the broadcast cannot bypass the read-back');
    /* 解锁：清掉专属键 */
    win.__testFeatureClearHidden(c.id);
    assert.equal(h.storage.has('zusage3.featureEnabled.' + c.id), false, c.label + ': the marker key is removed');
    /* 再收同形真值广播：必须流入，不能被去重早退吞掉 */
    win.__zusagePluginUpdate(c.frame);
    assert.deepEqual(JSON.parse(JSON.stringify(c.read(win))), c.open, c.label + ': the same-shape broadcast flows after unlocking');
  }
});

test('unsupported platforms keep blocking marker-based requests while restored platforms pass them once unlocked', () => {
  /* v545：pluginRequest 层保持 fail-closed——平台不支持一律拒；平台恢复支持但专属键未清仍拒；
   * 每次拒绝都带 done 回调且同时断言队列长度不增长（防止不传回调时 pluginRequest 放行入队也返回 "" 的假绿）。 */
  const base = { prepareFrame: d => d, selectView: () => null, publishPaneDemand() {}, startLiveSpeed: () => () => {}, onDisplayPrefsChanged() {} };
  const actionList = [
    ['planQuota', 'quota-refresh'],
    ['pluginUpdates', 'check'],
    ['promptEnhance', 'prompt-enhance'],
    ['promptEnhance', 'suggest'],
    ['autoCompactThreshold', 'autocompact-patch'],
    ['turnStatsLine', 'rate-line'],
    ['manageRelayPush', 'mobile-relay'],
  ];
  for (const [id, action] of actionList) {
    const unsupported = harness({ overrideAdapter: { apiVersion: 1, functions: Object.assign({}, base, { supportsFeature: sid => sid === 'mobileScriptLink' }) } });
    const uWin = unsupported.sandbox.window;
    const uBefore = uWin.__zusagePluginRequests.length;
    assert.equal(uWin.__testQuotaRequest(action, {}, () => {}), '', id + '/' + action + ': unsupported platform rejects the request');
    assert.equal(uWin.__zusagePluginRequests.length, uBefore, id + '/' + action + ': unsupported platform never enqueues');
    const stored = {}; stored['zusage3.featureEnabled.' + id] = '0';
    const restored = harness({ stored, overrideAdapter: { apiVersion: 1, functions: Object.assign({}, base, { supportsFeature: sid => sid === 'mobileScriptLink' || sid === id }) } });
    const win = restored.sandbox.window;
    const rBefore = win.__zusagePluginRequests.length;
    assert.equal(win.__testQuotaRequest(action, {}, () => {}), '', id + '/' + action + ': restored but still locked rejects the request');
    assert.equal(win.__zusagePluginRequests.length, rBefore, id + '/' + action + ': locked platform never enqueues');
    win.__testFeatureClearHidden(id);
    const reqId = win.__testQuotaRequest(action, {}, () => {});
    assert.ok(reqId, id + '/' + action + ': unlocked request returns a requestId');
    assert.equal(win.__zusagePluginRequests.length, rBefore + 1, id + '/' + action + ': unlocked request is enqueued');
    assert.equal(win.__zusagePluginRequests[win.__zusagePluginRequests.length - 1].action, action);
  }
  /* systemStatus 门控：resmon-* 与 sysmon-refresh 在不支持平台拦截，在支持平台放行 */
  const noSys = harness({ overrideAdapter: { apiVersion: 1, functions: Object.assign({}, base, { supportsFeature: sid => sid === 'mobileScriptLink' }) } });
  const nsWin = noSys.sandbox.window;
  const nsBefore = nsWin.__zusagePluginRequests.length;
  for (const act of ['resmon-caps', 'sysmon-refresh']) {
    assert.equal(nsWin.__testQuotaRequest(act, {}, () => {}), '', act + ': blocked when systemStatus is unsupported');
  }
  assert.equal(nsWin.__zusagePluginRequests.length, nsBefore, 'blocked systemStatus requests never reach the queue');
  const yesSys = harness({ overrideAdapter: { apiVersion: 1, functions: Object.assign({}, base, { supportsFeature: sid => sid === 'mobileScriptLink' || sid === 'systemStatus' }) } });
  const ysWin = yesSys.sandbox.window;
  const ysBefore = ysWin.__zusagePluginRequests.length;
  for (const act of ['resmon-caps', 'sysmon-refresh']) {
    assert.ok(ysWin.__testQuotaRequest(act, {}, () => {}), act + ': allowed when systemStatus is supported');
  }
  assert.equal(ysWin.__zusagePluginRequests.length, ysBefore + 2);
});

test('only desktop queues engine threshold changes and accepts engine state', () => {
  const enginePatch = { enabled: true, state: 'applied', config: { thresholdPercent: 80 } };
  for (const desktop of [false, true]) {
    const h = harness({ desktop, initialPluginState: { enginePatch } });
    const win = h.sandbox;
    assert.equal(h.storage.get('zusage3.featureEnabled.autoCompactThreshold'), desktop ? undefined : '0');
    assert.equal(win.__testEnginePatch(), desktop ? enginePatch : null);
    const updated = { ...enginePatch, enabled: false };
    win.__zusagePluginUpdate({ enginePatch: updated });
    assert.equal(win.__testEnginePatch(), desktop ? updated : null);
    const queuedBeforeChanges = win.__zusagePluginRequests.length;
    for (const action of ['autocompact-patch', 'autocompact-config']) {
      assert.equal(Boolean(win.__testEnhanceRequest(action, {}, () => {})), desktop);
    }
    assert.deepEqual(Array.from(win.__zusagePluginRequests.slice(queuedBeforeChanges), request => request.action),
      desktop ? ['autocompact-patch', 'autocompact-config'] : []);
  }
});

test('desktop injection binds the local platform implementation and never writes the hidden-feature key', () => {
  const h = harness({ desktop: true });
  assert.equal(h.sandbox.window.__zusageOverlay, true, 'the desktop injection activates directly');
  assert.equal(typeof h.sandbox.window.__zusageUpdate, 'function');
  assert.equal(h.sandbox.window.__zusageGen, 1, 'exactly one active consumer');
  assert.equal(h.sandbox.window.__zusageDiag.platBind, undefined, 'the desktop path never consults the script node');
  assert.equal(h.document.currentScript, null, 'executeJavaScript-style injection has no script node');
  assert.equal(h.storage.has(FEATURE_KEY), false, 'a supported platform must not persist hidden-feature off values');
  assert.equal(h.storage.has('zusage3.featureEnabled.promptEnhance'), false, 'desktop never writes the mobile-only enhancement suppression key');
  assert.equal(h.sandbox.window.__testSupportsPromptEnhance(), true, 'desktop registers prompt enhancement as supported');
  assert.deepEqual(JSON.parse(JSON.stringify(h.sandbox.window.__testFeatureState())), { ctxEnh: 1, ctxBkd: 1, ctxCpt: 1 },
    'desktop context and compaction preferences keep their defaults');
  assert.equal(h.storage.has('zusage3.featureEnabled.openProjectFolder'), false, 'desktop does not persist local folder suppression');
  assert.ok(h.sandbox.window.__testEnhanceRequest('prompt-enhance', {}, function () {}), 'desktop enhancement requests keep their normal queue path');
  assert.ok(h.sandbox.window.__testRequestHostAction('nativeContext', 'open-ext-view', {}, function () {}),
    'desktop host actions keep their allowed queue path');
  let folderOpens = 0;
  h.sandbox.window.zcode = { openInFileManager() { folderOpens++; } };
  h.sandbox.window.__testOpenProjectFolder('/fixture');
  assert.equal(folderOpens, 1, 'desktop local-folder action remains supported');
});

test('mobile assembly delivers the generation functions through the script node and the real overlay consumes them', () => {
  const h = harness();
  const sandbox = h.sandbox;
  assert.equal(sandbox.window.__zusageOverlay, true, 'the embedded desktop overlay boots from document-start');
  assert.equal(sandbox.window.__zusageGen, 1, 'exactly one active consumer after the first activation');
  assert.equal(sandbox.window.__zusageDiag.platBind, undefined, 'a valid adapter binds without diagnostics');
  assert.equal(h.storage.get(FEATURE_KEY), '0', 'the mobile off value is normalized and persisted');
  const show = JSON.parse(h.storage.get('zusage3.show'));
  assert.equal(show.git, 0, 'Git display is normalized off in local preferences');
  assert.notEqual(show.sysmon, 1, 'sysmon display is not enabled in local preferences');
  assert.equal(sandbox.window.__zusagePluginState.mobileRelayEnabled, false);
  assert.equal(sandbox.window.__zusageDiag.spdFrame !== undefined, true, 'the initial waiting frame flows through the mobile branch');
  assert.equal(h.head.children.length, 0, 'the inline script node is removed after execution');
  assert.equal(sandbox.window.__zusageMobileMode, true, 'the page mode marker stays for this generation');
});

test('mobile activation waits for the body on document-start and keeps one consumer after bfcache resume', () => {
  const h = harness({ noBody: true, readyState: 'loading' });
  assert.equal(h.sandbox.window.__zusageOverlay, undefined, 'no overlay before a root node exists');
  h.document.body = h.body;   // 宿主 DOM 就绪：与真实页面一样先有根节点再触发 DOMContentLoaded
  h.fireDomReady();
  assert.equal(h.sandbox.window.__zusageOverlay, true, 'activation completes once the body exists');
  assert.equal(h.storage.get(FEATURE_KEY), '0');
  h.pageHide();
  assert.equal(h.sandbox.window.__zusageOverlay, false, 'pagehide suspends the consumer and disposes the overlay');
  assert.equal(h.sandbox.window.__zusageMobileMode, undefined, 'suspend restores the page mode marker');
  h.pageShow(true);
  assert.equal(h.sandbox.window.__zusageOverlay, true, 'bfcache resume reinstalls the same embedded overlay');
  assert.equal(h.sandbox.window.__zusageGen, 2, 'the second generation replaces the first');
  assert.equal(h.storage.get(FEATURE_KEY), '0', 'the persisted off value survives the resume');
});

test('a missing or version-mismatched adapter binds fail-closed without the preference write', () => {
  /* C 阶段：必需清单五项逐一参数化——任一接口缺失都按同名 fail-closed 诊断并跳过偏好落盘。 */
  const partial = names => {
    const all = { supportsFeature: () => true, prepareFrame: d => d, selectView: () => null,
      publishPaneDemand() {}, startLiveSpeed: () => () => {}, onDisplayPrefsChanged() {} };
    for (const n of names) delete all[n];
    return { apiVersion: 1, functions: all };
  };
  for (const [label, options, expected] of [
    ['missing adapter', { stripAdapter: true }, 'no-adapter'],
    ['unknown api version', { overrideAdapter: { apiVersion: 999, functions: { supportsFeature: () => true } } }, 'api-version:999'],
    ['missing required functions', { overrideAdapter: { apiVersion: 1 } }, 'missing:supportsFeature'],
    ['missing prepareFrame', { overrideAdapter: partial(['prepareFrame']) }, 'missing:prepareFrame'],
    ['missing selectView', { overrideAdapter: partial(['selectView']) }, 'missing:selectView'],
    ['missing publishPaneDemand', { overrideAdapter: partial(['publishPaneDemand']) }, 'missing:publishPaneDemand'],
    ['missing startLiveSpeed', { overrideAdapter: partial(['startLiveSpeed']) }, 'missing:startLiveSpeed'],
    ['missing onDisplayPrefsChanged', { overrideAdapter: partial(['onDisplayPrefsChanged']) }, 'missing:onDisplayPrefsChanged'],
  ]) {
    const h = harness(options);
    const sandbox = h.sandbox;
    assert.equal(sandbox.window.__zusageOverlay, true, label + ': the overlay still boots for the waiting path');
    assert.equal(sandbox.window.__zusageDiag.platBind, expected, label + ': the binding failure is diagnosed');
    assert.equal(sandbox.window.__zusageDiag.spdFrame !== undefined, true, label + ': the waiting frame still flows');
    assert.equal(h.storage.has(FEATURE_KEY), false, label + ': a temporary loss is not a product hide; no off-value write');
    h.pageHide(); h.pageShow(true);
    assert.equal(h.storage.has(FEATURE_KEY), false, label + ': resume keeps skipping the preference write');
  }
});

test('the uplink preference frame keeps exactly the six display keys', () => {
  const h = harness();
  const prefs = h.sandbox.window.__testPrefs();
  assert.deepEqual(Object.keys(prefs).sort(), ['cnNum', 'forceKmb', 'just', 'lang', 'show', 'theme'],
    'zuCfg.prefs stays the six top-level display fields');
  assert.equal(JSON.stringify(prefs).includes('featureEnabled'), false,
    'the platform-specific feature key never joins the uplink frame');
});

test('mobile closes Git, sysmon and reply-stat features without publishing their prefs or requests', () => {
  const h = harness({
    stored: { 'zusage3.show': JSON.stringify({ git: 1, sysmon: 1, turn: 1, speed: 1 }) },
    initialSysmonWant: true,
  });
  const savedShow = JSON.parse(h.storage.get('zusage3.show'));
  assert.equal(savedShow.git, 0, 'Git visibility is normalized off locally');
  assert.equal(savedShow.sysmon, 0, 'sysmon visibility is normalized off locally');
  assert.equal(savedShow.speed, 1, 'unrelated display preferences are preserved');
  assert.equal(h.storage.get('zusage3.featureEnabled.turnStatsLine'), '0',
    'reply-stat suppression uses the platform-local feature key');

  const uplinkShow = JSON.parse(h.sandbox.window.__testPrefs().show);
  assert.equal(Object.hasOwn(uplinkShow, 'git'), false, 'Git preference is excluded from mobile uplink');
  assert.equal(Object.hasOwn(uplinkShow, 'sysmon'), false, 'sysmon preference is excluded from mobile uplink');
  const actions = h.sandbox.window.__zusagePluginRequests.map(request => request.action);
  assert.equal(h.sandbox.window.__zusagePluginRequests.filter(request =>
    request.action === 'sysmon-sub' && request.want === false).length, 1,
  'an existing sysmon subscription is revoked exactly once');
  assert.equal(actions.includes('sysmon-refresh'), false, 'mobile does not request sysmon refresh');
  assert.equal(actions.includes('git-refresh'), false, 'mobile does not request Git refresh');
  assert.equal(actions.includes('turn-text'), false, 'mobile does not request reply-stat text');
});

test('mobile closes plan quota locally and blocks automatic, manual, broadcast and teardown actions', () => {
  const h = harness({ stored: { 'zusage3.featureEnabled.planQuota': '1' }, initialPluginState: {
    quotaEnabled: true, resetBadgeEnabled: true, quotaSources: [{ id: 'qianwen', keyConfigured: true }],
  } });
  const win = h.sandbox.window;
  assert.equal(h.storage.get('zusage3.featureEnabled.planQuota'), '0', 'hidden quota feature is persisted locally');
  assert.equal(JSON.stringify(win.__testQuotaFeature()), JSON.stringify({ enabled: false, reset: false, sources: [] }),
    'first-frame quota projection is cleared even when the feature key was previously on');
  assert.equal(Object.hasOwn(win.__zusagePluginState, 'quotaSources'), false, 'initial plugin state is stripped before the first frame');
  assert.equal(h.storage.get('zusage3.featureEnabled.pluginUpdates'), '0', 'hidden plugin update feature is normalized locally');
  const before = win.__zusagePluginRequests.length;
  assert.equal(win.__testQuotaRequest('quota-refresh'), '', 'manual quota refresh is rejected before enqueue');
  for (const action of ['auto', 'restart-notice', 'check', 'update', 'relaunch', 'release-notes', 'release-notes-list']) {
    assert.equal(win.__testQuotaRequest(action), '', action + ' is rejected before enqueue on the mobile page');
  }
  assert.equal(win.__testQuotaRequest('quota-src-key', { id: 'qianwen', field: 'token', value: 'secret' }), '',
    'credential writes are rejected before request registration');
  win.__testQuotaReport();
  win.__zusagePluginUpdate({ quotaEnabled: true, resetBadgeEnabled: true,
    quotaSources: [{ id: 'qianwen', enabled: true, keyConfigured: true }] });
  assert.equal(JSON.stringify(win.__testQuotaFeature()), JSON.stringify({ enabled: false, reset: false, sources: [] }),
    'late desktop quota state cannot repopulate the mobile projection');
  assert.equal(Object.hasOwn(win.__zusagePluginState, 'quotaSources'), false, 'quota source details are stripped from the cached plugin-state projection');
  assert.equal(Object.hasOwn(win.__zusagePluginState, 'quotaEnabled'), false, 'quota toggle state is stripped from the cached plugin-state projection');
  h.pageHide();
  const actions = win.__zusagePluginRequests.slice(before).map(request => request.action);
  assert.equal(actions.some(action => /^quota(?:-|$)/.test(action)), false,
    'manual actions, auto provider reporting, and dispose cleanup produce no quota requests');
  assert.equal(Object.hasOwn(win.__testPrefs(), 'featureEnabled'), false, 'quota feature key is not part of display preferences');
});

test('desktop keeps existing Git and sysmon display preferences enabled', () => {
  const show = JSON.stringify({ git: 1, sysmon: 1, speed: 1 });
  const h = harness({ desktop: true, stored: { 'zusage3.show': show } });
  assert.equal(h.storage.get('zusage3.show'), show, 'the desktop stored display preferences are untouched');
  assert.equal(h.storage.has('zusage3.featureEnabled.turnStatsLine'), false,
    'desktop does not inherit the mobile-only suppression key');
  assert.equal(h.sandbox.window.__testQuotaFeature().enabled, true, 'desktop quota support retains its existing default-on state');
  assert.equal(h.storage.has('zusage3.featureEnabled.planQuota'), false, 'desktop does not persist the mobile-only quota suppression key');
});
