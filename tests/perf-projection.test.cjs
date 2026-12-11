'use strict';
/* RaxBox Performance 2.0 · P2 实时投影切片测试（冻结 §7／§10 T11+T15 的 core 部分与 wire 生命周期）。
 * 分片直读进 VM（globalThis 天然是沙箱全局，另注 performance/定时器计数桩）：core 逐条钉
 * T11 语义（信封 fail-closed／去重／epoch 单调切换与迟到丢弃／seq 水位与 gap／replay 不进环／
 * 终态粘滞／估算定格／跨度记账／环合并与有界／分支与去重表上限／dispose），每条断言注明
 * 会击穿的变异（M1–M7，变异自检见交付报告）；wire 在 VM 里钉「无消费者零订阅、引用计数、
 * 50 次 acquire/release 与定时器归零、state null 自回收」——真实 store 的接线证据在
 * tests/perf-projection-browser.test.cjs（隔离 Chromium，绝不连 9229）。
 * VM 产物一律经 plain() 还原后再 deepEqual：跨 realm 的原型不同，结构相等会误报。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const coreSrc = fs.readFileSync(path.join(ROOT, 'src', 'overlay', '05-perf-projection-core.js'), 'utf8');
const wireSrc = fs.readFileSync(path.join(ROOT, 'src', 'overlay', '05-perf-projection-wire.js'), 'utf8');
const TURN_STATS = require('../turn-stats.js');
const plain = x => JSON.parse(JSON.stringify(x));

function makeCtx(withWire) {
  const timers = { created: 0 };
  const ctx = vm.createContext({
    performance: { now: () => 0 },
    setTimeout: () => { timers.created++; return 0; },
    clearTimeout: () => { },
    setInterval: () => { timers.created++; return 0; },
    clearInterval: () => { },
  });
  vm.runInContext(coreSrc, ctx, { filename: '05-perf-projection-core.js' });
  if (withWire) {
    vm.runInContext(wireSrc, ctx, { filename: '05-perf-projection-wire.js' });
    ctx.ZUsageTurnStats = TURN_STATS;   // wire 按页面形态读 globalThis.ZUsageTurnStats
  }
  return { ctx, P: ctx.ZUsagePerfProjection, Wire: ctx.ZUsagePerfProjectionWire, timers };
}

/* 信封工厂：全部字段合法的最小 turn.started；按需覆盖。 */
function env(extra) {
  return Object.assign({
    schema_version: 1, source_key: 'src', stream_id: 't1', epoch: 0, seq: 1,
    event_id: 'e1', kind: 'turn.started', ts_ms: 1000, observed_at_ms: 1000,
    accuracy: 'reported', replay: false,
    scope: { session_id: 'sess_a', turn_id: 't1', request_id: null },
    payload: {},
  }, extra);
}
function proj(clockStart) {
  let clock = clockStart || 1000;
  const { ctx, P } = makeCtx(false);
  return { p: P.createProjection({ now: () => clock }), tick: ms => { clock += ms; return clock; }, now: () => clock };
}

test('LIMITS 与 KINDS：17 种 kind、冻结上限原样暴露', () => {
  const { P } = makeCtx(false);
  assert.equal(P.KINDS.length, 17);
  for (const k of ['turn.started', 'turn.finished', 'request.started', 'request.first_chunk', 'request.first_token',
    'request.finished', 'request.failed', 'request.retry', 'stream.sample', 'tool.started', 'tool.finished',
    'agent.spawned', 'agent.finished', 'approval.waiting', 'approval.resolved', 'context.compacted', 'heartbeat']) {
    assert.ok(P.KINDS.includes(k), k);
  }
  assert.deepEqual(plain(P.LIMITS), { maxSeenEvents: 4096, ringMax: 240, ringWindowMs: 120000, ringMergeMs: 500, maxBranches: 32, maxOpenSpans: 64 });
});

