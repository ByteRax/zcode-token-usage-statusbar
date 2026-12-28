"use strict";
/* SnowFX · 主线程每帧预算（perf/snowtale-mainthread-budget）。
 *
 * 雪景每个物理步里最热的一段是雪花触面检测：每片雪花每步都要对每个承雪面做一遍扫掠判定（两次二分查找），而一片雪花
 * 从出生到落地只有落地前那几步真的够得着雪面。现在仿真层的 crossing 先用每个面的「最高雪沿」缓存做快判，够不着的雪花
 * 不进 pile.crossing。同一批还外提了逐片循环里的常量系数（kY）、把显示轮廓采样里的二分查找换成只向前走的游标、
 * 把「场不在时恒为常量」的两个逐点取值改成直接取常量。
 *
 * 以上每一处都声明「逐位等价」——物理结果、账本、显示采样点一个比特都不变，只是少做了无用功。本文件钉：
 *   1. 快判与 pile.crossing 的命中判据等价：被判「够不着」的扫掠段逐例无命中（性质测试，真实雪堆上几十万探针）；
 *   2. 最高雪沿缓存的维护：有效时落雪把限值压到与整面重算逐位相同；搬运后作废（搬运量小到算浮尘也作废）；不走 deposit 的
 *      抬雪路径自己作废；按物理步换代，而且仿真层确实把当前步号交给了快判；没搬不动它；
 *   3. 固定种子的金值：账本、落雪计数与显示轮廓摘要取自改动之前的代码（改动之后必须一字不差）；
 *      同时数内层 pile.crossing 的调用量——快判要把雪花侧的调用量压到雪花步数的一成以下；
 *   4. 宽列的显示轮廓金值（节点间插值真的被用到）与顶点取值（没有密度场／断面场时逐点恒为 1／0）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const PHYS = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode",
  "28-cornice", "29-avalanche", "30-plow-dynamics", "31-mouse-snow", "39-snow-display", "43-decor-layout", "46-snow-material", "47-snow-paint-canvas", "48-render-report"];

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* 装载物理分片；`wrapPile` 为真时把 zuSnowCreatePile 包一层，数每个雪堆的内层 crossing 被调了多少次
 * （雪花侧 radius＝0、雪球侧 radius＞0），并记下 topCache.step 被写进去过的最大步号（看仿真层是不是真把当前物理步号
 * 交给了快判）。包装只转发，不改结果——下面有账本逐位相同的对照。 */
function loadPhysics(wrapPile) {
  const source = PHYS.map((n) => pack.fragmentSource(n)).join("\n");
  const tail = wrapPile
    ? "\nvar __inner = { flake: 0, ball: 0, maxStep: -2 }, __origCreate = zuSnowCreatePile;\n" +
      "zuSnowCreatePile = function () { var p = __origCreate.apply(this, arguments), inner = p.crossing, tc = p.topCache, held = tc.step;\n" +
      "  Object.defineProperty(tc, \"step\", { enumerable: true, configurable: true, get: function () { return held; }, set: function (v) { held = v; if (v > __inner.maxStep) __inner.maxStep = v; } });\n" +
      "  p.crossing = function (x, y, nx, ny, radius) { if (radius) __inner.ball++; else __inner.flake++; return inner.call(p, x, y, nx, ny, radius); };\n" +
      "  return p; };\nreturn { zuSnowCreateSimulation: zuSnowCreateSimulation, raxSnowBuildPileSegments: raxSnowBuildPileSegments, __inner: __inner };"
    : "\nreturn { zuSnowCreateSimulation: zuSnowCreateSimulation, raxSnowBuildPileSegments: raxSnowBuildPileSegments };";
  return new Function("ZU_TOKENS", '"use strict";\n' + source + tail)(pack.PACK_TOKENS);
}

