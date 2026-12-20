"use strict";
/* 雪球直接拖拽与甩出砸散（雪景 1.2.5，用户要求：雪球能拖着走，从天上扔下来落到雪面自动打散）。
 *
 * 全部走真实调用链：固定种子的 zuSnowCreateSimulation（与 theme-snowfx-r2 同一装载方式）里按在球上抓起、拖着走、
 * 甩出去，再按模拟时钟推进。观测点都是包里留给测试与诊断的状态（snapshot() 的 balls／clumps／piles、ledger()），
 * 不靠匹配源码字符串断言。输入层那一段（文档级按下、指针采样、松手判定）在 overlay-theme-snow-input.test.cjs。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function physics() {
  const source = ["10-snow-physics", "43-decor-layout"].map((name) => pack.fragmentSource(name)).join("\n");
  return new Function(source + "\nreturn { zuSnowCreateSimulation: zuSnowCreateSimulation };")();
}
const WIDTH = 400, HEIGHT = 300, BASE_Y = HEIGHT - 20, BALL_MASS = Math.PI * 9 * 0.7;   // 新球半径 3
/* 一整条地面（没有 role／kind：落地不按「地面必碎」那条走，碎不碎只看是不是用户甩出去的）。 */
function makeSim() {
  const { zuSnowCreateSimulation } = physics();
  const sim = zuSnowCreateSimulation({ width: WIDTH, height: HEIGHT, maxDepth: 24, rng: lcg(20261220),
    surfaces: [{ id: "floor", epoch: 0, x0: 0, x1: WIDTH, baseY: BASE_Y, legal: true }] });
  assert.equal(sim.configure({ density: 40, flakeSize: 1, wind: 0, busy: false }), true);
  assert.equal(sim.configureTrees({ enabled: false, placement: "edges", gifts: true }), true);
  return sim;
}
const step = (sim, steps, each) => { for (let i = 0; i < steps; i++) { sim.advance(1 / 60); if (each && each(i) === false) return; } };
const restY = BASE_Y - 1.5;   // 新球球心：topAt(x) − 3 + 1.5
function makeBall(sim, x) { const id = sim.createBall(0, x); assert.ok(id !== null, "createBall"); return id; }
function ballOf(sim, id) { return sim.snapshot().balls.find((ball) => ball.id === id); }
/* 甩到高空再落回：返回球到过的最高点与消失时的模拟时钟（没消失返回 null）。 */
function throwUpAndWatch(sim, id) {
  assert.equal(sim.grabBallAt(ballOf(sim, id).x, ballOf(sim, id).y), id, "按在球上抓起");
  assert.equal(sim.dragBall(id, 200, 150), true);
  assert.equal(sim.throwBall(id, 0, -900, true), true, "往上甩");
  let minY = Infinity, goneAt = null;
  step(sim, 300, () => {
    const ball = ballOf(sim, id);
    if (!ball) { goneAt = sim.activeTime(); return false; }
    minY = Math.min(minY, ball.y);
    return true;
  });
  return { minY, goneAt };
}

/* ------------------------------------------------------------------ 抓起与拖着走 */
test("B01 按在球上抓起：手里的球不吃重力、不滚不滑，别的球照旧；按空处、按坏了的坐标都抓不到", () => {
  const sim = makeSim(), a = makeBall(sim, 100), b = makeBall(sim, 300);
  assert.equal(sim.grabBallAt(250, 100), null, "没有球的地方");
  assert.equal(sim.grabBallAt(NaN, 0), null);
  assert.equal(sim.dragBall(b, 1, 1), false, "没抓在手里的球拖不动");
  assert.equal(sim.grabBallAt(311.01, restY), null, "超出 r+8 不算");
  assert.equal(sim.grabBallAt(309, restY), b, "命中半径 r+8");
  assert.equal(sim.grabBallAt(300, restY), null, "已经在手里的球抓不到第二个");
  assert.equal(sim.grabBallAt(102, restY), a);
  assert.equal(sim.dragBall(a, 150, 60), true);
  assert.equal(sim.dragBall(9999, 1, 1), false, "不存在的球");
  assert.equal(sim.dragBall(a, NaN, 1), false);
  step(sim, 90);
  let snap = sim.snapshot();
  assert.deepEqual([ballOf(sim, a).x, ballOf(sim, a).y, ballOf(sim, a).grounded], [150, 60, false], "一秒半后还停在指针松开的地方");
  assert.deepEqual([ballOf(sim, b).x, ballOf(sim, b).y], [300, restY], "另一个球原地不动（被抓着但没拖）");
  assert.ok(Math.abs(sim.ledger().error) < 1e-6);
  sim.dragBall(a, -40, -40);
  assert.deepEqual([ballOf(sim, a).x, ballOf(sim, a).y], [0, 0], "拖出左上角夹在视口内");
  sim.dragBall(a, 1e6, 1e6);
  assert.deepEqual([ballOf(sim, a).x, ballOf(sim, a).y], [WIDTH, HEIGHT], "拖出右下角夹在视口内");
});

