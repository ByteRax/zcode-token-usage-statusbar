"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const pack = require("./helpers/theme-pack-load.cjs");
const context = pack.loadFragments(["02-core", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "11-render", "39-snow-display", "43-decor-layout"], { ZU_DEBUG: [], ZU_TOKENS: { color: { "c-danger": { fallback: "#ff5c5c" }, "c-success": { fallback: "#46bf72" }, "c-warning": { fallback: "#ff8a30" }, "c-text-inverse": { fallback: "#000" } },
  scene: { "env-frost": "#bcd8e8", "env-snow-crystal": "#e9f5f9", "env-sun": "#f6b73c", "env-sun-dawn": "#f6d5aa",
    "env-sun-dusk": "#f4b17d", "env-cloud": "#8699ad", "env-cloud-storm": "#455670", "env-rain": "#7aa7d9", "env-leaf": "#8fae7e",
    "env-splash": "#c0e6f5", "env-heat": "#e2a23c", "env-heat-glow": "#ffc47c", "env-ripple": "#a8d6e6", "env-sun-dawn": "#f6d5aa" } } });
function fixture(extra = {}) {
  const frames = new Map(), clips = [], shapes = [], paints = [], arcs = [], strokes = [], transforms = [], root = { children: [], appendChild(node) { this.children.push(node); node.parent = this; } };
  let next = 0, draws = 0, advances = 0, parks = 0, current = true, elapsed = 0, depth = 0;
  function target() { const events = new Map(); return { events, addEventListener(type, fn) { events.set(type, fn); }, removeEventListener(type) { events.delete(type); } }; }
  const ctx = { setTransform() {}, clearRect() { draws++; }, save() { depth++; }, beginPath() {}, rect(...args) { clips.push(args); }, clip() {},
    moveTo() {}, lineTo() {}, closePath() {}, fill() { paints.push(this.fillStyle); }, stroke() { strokes.push([this.strokeStyle, this.globalAlpha]); }, arc(...args) { arcs.push([this.fillStyle, this.globalAlpha, ...args]); },
    fillRect(...args) { paints.push(this.fillStyle); shapes.push([this.fillStyle, ...args]); },
    translate(...args) { transforms.push(["translate", ...args]); }, scale(...args) { transforms.push(["scale", ...args]); },
    quadraticCurveTo() {}, roundRect(...args) { paints.push(this.fillStyle); shapes.push([this.fillStyle, ...args]); },
    ellipse(...args) { paints.push(this.fillStyle); arcs.push([this.fillStyle, this.globalAlpha, ...args]); }, rotate() {},
    restore() { if (!depth) throw new Error("unbalanced canvas restore"); depth--; } };
  const document = Object.assign(target(), { visibilityState: "visible", hasFocus: () => true, createElement() { return { style: {}, setAttribute() {}, getContext: () => ctx,
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(item => item !== this); } }; } });
  const win = Object.assign(target(), { devicePixelRatio: 3, requestAnimationFrame(fn) { frames.set(++next, fn); return next; }, cancelAnimationFrame(id) { frames.delete(id); } });
  const simulation = { snapshot: () => ({ piles: [], flakes: [], balls: [], snowmen: [] }), advance() { advances++; }, park() { parks++; } };
  const scope = context.zuThemeResourceScope();
  const renderer = context.zuThemeCreateRenderer({ root, document, window: win, simulation, scope, quality: "adaptive",
    now: () => elapsed, isCurrent: () => current, ...extra });
  const host = { visible: true, focused: true, appearance: "dark", busy: false, reduceMotion: false,
    viewport: { width: 2000, height: 1200 }, surfaces: [{ rect: { x: 20, y: 30, width: 400, height: 200 } }] };
  function tick(time) { const [id, fn] = frames.entries().next().value; frames.delete(id); fn(time); }
  return { renderer, host, root, scope, frames, clips, shapes, paints, arcs, strokes, transforms, tick, document, win, get draws() { return draws; }, get advances() { return advances; }, get depth() { return depth; },
    get parks() { return parks; }, setCurrent(value) { current = value; }, setElapsed(value) { elapsed = value; } };
}

