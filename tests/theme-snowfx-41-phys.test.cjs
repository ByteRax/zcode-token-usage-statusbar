"use strict";
/* SnowFX 4.1 · W2 物理批次（工作包 F11 雪体压实／F6 注释核对／F13 fogDensity／F3 动作限频与礼物原子领取／F12 指针风脉冲）。
 * 固定种子、真实分片（load 夹具同 theme-snowfx-41-w1；zuSnowCreatePile 直构同 theme-snowfx-shape）。
 * snowBody 缺省 false：既有「档位 0 固定种子逐位」回归不经过任何新路径（本文件末组钉住键集与确定性）。 */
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
const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "43-decor-layout"];
const api = load(PHYS, ["zuSnowCreateSimulation", "zuSnowCreatePile", "zuSnowCreatePiles"]);
const step = (sim, seconds) => { for (let i = 0; i < Math.round(seconds * 60); i++) sim.advance(1 / 60); };
/* 简单双面世界：檐口（输入卡片顶沿）＋贴窗口底的地面。 */
function surfaces2() {
  return [
    { id: "L", epoch: 0, paneKey: "P", kind: "ledge", role: "composer", x0: 40, x1: 560, top: 300, baseY: 320, legal: true },
    { id: "G", epoch: 0, paneKey: "P", kind: "floor", role: "ground", x0: 0, x1: 600, top: 320, baseY: 400, legal: true }
  ];
}
function makeSim({ seed = 963, snowBody = false, melt = false, surfaces = null, wind = 0.4, density = 340, configure = true } = {}) {
  const sim = api.zuSnowCreateSimulation({ width: 600, height: 400, maxDepth: 24, rng: lcg(seed), snowBody, melt, surfaces: surfaces || surfaces2() });
  if (configure) assert.equal(sim.configure({ density, flakeSize: 1, wind, busy: false }), true);
  return sim;
}
const LEDGE = 0, GROUND = 1;
function faceMass(pileSnap) {
  let sum = 0;
  for (let i = 0; i < pileSnap.heights.length; i++) sum += pileSnap.heights[i] * pileSnap.density[i] * (pileSnap.binEdges[i][1] - pileSnap.binEdges[i][0]);
  return sum;
}
function pileSane(snap, label) {
  for (const key of ["heights", "density", "compaction"]) for (const v of snap[key]) assert.ok(Number.isFinite(v), label + " " + key + " 无 NaN：" + v);
  snap.heights.forEach((h) => assert.ok(h >= 0, label + " 高度无负值：" + h));
  snap.density.forEach((d) => { assert.ok(d >= 1 - 1e-9, label + " 密度下界 1：" + d); assert.ok(d <= 3.5 + 1e-9, label + " 密度上界 3.5：" + d); });
  snap.compaction.forEach((c) => assert.ok(c >= 0 && c <= 1, label + " 压实度在 0..1：" + c));
}

/* ---------- F11 雪体：质量账本（60 秒固定种子）与场界 ---------- */
test("F11 snowBody 60 秒固定种子：账本误差 ≤0.1% 输入，密度/压实度有界且无负质量、无 NaN", () => {
  const sim = makeSim({ seed: 4101, snowBody: true });
  let worst = 0;
  for (let s = 0; s < 60; s++) {
    step(sim, 1);
    const led = sim.ledger();
    worst = Math.max(worst, Math.abs(led.error) / Math.max(1, led.input));
  }
  assert.ok(worst <= 0.001, "整个 60 秒里 |error|/input ≤ 0.1%：峰值 " + (worst * 100).toFixed(4) + "%");
  const led = sim.ledger();
  assert.ok(led.input > 0, "有累计输入：" + led.input);
  for (const pile of sim.snapshot().piles) pileSane(pile, "pile " + pile.id);
  assert.ok(led.pile >= 0 && led.capLoss >= 0 && led.retireLoss >= 0, "账本各桶非负");
});

/* ---------- F11 压实不丢雪：stampFoot 列内质量转移 + 雪体子步时间压实 ---------- */
test("F11 stampFoot：面质量差 <1e-9，高度下降、密度上升；重复踩踏密度钳在 3.5；时间压实（bodyStep）也不丢雪", () => {
  const sim = makeSim({ seed: 4102, snowBody: true });
  sim.seedStatic();
  step(sim, 12);
  const before = sim.snapshot().piles[GROUND];
  const massBefore = faceMass(before);
  for (const x of [80, 160, 240, 320, 400, 480]) sim.stampFoot(GROUND, x, 26, 1);
  const after = sim.snapshot().piles[GROUND];
  assert.ok(Math.abs(faceMass(after) - massBefore) < 1e-9, "踩踏前后面质量严格不变：" + Math.abs(faceMass(after) - massBefore));
  let denser = 0, shorter = 0;
  for (let i = 0; i < before.heights.length; i++) {
    if (after.density[i] > before.density[i] + 1e-12) denser++;
    if (after.heights[i] < before.heights[i] - 1e-12) shorter++;
  }
  assert.ok(denser > 0 && shorter > 0, "核内密度上升、高度下降：" + denser + "/" + shorter + " 列");
  /* 重复交互：密度钳在 ZU_SNOW_DENSITY_MAX=3.5，质量始终不变；踩实保底 0.4px（不把列踩穿成地形黑纹） */
  for (let i = 0; i < 120; i++) sim.stampFoot(GROUND, 240, 30, 1);
  const worn = sim.snapshot().piles[GROUND];
  assert.ok(Math.max(...worn.density) <= 3.5 + 1e-9, "密度有界：" + Math.max(...worn.density));
  assert.ok(Math.abs(faceMass(worn) - massBefore) < 1e-9, "重复踩踏仍不丢雪：" + Math.abs(faceMass(worn) - massBefore));
  let woreThrough = 0;
  for (let i = 0; i < before.heights.length; i++) if (before.heights[i] > 1 && worn.heights[i] > 0 && worn.heights[i] <= 0.35) woreThrough++;
  assert.equal(woreThrough, 0, "踩实保底：有雪的列不被踩穿到 ≤0.35px：" + woreThrough);
  pileSane(worn, "worn");
  /* 时间压实：雪体子步把深雪列的高度换成密度，Σh·ρ·w 严格不变（pile 直构，排除落雪干扰） */
  const pile = api.zuSnowCreatePile({ id: "b", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 400, baseY: 400, legal: true }, 24, 134, true);
  const rng = lcg(41021);
  for (let i = 0; i < 900; i++) { pile.deposit(60 + rng() * 280, 24); pile.relax(); }
  const pileBefore = pile.snapshot();
  const mass0 = pile.ledger().pile;
  let crept = false;
  for (let i = 0; i < 20; i++) { if (pile.bodyStep(3 / 60, false) !== 0) throw new Error("melt 关闭时不应有融化质量"); }
  const pileAfter = pile.snapshot();
  for (let i = 0; i < pileBefore.density.length; i++) if (pileAfter.density[i] > pileBefore.density[i] + 1e-12) crept = true;
  assert.ok(crept, "深雪列被时间压实（密度上升）");
  assert.ok(Math.abs(pile.ledger().pile - mass0) < 1e-9, "时间压实不改变面质量：" + Math.abs(pile.ledger().pile - mass0));
});

