'use strict';
/* 05-perf-patch-registry 分片行为回归：身份校验 / 单层保证 / 写回复核 / 只还原自有引用 /
 * hostReplaced / generation 直通 / restoreAll / 外部冲突 fail-closed / 宿主验证门与均衡集合。
 * 每次装载把分片包进独立 IIFE（生产形态是外层 IIFE 的一次新调用，热重载=新闭包），
 * 断言只走 window.__zuPatchRegistry 门面（生产对外唯一出口）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

function loadRegistry(extra) {
  const sandbox = {
    window: null,
    document: { documentElement: { setAttribute() { }, getAttribute() { return null; }, removeAttribute() { } } },
    performance: { now: () => Date.now() },
    Date, console, Math, JSON, Promise, Error, Object, Array, String, Number,
    isFinite, parseInt, setTimeout, clearTimeout, setInterval, clearInterval,
    state: { show: { sysmon: 1 }, sysmonCfg: null },
    stale: () => false,
    FATAL: {},
    L: (zh) => zh,
  };
  sandbox.window = sandbox;
  Object.assign(sandbox, extra || {});
  vm.createContext(sandbox);
  new vm.Script('(function () {\n' + readOverlayPart('05-perf-patch-registry.js') + '\n})();', { filename: '05-perf-patch-registry.js' }).runInContext(sandbox);
  return { sb: sandbox, f: sandbox.window.__zuPatchRegistry };
}

function mkStore() {
  const listeners = [];
  const store = {
    subscribe(cb) { listeners.push(cb); return () => { const i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); }; },
    getState() { return {}; },
    loadOlder() { return Promise.resolve(); },
    _listeners: listeners,
  };
  return store;
}

function mkSpec(id, target, method, factoryCalls) {
  return {
    patchId: id, owner: 'test', target, method, kind: 'storeMethod',
    identityCheck: () => true,
    wrapperFactory: (orig) => {
      if (factoryCalls) factoryCalls.push(1);
      return function wrapped(...args) { return orig.apply(this, args); };
    },
  };
}

test('install：写回 + marker + 状态 applied；二次 install 复用不套两层', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const store = mkStore();
  const orig = store.subscribe;
  const factoryCalls = [];
  const r1 = f.install(mkSpec('throttle', store, 'subscribe', factoryCalls));
  assert.equal(r1.appliedState, 'applied');
  assert.notEqual(store.subscribe, orig);
  const wrapped1 = store.subscribe;
  const marker = store.__zuPatch_throttle;
  assert.ok(marker && marker.wrapped === wrapped1 && marker.orig === orig);
  const r2 = f.install(mkSpec('throttle', store, 'subscribe', factoryCalls));
  assert.equal(r2.appliedState, 'applied');
  assert.equal(store.subscribe, wrapped1, '复用：不重复包装');
  assert.equal(factoryCalls.length, 1, 'wrapperFactory 只在首装调用一次');
  assert.equal(store.__zuPatch_throttle, marker);
});

test('install：身份校验不过 → unverified，不写任何东西', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const store = mkStore();
  const orig = store.subscribe;
  const r = f.install({
    patchId: 'throttle', target: store, method: 'subscribe',
    identityCheck: () => false,
    wrapperFactory: (o) => function () { return o.apply(this, arguments); },
  });
  assert.equal(r.appliedState, 'unverified');
  assert.equal(r.reason, 'identity');
  assert.equal(store.subscribe, orig, '目标未被改动');
  assert.equal(store.__zuPatch_throttle, undefined, '未写 marker');
});

test('宿主验证门：未登记宿主 → unverified host-unverified；dev bypass 放行', () => {
  const { sb, f } = loadRegistry();
  const store = mkStore();
  const orig = store.subscribe;
  const r = f.install(mkSpec('throttle', store, 'subscribe'));
  assert.equal(r.appliedState, 'unverified');
  assert.equal(r.reason, 'host-unverified');
  assert.equal(store.subscribe, orig, '目标未被改动');
  assert.ok(store.__zuPatch_throttle === undefined);
  sb.window.__zuPatchDevBypass = true;
  const r2 = f.install(mkSpec('throttle', store, 'subscribe'));
  assert.equal(r2.appliedState, 'applied');
});

test('单层保证：另一补丁占用同目标同方法 → conflict layer-owned', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const store = mkStore();
  f.install(mkSpec('throttle', store, 'subscribe'));
  const wrapped = store.subscribe;
  const r = f.install(mkSpec('other', store, 'subscribe'));
  assert.equal(r.appliedState, 'conflict');
  assert.equal(r.reason, 'layer-owned:throttle');
  assert.equal(store.subscribe, wrapped, '外来请求未改动已有层');
});

test('外部包装 fail-closed：marker 在但方法被第三方换掉 → conflict external-wrapper', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const store = mkStore();
  const orig = store.subscribe;
  f.install(mkSpec('throttle', store, 'subscribe'));
  const foreign = function foreignWrap() { };
  store.subscribe = foreign;
  const r = f.install(mkSpec('throttle', store, 'subscribe'));
  assert.equal(r.appliedState, 'conflict');
  assert.equal(r.reason, 'external-wrapper');
  assert.equal(store.subscribe, foreign, '不在未知层上再包一层');
  assert.notEqual(store.subscribe, orig);
});

test('写回复核失败（frozen 属性）→ unverified writeback，原方法完好', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const store = mkStore();
  const orig = store.subscribe;
  Object.defineProperty(store, 'subscribe', { value: orig, writable: false, configurable: false });
  const r = f.install(mkSpec('throttle', store, 'subscribe'));
  assert.equal(r.appliedState, 'unverified');
  assert.equal(r.reason, 'writeback');
  assert.equal(store.subscribe, orig);
});

test('marker 写不进（sealed 对象）→ 回滚方法，unverified marker', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const store = mkStore();
  const orig = store.subscribe;
  Object.seal(store);
  const r = f.install(mkSpec('throttle', store, 'subscribe'));
  assert.equal(r.appliedState, 'unverified');
  assert.equal(r.reason, 'marker');
  assert.equal(store.subscribe, orig, '方法已回滚');
});

test('restore：hadOwn=true 写回原引用；hadOwn=false 删除自有属性恢复原型查找', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const store = mkStore();
  const orig = store.subscribe;
  f.install(mkSpec('throttle', store, 'subscribe'));
  const r = f.restore('throttle');
  assert.equal(r.appliedState, 'off');
  assert.equal(store.subscribe, orig);
  assert.equal(store.__zuPatch_throttle, undefined, 'marker 已清');

  const proto = { subscribe: function protoSub() { return 'proto'; } };
  const obj = Object.create(proto);
  obj.getState = () => { };
  f.install(mkSpec('throttle', obj, 'subscribe'));
  assert.equal(Object.prototype.hasOwnProperty.call(obj, 'subscribe'), true);
  f.restore('throttle');
  assert.equal(Object.prototype.hasOwnProperty.call(obj, 'subscribe'), false, '删除自有属性');
  assert.equal(obj.subscribe(), 'proto', '恢复原型查找');
});

test('hostReplaced：宿主换引用后还原保留宿主新实现，不覆盖回旧 orig', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const store = mkStore();
  const orig = store.subscribe;
  f.install(mkSpec('throttle', store, 'subscribe'));
  const hostNew = function hostNewImpl() { };
  store.subscribe = hostNew;
  const r = f.restore('throttle');
  assert.equal(r.appliedState, 'hostReplaced');
  assert.equal(r.reason, 'host-swapped');
  assert.equal(store.subscribe, hostNew, '保留宿主新实现');
  assert.notEqual(store.subscribe, orig);
  assert.equal(store.__zuPatch_throttle, undefined, 'marker 清掉');
});

test('generation 直通：还原/换代后旧包装引用放行到原方法，不叠加行为', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const store = mkStore();
  let origCalls = 0;
  store.loadOlder = function () { origCalls++; return 'orig'; };
  let innerCalled = 0;
  f.install({
    patchId: 'pace', target: store, method: 'loadOlder',
    identityCheck: () => true,
    wrapperFactory: (orig) => function () { innerCalled++; return orig.apply(this, arguments); },
  });
  const oldWrapped = store.loadOlder;
  assert.equal(oldWrapped(), 'orig');
  assert.equal(origCalls, 1);
  assert.equal(innerCalled, 1);
  const genBefore = f.gen();
  f.restore('pace');
  assert.ok(f.gen() > genBefore, 'restore 推进代际');
  assert.equal(store.loadOlder(), 'orig', '原方法已还原');
  assert.equal(oldWrapped(), 'orig', '旧闭包直通（仍交回原方法）');
  assert.equal(origCalls, 3, '还原后的直接调用 + 旧闭包直通各走一次原方法');
  assert.equal(innerCalled, 1, '内部包装不再执行');
});

test('restoreAll：全部还原 + marker 清空 + 状态 off 带原因', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const a = mkStore();
  const b = mkStore();
  const aOrig = a.subscribe;
  b.loadAllOlder = function () { };
  const bBefore = b.loadAllOlder;
  f.install(mkSpec('throttle', a, 'subscribe'));
  f.install(mkSpec('bigSession', b, 'loadAllOlder'));
  f.restoreAll('master-off');
  assert.equal(a.subscribe, aOrig);
  assert.equal(b.loadAllOlder, bBefore);
  assert.equal(a.__zuPatch_throttle, undefined);
  assert.equal(b.__zuPatch_bigSession, undefined);
  const st = f.status();
  const ids = st.map((e) => e.patchId);
  assert.ok(ids.indexOf('throttle') >= 0 && ids.indexOf('bigSession') >= 0);
  for (const e of st) {
    if (e.patchId === 'throttle' || e.patchId === 'bigSession') {
      assert.equal(e.appliedState, 'off');
      assert.equal(e.reason, 'master-off');
    }
  }
});

test('外部冲突：signals 非空 → 还原已装补丁 + deferred；空/null 清除；异常形状 fail-closed', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const store = mkStore();
  const orig = store.subscribe;
  f.install(mkSpec('throttle', store, 'subscribe'));
  const wrapped = store.subscribe;
  const res = f.external({ subscribeWrapped: true, loadAllWrapped: false });
  assert.equal(res.paused, true);
  const cf = f.conflict();
  assert.ok(cf && cf.since > 0);
  assert.equal(JSON.stringify(cf.signals), JSON.stringify(['subscribeWrapped']));
  assert.equal(store.subscribe, orig, '已装补丁被还原');
  const st = f.status().find((e) => e.patchId === 'throttle');
  assert.equal(st.appliedState, 'deferred');
  assert.equal(st.reason, 'external-conflict');
  // 冲突期间安装被拒
  const r2 = f.install(mkSpec('throttle', store, 'subscribe'));
  assert.equal(r2.appliedState, 'deferred');
  assert.equal(store.subscribe, orig);
  // 清除后可重装
  assert.equal(f.external(null).paused, false);
  assert.equal(f.conflict(), null);
  f.install(mkSpec('throttle', store, 'subscribe'));
  assert.notEqual(store.subscribe, orig);
  assert.notEqual(store.subscribe, wrapped, '重装是新的一层');
  // fail-closed：非对象形状按外部存在处理
  const res3 = f.external('garbage');
  assert.equal(res3.paused, true);
  assert.equal(JSON.stringify(f.conflict().signals), JSON.stringify(['invalid-shape']));
  // MINOR 2：{ since, signals:[{kind,detail}] } 形状 → 取 kind 列表（不再把键名当信号）
  const res4 = f.external({ since: 123, signals: [{ kind: 'wrap-store', detail: 'subscribe.__lagfixThrottle' }, { kind: 'observer-flag' }, { kind: 'wrap-store' }] });
  assert.equal(res4.paused, true);
  assert.equal(JSON.stringify(f.conflict().signals), JSON.stringify(['wrap-store', 'observer-flag']), 'kind 去重收集');
  assert.equal(f.external({ signals: [] }).paused, false, '空信号列表 = 确认无外部');
});

test('文件内登记表：ZCode 4.0.0 登记七项常规优化（真机验收结论），均衡集合恰为这七项；bigSession、实验与 T1 不在内，其它版本一律未登记', () => {
  /* 验收成果的锁定：这份登记就是「均衡」在 4.0.0 上放开的内容。改它必须重新走真机验收。 */
  const { sb, f } = loadRegistry();
  sb.window.__zusagePluginState = { hostVersion: '4.0.0' };
  const on = Object.keys(f.balancedSet()).filter((k) => f.balancedSet()[k] === true).sort();
  assert.deepEqual(on, ['adaptive', 'hidden', 'paneHold', 'paneSwitch', 'refocus', 'switchGuard', 'throttle'], '4.0.0 的均衡集合');
  assert.equal(f.balancedAvailable(), true, '4.0.0 上均衡可选');
  for (const id of ['throttle', 'adaptive', 'switchGuard', 'hidden', 'paneSwitch', 'paneHold', 'refocus']) assert.equal(f.hostVerified(id), true, id + ' 过验收门');
  for (const id of ['bigSession', 'pace', 'quiet', 'backfill', 'timer']) assert.equal(f.hostVerified(id), false, id + ' 未登记：自定义里打开也只到 unverified');
  // 除 4.0.0 与 4.1.2 外没有别的版本被登记（其它 ZCode 版本一律按未验收处理）
  for (const v of ['4.0.1', '3.19.0', '4.0', '4.0.0-beta', '4.1', '4.1.1', '']) {
    sb.window.__zusagePluginState = { hostVersion: v };
    assert.equal(f.balancedAvailable(), false, JSON.stringify(v) + ' 未登记');
    assert.equal(f.hostVerified('throttle'), false, JSON.stringify(v) + ' 未登记');
  }
});

