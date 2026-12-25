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
  const source = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"].map((name) => pack.fragmentSource(name)).join("\n");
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

test("B06 摞着的球也抓得起（用户要求「叠加在一起的时候无法拖动」）：抓上面的只拿走那一个；抓下面的、上面的球落回雪面", () => {
  const sim = makeSim(), bottom = makeBall(sim, 100), top = makeBall(sim, 140);
  assert.equal(sim.grabBallAt(140, restY), top);
  sim.dragBall(top, 100, 200);
  assert.equal(sim.throwBall(top, 0, 0), true);
  step(sim, 60);   // 落到底球上 snap 成一摞
  const upper = ballOf(sim, top), lower = ballOf(sim, bottom);
  assert.ok(upper && lower, "两个球都在");
  assert.equal(upper.supportId, bottom, "上面的球搭在下面的球上：" + JSON.stringify(upper));
  /* 按在顶球上：只拿走顶球，底球原地不动 */
  assert.equal(sim.grabBallAt(upper.x, upper.y), top, "搭着的球抓得起");
  assert.equal(ballOf(sim, top).supportId, null, "拿起的那一刻就不再搭着");
  sim.dragBall(top, 250, 120);
  step(sim, 30);
  assert.deepEqual([ballOf(sim, top).x, ballOf(sim, top).y], [250, 120], "顶球跟着指针走");
  assert.deepEqual([ballOf(sim, bottom).x, ballOf(sim, bottom).grounded], [100, true], "底球留在原地");
  assert.equal(sim.throwBall(top, 0, 0), true);
  step(sim, 60);
  assert.deepEqual([Math.round(ballOf(sim, top).x), ballOf(sim, top).grounded], [250, true], "松手的顶球落在别处");
  /* 重新摞好，按在底球露出的一侧：拿走底球，顶球失去依托、落回雪面 */
  assert.equal(sim.grabBallAt(250, ballOf(sim, top).y), top);
  sim.dragBall(top, 100, 200); sim.throwBall(top, 0, 0); step(sim, 60);
  assert.equal(ballOf(sim, top).supportId, bottom, "又摞好了");
  const low = ballOf(sim, bottom);
  assert.equal(sim.grabBallAt(low.x, low.y + 10), bottom, "按在底球露出的一圈上（离顶球心超过 r+8）：抓到的是底球");
  sim.dragBall(bottom, 300, 100);
  step(sim, 90);
  const fallen = ballOf(sim, top), carried = ballOf(sim, bottom);
  assert.ok(fallen.supportId === null && fallen.grounded && fallen.x === 100, "顶球落回原来的位置：" + JSON.stringify(fallen));
  assert.deepEqual([carried.x, carried.y, carried.grounded], [300, 100, false], "底球在手里");
  assert.ok(Math.abs(sim.ledger().error) < 1e-6);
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

/* ------------------------------------------------------------------ 摞起来的球（用户要求：不限 2 个、能摞多高摞多高；其他雪球扔过来可以打倒） */
/* 大一点的球（半径 10–13px，接近真机）：先往它那一列撒一坨雪，再滚一遍吃进去。 */
function bigBall(sim, x) {
  const id = makeBall(sim, x);
  sim.spawn({ x, y: 60, vx: 0, vy: 1800, mass: Math.PI * 12 * 12 * 0.7 * 1.4, layer: 0, region: 0 });
  step(sim, 12);
  assert.ok(sim.sweepBall(id, x - 60, x + 60) > 0, "滚雪长个");
  step(sim, 4);
  return id;
}
/* 挪位：抓起来、放到 (x, y)、不带速度松手。 */
function place(sim, id, x, y) {
  const b = ballOf(sim, id);
  assert.equal(sim.grabBallAt(b.x, b.y), id, "抓起");
  assert.equal(sim.dragBall(id, x, y), true);
  assert.equal(sim.throwBall(id, 0, 0), true, "松手");
}
/* 在 x 处摞 n 个：每个新球放到当前顶球正上方一点再松手，落上去接成一摞；返回从下到上的 id。 */
function buildTower(sim, x, n, big) {
  const ids = [];
  for (let k = 0; k < n; k++) {
    const id = big ? bigBall(sim, x + 150 + 20 * k) : makeBall(sim, 300);
    const top = k === 0 ? null : ballOf(sim, ids[k - 1]);
    place(sim, id, x, top ? top.y - top.radius - (top.radius + 8) : restY - 40);
    step(sim, 50);
    ids.push(id);
  }
  return ids;
}
const chainOf = (sim, ids) => ids.map((id) => ballOf(sim, id));

test("B10 想摞多高摞多高：一个接一个放上去，第 N 个搭在第 N−1 个上；一摞 16 个也都算有依托、稳稳待着", () => {
  const sim = makeSim(), ids = buildTower(sim, 100, 16, false);
  let balls = chainOf(sim, ids);
  assert.ok(balls.every(Boolean), "16 个球都在");
  assert.ok(balls[0].grounded && balls.slice(1).every((b, k) => b.supportId === ids[k] && !b.grounded),
    "一条链从下到上：" + JSON.stringify(balls.map((b) => b.supportId)));
  assert.ok(balls.every((b, k) => k === 0 || b.y < balls[k - 1].y - 1), "一个比一个高");
  step(sim, 120);
  balls = chainOf(sim, ids);
  assert.ok(balls.slice(1).every((b, k) => b.supportId === ids[k]), "两秒后还摞着：" + JSON.stringify(balls.map((b) => b.supportId)));
  assert.ok(Math.abs(sim.ledger().error) < 1e-6);
});

test("B11 放上去的不算撞：挪位松手的球从多高落下来都是叠到顶球上；带了速度的球慢落也算叠、快砸就算撞", () => {
  /* a) 挪位放下去（不带速度松手）：从 120px 上方落到两摞的顶球上——撞击速度约 460，照样接成第三个 */
  const a = makeSim(), [pa, q] = buildTower(a, 100, 2, false), c = makeBall(a, 300);
  place(a, c, 100, ballOf(a, q).y - 120);
  step(a, 60);
  assert.equal(ballOf(a, c).supportId, q, "从 120px 上方放下去：接成第三个");
  assert.deepEqual(chainOf(a, [pa, q, c]).map((b) => b.supportId), [null, pa, q]);
  assert.ok(Math.abs(a.ledger().error) < 1e-6);
  /* a2) 输入层真实走的松手链路：releaseBall 放手（不带速度、不经过 throwBall），同样从高处落下去也是叠上去 */
  const a2 = makeSim(), [pa2, q2b] = buildTower(a2, 100, 2, false), c2 = makeBall(a2, 300), bc2 = ballOf(a2, c2);
  assert.equal(a2.grabBallAt(bc2.x, bc2.y), c2); a2.dragBall(c2, 100, ballOf(a2, q2b).y - 120);
  assert.equal(a2.releaseBall(c2, false), undefined);
  step(a2, 60);
  assert.deepEqual(chainOf(a2, [pa2, q2b, c2]).map((x) => x.supportId), [null, pa2, q2b], "releaseBall 放手的球落到顶球上：接成第三个");
  /* a3) 撞上单独在地的球不算「打倒」（没有摞可打）：照旧叠上去 */
  const a3 = makeSim(), lone = makeBall(a3, 100), f = makeBall(a3, 300), bl = ballOf(a3, lone);
  assert.equal(a3.grabBallAt(300, restY), f); a3.dragBall(f, 100, bl.y - 60);
  assert.equal(a3.throwBall(f, 0, 40), true);   // 约 315px/s 砸在单独的球上
  step(a3, 60);
  assert.deepEqual(chainOf(a3, [lone, f]).map((x) => [x.supportId, x.grounded]), [[null, true], [lone, false]], "单独的球没被打飞，来的球叠在它上面");
  /* b) 带了速度松手的球（哪怕只有一点点）：离顶球 20px 松手，撞击速度约 160，不到 200 的门槛 → 叠上去 */
  const b = makeSim(), [p2, q2] = buildTower(b, 100, 2, false), d = makeBall(b, 300), u2 = ballOf(b, q2);
  const bd = ballOf(b, d);
  assert.equal(b.grabBallAt(bd.x, bd.y), d); b.dragBall(d, 100, u2.y - 20);
  assert.equal(b.throwBall(d, 0, 40), true);
  step(b, 60);
  assert.deepEqual(chainOf(b, [p2, q2, d]).map((x) => x.supportId), [null, p2, q2], "慢落（约 160px/s）：叠上去");
  /* c) 同样的球从 60px 上方砸下去：撞击速度约 315，过了 200 的门槛 → 顶球被崩开 */
  const k = makeSim(), [p3, q3] = buildTower(k, 100, 2, false), e = makeBall(k, 300), u3 = ballOf(k, q3);
  const be = ballOf(k, e);
  assert.equal(k.grabBallAt(be.x, be.y), e); k.dragBall(e, 100, u3.y - 60);
  assert.equal(k.throwBall(e, 0, 40), true);
  step(k, 90);
  const top3 = ballOf(k, q3), hit3 = ballOf(k, e);
  assert.ok(top3 && top3.supportId === null && top3.grounded && Math.abs(top3.x - 100) > 5, "顶球被崩到一边落定：" + JSON.stringify(top3));
  assert.ok(hit3 && hit3.grounded, "砸下来的球自己也落定了（不是甩出去的，不散）：" + JSON.stringify(hit3));
  assert.equal(ballOf(k, p3).supportId, null, "底球没被带走");
  assert.ok(Math.abs(k.ledger().error) < 1e-6);
});

test("B12 飞过来的球打倒：侧面撞上一摞的底球，被撞的球和它上面的球一起朝撞击的方向被打飞，越往上甩得越开、挑得越高；撞的球交出大半动量后落定", () => {
  const sim = makeSim(), ids = buildTower(sim, 100, 3, true), c = bigBall(sim, 300);
  const mid = ballOf(sim, ids[1]), b = ballOf(sim, c);
  assert.equal(sim.grabBallAt(b.x, b.y), c);
  sim.dragBall(c, 190, mid.y);
  assert.equal(sim.throwBall(c, -420, 0), true, "从右边横向飞过来（不是甩出去的球：弹弓、被打飞的都是这一类）");
  /* 走到被打飞的那一刻：三个球都离开依托、都在空中 */
  let hit = null, peakClumps = 0;
  step(sim, 60, () => {
    peakClumps = Math.max(peakClumps, sim.snapshot().clumps.length);
    const now = chainOf(sim, ids);
    if (!hit && now.every((ball) => ball && ball.supportId === null && !ball.grounded)) hit = now;
    return !hit;
  });
  assert.ok(hit, "三个球都被打飞了：" + JSON.stringify(chainOf(sim, ids)));
  assert.ok(hit.every((ball) => ball.vx < 0), "都朝撞击来的反方向飞（球从右边撞来）：" + JSON.stringify(hit.map((x) => Math.round(x.vx))));
  const speed = hit.map((ball) => Math.hypot(ball.vx, ball.vy));
  assert.ok(speed[0] > 100 && speed[1] > speed[0] && speed[2] > speed[1], "越往上甩得越开：" + JSON.stringify(speed.map(Math.round)));
  const moverHit = ballOf(sim, c);
  assert.ok(moverHit && Math.hypot(moverHit.vx, moverHit.vy) < 300, "撞的球把大半动量交了出去（撞前约 440px/s）：" + JSON.stringify([Math.round(moverHit.vx), Math.round(moverHit.vy)]));
  assert.ok(hit.every((ball) => ball.vy < 0) && hit[1].vy < hit[0].vy && hit[2].vy < hit[1].vy, "都先向上蹦开，越往上挑得越高：" + JSON.stringify(hit.map((x) => Math.round(x.vy))));
  step(sim, 180, () => { peakClumps = Math.max(peakClumps, sim.snapshot().clumps.length); return true; });
  const hitter = ballOf(sim, c);
  assert.ok(hitter && hitter.grounded, "撞的球交出大半动量后落到雪面落定（它不是甩出去的，不散）：" + JSON.stringify(hitter));
  assert.ok(peakClumps > 0 && peakClumps <= 64, "撞的那一下出碎雪（6 粒；雪块池上限 64）：" + peakClumps);
  assert.ok(chainOf(sim, ids).every((ball) => !ball || ball.supportId === null), "那一摞没有再立起来");
  const ledger = sim.ledger();
  assert.ok(Math.abs(ledger.error) < 1e-6, "雪量账本平：" + JSON.stringify(ledger));
});

test("B13 从上方砸中顶球：只有顶球被崩开，底下两个还摞着；砸的球沿连线弹开落到旁边；顶球往撞的球来的方向崩", () => {
  /* 砸到为止走一步看一步：第一次看到顶球离开依托的那一步，读到的就是打飞那一刻的速度。 */
  function smash(driftX, down = 300) {
    const sim = makeSim(), ids = buildTower(sim, 100, 3, true), top = ballOf(sim, ids[2]), c = bigBall(sim, 300);
    const b = ballOf(sim, c);
    assert.equal(sim.grabBallAt(b.x, b.y), c);
    sim.dragBall(c, 100, top.y - 170);
    assert.equal(sim.throwBall(c, driftX, down), true, "不是甩出去的球：撞了之后还在，看得出它怎么弹开");
    let peakClumps = 0, hit = null;
    step(sim, 170, () => {
      peakClumps = Math.max(peakClumps, sim.snapshot().clumps.length);
      const hi = ballOf(sim, ids[2]);
      if (!hit && hi && hi.supportId === null) hit = { top: hi, mover: ballOf(sim, c) };
      return true;
    });
    return { sim, ids, c, hit, peakClumps, after: chainOf(sim, ids), launch: hit ? Math.hypot(hit.top.vx, hit.top.vy) : 0 };
  }
  const straight = smash(0);
  assert.ok(straight.hit, "正上方砸下来：顶球被撞离了依托");
  assert.ok(straight.hit.top.vx > 0 && straight.hit.top.vy < 0, "顶球（托在下面、钻不下去）向右向上崩开：" + JSON.stringify([Math.round(straight.hit.top.vx), Math.round(straight.hit.top.vy)]));
  assert.ok(straight.hit.mover && straight.hit.mover.vy < 0 && straight.hit.mover.vx < -100, "撞的球向上弹回、往另一侧（左）偏开：" + JSON.stringify([Math.round(straight.hit.mover.vx), Math.round(straight.hit.mover.vy)]));
  const lo = straight.after[0], mid = straight.after[1], hi = straight.after[2];
  assert.ok(lo.grounded && mid.supportId === straight.ids[0], "底下两个还摞着：" + JSON.stringify([lo, mid]));
  assert.ok(hi && hi.supportId === null && hi.grounded && hi.x > lo.x + 20, "顶球被崩到右边落定：" + JSON.stringify(hi));
  const smasher = ballOf(straight.sim, straight.c);
  assert.ok(smasher && smasher.grounded && Math.abs(smasher.x - lo.x) > 20, "砸下来的球弹开后落在旁边（没叠回那一摞上）：" + JSON.stringify(smasher));
  assert.ok(straight.peakClumps > 0 && straight.peakClumps <= 64, "撞的那一下出碎雪：" + straight.peakClumps);
  assert.ok(Math.abs(straight.sim.ledger().error) < 1e-6);
  const drifting = smash(-40);
  assert.ok(drifting.hit && drifting.hit.top.vx < 0 && drifting.hit.top.vy < 0, "撞的球带一点向左的横速：顶球朝左崩开：" + JSON.stringify(drifting.hit && [Math.round(drifting.hit.top.vx), Math.round(drifting.hit.top.vy)]));
  const harder = smash(0, 600);
  assert.ok(harder.hit && harder.launch > straight.launch + 40, "砸得越重、顶球崩得越远：" + JSON.stringify([Math.round(straight.launch), Math.round(harder.launch)]));
});

test("B14 一个球只托一个；不能把一摞垫到它自己的顶球上（成环）", () => {
  const sim = makeSim(), [p, q] = buildTower(sim, 100, 2, false), r = makeBall(sim, 103);
  assert.equal(sim.stackBall(p, q), false, "把底球摞到它自己的顶球上：拒绝");
  assert.deepEqual([ballOf(sim, p).supportId, ballOf(sim, q).supportId], [null, p], "一摞原样没动");
  assert.equal(sim.stackBall(r, p), false, "底球上面已经有球了：不接第二个");
  assert.equal(sim.stackBall(r, r), false);
  assert.equal(sim.stackBall(r, q), true, "同样的位置接在顶球上：可以");
  assert.deepEqual(chainOf(sim, [p, q, r]).map((b) => b.supportId), [null, p, q], "三 个 一 条 链");
  assert.equal(sim.stackBall(99999, q), false, "不存在的球");
  step(sim, 60);
  assert.deepEqual(chainOf(sim, [p, q, r]).map((b) => b.supportId), [null, p, q], "一秒后还是这条链");
});

test("B15 落在一摞顶球脚边的球会被吸到顶上去（顶球够大才够得着）；落在高摞脚下的不会被一下吸到高处", () => {
  /* 小球托着大球：小球落到大球脚边（离大球心不到一个吸程、又碰不到它）→ 落地后被吸到大球顶上 */
  const sim = makeSim(), bottom = makeBall(sim, 100), top = bigBall(sim, 300), bt = ballOf(sim, bottom);
  place(sim, top, 100, bt.y - bt.radius - 12 - 8);
  step(sim, 60);
  assert.equal(ballOf(sim, top).supportId, bottom, "大球摞在小球上");
  const third = makeBall(sim, 200), small = ballOf(sim, third);
  assert.equal(sim.grabBallAt(small.x, small.y), third);
  sim.dragBall(third, 108, restY - 4);
  assert.equal(sim.throwBall(third, 0, 40), true, "贴着地面松手，落在大球脚边");
  step(sim, 60);
  const t3 = ballOf(sim, third);
  assert.deepEqual([t3.supportId, t3.x, t3.grounded], [top, 100, false], "被吸到大球顶上：" + JSON.stringify(t3));
  assert.deepEqual(chainOf(sim, [bottom, top, third]).map((b) => b.supportId), [null, bottom, top], "三个一条链");
  /* 大球上再摞一个大球（顶球离地有两个球高）：同样落在脚下的球吸不上去，原地留着 */
  const tall = makeSim(), b0 = makeBall(tall, 100), b1 = bigBall(tall, 300), s0 = ballOf(tall, b0);
  place(tall, b1, 100, s0.y - s0.radius - 12 - 8); step(tall, 50);
  const g1 = ballOf(tall, b1), b2 = bigBall(tall, 340);
  place(tall, b2, 100, g1.y - g1.radius - 26); step(tall, 50);
  assert.deepEqual(chainOf(tall, [b0, b1, b2]).map((b) => b.supportId), [null, b0, b1], "小球—大球—大球");
  const fourth = makeBall(tall, 200), f0 = ballOf(tall, fourth);
  assert.equal(tall.grabBallAt(f0.x, f0.y), fourth);
  tall.dragBall(fourth, 108, restY - 4);
  assert.equal(tall.throwBall(fourth, 0, 40), true);
  step(tall, 60);
  const f1 = ballOf(tall, fourth);
  assert.ok(f1 && f1.supportId === null && f1.grounded && f1.x > 104, "落在高摞脚下：原地留着，没被吸到顶上：" + JSON.stringify(f1));
  assert.deepEqual(chainOf(tall, [b0, b1, b2]).map((b) => b.supportId), [null, b0, b1], "那一摞没动");
  assert.ok(Math.abs(sim.ledger().error) < 1e-6 && Math.abs(tall.ledger().error) < 1e-6);
});

test("B16 横着撞在摞的上半截：动量沿连线分给两个球——上面的球顺着撞击方向飞出去（下面的不动），撞的球减速继续走；谁先创建都一样", () => {
  /* 撞的球比被撞的球先创建时，碰撞对里 a、b 的下标次序反过来——速度必须按角色分，不能按数组下标分。 */
  for (const moverFirst of [false, true]) {
    const sim = makeSim();
    const c0 = moverFirst ? bigBall(sim, 300) : null;
    const [p, q] = buildTower(sim, 100, 2, true);
    const c = moverFirst ? c0 : bigBall(sim, 300);
    const up = ballOf(sim, q), b = ballOf(sim, c);
    assert.equal(sim.grabBallAt(b.x, b.y), c);
    sim.dragBall(c, 200, up.y + 17);
    assert.equal(sim.throwBall(c, -420, -165), true, "从右边平着飞过去，撞在顶球的侧面");
    let hit = null;
    step(sim, 60, () => {
      const u = ballOf(sim, q);
      if (!hit && u && u.supportId === null) hit = { up: u, mover: ballOf(sim, c), lo: ballOf(sim, p) };
      return !hit;
    });
    assert.ok(hit, "顶球被撞离了依托（撞的球" + (moverFirst ? "先" : "后") + "创建）：" + JSON.stringify(chainOf(sim, [p, q, c])));
    assert.ok(hit.lo.grounded && hit.lo.x === 100, "下面的球没动：" + JSON.stringify(hit.lo));
    assert.ok(hit.up.vx < -150 && hit.up.vy < 0, "顶球顺着撞击方向（左）飞出去、先向上蹦开：" + JSON.stringify([Math.round(hit.up.vx), Math.round(hit.up.vy)]));
    /* 撞前横速 420：按质量分完，撞的球只剩两到四成（实测 −114…−176），横着撞不带走纵向速度。 */
    assert.ok(hit.mover && hit.mover.vx < -60 && hit.mover.vx > -215 && Math.abs(hit.mover.vy) < 120,
      "撞的球交出一大半动量、照原方向慢下来继续走：" + JSON.stringify([Math.round(hit.mover.vx), Math.round(hit.mover.vy)]));
    assert.ok(Math.abs(sim.ledger().error) < 1e-6, "雪量账本平");
  }
});

test("B17 甩出去的球撞上就砸散：雪量回到落点的雪堆、出砸散粒子，那一摞照样被打倒（它不会追着刚打飞的球再撞一次）", () => {
  const sim = makeSim(), ids = buildTower(sim, 100, 2, true), c = bigBall(sim, 300), top = ballOf(sim, ids[1]), b = ballOf(sim, c);
  const pileBefore = sim.ledger().pile, moverMass = b.mass;
  assert.equal(sim.grabBallAt(b.x, b.y), c);
  sim.dragBall(c, 100, top.y - 170);
  assert.equal(sim.throwBall(c, 0, 300, true), true, "甩出去的球");
  let hit = null, peakClumps = 0;
  step(sim, 120, () => {
    peakClumps = Math.max(peakClumps, sim.snapshot().clumps.length);
    const hi = ballOf(sim, ids[1]);
    if (!hit && hi && hi.supportId === null) hit = { top: hi, moverGone: ballOf(sim, c) === undefined };
    return true;
  });
  assert.ok(hit, "顶球被撞离了依托");
  assert.equal(hit.moverGone, true, "撞上的那一步甩出去的球就砸散了");
  const lo = ballOf(sim, ids[0]), hi = ballOf(sim, ids[1]), ledger = sim.ledger();
  assert.ok(lo.grounded && hi.supportId === null && Math.abs(hi.x - lo.x) > 20, "顶球被崩到一边：" + JSON.stringify([row0(lo), row0(hi)]));
  assert.equal(ballOf(sim, c), undefined);
  assert.ok(ledger.pile - pileBefore >= moverMass - 1e-6, "撞的球的雪量回到撞点的雪堆");
  assert.ok(peakClumps > 6 && peakClumps <= 64, "有砸散粒子（不止撞那一下的 6 粒碎雪）：" + peakClumps);
  assert.ok(Math.abs(ledger.error) < 1e-6, "雪量账本平：" + JSON.stringify(ledger));
});
function row0(b) { return [b.id, Math.round(b.x), b.on]; }

test("B18 一摞紧挨着抬高的台阶（雪墙）时被打倒：被撞的球撞墙弹回，也算被打飞了，不会原地钉住", () => {
  /* 檐口左边有一段抬高的台阶（状态胶囊那一类），台阶的立面是雪墙；一摞就贴着立面站着。 */
  const { zuSnowCreateSimulation } = physics();
  const sim = zuSnowCreateSimulation({ width: WIDTH, height: HEIGHT, maxDepth: 24, rng: lcg(11), surfaces: [
    { id: "dock", epoch: 0, x0: 0, x1: WIDTH, top: 100, baseY: BASE_Y, role: "composer", kind: "ledge", legal: true, raised: { left: 0, right: 88, y: BASE_Y - 40 } }] });
  assert.equal(sim.configure({ density: 40, flakeSize: 1, wind: 0, busy: false }), true);
  const bottom = bigBall(sim, 250), top = bigBall(sim, 320);
  place(sim, bottom, 100, BASE_Y - 40); step(sim, 50);
  const lo = ballOf(sim, bottom);
  assert.ok(Math.abs((lo.x - lo.radius) - 88) < 2, "前提：底球左缘贴着台阶立面：" + JSON.stringify([lo.x, lo.radius]));
  place(sim, top, 100, lo.y - lo.radius - 32); step(sim, 50);
  assert.equal(ballOf(sim, top).supportId, bottom, "前提：两摞");
  const c = bigBall(sim, 380), b = ballOf(sim, c), hi = ballOf(sim, top);
  assert.equal(sim.grabBallAt(b.x, b.y), c);
  sim.dragBall(c, 190, hi.y - 20);
  assert.equal(sim.throwBall(c, -315, 0, true), true, "平着甩过去");
  let launch = null;
  step(sim, 120, () => {
    const t = ballOf(sim, top);
    if (!launch && t && t.supportId === null) launch = t;
    return true;
  });
  const after = ballOf(sim, top);
  assert.ok(launch && launch.vx < -100 && launch.vy < 0, "顶球先顺着撞击方向（左）飞出去：" + JSON.stringify([Math.round(launch.vx), Math.round(launch.vy)]));
  assert.ok(after && after.supportId === null && after.grounded && Math.abs(after.x - 100) > 8, "撞墙弹回后落在别处，没再摞回去：" + JSON.stringify([Math.round(after.x), after.on]));
  assert.equal(ballOf(sim, c), undefined, "甩出去的球撞上就砸散");
  assert.ok(Math.abs(sim.ledger().error) < 1e-6);
});

test("B19 松手时球底已经埋进雪堆的大球（拖着放得低）：落到雪面上停住，不会穿过檐口掉下去", () => {
  /* 以前：落地扫掠只认从上方接近雪面的球，埋着的球一路穿过去——掉到地上砸散，或者直接出窗。 */
  const sim = makeSim(), id = bigBall(sim, 100), b = ballOf(sim, id);
  const sunk = 9;   // 球底埋进雪里 9px（指针放得比雪面低一点，对半径 12 左右的球很常见）
  assert.equal(sim.grabBallAt(b.x, b.y), id);
  sim.dragBall(id, 260, restY - b.radius + 1.5 + sunk);
  assert.equal(sim.throwBall(id, 0, 0), true, "松手");
  let minDistToSurface = Infinity;
  step(sim, 90, () => { const x = ballOf(sim, id); if (x) minDistToSurface = Math.min(minDistToSurface, Math.abs(x.y + x.radius - restY - 1.5)); return true; });
  const after = ballOf(sim, id);
  assert.ok(after && after.grounded && after.x === 260, "球留在檐口的雪面上：" + JSON.stringify(after));
  const snowTop = after.y + after.radius - 1.5;   // 落定的球陷进雪里 1.5px：球底 − 1.5 就是这一刻的雪面上沿（测试期间还在落雪，不能写死）
  /* 没雪时雪面上沿就是 BASE_Y＝restY＋1.5；测试期间还在落雪，只卡一个上限。 */
  assert.ok(snowTop <= restY + 1.5 + 1e-9 && snowTop >= restY + 1.5 - 25, "球底落在雪面上（陷 1.5px），没有掉到雪堆底下：" + snowTop.toFixed(2));
  assert.equal(sim.snapshot().clumps.length, 0, "没有砸散");
  assert.ok(Math.abs(sim.ledger().error) < 1e-6);
  /* 正在往上飞的球不抬：埋着往上飞的要能自己飞出去 */
  const up = makeSim(), u = bigBall(up, 100), bu = ballOf(up, u);
  assert.equal(up.grabBallAt(bu.x, bu.y), u);
  up.dragBall(u, 260, restY - bu.radius + 1.5 + sunk);
  assert.equal(up.throwBall(u, 60, -300), true, "从雪里往上扔");
  const y0 = ballOf(up, u).y;
  step(up, 1);
  const y1 = ballOf(up, u).y;
  assert.ok(Math.abs(y1 - (y0 + (-300 + 900 / 60) / 60)) < 1e-6, "往上飞的球不抬：第一步从松手的位置连续往上走，没有先跳到雪面上：" + JSON.stringify([y0, y1]));
  let maxY = -Infinity;
  step(up, 30, () => { const x = ballOf(up, u); if (x) maxY = Math.max(maxY, restY - x.y); return true; });
  assert.ok(maxY > 40, "球从雪里飞了出去（升到雪面上方 40px 以上）：" + Math.round(maxY));
});

test("B20 薄檐口下方落着的球不算「埋在雪里」：从檐口和地面之间松手的球落到地面，不会被抬到檐口上去", () => {
  const { zuSnowCreateSimulation } = physics();
  const sim = zuSnowCreateSimulation({ width: WIDTH, height: HEIGHT, maxDepth: 24, rng: lcg(5), surfaces: [
    { id: "dock", epoch: 0, x0: 0, x1: WIDTH, top: 100, baseY: 200, role: "composer", kind: "ledge", legal: true },
    { id: "lower", epoch: 0, x0: 0, x1: WIDTH, baseY: BASE_Y, legal: true }] });
  assert.equal(sim.configure({ density: 40, flakeSize: 1, wind: 0, busy: false }), true);
  const id = sim.createBall(1, 100), b = sim.snapshot().balls.find((x) => x.id === id);
  assert.equal(b.region, 1, "球在地面上");
  assert.equal(sim.grabBallAt(b.x, b.y), id);
  sim.dragBall(id, 200, 240);            // 檐口底线（200）下方 40px：在地面上方、檐口下方
  assert.equal(sim.throwBall(id, 0, 0), true, "松手");
  step(sim, 90);
  const after = ballOf(sim, id);
  assert.ok(after && after.grounded && after.region === 1, "落回地面：" + JSON.stringify(after));
  assert.ok(after.y > 200, "没有被抬到檐口上（球心在檐口底线 200 之下）：" + after.y);
  assert.equal(sim.snapshot().clumps.length, 0);
});

/* SnowFX 5.2（用户真机反馈：球停在输入框下沿、球身压在工具栏按钮上时拖不动）。
 * 指针落在宿主控件上时输入层按 strict 口径抓球（tests/overlay-theme-snow-input.test.cjs），这里钉模拟侧的两条边界。 */
test("B21 strict 口径：只认绘制半径的球身——r+8 的光环在普通按下里抓得到，在 strict 里不算", () => {
  const sim = makeSim(), id = makeBall(sim, 100), b = ballOf(sim, id);   // 新球半径 3
  assert.equal(sim.grabBallAt(b.x + b.radius + 4, b.y), id, "普通按下：光环内也抓");
  assert.equal(sim.throwBall(id, 0, 0), true, "松手");
  step(sim, 60);
  const settled = ballOf(sim, id);
  assert.ok(settled && settled.grounded);
  assert.equal(sim.grabBallAt(settled.x + settled.radius + 2, settled.y, true), null, "strict：光环上不抓");
  assert.equal(sim.grabBallAt(settled.x + settled.radius + 0.5, settled.y, true), null, "strict：刚出球身半像素也不抓");
  assert.equal(sim.grabBallAt(settled.x - settled.radius + 0.5, settled.y, true), id, "strict：球身内抓");
  assert.equal(sim.dragBall(id, 200, 60), true, "抓起后拖得动");
  assert.equal(sim.grabBallAt(NaN, 0, true), null);
  sim.throwBall(id, 0, 0);
});

test("B22 画得出来就抓得到：球身压着控件下沿的球照常出镜、照常抓；掉进卡片内部的球不画也抓不到，落到下面的地面后重新出镜可抓", () => {
  const { zuSnowCreateSimulation } = physics();
  /* ① 地面上方一块 100px 高的控件，下沿在 y=250；球停在地面雪面上，球底在控件下沿之下。 */
  const sim = zuSnowCreateSimulation({ width: WIDTH, height: HEIGHT, maxDepth: 24, rng: lcg(9), surfaces: [
    { id: "floor", epoch: 0, x0: 0, x1: WIDTH, baseY: BASE_Y, legal: true, occluders: [{ role: "composer", x: 60, y: 150, width: 80, height: 100 }] }] });
  assert.equal(sim.configure({ density: 40, flakeSize: 1, wind: 0, busy: false }), true);
  const under = sim.createBall(0, 100); assert.notEqual(under, null);
  step(sim, 30);
  assert.deepEqual(sim.snapshot().balls.map((b) => b.id), [under], "球身压着控件下沿：出镜");
  assert.equal(sim.grabBallAt(100, restY), under, "出镜的球抓得到");
  sim.throwBall(under, 0, 0);
  assert.equal(sim.grabBallAt(100, restY, true), under, "strict 口径同样抓得到（球身内）");
  sim.throwBall(under, 0, 0);
  assert.ok(Math.abs(sim.ledger().error) < 1e-6);
  /* ② 檐口（输入框顶沿，底线 y=200）下方还有一层地面：檐面上的球被拖到卡片内部再松手。 */
  const two = zuSnowCreateSimulation({ width: WIDTH, height: HEIGHT, maxDepth: 24, rng: lcg(11), surfaces: [
    { id: "dock", epoch: 0, x0: 0, x1: WIDTH, top: 100, baseY: 200, role: "composer", kind: "ledge", legal: true },
    { id: "lower", epoch: 0, x0: 0, x1: WIDTH, baseY: BASE_Y, legal: true }] });
  assert.equal(two.configure({ density: 40, flakeSize: 1, wind: 0, busy: false }), true);
  const id = two.createBall(0, 100), b = two.snapshot().balls.find((x) => x.id === id);
  assert.equal(two.grabBallAt(b.x, b.y), id);
  assert.equal(two.snapshot().balls.some((x) => x.id === id), true, "手里拖着的球出镜");
  two.dragBall(id, 200, 240);                 // 檐口底线（200）下方 40px：卡片内部
  two.throwBall(id, 0, 0);                    // 不带速度松手
  assert.equal(two.snapshot().balls.some((x) => x.id === id), false, "卡片内部：不画");
  assert.equal(two.grabBallAt(200, 240), null, "卡片内部：抓不到");
  step(two, 90);
  const after = ballOf(two, id);
  assert.ok(after && after.grounded && after.region === 1, "落到下面的地面：" + JSON.stringify(after));
  assert.equal(two.snapshot().balls.some((x) => x.id === id), true, "落回地面后重新出镜");
  assert.equal(two.grabBallAt(after.x, after.y), id, "重新出镜后抓得到");
  assert.ok(Math.abs(two.ledger().error) < 1e-6);
});
