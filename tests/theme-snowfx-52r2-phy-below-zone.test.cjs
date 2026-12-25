"use strict";
/* SnowFX 5.2 R2 · RV-PHY 物理审阅回归（depositBelow 方向契约／雪崩接管区间的 suspension）。
 *
 * 1) depositBelow（10 的雪檐块体承接）：注释契约是「从来源面的 x 处往下找第一个能承接雪的非檐口面」，
 *    但实现读 ranges[region].baseY——makeRanges 给的对象没有 baseY 键（只有 top／bottom／seedHeight），
 *    undefined−1＝NaN，`r.top < NaN` 恒假 → 「必须在来源面之下」这道闸整个失效：多层布局里上方同 x
 *    的地面也会成为承接面，块体质量往「上」飞。本用例：檐口右缘成檐断裂，块体只能离场（cornice-lost），
 *    不得落进右上方那块地面。
 * 2) 檐口落雪分 15% 给正下方地面后，depositGapShare 调的是裸 relax()（不带铲斗线／补丁挡墙／雪崩接管区间）
 *    与 smoothGapRidge（不认接管区间）——雪崩正在滑移的区间被当普通坡面再松弛一遍（接管的目的就是不让
 *    relax 两遍抹平）。本用例：同种子 A/B 对照（A：一片雪落在檐口上触发 gapShare；B：同片雪飞出窗口），
 *    陡坎（接管区间）列的高度必须逐位相同——区间内的搬运只属于雪崩自己的通量。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "43-decor-layout", "48-render-report"];
function load(exported) {
  return new Function("ZU_TOKENS", '"use strict";\n' + PHYS.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(pack.PACK_TOKENS);
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61)) | t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 1 };
function auditClosed(sim, label) {
  const l = sim.ledger();
  assert.ok(Number.isFinite(l.error), label + "：误差有限");
  assert.ok(Math.abs(l.error) <= 1e-9 * Math.max(1, l.input),
    label + "：账本闭合（error=" + l.error.toExponential(2) + "，input=" + l.input.toFixed(0) + "）");
  return l;
}

test("depositBelow 方向：檐口块体不得落到比来源面更高的地面——只能按 cornice-lost 离场", () => {
  const W = 1000, H = 640;
  const composer = { id: "C", epoch: 1, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer",
    x0: 100, x1: 900, top: 480, baseY: 560, legal: true, radii: FLAT, supportSpan: { left: 108, right: 892 }, occluders: [], allowed: ALLOWED };
  /* 右上方那块地面：x 覆盖檐口右缘外（块体的落点带），但 top=40 远在檐口 baseY=560 之上 */
  const upper = { id: "U", epoch: 1, paneKey: "Q", kind: "floor", role: "ground", layerKey: "ground",
    x0: 880, x1: 1000, top: 40, baseY: 140, legal: true, radii: FLAT, supportSpan: { left: 884, right: 996 }, occluders: [], allowed: ALLOWED };
  const sim = load(["zuSnowCreateSimulation"]).zuSnowCreateSimulation({
    width: W, height: H, maxDepth: 44, rng: lcg(4711), snowBody: true, surfaces: [composer, upper],
    snowViewport: { x: 0, y: 0, width: W, height: H } });
  sim.configure({ density: 40, flakeSize: 0.55, wind: 0.7, busy: false });

  /* 1) 把檐口最右一列喂出 ≥5px 的雪（radii 0＝外缘列容量满额；锚点扫描从 count−1 向下找第一列 h≥5）。
   * 逐片错步播种：第一片落地抬面后，同高的后片会穿过扫掠门限逃出窗口。 */
  for (let k = 0; k < 5; k++) {
    const ok = sim.spawn({ x: 898, y: 540, vx: 0, vy: 200, mass: 20, layer: 1, region: 0, radius: 2, rotation: 0, phase: 0, sparkle: false });
    assert.equal(ok, true, "种子雪片 " + k + " 落盘");
    sim.advance(1 / 60);
  }
  for (let s = 0; s < 6; s++) sim.advance(1 / 60);   /* 收完最后一片的落程＋同一步的 relax */
  const edge = sim.snapshot().piles[0].heights;
  assert.ok(edge[edge.length - 1] >= 5, "前提：檐口最右列雪厚 ≥5px（实测 " + edge[edge.length - 1].toFixed(2) + "）");

  /* 2) 每步唤醒成檐并轰击损伤（landing wake 0.7875/步，attached 在维护拍入账）直到第一座檐断裂、块体全部离地。
   * 只看第一座檐：它挂在檐口右缘（块体一起步就在来源面 x 范围之外、上方地面被方向闸挡住），质量只能按 cornice-lost 离场。
   * SnowFX 5.2 R2 复核二之后，后续还可能在上方地面上再起一座檐（生长取雪改成迎风宽窗后雪量充裕），它的块体落回自己那块地面
   * 是合法的——所以判据钉在「第一座檐的峰值质量 ↔ 它落定时 retireLoss 的增量」上，不用绝对下限。 */
  let peak = 0, firstPeak = 0, retBeforeFirst = 0, retAtFirst = null, i = 0;
  for (; i < 900; i++) {
    sim.corniceNotify("landing", 0, i % 2 === 0 ? 886 : 902, 1);
    sim.advance(1 / 60);
    const led = sim.ledger(), corniceMass = led.cornice;
    if (corniceMass > peak) peak = corniceMass;
    if (retAtFirst === null) {
      if (corniceMass > firstPeak) { if (firstPeak === 0) retBeforeFirst = led.retireLoss; firstPeak = corniceMass; }
      if (firstPeak > 0 && corniceMass === 0) retAtFirst = led.retireLoss;
    } else if (corniceMass === 0) break;
  }
  assert.ok(firstPeak >= 10, "前提：檐口雪檐成形（第一座峰值质量 " + firstPeak.toFixed(1) + "，步数 " + i + "）");
  assert.ok(retAtFirst !== null && retAtFirst <= 900, "前提：第一座檐断裂、块体全部落地");
  /* 3) 断言：块体质量按 cornice-lost 明确离场；账本仍然闭合。旧实现里质量落进上方地面（retireLoss 不动）→ 红 */
  const after = auditClosed(sim, "断裂落地后");
  assert.ok(retAtFirst - retBeforeFirst >= firstPeak * 0.99,
    "檐口块体只能往「下」落：接不住的按 cornice-lost 离场（第一座檐峰值 " + firstPeak.toFixed(1) + " → retireLoss 增量 " + (retAtFirst - retBeforeFirst).toFixed(1) + "）");
});

