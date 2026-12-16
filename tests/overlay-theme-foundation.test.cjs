"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { readOverlaySource } = require("./helpers/overlay-extract.cjs");

const source = fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-core.js"), "utf8");
const core = vm.createContext({});
vm.runInContext(source, core);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-config.js"), "utf8"), core);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-client.js"), "utf8"), core);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-host.js"), "utf8"), core);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-host-watch.js"), "utf8"), core);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-runtime.js"), "utf8"), core);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-native.js"), "utf8"), core);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-coordinator.js"), "utf8"), core);

test("statistics re-pin to the current generation after expired_source on ANY branch (A06-01 楔死修复)", () => {
  /* 2.1 A06-01 契约变更：expired_source 在「已钉 admission」分支同样删除 admission → 下一拍重 get
   * 重 Pin 到当前 generation。旧契约（lost receipt 后永钉原 generation）正是 exp1 场景 B 的楔死根因：
   * clear 后 seq=1 批永带旧 generation 重发、永被拒、管线永停 unsaved。重 Pin 语义与 v803 get 分支
   * 既有自愈一致（在途未落盘批次以当前 generation 落账），非放宽——unavailable（丢失回执）仍不删
   * admission（observed[1..2]=5,5 钉住不动），只有服务端明确的 expired 才换钉。 */
  const observed = [];
  let generation = 4, reply;
  const client = core.zuThemeCreateClient({ target: {}, contract: core.zuThemeConfigContract(), isAvailable: () => true,
    request(action, payload, done) {
      if (action === "theme-stats-add") { observed.push(payload.batch.generation); done(reply); }
      else done({ ok: true, generation });
      return "request";
    } });
  client.start();
  const batch = { seq: 1 };
  for (const error of ["expired_source", "unavailable", "expired_source", "expired_source"]) {
    reply = { ok: false, error }; client.stats("add", batch, () => {}); generation++;
  }
  assert.deepEqual(observed, [4, 5, 5, 7]);   // expired(4)→重 Pin 5；unavailable 不动钉；expired(5)→重 Pin 7；expired(7)→删钉（下次重 Pin 8）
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

test("workspace gate distinguishes hidden portal shells from visible covers and rejects ambiguous hosts", () => {
  const node = child => ({ isConnected: true, checkVisibility: () => true, closest: () => null, querySelector: () => child,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200 }) });
  const frame = node(node()), root = node(node(frame)), portal = node();
  const roots = [root], covers = [portal];
  const doc = { visibilityState: "visible", hasFocus: () => true, documentElement: { classList: { contains: () => true } },
    querySelectorAll: selector => selector.startsWith("[data-root-") ? roots : covers };
  const win = { innerWidth: 800, innerHeight: 600, matchMedia: () => ({ matches: false }) };
  const read = () => core.zuThemeReadWorkspaceGate(doc, win, false, false);
  portal.checkVisibility = () => false;
  assert.equal(read().covered, false); assert.equal(read().appearance, "dark");
  portal.checkVisibility = () => true; assert.equal(read().covered, true);
  /* A parked plugin sandbox webview keeps a layout box but must not suspend the scene forever. */
  portal.tagName = "WEBVIEW"; portal.closest = sel => sel === '[data-sandbox-page-parking="true"]' ? {} : null;
  assert.equal(read().covered, false);
  portal.closest = () => null; assert.equal(read().covered, true);
  portal.tagName = "DIV"; portal.closest = () => null;
  portal.getBoundingClientRect = () => ({ width: 0, height: 0 }); assert.equal(read().covered, false);
  /* VisibleClip: pill-mode inset(0 0 47px) on the timeline must not hide the composer. */
  const box = { getBoundingClientRect: () => ({ width: 1000, height: 1140 }) };
  assert.equal(core.zuThemeClipLeavesArea("inset(0px 0px 47px)", box), true);
  assert.equal(core.zuThemeClipLeavesArea("inset(100%)", box), false);
  assert.equal(core.zuThemeClipLeavesArea("inset(600px 0 600px 0)", box), false);
  assert.equal(core.zuThemeClipLeavesArea("circle(50%)", box), true, "non-inset shapes stay permissive");
  assert.equal(core.zuThemeClipLeavesArea("inset(calc(1px + 2%) 0 0 0)", box), true, "calc stays permissive");
  roots.push(root); assert.equal(read().verified, false); roots.pop();
  frame.isConnected = false; assert.equal(read().verified, false); frame.isConnected = true;
  /* 用户明确要求失焦后持续播放，仅在页面不可见（hidden）时停止验证。 */
  doc.hasFocus = () => false; assert.equal(read().verified, true);
  doc.visibilityState = "hidden"; assert.equal(read().verified, false);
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

test("theme and PC4 production slot transfer without bypassing ownership", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-env-lease.js"), "utf8");
  const pet = {}, slot = { holder: pet };
  pet.ownsSlot = () => slot.holder === pet;
  let disposed = 0, stale = false;
  const context = vm.createContext({ MY_GEN: 7, PC4_ENV_FX_SLOT: slot, zuMascotEnvFx: pet,
    stale: () => stale, zuMascotEnvFxDispose() { disposed++; slot.holder = null; } });
  vm.runInContext(source, context);
  const first = context.zuThemeEnvAcquire("snow", 7, () => {});
  assert.equal(first.ok, true);
  assert.equal(disposed, 1);
  assert.equal(slot.holder, first.token);
  assert.equal(context.zuThemeEnvAcquire("another", 7, () => {}).reason, "lease_busy");
  assert.equal(context.zuThemeEnvRelease(first.token), true);
  let next;
  next = context.zuThemeEnvAcquire("new", 7, () => context.zuThemeEnvRelease(next.token));
  assert.equal(context.zuThemeEnvRelease(first.token), false);
  assert.equal(slot.holder, next.token);
  context.zuThemeEnvDispose();
  assert.equal(slot.holder, null);
  stale = true;
  assert.equal(context.zuThemeEnvAcquire("old", 7, () => {}).reason, "stale_generation");
});

test("covered state parks PC4 and does not dispose a foreign slot owner", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-env-lease.js"), "utf8");
  const pet = {}, foreign = {}, slot = { holder: pet };
  pet.ownsSlot = () => slot.holder === pet;
  let disposed = 0;
  const context = vm.createContext({ MY_GEN: 1, PC4_ENV_FX_SLOT: slot, zuMascotEnvFx: pet,
    stale: () => false, zuMascotEnvFxDispose() { disposed++; slot.holder = null; } });
  vm.runInContext(source, context);
  assert.equal(context.zuThemeEnvSetCovered(1, true), true);
  assert.equal(disposed, 1);
  assert.equal(context.zuThemeEnvOwnsSlot(), true);
  assert.equal(context.zuThemeEnvAcquire("snow", 1, () => {}).reason, "covered");
  assert.equal(context.zuThemeEnvSetCovered(1, false), true);
  slot.holder = foreign;
  assert.equal(context.zuThemeEnvAcquire("snow", 1, () => {}).reason, "lease_busy");
  assert.equal(slot.holder, foreign);
  assert.equal(disposed, 1);
});