test("sparkle flakes draw six arms with V-chevrons while distant snow stays a soft dot", () => {
  for (const light of [true, false]) {
    const moves = [], lines = [], arcs = [];
    const ctx = { beginPath() {}, moveTo(x, y) { moves.push([x, y]); }, lineTo(x, y) { lines.push([x, y]); },
      closePath() {}, fill() {}, stroke() { }, arc(x, y, radius) { arcs.push([x, y, radius, this.globalAlpha, this.fillStyle]); } };
    const flakes = [
      { layer: 0, x: 10, y: 10, radius: 2, visualRadius: 4, sparkle: false },
      { layer: 2, x: 40, y: 10, radius: 6, visualRadius: 20, sparkle: true }
    ];
    context.zuThemePaintSnow(ctx, { piles: [], flakes, viewport: { height: 100 } }, light);
    /* Six arms plus two chevrons per arm: 1 + 6*5 = 31 segments from the
     * sparkle centre, and 6 of them are the long primary arms. */
    /* Every arm contributes 5 moveTo calls (1 primary + 4 chevron halves). */
    assert.ok(moves.length >= 30, "sparkle drew " + moves.length + " moveTo calls");
    assert.ok(lines.length >= 30, "sparkle drew " + lines.length + " lineTo calls");
    /* The far dot is small and round; the sparkle has a golden glow and a
     * near-white core, so at least two arcs exist. */
    assert.ok(arcs.length >= 3);
    /* SnowFX 5.0 审查渲染路：Canvas2D 近层绘制半径与放大 diam 同步（layer 2：size=min(13, r×1.15)，
     * 与 GPU 的 diam×1.15/min26 同比例——本例 visualRadius 20 → 13）；glow=0.34×、core=0.054×。 */
    const spSize = Math.min(13, 20 * 1.15);
    assert.ok(arcs.some(a => a[2] >= spSize * 0.30 && a[2] <= spSize * 0.36), "golden glow radius");
    assert.ok(arcs.some(a => a[2] >= spSize * 0.050 && a[2] <= spSize * 0.058), "core radius");
    assert.ok(arcs.every(a => Number.isFinite(a[3]) && a[3] > 0));
  }
});

test("library thumbnail draws deterministic static snow without window, scheduler or storage", () => {
  function draw() {
    const f = fixture(), canvas = f.document.createElement("canvas");
    canvas.width = 480; canvas.height = 192;
    context.zuThemePaintSnowThumbnail(canvas);
    assert.equal(f.draws, 1); assert.ok(f.arcs.length >= 24);
    assert.ok(new Set(f.arcs.map(arc => arc[1])).size >= 3);
    assert.equal(f.frames.size, 0); assert.equal(f.root.children.length, 0);
    return f.arcs;
  }
  assert.deepEqual(draw(), draw());
});

test("renderer clips to approved regions, respects pixel budget and tears down its only frame", () => {
  const f = fixture();
  assert.equal(f.renderer.mount(f.host), true);
  assert.equal(f.root.children.length, 1);
  assert.ok(f.root.children[0].width * f.root.children[0].height <= 8000000);
  assert.match(f.root.children[0].style.cssText, /pointer-events:none/);
  assert.ok(!/app-region\s*:\s*no-drag/.test(f.root.children[0].style.cssText), "全屏主题画布不得声明 no-drag（会禁用宿主窗口标题栏拖拽）");
  assert.equal(f.frames.size, 1);
  f.tick(0); f.tick(10); f.tick(40);
  assert.equal(f.draws, 2);
  assert.equal(f.advances, 1);
  const saved = f.renderer.diagnostics();
  assert.equal(saved.frames, 2); assert.equal(saved.regions, 1); assert.equal(saved.active, true);
  assert.equal(saved.pixels, f.root.children[0].width * f.root.children[0].height);
  assert.deepEqual(f.clips[0], [20, 30, 400, 200]);
  f.scope.close(); f.scope.close();
  assert.equal(f.renderer.diagnostics().active, false); assert.equal(f.renderer.diagnostics().pixels, saved.pixels);
  assert.equal(f.frames.size, 0);
  assert.equal(f.root.children.length, 0);
  assert.equal(f.parks, 1);
  assert.equal(f.document.events.size, 0);
  assert.equal(f.win.events.size, 0);
});

