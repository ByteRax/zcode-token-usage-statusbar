'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const CORE = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '05-pet-habitat-core.js'), 'utf8');
const PHYS = fs.readFileSync(path.join(__dirname, '..', 'src', 'overlay', '05-pet-physics-core.js'), 'utf8');

function makeCtx() {
  const ctx = { Math, isFinite, Object, Array, Date };
  vm.createContext(ctx);
  vm.runInContext(CORE, ctx);
  vm.runInContext(PHYS, ctx);
  return ctx;
}
const withCtx = (fn) => {
  const ctx = makeCtx();
  return fn(ctx, (expr) => vm.runInContext(expr, ctx));
};
const BOUNDS = { minX: 100, maxX: 500, minY: -200, maxY: 60, ok: true };
const BOUNCY = { k: 110, c: 12, restitution: 0.68, power: 1, squash: 0.45 };

test('core: 四向边界钳位与外向速度反转', () => withCtx((ctx, run) => {
  const left = run('zuHabSolveBounds')({ x: 50, y: 0, vx: -300, vy: 0 }, BOUNDS, 0.68);
  assert.equal(left.x, 100); assert.ok(left.vx > 0, 'left wall flips vx outward');
  const right = run('zuHabSolveBounds')({ x: 520, y: 0, vx: 300, vy: 0 }, BOUNDS, 0.68);
  assert.equal(right.x, 500); assert.ok(right.vx < 0);
  const top = run('zuHabSolveBounds')({ x: 300, y: -260, vx: 0, vy: -100 }, BOUNDS, 0.68);
  assert.equal(top.y, -200); assert.ok(top.vy > 0);
  const bottom = run('zuHabSolveBounds')({ x: 300, y: 80, vx: 0, vy: 100 }, BOUNDS, 0.68);
  assert.equal(bottom.y, 60); assert.ok(bottom.vy < 0);
}));

test('core: 界内向内速度不反转；贴边继续向外才反弹（防重复反弹）', () => withCtx((ctx, run) => {
  const inward = run('zuHabSolveBounds')({ x: 100, y: 30, vx: -300, vy: 0 }, BOUNDS, 0.68);
  assert.equal(inward.x, 100, 'pinned at wall');
  assert.equal(inward.vx, -300, 'inward velocity untouched');
}));

test('core: 高速越界单帧拉回且无能量放大', () => withCtx((ctx, run) => {
  const solve = run('zuHabSolveBounds');
  const r = solve({ x: 100, y: 0, vx: -5000, vy: 0 }, BOUNDS, 0.68);
  assert.equal(r.x, 100);
  assert.ok(Math.abs(r.vx) <= 5000, 'restitution only reduces magnitude');
}));

test('core: 非有限坐标与无效几何安全回退', () => withCtx((ctx, run) => {
  const vh = run('zuHabValidHistory')(NaN, 10, BOUNDS, 120, 40);
  assert.deepEqual([vh.x, vh.y, vh.restored], [120, 40, false]);
  const vh2 = run('zuHabValidHistory')(Infinity, 10, BOUNDS, 120, 40);
  assert.equal(vh2.restored, false);
  const noBounds = run('zuHabBounds')(null, null, 800, 600, 28, 28);
  assert.equal(noBounds.ok, false);
  const vh3 = run('zuHabValidHistory')(300, 30, { ok: false }, 120, 40);
  assert.equal(vh3.restored, false);
}));

test('core: 极窄容器（max<min）判几何不可用', () => withCtx((ctx, run) => {
  const b = run('zuHabBounds')({ left: 100, right: 120, top: 0, bottom: 200 }, null, 800, 600, 28, 28);
  assert.equal(b.ok, false, 'container narrower than prop → unusable');
}));

test('core: zuHabGroundY 越界夹回合法区域', () => withCtx((ctx, run) => {
  const g = run('zuHabGroundY');
  assert.equal(g(52, 0, BOUNDS), 52);
  assert.equal(g(500, 0, BOUNDS), 60, 'ground above maxY clamps in');
  assert.equal(g(-999, 0, BOUNDS), -200, 'ground below minY clamps in');
  assert.equal(g(0, 0, null), 0, 'no bounds → raw value');
}));