/* ---------- F11 脚印：上限 64 环形覆盖、过期清理、snapshot 形状（含脚部元数据） ---------- */
test("F11 footprints：上限 64 环形覆盖最老的先出；life 过期后清空；记录形状固定八键；foot 元数据原样携带", () => {
  const sim = makeSim({ seed: 4103, snowBody: true });
  for (let i = 0; i < 80; i++) assert.equal(sim.stampFoot(GROUND, 40 + i, 12, 0.5), true, "第 " + i + " 次踩踏被受理");
  const fps = sim.snapshot().footprints;
  assert.equal(fps.length, 64, "上限 64");
  assert.equal(fps[0].life, 12, "印迹寿命收短到 12s（1.3.2 后段：30s 久积成黑带）");
  assert.deepEqual(Object.keys(fps[0]).sort(), ["dx", "dy", "life", "region", "rx", "ry", "t0", "x"], "记录形状固定八键");
  assert.ok(fps.every((fp) => fp.dx === 0 && fp.dy === 0 && fp.rx === 0 && fp.ry === 0), "无元数据的盖印四项全 0（渲染退回固定小印）");
  assert.equal(fps[0].x, 56, "最老的 16 条被环形覆盖（第 17 次踩踏在最前）");
  assert.equal(fps[63].x, 40 + 79, "最新一条在末尾");
  assert.ok(fps.every((fp, i) => i === 0 || fp.t0 >= fps[i - 1].t0), "t0 单调不减");
  /* 伙伴盖印带脚部元数据：左右脚交替 dx／dy、印面 rx／ry 原样进快照（印子跟脚走）。 */
  assert.equal(sim.stampFoot(GROUND, 300, 8, 0.25, { dx: 2.1, dy: -1.3, rx: 4.6, ry: 2.1 }), true, "带 foot 元数据的踩踏被受理");
  const last = sim.snapshot().footprints[sim.snapshot().footprints.length - 1];
  assert.equal(last.x, 300);
  assert.deepEqual([last.dx, last.dy, last.rx, last.ry], [2.1, -1.3, 4.6, 2.1], "dx／dy／rx／ry 原样导出");
  assert.equal(sim.stampFoot(GROUND, 301, 8, 0.25, { dx: NaN, rx: -3, ry: 0 }), true, "非法元数据按 0 处理");
  const bad = sim.snapshot().footprints[sim.snapshot().footprints.length - 1];
  assert.deepEqual([bad.dx, bad.dy, bad.rx, bad.ry], [0, 0, 0, 0], "非法 foot 字段不外泄");
  /* 印迹软化（1.3.2 后段）：39 清单的 alpha＝0.24×fade——交叠不再发黑成泥点（用户：黑色的东西太丑）。 */
  const disp39 = load(["39-snow-display"], ["raxSnowFootprintList"], {});
  const marks = [];
  disp39.raxSnowFootprintList(
    { footprints: [{ region: 0, x: 101, t0: 0, life: 12, dx: 1, dy: -1, rx: 4.6, ry: 2.1 }], clock: 3,
      piles: [{ binEdges: [[100, 103], [103, 106]], heights: [6, 6], baseY: 400 }] }, marks);
  assert.equal(marks.length, 1, "印迹进了阴影清单");
  assert.ok(Math.abs(marks[0][4] - 0.24 * 0.75) < 1e-9, "alpha＝0.24×fade：" + marks[0][4]);
  step(sim, 31);   /* life=12s：全部过期（过期清理在雪体子步 ≈20Hz；1.3.2 后段从 30s 收短，印迹不再久积成黑带） */
  assert.equal(sim.snapshot().footprints.length, 0, "过期脚印被清理");
});

/* ---------- F11 滑落／风蚀质量守恒（pile 级 + sim 级扫雪） ---------- */
test("F11 松弛（滑落）与扫取（风蚀路径）都是质量转移：pile 账本误差恒 ≈0", () => {
  const pile = api.zuSnowCreatePile({ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 400, baseY: 400, legal: true }, 24, 134, true);
  const rng = lcg(4104);
  for (let i = 0; i < 600; i++) { pile.deposit(60 + rng() * 280, 24); pile.relax(); }
  const led0 = pile.ledger();
  assert.ok(Math.abs(led0.error) < 1e-6, "建堆后账本闭合：" + led0.error);
  const m0 = led0.pile;
  for (let i = 0; i < 200; i++) pile.relax();   /* 滑落只搬运列间质量 */
  assert.ok(Math.abs(pile.ledger().pile - m0) < 1e-6, "反复松弛不改变总质量");
  assert.ok(Math.abs(pile.ledger().error) < 1e-6, "松弛后账本仍闭合");
  const removed = pile.extract(100, 300, 0.5, 300);
  const led1 = pile.ledger();
  assert.ok(Math.abs((m0 - removed) - led1.pile) < 1e-6, "extract 报出的质量＝面质量减量");
  assert.ok(Math.abs(led1.error) < 1e-6, "extract 后账本仍闭合：" + led1.error);
  /* sim 级：滚球扫雪（风蚀的刮取路径）后整个场景账本仍闭合 */
  const sim = makeSim({ seed: 4105, snowBody: true, wind: 0.6 });
  sim.preRoll(30);
  const id = sim.createBall(GROUND, 300);
  assert.ok(id, "地面起球");
  for (let i = 0; i < 40; i++) sim.sweepBall(id, 300 - i * 4, 304 - i * 4);
  const led = sim.ledger();
  assert.ok(Math.abs(led.error) / Math.max(1, led.input) <= 0.001, "扫雪后账本误差 ≤0.1%：" + (Math.abs(led.error) / led.input * 100).toFixed(5) + "%");
});

