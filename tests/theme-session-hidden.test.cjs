'use strict';
/* 文档隐藏后 Core 零自主唤醒（R2 W1-A05；03-ZERO-WAKE §1.1／§1.2、§2 第 1/2 条，IF-R2.0 §1／§2／§5）。
 *
 * 基线反例（本文件在基线上必须红）：onVisChange 只重算 policy——隐藏后 Core 仍会
 *   · aiUpdate 每样本重臂 aiExpire（AI_TTL 续期定时器），到期回中性再投 env；
 *   · aiPace 排尾随 aiTimer 投 env；workChanged 排 envTimer（150ms 去抖）投 env；
 *   · themeEvent 直接投 event 帧；linkReport 继续转发 rinkPhase／weatherSummary link 帧；
 *   · retrySlot 250ms/5s 循环重试并重取前景槽位；统计去抖 30s tick 落盘。
 * 修复契约（每用例内逐步断言）：
 *   1) 首次进入隐藏：原子标记 paused＋换代际令牌（先于一切缓存/gate 工作）；撤销全部可撤销定时器；
 *      隐藏边沿至多一帧 policy（hidden 档），其余装饰帧为零；
 *   2) 隐藏窗口（10s／≥190s／3 轮反复）：外部喂入（aiUpdate／workChanged／themeEvent／linkReport／
 *      storage 同步）只进缓存——零装饰帧、零定时器登记、到期定时器不续期（pendingTimers===0）；
 *      elapsed 恰等于目标（IF-R2.0 §2 fixture 口径）；
 *   3) 恢复：验证后每个实例至多一次 env＋一次 policy（缓存变化合并一次补投）；在途 buddyTransfer
 *      隐藏即 abort（wire reason=disabled）并闩住，恢复后等下一个 transferReady；
 *      无租约时恢复后排一次 slotRetry；
 *   4) 统计去抖：隐藏期推迟（不排 tick、不落盘），恢复合并一次；dispose 冲刷语义不变；
 *      在途发送隐藏期完成不链式续发（安全超时/已提交事务单独列账）。
 * 时钟纪律：唯一推时入口 await h.advance(ms)（重入抛 clock reentry）；断言的 actual/expected 均为标量。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHiddenSession, decoDelta } = require('./helpers/theme-core-hidden-world.cjs');

const SID = { snowtale: '1'.repeat(32), frostrink: '2'.repeat(32) };
const SNONCE = { snowtale: 'a'.repeat(32), frostrink: 'b'.repeat(32) };
const digestOf = (id) => (id === 'snowtale' ? ('1' + '0').repeat(32) : ('2' + '0').repeat(32));

function docWith(ids) {
  const locks = {};
  for (const id of ids) locks[id] = { themeId: id, version: '1.6.0', digest: digestOf(id) };
  return { schemaVersion: 3, revision: 2, activeThemeIds: ids.slice(), locks, previousLocks: {}, runtime: { quality: 'adaptive' }, settings: {} };
}

/* 挂两实例：snowtale（ai/events/link/policy）＋frostrink（link/policy/weather），走真链
 * （快照→theme-load 回执→hello/mount→ready 协商→firstFrame 揭示＋取槽）。 */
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
  const st = h.session.status();
  assert.equal(st.instances.length, 2, '两实例就位');
  assert.ok(st.instances.every((r) => r.state === 'ready'), '两实例都已 ready');
  assert.ok(h.leaseLog.acquires.length >= 1, 'Core 已代实例取得前景槽位');
}

/* 合法 linkReport（信封 8 键＋载荷键；seq 按来源各自递增由调用方记账）。 */
const linkFrame = (id, nonce, kind, extra, seq) => Object.assign({ __raxTheme: nonce, dir: 'pkg', instance: SID[id], type: 'linkReport', version: 1, generation: 1, seq, kind }, extra);

