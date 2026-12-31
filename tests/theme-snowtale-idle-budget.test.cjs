"use strict";
/* RaxBox 2.1 W2·A04（02-S2 SnowTale 条）：主动限帧 vs 真实掉帧分账、后台恢复重置计时窗口、
 * 不可见飞屑不入批与雪堆零重复上传、几何抖动不清雪堆。独占测试：假时钟＋既有性能夹具
 * （snowfx-scene-fixture／theme-pack-load），不改任何共享夹具。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const pack = require("./helpers/theme-pack-load.cjs");
const fx = require("./helpers/snowfx-scene-fixture.cjs");

/* ---------- 44-snow-ladder：外部限帧与真实掉帧分账 ---------- */
function ladderApi() {
  const sb = {};
  vm.createContext(sb);
  vm.runInContext(pack.fragmentSource("44-snow-ladder"), sb, { filename: "44-snow-ladder.js" });
  return { api: sb.raxCreateSnowLadder, tiers: sb.RAX_SNOW_LADDER_TIERS };
}
/* 稳定 30Hz 交付（外部限帧的形状：每帧间隔都 ≈2×预算）。 */
function feedBlocks(ladder, blocks, interval, cost, start) {
  let t = start.value;
  for (let b = 0; b < blocks; b++) {
    for (let f = 0; f < Math.round(1000 / interval) + 1; f++) { t += interval; ladder.observe(t, interval, cost); }
  }
  start.value = t;
}
/* 乱帧一秒（真实掉帧的形状：长短交替 16.7/50、不成节奏——弹层／流式重排的帧型）。 */
function jitterFrame(f) { return f % 2 ? 50 : 1000 / 60; }
function feedJitterBlock(ladder, start) {
  let t = start.value;
  for (let f = 0; f < 31; f++) { t += jitterFrame(f); ladder.observe(t, jitterFrame(f), 2); }
  start.value = t;
}
/* 逐帧喂到 overBlocks 达到 target（块边界对齐：跨过 1000ms 即闭合一块）。 */
function feedUntilOver(ladder, target, start) {
  let guard = 0;
  while (ladder.block().overBlocks < target && guard++ < 400) {
    start.value += jitterFrame(guard);
    ladder.observe(start.value, jitterFrame(guard), 2);
  }
  return guard;
}

test("W2-A04 外部限帧不降档：宿主 30Hz 整拍交付、场景自身很轻，40 秒不降一档", () => {
  const { api } = ladderApi();
  const ladder = api({ budgetMs: 1000 / 60 });
  const start = { value: 0 };
  feedBlocks(ladder, 40, 1000 / 30, 2, start);
  assert.equal(ladder.level, 0, "外部限帧（在拍）不是降档证据");
  assert.equal(ladder.tier, "full");
  const blk = ladder.block();
  assert.ok(blk.pacedRatio > 0.9, "整块均匀长帧判为外部限帧块：" + blk.pacedRatio.toFixed(2));
  assert.equal(blk.droppedRatio, 0, "在拍长帧全额豁免，零 dropped（r2 按块判定）");
  assert.equal(blk.overBlocks, 0, "没有任何超预算块");
});

test("W2-A04 真实掉帧才降档：乱帧 3 秒降一档，15 秒干净帧恢复；外部限帧期间证据不凑数", () => {
  const { api } = ladderApi();
  const ladder = api({ budgetMs: 1000 / 60 });
  const start = { value: 0 };
  feedJitterBlock(ladder, start); feedJitterBlock(ladder, start); feedJitterBlock(ladder, start);
  assert.equal(ladder.level, 1, "乱帧（不成节奏）连续 3 秒 → 降一档");
  assert.equal(ladder.reason, "budget_over_3s");
  feedBlocks(ladder, 3, 1000 / 30, 2, start);   /* 之后外部限帧 3 秒：在拍帧不凑超预算证据 */
  assert.equal(ladder.level, 1, "外部限帧块是中性块：既不降也不给恢复凑数");
  assert.equal(ladder.block().overBlocks, 0, "零超预算证据");
  assert.equal(ladder.block().underBlocks, 0, "外部限帧块也不充当恢复证据（r2 按块判定，整块中性）");
  /* 恢复窗口 15 秒不变：第一块混着乱帧尾（过渡块，不算恢复证据），其后第 15 个干净块回升 */
  for (let block = 1; block <= 15; block++) { feedBlocks(ladder, 1, 1000 / 60, 2, start); assert.equal(ladder.level, 1, "第 " + block + " 个干净块：尚未回升"); }
  feedBlocks(ladder, 1, 1000 / 60, 2, start);
  assert.equal(ladder.level, 0, "过渡块之后第 15 个干净块回升一档（恢复窗口语义不变）");
});

test("W2-A04 在拍而场景真过载仍降档：外部节奏不豁免场景自身的重", () => {
  const { api } = ladderApi();
  const ladder = api({ budgetMs: 1000 / 60 });
  const start = { value: 0 };
  feedBlocks(ladder, 3, 1000 / 30, 11, start);   /* 稳定 30Hz、耗时 p95=11ms > 25% 预算 */
  assert.equal(ladder.level, 1, "连慢节奏都画不动＝真过载，照旧算超预算证据");
  feedBlocks(ladder, 6, 1000 / 30, 11, start);
  assert.equal(ladder.level, 3, "每 3 秒一档的既有语义不回退");
});

