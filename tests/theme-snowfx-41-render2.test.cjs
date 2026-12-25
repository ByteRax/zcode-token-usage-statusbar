"use strict";
/* SnowFX 4.1 · 渲染批第二批（照片级图集重绘＋资源瘦身＋每帧 CPU）：
 * A) instanced 路径零子帧 Texture／sprite 路径惰性创建且 dispose 归零；装饰图集单源。
 * B) 三段深度映射（远／中／近）单调连续；虚焦连续带 14–22px；拖影按速度分档；crys 整体 ×0.8。
 * C) 双后端对同一快照的雪花分类计数（bokeh／streak／普通）一致。
 * D) 脚印清单二分查找与线性参照逐位一致；mock 每帧 CPU 有上界护栏（相对比较见真机报告）。
 * 固定种子、真实分片；夹具沿用 theme-snowfx-41-render 的 miniPixi／recordingCtx 形态。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function load(names, exported, globals) {
  const source = names.map((name) => pack.fragmentSource(name)).join("\n");
  const keys = Object.keys(globals || {});
  return new Function(...keys, source + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
const DISPLAY = ["39-snow-display", "40-scene-assets"];
const SCENE_NAMES = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "40-scene-assets", "41-scene-pile-mesh", "42-scene", "44-snow-ladder", "45-snow-flake-batch"];

/* ---- 迷你 Pixi＋文档桩（同 theme-snowfx-41-render.miniPixi） ---- */
function miniPixi() {
  class Node {
    constructor() { this.children = []; this.parent = null; this.visible = true; this.alpha = 1; this.renderable = true; this.destroyed = false;
      this.position = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }; this.scale = { x: 1, y: 1, set(x, y) { this.x = x; this.y = y; } }; }
    addChild(c) { c.parent = this; this.children.push(c); return c; }
    destroy() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.children = []; this.destroyed = true; }
  }
  class Sprite extends Node {
    constructor(tex) { super(); this.texture = tex; this.anchor = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }; this.rotation = 0; this.tint = 0xffffff; this.blendMode = "normal"; this._w = 0; this._h = 0; }
    set width(v) { this._w = v; } get width() { return this._w; } set height(v) { this._h = v; } get height() { return this._h; }
  }
  class Graphics extends Node {
    clear() { return this; } moveTo() { return this; } lineTo() { return this; } quadraticCurveTo() { return this; }
    closePath() { return this; } fill() { return this; } stroke() { return this; } circle() { return this; }
    ellipse() { return this; } rect() { return this; } roundRect() { return this; }
  }
  class Buffer { constructor(data) { this.data = data; this.updates = 0; } update() { this.updates++; } }
  class Geometry {
    constructor(opts) { this.buffers = {}; for (const [name, attribute] of Object.entries(opts.attributes)) this.buffers[name] = new Buffer(attribute.buffer); this.index = new Buffer(opts.indexBuffer); this.indexCount = 0; }
    addAttribute(name, attr) { this.buffers[name] = attr.buffer instanceof Buffer ? attr.buffer : new Buffer(attr.buffer); }
    getBuffer(name) { return this.buffers[name]; } getIndex() { return this.index; }
  }
  class Shader {
    static from(opts) {
      const groups = {};
      for (const [gk, gv] of Object.entries(opts.resources || {})) {
        const isGroup = gv && typeof gv === "object" && Object.values(gv).every((x) => x && typeof x === "object" && "value" in x);
        if (!isGroup) { groups[gk] = gv; continue; }
        const uniforms = {}; for (const [uk, uv] of Object.entries(gv)) uniforms[uk] = uv.value;
        groups[gk] = { uniforms };
      }
      return new Shader(groups);
    }
    constructor(resources) { this.resources = resources; }
  }
  class Mesh extends Node { constructor(opts) { super(); this.geometry = opts.geometry; this.shader = opts.shader; } }
  /* 逻辑尺寸按 resource 画布与分辨率推导（真实 Pixi 语义），不写死图集外形。 */
  class CanvasSource { constructor(opts) { this.resource = opts.resource; this.resolution = opts.resolution || 1;
    this.pixelWidth = this.resource.width; this.pixelHeight = this.resource.height;
    this.width = this.resource.width / this.resolution; this.height = this.resource.height / this.resolution; } }
  class Rectangle { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } }
  class Texture { constructor(opts) { this.source = opts && opts.source; this.frame = opts && opts.frame; this.destroyed = false; } static from(cv) { return new Texture({ source: new CanvasSource({ resource: cv }) }); } destroy() { this.destroyed = true; } }
  const canvases = [];
  const fakeCtx = () => ({
    save() {}, restore() {}, scale() {}, translate() {}, rotate() {}, clip() {},
    beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {},
    arc() {}, ellipse() {}, rect() {}, roundRect() {}, fill() {}, stroke() {}, fillRect() {},
    createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} })
  });
  const doc = { createElement: () => { const cv = { width: 0, height: 0, getContext: fakeCtx }; canvases.push(cv); return cv; } };
  return { Pixi: { Container: Node, Sprite, Graphics, CanvasSource, Texture, Rectangle, Geometry, Shader, Mesh }, doc, canvases };
}
const webgl2Bare = { VERSION: 1, getParameter() { return "WebGL 2.0 (OpenGL ES 3.0 Chromium)"; } };
function loadFxBatch() {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(pack.ROOT, "src/theme-engine/runtime/fx-batch.js"), "utf8");
  return new Function(src + "\nreturn { raxCreateInstancedQuadBatch: raxCreateInstancedQuadBatch };")();
}
function pileWith(width, fn) {
  const n = Math.ceil(width / 3), heights = new Float64Array(n), binEdges = [];
  for (let i = 0; i < n; i++) { binEdges.push([i * (width / n), (i + 1) * (width / n)]); heights[i] = fn(i, n); }
  return { x0: 0, x1: width, top: 0, baseY: 100, binWidth: width / n, binEdges, heights, raised: null, maxDepth: 24 };
}
const even = () => 8;
function emptySnapshot(extra) {
  return Object.assign({ piles: [], flakes: [], balls: [], snowmen: [], trees: [], buddies: [], gifts: [], flyingGifts: [], prizes: [],
    cannons: [], parachutes: [], clumps: [], glints: [], sparkles: [], bursts: [], auroras: [], meteors: [], ladders: [] }, extra || {});
}
function flakeScene(snapshot, clockArg) {
  const api = load(SCENE_NAMES, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 2 }, FX: loadFxBatch() });
  const { Pixi, doc } = miniPixi();
  const host = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 100, width: 400, height: 40 } }], viewport: { width: 400, height: 200 },
    snowViewport: { x: 0, y: 0, width: 400, height: 200 }, hardZones: [], readingZones: [] };
  const clock = clockArg || { value: 0 };
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot }, host, now: () => clock.value, flakePath: "instanced" });
  scene.mount({ app: { renderer: { resolution: 2, gl: webgl2Bare } }, stage });
  return { scene, stage, Pixi, clock };
}

