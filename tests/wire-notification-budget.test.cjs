/* EventReducerWire / PerfProjectionWire 通知预算回归测试：
 * 桥 getState() 对超大会话做整窗深拷贝+冻结时，裸订阅 derive 逐 token 帧同步 getState 会打满渲染主线程。
 * 锁定：小窗（<=400 行）或廉价路径（<8ms）逐次同步、不排定时器；大窗昂贵路径（>400 行且 >=8ms）按
 * cost×9（上限 1s）合并到尾部定时器只处理最新状态；dispose / release / detachAll 清除待冲刷定时器。
 * 合并帧补齐：PerfProjectionWire 的工具边沿靠逐帧差分，被跳过的帧里整段运行过的工具要按行级 startedAt
 * 补回一对 started/finished（终点是上界）；只认终态行、只补一次、同起点不重复；同步路径不补，小窗行为不变。 */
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

/* ---------- 合并帧补齐（预算时钟、定时器与 Date.now 全注入，不真实等待） ---------- */
function clockHarness(skewMs) {
  let clock = 1700000000000, nextId = 1, nowCalls = 0;
  const timers = new Map();
  const fireDue = (to) => {
    for (;;) {
      let pick = null;
      for (const [id, t] of timers) if (!t.cancelled && t.at <= to && (!pick || t.at < pick.at)) pick = { id, at: t.at, fn: t.fn };
      if (!pick) return;
      timers.delete(pick.id);
      clock = Math.max(clock, pick.at);
      pick.fn();
    }
  };
  const realNow = Date.now, realTS = globalThis.ZUsageTurnStats;
  // wire 给事件盖的时间戳与预算时钟同源；skewMs：每取一次走 1ms（真实时钟下同一帧里两次取值可以不等）
  Date.now = skewMs ? () => clock + (nowCalls++) * skewMs : () => clock;
  globalThis.ZUsageTurnStats = Object.assign({}, TURN_STATS, {
    createBudgetRunner: (run, opts) => TURN_STATS.createBudgetRunner(run, Object.assign({}, opts, {
      now: () => clock,
      setTimeout(fn, ms) { const id = nextId++; timers.set(id, { fn, at: clock + ms }); return id; },
      clearTimeout(id) { const t = timers.get(id); if (t) t.cancelled = true; },
    })),
  });
  return {
    now: () => clock,
    spend: (ms) => { clock += ms; },                        // 记一次读的耗时
    frame: (ms) => { fireDue(clock + ms); clock += ms; },   // 下一帧到来：先让中途到期的尾部定时器触发
    idle: (ms) => { fireDue(clock + ms); },                 // 之后再无通知：让排定的尾部定时器到期
    restore() { Date.now = realNow; globalThis.ZUsageTurnStats = realTS; timers.clear(); PerfWire.detachAll(); },
  };
}
function clockedStore(h, costMs, rows0) {
  const subs = new Set();
  let seq = 0, rows = rows0, reads = 0, epoch = 'e1';
  return {
    subs,
    setRows(next) { seq++; rows = next; },
    setEpoch(next) { seq++; epoch = next; },
    getState() {   // 读一次贵 costMs：落进预算的昂贵路径
      reads++; h.spend(costMs);
      return { snapshot: { seq, sessionId: 's', logEpoch: epoch, rows: { window: rows } } };
    },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    notify() { for (const fn of [...subs]) fn(); },
    reads: () => reads,
  };
}
function toolRow(rowId, status, startedAt) {
  return { rowId, turnId: 'cur', kind: 'toolCall', toolName: 'Read', status, inputText: 'a.ts', startedAt };
}
function activeRows(fillerRows, curFirst) {
  const filler = [];
  for (let i = 0; i < fillerRows; i++) filler.push({ rowId: i + 1, turnId: 'old', kind: 'assistantText', text: '历史行', state: 'complete' });
  const cur = [
    { rowId: 5000, turnId: 'cur', kind: 'turnHeader', state: 'running' },
    { rowId: 5001, turnId: 'cur', kind: 'assistantText', text: '', state: 'streaming' },
  ];
  return curFirst ? cur.concat(filler) : filler.concat(cur);   // curFirst：让活动轮排在窗口最前（归组下标 0）
}
function toolSpans(proj) {
  const b = proj.branch('cur');
  return b ? b.spans.filter((s) => s.activity === 'tool') : [];
}

