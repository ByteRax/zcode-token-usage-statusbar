'use strict';
/* SnowFX 5.2 R4.1 · P2-01：Canvas2D 坡向明暗的预算在空间上公平分配（47 正式路径与 11 内联路径共用 39 的 raxSnowFormPlanSegment）。
 *
 * 历史缺陷：预算（22 连段／110 出笔）按从左到右的遍历顺序消耗——坡段一多，左边的坡段带齐 5 带、右边整片没有坡向明暗；
 * 预算将尽时 raxSnowPaintFormBands 从深带到浅带画，被截掉的是最后画的浅带（权重最强的顶带）。
 * 这里钉住 17 个固定场景（15 个固定雪形＋预算紧张、厚薄细碎交替两个场景）下的规划明细（39 的 raxSnowFormPlanStats：候选数、进规划数、出笔数、各空间分区覆盖率、贡献总量与保留量、
 * 顶部光照保留率、丢弃面积、CPU 耗时——每个场景写进诊断行），并要求：
 *   · 出笔数 ≤110（坡向）且整段 ≤161，规划的出笔数＝实际出笔数（预算不会被半路截断）；
 *   · 进规划的每个连段都有顶带（第 1 档起），预算不紧时都是第 5 档（与 R4 画法逐笔相同）；
 *   · 有候选的分区都有坡向明暗（保底前 3 个候选），左右镜像的雪面得到镜像的分配（按空间分区比贡献覆盖率，不比较方向光造成的真实明暗差）；
 *   · 两条路径的预算规则同源：同一雪面下预算不紧时出笔数相同（都满档），饱和时都用满预算。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const fxs = require("./helpers/snowfx-scene-fixture.cjs");

const TOKENS = pack.PACK_TOKENS;
function load(names, exported, extra) {
  const keys = Object.keys(extra || {});
  return new Function(...keys, '"use strict";\n' + names.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};" )(...keys.map((k) => (extra || {})[k]));
}
const PROD = ["39-snow-display", "46-snow-material", "47-snow-paint-canvas"];
const INLINE = ["02-core", "10-snow-physics", "39-snow-display", "11-render"];
const LOOK = { edgePx: 1.25, edgeStrength: 0.55, thinAlpha: 0.55, glow: 0.7 };
const g = (x, c, s) => Math.exp(-0.5 * ((x - c) / s) ** 2);
/* 三角波：period px 一个周期（上坡＋下坡两个坡段）。 */
const tri = (x, period) => { const p = ((x % period) + period) % period; return p < period / 2 ? p / (period / 2) : 2 - p / (period / 2); };
const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const mirror = (fn, w) => (x) => fn(w - x);
/* 17 个固定场景：n 列、列宽 3px。fn 是 x（列中心）→ 厚度。 */
const W600 = 1800, W1200 = 3600;
const dense = (x) => 50 + 8 * Math.sin(x / 7) + 6 * Math.sin(x / 23) + 4 * Math.sin(x / 3.1);
const bigDune = (x) => 20 + 80 * g(x, 1350, 150);
const denseLeft = (x) => (x < 900 ? dense(x) : bigDune(x));
const ridgeField = (x) => 30 + 8 * Math.abs(Math.sin(x / 11)) + 5 * Math.sin(x / 29);
const peakRidges = (x) => Math.max(ridgeField(x), 30 + 95 * g(x, 900, 120));
const trench = (x) => 50 - 40 * smooth(760, 775, x) * (1 - smooth(825, 840, x));
/* 16 预算紧张：左半 30px 周期、幅度 50 的陡锯齿（每段 15 列、坡陡→边际贡献高，4 个分区的顶带就远超预算），右半同周期、幅度 6 的缓波
 * （边际贡献低）。没有保底时贪心把预算全花在左半，右半后两个分区一个候选都进不了规划（R4.1 收口审查的变异存活：把保底关掉，
 * 15 个固定场景的规划逐项不变——它们都撑不爆预算）。 */