test("covered foreground only suspends: the settings preview keeps its lease and no scene is revoked", () => {
  const slot = { holder: null }, ctx = vm.createContext({ MY_GEN: 7, stale: () => false, PC4_ENV_FX_SLOT: slot });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-env-lease.js"), "utf8"), ctx);
  ctx.zuThemeEnvSetCovered(7, true, true);
  assert.equal(ctx.zuThemeEnvAcquire("snow", 7, () => {}).reason, "covered");
  const preview = ctx.zuThemeEnvAcquire("theme.preview", 7, () => ctx.zuThemeEnvRelease(preview.token));
  assert.ok(preview.ok); ctx.zuThemeEnvSetCovered(7, true, true); assert.equal(slot.holder, preview.token);
  /* Another modal must not revoke the live scene: the lease survives so uncovering resumes
   * without rebuilding Pixi (the old revoke caused a visible blink on every dialog). */
  ctx.zuThemeEnvSetCovered(7, true, false); assert.equal(slot.holder, preview.token);
  assert.equal(ctx.zuThemeEnvAcquire("theme.preview", 7, () => {}).reason, "covered");
  assert.ok(ctx.zuThemeEnvOwnsSlot()); ctx.zuThemeEnvSetCovered(7, false); assert.equal(ctx.zuThemeEnvOwnsSlot(), true);
  ctx.zuThemeEnvRelease(preview.token); assert.equal(ctx.zuThemeEnvOwnsSlot(), false);
});

test("covered state keeps the theme lease so the scene survives a modal", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-env-lease.js"), "utf8");
  const slot = { holder: null }, events = [];
  const context = vm.createContext({ MY_GEN: 1, PC4_ENV_FX_SLOT: slot, stale: () => false });
  vm.runInContext(source, context);
  let lease;
  lease = context.zuThemeEnvAcquire("snow", 1, () => { events.push(slot.holder === lease.token); context.zuThemeEnvRelease(lease.token); });
  assert.equal(context.zuThemeEnvSetCovered(1, true), true);
  assert.deepEqual(events, []);
  assert.equal(slot.holder, lease.token);
  assert.equal(context.zuThemeEnvOwnsSlot(), true);
  assert.equal(context.zuThemeEnvSetCovered(1, false), true);
  context.zuThemeEnvRelease(lease.token);
  const broken = context.zuThemeEnvAcquire("snow", 1, () => { throw new Error("failure"); });
  assert.ok(broken.ok);
  /* No revoke on covered: a throwing revoke callback is never reached, the lease stays. */
  assert.equal(context.zuThemeEnvSetCovered(1, true), true);
  assert.equal(slot.holder, broken.token);
  assert.equal(context.zuThemeEnvOwnsSlot(), true);
  context.zuThemeEnvRelease(broken.token);
  context.zuThemeEnvDispose();
});

