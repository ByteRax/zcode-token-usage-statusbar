"use strict";
/* SnowFX 5.2 R2 · 主控视觉复核（2026-12-25 预览对照）的回归。
 *
 * 对照基线逐张看 25 个场景时抓到、审阅员判为「调优项」的几处真实回退，逐条修掉并在这里钉住：
 *  ① 坡向明暗「走全高」把每个坡段画成一根竖向色柱（丘肩一多就是一排竖褶）——41 的 form 改成只贴雪面、随距顶深度衰减，
 *     着色坡度取 ±slopePx 宽窗；47 的 Canvas 坡向明暗同样只画顶下 fade1 的带。
 *  ② 雪檐生长只从锚下 4 列取雪，成檐一次掏 10px、每拍再掏 1.6px，三秒在坡肩挖出一条沟；沟壁又满足「陡肩」判据，一路成串——
 *     改成迎风宽窗按高度等剖面削（10 的 skimMass），同侧最小间距 34px。
 *  ③ 雪檐块体落地冲击按比例压实，一处落点把丘肩压掉 50–60px（「雪崩起始处一排尖齿」的真正来源）——冲击与落地压坑都设下陷上限；
 *     块体落地摊成 3–5 份。
 *  ④ 雪崩通量只按速度限量，落差 0.1px 的两列之间也整份搬运，洼地里来回晃——加落差闸；单步占比封顶；流入按接收列密度落。
 *  ⑤ 雪檐画法：旧写法是一枚半透明灰蓝扁豆、断裂后块体不画（浮在空中的纸片）——重画成翻卷雪舌＋在途块体。
 *  ⑥ 一维轮廓的贡献点标记不逐帧清零（RV-PERF 缺陷 1，回归在 perf-contract）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const fxs = require("./helpers/snowfx-scene-fixture.cjs");

function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function loadPhys(exported) {
  const PHYS = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "22-mpm-history", "23-patch-finalize", "24-mpm-auto-mode",
    "28-cornice", "29-avalanche", "30-plow-dynamics", "31-mouse-snow", "39-snow-display", "43-decor-layout", "46-snow-material", "47-snow-paint-canvas", "48-render-report"];
  return new Function("ZU_TOKENS", '"use strict";\n' + PHYS.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(pack.PACK_TOKENS);
}
const zig = (h, a, b) => { let s = 0, n = 0; for (let i = a + 1; i < b; i++) { s += Math.abs(h[i] - (h[i - 1] + h[i + 1]) / 2); n++; } return n ? s / n : 0; };

/* ── ① 材质／GLSL：坡向明暗随深度衰减、宽窗坡度、占位符全替换 ── */
test("坡向明暗只贴雪面：GLSL 两套文本里 form 项乘 formW（随距顶深度衰减），占位符全部解析，两表键齐", () => {
  const core = new Function("ZU_TOKENS", '"use strict";\n' + ["39-snow-display", "41-scene-pile-mesh"].map((n) => pack.fragmentSource(n)).join("\n") +
    "\nreturn { RAX_SNOW_MESH_FRAG_BODY: RAX_SNOW_MESH_FRAG_BODY, raxSnowGlslVariant: raxSnowGlslVariant, raxSnowMatValue: raxSnowMatValue, FALLBACK: RAX_SNOW_MAT_FALLBACK };")(pack.PACK_TOKENS);
  const with46 = new Function("ZU_TOKENS", '"use strict";\n' + ["39-snow-display", "46-snow-material", "41-scene-pile-mesh"].map((n) => pack.fragmentSource(n)).join("\n") +
    "\nreturn { MAT: RAX_SNOW_MAT, FALLBACK: RAX_SNOW_MAT_FALLBACK, variant: raxSnowGlslVariant };")(pack.PACK_TOKENS);
  const body = core.RAX_SNOW_MESH_FRAG_BODY;
  assert.ok(/float formW = faceW \* \(1\.0 - smoothstep\(@M_FORM_FADE0@, @M_FORM_FADE1@, distTop\)\);/.test(body), "formW＝厚度门 × 距顶深度的衰减");
  assert.ok(/light \*= @M_FORM_LIGHT_LO@ \+ @M_FORM_LIGHT_GAIN@ \* facing;/.test(body), "受光／背光先按 facing 乘在 light 上");
  /* SnowFX 5.2 R3：坡向明暗整体经 formW 深度门混回漫射光（深处归 1）——仍是「只贴雪面、不再全高」，且混合比取自 46 的 form.depthMix */
  assert.ok(/light = mix\(1\.0, light \+ @M_CURV_LIGHT@ \* convex, @M_FORM_DEPTH_MIX@ \* formW\);/.test(body), "受光项整体按 formW 深度门混回漫射光（不再全高）");
  assert.ok(body.indexOf("float convex = smoothstep(0.04, 0.5, -vCurv);") < body.indexOf("light = mix(1.0, light + @M_CURV_LIGHT@ * convex,"), "convex 先声明后使用（ES100／ES300 都能编译）");
  assert.ok(/\(1\.0 - facing\) \* @M_FORM_TINT@ \* formW\);/.test(body) && !/\* faceW\);/.test(body), "背光冷灰同样只贴雪面");
  for (const es300 of [true, false]) {
    const v = core.raxSnowGlslVariant(es300, true);
    assert.ok(!/@M_[A-Z0-9_]+@/.test(v.fragment), (es300 ? "ES300" : "ES100") + " 没有未解析的材质占位符");
    assert.ok(/smoothstep\(6\.0000, 26\.0000, distTop\)/.test(v.fragment), (es300 ? "ES300" : "ES100") + " 衰减带取自 46 的 form.fade0／fade1");
  }
  for (const tbl of [with46.MAT, with46.FALLBACK, core.FALLBACK]) {
    assert.deepEqual([tbl.form.fade0, tbl.form.fade1, tbl.form.slopePx], [6, 26, 14], "form 的衰减带与宽窗半径（两表同值）");
    assert.ok(tbl.form.fade1 > tbl.form.fade0 && tbl.form.fade0 > 0 && tbl.form.slopePx > 0, "衰减带与宽窗半径为正");
  }
});

