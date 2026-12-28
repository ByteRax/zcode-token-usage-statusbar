"use strict";
/* SnowFX v2 · CP2 固定种子夹具（工作包 R01–R05 / DESIGN「布局和画面」雪形与「PixiJS v8 / WebGL2」）。
 * 先于实现写就：修复前必红、修复后转绿并留作回归。
 *   S1 雪形：雪丘是坡度受限的宽顶穹顶（低频起伏），不是带垂直侧壁的台地／尖峰。
 *   S2 粒子层次：远雪为主、近雪稀疏且有旋转；输入区／阅读区上方生成密度下降。
 *   S3 网格：静态雪面零上传；只改高度时索引缓冲不上传；分段增减时索引重写一次且无尾部残影。
 *   S4 材质：两套 GLSL（ES 300 / ES 100）各自带版本头可独立预编译；薄雪半透明、厚雪冷底、窄亮边限在雪内。
 *   S5 接触阴影：脚／轮／树根按同一条顶线落点画局部软影，共用一张小纹理。
 *   S6 自适应质量：连续 3 秒超预算按「飞屑→近雪→材质」降级，连续 15 秒低于预算 75% 逐档恢复，切换重置。
 *   S7 输入守卫：宿主控件（select／role=button／role=tab／tabindex…）上的按下不被吞掉。
 * 主 realm 装载（同包工厂作用域）：vm 上下文里跨 realm TypedArray 慢两个数量级。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const fs = require("node:fs");
const path = require("node:path");

/* 按包名序把分片装进同一个函数作用域，导出 `exported` 列出的顶层名。 */
function load(names, exported, globals) {
  const source = names.map((name) => pack.fragmentSource(name)).join("\n");
  const keys = Object.keys(globals || {});
  return new Function(...keys, source + "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];

/* ---- S1 雪形 ---- */
/* role 缺省＝檐面（输入卡顶，带圆角与支撑跨度）；"ground"＝同一几何当作地面（真机左右雪丘的抬顶锥走的就是这条路径）。 */
function moundProfile(api, feedWidth, deposits, role) {
  const ledge = role !== "ground";
  const pile = api.zuSnowCreatePile(Object.assign({ id: "c", epoch: 1, kind: ledge ? "ledge" : "floor", role: ledge ? "composer" : "ground", x0: 0, x1: 400, top: 300, baseY: 400, legal: true },
    ledge ? { radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: 9, right: 391 } } : {}), 24, 134);
  const rng = lcg(963);
  for (let i = 0; i < deposits; i++) { pile.deposit(200 + (rng() - 0.5) * feedWidth, 30); pile.relax(); }
  const snap = pile.snapshot(), h = snap.heights, edges = snap.binEdges;
  const peak = Math.max(...h), pi = h.indexOf(peak), half = peak / 2;
  let l = pi, r = pi;
  while (l > 0 && h[l] > half) l--;
  while (r < h.length - 1 && h[r] > half) r++;
  /* 台阶只量内部：两端一个圆角半径内是主线的 cosine 容量收束（雪面跟着卡片圆角走到零高度起脚，PR 988），
   * 那里的相邻落差按公式另钉（最陡处 (π/2)×厚度/半径×列宽），不混进「雪丘无台阶」的判据。 */
  const R = 16, endBound = [];
  let maxJump = 0, endJump = 0;
  for (let i = 1; i < h.length; i++) {
    const jump = Math.abs(h[i] - h[i - 1]), bw = edges[i][1] - edges[i][0];
    if (edges[i][0] > R && edges[i - 1][1] < 400 - R) maxJump = Math.max(maxJump, jump);
    else { endJump = Math.max(endJump, jump); endBound.push(Math.PI / 2 * (24 / R) * bw); }
  }
  return { peak, halfWidth: edges[r][0] - edges[l][1], maxJump, endJump, endBound: Math.max(...endBound), snap, ledger: pile.ledger() };
}

test("S1/R01 雪形：雪丘是坡度受限的宽顶穹顶——相邻列无台阶（≤1.5px），半高宽 ≥40px；地面丘顶仍能长到 1.6×厚度，檐面（SnowFX 5.2 R3 起不长雪丘）峰顶停在厚度且同样无台阶", () => {
  const api = load(PHYS, ["zuSnowCreatePile", "zuSnowLedgeAmp"]);
  for (const [feedWidth, deposits] of [[60, 1500], [400, 6000]]) {
    const detail = (m) => JSON.stringify({ feedWidth, peak: +m.peak.toFixed(2), halfWidth: +m.halfWidth.toFixed(1), maxJump: +m.maxJump.toFixed(2), endJump: +m.endJump.toFixed(2), endBound: +m.endBound.toFixed(2) });
    const g = moundProfile(api, feedWidth, deposits, "ground");
    assert.ok(g.peak >= 24 * 1.5, "地面丘顶长到约 1.6×积雪厚度：" + detail(g));
    assert.ok(g.maxJump <= 1.5, "地面相邻列没有垂直侧壁／尖峰（台阶 ≤1.5px）：" + detail(g));
    assert.ok(g.halfWidth >= 40, "地面雪丘是宽顶（半高宽 ≥40px），不是窄刺：" + detail(g));
    assert.ok(Math.abs(g.ledger.error) < 1e-6, "地面质量账本守恒：" + JSON.stringify(g.ledger));
    /* 檐面：2026-12-27 用户拍板「76.8 这个上限可以改」——卡片顶落满后停在积雪厚度，不再沿抬顶锥长到 1.6×；
     * 落满的形状仍是宽顶、无台阶，端部照旧只按卡片圆角的 cosine 收束。 */
    const m = moundProfile(api, feedWidth, deposits);
    /* SnowFX 5.2 R4.1：檐面自由列容量＝厚度−起伏（只往下走，幅度 zuSnowLedgeAmp）——峰顶落在 [厚度−幅度, 厚度]，不超过厚度。 */
    const ledgeAmp = api.zuSnowLedgeAmp(24);
    assert.ok(m.peak >= 24 - ledgeAmp - 1e-6 && m.peak <= 24 + 1e-6, "檐面峰顶落在厚度以下一个起伏幅度之内（不再长雪丘、也不再是整条平台）：" + detail(m) + " 幅度 " + ledgeAmp.toFixed(2));
    assert.ok(m.maxJump <= 1.5, "檐面相邻列没有垂直侧壁／尖峰（台阶 ≤1.5px）：" + detail(m));
    assert.ok(m.halfWidth >= 40, "檐面积雪是宽顶（半高宽 ≥40px），不是窄刺：" + detail(m));
    assert.ok(m.endJump <= m.endBound * 1.15 + 0.05, "檐面端部只按卡片圆角的 cosine 收束（最陡处 ≤ (π/2)×厚度/半径×列宽），不长出新的侧壁：" + detail(m));
    assert.ok(Math.abs(m.ledger.error) < 1e-6, "檐面质量账本守恒：" + JSON.stringify(m.ledger));
  }
});

/* ---- S2 粒子层次与密度 ---- */
function seededScene(api, extra) {
  const sim = api.zuSnowCreateSimulation(Object.assign({ width: 1600, height: 900, maxDepth: 24, rng: lcg(963), buddies: true,
    ledgeSnow: true, dockSnow: true, cornerSnow: true, snowViewport: { x: 0, y: 0, width: 1600, height: 900 },
    surfaces: [{ id: "g", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 1600, top: 0, baseY: 900, legal: true }] }, extra || {}));
  assert.equal(sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }), true);
  return sim;
}

test("S2/R01 粒子层次：远雪为主（≥50%）、近雪稀疏（≤15%）且近雪都带旋转；晶体占比仍在 12–35%", () => {
  const sim = seededScene(load(PHYS, ["zuSnowCreateSimulation"]));
  sim.seedStatic();
  const flakes = sim.snapshot().flakes;
  const n = flakes.length;
  assert.ok(n > 200, "场景已铺满：" + n);
  const near = flakes.filter((f) => f.layer === 2), far = flakes.filter((f) => f.layer === 0), crystal = flakes.filter((f) => f.sparkle);
  const detail = JSON.stringify({ n, far: far.length / n, near: near.length / n, crystal: crystal.length / n });
  assert.ok(far.length / n >= 0.5, "远雪为主：" + detail);
  assert.ok(near.length / n <= 0.15, "近雪稀疏：" + detail);
  assert.ok(near.every((f) => (f.rotSpeed || 0) !== 0 || (f.tumbleSpeed || 0) !== 0), "近雪都有旋转／翻滚");
  assert.ok(crystal.length / n >= 0.12 && crystal.length / n <= 0.35, "晶体占比 12–35%：" + detail);
});

test("S2b/R01 输入区与阅读区降密度：静区上方的出生密度降到约一半以下，区外密度不变", () => {
  const api = load(PHYS, ["zuSnowCreateSimulation"]);
  const baseline = seededScene(api);
  baseline.seedStatic();
  const inZone = (list) => list.filter((f) => f.x >= 400 && f.x < 600).length / list.length;
  const base = inZone(baseline.snapshot().flakes);
  const quiet = seededScene(api);
  assert.equal(typeof quiet.setQuietZones, "function", "模拟暴露 setQuietZones");
  assert.equal(quiet.setQuietZones([{ x: 400, y: 0, width: 200, height: 900, kind: "reading" }]), true);
  quiet.seedStatic();
  const reading = inZone(quiet.snapshot().flakes);
  const hard = seededScene(api);
  hard.setQuietZones([{ x: 400, y: 0, width: 200, height: 900, kind: "hard" }]);
  hard.seedStatic();
  const input = inZone(hard.snapshot().flakes);
  const detail = JSON.stringify({ base: +base.toFixed(4), reading: +reading.toFixed(4), input: +input.toFixed(4) });
  assert.ok(Math.abs(base - 0.125) < 0.03, "无静区时约均匀（区宽占 12.5%）：" + detail);
  assert.ok(reading <= base * 0.6 && reading > 0, "阅读区上方密度降到约一半以下（不为零）：" + detail);
  assert.ok(input <= reading * 0.9 && input > 0, "输入区上方更疏：" + detail);
  assert.ok(quiet.snapshot().flakes.length >= 300, "总量不变（只是重新分布）：" + detail);
});

/* ---- S3/S4 网格与材质 ---- */
/* 记录型 Pixi 桩：Buffer 记下每次 update(字节数, 偏移)，Mesh/Geometry/Shader 足以跑真实的建网格路径。 */
function recordingPixi() {
  class Node { constructor() { this.children = []; this.parent = null; this.visible = true; this.destroyed = false; this.position = { x: 0, y: 0, set() { } }; this.scale = { x: 1, y: 1, set() { } }; }
    addChild(c) { c.parent = this; this.children.push(c); return c; }
    /* 与真 Pixi 同义：destroy 先把自己从父节点摘掉 */
    destroy() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; this.destroyed = true; } }
  class Buffer {
    constructor(data) { this.data = data; this.calls = []; }
    update(size, offset) { this.calls.push([size, offset]); }
  }
  class Geometry {
    constructor(opts) { this.buffers = {}; this.attrs = opts.attributes; for (const [k, v] of Object.entries(opts.attributes)) this.buffers[k] = new Buffer(v.buffer); this.index = new Buffer(opts.indexBuffer); this.indexCount = 0; }
    /* 与真 Pixi 同义：buffer 给的是 Buffer 实例时原样复用（多个属性共享一个 GL 缓冲） */
    addAttribute(name, attr) { this.buffers[name] = attr.buffer instanceof Buffer ? attr.buffer : new Buffer(attr.buffer); this.attrs[name] = attr; }
    getBuffer(name) { return this.buffers[name]; }
    getIndex() { return this.index; }
  }
  class Shader {
    constructor(opts) { this.destroyed = false; }
    static from(opts) {
      const sh = new Shader(opts);
      /* 与真 Pixi 同义：值是 { value, type } 的均匀组 → resources.<组>.uniforms 是 uniform 数据本体；
       * 其余（图集 TextureSource 等）原样挂在 resources 上（按名绑定采样器）。 */
      const groups = {};
      for (const [gk, gv] of Object.entries(opts.resources || {})) {
        const isGroup = gv && typeof gv === "object" && Object.values(gv).every((x) => x && typeof x === "object" && "value" in x);
        if (!isGroup) { groups[gk] = gv; continue; }
        const uniforms = {}; for (const [uk, uv] of Object.entries(gv)) uniforms[uk] = uv.value;
        groups[gk] = { uniforms };
      }
      sh.resources = groups; return sh;
    }
    destroy() { this.destroyed = true; }
  }
  class Mesh extends Node { constructor(opts) { super(); this.geometry = opts.geometry; this.shader = opts.shader; } }
  const log = { shaderSources: [], destroyed: 0 };
  const origFrom = Shader.from;
  Shader.from = (opts) => { log.shaderSources.push(opts.gl); const sh = origFrom(opts); const d = sh.destroy.bind(sh); sh.destroy = () => { log.destroyed++; d(); }; return sh; };
  const origDestroy = Mesh.prototype.destroy;
  Mesh.prototype.destroy = function (o) { log.destroyed++; return origDestroy.call(this, o); };
  return { Pixi: { Container: Node, Graphics: class extends Node { clear() { return this; } moveTo() { return this; } lineTo() { return this; } closePath() { return this; } fill() { return this; } stroke() { return this; } }, Geometry, Shader, Mesh }, log };
}
function pileWith(width, fn) {
  const n = Math.ceil(width / 3), heights = new Float64Array(n), binEdges = [];
  for (let i = 0; i < n; i++) { binEdges.push([i * (width / n), (i + 1) * (width / n)]); heights[i] = fn(i, n); }
  return { x0: 0, x1: width, top: 0, baseY: 100, binWidth: width / n, binEdges, heights, raised: null, maxDepth: 24 };
}
const even = () => 8, valley = (i, n) => (i > n * 0.4 && i < n * 0.6 ? 0 : 8), thick = () => 20;

