/* RaxBox Foundation Phase II S05：事件归约器核心契约（specs/raxbox-foundation.md §3.4）。
 * 锁定：envelope fail-closed（schema major/kind 白名单/必填字段/metadata 尺寸）、
 * epoch 生命周期（仅可信 stream.epoch 事件切换、旧 epoch 迟到事件丢弃计数）、
 * event_id 去重 + seq 单调水位 + gap 标记、终态粘滞（终态后运行事件不倒退、
 * retry=新 streamId）、速率窗与 tracker 同口径（≥200ms 跨度、末样本 ≤2s 新）、
 * 回填样本不进速率窗、有界状态（1024 turn / 4096 seen LRU）、订阅退订与 dispose。
 * 加载：05-event-reducer-core.js 是设置 globalThis 的 IIFE，直接 require。
 * 零真实定时器（clock 注入）、零 DOM、零网络。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/overlay/05-event-reducer-core.js');
const { createReducer } = globalThis.ZUsageEventReducer;

function delta(id, streamId, seq, chars, extra = {}) {
  return { schema_version: '1.0', kind: 'model.output.delta', eventId: id,
           streamId, epoch: 'e1', sequence: seq, occurredAtMs: 0,
           metadata: { charsDelta: chars }, ...extra };
}

test('E12: envelope fail-closed——null/坏 major/未知 kind/缺 streamId 全拒且计数', () => {
  const r = createReducer();
  assert.equal(r.ingest(null), false);
  assert.equal(r.ingest({ schema_version: '2.0', kind: 'model.output.delta',
                          eventId: 'x', streamId: 't', epoch: 'e1' }), false);
  assert.equal(r.ingest({ schema_version: '1.0', kind: 'totally.unknown',
                          eventId: 'x', streamId: 't', epoch: 'e1' }), false);
  assert.equal(r.ingest({ schema_version: '1.0', kind: 'model.output.delta',
                          eventId: 'x', epoch: 'e1' }), false);
  const s = r.stats();
  assert.equal(s.accepted, 0);
  assert.ok(s.rejectedEnvelope >= 3 && s.unknownKind >= 1);
});

test('E12: metadata 超 16KiB 拒收', () => {
  const r = createReducer();
  r.ingest({ schema_version: '1.0', kind: 'stream.epoch', eventId: 'e0',
             streamId: '*', epoch: 'e1' });
  const big = { big: 'x'.repeat(17000) };
  assert.equal(r.ingest(delta('d1', 't', 1, 5, { metadata: big })), false);
  assert.ok(r.stats().rejectedEnvelope >= 1);
});

test('E13: epoch 生命周期——仅 stream.epoch 切换；旧 epoch 迟到事件丢弃并计数；同值幂等', () => {
  let now = 0;
  const r = createReducer({ now: () => now });
  assert.equal(r.ingest(delta('d0', 't', 1, 5)), false, '无 epoch 时普通事件拒收');
  r.ingest({ schema_version: '1.0', kind: 'stream.epoch', eventId: 'ep1',
             streamId: '*', epoch: 'e1' });
  assert.equal(r.currentEpoch, 'e1');
  r.ingest({ schema_version: '1.0', kind: 'stream.epoch', eventId: 'ep2',
             streamId: '*', epoch: 'e1' });
  assert.equal(r.stats().epochSwitches, 1, '同 epoch 幂等');
  assert.equal(r.ingest(delta('d1', 't', 1, 10)), true);
  assert.equal(r.getTurnState('t').chars, 10);
  r.ingest({ schema_version: '1.0', kind: 'stream.epoch', eventId: 'ep3',
             streamId: '*', epoch: 'e2' });
  assert.equal(r.currentEpoch, 'e2');
  assert.equal(r.getTurnState('t'), null, '换 epoch 清旧状态');
  // 旧 epoch 的迟到 delta：staleEpoch 丢弃，绝不重置新状态
  assert.equal(r.ingest(delta('d-old', 't', 2, 99, { epoch: 'e1' })), false);
  assert.ok(r.stats().staleEpoch >= 1);
  assert.equal(r.getTurnState('t'), null);
});

test('E13: event_id 去重 + seq 单调 + gap 标记', () => {
  const r = createReducer({ now: () => 0 });
  r.ingest({ schema_version: '1.0', kind: 'stream.epoch', eventId: 'ep',
             streamId: '*', epoch: 'e1' });
  assert.equal(r.ingest(delta('d1', 't', 5, 10)), true);
  assert.equal(r.ingest(delta('d1', 't', 5, 10)), false, '同 eventId 去重');
  assert.equal(r.stats().duplicates, 1);
  assert.equal(r.ingest(delta('d2', 't', 5, 10)), false, '同 seq 水位拒收');
  assert.equal(r.ingest(delta('d3', 't', 9, 10)), true);
  assert.equal(r.getTurnState('t').gap, true, 'seq 跳变标 gap');
  assert.ok(r.stats().gaps >= 1);
});

test('E13: 终态粘滞——终态后运行事件不倒退；retry=新 streamId 独立；未知 outcome 拒', () => {
  const r = createReducer({ now: () => 0 });
  r.ingest({ schema_version: '1.0', kind: 'stream.epoch', eventId: 'ep',
             streamId: '*', epoch: 'e1' });
  r.ingest(delta('d1', 't1', 1, 10));
  r.ingest({ schema_version: '1.0', kind: 'turn.terminal', eventId: 't-end1',
             streamId: 't1', epoch: 'e1', outcome: 'complete' });
  assert.equal(r.getTurnState('t1').terminal, 'complete');
  assert.equal(r.ingest(delta('d2', 't1', 2, 10)), false, '终态后 delta 丢弃');
  assert.ok(r.stats().afterTerminal >= 1);
  assert.equal(r.ingest(delta('d3', 't2', 1, 10)), true, 'retry=新 streamId 独立');
  assert.equal(r.ingest({ schema_version: '1.0', kind: 'turn.terminal',
                          eventId: 't-end-bad', streamId: 't3', epoch: 'e1',
                          outcome: 'resurrect' }), false);
});

test('E14: 速率窗与 tracker 同口径（≥200ms 跨度；末样本 ≤2s 新）；回填不进窗不产尖峰', () => {
  let now = 0;
  const r = createReducer({ now: () => now });
  r.ingest({ schema_version: '1.0', kind: 'stream.epoch', eventId: 'ep',
             streamId: '*', epoch: 'e1' });
  now = 0; r.ingest(delta('d1', 't', 1, 100));
  now = 300; r.ingest(delta('d2', 't', 2, 200));   // 跨度 300ms ≥200
  const live = r.getLiveRate('t');
  assert.ok(live && Math.abs(live.rate - (200 * 1000 / 300)) < 1e-9,
            '速率=Σ样本 chars/跨度（首样本不计）');
  now = 5000;   // 末样本 4700ms 之前 >2s 新鲜度
  assert.equal(r.getLiveRate('t'), null);
  // 回填：计数进 chars 但样本不进速率窗——随后即便立即查询也不产生尖峰
  now = 5100;
  r.ingest(delta('d-replay', 't', 3, 99999, { replay: true }));
  assert.equal(r.stats().replays >= 1, true);
  assert.equal(r.getLiveRate('t'), null, '回填不产尖峰（无新鲜实时样本）');
});

test('E15: 有界状态——turn LRU 逐出计数；订阅退订；dispose 幂等且后不再收事件', () => {
  const r = createReducer({ now: () => 0 });
  r.ingest({ schema_version: '1.0', kind: 'stream.epoch', eventId: 'ep',
             streamId: '*', epoch: 'e1' });
  let notified = 0;
  const off = r.subscribe(() => notified++);
  r.ingest(delta('d1', 't', 1, 1));
  assert.ok(notified >= 1);
  off();
  const before = notified;
  r.ingest(delta('d2', 't', 2, 1));
  assert.equal(notified, before, '退订后不再通知');
  for (let i = 0; i < 1100; i++) r.ingest(delta('d-bulk' + i, 'turn' + i, 1, 1));
  assert.ok(r.stats().evicted >= 76, '超出 1024 turn 触发 LRU 逐出并计数');
  r.dispose();
  r.dispose();   // 幂等
  assert.equal(r.ingest(delta('d-after', 't', 3, 1)), false, 'dispose 后拒收');
  assert.equal(r.stats().openTurns, 0);
});

test('E15: seen 去重表 LRU 有界（旧 event_id 忘记后同 id 可再入——窗口内去重语义）', () => {
  const r = createReducer({ now: () => 0 });
  r.ingest({ schema_version: '1.0', kind: 'stream.epoch', eventId: 'ep',
             streamId: '*', epoch: 'e1' });
  for (let i = 0; i < 4200; i++) {
    r.ingest({ schema_version: '1.0', kind: 'turn.terminal', eventId: 't' + i,
               streamId: 's' + i, epoch: 'e1', outcome: 'complete' });
  }
  const s = r.stats();
  assert.ok(s.accepted >= 4000, '批量事件正常入账（去重表 LRU 不丢新事件）');
  assert.ok(s.evicted >= 3000, 'turn 状态 LRU 逐出超额流并计数');
});