/* ── ① Canvas2D：坡向明暗只画顶下 fade1 的带，不再刷到承载线 ── */
test("Canvas2D 坡向明暗只贴雪面：受光／背光多边形的竖向跨度 ≤ fade1（旧写法一路刷到承载线）", () => {
  const api = loadPhys(["raxSnowPaintPilesCanvas", "RAX_SNOW_MAT"]);
  const n = 120, edges = [], heights = [];
  for (let i = 0; i < n; i++) { edges.push([i * 3, i * 3 + 3]); heights.push(i < 20 || i > 100 ? 0 : 60 * Math.sin(Math.PI * (i - 20) / 81)); }
  const pile = { id: "G", epoch: 1, paneKey: "P", kind: "floor", role: "ground", x0: 0, x1: 360, top: 140, baseY: 200, binWidth: 3, binEdges: edges, heights, density: null,
    baseProfile: null, capProfile: heights.map(() => 160), raised: null, maxDepth: 44, supportSpan: { left: 3, right: 357 }, occluders: [] };
  const rec = fxs.recorder();
  api.raxSnowPaintPilesCanvas(rec.ctx, [pile], false, { edgePx: 1.2, edgeStrength: 0.5, thinAlpha: 0.6, glow: 0.4 });
  const F1 = api.RAX_SNOW_MAT.form.fade1;
  /* 受光条＝纯白填充（shadeLight）；旧写法它的下沿在承载线，跨度≈整根柱高（这里 50px+） */
  const lit = rec.fills.filter((f) => f.style === "rgb(255,255,255)" && f.path.length >= 4);
  assert.ok(lit.length >= 1, "有受光条");
  for (const f of lit) {
    /* 多边形：前半圈是各列的雪面顶点，后半圈是同列的带上沿（逆序回走）——逐列比「同一 x 的下沿−上沿」 */
    const pts = f.path.filter((p) => p[0] === "m" || p[0] === "l").map((p) => [p[1], p[2]]);
    const half = pts.length >> 1;
    assert.equal(pts.length, half * 2, "上下两圈点数相同");
    for (let k = 0; k < half; k++) {
      const top = pts[k], bot = pts[pts.length - 1 - k];
      assert.ok(Math.abs(top[0] - bot[0]) < 1e-6, "同一列上下配对");
      assert.ok(bot[1] - top[1] <= F1 + 0.6, "第 " + k + " 列受光条厚 " + (bot[1] - top[1]).toFixed(1) + "px ≤ fade1=" + F1 + "（只贴雪面）");
    }
  }
  assert.equal(rec.ctx.globalAlpha, 1, "画完 globalAlpha 复位");
});

/* ── ② 雪檐生长不挖沟：宽窗风蚀后坡面仍然平滑、没有哪一列被掏空 ── */
test("雪檐生长取雪不挖沟：迎风宽窗按高度等剖面削——成檐并生长近 1 秒（首次断裂前），取雪窗内列间锯齿 <0.35px、单列失雪不超过窗均的 3 倍", () => {
  const api = loadPhys(["zuSnowCreatePile", "raxSnowCorniceCreate"]);
  const n = 100, plateau = 60;
  const pile = api.zuSnowCreatePile({ id: "G", epoch: 0, x0: 0, x1: 300, top: 0, baseY: 200, legal: true, kind: "floor", role: "ground" }, 120, 60, true);
  const view = pile.view(), targets = new Float64Array(view.count);
  const last = Math.floor(view.count * 0.75);                   /* 平台占左 3/4（x≈225 以右留空）：右端一道陡肩 */
  for (let i = 5; i <= last; i++) targets[i] = plateau;
  assert.ok(pile.shapeDune(targets, true) > 0, "前提：播下一面平台");
  for (let i = 0; i < 40; i++) pile.relax();
  const before = pile.snapshot().heights.slice();
  const co = api.raxSnowCorniceCreate({ rng: lcg(5) });
  const ctx = { time: 0, wind: { x: 90, y: 0 }, tier: 1, piles: [pile], regions: [{ x0: 0, x1: 300 }],
    spawnPowder() {}, depositBelow: () => 0, avalanche() {}, impact() {} };
  const edgeX = (last + 1) * view.binW[0];                 /* 平台右缘（binW 是逐列数组） */
  co.notify("mouse-fast", 0, edgeX - 1.5, 0.3);            /* 在陡肩处唤醒：就地尝试成檐（不靠旋转游标扫到那里） */
  /* 只看第一次断裂之前的 0.9 秒（成檐＋两个生长拍）：断裂后块体落回雪面会留下小雪块（那是 debris，不是取雪口） */
  let steps = 0;
  for (; steps < 54; steps++) { ctx.time += 1 / 60; co.step(1 / 60, ctx); pile.relax();   /* 真实仿真每步都松弛一遍 */
    if (co.list().some((c) => c.state === "detaching" || c.state === "falling" || c.state === "breaking")) break; }
  const list = co.list();
  assert.ok(list.length >= 1 && list[0].mass > 30 && list[0].state === "attached", "前提：雪檐挂着并在生长（质量 " + (list[0] ? list[0].mass.toFixed(1) : "无") + "，" + steps + " 步）");
  const after = pile.snapshot().heights, bw = view.binW[0];
  /* 取雪窗：核心理在锚点迎风侧 0.6R、半径 R＝24px（约 16 列）——窗内各列的失雪量 */
  const anchorX = list[0].x;                               /* 成檐锚点（雪檐自己报的 x） */
  const cx = anchorX - 24 * 0.6, w0 = Math.max(5, Math.floor((cx - 24) / bw)), w1 = Math.min(last - 3, Math.ceil((cx + 24) / bw));   /* 陡肩自身与块体落点不进窗 */
  let sumLoss = 0, maxLoss = 0;
  for (let i = w0; i <= w1; i++) { const d = before[i] - after[i]; sumLoss += d; if (d > maxLoss) maxLoss = d; }
  const cols = w1 - w0 + 1;
  assert.ok(sumLoss > 0.5, "前提：坡面确实被取走了雪（窗内 Σ" + sumLoss.toFixed(1) + "px）");
  assert.ok(maxLoss <= Math.max(1.2, 3 * sumLoss / cols), "没有哪一列被掏空：单列最多掉 " + maxLoss.toFixed(2) + "px（取雪窗 " + cols + " 列平均 " + (sumLoss / cols).toFixed(3) + "px）");
  const wz = Math.floor((cx + 10) / bw);                    /* 锯齿只量取雪口的余弦主体（再往右是陡肩自己的松弛） */
  assert.ok(wz - w0 >= 6, "前提：取雪口主体覆盖 ≥6 列（" + (wz - w0) + "）");
  /* 取雪口是一个光滑的浅盆：二阶差分同号（盆形）、幅度 ≤1px；旧写法（锚下 4 列一刀切）二阶差分在两侧翻号、幅度好几个像素 */
  let maxD2 = 0, flips = 0, prevSign = 0;
  for (let i = w0 + 2; i < wz; i++) {
    const d2 = after[i] - (after[i - 1] + after[i + 1]) / 2, sg = d2 > 0.02 ? 1 : d2 < -0.02 ? -1 : 0;
    if (Math.abs(d2) > maxD2) maxD2 = Math.abs(d2);
    if (sg && prevSign && sg !== prevSign) flips++;
    if (sg) prevSign = sg;
  }
  assert.ok(maxD2 <= 1.0 && flips <= 1, "取雪口是光滑浅盆：二阶差分最大 " + maxD2.toFixed(2) + "px、翻号 " + flips + " 次");
});

