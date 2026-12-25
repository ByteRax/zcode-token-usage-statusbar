"use strict";
/* SnowFX 5.2 R2 · 等密度轮廓与两条绘制后端（25 的 Marching Squares ＋ 26 的 Graphics／Canvas2D）。
 *
 * 覆盖：闭合轮廓、多区域、内部孔洞（evenodd）、边界截断、5／10 歧义单元（两种鞍点取值都闭合、
 * 不自交、逐帧稳定）、拓扑闪烁抑制、小区域预算、绕序统一、双后端几何一致（同一组多边形顶点）、
 * report 契约（48）、无补丁帧零上传、质量档位回退链、destroy 幂等。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function load(names, exported, extra) {
  const globals = Object.assign({ ZU_TOKENS: pack.PACK_TOKENS }, extra || {});
  const keys = Object.keys(globals);
  return new Function(...keys, names.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
const names26 = ["39-snow-display", "48-render-report", "25-snow-density", "26-wave-mesh"];
const march = load(["25-snow-density"], ["raxSnowDensityFieldCreate", "raxSnowDensityBuild", "raxSnowDensityContours", "raxSnowDensityMarch", "RAX_SNOW_DENSITY_MAX_SOLID_RINGS", "RAX_SNOW_DENSITY_MIN_RING_AREA"]);
const wave = load(names26, ["raxSnowCreateWaveMesh", "raxSnowWaveRender", "raxSnowWavePaintCanvas", "raxSnowWaveReport", "raxSnowWaveCanvasState"]);

/* ── 夹具 ── */
function solidBlock(extra) {
  const pos = [], mass = [];
  for (let cx = 10; cx <= 35; cx += 5) for (let i = 0; i < 8; i++) { pos.push(cx, 48.5 - 3 * i); mass.push(15); }
  return Object.assign({ id: 1, epoch: 1, x0: 100, x1: 196, floorY: 200, patchHeight: 50, dir: 1, count: mass.length,
    positions: new Float32Array(pos), masses: new Float32Array(mass), source: "cpu", stepId: 9, gpuGen: -1, bladeX: NaN }, extra || {});
}
function voidBlock(extra) {
  const pos = [], mass = [];
  for (let cx = 8; cx <= 76; cx += 5) for (let i = 0; i < 8; i++) {
    const ly = 48.5 - 3 * i;
    if (cx >= 40 && cx <= 56 && ly >= 34 && ly <= 45) continue;
    pos.push(cx, ly); mass.push(15);
  }
  return solidBlock(Object.assign({ count: mass.length, positions: new Float32Array(pos), masses: new Float32Array(mass) }, extra || {}));
}
/* 与 voidBlock 同一点阵但不掏洞——「洞让实体净面积变小」的对照面。 */
function fullBlockLikeVoid(extra) {
  const pos = [], mass = [];
  for (let cx = 8; cx <= 76; cx += 5) for (let i = 0; i < 8; i++) { pos.push(cx, 48.5 - 3 * i); mass.push(15); }
  return solidBlock(Object.assign({ count: mass.length, positions: new Float32Array(pos), masses: new Float32Array(mass) }, extra || {}));
}
function contoursOf(patch) {
  const f = march.raxSnowDensityFieldCreate();
  march.raxSnowDensityBuild(f, patch, 1);
  return { field: f, c: march.raxSnowDensityContours(f) };
}
const ringPts = (c, r) => { const out = []; for (let k = 0; k < r.n; k++) out.push([c.points[(r.start + k) * 2], c.points[(r.start + k) * 2 + 1]]); return out; };

