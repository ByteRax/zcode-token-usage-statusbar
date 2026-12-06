'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart } = require('./helpers/overlay-extract.cjs');

// smart-pet-physics.md（git 历史） §2/§3：物理纯函数的参数、属性与变异负例。
// 夹具：顶层零副作用分片直接跑进裸 vm 上下文（无 DOM/定时器依赖）。
const SRC = readOverlayPart('05-pet-physics-core.js');

function makeCtx() {
  const ctx = { Math, isFinite, JSON };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: '05-pet-physics-core.js' });
  return ctx;
}
const ctx = makeCtx();
const {
  ZU_PET_PHYS_PRESETS, zuPetPhysPreset, zuPetPhysStepSpring, zuPetPhysSoftClampSpeed,
  zuPetPhysTrailPush, zuPetPhysReleaseVelocity, zuPetPhysSlingCandidate, zuPetPhysSlingPower,
  zuPetPhysCollide, zuPetPhysSquashFor, zuPetPhysSquashScale, zuPetPhysClampRegion,
} = ctx;

test('presets: three bounded presets, restitution within 0.55-0.9, unknown name falls back to bouncy', () => {
  for (const name of ['steady', 'bouncy', 'playful']) {
    const p = ZU_PET_PHYS_PRESETS[name];
    assert.ok(p, `preset ${name} exists`);
    assert.ok(p.k > 0 && p.c > 0 && p.power > 0 && p.squash > 0);
    assert.ok(p.restitution >= 0.55 && p.restitution <= 0.9, 'restitution in the mandated band');
  }
  assert.equal(zuPetPhysPreset('bouncy'), ZU_PET_PHYS_PRESETS.bouncy);
  assert.equal(zuPetPhysPreset('nope'), ZU_PET_PHYS_PRESETS.bouncy);
  assert.equal(zuPetPhysPreset(undefined), ZU_PET_PHYS_PRESETS.bouncy);
});

test('spring: semi-implicit integration converges, jittered/30/60/120Hz timelines agree, long dt clamps, guards', () => {
  const p = ZU_PET_PHYS_PRESETS.bouncy;
  // 从同一初值出发，用 30/60/120Hz 与抖动时间轴积分 0.5s（拖拽目标固定）：位置收敛到同一邻域
  const follow = (frames) => {
    const b = { x: 0, y: 0, vx: 0, vy: 0 };
    let t = 0;
    for (const dt of frames) {
      zuPetPhysStepSpring(b, 120, 60, p, dt);
      t += dt;
      assert.ok(Number.isFinite(b.x) && Number.isFinite(b.vx), 'finite state');
      assert.ok(Math.abs(b.x) < 5000 && Math.abs(b.vx) < 20000, 'bounded under this preset');
    }
    assert.ok(t > 0.48 && t < 0.52, 'timeline total ~0.5s');
    return b;
  };
  const f120 = follow(Array(60).fill(1 / 120));
  const f60 = follow(Array(30).fill(1 / 60));
  const f30 = follow(Array(15).fill(1 / 30));
  // 抖动时间轴：以 60Hz 为基底交替 ±10ms 抖动，末帧配平到同一总时长
  const jit = Array(30).fill(1 / 60);
  for (let i = 0; i < jit.length - 1; i++) jit[i] += i % 2 === 0 ? 0.01 : -0.01;
  jit[jit.length - 1] += 0.5 - jit.reduce((s, v) => s + v, 0);
  const jitter = follow(jit);
  for (const b of [f60, f30, jitter]) {
    assert.ok(Math.abs(b.x - f120.x) < 8 && Math.abs(b.y - f120.y) < 8, `timeline agreement (${b.x.toFixed(2)})`);
  }
  assert.ok(Math.abs(f120.x - 120) < 10 && Math.abs(f120.y - 60) < 10, 'converged toward target');
  // 超长 dt 钳到 0.05：单步结果与 dt=0.05 一致且稳定
  const long1 = { x: 0, y: 0, vx: 0, vy: 0 };
  const long2 = { x: 0, y: 0, vx: 0, vy: 0 };
  zuPetPhysStepSpring(long1, 100, 100, p, 5);
  zuPetPhysStepSpring(long2, 100, 100, p, 0.05);
  assert.deepEqual(
    [long1.x, long1.y, long1.vx, long1.vy].map((v) => Math.round(v * 1000)),
    [long2.x, long2.y, long2.vx, long2.vy].map((v) => Math.round(v * 1000)),
    'dt > 0.05 clamps to 0.05',
  );
  // 非有限目标 / 负 dt / 零 dt：状态不动
  const g = { x: 3, y: 4, vx: 5, vy: 6 };
  zuPetPhysStepSpring(g, NaN, 4, p, 0.01);
  assert.deepEqual([g.x, g.y, g.vx, g.vy], [3, 4, 5, 6], 'NaN target leaves body untouched');
  zuPetPhysStepSpring(g, 9, 9, p, -1);
  assert.deepEqual([g.x, g.y, g.vx, g.vy], [3, 4, 5, 6], 'negative dt treated as 0');
});

