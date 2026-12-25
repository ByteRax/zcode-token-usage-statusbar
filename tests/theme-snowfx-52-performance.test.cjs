"use strict";
/* SnowFX 5.2 · 性能与资源（第十五节）：CPU 求解步耗时、连续雪浪轮廓的逐帧成本、视图对象零分配、
 * 远端挡墙给 relax 增加的开销、补丁反复激活/排水不积累资源。
 * 阈值按本机实测留 ≥3 倍余量（Node 26 / Apple Silicon）；这是回归保险丝，不是真机性能结论——
 * 真实设备上的 GPU 步耗时见 evidence/snowfx52/real-gpu（那里是实测，不在这里虚构）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");

const PHYS = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
function load(names, exported) {
  return new Function("ZU_TOKENS", names.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(pack.PACK_TOKENS);
}
const pct = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))];
const timed = (n, fn) => { const t = []; for (let i = 0; i < n; i++) { const t0 = process.hrtime.bigint(); fn(i); t.push(Number(process.hrtime.bigint() - t0) / 1e6); } return t.sort((x, y) => x - y); };

test("CPU 求解步：1024 点（上限）按生产子步上限 8，p50 远低于 AUTO 交棒线 4ms；耗时随点数线性增长", () => {
  const m = fakeGpu.loadModules();
  const s = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 1024, gravity: 980, groundY: 50 });
  for (let k = 0; k < 1024; k++) s.setParticle(k, 8 + (k % 32) * 2.8, 48 - Math.floor(k / 32) * 1.2, 0, 0, 1, k & 1, 1);
  s.setBlade(20, 24, 90, 0.58);
  for (let i = 0; i < 40; i++) s.stepPlan(s.suggestDt(1 / 60, 4).dt, 4);   /* 预热 */
  /* 生产口径：CFL 计划、子步上限 8（18 的 ZU_MPM_PATCH_SUBSTEPS）。第三轮审查：并行跑十几个文件时 p95 会冲到 5–6ms
   * （单跑 0.9ms），计时断言只做保险丝——p50 低于 AUTO 交棒线 4ms，p95 放到 15ms；真正的判据是「耗时随点数线性增长」。 */
  const t = timed(200, () => { const plan = s.suggestDt(1 / 60, 8); s.stepPlan(plan.dt, plan.substeps); });
  assert.ok(pct(t, 0.5) < 4, "1024 点 p50 < 4ms（AUTO 把 patch 交给 GPU 的门槛）：" + pct(t, 0.5).toFixed(3));
  assert.ok(pct(t, 0.95) < 15, "1024 点 p95 < 15ms（保险丝）：" + pct(t, 0.95).toFixed(3));
  const small = m.zuMpmCreateSolver({ gridW: 48, gridH: 24, dx: 2.5, capacity: 128, gravity: 980, groundY: 50 });
  for (let k = 0; k < 128; k++) small.setParticle(k, 8 + (k % 16) * 4, 48 - Math.floor(k / 16) * 2.4, 0, 0, 1, 0, 1);
  for (let i = 0; i < 40; i++) small.stepPlan(small.suggestDt(1 / 60, 8).dt, 8);
  const t2 = timed(200, () => { const plan = small.suggestDt(1 / 60, 8); small.stepPlan(plan.dt, plan.substeps); });
  assert.ok(pct(t2, 0.5) * 3 < pct(t, 0.5), "耗时随点数增长（1024 点至少是 128 点的 3 倍）：" + pct(t, 0.5).toFixed(3) + " vs " + pct(t2, 0.5).toFixed(3));
  assert.ok(pct(t2, 0.5) < 1, "128 点 p50 < 1ms：" + pct(t2, 0.5).toFixed(3));
});

