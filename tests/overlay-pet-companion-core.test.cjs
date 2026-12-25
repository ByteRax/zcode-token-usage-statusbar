'use strict';
/* tests/overlay-pet-companion-core.test.cjs —— PC4 Beta D2 行为状态机纯核心（05-pet-companion-core.js）确定性回归。
 *
 * 依据：
 *   - D2 规格 02-behavior-state-machine（PC4 Beta 工作包文档，未入库）（工作包 pixel-companion-4.0-beta-rebuild）
 *   - 冻结常量 contracts/state-machine.json + CONTRACT_LOCK §1（全值锁定见「冻结常量」用例）
 *   - scenarios.json 12 序列逐一转测，映射：
 *       S01-work-shared      → 「S01 工作话痨窗…」（display.ack@0 用负单调时间预演一次完整 speak→grant→ack 落得）
 *       S02-terminal-truth   → 「S02 终态真值…」
 *       S03-idle-work        → 「S03 忙碌打断与恢复重排」
 *       S04-care-cooldown    → 「S04 关怀共享冷却」
 *       S05-return-boundary  → 「S05 回归边界…」
 *       S06-dnd              → 「DND 纯表」+「夜段与夜段 key」（±1ms 墙钟边界与 no_replay 同源）
 *       S07-sleep            → 「S07 手动睡眠生命周期」（animation.end 映射为 sleep.phase 上报）
 *       S08-city-epoch       → 「S08 同类 epoch 守卫（天气域外推）」：D2 核心无城市/天气域，
 *                                以同构 epoch 丢弃语义锁定（stale seq 快照丢弃 + 过期租约迟到 grant 忽略 + navigation 清旧投影）
 *       S09-grant-race       → 「S09 幂等/未知/迟到 ack」+「S12 租约过期保守锁」内 stale 断言
 *       S10-no-network       → 「S10 纯度…」（沙箱内 Date.now/Math.random/定时器/DOM 全部缺席下毒）
 *       S11-stall            → 「S11 卡住阈值…」
 *       S12-lost-ack         → 「S12 租约过期保守锁」
 *   - matrix.csv Gate=G2 行尽量映射（用例注释带 Txxx 编号）。
 *
 * 硬约束兑现：时间一律可变 t/wall 闭包注入且只向前推进（不触真实 Date.now/Math.random——纯度用例直接下毒证明）；
 * 随机一律固定序列桩（0=窗口下界 / 1-1e-12=窗口上界 / mulberry32）；阈值边界一律 ±1ms 精确断言。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

function loadCore() {
  const src = readOverlayPart('05-pet-companion-core.js');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInNewContext(src, sandbox, { filename: '05-pet-companion-core.js' });
  return sandbox;
}
const CORE = loadCore().ZU_PC4_CORE;

const snap = v => JSON.parse(JSON.stringify(v));   // vm 产物跨 realm，deepEqual 前先落回本 realm

/* ---------- rng 桩 ---------- */
const rngZero = () => 0;                 // sampleInt 恒取窗口下界
const rngMax = () => 1 - 1e-12;          // sampleInt 恒取窗口上界（对全部冻结窗口 floor((1-ε)*(hi-lo+1))=hi-lo）

/* ---------- 本地墙钟 ---------- */
const W = (y, mo, d, h, mi, s, ms) => new Date(y, mo - 1, d, h, mi, s || 0, ms || 0).getTime();
const keyOf = d => d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();   // 与核心 nightKey 同形（仅做同/异断言）

/* ---------- 引擎夹具 ---------- */
function defaultCfg(over) {
  over = over || {};
  return {
    companion: Object.assign({ workMode: 'chatty', idleMode: 'normal', customMin: 8, memeMode: 'off' }, over.companion),
    care: Object.assign({ enabled: true, sedentary: true, stalled: true, returnGreeting: true, lateNight: false }, over.care),
    quietHours: Object.assign({ enabled: false, start: '23:00', end: '06:00' }, over.quietHours),
    sleep: Object.assign({ autoDoze: false, dreamMode: 'normal' }, over.sleep)
  };
}

function H(opts) {
  opts = opts || {};
  let t = opts.t0 || 0;
  let wall = opts.wall0 !== undefined ? opts.wall0 : W(2026, 12, 6, 12, 0, 0);   // 缺省正午：不落夜段/DND
  let rngIdx = 0;
  const rng = opts.rngSeq ? () => opts.rngSeq[Math.min(rngIdx++, opts.rngSeq.length - 1)] : (opts.rng || rngZero);
  const cfg = defaultCfg(opts.cfg);
  const eng = CORE.createEngine({ now: () => t, wall: () => wall, rng, cfg: () => cfg, lang: 'zh' });
  let gseq = 0;
  const h = {
    eng, cfg,
    setT(v) { assert.ok(v >= t, 'harness: 时间只向前（' + t + ' -> ' + v + '）'); t = v; return h; },
    setWall(v) { wall = v; return h; },
    evt(o) { return eng.onEvent(o).effects; },
    tick() { return eng.tick().effects; },
    snap() { return JSON.parse(JSON.stringify(eng.snapshot())); },
    roster(keys, primary) { return h.evt({ type: 'roster.changed', keys, primaryKey: primary || keys[0] }); },
    focus(focused, visible) { return h.evt({ type: 'window.focus', focused, visible: visible !== false }); },
    activity(kind, at) { return h.evt({ type: 'user.activity', kind: kind || 'input', at }); },
    task(sid, phase, seq, extra) {
      return h.evt(Object.assign({ type: 'task.snapshot', sid, turnId: sid + '-t1', phase, seq }, extra || {}));
    },
    reqAt(effects, kind) {
      const req = effects.filter(e => e.effect === 'speak-request').find(e => !kind || e.kind === kind);
      assert.ok(req, '期望 ' + (kind || '任意') + ' 的 speak-request 效果');
      return req;
    },
    grant(effects, kind, grantId) {
      const req = h.reqAt(effects, kind);
      return h.evt({ type: 'grant.granted', grantId: grantId || 'g' + (++gseq), candidateId: req.meta.requestId });
    },
    ack(grantId, result) { return h.evt({ type: 'grant.ack.result', grantId, result: result || 'displayed' }); },
    speak(fx) { return fx.find(e => e.effect === 'speak-request') || null; }
  };
  return h;
}

const speaks = fx => snap(fx.filter(e => e.effect === 'speak-request'));   // filter 保留 vm realm，统一落回本 realm
const bubbles = fx => snap(fx.filter(e => e.effect === 'bubble' && e.op === 'show'));
const statusFx = fx => snap(fx.filter(e => e.effect === 'status'));
const anims = fx => snap(fx.filter(e => e.effect === 'anim'));
const cancels = fx => snap(fx.filter(e => e.effect === 'cancel'));
const EFFECT_VOCAB = ['speak-request', 'bubble', 'status', 'anim', 'cancel'];

/* ==================== 0. 导出形状与冻结常量（CONTRACT_LOCK §1） ==================== */
test('exports: ZU_PC4_CORE 五导出与 createEngine 返回形状', () => {
  assert.equal(typeof CORE.createEngine, 'function');
  assert.equal(typeof CORE.constants, 'object');
  assert.equal(typeof CORE.dndActive, 'function');
  assert.equal(typeof CORE.mulberry32, 'function');
  assert.equal(typeof CORE.hashSeed, 'function');
  const eng = CORE.createEngine({ now: () => 0, wall: () => 0, rng: rngZero, cfg: () => ({}) });
  assert.equal(typeof eng.onEvent, 'function');
  assert.equal(typeof eng.tick, 'function');
  assert.equal(typeof eng.snapshot, 'function');
  assert.deepEqual(snap(eng.onEvent(null)), { effects: [] }, '非法事件返回空效果');
  assert.deepEqual(snap(eng.onEvent({ type: 'unknown.kind' })), { effects: [] }, '未知事件类型静默');
});

test('冻结常量：全值锁定（contracts/state-machine.json + CONTRACT_LOCK §1，漂移即失败）', () => {
  assert.deepEqual(snap(CORE.constants), {
    workChattyMs: [15000, 40000],
    workQuietMs: [90000, 240000],
    idleNormalMs: [300000, 480000],
    idleLivelyMs: [180000, 420000],
    idleCustomMinFloor: 2,
    idleCustomMinCeil: 120,
    dozeAfterMs: 120000,
    returnAfterMs: 180000,
    sedentaryMs: 1500000,
    stallMs: 480000,
    nightActiveMs: 600000,
    careCooldownMs: 900000,
    memeCooldownMs: 30000,
    globalAutoGapMs: 8000,
    dreamNormalMs: [900000, 1800000],
    dreamLowMs: [1800000, 3600000],
    grantTtlMs: 2000,
    careTtlMs: { sedentary: 120000, lateNight: 120000, stalled: 60000, return: 60000, attach: 6000 },
    memeTtlMs: 3000,
    nightStart: '23:00',
    nightEnd: '06:00',
    maxima: { autoGrantPerApp: 1, bubblePerStage: 1, fxLayerPerWindow: 1, pendingCandidates: 8, bubbleQueue: 6, animationQueue: 8, recentDialogueIds: 20 },
    lru: { activeTasks: 256, terminalDedup: 1024 },
    priorityRank: { fact: 0, manual: 1, terminal: 2, care: 3, work: 4, meme: 5, idle: 6, greeting: 6, weather: 6, dream: 7 }
  });
});

test('rng 原语：mulberry32 确定性、[0,1) 值域；hashSeed FNV-1a 32 位', () => {
  const a = CORE.mulberry32(42), b = CORE.mulberry32(42), c = CORE.mulberry32(43);
  for (let i = 0; i < 8; i++) {
    const va = a(), vb = b(), vc = c();
    assert.equal(va, vb, '同种子同序列');
    assert.ok(va >= 0 && va < 1, '值域 [0,1)');
    assert.notEqual(va, vc, '不同种子序列不同');
  }
  const fnv = s => {
    let hh = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { hh ^= s.charCodeAt(i); hh = Math.imul(hh, 0x01000193); }
    return hh >>> 0;
  };
  assert.equal(CORE.hashSeed('p1'), fnv('p1'));
  assert.equal(CORE.hashSeed('native:g'), fnv('native:g'));
  assert.equal(CORE.hashSeed(''), fnv(''));
  assert.equal(CORE.hashSeed(null), fnv(''), 'null 归一为空串');
});

/* ==================== S10. 纯度（沙箱下毒） ==================== */
test('S10 纯度：Date.now/Math.random/定时器/DOM 全部缺席下完整时间线可跑，效果词表封闭', () => {
  const src = readOverlayPart('05-pet-companion-core.js');
  const forbidden = name => function () { throw new Error('pure core called ' + name); };
  const PDate = class extends Date {};
  PDate.now = forbidden('Date.now');
  PDate.parse = forbidden('Date.parse');
  PDate.UTC = forbidden('Date.UTC');
  const PMath = Object.create(Math);
  PMath.random = forbidden('Math.random');
  const sandbox = { Date: PDate, Math: PMath };   // 无 setTimeout/setInterval/document/window/require
  vm.createContext(sandbox);
  vm.runInNewContext(src, sandbox, { filename: '05-pet-companion-core.js(purity)' });
  const C2 = sandbox.ZU_PC4_CORE;

  let t = 0;
  const wall = W(2026, 12, 6, 22, 0, 0);
  const eng = C2.createEngine({
    now: () => t, wall: () => wall, rng: CORE.mulberry32(7),
    cfg: () => defaultCfg({ companion: { memeMode: 'enabled' }, care: { lateNight: true }, sleep: { autoDoze: true } })
  });
  const run = fx => { for (const e of fx) assert.ok(EFFECT_VOCAB.indexOf(e.effect) >= 0, '效果越词表: ' + e.effect); return fx; };
  const ev = o => run(eng.onEvent(o).effects);
  const tk = () => run(eng.tick().effects);
  ev({ type: 'lifecycle', kind: 'boot' });
  ev({ type: 'roster.changed', keys: ['p1', 'p2'], primaryKey: 'p1' });
  ev({ type: 'window.focus', focused: true });
  ev({ type: 'user.activity', kind: 'input' });
  ev({ type: 'task.snapshot', sid: 's1', turnId: 'T1', phase: 'thinking', seq: 1, progressSupported: true, progressMarker: 'm1' });
  t = 15000; tk();                                   // work 首窗到期 → speak
  ev({ type: 'grant.granted', grantId: 'g1', candidateId: 'r1' });
  ev({ type: 'grant.ack.result', grantId: 'g1', result: 'displayed' });
  t = 16000; ev({ type: 'task.progress', sid: 's1', turnId: 'T1', progressMarker: 'm2', progressSupported: true });
  t = 480000; tk();                                  // 卡住/久坐/夜段/doze 评估
  t = 500000; ev({ type: 'task.terminal', sid: 's1', turnId: 'T1', kind: 'success', verified: true, isWholeGoal: true });
  ev({ type: 'goal.state', goalId: 'g9', status: 'active' });
  ev({ type: 'submitted.meta', messageId: 'mx', memeId: 'kyun' });
  ev({ type: 'sleep.intent', petKey: 'p2', intent: 'manual', on: true });
  ev({ type: 'sleep.phase', petKey: 'p2', phase: 'loop' });
  t = 1400000; tk();                                 // dream 让位评估（goal active）
  ev({ type: 'pause', on: true });
  ev({ type: 'pause', on: false });
  ev({ type: 'config.changed' });
  ev({ type: 'lifecycle', kind: 'suspend' });
  ev({ type: 'lifecycle', kind: 'resume' });
  ev({ type: 'lifecycle', kind: 'navigation' });
  eng.snapshot();                                    // 快照路径（含 dnd/nightKey 的 Date 构造）
  C2.dndActive(wall, { enabled: true, start: '23:00', end: '06:00' });
});

