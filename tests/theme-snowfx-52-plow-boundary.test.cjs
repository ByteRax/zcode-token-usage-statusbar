"use strict";
/* SnowFX 5.2 · 铲雪车升级（第十三节）：铲面扫掠碰撞、偏应变上限、连续载重、卸雪写回同侧丘脚、线性排空、
 * 驶离不消失、地面路线双向、受力减速、关自动清理时结算在途质量。固定种子、真实调用链。
 *
 * 本轮实证的三个基线缺陷（0ec3d35a）：
 *   ① 铲斗只在网格上给一格宽的速度带、不约束材料点——斗从雪里穿过去、雪留在原地，斗前没有雪浪；
 *   ② 模型只对体积做塑性，贴着铲面的雪层被斗往前带、被地面摩擦往后拽，形变梯度一路翻到负值、应力爆炸把粒子甩飞
 *      （真机逐子步：第 176→180 子步单点速度从 103 跳到 −7／＋151，GPU 与 CPU 自此差 5.5px）；
 *   ③ 卸雪按指数排空，到点还剩 29% 记进 cleared——单次循环三成的雪凭空离场。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");

const PHYS = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
function load(exported, extra) {
  const names = Object.keys(Object.assign({ ZU_TOKENS: pack.PACK_TOKENS }, extra || {}));
  return new Function(...names, PHYS.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(...names.map((k) => Object.assign({ ZU_TOKENS: pack.PACK_TOKENS }, extra || {})[k]));
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61)) | t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const GROUND = 50, TAN = 0.58, TOP = 50 - 26;   /* 生产：域底 50、铲面后倾 30°、斗顶离地 26px */
function bladeSweep(opts) {
  const m = load(["zuMpmCreateSolver"]);
  const o = Object.assign({ tan: TAN, vx: 90, rows: 16, steps: 240 }, opts || {});
  const s = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 256, gravity: 980, groundY: GROUND });
  for (let k = 0; k < 256; k++) s.setParticle(k, 20 + (k % 16) * 2.2, 48 - Math.floor(k / 16) * 2.2, 0, 0, 1, 0, 1);
  s.setBlade(10, TOP, o.vx, o.tan);
  const pos = new Float64Array(512), vel = new Float64Array(512);
  let worstPenetration = 0, minTrace = Infinity, maxSpeed = 0, maxUp = 0, upSteps = 0, mass = 0, maxVolErr = 0;
  for (let sub = 0; sub < o.steps; sub++) {
    s.stepFixed(1 / 480, 1);
    s.readPositions(pos); s.readVelocities(vel);
    const bladeX = 10 + o.vx * (1 / 480) * sub;   /* 第 sub+1 个子步按推进前的铲面判定 */
    for (let k = 0; k < 256; k++) {
      const x = pos[k * 2], y = pos[k * 2 + 1], h = GROUND - y;
      if (y >= TOP - 2.5) worstPenetration = Math.min(worstPenetration, x - (bladeX - Math.max(0, h) * o.tan));
      const f = s.debugParticle(k); minTrace = Math.min(minTrace, f[4] + f[7]);
      maxVolErr = Math.max(maxVolErr, Math.abs(f[4] * f[7] - f[5] * f[6] - f[12]) / f[12]);   /* |det F / Jp − 1| */
      maxSpeed = Math.max(maxSpeed, Math.hypot(vel[k * 2], vel[k * 2 + 1]));
      maxUp = Math.max(maxUp, -vel[k * 2 + 1]);
      if (vel[k * 2 + 1] < -60) upSteps++;   /* 明显向上的（材料点，子步）样本数：翻卷活跃度 */
    }
  }
  let cx = 0, cy = 0; for (let k = 0; k < 256; k++) { cx += pos[k * 2]; cy += pos[k * 2 + 1]; }
  return { cx: cx / 256, cy: cy / 256, worstPenetration, minTrace, maxSpeed, upSteps, maxUp, maxVolErr, mass: s.totalMass(), stats: s.stats() };
}