test("S3/R02 网格：静态雪面零上传；只改高度不重传索引；分段增减时索引只重写一次且无尾部残影；Buffer.update 走前缀上传", () => {
  const api = load(["39-snow-display", "41-scene-pile-mesh"], ["raxCreateSnowPileMesh", "raxSnowBuildPileSegments"]);
  const { Pixi, log } = recordingPixi();
  const parent = new Pixi.Container();
  const mesh = api.raxCreateSnowPileMesh(Pixi, parent, "dark", null);
  assert.equal(mesh.stats().mode, "mesh-glsl");
  const A = pileWith(300, even), B = pileWith(300, even);
  mesh.update([A, B], "dark", 2, 24, null);
  let st = mesh.stats();
  assert.deepEqual([st.uploads, st.indexUploads, st.vertexUploads, st.nodes], [1, 2, 6, 2], "首帧：两个面各 3 个顶点缓冲＋1 个索引缓冲");
  /* 只改 A 的高度：A 的顶点重传，B 不动，索引（拓扑未变）不重传 */
  const A2 = pileWith(300, thick);
  mesh.update([A2, B], "dark", 2, 24, [true, false]);
  st = mesh.stats();
  assert.deepEqual([st.uploads, st.indexUploads, st.vertexUploads], [2, 2, 9], "脏面只重传自己的 3 个顶点缓冲，索引按拓扑版本复用");
  const nodeB = parent.children[1].geometry;
  const bCalls = nodeB.buffers.aPosition.calls.length;
  assert.equal(bCalls, 1, "静态面 B 的顶点缓冲没有被重传");
  mesh.update([A2, B], "dark", 2, 24, [false, false]);
  assert.equal(mesh.stats().uploads, 2, "全静态的一帧零上传");
  /* A 中间清出一条沟（一段变两段）：拓扑版本变了 → 索引重写一次 */
  const A3 = pileWith(300, valley);
  mesh.update([A3, B], "dark", 2, 24, [true, false]);
  st = mesh.stats();
  assert.equal(st.indexUploads, 3, "分段数变化时索引只重写一次");
  const gA = parent.children[0].geometry, idx = gA.index.data, live = gA.indexCount;
  assert.ok(live > 0 && live % 6 === 0, "indexCount 是 6 的倍数：" + live);
  const quadsA3 = api.raxSnowBuildPileSegments(A3, 24, 2, 1200).filter((s) => s.points.length >= 2).reduce((a, s) => a + s.points.length - 1, 0);
  assert.equal(quadsA3, 83, "沟槽把 A 分成两段（43＋42 个节点 → 83 个四边形）");
  assert.equal(live, quadsA3 * 6, "indexCount 恰等于实际索引数（尾部旧三角不可能被画到）");
  assert.equal(nodeB.indexCount, 606, "未变的 B 的索引缓冲保持原样（101 个四边形）");
  let maxIndex = 0; for (let i = 0; i < live; i++) maxIndex = Math.max(maxIndex, idx[i]);
  assert.ok(maxIndex < st.vertices, "活动索引只引用本帧顶点");
  /* Buffer.update(字节数, 0)：前缀上传，4 字节对齐，不超过容量 */
  for (const node of parent.children) {
    for (const buf of [...Object.values(node.geometry.buffers), node.geometry.index]) {
      for (const [size, offset] of buf.calls) assert.ok(size > 0 && size % 4 === 0 && offset === 0 && size <= buf.data.byteLength, "update(" + size + ", " + offset + ") 是合法的前缀上传");
    }
  }
  assert.ok(st.uploadBytes > 0, "记录了上传字节");
  /* 上下文恢复后：GL 缓冲已不存在，缓冲数据重新登记 → 下一次 update 全量重传一次（含索引），随后回到增量 */
  const glslBefore = parent.children.map((c) => c.geometry);
  mesh.invalidate();
  mesh.update([A3, B], "dark", 2, 24, [false, false]);
  st = mesh.stats();
  assert.deepEqual([st.uploads, st.indexUploads, st.vertexUploads], [4, 5, 18], "失效后首帧：两个面各重传 3 个顶点缓冲＋索引");
  assert.deepEqual(parent.children.map((c) => c.geometry), glslBefore, "失效不重建节点（同一批 Geometry/Mesh 复用）");
  mesh.update([A3, B], "dark", 2, 24, [false, false]);
  assert.equal(mesh.stats().uploads, 4, "失效后第二帧起恢复零上传");
  /* 雪面数量减少：多余的节点被销毁 */
  const destroyedBefore = log.destroyed;
  mesh.update([A3], "dark", 2, 24, null);
  assert.ok(log.destroyed > destroyedBefore && mesh.stats().nodes === 1, "消失的雪面释放自己的 Geometry＋Mesh");
  mesh.destroy();
  assert.equal(parent.children.length, 0, "destroy 后不残留节点");
});

test("S4b 材质档在着色器可用时也画得出雪堆：降档后网格藏起、同一层的 Graphics 接着画，回到 GLSL 网格时清空藏起（回归：以前 Graphics 只在着色器缺失时才建，降到材质档雪堆整片消失）", () => {
  const api = load(["39-snow-display", "41-scene-pile-mesh"], ["raxCreateSnowPileMesh"]);
  const { Pixi } = recordingPixi();
  const counted = { fill: 0, clear: 0 };
  const Base = Pixi.Graphics;
  Pixi.Graphics = class extends Base { clear() { counted.clear++; return super.clear(); } fill() { counted.fill++; return super.fill(); } };
  const parent = new Pixi.Container();
  const mesh = api.raxCreateSnowPileMesh(Pixi, parent, "dark", null);
  assert.equal(mesh.stats().mode, "mesh-glsl");
  assert.equal(parent.children.length, 0, "着色器可用：平时不建 Graphics");
  const A = pileWith(300, even), B = pileWith(300, even);
  mesh.update([A, B], "dark", 2, 24, null);
  assert.deepEqual(parent.children.map((c) => c.visible), [true, true], "GLSL 网格在画");
  assert.equal(mesh.setSimple(true), true, "降到材质档");
  assert.equal(mesh.stats().mode, "graphics-simple");
  assert.equal(parent.children.length, 3, "进材质档才建 Graphics");
  assert.deepEqual(parent.children.map((c) => c.visible), [false, false, true], "网格藏起，Graphics 接着画");
  assert.ok(parent.children[2] instanceof Pixi.Graphics, "Graphics 挂在雪堆这一层");
  mesh.update([A, B], "dark", 2, 24, null);
  assert.deepEqual([counted.fill, mesh.stats().vertices > 0, mesh.stats().triangles > 0], [6, true, true], "两个面的雪堆都画进了 Graphics（每段三层），统计跟着记");
  assert.equal(mesh.setSimple(false), true, "离开材质档");
  assert.equal(mesh.stats().mode, "mesh-glsl");
  assert.deepEqual([parent.children.map((c) => c.visible).join(), counted.clear], ["true,true,false", 2], "网格重新可见，Graphics 清空藏起");
  assert.deepEqual([mesh.stats().vertices, mesh.stats().triangles], [0, 0], "Graphics 那份统计清零");
  mesh.update([pileWith(300, thick), B], "dark", 2, 24, [true, false]);
  assert.equal(counted.fill, 6, "GLSL 网格路径不再往 Graphics 里画");
  mesh.setSimple(true); mesh.update([pileWith(300, thick), B], "dark", 2, 24, null);
  assert.deepEqual([parent.children[2].visible, counted.fill], [true, 12], "再次进材质档：复用同一个 Graphics");
  mesh.destroy();
  assert.equal(parent.children.length, 0, "destroy 后不残留节点（含 Graphics）");
  /* 没有着色器（预编译失败）：Graphics 是唯一的画法，档位怎么切都不藏 */
  const NoMeshPixi = { Container: Pixi.Container, Graphics: Pixi.Graphics };
  const parent2 = new NoMeshPixi.Container();
  const fallback = api.raxCreateSnowPileMesh(NoMeshPixi, parent2, "dark", null);
  assert.equal(fallback.stats().mode, "graphics-fallback");
  fallback.setSimple(true); fallback.update([A], "dark", 2, 24, null);
  assert.deepEqual([parent2.children.length, parent2.children[0].visible, counted.fill], [1, true, 15], "材质档的开关不影响回退路径");
  fallback.setSimple(false); fallback.update([A], "dark", 2, 24, null);
  assert.deepEqual([parent2.children[0].visible, counted.fill], [true, 18], "离开材质档也照画");
  fallback.destroy();
  assert.equal(parent2.children.length, 0);
});

test("S4c 材质档／回退路径的堤体填充：Graphics 三层带下缘落到 fb＝平地面——降档期间靠墙雪堤不透成悬空飘带（2026-12-21 用户第二例竖向镂空）", () => {
  const api = load(["39-snow-display", "41-scene-pile-mesh"], ["raxCreateSnowPileMesh"]);
  const base = recordingPixi();
  const ys = [];
  const Pixi = { Container: base.Pixi.Container, Graphics: class extends base.Pixi.Graphics { lineTo(_x, y) { ys.push(y); return this; } } };
  const parent = new Pixi.Container();
  const fallback = api.raxCreateSnowPileMesh(Pixi, parent, "dark", null);
  assert.equal(fallback.stats().mode, "graphics-fallback");
  /* 堤夹具：基线整条抬到 60（屏 y，越往下越大），bankFill＝平地面 100；中部十列雪高清零（滚雪球窄道）。 */
  const n = 100, w = 300;
  const heights = new Float64Array(n).fill(8);
  for (let i = 45; i < 55; i++) heights[i] = 0;
  const pile = { x0: 0, x1: w, top: 0, baseY: 100, binWidth: w / n, maxDepth: 24, raised: null, role: "ground",
    binEdges: Array.from({ length: n }, (_, i) => [i * 3, (i + 1) * 3]),
    baseProfile: new Float64Array(n).fill(60), bankFill: new Float64Array(n).fill(100), heights };
  fallback.update([pile], "dark", 2, 24, null);
  assert.ok(ys.length > 100, "回退路径画出了多边形顶点：" + ys.length);
  assert.equal(Math.max(...ys), 100, "三层带下缘落到 fb＝平地面 100（未修时停在抬升基线 60）");
  assert.equal(Math.min(...ys), 52, "雪面上缘照旧＝基线−高度（60−8）");
  fallback.destroy();
  assert.equal(parent.children.length, 0);
});

test("S4d 网格堤体坡脚淡出：堤线落到地面的列，填充体厚度随 lift 收窄到 0（thick→0 被着色器丢弃）；坡身仍按 /0.65 放大名义基线（2026-12-22 真机：右端坡脚在 pile 边界留方角）", () => {
  const api = load(["39-snow-display", "41-scene-pile-mesh"], ["raxCreateSnowPileMesh"]);
  const { Pixi } = recordingPixi();
  const parent = new Pixi.Container();
  const mesh = api.raxCreateSnowPileMesh(Pixi, parent, "dark", null);
  /* 右端 40px 的落地坡：lift 从 20 线性降到 0；bankFill＝地面 100；无积雪（h=0，纯堤体）。 */
  const n = 80, w = 240;
  const baseProfile = new Float64Array(n), bankFill = new Float64Array(n).fill(100);
  for (let i = 0; i < n; i++) { const lift = i < 66 ? 20 : Math.max(0, 20 * (1 - (i - 66) / 12)); baseProfile[i] = 100 - lift; }   // i=78 起落地为 0
  const pile = { x0: 0, x1: w, top: 0, baseY: 100, binWidth: w / n, maxDepth: 24, raised: null, role: "ground", occluders: [],
    binEdges: Array.from({ length: n }, (_, i) => [i * 3, (i + 1) * 3]), baseProfile, bankFill, heights: new Float64Array(n) };
  mesh.update([pile], "dark", 1, 24, null);
  const geo = parent.children[0].geometry, data = geo.getBuffer("aSnowData").data, pos = geo.getBuffer("aPosition").data;
  const verts = geo.indexCount / 3;   // 三角数 → 近似顶点对数×2/3，改用 pos 长度推
  const pairs = pos.length / 4;       // 每点 2 顶点×2 分量；容量是 2 的幂，按 live 顶点取：用 indexCount 对应的 quad 数
  const quads = geo.indexCount / 6, ptsN = quads + 1;
  const thickAt = (k) => { const d = (2 * k + 1) * 4; return data[d + 1] - data[d]; };   // 底顶点 vBaseY − 顶顶点 vTopY
  const fillBotY = (k) => pos[(2 * k + 1) * 2 + 1];
  assert.ok(thickAt(0) > 20, "坡身（lift=20）填充体厚度 >20：" + thickAt(0).toFixed(2));
  assert.ok(Math.abs(thickAt(0) - (100 + 0.8 - 80) / 0.65 + (100 + 0.8 - 80) * 0 / 1) < 60 && thickAt(0) > 30, "坡身名义基线按 /0.65 放大（v 钳 0.65）：" + thickAt(0).toFixed(2));
  assert.ok(thickAt(ptsN - 1) < 0.6, "末点（lift=0）填充体厚度趋 0（着色器丢弃）：" + thickAt(ptsN - 1).toFixed(3));
  assert.ok(fillBotY(ptsN - 1) < 100.2, "末点底顶点不再外扩 padBot：" + fillBotY(ptsN - 1).toFixed(2));
  let mono = true; for (let k = 66; k < ptsN - 1; k++) if (thickAt(k + 1) > thickAt(k) + 1e-6) mono = false;
  assert.ok(mono, "坡脚带内厚度单调收窄到 0");
  mesh.destroy();
});

/* 假 GL：可编程的编译结果，记录一切调用（验证预编译不碰管线状态）。 */
function fakeGl(opts) {
  const calls = [];
  const gl = {
    VERTEX_SHADER: 35633, FRAGMENT_SHADER: 35635, COMPILE_STATUS: 35713, LINK_STATUS: 35714, VERSION: 7938,
    createShader(t) { calls.push(["createShader", t]); return { type: t }; },
    shaderSource(sh, src) { sh.src = src; },
    compileShader(sh) { calls.push(["compileShader", sh.type]); sh.ok = !(opts.failFragment && sh.type === gl.FRAGMENT_SHADER); },
    getShaderParameter(sh) { return sh.ok; },
    getShaderInfoLog() { return "ERROR: 0:1: 'fwidth' : no matching overloaded function found"; },
    deleteShader(sh) { calls.push(["deleteShader"]); sh.deleted = true; },
    createProgram() { calls.push(["createProgram"]); return {}; },
    attachShader(p, sh) { calls.push(["attachShader"]); },
    linkProgram(p) { calls.push(["linkProgram"]); p.ok = !opts.failLink; },
    getProgramParameter(p) { return p.ok; },
    getProgramInfoLog() { return "ERROR: Link failed"; },
    deleteProgram() { calls.push(["deleteProgram"]); },
    getParameter() { return opts.version || "WebGL 2.0 (OpenGL ES 3.0 Chromium)"; },
    bindBuffer() { calls.push(["bindBuffer"]); }, useProgram() { calls.push(["useProgram"]); }
  };
  return { gl, calls };
}