/* ==================== 16. DND 纯表（quietHours 解析，S06） ==================== */
test('DND 纯表：跨午夜 [23:00,06:00) 半开、同起止无效、enabled=false 恒 false、非法输入 false（T046/T047）', () => {
  const QH = (start, end, enabled) => ({ enabled: enabled !== false, start, end });
  assert.equal(CORE.dndActive(W(2026, 12, 6, 22, 59, 59, 999), QH('23:00', '06:00')), false, '23:00 前 1ms');
  assert.equal(CORE.dndActive(W(2026, 12, 6, 23, 0, 0, 0), QH('23:00', '06:00')), true, '23:00 整');
  assert.equal(CORE.dndActive(W(2026, 12, 7, 5, 59, 59, 999), QH('23:00', '06:00')), true, '06:00 前 1ms');
  assert.equal(CORE.dndActive(W(2026, 12, 7, 6, 0, 0, 0), QH('23:00', '06:00')), false, '06:00 整');
  assert.equal(CORE.dndActive(W(2026, 12, 6, 8, 59, 59, 999), QH('09:00', '12:00')), false);
  assert.equal(CORE.dndActive(W(2026, 12, 6, 9, 0, 0, 0), QH('09:00', '12:00')), true);
  assert.equal(CORE.dndActive(W(2026, 12, 6, 11, 59, 59, 999), QH('09:00', '12:00')), true);
  assert.equal(CORE.dndActive(W(2026, 12, 6, 12, 0, 0, 0), QH('09:00', '12:00')), false);
  assert.equal(CORE.dndActive(W(2026, 12, 6, 23, 30, 0, 0), QH('23:00', '06:00', false)), false, 'enabled=false 恒 false');
  assert.equal(CORE.dndActive(W(2026, 12, 6, 23, 30, 0, 0), QH('23:00', '23:00')), false, '起止相同=无效空窗');
  assert.equal(CORE.dndActive(W(2026, 12, 6, 12, 0, 0, 0), QH('09:00', '09:00')), false);
  for (const bad of [['24:00', '06:00'], ['7:00', '06:00'], ['23:0', '06:00'], ['abc', '06:00'], ['', '06:00'], [null, '06:00'], ['23:00', null]]) {
    assert.equal(CORE.dndActive(W(2026, 12, 6, 23, 30, 0, 0), QH(bad[0], bad[1])), false, '非法 ' + JSON.stringify(bad));
  }
  assert.equal(CORE.dndActive(W(2026, 12, 6, 23, 30, 0, 0), null), false);
  assert.equal(CORE.dndActive(W(2026, 12, 6, 23, 30, 0, 0), undefined), false);
  assert.equal(CORE.dndActive(W(2026, 12, 6, 23, 30, 0, 0), { start: '23:00', end: '06:00' }), false, '缺 enabled');
  assert.equal(CORE.dndActive(NaN, QH('23:00', '06:00')), false);
  assert.equal(CORE.dndActive(Infinity, QH('23:00', '06:00')), false);
  assert.equal(CORE.dndActive('x', QH('23:00', '06:00')), false);
});

test('夜段与夜段 key：inNight 独立于 quietHours 配置；key=23:00 所在日期，06:00 后为 null（item 9 / S06）', () => {
  const h = H();
  h.setWall(W(2026, 12, 6, 22, 59, 59, 999));
  assert.equal(h.snap().inNight, false, '22:59:59.999 不在夜段');
  h.setWall(W(2026, 12, 6, 23, 0, 0, 0));
  assert.equal(h.snap().inNight, true);
  h.setWall(W(2026, 12, 6, 23, 30, 0));
  let sn = h.snap();
  assert.equal(sn.inNight, true, 'quietHours 未启用时夜段判定仍成立（深夜窗为冻结常量）');
  assert.equal(sn.dnd, false);
  assert.equal(sn.nightKey, keyOf(new Date(W(2026, 12, 6, 23, 30, 0))), '23:30 的 key=当日');
  h.setWall(W(2026, 12, 7, 5, 0, 0));
  assert.equal(h.snap().nightKey, keyOf(new Date(W(2026, 12, 6, 23, 30, 0))), '次日 05:00 与 23:30 同 key');
  h.setWall(W(2026, 12, 7, 5, 59, 59, 999));
  assert.equal(h.snap().inNight, true);
  h.setWall(W(2026, 12, 7, 6, 0, 0, 0));
  sn = h.snap();
  assert.equal(sn.inNight, false, '06:00 整出夜段');
  assert.equal(sn.nightKey, null, '06:00 后 key=null');
  h.setWall(W(2026, 12, 7, 23, 30, 0));
  assert.notEqual(h.snap().nightKey, keyOf(new Date(W(2026, 12, 6, 23, 30, 0))), '次日 23:30 新夜段新 key');
});

/* ==================== 1./2./S01. 工作话痨窗与真实标签 ==================== */
test('S01 工作话痨窗：ack@0 后 [15000,40000] 精确到期一次；相位风暴只换真实标签（T020/T023/T031）', () => {
  // 预演（负单调时间）：让 lastAckAt 精确落在 0（S01 的 display.ack@t=0 前置）
  const h = H({ t0: -20000 });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1, { turnId: 'T0' });                  // 首个合格工作相位 → 首窗
  assert.equal(h.snap().work.nextInMs, 15000, 'rng=0 → 首窗恰为 chatty 下界');
  h.setT(-5000);
  const fx = h.tick();
  const req = h.reqAt(fx, 'work');
  assert.equal(req.semanticId, 'work:thinking');
  assert.equal(req.meta.phase, 'thinking');
  h.setT(-4999);
  const bfx = h.evt({ type: 'grant.granted', grantId: 'g0', candidateId: req.meta.requestId });
  assert.deepEqual(snap(bubbles(bfx)[0]), {
    effect: 'bubble', op: 'show', actorKey: 'p1', lines: {}, semanticId: 'work', ttlMs: null, priority: 4, requestId: req.meta.requestId
  }, 'work 气泡：lines 空、semanticId=kind、常驻无 ttl、优先级 4');
  h.setT(0); h.ack('g0', 'displayed');                            // S01: display.ack @0
  assert.equal(h.snap().work.lastAckAgoMs, 0);
  assert.equal(h.snap().work.nextInMs, 15000, 'displayed ack 后按 lastAckAt 重采样，最早不早于当前');

  // 相位风暴：只换真实标签（status），不提前发言
  h.setT(2000);
  assert.deepEqual(snap(h.evt({ type: 'task.snapshot', sid: 's1', turnId: 'T0', phase: 'tool', seq: 2 })), [
    { effect: 'status', actorKey: 'p1', phase: 'tool' }
  ]);
  h.setT(5000);
  assert.deepEqual(snap(h.evt({ type: 'task.snapshot', sid: 's1', turnId: 'T0', phase: 'subagent', seq: 3 })), [
    { effect: 'status', actorKey: 'p1', phase: 'subagent' }
  ]);
  h.setT(14999);
  assert.deepEqual(snap(h.tick()), [], 't=14999 无新 flavor（S01 expect no_new_flavor）');
  h.setT(15000);
  const fx2 = h.tick();
  assert.equal(speaks(fx2).length, 1, 't=15000 恰一次合格 work flavor（S01 expect one_eligible_work_flavor）');
  assert.equal(h.reqAt(fx2, 'work').meta.phase, 'subagent', '台词携带当前真实相位');
  assert.deepEqual(statusFx(fx2), [], 'tick 不产生额外 status');
  h.setT(15001); h.evt({ type: 'grant.granted', grantId: 'g1', candidateId: h.reqAt(fx2, 'work').meta.requestId });
  h.setT(15002); h.ack('g1', 'displayed');
  assert.equal(h.snap().work.nextInMs, 15000, '再次 ack 重采样 15002+15000=30002');

  // 同相位长时 + 每 tick 轮询：只允许到期一次（T024）
  h.task('s1', 'thinking', 4, { turnId: 'T0' });
  h.task('s1', 'typing', 5, { turnId: 'T0' });
  h.task('s1', 'tool', 6, { turnId: 'T0' });
  for (const tt of [20000, 25000, 30000]) { h.setT(tt); assert.deepEqual(speaks(h.tick()), [], tt + ' 未到期不发言'); }
  h.setT(30001);
  assert.deepEqual(speaks(h.tick()), [], '30001 差 1ms 不发言');
  h.setT(30002);
  const fx3 = h.tick();
  assert.equal(speaks(fx3).length, 1, '到期恰好一条（T024 不每 tick 发言）');
  assert.equal(h.reqAt(fx3, 'work').semanticId, 'work:tool');
});

test('T021 chatty 上界：rng 取上界 → 窗口恰 40000，39999 不发', () => {
  const h = H({ rng: rngMax });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1);
  assert.equal(h.snap().work.nextInMs, 40000);
  h.setT(39999); assert.deepEqual(speaks(h.tick()), []);
  h.setT(40000); assert.ok(h.speak(h.tick()), '40000 整到期');
});

test('T022 安静窗：[90000,240000] 下界/上界两侧 ±1ms', () => {
  for (const [rng, expect] of [[rngZero, 90000], [rngMax, 240000]]) {
    const h = H({ cfg: { companion: { workMode: 'quiet' } }, rng });
    h.roster(['p1']); h.focus(true); h.activity('input');
    h.task('s1', 'thinking', 1);
    assert.equal(h.snap().work.nextInMs, expect, 'quiet 首窗 ' + expect);
    h.setT(expect - 1); assert.deepEqual(speaks(h.tick()), []);
    h.setT(expect); assert.ok(h.speak(h.tick()), expect + ' 整到期');
  }
});

test('T031 模式切换重采样：chatty→quiet 用上次 ack 重新采样，最早不早于当前（禁止立即连发）', () => {
  const h = H({ t0: -15000 });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1);
  h.setT(0); const fx = h.tick();                     // 首窗 -15000+15000=0
  h.setT(1); h.evt({ type: 'grant.granted', grantId: 'g0', candidateId: h.reqAt(fx, 'work').meta.requestId });
  h.setT(2); h.ack('g0', 'displayed');                // lastAckAt=2
  h.cfg.companion.workMode = 'quiet';
  h.setT(50000); h.evt({ type: 'config.changed' });
  assert.equal(h.snap().work.nextInMs, 40002, '重采样 max(50000, 2+90000)=90002 → 最早不早于当前');
  h.setT(90001); assert.deepEqual(speaks(h.tick()), []);
  h.setT(90002);
  assert.equal(h.reqAt(h.tick(), 'work').meta.workMode, 'quiet', '切换后按新窗发言');
});

test('T032 workMode=status：只有真实标签投影，无台词窗无发言', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  const fx = h.task('s1', 'thinking', 1);
  assert.deepEqual(snap(statusFx(fx)), [{ effect: 'status', actorKey: 'p1', phase: 'thinking' }]);
  assert.equal(h.snap().work.nextInMs, null, 'status 档无台词窗');
  h.task('s1', 'tool', 2);
  h.setT(30000); assert.deepEqual(snap(h.tick()), []);
  h.setT(300000); assert.deepEqual(speaks(h.tick()), [], '长时轮询永不发言');
});

