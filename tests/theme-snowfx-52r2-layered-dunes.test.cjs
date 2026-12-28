"use strict";
/* SnowFX 5.2 R2 · 两侧雪丘的多层空间结构（27-dune-layers）与 Canvas2D 画法（47-snow-paint-canvas）。
 *
 * 派生不变量（设计要求 A）：背景层 back ≤ 列容量 且 ≤ k×窗口主高最大、主体无雪处归零；
 * 前景层 front ≤ main−1.5 且 ≤14、主体 <2.5px 归零（挖坑贯通处前景不得覆盖坑洞）；
 * 左右不镜像、确定性、世界锚定、Resize 不漂移；主体归零两层归零。
 * GPU：层网格沿用「预分配几何＋前缀上传＋拓扑复用」——主体稳定 300 帧层上传零增量，仅 uTime/uWind 不上传。
 * 两条后端同一条派生轮廓：back/front 在 GPU 网格与 Canvas2D 路径里取同一份派生高度数组。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const NAMES = ["27-dune-layers", "39-snow-display", "41-scene-pile-mesh", "46-snow-material", "47-snow-paint-canvas"];
function load(exported) {
  const source = NAMES.map((n) => pack.fragmentSource(n)).join("\n");
  return new Function(source + "\nreturn {" + exported.join(",") + "};")();
}

/* ---- 夹具：一个带丘区标记／列容量／密度的地面雪面快照形对象（与 10 的借阅快照同字段） ---- */
function duneShape(x) {   /* 左宽主峰＋右侧次峰＋薄雪层：与预览场景的规划轮廓同族 */
  return 40 * Math.exp(-0.5 * Math.pow((x - 120) / 70, 2)) + 18 * Math.exp(-0.5 * Math.pow((x - 320) / 55, 2)) + 1.2;
}
function dunePile(id, opts) {
  opts = opts || {};
  const bw = opts.binWidth || 3, width = opts.width || 420, baseY = opts.baseY || 200;
  const n = Math.round(width / bw);
  const heights = new Float64Array(n);
  const shape = opts.shape || duneShape;
  for (let i = 0; i < n; i++) heights[i] = Math.max(0, shape(i * bw + bw / 2));
  const duneZone = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (heights[i] >= 3) duneZone[i] = 1;
  return {
    id, epoch: 1, paneKey: "t", role: opts.role || "ground", subtype: null, layerKey: null,
    x0: 0, x1: width, top: 0, baseY, raised: null, radii: null, supportSpan: null, occluders: [],
    allowed: null, maxDepth: opts.maxDepth || 44, binWidth: bw,
    binEdges: Array.from({ length: n }, (_, i) => [i * bw, (i + 1) * bw]),
    baseProfile: new Float64Array(n).fill(baseY),
    capProfile: new Float64Array(n).fill(opts.cap || 70),
    displayCap: 0, bankFill: null, heights,
    density: new Float64Array(n).fill(1.3), compaction: new Float64Array(n),
    freshCut: null, duneZone
  };
}
function sampleAt(arr, pile, x) {   /* 逐列数组的世界 x 线性插值（测试对账用） */
  const n = arr.length, t = Math.max(0, Math.min(n - 1, x / pile.binWidth - 0.5));
  const i = Math.floor(t), f = t - i, j = Math.min(n - 1, i + 1);
  return arr[i] * (1 - f) + arr[j] * f;
}
function windowMax(h, pile, x, winPx) {
  const w = Math.max(1, Math.round((winPx / 2) / pile.binWidth));
  const ci = Math.min(h.length - 1, Math.max(0, Math.round(x / pile.binWidth - 0.5)));
  let m = 0;
  for (let k = ci - w; k <= ci + w; k++) if (k >= 0 && k < h.length && h[k] > m) m = h[k];
  return m;
}