test("铲面扫掠碰撞：材料点不穿铲面，铲斗真的把雪推走（旧实现斗从雪里穿过去、雪留在原地）", () => {
  const r = bladeSweep();
  assert.ok(r.worstPenetration >= -1e-5, "斗顶以下没有任何材料点落到铲面后侧（投回后应在铲面之前 0.05px，一点都不能落到面后；容差 1e-5 只吸收读回的舍入噪声——投反是 −0.05）：" + r.worstPenetration.toFixed(4));
  assert.ok(r.cx - 36.5 > 10, "质心被推走 >10px（铲斗行程 45px）：" + (r.cx - 36.5).toFixed(2));
  assert.ok(Math.abs(r.mass - 256) < 1e-6, "质量守恒：" + r.mass);
  assert.equal(r.stats.resets, 0, "没有粒子被安全岛重置");
  /* 对照：撤销铲斗（生产用 1e9 表示「无铲斗」）——同一块雪原地不动。 */
  const m = load(["zuMpmCreateSolver"]);
  const s = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 256, gravity: 980, groundY: GROUND });
  for (let k = 0; k < 256; k++) s.setParticle(k, 20 + (k % 16) * 2.2, 48 - Math.floor(k / 16) * 2.2, 0, 0, 1, 0, 1);
  s.setBlade(1e9, 0, 0);
  for (let sub = 0; sub < 240; sub++) s.stepFixed(1 / 480, 1);
  const pos = new Float64Array(512); s.readPositions(pos);
  let cx = 0; for (let k = 0; k < 256; k++) cx += pos[k * 2];
  assert.ok(Math.abs(cx / 256 - 36.5) < 0.2, "对照：无铲斗时质心不动（落地的块只在原地摊开）：" + (cx / 256).toFixed(3));
});

test("倾斜铲面：雪被推着沿铲面爬升翻卷——向上速度与抬升都明显高于竖直墙", () => {
  const flat = bladeSweep({ tan: 0 }), tilt = bladeSweep({ tan: TAN });
  assert.ok(tilt.maxUp > flat.maxUp * 1.15, "斜铲面的最大向上速度明显大于竖直墙：" + tilt.maxUp.toFixed(0) + " vs " + flat.maxUp.toFixed(0));
  assert.ok(tilt.upSteps > flat.upSteps * 1.3, "斜铲面下明显向上的材料点样本多三成以上（沿铲面爬升翻卷）：" + tilt.upSteps + " vs " + flat.upSteps);
  assert.ok(tilt.worstPenetration >= -1e-5 && flat.worstPenetration >= -1e-5, "两种铲面都不穿透（容差 1e-5 只吸收舍入噪声）");
});

test("偏应变上限：形变梯度的迹不再翻负、没有粒子被甩飞（旧实现 256 点里 32 个翻转、单点速度 103→−7）", () => {
  for (const tan of [0, TAN]) {
    const r = bladeSweep({ tan });
    assert.ok(r.minTrace > 0.3, "tan=" + tan + "：全程 F 的迹保持为正（邻域不翻面）：" + r.minTrace.toFixed(2));
    assert.ok(r.maxSpeed <= 480.001, "tan=" + tan + "：速度不超过上限 480px/s（此前实测 757）：" + r.maxSpeed.toFixed(1));
    assert.ok(r.maxVolErr < 0.1, "tan=" + tan + "：拉回后体积对得上，|det F / Jp − 1| < 0.1（去掉归一实测 0.34）：" + r.maxVolErr.toFixed(3));
  }
  /* 纯剪切与各向同性压缩不受影响：简单剪切 F=[[1,γ],[0,1]] 的迹恒为 2。 */
  const m = load(["zuMpmCreateSolver"]);
  const s = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 16, gravity: 0, groundY: GROUND });
  for (let k = 0; k < 16; k++) s.setParticle(k, 30 + k * 0.2, 30, 0, 0, 1, 0, 1);
  for (let sub = 0; sub < 60; sub++) s.stepFixed(1 / 480, 1);
  for (let k = 0; k < 16; k++) { const f = s.debugParticle(k); assert.ok(f[4] + f[7] > 1.9, "无外力的静置块迹≈2：" + (f[4] + f[7])); }
});

