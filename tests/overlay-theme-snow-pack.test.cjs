"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const pack = require("./helpers/theme-pack-load.cjs");
/* 42-scene 一并装载：W4 起 11-render 的 rAF 帧路径（drawSurfaceAccents→snowClock）无守卫引用
 * 42-scene 的 raxSnowSimClock；旧清单在动画帧上 ReferenceError→render_failed→不重排帧。 */
const context = pack.loadFragments(["02-core", "01-config", "03-runtime", "10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "28-cornice", "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "48-render-report", "24-mpm-auto-mode", "11-render", "15-snow-pack", "39-snow-display", "42-scene", "43-decor-layout"], {
  ZU_DEBUG: [], PIXI: { Application: class { async init() { throw new Error("no webgl in fixture"); } } }, FX: null,
  ZU_TOKENS: { color: { "c-danger": { fallback: "#ff5c5c" }, "c-success": { fallback: "#46bf72" } },
    scene: { "env-frost": "#bcd8e8", "env-snow-crystal": "#e9f5f9", "env-sun": "#f6b73c", "env-sun-dawn": "#f6d5aa",
      "env-sun-dusk": "#f4b17d", "env-cloud": "#8699ad", "env-cloud-storm": "#455670", "env-rain": "#7aa7d9", "env-leaf": "#8fae7e" } } });
function setup(options = {}) {
  function target() { const events = new Map(); return { events, addEventListener(name, fn) { events.set(name, fn); }, removeEventListener(name) { events.delete(name); } }; }
  const root = { children: [], appendChild(node) { this.children.push(node); node.parent = this; } };
  let arcs = 0;
  const ctx = { setTransform() {}, clearRect() {}, save() {}, beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, fillRect() {}, stroke() {}, arc() { arcs++; }, restore() {}, translate() {}, scale() {}, rotate() {}, quadraticCurveTo() {}, roundRect() {}, ellipse() { arcs++; } };
  const doc = Object.assign(target(), { visibilityState: "visible", hasFocus: () => true,
    createElement() {
      const attributes = new Map();
      /* 元素同时是事件目标、可读属性：交互手柄（WDA-273 用例）要在节点上挂监听、读 data- 属性 */
      return Object.assign(target(), { style: {}, setAttribute(key, value) { attributes.set(key, value); }, getAttribute(key) { return attributes.get(key); },
        getContext: () => ctx, remove() { this.parent.children = this.parent.children.filter(item => item !== this); } }); } });
  const frames = new Map(); let frame = 0;
  const win = Object.assign(target(), { devicePixelRatio: 2, requestAnimationFrame(fn) { frames.set(++frame, fn); return frame; }, cancelAnimationFrame(id) { frames.delete(id); } });
  const provider = context.zuThemeSnowProvider({ document: doc, window: win, root, listenActors: options.listenActors, rng: () => 0.5, now: options.now || (() => 0), isCurrent: gen => gen === 7,
    enableInteraction: options.enableInteraction === true, subscribeInteractionInvalidation: options.subscribeInteractionInvalidation });
  const registry = context.zuThemeRegistry(), broker = context.zuThemeLeaseBroker();
  assert.equal(registry.register(provider).ok, true); registry.freeze();
  const runtime = context.zuThemeRuntime({ registry, broker, generation: 7, AbortController, isCurrent: () => true });
  const host = { hostId: "zcode", visible: true, focused: true, busy: false, reduceMotion: false, appearance: "dark",
    viewport: { width: 200, height: 100 }, surfaces: [{ id: "a", epoch: 1, rect: { x: 0, y: 0, width: 200, height: 100 } }],
    capabilities: provider.manifest.capabilities.slice(), channels: ["foreground", "interaction"] };
  /* 本套件是 03-runtime＋15-snow-pack 的切片级遗留夹具（不经 20-scene-host 的 onMount 起天气状态机）：
   * W4 新装默认 weatherScene "natural" 要由宿主挂载链点火、snowDetail "rich" 的四层表现要经 13-engine-bridge 透传（本夹具未装载），这里显式回到 legacy 哨兵＝现行表现，
   * 用例原意（长帧降级释放交互、相同更新不报 ready）与天气情景无关。真包路径下 natural 出帧见
   * tests/theme-three-pack-configs.test.cjs（配置 D）。 */
  const settings = Object.assign(context.zuSnowSettingsContract().defaults(), { weatherScene: "legacy", snowDetail: "legacy" });
  return { root, doc, win, frames, runtime, broker, host, settings, get arcs() { return arcs; } };
}

