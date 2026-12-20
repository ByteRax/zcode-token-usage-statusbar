"use strict";
/* 摆件拖出输入框（雪景 1.2.5，用户要求：「圣诞树也要支持拖拽到输入框外，请你检查还有哪些不能拖拽或者放置到输入框外的元素」）。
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
const PHYS = ["10-snow-physics", "43-decor-layout"];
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

/* ------------------------------------------------------------------ 树 */
test("D01 树拖到没有雪面的地方（对话区上空）就停在松手处：不弹回、不下落、照常出镜、不投影，不被胶囊行避让挪走，还能再抓；拖回雪面附近就种回雪面", () => {
  const sim = makeSim(); step(sim, 0.5);
  const tree = sim.snapshot().trees[0];
  assert.ok(tree && tree.region === LEDGE, "檐口上有一棵树");
  assert.ok(contacts(sim).some((c) => Math.abs(c[0] - tree.x) < 30 && Math.abs(c[1] - tree.baseY) < 1), "对照：站在檐口雪面上的树，树脚在接触阴影清单里");
  const id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.ok(id, "抓起树");
  assert.equal(sim.dragTree(id, 150, 200), true);
  assert.equal(sim.releaseTree(), true, "松在离任何雪面都超过 120px 的半空：停在松手处（以前回原位、返回 false）");
  step(sim, 3);
  let now = treeOf(sim, id);
  assert.deepEqual([now.x, now.baseY, now.pinned, now.user, now.region], [150, 200, true, true, LEDGE], "三秒后还停在松手处：" + JSON.stringify(now));
  assert.ok(!contacts(sim).some((c) => Math.abs(c[1] - 200) < 1), "钉在半空的树脚不落地，不投影（清单里没有脚在这一高度的落点）");
  assert.equal(sim.grabTreeAt(150, 200), id, "钉住的树还能抓");
  assert.equal(sim.dragTree(id, 475, 150), true);
  assert.equal(sim.releaseTree(), true);
  step(sim, 1.5);   /* 其间分配器对账六次 */
  now = treeOf(sim, id);
  assert.deepEqual([now.x, now.baseY, now.pinned], [475, 150, true], "钉在状态胶囊正上方 400px 处：胶囊行避让不挪它");
  assert.ok(!contacts(sim).some((c) => Math.abs(c[0] - 475) < 1 && Math.abs(c[1] - 150) < 1), "钉在檐口横向范围之内的半空里，树脚照样不投影");
  assert.equal(sim.grabTreeAt(475, 150), id);
  assert.equal(sim.dragTree(id, 300, 600), true);
  assert.equal(sim.releaseTree(), true);
  step(sim, 1.5);
  now = treeOf(sim, id);
  assert.deepEqual([now.region, now.pinned, now.user], [LEDGE, false, true], "拖回檐口雪面附近：种回雪面");
  assert.ok(Math.abs(now.x - 300) < 1 && now.baseY > LEDGE_Y - 40 && now.baseY <= LEDGE_Y + 1e-6, "落在檐口的雪面上：" + JSON.stringify([now.x, now.baseY]));
});