/* ---------- A1: instanced 路径零子帧 Texture；sprite 路径惰性创建；dispose 后计数归零 ---------- */
test("A1 资源瘦身：instanced 渲染不创建任何 flake 子帧 Texture（计数不随可见雪花增长）；切 sprite 才按需惰性创建；dispose 后严格归零", () => {
  const flakes = [
    { x: 60, y: 60, vx: 0, vy: 60, mass: 1, layer: 0, region: 0, diameter: 2, vKind: "soft", variant: 0, alphaBase: 0.6 },
    { x: 140, y: 60, vx: 0, vy: 60, mass: 1, layer: 1, region: 0, diameter: 6, vKind: "floc", variant: 1, alphaBase: 0.6 },
    { x: 220, y: 60, vx: 0, vy: 60, mass: 1, layer: 2, region: 0, diameter: 12, vKind: "soft", variant: 0, alphaBase: 0.6 },
    { x: 300, y: 60, vx: 0, vy: 60, mass: 1, layer: 2, region: 0, diameter: 24, vKind: "soft", variant: 0, alphaBase: 0.6 }
  ];
  const snapshot = emptySnapshot({ flakes });
  const api = load(SCENE_NAMES, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 2 }, FX: loadFxBatch() });
  const { Pixi, doc } = miniPixi();
  const host = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 100, width: 400, height: 40 } }], viewport: { width: 400, height: 200 },
    snowViewport: { x: 0, y: 0, width: 400, height: 200 }, hardZones: [], readingZones: [] };
  let textures = 0;
  const res = { add(kind, v) { if (kind === "textures") textures += v; } };
  const clock = { value: 0 };
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot }, host, res, now: () => clock.value, flakePath: "instanced" });
  scene.mount({ app: { renderer: { resolution: 2, gl: webgl2Bare } }, stage });
  scene.render();
  const baseTextures = textures;
  assert.ok(baseTextures <= 24, "挂载后只计底图＋挂载/首帧必需的装饰子帧（无雪flake 子帧）：实测 " + baseTextures);
  for (let i = 0; i < 5; i++) scene.render();
  assert.equal(textures, baseTextures, "instanced 渲染 5 帧（含 bokeh 大颗）零新子帧 Texture：" + baseTextures + "→" + textures);
  assert.equal(scene.getStats().flakePath, "instanced");
  assert.ok(scene.getStats().visibleFlakes === 4 && scene.getStats().flakeInstances === 4, "四片雪花全部进实例批");
  assert.equal(scene.setFlakePath("sprite"), true);
  scene.render();
  const spriteTextures = textures;
  assert.ok(spriteTextures > baseTextures, "sprite 路径才惰性创建子帧 Texture：" + baseTextures + "→" + spriteTextures);
  assert.ok(spriteTextures - baseTextures <= 4, "每档只建一次（4 片 4 档 ≤4 个新子帧）：实测 +" + (spriteTextures - baseTextures));
  scene.render();
  assert.equal(textures, spriteTextures, "sprite 第二帧复用缓存子帧，不再新建");
  scene.dispose();
  assert.equal(textures, 0, "dispose 后 ownedTextures 严格归零");
});