test("setBlade 不传方向时按速度符号定铲面朝向：vx<0 的斗向左推，斗前的雪被推着向左走、不穿面", () => {
  const m = load(["zuMpmCreateSolver"]);
  const s = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 64, gravity: 0, groundY: GROUND });
  for (let k = 0; k < 64; k++) s.setParticle(k, 8 + (k % 16) * 0.8, 44 - Math.floor(k / 16) * 0.8, 0, 0, 1, 0, 1);   /* 雪块在 x≈8–20，贴着地面上方 */
  const x0 = 30, vx = -90, dt = 1 / 480;
  s.setBlade(x0, TOP, vx, TAN);            /* 不传 dir：方向只能来自速度符号 */
  const pos = new Float64Array(128);
  let worst = Infinity, minBefore = Infinity, minAfter = Infinity;
  for (let k = 0; k < 64; k++) minBefore = Math.min(minBefore, 8 + (k % 16) * 0.8);
  for (let sub = 0; sub < 240; sub++) {
    s.stepFixed(dt, 1);
    s.readPositions(pos);
    const bladeX = x0 + vx * dt * sub;     /* 第 sub+1 个子步按推进前的铲面判定 */
    for (let k = 0; k < 64; k++) {
      const x = pos[k * 2], y = pos[k * 2 + 1];
      if (y < TOP - 2.5) continue;
      const face = bladeX + Math.max(0, GROUND - y) * TAN;   /* 斗向左：铲面在铲刃的右侧 */
      worst = Math.min(worst, face - x);                      /* 材料点必须在铲面的左侧（斗前） */
      minAfter = Math.min(minAfter, x);
    }
  }
  assert.ok(worst >= -1e-5, "斗顶以下没有任何材料点落到铲面后侧（容差 1e-5 只吸收舍入噪声）：" + worst.toFixed(4));
  assert.ok(minAfter < minBefore - 2, "雪被推着向左走：" + minBefore.toFixed(1) + " → " + minAfter.toFixed(1));
  assert.ok(Math.abs(s.totalMass() - 64) < 1e-9, "质量守恒");
});

test("连续载重：车后材料点的质量每个物理步转交铲斗；patch 的 active 质量相应扣减；排水只补差额", () => {
  const m = fakeGpu.loadModules();
  const fx = fakeGpu.makePatchFixture(m);
  const plow = fakeGpu.PLOW();
  assert.equal(fx.manager.maybeActivate(plow), true);
  const solverMass0 = fx.manager._test.patch().solver.totalMass();
  let transferred = 0, lastAdvanced = 0, monotone = true, stepsWithGain = 0;
  for (let step = 0; step < 40; step++) {
    plow.front += 1.5;
    const v = fx.manager.step(1 / 60, plow);
    if (!v || v.drained) break;
    if (v.toBlade > 0) stepsWithGain++;
    transferred += v.toBlade;
    const p = fx.manager._test.patch();
    if (p.advanced < lastAdvanced - 1e-12) monotone = false;
    lastAdvanced = p.advanced;
    assert.ok(Math.abs(fx.manager.totalMass - (p.solver.totalMass() - p.advanced)) < 1e-9, "第 " + step + " 步 active 质量＝求解器质量−已转交");
    assert.ok(Math.abs(v.mass + p.advanced - p.solver.totalMass()) < 1e-9, "视图质量与转交量之和＝求解器质量");
    assert.equal(Number.isFinite(v.bladeX), true, "视图带铲刃的局部 x（渲染据此不画车后的点）");
  }
  assert.ok(stepsWithGain >= 5, "推雪过程中多个物理步都有质量转交铲斗（不是等排水一次性结算）：" + stepsWithGain);
  assert.ok(monotone, "累计转交量只增不减（车后的雪不会又回到 patch）");
  assert.ok(transferred > 0 && transferred < solverMass0, "转交量在 (0, 提取量) 内：" + transferred.toFixed(1));
  const drained = fx.manager._test.drain("timeout");
  assert.ok(drained.toBlade < 1e-9, "已连续转交的部分排水时不再重复计：" + drained.toBlade);
  assert.ok(Math.abs(transferred + drained.toBlade + drained.lost + fx.state.deposited - solverMass0) < 0.5, "质量去向闭合（转交＋排水回铺＋拒收＝提取量）");
});