/* ── ② 同侧雪檐最小间距 ── */
function fakePile(opt) {
  const o = Object.assign({ x0: 0, x1: 300, n: 100, baseY: 200, role: "ground", top: 0 }, opt);
  const w = (o.x1 - o.x0) / o.n;
  const bins = Array.from({ length: o.n }, (_, i) => ({ left: o.x0 + i * w, right: o.x0 + (i + 1) * w }));
  const h = Float64Array.from(o.heights), cap = Float64Array.from(o.cap || o.heights.map(() => 160)), base = Float64Array.from(o.base || o.heights.map(() => o.baseY));
  const binW = new Float64Array(o.n).fill(w);
  /* 可选的逐列密度（缺省 ρ＝1）；与 10 的适配层同口径：质量按 ρ·列宽 折算、流入按接收列自己的密度落高度。 */
  const rho = o.density ? Float64Array.from(o.density) : null;
  const rhoOf = (i) => (rho && rho[i] > 0 ? rho[i] : 1);
  const view = { id: "f" + o.x0, role: o.role, count: o.n, bins, binW, heights: h, density: rho, cap, base, raised: null, zone: null, x0: o.x0, x1: o.x1, top: o.top, baseY: o.baseY };
  const col = (x) => Math.max(0, Math.min(o.n - 1, Math.floor((x - o.x0) / w)));
  const places = [], log = o.log || null;
  const pile = { view: () => view, colMass: (i) => h[i] * rhoOf(i) * binW[i],
    takeColumns(i0, i1, mass) { i0 = Math.max(0, i0 | 0); i1 = Math.min(o.n, i1 | 0); let avail = 0; for (let i = i0; i < i1; i++) avail += h[i] * binW[i]; if (!(avail > 0) || !(mass > 0)) return 0;
      const frac = Math.min(1, mass / avail); let taken = 0; for (let i = i0; i < i1; i++) { const b = h[i]; h[i] = b - b * frac; taken += (b - h[i]) * binW[i]; } return taken; },
    takeMass(x, radius, mass) { return pile.takeColumns(col(x - radius), col(x + radius) + 1, mass); },
    /* 与 10 的适配层同口径：列间搬运受给出列现有质量与接收列剩余容量（按接收列密度折）限制 */
    shiftMass(i, j, mass) { if (!(mass > 0) || i === j || i < 0 || j < 0 || i >= o.n || j >= o.n) return 0;
      if (log) log.push([i, j, mass]);
      const move = Math.min(mass, h[i] * rhoOf(i) * binW[i], Math.max(0, (cap[j] - h[j]) * rhoOf(j) * binW[j])); if (!(move > 0)) return 0;
      h[i] = Math.max(0, h[i] - move / (rhoOf(i) * binW[i])); h[j] = Math.min(cap[j], h[j] + move / (rhoOf(j) * binW[j])); return move; },
    giveMass(x, mass) { return 0; },
    place(x, mass) { places.push([x, mass]); return 0; },
    markCut() {}, stamp() { return false; }, heights: h };
  return { pile, places };
}
function cornCtx(piles) {
  return { time: 0, wind: { x: 90, y: 0 }, tier: 1, piles, regions: piles.map((p) => ({ x0: p.view().x0, x1: p.view().x1 })),
    spawnPowder() {}, depositBelow: () => 0, avalanche() {}, impact() {} };
}
const xAt = (c) => (c + 0.5) * 3;
test("同侧雪檐最小间距 34px：相隔 27px 的两道陡肩只起一个檐（旧写法 20px 内才算近，两个都起、各挖一沟）", () => {
  const api = loadPhys(["raxSnowCorniceCreate"]);
  /* 两座平台：甲 x 30–135（陡肩在 x=135）、乙 x 150–162（陡肩在 x=162）——两道肩相距 27px */
  const n = 100, heights = new Array(n).fill(0);
  for (let i = 10; i <= 44; i++) heights[i] = 40;
  for (let i = 45; i <= 49; i++) heights[i] = Math.max(0, 40 - 8 * (i - 44));
  for (let i = 50; i <= 53; i++) heights[i] = 40;
  for (let i = 54; i <= 58; i++) heights[i] = Math.max(0, 40 - 8 * (i - 53));
  const { pile } = fakePile({ n, heights });
  const co = api.raxSnowCorniceCreate({ rng: lcg(3) });
  const ctx = cornCtx([pile]);
  co.notify("mouse-fast", 0, xAt(44), 0.3);
  co.notify("mouse-fast", 0, xAt(56), 0.3);            /* 扫描窗从乙平台里起（lo＝50），先撞上乙的陡肩 x=162 */
  for (let i = 0; i < 90; i++) { ctx.time += 1 / 60; co.step(1 / 60, ctx); }
  const xs = co.list().map((c) => c.x).sort((a, b) => a - b);
  assert.ok(xs.length >= 1, "前提：起了檐（" + JSON.stringify(xs.map((x) => Math.round(x))) + "）");
  for (let k = 1; k < xs.length; k++) assert.ok(xs[k] - xs[k - 1] >= 34 - 1e-6, "同侧两条雪檐相距 " + (xs[k] - xs[k - 1]).toFixed(1) + "px ≥ 34px");
});