test("S4/R01 材质：ES 300 与 ES 100 两套 GLSL 各自独立成文可预编译，失败回 Graphics，预编译不碰管线状态", () => {
  const api = load(["39-snow-display", "41-scene-pile-mesh"], ["raxCreateSnowPileMesh", "raxSnowGlslVariant", "raxSnowPixiProgramText", "raxSnowValidateSnowGlsl", "RAX_SNOW_MESH_FRAG_BODY"]);
  const es300 = api.raxSnowGlslVariant(true, true), es100 = api.raxSnowGlslVariant(false, true);
  for (const src of [es300.vertex, es300.fragment]) assert.ok(src.startsWith("#version 300 es\nprecision highp float;"), "ES 300：版本头在首行，其后才是精度声明");
  assert.ok(!es100.fragment.includes("#version") && !es100.vertex.includes("#version"), "ES 100：无版本头（默认 1.00）");
  assert.ok(/out vec4 finalColor;/.test(es300.fragment) && /fwidth\(vWorldY\)/.test(es300.fragment) && !/gl_FragColor|varying|attribute/.test(es300.fragment), "ES 300：in/out＋finalColor＋fwidth 抗锯齿");
  assert.ok(/gl_FragColor = /.test(es100.fragment) && /varying float vTopY;/.test(es100.fragment) && !/fwidth/.test(es100.fragment) && /attribute vec2 aPosition;/.test(es100.vertex), "ES 100：attribute/varying＋gl_FragColor，不用 fwidth（需在非预处理记号前声明扩展）");
  /* 交给 Pixi 的就是带版本头的 ES 300 文本：vendored 8.23.0 的 GlProgram 只在片元源码含 `#version 300 es` 时才按
   * ES 3.00 编译；否则套 GL_ES 宏按 1.00 编译，fwidth 报「no matching overloaded function」（真机实测：雪面整体消失）。 */
  const pixi300 = api.raxSnowPixiProgramText(es300, true), pixi100 = api.raxSnowPixiProgramText(es100, false);
  assert.ok(pixi300.fragment.startsWith("#version 300 es\n") && pixi300.vertex.startsWith("#version 300 es\n"), "ES 300：版本头在 Pixi 最终文本的第一行");
  assert.ok(!/defined?\s+in\s+varying|#ifdef GL_ES/.test(pixi300.fragment) && /out vec4 finalColor;/.test(pixi300.fragment) && /fwidth\(vWorldY\)/.test(pixi300.fragment), "ES 300：不套 GL_ES 宏，in/out 与 fwidth 原样交给驱动");
  assert.ok(pixi300.fragment.indexOf("#version 300 es") === pixi300.fragment.lastIndexOf("#version 300 es"), "ES 300：用户源码里的版本行被摘掉后只在首行出现一次");
  assert.ok(!pixi100.fragment.includes("#version") && /#ifdef GL_ES\n#define in varying\n#define finalColor gl_FragColor/.test(pixi100.fragment) && /#define in attribute\n#define out varying/.test(pixi100.vertex), "ES 100：无版本头，由 Pixi 加 GL_ES 宏");
  /* 摘掉版本行后正文以换行开头，Pixi 据此先补一行默认精度，随后源码自己的 highp 覆盖它（与 8.23.0 GlProgram 同口径） */
  assert.ok(/^precision mediump float;\n#define SHADER_NAME snow-pile-probe-fragment\n\nprecision highp float;/m.test(pixi300.fragment), "Pixi 等价文本：默认精度行＋程序名＋原源码");
  const body = api.RAX_SNOW_MESH_FRAG_BODY;
  assert.ok(/mix\(uLook\.z, 0\.985, smoothstep\(0\.0, 2\.5, thick\)\)/.test(body), "薄雪半透明：alpha 随厚度从下限升到不透明");
  /* SnowFX 5.2：厚处偏冷改为按绝对深度驱动（≥14px 起压实层、55px 饱和）＋压实度调制；光照另由近似法线给（不混进色带）。 */
  assert.ok(/snow = mix\(snow, uBotColor, smoothstep\(14\.0, 55\.0, distTop\) \* \(0\.75 \+ 0\.25 \* pack\)\);/.test(body), "厚雪深部偏冷：绝对深度驱动＋压实度调制（深蓝只留深部与背光，Living Snow World 6.1）");
  assert.ok(/float distTop = max\(0\.0, vWorldY - vTopY\);/.test(body) && /smoothstep\(0\.0, uLook\.x, distTop\)/.test(body), "亮边只在雪内（distTop≥0）且宽度受限");
  assert.ok(!/goldRim/.test(body), "去掉宽幅暖金描边");
  assert.ok(/uLook\.y \* uLook\.w/.test(body), "深色主题按 glow 降低发光");
  /* 预编译：成功路径删除 program/shader，且绝不 bind/useProgram */
  const ok = fakeGl({});
  assert.deepEqual(JSON.parse(JSON.stringify(api.raxSnowValidateSnowGlsl(ok.gl, true))), { ok: true });
  assert.ok(!ok.calls.some((c) => c[0] === "bindBuffer" || c[0] === "useProgram"), "预编译不改管线状态");
  assert.equal(ok.calls.filter((c) => c[0] === "deleteShader").length, 2); assert.equal(ok.calls.filter((c) => c[0] === "deleteProgram").length, 1);
  const bad = fakeGl({ failFragment: true });
  const res = api.raxSnowValidateSnowGlsl(bad.gl, true);
  assert.equal(res.ok, false); assert.ok(/compile:/.test(res.error), "编译失败如实带回日志");
  assert.equal(bad.calls.filter((c) => c[0] === "createShader").length, 2, "片元失败前顶点已单独编译（各自独立成文）");
  assert.equal(bad.calls.filter((c) => c[0] === "deleteShader").length, 2, "编译失败路径删掉两个 shader");
  assert.equal(bad.calls.filter((c) => c[0] === "createProgram").length, 0, "有一端编译失败就不建 program");
  const noLink = fakeGl({ failLink: true });
  const linkRes = api.raxSnowValidateSnowGlsl(noLink.gl, false);
  assert.equal(linkRes.ok, false); assert.ok(/^link:/.test(linkRes.error), "链接失败同样拒绝并带回日志");
  assert.equal(noLink.calls.filter((c) => c[0] === "deleteProgram").length, 1, "链接失败路径清理 program");
  assert.equal(noLink.calls.filter((c) => c[0] === "deleteShader").length, 2, "链接失败路径清理两个 shader");
  /* 建网格：WebGL2 → ES 300 源；WebGL1 → ES 100 源；编译失败 → Graphics 回退且不建 Mesh */
  const { Pixi, log } = recordingPixi();
  const parent = new Pixi.Container();
  const m300 = api.raxCreateSnowPileMesh(Pixi, parent, "dark", fakeGl({}).gl);
  assert.equal(m300.stats().glsl, "es300"); assert.ok(/fwidth/.test(log.shaderSources[0].fragment));
  assert.ok(log.shaderSources[0].fragment.startsWith("#version 300 es\n") && log.shaderSources[0].vertex.startsWith("#version 300 es\n"), "WebGL2：交给 Pixi 的 ES 300 文本带版本头");
  const m100 = api.raxCreateSnowPileMesh(Pixi, parent, "dark", fakeGl({ version: "WebGL 1.0 (OpenGL ES 2.0 Chromium)" }).gl);
  assert.equal(m100.stats().glsl, "es100"); assert.ok(/gl_FragColor/.test(log.shaderSources[1].fragment) && !/fwidth/.test(log.shaderSources[1].fragment));
  assert.ok(!log.shaderSources[1].fragment.includes("#version") && !log.shaderSources[1].vertex.includes("#version"), "WebGL1：ES 100 文本无版本头");
  const { Pixi: Pixi2 } = recordingPixi();
  const parent2 = new Pixi2.Container();
  const mFail = api.raxCreateSnowPileMesh(Pixi2, parent2, "dark", fakeGl({ failFragment: true }).gl);
  assert.equal(mFail.stats().mode, "graphics-fallback", "不同 GLSL 版本独立编译失败：回现有 Graphics");
  assert.ok(/compile:/.test(mFail.stats().validation), "回退原因可诊断");
  mFail.update([pileWith(120, even)], "dark", 2, 24, null);
  assert.equal(mFail.stats().mode, "graphics-fallback");
});

/* ---- S5 接触阴影 ---- */
test("S5/R01 接触阴影落点：轮／树根／雪人／滚球／伙伴的脚取自同一份清单，压在真实支撑线上", () => {
  const api = load(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "39-snow-display"], ["raxSnowContactList", "raxSnowTreePose", "zuSnowPlowPose"]);
  const rect = { x: 0, y: 100, width: 400, height: 40 };
  const host = { surfaces: [{ rect }, { rect: { x: 0, y: 600, width: 400, height: 40 } }] };
  const pile = pileWith(400, even);   /* 8px 均匀积雪：支撑线在 baseY − 8 */
  const plow = { region: 0, x: 200, dir: -1, scale: 1, model: { wheelA: -14, wheelB: 20 } };
  const pose = api.zuSnowPlowPose(plow, pile, rect);
  const tree = { id: "t", region: 0, x: 380, baseY: 140, growth: 0 };
  const tp = api.raxSnowTreePose(tree, rect);
  const snapshot = { piles: [pile], plow, trees: [tree],
    snowmen: [{ x: 120, bottomY: 132, masses: [Math.PI * 0.7 * 100] }],   /* 底球半径 10 */
    balls: [{ x: 60, y: 132, radius: 8 }],
    buddies: [{ x: 250, y: 140, hopY: 0, scale: 1 }, { x: 270, y: 140, hopY: 48, scale: 1 }, { x: 280, y: 300, falling: true }, { x: 290, y: 140, wallSide: 1 }] };
  const out = [], got = api.raxSnowContactList(snapshot, host, out);
  assert.equal(got, out, "复用调用方的数组（零每帧分配）");
  assert.equal(pose.ay, 92, "铲车姿态的轮胎接点落在雪面上（baseY − 8）");
  assert.deepEqual([got[0][0], got[0][1], got[1][0], got[1][1]], [pose.ax, pose.ay, pose.bx, pose.by], "两只轮胎的软影圆心＝zuSnowPlowPose 的接点");
  assert.deepEqual([got[0][2], got[0][3]], [8 * pose.size, 2.2 * pose.size], "轮胎软影随铲车缩放");
  assert.deepEqual([got[2][0], got[2][1], got[2][2]], [tp.x, 140, 20 * tp.sc], "树根软影在树的落点（与两后端画树用同一个 raxSnowTreePose）");
  assert.deepEqual([got[3][0], got[3][1], got[3][2]], [120, 142, 9.5], "雪人软影在底球下沿（bottomY ＋ 底球半径）");
  assert.deepEqual([got[4][0], got[4][1]], [60, 140], "滚球软影在球下沿（y ＋ 半径）");
  assert.deepEqual([got[5][0], got[5][1], got[5][4]], [250, 140, 1], "伙伴落地时软影最强");
  assert.equal(got.length, 6, "跳到空中（强度归零）、下落中、贴墙行走的伙伴不投影");
  /* 跳起：强度随高度衰减、软影略放大 */
  snapshot.buddies[1].hopY = 16;
  api.raxSnowContactList(snapshot, host, out);
  const hop = out.find((c) => c[0] === 270);
  assert.ok(Math.abs(hop[4] - 0.444) < 1e-3 && Math.abs(hop[2] - (13 + (1 - 2 / 3) * 5)) < 1e-9, "跳起 16px：强度 (1 − 16/48)² ≈ 0.44，软影略放大");
  /* 没有角色就没有落点；树被清走时软影随之消失 */
  assert.equal(api.raxSnowContactList({ piles: [] }, host, out).length, 0);
  snapshot.trees[0].removingT = 0.24;
  api.raxSnowContactList(snapshot, host, out);
  assert.equal(out.filter((c) => c[0] === tp.x).length, 0, "移除动画结束的树不再投影");
});

function recordingCtx() {
  const fills = [], strokes = [], grads = [];
  let path = [], alpha = 1, style = null, width = 0;
  const ctx = {
    set globalAlpha(v) { alpha = v; }, get globalAlpha() { return alpha; },
    set fillStyle(v) { style = v; }, get fillStyle() { return style; },
    set strokeStyle(v) { style = v; }, get strokeStyle() { return style; },
    set lineWidth(v) { width = v; }, get lineWidth() { return width; },
    beginPath() { path = []; }, moveTo(x, y) { path.push(["m", x, y]); }, lineTo(x, y) { path.push(["l", x, y]); },
    quadraticCurveTo(cx, cy, x, y) { path.push(["q", cx, cy, x, y]); }, closePath() { path.push(["z"]); },
    fill() { fills.push({ path: path.slice(), alpha, style, width }); }, stroke() { strokes.push({ path: path.slice(), alpha, style, width }); },
    createLinearGradient(x0, y0, x1, y1) { const g = { y0, y1, stops: [] }; g.addColorStop = (o, c) => g.stops.push([o, c]); grads.push(g); return g; },
    arc() {}, save() {}, restore() {}
  };
  return { ctx, fills, strokes, grads };
}

test("S5/R01 兼容后端：Canvas2D 雪面顶线与 GPU 取同一个显示轮廓（节点同源、偏离 ≤1 CSS px）；薄雪半透明、冷底、窄亮边在雪内", () => {
  const c2d = load(["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "11-render"], ["zuThemePaintSnow"], { ZU_TOKENS: pack.PACK_TOKENS, ZU_DEBUG: [] });
  const shared = load(["39-snow-display"], ["raxSnowBuildPileSegments", "RAX_SNOW_MESH_LOOK", "RAX_SNOW_PILE_PALETTES", "raxSnowDepthTiers", "raxSnowTierColor"]);
  /* 真实雪丘（物理夹具）＋圆角基线：两后端共用 pileSnapshot */
  const phys = load(PHYS, ["zuSnowCreatePile"]);
  const pile = phys.zuSnowCreatePile({ id: "c", epoch: 1, kind: "capsule", role: "capsule", x0: 0, x1: 360, top: 300, baseY: 400, legal: true,
    radii: { tl: 16, tr: 16, br: 16, bl: 16 }, supportSpan: { left: 9, right: 351 } }, 24, 120);
  const rng = lcg(963);
  for (let i = 0; i < 2500; i++) { pile.deposit(120 + (rng() - 0.5) * 120, 30); pile.relax(); }
  const snap = pile.snapshot();
  for (const light of [false, true]) {
    const rec = recordingCtx(), before = JSON.stringify(snap.heights);
    c2d.zuThemePaintSnow(rec.ctx, { piles: [snap], flakes: [], viewport: { height: 400 } }, light);
    assert.equal(JSON.stringify(snap.heights), before, "物理 heights 只读");
    const segs = shared.raxSnowBuildPileSegments(snap, 48, 1, 1200), look = shared.RAX_SNOW_MESH_LOOK[light ? "light" : "dark"], pal = shared.RAX_SNOW_PILE_PALETTES[light ? "light" : "dark"];
    /* GPU 网格顶点：每个节点两个顶点，上顶点 y = base − h */
    const allPts = segs.flatMap((seg) => Array.from(seg.points));
    const nodes = [];
    for (const p of allPts) if (p.h > 0.02) nodes.push([p.x, p.base - Math.max(1.8, p.h)]);
    /* Canvas2D 主体带（第一条填充；maxH＝24 > 1.8 必然存在）的上缘：moveTo＋lineTo 逐点＝GPU 顶线节点 */
    assert.equal(rec.fills[0].alpha, 0.985, "厚雪主体不透明");
    const top = rec.fills[0].path.slice(0, nodes.length).map((c) => [c[1], c[2]]);   /* 主体带路径的前 nodes.length 个点＝上缘 */
    assert.equal(top.length, nodes.length, "Canvas2D 上缘节点数＝GPU 顶线节点数（" + nodes.length + "）");
    let maxDev = 0;
    for (let i = 0; i < top.length; i++) maxDev = Math.max(maxDev, Math.abs(top[i][0] - nodes[i][0]), Math.abs(top[i][1] - nodes[i][1]));
    assert.equal(maxDev, 0, "两后端顶线逐点相同（偏差 " + maxDev + "px ≤1 CSS px）");
    /* SnowFX 5.2：Canvas2D 与 GLSL 同口径按「距顶面的绝对深度」分层——主体带是整段纯顶部新雪色（pal.top），叠加带给松散层与压实层。
     * SnowFX 5.2 R4：叠加带不再手写「松散层一条＋压实层四级实色」，而是 39 的 raxSnowDepthTiers／raxSnowTierColor——GLSL 顶→中（5–16px）、
       中→底（14–55px）两段 smoothstep 的分带等价（带内取均值），5–16px 六带、16–55px 八带、以深一档；相邻两带亮度差 ≤2.5%。
       仍是整段一个多边形一种颜色，不再每几列建一个竖向渐变（第三轮审查：334 列的雪面一帧 79 个渐变、365 次填充）。 */
    const rgb = (c) => "rgb(" + c.map((v) => Math.round(v * 255)).join(",") + ")";
    const tiers = shared.raxSnowDepthTiers(null), tierN = tiers.length / 4, tierCss = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((k) => shared.raxSnowTierColor(light, tiers, k));
    assert.equal(rec.grads.length, 0, "分层不再用渐变");
    assert.equal(rec.fills[0].style, rgb(pal.top), "主体带整段填顶部新雪色");
    assert.ok(rec.fills.some((f) => f !== rec.fills[0] && tierCss.includes(f.style)), "有深度色带的叠加带：" + rec.fills.filter((f) => tierCss.includes(f.style)).length);
    /* 这片雪最厚 24px：够得着的带落在顶下 24px 以内（16–55px 段的头两带 16–21／21–26，后者到雪底为止）；55px 以深那一档在这里没有面积。 */
    const reached = rec.fills.filter((f) => f !== rec.fills[0] && tierCss.includes(f.style));
    assert.ok(reached.length >= 7 && reached.length <= 9, "24px 厚的雪出了 5–16px 六带＋16–21／21–26 两带：" + reached.length);
    for (const f of reached) assert.ok(f.style !== tierCss[tierN], "厚雪不足 55px 时最深一档不出笔");
    const baseMax = Math.max(...snap.baseProfile);   /* 胶囊圆头的承载线本身低于 baseY */
    for (const f of reached) for (const c of f.path) if (c.length >= 3) assert.ok(c[2] <= baseMax + 1e-9, "带的路径不越过雪底（承载线最低 y＝" + baseMax.toFixed(2) + "）");
    const flat = recordingCtx(); delete flat.ctx.createLinearGradient;
    c2d.zuThemePaintSnow(flat.ctx, { piles: [snap], flakes: [], viewport: { height: 400 } }, light);
    assert.deepEqual(flat.fills.map((f) => f.style), rec.fills.map((f) => f.style), "有没有 createLinearGradient 结果相同（不再依赖它）");
    const contactStyle = "rgb(" + pal.contact.map((v) => Math.round(v * 255)).join(",") + ")";
    assert.ok(rec.fills.some((f) => f.style === contactStyle && f.alpha > 0.2), "贴地接触带用冷色");
    /* 窄亮边：宽度随主题且 ≤1.25px，整条落在雪内（顶线下方 inset 处） */
    assert.ok(rec.strokes.length >= 1, "画了顶缘亮边");
    for (const st of rec.strokes) {
      assert.ok(st.width <= 1.25 && st.width === look.edgePx, "亮边宽度＝材质表：" + st.width);
      assert.ok(st.alpha <= 1 && st.alpha > 0.3);
      for (const c of st.path) {
        if (c[0] === "z") continue;
        const node = allPts.find((p) => Math.abs(p.x - c[1]) < 1e-9 && p.h >= 0.6);
        assert.ok(node, "亮边只画在有雪的节点上");
        const topY = node.base - node.h;
        assert.ok(c[2] >= topY - 1e-9 && c[2] <= topY + 0.8 + 1e-9, "亮边点在雪内（顶线到顶线下 0.8px）");
      }
    }
  }
  /* 薄雪半透明（与 GLSL 同式）：0.9px 的雪没有不透明层、薄层 alpha＝mix(thinAlpha, 0.985, smoothstep(0, 2.5, 0.9))；
   * 12px 的雪主体与其底部薄层都不透明；0.3px 的雪整体再乘 cov＝smoothstep(0, 0.65, 0.3)。 */
  const thinAlpha = shared.RAX_SNOW_MESH_LOOK.dark.thinAlpha, ss = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  for (const [h, opaqueExpected, thinAlphaExpected] of [[0.9, 0, thinAlpha + (0.985 - thinAlpha) * ss(0, 2.5, 0.9)], [12, 2, 0.985], [0.3, 0, (thinAlpha + (0.985 - thinAlpha) * ss(0, 2.5, 0.3)) * ss(0, 0.65, 0.3)]]) {
    const rec = recordingCtx();
    c2d.zuThemePaintSnow(rec.ctx, { piles: [pileWith(240, () => h)], flakes: [], viewport: { height: 400 } }, false);
    const opaque = rec.fills.filter((f) => f.alpha >= 0.98).length;
    /* SnowFX 5.2：厚雪多了一组不透明的分层叠加带（每 3 个采样点一块压实层）；薄雪（无叠加带）仍精确等于旧层数。 */
    if (opaqueExpected > 0) assert.ok(opaque >= opaqueExpected, "高度 " + h + "px：不透明层数 ≥ " + opaqueExpected + "（实测 " + opaque + "）");
    else assert.equal(opaque, opaqueExpected, "高度 " + h + "px：不透明层数 " + opaqueExpected);
    assert.ok(rec.fills.some((f) => Math.abs(f.alpha - thinAlphaExpected) < 1e-9), "高度 " + h + "px：薄层 alpha＝" + thinAlphaExpected.toFixed(3) + "（实测 " + rec.fills.map((f) => f.alpha.toFixed(3)).join(",") + "）");
    assert.ok(rec.fills.every((f) => f.alpha > 0 && f.alpha <= 0.985 + 1e-9), "没有任何一层超过不透明上限");
  }
});

/* 迷你 Pixi＋文档桩：足够让真实资产工厂与场景挂载、渲染一帧。 */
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
  /* 图集 8 格×64＝512×128 CSS px、分辨率 2（40-scene-assets 的真实形态）：与真 Pixi 同义——pixelWidth 是物理像素，
   * width／height 是逻辑尺寸，子帧 UV 按逻辑尺寸归一化（Texture.updateUvs）。 */
  class CanvasSource { constructor(opts) { this.resource = opts.resource; this.resolution = opts.resolution || 1; this.pixelWidth = 1024; this.pixelHeight = 256; this.width = 512; this.height = 128; } }
  class Rectangle { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } }
  class Texture { constructor(opts) { this.source = opts && opts.source; this.frame = opts && opts.frame; this.destroyed = false; } static from(cv) { return new Texture({ source: new CanvasSource({ resource: cv }) }); } destroy() { this.destroyed = true; } }
  /* Geometry／Shader／Mesh：让雪面走真实的 GLSL 网格路径（无 gl 传入时不做预编译探测）。 */
  class Buffer { constructor(data) { this.data = data; this.updates = 0; } update() { this.updates++; } }
  class Geometry {
    constructor(opts) { this.buffers = {}; for (const [name, attribute] of Object.entries(opts.attributes)) this.buffers[name] = new Buffer(attribute.buffer); this.index = new Buffer(opts.indexBuffer); this.indexCount = 0; }
    /* 与真 Pixi 同义：多个属性可共享同一个 Buffer 实例（各带 offset／instance） */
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

test("S5b/H04 遮挡区：飞溅、迸发、星光、灯闪这些短命粒子不画进宿主交互控件区（弹窗／气泡），区外照常", () => {
  const names = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "40-scene-assets", "41-scene-pile-mesh", "42-scene", "44-snow-ladder", "45-snow-flake-batch"];
  const api = load(names, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 2 } });
  const { Pixi, doc } = miniPixi();
  const rect = { x: 0, y: 100, width: 400, height: 40 };
  const snapshot = { piles: [], plow: null, trees: [], balls: [], flakes: [], snowmen: [], buddies: [], gifts: [], flyingGifts: [], prizes: [], cannons: [], parachutes: [],
    clumps: [{ x: 50, y: 50, r: 3, age: 0, life: 1 }, { x: 300, y: 150, r: 3, age: 0, life: 1 }],
    sparkles: [{ x: 60, y: 60, r: 2, age: 0, life: 1 }, { x: 320, y: 60, r: 2, age: 0, life: 1 }],
    bursts: [{ x: 70, y: 70, age: 0, life: 1 }, { x: 340, y: 100, age: 0, life: 1 }],
    glints: [{ x: 80, y: 80, age: 0, life: 1 }, { x: 360, y: 120, age: 0, life: 1 }], meteors: [], auroras: [] };
  const simulation = { advance() {}, drawSnapshot: () => snapshot };
  const run = (hardZones) => {
    const host = { appearance: "dark", surfaces: [{ rect }], viewport: { width: 400, height: 200 }, hardZones, readingZones: [] };
    const stage = new Pixi.Container();
    const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation, host });
    scene.mount({ app: { renderer: { resolution: 2, gl: null } }, stage });
    scene.render();
    const fx = stage.children[1].children[6], visible = fx.children.filter((c) => c.visible);
    scene.dispose();
    return visible.map((sp) => [Math.round(sp.position.x), Math.round(sp.position.y)]).sort((a, b) => a[0] - b[0]);
  };
  const all = run([]), inside = [[50, 50], [60, 60], [70, 70], [80, 80]], outside = [[300, 150], [320, 60], [340, 100], [360, 120]];
  for (const p of [...inside, ...outside]) assert.ok(all.some((q) => q[0] === p[0] && q[1] === p[1]), "没有遮挡区：" + p + " 照常画");
  const kept = run([{ x: 0, y: 0, width: 200, height: 200 }]);
  for (const p of inside) assert.ok(!kept.some((q) => q[0] === p[0] && q[1] === p[1]), "遮挡区内的粒子被剔除：" + p);
  for (const p of outside) assert.ok(kept.some((q) => q[0] === p[0] && q[1] === p[1]), "区外粒子照常：" + p);
  assert.equal(all.length - kept.length, 4, "恰好少掉区内那四枚");
});

