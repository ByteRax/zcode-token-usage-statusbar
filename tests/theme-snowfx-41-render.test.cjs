"use strict";
/* SnowFX 4.1 · 渲染批（W3）：F1 图集合并、F2 降雪景深、F3 雪体材质、F4 极光带、F13 低层雾、
 * F15 装饰素材与统一光照。固定种子、真实分片；夹具沿用 theme-snowfx-shape 的 miniPixi／recordingCtx
 * 形态与 theme-snowfx-41-w1 的 load() 写法。每组先在未改源码上证明失败（实现前已人工核对）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function load(names, exported, globals) {
  const source = names.map((name) => pack.fragmentSource(name)).join("\n");
  const keys = Object.keys(globals || {});
  return new Function(...keys, source + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const DISPLAY = ["39-snow-display", "40-scene-assets"];
const SCENE_NAMES = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "40-scene-assets", "41-scene-pile-mesh", "42-scene", "44-snow-ladder", "45-snow-flake-batch"];

/* ---- 迷你 Pixi＋文档桩（同 theme-snowfx-shape.miniPixi：足以跑真实资产工厂、GLSL 网格与场景挂载） ---- */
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
  /* 图集子帧 UV 按逻辑尺寸归一化：与真 Pixi 同义（width/height＝逻辑，pixelWidth＝物理）。
   * 逻辑尺寸按 40-scene-assets 的旧 8×2 图集外形（512×128）标定——既有 S8 断言依赖这组常数。 */
  class CanvasSource { constructor(opts) { this.resource = opts.resource; this.resolution = opts.resolution || 1; this.pixelWidth = 1024; this.pixelHeight = 256; this.width = 512; this.height = 128; } }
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
/* 假 GL：WebGL2 版本串（45 的实例化批与 41 的 GLSL 探测都只读 VERSION）。 */
const webgl2Bare = { VERSION: 1, getParameter() { return "WebGL 2.0 (OpenGL ES 3.0 Chromium)"; } };
function loadFxBatch() {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(pack.ROOT, "src/theme-engine/runtime/fx-batch.js"), "utf8");
  return new Function(src + "\nreturn { raxCreateInstancedQuadBatch: raxCreateInstancedQuadBatch };")();
}
/* Canvas2D 记录型 ctx（同 theme-snowfx-shape.recordingCtx 的最小形态）。 */
function recordingCtx() {
  const fills = [], strokes = [], grads = [], draws = [];
  let path = [], alpha = 1, style = null, width = 0;
  const ctx = {
    set globalAlpha(v) { alpha = v; }, get globalAlpha() { return alpha; },
    set fillStyle(v) { style = v; }, get fillStyle() { return style; },
    set strokeStyle(v) { style = v; }, get strokeStyle() { return style; },
    set lineWidth(v) { width = v; }, get lineWidth() { return width; },
    beginPath() { path = []; }, moveTo(x, y) { path.push(["m", x, y]); }, lineTo(x, y) { path.push(["l", x, y]); },
    quadraticCurveTo(cx, cy, x, y) { path.push(["q", cx, cy, x, y]); }, closePath() { path.push(["z"]); },
    fill() { fills.push({ path: path.slice(), alpha, style, width }); }, stroke() { strokes.push({ path: path.slice(), alpha, style, width }); },
    arc() {}, ellipse() {}, rect() {}, roundRect() {}, save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
    createLinearGradient(x0, y0, x1, y1) { const g = { y0, y1, stops: [] }; g.addColorStop = (o, c) => g.stops.push([o, c]); grads.push(g); return g; },
    createRadialGradient(x0, y0, r0, x1, y1, r1) { const g = { stops: [] }; g.addColorStop = (o, c) => g.stops.push([o, c]); grads.push(g); return g; },
    drawImage(img, x, y, w, h) { draws.push({ img, x, y, w, h, alpha: this.globalAlpha }); }
  };
  return { ctx, fills, strokes, grads, draws };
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

/* ---------- F1 图集合并：单 TextureSource、48 变体（32–64）、flake.<kind>.<idx> 键名规则 ---------- */
test("F1 雪flake 图集并入同一张 TextureSource：变体总数 48（32–64）、五族键名各自从 0 连续、子帧共享图集源", () => {
  const api = load(DISPLAY, ["raxCreateSnowTaleAssets"]);
  const { Pixi, doc } = miniPixi();
  const assets = api.raxCreateSnowTaleAssets(Pixi, doc, null);
  const families = { soft: 16, floc: 16, crys: 8, bokeh: 4, streak: 4 };
  let total = 0;
  for (const [kind, n] of Object.entries(families)) {
    for (let i = 0; i < n; i++) {
      const tex = assets.get("flake." + kind + "." + i);
      assert.ok(tex, "flake." + kind + "." + i + " 存在");
      assert.ok(tex.frame && tex.frame.width === 64 && tex.frame.height === 64, "子帧是 64px 格");
      assert.equal(tex.source, assets.get("flake.atlas").source, kind + "." + i + " 与图集共用同一 TextureSource");
      total++;
    }
    assert.equal(assets.get("flake." + kind + "." + n), null, kind + " 变体从 0 连续编号，恰好 " + n + " 枚（无空洞）");
  }
  assert.ok(total >= 32 && total <= 64, "变体总数在 32–64：实测 " + total);
  /* soft.0 仍在图集左上角（既有 S8 UV 断言依赖）；别名导出保持 */
  assert.equal(assets.get("flake.soft.0").frame.x + assets.get("flake.soft.0").frame.y, 0);
  assert.equal(assets.get("flake.soft"), assets.get("flake.soft.0"));
  assert.equal(assets.get("flake.crystal"), assets.get("flake.crys.0"));
  /* 物理只给 4/6/4 个 variant 值：渲染侧按出生相位摊满全部变体（同一片雪逐帧稳定） */
  const scene = load(["42-scene"], ["RAX_FLAKE_KIND_VARIANTS"]);
  assert.deepEqual(scene.RAX_FLAKE_KIND_VARIANTS, families, "42 的取模表与图集一致");
});

/* ---------- F2 连续景深：z→尺寸/亮度连续（非五档）、近层拖影沿速度角、极近景虚焦 ---------- */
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
test("F2 景深映射连续：16 档直径产生 ≥12 档渲染宽度（不是固定五档）；亮度随 z 连续、同径同亮", () => {
  const flakes = [];
  for (let i = 0; i < 16; i++) flakes.push({ x: 20 + i * 22, y: 60, vx: 0, vy: 60, mass: 1, layer: 0, region: 0, diameter: 0.5 + i * (9.5 / 15), vKind: "soft", variant: 0, alphaBase: 0.6 });
  const snapshot = emptySnapshot({ flakes });
  const { scene, stage, Pixi } = flakeScene(snapshot);
  scene.render(); scene.render();
  const st = scene.getStats();
  assert.equal([st.flakePath, st.visibleFlakes].join("/"), "instanced/16");
  const d = stage.children[0].children[0].children[0].geometry.buffers.aPos.data;
  const widths = [];
  for (let i = 0; i < 16; i++) widths.push(+(d[i * 12 + 2].toFixed(4)));
  const distinct = new Set(widths).size;
  assert.ok(distinct >= 12, "16 个连续直径 → " + distinct + " 档渲染宽度（非五档）：" + widths.join(","));
  /* 同直径同 y 的两片：渲染宽度相同（映射只看深度，不掷骰子） */
  const dup = { x: 300, y: 60, vx: 0, vy: 60, mass: 1, layer: 0, region: 0, diameter: 3.9, vKind: "soft", variant: 0, alphaBase: 0.6 };
  snapshot.flakes.push(Object.assign({}, dup, { x: 330 }));
  snapshot.flakes.push(Object.assign({}, dup, { x: 360 }));
  scene.render();
  const d2 = stage.children[0].children[0].children[0].geometry.buffers.aPos.data;
  const wA = d2[16 * 12 + 2], wB = d2[17 * 12 + 2];
  assert.ok(Math.abs(wA - wB) < 1e-6, "同深度同参数 → 同渲染尺寸：" + wA + " vs " + wB);
  scene.dispose();
});
test("F2 近层拖影沿实际速度方向（实例批 cos/sin＋scaleX 拉伸）；极近景（直径 ≥22）映射预烘焙虚焦；冰晶不拖影", () => {
  const mk = (over) => Object.assign({ x: 60, y: 100, vx: 0, vy: 60, mass: 1, layer: 2, region: 0, diameter: 12, vKind: "soft", variant: 0, alphaBase: 0.6, tumblePhase: 0 }, over || {});
  const snapshot = emptySnapshot({ flakes: [mk({ y: 85 })] });
  const clock = { value: 0 };
  const { scene, stage } = flakeScene(snapshot, clock);
  scene.render();   /* 首帧只见位置，速度未知 */
  clock.value += 1000 / 60;
  snapshot.flakes[0].y = 95;   /* 两帧各 10px → 600 px/s 向下（EMA 平滑两帧后过阈值） */
  scene.render();
  clock.value += 1000 / 60;
  snapshot.flakes[0].y = 105;
  scene.render();
  assert.equal(scene.getStats().flakePath, "instanced");
  const near = stage.children[0].children[2].children[0];
  assert.equal(near.geometry.instanceCount, 1);
  const d = near.geometry.buffers.aPos.data;
  const ang = Math.atan2(600, 0);
  assert.ok(Math.abs(d[4] - Math.cos(ang)) < 1e-6 && Math.abs(d[5] - Math.sin(ang)) < 1e-6, "旋转角＝实际速度方向：" + d[4] + "," + d[5]);
  assert.ok(d[2] > d[3] * 1.5, "长轴沿速度方向拉伸：" + d[2] + " > " + d[3]);
  /* 静止（速度 0）不拖影：EMA 两帧内衰减回阈值之下 */
  clock.value += 1000 / 60;
  snapshot.flakes[0].y = 105;
  scene.render();
  clock.value += 1000 / 60;
  scene.render();
  const dIdle = near.geometry.buffers.aPos.data;
  /* SnowFX 5.0：静止片仍带翻滚投影椭圆（proj/projY）。夹具已钉 tumblePhase:0（审查测试路）——
   * 相位 0 时 rollX=1、rollY=0.80+0.20q=0.912，长短轴差/短轴 ≈0.0965；界从 0.45 收紧到 0.12
   * （0.45 对应全相位上界 ≈0.44 的旧口径，对钉死的相位 0 是碰巧绿的弱守卫）。 */
  assert.ok(Math.abs(dIdle[2] - dIdle[3]) < dIdle[3] * 0.12, "无速度不拉伸（只有翻滚投影，界随钉死的相位收紧）：" + dIdle[2].toFixed(1) + " vs " + dIdle[3].toFixed(1));
  /* 极近景虚焦：直径 24 → bokeh 子帧（row 4）；冰晶快速下落保持 crys（保留闪烁不拖影） */
  const api2 = load(DISPLAY, ["raxCreateSnowTaleAssets"]);
  const { Pixi: P2, doc: doc2 } = miniPixi();
  const meta = api2.raxCreateSnowTaleAssets(P2, doc2, null);
  const bokehMeta = meta.flakeMeta("flake.bokeh.0");
  const snapshot2 = emptySnapshot({ flakes: [mk({ diameter: 24, y: 95 }), mk({ diameter: 14, vKind: "crys", sparkle: true, y: 95 })] });
  const clock2 = { value: 0 };
  const run2 = flakeScene(snapshot2, clock2);
  run2.scene.render();
  clock2.value += 1000 / 60;
  snapshot2.flakes[0].y = 100; snapshot2.flakes[1].y = 100;
  run2.scene.render();
  clock2.value += 1000 / 60;
  snapshot2.flakes[0].y = 105; snapshot2.flakes[1].y = 105;
  run2.scene.render();
  const near2 = run2.stage.children[0].children[2].children[0];
  const dd = near2.geometry.buffers.aPos.data;
  assert.deepEqual([dd[8], dd[9]], [bokehMeta.col * 64 / 512, bokehMeta.row * 64 / 128], "虚焦片取 bokeh 子帧");
  const uCrys = [dd[12 + 8], dd[12 + 9]];
  const crysMeta = meta.flakeMeta("flake.crys.0");
  assert.deepEqual(uCrys, [crysMeta.col * 64 / 512, crysMeta.row * 64 / 128], "冰晶仍是 crys 子帧（不拖影）");
  run2.scene.dispose(); scene.dispose();
});

/* ---------- F3 雪体材质：两套 GLSL 无规则正弦主轮廓（唯一 sin＝微晶闪烁）、密度顶点、静态零上传 ---------- */
test("F3 GLSL 判据：剥离 /*…*/ 注释后，两套片元文本里 sin( 恰好出现 1 次且只出现在 uTime 驱动的微晶闪烁行；噪声全部锚定雪体（不含 uTime）", () => {
  const api = load(["39-snow-display", "41-scene-pile-mesh"], ["RAX_SNOW_MESH_FRAG_BODY", "RAX_SNOW_MESH_VERT_BODY", "raxSnowGlslVariant"]);
  for (const es300 of [true, false]) {
    const v = api.raxSnowGlslVariant(es300, true);
    assert.ok(v.fragment.includes("uniform float uTime;"), (es300 ? "ES300" : "ES100") + " 带 uTime uniform");
    const code = api.RAX_SNOW_MESH_FRAG_BODY.replace(/\/\*[\s\S]*?\*\//g, "");   /* 判据：剥掉块注释后数可执行文本 */
    const lines = code.split("\n");
    const sinLines = lines.filter((l) => /sin\(/.test(l));
    assert.equal(sinLines.length, 1, (es300 ? "ES300" : "ES100") + " 可执行文本里 sin( 只出现一次（规则正弦主轮廓为零）：" + JSON.stringify(sinLines));
    assert.ok(/sin\(uTime/.test(sinLines[0]) && /crystalGlint|shimmer/.test(sinLines.join(" ")), "唯一的 sin 是 uTime 驱动的微晶闪烁：" + sinLines[0].trim());
    assert.ok(Number(sinLines[0].match(/uTime \* ([0-9.]+)/)[1]) < 1.5, "闪烁频率 ≤1.5 rad/s（极慢，不闪瞎）");
  }
  const body = api.RAX_SNOW_MESH_FRAG_BODY;
  assert.ok(/float microNX = \(vnoise\(surfUV \* 0\.9/.test(body), "近似法线：显示高度场梯度＋稳定微噪声梯度");
  assert.ok(/vec2 surfUV = vec2\(vLocalX, vWorldY - vBaseY\);/.test(body), "噪声坐标锚定雪体（世界 x＋离底高度）");
  assert.ok(!/uTime[^;]*vnoise|vnoise[^;]*uTime/.test(body.replace(/\/\*[\s\S]*?\*\//g, "")), "几何噪声不含 uTime（零逐帧噪声）");
  /* SnowFX 5.2：材质改为按「距顶面的绝对深度」分五层（旧版按相对厚度 v 归一化，高丘把色带拉成幕布）——意图不变，钉新文本。 */
  assert.ok(/float pack = clamp\(vDensity \* 0\.5, 0\.0, 1\.0\);/.test(body) && /0\.55 \+ 0\.45 \* pack/.test(body), "压实／湿度进光泽（顶点带 vDensity，缺失＝新雪）");
  assert.ok(/snow = mix\(snow, uBotColor, smoothstep\(14\.0, 55\.0, distTop\) \* \(0\.75 \+ 0\.25 \* pack\)\);/.test(body), "压实层按绝对深度出现（≥14px 起、55px 饱和），压实度越高越冷");
  assert.ok(/snow = mix\(snow, uMidColor, smoothstep\(5\.0, 16\.0, distTop\)\);/.test(body), "松散层按绝对深度过渡，不随丘高拉伸");
  assert.ok(!/\(vWorldY - vTopY\) \/ max\(thick, 0\.5\)/.test(body), "不再有按相对厚度归一化的色带");
  assert.ok(/float sss = \(1\.0 - smoothstep\(0\.0, 4\.0, thick\)\)/.test(body), "柔和次表面散射近似（薄雪透光）");
  assert.ok(/float light = 0\.70 \+ 0\.46 \* ndl;/.test(body) && /vec3 N = normalize\(vec3\(n2\.x, n2\.y, 0\.72\)\);/.test(body), "坡度光照：带 z 分量的近似法线＋方向光，平面也受光、坡面转角逐像素可见");
  assert.ok(/float contactW = clamp\(thick \* 0\.14, 2\.0, 9\.0\);/.test(body), "接触阴影宽度随厚度（丘体比薄雪宽）");
  assert.ok(/float crystalGlint = step\(0\.965/.test(body), "稀疏微晶反光（哈希稀疏栅格）");
  assert.ok(/mix\(uLook\.z, 0\.985, smoothstep\(0\.0, 2\.5, thick\)\)/.test(body), "薄雪厚雪连续过渡保持");
  assert.ok(/vDensity = aSnowExtra\.y;/.test(api.RAX_SNOW_MESH_VERT_BODY), "顶点第二分量＝密度×压实");
});
test("F3 静态零上传：同一快照连 render 300 帧，pileUploads／vertexUploads／indexUploads 纹丝不动，而 uTime 每帧都在走；密度变化才触发顶点重传", () => {
  const api = load(SCENE_NAMES, ["raxCreateSnowTaleScene"]);
  const { Pixi, doc } = miniPixi();
  const pile = pileWith(300, even);
  const snapshot = emptySnapshot({ piles: [pile] });
  const host = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 100, width: 300, height: 40 } }], viewport: { width: 300, height: 200 } };
  let simClock = 0;
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot, activeTime: () => (simClock += 1 / 60) }, host });
  const stage = new Pixi.Container();
  scene.mount({ app: { renderer: { resolution: 2 } }, stage });
  scene.render();
  const first = scene.getStats();
  assert.equal(first.pileUploads, 1, "首帧完成一次全量上传");
  for (let i = 0; i < 300; i++) scene.render();
  const after = scene.getStats();
  assert.deepEqual([after.pileUploads, after.pileVertexUploads, after.pileIndexUploads], [1, first.pileVertexUploads, first.pileIndexUploads],
    "稳定后 300 帧：上传计数零增量（" + first.pileVertexUploads + "／" + first.pileIndexUploads + "）");
  /* uTime 确实在走（微晶闪烁），但只写 uniform：上传计数不变 */
  const mesh = stage.children[0].children[1].children.find((c) => c.geometry);
  assert.ok(mesh && mesh.shader.resources.snowUniforms.uniforms.uTime > 300 * 1 / 60 - 1e-9, "uTime 每帧推进：" + mesh.shader.resources.snowUniforms.uniforms.uTime.toFixed(3));
  assert.deepEqual([scene.getStats().pileUploads], [1], "uTime 不触发任何上传");
  /* 密度变化（高度不变）：签名变化 → 该面顶点重传一次 */
  pile.density = new Float64Array(pile.heights.length).fill(1);
  scene.render();
  const densPass = scene.getStats();
  assert.equal(densPass.pileUploads, 2, "密度首现触发一次重传");
  for (let i = 0; i < 30; i++) scene.render();
  assert.equal(scene.getStats().pileUploads, 2, "密度不变后回到零上传");
  const extra = mesh.geometry.buffers.aSnowExtra;
  const densWritten = Array.from(extra.data.filter((_, i) => i % 2 === 1)).slice(0, 8);
  assert.ok(densWritten.every((v) => Math.abs(v - 1) < 1e-9), "顶点携带原始密度（新雪＝1，着色器内 ×0.5 归一）：" + densWritten.join(","));
  pile.density = new Float64Array(pile.heights.length).fill(1.8);
  /* 压实是逐列数组（物理层 pile.snapshot().compaction 与 heights 同长——审查 A P1-2 更正了标量误读），不是标量。 */
  pile.compaction = new Float64Array(pile.heights.length).fill(0.5);
  scene.render();
  assert.equal(scene.getStats().pileUploads, 3, "密度／压实再变 → 再重传一次");
  const dens2 = Array.from(mesh.geometry.buffers.aSnowExtra.data.filter((_, i) => i % 2 === 1)).slice(0, 4);
  assert.ok(dens2.every((v) => Math.abs(v - Math.min(2, 1.8 * 1.5)) < 1e-9), "压实放大密度并钳到 2：" + dens2.join(","));
  scene.dispose();
});

/* ---------- F4 极光带：预烘焙纹理＋≤3 显示对象；readingZones 低 alpha；档位 ≥2 隐藏 ---------- */
test("F4 极光带：aurora.band 预烘焙进 cache，每处极光 ≤3 个显示对象（共享一张带纹理），readingZones 内 alpha 压低", () => {
  const api = load(SCENE_NAMES, ["raxCreateSnowTaleScene"]);
  const { Pixi, doc, canvases } = miniPixi();
  const host = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 100, width: 400, height: 40 } }], viewport: { width: 400, height: 200 }, hardZones: [], readingZones: [] };
  const snapshot = emptySnapshot({ auroras: [{ region: 0, x: 200, y: 60, age: 0.2, life: 0.85 }] });
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot }, host });
  scene.mount({ app: { renderer: { resolution: 2 } }, stage });
  scene.render();
  /* 40 的烘焙顺序：atlas(0) → aurora.band(1) → fog.bar(2)… */
  const bandCanvas = canvases[1];
  assert.ok(bandCanvas && bandCanvas.width === 256 && bandCanvas.height === 128, "极光带是 256×128 预烘焙小纹理");
  const fxLayer = stage.children[1].children[6];
  const bandSprites = fxLayer.children.filter((c) => c.visible && c.texture && c.texture.source.resource === bandCanvas);
  assert.ok(bandSprites.length >= 2 && bandSprites.length <= 3, "每处极光 ≤3 个显示对象：" + bandSprites.length);
  assert.ok(bandSprites.every((s) => s.blendMode === "add"), "半透明叠加走 add（无全屏滤镜／无全屏 pass）");
  const drifts = bandSprites.map((s) => s.position.x);
  assert.ok(new Set(drifts.map((v) => v.toFixed(1))).size >= 2, "多层以不同相位横移：" + drifts.join(","));
  /* readingZones 内保持低 alpha */
  const alphaOut = bandSprites[0].alpha;
  host.readingZones = [{ x: 140, y: 20, width: 120, height: 60 }];
  scene.render();
  const bandIn = fxLayer.children.filter((c) => c.visible && c.texture && c.texture.source.resource === bandCanvas);
  assert.ok(bandIn.every((s) => s.alpha <= alphaOut * 0.4 + 1e-9), "阅读区内 alpha 压到 ≤0.35 倍");
  scene.dispose();
});
test("F4 档位 ≥2（飞屑与近雪已关）时极光带与低层雾都隐藏", () => {
  const api = load(SCENE_NAMES, ["raxCreateSnowTaleScene"]);
  const { Pixi, doc, canvases } = miniPixi();
  const host = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 100, width: 400, height: 40 } }], viewport: { width: 400, height: 200 }, hardZones: [], readingZones: [] };
  const snapshot = emptySnapshot({ piles: [pileWith(400, even)], auroras: [{ region: 0, x: 200, y: 60, age: 0.2, life: 0.85 }] });
  let t = 0;
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot }, host, quality: "adaptive", now: () => (t += 1000 / 60 / 3 + 1000 / 180) });
  scene.mount({ app: { renderer: { resolution: 2 } }, stage });
  scene.render();
  assert.equal(scene.getStats().qualityTier, 0);
  /* 35ms 帧间隔喂阶梯到 ≥2 档（每 3 秒降一档） */
  for (let i = 0; i < 3000 && scene.getStats().qualityTier < 2; i++) { t += 1000 / 30 - 1000 / 60; scene.render(); }
  assert.ok(scene.getStats().qualityTier >= 2, "阶梯已降到 ≥2：实测 " + scene.getStats().qualityTier);
  scene.render();
  const fxLayer = stage.children[1].children[6];
  const bandCanvas = canvases[1];
  assert.equal(fxLayer.children.filter((c) => c.visible && c.texture && c.texture.source && c.texture.source.resource === bandCanvas).length, 0, "档位 ≥2 不画极光带");
  assert.equal(scene.getStats().fog, 0, "档位 ≥2 雾条 alpha＝0");
  scene.dispose();
});