/* ── ③ 块体落地摊开 ── */
test("雪檐块体落地摊成多份：一块雪分成 ≥3 次 place、请求总量＝块体质量（旧写法一份压在一个落点上）", () => {
  const api = loadPhys(["raxSnowCorniceCreate"]);
  const n = 100, heights = new Array(n).fill(0);
  for (let i = 30; i <= 64; i++) heights[i] = 40;
  for (let i = 65; i <= 70; i++) heights[i] = Math.max(0, 40 - 6.6 * (i - 64));
  const { pile, places } = fakePile({ n, heights });
  const co = api.raxSnowCorniceCreate({ rng: lcg(91) });
  const ctx = cornCtx([pile]);
  co.notify("mouse-fast", 0, xAt(62), 0.3);
  for (let i = 0; i < 12; i++) { ctx.time += 1 / 60; co.step(1 / 60, ctx); }
  const m0 = co.totalMass();
  assert.ok(m0 > 0, "前提：雪檐已形成");
  ctx.wind = null;
  for (let k = 0; k < 3; k++) { co.notify("mouse-fast", 0, xAt(63), 1); for (let i = 0; i < (k ? 2 : 6); i++) { ctx.time += 1 / 60; co.step(1 / 60, ctx); } }
  for (let i = 0; i < 900; i++) { ctx.time += 1 / 60; co.step(1 / 60, ctx); }
  assert.ok(co.totalMass() < 1e-6, "块体全部落地");
  assert.ok(places.length >= 3, "落地经 ≥3 次 place（" + places.length + " 次）");
  assert.ok(Math.abs(places.reduce((s, p) => s + p[1], 0) - m0) <= 1e-6 * Math.max(1, m0), "请求落地的总量＝雪檐质量：" + places.reduce((s, p) => s + p[1], 0).toFixed(3) + " vs " + m0.toFixed(3));
  const xs = places.map((p) => p[0]);
  assert.ok(Math.max(...xs) - Math.min(...xs) > 12, "落点摊开在 ≥12px 上（" + (Math.max(...xs) - Math.min(...xs)).toFixed(1) + "px）");
});

/* ── ③ 落地冲击不挖沟（真实仿真） ── */
test("落地冲击不挖沟：有风暴雪里雪檐成形、断裂、块体落地的全程，地面任何一列单帧下降 ≤18px（旧写法一处落点压掉 60px）", () => {
  const api = loadPhys(["zuSnowCreateSimulation"]);
  const W = 1440, H = 900, TOP = 724, ROUND = { tl: 32, tr: 32, br: 32, bl: 32 }, FLAT = { tl: 0, tr: 0, br: 0, bl: 0 };
  const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
  const SV = { x: 0, y: 0, width: W, height: 872 };
  const surfaces = [
    { id: "card", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 388, x1: 1052, top: TOP, baseY: TOP + 64, legal: true, radii: ROUND, supportSpan: { left: 402, right: 1038 }, occluders: [], allowed: ALLOWED },
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: W, top: 0, baseY: 900, legal: true, radii: FLAT,
      supportSpan: { left: 6, right: W - 6 }, occluders: [{ role: "composer", x: 388, y: TOP, width: 664, height: 872 - TOP - 28 }] }
  ];
  const sim = api.zuSnowCreateSimulation(Object.assign({ width: W, height: H, maxDepth: 44, rng: lcg(520252), snowBody: true, surfaces, snowViewport: SV }));
  sim.configure({ density: 950, flakeSize: 1.65, wind: 0.7, busy: false });
  sim.configurePlow({ autoClear: false, intervalMin: 3, speed: 1, style: "classic" });
  assert.equal(sim.setGeometry(surfaces, { width: W, height: H }, SV), true);
  let prev = sim.snapshot().piles[1].heights.slice(), worst = 0, broke = 0, worstAt = -1;
  for (let f = 0; f < 60 * 20; f++) {
    sim.advance(1 / 60);
    const snap = sim.drawSnapshot(0);
    for (const c of snap.cornices) if (c.region === 1 && (c.state === "falling" || c.state === "breaking")) { if (!(c.__broke)) { broke++; c.__broke = true; } }
    const h = sim.snapshot().piles[1].heights;
    for (let i = 1; i < h.length - 1; i++) { const d = prev[i] - h[i]; if (d > worst) { worst = d; worstAt = f; } }
    prev = h;
  }
  assert.ok(broke >= 1, "前提：20 秒里地面雪檐断裂过（" + broke + " 座）");
  assert.ok(worst <= 18, "单帧单列最大下降 " + worst.toFixed(1) + "px（第 " + worstAt + " 帧）≤ 18px：落地冲击与压坑都有下陷上限");
});

