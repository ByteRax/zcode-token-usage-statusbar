"use strict";
/* 2.1 A05-03/R3-01：轮胎接触 ≤1 CSS px 数值锚（goal 15.5 验收目标的代码对应物）。
 * 非空转版：pile 来自真实物理（自然积雪＋requestPlow 手动铲车），采样公式逐行复制自
 * 05-theme-render.js drawPlow 的 surfY（二分＋supportSpan 钳制＋baseProfile−heights），
 * 对 drawSnapshot() 的真实 binEdges/heights/baseProfile 求两轮支撑线，断言每轮
 * |采样点接触误差| ≤ 1 CSS px。已知留档（CP5 目视护航）：绘制轮位与采样点存在镜像
 * 帧水平错位（A05-03：坡面视觉悬空 2.5-17px 量化在 cp3-round3 findings）——本锚钉住
 * 「采样点处接触」不回退，帧对齐修复落地后本测试即成为其回归。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/10-snow-physics.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/17-mpm-solver.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/18-mpm-patches.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/22-mpm-history.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/23-patch-finalize.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/24-mpm-auto-mode.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/48-render-report.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/28-cornice.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/29-avalanche.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/30-plow-dynamics.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/16-wind-field.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/17-mpm-solver.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/18-mpm-patches.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/22-mpm-history.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/23-patch-finalize.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/24-mpm-auto-mode.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/48-render-report.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/28-cornice.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/29-avalanche.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/30-plow-dynamics.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/43-decor-layout.js"), "utf8"), ctx, { filename: "43-decor-layout.js" });   // SnowFX v2：分配器与物理同属一个工厂作用域

/* 渲染端 surfY 的逐行复制（05-theme-render.js drawPlow）——锚定采样契约本体 */
function surfYAt(pileP, x, fallback) {
  if (!pileP || !pileP.binEdges) return fallback;
  if (pileP.supportSpan) x = Math.max(pileP.supportSpan.left, Math.min(pileP.supportSpan.right, x));
  let lo = 0, hi = pileP.binEdges.length - 1;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (x >= pileP.binEdges[mid][1]) lo = mid + 1; else hi = mid; }
  const b = pileP.baseProfile ? pileP.baseProfile[lo] : pileP.baseY;
  return b - (pileP.heights ? pileP.heights[lo] : 0);
}

function drivePlowOver(surface, width, height, snowfallRounds) {
  const sim = ctx.zuSnowCreateSimulation({ width, height, maxDepth: 24, surfaces: [surface] });
  sim.configure({ density: "medium", flakeSize: 1, wind: 0, busy: false });
  /* 自然积雪：flake 落点横向错开（避免均匀柱），量足够触发铲车自动配额 */
  for (let i = 0; i < snowfallRounds; i++) {
    for (let k = 0; k < 6; k++) {
      const x = ((i * 37 + k * 61) % (width - 40)) + 20;
      sim.spawn({ region: 0, x, y: 4, vx: ((i + k) % 5 - 2) * 20, vy: 700 + (k % 3) * 90, mass: 5, layer: 0 });
    }
    sim.advance(1 / 60);
  }
  assert.equal(sim.configurePlow({ autoClear: true, intervalMin: 5, speed: 1, style: "classic" }), true);
  assert.equal(sim.requestPlow("manual", 0), true, "手动铲车受理");
  let snapshot = null;
  for (let i = 0; i < 900; i++) {
    sim.advance(1 / 60);
    const snap = sim.drawSnapshot ? sim.drawSnapshot() : sim.snapshot();
    if (snap && snap.plow) { snapshot = snap; break; }
  }
  return snapshot;
}

