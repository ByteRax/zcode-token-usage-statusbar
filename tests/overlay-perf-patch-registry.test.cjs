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

test('zuPatchBalancedSet：默认 9 键全 false；登记后只反映已验证常规项，bigSession 恒 false', () => {
  const { sb, f } = loadRegistry();
  let bs = f.balancedSet();
  assert.deepEqual(Object.keys(bs).sort(), ['adaptive', 'bigSession', 'hidden', 'mask', 'paneHold', 'paneSwitch', 'refocus', 'switchGuard', 'throttle']);
  for (const k of Object.keys(bs)) assert.equal(bs[k], false, '未验证宿主全 false');
  assert.equal(f.hostVerified('throttle'), false);
  sb.window.__zuPatchDevBypass = true;   // MINOR 4：hostsVerify 只在 dev bypass 下生效
  f.hostsVerify('1.2.3', ['throttle', 'bigSession', 'paneHold', 'pace']);
  sb.window.__zuPatchDevBypass = false;  // 验证门断言需在无旁路下进行
  sb.window.__zusagePluginState = { currentVersion: '1.2.3' };
  assert.equal(f.hostVerified('throttle'), true, '登记的补丁过验证门');
  assert.equal(f.hostVerified('pace'), true, '验证门只查表；实验项显式开启走同一张表');
  bs = f.balancedSet();
  assert.equal(bs.throttle, true);
  assert.equal(bs.paneHold, true);
  assert.equal(bs.bigSession, false, 'bigSession 永不进均衡');
  assert.equal(bs.mask, false);
  // 换宿主版本：另一版本的验证不串
  sb.window.__zusagePluginState = { hostVersion: '4.0.1', currentVersion: '1.2.3' };
  sb.window.__zuPatchDevBypass = true;
  f.hostsVerify('4.0.1', ['refocus']);
  sb.window.__zuPatchDevBypass = false;
  f.hostVerified('refocus');
  bs = f.balancedSet();
  assert.equal(bs.refocus, true);
  assert.equal(bs.throttle, false, '1.2.3 的登记不影响 4.0.1');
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

test('hostsVerify 旁路门（MINOR 4）：无 dev bypass 时静默不生效，不成为公开登记入口', () => {
  const { sb, f } = loadRegistry();
  sb.window.__zusagePluginState = { currentVersion: '9.9.9' };
  assert.equal(f.hostsVerify('9.9.9', ['throttle']), false, '无旁路：拒绝');
  assert.equal(f.hostVerified('throttle'), false, '表未被写入');
  sb.window.__zuPatchDevBypass = true;
  assert.equal(f.hostsVerify('9.9.9', ['throttle']), true, 'dev bypass：放行登记');
  assert.equal(f.hostVerified('throttle'), true);
});
