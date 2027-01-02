'use strict';
/* 05-perf-patches 行为回归：合成统一下限（max 而非串联、单尾随定时器、尾随必达、预算缝）、
 * 自有订阅直通、各场景下限数值、T1 语义保持、原生 store 有界发现、bigSession/pace/backfill、
 * CSS 类补丁、外部冲突 fail-closed、默认全关与 dispose 逐字节还原。
 * 两个分片按生产拼接序进同一 vm 上下文（同一外层 IIFE 闭包）；定时器用假时钟，
 * T1 的 ≥50ms 阈值判定用真实时钟忙等（不用假 performance.now 断言耗时）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

/* ---------- 假时钟：setTimeout/setInterval 可编排；advance 按到期序触发 ---------- */
function makeClock() {
  let now = 100000;
  let seq = 0;
  const timers = new Map();
  let created = 0;
  let lastFn = null;
  function setTimeout(fn, ms) {
    created++;
    lastFn = fn;
    const id = ++seq;
    timers.set(id, { fn, at: now + (ms || 0), ms: ms || 0 });
    return id;
  }
  function clearTimeout(id) { timers.delete(id); }
  function setInterval(fn, ms) {
    created++;
    lastFn = fn;
    const id = ++seq;
    timers.set(id, { fn, at: now + (ms || 1), ms: ms || 1, interval: ms || 1 });
    return id;
  }
  function clearInterval(id) { timers.delete(id); }
  function advance(dt) {
    const target = now + dt;
    for (;;) {
      let best = null;
      for (const [id, t] of timers) {
        if (t.at <= target && (!best || t.at < best.at)) best = { id, t };
      }
      if (!best) break;
      now = best.t.at;
      if (best.t.interval) {
        best.t.at = now + best.t.interval;
        if (typeof best.t.fn === 'function') best.t.fn();
      } else {
        timers.delete(best.id);
        if (typeof best.t.fn === 'function') best.t.fn();
      }
    }
    now = target;
  }
  return {
    setTimeout, clearTimeout, setInterval, clearInterval, advance,
    pending: () => timers.size,
    created: () => created,
    lastFn: () => lastFn,
    now: () => now,
  };
}

/* 时钟桩补原生名标记：补丁分片用 Function.prototype.toString 判「window 定时器是否原生」，
 * 桩带 __zuNativeName 后由 makeEnv 的 toString 引导脚本呈现为原生形态（平台基线）；
 * 未带标记的普通 JS 函数仍判为非原生（外部包装，供 P2 场景用例使用）。 */
function tagNativeClock(clock) {
  clock.setTimeout.__zuNativeName = 'setTimeout';
  clock.clearTimeout.__zuNativeName = 'clearTimeout';
  clock.setInterval.__zuNativeName = 'setInterval';
  clock.clearInterval.__zuNativeName = 'clearInterval';
  return clock;
}

/* ---------- document 桩 ---------- */
function makeDoc() {
  const attrs = {};
  let styleEl = null;
  const de = {
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
  };
  const doc = {
    documentElement: de,
    hidden: false,
    head: {
      appendChild(el) { styleEl = el; el.parentNode = doc.head; },
      removeChild(el) { if (styleEl === el) styleEl = null; el.parentNode = null; },
    },
    createElement(tag) { return { tagName: tag, textContent: '', id: '', parentNode: null }; },
    addEventListener(t, fn) { (doc._ls[t] = doc._ls[t] || []).push(fn); },
    removeEventListener(t, fn) {
      const a = doc._ls[t] || [];
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    },
    _ls: {},
    querySelector(sel) { return doc._qs(sel); },
    querySelectorAll(sel) { return doc._qsAll(sel); },
    _attrs: attrs,
    styleEl: () => styleEl,
  };
  doc._qs = () => null;
  doc._qsAll = () => [];
  return doc;
}

function makeMOClass() {
  function MO(cb) { this.cb = cb; this.obs = []; this.disconnected = false; MO.all.push(this); }
  MO.prototype.observe = function (t, o) { this.obs.push({ t, o }); };
  MO.prototype.disconnect = function () { this.disconnected = true; };
  MO.prototype.emit = function (records) { this.cb(records); };
  MO.all = [];
  return MO;
}

/* ---------- store / pane 夹具 ---------- */
function makeStore(opts = {}) {
  opts = opts || {};
  const listeners = [];
  const rows = opts.rows || [];
  const store = {
    state: {
      snapshot: {
        logEpoch: 'ep1',
        rows: opts.noRows ? {} : { window: rows, totalCount: opts.total != null ? opts.total : rows.length, firstRowId: 1 },
      },
      turnNavigatorDirectoryRevision: 7,
    },
    loadOlderCalls: [],
    loadAllCalls: [],
    loadAllResult: null,
    subscribe(cb) { listeners.push(cb); return () => { const i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); }; },
    getState() { return { snapshot: store.state.snapshot }; },
    loadOlder() { store.loadOlderCalls.push(Array.prototype.slice.call(arguments)); return Promise.resolve({ status: 'hydrated' }); },
    loadAllOlder() {
      store.loadAllCalls.push(Array.prototype.slice.call(arguments));
      return Promise.resolve(store.loadAllResult || { status: 'hydrated' });
    },
    _listeners: listeners,
  };
  return store;
}

function makePane(store, opts = {}) {
  opts = opts || {};
  const leaf = { memoizedProps: null, memoizedState: null, return: null };
  if (opts.hookChain) leaf.memoizedState = { memoizedState: { store }, next: null };
  else leaf.memoizedProps = { binding: { lease: { store } } };
  const pane = {};
  pane['attrs_' + Math.random()] = 1;
  const attrs = {};
  pane.setAttribute = (k, v) => { attrs[k] = String(v); };
  pane.getAttribute = (k) => (k in attrs ? attrs[k] : null);
  pane.attrs = attrs;
  pane[opts.badSubscribe ? '__reactInternalInstance$x' : '__reactFiber$abc'] = leaf;
  return pane;
}

/* ---------- 环境装载：两个分片同闭包 ---------- */
function baseCfg() {
  const patches = {};
  for (const id of ['throttle', 'adaptive', 'switchGuard', 'hidden', 'bigSession', 'paneSwitch', 'paneHold', 'refocus', 'pace', 'quiet', 'backfill']) patches[id] = false;
  return { throttleMs: 120, protectionMode: 'custom', enabled: true, patches, observations: { timer: false } };   // enabled = 资源中心总开关
}

function makeEnv(opts = {}) {
  opts = opts || {};
  const clock = tagNativeClock(makeClock());
  const doc = makeDoc();
  const MO = makeMOClass();
  const winLs = {};
  /* perf 时钟初始 ~1000ms：生产页面启动后 performance.now() 不会是 0；若夹具让它从 0 起步，
   * mask 自检的 CHECKED_AT 可能落到 0 被当成「从未判定」，每次滚动都重判（时序假象） */
  const perfStart = Date.now() - 1000;
  const perfOffset = { v: 0 };
  const env = { cfg: baseCfg(), timerRecords: [], sample: null, clock, doc, MO, winLs };
  env.agePerf = (ms) => { perfOffset.v += ms; };
  const sandbox = {
    window: null,
    document: doc,
    performance: { now: () => (Date.now() - perfStart) + perfOffset.v },
    Date, console, Math, JSON, Promise, Error, Object, Array, String, Number, WeakMap, Map, Symbol,
    isFinite, parseInt,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval, clearInterval: clock.clearInterval,
    MutationObserver: MO,
    /* v0.4.6 遮罩自检：同步 rAF（判断立即执行）与计算样式桩（msgLayer.__maskImage 控制有无遮罩）。
     * 返回 0 而非 1：真实 rAF 句柄在回调执行后由 judge 清零，同步桩若返回非零会让
     * ZU_PATCH_MASK_RAF 永远非零、重查节流失效（审查发现的夹具假象）。 */
    requestAnimationFrame: (fn) => { try { fn(); } catch (e) { } return 0; },
    cancelAnimationFrame: () => { },
    getComputedStyle: (el) => ({ maskImage: el && el.__maskImage != null ? el.__maskImage : "none", webkitMaskImage: "" }),
    state: { show: { sysmon: 1 }, sysmonCfg: null },
    stale: () => false,
    FATAL: {},
    L: (zh) => zh,
    zuRcCfg: () => env.cfg,
    zuRcMasterOn: () => env.cfg.enabled === true,   // 装了门面分片时被真的 zuRcMasterOn 遮住，语义相同
    zuRcStoreSample: () => env.sample,
    zuPerfTimerRecord: (rec) => env.timerRecords.push(rec),
  };
  sandbox.window = sandbox;
  sandbox.__zuPatchDevBypass = true;
  sandbox.addEventListener = (t, fn) => { (winLs[t] = winLs[t] || []).push(fn); };
  sandbox.removeEventListener = (t, fn) => {
    const a = winLs[t] || [];
    const i = a.indexOf(fn);
    if (i >= 0) a.splice(i, 1);
  };
  vm.createContext(sandbox);
  /* toString 引导脚本：让带 __zuNativeName 的宿主桩函数在 vm 内的原生性判定
   * （Function.prototype.toString 正则）下视为平台原生定时器（见 tagNativeClock）。 */
  new vm.Script('(function(){var t=Function.prototype.toString;Function.prototype.toString=function(){try{if(this&&this.__zuNativeName)return"function "+this.__zuNativeName+"() { [native code] }";}catch(e){}return t.call(this);};})();', { filename: 'test-native-stub.js' }).runInContext(sandbox);
  const src = '(function () {\n' + readOverlayPart('05-perf-patch-registry.js') + '\n' + readOverlayPart('05-perf-patches.js')
    + (opts.bootParts ? opts.bootParts.map((p) => '\n' + readOverlayPart(p)).join('') : '')
    + (opts.bootParts ? '\nwindow.__zuBootTest = { syncModules: zuRcSyncModules, tick: zuRcTick, takeStoreDirty: zuPatchTakeStoreDirty, scanGet: function () { return zuRcBootScan; }, scanPending: function () { return zuRcBootScanPending; }, conflictAtSet: function (v) { zuRcBootConflictAt = v; }, genSigGet: function () { return zuRcBootGenSig; }, floor: function () { return zuPatchAdaptiveFloor(); } };' : '')
    /* opts.hooks：按需暴露闭包内的状态写入与 hint 判定（夹具里摆出产品当下到不了的组合态，例如 mask 同时 selfDisabled 与无遮罩） */
    + (opts.hooks ? '\nwindow.__zuPatchTestHooks = { statusState: zuPatchStatusState, statusHint: zuPatchStatusHint };' : '')
    + '\n})();';
  new vm.Script(src, { filename: 'overlay-perf-patches-concat.js' }).runInContext(sandbox);
  env.sb = sandbox;
  env.state = sandbox.state;
  env.f = sandbox.window.__zuPatchRegistry;
  env.winOn = (t) => (winLs[t] || []);
  env.docOn = (t) => (doc._ls[t] || []);
  // 默认接线：pane 发现返回夹具 pane（可被用例覆盖）
  if (opts.pane !== null) {
    env.pane = opts.pane || makePane(opts.store || null);
    doc._qsAll = () => [env.pane];
  }
  doc._qs = (sel) => {
    if (sel.indexOf('data-workspace-side-frame') >= 0) return env.frame || null;
    if (sel.indexOf('data-v4-timeline-message-layer') >= 0) return env.msgLayer || null;
    if (sel.indexOf('data-v4-turn-unit') >= 0) return env.turnUnit || null;
    if (sel.indexOf('conversation-share-popover') >= 0) return env.sharePopover || null;
    return null;
  };
  return env;
}

function statusOf(env, id) {
  const e = env.f.status().find((x) => x.patchId === id);
  return e || { patchId: id, requestedEnabled: false, appliedState: 'off', reason: '', appliedAt: 0 };
}

function busyMs(ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { /* 忙等：真实耗时喂 T1 阈值 */ }
}

function notify(store) {
  for (const cb of store._listeners.slice()) cb();
}

const ALL_IDS = ['throttle', 'adaptive', 'switchGuard', 'hidden', 'bigSession', 'paneSwitch', 'paneHold', 'refocus', 'pace', 'quiet', 'backfill', 'stormGuard', 'timer'];

test('默认全关：sync 后 14 项 off、window 定时器与 store 逐字节未动', () => {
  const env = makeEnv({});
  const origTimeout = env.sb.setTimeout;
  env.f.sync();
  for (const id of ALL_IDS) {
    const st = statusOf(env, id);
    assert.equal(st.requestedEnabled, false, id + ' 期望关');
    assert.equal(st.appliedState, 'off', id + ' 实际 off');
  }
  assert.equal(env.sb.window.setTimeout, origTimeout, 'T1 未安装');
  assert.equal(env.doc.querySelector('div'), null);
});

test('cv 补丁已退役：旧代遗留的根属性在每次 sync 开头被摘除（stale / 移动模式 / 总开关关也都摘）', () => {
  const setups = [
    ['正常', () => { }],
    ['stale', (env) => { env.sb.stale = () => true; }],
    ['移动模式', (env) => { env.sb.__zusageMobileMode = true; }],
    ['总开关关', (env) => { env.cfg.enabled = false; }],
  ];
  for (const [name, setup] of setups) {
    const env = makeEnv({});
    setup(env);
    env.doc._attrs['data-zu-patch-cv'] = '1';   /* 旧代没走撤场就被换掉时的残留 */
    env.f.sync();
    assert.equal(env.doc._attrs['data-zu-patch-cv'], undefined, name + '：根属性摘除');
  }
});

test('主开关关 / 移动模式：请求了补丁也全撤', () => {
  const store = makeStore({ rows: [] });
  const origSub = store.subscribe;
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.cfg.enabled = false;
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'off');
  assert.equal(store.subscribe, origSub);

  env.cfg.enabled = true;
  env.f.sync();
  assert.notEqual(store.subscribe, origSub, '开关打开后安装');
  env.sb.window.__zusageMobileMode = true;
  env.f.sync();
  assert.equal(store.subscribe, origSub, '移动模式全撤');
});

test('throttle 合成：首通知立即、后续合并到唯一尾随定时器、尾随必达且交付最新参数', () => {
  const store = makeStore({ rows: [] });
  const origSub = store.subscribe;
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.notEqual(store.subscribe, origSub, 'subscribe 已被包装');

  const seen = [];
  const off = store.subscribe(function l(...args) { seen.push(args); });
  assert.equal(seen.length, 0, '订阅本身不触发');
  notify(store);
  assert.equal(seen.length, 1, '首通知立即放行');
  notify(store);
  notify(store);
  notify(store);
  assert.equal(seen.length, 1, '窗口内合并');
  assert.equal(env.clock.pending(), 1, '只有一个尾部定时器');
  notify(store);
  assert.equal(env.clock.pending(), 1, '继续通知不再新增定时器');
  env.clock.advance(130);
  assert.equal(seen.length, 2, '尾随必达');
  assert.equal(seen[1].length, 0, '无参调用形状（useSyncExternalStore）');
  assert.equal(env.clock.pending(), 0);
  // 第二个窗口：短轮终态最迟一个窗口内必达
  notify(store);
  env.clock.advance(60);
  notify(store);
  assert.equal(seen.length, 2, '窗口内仍合并');
  env.clock.advance(90);
  assert.equal(seen.length, 3, '窗口届满必达');
  assert.equal(typeof off, 'function');
  off();
  const before = seen.length;
  notify(store);
  assert.equal(seen.length, before, '退订后不再回调');
});

test('自有订阅直通：__zuOwnListener 逐条同步、零定时器', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.f.sync();
  const seen = [];
  const own = function ownListener() { seen.push(1); };
  own.__zuOwnListener = true;
  store.subscribe(own);
  const createdBefore = env.clock.created();
  notify(store);
  notify(store);
  notify(store);
  assert.equal(seen.length, 3, '逐条同步交付');
  assert.equal(env.clock.created(), createdBefore, '未排任何定时器');
});

test('合成下限 = max(成本预算, 场景下限)：预算 500 抬窗口，非串联', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.f.sync();
  const seen = [];
  store.subscribe(() => seen.push(1));
  notify(store);
  env.f.budgetFloor(500);
  const createdBefore = env.clock.created();
  notify(store);
  const pendingAt = env.clock.pending();
  env.clock.advance(120);
  assert.equal(seen.length, 1, '基础窗口 120 不足以放行（预算下限在管）');
  env.clock.advance(380);
  assert.equal(seen.length, 2, '预算间隔届满放行');
  assert.equal(pendingAt, 1);
  assert.ok(env.clock.created() - createdBefore <= 1, '仍只有一个定时器');
  env.f.budgetFloor(0);
  notify(store);
  env.clock.advance(130);
  assert.equal(seen.length, 3, '预算清零后回落基础窗口');
});

function paneOn(env) {
  env.frame = { aria: 'false', getAttribute(k) { return k === 'aria-hidden' ? env.frame.aria : null; }, closest(sel) { return sel === '[data-panel]' ? env.panel : null; } };
  env.panel = { getAttribute(k) { return k === 'class' ? env.panel.cls || '' : null; } };
}

test('场景下限取 max：paneHold 300 + switchGuard 250 → 300；quiet 单独抬 400', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  paneOn(env);
  env.cfg.patches.throttle = true;
  env.cfg.patches.paneHold = true;
  env.cfg.patches.switchGuard = true;
  env.f.sync();
  assert.equal(statusOf(env, 'paneHold').appliedState, 'applied');
  assert.equal(statusOf(env, 'switchGuard').appliedState, 'applied');
  // 真实切换：sid MO 信号
  const sidMO = env.MO.all.find((m) => m.obs.length && m.obs[0].o.attributeFilter && m.obs[0].o.attributeFilter.indexOf('data-session-id') >= 0);
  assert.ok(sidMO, 'sid 探针已挂');
  env.pane.setAttribute('data-session-id', 'sess_b');
  sidMO.emit([{ target: env.pane, attributeName: 'data-session-id', oldValue: 'sess_a' }]);
  const seen = [];
  store.subscribe(() => seen.push(1));
  notify(store);
  notify(store);
  env.clock.advance(120);
  assert.equal(seen.length, 1, '250/300 下限 > 基础 120，未放行');
  env.clock.advance(190);
  assert.equal(seen.length, 2, '300ms（max(300,250)）届满放行');
});

test('adaptive：P95 160 → 300；90 → 200；40 → 基础 120；样本过期 → deferred', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.cfg.patches.adaptive = true;
  env.sample = { sampledAt: Date.now(), value: 160 };
  env.f.sync();
  assert.equal(statusOf(env, 'adaptive').appliedState, 'applied');
  const seen = [];
  store.subscribe(() => seen.push(1));
  notify(store);
  notify(store);
  env.clock.advance(200);
  assert.equal(seen.length, 1, '300 下限：200 未放行');
  env.clock.advance(120);
  assert.equal(seen.length, 2, '300 届满');
});

test('adaptive：90 → 200 窗口', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.cfg.patches.adaptive = true;
  env.sample = { sampledAt: Date.now(), value: 90 };
  env.f.sync();
  const seen = [];
  store.subscribe(() => seen.push(1));
  notify(store);
  notify(store);
  env.clock.advance(120);
  assert.equal(seen.length, 1, '200 下限：120 未放行');
  env.clock.advance(100);
  assert.equal(seen.length, 2);
});

test('adaptive：40 → 基础 120；样本过期 → deferred 且窗口回落', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.cfg.patches.adaptive = true;
  env.sample = { sampledAt: Date.now(), value: 40 };
  env.f.sync();
  let seen = [];
  store.subscribe((x) => seen.push(x));
  notify(store);
  notify(store);
  env.clock.advance(130);
  assert.equal(seen.length, 2, '低 P95 不抬窗口');
  // 过期样本
  env.sample = { sampledAt: Date.now() - 60000, value: 200 };
  env.f.sync();
  assert.equal(statusOf(env, 'adaptive').appliedState, 'deferred');
  assert.equal(statusOf(env, 'adaptive').reason, 'frame-obs-unavailable');
});

