/* RaxBox Foundation Phase II S05：事件归约器生产接线契约。
 * E11 生产证明（真实链路）：真实 store 快照流 → 真实 turn-stats tracker（旁路 tap）→
 * 最小 metadata 事件 → ZUsageEventReducer → 真实消费表达式（08 分片同款）。
 * 锁定：显式关闭时零挂载（消费走 legacy 逐字节）、开启/缺省时消费读归约器（绕开=本测试红）、
 * epoch 换代清态、终态后速率消失、wire 幂等 + detachAll 释放、wire 为旁路（不改变
 * tracker 输入输出）。全部同步派生（裸订阅，无定时器）；localStorage 桩注入偏好。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const TURN_STATS = require('../turn-stats.js');
require('../src/overlay/05-event-reducer-core.js');
require('../src/overlay/05-event-reducer-wire.js');
// 测试环境桥接：overlay 注入页里 turn-stats 的 UMD 走 globalThis 分支；Node 下
// UMD 走 module.exports，wire 按页面形态读 globalThis，此处显式镜像。
globalThis.ZUsageTurnStats = TURN_STATS;
const Wire = globalThis.ZUsageEventReducerWire;
const ORIG_WIRE_LIVE_RATE_FOR = Wire.liveRateFor;   // 收尾用例的快照：用例里对全局入口的覆盖必须全部还原

function makeStore(frames) {
  const subs = new Set();
  let i = 0;
  return {
    // 宿主 store 的 state 形态：{ snapshot }（wire 读 st.snapshot）
    getState() { return { snapshot: frames[Math.min(i, frames.length - 1)] }; },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    notify() { for (const fn of subs) fn(); },            // 重派当前帧
    push() { if (i < frames.length - 1) i++; for (const fn of subs) fn(); },
  };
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
function setOptIn(on) {
  globalThis.localStorage = {
    getItem: (k) => (k === 'zusage3' ? JSON.stringify({ evSpeed: on }) : null),
  };
}

/* 08 分片消费覆盖表达式同款（消费侧镜像，供 E11 断言） */
function consumerRate(trackerStats, charsPerToken) {
  if (trackerStats && !trackerStats.complete &&
      typeof globalThis.ZUsageEventReducerWire !== 'undefined' && globalThis.ZUsageEventReducerWire) {
    const evRate = globalThis.ZUsageEventReducerWire.liveRateFor('t');
    if (evRate != null) return { rate: evRate / (charsPerToken || 2), source: 'reducer' };
  }
  if (trackerStats && trackerStats.characterRate != null) {
    return { rate: trackerStats.characterRate / (charsPerToken || 2), source: 'legacy' };
  }
  return { rate: null, source: 'legacy' };
}

test('E11-static: 08 分片真实接线静态钉（覆盖块与 ensure 挂载在场，防静默移除）', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'overlay', '08-instance-bridge-and-subrate.js'), 'utf8');
  assert.match(src, /ZUsageEventReducerWire\.ensure\(store\)/,
    '08 绑定 store 后必须挂 wire（删除即红）');
  assert.match(src, /ZUsageEventReducerWire\.liveRateFor\(bridge\.turnId\)/,
    '08 主 chip 消费点必须读归约器（删除即红）');
  assert.match(src, /characterRate: evRate/,
    'wire 挂载覆盖必须落到 characterRate（删除即红）');
});