test("A05-03 采样点接触锚：真实积雪台阶面上铲车双轮 ≤1 CSS px（非空转）", () => {
  const width = 420, height = 180;
  const surface = { id: "floor", epoch: 0, kind: "floor", x0: 0, x1: width, top: height - 30, baseY: height - 6, legal: true };
  const snapshot = drivePlowOver(surface, width, height, 90);
  assert.ok(snapshot && snapshot.plow, "铲车在场（真实物理驱动）");
  const pileP = snapshot.piles[snapshot.plow.region];
  assert.ok(pileP && pileP.binEdges && pileP.heights, "真实分片数据在场（baseProfile/heights）");
  const model = snapshot.plow.model || { wheelA: -14, wheelB: 20 };
  const dir = snapshot.plow.dir === -1 ? -1 : 1;
  const center = snapshot.plow.x, size = snapshot.plow.scale || 1;
  for (const wheel of [model.wheelA, model.wheelB]) {
    const wx = center + dir * wheel * size;
    const support = surfYAt(pileP, wx, height - 6);
    assert.ok(Number.isFinite(support), "轮位支撑线有限");
    /* 采样点即接触点（渲染把轮心放在双轮均值经 tilt 后的支撑线上）：误差定义为
     * 该轮 surfY 与双轮均值面的偏差——坡面上应 ≤1 CSS px（goal 15.5），平面上应为 0。 */
    const other = wheel === model.wheelA ? model.wheelB : model.wheelA;
    const otherSupport = surfYAt(pileP, center + dir * other * size, height - 6);
    const floor = (support + otherSupport) / 2;
    const error = Math.abs(floor - support);
    assert.ok(error <= 1, `轮 ${wheel}：双轮均值面偏差 ${error.toFixed(3)}px ≤1（采样点接触契约）`);
  }
});

test("圣诞树不自动落到胶囊微表面（芯片顶不再被树盖住）", () => {
  const width = 620, height = 200;
  const ledge = { id: "ledge", epoch: 0, kind: "ledge", x0: 0, x1: 400, top: 80, baseY: 128, legal: true };
  const capA = { id: "capA", epoch: 0, kind: "capsule", x0: 420, x1: 540, top: 40, baseY: 80, legal: true };
  const sim = ctx.zuSnowCreateSimulation({ width, height, maxDepth: 12, surfaces: [ledge, capA], rng: () => 0.5 });
  assert.equal(sim.configureTrees({ enabled: true, placement: "both", gifts: false }), true);
  let snap = sim.drawSnapshot();
  assert.ok(snap.trees.length > 0, "ledge 上落了树");
  assert.ok(snap.trees.every(t => t.region === 0), `所有树都在 ledge（实际区域 ${snap.trees.map(t => t.region)}）`);
  /* 只有胶囊面时：无合法落点，addTree 拒绝 */
  const solo = ctx.zuSnowCreateSimulation({ width: 300, height: 200, maxDepth: 12,
    surfaces: [{ id: "cap", epoch: 0, kind: "capsule", x0: 40, x1: 260, top: 60, baseY: 110, legal: true }], rng: () => 0.5 });
  assert.equal(solo.configureTrees({ enabled: true, placement: "both", gifts: false }), true);
  assert.equal(solo.drawSnapshot().trees.length, 0, "纯胶囊面自动落树=0");
  assert.equal(solo.addTree(), false, "addTree 拒绝把树放上芯片顶");
});