/* ---------- A2: 装饰图集单源、子帧在界；冰棱针框落在条带内 ---------- */
test("A2 装饰图集单源：lamp／icicle／fire／shadow／bulb／fx／snowball／gift／prize／tree／parachute／buddy／plow 全部共享同一 TextureSource，子帧框在源内；冰棱三枚单针框都在 icicle.edge 子帧内", () => {
  const api = load(DISPLAY, ["raxCreateSnowTaleAssets"]);
  const { Pixi, doc, canvases } = miniPixi();
  const assets = api.raxCreateSnowTaleAssets(Pixi, doc, null);
  const decorSource = assets.get("decor.atlas").source;
  const keys = ["lamp.post", "icicle.edge", "fire.pit", "shadow.soft", "bulb.glow", "fx.dot", "fx.heart",
    "snowball.body", "snowball.specks", "gift.0", "gift.3", "prize.2", "tree.base", "tree.star", "parachute",
    "buddy.puppy.body", "buddy.fox.paw", "buddy.puppy.tail", "plow.classic", "plow.ice", "plow.wheel"];
  const srcW = decorSource.width || decorSource.pixelWidth, srcH = decorSource.height || decorSource.pixelHeight;
  for (const key of keys) {
    const tex = assets.get(key);
    assert.ok(tex && tex.source === decorSource, key + " 与装饰图集共用同一 TextureSource");
    const fr = tex.frame;
    assert.ok(fr && fr.x >= 0 && fr.y >= 0 && fr.x + fr.width <= srcW && fr.y + fr.height <= srcH,
      key + " 子帧框在图集内（" + [fr.x, fr.y, fr.width, fr.height].join(",") + " ⊆ " + srcW + "×" + srcH + "）");
  }
  /* TextureSource 总数：flake.atlas＋decor.atlas＋aurora.band＋fog.bar＝4 */
  const sources = new Set();
  for (const key of ["flake.atlas", "decor.atlas", "aurora.band", "fog.bar", "flake.soft.0", "flake.crys.7", "lamp.post", "tree.base"]) {
    sources.add(assets.get(key).source);
  }
  assert.equal(sources.size, 4, "全包 TextureSource 恰好 4 张：实测 " + sources.size);
  /* 冰棱针框：42 挂载时按 decorFrame 裁三枚单针（逻辑中心 11/25/39），框都在 icicle.edge 子帧内 */
  const ice = assets.decorFrame("icicle.edge");
  assert.ok(ice && ice.w === 48 && ice.h === 22, "icicle.edge 逻辑子帧 48×22");
  const sceneSrc = load(["39-snow-display"], ["RAX_SNOW_ICICLE_NEEDLE_PX"]);
  for (const px of sceneSrc.RAX_SNOW_ICICLE_NEEDLE_PX) {
    const cx = px / 2;
    assert.ok(cx - 9 >= 0 && cx + 9 <= ice.w, "针中心 " + cx + " 的 ±9 裁剪窗在条带内");
  }
  assert.ok(canvases.length === 4, "全包只建 4 张离屏画布（flake／aurora／fog／decor）：实测 " + canvases.length);
  assets.destroy();
});

