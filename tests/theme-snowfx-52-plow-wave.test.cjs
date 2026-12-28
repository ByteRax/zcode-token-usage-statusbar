"use strict";
/* SnowFX 5.2 · 连续雪浪（第十三节）：MPM 材料点投影成逐列连续轮廓——两条绘制后端共用一份几何、路径与配色；
 * 补丁窗口留薄底（雪面不再露出 96px 的洞）、远端挡墙（窗口外的雪不按安息角流进来）、程序化楔形雪浪让位。
 * 旧画法＝每个材料点一个小方块（点距 5px、每列 1–8 层），看上去是一把散点。
 * 本轮实证的坑：共享路径函数曾写成链式 moveTo(...).lineTo(...)——Pixi Graphics 返回自身，CanvasRenderingContext2D
 * 返回 undefined，Canvas2D 回退路径直接崩；列箱 3px 对 5px 点距有混叠（24px 厚的雪被画成 16px）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const pack = require("./helpers/theme-pack-load.cjs");
const fakeGpu = require("./helpers/snowfx-gpu-fake.cjs");

const PHYS = ["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
const DISPLAY = ["39-snow-display", "40-scene-assets"];
const SCENE_NAMES = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "40-scene-assets", "41-scene-pile-mesh", "42-scene", "44-snow-ladder", "45-snow-flake-batch"];
function load(names, exported, extra) {
  const globals = Object.assign({ ZU_TOKENS: pack.PACK_TOKENS }, extra || {});
  const keys = Object.keys(globals);
  return new Function(...keys, names.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61)) | t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const display = load(DISPLAY, ["raxSnowWaveOutline", "raxSnowWavePath", "raxSnowWavePaint", "raxSnowPatchToWorld"]);
/* 一段 24px 厚的实雪（6 列 × 8 层，每点质量 9＝5px×3px）＋右上方一团下面没有实体的松雪。 */
function patchView(extra) {
  const pos = [], mass = [];
  for (let cx = 10; cx <= 35; cx += 5) for (let i = 0; i < 8; i++) { pos.push(cx, 48.5 - 3 * i); mass.push(9); }
  pos.push(48, 36, 51, 32, 54, 37); mass.push(14, 12, 15);
  return Object.assign({ id: 1, epoch: 1, x0: 100, x1: 196, floorY: 200, patchHeight: 50, dir: 1, count: mass.length,
    positions: new Float32Array(pos), masses: new Float32Array(mass), source: "cpu", stepId: 9, gpuGen: -1, bladeX: NaN }, extra || {});
}

test("连续轮廓几何：实体高＝列质量／列宽、不高于真实材料点；雪尖取最高点且最多高出实体 10px；loose＝实体／雪尖", () => {
  const wave = display.raxSnowWaveOutline(patchView());
  const ground = 200, kSolid = Math.floor(20 / wave.bin), kLoose = Math.floor(51 / wave.bin);
  assert.equal(wave.ground, 200, "地面在 floorY（局部 y 向下，地面＝patchHeight 处）");
  assert.ok(Math.abs((ground - wave.body[kSolid]) - 14.4) < 1.5, "实雪：实体高＝列质量 72／列宽 5＝14.4px：" + (ground - wave.body[kSolid]).toFixed(2));
  assert.ok(wave.body[kSolid] >= wave.crest[kSolid] - 2, "实体顶不高于真实材料点 2px 以上");
  assert.ok(Math.abs(wave.crest[kSolid] - 177.5) < 1e-6, "雪尖落在最高材料点的世界坐标上（域顶 150＋局部 y 27.5；硬编码 56 会得到 171.5）：" + wave.crest[kSolid]);
  assert.ok(ground - wave.body[kLoose] < 8, "松雪下面没有实体：" + (ground - wave.body[kLoose]).toFixed(2));
  const wantLoose = Math.min(18, (ground - wave.body[kLoose]) + 10);
  assert.ok(Math.abs((ground - wave.crest[kLoose]) - wantLoose) < 1e-6, "松雪的雪尖＝min(最高点 18px, 实体高＋10px)");
  assert.ok(wave.loose[kSolid] > 0.55 && wave.loose[kLoose] < 0.4, "loose：实雪明显大于松雪（松雪点比质量摊得更高）：" + wave.loose[kSolid].toFixed(2) + "/" + wave.loose[kLoose].toFixed(2));
  /* 列与点错位不出一行高一行低：整段的列高都落在 14.4 的 ±2.5px 内（3px 列箱时是 16.5 与低谷交替）。 */
  const heights = [];
  for (let k = 0; k < wave.n; k++) if (wave.xs[k] >= 112 && wave.xs[k] <= 34 + 100) heights.push(ground - wave.body[k]);
  assert.ok(heights.length >= 4 && Math.max(...heights) - Math.min(...heights) < 2.5, "实雪段各列实体高平滑：" + heights.map((h) => h.toFixed(1)).join(" "));
});

test("车后的材料点不进轮廓：铲刃左侧（dir=+1）的点已转交铲斗，不再画成落在地上的雪", () => {
  const withBlade = display.raxSnowWaveOutline(patchView({ bladeX: 25 }));
  assert.equal(withBlade.xs[Math.floor(10 / withBlade.bin)], 112.5, "列中心＝x0＋(k＋0.5)×列宽");
  assert.equal(withBlade.body[Math.floor(10 / withBlade.bin)], 200, "铲刃左边（局部 x 10、15、20）的列高度为 0");
  assert.ok(200 - withBlade.body[Math.floor(30 / withBlade.bin)] > 8, "铲刃右边的列照画");
  const behindDir = display.raxSnowWaveOutline(patchView({ bladeX: 25, dir: -1 }));
  assert.ok(200 - behindDir.body[Math.floor(10 / behindDir.bin)] > 8 && 200 - behindDir.body[Math.floor(30 / behindDir.bin)] < 2, "dir=−1 时反过来：铲刃右侧（30、35）的点不画，只剩相邻列平滑过来的 1px");
});