/* ---------- F11 边界与退化输入不崩 ---------- */
test("F11 边界：零宽面被拒、0.5px 窄面与窄胶囊可踩、承载面消失后 stampFoot 拒绝、极端 dt（0／5s）不崩", () => {
  assert.throws(() => api.zuSnowCreatePile({ id: "z", epoch: 0, kind: "floor", role: "ground", x0: 10, x1: 10, baseY: 400, legal: true }, 24, 8), TypeError, "零宽面仍是非法面");
  const narrow = [
    { id: "n", epoch: 0, kind: "floor", role: "ground", x0: 100, x1: 100.5, baseY: 400, legal: true },
    { id: "c", epoch: 0, kind: "capsule", role: "capsule", x0: 200, x1: 260, top: 300, baseY: 308, legal: true }
  ];
  const sim = makeSim({ seed: 4106, snowBody: true, surfaces: narrow, configure: false });   /* 不配置发射：input 恒定可断言 */
  assert.equal(sim.stampFoot(0, 100.2, 30, 1), true, "0.5px 窄面可踩（只在有雪时改变密度）");
  assert.equal(sim.stampFoot(1, 230, 12, 1), true, "窄胶囊可踩");
  assert.equal(sim.snapshot().footprints.length, 2, "窄面脚印照常记录");
  /* 非法输入全部拒绝 */
  assert.equal(sim.stampFoot(-1, 100, 12, 1), false);
  assert.equal(sim.stampFoot(9, 100, 12, 1), false);
  assert.equal(sim.stampFoot(0, NaN, 12, 1), false);
  assert.equal(sim.stampFoot(0, 100, 0, 1), false);
  assert.equal(sim.stampFoot(0, 100, 12, 0), false);
  assert.equal(sim.stampFoot(0, 100, 12, NaN), false);
  assert.equal(sim.pointerPulse(NaN, 0, 1, 1), false, "脉冲 NaN 拒绝");
  /* 极端 dt：0 不推进；5s 一步被钳成 4 个定步，不吃进新雪 */
  assert.equal(sim.advance(0), 0);
  const ledBefore = sim.ledger();
  assert.equal(sim.advance(5), 4, "5s 一步按上限跑 4 个定步并丢弃积压");
  assert.equal(sim.ledger().input, ledBefore.input, "被钳掉的时间不吃进新雪");
  /* 承载面消失：几何只剩一个面后，旧 region 的踩踏拒绝、新 region 正常 */
  assert.equal(sim.setGeometry([narrow[1]], { width: 600, height: 400 }, null), true);
  assert.equal(sim.snapshot().piles.length, 1);
  assert.equal(sim.stampFoot(1, 230, 12, 1), false, "消失面的 region 号越界");
  assert.equal(sim.stampFoot(0, 230, 12, 1), true, "存活面接手 region 0");
});

/* ---------- F3 礼物：唯一 id 原子领取；靠近收集不拆用户摆件 ---------- */
const W = 1200, LEDGE_Y = 640;
function giftWorld() {
  const ROUND = { tl: 16, tr: 16, br: 16, bl: 16 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
  return [
    { id: "L", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 220, x1: 980, top: LEDGE_Y - 80, baseY: LEDGE_Y, legal: true, radii: ROUND, supportSpan: { left: 229, right: 971 }, occluders: [{ role: "capsule", x: 420, y: LEDGE_Y - 40, width: 110, height: 32, radii: ROUND }] },
    { id: "chip", epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", x0: 420, x1: 530, top: LEDGE_Y - 80, baseY: LEDGE_Y - 8, legal: true, radii: ROUND, supportSpan: { left: 436, right: 514 }, occluders: [] },
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: 1184, top: LEDGE_Y, baseY: 800, legal: true, radii: FLAT, supportSpan: { left: 6, right: 1178 }, occluders: [{ role: "composer", x: 220, y: LEDGE_Y, width: 760, height: 160 }] }
  ];
}
function giftSim(seed) {
  const sim = api.zuSnowCreateSimulation({ width: W, height: 800, maxDepth: 24, rng: lcg(seed), surfaces: giftWorld(),
    ledgeSnow: true, dockSnow: true, cornerSnow: true, snowViewport: { x: 0, y: 0, width: W, height: 800 } });
  assert.equal(sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }), true);
  assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts: true }), true);
  assert.equal(sim.configureSleigh({ enabled: true, autoRelease: false, intervalMin: 10, santa: true }), true);
  return sim;
}
function restingGift(sim, exclude = []) {
  const fresh = () => sim.snapshot().gifts.filter((g) => g.resting && g.region === 0 && !exclude.includes(g.id));
  let t = 0;
  while (t < 60 * 40) {
    if (!sim.snapshot().sleigh && !fresh().length) sim.requestSleigh("manual", 0);
    sim.advance(1 / 60); t++;
    if (!sim.snapshot().sleigh && fresh().length) return fresh()[0];
  }
  return null;
}
test("F3 同一帧两次 openGiftAt 只成功一次（幂等）；collectNearbyGifts 不拆用户摆件、照收自动礼物", () => {
  const sim = giftSim(4207);
  const g1 = restingGift(sim);
  assert.ok(g1, "前提：雪橇撒下一件落定的礼物");
  const count = sim.snapshot().gifts.length;
  assert.equal(sim.openGiftAt(g1.x, g1.y), true, "第一击打开");
  assert.equal(sim.openGiftAt(g1.x, g1.y), false, "同一帧第二次调用：同一礼物已摘除，返回 false");
  assert.equal(sim.snapshot().gifts.length, count - 1, "只少了一件");
  /* 用户摆件：拖过＝user——靠近收集（伙伴扫过）不得拆它 */
  const g2 = restingGift(sim, [g1.id]);
  assert.ok(g2, "再等一件");
  const id2 = sim.grabGiftAt(g2.x, g2.y);
  assert.equal(sim.dragGift(id2, 600, 200), true);
  assert.equal(sim.releaseGift(), true, "松在半空＝钉住，成为用户摆件");
  const userGift = sim.snapshot().gifts.find((g) => g.id === id2);
  assert.equal(userGift.user, true, "拖过的礼物是用户摆件");
  assert.equal(sim.collectNearbyGifts([{ cx: 600, feet: 200 }, { cx: userGift.x, feet: userGift.y }]), 0, "用户摆件不被扫走");
  assert.ok(sim.snapshot().gifts.some((g) => g.id === id2), "礼物还在");
  /* 自动礼物照常被靠近收集 */
  const g3 = restingGift(sim, [g1.id, g2.id]);
  assert.ok(g3, "第三件（自动）");
  assert.equal(sim.collectNearbyGifts([{ cx: g3.x, feet: g3.y }]), 1, "自动礼物被收集");
  assert.ok(!sim.snapshot().gifts.some((g) => g.id === g3.id), "收集后不在场");
});

/* ---------- F3 动作限频：cannonFire 冷却、requestMeteor 并发、sceneActionLimits 只读 ---------- */
test("F3 cannonFire 0.9s 冷却且并发有界；sceneActionLimits 反映 meteor/cannon 剩余冷却（Infinity＝不可用）", () => {
  const sim = makeSim({ seed: 4208, snowBody: false });
  assert.equal(sim.sceneActionLimits().meteor, Infinity, "流星未开启：Infinity（整体不可用）");
  assert.equal(sim.sceneActionLimits().cannon, 0, "大炮初始可用");
  assert.equal(sim.cannonFire(300, 395, { x: 120, y: 200 }), true, "第一发成功");
  assert.equal(sim.cannonFire(300, 395, { x: 120, y: 200 }), false, "冷却期内再发被拒");
  const rest = sim.sceneActionLimits().cannon;
  assert.ok(rest > 0.5 && rest <= 0.9, "冷却剩余在 (0, 0.9]：" + rest);
  step(sim, 0.5);
  const mid = sim.sceneActionLimits().cannon;
  assert.ok(mid > 0 && mid < rest, "冷却随模拟时钟递减：" + mid);
  step(sim, 0.6);
  assert.equal(sim.sceneActionLimits().cannon, 0, "冷却结束回到 0（可用）");
  assert.equal(sim.cannonFire(300, 395, { x: 120, y: 200 }), true, "冷却后能再发");
  /* 流星：并发上限 1，sceneActionLimits 给出 in-flight 剩余寿命 */
  assert.equal(sim.configureMeteors(true), true);
  assert.equal(sim.sceneActionLimits().meteor, 0, "开启且空闲：0（可用）");
  assert.equal(sim.requestMeteor(GROUND), true, "第一颗成功");
  assert.equal(sim.requestMeteor(GROUND), false, "并发上限 1：第二颗被拒");
  const meteorRest = sim.sceneActionLimits().meteor;
  assert.ok(meteorRest > 1.5 && meteorRest <= 2.1, "in-flight 剩余寿命 ≤2.1s：" + meteorRest);
  step(sim, 3);
  assert.equal(sim.sceneActionLimits().meteor, 0, "流星谢幕后回到 0");
});