test("触面快判：被判「够不着」的扫掠段，pile.crossing 逐例无命中（平檐口／抬升檐口／圆角胶囊，雪体开关各半）", () => {
  const ctx = pack.loadFragments(["10-snow-physics"]);
  const skips = ctx.zuSnowCrossingSkips;   /* 仿真层 crossing 用的就是这一个函数 */
  assert.equal(typeof skips, "function", "快判函数在分片顶层");
  const shapes = [
    ["平檐口·雪体关", { id: "ledge", epoch: 1, x0: 0, x1: 320, top: 0, baseY: 120, legal: true }, false],
    ["抬升檐口·雪体开", { id: "raised", epoch: 1, x0: 0, x1: 320, top: 0, baseY: 120, legal: true, raised: { left: 120, right: 200, y: 84 } }, true],
    ["圆角胶囊·雪体开", { id: "cap", epoch: 0, x0: 0, x1: 300, baseY: 100, legal: true, kind: "capsule", role: "capsule", radii: { tl: 16, tr: 16, br: 16, bl: 16 }, maxDepth: 9 }, true],
    ["平檐口·雪体开", { id: "body", epoch: 1, x0: 0, x1: 320, top: 0, baseY: 120, legal: true }, true]
  ];
  let totalRejected = 0, totalProbes = 0, totalNearEndHits = 0;
  for (const [label, surface, body] of shapes) {
    const pile = ctx.zuSnowCreatePile(surface, 24, 100, body);
    const rnd = lcg(4211 + label.length);
    const x0 = surface.x0, x1 = surface.x1;
    /* 随机落雪把面铺出高低起伏；再挖两道沟，让雪沿有陡然下降的地方 */
    for (let i = 0; i < 260; i++) pile.deposit(x0 + 6 + rnd() * (x1 - x0 - 12), 4 + rnd() * 60);
    pile.extract(x0 + 60, x0 + 84, 0.8);
    pile.extract(x0 + 200, x0 + 214, 0.6);
    for (let k = 0; k < 6; k++) { pile.relax(); pile.smoothGapRidge(); }
    const limit = pile.highestTop();
    assert.ok(Number.isFinite(limit) && limit <= surface.baseY, label + "：最高雪沿有穷且不高于面的底线");
    let rejected = 0, hits = 0, probes = 0, nearEndHits = 0;
    for (let i = 0; i < 20000; i++) {
      const x = x0 - 24 + rnd() * (x1 - x0 + 48);
      let y;
      if (i % 2) y = limit - 40 + rnd() * (surface.baseY - limit + 64);
      else {
        const top = pile.topAt(Math.min(x1, Math.max(x0, x)));
        y = (top === null ? surface.baseY : top) + (rnd() - 0.5) * 8;   /* 贴着该列雪沿 ±4px */
      }
      const nx = x + (rnd() - 0.5) * 6, ny = y + (rnd() * 4 - 0.6);   /* 含向上与近乎不动的扫掠段 */
      probes++;
      const hit = pile.crossing(x, y, nx, ny);
      if (hit && hit.t > 0.9) nearEndHits++;   /* 扫掠段末梢才碰上的命中——快判的边界就压在这里 */
      if (skips(pile, 0, x, y, nx, ny)) {
        rejected++;
        assert.equal(hit, null, label + "：快判说够不着，完整判据却命中了——x=" + x.toFixed(3) + " y=" + y.toFixed(3) + " nx=" + nx.toFixed(3) + " ny=" + ny.toFixed(3));
      } else if (hit) hits++;
    }
    assert.ok(rejected > probes * 0.25, label + "：快判至少挡掉四分之一探针（实测 " + (rejected / probes * 100).toFixed(1) + "%）");
    assert.ok(hits > 200, label + "：没被挡掉的探针里确有命中（" + hits + "），两边都真的跑到了");
    totalRejected += rejected; totalProbes += probes; totalNearEndHits += nearEndHits;
  }
  assert.ok(totalRejected / totalProbes > 0.35, "合计挡掉三分之一以上（实测 " + (totalRejected / totalProbes * 100).toFixed(1) + "%）");
  assert.ok(totalNearEndHits > 20, "有一批命中落在扫掠段末梢（t＞0.9，共 " + totalNearEndHits + " 个）——快判的除法边界真被压到了");
});

