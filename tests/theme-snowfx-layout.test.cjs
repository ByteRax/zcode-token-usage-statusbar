"use strict";
/* SnowFX v2 · CP1 固定种子夹具（工作包 cases G01–G04 / DESIGN「布局和画面」）。
 *
 * 先于实现写就，用来重现参考截图里的四类缺陷；修复前必红、修复后转绿并留作回归：
 *   F1 礼物沿胶囊密排（G04）：种子 963 连跑 30 分钟，同一表面静置礼物相邻间隔 <8px、胶囊被铺满。
 *   F2 表面错位：铲车贴图被 scale.x=-dir·size 镜像后，采样点与画出来的轮胎不在同一侧，坡面上车身倾角取反。
 *   F3 缩放／字体漂移（G02）：视口缩放与字体就绪之后，承载线必须在两帧内跟上真实矩形（≤1 CSS px）。
 *   F4 遮挡与可见区分配（G03/G04）：自动装饰按同 pane 可用区间选点，扣除文字/热区/已占角色，35% 宽度、8px 间隔。
 * 全部纯数据（包分片装进同一作用域），不依赖浏览器；Pixi 用最小变换桩（42-scene 的世界坐标由桩按父链计算）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/* 物理＋分配器按包名序装进同一个函数作用域（与包工厂同形）。30 分钟夹具要跑 10.8 万步：vm 上下文里
 * 跨 realm 的 TypedArray 元素访问慢两个数量级（实测 0.23 ms vs 0.0027 ms/步），所以这里用主 realm。 */
function physics() {
  const source = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"].map((name) => pack.fragmentSource(name)).join("\n");
  return new Function(source + "\nreturn { zuSnowCreatePile: zuSnowCreatePile, zuSnowCreateSimulation: zuSnowCreateSimulation, zuSnowCreateDecorLayout: zuSnowCreateDecorLayout };")();
}

/* 参考截图的宿主形态：输入框卡片顶边 420；状态行三颗胶囊悬在卡片上方（顶边 364、高 36、圆角 16）；
 * 底部 Ground 全宽。与 05-host.js read() 的 layered 输出同形（supportSpan=平顶、occluders=胶囊矩形）。 */
function statusRowLayout(composerWidth) {
  const cardTop = 420, left = composerWidth ? 680 - composerWidth / 2 : 300, right = composerWidth ? 680 + composerWidth / 2 : 1300;
  const capsules = [[360, 90], [520, 150], [760, 120]];
  const radii = { tl: 16, tr: 16, br: 16, bl: 16 };
  const surfaces = [{ id: "timeline.1.composer", epoch: 1, paneKey: "pane-a", kind: "ledge", role: "composer", layerKey: "composer",
    x0: left, x1: right, top: cardTop - 64, baseY: cardTop, legal: true, radii,
    supportSpan: { left: left + 9, right: right - 9 },
    occluders: capsules.map(([x, w]) => ({ role: "capsule." + x, x, y: 364, width: w, height: 36, radii })),
    allowed: { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 } }];
  capsules.forEach(([x, w], index) => {
    const flat = w - 32;
    surfaces.push({ id: "timeline.1.capsule.c" + index, epoch: 10 + index, paneKey: "pane-a", kind: "capsule", role: "capsule", subtype: "c" + index, layerKey: "capsule",
      x0: x, x1: x + w, top: 316, baseY: 364, legal: true, radii,
      supportSpan: { left: x + 16, right: x + w - 16 }, occluders: [], maxDepth: 9.5,
      allowed: { snow: true, pet: flat >= 40, vehicle: flat >= 58, snowball: false, snowman: false, maxConcurrentActors: 1 } });
  });
  surfaces.push({ id: "timeline.1.ground", epoch: 1, paneKey: "pane-a", kind: "floor", role: "ground", layerKey: "ground",
    x0: 0, x1: 1600, top: 0, baseY: 900, legal: true, supportSpan: { left: 6, right: 1594 },
    occluders: [{ role: "composer", x: left, y: cardTop, width: right - left, height: 160, radii }],
    allowed: { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 } });
  return surfaces;
}
const isCapsule = (surface) => surface.kind === "capsule";

/* 一份快照里的布局读数：每个表面静置礼物的最小相邻间隔、每颗胶囊的礼物数、自动装饰投影宽度占比。 */
function measure(snap, surfaces) {
  const resting = snap.gifts.filter((g) => g.resting);
  let minGap = Infinity;
  const perRegion = surfaces.map((_, region) => resting.filter((g) => g.region === region).map((g) => g.x).sort((a, b) => a - b));
  perRegion.forEach((xs) => { for (let i = 1; i < xs.length; i++) minGap = Math.min(minGap, xs[i] - xs[i - 1]); });
  const capsuleGifts = []; perRegion.forEach((xs, region) => { if (isCapsule(surfaces[region])) capsuleGifts.push(xs.length); });
  const available = surfaces.reduce((sum, s) => isCapsule(s) ? sum : sum + (s.supportSpan.right - s.supportSpan.left), 0);
  const autoWidth = snap.gifts.reduce((sum) => sum + 18, 0) + snap.trees.reduce((sum, t) => sum + 58 * t.scale, 0) +
    snap.snowmen.reduce((sum, m) => sum + 2 * Math.sqrt(m.masses[0] / (Math.PI * 0.7)), 0);
  return { minGap, capsuleGifts, gifts: snap.gifts.length, resting: resting.length, trees: snap.trees.length, snowmen: snap.snowmen.length,
    ratio: available > 0 ? autoWidth / available : 0, available };
}