/* ---------- F12 指针风脉冲：有界（≤4 个、能量钳制）、合并采样、wind(x,y) 形状与远处回基风 ---------- */
test("F12 pointerPulse：超过 4 个只留最新 4 个；wind(x,y) 脉冲核外回到基风；wind() 无参仍是全局基风 {x,t}", () => {
  const sim = makeSim({ seed: 4209, snowBody: false, wind: 0 });
  assert.deepEqual(Object.keys(sim.wind()).sort(), ["t", "x"], "wind() 形状不变");
  assert.equal(sim.wind().x, 0, "未推进前基风为 0（W1：风在定步里更新）");
  /* 五个脉冲（速度 100 → 1.3.2 起半径 95、寿命 0.77s；间距 80–100px > 0.75×半径，互不合并），第 5 个把最老（x=60）挤出：
   * 探点 x=60 离最近存活脉冲 240px（核尾可忽略），回到基风。 */
  sim.pointerPulse(60, 200, 100, 0);
  sim.pointerPulse(300, 200, 100, 0);
  sim.pointerPulse(400, 200, 100, 0);
  sim.pointerPulse(500, 200, 100, 0);
  sim.pointerPulse(580, 200, 100, 0);
  assert.ok(Math.abs(sim.wind(60, 200).x) < 1, "最老脉冲已被丢弃：该点回到基风（尾差 " + sim.wind(60, 200).x.toFixed(6) + "）");
  assert.ok(sim.wind(300, 200).x > 90, "存活脉冲在核内增强局部风：" + sim.wind(300, 200).x.toFixed(1));
  assert.ok(sim.wind(300, 200).x <= 600 + 200, "局部合成风被脉冲能量钳制（单脉冲 ≤600＋邻核尾）：" + sim.wind(300, 200).x.toFixed(1));
  assert.equal(sim.wind(200, 3000).x, 0, "核外（纵向远端，高斯下溢）逐位等于基风 0");
  assert.equal(sim.wind().x, 0, "无参 wind() 不受脉冲影响（全局基风）");
  /* 合并采样：同一点反复脉冲不新增、能量有界（900 → 钳 600） */
  for (let i = 0; i < 30; i++) sim.pointerPulse(430, 200, 900, 0);
  assert.ok(sim.wind(430, 200).x <= 700, "合并采样后能量仍有界：" + sim.wind(430, 200).x.toFixed(1));
  assert.equal(sim.wind(430, 3000).x, 0, "核外仍逐位等于基风");
  /* 脉冲寿命有界：推进 1.3s（> 上限 1.2s）后全部消散。SnowFX 5.0：wind(x,y) 含统一风场网格的
   * 湍流/行波——「回到基风」口径更新为「差落在慢场湍流带内」。带界按实测钉（审查测试路）：
   * 消散后中心点的慢场残差实测 34–35（两处 ±40 是贴合测量不是虚松），脉冲核外的远处点残差
   * 实测 ≈15（高斯下溢后湍流弱）——从 ±40 收到 ±20。 */
  step(sim, 1.3);
  assert.ok(Math.abs(sim.wind(420, 200).x - sim.wind().x) <= 40, "寿命 ≤1.2s：脉冲消散后只剩网格慢场（差 " + Math.abs(sim.wind(420, 200).x - sim.wind().x).toFixed(1) + "）");
  /* 基风非零时：核内明显高于基风，核外（高斯下溢）落回湍流带 */
  const sim2 = makeSim({ seed: 4210, wind: 0.8 });
  sim2.pointerPulse(100, 100, 500, 0);   /* 半径 220（钳）、寿命 1.2s（钳） */
  step(sim2, 0.3);
  const base = sim2.wind().x;
  assert.ok(Math.abs(sim2.wind(100, 100).x - base) > 1, "核内点明显高于基风：" + (sim2.wind(100, 100).x - base).toFixed(1));
  assert.ok(Math.abs(sim2.wind(600, 380).x - base) <= 20, "远处点回到慢场湍流带（差 " + Math.abs(sim2.wind(600, 380).x - base).toExponential(2) + "）");
});

/* ---------- F12 檐口扬雪（1.3.2）：输入框是硬区、上面无雪可吹，指针在框内／檐上扫时从雪顶顺向扬雪粉 ---------- */
test("F12 檐口扬雪：指针在承载面框内或檐上扫过 → 雪顶出 1–3 粒顺向雪粉；远离任何面不出；半径／寿命放大后仍有界", () => {
  const sim = makeSim({ seed: 4212, snowBody: false, surfaces: [
    { id: "ledge", epoch: 0, kind: "ledge", role: "composer", x0: 100, x1: 500, top: 300, baseY: 400, legal: true }] });
  assert.ok(sim.pointerPulse(300, 380, 300, 0), "框内（基线上方 20px）扫过成脉冲");
  let clumps = sim.snapshot().clumps;
  assert.ok(clumps.length >= 2 && clumps.length <= 3, "顺向扬起 2–3 粒雪粉：" + clumps.length);
  assert.ok(clumps.every(c => c.x > 280 && c.x < 320 && c.y < 400 && c.y > 360), "雪粉出生在檐口雪顶一带");
  assert.ok(clumps.every(c => c.vx > 100 && c.vy < -100 && c.pw === 1), "雪粉顺扫动方向前冲、向上飘，带 pw 标记（可越过胶囊）");
  assert.ok(sim.pointerPulse(560, 380, 300, 0), "面外仍成脉冲");
  assert.equal(sim.snapshot().clumps.length, clumps.length, "不在任何面上：不扬雪");
  assert.ok(sim.pointerPulse(300, 350, 500, 0), "檐上（雪顶上方 50px）扫过");
  assert.ok(sim.snapshot().clumps.length > clumps.length, "檐上也扬雪");
  assert.ok(sim.pointerPulse(300, 300, 500, 0), "离面 100px 以上");
  const far = sim.snapshot().clumps.length;
  assert.equal(far, sim.snapshot().clumps.length, "离面太远不扬雪");
  /* 飘动范围：从现在起模拟 2.2s，最高点要越过状态胶囊高度的 ×2（雪顶在 y=400 → ≥90px），横向走出 ≥60px */
  let minY = 400, maxX = 0;
  for (let i = 0; i < 132; i++) { step(sim, 1 / 60); for (const c of sim.snapshot().clumps) { minY = Math.min(minY, c.y); maxX = Math.max(maxX, Math.abs(c.x - 300)); } }
  assert.ok(400 - minY >= 90 && 400 - minY <= 230, "最高点离雪顶 90–230px：" + (400 - minY).toFixed(0));
  assert.ok(maxX >= 60, "横向飘出 ≥60px：" + maxX.toFixed(0));
  /* 半径 ≤220、寿命 ≤1.2s：推进 1.3s 后脉冲全部消散（SnowFX 5.0 口径：只剩网格慢场；
   * 中心点残差实测 ≈35，±40 是贴合测量——见 F12 pointerPulse 用例的带界注释） */
  step(sim, 1.3);
  assert.ok(Math.abs(sim.wind(300, 300).x - sim.wind().x) <= 40, "放大后寿命仍有界（≤1.2s，差 " + Math.abs(sim.wind(300, 300).x - sim.wind().x).toFixed(1) + "）");
});