test("retina and fractional DPR obey the two-times and pixel ceilings across remounts and reject a seventeenth region", () => {
  for (const ratio of [1, 1.25, 2, 3, 4]) {
    const f = fixture(); f.win.devicePixelRatio = ratio;
    f.host.viewport = { width: 640, height: 360 };
    assert.ok(f.renderer.mount(f.host));
    const canvas = f.root.children[0];
    assert.equal(canvas.width, 640 * Math.min(2, ratio)); assert.equal(canvas.height, 360 * Math.min(2, ratio));
    f.tick(0); f.tick(50); assert.equal(f.root.children[0], canvas);
    f.scope.close(); assert.equal(f.frames.size + f.root.children.length, 0);
  }
  const overflow = fixture(); overflow.host.surfaces = Array(17).fill(overflow.host.surfaces[0]);
  assert.equal(overflow.renderer.mount(overflow.host), false); assert.equal(overflow.root.children.length, 0);
});

test("60 and 120 Hz clocks respect idle and work limits without replacing the 4K canvas", () => {
  for (const refresh of [60, 120]) for (const busy of [false, true]) {
    const sample = fixture(), limit = busy ? 15 : 30;
    sample.host.busy = busy;
    sample.host.viewport = { width: 3840, height: 2160 };
    sample.host.surfaces = Array.from({ length: 4 }, (_, index) => ({ rect: { x: index * 960, y: 0, width: 960, height: 2160 } }));
    assert.ok(sample.renderer.mount(sample.host));
    const canvas = sample.root.children[0];
    assert.ok(canvas.width * canvas.height <= 8000000);
    let last = -Infinity;
    for (let frame = 0; frame < refresh * 10; frame++) {
      const time = frame * 1000 / refresh, before = sample.draws;
      sample.tick(time);
      if (sample.draws > before) { assert.ok(time - last >= 1000 / limit - 1e-6); last = time; }
      assert.equal(sample.frames.size, 1); assert.equal(sample.root.children[0], canvas);
    }
    assert.ok(sample.draws <= limit * 10 && sample.draws >= limit * 6);
    sample.scope.close(); assert.equal(sample.frames.size, 0);
  }
});

test("festive drawing failure is isolated once while snow and other decorations continue", () => {
  let attempts = 0;
  const simulation = { advance() {}, park() {}, snapshot: () => ({ flakes: [{ x: 40, y: 45, radius: 2, layer: 0 }],
    balls: [], piles: [], snowmen: [], trees: [{ region: 0, get x() { attempts++; throw Error("tree fault"); } }],
    gifts: [{ x: 55, y: 70 }] }) };
  const sample = fixture({ simulation });
  assert.ok(sample.renderer.mount(sample.host));
  for (const time of [0, 40, 80]) sample.tick(time);
  assert.equal(attempts, 1); assert.equal(sample.depth, 0);
  /* 雪晶照常；礼物模块不受树故障影响：每帧 2 个波点 r1.4 + 2 个蝴蝶结环 rx3.25，3 帧共 6 + 6。 */
  assert.equal(sample.arcs.filter(a => a[4] === 1.4).length, 6);
  assert.equal(sample.arcs.filter(a => a[4] === 3.25).length, 6);
  assert.equal(sample.renderer.diagnostics().failedModules.join(), "trees");
  assert.equal(sample.frames.size, 1); sample.scope.close(); assert.equal(sample.frames.size, 0);
});

test("plow stays seated on its own support baseline instead of hovering over an upper capsule", () => {
  const plow = { region: 0, x: 50, style: "ice" };
  const f = fixture({ simulation: { snapshot: () => ({ piles: [], flakes: [], balls: [], snowmen: [], plow }), park() {}, advance() {} } });
  /* Under the unified geometry contract, the capsule is an independent surface; the composer plow
   * stays anchored to its own baseline (y = 230) instead of climbing into mid-air 58px before a capsule. */
  assert.ok(f.renderer.mount(f.host));
  const ys = [50, 117, 126, 190, 308, 317, 360].map((x,i) => {
    plow.x = x; f.tick(i * 50); return f.transforms.at(-2)[2];
  });
  assert.deepEqual(ys, [230, 230, 230, 230, 230, 230, 230]);
  f.scope.close();
});

test("four plow styles draw distinct bodies inside the existing clipped canvas", () => {
  const colors = [];
  for (const style of ["classic", "christmas", "gingerbread", "ice"]) {
    const simulation = { snapshot: () => ({ piles: [], flakes: [], balls: [], snowmen: [], plow: { region: 0, x: 100, style }, viewport: { width: 2000, height: 1200 }, surfaces: [{ rect: { x: 20, y: 30, width: 400, height: 200 } }], appearance: "dark", reduceMotion: true, busy: false }), park() {} };
    const f = fixture({ simulation }); f.host.reduceMotion = true;
    assert.equal(f.renderer.mount(f.host), true);
    colors.push(f.paints.slice(-3).join("|"));
    assert.ok(f.paints.length >= 4);
    assert.equal(f.depth, 0);
    assert.deepEqual(f.clips[0], [20, 30, 400, 200]);
    f.scope.close();
  }
  assert.equal(new Set(colors).size, 4);
});