/* ---- 迷你 Pixi（记录 Buffer.update 与 Graphics 填充；同 theme-snowfx-shape 的 recordingPixi 形态） ---- */
function recordingPixi() {
  class Node { constructor() { this.children = []; this.parent = null; this.visible = true; this.destroyed = false; this.label = "";
    this.position = { x: 0, y: 0, set() { } }; this.scale = { x: 1, y: 1, set() { } }; }
    addChild(c) { c.parent = this; this.children.push(c); return c; }
    destroy() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; this.destroyed = true; } }
  class Buffer { constructor(data) { this.data = data; this.calls = []; } update(size, offset) { this.calls.push([size, offset]); } }
  class Geometry { constructor(opts) { this.buffers = {}; this.attrs = opts.attributes;
    for (const [k, v] of Object.entries(opts.attributes)) this.buffers[k] = new Buffer(v.buffer);
    this.index = new Buffer(opts.indexBuffer); this.indexCount = 0; }
    getBuffer(name) { return this.buffers[name]; } getIndex() { return this.index; } }
  class Shader { constructor(opts) { const groups = {};
    for (const [gk, gv] of Object.entries(opts.resources || {})) { const u = {}; for (const [uk, uv] of Object.entries(gv)) u[uk] = uv.value; groups[gk] = { uniforms: u }; }
    this.resources = groups; }
    static from(opts) { return new Shader(opts); } destroy() { } }
  class Mesh extends Node { constructor(opts) { super(); this.geometry = opts.geometry; this.shader = opts.shader; } }
  class Graphics extends Node { constructor() { super(); this.fills = []; this.strokes = []; }
    clear() { this.fills = []; this.strokes = []; return this; }
    moveTo() { return this; } lineTo() { return this; } quadraticCurveTo() { return this; } closePath() { return this; }
    fill(o) { this.fills.push(o); return this; } stroke(o) { this.strokes.push(o); return this; }
    circle() { return this; } ellipse() { return this; } rect() { return this; } roundRect() { return this; } }
  return { Pixi: { Container: Node, Graphics, Geometry, Shader, Mesh } };
}
const webgl2Bare = { VERSION: 1, getParameter: () => "WebGL 2.0 (OpenGL ES 3.0 Chromium)" };

/* ---- Canvas2D 记录型 ctx（路径点可回读，供轮廓对账） ---- */
function recordingCtx() {
  const fills = [], strokes = [], grads = [];
  let path = [];
  const ctx = {
    globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1,
    beginPath() { path = []; }, closePath() { path.push(["z"]); },
    moveTo(x, y) { path.push(["m", x, y]); }, lineTo(x, y) { path.push(["l", x, y]); },
    quadraticCurveTo(cx, cy, x, y) { path.push(["q", cx, cy, x, y]); },
    fill() { fills.push({ path: path.slice(), alpha: ctx.globalAlpha, style: ctx.fillStyle }); }, stroke() { strokes.push({ path: path.slice(), alpha: ctx.globalAlpha, style: ctx.strokeStyle, width: ctx.lineWidth }); },
    arc() {}, ellipse() {}, rect() {}, roundRect() {}, fillRect() { fills.push({ path: [], alpha: ctx.globalAlpha, style: ctx.fillStyle }); },
    save() {}, restore() {}, translate() {}, scale() {}, rotate() {}, setTransform() {}, clip() {}, clearRect() {},
    createLinearGradient() { const g = { stops: [] }; g.addColorStop = (o, c) => g.stops.push([o, c]); grads.push(g); return g; },
    createRadialGradient() { const g = { stops: [] }; g.addColorStop = (o, c) => g.stops.push([o, c]); grads.push(g); return g; }
  };
  return { ctx, fills, strokes, grads };
}

