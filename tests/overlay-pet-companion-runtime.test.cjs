'use strict';
/* PC4 Beta 陪伴运行时回归（ZU_PC4_RUNTIME；PC4 CONTRACT_LOCK §5/§7）：vm 加载 05-pet-companion-core.js
 * + 05-pet-companion-runtime.js 两片、注入真实纯核引擎与全桩（假时钟 / 记账 client 桩 / presentation 桩），
 * 断言：握手失败停用零表现、快照→status→work 窗→grant→showBubble→displayed→ack 记账、denied/丢 ack
 * 保守锁不重试、bubble clear flavor、submitted.meta consent 门与原文零外泄、navigation/stop/pump 语义、
 * 开机问候去重。固定种子 mulberry32(42)，不联网、不触真实宿主。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const CORE = readOverlayPart('05-pet-companion-core.js');
const RUNTIME = readOverlayPart('05-pet-companion-runtime.js');

function makeCfg(overrides) {
  const cfg = {
    companion: { idleMode: 'normal', customMin: 8, workMode: 'chatty', memeMode: 'enabled' },
    care: { enabled: true, sedentary: true, stalled: true, returnGreeting: true, lateNight: false },
    quietHours: { enabled: false, start: '23:00', end: '06:00' },
    sleep: { autoDoze: true, dreamMode: 'normal' },
    privacy: { localTaskText: false },
  };
  return Object.assign(cfg, overrides || {});
}

function makeClientStub(opts) {
  opts = opts || {};
  const c = {
    calls: [], payloads: [], subs: [],   // payloads: grant/ack/event 全量载荷（JSON 断言用）
    hsReply: opts.hsReply !== undefined ? opts.hsReply : { ok: true, protocol: 2, caps: { task: true }, bootGreetDone: false },
    grantReply: opts.grantReply !== undefined ? opts.grantReply : { ok: true, grantId: 'g1', expiresAt: 1 },
    pc4Handshake(done) { this.calls.push(['handshake']); if (this.hsReply) done(this.hsReply); },
    pc4Grant(payload, done) { this.calls.push(['grant', payload]); this.payloads.push(JSON.parse(JSON.stringify(payload))); if (this.grantReply) done(this.grantReply); },
    pc4Ack(payload, done) { this.calls.push(['ack', payload]); this.payloads.push(JSON.parse(JSON.stringify(payload))); },
    pc4Event(payload) { this.calls.push(['event', payload]); this.payloads.push(JSON.parse(JSON.stringify(payload))); },
    subscribe(fn) { this.subs.push(fn); return () => { const i = this.subs.indexOf(fn); if (i >= 0) this.subs.splice(i, 1); }; },
    pc4View() { return this.viewData || null; },
  };
  return c;
}

function makePresStub() {
  const p = { shows: [], clears: [], statuses: [], anims: [], cancels: [], pending: [] };
  p.showBubble = (spec) => new Promise((res) => { p.shows.push(spec); p.pending.push(res); });
  p.resolveShow = (i, result) => { const r = p.pending.splice(i, 1)[0]; if (r) r(result); };
  p.clearBubble = (actorKey, lines) => p.clears.push({ actorKey, lines });
  p.applyStatus = (actorKey, phase) => p.statuses.push({ actorKey, phase });
  p.playAnim = (actorKey, reqId, animId) => p.anims.push({ actorKey, reqId, animId });
  p.cancel = (scope) => p.cancels.push(scope);
  return p;
}

/* 全注入夹具：假时钟 t（单调毫秒）/固定墙钟（避开静默窗语义，quietHours 也显式关）/固定种子引擎。
 * start 走 runtime.start()（真握手链），hsReply/grantReply 由桩控制。Date 用真实构造器子类、
 * 只钉死 now()（core 的 DND/夜段要用 new Date(wall) 读本地墙钟）。 */