/* ---------- F13 低层雾：共享密度驱动一张预烘焙雾条；gridAcc 结论＝保留（有既有消费者） ---------- */
test("F13 低层局部雪雾：fogDensity(x) 驱动单 Sprite 雾条（只改 alpha／几何）；getStats().grid 保留——tests/theme-snow-realism.test.cjs 按它断言中心格降雪，删除即红", () => {
  const api = load(SCENE_NAMES, ["raxCreateSnowTaleScene"]);
  const { Pixi, doc, canvases } = miniPixi();
  const host = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 100, width: 400, height: 40 } }], viewport: { width: 400, height: 200 }, hardZones: [], readingZones: [] };
  const snapshot = emptySnapshot({ piles: [pileWith(400, even)] });
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot, fogDensity: () => 0.8 }, host });
  scene.mount({ app: { renderer: { resolution: 2 } }, stage });
  scene.render();
  const fogCanvas = canvases[2];
  assert.ok(fogCanvas && fogCanvas.width === 256 && fogCanvas.height === 36, "雾条是 256×36 预烘焙位图（高 ≤36px）");
  const fogLayer = stage.children[1].children[7];
  const fogSprite = fogLayer.children[0];
  assert.ok(fogSprite && fogSprite.visible, "雾条是一个 Sprite");
  assert.equal(fogSprite._w, 400, "宽度＝视口");
  assert.ok(Math.abs(fogSprite.alpha - 0.8 * 0.16) < 1e-9, "alpha＝fogDensity 均值×0.16（低 alpha）：" + fogSprite.alpha);
  assert.equal(scene.getStats().fog, fogSprite.alpha, "getStats().fog 与雾条一致");
  const updatesBefore = fogSprite._w;
  scene.render();
  assert.equal(fogSprite._w, updatesBefore, "静态时逐帧只改属性（一个 Sprite，无纹理／顶点上传）");
  /* gridAcc 结论：保留。既有消费者 tests/theme-snow-realism.test.cjs:244 按 st.grid 累计中心格可见雪量
   * 并断言 >15——本断言钉住键的形状，防止误删。 */
  const grid = scene.getStats().grid;
  assert.ok(Array.isArray(grid) && grid.length === 9, "getStats().grid 仍是 3×3（9 格）");
  snapshot.flakes = [{ x: 200, y: 100, layer: 0, vKind: "soft", variant: 0, diameter: 3, alphaBase: 0.6, mass: 1, vx: 0, vy: 60, region: 0 }];
  scene.render();
  assert.ok(scene.getStats().grid[4] > 0, "中心格仍按可见雪量累计");
  scene.dispose();
});

