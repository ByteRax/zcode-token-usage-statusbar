"use strict";
/* SnowFX 5.2 R2 · 局部二维密度场（25-snow-density）：MPM 材料点 → 补丁窗口内的 2D 密度场。
 *
 * 只测纯 CPU 分片：投影核（紧支撑二次 B-Spline）、静止密度归一（初始密铺≈1）、域边／铲面补偿、
 * 动量／压实通道、坏视图防御、CPU／GPU 同源一致、档位映射、热路径基准与零分配。
 * 轮廓（Marching Squares）与绘制后端在 theme-snowfx-52r2-contours.test.cjs。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function load(exported, extra) {
  const globals = Object.assign({ ZU_TOKENS: pack.PACK_TOKENS }, extra || {});
  const keys = Object.keys(globals);
  return new Function(...keys, ["25-snow-density"].map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61)) | t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const d = load(["raxSnowDensityFieldCreate", "raxSnowDensityBuild", "raxSnowDensityContours", "raxSnowDensityTier",
  "RAX_SNOW_DENSITY_TIERS", "RAX_SNOW_DENSITY_HI", "RAX_SNOW_DENSITY_MID", "RAX_SNOW_DENSITY_LO",
  "RAX_SNOW_DENSITY_MIN_RING_AREA", "RAX_SNOW_DENSITY_MAX_SOLID_RINGS"]);

/* 一段 24px 厚的实雪（6 列 × 8 层，每点质量 15＝5px×3px 面积×密度 1，与 18 的布点同参数）。 */
function solidBlock(extra) {
  const pos = [], mass = [];
  for (let cx = 10; cx <= 35; cx += 5) for (let i = 0; i < 8; i++) { pos.push(cx, 48.5 - 3 * i); mass.push(15); }
  return Object.assign({ id: 1, epoch: 1, x0: 100, x1: 196, floorY: 200, patchHeight: 50, dir: 1, count: mass.length,
    positions: new Float32Array(pos), masses: new Float32Array(mass), source: "cpu", stepId: 9, gpuGen: -1, bladeX: NaN }, extra || {});
}
function build(patch, quality) {
  const f = d.raxSnowDensityFieldCreate();
  const ok = d.raxSnowDensityBuild(f, patch, quality === undefined ? 1 : quality);
  return { field: f, ok };
}
function densityAt(f, lx, ly) {
  const c = Math.max(0, Math.min(f.cols - 1, Math.round(lx / f.cellW - 0.5)));
  const r = Math.max(0, Math.min(f.rows - 1, Math.round(ly / f.cellH - 0.5)));
  return f.smooth[r * f.cols + c];
}
function fieldSum(f) { let s = 0; for (let i = 0; i < f.cols * f.rows; i++) s += f.density[i] * f.cellW * f.cellH; return s; }
function ringCount(contours, level) { let n = 0; for (let i = 0; i < contours.count; i++) if (contours.rings[i].level === level) n++; return n; }

test("档位映射：quality 0→64×40（点数多→80×48 极端重载）、1→48×32 均衡默认、2→32×20；越界／NaN 回均衡", () => {
  assert.deepEqual(d.RAX_SNOW_DENSITY_TIERS.map((t) => t.cols + "x" + t.rows), ["32x20", "48x32", "64x40", "80x48"], "四档网格");
  assert.equal(d.raxSnowDensityTier(0, 100), 2, "满档 64×40");
  assert.equal(d.raxSnowDensityTier(0, 900), 3, "极端重载（点数多）80×48");
  assert.equal(d.raxSnowDensityTier(1, 1024), 1, "均衡默认 48×32");
  assert.equal(d.raxSnowDensityTier(2, 1024), 0, "低档 32×20");
  assert.equal(d.raxSnowDensityTier(3, 1024), 0, "quality 3 由 26 决定退一维，25 只给最小网格");
  assert.equal(d.raxSnowDensityTier(NaN, 0), 1, "NaN 回均衡");
  assert.equal(d.raxSnowDensityTier(9, 0), 0, "越界钳到最边档");
});