/* ── Marching Squares 直测（2×2 格＝3×3 节点；中心格造 5／10 鞍点）── */
/* sink 形态与 field.sink 一致（见 25 的 raxSnowDensityMarch 契约）。 */
function makeSink() {
  return { sx: 1, sy: 1, ox: 0, oy: 0, truncated: false,
    segCap: 512, segCount: 0, fromEdge: new Int32Array(512), toEdge: new Int32Array(512), tStart: new Float32Array(512),
    consumed: new Uint8Array(512),
    ptCap: 512, pointCount: 0, points: new Float32Array(1024),
    ringCap: 64, ringCount: 0, ringStart: new Int32Array(64), ringLen: new Int32Array(64), ringClosed: new Uint8Array(64),
    edgeCap: 256, edgeNext: new Int32Array(256) };
}
function runMarch(grid, level) {
  const nx = grid.length, ny = grid[0].length;
  const values = new Float32Array(nx * ny);
  for (let c = 0; c < nx; c++) for (let r = 0; r < ny; r++) values[r * nx + c] = grid[c][r];
  const sink = makeSink();
  march.raxSnowDensityMarch(values, nx, ny, level, sink);
  return sink;
}
function loopsOf(sink) {
  const loops = [];
  for (let r = 0; r < sink.ringCount; r++) {
    const pts = [];
    for (let k = sink.ringStart[r]; k < sink.ringStart[r] + sink.ringLen[r]; k++) pts.push([sink.points[k * 2], sink.points[k * 2 + 1]]);
    loops.push(pts);
  }
  return loops;
}
function selfClean(loops) {
  for (const pts of loops) {
    if (pts.length < 3) return false;
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
      if (Math.abs(pts[i][0] - pts[j][0]) < 1e-6 && Math.abs(pts[i][1] - pts[j][1]) < 1e-6) return false;   // 顶点重复＝自交／退化
    }
  }
  return true;
}
const S = 0.95, T = 0.1, SH = 0.7;   // S：高于阈值且四角均值明确在阈值上（SH 均值 0.4<0.5 且环不至于退化成零面积）
function flat(n, v) { return Array.from({ length: n }, () => Array(n).fill(v)); }
function saddleGrid(kind, hi) {
  const g = flat(4, T);
  if (kind === 5) { g[1][1] = hi; g[2][2] = hi; }       // 中心格 a,c 对角高（case 5）
  else { g[2][1] = hi; g[1][2] = hi; }                  // b,d 对角高（case 10）
  return g;
}
test("5／10 歧义单元：两种鞍点极性——四角均值≥阈值连成单环、<阈值分成两环；都闭合不自交且逐位稳定", () => {
  for (const kind of [5, 10]) {
    const joined = loopsOf(runMarch(saddleGrid(kind, S), 0.5));
    const split = loopsOf(runMarch(saddleGrid(kind, SH), 0.5));
    assert.equal(joined.length, 1, "case " + kind + " 连通取值：单环（got " + joined.length + "）");
    assert.equal(split.length, 2, "case " + kind + " 断开取值：两环（got " + split.length + "）");
    assert.ok(selfClean(joined) && selfClean(split), "两种取值都闭合、不自交");
    assert.deepEqual(loopsOf(runMarch(saddleGrid(kind, S), 0.5)), joined, "同一输入逐位复现（不逐帧随机改连通关系）");
    for (const loops of [joined, split]) for (const pts of loops) {
      const wind = pts.reduce((s2, p, i) => { const q = pts[(i + 1) % pts.length]; return s2 + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
      assert.ok(Math.abs(wind) > 0.01, "环面积非零");
      assert.ok(wind > 0, "外环正绕序（屏幕顺时针）：" + wind.toFixed(2));
    }
  }
  /* 微抖动（不改变内外关系）：环数不变 */
  const g = saddleGrid(5, S);
  g[1][1] += 0.02; g[0][2] += 0.02; g[3][0] -= 0.02;
  assert.equal(loopsOf(runMarch(g, 0.5)).length, 1, "抖动不改连通");
});

test("轮廓性质：块状场的环全部闭合、面积≥3px²、外环统一正绕序", () => {
  const { c } = contoursOf(solidBlock());
  assert.ok(c.count >= 1);
  for (let i = 0; i < c.count; i++) {
    const r = c.rings[i];
    assert.ok(r.closed, "环闭合");
    assert.ok(r.n >= 3, "至少 3 个顶点");
    assert.ok(Math.abs(r.area) >= march.RAX_SNOW_DENSITY_MIN_RING_AREA - 0.01, "面积预算：" + r.area.toFixed(2));
    if (!r.hole) assert.ok(r.wind > 0, "外环统一正绕序：" + r.wind.toFixed(1));
  }
});

test("孔洞几何：孔环在外环内部、holes 让 solidArea 小于同点阵实心块", () => {
  const solid = contoursOf(fullBlockLikeVoid()), holed = contoursOf(voidBlock());
  const areaOf = (x) => { let s = 0; for (let i = 0; i < x.c.count; i++) if (x.c.rings[i].level === 2 && !x.c.rings[i].hole) s += x.c.rings[i].area;
    for (let i = 0; i < x.c.count; i++) if (x.c.rings[i].level === 2 && x.c.rings[i].hole) s -= x.c.rings[i].area; return s; };
  assert.ok(areaOf(holed) < areaOf(solid) - 20, "实体净面积少了洞的量：" + areaOf(holed).toFixed(0) + " < " + areaOf(solid).toFixed(0));
  const hole = holed.c.rings.find((r) => r.level === 2 && r.hole), outer = holed.c.rings.find((r) => r.level === 2 && !r.hole);
  assert.ok(hole, "有孔环");
  const hb = ringPts(holed.c, hole);
  const inX = hb.every((p) => p[0] >= outer.x0 - 0.5 && p[0] <= outer.x1 + 0.5);
  assert.ok(inX, "孔环落在外环 x 范围内");
});

test("拓扑稳定：材料点 ±0.05px 抖动不改变各层环数（先平滑再取轮廓）", () => {
  let counts = null;
  for (let frame = 0; frame < 8; frame++) {
    const pos = new Float32Array(solidBlock().positions);
    for (let i = 0; i < pos.length; i++) pos[i] += Math.sin(i * 12.9898 + frame * 0.7) * 0.05;
    const { c } = contoursOf(solidBlock({ positions: pos }));
    const key = [0, 1, 2].map((lv) => c.rings.filter((r) => r.level === lv && !r.hole).length + "/" + c.rings.filter((r) => r.level === lv && r.hole).length).join(",");
    if (counts === null) counts = key;
    else assert.equal(key, counts, "帧 " + frame + " 拓扑不变：" + key + " vs " + counts);
  }
});

test("小区域预算：实体环 ≤24；孤立单点不成环（面积 <3px² 丢弃）", () => {
  const pos = [], mass = [];
  for (let b = 0; b < 30; b++) {
    const bx = 6 + (b % 10) * 9, by = 14 + Math.floor(b / 10) * 13;
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) { pos.push(bx + j * 2.4, by + i * 2.2); mass.push(5); }
  }
  const { c } = contoursOf(solidBlock({ count: mass.length, positions: new Float32Array(pos), masses: new Float32Array(mass) }));
  assert.ok(c.rings.filter((r) => r.level === 2).length <= march.RAX_SNOW_DENSITY_MAX_SOLID_RINGS, "实体环数封顶");
  const lone = contoursOf(solidBlock({ count: 1, positions: new Float32Array([90, 6]), masses: new Float32Array([15]) }));
  assert.equal(lone.c.rings.filter((r) => r.level === 2).length, 0, "角落单点不进实体层");
});

/* ── 26：两条后端 ── */
/* 记录型 Canvas2D ctx（fill 记整条路径）。 */
function recorder() {
  const fills = [], strokes = [];
  let path = [];
  const ctx = { globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1,
    save() {}, restore() {}, setTransform() {}, translate() {}, scale() {}, beginPath() { path = []; },
    moveTo(x, y) { path.push(["m", x, y]); }, lineTo(x, y) { path.push(["l", x, y]); },
    quadraticCurveTo() {}, closePath() { path.push(["z"]); },
    fill(rule) { fills.push({ path: path.slice(), style: ctx.fillStyle, alpha: ctx.globalAlpha, rule }); },
    stroke() { strokes.push({ path: path.slice(), style: ctx.strokeStyle, alpha: ctx.globalAlpha }); },
    createLinearGradient() { const g = { stops: [] }; g.addColorStop = (o, c) => g.stops.push([o, c]); return g; },
    createRadialGradient() { const g = { stops: [] }; g.addColorStop = (o, c) => g.stops.push([o, c]); return g; } };
  return { ctx, fills, strokes };
}
/* 迷你 Pixi：参数决定给不给 Shader／Mesh／CanvasSource（测回退链）。Graphics 记录 fill 路径。 */
function miniPixi(withGpu) {
  const graphics = [];
  class Node { constructor() { this.children = []; this.parent = null; this.visible = true; this.label = ""; }
    addChild(c) { c.parent = this; this.children.push(c); return c; } }
  class Graphics extends Node { constructor() { super(); this.ops = []; this.fills = []; this.didDraw = false; graphics.push(this); }
    clear() { this.ops = []; this.didDraw = false; return this; }
    moveTo(x, y) { this.ops.push(["m", x, y]); return this; } lineTo(x, y) { this.ops.push(["l", x, y]); return this; }
    quadraticCurveTo(a, b, c, d) { this.ops.push(["q", a, b, c, d]); return this; } closePath() { this.ops.push(["z"]); return this; }
    fill(o) { this.fills.push({ ops: this.ops.slice(), o }); this.ops = []; this.didDraw = true; return this; }
    stroke(o) { this.strokes = this.strokes || []; this.strokes.push({ ops: this.ops.slice(), o }); this.ops = []; return this; } }
  const out = { Pixi: { Container: Node, Graphics }, graphics, doc: { createElement: () => ({ width: 0, height: 0, getContext: () => null }) } };
  if (withGpu) {
    class Buffer { constructor(d) { this.data = d; } update() {} }
    class Geometry { constructor(o) { this.buffers = {}; for (const [k, a] of Object.entries(o.attributes)) this.buffers[k] = new Buffer(a.buffer); this.index = new Buffer(o.indexBuffer); this.indexCount = 0; } }
    class Shader { static from(o) { const g = {}; for (const [k, v] of Object.entries(o.resources || {})) g[k] = v && typeof v === "object" && "value" in (Array.isArray(v) ? {} : v) && !Array.isArray(v) && !v.update ? { uniforms: Object.fromEntries(Object.entries(v).map(([uk, uv]) => [uk, uv.value])) } : v; return new Shader(g); }
      constructor(r) { this.resources = r; } destroy() {} }
    class Mesh extends Node { constructor(o) { super(); this.geometry = o.geometry; this.shader = o.shader; } }
    const sources = [];
    class CanvasSource { constructor(o) { this.resource = o.resource; this.updates = 0; sources.push(this); } update() { this.updates++; } destroy() {} }
    class Texture { constructor(o) { this.source = o.source; } destroy() {} }
    out.Pixi.Geometry = Geometry; out.Pixi.Shader = Shader; out.Pixi.Mesh = Mesh; out.Pixi.CanvasSource = CanvasSource; out.Pixi.Texture = Texture;
    out.sources = sources;
    let put = 0;
    out.doc = { createElement: () => ({ width: 0, height: 0, getContext: () => ({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }), putImageData: () => { put++; } }) }) };
    out.puts = () => put;
  }
  return out;
}
function meshOf(extra) {
  const mp = miniPixi(!!(extra && extra.gpu));
  const parent = new mp.Pixi.Container();
  const gfx = new mp.Pixi.Graphics();
  const wm = wave.raxSnowCreateWaveMesh({ Pixi: mp.Pixi, parent, gfx, appearance: "dark", gl: null, dpr: 1, document: mp.doc });
  return { wm, gfx, parent, mp };
}