test("S5/R01 GPU 场景：接触阴影共用一张 shadow.soft 纹理、落在角色层之下；Canvas2D 渲染器同样共用一张小画布", () => {
  const names = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "40-scene-assets", "41-scene-pile-mesh", "42-scene", "44-snow-ladder", "45-snow-flake-batch"];
  const api = load(names, ["raxCreateSnowTaleScene", "raxSnowContactList"], { window: { devicePixelRatio: 2 } });
  const { Pixi, doc, canvases } = miniPixi();
  const rect = { x: 0, y: 100, width: 400, height: 40 };
  const host = { appearance: "dark", surfaces: [{ rect }], viewport: { width: 400, height: 200 }, hardZones: [], readingZones: [] };
  const snapshot = { piles: [pileWith(400, even)], plow: { region: 0, x: 200, dir: 1, scale: 1 }, trees: [{ id: "t", region: 0, x: 380, baseY: 140, growth: 0, hungGifts: [] }],
    balls: [{ x: 60, y: 132, radius: 8 }], flakes: [], snowmen: [], buddies: [], gifts: [], flyingGifts: [], prizes: [], cannons: [], parachutes: [] };
  const simulation = { advance() {}, drawSnapshot: () => snapshot };
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation, host });
  scene.mount({ app: { renderer: { resolution: 2, gl: null } }, stage });
  scene.render();
  const actorRoot = stage.children[1], shadowsLayer = actorRoot.children[0];
  assert.equal(actorRoot.children[1].children.some((c) => c.children.length >= 1), true, "角色层在阴影层之后");
  const sprites = shadowsLayer.children.filter((c) => c.visible);
  assert.ok(sprites.length >= 4, "铲车两轮＋树根＋滚球各一枚软影（实测 " + sprites.length + "）");
  assert.equal(new Set(sprites.map((sp) => sp.texture)).size, 1, "所有软影共用同一张纹理实例");
  const expected = api.raxSnowContactList(snapshot, host, []);
  assert.deepEqual(sprites.map((sp) => [sp.position.x, sp.position.y, sp._w / 2, sp._h / 2]), expected.map((c) => [c[0], c[1], c[2], c[3]]), "GPU 软影位置与尺寸＝共用清单");
  assert.ok(sprites.every((sp) => sp.tint === 0x1b2b4a && Math.abs(sp.alpha - 0.3) < 1e-9), "深色主题：冷蓝灰软影，强度 0.30");
  /* 角色离场：池里多余的软影隐藏；回到场上复用同一批精灵（不新建） */
  const plow = snapshot.plow; snapshot.plow = null;
  scene.render();
  assert.equal(shadowsLayer.children.filter((c) => c.visible).length, expected.length - 2, "铲车离场后两枚轮胎软影隐藏");
  snapshot.plow = plow;
  scene.render();
  assert.equal(shadowsLayer.children.length, sprites.length, "软影精灵走池复用，不随帧增长");
  scene.updateHost(Object.assign({}, host, { appearance: "light" }));
  scene.render();
  assert.ok(shadowsLayer.children.every((sp) => !sp.visible || (sp.tint === 0x6f87a6 && Math.abs(sp.alpha - 0.22) < 1e-9)), "浅色主题：换色与强度");
  scene.dispose();
  assert.equal(stage.children.length, 0, "dispose 后舞台不残留");

  /* Canvas2D 渲染器：同一份清单、整帧共用一张小画布（同一文档同一主题只建一次） */
  const c2d = load(["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "11-render", "39-snow-display"], ["zuThemeCreateRenderer", "zuThemeResourceScope", "raxSnowContactList"], { ZU_TOKENS: pack.PACK_TOKENS, ZU_DEBUG: [] });
  const draws = [];
  const ctx = { setTransform() {}, clearRect() {}, save() {}, restore() {}, scale() {}, translate() {}, beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {},
    fill() {}, stroke() {}, arc() {}, globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1,
    drawImage(img, x, y, w, h) { draws.push({ img, x, y, w, h, alpha: this.globalAlpha }); } };
  const created = [];
  const doc2 = { visibilityState: "visible", createElement: () => { const cv = { width: 0, height: 0, style: {}, setAttribute() {}, getContext: () => ctx }; created.push(cv); return cv; },
    addEventListener() {}, removeEventListener() {} };
  const frames = new Map(); let next = 0;
  const win = { devicePixelRatio: 1, requestAnimationFrame(fn) { frames.set(++next, fn); return next; }, cancelAnimationFrame(id) { frames.delete(id); }, addEventListener() {}, removeEventListener() {} };
  const root = { children: [], appendChild(node) { this.children.push(node); } };
  const host2 = { visible: true, focused: true, appearance: "dark", busy: false, reduceMotion: true, viewport: { width: 400, height: 200 }, surfaces: [{ rect }] };
  const renderer = c2d.zuThemeCreateRenderer({ root, document: doc2, window: win, simulation: { snapshot: () => snapshot, advance() {}, park() {} }, scope: c2d.zuThemeResourceScope(), quality: "adaptive", now: () => 0, isCurrent: () => true });
  assert.equal(renderer.mount(host2), true);
  const expected2 = c2d.raxSnowContactList(snapshot, host2, []);
  assert.equal(draws.length, expected2.length, "Canvas2D 画了与清单等量的软影");
  assert.deepEqual(draws.map((d) => [d.x + d.w / 2, d.y + d.h / 2, d.w / 2, d.h / 2]), expected2.map((c) => [c[0], c[1], c[2], c[3]]), "Canvas2D 软影位置与尺寸＝共用清单（与 GPU 同源）");
  assert.equal(new Set(draws.map((d) => d.img)).size, 1, "整帧共用一张小画布");
  assert.equal(created.filter((cv) => cv !== root.children[0]).length, 1, "小画布只建一次（另一张是渲染画布）");
});

