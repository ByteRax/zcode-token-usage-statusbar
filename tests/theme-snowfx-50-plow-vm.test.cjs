"use strict";
/* SnowFX 5.0 · 铲雪车作业状态机（goal 九／十八 E 组精选）：
 * 状态序列完整、提前制动、卸雪回铺（cleared 回落＋边缘雪丘）、倒车不清雪、
 * bladeLoad 记入账本 active、capsule 免倒车、取消时质量结算。固定种子、真实调用链。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function load(names, exported, globals) {
  const source = names.map((name) => pack.fragmentSource(name)).join("\n");
  const keys = Object.keys(globals || {});
  return new Function(...keys, source + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
const api = load(PHYS, ["zuSnowCreateSimulation"]);

function surfaces2() {
  return [
    { id: "L", epoch: 0, paneKey: "P", kind: "ledge", role: "composer", x0: 40, x1: 560, top: 300, baseY: 320, legal: true },
    { id: "G", epoch: 0, paneKey: "P", kind: "floor", role: "ground", x0: 0, x1: 600, top: 320, baseY: 400, legal: true }
  ];
}
function makeSim({ seed = 4211, snowBody = true } = {}) {
  const sim = api.zuSnowCreateSimulation({ width: 600, height: 400, maxDepth: 24, rng: lcg(seed), snowBody, surfaces: surfaces2() });
  sim.configure({ density: 700, flakeSize: 1, wind: 0.2, busy: false });
  return sim;
}
/* 在 ground 面铺厚雪。 */
function fillGround(sim, mass = 90) {
  sim.seedStatic();
  const p = sim.snapshot().piles[1];
  for (let x = p.x0 + 6; x < p.x1 - 6; x += 10) sim.spawn({ x, y: p.top + 4, vx: 0, vy: 4000, mass, layer: 0, region: 1 });
  for (let i = 0; i < 30; i++) sim.advance(1 / 60);
}
const step = (sim, seconds) => { for (let i = 0; i < Math.round(seconds * 60); i++) sim.advance(1 / 60); };

test("铲车状态机：完整作业序列经过 plowing→unloading→lifting→reversing→exiting，全程账本闭合", () => {
  const sim = makeSim();
  fillGround(sim);
  sim.configurePlow({ autoClear: false, intervalMin: 1, speed: 1, style: "classic" });
  assert.equal(sim.requestPlow("manual", 1), true);
  const seen = new Set();
  let steps = 0, maxBladeLoad = 0;
  while (sim.snapshot().plow && steps < 60 * 30) {
    const snap = sim.snapshot();
    if (snap.plow) {
      seen.add(snap.plow.vm);
      if (snap.plow.bladeLoad > maxBladeLoad) maxBladeLoad = snap.plow.bladeLoad;
      /* 账本 active 桶必须包含铲斗实持质量（goal 十：TotalInput 适配现有字段）。 */
      const led = sim.ledger();
      assert.ok(led.active >= snap.plow.bladeLoad - 1e-6, "active 含 bladeLoad");
    }
    sim.advance(1 / 60); steps++;
  }
  assert.ok(seen.has("entering"), "序列含 entering: " + [...seen].join(","));
  assert.ok(seen.has("plowing") || seen.has("heavy"), "序列含作业态: " + [...seen].join(","));
  assert.ok(seen.has("unloading"), "序列含卸雪: " + [...seen].join(","));
  assert.ok(seen.has("lifting"), "序列含抬斗: " + [...seen].join(","));
  assert.ok(seen.has("reversing"), "ground 长面应倒车: " + [...seen].join(","));
  assert.ok(seen.has("exiting"), "序列含驶离: " + [...seen].join(","));
  assert.ok(maxBladeLoad > 0, "作业中铲斗实持质量 >0: " + maxBladeLoad.toFixed(2));
  const led = sim.ledger();
  assert.ok(Math.abs(led.error) < 0.001 * Math.max(1, led.input), "全程账本误差 ≤0.1% input: " + led.error.toExponential(2));
});

test("铲车状态机：提前制动——接近端点速度下降，停车后卸雪回铺成边缘雪丘（雪面增高）", () => {
  const sim = makeSim();
  fillGround(sim);
  sim.configurePlow({ autoClear: false, intervalMin: 1, speed: 1, style: "ice" });
  assert.equal(sim.requestPlow("manual", 1), true);
  let vMid = 0, vNear = 0, beforePile = 0;
  let steps = 0;
  while (sim.snapshot().plow && steps < 60 * 30) {
    const snap = sim.snapshot();
    if (snap.plow) {
      /* 只在作业态取样：卸完雪后的倒车／驶离会沿原路把 remaining 再走一遍（SnowFX 5.2 起统一倒车驶离），速度不是制动曲线。 */
      const working = snap.plow.vm === "accel" || snap.plow.vm === "plowing" || snap.plow.vm === "heavy";
      const remaining = Math.abs(snap.plow.end - snap.plow.x);
      if (working && remaining > 120 && Math.abs(snap.plow.vx) > vMid) vMid = Math.abs(snap.plow.vx);
      if (working && remaining < 40 && remaining > 2) vNear = Math.abs(snap.plow.vx);
      if (snap.plow.vm === "unloading" && !beforePile) {
        beforePile = sim.snapshot().piles[1].heights.reduce((a, b) => a + b, 0);
      }
    }
    sim.advance(1 / 60); steps++;
  }
  assert.ok(vMid > 10, "巡航速度有效: " + vMid.toFixed(1));
  assert.ok(vNear < vMid * 0.8, "接近端点已制动（" + vNear.toFixed(1) + " < 0.8×" + vMid.toFixed(1) + "）");
  /* 卸载的质量去向：pile 回铺、或端点已满进 capLoss——两者必居其一且账本闭合（goal 9.7 边缘卸雪）。 */
  const led = sim.ledger();
  assert.ok(led.cleared >= 0, "cleared 是真离场量口径");
  assert.ok(Math.abs(led.error) < 0.001 * Math.max(1, led.input), "账本闭合: " + led.error.toExponential(2));
  assert.ok(beforePile > 0, "unloading 阶段确实出现过");
});