const tightBudget = (x) => (x < W600 / 2 ? 40 + 50 * tri(x, 30) : 40 + 6 * tri(x, 30));
/* 17 厚薄细碎交替：12px 周期、3–11px 的细碎起伏跨过 7px 的厚薄分界。顶带出笔数按「厚／薄子段」计，这种雪面把单个候选的成本推到最高——
 * 用它钉住「单个候选的顶带成本只有几笔（≤8）」：保底阶段的可负担闸门因此是防御性的（半预算 55 远大于任何候选的成本）。 */
const rippled = (x) => 6.5 + 4 * Math.cos(2 * Math.PI * x / 12);
const SCENARIOS = [
  { name: "01 完全平坦雪面", n: 600, fn: () => 40 },
  { name: "02 单个大型雪丘", n: 200, fn: (x) => 20 + 70 * g(x, 300, 110) },
  { name: "03 左右两个对称雪丘", n: 600, fn: (x) => 30 + 45 * g(x, 600, 160) + 45 * g(x, 1200, 160) },
  { name: "04 左密右疏雪面", n: 600, fn: denseLeft },
  { name: "05 左疏右密雪面", n: 600, fn: mirror(denseLeft, W600) },
  { name: "06 高频锯齿状雪面", n: 600, fn: (x) => 40 + 10 * Math.sin(x / 9) + 4 * Math.sin(x / 37) },
  { name: "07 600 列极端轮廓", n: 600, fn: (x) => 9 + 5 * Math.sin(x / 9) + 2 * Math.sin(x / 61) },
  { name: "08 22 个有效坡段", n: 600, fn: (x) => 60 + 15 * tri(x, W600 / 11) },
  { name: "09 23 个有效坡段", n: 600, fn: (x) => 60 + 15 * tri(x + 20, W600 / 11.5) },
  { name: "10 50 个有效坡段", n: 600, fn: (x) => 60 + 15 * tri(x, W600 / 25) },
  { name: "11 100 个有效坡段", n: 1200, fn: (x) => 60 + 15 * tri(x, W1200 / 50) },
  { name: "12 高度变化超过 80px 的雪丘", n: 200, fn: (x) => 20 + 100 * g(x, 300, 110) },
  { name: "13 薄雪与厚雪混合", n: 600, fn: (x) => (x < 600 ? 1.2 + 0.3 * Math.sin(x / 30) : x < 1200 ? 40 + 10 * Math.sin(x / 40) : 45) },
  { name: "14 铲雪车形成的沟槽", n: 600, fn: trench },
  { name: "15 大型主峰与大量小型雪脊共存", n: 600, fn: peakRidges },
  { name: "16 预算紧张：左半陡锯齿、右半缓波", n: 600, fn: tightBudget },
  { name: "17 厚薄细碎交替（跨 7px 分界）", n: 600, fn: rippled },
];
function pileOf(fn, n, baseY, extra) {
  const heights = [], edges = [];
  for (let i = 0; i < n; i++) { edges.push([i * 3, i * 3 + 3]); heights.push(fn(i * 3 + 1.5)); }
  return Object.assign({ id: "G", epoch: 1, paneKey: "P", kind: "ledge", role: "composer", x0: 0, x1: n * 3, top: baseY - 400, baseY, binWidth: 3, binEdges: edges, heights, density: null,
    baseProfile: null, capProfile: heights.map((h) => Math.max(h, 400)), raised: null, maxDepth: 400, supportSpan: { left: 3, right: n * 3 - 3 }, occluders: [] }, extra || {});
}
const prod = load(PROD, ["raxSnowPaintPilesCanvas", "raxSnowFormPlanStats", "raxSnowFormLevelTable", "raxSnowFormBands", "RAX_SNOW_MAT", "RAX_SNOW_FORM_FILLS", "RAX_SNOW_FORM_PARTS", "RAX_SNOW_FORM_SLOTS", "RAX_SNOW_FORM_MIN_PER_PART", "RAX_SNOW_FORM_PLAN"]);
const inline = load(INLINE, ["zuThemePaintSnow", "raxSnowFormPlanStats"], { ZU_TOKENS: TOKENS, ZU_DEBUG: [] });
const FILLS = prod.RAX_SNOW_FORM_FILLS, PARTS = prod.RAX_SNOW_FORM_PARTS;
/* 47 生产路径画一遍，返回规划明细（深拷贝）与整段填充数。 */
function paintProd(s, fn) {
  const rec = fxs.recorder();
  prod.raxSnowPaintPilesCanvas(rec.ctx, [pileOf(fn || s.fn, s.n, 400)], false, LOOK);
  return Object.assign(JSON.parse(JSON.stringify(prod.raxSnowFormPlanStats())), { totalFills: rec.fills.length });
}
function paintInline(s, fn) {
  const rec = fxs.recorder();
  inline.zuThemePaintSnow(rec.ctx, { piles: [pileOf(fn || s.fn, s.n, 400)], flakes: [], viewport: { height: 800 } }, false);
  return Object.assign(JSON.parse(JSON.stringify(inline.raxSnowFormPlanStats())), { totalFills: rec.fills.length });
}
const fmt = (m) => `候选 ${m.candidates}（薄雪不出笔 ${m.invisible}、合并掉 ${m.dropped}）→ 进规划 ${m.kept}；坡向出笔 ${m.painted}（规划 ${m.planned}）／整段填充 ${m.totalFills}；` +
  `分区（进规划/候选）${m.partitions.map((p) => p.seen ? p.kept + "/" + p.seen : "-").join(" ")}；分区覆盖率 ${m.partitions.map((p) => p.seen ? p.coverage.toFixed(2) : "-").join(" ")}；贡献保留 ${m.impTotal > 0 ? (m.impKept / m.impTotal).toFixed(3) : "-"}；` +
  `档位 L1..L5=${m.levels.slice(1).join("/")}；丢弃宽 ${m.droppedWidth.toFixed(0)}px；规划+出笔 ${m.ms.toFixed(3)}ms`;