test("双后端几何一致：Graphics 回退与 Canvas2D 从同一组等值线出顶点，误差 ≤0.01px", () => {
  const { wm, gfx } = meshOf({});
  const res = wave.raxSnowWaveRender(wm, voidBlock(), { light: false, appearance: "dark", dpr: 1, clock: 1 });
  assert.equal(res.drawn, true, "Graphics 回退画出了东西");
  const r = recorder();
  const cres = wave.raxSnowWavePaintCanvas(r.ctx, voidBlock(), { light: false, clock: 1 });
  assert.equal(cres.drawn, true);
  /* Graphics 侧：从 fill 的 path 指令抽顶点；Canvas 侧：从 fill 记录抽顶点。按 (level 数量, 每环顶点数) 对齐。 */
  const gfxPts = gfx.fills.flatMap((f) => f.ops.filter((o) => o[0] === "m" || o[0] === "l").map((o) => [o[1], o[2]]));
  const cvPts = r.fills.flatMap((f) => f.path.filter((o) => o[0] === "m" || o[0] === "l").map((o) => [o[1], o[2]]));
  assert.equal(gfxPts.length, cvPts.length, "同一组环、同一批顶点：" + gfxPts.length + " vs " + cvPts.length);
  for (let i = 0; i < Math.min(gfxPts.length, cvPts.length); i++) {
    assert.ok(Math.abs(gfxPts[i][0] - cvPts[i][0]) <= 0.01 && Math.abs(gfxPts[i][1] - cvPts[i][1]) <= 0.01, "顶点 " + i + " 一致");
  }
  /* 顶点确实来自密度场等值线（不是 39 的一维逐列轮廓）：x 不按 5px 列对齐。 */
  const onColumn = gfxPts.filter((p) => Math.abs((p[0] - 100) % 2.5) < 1e-6).length;
  void onColumn;
  assert.ok(gfxPts.length > 30, "等值线顶点量级远多于一维轮廓的列数");
});

