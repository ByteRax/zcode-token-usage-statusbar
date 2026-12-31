"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const pack = require("./helpers/theme-pack-load.cjs");

/* 基线对账夹具：逐键取自迁移前 theme-contract.cjs / 05-theme-config.js 的 snow 表与 defaults
 * （规格 §7 勘误为 31 键；SnowFX 4.1 起新增 aiWeatherEnabled／pointerWindEnabled 两个 boolean；schema 1.1.1 起默认 true，
 * 精确键集升为 33；W4（IF-v2 §G）再增 weatherScene／buddyAutonomy／snowDetail 三个新用户默认枚举键（defaults
 * 是新装首提交值 natural／natural／rich；旧用户缺键由主进程迁移表按 legacy 哨兵补，不在此表）——
 * 键名/取值域/默认值必须与基线一致，这里复制基线原文做差分。W4-A09 重锚：33→36。 */
const BASELINE_SNOW = {
  scope: ["composer", "workspace", "window"], density: { min: 40, max: 950, legacy: ["low", "medium", "high"] },
  flakeSize: [0.55, 1.65], wind: [-1, 1], maxPileDepth: [10, 48],
  accumulation: "boolean", windowSnow: "boolean", dockSnow: "boolean", cornerSnow: "boolean",
  blizzard: "boolean", snowballs: "boolean", snowmen: "boolean", autoClear: "boolean",
  sweepIntervalMin: [1, 3, 5, 10], plowStyle: ["classic", "christmas", "gingerbread", "ice"], plowSpeed: [0.5, 2.2],
  trees: "boolean", treePlacement: ["edges", "floor", "both"], sleigh: "boolean", santa: "boolean",
  sleighIntervalMin: [1, 5, 10, 30], sleighRelease: "boolean", bell: "boolean",
  gifts: "boolean", meteors: "boolean", aiWeatherEnabled: "boolean", pointerWindEnabled: "boolean",
  buddyPuppy: [0, 3], buddyPenguin: [0, 3], buddyReindeer: [0, 3], buddyGingerbread: [0, 3], buddyPolarBear: [0, 3], buddyElf: [0, 3],
  weatherScene: ["legacy", "first", "light", "heavy", "storm", "clear", "aurora", "holiday", "natural"],
  buddyAutonomy: ["legacy", "quiet", "natural", "active"], snowDetail: ["legacy", "rich", "simple"]
};
/* 基线表里以数组书写的枚举键（其余数组键是数值区间）。 */
const BASELINE_ENUM_KEYS = ["scope", "sweepIntervalMin", "plowStyle", "treePlacement", "sleighIntervalMin", "weatherScene", "buddyAutonomy", "snowDetail"];
const BASELINE_DEFAULTS = { scope: "workspace", density: 950, flakeSize: 1.65, wind: 0.7, maxPileDepth: 44,
  accumulation: true, windowSnow: true, dockSnow: true, cornerSnow: true,
  blizzard: true, snowballs: true, snowmen: true, autoClear: true, sweepIntervalMin: 1,
  plowStyle: "ice", plowSpeed: 1.8,
  trees: true, treePlacement: "both", sleigh: true, santa: true, sleighIntervalMin: 5, sleighRelease: true, bell: false,
  gifts: true, meteors: true, aiWeatherEnabled: true, pointerWindEnabled: true,
  /* 键序＝01-config spec.defaults 的书写序（defaults 对账用 JSON.stringify 逐字比，序也钉）。 */
  weatherScene: "natural", buddyAutonomy: "natural", snowDetail: "rich",
  buddyPuppy: 1, buddyPenguin: 1, buddyReindeer: 1, buddyGingerbread: 1, buddyPolarBear: 1, buddyElf: 1 };

const core = pack.loadFragments(["external", "gate", "01-config", "02-core", "03-runtime", "04-coordinator", "05-host", "06-host-watch", "07-document"], { L: zh => zh });

/* 包侧会话文档（07-document.docSnapshot 的形状）。 */
function sessionDoc(contract, revision, overrides = {}) {
  return Object.assign({ revision, activeThemeId: "snowtale", settings: contract.defaults(), runtime: { quality: "adaptive" } }, overrides);
}

function manifest(id, host = "fixture") {
  return { schemaVersion: 1, id, version: "1.0.0", engineApi: 1,
    name: { zh: "测试", en: "Test" }, supportedHosts: [host], channels: ["palette"],
    capabilities: ["test-palette"], requiresPet: false, network: false,
    settingsKey: id, assets: [] };
}

test("settings schema keeps every baseline key, range and default (37→31→33；W4 IF-v2 §G 起 33→36)", () => {
  const contract = core.zuSnowSettingsContract(), spec = contract.spec;
  assert.equal(spec.schema, 1);
  assert.equal(spec.key, "snowtale");
  assert.equal(JSON.stringify(Object.keys(spec.fields).sort()), JSON.stringify(Object.keys(BASELINE_SNOW).sort()));
  for (const [key, baseline] of Object.entries(BASELINE_SNOW)) {
    const field = spec.fields[key];
    if (key === "density") { assert.equal(field.type, "number"); assert.equal(field.min, baseline.min); assert.equal(field.max, baseline.max); assert.equal(JSON.stringify(field.legacy), JSON.stringify(baseline.legacy)); continue; }
    if (baseline === "boolean") { assert.equal(field.type, "boolean"); continue; }
    /* W4 枚举键先判（buddyAutonomy 以 buddy 开头但它是 enum，不是伙伴数量 integer）。 */
    if (BASELINE_ENUM_KEYS.includes(key)) { assert.equal(field.type, "enum"); assert.equal(JSON.stringify(field.values), JSON.stringify(baseline)); continue; }
    if (key.startsWith("buddy")) { assert.equal(field.type, "integer"); assert.equal(field.min, baseline[0]); assert.equal(field.max, baseline[1]); continue; }
    assert.equal(field.type, "number");
    assert.equal(field.min, baseline[0]);
    assert.equal(field.max, baseline[1]);
    assert.equal(field.type, key.startsWith("buddy") ? "integer" : "number");
    assert.equal(field.min, baseline[0]);
    assert.equal(field.max, baseline[1]);
  }
  assert.equal(JSON.stringify(contract.defaults()), JSON.stringify(BASELINE_DEFAULTS));
  const doc = sessionDoc(contract, 0);
  assert.equal(contract.validateSession(doc), true);
  for (const value of [NaN, Infinity, 0.49, 2.21, "1"]) {
    const copy = contract.defaults(); copy.plowSpeed = value;
    assert.equal(contract.validateSettings(copy), false);
  }
  for (const mutation of [
    s => { delete s.gifts; },
    s => { s.sweepIntervalMin = 2; },
    s => { s.gifts = 0; },
    s => { s.scope = "desktop"; },
    s => { s.density = "extreme"; },
    s => { s.buddyPuppy = 1.5; },
    s => { s.buddyPenguin = -1; },
    s => { s.flakeSize = 1.7; },
    s => { s.wind = 1.01; },
    s => { s.maxPileDepth = 9; },
    s => { s.treePlacement = "center"; },
    s => { s.sleighIntervalMin = 7; },
    s => { s.plowStyle = "hover"; },
    s => { s.accumulation = "yes"; }
  ]) {
    const copy = contract.defaults(); mutation(copy);
    assert.equal(contract.validateSettings(copy), false, JSON.stringify(copy));
  }
  for (const value of [40, 950, 340.5, "low", "medium", "high"]) {
    const copy = contract.defaults(); copy.density = value;
    assert.equal(contract.validateSettings(copy), true, "density " + value);
  }
  for (const value of [0.5, 2.2]) {
    const copy = contract.defaults(); copy.plowSpeed = value;
    assert.equal(contract.validateSettings(copy), true, "plowSpeed " + value);
  }
  const fractionalDepth = contract.defaults();
  fractionalDepth.maxPileDepth = 24.5;
  assert.equal(contract.validateSettings(fractionalDepth), true, "非整数深度仍合法（基线语义）");
  for (const bad of [null, undefined, "snow", [], {}, { ...BASELINE_DEFAULTS, extra: true }]) {
    assert.equal(contract.validateSettings(bad), false);
  }
  assert.equal(contract.validateSession({ ...sessionDoc(contract, 1), activeThemeId: "builtin.native" }), false);
  assert.equal(contract.validateSession({ ...sessionDoc(contract, 1), runtime: { quality: "invalid" } }), false);
  assert.equal(contract.validateSession({ ...sessionDoc(contract, -1) }), false);
});

test("external palette needs active rules, yields to a visible owner and never mutates foreign markers", () => {
  const markers = new Map(), win = { innerWidth: 800, innerHeight: 600, matchMedia: () => ({ matches: false }) };
  const doc = Object.freeze({ getElementById: id => markers.get(id), documentElement: Object.freeze({ getAttribute: () => "winter" }) });
  const read = () => core.zuThemeExternalState(doc, win);
  assert.equal(read(), "none");
  const sheet = { cssRules: [], disabled: false };
  markers.set("zprism-theme-style", Object.freeze({ isConnected: true, sheet }));
  assert.equal(read(), "none"); sheet.cssRules.push({}); assert.equal(read(), "detected");
  let visible = false;
  const owner = Object.freeze({ isConnected: true, checkVisibility: () => visible,
    getBoundingClientRect: () => ({ left: 20, right: 80, top: 40, bottom: 60, width: 60, height: 20 }) });
  markers.set("zprism-beam", owner); assert.equal(read(), "detected");
  visible = true; assert.equal(read(), "possible_conflict"); assert.equal(markers.get("zprism-beam"), owner);
  visible = false; sheet.disabled = true; assert.equal(read(), "none");
  assert.equal(core.zuThemeExternalState({ getElementById() { throw Error("unavailable"); } }, win), "unknown");
});

