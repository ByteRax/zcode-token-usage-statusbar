'use strict';
/* Pet 3.0 主 Agent 集成接缝回归（smart-pet-quota-notify.md（git 历史） §2/§3；roles/E-integration.md §1/§5）：
 * - 08 updateLive：额度帧按本实例闭包的主显源交给 zuPetQuota.onFrame；pendingApproval 出现/解除沿经
 *   zuPetNotify.report 上报一次（sid:turnId 身份有界去重）；门面缺席/抛错不影响 updateLive。
 * - 单一挂点：00 帧分发处不得再挂 onFrame（同帧双发会让情绪事件重复）。
 * - 12 spawnInstance：zuPetQuota.start() 随 zuPetLibBoot 幂等启动——未 start 时 onFrame 自吞，少了这一行
 *   额度情绪整条链路静默失效（集成期实证）。切片环境按 updateLive 既有夹具给等价桩。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { getNamedSlice, readOverlayPart } = require('./helpers/overlay-extract.cjs');

const clone = (v) => JSON.parse(JSON.stringify(v));

function makeLive(rawPhaseOf) {
  const calls = { quota: [], report: [] };
  const quotaAll = { active: 'src-a', sources: { 'src-a': { percent: 40 } } };
  const sandbox = {
    L: (zh) => zh,
    Date: { now: () => 1000 },
    state: { rateLine: true, theme: 'compact', data: {} },
    lastView: null,
    bridge: { turnId: 'turn_x', timer: null,
      handle: { dead: false, sid: 'sid_1', charsPerToken: 2, tracker: { get: () => ({ complete: true }) } } },
    sideHandleValid: () => true,
    bridgeDetach: () => {},
    subRateTick: () => {},
    subRunningList: () => [],
    synthesizeBackgroundStats: (s) => s,
    renderSubAgentRows: () => {},
    renderWorkflowCards: () => {},
    renderRunningSubagentItems: () => {},
    subRate: { sum: null },
    zuBarSpeedView: () => null,
    syncTpsChip: () => {},
    liveKindCur: '', liveStatsCur: null,
    render: () => {},
    /* Pet 3.0 接缝读到的实例闭包变量（08/07 分片） */
    lastQuotaAll: quotaAll, quotaSourceId: 'src-a',
    effectiveQuotaProvider: () => 'bigmodel',
    zuMascotRawPhaseOf: rawPhaseOf,
    zuPetQuota: { onFrame: (q, f) => calls.quota.push([q, f]) },
    zuPetNotify: { report: (sid, tid, st) => calls.report.push([sid, tid, st]) },
  };
  const fn = vm.runInNewContext(getNamedSlice('updateLive') + '\nupdateLive;', sandbox);
  return { calls, sandbox, quotaAll, run: () => fn() };
}

test('updateLive 把本实例闭包的额度快照与主显源交给 zuPetQuota.onFrame（每拍一次）', () => {
  const h = makeLive(() => 'typing');
  h.run();
  h.run();
  assert.equal(h.calls.quota.length, 2);
  assert.strictEqual(h.calls.quota[0][0], h.quotaAll, 'quota = 本实例闭包的 lastQuotaAll（与 chip 同源）');
  assert.deepEqual(clone(h.calls.quota[0][1]), { sourceId: 'src-a', provider: 'bigmodel' }, '主显源 = 本 pane 的 chip 源');
});

test('pendingApproval 出现/解除沿各上报一次；同键重复不上报；缺轮身份不建键', () => {
  const h = makeLive(() => 'typing');
  h.run();
  assert.deepEqual(clone(h.calls.report), [], '普通相位不上报');
  h.sandbox.zuMascotRawPhaseOf = () => 'pendingApproval';
  h.run();
  h.run();
  h.run();
  assert.deepEqual(clone(h.calls.report), [['sid_1', 'turn_x', 'open']], '出现沿只报一次');
  h.sandbox.zuMascotRawPhaseOf = () => 'thinking';
  h.run();
  h.run();
  assert.deepEqual(clone(h.calls.report), [['sid_1', 'turn_x', 'open'], ['sid_1', 'turn_x', 'resolved']], '解除沿只报一次');
  const g = makeLive(() => 'pendingApproval');
  g.sandbox.bridge.turnId = '';
  g.run();
  assert.deepEqual(clone(g.calls.report), [], '无轮身份不建键');
});

test('门面缺席或抛错都不影响 updateLive', () => {
  const a = makeLive(() => 'pendingApproval');
  delete a.sandbox.zuPetQuota;
  delete a.sandbox.zuPetNotify;
  assert.doesNotThrow(() => a.run());
  const b = makeLive(() => 'pendingApproval');
  b.sandbox.zuPetQuota = { onFrame() { throw new Error('boom'); } };
  b.sandbox.zuPetNotify = { report() { throw new Error('boom'); } };
  assert.doesNotThrow(() => b.run());
});

test('单一挂点与启动：00 帧分发处不挂 onFrame；12 spawnInstance 紧随 zuPetLibBoot 调 zuPetQuota.start()', () => {
  const boot = readOverlayPart('00-boot-state-i18n.js');
  assert.equal(/zuPetQuota\.onFrame/.test(boot), false, '00 帧分发处不得再挂 onFrame（同帧双发）');
  const mount = readOverlayPart('12-instance-mount-and-boot.js');
  const at = mount.indexOf('zuPetLibBoot()');
  const startAt = mount.indexOf('zuPetQuota.start()');
  assert.ok(at > 0 && startAt > at && startAt - at < 600, 'start() 紧随 zuPetLibBoot（幂等启动，缺它则 onFrame 恒自吞）');
});