test("plow adapts its shape to narrow regions and stays within their edges", () => {
  const simulation = { snapshot: () => ({ piles: [], flakes: [], balls: [], snowmen: [], plow: { region: 0, x: 20, style: "classic" } }), park() {} };
  const f = fixture({ simulation }); f.host.reduceMotion = true; f.host.surfaces = [{ rect: { x: 20, y: 30, width: 400, height: 200 } }];
  f.host.surfaces[0].rect = { x: 20, y: 30, width: 16, height: 10 };
  assert.equal(f.renderer.mount(f.host), true);
  const translate = f.transforms.find(item => item[0] === "translate"), scale = f.transforms.find(item => item[0] === "scale");
  /* Horizontal scale is signed (the shovel texture faces left natively, so dir=+1 mirrors it);
   * the body footprint must still use its magnitude and stay inside the narrow region. */
  const sx = Math.abs(scale[1]);
  assert.ok(sx > 0 && sx <= 10 / 42);
  assert.ok(translate[1] - 40 * sx >= 20 - 1e-9);
  assert.ok(translate[1] + 36 * sx <= 36 + 1e-9);
  f.scope.close();
});

test("the breathing Christmas garland strand has been removed from every renderer", () => {
  /* 用户明确要求移除彩灯串：Canvas2D 与 Pixi 两条渲染路径都不得再创建灯串、灯泡或辉光。 */
  const rendererSource = pack.fragmentSource("11-render.js");
  const sceneSource = pack.fragmentSource("42-scene.js");
  assert.equal(/function drawGarland|garlandBulbs\.push|GARLAND_PALETTES/.test(rendererSource + sceneSource), false);
  const configSource = pack.fragmentSource("01-config.js");
  assert.equal(/garland|twinkle/.test(configSource), false, "garland settings no longer exist in the config contract");
  /* The generic gate must not advertise garland either: the registry rejects unknown
   * capabilities as a whole ("unsupported_capability"), which would disable the whole theme. */
  const gateText = pack.gateSource();
  const capList = gateText.match(/capabilities:\s*\[([^\]]*)\]/);
  assert.ok(capList, "gate capability list must stay discoverable");
  assert.equal(/garland/.test(capList[1]), false, "gate no longer advertises the removed garland capability");
  /* 两条渲染路径都不再接受 garland 配置：即使外部传入 enabled:true 也不画灯串。 */
  const legacy = fixture({ garland: { enabled: true, palette: "classic", twinkle: 1 } });
  legacy.host.reduceMotion = true;
  legacy.host.surfaces = [{ rect: { x: 0, y: 0, width: 800, height: 200 } }];
  assert.equal(legacy.renderer.mount(legacy.host), true);
  assert.equal(legacy.arcs.filter(a => a[4] > 9).length, 0, "no 22px additive bulb glow may be drawn");
  legacy.scope.close();
});

test("trees and gifts use the same clipped canvas and preserve canvas state", () => {
  const simulation = { snapshot: () => ({ piles: [], flakes: [], balls: [], snowmen: [],
    trees: [{ region: 0, x: 100, baseY: 200, growth: 3 }], gifts: [{ region: 0, x: 110, y: 195 }] }), park() {} };
  const f = fixture({ simulation }); f.host.reduceMotion = true; f.host.surfaces = [{ rect: { x: 20, y: 30, width: 400, height: 200 } }];
  assert.equal(f.renderer.mount(f.host), true);
  assert.ok(f.paints.includes("#8fae7e"));
  assert.ok(f.paints.includes("#ff5c5c"));
  assert.deepEqual(f.clips[0], [20, 30, 400, 200]);
  assert.equal(f.depth, 0);
  assert.equal(f.frames.size, 0);
  f.scope.close();
});

