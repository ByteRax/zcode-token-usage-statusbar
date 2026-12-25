"use strict";
/* SnowFX 5.2 R2 · RV-VIS（视觉轮）后端一致性回归：
 *   1. 质量档 3（一维雪浪）→ 2（密度网格）切换后，上一帧画进 Graphics 的一维雪浪必须被清掉——
 *      否则旧雪浪残影与新雪浪叠画（双重雪影），直到补丁消失。
 *   2. 密度小纹理的 alpha 通道不得携带活动度：vendored Pixi 的 CanvasSource 缺省
 *      alphaMode="premultiply-alpha-on-upload"，rgb 通道会被 alpha 缩放——rho／动量整场失真
 *      （静止雪浪的实体层直接掉到阈值之下、动量通道出现假速度）。
 *   3. 27 的连续脏节流在场景钟回拨（curT < lastRebuildT）时必须作废间隔立即重建。
 * 这些用例全部跑在 Node 记录桩上（不依赖真 GL）；真编译守卫在 theme-snowfx-52r2-wave-glsl。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

/* 39（一维轮廓与配色）＋ 25（密度场）＋ 26（绘制三路径）。 */
const WAVE_NAMES = ["39-snow-display", "25-snow-density", "26-wave-mesh"];
function loadWave(exported) {
  const source = WAVE_NAMES.map((n) => pack.fragmentSource(n)).join("\n");
  return new Function(source + "\nreturn {" + exported.join(",") + "};")();
}
const DUNE_NAMES = ["27-dune-layers", "39-snow-display", "41-scene-pile-mesh", "46-snow-material"];
function loadDune(exported) {
  const source = DUNE_NAMES.map((n) => pack.fragmentSource(n)).join("\n");
  return new Function(source + "\nreturn {" + exported.join(",") + "};")();
}

/* ---- 迷你 Pixi（mesh 模式）：CanvasSource／Texture／Shader／Geometry／Mesh 都给，2D 上下文带
 * createImageData／putImageData（26 的 canMesh 判据），putImageData 截获密度纹理字节。 ---- */
function wavePixi() {
  const putImages = [];
  class Node { constructor() { this.children = []; this.parent = null; this.visible = true; this.destroyed = false; this.label = "";
    this.position = { x: 0, y: 0, set() { } }; this.scale = { x: 1, y: 1, set() { } }; }
    addChild(c) { c.parent = this; this.children.push(c); return c; }
    destroy() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.children = []; this.destroyed = true; } }
  class Buffer { constructor(data) { this.data = data; } update() { } }
  class Geometry { constructor(o) { this.buffers = {}; for (const [k, a] of Object.entries(o.attributes)) this.buffers[k] = new Buffer(a.buffer);
    this.index = new Buffer(o.indexBuffer); this.indexCount = 0; } }
  class Shader { constructor(r) { this.resources = r; }
    static from(o) { const g = {}; for (const [gk, gv] of Object.entries(o.resources || {})) g[gk] = gv && typeof gv === "object" && Object.values(gv).every((x) => x && typeof x === "object" && "value" in x) ? { uniforms: Object.fromEntries(Object.entries(gv).map(([uk, uv]) => [uk, uv.value])) } : gv; return new Shader(g); }
    destroy() { } }
  class Mesh extends Node { constructor(o) { super(); this.geometry = o.geometry; this.shader = o.shader; } }
  class CanvasSource { constructor(o) { this.resource = o.resource; this.resolution = 1; } update() { } destroy() { } }
  class Texture { constructor(o) { this.source = o && o.source; } destroy() { } }
  class Graphics extends Node { constructor() { super(); this.ops = []; this.fills = []; this.strokes = []; }
    clear() { this.ops = []; this.fills = []; this.strokes = []; return this; }
    moveTo(x, y) { this.ops.push(["m", x, y]); return this; } lineTo(x, y) { this.ops.push(["l", x, y]); return this; }
    quadraticCurveTo(cx, cy, x, y) { this.ops.push(["q", cx, cy, x, y]); return this; } closePath() { this.ops.push(["z"]); return this; }
    fill(o) { this.fills.push({ ops: this.ops.slice(), o }); this.ops = []; return this; }
    stroke(o) { this.strokes.push({ ops: this.ops.slice(), o }); this.ops = []; return this; }
    circle() { return this; } ellipse() { return this; } rect() { return this; } roundRect() { return this; } }
  const doc = { createElement() {
    return { width: 0, height: 0, getContext() {
      return { createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
        putImageData(img) { putImages.push(img); } };
    } };
  } };
  return { Pixi: { Container: Node, Graphics, Geometry, Shader, Mesh, CanvasSource, Texture }, doc, putImages };
}

