/* EventReducerWire / PerfProjectionWire 通知预算回归测试：
 * 桥 getState() 对超大会话做整窗深拷贝+冻结时，裸订阅 derive 逐 token 帧同步 getState 会打满渲染主线程。
 * 锁定：小窗（<=400 行）或廉价路径（<8ms）逐次同步、不排定时器；大窗昂贵路径（>400 行且 >=8ms）按
 * cost×9（上限 1s）合并到尾部定时器只处理最新状态；dispose / release / detachAll 清除待冲刷定时器。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const TURN_STATS = require('../turn-stats.js');
require('../src/overlay/05-event-reducer-core.js');
require('../src/overlay/05-event-reducer-wire.js');
require('../src/overlay/05-perf-projection-core.js');
require('../src/overlay/05-perf-projection-wire.js');

globalThis.ZUsageTurnStats = TURN_STATS;
const EventWire = globalThis.ZUsageEventReducerWire;
const PerfWire = globalThis.ZUsagePerfProjectionWire;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function burn(ms) { const end = performance.now() + ms; while (performance.now() < end) { /* busy */ } }
async function waitUntil(pred, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await sleep(20);
  }
  return pred();
}
async function settleCalls(fn, waitMs) {
  await sleep(waitMs);
  return fn();
}

function frame(seq, rows, logEpoch = 'e1') {
  return { seq, sessionId: 's', logEpoch, rows: { window: rows } };
}
function header(state = 'running') {
  return { rowId: 1, turnId: 't', kind: 'turnHeader', state };
}
function text(value, rowId = 2) {
  return { rowId, turnId: 't', kind: 'assistantText', text: value };
}
function makeStore(getSnap) {
  const subs = new Set();
  return {
    calls: 0,
    subs,
    getState() { this.calls++; return { snapshot: getSnap() }; },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    notify() { for (const fn of [...subs]) fn(); },
  };
}
function manyRows(n = 420) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push({ rowId: i + 1, turnId: 't' + (i % 20), kind: i % 2 ? 'assistantText' : 'turnHeader', state: 'running', text: 'abcd' });
  }
  return rows;
}

test('createBudgetRunner：廉价路径每次通知同步执行，不排定时器，merged=false', () => {
  let clock = 0, armed = 0, runs = [];
  const r = TURN_STATS.createBudgetRunner(merged => { runs.push(merged); clock += 2; }, {
    now: () => clock,
    setTimeout: () => { armed++; return {}; },
    clearTimeout: () => {},
  });
  for (let i = 0; i < 10; i++) r.onNotify();
  assert.equal(runs.length, 10);
  assert.ok(runs.every(m => m === false));
  assert.equal(armed, 0);
  assert.equal(r.onNotify.__zuOwnListener, true);
  r.dispose();
});

test('createBudgetRunner：昂贵路径按 cost×9 合并通知到尾部定时器一次，dispose 清除定时器且幂等', () => {
  let clock = 0, runs = [], timers = [];
  const r = TURN_STATS.createBudgetRunner(merged => { runs.push(merged); clock += 50; }, {
    now: () => clock,
    setTimeout: (fn, ms) => { const t = { fn, ms, unrefCalled: false, cleared: false, unref() { this.unrefCalled = true; } }; timers.push(t); return t; },
    clearTimeout: t => { t.cleared = true; },
  });
  r.onNotify();   // 首次：同步执行，耗时 50ms → lastCost=50
  assert.deepEqual(runs, [false]);
  assert.equal(timers.length, 0);
  for (let i = 0; i < 20; i++) r.onNotify();   // 预算间隔 450ms 内的密集通知全部合并
  assert.equal(runs.length, 1, '间隔内不再同步读 getState');
  assert.equal(timers.length, 1, '只排一个尾部定时器');
  assert.equal(timers[0].ms, 450, '间隔 = 50ms × 9');
  assert.equal(timers[0].unrefCalled, true, '定时器 unref，不挂住进程');
  clock += 450;
  timers[0].fn();
  assert.deepEqual(runs, [false, true], '尾部只执行一次且 merged=true（告知中间帧被合并）');
  r.onNotify();
  assert.equal(timers.length, 2);
  const pending = timers[1];
  r.dispose();
  r.dispose();
  assert.equal(pending.cleared, true);
  clock += 1000;
  pending.fn();
  r.onNotify();
  assert.equal(runs.length, 2, 'dispose 后不再执行任何 runNow');
});

test('createBudgetRunner：shouldBudget=false（小窗）时即使单次 >=8ms 也保持同步、零定时器', () => {
  let clock = 0, runs = 0, armed = 0;
  const r = TURN_STATS.createBudgetRunner(() => { runs++; clock += 50; }, {
    now: () => clock,
    shouldBudget: () => false,
    setTimeout: () => { armed++; return {}; },
    clearTimeout: () => {},
  });
  for (let i = 0; i < 5; i++) r.onNotify();
  assert.equal(runs, 5);
  assert.equal(armed, 0);
  r.dispose();
});