/* ── 场景层：带雪丘的地面（无输入框——最宽 1000px，两侧各 ≈350px 丘，车道居中） ── */
const W = 1000, H = 600;
const SURF = [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: W, top: 0, baseY: H, legal: true, occluders: [] }];
const SV = { x: 0, y: 0, width: W, height: H };
function duneSim(seed, laneDepth) {
  const sim = load(["zuSnowCreateSimulation"]).zuSnowCreateSimulation({ width: W, height: H, maxDepth: 44, rng: lcg(seed), snowBody: true, surfaces: SURF, snowViewport: SV });
  sim.setGeometry(SURF, { width: W, height: H }, SV);
  sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  sim.configurePlow({ autoClear: false, intervalMin: 3, speed: 1, style: "classic" });
  if (laneDepth > 0) for (let x = 380; x < 630; x += 3) sim.spawn({ x, y: 100, vx: 0, vy: 3000, mass: laneDepth * 3, layer: 0, region: 0 });
  for (let i = 0; i < 40; i++) sim.advance(1 / 60);
  return sim;
}
const heightSum = (sim, a, b) => { const p = sim.snapshot().piles[0]; let s = 0; for (let i = 0; i < p.binEdges.length; i++) { const c = (p.binEdges[i][0] + p.binEdges[i][1]) / 2; if (c >= a && c < b) s += p.heights[i]; } return s; };
const laneEdges = (sim) => sim.debugStats().duneLane[0];
function runTrip(sim, watch) {
  assert.equal(sim.requestPlow("manual", 0), true, "铲车出发");
  const first = sim.snapshot().plow;
  let steps = 0, states = [], violations = [], sample;
  while (sim.snapshot().plow && steps < 60 * 40) {
    sim.advance(1 / 60); steps++;
    const p = sim.snapshot().plow;
    if (!p) break;
    if (!states.length || states[states.length - 1] !== p.vm) states.push(p.vm);
    if (watch) watch(p, sim, violations, steps);
    sample = p;
  }
  return { states, violations, steps, first, last: sample, ledger: sim.ledger() };
}
const working = (p) => p.vm === "accel" || p.vm === "plowing" || p.vm === "heavy";

test("地面路线逐趟交替方向，卸到同侧丘脚：首趟左→右倒在右丘，次趟右→左倒在左丘；铲刃不进丘体", () => {
  const sim = duneSim(5230, 14);
  const lane = laneEdges(sim);
  assert.ok(lane && lane.innerL > 60 && lane.innerR < W - 60, "两侧丘的内缘都已登记进车道表（基线只登记了右侧）：" + JSON.stringify(lane));
  const left0 = heightSum(sim, 0, lane.innerL), right0 = heightSum(sim, lane.innerR, W);
  const t0 = runTrip(sim, (p, s, v) => { if (working(p) && p.front > lane.innerR + 0.5) v.push("铲刃越过右丘内缘：" + p.front.toFixed(1)); });
  assert.equal(t0.first.dir, 1, "首趟左→右（V05 英雄路线）");
  assert.deepEqual(t0.violations, [], "作业中铲刃不进右丘");
  const right1 = heightSum(sim, lane.innerR, W), left1 = heightSum(sim, 0, lane.innerL);
  assert.ok(right1 > right0 + 20, "首趟的雪倒在了右丘：" + right0.toFixed(0) + " → " + right1.toFixed(0));
  assert.ok(Math.abs(left1 - left0) <= left0 * 0.01, "左丘基本原封不动（只有坡脚按安息角滑一点点）：" + left0.toFixed(0) + " → " + left1.toFixed(0));
  const t1 = runTrip(sim, (p, s, v) => { if (working(p) && p.front < lane.innerL - 0.5) v.push("铲刃越过左丘内缘：" + p.front.toFixed(1)); });
  assert.equal(t1.first.dir, -1, "次趟右→左（方向逐趟交替）");
  assert.deepEqual(t1.violations, [], "作业中铲刃不进左丘");
  const left2 = heightSum(sim, 0, lane.innerL);
  assert.ok(left2 > left1, "次趟把雪倒在了左丘：" + left1.toFixed(0) + " → " + left2.toFixed(0));
});