test("runtime foreground keeps the PC4 slot and the live scene across a covered modal", async () => {
  const slot = { holder: null }, events = [];
  const context = vm.createContext({ MY_GEN: 1, PC4_ENV_FX_SLOT: slot, stale: () => false });
  for (const file of ["05-theme-core.js", "05-theme-env-lease.js", "05-theme-runtime.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay", file), "utf8"), context);
  }
  const registry = context.zuThemeRegistry();
  const info = { ...manifest("test.foreground"), channels: ["foreground"] };
  registry.register({ manifest: info, validateSettings: () => true, create: () => ({
    prepare(ctx) { ctx.scope.defer(() => events.push(slot.holder ? "resource-before-lease" : "resource-after-lease")); },
    mount() { events.push("mount"); }, dispose() { events.push("dispose"); }
  }) });
  const runtime = context.zuThemeRuntime({ registry, broker: context.zuThemeProductionBroker(), generation: 1,
    AbortController, isCurrent: () => true });
  const config = { revision: 1, activeThemeId: "test.foreground", settings: {} };
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["foreground"], visible: true, focused: true };
  assert.equal(slot.holder, null);
  assert.equal((await runtime.reconcile(config, host)).ok, true);
  assert.ok(slot.holder);
  assert.equal(context.zuThemeEnvSetCovered(1, true), true);
  /* Covered only hides: no dispose, lease survives, runtime reports suspended. */
  assert.deepEqual(events, ["mount"]);
  assert.ok(slot.holder);
  assert.equal(context.zuThemeEnvSetCovered(1, false), true);
  assert.equal((await runtime.reconcile(config, host)).ok, true);
  assert.deepEqual(events, ["mount"]);
  runtime.shutdown();
  assert.equal(slot.holder, null);
  assert.deepEqual(events, ["mount", "dispose", "resource-before-lease"]);
  let finishMount, pendingDisposed = 0, lateResourceReleased = 0;
  const secondRegistry = context.zuThemeRegistry();
  secondRegistry.register({ manifest: info, validateSettings: () => true, create: () => ({
    prepare() {}, mount(ctx) { return new Promise(resolve => { finishMount = resolve; }).then(() => { ctx.scope.defer(() => { lateResourceReleased++; }); }); }, dispose() { pendingDisposed++; }
  }) });
  const second = context.zuThemeRuntime({ registry: secondRegistry, broker: context.zuThemeProductionBroker(), generation: 1,
    AbortController, isCurrent: () => true });
  const pending = second.reconcile(config, host);
  await Promise.resolve();
  assert.ok(slot.holder);
  assert.equal(context.zuThemeEnvSetCovered(1, true), true);
  /* In-flight mount is not aborted by a modal either: the lease stays, the scene suspends
   * once mounted. This is what keeps the canvas from blinking on dialog open/close. */
  assert.equal(pendingDisposed, 0);
  assert.ok(slot.holder);
  finishMount();
  assert.equal((await pending).ok, true);
  assert.equal(lateResourceReleased, 0);
  second.shutdown();
  assert.equal(lateResourceReleased, 1);
  assert.equal(second.status().reason, null);
  context.zuThemeEnvSetCovered(1, false);
});

test("runtime host-only mutation hot-updates geometry without remounting the provider", async () => {
  const context = vm.createContext({ MY_GEN: 1, PC4_ENV_FX_SLOT: { holder: null }, stale: () => false });
  for (const file of ["05-theme-core.js", "05-theme-env-lease.js", "05-theme-runtime.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay", file), "utf8"), context);
  }
  const registry = context.zuThemeRegistry();
  const events = [];
  registry.register({ manifest: { ...manifest("test.hotgeo"), channels: ["foreground"] }, validateSettings: () => true, create: () => ({
    prepare() {}, mount() { events.push("mount"); },
    updateHost(host) { events.push("updateHost:" + host.hardZones.length); return true; },
    dispose() { events.push("dispose"); }
  }) });
  const runtime = context.zuThemeRuntime({ registry, broker: context.zuThemeProductionBroker(), generation: 1,
    AbortController, isCurrent: () => true });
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

function manifest(id, host = "fixture") {
  return { schemaVersion: 1, id, version: "1.0.0", engineApi: 1,
    name: { zh: "测试", en: "Test" }, supportedHosts: [host], channels: ["palette"],
    capabilities: ["test-palette"], requiresPet: false, network: false,
    settingsKey: id, assets: [] };
}