test("resize releases the old renderer and reprojects real snow only across matching geometry sessions", async t => {
  const original = context.zuSnowCreateSimulation, scenes = [];
  context.zuSnowCreateSimulation = options => { const scene = original(options); scenes.push(scene); return scene; };
  t.after(() => { context.zuSnowCreateSimulation = original; });
  const f = setup(), surface = f.host.surfaces[0];
  surface.sourceId = "timeline.7"; surface.id = "timeline.7:0,0,200,100";
  const config = { revision: 1, activeThemeId: "snowtale", settings: f.settings };
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  const first = scenes[0], canvas = f.root.children[0];
  for (let i = 0; i < 240; i++) first.advance(1 / 60);
  const mass = first.ledger().pile; assert.ok(mass > 0);
  f.runtime.shutdown("resize"); f.runtime.shutdown("geometry");
  assert.equal(f.frames.size + f.root.children.length, 0);
  surface.id = "timeline.7:0,0,300,110"; surface.rect.width = f.host.viewport.width = 300; surface.rect.height = f.host.viewport.height = 110;
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  assert.equal(scenes.length, 1); assert.notEqual(f.root.children[0], canvas); assert.equal(f.frames.size, 1);
  /* S03 mound caps are re-clamped to the new geometry's 1.6x maxDepth ceiling, so a resize may
   * clip a little pile mass into capLoss; the ledger must stay conservative. */
  assert.ok(first.ledger().pile <= mass + 1e-8, "resize must not invent snow");
  assert.ok(Math.abs(first.ledger().error) <= Math.max(1e-8, first.ledger().input * 1e-9), "ledger stays conservative across resize: " + first.ledger().error);   // 缺省已是暴雪（质量大），容差随输入走
  assert.ok(first.createBall(0, 270));
  const beforeBlur = scenes[0].ledger().pile;
  f.runtime.shutdown("blur");
  f.runtime.shutdown("focus");
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  /* Blur only hides the window; the geometry is unchanged, so the same snow field,
   * snowballs and snowmen must survive instead of silently resetting. */
  assert.equal(scenes.length, 1, "blur + focus must reuse the retained geometry session");
  assert.ok(Math.abs(scenes[0].ledger().pile - beforeBlur) < 1e-8, "blur keeps accumulated snow");
  f.runtime.shutdown(); assert.equal(f.frames.size + f.root.children.length, 0);
});

test("missing actor bridge and audio do not block snow, but missing particles must fail closed", async () => {
  let reads = 0;
  const f = setup({ listenActors() { reads++; } });
  f.host.capabilities = f.host.capabilities.filter(name => name !== "audio");
  const config = { revision: 1, activeThemeId: "snowtale", settings: { ...f.settings } };
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  assert.equal(f.root.children.length, 1); assert.equal(f.frames.size, 1); assert.equal(reads, 0);
  f.host.capabilities = f.host.capabilities.filter(name => name !== "particles");
  assert.equal((await f.runtime.reconcile(config, f.host)).reason, "unsupported_capability");
  assert.equal(f.root.children.length + f.frames.size, 0); f.runtime.shutdown();
});

test("SnowTale honors the host reduced-motion preference with one static frame, exactly like eco (SnowFX v2 · I03)", async () => {
  const f = setup(); f.host.reduceMotion = true;
  assert.ok((await f.runtime.reconcile({ revision: 1, activeThemeId: "snowtale", settings: f.settings }, f.host)).ok);
  assert.equal(f.root.children.length, 1, "静态画面仍画一帧");
  assert.equal(f.frames.size, 0, "不排动画帧");
  assert.equal(f.broker.acquire("interaction", "other", 7).ok, true, "静态画面不占交互通道");
  f.broker.release(f.broker.acquire("foreground", "other", 7).token);
  f.runtime.shutdown(); assert.equal(f.frames.size, 0); assert.equal(f.root.children.length, 0);
  const eco = setup(); eco.host.reduceMotion = true;
  assert.ok((await eco.runtime.reconcile({ revision: 1, activeThemeId: "snowtale", settings: eco.settings, runtime: { quality: "eco" } }, eco.host)).ok);
  assert.equal(eco.frames.size, 0); eco.runtime.shutdown();
});