test("D02 近处有雪面、只是落点罩在状态胶囊或输入卡片上：照旧不收，回原位（不钉在控件上方）", () => {
  const sim = makeSim(); step(sim, 0.5);
  const tree = sim.snapshot().trees[0], id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.ok(id);
  const refuse = (x, y, why) => {
    assert.equal(sim.grabTreeAt(treeOf(sim, id).x, treeOf(sim, id).baseY), id, "抓起：" + why);
    assert.equal(sim.dragTree(id, x, y), true);
    assert.equal(sim.releaseTree(), false, why);
    const back = treeOf(sim, id);
    assert.deepEqual([back.pinned, back.x, back.baseY], [false, tree.x, tree.baseY], "回抓起前原位：" + why);
  };
  refuse(475, 560, "松在状态胶囊正上方（胶囊 ±16px 罩内不收树）");
  refuse(600, 770, "松在输入卡片内部、离两面都在 120px 内（卡片背后的地面罩内不收）");
  /* 没有地面的世界（输入卡片贴着窗口底）：卡片内部深处离唯一的雪面超过 120px，也不许钉——画出来盖在输入框里 */
  const bare = world().slice(0, 2), sim2 = makeSim({ surfaces: bare }); step(sim2, 0.5);
  const tree2 = sim2.snapshot().trees[0], id2 = sim2.grabTreeAt(tree2.x, tree2.baseY);
  assert.equal(sim2.dragTree(id2, 600, 775), true);
  assert.equal(sim2.releaseTree(), false, "卡片内部深处（离檐口 135px）：不收");
  assert.deepEqual([treeOf(sim2, id2).pinned, treeOf(sim2, id2).x, treeOf(sim2, id2).baseY], [false, tree2.x, tree2.baseY], "回抓起前原位");
});

test("D03 拖到输入卡片旁边：贴近地面就种到地面上（跨面），离地面远的半空就停在那里；卡片很高时压住卡片侧沿的位置不收", () => {
  /* 卡片 260px 高：卡片两侧、离地面超过 120px 的半空只能钉住；树冠压着卡片侧沿的不收，让开了就收。 */
  const sim = makeSim({ height: 900 }); step(sim, 0.5);
  const tree = sim.snapshot().trees[0], id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.ok(id);
  const groundTop = surfaceTop(sim, GROUND, 150), far = Math.round(groundTop - 150), nearY = Math.round(groundTop - 60);
  /* 树在卡片左沿之外（x=150／208），檐口的横向范围不包含它：只按离地面的距离算 */
  assert.ok(groundTop > 780 && far > LEDGE_Y, "前提：这个位置在卡片旁边、离地面 150px：" + groundTop);
  assert.equal(sim.dragTree(id, 150, far), true);
  assert.equal(sim.releaseTree(), true);
  step(sim, 2);
  let now = treeOf(sim, id);
  assert.deepEqual([now.x, now.baseY, now.pinned, now.user, now.region], [150, far, true, true, LEDGE], "卡片左侧、离两面都很远：停在松手处");
  assert.equal(sim.grabTreeAt(150, far), id);
  assert.equal(sim.dragTree(id, 208, far), true);
  assert.equal(sim.releaseTree(), false, "树基在卡片左沿外 12px、树冠压住卡片左沿：不收");
  now = treeOf(sim, id);
  assert.deepEqual([now.x, now.pinned], [150, true], "留在原先钉住的地方");
  assert.equal(sim.grabTreeAt(150, far), id);
  assert.equal(sim.dragTree(id, 150, nearY), true);
  const plantY = surfaceTop(sim, GROUND, 150);
  assert.equal(sim.releaseTree(), true);
  step(sim, 1.5);
  now = treeOf(sim, id);
  assert.deepEqual([now.region, now.pinned], [GROUND, false], "卡片左侧、贴近地面：种到地面上");
  assert.ok(Math.abs(now.x - 150) < 1 && Math.abs(now.baseY - plantY) < 3, "落在松手时地面的雪面上：" + JSON.stringify([now.x, now.baseY, plantY]));
});

test("D03b 对话区里悬着一枚状态胶囊（胶囊微表面）：树冠罩着它的位置不收，让开了才钉", () => {
  const surfaces = world();
  surfaces.push({ id: "high", epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", x0: 500, x1: 600, top: 280, baseY: 312, legal: true,
    radii: ROUND, supportSpan: { left: 516, right: 584 }, occluders: [], allowed: Object.assign({}, ALLOWED, { maxConcurrentActors: 1 }) });
  const sim = makeSim({ surfaces }); step(sim, 0.5);
  const tree = sim.snapshot().trees[0], id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.equal(sim.dragTree(id, 540, 300), true);
  assert.equal(sim.releaseTree(), false, "树冠罩着胶囊：不收");
  assert.equal(treeOf(sim, id).pinned, false);
  assert.equal(sim.grabTreeAt(treeOf(sim, id).x, treeOf(sim, id).baseY), id);
  assert.equal(sim.dragTree(id, 540, 276), true);
  assert.equal(sim.releaseTree(), true, "树基在胶囊上沿之上、树冠不碰它：钉在松手处");
  step(sim, 1);
  assert.deepEqual([treeOf(sim, id).x, treeOf(sim, id).baseY, treeOf(sim, id).pinned], [540, 276, true]);
});