test("最高雪沿缓存按物理步换代：两步之间被别处抬高的雪（列间搬运）在下一步的快判里立刻算数", () => {
  const ctx = pack.loadFragments(["10-snow-physics"]);
  const pile = ctx.zuSnowCreatePile({ id: "ledge", epoch: 1, x0: 0, x1: 300, top: 0, baseY: 100, legal: true }, 24, 60);
  pile.deposit(60, 40);                       /* 左边一小撮雪（最高约 2.5px），右半面空 */
  const first = pile.highestTop();
  assert.ok(first < 100 && first > 90, "第一步的最高雪沿在左边那撮雪上：" + first);
  assert.equal(ctx.zuSnowCrossingSkips(pile, 1, 150, first - 10, 150, first - 9), true, "第一步：x=150 上方这片雪花够不着（右半面没雪）");
  assert.equal(pile.topCache.step, 1);
  /* 雪崩的滑移通量把左边的雪整列搬到 x=150 那一列——这一列现在比左边任何雪都高。shiftMass 不走 deposit：
   * 它自己把缓存作废（不依赖「下一步会重算」的调用时序），于是哪怕是同一个步号再问，快判也是按重算后的雪沿判的。 */
  const snap = pile.snapshot();
  const j = snap.binEdges.findIndex((e) => 150 >= e[0] && 150 < e[1]);
  for (let i = 0; i < snap.heights.length; i++) if (snap.heights[i] > 0) pile.shiftMass(i, j, snap.heights[i] * (snap.binEdges[i][1] - snap.binEdges[i][0]));
  const raised = pile.highestTop();
  assert.ok(raised < first - 3, "x=150 那一列成了全面最高的雪沿：" + raised + " ＜ " + first);
  assert.equal(pile.topCache.step, -1, "列间搬运自己作废了缓存");
  const y = raised + 1.5;                     /* 雪花已经在这一列雪沿之下 1.5px（判据 y ≤ top＋2 之内） */
  assert.notEqual(pile.crossing(150, y, 150, y + 1.5), null, "完整判据：这一步就落在这列上");
  assert.equal(ctx.zuSnowCrossingSkips(pile, 1, 150, y, 150, y + 1.5), false, "同一个步号再问：缓存已作废，先重算，没有把它挡掉");
  assert.equal(pile.topCache.step, 1);
  assert.ok(Object.is(pile.topCache.limit, raised), "限值已是重算后的最高雪沿");
  /* 步与步之间抬高同理：换了步号，第一次快判先整面重算 */
  pile.topCache.step = -1;                    /* 回到「搬运之后、还没人问过」的状态 */
  assert.equal(ctx.zuSnowCrossingSkips(pile, 2, 150, y, 150, y + 1.5), false, "第二步：快判没有把它挡掉");
  assert.equal(pile.topCache.step, 2);
  /* 另外两条不走 deposit 的抬雪路径（几何迁移、丘区落种）同样自己作废 */
  pile.topCache.step = 3;
  const before3 = pile.snapshot().heights.reduce((a, b) => a + b, 0);
  pile.importSegment(10, 40, 25);
  assert.ok(pile.snapshot().heights.reduce((a, b) => a + b, 0) > before3, "迁入的雪落下了");
  assert.equal(pile.topCache.step, -1, "importSegment 作废了缓存");
  const dune = ctx.zuSnowCreatePile({ id: "G", epoch: 1, x0: 0, x1: 300, top: 0, baseY: 100, legal: true, kind: "floor", role: "ground" }, 24, 60);
  dune.topCache.step = 4;
  assert.ok(dune.shapeDune(new Array(dune.snapshot().heights.length).fill(4), true) > 0, "丘区落种落下了雪");
  assert.equal(dune.topCache.step, -1, "shapeDune 作废了缓存");
});

test("缓存的作废不看 relax 自己的「有没有搬」闸值：搬运量小到算浮尘（≤1e-12）时高度照样变了一点，缓存照作废", () => {
  const ctx = pack.loadFragments(["10-snow-physics"]);
  const pile = ctx.zuSnowCreatePile({ id: "dust", epoch: 1, x0: 0, x1: 300, top: 0, baseY: 100, legal: true }, 24, 60);   /* 5px 列，relax 阈值 1px */
  pile.deposit(150, 300);
  let calls = 0;
  while (!pile.isSettled() && calls < 3000) { pile.relax(); calls++; }
  assert.equal(pile.isSettled(), true, "雪摊到休眠（" + calls + " 次 relax）");
  /* 休眠只说明上一次没有超过 1e-12 的搬运：相邻列的落差还在阈值上方一点点。休眠的雪堆 relax 会直接返回，
   * 所以每轮先在远处落一粒极小的雪把它叫醒（不碰雪堆那几列）。落差的多出部分每松一轮缩到约六成，尾巴上总有一轮
   * 每一对的搬运量都不超过 1e-12——relax 判「没搬」并重新休眠——可高度确实挪了（约 1e-13px，比高度的 ULP 大两个
   * 数量级）。缓存的作废必须跟这次挪动走。 */
  const heights = () => pile.snapshot().heights;
  let found = -1;
  for (let round = 0; round < 80 && found < 0; round++) {
    pile.deposit(30, 1e-9);
    assert.equal(pile.isSettled(), false, "远处的一粒雪把松弛叫醒了");
    const before = heights();
    pile.topCache.step = 7; pile.topCache.limit = pile.highestTop();
    pile.relax();
    let changed = 0;
    const after = heights();
    for (let i = 0; i < after.length; i++) if (!Object.is(before[i], after[i])) changed++;
    if (pile.isSettled() && changed > 0) {
      found = round;
      assert.equal(pile.topCache.step, -1, "relax 判「没搬」、高度却变了 " + changed + " 列：缓存照作废");
    }
  }
  assert.ok(found >= 0, "衰减的尾巴上出现过「relax 判没搬、高度却变了」的一轮");
});

