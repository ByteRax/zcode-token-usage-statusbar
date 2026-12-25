"use strict";
/* 摆件拖出输入框（雪景 1.2.5，用户要求：「圣诞树也要支持拖拽到输入框外，请你检查还有哪些不能拖拽或者放置到输入框外的元素」；
 * 2026-12-20 续：「雪人拖动后，不掉下来了」——松手处近处没有雪面时不再停在松手处，掉到正下方第一个能站的雪面）。
 *
 * 全部走真实调用链：固定种子的 zuSnowCreateSimulation（与 theme-snowfx-buddy-ladder 同一装载方式）里用真机形态的几何——
 * 檐口（输入卡片顶沿，上面有状态胶囊）＋贴着窗口底的地面（输入卡片是地面上的实体控件）——抓起、拖着走、松手，
 * 按模拟时钟推进，观测 snapshot() 的 trees／snowmen／gifts 与接触阴影清单。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function load(names, exported, globals) {
  const source = names.map((name) => pack.fragmentSource(name)).join("\n");
  const keys = Object.keys(globals || {});
  return new Function(...keys, source + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
const ALLOWED = Object.freeze({ snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 });
const W = 1200, LEDGE_Y = 640;
const CHIP = { x: 420, width: 110 };
const ROUND = { tl: 16, tr: 16, br: 16, bl: 16 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
/* 真机形态：输入卡片顶沿是檐口（上面一枚状态胶囊，胶囊同时也是自己的微表面）；卡片本身是地面上的实体控件；地面贴着窗口底。
 * 面序：檐口 0、胶囊 1、地面 2。 */
function world({ x0 = 220, x1 = 980, height = 800, groundX1 = 1184 } = {}) {
  const chipX = CHIP.x + (x0 - 220);
  return [
    { id: "L", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0, x1, top: LEDGE_Y - 80, baseY: LEDGE_Y, legal: true,
      radii: ROUND, supportSpan: { left: x0 + 9, right: x1 - 9 }, occluders: [{ role: "capsule", x: chipX, y: LEDGE_Y - 40, width: CHIP.width, height: 32, radii: ROUND }], allowed: ALLOWED },
    { id: "chip", epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", x0: chipX, x1: chipX + CHIP.width, top: LEDGE_Y - 80, baseY: LEDGE_Y - 8, legal: true,
      radii: ROUND, supportSpan: { left: chipX + 16, right: chipX + CHIP.width - 16 }, occluders: [], allowed: Object.assign({}, ALLOWED, { maxConcurrentActors: 1 }) },
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: groundX1, top: LEDGE_Y, baseY: height, legal: true,
      radii: FLAT, supportSpan: { left: 6, right: groundX1 - 6 }, allowed: ALLOWED,
      occluders: [{ role: "composer", x: x0, y: LEDGE_Y, width: x1 - x0, height: height - LEDGE_Y, radii: ROUND }] }
  ];
}
const LEDGE = 0, GROUND = 2;
function makeSim({ seed = 963, buddies = false, surfaces = null, height = 800, gifts = false } = {}) {
  surfaces = surfaces || world({ height });
  const { zuSnowCreateSimulation } = load(PHYS, ["zuSnowCreateSimulation"]);
  const sim = zuSnowCreateSimulation({ width: W, height, maxDepth: 24, surfaces, rng: lcg(seed), buddies,
    ledgeSnow: true, dockSnow: true, cornerSnow: true, snowViewport: { x: 0, y: 0, width: W, height } });
  assert.equal(sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }), true);
  assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts }), true);
  assert.equal(sim.configureSleigh({ enabled: true, autoRelease: false, intervalMin: 10, santa: true }), true);
  return sim;
}
const step = (sim, seconds) => { for (let i = 0; i < Math.round(seconds * 60); i++) sim.advance(1 / 60); };
const treeOf = (sim, id) => sim.snapshot().trees.find((t) => t.id === id);
const manOf = (sim, id) => sim.snapshot().snowmen.find((m) => m.id === id);
const giftOf = (sim, id) => sim.snapshot().gifts.find((g) => g.id === id);
/* 接触阴影清单（宿主给每个面一个矩形，与真实绘制同一份）：[x, y, 半宽, 半高, 强度] */
function contacts(sim, surfaces = world()) {
  const { raxSnowContactList } = load(["39-snow-display"], ["raxSnowContactList"]);
  const out = [];
  raxSnowContactList(sim.snapshot(), { surfaces: surfaces.map((s) => ({ rect: { x: s.x0, y: s.top, width: s.x1 - s.x0, height: s.baseY - s.top } })) }, out);
  return out;
}
/* 可见雪面顶（与物理层 pileSurfaceTop 同式：baseProfile − heights）：落点用例按它取距离，不写死数值（角落积雪会堆出侧翼雪丘）。 */
function surfaceTop(sim, region, x) {
  const pile = sim.snapshot().piles[region], edges = pile.binEdges, prof = pile.baseProfile, hs = pile.heights;
  let lo = 0, hi = edges.length - 1;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (x >= edges[mid][1]) lo = mid + 1; else hi = mid; }
  return prof[lo] - (hs ? hs[lo] : 0);
}
/* 雪橇沿檐口撒礼（真机入口，不直接往场景里塞礼物）：等到檐口上有第 n 件落定的礼物；上一趟撒完了还不够就再放一趟。 */
function restingGift(sim, n = 1) {
  const ledgeGifts = () => sim.snapshot().gifts.filter((g) => g.resting && g.region === LEDGE);
  let t = 0;
  while (t < 60 * 40) {
    if (!sim.snapshot().sleigh && ledgeGifts().length < n) sim.requestSleigh("manual", LEDGE);
    sim.advance(1 / 60); t++;
    if (!sim.snapshot().sleigh && ledgeGifts().length >= n) return ledgeGifts()[n - 1];
  }
  return null;
}

/* ------------------------------------------------------------------ 树：松手就掉下来 */
test("D01 树拖到没有雪面的地方（对话区上空）就掉下来：松手那一刻还在松手的高度，随后落到正下方的檐口雪面上，成了用户摆件、照常出镜、脚回到接触阴影清单里；拖回雪面附近照旧种回雪面", () => {
  const sim = makeSim(); step(sim, 0.5);
  const tree = sim.snapshot().trees[0];
  assert.ok(tree && tree.region === LEDGE, "檐口上有一棵树");
  assert.ok(contacts(sim).some((c) => Math.abs(c[0] - tree.x) < 30 && Math.abs(c[1] - tree.baseY) < 1), "对照：站在檐口雪面上的树，树脚在接触阴影清单里");
  const id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.ok(id, "抓起树");
  assert.equal(sim.dragTree(id, 600, 200), true);
  assert.equal(sim.releaseTree(), true, "松在离任何雪面都超过 120px 的半空：掉下去（以前停在松手处，更早是弹回原位）");
  const plantY = surfaceTop(sim, LEDGE, 600);
  let now = treeOf(sim, id);
  assert.deepEqual([now.x, now.baseY, now.region, now.user, now.pinned], [600, 200, LEDGE, true, undefined], "松手那一刻还在松手的高度、已经归到正下方的面上：" + JSON.stringify(now));
  assert.deepEqual([sim.decorItem(id).region, sim.decorItem(id).x, sim.decorItem(id).user], [LEDGE, 600, true], "落点登记进了分配器：用户摆件，永远有位、不占自动预算");
  step(sim, 0.25);
  now = treeOf(sim, id);
  assert.ok(now.baseY > 240 && now.baseY < LEDGE_Y - 150, "0.25 秒后落了一程、还没到——不是瞬间贴到雪面，也不是停在半空：" + now.baseY);
  step(sim, 1);
  now = treeOf(sim, id);
  assert.deepEqual([now.x, now.region, now.user], [600, LEDGE, true], "落在松手处正下方的檐口雪面上（横向不挪）：" + JSON.stringify(now));
  assert.ok(Math.abs(now.baseY - plantY) < 2, "树脚在雪面顶上：" + JSON.stringify([now.baseY, plantY]));
  assert.ok(contacts(sim).some((c) => Math.abs(c[0] - 600) < 1 && Math.abs(c[1] - now.baseY) < 1), "落到雪面上以后，树脚回到接触阴影清单里");
  assert.equal(sim.grabTreeAt(600, now.baseY), id, "落定的树还能抓");
  assert.equal(sim.dragTree(id, 300, 600), true);
  assert.equal(sim.releaseTree(), true);
  step(sim, 1.5);
  now = treeOf(sim, id);
  assert.deepEqual([now.region, now.user], [LEDGE, true], "拖回檐口雪面附近：种回雪面");
  assert.ok(Math.abs(now.x - 300) < 1 && now.baseY > LEDGE_Y - 40 && now.baseY <= LEDGE_Y + 1e-6, "落在檐口的雪面上：" + JSON.stringify([now.x, now.baseY]));
});

test("D01b 树落到状态胶囊正下方就落在胶囊顶上：竖直下落、横向不挪，站在顶上不挡胶囊的字；落定后也不再被胶囊行避让挪走", () => {
  const sim = makeSim(); step(sim, 0.5);
  const tree = sim.snapshot().trees[0], id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.ok(id, "抓起树");
  assert.equal(sim.dragTree(id, 475, 200), true);   /* 状态胶囊 420–530 的正上方 400px 处 */
  assert.equal(sim.releaseTree(), true, "落点罩在胶囊上：落在它顶上");
  let now = treeOf(sim, id);
  assert.deepEqual([now.region, now.x, now.baseY, now.user], [1, 475, 200, true], "落点定在胶囊顶上、横向不挪，从松手的高度照着这条竖线往下掉：" + JSON.stringify(now));
  assert.deepEqual([sim.decorItem(id).region, sim.decorItem(id).user], [1, true], "落点登记进了分配器（胶囊面）");
  step(sim, 0.25);
  assert.equal(treeOf(sim, id).x, 475, "下落途中横向不挪：" + JSON.stringify(treeOf(sim, id)));
  step(sim, 1);   /* 其间分配器对账四次 */
  now = treeOf(sim, id);
  assert.deepEqual([now.region, now.x], [1, 475], "落在胶囊顶上，不再被胶囊行避让挪走：" + JSON.stringify(now));
  assert.ok(Math.abs(now.baseY - surfaceTop(sim, 1, 475)) < 3, "树脚在胶囊顶的雪面上：" + JSON.stringify([now.baseY, surfaceTop(sim, 1, 475)]));
});

test("D01c 树落到另一棵树顶上就滑到旁边的空位（与同面的树相距 ≥24px），不叠在一起、也不回原位", () => {
  const plain = world().filter((s) => s.kind !== "capsule");   /* 没有状态胶囊的世界：只考同类让位（有胶囊的话会落在胶囊顶上，见 D01b） */
  plain[LEDGE].occluders = [];
  const sim = makeSim({ surfaces: plain }); step(sim, 1);
  assert.equal(sim.addTree(), true, "面板「加树」：檐口上再种一棵用户树");
  step(sim, 0.5);
  const all = sim.snapshot().trees, manual = all.find((t) => t.id.indexOf("tree.manual.") === 0);
  assert.ok(manual && manual.region === LEDGE, "前提：新树在檐口上：" + JSON.stringify(manual));
  const tree = all.find((t) => t.id.indexOf("tree.manual.") !== 0 && t.region === LEDGE);
  assert.ok(tree, "前提：原先那棵树也在檐口上");
  const id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.ok(id, "抓起原先那棵树");
  assert.equal(sim.dragTree(id, manual.x, 200), true);   /* 新树的正上方 */
  assert.equal(sim.releaseTree(), true);
  step(sim, 1);
  const now = treeOf(sim, id);
  assert.deepEqual([now.region, now.user], [LEDGE, true], "落在檐口上（没回原位）：" + JSON.stringify(now));
  assert.ok(Math.abs(now.x - manual.x) >= 24 - 1e-6 && Math.abs(now.x - manual.x) <= 60, "滑到新树旁边的空位（24–60px 之内）：" + JSON.stringify([now.x, manual.x]));
  assert.ok(sim.snapshot().trees.every((t) => t.id === id || t.region !== LEDGE || Math.abs(t.x - now.x) >= 24 - 1e-6), "与檐口上每一棵树都相距 ≥24px：" + JSON.stringify(sim.snapshot().trees.map((t) => [t.id, Math.round(t.x)])));
});

test("D02 落在输入卡片内部的照旧不收、回原位；正下方根本没有能落的雪面（卡片内部深处、侧栏上方）也回原位，不掉进去；落在状态胶囊上的落在胶囊顶上", () => {
  const sim = makeSim({ gifts: true }); step(sim, 0.5);
  assert.equal(sim.spawnSnowmanNow(LEDGE), true, "面板「堆个雪人」"); step(sim, 0.5);
  const gift = restingGift(sim);
  assert.ok(gift, "前提：有一件落定的礼物");
  const tree = sim.snapshot().trees[0], id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.ok(id);
  const refuse = (x, y, why) => {
    assert.equal(sim.grabTreeAt(treeOf(sim, id).x, treeOf(sim, id).baseY), id, "抓起：" + why);
    assert.equal(sim.dragTree(id, x, y), true);
    assert.equal(sim.releaseTree(), false, why);
    const back = treeOf(sim, id);
    assert.deepEqual([back.pinned, back.x, back.baseY], [undefined, tree.x, tree.baseY], "回抓起前原位：" + why);
  };
  refuse(600, 770, "松在输入卡片内部、离两面都在 120px 内（不留在卡片里）");
  /* 礼物、雪人同一条规矩 */
  const gid = sim.grabGiftAt(gift.x, gift.y);
  assert.equal(sim.dragGift(gid, 600, 770), true);
  assert.equal(sim.releaseGift(), false, "礼物松在输入卡片内部：不收");
  assert.deepEqual([giftOf(sim, gid).x, giftOf(sim, gid).region, giftOf(sim, gid).resting], [gift.x, LEDGE, true], "礼物回原处、照旧落定");
  const man = sim.snapshot().snowmen[0], mid = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.equal(sim.dragSnowman(mid, 600, 770), true);
  assert.equal(sim.releaseSnowman(), false, "雪人松在输入卡片内部：不收");
  assert.deepEqual([manOf(sim, mid).x, manOf(sim, mid).bottomY], [man.x, man.bottomY], "雪人回原处");
  /* 落在状态胶囊上（离檐口雪面不到 120px、罩在胶囊 ±16px 内）：落在胶囊顶上 */
  assert.equal(sim.grabGiftAt(giftOf(sim, gid).x, giftOf(sim, gid).y), gid, "重新抓住礼物");
  assert.equal(sim.dragGift(gid, 475, 600), true);
  assert.equal(sim.releaseGift(), true, "礼物松在状态胶囊正上方 40px：落在胶囊顶上");
  assert.deepEqual([giftOf(sim, gid).region, giftOf(sim, gid).x], [1, 475], JSON.stringify(giftOf(sim, gid)));
  assert.equal(sim.grabSnowmanAt(man.x, man.bottomY - 10), mid);
  assert.equal(sim.dragSnowman(mid, 475, 560), true);
  assert.equal(sim.releaseSnowman(), true, "雪人松在状态胶囊正上方、离檐口雪面 80px：落在胶囊顶上");
  assert.deepEqual([manOf(sim, mid).region, manOf(sim, mid).x], [1, 475], JSON.stringify(manOf(sim, mid)));
  /* 没有地面的世界（输入卡片贴着窗口底）：卡片内部深处离唯一的雪面超过 120px，唯一的面还在落点上方——正下方没有能落的雪面 */
  const bare = world().slice(0, 2), sim2 = makeSim({ surfaces: bare }); step(sim2, 0.5);
  const tree2 = sim2.snapshot().trees[0], id2 = sim2.grabTreeAt(tree2.x, tree2.baseY);
  assert.equal(sim2.dragTree(id2, 600, 775), true);
  assert.equal(sim2.releaseTree(), false, "卡片内部深处（离檐口 135px）：不收");
  assert.deepEqual([treeOf(sim2, id2).x, treeOf(sim2, id2).baseY], [tree2.x, tree2.baseY], "回抓起前原位");
  /* 地面从 x=300 才开始（左边是侧栏）：放到侧栏上方，正下方没有任何雪面 */
  const side = world(); side[GROUND].x0 = 300;
  const sim3 = makeSim({ surfaces: side }); step(sim3, 0.5);
  const tree3 = sim3.snapshot().trees[0], id3 = sim3.grabTreeAt(tree3.x, tree3.baseY);
  assert.equal(sim3.dragTree(id3, 150, 300), true);
  assert.equal(sim3.releaseTree(), false, "侧栏上方：正下方没有雪面，不收");
  assert.deepEqual([treeOf(sim3, id3).x, treeOf(sim3, id3).baseY], [tree3.x, tree3.baseY], "回抓起前原位");
});

test("D03 拖到输入卡片旁边：离地面远的半空松手就掉到地面上（跨面）；树基挨着卡片侧沿（罩在 ±16px 内）就滑到卡片外的空位；贴近地面松手照旧种到地面上", () => {
  /* 卡片 260px 高：卡片两侧、离地面 500px 的半空 */
  const sim = makeSim({ height: 900 }); step(sim, 0.5);
  const tree = sim.snapshot().trees[0], id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.ok(id);
  const groundTop = surfaceTop(sim, GROUND, 150), nearY = Math.round(groundTop - 60);
  assert.ok(groundTop > 780 && 300 < LEDGE_Y, "前提：x=150 在卡片旁边（檐口的横向范围不包含它），地面在 780 以下：" + groundTop);
  assert.equal(sim.dragTree(id, 150, 300), true);
  assert.equal(sim.releaseTree(), true);
  let now = treeOf(sim, id);
  assert.deepEqual([now.x, now.baseY, now.region, now.user], [150, 300, GROUND, true], "松手那一刻还在松手的高度、已经归到地面上（正下方只有地面）");
  step(sim, 2);
  now = treeOf(sim, id);
  assert.deepEqual([now.x, now.region, now.user], [150, GROUND, true], "卡片左侧：掉到地面上");
  assert.ok(Math.abs(now.baseY - groundTop) < 3, "落在地面的雪面上：" + JSON.stringify([now.baseY, groundTop]));
  assert.equal(sim.grabTreeAt(150, now.baseY), id);
  assert.equal(sim.dragTree(id, 208, 300), true);
  assert.equal(sim.releaseTree(), true, "树基在卡片左沿外 12px：落点罩在卡片侧沿里，滑到外面的空位");
  step(sim, 2);
  now = treeOf(sim, id);
  assert.deepEqual([now.x, now.region], [202, GROUND], "滑到卡片侧沿罩外最近的空位：" + JSON.stringify(now));
  assert.equal(sim.grabTreeAt(202, now.baseY), id);
  assert.equal(sim.dragTree(id, 150, nearY), true);
  const plantY = surfaceTop(sim, GROUND, 150);
  assert.equal(sim.releaseTree(), true);
  step(sim, 1.5);
  now = treeOf(sim, id);
  assert.deepEqual([now.region], [GROUND], "卡片左侧、贴近地面：种到地面上");
  assert.ok(Math.abs(now.x - 150) < 1 && Math.abs(now.baseY - plantY) < 3, "落在松手时地面的雪面上：" + JSON.stringify([now.x, now.baseY, plantY]));
});