/* ---- S7 输入守卫 ---- */
/* 迷你选择器匹配（tag／.class／[attr]／[attr=v]／[attr]:not([attr=v])，支持祖先链）——只为在 Node 里验证守卫名单；
 * 真实 DOM 上的 closest 语义另在隔离宿主里用 document.querySelector 复核（I01）。 */
function el(tag, attrs, parent) {
  const node = { tag: tag.toLowerCase(), attrs: attrs || {}, parent: parent || null };
  function attrsMatch(part, n) {
    const re = /\[([^\]=]+)(?:=["']?([^\]"']*)["']?)?\](:not\(\[([^\]=]+)(?:=["']?([^\]"']*)["']?)?\]\))?/g;
    let m, any = false;
    while ((m = re.exec(part))) {
      any = true;
      const has = Object.prototype.hasOwnProperty.call(n.attrs, m[1]);
      if (m[2] === undefined ? !has : !has || String(n.attrs[m[1]]) !== m[2]) return false;
      if (m[4]) { const nhas = Object.prototype.hasOwnProperty.call(n.attrs, m[4]); if (m[5] === undefined ? nhas : nhas && String(n.attrs[m[4]]) === m[5]) return false; }   /* :not([a=v])：属性存在且等于 v 时不匹配 */
    }
    return any;
  }
  function match(sel, n) {
    const m = /^([a-z]+)((?:\[[^\]]+\](?:\:not\(\[[^\]]+\]\))?)*)$/.exec(sel);
    if (m) return n.tag === m[1] && (m[2] ? attrsMatch(m[2], n) : true);   /* 纯 tag 选择器（img、button…） */
    if (sel[0] === ".") return (n.attrs.class || "").split(/\s+/).indexOf(sel.slice(1)) >= 0;
    return attrsMatch(sel, n);
  }
  node.closest = (list) => { for (let n = node; n; n = n.parent) if (list.split(",").some((sel) => match(sel.trim(), n))) return n; return null; };
  return node;
}


test("S7/I01 输入守卫：宿主控件（输入法编辑器、附件、发送停止、弹窗、ARIA 控件、可拖元素）上的按下不被场景抓取；空白区域照常", () => {
  const api = load(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "31-mouse-snow", "14-snow-input", "43-decor-layout"], ["zuSnowIsHostControl", "zuSnowCreateInput"]);
  const editor = el("div", { contenteditable: "true", "data-lexical-editor": "true" });
  const guarded = [
    el("span", {}, editor),                                                        /* 选区／复制：编辑器内文本 */
    el("div", { contenteditable: "" }), el("div", { contenteditable: "plaintext-only" }), /* contenteditable 的另两种写法 */
    el("div", { role: "button", tabindex: "0" }),                                  /* ContextAttachmentPill：拖附件 */
    el("span", { draggable: "true" }), el("img", { alt: "preview" }),               /* 附件缩略图 */
    el("button", { type: "button", "aria-label": "Stop" }), el("button", { type: "submit" }), /* 发送／停止 */
    el("div", { role: "dialog", "aria-modal": "true" }), el("dialog"), el("div", { role: "alertdialog" }), /* 弹窗 */
    el("select"), el("option"), el("input", { type: "checkbox" }), el("label"), el("summary"), /* 原生控件 */
    el("div", { role: "tab" }), el("div", { role: "tablist" }), el("div", { role: "switch" }), el("div", { role: "menuitem" }), el("div", { role: "combobox" }), el("div", { role: "option" }),
    el("div", { role: "slider" }), el("div", { role: "link" }), el("a", { href: "#" }), el("textarea"), el("div", { role: "textbox" }),
    el("div", { role: "scrollbar" }), el("div", { "data-radix-popper-content-wrapper": "" }), /* 宿主自定义滚动条轨道（WorkflowTimelineLedge）与 radix 弹层外壳本体 */
    el("div", { class: "zu-mascot-stage" }), el("span", { tabindex: "0" }),        /* 既有守卫对象与可聚焦元素 */
    el("b", {}, el("p", {}, el("div", { role: "button", tabindex: "0" })))          /* 控件内的任意后代 */
  ];
  for (const node of guarded) assert.equal(api.zuSnowIsHostControl(node), true, "守卫：" + node.tag + " " + JSON.stringify(node.attrs));
  const free = [el("div"), el("p"), el("span"), el("div", { tabindex: "-1" }), el("div", { contenteditable: "false" }), el("div", { "data-message-id": "m1" }), el("section")];
  for (const node of free) assert.equal(api.zuSnowIsHostControl(node), false, "非控件不被守卫（空白区域的场景交互照常）：" + node.tag + " " + JSON.stringify(node.attrs));

  /* 端到端：文档级 pointerdown 落在控件上 → 礼物／伙伴／树／雪人抓取与 tap 一次都不调用、不 preventDefault；
   * 落在空白处 → 照常询问场景。输入层不注册 wheel／touch／scroll 监听（滚动不被捕获）。 */
  const calls = [], docEvents = new Map(), winEvents = new Map();
  const doc = { visibilityState: "visible", addEventListener(n, f) { docEvents.set(n, f); }, removeEventListener(n) { docEvents.delete(n); }, createElement() { throw new Error("no handles expected"); } };
  const win = { addEventListener(n, f) { winEvents.set(n, f); }, removeEventListener(n) { winEvents.delete(n); } };
  const spy = (name, result) => (...args) => { calls.push([name, ...args]); return result; };
  const simulation = { openGiftAt: spy("openGiftAt", false), grabBuddy: spy("grabBuddy", null), grabTreeAt: spy("grabTreeAt", null), grabSnowmanAt: spy("grabSnowmanAt", null), tapTree: spy("tapTree", null),
    rollSnow: spy("rollSnow", null), createBall: spy("createBall", null) };
  const input = api.zuSnowCreateInput({ document: doc, window: win, root: { appendChild() { } }, simulation, snowballs: true, snowmen: true,
    surfaces: [{ kind: "ledge", rect: { x: 0, y: 0, width: 40, height: 40 } }], isCurrent: () => true, subscribeInvalidation: () => () => { } });
  assert.equal(input.mount(), true);
  function press(target) {
    const event = { target, pointerId: 1, button: 0, clientX: 100, clientY: 90, timeStamp: 10, pointerType: "mouse", buttons: 1, cancelable: true, prevented: false, preventDefault() { this.prevented = true; } };
    docEvents.get("pointerdown")(event);
    return event;
  }
  for (const node of guarded) { const event = press(node); assert.equal(event.prevented, false, "控件上的按下不 preventDefault"); }
  assert.equal(calls.length, 0, "控件上的按下一次都不询问场景");
  press(free[0]);
  assert.deepEqual(calls.map((c) => c[0]), ["openGiftAt", "grabBuddy", "grabTreeAt", "grabSnowmanAt", "tapTree"], "空白处照常按序询问场景");
  assert.equal([...docEvents.keys()].some((n) => /^(wheel|touchstart|touchmove|scroll|keydown|keypress|composition)/.test(n)), false, "文档级不监听滚轮／触摸／滚动／键盘／输入法合成事件");
  assert.equal([...winEvents.keys()].some((n) => /^(wheel|touch|scroll|key|composition|beforeinput)/.test(n)), false, "窗口级同理");
  input.dispose();
});

/* 雪景 1.2.5（用户要求清点「哪些不能拖拽或者放置到输入框外」）：礼物可拖——按住即抓起、拖着走、松手放下；按住没动就松手＝打开。
 * 抓取顺序：球 → 礼物 → 伙伴 → 树 → 雪人 → 点树；拖礼物期间别的按下不受理；取消、失焦、页面隐藏、卸载都把礼物从手里放下。 */
test("S7/I02 礼物拖动的输入链路：抓取顺序球→礼物→伙伴→树→雪人；按住没动就松手＝打开；别的指针不受理；取消／失焦／隐藏／卸载都放下", () => {
  const api = load(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "31-mouse-snow", "14-snow-input", "43-decor-layout"], ["zuSnowIsHostControl", "zuSnowCreateInput"]);
  const calls = [], docEvents = new Map(), winEvents = new Map();
  const doc = { visibilityState: "visible", addEventListener(n, f) { docEvents.set(n, f); }, removeEventListener(n) { docEvents.delete(n); }, createElement() { throw new Error("no handles expected"); } };
  const win = { addEventListener(n, f) { winEvents.set(n, f); }, removeEventListener(n) { winEvents.delete(n); } };
  const spy = (name, result) => (...args) => { calls.push([name, ...args]); return result; };
  function mount(simulation) {
    const input = api.zuSnowCreateInput({ document: doc, window: win, root: { appendChild() { } }, simulation, snowballs: false, snowmen: true,
      surfaces: [{ kind: "ledge", rect: { x: 0, y: 0, width: 40, height: 40 } }], isCurrent: () => true, subscribeInvalidation: () => () => { } });
    assert.equal(input.mount(), true); return input;
  }
  const ev = (pointerId, x, y, timeStamp) => ({ pointerId, button: 0, clientX: x, clientY: y, timeStamp, cancelable: true, prevented: false, preventDefault() { this.prevented = true; } });
  const names = () => calls.map((c) => c[0]);
  let input = mount({ grabBallAt: spy("grabBallAt", null), grabGiftAt: spy("grabGiftAt", null), grabBuddy: spy("grabBuddy", null), grabTreeAt: spy("grabTreeAt", null), grabSnowmanAt: spy("grabSnowmanAt", null), tapTree: spy("tapTree", null) });
  docEvents.get("pointerdown")(ev(1, 100, 90, 10));
  assert.deepEqual(names(), ["grabBallAt", "grabGiftAt", "grabBuddy", "grabTreeAt", "grabSnowmanAt", "tapTree"], "空白处按序询问：球 → 礼物 → 伙伴 → 树 → 雪人 → 点树");
  input.dispose(); calls.length = 0;
  const gift = () => ({ grabBallAt: spy("grabBallAt", null), grabGiftAt: spy("grabGiftAt", 7), dragGift: spy("dragGift", true), releaseGift: spy("releaseGift", true), openGiftAt: spy("openGiftAt", true), grabBuddy: spy("grabBuddy", null) });
  input = mount(gift());
  const down = ev(1, 100, 90, 10); docEvents.get("pointerdown")(down);
  assert.deepEqual(names(), ["grabBallAt", "grabGiftAt"], "按在礼物上：抓到礼物就不再问伙伴"); assert.equal(down.prevented, true);
  docEvents.get("pointerdown")(ev(2, 100, 90, 12));
  assert.equal(names().length, 2, "手里有礼物时别的按下不受理");
  docEvents.get("pointermove")(ev(2, 160, 40, 20));
  assert.equal(names().length, 2, "别的指针动不了它");
  docEvents.get("pointermove")(ev(1, 160, 40, 20));
  assert.deepEqual(calls.at(-1), ["dragGift", 7, 160, 40], "礼物跟指针走");
  docEvents.get("pointerup")(ev(2, 160, 40, 30));
  assert.equal(names().includes("releaseGift"), false, "别的指针松手不放");
  docEvents.get("pointerup")(ev(1, 160, 40, 400));
  assert.deepEqual(names().slice(2), ["dragGift", "releaseGift"], "拖过再松手＝放下，不打开");
  calls.length = 0;
  docEvents.get("pointerdown")(ev(1, 100, 90, 1000)); docEvents.get("pointerup")(ev(1, 100, 90, 1020));
  assert.deepEqual(calls, [["grabBallAt", 100, 90], ["grabGiftAt", 100, 90], ["openGiftAt", 100, 90]], "按住没动就松手＝打开（不放下）");
  for (const finish of ["pointercancel", "blur", "hidden", "dispose"]) {
    calls.length = 0;
    doc.visibilityState = "visible";
    if (finish === "dispose") { input.dispose(); input = mount(gift()); }
    docEvents.get("pointerdown")(ev(1, 100, 90, 10)); docEvents.get("pointermove")(ev(1, 150, 60, 20));
    if (finish === "pointercancel") docEvents.get("pointercancel")(ev(1, 150, 60, 22));
    else if (finish === "blur") winEvents.get("blur")();
    else if (finish === "hidden") { doc.visibilityState = "hidden"; docEvents.get("visibilitychange")(); }
    else input.dispose();
    assert.deepEqual(names(), ["grabBallAt", "grabGiftAt", "dragGift", "releaseGift"], finish + "：当场就把礼物从手里放下：" + JSON.stringify(calls));
    if (finish === "dispose") assert.equal(docEvents.size + winEvents.size, 0, "卸载后文档级与窗口级监听清空");
    else {
      docEvents.get("pointermove")(ev(1, 170, 60, 30)); docEvents.get("pointerup")(ev(1, 170, 60, 40));
      assert.deepEqual(names(), ["grabBallAt", "grabGiftAt", "dragGift", "releaseGift"], finish + "：之后的事件不再理它");
    }
  }
});

/* ---- S6 自适应质量阶梯 ---- */
/* 喂一个 1 秒块：`interval` 毫秒一帧、每帧场景耗时 `cost` 毫秒。第一帧负责结算上一块并开启本块
 * （真实时钟里块边界落在一帧上），所以多喂一帧，返回时本块刚好满 1 秒并已结算。 */
function feedBlock(ladder, interval, cost, now) {
  for (let f = 0; f < Math.round(1000 / interval) + 1; f++) { now.value += interval; ladder.observe(now.value, interval, cost); }
  return now.value;
}