test('PerfProjectionWire：合并帧里整段运行过的工具按行内 startedAt 补回 started/finished（估算上界）', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420));
    const proj = PerfWire.acquire(store);
    assert.equal(store.reads(), 1, '挂载首读同步');
    h.frame(40);
    const sA = h.now();
    store.setRows(activeRows(420).concat([toolRow(5100, 'running', sA)]));
    store.notify();   // 帧 A：工具开跑，排尾部不读
    h.frame(40);
    const sB = h.now();
    store.setRows(activeRows(420).concat([toolRow(5100, 'success', sA), toolRow(5101, 'running', sB)]));
    store.notify();   // 帧 B：5100 结束、5101 开跑，仍合并
    h.frame(40);
    store.setRows(activeRows(420).concat([toolRow(5100, 'success', sA), toolRow(5101, 'success', sB)]));
    store.notify();   // 帧 C：5101 也结束，仍合并
    assert.equal(store.reads(), 1, '三帧都落在预算间隔内，一次没读：逐帧差分看不到任何一把工具的运行态');
    h.idle(1000);     // 尾部定时器到期：只读最新一帧（merged）
    assert.equal(store.reads(), 2);
    const obs = h.now();
    assert.deepEqual(toolSpans(proj), [
      { activity: 'tool', start: sA, end: sB },
      { activity: 'tool', start: sB, end: obs },
    ]);
    assert.equal(proj.branch('cur').gap, false, '补发的事件 seq 连续，不制造假缺口');
    const st = proj.stats();
    assert.equal(st.rejectedEnvelope + st.duplicates, 0);
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：同步路径不补齐——首见即结束的工具行照旧不发事件', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(10));   // 小窗：读再贵也逐次同步
    const proj = PerfWire.acquire(store);
    h.frame(40);
    const sA = h.now();
    store.setRows(activeRows(10).concat([toolRow(5100, 'running', sA)]));
    store.notify();
    const o0 = h.now();
    h.frame(40);
    const sB = h.now();
    store.setRows(activeRows(10).concat([toolRow(5100, 'success', sA), toolRow(5101, 'running', sB)]));
    store.notify();
    const o1 = h.now();
    h.frame(40);
    store.setRows(activeRows(10).concat([
      toolRow(5100, 'success', sA), toolRow(5101, 'success', sB), toolRow(5102, 'success', h.now()),
    ]));
    store.notify();
    const o2 = h.now();
    assert.equal(store.reads(), 4, '小窗逐帧同步');
    assert.deepEqual(toolSpans(proj), [
      { activity: 'tool', start: o0, end: o1 },
      { activity: 'tool', start: o1, end: o2 },
    ], '逐帧看到的 5100／5101 照常；首见即结束的 5102 不发事件（此前行为）');
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：补齐时 startedAt 缺失或非法就退回上次观测时刻，同一毫秒的并行工具并成一段', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420));
    const proj = PerfWire.acquire(store);
    const prevAt = h.now();   // 上一次（也是首次）观测 'cur' 的时刻
    h.frame(40);
    store.setRows(activeRows(420).concat([
      toolRow(5100, 'success', undefined), toolRow(5101, 'success', prevAt), toolRow(5102, 'success', 'not-a-time'),
    ]));
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: prevAt, end: h.now() }]);
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：补齐时 startedAt 不落在两次观测之间（过早或来自未来）按拿不到处理', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420));
    const proj = PerfWire.acquire(store);
    const prevAt = h.now();
    h.frame(40);
    const sOk = h.now();
    store.setRows(activeRows(420).concat([
      toolRow(5110, 'success', prevAt - 5000), toolRow(5111, 'success', sOk + 60000), toolRow(5112, 'success', sOk),
    ]));
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [
      { activity: 'tool', start: prevAt, end: sOk },   // 5110／5111 都退回上次观测时刻，并成一段
      { activity: 'tool', start: sOk, end: h.now() },
    ]);
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：合并帧补齐只补一次——同样的行再经一次合并读不重复补，往前补拉的旧行也不补', () => {
  const h = clockHarness();
  try {
    // 活动轮排在窗口最前：归组下标落 0，顺带锁住「一轮只归一组」
    const store = clockedStore(h, 30, activeRows(420, true));
    const proj = PerfWire.acquire(store);
    h.frame(40);
    const sA = h.now();
    store.setRows(activeRows(420, true).concat([toolRow(5100, 'success', sA)]));
    store.notify();
    h.idle(1000);
    const first = toolSpans(proj);
    assert.equal(first.length, 1);
    assert.equal(store.reads(), 2);
    h.frame(40);
    const old = toolRow(4500, 'success', h.now());   // loadOlder 式回填：行号小于已知最大行号
    store.setRows(activeRows(420, true).concat([old, toolRow(5100, 'success', sA)]));
    store.notify();   // 仍走合并
    assert.equal(store.reads(), 2);
    h.idle(1000);
    assert.equal(store.reads(), 3, '第二次合并读确实发生了');
    assert.deepEqual(toolSpans(proj), first, '已补过的行不再补，补拉的旧行不算缺口里的运行');
    const st = proj.stats();
    assert.equal(st.rejectedEnvelope + st.duplicates, 0);
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：窗口里排在最前的轮只归一组——一直在跑的工具不会每帧先结束后再开', () => {
  const h = clockHarness();
  try {
    const tool = toolRow(2, 'running', 1);
    const frameRows = () => [
      { rowId: 1, turnId: 'cur', kind: 'turnHeader', state: 'running' }, tool,
      { rowId: 3, turnId: 'cur', kind: 'assistantText', text: '', state: 'streaming' },
    ];
    const store = clockedStore(h, 30, frameRows());   // 小窗：逐条通知同步处理
    const proj = PerfWire.acquire(store);
    const t0 = h.now();
    for (let i = 0; i < 3; i++) { h.frame(40); store.setRows(frameRows()); store.notify(); }   // 行没有任何变化
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: t0, end: null }],
      '归组若把首组的轮拆成「一行一组、其余一组」，同一帧会跑两遍差分：先发 finished 再发 started，攒出零长跨度');
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：合并帧补齐只认工具行——不是 toolCall 的行即使状态是终态也不补', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420));
    const proj = PerfWire.acquire(store);
    h.frame(40);
    const sA = h.now();
    store.setRows(activeRows(420).concat([
      { rowId: 5100, turnId: 'cur', kind: 'reasoning', text: '新增推理', status: 'success' },   // 状态是终态、但不是工具行
      { rowId: 5102, turnId: 'cur', kind: 'assistantText', text: '新增文本', state: 'complete' },
      toolRow(5101, 'success', sA),
    ]));
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: sA, end: h.now() }]);
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：合并帧里新出现且仍在运行的工具走原差分路径，不补齐', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420));
    const proj = PerfWire.acquire(store);
    h.frame(40);
    const sA = h.now();
    store.setRows(activeRows(420).concat([toolRow(5100, 'running', sA)]));
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: h.now(), end: null }],
      '仍在运行：只有观测时刻开的口，没有补出来的闭合段');
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：startedAt 带小数时向下取整——core 只收整数时间戳', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420));
    const proj = PerfWire.acquire(store);
    h.frame(40);
    const sA = h.now();
    store.setRows(activeRows(420).concat([toolRow(5100, 'success', sA + 0.7)]));
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: sA, end: h.now() }]);
    assert.equal(proj.stats().rejectedEnvelope, 0);
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：补齐按起点排序——起点与行号顺序相反时先后看起点', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420));
    const proj = PerfWire.acquire(store);
    const prevAt = h.now();
    h.frame(40);
    const sX = h.now();
    store.setRows(activeRows(420).concat([
      toolRow(5100, 'success', sX), toolRow(5101, 'success', undefined),
    ]));
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [
      { activity: 'tool', start: prevAt, end: sX },   // 缺 startedAt 的 5101 退回上次观测时刻，排在前面
      { activity: 'tool', start: sX, end: h.now() },
    ]);
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：换代时清掉上一代的行号高水位与观测时刻——新代首帧不补齐', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420));
    const proj = PerfWire.acquire(store);
    h.frame(40);
    const sA = h.now();
    store.setRows(activeRows(420).concat([toolRow(5100, 'success', sA)]));
    store.setEpoch('e2');   // 这一帧同时换代
    store.notify();
    h.idle(1000);
    const b = proj.branch('cur');
    assert.ok(b, '新代分支存在');
    assert.equal(b.epoch, 1);
    assert.deepEqual(toolSpans(proj), []);
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：startedAt 恰等于本次观测时刻仍算有效（上界含等号）', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420));
    const proj = PerfWire.acquire(store);
    h.frame(40);
    const sA = h.now();
    store.setRows(activeRows(420).concat([toolRow(5100, 'success', sA + 260)]));   // 尾部定时器 +230 触发，读再花 30
    store.notify();
    h.idle(1000);
    const obs = h.now();
    assert.equal(obs, sA + 260, '夹具前提：本次观测时刻正好等于 startedAt');
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: obs, end: obs }]);
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：合并帧补齐只认终态——状态缺失或不是 success／error／cancelled 的新工具行不补', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420));
    const proj = PerfWire.acquire(store);
    h.frame(40);
    const sA = h.now();
    store.setRows(activeRows(420).concat([
      toolRow(5100, undefined, sA), toolRow(5101, 'someNewMiddleState', sA), toolRow(5102, 'idle', sA),
    ]));
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [], '未知状态不当成已结束');
    h.frame(40);
    const sB = h.now();
    store.setRows(activeRows(420).concat([
      toolRow(5100, undefined, sA), toolRow(5101, 'someNewMiddleState', sA), toolRow(5102, 'idle', sA),
      toolRow(5103, 'error', sB), toolRow(5104, 'cancelled', sB),
    ]));
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: sB, end: h.now() }], 'error／cancelled 是终态，照补（同起点并段）');
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：补齐与最近一段工具跨度同起点时不另发——面板行 id 含起点，重复即重复行', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420).concat([toolRow(5100, 'running', undefined)]));
    const proj = PerfWire.acquire(store);   // 首读同步：亲眼看到 5100 在跑，它的跨度起点＝上次观测时刻
    const prevAt = h.now();
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: prevAt, end: null }]);
    h.frame(40);
    store.setRows(activeRows(420).concat([
      toolRow(5100, 'success', undefined), toolRow(5101, 'success', undefined),   // 5100 收尾；5101 整段落在缺口里、拿不到 startedAt
    ]));
    store.notify();
    assert.equal(store.reads(), 1, '仍落在预算间隔内：这一帧合并');
    h.idle(1000);
    const obs1 = h.now();
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: prevAt, end: obs1 }],
      '5101 的起点回退到上次观测时刻，与 5100 那段同起点：那段已盖住它，不另发');
    h.frame(40);
    const sC = h.now();
    store.setRows(activeRows(420).concat([
      toolRow(5100, 'success', undefined), toolRow(5101, 'success', undefined), toolRow(5102, 'success', sC),
    ]));
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [
      { activity: 'tool', start: prevAt, end: obs1 },
      { activity: 'tool', start: sC, end: h.now() },
    ], '起点晚于上次观测的照补：与前一段不同起点，不是重复行');
    assert.equal(proj.stats().duplicates, 0);
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：补齐过的行之后再次进入运行态，走原差分路径续一段，事件 id 不撞', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420));
    const proj = PerfWire.acquire(store);
    h.frame(40);
    const sA = h.now();
    store.setRows(activeRows(420).concat([toolRow(5100, 'success', sA)]));
    store.notify();
    h.idle(1000);
    const first = toolSpans(proj);
    assert.equal(first.length, 1);
    h.frame(400);   // 预算间隔已过：下一条通知同步处理
    store.setRows(activeRows(420).concat([toolRow(5100, 'running', sA)]));
    store.notify();
    const oR = h.now();
    assert.deepEqual(toolSpans(proj), [
      first[0],
      { activity: 'tool', start: oR, end: null },   // 同一 rowId 的第二段运行：转移序号递增，是另一条事实
    ]);
    h.frame(40);
    store.setRows(activeRows(420).concat([toolRow(5100, 'success', sA)]));
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [first[0], { activity: 'tool', start: oR, end: h.now() }]);
    const st = proj.stats();
    assert.equal(st.duplicates + st.rejectedEnvelope, 0);
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：补过的工具行滑出窗口再回来不算新出现的行——行号高水位只增不减', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420));
    const proj = PerfWire.acquire(store);
    h.frame(40);
    const sA = h.now();
    store.setRows(activeRows(420).concat([toolRow(5100, 'success', sA)]));
    store.notify();
    h.idle(1000);
    const first = toolSpans(proj);
    assert.equal(first.length, 1);
    h.frame(40);
    store.setRows(activeRows(420));   // 5100 滑出窗口
    store.notify();
    h.idle(1000);
    h.frame(40);
    store.setRows(activeRows(420).concat([toolRow(5100, 'success', sA)]));   // 又回来（往前补拉）
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), first);
    assert.equal(proj.stats().duplicates, 0);
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：本轮还有工具跨度开着时整帧不补齐——不把仍在运行的工具提前截断', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420).concat([toolRow(5100, 'running', undefined)]));
    const proj = PerfWire.acquire(store);   // 首读同步：亲眼看到 5100 在跑，跨度开着
    const t0 = h.now();
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: t0, end: null }]);
    h.frame(40);
    const sB = h.now();
    store.setRows(activeRows(420).concat([toolRow(5100, 'running', undefined), toolRow(5101, 'success', sB)]));   // 5101 整段落在缺口里
    store.notify();
    assert.equal(store.reads(), 1, '仍落在预算间隔内：这一帧合并');
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: t0, end: null }],
      '补出来的 started 会被并进开着的跨度、紧跟的 finished 把它关掉——所以开着跨度时整帧不补；缺口里的 5101 被它盖住');
    h.frame(400);   // 预算间隔已过：同步处理
    store.setRows(activeRows(420).concat([toolRow(5100, 'success', undefined), toolRow(5101, 'success', sB)]));
    store.notify();
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: t0, end: h.now() }], '真正结束时才收口');
  } finally {
    h.restore();
  }
});