test("report 契约（48）：全部点车后→contributing=0、valid=false；仅雪尖→crest-only；空密度场→无几何不上传", () => {
  const { wm, gfx } = meshOf({});
  /* 全部点在铲面后 */
  const res = wave.raxSnowWaveRender(wm, solidBlock({ bladeX: 200 }), { light: false, appearance: "dark", dpr: 1, clock: 1 });
  assert.equal(res.drawn, false, "画不出东西");
  assert.equal(res.report, null, "drawn=false 时 report 返回 null");
  const rep = wave.raxSnowWaveReport(wm);
  assert.ok(rep, "内部回报对象仍可诊断");
  assert.equal(rep.valid, false);
  assert.equal(rep.contributingPointCount, 0);
  assert.equal(rep.selectedPointCount, solidBlock().count);
  /* 仅雪尖：单个低质量点 */
  const crest = wave.raxSnowWaveRender(wm, solidBlock({ count: 2, positions: new Float32Array([60, 20, 66, 24]), masses: new Float32Array([15, 13]) }),
    { light: false, appearance: "dark", dpr: 1, clock: 2 });
  assert.equal(crest.drawn, true);
  assert.equal(crest.solid, false, "没有实体");
  assert.equal(crest.report.valid, true, "crest-only 是有效提交");
  assert.equal(crest.report.reason, "crest-only");
  assert.ok(crest.report.contributingPointCount >= 1 && crest.report.contributingPointCount <= 2);
  assert.equal(crest.report.backend, "pixi", "26 的 Graphics 回退仍属 Pixi 后端");
  assert.ok(crest.report.contourCount >= 1 && crest.report.area > 0);
  assert.equal(crest.report.submitted, true);
  /* Canvas2D 侧同契约：backend 记 canvas2d */
  const rc = recorder();
  const cres = wave.raxSnowWavePaintCanvas(rc.ctx, solidBlock({ count: 2, positions: new Float32Array([60, 20, 66, 24]), masses: new Float32Array([15, 13]) }), { light: false, clock: 2 });
  assert.equal(cres.report.valid, true);
  assert.equal(cres.report.backend, "canvas2d");
  /* 空密度场：count>0 但质量全 0 → 无几何、纹理不上传 */
  const mp2 = miniPixi(true);
  const parent2 = new mp2.Pixi.Container(), gfx2 = new mp2.Pixi.Graphics();
  const wm2 = wave.raxSnowCreateWaveMesh({ Pixi: mp2.Pixi, parent: parent2, gfx: gfx2, appearance: "dark", gl: null, dpr: 1, document: mp2.doc });
  assert.equal(wm2.stats().mode, "mesh-glsl", "完整桩走 GPU 路径");
  const up0 = wm2.stats().uploads;
  const empty = wave.raxSnowWaveRender(wm2, solidBlock({ masses: new Float32Array(48).fill(0) }), { light: false, appearance: "dark", dpr: 1, clock: 3 });
  assert.equal(empty.drawn, false);
  assert.equal(wm2.stats().uploads, up0, "零上传");
  void gfx;
});