test("连续雪浪轮廓：1024 点的几何＋路径＋配色合计 <0.25ms/帧，且复用同一个输出对象（不逐帧分配）", () => {
  const d = load(["39-snow-display"], ["raxSnowWaveOutline", "raxSnowWavePath", "raxSnowWavePaint"]);
  const pos = new Float32Array(2048), mass = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) { pos[i * 2] = (i * 7.3) % 96; pos[i * 2 + 1] = 10 + (i * 3.1) % 38; mass[i] = 9; }
  const patch = { x0: 100, x1: 196, floorY: 200, patchHeight: 50, dir: 1, count: 1024, positions: pos, masses: mass, bladeX: NaN };
  const rec = { moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {} };
  const first = d.raxSnowWaveOutline(patch);
  for (let i = 0; i < 50; i++) { d.raxSnowWavePath(rec, d.raxSnowWaveOutline(patch), 0); d.raxSnowWavePaint(first, false); }
  const t = timed(2000, () => { const w = d.raxSnowWaveOutline(patch); d.raxSnowWavePath(rec, w, 0); d.raxSnowWavePaint(w, false); });
  assert.ok(pct(t, 0.95) < 0.25, "1024 点轮廓＋路径＋配色 p95 < 0.25ms：" + pct(t, 0.95).toFixed(4));
  assert.equal(d.raxSnowWaveOutline(patch), first, "输出对象复用");
  assert.equal(first.n, 20, "96px 窗口＝20 个 5px 列（列数固定，不随点数增长）");
});

test("patch 视图零分配：连续 200 步视图对象与 CPU 位置缓冲是同一份；统计与计数不随步数增长", () => {
  const m = fakeGpu.loadModules();
  const fx = fakeGpu.makePatchFixture(m);
  const plow = fakeGpu.PLOW();
  assert.equal(fx.manager.maybeActivate(plow), true);
  let v0 = null, p0 = null, massBuf = null;
  for (let step = 0; step < 60; step++) {
    plow.front += 1.0;
    const v = fx.manager.step(1 / 60, plow);
    if (!v || v.drained) break;
    if (!v0) { v0 = v; p0 = v.positions; massBuf = v.masses; continue; }
    assert.equal(v, v0, "视图对象复用");
    assert.equal(v.positions, p0, "CPU 位置缓冲复用");
    assert.equal(v.masses, massBuf, "质量缓冲复用");
  }
  const st = fx.manager.stats();
  assert.ok(Object.keys(st).length <= 24 && !Array.isArray(st.modes), "统计是固定形状的小对象");
  fx.manager.forceDrain();   /* 上面那趟还在活动的补丁先排掉 */
  /* 反复激活／排水 60 次：管理器不保留任何 patch 引用。 */
  let activations = 0;
  for (let k = 0; k < 60; k++) {
    const p = fakeGpu.PLOW({ front: 200 });
    if (fx.manager.maybeActivate(p)) { activations++; fx.manager._test.drain("timeout"); }
    assert.equal(fx.manager._test.patch(), null, "排水后不保留 patch");
    assert.equal(fx.manager.totalMass, 0, "排水后 active 质量为 0");
  }
  assert.ok(activations >= 50, "反复激活成功：" + activations);
});

test("远端挡墙不拖慢 relax：带墙与不带墙的耗时在同量级", () => {
  const api = load(PHYS, ["zuSnowCreatePile"]);
  const mk = () => { const pile = api.zuSnowCreatePile({ id: "p", epoch: 1, x0: 0, x1: 600, baseY: 100, legal: true, role: "ground" }, 44, 200, true);
    for (let x = 2; x < 598; x += 1) pile.deposit(x, 60); return pile; };
  const a = mk(), b = mk();
  const wake = (pile) => pile.extract(300, 303, 0.05);
  wake(a); wake(b);
  /* 每轮先叫醒（没有搬运时 relax 休眠），两侧做同样的全表扫描，只差一道墙的判定。
   * 两边交替计时、各取最快的一次：先后各量一段的话，机器满载时两段会落在不同的机器状态上
   * （12-23 并行跑时实测 p50 0.0031 vs 0.0202 ms，单跑稳定通过）。 */
  const t1 = [], t2 = [];
  for (let i = 0; i < 400; i++) {
    let t0 = process.hrtime.bigint(); wake(a); a.relax(); t1.push(Number(process.hrtime.bigint() - t0) / 1e6);
    t0 = process.hrtime.bigint(); wake(b); b.relax(undefined, 300); t2.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  assert.ok(Math.min(...t2) < Math.min(...t1) * 2 + 0.01, "带墙 relax 最快 " + Math.min(...t2).toFixed(4) + "ms vs 不带墙 " + Math.min(...t1).toFixed(4) + "ms");
});
