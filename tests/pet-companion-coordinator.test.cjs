'use strict';
/* pet-companion-coordinator.test.cjs（PC4 V2 · A02'）——src/pet/10-companion-coordinator.cjs 回归
 * + 06-service.cjs pc4 前缀接线。对应工作包 tests/matrix.csv：T018（冷/热协议不一致 →
 * protocol_mismatch + restartRequired，D17）、T020（work 最短窗口/冷却记账）、T047（DND 夜段墙钟）、
 * T072（关怀共享冷却）、T136（跨窗授予最多一个有效 grant）、T137（ACK 幂等）、T138（ACK 丢失
 * 保守锁 = grantTtl + 该类最短冷却）、T140（stageGeneration 变拒绝旧 grant）；契约 D04/D05/
 * D14/D15/D16/D17（CONTRACT_LOCK §1/§5/§7 + host-events.json grant 规则）。
 * 纪律：假时钟注入 now（本地墙钟用 Date(y,m,d,h) 构造，跨时区确定）、rng 固定序列、依赖全注入
 * 桩（store/focusWindow/notifySource/petPush），零真实 ~/.zcode、零网络、零定时器；
 * goal verified 判定按 audit-host-signals 口径（complete→verified、budget_limited→paused，
 * DB CHECK 死分支 status=="verified" 不继承）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadPetLibrary } = require('./helpers/pet_load.cjs');

const pet = loadPetLibrary({ slices: ['00-parse.cjs', '04-store.cjs', '05-config.cjs', '08-companion-config.cjs', '09-companion-store.cjs', '10-companion-coordinator.cjs'] });

/* 固定本地墙钟（正午 = 无 DND；23:30 = 夜段内），跨时区确定。 */
const DAY = new Date(2026, 5, 15, 12, 0, 0).getTime();
const NIGHT = new Date(2026, 5, 15, 23, 30, 0).getTime();

const ALL_PC4_ACTIONS = [
  'pet-lib-pc4-get', 'pet-lib-pc4-patch', 'pet-lib-pc4-sleep', 'pet-lib-pc4-grant', 'pet-lib-pc4-ack',
  'pet-lib-pc4-event', 'pet-lib-pc4-state',
  'pet-lib-pc4-weather-get', 'pet-lib-pc4-weather-search', 'pet-lib-pc4-weather-select',
  'pet-lib-pc4-weather-refresh', 'pet-lib-pc4-weather-cancel',
  'pet-lib-pc4-chat-history', 'pet-lib-pc4-chat-send', 'pet-lib-pc4-chat-cancel',
  'pet-lib-pc4-chat-delete', 'pet-lib-pc4-chat-models',
];

function makeClock(t0) {
  let t = t0;
  return {
    now: () => t,
    advance: (ms) => { t += ms; return t; },
    set: (v) => { t = v; return t; },
    get: () => t,
  };
}

function fakeStore(docOver) {
  const doc = pet.pc4Defaults();
  if (docOver) {
    const parts = Array.isArray(docOver) ? docOver : [docOver];
    for (const p of parts) {
      for (const k of Object.keys(p)) doc[k] = Object.assign(doc[k] && typeof doc[k] === 'object' ? doc[k] : {}, p[k]);
    }
  }
  return { revision: 0, doc, peek() { return { revision: this.revision, doc: this.doc }; }, get() { return this.peek(); } };
}

function makeCoord(opts) {
  const o = opts || {};
  const clock = o.clock || makeClock(DAY);
  let rngSeq = o.rng || [0.5];
  let rngIdx = 0;
  const pushes = [];
  const coord = pet.pc4CreateCoordinator({
    store: o.store || fakeStore(o.doc),
    now: clock.now,
    log: function () { },
    focusWindow: o.noFocus ? null : (o.focusWindow || (() => 'focused')),
    notifySource: o.notifySource || null,
    petPush: o.noPush ? null : (frame) => { pushes.push(JSON.parse(JSON.stringify(frame))); return Promise.resolve(true); },
    rng: () => rngSeq[rngIdx++ % rngSeq.length],
  });
  let seq = 0;
  async function call(action, payload, proto) {
    let reply = null;
    const req = Object.assign({ action, requestId: 'r-' + (++seq) }, payload || {});
    if (proto !== 'omit') req.protocol = proto === undefined ? 2 : proto;   // 'omit' = 不带 protocol 字段
    const p = coord.pc4Handle(action, req, { id: 7 }, (r) => { reply = r; });
    if (p && typeof p.then === 'function') await p;
    return reply;
  }
  async function seedGrantEnv(focusGen, stageGen) {
    await call('pet-lib-pc4-event', { event: { type: 'window.focus', windowKey: 'w1', focusGeneration: focusGen === undefined ? 5 : focusGen, focused: true, visible: true } });
    await call('pet-lib-pc4-event', { event: { type: 'roster.changed', keys: ['native:g'], primaryKey: 'native:g', stageGeneration: stageGen === undefined ? 3 : stageGen } });
  }
  function grantReq(kind, over) {
    return Object.assign({ kind, windowKey: 'w1', focusGeneration: 5, stageGeneration: 3, configRevision: 0, actorKey: 'native:g' }, over || {});
  }
  return { coord, clock, pushes, call, seedGrantEnv, grantReq };
}

/* ---------- 协议握手（D17/T018） ---------- */

test('pc4 coord: 协议握手——全部 17 action protocol≠2 一律 protocol_mismatch+restartRequired，不半兼容', async () => {
  const h = makeCoord();
  for (const action of ALL_PC4_ACTIONS) {
    const bad = await h.call(action, {}, 1);
    assert.deepEqual([bad.ok, bad.error, bad.restartRequired], [false, 'protocol_mismatch', true], action);
    assert.equal(bad.protocol, 2, '回执仍带 protocol:2 — ' + action);
    const missing = await h.call(action, {}, 'omit');
    assert.equal(missing.error, 'protocol_mismatch', action + ' 缺 protocol 同拒');
  }
  const bogus = await h.call('pet-lib-pc4-bogus', {});
  assert.deepEqual([bogus.ok, bogus.error, bogus.kind], [false, 'unsupported', 'unsupported'], '未知 pc4 action unsupported');
});

test('pc4 coord: 核心动作键集白名单（多余键 invalid；weather/chat 透传给后置分片）', async () => {
  const h = makeCoord();
  const extra = await h.call('pet-lib-pc4-get', { sneaky: 1 });
  assert.deepEqual([extra.ok, extra.error], [false, 'invalid'], '核心动作多余键拒');
  const weather = await h.call('pet-lib-pc4-weather-get', { consent: true, city: null });
  assert.deepEqual([weather.ok, weather.error, weather.restartRequired], [false, 'unavailable', false], 'weather 键透传、缺席 unavailable 且不要求重启');
});

/* ---------- get / patch / state / appSessionId ---------- */