test('文件内登记表：ZCode 4.1.2 登记同 4.0.0 七项（2026-12-03 真机验收），均衡集合恰为这七项', () => {
  /* 验收成果的锁定：改这份登记必须重新走真机验收；
   * mask 在 4.1.2 真实会话上 computed mask-image 为 none（空操作）不登记，bigSession 永不进均衡。 */
  const { sb, f } = loadRegistry();
  sb.window.__zusagePluginState = { hostVersion: '4.1.2' };
  const on = Object.keys(f.balancedSet()).filter((k) => f.balancedSet()[k] === true).sort();
  assert.deepEqual(on, ['adaptive', 'hidden', 'paneHold', 'paneSwitch', 'refocus', 'switchGuard', 'throttle'], '4.1.2 的均衡集合');
  assert.equal(f.balancedAvailable(), true, '4.1.2 上均衡可选');
  assert.equal(f.balancedSet().bigSession, false, 'bigSession 永不进均衡');
  for (const id of ['throttle', 'adaptive', 'switchGuard', 'hidden', 'paneSwitch', 'paneHold', 'refocus']) assert.equal(f.hostVerified(id), true, id + ' 过验收门');
});

test('文件内登记表：ZCode 4.2.0 登记同 4.0.0 七项（2026-12-08 Windows 活窗真机验收），均衡集合恰为这七项', () => {
  /* 验收成果的锁定：改这份登记必须重新走真机验收；
   * mask 在 4.2.0 真实会话上 computed mask-image 为 none（4.1.2 同判）不登记，bigSession 永不进均衡。 */
  const { sb, f } = loadRegistry();
  sb.window.__zusagePluginState = { hostVersion: '4.2.0' };
  const on = Object.keys(f.balancedSet()).filter((k) => f.balancedSet()[k] === true).sort();
  assert.deepEqual(on, ['adaptive', 'hidden', 'paneHold', 'paneSwitch', 'refocus', 'switchGuard', 'throttle'], '4.2.0 的均衡集合');
  assert.equal(f.balancedAvailable(), true, '4.2.0 上均衡可选');
  assert.equal(f.balancedSet().bigSession, false, 'bigSession 永不进均衡');
  for (const id of ['throttle', 'adaptive', 'switchGuard', 'hidden', 'paneSwitch', 'paneHold', 'refocus']) assert.equal(f.hostVerified(id), true, id + ' 过验收门');
  for (const id of ['bigSession', 'pace', 'quiet', 'backfill', 'stormGuard', 'timer']) assert.equal(f.hostVerified(id), false, id + ' 未登记：自定义里打开也只到 unverified');
});