test('T033 workMode=animation：相位动画按 sid:turnId:phase 去重，动画去重 LRU=8 实际有界，无人格台词', () => {
  const h = H({ cfg: { companion: { workMode: 'animation' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  let seq = 0;
  const step = (turnId, phase) => h.evt({ type: 'task.snapshot', sid: 's1', turnId, phase, seq: ++seq });
  const animKeys = fx => anims(fx).map(a => a.animId);
  // 1..8：填满动画去重 LRU（4 个 turn × 2 相位）
  assert.deepEqual(animKeys(step('u1', 'thinking')), ['think']);
  assert.deepEqual(animKeys(step('u1', 'tool')), ['tool']);
  assert.deepEqual(animKeys(step('u2', 'thinking')), ['think']);
  assert.deepEqual(animKeys(step('u2', 'tool')), ['tool']);
  assert.deepEqual(animKeys(step('u3', 'thinking')), ['think']);
  assert.deepEqual(animKeys(step('u3', 'tool')), ['tool']);
  assert.deepEqual(animKeys(step('u4', 'thinking')), ['think']);
  assert.deepEqual(animKeys(step('u4', 'tool')), ['tool']);
  // 9：u1:thinking 仍在缓存（命中不重发、不换新）
  assert.deepEqual(anims(step('u1', 'thinking')), []);
  // 10：新键 u5:typing 入列（第 9 键）→ 逐出最旧 u1:thinking
  assert.deepEqual(animKeys(step('u5', 'typing')), ['type']);
  // 11：u1:thinking 已被逐出 → 再次入列重发（LRU=8 有界而非永久去重）
  assert.deepEqual(animKeys(step('u1', 'thinking')), ['think']);
  for (const tt of [30000, 300000]) { h.setT(tt); assert.deepEqual(speaks(h.tick()), [], 'animation 档无人格台词'); }
});

test('T034 workMode=off：关整个工作气泡投影（status/anim/台词全无）', () => {
  const h = H({ cfg: { companion: { workMode: 'off' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  assert.deepEqual(snap(h.task('s1', 'thinking', 1)), [], 'off 不投影');
  assert.deepEqual(snap(h.task('s1', 'tool', 2)), []);
  assert.equal(h.snap().work.nextInMs, null);
  h.setT(15000); assert.deepEqual(snap(h.tick()), []);
  const fxt = h.evt({ type: 'task.terminal', sid: 's1', turnId: 's1-t1', kind: 'success', verified: true, isWholeGoal: true });
  assert.deepEqual(statusFx(fxt), [], 'off 无终态投影');
  assert.deepEqual(anims(fxt), [], 'off 无终态动画');
  assert.deepEqual(speaks(fxt), [], 'off 无终态庆祝');
  assert.deepEqual(fxt.filter(e => e.effect === 'bubble' && e.op === 'clear').length, 1,
    'verified 终态的 flavor 清理属事实通道，独立于 off 档（D2 §3 factsIndependent，清空气泡为幂等安全动作）');
});

test('T035 审批等待：waiting 排窗但到期必丢（不在审批期发言）；批准恢复 typing 后可发言', () => {
  const h = H();
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'waiting', 1);
  assert.equal(h.snap().work.nextInMs, 15000, 'waiting 属 busy → 排窗');
  h.setT(20000);
  assert.deepEqual(snap(h.tick()), [], 'waiting 非 active 族 → deadline 丢弃（不补播）');
  assert.equal(h.snap().work.nextInMs, null);
  h.task('s1', 'typing', 2);                           // 批准恢复
  assert.equal(h.snap().work.nextInMs, 15000, 'busy 中重新排窗（绝对 35000，相对 15000）');
  h.setT(35000);
  assert.equal(h.reqAt(h.tick(), 'work').meta.phase, 'typing');
});

test('T030 重复/乱序：相同与更旧 seq 的快照整体丢弃，不回放不投影', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'tool', 5);
  assert.deepEqual(snap(h.evt({ type: 'task.snapshot', sid: 's1', turnId: 's1-t1', phase: 'thinking', seq: 5 })), [], '相同 seq 丢弃');
  assert.deepEqual(snap(h.evt({ type: 'task.snapshot', sid: 's1', turnId: 's1-t1', phase: 'thinking', seq: 4 })), [], '更旧 seq 丢弃');
  assert.equal(h.snap().tasks[0].phase, 'tool', '相位不被旧包改写');
  assert.deepEqual(snap(h.evt({ type: 'task.snapshot', sid: 's1', turnId: 's1-t1', phase: 'thinking', seq: 6 })), [
    { effect: 'status', actorKey: 'p1', phase: 'thinking' }
  ], '新 seq 正常投影');
});

/* ==================== 3. verified 终态（S02） ==================== */
test('S02 终态真值：中间结果不庆祝；wholeGoal 但工作通道冷却中不发；冷却后真实完成恰好一次（T025-T028）', () => {
  const h = H();
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1, { turnId: 'T1' });       // 首窗 nextAt=15000（rng=0）→ 工作通道冷却中
  h.setT(1000);
  const fx1 = h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T1', kind: 'success', verified: true, isWholeGoal: false });
  assert.deepEqual(snap(fx1), [
    { effect: 'status', actorKey: 'p1', phase: 'success' },
    { effect: 'anim', actorKey: 'p1', reqId: fx1[1].reqId, animId: 'cheer' },
    { effect: 'bubble', op: 'clear', actorKey: 'p1', lines: { flavor: 1 } }
  ], 'verified 中间结果：事实投影 + 庆祝动画 + 清不兼容 flavor，无庆祝发言（S02 no_goal_celebration / T027）');
  assert.equal(h.snap().tasks[0].phase, 'idle', 'verified 终态任务相位回 idle');
  h.setT(2000);
  const fx2 = h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T1', kind: 'error', verified: true, isWholeGoal: true });
  assert.deepEqual(speaks(fx2), [], '工作通道冷却中（nextAt 未到）→ 不发 new flavor（S02 no_new_flavor）');
  assert.deepEqual(statusFx(fx2), [{ effect: 'status', actorKey: 'p1', phase: 'error' }], '事实通道 error 照发（fact_error）');
  assert.deepEqual(anims(fx2).map(a => a.animId), ['error'], 'verified error 事实动画');
  h.setT(15000);
  const fx3 = h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T2', kind: 'success', verified: true, isWholeGoal: true });
  const req = h.reqAt(fx3, 'terminal');
  assert.equal(req.semanticId, 'terminal:success', '冷却过后 wholeGoal verified → terminal 表现恰好一次（T028）');
  assert.equal(h.snap().work.awaiting, true);
  h.setT(15001);
  const bfx = h.evt({ type: 'grant.granted', grantId: 'gt', candidateId: req.meta.requestId });
  assert.deepEqual(snap(bubbles(bfx)[0]), {
    effect: 'bubble', op: 'show', actorKey: 'p1', lines: {}, semanticId: 'terminal', ttlMs: 10000, priority: 2, requestId: req.meta.requestId
  }, 'terminal 气泡 ttl=10000（实现选择：下一终态/状态切换提前清）、优先级 2');
  h.setT(15002); h.ack('gt', 'displayed');
  h.setT(15003);
  assert.deepEqual(snap(h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T2', kind: 'success', verified: true, isWholeGoal: true })), [],
    '同 sid:turnId:kind 终态去重：重复零效果（T030 不回放）');
});

test('T029 取消/未验证终态：cancelled 不假庆祝；verified=false 只投影不清 flavor 不改相位', () => {
  const h = H();
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'tool', 1, { turnId: 'T1' });
  h.setT(100);
  const fxu = h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T1', kind: 'success', verified: false, isWholeGoal: true });
  assert.deepEqual(snap(fxu), [{ effect: 'status', actorKey: 'p1', phase: 'success' }],
    '未验证终态只投影：不清 flavor、不庆祝、不记副作用（裁决 2）');
  assert.equal(h.snap().tasks[0].phase, 'tool', '相位不被未验证终态改写');
  h.setT(200);
  const fxc = h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T1', kind: 'cancelled', verified: true, isWholeGoal: true });
  assert.deepEqual(speaks(fxc), [], 'cancelled 即使 wholeGoal 也不发成功/失败庆祝');
  assert.deepEqual(snap(statusFx(fxc)), [{ effect: 'status', actorKey: 'p1', phase: 'cancelled' }]);
  assert.deepEqual(snap(fxc.filter(e => e.effect === 'bubble')), [
    { effect: 'bubble', op: 'clear', actorKey: 'p1', lines: { flavor: 1 } }
  ], 'verified cancelled 清 flavor 但无庆祝发言');
  assert.equal(h.snap().tasks[0].phase, 'idle', 'verified 终态相位回 idle');
});

test('终态去重 LRU=1024 实际有界：1025 个不同 turn 后首个 turn 的终态可再次处理（item 14）', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'tool', 1, { turnId: 'anchor' });
  for (let i = 1; i <= 1025; i++) {
    h.evt({ type: 'task.terminal', sid: 's1', turnId: 'k' + i, kind: 'success', verified: true, isWholeGoal: false });
  }
  assert.deepEqual(snap(h.evt({ type: 'task.terminal', sid: 's1', turnId: 'k1025', kind: 'success', verified: true, isWholeGoal: false })), [],
    '最近 1024 个仍在去重表内 → 零效果');
  const fx = h.evt({ type: 'task.terminal', sid: 's1', turnId: 'k1', kind: 'success', verified: true, isWholeGoal: false });
  assert.deepEqual(snap(statusFx(fx)), [{ effect: 'status', actorKey: 'p1', phase: 'success' }], 'k1 已被逐出 → 再次处理（有界非无限）');
});

test('FIX-A 回归：verified wholeGoal 终态在 pause/DND/composing/失焦下一律不庆祝，事实投影照常', () => {
  const mk = () => {
    const h = H({ cfg: { quietHours: { enabled: true, start: '23:00', end: '06:00' } } });
    h.roster(['p1']); h.focus(true); h.activity('input');
    h.task('s1', 'thinking', 1, { turnId: 'T1' });
    return h;
  };
  const term = h => h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T1', kind: 'success', verified: true, isWholeGoal: true });
  {
    const h = mk();
    h.evt({ type: 'pause', on: true });
    const fx = term(h);
    assert.deepEqual(speaks(fx), [], 'paused 不庆祝');
    assert.equal(statusFx(fx).length, 1, '事实投影不受影响');
  }
  {
    const h = mk();
    h.setWall(W(2026, 12, 6, 23, 30, 0));
    const fx = term(h);
    assert.deepEqual(speaks(fx), [], 'DND/深夜不庆祝（深夜只允许显式 lateNight）');
    assert.equal(statusFx(fx).length, 1);
  }
  {
    const h = mk();
    h.activity('composing');
    assert.deepEqual(speaks(term(h)), [], '输入中不庆祝');
  }
  {
    const h = mk();
    h.focus(false);
    assert.deepEqual(speaks(term(h)), [], '失焦不庆祝');
  }
});

/* ==================== 4. 闲聊资格门全表（S03/T036-T043） ==================== */
test('闲聊基线：首个合格机会排窗，±1ms 精确到期，开机首聊借为问候（T038）', () => {
  const h = H();
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.setT(1); h.tick();
  assert.equal(h.snap().idle.kind, 'greeting', '首个合格机会借为开机问候');
  assert.equal(h.snap().idle.deadlineInMs, 300000, 'rng=0 → idleNormal 下界');
  for (const tt of [60000, 120000, 180000, 240000]) { h.setT(tt); h.activity('input'); }   // 活跃间隔 ≤120s 保 active
  h.setT(299999);
  assert.deepEqual(speaks(h.tick()), [], '差 1ms 不发言');
  assert.equal(h.snap().idle.deadlineInMs, 2, 'deadline 保留（300001-299999）');
  h.setT(300001);
  const fx = h.tick();
  assert.equal(h.reqAt(fx, 'greeting').semanticId, 'greeting', '到期恰好一条');
  assert.equal(h.snap().idle.bootGreetPending, false, '发出即消费（同 engine 生命周期一次）');
});

test('闲聊资格门全表：busy/unknown/Goal/composing/modal/pause/DND/away/长空闲/off/无可发言目标各门逐一阻断（T036/T037/T040/T048）', () => {
  const gates = [
    ['busy 任务', h => h.task('s1', 'tool', 1)],
    ['unknown 任务', h => h.task('s1', 'unknown', 1)],
    ['后台 Goal 活跃', h => h.evt({ type: 'goal.state', goalId: 'g', status: 'active' })],
    ['输入中', h => h.activity('composing')],
    ['弹窗中', h => h.activity('modal')],
    ['暂停', h => h.evt({ type: 'pause', on: true })],
    ['DND', h => { h.cfg.quietHours = { enabled: true, start: '00:00', end: '23:59' }; }],
    ['失焦离开', h => h.focus(false)],
    ['用户空闲>120s', h => null],   // 用例内不发保活 ping
    ['idleMode=off', h => { h.cfg.companion.idleMode = 'off'; }],
    ['唯一目标手动熟睡', h => { h.evt({ type: 'sleep.intent', petKey: 'p1', intent: 'manual', on: true }); h.evt({ type: 'sleep.phase', petKey: 'p1', phase: 'loop' }); }]
  ];
  for (const [name, apply] of gates) {
    const keepActive = name !== '用户空闲>120s';
    const h = H({ cfg: { companion: { workMode: 'status' } } });   // status 档排除 work flavor 发言干扰
    h.roster(['p1']); h.focus(true); h.activity('input');
    h.setT(1); h.tick();
    assert.ok(h.snap().idle.deadlineInMs !== null || name === 'idleMode=off', name + ': 基线已排窗');
    if (keepActive) for (const tt of [120000, 240000, 360000]) { h.setT(tt); h.activity('input'); }
    apply(h);
    h.setT(400000);
    const fx = h.tick();
    assert.deepEqual(speaks(fx), [], name + ': 不发闲聊');
    assert.equal(h.snap().idle.deadlineInMs, null, name + ': 条件中断取消 deadline（恢复重排、不补播）');
  }
});

test('S03 忙碌打断与恢复重排：deadline 取消不补播，恢复后重新抽样新窗（T042）', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.setT(1); h.tick();                                  // deadline=300001（问候位未消费 → kind greeting）
  h.setT(240000); h.activity('input');
  h.setT(299999); h.task('s1', 'tool', 1);              // 忙碌进入 → idle deadline 取消
  assert.equal(h.snap().idle.deadlineInMs, null, 'idle deadline 取消');
  h.setT(300000);
  assert.deepEqual(speaks(h.tick()), [], '300000 无 idle 发言（S03 expect no_idle_speech）');
  h.setT(360000); h.activity('input');
  h.task('s1', 'idle', 2);                              // 回到空闲（S03 expect resample_idle_deadline）
  h.setT(360001); h.tick();
  assert.equal(h.snap().idle.deadlineInMs, 300000, '恢复重新抽样：360001+300000');
  for (const tt of [420000, 480000, 540000, 600000]) { h.setT(tt); h.activity('input'); }
  h.setT(600001); assert.deepEqual(speaks(h.tick()), [], '不补播：新窗未到不发');
  h.setT(660001);
  const fx = h.tick();
  assert.equal(h.speak(fx).kind, 'greeting', '新窗到期发言（问候位此 engine 未消费 → 借恢复后首个合格机会，推导自 D2「首次符合机会可用问候替代」）');
});

test('T043 隐藏/失焦恢复：deadline 取消，回归后重排新窗不补播；短抖动不产生回归候选（T067 同构）', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.setT(1); h.tick();
  h.setT(1000); h.focus(false);                          // 隐藏
  assert.equal(h.snap().idle.deadlineInMs, null);
  h.setT(2000); h.focus(true);                           // 回归：awayDur 1000ms < 180s
  assert.deepEqual(h.snap().candidates, [], '窗口间短抖动不算离开应用（T067）');
  h.setT(2001); h.tick();
  assert.equal(h.snap().idle.deadlineInMs, 300000, '回归后重新抽样');
  h.setT(400000); assert.deepEqual(speaks(h.tick()), [], '不补播');
});

