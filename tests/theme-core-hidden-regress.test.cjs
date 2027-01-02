'use strict';
/* W3 真机回归两缺陷（FIXCORE；RaxBox Theme Engine 2.1 R2 稳定性专项）。
 *
 * R3：真机 190s 隐藏稳态窗 core fired+1（scheduled+0／ipc+0）。归因＝05-theme-stats 的在途回执
 * 60s 看门狗（flush 内 st.setTimeout(dog, TIMEOUT)，经会话 arm() 记账）：pause() 此前只撤去抖 tick，
 * 在途批次的看门狗留活；隐藏期主进程取件停摆（inject-main pollPluginRequests 规则 28「全隐藏不执行」）
 * 时回执不到达，看门狗在 send+60s 于稳态窗触发一次（fired+1、零帧、不续排）——与「10s 窗为 0
 * （稳态段 7s 容不下 60s 定时器）、190s 窗恰 +1」的真机观测一致；fixture 口径为 0 是因三包夹具
 * 统计队列为桩。修复＝pause() 与 tick 一并撤销看门狗、resume() 对仍未裁决的在途事务重臂一次
 * （回执迟到照常短路；「不取消用户正在提交的事务」语义不变：批次与回执处理原样保留）。
 *
 * R2-C：恢复不重发 ui——resumeCore 此前不补发 ui/statsView（勘误 #31 同类：隐藏期 Core 吞 ui 装饰帧
 * 是对的，但恢复后弹框仍开着时包侧表单可能已被隐藏期处理清掉，真机 SnowTale 弹框 slot 多次隐藏
 * 恢复后空白）。修复＝resumeCore 末尾 panelOpen＋slotEl 仍在文档＋settingsThemeId 实例已有 firstFrame
 * 时恰补一帧 ui（恢复必需帧，计 wakes.ipc 单列账；wakes 稳态窗不含恢复沿）。
 *
 * 本文件用例装载真实 zuThemeStatsQueue（会话自建队列，定时器经 arm() 计入 wakes）与真实
 * 05-resmon-theme 分片（vm 沙箱、定时器接同一测试时钟），不是桩。时钟纪律：唯一推时入口
 * await h.advance(ms)；断言的 actual/expected 均为标量；断言不放 DOM 节点。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHiddenSession, makeNode } = require('./helpers/theme-core-hidden-world.cjs');

const ROOT = path.resolve(__dirname, '..');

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
  const st = h.session.status();
  assert.equal(st.instances.length, 2, '两实例就位');
  assert.ok(st.instances.every((r) => r.state === 'ready'), '两实例都已 ready');
}

/* 主进程取件替身（复刻 pollPluginRequests「全隐藏不执行」）：请求即受理入队，回执只在显式取件时投递。 */
function gateStats(h) {
  const sent = [];
  const receipts = [];
  h.client.stats = (action, batch, done) => {
    sent.push({ action, batch, done });
    if (done) receipts.push(done);
    return 's' + sent.length;
  };
  const pickup = () => { let n = 0; while (receipts.length) { receipts.shift()({ ok: true, generation: 7 }); n++; } return n; };
  return { sent, receipts, pickup };
}

/* 把 stats 帧从包侧打进会话（经 onStats→statistics.record 真链）。 */
const statsFrame = (id, nonce, delta) => ({ __raxTheme: nonce, dir: 'pkg', instance: SID[id], type: 'stats', delta });

/* 装载真实 05-resmon-theme 分片：定时器接测试时钟，zuThemeClient／zuThemeSession 注入本会话世界。 */
function loadResmon(h) {
  h.ctx.setTimeout = (fn, ms) => h.clock.setTimeout(fn, ms);
  h.ctx.clearTimeout = (id) => h.clock.clearTimeout(id);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/overlay/05-resmon-theme.js'), 'utf8'), h.ctx, { filename: '05-resmon-theme.js' });
  const diagReqs = [];
  h.ctx.zuThemeClient = {
    snapshot: () => h.client.snapshot(),
    request: (action, payload, done) => { diagReqs.push({ action, payload, done }); return 'd' + diagReqs.length; },
  };
  h.ctx.zuThemeSession = { status: () => h.session.status() };
  return diagReqs;
}