/* ---------- B1: 三段深度映射单调连续；虚焦连续带 14–22 ---------- */
test("B1 三段深度：raxSnowFlakeZ 单调不减、0.5→0 与 28→1 封端、节点 (8,0.35)/(16,0.65) 精确；虚焦量 smoothstep(14,22) 连续、14 以下为 0；档位映射随直径单调", () => {
  const api = load(["39-snow-display"], ["raxSnowFlakeZ", "raxSnowBokehAmount", "raxSnowBokehTier", "raxSnowStreakTier"]);
  const z = api.raxSnowFlakeZ;
  assert.equal(z(0.4), 0, "≤0.5px 映射 0");
  assert.equal(z(28), 1, "≥28px 映射 1");
  assert.equal(z(0.5), 0);
  assert.ok(Math.abs(z(8) - 0.35) < 1e-9, "第一段节点 (8, 0.35)：" + z(8));
  assert.ok(Math.abs(z(16) - 0.65) < 1e-9, "第二段节点 (16, 0.65)：" + z(16));
  let prev = z(0.5), maxStep = 0;
  for (let d = 0.55; d <= 28.001; d += 0.05) {
    const v = z(d);
    assert.ok(v >= prev - 1e-12, "直径 " + d.toFixed(2) + " 单调不减：" + prev + "→" + v);
    maxStep = Math.max(maxStep, v - prev);
    prev = v;
  }
  assert.ok(maxStep < 0.005, "0.05px 步进下最大跳变 <0.005（连续，无档位开关）：" + maxStep.toFixed(5));
  const amt = api.raxSnowBokehAmount;
  assert.equal(amt(13.9), 0, "虚焦 14px 起（旧阈值 22 已降）");
  assert.equal(amt(22), 1, "22px 完全虚焦");
  assert.equal(amt(30), 1);
  let pa = -1;
  for (let d = 14; d <= 22.001; d += 0.1) {
    const v = amt(d);
    assert.ok(v >= pa - 1e-12 && v <= 1, "虚焦量连续单调：" + d.toFixed(1) + "→" + v);
    pa = v;
  }
  const tier = api.raxSnowBokehTier;
  assert.equal(tier(amt(24)), 0, "极近景最大颗落 bokeh.0（最虚档）");
  assert.equal(tier(amt(22)), 0);
  assert.equal(tier(amt(14)), 3, "刚进虚焦带落 bokeh.3（最轻档）");
  let pt2 = 4;
  for (let d = 14; d <= 22.4; d += 0.2) {
    const t = tier(amt(d));
    assert.ok(t <= pt2, "档位随直径单调不增（越近越虚）：" + d.toFixed(1) + " tier " + t);
    pt2 = t;
  }
  const st = api.raxSnowStreakTier;
  assert.equal(st(169), 1, "不拖影速度下档位无关紧要（短档）");
  assert.equal(st(200), 1, "200px/s 短档");
  assert.equal(st(330), 0, "≥330px/s 长档");
  assert.equal(st(560), 0);
});