test("D03b 对话区里悬着一枚状态胶囊（胶囊微表面）：从它上面、或者压着它松手的树掉在它的顶上，不掉下去、也不回原位", () => {
  const surfaces = world();
  surfaces.push({ id: "high", epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", x0: 500, x1: 600, top: 280, baseY: 312, legal: true,
    radii: ROUND, supportSpan: { left: 516, right: 584 }, occluders: [], allowed: Object.assign({}, ALLOWED, { maxConcurrentActors: 1 }) });
  const HIGH = 3;
  const sim = makeSim({ surfaces }); step(sim, 0.5);
  const tree = sim.snapshot().trees[0], id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.equal(sim.dragTree(id, 540, 250), true);
  assert.equal(sim.releaseTree(), true, "悬浮胶囊上方 30px 松手：掉下去");
  let now = treeOf(sim, id);
  assert.deepEqual([now.region, now.x, now.baseY], [HIGH, 540, 250], "落点定在这颗胶囊的顶上，从松手的高度往下掉：" + JSON.stringify(now));
  step(sim, 1);
  now = treeOf(sim, id);
  assert.deepEqual([now.region, now.x], [HIGH, 540], "停在悬浮胶囊的顶上：" + JSON.stringify(now));
  assert.ok(Math.abs(now.baseY - surfaceTop(sim, HIGH, 540)) < 3, "树脚在胶囊顶上：" + JSON.stringify([now.baseY, surfaceTop(sim, HIGH, 540)]));
  assert.equal(sim.grabTreeAt(540, now.baseY), id);
  assert.equal(sim.dragTree(id, 540, 300), true);
  assert.equal(sim.releaseTree(), true, "树基压着悬浮胶囊（胶囊顶上方 12px）：落在它顶上");
  step(sim, 1);
  assert.deepEqual([treeOf(sim, id).region, treeOf(sim, id).x], [HIGH, 540]);
});

/* ------------------------------------------------------------------ 雪人 */
test("D04 雪人同一条规则：拖到没有雪面的地方就掉到正下方的雪面上，完整不碎；落在状态胶囊上的落在胶囊顶上、横向不挪", () => {
  const sim = makeSim(); step(sim, 0.5);
  assert.equal(sim.spawnSnowmanNow(LEDGE), true, "面板「堆个雪人」");
  step(sim, 0.5);
  const man = sim.snapshot().snowmen[0], r0 = Math.sqrt(man.masses[0] / (Math.PI * 0.7));
  const id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.ok(id, "抓起雪人");
  assert.equal(sim.dragSnowman(id, 600, 200), true);
  assert.equal(sim.releaseSnowman(), true, "松在对话区上空：掉下去");
  let now = manOf(sim, id);
  assert.deepEqual([now.x, now.bottomY, now.user, now.pinned, now.masses.length], [600, 200, true, undefined, 3], "松手那一刻还在松手的高度：" + JSON.stringify(now));
  step(sim, 0.3);
  assert.ok(manOf(sim, id).bottomY > 240 && manOf(sim, id).bottomY < LEDGE_Y - 100, "0.3 秒后落了一程、还没到：" + manOf(sim, id).bottomY);
  step(sim, 1.5);   /* 其间分配器对账六次 */
  now = manOf(sim, id);
  assert.deepEqual([now.x, now.region, now.user, now.masses.length], [600, LEDGE, true, 3], "落在松手处正下方的檐口雪面上，完整不碎：" + JSON.stringify(now));
  assert.ok(Math.abs(now.bottomY - (surfaceTop(sim, LEDGE, 600) - r0)) < 2, "雪人的脚在雪面顶上：" + JSON.stringify([now.bottomY]));
  const ys = []; for (let i = 0; i < 60; i++) { sim.advance(1 / 60); ys.push(manOf(sim, id).bottomY); }   /* 其间分配器对账四次 */
  assert.ok(ys.every((y) => Math.abs(y - ys[0]) < 0.5), "落定以后稳稳站着（对账不会把它重新 armed 成下落）：" + JSON.stringify([ys[0], Math.min.apply(null, ys), Math.max.apply(null, ys)]));
  assert.equal(sim.grabSnowmanAt(600, manOf(sim, id).bottomY - 10), id);
  assert.equal(sim.dragSnowman(id, 475, 200), true);
  assert.equal(sim.releaseSnowman(), true, "状态胶囊正上方 400px：掉下去，落在胶囊顶上");
  now = manOf(sim, id);
  assert.deepEqual([now.x, now.bottomY, now.region], [475, 200, 1], "落点定在胶囊顶上、横向不挪，从松手的高度往下掉：" + JSON.stringify(now));
  step(sim, 1.5);
  now = manOf(sim, id);
  assert.deepEqual([now.x, now.region, now.masses.length], [475, 1, 3], "停在胶囊顶上，完整不碎：" + JSON.stringify(now));
  assert.ok(Math.abs(now.bottomY - (surfaceTop(sim, 1, 475) - r0)) < 2, "雪人的脚在胶囊顶的雪面上：" + JSON.stringify([now.bottomY, surfaceTop(sim, 1, 475)]));
  assert.equal(sim.grabSnowmanAt(now.x, now.bottomY - 10), id);
  assert.equal(sim.dragSnowman(id, 100, 690), true);
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 1.5);
  now = manOf(sim, id);
  assert.deepEqual([now.region, now.masses.length], [GROUND, 3], "卡片左侧贴近地面：完整落到地面上，不碎");
  /* 卡片 260px 高：卡片左侧、离地面 500px 的半空。落点挨着卡片侧沿（罩在 ±16px 内）就滑到卡片外的空位；整个身子在卡片外面就落在原地 */
  const tall = makeSim({ height: 900 }); step(tall, 0.5);
  assert.equal(tall.spawnSnowmanNow(LEDGE), true); step(tall, 0.5);
  const man2 = tall.snapshot().snowmen[0], id2 = tall.grabSnowmanAt(man2.x, man2.bottomY - 10);
  assert.equal(tall.dragSnowman(id2, 212, 300), true);
  assert.equal(tall.releaseSnowman(), true, "卡片左侧的半空：掉下去");
  step(tall, 2);
  let now2 = manOf(tall, id2);
  assert.deepEqual([now2.x, now2.region, now2.masses.length], [200, GROUND, 3], "落点罩在卡片侧沿里：滑到卡片外最近的空位，完整落在地面上：" + JSON.stringify(now2));
  assert.equal(tall.grabSnowmanAt(200, now2.bottomY - 10), id2);
  assert.equal(tall.dragSnowman(id2, 190, 300), true);
  assert.equal(tall.releaseSnowman(), true, "整个身子在卡片左沿之外：落在松手处正下方");
  step(tall, 2);
  now2 = manOf(tall, id2);
  assert.deepEqual([now2.x, now2.region, now2.masses.length], [190, GROUND, 3], "落在地面上：" + JSON.stringify(now2));
});

test("D04c 伙伴堆的自动雪人拖到没有雪面的地方松手：掉到正下方的雪面上，成了用户摆件", () => {
  /* 去掉胶囊微表面：不然小狗一上来就坐到胶囊顶上，欢迎雪人按伙伴所在的面落位、胶囊面不收雪人，就堆不成 */
  const sim = makeSim({ buddies: true, surfaces: world().filter((s) => s.kind !== "capsule") });
  sim.setBuddyCounts({ buddyPuppy: 1, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 });
  let auto = null;
  for (let t = 0; t < 60 * 10 && !auto; t++) { sim.advance(1 / 60); auto = sim.snapshot().snowmen.find((m) => !m.user) || null; }
  assert.ok(auto, "前提：伙伴堆了一个自动雪人（欢迎雪人）");
  assert.equal(auto.region, LEDGE, "前提：自动雪人在檐口上：" + JSON.stringify(auto));
  const id = sim.grabSnowmanAt(auto.x, auto.bottomY - 10);
  assert.ok(id, "抓起自动雪人");
  assert.equal(sim.dragSnowman(id, 600, 200), true);
  assert.equal(sim.releaseSnowman(), true, "松在对话区上空：掉下去");
  assert.deepEqual([manOf(sim, id).user, manOf(sim, id).x, manOf(sim, id).bottomY], [true, 600, 200], "松手那一刻：已经算用户摆件（以后超预算也不回收），从松手的高度往下掉：" + JSON.stringify(manOf(sim, id)));
  assert.deepEqual([sim.decorItem("snowman." + id).region, sim.decorItem("snowman." + id).user], [LEDGE, true], "落点登记进了分配器");
  step(sim, 2);
  assert.deepEqual([manOf(sim, id).region, manOf(sim, id).user, manOf(sim, id).masses.length], [LEDGE, true, 3], "落在檐口雪面上，完整不碎：" + JSON.stringify(manOf(sim, id)));
});

test("D04b 窄檐口上已有两个雪人夹着落点、行里再没有空位：掉到输入卡片旁边的地面上（离落点近的一侧），完整不碎，不叠到别的雪人身上", () => {
  const sim = makeSim({ surfaces: world({ x0: 220, x1: 320 }) }); step(sim, 0.5);
  assert.equal(sim.spawnSnowmanNow(LEDGE), true, "第一个雪人"); step(sim, 0.3);
  assert.equal(sim.spawnSnowmanNow(LEDGE), true, "第二个雪人"); step(sim, 0.3);
  const place = (man, x) => {   /* 贴近雪面放下：种到指定的 x 上 */
    const id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
    assert.ok(id, "抓起雪人：" + JSON.stringify(man));
    assert.equal(sim.dragSnowman(id, x, LEDGE_Y - 5), true);
    assert.equal(sim.releaseSnowman(), true, "雪人种到 x=" + x);
    step(sim, 1);
  };
  let [a, b] = sim.snapshot().snowmen;
  place(b, 284); place(a, 250);
  [a, b] = sim.snapshot().snowmen;
  assert.ok(Math.abs(a.x - 250) < 1 && Math.abs(b.x - 284) < 1 && a.region === LEDGE && b.region === LEDGE, "前提：两个雪人在檐口上相距 34px：" + JSON.stringify([a.x, b.x]));
  assert.equal(sim.spawnSnowmanNow(GROUND), true, "地面上再堆一个，等会儿拖上去"); step(sim, 0.3);
  const c = sim.snapshot().snowmen.find((m) => m.region === GROUND);
  assert.ok(c, "前提：第三个雪人在地面上：" + JSON.stringify(sim.snapshot().snowmen));
  const cid = sim.grabSnowmanAt(c.x, c.bottomY - 10), r0 = Math.sqrt(c.masses[0] / (Math.PI * 0.7));
  assert.equal(sim.dragSnowman(cid, 267, 200), true);   /* 两个雪人正中间的上方：离两边各 17px */
  assert.equal(sim.releaseSnowman(), true, "行里站不下：掉到卡片旁边的地面上");
  const back = manOf(sim, cid);
  assert.ok(Math.abs(back.x - (220 - 16 - r0)) < 1e-6 && back.region === GROUND && back.bottomY === 200, "落点定在卡片左侧的地面上空（离落点近的一侧：左 80px、右 86px），从松手的高度往下掉：" + JSON.stringify(back));
  step(sim, 2);
  const now = manOf(sim, cid);
  assert.deepEqual([now.region, Math.round(now.x), now.masses.length], [GROUND, Math.round(220 - 16 - r0), 3], "完整落在卡片旁边的地面上，不碎：" + JSON.stringify(now));
  assert.ok(Math.abs(now.bottomY - (surfaceTop(sim, GROUND, now.x) - r0)) < 2, "雪人的脚在地面的雪面上：" + now.bottomY);
  assert.ok(sim.snapshot().snowmen.filter((m) => m.region === LEDGE).every((m) => Math.abs(m.x - 250) < 1 || Math.abs(m.x - 284) < 1), "檐口上的两个雪人没被动过");
});

/* ------------------------------------------------------------------ 礼物 */
test("D05 礼物能拖走：拖到没有雪面的地方松手就掉到正下方的雪面上停住，成了用户摆件、不再 36 秒淡出；轻点（按住没动就松手）照旧打开；贴近雪面松手照旧落到雪面停住", () => {
  const sim = makeSim({ gifts: true });
  const g1 = restingGift(sim);
  assert.ok(g1, "前提：雪橇撒下一件落定的礼物：" + JSON.stringify(sim.snapshot().gifts));
  assert.equal(sim.grabGiftAt(g1.x + 40, g1.y), null, "离礼物 40px 按不到");
  assert.equal(sim.grabGiftAt(g1.x + 15, g1.y - 10), g1.id, "按在礼身边上（离中心 18px）也算按到");
  assert.equal(sim.releaseGift(), false, "这次只是量命中范围：原样放回");
  const id1 = sim.grabGiftAt(g1.x, g1.y);
  assert.equal(id1, g1.id, "按住礼物抓起");
  assert.equal(sim.dragGift(id1, 600, 200), true);
  step(sim, 1);
  let now = giftOf(sim, id1);
  assert.deepEqual([now.x, now.y, now.carried, now.user, now.pinned], [600, 200, true, false, undefined], "手里的礼物跟指针走、不吃重力");
  assert.equal(sim.releaseGift(), true, "松在对话区上空");
  now = giftOf(sim, id1);
  assert.deepEqual([now.x, now.y, now.region, now.user, now.resting], [600, 200, LEDGE, true, false], "松手那一刻还在松手的高度、已经开始往下掉：" + JSON.stringify(now));
  step(sim, 40);
  now = giftOf(sim, id1);
  assert.ok(now, "40 秒后还在（自动礼物 36 秒就淡出）");
  assert.deepEqual([now.x, now.region, now.user, now.resting, now.fading], [600, LEDGE, true, true, 0], "落在檐口雪面上停住，不淡出：" + JSON.stringify(now));
  assert.ok(Math.abs(now.y - (surfaceTop(sim, LEDGE, 600) - 3)) < 4, "停在檐口的雪面上：" + JSON.stringify([now.x, now.y]));
  assert.equal(sim.grabGiftAt(now.x, now.y), id1, "再按住");
  assert.equal(sim.openGiftAt(now.x, now.y), true, "按住没动就松手＝打开");
  assert.equal(giftOf(sim, id1), undefined, "礼物打开了");
  const g2 = restingGift(sim);
  assert.ok(g2, "又等到一件落定的礼物");
  const id2 = sim.grabGiftAt(g2.x, g2.y);
  assert.equal(sim.dragGift(id2, 100, 690), true);
  assert.equal(sim.releaseGift(), true);
  assert.deepEqual([giftOf(sim, id2).y, giftOf(sim, id2).resting, giftOf(sim, id2).region], [690, false, GROUND], "松手那一刻还在松手的高度：从这儿落到地面上（不是瞬间贴到雪面）");
  step(sim, 40);
  now = giftOf(sim, id2);
  assert.deepEqual([now.region, now.user, now.resting, now.fading], [GROUND, true, true, 0], "卡片左侧贴近地面：落到地面上停住，不淡出：" + JSON.stringify(now));
  assert.ok(Math.abs(now.x - 100) < 1 && Math.abs(now.y - (surfaceTop(sim, GROUND, 100) - 3)) < 4, "停在地面雪面上：" + JSON.stringify([now.x, now.y]));
});

test("D05b 下落途中的礼物伙伴不接（只认落定的）；落到檐面上落定以后才被旁边的伙伴捡走", () => {
  const sim = makeSim({ buddies: true, gifts: true });
  sim.setBuddyCounts({ buddyPuppy: 1, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 });
  const g1 = restingGift(sim);
  assert.ok(g1, "前提：雪橇撒下一件落定的礼物");
  const id1 = sim.grabGiftAt(g1.x, g1.y);
  assert.equal(id1, g1.id, "按住礼物抓起");
  assert.equal(sim.dragGift(id1, 600, 200), true);
  assert.equal(sim.releaseGift(), true, "松在对话区上空");
  /* 把小狗放到檐口上、正对着下面那件还在下落的礼物 */
  const puppy = sim.snapshot().buddies[0];
  assert.equal(sim.grabBuddy(puppy.x, puppy.y - 24), puppy.id);
  assert.equal(sim.dragBuddy(600, 600, 1 / 60), true);
  assert.equal(sim.releaseBuddy(600, 600), true);
  step(sim, 0.3);
  let now = giftOf(sim, id1);
  assert.ok(now && now.resting === false && now.y < 400, "落下途中还在半空、没被接走：" + JSON.stringify(now));
  let t = 0;
  while (t < 60 * 20 && giftOf(sim, id1)) { sim.advance(1 / 60); t++; }
  assert.equal(giftOf(sim, id1), undefined, "落到檐面落定后，被旁边的伙伴捡走了（对照：落定的礼物照旧会被捡）");
});