const wakesDelta = (a, b) => ({ scheduled: a.wakes.scheduled - b.wakes.scheduled, fired: a.wakes.fired - b.wakes.fired, ipc: a.wakes.ipc - b.wakes.ipc });

test('R3：在途统计批次跨隐藏 190s 稳态零唤醒（真实队列）；恢复后回执照常裁决、事务不取消不重复', async () => {
  const h = createHiddenSession({ noStats: true });   /* 会话自建真实 zuThemeStatsQueue（定时器计入 wakes） */
  mountTable(h);
  assert.ok(h.raw.statistics && typeof h.raw.statistics.pause === 'function', '真实统计队列在案');
  const g = gateStats(h);
  await h.advance(300);

  /* 罕见事件即时落盘：发送在途（回执待取件）时到达隐藏边沿——真机 fired+1 的必要前置 */
  h.world.receive(statsFrame('snowtale', SNONCE.snowtale, { snowmenBuilt: 1 }));
  assert.equal(g.sent.length, 1, '批次已出站（add 在途）');
  assert.equal(g.sent[0].batch.delta.snowmenBuilt, 1, '批次增量正确');
  assert.ok(h.clock.pendingTimers >= 1, '60s 在途回执看门狗在途（修复前隐藏稳态的幸存定时器）');

  h.world.setHidden(true);
  await h.drain();
  assert.equal(h.clock.pendingTimers, 0, '隐藏边沿撤销在途看门狗（R3 修复点）');

  await h.advance(1500);   /* 稳态起点（采集口径：隐藏边沿后 +1.5s） */
  const st0 = h.session.status();
  const t0 = h.clock.now();
  await h.advance(190000);
  assert.equal(h.clock.now() - t0, 190000, 'elapsed 恰等于 190000ms');
  const st1 = h.session.status();
  const d = wakesDelta(st1, st0);
  assert.equal(d.scheduled, 0, `稳态窗零定时器登记（实际 ${d.scheduled}）`);
  assert.equal(d.fired, 0, `稳态窗零定时器执行（实际 ${d.fired}——真机 190s 窗 core fired+1 的回归钉）`);
  assert.equal(d.ipc, 0, `稳态窗零自发帧（实际 ${d.ipc}）`);
  assert.equal(g.sent.length, 1, '在途事务未取消：批次仍只有最初一笔');
  assert.equal(h.clock.pendingTimers, 0, '稳态窗无存活定时器');

  /* 恢复：看门狗对仍未裁决的在途重臂一次；取件后回执照常裁决，事务不取消也不重发 */
  h.world.setHidden(false);
  await h.drain();
  assert.ok(h.clock.pendingTimers <= 1, '恢复后至多重臂一次看门狗');
  g.pickup();
  await h.drain();
  assert.equal(g.sent.length, 1, '回执处理后不重发同一批（不取消也不重复）');
  assert.equal(h.raw.statistics.unsaved(), false, '队列清空（unsaved=false）');
  assert.equal(h.clock.pendingTimers, 0, '回执短路重臂的看门狗');
  h.dispose();
});