/* MPM 补丁视图：一撮同位重质量点（实体）＋周围零星点（松散），静止（速度 0）。 */
function wavePatch() {
  const count = 46, pos = new Float32Array(count * 2), mass = new Float64Array(count).fill(1), vel = new Float32Array(count * 2);
  for (let i = 0; i < 40; i++) { pos[i * 2] = 46 + (i % 5) * 0.8; pos[i * 2 + 1] = 42 + Math.floor(i / 5) * 0.7; }
  for (let i = 40; i < count; i++) { pos[i * 2] = 30 + i; pos[i * 2 + 1] = 47; }
  return { count, positions: pos, masses: mass, velocities: vel, x0: 0, x1: 96, patchHeight: 50, floorY: 300, dir: 1 };
}

test("RV-1 质量档切换：一维雪浪（level 3）→ 密度网格（level 2）后，上一帧画进 Graphics 的一维雪浪必须被清掉", () => {
  const api = loadWave(["raxSnowCreateWaveMesh"]);
  const { Pixi, doc } = wavePixi();
  const parent = new Pixi.Container();
  const gfx = new Pixi.Graphics();
  parent.addChild(gfx);
  const wm = api.raxSnowCreateWaveMesh({ Pixi, parent, gfx, document: doc, gl: null, appearance: "dark" });
  assert.equal(wm.stats().mode, "mesh-glsl", "桩给齐 Mesh／CanvasSource：走密度网格路径");
  const patch = wavePatch();
  const r1 = wm.render(patch, {});
  assert.ok(r1.drawn, "网格路径画了雪浪");
  assert.equal(gfx.fills.length, 0, "网格路径不动 Graphics");
  wm.setQuality(3);
  const r3 = wm.render(patch, {});
  assert.ok(r3.drawn, "一维回退路径画了雪浪");
  assert.ok(gfx.fills.length > 0, "一维雪浪真的画进了 Graphics（" + gfx.fills.length + " 次填充）");
  wm.setQuality(2);
  const r2 = wm.render(patch, {});
  assert.ok(r2.drawn, "回到网格路径仍画雪浪");
  assert.equal(gfx.fills.length, 0, "切换瞬间旧的一维雪浪已从 Graphics 清掉（不得与新雪浪叠画）");
  wm.destroy();
});

test("RV-2 密度纹理打包：写进纹理的格 alpha 必须恒 255（CanvasSource 缺省预乘上传会把 rgb 缩进 alpha，rho／动量整场失真）", () => {
  const api = loadWave(["raxSnowCreateWaveMesh"]);
  const { Pixi, doc, putImages } = wavePixi();
  const wm = api.raxSnowCreateWaveMesh({ Pixi, parent: new Pixi.Container(), gfx: new Pixi.Graphics(), document: doc, gl: null, appearance: "dark" });
  const patch = wavePatch();
  const r = wm.render(patch, {});
  assert.ok(r.drawn, "网格路径画了雪浪（密度纹理已打包）");
  assert.ok(putImages.length >= 1, "密度纹理已 putImageData");
  const img = putImages[putImages.length - 1];
  const maxCols = 80;
  let rhoCells = 0, badAlpha = 0, worst = 255;
  for (let rRow = 0; rRow < img.height - 1; rRow++) {
    for (let c = 0; c < img.width - 1; c++) {
      const z = (rRow * maxCols + c) * 4;
      if (img.data[z] <= 0) continue;   /* 只看有密度的格 */
      rhoCells++;
      if (img.data[z + 3] !== 255) { badAlpha++; worst = Math.min(worst, img.data[z + 3]); }
    }
  }
  assert.ok(rhoCells > 4, "场里有实体格（" + rhoCells + " 格）");
  assert.equal(badAlpha, 0, "有密度的格 alpha 必须是 255（预乘上传下 alpha≠255 会把 rho 与动量按活动度缩放）；最暗 " + worst);
  wm.destroy();
});