test('信封校验 fail-closed：多一个键、缺键、类型错、越权 payload 键一律整条拒收（变异 M6：payload 白名单放开）', () => {
  const { p } = proj();
  const s0 = p.stats().rejectedEnvelope;
  // 顶层多一个键（additionalProperties:false）
  assert.equal(p.ingest(env({ extra: 1 })), false, '顶层多余键拒收');
  // 主版本
  assert.equal(p.ingest(env({ schema_version: 2 })), false);
  assert.equal(p.ingest(env({ schema_version: '0.9' })), false);
  assert.equal(p.ingest(env({ schema_version: '1.5' })), true, '主版本 1 的次版本兼容');
  // kind
  assert.equal(p.ingest(env({ kind: 'model.output.delta' })), false, '未知 kind 计 unknownKind 不计拒收');
  assert.equal(p.stats().unknownKind, 1);
  // 身份字符串
  assert.equal(p.ingest(env({ source_key: '' })), false);
  assert.equal(p.ingest(env({ stream_id: null })), false);
  assert.equal(p.ingest(env({ event_id: 7 })), false);
  // 数值域
  for (const bad of [{ epoch: null }, { epoch: -1 }, { epoch: 1.5 }, { epoch: '0' },
    { seq: -1 }, { ts_ms: -1 }, { ts_ms: 10.5 }, { observed_at_ms: undefined }]) {
    assert.equal(p.ingest(env(bad)), false, JSON.stringify(bad));
  }
  // quality 枚举与布尔
  assert.equal(p.ingest(env({ accuracy: 'guessed' })), false);
  assert.equal(p.ingest(env({ replay: 1 })), false);
  // scope 键集精确匹配
  assert.equal(p.ingest(env({ scope: { session_id: 's', turn_id: 't' } })), false, 'scope 缺 request_id 拒收');
  assert.equal(p.ingest(env({ scope: { session_id: 's', turn_id: 't', request_id: null, extra: 1 } })), false, 'scope 多键拒收');
  // payload 越权键（M6 直击：白名单放开后此断言变红）
  assert.equal(p.ingest(env({ kind: 'stream.sample', payload: { charsDelta: 5, activity: 'generation', text: '泄露正文' } })), false,
    'M6：payload 出现白名单外键（正文）必须拒收');
  assert.equal(p.ingest(env({ kind: 'turn.started', payload: { outcome: 'complete' } })), false, 'M6：turn.started 不认 outcome');
  // payload 值域
  assert.equal(p.ingest(env({ kind: 'turn.finished', payload: {} })), false, 'turn.finished 缺 outcome 拒收');
  assert.equal(p.ingest(env({ kind: 'turn.finished', payload: { outcome: 'weird' } })), false);
  assert.equal(p.ingest(env({ kind: 'stream.sample', payload: { charsDelta: '5' } })), false);
  assert.equal(p.ingest(env({ kind: 'stream.sample', payload: { activity: 'sleep' } })), false);
  assert.equal(p.ingest(env({ kind: 'tool.started', payload: { toolClass: 'nuclear' } })), false);
  assert.equal(p.ingest(env({ kind: 'agent.spawned', payload: { childSessionId: '' } })), false);
  // 合法信封仍收（换 id 与更大的 seq：上面 '1.5' 已占 e1 与水位）
  assert.equal(p.ingest(env({ kind: 'stream.sample', event_id: 'ok1', seq: 2, payload: { charsDelta: 5, activity: 'thinking' } })), true);
  assert.equal(p.stats().rejectedEnvelope - s0, 26);
  assert.equal(p.stats().accepted, 2, '1.5 主版本 + 合法 sample');
});

test('去重：同 event_id 只生效一次（变异 M1：删去重表）', () => {
  const { p } = proj();
  assert.equal(p.ingest(env({ event_id: 'e1', seq: 1 })), true);
  assert.equal(p.ingest(env({ event_id: 'e1', seq: 1 })), false, 'M1：同 id 重放必须被拒');
  assert.equal(p.ingest(env({ event_id: 'e2', seq: 1 })), false, '换 id 但 seq ≤ 水位同样计重复');
  // 同 id 换更大的 seq：水位拦不住它，只有去重表能拒（删表后 ingest 返回 true，本用例红）
  assert.equal(p.ingest(env({ event_id: 'e1', seq: 5 })), false, 'M1：去重必须先于 seq 水位拦住同 id 重发');
  assert.equal(p.stats().duplicates, 3);
  assert.equal(p.ingest(env({ event_id: 'e3', seq: 6 })), true);
  assert.equal(p.stats().accepted, 2);
});