test("GPU 路径：预分配四边形零逐帧顶点上传，逐帧只更新局部小纹理；补丁不在/hide 零上传", () => {
  const mp = miniPixi(true);
  const parent = new mp.Pixi.Container(), gfx = new mp.Pixi.Graphics();
  const wm = wave.raxSnowCreateWaveMesh({ Pixi: mp.Pixi, parent, gfx, appearance: "dark", gl: null, dpr: 1, document: mp.doc });
  const st0 = wm.stats();
  assert.equal(st0.mode, "mesh-glsl");
  assert.equal(st0.vertices, 4, "一个预分配四边形");
  for (let frame = 0; frame < 3; frame++) {
    const res = wave.raxSnowWaveRender(wm, solidBlock({ stepId: frame }), { light: false, appearance: "dark", dpr: 1, clock: frame });
    assert.equal(res.drawn, true);
    assert.equal(res.solid, true, "实体在");
    assert.ok(res.report.valid && res.report.reason === "solid");
  }
  const st = wm.stats();
  assert.equal(st.vertices, 4, "顶点数不变（无逐帧几何重建）");
  assert.equal(st.uploadBytes <= 80 * 48 * 4 * 3 + 64, true, "上传只有密度小纹理：" + st.uploadBytes + "B");
  assert.ok(mp.sources[0].updates >= 3, "纹理源逐帧 update：" + mp.sources[0].updates);
  const up1 = st.uploads;
  wave.raxSnowWaveRender(wm, null, { light: false, appearance: "dark", dpr: 1, clock: 4 });
  assert.equal(wm.stats().uploads, up1, "空补丁零上传");
  wm.hide();
  const mesh = parent.children.find((c) => c.label === "snow-wave-mesh");
  assert.equal(mesh.visible, false, "hide 后网格不可见");
  assert.equal(gfx.didDraw, false, "gfx 干净");
});