test('文件内登记表：ZCode 4.2.1 登记七项常规（2026-12-14）加 bigSession、pace、quiet、backfill、stormGuard 与 T1（2026-12-24 第二轮），均衡集合仍恰为七项', () => {
  /* 验收成果的锁定：改这份登记必须重新走真机验收；
   * mask 在 4.2.1 真实会话上 computed mask-image 为 none（4.1.2/4.2.0 同判）不登记，bigSession 永不进均衡，
   * 四项实验与 T1 只走逐项显式开启、不进均衡集合。 */
  const { sb, f } = loadRegistry();
  sb.window.__zusagePluginState = { hostVersion: '4.2.1' };
  const on = Object.keys(f.balancedSet()).filter((k) => f.balancedSet()[k] === true).sort();
  assert.deepEqual(on, ['adaptive', 'hidden', 'paneHold', 'paneSwitch', 'refocus', 'switchGuard', 'throttle'], '4.2.1 的均衡集合');
  assert.equal(f.balancedAvailable(), true, '4.2.1 上均衡可选');
  assert.equal(f.balancedSet().bigSession, false, 'bigSession 登记了也不进均衡（改变目录语义，须显式选择）');
  for (const id of ['throttle', 'adaptive', 'switchGuard', 'hidden', 'paneSwitch', 'paneHold', 'refocus']) assert.equal(f.hostVerified(id), true, id + ' 过验收门');
  for (const id of ['bigSession', 'pace', 'quiet', 'backfill', 'stormGuard', 'timer']) assert.equal(f.hostVerified(id), true, id + ' 2026-12-24 第二轮登记：过验收门，自定义里打开即生效');
  // 只认与宿主上报（app.getVersion()）完全相等的版本串：4.2.x 的其它写法与更新的版本不沾光
  for (const v of ['4.2', '4.2.1.11467', '4.2.2', '4.3.0']) {
    sb.window.__zusagePluginState = { hostVersion: v };
    assert.equal(f.balancedAvailable(), false, JSON.stringify(v) + ' 未登记');
    assert.equal(f.hostVerified('throttle'), false, JSON.stringify(v) + ' 未登记');
    assert.equal(f.hostVerified('bigSession'), false, JSON.stringify(v) + ' 未登记');
    assert.equal(f.hostVerified('timer'), false, JSON.stringify(v) + ' 未登记');
  }
});