test('hidden 硬停：10s 窗口 Core 自发工作增量为 0——零装饰帧、零定时器登记、到期不续期、elapsed 恰等', async () => {
  const h = createHiddenSession();
  mountTable(h);
  await h.advance(300);   /* 可见期暖场：挂载握手帧已定格 */

  const beforeEdge = h.countsByType();
  const timersBeforeEdge = h.clock.stats.timersSet;
  h.world.setHidden(true);
  await h.drain();
  const edge = decoDelta(h, beforeEdge);
  for (const t of ['env', 'event', 'link', 'settings', 'ui', 'statsView']) {
    assert.equal(edge[t], 0, `隐藏边沿零 ${t} 帧（实际 ${edge[t]}）`);
  }
  const polAt = (id) => h.framesOfInstance(SID[id], 'policy').length;
  const polBeforeS = polAt('snowtale'), polBeforeF = polAt('frostrink');
  assert.ok(polAt('snowtale') - polBeforeS <= 1, '隐藏边沿 snowtale 的 policy 帧至多一次');
  assert.ok(polAt('frostrink') - polBeforeF <= 1, '隐藏边沿 frostrink 的 policy 帧至多一次');

  const afterEdge = h.countsByType();
  const timersAtEdge = h.clock.stats.timersSet;
  const t0 = h.clock.now();

  /* 隐藏期外部喂入（主世界低频源在隐藏期继续到达是常态，Core 不允许被唤醒） */
  h.session.aiUpdate({ tps: 120, phase: 'generating', contextPct: 50, quotaPct: 30 });
  h.session.workChanged(true);
  h.session.themeEvent('submitPulse');
  await h.advance(2500);
  assert.equal(h.clock.now() - t0, 2500, '前半窗 elapsed 恰等');
  h.session.aiUpdate({ tps: 80 });
  h.session.workChanged(false);
  h.world.receive(linkFrame('frostrink', SNONCE.frostrink, 'rinkPhase', { phase: 'freezing' }, 1));
  h.world.receive(linkFrame('snowtale', SNONCE.snowtale, 'weatherSummary', { scene: 'heavy', wind: 0.5, light: 'cool' }, 1));
  h.session.policyChanged();   /* storage（zusage3.themePolicy／themeLink）多窗口同步沿 */
  await h.advance(7500);

  assert.equal(h.clock.now() - t0, 10000, 'elapsed 恰等于目标 10000ms');
  const win = decoDelta(h, afterEdge);
  for (const t of Object.keys(win)) {
    assert.equal(win[t], 0, `隐藏窗口零 ${t} 帧（实际 ${win[t]}，全量 ${JSON.stringify(win)}）`);
  }
  assert.equal(h.clock.stats.timersSet - timersAtEdge, 0, `隐藏窗口零定时器登记（实际 ${h.clock.stats.timersSet - timersAtEdge}）`);
  assert.equal(h.clock.pendingTimers, 0, '隐藏窗口无存活定时器（在途已撤、到期不续期）');

  /* 恢复：每实例至多一次 env＋一次 policy；event/link/settings/ui/statsView 仍为零 */
  const beforeResume = h.countsByType();
  h.world.setHidden(false);
  await h.drain();
  const resumed = decoDelta(h, beforeResume);
  assert.ok(resumed.policy <= 2, `恢复 policy 每实例至多一次（两实例合计 ≤2，实际 ${resumed.policy}）`);
  assert.ok(resumed.env <= 2, `恢复 env 每实例至多一次（两实例合计 ≤2，实际 ${resumed.env}）`);
  for (const t of ['event', 'link', 'settings', 'ui', 'statsView']) {
    assert.equal(resumed[t], 0, `恢复沿零 ${t} 帧（实际 ${resumed[t]}）`);
  }
  /* 恢复后可见期正常工作复活：aiUpdate 再投 env、TTL 到期回中性 */
  h.session.aiUpdate({ tps: 100, phase: 'generating' });
  await h.advance(100);
  assert.ok(decoDelta(h, beforeResume).env >= 1, '恢复后 aiUpdate 重新投递 env');
  h.dispose();
});

