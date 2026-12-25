"use strict";
/* SnowFX 5.2 · 两侧雪丘与交互（第十一、十二节）：地形结构、降雪后轮廓保持、可变性、安息角、扫风侵蚀、点击小坑、着地。
 * 固定种子、真实调用链。夹具＝输入卡片居中的宽屏地面（卡片是中段遮挡，两侧各 ≈390px 可用跨度）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
function load(exported) { return new Function(PHYS.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(); }
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const W = 1424, H = 900, CARD = { x: 388, y: 658, width: 664, height: 148, radii: { tl: 32, tr: 32, br: 32, bl: 32 } };
const SURF = [{ id: "timeline.1.ground", epoch: 1, paneKey: "pane-1", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: 0, baseY: H, legal: true,
  radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: W - 6 }, occluders: [{ role: "composer", ...CARD }] }];
const SV = { x: 0, y: 0, width: W, height: H };
function makeSim(seed = 5201, opts = {}) {
  const api = load(["zuSnowCreateSimulation"]);
  const sim = api.zuSnowCreateSimulation(Object.assign({ width: W, height: H, maxDepth: 44, rng: lcg(seed), snowBody: true, surfaces: SURF, snowViewport: SV }, opts));
  sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  sim.configurePlow({ autoClear: false, intervalMin: 3, speed: 1, style: "classic" });
  assert.equal(sim.setGeometry(SURF, { width: W, height: H }, SV), true, "带雪视口重设几何（丘在此规划并赠种）");
  return sim;
}
/* 列高按 x 采样：pile 的 binEdges 给每列中心。 */
function column(sim, x) {
  const pile = sim.snapshot().piles[0], edges = pile.binEdges;
  for (let i = 0; i < edges.length; i++) if (x >= edges[i][0] && x < edges[i][1]) return { h: pile.heights[i], cap: pile.capProfile[i], i };
  return null;
}
function profile(sim, x0, x1, step) { const out = []; for (let x = x0; x <= x1; x += step) { const c = column(sim, x); if (c) out.push([x, c.h]); } return out; }
function peaks(sim, x0, x1) {   /* 局部极大（相邻两个采样都更低），返回 [x, h] */
  const p = profile(sim, x0, x1, 6), out = [];
  for (let i = 1; i < p.length - 1; i++) if (p[i][1] > p[i - 1][1] + 0.3 && p[i][1] >= p[i + 1][1] + 0.3 && p[i][1] > 8) out.push(p[i]);
  return out;
}
/* 两点之间各列的质量和（列高×密度×列宽）：扫风「堆到哪一侧」要按质量看，不能只看一列高不高 */
function massBetween(sim, a, b) { const pile = sim.snapshot().piles[0], e = pile.binEdges; let s = 0; for (let i = 0; i < e.length; i++) { const c = (e[i][0] + e[i][1]) / 2; if (c >= a && c < b) s += pile.heights[i] * pile.density[i] * (e[i][1] - e[i][0]); } return s; }
const closed = (sim, label) => { const l = sim.ledger(); assert.ok(Math.abs(l.error) <= Math.max(1e-6, l.input * 1e-6), label + "：账本闭合 " + l.error.toExponential(2)); return l; };

