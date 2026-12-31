'use strict';
/* A03「雪世界」W2·buddyTransfer 源方（SnowTale 侧，IF-v1.1 §B.2＋v1.1.1 勘误）：
 * - offer 真值表：低优先级状态（漫步／发呆）接单；掉落／拖动中／零企鹅／场景不符拒绝（no_idle／dragging）；
 *   自主扩展关闭（buddies:false）拒绝（disabled）；同一 token 幂等；同一时刻只锁一只；
 * - hide／done 保持隐藏：不参与物理、不进渲染快照；重复 hide 幂等回执；
 * - abort 回到当前有效平台：原承载面在就落回；承载面消失落到正下方最近可达面；隐藏中先恢复可见；
 * - 源方主动中止（v1.1.1）：用户拖动已锁定企鹅 → dragging；企鹅归零 → no_buddy；承载面全消 → unsafe；
 * - 攀爬／降落伞／铲车避险等不可接单状态由 33-link-protocol 的纯资格表穷举断言。
 * 物理夹具与 tests/theme-snowfx-buddy-ladder.test.cjs 同源（固定种子、真机形态几何）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const pack = require('./helpers/theme-pack-load.cjs');

function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const PHYS = ['10-snow-physics', '16-wind-field', '17-mpm-solver', '18-mpm-patches', '24-mpm-auto-mode', '28-cornice',
  '29-avalanche', '30-plow-dynamics', '22-mpm-history', '23-patch-finalize', '43-decor-layout', '33-link-protocol'];
function loadPhys(exported) {
  const source = PHYS.map((name) => pack.fragmentSource(name)).join('\n');
  return new Function(source + '\nreturn {' + exported.join(',') + '};')();
}
const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
const W = 1200, H = 800, LEDGE_Y = 640, FLOOR_Y = 800;
function world({ ledge = true } = {}) {
  const R = 16, round = { tl: R, tr: R, br: R, bl: R };
  const list = [];
  if (ledge) list.push({ id: 'L', epoch: 3, paneKey: 'P', kind: 'ledge', role: 'composer', layerKey: 'composer', x0: 220, x1: 980, top: LEDGE_Y - 80, baseY: LEDGE_Y, legal: true,
    radii: round, supportSpan: { left: 229, right: 971 }, occluders: [], allowed: ALLOWED });
  list.push({ id: 'G', epoch: 3, paneKey: 'P', kind: 'floor', role: 'ground', layerKey: 'ground', x0: 0, x1: 1184, top: LEDGE_Y, baseY: FLOOR_Y, legal: true,
    radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: 1178 }, allowed: ALLOWED,
    occluders: ledge ? [{ role: 'composer', x: 220, y: LEDGE_Y, width: 760, height: FLOOR_Y - LEDGE_Y, radii: round }] : [] });
  return list;
}
const PENGUIN_COUNTS = { buddyPuppy: 0, buddyPenguin: 1, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 };
const ZERO_COUNTS = { buddyPuppy: 0, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 };
/* 真包分片直载＋包内总线挂假 Core 发送器：command() 走与 20-scene-host 完全相同的路由。 */
function makeTransferSim({ seed = 11, penguinCounts = PENGUIN_COUNTS, buddies = true } = {}) {
  const { zuSnowCreateSimulation, zuSnowLinkBus } = loadPhys(['zuSnowCreateSimulation', 'zuSnowLinkBus']);
  const sim = zuSnowCreateSimulation({ width: W, height: H, maxDepth: 24, surfaces: world(), rng: lcg(seed), buddies,
    ledgeSnow: true, dockSnow: true, cornerSnow: true, snowViewport: { x: 0, y: 0, width: W, height: H } });
  assert.equal(sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }), true);
  assert.equal(sim.configureTrees({ enabled: false, placement: 'edges', gifts: false }), true);
  if (buddies) sim.setBuddyCounts(penguinCounts);
  const reports = [];
  const bus = zuSnowLinkBus();
  bus.attach('a'.repeat(32), 7, (type, payload) => { assert.equal(type, 'linkReport'); reports.push(payload); });
  sim.advance(1 / 60);   /* 伙伴出生 */
  return { sim, bus, reports };
}
const offer = (bus, token, scene) => bus.command({ kind: 'transferOffer', token, scene: scene || 'penguins' });
const hide = (bus, token) => bus.command({ kind: 'transferHide', token });
const done = (bus, token) => bus.command({ kind: 'transferDone', token });
const abort = (bus, token) => bus.command({ kind: 'transferAbort', token });
const kindsOf = (reports) => reports.map((r) => r.kind + (r.reason ? ':' + r.reason : ''));