test('hidden 硬停：≥190s 跨空闲长窗同样零唤醒，elapsed 恰等于 190000ms', async () => {
  const h = createHiddenSession();
  mountTable(h);
  await h.advance(300);
  h.world.setHidden(true);
  await h.drain();
  const afterEdge = h.countsByType();
  const timersAtEdge = h.clock.stats.timersSet;
  const t0 = h.clock.now();
  let seqR = 1, seqW = 1;
  for (let i = 0; i < 10; i++) {
    h.session.aiUpdate({ tps: 60 + i, phase: 'generating' });
    h.session.workChanged(i % 2 === 0);
    if (i % 3 === 0) h.session.themeEvent('submitPulse');
    h.world.receive(linkFrame('frostrink', SNONCE.frostrink, 'rinkPhase', { phase: i % 2 ? 'frozen' : 'freezing' }, seqR++));
    h.world.receive(linkFrame('snowtale', SNONCE.snowtale, 'weatherSummary', { scene: 'light', wind: -0.2, light: 'warm' }, seqW++));
    await h.advance(19000);
  }
  assert.equal(h.clock.now() - t0, 190000, 'elapsed 恰等于目标 190000ms');
  const win = decoDelta(h, afterEdge);
  for (const t of Object.keys(win)) assert.equal(win[t], 0, `190s 隐藏窗口零 ${t} 帧（实际 ${win[t]}）`);
  assert.equal(h.clock.stats.timersSet - timersAtEdge, 0, '190s 隐藏窗口零定时器登记');
  assert.equal(h.clock.pendingTimers, 0, '190s 隐藏窗口无存活定时器');
  h.dispose();
});

test('反复 hidden→visible 3 轮：每个隐藏窗零唤醒，恢复链至多一次 env＋一次 policy，末轮可见期照常', async () => {
  const h = createHiddenSession({ aiTtlMs: 1000 });
  mountTable(h);
  await h.advance(300);
  let seqR = 1;
  for (let round = 1; round <= 3; round++) {
    h.world.setHidden(true);
    await h.drain();
    const afterEdge = h.countsByType();
    const timersAtEdge = h.clock.stats.timersSet;
    const t0 = h.clock.now();
    h.session.aiUpdate({ tps: 90 + round, phase: 'generating' });
    h.session.workChanged(round % 2 === 0);
    h.session.themeEvent('success');
    h.world.receive(linkFrame('frostrink', SNONCE.frostrink, 'rinkPhase', { phase: 'frozen' }, seqR++));
    await h.advance(3000);
    assert.equal(h.clock.now() - t0, 3000, `第 ${round} 轮 elapsed 恰等`);
    const win = decoDelta(h, afterEdge);
    for (const t of Object.keys(win)) assert.equal(win[t], 0, `第 ${round} 轮隐藏窗零 ${t} 帧（实际 ${win[t]}）`);
    assert.equal(h.clock.stats.timersSet - timersAtEdge, 0, `第 ${round} 轮零定时器登记`);
    assert.equal(h.clock.pendingTimers, 0, `第 ${round} 轮无存活定时器`);

    const beforeResume = h.countsByType();
    h.world.setHidden(false);
    await h.drain();
    const resumed = decoDelta(h, beforeResume);
    assert.ok(resumed.policy <= 2, `第 ${round} 轮恢复 policy 合计 ≤2（实际 ${resumed.policy}）`);
    assert.ok(resumed.env <= 2, `第 ${round} 轮恢复 env 合计 ≤2（实际 ${resumed.env}）`);
    for (const t of ['event', 'link', 'settings', 'ui', 'statsView']) assert.equal(resumed[t], 0, `第 ${round} 轮恢复沿零 ${t} 帧`);
  }
  /* 末轮可见期：正常节流复活（aiUpdate → env 一帧；TTL 1s 到期 → 回中性一帧） */
  const before = h.countsByType();
  h.session.aiUpdate({ tps: 140, phase: 'tool' });
  await h.advance(200);
  const envAfter = h.framesOf('env').length - (before.env || 0);
  assert.ok(envAfter >= 1, '末轮可见期 aiUpdate 投 env');
  await h.advance(1200);   /* TTL 1s 到期：回中性 env */
  assert.ok(h.framesOf('env').length - before.env >= 2, '末轮可见期 TTL 到期回中性');
  h.dispose();
});