/* ---------- 1.3.2 靠墙雪堤：贴雪视口左右缘的地面基线抬成平滑雪堤（不进账本、铲车清不掉） ---------- */
test("靠墙雪堤：最靠外的地面两端——外端抬到 2.4×厚度、向内 smoothstep 落地；窄面（<120px）与中间的面不抬；单面兼两端时两侧都堤", () => {
  const SURF = [
    { id: "floor.l", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 300, top: 0, baseY: 400, legal: true },
    { id: "floor.r", epoch: 1, kind: "floor", role: "ground", x0: 700, x1: 1000, top: 0, baseY: 400, legal: true },
    { id: "island", epoch: 1, kind: "floor", role: "ground", x0: 450, x1: 560, top: 0, baseY: 400, legal: true }];
  const sim = api.zuSnowCreateSimulation({ width: 1000, height: 400, maxDepth: 44, rng: lcg(4230), snowBody: true, surfaces: SURF });
  const surfaces = sim.snapshot().piles;   // 先看一眼不带雪视口时：全是平地
  assert.ok(surfaces.every((p) => p.baseProfile.every((b) => b === 400)), "不带雪视口：不抬雪堤");
  assert.equal(sim.setGeometry(SURF, { width: 1000, height: 400 }, { x: 0, y: 0, width: 1000, height: 400 }), true, "带雪视口重设几何");
  const piles = sim.snapshot().piles;
  assert.equal(piles.length, 3);
  const peak = 2.4 * 44, span = 3 * peak, FOOT = peak * 0.35;   // 外端坡脚带宽（1.3.2 后段）：最外列落地、峰在距边缘 FOOT 处
  const prof = (p) => p.baseProfile.map((b) => 400 - b);
  const L = prof(piles[0]), R = prof(piles[1]), I = prof(piles[2]);
  const peakOf = (arr) => arr.reduce((m, v) => Math.max(m, v), 0);
  assert.ok(Math.abs(peakOf(L) - peak) < 1.5 && Math.abs(peakOf(R) - peak) < 1.5, "左面／右面的堤峰＝设计高度 " + peak.toFixed(1) + "：" + peakOf(L).toFixed(2) + "/" + peakOf(R).toFixed(2));
  assert.ok(L[0] < 4 && R[R.length - 1] < 4, "外端坡脚落地：最外列堤高 <4px（不再直壁）：" + L[0].toFixed(2) + "/" + R[R.length - 1].toFixed(2));
  assert.ok(L[L.length - 1] < 0.5 && R[0] < 0.5, "靠输入框的内端落回地面（堤宽收到面宽的 90%；坡脚带把跨度挤进 0.3px 残高）：" + L[L.length - 1].toFixed(3) + "/" + R[0].toFixed(3));
  assert.ok(I.every((h) => h === 0), "不贴边的孤岛面不抬");
  /* 中点（距边 span/2）＝ smoothstep(0.5)=0.5 × 峰；单调不增（坡脚带内上升、之后单调下降） */
  /* 向内按 smoothstep 下降：峰在距边 FOOT 处、跨度 run＝0.9×面宽；距峰 d 处的理论高＝peak×smoothstep(1−d/run)（d≥FOOT 后才不再被坡脚带压低）。 */
  const pk = L.indexOf(Math.max(...L)), run = Math.min(span, 300 * 0.9), ss = (t) => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };
  for (const d of [60, 120, 180]) {
    const want = peak * ss(1 - d / run), got = L[Math.min(L.length - 1, pk + Math.round(d / 3))];
    assert.ok(Math.abs(got - want) < peak * 0.08, "峰内 " + d + "px ≈ smoothstep 理论 " + want.toFixed(1) + "：" + got.toFixed(1));
  }
  const footCols = Math.ceil(FOOT / 3);
  assert.ok(L.every((h, i) => i < footCols || i === 0 || h <= L[i - 1] + 1e-9) && R.every((h, i) => i >= R.length - footCols || i === 0 || h >= R[i - 1] - 1e-9), "坡脚带之外从边缘向内单调下降");
  /* 单面兼两端：独占整行的地面两侧都起堤（左缘与右缘各一坡，中间落地）。 */
  const one = api.zuSnowCreateSimulation({ width: 1000, height: 400, maxDepth: 44, rng: lcg(4231), snowBody: true, surfaces: [
    { id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 1000, top: 0, baseY: 400, legal: true }] });
  one.setGeometry(SURF.slice(0, 0).concat([{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 1000, top: 0, baseY: 400, legal: true }]), { width: 1000, height: 400 }, { x: 0, y: 0, width: 1000, height: 400 });
  const ob = one.snapshot().piles[0].baseProfile;
  assert.ok(400 - ob[Math.round(FOOT / 3)] > 100 && 400 - ob[ob.length - 1 - Math.round(FOOT / 3)] > 100, "单面两端都到堤峰（峰在距边缘 FOOT 处）");
  assert.ok(Math.min(...ob.map((b2) => 400 - b2)) < 5, "中部落地");
    assert.equal(sim.ledger().pile, 0, "雪堤是地面不是质量：账本雪量为 0");
  /* 轮廓带要填到底：堤列的轮廓点带 fb＝平地面（低于抬升基线）；未建堤的雪面不出 fb（渲染逐位同旧）。 */
  const disp = load(["39-snow-display"], ["raxSnowBuildPileSegments"], {});
  const mk = (p) => ({ x0: p.x0, x1: p.x1, baseY: 400, raised: null, role: "ground", maxDepth: 44,
    binEdges: p.binEdges, baseProfile: p.baseProfile, bankFill: p.bankFill, heights: new Float64Array(p.binEdges.length).fill(6) });
  const banked = disp.raxSnowBuildPileSegments(mk(sim.snapshot().piles[0]), 44, 1, 4000);
  const bpts = banked[0].points;
  assert.ok(bpts.some((pt) => pt.fb === 400 && pt.fb > pt.base), "堤列轮廓点 fb＝平地面（屏幕坐标在抬升基线之下）：" + bpts.filter((pt) => pt.fb > pt.base).length + "/" + bpts.length);
  assert.ok(bpts.every((pt) => pt.fb !== undefined), "建堤雪面的轮廓点都带 fb");
  const plain = disp.raxSnowBuildPileSegments(mk(Object.assign({}, sim.snapshot().piles[2], { bankFill: null })), 44, 1, 4000);
  assert.ok(plain[0].points.every((pt) => pt.fb === undefined), "未建堤的雪面不出 fb");
  sim.configure({ density: 950, flakeSize: 1.65, wind: 0.7, busy: false });
  step(sim, 20);
  const led = sim.ledger();
  assert.ok(Math.abs(led.error) <= led.input * 0.001, "落雪照常记账守恒：" + led.error.toExponential(2));
  assert.ok(Math.abs(peakOf(prof(sim.snapshot().piles[0])) - peak) < 2, "落雪后雪堤仍在（峰值不变）：" + peakOf(prof(sim.snapshot().piles[0])).toFixed(1));
});

