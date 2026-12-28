'use strict';
/* SnowFX 5.2 R4.1 · 铲后回盖不再是「一排小雪块」（10 的 levelFreshCut：落在回盖期列上的雪把整段断面拉平）。
 *
 * 现象（2026-12-28 真机与取证台）：铲车过境后，车辙回盖的头十来秒是一个个互不相连的小雪块。成因：单片雪花的质量相当于一块
 * 7px 半径、1px 厚的雪饼（deposit 的余弦核半径 7px，单峰 6–16px 高），落在厚雪上互相叠成整体；落在刚铲过的薄残底（10% 残雪）
 * 上就是一排 50px 一个的小包，彼此隔着低谷。整平（levelFreshCut）：雪落在「回盖期」的列上（最近被削过、残底之上不足 28px、削后不到
 * 60s）时，把 ±40px 内回盖期的连段朝平均厚度拉一半——高于平均的列按比例给、低于平均的列按比例收，升高的列不超过容量，
 * Σh·ρ·w 严格不变。回盖超过 28px／超时后照旧（厚底上的自然起伏）。
 * 这里钉住：
 *   ① 真实仿真（取证台几何、固定种子）：每趟铲车离开檐面后 3s／6s，回盖层的孤包（比 45px 滑动平均高 ≥2px 的局部极大）≤8 个、
 *      平均间距 ≥80px（基线 c1a77ec0 同一种子：9–14 个、46–82px）；账本闭合；
 *   ② 单元：单个大雪块落在刚削过的面上，整平后的峰高远低于不整平的 m/7；回盖期之外（削后已过 60s 或回盖 ≥28px）不再整平；
 *   ③ 整平严格守恒：Σh·ρ·w 逐位不变（各列密度不变）；容量不够时不越过容量；
 *   ④ 断面强度 freshCut 不再出现 NaN（容量为 0 的列上落雪时的 0/0），bodyStep 里 NaN 归零后回盖队列会清空。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const PHYS = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "31-mouse-snow", "39-snow-display", "43-decor-layout", "46-snow-material", "47-snow-paint-canvas", "48-render-report"];
function load(names, exported) {
  return new Function("ZU_TOKENS", '"use strict";\n' + names.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};" )(pack.PACK_TOKENS);
}
const lcg = (seed) => { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
/* 孤包统计：顶线做 15 列（45px）滑动平均当基线，孤包＝顶线比基线高出 ≥2px 的局部极大。 */
function lumps(heights, edges, lo, hi) {
  const xs = [], ys = [];
  for (let i = 0; i < heights.length; i++) { const x = (edges[i][0] + edges[i][1]) / 2; if (x >= lo && x <= hi) { xs.push(x); ys.push(heights[i]); } }
  const m = ys.length, k = 7, base = new Array(m), out = [];
  for (let i = 0; i < m; i++) { let s = 0, c = 0; for (let j = Math.max(0, i - k); j <= Math.min(m - 1, i + k); j++) { s += ys[j]; c++; } base[i] = s / c; }
  for (let i = 1; i < m - 1; i++) if (ys[i] - base[i] >= 2 && ys[i] >= ys[i - 1] && ys[i] >= ys[i + 1]) out.push(xs[i]);
  const gaps = []; for (let i = 1; i < out.length; i++) gaps.push(out[i] - out[i - 1]);
  return { n: out.length, meanGap: gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0, meanH: ys.reduce((a, b) => a + b, 0) / m };
}