test('依赖链：adaptive/quiet 缺依赖 → deferred 带原因；无 store → throttle deferred、loadOlder 三件 unverified', () => {
  const env = makeEnv({ pane: null });
  env.doc._qsAll = () => [];
  env.cfg.patches.adaptive = true;
  env.cfg.patches.quiet = true;
  env.cfg.patches.throttle = true;
  env.cfg.patches.bigSession = true;
  env.cfg.patches.pace = true;
  env.cfg.patches.backfill = true;
  env.cfg.patches.hidden = true;
  env.cfg.patches.refocus = true;
  env.f.sync();
  assert.equal(statusOf(env, 'adaptive').appliedState, 'deferred');
  assert.equal(statusOf(env, 'adaptive').reason, 'needs-throttle');
  assert.equal(statusOf(env, 'quiet').reason, 'needs-throttle');
  assert.equal(statusOf(env, 'throttle').appliedState, 'deferred');
  assert.equal(statusOf(env, 'throttle').reason, 'store-not-found');
  for (const id of ['bigSession', 'pace', 'backfill']) {
    assert.equal(statusOf(env, id).appliedState, 'unverified', id);
    assert.equal(statusOf(env, id).reason, 'store-not-found', id);
  }
  assert.equal(statusOf(env, 'hidden').appliedState, 'deferred', 'MINOR 4：hidden 依赖 throttle 实际生效');
  assert.equal(statusOf(env, 'hidden').reason, 'needs-throttle');
  assert.equal(statusOf(env, 'refocus').appliedState, 'applied', 'refocus 独立');
});

test('findRawStore：身份校验 + hook 链形态 + pane 换代缓存', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  assert.equal(env.f.findRawStore(env.pane), store, 'memoizedProps 链发现');
  // hook 链
  const store2 = makeStore({ rows: [] });
  const pane2 = makePane(store2, { hookChain: true });
  assert.equal(env.f.findRawStore(pane2), store2, 'memoizedState hook 链发现');
  // subscribe.length !== 1 拒绝
  const bad = makeStore({ rows: [] });
  bad.subscribe = function (a, b) { return function () { }; };
  const paneBad = makePane(bad);
  assert.equal(env.f.findRawStore(paneBad), null, '带 selector 的 subscribe 不认');
  // 缺 loadOlder 拒绝
  const noLo = { subscribe: (cb) => () => { }, getState: () => ({}) };
  const paneNoLo = makePane(noLo);
  assert.equal(env.f.findRawStore(paneNoLo), null, 'loadOlder 缺失不认');
  // 换代缓存：同 pane 同 generation 复用；generation 变化重搜
  env.pane.setAttribute('data-session-generation', 'g1');
  const hit1 = env.f.findRawStore(env.pane);
  assert.equal(hit1, store);
  env.pane['__reactFiber$abc'] = { memoizedProps: null, memoizedState: null, return: null };
  assert.equal(env.f.findRawStore(env.pane), store, '同代缓存命中');
  env.pane.setAttribute('data-session-generation', 'g2');
  assert.equal(env.f.findRawStore(env.pane), null, '换代后重搜且搜不到');
});

test('hidden：后台 1s 尾随；回前台立即补发挂起通知', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.cfg.patches.hidden = true;
  env.doc.hidden = true;
  env.f.sync();
  const seen = [];
  store.subscribe(() => seen.push(1));
  notify(store);
  assert.equal(seen.length, 0, '后台不立即放行');
  assert.equal(env.clock.pending(), 1);
  env.clock.advance(120);
  assert.equal(seen.length, 0, '~1000ms 内不重复');
  env.clock.advance(880);
  assert.equal(seen.length, 1, '1s 尾随放行');
  // 回前台补发
  env.doc.hidden = false;
  notify(store);
  assert.equal(env.clock.pending(), 1, '后台窗口重新排定');
  const vis = env.docOn('visibilitychange');
  assert.ok(vis.length >= 1);
  vis[0]();
  assert.equal(seen.length, 2, '回前台立即补发');
  assert.equal(env.clock.pending(), 0);
});

test('refocus：blur→focus 设 700ms 保护窗（下限 400）+ 120ms 合并补发', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.cfg.patches.refocus = true;
  env.f.sync();
  assert.equal(env.winOn('blur').length, 1);
  assert.equal(env.winOn('focus').length, 1);
  env.winOn('blur')[0]();
  env.winOn('focus')[0]();
  const seen = [];
  store.subscribe(() => seen.push(1));
  notify(store);
  assert.equal(seen.length, 1, '窗口已过：回前台后首通知立即放行');
  notify(store);
  assert.equal(env.clock.pending(), 2, '保护窗内挂起尾随定时器 + 120ms 补发定时器');
  // 120ms 合并补发任务：把挂起通知冲掉（补发路径）
  env.clock.advance(120);
  assert.equal(seen.length, 2, 'refocus 120ms 补发');
  assert.equal(env.clock.pending(), 0);
  // 保护窗（真机 700ms，测试内未陈化）内下一个窗口按 400 下限
  notify(store);
  env.clock.advance(390);
  assert.equal(seen.length, 2, '400 下限：390 未放行');
  env.clock.advance(20);
  assert.equal(seen.length, 3, '400 下限届满放行');
  // 窗口陈化后回落基础 120
  env.agePerf(800);
  notify(store);
  env.clock.advance(130);
  assert.equal(seen.length, 4, 'guard 窗口结束后回落 120');
});

test('bigSession：拦截形状、分享放行、<800 放行、window 不可读 fail-closed', async () => {
  const big = Array.from({ length: 50 }, (_, i) => ({ rowId: i }));
  const store = makeStore({ rows: big, total: 900 });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.bigSession = true;
  env.f.sync();
  assert.equal(statusOf(env, 'bigSession').appliedState, 'applied');
  const p = store.loadAllOlder();
  const res = await p;
  assert.deepEqual({ ...res }, { status: 'not-enough-queries', logEpoch: 'ep1', directoryRevision: 7 });
  assert.equal(store.loadAllCalls.length, 0, '原方法未被调用');
  // 分享弹窗在场 → 放行
  env.sharePopover = { tag: 'share' };
  await store.loadAllOlder();
  assert.equal(store.loadAllCalls.length, 1, '分享场景放行');
  env.sharePopover = null;
  // 分享点击意图位 15s
  const clicks = env.docOn('click');
  assert.ok(clicks.length >= 1, 'share click 捕获监听已挂');
  clicks[0]({ target: { closest: (sel) => (sel.indexOf('conversation-share-trigger') >= 0 ? {} : null) } });
  await store.loadAllOlder();
  assert.equal(store.loadAllCalls.length, 2, '点击分享后 15s 意图放行');
  clicks[0]({ target: { closest: () => null } });
  // 小会话放行
  const small = makeStore({ rows: Array.from({ length: 10 }, (_, i) => ({ rowId: i })), total: 10 });
  const env2 = makeEnv({ store: small, pane: makePane(small) });
  env2.cfg.patches.bigSession = true;
  env2.f.sync();
  await small.loadAllOlder();
  assert.equal(small.loadAllCalls.length, 1);
  // rows.window 不可读按 0 行处理（fail-closed 宁多拦）
  const weird = makeStore({ rows: [], total: 900 });
  weird.state.snapshot.rows = { window: null, totalCount: 900 };
  const env3 = makeEnv({ store: weird, pane: makePane(weird) });
  env3.cfg.patches.bigSession = true;
  env3.f.sync();
  const r3 = await weird.loadAllOlder();
  assert.equal(r3.status, 'not-enough-queries', '不可读窗口按 0 行拦');
});

test('bigSession 关闭：还原引用 + 2s 防抖补偿只补被拦的 store；stale 退避重试', async () => {
  const big = Array.from({ length: 50 }, (_, i) => ({ rowId: i }));
  const store = makeStore({ rows: big, total: 900 });
  const origLao = store.loadAllOlder;
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.bigSession = true;
  env.f.sync();
  await store.loadAllOlder();
  assert.equal(store.loadAllCalls.length, 0);
  env.cfg.patches.bigSession = false;
  env.f.sync();
  assert.equal(store.loadAllOlder, origLao, 'loadAllOlder 还原为原引用');
  env.clock.advance(2100);
  await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  assert.equal(store.loadAllCalls.length >= 1, true, '补偿补拉被拦的 store');
  // stale → 退避重试
  const st2 = makeStore({ rows: big, total: 900 });
  st2.loadAllResult = { status: 'stale' };
  const env2 = makeEnv({ store: st2, pane: makePane(st2) });
  env2.cfg.patches.bigSession = true;
  env2.f.sync();
  await st2.loadAllOlder();
  env2.cfg.patches.bigSession = false;
  env2.f.sync();
  env2.clock.advance(2100);
  await new Promise((r) => setImmediate(r));
  const n1 = st2.loadAllCalls.length;
  assert.ok(n1 >= 1, '第一次补偿');
  env2.clock.advance(620);
  await new Promise((r) => setImmediate(r));
  assert.equal(st2.loadAllCalls.length, n1 + 1, 'stale 后 600ms 退避重试');
});

test('v505 bigSession 已在位的层被验收门卸下：按关闭同口径补偿被拦的 store，旁路撤除后不留半截目录', async () => {
  /* 审查发现（2026-11-30 第一轮 MAJOR）：复用分支的门只还原包装，不走关闭补偿；同步末句又把 WAS_APPLIED 刷成 false，
     此后关闭补丁时「登记记录 || 曾生效」两个条件皆空——真被拦过的 store 再也不补拉。 */
  const big = Array.from({ length: 50 }, (_, i) => ({ rowId: i }));
  const store = makeStore({ rows: big, total: 900 });
  const origLao = store.loadAllOlder;
  const env = makeEnv({ store, pane: makePane(store) });
  env.sb.__zusagePluginState = { hostVersion: '0.0.0-gate-test' };
  env.cfg.patches.bigSession = true;
  env.f.sync();                                   // 旁路开着（夹具默认）：装上
  assert.equal(statusOf(env, 'bigSession').appliedState, 'applied', 'harness sanity：已装');
  await store.loadAllOlder();                     // 真拦一次
  assert.equal(store.loadAllCalls.length, 0, 'harness sanity：被拦，原方法没被调');
  env.sb.__zuPatchDevBypass = false;              // 验收脚本收尾撤掉旁路，宿主没有登记
  env.f.sync();
  assert.equal(statusOf(env, 'bigSession').appliedState, 'unverified');
  assert.equal(statusOf(env, 'bigSession').reason, 'host-unverified');
  assert.equal(store.loadAllOlder, origLao, '包装撤回原引用');
  assert.equal(store.__zuPatch_bigSession, undefined, 'marker 清掉');
  // 被拦 store 的补拉：拦时记了 2s 在途窗，防抖到期后补拉
  env.clock.advance(2100);
  await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  assert.equal(store.loadAllCalls.length >= 1, true, '门卸下后补偿补拉被拦的 store（此前为 0）');
  // 一次性补偿：之后关闭补丁不再重复补拉
  const n = store.loadAllCalls.length;
  env.cfg.patches.bigSession = false;
  env.f.sync();
  env.clock.advance(5000);
  await new Promise((r) => setImmediate(r));
  assert.equal(store.loadAllCalls.length, n, '补偿只做一次');
});

test('v505 bigSession 目标换代且新目标 identity 失败：旧层仍挂在旧 store 上、保护还在，不在此时补偿；关闭补丁时关闭分支还原并补偿', async () => {
  /* 第二轮审查的负向锁定：补偿只认「验收门卸下」这一种拒绝。identity 失败发生在新目标上，
     旧层还在旧 store 上生效——这时补偿会被它自己拦掉，方向应当是「不补，等关闭」。 */
  const big = Array.from({ length: 50 }, (_, i) => ({ rowId: i }));
  const store1 = makeStore({ rows: big, total: 900 });
  const origLao = store1.loadAllOlder;
  const env = makeEnv({ store: store1, pane: makePane(store1) });
  env.cfg.patches.bigSession = true;
  env.f.sync();
  await store1.loadAllOlder();                    // 真拦一次
  assert.equal(store1.loadAllCalls.length, 0, 'harness sanity：被拦');
  assert.notEqual(store1.loadAllOlder, origLao, 'harness sanity：已装');
  const store2 = makeStore({ rows: big, total: 900 });
  store2.loadAllOlder = undefined;                 // 新目标过不了 identityCheck
  env.pane = makePane(store2);
  env.f.sync();
  assert.equal(statusOf(env, 'bigSession').appliedState, 'unverified');
  assert.equal(statusOf(env, 'bigSession').reason, 'identity');
  assert.notEqual(store1.loadAllOlder, origLao, '旧层仍挂在旧 store 上（保护还在）');
  env.clock.advance(2100);
  await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  assert.equal(store1.loadAllCalls.length, 0, '保护还在：不补偿');
  env.cfg.patches.bigSession = false;
  env.f.sync();
  assert.equal(store1.loadAllOlder, origLao, '关闭分支把旧层还原');
  env.clock.advance(2100);
  await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  assert.equal(store1.loadAllCalls.length >= 1, true, '关闭分支补偿被拦的 store');
});

test('v505 bigSession 换代目标与验收门卸下同拍：先把还挂在旧 store 上的层还原再补偿（否则补偿会被它自己拦掉）', async () => {
  /* 第二轮审查 MINOR：新目标被验收门拒绝时旧层还在旧 store 上。直接补偿的话，那一下 loadAllOlder 会穿过仍在位的
     守卫再被拦一次，补偿成了空操作。必须先还原旧层。 */
  const big = Array.from({ length: 50 }, (_, i) => ({ rowId: i }));
  const store1 = makeStore({ rows: big, total: 900 });
  const origLao = store1.loadAllOlder;
  const env = makeEnv({ store: store1, pane: makePane(store1) });
  env.sb.__zusagePluginState = { hostVersion: '0.0.0-gate-test' };
  env.cfg.patches.bigSession = true;
  env.f.sync();                                   // 旁路开着（夹具默认）：装上
  await store1.loadAllOlder();                    // 真拦一次
  assert.equal(store1.loadAllCalls.length, 0, 'harness sanity：被拦');
  env.pane = makePane(makeStore({ rows: big, total: 900 }));   // 同拍换代：新目标
  env.sb.__zuPatchDevBypass = false;              // 同拍撤旁路，宿主未登记
  env.f.sync();
  assert.equal(statusOf(env, 'bigSession').appliedState, 'unverified');
  assert.equal(statusOf(env, 'bigSession').reason, 'host-unverified');
  assert.equal(store1.loadAllOlder, origLao, '旧 store 上的层先还原');
  env.clock.advance(2100);
  await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  assert.equal(store1.loadAllCalls.length >= 1, true, '补偿真的调到了原方法');
});

test('v505 bigSession 门卸下的补偿还排在 2s 防抖里时关总开关：teardown 不丢这次补偿', async () => {
  /* 增量审查 MINOR：层被门卸下时拦期在途窗（2s）还没过，补偿走延迟分支排成定时器、WAS_APPLIED 已置 false；
     紧接着的 teardown 会清掉该定时器——它的补偿守卫若仍要求 WAS_APPLIED，这次补偿就永久丢了。 */
  const big = Array.from({ length: 50 }, (_, i) => ({ rowId: i }));
  const store = makeStore({ rows: big, total: 900 });
  const env = makeEnv({ store, pane: makePane(store) });
  env.sb.__zusagePluginState = { hostVersion: '0.0.0-gate-test' };
  env.cfg.patches.bigSession = true;
  env.f.sync();
  await store.loadAllOlder();                     // 真拦一次（拦期在途窗从现在起 2 秒）
  assert.equal(store.loadAllCalls.length, 0, 'harness sanity：被拦');
  env.sb.__zuPatchDevBypass = false;              // 撤旁路：门卸下 → 补偿落在 2s 防抖定时器里
  env.f.sync();
  assert.equal(statusOf(env, 'bigSession').appliedState, 'unverified');
  assert.equal(store.loadAllCalls.length, 0, '防抖期内还没补');
  env.cfg.enabled = false;                        // 同一代内关总开关
  env.f.sync();
  env.clock.advance(2100);
  await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  assert.equal(store.loadAllCalls.length >= 1, true, '关总开关没有丢掉这次补偿');
});

test('v505 bigSession 判定连续出错自禁用：拆层后同样补偿被拦的 store（此前只拆层不补）', async () => {
  const big = Array.from({ length: 50 }, (_, i) => ({ rowId: i }));
  const store = makeStore({ rows: big, total: 900 });
  const origLao = store.loadAllOlder;
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.bigSession = true;
  env.f.sync();
  await store.loadAllOlder();                     // 真拦一次
  assert.equal(store.loadAllCalls.length, 0, 'harness sanity：被拦');
  Object.defineProperty(store, 'state', { get() { throw new Error('state getter boom'); }, configurable: true });
  for (let i = 0; i < 8; i++) await store.loadAllOlder();   // 守卫判定异常 → 计一次错并放行原方法；第 8 次达阈值自禁用并拆层
  assert.equal(store.loadAllCalls.length, 8, '判定异常期间原方法被放行 8 次');
  assert.equal(store.loadAllOlder, origLao, '自禁用已把层拆掉');
  const n = store.loadAllCalls.length;
  env.f.sync();                                   // 同步看到自禁用态：补偿被拦的 store
  assert.equal(statusOf(env, 'bigSession').appliedState, 'selfDisabled');
  env.clock.advance(2100);
  await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  assert.equal(store.loadAllCalls.length >= n + 1, true, '自禁用拆层后补偿被拦的 store');
  const n2 = store.loadAllCalls.length;
  env.cfg.patches.bigSession = false;
  env.f.sync();
  env.clock.advance(5000);
  await new Promise((r) => setImmediate(r));
  assert.equal(store.loadAllCalls.length, n2, '补偿只做一次');
});

test('pace：首调豁免、滚动触发 + >3000 行 + 600ms 间隔才 skip；skip 不碰原方法', () => {
  const rows = Array.from({ length: 4000 }, (_, i) => ({ rowId: i }));
  const store = makeStore({ rows, total: 4000 });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.pace = true;
  env.f.sync();
  assert.equal(statusOf(env, 'pace').appliedState, 'applied');
  // 首调豁免（无滚动信号也放行）
  store.loadOlder();
  assert.equal(store.loadOlderCalls.length, 1, '首调豁免');
  // 滚动信号 → 滚动触发判定（先陈化出挂载 5s 豁免窗）
  const scroll = env.docOn('scroll');
  assert.ok(scroll.length >= 1, '滚动捕获监听已挂');
  env.agePerf(6000);
  scroll[0]({ target: { matches: (sel) => sel.indexOf('data-v4-timeline-scroll') >= 0 } });
  store.loadOlder();
  assert.equal(store.loadOlderCalls.length, 2, '距上次放行 <600ms 前的首次滚动触发放行');
  const p = store.loadOlder();
  assert.ok(p && typeof p.then === 'function');
  return p.then((v) => {
    assert.equal(v, undefined, 'skip 返回已结算空 promise');
    assert.equal(store.loadOlderCalls.length, 2, 'skip 不碰原方法');
    // 间隔陈化（pace 的 600ms 间隔按性能时钟计）后再滚再放行
    env.agePerf(650);
    scroll[0]({ target: { matches: () => true } });
    store.loadOlder();
    assert.equal(store.loadOlderCalls.length, 3, '间隔过后滚动触发再放行');
    // 小窗口（≤3000 行）不 skip
    store.state.snapshot.rows.window = rows.slice(0, 100);
    store.state.snapshot.rows.totalCount = 100;
    scroll[0]({ target: { matches: () => true } });
    store.loadOlder();
    store.loadOlder();
    assert.equal(store.loadOlderCalls.length, 5, '小窗口两次都放行');
  });
});