test("VisibleClip：timeline 的 inset 裁剪只要还给输入框留面积就不算遮挡（宿主几何判定留在包内 05-host.js）", () => {
  /* 网关 zuThemeReadWorkspaceGate 的可见性／遮挡／停车 webview／隐藏页判定由 tests/overlay-theme-gate.test.cjs 直证；
   * 网关只随 SnowTale 包分发（规格 §3.4），Core 不持有。 */
  const box = { getBoundingClientRect: () => ({ width: 1000, height: 1140 }) };
  assert.equal(core.zuThemeClipLeavesArea("inset(0px 0px 47px)", box), true);
  assert.equal(core.zuThemeClipLeavesArea("inset(100%)", box), false);
  assert.equal(core.zuThemeClipLeavesArea("inset(600px 0 600px 0)", box), false);
  assert.equal(core.zuThemeClipLeavesArea("circle(50%)", box), true, "non-inset shapes stay permissive");
  assert.equal(core.zuThemeClipLeavesArea("inset(calc(1px + 2%) 0 0 0)", box), true, "calc stays permissive");
});

test("resource scopes release in reverse order once, including failed disposers", () => {
  const scope = core.zuThemeResourceScope();
  const calls = [];
  scope.defer(() => calls.push("first"));
  scope.defer(() => { calls.push("second"); throw new Error("test"); });
  const child = scope.child();
  child.defer(() => calls.push("child"));
  scope.close();
  scope.close();
  scope.defer(() => calls.push("late"));
  assert.deepEqual(calls, ["child", "second", "first", "late"]);
});

test("resource counters only move in balanced pairs and clamp at zero", () => {
  const res = core.zuThemeResCounter();
  res.add("listeners", 2); res.add("listeners", 1);
  assert.equal(res.get("listeners"), 3);
  res.add("listeners", -4);
  assert.equal(res.get("listeners"), 0, "不得出现负计数");
  res.set("canvases", 2); res.set("canvases", -1);
  assert.equal(res.get("canvases"), 0);
  res.add("tickers", 1);
  /* all() 保留显式零桶：诊断钩子按「全零＝干净」判定，桶不得凭空消失。 */
  assert.deepEqual({ ...res.all() }, { listeners: 0, canvases: 0, tickers: 1 });
});

test("foreground lease is exclusive and stale tokens cannot release a newer owner", () => {
  const broker = core.zuThemeLeaseBroker();
  const old = broker.acquire("foreground", "old", 1);
  assert.equal(old.ok, true);
  assert.equal(broker.acquire("foreground", "other", 1).ok, false);
  assert.equal(broker.release(old.token), true);
  const next = broker.acquire("foreground", "new", 2);
  assert.equal(next.ok, true);
  assert.equal(broker.release(old.token), false);
  assert.equal(broker.acquire("foreground", "third", 3).ok, false);
  assert.equal(broker.release(next.token), true);
});

test("runtime host-only mutation hot-updates geometry without remounting the provider", async () => {
  const registry = core.zuThemeRegistry(), broker = core.zuThemeLeaseBroker();
  const events = [];
  registry.register({ manifest: { ...manifest("test.hotgeo"), channels: ["foreground"] }, validateSettings: () => true, create: () => ({
    prepare() {}, mount() { events.push("mount"); },
    updateHost(host) { events.push("updateHost:" + host.hardZones.length); return true; },
    dispose() { events.push("dispose"); }
  }) });
  const runtime = core.zuThemeRuntime({ registry, broker, generation: 1, AbortController, isCurrent: () => true });
  const config = { revision: 1, activeThemeId: "test.hotgeo", settings: {} };
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["foreground"], visible: true, focused: true, hardZones: [] };
  assert.equal((await runtime.reconcile(config, host)).ok, true);
  /* Same config, only a protected zone (Popover/dialog) appeared: must hot-update, not remount. */
  const hostWithDialog = { ...host, hardZones: [{ x: 1, y: 2, width: 3, height: 4 }] };
  assert.equal((await runtime.reconcile(config, hostWithDialog)).ok, true);
  assert.deepEqual(events, ["mount", "updateHost:1"]);
  /* Back to the original host: still no remount. */
  assert.equal((await runtime.reconcile(config, host)).ok, true);
  assert.deepEqual(events, ["mount", "updateHost:1", "updateHost:0"]);
  runtime.shutdown();
});

test("coordinator keeps the live scene on unsafe host events and ignores disposed watcher callbacks", async () => {
  const contract = core.zuSnowSettingsContract(), registry = core.zuThemeRegistry(), broker = core.zuThemeLeaseBroker();
  const events = [], watchers = [];
  const info = { ...manifest("snowtale"), settingsKey: "snowtale" };
  registry.register({ manifest: info, validateSettings: contract.validateSettings, create: () => ({
    prepare(ctx) { ctx.scope.defer(() => events.push("release")); }, mount() { events.push("mount"); }, dispose() { events.push("dispose"); },
    /* Real providers hot-update geometry on host-only changes; without this the runtime would
     * fall back to a full remount (dispose+mount) on every scroll/keystroke. */
    updateHost() { return true; }
  }) });
  registry.freeze();
  const runtime = core.zuThemeRuntime({ registry, broker, generation: 1, AbortController, isCurrent: () => true });
  let listener, unsubscribe = 0;
  const client = { subscribe(fn) { listener = fn; return () => { unsubscribe++; }; }, snapshot: () => null };
  const coordinator = core.zuThemeCreateCoordinator({ client, registry, runtime, contract: { validate: contract.validateSession }, createWatch(callbacks) {
    const watcher = { callbacks, start: () => true, invalidate: () => {}, dispose() { events.push("watch-dispose"); } };
    watchers.push(watcher); return watcher;
  } });
  assert.equal(coordinator.start(), true);
  assert.equal(watchers.length, 0);
  const doc = sessionDoc(contract, 2);
  listener(doc);
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true };
  watchers[0].callbacks.onSnapshot({ ok: true, snapshot: host });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.status().effective, "snowtale");
  watchers[0].callbacks.onUnsafe("covered");
  /* Scrolling/typing/dialog mutations must not tear the scene down (no blink). */
  assert.deepEqual(events, ["mount"]);
  assert.equal(runtime.status().effective, "snowtale");
  const native = sessionDoc(contract, 3, { activeThemeId: "builtin.native" });
  listener(native);
  assert.equal(watchers.length, 1);
  watchers[0].callbacks.onSnapshot({ ok: true, snapshot: host });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ["mount", "dispose", "release", "watch-dispose"]);
  coordinator.dispose(); coordinator.dispose();
  assert.equal(unsubscribe, 1);
});

test("coordinator releases failed watchers and can create a fresh watcher on a later update", () => {
  const contract = core.zuSnowSettingsContract(), doc = sessionDoc(contract, 0), watchers = [], stopped = [];
  let listener;
  const coordinator = core.zuThemeCreateCoordinator({ contract: { validate: contract.validateSession },
    client: { subscribe(fn) { listener = fn; return () => { throw new Error("unsubscribe"); }; }, snapshot: () => doc },
    registry: { resolve() { throw new Error("registry"); } },
    runtime: { shutdown(reason) { stopped.push(reason); }, reconcile() {} },
    createWatch(callbacks) {
      const watcher = { callbacks, start: () => true, invalidate() {}, dispose() { this.closed = true; } };
      watchers.push(watcher); return watcher;
    }
  });
  coordinator.start();
  watchers[0].callbacks.onSnapshot({ ok: true, snapshot: {} });
  assert.equal(watchers[0].closed, true);
  assert.equal(stopped.at(-1), "runtime_error");
  listener(doc);
  assert.equal(watchers.length, 2);
  watchers[1].callbacks.onStopped();
  assert.equal(watchers[1].closed, true);
  assert.equal(stopped.at(-1), "watch_unavailable");
  coordinator.dispose();
  assert.equal(stopped.at(-1), "dispose");
});

test("coordinator unsubscribes if its initial snapshot fails", () => {
  let unsubscribed = 0, shutdowns = 0;
  const coordinator = core.zuThemeCreateCoordinator({
    client: { subscribe: () => () => { unsubscribed++; }, snapshot() { throw new Error("unavailable"); } },
    runtime: { shutdown() { shutdowns++; } }, registry: {}, contract: {}, createWatch() { throw new Error("unexpected"); }
  });
  assert.equal(coordinator.start(), false);
  assert.equal(unsubscribed, 1);
  assert.equal(shutdowns, 1);
});

test("coordinator rebuilds a watcher after the host root is replaced", async () => {
  const contract = core.zuSnowSettingsContract(), doc = sessionDoc(contract, 0), watchers = [], stopped = [];
  const coordinator = core.zuThemeCreateCoordinator({ contract: { validate: contract.validateSession },
    setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id),
    client: { subscribe(fn) { listener = fn; return () => {}; }, snapshot: () => doc },
    registry: { resolve() { return { ok: true, provider: { manifest: { settingsKey: "snowtale" } } }; } },
    runtime: { shutdown(reason) { stopped.push(reason); }, reconcile() { return Promise.resolve({ ok: true }); } },
    createWatch(callbacks) {
      const watcher = { callbacks, start: () => true, invalidate() {}, dispose() { this.closed = true; } };
      watchers.push(watcher); return watcher;
    }
  });
  let listener;
  coordinator.start();
  assert.equal(watchers.length, 1);
  watchers[0].callbacks.onStopped();
  assert.equal(watchers[0].closed, true);
  assert.equal(stopped.at(-1), "watch_unavailable");
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(watchers.length, 2);
  assert.equal(watchers[1].closed, undefined);
  coordinator.dispose();
  assert.equal(stopped.at(-1), "dispose");
});