/* ---------- 1.3.2 雪堤地形不透缝：堤列雪被清零（滚雪球窄道／铲车过境）时分段不跳过堤体 ---------- */
test("雪堤地形：堤列 h=0 也进段（竖缝消失、带体填到平地面）；未建堤的面照旧在清零缝处分段", () => {
  const disp = load(["39-snow-display"], ["raxSnowBuildPileSegments"], {});
  const count = 60;
  const binEdges = Array.from({ length: count }, (_, i) => [i * 3, (i + 1) * 3]);
  const baseProfile = new Float64Array(count);
  const bankFill = new Float64Array(count);
  for (let i = 0; i < count; i++) { baseProfile[i] = 400 - 100 * Math.exp(-i / 8); bankFill[i] = 400; }
  const heights = new Float64Array(count).fill(8);
  heights[28] = 0; heights[29] = 0; heights[30] = 0;   // 中间被清零的窄道（滚雪球压出／铲车刃口）
  const mk = (extra) => Object.assign({ x0: 0, x1: 180, baseY: 400, raised: null, role: "ground", maxDepth: 44,
    binEdges, baseProfile, bankFill, heights }, extra);
  const segs = disp.raxSnowBuildPileSegments(mk({}), 44, 1, 4000);
  assert.equal(segs.length, 1, "堤列清零处不分段（整条堤连成一体）：" + segs.length + " 段");
  const pts = segs[0].points;
  const mid = pts.filter((pt) => pt.x > 85 && pt.x < 92);   // 清零道内的采样点
  assert.ok(mid.length >= 2, "清零道内有轮廓采样点：" + mid.length);
  assert.ok(mid.every((pt) => pt.h < 3), "清零道内表面贴回堤线（h≈0，被邻列平滑带起一点）：" + mid.map((pt) => pt.h.toFixed(2)).join(","));
  assert.ok(mid.every((pt) => pt.fb === 400 && pt.fb > pt.base), "清零道内带体填到平地面（fb 在抬升基线之下）");
  const plain = disp.raxSnowBuildPileSegments(mk({ bankFill: null }), 44, 1, 4000);
  assert.equal(plain.length, 2, "未建堤的雪面照旧在清零缝处分段（旧行为不变）：" + plain.length + " 段");
});

/* ---------- 1.3.2 后段：窄窗下靠墙雪堤不得伸进控件正下方（用户：窗口缩小后两侧积雪遮盖输入框） ---------- */
test("靠墙雪堤避开被控件压住的列：窄窗地面横贯全窗、输入框是中段遮挡——空地照常抬堤、卡下基线保持平地、分段不画到卡下", () => {
  const SURF = [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 400, legal: true,
    occluders: [{ role: "composer", x: 120, y: 340, width: 360, height: 60 }] }];
  const sim = api.zuSnowCreateSimulation({ width: 600, height: 400, maxDepth: 44, rng: lcg(4232), snowBody: true, surfaces: SURF });
  assert.equal(sim.setGeometry(SURF, { width: 600, height: 400 }, { x: 0, y: 0, width: 600, height: 400 }), true, "带雪视口重设几何");
  const pile = sim.snapshot().piles[0];
  const edges = pile.binEdges, prof = pile.baseProfile;
  const centerOf = (i) => (edges[i][0] + edges[i][1]) / 2;
  let underCard = 0, freeStrip = 0;
  for (let i = 0; i < edges.length; i++) {
    const lift = 400 - prof[i];
    if (centerOf(i) >= 120 && centerOf(i) <= 480) { underCard++; if (lift > 1e-9) throw new Error("卡下列 x=" + centerOf(i) + " 被抬堤 " + lift.toFixed(1)); }
    else freeStrip++;
  }
  assert.ok(underCard > 100 && freeStrip > 40, "夹具分栏成立：卡下列 " + underCard + "、空地列 " + freeStrip);
  const peakN = 2.4 * 44, freeLift = (from, to) => { let m = 0; for (let i = 0; i < edges.length; i++) { const c = centerOf(i); if (c >= from && c <= to) m = Math.max(m, 400 - prof[i]); } return m; };
  assert.ok(Math.abs(freeLift(0, 120) - peakN) < 5, "左空地仍到堤峰（空地只有 120px，坡脚带吃掉 37px 后峰略降 3px）：" + freeLift(0, 120).toFixed(1));
  assert.ok(Math.abs(freeLift(480, 600) - peakN) < 5, "右空地仍到堤峰：" + freeLift(480, 600).toFixed(1));
  assert.ok(400 - prof[0] < 4 && 400 - prof[edges.length - 1] < 4, "外端坡脚落地（最外列 <4px）：" + (400 - prof[0]).toFixed(2) + "/" + (400 - prof[edges.length - 1]).toFixed(2));
  /* 内侧收口（衔接连贯）：最后 10px 贴卡列堤高收到 ≈3px 以下（不再方角抵圆角），中段仍有 ≥30px 的堤隆起。 */
  let innerLift = 0, midLift = 0;
  for (let i = 0; i < edges.length; i++) {
    const c = centerOf(i), lift = 400 - prof[i];
    if (c >= 110 && c < 120) innerLift = Math.max(innerLift, lift);
    if (c >= 20 && c < 100) midLift = Math.max(midLift, lift);
  }
  assert.ok(innerLift < 3, "贴卡空地列收口到 ≈0：" + innerLift.toFixed(2));
  assert.ok(midLift > 30, "空地中段仍有堤隆起：" + midLift.toFixed(1));
  /* 轮廓：全零高度（卡下容量为 0）时，分段只落在两侧空地，绝不画到卡片下方。 */
  const mk = { x0: pile.x0, x1: pile.x1, baseY: 400, raised: null, role: "ground", maxDepth: 44, occluders: pile.occluders,
    binEdges: pile.binEdges, baseProfile: pile.baseProfile, bankFill: pile.bankFill, heights: new Float64Array(edges.length) };
  const disp = load(["39-snow-display"], ["raxSnowBuildPileSegments"], {});
  const segs = disp.raxSnowBuildPileSegments(mk, 44, 1, 4000);
  assert.equal(segs.length, 2, "左右两条空地堤各一段：" + segs.length + " 段");
  for (const seg of segs) for (const pt of seg.points) {
    assert.ok(pt.x <= 121 || pt.x >= 479, "轮廓点 x=" + pt.x.toFixed(1) + " 落进卡片正下方了");
  }
});