test('T1 offer 真值表：漫步企鹅接单；同 token 幂等；他 token 拒 no_idle；场景不符拒 no_idle（IF-v1.1 §B.2）', () => {
  const { sim, bus, reports } = makeTransferSim({ seed: 11 });
  assert.equal(offer(bus, 'tok-1'), true);
  assert.deepEqual(kindsOf(reports), ['transferAccepted'], '接单');
  assert.equal(reports[0].version, 1);
  assert.equal(reports[0].generation, 7);
  assert.equal(reports[0].seq, 1);
  assert.equal(reports[0].token, 'tok-1');
  assert.equal(reports[0].species, 'penguin');
  const lock = sim.linkTransfer();
  assert.equal(lock.state, 'locked');
  assert.equal(lock.token, 'tok-1');
  assert.equal(offer(bus, 'tok-1'), true, '同 token 幂等');
  assert.deepEqual(kindsOf(reports), ['transferAccepted', 'transferAccepted'], '再回一次 accepted，不重复锁定');
  assert.equal(sim.linkTransfer().state, 'locked');
  assert.equal(offer(bus, 'tok-2'), true);
  assert.deepEqual(kindsOf(reports), ['transferAccepted', 'transferAccepted', 'transferRejected:no_idle'], '同一时刻只锁一只');
  assert.equal(sim.linkTransfer().token, 'tok-1', '仍锁第一只');
  const lockedId = sim.linkTransfer().buddyId;
  assert.equal(sim.snapshot().buddies.some((b) => b.id === lockedId), true, '锁定的企鹅照常出镜（还没隐藏）');
});

test('T2 掉落／被拖／降落伞中的企鹅不接单：掉落与被拖走端到端，其余状态走纯资格表穷举（IF §B.2＋04 优先序）', () => {
  const { zuLinkBuddyTransferable } = loadPhys(['zuLinkBuddyTransferable']);
  const base = { species: 'penguin', action: 'stroll' };
  assert.equal(zuLinkBuddyTransferable(base), true, '漫步可接单');
  assert.equal(zuLinkBuddyTransferable({ ...base, action: 'idle' }), true, '发呆可接单');
  for (const bad of [
    { falling: true }, { parachute: true }, { climbing: true }, { toLadder: true, action: 'toLadder' },
    { wall: true }, { dragging: true }, { cannon: true }, { carrying: true }, { cheering: true },
    { leaving: true }, { hidden: true }, { species: 'puppy' }, { action: 'buildSnowman' }, { action: 'throwBall' }])
    assert.equal(zuLinkBuddyTransferable({ ...base, ...bad }), false, '不可接单：' + JSON.stringify(bad));
  /* 端到端：releaseBuddy 出去的掉落企鹅与手里拖着的企鹅各自拒绝。 */
  const falling = makeTransferSim({ seed: 13 });
  const b = falling.sim.snapshot().buddies[0];
  assert.equal(falling.sim.grabBuddy(b.x, b.y - 12), b.id, '抓起企鹅');
  falling.sim.dragBuddy(b.x + 60, b.y - 60, 0.016);
  falling.sim.releaseBuddy(b.x + 140, b.y - 140);   /* 甩出去：进入掉落 */
  assert.equal(falling.sim.renderSnapshot().entities[0].state, 'falling', '企鹅在掉落中');
  assert.equal(offer(falling.bus, 'tok-fall'), true);
  assert.deepEqual(kindsOf(falling.reports), ['transferRejected:no_idle'], '掉落中不接单');
  const dragging = makeTransferSim({ seed: 13 });
  const d = dragging.sim.snapshot().buddies[0];
  assert.equal(dragging.sim.grabBuddy(d.x, d.y - 12), d.id);
  assert.equal(offer(dragging.bus, 'tok-drag'), true);
  assert.deepEqual(kindsOf(dragging.reports), ['transferRejected:dragging'], '候选正被拖 → dragging');
});