test("路径函数：逐句调用不链式——moveTo 返回 undefined 的 CanvasRenderingContext2D 也画得出闭合多边形与雪尖环带", () => {
  const calls = [];
  const path = { moveTo(x, y) { calls.push(["m", x, y]); }, lineTo(x, y) { calls.push(["l", x, y]); },
    quadraticCurveTo(cx, cy, x, y) { calls.push(["q", cx, cy, x, y]); }, closePath() { calls.push(["z"]); } };   /* 全部返回 undefined */
  const wave = display.raxSnowWaveOutline(patchView());
  assert.equal(display.raxSnowWavePath(path, wave, 0), path, "返回传入的路径对象");
  const xs = calls.filter((c) => c[0] !== "z").map((c) => c[c.length - 2]);
  for (const x of xs) assert.ok(x >= 100 - 1e-6 && x <= 200 + 1e-6, "顶点 x 不出轮廓横向范围（窗口 96＝19.2 个 5px 列，末列多出半列）：" + x);
  assert.deepEqual(calls[0], ["m", 100, 200], "实体带从左下角（地面）起笔");
  assert.equal(calls[calls.length - 1][0], "z", "实体带闭合");
  assert.ok(calls.some((c) => c[0] === "l" && c[1] === 200 && c[2] === 200), "实体带右下角落回地面");
  assert.ok(calls.filter((c) => c[0] === "q").length >= wave.n, "顶线逐列二次贝塞尔");
  calls.length = 0;
  display.raxSnowWavePath(path, wave, 1);
  assert.equal(calls[0][1], 100, "雪尖带从左缘起笔");
  assert.equal(calls[calls.length - 1][0], "z", "雪尖带闭合");
});

test("配色：两条后端同一组数值——实体带取雪堆表层色、松散略透，雪尖更白更透，描边冷蓝", () => {
  const wave = display.raxSnowWaveOutline(patchView());
  for (const light of [true, false]) {
    const p = display.raxSnowWavePaint(wave, light);
    assert.equal(p.hasCrest, true, "有松雪 → 画雪尖带");
    assert.ok(p.bodyAlpha >= 0.8 && p.bodyAlpha <= 0.96, "实体带透明度在 0.80–0.96：" + p.bodyAlpha);
    assert.equal(p.bodyCss, "#" + p.body.toString(16), "同一种颜色的 Pixi 与 CSS 两种写法一致");
    assert.equal(p.crestCss, "#" + p.crest.toString(16));
    assert.equal(p.crestAlpha, 0.5);
    assert.equal(p.edge, 0xc7d9f5);
  }
  const dark = display.raxSnowWavePaint(wave, false), lightP = display.raxSnowWavePaint(wave, true);
  assert.notEqual(dark.body, lightP.body, "深浅两套外观的表层色不同");
});

/* ── 场景层：补丁窗口留薄底、远端挡墙 ── */
test("补丁窗口留薄底：激活后窗口里的雪面仍有 12% 高度（不再整段断开露出 96px 的洞），提取量按比例少记", () => {
  const m = fakeGpu.loadModules();
  let lane = new Float64Array(240); for (let i = 0; i < 240; i++) lane[i] = 20;   /* 3px 一列，厚 20px */
  const mgr = m.zuMpmCreatePatchManager({
    extract: (r, l, rr, f) => { let sum = 0; for (let i = Math.floor(l / 3); i < Math.ceil(rr / 3); i++) { const w = Math.max(0, Math.min(rr, (i + 1) * 3) - Math.max(l, i * 3)); const cut = lane[i] * w * f; lane[i] -= cut / 3; sum += cut; } return sum; },
    deposit: () => true, thicknessAt: (r, x) => lane[Math.max(0, Math.min(239, Math.floor(x / 3)))], floorAt: () => 300, regionBounds: () => ({ x0: 0, x1: 720 }) });
  const plow = fakeGpu.PLOW({ front: 200 });
  assert.equal(mgr.maybeActivate(plow), true);
  const act = mgr.active;
  let minFrac = Infinity, maxFrac = 0;
  for (let x = act.x0 + 6; x < act.x1 - 6; x += 3) { const h = lane[Math.floor(x / 3)]; if (h <= 0) continue; minFrac = Math.min(minFrac, h / 20); maxFrac = Math.max(maxFrac, h / 20); }
  assert.ok(minFrac > 0.08 && maxFrac < 0.2, "窗口内部每列留下 8%–20% 高度（窗口两缘按重叠长度部分切）：" + minFrac.toFixed(2) + "–" + maxFrac.toFixed(2));
  assert.equal(lane[Math.floor(190 / 3)], 20, "窗口外的雪没动");
  assert.ok(lane[98] < 20 && lane[98] > 4, "窗口远缘的那一列（[294,297) 只与窗口重叠 2px）按重叠长度只切一部分：" + lane[98].toFixed(1));
  assert.ok(act.mass < 96 * 20 * 0.95 && act.mass > 96 * 20 * 0.7, "提取量≈窗口雪量的 88%：" + act.mass.toFixed(0));
});