/* ── ④ 雪崩搬运不翻过去 ── */
test("雪崩搬运只抹平不折腾：接管区内相邻列高差的总和每一步都不升（落差闸），雪滑到坡脚堆积、不在平地上来回倒", () => {
  const api = loadPhys(["raxSnowAvalancheCreate"]);
  /* 陡坡接平地：平台 60px → 13 列陡坡降到 15px（每列 3.46px，tan 1.15 超静止角）→ 28 列平地 → 落到 0。
   * 雪顺着陡坡滑到坡脚；坡脚往右的平地也进了接管窗（下坡侧 6 列余量）。 */
  const n = 100, heights = new Array(n).fill(0);
  for (let i = 0; i < n; i++) { if (i >= 20 && i <= 29) heights[i] = 60; else if (i >= 30 && i <= 42) heights[i] = 60 - (60 - 15) * (i - 29) / 13; else if (i >= 43 && i <= 70) heights[i] = 15; }
  const { pile } = fakePile({ n, heights });
  const av = api.raxSnowAvalancheCreate({ rng: lcg(8) });
  const ctx = { time: 0, wind: { x: 0, y: 0 }, tier: 1, piles: [pile], regions: [{ x0: 0, x1: 300 }], spawnPowder() {}, depositBelow: () => 0, avalanche() {}, impact() {} };
  av.notify("plow-dump", 0, 100, 1);
  const tv = (h, lo, hi) => { let s = 0; for (let i = lo; i < hi; i++) s += Math.abs(h[i + 1] - h[i]); return s; };
  let steps = 0, tvUp = 0, sawSlide = false;
  for (let f = 0; f < 150; f++) {
    const list0 = av.list();
    const range = list0.length ? [Math.max(1, Math.round(list0[0].x0 / 3)), Math.min(n - 2, Math.round(list0[0].x1 / 3) - 1)] : null;
    const before = Array.from(pile.heights), tvBefore = range ? tv(before, range[0], range[1]) : 0;
    ctx.time += 1 / 60; av.step(1 / 60, ctx);
    const list = av.list();
    if (!list.length) continue;
    sawSlide = true; steps++;
    /* 搬运只会把坡面抹平：接管区内相邻列高差的总和（总变差）不升——落差 0.1px 的两列之间整份倒来倒去时它会一路涨 */
    if (range && tv(pile.heights, range[0], range[1]) > tvBefore + 1e-6) tvUp++;
  }
  assert.ok(sawSlide, "前提：洼地被接管");
  assert.equal(tvUp, 0, "接管期间每一步总变差都不升（" + steps + " 步里有 " + tvUp + " 步上升）");
  let flatGain = 0; for (let i = 43; i <= 55; i++) flatGain += Math.max(0, pile.heights[i] - 15);
  assert.ok(flatGain >= 6, "雪确实滑到了坡脚、摊在平地上（平地各列合计抬高 " + flatGain.toFixed(1) + "px·列）");
  assert.ok(pile.heights[29] < 60 - 1, "坡顶缘列（陡坡第一列的上邻）被削低（" + pile.heights[29].toFixed(1) + "px）：搬运真的发生了");
});

/* ── ④ 终审补钉：单步通量封顶 35%（此前封顶值没有任何用例钉住，0.35 改 1.0 全绿） ── */
test("雪崩单步通量封顶 35%：每一次列间搬运请求都 ≤ 给出列快照质量的 35%，且速度闸起作用的那几步恰好顶在封顶上（调大封顶会变红）；两个流向都是", () => {
  const api = loadPhys(["raxSnowAvalancheCreate"]);
  const n = 100, dt = 0.08;                 /* 一拍 80ms：滑速 60px/s 时一步越过 1.6 个列宽，封顶是实际生效的那道闸 */
  for (const mirror of [false, true]) {
    const tag = mirror ? "镜像 " : "", heights = new Array(n).fill(0), log = [];
    for (let i = 20; i <= 29; i++) heights[i] = 60;      /* 平台 60px */
    for (let i = 30; i <= 42; i++) heights[i] = 5;       /* 陡坎下 13 列平地 */
    const hh = mirror ? heights.slice().reverse() : heights;
    const { pile } = fakePile({ n, heights: hh, log });
    const av = api.raxSnowAvalancheCreate({ rng: lcg(8) });
    const ctx = { time: 0, wind: { x: 0, y: 0 }, tier: 1, piles: [pile], regions: [{ x0: 0, x1: 300 }], spawnPowder() {}, depositBelow: () => 0, avalanche() {}, impact() {} };
    av.notify("plow-dump", 0, (mirror ? n - 30 : 30) * 3, 1);
    let atCap = 0, requests = 0;
    for (let f = 0; f < 12; f++) {
      const before = Array.from(pile.heights);
      log.length = 0;
      ctx.time += dt; av.step(dt, ctx);
      for (const [i, , mass] of log) {
        requests++;
        assert.ok(mass <= before[i] * 3 * 0.35 + 1e-9, tag + "第 " + f + " 步第 " + i + " 列请求搬 " + mass.toFixed(2) + " ≤ 快照质量 " + (before[i] * 3).toFixed(1) + " 的 35%");
        if (Math.abs(mass - before[i] * 3 * 0.35) < 1e-6) atCap++;
      }
    }
    assert.ok(requests > 0, tag + "前提：坎缘被接管、有搬运请求");
    assert.ok(atCap >= 1, tag + "有请求恰好顶在 35% 封顶上（" + atCap + " 次）——封顶是实际生效的那道闸，不是永远够不着的摆设");
  }
});