/* ------------------------------------------------------------------ 雪人 */
test("D04 雪人同一条规则：停在松手处、不投影；钉在状态胶囊上方的雪人不被胶囊行避让挪走；罩在胶囊上的落点照旧不收", () => {
  const sim = makeSim(); step(sim, 0.5);
  assert.equal(sim.spawnSnowmanNow(LEDGE), true, "面板「堆个雪人」");
  step(sim, 0.5);
  const man = sim.snapshot().snowmen[0];
  const id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.ok(id, "抓起雪人");
  assert.equal(sim.dragSnowman(id, 600, 200), true);
  assert.equal(sim.releaseSnowman(), true, "松在对话区上空：停在松手处");
  step(sim, 1.5);   /* 其间分配器对账六次 */
  let now = manOf(sim, id);
  assert.deepEqual([now.x, now.bottomY, now.pinned, now.user], [600, 200, true, true], "钉在状态胶囊上方 400px 处，没被胶囊行避让拽走：" + JSON.stringify(now));
  assert.ok(!contacts(sim).some((c) => Math.abs(c[0] - 600) < 1), "钉在半空的雪人不投影");
  assert.equal(sim.grabSnowmanAt(now.x, now.bottomY - 10), id);
  assert.equal(sim.dragSnowman(id, 475, 600), true);
  assert.equal(sim.releaseSnowman(), false, "落点罩在状态胶囊上：不收");
  now = manOf(sim, id);
  assert.deepEqual([now.x, now.bottomY, now.pinned], [600, 200, true], "留在原先钉住的地方");
  assert.equal(sim.grabSnowmanAt(now.x, now.bottomY - 10), id);
  assert.equal(sim.dragSnowman(id, 475, 540), true);
  assert.equal(sim.releaseSnowman(), false, "状态胶囊正上方、离檐口雪面 100px（近处有面、只是落点被胶囊罩住）：也不收，不钉在胶囊上方");
  now = manOf(sim, id);
  assert.deepEqual([now.x, now.bottomY, now.pinned], [600, 200, true], "还留在原先钉住的地方");
  assert.equal(sim.grabSnowmanAt(now.x, now.bottomY - 10), id);
  assert.equal(sim.dragSnowman(id, 475, 200), true);
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 1.5);
  now = manOf(sim, id);
  assert.deepEqual([now.x, now.bottomY, now.pinned], [475, 200, true], "钉在状态胶囊正上方 400px 处：胶囊行避让不挪它");
  assert.equal(sim.grabSnowmanAt(now.x, now.bottomY - 10), id);
  assert.equal(sim.dragSnowman(id, 100, 690), true);
  assert.equal(sim.releaseSnowman(), true);
  step(sim, 1.5);
  now = manOf(sim, id);
  assert.deepEqual([now.region, now.pinned, now.masses.length], [GROUND, false, 3], "卡片左侧贴近地面：完整落到地面上，不碎");
  /* 卡片 260px 高：雪人身体压着卡片侧沿的位置不收，整个让到卡片外面才收 */
  const tall = makeSim({ height: 900 }); step(tall, 0.5);
  assert.equal(tall.spawnSnowmanNow(LEDGE), true); step(tall, 0.5);
  const man2 = tall.snapshot().snowmen[0], id2 = tall.grabSnowmanAt(man2.x, man2.bottomY - 10), br = Math.sqrt(man2.masses[0] / (Math.PI * 0.7));
  assert.equal(tall.dragSnowman(id2, 212, 750), true);
  assert.equal(tall.releaseSnowman(), false, "雪人身体压住卡片左沿：不收");
  assert.equal(manOf(tall, id2).pinned, false);
  assert.equal(tall.grabSnowmanAt(man2.x, man2.bottomY - 10), id2);
  assert.equal(tall.dragSnowman(id2, Math.round(212 - br - 2), 750), true);
  assert.equal(tall.releaseSnowman(), true, "整个身子在卡片左沿之外：钉在松手处");
  assert.deepEqual([manOf(tall, id2).x, manOf(tall, id2).bottomY, manOf(tall, id2).pinned], [212 - br - 2, 750, true]);
});