test('trail: keeps 200ms window, drops non-finite and out-of-order samples, caps length', () => {
  const t = [];
  zuPetPhysTrailPush(t, { t: 1000, x: 0, y: 0 }, 1000);
  zuPetPhysTrailPush(t, { t: 1100, x: 10, y: 0 }, 1100);
  zuPetPhysTrailPush(t, { t: 1050, x: 5, y: 0 }, 1100);   // 倒序丢弃
  zuPetPhysTrailPush(t, { t: 1200, x: NaN, y: 0 }, 1200); // 非有限丢弃
  zuPetPhysTrailPush(t, { t: 1250, x: 20, y: 0 }, 1250);
  assert.deepEqual(t.map((s) => s.t), [1100, 1250], 't=1000 already outside the 200ms window at now=1250');
  zuPetPhysTrailPush(t, { t: 1400, x: 30, y: 0 }, 1400);
  assert.deepEqual(t.map((s) => s.t), [1250, 1400]);
  for (let i = 0; i < 40; i++) zuPetPhysTrailPush(t, { t: 1600 + i, x: i, y: 0 }, 1600 + i);
  assert.ok(t.length <= 24, 'length cap');
});

test('release velocity: window filters (stale/short span/reversed), dead zone, direction from endpoints, soft cap', () => {
  // 快挥：100ms 内 300px → base 3000px/s（软钳后接近 1600 上限），方向取端点位移
  const fast = [
    { t: 0, x: 0, y: 0 },
    { t: 50, x: 150, y: 0 },
    { t: 100, x: 300, y: 0 },
  ];
  const v = zuPetPhysReleaseVelocity(fast, 100);
  assert.ok(v.vx > 1000, `fast swipe exceeds the dead zone (vx=${v.vx.toFixed(0)})`);
  assert.equal(v.vy, 0);
  assert.ok(v.vx <= 1600, 'soft cap');
  // 慢移：跨度 200ms 只取最近 150ms、位移 30px → 低于死区
  const slow = [
    { t: 0, x: 0, y: 0 },
    { t: 200, x: 20, y: 0 },
    { t: 240, x: 30, y: 0 },
  ];
  const expectZero = (v, msg) => {
    assert.equal(v.vx, 0, msg);
    assert.equal(v.vy, 0, msg);
  };
  expectZero(zuPetPhysReleaseVelocity(slow, 240), 'slow move is a place, not a throw');
  // 停滞：最后样本距 now >150ms
  expectZero(zuPetPhysReleaseVelocity(fast, 260), 'stale trail means gentle place');
  // 短跨度 <20ms
  expectZero(zuPetPhysReleaseVelocity([{ t: 0, x: 0, y: 0 }, { t: 10, x: 500, y: 0 }], 10), 'span < 20ms is not estimable');
  // 纯抖动（端点重合）
  expectZero(zuPetPhysReleaseVelocity([{ t: 0, x: 5, y: 5 }, { t: 100, x: 5, y: 5 }], 100), 'pure jitter is a place');
  // 倒序/非有限样本被过滤（配合 TrailPush 后不会出现；直接传坏数组必须安全为零）
  expectZero(zuPetPhysReleaseVelocity([{ t: 100, x: 0, y: 0 }, { t: 0, x: 9, y: 9 }], 100), 'time reversal filtered');
  expectZero(zuPetPhysReleaseVelocity([{ t: 0, x: 0, y: 0 }, { t: 100, x: Infinity, y: 0 }], 100), 'non-finite filtered');
  expectZero(zuPetPhysReleaseVelocity([], 0), 'empty trail');
  // 反向：向左挥 vx<0
  const left = [{ t: 0, x: 300, y: 0 }, { t: 100, x: 0, y: 0 }];
  assert.ok(zuPetPhysReleaseVelocity(left, 100).vx < 0, 'leftward flick has negative vx');
  // 30/60/120Hz 一致性：同一条 1s 内 900px 的匀速轨迹按三档采样，估计速度彼此接近
  const sample = (hz) => {
    const n = hz;   // 1s → hz 个样本
    const arr = [];
    for (let i = 0; i <= n; i++) arr.push({ t: (i * 1000) / hz, x: i * (900 / hz), y: 0 });
    return zuPetPhysReleaseVelocity(arr, 1000).vx;
  };
  const v120 = sample(120), v60 = sample(60), v30 = sample(30);
  for (const [label, val] of [['60Hz', v60], ['30Hz', v30]]) {
    assert.ok(Math.abs(val - v120) < Math.max(120, v120 * 0.2), `${label} estimate close to 120Hz`);
  }
  const expected = zuPetPhysSoftClampSpeed(900, 1600);
  assert.ok(Math.abs(v120 - expected) < 30, `uniform 900px/s flick soft-clamps to ~${expected.toFixed(0)} (got ${v120.toFixed(0)})`);
});