test('pc4 coord: get/patch/state——渲染端视图无坐标、conflict 附裁剪 doc、config.changed 推送、appSessionId 跨实例（热换）保留', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc4-coord-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { } });
  const store = pet.pc4CreateStore({ root: dir, now: () => DAY, log: function () { } });
  const h = makeCoord({ store: store, clock: makeClock(DAY) });
  const sidRe = /^[a-z0-9]{12}-[0-9a-z]+$/;

  const st0 = await h.call('pet-lib-pc4-state');
  assert.equal(st0.ok, true);
  assert.equal(st0.protocol, 2);
  assert.equal(st0.configRevision, 0);
  assert.equal(st0.focusGeneration, 0);
  assert.equal(st0.paused, false);
  assert.match(st0.appSessionId, sidRe, 'appSessionId = rng 12 字符 + 首次 now base36');

  const got = await h.call('pet-lib-pc4-get');
  assert.equal(got.ok, true);
  assert.equal(got.revision, 0);
  assert.deepEqual(got.caps, { protocol: 2, schemaVersion: 2, focusTracked: true, grants: true, sleepSync: true, eventIngest: true });
  assert.ok(fs.existsSync(path.join(dir, 'companion-config-v2.json')), 'pc4-get 允许首建');
  const coordB = pet.pc4CreateCoordinator({ store: store, now: () => DAY, rng: () => 0.9 });
  const gotB = await new Promise((resolve) => coordB.pc4Handle('pet-lib-pc4-state', { action: 'pet-lib-pc4-state', requestId: 'x', protocol: 2 }, { id: 8 }, resolve));
  assert.equal(gotB.appSessionId, st0.appSessionId, '热换（新工厂实例）经 globalThis 保留同一 appSessionId');

  const patched = await h.call('pet-lib-pc4-patch', { expectedRevision: 0, patch: { 'companion.idleMode': 'off' } });
  assert.equal(patched.ok, true);
  assert.equal(patched.revision, 1);
  assert.equal(patched.doc.companion.idleMode, 'off');
  const cfgPush = h.pushes.filter((f) => f.kind === 'pc4-evt' && f.event.type === 'config.changed').pop();
  assert.ok(cfgPush, 'revision bump 推 config.changed');
  assert.deepEqual(cfgPush.event.changedPaths, ['companion.idleMode']);

  const conflict = await h.call('pet-lib-pc4-patch', { expectedRevision: 0, patch: { 'companion.customMin': 30 } });
  assert.deepEqual([conflict.ok, conflict.error], [false, 'revision_conflict']);
  assert.equal(conflict.doc.companion.idleMode, 'off', 'conflict 附权威 doc');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'companion-config-v2.json'), 'utf8')).companion.customMin, 8, 'conflict 不落盘');

  /* 坐标只存主进程：直接落一份带坐标的权威文档，get/patch 回执都不得出现坐标。 */
  const auth = JSON.parse(fs.readFileSync(path.join(dir, 'companion-config-v2.json'), 'utf8'));
  auth.environment.weather.city = { placeId: 'p1', city: '杭州', admin1: '浙江', countryCode: 'CN', latitude: 30.2, longitude: 120.1 };
  fs.writeFileSync(path.join(dir, 'companion-config-v2.json'), JSON.stringify(auth, null, 2) + '\n', 'utf8');
  const got2 = await h.call('pet-lib-pc4-get');
  assert.equal(got2.doc.environment.weather.city.placeId, 'p1');
  assert.equal('latitude' in got2.doc.environment.weather.city, false, 'get 视图无 latitude');
  const conflict2 = await h.call('pet-lib-pc4-patch', { expectedRevision: 99, patch: { 'companion.customMin': 30 } });
  assert.equal('latitude' in (conflict2.doc ? conflict2.doc.environment.weather.city : {}), false, 'conflict 视图无 latitude');
  const st1 = await h.call('pet-lib-pc4-state');
  assert.equal(st1.configRevision, 1, 'state 带当前 configRevision');
});

/* ---------- grant 单权威 / 冷却 / globalAutoGap（T136/T020） ---------- */