test("减少动态效果稳态：宿主几何变化只热迁移（同一场景、雪保留、不排动画帧）；偏好翻转为关才整组重配并占回交互通道", async t => {
  const original = context.zuSnowCreateSimulation, scenes = [];
  context.zuSnowCreateSimulation = options => { const scene = original(options); scenes.push(scene); return scene; };
  t.after(() => { context.zuSnowCreateSimulation = original; });
  const f = setup(); f.host.reduceMotion = true;
  const config = { revision: 1, activeThemeId: "snowtale", settings: f.settings };
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  assert.equal(scenes.length, 1);
  assert.equal(f.frames.size, 0, "静态：不排动画帧");
  const probe = f.broker.acquire("interaction", "other", 7);
  assert.equal(probe.ok, true, "静态画面不占交互通道");
  f.broker.release(probe.token);
  f.broker.release(f.broker.acquire("foreground", "other", 7).token);
  for (let i = 0; i < 240; i++) scenes[0].advance(1 / 60);
  const ledBefore = scenes[0].ledger(), mass = ledBefore.pile; assert.ok(mass > 0);
  /* 视口变化（SnowFX v2 回归：稳态 true 曾被当成翻转，每次几何变化都整组重挂，重挂链里几何保留有竞态会丢雪） */
  f.host.surfaces[0].rect = { x: 0, y: 0, width: 300, height: 100 }; f.host.viewport = { width: 300, height: 100 };
  const moved = await f.runtime.reconcile(config, f.host);
  assert.ok(moved.ok, JSON.stringify(moved));
  assert.equal(scenes.length, 1, "几何热迁移：同一场景，不重挂");
  /* SnowFX 5.0 重钉（靠墙雪堤线 v852+ 的已知交互）：200→300 的放大迁移里，旧面的堤体作为雪随
   * 列迁移搬进新面，新面又按新宽度重建 edgeBank——堤体双算使 pile 单向可增（探针实测 +49%，
   * 全程 err 恒 0、无丢雪）。「堤在迁移中的身份（地形 or 雪）」是需要产品拍板的语义，本用例
   * 回归主体保持「不丢雪、不重挂」：下界 85% 防丢、上界 160% 防爆；双向 15% 的旧口径在无堤
   * 时代成立，堤体语义理顺后再收紧（已知问题登记于交付报告）。 */
  const ledAfter = scenes[0].ledger(), afterMass = ledAfter.pile;
  assert.ok(afterMass >= mass * 0.85 - 1e-8, "雪保留（迁移不丢雪，下界 85%）：" + mass + " → " + afterMass);
  /* SnowFX 5.2 起几何换代前把铲斗／补丁里的在途质量结算回雪面（setGeometry 开头）——小视口高密度下铲斗
     实持几千的质量，迁移后 pile 的增量可以远超 160%（实测 1334→3844，其中 7431 来自 active、4921 进 capLoss）。
     「防爆」的实质是不凭空生成雪：增量必须全部来自在途质量的减少，账本误差不变。 */
  assert.ok(afterMass - mass <= (ledBefore.active - ledAfter.active) + 1e-6, "迁移后多出的雪全部来自在途质量（铲斗／补丁）的结算，不凭空生成：" + mass + " → " + afterMass + "（active " + ledBefore.active + " → " + ledAfter.active + "）");
  assert.ok(Math.abs(ledAfter.error) <= Math.abs(ledBefore.error) + 1e-6, "账本误差不变：" + ledBefore.error + " → " + ledAfter.error);
  assert.equal(f.frames.size, 0, "仍是静态");
  /* 偏好翻转为关：整组重配 → 动画帧与交互通道回来 */
  f.host.reduceMotion = false;
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  assert.equal(f.broker.acquire("interaction", "other", 7).reason, "lease_busy", "翻转为动后占交互通道");
  assert.equal(f.frames.size, 1, "动画帧恢复");
  f.runtime.shutdown(); assert.equal(f.frames.size + f.root.children.length, 0);
});

test("snow provider mounts one static eco canvas and returns both leases on shutdown", async () => {
  const f = setup();
  const result = await f.runtime.reconcile({ revision: 1, activeThemeId: "snowtale", settings: f.settings, runtime: { quality: "eco" } }, f.host);
  assert.equal(result.ok, true);
  assert.equal(f.root.children.length, 1);
  assert.equal(f.frames.size, 0);
  assert.ok(f.arcs > 0);
  const budget = f.runtime.status().liveBudget;
  assert.equal(budget.frames, 1); assert.equal(budget.armedHandles, 0);
  assert.ok(budget.objects > 0); assert.equal(budget.pixels, 80000);
  budget.failedModules.push("not-real");
  assert.equal(f.runtime.status().liveBudget.failedModules.length, 0);
  assert.equal(f.broker.acquire("foreground", "other", 7).reason, "lease_busy");
  f.runtime.shutdown();
  assert.equal(f.runtime.status().liveBudget, undefined);
  assert.equal(f.root.children.length, 0);
  assert.equal(f.broker.acquire("foreground", "other", 7).ok, true);
  assert.equal(f.broker.acquire("interaction", "other", 7).ok, true);
});