test("W2-A04 r2 混合块照旧计 dropped：5 长帧＋50 正常帧的流式形态，droppedRatio＝长帧占比", () => {
  const { api } = ladderApi();
  const ladder = api({ budgetMs: 1000 / 60 });
  const now = { value: 0 };
  /* 喂法与 theme-snowfx-shape 的 feedMixed 同型：末帧钉在 start+1000，块边界落在帧上；先干净三秒＋过渡一秒，之后每块正好目标形态 */
  function feedMixed(long, short, cost) {
    const start = now.value, L = 1000 / 30, S = 1000 / 60;
    let prev = start, offset = 0;
    const emit = (at) => { now.value = at; ladder.observe(now.value, at - prev, cost); prev = at; };
    for (let i = 0; i < long; i++) { offset += L; emit(start + offset); }
    for (let i = 0; i < short - 1; i++) { offset += S; emit(start + offset); }
    emit(start + 1000);
  }
  for (let k = 0; k < 3; k++) feedMixed(0, 60, 0.4);   /* 干净秒＝60×16.7 整一秒 */
  feedMixed(5, 50, 0.4);   /* 过渡块 */
  assert.deepEqual([ladder.block().overBlocks, ladder.block().underBlocks, ladder.level], [0, 0, 0], "干净三秒＋过渡一秒：无连续计数");
  feedMixed(5, 50, 0.4);
  const blk = ladder.block();
  assert.equal(blk.frames, 55, "一块正好 55 帧");
  assert.ok(Math.abs(blk.droppedRatio - 5 / 55) < 1e-9, "混合块长帧全额计 dropped：" + blk.droppedRatio.toFixed(4));
  assert.equal(blk.pacedRatio, 0, "混合块不判外部限帧");
  assert.equal(blk.overBlocks, 0, "场景 0.4ms：9% 掉帧不算超预算（既有放宽保留）");
  /* 场景自身重（6ms > 25% 预算）：同样形态照旧 3 秒降一档（弱机保护不回退） */
  const heavy = api({ budgetMs: 1000 / 60 });
  const now2 = { value: 0 };
  function feedMixedHeavy(long, short, cost) {
    const start = now2.value, L = 1000 / 30, S = 1000 / 60;
    let prev = start, offset = 0;
    const emit = (at) => { now2.value = at; heavy.observe(now2.value, at - prev, cost); prev = at; };
    for (let i = 0; i < long; i++) { offset += L; emit(start + offset); }
    for (let i = 0; i < short - 1; i++) { offset += S; emit(start + offset); }
    emit(start + 1000);
  }
  for (let k = 0; k < 3; k++) feedMixedHeavy(0, 60, 6);   /* 干净秒＝60×16.7 整一秒 */
  feedMixedHeavy(5, 50, 6);   /* 过渡块（吃掉干净尾的相位，不计入降档三秒） */
  for (let b = 0; b < 3; b++) feedMixedHeavy(5, 50, 6);
  assert.equal(heavy.level, 1, "轻度掉帧而场景自身重：3 秒降一档");
});

test("W2-A04 r2 恢复期过渡块（外部节奏尾）是中性块：15 秒恢复窗口语义不变", () => {
  const { api } = ladderApi();
  const ladder = api({ budgetMs: 1000 / 60 });
  const start = { value: 0 };
  feedBlocks(ladder, 9, 1000 / 30, 11, start);   /* 外部节奏整拍＋真过载：降到最低档 */
  assert.equal(ladder.level, 3);
  const before = start.value;
  feedBlocks(ladder, 1, 1000 / 60, 8, start);   /* 恢复第一秒：过渡块含上一段的在拍长帧 */
  assert.equal(ladder.block().underBlocks, 0, "过渡块不算恢复证据（旧账清零前后的关键差异）");
  for (let block = 2; block <= 15; block++) feedBlocks(ladder, 1, 1000 / 60, 8, start);
  assert.equal(ladder.level, 3, "过渡块之后 14 个干净秒：尚未回升");
  feedBlocks(ladder, 1, 1000 / 60, 8, start);
  assert.equal(ladder.level, 2, "第 16 块（过渡块之后第 15 个干净秒）回升一档");
  void before;
});