test("D06 礼物落到状态胶囊上：落在胶囊顶上停住、成了用户摆件；对话区里悬着一枚状态胶囊：从它上面松手落在它顶上，在它旁边松手照旧落到下方檐面", () => {
  const sim = makeSim({ gifts: true });
  const g = restingGift(sim);
  assert.ok(g, "前提：有一件落定的礼物");
  const id = sim.grabGiftAt(g.x, g.y);
  assert.equal(sim.dragGift(id, 475, 600), true);
  assert.equal(sim.releaseGift(), true, "罩在胶囊上：落在胶囊顶上");
  let now = giftOf(sim, id);
  assert.deepEqual([now.region, now.x, now.user, now.resting], [1, 475, true, false], "松手那一刻：归到胶囊面上、从松手的高度往下掉：" + JSON.stringify(now));
  step(sim, 4);
  now = giftOf(sim, id);
  assert.deepEqual([now.region, now.x, now.resting, now.user], [1, 475, true, true], "停在胶囊顶上：" + JSON.stringify(now));
  assert.ok(Math.abs(now.y - (surfaceTop(sim, 1, 475) - 3)) < 2, "礼身一半埋在胶囊顶的雪面上：" + JSON.stringify([now.y, surfaceTop(sim, 1, 475)]));
  /* 对话区里悬着一枚状态胶囊（胶囊微表面）：礼身压着它松手，落在它顶上 */
  const surfaces = world(); step(sim, 20);
  surfaces.push({ id: "high", epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", x0: 500, x1: 600, top: 280, baseY: 312, legal: true,
    radii: ROUND, supportSpan: { left: 516, right: 584 }, occluders: [], allowed: Object.assign({}, ALLOWED, { maxConcurrentActors: 1 }) });
  assert.equal(sim.setGeometry(surfaces, { width: W, height: 800 }, null), true);
  assert.deepEqual([giftOf(sim, id).region, giftOf(sim, id).x, giftOf(sim, id).resting], [1, 475, true], "几何变更后还停在胶囊顶上");
  const g2 = anotherGift(sim, [g.id]), id2 = g2 && g2.id;
  assert.ok(g2, "又等到一件落定的礼物");
  const at2 = giftOf(sim, id2);
  assert.equal(sim.grabGiftAt(at2.x, at2.y), id2);
  assert.equal(sim.dragGift(id2, 560, 250), true);
  assert.equal(sim.releaseGift(), true, "悬浮胶囊上方 30px：落在它顶上");
  step(sim, 4);
  now = giftOf(sim, id2);
  assert.deepEqual([now.region, now.x, now.resting, now.user], [3, 560, true, true], "停在悬浮胶囊顶上：" + JSON.stringify(now));
  assert.equal(sim.grabGiftAt(560, now.y), id2);
  assert.equal(sim.dragGift(id2, 640, 300), true);
  assert.equal(sim.releaseGift(), true, "礼身在悬浮胶囊右侧之外 40px：正下方的檐面有空位，落在檐面上");
  step(sim, 4);
  now = giftOf(sim, id2);
  assert.deepEqual([now.region, now.x, now.resting, now.user], [LEDGE, 640, true, true], "落在檐口雪面上：" + JSON.stringify(now));
  const g3 = anotherGift(sim, [g.id, id2]), id3 = g3 && g3.id;
  assert.ok(g3, "再等到一件落定的礼物");
  const at4 = giftOf(sim, id3);
  assert.equal(sim.grabGiftAt(at4.x, at4.y), id3);
  assert.equal(sim.dragGift(id3, 475, 540), true);
  assert.equal(sim.releaseGift(), true, "状态胶囊正上方 100px，可顶上已经停着一件礼物：不叠上去");
  step(sim, 4);
  now = giftOf(sim, id3);
  assert.deepEqual([now.region, now.resting, now.user], [LEDGE, true, true], "顺檐面滑到胶囊罩沿外的空位上：" + JSON.stringify(now));
  assert.ok(now.x <= 404 || now.x >= 546, "不在胶囊（420–530）的 ±16px 罩沿里：" + now.x);
  assert.ok(Math.abs(now.x - 475) >= 18, "离胶囊顶上那件礼物至少 18px：" + now.x);
  assert.deepEqual([giftOf(sim, id).region, giftOf(sim, id).x], [1, 475], "先落下的那件还在胶囊顶上");
});

/* ------------------------------------------------------------------ 几何变更 */
test("D07 下落中的树／雪人／礼物遇上几何变更：都还在，落到各自的面上，雪人不碎", () => {
  const sim = makeSim({ gifts: true });
  step(sim, 0.5);
  assert.equal(sim.spawnSnowmanNow(LEDGE), true);
  step(sim, 0.5);
  const gift = restingGift(sim);   /* 等雪橇撒礼期间雪在积：树和雪人的坐标等拿到礼物后再读 */
  const tree = sim.snapshot().trees[0], man = sim.snapshot().snowmen[0];
  assert.ok(tree && man && gift, "前提：树、雪人、落定的礼物各一");
  const tid = sim.grabTreeAt(tree.x, tree.baseY); sim.dragTree(tid, 150, 200); assert.equal(sim.releaseTree(), true);
  const mid = sim.grabSnowmanAt(man.x, man.bottomY - 10); sim.dragSnowman(mid, 600, 200); assert.equal(sim.releaseSnowman(), true);
  const gid = sim.grabGiftAt(gift.x, gift.y); sim.dragGift(gid, 700, 200); assert.equal(sim.releaseGift(), true);
  step(sim, 0.1);
  assert.ok(treeOf(sim, tid).baseY < 400 && manOf(sim, mid).bottomY < 400 && giftOf(sim, gid).y < 400, "前提：三件都还在半空、正在往下掉");
  assert.equal(sim.setGeometry(world({ x0: 300, x1: 1060 }), { width: W, height: 800 }, null), true, "输入卡片整体右移 80px");
  step(sim, 3);
  const t = treeOf(sim, tid), m = manOf(sim, mid), g = giftOf(sim, gid);
  assert.ok(t && m && g, "三件都在：" + JSON.stringify([!!t, !!m, !!g]));
  assert.deepEqual([t.region, t.user, t.x], [GROUND, true, 150], "掉向地面的树：地面没动，落回地面");
  assert.ok(t.baseY >= surfaceTop(sim, GROUND, 150) - 1 && t.baseY <= 800 + 1e-6, "树立在地面上（树根埋在雪里，落在承载线与雪面顶之间）：" + JSON.stringify([t.baseY, surfaceTop(sim, GROUND, 150)]));
  assert.deepEqual([m.region, m.masses.length, m.x], [LEDGE, 3, 680], "雪人随卡片右移 80px，完整落在檐口雪面上，不碎：" + JSON.stringify(m));
  assert.ok(Math.abs(m.bottomY - (surfaceTop(sim, LEDGE, 680) - Math.sqrt(man.masses[0] / (Math.PI * 0.7)))) < 2, "雪人的脚在檐口的雪面上：" + m.bottomY);
  assert.deepEqual([g.region, g.resting, g.user, g.x], [LEDGE, true, true, 780], "礼物随卡片右移 80px，落回檐口雪面停住，还是用户摆件");
  assert.ok(Math.abs(g.y - (surfaceTop(sim, LEDGE, 780) - 3)) < 4, "礼物停在檐口的雪面上：" + JSON.stringify([g.x, g.y]));
});

test("D07b 掉向地面的雪人落到一半遇上几何变更：照旧走拖放落地通道，完整落到地面上不碎（不切成「落到地面就碎」的那条下落通道）", () => {
  const sim = makeSim(); step(sim, 0.5);
  assert.equal(sim.spawnSnowmanNow(LEDGE), true, "面板「堆个雪人」"); step(sim, 0.5);
  const man = sim.snapshot().snowmen[0], r0 = Math.sqrt(man.masses[0] / (Math.PI * 0.7));
  const id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.ok(id, "抓起雪人");
  assert.equal(sim.dragSnowman(id, 150, 300), true);
  assert.equal(sim.releaseSnowman(), true, "卡片左侧的半空：掉向地面");
  step(sim, 0.2);
  assert.ok(manOf(sim, id).bottomY < 500, "前提：还在半空：" + manOf(sim, id).bottomY);
  assert.equal(sim.setGeometry(world({ x0: 300, x1: 1060 }), { width: W, height: 800 }, null), true, "输入卡片整体右移 80px");
  step(sim, 3);
  const now = manOf(sim, id);
  assert.ok(now, "雪人还在（没碎）");
  assert.deepEqual([now.region, now.masses.length, now.x], [GROUND, 3, 150], "完整落回地面上，不碎：" + JSON.stringify(now));
  assert.ok(Math.abs(now.bottomY - (surfaceTop(sim, GROUND, 150) - r0)) < 2, "雪人的脚在地面的雪面上：" + now.bottomY);
});

test("D07d 掉向檐口的雪人落到一半，檐口没了：清掉旧的落下目标，从当前高度、零速度按常规规则重新安顿（落到地面上，按落到地面就碎的规矩碎成雪）", () => {
  const sim = makeSim(); step(sim, 0.5);
  assert.equal(sim.spawnSnowmanNow(LEDGE), true, "面板「堆个雪人」"); step(sim, 0.5);
  const man = sim.snapshot().snowmen[0];
  const id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.ok(id, "抓起雪人");
  assert.equal(sim.dragSnowman(id, 600, 200), true);
  assert.equal(sim.releaseSnowman(), true, "对话区上空：掉向檐口");
  step(sim, 0.2);
  const y0 = manOf(sim, id).bottomY;
  assert.ok(y0 > 215 && y0 < 260, "前提：已经落到一半、有了速度（0.2 秒落 18px、速度 180px/s）：" + y0);
  assert.equal(sim.setGeometry(world().slice(2), { width: W, height: 800 }, null), true, "檐口撤掉，只剩地面");
  const y1 = manOf(sim, id).bottomY;
  assert.ok(Math.abs(y1 - y0) < 1, "几何变更那一刻高度不变：" + JSON.stringify([y0, y1]));
  step(sim, 0.1);
  const mid = manOf(sim, id);
  assert.ok(mid && mid.bottomY - y1 < 10, "清掉了旧的落下目标：从当前高度、零速度重新往下掉（0.1 秒只落 4.5px；带着旧速度会落 22px）：" + JSON.stringify([y1, mid && mid.bottomY]));
  step(sim, 5);
  assert.equal(manOf(sim, id), undefined, "落到地面上，按落到地面就碎的规矩碎成雪");
});

test("D07c 正下方有更高的面就落在它上面：时间线台阶上方的树／礼物掉到台阶上，不穿过它掉到檐口；在台阶下方松手的照旧落到檐口（不往回掉到台阶上）", () => {
  const surfaces = world();
  surfaces.push({ id: "shelf", epoch: 3, paneKey: "P", kind: "ledge", role: "timeline", layerKey: "timeline", x0: 600, x1: 900, top: 300, baseY: 300, legal: true,
    radii: FLAT, supportSpan: { left: 606, right: 894 }, occluders: [], allowed: ALLOWED });
  const SHELF = 3;
  const sim = makeSim({ gifts: true, surfaces });
  const gift = restingGift(sim);
  assert.ok(gift, "前提：檐口上有一件落定的礼物");
  const tree = sim.snapshot().trees[0], tid = sim.grabTreeAt(tree.x, tree.baseY);
  assert.equal(sim.dragTree(tid, 700, 150), true);
  assert.equal(sim.releaseTree(), true, "台阶上方 150px（离台阶面 150px、离檐口雪面将近 500px）：掉到台阶上");
  /* 落地那一刻严对雪面顶：SnowFX 5.x 起窄台阶也一片一片积雪（雪面顶随时呈 2～6px 的台阶式抬高），树留在落地的高度、
   * 被新雪慢慢埋脚，不随雪面抬高——所以等满 1.5 秒后只断言不悬空、不穿过台阶。 */
  let prev = 150, landed = null;
  for (let i = 0; i < 120 && !landed; i++) {
    step(sim, 1 / 60);
    const cur = treeOf(sim, tid);
    if (!cur) break;
    if (cur.baseY > 150 + 60 && Math.abs(cur.baseY - prev) < 1e-9) landed = cur;   /* 落了一程之后第一次停住的那一帧＝落地 */
    prev = cur.baseY;
  }
  assert.ok(landed, "树落到台阶上停住：" + JSON.stringify(treeOf(sim, tid)));
  assert.ok(Math.abs(landed.baseY - surfaceTop(sim, SHELF, 700)) < 1, "落地那一刻树脚在台阶的雪面上：" + JSON.stringify([landed.baseY, surfaceTop(sim, SHELF, 700)]));
  step(sim, 1.5);
  let now = treeOf(sim, tid);
  assert.deepEqual([now.region, now.x, now.user], [SHELF, 700, true], "树落在台阶上：" + JSON.stringify(now));
  assert.ok(now.baseY >= surfaceTop(sim, SHELF, 700) - 1 && now.baseY <= 300 + 1e-6, "树留在台阶上：脚不低于雪面顶（不悬空）、不超过台阶承载线（不穿下去）：" + JSON.stringify([now.baseY, surfaceTop(sim, SHELF, 700)]));
  const id = sim.grabGiftAt(gift.x, gift.y);
  assert.equal(sim.dragGift(id, 700, 150), true);
  assert.equal(sim.releaseGift(), true);
  step(sim, 5);
  let g = giftOf(sim, id);
  assert.deepEqual([g.region, g.resting, g.user, g.x], [SHELF, true, true, 700], "礼物落在台阶上停住：" + JSON.stringify(g));
  assert.ok(Math.abs(g.y - (surfaceTop(sim, SHELF, 700) - 3)) < 2, "礼身一半埋在台阶的雪面上：" + JSON.stringify([g.y]));
  /* 台阶下方 130px、离檐口雪面 200 多像素：台阶在落点上方碰不到，正下方只有檐口 */
  assert.equal(sim.grabGiftAt(g.x, g.y), id);
  assert.equal(sim.dragGift(id, 700, 430), true);
  assert.equal(sim.releaseGift(), true);
  step(sim, 5);
  g = giftOf(sim, id);
  assert.deepEqual([g.region, g.x], [LEDGE, 700], "落到檐口上：" + JSON.stringify(g));
  assert.ok(Math.abs(g.y - (surfaceTop(sim, LEDGE, 700) - 3)) < 4, "停在檐口的雪面上：" + g.y);
});

test("D08 用户拖放过的礼物遇上檐口收窄：越界时夹回新的支撑区间照旧保留；留在原地的自动礼物越界就不恢复", () => {
  const sim = makeSim({ gifts: true });
  const first = restingGift(sim, 2);
  assert.ok(first, "前提：檐口上有两件落定的礼物");
  const resting = sim.snapshot().gifts.filter((g) => g.resting && g.region === LEDGE).sort((a, b) => a.x - b.x);
  const MARGIN = 20;   /* 下面收窄后，檐口右沿要在状态胶囊右侧留的余量 */
  const left = resting.find((g) => g.x < CHIP.x);
  /* 自动礼物取胶囊右侧留够余量的第一件：SnowFX 5.x 起雪橇撒礼的落位间距变了，紧挨胶囊右侧的那件离胶囊太近，
   * 拿它定右沿会让收窄后的檐口在胶囊右侧只剩十几像素。 */
  const autoGift = resting.find((g) => Math.floor(g.x) - 2 > CHIP.x + CHIP.width + MARGIN);
  assert.ok(left && autoGift && left.x < CHIP.x && autoGift.x > CHIP.x + CHIP.width, "前提：一件在状态胶囊左侧（拖一下，成为用户摆件）、一件在右侧（留作自动礼物）：" + JSON.stringify([left && left.x, autoGift && autoGift.x]));
  const id = sim.grabGiftAt(left.x, left.y);
  assert.equal(sim.dragGift(id, left.x, left.y - 2), true);
  assert.equal(sim.releaseGift(), true, "原地放下：种回檐口");
  step(sim, 1.5);
  const mine = giftOf(sim, id);
  assert.ok(mine && mine.user === true && mine.resting && mine.region === LEDGE, "拖过的礼物是用户摆件，落回檐口：" + JSON.stringify(mine));
  const narrow = (x0, x1) => {
    const w = world({ x0, x1 });
    /* world() 让状态胶囊跟着 x0 平移；这里胶囊不动 */
    w[LEDGE] = Object.assign({}, w[LEDGE], { x0, x1, supportSpan: { left: x0 + 9, right: x1 - 9 }, occluders: [{ role: "capsule", x: CHIP.x, y: LEDGE_Y - 40, width: CHIP.width, height: 32, radii: ROUND }] });
    w[1] = Object.assign({}, w[1], { x0: CHIP.x, x1: CHIP.x + CHIP.width, supportSpan: { left: CHIP.x + 16, right: CHIP.x + CHIP.width - 16 } });
    w[GROUND] = Object.assign({}, w[GROUND], { occluders: [{ role: "composer", x: x0, y: LEDGE_Y, width: x1 - x0, height: 800 - LEDGE_Y, radii: ROUND }] });
    assert.equal(sim.setGeometry(w, { width: W, height: 800 }, null), true, "檐口收到 " + x0 + "–" + x1);
  };
  /* 右沿收到右侧那件的左边（左沿不动、不平移）：用户摆件不受影响、照旧保留；自动礼物越界就不恢复 */
  const right = Math.floor(autoGift.x) - 2;
  narrow(220, right);
  assert.ok(right > CHIP.x + CHIP.width + MARGIN, "前提：收窄后的檐口仍在状态胶囊右侧留有余量：" + right);
  const kept = giftOf(sim, id);
  assert.ok(kept && Math.abs(kept.x - mine.x) < 1 && kept.user === true && kept.resting === true, "用户摆件照旧保留：" + JSON.stringify(kept));
  assert.equal(giftOf(sim, autoGift.id), undefined, "留在原地的自动礼物越界：不恢复");
  /* 用户摆件自己挪到右沿附近，再把右沿收到它身上：夹回新的支撑区间（自动礼物那套「越界就不恢复」不适用于用户摆件） */
  const parked = right - 9;
  assert.equal(sim.grabGiftAt(kept.x, kept.y), id);
  assert.equal(sim.dragGift(id, parked, kept.y), true);
  assert.equal(sim.releaseGift(), true);
  step(sim, 1.5);
  const near = giftOf(sim, id);
  assert.ok(near && near.resting && near.x > right - 14, "停到右沿附近：" + JSON.stringify(near));
  const right2 = Math.floor(near.x) - 1;
  narrow(220, right2);
  const clamped = giftOf(sim, id);
  assert.ok(clamped, "用户摆件还在");
  assert.ok(Math.abs(clamped.x - (right2 - 3)) < 1 && clamped.user === true, "夹回新的檐口范围：" + JSON.stringify(clamped));
});

test("D02b 落在输入卡片旁边别的控件身上（地面上 80px 高的坞）：不收，回原位，不掉进控件里", () => {
  const surfaces = world();
  surfaces[GROUND].occluders = surfaces[GROUND].occluders.concat([{ role: "dock", x: 100, y: 720, width: 80, height: 80, radii: FLAT }]);
  const sim = makeSim({ surfaces }); step(sim, 0.5);
  const man = spawnOn(sim, LEDGE), id = sim.grabSnowmanAt(man.x, man.bottomY - 10);   /* 坞占了地面的宽度，地面上的自动雪人会超预算被回收：从檐口上拖 */
  assert.ok(id, "抓起雪人");
  assert.equal(sim.dragSnowman(id, 140, 750), true);   /* 坞（100–180 × 720–800）身上 */
  assert.equal(sim.releaseSnowman(), false, "控件身上不收");
  const back = manOf(sim, id);
  assert.deepEqual([back.x, back.bottomY, back.region], [man.x, man.bottomY, LEDGE], "回原位：" + JSON.stringify(back));
});

test("D10d 松手处比那颗悬浮胶囊的顶还低：它在上头碰不到，不掉上去；落到下面先碰到的那颗（行里的状态胶囊）顶上", () => {
  const surfaces = world();
  surfaces.push({ id: "high", epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", x0: 500, x1: 600, top: 280, baseY: 312, legal: true,
    radii: ROUND, supportSpan: { left: 516, right: 584 }, occluders: [], allowed: Object.assign({}, ALLOWED, { maxConcurrentActors: 1 }) });
  const sim = makeSim({ surfaces }); step(sim, 0.5);
  const tree = sim.snapshot().trees[0], id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.equal(sim.dragTree(id, 540, 318), true);   /* 悬浮胶囊顶（312）下方 6px：在它前面；同时也在行里那颗状态胶囊的右侧罩沿上 */
  assert.equal(sim.releaseTree(), true);
  const now = treeOf(sim, id);
  assert.deepEqual([now.region, Math.abs(now.x - (CHIP.x + CHIP.width - 16 - 24 * now.scale)) < 0.01], [1, true], "悬浮胶囊在上头碰不到（不掉上去）：落到下面先碰到的那颗——行里的状态胶囊顶上，收进它的支撑区间：" + JSON.stringify(now));
});