test('backfill：切换后 30s 无参 → orig(120)；显式 60/undefined → 直通；draft 切换不生效', async () => {
  const rows = Array.from({ length: 2000 }, (_, i) => ({ rowId: i }));
  const store = makeStore({ rows, total: 5000 });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.backfill = true;
  env.f.sync();
  assert.equal(statusOf(env, 'backfill').appliedState, 'applied');
  const sidMO = env.MO.all.find((m) => m.obs.length && m.obs[0].o.attributeFilter && m.obs[0].o.attributeFilter.indexOf('data-session-id') >= 0);
  assert.ok(sidMO, 'backfill 也挂 sid 探针');
  env.pane.setAttribute('data-session-id', 'sess_b2');
  sidMO.emit([{ target: env.pane, attributeName: 'data-session-id', oldValue: 'sess_a2' }]);
  await store.loadOlder();
  assert.deepEqual(store.loadOlderCalls[0], [120], '切换后无参补页 60→120');
  await store.loadOlder(60);
  assert.deepEqual(store.loadOlderCalls[1], [60], '显式参数原样直通');
  await store.loadOlder(undefined);
  assert.equal(store.loadOlderCalls[2].length, 1, '显式 undefined 直通且不计数');
  await store.loadOlder();
  assert.deepEqual(store.loadOlderCalls[3], [120], '30s 窗口内继续生效');
  // draft 切换不写窗口
  env.pane.setAttribute('data-session-id', 'draft');
  sidMO.emit([{ target: env.pane, attributeName: 'data-session-id', oldValue: 'sess_b2' }]);
  await store.loadOlder(60);
  assert.deepEqual(store.loadOlderCalls[4], [60]);
});

test('pace + backfill 共享层：pace skip 不消耗 120 行页；层卸下后双双 off', async () => {
  const rows = Array.from({ length: 4000 }, (_, i) => ({ rowId: i }));
  const store = makeStore({ rows, total: 4000 });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.pace = true;
  env.cfg.patches.backfill = true;
  env.f.sync();
  assert.equal(statusOf(env, 'pace').appliedState, 'applied');
  assert.equal(statusOf(env, 'backfill').appliedState, 'applied');
  env.agePerf(6000);   // 出挂载 5s 豁免窗
  const sidMO = env.MO.all.find((m) => m.obs.length && m.obs[0].o.attributeFilter.indexOf('data-session-id') >= 0);
  env.pane.setAttribute('data-session-id', 'sess_c');
  sidMO.emit([{ target: env.pane, attributeName: 'data-session-id', oldValue: 'sess_d' }]);
  const scroll = env.docOn('scroll')[0];
  scroll({ target: { matches: () => true } });
  // 调用序：首调豁免放行 → 滚动触发首次放行（设定 600ms 间隔）→ 间隔内滚动触发 → skip
  await store.loadOlder();
  await store.loadOlder();
  await store.loadOlder();
  assert.equal(store.loadOlderCalls.length, 2, 'skip 的调用不消耗页也不碰原方法（放行 2 次）');
  assert.deepEqual(store.loadOlderCalls[0], [], 'rows>3000 时 backfill 直通（不改 120）');
  assert.deepEqual(store.loadOlderCalls[1], []);
  // 间隔陈化后放行
  env.agePerf(650);
  await store.loadOlder();
  assert.equal(store.loadOlderCalls.length, 3, '间隔过后再放行');
  env.cfg.patches.pace = false;
  env.cfg.patches.backfill = false;
  env.f.sync();
  assert.equal(statusOf(env, 'pace').appliedState, 'off');
  assert.equal(statusOf(env, 'backfill').appliedState, 'off');
  const lo = store.loadOlder;
  await store.loadOlder(60);
  assert.deepEqual(store.loadOlderCalls[3], [60], '还原后原方法直通');
  assert.equal(store.loadOlder, lo);
});

test('T1：包装语义不变（参数/返回 id/异常传播/clear）、≥50ms 才记、字符串直通、自任务排除', async () => {
  const env = makeEnv({});
  const origTimeout = env.sb.window.setTimeout;
  const origInterval = env.sb.window.setInterval;
  env.cfg.observations.timer = true;
  env.f.sync();
  assert.equal(statusOf(env, 'timer').appliedState, 'applied');
  assert.notEqual(env.sb.window.setTimeout, origTimeout);
  assert.notEqual(env.sb.window.setInterval, origInterval);

  // 参数透传 + 返回定时器 id + clear 语义
  const argsSeen = [];
  let ret = null;
  const id = env.sb.window.setTimeout(function (a, b) { ret = 42; argsSeen.push([a, b]); }, 25, 'x', 9);
  assert.equal(typeof id, 'number', '返回原始形态的定时器 id');
  env.clock.advance(30);
  assert.deepEqual(argsSeen[0], ['x', 9], '第三参起透传');
  assert.equal(ret, 42);
  const id2 = env.sb.window.setTimeout(() => { throw new Error('never'); }, 50);
  env.sb.clearTimeout(id2);
  env.clock.advance(100);
  assert.equal(env.timerRecords.length, 0, 'clear 掉的不执行');

  // ≥50ms 才记 + rec 形状 + 异常传播且已记录
  const t = env.timerRecords;
  let threw = false;
  const id3 = env.sb.window.setTimeout(function busyThrow() {
    busyMs(60);
    throw new Error('boom');
  }, 5);
  try { env.clock.advance(10); } catch (e) { threw = true; }
  assert.equal(threw, true, '回调异常原样抛出');
  await new Promise((r) => setImmediate(r));
  assert.equal(t.length, 1, '异常路径也记录（finally）');
  assert.equal(t[0].kind, 'timeout');
  assert.ok(t[0].ms >= 50, '≥50ms 才记录');
  assert.equal(t[0].interval, 5);
  assert.equal(t[0].name, 'busyThrow');
  assert.equal(typeof t[0].t, 'number');
  assert.equal(typeof t[0].mt, 'number');
  assert.equal(typeof t[0].loc, 'string');

  // 快回调不记
  const n0 = t.length;
  env.sb.window.setTimeout(function fast() { ret = 1; }, 5);
  env.clock.advance(10);
  assert.equal(t.length, n0, '快回调不记');

  // interval 形态（用完即清，防残留回调污染后续计数）
  const iv = env.sb.window.setInterval(function busyTick() { busyMs(55); }, 10);
  env.clock.advance(35);
  await new Promise((r) => setImmediate(r));
  const last = t[t.length - 1];
  assert.equal(last.kind, 'interval');
  assert.equal(last.interval, 10);
  env.sb.clearInterval(iv);
  env.clock.advance(15);

  // 字符串 handler 原样直通（不包装）
  const before = env.clock.lastFn();
  env.sb.window.setTimeout('console.log("raw")', 5);
  assert.equal(typeof env.clock.lastFn(), 'string', '字符串 handler 未被包装');
  env.clock.advance(5);

  // 自任务排除
  const n1 = t.length;
  const ownTask = function ownBusy() { busyMs(55); };
  ownTask.__zuOwnTask = 'turnstats.flush';
  env.sb.window.setTimeout(ownTask, 5);
  env.clock.advance(10);
  await new Promise((r) => setImmediate(r));
  assert.equal(t.length, n1, '__zuOwnTask 不入 T1 归因');

  // 关闭 → 逐字节还原
  env.cfg.observations.timer = false;
  env.f.sync();
  assert.equal(env.sb.window.setTimeout, origTimeout, 'setTimeout 还原为原引用');
  assert.equal(env.sb.window.setInterval, origInterval, 'setInterval 还原为原引用');
});

/* v503（perf-patches.md（git 历史） T1 采样）：短定时的调度栈按回调函数采样。沙箱与测试同属一个 Error 构造器
 * （makeEnv 直接透传），包住 captureStackTrace 计数即抓栈次数。 */
test('T1 v503：同一 handler 的高频短定时按 1/10 复采调度栈，长定时每次都抓', () => {
  const env = makeEnv({});
  env.cfg.observations.timer = true;
  env.f.sync();
  assert.equal(statusOf(env, 'timer').appliedState, 'applied');
  const realCapture = Error.captureStackTrace;
  let captures = 0;
  Error.captureStackTrace = function (err, ctor) { captures++; return realCapture.call(this, err, ctor); };
  try {
    const hot = function hotShort() {};
    for (let i = 0; i < 1000; i++) env.sb.window.setTimeout(hot, 0);
    // 首次必抓 1 次；之后 999 次每 10 次抓 1 次（采样计数 10、20、…、990）= 99 次
    assert.equal(captures, 100, '1000 次同 handler 短定时只抓 100 次栈（改前 1000 次）');
    const other = function anotherShort() {};
    env.sb.window.setTimeout(other);
    assert.equal(captures, 101, '新 handler 首次必抓（delay 缺省也算短定时）');
    const long = function longTimer() {};
    for (let i = 0; i < 5; i++) env.sb.window.setTimeout(long, 50);
    assert.equal(captures, 106, '长定时（delay ≥ 50）不采样');
    const longInterval = function longTick() {};
    env.sb.window.setInterval(longInterval, 200);
    env.sb.clearInterval(env.sb.window.setInterval(longInterval, 200));
    assert.equal(captures, 108, 'setInterval 同款');
    env.sb.window.setTimeout('console.log(1)', 0);
    assert.equal(captures, 108, '字符串 handler 不抓');
    env.clock.advance(500);   // 清空待执行回调
  } finally { Error.captureStackTrace = realCapture; }
});

test('T1 v503：未复采的短定时回调超阈值时，仍按该 handler 已抓的栈归因', async () => {
  const env = makeEnv({});
  env.cfg.observations.timer = true;
  env.f.sync();
  const handler = function sampledBusy() { busyMs(55); };
  env.sb.window.setTimeout(handler, 0);   // 首次：抓栈
  env.sb.window.setTimeout(handler, 0);   // 第二次：未复采，复用上一次的栈
  env.clock.advance(5);
  await new Promise((r) => setImmediate(r));
  assert.equal(env.timerRecords.length, 2, '两次慢回调都记录');
  for (const rec of env.timerRecords) {
    assert.equal(rec.name, 'sampledBusy');
    assert.equal(rec.interval, 0);
    assert.match(rec.loc, /^overlay-perf-patches\.test\.cjs:\d+:\d+$/, '调用点 = 本文件里调度它的位置');
  }
  assert.equal(env.timerRecords[1].loc, env.timerRecords[0].loc, '未复采的那次沿用同一调用点');
});

test('T1 v503：WeakMap 不可用的极简沙箱退回每次都抓', () => {
  const env = makeEnv({});
  env.sb.WeakMap = undefined;
  env.cfg.observations.timer = true;
  env.f.sync();
  assert.equal(statusOf(env, 'timer').appliedState, 'applied');
  const realCapture = Error.captureStackTrace;
  let captures = 0;
  Error.captureStackTrace = function (err, ctor) { captures++; return realCapture.call(this, err, ctor); };
  try {
    const hot = function hotShort() {};
    for (let i = 0; i < 20; i++) env.sb.window.setTimeout(hot, 0);
    assert.equal(captures, 20, '没有缓存就每次都抓（行为同改前）');
    env.clock.advance(5);
  } finally { Error.captureStackTrace = realCapture; }
});

test('T1：window 定时器被冻结 → unverified timer-frozen，引用不变', () => {
  const env = makeEnv({});
  const origTimeout = env.sb.window.setTimeout;
  Object.defineProperty(env.sb.window, 'setTimeout', { value: origTimeout, writable: false, configurable: true });
  env.cfg.observations.timer = true;
  env.f.sync();
  assert.equal(statusOf(env, 'timer').appliedState, 'unverified');
  assert.equal(statusOf(env, 'timer').reason, 'timer-frozen');
  assert.equal(env.sb.window.setTimeout, origTimeout);
  Object.defineProperty(env.sb.window, 'setTimeout', { value: origTimeout, writable: true, configurable: true });
});

test('常量 style：mask 规则随补丁退役移除、旧根属性每拍摘除；paneSwitch 420ms 保护窗', () => {
  const env = makeEnv({});
  env.msgLayer = { tag: 'layer' };            // 消息层在场也不再读它的遮罩：退役后没有任何分支需要它
  env.cfg.patches.mask = true;                // 旧配置里残留的值：不再进补丁键表，同步不当它是补丁
  env.f.sync();
  assert.equal(env.f.status().find((e) => e.patchId === 'mask'), undefined, 'mask 已退役：状态表没有它的行');
  assert.equal(env.doc.styleEl(), null, '无补丁生效不注 style');
  assert.equal(env.docOn('scroll').length, 0, 'pace 关着：不挂滚动监听（原先只有 mask 需要它）');
  env.doc._attrs['data-zu-patch-mask'] = '1';   // 旧代没走撤场留下的根属性
  env.f.sync();
  assert.equal(env.doc._attrs['data-zu-patch-mask'], undefined, '每拍同步开头摘掉旧代留下的 mask 根属性');
  env.cfg.patches.mask = false;
  // paneSwitch：MO 双信号 → 420ms 属性
  paneOn(env);
  env.cfg.patches.paneSwitch = true;
  env.f.sync();
  assert.equal(statusOf(env, 'paneSwitch').appliedState, 'applied');
  assert.ok(env.doc.styleEl(), 'style 已注入');
  const css = env.doc.styleEl().textContent;
  assert.ok(css.indexOf('content-visibility') < 0, 'cv 规则已退役');
  assert.ok(css.indexOf('data-zu-patch-cv') < 0, 'cv 根属性选择器已退役');
  assert.ok(css.indexOf('data-zu-patch-mask') < 0, 'mask 规则已退役');
  assert.ok(css.indexOf('data-zu-patch-paneSwitch') >= 0, 'paneSwitch 规则在');
  const paneMO = env.MO.all.find((m) => m.obs.length && m.obs[0].o.attributeFilter.indexOf('aria-hidden') >= 0);
  assert.ok(paneMO, 'pane 探针已挂');
  env.frame.aria = 'true';
  paneMO.emit([{ target: env.frame, attributeName: 'aria-hidden' }]);
  assert.equal(env.doc._attrs['data-zu-patch-paneSwitch'], '1');
  env.clock.advance(430);
  assert.equal(env.doc._attrs['data-zu-patch-paneSwitch'], undefined, '420ms 到期摘除');
});

test('宿主验证门覆盖非包装类补丁：无 dev bypass 时 paneSwitch/paneHold/refocus 一律 unverified host-unverified 且不生效', () => {
  /* 冻结接口 §B.6：未登记的补丁即使配置开启也只到 unverified、不安装。2026-11-29 真机验收里 mask 在
     未登记宿主上直接 applied——这几个直接改 CSS 属性 / 挂监听 / DOM 契约的分支原先绕过了验证门。 */
  const env = makeEnv({});
  env.turnUnit = { tag: 'turn' };
  paneOn(env);
  env.sb.__zuPatchDevBypass = false;    // 无旁路 = 用户真实环境
  for (const id of ['paneSwitch', 'paneHold', 'refocus', 'hidden']) env.cfg.patches[id] = true;
  const winLsBefore = ['visibilitychange', 'blur', 'focus'].map((t) => env.winOn(t).length);
  env.f.sync();
  for (const id of ['paneSwitch', 'paneHold', 'refocus']) {
    assert.equal(statusOf(env, id).appliedState, 'unverified', id);
    assert.equal(statusOf(env, id).reason, 'host-unverified', id);
  }
  assert.equal(env.doc.styleEl(), null, '无补丁生效不注 style');
  assert.equal(env.docOn('scroll').length, 0, 'pace 关着：不挂滚动监听');
  assert.equal(env.MO.all.find((m) => m.obs.length && m.obs[0].o.attributeFilter && m.obs[0].o.attributeFilter.indexOf('aria-hidden') >= 0), undefined, 'paneSwitch 不挂 pane 探针');
  ['visibilitychange', 'blur', 'focus'].forEach((t, i) => assert.equal(env.winOn(t).length, winLsBefore[i], 'refocus 不挂 ' + t + ' 监听'));
  assert.equal(env.docOn('visibilitychange').length, 0, 'refocus / hidden 未过门：不挂 visibilitychange 监听（按「关闭」同款）');
  // 状态型补丁同门（2026-11-30 审查补门）：quiet 与上面几项一样先过宿主验证门——门没放行就是 unverified，
  // 不再落到 needs-throttle（依赖判定排在门之后）
  env.cfg.patches.quiet = true;
  env.f.sync();
  assert.equal(statusOf(env, 'quiet').appliedState, 'unverified');
  assert.equal(statusOf(env, 'quiet').reason, 'host-unverified');
  // 同一环境打开 dev bypass → 几项全部真正生效：差别只在验证门
  env.sb.__zuPatchDevBypass = true;
  env.f.sync();
  for (const id of ['paneSwitch', 'paneHold', 'refocus']) assert.equal(statusOf(env, id).appliedState, 'applied', id);
  assert.equal(env.docOn('scroll').length, 0, 'pace 关着：过门后也不挂滚动监听');
  assert.equal(env.docOn('visibilitychange').length, 1, '过门后挂上可见性监听');
  // 宿主升级后掉出白名单（旁路撤回）→ 同一拍撤干净已生效部分，不残留
  env.sb.__zuPatchDevBypass = false;
  env.f.sync();
  assert.equal(statusOf(env, 'paneSwitch').reason, 'host-unverified');
  assert.equal(env.docOn('visibilitychange').length, 0, '掉出白名单后可见性监听一并摘除');
});

test('状态型补丁过宿主验证门：宿主只登记了 throttle 时 adaptive/switchGuard/hidden/quiet 不因包装生效而跟着 applied，后台也不切 1s 窗', () => {
  /* 冻结接口 §B.6 的门按补丁登记：验收只过了包装类的宿主上 throttle 会 applied，而 adaptive / switchGuard /
     hidden / quiet 的生效点在 throttle 包装的分支里、只认 applied 状态。2026-11-29 的补门只覆盖了 refocus /
     paneHold / paneSwitch（及当时在册、现已退役的 mask），这四个漏了（2026-11-30 审查）——未登记的宿主上也会直接生效。 */
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  const VER = '0.0.0-gate-test';
  env.sb.__zusagePluginState = { hostVersion: VER };
  for (const id of ['throttle', 'adaptive', 'switchGuard', 'hidden', 'quiet']) env.cfg.patches[id] = true;
  env.sb.__zuPatchDevBypass = true;
  assert.equal(env.f.hostsVerify(VER, ['throttle']), true, '旁路下登记：本宿主版本只验证了 throttle');
  env.sb.__zuPatchDevBypass = false;    // 用户真实环境
  env.doc.hidden = true;
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied', 'harness sanity：throttle 已登记 → 包装生效');
  for (const id of ['adaptive', 'switchGuard', 'hidden', 'quiet']) {
    assert.equal(statusOf(env, id).appliedState, 'unverified', id);
    assert.equal(statusOf(env, id).reason, 'host-unverified', id);
    assert.equal(env.f.hostVerified(id), false, id);
  }
  // 生效点只认 applied：文档隐藏时后台窗口仍是常规合并窗（首通知立即、后续 120ms 尾随），不切 1s
  const seen = [];
  store.subscribe(() => seen.push(1));
  notify(store);
  notify(store);
  assert.equal(seen.length, 1, 'hidden 未过门：后台仍是常规窗口——首通知立即放行（过门后首通知也要等 1s）');
  env.clock.advance(300);
  assert.equal(seen.length, 2, 'hidden 未过门：后台合并通知按 120ms 尾随放行');
  // 补登记 hidden：同一环境 hidden → applied，后台切 1s 窗
  env.sb.__zuPatchDevBypass = true;
  assert.equal(env.f.hostsVerify(VER, ['hidden']), true);
  env.sb.__zuPatchDevBypass = false;
  env.f.sync();
  assert.equal(statusOf(env, 'hidden').appliedState, 'applied');
  assert.equal(statusOf(env, 'adaptive').appliedState, 'unverified', '其余三项仍未登记');
  const seen2 = [];
  store.subscribe(() => seen2.push(1));
  notify(store);
  env.clock.advance(300);
  assert.equal(seen2.length, 0, '过门后后台 1s 内不放行');
  env.clock.advance(700);
  assert.equal(seen2.length, 1, '1s 尾随放行');
  env.clock.advance(0);
  assert.equal(env.clock.pending(), 0, '无残留定时器');
});