test('在途 buddyTransfer：隐藏即 abort（wire reason=disabled）并闩住；隐藏窗零定时器；恢复后等下一个 transferReady', async () => {
  const h = createHiddenSession();
  mountTable(h);
  await h.advance(300);
  /* 驱动握手到 prepare 步：transferReady → offer（到 snowtale）→ accepted → prepare（到 frostrink），步进定时器在途 */
  h.world.receive(linkFrame('frostrink', SNONCE.frostrink, 'transferReady', { scene: 'penguins' }, 100));
  const offers = h.framesOf('link').filter((f) => f.kind === 'transferOffer');
  assert.equal(offers.length, 1, 'offer 已发出');
  const token = offers[0].token;
  h.world.receive(linkFrame('snowtale', SNONCE.snowtale, 'transferAccepted', { token, species: 'penguin' }, 100));
  const prepares = h.framesOf('link').filter((f) => f.kind === 'transferPrepare');
  assert.equal(prepares.length, 1, 'prepare 已发出');
  assert.ok(h.clock.pendingTimers >= 1, '步进超时定时器在途（前置）');

  /* 隐藏边沿：abort 先接收方（frostrink）后源方（snowtale），reason 按内部 suspend→wire disabled 映射；步进定时器撤销 */
  const beforeEdge = h.countsByType();
  h.world.setHidden(true);
  await h.drain();
  const aborts = h.framesOf('link').filter((f) => f.kind === 'transferAbort');
  assert.equal(aborts.length, 2, '隐藏边沿向双方各发一次 abort');
  assert.equal(aborts[0].instance, SID.frostrink, 'abort 先接收方（frostrink）');
  assert.equal(aborts[0].reason, 'disabled', '内部 suspend 映射为 wire disabled');
  assert.equal(aborts[1].instance, SID.snowtale, 'abort 后源方（snowtale）');
  assert.equal(h.clock.pendingTimers, 0, 'abort 后步进定时器已撤销');

  /* 隐藏窗：零装饰帧、零定时器；迟到/伪造的旧 token 帧不复活交接 */
  const afterEdge = h.countsByType();
  const timersAtEdge = h.clock.stats.timersSet;
  const t0 = h.clock.now();
  h.world.receive(linkFrame('snowtale', SNONCE.snowtale, 'transferHidden', { token }, 101));
  h.world.receive(linkFrame('frostrink', SNONCE.frostrink, 'rinkPhase', { phase: 'thawing' }, 101));
  await h.advance(5000);
  assert.equal(h.clock.now() - t0, 5000, 'elapsed 恰等');
  const win = decoDelta(h, afterEdge);
  for (const t of Object.keys(win)) assert.equal(win[t], 0, `隐藏窗零 ${t} 帧（实际 ${win[t]}）`);
  assert.equal(h.clock.stats.timersSet - timersAtEdge, 0, '隐藏窗零定时器登记');
  assert.equal(h.clock.pendingTimers, 0, '隐藏窗无存活定时器');

  /* 恢复：闩住——旧 token 不复活；下一个 transferReady 才重新 offer */
  h.world.setHidden(false);
  await h.drain();
  const before2 = h.framesOf('link').length;
  h.world.receive(linkFrame('frostrink', SNONCE.frostrink, 'transferPrepared', { token }, 102));
  assert.equal(h.framesOf('link').filter((f) => f.kind === 'transferHide').length, 0, '旧 token 的 prepared 不复活交接');
  h.world.receive(linkFrame('frostrink', SNONCE.frostrink, 'transferReady', { scene: 'penguins' }, 103));
  const offers2 = h.framesOf('link').slice(before2).filter((f) => f.kind === 'transferOffer');
  assert.equal(offers2.length, 1, '恢复后下一个 transferReady 重新 offer');
  assert.notEqual(offers2.length && offers2[0].token, token, '新 offer 用一次性新 token');
  h.dispose();
});