/* ── ④ 终审补钉：落差闸按两侧密度较小者换算 ── */
test("雪崩落差闸看两侧密度：给出列实（ρ 1）、接收列松（ρ 0.3）时接收列一步涨幅不超过落差的一半——坡面只被抹平，接管区里任何一对相邻列都不会翻过去（旧写法只按给出列密度换算，接收列一步涨过给出列）", () => {
  const api = loadPhys(["raxSnowAvalancheCreate"]);
  const n = 100;
  for (const mirror of [false, true]) {
    const tag = mirror ? "镜像 " : "";
    /* 左缘起一面 60px 平台，接 tan≈1.67 的均匀陡坡（每列降 5px，12 列），坡脚平地：坡上段 8 列 ρ 1，
     * 下段 4 列与坡脚是刚卸下的松雪 ρ 0.3。（平台铺到左缘——立起一堵墙的话，唤醒会先被那堵墙抢走。） */
    const heights = new Array(n).fill(0), density = new Array(n).fill(1), log = [];
    for (let i = 0; i <= 19; i++) heights[i] = 60;
    for (let i = 20; i <= 31; i++) heights[i] = 60 - 5 * (i - 20);
    for (let i = 28; i <= 36; i++) density[i] = 0.3;
    const hh = mirror ? heights.slice().reverse() : heights, rr = mirror ? density.slice().reverse() : density;
    const { pile } = fakePile({ n, heights: hh, density: rr, log });
    const at = (c) => (mirror ? n - 1 - c : c);                       /* 原向列号 → 本向列号 */
    const av = api.raxSnowAvalancheCreate({ rng: lcg(11) });
    const ctx = { time: 0, wind: { x: 0, y: 0 }, tier: 1, piles: [pile], regions: [{ x0: 0, x1: 300 }], spawnPowder() {}, depositBelow: () => 0, avalanche() {}, impact() {} };
    av.notify("plow-dump", 0, at(23) * 3 + 1.5, 1);                    /* 坡中段唤醒 */
    const lightMass = () => { let m = 0; for (let c = 28; c <= 36; c++) m += pile.heights[at(c)] * (c <= 36 ? 0.3 : 1) * 3; return m; };
    const light0 = lightMass();
    let steps = 0, inversions = 0, tvUp = 0;
    for (let f = 0; f < 90; f++) {
      const list0 = av.list();
      const lo = list0.length ? Math.max(0, Math.floor(list0[0].x0 / 3)) : 0, hi = list0.length ? Math.min(n - 2, Math.ceil(list0[0].x1 / 3) - 1) : -1;
      const before = Array.from(pile.heights);
      const tv = (h) => { let t = 0; for (let i = lo; i <= hi; i++) t += Math.abs(h[i + 1] - h[i]); return t; };
      const tvB = tv(before);
      log.length = 0;
      ctx.time += 1 / 60; av.step(1 / 60, ctx);
      if (!list0.length) continue;
      steps++;
      if (tv(pile.heights) > tvB + 1e-9) tvUp++;
      /* 每一次搬运请求（给出列 i → 接收列 j）：搬之前给出列不低于接收列，搬完接收列不能高过给出列。 */
      for (const [i, j] of log) {
        if (before[i] >= before[j] && pile.heights[j] > pile.heights[i] + 1e-9) {
          inversions++;
          assert.fail(tag + "第 " + f + " 步 " + i + "→" + j + " 翻过去了：" + before[i].toFixed(2) + "≥" + before[j].toFixed(2) + " → " + pile.heights[i].toFixed(2) + "＜" + pile.heights[j].toFixed(2));
        }
      }
    }
    assert.ok(steps >= 5, tag + "前提：陡坡被接管并推进了若干步（" + steps + " 步）");
    assert.equal(inversions, 0, tag + "接管期间没有哪一对相邻列翻过去");
    assert.equal(tvUp, 0, tag + "接管期间每一步总变差都不升（" + steps + " 步里有 " + tvUp + " 步上升）");
    assert.ok(lightMass() > light0 + 1, tag + "前提：松雪段确实收到了从实雪坡滑下来的雪（" + light0.toFixed(1) + " → " + lightMass().toFixed(1) + "）");
  }
});

/* ── ⑤ 雪檐画法：翻卷雪舌＋在途块体 ── */
test("雪檐画法：挂着的檐是近白檐体＋下缘阴影带＋顶面高光（三笔填充）；断裂下落时改画块体、不再留一枚檐体；两后端同一份几何", () => {
  const api = loadPhys(["raxSnowCorniceDraw", "raxSnowCorniceDrawCanvas"]);
  const mini = () => ({ _s: { fills: [], strokes: [], clears: 0 }, ops: [],
    clear() { this._s.clears++; return this; }, moveTo(x, y) { this.ops.push(["m", x, y]); return this; }, lineTo(x, y) { this.ops.push(["l", x, y]); return this; },
    quadraticCurveTo(cx, cy, x, y) { this.ops.push(["q", cx, cy, x, y]); return this; }, closePath() { this.ops.push(["z"]); return this; },
    fill(o) { this._s.fills.push({ ops: this.ops.slice(), o }); this.ops = []; return this; }, stroke(o) { this._s.strokes.push({ ops: this.ops.slice(), o }); this.ops = []; return this; } });
  const rec = () => { const r = { path: [], fills: [], strokes: [], globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1 }; const ctx = { set globalAlpha(v) { r.globalAlpha = v; }, get globalAlpha() { return r.globalAlpha; },
    set fillStyle(v) { r.fillStyle = v; }, get fillStyle() { return r.fillStyle; }, set strokeStyle(v) { r.strokeStyle = v; }, get strokeStyle() { return r.strokeStyle; },
    beginPath() { r.path = []; }, moveTo(x, y) { r.path.push(["m", x, y]); }, lineTo(x, y) { r.path.push(["l", x, y]); }, quadraticCurveTo(cx, cy, x, y) { r.path.push(["q", cx, cy, x, y]); },
    closePath() { r.path.push(["z"]); }, fill() { r.fills.push({ ops: r.path.slice(), alpha: r.globalAlpha, style: r.fillStyle }); }, stroke() { r.strokes.push({ ops: r.path.slice(), alpha: r.globalAlpha, style: r.strokeStyle }); } };
    return { ctx, r }; };
  const attached = { id: 1, region: 0, x: 100, y: 80, dir: 1, length: 18, thickness: 12, mass: 150, damage: 0, state: "attached", fade: 1, blocks: [] };
  const g1 = mini();
  assert.equal(api.raxSnowCorniceDraw(g1, [attached], { appearance: "dark" }), true);
  assert.equal(g1._s.fills.length, 3, "檐体＋下缘阴影带＋顶面高光");
  assert.ok(g1._s.fills[0].o.alpha >= 0.95 && g1._s.fills[0].o.color > 0xd00000, "檐体近白不透明（旧写法是半透明灰蓝扁豆）：" + g1._s.fills[0].o.color.toString(16));
  const falling = { id: 2, region: 0, x: 100, y: 80, dir: 1, length: 18, thickness: 12, mass: 0, damage: 1, state: "falling", fade: 1,
    blocks: [{ x: 118, y: 84, r: 3.2, rot: 0.4, mass: 60, landed: false }, { x: 126, y: 82, r: 2.6, rot: -0.3, mass: 50, landed: false }] };
  const g2 = mini(), c2 = rec();
  assert.equal(api.raxSnowCorniceDraw(g2, [falling], { appearance: "dark" }), true);
  assert.equal(api.raxSnowCorniceDrawCanvas(c2.ctx, [falling], { light: false }), true);
  assert.equal(g2._s.fills.length, 4, "两块在途块体：整块＋背光下半面各一笔；没有残留的檐体");
  const flat = (arr) => arr.map((f) => JSON.stringify(f.ops)).join("|");
  assert.equal(flat(c2.r.fills), flat(g2._s.fills), "两后端路径顶点一致");
  for (const f of g2._s.fills) assert.ok(f.ops.some((o) => o[0] === "l") && !f.ops.some((o) => o[0] === "q"), "块体是直线边的不规则雪块（不是曲线扁豆）");
});