test("B02 挪位轻放不散：没带速度松手的球落到雪面停住，可以接着滚、接着堆雪人", () => {
  const sim = makeSim(), id = makeBall(sim, 100), pileBefore = sim.ledger().pile;
  assert.equal(sim.grabBallAt(100, restY), id);
  sim.dragBall(id, 320, 250);
  assert.equal(sim.throwBall(id, 0, 0), true, "松手（没有速度）");
  step(sim, 60);
  const ball = ballOf(sim, id);
  assert.ok(ball, "球还在");
  assert.deepEqual([ball.x === 320, ball.grounded, Math.abs(ball.vx) < 1e-9, Math.abs(ball.vy) < 1e-9], [true, true, true, true], "落在挪到的位置上停住：" + JSON.stringify(ball));
  assert.equal(sim.snapshot().clumps.length, 0, "没有砸散粒子");
  assert.ok(Math.abs(sim.ledger().pile - pileBefore) < 1e-9 || sim.ledger().pile > pileBefore, "雪堆只可能因为落雪变多");
  assert.ok(Math.abs(sim.ledger().error) < 1e-6);
  /* 落定的球仍然抓得起、滚得动：挪位不是一次性的。 */
  assert.equal(sim.grabBallAt(320, ball.y), id);
});

/* ------------------------------------------------------------------ 甩出去：砸散 */
test("B03 往上甩出窗口顶不算丢：球从天上掉回雪面砸散消失，雪量回到落点的雪堆", () => {
  const sim = makeSim(), id = makeBall(sim, 200), pileBefore = sim.ledger().pile;
  const { minY, goneAt } = throwUpAndWatch(sim, id);
  assert.ok(minY < -3, "球飞出了窗口顶（球心 y 为负）：" + minY);
  assert.ok(goneAt !== null, "掉回雪面后砸散消失");
  const snap = sim.snapshot(), ledger = sim.ledger();
  assert.equal(snap.balls.length, 0);
  assert.ok(snap.clumps.length > 0 && snap.clumps.length <= 62, "砸散粒子在 1…62 之间：" + snap.clumps.length);
  assert.ok(ledger.pile - pileBefore >= BALL_MASS - 1e-9, "球的雪量回到落点的雪堆（落雪只会让雪堆更多）");
  assert.ok(Math.abs(ledger.error) < 1e-6, "雪量账本平：" + JSON.stringify(ledger));
});

test("B04 往左右甩出窗口才算丢：记进 escaped，账本照平", () => {
  const sim = makeSim(), id = makeBall(sim, 200), escapedBefore = sim.ledger().escaped;
  assert.equal(sim.grabBallAt(200, restY), id);
  sim.dragBall(id, WIDTH - 5, 100);
  assert.equal(sim.throwBall(id, 900, 0, true), true);
  step(sim, 120);
  assert.equal(sim.snapshot().balls.length, 0);
  assert.ok(sim.ledger().escaped - escapedBefore >= BALL_MASS - 1e-9, "飞出窗口的球记为 escaped");
  assert.ok(Math.abs(sim.ledger().error) < 1e-6);
});