test("coordinator retries a missing host root fast, then keeps slow-probing instead of giving up", () => {
  const contract = core.zuSnowSettingsContract(), doc = sessionDoc(contract, 0), watchers = [], stopped = [], timers = [];
  let seq = 0;
  const coordinator = core.zuThemeCreateCoordinator({ contract: { validate: contract.validateSession },
    setTimeout(fn) { const id = ++seq; timers.push({ id, fn }); return id; },
    clearTimeout(id) { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
    client: { subscribe() { return () => {}; }, snapshot: () => doc },
    registry: { resolve() { return { ok: true, provider: { manifest: { settingsKey: "snowtale" } } }; } },
    runtime: { shutdown(reason) { stopped.push(reason); }, reconcile() { return Promise.resolve({ ok: true }); } },
    createWatch(callbacks) {
      if (watchers.length >= 1 && watchers.length < 3) return null;
      const watcher = { callbacks, start: () => true, invalidate() {}, dispose() { this.closed = true; } };
      watchers.push(watcher); return watcher;
    }
  });
  coordinator.start();
  assert.equal(watchers.length, 1);
  watchers[0].callbacks.onStopped();
  for (let i = 0; i < 20 && timers.length; i++) {
    const timer = timers.shift();
    const before = watchers.length;
    timer.fn();
    if (watchers.length > before) watchers.at(-1).callbacks.onStopped();
  }
  assert.equal(watchers.length, 1, "a missing host root must not create watchers");
  /* 12 fast retries (250ms) then a slow 5s probe that never gives up: React can remount the
   * workspace root long after the fast burst (route switch, split view, long streaming answer). */
  assert.ok(stopped.filter(reason => reason === "watch_unavailable").length >= 12, "each retry shuts down the stale runtime");
  assert.equal(timers.length, 1, "one slow-probe timer stays scheduled");
  coordinator.dispose();
  assert.equal(timers.length, 0, "dispose clears the pending probe");
});

test("coordinator dispose leaves no retry timer and ignores duplicate onStopped", () => {
  const contract = core.zuSnowSettingsContract(), doc = sessionDoc(contract, 0), watchers = [], timers = [];
  let seq = 0;
  const coordinator = core.zuThemeCreateCoordinator({ contract: { validate: contract.validateSession },
    setTimeout(fn) { const id = ++seq; timers.push({ id, fn }); return id; },
    clearTimeout(id) { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
    client: { subscribe() { return () => {}; }, snapshot: () => doc },
    registry: { resolve() { return { ok: true, provider: { manifest: { settingsKey: "snowtale" } } }; } },
    runtime: { shutdown() {}, reconcile() { return Promise.resolve({ ok: true }); } },
    createWatch(callbacks) {
      const watcher = { callbacks, start: () => true, invalidate() {}, dispose() { this.closed = true; } };
      watchers.push(watcher); return watcher;
    }
  });
  coordinator.start();
  watchers[0].callbacks.onStopped();
  watchers[0].callbacks.onStopped();
  assert.equal(timers.length, 1, "duplicate onStopped must not schedule two timers");
  coordinator.dispose();
  assert.equal(timers.length, 0, "dispose must clear the pending retry timer");
});

test("switching to an empty provider releases the previous scene and acquires no channel", async () => {
  const registry = core.zuThemeRegistry(), broker = core.zuThemeLeaseBroker(), events = [];
  registry.register({ manifest: { ...manifest("test.idle"), channels: [] }, validateSettings: () => true, create: () => ({
    prepare() {}, mount() {}, dispose() {}
  }) });
  registry.register({ manifest: manifest("test.scene"), validateSettings: () => true, create: () => ({
    prepare(ctx) { ctx.scope.defer(() => events.push("released")); },
    mount() { events.push("mounted"); }, dispose() { events.push("disposed"); }
  }) });
  registry.freeze();
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true };
  const runtime = core.zuThemeRuntime({ registry, broker, generation: 1, AbortController, isCurrent: () => true });
  assert.equal((await runtime.reconcile({ revision: 1, activeThemeId: "test.scene", settings: {} }, host)).ok, true);
  assert.equal((await runtime.reconcile({ revision: 2, activeThemeId: "test.idle", settings: {} }, host)).ok, true);
  assert.deepEqual(events, ["mounted", "disposed", "released"]);
  assert.equal(runtime.status().effective, "test.idle");
  assert.equal(broker.acquire("palette", "other", 1).ok, true);
  runtime.shutdown();
});

test("registry validates, snapshots and freezes registrations", () => {
  const registry = core.zuThemeRegistry();
  const input = manifest("test.palette");
  const provider = { manifest: input, validateSettings: () => true, create: () => ({}) };
  assert.equal(registry.register(provider).ok, true);
  input.supportedHosts[0] = "zcode";
  assert.equal(registry.resolve("test.palette", { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"] }).ok, true);
  assert.equal(registry.resolve("test.palette", { hostId: "zcode", capabilities: ["test-palette"], channels: ["palette"] }).reason, "unsupported_host");
  assert.equal(registry.resolve("test.palette", { hostId: "fixture", capabilities: [], channels: ["palette"] }).reason, "unsupported_capability");
  assert.equal(registry.resolve("test.palette", { hostId: "fixture", capabilities: ["test-palette"], channels: [] }).reason, "unsupported_channel");
  assert.equal(registry.register(provider).reason, "duplicate_id");
  registry.freeze();
  assert.equal(registry.register({ ...provider, manifest: manifest("test.other") }).reason, "registry_frozen");
  assert.equal(registry.resolve("test.missing", "fixture").reason, "unknown_theme");
});

test("optional capabilities are declared, unique and immutable after registration", () => {
  const registry = core.zuThemeRegistry(), provider = { manifest: manifest("test.palette"), validateSettings: () => true, create: () => ({}) };
  for (const optionalCapabilities of [null, {}, "test-palette", ["missing"], ["test-palette", "test-palette"]]) {
    assert.equal(registry.register({ ...provider, optionalCapabilities }).reason, "invalid_provider");
  }
  const optionalCapabilities = ["test-palette"];
  assert.ok(registry.register({ ...provider, optionalCapabilities }).ok);
  optionalCapabilities.length = 0;
  const result = registry.resolve("test.palette", { hostId: "fixture", channels: ["palette"], capabilities: [] });
  assert.ok(result.ok); assert.ok(Object.isFrozen(result.provider.optionalCapabilities));
});

test("registry rejects unsafe assets and unsupported manifests", () => {
  for (const bad of [
    { engineApi: 2 }, { network: true }, { requiresPet: true }, { version: "1" },
    { supportedHosts: ["unknown"] }, { capabilities: ["test-palette", "test-palette"] },
    { channels: ["foreground", "foreground"] }, { capabilities: ["bad capability"] },
    { assets: [{ id: "test.asset", relativePath: "../secret", sha256: "a".repeat(64) }] },
    { assets: [{ id: "test.asset", relativePath: "https://example.test/a", sha256: "a".repeat(64) }] },
    { unexpected: true }, { unexpected: undefined }
  ]) {
    const registry = core.zuThemeRegistry();
    assert.equal(registry.register({ manifest: { ...manifest("test.bad"), ...bad },
      validateSettings: () => true, create: () => ({}) }).ok, false);
  }
});

test("four fixture channels require authorization and unwind partial acquisitions without disturbing foreign owners", async () => {
  const channels = ["palette", "wallpaper", "material", "component"];
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels, visible: true, focused: true };
  const registry = core.zuThemeRegistry(), broker = core.zuThemeLeaseBroker();
  let mounted = 0;
  assert.ok(registry.register({ manifest: { ...manifest("test.composed"), channels }, validateSettings: () => true, create: () => ({
    prepare() {}, mount(context) { mounted++; context.scope.defer(() => mounted--); }, dispose() {}
  }) }).ok);
  registry.freeze();
  const runtime = core.zuThemeRuntime({ registry, broker, generation: 1, AbortController, isCurrent: () => true });
  const config = { revision: 1, activeThemeId: "test.composed", settings: {} };
  for (const denied of channels) {
    assert.equal((await runtime.reconcile(config, { ...host, channels: channels.filter(name => name !== denied) })).reason, "unsupported_channel");
    const foreign = broker.acquire(denied, "foreign", 1);
    assert.equal((await runtime.reconcile(config, host)).reason, "lease_busy");
    assert.equal(mounted, 0); assert.ok(broker.release(foreign.token));
    assert.ok((await runtime.reconcile(config, host)).ok); assert.equal(mounted, 1);
    for (const channel of channels) assert.equal(broker.acquire(channel, "probe", 1).reason, "lease_busy");
    runtime.shutdown(); assert.equal(mounted, 0);
  }
});

test("100 A-B-A races release late preparations and throwing providers without leaking owners", async () => {
  const registry = core.zuThemeRegistry(), broker = core.zuThemeLeaseBroker();
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true };
  let resources = 0, active = 0, revision = 0;
  const delayed = [];
  for (const id of ["test.primary", "test.late", "test.throw"]) {
    assert.ok(registry.register({ manifest: manifest(id), validateSettings: () => true, create: () => ({
      async prepare(context) {
        resources++; context.scope.defer(() => resources--);
        if (id === "test.throw") throw Error("prepare failure");
        if (id === "test.late") await new Promise(resolve => delayed.push(resolve));
        resources++; context.scope.defer(() => resources--);
      },
      mount(context) { assert.equal(id, "test.primary"); active++; context.scope.defer(() => active--); }, dispose() {}
    }) }).ok);
  }
  const runtime = core.zuThemeRuntime({ registry, broker, generation: 3, AbortController, isCurrent: () => true });
  const apply = activeThemeId => runtime.reconcile({ activeThemeId, revision: ++revision, settings: { revision } }, host);
  const pending = [];
  for (let cycle = 0; cycle < 100; cycle++) {
    assert.ok((await apply("test.primary")).ok);
    pending.push(apply("test.late"));
    assert.ok((await apply("test.primary")).ok);
    assert.equal(active, 1); assert.equal(resources, 2);
  }
  delayed.reverse().forEach(resolve => resolve());
  for (const result of await Promise.all(pending)) assert.equal(result.reason, "superseded");
  assert.equal((await apply("test.throw")).ok, false);
  assert.equal(runtime.status().effective, "test.primary"); assert.equal(active, 1); assert.equal(resources, 2);
  assert.equal(broker.acquire("palette", "other", 3).reason, "lease_busy");
  runtime.shutdown(); assert.equal(active, 0); assert.equal(resources, 0);
  assert.ok(broker.acquire("palette", "other", 3).ok);
});

test("fixture wallpaper provider releases a late handle without replacing the new owner", async () => {
  const registry = core.zuThemeRegistry(), broker = core.zuThemeLeaseBroker(), events = [];
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["wallpaper"], visible: true, focused: true };
  let complete;
  function provider(id, delayed) {
    return { manifest: { ...manifest(id), channels: ["wallpaper"] }, validateSettings: () => true, create: () => ({
      async prepare(ctx) {
        if (delayed) await new Promise(resolve => { complete = resolve; });
        events.push("prepare:" + id);
        ctx.scope.defer(() => events.push("release:" + id));
      },
      mount() { events.push("commit:" + id); },
      dispose() { events.push("dispose:" + id); }
    }) };
  }
  assert.equal(registry.register(provider("test.wallpaper-old", true)).ok, true);
  assert.equal(registry.register(provider("test.wallpaper-new", false)).ok, true);
  registry.freeze();
  const runtime = core.zuThemeRuntime({ registry, broker, generation: 1, AbortController, isCurrent: () => true });
  const old = runtime.reconcile({ revision: 1, activeThemeId: "test.wallpaper-old", settings: {} }, host);
  assert.equal((await runtime.reconcile({ revision: 2, activeThemeId: "test.wallpaper-new", settings: {} }, host)).ok, true);
  complete();
  assert.equal((await old).reason, "superseded");
  assert.equal(events.includes("commit:test.wallpaper-old"), false);
  assert.equal(events.filter(x => x === "release:test.wallpaper-old").length, 1);
  assert.equal(runtime.status().effective, "test.wallpaper-new");
  assert.equal(broker.acquire("wallpaper", "intruder", 1).reason, "lease_busy");
  runtime.shutdown();
  assert.ok(events.indexOf("prepare:test.wallpaper-new") < events.indexOf("commit:test.wallpaper-new"));
  assert.ok(events.indexOf("commit:test.wallpaper-new") < events.indexOf("release:test.wallpaper-new"));
  assert.equal(events.filter(x => x === "dispose:test.wallpaper-new").length, 1);
  assert.equal(events.filter(x => x === "release:test.wallpaper-new").length, 1);
  assert.equal(broker.acquire("wallpaper", "next", 1).ok, true);
});

test("runtime cancels late preparation and releases its resources", async () => {
  let finish;
  const events = [];
  const registry = core.zuThemeRegistry();
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true };
  registry.register({ manifest: manifest("test.slow"), validateSettings: () => true, create: () => ({
    prepare(ctx) { ctx.scope.defer(() => events.push("release-slow")); return new Promise(resolve => { finish = resolve; }); },
    mount() { events.push("mount-slow"); }, dispose() { events.push("dispose-slow"); }
  }) });
  registry.register({ manifest: manifest("test.fast"), validateSettings: () => true, create: () => ({
    prepare() {}, mount() { events.push("mount-fast"); }, dispose() { events.push("dispose-fast"); }
  }) });
  const runtime = core.zuThemeRuntime({ registry, broker: core.zuThemeLeaseBroker(), generation: 1, AbortController, isCurrent: () => true });
  const slow = runtime.reconcile({ revision: 1, activeThemeId: "test.slow", settings: {} }, host);
  const fast = runtime.reconcile({ revision: 2, activeThemeId: "test.fast", settings: {} }, host);
  finish();
  await Promise.all([slow, fast]);
  assert.equal(events.includes("mount-slow"), false);
  assert.equal(events.filter(x => x === "release-slow").length, 1);
  assert.equal(runtime.status().effective, "test.fast");
  runtime.shutdown();
  runtime.shutdown();
  assert.equal(events.filter(x => x === "dispose-fast").length, 1);
});