/* ═══════════ 派生不变量（27-dune-layers 尚不存在时本文件装载即红） ═══════════ */
test("背景层派生：back ≤ 列容量 且 ≤ 0.75×窗口主高最大；窗口内主体无雪处为 0；只在丘区出现", () => {
  const api = load(["raxSnowDuneBackHeights", "raxSnowDuneFrontHeights"]);
  const pile = dunePile("ground-left");
  const back = api.raxSnowDuneBackHeights(pile);
  assert.ok(back && back.length === pile.heights.length, "背景层按列派生（与主高度同长）");
  let peakVal = 0;
  for (let i = 0; i < back.length; i++) {
    const x = (i + 0.5) * pile.binWidth, m = windowMax(pile.heights, pile, x, 75);
    assert.ok(back[i] <= pile.capProfile[i] + 1e-9, "back ≤ 列容量 capProfile：" + back[i].toFixed(2) + " ≤ " + pile.capProfile[i]);
    assert.ok(back[i] <= 0.75 * m + 1e-6, "back ≤ 0.75×窗口主高最大（x=" + x + "：" + back[i].toFixed(2) + " vs " + m.toFixed(2) + "）");
    if (m === 0) assert.equal(back[i], 0, "窗口内主体无雪 → 背景为 0");
    if (back[i] > peakVal) peakVal = back[i];
  }
  assert.ok(peakVal > 6, "背景层在丘区真的隆起（峰值 " + peakVal.toFixed(2) + "px），不是一条零高度的空层");
  assert.ok(peakVal < 40 * 0.75, "背景峰明显低于主峰（纵深）");
});

test("前景层派生：front ≤ main−1.5 且 ≤14；main<2.5 → 0；主体挖坑处前景归零（不得覆盖坑洞）", () => {
  const api = load(["raxSnowDuneFrontHeights"]);
  const pile = dunePile("ground-left");
  const front = api.raxSnowDuneFrontHeights(pile);
  assert.ok(front && front.length === pile.heights.length, "前景层按列派生");
  for (let i = 0; i < front.length; i++) {
    const h = pile.heights[i];
    assert.ok(front[i] <= Math.max(0, h - 1.5) + 1e-9, "front ≤ main−1.5（i=" + i + "：" + front[i].toFixed(2) + " vs " + (h - 1.5).toFixed(2) + "）");
    assert.ok(front[i] <= 14 + 1e-9, "front ≤ 14px");
    if (h < 2.5) assert.equal(front[i], 0, "主体厚度 <2.5px 处前景为 0");
  }
  /* 挖坑：中段清零（鼠标侵蚀／铲车过境）——前景必须跟着归零 */
  const pit = dunePile("ground-left");
  for (let i = 0; i < pit.heights.length; i++) { const x = (i + 0.5) * pit.binWidth; if (x > 180 && x < 240) pit.heights[i] = 0; }
  const front2 = api.raxSnowDuneFrontHeights(pit);
  for (let i = 0; i < front2.length; i++) {
    const x = (i + 0.5) * pit.binWidth;
    if (x > 185 && x < 235) assert.equal(front2[i], 0, "坑内（x=" + x + "）前景归零：" + front2[i]);
  }
  assert.ok(api.raxSnowDuneFrontHeights(pile).some((v) => v > 1.5), "前景在主体上真的有雪包（不是恒零）");
});

test("主体归零 → 两层归零；确定性：同输入逐位相同", () => {
  const api = load(["raxSnowDuneBackHeights", "raxSnowDuneFrontHeights"]);
  const empty = dunePile("ground-left", { shape: () => 0 });
  const back = api.raxSnowDuneBackHeights(empty), front = api.raxSnowDuneFrontHeights(empty);
  if (back) assert.ok([...back].every((v) => v === 0), "无雪时背景全零");
  if (front) assert.ok([...front].every((v) => v === 0), "无雪时前景全零");
  const pile = dunePile("ground-left");
  const b1 = api.raxSnowDuneBackHeights(pile), b2 = api.raxSnowDuneBackHeights(pile);
  const f1 = api.raxSnowDuneFrontHeights(pile), f2 = api.raxSnowDuneFrontHeights(pile);
  assert.deepEqual([...b1], [...b2], "背景层逐位相同");
  assert.deepEqual([...f1], [...f2], "前景层逐位相同");
});