test("单点：一颗松散点不成实体——峰值密度落在松散带、只有低密度小环、contrib 标记该点", () => {
  const { field, ok } = build(solidBlock({ count: 1, positions: new Float32Array([48, 25]), masses: new Float32Array([15]) }));
  assert.ok(ok, "build 成功");
  let peak = 0;
  for (let i = 0; i < field.cols * field.rows; i++) peak = Math.max(peak, field.smooth[i]);
  assert.ok(peak > 0.1 && peak < d.RAX_SNOW_DENSITY_HI, "单点峰值 " + peak.toFixed(2) + " 不成实体（<hi=" + d.RAX_SNOW_DENSITY_HI + "）");
  const c = d.raxSnowDensityContours(field);
  assert.equal(field.solid, false, "没有实体");
  assert.ok(c.count >= 1 && ringCount(c, 2) === 0, "低密度层有小环（≥" + d.RAX_SNOW_DENSITY_MIN_RING_AREA + "px²）、实体层无环：" + c.count);
  assert.equal(field.contrib[0], 1, "这个点进入了最终几何");
});

test("双点与守恒：场内总质量≈材料点质量（核归一化，采样误差 <12%）", () => {
  const patch = solidBlock({ count: 2, positions: new Float32Array([46, 25, 51, 25]), masses: new Float32Array([15, 15]) });
  const { field } = build(patch);
  const sum = fieldSum(field);
  assert.ok(Math.abs(sum - 30) < 30 * 0.12, "总密度×面积 " + sum.toFixed(1) + " ≈ 总质量 30");
  assert.ok(densityAt(field, 48.5, 25) > 0.2, "两点之间被填起来了");
});

test("均匀块：初始密铺状态密度≈1（静止密度归一）、总量守恒、有实体环", () => {
  const patch = solidBlock();
  const { field } = build(patch);
  for (const [lx, ly] of [[15, 40], [22, 40], [30, 33], [22, 46]]) {
    const rho = densityAt(field, lx, ly);
    assert.ok(Math.abs(rho - 1) < 0.22, "内部 (" + lx + "," + ly + ") 密度 " + rho.toFixed(2) + " ≈ 1");
  }
  assert.ok(densityAt(field, 22, 10) < d.RAX_SNOW_DENSITY_LO, "块外的天空没有密度");
  const sum = fieldSum(field), want = 15 * patch.count;
  assert.ok(Math.abs(sum - want) < want * 0.12, "总量守恒：" + sum.toFixed(1) + " ≈ " + want);
  assert.equal(field.solid, true, "实体在");
  const c = d.raxSnowDensityContours(field);
  assert.ok(ringCount(c, 2) >= 1, "实体层有环");
});

test("多个独立雪块：等值线分出多个连通区域（同一 x 下多段雪体）", () => {
  const pos = [], mass = [];
  for (const cx of [14, 48, 82]) for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) { pos.push(cx - 5 + j * 3.4, 44 - i * 3); mass.push(10); }
  const { field } = build(solidBlock({ count: mass.length, positions: new Float32Array(pos), masses: new Float32Array(mass) }));
  const c = d.raxSnowDensityContours(field);
  assert.ok(ringCount(c, 2) >= 3, "实体层 ≥3 条独立轮廓：" + ringCount(c, 2));
});

test("内部孔洞：实体层出外环＋孔环，孔环绕序与外环相反（evenodd 可用）", () => {
  const pos = [], mass = [];
  for (let cx = 8; cx <= 76; cx += 5) for (let i = 0; i < 8; i++) {
    const ly = 48.5 - 3 * i;
    if (cx >= 40 && cx <= 56 && ly >= 34 && ly <= 45) continue;   /* 中间掏一个 16×11 的洞 */
    pos.push(cx, ly); mass.push(15);
  }
  const { field } = build(solidBlock({ count: mass.length, positions: new Float32Array(pos), masses: new Float32Array(mass) }));
  assert.ok(densityAt(field, 48, 40) < d.RAX_SNOW_DENSITY_LO, "洞心是空的");
  const c = d.raxSnowDensityContours(field);
  let outer = 0, hole = 0;
  for (let i = 0; i < c.count; i++) if (c.rings[i].level === 2) { if (c.rings[i].hole) hole++; else outer++; }
  assert.ok(outer >= 1 && hole >= 1, "实体层外环 " + outer + "＋孔环 " + hole);
  const outerWind = c.rings.find((r) => r.level === 2 && !r.hole).wind, holeWind = c.rings.find((r) => r.level === 2 && r.hole).wind;
  assert.ok(outerWind > 0 && holeWind < 0, "外环正绕序、孔环负绕序：" + outerWind.toFixed(1) + "/" + holeWind.toFixed(1));
});