/* 保底数写死 3（规格 §18.3），不引生产常量：常量被改小（或改成 0）时断言必须跟着红，而不是跟着恒真（R4.1 收口审查的变异存活）。 */
const GUARANTEE = 3;
assert.equal(prod.RAX_SNOW_FORM_MIN_PER_PART, GUARANTEE, "生产常量＝规格的保底数 3");
const everyPartitionCovered = (m) => m.partitions.every((p) => p.seen === 0 || p.kept >= Math.min(GUARANTEE, p.seen));   // 没有逃生门：有候选的分区至少保底 min(3, 候选数) 个

for (const s of SCENARIOS) {
  test("Canvas2D 坡向预算（47 生产路径）：" + s.name, (t) => {
    const m = paintProd(s);
    t.diagnostic(fmt(m));
    assert.ok(m.painted <= FILLS, s.name + "：坡向出笔 ≤" + FILLS + "：" + fmt(m));
    assert.equal(m.painted, m.planned, s.name + "：规划的出笔数＝实际出笔数（预算不会被半路截断，截掉的会是浅带）：" + fmt(m));
    assert.ok(m.totalFills <= 161, s.name + "：整段 ≤161 次填充：" + m.totalFills);
    for (const r of m.runs) assert.ok(r.level >= 1 && r.level <= 5, s.name + "：进规划的连段至少带顶带：" + JSON.stringify(r));
    assert.ok(everyPartitionCovered(m), s.name + "：有候选的分区都保底进了前 3 个候选，没有哪片整区失去层次：" + fmt(m));
    if (s.name === "01 完全平坦雪面") { assert.equal(m.candidates, 0, "平雪没有坡向候选"); assert.equal(m.painted, 0); }
    if (s.name === "16 预算紧张：左半陡锯齿、右半缓波") {
      assert.equal(m.painted, FILLS, "预算用满（饱和）");
      for (let p = 0; p < 8; p++) assert.ok(m.partitions[p].seen > 0, "夹具成立：8 个分区都有候选：" + fmt(m));
      /* 右半低贡献：贪心一个都不会多给——恰好是保底数。左右贡献差被夹具调平（比如右半幅度也调到 60）时贪心会多给，这里跟着红。 */
      for (let p = 4; p < 8; p++) assert.equal(m.partitions[p].kept, Math.min(GUARANTEE, m.partitions[p].seen), "右半低贡献分区 " + p + " 恰好保底 3 个（没有被左半的高贡献饿死、贪心也没多给）：" + fmt(m));
    }
    assert.ok(m.runs.every((r) => r.cost >= 1 && r.cost <= 8), s.name + "：单个候选的顶带成本只有几笔（≤8）——保底的可负担闸门是防御性的：" + fmt(m));
    if (s.name === "17 厚薄细碎交替（跨 7px 分界）") {
      assert.ok(m.candidates >= 4 && Math.max(...m.runs.map((r) => r.cost)) >= 3, "夹具成立：细碎交替把单个候选的顶带成本推到 ≥3 笔：" + fmt(m));
    }
    if (s.name === "02 单个大型雪丘" || s.name === "12 高度变化超过 80px 的雪丘") {
      assert.deepEqual(m.levels.slice(1), [0, 0, 0, 0, m.kept], s.name + "：预算不紧，所有连段都是第 5 档（与 R4 画法逐笔相同）：" + fmt(m));
      assert.equal(m.kept, 2, s.name + "：受光坡、背光坡各一个连段");
    }
    if (s.name === "03 左右两个对称雪丘") {
      assert.ok(m.kept >= 4, "两个丘各两个坡段：" + m.kept);
      for (const r of m.runs) {   // 镜像连段的档位一致
        const twin = m.runs.find((q) => q !== r && Math.abs((q.x0 + q.x1) / 2 + (r.x0 + r.x1) / 2 - W600) < 6 && q.sign === -r.sign);
        assert.ok(twin, "每个连段都有镜像连段：" + JSON.stringify(r));
        assert.equal(twin.level, r.level, "镜像连段档位一致：" + JSON.stringify([r, twin]));
      }
    }
    if (s.name === "04 左密右疏雪面" || s.name === "05 左疏右密雪面") {
      const densePart = s.name === "04 左密右疏雪面" ? [0, 1, 2, 3] : [4, 5, 6, 7];
      const duneRuns = m.runs.filter((r) => !densePart.includes(r.part));
      assert.ok(duneRuns.length >= 3, "大丘的坡段进了规划：" + fmt(m));
      assert.ok(duneRuns.every((r) => r.level >= 3), "大丘坡段不被密区的碎坡饿死（档位 ≥3）：" + JSON.stringify(duneRuns) + " " + fmt(m));
      for (const p of densePart) assert.ok(m.partitions[p].kept >= 8, "密区分区 " + p + " 的碎坡大多进了规划：" + fmt(m));
      assert.equal(m.painted, FILLS, "饱和场景把预算用满");
    }
    if (s.name === "05 左疏右密雪面") {   // 与 04 互为镜像：分区覆盖率镜像一致、大丘坡段档位一致
      const o = paintProd(SCENARIOS[3]);
      for (let p = 0; p < PARTS; p++) if (m.partitions[p].seen && o.partitions[PARTS - 1 - p].seen) assert.ok(Math.abs(m.partitions[p].coverage - o.partitions[PARTS - 1 - p].coverage) < 0.03, "分区 " + p + " 的贡献覆盖率与镜像雪面一致：" + fmt(m) + " ⇄ " + fmt(o));
      const big = (x, parts) => x.runs.filter((r) => parts.includes(r.part)).map((r) => r.level).sort();
      assert.deepEqual(big(m, [0, 1, 2, 3]), big(o, [4, 5, 6, 7]), "大丘坡段的档位在镜像雪面上相同");
      for (let lv = 1; lv <= 5; lv++) assert.ok(Math.abs(m.levels[lv] - o.levels[lv]) <= 1, "档位 " + lv + " 的连段数在镜像雪面上相同（列中心采样不严格对称，±1；方向不参与分配）：" + fmt(m) + " ⇄ " + fmt(o));
    }
    if (/个有效坡段/.test(s.name)) {
      const want = Number(/(\d+) 个有效坡段/.exec(s.name)[1]);
      assert.ok(Math.abs(m.candidates - want) <= 1, s.name + "：候选坡段数≈" + want + "：" + fmt(m));
      assert.equal(m.kept, m.candidates - m.dropped, "能出笔的候选全部进规划（不再卡 22 连段）：" + fmt(m));
      assert.ok(m.dropped <= Math.max(0, m.candidates - prod.RAX_SNOW_FORM_SLOTS * PARTS), s.name + "：只有超出候选槽位（96）的那几个被合并掉：" + fmt(m));
      for (let p = 0; p < PARTS; p++) assert.ok(m.partitions[p].coverage > 0.9, "分区 " + p + " 的贡献覆盖 >90%：" + fmt(m));
    }
    if (s.name === "06 高频锯齿状雪面" || s.name === "07 600 列极端轮廓" || s.name === "15 大型主峰与大量小型雪脊共存") {
      assert.equal(m.painted, FILLS, "饱和场景把预算用满：" + fmt(m));
      assert.ok(m.impKept / m.impTotal >= 0.7, "饱和场景仍保留 ≥70% 的候选贡献：" + fmt(m));
      assert.ok(m.levels.slice(2).reduce((a, b) => a + b, 0) > 0, "预算有富余时大坡段升到更深的档：" + fmt(m));
      /* 镜像雪面：分区覆盖率镜像一致（列中心采样不严格对称，给 0.12 的容差），档位分布一致（±2）。 */
      const mir = paintProd(s, mirror(s.fn, s.n * 3));
      t.diagnostic("镜像：" + fmt(mir));
      for (let p = 0; p < PARTS; p++) if (m.partitions[p].seen && mir.partitions[PARTS - 1 - p].seen) assert.ok(Math.abs(m.partitions[p].coverage - mir.partitions[PARTS - 1 - p].coverage) < 0.12, "分区 " + p + " 的贡献覆盖率与镜像雪面相当：" + fmt(m) + " ⇄ " + fmt(mir));
      for (let lv = 1; lv <= 5; lv++) assert.ok(Math.abs(m.levels[lv] - mir.levels[lv]) <= 2, "档位 " + lv + " 的连段数在镜像雪面上相当（±2）：" + fmt(m) + " ⇄ " + fmt(mir));
      if (s.name === "15 大型主峰与大量小型雪脊共存") {
        const peak = m.runs.filter((r) => r.x0 > 540 && r.x1 < 1260 && r.imp > 3000);
        assert.ok(peak.length >= 2 && peak.every((r) => r.level === 5), "主峰坡段满档：" + JSON.stringify(peak) + " " + fmt(m));
      }
    }
    if (s.name === "13 薄雪与厚雪混合") {
      assert.ok(m.runs.every((r) => r.x0 >= 590), "薄雪段（<1.5px）不出坡向明暗：" + fmt(m));
      assert.ok(!m.runs.some((r) => r.x0 > 1200 && r.x1 > 1750), "平的厚雪段没有坡段");
      assert.ok(m.runs.filter((r) => r.x0 >= 590 && r.x1 <= 1210).length >= 6, "厚雪坡段都在：" + fmt(m));
    }
    if (s.name === "14 铲雪车形成的沟槽") {
      const walls = m.runs.filter((r) => r.x0 > 700 && r.x1 < 900);
      assert.equal(walls.length, 2, "沟槽两壁各一个坡段，沟底与沟外平地没有：" + JSON.stringify(m.runs));
      assert.ok(walls.every((r) => r.level === 5), "两壁满档（预算不紧）");
    }
  });
}