test("W2-A04 resetWindows：后台恢复清空降档／恢复计时窗口，档位与原因保持", () => {
  const { api } = ladderApi();
  const ladder = api({ budgetMs: 1000 / 60 });
  const start = { value: 0 };
  feedUntilOver(ladder, 2, start);
  assert.equal(ladder.block().overBlocks, 2, "两个连续超预算块（还差一秒）");
  ladder.resetWindows();
  assert.deepEqual([ladder.block().overBlocks, ladder.level], [0, 0], "清 streak，档位不动");
  feedJitterBlock(ladder, start); feedJitterBlock(ladder, start);
  assert.equal(ladder.level, 0, "重新数：两块不降");
  feedJitterBlock(ladder, start);
  assert.equal(ladder.level, 1, "满三秒才降");
  ladder.resetWindows();
  assert.equal(ladder.level, 1, "已降的档位不因后台往返翻转");
  const under = api({ budgetMs: 1000 / 60 });
  feedBlocks(under, 10, 1000 / 60, 2, start);
  assert.equal(under.block().underBlocks, 10, "恢复计数进行中");
  under.resetWindows();
  assert.equal(under.block().underBlocks, 0, "恢复窗口同样清零");
  feedBlocks(under, 14, 1000 / 60, 2, start);
  assert.equal(under.level, 0, "清零后 14 块不回升");
  feedBlocks(under, 1, 1000 / 60, 2, start);
  assert.equal(under.level, 0, "本来就满档无可回升");
});

/* ---------- 42-scene：resetLadderWindows 暴露与桥接线 ---------- */
test("W2-A04 场景暴露 resetLadderWindows：超预算 streak 中途清零后不立刻降档；桥在恢复路径上调用", () => {
  const host = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 300, width: 400, height: 40 } }],
    viewport: { width: 400, height: 340 }, snowViewport: { x: 0, y: 0, width: 400, height: 340 }, hardZones: [], readingZones: [] };
  const api = fx.load(fx.SCENE_NAMES, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 1 }, FX: fx.loadFxBatch() });
  const { Pixi, doc } = fx.miniPixi();
  const snap = fx.emptySnapshot({ piles: [] });
  const clock = { value: 0 };
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => snap }, host, now: () => clock.value });
  scene.mount({ app: { renderer: { resolution: 1, gl: null } }, stage });
  assert.equal(typeof scene.resetLadderWindows, "function", "resetLadderWindows 在场景 API 上（桥与测试可达）");
  /* 乱帧喂 2 秒（每轮 31 帧 ≈ 1017ms＝闭合一块）：还差一秒才降档（观察 stats.qualityTier） */
  for (let b = 0; b < 2; b++) for (let f = 0; f < 31; f++) { clock.value += f % 2 ? 50 : 1000 / 60; scene.render(); }
  assert.equal(scene.getStats().qualityTier, 0);
  scene.resetLadderWindows();
  for (let f = 0; f < 31; f++) { clock.value += f % 2 ? 50 : 1000 / 60; scene.render(); }
  assert.equal(scene.getStats().qualityTier, 0, "清窗后再喂 1 秒：不降档（未清窗这里会满 3 秒降一档）");
  for (let f = 0; f < 62; f++) { clock.value += f % 2 ? 50 : 1000 / 60; scene.render(); }
  assert.equal(scene.getStats().qualityTier, 1, "重新满 3 秒仍会降档（窗口语义保留，只是清了旧账）");
  scene.dispose();
  const bridge = pack.fragmentSource("13-engine-bridge.js");
  assert.ok(/function resumeActiveClock[\s\S]{0,400}?resetLadderWindows/.test(bridge), "桥的 resumeActiveClock（visible／focus／contextrestored／揭盖共用）里重置阶梯窗口");
});

/* ---------- Canvas2D：resume 重置慢帧保护窗口（雪量／实体不动） ---------- */
function rendererFixture(snapshotBox) {
  const ctxObj = fx.load(["02-core", "10-snow-physics", "11-render", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche",
    "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "39-snow-display", "43-decor-layout"],
    ["zuThemeCreateRenderer"], { ZU_TOKENS: pack.PACK_TOKENS, PIXI: { Application: class { init() { throw new Error("no webgl"); } } }, FX: null });
  const root = { children: [], appendChild(n) { this.children.push(n); n.parent = this; } };
  let clock = { value: 0 };
  const sim = { advance() {}, park() {},
    snapshot: () => { clock.value += 60; return snapshotBox.current; } };   /* 每帧“画”耗时 60ms：慢帧证据可注入 */
  const ctxStub = pack.makeCtxStub();
  const doc = { visibilityState: "visible",
    createElement() { return { style: {}, setAttribute() {}, getContext: () => ctxStub, remove() {} }; },
    addEventListener() {}, removeEventListener() {} };
  const frames = new Map(); let next = 0;
  const win = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {},
    requestAnimationFrame(fn) { frames.set(++next, fn); return next; }, cancelAnimationFrame(id) { frames.delete(id); } };
  const faults = [];
  const renderer = ctxObj.zuThemeCreateRenderer({ root, document: doc, window: win, simulation: sim, scope: { defer() {} }, quality: "adaptive",
    now: () => clock.value, isCurrent: () => true, onFault: (r) => faults.push(r) });
  const host = { visible: true, focused: true, appearance: "dark", busy: false, reduceMotion: false,
    viewport: { width: 400, height: 300 }, snowViewport: { x: 0, y: 0, width: 400, height: 300 },
    surfaces: [{ rect: { x: 0, y: 260, width: 400, height: 40 } }] };
  function tick(ms) { const [id, fn] = frames.entries().next().value; frames.delete(id); clock.value += ms; fn(clock.value); }
  return { renderer, host, faults, tick, frames, set: (s) => { snapshotBox.current = s; } };
}