test('前景槽位重试：隐藏期不排重试、不重取租约；恢复后仍无租约则恰排一次', async () => {
  const h = createHiddenSession();
  h.leaseLog.busy = true;   /* 槽位被宠物环境占用：挂载即进有界重试 */
  mountTable(h);
  assert.ok(h.leaseLog.acquires.length >= 1, '挂载时已尝试取槽（失败）');
  assert.ok(h.clock.pendingTimers >= 1, '快速档重试定时器在途（前置）');
  await h.advance(100);   /* 未到 250ms：重试还没发 */

  h.world.setHidden(true);
  await h.drain();
  assert.equal(h.clock.pendingTimers, 0, '隐藏边沿撤销槽位重试定时器');
  const acquiresAtEdge = h.leaseLog.acquires.length;
  const timersAtEdge = h.clock.stats.timersSet;
  const t0 = h.clock.now();
  await h.advance(12000);   /* 覆盖快速 12 档（250ms×12）与慢档 5s：基线在此期间反复重试 */
  assert.equal(h.clock.now() - t0, 12000, 'elapsed 恰等');
  assert.equal(h.leaseLog.acquires.length - acquiresAtEdge, 0, `隐藏期零重取租约（实际 ${h.leaseLog.acquires.length - acquiresAtEdge}）`);
  assert.equal(h.clock.stats.timersSet - timersAtEdge, 0, '隐藏期零重试定时器登记');
  assert.equal(h.clock.pendingTimers, 0, '隐藏期无存活重试定时器');

  /* 恢复：租约仍缺 → 恰排一次；槽位释放后这次重试成功取槽 */
  h.leaseLog.busy = false;
  h.world.setHidden(false);
  await h.drain();
  await h.advance(400);
  const acquired = h.leaseLog.acquires.length - acquiresAtEdge;
  assert.ok(acquired >= 1, `恢复后重试取槽（实际 ${acquired}）`);
  assert.ok(acquired <= 2, `恢复后至多排一次重试（250ms 内不翻倍，实际 ${acquired}）`);
  h.dispose();
});

test('前景槽位 revoke 落在隐藏期：suspend 必需帧仍投，但不重取租约不排重试；恢复后恰排一次并取回', async () => {
  const h = createHiddenSession();
  mountTable(h);   /* busy=false：挂载即取得租约 */
  assert.ok(h.leaseLog.acquires.length >= 1, '租约在手（前置）');
  h.leaseLog.busy = true;   /* 此后重取必失败：隐藏期任何重试都会留下可观测的 acquire 记录 */
  h.world.setHidden(true);
  await h.drain();
  assert.equal(h.clock.pendingTimers, 0, '隐藏边沿无重试定时器');
  const acq0 = h.leaseLog.acquires.length;
  const frames0 = h.countsByType();
  /* 守卫在隐藏期收回槽位：revoke 回调里 eachLive post suspend 属恢复/销毁必需帧仍投（单列账），
   * rinkReset 广播被硬停门吞掉、retrySlot 不排（IF-R2.0 §5／任务书槽位条目） */
  const revoke = h.leaseLog.revokes[h.leaseLog.revokes.length - 1];
  assert.equal(typeof revoke, 'function', 'revoke 回调在案');
  revoke('dispose');
  await h.drain();
  const suspends = h.framesOf('suspend').length - (frames0.suspend || 0);
  assert.ok(suspends >= 1, `revoke 的 suspend 必需帧隐藏期仍投（实际 ${suspends}）`);
  const t0 = h.clock.now();
  await h.advance(6000);
  assert.equal(h.clock.now() - t0, 6000, 'elapsed 恰等');
  assert.equal(h.leaseLog.acquires.length - acq0, 0, `隐藏期（含 revoke 后）零重取租约（实际 ${h.leaseLog.acquires.length - acq0}）`);
  const win = decoDelta(h, frames0);
  for (const t of Object.keys(win)) assert.equal(win[t], 0, `revoke 后隐藏窗零 ${t} 帧（实际 ${win[t]}）`);
  assert.equal(h.clock.pendingTimers, 0, '隐藏期 revoke 不排重试定时器');
  /* 恢复：恰排一次重试并取回租约 */
  h.leaseLog.busy = false;
  h.world.setHidden(false);
  await h.drain();
  await h.advance(400);
  assert.equal(h.leaseLog.acquires.length - acq0, 1, '恢复后恰一次重取租约');
  h.dispose();
});