test('文件内登记表：ZCode 4.2.3 登记同 4.2.1 七项（2026-12-29 macOS 隔离实例真机验收），均衡集合恰为这七项', () => {
  /* 验收成果的锁定：改这份登记必须重新走真机验收；
   * mask 在 4.2.3 同判不登记（4.1.2/4.2.0/4.2.1 同口径），bigSession 永不进均衡。 */
  const { sb, f } = loadRegistry();
  sb.window.__zusagePluginState = { hostVersion: '4.2.3' };
  const on = Object.keys(f.balancedSet()).filter((k) => f.balancedSet()[k] === true).sort();
  assert.deepEqual(on, ['adaptive', 'hidden', 'paneHold', 'paneSwitch', 'refocus', 'switchGuard', 'throttle'], '4.2.3 的均衡集合');
  assert.equal(f.balancedAvailable(), true, '4.2.3 上均衡可选');
  assert.equal(f.balancedSet().bigSession, false, 'bigSession 永不进均衡');
  for (const id of ['throttle', 'adaptive', 'switchGuard', 'hidden', 'paneSwitch', 'paneHold', 'refocus']) assert.equal(f.hostVerified(id), true, id + ' 过验收门');
  for (const id of ['bigSession', 'pace', 'quiet', 'backfill', 'stormGuard', 'timer']) assert.equal(f.hostVerified(id), false, id + ' 未登记：自定义里打开也只到 unverified');
});