test("runtime releases leases and partial resources after mount failure", async () => {
  const registry = core.zuThemeRegistry(), broker = core.zuThemeLeaseBroker();
  let released = 0;
  registry.register({ manifest: manifest("test.fail"), validateSettings: () => true, create: () => ({
    prepare(ctx) { ctx.scope.defer(() => released++); }, mount() { throw new Error("mount failed"); }, dispose() {}
  }) });
  const runtime = core.zuThemeRuntime({ registry, broker, generation: 1, AbortController, isCurrent: () => true });
  const result = await runtime.reconcile({ revision: 1, activeThemeId: "test.fail", settings: {} },
    { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true });
  assert.equal(result.ok, false);
  assert.equal(runtime.status().effective, "builtin.native");
  assert.equal(released, 1);
  assert.equal(broker.acquire("palette", "other", 1).ok, true);
});

test("unchanged verified theme is not remounted, and failure falls back to native", async () => {
  const registry = core.zuThemeRegistry(), broker = core.zuThemeLeaseBroker();
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true };
  let mounts = 0, disposes = 0;
  registry.register({ manifest: manifest("test.one"), validateSettings: () => true, create: () => ({
    prepare() {}, mount() { mounts++; }, dispose() { disposes++; }
  }) });
  registry.register({ manifest: manifest("test.bad"), validateSettings: () => true, create: () => ({
    prepare() {}, mount() { throw new Error("bad"); }, dispose() {}
  }) });
  const runtime = core.zuThemeRuntime({ registry, broker, generation: 1, AbortController, isCurrent: () => true });
  await runtime.reconcile({ revision: 1, activeThemeId: "test.one", settings: {} }, host);
  await runtime.reconcile({ revision: 2, activeThemeId: "test.one", settings: {} }, host);
  assert.equal(mounts, 1);
  assert.equal(disposes, 0);
  await runtime.reconcile({ revision: 3, activeThemeId: "test.bad", settings: {} }, host);
  assert.equal(disposes, 1);
  assert.equal(runtime.status().effective, "builtin.native");
});

test("quality changes participate in revision conflicts and reach the provider", async () => {
  const registry = core.zuThemeRegistry(), qualities = [];
  registry.register({ manifest: manifest("test.quality"), validateSettings: () => true, create: () => ({
    prepare() {}, mount(ctx) { qualities.push(ctx.runtime.quality); }, dispose() {}
  }) });
  const runtime = core.zuThemeRuntime({ registry, broker: core.zuThemeLeaseBroker(), generation: 1, AbortController, isCurrent: () => true });
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true };
  const config = { revision: 1, activeThemeId: "test.quality", settings: {}, runtime: { quality: "adaptive" } };
  assert.equal((await runtime.reconcile(config, host)).ok, true);
  assert.equal((await runtime.reconcile({ ...config, runtime: { quality: "eco" } }, host)).reason, "revision_conflict");
  assert.equal((await runtime.reconcile({ ...config, revision: 2, runtime: { quality: "eco" } }, host)).ok, true);
  assert.deepEqual(qualities, ["adaptive", "eco"]);
  assert.equal((await runtime.reconcile({ ...config, revision: 3, runtime: { quality: "invalid" } }, host)).reason, "invalid_config");
  assert.equal(runtime.status().effective, "test.quality");
  runtime.shutdown();
});

test("failed interaction release during degradation revokes the complete scene", async () => {
  const registry = core.zuThemeRegistry(), base = core.zuThemeLeaseBroker();
  let degrade, failOnce = true;
  const broker = { acquire: (...args) => base.acquire(...args), release(token) {
    if (token.channel === "interaction" && failOnce) { failOnce = false; return false; }
    return base.release(token);
  } };
  registry.register({ manifest: { ...manifest("test.degrade"), channels: ["foreground", "interaction"] }, validateSettings: () => true, create: () => ({
    prepare() {}, mount(ctx) { degrade = ctx.degrade; }, suspendInteraction() { return true; }, dispose() {}
  }) });
  const runtime = core.zuThemeRuntime({ registry, broker, generation: 1, AbortController, isCurrent: () => true });
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["foreground", "interaction"], visible: true, focused: true };
  assert.equal((await runtime.reconcile({ revision: 1, activeThemeId: "test.degrade", settings: {} }, host)).ok, true);
  assert.equal(degrade("budget_long_frame"), false);
  assert.equal(runtime.status().reason, "lease_release_failed");
  assert.equal(runtime.status().status, "suspended");
  assert.equal(base.acquire("foreground", "next", 1).ok, true);
  assert.equal(base.acquire("interaction", "next", 1).ok, true);
});

test("host epoch change during preparation prevents mount and releases resources", async () => {
  let finish, current = true, mounted = 0, released = 0;
  const registry = core.zuThemeRegistry();
  registry.register({ manifest: manifest("test.epoch"), validateSettings: () => true, create: () => ({
    prepare(ctx) { ctx.scope.defer(() => released++); return new Promise(resolve => { finish = resolve; }); },
    mount() { mounted++; }, dispose() {}
  }) });
  const runtime = core.zuThemeRuntime({ registry, broker: core.zuThemeLeaseBroker(), generation: 1, AbortController, isCurrent: () => current });
  const pending = runtime.reconcile({ revision: 1, activeThemeId: "test.epoch", settings: {} },
    { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true, rev: 1 });
  current = false;
  finish();
  assert.equal((await pending).reason, "host_changed");
  assert.equal(mounted, 0);
  assert.equal(released, 1);
  assert.equal(runtime.status().status, "suspended");
});

test("a reentrant host check cannot cancel a newer transition", async () => {
  const registry = core.zuThemeRegistry();
  for (const id of ["test.old", "test.new"]) registry.register({ manifest: manifest(id), validateSettings: () => true, create: () => ({
    prepare() {}, mount() {}, dispose() {}
  }) });
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true };
  let calls = 0, newer, runtime;
  runtime = core.zuThemeRuntime({ registry, broker: core.zuThemeLeaseBroker(), generation: 1, AbortController, isCurrent() {
    calls++;
    if (calls === 2) { newer = runtime.reconcile({ revision: 2, activeThemeId: "test.new", settings: {} }, host); return false; }
    return true;
  } });
  const old = runtime.reconcile({ revision: 1, activeThemeId: "test.old", settings: {} }, host);
  assert.equal((await old).reason, "superseded");
  assert.equal((await newer).ok, true);
  assert.equal(runtime.status().effective, "test.new");
  runtime.shutdown();
});