test("最高雪沿缓存：初值作废；有效时落雪把限值压到与整面重算逐位相同；搬运后作废、没搬不动它", () => {
  const ctx = pack.loadFragments(["10-snow-physics"]);
  const pile = ctx.zuSnowCreatePile({ id: "ledge", epoch: 1, x0: 0, x1: 300, top: 0, baseY: 100, legal: true }, 24, 60);
  assert.equal(pile.topCache.step, -1, "新建的雪堆：缓存作废");
  assert.equal(pile.topCache.x0, 0); assert.equal(pile.topCache.x1, 300);
  assert.equal(pile.highestTop(), 100, "没有雪时最高雪沿就是面的底线");
  /* 仿真层每个物理步第一次快判时做的事：整面重算、登记步号 */
  pile.topCache.step = 3; pile.topCache.limit = pile.highestTop();
  const rnd = lcg(77);
  for (let i = 0; i < 400; i++) {
    pile.deposit(4 + rnd() * 292, 2 + rnd() * 70);
    assert.ok(Object.is(pile.topCache.limit, pile.highestTop()), "第 " + i + " 次落雪后：限值与整面重算逐位相同");
    assert.equal(pile.topCache.step, 3, "落雪不作废缓存（落过雪的列已经压进去了）");
  }
  /* 什么都不落的落雪（质量 0）不动高度，限值也不动 */
  const before = pile.topCache.limit, spawnedBefore = pile.ledger().spawned;
  assert.equal(pile.deposit(150, 0), true, "质量 0 的落雪被接受");
  assert.equal(pile.ledger().spawned, spawnedBefore, "质量 0：不入账");
  assert.ok(Object.is(pile.topCache.limit, before), "没有高度变化：限值不动");
  /* 作废态：落雪不去碰限值（这个数值没人读，下一次快判整面重算） */
  pile.topCache.step = -1;
  const stale = pile.topCache.limit;
  pile.deposit(150, 50);
  assert.ok(Object.is(pile.topCache.limit, stale), "作废态下落雪不维护限值");
  assert.equal(pile.topCache.step, -1);
  /* 搬运：另起一个空面，一道孤立的雪包有坡可搬 */
  const bump = ctx.zuSnowCreatePile({ id: "bump", epoch: 1, x0: 0, x1: 300, top: 0, baseY: 100, legal: true }, 24, 60);
  bump.deposit(150, 120);
  assert.equal(bump.isSettled(), false, "雪包唤醒了松弛");
  bump.topCache.step = 4; bump.topCache.limit = bump.highestTop();
  bump.relax();
  assert.equal(bump.topCache.step, -1, "relax 搬了雪：缓存作废");
  const settled = ctx.zuSnowCreatePile({ id: "settled", epoch: 1, x0: 0, x1: 300, top: 0, baseY: 100, legal: true }, 24, 60);
  settled.deposit(150, 120);
  settled.topCache.step = 5; settled.topCache.limit = settled.highestTop();
  settled.smoothGapRidge();
  assert.equal(settled.topCache.step, -1, "smoothGapRidge 搬了雪：缓存作废");
  /* 搬到静止之后两者都不再动雪：缓存保持有效（循环里最后一次 smoothGapRidge 也没搬——否则 relaxActive 会是 true） */
  for (let k = 0; k < 80; k++) { bump.relax(); bump.smoothGapRidge(); settled.relax(); settled.smoothGapRidge(); }
  assert.equal(bump.isSettled(), true, "雪包松弛到休眠"); assert.equal(settled.isSettled(), true, "车辙扩散后也休眠");
  bump.topCache.step = 6; bump.topCache.limit = bump.highestTop();
  bump.relax(); bump.smoothGapRidge();
  assert.equal(bump.topCache.step, 6, "静止的雪堆：没有搬运，缓存不作废");
  assert.ok(Object.is(bump.topCache.limit, bump.highestTop()));
});

/* 固定种子场景：地面＋输入框（带抬升檐口、上方压着一枚胶囊）三层布局，雪体开、密度 600、风 −0.6，10 秒。
 * 金值取自改动之前的代码（f4cf1794）。 */