test('T040 idleMode=off：永不排窗，开机问候位长期保留（无自动闲聊/启动问候）', () => {
  const h = H({ cfg: { companion: { idleMode: 'off' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  for (const tt of [1, 300000, 3600000]) {
    h.setT(tt);
    h.tick();
    const sn = h.snap();
    assert.equal(sn.idle.mode, 'off');
    assert.equal(sn.idle.deadlineInMs, null, tt + ' 不排');
    assert.equal(sn.idle.bootGreetPending, true, tt + ' 问候位未消费');
    assert.deepEqual(sn.candidates, []);
  }
});

test('T041 custom 窗：钳 [2,120] 且窗 [n,n+3]min（含未配置默认 8）', () => {
  const cases = [[1, 120000], [2, 120000], [50, 3000000], [120, 7200000], [500, 7200000], [undefined, 480000]];
  for (const [cm, lo] of cases) {
    const h = H({ cfg: { companion: { idleMode: 'custom', customMin: cm } } });
    h.roster(['p1']); h.focus(true); h.activity('input');
    h.setT(1); h.tick();
    assert.equal(h.snap().idle.deadlineInMs, lo, 'customMin=' + cm + ' 下界 ' + lo);
  }
  const h = H({ cfg: { companion: { idleMode: 'custom', customMin: 2 } }, rng: rngMax });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.setT(1); h.tick();
  assert.equal(h.snap().idle.deadlineInMs, 300000, 'n=2 上界 (2+3)*60000');
});

test('T036 后台 Goal 解除后恢复闲聊资格', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.evt({ type: 'goal.state', goalId: 'g1', status: 'active' });
  assert.equal(h.snap().goalActive, true);
  h.setT(1); h.tick();
  assert.equal(h.snap().idle.deadlineInMs, null, 'Goal 活跃不排窗');
  h.evt({ type: 'goal.state', goalId: 'g1', status: 'done' });
  h.setT(2); h.tick();
  assert.ok(h.snap().idle.deadlineInMs !== null, 'Goal 结束恢复排窗');
  assert.equal(h.snap().idle.eligible, true);
});

/* ==================== 5. 开机问候 ==================== */
test('开机问候只借第一次合格闲聊机会：忙碌顺延不打独立定时；此后回 idle 且 config.changed 不复活（T045）', () => {
  const h = H();
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.setT(1); h.tick();
  assert.equal(h.snap().idle.kind, 'greeting');
  h.setT(1000); h.task('s1', 'tool', 1);                 // 忙碌打断
  h.setT(2000); assert.equal(h.snap().idle.deadlineInMs, null, '不独立定时：忙碌即无窗');
  h.setT(3000); h.task('s1', 'idle', 2);
  h.setT(3001); h.tick();
  assert.equal(h.snap().idle.kind, 'greeting', '恢复后仍是问候（尚未消费）');
  assert.equal(h.snap().idle.deadlineInMs, 300000, '恢复重排 3001+300000（到期绝对时刻 303001）');
  for (const tt of [60000, 120000, 180000, 240000, 302000]) { h.setT(tt); h.activity('input'); }
  h.setT(303000);
  assert.deepEqual(speaks(h.tick()), [], '差 1ms 不发言');
  h.setT(303001);
  const fx = h.tick();
  assert.equal(h.reqAt(fx, 'greeting').kind, 'greeting', '顺延后借同一机会发言');
  assert.equal(h.snap().idle.bootGreetPending, false);
  h.setT(303002); h.grant(fx, 'greeting', 'g1'); h.ack('g1', 'displayed');
  h.setT(303003); h.tick();
  assert.equal(h.snap().idle.kind, 'idle', '之后回 idle');
  h.evt({ type: 'config.changed' });                     // 热更新多次
  h.setT(303004); h.tick();
  assert.equal(h.snap().idle.kind, 'idle', '问候不因热更新复活（T045 同 appSession 最多一次）');
});

/* ==================== 6. 回归关怀（S05） ==================== */
test('S05 回归边界：away=180000 严格不触发；180001 触发一次候选（T066）', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.setT(0); h.focus(false);                             // app.away
  h.setT(180000); h.focus(true);
  assert.deepEqual(h.snap().candidates, [], '恰好 180s 不触发（S05 no_return_greeting）');
  h.setT(200000); h.focus(false);
  h.setT(380001); h.focus(true);
  const cands = h.snap().candidates;
  assert.equal(cands.length, 1, '180001 触发（S05 one_return_candidate）');
  assert.equal(cands[0].kind, 'return');
  assert.ok(cands[0].expiresInMs <= 60000 && cands[0].expiresInMs >= 59999, '候选 TTL 60000');
  h.setT(380002);
  assert.equal(h.reqAt(h.tick(), 'return').kind, 'return', '合格 gap 泵发');
});

test('回归双门与政策门：care.enabled / returnGreeting / paused / DND 各自单独阻断；每 epoch 一次、同类候选仅最新（T072）', () => {
  const mk = over => H(Object.assign({ cfg: { companion: { workMode: 'status' } } }, over ? { cfg: Object.assign({ companion: { workMode: 'status' } }, over) } : {}));
  const awayReturn = (h, t0, t1) => { h.setT(t0); h.focus(false); h.setT(t1); h.focus(true); };
  {
    const h = mk({ care: { enabled: false } });
    h.roster(['p1']); h.focus(true); h.activity('input');
    awayReturn(h, 1000, 200000);
    assert.deepEqual(h.snap().candidates, [], 'care.enabled=false 无回归关怀');
  }
  {
    const h = mk({ care: { returnGreeting: false } });
    h.roster(['p1']); h.focus(true); h.activity('input');
    awayReturn(h, 1000, 200000);
    assert.deepEqual(h.snap().candidates, [], 'returnGreeting=false 无回归关怀');
  }
  {
    const h = mk();
    h.roster(['p1']); h.focus(true); h.activity('input');
    h.evt({ type: 'pause', on: true });
    awayReturn(h, 1000, 200000);
    assert.deepEqual(h.snap().candidates, [], 'paused 无回归关怀');
  }
  {
    const h = mk({ quietHours: { enabled: true, start: '00:00', end: '23:59' } });
    h.roster(['p1']); h.focus(true); h.activity('input');
    awayReturn(h, 1000, 200000);
    assert.deepEqual(h.snap().candidates, [], 'DND 无回归关怀');
  }
  {
    const h = mk();
    h.roster(['p1']); h.focus(true); h.activity('input');
    awayReturn(h, 1000, 200000);                          // epoch1 → 候选1
    assert.equal(h.snap().candidates.length, 1);
    const id1 = h.snap().candidates[0].id;
    awayReturn(h, 300000, 500000);                        // epoch2 → 重新评估
    assert.equal(h.snap().candidates.length, 1, '每类候选仅最新 1');
    assert.notEqual(h.snap().candidates[0].id, id1, 'epoch2 产生新候选（每离开 epoch 一次）');
  }
});

test('T068 回归候选过期：60s 内无机会即丢弃，不再重复问候', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.setT(1000); h.focus(false);
  h.setT(200000); h.focus(true);                          // awayDur 199000 → return 候选（expires 260000）
  assert.equal(h.snap().candidates.length, 1);
  h.setT(259999); h.tick();
  assert.equal(h.snap().candidates.length, 1, 'TTL 内保留');
  h.setT(260000); h.tick();
  assert.deepEqual(h.snap().candidates, [], '过期即清（无机会就丢弃，不补播）');
});

/* ==================== 7. 久坐关怀 ==================== */
function sedentarySetup(h) {
  h.roster(['p1']); h.focus(true); h.activity('input');   // lastActivityAt=0
  h.setT(1); h.tick();                                    // startAt=0
}
const pings = (h, from, to) => { for (let tt = from; tt <= to; tt += 60000) { h.setT(tt); h.activity('input'); } };

test('T058 久坐阈值：25min 连续在场 ±1ms 精确触发一次；实际展示 ack 后本段重计', () => {
  const h = H({ cfg: { companion: { workMode: 'status', idleMode: 'off' }, care: { stalled: false } } });
  sedentarySetup(h);
  pings(h, 60000, 1440000);
  h.setT(1499999);
  assert.deepEqual(speaks(h.tick()), [], '差 1ms 不触发');
  h.setT(1500000);
  const fx = h.tick();
  assert.equal(h.reqAt(fx, 'sedentary').meta.attach, false, '无工作中任务 → 不附加');
  assert.equal(h.snap().sedentary.fired, true);
  h.setT(1500001);
  assert.deepEqual(speaks(h.tick()), [], '同段不重复（fired）');
  // grant + displayed ack → 本段重计 + 关怀共享冷却记账
  h.setT(1500002); h.grant(fx, 'sedentary', 'gs');
  h.setT(1500003); h.ack('gs', 'displayed');
  const sn = h.snap();
  assert.equal(sn.sedentary.forMs, 0, 'ack 后本段重计');
  assert.equal(sn.sedentary.fired, false);
  assert.equal(sn.cooldowns.careInMs, 900000, '关怀共享 15min 从实际展示起算');
  pings(h, 1560000, 2940000);
  h.setT(3000002);
  assert.deepEqual(speaks(h.tick()), [], '重计未满 25min 不再触发（1500003+1500000=3000003）');
  h.setT(3000003);
  assert.equal(h.reqAt(h.tick(), 'sedentary').kind, 'sedentary', '重计满 25min 再次触发');
});

test('T060 休息重置：活跃间隔 >120s 重置计时；用户空闲（>120s 无活动）同样重置', () => {
  const h = H({ cfg: { companion: { workMode: 'status', idleMode: 'off' }, care: { stalled: false } } });
  sedentarySetup(h);
  h.setT(120001); h.activity('input');                    // 间隔 120001ms > 120s → 真实休息
  h.setT(120002); h.tick();
  assert.equal(h.snap().sedentary.forMs, 1, 'startAt 重置为 120001');
  pings(h, 180000, 1560000);
  h.setT(1620000);
  assert.deepEqual(speaks(h.tick()), [], '1620000 差 1ms（120001+1500000=1620001）');
  h.setT(1620001);
  assert.equal(h.reqAt(h.tick(), 'sedentary').kind, 'sedentary', '重置后满 25min 触发');
  const h2 = H({ cfg: { companion: { workMode: 'status', idleMode: 'off' }, care: { stalled: false } } });
  sedentarySetup(h2);
  h2.setT(1500000); h2.tick();                            // 无活动 >120s → presence idle → startAt 清
  assert.equal(h2.snap().sedentary.forMs, null, '空闲视为真实休息，计时清零');
});

test('久坐不在输入/审批期打扰：门禁期计时照走，解除后立即补上候选', () => {
  const h = H({ cfg: { companion: { workMode: 'status', idleMode: 'off' }, care: { stalled: false } } });
  sedentarySetup(h);
  pings(h, 60000, 1440000);
  h.setT(1499999); h.activity('composing');
  h.setT(1500000);
  assert.deepEqual(speaks(h.tick()), [], '输入中不打扰');
  h.setT(1500001); h.activity('input');                   // 解除 composing
  h.setT(1500002);
  assert.equal(h.reqAt(h.tick(), 'sedentary').kind, 'sedentary', '解除后立即出候选');
  const h2 = H({ cfg: { companion: { workMode: 'status', idleMode: 'off' }, care: { stalled: false } } });
  sedentarySetup(h2);
  pings(h2, 60000, 1440000);
  h2.setT(1499999); h2.task('s1', 'waiting', 1);
  h2.setT(1500000);
  assert.deepEqual(speaks(h2.tick()), [], '审批等待期不打扰');
  h2.setT(1500001); h2.task('s1', 'typing', 2);
  h2.setT(1500002);
  assert.equal(h2.reqAt(h2.tick(), 'sedentary').kind, 'sedentary');
});

test('久坐候选 TTL=120000：denied 后候选保留至 TTL 过期即清', () => {
  const h = H({ cfg: { companion: { workMode: 'status', idleMode: 'off' }, care: { stalled: false } } });
  sedentarySetup(h);
  pings(h, 60000, 1440000);
  h.setT(1500000); h.tick();                              // 候选 + 泵发（租约）
  assert.equal(h.snap().candidates[0].kind, 'sedentary');
  assert.ok(h.snap().candidates[0].expiresInMs <= 120000);
  h.evt({ type: 'grant.denied', kind: 'sedentary' });     // 拒收 → 候选留池（保守锁）
  h.setT(1619999); h.tick();
  assert.equal(h.snap().candidates.length, 1, 'TTL 内保留');
  h.setT(1620000); h.tick();
  assert.deepEqual(h.snap().candidates, [], '过期清理');
});

/* ==================== 8. 卡住关怀（S11） ==================== */
test('S11 卡住阈值：480000ms ±1ms 精确；进展恢复即时取消候选并重置（T061/T065）', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'tool', 1, { progressSupported: true, progressMarker: '1' });   // marker 变化 → stallSince=0
  h.setT(479999); h.tick();
  assert.deepEqual(h.snap().candidates, [], '差 1ms 无卡住候选');
  h.setT(480000);
  const fx = h.tick();
  const req = h.reqAt(fx, 'stalled');
  assert.equal(h.snap().candidates[0].kind, 'stalled', 'S11 expect stall_candidate');
  const cid = h.snap().candidates[0].id;
  h.setT(480001);
  const fx2 = h.evt({ type: 'task.progress', sid: 's1', turnId: 's1-t1', progressMarker: '2', progressSupported: true });
  assert.deepEqual(snap(cancels(fx2)), [
    { effect: 'cancel', scope: 'candidate:' + cid },
    { effect: 'cancel', scope: 'grant:' + req.meta.requestId }
  ], '进展变化立即取消候选与在途租约（S11 expect cancel_candidate）');
  assert.deepEqual(h.snap().candidates, [], '候选出池');
  const sn = h.snap();
  assert.equal(sn.tasks[0].stallFired, false, 'episode 重置');
  assert.equal(sn.tasks[0].stallForMs, 0, '时钟重置');
  // 新 episode：进展标记再变化重置后 480000ms 可再入池；首段未 ack 租约被 sweep 后有 15min 关怀保守锁，锁过即泵发
  h.setT(960001); h.evt({ type: 'task.progress', sid: 's1', turnId: 's1-t1', progressMarker: '3', progressSupported: true });
  h.setT(1440001);
  const fx3 = h.tick();
  assert.equal(h.reqAt(fx3, 'stalled').kind, 'stalled', '960001+480000 新 episode 再次触发（保守锁 1384000 已过）');
});

test('T063 无可信进展信号/非前台任务：progressSupported=false 与非 primary 的 progress 一律禁判', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'tool', 1);                                // 未声明 progressSupported
  h.evt({ type: 'task.progress', sid: 's1', turnId: 's1-t1', progressMarker: 'x', progressSupported: false });
  h.setT(2000000); h.tick();
  assert.deepEqual(h.snap().candidates, [], '无心跳来源禁判卡住，不猜测');
  const h2 = H({ cfg: { companion: { workMode: 'status' } } });
  h2.roster(['p1']); h2.focus(true); h2.activity('input');
  h2.task('sA', 'tool', 1, { progressSupported: true, progressMarker: '1' });
  h2.task('sB', 'thinking', 1);                           // primary 切到 sB
  h2.setT(1000000); h2.tick();
  assert.deepEqual(h2.snap().candidates.filter(c => c.kind === 'stalled'), [], '只有前台当前任务可判卡住');
});

test('T064 审批/相位离开 active 族：卡住 episode 清除，回 active 重新计时', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'tool', 1, { progressSupported: true, progressMarker: '1' });
  h.setT(100000); h.tick();
  h.setT(100001); h.task('s1', 'waiting', 2);             // 转审批：离开可判相位
  assert.equal(h.snap().tasks[0].stallForMs, null, 'stallSince 清零');
  h.setT(100002); h.task('s1', 'tool', 3, { progressMarker: '1' });   // 回 active（marker 未变）
  h.setT(100003); h.tick();                               // stallSince 从此重计
  h.setT(580002);
  assert.deepEqual(h.snap().candidates, [], '重新计时未满 8min');
  h.setT(580003);
  assert.equal(h.reqAt(h.tick(), 'stalled').kind, 'stalled', '100003+480000 精确触发');
});

test('卡住一次 episode 一次 + DND 期间计时照走、出窗即补（不重复不堆积）', () => {
  const h = H({ cfg: { companion: { workMode: 'status' }, quietHours: { enabled: true, start: '00:00', end: '12:00' } } });
  h.setWall(W(2026, 12, 6, 1, 0, 0));
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'tool', 1, { progressSupported: true, progressMarker: '1' });
  h.setT(480000); h.tick();
  assert.deepEqual(h.snap().candidates, [], 'DND 中不出候选（计时未断）');
  h.setWall(W(2026, 12, 6, 13, 0, 0));                    // 出静默窗
  h.setT(480001);
  const fx = h.tick();
  assert.equal(h.reqAt(fx, 'stalled').kind, 'stalled', '出窗立即补上（episode 一次）');
  h.setT(480002); h.grant(fx, 'stalled', 'x');            // 占住租约
  h.setT(600000);
  assert.deepEqual(speaks(h.tick()), [], 'episode 内不二次触发（stallFired）');
});