test('epoch：单调切换清全部状态，旧代迟到按 staleEpoch 丢弃，同值幂等（变异 M2：切换不清状态）', () => {
  const { p } = proj();
  // 首个 epoch 激活计一次 switch
  assert.equal(p.ingest(env({ epoch: 0, seq: 1 })), true);
  assert.equal(p.stats().epochSwitches, 1);
  assert.equal(p.ingest(env({ epoch: 0, seq: 2, event_id: 'e2' })), true);
  assert.equal(p.stats().epochSwitches, 1, '同 epoch 幂等');
  assert.equal(p.ingest(env({ epoch: 0, seq: 2, event_id: 'e2' })), false, '同 epoch 内去重仍生效');
  assert.equal(p.stats().duplicates, 1);
  // 更大 epoch＝整代切换：分支与去重表全清（M2：不清状态则 e2 的同 id 会被旧表拒、分支会残留）
  assert.equal(p.ingest(env({ epoch: 1, seq: 1, event_id: 'e1', stream_id: 't9' })), true);
  assert.equal(p.stats().epochSwitches, 2, 'M2：切换必须 epochSwitches+1 且清态');
  assert.equal(p.branch('t1'), null, 'M2：旧代分支必须被清掉');
  assert.equal(p.branch('t9').epoch, 1, '新代事件照常建分支（同 id 跨代不被旧去重表遮蔽）');
  // 更小 epoch＝已离开代际的迟到事件
  assert.equal(p.ingest(env({ epoch: 0, seq: 9, event_id: 'late', stream_id: 't9' })), false, '旧代迟到必须按 staleEpoch 丢弃');
  assert.equal(p.stats().staleEpoch, 1);
  assert.equal(p.stats().duplicates, 1, '迟到事件不去污染新代去重表');
});

test('seq 水位与 gap：≤水位丢弃，跳号标记 gap 照常接受（变异 M3：gap 不标记）', () => {
  const { p } = proj();
  assert.equal(p.ingest(env({ seq: 5, event_id: 'a' })), true, '首事件不标 gap（水位 -1）');
  assert.equal(p.branch('t1').gap, false);
  assert.equal(p.ingest(env({ seq: 6, event_id: 'b' })), true);
  assert.equal(p.ingest(env({ seq: 9, event_id: 'c' })), true, '跳号要接受并标 gap');
  const b = p.branch('t1');
  assert.equal(b.gap, true, 'M3：删 gap 标记后此断言红');
  assert.equal(b.lastSeq, 9);
  assert.equal(b.streamId, 't1', '分支带 streamId（冻结 §11 A03-3：消费方映射回轮用；snapshot 同）');
  assert.equal(p.snapshot().branches[0].streamId, 't1');
  assert.equal(p.stats().gaps, 1);
  assert.equal(p.ingest(env({ seq: 9, event_id: 'd' })), false, '同 seq 换 id 仍按水位拒');
  assert.equal(p.ingest(env({ seq: 3, event_id: 'e' })), false, '回退 seq 拒');
  assert.equal(p.stats().duplicates, 2);
});

test('采样环节流追加（R1 主要 1，变异：锚点随替换前移→环退化成 1 点）：逐帧高频流下环按 ≥500ms 一点增长', () => {
  const { p } = proj();
  // 60 个样本、步进 60ms（真实 wire 的逐帧形状）：锚点若随替换前移，环恒 1 点；节流追加 → 每 500ms 一点
  for (let i = 0; i < 60; i++) assert.equal(p.ingest(env({ kind: 'stream.sample', seq: i + 1, event_id: 'f' + i, ts_ms: i * 60, payload: { activity: 'generation', charsDelta: 6 } })), true);
  const ring = p.branch('t1').ring;
  assert.ok(ring.length >= 2, `高频流下环必须还有历史（实际 ${ring.length} 点）`);
  assert.equal(ring.length, 7, '样本 60…3540 每 500ms 一个追加锚点：60/560/1060/1560/2060/2560/3060（下一个 3560 越过末样本）');
  for (let i = 1; i < ring.length; i++) assert.ok(ring[i].at - ring[i - 1].at >= 500, '相邻两点的间隔 ≥500ms（窗口关闭才追加）');
  // 600 个样本、步进 100ms（60 秒跨度）→ 约 120 点，不再是 1 点
  for (let i = 0; i < 600; i++) p.ingest(env({ kind: 'stream.sample', seq: 100 + i, event_id: 'g' + i, ts_ms: 4000 + i * 100, payload: { activity: 'generation', charsDelta: 10 } }));
  const ring2 = p.branch('t1').ring;
  assert.ok(ring2.length >= 100, `持续高频流下环保留历史（实际 ${ring2.length} 点）`);
  assert.ok(ring2.length <= 240, '且不超环上限');
});