test("线性排空与守恒：单次完整铲雪循环 cleared＝0、损耗 ≤5%、账本误差 ≤0.5%；卸完斗载归零", () => {
  const sim = duneSim(5231, 16);
  const before = sim.ledger();
  let sawUnload = false, loadAtLift = null, loadTrajectory = [], sawLift = false;
  const t = runTrip(sim, (p, s) => {
    if (p.vm === "unloading") { sawUnload = true; loadTrajectory.push(p.bladeLoad); }
    if (p.vm === "lifting" && !sawLift) { sawLift = true; loadAtLift = p.bladeLoad; }
  });
  assert.ok(sawUnload && sawLift, "作业走过卸雪与抬斗：" + t.states.join(">"));
  assert.equal(loadAtLift, 0, "抬斗时斗载为 0（线性排空倒空，不再有 29% 残余）");
  assert.ok(loadTrajectory.length >= 20 && loadTrajectory[0] > 0, "卸雪持续若干步且从满载开始：" + loadTrajectory.length);
  for (let i = 1; i < loadTrajectory.length; i++) assert.ok(loadTrajectory[i] <= loadTrajectory[i - 1] + 1e-9, "斗载单调下降");
  const after = sim.ledger();
  assert.ok(Math.abs(after.cleared - before.cleared) <= 1e-9, "单次循环没有雪被记为清除：" + (after.cleared - before.cleared));
  const loss = (after.capLoss - before.capLoss) + (after.retireLoss - before.retireLoss) + (after.cleared - before.cleared);
  assert.ok(loss <= before.pile * 0.05, "整趟循环的损耗（容量＋离场）≤5% 雪面质量：" + loss.toFixed(1) + "/" + before.pile.toFixed(0));
  assert.ok(Math.abs(after.error) <= Math.max(1e-6, after.input * 0.005), "账本误差 ≤0.5% input：" + Math.abs(after.error / after.input).toExponential(2));
  assert.ok(Math.abs(after.pile - before.pile) <= before.pile * 0.05 + 1e-6, "雪留在面上（从车道搬到丘脚）：" + (after.pile - before.pile).toFixed(1));
});

test("驶离不消失：先短促倒车再向前开出承载面，车身完全出跨度才收场；作业全程不出跨度", () => {
  const sim = duneSim(5232, 10);
  const span = sim.snapshot().piles[0].supportSpan;
  let sawReverse = false, exitSamples = 0, minExitX = Infinity;
  const t = runTrip(sim, (p, s, v) => {
    if (p.vm === "reversing") sawReverse = true;
    if (p.vm === "exiting") { exitSamples++; minExitX = Math.min(minExitX, p.x); if (p.faceDir !== p.dir) v.push("驶离时车头朝向变了"); }
    if (p.vm !== "exiting" && (p.x < span.left - 60 || p.x > span.right + 60)) v.push("作业态出画面：" + p.vm + "@" + p.x.toFixed(0));
  });
  assert.ok(sawReverse, "地面长路线卸完先倒车（离开刚卸的雪堆）：" + t.states.join(">"));
  assert.ok(exitSamples > 10, "驶离是一段可见的行驶，不是原地消失：" + exitSamples);
  assert.deepEqual(t.violations, [], "驶离时车头朝向不变（P1-02）、作业态不出画面");
  const last = t.last;
  assert.ok(last.x - 44 * last.scale >= span.right - 60, "收场前车身已在承载面右缘之外附近：" + last.x.toFixed(0) + " vs 跨度右缘 " + span.right);
});

test("受力减速：厚雪把车拖到平衡速度 240/(0.08×厚度)，薄雪贴着巡航速度；车不会停在半路", () => {
  /* 取「plowing（未重载）且有切雪阻力」时段的速率中位数——重载后的 0.4× 是斗载减速（goal 9.3），
   * 这里要分离的是切雪阻力本身：34px 厚 → 平衡 ≈88px/s（巡航 110），4px 薄雪 → 阻力可忽略。 */
  const sample = (depth) => {
    const sim = duneSim(5233, depth);
    assert.equal(sim.requestPlow("manual", 0), true);
    const speeds = [];
    let cruise = 0, minV = Infinity, worked = 0;
    let i = 0;
    for (; i < 60 * 25 && sim.snapshot().plow; i++) {
      sim.advance(1 / 60);
      const p = sim.snapshot().plow;
      if (!p) break;
      cruise = Math.abs(p.baseSpeed);
      /* 起步的头半秒（从零加速）与终点前 60px 的制动区都不算；中间作业态的最低速率——趴窝会在这里露出 0。 */
      const mid = working(p) && ++worked > 30 && (p.end - p.x) * p.dir > 60;
      if (mid) minV = Math.min(minV, Math.abs(p.vx));
      if (p.vm === "plowing" && p.drag > 0 && Math.abs(p.vx) > 20) speeds.push(Math.abs(p.vx));
    }
    speeds.sort((x, y) => x - y);
    return { median: speeds[speeds.length >> 1], n: speeds.length, cruise, minV, completed: !sim.snapshot().plow, seconds: i / 60 };
  };
  const thick = sample(34), thin = sample(4);
  assert.ok(thick.n >= 10 && thin.n >= 10, "两趟都采到足够的样本：" + thick.n + "/" + thin.n);
  assert.ok(thick.median < thick.cruise * 0.92, "厚雪（34px）：被切雪阻力拖慢到平衡速度：" + thick.median.toFixed(0) + "/" + thick.cruise.toFixed(0));
  assert.ok(Math.abs(thick.median - 240 / (0.08 * 34)) < 14, "平衡速度落在 240/(0.08×34)≈88 附近：" + thick.median.toFixed(0));
  assert.ok(thin.median > thin.cruise * 0.9, "薄雪（4px）：基本贴着巡航速度（阻力 ≈35px/s²，只慢几个百分点）：" + thin.median.toFixed(0) + "/" + thin.cruise.toFixed(0));
  assert.ok(thick.completed && thin.completed, "两趟都完整跑完（没有停在半路）：" + thick.seconds.toFixed(1) + "s/" + thin.seconds.toFixed(1) + "s");
  assert.ok(thick.minV > 5 && thin.minV > 5, "起步后作业态的最低速率不为零（阻力随速度归零，车不会趴窝）：" + thick.minV.toFixed(0) + "/" + thin.minV.toFixed(0));
});