/* ------------------------------------------------------------------ 整排胶囊（真机形态，2026-12-21 用户：「雪人拖到空中松开后直接回去了，而不是自由落体」） */
/* 真机：并入行 9 枚胶囊排满整条檐口，行里一个空位都没有——四颗胶囊横跨整条檐口（缝 8px）。面序：檐口 0、胶囊 1–4、地面 5。 */
function fullRow(opts) {
  const w = world(opts || {}), x0 = w[LEDGE].x0, x1 = w[LEDGE].x1, pill = ((x1 - x0) - 3 * 8) / 4, pills = [];
  for (let k = 0; k < 4; k++) pills.push({ x: x0 + k * (pill + 8), width: pill });
  w[LEDGE].occluders = pills.map((c) => ({ role: "capsule", x: c.x, y: LEDGE_Y - 40, width: c.width, height: 32, radii: ROUND }));
  return [w[LEDGE]].concat(pills.map((c, k) => ({ id: "pill" + k, epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", x0: c.x, x1: c.x + c.width, top: LEDGE_Y - 80, baseY: LEDGE_Y - 8, legal: true,
    radii: ROUND, supportSpan: { left: c.x + 16, right: c.x + c.width - 16 }, occluders: [], allowed: Object.assign({}, ALLOWED, { maxConcurrentActors: 1 }) })), [w[GROUND]]);
}
/* 对话区里悬着的一枚状态胶囊（顶在 top、高 32） */
function capsuleAt(x0, x1, top) {
  return { id: "cap" + x0 + "x" + x1, epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", x0, x1, top, baseY: top + 32, legal: true,
    radii: ROUND, supportSpan: { left: x0 + 16, right: x1 - 16 }, occluders: [], allowed: Object.assign({}, ALLOWED, { maxConcurrentActors: 1 }) };
}
function noCapsuleWorld() {
  const w = world().filter((s) => s.kind !== "capsule");
  w[LEDGE].occluders = [];
  return w;
}
const spawnOn = (sim, region) => { assert.equal(sim.spawnSnowmanNow(region), true, "面板「堆个雪人」（面 " + region + "）"); step(sim, 0.5); return sim.snapshot().snowmen.find((m) => m.region === region); };

test("D10 整排状态胶囊占满檐口：雪人从空中松手竖直掉到正下方那颗胶囊的顶上——不回原位、不横向跳、完整不碎", () => {
  const sim = makeSim({ surfaces: fullRow() }); step(sim, 0.5);
  const man = spawnOn(sim, 5), r0 = Math.sqrt(man.masses[0] / (Math.PI * 0.7));
  const id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.ok(id, "抓起雪人");
  assert.equal(sim.dragSnowman(id, 300, 200), true);   /* 第一颗胶囊 220–404 的正上方 */
  assert.equal(sim.releaseSnowman(), true, "以前行里没有空位就回原位；现在落在胶囊顶上");
  let now = manOf(sim, id);
  assert.deepEqual([now.region, now.x, now.bottomY, now.user, now.pinned], [1, 300, 200, true, undefined], "落点定在正下方那颗胶囊的顶上、横向不挪，从松手的高度往下掉：" + JSON.stringify(now));
  step(sim, 0.3);
  assert.equal(manOf(sim, id).x, 300, "下落途中横向不挪：" + JSON.stringify(manOf(sim, id)));
  step(sim, 2);
  now = manOf(sim, id);
  assert.deepEqual([now.region, now.x, now.masses.length], [1, 300, 3], "停在胶囊顶上，完整不碎：" + JSON.stringify(now));
  assert.ok(Math.abs(now.bottomY - (surfaceTop(sim, 1, 300) - r0)) < 2, "雪人的脚在胶囊顶的雪面上：" + JSON.stringify([now.bottomY, surfaceTop(sim, 1, 300)]));
});

test("D10b 并入行出现、排满檐口：站在檐口上的树被胶囊罩住、行里没空位，掉到卡片旁边的地面上（不停在胶囊投影里）；再把树和礼物拖到空中松手，落在正下方胶囊的顶上", () => {
  const sim = makeSim({ gifts: true });
  const gift = restingGift(sim);
  assert.ok(gift, "前提：檐口上有一件落定的礼物");
  assert.equal(sim.grabGiftAt(gift.x, gift.y), gift.id);
  assert.equal(sim.dragGift(gift.id, CHIP.x + CHIP.width + 60, gift.y), true);   /* 挪到状态胶囊右边的空位 */
  assert.equal(sim.releaseGift(), true, "成了用户摆件（自动礼物在几何变更时会被新出现的胶囊挡掉）");
  const tree = sim.snapshot().trees[0];
  assert.ok(tree && tree.region === LEDGE, "前提：树站在檐口上");
  assert.equal(sim.grabTreeAt(tree.x, tree.baseY), tree.id);
  assert.equal(sim.dragTree(tree.id, tree.x, tree.baseY), true);
  assert.equal(sim.releaseTree(), true, "原地放下：成了用户摆件（自动树在整排胶囊下不会被自动种出来，几何变更时也不保留）");
  step(sim, 1);
  assert.equal(treeOf(sim, tree.id).user, true, "前提：这是用户树");
  assert.equal(sim.setGeometry(fullRow(), { width: W, height: 800 }, null), true, "并入行出现，排满整条檐口");
  step(sim, 2);   /* 其间分配器对账八次 */
  let t = treeOf(sim, tree.id);
  assert.ok(t, "树还在");
  assert.deepEqual([t.region, Math.round(t.x)], [5, Math.round(220 - 16 - 24 * t.scale)], "被整排胶囊罩住、行里没空位：掉到卡片左边的地面上：" + JSON.stringify(t));
  assert.ok(Math.abs(t.baseY - surfaceTop(sim, 5, t.x)) < 3, "树脚落在地面的雪面上：" + JSON.stringify([t.baseY, surfaceTop(sim, 5, t.x)]));
  assert.equal(sim.grabTreeAt(t.x, t.baseY), tree.id, "从地面上抓起树");
  const pillTop = surfaceTop(sim, 3, 650);   /* 胶囊面窄、雪积得快：落点按松手那一刻的雪面顶 */
  assert.equal(sim.dragTree(tree.id, 650, 200), true);   /* 第三颗胶囊 604–788 的正上方 */
  assert.equal(sim.releaseTree(), true, "树：落在它顶上");
  t = treeOf(sim, tree.id);
  assert.deepEqual([t.region, t.x, t.baseY, t.user], [3, 650, 200, true], "落点定在胶囊顶上、横向不挪：" + JSON.stringify(t));
  step(sim, 1.5);
  t = treeOf(sim, tree.id);
  assert.deepEqual([t.region, t.x], [3, 650], "树停在胶囊顶上：" + JSON.stringify(t));
  assert.ok(Math.abs(t.baseY - pillTop) < 0.01, "树脚落在胶囊顶当时的雪面上：" + JSON.stringify([t.baseY, pillTop]));
  let g = giftOf(sim, gift.id);
  assert.ok(g, "自动礼物在几何变更后还在");
  assert.equal(sim.grabGiftAt(g.x, g.y), gift.id);
  assert.equal(sim.dragGift(gift.id, 750, 200), true);
  assert.equal(sim.releaseGift(), true, "礼物：落在它顶上");
  step(sim, 4);
  g = giftOf(sim, gift.id);
  assert.deepEqual([g.region, g.x, g.resting, g.user], [3, 750, true, true], "礼物停在胶囊顶上：" + JSON.stringify(g));
  assert.ok(Math.abs(g.y - (surfaceTop(sim, 3, 750) - 3)) < 2, "礼身一半埋在胶囊顶的雪面上：" + JSON.stringify([g.y]));
});

test("D10c 松手处落在两颗胶囊之间的缝里（罩沿 ±16px 内）：落到旁边那颗胶囊的顶上，不掉进缝里", () => {
  const sim = makeSim(); step(sim, 0.5);
  const man = spawnOn(sim, LEDGE), id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.ok(id, "抓起雪人");
  assert.equal(sim.dragSnowman(id, 538, 200), true);   /* 状态胶囊右沿外 8px：它的罩沿里 */
  assert.equal(sim.releaseSnowman(), true);
  const now = manOf(sim, id);
  assert.deepEqual([now.region, now.x], [1, CHIP.x + CHIP.width - 16 - 17], "落到这颗胶囊顶上、收进它的支撑区间右端：" + JSON.stringify(now));
});

test("D11 太窄的胶囊放不下它（真机齿轮钮那种 32px 的，这里取 40px 让支撑区间有 8px）：不落在那颗顶上，顺檐面滑到旁边的空位", () => {
  const surfaces = world().filter((s) => s.kind !== "capsule");
  surfaces[LEDGE].occluders = [{ role: "capsule", x: 480, y: LEDGE_Y - 40, width: 40, height: 32, radii: ROUND }];
  surfaces.splice(1, 0, { id: "gear", epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", x0: 480, x1: 520, top: LEDGE_Y - 80, baseY: LEDGE_Y - 8, legal: true,
    radii: ROUND, supportSpan: { left: 496, right: 504 }, occluders: [], allowed: Object.assign({}, ALLOWED, { maxConcurrentActors: 1 }) });
  const sim = makeSim({ surfaces }); step(sim, 0.5);
  const man = spawnOn(sim, LEDGE), r0 = Math.sqrt(man.masses[0] / (Math.PI * 0.7)), id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.ok(id, "抓起雪人");
  assert.equal(sim.dragSnowman(id, 500, 200), true);   /* 这颗窄胶囊的正上方 */
  assert.equal(sim.releaseSnowman(), true);
  let now = manOf(sim, id);
  assert.deepEqual([now.region, now.x], [LEDGE, 464], "胶囊太窄放不下（支撑区间 8px，雪人要 34px）：顺檐面滑到左侧罩沿外的空位：" + JSON.stringify(now));
  step(sim, 1.5);
  now = manOf(sim, id);
  assert.deepEqual([now.region, Math.round(now.x), now.masses.length], [LEDGE, 480 - (Math.round(r0) + 6), 3], "落定后被站立避让再让开一点，停在窄胶囊左侧的檐面上：" + JSON.stringify(now));
});

test("D12 那颗胶囊顶上已经有同类摆件：不叠上去，顺檐面滑到最近的空位；站在胶囊上的雪人遇上胶囊被撤掉：从原地重新落位（下面檐面的空位），完整不碎", () => {
  const sim = makeSim(); step(sim, 0.5);
  const a = spawnOn(sim, LEDGE), r0 = Math.sqrt(a.masses[0] / (Math.PI * 0.7)), ia = sim.grabSnowmanAt(a.x, a.bottomY - 10);
  assert.equal(sim.dragSnowman(ia, 475, 200), true);
  assert.equal(sim.releaseSnowman(), true, "A：落在胶囊顶上");
  const b = spawnOn(sim, LEDGE), ib = sim.grabSnowmanAt(b.x, b.bottomY - 10);
  assert.notEqual(b.id, a.id);
  step(sim, 1.5);
  assert.deepEqual([manOf(sim, ia).region, manOf(sim, ia).x], [1, 475], "前提：A 停在胶囊顶上");
  assert.equal(sim.dragSnowman(ib, 475, 200), true);
  assert.equal(sim.releaseSnowman(), true, "B：同一颗胶囊的正上方");
  let now = manOf(sim, ib);
  assert.deepEqual([now.region, now.x], [LEDGE, 403], "胶囊顶上已经有 A：不叠上去，顺檐面滑到左侧的空位：" + JSON.stringify(now));
  /* 胶囊被撤掉（枚数变少：A 脚下的面没了） */
  const capTop = surfaceTop(sim, 1, 475);
  assert.equal(sim.setGeometry(noCapsuleWorld(), { width: W, height: 800 }, null), true, "状态胶囊撤掉");
  now = manOf(sim, ia);
  assert.deepEqual([now.region, now.x, now.masses.length], [LEDGE, 475, 3], "A 掉到下面檐面的同一个位置（从胶囊顶的高度往下掉），完整不碎：" + JSON.stringify(now));
  assert.ok(Math.abs(now.bottomY - (capTop - r0)) < 3, "几何变更那一刻高度还是胶囊顶（不是瞬间贴到檐面）：" + JSON.stringify([now.bottomY, capTop, r0]));
  step(sim, 2);
  now = manOf(sim, ia);
  assert.deepEqual([now.region, now.x, now.masses.length], [LEDGE, 475, 3], "停在檐口雪面上：" + JSON.stringify(now));
  assert.ok(Math.abs(now.bottomY - (surfaceTop(sim, LEDGE, 475) - r0)) < 2, "雪人的脚在檐口的雪面上：" + JSON.stringify([now.bottomY]));
});

test("D12b 那颗胶囊顶上站着伙伴：不叠上去，顺檐面滑到最近的空位", () => {
  const sim = makeSim({ buddies: true });
  sim.setBuddyCounts({ buddyPuppy: 1, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 });
  step(sim, 0.5);
  /* 这个夹具里小狗一上来就站在状态胶囊顶上（快照里的伙伴没有 falling 字段，按位置认：脚在胶囊顶那条线上） */
  const puppy = sim.snapshot().buddies[0];
  assert.ok(puppy.region === 1 && Math.abs(puppy.y - (LEDGE_Y - 8)) < 1.5, "前提：小狗站在状态胶囊顶上：" + JSON.stringify([puppy.region, puppy.x, puppy.y]));
  assert.ok(puppy.x > CHIP.x + 26 && puppy.x < CHIP.x + CHIP.width - 26, "前提：小狗在胶囊顶中段（落点夹进支撑区间后一定挨着它）：" + puppy.x);
  assert.equal(sim.spawnSnowmanNow(LEDGE), true, "面板「堆个雪人」");
  const man = sim.snapshot().snowmen.find((m) => m.region === LEDGE), id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.ok(id, "抓起雪人");
  assert.equal(sim.dragSnowman(id, puppy.x, 200), true);   /* 小狗头顶上 */
  assert.equal(sim.releaseSnowman(), true);
  const now = manOf(sim, id);
  assert.deepEqual([now.region, Math.round(now.x)], [LEDGE, Math.round(puppy.x - 6 * Math.ceil((puppy.x - (CHIP.x - 16)) / 6))], "胶囊顶上有小狗：不叠上去，顺檐面滑到左侧罩沿外最近的空位（6px 一步）：" + JSON.stringify(now));
  assert.ok(now.x <= CHIP.x - 16 && now.x > CHIP.x - 22, "落在胶囊左罩沿外：" + now.x);
});

test("D13 站在胶囊上的树遇上胶囊被撤掉：从胶囊顶的高度往下掉到下面檐面的空位，不停在半空", () => {
  const sim = makeSim(); step(sim, 0.5);
  const tree = sim.snapshot().trees[0], id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.equal(sim.dragTree(id, 475, 200), true);
  assert.equal(sim.releaseTree(), true); step(sim, 1.5);
  assert.deepEqual([treeOf(sim, id).region, treeOf(sim, id).x], [1, 475], "前提：树站在胶囊顶上");
  const capTop = treeOf(sim, id).baseY;
  assert.equal(sim.setGeometry(noCapsuleWorld(), { width: W, height: 800 }, null), true, "状态胶囊撤掉");
  let t = treeOf(sim, id);
  assert.deepEqual([t.region, t.x, t.user], [LEDGE, 475, true], "落到下面檐面的同一个位置：" + JSON.stringify(t));
  assert.ok(Math.abs(t.baseY - capTop) < 3, "几何变更那一刻高度还是胶囊顶：" + JSON.stringify([t.baseY, capTop]));
  step(sim, 1.5);
  t = treeOf(sim, id);
  assert.ok(Math.abs(t.baseY - LEDGE_Y) < 1e-6, "树落在檐口的承载线上（迁移那一刻新雪堆还没有雪深，与自动树同口径；停在下落起点不算）：" + JSON.stringify([t.baseY, surfaceTop(sim, LEDGE, 475)]));
});

test("D13b 站在悬空胶囊上的雪人遇上胶囊被撤掉、下面是地面：走拖放落地通道完整落到地面上（不切成「落到地面就碎」的那条下落通道）", () => {
  const surfaces = world();
  surfaces.push({ id: "dock", epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", x0: 100, x1: 200, top: 500, baseY: 532, legal: true,
    radii: ROUND, supportSpan: { left: 116, right: 184 }, occluders: [], allowed: Object.assign({}, ALLOWED, { maxConcurrentActors: 1 }) });
  const sim = makeSim({ surfaces }); step(sim, 0.5);
  const man = spawnOn(sim, GROUND), id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.equal(sim.dragSnowman(id, 150, 200), true);
  assert.equal(sim.releaseSnowman(), true, "悬空胶囊的正上方：落在它顶上");
  step(sim, 1.5);
  assert.deepEqual([manOf(sim, id).region, manOf(sim, id).x], [3, 150], "前提：雪人停在悬空胶囊顶上");
  assert.equal(sim.setGeometry(world(), { width: W, height: 800 }, null), true, "悬空胶囊撤掉（枚数变少）");
  let now = manOf(sim, id);
  assert.deepEqual([now.region, now.x, now.masses.length], [GROUND, 150, 3], "落到下面地面的同一个位置，完整不碎：" + JSON.stringify(now));
  step(sim, 2);
  now = manOf(sim, id);
  assert.ok(now, "雪人还在（没碎）");
  assert.deepEqual([now.region, Math.round(now.x), now.masses.length], [GROUND, 150, 3], "完整落在地面上：" + JSON.stringify(now));
});

test("D14 站在檐口上的雪人被整排胶囊罩住、行里没空位：像站不下的伙伴那样掉到卡片旁边的地面上，完整不碎", () => {
  const sim = makeSim({ surfaces: noCapsuleWorld() }); step(sim, 0.5);
  const man = spawnOn(sim, LEDGE), r0 = Math.sqrt(man.masses[0] / (Math.PI * 0.7));
  assert.equal(sim.setGeometry(fullRow(), { width: W, height: 800 }, null), true, "并入行出现，排满整条檐口");
  let now = manOf(sim, man.id);
  assert.deepEqual([now.region, Math.round(now.x), now.bottomY], [5, Math.round(220 - 16 - r0), man.bottomY], "几何变更末尾的对账就把它挪到卡片左边的地面上空（高度不变，往下掉）：" + JSON.stringify(now));
  step(sim, 0.5);
  now = manOf(sim, man.id);
  assert.ok(now.bottomY > man.bottomY + 20, "正在往下掉：" + JSON.stringify([now.bottomY, man.bottomY]));
  step(sim, 2);
  now = manOf(sim, man.id);
  assert.deepEqual([now.region, Math.round(now.x), now.masses.length], [5, Math.round(220 - 16 - r0), 3], "完整落在卡片旁边的地面上：" + JSON.stringify(now));
  assert.ok(Math.abs(now.bottomY - (surfaceTop(sim, 5, now.x) - r0)) < 2, "雪人的脚在地面的雪面上：" + JSON.stringify([now.bottomY]));
});