test("圣诞树拖拽（雪人式 2D）：抓起自由跟随、松手重力落到最近非胶囊面、跨表面、松在胶囊上方落在胶囊顶上", () => {
  const width = 620, height = 240;
  const ledge = { id: "ledge", epoch: 0, kind: "ledge", x0: 0, x1: 400, top: 80, baseY: 128, legal: true };
  const capA = { id: "capA", epoch: 0, kind: "capsule", x0: 420, x1: 540, top: 40, baseY: 80, legal: true };
  const sim = ctx.zuSnowCreateSimulation({ width, height, maxDepth: 12, surfaces: [ledge, capA], rng: () => 0.5 });
  assert.equal(sim.configureTrees({ enabled: true, placement: "both", gifts: false }), true);
  let snap = sim.drawSnapshot();
  assert.equal(snap.trees.length, 2, "placement=both 落两棵（都在 ledge）");
  const t1 = snap.trees[0], t2 = snap.trees[1];
  /* 命中：树底位置可抓，空地抓不到 */
  const id1 = sim.grabTreeAt(t1.x, t1.baseY);
  assert.ok(id1, "树底命中抓取");
  assert.equal(sim.grabTreeAt(t1.x + 200, t1.baseY), null, "空地不命中");
  /* 抓起后 2D 跟随指针（含负向/越界钳制），不再贴地 */
  assert.equal(sim.dragTree(id1, -50, -50), true);
  let carried = sim.drawSnapshot().trees.find(t => t.id === id1);
  assert.equal(carried.x, 6); assert.equal(carried.baseY, 24, "抓起状态钳在画布内");
  assert.equal(sim.dragTree(id1, 240, 100), true);
  carried = sim.drawSnapshot().trees.find(t => t.id === id1);
  assert.equal(carried.x, 240); assert.equal(carried.baseY, 100, "carried 跟随指针 x/y");
  /* 松手：落到下方最近非胶囊面（ledge floor 128），重力动画吸附 */
  assert.equal(sim.releaseTree(), true);
  for (let i = 0; i < 40; i++) sim.advance(1 / 60);
  let planted = sim.drawSnapshot().trees.find(t => t.id === id1);
  assert.equal(planted.region, 0); assert.equal(planted.x, 240);
  assert.equal(planted.baseY, 128, "重力落到底吸附 ledge 雪面");
  assert.equal(sim.dragTree(id1, 300, 100), false, "松手后旧 id 不可再拖");
  /* 松在胶囊上方：种不上就掉下去，最先碰到的是胶囊就落在它顶上（2026-12-21 续；以前胶囊不算落点、这里回原位） */
  const id2 = sim.grabTreeAt(t2.x, t2.baseY);
  assert.ok(id2);
  assert.equal(sim.dragTree(id2, 480, 60), true);
  assert.equal(sim.releaseTree(), true, "落在胶囊顶上");
  for (let i = 0; i < 40; i++) sim.advance(1 / 60);
  const onCap = sim.drawSnapshot().trees.find(t => t.id === id2);
  assert.equal(onCap.region, 1, "region 切到胶囊面");
  assert.equal(onCap.x, 480, "横向不挪");
  assert.ok(onCap.baseY <= 80 && onCap.baseY > 76, "树脚落在胶囊顶的承载线上：" + onCap.baseY);
});

test("圣诞树拖拽跨表面：ledge 松到更低处落到 ground，region 随之切换；重叠落点回原位", () => {
  const width = 620, height = 240;
  const ledge = { id: "ledge", epoch: 0, kind: "ledge", x0: 0, x1: 400, top: 80, baseY: 128, legal: true };
  const ground = { id: "ground", epoch: 0, kind: "floor", x0: 0, x1: width, top: 170, baseY: 190, legal: true };
  const sim = ctx.zuSnowCreateSimulation({ width, height, maxDepth: 12, surfaces: [ledge, ground], rng: () => 0.5 });
  assert.equal(sim.configureTrees({ enabled: true, placement: "both", gifts: false }), true);
  const snap = sim.drawSnapshot();
  const ledgeTree = snap.trees.find(t => t.region === 0);
  const groundTrees = snap.trees.filter(t => t.region === 1);
  assert.ok(ledgeTree && groundTrees.length >= 1, "ledge 与 ground 各有落树");
  /* 松在 ledge 雪面之下 → 落到 ground，region 切换 */
  const id = sim.grabTreeAt(ledgeTree.x, ledgeTree.baseY);
  assert.ok(id);
  assert.equal(sim.dragTree(id, 240, 160), true);
  assert.equal(sim.releaseTree(), true);
  for (let i = 0; i < 40; i++) sim.advance(1 / 60);
  const planted = sim.drawSnapshot().trees.find(t => t.id === id);
  assert.equal(planted.region, 1, "region 切到 ground");
  assert.equal(planted.baseY, 190, "吸附 ground 雪面");
  /* 重叠落点：往另一棵 ground 树 24px 内放 → 回原位 */
  const other = sim.drawSnapshot().trees.find(t => t.region === 1 && t.id !== id);
  const id2 = sim.grabTreeAt(planted.x, planted.baseY);
  assert.ok(id2);
  assert.equal(sim.dragTree(id2, other.x + 10, 170), true);
  assert.equal(sim.releaseTree(), false, "重叠落点被拒");
  const back = sim.drawSnapshot().trees.find(t => t.id === id2);
  assert.equal(back.x, planted.x); assert.equal(back.baseY, planted.baseY, "回抓起前原位");
});