test("B05 甩出去的球落到檐口也散：轻抛也散——不看落点是哪一类面，也不看落地速度", () => {
  /* 带 role 的世界：同一条面声明成 composer 檐口（历史上「檐口落地永不碎」，只有砸得够狠才碎）。 */
  function ledgeSim() {
    const { zuSnowCreateSimulation } = physics();
    const sim = zuSnowCreateSimulation({ width: WIDTH, height: HEIGHT, maxDepth: 24, rng: lcg(7),
      surfaces: [{ id: "dock", epoch: 0, x0: 0, x1: WIDTH, top: 100, baseY: BASE_Y, role: "composer", kind: "ledge", legal: true }] });
    assert.equal(sim.configure({ density: 40, flakeSize: 1, wind: 0, busy: false }), true);
    return sim;
  }
  /* 同一条弧线（离地 40px、横向 300、上抛 100）：落地速度约 280、下落约 37px，够不上旧的碎裂线。 */
  function arc(sim, thrown) {
    const id = makeBall(sim, 100), pileBefore = sim.ledger().pile;
    assert.equal(sim.grabBallAt(100, restY), id);
    sim.dragBall(id, 100, 240);
    assert.equal(sim.throwBall(id, 300, -100, thrown), true);
    let peak = 0;   /* 砸散粒子只活一秒左右：记落地那一刻的峰值，而不是走完之后的余量 */
    step(sim, 90, () => { peak = Math.max(peak, sim.snapshot().clumps.length); return true; });
    return { id, pileBefore, ball: ballOf(sim, id), clumps: peak, ledger: sim.ledger() };
  }
  const tossed = arc(ledgeSim(), true), placed = arc(ledgeSim(), false);
  assert.equal(tossed.ball, undefined, "甩出去的球落到檐口就散");
  assert.ok(tossed.clumps > 0 && tossed.clumps <= 62, "有砸散粒子：" + tossed.clumps);
  assert.ok(tossed.ledger.pile - tossed.pileBefore >= BALL_MASS - 1e-9, "散开的雪量回到檐口");
  assert.ok(Math.abs(tossed.ledger.error) < 1e-6);
  assert.ok(placed.ball && placed.ball.grounded, "同样的弧线、不是甩的：檐口上照旧落定不散：" + JSON.stringify(placed.ball));
  assert.equal(placed.clumps, 0);
});

test("B06 搭在别的球上、被别的球压着的球抓不起来（不会把摞好的球拆散）", () => {
  const sim = makeSim(), bottom = makeBall(sim, 100), top = makeBall(sim, 140);
  assert.equal(sim.grabBallAt(140, restY), top);
  sim.dragBall(top, 100, 200);
  assert.equal(sim.throwBall(top, 0, 0), true);
  step(sim, 60);   // 落到底球上 snap 成一摞
  const upper = ballOf(sim, top), lower = ballOf(sim, bottom);
  assert.ok(upper && lower, "两个球都在");
  assert.equal(upper.supportId, bottom, "上面的球搭在下面的球上：" + JSON.stringify(upper));
  assert.equal(sim.grabBallAt(upper.x, upper.y), null, "搭着的球抓不起");
  assert.equal(sim.grabBallAt(lower.x, lower.y + 2.99), null, "被压着的底球也抓不起");
  assert.equal(sim.snapshot().balls.length, 2);
});