test("远端挡墙：活动补丁的远端，窗口外的前方雪不按安息角流进薄底窗口；补丁排水后恢复", () => {
  const api = load(PHYS, ["zuSnowCreatePile"]);
  const pile = api.zuSnowCreatePile({ id: "p", epoch: 1, x0: 0, x1: 300, baseY: 100, legal: true, role: "ground" }, 44, 100, true);   /* 100 列 → 3px 一列 */
  for (let x = 2; x < 298; x += 1) assert.ok(pile.deposit(x, 300));   /* 全长厚雪 */
  const h = (x) => { const s = pile.snapshot(); for (let i = 0; i < s.binEdges.length; i++) if (x >= s.binEdges[i][0] && x < s.binEdges[i][1]) return s.heights[i]; };
  assert.ok(pile.extract(0, 96, 0.88));
  const far0 = h(99), edge0 = h(97.5);
  for (let i = 0; i < 40; i++) pile.relax(undefined, 96);
  assert.ok(Math.abs(h(99) - far0) < far0 * 0.02 && Math.abs(h(97.5) - edge0) < 0.2, "挡墙外的列几乎不动：" + far0.toFixed(2) + " → " + h(99).toFixed(2));
  assert.equal(pile.isSettled(), true, "挡墙期间没有搬运，松弛休眠");
  /* 撤掉挡墙后要先把松弛叫醒（没有搬运时 relax 休眠）：前方少许雪被取走即可（落在满列上的雪叫不醒它）。 */
  assert.ok(pile.extract(150, 153, 0.05) > 0);
  for (let i = 0; i < 5; i++) pile.relax();
  assert.ok(h(99) < far0 * 0.85 && h(97.5) < edge0 * 0.85, "撤掉挡墙后紧邻窗口的前方雪按安息角流进窗口：" + h(99).toFixed(2) + "/" + h(97.5).toFixed(2) + "（原 " + far0.toFixed(2) + "）");
  assert.ok(Math.abs(pile.ledger().error) < 1e-9, "pile 账本闭合");
});

/* ── GPU 场景分片：真实 42-scene，迷你 Pixi 桩（Graphics 记录路径与填充） ── */
function miniPixi() {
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
  const doc = { createElement: () => ({ width: 0, height: 0, getContext: fakeCtx }), createElementNS: () => ({ style: {} }) };
  return { Pixi: { Container: Node, Sprite, Graphics, CanvasSource, Texture, Rectangle, Geometry, Shader, Mesh }, doc, graphics };
}
function loadFxBatch() {
  const src = fs.readFileSync(path.join(pack.ROOT, "src/theme-engine/runtime/fx-batch.js"), "utf8");
  return new Function(src + "\nreturn { raxCreateInstancedQuadBatch: raxCreateInstancedQuadBatch };")();
}
function sceneWith(snapshot) {
  const api = load(SCENE_NAMES, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 1 }, FX: loadFxBatch() });
  const { Pixi, doc, graphics } = miniPixi();
  let current = snapshot;
  const host = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 100, width: 400, height: 100 } }], viewport: { width: 400, height: 200 },
    snowViewport: { x: 0, y: 0, width: 400, height: 200 }, hardZones: [], readingZones: [] };
  const clock = { value: 0 };
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => current }, host, now: () => clock.value, flakePath: "instanced" });
  scene.mount({ app: { renderer: { resolution: 1, gl: { VERSION: 1, getParameter: () => "WebGL 2.0 (OpenGL ES 3.0 Chromium)" } } }, stage });
  return { scene, clock, graphics, stage, set: (snap) => { current = snap; } };
}
const emptySnapshot = (extra) => Object.assign({ piles: [], flakes: [], balls: [], snowmen: [], trees: [], buddies: [], gifts: [], flyingGifts: [], prizes: [],
  cannons: [], parachutes: [], clumps: [], glints: [], sparkles: [], bursts: [], auroras: [], meteors: [], ladders: [] }, extra || {});
/* 把测试用补丁视图整体抬到地面上方（原点在地面处，轮廓会把实体压到 0 高）。 */
function lifted(extra) {
  const patch = patchView(extra), pos = [];
  for (let i = 0; i < patch.count; i++) pos.push(patch.positions[i * 2], patch.positions[i * 2 + 1] - 10);
  patch.positions = new Float32Array(pos);
  return patch;
}
const mpmGfxOf = (s) => s.graphics.find((g) => typeof g.didDraw !== "undefined");
/* SnowFX 5.2 R2（P1-01）：PixiJS 的两个阶段——scene.render() 只把几何记进 Graphics；「渲染器本帧确实渲染了这个图层」
 * 由 Pixi 的 onRender 回调给出（挂在 fx 层上）。夹具没有渲染器：render() 之后由这里替渲染器走一遍 onRender。 */
function renderFrame(s) {
  s.scene.render();
  const walk = (n) => { if (!n) return; if (typeof n.onRender === "function") { const f = n.onRender; n.onRender = null; f.call(n); } for (const c of n.children) walk(c); };
  walk(s.stage);
}

