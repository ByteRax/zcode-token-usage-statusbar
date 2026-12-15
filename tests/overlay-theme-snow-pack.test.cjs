"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const context = vm.createContext({ ZU_DEBUG: [], ZU_TOKENS: { color: { "c-danger": { fallback: "#ff5c5c" }, "c-success": { fallback: "#46bf72" } },
  scene: { "env-frost": "#bcd8e8", "env-snow-crystal": "#e9f5f9", "env-sun": "#f6b73c", "env-sun-dawn": "#f6d5aa",
    "env-sun-dusk": "#f4b17d", "env-cloud": "#8699ad", "env-cloud-storm": "#455670", "env-rain": "#7aa7d9", "env-leaf": "#8fae7e" } } });
for (const name of ["05-theme-core.js", "05-theme-config.js", "05-theme-runtime.js", "05-theme-snow-physics.js", "05-theme-render.js", "05-theme-snow-pack.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay", name), "utf8"), context);
}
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
  const settings = context.zuThemeConfigContract().defaults().packSettings["builtin.snowtale"];
  return { root, doc, win, frames, runtime, broker, host, settings, get arcs() { return arcs; } };
}

test("resize releases the old renderer and reprojects real snow only across matching geometry sessions", async t => {
  const original = context.zuSnowCreateSimulation, scenes = [];
  context.zuSnowCreateSimulation = options => { const scene = original(options); scenes.push(scene); return scene; };
  t.after(() => { context.zuSnowCreateSimulation = original; });
  const f = setup(), surface = f.host.surfaces[0];
  surface.sourceId = "timeline.7"; surface.id = "timeline.7:0,0,200,100";
  const config = { revision: 1, activeThemeId: "builtin.snowtale", settings: f.settings };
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
  assert.ok(Math.abs(first.ledger().error) < 1e-8, "ledger stays conservative across resize: " + first.ledger().error);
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
  f.host.capabilities = f.host.capabilities.filter(name => name !== "sound");
  const config = { revision: 1, activeThemeId: "builtin.snowtale", settings: { ...f.settings } };
  assert.ok((await f.runtime.reconcile(config, f.host)).ok);
  assert.equal(f.root.children.length, 1); assert.equal(f.frames.size, 1); assert.equal(reads, 0);
  f.host.capabilities = f.host.capabilities.filter(name => name !== "particles");
  assert.equal((await f.runtime.reconcile(config, f.host)).reason, "unsupported_capability");
  assert.equal(f.root.children.length + f.frames.size, 0); f.runtime.shutdown();
});

test("SnowTale animation ignores the host reduced-motion preference but still honors eco", async () => {
  const f = setup(); f.host.reduceMotion = true;
  assert.ok((await f.runtime.reconcile({ revision: 1, activeThemeId: "builtin.snowtale", settings: f.settings }, f.host)).ok);
  assert.equal(f.frames.size, 1);
  f.runtime.shutdown(); assert.equal(f.frames.size, 0);
  const eco = setup(); eco.host.reduceMotion = true;
  assert.ok((await eco.runtime.reconcile({ revision: 1, activeThemeId: "builtin.snowtale", settings: eco.settings, runtime: { quality: "eco" } }, eco.host)).ok);
  assert.equal(eco.frames.size, 0); eco.runtime.shutdown();
});