/* ------------------------------------------------------------------ 粒子 */
test("B07 砸散的粒子分三段（雾团／雪块／粉末），一秒内散尽；大球也不超过雪块池上限", () => {
  for (const grown of [false, true]) {
    const sim = makeSim(), id = makeBall(sim, 200);
    /* 大球：反复铺雪再滚，直到滚到上限半径 28（单颗大雪片会被列容量削掉，滚不满）。 */
    for (let i = 0; grown && i < 80 && ballOf(sim, id).radius < 28 - 1e-9; i++) {
      sim.spawn({ x: 150 + (i % 26) * 4, y: 260, vx: 0, vy: 1800, mass: 120, layer: 1, region: 0 }); sim.advance(1 / 60);
      sim.sweepBall(id, 120, 280);
    }
    if (grown) assert.ok(Math.abs(ballOf(sim, id).radius - 28) < 1e-9, "滚成最大的球：" + ballOf(sim, id).radius);
    const radius = ballOf(sim, id).radius, pileBefore = sim.ledger().pile;
    const { goneAt } = throwUpAndWatch(sim, id);
    assert.ok(goneAt !== null);
    const clumps = sim.snapshot().clumps, gravities = clumps.map((cl) => cl.gravity === undefined ? 1 : cl.gravity);
    assert.ok(clumps.length >= 30 && clumps.length <= 62, (grown ? "大球" : "小球") + "砸散粒子数：" + clumps.length);
    assert.ok(gravities.some((g) => g === 1) && gravities.some((g) => g === 0.05) && gravities.some((g) => g === 0.25), "三段都在：" + JSON.stringify([...new Set(gravities)]));
    assert.ok(clumps.every((cl) => cl.life <= 1.0 && Number.isFinite(cl.x) && Number.isFinite(cl.y) && cl.r > 0), "寿命都不超过 1 秒");
    assert.ok(clumps.filter((cl) => (cl.gravity === undefined)).every((cl) => cl.r >= 1.8), "雪块不小于 1.8px");
    assert.ok(clumps.filter((cl) => cl.gravity === 0.05).every((cl) => cl.r >= radius * 0.3 - 1e-9), "雾团是最大的那批");
    /* 小球的雪量整份回到落点；大球（1723）落在一处会超过列容量，超出部分记进 capLoss——账本照样平。 */
    if (grown) assert.ok(sim.ledger().pile > pileBefore, "大球的雪量有一部分回到雪堆");
    else assert.ok(sim.ledger().pile - pileBefore >= BALL_MASS - 1e-9, "小球的雪量整份回到雪堆");
    assert.ok(Math.abs(sim.ledger().error) < 1e-6);
    step(sim, 65);
    assert.equal(sim.snapshot().clumps.length, 0, "约一秒后粒子全部散尽");
  }
});

test("B08 质量档位只关砸散的视觉粒子：档位 ≥1 不出生，雪堆与账本和档位 0 逐位相同", () => {
  function run(tier) {
    const sim = makeSim(), id = makeBall(sim, 200);
    if (tier) assert.equal(sim.setRenderTier(tier), true);   // 档位 0 是初始值，设了也不算变化
    const { goneAt } = throwUpAndWatch(sim, id);
    assert.ok(goneAt !== null);
    return sim;
  }
  const full = run(0), lean = run(1);
  assert.ok(full.snapshot().clumps.length > 0);
  assert.equal(lean.snapshot().clumps.length, 0, "降档后没有砸散粒子");
  assert.deepEqual(lean.snapshot().piles, full.snapshot().piles, "雪堆逐位相同（随机数的消耗与档位无关）");
  assert.deepEqual(lean.ledger(), full.ledger(), "账本逐位相同");
});

/* ------------------------------------------------------------------ 旧路径不受影响 */
test("B09 ❄手柄那条老路不变：抬着松手（没有 thrown）的球落到檐口照旧不碎", () => {
  const { zuSnowCreateSimulation } = physics();
  const sim = zuSnowCreateSimulation({ width: 200, height: 200, maxDepth: 24, surfaces: [
    { id: "floor", epoch: 0, x0: 20, x1: 180, baseY: 180, legal: true }] });
  const id = sim.createBall(0, 100);
  assert.equal(sim.moveBall(id, 120, 60), true);
  assert.equal(sim.throwBall(id, 0, 0), true);   // 手柄松手：抛物线参数里没有 thrown
  for (let i = 0; i < 90; i++) sim.advance(1 / 60);
  assert.ok(sim.snapshot().balls.length === 1 && sim.snapshot().balls[0].grounded, "老路松手的球落定不碎");
  assert.equal(sim.snapshot().clumps.length, 0);
  assert.ok(Math.abs(sim.ledger().error) < 1e-9);
});