test('v505 旁路撤除后已在位的层随门卸下：throttle（复用路径）与 T1 定时器包装都还原并标 unverified，重新登记后可再装', () => {
  /* 2026-11-30 真机验收实证：验收脚本异常收尾先撤了旁路，throttle 的包装留在了位、状态还是 applied——
     zuPatchInstall 的复用分支先于验收门返回；T1 的门不过分支也只改状态、不卸包装。 */
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  const VER = '0.0.0-gate-test';
  env.sb.__zusagePluginState = { hostVersion: VER };
  env.cfg.patches.throttle = true;
  env.cfg.observations.timer = true;
  const origSubscribe = store.subscribe, rawTimeout = env.sb.setTimeout;
  env.f.sync();                                   // 旁路开着（夹具默认）：装上
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.equal(statusOf(env, 'timer').appliedState, 'applied', 'harness sanity：T1 已装');
  assert.notEqual(store.subscribe, origSubscribe);
  assert.notEqual(env.sb.setTimeout, rawTimeout);
  env.sb.__zuPatchDevBypass = false;              // 验收脚本收尾撤掉旁路，宿主没有登记
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'unverified');
  assert.equal(statusOf(env, 'throttle').reason, 'host-unverified');
  assert.equal(statusOf(env, 'timer').appliedState, 'unverified');
  assert.equal(statusOf(env, 'timer').reason, 'host-unverified');
  assert.equal(store.subscribe, origSubscribe, 'throttle 包装撤回原引用');
  assert.equal(store.__zuPatch_throttle, undefined, 'marker 清掉');
  assert.equal(env.sb.setTimeout, rawTimeout, 'T1 包装撤回原定时器');
  assert.equal(env.f.timerProbeState().installed, false);
  // 重新登记：同一环境再 sync 即装回
  env.sb.__zuPatchDevBypass = true;
  assert.equal(env.f.hostsVerify(VER, ['throttle', 'timer']), true);
  env.sb.__zuPatchDevBypass = false;
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.equal(statusOf(env, 'timer').appliedState, 'applied');
  assert.notEqual(store.subscribe, origSubscribe);
  assert.notEqual(env.sb.setTimeout, rawTimeout);
  env.cfg.patches.throttle = false;
  env.cfg.observations.timer = false;
  env.f.sync();
  assert.equal(store.subscribe, origSubscribe, '收尾：store 回原引用');
  assert.equal(env.sb.setTimeout, rawTimeout, '收尾：定时器回原引用');
});

test('switchGuard 未过宿主验证门：不因它挂 sid 探针；登记后依赖缺失仍保留探针', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  const VER = '0.0.0-gate-test';
  env.sb.__zusagePluginState = { hostVersion: VER };
  const sidProbe = () => env.MO.all.find((m) => m.obs.length && m.obs[0].o.attributeFilter && m.obs[0].o.attributeFilter.indexOf('data-session-id') >= 0);
  env.cfg.patches.switchGuard = true;    // 只开 switchGuard：throttle 未启用
  env.sb.__zuPatchDevBypass = false;
  env.f.sync();
  assert.equal(statusOf(env, 'switchGuard').appliedState, 'unverified');
  assert.equal(sidProbe(), undefined, '未过门：不挂探针');
  env.sb.__zuPatchDevBypass = true;
  assert.equal(env.f.hostsVerify(VER, ['switchGuard']), true);
  env.sb.__zuPatchDevBypass = false;
  env.f.sync();
  assert.equal(statusOf(env, 'switchGuard').appliedState, 'deferred', '过门后：throttle 未启用 → needs-throttle');
  assert.equal(statusOf(env, 'switchGuard').reason, 'needs-throttle');
  assert.ok(sidProbe(), '依赖缺失不释放探针（探针同时服务换代检测）');
});

test('外部冲突 fail-closed：已装补丁被还原 + 全部 deferred；清除后恢复安装', () => {
  const store = makeStore({ rows: [] });
  const origSub = store.subscribe;
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.f.sync();
  assert.notEqual(store.subscribe, origSub);
  env.f.external({ timerWrapped: 1 });
  assert.equal(store.subscribe, origSub, '外部在场 → 已装补丁还原');
  assert.equal(statusOf(env, 'throttle').appliedState, 'deferred');
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'deferred', '冲突期间 sync 保持 deferred');
  assert.equal(store.subscribe, origSub);
  env.f.external(null);
  env.f.sync();
  assert.notEqual(store.subscribe, origSub, '冲突清除后重新安装');
});

test('dispose：包装/监听/observer/CSS/定时器一撤即净', () => {
  const rows = Array.from({ length: 4000 }, (_, i) => ({ rowId: i }));
  const store = makeStore({ rows, total: 4000 });
  const origSub = store.subscribe;
  const origLo = store.loadOlder;
  const origLao = store.loadAllOlder;
  const env = makeEnv({ store, pane: makePane(store) });
  const origTimeout = env.sb.window.setTimeout;
  const origInterval = env.sb.window.setInterval;
  paneOn(env);
  env.msgLayer = { tag: 'layer' };
  env.cfg.patches.throttle = true;
  env.cfg.patches.pace = true;
  env.cfg.patches.bigSession = true;
  env.cfg.observations.timer = true;
  env.f.sync();
  assert.notEqual(store.subscribe, origSub);
  assert.notEqual(store.loadOlder, origLo);
  assert.notEqual(store.loadAllOlder, origLao);
  env.f.dispose();
  assert.equal(store.subscribe, origSub, 'subscribe 逐字节还原');
  assert.equal(store.loadOlder, origLo, 'loadOlder 逐字节还原');
  assert.equal(store.loadAllOlder, origLao, 'loadAllOlder 逐字节还原');
  assert.equal(env.sb.window.setTimeout, origTimeout, 'window.setTimeout 逐字节还原');
  assert.equal(env.sb.window.setInterval, origInterval, 'window.setInterval 逐字节还原');
  assert.equal(env.doc.styleEl(), null, 'style 移除');
  assert.equal(env.docOn('scroll').length, 0, '滚动监听移除');
  assert.equal(env.docOn('visibilitychange').length, 0, 'visibility 监听移除');
  assert.equal(env.winOn('focus').length, 0, 'focus 监听移除');
  assert.equal(env.docOn('click').length, 0, 'share click 监听移除');
  for (const m of env.MO.all) assert.equal(m.disconnected, true, 'MO 全部断开');
  assert.equal(env.sb.window.__zuPatchRegistry, undefined, '注册表锚撤除');
  assert.equal(env.clock.pending(), 0, '无残留定时器');
});

test('M1 外部已包装宿主方法：首装 conflict 不叠层，全局冲突点亮、其余补丁一并暂停', () => {
  const store = makeStore({ rows: [] });
  const origSub = store.subscribe;
  const external = function (cb) { return origSub.call(store, cb); };
  store.subscribe = external;
  Object.defineProperty(external, '__lagfixThrottle', { value: 1, configurable: true });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.cfg.patches.bigSession = true;
  env.f.sync();
  const st = statusOf(env, 'throttle');
  assert.equal(st.appliedState, 'conflict', '首装即拦（不依赖 30 秒检测先行）');
  assert.ok(st.reason.indexOf('external-wrap:') === 0, 'reason: ' + st.reason);
  assert.ok(store.subscribe === external, '未在包装之上叠层');
  assert.equal(store.__zuPatch_throttle, undefined, '未写 marker');
  const cf = env.f.conflict();
  assert.ok(cf && cf.signals.indexOf('external-wrap') >= 0, '信号已喂给全局冲突态');
  assert.equal(statusOf(env, 'bigSession').appliedState, 'deferred', '其余补丁一并暂停');
  // 标记仍在（清冲突后重 sync 仍拒装）
  env.f.external(null);
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'conflict');
  assert.ok(store.subscribe === external, '仍不叠层');
});

test('M1 wrapSignals：引用漂移 → wrap-replaced；重复探测不叠加', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.f.sync();
  const noTimer = (sigs) => sigs.filter((s) => s.kind !== 'wrap-timer');
  assert.equal(JSON.stringify(noTimer(env.f.wrapSignals())), '[]', '干净 store 无 store 类信号');
  const ourWrapped = store.subscribe;
  const external2 = function (cb) { return ourWrapped.call(store, cb); };
  store.subscribe = external2;
  const sigs = noTimer(env.f.wrapSignals());
  assert.equal(sigs.length, 1);
  assert.equal(sigs[0].kind, 'wrap-replaced');
  assert.equal(sigs[0].detail, 'subscribe');
  assert.equal(JSON.stringify(noTimer(env.f.wrapSignals())), JSON.stringify(sigs), '重复探测不叠加');
});

test('M1 wrapSignals：store 方法 __lagfix 标记 → wrap-store 且 detail 带属性名', () => {
  const store = makeStore({ rows: [] });
  Object.defineProperty(store.loadAllOlder, '__lagfixLoadAll', { value: 1, configurable: true });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.f.sync();
  const sigs = env.f.wrapSignals().filter((s) => s.kind !== 'wrap-timer');
  assert.equal(sigs.length, 1);
  assert.equal(sigs[0].kind, 'wrap-store');
  assert.ok(sigs[0].detail.indexOf('loadAllOlder.__lagfixLoadAll') >= 0, 'detail: ' + sigs[0].detail);
});

test('M1 wrapSignals：store ownKeys 抛错 → probe-error；安装硬门同判 conflict', () => {
  const store = makeStore({ rows: [] });
  const proxy = new Proxy(store, { ownKeys() { throw new Error('boom'); } });
  const env = makeEnv({ store: proxy, pane: makePane(proxy) });
  env.cfg.patches.throttle = true;
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'conflict', '硬门探测异常 fail-closed');
  assert.equal(statusOf(env, 'throttle').reason, 'external-wrap:probe-error');
  const esigs = env.f.wrapSignals();
  assert.equal(esigs.length, 1);
  assert.equal(esigs[0].kind, 'probe-error');
});

test('M1 wrapSignals：window 定时器非原生 → wrap-timer；T1 自有包装不算', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  let sigs = env.f.wrapSignals();
  assert.ok(!sigs.some((s) => s.kind === 'wrap-timer'), '平台基线定时器（带原生名标记的桩）不报');
  const keepTO = env.sb.window.setTimeout, keepIV = env.sb.window.setInterval;
  env.sb.window.setTimeout = function fakeTO() { return 1; };
  env.sb.window.setInterval = function fakeIV() { return 2; };
  sigs = env.f.wrapSignals();
  assert.ok(sigs.some((s) => s.kind === 'wrap-timer' && s.detail === 'setTimeout'));
  assert.ok(sigs.some((s) => s.kind === 'wrap-timer' && s.detail === 'setInterval'));
  env.sb.window.setTimeout = keepTO;
  env.sb.window.setInterval = keepIV;
  env.cfg.observations.timer = true;
  env.f.sync();
  assert.equal(statusOf(env, 'timer').appliedState, 'applied');
  sigs = env.f.wrapSignals();
  assert.ok(!sigs.some((s) => s.kind === 'wrap-timer'), '本插件 T1 包装排除');
});

test('zuPatchTimerProbeState：installed / lost / 双 false 三态（只读）', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  const t0 = env.f.timerProbeState();
  assert.equal(t0.installed, false, '从未安装');
  assert.equal(t0.lost, false, '从未安装');
  env.cfg.observations.timer = true;
  env.f.sync();
  const t1 = env.f.timerProbeState();
  assert.equal(t1.installed, true);
  assert.equal(t1.lost, false);
  const wrapped = env.sb.window.setTimeout;
  env.sb.window.setTimeout = function fake() { return 0; };
  const t2 = env.f.timerProbeState();
  assert.equal(t2.installed, false, '引用被换 → lost');
  assert.equal(t2.lost, true, '引用被换 → lost');
  env.sb.window.setTimeout = wrapped;
  env.cfg.observations.timer = false;
  env.f.sync();
  const t3 = env.f.timerProbeState();
  assert.equal(t3.installed, false, '正常卸载双 false');
  assert.equal(t3.lost, false, '正常卸载双 false');
});

test('M2 总开关关闭：teardown 先还原再补偿，被拦 store 被补拉（补偿不被自己的包装吞掉）', async () => {
  const big = Array.from({ length: 50 }, (_, i) => ({ rowId: i }));
  const store = makeStore({ rows: big, total: 900 });
  const origLao = store.loadAllOlder;
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.bigSession = true;
  env.f.sync();
  await store.loadAllOlder();
  assert.equal(store.loadAllCalls.length, 0, '已被拦截');
  env.cfg.enabled = false;   // 总开关关（patches.bigSession 配置仍为 true）
  env.f.sync();
  assert.equal(store.loadAllOlder, origLao, '包装已先还原');
  assert.equal(statusOf(env, 'bigSession').appliedState, 'off');
  assert.ok(env.clock.pending() >= 1, '补偿在 2s 防抖窗内排定');
  env.clock.advance(2100);
  await new Promise((r) => setImmediate(r));
  assert.ok(store.loadAllCalls.length >= 1, '总开关关闭后补偿补拉（M2）');
});

test('M3 会话切换换 store：脏标记驱动下一帧强制重装，新 store 被治理、旧包装被撤', () => {
  const storeA = makeStore({ rows: [] });
  const origSubA = storeA.subscribe;
  const env = makeEnv({ store: storeA, pane: makePane(storeA), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };   // 门面签名读取 thresholds
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;
  env.cfg.patches.switchGuard = true;   // sid 探针随 switchGuard/backfill 挂载（生产同链）
  boot.syncModules();   // 首帧：安装
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.notEqual(storeA.subscribe, origSubA, 'A 已包装');
  // 会话切换：新 store 实例 + pane generation 推进 + sid MO 触发
  const storeB = makeStore({ rows: [] });
  const origSubB = storeB.subscribe;
  env.pane = makePane(storeB);
  env.pane.setAttribute('data-session-generation', 'gen-2');
  env.doc._qsAll = () => [env.pane];
  const sidMO = env.MO.all.find((m) => m.obs.length && m.obs[0].o.attributeFilter && m.obs[0].o.attributeFilter.indexOf('data-session-id') >= 0);
  sidMO.emit([{ target: env.pane, attributeName: 'data-session-id', oldValue: 'sess_a' }]);
  boot.syncModules();   // 签名未变的下一帧：脏标记驱动强制重跑
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied', 'appliedState 与实际一致');
  assert.equal(storeA.subscribe, origSubA, '旧包装被撤');
  assert.notEqual(storeB.subscribe, origSubB, '新 store 已治理');
  const wrappedB = storeB.subscribe;
  // 脏标记读并清语义：门面已消费；再次置脏可读到、读后即清
  sidMO.emit([{ target: env.pane, attributeName: 'data-session-id', oldValue: 'sess_b' }]);
  assert.equal(boot.takeStoreDirty(), true);
  assert.equal(boot.takeStoreDirty(), false);
  boot.syncModules();   // 无脏：签名未变零重装（reuse 不换引用）
  assert.equal(storeB.subscribe, wrappedB, '零脏时零重装');
});

test('会话切换后 store 晚到：切换触发的那一拍找不到 store 时，后续对账拍有界重试，不再停在 store-not-found', () => {
  /* 2026-12-24 真机（ZCode 4.2.1）：切到一个 1511 行的会话后，换代签名只变一次，紧跟的强制同步在新 store 挂到 fiber 之前
     就跑完了；此后配置签名与换代签名都不再变、脏标记也已消费——门面已能找到 store，状态却一直是
     deferred/unverified(store-not-found)，直到下一次切换或改配置才恢复。 */
  const store1 = makeStore({ rows: [] }), store2 = makeStore({ rows: [] });
  const env = makeEnv({ store: store1, pane: makePane(store1), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;
  env.cfg.patches.bigSession = true;
  boot.syncModules();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  const origSub1 = store1.subscribe, origSub2 = store2.subscribe;
  const lease = env.pane['__reactFiber$abc'].memoizedProps.binding.lease;
  lease.store = null;                                   // 新会话的绑定已就位、store 还没建出来
  env.pane.setAttribute('data-session-id', 'sess_late');
  const sidMO = env.MO.all.find((m) => m.obs.length && m.obs[0].o.attributeFilter.indexOf('data-session-id') >= 0);
  sidMO.emit([{ target: env.pane, attributeName: 'data-session-id', oldValue: 'sess_a' }]);
  boot.syncModules();                                   // 切换触发的那一拍：找不到
  assert.equal(statusOf(env, 'throttle').appliedState, 'deferred');
  assert.equal(statusOf(env, 'throttle').reason, 'store-not-found');
  assert.equal(store1.subscribe, origSub1, '旧 store 的层已撤');
  boot.tick(); boot.syncModules();                      // store 仍未就位：对账拍与帧各重试一次，照旧找不到（不误装、不误报）
  assert.equal(statusOf(env, 'throttle').reason, 'store-not-found');
  assert.equal(env.f.storeRetryCount(), 3, '切换那一拍 + 之后两拍，共重试 3 次');
  lease.store = store2;                                 // store 晚到
  boot.tick(); boot.syncModules();                      // 修前：没有任何触发，永远停在这一行之前的状态
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied', '晚到的 store 被下一拍装上');
  assert.equal(statusOf(env, 'bigSession').appliedState, 'applied');
  assert.notEqual(store2.subscribe, origSub2, '新 store 被治理');
  assert.equal(env.f.storeRetryCount(), 0, '装上后重试计数归零');
  const wrapped2 = store2.subscribe, st0 = JSON.stringify(env.f.status());
  for (let i = 0; i < 5; i++) { boot.tick(); boot.syncModules(); }
  assert.equal(store2.subscribe, wrapped2, '装上后逐拍不重装');
  assert.equal(JSON.stringify(env.f.status()), st0, '装上后状态表不变');
  /* 有界：store 一直不出现时重试到上限就停，不无限空转 */
  lease.store = null;
  env.pane.setAttribute('data-session-id', 'sess_never');
  sidMO.emit([{ target: env.pane, attributeName: 'data-session-id', oldValue: 'sess_late' }]);
  boot.syncModules();
  for (let i = 0; i < 80; i++) boot.tick();
  const capped = env.f.storeRetryCount();
  assert.ok(capped >= 20 && capped <= 60, '重试拍数有上限（实得 ' + capped + '）');
  for (let i = 0; i < 5; i++) boot.tick();
  assert.equal(env.f.storeRetryCount(), capped, '到上限后不再计');
});

test('MINOR 5：样本在两次 sync 之间过期 → 缓存内的 adaptive 分量不再抬窗', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.cfg.patches.adaptive = true;
  env.sample = { sampledAt: Date.now(), value: 160 };
  env.f.sync();
  const seen = [];
  store.subscribe(() => seen.push(1));
  notify(store);                          // 1 立即
  notify(store);                          // fresh P95 160 → 窗 300：排尾随
  assert.equal(env.clock.pending(), 1, '新鲜样本抬 300 窗');
  env.clock.advance(300);
  assert.equal(seen.length, 2);
  notify(store);                          // 3：再排 300 尾随（eff 缓存新鲜）
  assert.equal(env.clock.pending(), 1);
  env.clock.advance(300);
  assert.equal(seen.length, 3);
  env.sample = { sampledAt: Date.now() - 40000, value: 160 };   // 样本过期（不触发 sync）
  notify(store);                          // 4：缓存仍新鲜但 adaptive 分量应被剔除 → 窗回落 120
  env.clock.advance(130);
  assert.equal(seen.length, 4, '过期样本后按基础窗 120 放行');
});

test('MINOR 6：throttle 交付保留宿主 this；restore 后旧尾随不再按旧参数补发', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.f.sync();
  let seenThis = null, seen = 0;
  store.subscribe(function () { seenThis = this; seen++; });
  const listener = store._listeners[0];
  listener.call(store);                   // 直接路径：宿主以 store 为 this 派发
  assert.equal(seen, 1);
  listener.call(store);                   // 排尾随 120
  env.clock.advance(130);
  assert.equal(seen, 2);
  assert.ok(seenThis === store, '尾随路径交付宿主原始 this');
  listener.call(store);                   // 再排一个尾随
  env.cfg.patches.throttle = false;
  env.f.sync();                           // restore：代际推进
  env.clock.advance(130);
  assert.equal(seen, 2, 'restore 后旧尾随不再补发');
  assert.equal(env.clock.pending(), 0);
});

test('按层代际：关掉别的包装类补丁（bigSession / pace+backfill）后 throttle 仍合并——既有订阅与新订阅都按窗口，状态与行为一致', () => {
  /* 2026-12-24 六项补丁活窗验收前的离线复现：三个包装工厂与注册表外层包装都读全局 ZU_PATCH_GEN，
     而任一层被还原都会推进它。于是关掉 bigSession（或同时关 pace+backfill）之后，throttle 对既有订阅
     与之后的新订阅全部直通，状态行却仍是 applied——登记 loadOlder 三件后用户每关一次就静默废掉合并层。 */
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.cfg.patches.bigSession = true;
  env.cfg.patches.pace = true;
  env.cfg.patches.backfill = true;
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  let existing = 0, fresh = 0;
  const unExisting = store.subscribe(() => { existing++; });
  /* 补丁窗口按 performance.now() 计（夹具里是真实时钟），定时器才走假时钟：每阵之前把性能时钟推过一个窗口 */
  const burst = () => { env.agePerf(600); for (let i = 0; i < 10; i++) { notify(store); env.clock.advance(10); } env.clock.advance(200); };
  burst();
  assert.equal(existing, 2, '前置：10 次密集通知合并成首条立即 + 一条尾随');
  env.cfg.patches.bigSession = false;                       // 一次还原（loadAllOlder 层）
  env.cfg.patches.pace = false; env.cfg.patches.backfill = false;   // 再一次还原（loadOlder 层）
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied', '状态行：throttle 仍在位');
  let before = existing;
  burst();
  assert.equal(existing - before, 2, '别的层还原之后：既有订阅仍按窗口合并（修前 10 次全量直通）');
  unExisting();                                             // 退掉既有订阅：新订阅独占窗口，首条才会立即交付
  store.subscribe(() => { fresh++; });                     // 还原之后才订阅的新订阅（走注册表外层包装）
  burst();
  assert.equal(fresh, 2, '别的层还原之后的新订阅同样合并（修前外层包装直接放行到原始 subscribe）');
  assert.equal(env.clock.pending(), 0, '尾随定时器都已交付');
  /* 本层自己被还原：它的旧闭包照旧直通（既有语义不变） */
  env.cfg.patches.throttle = false;
  env.f.sync();
  before = fresh;
  for (let i = 0; i < 10; i++) { notify(store); env.clock.advance(10); }
  assert.equal(fresh - before, 10, 'throttle 自身还原后旧闭包直通');
});

test('按层代际：throttle 关再开（自身换代）后 bigSession / loadOlder 层仍生效，不因别的层换代而直通到原方法', async () => {
  const big = Array.from({ length: 50 }, (_, i) => ({ rowId: i }));
  const store = makeStore({ rows: big, total: 900 });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.cfg.patches.bigSession = true;
  env.cfg.patches.pace = true;
  env.f.sync();
  assert.equal(statusOf(env, 'bigSession').appliedState, 'applied');
  assert.equal(statusOf(env, 'pace').appliedState, 'applied');
  env.cfg.patches.throttle = false;    // zuPatchRestore('throttle')
  env.f.sync();
  env.cfg.patches.throttle = true;     // 新 throttle 层
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.equal(statusOf(env, 'bigSession').appliedState, 'applied');
  assert.equal(statusOf(env, 'pace').appliedState, 'applied');
  const r = await store.loadAllOlder();
  assert.equal(r.status, 'not-enough-queries', 'bigSession 守卫仍拦截（修前直通到真实 loadAllOlder）');
  assert.equal(store.loadAllCalls.length, 0, '原 loadAllOlder 没被调用');
  await store.loadOlder(60);
  assert.deepEqual(store.loadOlderCalls, [[60]], 'loadOlder 层仍在位：经层调到原方法、参数透传');
});

test('M4 bigSession：store getter 抛错 → 异常不外溢，原方法照常调用且有返回', async () => {
  const big = Array.from({ length: 50 }, (_, i) => ({ rowId: i }));
  const store = makeStore({ rows: big, total: 900 });
  Object.defineProperty(store, 'state', { get() { throw new Error('state getter boom'); }, configurable: true });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.bigSession = true;
  env.f.sync();
  assert.equal(statusOf(env, 'bigSession').appliedState, 'applied');
  let res = null, threw = null;
  try { res = await store.loadAllOlder(); } catch (e) { threw = e; }
  assert.equal(threw, null, '守卫内部异常不外溢到宿主调用栈');
  assert.equal(store.loadAllCalls.length, 1, '原方法被放行调用');
  assert.equal(res && res.status, 'hydrated', '返回原方法的结算值');
});

test('MINOR 3：门面 detect 抛错按 probe-error 计入冲突态（不按确认无外部清冲突）', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  env.sb.zuRcLagfixDetect = () => { throw new Error('detect boom'); };   // 闭包无绑定 → 解析到沙箱全局
  env.cfg.patches.throttle = true;
  env.sb.window.__zuBootTest.syncModules();
  const st = statusOf(env, 'throttle');
  assert.equal(st.appliedState, 'deferred');
  assert.equal(st.reason, 'external-conflict', '抛错按可能存在处理，补丁被暂停');
  const cf = env.f.conflict();
  assert.ok(cf && cf.signals.indexOf('probe-error') >= 0, '冲突信号 probe-error');
});

