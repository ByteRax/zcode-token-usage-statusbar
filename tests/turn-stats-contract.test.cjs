/* P04 数据/事件契约锁定（raxbox-foundation.md（git 历史） §4 + data-events.md 候选契约）：
 * 只锁 turn-stats.js 的既有语义，不发明期望。E01 事件身份/去重，E02 乱序/epoch/终态，
 * E03 回填/长文本防尖峰，E04 取消/清理。
 *
 * 加载方式：turn-stats.js 是 UMD（module.exports 分支），直接 require（与 tests/turn-stats.test.cjs
 * 同款，已实测）。全部用注入假时钟（options.now / options.setTimeout / options.clearTimeout），
 * 零真实定时器、零真实 DOM（Node 下 subscribeStore 的 window 观测钩子按 typeof 短路，不布防）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTracker, subscribeStore } = require('../turn-stats.js');

function snapshot(seq, rows, sessionId = 's', logEpoch = 'e') {
  return { seq, sessionId, logEpoch, rows: { window: rows } };
}
function header(state = 'running', extra = {}) {
  return { rowId: 1, turnId: 't', kind: 'turnHeader', state, ...extra };
}
function text(value, rowId = 2) { return { rowId, turnId: 't', kind: 'assistantText', text: value }; }

/* ---------- E01：事件身份 / 去重 ---------- */

test('E01: 同一 rowId 重发按行号幂等——新 seq 重放同一窗口不重复计数，同 seq/旧 seq 拒收', () => {
  let now = 0;
  const tracker = createTracker({ now: () => now });
  const rows = [header(), text('abc'), { rowId: 3, turnId: 't', kind: 'reasoning', text: '想' }];
  assert.equal(tracker.ingest(snapshot(1, rows)), true);
  assert.equal(tracker.get('t').totalCharacters, 4);
  // 宿主重推同一窗口（seq 前进、行内容不变）：幂等，计数不涨
  assert.equal(tracker.ingest(snapshot(2, rows)), true);
  assert.equal(tracker.get('t').totalCharacters, 4, '同一 rowId 的行按行号替换，不按条数累加');
  assert.equal(tracker.ingest(snapshot(2, rows)), false, '同 seq 重复投递被拒');
  assert.equal(tracker.ingest(snapshot(1, rows)), false, '旧 seq 迟到投递被拒');
  assert.equal(tracker.get('t').totalCharacters, 4);
});

test('E01: 去重身份是 rowId 而非内容——相同文本换行号即新事件', () => {
  const tracker = createTracker({ now: () => 0 });
  tracker.ingest(snapshot(1, [header(), text('abc', 2)]));
  tracker.ingest(snapshot(2, [header(), text('abc', 2), text('abc', 3)]));
  assert.equal(tracker.get('t').totalCharacters, 6, 'rowId 是唯一事件身份：不能单靠文本内容判重');
});

test('E01: 快照 envelope 校验——缺身份/seq 非安全整数/缺窗口的帧一律拒收', () => {
  const tracker = createTracker({ now: () => 0 });
  assert.equal(tracker.ingest(null), false);
  assert.equal(tracker.ingest({}), false);
  assert.equal(tracker.ingest({ seq: 1, sessionId: 's', logEpoch: 'e' }), false, '缺 rows.window');
  assert.equal(tracker.ingest({ seq: 1, sessionId: 's', logEpoch: 'e', rows: {} }), false);
  assert.equal(tracker.ingest({ seq: 1.5, sessionId: 's', logEpoch: 'e', rows: { window: [] } }), false, 'seq 非整数');
  assert.equal(tracker.ingest({ seq: 1, sessionId: 7, logEpoch: 'e', rows: { window: [] } }), false, 'sessionId 非字符串');
  assert.equal(tracker.ingest({ seq: 1, sessionId: 's', logEpoch: 9, rows: { window: [] } }), false, 'logEpoch 非字符串');
  // 行级残缺不致命：非法行跳过，合法行照常入库
  assert.equal(tracker.ingest(snapshot(1, [null, { turnId: 't', kind: 'assistantText', text: 'x' },
    { rowId: 'bad', turnId: 't', kind: 'assistantText', text: 'y' }, header(), text('ok')])), true);
  assert.equal(tracker.get('t').totalCharacters, 2);
});