/* ---------- B2: 拖影/虚焦子帧按档取（实例 UV 可观测）；crys 整体 ×0.8 ---------- */
test("B2 子帧选档：bokeh 大颗取 col 0（最虚）、刚进带取轻档；streak 长档＝cols 4-5、短档＝cols 6-7（实例 UV 可观测）；crys 元数据 draw=0.8 且渲染尺寸比同径 soft 小", () => {
  const apiA = load(DISPLAY, ["raxCreateSnowTaleAssets"]);
  const { Pixi: P2, doc: doc2 } = miniPixi();
  const meta = apiA.raxCreateSnowTaleAssets(P2, doc2, null);
  const bokeh0 = meta.flakeMeta("flake.bokeh.0");
  assert.equal(bokeh0.draw, undefined, "bokeh 不另缩放");
  assert.equal(meta.flakeMeta("flake.crys.0").draw, 0.8, "crys 整体缩放 0.8");
  /* 同径 13px（虚焦带 14px 之下，crys 不被 bokeh 覆盖）：crys 实例四边形应比 soft 小约 ×0.8 */
  const mk = (over) => Object.assign({ x: 60, y: 100, vx: 0, vy: 60, mass: 1, layer: 2, region: 0, diameter: 13, vKind: "soft", variant: 0, alphaBase: 0.6 }, over || {});
  const snapshot = emptySnapshot({ flakes: [mk({}), mk({ vKind: "crys", sparkle: true })] });
  const { scene, stage } = flakeScene(snapshot);
  scene.render();
  const near = stage.children[0].children[2].children[0];
  assert.equal(near.geometry.instanceCount, 2);
  const d = near.geometry.buffers.aPos.data;
  const softW = d[2], crysW = d[12 + 2];
  assert.ok(crysW > 0 && crysW < softW * 0.95, "crys 渲染宽度 < soft 同径 ×0.95：" + crysW.toFixed(2) + " vs " + softW.toFixed(2));
  scene.dispose();
  /* streak 档：慢速（短档 cols 6-7）与极速（长档 cols 4-5）——用 theta/UV 观测 */
  const slow = emptySnapshot({ flakes: [mk({ diameter: 12, y: 90 })] });
  const clock = { value: 0 };
  const run = flakeScene(slow, clock);
  run.scene.render();
  clock.value += 1000 / 60; slow.flakes[0].y = 96;   /* 360 px/s → 短档 */
  run.scene.render();
  clock.value += 1000 / 60; slow.flakes[0].y = 102;
  run.scene.render();
  const nearMesh = run.stage.children[0].children[2].children[0];
  const dd = nearMesh.geometry.buffers.aPos.data;
  assert.ok(Math.abs(dd[4] - 0) < 1e-6 && Math.abs(dd[5] - 1) < 1e-6, "拖影沿竖直速度方向");
  const shortU = dd[8];
  clock.value += 1000 / 60; slow.flakes[0].y = 112;  /* 600 px/s → 长档 */
  run.scene.render();
  clock.value += 1000 / 60; slow.flakes[0].y = 122;
  run.scene.render();
  const longU = dd[8];
  assert.ok(longU < shortU, "长档子帧列号更小（cols 4-5）：u " + longU.toFixed(4) + " < " + shortU.toFixed(4));
  /* bokeh：24px → 最虚档 col 0；15px → 轻档（col 2 或 3） */
  const bk = emptySnapshot({ flakes: [mk({ diameter: 24, y: 90 }), mk({ diameter: 15, y: 120 })] });
  const clock2 = { value: 0 };
  const run2 = flakeScene(bk, clock2);
  run2.scene.render();
  const nm2 = run2.stage.children[0].children[2].children[0];
  const db = nm2.geometry.buffers.aPos.data;
  const u0 = db[8], u1 = db[12 + 8];
  assert.ok(Math.abs(u0 - bokeh0.x * 2 / 1024) < 1e-9, "直径 24 落 bokeh.0（col 0）：" + u0);
  assert.ok(u1 > u0, "直径 15 落更轻的档（列号更大）：" + u1);
  run.scene.dispose(); run2.scene.dispose();
});