test("D15 整排胶囊出现、檐面上的雪人被罩住、卡片两侧紧贴的地面位置都被别的雪人占住：沿着地面往外找空位落过去，不停在胶囊投影里挡字", () => {
  const sim = makeSim({ surfaces: noCapsuleWorld() }); step(sim, 0.5);
  const place = (m0, x, from = LEDGE_Y - 5) => {
    const id = sim.grabSnowmanAt(m0.x, m0.bottomY - 10);
    assert.ok(id, "抓起");
    assert.equal(sim.dragSnowman(id, x, from), true);
    assert.equal(sim.releaseSnowman(), true);
    step(sim, 1);
    return sim.snapshot().snowmen.find((m) => m.id === id);
  };
  const s1 = spawnOn(sim, LEDGE);
  place(s1, 187);                                    /* 卡片左侧地面上紧贴卡片的位置（220 − 16 − 17） */
  assert.equal(sim.spawnSnowmanNow(LEDGE), true); step(sim, 0.5);
  const s2 = sim.snapshot().snowmen.find((m) => m.region === LEDGE && m.id !== s1.id);
  place(s2, 1013);                                   /* 卡片右侧 */
  assert.equal(sim.spawnSnowmanNow(LEDGE), true); step(sim, 0.5);
  const c = sim.snapshot().snowmen.find((m) => m.region === LEDGE && m.id !== s1.id && m.id !== s2.id);
  assert.ok(c, "前提：第三只雪人");
  place(c, 475);                                     /* 站在檐口上，整排出现后正被 pill1（412–596）罩住 */
  assert.ok(sim.snapshot().snowmen.filter((m) => m.region !== LEDGE).length === 2, "前提：卡片两侧的地面上各停着一只：" + JSON.stringify(sim.snapshot().snowmen.map((m) => [m.id, m.region, Math.round(m.x)])));
  assert.equal(sim.setGeometry(fullRow(), { width: W, height: 800 }, null), true, "整排胶囊出现");
  step(sim, 2.5);
  const after = sim.snapshot().snowmen, GROUND_AFTER = 5;
  const cNow = after.find((m) => m.id === c.id);
  assert.ok(cNow, "被罩住的那只还在：" + JSON.stringify(after.map((m) => [m.id, m.region, Math.round(m.x)])));
  assert.deepEqual([cNow.region, cNow.masses.length], [GROUND_AFTER, 3], "落到地面上，完整不碎：" + JSON.stringify(cNow));
  assert.ok(Math.abs(cNow.x - 157) < 1, "左侧紧贴卡片的位置被占着，沿着地面再往外 30px 落下（187 − 30）：" + cNow.x);
  assert.ok(cNow.x + 17 + 6 <= 220, "不在任何胶囊的投影里：" + cNow.x);
  assert.ok(sim.decorItem("snowman." + c.id).user === true && sim.decorItem("snowman." + c.id).region === GROUND_AFTER, "分配器里登记成用户位：" + JSON.stringify(sim.decorItem("snowman." + c.id)));
  for (let i = 0; i < after.length; i++) for (let j = i + 1; j < after.length; j++) assert.ok(Math.abs(after[i].x - after[j].x) >= 30 - 1e-6 || after[i].region !== after[j].region, "地面上互不叠着：" + JSON.stringify(after.map((m) => Math.round(m.x))));
});

test("D16 相邻两颗胶囊的 ±16px 罩沿互相重叠：从交集里松手先碰到顶更高的那颗（不是下标靠前的），横向收进它的支撑区间；更高的那颗太窄放不下就落到下面宽的那颗顶上", () => {
  const drop = (extra, make) => {
    const surfaces = world();
    surfaces.splice(2, 0, extra);                    /* 悬空胶囊排在 chip（下标 1）后面 */
    const sim = makeSim({ surfaces }); step(sim, 0.5);
    make(sim);
    return sim;
  };
  const HIGH = 2;
  let sim = drop(capsuleAt(520, 650, 500), (s) => {   /* 比 chip 顶（560）高：罩沿 504–666 与 chip 的罩沿 404–546 重叠 */
    const tree = s.snapshot().trees[0], id = s.grabTreeAt(tree.x, tree.baseY);
    assert.equal(s.dragTree(id, 525, 200), true);
    assert.equal(s.releaseTree(), true);
  });
  let now = sim.snapshot().trees[0];
  assert.deepEqual([now.region, Math.round(now.x * 100) / 100], [HIGH, 556.16], "落在更高的那颗顶上，收进它支撑区间的左端（520＋16＋半个树宽）：" + JSON.stringify([now.region, now.x]));
  sim = drop(capsuleAt(520, 650, 600), (s) => {       /* 比 chip 顶（560）矮：先碰到 chip，不穿过去掉到矮的那颗上 */
    const tree = s.snapshot().trees[0], id = s.grabTreeAt(tree.x, tree.baseY);
    assert.equal(s.dragTree(id, 525, 200), true);
    assert.equal(s.releaseTree(), true);
  });
  now = sim.snapshot().trees[0];
  assert.deepEqual([now.region, Math.round(now.x * 100) / 100], [1, 493.84], "落在 chip 顶上，收进它支撑区间的右端（530 − 16 − 半个树宽）：" + JSON.stringify([now.region, now.x]));
  sim = drop(capsuleAt(505, 545, 500), (s) => {       /* 更高但太窄（支撑区间 8px），雪人要 34px */
    const man = spawnOn(s, LEDGE), id = s.grabSnowmanAt(man.x, man.bottomY - 10);
    assert.equal(s.dragSnowman(id, 525, 200), true);
    assert.equal(s.releaseSnowman(), true);
  });
  step(sim, 1.5);
  now = sim.snapshot().snowmen[0];
  assert.deepEqual([now.region, now.masses.length], [1, 3], "窄的那颗放不下，落到下面宽的 chip 顶上，完整不碎：" + JSON.stringify(now));
  assert.ok(now.x <= 530 - 16 - 1, "收进 chip 的支撑区间：" + now.x);
});

test("D17 站在悬空胶囊上的雪人、胶囊被撤掉、正下方檐面的那格已经被别的雪人站住：顺着檐面滑到最近的空位，先来的不动，完整不碎", () => {
  const surfaces = world();
  surfaces.push(capsuleAt(700, 800, 280));           /* 悬空胶囊（下标 3），下面是空着的檐面 */
  const sim = makeSim({ surfaces }); step(sim, 0.5);
  const place = (man, x, from) => {
    const id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
    assert.ok(id, "抓起");
    assert.equal(sim.dragSnowman(id, x, from), true);
    assert.equal(sim.releaseSnowman(), true);
    step(sim, 1.5);
    return sim.snapshot().snowmen.find((m) => m.id === id);
  };
  const b = place(spawnOn(sim, LEDGE), 750, LEDGE_Y - 5);
  assert.ok(b && b.region === LEDGE && Math.abs(b.x - 750) < 1, "前提：B 站在檐面 750 上：" + JSON.stringify(b));
  assert.equal(sim.spawnSnowmanNow(LEDGE), true); step(sim, 0.5);
  const a = sim.snapshot().snowmen.find((m) => m.region === LEDGE && m.id !== b.id);
  const aTop = place(a, 750, 200);
  assert.deepEqual([aTop.region, aTop.x], [3, 750], "前提：A 落在悬空胶囊顶上：" + JSON.stringify(aTop));
  assert.equal(sim.setGeometry(world(), { width: W, height: 800 }, null), true, "悬空胶囊撤掉");
  step(sim, 2);
  const now = manOf(sim, a.id);
  assert.ok(now, "A 还在：" + JSON.stringify(sim.snapshot().snowmen.map((m) => [m.id, m.region, Math.round(m.x)])));
  assert.deepEqual([now.region, now.masses.length], [LEDGE, 3], "落在檐面上，完整：" + JSON.stringify(now));
  assert.ok(Math.abs(now.x - 720) < 1, "正下方那一格被 B 站着，往左滑 30px 到最近的空位：" + now.x);
  const bNow = manOf(sim, b.id);
  assert.ok(bNow && Math.abs(bNow.x - 750) < 1, "B 没被动过：" + JSON.stringify(bNow && bNow.x));
});

test("D18 整排胶囊出现、檐口上两只雪人同时被罩住：一只挪到卡片左侧地面、一只挪到右侧（同侧让位），都完整落下", () => {
  const sim = makeSim({ surfaces: noCapsuleWorld() }); step(sim, 0.5);
  const place = (man, x) => {
    const id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
    assert.ok(id, "抓起");
    assert.equal(sim.dragSnowman(id, x, LEDGE_Y - 5), true);
    assert.equal(sim.releaseSnowman(), true);
    step(sim, 1);
    return manOf(sim, id);
  };
  const m1 = spawnOn(sim, LEDGE);
  assert.equal(sim.spawnSnowmanNow(LEDGE), true); step(sim, 0.5);
  const [s1, s2] = sim.snapshot().snowmen;
  place(s1, 300); place(s2, 700);
  const two = sim.snapshot().snowmen;
  assert.ok(two.length === 2 && two.every((m) => m.region === LEDGE), "前提：两只雪人站在檐口上：" + JSON.stringify(two.map((m) => [Math.round(m.x), m.region])));
  assert.equal(sim.setGeometry(fullRow(), { width: W, height: 800 }, null), true, "整排胶囊出现");
  step(sim, 2.5);
  const after = sim.snapshot().snowmen, GROUND_AFTER = 5;
  assert.equal(after.length, 2, "都在：" + JSON.stringify(after.map((m) => [m.region, Math.round(m.x), m.masses.length])));
  assert.ok(after.every((m) => m.region === GROUND_AFTER && m.masses.length === 3), "都完整落到地面上：" + JSON.stringify(after.map((m) => [m.region, Math.round(m.x)])));
  assert.ok(Math.abs(after[0].x - after[1].x) >= 30 - 1e-6, "同侧让位，没有叠上：" + JSON.stringify(after.map((m) => m.x)));
  assert.ok(Math.min(after[0].x, after[1].x) <= 187 + 1 && Math.max(after[0].x, after[1].x) >= 1013 - 1, "分居卡片两侧（187／1013）：" + JSON.stringify(after.map((m) => Math.round(m.x))));
});

test("D19 胶囊顶上站着伙伴：礼物从它上方松手也不叠上去，落到下面檐面上罩沿外的空位", () => {
  const sim = makeSim({ buddies: true, gifts: true });
  sim.setBuddyCounts({ buddyPuppy: 1, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 });
  step(sim, 0.5);
  const puppy = sim.snapshot().buddies[0];
  assert.ok(puppy.region === 1, "前提：小狗站在胶囊顶上：" + JSON.stringify([puppy.region, puppy.x, puppy.y]));
  const g = restingGift(sim);
  assert.ok(g, "前提：有一件落定的礼物");
  const id = sim.grabGiftAt(g.x, g.y);
  assert.equal(sim.dragGift(id, puppy.x, 200), true);
  assert.equal(sim.releaseGift(), true);
  step(sim, 4);
  const now = giftOf(sim, id);
  assert.ok(now, "礼物还在：" + JSON.stringify(now));
  assert.notEqual(now.region, 1, "不落到有伙伴站着的胶囊顶上：" + JSON.stringify(now));
  if (now.region === LEDGE) assert.ok(now.x < CHIP.x - 16 || now.x > CHIP.x + CHIP.width + 16, "落在檐面上胶囊罩沿之外：" + now.x);
});

test("D20 树正掉向胶囊顶、半路上胶囊被撤掉：从当前高度改落到下面檐面的同一条竖线上，不瞬移到承载线上，也不回原位", () => {
  const sim = makeSim(); step(sim, 0.5);
  const tree = sim.snapshot().trees[0], id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.equal(sim.dragTree(id, 475, 200), true);
  assert.equal(sim.releaseTree(), true);
  step(sim, 0.1);
  const mid = treeOf(sim, id);
  assert.ok(mid && mid.region === 1 && mid.baseY < 400, "前提：正掉向胶囊顶：" + JSON.stringify(mid));
  assert.equal(sim.setGeometry(noCapsuleWorld(), { width: W, height: 800 }, null), true, "胶囊撤掉");
  const after = treeOf(sim, id);
  assert.ok(after, "树还在");
  assert.deepEqual([after.region, after.x], [LEDGE, 475], "改落到檐面同一条竖线上：" + JSON.stringify([after.region, after.x]));
  assert.ok(after.baseY < 500, "没有瞬移到承载线上（还在半空继续掉）：" + after.baseY);
  step(sim, 1.5);
  const done = treeOf(sim, id);
  assert.ok(done && Math.abs(done.baseY - LEDGE_Y) < 3, "落在檐口承载线上：" + JSON.stringify(done));
});

test("D21 两棵用户树各站在一颗胶囊上、两颗胶囊一起被撤掉、下面檐面只剩同一处空位：让位按新面号比对，一前一后错开，不叠到同一个点", () => {
  const surfaces = world();
  surfaces.splice(2, 0, capsuleAt(540, 650, LEDGE_Y - 40));   /* 第二颗状态胶囊（下标 2），与 chip 相邻 */
  const sim = makeSim({ surfaces }); step(sim, 0.5);
  const put = (id, x) => {
    const cur = treeOf(sim, id);
    assert.equal(sim.grabTreeAt(cur.x, cur.baseY - 10), id, "抓起");
    assert.equal(sim.dragTree(id, x, 200), true);
    assert.equal(sim.releaseTree(), true);
    step(sim, 1.5);
  };
  const a = sim.snapshot().trees[0].id;
  put(a, 514);                                        /* chip（420–530）顶上靠右：收进它支撑区间的右端 493.84 */
  assert.equal(sim.addTree(), true, "面板「加树」"); step(sim, 0.5);
  const b = sim.snapshot().trees.find((t) => t.id !== a).id;
  put(b, 560);                                        /* 第二颗（540–650）顶上靠左：收进它支撑区间的左端 576.16 */
  assert.deepEqual([treeOf(sim, a).region, treeOf(sim, b).region], [1, 2], "前提：两棵树各在一颗胶囊顶上：" + JSON.stringify([treeOf(sim, a), treeOf(sim, b)].map((t) => [t.region, Math.round(t.x * 100) / 100])));
  /* 新几何：两颗胶囊都没了，檐面上留两道遮挡（300–545、600–744），中间只隔出 561–584 这一处空位——站得下一棵树，站不下两棵 */
  const next = noCapsuleWorld();
  next[LEDGE].occluders = [{ role: "capsule", x: 300, y: LEDGE_Y - 40, width: 245, height: 32, radii: ROUND }, { role: "capsule", x: 600, y: LEDGE_Y - 40, width: 144, height: 32, radii: ROUND }];
  assert.equal(sim.setGeometry(next, { width: W, height: 800 }, null), true);
  step(sim, 2);
  const xs = [treeOf(sim, a), treeOf(sim, b)].map((t) => t && t.region === LEDGE ? Math.round(t.x * 100) / 100 : null).sort((p, q) => p - q);
  assert.deepEqual(xs, [571.16, 770.16], "一棵进了中间那处空位（站定避让后 571.16），另一棵认出它已占住、越过右边那道遮挡落下（站定避让后 770.16）；不叠到同一个点：" + JSON.stringify(xs));
});

test("D21c 用户树站在胶囊上、胶囊被撤掉的同时它头顶上悬着一颗胶囊：落点从树自己的脚算起，落在正下方的檐面上——不会往上跳到头顶那颗上", () => {
  const sim = makeSim({ surfaces: world() }); step(sim, 0.5);
  const a = sim.snapshot().trees[0].id;
  const cur = treeOf(sim, a);
  assert.equal(sim.grabTreeAt(cur.x, cur.baseY - 10), a, "抓起");
  assert.equal(sim.dragTree(a, 475, 200), true);
  assert.equal(sim.releaseTree(), true);
  step(sim, 1.5);
  assert.deepEqual([treeOf(sim, a).region, treeOf(sim, a).x], [1, 475], "前提：树站在状态胶囊顶上：" + JSON.stringify(treeOf(sim, a)));
  /* 新几何：那颗胶囊没了；同一处横向范围、比它高 100px 的地方悬着一颗（对话区里的状态胶囊）；正下方还是檐面 */
  const next = noCapsuleWorld();
  next.push(capsuleAt(420, 530, LEDGE_Y - 140));
  assert.equal(sim.setGeometry(next, { width: W, height: 800 }, null), true);
  step(sim, 1.5);
  const now = treeOf(sim, a);
  assert.deepEqual([now.region, now.x], [LEDGE, 475], "落在正下方的檐面上，横向不动：" + JSON.stringify([now.region, now.x]));
  assert.ok(Math.abs(now.baseY - LEDGE_Y) < 2, "脚落在檐口的高度上，不是头顶那颗胶囊的顶上（高 100px）：" + now.baseY);
});

test("D21d 用户树站在悬空的胶囊上、正下方檐面的落点处停着一棵自动树：胶囊撤掉时自动树不算占位（它随后重新落位自己让开），用户树落在正下方", () => {
  const [bareLedge, ground] = noCapsuleWorld();
  const floating = capsuleAt(150, 350, LEDGE_Y - 140);     /* 对话区里悬着的状态胶囊，正下方是檐口左缘 */
  const sim = makeSim({ surfaces: [bareLedge, floating, ground] }); step(sim, 0.5);
  const auto = sim.snapshot().trees.find((t) => t.region === LEDGE && t.user !== true);
  assert.ok(auto && Math.abs(auto.x - 249.16) < 0.5, "前提：檐口左缘有一棵自动树：" + JSON.stringify(sim.snapshot().trees));
  assert.equal(sim.addTree(), true, "面板「加树」"); step(sim, 0.5);
  const a = sim.snapshot().trees.find((t) => t.user === true).id;
  const cur = treeOf(sim, a);
  assert.equal(sim.grabTreeAt(cur.x, cur.baseY - 10), a, "抓起");
  assert.equal(sim.dragTree(a, auto.x, 400), true);          /* 松手在自动树的正上方：落到悬空胶囊的顶上 */
  assert.equal(sim.releaseTree(), true);
  step(sim, 1.5);
  assert.deepEqual([treeOf(sim, a).region, treeOf(sim, a).x], [1, auto.x], "前提：用户树站在悬空胶囊顶上、自动树的正上方：" + JSON.stringify(treeOf(sim, a)));
  assert.equal(sim.setGeometry([bareLedge, ground], { width: W, height: 800 }, null), true, "悬空胶囊撤掉");
  step(sim, 1.5);
  const now = treeOf(sim, a), rest = sim.snapshot().trees.filter((t) => t.id !== a && t.region === LEDGE);
  assert.deepEqual([now.region, Math.abs(now.x - auto.x) < 1.5], [LEDGE, true], "落在正下方的檐面上，没有被自动树的老位置挤开：" + JSON.stringify([now.region, now.x]));
  assert.ok(rest.every((t) => Math.abs(t.x - now.x) >= 24 - 1e-6), "留下来的自动树重新落位后不与它叠在一起：" + JSON.stringify(rest.map((t) => [t.id, t.x])));
});