test("GPU 场景：补丁活动期 fx 层的 MPM 图元画出实体带＋雪尖带（连续轮廓，不是逐点方块）；补丁消失即清空", () => {
  let rendered = 0;
  const patch = lifted({ floorY: 190, onRendered: () => { rendered++; } });
  const s = sceneWith(emptySnapshot({ patch }));
  renderFrame(s); renderFrame(s);
  const mpm = mpmGfxOf(s);
  assert.ok(mpm && mpm.didDraw === true, "MPM 图元画了东西");
  assert.equal(rendered, 2, "每次绘制回报一次有效提交");
  const body = mpm.fills[0], crest = mpm.fills[1];
  assert.ok(body.o.alpha >= 0.8 && body.o.alpha <= 0.96, "实体带透明度取共享配色：" + body.o.alpha);
  assert.ok(body.ops.filter((o) => o[0] === "q").length >= 18, "顶线逐列贝塞尔（≥18 列）");
  assert.ok(!body.ops.some((o) => o[0] === "r"), "没有逐点矩形（旧画法每点一个 rect）");
  assert.ok(body.ops.some((o) => (o[0] === "m" || o[0] === "l") && Math.abs(o[2] - 190) < 1e-6), "底边贴地面 floorY=190");
  assert.equal(crest.o.alpha, 0.5, "雪尖带更透");
  assert.equal(mpm.strokes.length, 2, "每次绘制一次描边");
  assert.ok(mpm.strokes.every((st) => st.o.color === 0xc7d9f5), "实体带描边取共享冷蓝");
  s.set(emptySnapshot({}));
  s.clock.value += 100; s.scene.render();
  assert.equal(mpm.didDraw, false, "补丁消失：下一帧清空");
});

test("程序化楔形雪浪让位：MPM 连续雪浪在画面上时 syncPlow 不画程序化雪浪；它离开后淡入，空轮廓时立刻全额顶上", () => {
  const src42 = pack.fragmentSource("42-scene"), src11 = pack.fragmentSource("11-render");
  assert.ok(/if \(wm > 0\.6 && waveFade > 0\.01\)/.test(src42) && /var RAX_SNOW_WAVE_HOLD = 0\.05;/.test(src42), "GPU：按淡入系数画程序化雪浪，保持窗 0.05s");
  assert.ok(/mpmFreshAt = animTime;/.test(src42) && /if \(!wave\.solid\) mpmFreshAt = -1e9;/.test(src42), "GPU：只有画出实体带才刷新「在画面上」的时刻；空轮廓立刻清掉");
  assert.ok(/mpmFreshClock = paintedMpm/.test(src11) && /waveFade = sinceWave > 0 \? Math\.min\(1, sinceWave \/ 0\.05\) : 0/.test(src11), "Canvas2D：同一口径（按模拟钟淡入），时钟由 draw 从返回值更新");
  assert.ok(!/^[^/\n]*mpmFreshClock = Number/.test(src11), "Canvas2D：包级函数里不再直接给渲染器闭包变量赋值（严格模式下抛错）");
  /* 行为：补丁在场 → 楔形不画；拿掉补丁 → 淡入；补丁在但轮廓为空 → 立刻全额画。 */
  const plow = { region: 0, routeClass: "ground", x: 180, dir: 1, faceDir: 1, scale: 0.5, vx: 40, bladeLift: 0, waveMass: 20, bladeLoad: 800, squat: 0.2,
    model: { wheelA: -14, wheelB: 20, blade: -39, bodyHalf: 44 }, style: "classic", speed: 1 };
  const pile = { x0: 0, x1: 400, top: 0, baseY: 190, binWidth: 4, binEdges: Array.from({ length: 100 }, (_, i) => [i * 4, i * 4 + 4]), heights: new Array(100).fill(0),
    baseProfile: new Array(100).fill(190), raised: null, supportSpan: { left: 0, right: 400 }, maxDepth: 44, density: new Array(100).fill(1) };
  const s = sceneWith(emptySnapshot({ patch: lifted({ x0: 180, x1: 276, floorY: 190 }), plow, piles: [pile] }));
  const wedgeOf = () => {   /* 铲车盒子里的程序化雪浪图元：白色 0xfcfcfc 填充 */
    const find = (node) => { if (!node) return null; if (node.fills && node.fills.some((f) => f.o && f.o.color === 0xfcfcfc)) return node; for (const c of node.children) { const r = find(c); if (r) return r; } return null; };
    return find(s.stage);
  };
  s.scene.render();
  assert.equal(mpmGfxOf(s).didDraw, true, "MPM 轮廓在画面上");
  assert.equal(wedgeOf(), null, "补丁在场（有实体）：程序化雪浪不画（两层雪浪叠在一起是一块白幕）");
  s.set(emptySnapshot({ plow, piles: [pile] }));
  s.scene.step(1 / 20); s.scene.render();   /* 场景的动画钟在 step(dt) 里推进（provider 每帧调一次） */
  const w = wedgeOf();
  assert.ok(w, "补丁消失 0.05s：程序化雪浪淡入到全额（画面不断档）");
  assert.ok(w.fills.some((f) => f.o.color === 0xfcfcfc && Math.abs(f.o.alpha - 0.97) < 1e-9), "保持窗过后不透明度回到 0.97");
  s.set(emptySnapshot({ patch: lifted({ x0: 180, x1: 276, floorY: 190, bladeX: 200 }), plow, piles: [pile] }));   /* 所有点都在铲刃后方：空轮廓 */
  s.scene.step(1 / 60); s.scene.render();
  const w2 = wedgeOf();
  assert.ok(w2.fills.some((f) => f.o.color === 0xfcfcfc && Math.abs(f.o.alpha - 0.97) < 1e-9), "补丁尾部轮廓已空：程序化雪浪立刻全额顶上");
});