test('createBudgetRunner：定时器不可用（arm 返回 null）退回同步执行且不残留 pending', () => {
  let clock = 0, runs = [];
  const r = TURN_STATS.createBudgetRunner(merged => { runs.push(merged); clock += 20; }, {
    now: () => clock,
    setTimeout: () => null,
    clearTimeout: () => {},
  });
  r.onNotify();
  r.onNotify();
  r.onNotify();
  assert.deepEqual(runs, [false, false, false], '无法排定时器时全部退回同步处理');
});

test('EventReducerWire：廉价 store 保持逐次同步派生（既有语义不变）', () => {
  globalThis.localStorage = { getItem: () => JSON.stringify({ evSpeed: true }) };
  EventWire.detachAll();
  const store = makeStore(() => frame(1, [header(), text('abcd')]));
  EventWire.ensure(store);
  assert.equal(store.calls, 0, '挂载本身不预读（保持原行为）');
  store.notify();
  store.notify();
  store.notify();
  assert.equal(store.calls, 3, '廉价小窗逐次同步 getState');
  EventWire.detachAll();
});

test('EventReducerWire：小窗（<=400 行）即使单次 getState 昂贵也保持逐次同步', () => {
  globalThis.localStorage = { getItem: () => JSON.stringify({ evSpeed: true }) };
  EventWire.detachAll();
  const store = makeStore(() => { burn(14); return frame(1, [header(), text('abcd')]); });
  EventWire.ensure(store);
  for (let i = 0; i < 4; i++) store.notify();
  assert.equal(store.calls, 4, '小窗始终同步逐次处理');
  EventWire.detachAll();
});

test('EventReducerWire：大窗昂贵 store 密集通知被合并到尾部执行，release 后无残留定时器回调', async () => {
  globalThis.localStorage = { getItem: () => JSON.stringify({ evSpeed: true }) };
  EventWire.detachAll();
  const store = makeStore(() => { burn(14); return frame(1, manyRows()); });
  try {
    EventWire.ensure(store);
    store.notify();   // 首次同步派生，记录 lastWindowRows=420 且 cost >= 8ms
    assert.equal(store.calls, 1);
    for (let i = 0; i < 10; i++) store.notify();
    assert.equal(store.calls, 1, '10 次突发通知在预算间隔内零同步 getState');
    const flushed = await waitUntil(() => store.calls >= 2, 2000);
    assert.ok(flushed && store.calls <= 5, `预算间隔后尾部定时器补跑受控（calls=${store.calls}）`);
    // 再制造一个尾部定时器（连续两帧确保第二帧落在预算间隔内），然后立刻 release
    store.notify();
    store.notify();
    EventWire.release(store);
    assert.equal(store.subs.size, 0);
    const atRelease = store.calls;
    const afterGrace = await settleCalls(() => store.calls, 400);
    assert.equal(afterGrace, atRelease, 'release 后已排定的尾部定时器被取消，不再读 store');
  } finally {
    EventWire.detachAll();
  }
});

test('PerfProjectionWire：挂载首调同步；大窗昂贵 store 突发合并尾部传 merged=true，release 清定时器', async () => {
  PerfWire.detachAll();
  const store = makeStore(() => { burn(14); return frame(1, manyRows()); });
  const origCreateTracker = TURN_STATS.createTracker;
  const mergedLog = [];
  TURN_STATS.createTracker = function (opts) {
    const t = origCreateTracker(opts);
    const origIngest = t.ingest;
    t.ingest = function (snap, merged) { mergedLog.push(merged); return origIngest.call(t, snap, merged); };
    return t;
  };
  globalThis.ZUsageTurnStats = TURN_STATS;
  try {
    const p = PerfWire.acquire(store);
    assert.ok(p != null, '挂载成功');
    assert.equal(store.calls, 1, '首次同步派生 1 次');
    for (let i = 0; i < 10; i++) store.notify();
    assert.equal(store.calls, 1, '昂贵大窗突发通知不逐帧同步 getState');
    const flushed = await waitUntil(() => store.calls >= 2, 2000);
    assert.ok(flushed && store.calls <= 5, `尾部补跑次数受控（calls=${store.calls}）`);
    assert.ok(mergedLog.includes(true), '合并尾部以 merged=true 传给 tapTracker.ingest');
    store.notify();
    store.notify();
    PerfWire.release(store);
    const atRelease = store.calls;
    const afterGrace = await settleCalls(() => store.calls, 400);
    assert.equal(afterGrace, atRelease, 'release 后尾部定时器已清除');
  } finally {
    TURN_STATS.createTracker = origCreateTracker;
    PerfWire.detachAll();
  }
});