/* ------------------------------------------------------------------ 礼物 */
test("D05 礼物能拖走：松在半空就停在那里、不再 36 秒淡出，头顶上的伙伴不会冲上来捡；轻点（按住没动就松手）照旧打开；贴近雪面就落到雪面停住", () => {
  const sim = makeSim({ buddies: true, gifts: true });
  sim.setBuddyCounts({ buddyPuppy: 1, buddyPenguin: 0, buddyReindeer: 0, buddyGingerbread: 0, buddyPolarBear: 0, buddyElf: 0 });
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
  assert.deepEqual([now.x, now.y, now.carried, now.pinned], [600, 200, true, false], "手里的礼物跟指针走、不吃重力");
  assert.equal(sim.releaseGift(), true, "松在对话区上空");
  step(sim, 40);
  now = giftOf(sim, id1);
  assert.ok(now, "40 秒后还在（自动礼物 36 秒就淡出）");
  assert.deepEqual([now.x, now.y, now.pinned, now.user, now.fading], [600, 200, true, true, 0], "钉在松手处：" + JSON.stringify(now));
  /* 把小狗放到檐口上、正对着头顶那件礼物：旧逻辑只比 x，会冲过来把 400px 高处的礼物捡走 */
  const puppy = sim.snapshot().buddies[0];
  assert.equal(sim.grabBuddy(puppy.x, puppy.y - 24), puppy.id);
  assert.equal(sim.dragBuddy(600, 600, 1 / 60), true);
  assert.equal(sim.releaseBuddy(600, 600), true);
  step(sim, 8);
  assert.ok(giftOf(sim, id1), "头顶上的礼物没被捡走");
  assert.equal(sim.grabGiftAt(600, 200), id1, "再按住");
  assert.equal(sim.openGiftAt(600, 200), true, "按住没动就松手＝打开");
  assert.equal(giftOf(sim, id1), undefined, "礼物打开了");
  const g2 = restingGift(sim);
  assert.ok(g2, "又等到一件落定的礼物");
  const id2 = sim.grabGiftAt(g2.x, g2.y);
  assert.equal(sim.dragGift(id2, 100, 690), true);
  assert.equal(sim.releaseGift(), true);
  assert.deepEqual([giftOf(sim, id2).y, giftOf(sim, id2).resting, giftOf(sim, id2).region], [690, false, GROUND], "松手那一刻还在松手的高度：从这儿落到地面上（不是瞬间贴到雪面）");
  step(sim, 40);
  now = giftOf(sim, id2);
  assert.deepEqual([now.region, now.pinned, now.user, now.resting, now.fading], [GROUND, false, true, true, 0], "卡片左侧贴近地面：落到地面上停住，不淡出：" + JSON.stringify(now));
  assert.ok(Math.abs(now.x - 100) < 1 && Math.abs(now.y - (surfaceTop(sim, GROUND, 100) - 3)) < 4, "停在地面雪面上：" + JSON.stringify([now.x, now.y]));
});