test("coordinator keeps the live scene on unsafe host events and ignores disposed watcher callbacks", async () => {
  const contract = core.zuThemeConfigContract(), registry = core.zuThemeRegistry(), broker = core.zuThemeLeaseBroker();
  const events = [], watchers = [];
  const info = { ...manifest("builtin.snowtale"), settingsKey: "builtin.snowtale" };
  registry.register({ manifest: info, validateSettings: contract.validateSettings, create: () => ({
    prepare(ctx) { ctx.scope.defer(() => events.push("release")); }, mount() { events.push("mount"); }, dispose() { events.push("dispose"); },
    /* Real providers hot-update geometry on host-only changes; without this the runtime would
     * fall back to a full remount (dispose+mount) on every scroll/keystroke. */
    updateHost() { return true; }
  }) });
  registry.freeze();
  const runtime = core.zuThemeRuntime({ registry, broker, generation: 1, AbortController, isCurrent: () => true });
  let listener, unsubscribe = 0;
  const client = { subscribe(fn) { listener = fn; return () => { unsubscribe++; }; }, snapshot: () => contract.defaults() };
  const coordinator = core.zuThemeCreateCoordinator({ client, registry, runtime, contract, createWatch(callbacks) {
    const watcher = { callbacks, start: () => true, invalidate: () => {}, dispose() { events.push("watch-dispose"); } };
    watchers.push(watcher); return watcher;
  } });
  assert.equal(coordinator.start(), true);
  assert.equal(watchers.length, 0);
  const doc = contract.defaults(); doc.revision = 1; doc.activeThemeId = "builtin.snowtale";
  listener(doc);
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true };
  watchers[0].callbacks.onSnapshot({ ok: true, snapshot: host });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.status().effective, "builtin.snowtale");
  watchers[0].callbacks.onUnsafe("covered");
  /* Scrolling/typing/dialog mutations must not tear the scene down (no blink). */
  assert.deepEqual(events, ["mount"]);
  assert.equal(runtime.status().effective, "builtin.snowtale");
  const native = contract.defaults(); native.revision = 2; listener(native);
  assert.equal(watchers.length, 1);
  watchers[0].callbacks.onSnapshot({ ok: true, snapshot: host });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ["mount", "dispose", "release", "watch-dispose"]);
  coordinator.dispose(); coordinator.dispose();
  assert.equal(unsubscribe, 1);
});