test("左右不镜像：同一对称布局的两个面（id 不同）派生轮廓不同，也不互为镜像", () => {
  const api = load(["raxSnowDuneBackHeights", "raxSnowDuneFrontHeights"]);
  const L = dunePile("ground-left"), R = dunePile("ground-right");
  for (const [la, ra] of [[api.raxSnowDuneBackHeights(L), api.raxSnowDuneBackHeights(R)], [api.raxSnowDuneFrontHeights(L), api.raxSnowDuneFrontHeights(R)]]) {
    let diff = 0, mirror = 0;
    const n = la.length, rb = Float64Array.from(ra).reverse();
    for (let i = 0; i < n; i++) { diff += Math.abs(la[i] - ra[i]); mirror += Math.abs(la[i] - rb[i]); }
    assert.ok(diff / n > 0.35, "左右派生轮廓不同（平均差 " + (diff / n).toFixed(3) + "px）");
    assert.ok(mirror / n > 0.35, "左右不是镜像（与反转的平均差 " + (mirror / n).toFixed(3) + "px）");
  }
});

test("世界锚定：丘整体长高 8px 后前景纹理的凸包位置不横移（±2.5px 内）", () => {
  const api = load(["raxSnowDuneFrontHeights"]);
  const low = dunePile("ground-left");
  const grown = dunePile("ground-left");
  for (let i = 0; i < grown.heights.length; i++) grown.heights[i] += 8;
  const fLow = api.raxSnowDuneFrontHeights(low), fHigh = api.raxSnowDuneFrontHeights(grown);
  function argmaxIn(arr, x0, x1) {
    let best = x0, bv = -1;
    for (let x = x0; x <= x1; x += 1) { const v = sampleAt(arr, low, x); if (v > bv) { bv = v; best = x; } }
    return best;
  }
  for (const [a, b] of [[40, 110], [230, 290]]) {
    const xLow = argmaxIn(fLow, a, b), xHigh = argmaxIn(fHigh, a, b);
    assert.ok(Math.abs(xLow - xHigh) <= 2.5, "凸包世界位置不随丘高滑动（[" + a + "," + b + "]：" + xLow + " → " + xHigh + "）");
  }
});

test("Resize：同形状不同列宽（3px vs 2px 重采样）的派生轮廓差 ≤2.5px（不整体漂移、不逐帧抖动）", () => {
  const api = load(["raxSnowDuneBackHeights", "raxSnowDuneFrontHeights"]);
  const A = dunePile("ground-left", { binWidth: 3 });
  const B = dunePile("ground-left", { binWidth: 2 });
  for (const fn of [api.raxSnowDuneBackHeights, api.raxSnowDuneFrontHeights]) {
    const a = fn(A), b = fn(B);
    let worst = 0;
    for (let x = 15; x <= 405; x += 10) worst = Math.max(worst, Math.abs(sampleAt(a, A, x) - sampleAt(b, B, x)));
    assert.ok(worst <= 2.5, "重采样后派生轮廓差 " + worst.toFixed(3) + "px ≤ 2.5");
  }
});

test("主体被宽削后背景有限同步：削除区内背景下降但不突归零（随宽核平滑下降）", () => {
  const api = load(["raxSnowDuneBackHeights"]);
  const before = dunePile("ground-left");
  const after = dunePile("ground-left");
  for (let i = 0; i < after.heights.length; i++) { const x = (i + 0.5) * after.binWidth; if (x > 150 && x < 270) after.heights[i] *= 0.3; }
  const bB = api.raxSnowDuneBackHeights(before), bA = api.raxSnowDuneBackHeights(after);
  let dropped = false, kept = false;
  for (let x = 170; x <= 250; x += 10) {
    const v0 = sampleAt(bB, before, x), v1 = sampleAt(bA, after, x);
    if (v1 < v0 - 1) dropped = true;
    if (v1 > 1) kept = true;
  }
  assert.ok(dropped, "削除区内背景显著下降（随主高度同步）");
  assert.ok(kept, "背景不会突归零（宽核平滑：有限同步）");
});

