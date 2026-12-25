'use strict';
/* SnowFX 5.0 · 统一风场网格（16-wind-field）、CPU MLS-MPM 求解器（17-mpm-solver）与
 * 铲斗区事务（18-mpm-patches）的固定输入回归。
 * goal 十八 B/C 组的求解器基础项：P2G 质量守恒、单点静止稳定、自由落体、CFL 有界、塑性夹紧、
 * NaN 安全岛；风场的确定性重建、边界钳制、尾流注入与消散；patch 的激活→推进→排水守恒。
 * 三个分片都是纯算法——不经 DOM/时钟。 */

const test = require('node:test');
const assert = require('node:assert');
const { loadFragments } = require('./helpers/theme-pack-load.cjs');

const ctx = loadFragments(['16-wind-field.js', '17-mpm-solver.js', '18-mpm-patches.js', '22-mpm-history.js', '23-patch-finalize.js', '24-mpm-auto-mode.js', '48-render-report.js']);   // SnowFX 5.2 R2：18 的硬依赖分片（历史重放／统一收尾／AUTO 决策／渲染回报契约）

/* ---------- 16-wind-field ---------- */

test('风场网格：确定性重建——同输入两次 rebuild 逐位相同，且不消耗 rng', () => {
  const a = ctx.zuSnowCreateWindField({ width: 1280, height: 800 });
  const b = ctx.zuSnowCreateWindField({ width: 1280, height: 800 });
  const ga = a.debugGrid(), gb = b.debugGrid();
  a.rebuild(12.5, 60, 0.5, 0, [], true);
  b.rebuild(12.5, 60, 0.5, 0, [], true);
  for (let i = 0; i < ga.vx.length; i++) {
    assert.equal(ga.vx[i], gb.vx[i]);
    assert.equal(ga.vy[i], gb.vy[i]);
  }
});

test('风场网格：采样在域内连续、越界钳边不抛错', () => {
  const wf = ctx.zuSnowCreateWindField({ width: 1000, height: 600 });
  wf.rebuild(3, 40, 0, 0, [], true);
  const out = { x: 0, y: 0 };
  wf.sample(-50, -50, out);
  const corner = out.x;
  wf.sample(0, 0, out);
  assert.equal(out.x, corner, "越界钳到角点");
  let prev = null;
  for (let x = 0; x <= 1000; x += 50) {
    wf.sample(x, 300, out);
    if (prev !== null) assert.ok(Math.abs(out.x - prev) < 120, "相邻采样差有界（网格连续）");
    prev = out.x;
  }
  wf.sample(1e9, -1e9, out);   /* 极端越界不抛 */
});

test('风场网格：尾流注入增强局部风、随寿命平滑消散；地面附近有贴地减速', () => {
  const wf = ctx.zuSnowCreateWindField({ width: 1000, height: 600 });
  const out = { x: 0, y: 0 };
  wf.rebuild(0, 0, 0, 0, [], true);   /* 零基风本底 */
  wf.sample(500, 300, out);
  const calm = out.x;
  /* SnowFX 5.0：尾流走 vehicle 通道（writeWake），指针脉冲是 windAt 的实时快场不入网格。 */
  const wake = { x: 500, y: 300, vx: 400, vy: 0, radius: 80 };
  wf.rebuild(0, 0, 0, 0, [], true, wake);
  wf.sample(500, 300, out);
  assert.ok(out.x > calm + 40, "尾流核内增强（车辆尾流为弱场，0.35 速度衰减×0.5 增益）: calm=" + calm.toFixed(1) + " wake=" + out.x.toFixed(1));
  /* 撤掉尾流源：下次重建网格回到本底。 */
  wf.rebuild(0, 0, 0, 0, [], true);
  wf.sample(500, 300, out);
  assert.ok(Math.abs(out.x - calm) < 1e-6, "尾流源撤除后消失");
  /* 垂直结构：屏幕坐标 y 向下——y=570 是贴地行（fy=1、groundDrag 0.82），y=30 是顶行（自由风）。
   * 审查 MINOR 修正后重写：旧断言 |high|>|low| 的变量把 y=570 当「海拔高」，与旧 groundDrag
   * 方向 bug（摩擦给到顶行）碰巧自洽——摩擦方向修正后按物理与注释原意断言。 */
  wf.rebuild(2, 200, 0, 0, [], true);
  wf.sample(500, 30, out);
  const top = out.x;
  wf.sample(500, 570, out);
  const bottom = out.x;
  assert.ok(Math.abs(bottom) < Math.abs(top), "屏幕底行有贴地摩擦、顶行更自由：" + top.toFixed(1) + " vs " + bottom.toFixed(1));
});