/* ---------- 第三轮修复（R2-A / R2-B / MINOR 1/2/4 / 静态证据 m-1） ---------- */

test('R2-A 首见快照被自有包装污染：装→检测拍→关→再检测无信号；重开 applied 不锁死', () => {
  const store = makeStore({ rows: [] });
  const origSub = store.subscribe;
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.f.sync();   // 安装：自有包装 v1
  const wrapV1 = store.subscribe;
  const noTimer = (sigs) => sigs.filter((s) => s.kind !== 'wrap-timer');
  assert.equal(JSON.stringify(noTimer(env.f.wrapSignals())), '[]', '检测拍 #1（快照记下自有包装）：无信号');
  env.cfg.patches.throttle = false;
  env.f.sync();   // 还原：快照同步刷成原引用
  assert.equal(store.subscribe, origSub);
  assert.equal(JSON.stringify(noTimer(env.f.wrapSignals())), '[]', '检测拍 #2：本插件正常退场不报 wrap-replaced');
  env.cfg.patches.throttle = true;
  env.f.sync();   // 重开：v2
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied', '重开不是 deferred/external-conflict');
  assert.notEqual(store.subscribe, wrapV1, '重装是新的一层');
  assert.equal(JSON.stringify(noTimer(env.f.wrapSignals())), '[]', '检测拍 #3：自有包装在位无信号');
});

test('R2-A 真外部替换仍报 wrap-replaced（快照被污染时按包装时刻的原引用判定）', () => {
  const store = makeStore({ rows: [] });
  const origSub = store.subscribe;
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.f.sync();   // v1 在位；首见快照 = v1（污染）
  env.f.wrapSignals();
  env.cfg.patches.throttle = false;
  env.f.sync();   // 还原：快照刷回原引用
  const foreign = function foreignWrap() { };
  store.subscribe = foreign;   // 真外部换掉原引用
  const sigs = env.f.wrapSignals().filter((s) => s.kind !== 'wrap-timer');
  assert.equal(sigs.length, 1);
  assert.equal(sigs[0].kind, 'wrap-replaced');
  assert.equal(sigs[0].detail, 'subscribe');
});

test('R2-A 冲突自愈：一拍误报点亮冲突后，信号消失的检测拍清冲突并同拍恢复 applied', () => {
  const store = makeStore({ rows: [] });
  const origSub = store.subscribe;
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  let detectOut = null;
  env.sb.zuRcLagfixDetect = () => detectOut;   // 渲染端检测桩（信号生命周期由 R2-A 快照用例另锁）
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;
  boot.syncModules();   // 检测拍 #1：无信号 → 安装
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.notEqual(store.subscribe, origSub);
  detectOut = { since: Date.now(), signals: [{ kind: 'wrap-replaced', detail: 'subscribe' }] };   // 模拟一拍误报
  boot.conflictAtSet(0);
  boot.syncModules();   // 检测拍 #2：冲突点亮（还原全部 + deferred）
  assert.equal(statusOf(env, 'throttle').appliedState, 'deferred');
  assert.equal(store.subscribe, origSub, '冲突还原已装补丁');
  assert.ok(env.f.conflict(), '冲突态在册');
  detectOut = null;   // 信号消失（R2-A 修复后本插件退场不再产生信号）
  boot.conflictAtSet(0);
  boot.syncModules();   // 检测拍 #3：清冲突；conflict 分量进签名 → 同拍重装
  assert.equal(env.f.conflict(), null, '冲突已清除');
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied', '不再 external-conflict 锁死');
  assert.notEqual(store.subscribe, origSub, '已重新包装');
  const st = env.f.status().find((e) => e.patchId === 'throttle');
  assert.equal(st.reason, '', 'reason 已清（非 external-conflict）');
});

test('R2-B sid 探针挂载条件：任一 store 类补丁在位即挂（throttle-only/bigSession-only），全关释放', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  const isSidMO = (m) => m.obs.length && m.obs[0].o.attributeFilter && m.obs[0].o.attributeFilter.indexOf('data-session-id') >= 0;
  env.cfg.patches.throttle = true;
  env.f.sync();
  const mo1 = env.MO.all.find(isSidMO);
  assert.ok(mo1 && !mo1.disconnected, 'throttle-only 也挂 sid 探针（R2-B）');
  env.cfg.patches.throttle = false;
  env.cfg.patches.bigSession = true;
  env.f.sync();
  const mo2 = env.MO.all.find(isSidMO);
  assert.ok(mo2 && !mo2.disconnected, 'bigSession-only 在位');
  env.cfg.patches.bigSession = false;
  env.f.sync();
  assert.equal(env.MO.all.every((m) => m.disconnected), true, '全部关闭才释放');
  assert.equal(statusOf(env, 'switchGuard').appliedState, 'off');
});

test('R2-B 仅开 throttle 换 store：换代签名驱动下一帧重装（不经 sid MO），新 store 治理、旧包装撤销', () => {
  const storeA = makeStore({ rows: [] });
  const origSubA = storeA.subscribe;
  const env = makeEnv({ store: storeA, pane: makePane(storeA), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  env.sb.instances = [{ pid: 'p1', getScope: () => ({ sid: 'sA' }) }];
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;
  boot.syncModules();   // 首帧：安装 storeA
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.notEqual(storeA.subscribe, origSubA, 'A 已包装');
  // 换代：新 pane 节点（旧 sid MO 即使在也不观察它）+ generation 推进 + 新 store 实例 + sid 变化；不发任何 MO 事件
  const storeB = makeStore({ rows: [] });
  const origSubB = storeB.subscribe;
  env.pane = makePane(storeB);
  env.pane.setAttribute('data-session-generation', 'gen-2');
  env.doc._qsAll = () => [env.pane];
  env.sb.instances[0].getScope = () => ({ sid: 'sB' });
  boot.syncModules();   // 签名未变的下一帧：换代签名变化 → 强制重跑
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied', 'appliedState 与实际一致');
  assert.equal(storeA.subscribe, origSubA, '旧包装被撤');
  assert.notEqual(storeB.subscribe, origSubB, '新 store 已治理');
  const wrappedB = storeB.subscribe;
  boot.syncModules();   // 第三帧：签名稳定，零重装
  assert.equal(storeB.subscribe, wrappedB, '签名稳定时零重装');
});

test('MINOR 1 热重载接管：旧代 T1 包装经门面 timerOff 还原，新代不被判外部且 T1 可装', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  const origTimeout = env.sb.window.setTimeout;
  env.cfg.observations.timer = true;
  env.f.sync();
  assert.equal(statusOf(env, 'timer').appliedState, 'applied');
  assert.notEqual(env.sb.window.setTimeout, origTimeout, '旧代 T1 已包装');
  // 模拟 dispose 未跑、直接重注入：新一代装载即接管
  const src2 = '(function () {\n' + readOverlayPart('05-perf-patch-registry.js') + '\n' + readOverlayPart('05-perf-patches.js') + '\n})();';
  new vm.Script(src2, { filename: 'overlay-perf-patches-gen2.js' }).runInContext(env.sb);
  const f2 = env.sb.window.__zuPatchRegistry;
  assert.notEqual(f2, env.f, '新代门面已接管');
  assert.equal(env.sb.window.setTimeout, origTimeout, 'boot 接管经旧代 timerOff 还原 T1 包装');
  env.cfg.observations.timer = true;
  f2.sync();
  assert.equal(statusOf2(f2, 'timer').appliedState, 'applied', '新代 T1 正常安装（无 external-wrap-timer 误判）');
  const sigs = f2.wrapSignals();
  assert.ok(!sigs.some((s) => s.kind === 'wrap-timer'), '无 wrap-timer 信号');
});

function statusOf2(facade, id) {
  const e = facade.status().find((x) => x.patchId === id);
  return e || { patchId: id, requestedEnabled: false, appliedState: 'off', reason: '', appliedAt: 0 };
}

test('MINOR 2 接管路径补偿：旧代被拦 store 在新代 boot 接管后被一次性补拉', async () => {
  const big = Array.from({ length: 50 }, (_, i) => ({ rowId: i }));
  const store = makeStore({ rows: big, total: 900 });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.bigSession = true;
  env.f.sync();
  await store.loadAllOlder();
  assert.equal(store.loadAllCalls.length, 0, '已被拦截（旧代 BLOCKED_STORE 记录）');
  const src2 = '(function () {\n' + readOverlayPart('05-perf-patch-registry.js') + '\n' + readOverlayPart('05-perf-patches.js') + '\n})();';
  new vm.Script(src2, { filename: 'overlay-perf-patches-gen2.js' }).runInContext(env.sb);
  assert.ok(store.loadAllCalls.length >= 1, 'boot 接管经旧代 resumeBlocked 入口补拉一次');
});

test('MINOR 4 hidden 依赖：throttle 未启用/deferred → deferred needs-throttle，恢复后回 applied', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.hidden = true;   // 只开 hidden：throttle 未启用 → 依赖缺失
  env.f.sync();
  assert.equal(statusOf(env, 'hidden').appliedState, 'deferred', 'throttle 未启用不虚标 applied');
  assert.equal(statusOf(env, 'hidden').reason, 'needs-throttle');
  env.cfg.patches.throttle = true;
  env.f.sync();
  assert.equal(statusOf(env, 'hidden').appliedState, 'applied', 'throttle applied → hidden applied');
  env.doc._qsAll = () => [];   // store 消失：throttle deferred → hidden 跟着 deferred
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'deferred');
  assert.equal(statusOf(env, 'hidden').appliedState, 'deferred', '依赖缺失不虚标 applied');
  assert.equal(statusOf(env, 'hidden').reason, 'needs-throttle');
});

test('m-1 静态证据链：检测拍发 resmon-lagfix-scan；命中 → 冲突态补丁 deferred；无命中 → 不影响；8s 超时清在途', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  const reqs = [];
  env.sb.pluginRequest = (action, extra, done) => { reqs.push({ action, done }); return 'r' + reqs.length; };
  env.sb.zuRcLagfixDetect = function () {   // 模拟 report 分片的静态并入（真实并入在 report 测试锁）
    const s = env.sb.window.__zuBootTest.scanGet();
    return (s && s.signals && s.signals.length) ? { since: Date.now(), signals: s.signals.slice() } : null;
  };
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;
  boot.syncModules();   // 检测拍 #1：detect 无信号 + 发出静态扫描
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.equal(reqs.length, 1, '随检测拍发出一次静态扫描');
  assert.equal(reqs[0].action, 'resmon-lagfix-scan');
  assert.equal(boot.scanPending(), true, '在途标记置位');
  reqs[0].done({ ok: true, installed: true, pending: false, optout: false, asarMarked: null });
  assert.equal(boot.scanPending(), false, '回包清在途');
  boot.conflictAtSet(0);
  boot.syncModules();   // 检测拍 #2：静态命中并入 → 冲突
  assert.equal(statusOf(env, 'throttle').appliedState, 'deferred', '静态命中 → 补丁 deferred');
  const cf = env.f.conflict();
  assert.ok(cf && cf.signals.indexOf('static-installed') >= 0, '冲突信号 static-installed');
  assert.ok(cf.signals.indexOf('static-asar-marked') >= 0, 'null 项按存在（未知）计入');
  reqs[reqs.length - 1].done({ ok: true, installed: false, pending: false, optout: false, asarMarked: false });
  boot.conflictAtSet(0);
  boot.syncModules();   // 检测拍 #3：静态证据消失 → 冲突解除
  assert.equal(env.f.conflict(), null, '静态证据消失 → 冲突解除');
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied', '恢复安装');
  // 8 秒未回：在途标记清掉（定时器结算即清），随后旧主进程不认识动作的回包不计静态证据
  boot.conflictAtSet(0);
  boot.syncModules();
  assert.equal(boot.scanPending(), true);
  env.clock.advance(8000);
  assert.equal(boot.scanPending(), false, '8s 超时兜底清在途');
  reqs[reqs.length - 1].done({ ok: false, error: 'unknown resmon action' });
  boot.conflictAtSet(0);
  boot.syncModules();
  assert.equal(env.f.conflict(), null, '整包失败不计静态证据，不虚报冲突');
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
});

/* ---------- 第四轮修复（R3-A / R3-B / MINOR 1-4 / 测试缺口） ---------- */

function makeDetectStub(env) {
  const noTimer = (sigs) => sigs.filter((s) => s.kind !== 'wrap-timer');
  return function () {
    const list = noTimer(env.f.wrapSignals()).slice();
    const s = env.sb.window.__zuBootTest.scanGet();
    if (s && s.signals && s.signals.length) for (const x of s.signals) list.push(x);
    return list.length ? { since: Date.now(), signals: list } : null;
  };
}

test('R3-B 无标记外部在位：wrap-replaced 每拍持续报、冲突不灭、补丁不叠装（snapRefresh 洗白路径封死）', () => {
  const store = makeStore({ rows: [] });
  const origSub = store.subscribe;
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  const noTimer = (sigs) => sigs.filter((s) => s.kind !== 'wrap-timer');
  env.sb.zuRcLagfixDetect = makeDetectStub(env);
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;
  boot.syncModules();   // 拍1：干净安装（首见快照 = 原始引用）
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  boot.conflictAtSet(0);
  boot.syncModules();   // 拍2：首见快照记下自有包装 v1（自有在位，无信号）
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  const extWrap = function extPlain(cb) { return origSub.call(store, cb); };   // 无任何标记
  store.subscribe = extWrap;   // 无标记外部包装换掉本插件包装层
  boot.conflictAtSet(0);
  boot.syncModules();   // 拍3：wrap-replaced → 冲突、hostReplaced 保留外部实现
  assert.ok(env.f.conflict(), '冲突点亮');
  assert.equal(statusOf(env, 'throttle').appliedState, 'deferred');
  assert.equal(store.subscribe, extWrap, '外部实现在场（保留不覆盖）');
  boot.conflictAtSet(0);
  boot.syncModules();   // 拍4：外部仍在位 → 持续报、冲突不灭（快照不得被洗白）、不叠装
  assert.ok(env.f.conflict(), '冲突不熄灭');
  assert.equal(statusOf(env, 'throttle').appliedState, 'deferred');
  assert.equal(store.subscribe, extWrap, '不在未知外部层上叠装');
  const sigs = noTimer(env.f.wrapSignals());
  assert.equal(sigs.length, 1, '每拍持续报 wrap-replaced');
  assert.equal(sigs[0].kind, 'wrap-replaced');
  assert.equal(sigs[0].detail, 'subscribe');
});

test('R3-A 带标记外部包装卸载自愈：首见快照记带标记外部 → 卸载 → 无信号、冲突清除、补丁 applied', () => {
  const store = makeStore({ rows: [] });
  const origSub = store.subscribe;
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  const noTimer = (sigs) => sigs.filter((s) => s.kind !== 'wrap-timer');
  env.sb.zuRcLagfixDetect = makeDetectStub(env);
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;
  env.f.sync();   // 预热：发现并缓存 store（wrapSignals 只探测已缓存的 store 引用）
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  const extWrap = function extSub(cb) { return origSub.call(store, cb); };
  extWrap.__lagfixThrottle = true;   // 上游 lagfix 的函数自有属性标记
  store.subscribe = extWrap;
  const sigs1 = noTimer(env.f.wrapSignals());   // 首见检测落在外部在场期
  assert.equal(sigs1.length, 1);
  assert.equal(sigs1[0].kind, 'wrap-store', '带标记外部 → wrap-store 信号');
  assert.ok(!sigs1.some((s) => s.kind === 'wrap-replaced'), '首见快照只基线化（已带标记记下外部包装）');
  boot.syncModules();   // 检测拍 #1：wrap-store → 冲突
  assert.ok(env.f.conflict(), '外部在场 → 冲突点亮');
  assert.equal(statusOf(env, 'throttle').appliedState, 'deferred');
  store.subscribe = origSub;   // 用户按 §F 第 3 步卸载外部 lagfix
  boot.conflictAtSet(0);
  boot.syncModules();   // 检测拍 #2：带标记外部已卸载 → 刷快照清标记、不报信号
  assert.equal(env.f.conflict(), null, '冲突已清除');
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied', '补丁正常安装（不锁死）');
  assert.notEqual(store.subscribe, origSub, '已重新包装');
});