test('pc4 coord: 单 grant 权威（任一在途租约拒新 grant）+ displayed 记账冷却 + globalAutoGap 8s', async () => {
  const h = makeCoord();
  await h.seedGrantEnv();
  const g1 = await h.call('pet-lib-pc4-grant', h.grantReq('work'));
  assert.equal(g1.ok, true);
  assert.equal(g1.kind, 'work');
  assert.equal(g1.expiresAt, DAY + 2000, '租约 2s');
  assert.equal(g1.candidateId, 'r-3', '渲染端 requestId 作为 candidateId 原样回填');
  assert.match(g1.grantId, /^g-[0-9a-z]+-[0-9a-z]+$/, 'grantId = rng 段 + 进程内单调序号（弱熵源也不碰撞）');

  const g2 = await h.call('pet-lib-pc4-grant', h.grantReq('idle'));
  assert.deepEqual([g2.ok, g2.reason], [false, 'grant_pending'], '第二个 pending grant 被拒（autoGrantPerApp=1）');

  const ack1 = await h.call('pet-lib-pc4-ack', { grantId: g1.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  assert.deepEqual([ack1.ok, ack1.duplicate], [true, false]);

  const g3 = await h.call('pet-lib-pc4-grant', h.grantReq('idle'));
  assert.deepEqual([g3.ok, g3.reason], [false, 'gap'], 'displayed 后 8s 内其它类也拒（globalAutoGap 以 ack 时间记账）');
  h.clock.advance(7000);   // t = DAY+7000
  const g4 = await h.call('pet-lib-pc4-grant', h.grantReq('idle'));
  assert.deepEqual([g4.ok, g4.reason], [false, 'gap']);
  h.clock.advance(1000);   // t = DAY+8000，gap 解除
  const g5 = await h.call('pet-lib-pc4-grant', h.grantReq('idle'));
  assert.equal(g5.ok, true, 'gap 8s 过后其它类放行');
  const ack5 = await h.call('pet-lib-pc4-ack', { grantId: g5.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  assert.equal(ack5.ok, true);
  h.clock.advance(100);    // t = DAY+8100
  const g6 = await h.call('pet-lib-pc4-grant', h.grantReq('work'));
  assert.deepEqual([g6.ok, g6.reason], [false, 'cooldown'], 'work 冷却（chatty 窗下限 15s，自首个 displayed 起算）未过');
  const g7 = await h.call('pet-lib-pc4-grant', h.grantReq('meme'));
  assert.deepEqual([g7.ok, g7.reason], [false, 'gap'], '第二次 displayed 重置 globalAutoGap');
  h.clock.advance(7900);   // t = DAY+16000
  const g8 = await h.call('pet-lib-pc4-grant', h.grantReq('work'));
  assert.equal(g8.ok, true, 'work 15s 冷却与 gap 均已过');
});

test('pc4 coord: displayed 冷却同类拒——idle 用 lively 下限 180s（T020/T072 同口径）', async () => {
  const h = makeCoord();
  await h.seedGrantEnv();
  const g1 = await h.call('pet-lib-pc4-grant', h.grantReq('idle'));
  assert.equal(g1.ok, true);
  await h.call('pet-lib-pc4-ack', { grantId: g1.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  h.clock.advance(8000 + 1);   // 过 gap 但远未过 idle 180s
  const g2 = await h.call('pet-lib-pc4-grant', h.grantReq('idle'));
  assert.deepEqual([g2.ok, g2.reason], [false, 'cooldown']);
  h.clock.advance(180000);     // t0+188001 > 180000 冷却过
  const g3 = await h.call('pet-lib-pc4-grant', h.grantReq('idle'));
  assert.equal(g3.ok, true, 'idle 180s 冷却过后放行');
});

/* ---------- P8 接线收口回归（R7 探针 [G1][E1][E2] 场景） ---------- */

test('pc4 coord: grant wire 形状带 meta（runtime 生产载荷）过键门；白名单外键仍 invalid（[G1] 回归）', async () => {
  const h = makeCoord();
  await h.seedGrantEnv();
  /* runtime.js doSpeakRequest 生产载荷逐键复刻（含 meta: e.meta || {}，其余同 grantReq 基础字段）。 */
  const g = await h.call('pet-lib-pc4-grant', Object.assign(h.grantReq('work'), {
    candidateId: 'rid-1', actorKey: 'native:g', semanticId: 'work', meta: { requestId: 'rid-1' },
    generation: 1, sid: null, turnId: null,
  }));
  assert.equal(g.ok, true, 'grant 带 meta 键不再被键门 invalid 拒收');
  assert.equal(g.kind, 'work');
  const sneaky = await h.call('pet-lib-pc4-grant', h.grantReq('idle', { sneaky: 1 }));
  assert.deepEqual([sneaky.ok, sneaky.error], [false, 'invalid'], 'meta 收编不放宽白名单：未知键仍 invalid');
});

test('pc4 coord: pc4-event 平铺形（runtime 生产现状）归一受理——镜像落地并放行 grant；包裹形维持通过（[E1]/[E2] 回归）', async () => {
  const h = makeCoord();
  /* 平铺形：runtime onBridgeFocus/onBridgeRoster 生产载荷逐键复刻（无 event 包裹）。 */
  const f1 = await h.call('pet-lib-pc4-event', { type: 'window.focus', windowKey: 'w1', focusGeneration: 5, focused: true, visible: true });
  assert.deepEqual([f1.ok, f1.focusGeneration], [true, 5]);
  const f2 = await h.call('pet-lib-pc4-event', { type: 'roster.changed', keys: ['native:g'], primaryKey: 'native:g', stageGeneration: 3 });
  assert.deepEqual([f2.ok, f2.roster.primaryKey, f2.roster.stageGeneration], [true, 'native:g', 3]);
  const st = h.coord._internals.state();
  assert.deepEqual(
    [st.lastFocus.windowKey, st.lastFocus.focusGeneration, st.lastFocus.focused, st.lastFocus.visible],
    ['w1', 5, true, true], '平铺形镜像落地 lastFocus（[E1] 曾全灭）');
  assert.deepEqual([st.roster.keys, st.roster.primaryKey, st.roster.stageGeneration], [['native:g'], 'native:g', 3], '平铺形镜像落地 roster');
  const g = await h.call('pet-lib-pc4-grant', Object.assign(h.grantReq('work'), {
    candidateId: 'rid-2', actorKey: 'native:g', semanticId: 'work', meta: {}, generation: 1, sid: null, turnId: null,
  }));
  assert.equal(g.ok, true, '平铺镜像 + 带 meta grant 全链通（[G1]+[E1] 组合回归）');

  /* 包裹形维持通过（[E2]）：代际推进照常记账。 */
  const w1 = await h.call('pet-lib-pc4-event', { event: { type: 'window.focus', windowKey: 'w1', focusGeneration: 6, focused: false, visible: true } });
  assert.deepEqual([w1.ok, w1.focusGeneration], [true, 6]);
  assert.equal(h.coord._internals.state().lastFocus.focused, false, '包裹形镜像照常落地');
  const w2 = await h.call('pet-lib-pc4-event', { event: { type: 'pause', paused: true } });
  assert.deepEqual([w2.ok, w2.paused], [true, true]);
  await h.call('pet-lib-pc4-event', { event: { type: 'pause', paused: false } });

  /* fail-closed 不变：平铺白名单外键仍拒；过键门不等于过类型表（boot-greet-done 平铺仍 invalid，
   * runtime 侧静默死信语义不变）；event 与 type 并存时显式包裹形优先。 */
  const extra = await h.call('pet-lib-pc4-event', { type: 'window.focus', windowKey: 'w1', focusGeneration: 7, focused: true, visible: true, sneaky: 1 });
  assert.deepEqual([extra.ok, extra.error], [false, 'invalid'], '平铺形白名单外键仍拒');
  const greet = await h.call('pet-lib-pc4-event', { type: 'boot-greet-done' });
  assert.deepEqual([greet.ok, greet.error], [false, 'invalid'], '键集收编不扩类型表：boot-greet-done 仍 invalid');
  const both = await h.call('pet-lib-pc4-event', { event: { type: 'window.focus', windowKey: 'w1', focusGeneration: 8, focused: true, visible: true }, type: 'roster.changed', keys: [], primaryKey: null, stageGeneration: 9 });
  assert.deepEqual([both.ok, both.focusGeneration], [true, 8], 'event 与 type 并存时包裹形优先');
  assert.equal(h.coord._internals.state().roster.stageGeneration, 3, '并存时平铺键被忽略');
});

test('pc4 coord: kindMinCooldown 按 PC4_CD_BASE 基类映射——terminal→work 15s、greeting→idle 180s、care 子类→900s、meme/dream→30s，逐类 ±1ms 边界', async () => {
  const cases = [
    { kind: 'terminal', min: 15000 },   // →work 档
    { kind: 'greeting', min: 180000 },  // →idle 档
    { kind: 'sedentary', min: 900000 }, // →care 档（子类）
    { kind: 'meme', min: 30000 },
    { kind: 'dream', min: 30000 },      // dream 独立基类、无冻结独立值，维持 30s 档
  ];
  for (const c of cases) {
    const h = makeCoord();
    await h.seedGrantEnv();
    const g1 = await h.call('pet-lib-pc4-grant', h.grantReq(c.kind));
    assert.equal(g1.ok, true, c.kind);
    await h.call('pet-lib-pc4-ack', { grantId: g1.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
    h.clock.advance(8000);   // 恰过 globalAutoGap，此后拦截只剩基类最短冷却
    const early = await h.call('pet-lib-pc4-grant', h.grantReq(c.kind));
    assert.deepEqual([early.ok, early.reason], [false, 'cooldown'], c.kind + ' 冷却期内拒');
    h.clock.advance(c.min - 8000 - 1);   // displayed 后 min-1ms
    const edge = await h.call('pet-lib-pc4-grant', h.grantReq(c.kind));
    assert.deepEqual([edge.ok, edge.reason], [false, 'cooldown'], c.kind + ' min-1ms 边界仍拒');
    h.clock.advance(1);                  // 恰在 min ms
    const ok = await h.call('pet-lib-pc4-grant', h.grantReq(c.kind));
    assert.equal(ok.ok, true, c.kind + ' 恰在 ' + c.min + 'ms 放行');
    h.coord.dispose();
  }
  /* 基类共享账本：sedentary displayed 后同基类 lateNight 同吃 care 档 900s（时长随基类，不只桶共享）。 */
  const h2 = makeCoord();
  await h2.seedGrantEnv();
  const g2 = await h2.call('pet-lib-pc4-grant', h2.grantReq('sedentary'));
  await h2.call('pet-lib-pc4-ack', { grantId: g2.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  h2.clock.advance(8000);
  const late = await h2.call('pet-lib-pc4-grant', h2.grantReq('lateNight'));
  assert.deepEqual([late.ok, late.reason], [false, 'cooldown'], 'care 子类 displayed 记 900s（修复前误记 30s）');
});

/* ---------- ack 幂等 / dropped / 丢 ack 保守锁（T137/T138） ---------- */

test('pc4 coord: ack 幂等——重复 displayed 不二次记账（冷却起点不后移）', async () => {
  const h = makeCoord();
  await h.seedGrantEnv();
  const g1 = await h.call('pet-lib-pc4-grant', h.grantReq('work'));
  await h.call('pet-lib-pc4-ack', { grantId: g1.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  h.clock.advance(10000);
  const dup = await h.call('pet-lib-pc4-ack', { grantId: g1.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  assert.deepEqual([dup.ok, dup.duplicate], [true, true], '同 grantId 重复 ack 幂等');
  h.clock.advance(5000);   // t = t0+15000：若重复 ack 记账，冷却会到 t0+25000
  const g2 = await h.call('pet-lib-pc4-grant', h.grantReq('work'));
  assert.equal(g2.ok, true, '冷却起点仍是首个 displayed ack 时刻');
});

test('pc4 coord: dropped ack 保守锁 = grantTtl 2s + 该类最短冷却（防紧循环）', async () => {
  const h = makeCoord();
  await h.seedGrantEnv();
  const g1 = await h.call('pet-lib-pc4-grant', h.grantReq('work'));
  h.clock.advance(500);
  const ack = await h.call('pet-lib-pc4-ack', { grantId: g1.grantId, result: 'dropped', focusGeneration: 5, stageGeneration: 3 });
  assert.deepEqual([ack.ok, ack.result], [true, 'dropped']);
  h.clock.advance(1000);   // t = t0+1500 < 500+2000+15000
  const g2 = await h.call('pet-lib-pc4-grant', h.grantReq('work'));
  assert.deepEqual([g2.ok, g2.reason], [false, 'cooldown'], '保守锁期内拒');
  h.clock.advance(16000);   // t = t0+17500 = ack 时刻 + grantTtl 2s + work 最短冷却 15s
  const g3 = await h.call('pet-lib-pc4-grant', h.grantReq('work'));
  assert.equal(g3.ok, true, '保守锁恰好 grantTtl+最短冷却后解除');
});

test('pc4 coord: 丢 ack（租约过期无人 ack）→ 惰性 sweep 记保守锁 2s+最短冷却（T138）', async () => {
  const h = makeCoord();
  await h.seedGrantEnv();
  const g1 = await h.call('pet-lib-pc4-grant', h.grantReq('meme'));
  assert.equal(g1.ok, true);
  h.clock.advance(3000);   // 租约 2s 已过期，无人 ack
  const st = await h.call('pet-lib-pc4-state');   // 任意调用触发惰性 sweep
  assert.equal(st.ok, true);
  assert.equal(h.coord._internals.leases.size, 0, '过期租约被 sweep');
  const g2 = await h.call('pet-lib-pc4-grant', h.grantReq('meme'));
  assert.deepEqual([g2.ok, g2.reason], [false, 'cooldown'], '保守锁期内拒（2s+30s，自 sweep 时点）');
  h.clock.advance(2000 + 30000);
  const g3 = await h.call('pet-lib-pc4-grant', h.grantReq('meme'));
  assert.equal(g3.ok, true, '保守锁 = grantTtl + meme 30s 后解除');
  const late = await h.call('pet-lib-pc4-ack', { grantId: 'g-nonexistent', result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  assert.deepEqual([late.ok, late.error], [false, 'not_found'], '未知/已被 sweep 的 grantId ack → not_found');
});

/* ---------- sender scope 复查（fail-closed）与租约防御帽（T140） ---------- */

test('pc4 coord: sender scope 复查——焦点/舞台/配置代际不符与缺席逐一拒（fail-closed）', async () => {
  const h = makeCoord({ noFocus: true });
  await h.seedGrantEnv();
  const caps = await h.call('pet-lib-pc4-grant', h.grantReq('work'));
  assert.deepEqual([caps.ok, caps.reason], [false, 'caps'], 'focusWindow 缺席 = grants 能力 false');

  const h2 = makeCoord();
  const before = await h2.call('pet-lib-pc4-grant', h2.grantReq('work'));
  assert.deepEqual([before.ok, before.reason], [false, 'no_focus'], '无 window.focus 记账 → no_focus');
  await h2.seedGrantEnv(5, 3);
  /* 代际不符检查放在首个 grant 之前（在途租约会先以 grant_pending 拦截）。 */
  const staleFocus = await h2.call('pet-lib-pc4-grant', h2.grantReq('work', { focusGeneration: 4 }));
  assert.deepEqual([staleFocus.ok, staleFocus.reason], [false, 'focus_stale']);
  const staleStage = await h2.call('pet-lib-pc4-grant', h2.grantReq('work', { stageGeneration: 9 }));
  assert.deepEqual([staleStage.ok, staleStage.reason], [false, 'stage_stale'], 'T140：舞台代际变拒绝旧 grant');
  const staleCfg = await h2.call('pet-lib-pc4-grant', h2.grantReq('work', { configRevision: 3 }));
  assert.deepEqual([staleCfg.ok, staleCfg.reason], [false, 'config_stale']);
  const wrongWin = await h2.call('pet-lib-pc4-grant', h2.grantReq('work', { windowKey: 'w2' }));
  assert.deepEqual([wrongWin.ok, wrongWin.reason], [false, 'focus_stale'], 'windowKey 与记账不一致拒');
  const ok = await h2.call('pet-lib-pc4-grant', h2.grantReq('work'));
  assert.equal(ok.ok, true, '全部代际一致才放行');
  const acked = await h2.call('pet-lib-pc4-ack', { grantId: ok.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  assert.equal(acked.ok, true);
  h2.clock.advance(16000);   // 过 work 冷却与 globalAutoGap，排除冷却路径干扰
  const blurred = await h2.call('pet-lib-pc4-event', { event: { type: 'window.focus', windowKey: 'w1', focusGeneration: 6, focused: false, visible: true } });
  assert.equal(blurred.ok, true);
  const notFocused = await h2.call('pet-lib-pc4-grant', h2.grantReq('work', { focusGeneration: 6 }));
  assert.deepEqual([notFocused.ok, notFocused.reason], [false, 'not_focused'], '失焦记账后拒（旧窗撤下，B 不双发）');
});

test('pc4 coord: 租约表 ≤8 防御帽（white-box 注入 8 条在途 → 第 9 个候选 lease_full）', async () => {
  const h = makeCoord();
  await h.seedGrantEnv();
  for (let i = 0; i < 8; i++) {
    h.coord._internals._addLease({ grantId: 'g-x' + i, candidateId: 'c' + i, kind: 'work', windowKey: 'w1', focusGeneration: 5, actorKey: 'native:g', sid: null, turnId: null, expiresAt: DAY + 60000 });
  }
  const g = await h.call('pet-lib-pc4-grant', h.grantReq('idle'));
  assert.deepEqual([g.ok, g.reason], [false, 'lease_full'], 'maxima.pendingCandidates=8 防御帽');
});

/* ---------- DND 夜段 / lateNight 例外 / pause 优先（T047/T072） ---------- */

test('pc4 coord: DND 夜段 [23:00,06:00) 拦截；lateNight 例外每夜 key 一次且遵守关怀冷却；pause 优先', async () => {
  const h = makeCoord({ clock: makeClock(NIGHT) });
  await h.seedGrantEnv();
  const workNight = await h.call('pet-lib-pc4-grant', h.grantReq('work'));
  assert.deepEqual([workNight.ok, workNight.reason], [false, 'dnd'], '夜段非 care 一律拦截');
  const careDefault = await h.call('pet-lib-pc4-grant', h.grantReq('care'));
  assert.deepEqual([careDefault.ok, careDefault.reason], [false, 'dnd'], 'lateNight 缺省 false → care 也拦');

  const h2 = makeCoord({ clock: makeClock(NIGHT), doc: { care: { lateNight: true } } });
  await h2.seedGrantEnv();
  const care1 = await h2.call('pet-lib-pc4-grant', h2.grantReq('lateNight'));
  assert.equal(care1.ok, true, 'lateNight=true 夜段例外放行一次（kind 精确 lateNight，R1-2c 词表）');
  await h2.call('pet-lib-pc4-ack', { grantId: care1.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  h2.clock.advance(16 * 60000);   // 23:46：关怀冷却 15min 已过、仍在同一夜段
  const care2 = await h2.call('pet-lib-pc4-grant', h2.grantReq('lateNight'));
  assert.deepEqual([care2.ok, care2.reason], [false, 'night_used'], '例外每夜 key（23:00 所在日期）只一次');

  const h3 = makeCoord({ clock: makeClock(NIGHT), doc: { care: { lateNight: true } } });
  await h3.seedGrantEnv();
  await h3.call('pet-lib-pc4-event', { event: { type: 'pause', paused: true } });
  const carePaused = await h3.call('pet-lib-pc4-grant', h3.grantReq('lateNight'));
  assert.deepEqual([carePaused.ok, carePaused.reason], [false, 'paused'], 'pause 优先于 lateNight 例外');
  await h3.call('pet-lib-pc4-event', { event: { type: 'pause', paused: false } });
  const careResumed = await h3.call('pet-lib-pc4-grant', h3.grantReq('lateNight'));
  assert.equal(careResumed.ok, true, 'pause 解除后例外可用');

  /* R1-3：冻结夜窗 23:00-06:00 恒生效——quietHours.enabled=false 不解除深夜静默（与配置窗取并集）。 */
  const h4 = makeCoord({ clock: makeClock(NIGHT), doc: [{ care: { lateNight: true } }, { quietHours: { enabled: false, start: '23:00', end: '06:00' } }] });
  await h4.seedGrantEnv();
  const workDndOff = await h4.call('pet-lib-pc4-grant', h4.grantReq('work'));
  assert.deepEqual([workDndOff.ok, workDndOff.reason], [false, 'dnd'], 'quietHours.enabled=false 仍拦（冻结夜窗恒静默）');
  const lateOff = await h4.call('pet-lib-pc4-grant', h4.grantReq('lateNight'));
  assert.equal(lateOff.ok, true, '冻结夜窗内 lateNight 例外照常可用');

  const h5 = makeCoord({ clock: makeClock(DAY), doc: { care: { lateNight: false } } });
  await h5.seedGrantEnv();
  const careDay = await h5.call('pet-lib-pc4-grant', h5.grantReq('care'));
  assert.equal(careDay.ok, true, '白天 care 不受 DND/lateNight 限制');
});

/* ---------- 夜话钥匙的消费时点（grant 不消费；displayed 才消费） ---------- */

test('pc4 coord: 夜话钥匙只在 displayed 后消费——dropped 不白烧例外；迟到的 displayed（expired）与焦点代际不符的 displayed（focus_stale）照样消费', async () => {
  const doc = { care: { lateNight: true } };
  const PAST_LOCK = 2000 + 900000 + 1000;   // 过保守锁（grantTtl 2s + 关怀 900s）；23:30 起仍在同一夜段
  /* ① 租约内 dropped：取消不白烧本夜唯一一次例外。 */
  const h1 = makeCoord({ clock: makeClock(NIGHT), doc });
  await h1.seedGrantEnv();
  const g1 = await h1.call('pet-lib-pc4-grant', h1.grantReq('lateNight'));
  assert.equal(g1.ok, true);
  h1.clock.advance(500);
  const dropped = await h1.call('pet-lib-pc4-ack', { grantId: g1.grantId, result: 'dropped', focusGeneration: 5, stageGeneration: 3 });
  assert.equal(dropped.ok, true);
  h1.clock.advance(PAST_LOCK);
  const again = await h1.call('pet-lib-pc4-grant', h1.grantReq('lateNight'));
  assert.equal(again.ok, true, 'dropped 后同夜仍可再放行一次');

  /* ② 迟到的 displayed ack（超 2s 租约）：回执 expired，但渲染端确已展示 → 消费。 */
  const h2 = makeCoord({ clock: makeClock(NIGHT), doc });
  await h2.seedGrantEnv();
  const g2 = await h2.call('pet-lib-pc4-grant', h2.grantReq('lateNight'));
  assert.equal(g2.ok, true);
  h2.clock.advance(2001);
  const late = await h2.call('pet-lib-pc4-ack', { grantId: g2.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  assert.deepEqual([late.ok, late.error], [false, 'expired']);
  h2.clock.advance(PAST_LOCK);
  const re2 = await h2.call('pet-lib-pc4-grant', h2.grantReq('lateNight'));
  assert.deepEqual([re2.ok, re2.reason], [false, 'night_used'], '迟到 displayed 不得让深夜例外同夜再放行一次');

  /* ③ 焦点代际不符的 displayed ack：回执 focus_stale，同样消费。 */
  const h3 = makeCoord({ clock: makeClock(NIGHT), doc });
  await h3.seedGrantEnv();
  const g3 = await h3.call('pet-lib-pc4-grant', h3.grantReq('lateNight'));
  assert.equal(g3.ok, true);
  const stale = await h3.call('pet-lib-pc4-ack', { grantId: g3.grantId, result: 'displayed', focusGeneration: 4, stageGeneration: 3 });
  assert.deepEqual([stale.ok, stale.error], [false, 'focus_stale']);
  h3.clock.advance(PAST_LOCK);
  const re3 = await h3.call('pet-lib-pc4-grant', h3.grantReq('lateNight'));
  assert.deepEqual([re3.ok, re3.reason], [false, 'night_used'], '焦点代际不符的 displayed 也不放行第二次');

  /* ④ 迟到的 dropped ack：回执 expired，不消费。 */
  const h4 = makeCoord({ clock: makeClock(NIGHT), doc });
  await h4.seedGrantEnv();
  const g4 = await h4.call('pet-lib-pc4-grant', h4.grantReq('lateNight'));
  assert.equal(g4.ok, true);
  h4.clock.advance(2001);
  const lateDrop = await h4.call('pet-lib-pc4-ack', { grantId: g4.grantId, result: 'dropped', focusGeneration: 5, stageGeneration: 3 });
  assert.deepEqual([lateDrop.ok, lateDrop.error], [false, 'expired']);
  h4.clock.advance(PAST_LOCK);
  const re4 = await h4.call('pet-lib-pc4-grant', h4.grantReq('lateNight'));
  assert.equal(re4.ok, true, '迟到的 dropped 不消费例外');
});

test('pc4 coord: 迟到 ack（expired）与焦点代际不符的 displayed ack 都记保守锁——锁期内同类 grant 以 cooldown 拒', async () => {
  /* 白天、meme（最短冷却 30s）：排除夜段与关怀冷却的干扰，只看保守锁。 */
  const h = makeCoord();
  await h.seedGrantEnv();
  const g1 = await h.call('pet-lib-pc4-grant', h.grantReq('meme'));
  assert.equal(g1.ok, true);
  h.clock.advance(2001);
  const late = await h.call('pet-lib-pc4-ack', { grantId: g1.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  assert.deepEqual([late.ok, late.error], [false, 'expired']);
  const blocked = await h.call('pet-lib-pc4-grant', h.grantReq('meme'));
  assert.deepEqual([blocked.ok, blocked.reason], [false, 'cooldown'], '迟到 displayed 按丢 ack 同款记保守锁（2s+30s）');

  const h2 = makeCoord();
  await h2.seedGrantEnv();
  const g2 = await h2.call('pet-lib-pc4-grant', h2.grantReq('meme'));
  assert.equal(g2.ok, true);
  const stale = await h2.call('pet-lib-pc4-ack', { grantId: g2.grantId, result: 'displayed', focusGeneration: 4, stageGeneration: 3 });
  assert.deepEqual([stale.ok, stale.error], [false, 'focus_stale']);
  const blocked2 = await h2.call('pet-lib-pc4-grant', h2.grantReq('meme'));
  assert.deepEqual([blocked2.ok, blocked2.reason], [false, 'cooldown'], '焦点代际不符的 displayed 按撤下处理，记保守锁');
  assert.equal(h2.coord._internals.leases.size, 0, '租约随拒绝一并删除');
});

test('pc4 coord: 租约过期后被别的消息先一步清理——迟到的 displayed 回执（not_found）照样消费夜话钥匙；迟到的 dropped 不消费；墓碑表有界', async () => {
  const doc = { care: { lateNight: true } };
  const PAST_LOCK = 2000 + 900000 + 1000;
  /* ① 事件夹在过期与回执之间：sweep 把租约连钥匙一起收走，之后才到的 displayed 仍要消费。 */
  const h = makeCoord({ clock: makeClock(NIGHT), doc });
  await h.seedGrantEnv();
  const g1 = await h.call('pet-lib-pc4-grant', h.grantReq('lateNight'));
  assert.equal(g1.ok, true);
  h.clock.advance(2001);
  assert.equal((await h.call('pet-lib-pc4-state')).ok, true, '任意消息先到：惰性 sweep');
  assert.equal(h.coord._internals.leases.size, 0, '租约已被 sweep 收走');
  const late = await h.call('pet-lib-pc4-ack', { grantId: g1.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  assert.deepEqual([late.ok, late.error], [false, 'not_found']);
  assert.equal(h.coord._internals.nightTomb.size, 0, '消费后墓碑即除名');
  h.clock.advance(PAST_LOCK);
  const re = await h.call('pet-lib-pc4-grant', h.grantReq('lateNight'));
  assert.deepEqual([re.ok, re.reason], [false, 'night_used'], '迟到的 displayed 仍算展示过：同夜不再放行');

  /* ② 同样先被清理，但迟到的是 dropped：不消费。 */
  const h2 = makeCoord({ clock: makeClock(NIGHT), doc });
  await h2.seedGrantEnv();
  const g2 = await h2.call('pet-lib-pc4-grant', h2.grantReq('lateNight'));
  assert.equal(g2.ok, true);
  h2.clock.advance(2001);
  await h2.call('pet-lib-pc4-state');
  const lateDrop = await h2.call('pet-lib-pc4-ack', { grantId: g2.grantId, result: 'dropped', focusGeneration: 5, stageGeneration: 3 });
  assert.deepEqual([lateDrop.ok, lateDrop.error], [false, 'not_found']);
  h2.clock.advance(PAST_LOCK);
  const re2 = await h2.call('pet-lib-pc4-grant', h2.grantReq('lateNight'));
  assert.equal(re2.ok, true, '迟到的 dropped 不消费例外');

  /* ③ 墓碑表有界（FIFO 16）：白盒塞 20 条带钥匙的过期租约，一次 sweep 后只剩 16。 */
  const h3 = makeCoord();
  for (let i = 0; i < 20; i++) {
    h3.coord._internals._addLease({ grantId: 'g-t' + i, candidateId: 'c' + i, kind: 'lateNight', windowKey: 'w1', focusGeneration: 5, actorKey: 'native:g', sid: null, turnId: null, nightKey: 'k' + i, expiresAt: DAY + 1000 });
  }
  h3.clock.advance(2000);
  await h3.call('pet-lib-pc4-state');
  assert.equal(h3.coord._internals.nightTomb.size, 16, '墓碑表封顶 16');
  assert.equal(h3.coord._internals.leases.size, 0, '过期租约全部收走');
  h3.coord.dispose();
  assert.equal(h3.coord._internals.nightTomb.size, 0, 'dispose 清空墓碑表');
});

test('pc4 coord: 跨夜残留的墓碑不冲掉今夜已用的钥匙；非法回执不吃掉墓碑', async () => {
  const doc = { care: { lateNight: true } };
  const PAST_LOCK = 2000 + 900000 + 1000;
  const NEXT_NIGHT = new Date(2026, 5, 16, 23, 30, 0).getTime();
  /* ① 第一夜的 A 没回执、被清理留下墓碑；第二夜 B 已展示；此时 A 的 displayed 才到。 */
  const h = makeCoord({ clock: makeClock(NIGHT), doc });
  await h.seedGrantEnv();
  const gA = await h.call('pet-lib-pc4-grant', h.grantReq('lateNight'));
  assert.equal(gA.ok, true);
  h.clock.advance(2001);
  await h.call('pet-lib-pc4-state');
  assert.equal(h.coord._internals.nightTomb.size, 1, '第一夜的租约留下墓碑');
  h.clock.set(NEXT_NIGHT);
  await h.seedGrantEnv();
  const gB = await h.call('pet-lib-pc4-grant', h.grantReq('lateNight'));
  assert.equal(gB.ok, true, '第二夜照常放行');
  assert.equal((await h.call('pet-lib-pc4-ack', { grantId: gB.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 })).ok, true);
  const lateA = await h.call('pet-lib-pc4-ack', { grantId: gA.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  assert.deepEqual([lateA.ok, lateA.error], [false, 'not_found']);
  h.clock.advance(PAST_LOCK);
  const third = await h.call('pet-lib-pc4-grant', h.grantReq('lateNight'));
  assert.deepEqual([third.ok, third.reason], [false, 'night_used'], '第一夜的墓碑不改写今夜已用的钥匙');

  /* ② 非法 result 不吃掉墓碑：随后的 displayed 仍能消费。 */
  const h2 = makeCoord({ clock: makeClock(NIGHT), doc });
  await h2.seedGrantEnv();
  const g = await h2.call('pet-lib-pc4-grant', h2.grantReq('lateNight'));
  assert.equal(g.ok, true);
  h2.clock.advance(2001);
  await h2.call('pet-lib-pc4-state');
  const bogus = await h2.call('pet-lib-pc4-ack', { grantId: g.grantId, result: 'bogus', focusGeneration: 5, stageGeneration: 3 });
  assert.equal(bogus.ok, false, '非法回执被拒');
  assert.equal(h2.coord._internals.nightTomb.size, 1, '非法回执不吃掉墓碑');
  const late = await h2.call('pet-lib-pc4-ack', { grantId: g.grantId, result: 'displayed', focusGeneration: 5, stageGeneration: 3 });
  assert.deepEqual([late.ok, late.error], [false, 'not_found']);
  assert.equal(h2.coord._internals.nightTomb.size, 0, '合法结论到达后墓碑除名');
  h2.clock.advance(PAST_LOCK);
  const re = await h2.call('pet-lib-pc4-grant', h2.grantReq('lateNight'));
  assert.deepEqual([re.ok, re.reason], [false, 'night_used'], '随后的 displayed 仍算展示过');
});

/* ---------- goal 终态主进程复核（audit-host-signals 口径） ---------- */

test('pc4 coord: goal 终态 verified 复核——complete→verified、budget_limited→paused、渲染端声称不作数、未知不确认', async () => {
  const queries = [];
  const notifySource = (q) => {
    queries.push(JSON.parse(JSON.stringify(q)));
    const bySid = { s1: { status: 'complete' }, s2: { status: 'budget_limited' }, s3: { status: 'active' } };
    return Promise.resolve(bySid[q.sid] || null);
  };
  const h = makeCoord({ notifySource: notifySource });
  const pushEvents = () => h.pushes.filter((f) => f.kind === 'pc4-evt' && f.event.type === 'task.terminal');

  const r1 = await h.call('pet-lib-pc4-event', { event: { type: 'task.terminal', sid: 's1', turnId: 't1', goalId: 'g1', terminalKind: 'goal', isWholeGoal: true, verified: true } });
  assert.equal(r1.ok, true);
  assert.deepEqual([r1.event.verified, r1.event.goalState, r1.confirmed], [true, 'verified', true], 'DB complete → verified（渲染端声称值不采信，此处恰好一致）');
  assert.deepEqual(queries[0], { sid: 's1', goalId: 'g1', turnId: 't1' }, 'notifySource 收到 DB 复核查询');
  const pushed1 = pushEvents().pop();
  assert.equal(pushed1.event.verified, true, '复核确认才经 petPush 下发 verified');

  const r2 = await h.call('pet-lib-pc4-event', { event: { type: 'task.terminal', sid: 's2', turnId: 't2', goalId: 'g2', terminalKind: 'goal', isWholeGoal: true, verified: true } });
  assert.deepEqual([r2.event.verified, r2.event.goalState, r2.confirmed], [false, 'paused', true], 'DB budget_limited → paused，渲染端声称 verified 被主进程否决');

  const r3 = await h.call('pet-lib-pc4-event', { event: { type: 'task.terminal', sid: 's3', turnId: 't3', goalId: 'g3', terminalKind: 'goal', isWholeGoal: true, verified: true } });
  assert.deepEqual([r3.event.verified, r3.confirmed], [null, false], 'DB active（非终态）/未知 → 不确认不声称');

  const dup = await h.call('pet-lib-pc4-event', { event: { type: 'task.terminal', sid: 's1', turnId: 't1', goalId: 'g1', terminalKind: 'goal', isWholeGoal: true, verified: true } });
  assert.deepEqual([dup.ok, dup.dup], [true, true], '同一终态重复上报去重');
  assert.equal(queries.length, 3, '去重后不再复核');

  const r4 = await h.call('pet-lib-pc4-event', { event: { type: 'task.terminal', sid: 's9', turnId: 't9', terminalKind: 'turn', verified: true } });
  assert.deepEqual([r4.ok, r4.event.verified, r4.confirmed], [true, null, false], 'turn 范围终态只记账，不做 verified 声称');
  assert.equal(queries.length, 3, 'turn 范围不触发 DB 复核');

  const h2 = makeCoord({ noPush: true, notifySource: () => Promise.resolve({ status: 'complete' }) });
  const r5 = await h2.call('pet-lib-pc4-event', { event: { type: 'task.terminal', sid: 'sx', turnId: 'tx', goalId: 'gx', terminalKind: 'goal', isWholeGoal: true } });
  assert.equal(r5.event.verified, true);
  const h3 = makeCoord();   // notifySource 缺席（旧 loader / P7 未接线）
  const r6 = await h3.call('pet-lib-pc4-event', { event: { type: 'task.terminal', sid: 'sy', turnId: 'ty', goalId: 'gy', terminalKind: 'goal', isWholeGoal: true, verified: true } });
  assert.deepEqual([r6.ok, r6.event.verified, r6.confirmed], [true, null, false], '复核通道缺席 → verified:null（绝不采信渲染端）');
});

/* ---------- 镜像记账 / sleep 意图 ---------- */

test('pc4 coord: 镜像记账与 sleep 意图——epoch 防迟到、广播帧、未知事件类型拒', async () => {
  const h = makeCoord();
  await h.seedGrantEnv();
  const st = await h.call('pet-lib-pc4-state');
  assert.equal(st.roster.primaryKey, 'native:g');
  assert.equal(st.primary, 'native:g');
  assert.equal(st.focusGeneration, 5, 'window.focus 记账进 focusGeneration');
  const unknown = await h.call('pet-lib-pc4-event', { event: { type: 'mystery.event' } });
  assert.deepEqual([unknown.ok, unknown.error], [false, 'invalid'], '未知事件类型 invalid');
  const badKey = await h.call('pet-lib-pc4-event', { event: { type: 'roster.changed', keys: ['native:zz'], primaryKey: 'native:zz' } });
  assert.equal(badKey.ok, true, '非法键被剥除不拒绝整体');
  assert.deepEqual(await h.call('pet-lib-pc4-state').then((s) => s.roster.keys), [], '非法身份键不入镜像');

  const s1 = await h.call('pet-lib-pc4-sleep', { petKey: 'native:g', intent: 'sleep', on: true, epoch: 1 });
  assert.equal(s1.ok, true);
  assert.deepEqual(s1.sleep['native:g'], { intent: 'sleep', on: true, epoch: 1, at: DAY });
  const sleepFrame = h.pushes.filter((f) => f.kind === 'pc4-sleep').pop();
  assert.deepEqual(sleepFrame.intents, [{ petKey: 'native:g', intent: 'sleep', on: true, epoch: 1 }], 'sleep 意图广播');
  const s2 = await h.call('pet-lib-pc4-sleep', { petKey: 'native:g', intent: 'wake', on: false, epoch: 0 });
  assert.deepEqual([s2.ok, s2.error], [false, 'stale_epoch'], 'epoch 回退拒');
  const s3 = await h.call('pet-lib-pc4-sleep', { petKey: 'native:zz', intent: 'sleep', on: true, epoch: 1 });
  assert.deepEqual([s3.ok, s3.error], [false, 'invalid'], '非法 petKey 拒');
  const s4 = await h.call('pet-lib-pc4-sleep', { petKey: 'native:g', intent: 'doze', on: true, epoch: 1 });
  assert.equal(s4.ok, true, '同 epoch 覆盖（V1 同款语义）');
});

/* ---------- weather / chat fail-closed 桩与 P4 冻结接缝 ---------- */

test('pc4 coord: weather/chat 缺席 fail-closed（unavailable、restartRequired:false、零网络逻辑）', async () => {
  const h = makeCoord();
  for (const action of ['pet-lib-pc4-weather-get', 'pet-lib-pc4-weather-search', 'pet-lib-pc4-weather-refresh', 'pet-lib-pc4-chat-send', 'pet-lib-pc4-chat-models']) {
    const r = await h.call(action, { consent: true });
    assert.deepEqual([r.ok, r.error, r.restartRequired], [false, 'unavailable', false], action);
  }
});

test('pc4 coord: P4 冻结接缝——探测 pc4WeatherService 单例后剥前缀委托（Promise 式 handle）', async () => {
  const petW = loadPetLibrary({
    slices: ['00-parse.cjs', '04-store.cjs', '05-config.cjs', '08-companion-config.cjs', '09-companion-store.cjs', '10-companion-coordinator.cjs'],
    extra: 'var pc4WeatherService = { handle: function (a, req, wc) { return Promise.resolve({ ok: true, stub: "weather", action: a, requestId: req.requestId }); } };',
  });
  let reply = null;
  const coord = petW.pc4CreateCoordinator({ store: fakeStoreIn(petW), now: () => DAY, focusWindow: () => 'focused' });
  const p = coord.pc4Handle('pet-lib-pc4-weather-search', { action: 'pet-lib-pc4-weather-search', requestId: 'r-w', protocol: 2, consent: true, query: 'hangzhou' }, { id: 1 }, (r) => { reply = r; });
  await p;
  assert.deepEqual([reply.ok, reply.stub, reply.action], [true, 'weather', 'weather-search'], '剥 pc4- 前缀后委托（A06 冻结接缝）');
  assert.equal(reply.requestId, 'r-w', 'req 原样透传');

  const petC = loadPetLibrary({
    slices: ['00-parse.cjs', '04-store.cjs', '05-config.cjs', '08-companion-config.cjs', '09-companion-store.cjs', '10-companion-coordinator.cjs'],
    extra: 'var pc4ChatService = { handle: function (a, req, wc, reply) { reply({ ok: true, stub: "chat", action: a }); } };',
  });
  let reply2 = null;
  const coord2 = petC.pc4CreateCoordinator({ store: fakeStoreIn(petC), now: () => DAY, focusWindow: () => 'focused' });
  const p2 = coord2.pc4Handle('pet-lib-pc4-chat-models', { action: 'pet-lib-pc4-chat-models', requestId: 'r-c', protocol: 2 }, { id: 1 }, (r) => { reply2 = r; });
  await p2;
  assert.deepEqual([reply2.ok, reply2.stub, reply2.action], [true, 'chat', 'chat-models'], '旧回调式 handle 兼容（once 守卫单回执）');
});

function fakeStoreIn(mod) {
  const doc = mod.pc4Defaults();
  return { revision: 0, doc, peek() { return { revision: this.revision, doc: this.doc }; }, get() { return this.peek(); } };
}

/* ---------- 06-service 接线（pc4 前缀直路由；P7/X14：V1 行为三分片已删，保留路径=notify/anim-list） ---------- */

const WIRE_SLICES = ['00-parse.cjs', '01-zip.cjs', '02-image.cjs', '03-fetch.cjs', '04-store.cjs', '05-config.cjs',
  '06-service.cjs', '11-notify-service.cjs', '14-anim-ext.cjs',
  '08-companion-config.cjs', '09-companion-store.cjs', '10-companion-coordinator.cjs'];

function makeBus() {
  const bus = { replies: [] };
  bus.deliver = (wc, requestId, result) => { bus.replies.push({ requestId, result: JSON.parse(JSON.stringify(result)) }); return Promise.resolve(true); };
  bus.push = () => Promise.resolve(true);
  bus.broadcast = () => Promise.resolve(true);
  bus.replyOf = (id) => { const m = bus.replies.filter((r) => r.requestId === id).pop(); return m ? m.result : undefined; };
  return bus;
}

async function wireCall(lib, bus, action, payload) {
  const id = 'wr-' + action;
  const req = Object.assign({ action, requestId: id }, payload || {});
  if (action.indexOf('pet-lib-pc4-') === 0) req.protocol = 2;   // V1 动作不带 protocol 字段（V1 键白名单会拒）
  lib.handle(req, { id: 7 });
  await new Promise((r) => setTimeout(r, 25));
  return bus.replyOf(id);
}

test('pc4 wire: 06 分发链 pet-lib-pc4-* → 协调器（缺 10 分片 → unavailable fail-closed；V1 行为路径零改动）', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc4-wire-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { } });
  const bus = makeBus();
  const petFull = loadPetLibrary({ slices: WIRE_SLICES });
  const app = petFull.createPetLibraryDefault({ root: dir, builtinSeed: false, push: bus.push, deliver: bus.deliver, broadcast: bus.broadcast, log: function () { } });

  const state = await wireCall(app, bus, 'pet-lib-pc4-state', {});
  assert.equal(state.ok, true, '10 分片在场：pc4-state 经 06 前缀路由到协调器');
  assert.equal(state.protocol, 2);
  assert.equal(state.configRevision, 0, '协调器的 store 与 06 同根（V2 sidecar 独立事务域）');
  const patched = await wireCall(app, bus, 'pet-lib-pc4-patch', { expectedRevision: 0, patch: { 'companion.workMode': 'quiet' } });
  assert.equal(patched.ok, true);
  assert.ok(fs.existsSync(path.join(dir, 'companion-config-v2.json')), 'V2 sidecar 落在同根');

  // V1 行为路径已删（X14/X03）：bhv-get 一律 unsupported，V1 sidecar 不再创建（V2 单事务域）
  const bhv = await wireCall(app, bus, 'pet-lib-bhv-get', {});
  assert.equal(bhv.ok, false, 'V1 bhv-get 已随 V1 行为分片删除');
  assert.equal(bhv.kind, 'unsupported', 'unsupported 信封（非 invalid，键白名单上游拦截）');
  assert.ok(!fs.existsSync(path.join(dir, 'behavior-config.json')), 'V1 sidecar 不再落盘');
  // 保留路径：notify（06 扩展装配，配置读 V2 store notifications 段）与 anim-list
  const notify = await wireCall(app, bus, 'pet-lib-notify-status', {});
  assert.equal(notify.ok, true, '通知服务经 06 扩展装配可用');
  const anim = await wireCall(app, bus, 'pet-lib-anim-list', {});
  assert.equal(anim.ok, true, 'anim-list 经 06 扩展分发可用');
  const cfg = await wireCall(app, bus, 'pet-config-get', {});
  assert.equal(cfg.ok, true, '素材库 config 旧链不受影响');

  const withoutCoord = loadPetLibrary({ slices: WIRE_SLICES.filter((n) => n !== '10-companion-coordinator.cjs') });
  const bus2 = makeBus();
  const app2 = withoutCoord.createPetLibraryDefault({ root: dir, builtinSeed: false, push: bus2.push, deliver: bus2.deliver, broadcast: bus2.broadcast, log: function () { } });
  const un = await wireCall(app2, bus2, 'pet-lib-pc4-get', {});
  assert.deepEqual([un.ok, un.error, un.restartRequired], [false, 'unavailable', false], '10 分片缺席（旧构建/子集）→ unavailable fail-closed');
  const bhv2 = await wireCall(app2, bus2, 'pet-lib-bhv-get', {});
  assert.equal(bhv2.ok, false, '缺席场景 V1 行为路径同样不可达（已删，X14）');
});

test('pc4 coord: dispose 后簿记清空、pc4Handle 一律 unavailable（热换/收口语义）', async () => {
  const h = makeCoord();
  await h.seedGrantEnv();
  await h.call('pet-lib-pc4-sleep', { petKey: 'native:g', intent: 'sleep', on: true, epoch: 1 });
  assert.equal(h.coord._internals.leases.size, 0);
  h.coord.dispose();
  const r = await h.call('pet-lib-pc4-state');
  assert.deepEqual([r.ok, r.error, r.restartRequired], [false, 'unavailable', true], 'dispose 后不再受理（实例级；06 层 disposeAll 后惰性重建新实例）');
});

test('pc4 coord: roster.changed 的 primaryKey 显式为 null 时保持 null（交给引擎轮流点名）；缺省仍取首位', async () => {
  const h = makeCoord();
  const nullPrim = await h.call('pet-lib-pc4-event', { event: { type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: null, stageGeneration: 3 } });
  assert.deepEqual([nullPrim.ok, nullPrim.roster.primaryKey], [true, null], '未显式设置主伙伴：保持 null，不回退成 keys[0]');
  const omitted = await h.call('pet-lib-pc4-event', { event: { type: 'roster.changed', keys: ['native:g', 'acp-nailong'], stageGeneration: 4 } });
  assert.deepEqual([omitted.ok, omitted.roster.primaryKey], [true, 'native:g'], '未携带该字段：沿用旧语义取首位');
  const explicit = await h.call('pet-lib-pc4-event', { event: { type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: 'acp-nailong', stageGeneration: 5 } });
  assert.deepEqual([explicit.ok, explicit.roster.primaryKey], [true, 'acp-nailong'], '显式指定照收');
});

test('pc4 coord: 同一窗口带着更旧的焦点代际迟到的 focus 事件被忽略，不覆盖已记账的焦点镜像；别的窗口不受代际比较影响', async () => {
  const h = makeCoord();
  await h.seedGrantEnv(7, 3);   // w1 @ 代际 7，聚焦
  const late = await h.call('pet-lib-pc4-event', { event: { type: 'window.focus', windowKey: 'w1', focusGeneration: 6, focused: false, visible: true } });
  assert.deepEqual([late.ok, late.ignored, late.focusGeneration], [true, 'stale_generation', 7], '旧代际：回执告知被忽略与当前代际');
  const g = await h.call('pet-lib-pc4-grant', h.grantReq('work', { focusGeneration: 7 }));
  assert.equal(g.ok, true, '仍是聚焦 @7：迟到的失焦事件没有落地');
  const other = await h.call('pet-lib-pc4-event', { event: { type: 'window.focus', windowKey: 'w2', focusGeneration: 1, focused: true, visible: true } });
  assert.deepEqual([other.ok, other.focusGeneration], [true, 1], '别的窗口照常记账');
});