test("Canvas2D 坡向预算：两条路径同源——11 内联路径在每个场景下都守同一条预算：≤110、规划＝实际、连段都有顶带；预算不紧时出笔数与 47 相同，饱和时都用满", () => {
  for (const s of SCENARIOS) {
    if (s.name === "01 完全平坦雪面") continue;
    const a = paintProd(s), b = paintInline(s);
    assert.ok(b.painted <= FILLS, s.name + "：内联路径坡向出笔 ≤110：" + fmt(b));
    assert.equal(b.painted, b.planned, s.name + "：内联路径规划的出笔数＝实际出笔数：" + fmt(b));
    assert.ok(b.totalFills <= 161, s.name + "：内联路径整段 ≤161：" + b.totalFills);
    for (const r of b.runs) assert.ok(r.level >= 1, s.name + "：内联路径进规划的连段都有顶带");
    assert.ok(everyPartitionCovered(b), s.name + "：内联路径有候选的分区都有坡向明暗：" + fmt(b));
    if (a.painted === FILLS) assert.equal(b.painted, FILLS, s.name + "：饱和场景两条路径都用满预算：" + fmt(a) + " ⇄ " + fmt(b));
    else if (s.name === "17 厚薄细碎交替（跨 7px 分界）") { /* 12px 周期的细碎起伏在两条路径的坡度定义下连段划分本就不同（47 取宽窗中心差分、
      11 取节点原始坡度，见 47 头注释）；这里只要求各自守预算与保底，不要求连段数相同 */ }
    else {   // 预算不紧：两边都满档；出笔数只差在连段边界移动带来的厚／薄子段切分上
      assert.equal(b.kept, a.kept, s.name + "：预算不紧时两条路径进规划的连段数相同：" + fmt(a) + " ⇄ " + fmt(b));
      assert.deepEqual(b.levels, a.levels, s.name + "：两边都满档：" + fmt(a) + " ⇄ " + fmt(b));
      assert.ok(Math.abs(b.painted - a.painted) <= Math.max(5, a.painted * 0.2), s.name + "：出笔数相当（差在连段边界移动带来的厚／薄子段切分）：" + fmt(a) + " ⇄ " + fmt(b));
    }
  }
});