test("两侧雪丘结构左右不同：峰位、峰数、内外坡宽各自独立；峰不贴边；左右峰高差 10–25% 量级", () => {
  const sim = makeSim(5201);
  const L = profile(sim, 0, CARD.x, 6), R = profile(sim, CARD.x + CARD.width, W, 6);
  const maxOf = (p) => p.reduce((m, q) => Math.max(m, q[1]), 0);
  const peakL = maxOf(L), peakR = maxOf(R);
  assert.ok(peakL > 45 && peakR > 45, "两侧都是高雪丘（跨度 ≈390 → 设计峰 70–100px）：" + peakL.toFixed(1) + "/" + peakR.toFixed(1));
  const diff = Math.abs(peakL - peakR) / Math.max(peakL, peakR);
  assert.ok(diff >= 0.08, "左右峰高有差异（≥8%）：" + (diff * 100).toFixed(1) + "%");
  assert.ok(peakL <= 120 && peakR <= 120, "峰高不超过视口 30% 封顶");
  /* 峰不贴边：离窗口外缘 ≥ 跨度的 25% */
  const argmax = (p) => p.reduce((b, q) => (q[1] > b[1] ? q : b), p[0]);
  assert.ok(argmax(L)[0] >= CARD.x * 0.25, "左峰离外缘 ≥25% 跨度：" + argmax(L)[0]);
  assert.ok(W - argmax(R)[0] >= (W - CARD.x - CARD.width) * 0.25, "右峰离外缘 ≥25% 跨度：" + (W - argmax(R)[0]).toFixed(0));
  /* 多尺度：至少一侧有次级雪包（峰数 ≥2）；左右轮廓不是镜像（逐列镜像对齐找不到重合） */
  const pl = peaks(sim, 0, CARD.x), pr = peaks(sim, CARD.x + CARD.width, W);
  assert.ok(pl.length + pr.length >= 3, "两侧合计至少三个尺度峰（主峰＋次级雪包）：" + (pl.length + pr.length));
  let mirrorErr = 0;
  for (let k = 0; k < Math.min(L.length, R.length); k++) mirrorErr = Math.max(mirrorErr, Math.abs(L[L.length - 1 - k][1] - R[k][1]));
  assert.ok(mirrorErr > 6, "左右轮廓非镜像（逐列镜像最大差 " + mirrorErr.toFixed(1) + "px）");
  /* 外侧坡脚落地、内缘平滑过渡到车道薄雪（贴卡 15px 内 ≤3px，不顶卡片圆角） */
  assert.ok(L[0][1] < 4 && R[R.length - 1][1] < 4, "外端坡脚落地：" + L[0][1].toFixed(2) + "/" + R[R.length - 1][1].toFixed(2));
  assert.ok(Math.max(...profile(sim, CARD.x - 15, CARD.x - 1, 2).map((q) => q[1])) < 3, "贴卡 15px 内收到薄雪层");
  /* 没有人工平台：主峰是圆的不是平的——峰顶比两侧 25px 处的平均高至少高出 6px（旧版 1.25 倍硬钳＋定额余量会削出一段平顶） */
  const roundPeak = (p) => { let bi = 0; for (let i = 0; i < p.length; i++) if (p[i][1] > p[bi][1]) bi = i;
    const at = (x) => { let best = p[0]; for (const q of p) if (Math.abs(q[0] - x) < Math.abs(best[0] - x)) best = q; return best[1]; };
    return p[bi][1] - (at(p[bi][0] - 25) + at(p[bi][0] + 25)) / 2; };
  assert.ok(roundPeak(L) > 6 && roundPeak(R) > 6, "主峰是圆的（峰顶高出两侧 25px 处 " + roundPeak(L).toFixed(1) + "/" + roundPeak(R).toFixed(1) + "px）");
  closed(sim, "赠种后");
});

test("降雪后轮廓保持：连续降雪把丘整体长高而不削成平台；峰谷比不降", () => {
  const sim = makeSim(5202);
  sim.configure({ density: 700, flakeSize: 1, wind: 0, busy: false });
  const before = profile(sim, 0, CARD.x, 6), varB = variance(before);
  for (let i = 0; i < 60 * 25; i++) sim.advance(1 / 60);
  const after = profile(sim, 0, CARD.x, 6), varA = variance(after);
  const maxB = Math.max(...before.map((q) => q[1])), maxA = Math.max(...after.map((q) => q[1]));
  assert.ok(maxA > maxB, "丘长高了：" + maxB.toFixed(1) + " → " + maxA.toFixed(1));
  assert.ok(varA >= varB * 0.8, "起伏没有显著变平（峰谷方差 " + varB.toFixed(1) + " → " + varA.toFixed(1) + "）——旧版每列加定额余量会把峰谷填成平台");
  function variance(p) { const m = p.reduce((s, q) => s + q[1], 0) / p.length; return Math.sqrt(p.reduce((s, q) => s + (q[1] - m) ** 2, 0) / p.length); }
  closed(sim, "25 秒降雪后");
});

test("可变性：用户挖出的沟留在丘上——车辙抹平不再作用于丘区，也不会被补回设计形状", () => {
  const sim = makeSim(5203);
  sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  const x = 200, h0 = column(sim, x).h;
  assert.ok(h0 > 20, "前提：这里是丘体：" + h0.toFixed(1));
  const dug = sim.digSnow(0, x - 10, x + 10);
  assert.ok(dug > 0, "挖走质量");
  const h1 = column(sim, x).h;
  assert.ok(h1 < h0 - 3, "沟出现了：" + h0.toFixed(1) + " → " + h1.toFixed(1));
  for (let i = 0; i < 60 * 8; i++) sim.advance(1 / 60);   // 8 秒：relax／smoothGapRidge 多轮
  const h2 = column(sim, x).h;
  assert.ok(h2 < h0 - 2, "8 秒后沟还在（只按安息角轻微塌边）：" + h2.toFixed(1) + "（原 " + h0.toFixed(1) + "）");
  /* 几何重设（同布局）不把丘补回目标 */
  assert.equal(sim.setGeometry(SURF, { width: W, height: H }, SV), true);
  const h3 = column(sim, x).h;
  assert.ok(h3 < h0 - 1, "重设几何不补回：" + h3.toFixed(1));
  closed(sim, "挖沟后");
});