const GOLDEN_SURFACES = (() => {
  const W = 1200, H = 800, TOP = 640;
  const ROUND = { tl: 32, tr: 32, br: 32, bl: 32 }, PILL = { tl: 16, tr: 16, br: 16, bl: 16 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
  return [
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: 0, baseY: H, legal: true, radii: FLAT, supportSpan: { left: 6, right: W - 6 },
      occluders: [{ role: "composer", x: 300, y: TOP, width: 600, height: H - TOP - 28 }] },
    { id: "card", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 300, x1: 900, top: TOP, baseY: TOP + 64, legal: true, radii: ROUND, supportSpan: { left: 314, right: 886 },
      raised: { left: 520, right: 680, y: TOP - 12 }, occluders: [{ role: "capsule.git", x: 500, y: TOP - 56, width: 200, height: 32, radii: PILL }] },
    { id: "p.capsule.git", epoch: 3, paneKey: "P", kind: "capsule", role: "capsule", subtype: "git", layerKey: "capsule", x0: 500, x1: 700, top: TOP - 56, baseY: TOP - 24, legal: true, radii: PILL,
      supportSpan: { left: 516, right: 684 }, maxDepth: 8.96 }];
})();
const GOLDEN_VIEWPORT = { x: 0, y: 0, width: 1200, height: 772 };
/* SnowFX 5.2 R3 重新钉（2026-12-27）：卡片底下容量低频起伏（ZU_SNOW_UNDER_SWAY）让地面上被遮挡的列容量少 0–3px——落雪更早
 * 进 capLoss（capLoss 38525.86→38835.03）、两片原本落在满列边缘的雪花改落别处（landed 502→504、雪花步数 343007→343005），
 * 账本随之整体平移；丘峰高逐位不变（起伏不碰丘区列）。旧金值取自 f4cf1794。
 * SnowFX 5.2 R3 檐面雪丘上限再钉（2026-12-27，用户拍板「76.8 这个上限可以改」）：檐面倍率 1.6→1.0（ZU_SNOW_LEDGE_MOUND_GROW），
 * 卡片顶落满后停在厚度 36 不再长丘（檐面峰高 48.26→35.82），落满的列更早进 capLoss（38835.03→39355.01）、一片落在满列上的雪花
 * 改落别处（landed 504→503、雪花步数 343005→343008），账本随之平移；地面峰高与 5 秒轮廓（那时檐面还没落满）逐位不变。
 * SnowFX 5.2 R4 自适应多尺度起伏再钉（2026-12-28，P2-01）：卡片底下的容量起伏从「减在间隙上的 0–3px 固定正弦」改成「基准
 * min(间隙−2.5, 厚度) 往下、幅度随基准自适应（13.5px 厚 → 1.85px）的归一化值噪声」——被遮挡的列容量均值略升，落雪更晚报满
 * （capLoss 39355.01→39095.62、pile 48561.09→48648.29），一片落在满列上的雪花改落别处（雪花步数 343008→343006），账本随之平移；
 * 落雪计数、各面峰高逐位不变（起伏只碰卡片底下的列，不碰丘区）。旧金值取自 23a34822（R3）。
 * SnowFX 5.2 R4 长条收脚再钉（2026-12-28）：规划把两侧车道压到薄雪层之后，卡片底下长条的两端各约 1.5×(基准−车道) px 朝车道收成坡脚
 * （贴车道那列≈车道容量 3.7）——这两段原本满到 13.5 上下的列现在只剩几 px，落雪更早进 capLoss（capLoss 39095.62→40140.47、
 * pile 48648.29→47994.05、input 156070.26→155980.64），十一片原本落在长条端部满列上的雪花改落别处（landed 503→492、
 * 雪花步数 343006→343005），檐口（cornice 182.52→121.55）与檐面峰高末位（35.815728189678→35.815728189009）随之平移；
 * 地面峰高 83.34874896513082 与胶囊 8.96 逐位不变。卸雪内坡面（receiveDump）不在本夹具的路径上（10 秒内没有铲车）。
 * SnowFX 5.2 R4.1 檐面容量起伏＋铲后回盖整平再钉（2026-12-28）：檐面自由列容量＝厚度−起伏（zuSnowLedgeAmp：36px 厚 6.48px）——卡片顶
 * 落满后峰高 35.8157→33.8498（峰顶列的起伏 2.15px）；回盖整平（levelFreshCut）在檐口断裂、滚雪球削过的列上把落雪摊平。雪面走向
 * 变了之后落雪与离场随之平移：landed 492→489、雪花步数 343005→343007、capLoss 40140.47→39292.78、pile 47994.05→47293.37、
 * escaped 29449.39→29515.39、retireLoss 144.77→184.28、cornice 121.55→120.93、input 155980.64→154391.90，账本仍闭合（误差 5.5e-11）；
 * 地面峰高 83.34874896513082 与胶囊 8.96 逐位不变（起伏与整平都不碰这两面的容量）。旧金值取自 c1a77ec0（R4）。
 * SnowFX 5.2 R4.1 断面强度 NaN 修复＋回盖整平终版再钉（2026-12-28）：上一组金值钉在「檐面起伏已上、整平还是中间版」的时候。之后两处改动
 * 让雪面走向再变——① 圆角里容量为 0 的列上断面强度曾是 (0−0)/0＝NaN，bodyStep 里 NaN 永远比不过 0.02、每拍都扫且不衰减；现在比值有守卫、
 * bodyStep 把 NaN 归零，这些列的断面强度正常衰减清空；② 回盖整平改成按高度差朝「本列基准＋平均回盖厚度」拉一半（不再按密度扰动等厚雪）、
 * 回盖窗口按 1.6 倍算、只整平残底之上的回盖层（不填风蚀沟）。只关掉整平调用（保留①）的中间实测：input 155718.04——可见①与②各自都移动了
 * 落点。终版：landed 489→498、雪花步数 343007→342998、capLoss 39292.78→39808.46、pile 47293.37→47341.67、escaped 29515.39→29469.59、
 * retireLoss 184.28→132.36、cornice 120.93→119.98、input 154391.90→154659.15，账本仍闭合（误差 6.8e-11）；地面峰高 83.34874896513082、
 * 檐面峰高 33.84976332077556 与胶囊 8.96 逐位不变（改动不碰容量表）。5 秒轮廓 e9949edb→6fff6128、10 秒轮廓 dbd0fe68→ce33757b。
 */