test("S6/DESIGN§4 质量阶梯：连续 3 秒超预算按飞屑→近雪→材质逐档降级，连续 15 秒低于预算 75% 逐档恢复；中断即重新计数", () => {
  const api = load(["44-snow-ladder"], ["raxCreateSnowLadder", "RAX_SNOW_LADDER_TIERS"]);
  assert.deepEqual(Array.from(api.RAX_SNOW_LADDER_TIERS), ["full", "no-debris", "no-near-snow", "simple-material"]);
  const now = { value: 0 };
  const ladder = api.raxCreateSnowLadder({ budgetMs: 1000 / 60 });
  assert.equal(ladder.policy, "adaptive", "默认策略＝自适应（复用 runtime.quality 的默认值）");
  assert.equal(ladder.level, 0);
  /* 过载：每帧错过一次垂直同步（33.3ms），场景耗时 11ms 未超预算本身——降级证据是丢帧 */
  for (let block = 1; block <= 9; block++) {
    feedBlock(ladder, 1000 / 30, 11, now);
    assert.equal(ladder.level, Math.min(3, Math.floor(block / 3)), "第 " + block + " 秒：每 3 秒只降一档");
  }
  assert.equal(ladder.tier, "simple-material"); assert.equal(ladder.reason, "budget_over_3s"); assert.equal(ladder.changes, 3);
  feedBlock(ladder, 1000 / 30, 11, now);
  assert.equal(ladder.level, 3, "已在最低档：不再降");
  /* 恢复：60Hz 稳定、耗时 8ms（<75% 预算 12.5ms）。过载→稳定的第一秒是过渡块（混有丢帧，既不算过载也不算
   * 恢复），其后每 15 个干净秒回升一档 */
  for (let block = 1; block <= 46; block++) {
    feedBlock(ladder, 1000 / 60, 8, now);
    assert.equal(ladder.level, Math.max(0, 3 - Math.floor(Math.max(0, block - 1) / 15)), "第 " + block + " 秒：过渡块之后每 15 秒只回升一档");
  }
  assert.equal(ladder.level, 0); assert.equal(ladder.reason, "budget_under_15s");
  feedBlock(ladder, 1000 / 60, 8, now);
  assert.equal(ladder.level, 0, "已在最高档：不再升");
  /* 不连续的过载不降级：2 秒过载＋1 秒正常＋2 秒过载 */
  const fresh = api.raxCreateSnowLadder({ budgetMs: 1000 / 60 });
  feedBlock(fresh, 1000 / 30, 11, now); feedBlock(fresh, 1000 / 30, 11, now); feedBlock(fresh, 1000 / 60, 15, now);
  feedBlock(fresh, 1000 / 30, 11, now); feedBlock(fresh, 1000 / 30, 11, now);
  assert.equal(fresh.level, 0, "被正常秒打断后重新计数");
  feedBlock(fresh, 1000 / 30, 11, now);
  assert.equal(fresh.level, 1, "补足连续第 3 秒才降");
  /* 中间态（不丢帧、耗时 14ms：介于 75% 预算与预算之间）既不算过载也不算恢复 */
  for (let block = 0; block < 40; block++) feedBlock(fresh, 1000 / 60, 14, now);
  assert.equal(fresh.level, 1, "中间态不触发恢复");
  assert.equal(fresh.block().underBlocks, 0);
  /* 耗时超预算（p95 > 刷新周期）同样算过载，即使没有丢帧 */
  const slow = api.raxCreateSnowLadder({ budgetMs: 1000 / 60 });
  for (let block = 0; block < 3; block++) feedBlock(slow, 1000 / 60, 18, now);
  assert.equal(slow.level, 1, "耗时 p95 超预算 3 秒 → 降一档");
  /* 后台恢复／断点的长帧（>250ms）不计入：不拿被截断的 dt 当证据 */
  const stalled = api.raxCreateSnowLadder({ budgetMs: 1000 / 60 });
  for (let i = 0; i < 5; i++) { now.value += 400; stalled.observe(now.value, 400, 300); }
  assert.equal(stalled.level, 0); assert.equal(stalled.block().frames, 0, "长帧不进统计");
  /* 空块不沿用上一块的结论（P5 复审 R2／R5）：连续超预算之后插入静默（整秒没有有效帧），
   * 「连续超预算」计数被打断而不是白加一秒；欠预算一侧同理。
   * 喂法说明：feedBlock 每次喂 31 帧（30Hz）——第一帧闭合上一块、其余 30 帧进新块，所以第 k 次调用之后共闭合 k−1 块。 */
  const gapped = api.raxCreateSnowLadder({ budgetMs: 1000 / 60 });
  for (let k = 0; k < 3; k++) feedBlock(gapped, 1000 / 30, 11, now);
  assert.deepEqual([gapped.block().overBlocks, gapped.level], [2, 0], "两个超预算块：还差一秒才降档");
  /* 静默的第一帧（>250ms，不计数）会先把手里那 0.97 秒的超预算块闭合掉——那是真实证据，算第三秒 → 降一档；
   * 之后的每一个静默秒都是空块：不能把「刚降完档」的结论再累加成第二档。 */
  now.value += 1000; gapped.observe(now.value, 1000, 1);
  assert.deepEqual([gapped.block().overBlocks, gapped.level], [0, 1], "手里那块超预算的证据算数：满三秒降一档");
  for (let i = 0; i < 8; i++) { now.value += 1000; gapped.observe(now.value, 1000, 1); }   /* 每 1 秒一帧 >250ms：每块零个有效帧 */
  assert.deepEqual([gapped.block().overBlocks, gapped.level], [0, 1], "静默不给降档凑数：空块打断连续计数");
  for (let k = 0; k < 2; k++) feedBlock(gapped, 1000 / 30, 11, now);
  assert.equal(gapped.level, 1, "静默之后重新数：前两个超预算块不降档");
  for (let k = 0; k < 2; k++) feedBlock(gapped, 1000 / 30, 11, now);
  assert.equal(gapped.level, 2, "满三个连续超预算块才降第二档");
  const gappedUnder = api.raxCreateSnowLadder({ budgetMs: 1000 / 60 });
  for (let k = 0; k < 4; k++) feedBlock(gappedUnder, 1000 / 30, 20, now);
  assert.equal(gappedUnder.level, 1, "三个超预算块 → 降一档");
  feedBlock(gappedUnder, 1000 / 60, 4, now); feedBlock(gappedUnder, 1000 / 60, 4, now);
  assert.ok(gappedUnder.block().underBlocks >= 1 && gappedUnder.block().underBlocks < 15, "干净块开始累计（实测 " + gappedUnder.block().underBlocks + "）");
  for (let i = 0; i < 25; i++) { now.value += 1000; gappedUnder.observe(now.value, 1000, 1); }   /* 第一帧闭合手里的干净块，其后全是空块 */
  assert.deepEqual([gappedUnder.block().underBlocks, gappedUnder.level], [0, 1], "空块不给恢复凑数：仍是降一档");
  /* p95 取直方图格中点（P5 复审 R5）：真实 p95 落在预算 70%–75% 的场景要能判到「低于预算 75%」，
   * 取格上界时这一段是恢复死区（永远升不回满档） */
  const dead = api.raxCreateSnowLadder({ budgetMs: 1000 / 60 });
  for (let block = 0; block < 4; block++) feedBlock(dead, 1000 / 60, 20, now);   /* 60Hz 下每次调用闭合一块（浮点相位偶尔把闭合推到下一帧） */
  assert.equal(dead.level, 1);
  for (let block = 0; block < 16; block++) feedBlock(dead, 1000 / 60, 12.3, now);
  assert.equal(dead.level, 0, "p95≈12.3ms（预算的 74%）连续 15 秒 → 回到满档（实测 p95 " + dead.block().costP95 + "）");
});

/* S6b 降档门槛分原因（2026-12-20 放宽）：一个块里混着长帧（错过一次垂直同步）与正常帧。60Hz 预算下长帧 33.3ms、
 * 正常帧 16.7ms，2×长帧数＋正常帧数＝60。每次调用喂满一秒，最后一步钉在整 1000ms 上（浮点累加差一点块就不闭合）。
 * 块边界落在帧上，换形态的那一块混了前后两种帧，所以每个场景先用干净帧喂三秒、再喂一秒目标形态，之后每一块都正好是目标形态。 */
function feedMixed(ladder, long, short, cost, now, longMs, shortMs) {
  const start = now.value, L = longMs || 1000 / 30, S = shortMs || 1000 / 60;
  let prev = start, offset = 0;
  const emit = (at) => { now.value = at; ladder.observe(now.value, at - prev, cost); prev = at; };
  for (let i = 0; i < long; i++) { offset += L; emit(start + offset); }
  for (let i = 0; i < short - 1; i++) { offset += S; emit(start + offset); }
  assert.ok(Math.abs(offset + S - 1000) < 1e-6, "喂法：长帧数×长帧＋正常帧数×正常帧＝一秒");
  emit(start + 1000);
}
function steadyMixed(ladder, long, short, cost, now, longMs, shortMs) {
  for (let k = 0; k < 3; k++) feedMixed(ladder, 0, Math.round(1000 / (shortMs || 1000 / 60)), cost, now, longMs, shortMs);
  feedMixed(ladder, long, short, cost, now, longMs, shortMs);
  assert.deepEqual([ladder.block().overBlocks, ladder.block().underBlocks, ladder.level], [0, 0, 0], "起始：干净三秒＋过渡一秒之后没有任何连续计数");
  feedMixed(ladder, long, short, cost, now, longMs, shortMs);
  assert.deepEqual([ladder.block().frames, Math.abs(ladder.block().droppedRatio - long / (long + short)) < 1e-9], [long + short, true],
    "喂法自检：一块正好 " + (long + short) + " 帧、长帧占比 " + (100 * long / (long + short)).toFixed(1) + "%");
}

test("S6b 降档门槛分原因：场景很轻时轻度掉帧（<20%）不降档；轻度掉帧而场景自身重（p95 超预算 25%）照旧降；严重掉帧不问原因照旧降", () => {
  /* 三个门槛（严重掉帧 20%、轻度掉帧 5%、场景占预算 25%）只按行为钉，不断言常量本身：下面的用例把它们各夹到 1% 以内 */
  const api = load(["44-snow-ladder"], ["raxCreateSnowLadder"]);
  const now = { value: 0 }, B = 1000 / 60;
  /* 流式输出的形态（真机实测 54–56fps、场景 0.2–0.4ms）：每秒 5 个长帧、55 帧里掉 9.1%，场景 0.4ms——连续 30 秒不降档。
   * 旧规则（>5% 就降）在这里 9 秒降到最低档。 */
  const cheap = api.raxCreateSnowLadder({ budgetMs: B });
  steadyMixed(cheap, 5, 50, 0.4, now);
  assert.ok(cheap.block().overBlocks === 0, "9% 掉帧＋场景 0.4ms：这一块不算超预算");
  for (let s = 0; s < 30; s++) feedMixed(cheap, 5, 50, 0.4, now);
  assert.deepEqual([cheap.level, cheap.changes, cheap.reason], [0, 0, "policy_adaptive"], "场景很轻：轻度掉帧连续 30 秒也不降档");
  /* 同样的轻度掉帧，场景自己占了预算的三分之一（6ms）：照旧 3 秒降一档——弱机保护不变 */
  const heavy = api.raxCreateSnowLadder({ budgetMs: B });
  steadyMixed(heavy, 5, 50, 6, now);
  assert.ok(heavy.block().overBlocks === 1, "9% 掉帧＋场景 6ms：算超预算");
  for (let s = 0; s < 2; s++) feedMixed(heavy, 5, 50, 6, now);
  assert.deepEqual([heavy.level, heavy.reason], [1, "budget_over_3s"], "轻度掉帧而场景自身重：连续 3 秒降一档");
  /* 严重掉帧（每秒四分之一的帧）不问原因：场景再轻也降 */
  const severe = api.raxCreateSnowLadder({ budgetMs: B });
  steadyMixed(severe, 12, 36, 0.4, now);
  for (let s = 0; s < 2; s++) feedMixed(severe, 12, 36, 0.4, now);
  assert.deepEqual([severe.level, severe.reason], [1, "budget_over_3s"], "25% 掉帧＋场景 0.4ms：连续 3 秒降一档");
  /* 降下来之后回到 9% 掉帧＋轻场景：既不算超预算、也不算恢复（恢复要几乎没有丢帧），停在当前档位，不来回跳 */
  for (let s = 0; s < 30; s++) feedMixed(severe, 5, 50, 0.4, now);
  assert.deepEqual([severe.level, severe.block().overBlocks, severe.block().underBlocks], [1, 0, 0], "轻度掉帧下既不降也不升");
  /* 边界：正好 20%（不是「超过」）＋轻场景不算；22.4% 就算 */
  const edge = api.raxCreateSnowLadder({ budgetMs: B });
  steadyMixed(edge, 10, 40, 0.4, now);
  assert.ok(edge.block().overBlocks === 0, "正好 20%：不算超预算");
  for (let s = 0; s < 6; s++) feedMixed(edge, 10, 40, 0.4, now);
  assert.ok(edge.level === 0, "正好 20%＋轻场景：连续 6 秒不降档");
  const justOver = api.raxCreateSnowLadder({ budgetMs: B });
  steadyMixed(justOver, 11, 38, 0.4, now);
  for (let s = 0; s < 2; s++) feedMixed(justOver, 11, 38, 0.4, now);
  assert.ok(justOver.level === 1, "22.4%＋轻场景：连续 3 秒降一档");
  /* 边界：场景轻重的分界＝预算的 25%（4.17ms）。耗时 p95 取 0.5ms 直方图的格中点：3.9ms 读作 3.75ms（不算重），4.1ms 读作 4.25ms（算重）。
   * 掉帧 5.3%（刚过轻度掉帧的起点 5%）。 */
  const lightScene = api.raxCreateSnowLadder({ budgetMs: B });
  steadyMixed(lightScene, 3, 54, 3.9, now);
  assert.ok(lightScene.block().overBlocks === 0, "5.3% 掉帧＋场景 3.9ms（不到预算的 25%）：不算超预算");
  for (let s = 0; s < 6; s++) feedMixed(lightScene, 3, 54, 3.9, now);
  assert.ok(lightScene.level === 0, "轻度掉帧＋场景不到预算的 25%：不降档");
  const heavyScene = api.raxCreateSnowLadder({ budgetMs: B });
  steadyMixed(heavyScene, 3, 54, 4.1, now);
  for (let s = 0; s < 2; s++) feedMixed(heavyScene, 3, 54, 4.1, now);
  assert.ok(heavyScene.level === 1, "轻度掉帧＋场景过了预算的 25%：连续 3 秒降一档");
  /* 轻度掉帧的起点没变：掉帧不到 5% 时场景再重也不算 */
  const barely = api.raxCreateSnowLadder({ budgetMs: B });
  steadyMixed(barely, 2, 56, 6, now);
  for (let s = 0; s < 6; s++) feedMixed(barely, 2, 56, 6, now);
  assert.ok(barely.level === 0, "3.4% 掉帧＋场景 6ms：不降档（起点仍是 5%）");
  /* 分界都按预算算，不是固定毫秒、也不是固定帧数。`run` 从干净状态起喂 `seconds` 秒目标形态，返回阶梯。
   * 长帧＝两个时隙（错过一次垂直同步），所以「长帧数×2＋正常帧数＝每秒时隙数」。 */
  const run = (budgetMs, slots, long, cost, seconds) => {
    const shortMs = 1000 / slots, l = api.raxCreateSnowLadder({ budgetMs });
    steadyMixed(l, long, slots - 2 * long, cost, now, shortMs * 2, shortMs);
    for (let s = 0; s < seconds; s++) feedMixed(l, long, slots - 2 * long, cost, now, shortMs * 2, shortMs);
    return l;
  };
  /* 预算 33.3ms（30Hz，每秒 30 个时隙）：场景轻重的分界＝8.33ms。场景 8.1ms（读作 8.25ms，预算的 24.75%）不算重；
   * 场景 8.6ms（读作 8.75ms）算重——同样的 8.25ms 放到 60Hz 预算下早就过线。两个都是 7.1% 掉帧。 */
  assert.ok(run(1000 / 30, 30, 2, 8.1, 6).level === 0, "30Hz 预算：7% 掉帧＋场景 8.1ms（不到预算的 25%）→ 不降档");
  assert.ok(run(1000 / 30, 30, 2, 8.6, 2).level === 1, "30Hz 预算：7% 掉帧＋场景 8.6ms（过了预算的 25%）→ 3 秒降一档");
  /* 50Hz（每秒 50 个时隙）：9 个长帧（掉 21.95%）＋轻场景 → 超过 20%，降档；2 个长帧（掉 4.17%）＋重场景 → 不到 5%，不降 */
  assert.ok(run(1000 / 50, 50, 9, 0.4, 2).level === 1, "50Hz 预算：21.95% 掉帧＋轻场景 → 3 秒降一档");
  assert.ok(run(1000 / 50, 50, 2, 6, 6).level === 0, "50Hz 预算：4.17% 掉帧＋重场景 → 不到 5%，不降档");
  /* 三个分界的「正好」都不是「超过」；再各钉一格把它们夹到 1% 以内 */
  assert.ok(run(1000 / 21, 21, 1, (1000 / 21) * 0.3, 6).level === 0, "掉帧正好 5%＋重场景：不算超预算");
  assert.ok(run(1000 / 83, 83, 4, (1000 / 83) * 0.3, 2).level === 1, "掉帧 5.06%＋重场景：3 秒降一档");
  assert.ok(run(17, 60, 3, 4.1, 6).level === 0, "场景耗时 p95 正好等于预算的 25%（4.25ms）＋轻度掉帧：不算超预算");
  assert.ok(run(1000 / 41, 41, 7, 0.4, 2).level === 1, "掉帧 20.6%＋轻场景：3 秒降一档");
});