test("关自动清理时在途铲车先结算：斗载与 patch 质量回铺，账本闭合（基线直接置空，质量从 active 桶消失）", () => {
  const sim = duneSim(5234, 16);
  sim.configurePlow({ autoClear: true, intervalMin: 1, speed: 1, style: "classic" });
  /* 自动触发需要车道填充率：直接请一趟「自动」铲车。 */
  assert.equal(sim.requestPlow("auto", 0), true);
  let hadLoad = false;
  for (let i = 0; i < 60 * 6; i++) { sim.advance(1 / 60); const p = sim.snapshot().plow; if (p && p.bladeLoad > 50 && (p.vm === "plowing" || p.vm === "heavy")) hadLoad = true; }
  const mid = sim.snapshot().plow;
  assert.ok(hadLoad && mid, "关之前铲车载着雪在作业：" + (mid && mid.bladeLoad.toFixed(0)));
  const led0 = sim.ledger();
  assert.equal(sim.configurePlow({ autoClear: false, intervalMin: 1, speed: 1, style: "classic" }), true);
  assert.equal(sim.snapshot().plow, null, "自动铲车离场");
  const led = sim.ledger();
  assert.ok(Math.abs(led.error) <= Math.max(1e-6, led.input * 1e-9), "结算后账本仍闭合：" + led.error.toExponential(2));
  assert.ok(led.pile > led0.pile, "斗里的雪回铺到了面上：" + led0.pile.toFixed(0) + " → " + led.pile.toFixed(0));
  assert.ok(Math.abs((led.pile + led.capLoss - led0.pile - led0.capLoss) - (led0.active - led.active)) < 1e-6, "回铺量＝离场的在途质量");
});

/* ══ 第一轮审查（正确性与账本）回归 ══ */
test("连续载重排水不双计：材料点从车后回到斗前后，排水把已转交铲斗的份额扣回（旧写法钳到 0，多出一份）", () => {
  const m = fakeGpu.loadModules();
  const fx = fakeGpu.makePatchFixture(m);
  const plow = fakeGpu.PLOW();
  assert.equal(fx.manager.maybeActivate(plow), true);
  let bucket = 0, transferred = 0;
  for (let step = 0; step < 30; step++) {   /* 前进：车后的点连续转交铲斗 */
    plow.front += 1.5;
    const v = fx.manager.step(1 / 60, plow);
    if (!v || v.drained) { bucket += v.toBlade; break; }
    bucket += v.toBlade; transferred += v.toBlade;
  }
  assert.ok(transferred > 0, "有质量转交：" + transferred.toFixed(1));
  const advancedBefore = fx.manager._test.patch() ? fx.manager._test.patch().advanced : transferred;
  for (let step = 0; step < 20; step++) {   /* 倒车 40px：这些点又回到了斗前 */
    plow.front -= 2;
    const v = fx.manager.step(1 / 60, plow);
    assert.ok(v && !v.drained, "倒车期间 patch 还在");
    assert.equal(v.toBlade, 0, "回到斗前的点不倒扣（排水时一次结清）");
    bucket += v.toBlade;
  }
  assert.ok(fx.manager._test.patch(), "patch 仍活动");
  const drained = fx.manager._test.drain("plow-gone");
  assert.ok(drained.toBlade < 0, "排水差额为负（把已转交、现在斗前的份额扣回）：" + drained.toBlade.toFixed(1));
  bucket += drained.toBlade;
  assert.ok(Math.abs(bucket) < 1e-9, "铲斗里只剩真正落在铲面背后的质量：" + bucket.toFixed(6));
  assert.ok(Math.abs(transferred + drained.toBlade + drained.lost + fx.state.deposited - 500) < 0.5, "质量去向闭合：" + (transferred + drained.toBlade + drained.lost + fx.state.deposited).toFixed(1));
  void advancedBefore;
});