const GOLDEN_LEDGER = { input: 154659.14537217395, active: 37787.08107145713, pile: 47341.669104248394, balls: 0, snowmen: 0, cornice: 119.98442090340399,
  escaped: 29469.592311610657, capLoss: 39808.45633031781, retireLoss: 132.3621336364859, cleared: 0, error: 6.815525921410881e-11 };
const GOLDEN_LANDED = 498;
const GOLDEN_MAX_HEIGHTS = [83.34874896513082, 33.84976332077556, 8.96];
const GOLDEN_CONTOUR = { "5": "6fff612823bf8abd", "10": "ce33757b3f5afd6b" };

function runGolden(api) {
  const W = 1200, H = 800;
  const sim = api.zuSnowCreateSimulation({ width: W, height: H, maxDepth: 36, rng: lcg(960096), snowBody: true, surfaces: GOLDEN_SURFACES, snowViewport: GOLDEN_VIEWPORT });
  assert.equal(sim.configure({ density: 600, flakeSize: 1.3, wind: -0.6, busy: false }), true, "configure 被接受");
  sim.setGeometry(GOLDEN_SURFACES, { width: W, height: H }, GOLDEN_VIEWPORT);
  let flakeSteps = 0;
  const contours = {};
  for (let f = 0; f < 600; f++) {
    sim.advance(1 / 60);
    flakeSteps += sim.snapshot().flakes.length;
    if (f === 299 || f === 599) contours[String((f + 1) / 60)] = contourDigest(api, sim.drawSnapshot(0).piles);
  }
  const snap = sim.snapshot();
  return { ledger: sim.ledger(), landed: snap.landedFlakes, maxHeights: snap.piles.map((p) => Math.max(...p.heights)), contours, flakeSteps, inner: api.__inner || null,
    steps: Math.round(snap.clock * 60) };
}

/* 显示轮廓摘要：每个面的每段采样点（x／h／slope／base／fb）逐个混进 128 位摘要——游标查找与二分查找只要有一个采样点差一个比特就会变。 */
const digestBuf = new Float64Array(1), digestU32 = new Uint32Array(digestBuf.buffer);
function contourDigest(api, piles) {
  const h = [2166136261, 362437];
  const mix = (v) => { digestBuf[0] = v; h[0] = Math.imul(h[0] ^ digestU32[0], 16777619) >>> 0; h[1] = Math.imul(h[1] ^ digestU32[1], 16777619) >>> 0; };
  for (const p of piles) {
    const segs = api.raxSnowBuildPileSegments(p, 24, 2, 1200);
    mix(segs.length);
    for (const s of segs) {
      mix(s.baseY); mix(s.points.length);
      for (const pt of s.points) { mix(pt.x); mix(pt.h); mix(pt.slope); mix(pt.base); mix(pt.fb === undefined ? -7 : pt.fb); }
    }
  }
  return h[0].toString(16).padStart(8, "0") + h[1].toString(16).padStart(8, "0");
}