/* ---------- E02：乱序 / epoch / 终态 ---------- */

test('E02: 乱序快照不倒退已计状态——旧 seq 整帧拒收，字符计数与速率读数保持', () => {
  let now = 0;
  const tracker = createTracker({ now: () => now });
  tracker.ingest(snapshot(1, [header(), text('abc')]));
  now = 1000;
  tracker.ingest(snapshot(2, [header(), text('abcdef')]));
  const before = tracker.get('t');
  assert.equal(before.characterRate, 3);
  assert.equal(before.totalCharacters, 6);
  // 迟到投递的旧窗口（内容更短、seq 更小）：整帧被 seq 守卫拒绝，任何已计状态不回退
  assert.equal(tracker.ingest(snapshot(1, [header(), text('a')])), false);
  const after = tracker.get('t');
  assert.equal(after.characterRate, 3);
  assert.equal(after.totalCharacters, 6);
});

test('E02: 新 epoch 重新建立基线——turns 清空、seq 允许从低值重启、稳窗重开', () => {
  let now = 0;
  const tracker = createTracker({ now: () => now });
  tracker.ingest(snapshot(50, [header(), text('a'.repeat(100))], 's', 'e1'));
  now = 5000;
  // 纪元切换（宿主日志重开）：旧轮身份作废，seq 基线重置到 -1，低 seq 重新可收
  assert.equal(tracker.ingest(snapshot(1, [header(), text('a'.repeat(600))], 's', 'e2')), true);
  const fresh = tracker.get('t');
  assert.equal(fresh.totalCharacters, 600, 'rowId 替换后字符数一致（此断言不钉 clear——行号替换语义下两种实现同值）');
  assert.equal(fresh.observedMs, 0, 'observedMs=0 钉住 turns.clear()：新基线的 turn.observedAt 是 e2 摄入时刻；clear 被跳过则残留 e1 时刻、observedMs=5000');
  now = 5010;
  tracker.ingest(snapshot(2, [header(), text('a'.repeat(900))], 's', 'e2'));
  now = 5310;
  tracker.ingest(snapshot(3, [header(), text('a'.repeat(990))], 's', 'e2'));
  assert.equal(tracker.get('t').characterRate, 300, 'epoch 切换视同新建：切换后的补齐突发在稳窗内重取基线');
});

test('E02: 旧 epoch 快照切回时同样重建基线（现实现无旧纪元隔离区，按实现锁定）', () => {
  // data-events.md 候选契约要求「旧 epoch 丢弃」；现实现对 epoch 做的是恒等比较：
  // 任何异于当前的 epoch（含更旧的）都触发清空重建。锁实现语义，防无意改动。
  let now = 0;
  const tracker = createTracker({ now: () => now });
  tracker.ingest(snapshot(5, [header(), text('a'.repeat(100))], 's', 'e1'));
  tracker.ingest(snapshot(1, [header(), text('a'.repeat(600))], 's', 'e2'));
  now = 5000;
  assert.equal(tracker.ingest(snapshot(6, [header(), text('a'.repeat(100))], 's', 'e1')), true,
    '旧 epoch 帧不被隔离区丢弃，而是清空后重新采纳');
  assert.equal(tracker.get('t').totalCharacters, 100, '切回 e1 后以 e1 帧内容为新基线');
  assert.equal(tracker.ingest(snapshot(1, [header(), text('x')], 's', 'e1')), false,
    '切回后 seq 基线同样重置：旧纪元里的低 seq 视为重复');
});