test("边界截断：贴域边的实体按核截断补偿，密度仍≈1、轮廓沿域边闭合", () => {
  const pos = [], mass = [];
  for (let cx = 2; cx <= 30; cx += 5) for (let i = 0; i < 8; i++) { pos.push(cx, 48.5 - 3 * i); mass.push(15); }
  const { field } = build(solidBlock({ count: mass.length, positions: new Float32Array(pos), masses: new Float32Array(mass) }));
  assert.ok(densityAt(field, 2, 40) > 0.72, "左缘格密度 " + densityAt(field, 2, 40).toFixed(2) + "（未补偿会掉到 ~0.6）");
  const c = d.raxSnowDensityContours(field);
  let minX = Infinity;
  for (let i = 0; i < c.count; i++) for (let k = 0; k < c.rings[i].n; k++) minX = Math.min(minX, c.points[(c.rings[i].start + k) * 2]);
  assert.ok(minX <= field.cellW * 0.75, "轮廓贴到域左缘：" + minX.toFixed(2));
});

test("极低密度：不成实体、不崩", () => {
  const patch = solidBlock({ masses: new Float32Array(48).fill(0.4) });
  const { field } = build(patch);
  assert.equal(field.solid, false);
  const c = d.raxSnowDensityContours(field);
  assert.equal(ringCount(c, 2), 0, "没有实体环");
  for (let i = 0; i < c.count; i++) assert.ok(c.rings[i].area >= d.RAX_SNOW_DENSITY_MIN_RING_AREA - 0.01, "没有面积 <3px² 的环");
});

test("极高密度：饱和钳制、全场有限", () => {
  const patch = solidBlock({ masses: new Float32Array(48).fill(1800) });
  const { field } = build(patch);
  for (let i = 0; i < field.cols * field.rows; i++) {
    assert.ok(Number.isFinite(field.density[i]), "密度有限");
    assert.ok(field.density[i] <= 4.0001, "密度饱和在 4：cell " + i + "＝" + field.density[i]);
  }
  const c = d.raxSnowDensityContours(field);
  assert.ok(ringCount(c, 2) >= 1, "仍有实体环");
});

test("零材料点：全零场、零环、不抛", () => {
  const { field, ok } = build(solidBlock({ count: 0, positions: new Float32Array(0), masses: new Float32Array(0) }));
  assert.ok(ok, "build 成功");
  for (let i = 0; i < field.cols * field.rows; i++) assert.equal(field.density[i], 0, "cell " + i + " 全零");
  const c = d.raxSnowDensityContours(field);
  assert.equal(c.count, 0, "没有轮廓");
  assert.equal(field.solid, false);
});

test("1024 材料点：全链路可跑、每点都有 contrib 判定", () => {
  const rnd = lcg(20260701), pos = new Float32Array(2048), mass = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) { pos[i * 2] = 4 + rnd() * 88; pos[i * 2 + 1] = 20 + rnd() * 29; mass[i] = 8 + rnd() * 10; }
  const { field } = build(solidBlock({ count: 1024, positions: pos, masses: mass }));
  assert.equal(field.ok, true);
  const c = d.raxSnowDensityContours(field);
  assert.ok(c.count >= 1, "有轮廓");
  assert.equal(field.contrib.length, 1024);
  let contrib = 0;
  for (let i = 0; i < 1024; i++) contrib += field.contrib[i];
  assert.ok(contrib > 300, "散布的大部分点都进入了几何：" + contrib);
});

test("重叠位置：同点叠加质量翻倍、全场有限", () => {
  const { field } = build(solidBlock({ count: 3, positions: new Float32Array([48, 25, 48, 25, 48, 25]), masses: new Float32Array([15, 15, 15]) }));
  let peak = 0;
  for (let i = 0; i < field.cols * field.rows; i++) { assert.ok(Number.isFinite(field.smooth[i])); peak = Math.max(peak, field.smooth[i]); }
  assert.ok(peak > 0.6, "三点叠加峰值 " + peak.toFixed(2) + "（单点的 ~3 倍带平滑）");
});