/* ── ④ 雪崩流入按接收列密度落（10 的 shiftMass）：压实列接到滑动雪时不按 ρ=1 膨胀 ── */
test("雪崩流入按接收列密度落：接收列密度不变、两侧质量等量增减（旧写法以 ρ=1 落地再混合，接收列一步涨三倍高度）", () => {
  const api = loadPhys(["zuSnowCreatePile"]);
  const pile = api.zuSnowCreatePile({ id: "G", epoch: 0, x0: 0, x1: 300, top: 0, baseY: 200, legal: true, kind: "floor", role: "ground" }, 120, 60, true);
  const view = pile.view(), targets = new Float64Array(view.count).fill(40);
  assert.ok(pile.shapeDune(targets, true) > 0, "前提：播下 40px 平台");
  const bw = view.binW[0], xj = 30 * bw + bw / 2;
  assert.ok(pile.stamp(xj, bw * 0.9, 1, 30), "前提：把第 30 列压实（密度上去、高度下来）");
  const s0 = pile.snapshot(), j = 30, i = 29;
  assert.ok(s0.density[j] > s0.density[i] + 0.3, "前提：接收列密度明显高于给出列（" + s0.density[j].toFixed(2) + " vs " + s0.density[i].toFixed(2) + "）");
  const mass = (k) => s0.heights[k] * s0.density[k] * bw;
  const before = { mi: mass(i), mj: mass(j) }, moved = pile.shiftMass(i, j, 6);
  assert.ok(moved > 0.5, "前提：搬动了质量（" + moved.toFixed(2) + "）");
  const s1 = pile.snapshot(), after = { mi: s1.heights[i] * s1.density[i] * bw, mj: s1.heights[j] * s1.density[j] * bw };
  assert.ok(Math.abs((before.mi - after.mi) - (after.mj - before.mj)) <= 1e-9 * before.mi, "两侧质量等量增减");
  assert.ok(Math.abs(s1.density[j] - s0.density[j]) <= 1e-9, "接收列密度不变（滑动雪成块平移，不在接收列里膨胀）：" + s0.density[j].toFixed(3) + " → " + s1.density[j].toFixed(3));
  const dhJ = s1.heights[j] - s0.heights[j], dhI = s0.heights[i] - s1.heights[i];
  assert.ok(dhJ <= dhI * 1.05 + 1e-9, "接收列的涨幅不超过给出列的降幅（" + dhJ.toFixed(2) + " vs " + dhI.toFixed(2) + "px）——坡面不会被搬运本身挤出鼓包");
});