test('E02: 终态守卫——seq 守卫下的迟到快照改不了完成轮；更高 seq 的运行帧按实现跟随窗口（无终态粘滞）', () => {
  let now = 0;
  const tracker = createTracker({ now: () => now });
  tracker.ingest(snapshot(1, [header(), text('abc')]));
  now = 1000;
  tracker.ingest(snapshot(2, [header('completedSuccess', { outputTokens: 30, modelDurationMs: 1000 }), text('abc')]));
  const done = tracker.get('t');
  assert.equal(done.complete, true);
  assert.equal(done.tokenRate, 30);
  assert.equal(done.characterRate, null, '完成态不出估算速率');
  // 迟到的旧窗口（running 头、更低 seq）：被拒，终态与完成读数原样保持
  assert.equal(tracker.ingest(snapshot(1, [header(), text('abc')])), false);
  assert.equal(tracker.get('t').complete, true);
  assert.equal(tracker.get('t').tokenRate, 30);
  // data-events.md 要求「乱序不得让 terminal 退回 running」；现实现以最新窗口为准：
  // 更高 seq 的 running 头会把 complete 翻回 false（无粘滞终态）。锁实现语义，防无意改动。
  now = 2000;
  assert.equal(tracker.ingest(snapshot(3, [header(), text('abcd')])), true);
  assert.equal(tracker.get('t').complete, false, '终态随最新窗口的 turnHeader.state 重算，无粘滞');
  // 终态恢复后估算再次被抑制，tokenRate 重新从窗口头字段推导
  now = 3000;
  tracker.ingest(snapshot(4, [header('completedSuccess', { outputTokens: 40, modelDurationMs: 1000 }), text('abcd')]));
  assert.equal(tracker.get('t').complete, true);
  assert.equal(tracker.get('t').characterRate, null);
  assert.equal(tracker.get('t').tokenRate, 40);
});

/* ---------- E03：回填 / 长文本防尖峰 ---------- */

test('E03: 历史行回填不产生假速率——前插旧行不进速率分子，但进校准总数', () => {
  let now = 0;
  const tracker = createTracker({ now: () => now });
  const body = value => ({ rowId: 3, turnId: 't', kind: 'assistantText', text: value });
  tracker.ingest(snapshot(1, [header(), body('abcdef')]));
  now = 1000;
  tracker.ingest(snapshot(2, [header(), body('abcdefghi')]));
  assert.equal(tracker.get('t').characterRate, 3);
  // 宿主往前补拉历史（loadOlder/尾窗截断补拉）：行号小于已知最大行号的未见行是旧行
  now = 2000;
  tracker.ingest(snapshot(3, [header(), { rowId: 2, turnId: 't', kind: 'reasoning', text: 'x'.repeat(5000) }, body('abcdefghijkl')]));
  assert.equal(tracker.get('t').characterRate, 3, '一次前插 5000 字符不得算成窗口内新生成');
  assert.equal(tracker.get('t').totalCharacters, 5012, '校准分子（totalCharacters）仍含回填旧行');
  now = 3000;
  tracker.ingest(snapshot(4, [header(), { rowId: 2, turnId: 't', kind: 'reasoning', text: 'x'.repeat(5000) },
    body('abcdefghijkl'), { rowId: 4, turnId: 't', kind: 'assistantText', text: 'pqr' }]));
  assert.equal(tracker.get('t').characterRate, 3, '回填之后的真实新增照常计入');
  assert.equal(tracker.get('t').totalCharacters, 5015);
});

test('E03: 字符计数口径是码点——代理对各记 1、孤立代理项记 1，速率按码点增量计算', () => {
  let now = 0;
  const tracker = createTracker({ now: () => now });
  // 2 个完整代理对（各 1）+ 1 个孤立低代理项（1）：UTF-16 长度是 5，码点数是 3
  tracker.ingest(snapshot(1, [header(), text('😀😀\uDE00')]));
  assert.equal(tracker.get('t').totalCharacters, 3, 'countCodePoints 与 Array.from(text).length 等价');
  now = 1000;
  tracker.ingest(snapshot(2, [header(), text('😀😀😀\uDE00')]));
  assert.equal(tracker.get('t').totalCharacters, 4);
  assert.equal(tracker.get('t').characterRate, 1, '200ms~2s 窗口内 1 码点/秒：按码点而非 UTF-16 单元');
});

/* ---------- E04：取消 / 清理 ---------- */