function runScene(surfaces, seconds, onSample) {
  const sim = physics().zuSnowCreateSimulation({ width: 1600, height: 900, maxDepth: 24, surfaces, rng: lcg(963), buddies: true,
    ledgeSnow: true, dockSnow: true, cornerSnow: true, snowViewport: { x: 0, y: 0, width: 1600, height: 900 } });
  assert.equal(sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false }), true);
  assert.equal(sim.configureTrees({ enabled: true, placement: "edges", gifts: true }), true);
  assert.equal(sim.configureSleigh({ enabled: true, autoRelease: true, intervalMin: 1, santa: true }), true);
  assert.equal(sim.configurePlow({ autoClear: true, intervalMin: 10, speed: 1, style: "classic" }), true);
  sim.seedStatic();
  for (let step = 0; step < seconds * 60; step++) {
    sim.advance(1 / 60);
    if (step % 120 === 119) onSample(sim.snapshot());
  }
  return sim;
}

test("F1/G04 固定种子 30 分钟：礼物不沿胶囊密排——同面静置间隔 ≥8px、胶囊稀疏、自动装饰 ≤35% 且总量有界", () => {
  const surfaces = statusRowLayout();
  let worstGap = Infinity, worstCapsule = [0, 0, 0], peakGifts = 0, peakRatio = 0, peakSnowmen = 0, peakTrees = 0, samples = 0;
  runScene(surfaces, 30 * 60, (snap) => {
    const m = measure(snap, surfaces);
    worstGap = Math.min(worstGap, m.minGap);
    m.capsuleGifts.forEach((n, i) => { worstCapsule[i] = Math.max(worstCapsule[i] || 0, n); });
    peakGifts = Math.max(peakGifts, m.gifts); peakRatio = Math.max(peakRatio, m.ratio);
    peakSnowmen = Math.max(peakSnowmen, m.snowmen); peakTrees = Math.max(peakTrees, m.trees);
    samples++;
  });
  const sparseLimit = (surface) => Math.max(0, Math.floor((surface.supportSpan.right - surface.supportSpan.left) / 56));
  const detail = JSON.stringify({ worstGap, worstCapsule, peakGifts, peakRatio, peakSnowmen, peakTrees, samples });
  assert.ok(samples >= 900, "跑满 30 分钟（每 2 秒采样一次）");
  assert.ok(worstGap >= 8 - 1e-6, "同一表面静置礼物最小相邻间隔 ≥8px：" + detail);
  surfaces.filter(isCapsule).forEach((surface, i) => assert.ok(worstCapsule[i] <= sparseLimit(surface), `胶囊 ${i} 礼物数 ≤ 稀疏上限 ${sparseLimit(surface)}：` + detail));
  assert.ok(peakRatio <= 0.35 + 1e-9, "自动装饰投影宽度 ≤ 可用宽 35%：" + detail);
  assert.ok(peakGifts <= 72 && peakTrees <= 12 && peakSnowmen <= 4, "多轮生成后数量有界：" + detail);
});

test("F1b/G04 狭窄输入框：空间不足先延迟新礼物，不堆积也不删除已有", () => {
  const surfaces = statusRowLayout(240);
  let peakResting = 0, worstGap = Infinity, worstRatio = 0;
  runScene(surfaces, 10 * 60, (snap) => {
    const m = measure(snap, surfaces);
    peakResting = Math.max(peakResting, m.resting); worstGap = Math.min(worstGap, m.minGap); worstRatio = Math.max(worstRatio, m.ratio);
  });
  const detail = JSON.stringify({ peakResting, worstGap, worstRatio });
  assert.ok(worstGap >= 8 - 1e-6, "窄面上静置礼物间隔仍 ≥8px：" + detail);
  assert.ok(worstRatio <= 0.35 + 1e-9, "窄面自动装饰 ≤35%：" + detail);
  assert.ok(peakResting > 0, "延迟不等于禁投：有可用位时仍会落礼物：" + detail);
});

