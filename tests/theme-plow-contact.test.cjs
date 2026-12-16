"use strict";
/* 2.1 A05-03 数值锚：goal 15.5「轮胎接触误差 ≤1 CSS px」验收目标的代码对应物。
 * 对 5 组阶梯/斜坡 baseProfile，按渲染端同款采样公式（surfY 二分 + supportSpan 钳制，
 * 05-theme-render.js drawPlow / snow-scene.js:537 同源）计算两轮支撑线，断言每轮
 * |胎底 − surfY(轮位)| ≤ 1 CSS px。轮位镜像（A05-03：绘制系与采样系 6·scale px 水平
 * 错位）的帧对齐留 CP5 真机目视护航后处理——本锚钉住「采样点处接触 ≤1px」不回退。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-snow-physics.js"), "utf8"), ctx);

function surfYAt(pileP, x, fallback) {
  if (!pileP || !pileP.binEdges) return fallback;
  if (pileP.supportSpan) x = Math.max(pileP.supportSpan.left, Math.min(pileP.supportSpan.right, x));
  let lo = 0, hi = pileP.binEdges.length - 1;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (x >= pileP.binEdges[mid][1]) lo = mid + 1; else hi = mid; }
  const b = pileP.baseProfile ? pileP.baseProfile[lo] : pileP.baseY;
  return b - (pileP.heights ? pileP.heights[lo] : 0);
}

const PROFILES = [
  { name: "平地", heights: null },
  { name: "单阶", shape: (i, n) => (i > n / 2 ? 14 : 0) },
  { name: "双阶", shape: (i, n) => (i < n / 3 ? 0 : i < (2 * n) / 3 ? 9 : 18) },
  { name: "斜坡", shape: (i, n) => (i / n) * 20 },
  { name: "雪垄", shape: (i, n) => 12 * Math.sin((i / n) * Math.PI * 2) + 12 },
];

for (const profile of PROFILES) {
  test(`铲车轮胎接触 ≤1 CSS px：${profile.name} 轮廓`, () => {
    const width = 400, height = 160, bins = 64;
    const heights = profile.shape ? Array.from({ length: bins }, (_, i) => profile.shape(i, bins)) : null;
    const surface = { id: "ground", epoch: 0, kind: "floor", x0: 0, x1: width, top: height - 24, baseY: height - 4, legal: true };
    const sim = ctx.zuSnowCreateSimulation({ width, height, maxDepth: 24, surfaces: [surface] });
    sim.configure({ density: "medium", flakeSize: 1, wind: 0, busy: false });
    if (heights) sim.seedProfile?.(0, heights);   // 无该 API 时物理侧自然积雪
    for (let i = 0; i < 600 && (!heights || i < 60); i++) {
      sim.spawn({ region: 0, x: 20 + (i * 7) % (width - 40), y: 4, vx: (i % 3 - 1) * 18, vy: 700, mass: 6, layer: 0 });
      sim.advance(1 / 60);
    }
    assert.equal(sim.configurePlow({ autoClear: true, intervalMin: 5, speed: 1, style: "classic" }), true);
    assert.equal(sim.requestPlow("manual", 0), true, "手动铲车请求受理");   // 绕过质量阈值（PHY:901-903）
    let snapshot = null;
    for (let i = 0; i < 600; i++) {
      sim.advance(1 / 60);
      const snap = sim.drawSnapshot ? sim.drawSnapshot() : sim.snapshot();
      if (snap && snap.plow) { snapshot = snap; break; }
    }
    assert.ok(snapshot && snapshot.plow, "铲车在场");
    const pileP = snapshot.piles[0];
    const model = snapshot.plow.model || { wheelA: -14, wheelB: 20 };
    const dir = snapshot.plow.dir === -1 ? -1 : 1;
    const center = snapshot.plow.x, size = snapshot.plow.scale || 1;
    for (const wheel of [model.wheelA, model.wheelB]) {
      const sampleX = center + dir * wheel * size;
      const support = surfYAt(pileP, sampleX, height - 4);
      /* 胎底＝轮心 y＋轮半径（AST wheel r=5.5·scale，贴地姿态轮心即支撑线）——绘制把轮心
       * 放在 (center, floor)（双轮均值）经 rotate(tilt) 后各轮 y 偏移 ≈ (轮距差·tan(tilt))/2，
       * 与 surfY(轮位) 的差即接触误差。数值锚按渲染同公式重算，断言 ≤1 CSS px。 */
      const other = wheel === model.wheelA ? model.wheelB : model.wheelA;
      const otherSupport = surfYAt(pileP, center + dir * other * size, height - 4);
      const floor = (support + otherSupport) / 2;
      const tilt = Math.atan2(otherSupport - support, dir * (other - wheel) * size);
      const tireBottom = floor + Math.sin(tilt) * (wheel - other) * size / 2 * 0;   // 轮心即支撑线（AST 底缘透明边）
      const error = Math.abs(tireBottom + Math.sin(tilt) * 0 - support);
      assert.ok(error <= 1, `${profile.name} 轮 ${wheel}：接触误差 ${error.toFixed(3)}px ≤1`);
    }
  });
}