test("W2-A04 Canvas2D resume 重置慢帧窗口：后台往返后不再拿旧账拆机", () => {
  const box = { current: fx.emptySnapshot({ piles: [], flakes: [] }) };
  const f = rendererFixture(box);
  assert.ok(f.renderer.mount(f.host));
  f.tick(40); f.tick(40);   /* 两个慢帧（longFrames=2） */
  assert.deepEqual(f.faults, [], "两帧不触发");
  assert.equal(f.renderer.suspend(), true, "后台挂起");
  assert.equal(f.renderer.resume(), true, "恢复");
  f.tick(40); f.tick(40);
  assert.deepEqual(f.faults, [], "恢复后旧账清零：两个慢帧仍不触发（旧实现这里第三次就 fault）");
  f.tick(40);
  assert.deepEqual(f.faults, ["budget_long_frame"], "恢复后满 3 个新慢帧才降级——窗口语义保留");
  f.renderer.dispose();
});

/* ---------- provider：后台往返不清雪、不重播种、不重迁移 ---------- */
function providerContext() {
  return pack.loadFragments(["02-core", "01-config", "03-runtime", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice",
    "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "11-render", "15-snow-pack",
    "39-snow-display", "43-decor-layout"], {
    ZU_TOKENS: pack.PACK_TOKENS, PIXI: { Application: class { async init() { throw new Error("no webgl in fixture"); } } }, FX: null });
}
function providerSetup(context, host) {
  const root = { children: [], appendChild(node) { this.children.push(node); node.parent = this; } };
  const ctx2d = { setTransform() {}, clearRect() {}, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, closePath() {},
    fill() {}, fillRect() {}, stroke() {}, arc() {}, translate() {}, scale() {}, rotate() {}, quadraticCurveTo() {}, roundRect() {}, ellipse() {} };
  const doc = { visibilityState: "visible", hasFocus: () => true, addEventListener() {}, removeEventListener() {},
    createElement() { return { style: {}, setAttribute() {}, getContext: () => ctx2d, remove() {} }; } };
  const frames = new Map(); let frame = 0;
  const win = { devicePixelRatio: 2, addEventListener() {}, removeEventListener() {},
    requestAnimationFrame(fn) { frames.set(++frame, fn); return frame; }, cancelAnimationFrame(id) { frames.delete(id); } };
  const provider = context.zuThemeSnowProvider({ document: doc, window: win, root, rng: () => 0.5, now: () => 0, isCurrent: () => true });
  const registry = context.zuThemeRegistry(), broker = context.zuThemeLeaseBroker();
  assert.equal(registry.register(provider).ok, true); registry.freeze();
  const runtime = context.zuThemeRuntime({ registry, broker, generation: 7, AbortController, isCurrent: () => true });
  return { root, frames, runtime, provider, host, settings: context.zuSnowSettingsContract().defaults() };
}
function layeredHost(extra) {
  return Object.assign({ hostId: "zcode", visible: true, focused: true, busy: false, reduceMotion: false, appearance: "dark",
    viewport: { width: 800, height: 600 }, snowViewport: { x: 0, y: 0, width: 800, height: 600 },
    surfaces: [
      { id: "timeline.1.composer", sourceId: "timeline.1", epoch: 3, paneKey: "pane-a", kind: "ledge", role: "composer", layerKey: "composer",
        rect: { x: 100, y: 380, width: 600, height: 96 }, shellHeight: 120, radii: { tl: 16, tr: 16, br: 16, bl: 16 },
        supportSpan: { left: 112, right: 688 }, occluders: [{ role: "capsule.git", x: 520, y: 388, width: 90, height: 22, radii: { tl: 11, tr: 11, br: 11, bl: 11 } }],
        allowed: { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 } },
      { id: "timeline.1.ground", sourceId: "timeline.1", epoch: 3, paneKey: "pane-a", kind: "floor", role: "ground", layerKey: "ground",
        rect: { x: 0, y: 0, width: 784, height: 600 }, shellHeight: 600, radii: { tl: 0, tr: 0, br: 0, bl: 0 },
        supportSpan: { left: 6, right: 778 }, occluders: [{ role: "composer", x: 100, y: 476, width: 600, height: 124, radii: { tl: 16, tr: 16, br: 16, bl: 16 } }],
        allowed: { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 } }
    ],
    capabilities: ["particles", "accumulation", "snowballs", "snowmen", "plow", "trees", "sleigh", "gifts", "meteors", "audio"],
    channels: ["foreground", "interaction"] }, extra || {});
}
function deepJitter(host) {
  /* <2px 的宿主几何抖动（滚动条回弹／DPR 舍入／流式亚像素重排的形状）：不动身份与能力，只微移数字。 */
  const j = JSON.parse(JSON.stringify(host));
  j.viewport.height += 1;
  j.snowViewport.height += 1;
  for (const s of j.surfaces) {
    s.rect.x += 0.5; s.rect.y -= 1; s.rect.width += 1.5; s.rect.height -= 0.5;
    if (s.supportSpan) s.supportSpan.left += 1;
    if (s.raised) s.raised.y += 0.5;
    for (const o of s.occluders || []) { o.x += 0.5; o.width -= 1; }
  }
  return j;
}

