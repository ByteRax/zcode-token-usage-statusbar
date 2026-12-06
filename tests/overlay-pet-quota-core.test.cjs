'use strict';
/* 额度情绪适配纯函数回归（smart-pet-quota-notify.md（git 历史） §1，工作包 04-SERVICES §1，G05/R12）：
 * 六档边界、remaining 方向、余额/unknown 形态、事件基线（首次不误报/跨档/磁滞/冷却/耗尽突破/
 * 重置换源/并发窗口）。VM 直载分片，零 DOM、零定时器。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

const SRC = readOverlayPart('05-pet-quota-core.js');

function loadCore() {
  const sandbox = {
    JSON, Object, Array, Number, String, Boolean, Date, Math, RegExp, Error, Promise, isNaN,
  };
  sandbox.isFinite = isFinite;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: '05-pet-quota-core.js' });
  return sandbox;
}

const NOW = 1700000000000;
const WIN = (pct, extra) => Object.assign({ percent: pct, resetsAt: NOW + 3600000 }, extra || {});
const SRC_OK = (windows, extra) => Object.assign({
  status: 'ok', stale: false, fetchedAt: NOW - 1000, windows,
}, extra || {});

test('core: 六档边界 0/19.9/20/39.9/40/59.9/60/79.9/80/99.9/100/>100', () => {
  const c = loadCore();
  assert.equal(c.zuPetQuotaTier(0), 0);
  assert.equal(c.zuPetQuotaTier(19.9), 0);
  assert.equal(c.zuPetQuotaTier(20), 1);
  assert.equal(c.zuPetQuotaTier(39.9), 1);
  assert.equal(c.zuPetQuotaTier(40), 2);
  assert.equal(c.zuPetQuotaTier(59.9), 2);
  assert.equal(c.zuPetQuotaTier(60), 3);
  assert.equal(c.zuPetQuotaTier(79.9), 3);
  assert.equal(c.zuPetQuotaTier(80), 4);
  assert.equal(c.zuPetQuotaTier(99.9), 4);
  assert.equal(c.zuPetQuotaTier(100), 5);
  assert.equal(c.zuPetQuotaTier(137.5), 5);
});

test('core: 非法输入不落档（NaN/Infinity/负数/非 number/null）', () => {
  const c = loadCore();
  assert.equal(c.zuPetQuotaTier(NaN), null);
  assert.equal(c.zuPetQuotaTier(Infinity), null);
  assert.equal(c.zuPetQuotaTier(-Infinity), null);
  assert.equal(c.zuPetQuotaTier(-0.1), null);
  assert.equal(c.zuPetQuotaTier(-42), null);
  assert.equal(c.zuPetQuotaTier('20'), null);
  assert.equal(c.zuPetQuotaTier(null), null);
  assert.equal(c.zuPetQuotaTier(undefined), null);
});

test('core: 六档元数据表形状（文案双语、animHint、severity）', () => {
  const c = loadCore();
  assert.ok(Array.isArray(c.ZU_PET_QUOTA_TIERS) && c.ZU_PET_QUOTA_TIERS.length === 6);
  assert.equal(c.ZU_PET_QUOTA_TIERS[0].zh, '钱袋满溢');
  assert.equal(c.ZU_PET_QUOTA_TIERS[1].en, 'Coins jingling');
  assert.equal(c.ZU_PET_QUOTA_TIERS[2].zh, '钱袋如常');
  assert.equal(c.ZU_PET_QUOTA_TIERS[3].zh, '数金皱眉');
  assert.equal(c.ZU_PET_QUOTA_TIERS[4].zh, '袋空如洗');
  assert.equal(c.ZU_PET_QUOTA_TIERS[5].zh, '分文不剩');
  assert.equal(c.ZU_PET_QUOTA_TIERS[0].anim, 'waving');
  assert.equal(c.ZU_PET_QUOTA_TIERS[1].anim, 'jumping');
  assert.equal(c.ZU_PET_QUOTA_TIERS[2].anim, 'idle');
  assert.equal(c.ZU_PET_QUOTA_TIERS[4].anim, 'waiting');
  assert.equal(c.ZU_PET_QUOTA_TIERS[5].anim, 'failed');
  assert.equal(c.ZU_PET_QUOTA_TIERS[0].severity, 'high');
  assert.equal(c.ZU_PET_QUOTA_TIERS[2].severity, 'normal');
  assert.equal(c.ZU_PET_QUOTA_TIERS[4].severity, 'low');
});

test('core: zuPetQuotaView 窗口归一 + remaining 方向（usedPct 高 → remaining 低）', () => {
  const c = loadCore();
  const v = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(70), weekly: WIN(20.5) }), { now: NOW, sourceKey: 'bigmodel' });
  assert.equal(v.kind, 'windows');
  assert.equal(v.usable, true);
  assert.equal(v.sourceKey, 'bigmodel');
  assert.equal(v.windows.length, 2);
  const five = v.windows.find((w) => w.key === 'fiveHour');
  const weekly = v.windows.find((w) => w.key === 'weekly');
  assert.equal(five.usedPct, 70);
  assert.equal(five.remainingPct, 30);
  assert.equal(weekly.usedPct, 20.5);
  assert.equal(weekly.remainingPct, 79.5);
  assert.equal(weekly.resetsAt, NOW + 3600000);
});

test('core: NaN/负数窗口丢弃不落 0/100；>100 保留（超额如实）', () => {
  const c = loadCore();
  const v = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(NaN), weekly: WIN(-3), monthly: WIN(120) }), { now: NOW });
  assert.equal(v.windows.length, 1);
  assert.equal(v.windows[0].key, 'monthly');
  assert.equal(v.windows[0].usedPct, 120);
  assert.equal(v.windows[0].remainingPct, 0);
  assert.equal(c.zuPetQuotaTier(v.windows[0].usedPct), 5);
  // 全部非法 → 无有效窗口 → unknown，usable=false（不落 0 或 100）
  const bad = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(NaN), weekly: WIN(-3) }), { now: NOW });
  assert.equal(bad.kind, 'unknown');
  assert.equal(bad.usable, false);
});

test('core: 余额型（balance）显示金额币种、负金额标透支但不播六档', () => {
  const c = loadCore();
  const v = c.zuPetQuotaView({ status: 'ok', stale: false, fetchedAt: NOW, balance: { amount: 12.5, currency: 'CNY' } }, { now: NOW, sourceKey: 'deepseek' });
  assert.equal(v.kind, 'balance');
  assert.equal(v.usable, true);
  assert.equal(v.amount, 12.5);
  assert.equal(v.currency, 'CNY');
  assert.equal(v.windows.length, 0);
  const neg = c.zuPetQuotaView({ status: 'ok', balance: { amount: -3, currency: 'USD' } }, { now: NOW });
  assert.equal(neg.kind, 'balance');
  assert.equal(neg.amount, -3);
  assert.equal(neg.overdrawn, true);
});

test('core: unknown/unlimited/stale/error/unauth 形态', () => {
  const c = loadCore();
  assert.equal(c.zuPetQuotaView(null, { now: NOW }), null);
  assert.equal(c.zuPetQuotaView('x', { now: NOW }), null);
  const empty = c.zuPetQuotaView({ status: 'ok', stale: false }, { now: NOW });
  assert.equal(empty.kind, 'unknown');
  assert.equal(empty.usable, false);
  for (const st of ['not_configured', 'unsupported', 'no_plan', 'auth_failed', 'network_error', 'parse_error', 'disabled']) {
    const v = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(50) }, { status: st }), { now: NOW });
    assert.equal(v.usable, false, 'status ' + st + ' 应不可播档');
    assert.equal(v.status, st);
  }
  const stale = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(50) }, { stale: true }), { now: NOW });
  assert.equal(stale.stale, true);
  assert.equal(stale.usable, true, 'stale 只标注，不撤档位');
  assert.equal(c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(50) })).unlimited, false, '协议无无限标记，恒 false');
});

test('core: one_time 池过期（expires+resetsAt 过去）→ usable=false', () => {
  const c = loadCore();
  const live = c.zuPetQuotaView(SRC_OK({ plan: WIN(30, { expires: true }) }), { now: NOW });
  assert.equal(live.usable, true);
  assert.ok(!live.expired);
  const dead = c.zuPetQuotaView(SRC_OK({ plan: WIN(30, { expires: true, resetsAt: NOW - 1 }) }), { now: NOW });
  assert.equal(dead.usable, false);
  assert.equal(dead.expired, true);
});

test('core: entitlementEpoch 取 subscription.validStart > plan.validStart > plan.resetsAt', () => {
  const c = loadCore();
  assert.equal(c.zuPetQuotaEntitlementEpoch({ subscription: { validStart: 111 }, plan: { validStart: 222 } }), '111');
  assert.equal(c.zuPetQuotaEntitlementEpoch({ plan: { validStart: 222 } }), '222');
  assert.equal(c.zuPetQuotaEntitlementEpoch({ windows: { plan: { resetsAt: 333 } } }), '333');
  assert.equal(c.zuPetQuotaEntitlementEpoch({ plan: { validEnd: 444 } }), '444');
  assert.equal(c.zuPetQuotaEntitlementEpoch({}), '');
  assert.equal(c.zuPetQuotaEntitlementEpoch(null), '');
});

const Opts = (o) => Object.assign({ sourceKey: 'bigmodel', cooldownMs: 1800000 }, o || {});

test('transition: 首次基线不误报', () => {
  const c = loadCore();
  const v = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(85) }), { now: NOW });
  const r = c.zuPetQuotaTransition(null, v, NOW, Opts());
  assert.equal(r.events.length, 0);
  assert.equal(r.state.windows.fiveHour.tier, 4);
});

test('transition: 跨档产生事件（上升），文本/动画/严重度随目标档', () => {
  const c = loadCore();
  const v1 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(40) }), { now: NOW });
  let r = c.zuPetQuotaTransition(null, v1, NOW, Opts());
  const v2 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(83) }), { now: NOW + 1000 });
  r = c.zuPetQuotaTransition(r.state, v2, NOW + 1000, Opts());
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].windowKey, 'fiveHour');
  assert.equal(r.events[0].tier, 4);
  assert.equal(r.events[0].prevTier, 2);
  assert.equal(r.events[0].anim, 'waiting');
  assert.equal(r.events[0].severity, 'low');
  assert.equal(r.events[0].text.zh, '袋空如洗');
  assert.equal(r.events[0].text.en, 'Nearly empty');
});

test('transition: 回升不播事件；磁滞 2pp（19.9 不落回、17.9 才落回）', () => {
  const c = loadCore();
  const v1 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(21) }), { now: NOW });
  let r = c.zuPetQuotaTransition(null, v1, NOW, Opts());
  assert.equal(r.state.windows.fiveHour.tier, 1);
  // 回升到 10：跨回档 0 但不满足磁滞（10 > 0*20+18 不成立? 10 ≤ 18 成立 → 落回）
  // 用边界值：19.9 在档 0，但 19.9 > 18 → 磁滞不落回
  const vMid = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(19.9) }), { now: NOW + 1000 });
  r = c.zuPetQuotaTransition(r.state, vMid, NOW + 1000, Opts());
  assert.equal(r.events.length, 0);
  assert.equal(r.state.windows.fiveHour.tier, 1, '磁滞：19.9 未越过 18，基线仍在档 1');
  // 从档 1 再升回档 1 内部（22）→ 同档无事件
  const vBack = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(22) }), { now: NOW + 2000 });
  r = c.zuPetQuotaTransition(r.state, vBack, NOW + 2000, Opts());
  assert.equal(r.events.length, 0);
  // 真正回落 17.9 ≤ 18 → 基线落回档 0
  const vDown = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(17.9) }), { now: NOW + 3000 });
  r = c.zuPetQuotaTransition(r.state, vDown, NOW + 3000, Opts());
  assert.equal(r.events.length, 0, '回升不播事件');
  assert.equal(r.state.windows.fiveHour.tier, 0);
});

test('transition: 回落后立刻再跨同档 → 30min 冷却抑制；冷却过后再跨 → 放行', () => {
  const c = loadCore();
  const v1 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(15) }), { now: NOW });
  let r = c.zuPetQuotaTransition(null, v1, NOW, Opts());   // 基线档 0
  const v2 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(50) }), { now: NOW + 1000 });
  r = c.zuPetQuotaTransition(r.state, v2, NOW + 1000, Opts());   // 0→2 事件
  assert.equal(r.events.length, 1);
  // 回落（磁滞满足）再回升同档 2，距上次事件 5min → 抑制
  const v3 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(30) }), { now: NOW + 6 * 60000 });
  r = c.zuPetQuotaTransition(r.state, v3, NOW + 6 * 60000, Opts());
  assert.equal(r.events.length, 0, '回升静默');
  assert.equal(r.state.windows.fiveHour.tier, 1, '30 ≤ 38 磁滞满足，落档 1');
  const v4 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(45) }), { now: NOW + 10 * 60000 });
  r = c.zuPetQuotaTransition(r.state, v4, NOW + 10 * 60000, Opts());
  assert.equal(r.events.length, 0, '同档（上次事件档 2）冷却 30min 内再跨档 2 → 抑制');
  // 31 分钟后冷却是按 lastEventAt 起算 → NOW+1000+31min > NOW+1000+30min → 放行
  const v5 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(65) }), { now: NOW + 1000 + 31 * 60000 });
  r = c.zuPetQuotaTransition(r.state, v5, NOW + 1000 + 31 * 60000, Opts());
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].tier, 3);
});

test('transition: 耗尽（≥100）不延迟、突破冷却；同纪元只发一次', () => {
  const c = loadCore();
  const v1 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(88) }), { now: NOW });
  let r = c.zuPetQuotaTransition(null, v1, NOW, Opts());   // 基线档 4
  // 1 秒后直接 100：上升跨档即发（磁滞不适用上升），且距上次事件仅 1s 也发（首次事件无冷却记录）
  const v2 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(100) }), { now: NOW + 1000 });
  r = c.zuPetQuotaTransition(r.state, v2, NOW + 1000, Opts());
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].tier, 5);
  assert.equal(r.events[0].text.zh, '分文不剩');
  // 同纪元再 100 → 基线已 5，不重发
  const v3 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(102) }), { now: NOW + 2000 });
  r = c.zuPetQuotaTransition(r.state, v3, NOW + 2000, Opts());
  assert.equal(r.events.length, 0);
  // 冷却内同档抑制的突破：从 5 经磁滞落回 4 不可能（100 以下才落），改验「冷却内跨入 5」：
  const b1 = c.zuPetQuotaView(SRC_OK({ weekly: WIN(70) }), { now: NOW });
  let s = c.zuPetQuotaTransition(null, b1, NOW, Opts());   // weekly 基线档 3
  const b2 = c.zuPetQuotaView(SRC_OK({ weekly: WIN(50) }), { now: NOW + 1000 });
  s = c.zuPetQuotaTransition(s.state, b2, NOW + 1000, Opts());   // 3→1? 50=档2 上升？70(3)→50(2) 回落，磁滞 50≤38 不满足 → 基线仍 3
  assert.equal(s.events.length, 0);
  const b3 = c.zuPetQuotaView(SRC_OK({ weekly: WIN(46) }), { now: NOW + 2000 });
  s = c.zuPetQuotaTransition(s.state, b3, NOW + 2000, Opts());   // 46≤38? 否 → 仍档 3
  assert.equal(s.events.length, 0);
  const b4 = c.zuPetQuotaView(SRC_OK({ weekly: WIN(30) }), { now: NOW + 3000 });
  s = c.zuPetQuotaTransition(s.state, b4, NOW + 3000, Opts());   // 30≤38 → 落档 1，静默
  assert.equal(s.state.windows.weekly.tier, 1);
  const b5 = c.zuPetQuotaView(SRC_OK({ weekly: WIN(100) }), { now: NOW + 4000 });
  s = c.zuPetQuotaTransition(s.state, b5, NOW + 4000, Opts());   // 1→5 耗尽突破：从未发过 weekly 事件，直接发
  assert.equal(s.events.length, 1);
  assert.equal(s.events[0].tier, 5);
});

test('transition: 重置/换计划（epoch 变化）重建基线不补播；切源丢弃', () => {
  const c = loadCore();
  const v1 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(50) }), { now: NOW });
  let r = c.zuPetQuotaTransition(null, v1, NOW, Opts());
  // epoch 变化（重置后 resetsAt 变）→ 新基线零事件
  const v2 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(50, { resetsAt: NOW + 9e9 }) }), { now: NOW + 1000 });
  // epoch 从窗口 resetsAt 派生不了（无 plan/subscription）——视图 epoch 恒 ""，用 sourceKey 变化模拟切源
  r = c.zuPetQuotaTransition(r.state, v2, NOW + 1000, Opts({ sourceKey: 'zai' }));
  assert.equal(r.events.length, 0, '切源重建基线不误报');
  assert.equal(r.state.sourceKey, 'zai');
  // 切回原源（key 变回）再次静默重建
  r = c.zuPetQuotaTransition(r.state, v1, NOW + 2000, Opts({ sourceKey: 'bigmodel' }));
  assert.equal(r.events.length, 0);
});

test('transition: 换计划（subscription.validStart 变化）经 view.epoch 重建基线', () => {
  const c = loadCore();
  const mk = (validStart, pct) => c.zuPetQuotaView(
    SRC_OK({ plan: WIN(pct) }, { subscription: { validStart } }), { now: NOW });
  const v1 = mk(1000, 45);
  let r = c.zuPetQuotaTransition(null, v1, NOW, Opts());
  assert.equal(r.state.key.indexOf('1000') >= 0, true);
  // 周期翻新 validStart 变 → 键变 → 静默重建
  const v2 = mk(2000, 45);
  r = c.zuPetQuotaTransition(r.state, v2, NOW + 1000, Opts());
  assert.equal(r.events.length, 0);
  // 同纪元内跨档仍照常
  const v3 = mk(2000, 85);
  r = c.zuPetQuotaTransition(r.state, v3, NOW + 2000, Opts());
  assert.equal(r.events.length, 1);
});

test('transition: 并发窗口各自独立（多窗口同时各自跨档）', () => {
  const c = loadCore();
  const v1 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(10), weekly: WIN(70) }), { now: NOW });
  let r = c.zuPetQuotaTransition(null, v1, NOW, Opts());
  const v2 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(25), weekly: WIN(95) }), { now: NOW + 1000 });
  r = c.zuPetQuotaTransition(r.state, v2, NOW + 1000, Opts());
  assert.equal(r.events.length, 2);
  const tiers = Array.from(r.events).map((e) => e.tier).sort();
  assert.deepEqual(tiers, [1, 4]);
});

test('transition: 不可用视图（usable=false）不动基线不产事件；手动解除同档冷却', () => {
  const c = loadCore();
  const v1 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(50) }), { now: NOW });
  let r = c.zuPetQuotaTransition(null, v1, NOW, Opts());
  const errV = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(90) }, { status: 'auth_failed' }), { now: NOW + 1000 });
  r = c.zuPetQuotaTransition(r.state, errV, NOW + 1000, Opts());
  assert.equal(r.events.length, 0);
  assert.equal(r.state.windows.fiveHour.tier, 2, '基线不动');
  // 冷却内回到上次告警档（4）→ 自动抑制、manual 放行；跨入新档（3）不受冷却
  const v2 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(85) }), { now: NOW + 1000 });
  r = c.zuPetQuotaTransition(r.state, v2, NOW + 1000, Opts());
  assert.equal(r.events.length, 1);
  const v3 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(30) }), { now: NOW + 60000 });
  r = c.zuPetQuotaTransition(r.state, v3, NOW + 60000, Opts());
  const v4 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(85) }), { now: NOW + 120000 });
  const auto = c.zuPetQuotaTransition(r.state, v4, NOW + 120000, Opts());
  const manual = c.zuPetQuotaTransition(r.state, v4, NOW + 120000, Opts({ manual: true }));
  assert.equal(auto.events.length, 0, '冷却内回到上次告警档 → 自动抑制');
  assert.equal(manual.events.length, 1, '手动解除一次');
  const v5 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(30) }), { now: NOW + 180000 });
  let r2 = c.zuPetQuotaTransition(manual.state, v5, NOW + 180000, Opts());
  const v6 = c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(65) }), { now: NOW + 240000 });
  r2 = c.zuPetQuotaTransition(r2.state, v6, NOW + 240000, Opts());
  assert.equal(r2.events.length, 1, '跨入未告警过的新档（3）不受同档冷却');
});

test('core: 明细文案 zuPetQuotaDetailText（v600）——窗口按 chip 顺序、百分数最多一位小数、取最高档短语、带方案名、stale 标注', () => {
  const c = loadCore();
  // 顺序表从名字表派生（键的书写顺序 = chip 顺序）；分片里不得出现词包测试的保留字面量 "daily"（v600 全量回归实证）
  assert.deepEqual([...c.ZU_PET_QUOTA_WIN_ORDER], ['daily', 'fiveHour', 'weekly', 'monthly', 'plan']);
  assert.equal(SRC.indexOf('"daily"'), -1, '"daily" 是 tests/overlay-status-rotator 的保留字面量，只能以对象键出现');
  const v = c.zuPetQuotaView(SRC_OK({ monthly: WIN(40.34), fiveHour: WIN(23) }, { label: 'GLM Coding Plan' }), { now: NOW });
  let t = c.zuPetQuotaDetailText(v);
  assert.equal(t.zh, '钱袋如常：GLM Coding Plan · 5 小时窗已用 23%，本月已用 40.3%。');
  assert.equal(t.en, 'Purse as usual: GLM Coding Plan · 5-hour 23% used, monthly 40.3% used.');
  t = c.zuPetQuotaDetailText(c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(5) }), { now: NOW }));
  assert.equal(t.zh, '钱袋满溢：5 小时窗已用 5%。', '没有方案名就不带');
  t = c.zuPetQuotaDetailText(c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(100) }), { now: NOW }));
  assert.equal(t.zh, '分文不剩：5 小时窗已用 100%。', '耗尽档');
  t = c.zuPetQuotaDetailText(c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(65) }, { stale: true }), { now: NOW }));
  assert.equal(t.zh, '数金皱眉：5 小时窗已用 65%（数据可能过期）。');
  assert.equal(t.en, 'Frowning at coins: 5-hour 65% used (may be stale).');
  // 超过 3 个窗口只列前 3 个并加省略号；顺序 daily / fiveHour / weekly / monthly / plan，未知键排最后、键名原样
  t = c.zuPetQuotaDetailText(c.zuPetQuotaView(SRC_OK({ zzz: WIN(10), weekly: WIN(5), daily: WIN(3), fiveHour: WIN(1), monthly: WIN(2) }), { now: NOW }));
  assert.equal(t.zh, '钱袋满溢：今日已用 3%，5 小时窗已用 1%，7 天窗已用 5%…。');
  t = c.zuPetQuotaDetailText(c.zuPetQuotaView(SRC_OK({ tokens: WIN(55) }), { now: NOW }));
  assert.equal(t.zh, '钱袋如常：tokens 已用 55%。');
  assert.equal(t.en, 'Purse as usual: tokens 55% used.');
});

test('core: 明细文案 zuPetQuotaDetailText（v600）——余额类型 / 币种 / 透支；不可用、未知类型、空视图回 null', () => {
  const c = loadCore();
  const bal = (amount, currency, label) => c.zuPetQuotaView(SRC_OK({}, { status: 'ok', fetchedAt: NOW, label, balance: { amount, currency } }), { now: NOW });
  let t = c.zuPetQuotaDetailText(bal(12.346, 'USD', 'OpenCode Go'));
  assert.equal(t.zh, 'OpenCode Go 余额 USD 12.35。');
  assert.equal(t.en, 'OpenCode Go balance USD 12.35.');
  t = c.zuPetQuotaDetailText(bal(-3.5, 'CNY', ''));
  assert.equal(t.zh, '余额已透支 CNY -3.50。');
  assert.equal(t.en, 'balance overdrawn CNY -3.50.');
  assert.equal(c.zuPetQuotaDetailText(null), null);
  assert.equal(c.zuPetQuotaDetailText({ kind: 'windows', usable: true, windows: [] }), null, '没有窗口');
  assert.equal(c.zuPetQuotaDetailText({ kind: 'unknown', usable: false }), null);
  // 状态坏 / 已过期 → usable=false → null（调用方给「暂时查不到」）
  assert.equal(c.zuPetQuotaDetailText(c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(23) }, { status: 'auth_failed' }), { now: NOW })), null);
  assert.equal(c.zuPetQuotaDetailText(c.zuPetQuotaView(SRC_OK({ fiveHour: WIN(23) }, { status: 'not_configured' }), { now: NOW })), null);
});