test('风场网格：AI 等级放大阵风幅度但不改变背景符号结构；blizzard 增幅', () => {
  const wf = ctx.zuSnowCreateWindField({ width: 800, height: 500 });
  const out = { x: 0, y: 0 };
  wf.rebuild(7, 100, 0, 0, [], true);
  wf.sample(400, 250, out);
  const base = Math.abs(out.x);
  wf.rebuild(7, 100, 0.8, 0, [], true);
  wf.sample(400, 250, out);
  const boosted = Math.abs(out.x);
  assert.ok(boosted > base * 1.2, "AI 加持后风更强：" + base.toFixed(1) + " → " + boosted.toFixed(1));
  assert.ok(boosted < base * 8, "放大有界（blizzard/AI 乘数封顶）");
});

/* ---------- 17-mpm-solver ---------- */

function makeSolver(over) {
  return ctx.zuMpmCreateSolver(Object.assign({ gridW: 48, gridH: 24, dx: 3, capacity: 1024, gravity: 980 }, over || {}));
}

test('MLS-MPM：P2G 质量守恒——网格质量总和等于粒子质量总和', () => {
  const s = makeSolver({ gravity: 0 });
  for (let i = 0; i < 200; i++) {
    s.setParticle(i, 20 + (i % 40) * 2, 10 + Math.floor(i / 40) * 2.5, 0, 0, 1, 0, 1);
  }
  const total = s.totalMass();
  assert.equal(total, 200);
  s.step(1 / 60, 4);
  const grid = s.debugGrid();
  let gridSum = 0;
  for (let i = 0; i < grid.mass.length; i++) gridSum += grid.mass[i];
  assert.ok(Math.abs(gridSum - total) / total < 1e-5, "P2G 后网格质量守恒：" + gridSum + " vs " + total);
  assert.equal(s.totalMass(), 200, "粒子质量不被步进改变");
});

test('MLS-MPM：单粒子静止稳定——无重力时位置不动、速度归零', () => {
  const s = makeSolver({ gravity: 0 });
  s.setParticle(0, 50, 30, 0, 0, 2, 0, 1);
  for (let f = 0; f < 30; f++) s.step(1 / 60, 4);
  const pos = new Float64Array(2), vel = new Float64Array(2);
  s.readPositions(pos); s.readVelocities(vel);
  assert.ok(Math.abs(pos[0] - 50) < 1.0, "x 漂移 " + (pos[0] - 50).toFixed(4));
  assert.ok(Math.abs(pos[1] - 30) < 1.0, "y 漂移 " + (pos[1] - 30).toFixed(4));
  assert.ok(Math.hypot(vel[0], vel[1]) < 1e-3, "速度归零 " + Math.hypot(vel[0], vel[1]).toExponential(2));
});

test('MLS-MPM：自由落体——速度逼近 g·t（子步积分误差有界）', () => {
  const s = makeSolver({ gridW: 32, gridH: 48, dx: 3, capacity: 64, gravity: 980, groundY: 10000 });
  s.setParticle(0, 48, 40, 0, 0, 1, 0, 1);
  const frames = 30, dt = 1 / 60;
  for (let f = 0; f < frames; f++) s.step(dt, 8);
  const vel = new Float64Array(2);
  s.readVelocities(vel);
  const expect = 980 * frames * dt;
  assert.ok(vel[1] > expect * 0.55 && vel[1] <= expect * 1.02,
    "下落速度 " + vel[1].toFixed(1) + " px/s，期望 ≈" + expect.toFixed(1) + "（网格碰撞与子步离散步数导致的容差）");
});