test("铲后回盖（真实仿真、固定种子）：铲车离开檐面后 3s／6s，回盖层的孤包 ≤8 个、平均间距 ≥80px（基线 9–14 个、46–82px）；账本闭合", () => {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  const S = { density: 340, flakeSize: 1.25, wind: 0.35, plowSpeed: 1.2, style: "classic", maxPileDepth: 48 };
  const W = 1440, H = 900, TOP = 724, ROUND = { tl: 32, tr: 32, br: 32, bl: 32 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
  const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 }, SV = { x: 0, y: 0, width: W, height: H - 28 };
  const surfaces = [
    { id: "card", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 388, x1: 1052, top: TOP - 64, baseY: TOP, legal: true, radii: ROUND, supportSpan: { left: 402, right: 1038 }, occluders: [], allowed: ALLOWED },
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: 0, baseY: H, legal: true, radii: FLAT, supportSpan: { left: 6, right: W - 6 },
      occluders: [{ role: "composer", x: 388, y: TOP, width: 664, height: H - TOP - 28, radii: ROUND }], allowed: ALLOWED }];
  const sim = api.zuSnowCreateSimulation({ width: W, height: H, maxDepth: S.maxPileDepth, rng: lcg(520252), snowBody: true, surfaces: [], snowViewport: SV });
  sim.setGeometry(surfaces, { width: W, height: H }, SV);
  sim.setSnowToggles({ ledgeSnow: true, dockSnow: true, cornerSnow: true }); sim.configure({ density: S.density, flakeSize: S.flakeSize, wind: S.wind, busy: false }); sim.setAccumulationEnabled(true);
  sim.setSnowballsEnabled(true); sim.setSnowmenEnabled(true); sim.setBuddyCounts({ buddyElf: 1, buddyGingerbread: 1, buddyPenguin: 1, buddyPolarBear: 1, buddyPuppy: 1, buddyReindeer: 1 });
  sim.configurePlow({ autoClear: true, intervalMin: 3, speed: 1.2, style: S.style });
  sim.configureTrees({ enabled: true, placement: "edges", gifts: true }); sim.configureSleigh({ enabled: true, autoRelease: true, intervalMin: 5, santa: true }); sim.configureMeteors(true); sim.seedStatic();
  const card = () => { const snap = sim.drawSnapshot(0); return snap.piles.find((q) => q.role === "composer"); };
  let wasPlow = false, sinceLeft = -1, pass = 0; const samples = [];
  for (let s = 0; s < 200 * 60; s++) {
    const pl = sim.drawSnapshot(0).plow, on = !!(pl && pl.region === 0);
    sim.advance(1 / 60);
    if (on && !wasPlow) pass++;
    if (!on && wasPlow) sinceLeft = 0; else if (!on && sinceLeft >= 0) sinceLeft++;
    wasPlow = on;
    if (!on && sinceLeft >= 0 && (sinceLeft === 180 || sinceLeft === 360) && pass <= 3) samples.push({ pass, at: sinceLeft / 60, l: lumps(card().heights, card().binEdges, 410, 1030) });
  }
  assert.equal(samples.length, 6, "前三趟铲后各采两个时刻：" + samples.length);
  for (const s of samples) {
    assert.ok(s.l.n <= 8, "第 " + s.pass + " 趟铲后 " + s.at + "s：孤包 " + s.l.n + " 个（≤8）");
    assert.ok(s.l.meanGap >= 80, "第 " + s.pass + " 趟铲后 " + s.at + "s：孤包平均间距 " + s.l.meanGap.toFixed(0) + "px（≥80）");
  }
  const led = sim.ledger();
  assert.ok(Math.abs(led.error) <= Math.max(1e-6, led.input * 1e-9), "账本闭合：" + JSON.stringify(led));
});

