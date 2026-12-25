"use strict";
/* SnowFX 5.2 R2 · 场景级夹具：真实 42-scene（＋它按名序依赖的渲染分片）跑在迷你 Pixi 桩上——Graphics 记录路径与填充，
 * 没有真渲染器；渲染器本帧是否渲染了图层由 renderFrame() 替它走一遍 onRender（Pixi 8.23 的两阶段提交：
 * scene.render() 只把几何记进 Graphics，onRender 回调到了才算「渲染器已提交」）。
 * 与 theme-snowfx-52-plow-wave 的内联夹具同款，抽出来给多个 R2 集成用例共用。 */
const fs = require("node:fs");
const path = require("node:path");
const pack = require("./theme-pack-load.cjs");

const SCENE_NAMES = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics",
  "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "40-scene-assets", "25-snow-density", "26-wave-mesh",
  "46-snow-material", "41-scene-pile-mesh", "42-scene", "44-snow-ladder", "45-snow-flake-batch"];
const RENDER_ALL = ["02-core", "10-snow-physics", "11-render", "14-snow-input", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice",
  "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "31-mouse-snow", "48-render-report", "24-mpm-auto-mode", "39-snow-display",
  "43-decor-layout", "46-snow-material", "47-snow-paint-canvas", "40-scene-assets", "41-scene-pile-mesh", "42-scene", "44-snow-ladder", "45-snow-flake-batch"];

function load(names, exported, globals) {
  const g = Object.assign({ ZU_TOKENS: pack.PACK_TOKENS }, globals || {});
  const keys = Object.keys(g);
  return new Function(...keys, names.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => g[k]));
}
function loadStrict(exported) {
  return new Function("ZU_TOKENS", '"use strict";\n' + RENDER_ALL.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(pack.PACK_TOKENS);
}

function miniPixi(opts) {
  class Node {
    constructor() { this.children = []; this.parent = null; this.visible = true; this.alpha = 1; this.renderable = true; this.destroyed = false; this.label = "";
      this.position = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }; this.scale = { x: 1, y: 1, set(x, y) { this.x = x; this.y = y; } }; }
    addChild(c) { c.parent = this; this.children.push(c); return c; }
    destroy() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.children = []; this.destroyed = true; }
  }
  class Sprite extends Node {
    constructor(tex) { super(); this.texture = tex; this.anchor = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }; this.rotation = 0; this.tint = 0xffffff; this.blendMode = "normal"; }
    set width(v) {} get width() { return 0; } set height(v) {} get height() { return 0; }
  }
  const graphics = [];
  class Graphics extends Node {
    constructor() { super(); this.ops = []; this.fills = []; this.strokes = []; graphics.push(this); }
    clear() { this.ops = []; return this; }
    moveTo(x, y) { this.ops.push(["m", x, y]); return this; } lineTo(x, y) { this.ops.push(["l", x, y]); return this; }
    quadraticCurveTo(cx, cy, x, y) { this.ops.push(["q", cx, cy, x, y]); return this; } closePath() { this.ops.push(["z"]); return this; }
    fill(o) { this.fills.push({ ops: this.ops.slice(), o }); this.ops = []; return this; }
    stroke(o) { this.strokes.push({ ops: this.ops.slice(), o }); this.ops = []; return this; }
    circle() { return this; } ellipse() { return this; } rect(x, y, w, h) { this.ops.push(["r", x, y, w, h]); return this; } roundRect() { return this; }
  }
  class Buffer { constructor(d) { this.data = d; } update() {} }
  class Geometry { constructor(o) { this.buffers = {}; for (const [k, a] of Object.entries(o.attributes)) this.buffers[k] = new Buffer(a.buffer); this.index = new Buffer(o.indexBuffer); this.indexCount = 0; } }
  class Shader { static from(o) { const g = {}; for (const [gk, gv] of Object.entries(o.resources || {})) g[gk] = gv && typeof gv === "object" && Object.values(gv).every((x) => x && typeof x === "object" && "value" in x) ? { uniforms: Object.fromEntries(Object.entries(gv).map(([uk, uv]) => [uk, uv.value])) } : gv; return new Shader(g); } constructor(r) { this.resources = r; } }
  class Mesh extends Node { constructor(o) { super(); this.geometry = o.geometry; this.shader = o.shader; } }
  class CanvasSource { constructor(o) { this.resource = o.resource; this.resolution = 1; this.pixelWidth = 1024; this.pixelHeight = 256; this.width = 512; this.height = 128; } }
  class Rectangle { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } }
  class Texture { constructor(o) { this.source = o && o.source; this.frame = o && o.frame; } static from(cv) { return new Texture({ source: new CanvasSource({ resource: cv }) }); } destroy() {} }
  const fakeCtx = () => ({ save() {}, restore() {}, scale() {}, translate() {}, rotate() {}, clip() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {},
    arc() {}, ellipse() {}, rect() {}, roundRect() {}, fill() {}, stroke() {}, fillRect() {}, createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} }) });
  const doc = { createElement: () => ({ width: 0, height: 0, style: {}, setAttribute() {}, getContext: fakeCtx }), createElementNS: () => ({ style: {} }) };
  /* mesh=false（缺省）：不暴露 Mesh／Geometry／Shader——41／26 的「能否建网格」只看这三个类在不在，迷你桩没有真缓冲，
   * 给了就会走网格路径然后在 getBuffer 上炸；不给则两条后端都走 Graphics 回退画法。 */
  const Pixi = { Container: Node, Sprite, Graphics, CanvasSource, Texture, Rectangle };
  if (opts && opts.mesh) { Pixi.Geometry = Geometry; Pixi.Shader = Shader; Pixi.Mesh = Mesh; }
  return { Pixi, doc, graphics };
}
function loadFxBatch() {
  const src = fs.readFileSync(path.join(pack.ROOT, "src/theme-engine/runtime/fx-batch.js"), "utf8");
  return new Function(src + "\nreturn { raxCreateInstancedQuadBatch: raxCreateInstancedQuadBatch };")();
}
const emptySnapshot = (extra) => Object.assign({ piles: [], flakes: [], balls: [], snowmen: [], trees: [], buddies: [], gifts: [], flyingGifts: [], prizes: [],
  cannons: [], parachutes: [], clumps: [], glints: [], sparkles: [], bursts: [], auroras: [], meteors: [], ladders: [] }, extra || {});