/* ---------- C: 双后端分类计数一致（bokeh／streak／普通） ---------- */
test("C 双后端分类一致：同一固定快照＋同一份速度估计，GPU getStats(bokehCount/streakCount) 与 Canvas2D counts(bokeh/streak/normal) 相等", () => {
  const mk = (over) => Object.assign({ x: 60, y: 90, vx: 0, vy: 60, mass: 1, layer: 2, region: 0, diameter: 12, vKind: "soft", variant: 0, alphaBase: 0.6, phase: 1 }, over || {});
  const flakes = [
    mk({ x: 40, diameter: 26 }),                       /* bokeh（大颗） */
    mk({ x: 90, diameter: 16 }),                       /* bokeh（连续带中段） */
    mk({ x: 140, diameter: 10 }),                      /* 快速 → streak */
    mk({ x: 190, diameter: 12, vKind: "crys", sparkle: true }), /* crys → 普通（不拖不虚） */
    mk({ x: 240, diameter: 6, layer: 1, vKind: "floc" }),       /* 中层 → 普通 */
    mk({ x: 290, diameter: 2, layer: 0, vKind: "soft" })        /* 远层 → 普通 */
  ];
  const snapshot = emptySnapshot({ flakes, clock: 3 });
  const { scene } = flakeScene(snapshot);
  const clock = { value: 0 };
  /* 用与 GPU 相同的共享函数驱动一份速度估计（同一帧序列、同一 EMA）；两后端吃同一份 flakes 数组 */
  const shared = load(["39-snow-display"], ["raxSnowFlakeMotion"]);
  const track = {};
  const frames = [90, 96, 102];   /* 每帧 +6px、dt 1/60 → EMA 360px/s（过拖影阈值） */
  let motion = null;
  for (const y of frames) {
    for (const f of flakes) f.y = y;
    motion = shared.raxSnowFlakeMotion(track, flakes, 1 / 60);
    scene.render();
    clock.value += 1000 / 60;
  }
  const st = scene.getStats();
  assert.equal(st.visibleFlakes, 6, "六片全部可见");
  /* Canvas2D 同一快照、同一 motion 数组（下标对齐） */
  const c2d = load(["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "11-render"], ["zuThemePaintSnow"], { ZU_TOKENS: pack.PACK_TOKENS, ZU_DEBUG: [] });
  const fills = [], strokes = [], arcs = [];
  let pathN = 0;
  const ctx = {
    set globalAlpha(v) { this._a = v; }, get globalAlpha() { return this._a === undefined ? 1 : this._a; },
    set fillStyle(v) { this._f = v; }, get fillStyle() { return this._f || ""; },
    set strokeStyle(v) { }, get strokeStyle() { return ""; },
    set lineWidth(v) { }, get lineWidth() { return 0; },
    beginPath() { pathN++; }, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {},
    fill() { fills.push(this.fillStyle); }, stroke() { strokes.push(1); },
    arc(x, y, r) { arcs.push([x, y, r]); }, ellipse() {}, rect() {}, roundRect() {},
    save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; }
  };
  const counts = { bokeh: 0, streak: 0, normal: 0 };
  c2d.zuThemePaintSnow(ctx, { piles: [], flakes, viewport: { height: 200 }, clock: 3 }, false, motion, counts);
  assert.equal(counts.bokeh, st.bokehCount, "bokeh 计数一致：Canvas2D " + counts.bokeh + " vs GPU " + st.bokehCount);
  assert.equal(counts.streak, st.streakCount, "streak 计数一致：Canvas2D " + counts.streak + " vs GPU " + st.streakCount);
  const gpuNormal = st.visibleFlakes - st.bokehCount - st.streakCount;
  assert.equal(counts.normal, gpuNormal, "普通计数一致：" + counts.normal);
  assert.ok(counts.bokeh >= 2 && counts.streak >= 1, "夹具确有两档 bokeh 与 streak：" + JSON.stringify(counts));
  scene.dispose();
});

/* ---------- D1: 脚印清单二分查找与线性参照逐位一致 ---------- */
test("D1 脚印二分：600 列雪面＋64 个脚印，与测试内线性扫描参照输出逐位一致（含落在缝隙外的脚印）", () => {
  const api = load(["39-snow-display"], ["raxSnowFootprintList"]);
  const pile = pileWith(600, even);
  pile.baseY = 300;
  const clock = 10, marks = [];
  let s = 12345;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < 64; i++) marks.push({ region: 0, x: rnd() * 620 - 10, t0: clock - rnd() * 14, life: 12 });
  const snapshot = { footprints: marks, clock, piles: [pile] };
  const got = [];
  api.raxSnowFootprintList(snapshot, got);
  const want = [];
  for (const m of marks) {
    const age = Math.max(0, clock - m.t0), fade = 1 - age / m.life;
    if (!(fade > 0)) continue;
    let h = 0;
    for (let b = 0; b < pile.binEdges.length; b++) { if (m.x >= pile.binEdges[b][0] && m.x < pile.binEdges[b][1]) { h = pile.heights[b]; break; } }
    if (!(h > 0.5)) continue;
    want.push([m.x, pile.baseY - h + 0.6, 4.2, 1.7, 0.24 * fade]);
  }
  assert.equal(got.length, want.length, "在世脚印数一致：" + got.length);
  for (let i = 0; i < want.length; i++) assert.deepEqual(got[i], want[i], "脚印 " + i + " 坐标与强度逐位一致");
});