/* ══ 第二轮审查（视觉与交互）回归 ══
 * 审查用仓库构建器同序的严格模式工厂源复现：Canvas2D 路径在包级函数 zuThemePaintSnow 里给渲染器闭包变量赋值，
 * 补丁激活的第一帧抛 ReferenceError、雪景按 render_failed 被拆掉。旧的 Canvas2D 测试都用非严格的 new Function 装载，
 * 所以一直没抓到——下面的渲染用例一律加 "use strict"。 */
const RENDER_ALL = ["02-core", "10-snow-physics", "11-render", "14-snow-input", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "31-mouse-snow", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "43-decor-layout"];
function loadStrict(exported) {
  return new Function("ZU_TOKENS", '"use strict";\n' + RENDER_ALL.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn {" + exported.join(",") + "};")(pack.PACK_TOKENS);
}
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
const ysOf = (p) => p.filter((o) => o.length >= 3).slice(1).map((o) => o[2]);
function hillPile(hFn, n, width, baseY) {
  const binEdges = [], heights = [], baseProfile = [];
  for (let i = 0; i < n; i++) { binEdges.push([i * width / n, (i + 1) * width / n]); heights.push(hFn(i, n)); baseProfile.push(baseY); }
  return { x0: 0, x1: width, top: 0, baseY, binWidth: width / n, binEdges, heights, baseProfile, raised: null, maxDepth: 120 };
}
const hAt = (pile, x) => { for (let i = 0; i < pile.binEdges.length; i++) if (x >= pile.binEdges[i][0] && x < pile.binEdges[i][1]) return pile.heights[i]; return pile.heights[pile.heights.length - 1]; };

test("严格模式（生产工厂同款）下 Canvas2D 带 patch 绘制不抛错；雪浪在画面上时程序化楔形让位、补丁不在时立刻回来", () => {
  const api = loadStrict(["zuThemeCreateRenderer", "zuThemeResourceScope"]);
  const faults = [];
  const r = recorder();
  const frames = new Map(); let next = 0;
  const win = { devicePixelRatio: 1, requestAnimationFrame(fn) { frames.set(++next, fn); return next; }, cancelAnimationFrame(id) { frames.delete(id); }, addEventListener() {}, removeEventListener() {} };
  const doc = { visibilityState: "visible", createElement: () => ({ width: 0, height: 0, style: {}, setAttribute() {}, getContext: () => r.ctx }), addEventListener() {}, removeEventListener() {} };
  const host = { visible: true, focused: true, appearance: "dark", busy: false, reduceMotion: true, viewport: { width: 400, height: 200 }, surfaces: [{ rect: { x: 0, y: 0, width: 400, height: 200 } }] };
  const pile = { x0: 0, x1: 400, top: 0, baseY: 190, binWidth: 4, binEdges: Array.from({ length: 100 }, (_, i) => [i * 4, i * 4 + 4]), heights: new Array(100).fill(0), baseProfile: new Array(100).fill(190), raised: null, supportSpan: { left: 0, right: 400 }, maxDepth: 44 };
  const plow = { region: 0, routeClass: "ground", x: 180, dir: 1, faceDir: 1, scale: 0.5, vx: 40, bladeLift: 0, waveMass: 20, bladeLoad: 800, squat: 0.2, model: { wheelA: -14, wheelB: 20, blade: -39, bodyHalf: 44 }, style: "classic", speed: 1 };
  let snap = emptySnapshot({ piles: [pile] });
  const renderOnce = (withPatch, clock, patchExtra) => {
    snap = emptySnapshot({ piles: [pile], plow, patch: withPatch ? lifted(Object.assign({ x0: 180, x1: 276, floorY: 190 }, patchExtra || {})) : undefined, clock });
    r.fills.length = 0;
    const renderer = api.zuThemeCreateRenderer({ root: { children: [], appendChild(node) { this.children.push(node); } }, document: doc, window: win, scope: api.zuThemeResourceScope(),
      quality: "adaptive", now: () => 0, isCurrent: () => true, onFault: (reason) => faults.push(reason), simulation: { drawSnapshot: () => snap, advance() {}, park() {} } });
    assert.equal(renderer.mount(host), true, "挂载（reduceMotion＝挂载即画一帧）");
    const d = renderer.diagnostics();
    renderer.dispose();
    return d;
  };
  /* SnowFX 5.2 R2：楔形改成卷浪（39 的 raxSnowPlowWaveDraw）；SnowFX 5.2 R4.1 轮廓改「铲斗→背肩→波峰→前鼓包→唇部→前坡脚→回铲斗」：
     m q q q q q l z（五段二次曲线；签名串 mqqqqqlz），宽度仍随负载 >15px。按这个签名认出卷浪本体（阴影／层理是别的路径）。 */
  const wedgeOps = (f) => f.path.map((o) => o[0]).join("") === "mqqqqqlz" && (Math.max(...f.path.map((o) => o[1] || 0)) - Math.min(...f.path.map((o) => o[1] || 0))) > 15;
  let d = renderOnce(true, 5);   /* 补丁激活的第一帧：带实体轮廓 */
  assert.deepEqual(faults, [], "带 patch 绘制没有故障（旧实现这里 render_failed）");
  assert.equal(d.frames, 1, "画了一帧");
  assert.equal(r.fills.filter(wedgeOps).length, 0, "MPM 雪浪在画面上：程序化楔形让位");
  r.fills.length = 0;
  d = renderOnce(false, 5.5);   /* 补丁不在：淡入窗已过，全额画（旧实现还要再等 0.2s） */
  assert.deepEqual(faults, []);
  assert.equal(r.fills.filter(wedgeOps).length, 1, "补丁不在：程序化雪浪顶上");
  r.fills.length = 0;
  renderOnce(true, 9, { bladeX: 200 });   /* 补丁在、轮廓里却没有实体（全部点都在铲刃后方）：不能算雪浪在画面上 */
  assert.equal(r.fills.filter(wedgeOps).length, 1, "空轮廓不让位：程序化雪浪照画");
  void d;
});

test("Canvas2D 分层带按「距顶面的深度」放，与 GLSL 同一条曲线：两段 smoothstep 的分带等价、从深到浅每带上缘多画 1px 盖缝；一帧不建渐变；接触带三段渐隐", () => {
  const api = loadStrict(["zuThemePaintSnow", "raxSnowDepthTiers", "raxSnowTierColor"]);
  const r = recorder();
  const pile = hillPile(() => 100, 20, 60, 300);   /* 平顶丘：顶面 y＝200 */
  api.zuThemePaintSnow(r.ctx, emptySnapshot({ piles: [pile] }), true, 0);
  /* SnowFX 5.2 R4：色带不再是手写的「松散层一条＋压实层四级」，而是 39 的 raxSnowDepthTiers——GLSL 顶→中（5–16px）、中→底（14–55px）
   * 两段 smoothstep 的分带等价（带内取均值）：5–16px 六带、16–55px 八带、55px 以深一档；相邻两带亮度差 ≤2.5%，丘坡上不再读出等高线。
   * 每带整段一个多边形、从最深往浅画，上缘比带界高 1px（共用抗锯齿边会漏出一线亮底色）。 */
  const tiers = api.raxSnowDepthTiers(null), n = tiers.length / 4;
  assert.equal(n, 14, "5–16px 六带＋16–55px 八带");
  const tierFills = r.fills.filter((x) => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((k) => api.raxSnowTierColor(true, tiers, k)).includes(x.style));
  assert.equal(tierFills.length, n + 2, "每一带整段一个多边形（" + (n + 1) + " 次）＋贴地底带按最深一档的颜色再填一次：" + tierFills.length);
  const depthOf = (k) => (k === n ? [55, 100] : [tiers[k * 4], tiers[k * 4 + 1]]);
  const css = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((k) => api.raxSnowTierColor(true, tiers, k));
  for (let k = 0; k <= n; k++) {
    const same = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].filter((j) => css[j] === css[k]);   /* 最深两档 8 位取整后同色：按并集核深度范围 */
    const f = r.fills.filter((x) => x.style === css[k]);
    assert.ok(f.length >= 1, "第 " + k + " 带出了笔：" + css[k]);
    const d0 = Math.min(...same.map((j) => depthOf(j)[0])), d1 = Math.max(...same.map((j) => depthOf(j)[1]));
    for (const fill of f) for (const y of ysOf(fill.path)) assert.ok(y >= 200 + d0 - 1 - 0.01 && y <= 200 + Math.min(d1, 100) + 0.01, "第 " + k + " 带落在顶下 " + d0.toFixed(2) + "–" + d1.toFixed(2) + "px（上缘多画 1px 盖缝）：y=" + y);
  }
  /* 带色随深度单调变深、相邻两带 ≤2.5% 亮度（SnowFX 5.2 R3 调色板：mid #E6EFFB、bot #D0E1F4） */
  const lum = (css) => { const m = css.match(/\d+/g).map(Number); return (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255; };
  const lums = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((k) => lum(api.raxSnowTierColor(true, tiers, k)));
  for (let k = 1; k < lums.length; k++) assert.ok(lums[k] <= lums[k - 1] + 1e-9 && lums[k - 1] - lums[k] <= 0.025, "第 " + k + " 带比上一带深、且 ≤2.5%：" + lums[k - 1].toFixed(4) + " → " + lums[k].toFixed(4));
  assert.equal(r.fills.filter((f) => f.style && typeof f.style === "object").length, 0, "一帧不建渐变（旧写法每 3 列一个）");
  /* 贴地接触带（SnowFX 5.2 R3 调色板 contact #9FB9D7）：三段渐隐（GLSL 遮蔽 1−smoothstep(0, 宽度, 距底) 的分带均值 0.9074／0.5／0.0926），都贴底、最宽 9px */
  const contact = r.fills.filter((f) => f.style === "rgb(159,185,215)").sort((x, y) => y.alpha - x.alpha);
  assert.equal(contact.length, 3, "接触带三段");
  assert.deepEqual(contact.map((f) => +f.alpha.toFixed(3)), [0.436, 0.24, 0.044], "三段的 alpha＝contactStrength(0.48)×[0.9074, 0.50, 0.0926]（自底向上；各段＝1−smoothstep 的带内均值）");
  for (const f of contact) assert.ok(Math.max(...ysOf(f.path)) <= 300 + 1e-9 && Math.min(...ysOf(f.path)) >= 300 - 9.01, "接触带不超过 9px：y " + Math.min(...ysOf(f.path)).toFixed(2) + "–" + Math.max(...ysOf(f.path)).toFixed(2));
  assert.equal(Math.max(...contact[0].path.filter((o) => o.length >= 3).map((o) => o[2])), 300, "最深一段贴到承载线 y＝300");
});

test("Canvas2D 一帧的绘制调用：平雪个位数、起伏的丘几十次填充，坡向明暗按连续同向的列合并", () => {
  const api = loadStrict(["zuThemePaintSnow"]);
  const n = 334;
  const flat = recorder();
  api.zuThemePaintSnow(flat.ctx, emptySnapshot({ piles: [hillPile(() => 8, n, 1440, 900)] }), true, 0);
  assert.ok(flat.fills.length <= 10 && flat.fills.filter((f) => f.style && typeof f.style === "object").length === 0, "平雪一帧 ≤10 次填充、0 个渐变：" + flat.fills.length);
  const hill = recorder();
  api.zuThemePaintSnow(hill.ctx, emptySnapshot({ piles: [hillPile((i) => { const u = i / n, L = Math.max(0, 1 - Math.abs(u - 0.12) / 0.12), R = Math.max(0, 1 - Math.abs(u - 0.88) / 0.12); return 6 + 90 * L * L + 70 * R * R; }, n, 1440, 900)] }), true, 0);
  /* 旧写法：79 个渐变＋365 次填充（每 3 列一块、坡向逐列一条）。SnowFX 5.2 R4：深度色带 15 档＋坡向明暗每个连段 5 带（随深度衰减）＋接触带 3 段，
   * 一段厚雪 ≈30 次——仍是一帧 0 个渐变、按连段合并，不逐列出笔。 */
  assert.ok(hill.fills.filter((f) => f.style && typeof f.style === "object").length === 0, "0 个渐变");
  assert.ok(hill.fills.length <= 64, "两侧丘一帧 ≤64 次填充（色带 15＋坡向明暗 ≤3 连段×5＋其余）：" + hill.fills.length);
});

test("Canvas2D 薄雪不被画厚：雪只有 1px 时没有任何填充高过雪面（旧写法按 2px 接触带画到雪面之上）", () => {
  const api = loadStrict(["zuThemePaintSnow"]);
  for (const h of [0.3, 1, 2]) {
    const r = recorder();
    api.zuThemePaintSnow(r.ctx, emptySnapshot({ piles: [hillPile(() => h, 20, 60, 300)] }), true, 0);
    for (const f of r.fills) for (const y of ysOf(f.path)) assert.ok(y >= 300 - h - 0.6, "h=" + h + "：填充 y=" + y + " 不高过雪面 " + (300 - h));
  }
});

test("Canvas2D 坡向明暗与 GLSL 同号：上坡（dh/dx>0，坡面朝左）受光提到纯白、下坡压成冰蓝；连续同向的列并成一个连段、每个连段按深度分带", () => {
  const api = loadStrict(["zuThemePaintSnow", "raxSnowDepthTiers", "raxSnowTierColor"]);
  const r = recorder();
  const half = (i, n) => (i < n / 2 ? 6 + (i / (n / 2)) * 60 : 66 - ((i - n / 2) / (n / 2)) * 60);   /* 左半上坡、右半下坡 */
  const pile = hillPile(half, 40, 120, 300);
  api.zuThemePaintSnow(r.ctx, emptySnapshot({ piles: [pile] }), true, 0);
  /* SnowFX 5.2 R4：坡向明暗的填充＝颜色不属于深度色带、也不是主体／接触带的那些（受光＝纯白，背光＝39 的 raxSnowFormLight 算出的冰蓝，
   * 不再是贴地的冷灰）；每个连段按 46 的 form.fade0／fade1 分 5 带（alpha＝0.985×[1, 0.945, 0.68, 0.32, 0.055]）。 */
  const tiers = api.raxSnowDepthTiers(null), known = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((k) => api.raxSnowTierColor(true, tiers, k)));
  known.add("rgb(254,255,255)"); known.add("rgb(159,185,215)");   /* 浅色 top #FEFFFF、contact #9FB9D7 */
  const shade = r.fills.filter((f) => typeof f.style === "string" && !known.has(f.style));
  const light = shade.filter((f) => f.style === "rgb(255,255,255)"), dark = shade.filter((f) => f.style !== "rgb(255,255,255)");
  assert.ok(light.length >= 1 && dark.length >= 1, "两种坡向都画了：" + light.length + "/" + dark.length);
  const xsOf = (f) => f.path.filter((o) => o.length >= 3).map((o) => o[1]);
  for (const f of light) { const xs = xsOf(f); assert.ok(Math.max(...xs) <= 60 + 30, "提亮只落在左半的上坡（多边形右缘 " + Math.max(...xs).toFixed(1) + "）"); }
  for (const f of dark) { const xs = xsOf(f); assert.ok(Math.min(...xs) >= 60 - 30, "冰蓝只落在右半的下坡（多边形左缘 " + Math.min(...xs).toFixed(1) + "）"); }
  assert.equal(new Set(dark.map((f) => f.style)).size, 5, "背光每个深度带一种目标色（按该带深度的基色 × GLSL 同式的光照系数）：" + [...new Set(dark.map((f) => f.style))].join(" "));
  assert.equal(dark.length, 5, "右坡一个连段、5 个深度带（不是逐列一条）：" + dark.length);
  assert.ok(light.length >= 5 && light.length <= 7, "左坡一个连段、5 个深度带（丘脚不足 7px 的薄列按 faceW 另成子段，至多再多 2 条）：" + light.length);
  const want = [1, 0.9453, 0.6797, 0.3203, 0.0547].map((w) => 0.985 * w);   /* smoothstep 在各带内的均值（首带全强） */
  for (const group of [light, dark]) {
    const got = group.map((f) => f.alpha);
    for (const w of want) assert.ok(got.some((a) => Math.abs(a - w) < 1e-3), "五个深度带的 alpha＝0.985×[1, 0.9453, 0.6797, 0.3203, 0.0547]，缺 " + w.toFixed(4) + "：" + got.map((a) => a.toFixed(4)).join(","));
  }
});

