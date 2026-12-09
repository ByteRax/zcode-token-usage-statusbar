'use strict';
/* R2 审查补充场景（只在 /tmp 副本跑）：真实链上 wire 对「思考活动」与「上下文压缩」的派生。
 * 复用 pill-theme-fixture 的浏览器夹具：真实 overlay.js + 真实 store 形状 + 08 分片 bridgeTick
 * 的真实 bind；推真实帧序列（reasoning 行流式 → 压缩 marker → 终态），断言 core 的
 * thinking 跨度与 context.compacted 接受计数。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/pill-theme-fixture.cjs');
const delay = fx.delay;

const push = (seq, rows) => b.evaluate(`(() => { const P = window.__liveProbe; P.perfStore.state = { snapshot: P.snap(${seq}, [${rows.join(', ')}]) }; ` +
  `for (const fn of [...P.perfSubs]) fn(); return true; })()`);

let b;

test('R2 补充场景：思考活动跨度 + context.compacted（真实 store → wire → core）', { skip: fx.skipReason, timeout: 180000 }, async t => {
  b = await fx.startBrowser(t);
  await fx.reset(b, { withKernel: true, ls: { 'zusage3.tipHoverMs': '0' } });
  await b.evaluate(`(() => {
    const P = window.__liveProbe;
    const subs = new Set();
    const store = { off() {},
      getState() { return store.state; },
      subscribe(fn) { subs.add(fn); return () => subs.delete(fn); } };
    P.perfStore = store;
    P.perfSubs = subs;
    P.sessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
    const HDR0 = Object.assign(P.header('running'), { rowId: 1, turnId: 't9', productTurnId: 'pt9' });
    store.state = { snapshot: P.snap(0, [HDR0, { rowId: 3, turnId: 't9', productTurnId: 'pt9', kind: 'reasoning', text: 'ab' }]) };
    return true;
  })()`);
  await b.waitFor(`window.ZUsagePerfProjectionWire && window.ZUsagePerfProjectionWire.stats().bound >= 1`,
    'bind 未登记', 240);
  assert.equal(await b.evaluate(`!!window.ZUsagePerfProjectionWire.acquire(window.__liveProbe.perfStore)`), true);
  // 帧序列：轮开始（基线帧，无采样）→ 思考字符增长 → 压缩 marker（无字符变化）→ 终态
  const HDR = s => `Object.assign(P.header(${JSON.stringify(s)}), { rowId: 1, turnId: 't9', productTurnId: 'pt9' })`;
  const REAS = v => `({ rowId: 3, turnId: 't9', productTurnId: 'pt9', kind: 'reasoning', text: ${JSON.stringify(v)} })`;
  const MARK = `({ rowId: 4, turnId: 't9', productTurnId: 'pt9', kind: 'timelineMarker', marker: { type: 'compact' } })`;
  await push(1, [HDR('running'), REAS('abc')]); await delay(120);      // 基线：只有 turn.started
  await push(2, [HDR('running'), REAS('abcdefgh')]); await delay(120); // 思考增长：thinking 采样
  await push(3, [HDR('running'), REAS('abcdefgh'), MARK]); await delay(120); // 压缩：context.compacted
  await push(4, [HDR('completedSuccess', { outputTokens: 10, modelDurationMs: 900 }), REAS('abcdefgh')]);
  await delay(200);
  const out = await b.evaluate(`(() => {
    const proj = window.ZUsagePerfProjectionWire.projectionFor(window.__liveProbe.perfStore);
    if (!proj) return null;
    const br = proj.branch('pt9');
    return { stats: proj.stats(), branch: br ? JSON.parse(JSON.stringify(br)) : null };
  })()`);
  assert.ok(out, 'projectionFor 返回投影');
  const br = out.branch;
  assert.equal(br.terminal, 'complete', '终态');
  assert.equal(br.chars, 6, '思考增量（挂载首帧基线 2 → 8，增 6）');
  const acts = [...new Set(br.spans.map(s => s.activity))];
  assert.deepEqual(acts, ['thinking'], '推理行流式 → thinking 活动跨度（无 generation）');
  assert.equal(br.spans.length, 1, '同类只开一条');
  assert.ok(br.spans[0].end != null, '终态收口');
  // 接受计数：挂载帧 turn.started + 两次思考采样 + context.compacted + turn.finished = 5；全部合法
  assert.deepEqual([out.stats.accepted, out.stats.rejectedEnvelope, out.stats.unknownKind, out.stats.epochSwitches],
    [5, 0, 0, 1], '压缩标记作为 context.compacted 被接受（5 条全部合法）');
  await b.evaluate(`window.ZUsagePerfProjectionWire.release(window.__liveProbe.perfStore)`);
  const after = await b.evaluate(`window.ZUsagePerfProjectionWire.stats().mounted`);
  assert.equal(after, 0, 'release 卸载');
});