test('sling candidate: 280ms window, 12px tolerance, guards', () => {
  assert.equal(zuPetPhysSlingCandidate({ t: 0, x: 0, y: 0 }, { t: 279, x: 3, y: 4 }), true);
  assert.equal(zuPetPhysSlingCandidate({ t: 0, x: 0, y: 0 }, { t: 280, x: 0, y: 0 }), false, '280ms boundary excluded');
  assert.equal(zuPetPhysSlingCandidate({ t: 0, x: 0, y: 0 }, { t: 100, x: 12, y: 0 }), true, '12px boundary included');
  assert.equal(zuPetPhysSlingCandidate({ t: 0, x: 0, y: 0 }, { t: 100, x: 13, y: 0 }), false);
  assert.equal(zuPetPhysSlingCandidate({ t: 100, x: 0, y: 0 }, { t: 50, x: 0, y: 0 }), false, 'time reversal rejected');
  assert.equal(zuPetPhysSlingCandidate(null, { t: 1, x: 0, y: 0 }), false);
  assert.equal(zuPetPhysSlingCandidate({ t: 0, x: NaN, y: 0 }, { t: 1, x: 0, y: 0 }), false);
});

test('sling power: zero distance safe, reference pull, reverse direction, diagonal, soft cap bounds', () => {
  const p = ZU_PET_PHYS_PRESETS.bouncy;
  const zero = zuPetPhysSlingPower({ x: 10, y: 10 }, { x: 10, y: 10 }, 72, p);
  assert.deepEqual({ power: zero.power, speed: zero.speed, vx: zero.vx, vy: zero.vy }, { power: 0, speed: 0, vx: 0, vy: 0 });
  // 一倍参考拉距（0.6×72=43.2px）
  const ref = zuPetPhysSlingPower({ x: 0, y: 0 }, { x: 43.2, y: 0 }, 72, p);
  assert.ok(ref.power > 0.7 && ref.power < 0.95, `reference pull soft power ≈0.8 (${ref.power.toFixed(3)})`);
  assert.ok(ref.vx < 0 && ref.vy === 0, 'launch is opposite to the pull');
  // 巨拉距：速度有界
  const max = zuPetPhysSlingPower({ x: 0, y: 0 }, { x: 2000, y: 0 }, 72, p);
  assert.ok(max.speed > 0 && max.speed <= 1600, `soft-capped speed (${max.speed.toFixed(0)})`);
  assert.ok(max.speed > ref.speed, 'harder pull launches harder');
  // 斜拉 45°：分量相等
  const diag = zuPetPhysSlingPower({ x: 0, y: 0 }, { x: 100, y: 100 }, 72, p);
  assert.ok(Math.abs(Math.abs(diag.vx) - Math.abs(diag.vy)) < 1e-6, 'diagonal pull splits evenly');
  assert.ok(diag.vx < 0 && diag.vy < 0, 'launch reversed on both axes');
  // 非有限入参安全
  const bad = zuPetPhysSlingPower({ x: NaN, y: 0 }, { x: 1, y: 0 }, 72, p);
  assert.equal(bad.speed, 0);
  assert.ok(zuPetPhysSlingPower({ x: 0, y: 0 }, { x: 43.2, y: 0 }, 0, p).speed > 0, 'actorW<=0 falls back to 72');
});