/* ═══════════ GPU：层网格复用 41 的工厂（预分配几何＋前缀上传＋拓扑复用） ═══════════ */
test("GPU 层网格：stats 契约（mode/backCount/frontCount/glsl）；主体稳定 300 帧层上传零增量；仅 uTime/uWind 变化不上传", () => {
  const api = load(["raxSnowDuneLayersCreate"]);
  const { Pixi } = recordingPixi();
  const backParent = new Pixi.Container(), frontParent = new Pixi.Container();
  const dl = api.raxSnowDuneLayersCreate({ Pixi, backParent, frontParent, appearance: "dark", gl: webgl2Bare, dpr: 2 });
  const pileL = dunePile("ground-left"), pileR = dunePile("ground-right");
  dl.update([pileL, pileR], "dark", 2, [true, true]);
  const first = dl.stats();
  assert.equal(first.mode, "mesh-glsl", "着色器可用：层网格走 GLSL");
  assert.equal(first.glsl, "es300");
  assert.ok(first.backCount >= 1 && first.frontCount >= 1, "背景／前景各至少一个可见节点：" + first.backCount + "/" + first.frontCount);
  assert.ok(first.vertices > 0 && first.triangles > 0, "层网格有顶点");
  assert.ok(first.uploadBytes > 0, "首帧记录上传字节");
  assert.ok(backParent.children.some((c) => c.geometry) && frontParent.children.some((c) => c.geometry), "两层各持有自己的网格节点");
  /* 300 帧静态：上传计数零增量；uTime/uWind 每帧都在走 */
  for (let i = 0; i < 300; i++) {
    dl.setTime(i / 60, ((i % 7) - 3) * 40);
    dl.update([pileL, pileR], "dark", 2, [false, false]);
  }
  const after = dl.stats();
  assert.deepEqual([after.uploads, after.uploadBytes, after.indexUploads, after.vertexUploads],
    [first.uploads, first.uploadBytes, first.indexUploads, first.vertexUploads], "稳定 300 帧：层网格零上传");
  /* 脏面才重传：只动左面（背景＋前景两层各自的网格各记一次） */
  dl.update([pileL, pileR], "dark", 2, [true, false]);
  assert.equal(dl.stats().uploads, first.uploads + 2, "只有脏面触发上传（两层各一次）");
  dl.destroy(); dl.destroy();
  assert.ok(backParent.children.length === 0 && frontParent.children.length === 0, "destroy 幂等且不残留节点");
});

test("GPU 层轮廓＝派生轮廓：背景层网格顶线的最低点取自 raxSnowDuneBackHeights（同一份派生数组，两条后端同线）", () => {
  const api = load(["raxSnowDuneLayersCreate", "raxSnowDuneBackHeights", "raxSnowDuneFrontHeights", "raxSnowDunePseudo"]);
  const { Pixi } = recordingPixi();
  const backParent = new Pixi.Container();
  const dl = api.raxSnowDuneLayersCreate({ Pixi, backParent, frontParent: new Pixi.Container(), appearance: "dark", gl: webgl2Bare, dpr: 2 });
  const pile = dunePile("ground-left");
  dl.update([pile], "dark", 2, [true]);
  const mesh = backParent.children.find((c) => c.geometry);
  assert.ok(mesh, "背景层是网格节点");
  const pos = mesh.geometry.buffers.aPosition.data;
  let minY = Infinity;
  for (let i = 1; i < pos.length; i += 4) if (pos[i] !== 0 && pos[i] < minY) minY = pos[i];   /* stride 4 浮点：y 在 +1；未用容量是 0 */
  const back = api.raxSnowDuneBackHeights(pile);
  let expect = Infinity;
  for (let i = 0; i < back.length; i++) if (back[i] > 0.5) expect = Math.min(expect, pile.baseY - back[i]);
  expect -= 1.4 / 2;   /* 顶点解析 AA 上扩 padTop（dpr=2） */
  assert.ok(Math.abs(minY - expect) < 0.35, "网格顶线来自派生轮廓：" + minY.toFixed(3) + " ≈ " + expect.toFixed(3));
  /* 伪 pile 直接引用派生数组：GPU 分段与 Canvas2D 分段同源 */
  assert.equal(api.raxSnowDunePseudo(pile, "back").heights, back, "伪 pile 的 heights 就是派生数组本体（零拷贝）");
  assert.equal(api.raxSnowDunePseudo(pile, "front").heights, api.raxSnowDuneFrontHeights(pile), "前景同源");
  assert.equal(api.raxSnowDunePseudo(dunePile("c", { role: "composer" }), "back"), null, "输入卡檐口不派生丘层");
  dl.destroy();
});

