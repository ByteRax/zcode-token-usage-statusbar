'use strict';
/* Core 实例诊断 wakes 计数与 paused 标记（R2 W1-A05；IF-R2.0 §4b）。
 *
 * 契约：zuThemeSession.status() 新增
 *   · wakes: { scheduled, fired, draw, layout, workerTicks, audio, ipc }——主世界 Core 自发工作累计：
 *     scheduled＝定时器登记、fired＝定时器执行、ipc＝主题自发 postMessage 帧数
 *     （env/event/link/policy/settings/ui/statsView/promote/suspend/resume/dispose/hello/mount）；
 *     draw/layout/workerTicks/audio 恒 0 但不得缺键（Core 不绘制——缺键即契约破坏）。
 *   · paused: boolean——隐藏硬停标记。
 * 旧契约键形状不变：themeId/themeIds/lockDigest/state/instances/lastFault/lastFaults（instances 行的
 * caps 六布尔＋version 原样）；policy 只在出现过变化时记。
 * 不变式：wakes.ipc === 会话出站帧总数（Core 的每一条 postMessage 都是自发帧，包→host 帧不经 post）。
 * 基线反例：status() 无 wakes／paused 键——本文件在基线上必须红。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHiddenSession } = require('./helpers/theme-core-hidden-world.cjs');

const SID = { snowtale: '1'.repeat(32), frostrink: '2'.repeat(32) };
const SNONCE = { snowtale: 'a'.repeat(32), frostrink: 'b'.repeat(32) };
const digestOf = (id) => (id === 'snowtale' ? ('1' + '0').repeat(32) : ('2' + '0').repeat(32));

function docWith(ids) {
  const locks = {};
  for (const id of ids) locks[id] = { themeId: id, version: '1.6.0', digest: digestOf(id) };
  return { schemaVersion: 3, revision: 2, activeThemeIds: ids.slice(), locks, previousLocks: {}, runtime: { quality: 'adaptive' }, settings: {} };
}

function mountTable(h) {
  h.client.publish(docWith(['snowtale', 'frostrink']));
  const loads = h.requests.filter((r) => r.action === 'theme-load' && r.done);
  assert.equal(loads.length, 2, '两主题各一次 theme-load');
  for (const req of loads) {
    const id = req.payload.themeId;
    req.done({ ok: true, instance: SID[id], nonce: SNONCE[id], lockDigest: digestOf(id), version: '1.6.0' });
  }
  for (const id of ['snowtale', 'frostrink']) {
    h.world.receive({ __raxTheme: SNONCE[id], dir: 'pkg', instance: SID[id], type: 'ready', hostApi: 1, version: '1.6.0', caps: id === 'snowtale' ? { ai: 1, events: 1, link: 1, policy: 1 } : { link: 1, policy: 1, weather: 1 } });
    h.world.receive({ __raxTheme: SNONCE[id], dir: 'pkg', instance: SID[id], type: 'firstFrame', t: 1 });
  }
}

test('status().wakes 七键齐备；draw/layout/workerTicks/audio 恒 0；paused 初始 false；旧契约键形状不变', () => {
  const h = createHiddenSession();
  mountTable(h);
  const st = h.session.status();
  assert.ok(st.wakes, 'status().wakes 存在');
  assert.deepEqual(Object.keys(st.wakes).sort(), ['audio', 'draw', 'fired', 'ipc', 'layout', 'scheduled', 'workerTicks'], 'wakes 恰七键');
  assert.equal(st.wakes.draw, 0, 'Core 不绘制：draw 恒 0');
  assert.equal(st.wakes.layout, 0, 'Core 不强制布局：layout 恒 0');
  assert.equal(st.wakes.workerTicks, 0, 'Core 无 Worker：workerTicks 恒 0');
  assert.equal(st.wakes.audio, 0, 'Core 无音频：audio 恒 0');
  assert.equal(st.paused, false, '未隐藏时 paused=false');
  /* 旧契约键形状不变 */
  for (const k of ['themeId', 'themeIds', 'lockDigest', 'state', 'instances', 'lastFault', 'lastFaults']) {
    assert.ok(Object.hasOwn(st, k), `旧键 ${k} 仍在`);
  }
  assert.equal(st.themeId, 'snowtale', 'themeId 语义不变');
  assert.deepEqual(st.themeIds, ['frostrink', 'snowtale'], 'themeIds 语义不变');
  assert.equal(st.instances.length, 2, 'instances 语义不变');
  const caps = st.instances[0].caps;
  assert.deepEqual(Object.keys(caps).sort(), ['ai', 'diag', 'events', 'link', 'policy', 'weather'], 'instances.caps 六键不变');
  assert.equal(st.policy, undefined, 'policy 未变化时不记（旧契约不变）');
  h.dispose();
});