/* 取舍（已写进产品注释）：起点恰为本次观测时刻的补齐跨度是零长的，它会让下一帧回退到同一时刻的工具
 * 被判为同起点而不另发——那把工具因此不单独成段。条件极苛刻（startedAt 与观测时刻同毫秒，且下一把拿不到
 * startedAt），换来的是面板行 id 不重复。 */
test('PerfProjectionWire：补出来的跨度也记起点——下一帧回退到同一时刻时不另发', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420));
    const proj = PerfWire.acquire(store);
    h.frame(40);
    const sA = h.now();
    store.setRows(activeRows(420).concat([toolRow(5100, 'success', sA + 260)]));   // startedAt 恰等于本次观测时刻（尾部 +230，读再花 30）
    store.notify();
    h.idle(1000);
    const obs1 = h.now();
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: obs1, end: obs1 }]);
    h.frame(40);
    store.setRows(activeRows(420).concat([toolRow(5100, 'success', sA + 260), toolRow(5101, 'success', undefined)]));   // 新行拿不到 startedAt
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: obs1, end: obs1 }],
      '5101 的起点回退到上次观测时刻，与上一帧补出的跨度同起点：不另发');
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：时钟每取一次走 1ms 时「同起点不另发」仍然成立——记的起点与回退值同源', () => {
  const h = clockHarness(1);
  try {
    const store = clockedStore(h, 30, activeRows(420).concat([toolRow(5100, 'running', undefined)]));
    const proj = PerfWire.acquire(store);   // 首读同步：5100 在跑
    assert.equal(toolSpans(proj).length, 1);
    h.frame(40);
    store.setRows(activeRows(420).concat([
      toolRow(5100, 'success', undefined), toolRow(5101, 'success', undefined),   // 5100 收尾；5101 拿不到 startedAt
    ]));
    store.notify();
    h.idle(1000);
    const spans = toolSpans(proj);
    assert.equal(spans.length, 1, '回退到上次观测时刻的补齐与刚收口的那段同起点，不另发');
    assert.equal(spans[0].end == null, false, '5100 已收口');
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：换代时清掉「开着跨度」标记——上一代开着工具跨度，新一代缺口里的工具照补', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420).concat([toolRow(5100, 'running', undefined)]));
    const proj = PerfWire.acquire(store);   // e1 首读同步：5100 在跑，跨度开着
    assert.equal(toolSpans(proj).length, 1);
    h.frame(40);
    store.setRows(activeRows(420));   // 换代（重连）：新一代首帧里 5100 行已不在
    store.setEpoch('e2');
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [], '新代从零开始，首帧不补齐');
    h.frame(40);
    const sC = h.now();
    store.setRows(activeRows(420).concat([toolRow(5101, 'success', sC)]));
    store.notify();
    h.idle(1000);
    assert.deepEqual(toolSpans(proj), [{ activity: 'tool', start: sC, end: h.now() }],
      '上一代留下的「开着」标记不能挡住新代的补齐');
  } finally {
    h.restore();
  }
});

test('PerfProjectionWire：收口帧照补——开着跨度的工具本帧结束，缺口里的工具补出来，同时仍在运行的工具照常开口', () => {
  const h = clockHarness();
  try {
    const store = clockedStore(h, 30, activeRows(420).concat([toolRow(5100, 'running', undefined)]));
    const proj = PerfWire.acquire(store);   // 首读同步：5100 在跑
    const t0 = h.now();
    h.frame(40);
    const sB = h.now();
    store.setRows(activeRows(420).concat([
      toolRow(5100, 'success', undefined),            // 上一帧开着跨度的工具：本帧结束
      toolRow(5101, 'success', sB),                   // 整段落在缺口里
      toolRow(5102, 'running', sB),                   // 本帧新开跑
    ]));
    store.notify();
    h.idle(1000);
    const obs = h.now();
    assert.deepEqual(toolSpans(proj), [
      { activity: 'tool', start: t0, end: obs },      // 5100：收口
      { activity: 'tool', start: sB, end: obs },      // 5101：补出来（5100 一收口，「开着」标记就清，补齐照常）
      { activity: 'tool', start: obs, end: null },    // 5102：仍在运行
    ]);
  } finally {
    h.restore();
  }
});