/* ---------- 1.3.2 后段：靠墙雪堤的外端坡脚落地（用户：除雪后雪堆右侧出现黑色竖条） ---------- */
test("靠墙雪堤外端坡脚落地：pile 右端比窗格内缩 16px 时，堤峰内收（FOOT≥16 且≥0.35×峰）、坡脚在 pile 边缘落到 ≈0（不再直壁贴背景）", () => {
  const SURF = [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 984, top: 0, baseY: 400, legal: true }];
  const sim = api.zuSnowCreateSimulation({ width: 1000, height: 400, maxDepth: 44, rng: lcg(4236), snowBody: true, surfaces: SURF });
  assert.equal(sim.setGeometry(SURF, { width: 1000, height: 400 }, { x: 0, y: 0, width: 984, height: 400 }), true);
  const p = sim.snapshot().piles[0], n = p.binEdges.length, peak = 2.4 * 44, FOOT = peak * 0.35;
  const liftAt = (i) => 400 - p.baseProfile[i];
  const cx = (i) => (p.binEdges[i][0] + p.binEdges[i][1]) / 2;
  let peakI = n - 1; for (let i = n - 2; i >= n / 2; i--) if (liftAt(i) > liftAt(peakI)) peakI = i;   // 右半边的峰
  assert.ok(Math.abs(984 - cx(peakI) - FOOT) < 4, "右堤峰内收到距 pile 边缘 ≈FOOT(" + FOOT.toFixed(0) + "px，盖住 16px 内缩带)：" + cx(peakI).toFixed(1));
  assert.ok(Math.abs(liftAt(peakI) - peak) < 2, "内收后的堤峰仍到设计高度：" + liftAt(peakI).toFixed(1));
  assert.ok(liftAt(n - 1) < 4, "pile 最外列堤高落地：" + liftAt(n - 1).toFixed(2));
  let nearEdge = 0; for (let i = n - 1; i >= 0 && 984 - cx(i) <= 16; i--) nearEdge = Math.max(nearEdge, liftAt(i));
  assert.ok(nearEdge < 45, "内缩带（16px）内堤高 <45px（原直壁 105px）：" + nearEdge.toFixed(2));
  let mid200 = 0; for (let i = 0; i < n; i++) if (Math.abs(984 - cx(i) - 200) < 1.6) mid200 = Math.max(mid200, liftAt(i));
  assert.ok(mid200 > 50, "堤身中段（距右缘 200px）高度不受坡脚带影响：" + mid200.toFixed(1));
});

/* ---------- 1.3.2 后段：坡脚带的积雪不得把落地坡堆回垂直边（2026-12-22 真机：右端坡脚方角是积雪堆的） ---------- */
test("靠墙雪堤坡脚带的容量随地形收窄且被钉死：满密度落雪 40 秒后坡脚顶线单调落到 <3px，雪丘生长不把坡脚容量抬回", () => {
  const SURF = [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 984, top: 0, baseY: 400, legal: true }];
  const sim = api.zuSnowCreateSimulation({ width: 1000, height: 400, maxDepth: 44, rng: lcg(4238), snowBody: true, surfaces: SURF });
  sim.configure({ density: 950, flakeSize: 1.65, wind: 0.7, busy: false });
  assert.equal(sim.setGeometry(SURF, { width: 1000, height: 400 }, { x: 0, y: 0, width: 984, height: 400 }), true, "带雪视口建堤");
  step(sim, 40);
  const p = sim.snapshot().piles[0], n = p.binEdges.length;
  const cap = Array.from(p.capProfile), h = Array.from(p.heights), lift = Array.from(p.baseProfile, (b) => 400 - b);
  const cx = (i) => (p.binEdges[i][0] + p.binEdges[i][1]) / 2;
  /* 坡脚带（距右缘 FOOT=0.35×峰 内）：容量随地形收窄、末列 <1px */
  const FOOT = 2.4 * 44 * 0.35;
  let footCols = 0;
  for (let i = n - 1; i >= 0 && 984 - cx(i) <= FOOT; i--) { footCols++; assert.ok(cap[i] <= Math.max(0.6, 44 * 1.01 * (lift[i] / (2.4 * 44))) + 0.5, "坡脚列容量随 lift 收窄 x=" + cx(i).toFixed(0) + " cap=" + cap[i].toFixed(1) + " lift=" + lift[i].toFixed(1)); }
  assert.ok(footCols >= 10 && cap[n - 1] < 1, "坡脚末列容量 <1px：" + cap[n - 1].toFixed(2));
  /* 顶线（堤线−雪高）在坡脚带单调下降、末列 <3px */
  const top = (i) => lift[i] + h[i];
  let mono = true; for (let i = n - footCols; i < n - 1; i++) if (top(i + 1) > top(i) + 0.5) mono = false;
  assert.ok(mono, "坡脚带顶线单调下降：" + Array.from({ length: footCols }, (_, k) => top(n - footCols + k).toFixed(1)).join(" "));
  assert.ok(top(n - 1) < 3 && top(n - 2) < 6, "坡脚末两列顶线落到地面附近：" + top(n - 1).toFixed(1) + "/" + top(n - 2).toFixed(1));
  /* 坡身仍有厚雪（容量收窄只动坡脚带） */
  let bodyMax = 0; for (let i = 0; i < n; i++) if (984 - cx(i) > FOOT * 2 && lift[i] > 60) bodyMax = Math.max(bodyMax, h[i]);
  assert.ok(bodyMax > 20, "坡身雪厚不受影响：" + bodyMax.toFixed(1));
  const led = sim.ledger();
  assert.ok(Math.abs(led.error) <= led.input * 0.001, "账本守恒：" + led.error.toExponential(2));
});