test("S6/DESIGN§5 质量策略映射：balanced 固定在「飞屑关」且不自动升降；reset 回到策略起点；预算恒为 60Hz 目标，不按观测帧间隔缩短", () => {
  const api = load(["44-snow-ladder"], ["raxCreateSnowLadder"]);
  const now = { value: 0 };
  const balanced = api.raxCreateSnowLadder({ policy: "balanced", budgetMs: 1000 / 60 });
  assert.equal(balanced.level, 1); assert.equal(balanced.tier, "no-debris"); assert.equal(balanced.reason, "policy_balanced");
  for (let block = 0; block < 12; block++) feedBlock(balanced, 1000 / 30, 11, now);
  assert.equal(balanced.level, 1, "过载也不自动降（策略固定）");
  for (let block = 0; block < 40; block++) feedBlock(balanced, 1000 / 60, 8, now);
  assert.equal(balanced.level, 1, "空闲也不自动升"); assert.equal(balanced.changes, 0);
  /* reset：主题切换／策略切换 → 统计清零、回到策略起点 */
  const ladder = api.raxCreateSnowLadder({ budgetMs: 1000 / 60 });
  for (let block = 0; block < 6; block++) feedBlock(ladder, 1000 / 30, 11, now);
  assert.equal(ladder.level, 2);
  ladder.reset("adaptive");
  assert.equal(ladder.level, 0); assert.equal(ladder.reason, "policy_adaptive");
  assert.deepEqual([ladder.block().overBlocks, ladder.block().underBlocks, ladder.block().frames], [0, 0, 0]);
  ladder.reset("balanced");
  assert.equal(ladder.level, 1); assert.equal(ladder.policy, "balanced"); assert.equal(ladder.reason, "policy_balanced");
  ladder.reset("adaptive");
  assert.equal(ladder.policy, "adaptive", "未知策略回落 adaptive");
  /* 预算不随观测帧间隔缩短（P5 复审 R5）：120Hz 屏上的 8.3ms 帧远低于 60Hz 预算，本就不算超预算；若把预算学成 8.3ms，
   * 自适应刷新屏切回 60Hz 或窗口移到 60Hz 屏之后，每一帧都会被记成丢帧并一路降满、再也无法恢复。 */
  const fixed = api.raxCreateSnowLadder({});
  assert.ok(Math.abs(fixed.budgetMs - 1000 / 60) < 1e-9, "缺省预算＝60Hz");
  for (let block = 0; block < 6; block++) feedBlock(fixed, 1000 / 120, 4, now);
  assert.ok(Math.abs(fixed.budgetMs - 1000 / 60) < 1e-9 && fixed.level === 0, "120Hz 稳定块之后预算仍是 60Hz、不降档");
  for (let block = 0; block < 12; block++) feedBlock(fixed, 1000 / 60, 6, now);
  assert.equal(fixed.level, 0, "随后切回 60Hz：帧间隔 16.7ms 不算丢帧，不降档");
  assert.equal(fixed.block().droppedRatio, 0);
  /* 自定义预算（低端按目标帧率折算）照常生效 */
  const low = api.raxCreateSnowLadder({ budgetMs: 1000 / 30 });
  for (let block = 0; block < 6; block++) feedBlock(low, 1000 / 30, 20, now);
  assert.equal(low.level, 0, "预算 30Hz：33ms 的帧不算丢帧、20ms 耗时不超预算——不降档");
  assert.equal(low.block().droppedRatio, 0);
  for (let block = 0; block < 3; block++) feedBlock(low, 1000 / 15, 20, now);
  assert.equal(low.level, 1, "同一预算下每帧错过一次 30Hz 垂直同步（66ms）→ 3 秒降一档");
});

test("S6 场景接入：阶梯按帧驱动模拟档位与雪面材质，外观切换重置统计，帧时明细仅调试模式可见；模拟档位真的关掉飞屑与近雪", () => {
  const names = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "40-scene-assets", "41-scene-pile-mesh", "42-scene", "44-snow-ladder", "45-snow-flake-batch"];
  const api = load(names, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 2 } });
  const { Pixi, doc } = miniPixi();
  const origFill = Pixi.Graphics.prototype.fill;
  Pixi.Graphics.prototype.fill = function (...a) { this.fills = (this.fills || 0) + 1; return origFill.apply(this, a); };
  const rect = { x: 0, y: 100, width: 400, height: 40 };
  const host = { appearance: "dark", surfaces: [{ rect }], viewport: { width: 400, height: 200 }, hardZones: [], readingZones: [] };
  const snapshot = { piles: [pileWith(400, even)], flakes: [], balls: [], snowmen: [], trees: [], buddies: [], gifts: [], flyingGifts: [], prizes: [], cannons: [], parachutes: [] };
  const tiers = [];
  const clock = { value: 0, step: 1000 / 180 };   /* 每帧 3 次取时：帧间隔＝3×step，耗时＝step */
  const simulation = { advance() {}, drawSnapshot: () => snapshot, setRenderTier(level) { tiers.push(level); return true; } };
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation, host, quality: "adaptive", now: () => { const v = clock.value; clock.value += clock.step; return v; } });
  scene.mount({ app: { renderer: { resolution: 2, gl: null } }, stage });
  assert.equal(scene.getStats().backend, "pixi-unknown-es300", "实际后端在挂载时记一次（无 gl 的夹具＝unknown）");
  /* 每帧取时 3 次（起点、耗时、阶梯），帧间隔＝3×step＋7：step＝(35−7)/3 → 35ms（错过一次垂直同步），
   * step＝(16.5−7)/3 → 16.5ms（稳定）且场景耗时 step 远低于 75% 预算。 */
  function run(frames, interval) { clock.step = (interval - 7) / 3; for (let i = 0; i < frames; i++) { clock.value += 7; scene.render(); } }
  run(1, 35);
  assert.deepEqual(tiers, [0], "挂载即把起始档位交给模拟");
  /* 雪堆那一层里的 Graphics（同一层还挂着雪堆的 Mesh）：材质档靠它画 */
  const findPileGfx = () => { let hit = null; (function walk(n) { if (hit) return; if (n instanceof Pixi.Graphics && n.parent && n.parent.children.some((c) => c instanceof Pixi.Mesh)) hit = n; for (const c of n.children) walk(c); })(stage); return hit; };
  assert.equal(scene.getStats().debug, null, "默认不外露帧时明细");
  scene.setDebug(true);
  const dbg = scene.getStats().debug;
  assert.ok(dbg && Number.isFinite(dbg.budgetMs) && Number.isFinite(dbg.frameCostMs) && dbg.uploadBytes >= 0, "调试模式：预算、帧耗时、上传字节可读");
  /* 过载：帧间隔 35ms（丢帧）持续 9 秒 → 每 3 秒降一档直到材质档 */
  for (let i = 0; i < 400 && tiers.length < 4; i++) run(1, 35);
  assert.deepEqual(tiers, [0, 1, 2, 3], "每 3 秒降一档：" + JSON.stringify(tiers));
  assert.equal(scene.getStats().qualityReason, "budget_over_3s");
  assert.equal(scene.getStats().pileMode, "graphics-simple", "材质档：雪面改走 Graphics");
  run(1, 35);
  const gfx3 = findPileGfx();
  assert.ok(gfx3 && gfx3.visible && gfx3.fills >= 3, "材质档雪堆画得出来（回归：以前降到这一档时 Graphics 根本不存在，网格又被藏起，雪堆整片消失）");
  assert.ok(gfx3.parent.children.filter((c) => c instanceof Pixi.Mesh).every((c) => !c.visible), "GLSL 网格在材质档藏着");
  /* 恢复：稳定 16.5ms、耗时 3.2ms 持续 45 秒 → 每 15 秒回升一档 */
  const t0 = tiers.length;
  for (let i = 0; i < 3000 && tiers.length < t0 + 3; i++) run(1, 16.5);
  assert.deepEqual(tiers.slice(t0), [2, 1, 0], "每 15 秒回升一档：" + JSON.stringify(tiers.slice(t0)));
  assert.equal(scene.getStats().pileMode, "mesh-glsl", "回到 GLSL 网格");
  assert.equal(findPileGfx().visible, false, "回到 GLSL 网格后 Graphics 藏起，网格重新可见");
  assert.ok(findPileGfx().parent.children.filter((c) => c instanceof Pixi.Mesh).every((c) => c.visible));
  /* 外观切换（主题深浅切换）→ 阶梯统计重置 */
  for (let i = 0; i < 400 && tiers.length < t0 + 5; i++) run(1, 35);
  assert.equal(scene.getStats().qualityTier, 2, "再次过载降到第 2 档");
  scene.updateHost(Object.assign({}, host, { appearance: "light" }));
  assert.equal(scene.getStats().qualityTier, 0, "切换后回到起点档");
  assert.equal(scene.getStats().qualityReason, "policy_adaptive");
  scene.dispose();
  /* balanced：挂载即「飞屑关」 */
  const tiers2 = [];
  const scene2 = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot, setRenderTier(l) { tiers2.push(l); return true; } }, host, quality: "balanced",
    now: () => { const v = clock.value; clock.value += clock.step; return v; } });
  scene2.mount({ app: { renderer: { resolution: 2, gl: null } }, stage });
  run(2, 35);
  assert.deepEqual(tiers2, [1]); assert.equal(scene2.getStats().qualityReason, "policy_balanced");
  scene2.dispose();

  /* 模拟侧：档位 ≥1 不再出生飞屑，≥2 不再出生近层大雪；档位 0 的物理与随机序列不变 */
  const sim = load(PHYS, ["zuSnowCreatePile"]);
  const simApi = load(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"], ["zuSnowCreateSimulation"]);
  /* 天空 74px（top 100→baseY 174）：SnowFX 5.2 R3 起檐面不再长雪丘，雪面落满（24px）后停在生成区里——天空必须比厚度高，
   * 落满之后才有在飞的雪花可观测「近层出生／停出生」。此前天空恰好等于厚度（150→174），靠雪丘长出天空才留得住雪花。 */
  const mk = () => { const s = simApi.zuSnowCreateSimulation({ width: 400, height: 200, maxDepth: 24, rng: lcg(963), surfaces: [{ id: "c", epoch: 1, kind: "ledge", role: "composer", x0: 0, x1: 400, top: 100, baseY: 174, legal: true }] });
    s.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }); return s; };
  const a = mk(), b = mk();
  assert.equal(b.setRenderTier(2), true); assert.equal(b.setRenderTier(2), false, "重复设置返回未变");
  assert.equal(b.setRenderTier(9), true); /* 钳到 3 */
  let aNear = false, bNear = false;
  for (let i = 0; i < 600; i++) {
    a.advance(1 / 60); b.advance(1 / 60);
    aNear = aNear || a.snapshot().flakes.some((f) => f.layer === 2);
    bNear = bNear || b.snapshot().flakes.some((f) => f.layer === 2);
  }
  const sa = a.snapshot(), sb = b.snapshot();
  /* 对照改成 600 步逐步累计（与下面「回 0 后近层恢复出生」同一写法）：SnowFX 5.2 R3 起檐面不再长雪丘，这个 24px 天空的檐口夹具
   * 落满后雪面与生成区顶齐平，新雪花一出生就落地，任何单一时刻的在飞列表都是空的——此前靠雪丘高出天空、
   * 出生在雪面之下的雪花一直飘到出画面，才恰好在第 600 步那一刻有近层在飞。 */
  assert.ok(aNear, "对照：档位 0 有近层大雪");
  assert.ok(!bNear, "档位 ≥2：近层不再出生（600 步里一次都没出现）");
  assert.ok(Math.abs(b.ledger().error) < 1e-6, "档位下质量账本仍守恒：" + JSON.stringify(b.ledger()));
  const c = mk();
  /* SnowFX 5.0：统一风场移动落雪分布后，「600 步预热+400 步对比」依赖的满态收敛时序不再成立。
   * 档位往返验收（审查测试路 BLOCKER 重写）：旧的「tier 0 显式设置 vs 从不设置逐位一致」是恒真
   * ——0 就是初始值，setRenderTier(0) 是 no-op，无鉴别力。改为真实往返：tier 2 跑 150 步（近层
   * 停出生）→ 回 0 → 近层必须恢复出生且账本守恒。若门单向（回 0 失效）或切换损坏账本即红。
   * 注：不与「从未设置」实例做逐位对拍——tier 2 期间近层改中层使 2638 的 crystal 抽取阈值
   * (0.75→0.55) 走不同支，visRand 视觉流 → diameter 分布 → 落地时序本来就会漂移，这是档位的
   * 设计内影响（名额让给中层），不是残留；物理 rng 流（每出生固定 5 次 random()）仍与档位无关。 */
  const d2 = mk();
  d2.setRenderTier(2);
  for (let i = 0; i < 150; i++) d2.advance(1 / 60);
  assert.ok(d2.snapshot().flakes.every((f) => f.layer <= 1), "预热：tier 2 下近层未出生");
  d2.setRenderTier(0);
  let sawNear = false;
  for (let i = 0; i < 600; i++) { d2.advance(1 / 60); sawNear = sawNear || d2.snapshot().flakes.some((f) => f.layer === 2); }
  assert.ok(sawNear, "回 0 后近层恢复出生（档位往返切换无单向门）");
  assert.ok(Math.abs(d2.ledger().error) < 1e-6, "往返切换后质量账本仍守恒：" + JSON.stringify(d2.ledger()));
  /* 飞屑：摇树溅出的雪块与迸发在档位 ≥1 不出生 */
  function treeTapDebris(tier) {
    const s2 = mk(); s2.configureTrees({ enabled: true, placement: "edges", gifts: true }); s2.setRenderTier(tier);
    s2.addTree();
    const tree = s2.snapshot().trees[0];
    assert.equal(s2.tapTree(tree.x, tree.baseY - 40), true, "点中树");
    let seen = 0;
    for (let i = 0; i < 30; i++) { s2.advance(1 / 60); seen = Math.max(seen, s2.snapshot().clumps.length + s2.snapshot().bursts.length); }
    return seen;
  }
  assert.ok(treeTapDebris(0) >= 9, "对照：档位 0 摇树溅出 8 块雪块＋1 次迸发");
  assert.equal(treeTapDebris(1), 0, "档位 ≥1：同样的摇树不再溅起飞屑");
  assert.equal(treeTapDebris(3), 0, "档位 3 同样没有飞屑");
});