/* 场景：视口 viewport（缺省 400×340，地面 y=300），雪浪画在 fx 层（findFx 能找到挂 onRender 的那一层）。 */
function sceneWith(snapshot, opts) {
  const o = opts || {};
  const api = load(SCENE_NAMES, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: o.dpr || 1 }, FX: loadFxBatch() });
  const { Pixi, doc, graphics } = miniPixi();
  let current = snapshot;
  const vp = o.viewport || { width: 400, height: 340 };
  const host = { appearance: o.appearance || "dark", surfaces: [{ rect: { x: 0, y: 0, width: vp.width, height: vp.height } }], viewport: { width: vp.width, height: vp.height },
    snowViewport: { x: 0, y: 0, width: vp.width, height: vp.height }, hardZones: [], readingZones: [] };
  const clock = { value: 0 };
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => current }, host, now: () => clock.value, flakePath: o.flakePath || "instanced" });
  /* 缺省不给 GL（o.gl 可传）：迷你 Pixi 没有真缓冲，雪堆与雪浪都走 Graphics 回退画法——与 Canvas2D 同一条「路径几何」口径。 */
  scene.mount({ app: { renderer: { resolution: o.dpr || 1, gl: o.gl === undefined ? null : o.gl } }, stage });
  return { scene, clock, graphics, stage, api, set: (snap) => { current = snap; } };
}
/* scene.render() 之后替渲染器走一遍 onRender（渲染组每渲染一次回调一次；回调自摘，这里也照摘）。 */
function renderFrame(s) {
  s.scene.render();
  const walk = (n) => { if (!n) return; if (typeof n.onRender === "function") { const f = n.onRender; n.onRender = null; f.call(n); } for (const c of n.children) walk(c); };
  walk(s.stage);
}
/* 记录型 2D 上下文：fill／stroke 连路径、透明度、样式一起记（Canvas2D 回退后端的取证口）。 */
function recorder() {
  const fills = [], strokes = [];
  let path = [], alpha = 1, style = null;
  const ctx = { set globalAlpha(v) { alpha = v; }, get globalAlpha() { return alpha; }, set fillStyle(v) { style = v; }, get fillStyle() { return style; },
    set strokeStyle(v) { style = v; }, get strokeStyle() { return style; }, lineWidth: 1, lineCap: "butt", lineJoin: "miter",
    setTransform() {}, clearRect() {}, save() {}, restore() {}, scale() {}, translate() {}, rotate() {}, beginPath() { path = []; },
    moveTo(x, y) { path.push(["m", x, y]); }, lineTo(x, y) { path.push(["l", x, y]); }, quadraticCurveTo(cx, cy, x, y) { path.push(["q", cx, cy, x, y]); },
    bezierCurveTo(a, b, cx, cy, x, y) { path.push(["c", a, b, cx, cy, x, y]); }, closePath() { path.push(["z"]); },
    fill() { fills.push({ path: path.slice(), alpha, style }); }, stroke() { strokes.push({ path: path.slice(), alpha, style }); },
    arc(x, y, r) { path.push(["a", x, y, r]); }, ellipse() {}, rect() {}, roundRect() {}, fillRect() {}, drawImage() {}, clip() {}, measureText() { return { width: 8 }; },
    createLinearGradient(x0, y0, x1, y1) { const g = { y0, y1, stops: [] }; g.addColorStop = (o, c) => g.stops.push([o, c]); return g; },
    createRadialGradient() { const g = { stops: [] }; g.addColorStop = (o, c) => g.stops.push([o, c]); return g; } };
  return { ctx, fills, strokes };
}

module.exports = { SCENE_NAMES, RENDER_ALL, load, loadStrict, miniPixi, loadFxBatch, emptySnapshot, sceneWith, renderFrame, recorder };