test("极端速度：动量通道钳制成有限值、高速点沿动量方向被拉长（质量守恒）", () => {
  const single = (vx, vy) => {
    const { field } = build(solidBlock({ count: 1, positions: new Float32Array([40, 25]), masses: new Float32Array([15]),
      velocities: new Float32Array([vx, vy]) }));
    return field;
  };
  const wild = single(1e9, -1e9);
  let maxMom = 0;
  for (let i = 0; i < wild.cols * wild.rows; i++) {
    assert.ok(Number.isFinite(wild.momX[i]) && Number.isFinite(wild.momY[i]), "动量有限");
    maxMom = Math.max(maxMom, Math.abs(wild.momX[i]), Math.abs(wild.momY[i]));
  }
  assert.ok(maxMom <= 900.0001, "动量钳在 ±900：" + maxMom);
  const still = single(0, 0), fast = single(700, 0);
  const at = (f, lx, ly) => densityAt(f, lx, ly);
  assert.ok(at(fast, 47, 25) > at(still, 47, 25) + 0.03, "顺动量方向前方被拉长：" + at(fast, 47, 25).toFixed(3) + " > " + at(still, 47, 25).toFixed(3));
  assert.ok(at(fast, 33, 25) > at(still, 33, 25) + 0.03, "后方也拉长（核对称拉伸）：" + at(fast, 33, 25).toFixed(3) + " > " + at(still, 33, 25).toFixed(3));
  let sumS = 0, sumF = 0;
  for (let i = 0; i < still.cols * still.rows; i++) { sumS += still.density[i] * still.cellW * still.cellH; sumF += fast.density[i] * fast.cellW * fast.cellH; }
  assert.ok(Math.abs(sumF - sumS) < 15 * 0.15, "拉伸不虚增质量：" + sumS.toFixed(2) + " → " + sumF.toFixed(2));
  const nanV = single(NaN, Infinity);
  let mom = 0;
  for (let i = 0; i < nanV.cols * nanV.rows; i++) mom = Math.max(mom, Math.abs(nanV.momX[i]) + Math.abs(nanV.momY[i]));
  assert.equal(mom, 0, "非有限速度按缺失处理：动量通道全 0");
});

test("NaN／Infinity 坏视图：给空结果不抛；逐点坏值只丢坏点", () => {
  const bad = [
    solidBlock({ x0: NaN }), solidBlock({ x1: Infinity }), solidBlock({ floorY: NaN }),
    solidBlock({ patchHeight: 0 }), solidBlock({ patchHeight: -5 }), solidBlock({ count: NaN }),
    solidBlock({ positions: null }), solidBlock({ positions: new Float32Array([NaN, 25, 20, 30, 30, Infinity]) })
  ];
  for (const p of bad) {
    const f = d.raxSnowDensityFieldCreate();
    const ok = d.raxSnowDensityBuild(f, p, 1);
    if (ok) {   /* 逐点坏值的那份：坏点被跳过，好点照建 */
      const c = d.raxSnowDensityContours(f);
      assert.ok(c.count >= 0, "轮廓安全");
      continue;
    }
    assert.equal(f.solid, false, "坏视图无实体");
  }
  const mixed = d.raxSnowDensityFieldCreate();
  d.raxSnowDensityBuild(mixed, solidBlock({ positions: new Float32Array([NaN, 25, 20, 30, 30, Infinity, 40, 35]), masses: new Float32Array([15, 15, 15, NaN]) }), 1);
  const c = mixed.contrib;
  assert.equal(c[0] + c[1], 0, "NaN 点不进几何");
  const sum = fieldSum(mixed);
  assert.ok(sum > 10 && sum < 20, "只有第三个好点进了场（质量 15±截断）：" + sum.toFixed(1));
});

test("CPU／GPU 输入一致：同一批 positions，source 与 gpuGen 不影响密度场（逐位相同）", () => {
  const a = build(solidBlock({ source: "cpu", gpuGen: -1 })).field;
  const b = build(solidBlock({ source: "gpu", gpuGen: 421, stepId: 7 })).field;
  assert.equal(a.cols, b.cols); assert.equal(a.rows, b.rows);
  for (let i = 0; i < a.cols * a.rows; i++) {
    assert.equal(a.density[i], b.density[i], "density[" + i + "] 逐位相同");
    assert.equal(a.smooth[i], b.smooth[i], "smooth[" + i + "] 逐位相同");
  }
});