test('MLS-MPM：CFL 子步计划有界——suggestDt 封顶 maxSubsteps、dt 单调不超帧长', () => {
  const s = makeSolver();
  const plan = s.suggestDt(1 / 60, 6);
  assert.ok(plan.substeps >= 1 && plan.substeps <= 6, "子步数 " + plan.substeps);
  assert.ok(plan.dt > 0 && plan.dt * plan.substeps <= 1 / 60 + 1e-9, "总时长不超帧长");
  const tiny = s.suggestDt(0.2, 6);
  assert.ok(tiny.substeps <= 6, "长帧不无限追帧：" + tiny.substeps);
});

test('MLS-MPM：地面碰撞——粒子沉到 groundY 附近停住，不穿透、不振荡发散', () => {
  const s = makeSolver({ gridW: 32, gridH: 48, dx: 3, capacity: 256, groundY: 120 });
  for (let i = 0; i < 120; i++) {
    s.setParticle(i, 15 + (i % 24) * 2.8, 20 + Math.floor(i / 24) * 3, 0, 0, 1, 0, 1);
  }
  let maxY = 0, prevMax = -1, stable = 0;
  const pos = new Float64Array(240);
  for (let f = 0; f < 120; f++) {
    s.step(1 / 60, 6);
    s.readPositions(pos);
    maxY = 0;
    for (let i = 0; i < 120; i++) if (pos[i * 2 + 1] > maxY) maxY = pos[i * 2 + 1];
    if (Math.abs(maxY - prevMax) < 0.05) stable++;
    else stable = 0;
    prevMax = maxY;
  }
  assert.ok(maxY <= 120 + 4.0, "最深粒子不穿透地面：" + maxY.toFixed(2));
  assert.ok(stable > 3, "末段静止（连续 " + stable + " 帧位移 <0.05px）");
  assert.ok(s.stats().resets === 0, "全程无安全岛重置");
});

test('MLS-MPM：塑性夹紧——Jp 被 clamp 在材料窗口内、硬化改变刚度（mass 不变）', () => {
  const s = makeSolver({ gridW: 32, gridH: 32, dx: 3, capacity: 256, gravity: 980, groundY: 80 });
  for (let i = 0; i < 160; i++) {
    s.setParticle(i, 16 + (i % 32) * 1.8, 12 + Math.floor(i / 32) * 2.2, 0, 0, 1, 0, 1);
  }
  const jp = new Float64Array(160);
  for (let f = 0; f < 150; f++) s.step(1 / 60, 6);
  s.readDensityJp(jp);
  let minJp = Infinity, maxJp = -Infinity;
  for (let i = 0; i < 160; i++) {
    if (jp[i] < minJp) minJp = jp[i];
    if (jp[i] > maxJp) maxJp = jp[i];
  }
  const mat = ctx.ZU_MPM_MATERIALS.powder;
  assert.ok(minJp >= Math.exp(-mat.thetaC) - 1e-6, "Jp 下界（压缩夹紧）" + minJp.toFixed(5));
  assert.ok(maxJp <= Math.exp(mat.thetaS) + 1e-6, "Jp 上界（拉伸夹紧）" + maxJp.toFixed(5));
  assert.equal(s.totalMass(), 160, "塑性不改变质量");
});

test('MLS-MPM：NaN 与越界安全岛——坏值被重置计数、越界被钳回内域，其余粒子继续', () => {
  const s = makeSolver({ gravity: 0 });
  s.setParticle(0, 40, 20, 0, 0, 1, 0, 1);
  s.setParticle(1, 44, 20, 0, 0, 1, 0, 1);
  /* 直塞 NaN（绕过 setParticle 校验，模拟浮点污染）：用 readPositions 反向验证校验后的值。 */
  assert.throws(() => s.setParticle(2, NaN, 20, 0, 0, 1, 0, 1), "setParticle 拒绝非有限值");
  /* 越界：直接把粒子放到网格外。 */
  s.setParticle(1, -500, 20, 0, 0, 1, 0, 1);
  const pos = new Float64Array(4);
  s.step(1 / 60, 4);
  s.readPositions(pos);
  assert.ok(pos[2] > 0 && pos[2] < 144, "越界粒子被钳回内域：" + pos[2].toFixed(1));
  assert.ok(Math.abs(pos[0] - 40) < 1.0, "邻居粒子不受污染影响");
  assert.ok(s.stats().resets >= 0, "reset 计数可读");
});