function body(id, x, y, w, h, vx, vy, movable = true) {
  return { id, x, y, w, h, vx, vy, movable };
}

test('collide: momentum conserved, restitution scales the exchange, equal masses near-swap', () => {
  const e = ZU_PET_PHYS_PRESETS.bouncy.restitution;
  // 等质量对撞：a→300px/s 撞静止 b
  const res = zuPetPhysCollide([body('a', 0, 0, 40, 40, 300, 0), body('b', 39, 0, 40, 40, 0, 0)],
    { restitution: e, iterations: 2 });
  const [ra, rb] = res.bodies;
  const pBefore = 300 * (40 * 40);
  const pAfter = ra.vx * (40 * 40) + rb.vx * (40 * 40);
  assert.ok(Math.abs(pAfter - pBefore) < 1e-6, 'momentum conserved');
  assert.ok(rb.vx > ra.vx, 'momentum transferred to the struck body');
  assert.ok(rb.vx > 0 && ra.vx < 300, 'approach speed reduced by restitution');
  // 分离速度关系：v1'-v2' = -e*(v1-v2)
  const rel = ra.vx - rb.vx;
  assert.ok(Math.abs(Math.abs(rel) - e * 300) < 1e-6, `relative speed scales by e (${rel.toFixed(2)})`);
  assert.equal(res.impacts.length, 1);
  assert.equal(res.impacts[0].speed, 300);
});

test('collide: no penetration after separation, strict touching excluded, static obstacle immovable', () => {
  const res = zuPetPhysCollide([body('a', 0, 0, 40, 40, 200, 0), body('b', 30, 0, 40, 40, 0, 0)],
    { restitution: 0.68, iterations: 4 });
  const [ra, rb] = res.bodies;
  assert.ok(ra.x + ra.w <= rb.x + 1e-6 || rb.x >= ra.x + ra.w - 1e-6 ? true : ra.x + ra.w <= rb.x + 1e-6, 'separated on x');
  assert.ok(Math.abs((ra.x + ra.w) - rb.x) < 1e-6, 'half-overlap each resolves exactly');
  // 贴边不算重叠
  const touch = zuPetPhysCollide([body('a', 0, 0, 40, 40, 0, 0), body('b', 40, 0, 40, 40, 0, 0)], {});
  assert.equal(touch.impacts.length, 0);
  assert.equal(touch.bodies[0].x, 0);
  // 静止障碍：不动、速度恒零，动态体撞上去被反弹
  const st = zuPetPhysCollide([body('a', 0, 0, 40, 40, 0, 0, false), body('b', 39, 0, 40, 40, -500, 0)],
    { restitution: 0.68, iterations: 2 });
  assert.equal(st.bodies[0].x, 0, 'static body not displaced');
  assert.equal(st.bodies[0].vx, 0, 'static body velocity always zero in the result');
  assert.ok(st.bodies[1].vx > 0, 'dynamic body bounces backwards off the obstacle');
  assert.ok(st.impacts.length >= 1, 'impact still reported');
});