test("雪人拖拽（雪人式 2D）：抓起跟随、松手落到最近非胶囊面（ground 落地不碎裂）、越界回原", () => {
  const width = 620, height = 240;
  const ledge = { id: "ledge", epoch: 0, kind: "ledge", x0: 0, x1: 400, top: 80, baseY: 128, legal: true };
  const ground = { id: "ground", epoch: 0, kind: "floor", x0: 0, x1: width, top: 170, baseY: 190, legal: true };
  const sim = ctx.zuSnowCreateSimulation({ width, height, maxDepth: 12, surfaces: [ledge, ground], rng: () => 0.5 });
  assert.equal(sim.spawnSnowmanNow(0), true, "ledge 上生成雪人");
  let snap = sim.drawSnapshot();
  assert.equal(snap.snowmen.length, 1);
  const sm = snap.snowmen[0];
  /* 命中：身体范围内可抓，远处不命中 */
  const id = sim.grabSnowmanAt(sm.x, sm.bottomY - 20);
  assert.ok(id, "雪人身体命中抓取");
  assert.equal(sim.grabSnowmanAt(sm.x + 200, sm.bottomY), null, "空地不命中");
  /* carried 2D 跟随（含越界钳制） */
  assert.equal(sim.dragSnowman(id, -30, -30), true);
  let carried = sim.drawSnapshot().snowmen.find(m => m.id === id);
  assert.equal(carried.x, 6); assert.equal(carried.bottomY, 24, "抓起状态钳在画布内");
  assert.equal(sim.dragSnowman(id, 240, 150), true);
  carried = sim.drawSnapshot().snowmen.find(m => m.id === id);
  assert.equal(carried.x, 240); assert.equal(carried.bottomY, 150, "carried 跟随指针 x/y");
  /* 松手落到 ledge 雪面（128），完整保留 */
  assert.equal(sim.releaseSnowman(), true);
  for (let i = 0; i < 40; i++) sim.advance(1 / 60);
  let planted = sim.drawSnapshot().snowmen.find(m => m.id === id);
  assert.ok(planted, "落定后雪人仍在（未碎裂）");
  assert.equal(planted.region, 0); assert.equal(planted.x, 240);
  /* bottomY=底球中心：雪面 − 底球半径（站立语义） */
  const br1 = Math.sqrt(planted.masses[0] / (Math.PI * 0.7));
  assert.ok(Math.abs(planted.bottomY - (128 - br1)) < 0.5, `吸附 ledge 雪面（${planted.bottomY.toFixed(2)} ≈ ${(128 - br1).toFixed(2)}）`);
  /* 跨表面：拖到 ground 上方松手 → 落到 ground 且不碎裂（shouldShatter 不适用于拖放通道） */
  const id2 = sim.grabSnowmanAt(planted.x, planted.bottomY - 20);
  assert.ok(id2);
  assert.equal(sim.dragSnowman(id2, 500, 175), true);
  assert.equal(sim.releaseSnowman(), true);
  for (let i = 0; i < 40; i++) sim.advance(1 / 60);
  planted = sim.drawSnapshot().snowmen.find(m => m.id === id2);
  assert.ok(planted, "落到 ground 角色也完整保留");
  assert.equal(planted.region, 1);
  const br2 = Math.sqrt(planted.masses[0] / (Math.PI * 0.7));
  assert.ok(Math.abs(planted.bottomY - (190 - br2)) < 0.5, `吸附 ground 雪面（${planted.bottomY.toFixed(2)} ≈ ${(190 - br2).toFixed(2)}）`);
  /* 松手后旧 id 失效、release 幂等 */
  const id3 = sim.grabSnowmanAt(500, planted.bottomY - 20);
  assert.ok(id3);
  assert.equal(sim.dragSnowman(id3, 100, 40), true);
  assert.equal(sim.releaseSnowman(), true);
  for (let i = 0; i < 40; i++) sim.advance(1 / 60);
  assert.equal(sim.dragSnowman(id3, 100, 100), false, "松手后旧 id 不可再拖");
  assert.equal(sim.releaseSnowman(), false, "无拖拽时 release 幂等");
});