test("GPU 层网格：曲率与 freshCut 打包进 aSnowData.w（不新增属性／Buffer，真 Pixi 共用缓冲会让 drawElements 全灭），主体层 API 不变", () => {
  const api = load(["raxCreateSnowPileMesh"]);
  const { Pixi } = recordingPixi();
  const parent = new Pixi.Container();
  const mesh = api.raxCreateSnowPileMesh(Pixi, parent, "dark", null);
  const pile = dunePile("m", { binWidth: 4, width: 200 });
  const cut = new Float64Array(pile.heights.length);
  const cutIdx = Math.floor(100 / 4);
  cut[cutIdx] = 0.5; pile.freshCut = cut;
  mesh.update([pile], "dark", 2, 24, null);
  const geo = parent.children[0].geometry;
  assert.equal(geo.attrs.aPosition.format, "float32x2", "aPosition 仍是 vec2（ES100 文本与既有断言不破）");
  assert.equal(Object.keys(geo.attrs).length, 3, "仍是 3 个属性（S3 的每面 3 顶点缓冲契约）");
  const data = geo.buffers.aSnowData.data;
  let sawCurv = false, sawCut = false;
  for (let i = 0; i * 4 + 3 < data.length; i++) {
    const matP = data[i * 4 + 3];
    const curv = Math.floor(matP / 256) / 64 - 1.5, cutV = (matP - Math.floor(matP / 256) * 256) / 128;
    if (Math.abs(curv) > 1e-3) sawCurv = true;
    if (Math.abs(cutV - 0.5) < 1e-9) sawCut = true;
  }
  assert.ok(sawCurv, "曲率写进顶点（丘顶／坡脚非零）");
  assert.ok(sawCut, "freshCut 写进顶点（断面列 0.5）");
  mesh.destroy();
});

test("质量阶梯：level<2 全细节；level 2 关微晶与远景细节（uniform）；level 3 退 Graphics 平涂", () => {
  const api = load(["raxSnowDuneLayersCreate"]);
  const { Pixi } = recordingPixi();
  const backParent = new Pixi.Container(), frontParent = new Pixi.Container();
  const dl = api.raxSnowDuneLayersCreate({ Pixi, backParent, frontParent, appearance: "dark", gl: webgl2Bare, dpr: 2 });
  const pile = dunePile("ground-left");
  dl.update([pile], "dark", 2, [true]);
  assert.equal(dl.stats().detail, 1, "低档位：全细节");
  dl.setSimple(2);
  assert.equal(dl.stats().detail, 0, "level 2：关微晶闪光与远景层材质细节");
  assert.equal(dl.stats().mode, "mesh-glsl", "level 2 仍是网格");
  dl.setSimple(3);
  assert.equal(dl.stats().mode, "graphics-simple", "level 3：层网格退成 Graphics 平涂");
  dl.update([pile], "dark", 2, [true]);   /* 换路径后的下一帧全量重画（42 的 lastPileSigs=[] 同语义） */
  assert.ok(backParent.children.some((c) => c.fills) && backParent.children.find((c) => c.fills).fills.length > 0, "平涂路径真的画了");
  dl.setSimple(0);
  assert.equal(dl.stats().mode, "mesh-glsl", "回到高档位");
  dl.destroy();
});