function makeHarness(opts) {
  opts = opts || {};
  const h = { t: opts.t0 === undefined ? 100000 : opts.t0, wall: 1700000000000 };
  const cfg = makeCfg(opts.cfgOverrides);
  h.cfg = cfg;
  const FixedDate = class extends Date { };
  FixedDate.now = () => h.wall;
  const sandbox = {
    JSON, Object, Array, Number, String, Boolean, Date: FixedDate, Math, RegExp, Error, Promise, isNaN,
    isFinite, parseInt, parseFloat,
  };
  vm.createContext(sandbox);
  vm.runInContext(CORE + '\n' + RUNTIME, sandbox, { filename: '05-pet-companion.js' });
  h.R = sandbox.ZU_PC4_RUNTIME;
  h.core = sandbox.ZU_PC4_CORE;
  h.engine = sandbox.ZU_PC4_CORE.createEngine({
    now: () => h.t,
    wall: () => h.wall,
    rng: sandbox.ZU_PC4_CORE.mulberry32(42),
    cfg: () => cfg,
    lang: 'zh',
  });
  h.client = makeClientStub(opts.client);
  h.pres = makePresStub();
  h.mismatch = [];
  h.pumpFn = null;
  h.pumpOffCalls = 0;
  h.R.start({
    engine: h.engine, client: h.client, presentation: opts.noPres ? null : h.pres,
    cfgProvider: () => cfg,
    now: () => h.t, lang: 'zh',
    pump: opts.pump
      ? (fn) => { h.pumpFn = fn; return () => { h.pumpFn = null; h.pumpOffCalls++; }; }
      : undefined,
    onProtocolMismatch: (info) => h.mismatch.push(info),
  });
  h.tick = () => h.R.pumpTick();
  h.feed = (sid, turnId, phase, extra) => h.R.onBridgeTaskSnapshot(Object.assign({ sid, turnId, phase }, extra || {}));
  h.grants = () => h.client.calls.filter((c) => c[0] === 'grant');
  h.acks = () => h.client.calls.filter((c) => c[0] === 'ack');
  h.awake = () => {   // 出席三件套：roster + 焦点 + 输入活动（presence.hadSignal/focused/visible）
    h.R.onBridgeRoster({ keys: ['native:g'], primaryKey: 'native:g', stageGeneration: 1 });
    h.R.onBridgeFocus({ focused: true, visible: true });
    h.R.onBridgeActivity({ kind: 'input' });
  };
  return h;
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const clone = (v) => JSON.parse(JSON.stringify(v));   // VM 域对象 → 宿主域（strict deepEqual 比原型链）

test('runtime: 握手失败（protocol!==2）→ 停用态零表现零 grant，onProtocolMismatch 触发，再 start 恢复', () => {
  const h = makeHarness({ client: { hsReply: { ok: true, protocol: 1, caps: {} } } });
  assert.deepEqual(clone(h.mismatch), [{ error: 'protocol_mismatch' }]);
  assert.equal(h.R.engineSnapshot().active, false);
  assert.equal(h.R.engineSnapshot().mismatch, true);
  h.awake();
  h.feed('s1', 't1', 'thinking', { seq: 1 });
  h.t += 60000;
  h.tick();
  assert.deepEqual(h.pres.statuses, [], '停用态零表现');
  assert.equal(h.grants().length, 0, '停用态零 grant');
  // 停用态可经再次 start 恢复
  const h2cfg = h.cfg;
  h.R.start({ engine: h.engine, client: makeClientStub({ hsReply: { ok: true, protocol: 2, caps: {} } }), presentation: h.pres, cfgProvider: () => h2cfg, now: () => h.t, lang: 'zh' });
  assert.equal(h.R.engineSnapshot().active, true);
  assert.equal(h.R.engineSnapshot().mismatch, false);
});

test('runtime: 快照→status 投影→work 窗→speak-request→grant→showBubble→displayed→ack 记账闭环', async () => {
  const h = makeHarness({});
  h.awake();
  h.feed('s1', 't1', 'thinking', { seq: 1, subagentCount: 0 });
  assert.deepEqual(h.pres.statuses, [{ actorKey: 'native:g', phase: 'thinking' }], '相位沿发真实标签投影');
  assert.equal(h.grants().length, 0);
  h.t += 60000;   // 越过 chatty 窗 [15,40]s（固定种子也在内）
  h.tick();
  const grants = h.grants();
  assert.equal(grants.length, 1, 'work 窗到期发一次 speak-request');
  assert.equal(grants[0][1].kind, 'work');
  assert.equal(grants[0][1].semanticId, 'work:thinking');
  assert.ok(grants[0][1].candidateId, 'candidateId=引擎 requestId');
  await flush();   // granted → bubble show
  assert.equal(h.pres.shows.length, 1);
  const spec = h.pres.shows[0];
  assert.equal(spec.actorKey, 'native:g');
  assert.equal(spec.semanticId, 'work', '引擎 bubble show 对无候选类只带 kind（台词由表现层按 kind/semanticId 选）');
  assert.equal(spec.requestId, grants[0][1].candidateId);
  assert.equal(spec.priority, 4, 'work 优先级 4');
  h.pres.resolveShow(0, 'displayed');
  await flush();
  const acks = h.acks();
  assert.equal(acks.length, 1);
  assert.deepEqual([acks[0][1].grantId, acks[0][1].result], ['g1', 'displayed'], 'ack 按 granted 回执记账');
  assert.ok('focusGeneration' in acks[0][1] && 'stageGeneration' in acks[0][1]);
  const snap = h.R.engineSnapshot().engine;
  assert.ok(snap.work.lastAckAgoMs !== null, 'displayed 后引擎 work 冷却从实际展示起算');
});

test('runtime: presentation 缺席按 dropped 结案（grant 记账不悬空，ack 仍发）', async () => {
  const h = makeHarness({ noPres: true });
  h.awake();
  h.feed('s1', 't1', 'thinking', { seq: 1 });
  h.t += 60000;
  h.tick();
  assert.equal(h.grants().length, 1);
  await flush();
  const acks = h.acks();
  assert.equal(acks.length, 1);
  assert.equal(acks[0][1].result, 'dropped', '无 showBubble 通道：按 dropped ack');
});

test('runtime: grant denied → presentation 撤下 + 保守锁内同类不重试（锁过才再发）', async () => {
  const h = makeHarness({ client: { hsReply: { ok: true, protocol: 2, caps: {} }, grantReply: { ok: false, error: 'denied' } } });
  h.cfg.privacy.localTaskText = true;   // meme 候选 consent 门
  h.awake();
  h.R.onBridgeSubmittedMeta({ messageId: 'm1', memeId: 'kyun', topicId: 'code' });
  h.t += 1000;
  h.tick();
  assert.equal(h.grants().length, 1, 'meme 候选合格 gap 发 grant');
  await flush();
  assert.ok(h.pres.cancels.some((s) => String(s).indexOf('grant:') === 0), 'denied 即撤下');
  h.t += 1500;
  h.R.onBridgeSubmittedMeta({ messageId: 'm2', memeId: 'doge' });
  h.tick();
  assert.equal(h.grants().length, 1, 'denied 保守锁（grantTtl+meme 冷却 30s）内不重试');
  h.t += 32000;   // 越过锁
  h.R.onBridgeActivity({ kind: 'input' });
  h.R.onBridgeSubmittedMeta({ messageId: 'm3', memeId: 'omg' });
  h.tick();
  assert.equal(h.grants().length, 2, '锁过后新候选可再 grant');
});

test('runtime: 丢 ack（lease 过期）→ 保守锁后不再 grant 同类；stop 补发 dropped ack', async () => {
  const h = makeHarness({});
  h.cfg.privacy.localTaskText = true;
  h.awake();
  h.R.onBridgeSubmittedMeta({ messageId: 'm1', memeId: 'kyun' });
  h.t += 1000;
  h.tick();
  assert.equal(h.grants().length, 1);
  await flush();
  assert.equal(h.pres.shows.length, 1);
  // 不 resolve showBubble：lease 2s 过期 → 保守锁到 expiresAt+2s+30s
  h.t += 2000;
  h.R.onBridgeSubmittedMeta({ messageId: 'm2', memeId: 'doge' });
  h.t += 500;
  h.tick();
  assert.equal(h.grants().length, 1, '丢 ack 保守锁内不重发同类');
  h.acks().length = 0;   // 清空观察，专测 stop 补发
  h.R.stop('dispose');
  const drops = h.acks();
  assert.equal(drops.length, 1);
  assert.deepEqual([drops[0][1].grantId, drops[0][1].result], ['g1', 'dropped'], '在途 granted 未 ack：stop 补 dropped');
  assert.equal(h.client.subs.length, 0, 'stop 清 client 订阅');
  assert.ok(h.pres.cancels.indexOf('all') >= 0, 'stop 撤全部表现');
  assert.equal(h.R.engineSnapshot().active, false);
  h.t += 60000;
  h.R.stop('dispose');   // 幂等
  assert.equal(h.acks().length, 1, 'stop 幂等：不重复补发');
  h.feed('s1', 't1', 'thinking', { seq: 2 });
  assert.equal(h.grants().length, 1, 'stop 后喂拍全部短路');
});

test('runtime: bubble clear 携带 lines.flavor 只清附加句；渲染端终态 verified=false 只投影不清 flavor', async () => {
  const h = makeHarness({});
  h.awake();
  h.feed('s1', 't1', 'thinking', { seq: 1 });
  assert.deepEqual(h.pres.clears, []);
  // 主进程复核下发的 verified 终态（pc4-evt 白名单喂入）：清不兼容旧 flavor + 庆祝动画
  h.R.onMainEvent({ type: 'task.terminal', sid: 's1', turnId: 't1', kind: 'success', verified: true, isWholeGoal: false });
  assert.equal(h.pres.clears.length, 1);
  assert.deepEqual(clone(h.pres.clears[0].lines), { flavor: 1 });
  assert.ok(h.pres.anims.some((a) => a.animId === 'cheer'), 'verified success 发一次性庆祝动画');
  // 渲染端 wire 终态（快照相位 error 沿）：verified=false 只做真实标签投影，不清 flavor
  const clearsBefore = h.pres.clears.length;
  h.feed('s2', 't2', 'error', { seq: 1 });
  assert.equal(h.pres.statuses[h.pres.statuses.length - 1].phase, 'error');
  assert.equal(h.pres.clears.length, clearsBefore, '未验证终态不清 flavor、不庆祝');
  assert.ok(!h.grants().some((g) => g[1].kind === 'terminal'));
});

test('runtime: submitted.meta 仅 consent 时过引擎，白名单外字段（原文）一律剥除且永不出现在任何 client 载荷', async () => {
  const h = makeHarness({});
  h.awake();
  h.cfg.privacy.localTaskText = false;
  h.R.onBridgeSubmittedMeta({ messageId: 'm0', memeId: 'kyun', topicId: 'code', text: 'LEAK-RAW-TEXT' });
  h.t += 1000;
  h.tick();
  assert.equal(h.grants().length, 0, 'consent=false：submitted.meta 整体不入引擎（梗不出）');
  h.cfg.privacy.localTaskText = true;
  h.R.onBridgeSubmittedMeta({ messageId: 'm1', memeId: 'kyun', topicId: 'code', text: 'LEAK-RAW-TEXT', raw: 'LEAK-RAW-TEXT' });
  h.t += 1000;
  h.tick();
  const grants = h.grants();
  assert.equal(grants.length, 1, 'consent=true：梗候选走 grant');
  assert.equal(grants[0][1].kind, 'meme');
  assert.equal(grants[0][1].meta.memeId, 'kyun');
  assert.equal(grants[0][1].meta.topicId, 'code');
  const allJson = JSON.stringify(h.client.payloads);
  assert.equal(allJson.indexOf('LEAK-RAW-TEXT'), -1, '用户原文永不过 IPC（对全部载荷 JSON 断言）');
  assert.equal(allJson.indexOf('"text"'), -1);
  assert.equal(allJson.indexOf('"raw"'), -1);
  await flush();
  h.pres.resolveShow(0, 'displayed');
  await flush();
  assert.equal(h.grants().length, 1);
  h.t += 31000;
  h.R.onBridgeActivity({ kind: 'input' });
  h.R.onBridgeSubmittedMeta({ messageId: 'm1', memeId: 'doge' });   // 同 messageId 去重在引擎
  h.tick();
  assert.equal(h.grants().length, 1, '同 messageId 一次（引擎 memeSeen）');
});

test('runtime: navigation 清任务投影与候选；onMainEvent 白名单（pause 生效、未知类型忽略）', () => {
  const h = makeHarness({ client: { hsReply: { ok: true, protocol: 2, caps: {} }, grantReply: null } });
  h.awake();
  h.feed('s1', 't1', 'thinking', { seq: 1 });
  assert.equal(h.R.engineSnapshot().engine.primarySid, 's1');
  h.R.onBridgeNavigation();
  const snap = h.R.engineSnapshot().engine;
  assert.equal(snap.primarySid, null, 'navigation 清任务投影');
  assert.deepEqual(clone(snap.tasks), []);
  h.R.onMainEvent({ type: 'pause', on: true });
  assert.equal(h.R.engineSnapshot().engine.paused, true);
  h.R.onMainEvent({ type: 'mystery', on: true });
  h.R.onMainEvent(null);
  assert.equal(h.R.engineSnapshot().engine.paused, true, '白名单外主进程事件忽略');
});

test('runtime: pump 注入手动驱动（tick 走表现层总拍；pumpOff 退订；pump 已挂时 pumpTick 零操作）', async () => {
  const h = makeHarness({ pump: true });
  assert.equal(h.R.engineSnapshot().pumpAttached, true);
  h.awake();
  h.feed('s1', 't1', 'thinking', { seq: 1 });
  h.t += 60000;
  h.tick();   // pump 已挂：兜底路径零操作
  assert.equal(h.grants().length, 0);
  h.pumpFn();   // 表现层总拍驱动
  assert.equal(h.grants().length, 1, 'work 窗到期经 pump 驱动发 grant');
  await flush();
  h.pres.resolveShow(0, 'displayed');
  await flush();
  assert.equal(h.pumpOffCalls, 0);
  h.R.stop('dispose');
  assert.equal(h.pumpOffCalls, 1, 'stop 退订表现层总拍');
});

test('runtime: 开机问候——主进程已记账（bootGreetDone）则引擎外拦截不 grant，后续为普通 idle；未记账则 greeting displayed 后上报 boot-greet-done', async () => {
  // A) bootGreetDone=true：greeting speak-request 直接不 grant（租约由核心 sweep 收口）
  const hA = makeHarness({ client: { hsReply: { ok: true, protocol: 2, caps: {}, bootGreetDone: true } } });
  hA.awake();
  hA.t += 600000;   // idle 窗 [300,480]s 到期
  hA.R.onBridgeActivity({ kind: 'input' });
  hA.tick();
  assert.equal(hA.grants().length, 0, '已记账的问候不再 grant');
  assert.equal(hA.R.engineSnapshot().bootGreetDone, true);
  // 引擎生命周期一次的问候位已被占用：锁与冷却过后下一发为普通 idle（问候位先走一轮到期窗）
  for (let i = 0; i < 18; i++) {
    hA.t += 60000;
    hA.R.onBridgeActivity({ kind: 'input' });
    hA.tick();
  }
  const kinds = hA.grants().map((g) => g[1].kind);
  assert.ok(kinds.length >= 1 && kinds.every((k) => k === 'idle'), '后续发言全部是 idle（greeting 位已消耗）');
  assert.deepEqual(hA.client.calls.filter((c) => c[0] === 'event'), [], '无问候记账上报');
  // B) 未记账：greeting 正常 grant，displayed ack 后上报 boot-greet-done（idle 借首次合格机会，不独立定时）
  const hB = makeHarness({});
  hB.awake();
  hB.t += 600000;
  hB.R.onBridgeActivity({ kind: 'input' });
  hB.driveUntilGrant = () => {
    for (let i = 0; i < 12 && hB.grants().length === 0; i++) {
      hB.t += 60000;
      hB.R.onBridgeActivity({ kind: 'input' });
      hB.tick();
    }
  };
  hB.driveUntilGrant();
  assert.equal(hB.grants().length, 1);
  assert.equal(hB.grants()[0][1].kind, 'greeting', '首次合格机会即问候');
  await flush();
  hB.pres.resolveShow(0, 'displayed');
  await flush();
  assert.deepEqual(clone(hB.client.calls.filter((c) => c[0] === 'event').map((c) => c[1])), [{ type: 'boot-greet-done' }], 'greeting 实际展示后上报记账');
  // C) 主进程未实现字段（回执无 bootGreetDone 键）：回退为引擎生命周期一次（同 B）
  const hC = makeHarness({ client: { hsReply: { ok: true, protocol: 2, caps: {} } } });
  hC.awake();
  hC.t += 600000;
  hC.R.onBridgeActivity({ kind: 'input' });
  hC.tick();
  for (let i = 0; i < 12 && hC.grants().length === 0; i++) {
    hC.t += 60000;
    hC.R.onBridgeActivity({ kind: 'input' });
    hC.tick();
  }
  assert.equal(hC.grants().length, 1);
  assert.equal(hC.grants()[0][1].kind, 'greeting');
});

test('runtime: 活动上报 ≥1s 节流、焦点变值沿去重、bridge 提交喂拍白名单收口', () => {
  const h = makeHarness({});
  h.awake();
  const acts0 = h.R.engineSnapshot().engine.presence;
  assert.ok(acts0.lastActivityAgoMs !== null, '活动已入引擎（快照口径）');
  h.R.onBridgeActivity({ kind: 'input' });   // 同秒同类：节流
  h.t += 500;
  h.R.onBridgeActivity({ kind: 'input' });
  h.t += 600;
  h.R.onBridgeActivity({ kind: 'input' });   // >1s：通过
  h.R.onBridgeFocus({ focused: true, visible: true });   // 同签名：去重
  h.R.onBridgeSubmittedMeta({});   // 无 id：不上报
  h.R.onBridgeSubmittedMeta({ messageId: 123, memeId: null });   // 非字符串 id：白名单外剥除
  h.R.onBridgeSleepIntent({ petKey: 'native:g', intent: 'manual', on: true });
  const snap = h.R.engineSnapshot().engine;
  assert.equal(snap.sleep['native:g'].intent, 'manual');
  assert.equal(snap.sleep['native:g'].phase, 'enter');
  h.R.onBridgeSleepPhase({ petKey: 'native:g', phase: 'loop' });
  assert.equal(h.R.engineSnapshot().engine.sleep['native:g'].phase, 'loop');
  assert.equal(h.R.engineSnapshot().engine.candidates.length, 0, '无效 submitted.meta 不产生候选');
});

test('runtime: autoStart 组装引擎并完成握手；phaseOfStats/scanSubmitted 便捷件语义正确', async () => {
  const h = { t: 100000, wall: 1700000000000 };
  const FixedDate = class extends Date { };
  FixedDate.now = () => h.wall;
  const sandbox = { JSON, Object, Array, Number, String, Boolean, Date: FixedDate, Math, RegExp, Error, Promise, isNaN, isFinite, parseInt };
  vm.createContext(sandbox);
  vm.runInContext(CORE + '\n' + RUNTIME, sandbox, { filename: '05-pet-companion.js' });
  const cfg = makeCfg();
  const client = makeClientStub({});
  client.viewData = cfg;
  const mismatch = [];
  sandbox.ZU_PC4_RUNTIME.autoStart({
    core: sandbox.ZU_PC4_CORE, client,
    now: () => h.t, wall: () => h.wall, lang: 'zh',
    cfgProvider: () => client.viewData,
    onProtocolMismatch: (info) => mismatch.push(info),
  });
  await flush();
  const R = sandbox.ZU_PC4_RUNTIME;
  assert.equal(R.engineSnapshot().active, true, 'autoStart 后握手完成即激活');
  assert.deepEqual(clone(mismatch), []);
  assert.deepEqual(R.phaseOfStats(null), 'idle');
  assert.deepEqual(R.phaseOfStats({ complete: true, state: 'completedSuccess' }), 'success');
  assert.deepEqual(R.phaseOfStats({ complete: true, state: 'completedInterrupted' }), 'cancelled');
  assert.deepEqual(R.phaseOfStats({ complete: true, state: 'failed' }), 'error');
  assert.deepEqual(R.phaseOfStats({ isCompact: true }), 'compacting');
  assert.deepEqual(R.phaseOfStats({ runningTool: { status: 'pendingApproval' } }), 'waiting');
  assert.deepEqual(R.phaseOfStats({ runningTool: { name: 'Agent' } }), 'subagent');
  assert.deepEqual(R.phaseOfStats({ runningTool: { name: 'Bash' } }), 'tool');
  assert.deepEqual(R.phaseOfStats({ phase: 'writing' }), 'typing');
  assert.deepEqual(R.phaseOfStats({ phase: 'tool' }), 'tool');
  assert.deepEqual(R.phaseOfStats({ phase: 'thinking' }), 'thinking');
  // scanSubmitted：首帧记账不喂；consent 门；非活跃轮只记账
  const handle = {};
  const classify = () => ({ topicId: 'code', memeId: '' });
  cfg.privacy.localTaskText = false;
  R.scanSubmitted(handle, [
    { rowId: 'r1', kind: 'userInput', origin: 'realUser', turnId: 't1', text: 'LEAK' },
  ], 't1', classify);
  assert.deepEqual(Object.keys(handle.pc4SubSeen), ['r1'], 'consent=false 也记账（但读不到分类）');
  cfg.privacy.localTaskText = true;
  R.scanSubmitted(handle, [
    { rowId: 'r2', kind: 'userInput', origin: 'realUser', turnId: 't1', text: 'LEAK-r2' },
    { rowId: 'r3', kind: 'assistantText', origin: 'realUser', turnId: 't1', text: 'LEAK-r3' },
  ], 't1', classify);
  assert.deepEqual(client.calls.filter((c) => c[0] !== 'handshake'), [], '无梗别（memeId 空）不产生 grant 之外的副作用；首帧外正常喂');
  assert.equal(handle.pc4SubSeen.r2, true);
  assert.equal(handle.pc4SubSeen.r3, undefined, '非 userInput 行不记账');
  // 断言 scanSubmitted 只喂 id：带 memeId 的行触发 onBridgeSubmittedMeta → 引擎候选，载荷无原文
  client.viewData = null;
  R.onBridgeSubmittedMeta({ messageId: 'x', memeId: 'kyun', topicId: 'code', text: 'LEAK-x' });
  assert.equal(JSON.stringify(client.calls).indexOf('LEAK-x'), -1, '门面白名单收口：原文不出去');
});

test('runtime: grant/ack 身份回退链——pres 方法缺席回退 rt.identity（桥喂入），过协调器 focus_stale 门；pres 方法存在则优先', async () => {
  // A) 无 pres 方法（现网表现层形状）：回退 rt.identity；协调器 handleGrant/handleAck 同款字段对账放行
  const h = makeHarness({ client: { grantReply: null } });
  h.R.setFocusIdentity({ windowKey: 'wk-main', focusGeneration: 7, stageGeneration: 3 });   // 桥激活沿喂入
  h.client.pc4Grant = function (payload, done) {   // 协调器 focus_stale/stage_stale 门镜像：逐字段对账
    this.calls.push(['grant', payload]); this.payloads.push(JSON.parse(JSON.stringify(payload)));
    const ok = payload.windowKey === 'wk-main' && payload.focusGeneration === 7 && payload.stageGeneration === 5;
    done(ok ? { ok: true, grantId: 'g1', expiresAt: 1 } : { ok: false, error: 'focus_stale' });
  };
  h.client.staleAcks = [];
  h.client.pc4Ack = function (payload) {   // 协调器 handleAck 焦点代际对账镜像
    this.calls.push(['ack', payload]); this.payloads.push(JSON.parse(JSON.stringify(payload)));
    if (payload.focusGeneration !== 7 || payload.stageGeneration !== 5) this.staleAcks.push(JSON.parse(JSON.stringify(payload)));
  };
  // 真实顺序：roster 喂入按桥计数推进 identity.stageGeneration（3→5），焦点镜像与 grant/ack 载荷同源对账
  h.R.onBridgeRoster({ keys: ['native:g'], primaryKey: 'native:g', stageGeneration: 5 });
  h.R.onBridgeFocus({ focused: true, visible: true });
  h.R.onBridgeActivity({ kind: 'input' });
  const focusEvt = h.client.calls.filter((c) => c[0] === 'event' && c[1].type === 'window.focus').map((c) => c[1]);
  assert.deepEqual(focusEvt.map((e) => [e.windowKey, e.focusGeneration]), [['wk-main', 7]], '焦点镜像上报与 identity 同源（协调器 lastFocus 记账源）');
  h.feed('s1', 't1', 'thinking', { seq: 1 });
  h.t += 60000;
  h.tick();
  assert.equal(h.grants().length, 1, 'identity 回退使 grant 过 focus_stale 门（修复前恒 null 被拒）');
  assert.deepEqual([h.grants()[0][1].focusGeneration, h.grants()[0][1].stageGeneration], [7, 5]);
  await flush();
  h.pres.resolveShow(0, 'displayed');
  await flush();
  assert.deepEqual([h.acks()[0][1].focusGeneration, h.acks()[0][1].stageGeneration], [7, 5], 'ack 载荷同款回退（stageGeneration 已被 roster 喂入推进）');
  assert.deepEqual(h.client.staleAcks, [], 'ack 焦点代际对账无 focus_stale');
  // B) pres 方法存在：优先于 identity
  const h2 = makeHarness({ client: { grantReply: null } });
  h2.R.setFocusIdentity({ windowKey: 'wk2', focusGeneration: 7, stageGeneration: 3 });
  h2.pres.focusGeneration = () => 11;
  h2.pres.stageGeneration = () => 13;
  h2.awake();
  h2.feed('s1', 't1', 'thinking', { seq: 1 });
  h2.t += 60000;
  h2.tick();
  const g2 = h2.grants()[0][1];
  assert.deepEqual([g2.focusGeneration, g2.stageGeneration], [11, 13], 'pres 方法存在优先于 identity');
});

test('runtime: pc4-sleep 推送消费——intents 归一成引擎 sleep.intent（manual 睡/醒、非 manual 归 auto、无效元素跳过）', () => {
  const h = makeHarness({});
  const push = (intents) => h.client.subs[0]({ kind: 'pc4-sleep', intents });
  push([{ petKey: 'native:g', intent: 'manual', on: true, epoch: 3 }]);
  let snap = h.R.engineSnapshot().engine;
  assert.equal(snap.sleep['native:g'].intent, 'manual');
  assert.equal(snap.sleep['native:g'].phase, 'enter', 'manual on：awake→enter 睡着');
  push([{ petKey: 'native:g', intent: 'sleep', on: true, epoch: 2 }]);   // 协调器意图词（sleep/wake/doze）不在引擎词表：归 auto
  snap = h.R.engineSnapshot().engine;
  assert.equal(snap.sleep['native:g'].intent, 'auto', '非 manual 归 auto（引擎词表 manual|auto）');
  push([{ petKey: 'native:g', intent: 'manual', on: false, epoch: 4 }]);
  snap = h.R.engineSnapshot().engine;
  assert.equal(snap.sleep['native:g'].phase, 'exit', 'manual off：显式唤醒下场');
  push([null, {}, { intent: 'manual', on: true }, { petKey: '', intent: 'manual', on: true }]);   // 无 petKey 元素一律跳过
  snap = h.R.engineSnapshot().engine;
  assert.equal(snap.sleep['native:g'].intent, 'manual', '无效元素不回改既有记账');
});

test('runtime: pc4-evt config.changed 收编——引擎收到归一 config.changed（revision/changedPaths 不透传），未知类型仍忽略', () => {
  const h = makeHarness({});
  const seen = [];
  const origOnEvent = h.engine.onEvent;
  h.engine.onEvent = function () { const evt = arguments[0]; seen.push(evt && evt.type); return origOnEvent.apply(this, arguments); };
  h.client.subs[0]({ kind: 'pc4-evt', event: { type: 'config.changed', revision: 4, changedPaths: ['companion.workMode'] } });
  assert.deepEqual(clone(seen), ['config.changed'], 'config.changed 白名单收编进引擎');
  h.client.subs[0]({ kind: 'pc4-evt', event: { type: 'mystery' } });
  h.client.subs[0]({ kind: 'pc4-sleep' });   // 无 intents 数组：整体忽略
  assert.equal(seen.length, 1, '未知类型/畸形帧仍忽略');
});