test("D13c 站在悬空胶囊上的雪人遇上胶囊被撤掉、正下方的状态胶囊顶上停着伙伴（状态胶囊的面序前移）：同样不落在伙伴身上", () => {
  const w = world();
  const floating = Object.assign(capsuleAt(420, 530, LEDGE_Y - 140), { allowed: Object.assign({}, ALLOWED, { maxConcurrentActors: 1, pet: false }) });   /* 伙伴不上去的悬空胶囊 */
  const sim = makeSim({ surfaces: [w[LEDGE], floating, w[1], w[GROUND]], buddies: true });
  sim.setBuddyCounts({ buddyPuppy: 1, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 });
  step(sim, 0.5);
  const puppy = sim.snapshot().buddies[0];
  assert.ok(puppy.region === 2 && puppy.x > 446 && puppy.x < 484, "前提：小狗站在状态胶囊顶上（下标 2）：" + JSON.stringify([puppy.region, puppy.x, puppy.y]));
  const man = spawnOn(sim, LEDGE), id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.ok(id, "抓起雪人");
  const tx = Math.max(453.5, puppy.x + 12);                   /* 落点挨着它（不到 26px），雪人在悬空胶囊的支撑区间里放得下 */
  assert.equal(sim.dragSnowman(id, tx, 400), true);
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 1.5);
  assert.deepEqual([manOf(sim, id).region, manOf(sim, id).x], [1, tx], "前提：雪人落在悬空胶囊顶上、小狗的正上方偏右一点：" + JSON.stringify(manOf(sim, id)));
  assert.equal(sim.setGeometry([w[LEDGE], w[1], w[GROUND]], { width: W, height: 800 }, null), true, "悬空胶囊撤掉：状态胶囊从下标 2 挪到 1");
  step(sim, 1.5);
  const now = manOf(sim, id), dog = sim.snapshot().buddies[0];
  assert.ok(now && now.masses.length === 3, "完整不碎：" + JSON.stringify(now));
  assert.ok(!(now.region === 1 && Math.abs(now.x - dog.x) < 26), "没有落在小狗身边 26px 以内的胶囊顶上：" + JSON.stringify([now.region, now.x, dog.region, dog.x]));
  assert.equal(now.region, LEDGE, "落到下面的檐面上：" + JSON.stringify([now.region, now.x]));
  assert.ok(now.x <= CHIP.x - 16 + 1e-6 || now.x >= CHIP.x + CHIP.width + 16 - 1e-6, "停在胶囊罩沿外的空位：" + now.x);
});
test("D21e 树站在悬空胶囊上、正下方的状态胶囊顶上停着伙伴：悬空胶囊撤掉时（状态胶囊的面序前移）不落在伙伴身上，滑到旁边", () => {
  const w = world();
  const floating = Object.assign(capsuleAt(420, 530, LEDGE_Y - 140), { allowed: Object.assign({}, ALLOWED, { maxConcurrentActors: 1, pet: false }) });   /* 伙伴不上去的悬空胶囊 */
  const sim = makeSim({ surfaces: [w[LEDGE], floating, w[1], w[GROUND]], buddies: true });
  sim.setBuddyCounts({ buddyPuppy: 1, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 });
  step(sim, 0.5);
  const puppy = sim.snapshot().buddies[0];
  assert.ok(puppy.region === 2 && puppy.x > 446 && puppy.x < 484, "前提：小狗站在状态胶囊顶上（下标 2，排在意空胶囊后面）：" + JSON.stringify([puppy.region, puppy.x, puppy.y]));
  const tx = puppy.x + 10;                                     /* 落点挨着它（不到 26px），又在悬空胶囊的支撑区间里 */
  assert.equal(sim.addTree(), true, "面板「加树」"); step(sim, 0.5);
  const a = sim.snapshot().trees.find((t) => t.user === true).id;
  const cur = treeOf(sim, a);
  assert.equal(sim.grabTreeAt(cur.x, cur.baseY - 10), a, "抓起");
  assert.equal(sim.dragTree(a, tx, 400), true);
  assert.equal(sim.releaseTree(), true);
  step(sim, 1.5);
  assert.deepEqual([treeOf(sim, a).region, treeOf(sim, a).x], [1, tx], "前提：树站在悬空胶囊顶上、小狗的正上方偏右一点：" + JSON.stringify(treeOf(sim, a)));
  assert.equal(sim.setGeometry([w[LEDGE], w[1], w[GROUND]], { width: W, height: 800 }, null), true, "悬空胶囊撤掉：状态胶囊从下标 2 挪到 1");
  step(sim, 1.5);
  const now = treeOf(sim, a), dog = sim.snapshot().buddies[0];
  assert.ok(!(now.region === 1 && Math.abs(now.x - dog.x) < 26), "没有落在小狗身边 26px 以内的胶囊顶上：" + JSON.stringify([now.region, now.x, dog.region, dog.x]));
  assert.equal(now.region, LEDGE, "落到下面的檐面上：" + JSON.stringify([now.region, now.x]));
  assert.ok(now.x <= CHIP.x - 16 + 1e-6 || now.x >= CHIP.x + CHIP.width + 16 - 1e-6, "停在胶囊罩沿外的空位（哪边近去哪边）：" + now.x);
});

test("D22d 同一次几何变更里一棵用户树站的胶囊被撤掉、另一棵站的时间线台阶也没了：两棵都重锚到檐面上，一前一后错开——不管哪一棵先处理", () => {
  for (const shelfFirst of [false, true]) {
    const w = world();
    const shelf = { id: "shelf", epoch: 3, paneKey: "P", kind: "ledge", role: "timeline", layerKey: "timeline", x0: 220, x1: 980, top: 300, baseY: 300, legal: true,
      radii: FLAT, supportSpan: { left: 229, right: 971 }, occluders: [], allowed: ALLOWED };
    const sim = makeSim({ surfaces: [w[LEDGE], w[1], w[GROUND], shelf] }); step(sim, 0.5);
    const put = (id, x, y) => {
      const cur = treeOf(sim, id);
      assert.equal(sim.grabTreeAt(cur.x, cur.baseY - 10), id, "抓起");
      assert.equal(sim.dragTree(id, x, y), true);
      assert.equal(sim.releaseTree(), true);
      step(sim, 1.5);
    };
    const first = sim.snapshot().trees[0].id;
    put(first, 475, shelfFirst ? 200 : 470);            /* 从 200 松手直接种到台阶上；从 470 松手离台阶、离檐面都超过 120px，掉到胶囊顶 */
    assert.equal(treeOf(sim, first).region, shelfFirst ? 3 : 1, "前提：第一棵" + (shelfFirst ? "站在台阶上" : "站在胶囊顶上") + "：" + JSON.stringify(treeOf(sim, first)));
    assert.equal(sim.addTree(), true, "面板「加树」"); step(sim, 0.5);
    const second = sim.snapshot().trees.find((t) => t.id !== first).id;
    put(second, 475, shelfFirst ? 470 : 200);
    assert.deepEqual([treeOf(sim, first).region, treeOf(sim, second).region], shelfFirst ? [3, 1] : [1, 3], "前提：一棵在胶囊顶、一棵在台阶上，横向同一处：" + JSON.stringify([treeOf(sim, first), treeOf(sim, second)].map((t) => [t.region, t.x])));
    assert.equal(sim.setGeometry(noCapsuleWorld(), { width: W, height: 800 }, null), true, "胶囊和台阶一起没了，只剩檐面和地面");
    step(sim, 1.5);
    const xs = [first, second].map((id) => { const t = treeOf(sim, id); return t && t.region === LEDGE ? Math.round(t.x * 100) / 100 : null; }).sort((p, q2) => p - q2);
    assert.deepEqual(xs, [451, 475], (shelfFirst ? "台阶树先" : "胶囊树先") + "：两棵都落到檐面上，一在 475、另一棵让到左侧 24px 外的 451，不叠到同一个点");
  }
});

test("D22e 丢了台阶的树重锚到的檐面被整排胶囊排满（行里一个空位都没有）：不丢、坐标照旧有效，随后被对账挪到卡片旁地面", () => {
  const w = world();
  const shelf = { id: "shelf", epoch: 3, paneKey: "P", kind: "ledge", role: "timeline", layerKey: "timeline", x0: 220, x1: 980, top: 300, baseY: 300, legal: true,
    radii: FLAT, supportSpan: { left: 229, right: 971 }, occluders: [], allowed: ALLOWED };
  const sim = makeSim({ surfaces: [w[LEDGE], w[1], w[GROUND], shelf] }); step(sim, 0.5);
  const a = sim.snapshot().trees[0].id;
  const cur = treeOf(sim, a);
  assert.equal(sim.grabTreeAt(cur.x, cur.baseY - 10), a, "抓起");
  assert.equal(sim.dragTree(a, 475, 200), true);                /* 120px 内直接种到台阶上 */
  assert.equal(sim.releaseTree(), true);
  step(sim, 1.5);
  assert.equal(treeOf(sim, a).region, 3, "前提：树站在时间线台阶上：" + JSON.stringify(treeOf(sim, a)));
  assert.equal(sim.setGeometry(fullRow(), { width: W, height: 800 }, null), true, "台阶没了；檐面上是排满的一行胶囊");
  step(sim, 1 / 60);
  const held = treeOf(sim, a);
  assert.ok(held && Number.isFinite(held.x) && Number.isFinite(held.baseY), "行里找不到空位：重锚到的位置先留着（夹进檐面范围里），坐标有效、树没丢：" + JSON.stringify(held));
  step(sim, 2.5);
  const now = treeOf(sim, a);
  assert.deepEqual([now.region, Math.abs(now.x - 184) < 1, Math.abs(now.baseY - 800) <= 2], [5, true, true], "随后被对账挪到输入卡片左旁的地面上：" + JSON.stringify([now.region, now.x, now.baseY]));
});

test("D22f 同一次几何变更里檐口右移 100px、又一棵树站的台阶没了：丢面的树让位时按其它树平移之后的新位置比对，两棵不挤在一起——不管哪一棵先处理", () => {
  for (const shelfFirst of [false, true]) {
    const w = world();
    const shelf = { id: "shelf", epoch: 3, paneKey: "P", kind: "ledge", role: "timeline", layerKey: "timeline", x0: 300, x1: 900, top: 300, baseY: 300, legal: true,
      radii: FLAT, supportSpan: { left: 309, right: 891 }, occluders: [], allowed: ALLOWED };
    const sim = makeSim({ surfaces: [w[LEDGE], w[1], w[GROUND], shelf] }); step(sim, 0.5);
    const put = (id, x, y) => {
      const cur = treeOf(sim, id);
      assert.equal(sim.grabTreeAt(cur.x, cur.baseY - 10), id, "抓起");
      assert.equal(sim.dragTree(id, x, y), true);
      assert.equal(sim.releaseTree(), true);
      step(sim, 1.5);
    };
    const first = sim.snapshot().trees[0].id;
    put(first, shelfFirst ? 340 : 280, shelfFirst ? 200 : 600);     /* 台阶上的 340；檐面上的 280（离地 40px，直接种） */
    assert.equal(treeOf(sim, first).region, shelfFirst ? 3 : 0, "前提：" + JSON.stringify(treeOf(sim, first)));
    assert.equal(sim.addTree(), true, "面板「加树」"); step(sim, 0.5);
    const second = sim.snapshot().trees.find((t) => t.id !== first).id;
    put(second, shelfFirst ? 280 : 340, shelfFirst ? 600 : 200);
    assert.deepEqual([treeOf(sim, first).region, treeOf(sim, second).region], shelfFirst ? [3, 0] : [0, 3], "前提：一棵在檐面 280、一棵在台阶 340：" + JSON.stringify([treeOf(sim, first), treeOf(sim, second)].map((t) => [t.region, t.x])));
    /* 新几何：檐口 220–980 → 320–1080（整条右移 100px），台阶没了。檐面上的树跟着挪到 380；台阶上的重锚到 340+（320−300）=360，让到 354 */
    assert.equal(sim.setGeometry(world({ x0: 320, x1: 1080 }), { width: W, height: 800 }, null), true);
    step(sim, 1.5);
    const xs = [first, second].map((id) => { const t = treeOf(sim, id); return t && t.region === LEDGE ? Math.round(t.x * 100) / 100 : null; }).sort((p, q2) => p - q2);
    assert.ok(xs.every((x) => x !== null), (shelfFirst ? "台阶树先" : "檐面树先") + "：两棵都在檐面上：" + JSON.stringify(xs));
    assert.ok(xs[1] - xs[0] >= 24 - 1e-6, (shelfFirst ? "台阶树先" : "檐面树先") + "：间距不到 24px 算挤在一起（基线：拿旧位置比对时只隔 20px）：" + JSON.stringify(xs));
    assert.ok(Math.abs(xs[1] - 380) < 2 && Math.abs(xs[0] - 354) < 2, (shelfFirst ? "台阶树先" : "檐面树先") + "：檐面上的在 380，重锚的让到 354：" + JSON.stringify(xs));
  }
});

test("D22g 同一次几何变更里檐口净缩窄 220px（左沿右移 300、右沿右移 80）、又一棵树站的台阶没了：预测贴边的树时连「夹进新面范围」也算上，丢面的树照样让开——不管哪一棵先处理", () => {
  for (const shelfFirst of [false, true]) {
    const w = world();
    const shelf = { id: "shelf", epoch: 3, paneKey: "P", kind: "ledge", role: "timeline", layerKey: "timeline", x0: 300, x1: 900, top: 300, baseY: 300, legal: true,
      radii: FLAT, supportSpan: { left: 309, right: 891 }, occluders: [], allowed: ALLOWED };
    const sim = makeSim({ surfaces: [w[LEDGE], w[1], w[GROUND], shelf] }); step(sim, 0.5);
    const put = (id, x, y) => {
      const cur = treeOf(sim, id);
      assert.equal(sim.grabTreeAt(cur.x, cur.baseY - 10), id, "抓起");
      assert.equal(sim.dragTree(id, x, y), true);
      assert.equal(sim.releaseTree(), true);
      step(sim, 1.5);
    };
    assert.equal(sim.snapshot().trees.length, 2, "前提：檐面上和台阶上各有一棵自动树，没有别的树碍事：" + JSON.stringify(sim.snapshot().trees.map((t) => [t.id, t.region])));
    const first = sim.snapshot().trees[0].id, second = sim.snapshot().trees[1].id;
    put(first, shelfFirst ? 820 : 958, shelfFirst ? 200 : 600);     /* 台阶上的 820；檐面上贴右端的 958（直接种） */
    assert.equal(treeOf(sim, first).region, shelfFirst ? 3 : 0, "前提：" + JSON.stringify(treeOf(sim, first)));
    put(second, shelfFirst ? 958 : 820, shelfFirst ? 600 : 200);
    assert.deepEqual([treeOf(sim, first).region, treeOf(sim, second).region], shelfFirst ? [3, 0] : [0, 3], "前提：一棵贴在檐面右端 958、一棵在台阶 820：" + JSON.stringify([treeOf(sim, first), treeOf(sim, second)].map((t) => [t.region, t.x])));
    /* 新几何：檐口 220–980 → 520–1060。贴边的树跟着右移 300 到 1258、再被夹回右端 1051；
     * 台阶上的重锚到 820+（520−300）=1040——只算平移时预测它在 1258、误判这里空着（基线：两棵只隔 11px） */
    assert.equal(sim.setGeometry(world({ x0: 520, x1: 1060 }), { width: W, height: 800 }, null), true);
    step(sim, 1.5);
    const xs = [first, second].map((id) => { const t = treeOf(sim, id); return t && t.region === LEDGE ? Math.round(t.x * 100) / 100 : null; }).sort((p, q2) => p - q2);
    assert.deepEqual(xs, [1022, 1051], (shelfFirst ? "台阶树先" : "檐面树先") + "：贴边的在 1051，重锚的让到左侧 29px 外的 1022，不叠到一起");
  }
});

test("D22 用户树站在胶囊上、胶囊被撤掉又哪儿都站不下（松手处正下方一条雪面都没有）：不删，落到同一个窗格的檐面上去", () => {
  const w = world({ x0: 600, x1: 980 });              /* 檐口 600–980，下面没有地面 */
  const surfaces = [w[LEDGE], capsuleAt(300, 400, LEDGE_Y - 40)];
  surfaces[LEDGE].occluders = [];
  const sim = makeSim({ surfaces }); step(sim, 0.5);
  const tree = sim.snapshot().trees[0], id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.equal(sim.dragTree(id, 350, 200), true);
  assert.equal(sim.releaseTree(), true);
  step(sim, 1.5);
  assert.deepEqual([treeOf(sim, id).region, treeOf(sim, id).x], [1, 350], "前提：树站在悬在檐口左侧的那颗胶囊顶上：" + JSON.stringify(treeOf(sim, id)));
  assert.equal(sim.setGeometry([w[LEDGE]], { width: W, height: 800 }, null), true, "胶囊撤掉：正下方没有任何雪面");
  step(sim, 1.5);
  const now = treeOf(sim, id);
  assert.ok(now, "用户树不丢：" + JSON.stringify(sim.snapshot().trees.map((t) => [t.id, t.region])));
  assert.deepEqual([now.region, now.x], [LEDGE, 609], "重锚到同一个窗格的檐面上（夹进支撑区间左端）：" + JSON.stringify(now));
  assert.ok(now.baseY <= LEDGE_Y + 1.5 && now.baseY >= LEDGE_Y - 26, "站在檐口的雪面上（SnowFX 5.2：树种在落位时的雪面顶，根埋 1.5px）：" + now.baseY);
});