test("车后点不投影：整团转交铲斗时场为空、contrib 全 0；铲面前雪照常，贴脸格被占用补偿", () => {
  /* bladeX=50：面线在 x∈[37,44]，块（x≤35）全部在铲面背后 */
  const all = build(solidBlock({ bladeX: 50 })).field;
  const cAll = d.raxSnowDensityContours(all);
  assert.equal(cAll.count, 0, "整团在车后：无轮廓");
  let anyContrib = 0;
  for (let i = 0; i < all.contrib.length; i++) anyContrib += all.contrib[i];
  assert.equal(anyContrib, 0, "contributing=0");
  /* bladeX=20：面线从底部 x=19.1 斜到顶部 x=6.95——x=10 只有顶部两层在面前，x=15 的底部三层在背后 */
  const patch = solidBlock({ bladeX: 20 });
  const { field } = build(patch);
  d.raxSnowDensityContours(field);   /* contrib 在轮廓阶段回填 */
  assert.equal(field.contrib[0], 0, "x=10 底层在铲面后被剔除");
  assert.equal(field.contrib[7], 1, "x=10 顶层在面线之前（斜面判定）");
  assert.equal(field.contrib[8], 0, "x=15 底层在背后");
  assert.equal(field.contrib[11], 1, "x=15 上层保留");
  assert.ok(densityAt(field, 24, 40) > 0.7, "铲面前的雪照常：" + densityAt(field, 24, 40).toFixed(2));
  assert.ok(densityAt(field, 2, 40) < d.RAX_SNOW_DENSITY_LO, "深层背后没有密度漏出");
  let maskedN = 0;
  for (let i = 0; i < field.cols * field.rows; i++) maskedN += field.masked[i];
  assert.ok(maskedN > 0, "被铲斗完全占住的格记 masked：" + maskedN);
  /* dir=−1：面线在铲刃右侧 */
  const rev = build(solidBlock({ bladeX: 70, dir: -1 })).field;
  assert.ok(densityAt(rev, 24, 40) > 0.7, "dir=−1 面线在右侧：左边照常");
  const revAll = build(solidBlock({ bladeX: -5, dir: -1 })).field;
  assert.ok(densityAt(revAll, 24, 40) < d.RAX_SNOW_DENSITY_LO && densityAt(revAll, 36, 40) < d.RAX_SNOW_DENSITY_LO, "dir=−1 bladeX=−5：面线在 x∈[−4.1,8]，整块都在背后");
});

test("1024 点热路径基准：密度重建 p95 ≤0.15ms、轮廓 ≤0.10ms（M4 Pro 实测，门槛放宽到 2.5 倍防慢机误红）", { timeout: 30000 }, () => {
  const rnd = lcg(5252), pos = new Float32Array(2048), mass = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) { pos[i * 2] = 4 + rnd() * 88; pos[i * 2 + 1] = 18 + rnd() * 31; mass[i] = 12; }
  const patch = solidBlock({ count: 1024, positions: pos, masses: mass });
  const field = d.raxSnowDensityFieldCreate();
  const times = { build: [], contours: [] };
  for (let i = 0; i < 60; i++) { d.raxSnowDensityBuild(field, patch, 1); d.raxSnowDensityContours(field); }   // 预热 JIT
  for (let i = 0; i < 300; i++) {
    let t0 = performance.now();
    d.raxSnowDensityBuild(field, patch, 1);
    times.build.push(performance.now() - t0);
    t0 = performance.now();
    d.raxSnowDensityContours(field);
    times.contours.push(performance.now() - t0);
  }
  const p95 = (a) => a.slice().sort((x, y) => x - y)[Math.ceil(a.length * 0.95) - 1];
  const bp = p95(times.build), cp = p95(times.contours);
  assert.ok(bp < 0.15 * 2.5, "密度重建 p95 " + bp.toFixed(3) + "ms（目标 0.15ms）");
  assert.ok(cp < 0.10 * 2.5, "轮廓提取 p95 " + cp.toFixed(3) + "ms（目标 0.10ms）");
});

test("1024 点热路径零分配：build＋contours 各 2000 次，堆增长 <256KB（方法：process.memoryUsage 前后差；固定 TypedArray＋复用对象，理论应为 0）", { timeout: 30000 }, () => {
  const rnd = lcg(777), pos = new Float32Array(2048), mass = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) { pos[i * 2] = 4 + rnd() * 88; pos[i * 2 + 1] = 18 + rnd() * 31; mass[i] = 12; }
  const patch = solidBlock({ count: 1024, positions: pos, masses: mass });
  const field = d.raxSnowDensityFieldCreate();
  for (let i = 0; i < 100; i++) { d.raxSnowDensityBuild(field, patch, 1); d.raxSnowDensityContours(field); }
  if (global.gc) global.gc();
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 2000; i++) { d.raxSnowDensityBuild(field, patch, 1); d.raxSnowDensityContours(field); }
  const grown = process.memoryUsage().heapUsed - before;
  assert.ok(grown < 256 * 1024, "2000 次热路径堆增长 " + (grown / 1024).toFixed(1) + "KB < 256KB（每次 <128B，V8 计数噪声量级）");
});