test("固定种子金值：账本、落雪计数、各面峰高与显示轮廓摘要与改动之前一字不差", () => {
  const r = runGolden(loadPhysics(false));
  assert.deepEqual(r.ledger, GOLDEN_LEDGER, "账本（含误差项）逐位相同");
  assert.equal(r.landed, GOLDEN_LANDED, "落雪计数相同");
  assert.deepEqual(r.maxHeights, GOLDEN_MAX_HEIGHTS, "各面峰高逐位相同");
  assert.deepEqual(r.contours, GOLDEN_CONTOUR, "第 5 秒与第 10 秒的显示轮廓摘要相同（采样点的 x／h／slope／base／fb）");
  assert.equal(r.flakeSteps, 342998, "雪花步数相同（雪花出生、落地、逃逸的时刻一个不差）");
});

test("显示轮廓（宽列）：基线隆起、台阶、堤体、多段与抬升檐口下，采样点的 x／h／slope／base／fb 与二分查找时一字不差", () => {
  /* 8px 的列让每个节点之间出 3 个采样点（步长 ≤3.5px）——节点间的线性插值真的被用到，游标停错区间就会变。
   * 金值取自改动之前的代码（f4cf1794，nodeAt 是二分查找）。 */
  const ctx = pack.loadFragments(["39-snow-display"]);
  const n = 40, binEdges = Array.from({ length: n }, (_, i) => [i * 8, (i + 1) * 8]);
  const rnd = lcg(8181);
  const heights = Array.from({ length: n }, () => 1 + rnd() * 13);
  for (const i of [12, 13, 27]) heights[i] = 0;                 /* 两处空列 → 多段 */
  const baseFlat = new Array(n).fill(120);
  const baseHump = Array.from({ length: n }, (_, i) => 120 - 18 * Math.sin(Math.PI * i / (n - 1)) - (i >= 32 ? 30 : 0));   /* 隆起＋右侧台阶 */
  const bankFill = Array.from({ length: n }, (_, i) => 120 + 5 * Math.sin(i / 2.5));
  const base = { x0: 0, x1: 320, top: 0, baseY: 120, raised: null, binWidth: 8, binEdges, bankFill: null, heights, maxDepth: 24 };
  const cases = [
    ["平基线·无堤体", Object.assign({}, base, { baseProfile: baseFlat }), "452835711d9aec9d", 3, 117],
    ["隆起基线＋台阶·带堤体", Object.assign({}, base, { baseProfile: baseHump, bankFill }), "f1406f577c260e90", 1, 122],
    ["抬升檐口（两段承载线）", Object.assign({}, base, { baseProfile: baseHump, bankFill, raised: { left: 128, right: 224, y: 90 } }), "3ec5ff660245ede8", 3, 126]
  ];
  const noApi = { raxSnowBuildPileSegments: ctx.raxSnowBuildPileSegments };
  for (const [label, pile, digest, segs, points] of cases) {
    const built = ctx.raxSnowBuildPileSegments(pile, 24, 2, 1200);
    assert.equal(built.length, segs, label + "：段数");
    assert.equal(built.reduce((a, s) => a + s.points.length, 0), points, label + "：采样点数");
    assert.equal(contourDigest(noApi, [pile]), digest, label + "：采样点摘要");
    /* 堤体在时每个采样点都带 fb（填充底），没有堤体时一个都不带 */
    for (const s of built) for (const pt of s.points) assert.equal(pt.fb !== undefined, pile.bankFill !== null, label + "：fb 的有无与堤体一致");
  }
});

test("触面快判的预算：雪花侧内层 pile.crossing 的调用量不到雪花步数的一成；数调用的包装不改账本", () => {
  const plain = runGolden(loadPhysics(false));
  const wrapped = runGolden(loadPhysics(true));
  assert.equal(wrapped.inner.ball, 0, "场景里没有雪球：雪球侧零调用");
  assert.ok(wrapped.inner.flake > 0, "雪花侧确有内层调用（落地前那几步）");
  assert.ok(wrapped.inner.flake < wrapped.flakeSteps * 0.1,
    "雪花侧内层调用 " + wrapped.inner.flake + " 次／雪花步数 " + wrapped.flakeSteps + "（改动前每个雪花步对每个面各调一次，同一场景是 1032531 次）");
  assert.ok(wrapped.steps >= 599, "600 次 advance 推进了 " + wrapped.steps + " 个物理步");
  assert.equal(wrapped.inner.maxStep, wrapped.steps, "仿真层把当前物理步号交给了快判：topCache.step 被写进去过的最大值＝总步数（接线不是常量步号）");
  assert.deepEqual(wrapped.ledger, plain.ledger, "包装只转发：账本与不包装时逐位相同");
  assert.deepEqual(wrapped.contours, plain.contours, "显示轮廓同样不受包装影响");
});