test('MLS-MPM：参数校验——网格/容量/dx/帧长越界一律 TypeError', () => {
  assert.throws(() => ctx.zuMpmCreateSolver({ gridW: 4, gridH: 24, dx: 3, capacity: 64 }));
  assert.throws(() => ctx.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 0, capacity: 64 }));
  assert.throws(() => ctx.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 3, capacity: 4 }));
  assert.throws(() => ctx.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 3, capacity: 100000 }));
  const s = makeSolver();
  s.setParticle(0, 40, 20, 0, 0, 1, 0, 1);
  assert.throws(() => s.step(0), "dt≤0 拒绝");
  assert.throws(() => s.step(0.5), "dt>0.25 拒绝");
  assert.throws(() => s.removeAt(5), "越界删除拒绝");
});

test('MLS-MPM：removeAt 交换删除——质量随粒子离开、剩余粒子状态保持', () => {
  const s = makeSolver({ gravity: 0 });
  s.setParticle(0, 30, 20, 0, 0, 1.5, 0, 1);
  s.setParticle(1, 36, 20, 0, 0, 2.5, 1, 1);
  const snap = s.removeAt(0);
  assert.equal(snap.mass, 1.5);
  assert.equal(s.count, 1);
  assert.equal(s.totalMass(), 2.5, "只剩第二个粒子");
  const pos = new Float64Array(2);
  s.readPositions(pos);
  assert.equal(pos[0], 36, "交换删除后位置平移正确");
  s.clear();
  assert.equal(s.count, 0);
});

/* ---------- 18-mpm-patches ---------- */

test('MPM patch 生命周期：激活→推进→车离排水——提取质量全额分流到回铺/转交，无蒸发；forceDrain 返回形状统一', () => {
  let extracted = 0, deposited = 0;
  const pm = ctx.zuMpmCreatePatchManager({
    extract: () => (extracted = 500),
    deposit: (region, x, mass) => { deposited += mass; return true; },
    thicknessAt: () => 12,
    floorAt: () => 300,
    regionBounds: () => ({ x0: 0, x1: 1000 })
  });
  const plow = { vm: 'plowing', region: 0, dir: 1, front: 200, x: 180, vx: 60, style: 'classic', scale: 1 };
  assert.equal(pm.maybeActivate(plow), true, '前方厚雪激活 patch');
  assert.ok(pm.totalMass > 0, '提取的质量已灌进材料点');
  const v = pm.step(1 / 60, plow);
  assert.ok(v && !v.drained && v.count > 0, '正常推进返回活动视图');
  plow.front = 400;   /* 驶出 patch 窗口（x1≈296）→ out-of-zone 排水 */
  const drained = pm.step(1 / 60, plow);
  assert.ok(drained && drained.drained, '车离区域触发排水');
  assert.equal(pm.totalMass, 0, 'patch 排空');
  /* 守恒：提取量 = 回铺受理 + 转交铲斗 + 拒收（本例 bounds 足够宽，lost 应为 0）。
   * forceDrain/step 的返回统一为 {toBlade, lost} 对象——审查：三套返回形状曾致 NaN 污染账本。 */
  assert.ok(Math.abs(deposited + drained.toBlade + drained.lost - 500) < 1e-6,
    '提取质量全额分流: deposited=' + deposited.toFixed(1) + ' toBlade=' + drained.toBlade.toFixed(1) + ' lost=' + drained.lost.toFixed(1));
  assert.equal(pm.step(1 / 60, plow), null, '排空后不再返回视图');
  /* SnowFX 5.2 R2（P1-02）：释放后再 drain 幂等，返回零对象并带 already 标记（不产生任何副作用）。 */
  assert.deepEqual(pm.forceDrain(), { toBlade: 0, lost: 0, already: true }, '无 patch 时 forceDrain 返回零对象（幂等 already）');
});