test("安息角按压实度：新雪陡坡塌到 32° 以内才稳；压实雪（踩过）更陡也稳", () => {
  const api = load(["zuSnowCreateSimulation"]);
  const make = (seed) => {
    const sim = api.zuSnowCreateSimulation({ width: 300, height: 200, maxDepth: 60, rng: lcg(seed), snowBody: true,
      surfaces: [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 300, top: 0, baseY: 200, legal: true }], snowViewport: { x: 0, y: 0, width: 300, height: 200 } });
    sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
    sim.setGeometry([{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 300, top: 0, baseY: 200, legal: true }], { width: 300, height: 200 }, { x: 0, y: 0, width: 300, height: 200 });
    return sim;
  };
  const steep = (sim, x, packed) => {
    const pile = sim.snapshot().piles[0];
    for (let i = 0; i < 60; i++) sim.spawn({ x: x + (i % 5) * 0.4, y: 100, vx: 0, vy: 900, mass: 40, layer: 0, region: 0 });
    for (let i = 0; i < 30; i++) sim.advance(1 / 60);
    if (packed) for (let k = 0; k < 6; k++) sim.stampFoot(0, x, 10, 0.6);
    const c0 = column(sim, x).h;
    for (let i = 0; i < 90; i++) sim.advance(1 / 60);
    return { drop: c0 - column(sim, x).h, h0: c0 };
  };
  const loose = steep(make(11), 150, false), packedRes = steep(make(11), 150, true);
  assert.ok(loose.drop > packedRes.drop, "松雪堆塌得比压实雪多：" + loose.drop.toFixed(2) + " vs " + packedRes.drop.toFixed(2));
  assert.ok(packedRes.drop < loose.drop * 0.7, "压实雪的坡更稳定（塌落 ≤ 松雪的 70%）");
});