test('R3-A 无标记外部卸载：持续报 wrap-replaced；zuPatchRebaseline 重建基线后下一拍无信号', () => {
  const store = makeStore({ rows: [] });
  const origSub = store.subscribe;
  const env = makeEnv({ store, pane: makePane(store) });
  const noTimer = (sigs) => sigs.filter((s) => s.kind !== 'wrap-timer');
  env.cfg.patches.throttle = true;
  env.f.sync();   // 预热：缓存 store 引用（wrapSignals 探测对象）
  const extWrap = function extPlain(cb) { return origSub.call(store, cb); };   // 无标记
  store.subscribe = extWrap;
  assert.equal(JSON.stringify(noTimer(env.f.wrapSignals())), '[]', '首见快照记下无标记外部（当拍不报）');
  store.subscribe = origSub;   // 外部卸载：快照与当前值都非自有包装 → fail-closed 持续报
  for (let i = 0; i < 2; i++) {
    const sigs = noTimer(env.f.wrapSignals());
    assert.equal(sigs.length, 1, '第' + (i + 1) + '拍持续报（不自动洗白）');
    assert.equal(sigs[0].kind, 'wrap-replaced');
    assert.equal(sigs[0].detail, 'subscribe');
  }
  assert.equal(env.f.rebaseline(), true, '用户授权重建基线（幂等入口返回 true）');
  assert.equal(env.f.rebaseline(), true, '再次调用幂等');
  assert.equal(JSON.stringify(noTimer(env.f.wrapSignals())), '[]', 'rebaseline 后下一拍无信号');
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied', '补丁可正常安装');
  assert.notEqual(store.subscribe, origSub, '重新包装在原始引用之上');
  assert.equal(env.f.conflict(), null);
});

test('R3 节点重建漏判：同 sid 同 generation、pane 节点重建且 store 换实例 → 新 store 被治理、sid 探针重挂', () => {
  const storeA = makeStore({ rows: [] });
  const origSubA = storeA.subscribe;
  const env = makeEnv({ store: storeA, pane: makePane(storeA), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  env.sb.instances = [{ pid: 'p1', getScope: () => ({ sid: 'sA' }) }];
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;
  boot.syncModules();   // 首帧：安装 storeA；sid 探针观察 paneA
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.notEqual(storeA.subscribe, origSubA);
  const isSidMO = (m) => m.obs.length && m.obs[0].o.attributeFilter && m.obs[0].o.attributeFilter.indexOf('data-session-id') >= 0;
  const moA = env.MO.all.find(isSidMO);
  assert.ok(moA && moA.obs[moA.obs.length - 1].t === env.pane, 'sid 探针观察首帧 pane 根');
  // 重建：新 pane 节点（与旧节点同 generation 形态、同 sid）、新 store 实例；不发任何 MO 事件
  const storeB = makeStore({ rows: [] });
  const origSubB = storeB.subscribe;
  env.pane = makePane(storeB);
  env.doc._qsAll = () => [env.pane];
  boot.syncModules();   // 换代签名含节点序号 → 变化 → 强制重跑
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.equal(storeA.subscribe, origSubA, '旧包装被撤');
  assert.notEqual(storeB.subscribe, origSubB, '新 store 已治理（同 sid 同 generation 也覆盖）');
  const moB = env.MO.all.filter(isSidMO).pop();
  assert.ok(moB, 'sid 探针在位（重挂复用同一 observer，obs 追加新目标）');
  assert.ok(moB.obs[moB.obs.length - 1].t === env.pane, '观察目标已重挂到重建后的 pane 根');
  // 重挂后的探针仍驱动切换链：sid 变化 → 脏标记 → 同 store 复用单层，不叠装
  const wrappedB = storeB.subscribe;
  moB.emit([{ target: env.pane, attributeName: 'data-session-id', oldValue: 'sA' }]);
  env.sb.instances[0].getScope = () => ({ sid: 'sC' });
  boot.syncModules();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.equal(storeB.subscribe, wrappedB, '同 store 换 sid 单层复用（重挂探针有效）');
});

test('R3 T1 首装外部定时器门：非原生外部包装 → conflict external-wrap-timer 不叠装；恢复后 applied', () => {
  const env = makeEnv({});
  const clockTO = env.sb.window.setTimeout, clockIV = env.sb.window.setInterval;
  const extWrapTO = function (h, ms) { return clockTO(h, ms); };   // 非原生 JS 包装
  env.sb.window.setTimeout = extWrapTO;
  env.cfg.observations.timer = true;
  env.f.sync();
  assert.equal(statusOf(env, 'timer').appliedState, 'conflict', 'T1 不装（B.6 门对 T1 生效）');
  assert.equal(statusOf(env, 'timer').reason, 'external-wrap-timer');
  assert.equal(env.sb.window.setTimeout, extWrapTO, '外部包装未被叠层');
  assert.equal(env.sb.window.setInterval, clockIV, 'setInterval 也不包（整体不装）');
  const cf = env.f.conflict();
  assert.ok(cf && cf.signals.indexOf('wrap-timer') >= 0, 'wrap-timer 信号已喂冲突态');
  env.f.external(null);   // 外部卸载后的检测拍清冲突
  env.sb.window.setTimeout = clockTO;
  env.f.sync();
  assert.equal(statusOf(env, 'timer').appliedState, 'applied', '恢复后正常安装');
  assert.notEqual(env.sb.window.setTimeout, clockTO, 'T1 包装已装上');
  env.cfg.observations.timer = false;
  env.f.sync();
  assert.equal(env.sb.window.setTimeout, clockTO, '关闭后还原原引用');
});

test('m-1 迟到回调丢弃：拍 2 已回干净后，拍 1 的命中回调迟到不得覆写静态证据', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  const reqs = [];
  env.sb.pluginRequest = (action, extra, done) => { reqs.push({ action, done }); return 'r' + reqs.length; };
  env.sb.zuRcLagfixDetect = makeDetectStub(env);
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;
  boot.syncModules();          // 拍1：发出 reqs[0]，不回包
  assert.equal(reqs.length, 1);
  env.clock.advance(8000);     // 8s 超时清在途（拍1回调未到）
  boot.conflictAtSet(0);
  boot.syncModules();          // 拍2：发出 reqs[1]
  assert.equal(reqs.length, 2);
  reqs[1].done({ ok: true, installed: false, pending: false, optout: false, asarMarked: false });   // 干净
  boot.conflictAtSet(0);
  boot.syncModules();
  assert.equal(env.f.conflict(), null);
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  reqs[0].done({ ok: true, installed: true, pending: false, optout: false, asarMarked: null });   // 拍1 命中回调迟到
  boot.conflictAtSet(0);
  boot.syncModules();
  assert.equal(env.f.conflict(), null, '迟到旧拍回调被序号丢弃，不误报 static-installed');
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
});

test('m-1 失败保留旧证据：先成功命中 → 下一拍失败 → 冲突不熄灭；干净回包到达才解除', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  const reqs = [];
  env.sb.pluginRequest = (action, extra, done) => { reqs.push({ action, done }); return 'r' + reqs.length; };
  env.sb.zuRcLagfixDetect = makeDetectStub(env);
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;
  boot.syncModules();   // 拍1
  reqs[0].done({ ok: true, installed: true, pending: false, optout: false, asarMarked: false });   // 命中
  boot.conflictAtSet(0);
  boot.syncModules();   // 拍2：static-installed → 冲突、deferred；随拍发出 reqs[1]
  assert.ok(env.f.conflict() && env.f.conflict().signals.indexOf('static-installed') >= 0);
  assert.equal(statusOf(env, 'throttle').appliedState, 'deferred');
  reqs[1].done({ ok: false, error: 'unknown resmon action' });   // 失败
  boot.conflictAtSet(0);
  boot.syncModules();   // 拍3：失败不清空上次成功证据 → 冲突不熄灭
  const cf = env.f.conflict();
  assert.ok(cf && cf.signals.indexOf('static-installed') >= 0, '失败保留旧证据，冲突不熄灭');
  assert.equal(statusOf(env, 'throttle').appliedState, 'deferred');
  reqs[reqs.length - 1].done({ ok: true, installed: false, pending: false, optout: false, asarMarked: false });   // 成功干净
  boot.conflictAtSet(0);
  boot.syncModules();
  assert.equal(env.f.conflict(), null, '干净证据到达 → 冲突解除');
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
});

/* ---------- P06 缺口补强：loadOlder 共享包装保留 this/Promise/异常/参数与触发质量标记 ---------- */
function makeTracedStore(opts = {}) {
  const store = makeStore(opts);
  const trace = { thises: [], args: [], throwSync: null, ret: Promise.resolve({ status: 'hydrated' }) };
  store.trace = trace;
  store.loadOlder = function (...args) {
    trace.thises.push(this);
    trace.args.push(args);
    if (trace.throwSync) throw trace.throwSync;
    return trace.ret;
  };
  return store;
}

test('loadOlder 包装（P06）：以 store 为 this、原 Promise 引用原样返回、同步异常原样抛出、参数透传', () => {
  const rows = Array.from({ length: 2000 }, (_, i) => ({ rowId: i }));
  const store = makeTracedStore({ rows, total: 2000 });
  const origLo = store.loadOlder;
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.pace = true;   // 层持有者：pace 开启即装共享 loadOlder 包装
  env.f.sync();
  assert.equal(statusOf(env, 'pace').appliedState, 'applied');
  assert.ok(store.loadOlder !== origLo, '包装已装上');
  const ret1 = store.loadOlder(60);
  assert.ok(ret1 === store.trace.ret, '原 Promise 引用原样返回（不重建不拆包）');
  assert.ok(store.trace.thises[0] === store, '以 store 为 this 调用原方法');
  assert.deepEqual(store.trace.args[0], [60], '参数透传');
  const err = new Error('orig-sync-boom');
  store.trace.throwSync = err;
  let caught = null;
  try { store.loadOlder(60); } catch (e) { caught = e; }
  assert.ok(caught === err, '同步异常原样抛出（同一错误对象）');
  store.trace.throwSync = null;
  const ret2 = store.loadOlder();
  assert.ok(ret2 === store.trace.ret, '无参调用同样保留 Promise');
  assert.deepEqual(store.trace.args[2], [], '无参形状不补参数');
  store.loadOlder(undefined);
  assert.equal(store.trace.args[3].length, 1, '显式 undefined 不折叠为无参');
  assert.ok(store.trace.thises.every((t) => t === store), '每次放行都以 store 为 this');
});

test('loadOlder 行数边界与触发质量（P06）：≤3000 行注入 120、>3000 直通；pace skip 返回独立已结算 promise 且不碰原方法', async () => {
  const rows = Array.from({ length: 4000 }, (_, i) => ({ rowId: i }));
  const store = makeTracedStore({ rows, total: 4000 });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.pace = true;
  env.cfg.patches.backfill = true;
  env.f.sync();
  assert.equal(statusOf(env, 'pace').appliedState, 'applied');
  // 真实切换 → backfill 30s 窗入口
  const sidMO = env.MO.all.find((m) => m.obs.length && m.obs[0].o.attributeFilter && m.obs[0].o.attributeFilter.indexOf('data-session-id') >= 0);
  assert.ok(sidMO, 'sid 探针已挂');
  env.pane.setAttribute('data-session-id', 'sess_p6');
  sidMO.emit([{ target: env.pane, attributeName: 'data-session-id', oldValue: 'sess_p0' }]);
  // 无参 + 4000 行（>3000）：backfill 直通，不注入页
  await store.loadOlder();
  assert.deepEqual(store.trace.args[0], [], '>3000 行不注入页大小');
  // 行数边界：恰好 3000 行（<=3000）→ 注入 120；3001 行 → 直通
  store.state.snapshot.rows.window = rows.slice(0, 3000);
  store.state.snapshot.rows.totalCount = 3000;
  await store.loadOlder();
  assert.deepEqual(store.trace.args[1], [120], '边界 3000 行（含）仍注入 120');
  store.state.snapshot.rows.window = rows.slice(0, 3001);
  store.state.snapshot.rows.totalCount = 3001;
  await store.loadOlder();
  assert.deepEqual(store.trace.args[2], [], '3001 行不注入');
  // pace：陈化出挂载 5s 豁免窗后，滚动触发 + 大窗口先放行一次（设定 600ms 间隔）
  env.agePerf(6000);
  store.state.snapshot.rows.window = rows.slice(0, 4000);
  store.state.snapshot.rows.totalCount = 4000;
  const scroll = env.docOn('scroll')[0];
  assert.ok(scroll, '滚动捕获监听已挂');
  scroll({ target: { matches: () => true } });
  await store.loadOlder();
  assert.equal(store.trace.args.length, 4, '滚动首次触发放行');
  assert.deepEqual(store.trace.args[3], [], '>3000 行 backfill 仍直通');
  // 间隔内滚动再触发 → skip：返回新的已结算 promise、不碰原方法
  scroll({ target: { matches: () => true } });
  const ret = store.loadOlder();
  assert.ok(ret && typeof ret.then === 'function' && ret !== store.trace.ret, 'skip 返回独立已结算 promise（非原方法的 Promise）');
  await ret;
  assert.equal(store.trace.args.length, 4, 'skip 不碰原方法');
  assert.ok(store.trace.thises.every((t) => t === store), '每次放行都以 store 为 this');
});

test('loadOlder 包装观测上报（P06）：真正调用原方法的每次上报 {ms, ok, rowsBefore, rowsAfter, trigger}，不改返回值；pace 跳过不上报', async () => {
  const rows = Array.from({ length: 4000 }, (_, i) => ({ rowId: i }));
  const store = makeTracedStore({ rows, total: 4000 });
  const env = makeEnv({ store, pane: makePane(store) });
  const recs = [];
  env.sb.zuPerfOlderWrapped = (rec) => recs.push(rec);   // 观测分片在位（生产两片同在）
  env.cfg.patches.pace = true;
  env.f.sync();
  assert.equal(statusOf(env, 'pace').appliedState, 'applied');
  const flush = () => new Promise((r) => setTimeout(r, 0));
  /* resolve：未结算不上报；结算后 ok=true、行数前后取 store 快照、首调 trigger=initial */
  let done1 = null;
  store.trace.ret = new Promise((r) => { done1 = r; });
  const ret1 = store.loadOlder();
  assert.ok(ret1 === store.trace.ret, '原 Promise 引用原样返回（上报不重建）');
  await flush();
  assert.equal(recs.length, 0, '未结算不上报');
  store.state.snapshot.rows.window = rows.concat(Array.from({ length: 120 }, (_, i) => ({ rowId: 4000 + i })));
  env.agePerf(50);
  done1({ status: 'hydrated' });
  await flush();
  assert.equal(recs.length, 1);
  assert.equal(recs[0].ok, true);
  assert.equal(recs[0].trigger, 'initial', '首调 → initial');
  assert.equal(recs[0].rowsBefore, 4000);
  assert.equal(recs[0].rowsAfter, 4120, 'rowsAfter 取结算后的快照');
  assert.ok(recs[0].ms >= 40 && recs[0].ms < 5000, 'ms = 结算 − 发起');
  assert.equal(typeof recs[0].t, 'number');
  assert.equal(typeof recs[0].mt, 'number');
  /* reject：ok=false，调用方拿到的仍是原异常 */
  const boom = new Error('older-rejected');
  store.trace.ret = Promise.reject(boom);
  const ret2 = store.loadOlder();
  assert.ok(ret2 === store.trace.ret);
  const seen = ret2.then(() => 'ok', (e) => e);
  await flush();
  assert.ok((await seen) === boom, '调用方拿到的仍是原异常对象');
  assert.equal(recs.length, 2);
  assert.equal(recs[1].ok, false);
  /* 同步异常：ok=false 并原样抛出 */
  store.trace.throwSync = boom;
  let caught = null;
  try { store.loadOlder(60); } catch (e) { caught = e; }
  assert.ok(caught === boom, '同步异常原样抛出');
  assert.equal(recs.length, 3);
  assert.equal(recs[2].ok, false);
  assert.equal(recs[2].trigger, 'unknown', '带显式参数的调用记 unknown（审查 19 M2）');
  assert.equal(recs[2].rowsAfter, 4120, '同步抛错路径也读得到行数');
  store.trace.throwSync = null;
  store.trace.ret = Promise.resolve({ status: 'hydrated' });
  await store.loadOlder(200);   /* 挂载窗内的显式调用：不归进 initial */
  assert.equal(recs.length, 4);
  assert.equal(recs[3].trigger, 'unknown', '挂载窗内带显式参数 → 仍是 unknown');
  /* 滚动触发 → trigger=scroll；pace 跳过（没碰原方法）不上报；离开各窗后 → unknown */
  env.agePerf(6000);
  store.state.snapshot.rows.window = rows;
  store.state.snapshot.rows.totalCount = 4000;
  const scroll = env.docOn('scroll')[0];
  assert.ok(scroll, '滚动捕获监听已挂');
  scroll({ target: { matches: () => true } });
  await store.loadOlder();
  assert.equal(recs.length, 5);
  assert.equal(recs[4].trigger, 'scroll', '距最近滚动 ≤2s → scroll');
  scroll({ target: { matches: () => true } });
  await store.loadOlder();   /* 间隔内：pace 跳过 */
  assert.equal(recs.length, 5, 'pace 跳过不上报');
  env.agePerf(3000);
  await store.loadOlder();
  assert.equal(recs.length, 6);
  assert.equal(recs[5].trigger, 'unknown', '既不在首调 / 挂载窗，也不在滚动窗 → unknown');
  /* 首调豁免独立于挂载窗：挂载 5 秒之后的第一次调用仍记 initial（不被判成 unknown） */
  const store3 = makeTracedStore({ rows, total: 4000 });
  const env3 = makeEnv({ store: store3, pane: makePane(store3) });
  const recs3 = [];
  env3.sb.zuPerfOlderWrapped = (rec) => recs3.push(rec);
  env3.cfg.patches.pace = true;
  env3.f.sync();
  env3.agePerf(6000);
  await store3.loadOlder();
  assert.equal(recs3.length, 1);
  assert.equal(recs3[0].trigger, 'initial', '首调 → initial，哪怕已出挂载 5s 窗');
});

test('loadOlder 包装：观测分片缺席时不做任何上报准备，返回值与异常不受影响', async () => {
  const rows = Array.from({ length: 4000 }, (_, i) => ({ rowId: i }));
  const store = makeTracedStore({ rows, total: 4000 });
  const env = makeEnv({ store, pane: makePane(store) });
  assert.equal(env.sb.zuPerfOlderWrapped, undefined, '夹具里没有观测分片');
  env.cfg.patches.pace = true;
  env.f.sync();
  const ret = store.loadOlder(60);
  assert.ok(ret === store.trace.ret);
  await ret;
  assert.deepEqual(store.trace.args[0], [60]);
  assert.ok(store.trace.thises[0] === store);
  /* 观测键 older 关着：包装器据 zuPerfOlderWanted 跳过全部上报准备（时延 / 行数 / 触发都不算） */
  let asked = 0;
  env.sb.zuPerfOlderWrapped = () => { throw new Error('不应上报'); };
  env.sb.zuPerfOlderWanted = () => { asked++; return false; };
  const ret2 = store.loadOlder(60);
  assert.ok(ret2 === store.trace.ret, '返回值不受影响');
  await ret2;
  assert.equal(asked, 1, '每次调用只问一次观测意愿');
});

/* ---------- P 组测试缺口补强（case-matrix-P「测试缺口」2/3/4/8/9 条） ---------- */