test("铲后回盖（单元）：大雪块落在刚削过的面上被整平——峰高远低于不整平的 m/7；回盖期之外不再整平；严格守恒；不越过容量", () => {
  const api = load(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode", "48-render-report"], ["zuSnowCreatePile"]);
  const mk = () => api.zuSnowCreatePile({ id: "L", epoch: 1, kind: "ledge", role: "composer", x0: 0, x1: 600, top: 0, baseY: 100, legal: true, radii: { tl: 0, tr: 0, br: 0, bl: 0 } }, 48, 200, true);
  const fillAndCut = (pile) => { for (let k = 0; k < 2000; k++) pile.deposit((k % 200) * 3 + 1.5, 30); pile.extract(0, 600, 0.9, undefined, true); return pile.view(); };
  /* ① 一个 140 质量的雪块落在残底上：不整平时的峰＝m/核半径≈140/7＝20px；整平后连段朝平均拉一半，峰不到 12px，两侧邻列被抬高 */
  let pile = mk(), v = fillAndCut(pile), residue = v.heights[100];
  const before = pile.ledger(), h0 = Array.from(v.heights);
  assert.equal(pile.deposit(300, 140), true);
  const h = Array.from(v.heights), peak = Math.max(...h.slice(90, 110)) - residue;
  assert.ok(peak > 3 && peak < 12, "整平后的峰高 " + peak.toFixed(2) + "px（不整平 ≈20px）");
  assert.ok(h[90] - residue > 0.5 && h[110] - residue > 0.5, "两侧 30px 外的邻列也分到了雪（整平窗口 ±40px）：" + (h[90] - residue).toFixed(2) + "/" + (h[110] - residue).toFixed(2));
  assert.ok(h[70] === h0[70] && h[130] === h0[130], "窗口（±40px）之外的列原样不动：" + (h[70] - h0[70]) + "/" + (h[130] - h0[130]));
  const after = pile.ledger();
  assert.ok(Math.abs(after.pile - before.pile - 140) < 1e-9, "落下的 140 全在雪堆里（守恒）：" + (after.pile - before.pile).toFixed(9));
  /* ② 随机落雪 40 片：整平后的顶线起伏远小于不整平的理论值（每片 6–16px 的峰）；Σh·ρ·w 与账本一致 */
  for (let k = 0; k < 40; k++) { const x = 40 + ((k * 97) % 520), r = 2.5 + ((k * 37) % 16) / 10; pile.deposit(x, Math.PI * r * r * 2.1); }
  const dev = () => { const mid = Array.from(v.heights).slice(30, 170), mean = mid.reduce((a, b) => a + b, 0) / mid.length; return { max: Math.max(...mid) - mean, mean }; };
  const rough = dev();
  for (let k = 0; k < 20; k++) pile.deposit(50 + k * 26, 12);   // 再匀下一层小雪：每次落雪都把 ±40px 内的连段拉向平均
  const smooth = dev();
  assert.ok(rough.max < 9 && smooth.max < 3, "随机落 40 片后顶线最大偏离平均 " + rough.max.toFixed(2) + "px（每片单独成峰要 6–16px），再匀下一层后 " + smooth.max.toFixed(2) + "px（<3）");
  const led = pile.ledger();
  assert.ok(Math.abs(led.error) < 1e-7, "账本闭合：" + led.error.toExponential(2));
  /* ③ 回盖期之外：削后过了 60s（bodyStep 累加）——同一雪块不再被整平，峰回到 ≈m/7 */
  pile = mk(); v = fillAndCut(pile); residue = v.heights[100];
  for (let k = 0; k < 20; k++) pile.bodyStep(3.2, false);
  assert.equal(pile.deposit(300, 140), true);
  const peakLate = Math.max(...Array.from(v.heights).slice(90, 110)) - residue;
  assert.ok(peakLate > 15, "过了回盖期不再整平：峰 " + peakLate.toFixed(2) + "px（≈m/7＝20）");
  /* ④ 回盖厚度到了 28px 以上：不再整平——同一片雪只抬落点列（核半径 7px），±30px 的邻列分不到；回盖期内邻列分得到 */
  pile = mk(); v = fillAndCut(pile); residue = v.heights[100];
  for (let k = 0; k < 12 && v.heights[100] - residue < 28; k++) pile.deposit(300, 140);   // 回盖期里每片都被摊平（落点列每次约 +7px），直到顶过 28px 的回盖线
  assert.ok(v.heights[100] - residue >= 28, "夹具成立：落点列回盖已到 " + (v.heights[100] - residue).toFixed(1) + "px");
  const bump = (mass) => { const h0 = Array.from(v.heights); pile.deposit(300, mass); return { c: v.heights[100] - h0[100], n: Math.max(v.heights[90] - h0[90], v.heights[110] - h0[110]) }; };
  const late = bump(70);
  assert.ok(late.c > 0.5 && late.n < 0.05, "回盖 ≥28px 后不再整平：落点列 +" + late.c.toFixed(2) + "px，±30px 邻列 +" + late.n.toFixed(2) + "px（核半径 7px 够不到）");
  pile = mk(); v = fillAndCut(pile); residue = v.heights[100];
  const early = bump(70);
  assert.ok(early.n >= 0.3 && early.c < 7, "对照：回盖期里同一片雪被摊平——落点列 +" + early.c.toFixed(2) + "px（不整平 ≈10），±30px 邻列 +" + early.n.toFixed(2) + "px");
  /* ⑤ 容量为 0 的列上落雪不再把断面强度算成 NaN（旧写法 (0−0)/0），NaN 归零后断面强度能正常衰减到清空 */
  const corner = api.zuSnowCreatePile({ id: "C", epoch: 1, kind: "ledge", role: "composer", x0: 0, x1: 600, top: 0, baseY: 100, legal: true, radii: { tl: 16, tr: 0, br: 0, bl: 0 } }, 48, 200, true);
  assert.equal(corner.view().cap[0], 0, "夹具：圆角里第一列容量为 0");
  corner.markCut(0, 0.9);
  corner.deposit(1.5, 60);
  const fc = corner.snapshot().freshCut;
  assert.ok(fc && Array.from(fc).every((x) => x === x), "断面强度没有 NaN：" + (fc ? Array.from(fc).slice(0, 3).join(",") : "null"));
  for (let k = 0; k < 45; k++) corner.bodyStep(3.2, false);
  assert.equal(corner.snapshot().freshCut, null, "断面强度衰减归零后清空（NaN 曾让它永远比不过 0.02、每拍都扫）");
});

test("整平之后最高雪沿缓存不作废、也不越过真实最高雪沿：残底不平时整平抬高的「没被这片雪碰到」的列会成为全 pile 的最高雪沿，只靠落雪自己压限值不够（R4.1 对抗审查）", () => {
  const api = load(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode", "48-render-report"], ["zuSnowCreatePile"]);
  /* 地面面整面落满 → 整体削掉 90%（全部列进入回盖期）→ 找到残底最高的那一列，在它右侧 4 列处把余下的部分削平到 0（残底 0）：
   * 一道干净的台阶，台阶左边紧挨着全 pile 的最高残底。 */
  const pile = api.zuSnowCreatePile({ id: "G", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 100, legal: true, radii: { tl: 0, tr: 0, br: 0, bl: 0 } }, 200, 600, true);
  for (let k = 0; k < 10000; k++) pile.deposit((k % 200) * 3 + 1.5, 30);
  pile.extract(0, 600, 0.9, undefined, true);
  const v = pile.view(), h0 = v.heights;
  let argmax = 0; for (let i = 1; i < 200; i++) if (h0[i] > h0[argmax]) argmax = i;
  assert.ok(argmax >= 20 && argmax <= 160 && h0[argmax] > 5, "夹具成立：最高残底在面内且够厚：" + argmax + " " + h0[argmax].toFixed(2));
  const stepCol = argmax + 4, stepX = stepCol * 3;
  pile.extract(stepX, 600, 1.0, undefined, true);
  const residueL = h0[argmax];
  assert.ok(h0[stepCol] === 0 && h0[199] === 0 && Math.abs(h0[argmax] - residueL) < 1e-12, "夹具成立：台阶右侧为 0、左侧不动：" + [h0[argmax], h0[stepCol], h0[199]].map((x) => +x.toFixed(2)).join("/"));
  /* 缓存置成有效态：limit＝整面重算的最高雪沿（＝最高残底的顶），步号 7 */
  pile.topCache.step = 7; pile.topCache.limit = pile.highestTop();
  const top0 = pile.highestTop();
  /* 一小片雪落在台阶右侧 7 列的低残底列上（质量 24）：落雪只碰到自己周围几列（峰 ≈ 1.5px，远低于左半残底），整平窗口（±40px）里的
   * 左半列（含最高残底那一列，回盖 0）不在落雪碰到的列里，却被朝「残底＋平均回盖」抬了一点——最高残底那一列成为全 pile 新的最高雪沿。
   * 落雪自己压进缓存的只有它碰到的列（顶比左半残底低得多），压不到它：不维护的话 limit 停在旧最高处（高于真实最高雪沿），快判会错杀雪花。 */
  const cx = (stepCol + 7) * 3 + 1.5;
  assert.equal(pile.deposit(cx, 24), true);
  const peak = Math.max(...Array.from(h0).slice(stepCol, stepCol + 14)), raised = h0[argmax];
  assert.ok(peak < residueL, "夹具成立：落雪碰到的列的峰（" + peak.toFixed(2) + "）远低于最高残底（" + residueL.toFixed(2) + "）");
  assert.ok(raised > residueL + 1e-6, "夹具成立：整平把没被碰到的最高残底列抬过了原来的最高雪沿（" + residueL.toFixed(3) + " → " + raised.toFixed(3) + "）");
  assert.ok(pile.highestTop() < top0 - 1e-6, "整平后全 pile 的最高雪沿变高了");
  assert.equal(pile.topCache.step, 7, "整平不作废缓存");
  assert.ok(pile.topCache.limit <= pile.highestTop() + 1e-12, "limit ≤ 真实最高雪沿（快判要求的安全上界；不维护的话 limit 停在旧最高处）：" + pile.topCache.limit + " vs " + pile.highestTop());
  assert.ok(Math.abs(pile.topCache.limit - pile.highestTop()) <= 1e-9, "窗口里抬上去的列被压进了 limit（＝整面重算值）");
  /* 列间搬运（relax 一类）仍然按老规矩作废缓存——那是既有契约（mainthread-budget 用例钉着），这里没动。 */
});

test("整平之后的缓存维护是「只降不升」：全 pile 的最高雪沿在整平窗口之外（没被削过的厚雪）时，窗口里较低的雪沿不得把 limit 抬高（R4.1 收口审查的变异存活：改成无条件赋值会越过安全上界）", () => {
  const api = load(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode", "48-render-report"], ["zuSnowCreatePile"]);
  /* 整面落满 → 只把右半（x≥300）削平到 0（右半进入回盖期；左半没被削过、不进任何整平窗口，仍是全 pile 的最高雪沿）。 */
  const pile = api.zuSnowCreatePile({ id: "G", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 100, legal: true, radii: { tl: 0, tr: 0, br: 0, bl: 0 } }, 200, 600, true);
  for (let k = 0; k < 10000; k++) pile.deposit((k % 200) * 3 + 1.5, 30);
  pile.extract(300, 600, 1.0, undefined, true);
  const h0 = Array.from(pile.view().heights);   // 拷贝：view().heights 是活引用
  let gmax = 0; for (let i = 1; i < 100; i++) if (h0[i] > h0[gmax]) gmax = i;
  assert.ok(h0[gmax] > 10 && h0[150] === 0 && h0[99] > 5, "夹具成立：左半厚（" + h0[gmax].toFixed(2) + "）、右半削平：" + [h0[gmax], h0[99], h0[100], h0[150]].map((x) => +x.toFixed(2)).join("/"));
  pile.topCache.step = 7; pile.topCache.limit = pile.highestTop();
  const before = pile.highestTop();
  /* 一小片雪落在右半（x=451.5）：右半的列都在回盖期，整平把雪摊到邻列——窗口里的雪沿远低于左半厚雪。 */
  assert.equal(pile.deposit(451.5, 24), true);
  const after = pile.view().heights;
  let spread = 0; for (let i = 100; i < 200; i++) if (i !== 150 && after[i] > h0[i] + 1e-9) spread++;
  assert.ok(spread >= 3, "夹具成立：整平把雪摊到了落点之外的邻列（" + spread + " 列升高）");
  assert.equal(after[gmax], h0[gmax], "窗口外的最高列没被碰到");
  assert.equal(pile.topCache.step, 7, "整平不作废缓存");
  assert.equal(pile.highestTop(), before, "全 pile 的最高雪沿没变（在左半）");
  assert.ok(pile.topCache.limit <= pile.highestTop() + 1e-12, "limit ≤ 真实最高雪沿（无条件赋值会把 limit 抬到窗口里较低的雪沿之上，快判会错杀雪花）：" + pile.topCache.limit + " vs " + pile.highestTop());
  assert.equal(pile.topCache.limit, before, "窗口里较低的雪沿不改 limit（只降不升）");
});