test('collide: separating pairs get no impulse, zero-distance picks a deterministic axis, tower pairs exempt', () => {
  // vrel<=0：只分离不注能
  const sep = zuPetPhysCollide([body('a', 0, 0, 40, 40, 300, 0), body('b', 39, 0, 40, 40, 500, 0)],
    { restitution: 0.68, iterations: 2 });
  assert.equal(sep.impacts.length, 0, 'separating overlap does not gain energy');
  assert.equal(sep.bodies[1].vx, 500, 'velocity untouched while separating');
  // 完全重合（零距离）：确定轴 X、按 id 定符号
  const same = zuPetPhysCollide([body('a', 0, 0, 40, 40, 0, 0), body('b', 0, 0, 40, 40, 0, 0)], { iterations: 1 });
  assert.ok(same.bodies[0].x > same.bodies[1].x, 'id "a" is pushed to +x deterministically');
  // 叠塔豁免：exempt 命中的 pair 既不分离也不冲量
  const tower = zuPetPhysCollide([body('a', 0, 0, 40, 40, 300, 0), body('b', 30, 0, 40, 40, 0, 0)],
    { restitution: 0.68, iterations: 2, exempt: () => true });
  assert.equal(tower.impacts.length, 0);
  assert.equal(tower.bodies[0].x, 0, 'exempt pair untouched');
});

test('collide: pair cooldown gates impact reporting only, repeated resolution never gains energy', () => {
  const pairs = {};
  const mk = () => [body('a', 0, 0, 40, 40, 300, 0), body('b', 39, 0, 40, 40, 0, 0)];
  const r1 = zuPetPhysCollide(mk(), { restitution: 0.68, iterations: 2, pairs, now: 1000, cooldownMs: 260 });
  assert.equal(r1.impacts.length, 1);
  const r2 = zuPetPhysCollide(mk(), { restitution: 0.68, iterations: 2, pairs, now: 1100, cooldownMs: 260 });
  assert.equal(r2.impacts.length, 0, 'cooldown suppresses the report');
  const r3 = zuPetPhysCollide(mk(), { restitution: 0.68, iterations: 2, pairs, now: 1300, cooldownMs: 260 });
  assert.equal(r3.impacts.length, 1, 're-emitted after the cooldown');
  // 无持续增能：连续 60 轮碰撞-积分循环，总动能单调不增（e<1 耗散）
  let a = body('a', 0, 0, 40, 40, 400, 0);
  let b = body('b', 80, 0, 40, 40, -100, 0);
  let prevE = Infinity;
  for (let i = 0; i < 60; i++) {
    const res = zuPetPhysCollide([a, b], { restitution: 0.68, iterations: 2 });
    [a, b] = res.bodies;
    const e = 0.5 * 1600 * (a.vx * a.vx + b.vx * b.vx);
    assert.ok(e <= prevE + 1e-6, `kinetic energy never grows (round ${i})`);
    prevE = e;
    a.x += a.vx * 0.016; b.x += b.vx * 0.016;
    if (a.x > 400) a.x = 0;
    if (b.x < -400) b.x = 0;
  }
});