test('replay：计数不进环、不延 lastAt（变异 M4：replay 进环）', () => {
  const { p } = proj();
  p.ingest(env({ kind: 'turn.started', event_id: 's', seq: 1, ts_ms: 1000 }));
  // 先落一个非 replay 样本（首样本只作锚点不进环），再回填
  p.ingest(env({ kind: 'stream.sample', event_id: 'r0', seq: 2, ts_ms: 1200, payload: { charsDelta: 10, activity: 'generation' } }));
  assert.equal(p.ingest(env({ kind: 'stream.sample', event_id: 'r1', seq: 3, ts_ms: 1300, replay: true,
    payload: { charsDelta: 50, activity: 'generation' } })), true);
  const b = p.branch('t1');
  assert.equal(p.stats().replays, 1);
  assert.equal(b.stats.replays, 1, '分支级 replay 计数');
  assert.equal(b.chars, 60, '回填字符计入累计（真实内容量）');
  assert.equal(b.ring.length, 0, 'M4：replay 不进采样环（进环后此断言红）');
  assert.equal(b.lastAt, 1200, 'M4：replay 不更新 lastAt（r0 的 1200 不被覆盖）');
  assert.equal(b.spans.length, 1, 'M4：replay 不另开活动跨度');
  assert.equal(b.stats.samples, 1, 'replay 不计样本数');
  // 非 replay 样本照常进环（锚点是 r0 的 1200，replay 不参与 Δt）
  p.ingest(env({ kind: 'stream.sample', event_id: 'r2', seq: 4, ts_ms: 2200, payload: { charsDelta: 30, activity: 'generation' } }));
  assert.equal(p.branch('t1').ring.length, 1);
  assert.equal(p.branch('t1').ring[0].value, 30, '环值＝charsDelta÷Δt（1s → 30c/s）');
});

test('终态粘滞与估算定格：终态后运行事件丢弃、迟到终态不改写、chars 定格（变异 M5：终态后不丢弃）', () => {
  const { p } = proj();
  p.ingest(env({ kind: 'turn.started', event_id: 's', seq: 1, ts_ms: 1000 }));
  p.ingest(env({ kind: 'stream.sample', event_id: 'r1', seq: 2, ts_ms: 1500, payload: { charsDelta: 40, activity: 'generation' } }));
  p.ingest(env({ kind: 'stream.sample', event_id: 'r1b', seq: 3, ts_ms: 1800, payload: { charsDelta: 30, activity: 'generation' } }));
  assert.equal(p.ingest(env({ kind: 'turn.finished', event_id: 'f1', seq: 4, ts_ms: 2000,
    payload: { outcome: 'complete' } })), true);
  let b = p.branch('t1');
  assert.equal(b.terminal, 'complete');
  assert.equal(b.chars, 70, '终态定格累计字符');
  assert.equal(p.ingest(env({ kind: 'stream.sample', event_id: 'r2', seq: 5, ts_ms: 2500,
    payload: { charsDelta: 10, activity: 'generation' } })), false, 'M5：终态后运行事件必须丢弃');
  assert.equal(p.stats().afterTerminal, 1, 'M5：删丢弃分支后计数器不动、断言红');
  assert.equal(p.ingest(env({ kind: 'tool.started', event_id: 'w1', seq: 6, ts_ms: 2600, payload: { toolClass: 'file' } })), false);
  assert.equal(p.ingest(env({ kind: 'turn.finished', event_id: 'f2', seq: 7, ts_ms: 3000,
    payload: { outcome: 'fail' } })), true, '迟到终态是幂等事实，接受但不改写');
  b = p.branch('t1');
  assert.equal(b.terminal, 'complete', '迟到终态不改写首个终态');
  assert.equal(b.chars, 70, '迟到终态后 chars 仍定格');
  assert.equal(b.ring.length, 1, '终态后环不再进点（终态前恰好进了一个点）');
  assert.equal(b.estimated, true, '分支级估算标记恒 true（估算投影；速率只在终态前有新点）');
});