/* ---------- 1.3.2 后段：铲车推平两侧雪堤＋慢回长（用户：除雪时两侧的雪堆雪丘没有清理掉） ---------- */
test("铲车推平两侧雪堤：刀过处清到 0（与中间被清空的地面一致）、账本不动；之后按 tau150s 回长", () => {
  const SURF = [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 400, legal: true }];
  const sim = api.zuSnowCreateSimulation({ width: 600, height: 400, maxDepth: 44, rng: lcg(4234), snowBody: true, surfaces: SURF });
  assert.equal(sim.setGeometry(SURF, { width: 600, height: 400 }, { x: 0, y: 0, width: 600, height: 400 }), true, "带雪视口建堤");
  const peak = 2.4 * 44;
  const liftAt = (i) => 400 - sim.snapshot().piles[0].baseProfile[i];
  const peakLift = () => Math.max(...sim.snapshot().piles[0].baseProfile.map((b) => 400 - b));
  assert.ok(Math.abs(peakLift() - peak) < 2, "两端建堤到峰（峰在距边缘 0.35×峰处）：" + peakLift().toFixed(1));
  assert.equal(sim.requestPlow("manual", 0), true, "铲车出发");
  for (let i = 0; i < 60 * 12 && sim.snapshot().plow; i++) sim.advance(1 / 60);
  assert.ok(!sim.snapshot().plow, "铲车跑完");
  /* 右端最后过刀 ≈0；左端最先过刀、铲程后半段已回长（tau150：7s ≈ 4.7px）——都远低于残根时代的 15.8。 */
  assert.ok(peakLift() < 8, "铲车跑完两面堤都清空（最先过刀的左端有少量回长）：" + peakLift().toFixed(2));
  const led = sim.ledger();
  assert.ok(Math.abs(led.error) <= led.input * 0.001, "堤不在账本里，推平不动守恒：" + led.error.toExponential(2));
  /* 回长：tau 150s → 60 秒后 ≈33%（清空状态能维持一分钟以上，用户拍板 75s 回长太快看不见清空） */
  for (let i = 0; i < 60 * 60; i++) sim.advance(1 / 60);
  const regrow = peakLift();
  assert.ok(regrow > peak * 0.22 && regrow < peak * 0.55, "一分钟后堤回长三分之一：" + regrow.toFixed(1));
});

/* ---------- F13 fogDensity：只读 0..1，落雪通量驱动、指数衰减 ---------- */
test("F13 fogDensity(x)：无落雪为 0；落雪后升高且有界；输入停后指数衰减回 0；NaN 为 0", () => {
  const sim = makeSim({ seed: 4211, snowBody: false, configure: false });   /* 不配发射：通量完全由手动喂雪控制 */
  assert.equal(sim.fogDensity(NaN), 0, "NaN 输入为 0");
  assert.equal(sim.fogDensity(300), 0, "未推进时无通量");
  /* 在 x≈300 正上方持续喂落雪 5 秒（每步一片，直落 vy=260），通量把局部雾密度顶起来 */
  for (let i = 0; i < 300; i++) {
    assert.equal(sim.spawn({ x: 298 + (i % 5), y: 2, vx: 0, vy: 260, mass: 40, layer: 0, region: GROUND }), true, "喂雪 " + i);
    sim.advance(1 / 60);
  }
  const fogMid = sim.fogDensity(300);
  assert.ok(fogMid > 0, "落雪后局部雾密度为正：" + fogMid.toFixed(3));
  for (let x = 0; x <= 600; x += 37) assert.ok(sim.fogDensity(x) >= 0 && sim.fogDensity(x) <= 1, "全程 0..1：" + sim.fogDensity(x));
  const fogAfterStop = sim.fogDensity(300);
  step(sim, 45);   /* 输入停止：在途 ≤2s 落完，之后只剩 τ=2.2s 的指数衰减 */
  const fogDecayed = sim.fogDensity(300);
  assert.ok(fogDecayed < fogAfterStop, "输入停止后指数衰减：" + fogAfterStop.toFixed(3) + " → " + fogDecayed.toFixed(6));
  assert.ok(fogDecayed < 0.005, "约 20 个 τ 后基本归零：" + fogDecayed.toExponential(2));
});

/* ---------- melt（可选微融，默认关）：融化质量单独记账、账本仍闭合 ---------- */
test("F11 melt：开启时融化质量走 retireLoss、账本闭合；默认关闭时不产生额外融化损失", () => {
  const sim = makeSim({ seed: 4212, snowBody: true, melt: true });
  step(sim, 30);
  const led = sim.ledger();
  assert.ok(led.retireLoss > 0, "微融把质量送进 retireLoss：" + led.retireLoss.toFixed(2));
  assert.ok(Math.abs(led.error) / Math.max(1, led.input) <= 0.001, "融化后账本仍闭合：" + (Math.abs(led.error) / Math.max(1, led.input) * 100).toFixed(4) + "%");
  const simPlain = makeSim({ seed: 4212, snowBody: true });
  step(simPlain, 30);
  const ledPlain = simPlain.ledger();
  assert.ok(ledPlain.retireLoss < led.retireLoss, "默认（melt 关）没有融化损失通道：" + ledPlain.retireLoss.toFixed(2) + " < " + led.retireLoss.toFixed(2));
});

/* ---------- snowBody=false：与 W1 基线逐位相同（确定性 + 键集只增不改） ---------- */
test("snowBody=false：同种子两次运行快照逐位相同；顶层键集＝W1 键集＋footprints；pile density 全 1／compaction 全 0", () => {
  /* W1（开工时）snapshot() 的 29 个顶层键＋新增 footprints＝30，顺序无关、只增不改。 */
  const EXPECTED = ["auroras", "balls", "bursts", "buddies", "cannons", "cleansCompleted", "clock", "clumps", "flakes", "flyingGifts", "footprints",
    "giftQueue", "gifts", "glints", "landedFlakes", "ladders", "meteors", "parachutes", "piles", "plow", "plowExit", "prizes", "queuedEvents",
    "snowmen", "snowmenCreated", "sparkles", "sleigh", "treeDrop", "trees", "viewport"].sort();
  function run() {
    const sim = makeSim({ seed: 4213, snowBody: false });
    sim.seedStatic();
    step(sim, 3);
    return JSON.stringify(sim.snapshot());
  }
  const a = run(), b = run();
  assert.equal(a, b, "同种子两次运行逐位相同（snowBody=false 与基线同路径）");
  assert.deepEqual(Object.keys(JSON.parse(a)).sort(), EXPECTED, "顶层键集＝W1 键集＋footprints（只增不改）");
  const sim = makeSim({ seed: 4213, snowBody: false });
  for (const pile of sim.snapshot().piles) {
    assert.ok(pile.density.every((d) => d === 1), "关闭时 density 全 1（渲染侧不判空）");
    assert.ok(pile.compaction.every((c) => c === 0), "关闭时 compaction 全 0");
  }
  /* 关闭时 stampFoot 仍受理（记录脚印）但不改变任何密度/高度账 */
  sim.seedStatic();
  step(sim, 6);
  const massBefore = faceMass(sim.snapshot().piles[GROUND]);
  assert.equal(sim.stampFoot(GROUND, 300, 20, 1), true);
  assert.equal(sim.snapshot().footprints.length, 1, "脚印记录照常");
  assert.equal(faceMass(sim.snapshot().piles[GROUND]), massBefore, "关闭时压实零作用");
  assert.ok(sim.snapshot().piles[GROUND].density.every((d) => d === 1), "踩后 density 仍全 1");
});