test("接管区间 suspension：檐口落雪触发的 gapShare 松弛不得碰雪崩正在滑移的列（同种子 A/B 对照）", () => {
  const W = 700, H = 460;
  const ledge = { id: "L", epoch: 1, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer",
    x0: 100, x1: 500, top: 240, baseY: 300, legal: true, radii: FLAT, supportSpan: { left: 108, right: 492 }, occluders: [], allowed: ALLOWED };
  const ground = { id: "G", epoch: 1, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground",
    x0: 0, x1: 700, top: 0, baseY: 400, legal: true, radii: FLAT, supportSpan: { left: 6, right: 694 }, occluders: [], allowed: ALLOWED };

  function build() {
    const sim = load(["zuSnowCreateSimulation"]).zuSnowCreateSimulation({
      width: W, height: H, maxDepth: 44, rng: lcg(9021), snowBody: true, surfaces: [ledge, ground],
      snowViewport: { x: 0, y: 0, width: W, height: H } });
    sim.configure({ density: 40, flakeSize: 0.55, wind: 0.7, busy: false });
    return sim;
  }
  /* 在 x=600（檐口右缘之外）堆一道陡坎：贴面播种（同一定步内 落地→relax 两遍→雪崩唤醒处理），
   * 大质量单片把中心列顶到容量——relax 摊不平的 tan≫1 坡对留给 processWake 接管。 */
  function makeCliff(sim) {
    const s0 = sim.surfaceSample(1, 600);
    const ok = sim.spawn({ x: 600, y: (s0 ? s0.top : 400) - 1.5, vx: 0, vy: 120, mass: 400, layer: 1, region: 1, radius: 2, rotation: 0, phase: 0, sparkle: false });
    assert.equal(ok, true, "陡坎种子");
    sim.avalancheNotify("mouse-fast", 1, 600, 1);   /* 同一个定步：落地→relax→processWake 接管 */
    sim.advance(1 / 60);
    assert.ok(sim.snapshot().piles[1].heights.some((h) => h > 12), "前提：陡坎立起来了");
  }
  /* A：落雪在檐口 x=300（gapShare 目标列 ≈300，离接管区间 ≥90 列）；B：同片雪向上飞，不落檐口 */
  function runA() {
    const sim = build(); makeCliff(sim);
    const zones = sim.drawSnapshot().avalanches;
    assert.ok(zones.length >= 1, "前提 A：接管区间活跃（phase=" + (zones[0] && zones[0].phase) + "）");
    const s0 = sim.surfaceSample(0, 300);
    const ok = sim.spawn({ x: 300, y: (s0 ? s0.top : 300) - 1.5, vx: 0, vy: 120, mass: 20, layer: 1, region: 0, radius: 2, rotation: 0, phase: 0, sparkle: false });
    assert.equal(ok, true, "A 落雪片");
    sim.advance(1 / 60);   /* 落到檐口 → gapShare → 裸 relax＋smoothGapRidge（旧实现） */
    for (let i = 0; i < 20; i++) sim.advance(1 / 60);
    assert.ok(sim.drawSnapshot().avalanches.length >= 1, "前提 A：对照拍接管区间仍在（未 settle 出清）");
    return sim;
  }
  function runB() {
    const sim = build(); makeCliff(sim);
    assert.ok(sim.drawSnapshot().avalanches.length >= 1, "前提 B：接管区间活跃");
    const ok = sim.spawn({ x: 300, y: 292, vx: 0, vy: -120, mass: 20, layer: 1, region: 0, radius: 2, rotation: 0, phase: 0, sparkle: false });
    assert.equal(ok, true, "B 逃逸雪片");
    for (let i = 0; i < 21; i++) sim.advance(1 / 60);   /* 向上飞：无 gapShare、无松弛调用 */
    return sim;
  }
  const a = runA(), b = runB();
  auditClosed(a, "A"); auditClosed(b, "B");
  /* 接管窗口的列号由快照反推（binEdges＋雪崩列表的世界坐标）；窗口外的列是普通积雪，
   * 落雪唤醒的合法松弛也会搬它们——契约只钉「被接管的列」不被 relax／抹平碰。 */
  const av0 = a.drawSnapshot().avalanches[0];
  const edges = a.snapshot().piles[1].binEdges;
  const w0 = edges[0][0], bw = edges[0][1] - edges[0][0];
  const zi0 = Math.round((av0.x0 - w0) / bw), zi1 = Math.round((av0.x1 - w0) / bw) - 1;
  assert.ok(zi1 > zi0 && zi0 > 0, "前提：接管窗口列号可反推（" + zi0 + ".." + zi1 + "）");
  const ha = a.snapshot().piles[1].heights, hb = b.snapshot().piles[1].heights;
  assert.equal(ha.length, hb.length, "同几何");
  let worst = 0, worstI = -1;
  for (let i = zi0; i <= zi1; i++) {
    const d = Math.abs(ha[i] - hb[i]);
    if (d > worst) { worst = d; worstI = i; }
  }
  assert.ok(worst <= 1e-9,
    "接管区间列（" + zi0 + ".." + zi1 + "）的高度必须与「没有檐口落雪」的对照逐位相同（最大差 " + worst.toExponential(2) + " @列 " + worstI + "）" +
    "——gapShare 的松弛／抹平不得越过雪崩正在滑移的区间");
});
