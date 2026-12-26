'use strict';
/* RaxBox Performance 2.0 · 实时投影浏览器用例（冻结 §7「P2 的真实接线证据」：真实 store → wire → core）。
 * 隔离无头 Chromium + 真实 overlay.js（夹具注入序同线上：桥接口 → turn-stats.js → overlay.js）；
 * store 是夹具伪造的真实形态会话 store（tests/helpers/pill-theme-fixture.cjs 的 liveProbeBoot），
 * 经 08 分片 bridgeTick 的真实 bind 路径登记，acquire 后推真实帧序列（轮开始→字符增长→工具→
 * 子代理→审批→终态），从 projectionFor 返回的投影断言事件派生与分支状态；release 断言退订。
 * 隔离实例，绝不连用户正在运行的 ZCode 的 9229。无 Chromium 的机器显式跳过。
 * 订阅计数断言用「前后差值」：同一 store 上还有 legacy 速度桥的订阅，投影 wire 的裸订阅
 * 以 acquire/release 前后的计数差隔离（VM 用例已钉绝对零订阅）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./helpers/pill-theme-fixture.cjs');
const delay = fx.delay;

const SUB_ROW = `{ rowId: 7, turnId: 't1', productTurnId: 'pt1', kind: 'subagent', status: 'running', childSessionId: 'sess_sub_probe1' }`;
const push = (seq, rows) => b.evaluate(`(() => { const P = window.__liveProbe; P.perfStore.state = { snapshot: P.snap(${seq}, [${rows.join(', ')}]) }; ` +
  `for (const fn of [...P.perfSubs]) fn(); return true; })()`);

let b;   // 用例内启动，after 里由夹具收尾

test('实时投影真实接线：08 bind → acquire 挂载 → 帧序列派生 → release 退订', { skip: fx.skipReason, timeout: 180000 }, async t => {
  b = await fx.startBrowser(t);
  await fx.reset(b, { withKernel: true, ls: { 'zusage3.tipHoverMs': '0' } });
  // 真实形态的会话 store（桥接口按 topic+key 查找）+ 首帧（轮运行中、正文 4 字符）
  await b.evaluate(`(() => {
    const P = window.__liveProbe;
    const subs = new Set();
    const store = { off() {},
      getState() { return store.state; },
      subscribe(fn) { subs.add(fn); return () => subs.delete(fn); } };
    P.perfStore = store;
    P.perfSubs = subs;
    P.sessions.push({ key: '__base__ /fixture/ws', topic: 'conversation/sid_a', store });
    store.state = { snapshot: P.snap(1, [P.header('running'), P.text('abcd')]) };
    return true;
  })()`);
  // 生产接线证据：08 分片 bridgeTick 的真实 bind（幂等登记，无消费者零挂载）
  await b.waitFor(`window.ZUsagePerfProjectionWire && window.ZUsagePerfProjectionWire.stats().bound >= 1`,
    '08 分片 bridgeTick 没有把会话 store 登记进投影 wire', 240);
  const afterBind = await b.evaluate(`(() => ({ wire: window.ZUsagePerfProjectionWire.stats(), subs: window.__liveProbe.perfSubs.size }))()`);
  assert.equal(afterBind.wire.mounted, 0, '真实 bind 后无消费者仍零挂载');
  const subsBeforeAcquire = afterBind.subs;

  // 消费者 acquire：0→1 裸订阅挂载（多出恰好一条订阅）
  assert.equal(await b.evaluate(`!!window.ZUsagePerfProjectionWire.acquire(window.__liveProbe.perfStore)`), true);
  const afterAcquire = await b.evaluate(`(() => ({ wire: window.ZUsagePerfProjectionWire.stats(), subs: window.__liveProbe.perfSubs.size }))()`);
  assert.equal(afterAcquire.wire.mounted, 1);
  assert.equal(afterAcquire.wire.refs, 1);
  assert.equal(afterAcquire.subs, subsBeforeAcquire + 1, 'acquire 只新增投影 wire 自己那条裸订阅');

  // 真实帧序列：字符增长 + 工具 → 工具结束 + 子代理 → 子代理离开 + 审批挂起 → 审批解除 + 采样 → 终态
  const H = s => `P.header(${JSON.stringify(s)})`;
  const T = x => `P.text(${JSON.stringify(x)})`;
  const TOOL = (s, extra) => `P.tool(${JSON.stringify(s)}, ${extra || '{}'})`;
  await push(2, [H('running'), T('abcdefghij'), TOOL('running')]); await delay(120);
  await push(3, [H('running'), T('abcdefghijklmnop'), TOOL('completed'), SUB_ROW]); await delay(120);
  await push(4, [H('running'), T('abcdefghijklmnop'), TOOL('pendingApproval')]); await delay(120);
  await push(5, [H('running'), T('abcdefghijklmnopqrstuvwx'), TOOL('running')]); await delay(120);
  await push(6, [H('completedSuccess', { outputTokens: 1000, modelDurationMs: 4000 }), T('abcdefghijklmnopqrstuvwx')]);
  await delay(200);

  const out = await b.evaluate(`(() => {
    const W = window.ZUsagePerfProjectionWire;
    const proj = W.projectionFor(window.__liveProbe.perfStore);
    if (!proj) return null;
    const br = proj.branch('pt1');
    return { stats: proj.stats(), wire: W.stats(), subs: window.__liveProbe.perfSubs.size,
             branch: br, snapBranches: proj.snapshot().branches.length, raw: JSON.stringify(br) };
  })()`);
  assert.ok(out, 'acquire 后 projectionFor 返回投影');
  assert.equal(out.snapBranches, 1, '一个轮一个分支');
  const br = out.branch;
  assert.equal(br.epoch, 0, 'wire 的数字 epoch 从 0 起');
  assert.equal(br.terminal, 'complete', '轮头终态三态 → turn.finished complete');
  // chars 口径与 S05 wire 同源：tracker 的 totalCharacters 含工具行入参文本（P.tool 的入参 '{}' 2 字符）
  // → 增量 12（正文 6＋工具 2×出现）+2＋8＝22；绑定前的存量不算
  assert.equal(br.chars, 22, 'chars＝三次观测增量（12+2+8），绑定前存量不算');
  assert.equal(br.estimated, true, '估算投影标记');
  assert.equal(br.stats.samples, 3, '三次字符增长入采样路径');
  assert.equal(br.stats.replays, 0, '亲历轮无回填');
  assert.equal(br.gap, false, '同分支 total 单调无跳号');
  // 采样环：三次样本两两间隔 <500ms → 合并成末点（环 1 点、值为有限速率）
  assert.equal(br.ring.length, 1, '500ms 内样本替换末点不追加');
  assert.equal(typeof br.ring[0].value, 'number');
  assert.ok(isFinite(br.ring[0].value) && br.ring[0].value >= 0, '环值是有限估算速率');
  // 跨度：生成/工具/子代理/审批四类全部记账（工具行两段运行＝两条跨度：pendingApproval 与 running 同属
  // 运行态，不另起一段），终态后全部收口。窗口里只有这一轮、它排在最前——归组若把它拆成两组，
  // 工具从 pendingApproval 回到 running 那一帧会被多记一次结束与开始，这里就会数出 3 段。
  const acts = [...new Set(br.spans.map(s => s.activity))].sort();
  assert.deepEqual(acts, ['agent', 'approval', 'generation', 'tool'], '四类活动跨度都有');
  assert.equal(br.spans.length, 5, '生成 1＋工具 2＋子代理 1＋审批 1');
  assert.equal(br.spans.every(s => s.end != null), true, '终态收拢全部开着的跨度');
  for (const s of br.spans) assert.ok(s.end >= s.start, s.activity + ' 跨度不倒挂');
  // 计数器：wire 产出的信封全部合法、无越权、无终态后事件
  assert.deepEqual([out.stats.rejectedEnvelope, out.stats.unknownKind, out.stats.afterTerminal,
    out.stats.duplicates, out.stats.staleEpoch, out.stats.epochSwitches], [0, 0, 0, 0, 0, 1], '干净派生');
  assert.ok(out.stats.accepted >= 11, '轮头/采样×3/工具×2/子代理×2/审批×2/终态 至少 11 条');
  // 隐私：正文与工具名不进投影（childSessionId 是身份，允许）
  assert.equal(out.raw.includes('abcdefghij'), false, '正文不进投影');
  assert.equal(out.raw.includes('"Read"'), false, '工具名不进投影（只发类别）');
  assert.ok(br.spans.some(s => s.activity === 'tool'), '工具以类别跨度在场');

  // release：归 0 退订 + dispose；之后推帧不再有投影消费
  await b.evaluate(`window.ZUsagePerfProjectionWire.release(window.__liveProbe.perfStore)`);
  const afterRelease = await b.evaluate(`(() => ({ wire: window.ZUsagePerfProjectionWire.stats(), subs: window.__liveProbe.perfSubs.size }))()`);
  assert.equal(afterRelease.wire.mounted, 0, 'release 归 0：投影卸载');
  assert.equal(afterRelease.subs, subsBeforeAcquire, '投影那条订阅已退，legacy 桥不受影响');
  assert.equal(await b.evaluate(`window.ZUsagePerfProjectionWire.projectionFor(window.__liveProbe.perfStore)`), null);
  await push(7, [H('completedSuccess', { outputTokens: 1000 }), T('abcdefghijklmnopqrstuvwx')]);
  await delay(120);
  const final = await b.evaluate(`(() => ({ wire: window.ZUsagePerfProjectionWire.stats(), subs: window.__liveProbe.perfSubs.size }))()`);
  assert.equal(final.wire.mounted, 0, 'release 后推帧不再挂载');
  assert.equal(final.subs, subsBeforeAcquire, '订阅数不回流');
});