test('文件内登记表：ZCode 4.2.4 登记七项常规（2026-12-31 macOS 用户主窗口活体验收）加 bigSession、pace、quiet、backfill、stormGuard 与 T1（2027-01-01 Windows 第二轮），均衡集合仍恰为七项', () => {
  /* 验收成果的锁定：改这份登记必须重新走真机验收；
   * mask 已退役（4.0.0～4.2.4 各版本的真实会话消息层都没有 mask-image），bigSession 永不进均衡，
   * 四项实验与 T1 只走逐项显式开启、不进均衡集合。 */
  const { sb, f } = loadRegistry();
  sb.window.__zusagePluginState = { hostVersion: '4.2.4' };
  const on = Object.keys(f.balancedSet()).filter((k) => f.balancedSet()[k] === true).sort();
  assert.deepEqual(on, ['adaptive', 'hidden', 'paneHold', 'paneSwitch', 'refocus', 'switchGuard', 'throttle'], '4.2.4 的均衡集合');
  assert.equal(f.balancedAvailable(), true, '4.2.4 上均衡可选');
  assert.equal(f.balancedSet().bigSession, false, 'bigSession 登记了也不进均衡（改变目录语义，须显式选择）');
  for (const id of ['throttle', 'adaptive', 'switchGuard', 'hidden', 'paneSwitch', 'paneHold', 'refocus']) assert.equal(f.hostVerified(id), true, id + ' 过验收门');
  for (const id of ['bigSession', 'pace', 'quiet', 'backfill', 'stormGuard', 'timer']) assert.equal(f.hostVerified(id), true, id + ' 2027-01-01 第二轮登记：过验收门，自定义里打开即生效');
  // 只认与宿主上报（app.getVersion()）完全相等的版本串：4.2.4.x 的其它写法与更新的版本不沾光
  for (const v of ['4.2.4.14551', '4.2.5', '4.3.0']) {
    sb.window.__zusagePluginState = { hostVersion: v };
    assert.equal(f.balancedAvailable(), false, JSON.stringify(v) + ' 未登记');
    assert.equal(f.hostVerified('throttle'), false, JSON.stringify(v) + ' 未登记');
    assert.equal(f.hostVerified('bigSession'), false, JSON.stringify(v) + ' 未登记');
    assert.equal(f.hostVerified('timer'), false, JSON.stringify(v) + ' 未登记');
  }
});

test('登记表守卫：所有版本条目的 id 都是真实补丁 id（防手改拼错静默失效）', () => {
  /* VERIFIED_HOSTS 是手工维护的数据表：拼错一个 id 会在 balancedAvailable 仍为真时静默少一项
   * 保护（如 throttle→throttl）。这里静态解析分片源码，逐条对照真实补丁 id 全集（含 T1：它走 observations.timer，
   * 不在均衡集合里，但同样只由本表放行；已退役的 cv、mask 不在全集里——表里再出现即判红）。 */
  const KNOWN = ['throttle', 'adaptive', 'switchGuard', 'hidden', 'bigSession', 'paneSwitch', 'paneHold', 'refocus', 'pace', 'quiet', 'backfill', 'stormGuard', 'timer'];
  const src = readOverlayPart('05-perf-patch-registry.js');
  const table = src.slice(src.indexOf('ZU_PATCH_VERIFIED_HOSTS = {'), src.indexOf('};', src.indexOf('ZU_PATCH_VERIFIED_HOSTS = {')));
  const entryRe = /"([0-9][^"]*)":\s*\[([^\]]*)\]/g;
  let m, versions = 0;
  while ((m = entryRe.exec(table)) !== null) {
    versions++;
    const ids = [...m[2].matchAll(/"([a-zA-Z]+)"/g)].map((x) => x[1]);
    assert.ok(ids.length > 0, '版本 ' + m[1] + ' 至少登记一项');
    for (const id of ids) assert.ok(KNOWN.indexOf(id) >= 0, '版本 ' + m[1] + ' 的登记 id「' + id + '」不是真实补丁 id（拼写错误或已退役）');
  }
  assert.ok(versions >= 2, '4.0.0 与 4.1.2 均在登记表中（实得 ' + versions + ' 个版本条目）');
});