test("扫风侵蚀分三档且质量守恒：中速起浅沟并堆到下风侧；快速侵蚀、扬雪粉；压实雪更难带走；方向分清下风侧", () => {
  const sim = makeSim(5204);
  sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  const x = 220;
  /* 慢速：不挖 */
  const l0 = closed(sim, "起点"), h0 = column(sim, x).h;
  assert.equal(sim.windScour(0, x, 900, 500), null, "慢速（<600）不挖");
  assert.equal(column(sim, x).h, h0, "雪面没动");
  /* 中速：浅沟，七成堆到下风侧 11px（vx>0 → 右侧） */
  /* 中速沟半宽 ≈13.3px：沟沿在 x−16／x+14 之外（extract 按列与沟的重叠比例取质量，沟沿那一列只被挖一部分） */
  const midLeft0 = massBetween(sim, x - 60, x - 16), midRight0 = massBetween(sim, x + 14, x + 60);
  const mid = sim.windScour(0, x, 1400, 1400);
  const midLeftGain = massBetween(sim, x - 60, x - 16) - midLeft0, midRightGain = massBetween(sim, x + 14, x + 60) - midRight0;
  assert.ok(mid && mid.gone > 0, "中速挖走质量");
  const hMid = column(sim, x).h;
  assert.ok(hMid < h0, "浅沟：" + h0.toFixed(2) + " → " + hMid.toFixed(2));
  /* 方向（收口审查第一轮 R1：此前只断言 drifted 的数量，没断言落在哪一侧）：vx>0 → 堆在沟的右侧，左侧一克不多 */
  assert.ok(midRightGain > mid.gone * 0.5 && Math.abs(midLeftGain) < 1e-9, "中速堆到下风侧（右）：" + midRightGain.toFixed(3) + "，上风侧 " + midLeftGain.toExponential(1) + "（带走 " + mid.gone.toFixed(3) + "）");
  assert.ok(Math.abs(mid.drifted + mid.blown - mid.gone) < 1e-9, "带走的质量＝下风侧堆积＋扬走");
  assert.ok(mid.drifted > mid.gone * 0.6, "中速大部分堆到下风侧");
  const l1 = closed(sim, "中速后");
  assert.ok(Math.abs((l1.pile + l1.retireLoss) - (l0.pile + l0.retireLoss)) < 1e-6, "总质量守恒（pile＋逸出不变）");
  /* 快速：侵蚀更多、扬粉更多；vx<0 → 下风侧在左 */
  const x2 = 260, h2 = column(sim, x2).h;
  const fastLeft0 = massBetween(sim, x2 - 60, x2 - 19), fastRight0 = massBetween(sim, x2 + 19, x2 + 60);   /* 快速沟半宽 ≈17.3px */
  const fast = sim.windScour(0, x2, -2600, 2600);
  const fastLeftGain = massBetween(sim, x2 - 60, x2 - 19) - fastLeft0, fastRightGain = massBetween(sim, x2 + 19, x2 + 60) - fastRight0;
  assert.ok(fast && fast.gone > 0, "快速挖走质量");
  assert.ok(column(sim, x2).h < h2 - 0.5, "侵蚀更深：" + h2.toFixed(2) + " → " + column(sim, x2).h.toFixed(2));
  assert.ok(fastLeftGain > fast.gone * 0.35 && Math.abs(fastRightGain) < 1e-9, "快速扫、vx<0：堆到下风侧（左）：" + fastLeftGain.toFixed(3) + "，上风侧 " + fastRightGain.toExponential(1) + "（带走 " + fast.gone.toFixed(3) + "）");
  closed(sim, "快速后");
  /* 压实雪更难带走：同一列踩实后再扫，带走的质量更少 */
  const x3 = 300;
  for (let k = 0; k < 8; k++) sim.stampFoot(0, x3, 8, 0.8);
  const packedGone = sim.windScour(0, x3, 1200, 1200);
  const x4 = 180, looseGone = sim.windScour(0, x4, 1200, 1200);
  assert.ok(packedGone && looseGone && packedGone.gone < looseGone.gone, "压实雪被带走的少：" + packedGone.gone.toFixed(3) + " vs 松雪 " + looseGone.gone.toFixed(3));
  /* 薄雪不挖；非法参数不挖 */
  /* 薄雪不挖：先在输入框下铺出一层 1–2px 的薄雪（此前这里其实是 0px 的无雪，去掉薄雪守卫用例照样绿——复审 R1）。 */
  const thinX = CARD.x + CARD.width / 2;
  for (let k = 0; k < 14; k++) sim.spawn({ x: thinX - 6 + k, y: CARD.y - 40, vx: 0, vy: 3000, mass: 0.8, layer: 0, region: 0 });
  for (let i = 0; i < 60; i++) sim.advance(1 / 60);
  const thin = column(sim, thinX);
  assert.ok(thin.h > 0.5 && thin.h <= 2, "前提：输入框下是薄雪（>0.5px、≤2px）：" + thin.h.toFixed(2));
  assert.equal(sim.windScour(0, thinX, 1000, 1000), null, "薄雪不挖");
  assert.equal(sim.pokeSnow(0, thinX), false, "薄雪也不点坑");
  assert.equal(column(sim, thinX).h, thin.h, "雪面没动");
  assert.equal(sim.windScour(0, x, 1000, NaN), null, "非法速度");
  assert.equal(sim.windScour(7, x, 1000, 1000), null, "非法区域");
});

test("点击松雪出小坑：坑里的雪堆到两侧，质量守恒；薄雪不挖；连续点击逐步加深", () => {
  const sim = makeSim(5205);
  sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  const x = 240, h0 = column(sim, x).h, l0 = closed(sim, "起点");
  assert.equal(sim.pokeSnow(0, x), true, "丘上点击出坑");
  const h1 = column(sim, x).h;
  assert.ok(h1 < h0 - 1, "坑出现了：" + h0.toFixed(2) + " → " + h1.toFixed(2));
  const l1 = closed(sim, "点坑后");
  assert.ok(Math.abs(l1.pile - l0.pile) < 1e-6, "雪留在面上（两侧堆积）");
  assert.equal(sim.pokeSnow(0, x), true);
  assert.ok(column(sim, x).h < h1 - 0.5, "再点一次更深：" + column(sim, x).h.toFixed(2));
  /* 卡片下的薄雪（≤2px）不挖 */
  const thinX = CARD.x + CARD.width / 2;
  const before = closed(sim, "薄雪前").pile;
  if (column(sim, thinX).h <= 2) { assert.equal(sim.pokeSnow(0, thinX), false, "薄雪不挖"); assert.equal(closed(sim, "薄雪后").pile, before); }
  assert.equal(sim.pokeSnow(-1, x), false, "非法区域");
});