test("long-frame degradation releases interaction and does not report ready on an identical update", async () => {
  let clock = 0;
  const f = setup({ now: () => { clock += 60; return clock; } });
  const config = { revision: 1, activeThemeId: "snowtale", settings: f.settings };
  assert.equal((await f.runtime.reconcile(config, f.host)).ok, true);
  const originalCanvas = f.root.children[0];
  assert.equal((await f.runtime.reconcile(config, f.host)).ok, true);
  assert.equal(f.root.children[0], originalCanvas);
  for (const time of [0, 40, 80]) {
    const [id, callback] = f.frames.entries().next().value;
    f.frames.delete(id); callback(time);
  }
  assert.equal(f.frames.size, 0);
  assert.equal(f.runtime.status().status, "degraded");
  assert.equal(f.runtime.status().reason, "budget_long_frame");
  assert.equal(f.broker.acquire("interaction", "other", 7).ok, true);
  assert.equal(f.broker.acquire("foreground", "other", 7).reason, "lease_busy");
  assert.equal((await f.runtime.reconcile(config, f.host)).degraded, true);
  assert.equal(f.runtime.status().status, "degraded");
  f.runtime.shutdown();
  assert.equal(f.root.children.length, 0);
});

test("budget cooldown remount stays static without interaction lease until recovery", async () => {
  const sample = setup({});
  const config = { revision: 1, activeThemeId: "snowtale", settings: { ...sample.settings } };
  const limited = { ...sample.host, budgetLimited: true, reduceMotion: true };
  assert.ok((await sample.runtime.reconcile(config, limited)).ok);
  assert.equal(sample.frames.size, 0);
  assert.equal(sample.runtime.status().status, "degraded");
  const lease = sample.broker.acquire("interaction", "other", 7); assert.ok(lease.ok); sample.broker.release(lease.token);
  sample.runtime.shutdown("resize");
  assert.ok((await sample.runtime.reconcile(config, limited)).ok); assert.equal(sample.frames.size, 0);
  assert.ok((await sample.runtime.reconcile(config, sample.host)).ok); assert.equal(sample.frames.size, 1);
  sample.runtime.shutdown();
});

test("snow renderer pagehide revokes the active scene and both leases while blur keeps playing", async () => {
  const f = setup();
  assert.equal((await f.runtime.reconcile({ revision: 1, activeThemeId: "snowtale", settings: f.settings }, f.host)).ok, true);
  assert.equal(f.frames.size, 1);
  assert.equal(f.win.events.has("blur"), false, "blur must not tear down active scene");
  f.win.events.get("pagehide")();
  assert.equal(f.frames.size, 0);
  assert.equal(f.root.children.length, 0);
  assert.equal(f.runtime.status().reason, "host_changed");
  assert.equal(f.broker.acquire("foreground", "other", 7).ok, true);
  assert.equal(f.broker.acquire("interaction", "other", 7).ok, true);
});