test('R3：隐藏期回执到达（取件未停摆的宿主）同样零唤醒、零链式续发', async () => {
  const h = createHiddenSession({ noStats: true });
  mountTable(h);
  const g = gateStats(h);
  await h.advance(300);
  h.world.receive(statsFrame('snowtale', SNONCE.snowtale, { wreathsHung: 1 }));
  assert.equal(g.sent.length, 1, '批次在途');

  h.world.setHidden(true);
  await h.drain();
  await h.advance(1500);
  const st0 = h.session.status();
  g.pickup();   /* 隐藏期回执到达：裁决照常（paused 分支收尾，不链式续发） */
  await h.drain();
  await h.advance(190000);
  assert.equal(g.sent.length, 1, '在途完成后不链式续发下一笔');
  const st1 = h.session.status();
  const d = wakesDelta(st1, st0);
  assert.equal(d.scheduled, 0, `稳态窗零定时器登记（实际 ${d.scheduled}）`);
  assert.equal(d.fired, 0, `稳态窗零定时器执行（实际 ${d.fired}）`);
  assert.equal(d.ipc, 0, `稳态窗零自发帧（实际 ${d.ipc}）`);

  /* 恢复：无残留数据则零新增动作 */
  h.world.setHidden(false);
  await h.drain();
  assert.equal(g.sent.length, 1, '恢复后无重发');
  assert.equal(h.clock.pendingTimers, 0, '恢复后无多余定时器');
  h.dispose();
});

test('R3：真实 05-resmon-theme 分片——在途 theme-diag 隐藏边沿撤看门狗，190s 隐藏稳态零请求零定时器，可见沿恢复采样', async () => {
  const h = createHiddenSession();
  mountTable(h);
  await h.advance(300);
  const diagReqs = loadResmon(h);
  h.ctx.zuRcThemeEnter();   /* 页签打开：注册 visibilitychange＋首拍 */
  assert.equal(diagReqs.length, 1, '首拍发一次 theme-diag');
  assert.equal(diagReqs[0].action, 'theme-diag', '动作名正确');
  assert.ok(diagReqs[0].payload.instances.length === 2, '白名单两实例');
  assert.ok(h.clock.pendingTimers >= 1, '8s 请求看门狗在途');

  h.world.setHidden(true);   /* 自持隐藏门：撤在途看门狗、作废在途身份 */
  await h.drain();
  assert.equal(h.clock.pendingTimers, 0, '隐藏边沿撤销 resmon 请求看门狗');
  diagReqs[0].done({ ok: true, diags: {} });   /* 隐藏期迟到的回执：按身份丢弃 */
  await h.drain();

  await h.advance(1500);
  const st0 = h.session.status();
  h.ctx.zuRcThemeTick();   /* 心跳若在隐藏期被调（不该发） */
  await h.advance(190000);
  const st1 = h.session.status();
  const d = wakesDelta(st1, st0);
  assert.equal(d.scheduled, 0, `稳态窗零定时器登记（实际 ${d.scheduled}）`);
  assert.equal(d.fired, 0, `稳态窗零定时器执行（实际 ${d.fired}）`);
  assert.equal(d.ipc, 0, `稳态窗零自发帧（实际 ${d.ipc}）`);
  assert.equal(diagReqs.length, 1, `隐藏稳态零新请求（实际 ${diagReqs.length}）`);
  assert.equal(h.clock.pendingTimers, 0, '隐藏稳态无存活定时器');

  h.world.setHidden(false);
  await h.drain();
  h.ctx.zuRcThemeTick();   /* 可见沿心跳恢复续采（lastAt 已被隐藏沿清零） */
  assert.equal(diagReqs.length, 2, '可见沿恢复采样恰好一拍');
  assert.ok(h.clock.pendingTimers >= 1, '恢复拍重新带看门狗');
  diagReqs[1].done({ ok: true, diags: {} });   /* 收尾：撤销看门狗 */
  h.dispose();
});