/* ==================== 9. 深夜关怀 ==================== */
test('T070 夜间例外：23:30 起连续 active 工作 10min ±1ms 触发一次/夜段；次日新夜段可再触发', () => {
  const h = H({ cfg: { companion: { workMode: 'status' }, care: { lateNight: true } }, wall0: W(2026, 12, 6, 23, 30, 0) });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1);
  h.setT(1); h.tick();                                    // 夜段 key 记账 + startAt=1
  h.setT(600000);
  assert.deepEqual(h.snap().candidates.filter(c => c.kind === 'lateNight'), [], '差 1ms 不触发');
  h.setT(600001);
  assert.equal(h.reqAt(h.tick(), 'lateNight').kind, 'lateNight', '恰好 10min 触发');
  assert.equal(h.snap().night.fired, true, '每夜段一次');
  h.setT(700000); h.tick();
  assert.equal(h.snap().candidates.filter(c => c.kind === 'lateNight').length, 1, '不重复入池');
  h.setWall(W(2026, 12, 7, 23, 30, 0));
  h.setT(1000000); h.task('s1', 'thinking', 2);           // 保持 busy，key 切换重记
  h.setT(1000001); h.tick();
  h.setT(1600001);
  assert.equal(h.reqAt(h.tick(), 'lateNight').kind, 'lateNight', '新夜段重新一次（key=23:00 所在日期）');
});

test('T069/T071 深夜默认关、暂停优先于例外', () => {
  {
    const h = H({ cfg: { companion: { workMode: 'status' } }, wall0: W(2026, 12, 6, 23, 30, 0) });   // lateNight 缺省 false
    h.roster(['p1']); h.focus(true); h.activity('input');
    h.task('s1', 'thinking', 1);
    h.setT(1); h.tick(); h.setT(2000000); h.tick();
    assert.deepEqual(h.snap().candidates, [], 'T069 零深夜关怀');
  }
  {
    const h = H({ cfg: { companion: { workMode: 'status' }, care: { lateNight: true } }, wall0: W(2026, 12, 6, 23, 30, 0) });
    h.roster(['p1']); h.focus(true); h.activity('input');
    h.task('s1', 'thinking', 1);
    h.setT(1); h.tick();
    h.evt({ type: 'pause', on: true });
    h.setT(700000); h.tick();
    assert.deepEqual(h.snap().candidates, [], 'T071 暂停优先，不例外发言');
    h.evt({ type: 'pause', on: false });
    h.setT(700001);
    assert.equal(h.reqAt(h.tick(), 'lateNight').kind, 'lateNight', '解除后立即补上（计时未被暂停清断）');
  }
});

test('深夜中途开始工作：从工作开始时刻起算 10min', () => {
  const h = H({ cfg: { companion: { workMode: 'status' }, care: { lateNight: true } }, wall0: W(2026, 12, 6, 23, 30, 0) });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'idle', 1);                                // 入夜时空闲
  h.setT(1); h.tick();
  assert.equal(h.snap().night.activeForMs, null, '非 active 不起算');
  h.setT(60000); h.task('s1', 'tool', 2);                 // 23:31 开始工作
  h.setT(60001); h.tick();
  assert.equal(h.snap().night.activeForMs, 0, 'startAt=60001');
  h.setT(660000); assert.deepEqual(speaks(h.tick()), [], '差 1ms');
  h.setT(660001);
  assert.equal(h.reqAt(h.tick(), 'lateNight').kind, 'lateNight');
});