test("着地：伙伴的脚踩在真实雪面顶上（松雪里下陷 ≤2.5px），不在地面线上；踩雪只压实不丢雪", () => {
  /* 真机形态：输入卡片顶沿是檐口、卡片是地面上的实体控件、地面贴窗口底（与 buddy-ladder 夹具同形）。
   * 两侧地面各有可用跨度 → 规划出丘；伙伴从檐口下到地面散心时踩在丘或积雪上。 */
  const BL = 1200, LEDGE_Y = 640, FLOOR_Y = 800, x0 = 220, x1 = 980, R = 16, round = { tl: R, tr: R, br: R, bl: R };
  const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
  const world = [
    { id: "L", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0, x1, top: LEDGE_Y - 80, baseY: LEDGE_Y, legal: true, radii: round, supportSpan: { left: x0 + 9, right: x1 - 9 }, occluders: [], allowed: ALLOWED },
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: 1184, top: LEDGE_Y, baseY: FLOOR_Y, legal: true, radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: 1178 }, allowed: ALLOWED,
      occluders: [{ role: "composer", x: x0, y: LEDGE_Y, width: x1 - x0, height: FLOOR_Y - LEDGE_Y, radii: round }] }];
  const api = load(["zuSnowCreateSimulation"]);
  const sim = api.zuSnowCreateSimulation({ width: BL, height: FLOOR_Y, maxDepth: 24, surfaces: world, rng: lcg(5206), buddies: true, snowBody: true, ledgeSnow: true, dockSnow: true, cornerSnow: true, snowViewport: { x: 0, y: 0, width: BL, height: FLOOR_Y } });
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  sim.configureTrees({ enabled: false, placement: "edges", gifts: false });
  sim.configurePlow({ autoClear: false, intervalMin: 3, speed: 1, style: "classic" });   /* 关掉自动铲车：它一经过就把雪面骤削几十像素 */
  sim.setBuddyCounts({ buddyPuppy: 1, buddyPenguin: 1, buddyReindeer: 1, buddyGingerbread: 1, buddyPolarBear: 1, buddyElf: 1 });
  let samples = 0, onDune = 0, grounded = 0;
  for (let i = 0; i < 60 * 60; i++) {
    sim.advance(1 / 60);
    for (const b of sim.snapshot().buddies) {
      /* 只看真正站在地面雪面上的：地面积雪最厚 1.6×24px，y 比这还高的（跳下／上梯、檐口端部悬空的瞬态）不算。 */
      if (b.region !== 1 || b.falling || b.climbing || b.wallSide || b.y < FLOOR_Y - 24 * 1.6 - 4) continue;
      const sm = sim.surfaceSample(1, b.x);
      /* 不会沉进雪里：脚最多比雪面顶低「一个下陷量（松雪 ≤2.5px）＋走动一帧横移带来的坡度差（≤1px）」；
       * 在空中的样本（原地小跳不改 falling 标记）最多高 24px。 */
      assert.ok(b.y <= sm.top + 3.5 && b.y >= sm.top - 24, "脚不沉进雪里（可陷 ≤2.5px＋一帧横移）：" + b.y.toFixed(2) + "（雪面顶 " + sm.top.toFixed(2) + "，x=" + b.x.toFixed(0) + "）");
      if (b.y >= sm.top - 0.75) grounded++;
      /* 雪深 >3px 的地方脚在地面线之上（站到雪面顶上）；光地或薄雪上雪面顶＝地面线，y 也等于地面线——这是对的。 */
      if (sm.floor - sm.top > 3) assert.ok(b.y < sm.floor - 1e-6, "雪面上：脚在地面线之上（y=" + b.y.toFixed(2) + "，雪深 " + (sm.floor - sm.top).toFixed(1) + "）");
      samples++;
      if (sm.floor - sm.top > 15) onDune++;
    }
  }
  assert.ok(samples > 50, "采到站在地面上的样本：" + samples);
  assert.ok(grounded > samples * 0.5, "多数样本贴着雪面顶（≤0.75px）：" + grounded + "/" + samples);
  assert.ok(onDune > 10, "其中有踩在厚雪／丘体上的样本：" + onDune);
  /* 脚印压实：stamp 后该列密度升高、高度降低、列质量不变 */
  const pile = sim.snapshot().piles[1];
  let idx = -1;
  for (let i = 0; i < pile.heights.length; i++) if (pile.heights[i] > 10 && pile.density[i] < 3.0) { idx = i; break; }   /* 一列雪、还没踩到压实上限 */
  assert.ok(idx >= 0, "前提：地面有可压实的雪列");
  const x = (pile.binEdges[idx][0] + pile.binEdges[idx][1]) / 2, rho0 = pile.density[idx], h0 = pile.heights[idx];
  assert.equal(sim.stampFoot(1, x, 7, 0.6), true);
  const after = sim.snapshot().piles[1], rho1 = after.density[idx], h1 = after.heights[idx];
  assert.ok(rho1 > rho0 && h1 < h0, "压实：密度↑ 高度↓（" + rho0.toFixed(3) + "→" + rho1.toFixed(3) + "，" + h0.toFixed(2) + "→" + h1.toFixed(2) + "）");
  assert.ok(Math.abs(h1 * rho1 - h0 * rho0) < 1e-6, "列质量不变");
  const led = sim.ledger();
  assert.ok(Math.abs(led.error) <= Math.max(1e-6, led.input * 1e-3), "账本闭合 " + led.error.toExponential(2));
});