test("Canvas2D 坡向预算：档表与权重——档位 1–5 的带数 1/2/3/4/5，合并带的权重＝原始 smoothstep 在合并段上的均值（能量守恒），顶带永远在第 1 档且权重 1", () => {
  const mat = prod.RAX_SNOW_MAT, full = prod.raxSnowFormBands(mat), n = full.length / 3, T = prod.raxSnowFormLevelTable(mat);
  assert.equal(n, 5, "完整带表 5 带（顶下 6px 一带、其后每 5px 一带）");
  assert.equal(T.levels[5], full, "第 5 档就是完整带表（同一份数组）");
  const energy = (table) => { let e = 0; for (let i = 0; i < table.length; i += 3) e += table[i + 2] * (table[i + 1] - table[i]); return e; };
  const counts = [];
  for (let lv = 1; lv <= 5; lv++) {
    const t = T.levels[lv], m = t.length / 3;
    counts.push(m);
    assert.equal(t[0], 0); assert.equal(t[2], 1, "第 " + lv + " 档的首带是顶带、权重 1");
    assert.equal(t[1], full[1], "第 " + lv + " 档的顶带止于 fade0");
    const lastEnd = [0, full[1], 16, full[(n - 1) * 3 + 1], full[(n - 1) * 3 + 1], full[(n - 1) * 3 + 1]][lv];
    assert.equal(t[(m - 1) * 3 + 1], lastEnd, "第 " + lv + " 档最深一带的终点（1：6px；2：16px；3–5：fade1）");
    for (let i = 0; i < m; i++) {   // 每一带覆盖完整带表的整几带；权重＝这些带的能量／宽度
      let e = 0;
      for (let k = 0; k < n; k++) if (full[k * 3] >= t[i * 3] - 1e-9 && full[k * 3 + 1] <= t[i * 3 + 1] + 1e-9) e += full[k * 3 + 2] * (full[k * 3 + 1] - full[k * 3]);
      assert.ok(Math.abs(e / (t[i * 3 + 1] - t[i * 3]) - t[i * 3 + 2]) < 1e-9, "档 " + lv + " 第 " + i + " 带权重＝原始 smoothstep 在这段上的均值：" + t[i * 3 + 2]);
    }
    for (let i = 1; i < m; i++) assert.ok(t[i * 3] === t[(i - 1) * 3 + 1] && t[i * 3 + 2] <= t[(i - 1) * 3 + 2] + 1e-12, "档 " + lv + "：带首尾相接、权重自顶向下不增");
    if (lv >= 3) assert.ok(Math.abs(energy(t) - energy(full)) < 1e-9, "档 " + lv + "：能量守恒（合并只是把权重取均值）");
    else assert.ok(energy(t) <= energy(full) + 1e-9, "档 " + lv + "：能量不超过完整带表");
  }
  assert.deepEqual(counts, [1, 2, 3, 4, 5], "档位 1–5 的带数");
  for (let lv = 2; lv <= 5; lv++) assert.ok(T.value[lv] > T.value[lv - 1], "档 " + lv + " 的价值高于前一档（贪心才会升档）：" + T.value[lv].toFixed(4) + " > " + T.value[lv - 1].toFixed(4));
  assert.ok(Math.abs(T.value[1] - 0.55) < 1e-9 && T.value[2] - T.value[1] < T.value[1], "顶带单独占 0.55：单位贡献下「给新坡段补顶带」稳赢「给已有顶带的坡段加深处带」：" + T.value.map((v) => v.toFixed(3)).join(" "));
  assert.equal(T.levels[2][1], 6, "第 2 档：顶带止于 6px"); assert.equal(T.levels[2][4], 16, "第 2 档第二带止于 16px（6–16px）");
  assert.equal(T.levels[3][7], 26, "第 3 档补齐 16–26px");
});