test("D22b 站在悬空胶囊上的用户雪人、胶囊被撤掉、下面整排胶囊占满檐口而且没有地面：哪儿都站不下也不丢，像用户树一样落到同一个窗格的檐面上（雪量照旧记在它名下）", () => {
  const bare = world({ x0: 220, x1: 980 });
  const surfaces = [Object.assign({}, bare[LEDGE], { occluders: [] }), capsuleAt(700, 800, 280)];
  const sim = makeSim({ surfaces }); step(sim, 0.5);
  const man = spawnOn(sim, LEDGE), id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.equal(sim.dragSnowman(id, 750, 200), true);
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 1.5);
  assert.equal(manOf(sim, id).region, 1, "前提：雪人站在悬空胶囊顶上：" + JSON.stringify(manOf(sim, id)));
  /* 整排窄胶囊占满檐口（12 颗 60px、缝 4px：平顶段 28px，放不下底球半径 17 的雪人；缝比罩沿窄，檐面上不留空位），没有地面。
   * 面序里把一颗窄胶囊排在檐面前面：同窗格重锚只认非胶囊面，不会把它搁到窄胶囊顶上 */
  const bare2 = world();
  const pills = [];
  for (let k = 0; k < 12; k++) pills.push({ x: 220 + k * (760 / 12), width: 760 / 12 - 4 });
  bare2[LEDGE].occluders = pills.map((c) => ({ role: "capsule", x: c.x, y: LEDGE_Y - 40, width: c.width, height: 32, radii: ROUND }));
  const pill = (k) => Object.assign(capsuleAt(pills[k].x, pills[k].x + pills[k].width, LEDGE_Y - 40), { id: "narrow" + k });
  const row = [pill(0), bare2[LEDGE]].concat(pills.slice(1).map((c, k) => pill(k + 1)));
  const ledBefore = sim.ledger(), mass = man.masses.reduce((sum, m) => sum + m, 0);
  assert.ok(Math.abs(ledBefore.snowmen - mass) < 1e-9, "前提：场上只有它一个雪人：" + JSON.stringify([ledBefore.snowmen, mass]));
  assert.equal(sim.setGeometry(row, { width: W, height: 800 }, null), true);
  const kept = manOf(sim, id);
  assert.ok(kept, "哪儿都站不下：用户雪人还在（基线：被当成雪量收走）");
  assert.deepEqual([kept.region, Number.isFinite(kept.x) && Math.abs(kept.x - 750) < 1, kept.masses.length], [1, true, 3], "落到同一个窗格的檐面上（面序里排在窄胶囊后面的下标 1），横向不动，完整不碎：" + JSON.stringify(kept));
  step(sim, 2.5);
  const ledAfter = sim.ledger(), now = manOf(sim, id);
  assert.ok(now && now.region === 1 && now.masses.length === 3, "行里没有空位、又没有地面可去：留在檐面上，没有被收走：" + JSON.stringify(now));
  assert.ok(Math.abs(ledAfter.snowmen - mass) < 1e-9, "雪量照旧记在它名下：" + JSON.stringify(ledAfter.snowmen));
  assert.ok(Math.abs(ledAfter.error) < 1e-6, "雪量守恒：" + ledAfter.error);
});

test("D22j 两只用户雪人各站在一颗悬空胶囊上（同一处横向、一高一低）、正下方的时间线台阶被胶囊排满、没有地面：胶囊撤掉后都落到同窗格的檐面上，后落的让开先落的", () => {
  /* 窗格 P：檐面（有空位）、时间线台阶（顶 400，被一道胶囊整个罩住，行里没有空位）、两颗上下叠着的悬空胶囊（顶 280、顶 200） */
  const shelf = { id: "shelf", epoch: 3, paneKey: "P", kind: "ledge", role: "timeline", layerKey: "timeline", x0: 400, x1: 900, top: 400, baseY: 400, legal: true,
    radii: FLAT, supportSpan: { left: 409, right: 891 }, occluders: [{ role: "capsule", x: 400, y: 380, width: 500, height: 32, radii: ROUND }], allowed: ALLOWED };
  const low = capsuleAt(700, 800, 280), high = Object.assign(capsuleAt(700, 800, 200), { id: "capHigh" });
  const sim = makeSim({ surfaces: [world({ x0: 220, x1: 980 })[LEDGE], shelf, low, high] }); step(sim, 0.5);
  const place = (x, y) => {
    const m0 = spawnOn(sim, LEDGE), sid = sim.grabSnowmanAt(m0.x, m0.bottomY - 10);
    assert.ok(sid, "抓起");
    assert.equal(sim.dragSnowman(sid, x, y), true);
    assert.equal(sim.releaseSnowman(), true);
    step(sim, 1.5);
    return sid;
  };
  const a = place(750, 240), b = place(740, 150);
  assert.deepEqual([manOf(sim, a).region, manOf(sim, b).region], [2, 3], "前提：一只在低的胶囊顶上、一只在高的胶囊顶上：" + JSON.stringify([manOf(sim, a), manOf(sim, b)].map((m) => [m.region, m.x, m.bottomY])));
  const before = sim.ledger().snowmen;
  assert.equal(sim.setGeometry([world({ x0: 220, x1: 980 })[LEDGE], shelf], { width: W, height: 800 }, null), true, "两颗悬空胶囊都撤掉；台阶还在、还被罩着");
  const ka = manOf(sim, a), kb = manOf(sim, b);
  assert.ok(ka && kb, "两只都在（正下方的台阶没有空位、又没有地面：基线是把它们都收走）");
  assert.deepEqual([ka.region, ka.x, kb.region, kb.x], [LEDGE, 750, LEDGE, 716], "都落到同窗格的檐面上：先落的在 750，后落的让到左侧 34px 外的 716：" + JSON.stringify([ka, kb].map((m) => [m.region, m.x])));
  assert.ok(Math.abs(sim.ledger().snowmen - before) < 1e-9, "雪量都还记在它们名下");
  step(sim, 2.5);
  const na = manOf(sim, a), nb = manOf(sim, b), foot = (m) => m.bottomY + Math.sqrt(m.masses[0] / (Math.PI * 0.7));   /* bottomY 是底球球心，脚底要加半径 */
  assert.ok(na && nb && na.region === LEDGE && nb.region === LEDGE && Math.abs(na.x - nb.x) >= 30 - 1e-6, "落定后都还在檐面上、相隔不小于 30px：" + JSON.stringify([na.x, nb.x]));
  assert.ok([na, nb].every((m) => Math.abs(foot(m) - surfaceTop(sim, LEDGE, m.x)) < 1.5), "脚底都落在檐面各自的雪面顶上（两只大小不同、各处雪深也不同，比脚底不比球心）：" + JSON.stringify([na, nb].map((m) => [foot(m), surfaceTop(sim, LEDGE, m.x)])));
});

test("D22k 站在悬空胶囊右端的用户雪人、那一端伸在檐面范围之外、胶囊撤掉后檐面又被整排窄胶囊排满：重锚到檐面时夹进檐面范围（不出界），行里没有空位就先留在右端内沿", () => {
  const ledge = world({ x0: 220, x1: 980 })[LEDGE];
  const sim = makeSim({ surfaces: [Object.assign({}, ledge, { occluders: [] }), capsuleAt(940, 1040, 280)] }); step(sim, 0.5);
  const man = spawnOn(sim, LEDGE), id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.equal(sim.dragSnowman(id, 1019, 200), true);                 /* 胶囊支撑区间（956–1024）的右端附近，出了檐面的 980 */
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 1.5);
  assert.deepEqual([manOf(sim, id).region, manOf(sim, id).x], [1, 1007], "前提：雪人站在悬空胶囊的右端上（支撑区间让开半径，夹到 1007，仍在檐面的 971 之外）：" + JSON.stringify(manOf(sim, id)));
  /* 整排窄胶囊占满檐口（同 D22b）：行里一个空位都没有，顺行找空位也会落空——只剩「夹进檐面范围」这一步把它收回来 */
  const pills = [];
  for (let k = 0; k < 12; k++) pills.push({ x: 220 + k * (760 / 12), width: 760 / 12 - 4 });
  const row = [Object.assign({}, ledge, { occluders: pills.map((c) => ({ role: "capsule", x: c.x, y: LEDGE_Y - 40, width: c.width, height: 32, radii: ROUND })) })]
    .concat(pills.map((c, k) => Object.assign(capsuleAt(c.x, c.x + c.width, LEDGE_Y - 40), { id: "narrow" + k })));
  assert.equal(sim.setGeometry(row, { width: W, height: 800 }, null), true, "悬空胶囊撤掉；檐面上是排满的一行窄胶囊");
  const now = manOf(sim, id);
  assert.ok(now, "还在");
  assert.deepEqual([now.region, now.x], [LEDGE, 971], "正下方没有面（1007 出了檐面范围）：重锚到同窗格的檐面、夹到右端内沿 971：" + JSON.stringify([now.region, now.x]));
});

test("D22i 站在悬空胶囊上的用户雪人、胶囊被撤掉后它所在的窗格里再没有任何面、正下方也没有面：这时才归还雪量（账目守恒）", () => {
  /* 另一个窗格（Q）里只有一颗悬空胶囊；窗格 P 的檐面和地面都够不到它的横向位置 */
  const sim = makeSim({ surfaces: [world({ x0: 220, x1: 580 })[LEDGE], world({ x0: 220, x1: 580, groundX1: 600 })[GROUND], Object.assign(capsuleAt(700, 800, 280), { paneKey: "Q" })] }); step(sim, 0.5);
  const man = spawnOn(sim, LEDGE), id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.equal(sim.dragSnowman(id, 750, 200), true);
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 1.5);
  assert.equal(manOf(sim, id).region, 2, "前提：雪人站在那个窗格唯一的面上（悬空胶囊）：" + JSON.stringify(manOf(sim, id)));
  const mass = man.masses.reduce((sum, m) => sum + m, 0);
  assert.equal(sim.setGeometry([world({ x0: 220, x1: 580 })[LEDGE], world({ x0: 220, x1: 580, groundX1: 600 })[GROUND]], { width: W, height: 800 }, null), true, "悬空胶囊撤掉；地面只到 600，它脚下什么都没有");
  assert.equal(manOf(sim, id), undefined, "窗格里没有面可去：雪人不在了");
  const led = sim.ledger();
  assert.ok(Math.abs(led.snowmen) < 1e-9, "雪量不再记在雪人名下：" + led.snowmen);
  assert.ok(Math.abs(led.error) < 1e-6, "归还的部分入了账：" + led.error);
  assert.ok(Math.abs(mass) > 0, "前提：它有雪量：" + mass);
});

test("D22l 自动雪人也会站到胶囊上（檐口被撤时落到下方的悬空胶囊上）：那颗胶囊再被撤掉、又没有地方可去，自动雪人照旧归还雪量（不像用户雪人那样保留）", () => {
  const bare = world().filter((s) => s.kind !== "capsule");           /* [檐口, 地面]：去掉胶囊微表面，欢迎雪人才堆得成；地面下标是 1 */
  bare[LEDGE].occluders = [];
  /* 地面够不到檐口锚侧的横向位置；悬空胶囊在檐口下方 60px，平顶段正对着锚侧，第二步才出现 */
  const shortGround = Object.assign({}, bare[1], { x1: 280, supportSpan: { left: 6, right: 274 }, occluders: [] });
  const floating = capsuleAt(289, 391, LEDGE_Y + 60);
  const sim = makeSim({ buddies: true, surfaces: [bare[LEDGE], shortGround] }); step(sim, 0.5);
  sim.setBuddyCounts({ buddyPuppy: 1, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 });
  let auto = null;
  for (let t = 0; t < 60 * 10 && !auto; t++) { sim.advance(1 / 60); auto = sim.snapshot().snowmen.find((m) => !m.user) || null; }
  assert.ok(auto && auto.region === LEDGE, "前提：檐口上有一个伙伴堆的自动雪人：" + JSON.stringify(auto));
  assert.ok(Math.abs(auto.x - 342) < 30, "前提：它停在檐口的锚侧：" + auto.x);
  assert.equal(sim.setGeometry([floating, shortGround], { width: W, height: 800 }, null), true, "檐口被撤掉，下方出现一颗悬空胶囊");
  step(sim, 2);
  const fallen = sim.snapshot().snowmen.find((m) => m.id === auto.id);
  assert.ok(fallen && fallen.region === 0 && fallen.user !== true, "它掉到正下方的悬空胶囊上，还是自动雪人：" + JSON.stringify(fallen));
  assert.equal(sim.setGeometry([shortGround], { width: W, height: 800 }, null), true, "悬空胶囊也撤掉；地面够不到它");
  assert.equal(sim.snapshot().snowmen.length, 0, "自动雪人无处可去：归还雪量（「自动雪人也保留」的变异会把它挪到地面上）：" + JSON.stringify(sim.snapshot().snowmen));
  const led = sim.ledger();
  assert.ok(Math.abs(led.snowmen) < 1e-9 && Math.abs(led.error) < 1e-6, "雪量入账、守恒：" + JSON.stringify(led));
});

test("D22m 重锚只往下落：同窗格唯一的非胶囊面在雪人原来站的位置上方时，不往上跳过去（没有地方可去才归还雪量）", () => {
  const shelf = { id: "shelf", epoch: 3, paneKey: "P", kind: "ledge", role: "timeline", layerKey: "timeline", x0: 600, x1: 900, top: 150, baseY: 150, legal: true,
    radii: FLAT, supportSpan: { left: 609, right: 891 }, occluders: [], allowed: ALLOWED };
  const sim = makeSim({ surfaces: [shelf, capsuleAt(700, 800, 280)] }); step(sim, 0.5);
  const man = spawnOn(sim, LEDGE), id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.equal(sim.dragSnowman(id, 750, 271), true);                   /* 离上方的台阶 121px（超出直接种的范围），落到下面的悬空胶囊上 */
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 1.5);
  assert.deepEqual([manOf(sim, id).region, manOf(sim, id).x], [1, 750], "前提：雪人站在悬空胶囊上：" + JSON.stringify(manOf(sim, id)));
  assert.equal(sim.setGeometry([shelf], { width: W, height: 800 }, null), true, "悬空胶囊撤掉；同窗格只剩上方那级台阶");
  assert.equal(manOf(sim, id), undefined, "不往上跳到台阶上；正下方又没有面：归还雪量：" + JSON.stringify(sim.snapshot().snowmen));
  assert.ok(Math.abs(sim.ledger().error) < 1e-6, "雪量入账、守恒：" + sim.ledger().error);
});

test("V04 伙伴的雪球炮在途时面序收缩（从最后一个面打出的炮，那个面的下标越界）：之后的帧照常推进，不抛异常", () => {
  const sim = makeSim({ buddies: true });
  let pending = -1;
  for (let t = 0; t < 60 * 240 && pending < 0; t++) { sim.advance(1 / 60); if (sim.snapshot().cannons.some((c) => c.region === GROUND)) pending = t; }
  assert.ok(pending >= 0, "前提：有一枚从地面打出的炮在途");
  const w = world();
  assert.equal(sim.setGeometry([w[LEDGE], w[GROUND]], { width: W, height: 800 }, null), true, "状态胶囊撤掉：面数 3 → 2，地面的下标前移");
  assert.equal(sim.snapshot().cannons.length, 0, "几何变更时在途的炮一并清掉");
  assert.doesNotThrow(() => step(sim, 3), "接下来的帧照常推进（基线：炮击发的那一刻 Cannot read properties of undefined (reading 'x0')）");
  assert.ok(sim.snapshot().buddies.length >= 1 && Number.isFinite(sim.snapshot().buddies[0].x), "伙伴与场景还在：" + JSON.stringify(sim.snapshot().buddies[0]));
});

test("D15b 伙伴堆的自动雪人被整排胶囊罩住、挪到卡片旁地面上：还是自动件（以后超预算照样让位），只是位置登记上去", () => {
  const sim = makeSim({ buddies: true, surfaces: world().filter((s) => s.kind !== "capsule") });   /* 同 D04c：去掉胶囊微表面，欢迎雪人才堆得成 */
  sim.setBuddyCounts({ buddyPuppy: 1, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 });
  let auto = null;
  for (let t = 0; t < 60 * 10 && !auto; t++) { sim.advance(1 / 60); auto = sim.snapshot().snowmen.find((m) => !m.user) || null; }
  assert.ok(auto && auto.region === LEDGE, "前提：檐口上有一个自动雪人：" + JSON.stringify(auto));
  assert.equal(sim.setGeometry(fullRow(), { width: W, height: 800 }, null), true, "整排胶囊出现");
  const item = sim.decorItem("snowman." + auto.id);
  assert.deepEqual([item.region, item.user], [5, false], "位置登记到地面上，仍是自动位（整排世界里地面是下标 5）：" + JSON.stringify(item));
  step(sim, 2);
  const now = manOf(sim, auto.id);
  assert.deepEqual([now.region, now.masses.length, !!now.user], [5, 3, false], "完整落到地面上，身份没变：" + JSON.stringify(now));
});

test("D23 站在胶囊上的雪人、脚下那颗被撤掉、旁边一颗胶囊滑到脚下：落在滑过来的那颗顶上，不穿过它掉到下面，完整不碎", () => {
  const old = capsuleAt(900, 1000, LEDGE_Y - 40);
  old.id = "old";                                     /* 等下要平移：id、epoch 不变雪才跟着走 */
  /* 檐口的遮挡体跟着胶囊走（真机上胶囊既是面也是檐口的遮挡体，不然半空松手会直接种到檐面上） */
  const capOcc = (c) => ({ role: "capsule", x: c.x0, y: LEDGE_Y - 40, width: c.x1 - c.x0, height: 32, radii: ROUND });
  const w = noCapsuleWorld(), ledgeWith = (...caps) => Object.assign({}, w[LEDGE], { occluders: caps.map(capOcc) });
  const sim = makeSim({ surfaces: [ledgeWith(old), old, w[1]] });   /* 檐口、老胶囊、地面 */
  step(sim, 8);                                      /* 老胶囊积出厚雪帽 */
  const fresh = capsuleAt(700, 800, LEDGE_Y - 40);
  assert.equal(sim.setGeometry([ledgeWith(old, fresh), old, fresh, w[1]], { width: W, height: 800 }, null), true, "旁边出现一颗新胶囊（还没有雪）");
  const man = spawnOn(sim, LEDGE), id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.equal(sim.dragSnowman(id, 750, 560), true);
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 0.6);
  assert.equal(manOf(sim, id).region, 2, "前提：雪人落在新胶囊顶上：" + JSON.stringify(manOf(sim, id)));
  assert.ok(LEDGE_Y - 8 - surfaceTop(sim, 1, 950) >= 6, "前提：老胶囊积着雪帽：" + JSON.stringify(surfaceTop(sim, 1, 950)));
  const slid = Object.assign({}, old, { x0: 700, x1: 800, supportSpan: { left: 716, right: 784 } });
  assert.equal(sim.setGeometry([ledgeWith(slid), slid, w[1]], { width: W, height: 800 }, null), true, "新胶囊撤掉，老胶囊滑到雪人脚下");
  step(sim, 1.5);
  const now = manOf(sim, id);
  assert.ok(now, "雪人还在：" + JSON.stringify(sim.snapshot().snowmen.map((m) => [m.region, Math.round(m.x)])));
  assert.deepEqual([now.region, now.x, now.masses.length], [1, 750, 3], "落在滑过来的那颗顶上，没有穿过它掉到檐面：" + JSON.stringify(now));
  assert.ok(Math.abs(now.bottomY + 17 - surfaceTop(sim, 1, 750)) < 1.5, "脚底站在它的雪面上：" + JSON.stringify([now.bottomY + 17, surfaceTop(sim, 1, 750)]));
});