test("坏视图的防御：窗口不是有限数时轮廓为空、路径不发任何指令（旧写法列循环永远到不了终点）", () => {
  const d = load(["39-snow-display"], ["raxSnowWaveOutline", "raxSnowWavePath", "raxSnowWavePaint"]);
  const ops = [];
  const path = { moveTo() { ops.push(1); }, lineTo() { ops.push(1); }, quadraticCurveTo() { ops.push(1); }, closePath() { ops.push(1); } };
  for (const bad of [{ x0: NaN, x1: NaN }, { x0: 100, x1: NaN }, { x0: Infinity, x1: 200 }, { x0: 100, x1: 196, floorY: NaN }]) {
    const w = d.raxSnowWaveOutline(Object.assign({ count: 3, positions: new Float32Array([10, 40, 20, 30, 30, 20]), masses: new Float32Array([9, 9, 9]) }, bad));
    assert.equal(w.n, 0, "空轮廓：" + JSON.stringify(bad));
    assert.equal(w.solid, false);
    d.raxSnowWavePath(path, w, 0); d.raxSnowWavePath(path, w, 1);
    assert.equal(d.raxSnowWavePaint(w, false).solid, false);
  }
  assert.equal(ops.length, 0, "路径不发指令");
  const w = d.raxSnowWaveOutline(patchView({ bladeX: 200 }));   /* 所有点都在铲刃后方 */
  assert.equal(w.solid, false, "没有实体的轮廓不算雪浪在画面上");
  const paint = d.raxSnowWavePaint(w, true);
  assert.equal(paint.bodyCss, "#feffff", "实体带颜色读调色板表层色（浅色；SnowFX 5.2 R3 调色板 top）");
  assert.equal(d.raxSnowWavePaint(d.raxSnowWaveOutline(patchView()), false).bodyCss, "#fcfdff", "深色");
});