test('宿主版本键与均衡集合：只认 hostVersion、每次现读不靠缓存；登记后 balancedAvailable 为真，换宿主版本自动回禁用', () => {
  const { sb, f } = loadRegistry();
  let bs = f.balancedSet();
  assert.deepEqual(Object.keys(bs).sort(), ['adaptive', 'bigSession', 'hidden', 'paneHold', 'paneSwitch', 'refocus', 'switchGuard', 'throttle']);
  for (const k of Object.keys(bs)) assert.equal(bs[k], false, '未验收宿主全 false');
  assert.equal(f.hostVerified('throttle'), false);
  assert.equal(f.balancedAvailable(), false, '没有任何已验收常规项时均衡不可选');
  assert.equal(f.hostVersion(), '', '主进程还没推送宿主版本');
  sb.window.__zuPatchDevBypass = true;   // MINOR 4：hostsVerify 只在 dev bypass 下生效
  f.hostsVerify('4.0.0', ['throttle', 'bigSession', 'paneHold', 'pace']);
  sb.window.__zuPatchDevBypass = false;  // 验收门断言需在无旁路下进行
  // v505：键只有宿主版本一种——插件运行版本不再是键（旧写法靠 currentVersion 回退，会把「哪版插件验的」当成「哪版宿主验的」）
  sb.window.__zusagePluginState = { currentVersion: '4.0.0' };
  assert.equal(f.hostVersion(), '');
  assert.equal(f.hostVerified('throttle'), false, '只有插件版本号时按未登记处理');
  assert.equal(f.balancedAvailable(), false);
  assert.deepEqual(f.balancedSet(), bs, '拿不到宿主版本时集合仍全 false');
  sb.window.__zusagePluginState = { hostVersion: '4.0.0', currentVersion: '1.5.27' };
  assert.equal(f.hostVersion(), '4.0.0');
  // 不先调 hostVerified（验证门）直接取集合：v505 起集合自己现读宿主版本，不依赖验证门刷新的缓存
  bs = f.balancedSet();
  assert.equal(bs.throttle, true);
  assert.equal(bs.paneHold, true);
  assert.equal(bs.bigSession, false, 'bigSession 永不进均衡');
  assert.equal('pace' in bs, false, '实验项不在均衡集合里');
  assert.equal(f.balancedAvailable(), true);
  assert.equal(f.hostVerified('throttle'), true, '登记的补丁过验收门');
  assert.equal(f.hostVerified('pace'), true, '验收门只查表；实验项显式开启走同一张表');
  assert.equal(f.hostVerified('quiet'), false, '没登记的补丁不过门');
  // 换宿主版本：另一版本的登记不串，均衡自动回到不可选
  sb.window.__zusagePluginState = { hostVersion: '4.0.1', currentVersion: '1.5.27' };
  assert.equal(f.balancedAvailable(), false, 'ZCode 升级到未登记版本：均衡禁用');
  assert.equal(f.hostVerified('throttle'), false, '未登记宿主上补丁回到 unverified');
  sb.window.__zuPatchDevBypass = true;
  f.hostsVerify('4.0.1', ['refocus']);
  sb.window.__zuPatchDevBypass = false;
  bs = f.balancedSet();
  assert.equal(bs.refocus, true);
  assert.equal(bs.throttle, false, '4.0.0 的登记不影响 4.0.1');
  assert.equal(f.balancedAvailable(), true);
});