test("D06 礼物落点罩在状态胶囊上：不收，回到原处、照旧是原来那件落定的礼物", () => {
  const sim = makeSim({ gifts: true });
  const g = restingGift(sim);
  assert.ok(g, "前提：有一件落定的礼物");
  const id = sim.grabGiftAt(g.x, g.y);
  assert.equal(sim.dragGift(id, 475, 600), true);
  assert.equal(sim.releaseGift(), false, "罩在胶囊上：不收");
  step(sim, 1);
  const back = giftOf(sim, id);
  assert.deepEqual([back.x, back.region, back.resting, back.pinned, back.user], [g.x, LEDGE, true, false, false], "回原处：" + JSON.stringify(back));
  assert.ok(Math.abs(back.y - g.y) < 5, "还在原来那片雪面上（雪还在下，雪面顶会抬高一两像素）：" + JSON.stringify([back.y, g.y]));
  /* 对话区里悬着一枚状态胶囊（胶囊微表面，离任何可种的雪面都很远）：礼身罩着它的位置不收，让开了就钉在松手处 */
  const surfaces = world(); step(sim, 20);
  surfaces.push({ id: "high", epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", x0: 500, x1: 600, top: 280, baseY: 312, legal: true,
    radii: ROUND, supportSpan: { left: 516, right: 584 }, occluders: [], allowed: Object.assign({}, ALLOWED, { maxConcurrentActors: 1 }) });
  assert.equal(sim.setGeometry(surfaces, { width: W, height: 800 }, null), true);
  const g2 = anotherGift(sim, [g.id]), id2 = g2 && g2.id;
  assert.ok(g2, "又等到一件落定的礼物");
  const at2 = giftOf(sim, id2);
  assert.equal(sim.grabGiftAt(at2.x, at2.y), id2);
  assert.equal(sim.dragGift(id2, 605, 300), true);
  assert.equal(sim.releaseGift(), false, "礼身压着胶囊右沿 4px：不收");
  assert.deepEqual([giftOf(sim, id2).pinned, giftOf(sim, id2).region, giftOf(sim, id2).resting], [false, LEDGE, true], "回原处、照旧落定");
  assert.equal(sim.grabGiftAt(giftOf(sim, id2).x, giftOf(sim, id2).y), id2);
  assert.equal(sim.dragGift(id2, 640, 300), true);
  assert.equal(sim.releaseGift(), true, "礼身在胶囊右侧之外：钉在松手处");
  /* 状态胶囊正上方、离檐口雪面不到 120px：近处有面、只是落点被胶囊罩住——不收、不钉在胶囊上方 */
  const g3 = anotherGift(sim, [g.id, id2]), id3 = g3 && g3.id;
  assert.ok(g3, "再等到一件落定的礼物");
  const at4 = giftOf(sim, id3);
  assert.equal(sim.grabGiftAt(at4.x, at4.y), id3);
  assert.equal(sim.dragGift(id3, 475, 540), true);
  assert.equal(sim.releaseGift(), false, "状态胶囊正上方 100px：不收");
  const back3 = giftOf(sim, id3);
  assert.deepEqual([back3.x, back3.y, back3.pinned, back3.resting, back3.region], [at4.x, at4.y, false, true, LEDGE], "回原处、照旧落定");
  step(sim, 5);
  assert.deepEqual([giftOf(sim, id2).x, giftOf(sim, id2).y, giftOf(sim, id2).pinned, giftOf(sim, id2).user, giftOf(sim, id2).fading], [640, 300, true, true, 0]);
});

