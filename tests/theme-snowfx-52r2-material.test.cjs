"use strict";
/* SnowFX 5.2 R2 · 积雪材质与光照重构的单一来源对账（46-snow-material）。
 *
 * 46 是两条后端共享材质阈值（色带深度、光照方向、AO、接触带、曲率、断面、风纹、层材质）的唯一权威；
 * GLSL 模板（41）的既有行被 theme-snowfx-41-render 的正则钉住字面量（smoothstep(14.0, 55.0 等），
 * 因此模板保留字面量、由本文件负责「模板字面量 ＝ 46 的值」的对账；模板新增项经 raxSnowGlslVariant
 * 的占位符替换引用 46（缺席时用 41 内建的 RAX_SNOW_MAT_FALLBACK，本文件钉它与 46 逐键相同）。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function load(names, exported) {
  const source = names.map((n) => pack.fragmentSource(n)).join("\n");
  return new Function(source + "\nreturn {" + exported.join(",") + "};")();
}
const CORE = ["39-snow-display", "41-scene-pile-mesh"];

test("46-snow-material：材质常量单一来源——色带深度、光照方向与系数、接触带、薄层阈值齐备且取值与既有画法一致", () => {
  const api = load([...CORE, "46-snow-material"], ["RAX_SNOW_MAT"]);
  const m = api.RAX_SNOW_MAT;
  assert.equal(m.depthTop, 5, "顶部新雪带 0–5px（Canvas2D 旧值 DEPTH_TOP）");
  assert.equal(m.depthMid, 16, "松散层 5–16px（DEPTH_MID）");
  assert.equal(m.depthPack, 14, "压实层 14px 起（DEPTH_PACK）");
  assert.equal(m.depthPackFar, 55, "压实层 55px 饱和（GLSL 既有值）");
  assert.deepEqual(m.lightDir, [-0.52, -0.62, 0.58], "方向光自左上、带 z 分量");
  assert.equal(m.lightAmbient, 0.70, "环境光系数");
  assert.equal(m.lightDiffuse, 0.46, "漫反射系数");
  assert.equal(m.thin, 1.8, "薄雪阈值（THIN）");
  assert.deepEqual(m.contact, { scale: 0.14, min: 2.0, max: 9.0, edge0: 0.8, edge1: 3.0 }, "接触带宽度随厚度的既有参数");
  assert.equal(m.slopeShade, 1.0, "Canvas2D 坡向明暗相对 GLSL 等式的强度（SnowFX 5.2 R4：1＝与 WebGL 同强；旧 0.11 是独立的 alpha 权重）");
  assert.ok(m.curvatureAo > 0 && m.curvatureAo < 0.3, "曲率 AO 强度在保守区间");
  assert.ok(m.sastrugi && m.sastrugi.gain > 0 && m.sastrugi.gain < 0.08, "风纹对比度低（不喧宾夺主）");
  assert.ok(m.sastrugi.drift > 0 && m.sastrugi.drift < 0.02, "风纹漂移极慢");
  assert.ok(m.layer && m.layer.backAlpha > 0.5 && m.layer.backAlpha <= 1 && m.layer.backMix > 0 && m.layer.backMix < 1, "背景层材质参数在合法区间");
  assert.deepEqual(m.dune, { k: 0.7, windowPx: 75, lift: 2.5 }, "背景层派生常数（k·窗口最大−抬升）");
  assert.deepEqual(m.frontCap, { maxPx: 14, minMain: 2.5, gap: 1.5 }, "前景层封顶常数");
});

test("GLSL 模板对账：既有字面量行与 46 的值逐项相同（谁改一边这条就红）", () => {
  const api = load([...CORE, "46-snow-material"], ["RAX_SNOW_MAT", "RAX_SNOW_MESH_FRAG_BODY"]);
  const body = api.RAX_SNOW_MESH_FRAG_BODY, m = api.RAX_SNOW_MAT;
  assert.ok(body.includes("snow = mix(snow, uMidColor, smoothstep(" + m.depthTop.toFixed(1) + ", " + m.depthMid.toFixed(1) + ", distTop));"),
    "松散层深度＝46 的 depthTop/depthMid");
  assert.ok(body.includes("smoothstep(" + m.depthPack.toFixed(1) + ", " + m.depthPackFar.toFixed(1) + ", distTop)"),
    "压实层深度＝46 的 depthPack/depthPackFar");
  assert.ok(body.includes("float light = " + m.lightAmbient.toFixed(2) + " + " + m.lightDiffuse.toFixed(2) + " * ndl;"), "环境／漫反射系数＝46");
  assert.ok(body.includes("float contactW = clamp(thick * " + m.contact.scale.toFixed(2) + ", " + m.contact.min.toFixed(1) + ", " + m.contact.max.toFixed(1) + ");"), "接触带参数＝46");
  const vert = load(CORE, ["RAX_SNOW_MESH_VERT_BODY"]).RAX_SNOW_MESH_VERT_BODY;
  assert.ok(vert.includes("vDensity = aSnowExtra.y;"), "密度仍在 aSnowExtra.y（既有顶点契约不破）");
});

test("41 内建回退表：46 缺席（旧夹具只装 39＋41）时 RAX_SNOW_MAT_FALLBACK 与 46 的同名键逐键相同", () => {
  const fallbackApi = load(CORE, ["RAX_SNOW_MAT_FALLBACK"]);
  const matApi = load([...CORE, "46-snow-material"], ["RAX_SNOW_MAT"]);
  const fb = fallbackApi.RAX_SNOW_MAT_FALLBACK, m = matApi.RAX_SNOW_MAT;
  assert.ok(fb && typeof fb === "object", "回退表存在（41 独装可跑）");
  const flat = (o, pfx) => { const out = {}; for (const [k, v] of Object.entries(o || {})) {
    if (v && typeof v === "object" && !Array.isArray(v)) Object.assign(out, flat(v, pfx + k + "."));
    else out[pfx + k] = Array.isArray(v) ? v.slice() : v; } return out; };
  const f = flat(fb, ""), g = flat({ depthTop: m.depthTop, depthMid: m.depthMid, depthPack: m.depthPack, depthPackFar: m.depthPackFar,
    lightDir: m.lightDir, lightAmbient: m.lightAmbient, lightDiffuse: m.lightDiffuse, thin: m.thin, contact: m.contact, slopeShade: m.slopeShade,
    curvatureAo: m.curvatureAo, curvatureLight: m.curvatureLight, cut: m.cut, sastrugi: m.sastrugi, layer: m.layer, dune: m.dune, frontCap: m.frontCap,
    form: m.form, packDesat: m.packDesat, glint: m.glint, strata: m.strata }, "");
  for (const [k, v] of Object.entries(f)) assert.deepEqual(g[k], v, "回退表键 " + k + " 与 46 相同");
  /* 反向也钉：46 的每个键（含 GLSL 不直接消费、由 27／47 读的 dune/frontCap/thin/contact 等）
   * 都必须在回退表里——「两表键集相同」是单源契约的完整口径，只对账回退表已有的键会让
   * 46 新增键时回退表静默落后（RV-VIS 视觉轮补齐 41 的 19 个缺失键后这条才成立）。 */
  for (const [k] of Object.entries(g)) assert.ok(k in f, "46 的键 " + k + " 在回退表里也存在（两表键集必须相同）");
});