test('已在位的包装层每次同步同样过验收门：旁路撤除后再 install 即卸下包装并标 unverified，不套层也不留层', () => {
  const { sb, f } = loadRegistry();
  const store = mkStore();
  const orig = store.subscribe;
  const factoryCalls = [];
  sb.window.__zuPatchDevBypass = true;   // 验收脚本经旁路装上
  assert.equal(f.install(mkSpec('throttle', store, 'subscribe', factoryCalls)).appliedState, 'applied');
  const wrapped = store.subscribe;
  assert.notEqual(wrapped, orig);
  assert.equal(f.status().find((p) => p.patchId === 'throttle').appliedState, 'applied');
  // 旁路撤除（验收脚本收尾 delete window.__zuPatchDevBypass），宿主未登记：下一次同步必须卸下
  // （用未登记的版本号：文件里的登记表已含真实验收过的 ZCode 版本，不能拿它当「未登记」）
  sb.window.__zuPatchDevBypass = false;
  sb.window.__zusagePluginState = { hostVersion: '0.0.0-unregistered' };
  const again = f.install(mkSpec('throttle', store, 'subscribe', factoryCalls));
  assert.equal(again.appliedState, 'unverified');
  assert.equal(again.reason, 'host-unverified');
  assert.equal(store.subscribe, orig, '包装撤回原引用（原型方法恢复原型查找）');
  assert.equal(store.__zuPatch_throttle, undefined, 'marker 一并清掉');
  assert.equal(factoryCalls.length, 1, '拒绝路径不生成新包装');
  assert.equal(f.status().find((p) => p.patchId === 'throttle').appliedState, 'unverified');
  // 登记之后同一层可以重新装上；此后每次同步（复用路径）仍过门
  sb.window.__zuPatchDevBypass = true;
  f.hostsVerify('0.0.0-unregistered', ['throttle']);
  sb.window.__zuPatchDevBypass = false;
  const re = f.install(mkSpec('throttle', store, 'subscribe', factoryCalls));
  assert.equal(re.appliedState, 'applied');
  assert.notEqual(store.subscribe, orig);
  assert.equal(f.install(mkSpec('throttle', store, 'subscribe', factoryCalls)).appliedState, 'applied', '已登记宿主上复用路径照常通过');
  assert.equal(factoryCalls.length, 2, '复用不套层');
});

test('dispose：还原全部 + 清状态 + 撤锚，之后可重新 boot', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const store = mkStore();
  const orig = store.subscribe;
  f.install(mkSpec('throttle', store, 'subscribe'));
  assert.ok(sb.window.__zuPatchRegistry);
  f.dispose();
  assert.equal(store.subscribe, orig);
  assert.equal(store.__zuPatch_throttle, undefined);
  assert.equal(sb.window.__zuPatchRegistry, undefined, '锚已撤');
  assert.equal(f.status().length, 0);
  const r = f.install(mkSpec('throttle', store, 'subscribe'));
  assert.equal(r.appliedState, 'applied', 'dispose 后可重新安装（新门面接管）');
});

test('热重载接管：新一代注入时旧门面被 restoreAll(hot-reload) 后换新', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const store = mkStore();
  const orig = store.subscribe;
  f.install(mkSpec('throttle', store, 'subscribe'));
  const oldFacade = sb.window.__zuPatchRegistry;
  // 生产形态：整份 overlay 重新注入 = 外层 IIFE 再次调用 = 全新闭包
  new vm.Script('(function () {\n' + readOverlayPart('05-perf-patch-registry.js') + '\n})();', { filename: '05-perf-patch-registry-gen2.js' }).runInContext(sb);
  const f2 = sb.window.__zuPatchRegistry;
  assert.notEqual(f2, oldFacade, '新一代自己的门面');
  const r = f2.install(mkSpec('throttle', store, 'subscribe'));
  assert.equal(r.appliedState, 'applied');
  assert.notEqual(store.subscribe, orig, '新层已装');
  const oldSt = oldFacade.status().find((e) => e.patchId === 'throttle');
  assert.equal(oldSt.appliedState, 'off', '旧代层已被 restoreAll(hot-reload) 还原');
  assert.equal(oldSt.reason, 'hot-reload');
});

test('热重载接管（MINOR 1/2）：boot 对旧代门面依次调用 restoreAll + timerOff + resumeBlocked；门面暴露两入口', () => {
  const calls = [];
  const { f } = loadRegistry({ __zuPatchRegistry: {
    restoreAll: () => calls.push('restoreAll'),
    timerOff: () => calls.push('timerOff'),
    resumeBlocked: () => calls.push('resumeBlocked'),
  } });
  assert.equal(JSON.stringify(calls), JSON.stringify(['restoreAll', 'timerOff', 'resumeBlocked']), 'boot 接管顺序与次数');
  assert.equal(typeof f.timerOff, 'function', '本代门面暴露 timerOff（供下一代接管）');
  assert.equal(typeof f.resumeBlocked, 'function', '本代门面暴露 resumeBlocked');
  assert.equal(f.timerOff(), false, '无补丁分片装载时 timerOff 幂等返回 false');
  f.resumeBlocked();   // 无补丁分片装载时幂等 no-op（不抛）
});