test('E11: 真实流 → wire → reducer → 消费表达式读到归约器速率（开启）', () => {
  setOptIn(true);
  Wire.detachAll();
  const store = makeStore([
    frame(1, [header(), text('abcd')]),
    frame(2, [header(), text('abcd'), text('efghij', 3)]),
  ]);
  const tracker = TURN_STATS.createTracker({ now: () => 1000 });
  tracker.ingest(store.getState().snapshot, true);
  const record = Wire.ensure(store);
  assert.ok(record != null, '开启下 wire 挂载成功');
  store.notify();   // 帧 1（4 字符）
  store.push();     // 帧 2（+6 字符，派生 delta 后跨度 ≥200ms 由 reducer 时钟判）
  // 受控时钟：Date.now 每读推进 300ms（finally 还原）——两帧派生样本跨度 ≥200ms，
  // 归约器必须给出实时速率（R1-A：原断言 live==null||live>0 是恒真式，已修）
  const origNow = Date.now;
  let clock = 0;
  Date.now = () => (clock += 300);
  let live, consumed;
  try {
    Wire.detachAll();   // 丢弃真实时钟 wire：受控时钟下从零建第二条（样本窗自洽）
    const store2 = makeStore([
      frame(1, [header(), text('abcd')]),
      frame(2, [header(), text('abcd'), text('efghij', 3)]),
    ]);
    const record2 = Wire.ensure(store2);
    store2.notify();
    store2.push();
    live = record2.liveRateFor('t');
    consumed = consumerRate(tracker.get('t'), 2);
  } finally {
    Date.now = origNow;
    Wire.detachAll();
  }
  assert.ok(live != null && live > 0, '受控时钟下归约器必须给出实时速率');
  assert.equal(consumed.source, 'reducer', '开启消费读归约器（E11 真实功能状态）');
  assert.ok(Math.abs(consumed.rate - live / 2) < 1e-9);
});

test('E11b: reducer 有实时速率时消费必须走归约器（bypass=legacy → 本测试红）', () => {
  setOptIn(true);
  // 直连归约器构造 200ms+ 跨度的实时速率（受控时钟推进 ≥200ms），验证消费表达式真读归约器
  let clock = 0;
  const RD = globalThis.ZUsageEventReducer.createReducer({ now: () => (clock += 300) });
  RD.ingest({ schema_version: '1.0', kind: 'stream.epoch', eventId: 'ep',
              streamId: '*', epoch: 'e1' });
  // 全局入口的原函数：finally 里必须还原。此前「旁路成 null」的那处覆盖从不还原，本文件后面所有用例
  // 见到的全局入口都是这个桩——「已挂载但没有速率时全局入口返回 null」这条断言因此形同虚设。
  const saved = globalThis.ZUsageEventReducerWire.liveRateFor;
  try {
    RD.ingest({ schema_version: '1.0', kind: 'model.output.delta',
                eventId: 'd1', streamId: 't', epoch: 'e1', sequence: 1,
                metadata: { charsDelta: 100 } });
    RD.ingest({ schema_version: '1.0', kind: 'model.output.delta',
                eventId: 'd2', streamId: 't', epoch: 'e1', sequence: 2,
                metadata: { charsDelta: 50 } });
    const live = RD.getLiveRate('t');
    assert.ok(live != null && live.rate > 0, '受控时钟下速率窗达成（跨度 300ms）');
    // 消费表达式（08 同款）在归约器有速率时必须 source=reducer
    globalThis.ZUsageEventReducerWire.liveRateFor = () => live.rate;
    const consumed = consumerRate({ complete: false, characterRate: 999 }, 2);
    globalThis.ZUsageEventReducerWire.liveRateFor = saved;
    assert.equal(consumed.source, 'reducer', '归约器速率优先于 tracker 直读');
    assert.ok(Math.abs(consumed.rate - live.rate / 2) < 1e-9);
    // bypass 形态：liveRateFor 被旁路成 null → 退 legacy（测试对绕开必红的机制）
    globalThis.ZUsageEventReducerWire.liveRateFor = () => null;
    const bypassed = consumerRate({ complete: false, characterRate: 999 }, 2);
    assert.equal(bypassed.source, 'legacy');
  } finally {
    // Date.now 未被改动（受控时钟在 reducer 注入），无需恢复
    globalThis.ZUsageEventReducerWire.liveRateFor = saved;
  }
});

test('E16: 显式关闭时零挂载、消费逐字节走 legacy', () => {
  setOptIn(false);
  Wire.detachAll();
  const store = makeStore([frame(1, [header(), text('abcd')])]);
  assert.equal(Wire.ensure(store), null, '显式 evSpeed:false：wire 零挂载（关闭用户零额外成本）');
  const tracker = TURN_STATS.createTracker({ now: () => 1000 });
  tracker.ingest(store.getState().snapshot, true);
  const consumed = consumerRate(tracker.get('t'), 2);
  assert.equal(consumed.source, 'legacy');
  Wire.detachAll();
});