/* ---- F2 表面错位：铲车轮位镜像 ---- */
/* 最小 Pixi 变换桩：只实现 42-scene 用到的容器/精灵/画笔接口，世界坐标按父链（平移×缩放×旋转）合成。 */
function stubPixi() {
  class Node {
    constructor() {
      this.children = []; this.parent = null; this.rotation = 0; this.alpha = 1; this.visible = true; this.tint = 0xffffff; this._w = 0; this._h = 0;
      this.position = { x: 0, y: 0, set: (x, y) => { this.position.x = x; this.position.y = y; } };
      this.scale = { x: 1, y: 1, set: (x, y) => { this.scale.x = x; this.scale.y = y; } };
      this.anchor = { x: 0, y: 0, set: (ax, ay) => { this.anchor.x = ax === undefined ? 0.5 : ax; this.anchor.y = ay === undefined ? 0.5 : ay; } };
    }
    addChild(child) { child.parent = this; this.children.push(child); return child; }
    destroy() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
    get width() { return this._w; } set width(v) { this._w = v; }
    get height() { return this._h; } set height(v) { this._h = v; }
    world() {
      const p = this.parent ? this.parent.world() : { x: 0, y: 0, sx: 1, sy: 1, rot: 0 };
      const c = Math.cos(p.rot), s = Math.sin(p.rot), lx = this.position.x * p.sx, ly = this.position.y * p.sy;
      return { x: p.x + lx * c - ly * s, y: p.y + lx * s + ly * c, sx: this.scale.x * p.sx, sy: this.scale.y * p.sy, rot: p.rot + this.rotation };
    }
  }
  class Container extends Node { }
  class Sprite extends Node { constructor(tex) { super(); this.texture = tex; } }
  class Graphics extends Node {
    clear() { return this; } moveTo() { return this; } lineTo() { return this; } quadraticCurveTo() { return this; } rect() { return this; }
    roundRect() { return this; } circle() { return this; } ellipse() { return this; } closePath() { return this; } fill() { return this; } stroke() { return this; }
  }
  class Texture { constructor(opts) { this.opts = opts; } static from(canvas) { return new Texture({ source: canvas }); } }
  return { Container, Sprite, Graphics, Texture, CanvasSource: class { constructor(opts) { this.opts = opts; } }, Rectangle: class { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } },
    RendererType: { WEBGL: 1 } };   /* 不提供 Mesh／Geometry／Shader：雪堆走 Graphics 回退（本夹具只看铲车姿态） */
}
function stubDocument() {
  const gradient = { addColorStop() { } };
  const ctx2d = new Proxy({}, { get: (target, key) => (key === "createRadialGradient" || key === "createLinearGradient") ? () => gradient : (typeof key === "string" ? () => { } : undefined),
    set: () => true });
  return { createElement: (tag) => ({ width: 0, height: 0, style: {}, getContext: () => ctx2d, setAttribute() { } }) };
}
/* 渲染端 surfY 的采样契约（二分＋supportSpan 钳制＋baseProfile−heights）。 */
function surfYAt(pile, x, fallback) {
  if (!pile || !pile.binEdges) return fallback;
  if (pile.supportSpan) x = Math.max(pile.supportSpan.left, Math.min(pile.supportSpan.right, x));
  let lo = 0, hi = pile.binEdges.length - 1;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (x >= pile.binEdges[mid][1]) lo = mid + 1; else hi = mid; }
  return (pile.baseProfile ? pile.baseProfile[lo] : pile.baseY) - (pile.heights ? pile.heights[lo] : 0);
}
function plowOnStep(dir) {
  const width = 420;
  /* 同一个工厂作用域里按包名序装物理＋场景＋分配器分片：铲车姿态 zuSnowPlowPose 定义在 10-snow-physics.js。 */
  const ctx = pack.loadFragments(["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "40-scene-assets", "41-scene-pile-mesh", "42-scene", "43-decor-layout", "44-snow-ladder", "45-snow-flake-batch"], { window: { devicePixelRatio: 2 } });
  const pile = ctx.zuSnowCreatePile({ id: "floor", epoch: 0, kind: "floor", role: "window", x0: 0, x1: width, top: 150, baseY: 174, legal: true }, 24, 200);
  /* 台阶：左侧 [0,190] 均匀 12px 厚，右侧裸面。 */
  assert.equal(pile.importSegment(0, 190, 12 * 190) !== null, true);
  for (let i = 0; i < 6; i++) pile.relax();
  const snap = pile.snapshot();
  const model = { wheelA: -14, wheelB: 20, blade: -39, bodyHalf: 44 };
  const plow = { region: 0, x: 190, dir, scale: 1, speed: 1, style: "classic", model, routeClass: "window", waveMass: 0, frontOffset: 39 };
  const empty = { flakes: [], balls: [], snowmen: [], trees: [], buddies: [], gifts: [], flyingGifts: [], prizes: [], glints: [], clumps: [], sparkles: [], bursts: [], auroras: [], meteors: [], cannons: [], parachutes: [], sleigh: null, plowExit: null };
  const sim = { drawSnapshot: () => Object.assign({}, empty, { piles: [snap], plow }), advance() { } };
  const Pixi = stubPixi(), stage = new Pixi.Container();
  const scene = ctx.raxCreateSnowTaleScene({ Pixi, document: stubDocument(), simulation: sim, host: { viewport: { width, height: 180 }, appearance: "dark", surfaces: [{ id: "floor", rect: { x: 0, y: 150, width, height: 24 } }] } });
  scene.mount({ stage });
  scene.render();
  const actorRoot = stage.children[1];   // 子层顺序随 SnowFX v2 变动（新增 shadows 层）：按节点形状找铲车，不按下标
  const box = actorRoot.children.flatMap((layer) => layer.children || []).find((node) => node.children.length === 5);
  assert.ok(box, "找到铲车节点");
  return { box, snap };
}

test("F2 表面错位：铲车两轮各自落在自己画出来的位置下方的雪面上（≤1 CSS px），两个行进方向都对", () => {
  for (const dir of [1, -1]) {
    const { box, snap } = plowOnStep(dir);
    assert.equal(box.children.length, 5, "铲车节点：车贴＋两轮＋警灯＋雪浪");
    const wheels = [box.children[1], box.children[2]];
    const errors = wheels.map((wheel) => {
      const w = wheel.world();
      /* 轮胎半径 5.5（plow.wheel 纹理），接触点＝轮心沿车身下轴偏移 */
      const cx = w.x - 5.5 * w.sy * Math.sin(w.rot), cy = w.y + 5.5 * w.sy * Math.cos(w.rot);
      return { x: cx, error: cy - surfYAt(snap, cx, 174) };
    });
    assert.ok(errors.every((e) => Math.abs(e.error) <= 1), `dir=${dir} 两轮接触误差 ≤1px：${JSON.stringify(errors)}`);
    assert.ok(errors[0].x < 190 && errors[1].x > 190 || errors[0].x > 190 && errors[1].x < 190, "台阶两侧各一轮（场景成立）");
  }
});

/* ---- F3 缩放／字体漂移 ---- */
function hostWatchHarness() {
  const ctx = pack.loadFragments(["external", "05a-host-gate", "05-host", "06-host-watch"], {});
  const card = { x: 160, y: 600, w: 880, h: 180 }, dock = { x: 160, y: 540, w: 880, h: 260 }, timeline = { x: 0, y: 40, w: 1200, h: 760 };
  const dom = pack.makeThemeDom({ card, dock, timeline });
  const snapshots = [];
  const reader = ctx.zuThemeCreateHostReader({ document: dom.doc, window: dom.win, readGate: () => ctx.zuThemeReadWorkspaceGate(dom.doc, dom.win, false, false) });
  const watch = ctx.zuThemeCreateHostWatch({ document: dom.doc, window: dom.win, reader, roots: [dom.root],
    MutationObserver: dom.win.MutationObserver, ResizeObserver: dom.win.ResizeObserver,
    onUnsafe() { }, onStopped() { }, onSnapshot: (result) => snapshots.push(result) });
  const frame = () => { const list = [...dom.win.rafFrames.values()]; dom.win.rafFrames.clear(); list.forEach((fn) => fn(16)); };
  return { ctx, dom, card, dock, timeline, snapshots, watch, frame,
    composer: () => { const last = snapshots[snapshots.length - 1]; const c = last && last.ok ? last.snapshot.surfaces.find((s) => s.role === "composer") : null; return c ? c.rect : null; } };
}

test("F3/G02 缩放漂移：视口缩放后两帧内承载线跟上真实卡片顶边（≤1 CSS px），之后不再漂", () => {
  const h = hostWatchHarness();
  assert.equal(h.watch.start(), true);
  h.frame();
  let rect = h.composer();
  assert.ok(rect, "首帧出 Composer 表面");
  assert.ok(Math.abs(rect.y + rect.height - h.card.y) <= 1, "承载线＝卡片顶边 rect.y+height");
  /* 缩放 125%：所有矩形按 0.8 收缩并平移 */
  for (const r of [h.card, h.dock, h.timeline]) { r.x = r.x * 0.8 + 20; r.y = r.y * 0.8 + 12; r.w *= 0.8; r.h *= 0.8; }
  h.dom.win.emit("resize");
  h.frame(); h.frame();
  rect = h.composer();
  assert.ok(rect, "缩放后有新快照");
  assert.ok(Math.abs(rect.y + rect.height - h.card.y) <= 1, `缩放后两帧内承载线误差 ≤1px（实际 ${(rect.y + rect.height - h.card.y).toFixed(2)}）`);
  assert.ok(Math.abs(rect.x - h.card.x) <= 1 && Math.abs(rect.width - h.card.w) <= 1, "左右缘同样跟上");
  const before = h.snapshots.length;
  h.frame(); h.frame();
  assert.equal(h.snapshots.length, before, "稳定后不再重复读");
  h.watch.dispose();
});

test("F3b/G02 字体就绪：字体换装造成的布局变化必须触发一次重读（不再等下一次滚动或 DOM 变更）", async () => {
  const h = hostWatchHarness();
  const fontEvents = new Map();
  let resolveReady;
  h.dom.doc.fonts = { ready: new Promise((resolve) => { resolveReady = resolve; }), addEventListener: (type, fn) => fontEvents.set(type, fn), removeEventListener: (type) => fontEvents.delete(type) };
  assert.equal(h.watch.start(), true);
  h.frame();
  const before = h.snapshots.length;
  h.card.y -= 24; h.dock.y -= 24;            // 字体换装后输入框整体上移（没有任何 DOM mutation / resize）
  resolveReady();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  h.frame();
  assert.ok(h.snapshots.length > before, "fonts.ready 之后排了一次重读");
  const rect = h.composer();
  assert.ok(rect && Math.abs(rect.y + rect.height - h.card.y) <= 1, "重读后的承载线＝新卡片顶边");
  const mid = h.snapshots.length;
  h.card.y -= 8; h.dock.y -= 8;
  assert.equal(typeof fontEvents.get("loadingdone"), "function", "监听了 loadingdone（会话中途按需加载字体）");
  if (fontEvents.get("loadingdone")) { fontEvents.get("loadingdone")(); h.frame(); }
  assert.ok(h.snapshots.length > mid, "loadingdone 之后再次重读");
  h.watch.dispose();
  assert.equal(fontEvents.size, 0, "dispose 后不留字体监听");
});

/* ---- F4 遮挡与可见区分配 ---- */
function decorHarness() {
  const ctx = pack.loadFragments(["43-decor-layout"], {});
  const layout = ctx.zuSnowCreateDecorLayout();
  layout.setSurfaces([
    { region: 0, role: "composer", kind: "ledge", paneKey: "a", x0: 300, x1: 1300, spanL: 309, spanR: 1291, blocked: [{ x: 360, width: 90 }, { x: 520, width: 150 }, { x: 760, width: 120 }] },
    { region: 1, role: "capsule", kind: "capsule", paneKey: "a", x0: 360, x1: 450, spanL: 376, spanR: 434, blocked: [] },
    { region: 2, role: "capsule", kind: "capsule", paneKey: "a", x0: 520, x1: 670, spanL: 536, spanR: 654, blocked: [] },
    { region: 3, role: "capsule", kind: "capsule", paneKey: "a", x0: 760, x1: 880, spanL: 776, spanR: 864, blocked: [] },
    { region: 4, role: "ground", kind: "floor", paneKey: "a", x0: 0, x1: 1600, spanL: 6, spanR: 1594, blocked: [{ x: 300, width: 1000 }] }
  ]);
  return { ctx, layout };
}
function overlaps(a0, a1, b0, b1) { return a0 < b1 && b0 < a1; }

test("F4/G03 可见区分配：自动装饰避开文字/热区，间隔 ≥8px，总量 ≤35%，稳定种子、保留旧位置", () => {
  const { layout } = decorHarness();
  /* 落在胶囊文字区上的礼物被挪到区间外的空位（不压字） */
  const g1 = layout.place({ id: "first-gift", kind: "gift", region: 0, x: 400, half: 9, seed: 11 });
  assert.equal(g1.ok, true, "文字区附近有空位就给位");
  assert.ok(!(g1.x - 9 >= 352 && g1.x + 9 <= 458), "不落在胶囊文字罩内：" + JSON.stringify(g1));
  /* 连续投放：间隔与预算 */
  const placed = [{ id: "first-gift", x: g1.x, half: 9, region: 0 }];
  assert.equal(layout.place({ id: "first-gift", kind: "gift", region: 0, x: 900, half: 9 }).reason, "duplicate", "reserve 不接受已存在的 id（移动走 move/put）");
  let rejected = 0;
  for (let i = 0; i < 400; i++) {
    const r = layout.place({ id: "g" + i, kind: "gift", region: 0, x: 309 + ((i * 37) % 980), half: 9, seed: 1000 + i });
    if (r.ok) placed.push({ id: "g" + i, x: r.x, half: 9, region: r.region });
    else { rejected++; assert.ok(r.reason === "budget" || r.reason === "spacing" || r.reason === "support", "拒绝原因明确：" + JSON.stringify(r)); }
  }
  const sameSurface = placed.filter((p) => p.region === 0).sort((a, b) => a.x - b.x);
  for (let i = 1; i < sameSurface.length; i++) assert.ok(sameSurface[i].x - sameSurface[i].half - (sameSurface[i - 1].x + sameSurface[i - 1].half) >= 8 - 1e-9, "同面静置间隔 ≥8px");
  const stats = layout.stats();
  assert.ok(stats.auto.ratio <= 0.35 + 1e-9, "自动装饰 ≤ 可用宽 35%：" + JSON.stringify(stats.auto));
  assert.ok(rejected > 0, "预算耗尽后开始延迟（拒绝）");
  /* 手动拖放优先：预算满了也给位，且不占自动预算 */
  const before = stats.auto.ratio;
  const user = layout.place({ id: "user-tree", kind: "tree", region: 0, x: 640, half: 12, user: true });
  assert.equal(user.ok, true, "用户摆件永远有位（含中区）");
  const after = layout.stats();
  assert.ok(after.user.count === 1 && after.auto.ratio <= before + 1e-9, "用户摆件不占自动预算");
  const midTreeA = layout.place({ id: "auto-tree-mid", kind: "tree", region: 0, x: 700, half: 12 });
  const midTreeB = layout.place({ id: "auto-tree-mid2", kind: "tree", region: 0, x: 700, half: 12 });
  const anchorLo = 309 + 0.3 * 982, anchorHi = 1291 - 0.3 * 982;
  const inAnchor = (r) => !r.ok || r.x < anchorLo || r.x > anchorHi;
  assert.ok(inAnchor(midTreeA) && inAnchor(midTreeB), "中区留给连续雪脊：自动树立不进去就拒绝，立得进去只落在左／右锚侧之一（1.3.2 后段：锚侧按请求点定，中段请求按 pane 哈希二选一）：" + JSON.stringify([midTreeA, midTreeB]));
  /* 同 pane 跨表面：胶囊上的点缀与下方 ledge 的礼物不能垂直挤在同一 x 上 */
  const cap = layout.place({ id: "cap-1", kind: "gift", region: 1, x: 405, half: 9, seed: 5 });
  if (cap.ok) assert.ok(!sameSurface.some((p) => overlaps(cap.x - 9 - 8, cap.x + 9 + 8, p.x - p.half, p.x + p.half)), "同 pane 的 x 区间不重叠");
});

test("F4b/G03 胶囊只做稀疏点缀：每 56px 平顶至多一件、间隔 ≥24px", () => {
  const { layout } = decorHarness();
  const sparseLimit = (flat) => Math.max(0, Math.floor(flat / 56));
  [[1, 58], [2, 118], [3, 88]].forEach(([region, flat]) => {
    let ok = 0;
    for (let i = 0; i < 12; i++) {
      const x = [376, 536, 776][region - 1] + ((i * 17) % flat);
      if (layout.place({ id: `c${region}-${i}`, kind: "gift", region, x, half: 9, seed: i }).ok) ok++;
    }
    assert.equal(ok, sparseLimit(flat), `胶囊 ${region}（平顶 ${flat}px）接受 ${sparseLimit(flat)} 件`);
  });
  assert.equal(layout.place({ id: "c-small", kind: "gift", region: 1, x: 405, half: 9 }).ok, false, "已达稀疏上限后延迟");
});

test("F4c/G04 稳定与保留：同输入同种子同落点；几何微变后旧位置保留；删除即释放", () => {
  const { layout } = decorHarness();
  const run = () => { const l = decorHarness().layout; const out = []; for (let i = 0; i < 6; i++) out.push(l.place({ id: "t" + i, kind: "gift", region: 0, x: 340 + i * 5, half: 9, seed: 7 })); return out.map((r) => r.ok ? Math.round(r.x * 100) / 100 : r.reason); };
  assert.deepEqual(run(), run(), "同种子同落点");
  const first = layout.place({ id: "keep", kind: "gift", region: 0, x: 330, half: 9, seed: 3 });
  layout.setSurfaces([{ region: 0, role: "composer", kind: "ledge", paneKey: "a", x0: 300, x1: 1304, spanL: 309, spanR: 1295, blocked: [{ x: 360, width: 90 }] }]);
  assert.equal(layout.get("keep").x, first.x, "几何微变后旧位置保留");
  layout.remove("keep");
  assert.equal(layout.get("keep"), null, "删除即释放");
  const again = layout.place({ id: "keep2", kind: "gift", region: 0, x: first.x, half: 9, seed: 3 });
  assert.equal(again.ok, true, "释放出的位置可复用");
});

test("F4d/G04 宽度预算按 pane 合计：严格总预算——任何一类都没有首件豁免，礼物另有子上限，stats 的口径同式", () => {
  const { layout } = decorHarness();
  /* 礼物是环境点缀、最先让位：在总预算之内另有子上限（giftShare＝预算的一半；SnowFX v2.1 R2 真机视觉打磨——
   * 宽面顶沿不再被礼物铺满，中间留出呼吸空间）。 */
  let placed = 0;
  for (let i = 0; i < 600; i++) { const r = layout.place({ id: "g" + i, kind: "gift", region: i % 2 ? 0 : 4, x: 320 + ((i * 53) % 1240), half: 9, seed: 2000 + i }); if (r.ok) placed++; }
  const full = layout.stats(), budget = full.panes.a.available * 0.35;
  assert.ok(placed >= 10, "礼物落下了一批：" + JSON.stringify(full.auto));
  assert.ok(full.auto.gift <= budget * 0.5 + 1e-9 && full.auto.gift >= budget * 0.5 - 18, "礼物的投影停在子上限（预算的一半，差不到一件）：" + JSON.stringify(full.auto));
  const more = layout.place({ id: "g-more", kind: "gift", region: 0, x: 640, half: 9, seed: 9 });
  assert.deepEqual([more.ok, more.reason], [false, "budget"], "礼物到了子上限就延迟（哪怕总预算还有余量）：" + JSON.stringify(more));
  /* 严格总预算（SnowFX v2.1 R2 · D，取代 v2 的「每类第一件豁免」）：600px 的面预算 210px；自动树按成熟宽度预留
   * （模拟里的传法），三棵把预算用到 202px——之后再来什么自动件都只因预算被拒。 */
  const { ctx } = decorHarness(), clean = ctx.zuSnowCreateDecorLayout();
  clean.setSurfaces([{ region: 0, role: "composer", kind: "ledge", paneKey: "a", x0: 0, x1: 600, spanL: 0, spanR: 600, blocked: [] }]);
  const placedTrees = [], reasons = [];
  for (let i = 0; i < 6; i++) { const r = clean.place({ id: "t" + i, kind: "tree", region: 0, x: 40 + i * 56, half: 20, reserveHalf: 20 * 2.26, seed: 5 + i }); if (r.ok) placedTrees.push(r.x); else reasons.push(r.reason); }
  assert.equal(placedTrees.length, 3, "锚区里落得下三棵树，预留的成长宽度已经把预算用到 202px：" + JSON.stringify(clean.stats().auto));
  assert.deepEqual(reasons, ["budget", "budget", "budget"], "预算用满后立件只因预算被拒——没有任何一类有「第一件放得下」的通道：" + JSON.stringify(reasons));
  const man = clean.place({ id: "man", kind: "snowman", region: 0, x: 500, half: 16, seed: 7 });
  assert.deepEqual([man.ok, man.reason], [false, "budget"], "雪人同属总预算：" + JSON.stringify(man));
  const dot = clean.place({ id: "dot", kind: "gift", region: 0, x: 800, half: 9, seed: 8 });
  assert.deepEqual([dot.ok, dot.reason], [false, "budget"], "礼物也放不下：" + JSON.stringify(dot));
  const full2 = clean.stats();
  assert.ok(full2.auto.ratio <= 0.35 + 1e-9 && full2.auto.maxPaneRatio <= 0.35 + 1e-9, "严格 ≤35%：" + JSON.stringify(full2.auto));
  assert.equal(full2.user.count, 0);
  const mine = clean.place({ id: "mine", kind: "gift", region: 0, x: 500, half: 9, user: true });
  assert.equal(mine.ok, true, "预算满了用户摆件照放");
  /* 分 pane 口径同式（decorHarness 的 pane a） */
  const after = layout.stats();
  assert.ok(Math.abs(after.auto.ratio - (after.auto.width / after.auto.available)) < 1e-9, "ratio＝合计／可用宽");
  assert.ok(Math.abs(after.panes.a.ratio - (after.panes.a.gift + after.panes.a.standing) / after.panes.a.available) < 1e-9, "分 pane 口径同式");
});

test("F4e/G03 窄面上的树仍贴锚侧：锚区放不下整棵树时不退到整条面随便选", () => {
  const { ctx } = decorHarness(), layout = ctx.zuSnowCreateDecorLayout();
  /* SnowFX v2.1 R2（严格总预算）：48px 的树要放得进 35% 预算，面宽至少 138px——取 150px（旧夹具 120px 靠首件豁免落下）。 */
  layout.setSurfaces([{ region: 0, role: "composer", kind: "ledge", paneKey: "a", x0: 0, x1: 150, spanL: 0, spanR: 150, blocked: [] }]);
  const xs = [];
  for (let i = 0; i < 6; i++) { const r = layout.place({ id: "t" + i, kind: "tree", region: 0, x: 20 + i * 15, half: 24, seed: 90 + i }); if (r.ok) xs.push(r.x); }
  assert.ok(xs.length >= 1, "窄面至少容得下一棵树");
  for (const x of xs) assert.ok(x - 24 >= -1e-9 && x <= 24 * 2.4 + 1e-9, "落点离左缘不超过 1.2 个树宽：" + x);
  assert.ok(xs.every((x) => x < 75), "不落到面的右半边");
  /* 锚区放得下时：请求点在右锚区就锚右（1.3.2 后段：锚侧按请求点定，不再恒左）；中段请求按 pane 哈希二选一 */
  const wide = ctx.zuSnowCreateDecorLayout();
  wide.setSurfaces([{ region: 0, role: "composer", kind: "ledge", paneKey: "a", x0: 0, x1: 400, spanL: 0, spanR: 400, blocked: [] }]);
  const r = wide.place({ id: "w", kind: "tree", region: 0, x: 300, half: 20, seed: 1 });
  assert.ok(r.ok && r.x >= 400 * 0.7 + 20 - 1e-9, "宽面：请求落在右锚区就锚右（树站右侧空地）：" + JSON.stringify(r));
  const rl = wide.place({ id: "wl", kind: "tree", region: 0, x: 40, half: 20, seed: 2 });
  assert.ok(rl.ok && rl.x <= 400 * 0.3 - 20 + 1e-9, "请求落在左锚区就锚左：" + JSON.stringify(rl));
});

test("F4f/G01 用户摆件所在的面消失：只在同一个 pane 里重锚（x 夹进新面），不跨 pane；本 pane 没有面了才释放", () => {
  const { ctx } = decorHarness(), layout = ctx.zuSnowCreateDecorLayout();
  layout.setSurfaces([
    { region: 7, role: "ground", kind: "floor", paneKey: "b", x0: 0, x1: 1600, spanL: 6, spanR: 1594, blocked: [] },
    { region: 0, role: "composer", kind: "ledge", paneKey: "a", x0: 300, x1: 1300, spanL: 309, spanR: 1291, blocked: [] },
    { region: 4, role: "ground", kind: "floor", paneKey: "a", x0: 0, x1: 1600, spanL: 6, spanR: 1594, blocked: [] }
  ]);
  assert.equal(layout.place({ id: "tree.mine", kind: "tree", region: 0, x: 1200, half: 12, user: true }).ok, true);
  assert.equal(layout.place({ id: "gift.auto", kind: "gift", region: 0, x: 600, half: 9, seed: 3 }).ok, true);
  /* pane a 的 composer 面消失：pane b 的面在列表里排第一，也不能把用户摆件挪过去 */
  layout.setSurfaces([
    { region: 7, role: "ground", kind: "floor", paneKey: "b", x0: 0, x1: 1600, spanL: 6, spanR: 1594, blocked: [] },
    { region: 4, role: "ground", kind: "floor", paneKey: "a", x0: 0, x1: 1000, spanL: 6, spanR: 994, blocked: [] }
  ]);
  const moved = layout.get("tree.mine");
  assert.deepEqual([moved.region, moved.user], [4, true], "重锚到同 pane 的现存面");
  assert.equal(moved.x, 994 - 12, "x 夹进新面的支撑区间（原 1200 超出新面右缘 994 → 982）");
  assert.equal(layout.get("gift.auto"), null, "自动装饰随面消失而释放");
  const st = layout.stats();
  assert.equal(st.panes.b.gift + st.panes.b.standing, 0, "pane b 的预算没有被 pane a 的摆件占用");
  assert.ok(Object.keys(st.panes).indexOf("b") === 0, "pane b 仍是列表里的第一个面（前提成立）");
  /* 再把 pane a 的面全部拿掉：用户摆件释放 */
  layout.setSurfaces([{ region: 7, role: "ground", kind: "floor", paneKey: "b", x0: 0, x1: 1600, spanL: 6, spanR: 1594, blocked: [] }]);
  assert.equal(layout.get("tree.mine"), null, "本 pane 没有面了：释放");
});

test("G03 自动树 id 带槽位名：地面面出现／消失让每面的树数在 1↔2 之间变化时，同一条边的树 id 不变（成长与挂着的礼物得以按 id 找回）", () => {
  const { zuSnowCreateSimulation } = physics();
  const ledge = { id: "ledge", epoch: 1, kind: "ledge", x0: 0, x1: 400, top: 100, baseY: 140, legal: true }, floor = { id: "floor", epoch: 1, kind: "floor", x0: 0, x1: 400, top: 0, baseY: 200, legal: true };
  const sim = zuSnowCreateSimulation({ width: 400, height: 200, maxDepth: 24, surfaces: [ledge, floor] });
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  assert.equal(sim.configureTrees({ enabled: true, placement: "both", gifts: true }), true);
  assert.deepEqual(sim.snapshot().trees.map((t) => t.id).sort(), ["tree.floor.inner", "tree.floor.innerR", "tree.ledge.inner"], "两类面各一棵＋地面右空地再一棵（1.3.2 后段：地面两侧都种）：id＝面 id＋槽位名（贴边／靠内／右靠内），不带会变的序号");
  assert.equal(sim.setGeometry([ledge], { width: 400, height: 200 }, null), true);
  const after = sim.snapshot().trees.map((t) => t.id).sort();
  assert.deepEqual(after, ["tree.ledge.edge", "tree.ledge.inner"], "地面面消失后：原来那棵靠内的树 id 不变，多出的一棵贴边树有自己的槽位名");
  assert.equal(sim.setGeometry([ledge, floor], { width: 400, height: 200 }, null), true);
  assert.deepEqual(sim.snapshot().trees.map((t) => t.id).sort(), ["tree.floor.inner", "tree.floor.innerR", "tree.ledge.inner"], "地面面回来：又回到原来的三棵");
});

test("G03b 地面两侧空地各种一棵树（1.3.2 后段，用户：雪人／树只在左侧）：左空地一棵在卡片左侧、右空地一棵在卡片右侧", () => {
  const { zuSnowCreateSimulation } = physics();
  const floor = { id: "floor", epoch: 1, kind: "floor", role: "ground", x0: 0, x1: 1000, top: 0, baseY: 200, legal: true,
    occluders: [{ role: "composer", x: 350, y: 150, width: 300, height: 50 }] };
  const sim = zuSnowCreateSimulation({ width: 1000, height: 200, maxDepth: 24, surfaces: [floor] });
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  assert.equal(sim.configureTrees({ enabled: true, placement: "both", gifts: true }), true);
  const trees = sim.snapshot().trees;
  const left = trees.filter((t) => t.x < 350), right = trees.filter((t) => t.x > 650);
  assert.ok(trees.length === 2 || trees.length === 3, "地面两到三棵（只有地面一类面时原有 edge＋inner 两棵都在左空地）：" + trees.map((t) => t.id + "@" + t.x.toFixed(0)).join(" "));
  assert.ok(left.length >= 1 && right.length === 1, "左右空地都有树：左 " + left.map((t) => t.x.toFixed(0)) + " 右 " + right.map((t) => t.x.toFixed(0)));
});