test('安装硬门（M1）：目标方法带 __lagfix 标记 → conflict 不叠层，全局冲突态点亮', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zuPatchDevBypass = true;
  const store = mkStore();
  const orig = store.subscribe;
  const external = function (cb) { return orig.call(store, cb); };
  store.subscribe = external;
  Object.defineProperty(external, '__lagfixThrottle', { value: 1, configurable: true });
  // 首装（无 marker 无旧记录）也要拦下：③b 包装指纹硬门，不依赖 30 秒检测先行
  const r = f.install(mkSpec('throttle', store, 'subscribe'));
  assert.equal(r.appliedState, 'conflict');
  assert.ok(r.reason.indexOf('external-wrap:') === 0, 'reason: ' + r.reason);
  assert.ok(store.subscribe === external, '外部包装之上未再叠层');
  assert.equal(store.__zuPatch_throttle, undefined, '未写 marker');
  const cf = f.conflict();
  assert.ok(cf && cf.since > 0, '全局冲突态已点亮');
  assert.equal(JSON.stringify(cf.signals), JSON.stringify(['external-wrap']));
  // 对象自身带标记同样命中（先清上一次硬门点亮的全局冲突，隔离每次判定）
  f.external(null);
  const store2 = mkStore();
  store2.__lagfixCustom = 1;
  const r2 = f.install(mkSpec('throttle', store2, 'subscribe'));
  assert.equal(r2.appliedState, 'conflict');
  assert.ok(r2.reason.indexOf('__lagfixCustom') >= 0, 'reason: ' + r2.reason);
  // probe 异常（ownKeys 抛错）按 fail-closed conflict
  f.external(null);
  const boom = new Proxy(mkStore(), { ownKeys() { throw new Error('boom'); } });
  const r3 = f.install(mkSpec('throttle', boom, 'subscribe'));
  assert.equal(r3.appliedState, 'conflict');
  assert.equal(r3.reason, 'external-wrap:probe-error');
});

test('hint 分类码：版本缺失/版本未登记/项目未登记/实验项/已验收为空；旧字段形状不变', () => {
  const { sb, f } = loadRegistry();
  const store = mkStore();
  f.install(mkSpec('throttle', store, 'subscribe'));   // 无宿主版本：门不过 → unverified，但条目已建
  let st = f.status().find((e) => e.patchId === 'throttle');
  assert.equal(st.appliedState, 'unverified');
  assert.equal(st.reason, 'host-unverified');
  assert.equal(st.hint, 'host-version-missing', '旧主进程没推送 hostVersion：hint=host-version-missing');
  for (const k of ['patchId', 'requestedEnabled', 'appliedState', 'reason', 'appliedAt']) assert.ok(k in st, '旧字段 ' + k + ' 仍在');
  // 版本未登记（登记表里没有这个 ZCode 版本）
  sb.window.__zusagePluginState = { hostVersion: '9.9.9' };
  assert.equal(f.status().find((e) => e.patchId === 'throttle').hint, 'host-unregistered');
  // 版本已登记、这一项没登记（4.1.2 只登记七项常规：bigSession 不在内）
  sb.window.__zusagePluginState = { hostVersion: '4.1.2' };
  f.install(mkSpec('bigSession', mkStore(), 'subscribe'));
  f.install(mkSpec('bigSession', mkStore(), 'loadAllOlder'));
    assert.equal(f.status().find((e) => e.patchId === 'bigSession').hint, 'patch-unverified');
    // 实验项与 T1：永远逐项显式开启
  f.install(mkSpec('pace', mkStore(), 'subscribe'));
  f.install(mkSpec('timer', mkStore(), 'subscribe'));
  assert.equal(f.status().find((e) => e.patchId === 'pace').hint, 'experimental');
  assert.equal(f.status().find((e) => e.patchId === 'timer').hint, 'experimental');
  // 已验收项（dev bypass 验收会话）→ hint 为空
  sb.window.__zuPatchDevBypass = true;
  f.install(mkSpec('throttle', mkStore(), 'subscribe'));
  f.install(mkSpec('refocus', mkStore(), 'subscribe'));
  assert.equal(f.status().find((e) => e.patchId === 'throttle').hint, '', 'applied 项无 hint');
  assert.equal(f.status().find((e) => e.patchId === 'refocus').hint, '');
  assert.equal(f.status().find((e) => e.patchId === 'refocus').appliedState, 'applied');
});

test('facade 暴露只读探测入口：注册表单独装载时（无补丁分片）返回 null，不抛错', () => {
  const { f } = loadRegistry();
  assert.equal(typeof f.probe, 'function', 'facade.probe 存在');
  assert.equal(typeof f.probes, 'function', 'facade.probes 存在');
  assert.equal(f.probe('throttle'), null, '补丁分片缺席：单查 null');
  assert.equal(f.probes(), null, '补丁分片缺席：全量 null');
});

test('hostsVerify 旁路门（MINOR 4）：无 dev bypass 时静默不生效，不成为公开登记入口', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zusagePluginState = { currentVersion: '9.9.9' };
  assert.equal(f.hostsVerify('9.9.9', ['throttle']), false, '无旁路：拒绝');
  assert.equal(f.hostVerified('throttle'), false, '表未被写入');
  sb.window.__zuPatchDevBypass = true;
  assert.equal(f.hostsVerify('9.9.9', ['throttle']), true, 'dev bypass：放行登记');
  assert.equal(f.hostVerified('throttle'), true);
});