test('活动跨度：同类只开一条，end=min(lastAt+1000, 关闭时刻)，仍开着的 end=null（变异：同类开两条/删保持窗）', () => {
  const { p } = proj();
  // 生成跨度：样本开，终态收（end = min(最后样本+1000, 终态时刻)）
  p.ingest(env({ kind: 'stream.sample', event_id: 'g1', seq: 1, ts_ms: 1000, payload: { charsDelta: 5, activity: 'generation' } }));
  p.ingest(env({ kind: 'stream.sample', event_id: 'g2', seq: 2, ts_ms: 2000, payload: { charsDelta: 5, activity: 'generation' } }));
  // 工具跨度：started 开（同类第二条只延 last），finished 收（end＝finished 时刻）
  p.ingest(env({ kind: 'tool.started', event_id: 'w1', seq: 3, ts_ms: 2500, payload: { toolClass: 'file' } }));
  p.ingest(env({ kind: 'tool.started', event_id: 'w2', seq: 4, ts_ms: 3000, payload: { toolClass: 'file' } }));
  // 审批跨度：读取时仍开着 → end=null
  p.ingest(env({ kind: 'approval.waiting', event_id: 'p1', seq: 5, ts_ms: 3100 }));
  let b = p.branch('t1');
  assert.deepEqual(plain(b.spans.map(s => [s.activity, s.start, s.end])), [
    ['generation', 1000, null], ['tool', 2500, null], ['approval', 3100, null]], '读取时开着的跨度 end=null');
  assert.equal(b.spans.length, 3, '同类 tool 两条 started 只开一条跨度');
  p.ingest(env({ kind: 'approval.resolved', event_id: 'p2', seq: 6, ts_ms: 3600 }));
  p.ingest(env({ kind: 'tool.finished', event_id: 'w3', seq: 7, ts_ms: 8000, payload: { toolClass: 'file' } }));
  p.ingest(env({ kind: 'turn.finished', event_id: 'f1', seq: 8, ts_ms: 9000, payload: { outcome: 'complete' } }));
  b = p.branch('t1');
  assert.deepEqual(plain(b.spans.map(s => [s.activity, s.start, s.end])), [
    ['generation', 1000, 3000],   // min(2000+1000, 9000)
    ['tool', 2500, 8000],         // 关闭事件把 lastAt 延到自身 → end＝关闭时刻
    ['approval', 3100, 3600],
  ], '变异：end 公式或「同类只开一条」破坏即红');
  assert.equal(p.stats().accepted, 8);
});

test('采样环：500ms 内替换末点不追加；120s 窗与 240 点双上限（变异 M7：合并改追加/删上限）', () => {
  const { p } = proj();
  p.ingest(env({ kind: 'stream.sample', event_id: 's0', seq: 1, ts_ms: 1000, payload: { charsDelta: 10, activity: 'generation' } }));
  assert.equal(p.branch('t1').ring.length, 0, '首样本无前值不进环');
  p.ingest(env({ kind: 'stream.sample', event_id: 's1', seq: 2, ts_ms: 1600, payload: { charsDelta: 30, activity: 'generation' } }));
  let b = p.branch('t1');
  assert.equal(b.ring.length, 1);
  assert.equal(b.ring[0].value, 50, '环值＝30÷0.6s');
  // 300ms 后的样本替换末点（M7：改成追加则 ring.length 变 2，断言红）
  p.ingest(env({ kind: 'stream.sample', event_id: 's2', seq: 3, ts_ms: 1900, payload: { charsDelta: 15, activity: 'generation' } }));
  b = p.branch('t1');
  assert.equal(b.ring.length, 1, 'M7：500ms 内必须替换末点而不是追加');
  assert.equal(b.ring[0].at, 1600, '节流追加（R1 主要 1）：窗内替换只刷值，锚点（末点首次落环时刻）不动——锚点前移会让窗口永远关不上');
  assert.equal(b.ring[0].value, 50, '替换点的环值刷新为最新速率：15÷0.3s');
  // 240 点上限 + 120s 窗口：每 500ms 一个点推 300 个
  for (let i = 0; i < 300; i++) {
    p.ingest(env({ kind: 'stream.sample', event_id: 'm' + i, seq: 4 + i, ts_ms: 2000 + i * 500,
      payload: { charsDelta: 10, activity: 'generation' } }));
  }
  b = p.branch('t1');
  assert.equal(b.ring.length, 240, 'M7：环点数必须封顶 240');
  assert.equal(b.ring[0].at, 2000 + 60 * 500, '窗口外的最早点已按 120s 裁掉');
  assert.ok(b.ring[b.ring.length - 1].at - b.ring[0].at <= 120000, '环内跨度 ≤120s');
});