test('E16-optout: 缺省（无 zusage3 偏好）挂载——v754 默认开的核心语义', () => {
  globalThis.localStorage = { getItem: () => null };
  Wire.detachAll();
  const store = makeStore([frame(1, [header(), text('abcd')])]);
  assert.notEqual(Wire.ensure(store), null, '缺键=默认开：wire 挂载（opt-out）');
  Wire.detachAll();
});

test('E16-optout: 损坏 JSON 同缺键按开；非对象偏好按开', () => {
  globalThis.localStorage = { getItem: (k) => (k === 'zusage3' ? '{not json' : null) };
  Wire.detachAll();
  const store = makeStore([frame(1, [header(), text('abcd')])]);
  assert.notEqual(Wire.ensure(store), null, '损坏 JSON=默认开（fail-safe 回 legacy 的消费端兜底）');
  Wire.detachAll();
  globalThis.localStorage = { getItem: (k) => (k === 'zusage3' ? JSON.stringify(['not', 'object']) : null) };
  Wire.detachAll();
  const store2 = makeStore([frame(1, [header(), text('abcd')])]);
  assert.notEqual(Wire.ensure(store2), null, '偏好形状异常（数组）=默认开');
  Wire.detachAll();
});

test('E13-pin: epoch 换代清 seenEvents（确定性 eventId 跨代重放不被旧表遮蔽）', () => {
  // S05 R3-B 缺口 pin：resetForEpoch 必须连 seenEvents/seenOrder 一并清理
  const RD = globalThis.ZUsageEventReducer.createReducer();
  RD.ingest({ schema_version: '1.0', kind: 'stream.epoch', eventId: 'ep1',
              streamId: '*', epoch: 'e1' });
  assert.equal(RD.ingest({ schema_version: '1.0', kind: 'model.output.delta',
                           eventId: 'd:t:100', streamId: 't', epoch: 'e1',
                           sequence: 1, metadata: { charsDelta: 5 } }), true);
  RD.ingest({ schema_version: '1.0', kind: 'stream.epoch', eventId: 'ep2',
              streamId: '*', epoch: 'e2' });
  assert.equal(RD.ingest({ schema_version: '1.0', kind: 'model.output.delta',
                           eventId: 'd:t:100', streamId: 't', epoch: 'e2',
                           sequence: 1, metadata: { charsDelta: 5 } }), true,
               '换代后 seenEvents 已清：同 id 新代事件不得被旧表拒收');
});

test('E13: epoch 换代（宿主 logEpoch 变化）→ 归约器清态，旧流速率消失', () => {
  setOptIn(true);
  Wire.detachAll();
  const rows = [header(), text('abcdef')];
  const store = makeStore([frame(1, rows, 'e1'), frame(2, rows, 'e2')]);
  const record = Wire.ensure(store);
  store.notify();            // e1：首帧派生
  store.push();              // e2：换代
  const st = record.reducer.stats();
  assert.equal(st.epoch, 'e2', 'wire 以宿主 logEpoch 激活 epoch');
  assert.equal(st.epochSwitches, 2, 'e1 激活 + e2 换代各计一次');
  assert.equal(record.reducer.getLiveRate('t'), null, '换代清态');
  Wire.detachAll();
});

test('E13: 终态粘滞传导（complete 帧 → terminal 事件 → 速率消失）', () => {
  setOptIn(true);
  Wire.detachAll();
  const store = makeStore([
    frame(1, [header('running'), text('abcdef')]),
    frame(2, [header('completedSuccess'), text('abcdef')]),
  ]);
  const record = Wire.ensure(store);
  store.notify();
  const mid = record.reducer.getTurnState('t');
  assert.equal(mid.terminal, null);
  store.push();
  assert.equal(record.reducer.getTurnState('t').terminal, 'complete');
  assert.equal(record.reducer.getLiveRate('t'), null, '终态后无实时速率');
  Wire.detachAll();
});