test("sleigh draws 2 reindeer, or 4 reindeer plus Santa, inside the existing canvas", () => {
  const arcCounts = [];
  // 每匹驯鹿一个 67×34 身体：ellipse 记录为 [fillStyle, alpha, x, y, rx(33.5), ry…]
  const bodyCounts = [];
  // 圣诞老人脸 r10.5 仅在 withSanta 出现（circle 记录为 [fillStyle, alpha, x, y, r]）
  const faceCounts = [], strokeCounts = [];
  for (const santa of [false, true]) {
    const simulation = { snapshot: () => ({ piles: [], flakes: [], balls: [], snowmen: [],
      sleigh: { region: 0, x: 100, y: 42, santa } }), park() {} };
    const f = fixture({ simulation }); f.host.reduceMotion = true; f.host.surfaces = [{ rect: { x: 20, y: 30, width: 400, height: 200 } }];
    assert.equal(f.renderer.mount(f.host), true);
    arcCounts.push(f.arcs.length);
    bodyCounts.push(f.arcs.filter((arc) => arc[4] === 33.5 && arc[5] === 17).length);
    faceCounts.push(f.arcs.filter((arc) => arc[4] === 10.5).length);
    strokeCounts.push(f.strokes.length);
    assert.equal(f.root.children.length, 1);
    assert.equal(f.depth, 0);
    assert.deepEqual(f.clips[0], [20, 30, 400, 200]);
    f.scope.close();
  }
  assert.deepEqual(bodyCounts, [2, 4]);
  // 只有圣诞老人场景有脸
  assert.deepEqual(faceCounts, [0, 1]);
  // 缰绳（1 条合并路径）+ 滑板 = 2 次描边，与 Santa 无关
  assert.deepEqual(strokeCounts, [2, 2]);
  assert.ok(arcCounts[1] > arcCounts[0], "Santa 场景部件更多");
});

test("meteor draws glow tail, bright core, head star flare and fading dust on the clipped canvas without an extra loop", () => {
  const simulation = { snapshot: () => ({ piles: [], flakes: [], balls: [], snowmen: [], meteors: [{ region: 0, x: 100, y: 50, age: 0.75 }] }), park() {} };
  const f = fixture({ simulation }); f.host.reduceMotion = true; f.host.surfaces = [{ rect: { x: 20, y: 30, width: 400, height: 200 } }];
  assert.equal(f.renderer.mount(f.host), true);
  /* SnowTale：外层辉光尾 α0.72、内层核尾 α0.92、流星头四角星芒 α0.85（e1e688a1 起 GPU 与 Canvas2D 都画，此前本用例没跟上一直红）；
   * age 0.75 已进入 0.45s→1.05s 淡出，系数 0.5。 */
  assert.equal(f.strokes.length, 3);
  assert.ok(Math.abs(f.strokes[0][1] - 0.36) < 1e-9 && Math.abs(f.strokes[1][1] - 0.46) < 1e-9 && Math.abs(f.strokes[2][1] - 0.425) < 1e-9);
  assert.equal(f.strokes[2][0], "#fffadb", "星芒颜色与 GPU 的 0xfffadb 同值");
  assert.equal(f.arcs.filter(a => a[4] === 4.2).length, 1); // 流星头 r4.2
  assert.equal(f.arcs.filter(a => a[1] < 0.95 && a[4] < 2.8).length, 8); // 0.75s 时仍存活的尘埃：k=4…11
  assert.deepEqual(f.clips[0], [20, 30, 400, 200]);
  assert.equal(f.frames.size, 0);
  f.scope.close();
});

test("pagehide synchronously removes the canvas and pending frame while unfocused windows keep playing", () => {
  const f = fixture();
  assert.equal(f.renderer.mount(f.host), true);
  assert.equal(f.win.events.has("blur"), false, "unfocused windows must keep playing without speed flicker");
  f.win.events.get("pagehide")();
  assert.equal(f.frames.size, 0);
  assert.equal(f.root.children.length, 0);
  assert.equal(f.document.events.size, 0);
});

test("hidden pages suspend (A02-06: pause 保状态) and partial listener failures release renderer resources", () => {
  const hidden = fixture();
  assert.equal(hidden.renderer.mount(hidden.host), true);
  hidden.document.visibilityState = "hidden";
  hidden.document.events.get("visibilitychange")();
  assert.equal(hidden.frames.size, 0, "hidden 停 RAF");
  assert.equal(hidden.root.children.length, 1, "画布保留（suspend 保状态，旧契约为 fault→dispose 移除）");
  assert.ok(hidden.renderer.resume !== undefined && hidden.renderer.suspend !== undefined, "可经 resume 链恢复");
  const failed = fixture();
  failed.win.addEventListener = function (type, fn) { this.events.set(type, fn); throw new Error("registration failed"); };
  assert.equal(failed.renderer.mount(failed.host), false);
  assert.equal(failed.frames.size, 0);
  assert.equal(failed.root.children.length, 0);
  assert.equal(failed.document.events.size, 0);
  assert.equal(failed.win.events.size, 0);
});

