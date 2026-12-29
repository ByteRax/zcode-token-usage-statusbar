"use strict";
/* SnowFX 5.2 R4 · 双后端材质一致性（同一高度场快照：WebGL 的 GLSL 网格 vs Canvas2D 画法）；SnowFX 5.2 R4.1 扩成四条后端、分区对比。
 * SnowFX 5.2 R4.2 · P2-01：结果语义改走 helpers/pixel-validation-result——页面没返回结果（{}／null／undefined）、上下文可用却缺某条测量、
 * 测量字段 NaN／Infinity／缺失，一律 FAIL（旧写法 `if (!m || !m.results) t.skip(...)` 把这些记成跳过：求值器换成 async () => ({}) 时
 * 两条本该失败的用例被记成 2 条跳过）。只有页面明确报某个 WebGL 上下文拿不到才算未覆盖（PARTIAL）：涉及它的联合比较明确记为未覆盖，
 * 其余后端的绝对门槛与饱和场景照常断言；Canvas2D 是宿主必备能力，拿不到 2D 上下文是 FAIL。
 * 页面与断言在 helpers/snowfx-material-parity-page（theme-snowfx-52r42-pixel-result 往同一套断言里注入故障）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const { evalInChrome, skipReason, browserNote } = require("./helpers/headless-chrome-eval.cjs");
const { pageExpression, assertTwoBackendParity, assertFourBackendParity } = require("./helpers/snowfx-material-parity-page.cjs");

test("同一高度场快照下 WebGL 与 Canvas2D 的材质一致：有效雪面平均亮度差 ≤0.025、顶部坡向明暗都有且相差不到一倍、深处都干净、Canvas2D 洁净度门槛与 WebGL 相同、顶亮底暗的关系一致",
  { skip: skipReason }, async (t) => {
    const m = await evalInChrome(pageExpression(true));
    assertTwoBackendParity(t, m, { browser: browserNote });
  });

test("R4.1 四条后端分区一致（WebGL2 ES300／WebGL1 ES100／Canvas2D 正式／Canvas2D 内联）：各深度带、内部、接触带、迎光坡、背光坡、左右两区与参照后端的平均亮度差 ≤0.05，受光坡都比背光坡亮，冷色差 ≤0.03；预算饱和场景左右两半都有坡向明暗",
  { skip: skipReason }, async (t) => {
    const m = await evalInChrome(pageExpression(true));
    const inline = await evalInChrome(pageExpression(false));
    assertFourBackendParity(t, m, inline, { browser: browserNote });
  });

test("雪浪两条后端同源：GPU 密度纹理打包的是 3×3 平滑后的密度场（Canvas2D 等值轮廓的同一份），不是原始场——原始场的逐行起伏会把 GPU 雪浪切成一摞叠板", () => {
  const WAVE = ["39-snow-display", "25-snow-density", "26-wave-mesh"];
  const api = new Function(WAVE.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn { raxSnowCreateWaveMesh, raxSnowDensityFieldCreate, raxSnowDensityBuild };")();
  /* 迷你 Pixi（与 theme-snowfx-52r2-vis-backend 同款）：2D 上下文带 createImageData／putImageData，后者截获纹理字节 */
  const putImages = [];
  class Node { constructor() { this.children = []; this.parent = null; this.visible = true; this.destroyed = false; this.position = { set() { } }; this.scale = { set() { } }; } addChild(c) { c.parent = this; this.children.push(c); return c; } destroy() { this.children = []; this.destroyed = true; } }
  class Buffer { constructor(d) { this.data = d; } update() { } }
  class Geometry { constructor(o) { this.buffers = {}; for (const [k, a] of Object.entries(o.attributes)) this.buffers[k] = new Buffer(a.buffer); this.index = new Buffer(o.indexBuffer); this.indexCount = 0; } }
  class Shader { constructor(r) { this.resources = r; } static from(o) { const g = {}; for (const [gk, gv] of Object.entries(o.resources || {})) g[gk] = gv && typeof gv === 'object' && Object.values(gv).every((x) => x && typeof x === 'object' && "value" in x) ? { uniforms: Object.fromEntries(Object.entries(gv).map(([k, v]) => [k, v.value])) } : gv; return new Shader(g); } destroy() { } }
  class Mesh extends Node { constructor(o) { super(); this.geometry = o.geometry; this.shader = o.shader; } }
  class CanvasSource { constructor(o) { this.resource = o.resource; this.resolution = 1; } update() { } destroy() { } }
  class Texture { constructor(o) { this.source = o && o.source; } destroy() { } }
  class Graphics extends Node { clear() { return this; } moveTo() { return this; } lineTo() { return this; } quadraticCurveTo() { return this; } closePath() { return this; } fill() { return this; } stroke() { return this; } }
  const doc = { createElement() { return { width: 0, height: 0, getContext() { return { createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }, putImageData(img) { putImages.push(img); } }; } }; } };
  const Pixi = { Container: Node, Graphics, Geometry, Shader, Mesh, CanvasSource, Texture };
  /* 一撮静止重质量点（密铺格）＋一排松散点：原始场在格行之间有起伏，平滑场没有 */
  const count = 46, pos = new Float32Array(count * 2), mass = new Float64Array(count).fill(1), vel = new Float32Array(count * 2);
  for (let i = 0; i < 40; i++) { pos[i * 2] = 46 + (i % 5) * 0.8; pos[i * 2 + 1] = 42 + Math.floor(i / 5) * 0.7; }
  for (let i = 40; i < count; i++) { pos[i * 2] = 30 + i; pos[i * 2 + 1] = 47; }
  const patch = { count, positions: pos, masses: mass, velocities: vel, x0: 0, x1: 96, patchHeight: 50, floorY: 300, dir: 1 };
  const wm = api.raxSnowCreateWaveMesh({ Pixi, parent: new Pixi.Container(), gfx: new Pixi.Graphics(), document: doc, gl: null, appearance: "dark" });
  const r = wm.render(patch, {});
  assert.ok(r.drawn && putImages.length >= 1, "网格路径画了雪浪、纹理已打包");
  const q = wm.stats().quality, field = api.raxSnowDensityFieldCreate();
  assert.ok(api.raxSnowDensityBuild(field, patch, q), "同一补丁按同一质量档重建密度场");
  const img = putImages[putImages.length - 1].data, maxCols = 80;
  let cells = 0, rawMismatch = 0, smoothMismatch = 0;
  for (let row = 0; row < field.rows; row++) for (let c = 0; c < field.cols; c++) {
    const i = row * field.cols + c, z = (row * maxCols + c) * 4, expect = Math.min(255, field.smooth[i] * 127.5), raw = Math.min(255, field.density[i] * 127.5);
    if (expect < 0.5 && raw < 0.5) continue;
    cells++;
    if (Math.abs(img[z] - expect) > 0.51 + 1e-9) smoothMismatch++;
    if (Math.abs(img[z] - raw) > 0.51 + 1e-9) rawMismatch++;
  }
  assert.ok(cells > 50, "夹具成立：场里有实体格（" + cells + " 格）");
  assert.equal(smoothMismatch, 0, "纹理的每一格都等于平滑场×127.5（不一致 " + smoothMismatch + " 格）");
  assert.ok(rawMismatch > 0, "夹具成立：原始场与平滑场在这些格上确实不同（" + rawMismatch + " 格）——旧写法打包原始场时这条会红");
});