test("in-flight config mutation cannot change the committed theme identity", async () => {
  let finish;
  const registry = core.zuThemeRegistry();
  registry.register({ manifest: manifest("test.stable"), validateSettings: () => true, create: () => ({
    prepare() { return new Promise(resolve => { finish = resolve; }); }, mount() {}, dispose() {}
  }) });
  const runtime = core.zuThemeRuntime({ registry, broker: core.zuThemeLeaseBroker(), generation: 1, AbortController, isCurrent: () => true });
  const config = { revision: 1, activeThemeId: "test.stable", settings: {} };
  const pending = runtime.reconcile(config, { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true });
  config.activeThemeId = "test.changed";
  finish();
  assert.equal((await pending).ok, true);
  assert.equal(runtime.status().effective, "test.stable");
  runtime.shutdown();
});

test("invalid settings do not advance the accepted revision", async () => {
  const registry = core.zuThemeRegistry();
  registry.register({ manifest: manifest("test.revision"), validateSettings: s => s.valid === true,
    create: () => ({ prepare() {}, mount() {}, dispose() {} }) });
  const runtime = core.zuThemeRuntime({ registry, broker: core.zuThemeLeaseBroker(), generation: 1, AbortController, isCurrent: () => true });
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true };
  assert.equal((await runtime.reconcile({ revision: 1, activeThemeId: "test.revision", settings: { valid: true } }, host)).ok, true);
  assert.equal((await runtime.reconcile({ revision: 99, activeThemeId: "test.revision", settings: { valid: false } }, host)).reason, "invalid_config");
  assert.equal((await runtime.reconcile({ revision: 2, activeThemeId: "test.revision", settings: { valid: true } }, host)).ok, true);
  runtime.shutdown();
});

test("invalid update cannot cancel an already accepted in-flight transition", async () => {
  let finish, disposed = 0;
  const registry = core.zuThemeRegistry();
  registry.register({ manifest: manifest("test.inflight"), validateSettings: s => s.valid === true,
    create: () => ({ prepare() { return new Promise(resolve => { finish = resolve; }); }, mount() {}, dispose() { disposed++; } }) });
  const runtime = core.zuThemeRuntime({ registry, broker: core.zuThemeLeaseBroker(), generation: 1, AbortController, isCurrent: () => true });
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true };
  const pending = runtime.reconcile({ revision: 1, activeThemeId: "test.inflight", settings: { valid: true } }, host);
  assert.equal((await runtime.reconcile({ revision: 99, activeThemeId: "test.inflight", settings: { valid: false } }, host)).reason, "invalid_config");
  assert.equal(disposed, 0);
  finish();
  assert.equal((await pending).ok, true);
  runtime.shutdown();
});

test("same revision cannot represent two different verified settings", async () => {
  const registry = core.zuThemeRegistry();
  registry.register({ manifest: manifest("test.revision"), validateSettings: () => true,
    create: () => ({ prepare() {}, mount() {}, dispose() {} }) });
  const runtime = core.zuThemeRuntime({ registry, broker: core.zuThemeLeaseBroker(), generation: 1, AbortController, isCurrent: () => true });
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true };
  assert.equal((await runtime.reconcile({ revision: 2, activeThemeId: "test.revision", settings: { x: 1 } }, host)).ok, true);
  assert.equal((await runtime.reconcile({ revision: 2, activeThemeId: "test.revision", settings: { x: 2 } }, host)).reason, "revision_conflict");
  assert.equal(runtime.status().effective, "test.revision");
  runtime.shutdown();
});

test("budget recovery requires thirty uninterrupted visible seconds and permits one probe per session", () => {
  let time = 0, visible = true, probes = 0, next = 0;
  const timers = new Map();
  const win = { performance: { now: () => time }, setTimeout(callback, delay) { timers.set(++next, { callback, delay }); return next; },
    clearTimeout(id) { timers.delete(id); } };
  const recovery = core.zuThemeRecovery(win, () => visible, () => probes++);
  function take() { const [id, timer] = timers.entries().next().value; timers.delete(id); return timer; }
  recovery.degrade(); assert.equal(recovery.limited(), true);
  const staleTimer = take(); assert.equal(staleTimer.delay, 30000);
  time = 29999; visible = false; recovery.park(); time += 60000; staleTimer.callback();
  assert.equal(probes, 0); assert.equal(timers.size, 0);
  visible = true; recovery.resume(); recovery.resume(); assert.equal(timers.size, 1);
  time += 29999; take().callback(); assert.equal(probes, 0);
  const last = take(); assert.equal(last.delay, 1); time++; last.callback();
  assert.equal(probes, 1); assert.equal(recovery.limited(), false);
  recovery.degrade(); recovery.resume(); assert.equal(timers.size, 0); assert.equal(recovery.limited(), true);
  recovery.reset(); recovery.degrade(); assert.equal(timers.size, 1); recovery.reset(); assert.equal(timers.size, 0);
});

test("host snapshots fail closed on obscured or unverified surfaces", () => {
  const observation = { hostId: "zcode", mobile: false, visible: true, focused: true, covered: false, modal: false,
    viewKind: "workspace", rev: 1, appearance: "light", viewport: { width: 100, height: 100 }, protectedRects: [], capabilities: [], channels: [],
    surfaces: [{ id: "workspace", epoch: 1, connected: true, visible: true, inert: false, legal: true,
      rect: { x: -10, y: 20, width: 50, height: 100 } }] };
  const result = core.zuThemeHostSnapshot(observation);
  assert.equal(result.ok, true);
  assert.equal(result.snapshot.surfaces[0].rect.x, 0);
  assert.equal(result.snapshot.surfaces[0].rect.width, 40);
  assert.equal(result.snapshot.surfaces[0].rect.height, 80);
  assert.equal(result.snapshot.reduceMotion, true);
  observation.surfaces[0].rect.x = 30;
  assert.equal(result.snapshot.surfaces[0].rect.x, 0);
  for (const change of [{ hostId: "unknown" }, { mobile: true }, { visible: false }, { focused: false },
    { covered: true }, { modal: true }, { viewKind: "settings" }, { protectedRects: null }, { appearance: "unknown" }]) {
    assert.equal(core.zuThemeHostSnapshot({ ...observation, ...change }).ok, false);
  }
  const detached = structuredClone(observation);
  detached.surfaces[0].connected = false;
  assert.equal(core.zuThemeHostSnapshot(detached).reason, "no_surface");
  const protectedOverlap = structuredClone(observation);
  protectedOverlap.protectedRects = [{ x: 40, y: 40, width: 5, height: 5 }];
  const clipped = core.zuThemeHostSnapshot(protectedOverlap).snapshot.surfaces;
  assert.equal(clipped.length, 4);
  assert.equal(clipped.reduce((sum, s) => sum + s.rect.width * s.rect.height, 0), 3975);
  for (const { rect } of clipped) {
    assert.equal(rect.x < 45 && rect.x + rect.width > 40 && rect.y < 45 && rect.y + rect.height > 40, false);
  }
  const fullyProtected = structuredClone(observation);
  fullyProtected.protectedRects = [{ x: 0, y: 0, width: 100, height: 100 }];
  assert.equal(core.zuThemeHostSnapshot(fullyProtected).reason, "no_surface");
  const overflow = structuredClone(observation);
  overflow.surfaces[0].rect = { x: 1e308, y: 0, width: 1e308, height: 10 };
  assert.equal(core.zuThemeHostSnapshot(overflow).reason, "no_surface");
  const many = structuredClone(observation);
  many.surfaces = [1, 2, 3, 4, 5].map(n => ({ ...many.surfaces[0], id: "s" + n, rect: { x: 0, y: 0, width: n, height: n } }));
  const picked = core.zuThemeHostSnapshot(many).snapshot.surfaces;
  assert.equal(picked.length, 1);
  assert.equal(picked[0].sourceId, "s5");
  const overlap = structuredClone(observation);
  overlap.surfaces = [
    { ...overlap.surfaces[0], id: "a", rect: { x: 0, y: 0, width: 60, height: 50 } },
    { ...overlap.surfaces[0], id: "b", rect: { x: 40, y: 0, width: 60, height: 50 } }
  ];
  const regions = core.zuThemeHostSnapshot(overlap).snapshot.surfaces;
  assert.equal(regions.length, 2);
  assert.equal(regions.reduce((sum, s) => sum + s.rect.width * s.rect.height, 0), 5000);
  assert.equal(regions[0].rect.x + regions[0].rect.width <= regions[1].rect.x, true);
  assert.equal(core.zuThemeHostSnapshot(overlap).snapshot.surfaces[0].id, regions[0].id);
  const disjoint = structuredClone(observation);
  disjoint.surfaces = [0, 1, 2, 3, 4].map(n => ({ ...disjoint.surfaces[0], id: "d" + n,
    rect: { x: n * 20, y: 0, width: 10, height: 10 } }));
  const limited = core.zuThemeHostSnapshot(disjoint).snapshot;
  assert.equal(limited.surfaces.length, 4);
  assert.equal(limited.availableRegions, 5);
  assert.equal(limited.truncated, true);
  assert.equal(core.zuThemeHostSnapshot({ ...observation, viewport: { width: 1e200, height: 1e200 } }).ok, false);
});