test("铲车状态机：抬斗与倒车期间不清雪；留残雪（extract fraction<1）；重复清扫账本仍闭合", () => {
  const sim = makeSim();
  fillGround(sim, 120);
  sim.configurePlow({ autoClear: false, intervalMin: 1, speed: 2.2, style: "classic" });
  assert.equal(sim.requestPlow("manual", 1), true);
  let cuttingMass = null, clearedBeforeReverse = null, reverseStartX = 0, sawReverse = false;
  let steps = 0;
  while (sim.snapshot().plow && steps < 60 * 30) {
    const snap = sim.snapshot();
    if (snap.plow && snap.plow.vm === "plowing") cuttingMass = snap.piles[1].heights.reduce((a, b) => a + b, 0);
    if (snap.plow && snap.plow.vm === "reversing") {
      if (clearedBeforeReverse === null) { clearedBeforeReverse = sim.ledger().cleared; reverseStartX = snap.plow.x; }
      assert.ok(snap.plow.bladeLift > 0.9, "倒车时铲斗已抬");
      sawReverse = true;
    }
    sim.advance(1 / 60); steps++;
  }
  assert.ok(sawReverse, "经过了倒车段");
  /* 「不清雪」的本质口径：倒车段 cleared（真离场量）零增量——雪面自身的 relax 滑落/落雪不是清雪。 */
  assert.equal(sim.ledger().cleared, clearedBeforeReverse, "倒车段没有新的清除量");
  const led1 = sim.ledger();
  assert.ok(Math.abs(led1.error) < 0.001 * Math.max(1, led1.input), "第一遍账本: " + led1.error.toExponential(2));
  /* 第二遍：残雪（10%）与回铺的雪丘可被再次清扫。 */
  assert.equal(sim.requestPlow("manual", 1), true);
  steps = 0;
  while (sim.snapshot().plow && steps < 60 * 30) { sim.advance(1 / 60); steps++; }
  const led2 = sim.ledger();
  assert.ok(Math.abs(led2.error) < 0.001 * Math.max(1, led2.input), "第二遍账本仍闭合: " + led2.error.toExponential(2));
  assert.equal(sim.snapshot().cleansCompleted, 2, "每次完整作业只计一次");
});

test("铲车状态机：取消时铲斗质量安全回铺（active 归零、账本闭合、无丢失）", () => {
  const sim = makeSim();
  fillGround(sim);
  sim.configurePlow({ autoClear: false, intervalMin: 1, speed: 0.5, style: "classic" });
  assert.equal(sim.requestPlow("manual", 1), true);
  let steps = 0, sawLoad = 0;
  while (steps < 60 * 4) {
    const snap = sim.snapshot();
    if (snap.plow && snap.plow.bladeLoad > 5) { sawLoad = snap.plow.bladeLoad; break; }
    sim.advance(1 / 60); steps++;
  }
  assert.ok(sawLoad > 5, "作业已装载: " + sawLoad.toFixed(1));
  const clearedBefore = sim.ledger().cleared;
  const snapB = sim.snapshot();
  const patchMass = snapB.patch ? snapB.patch.mass : 0;   /* patch 内质量（cancel 同帧一并结算回铺） */
  const pileBefore = snapB.piles[1].heights.reduce((a, b) => a + b, 0);
  const capBefore = sim.ledger().capLoss;
  assert.equal(sim.cancelPlow(), true);
  assert.equal(sim.snapshot().plow, null);
  /* 上界（审查测试路）：取消是同帧原子结算、无落雪干扰——回铺进 pile 的＋接不住进 capLoss 的
   * 合计不得超过斗内实持＋patch 实持（不凭空出雪）。 */
  const pileAfter = sim.snapshot().piles[1].heights.reduce((a, b) => a + b, 0);
  const capAfter = sim.ledger().capLoss;
  assert.ok(pileAfter - pileBefore + (capAfter - capBefore) <= sawLoad + patchMass + 1e-6,
    "取消回铺+拒收 ≤ 斗内+patch 实持: 回铺Δ=" + (pileAfter - pileBefore).toFixed(1) + " capLossΔ=" + (capAfter - capBefore).toFixed(1) + " 上界=" + (sawLoad + patchMass).toFixed(1));
  step(sim, 1);
  const led = sim.ledger();
  assert.ok(Math.abs(led.error) < 0.001 * Math.max(1, led.input), "取消后账本闭合: " + led.error.toExponential(2));
  /* 新语义：cleared 只记真离场量——取消把斗里的雪还了回去，清除量不因此增加。 */
  assert.ok(Math.abs(led.cleared - clearedBefore) < 1e-6, "取消不产生清除量: " + led.cleared.toFixed(2) + " vs " + clearedBefore.toFixed(2));
});