/* ---------- D2: Canvas2D 冰晶是实心填充（零描边线稿） ---------- */
test("D2 Canvas2D 冰晶不再画线稿：sparkle 分支零 stroke、path 全部 fill（与 GPU 实心柔边晶体同规则）", () => {
  const c2d = load(["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "11-render"], ["zuThemePaintSnow"], { ZU_TOKENS: pack.PACK_TOKENS, ZU_DEBUG: [] });
  const fills = [], strokes = [];
  const ctx = {
    set globalAlpha(v) { this._a = v; }, get globalAlpha() { return this._a === undefined ? 1 : this._a; },
    set fillStyle(v) { this._f = v; }, get fillStyle() { return this._f || ""; },
    set strokeStyle(v) { }, get strokeStyle() { return ""; },
    set lineWidth(v) { }, get lineWidth() { return 0; },
    beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {},
    fill() { fills.push(this.fillStyle); }, stroke() { strokes.push(1); },
    arc() {}, ellipse() {}, rect() {}, roundRect() {}, save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
    createLinearGradient() { return { addColorStop() {} }; }, createRadialGradient() { return { addColorStop() {} }; }
  };
  const flake = { layer: 2, x: 40, y: 60, radius: 6, visualRadius: 16, sparkle: true, diameter: 14, rotation: 0.4, phase: 1 };
  c2d.zuThemePaintSnow(ctx, { piles: [], flakes: [flake], viewport: { height: 200 }, clock: 1 }, false);
  assert.equal(strokes.length, 0, "零 stroke（旧线稿是 30 段描边）：" + strokes.length);
  assert.ok(fills.length >= 3, "柔光＋枝翼＋中心盘都是 fill：" + fills.length);
});

/* ---------- E0: 冰棱宽高不随 moved 门控回弹（真机「冰柱一直闪烁」回归） ---------- */
test("E0 冰棱：getSprite 每帧复位 scale，宽高必须每帧重写——同快照连渲、雪高微变跨整数后，每枚冰棱仍是 10×len", () => {
  const { Pixi, doc } = miniPixi();
  /* 迷你 Sprite 的 width 只存 _w；这里换成真实 Pixi 语义（width/height 即 scale × 子帧尺寸），回弹才 observable。 */
  class ScaledSprite extends Pixi.Sprite {
    get width() { return this.scale.x * (this.texture && this.texture.frame ? this.texture.frame.width : 1); }
    set width(v) { this.scale.x = v / (this.texture && this.texture.frame ? this.texture.frame.width : 1); }
    get height() { return this.scale.y * (this.texture && this.texture.frame ? this.texture.frame.height : 1); }
    set height(v) { this.scale.y = v / (this.texture && this.texture.frame ? this.texture.frame.height : 1); }
  }
  const RealPixi = Object.assign({}, Pixi, { Sprite: ScaledSprite });
  const icicles = Array.from({ length: 6 }, (_, i) => ({ region: 0, x: 60 + i * 40, y: 120, len: 8.4 + (i % 3) * 3.2, k: i % 3 }));
  const lamps = [{ id: "l0", x: 700, y: 300 }];
  let snapshot = emptySnapshot({ icicles, lamps, viewport: { width: 800, height: 400 } });
  const api = load(SCENE_NAMES, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 2 }, FX: loadFxBatch() });
  const host = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 100, width: 400, height: 40 } }], viewport: { width: 800, height: 400 },
    snowViewport: { x: 0, y: 0, width: 800, height: 400 }, hardZones: [], readingZones: [] };
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi: RealPixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot }, host, now: () => 0, flakePath: "instanced" });
  scene.mount({ app: { renderer: { resolution: 2, gl: webgl2Bare } }, stage });
  const needles = () => {
    const out = [];
    (function walk(n) { for (const c of n.children) { if (c instanceof ScaledSprite && c.anchor.y === 0 && c.anchor.x === 0.5) out.push(c); walk(c); } })(stage);
    return out;
  };
  const expect = (label, lens) => {
    const sp = needles();
    assert.equal(sp.length, 6, label + "：六枚冰棱在画：" + sp.length);
    lens.forEach((len, i) => {
      const s = sp.find((x) => Math.abs(x.position.x - (60 + i * 40)) < 0.001);
      assert.ok(s, label + "：冰棱 " + i + " 在场");
      assert.ok(Math.abs(s.width - 10) < 1e-6, label + "：冰棱 " + i + " 宽 10，得 " + s.width.toFixed(3));
      assert.ok(Math.abs(s.height - Math.max(2, len)) < 1e-6, label + "：冰棱 " + i + " 高＝len，得 " + s.height.toFixed(3));
    });
  };
  scene.render(); expect("首帧", icicles.map((ic) => ic.len));
  scene.render(); scene.render(); expect("同快照再渲两帧（moved=false）", icicles.map((ic) => ic.len));
  /* 雪高缓变：len 涨 0.9 → 签名里 (len|0) 跨整数，变一帧之后又是不变帧。 */
  const grown = icicles.map((ic) => ic.len + 0.9);
  snapshot = emptySnapshot({ icicles: icicles.map((ic, i) => Object.assign({}, ic, { len: grown[i] })), lamps, viewport: { width: 800, height: 400 } });
  scene.render(); scene.render(); expect("涨高后的不变帧", grown);
  scene.dispose();
});