test('R2-C：面板开着的隐藏→恢复恰补一帧 ui；多次循环各恰一帧；面板关闭后恢复零 ui', async () => {
  const h = createHiddenSession();
  mountTable(h);
  await h.advance(300);
  const slot = makeNode('div');
  h.session.openSettings(slot, 'snowtale');
  const uiOf = () => h.framesOfInstance(SID.snowtale, 'ui');
  assert.equal(uiOf().length, 1, '开面板恰一帧 ui（openSettings 既有路径）');

  /* 循环 1：hidden 190s → visible */
  h.world.setHidden(true);
  await h.drain();
  await h.advance(190000);
  const b1 = uiOf().length;
  h.world.setHidden(false);
  await h.drain();
  assert.equal(uiOf().length - b1, 1, `恢复后恰补一帧 ui（实际 ${uiOf().length - b1}——R2-C 回归钉）`);
  assert.equal(uiOf()[uiOf().length - 1].open, true, '补发帧 open=true（面板仍开）');
  assert.equal(uiOf()[uiOf().length - 1].slot, SID.snowtale, '补发帧槽位指向活动实例');

  /* 循环 2：再来一轮仍恰一帧（无重复累积） */
  h.world.setHidden(true);
  await h.drain();
  await h.advance(3000);
  const b2 = uiOf().length;
  h.world.setHidden(false);
  await h.drain();
  assert.equal(uiOf().length - b2, 1, `第二次隐藏恢复仍恰一帧（实际 ${uiOf().length - b2}）`);

  /* 对照：面板关闭后恢复零 ui */
  h.session.closeSettings();
  h.world.setHidden(true);
  await h.drain();
  await h.advance(1000);
  const b3 = uiOf().length;
  h.world.setHidden(false);
  await h.drain();
  assert.equal(uiOf().length - b3, 0, '面板已关：恢复不补 ui');

  /* 稳态口径复核：隐藏窗内（不含恢复沿）ui 增量为 0 */
  h.world.setHidden(true);
  await h.drain();
  await h.advance(1500);
  const w0 = h.session.status();
  await h.advance(5000);
  const w1 = h.session.status();
  assert.equal(w1.wakes.ipc - w0.wakes.ipc, 0, '隐藏稳态窗零自发帧（补发只发生在恢复沿）');
  h.dispose();
});

test('R2-C：隐藏期首帧到达（勘误 #31 原例）恢复后恰补一帧 ui；槽位移出文档则不补发', async () => {
  const h = createHiddenSession();
  h.client.publish(docWith(['snowtale', 'frostrink']));
  const loads = h.requests.filter((r) => r.action === 'theme-load' && r.done);
  for (const req of loads) {
    const id = req.payload.themeId;
    req.done({ ok: true, instance: SID[id], nonce: SNONCE[id], lockDigest: digestOf(id), version: '1.6.0' });
  }
  for (const id of ['snowtale', 'frostrink']) {
    h.world.receive({ __raxTheme: SNONCE[id], dir: 'pkg', instance: SID[id], type: 'ready', hostApi: 1, version: '1.6.0', caps: { link: 1, policy: 1 } });
  }
  const slot = makeNode('div');
  h.session.openSettings(slot, 'snowtale');   /* 面板先开：实例尚无 firstFrame，无 ui */
  assert.equal(h.framesOfInstance(SID.snowtale, 'ui').length, 0, '首帧未到：开面板不投 ui');

  h.world.setHidden(true);
  await h.drain();
  h.world.receive({ __raxTheme: SNONCE.snowtale, dir: 'pkg', instance: SID.snowtale, type: 'firstFrame', t: 1 });   /* 首帧落在隐藏期 */
  await h.drain();
  assert.equal(h.framesOfInstance(SID.snowtale, 'ui').length, 0, '隐藏期 ui 装饰帧仍被吞（边沿零投递）');

  h.world.setHidden(false);
  await h.drain();
  assert.equal(h.framesOfInstance(SID.snowtale, 'ui').length, 1, '恢复后恰补一帧 ui（#31 同类经恢复链覆盖）');

  /* 槽位已被移出文档（isConnected=false）：恢复不补发 */
  const detached = makeNode('div');
  detached.isConnected = false;
  h.session.openSettings(detached, 'snowtale');
  const before = h.framesOfInstance(SID.snowtale, 'ui').length;
  h.world.setHidden(true);
  await h.drain();
  await h.advance(1000);
  h.world.setHidden(false);
  await h.drain();
  assert.equal(h.framesOfInstance(SID.snowtale, 'ui').length, before, '槽位不在文档：恢复不补 ui');
  h.dispose();
});