test('E15: wire 幂等（每 store 一条）且 detachAll 释放（后续帧不再喂归约器）', () => {
  setOptIn(true);
  Wire.detachAll();
  const store = makeStore([frame(1, [header(), text('a')]), frame(2, [header(), text('ab')])]);
  const first = Wire.ensure(store);
  const second = Wire.ensure(store);
  assert.ok(first != null && second == null, '同 store 二次 ensure 幂等返回 null');
  assert.equal(Wire.stats().length, 1);
  store.notify();
  const accepted = first.reducer.stats().accepted;
  assert.ok(accepted >= 1, 'notify 后 wire 真实派生事件（防夹具空转假绿）');
  Wire.detachAll();
  assert.equal(Wire.stats().length, 0);
  store.push();
  assert.equal(first.reducer.stats().accepted, accepted, 'detach 后订阅已释放');
});

test('E16: wire 是旁路——同帧下 legacy tracker 输出与有 wire 时逐字节一致', () => {
  setOptIn(true);
  Wire.detachAll();
  const frames = [frame(1, [header(), text('abcdef')]),
                  frame(2, [header(), text('abcdef'), text('gh', 3)])];
  const base = TURN_STATS.createTracker({ now: () => 1000 });
  for (const f of frames) base.ingest(f, true);
  const store = makeStore(frames);
  const withWire = TURN_STATS.createTracker({ now: () => 1000 });
  withWire.ingest(store.getState().snapshot, true);
  Wire.ensure(store);
  store.push();   // wire 派生自身 tapTracker；withWire 由测试直接 ingest 同帧
  withWire.ingest(frames[1], true);
  const a = base.get('t');
  const b = withWire.get('t');
  assert.equal(a.totalCharacters, b.totalCharacters);
  assert.equal(a.characterRate, b.characterRate, 'wire 不改变 tracker 输入输出（旁路）');
  assert.equal(a.complete, b.complete);
  Wire.detachAll();
});

/* 两代重注入（每日巡检 2026-12-11 WDA-177 同族，审查修复）：热重注入是同一 realm 重新求值整份 overlay，
 * globalThis 上上一代的 wire 还在；00 分片顶层的启动自清对它调 detachAll，本代 05 分片随后才换上新对象。
 * 这里在同一个 vm context 里按真实顺序跑两遍 wire 分片，中间插入启动自清那一行原文，数 store 上的活跃订阅。 */