/* ------------------------------------------------------------------ 几何变更 */
test("D07 钉在半空的树／雪人／礼物遇上几何变更：落回自己的面（夹进新的支撑区间），都还在、都出镜，雪人不碎", () => {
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
  assert.equal(sim.setGeometry(world({ x0: 300, x1: 1060 }), { width: W, height: 800 }, null), true, "输入卡片整体右移 80px");
  assert.deepEqual([treeOf(sim, tid).x, treeOf(sim, tid).baseY, treeOf(sim, tid).region, treeOf(sim, tid).pinned], [309, 200, LEDGE, false], "树夹进新的檐口范围、从原高度开始落");
  assert.deepEqual([manOf(sim, mid).x, manOf(sim, mid).bottomY, manOf(sim, mid).pinned], [680, 200, false], "雪人随卡片右移 80px、从原高度开始落");
  assert.deepEqual([giftOf(sim, gid).x, giftOf(sim, gid).y, giftOf(sim, gid).pinned, giftOf(sim, gid).resting], [780, 200, false, false], "礼物随卡片右移 80px、从原高度开始落");
  step(sim, 3);
  const t = treeOf(sim, tid), m = manOf(sim, mid), g = giftOf(sim, gid);
  assert.ok(t && m && g, "三件都在：" + JSON.stringify([!!t, !!m, !!g]));
  assert.deepEqual([t.region, t.pinned, t.x], [LEDGE, false, 309], "钉在卡片左侧的树：夹进新的檐口范围、落回檐面");
  assert.ok(Math.abs(t.baseY - LEDGE_Y) < 40, "树落在檐口雪面上：" + t.baseY);
  assert.deepEqual([m.region, m.pinned, m.masses.length], [LEDGE, false, 3], "雪人完整落回檐面，不碎");
  assert.ok(Math.abs(m.x - 680) < 1 && m.bottomY <= LEDGE_Y && m.bottomY > LEDGE_Y - 60, "雪人随卡片右移 80px 落在檐口雪面上：" + JSON.stringify([m.x, m.bottomY]));
  assert.deepEqual([g.region, g.pinned, g.resting, g.user], [LEDGE, false, true, true], "礼物落回檐口雪面停住，还是用户摆件");
  assert.ok(Math.abs(g.x - 780) < 1 && Math.abs(g.y - (LEDGE_Y - 3)) < 40, "礼物随卡片右移 80px：" + JSON.stringify([g.x, g.y]));
});

test("D07b 原本站在地面上的雪人钉到半空后遇上几何变更：完整落回地面上，不碎（不走落到地面就碎的那条下落通道）", () => {
  const sim = makeSim(); step(sim, 0.5);
  assert.equal(sim.spawnSnowmanNow(GROUND), true, "在地面上堆一个雪人"); step(sim, 0.5);
  const man = sim.snapshot().snowmen[0];
  assert.ok(man && man.region === GROUND, "前提：雪人站在地面上：" + JSON.stringify(man));
  const id = sim.grabSnowmanAt(man.x, man.bottomY - 10);
  assert.ok(id, "抓起雪人");
  assert.equal(sim.dragSnowman(id, 150, 300), true);
  assert.equal(sim.releaseSnowman(), true, "卡片左侧的半空：钉在松手处");
  assert.equal(sim.setGeometry(world({ x0: 300, x1: 1060 }), { width: W, height: 800 }, null), true, "输入卡片整体右移 80px");
  step(sim, 2);
  const now = manOf(sim, id);
  assert.deepEqual([now.region, now.pinned, now.masses.length, now.x], [GROUND, false, 3, 150], "完整落回地面上，不碎：" + JSON.stringify(now));
  assert.ok(Math.abs(now.bottomY - (surfaceTop(sim, GROUND, 150) - Math.sqrt(man.masses[0] / (Math.PI * 0.7)))) < 4, "雪人的脚在地面的雪面上：" + now.bottomY);
});