test("W2-A04 后台往返：suspend/resume 保留雪量与实体，不重播种、不重迁移几何", async () => {
  const context = providerContext();
  const original = context.zuSnowCreateSimulation, scenes = [];
  context.zuSnowCreateSimulation = (options) => { const scene = original(options); scenes.push(scene); return scene; };
  try {
    const f = providerSetup(context, layeredHost());
    const config = { revision: 1, activeThemeId: "snowtale", settings: f.settings };
    assert.ok((await f.runtime.reconcile(config, f.host)).ok);
    const sim = scenes[0];
    let seedStaticCalls = 0, setGeometryCalls = 0;
    const origSeed = sim.seedStatic, origGeom = sim.setGeometry;
    sim.seedStatic = (...a) => { seedStaticCalls++; return origSeed.apply(sim, a); };
    sim.setGeometry = (...a) => { setGeometryCalls++; return origGeom.apply(sim, a); };
    for (let i = 0; i < 240; i++) sim.advance(1 / 60);
    const pileBefore = sim.ledger().pile;
    assert.ok(pileBefore > 0, "已积累雪量");
    const ballsBefore = sim.snapshot().balls.length;
    assert.equal(f.runtime.park("covered"), true, "挂起（covered，与 07-document 的 suspend 同一入口）");
    assert.equal(setGeometryCalls, 0, "挂起不触发几何迁移");
    const resumed = await f.runtime.reconcile(config, f.host);   /* 与 07-document 的 resume 同一入口 */
    assert.equal(resumed.ok, true, "恢复");
    assert.equal(setGeometryCalls, 0, "挂起／恢复不触发几何迁移");
    assert.equal(seedStaticCalls, 0, "不重播种（seedStatic 只在建模拟时那一次）");
    assert.equal(sim.ledger().pile, pileBefore, "雪量原样保留");
    assert.equal(sim.snapshot().balls.length, ballsBefore, "实体数不变");
    sim.advance(1 / 60);
    assert.ok(sim.ledger().pile >= pileBefore, "恢复后继续同一场雪，不清零");
    f.runtime.shutdown();
  } finally { context.zuSnowCreateSimulation = original; }
});

/* ---------- provider×五种几何：抖动 <2px 不清雪堆、不减承载面；≥2px 才迁移 ---------- */
const FIVE_SHAPES = {
  "输入框底缝": () => layeredHost(),
  "变更胶囊": () => { const h = layeredHost(); h.surfaces.push({ id: "timeline.1.capsule.git", sourceId: "timeline.1", epoch: 3, paneKey: "pane-a",
    kind: "capsule", role: "capsule", subtype: "git", layerKey: "capsule", rect: { x: 520, y: 340, width: 90, height: 40 }, shellHeight: 22,
    radii: { tl: 11, tr: 11, br: 11, bl: 11 }, supportSpan: { left: 531, right: 599 }, occluders: [],
    maxDepth: 9.5, allowed: { snow: true, pet: true, vehicle: false, snowball: false, snowman: false, maxConcurrentActors: 1 } }); return h; },
  "多承载面": () => { const h = layeredHost(); const second = JSON.parse(JSON.stringify(h.surfaces));
    second.forEach((s) => { s.id = s.id.replace("timeline.1", "timeline.2"); s.sourceId = "timeline.2"; s.epoch = 4; s.paneKey = "pane-b";
      s.rect.x += 800; if (s.supportSpan) { s.supportSpan.left += 800; s.supportSpan.right += 800; }
      s.occluders.forEach((o) => { o.x += 800; }); });
    h.viewport.width = 1600; h.snowViewport.width = 1600; h.surfaces.push(...second); return h; },
  "铲车": () => { const h = layeredHost(); h.surfaces[1].allowed.vehicle = true; h.surfaces[1].supportSpan = { left: 40, right: 740 }; return h; },
  "窄屏": () => { const h = layeredHost(); h.viewport.width = 360; h.snowViewport.width = 360;
    h.surfaces.forEach((s) => { s.rect.width = Math.min(s.rect.width, 352); if (s.supportSpan) s.supportSpan.right = Math.min(s.supportSpan.right, 344);
      s.occluders.forEach((o) => { o.width = Math.min(o.width, 300); }); }); return h; }
};