test("41 占位符的内联兜底值与 46 逐项相同：raxSnowGlslVariant 里每个 mv(\"键\", 值) 的兜底字面量＝46 的同名键（兜底只在两张表都缺键时才生效，字面量落后会误导调参）", () => {
  const m = load([...CORE, "46-snow-material"], ["RAX_SNOW_MAT"]).RAX_SNOW_MAT;
  const src = pack.fragmentSource("41-scene-pile-mesh");
  /* 键名里有数字（form.fade0／glint.r0）：字符类必须含 0-9，否则这几处静默漏掉。 */
  const re = /mv\("([a-zA-Z0-9.]+)",\s*(-?[0-9.]+)\)/g, seen = [];
  for (let mm; (mm = re.exec(src));) {
    const v = mm[1].split(".").reduce((o, k) => (o ? o[k] : undefined), m);
    assert.notEqual(v, undefined, "46 有键 " + mm[1]);
    assert.equal(Number(mm[2]), v, "mv(\"" + mm[1] + "\", " + mm[2] + ") 的兜底值＝46 的 " + v + "（谁改一边这条就红）");
    seen.push(mm[1]);
  }
  assert.equal(new Set(seen).size, seen.length, "每个键只解析到一次");
  for (const must of ["form.fade0", "form.fade1", "glint.r0", "glint.r1", "curvatureAo", "sastrugi.freqX"]) assert.ok(seen.includes(must), "键名带数字或曾被漏掉的 " + must + " 确实进了对账");
  assert.ok(seen.length >= 23, "解析到了全部占位符替换：" + seen.length + " 处（新增 mv 调用自动进对账）");
});