test('T3 零企鹅 → no_idle；自主扩展关闭 → disabled（IF §B.2 步骤 3）', () => {
  const zero = makeTransferSim({ seed: 17, penguinCounts: ZERO_COUNTS });
  assert.equal(offer(zero.bus, 'tok-0'), true);
  assert.deepEqual(kindsOf(zero.reports), ['transferRejected:no_idle'], '企鹅 0 只 → no_idle');
  const off = makeTransferSim({ seed: 17, buddies: false });
  assert.equal(offer(off.bus, 'tok-off'), true);
  assert.deepEqual(kindsOf(off.reports), ['transferRejected:disabled'], 'buddies 关闭 → disabled');
});

test('T4 hide／done 保持隐藏：不参与物理、不进 snapshot 与渲染快照；重复 hide 幂等回执；未知 token 忽略（IF §B.2 步骤 5–6）', () => {
  const { sim, bus, reports } = makeTransferSim({ seed: 19 });
  assert.equal(offer(bus, 'tok-h'), true);
  const id = sim.linkTransfer().buddyId;
  assert.equal(hide(bus, 'tok-h'), true);
  assert.deepEqual(kindsOf(reports), ['transferAccepted', 'transferHidden']);
  assert.equal(sim.linkTransfer().state, 'hidden');
  assert.equal(sim.snapshot().buddies.some((b) => b.id === id), false, '公共快照不含隐藏企鹅');
  assert.equal(sim.renderSnapshot().entities.some((e) => e.id === id), false, '渲染快照不含隐藏企鹅');
  const n0 = sim.snapshot().buddies.length;
  for (let t = 0; t < 60 * 2; t++) sim.advance(1 / 60);
  assert.equal(sim.snapshot().buddies.length, n0, '隐藏企鹅不参与物理（也不被自然行为搬动）');
  assert.equal(hide(bus, 'tok-h'), true, '重复 hide');
  assert.deepEqual(kindsOf(reports), ['transferAccepted', 'transferHidden', 'transferHidden'], '幂等回执，seq 前进');
  assert.equal(reports[2].seq, reports[1].seq + 1);
  assert.equal(done(bus, 'tok-h'), true);
  assert.equal(sim.linkTransfer().state, 'done', 'done 后保持隐藏（替身在场）');
  assert.deepEqual(kindsOf(reports), ['transferAccepted', 'transferHidden', 'transferHidden'], 'done 不回消息');
  assert.equal(done(bus, 'tok-h'), true, 'done 幂等');
  assert.equal(sim.linkTransfer().state, 'done');
  hide(bus, 'tok-x'); abort(bus, 'tok-x'); done(bus, 'tok-x');   /* 未知 token：路由层接受，状态机忽略 */
  assert.deepEqual(kindsOf(reports), ['transferAccepted', 'transferHidden', 'transferHidden'], '未知 token 不产生消息');
  assert.equal(sim.linkTransfer().state, 'done', '未知 token 不改状态');
});