test('分支与去重表上限：32 分支 LRU 逐出计 evicted；4096 去重表淘汰旧 id（变异：删 LRU）', () => {
  const { p } = proj();
  for (let i = 0; i < 32; i++) {
    assert.equal(p.ingest(env({ stream_id: 'b' + i, event_id: 'e' + i, seq: 1, ts_ms: 1000 + i })), true);
  }
  assert.equal(p.stats().evicted, 0);
  assert.equal(p.ingest(env({ stream_id: 'b32', event_id: 'e32', seq: 1, ts_ms: 2000 })), true);
  assert.equal(p.stats().evicted, 1, '第 33 个分支必须逐出最旧（b0）并计 evicted');
  assert.equal(p.branch('b0'), null);
  assert.equal(p.branch('b1').lastAt, 1001, '未逐出的分支原样保留');
  const snap = p.snapshot();
  assert.equal(snap.branches.length, 32, 'snapshot 分支有界');
  assert.equal(snap.branches[0].lastAt, 2000, '按 lastAt 降序');
  // 去重表 LRU：灌满 4096 个不同 id（32 分支轮转、seq 按轮次严格递增），最早的 id 被淘汰后可重新生效
  for (let i = 0; i < 4096; i++) {
    p.ingest(env({ stream_id: 'z' + (i % 32), event_id: 'z' + i, seq: 2 + Math.floor(i / 32), ts_ms: 5000 + i }));
  }
  assert.equal(p.stats().duplicates, 0);
  assert.equal(p.ingest(env({ stream_id: 'zz', event_id: 'e0', seq: 9999, ts_ms: 99999 })), true,
    '去重表 ≤4096：最早的 e0 已被 LRU 淘汰，重发不再计重复');
  assert.equal(p.stats().duplicates, 0);
  assert.equal(p.ingest(env({ stream_id: 'zz', event_id: 'z4095', seq: 9999, ts_ms: 99999 })), false,
    '最新的 id 仍在表内');
});

test('dispose 与 subscribe：dispose 后 ingest 恒 false、状态清空；订阅随接受触发、退订后停', () => {
  const { p } = proj();
  let calls = 0;
  const off = p.subscribe(() => calls++);
  p.ingest(env({ event_id: 'a', seq: 1 }));
  assert.equal(calls, 1, '接受即通知订阅者');
  p.ingest(env({ event_id: 'a', seq: 1 }));
  assert.equal(calls, 1, '拒收不通知');
  off();
  p.ingest(env({ event_id: 'b', seq: 2 }));
  assert.equal(calls, 1, '退订后不再通知');
  p.dispose();
  assert.equal(p.ingest(env({ event_id: 'c', seq: 3 })), false, 'dispose 后 ingest 恒 false');
  assert.equal(p.branch('t1'), null);
  assert.equal(p.snapshot().epoch, 0, 'dispose 清分支但 epoch 值保留（无事件源后不再前进）');
  assert.equal(p.snapshot().branches.length, 0);
  assert.equal(p.stats().openBranches, 0);
});

/* ---------- wire（VM 级：生命周期；真实派生链在浏览器用例） ---------- */

function frame(seq, rows, logEpoch = 'e1') {
  return { seq, sessionId: 'sess_a', logEpoch, rows: { window: rows } };
}
function header(state = 'running') {
  return { rowId: 1, turnId: 't', productTurnId: 'pt', kind: 'turnHeader', state };
}
function text(value, rowId = 2) {
  return { rowId, turnId: 't', productTurnId: 'pt', kind: 'assistantText', text: value };
}
function makeStore(frames) {
  const subs = new Set();
  let i = 0;
  const store = {
    subs,
    state: { snapshot: frames[0] },
    getState() { return store.state; },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    set(s) { store.state = s; },
    notify() { for (const fn of [...subs]) fn(); },
    push() { if (i < frames.length - 1) i++; store.state = { snapshot: frames[i] }; for (const fn of subs) fn(); },
  };
  return store;
}

test('无消费者零订阅：bind 只登记——零订阅、零定时器、派生不存在（变异：bind 即订阅）', () => {
  const { Wire, timers } = makeCtx(true);
  const store = makeStore([frame(1, [header(), text('abcd')])]);
  assert.equal(Wire.bind(store), true);
  assert.deepEqual(plain(Wire.stats()), { bound: 1, mounted: 0, refs: 0 }, 'bind 后 stats：登记 1、挂载 0');
  assert.equal(store.subs.size, 0, 'bind 不得产生订阅');
  assert.equal(Wire.projectionFor(store), null, 'bind ≠ 挂载：projectionFor 恒 null');
  assert.equal(timers.created, 0, '零定时器');
  store.push();   // 帧 2：无消费者，派生路径不存在
  assert.deepEqual(plain(Wire.stats()), { bound: 1, mounted: 0, refs: 0 }, '推送后仍零挂载（derive 不存在）');
  assert.equal(Wire.bind(store), true, '幂等：重复 bind 只登记一次');
  assert.equal(Wire.stats().bound, 1);
  Wire.detachAll();
  assert.deepEqual(plain(Wire.stats()), { bound: 0, mounted: 0, refs: 0 });
});