/* ── ② 终审补钉：skimMass 在非均匀密度上按同一条轮廓降高 ── */
test("skimMass 按高度等剖面削：压实列（ρ 2.5）与松列降同一条轮廓——逐列降幅是「全松雪同一调用」的降幅乘同一个系数（与密度无关），取走质量逐列按 ρ·列宽折算、密度不变；同一夹具下按质量分的 takeMass 让压实列掉得比松邻列还少", () => {
  const api = loadPhys(["zuSnowCreatePile"]);
  const mk = (stamped) => {
    const pile = api.zuSnowCreatePile({ id: "G", epoch: 0, x0: 0, x1: 300, top: 0, baseY: 200, legal: true, kind: "floor", role: "ground" }, 120, 60, true);
    const view = pile.view(), targets = new Float64Array(view.count).fill(40);
    assert.ok(pile.shapeDune(targets, true) > 0, "前提：播下 40px 平台");
    const bw = view.binW[0];
    if (stamped) for (const c of [41, 44, 47]) assert.ok(pile.stamp(c * bw + bw / 2, bw * 0.9, 1, 30), "前提：压实第 " + c + " 列");
    return { pile, bw };
  };
  const R = 12, cx = 44 * 5 + 2.5, MASS = 60;
  const drops = (env, fn) => { const b = env.pile.snapshot(), got = fn(env.pile), a = env.pile.snapshot();
    return { got, d: Array.from(b.heights, (h, i) => h - a.heights[i]), rho0: Array.from(b.density), rho1: Array.from(a.density) }; };
  const ref = drops(mk(false), (p) => p.skimMass(cx, R, MASS));          /* 全松雪的参照：同一次调用的逐列降幅 */
  const got = drops(mk(true), (p) => p.skimMass(cx, R, MASS));
  assert.ok(Math.abs(ref.got - MASS) < 1e-9 && Math.abs(got.got - MASS) < 1e-9, "两次都取足了 " + MASS + "（" + ref.got.toFixed(3) + "／" + got.got.toFixed(3) + "）");
  const inWin = ref.d.map((d, i) => (d > 1e-9 ? i : -1)).filter((i) => i >= 0);
  assert.ok(inWin.includes(44) && inWin.length >= 5, "前提：取雪窗覆盖压实列 " + 44 + " 与两侧松列（窗内 " + inWin.length + " 列）");
  assert.ok(got.rho0[44] > got.rho0[43] + 1, "前提：第 44 列比邻列实得多（ρ " + got.rho0[44].toFixed(2) + " vs " + got.rho0[43].toFixed(2) + "）");
  /* 等高度剖面：降幅与密度无关，所以相对全松雪参照只差一个公共系数（需求质量相同、窗更「重」，系数 <1）。 */
  const k = got.d[44] / ref.d[44];
  for (const i of inWin) assert.ok(Math.abs(got.d[i] - ref.d[i] * k) <= 1e-9 * Math.max(1, ref.d[i]), "第 " + i + " 列（ρ " + got.rho0[i].toFixed(1) + "）降幅 " + got.d[i].toFixed(4) + " ＝ 参照 " + ref.d[i].toFixed(4) + " × " + k.toFixed(4));
  assert.ok(k > 0 && k < 1 - 1e-6, "公共系数在 (0,1)：" + k.toFixed(4));
  let ledger = 0; for (const i of inWin) ledger += got.d[i] * got.rho0[i] * 5;
  assert.ok(Math.abs(ledger - got.got) <= 1e-9 * got.got, "取走的质量逐列按 ρ·列宽 折算：" + ledger.toFixed(4) + " vs " + got.got.toFixed(4));
  assert.deepEqual(got.rho1, got.rho0, "取雪不改密度");
  /* 对照：同一夹具交给按质量分的 takeMass——实列分到的质量一样多，降幅只有松列的四成（坡面被削出锯齿）。 */
  const tm = drops(mk(true), (p) => p.takeMass(cx, R, MASS));
  assert.ok(Math.abs(tm.got - MASS) < 1e-9, "takeMass 也取足 " + MASS);
  /* 窗内第 44 列的核权重是邻列 43 的 1.59 倍：skimMass 的降幅同比（1.59）；takeMass 实列再除以 ρ 比 2.5（0.64）——比松邻列掉得还少。 */
  const ratioSkim = got.d[44] / got.d[43], ratioTake = tm.d[44] / tm.d[43];
  assert.ok(ratioSkim > 1.4 && ratioTake < 0.75, "两种取法的剖面不同：skimMass 实列／松邻列降幅比 " + ratioSkim.toFixed(2) + "（随核权重），takeMass " + ratioTake.toFixed(2) + "（压实列反而掉得少）");
});

/* ── ④ 终审补钉：shiftMass 的接收列容量钳（此前没有用例钉住，去掉容量钳全绿） ── */
test("shiftMass 受接收列剩余容量限制：要把给出列的雪整列搬过去时，接收列只收进剩余容量 (cap−h)·ρ·列宽 那么多、恰好停在上限，给出列少掉的与它收进的等量；装满后再搬返回 0", () => {
  const api = loadPhys(["zuSnowCreatePile"]);
  const pile = api.zuSnowCreatePile({ id: "G", epoch: 0, x0: 0, x1: 300, top: 0, baseY: 200, legal: true, kind: "floor", role: "ground" }, 30, 60, true);   /* 最大积雪 30px */
  const view = pile.view(), targets = new Float64Array(view.count).fill(20);
  targets[30] = 27.5;                                                   /* 接收列起得比邻居高（成丘） */
  assert.ok(pile.shapeDune(targets, true) > 0, "前提：播下平台");
  let s = pile.snapshot();
  const bw = view.binW[0], cap = s.capProfile[30], h0 = s.heights[30];   /* 上限在成丘后读（丘会把自己的上限抬高） */
  assert.ok(h0 > 20 && cap > h0 + 1, "前提：接收列 " + h0 + "px，上限 " + cap + "px——还有余量、但装不下一整列");
  const mass = (k) => s.heights[k] * s.density[k] * bw;
  const bi = mass(29), bj = mass(30), room = (cap - h0) * s.density[30] * bw;
  assert.ok(bi > room * 1.5, "前提：给出列的雪（" + bi.toFixed(2) + "）远多于接收列的剩余容量（" + room.toFixed(3) + "）");
  const moved = pile.shiftMass(29, 30, bi);                             /* 请求搬走给出列的全部 */
  s = pile.snapshot();
  assert.ok(s.heights[29] > 0, "前提：给出列还有雪（" + s.heights[29].toFixed(2) + "px）——是接收列装不下，不是给出列没雪");
  assert.ok(Math.abs(moved - room) <= 1e-9, "只搬进剩余容量那么多：" + moved.toFixed(4) + "（请求 " + bi.toFixed(1) + "，容量 " + room.toFixed(4) + "）");
  assert.ok(Math.abs(s.heights[30] - cap) <= 1e-9, "接收列恰好停在上限：" + s.heights[30].toFixed(4) + "px（cap " + cap + "）");
  const ai = s.heights[29] * s.density[29] * bw, aj = s.heights[30] * s.density[30] * bw;
  assert.ok(Math.abs((bi - ai) - (aj - bj)) <= 1e-9 * bi, "两侧质量等量增减：" + (bi - ai).toFixed(4) + " vs " + (aj - bj).toFixed(4));
  assert.equal(pile.shiftMass(29, 30, 10), 0, "接收列已满：再搬返回 0、不改动任何一侧");
  const s2 = pile.snapshot();
  assert.equal(s2.heights[30], s.heights[30], "接收列没有越过上限");
  assert.equal(s2.heights[29], s.heights[29], "给出列没有白白流失");
});