test('T5 abort 回到当前有效平台：檐面还在就落回原承载面；隐藏中先恢复可见（IF §B.2 中止）', () => {
  const { sim, bus, reports } = makeTransferSim({ seed: 23 });
  assert.equal(offer(bus, 'tok-a'), true);
  const id = sim.linkTransfer().buddyId;
  assert.equal(hide(bus, 'tok-a'), true);
  assert.equal(abort(bus, 'tok-a'), true);
  assert.equal(sim.linkTransfer().idle, true, '交接清空');
  assert.deepEqual(kindsOf(reports), ['transferAccepted', 'transferHidden'], 'abort 不回消息（Core 发起的）');
  let back = null;
  for (let t = 0; t < 60 * 4 && !back; t++) {
    sim.advance(1 / 60);
    const b = sim.snapshot().buddies.find((x) => x.id === id);
    if (b && !b.falling && b.region === 0) back = b;
  }
  assert.ok(back, '企鹅恢复可见并落回檐面（原承载面仍在）');
  assert.equal(sim.renderSnapshot().entities.some((e) => e.id === id), true, '渲染快照恢复');
});

test('T6 abort：原承载面消失 → 落到正下方最近可达面（地面），不跨空隙瞬移（IF §B.2）', () => {
  const { sim, bus } = makeTransferSim({ seed: 29 });
  assert.equal(offer(bus, 'tok-g'), true);
  const id = sim.linkTransfer().buddyId;
  const bx = sim.snapshot().buddies.find((b) => b.id === id).x;
  assert.equal(hide(bus, 'tok-g'), true);
  /* 换几何：输入框檐面（承载面 0）消失，只剩地面。 */
  assert.equal(sim.setGeometry(world({ ledge: false }), { width: W, height: H }), true);
  assert.equal(abort(bus, 'tok-g'), true);
  let back = null;
  for (let t = 0; t < 60 * 5 && !back; t++) {
    sim.advance(1 / 60);
    const b = sim.snapshot().buddies.find((x) => x.id === id);
    if (b && !b.falling) back = b;
  }
  assert.ok(back, '企鹅落回可见平台');
  assert.equal(back.region, 0, '落在正下方最近可达面（檐面消失后的地面）');
  assert.ok(Math.abs(back.x - bx) < 20, '竖直下落，没有横向瞬移：' + bx + '→' + back.x);
});

test('T7 用户拖动已锁定的企鹅 → 源方主动中止 dragging，随后照常可拖（v1.1.1）', () => {
  const { sim, bus, reports } = makeTransferSim({ seed: 31 });
  assert.equal(offer(bus, 'tok-d'), true);
  const id = sim.linkTransfer().buddyId;
  const b = sim.snapshot().buddies.find((x) => x.id === id);
  assert.equal(sim.grabBuddy(b.x, b.y - 12), id, '抓起已锁定的企鹅');
  assert.deepEqual(kindsOf(reports), ['transferAccepted', 'transferAbort:dragging'], '源方主动中止 dragging');
  assert.equal(reports[1].token, 'tok-d');
  assert.equal(sim.linkTransfer().idle, true, '锁已解除');
  assert.equal(sim.dragBuddy(b.x + 40, b.y - 30, 0.016), true, '拖动照常进行');
  hide(bus, 'tok-d');   /* 旧 token：状态机不再受理 */
  assert.deepEqual(kindsOf(reports), ['transferAccepted', 'transferAbort:dragging'], '旧 token 的 hide 不产生消息');
  assert.equal(sim.releaseBuddy(b.x + 40, b.y - 30), true);
});

test('T8 企鹅归零 → 源方中止 no_buddy；场景重建（企鹅仍在）→ scene_changed（v1.1.1）', () => {
  const { sim, bus, reports } = makeTransferSim({ seed: 37 });
  assert.equal(offer(bus, 'tok-n'), true);
  sim.setBuddyCounts(ZERO_COUNTS);
  assert.deepEqual(kindsOf(reports), ['transferAccepted', 'transferAbort:no_buddy'], '企鹅归零主动中止');
  assert.equal(sim.linkTransfer().idle, true);
  const keep = makeTransferSim({ seed: 37 });
  assert.equal(offer(keep.bus, 'tok-s'), true);
  keep.sim.setBuddyCounts(PENGUIN_COUNTS);   /* 同形设置（rebuild 路径） */
  assert.deepEqual(kindsOf(keep.reports), ['transferAccepted', 'transferAbort:scene_changed'], '重建无法保住锁定个体 → scene_changed');
});