test("D07c 钉在半空的用户礼物落回自己的面：下落途中经过更高的别的面（时间线台阶）也不改投", () => {
  const surfaces = world();
  surfaces.push({ id: "shelf", epoch: 3, paneKey: "P", kind: "ledge", role: "timeline", layerKey: "timeline", x0: 600, x1: 900, top: 300, baseY: 300, legal: true,
    radii: FLAT, supportSpan: { left: 606, right: 894 }, occluders: [], allowed: ALLOWED });
  const sim = makeSim({ gifts: true, surfaces });
  const gift = restingGift(sim);
  assert.ok(gift, "前提：檐口上有一件落定的礼物");
  const id = sim.grabGiftAt(gift.x, gift.y);
  assert.equal(sim.dragGift(id, 700, 150), true);
  assert.equal(sim.releaseGift(), true, "时间线台阶上方 150px（离台阶面 141px）：钉在松手处");
  assert.deepEqual([giftOf(sim, id).pinned, giftOf(sim, id).region], [true, LEDGE]);
  assert.equal(sim.setGeometry(surfaces, { width: W, height: 800 }, null), true);
  step(sim, 3);
  const now = giftOf(sim, id);
  assert.deepEqual([now.region, now.pinned, now.resting, now.user], [LEDGE, false, true, true], "落回自己的面（檐口），不改投途中的时间线台阶：" + JSON.stringify(now));
  assert.ok(Math.abs(now.x - 700) < 1 && Math.abs(now.y - (surfaceTop(sim, LEDGE, 700) - 3)) < 4, "停在檐口的雪面上：" + JSON.stringify([now.x, now.y]));
});

test("D08 用户拖放过的礼物遇上檐口收窄：越界时夹回新的支撑区间照旧保留；留在原地的自动礼物越界就不恢复", () => {
  const sim = makeSim({ gifts: true });
  const first = restingGift(sim, 2);
  assert.ok(first, "前提：檐口上有两件落定的礼物");
  const [left, autoGift] = sim.snapshot().gifts.filter((g) => g.resting && g.region === LEDGE).sort((a, b) => a.x - b.x).slice(0, 2);
  assert.ok(left.x < CHIP.x && autoGift.x > CHIP.x + CHIP.width, "前提：一件在状态胶囊左侧（拖一下，成为用户摆件）、一件在右侧（留作自动礼物）：" + JSON.stringify([left.x, autoGift.x]));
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
  assert.ok(right > CHIP.x + CHIP.width + 20, "前提：收窄后的檐口仍在状态胶囊右侧留有余量：" + right);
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

test("D10 钉在半空的树画在松手的位置：两个绘制后端共用的位姿不再把它夹回自己面的矩形里（隔离实例里曾画到檐口左角）", () => {
  const { raxSnowTreePose } = load(["39-snow-display"], ["raxSnowTreePose"]);
  const sim = makeSim(); step(sim, 0.5);
  const tree = sim.snapshot().trees[0], id = sim.grabTreeAt(tree.x, tree.baseY);
  assert.equal(sim.dragTree(id, 150, 200), true);
  assert.equal(sim.releaseTree(), true);
  const now = treeOf(sim, id), ledgeRect = { x: 220, y: LEDGE_Y - 80, width: 760, height: 80 };
  assert.equal(raxSnowTreePose(now, ledgeRect).x, 150, "钉住的树：画在松手处（面的矩形之外）");
  assert.equal(raxSnowTreePose({ x: 150, baseY: LEDGE_Y, scale: now.scale }, ledgeRect).x, 220 + 28 * now.scale, "对照：站在面上的树照旧夹在面内");
});

/* ------------------------------------------------------------------ 输入层（真实模拟＋文档级指针事件） */
/* 文档级指针事件的输入层：假的 document／window／root，与 overlay-theme-snow-input 的夹具同款（事件监听按真实 DOM 的语义
 * 可以同名多个——拖拽与悬停卷雪各挂一个文档级 pointermove）；场景用上面真实的三面世界。 */
function mountInput(sim) {
  const context = pack.loadFragments(["10-snow-physics", "14-snow-input", "12-snow-audio", "43-decor-layout"]);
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
  assert.deepEqual([giftOf(sim, g1.id).x, giftOf(sim, g1.id).y, giftOf(sim, g1.id).pinned, giftOf(sim, g1.id).user], [600, 200, true, true], "拖过再松手＝放到松手处，不打开");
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