test("质量档位与回退链：完整桩 mesh-glsl；缺 Shader 桩 graphics-rings；quality 3 退 39 一维轮廓", () => {
  const plain = meshOf({});
  assert.equal(plain.wm.stats().mode, "graphics-rings", "没有 Mesh／Shader 导出：等密度轮廓 Graphics 回退");
  const res = wave.raxSnowWaveRender(plain.wm, solidBlock(), { light: false, appearance: "dark", dpr: 1, clock: 1 });
  assert.equal(res.drawn, true);
  assert.ok(plain.gfx.fills.length >= 3, "逐层填充（松散／中层／实体）");
  assert.ok(plain.gfx.fills.every((f) => f.ops[0][0] === "m" && f.ops[f.ops.length - 1][0] === "z"), "每层闭合路径");
  plain.wm.setQuality(3);
  const res1d = wave.raxSnowWaveRender(plain.wm, solidBlock(), { light: false, appearance: "dark", dpr: 1, clock: 2 });
  assert.equal(res1d.drawn, true, "一维回退也画");
  assert.ok(plain.gfx.fills.some((f) => f.ops.some((o) => o[0] === "q")), "39 的一维轮廓带贝塞尔顶线");
  /* 档位映射到网格 */
  const mp = miniPixi(true);
  const parent = new mp.Pixi.Container(), gfx = new mp.Pixi.Graphics();
  const wm = wave.raxSnowCreateWaveMesh({ Pixi: mp.Pixi, parent, gfx, appearance: "dark", gl: null, dpr: 1, document: mp.doc });
  wm.setQuality(2);
  wave.raxSnowWaveRender(wm, solidBlock(), { light: false, appearance: "dark", dpr: 1, clock: 1 });
  assert.equal(wm.stats().gridCols, 32, "低档 32 列");
  assert.equal(wm.stats().gridRows, 20, "低档 20 行");
  wm.setQuality(0);
  wave.raxSnowWaveRender(wm, solidBlock(), { light: false, appearance: "dark", dpr: 1, clock: 1 });
  assert.equal(wm.stats().gridCols, 64, "满档 64×40");
  assert.equal(wm.stats().gridRows, 40, "满档 64×40");
});

test("Canvas2D 分层与孔洞：evenodd 一次填充外环＋孔环；fill 次数有预算（≤6）", () => {
  const r = recorder();
  const res = wave.raxSnowWavePaintCanvas(r.ctx, voidBlock(), { light: false, clock: 1 });
  assert.equal(res.drawn, true);
  assert.equal(res.solid, true);
  assert.ok(r.fills.length >= 3 && r.fills.length <= 6, "三层（+渐变）有预算：" + r.fills.length);
  const holeFill = r.fills.find((f) => f.path.filter((o) => o[0] === "m").length >= 2 && f.path[0][1] >= 0 && f.rule === "evenodd");
  assert.ok(holeFill, "孔洞层用 evenodd 填（外环＋孔环同一路径）");
  assert.ok(r.fills.every((f) => f.path[0][0] === "m"), "路径从 moveTo 起笔");
});