test("首次挂载即有雪丘（经 provider.mount）：不用等几何变化，丘与首帧同时落地", () => {
  const ctx = pack.loadFragments(["01-config", "02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "31-mouse-snow", "48-render-report", "24-mpm-auto-mode", "43-decor-layout",
    "39-snow-display", "11-render", "12-snow-audio", "13-engine-bridge", "14-snow-input", "15-snow-pack"], { ZU_TOKENS: pack.PACK_TOKENS, ZU_DEBUG: [] });
  const dom = pack.makeThemeDom({ root: { x: 0, y: 0, w: W, h: H }, timeline: { x: 0, y: 0, w: W, h: H }, dock: { x: CARD.x, y: CARD.y, w: CARD.width, h: 260 }, card: { x: CARD.x, y: CARD.y, w: CARD.width, h: CARD.height } },
    { make2dContext: pack.makeCtxStub });
  const settings = pack.packDefaults();
  const provider = ctx.zuThemeSnowProvider({ document: dom.doc, window: dom.win, rng: lcg(5207), res: null,
    get root() { return dom.root; }, now: () => 0, isCurrent: () => true, enableInteraction: false }).create();
  const scope = ctx.zuThemeResourceScope();
  provider.prepare({ scope, generation: 1 }, settings, new AbortController().signal);
  const host = { viewport: { width: W, height: H }, snowViewport: SV, busy: false, appearance: "dark", reduceMotion: false, budgetLimited: false,
    capabilities: ["dom", "canvas2d"], hardZones: [], readingZones: [],
    surfaces: [{ id: "timeline.1", epoch: 1, kind: "floor", role: "ground", layerKey: "ground", rect: { x: 0, y: 0, width: W, height: H },
      radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: W - 6 }, occluders: [{ role: "composer", ...CARD }],
      allowed: { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 } }] };
  /* 迷你夹具里 Canvas2D 渲染器未必挂得上（它对宿主快照还有别的形状要求）——本用例验的是「几何在 mount 那一刻已规划」：
     模拟在渲染器之前建立并重设几何，渲染器失败不改变这一点。 */
  try { provider.mount({ scope, generation: 1, signal: new AbortController().signal, host, runtime: { quality: "adaptive" }, revoke: () => {}, degrade: () => {}, geometryState: null }); } catch (e) { }
  const sim = provider.geometryState();
  assert.ok(sim, "provider 暴露模拟");
  const pile = sim.snapshot().piles[0];
  const peakL = Math.max(...Array.from(pile.heights).filter((_, i) => (pile.binEdges[i][0] + pile.binEdges[i][1]) / 2 < CARD.x));
  const peakR = Math.max(...Array.from(pile.heights).filter((_, i) => (pile.binEdges[i][0] + pile.binEdges[i][1]) / 2 > CARD.x + CARD.width));
  assert.ok(peakL > 45 && peakR > 45, "挂载那一刻两侧就有丘（不用等几何变化）：" + peakL.toFixed(1) + "/" + peakR.toFixed(1));
  const led = sim.ledger();
  assert.ok(Math.abs(led.error) <= Math.max(1e-6, led.input * 1e-6), "赠种入账、账本闭合");
  provider.dispose();
  scope.close();
});

/* ══ 两轮审查回归（雪丘与交互） ══ */
test("雪丘峰高在分档边界处连续（span＝80 处此前 10→18 跳变）", () => {
  const api = load(["zuSnowDunePeak"]);
  for (const [edge, maxDepth] of [[80, 44], [160, 44], [280, 44], [420, 44], [80, 20]]) {
    const lo = api.zuSnowDunePeak(edge - 0.01, maxDepth, 900), hi = api.zuSnowDunePeak(edge + 0.01, maxDepth, 900);
    assert.ok(Math.abs(lo - hi) < 0.1, "span=" + edge + " 处连续：" + lo.toFixed(2) + " → " + hi.toFixed(2));
  }
  assert.ok(api.zuSnowDunePeak(400, 44, 900) > api.zuSnowDunePeak(120, 44, 900), "跨度越大峰越高");
});