/* ---------- E: mock 每帧 CPU 护栏（850 片＋3 面＋64 脚印，1000 帧取中位数） ---------- */
test("E 每帧 CPU 护栏：重快照（850 雪花＋3 雪面＋64 脚印＋装饰）1000 帧中位数 ≤0.25ms（mock 相对比较，真机数据见报告）", () => {
  const api = load(SCENE_NAMES, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 2 }, FX: loadFxBatch() });
  const { Pixi, doc } = miniPixi();
  function pileFull(width, x0, x1, baseY) {
    const n = Math.ceil(width / 3), heights = new Float64Array(n), binEdges = [];
    let s = x0 + 7;
    const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    for (let i = 0; i < n; i++) { binEdges.push([x0 + i * (width / n), x0 + (i + 1) * (width / n)]); heights[i] = 4 + 4 * (0.5 + 0.5 * Math.sin(i * 0.05)) + rnd() * 0.5; }
    return { x0, x1, top: 0, baseY, binWidth: width / n, binEdges, heights, density: new Float64Array(n).fill(1.2),
      compaction: new Float64Array(n).fill(0.3), baseProfile: new Float64Array(n).fill(baseY), raised: null, maxDepth: 24 };
  }
  const vw = 1440, vh = 900;
  const piles = [pileFull(vw, 0, vw, 760), pileFull(620, 40, 660, 430), pileFull(500, 800, 1300, 300)];
  const flakes = [];
  let rs = 777;
  const rnd = () => { rs = (Math.imul(rs, 1664525) + 1013904223) >>> 0; return rs / 4294967296; };
  for (let i = 0; i < 850; i++) {
    const layer = i % 10 < 5 ? 0 : i % 10 < 8 ? 1 : 2;
    flakes.push({ x: rnd() * vw, y: rnd() * vh, vx: (rnd() - 0.5) * 60, vy: 30 + rnd() * 120, mass: 1, layer, region: 0,
      diameter: layer === 0 ? 0.5 + rnd() * 3.5 : layer === 1 ? 3.6 + rnd() * 8 : 8 + rnd() * 20,
      vKind: layer === 2 && i % 9 === 0 ? "crys" : layer === 1 ? "floc" : "soft",
      variant: i % 6, phase: rnd() * 6.2832, rotation: rnd() * 6.2832, tumblePhase: rnd() * 6.2832, tumbleQ: 0.56,
      alphaBase: layer === 0 ? 0.36 : layer === 1 ? 0.65 : 0.56 });
  }
  const footprints = [];
  for (let i = 0; i < 64; i++) footprints.push({ region: 0, x: 40 + i * 21.5, t0: 120 - i * 0.4, life: 30 });
  const snapshot = emptySnapshot({ piles, flakes, footprints, clock: 120, viewport: { width: vw, height: vh }, appearance: "dark",
    lamps: [{ id: "l0", x: 200, y: 700 }, { id: "l1", x: 1200, y: 720 }],
    icicles: Array.from({ length: 12 }, (_, i) => ({ region: i % 2, x: 100 + i * 90, y: 120, len: 8 + (i % 4) * 3, k: i % 3 })),
    campfire: { id: "cf", x: 700, y: 750, lit: true },
    trees: [{ id: "t0", region: 0, x: 1380, baseY: 760, growth: 0, hungGifts: [], phase: 1 }],
    auroras: [{ region: 0, x: 500, y: 80, age: 0.2, life: 0.85 }] });
  const host = { appearance: "dark", surfaces: [
    { rect: { x: 0, y: 700, width: vw, height: 60 } }, { rect: { x: 40, y: 400, width: 620, height: 40 } }, { rect: { x: 800, y: 280, width: 500, height: 30 } }],
    viewport: { width: vw, height: vh }, snowViewport: { x: 0, y: 0, width: vw, height: vh }, hardZones: [], readingZones: [] };
  let t = 0;
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot, activeTime: () => (t += 1 / 60) }, host, now: () => (t * 1000), flakePath: "instanced" });
  scene.mount({ app: { renderer: { resolution: 2, gl: webgl2Bare } }, stage });
  scene.render();
  const st = scene.getStats();
  assert.ok(st.visibleFlakes >= 800 && st.flakeInstances >= 800, "重快照大部分雪花在画：" + st.visibleFlakes);
  for (let i = 0; i < 100; i++) scene.render();   /* 预热 */
  const times = [];
  for (let i = 0; i < 1000; i++) {
    const a = process.hrtime.bigint();
    scene.render();
    times.push(Number(process.hrtime.bigint() - a) / 1e6);
  }
  times.sort((x, y) => x - y);
  const p50 = times[500];
  assert.ok(p50 <= 0.25, "1000 帧中位每帧 " + p50.toFixed(4) + "ms ≤ 0.25ms");
  scene.dispose();
});