test("SnowFX v2 legacy fallback regions carry the reader's paneKey into the snapshot (no pane-less surface across panes)", () => {
  const legacy = (id, paneKey, rect) => ({ id, paneKey, epoch: 1, connected: true, visible: true, inert: false, legal: true, rect });
  const observation = { hostId: "zcode", mobile: false, visible: true, focused: true, covered: false, modal: false,
    viewKind: "workspace", rev: 1, appearance: "dark", viewport: { width: 1200, height: 800 }, protectedRects: [], capabilities: [], channels: [],
    surfaces: [legacy("timeline.1", "pane-1", { x: 0, y: 0, width: 800, height: 800 }), legacy("sidebar.empty", "sidebar", { x: 804, y: 100, width: 24, height: 200 })] };
  const surfaces = core.zuThemeHostSnapshot(observation).snapshot.surfaces;
  assert.equal(surfaces.length, 2);
  assert.equal(surfaces[0].sourceId + "=" + surfaces[0].paneKey, "timeline.1=pane-1", "legacy 切片面带自己的 paneKey 进快照");
  assert.equal(surfaces[1].sourceId + "=" + surfaces[1].paneKey, "sidebar.empty=sidebar", "侧栏空档面带 sidebar 进快照（layered 面本就带）");
  /* 被保护矩形切开的多片同属一个 pane */
  const split = { ...observation, protectedRects: [{ x: 300, y: 700, width: 200, height: 80 }] };
  split.surfaces = [{ ...observation.surfaces[0], dockIndex: 0 }];
  const pieces = core.zuThemeHostSnapshot(split).snapshot.surfaces;
  assert.ok(pieces.length >= 2);
  assert.ok(pieces.every((s) => s.paneKey === "pane-1"), "每一片都带同一个 paneKey");
  /* 对照：layered 面（有卡片时的 composer／地面）同样把自己的 paneKey 带进快照 */
  const layered = core.zuThemeHostSnapshot({ ...observation, surfaces: [{ id: "timeline.9.composer", epoch: 1, paneKey: "workspace-main", layered: true,
    connected: true, visible: true, inert: false, legal: true, kind: "ledge", role: "composer", layerKey: "composer", rect: { x: 300, y: 600, width: 800, height: 120 } }] }).snapshot.surfaces;
  assert.equal(layered.length, 1); assert.equal(layered[0].sourceId + "=" + layered[0].paneKey, "timeline.9.composer=workspace-main");
  /* 没有 paneKey 的面照旧不带这个字段（不伪造 pane 段） */
  const bare = core.zuThemeHostSnapshot({ ...observation, surfaces: [{ ...observation.surfaces[0], paneKey: undefined }] }).snapshot.surfaces;
  assert.equal(bare[0].paneKey, undefined);
});

test("host reader samples anchored DOM only when the view gate is verified", () => {
  function element(box) {
    return { isConnected: true, closest: () => null, getBoundingClientRect: () => ({ left: box.x, top: box.y, width: box.w, height: box.h }),
      contains(other) { return other === this; } };
  }
  const composer = element({ x: 20, y: 60, w: 60, h: 30 });
  const timeline = element({ x: 0, y: 0, w: 100, h: 100 });
  timeline.querySelector = () => composer;
  timeline.querySelectorAll = () => [];
  const root = element({ x: 0, y: 0, w: 100, h: 100 });
  root.querySelectorAll = () => [timeline];
  const document = { visibilityState: "visible", hasFocus: () => true, querySelector: () => root };
  const window = { innerWidth: 100, innerHeight: 100, getComputedStyle: node => node._style || ({ display: "block", visibility: "visible", opacity: "1" }) };
  const gate = { verified: true, mobile: false, covered: false, modal: false, viewKind: "workspace", appearance: "light", capabilities: [], channels: [] };
  const reader = core.zuThemeCreateHostReader({ document, window, readGate: () => gate });
  const first = reader.read();
  assert.equal(first.ok, true);
  gate.external = "possible_conflict"; assert.equal(reader.read().reason, "external_owner");
  gate.external = "unknown"; assert.equal(reader.read().reason, "external_owner");
  gate.external = "detected"; assert.equal(reader.read().ok, true);
  const restored = reader.read().snapshot;
  assert.equal(restored.rev, reader.read().snapshot.rev);
  assert.equal(reader.isCurrent(restored), true);
  assert.equal(reader.isCurrent(first.snapshot), false);
  for (const s of first.snapshot.surfaces) {
    const r = s.rect;
    assert.equal(r.x < 80 && r.x + r.width > 20 && r.y < 90 && r.y + r.height > 60, false);
    assert.ok(r.x + r.width <= 84);
  }
  gate.verified = false;
  assert.equal(reader.read().reason, "unverified_view");
  assert.equal(reader.isCurrent(first.snapshot), false);
  gate.verified = true;
  const reattached = reader.read();
  assert.equal(reattached.ok, true);
  /* 复审 B1 修正后的身份契约：unverified/covered→恢复窗口不得重编号节点（React 真换节点
   * 由 WeakMap 对象身份自然区分），sourceId 跨失效窗口保持稳定。 */
  assert.equal(reattached.snapshot.surfaces[0].sourceId, first.snapshot.surfaces[0].sourceId);
  reader.invalidate();
  const afterInvalidate = reader.read();
  assert.ok(afterInvalidate.snapshot.rev > reattached.snapshot.rev);
  assert.equal(reader.isCurrent(reattached.snapshot), false);
  gate.verified = true; composer.isConnected = false;
  assert.equal(reader.read().reason, "no_surface");
  composer.isConnected = true;
  timeline.parentElement = { _style: { display: "block", visibility: "visible", opacity: "0" } };
  assert.equal(reader.read().reason, "no_surface");
  timeline.parentElement = { _style: { display: "block", visibility: "visible", opacity: "1", contentVisibility: "hidden" } };
  assert.equal(reader.read().reason, "no_surface");
  /* GOAL §3 VisibleClip: a partial inset() only clips painting and must keep the composer
   * (pill mode applies inset(0 0 47px) to the timeline). A fully clipped box is a real miss. */
  timeline.parentElement = { _style: { display: "block", visibility: "visible", opacity: "1", clipPath: "inset(10px)" },
    getBoundingClientRect: () => ({ width: 100, height: 100 }) };
  assert.equal(reader.read().ok, true, "partial inset keeps the physical surface");
  timeline.parentElement._style.clipPath = "inset(100%)";
  assert.equal(reader.read().reason, "no_surface");
  timeline.parentElement = { _style: { display: "block", visibility: "visible", opacity: "1", overflowX: "hidden", overflowY: "hidden" },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 50, height: 100 }) };
  const clippedParent = reader.read();
  assert.equal(clippedParent.ok, true);
  assert.ok(clippedParent.snapshot.surfaces.every(s => s.rect.x + s.rect.width <= 50));
  timeline.parentElement = null;
  composer.getBoundingClientRect = () => ({ left: 20, top: 60, width: 0, height: 30 });
  assert.equal(reader.read().reason, "no_surface");
});

test("workspace exposes continuous Ground, continuous Composer and independent chip Capsule surfaces", () => {
  function element(left, top, width, height, attrs = {}) {
    return { isConnected: true, closest: () => null, getAttribute: k => attrs[k] || null, getBoundingClientRect: () => ({ left, top, width, height }) };
  }
  const root = element(0, 0, 1200, 800), timeline = element(0, 40, 1200, 760), dock = element(160, 540, 880, 260);
  const card = element(160, 600, 880, 180);
  const caps = [
    element(400, 550, 105, 36, { "data-status-capsule": "todo" }),
    element(515, 550, 230, 36, { "data-status-capsule": "git" })
  ];
  root.querySelectorAll = () => [timeline]; timeline.querySelector = () => dock; timeline.querySelectorAll = () => [];
  dock.querySelector = () => card; dock.querySelectorAll = () => caps;
  const document = { visibilityState: "visible", hasFocus: () => true, querySelector: () => root };
  const window = { innerWidth: 1200, innerHeight: 800, getComputedStyle: el => ({ display: "block", visibility: "visible", opacity: "1", borderRadius: el === caps[1] ? "9999px" : "16px" }) };
  const gate = { verified: true, mobile: false, covered: false, modal: false, viewKind: "workspace", appearance: "dark", capabilities: [], channels: [], scope: "workspace" };
  const reader = core.zuThemeCreateHostReader({ document, window, readGate: () => gate });
  const surfaces = reader.read().snapshot.surfaces;
  const composer = surfaces.find(s => s.role === "composer");
  const capsules = surfaces.filter(s => s.role === "capsule");
  const ground = surfaces.find(s => s.role === "ground");
  assert.ok(composer && capsules.length === 2 && ground, "all three independent surfaces registered");
  assert.equal(composer.kind, "ledge"); assert.equal(composer.rect.y + composer.rect.height, 600);
  assert.equal(composer.raised, undefined);
  assert.equal(composer.occluders.length, 2);
  /* Registration order is preserved within the kind sort: todo first, then git — every
   * chip-sized capsule gets its own micro-surface now, not just git. */
  assert.equal(capsules[0].kind, "capsule"); assert.equal(capsules[0].subtype, "todo");
  assert.equal(capsules[0].rect.x, 400); assert.equal(capsules[0].rect.width, 105);
  assert.equal(capsules[1].kind, "capsule"); assert.equal(capsules[1].subtype, "git");
  assert.equal(capsules[1].rect.x, 515); assert.equal(capsules[1].rect.width, 230);
  assert.equal(capsules[1].radii.tl, 18); assert.equal(capsules[1].allowed.pet, true); assert.equal(capsules[1].allowed.vehicle, true);
  assert.equal(ground.kind, "floor"); assert.equal(ground.rect.x, 0); assert.equal(ground.rect.width, 1184);
  assert.equal(ground.rect.y + ground.rect.height, 800);
  assert.equal(ground.occluders.length, 1);
  gate.scope = "composer";
  const compScope = reader.read().snapshot.surfaces;
  assert.equal(compScope.some(s => s.role === "ground"), false);
  assert.equal(compScope.some(s => s.role === "composer"), true);
  assert.equal(compScope.some(s => s.role === "capsule"), true);
  caps.length = 0;
  assert.equal(reader.read().snapshot.surfaces.some(s => s.role === "capsule"), false);
});