/* ---------- F15 装饰素材：三种新贴图＋两个新伙伴图纸入 cache，dispose 后 textures 计数归零 ---------- */
test("F15 lamp.post／icicle.edge／fire.pit 预烘焙入 cache；buddyDefs 登记 fox／rabbit；dispose 后 ownedTextures 计数严格归零", () => {
  const api = load(DISPLAY, ["raxCreateSnowTaleAssets"]);
  const { Pixi, doc } = miniPixi();
  let textures = 0;
  const res = { add(kind, v) { if (kind === "textures") textures += v; } };
  const assets = api.raxCreateSnowTaleAssets(Pixi, doc, res);
  for (const key of ["lamp.post", "icicle.edge", "fire.pit", "aurora.band", "fog.bar"]) assert.ok(assets.get(key), key + " 已烘焙登记");
  const fox = assets.buddyDefs.fox, rabbit = assets.buddyDefs.rabbit;
  assert.ok(fox && fox.body.length && fox.head.length && fox.paw.length && fox.tail, "fox 图纸按 buddyDefs 格式登记（含尾巴）");
  assert.ok(rabbit && rabbit.body.length && rabbit.head.length && rabbit.paw.length, "rabbit 图纸按 buddyDefs 格式登记");
  assert.ok(assets.get("buddy.fox.body") && assets.get("buddy.fox.paw") && assets.get("buddy.fox.tail"), "fox 贴图已烘焙");
  assert.ok(assets.get("buddy.rabbit.body") && assets.get("buddy.rabbit.paw"), "rabbit 贴图已烘焙");
  const old = ["puppy", "penguin", "reindeer", "gingerbread", "polarBear", "elf"];
  assert.ok(old.every((k) => assets.buddyDefs[k]), "既有伙伴图纸原样保留");
  assert.ok(textures > 0, "纹理计数已记账：" + textures);
  assets.destroy();
  assert.equal(textures, 0, "dispose 后 textures 计数严格归零（含新装饰与新伙伴）");
  assert.equal(assets.get("lamp.post"), null);
});