test("three slow draws park the renderer and leave only a static frame", () => {
  let time = 0, reason;
  const f = fixture({ now: () => { time += 60; return time; }, onFault: value => { reason = value; } });
  assert.equal(f.renderer.mount(f.host), true);
  f.host.surfaces[0].rect.x = 1000;
  f.tick(0); f.tick(40); f.tick(80);
  assert.equal(reason, "budget_long_frame");
  assert.equal(f.frames.size, 0);
  assert.equal(f.root.children.length, 1);
  assert.deepEqual(f.clips[0], [20, 30, 400, 200]);
  f.scope.close();
  assert.equal(f.root.children.length, 0);
});

test("reduced motion draws once without scheduling and stale generation removes its canvas", () => {
  const staticFixture = fixture();
  staticFixture.host.reduceMotion = true;
  assert.equal(staticFixture.renderer.mount(staticFixture.host), true);
  assert.equal(staticFixture.draws, 1);
  assert.equal(staticFixture.frames.size, 0);
  staticFixture.scope.close();
  const stale = fixture();
  assert.equal(stale.renderer.mount(stale.host), true);
  stale.setCurrent(false); stale.tick(1);
  assert.equal(stale.frames.size, 0);
  assert.equal(stale.root.children.length, 0);
  assert.equal(stale.draws, 0);
});

test("A05-01 baseProfile 积雪顶线：取自与 GPU 共用的显示轮廓（39-snow-display，≤3.5px 采样的 PCHIP 折线，不再直角阶梯；物理 heights 只读）", () => {
  const calls = [];
  const heights = [4, 6, 8, 10, 8, 6, 4];   // 中心峰轮廓
  const binEdges = heights.map((_, i) => [i * 10, i * 10 + 10]);
  const baseProfile = heights.map((_, i) => 100 + (i > 1 && i < 5 ? 6 : 0));   // 圆角台沿基线
  const snapshot = { piles: [{ x0: 0, x1: 70, baseY: 100, binWidth: 10, binEdges, heights, baseProfile }], flakes: [], viewport: { height: 100 } };
  const ctx = { beginPath() {}, moveTo(...a) { calls.push(["m", ...a]); }, lineTo(...a) { calls.push(["l", ...a]); },
    quadraticCurveTo(...a) { calls.push(["q", ...a]); }, closePath() {}, fill() {}, stroke() {},   /* SnowFX v2：顶缘窄亮边多一次描边 */
    createLinearGradient: () => ({ addColorStop() {} }), save() {}, restore() {},
    set globalAlpha(v) { this._alpha = v; }, get globalAlpha() { return this._alpha; } };
  context.zuThemePaintSnow(ctx, snapshot, false);
  /* SnowFX v2：顶线不再自带一套平滑，而是逐点取自共用显示轮廓（GPU 网格画的就是这条折线）。 */
  /* Array.from：vm 上下文里 .map 的结果是跨 realm 数组，deepEqual 会因原型不同而误判。 */
  const nodes = Array.from(context.raxSnowBuildPileSegments(snapshot.piles[0], 48, 1, 1200)[0].points, (p) => p.h > 0.02 ? [p.x, p.base - Math.max(1.8, p.h)] : null).filter(Boolean);
  assert.ok(nodes.length >= 14, `顶线采样 ≥14 个节点（实测 ${nodes.length}；旧实现 7 个直角台阶）`);
  assert.ok(nodes.every((n, i) => i === 0 || (n[0] > nodes[i - 1][0] && n[0] - nodes[i - 1][0] <= 3.5 + 1e-9)), "相邻节点 x 严格递增且间距 ≤3.5px");
  const top = calls.filter((c) => c[0] === "m" || c[0] === "l").slice(0, nodes.length).map((c) => [c[1], c[2]]);
  assert.deepEqual(top, nodes, "Canvas2D 顶线逐点＝共用显示轮廓的节点（与 GPU 同源，顶线差为 0）");
  assert.deepEqual(heights, [4, 6, 8, 10, 8, 6, 4], "物理 heights 只读不写（平滑仅显示层）");
});