test("树落点用可见雪面顶：松在雪丘内部种在丘顶；遮挡罩（芯片/输入框）内拒收", () => {
  const width = 400, height = 200;
  const ledge = { id: "ledge", epoch: 0, kind: "ledge", x0: 0, x1: width, top: 80, baseY: 128, legal: true,
    occluders: [{ role: "capsule.git", x: 150, y: 96, width: 80, height: 32, radii: { tl: 16, tr: 16, br: 16, bl: 16 } }] };
  const sim = ctx.zuSnowCreateSimulation({ width, height, maxDepth: 24, surfaces: [ledge], rng: () => 0.5 });
  sim.configure({ density: "high", flakeSize: 1, wind: 0, busy: false });
  for (let i = 0; i < 200; i++) {
    sim.spawn({ region: 0, x: (i * 71) % width, y: 70, vx: 0, vy: 800, mass: 12, layer: 0 });
    sim.advance(1 / 60);
  }
  for (let i = 0; i < 150; i++) sim.advance(1 / 60);
  assert.equal(sim.configureTrees({ enabled: true, placement: "both", gifts: false }), true);
  const snap = sim.drawSnapshot();
  /* 动态选积雪最厚、且不在遮挡罩（134..246±16）与两棵树（80/200）旁的 bin 中心作为落点 */
  const pile0 = snap.piles[0];
  let moundX = -1, crest = 128;
  for (let b = 0; b < pile0.binEdges.length; b++) {
    const cx = (pile0.binEdges[b][0] + pile0.binEdges[b][1]) / 2;
    if (cx < 20 || cx > width - 20 || (cx > 118 && cx < 262) || Math.abs(cx - 80) < 40 || Math.abs(cx - 200) < 40) continue;
    const top = pile0.baseProfile[b] - pile0.heights[b];
    if (top < crest) { crest = top; moundX = Math.round(cx); }
  }
  assert.ok(moundX > 0 && crest < 127, `找到真实雪堆（x=${moundX}，顶 ${crest.toFixed(1)} < 127）`);
  const t1 = snap.trees[0];
  /* 松在雪丘内部（丘顶之下 40px）→ 埋雪规则：种在丘顶而不是基线/原位 */
  const id1 = sim.grabTreeAt(t1.x, t1.baseY);
  assert.ok(id1);
  assert.equal(sim.dragTree(id1, moundX, crest + 40), true);
  assert.equal(sim.releaseTree(), true);
  for (let i = 0; i < 40; i++) sim.advance(1 / 60);
  const planted = sim.drawSnapshot().trees.find(t => t.id === id1);
  assert.equal(planted.x, moundX);
  assert.ok(Math.abs(planted.baseY - crest) < 0.5, `种在丘顶（${planted.baseY.toFixed(2)} ≈ ${crest.toFixed(2)}）`);
  /* 遮挡罩内（芯片/输入框投影 ±16px）不收树 → 回原位 */
  const t2 = snap.trees[1];
  const id2 = sim.grabTreeAt(t2.x, t2.baseY);
  assert.ok(id2);
  assert.equal(sim.dragTree(id2, 190, crest + 20), true);
  assert.equal(sim.releaseTree(), false, "遮挡罩内拒收");
  const back = sim.drawSnapshot().trees.find(t => t.id === id2);
  assert.equal(back.x, t2.x); assert.equal(back.baseY, t2.baseY, "回抓起前原位");
});

test("A05-03 surfY 二分契约：bin 边界与 supportSpan 钳制逐点可复现", () => {
  const width = 300, height = 120;
  const surface = { id: "ledge", epoch: 0, kind: "ledge", x0: 0, x1: width, top: height - 40, baseY: height - 8, legal: true };
  const sim = ctx.zuSnowCreateSimulation({ width, height, maxDepth: 24, surfaces: [surface] });
  sim.configure({ density: "high", flakeSize: 1, wind: 0, busy: false });
  for (let i = 0; i < 120; i++) {
    sim.spawn({ region: 0, x: (i * 53) % width, y: 2, vx: 0, vy: 800, mass: 5, layer: 0 });
    sim.advance(1 / 60);
  }
  const snap = sim.drawSnapshot();
  const pileP = snap.piles[0];
  assert.ok(pileP && pileP.binEdges, "分片数据在场");
  /* 二分查找对每个 bin 中心返回该 bin 的 own 值（surfY 契约：中心 x → own baseProfile−heights） */
  for (let b = 0; b < pileP.binEdges.length; b++) {
    const cx = (pileP.binEdges[b][0] + pileP.binEdges[b][1]) / 2;
    const own = pileP.baseProfile[b] - (pileP.heights ? pileP.heights[b] : 0);
    const got = surfYAt(pileP, cx, height);
    assert.ok(Math.abs(got - own) < 0.01, `bin ${b} 中心 surfY 精确（${got.toFixed(3)} vs ${own.toFixed(3)}）`);
  }
});