test("Canvas2D 坡向预算：确定性——同一雪面连画两遍，规划逐项相同（帧间不闪）；候选槽位有界（分区×每区槽位）", () => {
  for (const s of [SCENARIOS[4], SCENARIOS[6], SCENARIOS[14]]) {
    const a = paintProd(s), b = paintProd(s);
    delete a.ms; delete b.ms;   // 耗时不算
    assert.deepEqual(a, b, s.name + "：两次规划逐项相同（含出笔顺序与档位）");
    assert.ok(a.kept <= prod.RAX_SNOW_FORM_SLOTS * PARTS, s.name + "：进规划的候选数 ≤ 分区×槽位");
  }
});

test("Canvas2D 坡向预算：极端锯齿雪面（1600 列、24px 周期的三角波、幅度在每个分区内逐个连段抬高＝几百个同向连段且后来的贡献更大）——分区槽位满了以后新候选复用被逐者的下标：stored ≤ 分区×槽位，没有指向越界下标的死槽位，丢弃宽是有限数，规划＝出笔", () => {
  /* R4.1 对抗审查 P2：旧写法被逐一个候选仍 stored++，极端锯齿下 stored 越过 96，越界下标的写入被定型数组静默丢弃、槽位却指向它
   * （实测 stored=132、33 个死槽位、droppedWidth=NaN）。幅度按分区内的位置抬高，保证后来者总是挤掉前面的候选（走驱逐路径，不是直接拒绝）。 */
  const m = paintProd({ fn: (x) => 20 + 90 * ((x % 600) / 600) * (1 - Math.abs(((x / 24) % 2) - 1)), n: 1600 });
  const P = prod.RAX_SNOW_FORM_PLAN, S = prod.RAX_SNOW_FORM_SLOTS, PARTS = prod.RAX_SNOW_FORM_PARTS;
  assert.ok(m.candidates >= 200, "夹具成立：候选数 " + m.candidates + "（远超槽位总数 " + S * PARTS + "）");
  assert.ok(m.dropped > 0, "夹具成立：确实发生了槽位驱逐（合并掉 " + m.dropped + "）");
  assert.ok(P.stored <= S * PARTS, "stored ≤ 分区×槽位：" + P.stored);
  let kept = 0;
  for (let p = 0; p < PARTS; p++) for (let i = 0; i < P.slotN[p]; i++) {
    const idx = P.slot[p * S + i];
    kept++;
    assert.ok(idx >= 0 && idx < P.stored, "分区 " + p + " 槽 " + i + " 指向活着的下标：" + idx + "／" + P.stored);
    assert.ok(Number.isFinite(P.imp[idx]) && P.width[idx] > 0 && P.k1[idx] > P.k0[idx], "活下标的记录完整：" + JSON.stringify([P.k0[idx], P.k1[idx], P.imp[idx], P.width[idx]]));
    assert.ok(P.level[idx] >= 1, "进了规划的候选至少带顶带（死槽位永远置不上档）：" + idx + " 档 " + P.level[idx]);
  }
  assert.equal(kept, m.kept, "槽位数＝进规划数：" + kept + "／" + m.kept);
  assert.equal(m.runs.length, m.kept, "进规划的连段都出现在明细里");
  assert.ok(Number.isFinite(m.droppedWidth) && m.droppedWidth > 0, "丢弃宽是有限数：" + m.droppedWidth);
  assert.equal(m.painted, m.planned, "规划＝出笔：" + m.painted);
  assert.ok(m.painted <= FILLS && m.totalFills <= 161, "坡向出笔 ≤" + FILLS + "、整段 ≤161：" + m.painted + "／" + m.totalFills);
});