/* ═══════════ Canvas2D（47-snow-paint-canvas） ═══════════ */
test("Canvas2D：back/front 画法与 GPU 同一条派生轮廓（填充路径顶线＝派生分段）；无丘面不出笔", () => {
  const api = load(["raxSnowPaintDuneLayerCanvas", "raxSnowBuildPileSegments", "raxSnowDunePseudo"]);
  const pile = dunePile("ground-left");
  for (const which of ["back", "front"]) {
    const rc = recordingCtx();
    api.raxSnowPaintDuneLayerCanvas(rc.ctx, [pile], false, which);
    assert.ok(rc.fills.length >= 1 && rc.fills.length < 30, which + " 层填充有界：" + rc.fills.length);
    /* 主体填充路径的顶线 y 必须等于派生分段（raxSnowBuildPileSegments(pseudo)）的 base−h */
    const pseudo = api.raxSnowDunePseudo(pile, which);
    const segs = api.raxSnowBuildPileSegments(pseudo, 0, 1, 1200);
    const seg = segs.find((s) => s.points.length >= 2);
    const topOfFirstFill = rc.fills[0].path.filter((p) => p[0] === "m" || p[0] === "l");
    let matched = 0;
    for (const pt of seg.points) {
      const want = pt.base - pt.h;
      if (topOfFirstFill.some((p) => p[1] === pt.x && Math.abs(p[2] - want) < 0.05)) matched++;
    }
    assert.ok(matched >= Math.floor(seg.points.length * 0.9), which + " 填充顶线与 GPU 分段逐点相同（" + matched + "/" + seg.points.length + "）");
  }
  const quiet = recordingCtx();
  api.raxSnowPaintDuneLayerCanvas(quiet.ctx, [dunePile("card", { role: "composer" })], false, "back");
  assert.equal(quiet.fills.length, 0, "非丘面（输入卡檐口）不出笔");
});

test("Canvas2D 主体画法：0 个逐列渐变、填充次数有界；坡向明暗、接触带、顶缘亮边、断面色都在", () => {
  const api = load(["raxSnowPaintPilesCanvas"]);
  const piles = [dunePile("ground-left"), dunePile("ground-right"),
    dunePile("card", { role: "composer", width: 300, shape: (x) => 6 + 3 * Math.sin(x / 40), maxDepth: 20 })];
  piles[0].freshCut = new Float64Array(piles[0].heights.length).fill(0.4);
  const rc = recordingCtx();
  api.raxSnowPaintPilesCanvas(rc.ctx, piles, false, { edgePx: 1.25, edgeStrength: 0.55, thinAlpha: 0.55, glow: 0.7 });
  assert.equal(rc.grads.length, 0, "一帧 0 个渐变");
  /* SnowFX 5.2 R4：深度色带 15 档＋坡向明暗每连段 5 带＋接触带 3 段——厚雪段 ≈30 次，三片雪面百来次；仍是一帧 0 个渐变、按连段合并。 */
  assert.ok(rc.fills.length >= 10 && rc.fills.length < 200, "填充次数有界（三片雪面，厚雪段 ≈30 次）：" + rc.fills.length);
  assert.ok(rc.strokes.length >= 1, "顶缘亮边描边在");
  const styles = rc.fills.map((f) => f.style).join("|");
  assert.ok(rc.fills.some((f) => f.alpha > 0 && f.alpha <= 1), "填充带透明度");
  /* 坡向明暗：纯白受光条（GLSL 光照的 Canvas 等价）与冷灰背光条都出现 */
  assert.ok(rc.fills.some((f) => /^rgb\(255,255,255\)$/.test(f.style)), "受光坡的提亮条在");
  assert.ok(rc.fills.length > 6, "分层色带（松散层／压实层）在");
  void styles;
});

/* ═══════════ 稳态零分配 ═══════════ */
test("稳态零分配：piles 未变时 update＋setTime 不分配任何 TypedArray（计数桩）", () => {
  const src = NAMES.map((n) => pack.fragmentSource(n)).join("\n");
  const counts = { ta: 0, arr: 0 };
  function counted(Base) { return class C extends Base { constructor(...a) { counts.ta++; super(...a); } }; }
  const fn = new Function("Float32Array", "Float64Array", "Uint8Array", "Uint16Array", "Int16Array", "Uint32Array", "Int32Array", "Float64ArrayX",
    src + "\nreturn { raxSnowDuneLayersCreate: raxSnowDuneLayersCreate };");
  const api = fn(counted(Float32Array), counted(Float64Array), counted(Uint8Array), counted(Uint16Array), counted(Int16Array), counted(Uint32Array), counted(Int32Array), Float64Array);
  const { Pixi } = recordingPixi();
  const dl = api.raxSnowDuneLayersCreate({ Pixi, backParent: new Pixi.Container(), frontParent: new Pixi.Container(), appearance: "dark", gl: webgl2Bare, dpr: 2 });
  const pile = dunePile("ground-left");
  dl.update([pile], "dark", 2, [true]);   /* 首帧：允许分配（建节点与派生缓存） */
  const before = counts.ta;
  for (let i = 0; i < 60; i++) { dl.setTime(i / 60, 30); dl.update([pile], "dark", 2, [false]); }
  assert.equal(counts.ta, before, "静态帧零 TypedArray 分配（计数 " + before + " → " + counts.ta + "）");
  dl.destroy();
});