function makeReinjectBox(evSpeed) {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
  const boot = read('src/overlay/00-boot-state-i18n.js');
  const at = boot.indexOf('globalThis.ZUsageEventReducerWire');
  assert.ok(at > 0, '00 分片启动自清里有旧代归约 wire 的自清语句');
  const line = boot.slice(boot.lastIndexOf('\n', at) + 1, boot.indexOf('\n', at));
  const box = vm.createContext({
    document: { querySelectorAll: () => ({ forEach() {} }) },
    localStorage: { getItem: (k) => (k === 'zusage3' ? JSON.stringify({ evSpeed }) : null) },
  });
  const run = (rel) => vm.runInContext(read(rel), box);
  run('turn-stats.js');
  run('src/overlay/05-event-reducer-core.js');
  const subs = new Set();
  const store = {
    getState() { return { snapshot: frame(1, [header(), text('abcd')]) }; },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
  return { box, store, subs,
    loadWire: () => run('src/overlay/05-event-reducer-wire.js'),
    runBootLine: () => vm.runInContext(line, box) };
}

test('两代重注入：启动自清解除上一代 wire 的订阅，本代重新挂载后 store 上恰好一条', () => {
  const r = makeReinjectBox(true);
  r.loadWire();                                   // 上一代
  const prev = r.box.ZUsageEventReducerWire;
  assert.ok(prev && typeof prev.detachAll === 'function', '上一代 wire 在 globalThis 上');
  assert.ok(prev.ensure(r.store) != null, '上一代挂上 store');
  assert.equal(r.subs.size, 1);
  r.runBootLine();                                // 本代 00 分片顶层的启动自清
  assert.equal(r.subs.size, 0, '上一代的订阅已解除');
  assert.equal(prev.stats().length, 0, '上一代的登记已清空');
  r.loadWire();                                   // 本代 05 分片：同一 realm 重新求值
  const cur = r.box.ZUsageEventReducerWire;
  assert.notEqual(cur, prev, 'globalThis 上换成本代的对象');
  assert.equal(r.subs.size, 0, '分片顶层零副作用：求值本身不挂订阅');
  assert.ok(cur.ensure(r.store) != null, '本代重新挂上同一个 store');
  assert.equal(r.subs.size, 1, 'store 上恰好一条订阅');
  assert.equal(cur.stats().length, 1);
  r.runBootLine();                                // 再注入一代：不抛、不双重释放
  assert.equal(r.subs.size, 0);
  r.loadWire();
  r.box.ZUsageEventReducerWire.ensure(r.store);
  assert.equal(r.subs.size, 1, '第三代同样恰好一条');
});

test('两代重注入（显式关闭 evSpeed）：两代都不挂载，启动自清不改变关闭用户的行为', () => {
  const r = makeReinjectBox(false);
  r.loadWire();
  const prev = r.box.ZUsageEventReducerWire;
  assert.equal(prev.ensure(r.store), null, '显式关闭：上一代不挂');
  assert.equal(prev.liveRateFor('t'), null);
  r.runBootLine();
  r.loadWire();
  assert.equal(r.box.ZUsageEventReducerWire.ensure(r.store), null, '显式关闭：本代不挂');
  assert.equal(r.subs.size, 0);
  assert.equal(r.box.ZUsageEventReducerWire.liveRateFor('t'), null);
});

/* detachAll 的三个既有行为（第三轮审查 B9：对应变异此前都能幸存）。它现在每次重注入都会被启动自清调用，
 * 多 store、自回收、空速率这三条必须有常驻用例。 */
function makeCountingStore(getState) {
  const subs = new Set();
  return { subs,
    getState,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    notify() { for (const fn of [...subs]) fn(); } };
}

test('detachAll 清掉每一条 store 的订阅：两条 store 都归零、登记清空（逐条摘除不得跳条）', () => {
  setOptIn(true);
  Wire.detachAll();
  const s1 = makeCountingStore(() => ({ snapshot: frame(1, [header(), text('abcd')]) }));
  const s2 = makeCountingStore(() => ({ snapshot: frame(1, [header()]) }));
  assert.ok(Wire.ensure(s1) != null && Wire.ensure(s2) != null, '前提：两条 store 都挂上');
  assert.equal(Wire.stats().length, 2);
  assert.equal(s1.subs.size + s2.subs.size, 2);
  Wire.detachAll();
  assert.equal(s1.subs.size, 0, '第一条 store 的订阅已解除');
  assert.equal(s2.subs.size, 0, '第二条 store 的订阅也解除');
  assert.equal(Wire.stats().length, 0);
});

test('wrap 层发出 null state 时 wire 自回收：订阅解除、从登记里摘除，同一 store 可以重新挂载', () => {
  setOptIn(true);
  Wire.detachAll();
  let state = { snapshot: frame(1, [header(), text('abcd')]) };
  const store = makeCountingStore(() => state);
  assert.ok(Wire.ensure(store) != null && store.subs.size === 1 && Wire.stats().length === 1, '前提：已挂载');
  state = null;
  store.notify();
  assert.equal(store.subs.size, 0, '自回收：订阅解除');
  assert.equal(Wire.stats().length, 0, '自回收：从登记里摘除，不留已死的 wire');
  assert.ok(Wire.ensure(store) != null && Wire.stats().length === 1, '摘除后同一 store 可以重新挂载');
  Wire.detachAll();
});

test('没喂帧时速率是 null：消费端据此回退 legacy，不会把 0 当成归约器速率', () => {
  setOptIn(true);
  Wire.detachAll();
  const store = makeCountingStore(() => ({ snapshot: frame(1, [header(), text('abcd')]) }));
  const record = Wire.ensure(store);
  assert.ok(record != null, '前提：已挂载');
  assert.equal(record.liveRateFor('t'), null);
  assert.equal(Wire.liveRateFor('t'), null);
  Wire.detachAll();
});

/* WDA-192：实例桥每次重绑拿到的都是新的租约句柄（turn-stats.js zuWrapStore 每次调用返回一个新的冻结包装），
 * ensure 的按对象判重挡不住「同一会话、新句柄」。桥解除旧句柄时（08 分片 bridgeDetach）经 release 放掉
 * 绑在它上面的 wire——不放，每次重绑就多一条再也收不到通知的 wire（订阅、旁路 tracker、归约器都留着）。 */
test('release：桥解除某个租约句柄时，绑在它上面的 wire 一并释放；没绑过或已释放返回 false', () => {
  setOptIn(true);
  Wire.detachAll();
  const a = makeCountingStore(() => ({ snapshot: frame(1, [header(), text('abcd')]) }));
  const b = makeCountingStore(() => ({ snapshot: frame(1, [header(), text('abcd')]) }));
  assert.ok(Wire.ensure(a) != null && Wire.ensure(b) != null, '前提：两条都挂上');
  assert.equal(Wire.stats().length, 2);
  assert.equal(Wire.release(a), true, '确有释放');
  assert.equal(Wire.stats().length, 1, '只剩另一条');
  assert.equal(a.subs.size, 0, '旧句柄上的订阅已撤');
  assert.equal(b.subs.size, 1, '别的句柄不受影响');
  assert.equal(Wire.release(a), false, '重复释放：没有可释放的');
  assert.equal(Wire.release({}), false, '没绑过的句柄');
  assert.equal(Wire.stats().length, 1);
  assert.ok(Wire.ensure(a) != null, '释放后同一句柄可以重新挂上（设置页关了再开的语义不变）');
  assert.equal(Wire.stats().length, 2);
  Wire.detachAll();
});

test('同一会话换新租约句柄再 ensure 不累积：旧句柄释放后只剩新句柄那一条，新句柄照常出速率', () => {
  setOptIn(true);
  Wire.detachAll();
  let clock = 0;
  const origNow = Date.now;
  Date.now = () => (clock += 300);   // 受控时钟：每读推进 300ms，两帧即满足 ≥200ms 的样本跨度
  try {
    const underlying = makeStore([
      frame(1, [header(), text('abcd')]),
      frame(2, [header(), text('abcd'), text('efghij', 3)]),
      frame(3, [header(), text('abcd'), text('efghij', 3), text('klmnopqr', 4)]),
    ]);
    const lease = () => {            // 两个租约句柄包同一条底层会话 store（真实桥 zuWrapStore 的形状）
      const subs = new Set();
      return { subs,
        getState: () => underlying.getState(),
        subscribe(fn) { const off = underlying.subscribe(fn); subs.add(off); return () => { subs.delete(off); off(); }; },
        off() { for (const off of [...subs]) off(); subs.clear(); } };  // 真实包装：off 后不再转发
    };
    const first = lease();
    const rec1 = Wire.ensure(first);
    assert.ok(rec1 != null);
    underlying.notify();   // 帧 1
    underlying.push();     // 帧 2
    assert.ok(rec1.liveRateFor('t') > 0, '前提：第一个句柄的 wire 照常出速率');
    first.off();           // 桥解除旧租约
    Wire.release(first);   // bridgeDetach 随后放掉它的 wire
    const second = lease();
    const rec2 = Wire.ensure(second);
    assert.ok(rec2 != null);
    assert.equal(Wire.stats().length, 1, '同一会话换了句柄：只剩新句柄这一条');
    assert.equal(Wire.liveRateFor('t'), null, '新 wire 刚挂上、还没见到两帧：没有速率，消费端走既有回退');
    underlying.notify();   // 帧 2
    underlying.push();     // 帧 3
    assert.ok(rec2.liveRateFor('t') > 0, '新句柄的 wire 照常出速率');
    assert.equal(Wire.liveRateFor('t'), rec2.liveRateFor('t'), '全局入口读的是新句柄');
    assert.equal(first.subs.size, 0, '旧句柄上没有残留订阅');
  } finally {
    Date.now = origNow;
    Wire.detachAll();
  }
});

/* 收尾（本文件按定义顺序跑，这条在最后）：E11b 曾把全局入口覆盖成桩后不还原，后面所有用例对全局入口的断言
 * 都跑在桩上而无人察觉。这里钉住「跑完之后全局入口还是模块加载时的那个函数」——还原行被删掉即红。 */
test('收尾：全局入口 liveRateFor 已还原为模块加载时的函数', () => {
  assert.equal(globalThis.ZUsageEventReducerWire.liveRateFor, ORIG_WIRE_LIVE_RATE_FOR,
    '有用例覆盖了全局入口却没有还原（此前的用例都跑在桩上）');
});