test("plugin stat chips (.zu-caps [data-zu-key]) get the Git-capsule treatment; oversized cards stay out", () => {
  function element(left, top, width, height, attrs = {}) {
    return { isConnected: true, closest: () => null, getAttribute: k => attrs[k] || null, getBoundingClientRect: () => ({ left, top, width, height }) };
  }
  const root = element(0, 0, 1200, 800), timeline = element(0, 40, 1200, 760), dock = element(160, 540, 880, 260);
  const card = element(160, 600, 880, 180);
  const caps = [
    element(300, 550, 90, 32, { "data-zu-key": "speed" }),          /* plugin chip -> zu.speed */
    element(650, 510, 200, 90),                                     /* card-sized container -> occluder only */
    element(515, 550, 230, 36, { "data-status-capsule": "git" })    /* host capsule -> git */
  ];
  /* Real plugin shape: .zu-caps/.zu-main wrappers are display:contents (no box) yet declare
   * overflow — the clip walk must not intersect the chip with their empty 0x0 rect. */
  const contents = { isConnected: true, closest: () => null, getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }), __zuContents: true };
  caps[0].parentElement = contents;
  root.querySelectorAll = () => [timeline]; timeline.querySelector = () => dock; timeline.querySelectorAll = () => [];
  dock.querySelector = () => card; dock.querySelectorAll = () => caps;
  const document = { visibilityState: "visible", hasFocus: () => true, querySelector: () => root };
  const window = { innerWidth: 1200, innerHeight: 800, getComputedStyle: el => el && el.__zuContents
    ? { display: "contents", overflowX: "hidden", overflowY: "hidden", visibility: "visible", opacity: "1" }
    : { display: "block", visibility: "visible", opacity: "1", borderRadius: "16px" } };
  const gate = { verified: true, mobile: false, covered: false, modal: false, viewKind: "workspace", appearance: "dark", capabilities: [], channels: [], scope: "workspace" };
  const reader = core.zuThemeCreateHostReader({ document, window, readGate: () => gate });
  const surfaces = reader.read().snapshot.surfaces;
  const caps2 = surfaces.filter(s => s.role === "capsule");
  assert.equal(caps2.length, 2, "chip and git register, the 90px card does not");
  assert.equal(caps2[0].subtype, "zu.speed");
  assert.equal(caps2[0].rect.x, 300); assert.equal(caps2[0].rect.width, 90);
  assert.equal(caps2[0].maxDepth !== null && Number.isFinite(caps2[0].maxDepth), true, "snow cap depth derived from pill height");
  const composer = surfaces.find(s => s.role === "composer");
  const zuOcc = composer.occluders.find(o => o.role === "capsule.zu.speed");
  assert.ok(zuOcc, "plugin chip is a Composer occluder so the drift caps beneath it");
  assert.equal(zuOcc.x, 300); assert.equal(zuOcc.width, 90);
  assert.ok(composer.occluders.some(o => o.role === "queue"), "card stays a plain occluder");
});

test("composer restricts snow to the dock perimeter and window adds only an empty sidebar edge", () => {
  function element(left, top, width, height) {
    return { isConnected: true, closest: () => null, getBoundingClientRect: () => ({ left, top, width, height }) };
  }
  const root = element(0, 0, 1200, 800), timeline = element(240, 48, 960, 752), dock = element(400, 300, 500, 200);
  const scroll = element(0, 180, 240, 520), content = element(0, 180, 240, 160);
  scroll.firstElementChild = content; scroll.children = [content];
  root.querySelectorAll = () => [timeline]; root.querySelector = () => scroll;
  timeline.querySelector = () => dock; timeline.querySelectorAll = () => [];
  const document = { visibilityState: "visible", hasFocus: () => true, querySelector: () => root, elementFromPoint: () => scroll };
  const window = { innerWidth: 1200, innerHeight: 800, getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }) };
  const gate = { verified: true, mobile: false, covered: false, modal: false, viewKind: "workspace", appearance: "light", capabilities: [], channels: [], scope: "composer" };
  const reader = core.zuThemeCreateHostReader({ document, window, readGate: () => gate });
  const composer = reader.read().snapshot;
  assert.equal(composer.surfaces.length, 4);
  const ledges = composer.surfaces.filter(surface => surface.kind === "ledge");
  assert.equal(ledges.length, 1);
  assert.deepEqual({ ...ledges[0].rect }, { x: 400, y: 236, width: 500, height: 64 });
  assert.ok(composer.surfaces.filter(surface => surface.kind === "floor").every(({ rect }) => rect.y + rect.height === 564));
  dock.getBoundingClientRect = () => ({ left: 412, top: 304, width: 520, height: 200 });
  const resized = reader.read().snapshot;
  assert.deepEqual(resized.surfaces.map(s => s.id).sort(), composer.surfaces.map(s => s.id).sort());
  const physics = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "10-snow-physics.js"), "utf8"), physics);
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "17-mpm-solver.js"), "utf8"), physics);
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "18-mpm-patches.js"), "utf8"), physics);
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "16-wind-field.js"), "utf8"), physics);
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "17-mpm-solver.js"), "utf8"), physics);
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "18-mpm-patches.js"), "utf8"), physics);
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "22-mpm-history.js"), "utf8"), physics);
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "23-patch-finalize.js"), "utf8"), physics);
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "24-mpm-auto-mode.js"), "utf8"), physics);
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "48-render-report.js"), "utf8"), physics);
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "28-cornice.js"), "utf8"), physics);
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "29-avalanche.js"), "utf8"), physics);
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "30-plow-dynamics.js"), "utf8"), physics);
  vm.runInContext(fs.readFileSync(path.join(pack.PACK_DIR, "43-decor-layout.js"), "utf8"), physics);   // SnowFX v2：分配器与物理同属一个工厂作用域
  for (const ledgeSnow of [true, false]) {
    const surfaces = resized.surfaces.map(({ id, epoch, kind, rect }) => ({ id, epoch, kind, legal: true,
      x0: rect.x, x1: rect.x + rect.width, top: rect.y, baseY: rect.y + rect.height }));
    const scene = physics.zuSnowCreateSimulation({ width: 1200, height: 800, surfaces, ledgeSnow, maxDepth: 24 });
    const region = surfaces.findIndex(s => s.kind === "ledge");
    assert.ok(scene.spawn({ region, x: 500, y: 294, vx: 0, vy: 900, mass: 5, layer: 1 }));
    scene.advance(1 / 60);
    assert.equal(scene.snapshot().piles[region].heights.some(h => h > 0), ledgeSnow);
    assert.equal(scene.snapshot().landedFlakes, ledgeSnow ? 1 : 0);
  }
  for (const { rect } of composer.surfaces) {
    assert.ok(rect.x >= 336 && rect.y >= 236 && rect.x + rect.width <= 964 && rect.y + rect.height <= 564);
    assert.ok(rect.x + rect.width <= 400 || rect.x >= 900 || rect.y + rect.height <= 300 || rect.y >= 500);
  }
  gate.scope = "workspace"; assert.equal(reader.isCurrent(composer), false);
  assert.ok(reader.read().snapshot.surfaces.every(region => region.rect.x >= 240));
  gate.scope = "window";
  const expanded = reader.read().snapshot.surfaces;
  assert.equal(expanded.length, 4); assert.ok(expanded.some(region => region.sourceId === "sidebar.empty" && region.rect.y >= 348));
  document.elementFromPoint = () => content;
  assert.ok(reader.read().snapshot.surfaces.every(region => region.rect.x >= 240));
  gate.scope = "desktop"; assert.equal(reader.read().reason, "unsupported_scope");
});

test("host watch parks synchronously, coalesces reads and releases every resource", () => {
  function target() {
    const events = new Map();
    return { events, addEventListener(name, fn) { events.set(name, fn); }, removeEventListener(name) { events.delete(name); } };
  }
  const doc = Object.assign(target(), { visibilityState: "visible", hasFocus: () => true, body: {}, documentElement: {} });
  const win = target(), frames = new Map(), unsafe = [], snapshots = [];
  let next = 0, invalidated = 0, mutation, resize;
  win.requestAnimationFrame = fn => { frames.set(++next, fn); return next; };
  win.cancelAnimationFrame = id => frames.delete(id);
  class Observer { constructor(fn) { this.fn = fn; this.closed = false; this.observed = []; } observe(node, options) { this.observed.push([node, options]); } disconnect() { this.closed = true; } }
  class MO extends Observer { constructor(fn) { super(fn); mutation = this; } }
  class RO extends Observer { constructor(fn) { super(fn); resize = this; } }
  const reader = { read: () => ({ ok: true }), invalidate: () => { invalidated++; } };
  const root = { isConnected: true, parentElement: { parentElement: null } };
  const watcher = core.zuThemeCreateHostWatch({ document: doc, window: win, reader, roots: [root],
    MutationObserver: MO, ResizeObserver: RO, onUnsafe: reason => unsafe.push(reason), onSnapshot: result => snapshots.push(result) });
  assert.equal(doc.events.size, 0);
  assert.equal(watcher.start(), true);
  assert.ok(mutation.observed.some(([node, options]) => node === root && options.subtree && options.childList && options.characterData));
  assert.ok(mutation.observed.some(([node, options]) => node === root.parentElement && options.childList && options.attributes));
  const meter = { type: "attributes", attributeName: "style", target: { tagName: "I", style: ["width"], matches: selector => selector === ".zu-rc-mstack > .zu-rc-track > i" } };
  mutation.fn([meter, meter]); assert.deepEqual(unsafe, ["start"]);
  const petActor = { type: "attributes", attributeName: "style", target: { tagName: "DIV", closest: selector => selector.includes(".zu-mascot-stage") ? {} : null } };
  mutation.fn([petActor]); assert.deepEqual(unsafe, ["start"]);
  win.events.get("scroll")(); win.events.get("scroll")();
  assert.equal(frames.size, 1);
  assert.deepEqual(unsafe, ["start", "scroll", "scroll"]);
  const staleFrame = [...frames.values()][0];
  doc.visibilityState = "hidden"; doc.events.get("visibilitychange")();
  assert.equal(frames.size, 0);
  doc.visibilityState = "visible"; doc.events.get("visibilitychange")();
  assert.equal(frames.size, 1);
  staleFrame();
  assert.equal(snapshots.length, 0);
  win.events.get("scroll")();
  assert.equal(frames.size, 1);
  const frame = [...frames.values()][0]; frames.clear(); frame();
  assert.equal(snapshots.length, 1);
  const beforeText = unsafe.length;
  for (let index = 0; index < 100; index++) mutation.fn([{ type: "characterData" }]);
  mutation.fn([{ type: "childList", addedNodes: [{ nodeType: 3 }], removedNodes: [{ nodeType: 3 }] }]);
  assert.equal(unsafe.length, beforeText); assert.equal(invalidated, 0); assert.equal(frames.size, 1);
  const textFrame = [...frames.values()][0]; frames.clear(); textFrame();
  assert.equal(snapshots.length, 2);
  assert.equal(doc.events.has("visibilitychange"), true);
  mutation.fn();
  assert.equal(invalidated, 1);
  root.parentElement = { parentElement: null };
  const detachedFrame = [...frames.values()][0]; frames.clear(); detachedFrame();
  assert.equal(unsafe.at(-1), "detached");
  assert.equal(invalidated, 3);
  assert.equal(snapshots.length, 2);
  watcher.dispose(); watcher.dispose();
  assert.equal(doc.events.size, 0);
  assert.equal(win.events.size, 0);
  assert.equal(frames.size, 0);
  assert.equal(mutation.closed, true);
  assert.equal(resize.closed, true);
});