test("铲车雪浪不断档：真实物理逐帧判定——作业态里每一帧都有 MPM 实体雪浪或程序化雪浪之一在画面上", () => {
  const api = load(PHYS, ["zuSnowCreateSimulation", "raxSnowWaveOutline"].slice(0, 1), {});
  const d = load(["39-snow-display"], ["raxSnowWaveOutline"]);
  const sim = api.zuSnowCreateSimulation({ width: 600, height: 300, maxDepth: 44, rng: lcg(5250), snowBody: true, snowViewport: { x: 0, y: 0, width: 600, height: 300 },
    surfaces: [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 280, legal: true, occluders: [] }] });
  sim.setGeometry(sim.snapshot ? [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 600, top: 0, baseY: 280, legal: true, occluders: [] }] : [], { width: 600, height: 300 }, { x: 0, y: 0, width: 600, height: 300 });
  sim.configure({ density: 0, flakeSize: 1, wind: 0, busy: false });
  sim.configurePlow({ autoClear: false, intervalMin: 3, speed: 1, style: "classic" });
  for (let x = 60; x < 520; x += 3) sim.spawn({ x, y: 60, vx: 0, vy: 3000, mass: 60, layer: 0, region: 0 });
  for (let i = 0; i < 40; i++) sim.advance(1 / 60);
  assert.equal(sim.requestPlow("manual", 0), true);
  const HOLD = 0.05;
  let freshAt = -1e9, t = 0, gap = 0, longestGap = 0, run = 0, mpmFrames = 0, wedgeFrames = 0, emptyOutline = 0, worked = 0;
  for (let step = 0; step < 60 * 40; step++) {
    sim.advance(1 / 60); t += 1 / 60;
    const p = sim.snapshot().plow;
    if (!p) break;
    const working = p.vm === "accel" || p.vm === "plowing" || p.vm === "heavy";
    const patch = sim.drawSnapshot().patch;
    let mpm = false;
    if (patch && patch.count > 0) {
      const w = d.raxSnowWaveOutline(patch);
      if (w.solid) { mpm = true; freshAt = t; } else { emptyOutline++; freshAt = -1e9; }   /* 与 42／11 同口径：空轮廓立刻清掉「在画面上」 */
    }
    const wedge = p.waveMass > 0.6 && !mpm && t - freshAt > 0;   /* 淡入系数 >0 即算在画面上（保持窗 0.05s） */
    if (mpm) mpmFrames++; else if (patch) void 0;
    if (wedge) wedgeFrames++;
    if (working && p.bladeLift < 0.05 && p.waveMass > 0.6) {
      worked++;
      if (!mpm && !wedge) { gap++; run++; longestGap = Math.max(longestGap, run); } else run = 0;
    }
  }
  assert.ok(worked > 100 && mpmFrames > 30, "作业态采到足够帧：" + worked + "，MPM 雪浪 " + mpmFrames + " 帧");
  assert.ok(emptyOutline > 0 || wedgeFrames > 0, "场景里出现过补丁尾部的空轮廓或程序化雪浪（否则这条断言没咬到）：" + emptyOutline + "/" + wedgeFrames);
  assert.equal(gap, 0, "作业态没有一帧两层雪浪都不在（旧实现每个补丁周期空 0.25–0.7s）");
});