test("GLSL 文本：新增 uniforms（uWind/uLightDir/uLayer）与曲率／断面／风纹项在两套版本成文，且既有判据不破（唯一 sin、几何噪声不含 uTime）", () => {
  const api = load([...CORE, "46-snow-material"], ["raxSnowGlslVariant", "RAX_SNOW_MESH_VERT_BODY"]);
  const vert = api.RAX_SNOW_MESH_VERT_BODY;
  assert.ok(vert.includes("vCurv = matQ / 64.0 - 1.5;") && vert.includes("aSnowData.w"), "顶点从打包值解出曲率与断面（aSnowData.w，不新增属性）");
  assert.ok(!vert.includes("aSnowMat"), "没有第 4 个顶点属性（真 Pixi 共用／新增属性都会破坏绘制契约）");
  for (const es300 of [true, false]) {
    const v = api.raxSnowGlslVariant(es300, true);
    assert.ok(!v.vertex.includes("aSnowMat"), (es300 ? "ES300" : "ES100") + " 顶点无 aSnowMat");
    assert.ok(v.fragment.includes("uniform float uWind;"), "带 uWind uniform");
    assert.ok(v.fragment.includes("uniform vec3 uLightDir;"), "带 uLightDir uniform");
    assert.ok(v.fragment.includes("uniform vec4 uLayer;"), "带 uLayer uniform");
    assert.doesNotMatch(v.fragment, /macroRaw/, "不再使用低频随机斑块遮蔽整片雪面");
    assert.match(v.fragment, /float ao = [^;]*vCurv[^;]*formW/, "遮蔽来自几何凹陷并沿深度衰减");
    assert.match(v.fragment, /light = mix\(1\.0,[^;]*formW\)/, "深层雪体不继承坡向明暗柱");
    assert.ok(v.fragment.includes("vCurv") && v.fragment.includes("vCut"), "片元消费曲率与断面");
    assert.ok(v.fragment.includes("sasDrift"), "风纹漂移项在");
    const code = v.fragment.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(code.split("\n").filter((l) => /sin\(/.test(l)).length, 1, "唯一 sin 仍是微晶闪烁");
  }
  const resolved = api.raxSnowGlslVariant(true, true).fragment;
  assert.ok(!/@[A-Z_]+@/.test(resolved), "占位符全部被解析（不留 @MAT@ 残渣）");
});

/* ---- 记录型 Pixi（attrs 含 format/stride/offset） ---- */
function recordingPixi() {
  class Node { constructor() { this.children = []; this.parent = null; this.visible = true; this.destroyed = false;
    this.position = { x: 0, y: 0, set() { } }; this.scale = { x: 1, y: 1, set() { } }; }
    addChild(c) { c.parent = this; this.children.push(c); return c; }
    destroy() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; this.destroyed = true; } }
  class Buffer { constructor(data) { this.data = data; this.calls = []; } update() { this.calls.push(1); } }
  class Geometry { constructor(opts) { this.buffers = {}; this.attrs = opts.attributes;
    for (const [k, v] of Object.entries(opts.attributes)) this.buffers[k] = new Buffer(v.buffer);
    this.index = new Buffer(opts.indexBuffer); this.indexCount = 0; }
    getBuffer(name) { return this.buffers[name]; } getIndex() { return this.index; } }
  class Shader { constructor(opts) { const groups = {};
    for (const [gk, gv] of Object.entries(opts.resources || {})) { const u = {}; for (const [uk, uv] of Object.entries(gv)) u[uk] = uv.value; groups[gk] = { uniforms: u }; }
    this.resources = groups; }
    static from(opts) { return new Shader(opts); } destroy() { } }
  class Mesh extends Node { constructor(opts) { super(); this.geometry = opts.geometry; this.shader = opts.shader; } }
  class Graphics extends Node { clear() { return this; } moveTo() { return this; } lineTo() { return this; } closePath() { return this; }
    fill() { return this; } stroke() { return this; } circle() { return this; } ellipse() { return this; } rect() { return this; } roundRect() { return this; } }
  return { Pixi: { Container: Node, Graphics, Geometry, Shader, Mesh } };
}

test("主体网格 uniforms：uLightDir 来自 46（applyPalette 写入）、uWind 由 setTime 第二参写入；uTime 契约不变", () => {
  const api = load([...CORE, "46-snow-material"], ["raxCreateSnowPileMesh", "RAX_SNOW_MAT"]);
  const { Pixi } = recordingPixi();
  const parent = new Pixi.Container();
  const mesh = api.raxCreateSnowPileMesh(Pixi, parent, "dark", null);
  const n = 40, heights = new Float64Array(n).fill(8);
  mesh.update([{ x0: 0, x1: 120, top: 0, baseY: 100, binWidth: 3, binEdges: Array.from({ length: n }, (_, i) => [i * 3, (i + 1) * 3]),
    heights, raised: null, maxDepth: 24 }], "dark", 2, 24, null);   /* 建节点＋首次 applyPalette */
  const u = meshShaderUniforms(parent);
  assert.ok(u, "着色器 uniform 组在");
  const ld = [...u.uLightDir];
  assert.ok(ld.every((v, i) => Math.abs(v - api.RAX_SNOW_MAT.lightDir[i]) < 1e-6), "方向光来自 46 的单一来源（float32 精度内）");
  assert.equal(u.uWind, 0, "uWind 初始为 0（无风）");
  mesh.setTime(3.5, -120);
  const u2 = meshShaderUniforms(parent);
  assert.equal(u2.uTime, 3.5, "uTime 照常推进");
  assert.equal(u2.uWind, -120, "uWind 取共享风场的横向风（可为负）");
  mesh.destroy();
  function meshShaderUniforms(parentNode) {
    const m = parentNode.children.find((c) => c.shader);
    return m && m.shader.resources.snowUniforms.uniforms;
  }
});