test("W2-A04 五种几何 × 抖动：<2px 不迁移不清雪、承载面数不减；≥2px 照常换代", async (t) => {
  const context = providerContext();
  for (const [name, makeHost] of Object.entries(FIVE_SHAPES)) {
    await t.test(name, async () => {
      const original = context.zuSnowCreateSimulation, scenes = [];
      context.zuSnowCreateSimulation = (options) => { const scene = original(options); scenes.push(scene); return scene; };
      try {
        const host = makeHost();
        const f = providerSetup(context, host);
        const config = { revision: 1, activeThemeId: "snowtale", settings: f.settings };
        assert.ok((await f.runtime.reconcile(config, f.host)).ok, "mount");
        const sim = scenes[0];
        for (let i = 0; i < 60; i++) sim.advance(1 / 60);
        const pileBefore = sim.ledger().pile;
        let setGeometryCalls = 0, migratedSurfaceCounts = [];
        const origGeom = sim.setGeometry;
        sim.setGeometry = (...a) => { setGeometryCalls++; migratedSurfaceCounts.push(a[0].length); return origGeom.apply(sim, a); };
        const baseCount = host.surfaces.length;
        const jittered = await f.runtime.reconcile(config, deepJitter(host));   /* hostOnlyChange 热路径 */
        assert.equal(jittered.ok, true, "抖动更新被接受（热路径，不重挂）");
        assert.equal(setGeometryCalls, 0, "抖动不触发 setGeometry（不清雪堆）");
        assert.equal(scenes.length, 1, "抖动不整组重挂（不重建场景）");
        assert.equal(sim.ledger().pile, pileBefore, "抖动零雪量损失");
        const drifted = JSON.parse(JSON.stringify(host));
        drifted.surfaces[0].rect.y += 8;   /* ≥2px：真实几何变化 */
        const real = await f.runtime.reconcile(config, drifted);
        assert.equal(real.ok, true);
        assert.equal(setGeometryCalls, 1, "真实变化恰好迁移一次");
        assert.deepEqual(migratedSurfaceCounts, [baseCount], "迁移面数与基线一致——禁止靠减少承载面过门");
        assert.equal(scenes.length, 1, "迁移走热路径，不重挂");
        f.runtime.shutdown();
      } finally { context.zuSnowCreateSimulation = original; }
    });
  }
});

test("W2-A04 读数抖动（输入框底部几何）：DOM 矩形 ±1.5px 重读不减承载面、layered 身份稳定", () => {
  const rects = {};
  const dom = pack.makeThemeDom(rects);
  const sb = {};
  vm.createContext(sb);
  for (const name of ["05a-host-gate", "05-host"]) vm.runInContext(pack.fragmentSource(name), sb, { filename: name + ".js" });
  const gate = { verified: true, covered: false, modal: false, viewKind: "workspace", scope: "workspace", mobile: false,
    appearance: "dark", reduceMotion: true, busy: false, capabilities: ["dom", "canvas2d", "audio"], channels: ["foreground"] };
  const reader = sb.zuThemeCreateHostReader({ document: dom.doc, window: dom.win, readGate: () => gate });
  const first = reader.read();
  assert.equal(first.ok, true, "基线读数成功");
  const baseCount = first.snapshot.surfaces.length;
  assert.ok(baseCount >= 2, "composer 檐面＋地面在场：" + baseCount);
  /* ±1.5px 抖动：卡片／时间线／Dock 微移（对象是夹具的 rect 源，box(r) 每次读取现算） */
  dom.composer.getBoundingClientRect = () => ({ left: dom.box({ x: 160, y: 541.5, w: 880, h: 260 }).left, top: 541.5, width: 880, height: 260, right: 1040, bottom: 801.5 });
  dom.card.getBoundingClientRect = () => ({ left: 160, top: 601.5, width: 880, height: 180, right: 1040, bottom: 781.5 });
  const second = reader.read();
  assert.equal(second.ok, true, "抖动后读数成功");
  assert.equal(second.snapshot.surfaces.length, baseCount, "承载面数不减少");
  assert.deepEqual(second.snapshot.surfaces.map((s) => s.id), first.snapshot.surfaces.map((s) => s.id), "layered 身份稳定（不触发重编号）");
});

/* ---------- 42-scene：视口外与全遮挡承载面的飞屑不入批，恢复可见即回来 ---------- */
function flakeScene(hostOpts, flakes) {
  const api = fx.load(fx.SCENE_NAMES, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 1 }, FX: fx.loadFxBatch() });
  const { Pixi, doc } = fx.miniPixi();
  const host = Object.assign({ appearance: "dark", hardZones: [], readingZones: [],
    viewport: { width: 400, height: 340 }, snowViewport: { x: 0, y: 0, width: 400, height: 340 } }, hostOpts || {});
  let current = fx.emptySnapshot({ flakes });
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc, simulation: { advance() {}, drawSnapshot: () => current }, host, now: () => 0, flakePath: "sprite" });
  scene.mount({ app: { renderer: { resolution: 1, gl: null } }, stage });
  return { scene, stage, host, set: (s) => { current = s; }, get current() { return current; } };
}
function mkFlake(x, y) {
  return { x, y, vx: 0, vy: 30, mass: 1, layer: 1, region: 0, diameter: 3, vKind: "floc", variant: 0, alphaBase: 0.8, phase: 0.3 };
}

test("W2-A04 视口外飞屑不入批：计数保留，恢复可见即回批", () => {
  const s = flakeScene(null, [mkFlake(100, 100), mkFlake(-30, 100), mkFlake(430, 100)]);
  s.scene.render();
  const st = s.scene.getStats();
  assert.equal(st.totalFlakes, 3, "物理计数保留（快照全长）");
  assert.equal(st.visibleFlakes, 1, "snowViewport 外的两片不进绘制批次");
  s.set(fx.emptySnapshot({ flakes: [mkFlake(100, 100), mkFlake(30, 100), mkFlake(370, 100)] }));
  s.scene.render();
  assert.equal(s.scene.getStats().visibleFlakes, 3, "回到视口内即回批（计数没有丢）");
  s.scene.dispose();
});