test("铲面方向不靠速度符号猜：显式方向、停车时保持、−0 都不会把斗前的雪投到铲面另一侧", () => {
  const m = load(["zuMpmCreateSolver"]);
  const run = (setup) => {
    const s = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 64, gravity: 980, groundY: GROUND });
    for (let k = 0; k < 6; k++) s.setParticle(k, 48 + k * 2, 48.75, 0, 0, 1, 0, 1);   /* 铲刃 x＝60 左侧（dir=−1 的斗前） */
    setup(s);
    const pos = new Float64Array(128);
    for (let i = 0; i < 20; i++) { s.stepFixed(1 / 480, 1); s.readPositions(pos); }
    return Array.from({ length: 6 }, (_, k) => pos[k * 2]);
  };
  const still = (xs) => xs.every((x, k) => Math.abs(x - (48 + k * 2)) < 1e-6);
  assert.ok(still(run((s) => s.setBlade(60, TOP, 0, TAN, -1))), "显式 dir=−1、vx=0：斗前的雪不动");
  assert.ok(still(run((s) => { s.setBlade(60, TOP, -90, TAN, -1); s.setBlade(58, TOP, 0, TAN, -1); })), "停下来的那一步保持方向");
  assert.ok(still(run((s) => s.setBlade(60, TOP, -0, TAN, -1))), "vx=−0 不被当成 +1");
  const moved = run((s) => s.setBlade(60, TOP, -90, TAN, -1));
  assert.ok(moved.some((x, k) => x < 48 + k * 2 - 0.3) && moved.every((x, k) => x <= 48 + k * 2 + 0.05), "对照：真往左推时被追上的雪只往左走（20 子步铲刃走了 3.75px，只追上最右两个点）：" + moved.map((x) => x.toFixed(2)).join(","));
  /* 补丁管理器把 plow.dir 传给两侧求解器：dir=−1、vx=0 的那一步不误投。 */
  const mg = fakeGpu.loadModules();
  const fx = mg === null ? null : fakeGpu.makePatchFixture(fakeGpu.loadModules(), { thicknessAt: () => 20 });
  const back = fakeGpu.PLOW({ dir: -1, front: 290, vx: 0, vm: "plowing" });
  assert.equal(fx.manager.maybeActivate(back), true);
  const before = new Float64Array(2048); fx.manager._test.patch().solver.readPositions(before);
  const v = fx.manager.step(1 / 60, back);
  const p = fx.manager._test.patch();
  let maxJump = 0;
  for (let i = 0; i < p.solver.count; i++) maxJump = Math.max(maxJump, Math.abs(p.solver.debugParticle(i)[0] - before[i * 2]));
  assert.ok(v && !v.drained && maxJump < 3, "dir=−1 且 vx=0：材料点没有被整片投到铲面另一侧（最大位移 " + maxJump.toFixed(2) + "px）");
});

test("补丁按 CFL 计划接近实时：默认材料每个物理步推进的时间≥90%×1/60（旧上限 4 子步只有 57%）", () => {
  const m = fakeGpu.loadModules();
  const fx = fakeGpu.makePatchFixture(m);
  const plow = fakeGpu.PLOW();
  fx.manager.maybeActivate(plow);
  let simTime = 0, steps = 0;
  for (let i = 0; i < 20; i++) {
    plow.front += 1;
    const v = fx.manager.step(1 / 60, plow);
    if (!v || v.drained) break;
    const st = fx.manager._test.patch().solver.stats();
    simTime += st.lastDt * st.lastSubsteps; steps++;
  }
  assert.ok(steps >= 10, "跑了一段");
  /* 速度高时 dtMax 再收一点、封顶 8 子步，落在 96% 左右；旧上限 4 子步是 57%。 */
  assert.ok(simTime / steps >= 1 / 60 * 0.9, "平均每个物理步推进 " + (simTime / steps * 1000).toFixed(2) + " ms（目标 16.67，≥90%）");
});