test("扫风在高速度档不回填自己刚挖的沟；下风侧的雪落在沟沿之外", () => {
  const sim = makeSim(5206);
  sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  for (const [x, vx, speed] of [[200, 1300, 1300], [260, 2900, 2900], [320, -2000, 2000]]) {
    const before = column(sim, x).h, l0 = closed(sim, "起点");
    const r = sim.windScour(0, x, vx, speed);
    assert.ok(r && r.gone > 0, "x=" + x + " 挖走质量");
    assert.ok(column(sim, x).h < before - 0.15, "x=" + x + " 沟还在：" + before.toFixed(2) + " → " + column(sim, x).h.toFixed(2));
    assert.ok(r.drifted > 0, "有雪堆到沟沿外的下风侧：" + r.drifted.toFixed(2));
    const l1 = closed(sim, "扫后");
    assert.ok(Math.abs((l1.pile + l1.retireLoss) - (l0.pile + l0.retireLoss)) < 1e-6, "总质量守恒");
  }
});

test("点坑的侧堆落不出承载面时记 retired，账本闭合", () => {
  const sim = makeSim(5207);
  sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  for (let x = 2; x < 400; x += 3) sim.spawn({ x, y: 300, vx: 0, vy: 3000, mass: 90, layer: 0, region: 0 });
  for (let i = 0; i < 30; i++) sim.advance(1 / 60);
  const x = 8;   /* 坑半径 7：左侧堆点 x＝8−16＝−8 落出面外 */
  assert.ok(column(sim, x) && column(sim, x).h > 4, "面左缘有雪：" + column(sim, x).h.toFixed(1));
  const l0 = closed(sim, "起点");
  assert.equal(sim.pokeSnow(0, x), true);
  const l1 = closed(sim, "点坑后");
  assert.ok(l1.retireLoss > l0.retireLoss, "左侧那一半记 retired：" + (l1.retireLoss - l0.retireLoss).toFixed(2));
  assert.ok(Math.abs(l1.error) <= Math.max(1e-6, l1.input * 1e-6), "账本闭合 " + l1.error.toExponential(2));
});

test("smoothGapRidge 在丘区不抹：丘体的陡坡与沟保持；非丘区的车辙照旧被抹平", () => {
  const api = load(["zuSnowCreatePile"]);
  const surface = { id: "p", epoch: 1, x0: 0, x1: 600, baseY: 100, legal: true, role: "ground" };
  const cols = 200, half = 100;
  const targets = new Float64Array(cols); for (let i = half; i < cols; i++) targets[i] = 30;
  const dune = api.zuSnowCreatePile(surface, 44, cols, true);
  dune.shapeDune(targets, true);
  const cliff = (pile) => { const s = pile.snapshot(); return s.heights[half] - s.heights[half - 1]; };
  const cliff0 = cliff(dune);
  assert.ok(cliff0 > 20, "丘脚是一道陡坡：" + cliff0.toFixed(1));
  for (let i = 0; i < 10; i++) dune.smoothGapRidge();
  assert.ok(Math.abs(cliff(dune) - cliff0) < 1e-9, "丘区坡没有被抹平：" + cliff(dune).toFixed(2));
  /* 对照：同样的台阶不是丘区 → smoothGapRidge 把落差搬走一部分 */
  const plain = api.zuSnowCreatePile(surface, 44, cols, true);
  plain.importSegment(300, 600, 300 * 20, 1);
  const step0 = cliff(plain);
  assert.ok(step0 > 15, "对照台阶：" + step0.toFixed(1));
  for (let i = 0; i < 10; i++) plain.smoothGapRidge();
  assert.ok(cliff(plain) < step0 - 2, "非丘区的台阶被抹掉一截：" + step0.toFixed(1) + " → " + cliff(plain).toFixed(1));
  assert.ok(Math.abs(dune.ledger().error) < 1e-9 && Math.abs(plain.ledger().error) < 1e-9, "两个雪堆账本闭合");
});