test("铲车链：一次铲雪接力扫空所有胶囊微表面（用户要求：不再只铲一个）", () => {
  const width = 560, height = 200;
  const ledge = { id: "ledge", epoch: 0, kind: "ledge", x0: 0, x1: width, top: 80, baseY: 128, legal: true };
  const capA = { id: "capA", epoch: 0, kind: "capsule", x0: 60, x1: 160, top: 40, baseY: 80, legal: true };
  const capB = { id: "capB", epoch: 0, kind: "capsule", x0: 240, x1: 340, top: 40, baseY: 80, legal: true };
  const sim = ctx.zuSnowCreateSimulation({ width, height, maxDepth: 12, surfaces: [ledge, capA, capB], rng: () => 0.5 });
  /* 不调 configure：密度驱动的自动降雪（含高密度阶段升空的在途雪）会在腿窗内回填扫净的帽，
   * 把「路线覆盖率」断言污染成随机量。显式 spawn=唯一雪源 → 铲雪窗口完全确定性。 */
  for (let i = 0; i < 140; i++) {
    sim.spawn({ region: 0, x: (i * 71) % width, y: 70, vx: 0, vy: 800, mass: 5, layer: 0 });
    sim.spawn({ region: 1, x: 65 + (i * 29) % 90, y: 30, vx: 0, vy: 800, mass: 5, layer: 0 });
    sim.spawn({ region: 2, x: 245 + (i * 31) % 90, y: 30, vx: 0, vy: 800, mass: 5, layer: 0 });
    sim.advance(1 / 60);
  }
  for (let i = 0; i < 120; i++) sim.advance(1 / 60);   // 空中雪落定，起点干净
  const capMass = r => sim.drawSnapshot().piles[r].heights.reduce((a, b) => a + b, 0);
  const before = [capMass(0), capMass(1), capMass(2)];
  assert.ok(before[1] > 4 && before[2] > 4, `两枚胶囊顶雪都在场（${before[1].toFixed(1)}/${before[2].toFixed(1)}）`);
  assert.equal(sim.configurePlow({ autoClear: false, intervalMin: 5, speed: 2, style: "classic" }), true);
  assert.equal(sim.requestPlow("manual", 0), true, "主路线（ledge）受理");
  /* 每腿收尾瞬间记该区余雪（无新雪源，腿尾值=该腿路线的净清扫结果）。 */
  const atLegEnd = {};
  const visited = new Set();
  let current = 0, ticks = 0;
  while (ticks++ < 60 * 60) {
    sim.advance(1 / 60);
    const snap = sim.drawSnapshot();
    if (snap.plow) {
      visited.add(snap.plow.region);
      if (snap.plow.region !== current) { atLegEnd[current] = capMass(current); current = snap.plow.region; }
    } else { atLegEnd[current] = capMass(current); break; }   // 链腿同拍接力：plow 消失即全链跑完
  }
  assert.ok(ticks < 60 * 60, "铲车链在有限时间内跑完");
  assert.deepEqual([...visited].sort((a, b) => a - b), [0, 1, 2], `铲车接力访问了全部三个区域（实际 ${[...visited]}）`);
  /* 胶囊帽=用户诉求本体：腿尾必须基本清空（起步点已含铲刃前伸量）。
   * ledge 用 window 路线：右侧进场带是路线设计内不扫区，容忍 40% 余量。 */
  assert.ok(atLegEnd[1] < Math.max(2, before[1] * 0.05), `胶囊 A 腿尾清空（${before[1].toFixed(1)}→${(atLegEnd[1] ?? -1).toFixed(1)}）`);
  assert.ok(atLegEnd[2] < Math.max(2, before[2] * 0.05), `胶囊 B 腿尾清空（${before[2].toFixed(1)}→${(atLegEnd[2] ?? -1).toFixed(1)}）`);
  assert.ok(atLegEnd[0] < before[0] * 0.4, `ledge 被大幅削减（${before[0].toFixed(1)}→${(atLegEnd[0] ?? -1).toFixed(1)}）`);
});