/* ---------- 统一光照：additive 光源池（上限 12），雪橇暖光已接入 ---------- */
test("统一光照：雪橇暖光走光源池（additive Sprite、lights 计数）；池上限 12（常量与实现一致）", () => {
  const src42 = pack.fragmentSource("42-scene.js");
  assert.ok(/var RAX_SNOW_LIGHT_POOL_MAX = 12;/.test(src42), "池上限常量＝12");
  const api = load(SCENE_NAMES, ["raxCreateSnowTaleScene"]);
  const { Pixi, doc } = miniPixi();
  const host = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 100, width: 400, height: 40 } }], viewport: { width: 400, height: 200 }, hardZones: [], readingZones: [] };
  const snapshot = emptySnapshot({ sleigh: { region: 0, x: 200, y: 120, santa: true, dir: 1 } });
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot }, host });
  scene.mount({ app: { renderer: { resolution: 2 } }, stage });
  scene.render();
  assert.equal(scene.getStats().lights, 1, "光源池接入 1 盏（雪橇暖光）");
  const lightsLayer = stage.children[1].children[8];
  const lit = lightsLayer.children.filter((c) => c.visible);
  assert.equal(lit.length, 1);
  assert.equal(lit[0].blendMode, "add", "池 Sprite 是 additive");
  assert.ok(Math.abs(lit[0].alpha - 0.22) < 1e-9, "亮度沿用原 sleighAura 的 0.22");
  assert.ok(!/sleighAura/.test(src42.replace(/\/\*[\s\S]*?\*\//g, "").replace(/SnowFX 4\.1：雪橇暖光（原 sleighAura 专用 Sprite）改走统一光源池。/, "")), "专用 sleighAura Sprite 已由光源池取代");
  scene.dispose();
});

/* ---------- 双后端一致性：同一固定种子快照下顶线同源、流星尘埃数与围巾摆幅相等 ---------- */
test("双后端一致性：Canvas2D 雪面顶线＝raxSnowBuildPileSegments 同源节点（偏差 0）；流星尘埃在世颗数与围巾摆幅两后端同一数值", () => {
  const phys = load(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"], ["zuSnowCreatePile"]);
  const pile = phys.zuSnowCreatePile({ id: "c", epoch: 1, kind: "capsule", role: "capsule", x0: 0, x1: 360, top: 300, baseY: 400, legal: true,
    radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: 9, right: 351 } }, 24, 120);
  const rng = lcg(963);
  for (let i = 0; i < 2500; i++) { pile.deposit(120 + (rng() - 0.5) * 120, 30); pile.relax(); }
  const snap = pile.snapshot();
  const shared = load(["39-snow-display"], ["raxSnowBuildPileSegments", "raxSnowMeteorDustAt", "raxSnowScarfSwing"]);
  const c2d = load(["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "11-render"], ["zuThemePaintSnow"], { ZU_TOKENS: pack.PACK_TOKENS, ZU_DEBUG: [] });
  const rec = recordingCtx();
  const before = JSON.stringify(snap.heights);
  c2d.zuThemePaintSnow(rec.ctx, { piles: [snap], flakes: [], viewport: { height: 400 } }, false);
  assert.equal(JSON.stringify(snap.heights), before, "物理 heights 只读");
  const segs = shared.raxSnowBuildPileSegments(snap, 48, 1, 1200);
  const nodes = [];
  for (const seg of segs) for (const p of seg.points) if (p.h > 0.02) nodes.push([p.x, p.base - Math.max(1.8, p.h)]);
  const top = rec.fills[0].path.slice(0, nodes.length).map((c) => [c[1], c[2]]);
  assert.equal(top.length, nodes.length);
  let maxDev = 0;
  for (let i = 0; i < nodes.length; i++) maxDev = Math.max(maxDev, Math.abs(top[i][0] - nodes[i][0]), Math.abs(top[i][1] - nodes[i][1]));
  assert.equal(maxDev, 0, "同一固定种子快照：Canvas2D 顶线与 GPU 折线逐点相同（偏差 " + maxDev + "）");
  /* 流星尘埃：同一颗流星、同一时刻，两后端各自求值在世颗数与坐标逐位相等（同一共享函数） */
  const meteor = { region: 0, x: 300, y: 120, age: 0.86 }, origin = { x: 120, y: 60 }, vel = { x: 360, y: -140 };
  const countA = [], countB = [];
  for (let k = 0; k < 14; k++) { const d = shared.raxSnowMeteorDustAt(meteor, origin, vel, k); if (d) countA.push(d); }
  const shared2 = load(["39-snow-display"], ["raxSnowMeteorDustAt", "raxSnowScarfSwing"]);
  for (let k = 0; k < 14; k++) { const d = shared2.raxSnowMeteorDustAt(meteor, origin, vel, k); if (d) countB.push(d); }
  assert.equal(countA.length, 8);
  assert.deepEqual(countA, countB, "流星尘埃数与坐标两后端相等（在世 8 颗）");
  /* 围巾摆幅：同一风场读数与模拟钟下相位一致 */
  for (const wind of [{ x: 0, t: 0 }, { x: 150, t: 3 }]) {
    for (const t of [0.37, 2.9]) {
      assert.equal(shared.raxSnowScarfSwing(wind, t, 7), shared2.raxSnowScarfSwing(wind, t, 7), "围巾 swing 同相位");
    }
  }
  /* 两个渲染源文件都消费共享函数（结构断言：不是各自另算一套） */
  assert.ok(/raxSnowMeteorDustAt\(/.test(pack.fragmentSource("42-scene.js")) && /raxSnowMeteorDustAt\(/.test(pack.fragmentSource("11-render.js")), "GPU 与 Canvas2D 都走共享尘埃函数");
  assert.ok(/raxSnowScarfSwing\(/.test(pack.fragmentSource("42-scene.js")) && /raxSnowScarfSwing\(/.test(pack.fragmentSource("11-render.js")), "GPU 与 Canvas2D 都走共享围巾函数");
});

test("Graphics 复用上次绘制的亚像素雪面，累积变化、换色与恢复强制重建", () => {
  const api = load(SCENE_NAMES, ["raxCreateSnowPileMesh"]);
  const { Pixi } = miniPixi();
  const mesh = api.raxCreateSnowPileMesh(Pixi, new Pixi.Container(), "dark", null);
  mesh.setSimple(true);
  const pile = pileWith(300, even);
  for (const height of [8, 8.08, 8.16, 8.24, 8.32]) {
    pile.heights.fill(height);
    mesh.update([pile], "dark", 2, 24, [true]);
  }
  assert.equal(mesh.stats().uploads, 2);
  mesh.update([pile], "light", 2, 24, [true]);
  mesh.invalidate();
  mesh.update([pile], "light", 2, 24, [true]);
  assert.equal(mesh.stats().uploads, 4);
  mesh.destroy();
});

test("大窗 SnowTale 挂载和跨屏均限制背板，小窗保留原生分辨率", () => {
  const api = load(SCENE_NAMES, ["raxCreateSnowTaleScene"]);
  const { Pixi, doc } = miniPixi();
  const host = { appearance: "dark", surfaces: [], viewport: { width: 1782, height: 1099 } };
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { drawSnapshot: () => emptySnapshot() }, host });
  const pixels = [];
  scene.mount({ app: { renderer: { resolution: 2 } }, stage: new Pixi.Container(), resize(w, h, dpr) {
    this.app.renderer.resolution = dpr;
    pixels.push(Math.round(w * h * dpr * dpr));
  } });
  scene.resize({ width: 640, height: 480, dpr: 2 });
  scene.resize({ width: 1920, height: 1080, dpr: 2 });
  assert.deepEqual(pixels, [4500000, 4500000]);
  scene.dispose();
});