/* 从分片源码按函数名提取完整函数体（花括号配平；供 P15/P16 用真实实现跑行为断言） */
function extractFn(src, name) {
  const a = src.indexOf('function ' + name + '(');
  assert.ok(a >= 0, '未找到函数 ' + name);
  let depth = 0, started = false, end = -1;
  for (let i = src.indexOf('{', a); i < src.length; i++) {
    const c = src[i];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') { depth--; if (started && depth === 0) { end = i; break; } }
  }
  assert.ok(end > 0, '函数 ' + name + ' 花括号配平失败');
  return src.slice(a, end + 1);
}

test('场景下限：quiet 单独把面板期下限从 300 抬到 400，关闭当拍回落（P13）', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  paneOn(env);
  env.cfg.patches.throttle = true;
  env.cfg.patches.paneHold = true;   // quiet 依赖 paneHold；先只开 paneHold 定基线 300
  env.f.sync();
  assert.equal(statusOf(env, 'paneHold').appliedState, 'applied');
  assert.equal(statusOf(env, 'quiet').appliedState, 'off', 'quiet 未启用');
  env.cfg.patches.quiet = true;
  env.f.sync();
  assert.equal(statusOf(env, 'quiet').appliedState, 'applied', 'quiet 在 paneHold 在场时 applied');
  const seen = [];
  store.subscribe(() => seen.push(1));
  notify(store);                       // 首通知立即
  assert.equal(seen.length, 1);
  notify(store);                       // 面板期下限 400：300（paneHold）不够放行
  env.clock.advance(300);
  assert.equal(seen.length, 1, '400 > 300：paneHold 的 300ms 届满不放行（quiet 在抬）');
  env.clock.advance(100);
  assert.equal(seen.length, 2, '400ms 届满放行（单独抬 400 落到合成下限）');
  // 关闭 quiet：当拍回落 300（面板仍开，paneHold 继续管）
  env.cfg.patches.quiet = false;
  env.f.sync();
  assert.equal(statusOf(env, 'quiet').appliedState, 'off');
  notify(store);
  env.clock.advance(300);
  assert.equal(seen.length, 3, '关闭后回落 300ms（若仍 400 则此拍不放行）');
});

test('React 重订阅：退订后再订阅窗口不清零（P11）', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.f.sync();
  const seen = [];
  const off1 = store.subscribe(() => seen.push(1));
  notify(store);
  assert.equal(seen.length, 1, '首通知立即放行');
  off1();
  // React 每 commit 重订阅：同 store 实例 → 窗口按实例存（WeakMap），重订阅不得归零
  const off2 = store.subscribe(() => seen.push(2));
  notify(store);
  assert.deepEqual(seen, [1], '窗口内通知合并：重订阅不把窗口清成「首通知立即」');
  assert.equal(env.clock.pending(), 1, '唯一尾随定时器在位');
  env.clock.advance(130);
  assert.deepEqual(seen, [1, 2], '尾随必达：最迟一个基础窗口内交付');
  off2();
  // 窗口届满后的重订阅：首通知照常立即（滚动窗口语义，不是订阅生命周期重置）
  env.agePerf(300);   // 窗口走 performance.now 墙钟；尾随定时器走夹具假时钟
  const off3 = store.subscribe(() => seen.push(3));
  notify(store);
  assert.deepEqual(seen, [1, 2, 3], '出窗后的通知立即放行');
  off3();
  assert.equal(env.clock.pending(), 0);
});

test('外部 lagfix 检测/冲突/迁移全程不调用外部入口、不写外部配置（P15）', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  // 真实检测与迁移实现（report 分片切片；zusage 沙箱只需 zuRcEsc/zuRcSetCfg/常量桩）
  const REPORT_SRC = readOverlayPart('05-resmon-report.js');
  const migBlock = sliceOverlay('var ZU_RC_MIG_RULES = [', '/* ---------------------------------------------------------------- 外部 lagfix 检测', { file: 'src/overlay/05-resmon-report.js' });
  const sinceLine = sliceOverlay('var ZU_RC_LAGFIX_SINCE = 0;', '/* 首次检测到外部信号的时刻（进程级记忆，重载即重置） */', { file: 'src/overlay/05-resmon-report.js', includeEnd: true });
  const fns = sinceLine + '\n' + extractFn(REPORT_SRC, 'zuRcRepIsN') + '\n' + extractFn(REPORT_SRC, 'zuRcLagfixDetect');
  // 外部入口计数桩（实现识别的全部 window 全局名）：全部以真值在场，调用即计
  const stubNames = ['__lagfixObs', '__lagfixOff', '__lagfixSettings', '__lagfixCollect', '__lagfixDiag', '__lagfixTest', '__lagfixDataDir', '__lagfixLogStats', '__lagfixUpdate'];
  const fnCalls = {};
  stubNames.forEach((n) => { fnCalls[n] = 0; env.sb[n] = function () { fnCalls[n]++; return n; }; });
  env.sb.ZU_RC_REP_URL_PH = '[url]'; env.sb.ZU_RC_REP_PATH_PH = '[path]'; env.sb.ZU_RC_REP_KEY_PH = '[key]';
  env.sb.zuRcEsc = (s) => String(s == null ? '' : s);
  const cfgWrites = [];
  env.sb.zuRcSetCfg = (patch) => { cfgWrites.push(JSON.parse(JSON.stringify(patch))); return { ok: true, cfg: {} }; };
  env.sb.localStorage = {
    _s: { 'lagfix.settings.v1': '{"throttleOn":true,"throttleMs":250,"observe":false,"warnMs":30,"badgeVisible":true}' },
    _writes: [],
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._s, k) ? this._s[k] : null; },
    setItem(k, v) { this._writes.push([k, v]); },
  };
  const baseQs = env.doc._qs;
  env.doc._qs = (sel) => (sel.indexOf('data-lagfix-') >= 0 ? { tag: 'lagfix-node' } : baseQs(sel));
  env.doc._attrs['data-lagfix-scroll'] = '1';
  env.doc._attrs['data-lagfix-cv'] = '1';
  new vm.Script(fns + '\n' + migBlock + '\n', { filename: 'report-slice.js' }).runInContext(env.sb);
  // 检测：真信号齐（observer/console/prelude/dom 节点/dom 属性/localStorage），旧设置只读带出
  const det = env.sb.zuRcLagfixDetect();
  const kinds = det.signals.map((x) => x.kind);
  for (const k of ['observer-flag', 'console-flag', 'prelude-flag', 'dom-node', 'dom-attr', 'localstorage']) {
    assert.ok(kinds.indexOf(k) >= 0, '检测信号 ' + k + ' 在场');
  }
  assert.equal(typeof det.settings, 'object', 'lagfix.settings.v1 只读带出');
  // 冲突：真实信号喂注册表 → 补丁 deferred（全程只是读标志，不调用）
  env.cfg.patches.throttle = true;
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  env.f.external(det);
  assert.ok(env.f.conflict(), '冲突点亮');
  assert.equal(statusOf(env, 'throttle').appliedState, 'deferred', '补丁冲突暂停');
  // 迁移：真实迁移块应用只读带出的旧设置（授权确认由 UI 层管，此处只验行为）
  const mig = env.sb.zuRcMigrateApply(det.settings);
  assert.equal(mig.ok, true, '迁移 apply 正常返回');
  assert.equal(cfgWrites.length, 1, '迁移只写本插件配置一次');
  assert.equal(cfgWrites[0].patches.throttle, false, '补丁一律导入为关');
  // 全程零调用 + 零写入（不擅自卸载、不调外部 off、不改外部配置）
  for (const n of stubNames) assert.equal(fnCalls[n], 0, 'window.' + n + ' 全程未被调用');
  assert.equal(env.sb.localStorage._writes.length, 0, '不写 lagfix.settings.v1');
  assert.ok(env.sb.localStorage.getItem('lagfix.settings.v1').indexOf('throttleOn') >= 0, '外部设置原样保留');
});

test('P16 切预设只写模式与补丁：载荷键不含预算键，切后 thresholds 等原样保留', () => {
  const env = makeEnv({});
  const SETTINGS = 'src/overlay/05-resmon-settings.js';
  const settingsSrc = readOverlayPart('05-resmon-settings.js');
  const blocks = [
    sliceOverlay('var ZU_RC_PATCHES = [', '/* 15 项观测', { file: SETTINGS }),
    sliceOverlay('function zuRcSetFail(where) {', 'function zuRcSetMaster() {', { file: SETTINGS }),
    sliceOverlay('function zuRcSetApply(patch) {', 'function zuRcSetErrBox(el) {', { file: SETTINGS }),
    extractFn(settingsSrc, 'zuRcSetModeApply'),
  ].join('\n');
  const writes = [];
  env.sb.zuRcSetCfg = (patch) => { writes.push(JSON.parse(JSON.stringify(patch))); return { ok: true, cfg: {} }; };
  new vm.Script(blocks, { filename: 'settings-slice.js' }).runInContext(env.sb);
  const budgetKeys = () => JSON.parse(JSON.stringify({
    thresholds: env.cfg.thresholds, collectSec: env.cfg.collectSec,
    observations: env.cfg.observations, throttleMs: env.cfg.throttleMs,
    diagnostics: env.cfg.diagnostics,
  }));
  env.cfg.patches.throttle = true;
  const before = budgetKeys();
  env.sb.zuRcSetModeApply('observe');
  assert.equal(writes.length, 1, 'observe 预设写一次');
  assert.deepEqual(Object.keys(writes[0]).sort(), ['customPatchSnapshot', 'patches', 'protectionMode'],
    'observe 载荷键 ⊆ {protectionMode, patches, customPatchSnapshot}，无 thresholds/collectSec 等');
  assert.equal(Object.values(writes[0].patches).every((v) => v === false), true, 'observe 强制补丁全关');
  assert.deepEqual(budgetKeys(), before, '切预设后 thresholds/collectSec/observations/throttleMs/diagnostics 原样');
  writes.length = 0;
  env.sb.zuRcSetModeApply('custom');
  assert.equal(writes.length, 1, 'custom 预设写一次');
  assert.deepEqual(Object.keys(writes[0]).sort(), ['patches', 'protectionMode'],
    'custom 载荷键 ⊆ {protectionMode, patches}');
  assert.deepEqual(budgetKeys(), before, 'custom 切换同样不动预算键');
  writes.length = 0;
  env.sb.zuRcSetModeApply('balanced');
  assert.equal(writes.length, 0, '当前 ZCode 版本没有验收记录（注册表分片缺席同按未验收）：到达即忽略，不写配置');
  env.sb.zuPatchBalancedAvailable = () => true;   // v505：当前 ZCode 版本有已验收常规项
  env.sb.zuRcSetModeApply('balanced');
  assert.equal(writes.length, 1, '已验收宿主上 balanced 预设写一次');
  assert.deepEqual(writes[0], { protectionMode: 'balanced' }, '只写模式：补丁取值由配置注册表切 balanced 时按验收表决定');
  assert.deepEqual(budgetKeys(), before, 'balanced 切换同样不动预算键');
  writes.length = 0;
  env.sb.zuPatchBalancedAvailable = () => { throw new Error('boom'); };
  env.sb.zuRcSetModeApply('balanced');
  assert.equal(writes.length, 0, '读验收表出错按不可选处理，不写配置');
});

/* ---- 模块同步的第二个触发点：对账拍（2026-11-29 真机验收后的夹具实验） ----
 * 关总开关 → 渲染端退订 → 主进程只给 want=true 的窗口推帧 → 此后没有帧。同步若只有帧入口一个触发点，
 * 观测与补丁就永远等不到「停用」。zuRcTick（12 分片 heavy() 末尾，600ms）现在也调 zuRcSyncModules。
 * 这个沙箱没有顶栏分片，tick 里 zuRcTopSync 会抛并记进 FATAL.rcTickErr——模块同步排在它之前，不受影响。 */
test('对账拍：总开关关闭后不来帧，一拍之内补丁全撤（不依赖帧入口）', () => {
  const store = makeStore({ rows: [] });
  const origSub = store.subscribe;
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };   // 门面签名读取 thresholds
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;
  boot.syncModules();                      // 相当于首帧：装上
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.notEqual(store.subscribe, origSub, 'store 已包装');
  env.cfg.enabled = false;               // 总开关关：此后没有任何帧（不再调 syncModules）
  boot.tick();                             // 只走对账拍
  for (const id of ALL_IDS) assert.equal(statusOf(env, id).appliedState, 'off', id + ' 对账拍后 off');
  assert.equal(store.subscribe, origSub, '包装已撤');
  // 对照：同一个关着的状态，只调帧入口之外的路径才是它停掉的——开关拨回去、不发帧，一拍就重新装上
  env.cfg.enabled = true;
  boot.tick();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied', '重开：对账拍不等帧就装上');
  assert.notEqual(store.subscribe, origSub);
  env.cfg.enabled = false;
  boot.tick();
  assert.equal(store.subscribe, origSub, '再关：一拍撤净');
});

test('对账拍：帧照常到达时不多拆装——签名未变，包装引用与状态逐拍不变', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;
  boot.syncModules();                      // 帧：装上
  const wrapped = store.subscribe, st0 = JSON.stringify(env.f.status());
  for (let i = 0; i < 5; i++) { boot.tick(); boot.syncModules(); }   // 对账拍与帧交替
  assert.equal(store.subscribe, wrapped, '包装引用不变（没有重装）');
  assert.equal(JSON.stringify(env.f.status()), st0, '状态表不变');
  assert.equal(env.sb.FATAL.patchSyncErr, undefined);
  assert.equal(env.sb.FATAL.perfSyncErr, undefined);
});

test('对账拍：总开关关着时不发外部 lagfix 检测与静态扫描（从不开资源中心的用户启动时不挨主进程读 asar）', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  const boot = env.sb.window.__zuBootTest;
  const calls = [];
  env.sb.pluginRequest = function (action) { calls.push(action); };
  env.cfg.enabled = false;
  boot.tick(); boot.tick(); boot.syncModules();
  assert.equal(calls.filter((a) => a === 'resmon-lagfix-scan').length, 0, '开关关着：不发扫描');
  env.cfg.enabled = true;
  boot.tick();
  assert.equal(calls.filter((a) => a === 'resmon-lagfix-scan').length, 1, '开关打开：检测拍立刻发一次');
  boot.tick(); boot.syncModules();
  assert.equal(calls.filter((a) => a === 'resmon-lagfix-scan').length, 1, '30 秒内不重复发');
});

test('对账拍：总开关关着时不算 store 换代签名（不去数 pane 节点）', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;         // store 类补丁被请求：开关开着时每拍要算换代签名
  let paneQueries = 0;
  const inner = env.doc._qsAll;
  env.doc._qsAll = (sel) => { if (String(sel).indexOf('data-session-pane-root') >= 0) paneQueries++; return inner(sel); };
  boot.syncModules();
  assert.ok(paneQueries >= 1, '开关开着：算了换代签名');
  assert.notEqual(boot.genSigGet(), '');
  env.cfg.enabled = false;
  const before = paneQueries;
  boot.tick(); boot.tick();
  assert.equal(paneQueries, before, '开关关着：对账拍不数 pane 节点');
  assert.equal(boot.genSigGet(), '', '换代签名按空串记');
});

/* ---------- 首轮审查修复的回归 ---------- */
test('安装门包 window 定时器（门面 install）：window 上是本插件的历史包装不算外部冲突，别家的包装照拦', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  const win = vm.runInContext('window', env.sb);   // 必须用沙箱自己的 window 引用：门内比较的是 target === window
  const nativeTO = win.setTimeout, nativeIV = win.setInterval;
  const wrap = (orig) => function wrappedByFacade() { return orig.apply(this, arguments); };
  const installTO = () => env.f.install({ patchId: 'timer', owner: 'test', target: win, method: 'setTimeout', wrapperFactory: wrap });
  env.cfg.observations.timer = true;
  env.f.sync();                                             // 首装 T1：包装进自有包装表
  const ownTO = win.setTimeout, ownIV = win.setInterval;
  env.cfg.observations.timer = false;
  env.f.sync();                                             // 还原：window 回到平台定时器、当前 probe 清空
  assert.equal(win.setTimeout, nativeTO);
  win.setTimeout = ownTO;                                   // 上一代的包装被留回了 window（接管路径的残留）
  win.setInterval = ownIV;
  let res = installTO();
  assert.equal(res.appliedState, 'applied', '本插件历史包装不算外部冲突：' + res.reason);   // 只认当前 probe 的那份会误判
  env.f.restore('timer');
  win.setTimeout = ownTO; win.setInterval = ownIV;
  // 对照：window 上是别家的包装 → 安装门照拦，并进入冲突态
  win.setTimeout = function foreignTO() { return 1; };
  res = installTO();
  assert.equal(res.appliedState, 'conflict');
  assert.equal(res.reason, 'external-wrap-timer:setTimeout');
  assert.equal(win.setTimeout.name, 'foreignTO', '冲突时一个字节都不包');
});

test('外部冲突态撤干净全部已装补丁：样式 / 根属性 / 监听 / 探针一并摘除，冲突清除后恢复', () => {
  const store = makeStore({ rows: [] });
  const origSub = store.subscribe;
  const env = makeEnv({ store, pane: makePane(store) });
  env.msgLayer = { tag: 'layer' };
  env.turnUnit = { tag: 'turn' };
  paneOn(env);
  const ids = ['throttle', 'paneSwitch', 'paneHold', 'refocus'];
  for (const id of ids) env.cfg.patches[id] = true;
  env.f.sync();
  for (const id of ids) assert.equal(statusOf(env, id).appliedState, 'applied', id);
  assert.ok(env.doc.styleEl(), '样式已注');
  const paneMO = () => env.MO.all.find((m) => m.obs.length && m.obs[0].o.attributeFilter && m.obs[0].o.attributeFilter.indexOf('aria-hidden') >= 0);
  assert.ok(paneMO() && !paneMO().disconnected, 'pane 探针已挂');
  env.f.external({ timerWrapped: 1 });
  env.f.sync();
  for (const id of ids) assert.equal(statusOf(env, id).appliedState, 'deferred', id);
  assert.equal(store.subscribe, origSub, '包装类还原');
  assert.equal(env.doc.styleEl(), null, '样式撤掉（只标 deferred 不撤会让 paneSwitch 的样式一直挂到总开关关闭）');
  assert.equal(env.docOn('scroll').length, 0, '滚动监听摘除');
  assert.equal(env.winOn('visibilitychange').length + env.winOn('blur').length + env.winOn('focus').length, 0, '回前台监听摘除');
  assert.ok(paneMO() && paneMO().disconnected, 'pane 探针断开');
  env.f.external(null);
  env.f.sync();
  for (const id of ids) assert.equal(statusOf(env, id).appliedState, 'applied', id + ' 冲突清除后恢复');
  assert.ok(env.doc.styleEl());
});

test('回前台刷新项登记：一次订阅恰登记一项、退订即清、宿主 store 的 subscribe 抛错不留死项', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.patches.throttle = true;
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.equal(env.f.bgFlusherCount(), 0);
  const off1 = store.subscribe(() => { });
  assert.equal(env.f.bgFlusherCount(), 1, '一次订阅恰一项');
  const off2 = store.subscribe(() => { });
  assert.equal(env.f.bgFlusherCount(), 2);
  off1();
  assert.equal(env.f.bgFlusherCount(), 1);
  off2();
  assert.equal(env.f.bgFlusherCount(), 0);
  for (let i = 0; i < 5; i++) { const off = store.subscribe(() => { }); off(); }
  assert.equal(env.f.bgFlusherCount(), 0, '订阅 / 退订循环不累积');
  // 宿主 store 的 subscribe 本身抛错：包装没装上，flushNow 不得留在清单里（否则永远退订不掉）
  const bad = makeStore({ rows: [] });
  bad.subscribe = function throwingSubscribe(cb) { throw new Error('store subscribe boom'); };
  const env2 = makeEnv({ store: bad, pane: makePane(bad) });
  env2.cfg.patches.throttle = true;
  env2.f.sync();
  assert.equal(statusOf(env2, 'throttle').appliedState, 'applied', 'harness sanity：包装已装（store 形状合法）');
  assert.throws(() => bad.subscribe(() => { }), /store subscribe boom/);
  assert.equal(env2.f.bgFlusherCount(), 0, '订阅抛错不登记');
});

/* ---------- v0.4.6：连续卡顿风暴期 ---------- */