test("snow provider mounts one static eco canvas and returns both leases on shutdown", async () => {
  const f = setup();
  const result = await f.runtime.reconcile({ revision: 1, activeThemeId: "builtin.snowtale", settings: f.settings, runtime: { quality: "eco" } }, f.host);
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

test("settings preview uses the scene provider without frames and releases on replacement and blur", () => {
  const f = setup(), status = { textContent: "" }; let dark = true, observer;
  f.doc.documentElement = { classList: { contains: () => dark } };
  const panel = { querySelector(selector) { return selector === "[data-theme-preview]" ? f.root : status; } };
  const source = fs.readFileSync(path.join(__dirname, "../src/overlay/09-instance-settings-and-notes.js"), "utf8");
  const snippet = source.slice(source.indexOf("    var zuThemePreviewRun = null;"), source.indexOf("    function zuThemeCenterStop()"));
  assert.ok(snippet.includes("function zuThemePreviewDraft"));
  const sandbox = { panel, document: f.doc, window: f.win, performance: { now: () => 0 }, L: (zh) => zh,
    zuThemeResourceScope: context.zuThemeResourceScope, zuThemeSnowProvider: context.zuThemeSnowProvider,
    MutationObserver: class { constructor(fn) { this.fn = fn; observer = this; } observe() {} disconnect() { this.disconnected = true; } } };
  vm.runInNewContext(snippet, sandbox);
  const candidate = { packSettings: { "builtin.snowtale": f.settings } };
  sandbox.zuThemePreviewDraft(candidate);
  assert.equal(f.root.children.length, 1); assert.equal(f.frames.size, 0); assert.ok(f.arcs > 0);
  assert.match(f.root.children[0].style.cssText, /position:absolute/);
  assert.equal(f.root.children[0].style.width, "100%");
  const first = f.root.children[0];
  sandbox.zuThemePreviewDraft(candidate);
  assert.equal(f.root.children.length, 1); assert.notEqual(f.root.children[0], first);
  const previousObserver = observer, second = f.root.children[0];
  assert.equal(sandbox.zuThemePreviewRun.provider.previewAction("ball"), true);
  const before = f.arcs;
  dark = false; previousObserver.fn();
  assert.equal(f.root.children[0], second); assert.ok(f.arcs > before);
  assert.equal(f.frames.size, 0);
  f.win.events.get("pagehide")();
  assert.equal(f.root.children.length, 0); assert.equal(f.doc.events.size, 0); assert.equal(f.win.events.size, 0);
  assert.equal(observer.disconnected, true); assert.match(status.textContent, /不可用/);
  sandbox.zuThemePreviewStop();
});

test("preview owner coalesces edits, parks offscreen and ignores stale deliveries after leaving", () => {
  const f = setup(), mounted = [];
  let deliver, disconnected = false, focused = true;
  f.root.isConnected = true; f.doc.hasFocus = () => focused;
  f.win.IntersectionObserver = class {
    constructor(fn) { deliver = ratio => fn([{ target: f.root, isIntersecting: ratio > 0, intersectionRatio: ratio }]); }
    observe() {} disconnect() { disconnected = true; }
  };
  const source = fs.readFileSync(path.join(__dirname, "../src/overlay/09-instance-settings-and-notes.js"), "utf8");
  const sandbox = { panel: { querySelector: () => f.root }, document: f.doc, window: f.win, zuThemeResourceScope: context.zuThemeResourceScope };
  vm.runInNewContext(source.slice(source.indexOf("    var zuThemePreviewRun = null;"), source.indexOf("    function zuThemeCenterStop()")), sandbox);
  sandbox.zuThemePreviewDraft = value => mounted.push(value);
  function tick() { const [id, fn] = f.frames.entries().next().value; f.frames.delete(id); fn(); }
  sandbox.zuThemePreviewEdit(0); assert.equal(f.frames.size, 0); deliver(1);
  for (let i = 1; i <= 50; i++) sandbox.zuThemePreviewEdit(i);
  assert.equal(f.frames.size, 1); tick(); assert.deepEqual(mounted, [50]);
  deliver(0); sandbox.zuThemePreviewEdit(51); assert.equal(f.frames.size, 0);
  deliver(1); focused = false; f.win.events.get("blur")(); assert.equal(f.frames.size, 0);
  focused = true; f.win.events.get("focus")(); tick(); assert.deepEqual(mounted, [50, 51]);
  sandbox.zuThemePreviewEdit(52); const stale = f.frames.values().next().value;
  sandbox.zuThemePreviewLeave(); deliver(1); stale();
  assert.equal(disconnected, true); assert.equal(f.frames.size + f.win.events.size + f.doc.events.size, 0);
  assert.deepEqual(mounted, [50, 51]);
});

test("preview actions share one leased renderer and release on leaving the editor", () => {
  const sample = setup(), status = {}, holder = { holder: null };
  sample.doc.documentElement = { classList: { contains: () => true } };
  const source = fs.readFileSync(path.join(__dirname, "../src/overlay/09-instance-settings-and-notes.js"), "utf8");
  const sandbox = { panel: { querySelector: selector => selector === "[data-theme-preview]" ? sample.root : status },
    document: sample.doc, window: sample.win, performance: { now: () => 0 }, L: zh => zh, MY_GEN: 7, PC4_ENV_FX_SLOT: holder,
    zuThemeResourceScope: context.zuThemeResourceScope, zuThemeSnowProvider: context.zuThemeSnowProvider };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-env-lease.js"), "utf8"), sandbox);
  vm.runInContext(source.slice(source.indexOf("    var zuThemePreviewRun = null;"), source.indexOf("    function zuThemeCenterStop()")), sandbox);
  const candidate = { runtime: { quality: "adaptive" }, packSettings: { "builtin.snowtale": sample.settings } };
  sandbox.zuThemePreviewDraft(candidate);
  assert.equal(holder.holder.owner, "theme.preview"); assert.equal(sample.frames.size, 1);
  const provider = sandbox.zuThemePreviewRun.provider;
  assert.equal(provider.previewAction("ball"), true); assert.equal(provider.previewAction("plow"), true);
  assert.equal(provider.previewAction("sleigh"), true); assert.equal(sample.frames.size, 1);
  sandbox.zuThemePreviewStop(); assert.equal(holder.holder, null); assert.equal(sample.frames.size, 0);
  assert.equal(provider.previewAction("ball"), false);
  const foreign = {}; holder.holder = foreign; sandbox.zuThemePreviewDraft(candidate);
  assert.equal(holder.holder, foreign); assert.equal(sample.frames.size, 0);
  assert.equal(sandbox.zuThemePreviewRun.provider.previewAction("plow"), false);
  assert.equal(sandbox.zuThemePreviewRun.provider.previewAction("ball"), true);
  sandbox.zuThemePreviewStop(); assert.equal(holder.holder, foreign);
});

test("long-frame degradation releases interaction and does not report ready on an identical update", async () => {
  let clock = 0;
  const f = setup({ now: () => { clock += 60; return clock; } });
  const config = { revision: 1, activeThemeId: "builtin.snowtale", settings: f.settings };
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
  const config = { revision: 1, activeThemeId: "builtin.snowtale", settings: { ...sample.settings } };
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
  assert.equal((await f.runtime.reconcile({ revision: 1, activeThemeId: "builtin.snowtale", settings: f.settings }, f.host)).ok, true);
  assert.equal(f.frames.size, 1);
  assert.equal(f.win.events.has("blur"), false, "blur must not tear down active scene");
  f.win.events.get("pagehide")();
  assert.equal(f.frames.size, 0);
  assert.equal(f.root.children.length, 0);
  assert.equal(f.runtime.status().reason, "host_changed");
  assert.equal(f.broker.acquire("foreground", "other", 7).ok, true);
  assert.equal(f.broker.acquire("interaction", "other", 7).ok, true);
});

test("the real zcode host satisfies every SnowTale capability so Apply is never disabled", () => {
  /* Regression: a removed capability (garland, optional-pc4) left behind in the manifest or the
   * host list made registry.resolve fail the WHOLE pack with "unsupported_capability", which
   * disabled the Apply button and the master switch for the entire theme. */
  const provider = context.zuThemeSnowProvider({ document: { visibilityState: "visible" }, window: {}, root: { children: [] },
    rng: () => 0.5, now: () => 0, isCurrent: () => true });
  const registry = context.zuThemeRegistry();
  assert.equal(registry.register(provider).ok, true); registry.freeze();
  const hostSource = fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-host.js"), "utf8");
  const match = hostSource.match(/capabilities:\s*\[([^\]]*)\]\.concat\(/);
  assert.ok(match, "host capability list must stay discoverable");
  const declared = match[1].split(",").map(s => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
  const hostCaps = declared.concat("sound");   // AudioContext is present in the real renderer
  const result = registry.resolve("builtin.snowtale", { hostId: "zcode", channels: ["foreground", "interaction"], capabilities: hostCaps });
  assert.equal(result.ok, true, `SnowTale must resolve against the real host capabilities; got ${result.reason}`);
  const missing = provider.manifest.capabilities.filter(cap => hostCaps.indexOf(cap) < 0 && provider.optionalCapabilities.indexOf(cap) < 0);
  assert.equal(JSON.stringify(missing), "[]", "every manifest capability is either hosted or explicitly optional");
  /* Removed capabilities must not creep back in (user request: no garland, no optional-pc4). An extra
   * host entry resolves fine, so "resolve ok" alone cannot catch it — pin both lists exactly. */
  assert.equal(JSON.stringify(declared), JSON.stringify(["particles", "accumulation", "snowballs", "snowmen", "plow", "trees", "sleigh", "gifts", "meteors"]), "host capability list is exactly the shipped set");
  assert.equal(JSON.stringify(provider.manifest.capabilities), JSON.stringify(["particles", "accumulation", "snowballs", "snowmen", "plow", "trees", "sleigh", "gifts", "meteors", "sound"]), "manifest capabilities are exactly the shipped set");
  assert.equal(JSON.stringify(provider.optionalCapabilities), JSON.stringify(["sound"]));
});

/* WDA-273（每日巡检 2026-12-16）：真实接线——同一配置下宿主几何变了（滚动），reconcile 走 provider.updateHost 热迁移，
 * 手柄按新矩形原地重建、场景不重挂；宿主没变的 reconcile 不丢手柄、也不无谓重建；只有宿主根失联（不带原因的
 * 失效通知）才真正销毁。以前 document 层对滚动也发失效通知、输入层 dispose 后无法重挂：首次滚动后 ❄ 与场景菜单永久消失。 */
test("WDA-273: a host-only reconcile moves the handles to the new rects without remounting; an unchanged host keeps them", async t => {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-snow-input.js"), "utf8"), context);
  const original = context.zuSnowCreateSimulation, scenes = [];
  context.zuSnowCreateSimulation = options => { const scene = original(options); scenes.push(scene); return scene; };
  t.after(() => { context.zuSnowCreateSimulation = original; });
  let invalidate = null;
  const f = setup({ enableInteraction: true, subscribeInteractionInvalidation(fn) { invalidate = fn; return () => { invalidate = null; }; } });
  const surface = f.host.surfaces[0];
  surface.sourceId = "timeline.7"; surface.id = "timeline.7:0,0,200,100";
  const config = { revision: 1, activeThemeId: "builtin.snowtale", settings: f.settings };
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
