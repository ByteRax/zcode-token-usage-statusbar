"use strict";
/* SnowFX 5.2 R4 · Canvas2D 坡向明暗随深度衰减、深度色带与 WebGL 同一条曲线（P1-01 的回归）。
 *
 * 上一轮审阅（P1-01）：11-render 内联画法的坡向明暗从雪面顶一路画到 pts[].base——每个坡段在立面上是一根贯穿厚雪的竖向色柱。
 * 2026-12-28 核实：正式包按文件名序全量装片，生产 Canvas2D 一律走 47 的 raxSnowPaintPilesCanvas，内联段只在「夹具没装 47」时执行；
 * 但 47 也没和 WebGL 对齐——坡向明暗是「顶下 26px 一刀切、整带同一个 alpha」，深度色带只有四级、每级跳约 10% 亮度（丘坡上读作一圈圈
 * 等高线），坡向明暗的强度只有 WebGL 的几分之一（slopeShade 0.11）。本文件钉住两条路径（47 生产路径与 11 内联路径）的新事实：
 *   ① 坡向明暗沿真实雪面按 46 的 form.fade0／fade1 分成有限几带，带 alpha 自顶向下逐带不增、在 fade1 处收没；每列竖向跨度 ≤ fade1；
 *     下缘不越过承载线；1.5px 以下的薄列不出笔；内联路径的 fade1 取自材质表（46 → 41 回退表 → GLSL 兜底字面量），不再另写常数；
 *   ② 深度色带取 39 的 raxSnowDepthTiers（GLSL 两段 smoothstep 的分带等价）：相邻两带亮度差 ≤ 2.5%、随深度单调变深；
 *   ③ 真像素（无头 Chrome 的真 2D 上下文，两条路径、深浅两套主题、八种雪形）：顶部有坡向明暗、顶下 16–24px 已衰减过半、
 *     28px 以下不再带坡向明暗；厚雪内部逐行亮度没有台阶；薄雪（<2px）不被着色。
 *   ④ 一帧 0 个渐变、填充次数有界。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const fxs = require("./helpers/snowfx-scene-fixture.cjs");
const { evalInChrome, skipReason, browserNote } = require("./helpers/headless-chrome-eval.cjs");
const { assertPixelMeasurement } = require("./helpers/pixel-validation-result.cjs");

const TOKENS = pack.PACK_TOKENS;
function load(names, exported, extra) {
  const keys = Object.keys(extra || {});
  return new Function(...keys, '"use strict";\n' + names.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};" )(...keys.map((k) => (extra || {})[k]));
}
const PROD = ["39-snow-display", "46-snow-material", "47-snow-paint-canvas"];
const INLINE = ["02-core", "10-snow-physics", "39-snow-display", "11-render"];
const ss = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
/* 两种雪形：宽雪丘（高斯，坡度连续）与尖脊（指数峰）；n 列、列宽 3px、承载线 y=baseY。 */
function pileOf(fn, n, baseY, extra) {
  const heights = [], edges = [];
  for (let i = 0; i < n; i++) { edges.push([i * 3, i * 3 + 3]); heights.push(fn(i * 3 + 1.5)); }
  return Object.assign({ id: "G", epoch: 1, paneKey: "P", kind: "floor", role: "ground", x0: 0, x1: n * 3, top: baseY - 200, baseY, binWidth: 3, binEdges: edges, heights, density: null,
    baseProfile: null, capProfile: heights.map((h) => Math.max(h, 200)), raised: null, maxDepth: 200, supportSpan: { left: 3, right: n * 3 - 3 }, occluders: [] }, extra || {});
}
const gaussian = (x) => 20 + 70 * Math.exp(-0.5 * ((x - 300) / 110) ** 2);
const ridge = (x) => 60 + 40 * Math.exp(-Math.abs(x - 300) / 12);
/* 一条填充多边形（上缘 a→b、下缘逆序回走）逐列的「下沿−上沿」：返回 [最大跨度, 最小下沿 y 相对承载线的越界量, 列数]。 */
function spanOf(fill, baseAt) {
  const pts = fill.path.filter((p) => p[0] === "m" || p[0] === "l").map((p) => [p[1], p[2]]);
  const half = pts.length >> 1;
  if (!half || pts.length !== half * 2) return null;
  let maxSpan = 0, over = 0;
  for (let k = 0; k < half; k++) {
    const top = pts[k], bot = pts[pts.length - 1 - k];
    if (Math.abs(top[0] - bot[0]) > 1e-6) return null;
    maxSpan = Math.max(maxSpan, bot[1] - top[1]);
    over = Math.max(over, bot[1] - baseAt(top[0]));
  }
  return [maxSpan, over, half];
}
const lumOf = (style) => { const m = style.match(/\d+(\.\d+)?/g).map(Number); return (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255; };

/* ── ① 生产路径（47）：坡向明暗分带衰减 ── */
test("Canvas2D 坡向明暗分带衰减（47 生产路径）：每个连段 ≤5 带、带 alpha 逐带不增并在 fade1 处收没；每列跨度 ≤ fade1；下缘不越过承载线；薄列不出笔", () => {
  const api = load(PROD, ["raxSnowPaintPilesCanvas", "raxSnowDepthTiers", "raxSnowTierColor", "raxSnowFormBands", "RAX_SNOW_MAT", "RAX_SNOW_PILE_PALETTES"]);
  const F1 = api.RAX_SNOW_MAT.form.fade1, SHADE = api.RAX_SNOW_MAT.slopeShade;
  /* 用檐口面（role=composer）：只画主体、深度色带与坡向明暗，不混地面专属的曲率带／风纹。 */
  for (const [name, fn] of [["宽雪丘", gaussian], ["尖脊", ridge]]) {
    const rec = fxs.recorder();
    api.raxSnowPaintPilesCanvas(rec.ctx, [pileOf(fn, 200, 150, { role: "composer", kind: "ledge" })], false, { edgePx: 1.25, edgeStrength: 0.55, thinAlpha: 0.55, glow: 0.7 });
    const tiers = api.raxSnowDepthTiers(api.RAX_SNOW_MAT);
    const tierStyles = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map((i) => api.raxSnowTierColor(false, tiers, i)));
    tierStyles.add("rgb(" + api.RAX_SNOW_PILE_PALETTES.dark.top.map((v) => Math.round(v * 255)).join(",") + ")");   /* 主体带＝顶部新雪色 */
    /* 坡向明暗的填充＝颜色不属于深度色带、也不是贴地接触带的多边形。 */
    const body = rec.fills.filter((f) => f.alpha > 0 && f.alpha <= 0.985 + 1e-9 && !tierStyles.has(f.style) && !/rgb\(175,197,223\)/.test(f.style));
    const spans = body.map((f) => spanOf(f, () => 150)).filter(Boolean);
    assert.ok(spans.length >= 6, name + "：坡向明暗按带出了笔（" + spans.length + " 条）");
    for (const [maxSpan, over] of spans) {
      assert.ok(maxSpan <= F1 + 0.6, name + "：每列竖向跨度 " + maxSpan.toFixed(1) + "px ≤ fade1=" + F1 + "（不再刷到承载线）");
      assert.ok(over <= 1e-6, name + "：带下缘不越过承载线（越界 " + over.toFixed(3) + "px）");
    }
    /* 受光坡各带的目标色都是纯白（基色 × 大于 1 的光照系数，夹到 1）；背光坡每个深度带一种冰蓝——基色随深度在走，GLSL 把光照系数乘在该深度的雪色上 */
    const groups = new Map();
    for (const f of body) { const key = f.style === "rgb(255,255,255)" ? "lit" : "lee"; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(f); }
    assert.ok(groups.has("lit"), name + "：受光坡提到纯白");
    const nBands = api.raxSnowFormBands(api.RAX_SNOW_MAT).length / 3;
    const leeStyles = new Set(groups.get("lee").map((f) => f.style));
    assert.equal(leeStyles.size, nBands, name + "：背光坡每个深度带一种目标色（" + leeStyles.size + " 带）：" + [...leeStyles].join(" "));
    const lumOfCss = (css) => { const m = css.match(/\d+/g).map(Number); return (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255; };
    for (const css of leeStyles) assert.ok(lumOfCss(css) < 0.96 && lumOfCss(css) > 0.80, name + "：背光目标色是冰蓝（亮度 0.80–0.96）：" + css);
    for (const [sign, fills] of groups) {
      const alphas = fills.map((f) => f.alpha), max = Math.max(...alphas), min = Math.min(...alphas);
      assert.ok(Math.abs(max - 0.985 * SHADE) < 1e-9, name + "：首带 alpha＝0.985×slopeShade：" + sign + " " + max);
      assert.ok(min > 0 && min <= max * 0.1, name + "：末带在 fade1 处收没（" + sign + " 最小 " + min.toFixed(4) + "）");
      const weights = [...new Set(alphas.map((a) => (a / (0.985 * SHADE)).toFixed(3)))].map(Number).sort((x, y) => x - y);
      assert.ok(weights.length >= 4, name + "：至少 4 个不同的带权重：" + sign + " " + weights.join(","));
      assert.equal(weights[weights.length - 1], 1, name + "：首带权重 1（顶下 fade0 内全强）");
      assert.ok(weights[0] <= 0.1, name + "：末带权重 ≤ 0.1（fade1 处收没）：" + weights[0]);
      /* 带权重就是 39 的 raxSnowFormBands（GLSL formW 的分带等价），一个不多一个不少 */
      const bandsArr = api.raxSnowFormBands(api.RAX_SNOW_MAT), want = []; for (let b = 0; b < bandsArr.length; b += 3) want.push(+bandsArr[b + 2].toFixed(3));
      assert.deepEqual(weights, want.slice().sort((x, y) => x - y), name + "：带权重＝raxSnowFormBands：" + sign);
    }
  }
  /* 薄列：不足 1.5px 的雪面不画坡向明暗（整面 1.0–1.3px、带坡度） */
  const thinRec = fxs.recorder();
  api.raxSnowPaintPilesCanvas(thinRec.ctx, [pileOf((x) => 1.0 + 0.3 * Math.sin(x / 30), 200, 150, { role: "composer", kind: "ledge" })], false, { edgePx: 1.25, edgeStrength: 0.55, thinAlpha: 0.55, glow: 0.7 });
  assert.ok(!thinRec.fills.some((f) => f.style === "rgb(255,255,255)"), "1.5px 以下的薄雪不出坡向明暗");
});

/* ── ① 内联路径（11，47 不在装载集）：同样的深度衰减，且 fade1 取自材质表 ── */
test("Canvas2D 内联画法（11，旧夹具路径）：坡向明暗按深度分带、不再刷到承载线；fade1／SHADE 取自共享材质表（46 → 41 回退表 → GLSL 兜底）", () => {
  const withMat = load([...INLINE, "41-scene-pile-mesh", "46-snow-material"], ["zuThemePaintSnow", "RAX_SNOW_MAT"], { ZU_TOKENS: TOKENS, ZU_DEBUG: [] });
  const noMat = load(INLINE, ["zuThemePaintSnow"], { ZU_TOKENS: TOKENS, ZU_DEBUG: [] });
  const paint = (api, pile) => { const rec = fxs.recorder(); api.zuThemePaintSnow(rec.ctx, { piles: [pile], flakes: [], viewport: { height: 400 } }, false); return rec; };
  const shadeFills = (rec) => rec.fills.filter((f) => f.alpha > 0 && f.alpha < 0.984 && f.style !== "rgb(175,197,223)").map((f) => spanOf(f, (x) => 150)).filter(Boolean);
  for (const [label, api, F1] of [["46 在场", withMat, withMat.RAX_SNOW_MAT.form.fade1], ["46 缺席（GLSL 兜底字面量）", noMat, 26]]) {
    const spans = shadeFills(paint(api, pileOf(gaussian, 200, 150)));
    assert.ok(spans.length >= 6, label + "：坡向明暗分带出笔（" + spans.length + " 条）");
    for (const [maxSpan, over] of spans) {
      assert.ok(maxSpan <= F1 + 0.6, label + "：每列跨度 " + maxSpan.toFixed(1) + "px ≤ fade1=" + F1 + "（旧写法一路画到 pts[].base，这里 70px+）");
      assert.ok(over <= 1e-6, label + "：下缘不越过承载线");
    }
  }
  /* 材质表改了 fade1，内联路径跟着变：把 46 的 form.fade1 改成 40（每 5px 一带，带数变多），跨度上限随之到 40；改回去复原。 */
  const mat = withMat.RAX_SNOW_MAT, saved = [mat.form.fade0, mat.form.fade1];
  try {
    mat.form.fade1 = 40;
    const wide = shadeFills(paint(withMat, pileOf(gaussian, 200, 150)));
    assert.ok(wide.length > shadeFills(paint(noMat, pileOf(gaussian, 200, 150))).length, "fade1 变大后带数变多：" + wide.length);
    for (const [maxSpan] of wide) assert.ok(maxSpan <= 40.6, "fade1=40 时跨度 ≤ 40：" + maxSpan.toFixed(1));
  } finally { mat.form.fade0 = saved[0]; mat.form.fade1 = saved[1]; }
  const back = shadeFills(paint(withMat, pileOf(gaussian, 200, 150)));
  assert.ok(back.every(([m]) => m <= 26.6), "材质表改回去后衰减带复原到 26px");
});

/* ── ② 深度色带与 GLSL 同一条曲线 ── */
test("深度色带（39 raxSnowDepthTiers）：顶→中、中→底两段 smoothstep 的分带等价——相邻两带亮度差 ≤ 2.5%、随深度单调变深、带数有界；46 缺席时按 GLSL 兜底字面量", () => {
  const api = load(["39-snow-display", "46-snow-material"], ["raxSnowDepthTiers", "raxSnowTierColor", "RAX_SNOW_MAT", "RAX_SNOW_PILE_PALETTES"]);
  const tiers = api.raxSnowDepthTiers(api.RAX_SNOW_MAT), n = tiers.length / 4;
  assert.ok(n >= 10 && n <= 16, "带数在 10–16：" + n);
  assert.ok(Math.abs(tiers[0] - 5) < 1e-9 && Math.abs(tiers[1] - 5 - 11 / 6) < 1e-9, "第一带从 depthTop 起：5–16px 等分六带（每带 ≈1.83px）");
  assert.ok(Math.abs(tiers[(n - 1) * 4 + 1] - 55) < 1e-9, "最后一带止于 depthPackFar=55");
  assert.equal(n, 14, "5–16px 六带＋16–55px 八带");
  for (const light of [false, true]) {
    const lums = [], pal = api.RAX_SNOW_PILE_PALETTES[light ? "light" : "dark"];
    for (let i = 0; i <= n; i++) lums.push(lumOf(api.raxSnowTierColor(light, tiers, i)));
    for (let i = 1; i < lums.length; i++) {
      assert.ok(lums[i] <= lums[i - 1] + 1e-9, (light ? "浅" : "深") + "色：第 " + i + " 带不比上一带亮（" + lums[i - 1].toFixed(4) + " → " + lums[i].toFixed(4) + "）");
      assert.ok(lums[i - 1] - lums[i] <= 0.025, (light ? "浅" : "深") + "色：相邻两带亮度差 ≤ 2.5%（" + (lums[i - 1] - lums[i]).toFixed(4) + "）");
    }
    const topL = lumOf("rgb(" + pal.top.map((v) => Math.round(v * 255)).join(",") + ")"), midL = lumOf("rgb(" + pal.mid.map((v) => Math.round(v * 255)).join(",") + ")");
    assert.ok(Math.abs(tiers[21] - 16) < 1e-9 && Math.abs(tiers[24] - 16) < 1e-9, "带的边界落在两段交接处：细带最后一带止于 16、粗带第一带起于 16");
    /* 每一带的颜色＝mix(mix(top, mid, s1), bot, s2×0.875)（8 位取整的误差 ≤0.004）；最深一档 s1＝s2＝1 */
    for (let i = 0; i <= n; i++) {
      const s1 = i === n ? 1 : tiers[i * 4 + 2], s2 = i === n ? 1 : tiers[i * 4 + 3], ref = [0, 1, 2].map((c) => { const v = pal.top[c] + (pal.mid[c] - pal.top[c]) * s1; return v + (pal.bot[c] - v) * s2 * 0.875; });
      assert.ok(Math.abs(lumOf(api.raxSnowTierColor(light, tiers, i)) - (0.2126 * ref[0] + 0.7152 * ref[1] + 0.0722 * ref[2])) <= 0.004, (light ? "浅" : "深") + "色：第 " + i + " 带颜色按两段 smoothstep 的带内均值混合");
    }
  }
  /* 带内均值对照手算：顶→中段六等分，第 k 带是 smoothstep 在 t∈[k/6, (k+1)/6] 的均值（原函数 t³−t⁴/2） */
  const meanS = (ta, tb) => ((tb ** 3 - tb ** 4 / 2) - (ta ** 3 - ta ** 4 / 2)) / (tb - ta);
  for (let k = 0; k < 6; k++) assert.ok(Math.abs(tiers[k * 4 + 2] - meanS(k / 6, (k + 1) / 6)) < 1e-12, "顶→中段第 " + k + " 带的均值 " + tiers[k * 4 + 2].toFixed(4));
  for (let k = 0; k < 8; k++) {   /* 中→底段的带界 16–55px 等分，但 smoothstep 自 14px 起：t＝(深度−14)/(55−14) */
    const a = 16 + 39 * k / 8, b = 16 + 39 * (k + 1) / 8;
    assert.ok(Math.abs(tiers[(6 + k) * 4 + 3] - meanS((a - 14) / 41, (b - 14) / 41)) < 1e-12, "中→底段第 " + k + " 带的均值 " + tiers[(6 + k) * 4 + 3].toFixed(4));
  }
  /* 46 缺席（mat=null）：按 GLSL 模板的兜底字面量 5／16／14／55 算出同一份带 */
  const dflt = load(["39-snow-display"], ["raxSnowDepthTiers"]);
  assert.deepEqual(Array.from(dflt.raxSnowDepthTiers(null)), Array.from(tiers), "46 缺席时的带＝46 在场时的带（兜底字面量与 46 逐项相同）");
});

/* ── ④ 填充次数与渐变 ── */
test("Canvas2D 一帧 0 个渐变、填充次数有界：厚雪段 ≈25 次（主体＋色带＋坡向明暗），全场景不过几百次", () => {
  const api = load(PROD, ["raxSnowPaintPilesCanvas"]);
  const piles = [pileOf(gaussian, 200, 150), pileOf(ridge, 200, 150), pileOf((x) => 6 + 3 * Math.sin(x / 40), 100, 150, { role: "composer", kind: "ledge" })];
  const rec = fxs.recorder();
  rec.ctx.createLinearGradient = rec.ctx.createRadialGradient = () => { throw new Error("逐列渐变"); };   /* 雪体画法里任何渐变都会炸 */
  api.raxSnowPaintPilesCanvas(rec.ctx, piles, false, { edgePx: 1.25, edgeStrength: 0.55, thinAlpha: 0.55, glow: 0.7 });
  assert.ok(rec.fills.length >= 20 && rec.fills.length <= 160, "填充次数有界（主体＋色带＋坡向明暗＋其余，三片雪面）：" + rec.fills.length);
});
test("Canvas2D 填充上界按连续雪段钉死（47 头注释的 161）：600 列的极端锯齿雪面——坡向每 ~28px 翻转一次、厚度在 7px 门槛两侧交替——两条路径都 ≤161 次", () => {
  const look = { edgePx: 1.25, edgeStrength: 0.55, thinAlpha: 0.55, glow: 0.7 };
  const saw = (x) => 9 + 5 * Math.sin(x / 9) + 2 * Math.sin(x / 61);   /* 周期 56px：±14px 宽窗中心差分每 28px 换号；高度 2–16px，反复跨过 7px */
  const api = load(PROD, ["raxSnowPaintPilesCanvas"]);
  const rec = fxs.recorder();
  api.raxSnowPaintPilesCanvas(rec.ctx, [pileOf(saw, 600, 150)], false, look);
  assert.ok(rec.fills.length >= 60, "夹具成立：确实是出笔很多的锯齿雪面（" + rec.fills.length + " 次）");
  assert.ok(rec.fills.length <= 161, "47 生产路径：一个连续雪段 ≤161 次填充（坡脚 2＋主体 1＋最深档 1＋深度层 14＋薄层 1＋接触带 3＋坡向 110＋曲率 24＋风纹 3＋断面 2）：" + rec.fills.length);
  const inline = load(INLINE, ["zuThemePaintSnow"], { ZU_TOKENS: TOKENS, ZU_DEBUG: [] });
  const rec2 = fxs.recorder();
  inline.zuThemePaintSnow(rec2.ctx, { piles: [pileOf(saw, 600, 150)], flakes: [], viewport: { height: 400 } }, false);
  assert.ok(rec2.fills.length <= 161, "11 内联路径：一个连续雪段 ≤161 次填充：" + rec2.fills.length);
});

/* ── ③ 真像素：两条路径、深浅两套主题、八种雪形 ── */
const SHAPES = {
  flatThick: "90", wave: "80 + 12 * Math.sin(x / 40 * 6.2832) + 5 * Math.sin(x / 13 * 6.2832)", ridge: "60 + 40 * Math.exp(-Math.abs(x - 300) / 12)",
  dune: "20 + 70 * Math.exp(-0.5 * ((x - 300) / 110) ** 2)", zigzag: "(Math.floor(x / 18) % 2 ? 80 : 50)", thin: "1.5", thinSloped: "1.2 + 0.3 * Math.sin(x / 30)", twoHump: "30 + 45 * Math.exp(-0.5 * ((x - 150) / 60) ** 2) + 55 * Math.exp(-0.5 * ((x - 460) / 70) ** 2)"
};
function pixelExpression(names) {
  const source = names.map((n) => pack.fragmentSource(n)).join("\n");
  return `(() => {
  const ZU_TOKENS = ${JSON.stringify(TOKENS)}, ZU_DEBUG = [];
  ${source}
  const W = 600, H = 150, N = 200, BASE = 150, shapes = ${JSON.stringify(SHAPES)}, out = {};
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const ctx = cv.getContext('2d');
  /* SnowFX 5.2 R4.2（P2-01）：上下文事实如实报给判定——拿不到 2D 上下文是 { contexts: { canvas2d: false }, results: {} }，不是一句 skipped */
  if (!ctx) return { contexts: { canvas2d: false }, results: {}, usesPilesCanvas: typeof raxSnowPaintPilesCanvas === 'function' };
  const look = RAX_SNOW_MESH_LOOK.dark, F0 = (typeof RAX_SNOW_MAT === 'object' && RAX_SNOW_MAT) ? RAX_SNOW_MAT.form.fade0 : 6, F1 = (typeof RAX_SNOW_MAT === 'object' && RAX_SNOW_MAT) ? RAX_SNOW_MAT.form.fade1 : 26;
  for (const light of [false, true]) for (const name of Object.keys(shapes)) {
    const f = new Function('x', 'return ' + shapes[name]);
    const heights = [], edges = [];
    for (let i = 0; i < N; i++) { edges.push([i * 3, i * 3 + 3]); heights.push(f(i * 3 + 1.5)); }
    const pile = { id: 'G', epoch: 1, paneKey: 'P', kind: 'floor', role: 'ground', x0: 0, x1: W, top: -60, baseY: BASE, binWidth: 3, binEdges: edges, heights, density: null, baseProfile: null, capProfile: heights.map(() => 200), raised: null, maxDepth: 200, supportSpan: { left: 3, right: W - 3 }, occluders: [] };
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, H);
    zuThemePaintSnow(ctx, { piles: [pile], flakes: [], clock: 3, viewport: { width: W, height: H } }, light);
    const px = ctx.getImageData(0, 0, W, H).data;
    const lum = (x, y) => { const o = (y * W + x) * 4; return px[o + 3] < 200 ? NaN : (0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2]) / 255; };
    /* 「距顶深度」按画出来的显示轮廓量（39 的分段器：低通＋PCHIP 后的顶线），不按物理列高——高低交替的雪形两者差好几个像素。 */
    const segs = raxSnowBuildPileSegments(pile, 0, 1, 1200), nodes = [];
    for (const sg of segs) for (const pt of sg.points) nodes.push([pt.x, pt.base - pt.h]);
    const dispH = (x) => { let k = 1; while (k < nodes.length - 1 && nodes[k][0] < x) k++; const a = nodes[k - 1], b = nodes[k]; return a[1] + (b[1] - a[1]) * (b[0] > a[0] ? (x - a[0]) / (b[0] - a[0]) : 0); };
    /* 陡壁上的像素列混着好几个深度（近竖直的边在 Canvas2D 里是半透明抗锯齿），量「距顶深度」只取显示坡度 ≤0.5px/px 的列。 */
    const gentle = (x) => Math.abs(dispH(x + 1.5) - dispH(x - 1.5)) <= 1.5;
    /* 只量厚到够的列（厚度 ≥ 带底＋12px）：贴地 12px 内是接触带与薄层，不属「距顶深度」的坡向明暗。 */
    const band = (d0, d1) => { const v = []; for (let x = 6; x < W - 6; x += 3) { const top = dispH(x); if (!gentle(x) || BASE - top < d1 + 12) continue; let s = 0, n = 0; for (let y = Math.round(top + d0); y <= Math.round(top + d1); y++) { const l = lum(x, y); if (l === l) { s += l; n++; } } if (n) v.push(s / n); } return v; };
    const range = (v) => v.length ? Math.max(...v) - Math.min(...v) : 0;
    let rowStep = 0, colStdMax = 0;
    if (name === 'flatThick') { let prev = null; for (let y = BASE - 90 + 8; y < BASE - 12; y++) {   /* 内部：避开顶缘亮边与贴地接触带 */ const vals = []; for (let x = 6; x < W - 6; x += 2) { const l = lum(x, y); if (l === l) vals.push(l); } const m = vals.reduce((a, b) => a + b, 0) / vals.length; if (prev !== null) rowStep = Math.max(rowStep, Math.abs(m - prev)); prev = m; } }
    out[(light ? 'light:' : 'dark:') + name] = { top: range(band(1, Math.min(5, F0 - 1))), upper: range(band(7, 14)), mid: range(band(16, 24)), deep: range(band(F1 + 2, Math.min(F1 + 20, 46))), rowStep: +rowStep.toFixed(4), F0, F1 };
  }
  return { contexts: { canvas2d: true }, usesPilesCanvas: typeof raxSnowPaintPilesCanvas === 'function', results: out };
})()`;
}
test("真像素：坡向明暗只在雪面附近（顶下 1–5px 有、16–24px 衰减过半、28px 以下没有），厚雪内部逐行无台阶，薄雪不被着色——47 生产路径",
  { skip: skipReason }, async (t) => {
    const r = await evalInChrome(pixelExpression([...PROD, "02-core", "10-snow-physics", "11-render"]));
    /* SnowFX 5.2 R4.2（P2-01）：旧写法 `if (!r || r.skipped || !r.out) t.skip(...)` 把「页面没返回结果」「有结果但没有 out」也记成跳过；
       现在只有页面明确报 2D 上下文无法创建才跳过，其余一律 FAIL（测量字段缺失／NaN 同样 FAIL）。 */
    assertPixelMeasurement(t, r, { everyEntry: true, context: "canvas2d", fields: ["top", "upper", "mid", "deep", "rowStep", "F0", "F1"], counts: [], minSamples: 0 }, { label: "真像素（47 生产路径）", browser: browserNote });
    assert.equal(r.usesPilesCanvas, true, "走的是 47 的生产画法");
    checkPixels(r.results);
  });
test("真像素：同上——11 内联路径（47 不在装载集；旧写法在这里把坡向明暗刷满整根雪柱）",
  { skip: skipReason }, async (t) => {
    const r = await evalInChrome(pixelExpression(INLINE));
    assertPixelMeasurement(t, r, { everyEntry: true, context: "canvas2d", fields: ["top", "upper", "mid", "deep", "rowStep", "F0", "F1"], counts: [], minSamples: 0 }, { label: "真像素（11 内联路径）", browser: browserNote });
    assert.equal(r.usesPilesCanvas, false, "走的是 11 的内联画法");
    checkPixels(r.results);
  });
function checkPixels(out) {
  const show = JSON.stringify(out, (k, v) => typeof v === "number" ? +v.toFixed(4) : v);
  for (const key of Object.keys(out)) {
    const m = out[key], name = key.split(":")[1], sloped = ["wave", "ridge", "dune", "twoHump"].includes(name);   /* zigzag 的坡都在陡壁上（量不到），只钉深处干净 */
    if (name === "thin" || name === "thinSloped") {
      assert.ok(m.top <= 0.02, key + "：薄雪（<2px）不着色，逐列亮度差 " + m.top.toFixed(4) + "：" + show);
      continue;
    }
    if (name === "zigzag") {   /* 坡全在陡壁上（量不到顶带的明暗），这里只钉深处干净 */
      assert.ok(m.deep <= 0.012, key + "：28px 以下不再带坡向明暗（逐列亮度差 " + m.deep.toFixed(4) + "）：" + show);
      continue;
    }
    if (sloped) {
      assert.ok(m.top >= 0.03, key + "：顶下 1–5px 有坡向明暗（受光／背光亮度差 " + m.top.toFixed(4) + "）：" + show);
      /* 顶下 7–14px 保留大部分明暗、16–24px 只剩它的 45% 以下：整带同一个 alpha 的「一刀切」（旧 47）在这里是 1:1 */
      assert.ok(m.upper >= 0.02, key + "：顶下 7–14px 仍有坡向明暗（" + m.upper.toFixed(4) + "）：" + show);
      assert.ok(m.mid <= m.upper * 0.45 + 0.004, key + "：顶下 16–24px 已衰减到 7–14px 的 45% 以下（" + m.mid.toFixed(4) + " vs " + m.upper.toFixed(4) + "）：" + show);
    } else {
      assert.ok(m.top <= 0.02, key + "：没有坡度的雪面顶部逐列亮度一致（" + m.top.toFixed(4) + "）：" + show);
    }
    assert.ok(m.deep <= 0.012, key + "：28px 以下不再带坡向明暗（逐列亮度差 " + m.deep.toFixed(4) + "）：" + show);
    if (name === "flatThick") assert.ok(m.rowStep <= 0.03, key + "：厚雪内部逐行亮度没有台阶（最大相邻行差 " + m.rowStep + "）：" + show);
  }
  assert.ok(Object.keys(out).length >= 16, "八种雪形 × 深浅两套主题都量到了：" + Object.keys(out).length);
}