test('stormGuard（v0.4.6 实验）：依赖 throttle + laf 观测；生效时有效窗口 ≥300ms', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.cfg.observe = true;
  env.cfg.patches.throttle = true;
  env.cfg.patches.stormGuard = true;
  env.cfg.observations = { laf: true };
  env.sb.zuPerfStormActive = () => true;
  env.f.sync();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.equal(statusOf(env, 'stormGuard').appliedState, 'applied', '依赖齐全 → applied');
  /* 风暴期生效时，通知合并窗口被抬到 300ms：首条立即放行，第二条排尾随 300ms */
  const seen = [];
  store.subscribe(() => seen.push(1));
  notify(store);                 /* 首条：win.last 未初始化 → 立即放行 */
  assert.equal(seen.length, 1);
  notify(store);                 /* 窗口内：排尾随 300ms */
  env.clock.advance(250);
  assert.equal(seen.length, 1, '风暴期下限 300ms：250ms 未放行');
  env.clock.advance(50);
  assert.equal(seen.length, 2, '300ms 放行');
  /* laf 观测关闭 → deferred needs-laf */
  env.cfg.observations = { laf: false };
  env.f.sync();
  assert.equal(statusOf(env, 'stormGuard').appliedState, 'deferred');
  assert.equal(statusOf(env, 'stormGuard').reason, 'needs-laf');
});

/* ---------- H 线：只读适用性探测 ---------- */

test('probe 全量矩阵：结构在场时各项 applicable=true；全量形状 {patchId, applicable, detail}', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.frame = { closest: () => ({}) };
  env.turnUnit = {};
  env.sb.PerformanceObserver = function PO() {}; 
  env.sb.PerformanceObserver.supportedEntryTypes = ['long-animation-frame'];
  const probes = env.f.probes();
  assert.equal(probes.length, ALL_IDS.length, '覆盖全部补丁 id（含 T1）');
  const byId = {};
  for (const r of probes) {
    assert.deepEqual(Object.keys(r).sort(), ['applicable', 'detail', 'patchId'], '返回形状固定三字段');
    assert.ok(r.applicable === true || r.applicable === false || r.applicable === null, r.patchId + ' applicable 三态');
    byId[r.patchId] = r;
  }
  for (const id of ['throttle', 'adaptive', 'switchGuard', 'hidden', 'bigSession', 'pace', 'backfill', 'quiet', 'refocus', 'paneHold', 'paneSwitch', 'timer', 'stormGuard']) {
    assert.equal(byId[id].applicable, true, id + ' 结构在场 → true（实得 ' + JSON.stringify(byId[id]) + '）');
    assert.equal(byId[id].detail, 'ok', id + ' detail=ok');
  }
  // 单查与全量一致
  assert.deepEqual(env.f.probe('throttle'), byId.throttle);
});

test('probe 逐项两态：store 缺失/挂载点缺失 → null；身份不过/能力不支持/被外部占用 → false', () => {
  // 挂载点缺失：无 pane → store 族 null pane-not-mounted
  const envNone = makeEnv({ pane: null });
  for (const id of ['throttle', 'bigSession', 'pace', 'backfill', 'adaptive', 'switchGuard', 'hidden']) {
    const r = envNone.f.probe(id);
    assert.equal(r.applicable, null, id + ' 无 pane → null');
    assert.equal(r.detail, 'pane-not-mounted', id + ' detail');
  }
  // pane 在但 fiber 里没有 store → null store-not-found
  const envNoStore = makeEnv({ pane: makePane(null) });
  assert.deepEqual([envNoStore.f.probe('throttle').applicable, envNoStore.f.probe('throttle').detail], [null, 'store-not-found']);
  // 订阅签名不符（两参 subscribe）：发现的形状校验（looksLikeStore 要求一参）先挡下 → 根本发现不了
  const badSub = makeStore({ rows: [] });
  badSub.subscribe = function (a, b) { };
  const envBad = makeEnv({ store: badSub, pane: makePane(badSub) });
  assert.deepEqual([envBad.f.probe('throttle').applicable, envBad.f.probe('throttle').detail], [null, 'store-not-found'], '订阅签名不符：发现即拒绝');
  // 身份不过 → false identity-mismatch（bigSession 的 loadAllOlder 不在发现形状里，可达）
  const noAll = makeStore({ rows: [] });
  delete noAll.loadAllOlder;
  const envNoAll = makeEnv({ store: noAll, pane: makePane(noAll) });
  assert.deepEqual([envNoAll.f.probe('bigSession').applicable, envNoAll.f.probe('bigSession').detail], [false, 'identity-mismatch'], '宿主 store 没有 loadAllOlder（4.x 桥缺口形态）→ false');
  // 侧栏缺失、无 store 的对照环境（下文 paneHold、quiet、stormGuard 的探测都用它）
  const envMask = makeEnv({});
  // paneHold/paneSwitch：侧栏结构缺失 → null pane-not-found
  for (const id of ['paneHold', 'paneSwitch']) {
    const r = envMask.f.probe(id);
    assert.equal(r.applicable, null, id + ' 侧栏缺失 → null');
    assert.equal(r.detail, 'pane-not-found', id + ' detail');
  }
  // quiet 先走 store 路径：envMask 无 store → store-not-found（结构链第一缺项）
  assert.deepEqual([envMask.f.probe('quiet').applicable, envMask.f.probe('quiet').detail], [null, 'store-not-found']);
  // stormGuard：LoAF 不支持 → false；支持性判不了 → null
  assert.deepEqual([envMask.f.probe('stormGuard').applicable, envMask.f.probe('stormGuard').detail], [false, 'loaf-unsupported']);
  envMask.sb.PerformanceObserver = function PO2() { };
  envMask.sb.PerformanceObserver.supportedEntryTypes = ['longtask'];
  assert.deepEqual([envMask.f.probe('stormGuard').applicable, envMask.f.probe('stormGuard').detail], [false, 'loaf-unsupported'], '能力表存在但没有 LoAF：确定不支持');
  envMask.sb.PerformanceObserver.supportedEntryTypes = undefined;
  assert.deepEqual([envMask.f.probe('stormGuard').applicable, envMask.f.probe('stormGuard').detail], [null, 'loaf-unknown'], '能力表判不了 → null');
  // timer：window 定时器被非本插件函数替换 → false external-wrap-timer
  const envT = makeEnv({});
  envT.sb.setTimeout = function myWrap() { };
  const rt = envT.f.probe('timer');
  assert.equal(rt.applicable, false, '外部定时器包装 → false（实得 ' + JSON.stringify(rt) + '）');
  assert.ok(rt.detail.indexOf('external-wrap-timer') === 0, 'detail: ' + rt.detail);
  // 未知 id → null unknown-id
  assert.deepEqual([envT.f.probe('nope').applicable, envT.f.probe('nope').detail], [null, 'unknown-id']);
});

test('probe 零副作用：目标引用/documentElement 属性/监听/observer/定时器/配置/状态表全不变', () => {
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store) });
  env.frame = { closest: () => ({}) };
  env.turnUnit = {};
  const sb = env.sb;
  const refs = () => [store.subscribe, store.loadOlder, store.loadAllOlder, sb.setTimeout, sb.setInterval];
  const beforeRefs = refs();
  const snap = () => JSON.stringify({
    attrs: env.doc._attrs, listeners: Object.keys(env.doc._ls), winLs: Object.keys(env.winLs),
    mo: env.MO.all.length, timers: env.clock.created(), pending: env.clock.pending(),
    cfg: env.cfg, status: env.f.status(),
  });
  const before = snap();
  env.f.probes();
  env.f.probe('throttle');
  env.f.probe('timer');
  assert.equal(snap(), before, '探测前后逐字段全等（属性/监听/observer/定时器/配置/状态表）');
  // store.subscribe 等目标引用逐一相等（=== 级断言）
  assert.deepEqual(refs().map((r, i) => r === beforeRefs[i]), [true, true, true, true, true], '五个目标引用逐一相等');
});

test('adaptive 状态随帧样本新鲜度自愈：样本过期时装的层在帧恢复后自己对账回 applied，窗口转后台后回落到 deferred；稳定时不重跑同步', () => {
  /* 2027-01-01 真机：显示器休眠期间装层（含热重载）时 adaptive 写下 deferred(frame-obs-unavailable)，醒来后帧照常
     到达，状态行却一直停在「等待依赖」直到下一次配置变化或切会话——生效点在 throttle 包装里按通知现算，行为没断，
     断的是状态行：同步拍只在配置签名变化 / store 换代时才重评。 */
  const store = makeStore({ rows: [] });
  const origSub = store.subscribe;
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };   // 门面签名读取 thresholds
  const boot = env.sb.window.__zuBootTest;
  env.cfg.patches.throttle = true;
  env.cfg.patches.adaptive = true;
  env.sample = { sampledAt: Date.now() - 31000, values: { p95: 40 } };   // 帧样本过期（显示器休眠期装层）
  boot.syncModules();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.equal(statusOf(env, 'adaptive').appliedState, 'deferred');
  assert.equal(statusOf(env, 'adaptive').reason, 'frame-obs-unavailable');
  // 帧恢复、样本重新新鲜：不改配置、不切会话，只走帧入口
  env.sample = { sampledAt: Date.now(), values: { p95: 40 } };
  boot.syncModules();
  assert.equal(statusOf(env, 'adaptive').appliedState, 'applied', '帧恢复后自己回到 applied（修前停在 deferred）');
  const wrapped = store.subscribe;
  assert.notEqual(wrapped, origSub, 'throttle 确实被包了一层——后面「状态重评不换引用」的断言以此为基准');
  // 稳定后不每拍重跑 zuPatchSync：每拍只做一次新鲜度核对，状态表与包装引用都不动
  let reads = 0;
  env.sb.zuRcStoreSample = () => { reads++; return env.sample; };
  boot.tick();
  assert.equal(reads, 1, '稳定后每拍只读一次帧样本（不重跑同步）');
  const st0 = JSON.stringify(env.f.status());
  boot.tick(); boot.syncModules();
  assert.equal(JSON.stringify(env.f.status()), st0, '状态表不抖动');
  assert.equal(store.subscribe, wrapped, 'throttle 包装引用不因状态重评而更换');
  // 窗口转后台：样本过期 → 状态行回落（与包装里现算的下限一致）
  env.sample = { sampledAt: Date.now() - 31000, values: { p95: 40 } };
  boot.tick();
  assert.equal(statusOf(env, 'adaptive').appliedState, 'deferred');
  assert.equal(statusOf(env, 'adaptive').reason, 'frame-obs-unavailable');
  assert.equal(store.subscribe, wrapped, '只是状态行回落，包装层不动');
  // 再回前台 → applied
  env.sample = { sampledAt: Date.now(), values: { p95: 40 } };
  boot.tick();
  assert.equal(statusOf(env, 'adaptive').appliedState, 'applied');
  assert.equal(store.subscribe, wrapped);
  // 关掉 adaptive 之后不再为它读帧样本
  env.cfg.patches.adaptive = false;
  boot.syncModules();
  assert.equal(statusOf(env, 'adaptive').appliedState, 'off');
  reads = 0;
  boot.tick();
  assert.equal(reads, 0, '未请求 adaptive 的拍不读帧样本');
  assert.notEqual(store.subscribe, origSub);
});

test('adaptive 状态自愈的代价上限：稳定态 / 未验收 / 缺依赖三种情形下，对账拍都不重跑同步', () => {
  /* 2027-01-02 变异批：把 zuPatchAdaptiveStatusStale 改成恒 true、去掉它的 null 短路、去掉 zuPatchSync 开头的
     FRESH_SEEN 复位，上一条用例全绿——三者的后果都是对账拍每拍重跑一遍 zuPatchSync（纯开销，状态照旧正确）。
     上一条数的是帧样本读取次数，恒 true 时不读样本、由同步里的那一读顶上，恰好也是 1，区分不出。
     这里改数「同步开头的根属性核对」（每次 zuPatchSync 恰好一次）当同步计数器。 */
  const countSync = (env) => {
    const de = env.doc.documentElement;
    const orig = de.getAttribute;
    let n = 0;
    de.getAttribute = function (name) { if (name === 'data-zu-patch-cv') n++; return orig.call(this, name); };
    return { read: () => n, restore: () => { de.getAttribute = orig; } };
  };
  const fresh = () => ({ sampledAt: Date.now(), values: { p95: 40 } });
  const staleSample = () => ({ sampledAt: Date.now() - 31000, values: { p95: 40 } });
  const setup = () => {
    const store = makeStore({ rows: [] });
    const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
    env.cfg.thresholds = { warnMs: 50, badMs: 100 };
    env.cfg.patches.throttle = true;
    env.cfg.patches.adaptive = true;
    return env;
  };
  // 1) 稳定态：已生效且样本新鲜
  let env = setup();
  let boot = env.sb.window.__zuBootTest;
  env.sample = fresh();
  boot.syncModules();
  assert.equal(statusOf(env, 'adaptive').appliedState, 'applied');
  let c = countSync(env);
  boot.tick(); boot.tick(); boot.tick();
  assert.equal(c.read(), 0, '稳定态：连续三拍都不重跑同步');
  c.restore();
  // 2) 未验收：宿主没登记、没有旁路——adaptive 请求了却到不了 applied，复位后不得再逐拍为它核对
  env = setup();
  boot = env.sb.window.__zuBootTest;
  env.sb.__zusagePluginState = { hostVersion: '0.0.0-gate-test' };
  env.sb.__zuPatchDevBypass = false;
  env.sample = fresh();
  boot.syncModules();
  assert.notEqual(statusOf(env, 'adaptive').appliedState, 'applied', '前置：未验收时不生效');
  c = countSync(env);
  boot.tick(); boot.tick();
  assert.equal(c.read(), 0, '未验收：对账拍不重跑同步');
  c.restore();
  // 3) 缺依赖：throttle 关掉后 adaptive → deferred(needs-throttle)，样本随后过期也不得逐拍重跑
  env = setup();
  boot = env.sb.window.__zuBootTest;
  env.sample = fresh();
  boot.syncModules();
  assert.equal(statusOf(env, 'adaptive').appliedState, 'applied');
  env.cfg.patches.throttle = false;
  boot.syncModules();
  assert.equal(statusOf(env, 'adaptive').appliedState, 'deferred');
  assert.equal(statusOf(env, 'adaptive').reason, 'needs-throttle');
  // 依赖缺席优先于样本过期：throttle 没装且样本同时过期时，同步写下的原因仍是 needs-throttle（分支先后由此钉住）
  env.sample = staleSample();
  c = countSync(env);
  env.cfg.thresholds = { warnMs: 60, badMs: 120 };   // 改一个签名项，逼一次同步
  boot.syncModules();
  assert.equal(c.read(), 1, '改签名项恰好触发一次同步——上面的原因断言不是靠「没同步」蒙对的');
  assert.equal(statusOf(env, 'adaptive').reason, 'needs-throttle', 'throttle 缺席的原因不被帧观测原因盖掉');
  boot.tick(); boot.tick();
  assert.equal(c.read(), 1, '缺依赖：样本过期也不逐拍重跑同步');
  c.restore();
});

test('adaptive 的新鲜度判定对坏样本 fail-closed：帧 P95 为 NaN、采样时间非数都按「帧观测不可用」处理，样本修好即回 applied', () => {
  /* 2027-01-02 B 路审查：zuPatchFrameFresh 的两道闸（数值有限、采样时间为数）此前没有用例，去掉任一道都不会红。
     采样时刻恰好压在 30 秒界上的那一格由下一条用例冻结时钟来钉。 */
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  env.cfg.patches.throttle = true;
  env.cfg.patches.adaptive = true;
  const boot = env.sb.window.__zuBootTest;
  env.sample = { sampledAt: Date.now(), values: { p95: NaN } };
  boot.syncModules();
  assert.equal(statusOf(env, 'throttle').appliedState, 'applied');
  assert.equal(statusOf(env, 'adaptive').appliedState, 'deferred');
  assert.equal(statusOf(env, 'adaptive').reason, 'frame-obs-unavailable', '帧 P95 为 NaN 不算新鲜');
  env.sample = { sampledAt: String(Date.now()), values: { p95: 40 } };   // 数字字符串：能过 isFinite 的强转，只认 number 类型
  boot.tick();
  assert.equal(statusOf(env, 'adaptive').reason, 'frame-obs-unavailable', '采样时间不是 number 不算新鲜（不触发重评、不会被写成 applied）');
  env.sample = { sampledAt: Date.now(), value: 40 };   // 单值形状
  boot.tick();
  assert.equal(statusOf(env, 'adaptive').appliedState, 'applied', '样本修好即回 applied');
});

test('帧样本过期界：恰好 30 秒仍算新鲜、多 1ms 即过期，下限随之起落（冻结时钟钉住）', () => {
  /* 2027-01-02 第二轮 B 路：夹具把宿主 Date 原样注入沙箱，模块与用例共用同一个 Date.now——冻住它，30 秒界就能
     确定性地钉在两侧各 1ms 上；过期界常量被改大或改小都会在这里红。 */
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  env.cfg.patches.throttle = true;
  env.cfg.patches.adaptive = true;
  const boot = env.sb.window.__zuBootTest;
  const realNow = Date.now;
  const T = realNow.call(Date);
  try {
    Date.now = () => T;
    env.sample = { sampledAt: T - 30000, values: { p95: 200 } };
    boot.syncModules();
    assert.equal(statusOf(env, 'adaptive').appliedState, 'applied', '恰好 30 秒：仍新鲜（过期是严格大于）');
    assert.equal(boot.floor(), 300, '下限与状态行同源：同一份新鲜样本');
    env.sample = { sampledAt: T - 30001, values: { p95: 200 } };
    boot.tick();
    assert.equal(statusOf(env, 'adaptive').appliedState, 'deferred', '30 秒零 1ms：过期');
    assert.equal(boot.floor(), 0, '过期样本不抬下限');
    env.sample = { sampledAt: T - 29999, values: { p95: 200 } };
    boot.tick();
    assert.equal(statusOf(env, 'adaptive').appliedState, 'applied', '30 秒差 1ms：新鲜');
  } finally { Date.now = realNow; }
});

test('生效下限与状态行同源：同一样本形状下两边取同一个数值、同一个过期界', () => {
  /* 2027-01-02 第二轮 B 路：生效点 zuPatchAdaptiveFloor 与状态行共用 zuPatchFrameFresh 与同一段取值提取——
     「两边分家」（下限只认 values.p95、用别的过期界）此前没有任何用例会红。每格都顺手改一个签名项逼一次同步：
     状态行与下限都是对本格样本的现算结果，不继承上一格。 */
  const store = makeStore({ rows: [] });
  const env = makeEnv({ store, pane: makePane(store), bootParts: ['05-resmon-zz-boot.js'] });
  env.cfg.thresholds = { warnMs: 50, badMs: 100 };
  env.cfg.patches.throttle = true;
  env.cfg.patches.adaptive = true;
  const boot = env.sb.window.__zuBootTest;
  let n = 0;
  const probe = (sample) => {
    env.sample = sample;
    env.cfg.thresholds = { warnMs: 50 + (n++ % 2) * 10, badMs: 100 };
    boot.syncModules();
    return { st: statusOf(env, 'adaptive').appliedState, floor: boot.floor() };
  };
  const now = Date.now();
  assert.deepEqual(probe({ sampledAt: now, values: { p95: 200 } }), { st: 'applied', floor: 300 }, 'P95 ≥150：已生效、下限 300');
  assert.deepEqual(probe({ sampledAt: now, values: { p95: 90 } }), { st: 'applied', floor: 200 }, 'P95 80–150：已生效、下限 200');
  assert.deepEqual(probe({ sampledAt: now, values: { p95: 40 } }), { st: 'applied', floor: 0 }, '健康 P95：已生效但不抬下限');
  assert.deepEqual(probe({ sampledAt: now, value: 80, values: { p95: 200 } }), { st: 'applied', floor: 200 }, '单值与 values.p95 并存：两边都先取单值');
  assert.deepEqual(probe({ sampledAt: now - 31000, values: { p95: 200 } }), { st: 'deferred', floor: 0 }, '过期样本：状态行与下限同时回落');
  assert.deepEqual(probe({ sampledAt: now, values: { p95: NaN } }), { st: 'deferred', floor: 0 }, '坏样本：状态行与下限同时回落');
});