/* ---- 27：场景钟回拨 ---- */
function dunePixi() {
  class Node { constructor() { this.children = []; this.parent = null; this.visible = true; this.destroyed = false; this.label = "";
    this.position = { x: 0, y: 0, set() { } }; this.scale = { x: 1, y: 1, set() { } }; }
    addChild(c) { c.parent = this; this.children.push(c); return c; }
    destroy() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.children = []; this.destroyed = true; } }
  class Buffer { constructor(data) { this.data = data; this.calls = []; } update(size, offset) { this.calls.push([size, offset]); } }
  class Geometry { constructor(o) { this.buffers = {}; for (const [k, a] of Object.entries(o.attributes)) this.buffers[k] = new Buffer(a.buffer);
    this.index = new Buffer(o.indexBuffer); this.indexCount = 0; }
    getBuffer(name) { return this.buffers[name]; } getIndex() { return this.index; } }
  class Shader { constructor(r) { this.resources = r; }
    static from(o) { const g = {}; for (const [gk, gv] of Object.entries(o.resources || {})) g[gk] = gv && typeof gv === "object" && Object.values(gv).every((x) => x && typeof x === "object" && "value" in x) ? { uniforms: Object.fromEntries(Object.entries(gv).map(([uk, uv]) => [uk, uv.value])) } : gv; return new Shader(g); }
    destroy() { } }
  class Mesh extends Node { constructor(o) { super(); this.geometry = o.geometry; this.shader = o.shader; } }
  class Graphics extends Node { constructor() { super(); this.fills = []; }
    clear() { this.fills = []; return this; } moveTo() { return this; } lineTo() { return this; } quadraticCurveTo() { return this; }
    closePath() { return this; } fill(o) { this.fills.push(o); return this; } stroke() { return this; }
    circle() { return this; } ellipse() { return this; } rect() { return this; } roundRect() { return this; } }
  return { Pixi: { Container: Node, Graphics, Geometry, Shader, Mesh } };
}
const webgl2Bare = { VERSION: 1, getParameter: () => "WebGL 2.0 (OpenGL ES 3.0 Chromium)" };
function dunePile(id) {
  const bw = 3, width = 420, baseY = 200, n = Math.round(width / bw);
  const heights = new Float64Array(n);
  for (let i = 0; i < n; i++) { const x = i * bw + bw / 2; heights[i] = Math.max(0, 40 * Math.exp(-0.5 * Math.pow((x - 120) / 70, 2)) + 1.2); }
  const duneZone = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (heights[i] >= 3) duneZone[i] = 1;
  return { id, epoch: 1, paneKey: "t", role: "ground", subtype: null, layerKey: null,
    x0: 0, x1: width, top: 0, baseY, raised: null, radii: null, supportSpan: null, occluders: [],
    allowed: null, maxDepth: 44, binWidth: bw,
    binEdges: Array.from({ length: n }, (_, i) => [i * bw, (i + 1) * bw]),
    baseProfile: new Float64Array(n).fill(baseY), capProfile: new Float64Array(n).fill(70),
    displayCap: 0, bankFill: null, heights, density: new Float64Array(n).fill(1.3), compaction: new Float64Array(n),
    freshCut: null, duneZone };
}

test("RV-3 场景钟回拨：setTime 回拨后节流间隔作废，下一次连续脏立即重建（不得在回拨幅度内冻住派生层）", () => {
  const api = loadDune(["raxSnowDuneLayersCreate"]);
  const { Pixi } = dunePixi();
  const dl = api.raxSnowDuneLayersCreate({ Pixi, backParent: new Pixi.Container(), frontParent: new Pixi.Container(), appearance: "dark", gl: webgl2Bare, dpr: 2 });
  const pile = dunePile("ground-left");
  dl.setTime(10);
  dl.update([pile], "dark", 2, [true]);
  const u0 = dl.stats().uploads;
  assert.equal(u0, 2, "首帧两层各一次");
  pile.heights[100] += 3;   /* 主体连续变化：节流期内积着 */
  dl.setTime(10.05);
  dl.update([pile], "dark", 2, [true]);
  assert.equal(dl.stats().uploads, u0, "间隔内的连续脏先积着（节流生效）");
  pile.heights[100] += 3;
  dl.setTime(9.9);   /* 场景钟回拨（挂起恢复／重挂载）：0.1s 间隔语义已失效 */
  dl.update([pile], "dark", 2, [true]);
  assert.equal(dl.stats().uploads, u0 + 2, "回拨后的连续脏立即重建（两层各一次），不再被负间隔冻住");
  dl.destroy();
});