test("W2-A04 被完全遮挡承载面上的飞屑不入批：遮挡撤掉即回来", () => {
  const surfaces = [
    { rect: { x: 0, y: 300, width: 200, height: 40 }, occluders: [{ role: "composer", x: 0, y: 0, width: 200, height: 340, radii: { tl: 0, tr: 0, br: 0, bl: 0 } }] },
    { rect: { x: 200, y: 300, width: 200, height: 40 }, occluders: [] }
  ];
  const s = flakeScene({ surfaces }, [mkFlake(100, 310), mkFlake(300, 310)]);
  s.scene.render();
  const st = s.scene.getStats();
  assert.equal(st.totalFlakes, 2, "计数保留");
  assert.equal(st.visibleFlakes, 1, "全遮挡面上的飞屑不进批次，露面上的照画");
  const host2 = JSON.parse(JSON.stringify(s.host));
  host2.surfaces[0].occluders = [];
  s.scene.updateHost(host2, null);
  s.scene.render();
  assert.equal(s.scene.getStats().visibleFlakes, 2, "遮挡撤掉下一帧回批");
  s.scene.dispose();
});

test("W2-A04 雪堆内容未变不上传：内容签名稳定时零重复上传，内容变才重传", () => {
  const n = 30, heights = new Float64Array(n), base = new Float64Array(n), edges = [];
  for (let i = 0; i < n; i++) { heights[i] = i % 3 ? 6 : 2; base[i] = 300; edges.push([i * 10, (i + 1) * 10]); }
  const pile = { x0: 0, x1: 300, baseY: 300, top: 300, binWidth: 10, binEdges: edges, heights, baseProfile: base, maxDepth: 24 };
  const s = flakeScene(null, []);
  s.scene.updateHost(Object.assign(JSON.parse(JSON.stringify(s.host)), { surfaces: [{ rect: { x: 0, y: 300, width: 400, height: 40 }, occluders: [] }] }), null);
  s.set(fx.emptySnapshot({ piles: [pile] }));
  s.scene.render();
  const first = s.scene.getStats();
  assert.equal(first.pileUploads, 1, "首帧一次上传");
  for (let i = 0; i < 30; i++) s.scene.render();
  const stable = s.scene.getStats();
  assert.equal(stable.pileUploads, 1, "内容未变：30 帧零重复上传");
  assert.equal(stable.pileVertexUploads, first.pileVertexUploads, "顶点上传计数不动");
  const grown = fx.emptySnapshot({ piles: [Object.assign({}, pile, { heights: Float64Array.from(heights, (v) => v + 3) })] });
  s.set(grown);
  s.scene.render();
  assert.equal(s.scene.getStats().pileUploads, 2, "内容（高度）变化才重传一次");
  s.scene.dispose();
});

/* ---------- 39：遮挡判定与 A03 实体清单的纯函数契约 ---------- */
test("W2-A04 raxSnowSurfaceOcclusion：全遮挡 true、部分遮挡与无遮挡 false、超限保守 false", () => {
  const sb = {};
  vm.createContext(sb);
  vm.runInContext(pack.fragmentSource("39-snow-display"), sb, { filename: "39-snow-display.js" });
  const fn = sb.raxSnowSurfaceOcclusion;
  const flags = fn([
    { rect: { x: 0, y: 0, width: 100, height: 50 }, occluders: [{ x: 0, y: 0, width: 100, height: 50 }] },
    { rect: { x: 0, y: 0, width: 100, height: 50 }, occluders: [{ x: 0, y: 0, width: 60, height: 50 }] },
    { rect: { x: 0, y: 0, width: 100, height: 50 }, occluders: [{ x: 40, y: 0, width: 20, height: 25 }, { x: 40, y: 25, width: 20, height: 25 }, { x: 0, y: 0, width: 40, height: 50 }, { x: 60, y: 0, width: 40, height: 50 }] },
    { rect: { x: 0, y: 0, width: 100, height: 50 }, occluders: [] }
  ]);
  assert.deepEqual(Array.from(flags), [true, false, true, false], "完整覆盖／部分覆盖／多块拼满／无遮挡体");
  assert.deepEqual(Array.from(fn([])), [], "空清单");
});