/* ==================== S04. 关怀共享冷却 ==================== */
test('S04 关怀共享冷却：sedentary ack 后 15min 内 stalled/return 候选一律不泵发；期满立即放行（T072）', () => {
  const h = H({ cfg: { companion: { workMode: 'status' }, care: { lateNight: false, stalled: true } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'tool', 1, { progressSupported: true, progressMarker: 'p1' });
  h.setT(1); h.tick();                                    // sedentary startAt=0；stallSince=0
  pings(h, 60000, 1440000);
  h.setT(1499999); h.evt({ type: 'task.progress', sid: 's1', turnId: 's1-t1', progressMarker: 'p2', progressSupported: true }); // 重置卡住时钟
  h.setT(1500000);
  const fx = h.tick();                                    // sedentary 候选 + 泵发（stall 时钟仅 1ms 不触发）
  h.setT(1500001); h.grant(fx, 'sedentary', 'g1');
  h.setT(1500002); h.ack('g1', 'displayed');              // careUntil=2400002
  h.setT(1980000);
  const fx2 = h.tick();                                   // stalled 候选入池（stallSince=1499999 → 恰 480001ms）
  assert.deepEqual(speaks(fx2), [], 'S04 expect blocked_care_cooldown：候选在池但不泵发');
  assert.equal(h.snap().candidates.some(c => c.kind === 'stalled'), true, 'stalled 候选已入池');
  h.setT(2200000); h.focus(false);
  h.setT(2399999); h.focus(true);                         // awayDur 199999 → return 候选
  h.setT(2399999);
  assert.deepEqual(speaks(h.tick()), [], 'return 候选同样被关怀冷却挡住');
  h.setT(2400001);
  assert.deepEqual(speaks(h.tick()), [], '仍差 1ms（careUntil=2400002）');
  h.setT(2400002);
  assert.equal(h.reqAt(h.tick(), 'return').kind, 'return', 'S04 expect eligible_if_global_and_scope：期满立即放行');
});

/* ==================== 10. 梗 ==================== */
test('梗：memeMode=enabled 才自动触发；同 messageId 一次；TTL 3000；气泡 ttl/优先级正确', () => {
  const h = H({ cfg: { companion: { memeMode: 'enabled', workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  {
    const h0 = H();                                        // 缺省 off
    h0.roster(['p1']); h0.focus(true); h0.activity('input');
    h0.evt({ type: 'submitted.meta', messageId: 'm0', memeId: 'kyun' });
    assert.deepEqual(h0.snap().candidates, [], 'memeMode=off 自动梗不出');
  }
  h.evt({ type: 'submitted.meta', messageId: 'm1', memeId: 'kyun' });
  assert.equal(h.snap().candidates[0].kind, 'meme');
  assert.equal(h.snap().candidates[0].expiresInMs, 3000, 'TTL 3000');
  h.evt({ type: 'submitted.meta', messageId: 'm1', memeId: 'kyun' });
  assert.equal(h.snap().candidates.length, 1, '同 messageId 一次（LRU 去重）');
  h.setT(1002);
  const fx = h.tick();
  assert.equal(h.reqAt(fx, 'meme').semanticId, 'meme:kyun');
  h.setT(1003);
  const bfx = h.grant(fx, 'meme', 'gm');
  assert.deepEqual(snap(bubbles(bfx)[0]), {
    effect: 'bubble', op: 'show', actorKey: 'p1', lines: {}, semanticId: 'meme', ttlMs: 3000, priority: 5, requestId: h.reqAt(fx, 'meme').meta.requestId
  }, '梗气泡 ttl=3000、优先级 5');
  assert.deepEqual(anims(bfx), [], '无工作中任务 → 不附道具动画');
});

test('梗工作中 attach：主任务 active 时泵发带 attach，grant 附头顶道具动画（一次性）', () => {
  const h = H({ cfg: { companion: { memeMode: 'enabled', workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'tool', 1);                                // 前台工作中
  h.setT(100); h.evt({ type: 'submitted.meta', messageId: 'm2', memeId: 'doge' });
  h.setT(101);
  const fx = h.tick();
  assert.equal(h.reqAt(fx, 'meme').meta.attach, true, '工作中 attach');
  h.setT(102);
  const bfx = h.grant(fx, 'meme', 'gm2');
  const anim = anims(bfx)[0];
  assert.ok(anim, '工作中只头顶附加道具动画（不抢姿态）');
  assert.equal(anim.animId, 'meme-prop');
  assert.equal(anim.actorKey, 'p1');
});

test('梗创建门：composing/modal/waiting/paused/DND 各自阻断；memeMode=manual 不自动触发', () => {
  const gates = [
    ['composing', h => h.activity('composing')],
    ['modal', h => h.activity('modal')],
    ['waiting', h => h.task('s1', 'waiting', 1)],
    ['paused', h => h.evt({ type: 'pause', on: true })],
    ['DND', h => { h.cfg.quietHours = { enabled: true, start: '00:00', end: '23:59' }; }]
  ];
  for (const [name, apply] of gates) {
    const h = H({ cfg: { companion: { memeMode: 'enabled', workMode: 'status' } } });
    h.roster(['p1']); h.focus(true); h.activity('input');
    apply(h);
    h.evt({ type: 'submitted.meta', messageId: 'm1', memeId: 'kyun' });
    assert.deepEqual(h.snap().candidates, [], name + ' 下梗不入池');
  }
  {
    const h = H({ cfg: { companion: { memeMode: 'manual', workMode: 'status' } } });
    h.roster(['p1']); h.focus(true); h.activity('input');
    h.evt({ type: 'submitted.meta', messageId: 'm1', memeId: 'kyun' });
    assert.deepEqual(h.snap().candidates, [], 'manual 档自动梗不出');
  }
});

test('梗冷却 30000 从 displayed ack 起算：期内候选到期即清不泵发，期满 ±1ms 精确恢复', () => {
  const h = H({ cfg: { companion: { memeMode: 'enabled', workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.evt({ type: 'submitted.meta', messageId: 'm1', memeId: 'kyun' });
  h.setT(1001); const fx = h.tick();
  h.setT(1002); h.grant(fx, 'meme', 'g');
  h.setT(1100); h.ack('g', 'displayed');                  // memeUntil=31100
  assert.equal(h.snap().cooldowns.memeInMs, 30000);
  h.evt({ type: 'submitted.meta', messageId: 'm2', memeId: 'doge' });   // 候选 TTL 到 4200
  h.setT(1202); assert.deepEqual(speaks(h.tick()), [], '冷却期内不泵发');
  h.setT(4200); h.tick();
  assert.deepEqual(h.snap().candidates, [], '候选到期即清（无补播）');
  h.setT(31090); h.evt({ type: 'submitted.meta', messageId: 'm3', memeId: 'kyun' });   // 候选 TTL 到 34090
  h.setT(31099);
  assert.deepEqual(speaks(h.tick()), [], '差 1ms（memeUntil=31100）');
  h.setT(31100);
  assert.equal(h.reqAt(h.tick(), 'meme').kind, 'meme', '期满即泵发');
});

test('梗丢 ack：只保守锁（grantTtl+30000）无冷却记账；已有结论的候选出池，锁期内新梗不泵发', () => {
  const h = H({ cfg: { companion: { memeMode: 'enabled', workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.evt({ type: 'submitted.meta', messageId: 'm1', memeId: 'kyun' });
  h.setT(1001); const fx = h.tick();
  h.setT(1002); h.grant(fx, 'meme', 'g');
  h.setT(1003); h.ack('g', 'dropped');
  const sn = h.snap();
  assert.equal(sn.cooldowns.memeInMs, 0, 'dropped 不记冷却');
  assert.deepEqual(sn.candidates, [], '已有结论（丢 ack）的候选出池（与 grant.denied 的留池语义区分）');
  assert.equal(sn.leasesPending, 0, '租约闭环');
  // 保守锁 32000 内：新梗候选不泵发，TTL 3000 到期即清（锁长于 TTL → 永不重放）
  h.setT(1100); h.evt({ type: 'submitted.meta', messageId: 'm2', memeId: 'doge' });   // 候选 TTL 至 4100
  h.setT(1101); assert.deepEqual(speaks(h.tick()), [], '保守锁内不重试');
  h.setT(4100); h.tick();
  assert.deepEqual(h.snap().candidates, [], 'TTL 3000 < 锁 32000 → 过期即清，永不重放');
  h.setT(33003); h.evt({ type: 'submitted.meta', messageId: 'm3', memeId: 'kyun' });  // 锁外新梗
  h.setT(33004);
  assert.equal(h.reqAt(h.tick(), 'meme').kind, 'meme', '锁过（1003+2000+30000=33003）恢复泵发');
});

test('config.changed 关闭梗：候选到期即清不泵发（带 cancel 效果）', () => {
  const h = H({ cfg: { companion: { memeMode: 'enabled', workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.evt({ type: 'submitted.meta', messageId: 'm1', memeId: 'kyun' });
  const cid = h.snap().candidates[0].id;
  h.cfg.companion.memeMode = 'off';
  h.evt({ type: 'config.changed' });
  h.setT(1002);
  assert.deepEqual(speaks(h.tick()), [], '关闭后不泵发');
  h.setT(3000);
  const fx2 = h.tick();
  assert.deepEqual(h.snap().candidates, [], '到期即清');
  assert.deepEqual(snap(cancels(fx2)), [{ effect: 'cancel', scope: 'candidate:' + cid }], '过期清理带 cancel 效果');
  h.setT(3001);
  assert.deepEqual(snap(h.tick()), [], '无残留效果');
});

test('梗去重 LRU=1024 实际有界：1024 个唯一 messageId 后首个可重新触发（item 14）', () => {
  const h = H({ cfg: { companion: { memeMode: 'enabled', workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  for (let i = 0; i < 1024; i++) h.evt({ type: 'submitted.meta', messageId: 'mm' + i, memeId: 'kyun' });
  const idAfterAll = h.snap().candidates[0].id;
  h.evt({ type: 'submitted.meta', messageId: 'mm1023', memeId: 'kyun' });
  assert.equal(h.snap().candidates[0].id, idAfterAll, '最近的仍在去重表 → 不重建');
  h.evt({ type: 'submitted.meta', messageId: 'mm1024', memeId: 'kyun' });   // 第 1025 个唯一 id 入列 → 逐出最旧 mm0
  h.evt({ type: 'submitted.meta', messageId: 'mm0', memeId: 'kyun' });
  assert.notEqual(h.snap().candidates[0].id, idAfterAll, 'mm0 已被逐出 LRU → 重新入池（有界非无限）');
});

test('FIX-B 回归：全部目标手动熟睡时梗不泵发（不派 null actor、不吵睡宠）', () => {
  const h = H({ cfg: { companion: { memeMode: 'enabled', workMode: 'status' } } });
  h.roster(['p1']);
  h.focus(true); h.activity('input');
  h.evt({ type: 'sleep.intent', petKey: 'p1', intent: 'manual', on: true });
  h.evt({ type: 'sleep.phase', petKey: 'p1', phase: 'loop' });
  h.evt({ type: 'submitted.meta', messageId: 'm1', memeId: 'kyun' });
  h.setT(1001);
  assert.deepEqual(speaks(h.tick()), [], '无清醒非手动睡目标 → 不泵发');
});

/* ==================== 11. 梦话 ==================== */
function sleepLoop(h, petKey) {
  h.evt({ type: 'sleep.intent', petKey, intent: 'manual', on: true });
  h.evt({ type: 'sleep.phase', petKey, phase: 'loop' });
}
test('T054 梦话窗口：normal [900000,1800000] / low [1800000,3600000] 精确；off/未知档无梦话', () => {
  const mk = (dreamMode, rng) => {
    const h = H({ cfg: { companion: { workMode: 'status' }, sleep: { dreamMode } }, rng });
    h.roster(['p1']); h.focus(true); h.activity('input');
    sleepLoop(h, 'p1');
    h.setT(2); h.tick();
    return h.snap().dream.deadlineInMs;
  };
  assert.equal(mk('normal', rngZero), 900000);
  assert.equal(mk('normal', rngMax), 1800000);
  assert.equal(mk('low', rngZero), 1800000);
  assert.equal(mk('low', rngMax), 3600000);
  assert.equal(mk('off', rngZero), null, 'off 无窗');
  assert.equal(mk('chatty', rngZero), null, '未知档 fail-closed 无窗');
  const h = H({ cfg: { companion: { workMode: 'status' }, sleep: { dreamMode: 'off' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  sleepLoop(h, 'p1');
  h.setT(4000000); h.tick();
  assert.deepEqual(speaks(h.tick()), [], 'off 长时轮询永不发言');
});

test('梦话资格与失焦恢复：deadline 随 away/busy/pause/DND 取消，恢复重排（不补播）', () => {
  const h = H({ cfg: { companion: { workMode: 'status' }, quietHours: { enabled: true, start: '23:00', end: '06:00' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  sleepLoop(h, 'p1');
  h.setT(2); h.tick();
  assert.equal(h.snap().dream.deadlineInMs, 900000);
  h.setT(1000); h.focus(false);                            // 失焦
  h.setT(1001); h.tick();
  assert.equal(h.snap().dream.deadlineInMs, null, '失焦取消');
  h.setT(1002); h.focus(true); h.tick();
  assert.equal(h.snap().dream.deadlineInMs, 900000, '恢复重排');
  h.setT(2000); h.task('s1', 'tool', 1);                   // 忙碌
  h.setT(2001); h.tick();
  assert.equal(h.snap().dream.deadlineInMs, null, '忙碌取消');
  h.setT(2002); h.task('s1', 'idle', 2); h.tick();
  assert.ok(h.snap().dream.deadlineInMs !== null, '空闲恢复重排');
  h.setT(3000); h.evt({ type: 'pause', on: true }); h.tick();
  assert.equal(h.snap().dream.deadlineInMs, null, '暂停取消');
  h.evt({ type: 'pause', on: false });
  h.setT(3001); h.tick();
  assert.ok(h.snap().dream.deadlineInMs !== null);
  h.setWall(W(2026, 12, 6, 23, 30, 0));                    // DND
  h.setT(3002); h.tick();
  assert.equal(h.snap().dream.deadlineInMs, null, 'DND 取消（梦话不进静默窗）');
});

test('梦话让位更高优先级：池内有候选时到点让位且 deadline 保留，候选出池后立即发言；不唤醒不抢泡', () => {
  const h = H({ cfg: { companion: { workMode: 'status', memeMode: 'enabled' }, sleep: { dreamMode: 'normal' } } });
  h.roster(['p1', 'p2']); h.focus(true); h.activity('input');   // p2 清醒担当梗 actor，p1 熟睡担当梦话 actor
  sleepLoop(h, 'p1');
  h.setT(1); h.tick();                                     // dream deadline=900001（在场且无任务 → 安全）
  h.setT(897100); h.evt({ type: 'submitted.meta', messageId: 'mx', memeId: 'kyun' });   // 梗候选 TTL 至 900100
  h.setT(897101);
  const fxm = h.tick();
  assert.equal(h.reqAt(fxm, 'meme').kind, 'meme', '梗先泵发（占住池位）');
  h.setT(900001);
  const fxd = h.tick();
  assert.deepEqual(speaks(fxd), [], 'deadline 到点但池内仍有候选 → 梦话让位');
  assert.equal(h.snap().dream.deadlineInMs, 0, 'deadline 保留（不重采样）');
  assert.equal(h.snap().candidates.length, 1, '梗候选仍在池');
  h.setT(900101);                                          // 梗候选 900100 过期（未 ack 租约先被 sweep 闭环）
  const fx = h.tick();
  const req = h.reqAt(fx, 'dream');
  assert.equal(req.actorKey, 'p1', '候选出池 → 梦话立即发言且归睡宠');
  h.setT(900102);
  const bfx = h.evt({ type: 'grant.granted', grantId: 'gd', candidateId: req.meta.requestId });
  assert.deepEqual(bubbles(bfx), [{ effect: 'bubble', op: 'show', actorKey: 'p1', lines: {}, semanticId: 'dream', ttlMs: 6000, priority: 7, requestId: req.meta.requestId }],
    '梦话气泡：附加句 TTL 6000、优先级 7');
  h.setT(900103); h.ack('gd', 'displayed');
  assert.equal(h.snap().sleep.p1.phase, 'loop', '梦话不唤醒');
  assert.equal(h.snap().dream.fired, true);
});

test('T056 所有睡宠共一次：fired 后不再发；全部醒来重置；再睡新段可再发', () => {
  const h = H({ cfg: { companion: { workMode: 'status' }, sleep: { dreamMode: 'normal' } } });
  h.roster(['p1', 'p2']);
  h.focus(true); h.activity('input');
  sleepLoop(h, 'p1'); sleepLoop(h, 'p2');
  h.setT(2); h.tick();
  h.setT(900002);
  const fx = h.tick();
  assert.equal(h.reqAt(fx, 'dream').actorKey, 'p1', 'primaryKey 在睡宠中优先');
  h.setT(900003); h.grant(fx, 'dream', 'g1'); h.setT(900004); h.ack('g1', 'displayed');
  h.setT(2000000);
  assert.deepEqual(speaks(h.tick()), [], '本睡眠段所有睡宠共一次');
  h.evt({ type: 'sleep.intent', petKey: 'p1', intent: 'manual', on: false });   // p1 exit
  h.evt({ type: 'sleep.phase', petKey: 'p1', phase: 'awake' });
  h.setT(2000001); h.tick();
  assert.equal(h.snap().dream.fired, true, 'p2 仍在 loop → 段未结束不重置');
  h.evt({ type: 'sleep.intent', petKey: 'p2', intent: 'manual', on: false });
  h.evt({ type: 'sleep.phase', petKey: 'p2', phase: 'awake' });
  h.setT(2000002); h.tick();
  assert.equal(h.snap().dream.fired, false, '无 loop 睡宠 → 新段重置');
  sleepLoop(h, 'p1');                                      // 再睡
  h.setT(2000003); h.tick();
  assert.ok(h.snap().dream.deadlineInMs !== null, '新段重新排窗');
});

/* ==================== 12. 睡眠状态机（S07/T049-T053） ==================== */
test('S07 手动睡眠生命周期：sleep→enter→loop；任务启动不唤醒；显式 wake→exit→awake（T052/T053）', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['native:g']);
  const fx = h.evt({ type: 'sleep.intent', petKey: 'native:g', intent: 'manual', on: true });
  assert.deepEqual(snap(anims(fx)).map(a => a.animId), ['sleep-enter'], '入场动画');
  assert.equal(h.snap().sleep['native:g'].phase, 'enter');
  h.setT(1000); h.evt({ type: 'sleep.phase', petKey: 'native:g', phase: 'loop' });   // animation.end 上报
  assert.equal(h.snap().sleep['native:g'].phase, 'loop');
  h.setT(5000); h.task('s1', 'thinking', 1);               // task.active（S07）
  h.setT(5001); h.tick();
  assert.equal(h.snap().sleep['native:g'].phase, 'loop', '手动睡眠不被任务唤醒（T052）');
  h.setT(5500); h.evt({ type: 'sleep.intent', petKey: 'native:g', intent: 'manual', on: true });
  assert.equal(h.snap().sleep['native:g'].phase, 'loop', 'loop 中重复 manual.on 不改状态');
  h.setT(6000);
  const fxw = h.evt({ type: 'sleep.intent', petKey: 'native:g', intent: 'manual', on: false });
  assert.deepEqual(snap(anims(fxw)).map(a => a.animId), ['sleep-exit'], '出场动画');
  assert.equal(h.snap().sleep['native:g'].phase, 'exit');
  h.setT(7000); h.evt({ type: 'sleep.phase', petKey: 'native:g', phase: 'awake' });
  assert.equal(h.snap().sleep['native:g'].phase, 'awake', 'S07 终态 awake');
});

test('T049/T051 自动浅睡：120s 边界 ±1ms；活动/新任务唤醒；busy/unknown 不入睡；autoDoze 关闭不睡', () => {
  const mk = () => {
    const h = H({ cfg: { companion: { workMode: 'status' }, care: { stalled: false }, sleep: { autoDoze: true } } });
    h.roster(['p1']); h.focus(true); h.activity('input');
    h.evt({ type: 'sleep.intent', petKey: 'p1', intent: 'auto', on: true });   // 运行时登记宠物（auto intent、清醒）
    return h;
  };
  {
    const h = mk();
    h.setT(1); h.tick();
    h.setT(120000); h.tick();
    assert.equal(h.snap().sleep.p1.phase, 'awake', '恰 120s 仍 active 不入睡');
    h.setT(120001); h.tick();
    assert.equal(h.snap().sleep.p1.phase, 'doze', '120001 入睡');
  }
  {
    const h = mk();
    h.setT(1); h.tick(); h.setT(120001); h.tick();
    h.setT(130000); h.activity('input');
    assert.equal(h.snap().sleep.p1.phase, 'awake', '活动唤醒 doze');
    h.setT(250001); h.tick();                              // 再次入睡
    h.setT(250002); h.task('s1', 'thinking', 1);
    assert.equal(h.snap().sleep.p1.phase, 'awake', '新任务唤醒');
  }
  {
    const h = mk();
    h.task('s1', 'thinking', 1);                           // busy 期间不入睡
    h.setT(1000000); h.tick();
    assert.equal(h.snap().sleep.p1.phase, 'awake');
  }
  {
    const h = mk();
    h.task('s1', 'unknown', 1);
    h.setT(1000000); h.tick();
    assert.equal(h.snap().sleep.p1.phase, 'awake', 'unknown 不入睡');
  }
  {
    const h = H({ cfg: { companion: { workMode: 'status' } } });   // autoDoze 缺省 false
    h.roster(['p1']); h.focus(true); h.activity('input');
    h.evt({ type: 'sleep.intent', petKey: 'p1', intent: 'auto', on: true });
    h.setT(1000000); h.tick();
    assert.equal(h.snap().sleep.p1.phase, 'awake');
  }
});

test('T050 浅睡不因闲聊醒：doze 期间长时推进无自动发言、无唤醒；用户活动唤醒（T051）', () => {
  const h = H({ cfg: { companion: { workMode: 'status' }, care: { stalled: false }, sleep: { autoDoze: true } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.evt({ type: 'sleep.intent', petKey: 'p1', intent: 'auto', on: true });     // 运行时登记宠物
  h.setT(1); h.tick(); h.setT(120001); h.tick();
  assert.equal(h.snap().sleep.p1.phase, 'doze');
  h.setT(600001);
  const fx = h.tick();                                     // doze 中推进 8min
  assert.deepEqual(speaks(fx), [], '无自动发言');
  assert.equal(h.snap().sleep.p1.phase, 'doze', '不唤醒');
  h.setT(600002); h.activity('input');
  assert.equal(h.snap().sleep.p1.phase, 'awake', '用户活动唤醒');
});

test('sleep.phase 回填与非法相位忽略（item 12）', () => {
  const h = H();
  h.evt({ type: 'sleep.phase', petKey: 'px', phase: 'loop' });
  assert.deepEqual(snap(h.snap().sleep.px), { intent: 'auto', phase: 'loop' }, '无 intent 事件也可回填（缺省 auto）');
  h.evt({ type: 'sleep.phase', petKey: 'py', phase: 'zzz' });
  assert.equal(h.snap().sleep.py, undefined, '词表外相位忽略');
  h.evt({ type: 'sleep.intent', petKey: 'pz', intent: 'auto', on: false });
  assert.deepEqual(snap(h.snap().sleep.pz), { intent: 'auto', phase: 'awake' });
});

/* ==================== 13./14. grant 生命周期 / 有界性（S09/S12） ==================== */
test('S12 租约过期保守锁：2000ms sweep；锁恰 17000（2000+chatty 最短冷却）；期内拒绝新请求（lock_until_at_least_17000）', () => {
  const hw = H();
  hw.roster(['p1']); hw.focus(true); hw.activity('input');
  hw.task('s1', 'thinking', 1);
  hw.setT(15000);
  const fx = hw.tick();
  const rid = hw.reqAt(fx, 'work').meta.requestId;
  assert.equal(hw.snap().leasesPending, 1);
  hw.setT(16999); hw.tick();
  assert.equal(hw.snap().leasesPending, 1, 'TTL 内租约在');
  hw.setT(17000); hw.tick();
  assert.equal(hw.snap().leasesPending, 0, 'grantTtl 2000 到期 sweep');
  assert.equal(hw.snap().work.awaiting, false, 'awaiting 清除');
  assert.equal(hw.snap().cooldowns.locks.work, 17000, '保守锁 = expiresAt+2000+15000 → 剩余恰 17000');
  hw.setT(17001);
  const late = hw.evt({ type: 'grant.granted', grantId: 'gx', candidateId: rid });
  assert.deepEqual(bubbles(late), [], '过期租约的迟到 grant 一律忽略（S09/S12 stale）');
  assert.equal(hw.snap().queue, 0);
  hw.setT(17500); hw.task('s1', 'thinking', 2);             // 重新排窗 32500
  hw.setT(32500);
  assert.deepEqual(speaks(hw.tick()), [], 'S12 expect deny：锁内不再发');
  assert.equal(hw.snap().work.nextInMs, 0, 'deadline 保留在 32500（延后重试，不重采样）');
  hw.setT(34000);
  assert.ok(hw.speak(hw.tick()), '锁过（34000 整）恢复发言');
});

test('S09 幂等/未知 ack：displayed 幂等不重放；未知 grantId 忽略不影响记账', () => {
  const h = H();
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1);
  h.setT(15000); const fx = h.tick();
  h.setT(15001); h.grant(fx, 'work', 'g1');
  assert.equal(h.snap().queue, 1);
  h.setT(15002); assert.deepEqual(snap(h.ack('wrong-id', 'displayed')), [], '未知 grantId 忽略');
  assert.equal(h.snap().queue, 1, '队列未动');
  h.setT(15100); h.ack('g1', 'displayed');
  assert.equal(h.snap().work.nextInMs, 15000, '30100-15100');
  h.setT(15101); assert.deepEqual(snap(h.ack('g1', 'displayed')), [], '重复 ack 幂等忽略');
  assert.equal(h.snap().work.nextInMs, 14999, '幂等：30100 不变（若重放会变 30101）');
  assert.equal(h.snap().queue, 0);
});

test('grant.denied：候选类保守锁且候选留至 TTL；通道类清 awaiting 并保守锁', () => {
  {
    const h = H({ cfg: { companion: { memeMode: 'enabled', workMode: 'status' } } });
    h.roster(['p1']); h.focus(true); h.activity('input');
    h.evt({ type: 'submitted.meta', messageId: 'm1', memeId: 'kyun' });
    h.setT(1001); h.tick();
    h.evt({ type: 'grant.denied', kind: 'meme' });
    const sn = h.snap();
    assert.equal(sn.candidates.length, 1, '候选留至 TTL');
    assert.equal(sn.candidates[0].leased, false);
    assert.equal(sn.leasesPending, 0);
    assert.ok(sn.cooldowns.locks.meme >= 30000, '保守锁 = 2000+30000');
  }
  {
    const h = H();
    h.roster(['p1']); h.focus(true); h.activity('input');
    h.task('s1', 'thinking', 1);
    h.setT(15000); h.tick();
    h.evt({ type: 'grant.denied', kind: 'work' });
    const sn = h.snap();
    assert.equal(sn.work.awaiting, false, 'awaiting 清除');
    assert.ok(sn.cooldowns.locks.work >= 15000, 'work 保守锁 2000+15000');
  }
});

test('气泡队列 ≤6 溢出拒收：第 7 条 grant 溢出 → cancel 不展示；C7 租约过期 sweep 排空残项（R2-02 语义更新）', () => {
  /* C7 后语义：granted 未 ack 的租约 2s 过期即被 sweep 排空（防连续丢 ack 永久占满），
   * 跨分钟攒队不可达——本用例在同一租约窗内以 7 个不同 messageId 梗连发
   * （memeUntil 只在 displayed ack 记账，未 ack 前可连泵；梗候选「同类仅最新」由
   * 逐拍泵发+即时 grant 绕开：上一候选已发 lease，替换不影响在队条目）。 */
  const h = H({ cfg: { companion: { memeMode: 'enabled' } }, wall0: W(2026, 12, 6, 10, 0, 0) });
  h.roster(['p1']); h.focus(true); h.activity('input');
  let t = 1;
  const rids = [];
  for (let k = 1; k <= 7; k++) {
    h.setT(t); h.evt({ type: 'submitted.meta', messageId: 'm' + k, memeId: 'doge' });
    h.setT(t + 50);
    const fx = h.tick();
    const req = h.reqAt(fx, 'meme');
    assert.ok(req, '第 ' + k + ' 条梗泵发');
    rids.push(req.meta.requestId);
    h.setT(t + 100);
    const g = h.evt({ type: 'grant.granted', grantId: 'g' + k, candidateId: req.meta.requestId });
    if (k <= 6) {
      assert.equal(h.snap().queue, k, '前 6 条依次入队');
    } else {
      assert.deepEqual(snap(g), [{ effect: 'cancel', scope: 'grant:' + req.meta.requestId }], '第 7 条溢出仅 cancel');
      assert.deepEqual(bubbles(g), [], '溢出不展示');
      assert.equal(h.snap().queue, 6, '队列不超 6');
      assert.ok((h.snap().cooldowns.locks.meme || 0) > 0, '梗类溢出带保守锁（候选在场）');
    }
    t += 100;
  }
  assert.ok(t - 1 < 2000, '7 条 grant 全部落在首条租约 2s 窗内（前提自检）');
  // C7：租约过期 → sweep 排空全部残项，队列归零；梗保守锁仍在（防紧循环重发）
  h.setT(t + 3000); h.tick();
  assert.equal(h.snap().queue, 0, '租约过期 sweep 排空残项（C7）');
  assert.ok((h.snap().cooldowns.locks.meme || 0) > 0, '过期租约保守锁仍在');
});

test('globalAutoGap 8000：从实际展示起算且跨类共享，±1ms；deadline 保留延后（不重采样）', () => {
  const h = H({ cfg: { companion: { memeMode: 'enabled', workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.setT(1); h.tick();                                     // greeting deadline=300001
  for (const tt of [60000, 120000, 180000, 240000, 300000]) { h.setT(tt); h.activity('input'); }
  h.setT(300001);
  const fxg = h.tick();                                    // greeting 泵发
  h.setT(300002); h.grant(fxg, 'greeting', 'g1');
  h.setT(300003); h.ack('g1', 'displayed');                // lastAutoDisplayAt=300003
  h.setT(300004); h.tick();
  assert.equal(h.snap().idle.deadlineInMs, 300000, 'ack 后重排 300004+300000=600004');
  for (const tt of [360000, 420000, 480000, 540000, 588000]) { h.setT(tt); h.activity('input'); }
  h.setT(594000); h.evt({ type: 'submitted.meta', messageId: 'mx', memeId: 'kyun' });   // 候选 TTL 至 597000
  h.setT(594001);
  const fxm = h.tick();                                    // meme 泵发（此时距上次展示 >8000）
  h.setT(594002); h.grant(fxm, 'meme', 'g2');
  h.setT(594003); h.ack('g2', 'displayed');                // lastAutoDisplayAt=594003
  h.setT(600004);
  assert.deepEqual(speaks(h.tick()), [], 'idle 到期但 gap 仅 6001 < 8000 → 延后');
  assert.equal(h.snap().idle.deadlineInMs, 0, 'deadline 保留');
  h.setT(602003);
  assert.equal(h.reqAt(h.tick(), 'idle').kind, 'idle', '恰 8000 即放行（含边界）');
});

/* ==================== 14. 其余有界性 ==================== */
test('任务投影 LRU=256：第 257 个会话逐出最旧（item 14）', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  for (let i = 1; i <= 257; i++) h.task('s' + i, 'thinking', 1);
  const sn = h.snap();
  assert.equal(sn.tasks.length, 256);
  assert.equal(sn.tasks.some(x => x.sid === 's1'), false, '最旧被逐出');
  assert.equal(sn.tasks.some(x => x.sid === 's257'), true);
  assert.equal(sn.primarySid, 's257');
});

test('候选每类仅最新 1（meme 连发替换）', () => {
  const h = H({ cfg: { companion: { memeMode: 'enabled', workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.evt({ type: 'submitted.meta', messageId: 'a', memeId: 'kyun' });
  const id1 = h.snap().candidates[0].id;
  h.evt({ type: 'submitted.meta', messageId: 'b', memeId: 'doge' });
  const sn = h.snap();
  assert.equal(sn.candidates.length, 1);
  assert.notEqual(sn.candidates[0].id, id1, '同类仅最新');
});

/* ==================== 15. resume / navigation / suspend ==================== */
test('resume：清全部未决候选（cancel）、重钳各窗、挂起不累计久坐；suspend 无动作', () => {
  const h = H({ cfg: { companion: { memeMode: 'enabled' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1);
  h.evt({ type: 'submitted.meta', messageId: 'm1', memeId: 'kyun' });
  h.setT(2); h.tick();                                     // sedentary startAt=2
  assert.ok(h.snap().work.nextInMs !== null);
  h.setT(100);
  const before = h.snap();
  h.evt({ type: 'lifecycle', kind: 'suspend' });
  assert.deepEqual(h.snap(), before, 'suspend 无动作（快照一致）');
  h.setT(1500000);
  const fx = h.evt({ type: 'lifecycle', kind: 'resume' });
  assert.ok(cancels(fx).some(c => String(c.scope).indexOf('candidate:') === 0), '未决候选全清');
  const sn = h.snap();
  assert.deepEqual(sn.candidates, []);
  assert.equal(sn.work.nextInMs, 15000, '工作窗重钳（1500000+15000）');
  assert.equal(sn.sedentary.forMs, null, '挂起不累计持续活动');
  h.setT(1515000);
  const fx2 = h.tick();
  assert.equal(h.reqAt(fx2, 'work').meta.workMode, 'chatty', '重钳后的新窗到期可发言');
});

test('navigation：清任务投影与 Goal，候选失效；下一快照重新投影', () => {
  const h = H({ cfg: { companion: { memeMode: 'enabled' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1);
  h.evt({ type: 'goal.state', goalId: 'g', status: 'active' });
  h.evt({ type: 'submitted.meta', messageId: 'm1', memeId: 'kyun' });
  h.setT(150);
  const fx = h.evt({ type: 'lifecycle', kind: 'navigation' });
  assert.ok(cancels(fx).length >= 1, '候选 cancel');
  const sn = h.snap();
  assert.deepEqual(sn.tasks, [], '任务投影清空');
  assert.equal(sn.primarySid, null);
  assert.equal(sn.goalActive, false, 'Goal 清空');
  assert.deepEqual(sn.candidates, []);
  h.setT(151);
  const fx2 = h.task('s2', 'thinking', 1);
  assert.deepEqual(snap(statusFx(fx2)), [{ effect: 'status', actorKey: 'p1', phase: 'thinking' }], '新会话重新投影');
  assert.equal(h.snap().primarySid, 's2');
});

/* ==================== config.changed 其余语义 ==================== */
test('config.changed：care 开关关闭即移除对应在池候选（cancel）；idle/dream 窗清后重排', () => {
  const h = H({ cfg: { companion: { workMode: 'status' }, sleep: { dreamMode: 'normal' } } });
  h.roster(['p1', 'p2']); h.focus(true); h.activity('input');
  sleepLoop(h, 'p1');                                      // p1 手动熟睡；p2 保持清醒供闲聊目标
  h.setT(2); h.tick();                                     // dream 排窗
  h.setT(1000); h.focus(false);
  h.setT(200000); h.focus(true);                           // awayDur 199000 → return 候选
  assert.equal(h.snap().candidates[0].kind, 'return');
  h.setT(200001); h.tick();
  assert.ok(h.snap().idle.deadlineInMs !== null);
  h.cfg.care.returnGreeting = false;
  h.setT(200002);
  const fx = h.evt({ type: 'config.changed' });
  assert.ok(cancels(fx).some(c => String(c.scope).indexOf('candidate:') === 0), 'return 候选随开关移除');
  assert.deepEqual(h.snap().candidates, []);
  assert.equal(h.snap().idle.deadlineInMs, null, 'idle 窗清（下 tick 依资格重排）');
  assert.equal(h.snap().dream.deadlineInMs, null, 'dream 窗清（恢复重排语义一致）');
  h.setT(200003); h.tick();
  assert.ok(h.snap().idle.deadlineInMs !== null, 'idle 恢复重排');
});

/* ==================== T044 会话切换不误判应用返回 ==================== */
test('T044 窗口内切多个 session：无 focus 事件即无离开 epoch，不产生回归候选', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('sA', 'thinking', 1);
  h.task('sB', 'tool', 1);
  assert.equal(h.snap().primarySid, 'sB');
  assert.deepEqual(h.snap().candidates, [], '会话切换不误当应用返回');
});

/* ==================== S08 同类 epoch 守卫（天气域外推映射） ==================== */
test('S08 同类 epoch 守卫（天气城市 epoch 的 D2 同构）：stale seq 快照丢弃；过期租约迟到 grant 忽略与 navigation 清旧投影见对应用例', () => {
  const h = H({ cfg: { companion: { workMode: 'status' } } });
  h.roster(['p1']); h.focus(true); h.activity('input');
  h.task('s1', 'tool', 5);                                 // epoch（seq）5 为当前
  assert.deepEqual(snap(h.evt({ type: 'task.snapshot', sid: 's1', turnId: 's1-t1', phase: 'idle', seq: 4 })), [],
    'S08 expect drop：旧 epoch（seq）结果不接纳');
  assert.equal(h.snap().tasks[0].phase, 'tool');
  // 「cancel_A」/「accept_if_authorized」的同构断言分别在 S12（迟到 grant 忽略）与 navigation（旧投影清理）用例中锁定
});

/* ==================== 未设主伙伴轮流发言（避免奶龙等非首位宠物永远沉默） ==================== */
test('未设 primaryKey 时在清醒在场伙伴间 round-robin 轮流发言；显式 primaryKey 仍优先', () => {
  const h = H({ cfg: { companion: { workMode: 'status', idleMode: 'off' } } });
  h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: null });
  h.focus(true);
  const picks = [];
  // 取带相位的那条：换人时引擎会先发一条空相位收掉上一只的常驻标签（见下一条用例）
  for (let i = 0; i < 4; i++) {
    const fx = h.task('s' + i, 'thinking', i + 1);
    const st = fx.find((e) => e.effect === 'status' && e.phase);
    assert.ok(st, '第 ' + (i + 1) + ' 次应产出 status 效果');
    picks.push(st.actorKey);
  }
  assert.deepEqual(picks, ['native:g', 'acp-nailong', 'native:g', 'acp-nailong'], '未设主伙伴应轮流点名');

  const h2 = H({ cfg: { companion: { workMode: 'status', idleMode: 'off' } } });
  h2.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: 'acp-nailong' });
  h2.focus(true);
  const p1 = h2.task('s1', 'thinking', 1).find((e) => e.effect === 'status' && e.phase);
  const p2 = h2.task('s2', 'thinking', 2).find((e) => e.effect === 'status' && e.phase);
  assert.equal(p1.actorKey, 'acp-nailong', '显式主伙伴优先');
  assert.equal(p2.actorKey, 'acp-nailong', '显式主伙伴连续优先');

  // 只读 snapshot() / idleEligible() 不得推进 speakerCursor
  const h3 = H({ cfg: { companion: { workMode: 'status', idleMode: 'normal' } } });
  h3.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: null });
  h3.focus(true);
  h3.snap();
  h3.snap();
  h3.snap();
  const first = h3.task('s1', 'thinking', 1).find((e) => e.effect === 'status' && e.phase);
  assert.equal(first.actorKey, 'native:g', '多次 snapshot 后首轮仍从第 0 位开始');
});

test('未设 primaryKey 时同一轮任务由同一只当值：状态标签、工作台词、终态标签同落一只；换轮才换人并收掉上一只的常驻标签', () => {
  const h = H();
  h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: null });
  h.focus(true); h.activity('input');
  // 第 1 轮：首个相位点名当值（名单第 0 位）
  assert.deepEqual(statusFx(h.task('s1', 'thinking', 1, { turnId: 'T1' })), [{ effect: 'status', actorKey: 'native:g', phase: 'thinking' }]);
  // 同轮的工作台词落在当值身上，不是下一只；授予沿用请求点名的当值
  h.setT(15000);
  const req = h.reqAt(h.tick(), 'work');
  assert.equal(req.actorKey, 'native:g', '工作台词与本轮状态标签同一只');
  const bfx = h.evt({ type: 'grant.granted', grantId: 'g0', candidateId: req.meta.requestId });
  assert.equal(bubbles(bfx)[0].actorKey, 'native:g', '授予沿用请求点名的当值');
  h.setT(15001); h.ack('g0', 'displayed');
  // 同轮换相位：标签仍落在当值身上，不换人、不清标签
  h.setT(15001);
  assert.deepEqual(statusFx(h.task('s1', 'typing', 2, { turnId: 'T1' })), [{ effect: 'status', actorKey: 'native:g', phase: 'typing' }]);
  // 终态：落在本轮当值身上（运行中标签被终态标签替换）
  h.setT(15002);
  const term = h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T1', kind: 'success', verified: true, isWholeGoal: false });
  assert.deepEqual(statusFx(term), [{ effect: 'status', actorKey: 'native:g', phase: 'success' }]);
  // 第 2 轮：换下一只当值，并给上一只发空相位收掉常驻标签
  h.setT(20000);
  assert.deepEqual(statusFx(h.task('s1', 'thinking', 3, { turnId: 'T2' })).map(e => [e.actorKey, e.phase]),
    [['native:g', ''], ['acp-nailong', 'thinking']], '换轮换人，上一只的标签被收掉');
  // 回到空闲：清的是本轮当值的标签
  h.setT(20001);
  assert.deepEqual(statusFx(h.task('s1', 'idle', 4, { turnId: 'T2' })), [{ effect: 'status', actorKey: 'acp-nailong', phase: 'idle' }]);
});

test('未设 primaryKey 时当值被手动哄睡则换人：下一相位落到另一只，并清掉睡着的这一只的标签', () => {
  const h = H({ cfg: { companion: { workMode: 'status', idleMode: 'off' } } });
  h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: null });
  h.focus(true);
  assert.deepEqual(statusFx(h.task('s1', 'thinking', 1, { turnId: 'T1' })), [{ effect: 'status', actorKey: 'native:g', phase: 'thinking' }]);
  h.setT(1000);
  h.evt({ type: 'sleep.intent', petKey: 'native:g', intent: 'manual', on: true });
  h.evt({ type: 'sleep.phase', petKey: 'native:g', phase: 'loop' });
  h.setT(2000);
  assert.deepEqual(statusFx(h.task('s1', 'typing', 2, { turnId: 'T1' })).map(e => [e.actorKey, e.phase]),
    [['native:g', ''], ['acp-nailong', 'typing']], '当值手动睡着后换人，并收掉它的标签');
});

test('点名后到授予之间被手动哄睡：非梦话类改派另一只清醒伙伴，不让手动睡着的伙伴表演', () => {
  const h = H();
  h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: null });
  h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1, { turnId: 'T1' });
  h.setT(15000);
  const req = h.reqAt(h.tick(), 'work');
  assert.equal(req.actorKey, 'native:g', '请求点名当值');
  h.setT(15001);
  h.evt({ type: 'sleep.intent', petKey: 'native:g', intent: 'manual', on: true });
  h.evt({ type: 'sleep.phase', petKey: 'native:g', phase: 'loop' });
  h.setT(15002);
  const bfx = h.evt({ type: 'grant.granted', grantId: 'g0', candidateId: req.meta.requestId });
  assert.equal(bubbles(bfx)[0].actorKey, 'acp-nailong', '授予时改派清醒可用的伙伴');
});

test('工作台词当值被哄睡后在授予时改派：本轮余下的状态标签跟着落到新对象上，旧当值的标签收掉', () => {
  const h = H();
  h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong', 'acp-x'], primaryKey: null });
  h.focus(true); h.activity('input');
  assert.deepEqual(statusFx(h.task('s1', 'thinking', 1, { turnId: 'T1' })), [{ effect: 'status', actorKey: 'native:g', phase: 'thinking' }]);
  h.setT(15000);
  const req = h.reqAt(h.tick(), 'work');
  assert.equal(req.actorKey, 'native:g');
  h.setT(15001);
  h.evt({ type: 'sleep.intent', petKey: 'native:g', intent: 'manual', on: true });
  h.evt({ type: 'sleep.phase', petKey: 'native:g', phase: 'loop' });
  const bfx = h.evt({ type: 'grant.granted', grantId: 'g0', candidateId: req.meta.requestId });
  assert.equal(bubbles(bfx)[0].actorKey, 'acp-nailong', '台词改派给另一只');
  assert.deepEqual(statusFx(bfx), [{ effect: 'status', actorKey: 'native:g', phase: '' }], '改派时收掉睡着的旧当值的标签');
  h.setT(15002);
  assert.deepEqual(statusFx(h.task('s1', 'typing', 2, { turnId: 'T1' })), [{ effect: 'status', actorKey: 'acp-nailong', phase: 'typing' }],
    '本轮余下的标签跟着台词落到同一只身上，不再拆到第三只');
});

test('快照先不带轮次号：当值已定，等轮次号到了不算换轮', () => {
  const h = H({ cfg: { companion: { workMode: 'status', idleMode: 'off' } } });
  h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: null });
  h.focus(true);
  assert.deepEqual(statusFx(h.evt({ type: 'task.snapshot', sid: 's1', phase: 'thinking', seq: 1 })), [{ effect: 'status', actorKey: 'native:g', phase: 'thinking' }]);
  assert.deepEqual(statusFx(h.evt({ type: 'task.snapshot', sid: 's1', turnId: 'T1', phase: 'typing', seq: 2 })),
    [{ effect: 'status', actorKey: 'native:g', phase: 'typing' }], '仍是同一只当值：不清标签、不换人');
});

test('中途设置或解除主伙伴：主伙伴接管标签并收掉轮值伙伴的常驻标签；解除后本轮沿用主伙伴，下一轮再轮换', () => {
  const h = H({ cfg: { companion: { workMode: 'status', idleMode: 'off' } } });
  const roster = (primaryKey) => h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey });
  roster(null);
  h.focus(true);
  assert.deepEqual(statusFx(h.task('s1', 'thinking', 1, { turnId: 'T1' })), [{ effect: 'status', actorKey: 'native:g', phase: 'thinking' }]);
  roster('acp-nailong');
  h.setT(1000);
  assert.deepEqual(statusFx(h.task('s1', 'typing', 2, { turnId: 'T1' })).map(e => [e.actorKey, e.phase]),
    [['native:g', ''], ['acp-nailong', 'typing']], '主伙伴接管，轮值伙伴的标签收掉');
  roster(null);
  h.setT(2000);
  assert.deepEqual(statusFx(h.task('s1', 'tool', 3, { turnId: 'T1' })), [{ effect: 'status', actorKey: 'acp-nailong', phase: 'tool' }], '解除后本轮仍由它当值，不残留也不乱跳');
  h.setT(3000);
  assert.deepEqual(statusFx(h.task('s1', 'thinking', 4, { turnId: 'T2' })).map(e => [e.actorKey, e.phase]),
    [['acp-nailong', ''], ['native:g', 'thinking']], '下一轮换回另一只，并收掉上一只的标签');
});

test('上一轮的终态晚于下一轮快照到达：不把终态标签盖到新一轮当值头上，也不改写新一轮相位', () => {
  const h = H();
  h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: null });
  h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1, { turnId: 'T1' });
  h.setT(1000);
  h.task('s1', 'thinking', 2, { turnId: 'T2' });
  h.setT(1001);
  assert.deepEqual(snap(h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T1', kind: 'success', verified: true, isWholeGoal: false })), [],
    '旧一轮的终态：不投影标签与动画、不清气泡');
  assert.equal(h.snap().tasks[0].phase, 'thinking', '新一轮的相位不被旧终态改写');
  h.setT(1002);
  assert.deepEqual(statusFx(h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T2', kind: 'success', verified: true, isWholeGoal: false })).map(e => [e.actorKey, e.phase]),
    [['native:g', ''], ['acp-nailong', 'success']], '新一轮自己的终态照常投影：落到新一轮当值上，并收掉上一轮留下的标签');
});

test('下一轮处于等待相位时收到上一轮的终态：同样不把终态标签盖到下一轮当值头上', () => {
  const h = H();
  h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: null });
  h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1, { turnId: 'T1' });
  h.setT(1000);
  h.task('s1', 'waiting', 2, { turnId: 'T2' });
  h.setT(1001);
  assert.deepEqual(snap(h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T1', kind: 'success', verified: true, isWholeGoal: false })), [],
    '等待相位也算在下一轮里：上一轮的终态不投影');
  h.setT(1002);
  assert.deepEqual(statusFx(h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T2', kind: 'success', verified: true, isWholeGoal: false })),
    [{ effect: 'status', actorKey: 'acp-nailong', phase: 'success' }]);
});

test('迟到的上一轮进度事件不把轮次号改回去：当前轮的终态照常投影', () => {
  const h = H();
  h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: null });
  h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1, { turnId: 'T1' });
  h.setT(1000);
  h.task('s1', 'typing', 2, { turnId: 'T2' });
  h.setT(1001);
  h.evt({ type: 'task.progress', sid: 's1', turnId: 'T1', progressMarker: 'm-late' });   // 上一轮的进度迟到
  assert.equal(h.snap().tasks[0].turnId, 'T2', '轮次号没有被改回上一轮');
  h.setT(1002);
  assert.deepEqual(statusFx(h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T2', kind: 'success', verified: true, isWholeGoal: false })),
    [{ effect: 'status', actorKey: 'acp-nailong', phase: 'success' }], '当前轮的终态不会被误判成旧终态');
});

test('终态台词在授予时改派：同样回写当值并收掉旧当值的标签', () => {
  const h = H();
  h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong', 'acp-x'], primaryKey: null });
  h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1, { turnId: 'T1' });
  h.setT(15000);
  const term = h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T1', kind: 'success', verified: true, isWholeGoal: true });
  const req = h.reqAt(term, 'terminal');
  assert.equal(req.actorKey, 'native:g', '终态台词点名的仍是本轮当值');
  h.setT(15001);
  h.evt({ type: 'sleep.intent', petKey: 'native:g', intent: 'manual', on: true });
  h.evt({ type: 'sleep.phase', petKey: 'native:g', phase: 'loop' });
  const bfx = h.evt({ type: 'grant.granted', grantId: 'g0', candidateId: req.meta.requestId });
  assert.equal(bubbles(bfx)[0].actorKey, 'acp-nailong', '终态台词改派给另一只');
  assert.deepEqual(statusFx(bfx), [{ effect: 'status', actorKey: 'native:g', phase: '' }], '旧当值的标签收掉');
  h.setT(15002);
  assert.deepEqual(statusFx(h.task('s1', 'thinking', 2, { turnId: 'T2' })).map(e => [e.actorKey, e.phase]),
    [['acp-nailong', ''], ['acp-x', 'thinking']], '下一轮换人：从改派后的当值往下轮换');
});

test('终态台词改派时当值已换到别的轮次：不动新当值的标签，也不回写', () => {
  const h = H();
  h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong', 'acp-x'], primaryKey: null });
  h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1, { turnId: 'T1' });
  h.setT(15000);
  const req = h.reqAt(h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T1', kind: 'success', verified: true, isWholeGoal: true }), 'terminal');
  assert.equal(req.actorKey, 'native:g');
  h.setT(15001);
  assert.deepEqual(statusFx(h.task('s1', 'thinking', 2, { turnId: 'T2' })).map(e => [e.actorKey, e.phase]),
    [['native:g', ''], ['acp-nailong', 'thinking']], '下一轮先到：当值换人');
  h.evt({ type: 'sleep.intent', petKey: 'native:g', intent: 'manual', on: true });
  h.evt({ type: 'sleep.phase', petKey: 'native:g', phase: 'loop' });
  const bfx = h.evt({ type: 'grant.granted', grantId: 'g0', candidateId: req.meta.requestId });
  assert.equal(bubbles(bfx)[0].actorKey, 'acp-x', '终态台词改派给清醒的第三只');
  assert.deepEqual(statusFx(bfx), [], '不清新当值的标签');
  h.setT(15002);
  assert.deepEqual(statusFx(h.task('s1', 'typing', 3, { turnId: 'T2' })), [{ effect: 'status', actorKey: 'acp-nailong', phase: 'typing' }], '当值没有被改写');
});

test('旧轮的进度迟到：整条忽略——不改轮次号，也不重置当前轮的卡住计时', () => {
  const h = H();
  h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: null });
  h.focus(true); h.activity('input');
  h.task('s1', 'typing', 1, { turnId: 'T1', progressMarker: 'm1' });
  h.setT(1000);
  h.task('s1', 'typing', 2, { turnId: 'T2', progressMarker: 'm2' });   // 轮次号前进：卡住计时从现在起算
  h.setT(401000);                                                     // 400 秒，未到 480 秒的卡住阈值
  assert.equal(h.snap().tasks[0].stallForMs, 400000);
  h.evt({ type: 'task.progress', sid: 's1', turnId: 'T1', progressMarker: 'm-late' });
  const after = h.snap().tasks[0];
  assert.equal(after.turnId, 'T2', '轮次号没被改回上一轮');
  assert.equal(after.stallForMs, 400000, '卡住计时没有被重置');
});

test('隔了两轮的旧事件同样被识别：旧轮进度整条忽略，旧轮终态不投影', () => {
  const h = H();
  h.evt({ type: 'roster.changed', keys: ['native:g', 'acp-nailong'], primaryKey: null });
  h.focus(true); h.activity('input');
  h.task('s1', 'thinking', 1, { turnId: 'T1' });
  h.setT(1000);
  h.task('s1', 'typing', 2, { turnId: 'T2' });
  h.setT(2000);
  h.task('s1', 'typing', 3, { turnId: 'T3' });
  h.setT(3000);
  const cur = h.snap().tasks[0];
  h.evt({ type: 'task.progress', sid: 's1', turnId: 'T1', progressMarker: 'm-late' });
  assert.equal(h.snap().tasks[0].turnId, 'T3', '隔两轮的旧进度不改轮次号');
  assert.equal(h.snap().tasks[0].stallForMs, cur.stallForMs, '卡住计时未动');
  assert.deepEqual(snap(h.evt({ type: 'task.terminal', sid: 's1', turnId: 'T1', kind: 'success', verified: true, isWholeGoal: false })), [],
    '隔两轮的旧终态不投影');
});