test("the generic gate plus the pack-declared scene capabilities satisfy every SnowTale capability", () => {
  /* 规格拆分后网关只报 dom/canvas2d(+audio)；registry 的「manifest ⊆ host」检查由 07-document
   * 的能力并组（gate ∪ manifest）保持语义。这里钉住两侧清单与并组后的可解析性。 */
  const provider = context.zuThemeSnowProvider({ document: { visibilityState: "visible" }, window: {}, root: { children: [] },
    rng: () => 0.5, now: () => 0, isCurrent: () => true });
  const registry = context.zuThemeRegistry();
  assert.equal(registry.register(provider).ok, true); registry.freeze();
  const gateText = pack.gateSource();
  const match = gateText.match(/capabilities:\s*\[([^\]]*)\]/);
  assert.ok(match, "gate capability list must stay discoverable");
  const declared = match[1].split(",").map(s => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
  assert.equal(JSON.stringify(declared), JSON.stringify(["dom", "canvas2d"]), "gate reports exactly the generic capability set");
  const gateCaps = declared.concat("audio");   // AudioContext is present in the real renderer
  assert.equal(JSON.stringify(provider.manifest.capabilities), JSON.stringify(["particles", "accumulation", "snowballs", "snowmen", "plow", "trees", "sleigh", "gifts", "meteors", "audio"]), "manifest capabilities are exactly the shipped set (audio, not sound)");
  assert.equal(JSON.stringify(provider.optionalCapabilities), JSON.stringify(["audio"]));
  const composed = gateCaps.concat(provider.manifest.capabilities);
  const result = registry.resolve("snowtale", { hostId: "zcode", channels: ["foreground", "interaction"], capabilities: composed });
  assert.equal(result.ok, true, `SnowTale must resolve against the composed capability set; got ${result.reason}`);
  /* 可选能力缺失只降级不拒绝：网关无 audio 时 resolve 仍通过，铃铛在 provider.mount 内降级。 */
  const withoutAudio = registry.resolve("snowtale", { hostId: "zcode", channels: ["foreground", "interaction"], capabilities: declared.concat(provider.manifest.capabilities) });
  assert.equal(withoutAudio.ok, true, "missing optional audio must not fail resolve");
  /* 已移除的能力（garland/optional-pc4）不得回潮：清单必须是精确集合，多出的 host 项无害但清单多一项即失败。 */
  const extra = registry.resolve("snowtale", { hostId: "zcode", channels: ["foreground", "interaction"], capabilities: composed.concat("garland") });
  assert.equal(extra.ok, true, "an extra host entry still resolves; the manifest list is the pin");
  const bloated = { ...provider.manifest, capabilities: provider.manifest.capabilities.concat("garland") };
  assert.equal(registry.register({ manifest: bloated, validateSettings: () => true, create: () => ({}) }).ok, false, "manifest capability list must stay exactly the shipped set");
});

/* WDA-273（每日巡检 2026-12-16）：真实接线——同一配置下宿主几何变了（滚动），reconcile 走 provider.updateHost 热迁移，
 * 手柄按新矩形原地重建、场景不重挂；宿主没变的 reconcile 不丢手柄、也不无谓重建；只有宿主根失联（不带原因的
 * 失效通知）才真正销毁。以前 document 层对滚动也发失效通知、输入层 dispose 后无法重挂：首次滚动后 ❄ 与场景菜单永久消失。 */
test("WDA-273: a host-only reconcile moves the handles to the new rects without remounting; an unchanged host keeps them", async t => {
  vm.runInContext(pack.fragmentSource("14-snow-input.js"), context);
  const original = context.zuSnowCreateSimulation, scenes = [];
  context.zuSnowCreateSimulation = options => { const scene = original(options); scenes.push(scene); return scene; };
  t.after(() => { context.zuSnowCreateSimulation = original; });
  let invalidate = null;
  const f = setup({ enableInteraction: true, subscribeInteractionInvalidation(fn) { invalidate = fn; return () => { invalidate = null; }; } });
  const surface = f.host.surfaces[0];
  surface.sourceId = "timeline.7"; surface.id = "timeline.7:0,0,200,100";
  const config = { revision: 1, activeThemeId: "snowtale", settings: f.settings };
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  assert.equal(typeof invalidate, "function", "交互层挂上并订阅了失效通知");
  const handles = () => f.root.children.filter(node => typeof node.getAttribute("data-zu-theme-snow-handle") === "string");
  assert.equal(handles().length, 1);
  assert.ok(f.runtime.status().liveBudget.armedHandles > 0);
  const first = handles()[0];
  /* 不改变任何表面矩形的滚动事件：几何没变，手柄原地不动 */
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  assert.equal(handles().length, 1, "宿主没变不丢手柄");
  assert.equal(handles()[0], first, "宿主没变不无谓重建手柄");
  /* 时间线滚动后表面在视口里移动 */
  surface.rect = { x: 60, y: 40, width: 200, height: 100 };
  surface.id = "timeline.7:60,40,200,100";
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  assert.equal(scenes.length, 1, "host-only 变更走热迁移，场景不重挂");
  assert.equal(handles().length, 1, "热迁移后手柄还在");
  assert.notEqual(handles()[0], first, "手柄按新矩形重建");
  assert.match(handles()[0].style.cssText, /left:60px/, "手柄落在新矩形上");
  assert.ok(f.runtime.status().liveBudget.armedHandles > 0);
  invalidate();
  assert.equal(handles().length, 0, "宿主根失联才真正销毁");
  f.runtime.shutdown(); assert.equal(f.frames.size + f.root.children.length, 0); assert.equal(invalidate, null);
});