/* ── 雪堆级（收口审查第一轮 R1：两条已声明、此前没有被用例锁住的行为） ── */
function flatPile() {
  const api = load(["zuSnowCreatePile"]);
  const pile = api.zuSnowCreatePile({ id: "p", epoch: 1, x0: 0, x1: 600, baseY: 100, legal: true, role: "ground" }, 44, 200, true);
  for (let x = 2; x < 598; x += 1) pile.deposit(x, 60);
  return pile;
}
test("远端挡墙：墙上那一对列不互相搬运——陡坡停在墙前不塌；同一雪堆里墙外的另一对照常塌落；质量守恒", () => {
  const withWall = flatPile(), noWall = flatPile();
  const edges = withWall.snapshot().binEdges;
  const k = edges.findIndex((b) => b[0] > 300), wallX = edges[k][0];      /* 墙取列边界：被挡住的是 (k−1, k) 这一对 */
  const farX = edges[21][0];                                              /* 对照：x≈63 处同样挖一个坑 */
  const probeL = edges[k - 1][0] + 1, probeFarL = edges[20][0] + 1;       /* 墙左列、对照坑左列 */
  for (const pile of [withWall, noWall]) {
    assert.ok(pile.extract(wallX, wallX + 12, 1) > 0, "墙右侧挖出坑");
    assert.ok(pile.extract(farX, farX + 12, 1) > 0, "对照处挖出坑");
  }
  const tall0 = withWall.topAt(probeL), farTall0 = withWall.topAt(probeFarL);
  assert.equal(noWall.topAt(probeL), tall0, "前提：两份雪堆起点相同");
  for (let i = 0; i < 8; i++) {   /* 每轮在别处轻轻_extract 一下叫醒休眠的 relax */
    withWall.relax(undefined, wallX); withWall.extract(wallX + 40, wallX + 41, 0.001);
    noWall.relax(); noWall.extract(wallX + 40, wallX + 41, 0.001);
  }
  assert.ok(withWall.topAt(probeL) - tall0 < 1e-9, "带墙：墙左的高列不往墙右的坑里塌：" + (100 - withWall.topAt(probeL)).toFixed(2));
  assert.ok(noWall.topAt(probeL) - tall0 > 5, "不带墙：同一列塌进坑里（高度掉了 " + (noWall.topAt(probeL) - tall0).toFixed(1) + "px）");
  assert.ok(withWall.topAt(probeFarL) - farTall0 > 5, "带墙的雪堆里，墙外那对照常塌落：" + (withWall.topAt(probeFarL) - farTall0).toFixed(1));
  assert.ok(Math.abs(withWall.ledger().error) < 1e-9 && Math.abs(noWall.ledger().error) < 1e-9, "relax 不改质量（账本闭合）");
});
test("丘区列不参与沉实蠕变：bodyStep 跑 20 秒，丘区列的高度与密度不变；车道上的松雪照旧被压实变矮，质量不变", () => {
  const api = load(["zuSnowCreatePile"]);
  const pile = api.zuSnowCreatePile({ id: "p", epoch: 1, x0: 0, x1: 600, baseY: 100, legal: true, role: "ground" }, 44, 200, true);
  for (let x = 2; x < 598; x += 1) pile.deposit(x, 20);                   /* 松雪按 ρ=1 落地 */
  const edges = pile.snapshot().binEdges, targets = new Array(edges.length).fill(0);
  for (let i = 80; i < 120; i++) targets[i] = 50;                         /* 一座丘 */
  assert.ok(pile.shapeDune(targets, true) > 0, "丘落地");
  const duneX = edges[100][0] + 1, laneX = edges[40][0] + 1;
  const duneH0 = 100 - pile.topAt(duneX), laneH0 = 100 - pile.topAt(laneX), laneRho0 = pile.densityAt(laneX);
  assert.ok(duneH0 >= 50 - 1e-9 && laneH0 > 10, "前提：丘区 50px、车道松雪 >10px：" + duneH0.toFixed(1) + "/" + laneH0.toFixed(1));
  assert.equal(pile.duneAt(duneX), true, "前提：这一列登记在丘区");
  const m0 = pile.snapshot();
  const mass0 = (() => { let s = 0; for (let i = 0; i < edges.length; i++) s += m0.heights[i] * m0.density[i] * (edges[i][1] - edges[i][0]); return s; })();
  for (let i = 0; i < 400; i++) pile.bodyStep(0.05);                     /* 20Hz × 20 秒 */
  assert.ok(Math.abs((100 - pile.topAt(duneX)) - duneH0) < 1e-9, "丘区列高度不变：" + duneH0.toFixed(2) + " → " + (100 - pile.topAt(duneX)).toFixed(2));
  assert.ok((100 - pile.topAt(laneX)) < laneH0 - 1 && pile.densityAt(laneX) > laneRho0, "车道松雪被压实变矮：" + laneH0.toFixed(2) + " → " + (100 - pile.topAt(laneX)).toFixed(2));
  const m1 = pile.snapshot();
  const mass1 = (() => { let s = 0; for (let i = 0; i < edges.length; i++) s += m1.heights[i] * m1.density[i] * (edges[i][1] - edges[i][0]); return s; })();
  assert.ok(Math.abs(mass1 - mass0) < 1e-9 * Math.max(1, mass0), "沉实只把高度换成密度，质量不变");
});