test("D15c 沿地面往外找走到地面尽头就停：左侧被一道地面控件一直挡到头时改去右侧；右侧地面很短、紧贴位置又被占着时改去左侧——不会落到地面范围之外", () => {
  const run = (rowEdit, occupantX, coveredX) => {
    const sim = makeSim({ surfaces: noCapsuleWorld() }); step(sim, 0.5);
    const place = (m0, x, from = LEDGE_Y - 5) => {
      const id = sim.grabSnowmanAt(m0.x, m0.bottomY - 10);
      assert.ok(id, "抓起");
      assert.equal(sim.dragSnowman(id, x, from), true);
      assert.equal(sim.releaseSnowman(), true);
      step(sim, 1);
      return sim.snapshot().snowmen.find((m) => m.id === id);
    };
    place(spawnOn(sim, LEDGE), occupantX === null ? 300 : occupantX);   /* 先生成的那只：占位用，或者只是站到别处 */
    assert.equal(sim.spawnSnowmanNow(LEDGE), true); step(sim, 0.5);
    const c = sim.snapshot().snowmen.find((m) => m.region === LEDGE);
    if (coveredX !== 300) place(c, coveredX);                            /* 站在檐口上，等会儿被整排胶囊罩住 */
    const row = fullRow();
    rowEdit(row);
    assert.equal(sim.setGeometry(row, { width: W, height: 800 }, null), true);
    step(sim, 2.5);
    return sim.snapshot().snowmen.find((m) => m.id === c.id);
  };
  /* 左侧：地面上靠左有一道 178px 宽的控件（罩沿到 194），紧贴卡片的 187 被它挡着，从那儿往左一直到地面尽头都在它的罩沿里 */
  let now = run((row) => { row[5].occluders.push({ role: "dock", x: 0, y: 700, width: 178, height: 100, radii: FLAT }); }, null, 300);
  assert.deepEqual([now.region, Math.round(now.x)], [5, 1013], "左侧走到头都没有位子，改去右侧紧贴卡片的位置：" + JSON.stringify([now.region, now.x]));
  /* 右侧：地面只到 1010（紧贴位置 1001 站得下），1001 已经停着一只，再往右就出了地面 */
  now = run((row) => { Object.assign(row[5], { x1: 1010, supportSpan: { left: 6, right: 1004 } }); }, 1001, 800);
  assert.deepEqual([now.region, Math.round(now.x)], [5, 187], "右侧走到头没有位子，改去左侧：" + JSON.stringify([now.region, now.x]));
});

test("D15d 卡片两侧的地面都放不下第二只：哪儿都去不了，被罩住的雪人留在原地（坐标照旧有效）", () => {
  const sim = makeSim({ surfaces: noCapsuleWorld() }); step(sim, 0.5);
  const place = (m0, x, from = LEDGE_Y - 5) => {
    const id = sim.grabSnowmanAt(m0.x, m0.bottomY - 10);
    assert.ok(id, "抓起");
    assert.equal(sim.dragSnowman(id, x, from), true);
    assert.equal(sim.releaseSnowman(), true);
    step(sim, 1);
    return sim.snapshot().snowmen.find((m) => m.id === id);
  };
  place(spawnOn(sim, LEDGE), 187);
  assert.equal(sim.spawnSnowmanNow(LEDGE), true); step(sim, 0.5);
  const c = sim.snapshot().snowmen.find((m) => m.region === LEDGE);
  place(c, 475);
  const row = fullRow();
  /* 左侧：187 被占着，再往左（166 以内，到地面的 9 为止）都在一道地面控件（20–150）的罩沿里；右侧：地面只到 1004，卡片罩沿（996）以外站不到。
   * 控件从 20 起、不从 0 起：两侧都找遍了得到的是「没有」（不是 0），0 这个位置本身得是空着的才试得出来 */
  row[5].occluders.push({ role: "dock", x: 20, y: 700, width: 130, height: 100, radii: FLAT });
  Object.assign(row[5], { x1: 1004, supportSpan: { left: 6, right: 998 } });
  assert.equal(sim.setGeometry(row, { width: W, height: 800 }, null), true);
  step(sim, 2.5);
  const now = sim.snapshot().snowmen.find((m) => m.id === c.id);
  assert.ok(now && Number.isFinite(now.x) && Number.isFinite(now.bottomY), "坐标有效：" + JSON.stringify(now));
  assert.deepEqual([now.region, Math.round(now.x), now.masses.length], [LEDGE, 475, 3], "两侧都放不下：留在原地，完整：" + JSON.stringify([now.region, now.x]));
});

test("D15e 离卡片两侧一样远（卡片的正上方）：被罩住的雪人挪到左侧——同距取左", () => {
  const sim = makeSim({ surfaces: noCapsuleWorld() }); step(sim, 0.5);
  const c = spawnOn(sim, LEDGE), id = sim.grabSnowmanAt(c.x, c.bottomY - 10);
  assert.equal(sim.dragSnowman(id, 600, LEDGE_Y - 5), true);          /* 卡片（220–980）的正中 */
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 1);
  assert.equal(sim.setGeometry(fullRow(), { width: W, height: 800 }, null), true);
  step(sim, 2.5);
  const now = manOf(sim, id);
  assert.deepEqual([now.region, Math.round(now.x)], [5, 187], "两侧一样远，取左侧：" + JSON.stringify([now.region, now.x]));
});

test("D15f 整排中间留着一道刚好站得下一只雪人的缝、缝里已经站着一只：另一只被罩住时那格不算空位，去卡片旁的地面", () => {
  const capOcc = (x0, x1) => ({ role: "capsule", x: x0, y: LEDGE_Y - 40, width: x1 - x0, height: 32, radii: ROUND });
  const pills = [capsuleAt(220, 460, LEDGE_Y - 40), capsuleAt(500, 740, LEDGE_Y - 40), capsuleAt(748, 980, LEDGE_Y - 40)];   /* 460–500 一道 40px 的缝 */
  const sim = makeSim({ surfaces: noCapsuleWorld() }); step(sim, 0.5);
  const place = (m0, x) => {
    const id = sim.grabSnowmanAt(m0.x, m0.bottomY - 10);
    assert.ok(id, "抓起");
    assert.equal(sim.dragSnowman(id, x, LEDGE_Y - 5), true);
    assert.equal(sim.releaseSnowman(), true);
    step(sim, 1);
    return sim.snapshot().snowmen.find((m) => m.id === id);
  };
  const a = place(spawnOn(sim, LEDGE), 478);                         /* 将来那道缝的正中 */
  assert.equal(sim.spawnSnowmanNow(LEDGE), true); step(sim, 0.5);
  const b = sim.snapshot().snowmen.find((m) => m.region === LEDGE && m.id !== a.id);
  place(b, 700);
  const w = world();
  assert.equal(sim.setGeometry([Object.assign({}, w[LEDGE], { occluders: pills.map((p) => capOcc(p.x0, p.x1)) })].concat(pills, [w[GROUND]]), { width: W, height: 800 }, null), true, "整排出现");
  step(sim, 2.5);
  const aNow = manOf(sim, a.id), bNow = manOf(sim, b.id);
  assert.deepEqual([aNow.region, Math.round(aNow.x)], [LEDGE, 478], "缝里的那只没动（它的身位正好在缝里）：" + JSON.stringify([aNow.region, aNow.x]));
  assert.deepEqual([bNow.region, Math.round(bNow.x), bNow.masses.length], [pills.length + 1, 1013, 3], "被罩住的那只：行里唯一的空位已经被占，挪到卡片旁的地面上：" + JSON.stringify([bNow.region, bNow.x]));
});

test("D21b 只是别的树所在面的下标变了（它没挪）：重新落位的树照样认出它占着的位置，不叠上去", () => {
  const capOcc = (x0, x1) => ({ role: "capsule", x: x0, y: LEDGE_Y - 40, width: x1 - x0, height: 32, radii: ROUND });
  const w = world();
  const sim = makeSim(); step(sim, 0.5);
  const put = (id, x) => {
    const cur = treeOf(sim, id);
    assert.equal(sim.grabTreeAt(cur.x, cur.baseY - 10), id, "抓起");
    assert.equal(sim.dragTree(id, x, 200), true);
    assert.equal(sim.releaseTree(), true);
    step(sim, 1.5);
  };
  const a = sim.snapshot().trees[0].id;
  put(a, 580);                                        /* 状态胶囊右边的檐面上 */
  assert.equal(sim.addTree(), true, "面板「加树」"); step(sim, 0.5);
  const b = sim.snapshot().trees.find((t) => t.id !== a).id;
  put(b, 514);                                        /* 状态胶囊顶上（493.84） */
  assert.deepEqual([treeOf(sim, a).region, treeOf(sim, b).region], [LEDGE, 1], "前提：一棵在檐面、一棵在胶囊顶上");
  /* 新几何：胶囊没了、它的位置上换成一整片遮挡（300–546）；面序最前面插进一颗别处的胶囊——檐面的下标从 0 变成 1 */
  const next = [capsuleAt(800, 900, LEDGE_Y - 40), Object.assign({}, w[LEDGE], { occluders: [capOcc(300, 546)] }), w[GROUND]];
  assert.equal(sim.setGeometry(next, { width: W, height: 800 }, null), true);
  step(sim, 2);
  const ta = treeOf(sim, a), tb = treeOf(sim, b);
  assert.ok(ta && tb && ta.region === 1 && tb.region === 1, "两棵树都在檐面（新下标 1）上：" + JSON.stringify([ta && ta.region, tb && tb.region]));
  assert.equal(Math.round(ta.x * 100) / 100, 580, "檐面上的那棵没动：" + ta.x);
  assert.ok(tb.x - ta.x >= 24 - 1e-6 && Math.abs(tb.x - 607.84) < 2, "胶囊上的那棵顺行滑到 565.84 时发现 580 处已有树，再往外让到 607.84 附近（站定避让还会再推开一点）：" + JSON.stringify([ta.x, tb.x]));
});

test("D22c 两棵用户树各站在一颗胶囊上、两颗一起被撤掉又哪儿都站不下：都重锚到同一个窗格的檐面上，一前一后错开 24px", () => {
  const w = world({ x0: 600, x1: 980 });              /* 檐口 600–980，下面没有地面 */
  const surfaces = [Object.assign({}, w[LEDGE], { occluders: [] }), capsuleAt(300, 400, LEDGE_Y - 40), capsuleAt(310, 410, LEDGE_Y - 40)];
  const sim = makeSim({ surfaces }); step(sim, 0.5);
  const put = (id, x) => {
    const cur = treeOf(sim, id);
    assert.equal(sim.grabTreeAt(cur.x, cur.baseY - 10), id, "抓起");
    assert.equal(sim.dragTree(id, x, 200), true);
    assert.equal(sim.releaseTree(), true);
    step(sim, 1.5);
  };
  const a = sim.snapshot().trees[0].id;
  put(a, 380);
  assert.equal(sim.addTree(), true, "面板「加树」"); step(sim, 0.5);
  const b = sim.snapshot().trees.find((t) => t.id !== a).id;
  put(b, 405);
  assert.deepEqual([treeOf(sim, a).region, treeOf(sim, b).region], [1, 2], "前提：两棵树各在一颗胶囊顶上：" + JSON.stringify([treeOf(sim, a), treeOf(sim, b)].map((t) => [t.region, Math.round(t.x * 100) / 100])));
  assert.equal(sim.setGeometry([surfaces[0]], { width: W, height: 800 }, null), true, "两颗胶囊都撤掉：正下方没有任何雪面");
  step(sim, 1.5);
  const xs = [treeOf(sim, a), treeOf(sim, b)].map((t) => t && t.region === LEDGE ? Math.round(t.x * 100) / 100 : null).sort((p, q2) => p - q2);
  assert.deepEqual(xs, [609, 633], "都重锚到檐面上，第二棵让开 24px：" + JSON.stringify(xs));
});

test("D07e 正下方同时有一级台阶和一颗胶囊：先碰到的是台阶就落在台阶上，不穿过它掉到胶囊顶上", () => {
  const surfaces = world();
  surfaces.push({ id: "shelf", epoch: 3, paneKey: "P", kind: "ledge", role: "timeline", layerKey: "timeline", x0: 400, x1: 560, top: 300, baseY: 300, legal: true,
    radii: FLAT, supportSpan: { left: 406, right: 554 }, occluders: [], allowed: ALLOWED });
  const SHELF = 3;
  const sim = makeSim({ surfaces }); step(sim, 0.5);
  const man = spawnOn(sim, GROUND), id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.equal(sim.dragSnowman(id, 475, 150), true);   /* 台阶上方 150px；台阶下面正对着状态胶囊 */
  assert.equal(sim.releaseSnowman(), true);
  const now = manOf(sim, id);
  assert.deepEqual([now.region, now.x], [SHELF, 475], "落在台阶上（它比胶囊高，先碰到）：" + JSON.stringify(now));
});

/* ------------------------------------------------------------------ 输入层（真实模拟＋文档级指针事件） */
/* 文档级指针事件的输入层：假的 document／window／root，与 overlay-theme-snow-input 的夹具同款（事件监听按真实 DOM 的语义
 * 可以同名多个——拖拽与悬停卷雪各挂一个文档级 pointermove）；场景用上面真实的三面世界。 */
function mountInput(sim) {
  const context = pack.loadFragments(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "31-mouse-snow", "14-snow-input", "12-snow-audio", "43-decor-layout"]);
  function target() {
    const events = new Map();
    return { events, addEventListener(n, f) { if (!events.has(n)) events.set(n, new Set()); events.get(n).add(f); },
      removeEventListener(n, f) { const list = events.get(n); if (list) { list.delete(f); if (!list.size) events.delete(n); } },
      emit(n, event = {}) { for (const fn of events.get(n) || []) fn(event); } };
  }
  const root = { children: [], appendChild(n) { n.parent = this; this.children.push(n); } };
  const doc = Object.assign(target(), { visibilityState: "visible", hasFocus: () => true,
    createElement() { let captured = null; const attributes = new Map(); return Object.assign(target(), { style: {}, setAttribute(key, value) { attributes.set(key, value); }, getAttribute(key) { return attributes.get(key); }, focus() { this.focused = true; },
      setPointerCapture(id) { captured = id; }, hasPointerCapture(id) { return captured === id; }, releasePointerCapture(id) { if (captured === id) captured = null; },
      remove() { this.parent.children = this.parent.children.filter((item) => item !== this); } }); } });
  const win = target();
  const input = context.zuSnowCreateInput({ document: doc, window: win, root, simulation: sim, snowmen: true, stackLabel: "堆雪人",
    surfaces: [{ kind: "ledge", rect: { x: 0, y: 0, width: W, height: 800 } }], isCurrent: () => true, subscribeInvalidation: () => () => {} });
  assert.equal(input.mount(), true, "输入层挂上");
  const ev = (pointerId, x, y, timeStamp) => ({ pointerId, button: 0, clientX: x, clientY: y, timeStamp, cancelable: true, preventDefault() { this.prevented = true; } });
  return { input, doc, win, ev };
}
function anotherGift(sim, known) {
  let t = 0;
  while (t < 60 * 40) {
    const fresh = sim.snapshot().gifts.find((g) => g.resting && known.indexOf(g.id) < 0);
    if (fresh) return fresh;
    if (!sim.snapshot().sleigh) sim.requestSleigh("manual", LEDGE);
    sim.advance(1 / 60); t++;
  }
  return null;
}
test("D09 真实输入链路：按住礼物拖着走、松手＝放下（不打开）；按住没动就松手＝打开；别的指针动不了它；取消＝从手里放下；按住太久没动再松不算点击；宿主控件上的按下不抓", () => {
  const sim = makeSim({ gifts: true });
  const g1 = restingGift(sim);
  assert.ok(g1, "前提：有一件落定的礼物");
  const ui = mountInput(sim), known = [g1.id];
  const onControl = { ...ui.ev(1, g1.x, g1.y, 1), target: { closest() { return {}; } } };
  ui.doc.emit("pointerdown", onControl);
  assert.equal(onControl.prevented, undefined, "宿主控件上的按下不被场景消费");
  assert.equal(giftOf(sim, g1.id).carried, false, "礼物没被抓起");
  const down = ui.ev(1, g1.x, g1.y, 10);
  ui.doc.emit("pointerdown", down);
  assert.equal(down.prevented, true, "按在礼物上：场景消费");
  assert.equal(giftOf(sim, g1.id).carried, true, "按下即抓起");
  ui.doc.emit("pointermove", ui.ev(1, 600, 200, 50));
  assert.deepEqual([giftOf(sim, g1.id).x, giftOf(sim, g1.id).y], [600, 200], "手里的礼物跟指针走");
  ui.doc.emit("pointermove", ui.ev(2, 10, 10, 51));
  assert.deepEqual([giftOf(sim, g1.id).x, giftOf(sim, g1.id).y], [600, 200], "别的指针动不了它");
  ui.doc.emit("pointerup", ui.ev(2, 10, 10, 60));
  assert.equal(giftOf(sim, g1.id).carried, true, "别的指针松手不放");
  ui.doc.emit("pointerup", ui.ev(1, 600, 200, 90));
  assert.deepEqual([giftOf(sim, g1.id).x, giftOf(sim, g1.id).y, giftOf(sim, g1.id).carried, giftOf(sim, g1.id).user, giftOf(sim, g1.id).pinned], [600, 200, false, true, undefined], "拖过再松手＝放下（从松手处往下掉），不打开");
  const g2 = anotherGift(sim, known); known.push(g2.id);
  assert.ok(g2, "又等到一件落定的礼物");
  const at = giftOf(sim, g2.id);
  ui.doc.emit("pointerdown", ui.ev(1, at.x, at.y, 1000));
  ui.doc.emit("pointerup", ui.ev(1, at.x, at.y, 1030));
  assert.equal(giftOf(sim, g2.id), undefined, "按住没动就松手＝打开");
  const g3 = anotherGift(sim, known); known.push(g3.id);
  assert.ok(g3, "第三件落定的礼物");
  const at3 = giftOf(sim, g3.id);
  ui.doc.emit("pointerdown", ui.ev(1, at3.x, at3.y, 2000));
  ui.doc.emit("pointermove", ui.ev(1, 300, 300, 2010));
  ui.doc.emit("pointercancel", ui.ev(1, 300, 300, 2020));
  assert.deepEqual([giftOf(sim, g3.id).x, giftOf(sim, g3.id).y, giftOf(sim, g3.id).carried, !!giftOf(sim, g3.id)], [300, 300, false, true], "取消＝从手里放下（照落点规则），不打开");
  const g4 = anotherGift(sim, known); known.push(g4.id);
  assert.ok(g4, "第四件落定的礼物");
  const at4 = giftOf(sim, g4.id);
  ui.doc.emit("pointerdown", ui.ev(1, at4.x, at4.y, 3000));
  ui.doc.emit("pointerup", ui.ev(1, at4.x, at4.y, 3700));
  assert.ok(giftOf(sim, g4.id), "按住 700ms 没动再松手不算点击：礼物还在");
  ui.doc.emit("pointerup", ui.ev(1, at4.x, at4.y, 3710));
  ui.input.dispose();
  assert.equal(ui.doc.events.size, 0, "卸载后文档级监听清空");
});