test('统计去抖（05-theme-stats 经会话内建队列）：隐藏期 record 不排 tick 不落盘，恢复合并一次；dispose 冲刷不变', async () => {
  const h = createHiddenSession({ noStats: true });   /* 生产接线：会话自建统计队列（定时器计入 wakes.scheduled） */
  mountTable(h);
  assert.ok(h.raw.statistics, '会话自建统计队列存在');
  const beforeAdds = h.statsCalls.length;
  /* 可见期：高频指标 landedFlakes 走 30s 去抖 tick（排一个定时器） */
  h.world.receive({ __raxTheme: SNONCE.snowtale, dir: 'pkg', instance: SID.snowtale, type: 'stats', delta: { landedFlakes: 1 } });
  assert.equal(h.statsCalls.length - beforeAdds, 0, '去抖窗口内不立即落盘');
  assert.equal(h.clock.pendingTimers >= 1, true, '30s 去抖 tick 在途');

  h.world.setHidden(true);
  await h.drain();
  assert.equal(h.clock.pendingTimers, 0, '隐藏边沿撤销去抖 tick');
  const addsAtEdge = h.statsCalls.length;
  const timersAtEdge = h.clock.stats.timersSet;
  h.world.receive({ __raxTheme: SNONCE.snowtale, dir: 'pkg', instance: SID.snowtale, type: 'stats', delta: { landedFlakes: 3 } });
  const t0 = h.clock.now();
  await h.advance(60000);
  assert.equal(h.clock.now() - t0, 60000, 'elapsed 恰等');
  assert.equal(h.statsCalls.length - addsAtEdge, 0, '隐藏期零落盘');
  assert.equal(h.clock.stats.timersSet - timersAtEdge, 0, '隐藏期零去抖定时器登记');
  assert.equal(h.clock.pendingTimers, 0, '隐藏期无存活去抖定时器');

  /* 恢复：合并一次落盘（1+3=4） */
  h.world.setHidden(false);
  await h.drain();
  const merged = h.statsCalls.slice(addsAtEdge).filter((c) => c.action === 'add');
  assert.equal(merged.length, 1, '恢复合并落盘一次');
  assert.equal(merged.length && merged[0].batch.delta.landedFlakes, 4, '合并增量恰为 4');

  /* 会话 dispose 冲刷：显式 flush 在 paused 与否都成立（既有语义不变） */
  h.world.receive({ __raxTheme: SNONCE.snowtale, dir: 'pkg', instance: SID.snowtale, type: 'stats', delta: { landedFlakes: 2 } });
  h.world.setHidden(true);
  h.dispose();
  assert.ok(h.statsCalls.length >= addsAtEdge + 2, 'dispose 先冲刷未落盘增量（隐藏态同样成立）');
  const flushed = h.statsCalls.filter((c) => c.action === 'add');
  assert.ok(flushed.length >= 2, '冲刷产生第二次 add');
});

test('统计队列直驱：在途发送隐藏期完成不链式续发；隐藏期 query（用户事务）照常；pause/resume 可重入', async () => {
  const h = createHiddenSession();
  const sent = [];
  const q = h.ctx.zuThemeStatsQueue(
    { stats(action, batch, done) { sent.push({ action, batch, done }); if (action !== 'add' || sent.length > 1) { if (done) done({ ok: true }); } } },
    h.cryptoStub, () => new Date(),
    { setTimeout: (fn, ms) => h.clock.setTimeout(fn, ms), clearTimeout: (id) => h.clock.clearTimeout(id) },
  );
  q.record('snowmenBuilt');   /* 罕见事件立即落盘（第一笔 add 挂起——桩不回执） */
  assert.equal(sent.length, 1, '第一笔 add 在途');
  q.pause();   /* 隐藏：在途不取消（用户事务），但不链式续发 */
  sent[0].done({ ok: true });   /* 在途完成 */
  await h.advance(1000);
  assert.equal(sent.length, 1, '在途完成后不链式续发下一笔');
  q.record('landedFlakes'); q.record('landedFlakes');   /* 隐藏期累积 */
  await h.advance(60000);
  assert.equal(sent.length, 1, '隐藏期零新增出站');
  assert.equal(h.clock.pendingTimers, 0, '隐藏期零去抖定时器');
  const view = await new Promise((resolve) => q.query(false, resolve));   /* 用户事务：显式 query 照常 */
  assert.equal(view.ok, true, '显式 query 照常（用户在提交的事务不取消）');
  assert.ok(sent.length >= 2, 'query 先冲刷待存批次');
  q.resume();   /* 可重入：无残留时零新增 */
  assert.equal(h.clock.pendingTimers, 0, '恢复后无多余定时器');
  h.dispose();
});