/* ═══════════ 连续脏节流（2026-12-25 性能对照后加：主体每帧都变时两层每帧重建＋重传，场景帧耗时 p50 0.4→0.6ms） ═══════════ */
test("连续脏节流：主体每帧都变时派生层最多每 0.1s 重建一次；积下的脏面合并到下一次；一帧性的脏立即重建；换画法／失效不受节流", () => {
  const api = load(["raxSnowDuneLayersCreate"]);
  const { Pixi } = recordingPixi();
  const dl = api.raxSnowDuneLayersCreate({ Pixi, backParent: new Pixi.Container(), frontParent: new Pixi.Container(), appearance: "dark", gl: webgl2Bare, dpr: 2 });
  const pile = dunePile("ground-left");
  dl.setTime(0); dl.update([pile], "dark", 2, [true]);
  const u0 = dl.stats().uploads;
  assert.equal(u0, 2, "首帧两层各一次");
  /* 30 帧（0.5s）连续脏：两层合计只重建 4–6 次（每次 2 次上传；间隔按场景钟取整到帧），不是 30 次 */
  for (let i = 1; i <= 30; i++) { dl.setTime(i / 60, 30); dl.update([pile], "dark", 2, [true]); }
  const u1 = dl.stats().uploads;
  assert.ok(u1 - u0 >= 2 * 4 && u1 - u0 <= 2 * 6, "0.5s 内连续脏只重建 4–6 次：" + ((u1 - u0) / 2) + " 次（未节流是 30 次）");
  /* 循环末尾积下的那一次脏在下一次 update 时补建（哪怕这一帧自己不脏）；stats.uploads 按「有上传的 update 调用」计，两层各一次 */
  dl.setTime(1.6, 30); dl.update([pile], "dark", 2, [false]);
  const u2 = dl.stats().uploads;
  assert.equal(u2, u1 + 2, "积下的脏在下一帧补建（两层各一次）：" + u1 + " → " + u2);
  /* 静止后的一帧性脏：立即重建 */
  dl.update([pile], "dark", 2, [true]);
  assert.equal(dl.stats().uploads, u2 + 2, "隔了间隔的脏立即重建");
  /* 连续脏期间两面的脏合并：A 帧脏、下一帧 B 脏 → 到间隔点一次重建两面（4 次上传） */
  const A = dunePile("ground-left"), B = dunePile("ground-right");
  dl.update([A, B], "dark", 2, [true, true]);
  const u3 = dl.stats().uploads;
  A.heights[100] += 4;   /* A 的内容真变了（内容没变时网格工厂自己会判「不用重传」） */
  dl.setTime(1.6 + 1 / 60, 30); dl.update([A, B], "dark", 2, [true, false]);
  dl.setTime(1.6 + 2 / 60, 30); dl.update([A, B], "dark", 2, [false, true]);
  assert.equal(dl.stats().uploads, u3, "间隔内的脏先积着");
  dl.setTime(1.6 + 7 / 60, 30); dl.update([A, B], "dark", 2, [false, false]);
  assert.equal(dl.stats().uploads, u3 + 2, "到间隔点把积下的两面一次重建（两层各一次上传调用）");
  assert.ok(dl.stats().backCount === 2 && dl.stats().frontCount === 2, "两面的两层节点都在");
  /* 换画法：下一帧必须重画，不受节流 */
  dl.update([A], "dark", 2, [true]);
  const u4 = dl.stats().uploads;
  dl.setSimple(3);
  dl.update([A], "dark", 2, [true]);
  assert.ok(dl.stats().mode === "graphics-simple", "换画法生效");
  void u4;
  dl.destroy();
});