test('collide: NaN pairs skipped, >16 bodies returned as-is, inputs never mutated', () => {
  const res = zuPetPhysCollide([body('a', NaN, 0, 40, 40, 300, 0), body('b', 39, 0, 40, 40, 0, 0)], {});
  assert.equal(res.impacts.length, 0, 'NaN body skipped');
  const many = [];
  for (let i = 0; i < 17; i++) many.push(body('b' + i, i * 50, 0, 40, 40, 0, 0));
  const manyRes = zuPetPhysCollide(many, {});
  assert.equal(manyRes.bodies.length, 17);
  assert.equal(manyRes.impacts.length, 0);
  const a = body('a', 0, 0, 40, 40, 300, 0);
  const b = body('b', 39, 0, 40, 40, 0, 0);
  zuPetPhysCollide([a, b], { restitution: 0.68, iterations: 4 });
  assert.deepEqual([a.x, a.vx], [0, 300], 'input body untouched');
  assert.deepEqual([b.x, b.vx], [39, 0], 'input body untouched');
});

test('squash: amount scales with impact speed, 220ms duration, area near-preserved across the curve', () => {
  const p = ZU_PET_PHYS_PRESETS.bouncy;
  assert.equal(zuPetPhysSquashFor(300, p).amount, 0, 'soft landing does not squash');
  assert.ok(zuPetPhysSquashFor(0, p).amount === 0);
  const mid = zuPetPhysSquashFor(900, p);
  const hard = zuPetPhysSquashFor(1500, p);
  const over = zuPetPhysSquashFor(4000, p);
  assert.equal(mid.durationMs, 220);
  assert.equal(hard.durationMs, 220);
  assert.ok(mid.amount > 0 && mid.amount < hard.amount, 'harder impact squashes deeper');
  assert.ok(Math.abs(over.amount - hard.amount) < 1e-9, 'clamped at the hard speed');
  assert.ok(hard.amount <= p.squash + 1e-9, 'amount bounded by the preset');
  assert.ok(Math.abs(zuPetPhysSquashFor(NaN, p).amount) === 0, 'non-finite speed is safe');
  // 面积近似保持 + 过冲上限 + 端点复原
  for (const amount of [p.steady ? 0 : 0.1, 0.2, 0.35, 0.45, 0.55]) {
    let prevSy = 1;
    for (let i = 0; i <= 20; i++) {
      const s = zuPetPhysSquashScale(amount, i / 20);
      assert.ok(Math.abs(s.sx * s.sy - 1) <= 0.05, `area near-preserved (a=${amount} u=${i / 20})`);
      assert.ok(s.sy <= 1.08 + 1e-9, 'rebound overshoot bounded');
      assert.ok(s.sx >= 0.5 - 1e-9 && s.sx <= 2.3 + 1e-9);
      prevSy = s.sy;
    }
    const end = zuPetPhysSquashScale(amount, 1);
    assert.equal(end.sx, 1, 'curve ends flat (sx)');
    assert.equal(end.sy, 1, 'curve ends flat (sy)');
  }
});

test('clamp region: clamps inside, bounces by restitution, degenerate region is deterministic, finite-safe', () => {
  const b = zuPetPhysClampRegion(
    { x: -10, y: 200, w: 40, h: 40, vx: -300, vy: 100, bounce: 0.68 },
    { x0: 0, y0: 0, x1: 400, y1: 300 },
  );
  assert.equal(b.x, 0);
  assert.equal(b.y, 200);
  assert.deepEqual([...b.hit], ['left']);
  assert.ok(b.vx > 0, 'wall bounce reverses the normal velocity');
  assert.ok(Math.abs(b.vx - 300 * 0.68) < 1e-6);
  const tiny = zuPetPhysClampRegion({ x: 50, y: 50, w: 40, h: 40, vx: 0, vy: 0 }, { x0: 10, y0: 10, x1: 30, y1: 20 });
  assert.equal(tiny.x, 10, 'region smaller than the body clamps to the origin corner');
  assert.equal(tiny.y, 10);
  const safe = zuPetPhysClampRegion({ x: NaN, y: NaN, w: -4, h: 0, vx: NaN, vy: NaN }, null);
  assert.equal(safe.x, 0);
  assert.ok(Number.isFinite(safe.vx));
});