test("S1b/R01 显示上限随雪面厚度：厚度设到 48 时雪丘顶（可达 1.6 倍＝76.8px）不被削平，归一化深度按用户厚度算", () => {
  const api = load(["39-snow-display", "41-scene-pile-mesh"], ["raxSnowBuildPileSegments", "raxCreateSnowPileMesh"]);
  const pile = pileWith(300, () => 70); pile.maxDepth = 48;   /* 雪丘封顶 1.6×48＝76.8，列高 70 在物理可达范围内 */
  const segs = api.raxSnowBuildPileSegments(pile, 0, 1, 1200);
  const maxH = Math.max(...segs.flatMap((sg) => sg.points.map((pt) => pt.h)));
  assert.ok(Math.abs(maxH - 70) < 0.05, "显示轮廓保留 70px 的雪丘顶（实测 " + maxH.toFixed(2) + "）；写死 48 会削成 48");
  const { Pixi } = recordingPixi(), parent = new Pixi.Container();
  const mesh = api.raxCreateSnowPileMesh(Pixi, parent, "dark", null);
  mesh.update([pile], "dark", 2, 0, null);
  const extra = parent.children[0].geometry.buffers.aSnowExtra, depths = () => { const vCount = extra.calls.at(-1)[0] / 8; return Array.from(extra.data.slice(0, vCount * 2)).filter((_, i) => i % 2 === 0); };
  assert.ok(Math.abs(Math.max(...depths()) - 1) < 1e-6, "归一化深度＝厚度／用户厚度（70/48 钳到 1），不按 48 以外的常数算");
  pile.heights = pile.heights.map(() => 30); mesh.update([pile], "dark", 2, 0, null);
  assert.ok(Math.abs(Math.max(...depths()) - 30 / 48) < 1e-6, "厚度 30px、用户设 48 → 深度 0.625（满厚度才算 1）");
  mesh.destroy();
});

/* ---- S8 实例化雪花批（B2 试验路径；通用实现在 FX 的 src/theme-engine/runtime/fx-batch.js，这里测 SnowTale 侧适配与场景接入） ---- */
function loadFxBatch() {
  const src = fs.readFileSync(path.join(pack.ROOT, "src/theme-engine/runtime/fx-batch.js"), "utf8");
  return new Function(src + "\nreturn { raxCreateInstancedQuadBatch: raxCreateInstancedQuadBatch };")();
}
const webgl2Bare = { VERSION: 1, getParameter() { return "WebGL 2.0 (OpenGL ES 3.0 Chromium)"; } };
function flakeItems(n, x0) {
  const a = new Float64Array(n * 12);
  for (let i = 0; i < n; i++) { const o = i * 12; a[o] = x0 + i; a[o + 1] = 50 + i; a[o + 2] = 3; a[o + 3] = 2.5; a[o + 4] = 1; a[o + 5] = 0; a[o + 6] = 0.5; a[o + 7] = 0; a[o + 8] = 0.125 * i; a[o + 9] = 0; a[o + 10] = 0.125; a[o + 11] = 0.5; }
  return a;
}
const layerCount = (scene, name) => { const hit = scene.getTree().layers.find((l) => l.startsWith(name + ":")); return hit ? Number(hit.split(":")[1]) : -1; };
const SCENE_NAMES = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "40-scene-assets", "41-scene-pile-mesh", "42-scene", "44-snow-ladder", "45-snow-flake-batch"];

test("S8/R02 SnowTale 适配：fx 无接口／无 gl／非 WebGL2／GLSL 预编译不过时给出原因并保留 Sprite 池；可用时三层染色接到实例槽位", () => {
  const FXB = loadFxBatch();
  const api = load(["45-snow-flake-batch"], ["raxSnowFlakeBatch"]);
  const { Pixi, log } = recordingPixi();
  const far = new Pixi.Container(), near = new Pixi.Container(), atlas = { label: "atlas" };
  const webgl1 = { VERSION: 1, getParameter() { return "WebGL 1.0 (OpenGL ES 2.0 Chromium)"; } };
  assert.equal(api.raxSnowFlakeBatch(null, Pixi, { far, near }, atlas, webgl2Bare).why, "fx-no-instanced-quad", "旧 fx 没有该接口");
  assert.equal(api.raxSnowFlakeBatch(FXB, Pixi, { far, near }, atlas, null).why, "no-gl", "拿不到活体 gl 不猜");
  assert.equal(api.raxSnowFlakeBatch(FXB, Pixi, { far, near }, atlas, webgl1).why, "not-webgl2", "WebGL1 回落 Sprite 池");
  const bad = fakeGl({ failFragment: true });
  const failed = api.raxSnowFlakeBatch(FXB, Pixi, { far, near }, atlas, bad.gl);
  assert.deepEqual([failed.batch, failed.why, far.children.length + near.children.length], [null, "glsl:glsl", 0], "预编译不过：不建节点、原因带验证结果");
  assert.deepEqual(bad.calls.filter((c) => c[0] === "deleteShader").length, 2, "探测用的临时 shader 都被删除");
  assert.ok(!bad.calls.some((c) => c[0] === "useProgram" || c[0] === "bindBuffer"), "预编译不碰管线状态");
  const ok = api.raxSnowFlakeBatch(FXB, Pixi, { far, near }, atlas, webgl2Bare);
  assert.deepEqual([ok.why, ok.batch.stride], ["", 12]);
  assert.equal(ok.batch.validate(fakeGl({}).gl), true, "真编译链接通过");
  ok.batch.setTints(0xff0000, 0x00ff00, 0x0000ff);
  ok.batch.update({ far: flakeItems(2, 0) });
  const u = far.children[0].shader.resources.tintUniforms.uniforms;
  assert.deepEqual([Array.from(u.uTint0), Array.from(u.uTint1), Array.from(u.uTint2)], [[1, 0, 0], [0, 1, 0], [0, 0, 1]], "远／中／近 → 槽位 0／1／2");
  assert.equal(far.children[0].shader.resources.uAtlas, atlas);
  ok.batch.destroy();
  assert.ok(log.destroyed >= 2, "Mesh＋Shader 释放");
});

test("S8 场景接入：instanced 路径下全部可见雪花进实例批（远／中→far 层、近→near 层）、Sprite 池不用、UV 取图集子帧；可现场切回 Sprite 路径", () => {
  const api = load(SCENE_NAMES, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 2 }, FX: loadFxBatch() });
  const { Pixi, doc } = miniPixi();
  const rect = { x: 0, y: 100, width: 400, height: 40 };
  const host = { appearance: "dark", surfaces: [{ rect }], viewport: { width: 400, height: 200 }, snowViewport: { x: 0, y: 0, width: 400, height: 200 }, hardZones: [], readingZones: [] };
  const flake = (layer, x, vKind, variant) => ({ x, y: 60 + x / 10, vx: 0, vy: 60, mass: 1, layer, region: 0, diameter: layer === 0 ? 3 : layer === 2 ? 12 : 5, vKind, variant, rotation: layer === 0 ? 0 : 0.7, alphaBase: 0.6 });
  const snapshot = { piles: [], flakes: [flake(0, 50, "soft", 0), flake(0, 120, "soft", 1), flake(1, 200, "floc", 2), flake(2, 260, "crys", 0), flake(2, 320, "crys", 1)], balls: [], snowmen: [], trees: [], buddies: [], gifts: [], flyingGifts: [], prizes: [], cannons: [], parachutes: [] };
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot }, host, quality: "adaptive", now: () => 0, flakePath: "instanced" });
  scene.mount({ app: { renderer: { resolution: 2, gl: webgl2Bare } }, stage });
  assert.equal(scene.flakePath, "instanced");
  scene.render();
  let st = scene.getStats();
  assert.deepEqual([st.flakePath, st.flakePathFallback, st.visibleFlakes, st.flakeInstances], ["instanced", null, 5, 5], "全部可见雪花进实例批");
  const tree = scene.getTree(), layers = Object.fromEntries(tree.layers.map((l) => l.split(":")).map(([k, v]) => [k, Number(v)]));
  assert.deepEqual([layers.snowFar, layers.snowNear], [1, 1], "远／中层与近层各一个实例化 Mesh");
  const snowRoot = stage.children[0], farMesh = snowRoot.children[0].children[0], nearMesh = snowRoot.children[2].children[0];
  assert.deepEqual([farMesh.geometry.instanceCount, nearMesh.geometry.instanceCount], [3, 2], "远＋中→far，近→near");
  const d = farMesh.geometry.buffers.aPos.data;
  assert.deepEqual([d[0], d[1], d[7], d[12], d[7 + 12], d[24], d[24 + 7]], [50, 65, 0, 120, 0, 200, 1], "位置与景深层原样（CSS px）");
  assert.deepEqual([d[8], d[9], d[10], d[11]], [0, 0, 64 / 512, 64 / 128], "soft.0 子帧的图集 UV：按图集逻辑尺寸（512×128，不是物理 1024×256）归一化");
  /* 尺寸＝子帧 64px × Sprite 缩放（CSS px）：远层直径 3 的 soft 约 10px、中层直径 5 的 floc 更大；缩放系数本身 <0.25 */
  const farSize = d[2], midSize = d[24 + 2];
  assert.ok(farSize > 5 && farSize < 15 && midSize > farSize && midSize < 40 && Math.abs(d[3] - farSize) < 1e-4, "四边形尺寸是 CSS px（远 " + farSize.toFixed(2) + "、中 " + midSize.toFixed(2) + "），不是 Sprite 的缩放系数");
  assert.ok(Math.abs(d[4 + 24] - Math.cos(0.7)) < 1e-6 && Math.abs(d[5 + 24] - Math.sin(0.7)) < 1e-6 && d[4] === 1 && d[5] === 0, "中层带旋转、远层不转（实例缓冲是 float32）");
  /* 现场切回 Sprite 路径：实例节点销毁，Sprite 池接管 */
  assert.equal(scene.setFlakePath("sprite"), true);
  scene.render();
  st = scene.getStats();
  assert.deepEqual([st.flakePath, st.flakeInstances, st.visibleFlakes], ["sprite", 0, 5]);
  const layers2 = Object.fromEntries(scene.getTree().layers.map((l) => l.split(":")).map(([k, v]) => [k, Number(v)]));
  assert.deepEqual([layers2.snowFar, layers2.snowNear], [3, 2], "Sprite 池：远／中 3 片＋近 2 片");
  assert.equal(snowRoot.children[0].children.length, 3);
  assert.equal(scene.setFlakePath("instanced"), true);
  scene.render();
  assert.deepEqual([scene.getStats().flakePath, scene.getStats().flakeInstances], ["instanced", 5]);
  scene.dispose();
  /* 默认路径＝instanced（真机 A/B 达标后的结论）；显式 opts.flakePath="sprite" 仍可指定 */
  const scene2 = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot }, host, now: () => 0 });
  scene2.mount({ app: { renderer: { resolution: 2, gl: webgl2Bare } }, stage });
  assert.equal(scene2.getStats().flakePath, "instanced", "不传 flakePath 时默认实例化");
  scene2.dispose();
  const scene3 = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snapshot }, host, now: () => 0, flakePath: "sprite" });
  scene3.mount({ app: { renderer: { resolution: 2, gl: webgl2Bare } }, stage });
  scene3.render();
  assert.equal(scene3.getStats().flakePath, "sprite", "显式 sprite 保持 Sprite 池");
  scene3.dispose();
});

test("S8 回退与容量：当前上下文用不了实例化时回到 Sprite 池并记下原因（不在每帧重试）；实例缓冲随片数翻倍，可见片数与 Sprite 路径一致", () => {
  const rect = { x: 0, y: 100, width: 400, height: 40 };
  const host = { appearance: "dark", surfaces: [{ rect }], viewport: { width: 400, height: 200 }, snowViewport: { x: 0, y: 0, width: 400, height: 200 }, hardZones: [], readingZones: [] };
  /* 2400 片：远 1920＋中 240（→far 层 2160，超过起始容量 2048）＋近 240 */
  const many = [];
  for (let i = 0; i < 2400; i++) { const layer = i % 10 === 9 ? 2 : i % 5 === 0 ? 1 : 0;
    many.push({ x: i % 400, y: 60, vx: 0, vy: 60, mass: 1, layer, region: 0, diameter: layer === 0 ? 3 : 5, vKind: "soft", variant: 0, rotation: 0, alphaBase: 0.6 }); }
  const snapshot = { piles: [], flakes: many, balls: [], snowmen: [], trees: [], buddies: [], gifts: [], flyingGifts: [], prizes: [], cannons: [], parachutes: [] };
  const sim = { advance() {}, drawSnapshot: () => snapshot };
  const { Pixi, doc } = miniPixi(), FXB = loadFxBatch();
  const webgl1 = { VERSION: 1, getParameter() { return "WebGL 1.0 (OpenGL ES 2.0 Chromium)"; } };
  const make = (fx, gl) => {
    const stage = new Pixi.Container();
    const scene = load(SCENE_NAMES, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 2 }, FX: fx }).raxCreateSnowTaleScene({ Pixi, document: doc, simulation: sim, host, now: () => 0, flakePath: "instanced" });
    scene.mount({ app: { renderer: { resolution: 2, gl } }, stage });
    scene.render();
    return { scene, stage, st: scene.getStats() };
  };
  /* fx 没有接口：回 Sprite，原因可见，Sprite 池接管 */
  const noFx = make({}, webgl2Bare);
  assert.deepEqual([noFx.st.flakePath, noFx.st.flakePathFallback, noFx.st.flakeInstances, noFx.st.visibleFlakes], ["sprite", "fx-no-instanced-quad", 0, 2400]);
  assert.deepEqual([layerCount(noFx.scene, "snowFar"), layerCount(noFx.scene, "snowNear")], [2160, 240], "Sprite 池：远／中 2160 片＋近 240 片");
  noFx.scene.dispose();
  /* WebGL1 上下文：同样回 Sprite */
  const one = make(FXB, webgl1);
  assert.deepEqual([one.st.flakePath, one.st.flakePathFallback, one.st.visibleFlakes, layerCount(one.scene, "snowFar")], ["sprite", "not-webgl2", 2400, 2160]);
  one.scene.dispose();
  /* 可用：超过起始容量时缓冲翻倍，一片不丢 */
  const ok = make(FXB, webgl2Bare);
  assert.deepEqual([ok.st.flakePath, ok.st.flakePathFallback, ok.st.flakeInstances, ok.st.visibleFlakes, layerCount(ok.scene, "snowFar"), layerCount(ok.scene, "snowNear")], ["instanced", null, 2400, 2400, 1, 1]);
  const snowRoot = ok.stage.children[0], farMesh = snowRoot.children[0].children[0], nearMesh = snowRoot.children[2].children[0];
  assert.deepEqual([farMesh.geometry.instanceCount, nearMesh.geometry.instanceCount, farMesh.geometry.buffers.aPos.data.length, nearMesh.geometry.buffers.aPos.data.length], [2160, 240, 4096 * 12, 256 * 12], "远层 256→512→…→4096 逐次翻倍，近层 240 片未超起始容量 256 不动");
  ok.scene.dispose();
});