/* WDA-192：实例桥每次重绑拿到的都是新的租约句柄（turn-stats.js zuWrapStore 每次调用返回一个新包装），
 * bind 的按对象登记在「同一会话、新句柄」面前每次都多一条，bound 计数只增不减（冷启动后宿主的活动任务
 * 来回变，95 秒内重绑 25 次）。桥解除旧句柄时经 unbind 撤回登记。 */
test('unbind：实例桥解除租约句柄时撤回登记，bound 计数随之回落；重复或未登记返回 false，消费者仍持有的挂载不受影响', () => {
  const { Wire } = makeCtx(true);
  const a = makeStore([frame(1, [header(), text('abcd')])]);
  const b = makeStore([frame(1, [header(), text('abcd')])]);
  assert.equal(Wire.bind(a), true);
  assert.equal(Wire.bind(b), true);
  assert.deepEqual(plain(Wire.stats()), { bound: 2, mounted: 0, refs: 0 });
  assert.equal(Wire.unbind(a), true, '确有撤回');
  assert.deepEqual(plain(Wire.stats()), { bound: 1, mounted: 0, refs: 0 }, '重绑换新句柄：旧句柄的登记不残留');
  assert.equal(Wire.unbind(a), false, '重复撤回：没有可撤的');
  assert.equal(Wire.stats().bound, 1, '计数不因重复撤回变负');
  assert.equal(Wire.unbind({}), false, '从未登记的句柄');
  assert.equal(Wire.bind(a), true, '撤回后同一句柄可以重新登记');
  assert.equal(Wire.stats().bound, 2);
  const projection = Wire.acquire(a);   // 消费者仍持有这个句柄
  assert.ok(projection);
  assert.equal(Wire.unbind(a), true, '撤回登记');
  assert.deepEqual(plain(Wire.stats()), { bound: 1, mounted: 1, refs: 1 }, '消费者的引用计数与挂载不动');
  assert.equal(Wire.projectionFor(a), projection, '挂载不受影响');
  assert.equal(a.subs.size, 1, '订阅保留到消费者 release');
  Wire.release(a);
  assert.deepEqual(plain(Wire.stats()), { bound: 1, mounted: 0, refs: 0 });
  assert.equal(Wire.unbind(null), false, 'null 不是登记过的句柄');
  Wire.detachAll();
});

test('acquire/release 引用计数：0→1 裸订阅挂载、归 0 退订并 dispose；未 bind 的 store 先补登记', () => {
  const { Wire } = makeCtx(true);
  const store = makeStore([frame(1, [header(), text('abcd')]), frame(2, [header(), text('abcdef')])]);
  const projection = Wire.acquire(store);   // 从未 bind：先补登记再挂载
  assert.ok(projection, 'acquire 返回投影');
  assert.equal(Wire.stats().bound, 1, '未 bind 过的 store 由 acquire 补登记');
  assert.equal(store.subs.size, 1, '裸订阅恰好一条');
  assert.equal(Wire.projectionFor(store), projection);
  assert.ok(Wire.acquire(store), '第二个消费者');
  assert.equal(store.subs.size, 1, '引用计数不叠加订阅');
  assert.equal(Wire.stats().refs, 2);
  store.push();
  assert.equal(Wire.projectionFor(store), projection, '同 store 同一投影');
  Wire.release(store);
  assert.equal(Wire.stats().refs, 1);
  assert.equal(store.subs.size, 1, '还有消费者：订阅保留');
  Wire.release(store);
  assert.deepEqual(plain(Wire.stats()), { bound: 1, mounted: 0, refs: 0 }, 'release 归 0：订阅与投影释放，登记保留');
  assert.equal(store.subs.size, 0, '订阅退干净');
  assert.equal(Wire.projectionFor(store), null);
  assert.equal(projection.ingest(env({})), false, '释放即 dispose：投影不再接受事件');
  Wire.release(store);
  assert.equal(store.subs.size, 0, '多余 release 幂等');
});