/* Z11: pill status-bar mode applies clip-path:inset(0 0 47px) to the timeline (syncPillClip).
 * That only clips painting; the three SnowTale surfaces must still register with their real
 * geometry and must not be pushed below the 47px cut. */
test("Z11 pill-mode inset(0 0 47px) keeps Ground/Composer/Capsule geometry intact", () => {
  function element(left, top, width, height, attrs = {}) {
    return { isConnected: true, closest: () => null, getAttribute: k => attrs[k] || null, getBoundingClientRect: () => ({ left, top, width, height }) };
  }
  const root = element(0, 0, 1200, 800), timeline = element(0, 40, 1200, 760);
  const dock = element(160, 540, 880, 260), card = element(160, 600, 880, 180);
  const caps = [element(400, 550, 105, 36, { "data-status-capsule": "todo" }),
    element(515, 550, 230, 36, { "data-status-capsule": "git" })];
  root.querySelectorAll = () => [timeline]; timeline.querySelector = () => dock; timeline.querySelectorAll = () => [];
  dock.querySelector = () => card; dock.querySelectorAll = () => caps;
  /* Pill mode: the timeline's clip cuts 47px off the bottom but leaves the composer visible. */
  timeline.parentElement = { _style: { display: "block", visibility: "visible", opacity: "1", clipPath: "inset(0px 0px 47px)" },
    getBoundingClientRect: () => ({ left: 0, top: 40, width: 1200, height: 760 }) };
  const document = { visibilityState: "visible", hasFocus: () => true, querySelector: () => root };
  const window = { innerWidth: 1200, innerHeight: 800, getComputedStyle: el => {
    if (el === timeline.parentElement) return { display: "block", visibility: "visible", opacity: "1", clipPath: "inset(0px 0px 47px)" };
    return { display: "block", visibility: "visible", opacity: "1", borderRadius: el === caps[1] ? "9999px" : "16px" };
  } };
  const gate = { verified: true, mobile: false, covered: false, modal: false, viewKind: "workspace", appearance: "dark", capabilities: [], channels: [], scope: "workspace" };
  const reader = core.zuThemeCreateHostReader({ document, window, readGate: () => gate });
  const result = reader.read();
  assert.equal(result.ok, true, "pill clip must not remove the workspace");
  const surfaces = result.snapshot.surfaces;
  assert.equal(surfaces.filter(s => s.role === "ground").length, 1);
  assert.equal(surfaces.filter(s => s.role === "composer").length, 1);
  assert.equal(surfaces.filter(s => s.role === "capsule").length, 2, "todo and git both register chip capsules");
  const composer = surfaces.find(s => s.role === "composer");
  assert.ok(composer.rect.y + composer.rect.height <= 800, "composer stays inside the viewport");
  assert.ok(composer.rect.height > 0, "composer keeps a real height");
});

/* Z09: the SnowTale theme must never edit or clear the host Dock's ::after gradient or the
 * plugin's own pill clip-path. It only reads them (via getComputedStyle) and keeps its own
 * canvas in a separate layer. This static contract guards against a future "fix" that reaches
 * into the host stylesheet to make snow visible. */
test("Z09 SnowTale never rewrites host Dock ::after or the plugin pill clip-path", () => {
  const files = ["05-host.js", "06-host-watch.js", "11-render.js", "15-snow-pack.js", "13-engine-bridge.js"];
  for (const file of files) {
    const src = pack.fragmentSource(file);
    assert.equal(/::after|::before/.test(src), false, file + " must not touch pseudo-elements");
    assert.equal(/insertRule|deleteRule|styleSheets/.test(src), false, file + " must not edit host stylesheets");
    assert.equal(/clipPath\s*=\s*""/.test(src), false, file + " must not clear the host clip-path");
  }
});

/* ---------- 2026-12-24 真机：打开模型列表（Radix Popover modal:true）雪堆立马清空 ----------
 * hideOthers 给工作区各分支挂 aria-hidden="true" 并给自己的标记 data-aria-hidden="true"（时间线根本身不被标，
 * 网关看不到），reader 的 visible() 把输入壳与芯片判成不可见 → hasCard=false → 雪檐、芯片帽、地面整块承载面
 * 换成 4 条 dock 边条。豁免只认「带标记的 aria-hidden＋弹层壳在文档里」；不带标记的 aria-hidden 与 inert 照旧隐藏。
 * opts：{ tagged, untagged, inert, farInert, poppers }。命中节点带 parentElement 链，模拟「被豁免的命中之外还有更远的命中」。 */
function hiddenByPopupWorld(opts) {
  opts = opts || {};
  function hit(kind, above) {
    const h = {
      hasAttribute: (n) => (n === "inert" ? kind === "inert" || kind === "inertTagged" : n === "data-aria-hidden" ? kind === "tagged" || kind === "inertTagged" : n === "aria-hidden" ? kind !== "inert" : false),
      getAttribute: (n) => (n === "data-aria-hidden" && (kind === "tagged" || kind === "inertTagged") ? "true" : n === "aria-hidden" && kind !== "inert" ? "true" : (kind === "inert" || kind === "inertTagged") && n === "inert" ? "" : null),
      parentElement: above || null,
    };
    h.closest = (sel) => (sel.indexOf("inert") < 0 ? null : h);   // 自身即命中；再往上由调用方经 parentElement 续查
    return h;
  }
  const far = opts.farInert ? hit("inert", null) : null;
  const near = hit(opts.inertTagged ? "inertTagged" : opts.inert ? "inert" : opts.tagged ? "tagged" : opts.untagged ? "untagged" : "none", far);
  function element(left, top, width, height, hiddenKind) {
    const el = { isConnected: true, getBoundingClientRect: () => ({ left, top, width, height }) };
    el.closest = (sel) => {
      if (!hiddenKind || sel.indexOf("inert") < 0) return null;
      return near;
    };
    return el;
  }
  const kind = (opts.inert || opts.inertTagged) ? "inert" : (opts.tagged || opts.untagged) ? "ah" : null;
  const root = element(0, 0, 1200, 800, null), timeline = element(240, 48, 960, 752, null), dock = element(400, 300, 500, 200, null);   // dock 本身可见（真机被标的是输入壳与芯片的祖先）
  const card = element(412, 304, 476, 160, kind), chip = element(420, 268, 90, 32, kind), git = element(560, 268, 90, 32, kind);
  const caps = [chip, git]; chip.getAttribute = (n) => (n === "data-zu-key" ? "speed" : null); chip.classList = { contains: () => false };
  git.getAttribute = (n) => (n === "data-zu-key" ? "git" : null); git.classList = { contains: () => false };
  root.querySelectorAll = () => [timeline]; timeline.querySelector = () => dock; timeline.querySelectorAll = () => [];
  dock.querySelector = () => card; dock.querySelectorAll = () => caps;
  const document = { visibilityState: "visible", hasFocus: () => true, querySelector: () => root, elementFromPoint: () => null,
    querySelectorAll: (sel) => (sel === "[data-radix-popper-content-wrapper]" ? (opts.poppers || []) : []) };
  const window = { innerWidth: 1200, innerHeight: 800, getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1", borderRadius: "16px" }) };
  const gate = { verified: true, mobile: false, covered: false, modal: false, viewKind: "workspace", appearance: "dark", capabilities: [], channels: [], scope: "workspace" };
  return core.zuThemeCreateHostReader({ document, window, readGate: () => gate });
}
const shell = [{}];
const rolesOf = (r) => r.snapshot.surfaces.map((s) => s.role);

test("打开 Radix 锚定弹层：带 hideOthers 标记的祖先不再让输入壳与芯片不可见，雪檐/芯片帽/地面保留（2026-12-24 真机）", () => {
  const open = hiddenByPopupWorld({ tagged: true, poppers: shell }).read();
  assert.equal(open.ok, true);
  const roles = rolesOf(open);
  assert.ok(roles.includes("composer"), "输入壳雪檐保留");
  assert.equal(roles.filter((r) => r === "capsule").length, 2, "两颗芯片的雪帽微表面保留");
  assert.ok(open.snapshot.surfaces.some((s) => s.id === "timeline.1.ground" && s.kind === "floor"), "地面保留");
  assert.equal(open.snapshot.surfaces.some((s) => /dock-(top|left|bottom|right)/.test(s.id)), false, "不再退化成 dock 边条");
});

test("豁免只认带标记的祖先：不带标记的 aria-hidden、弹层壳不在场、inert（含更远的 inert）仍判不可见", () => {
  const lost = (r) => { assert.equal(r.ok, true); assert.equal(rolesOf(r).includes("composer"), false, "雪檐不在"); assert.equal(rolesOf(r).some((x) => x === "capsule"), false, "芯片帽不在"); };
  /* Tooltip／DropdownMenu 也用同一个弹层壳但不跑 hideOthers：宿主自己藏起来的视图（aria-hidden 不带标记）不能被顺带放行 */
  lost(hiddenByPopupWorld({ untagged: true, poppers: shell }).read());
  lost(hiddenByPopupWorld({ tagged: true, poppers: [] }).read(), "弹层已关：标记随之撤销，维持原保护");
  lost(hiddenByPopupWorld({ inert: true, poppers: shell }).read());
  /* inert 先判：节点同时带 inert 与 hideOthers 标记时，不能因为「带标记」被放行 */
  lost(hiddenByPopupWorld({ inertTagged: true, poppers: shell }).read());
  /* closest 只给最近一个命中：被豁免的 aria-hidden 之外还有更远的 inert，逐层往上仍要判隐藏 */
  lost(hiddenByPopupWorld({ tagged: true, poppers: shell, farInert: true }).read());
});