test("倒车方向符号（dir=−1 的路线也成立）：reversing 态车速与行进方向相反，驶离时又同向", () => {
  const sim = duneSim(5236, 16);
  const expect = { 1: { reversing: (p) => p.vx < 0, exiting: (p) => p.vx > 0 }, "-1": { reversing: (p) => p.vx > 0, exiting: (p) => p.vx < 0 } };
  for (let trip = 0; trip < 2; trip++) {
    assert.equal(sim.requestPlow("manual", 0), true);
    const dir = sim.snapshot().plow.dir;
    const seen = { reversing: 0, exiting: 0 };
    for (let i = 0; i < 60 * 40 && sim.snapshot().plow; i++) {
      sim.advance(1 / 60);
      const p = sim.snapshot().plow;
      if (!p) break;
      if (p.vm === "reversing" || p.vm === "exiting") {
        /* 换向头几帧车速过零，只在速率明显时核对方向 */
        if (++seen[p.vm] > 12 && Math.abs(p.vx) > 20) assert.ok(expect[String(dir)][p.vm](p), "第 " + (trip + 1) + " 趟 dir=" + dir + " 的 " + p.vm + " 态速度方向不对：" + p.vx.toFixed(1));
      }
    }
    assert.ok(seen.reversing > 12 && seen.exiting > 12, "两个状态都采到：" + JSON.stringify(seen));
  }
});

function patchMidFlight(sim) {
  assert.equal(sim.requestPlow("manual", 0), true);
  for (let i = 0; i < 60 * 10; i++) {
    sim.advance(1 / 60);
    const p = sim.snapshot().plow, d = sim.debugStats();
    if (p && d.mpmActive && p.bladeLoad > 100 && (p.vm === "plowing" || p.vm === "heavy")) return true;
  }
  return false;
}
test("patch 活动中几何换代：排水的质量并入铲斗／记 retired，账本闭合（此前这几处结算没有测试）", () => {
  const sim = duneSim(5237, 20);
  assert.equal(patchMidFlight(sim), true, "补丁带着质量在活动");
  const before = sim.ledger();
  sim.setGeometry(SURF, { width: W, height: H }, SV);
  for (let i = 0; i < 30; i++) sim.advance(1 / 60);
  const after = sim.ledger();
  assert.equal(sim.drawSnapshot().patch, undefined, "几何换代后旧 patch 已排空");
  assert.ok(Math.abs(after.error) <= Math.max(1e-6, after.input * 1e-9), "换代后账本闭合：" + after.error.toExponential(2));
  const inflight = before.active - (after.active - (after.input - before.input));
  void inflight;
  assert.ok(Math.abs((after.retireLoss - before.retireLoss) + (after.capLoss - before.capLoss)) <= Math.max(1e-6, before.active) + 1e-6, "没有凭空多出的离场量");
});

test("patch 活动中 preRoll／resetScene：在途质量各归其桶，账本闭合", () => {
  const a = duneSim(5238, 20);
  assert.equal(patchMidFlight(a), true);
  const b0 = a.ledger();
  a.preRoll(60);
  const b1 = a.ledger();
  assert.ok(Math.abs(b1.error) <= Math.max(1e-6, b1.input * 0.005), "preRoll 后账本闭合（输入含预滚降雪）：" + Math.abs(b1.error / b1.input).toExponential(2));
  assert.equal(a.drawSnapshot().patch, undefined, "preRoll 后 patch 不在");
  void b0;
  const c = duneSim(5239, 20);
  assert.equal(patchMidFlight(c), true);
  c.resetScene();
  for (let i = 0; i < 5; i++) c.advance(1 / 60);
  const c1 = c.ledger();
  assert.ok(Math.abs(c1.error) <= Math.max(1e-6, c1.input * 1e-9), "resetScene 后账本闭合：" + c1.error.toExponential(2));
  assert.equal(c.drawSnapshot().patch, undefined, "resetScene 后 patch 不在");
});