test("coordinator releases failed watchers and can create a fresh watcher on a later update", () => {
  const contract = core.zuThemeConfigContract(), doc = contract.defaults(), watchers = [], stopped = [];
  doc.activeThemeId = "builtin.snowtale";
  let listener;
  const coordinator = core.zuThemeCreateCoordinator({ contract,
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
  const contract = core.zuThemeConfigContract(), doc = contract.defaults(), watchers = [], stopped = [];
  doc.activeThemeId = "builtin.snowtale";
  const coordinator = core.zuThemeCreateCoordinator({ contract,
    setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id),
    client: { subscribe(fn) { listener = fn; return () => {}; }, snapshot: () => doc },
    registry: { resolve() { return { ok: true, provider: { manifest: { settingsKey: "builtin.snowtale" } } }; } },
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
  const contract = core.zuThemeConfigContract(), doc = contract.defaults(), watchers = [], stopped = [], timers = [];
  doc.activeThemeId = "builtin.snowtale";
  let seq = 0;
  const coordinator = core.zuThemeCreateCoordinator({ contract,
    setTimeout(fn) { const id = ++seq; timers.push({ id, fn }); return id; },
    clearTimeout(id) { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
    client: { subscribe() { return () => {}; }, snapshot: () => doc },
    registry: { resolve() { return { ok: true, provider: { manifest: { settingsKey: "builtin.snowtale" } } }; } },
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
  const contract = core.zuThemeConfigContract(), doc = contract.defaults(), watchers = [], timers = [];
  doc.activeThemeId = "builtin.snowtale";
  let seq = 0;
  const coordinator = core.zuThemeCreateCoordinator({ contract,
    setTimeout(fn) { const id = ++seq; timers.push({ id, fn }); return id; },
    clearTimeout(id) { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
    client: { subscribe() { return () => {}; }, snapshot: () => doc },
    registry: { resolve() { return { ok: true, provider: { manifest: { settingsKey: "builtin.snowtale" } } }; } },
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

test("switching to native releases the previous scene and acquires no channel", async () => {
  const registry = core.zuThemeRegistry(), broker = core.zuThemeLeaseBroker(), events = [];
  assert.equal(registry.register(core.zuThemeNativeProvider()).ok, true);
  registry.register({ manifest: manifest("test.scene"), validateSettings: () => true, create: () => ({
    prepare(ctx) { ctx.scope.defer(() => events.push("released")); },
    mount() { events.push("mounted"); }, dispose() { events.push("disposed"); }
  }) });
  registry.freeze();
  const host = { hostId: "fixture", capabilities: ["test-palette"], channels: ["palette"], visible: true, focused: true };
  const runtime = core.zuThemeRuntime({ registry, broker, generation: 1, AbortController, isCurrent: () => true });
  assert.equal((await runtime.reconcile({ revision: 1, activeThemeId: "test.scene", settings: {} }, host)).ok, true);
  assert.equal((await runtime.reconcile({ revision: 2, activeThemeId: "builtin.native", settings: {} }, host)).ok, true);
  assert.deepEqual(events, ["mounted", "disposed", "released"]);
  assert.equal(runtime.status().effective, "builtin.native");
  assert.equal(broker.acquire("palette", "other", 1).ok, true);
  assert.equal(core.zuThemeNativeProvider().validateSettings({ unexpected: true }), false);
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

test("V1 config accepts only complete schema values and bounded finite numbers", () => {
  const contract = core.zuThemeConfigContract();
  const doc = { schemaVersion: 1, revision: 0, activeThemeId: "builtin.native", runtime: { quality: "adaptive" },
    packSettings: { "builtin.snowtale": { scope: "workspace", density: 340, flakeSize: 1, wind: 0, maxPileDepth: 24,
      accumulation: true, windowSnow: true, dockSnow: true, cornerSnow: true, blizzard: false, snowballs: true, snowmen: true, autoClear: true, sweepIntervalMin: 3,
      plowStyle: "classic", plowSpeed: 1, trees: true,
      treePlacement: "edges", sleigh: true, santa: true, sleighIntervalMin: 10, sleighRelease: true, bell: false, gifts: true, meteors: true,
      buddyPuppy: 1, buddyPenguin: 1, buddyReindeer: 1, buddyGingerbread: 1, buddyPolarBear: 1, buddyElf: 1 } } };
  assert.equal(contract.validate(doc), true);
  assert.deepEqual(JSON.parse(JSON.stringify(contract.defaults())), doc);
  const request = { protocol: 1, expectedRevision: 0, candidate: {
    activeThemeId: doc.activeThemeId, runtime: doc.runtime, packSettings: doc.packSettings } };
  assert.equal(contract.validateApply(request), true);
  assert.equal(contract.validateApply({ ...request, protocol: 2 }), false);
  assert.equal(contract.validateApply({ ...request, expectedRevision: -1 }), false);
  assert.equal(contract.validateApply({ ...request, candidate: { ...request.candidate, revision: 0 } }), false);
  for (const value of [NaN, Infinity, 0.49, 2.21, "1"]) {
    const copy = structuredClone(doc); copy.packSettings["builtin.snowtale"].plowSpeed = value;
    assert.equal(contract.validate(copy), false);
  }
  for (const mutation of [
    d => { d.revision = -1; }, d => { d.schemaVersion = 2; }, d => { d.enabled = true; },
    d => { delete d.packSettings["builtin.snowtale"].gifts; },
    d => { d.packSettings["builtin.snowtale"].sweepIntervalMin = 2; },
    d => { d.packSettings["builtin.snowtale"].gifts = 0; },
    d => { Object.defineProperty(d.runtime, "__proto__", { value: {}, enumerable: true }); }
  ]) {
    const copy = structuredClone(doc); mutation(copy);
    assert.equal(contract.validate(copy), false);
  }
  for (const value of [0.5, 2.2]) {
    const copy = structuredClone(doc); copy.packSettings["builtin.snowtale"].plowSpeed = value;
    assert.equal(contract.validate(copy), true);
  }
  const fractionalDepth = structuredClone(doc);
  fractionalDepth.packSettings["builtin.snowtale"].maxPileDepth = 24.5;
  assert.equal(contract.validate(fractionalDepth), true);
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

test("theme client accepts monotonic snapshots, preserves conflicts and cleans up callbacks", () => {
  const contract = core.zuThemeConfigContract(), callbacks = {}, forgotten = [], sent = [], target = {}, notices = [];
  let seq = 0;
  const client = core.zuThemeCreateClient({ contract, target, isAvailable: () => true, request(action, body, callback) {
    const id = String(++seq); callbacks[id] = callback; sent.push({ action, body, id }); return id;
  }, forget(id) { forgotten.push(id); delete callbacks[id]; } });
  client.subscribe(doc => notices.push(doc.revision));
  assert.equal(target.__zusageThemeSnapshot, undefined);
  client.start();
  assert.equal(sent[0].action, "theme-get");
  const doc = contract.defaults();
  callbacks[sent[0].id]({ ok: true, doc });
  assert.equal(client.snapshot().revision, 0);
  const newer = JSON.parse(JSON.stringify(doc)); newer.revision = 1;
  target.__zusageThemeSnapshot(newer);
  target.__zusageThemeSnapshot(doc);
  assert.equal(client.snapshot().revision, 1);
  assert.deepEqual(notices, [0, 1]);
  let conflict;
  client.apply(0, { activeThemeId: doc.activeThemeId, runtime: doc.runtime, packSettings: doc.packSettings }, result => { conflict = result; });
  callbacks[sent[1].id]({ ok: false, error: "revision_conflict", doc: newer });
  assert.equal(conflict.error, "revision_conflict");
  client.start();
  const late = callbacks[sent[2].id];
  client.dispose();
  assert.deepEqual(forgotten, [sent[2].id]);
  assert.equal(target.__zusageThemeSnapshot, undefined);
  late({ ok: true, doc: newer });
  assert.equal(client.snapshot(), null);
});

test("theme client broadcasts the ready transition once on the first accepted doc only", () => {
  const contract = core.zuThemeConfigContract(), callbacks = {}, sent = [], target = {};
  let seq = 0;
  const client = core.zuThemeCreateClient({ contract, target, isAvailable: () => true, request(action, body, callback) {
    const id = String(++seq); callbacks[id] = callback; sent.push({ action, id }); return id;
  } });
  const capabilityNotices = [];
  const live = core.zuThemeNotifyCapability;
  core.zuThemeNotifyCapability = function () { capabilityNotices.push(capabilityNotices.length); };
  try {
    client.start();
    assert.equal(sent[0].action, "theme-get");
    const doc = contract.defaults();
    callbacks[sent[0].id]({ ok: true, doc });
    assert.deepEqual(capabilityNotices, [0]);   // 首份落地广播一次(v802 就绪跃迁)
    target.__zusageThemeSnapshot(JSON.parse(JSON.stringify(doc)));   // 同 revision 重复不广播
    const newer = JSON.parse(JSON.stringify(doc)); newer.revision = 1;
    target.__zusageThemeSnapshot(newer);                             // 后续 revision 只更新数据
    assert.equal(client.snapshot().revision, 1);
    assert.deepEqual(capabilityNotices, [0]);
  } finally { core.zuThemeNotifyCapability = live; }
  client.dispose();
});

test("theme client does not issue requests to an old loader", () => {
  const target = {}, calls = [], results = [];
  const client = core.zuThemeCreateClient({ contract: core.zuThemeConfigContract(), target,
    isAvailable: () => false, request: () => calls.push("request") });
  client.start(result => results.push(result.error));
  assert.deepEqual(calls, []);
  assert.deepEqual(results, ["unavailable"]);
  assert.equal(target.__zusageThemeSnapshot, undefined);
});

test("theme client handles late replies, capability loss and cleanup failures", () => {
  const contract = core.zuThemeConfigContract(), callbacks = {}, forgotten = [], target = {};
  let available = true, seq = 0;
  const client = core.zuThemeCreateClient({ contract, target, isAvailable: () => available,
    request(action, body, callback) { callbacks[++seq] = callback; return String(seq); },
    forget(id) { forgotten.push(id); if (id === "2") throw new Error("forget failed"); } });
  let reply;
  client.start(result => { reply = result; });
  const newer = contract.defaults(); newer.revision = 2;
  target.__zusageThemeSnapshot(newer);
  const older = contract.defaults(); older.revision = 1;
  callbacks[1]({ ok: true, doc: older });
  assert.equal(reply.ok, true);
  assert.equal(reply.doc.revision, 2);
  const conflict = contract.defaults(); conflict.revision = 2; conflict.runtime.quality = "eco";
  target.__zusageThemeSnapshot(conflict);
  assert.equal(client.snapshot().runtime.quality, "adaptive");
  client.start(); client.start();
  available = false;
  const latePush = contract.defaults(); latePush.revision = 3;
  target.__zusageThemeSnapshot(latePush);
  assert.equal(client.snapshot().revision, 2);
  let denied;
  client.apply(2, { activeThemeId: newer.activeThemeId, runtime: newer.runtime, packSettings: newer.packSettings }, result => { denied = result; });
  assert.equal(denied.error, "unavailable");
  assert.equal(seq, 3);
  client.dispose();
  assert.deepEqual(forgotten, ["2", "3"]);
  assert.equal(client.snapshot(), null);
});

test("production client slice boots only after capability and cleans its generation", () => {
  const generated = readOverlaySource();   // 带注释的分片拼接：产物去注释后分片源码无法原样定位，行数与产物逐行对应
  const clientSource = fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-client.js"), "utf8");
  const start = generated.indexOf(clientSource);
  assert.notEqual(start, -1, "built overlay must contain the client source");
  const requests = [], forgotten = [], target = {}, state = { pluginUpdate: null };
  const sandbox = vm.createContext({ window: target, state, mobileMode: false, stale: () => false,
    pluginRequest(action, payload, callback) { requests.push({ action, payload, callback }); return "request-1"; },
    forgetPluginRequest(id) { forgotten.push(id); } });
  let centerStops = 0;
  sandbox.zuThemeCenterStop = () => { centerStops++; };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-config.js"), "utf8"), sandbox);
  vm.runInContext(generated.slice(start, start + clientSource.length), sandbox);
  sandbox.zuThemeBoot();
  assert.equal(requests.length, 0);
  state.pluginUpdate = { themeEngine: { protocol: 1 } };
  sandbox.zuThemeBoot(); sandbox.zuThemeBoot();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].action, "theme-get");
  assert.equal(typeof target.__zusageThemeSnapshot, "function");
  assert.equal(centerStops, 1, "booting a fresh client must close a center bound to an older client");
  const liveClient = sandbox.zuThemeClientRef();
  assert.ok(liveClient && typeof liveClient.snapshot === "function", "client ref exposes the live client");
  state.pluginUpdate = {};
  sandbox.zuThemeBoot();
  assert.equal(target.__zusageThemeSnapshot, undefined);
  assert.deepEqual(forgotten, ["request-1"]);
  assert.equal(centerStops, 2, "stopping the client must also close its center");
  assert.equal(sandbox.zuThemeClientRef(), null);
  assert.equal(liveClient.snapshot(), null, "the replaced client is disposed");
  assert.equal(target.__zusageThemeDiag, undefined, "the read-only diagnostic hook is removed with its generation");
});

test("production client slice retries a failed first theme-get until the doc lands, with a bounded retry budget", () => {
  /* 回归：主题域可能晚于浮层上线（旧引导层／域未就绪时首发 theme-get 失败）。首败后若不重试，
   * client 永远是空的，整个主题编辑器永久禁用。重试经 window.setTimeout 排程，这里换成手动队列。 */
  const generated = readOverlaySource();
  const clientSource = fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-client.js"), "utf8");
  const start = generated.indexOf(clientSource);
  assert.notEqual(start, -1, "built overlay must contain the client source");
  const timers = []; let seq = 0;
  const target = { setTimeout(fn, ms) { timers.push({ fn, ms, id: ++seq }); return seq; }, clearTimeout(id) { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); } };
  const replies = [];
  const sandbox = vm.createContext({ window: target, state: { pluginUpdate: { themeEngine: { protocol: 1 } } }, mobileMode: false, stale: () => false,
    pluginRequest(action, payload, callback) { replies.push({ action, payload, callback }); return "request-" + replies.length; },
    forgetPluginRequest() { } });
  sandbox.zuThemeCenterStop = () => { };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-config.js"), "utf8"), sandbox);
  vm.runInContext(generated.slice(start, start + clientSource.length), sandbox);
  const fail = () => { replies[replies.length - 1].callback({ ok: false, error: "unavailable" }); };
  sandbox.zuThemeBoot();
  assert.equal(replies.length, 1);
  fail();                                                                   // 首发：域不可用
  assert.equal(sandbox.zuThemeClientRef().snapshot(), null, "失败的首发不留下快照");
  assert.equal(sandbox.zuThemeClientRef().loadError(), "unavailable");
  assert.equal(timers.length, 1, "首败排一次重试"); assert.equal(timers[0].ms, 1200);
  const { runtime, packSettings } = sandbox.zuThemeConfigContract().defaults();
  const doc = { schemaVersion: 1, revision: 0, activeThemeId: "builtin.native", runtime, packSettings };
  let attempts = 0;
  while (timers.length) {                                                   // 域一直不上线：重试有界（首发之外至多 20 次）
    assert.ok(++attempts <= 20, "重试次数有上限");
    timers.shift().fn();
    assert.equal(replies.length, attempts + 1, "每次重试发一次 theme-get");
    fail();
  }
  assert.equal(attempts, 20); assert.equal(replies.length, 21);
  assert.equal(timers.length, 0, "预算用尽后不再排程");
  assert.equal(sandbox.zuThemeClientRef().snapshot(), null);
  /* 域中途上线的常规路径（新的一代 client）：一败一重试即恢复，且不再排程 */
  const second = vm.createContext({ window: target, state: { pluginUpdate: { themeEngine: { protocol: 1 } } }, mobileMode: false, stale: () => false,
    pluginRequest(action, payload, callback) { replies.push({ action, payload, callback }); return "request-" + replies.length; },
    forgetPluginRequest() { } });
  second.zuThemeCenterStop = () => { };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-config.js"), "utf8"), second);
  vm.runInContext(generated.slice(start, start + clientSource.length), second);
  second.zuThemeBoot(); fail();
  assert.equal(timers.length, 1);
  timers.shift().fn();
  replies[replies.length - 1].callback({ ok: true, doc });
  assert.equal(second.zuThemeClientRef().snapshot().revision, 0, "重试拿到文档后 client 可用");
  assert.equal(second.zuThemeClientRef().loadError(), null);
  assert.equal(timers.length, 0, "成功后不再排程");
});

test("budget recovery requires thirty uninterrupted visible seconds and permits one probe per session", () => {
  const sandbox = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-document.js"), "utf8"), sandbox);
  assert.equal(sandbox.zuThemeWorkActive([]), true);
  assert.equal(sandbox.zuThemeWorkActive([{ themeBusy: () => false }, { themeBusy: () => false }]), false);
  assert.equal(sandbox.zuThemeWorkActive([{ themeBusy: () => false }, { themeBusy: () => true }]), true);
  assert.equal(sandbox.zuThemeWorkActive([{ themeBusy: () => false }, {}]), true);
  let time = 0, visible = true, probes = 0, next = 0;
  const timers = new Map();
  const win = { performance: { now: () => time }, setTimeout(callback, delay) { timers.set(++next, { callback, delay }); return next; },
    clearTimeout(id) { timers.delete(id); } };
  const recovery = sandbox.zuThemeRecovery(win, () => visible, () => probes++);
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

test("built document session stays dormant on native and cleans an unsupported requested scene", () => {
  const generated = readOverlaySource();   // 带注释的分片拼接：产物去注释后分片源码无法原样定位，行数与产物逐行对应
  const sandbox = vm.createContext({ stale: () => false, mobileMode: false, L: zh => zh, MY_GEN: 7 });
  for (const name of ["config", "core", "coordinator", "native", "runtime", "host", "host-watch", "snow-pack", "env-lease", "document"]) {
    const part = fs.readFileSync(path.join(__dirname, `../src/overlay/05-theme-${name}.js`), "utf8");
    const start = generated.indexOf(part); assert.notEqual(start, -1);
    vm.runInContext(generated.slice(start, start + part.length), sandbox);
  }
  let reads = 0, subscribed, frame, observers = 0, attached = 0;
  const events = new Set();
  const docEvents = new Map();
  const target = { addEventListener(name, listener) { events.add(listener); }, removeEventListener(name, listener) { events.delete(listener); } };
  const root = { isConnected: true, parentElement: { parentElement: null, appendChild() { attached++; } } };
  const doc = { ...target, addEventListener(name, listener) { docEvents.set(name, listener); target.addEventListener(name, listener); }, visibilityState: "visible", hasFocus: () => true, querySelector() { reads++; return root; },
    querySelectorAll: () => [], createElement: () => ({ style: {}, setAttribute() {}, remove() {} }) };
  class Observer { constructor() { observers++; } observe() {} disconnect() { observers--; } }
  const winEvents = new Map();
  const win = { ...target, addEventListener(name, listener) { winEvents.set(name, listener); target.addEventListener(name, listener); }, AbortController, MutationObserver: Observer, ResizeObserver: Observer,
    requestAnimationFrame(callback) { frame = callback; return 1; }, cancelAnimationFrame() { frame = null; } };
  const config = sandbox.zuThemeConfigContract().defaults();
  const client = { snapshot: () => config, subscribe(callback) { subscribed = callback; return () => { subscribed = null; }; } };
  const session = sandbox.zuThemeConnectDocument(client, doc, win, 7);
  assert.ok(session); assert.equal(reads, 0); assert.equal(events.size, 0); assert.equal(observers, 0);
  config.activeThemeId = "builtin.snowtale"; config.revision++; subscribed(config);
  assert.equal(observers, 2); frame(); assert.equal(session.status().reason, "unverified_view"); assert.equal(attached, 0);
  const slot = sandbox.PC4_ENV_FX_SLOT = { holder: null };
  const pet = { ownsSlot: () => slot.holder === pet };
  sandbox.zuMascotEnvFx = slot.holder = pet;
  sandbox.zuMascotEnvFxDispose = () => { slot.holder = null; };
  doc.visibilityState = "hidden"; docEvents.get("visibilitychange")();
  assert.equal(slot.holder, null); assert.ok(sandbox.zuThemeEnvOwnsSlot());
  doc.visibilityState = "visible"; docEvents.get("visibilitychange")(); frame();
  assert.equal(sandbox.zuThemeEnvOwnsSlot(), false);
  doc.visibilityState = "hidden"; docEvents.get("visibilitychange")(); assert.ok(sandbox.zuThemeEnvOwnsSlot());
  config.activeThemeId = "builtin.native"; config.revision++; subscribed(config);
  assert.equal(sandbox.zuThemeEnvOwnsSlot(), false);
  assert.equal(observers, 0); assert.equal(events.size, 0); assert.equal(session.status().reason, "native");
  session.dispose(); assert.equal(subscribed, null);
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
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-snow-physics.js"), "utf8"), physics);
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
  const fs = require("node:fs"), path = require("node:path");
  const files = ["05-theme-host.js", "05-theme-host-watch.js", "05-theme-render.js", "05-theme-snow-pack.js", "05-theme-engine-bridge.js"];
  for (const file of files) {
    const src = fs.readFileSync(path.join(__dirname, "../src/overlay", file), "utf8");
    assert.equal(/::after|::before/.test(src), false, file + " must not touch pseudo-elements");
    assert.equal(/insertRule|deleteRule|styleSheets/.test(src), false, file + " must not edit host stylesheets");
    assert.equal(/clipPath\s*=\s*""/.test(src), false, file + " must not clear the host clip-path");
  }
});