test('50 次 acquire/release 循环：订阅与定时器归零（T15）', () => {
  const { Wire, timers } = makeCtx(true);
  const store = makeStore([frame(1, [header(), text('abcd')])]);
  for (let i = 0; i < 50; i++) {
    assert.ok(Wire.acquire(store));
    assert.equal(Wire.stats().refs, 1);
    Wire.release(store);
  }
  assert.deepEqual(plain(Wire.stats()), { bound: 1, mounted: 0, refs: 0 });
  assert.equal(store.subs.size, 0, '50 轮后订阅归零');
  assert.equal(Wire.projectionFor(store), null);
  assert.equal(timers.created, 0, '整条链零定时器（不经 subscribeStore 的合并批）');
  Wire.detachAll();
  assert.deepEqual(plain(Wire.stats()), { bound: 0, mounted: 0, refs: 0 });
});

test('state null（wrap 层 inactive）自回收：订阅与投影一并释放（bind 登记保留供重绑）', () => {
  const { Wire } = makeCtx(true);
  const store = makeStore([frame(1, [header(), text('abcd')])]);
  assert.ok(Wire.acquire(store));
  assert.equal(store.subs.size, 1);
  store.set(null);   // wrap 层 inactive 信号
  store.notify();
  assert.deepEqual(plain(Wire.stats()), { bound: 1, mounted: 0, refs: 0 }, '自回收后 refs 不悬空、登记保留');
  assert.equal(store.subs.size, 0);
  assert.equal(Wire.projectionFor(store), null);
});

test('detachAll：全部退订并 dispose、登记全清，后续通知不再派生', () => {
  const { Wire } = makeCtx(true);
  const a = makeStore([frame(1, [header(), text('a')])]);
  const b = makeStore([frame(1, [header(), text('b')])]);
  const pa = Wire.acquire(a);
  const pb = Wire.acquire(b);
  assert.ok(pa && pb);
  const acceptedA = pa.stats().accepted;
  assert.ok(acceptedA >= 1, 'acquire 首派生真实发生（防夹具空转假绿）');
  Wire.detachAll();
  assert.deepEqual(plain(Wire.stats()), { bound: 0, mounted: 0, refs: 0 });
  a.push();
  b.push();
  assert.equal(pa.stats().accepted, acceptedA, 'detach 后订阅已释放（旧投影不再被喂）');
  assert.equal(a.subs.size + b.subs.size, 0);
});

test('wire 派生冒烟（合成 store）：轮事件与字符采样到 core，logEpoch 换代走数字 epoch 自切换', () => {
  const { Wire } = makeCtx(true);
  const store = makeStore([
    frame(1, [header(), text('abcd')]),
    frame(2, [header(), text('abcdef')]),                                  // 字符增长 → sample
    frame(3, [header('completedSuccess', { outputTokens: 10 }), text('abcdef')]),   // 终态
  ]);
  const projection = Wire.acquire(store);
  store.push();   // 帧 2（首帧已在 acquire 首派生：只记基线 + turn.started）
  let b = projection.branch('pt');
  assert.ok(b, 'wire 以 productTurnId 为 stream_id');
  assert.equal(b.terminal, null);
  assert.equal(b.chars, 2, '字符增量入账（帧 2 增 2 字符）');
  assert.equal(b.spans.some(s => s.activity === 'generation'), true, '字符采样开生成跨度');
  assert.ok(b.stats.samples >= 1, 'sample 计数入账');
  store.push();   // 帧 3：终态
  b = projection.branch('pt');
  assert.equal(b.terminal, 'complete', '轮头终态三态 → turn.finished complete');
  const st = plain(projection.stats());
  assert.equal(st.rejectedEnvelope, 0, 'wire 产出的信封全部合法');
  assert.equal(st.unknownKind, 0);
  assert.equal(st.afterTerminal, 0);
  // logEpoch 换代：不发事件，但投影按信封数字 epoch 自切换
  store.state = { snapshot: frame(4, [header(), text('abcdef')], 'e2') };
  store.notify();
  b = projection.branch('pt');
  assert.equal(b.epoch, 1, 'wire 的数字 epoch 随 logEpoch 单调递增');
  assert.equal(b.chars, 0, '换代清分支（新代首帧只记基线）');
  assert.equal(b.terminal, null);
  Wire.detachAll();
});