test('wakes.ipc 与会话出站帧总数逐帧对账；scheduled/fired 随定时器登记与执行递增', async () => {
  const h = createHiddenSession({ aiTtlMs: 500 });
  mountTable(h);
  const st0 = h.session.status();
  assert.equal(st0.wakes.ipc, h.world.frames.length, 'ipc＝出站帧总数（挂载段对账）');
  assert.ok(st0.wakes.scheduled === 0 && st0.wakes.fired === 0, `挂载零定时器（${st0.wakes.scheduled}/${st0.wakes.fired}）`);

  h.session.aiUpdate({ tps: 120, phase: 'generating', contextPct: 40, quotaPct: 20 });   /* env + aiExpire 登记 */
  const st1 = h.session.status();
  assert.ok(st1.wakes.scheduled >= 1, 'aiExpire 登记计入 scheduled');
  assert.equal(st1.wakes.ipc, h.world.frames.length, 'ipc 对账（env 投递后）');

  await h.advance(700);   /* TTL 500ms 到期：回中性 env，定时器执行 */
  const st2 = h.session.status();
  assert.ok(st2.wakes.fired >= 1, '到期执行计入 fired');
  assert.ok(st2.wakes.ipc > st1.wakes.ipc, '回中性 env 使 ipc 前进');
  assert.equal(st2.wakes.ipc, h.world.frames.length, 'ipc 仍与出站帧总数对账');
  h.dispose();
});

test('隐藏期 wakes 冻结：喂入只进缓存，scheduled/fired/ipc 全零增量；paused 翻转如实；恢复后计数继续', async () => {
  const h = createHiddenSession({ aiTtlMs: 500 });
  mountTable(h);
  await h.advance(100);
  h.world.setHidden(true);
  await h.drain();
  const st0 = h.session.status();
  assert.equal(st0.paused, true, '隐藏期 paused=true');
  const w0 = st0.wakes;

  h.session.aiUpdate({ tps: 90, phase: 'generating' });
  h.session.workChanged(true);
  h.session.themeEvent('submitPulse');
  await h.advance(2000);
  const st1 = h.session.status();
  assert.equal(st1.wakes.scheduled - w0.scheduled, 0, '隐藏期零定时器登记');
  assert.equal(st1.wakes.fired - w0.fired, 0, '隐藏期零定时器执行');
  assert.equal(st1.wakes.ipc - w0.ipc, 0, '隐藏期零自发帧');

  h.world.setHidden(false);
  await h.drain();
  const st2 = h.session.status();
  assert.equal(st2.paused, false, '恢复后 paused=false');
  assert.ok(st2.wakes.ipc > w0.ipc, '恢复补投使 ipc 前进');
  h.dispose();
});

test('dispose 后：监听与定时器回基线——喂入零帧、pendingTimers 归零、wakes 记账冻结不再增长', async () => {
  const h = createHiddenSession();
  mountTable(h);
  h.session.aiUpdate({ tps: 60 });
  h.dispose();
  const st0 = h.session.status();
  const frames0 = h.world.frames.length;
  assert.equal((h.world.winListeners.get('message') || []).length, 0, 'dispose 解绑 message 监听（回基线）');
  h.session.aiUpdate({ tps: 70 });
  h.session.workChanged(false);
  h.session.themeEvent('submitPulse');
  const st1 = h.session.status();
  assert.equal(st1.wakes.ipc, frames0, 'dispose 后零自发帧');
  assert.equal(st1.wakes.scheduled, st0.wakes.scheduled, 'dispose 后零定时器登记');
  assert.equal(h.clock.pendingTimers, 0, 'dispose 撤销全部定时器');
});