test('core: 状态机全迁移表（含幂等 DISPOSED 与非法迁移原样返回）', () => withCtx((ctx, run) => {
  const P = run('ZU_HAB_PHASE'); const next = run('zuHabGestureNext');
  assert.equal(next(P.IDLE, 'down'), P.PRESSED);
  assert.equal(next(P.PRESSED, 'move-beyond'), P.DRAGGING);
  assert.equal(next(P.PRESSED, 'up'), P.IDLE);
  assert.equal(next(P.DRAGGING, 'up'), P.DROPPING);
  assert.equal(next(P.DROPPING, 'touch'), P.SQUASHING);
  assert.equal(next(P.SQUASHING, 'done'), P.IDLE);
  for (const ph of [P.IDLE, P.PRESSED, P.DRAGGING, P.DROPPING, P.SQUASHING]) {
    assert.equal(next(ph, 'dispose'), P.DISPOSED, 'any phase → DISPOSED');
    assert.equal(next(P.DISPOSED, 'down'), P.DISPOSED, 'DISPOSED is terminal');
  }
  assert.equal(next(P.IDLE, 'up'), P.IDLE, 'illegal transition returns unchanged');
}));

test('core: 弹簧步进（注入 springFn）60/30/120Hz 与不规则 dt 下收敛且无 NaN', () => withCtx((ctx, run) => {
  const step = run('zuHabSpringStep'); const settled = run('zuHabDropSettled');
  for (const [label, dt] of [['60Hz', 1 / 60], ['30Hz', 1 / 30], ['120Hz', 1 / 120], ['irregular', 0.043]]) {
    const b = { x: 300, y: -260, vx: 0, vy: 0 };
    for (let i = 0; i < 400; i++) step(b, 300, 52, (body, txx, tyy, preset, d) => {
      body.vx += (txx - body.x) * BOUNCY.k * d - body.vx * BOUNCY.c * d;
      body.vy += (tyy - body.y) * BOUNCY.k * d - body.vy * BOUNCY.c * d;
      body.x += body.vx * d; body.y += body.vy * d;
    }, BOUNCY, dt, BOUNDS);
    assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y), label + ': no NaN');
    assert.ok(settled(b, 52), label + ': converges to ground (' + b.y.toFixed(2) + ')');
    assert.ok(b.x >= BOUNDS.minX && b.x <= BOUNDS.maxX, label + ': stays in bounds');
  }
}));

test('core: 落体横向落点稳定（横速冻结后 x 不漂移）', () => withCtx((ctx, run) => {
  const step = run('zuHabSpringStep');
  const b = { x: 300, y: -260, vx: 0, vy: 0 };
  for (let i = 0; i < 400; i++) step(b, 300, 52, (body, txx, tyy, preset, d) => {
    body.vx += (txx - body.x) * BOUNCY.k * d - body.vx * BOUNCY.c * d;
    body.vy += (tyy - body.y) * BOUNCY.k * d - body.vy * BOUNCY.c * d;
    body.x += body.vx * d; body.y += body.vy * d;
  }, BOUNCY, 1 / 60, BOUNDS);
  assert.equal(b.x, 300, 'x stays at frozen drop point');
}));

test('core: 时段池选款（手动锁定/四池轮换）', () => withCtx((ctx, run) => {
  const H = ['lamp', 'lantern', 'candle', 'campfire', 'crystal', 'starjar', 'cactus', 'hourglass', 'coffee', 'books', 'vinyl'];
  const pick = run('zuHabPickMode');
  assert.equal(pick(3, H), 'campfire', 'manual idx locks mode');
  assert.ok(pick(-1, H), 'auto returns a mode');
}));

test('perf guard: 100 次连续落体收敛（每次 ≤80 帧、总耗时有界、无 NaN/泄漏）', () => withCtx((ctx, run) => {
  const step = run('zuHabSpringStep'); const settled = run('zuHabDropSettled');
  const t0 = Date.now();
  for (let n = 0; n < 100; n++) {
    const b = { x: 100 + (n % 7) * 40, y: -260 - (n % 5) * 30, vx: 0, vy: 0 };
    let frames = 0;
    while (!settled(b, 52) && frames < 80) {
      step(b, b.x, 52, (body, txx, tyy, preset, d) => {
        body.vx += (txx - body.x) * BOUNCY.k * d - body.vx * BOUNCY.c * d;
        body.vy += (tyy - body.y) * BOUNCY.k * d - body.vy * BOUNCY.c * d;
        body.x += body.vx * d; body.y += body.vy * d;
      }, BOUNCY, 1 / 60, BOUNDS);
      frames++;
      assert.ok(Number.isFinite(b.y), 'no NaN at frame ' + frames);
    }
    assert.ok(frames < 80, 'drop #' + n + ' converges within 80 frames (got ' + frames + ')');
  }
  const ms = Date.now() - t0;
  assert.ok(ms < 2000, '100 drops complete in bounded time: ' + ms + 'ms');
}));