/* ---- 记录型 Pixi（同 theme-snowfx-52r2-material：attrs 含 format/stride/offset） ---- */
function recordingPixi() {
  class Node { constructor() { this.children = []; this.parent = null; this.visible = true; this.destroyed = false;
    this.position = { x: 0, y: 0, set() { } }; this.scale = { x: 1, y: 1, set() { } }; }
    addChild(c) { c.parent = this; this.children.push(c); return c; }
    destroy() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; this.destroyed = true; } }
  class Buffer { constructor(data) { this.data = data; } update() { } }
  class Geometry { constructor(opts) { this.buffers = {}; this.attrs = opts.attributes;
    for (const [k, v] of Object.entries(opts.attributes)) this.buffers[k] = new Buffer(v.buffer);
    this.index = new Buffer(opts.indexBuffer); this.indexCount = 0; }
    getBuffer(name) { return this.buffers[name]; } getIndex() { return this.index; } }
  class Shader { constructor(opts) { const groups = {};
    for (const [gk, gv] of Object.entries(opts.resources || {})) { const u = {}; for (const [uk, uv] of Object.entries(gv)) u[uk] = uv.value; groups[gk] = { uniforms: u }; }
    this.resources = groups; }
    static from(opts) { return new Shader(opts); } destroy() { } }
  class Mesh extends Node { constructor(opts) { super(); this.geometry = opts.geometry; this.shader = opts.shader; } }
  class Graphics extends Node { clear() { return this; } moveTo() { return this; } lineTo() { return this; } closePath() { return this; }
    fill() { return this; } stroke() { return this; } circle() { return this; } ellipse() { return this; } rect() { return this; } roundRect() { return this; } }
  return { Pixi: { Container: Node, Graphics, Geometry, Shader, Mesh } };
}

test("顶点取值：没有密度场／断面场时逐点恒为 1／0；有场时密度与断面分量和取值函数一致", () => {
  const source = ["39-snow-display", "41-scene-pile-mesh", "46-snow-material"].map((n) => pack.fragmentSource(n)).join("\n");
  const api = new Function(source + "\nreturn { raxCreateSnowPileMesh: raxCreateSnowPileMesh };")();
  const { Pixi } = recordingPixi();
  const parent = new Pixi.Container();
  const mesh = api.raxCreateSnowPileMesh(Pixi, parent, "dark", null);
  const n = 40, rnd = lcg(31);
  const edges = Array.from({ length: n }, (_, i) => [i * 3, (i + 1) * 3]);
  const heights = new Float64Array(n).fill(8);
  for (let i = 6; i < 30; i++) heights[i] = 6 + rnd() * 12;
  const plain = { x0: 0, x1: 120, top: 0, baseY: 100, binWidth: 3, binEdges: edges, heights, raised: null, maxDepth: 24 };
  const density = new Float64Array(n), compaction = new Float64Array(n), freshCut = new Float64Array(n);
  for (let i = 0; i < n; i++) { density[i] = 1 + (i % 5) * 0.2; compaction[i] = (i % 7) / 10; freshCut[i] = (i % 3) / 4; }
  const withFields = Object.assign({}, plain, { density, compaction, freshCut });
  mesh.update([plain, withFields], "dark", 2, 24, null);
  const nodes = parent.children.filter((c) => c.geometry && c.geometry.getBuffer("aSnowData"));
  assert.equal(nodes.length, 2, "两个面各一个网格节点");
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  for (let ni = 0; ni < 2; ni++) {
    const g = nodes[ni].geometry;
    const pos = g.getBuffer("aPosition").data, data = g.getBuffer("aSnowData").data, extra = g.getBuffer("aSnowExtra").data;
    const liveVerts = g.indexCount / 3;   /* 每个采样点两个顶点、一个四边形两个三角 */
    assert.ok(liveVerts > 0, "节点 " + ni + " 有活顶点");
    for (let v = 0; v < liveVerts; v++) {
      const px = pos[v * 2];
      let bi = Math.floor(px / 3);
      bi = bi < 0 ? 0 : (bi > n - 1 ? n - 1 : bi);
      let expectDensity, expectCut;
      if (ni === 0) { expectDensity = 1; expectCut = 0; }
      else { expectDensity = Math.min(2, density[bi] * (1 + clamp01(compaction[bi]))); expectCut = Math.round(clamp01(freshCut[bi]) * 128); }
      assert.ok(Object.is(extra[v * 2 + 1], Math.fround(expectDensity)), "顶点 " + v + "（x=" + px + "，列 " + bi + "）的密度×压实分量");
      assert.equal(data[v * 4 + 3] - Math.floor(data[v * 4 + 3] / 256) * 256, expectCut, "顶点 " + v + " 的 aSnowData.w 低 8 位（新鲜断面）");
    }
  }
  mesh.destroy();
});