test('E04: get 对未知轮次返回 null；轮滑出窗口即删除；dispose 后拒收且全空', () => {
  const tracker = createTracker({ now: () => 0 });
  assert.equal(tracker.get('nope'), null, '未知 turnId 不抛错、返回 null');
  tracker.ingest(snapshot(1, [header(), text('abc')]));
  assert.notEqual(tracker.get('t'), null);
  tracker.ingest(snapshot(2, []));
  assert.equal(tracker.get('t'), null, '整轮滑出快照窗口后轮条目被删除');
  tracker.ingest(snapshot(3, [header()]));
  tracker.dispose();
  assert.equal(tracker.get('t'), null, 'dispose 清空全部轮状态');
  assert.equal(tracker.ingest(snapshot(4, [header()])), false, 'dispose 后 ingest 恒拒收');
});

/* 预算夹具（复用 tests/turn-stats.test.cjs 的 budgetFixture 手法）：注入时钟与定时器，
 * getState 每读一次把时钟推进 costMs，模拟整窗拷贝耗时。 */
function budgetFixture(costMs) {
  const clock = { t: 0 };
  const timers = [];
  const log = { reads: 0, changed: 0, off: 0 };
  let listener, seq = 0;
  const store = {
    getState: () => { log.reads += 1; clock.t += costMs(); return { snapshot: snapshot(++seq, [header(), text('x'.repeat(seq))]) }; },
    subscribe: cb => { listener = cb; return () => { log.off += 1; }; },
  };
  const options = {
    now: () => clock.t,
    setTimeout: (fn, ms) => {
      const t = { ms, cleared: false, fired: false, unref() { t.unrefd = true; }, fire() { t.fired = true; fn(); }, fn };
      timers.push(t);
      return t;
    },
    clearTimeout: t => { if (t) t.cleared = true; },
  };
  const tracker = createTracker({ now: () => clock.t });
  const close = subscribeStore(store, tracker, () => { log.changed += 1; }, options);
  const live = () => timers.filter(t => !t.cleared && !t.fired);
  return { clock, timers, live, log, close, tracker, notify: () => listener() };
}

test('E04: 退订清尾定时器——disarm 收到句柄、迟到 fire 不再读 store、退订幂等、tracker 被 dispose', () => {
  const f = budgetFixture(() => 96);            // 初次同步处理后成本 96ms → 预算间隔 864ms
  f.clock.t += 4;
  f.notify();                                    // 间隔内：只置 pending，排尾定时器
  const timer = f.live()[0];
  assert.ok(timer, '昂贵会话排出了唯一的尾部定时器');
  assert.equal(timer.unrefd, true, '定时器被 unref，不挂住测试进程');
  f.close();
  assert.equal(timer.cleared, true, '退订把 pending 尾定时器交给注入的 disarm 清除');
  assert.equal(f.log.off, 1, '宿主退订恰好一次');
  const reads = f.log.reads;
  timer.fire();                                  // 即使清除后的回调仍被宿主迟到调到
  assert.equal(f.log.reads, reads, '已退订的订阅不再读 store');
  f.notify();
  assert.equal(f.log.reads, reads, '退订后通知不再触发处理');
  assert.equal(f.tracker.get('t'), null, '退订随附 tracker.dispose()');
  f.close();
  assert.equal(f.log.off, 1, '二次退订幂等：不重复调宿主 off');
});

test('E04: 无法排定时器时退回同步处理——不留无人冲刷的 pending，也不落真实定时器', () => {
  const clock = { t: 0 };
  const log = { reads: 0, changed: 0 };
  let listener, seq = 0;
  const store = {
    getState: () => { log.reads += 1; clock.t += 96; return { snapshot: snapshot(++seq, [header(), text('x'.repeat(seq))]) }; },
    subscribe: cb => { listener = cb; return () => {}; },
  };
  const tracker = createTracker({ now: () => clock.t });
  // arm 返回 null（全局定时器缺席的降级缝）：必须同步处理，绝不留 pending
  subscribeStore(store, tracker, () => { log.changed += 1; },
    { now: () => clock.t, setTimeout: () => null, clearTimeout: () => {} });
  const afterSubscribe = log.reads;
  clock.t += 1;
  listener();
  assert.equal(log.reads, afterSubscribe + 1, '无定时器可用：通知当场同步处理');
  assert.equal(log.changed, 2);
  clock.t += 1;
  listener();
  assert.equal(log.reads, afterSubscribe + 2, '后续通知继续逐条同步，无积压');
});