test('T9 承载面全部消失 → 源方主动中止 unsafe（v1.1.1）', () => {
  const { sim, bus, reports } = makeTransferSim({ seed: 41 });
  assert.equal(offer(bus, 'tok-u'), true);
  assert.equal(hide(bus, 'tok-u'), true);
  assert.equal(sim.setGeometry([], { width: W, height: H }), true, '空几何可迁移');
  sim.advance(1 / 60);
  assert.deepEqual(kindsOf(reports), ['transferAccepted', 'transferHidden', 'transferAbort:unsafe'], '下一步 unsafe 中止');
  assert.equal(sim.linkTransfer().idle, true);
});

test('T10 渲染快照最小出口（IF §7）：实体键集与语义、hidden 恒 false、weather 只含目标值', () => {
  const { sim, bus } = makeTransferSim({ seed: 43 });
  const rs = sim.renderSnapshot();
  assert.ok(rs.entities.length >= 1, '有实体');
  for (const e of rs.entities) {
    /* W4（A03 意图层／A04 渲染接线点）：实体键集加 intent／intentPose／intentPhase／intentCarry（无意图时全 null，键恒在） */
    assert.deepEqual(Object.keys(e).sort(), ['facing', 'hidden', 'id', 'intent', 'intentCarry', 'intentPhase', 'intentPose', 'pose', 'species', 'state', 'vx', 'vy', 'x', 'y']);
    assert.equal(typeof e.intentCarry, 'boolean');
    assert.equal(e.species, 'penguin');
    assert.equal(e.hidden, false, '隐藏实体整体不进快照，键按规范保留');
    assert.deepEqual(Object.keys(e.pose).sort(), ['hopY', 'pawSwing', 'scaleX', 'scaleY', 'tilt']);
    assert.ok(['dragged', 'parachute', 'falling', 'climbing', 'cannon', 'carry', 'cheer', 'transfer', 'intent', 'walking', 'building', 'throwing', 'idle'].indexOf(e.state) >= 0, 'state 在枚举内：' + e.state);
    assert.ok(Number.isFinite(e.x) && Number.isFinite(e.y) && Number.isFinite(e.vx) && Number.isFinite(e.vy));
  }
  assert.equal(typeof rs.weather.density, 'number');
  assert.equal(typeof rs.weather.wind, 'number');
  assert.equal(typeof rs.weather.blizzard, 'boolean');
  assert.equal(rs.weather.rinkPhase, 'waiting');
  assert.equal(typeof rs.weather.flakeCount, 'number');
  /* W4：weather 快照加情景与本地视觉意图（scene／sceneFx／aurora／holiday／melt／sceneWind／snowDetail／static），
   * 供 A04 渲染层消费；只是只读目标值，不含任何文本或外部状态 */
  const wKeys = Object.keys(rs.weather).sort();
  assert.deepEqual(wKeys, ['aiLevel', 'aurora', 'blizzard', 'density', 'fallSpeed', 'flakeCount', 'flakeSize', 'holiday', 'melt', 'rinkPhase', 'scene', 'sceneFx', 'sceneWind', 'snowDetail', 'static', 'wind']);
  assert.equal(typeof rs.weather.static, 'boolean');
  assert.ok(['legacy', 'first', 'light', 'heavy', 'storm', 'clear', 'aurora', 'holiday'].indexOf(rs.weather.scene) >= 0 || rs.weather.scene === 'natural', 'scene 在枚举内：' + rs.weather.scene);
});