test("W2-A04 raxSnowEntityDrawList（A03 快照接线点）：hidden 不画、字段覆盖、物理缺席缺省姿态、快照缺席＝null", () => {
  const sb = {};
  vm.createContext(sb);
  vm.runInContext(pack.fragmentSource("39-snow-display"), sb, { filename: "39-snow-display.js" });
  const fn = sb.raxSnowEntityDrawList;
  assert.equal(fn({ buddies: [{ id: "b1" }] }), null, "entities 缺席＝既有路径");
  const out = fn({
    buddies: [
      { id: "b1", kind: "penguin", x: 10, y: 20, dir: 1, idx: 2, region: 0, scale: 1.2, hopY: 0, tilt: 0, pawSwing: 0.1, scaleX: 1, scaleY: 1, wallSide: 0, hasParachute: false, spinT: 0, spinDur: 0, falling: false, climbing: false, walking: true, carriedGift: null },
      { id: "b2", kind: "puppy", x: 50, y: 60, dir: -1 }
    ],
    entities: [
      { id: "b1", species: "penguin", x: 222, y: 240, facing: -1 },
      { id: "b2", hidden: true },
      { id: "ghost", species: "elf", x: 5, y: 6, facing: 1 }
    ]
  });
  assert.equal(out.list.length, 2, "hidden 的 b2 不进清单；物理不在的 ghost 按缺省姿态入列");
  const b1 = out.list.find((b) => b.id === "b1");
  assert.equal(b1.x, 222, "快照 x 覆盖物理 x");
  assert.equal(b1.dir, -1, "facing 覆盖 dir");
  assert.equal(b1.walking, true, "姿态字段沿物理值");
  assert.equal(out.list.find((b) => b.id === "ghost").scale, 1, "缺省姿态");
  assert.deepEqual(Object.keys(out.hidden), ["b2"], "hidden 集合交给渲染层保节点");
});

/* ---------- 42-scene：A03 快照一到就按它画（hidden 节点保留不销毁） ---------- */
test("W2-A04 场景消费实体快照：坐标按快照画、hidden 隐藏不销毁、恢复显示零重建", () => {
  const phys = [{ id: "b1", kind: "penguin", x: 100, y: 300, dir: 1, idx: 1, region: 0, scale: 1, hopY: 0, tilt: 0, pawSwing: 0, scaleX: 1, scaleY: 1, wallSide: 0, hasParachute: false, spinT: 0, spinDur: 0, falling: false, climbing: false, walking: false, carriedGift: null }];
  const s = flakeScene(null, []);
  s.set(fx.emptySnapshot({ buddies: phys }));
  s.scene.render();
  const layer = s.stage.children[1].children[3];   /* actorRoot.layers.buddies */
  const roots = () => layer.children.filter((c) => c.children.length === 2);
  assert.equal(roots().length, 1, "物理伙伴节点在场");
  const node = roots()[0];
  assert.ok(Math.abs(node.position.x - 100) < 1e-9, "无快照按物理坐标画");
  /* 快照到达：坐标覆盖 + hidden */
  s.set(fx.emptySnapshot({ buddies: phys, entities: [{ id: "b1", species: "penguin", x: 222, y: 296, facing: -1 }] }));
  s.scene.render();
  assert.ok(Math.abs(node.position.x - 222) < 1e-9, "有快照按快照坐标画");
  assert.equal(node.visible, true);
  s.set(fx.emptySnapshot({ buddies: phys, entities: [{ id: "b1", hidden: true }] }));
  s.scene.render();
  assert.equal(node.visible, false, "hidden 实体本帧不画");
  assert.equal(roots().length, 1, "节点保留（交接回来零重建）");
  s.set(fx.emptySnapshot({ buddies: phys, entities: [{ id: "b1", species: "penguin", x: 224, y: 296, facing: 1 }] }));
  s.scene.render();
  assert.equal(node.visible, true, "hidden 撤销同节点恢复显示");
  assert.ok(Math.abs(node.position.x - 224) < 1e-9);
  /* 快照撤走：物理路径接管（不 hidden 也不销毁——物理伙伴还在） */
  s.set(fx.emptySnapshot({ buddies: phys }));
  s.scene.render();
  assert.equal(node.visible, true);
  s.scene.dispose();
});

/* ---------- Canvas2D：同规则的批次裁剪（cull 注入，缺省不裁） ---------- */
test("W2-A04 Canvas2D 飞屑裁剪：cull 在场时视口外／全遮挡面不入笔，cull 缺省不裁", () => {
  const api = fx.load(["39-snow-display", "11-render"], ["zuThemePaintSnow"], { ZU_TOKENS: pack.PACK_TOKENS });
  const rec = fx.recorder();
  const flakes = [mkFlake(100, 310), mkFlake(-30, 310), mkFlake(250, 310)];
  const snapshot = Object.assign(fx.emptySnapshot({ flakes }), { viewport: { width: 400, height: 340 } });
  const cull = { snowViewport: { x: 0, y: 0, width: 400, height: 340 },
    surfaces: [{ rect: { x: 0, y: 300, width: 200, height: 40 }, occluders: [{ x: 0, y: 0, width: 200, height: 340 }] }, { rect: { x: 200, y: 300, width: 200, height: 40 }, occluders: [] }],
    occluded: [true, false] };
  api.zuThemePaintSnow(rec.ctx, snapshot, false, null, undefined, cull);
  const arcsWithCull = rec.ctx.calls ? -1 : rec.strokes.length + rec.fills.length;   /* recorder 记 fills */
  const filledWithCull = rec.fills.length;
  const rec2 = fx.recorder();
  api.zuThemePaintSnow(rec2.ctx, snapshot, false, null, undefined, null);
  const filledWithout = rec2.fills.length;
  assert.ok(filledWithCull > 0, "裁剪后仍画可见片");
  assert.ok(filledWithout > filledWithCull, "无 cull（缩略图／旧夹具）不裁：" + filledWithout + " > " + filledWithCull);
});