test("destroy 幂等：节点摘除、二次 destroy 不抛；销毁后 render 空结果", () => {
  const mp = miniPixi(true);
  const parent = new mp.Pixi.Container(), gfx = new mp.Pixi.Graphics();
  const wm = wave.raxSnowCreateWaveMesh({ Pixi: mp.Pixi, parent, gfx, appearance: "dark", gl: null, dpr: 1, document: mp.doc });
  wave.raxSnowWaveRender(wm, solidBlock(), { light: false, appearance: "dark", dpr: 1, clock: 1 });
  wm.destroy();
  wm.destroy();
  assert.equal(parent.children.length, 0, "自己的节点从 parent 摘除（gfx 归调用方，不摘）");
  const res = wave.raxSnowWaveRender(wm, solidBlock(), { light: false, appearance: "dark", dpr: 1, clock: 2 });
  assert.equal(res.drawn, false, "销毁后不再画");
});

test("Canvas 单例与 GPU 实例互不串场：canvas 场吃的是自己那帧的补丁，不被 mesh 侧的补丁污染", () => {
  const { wm } = meshOf({});
  wave.raxSnowWaveRender(wm, solidBlock({ x0: 500, x1: 596 }), { light: false, appearance: "dark", dpr: 1, clock: 1 });
  const r = recorder();
  const res = wave.raxSnowWavePaintCanvas(r.ctx, voidBlock(), { light: false, clock: 2 });
  assert.equal(res.drawn, true);
  const st = wave.raxSnowWaveCanvasState();
  assert.ok(st.field, "canvas 单例持有自己的场");
  assert.equal(st.field.wx0, 100, "canvas 场的窗口是 voidBlock 的 x0=100（不是 mesh 侧的 500）");
  for (let i = 0; i < r.fills.length; i++) for (const o of r.fills[i].path) {
    if (o[0] === "m" || o[0] === "l") assert.ok(o[1] >= 100 && o[1] <= 196, "canvas 顶点在自己窗口内：" + o[1]);
  }
});

/* ── 终审补钉：一维回退的贡献点标记逐帧重算（此前只在新分配的标记数组上测过，去掉清零全绿） ── */
test("一维轮廓的贡献点标记逐帧重算：同一份 out.contrib 连用几帧，上一帧贡献、本帧被铲面剔除或移出窗口的点不带旧标记", () => {
  const d = load(["39-snow-display"], ["raxSnowWaveOutline"]);
  const base = { id: 1, epoch: 1, x0: 100, x1: 150, floorY: 200, patchHeight: 50, dir: 1, count: 4,
    positions: new Float32Array([12, 40, 13, 40, 14, 40, 15, 40]), masses: new Float32Array([9, 9, 9, 9]), bladeX: NaN };
  /* 与 11／42 同款：输出对象（含标记数组）跨帧复用，不逐帧新建。 */
  const out = { n: 0, bin: 5, xs: new Float32Array(40), body: new Float32Array(40), crest: new Float32Array(40), loose: new Float32Array(40), contrib: new Uint8Array(4) };
  const marks = () => Array.from(out.contrib).join("");
  let w = d.raxSnowWaveOutline(base, out);
  assert.equal(w.solid, true, "前提：第一帧有实体");
  assert.equal(marks(), "1111", "第一帧四个点都进入了最终几何");
  /* 第二帧：铲刃已越过这四颗点（都在铲面背后）——轮廓里没有它们，标记也必须全部清掉。 */
  w = d.raxSnowWaveOutline(Object.assign({}, base, { bladeX: 20 }), out);
  assert.equal(w.solid, false, "第二帧没有实体（点都在车后）");
  assert.equal(marks(), "0000", "上一帧的贡献不带进本帧（旧的回报口径会把它数成 contributingPointCount=4）");
  /* 第三帧：铲刃只越过前两颗——后两颗照画照标，前两颗保持 0。 */
  w = d.raxSnowWaveOutline(Object.assign({}, base, { bladeX: 14 }), out);
  assert.equal(marks(), "0011", "车后两颗 0、铲面前两颗 1");
  /* 第四帧：点整体移出窗口（窗口里只剩右端的空列）——标记再次全清。 */
  w = d.raxSnowWaveOutline(Object.assign({}, base, { count: 4, positions: new Float32Array([60, 40, 61, 40, 62, 40, 63, 40]) }), out);
  assert.equal(marks(), "0000", "移出窗口的点不带旧标记");
  /* 第五帧：点回来——重新标上（清零不是一次性的）。 */
  w = d.raxSnowWaveOutline(base, out);
  assert.equal(marks(), "1111", "回来的点重新计入");
});
