"use strict";
/* 07-document.js 宿主监看里的「图层重挂」门（2026-12-17 隔离实例 100 次切换实测 #33）。
 * 图层元素的所有权在 Core：Core 销毁会话时先投递 dispose（postMessage，异步到包）再摘图层；宿主监看沿祖先链观察到
 * body，所以摘除本身就是一次结构变更——这一拍读数可能先于 dispose 到达，读数正常、图层不在文档里，旧逻辑就把已销毁
 * 实例的图层挂回宿主表面的父节点；随后包被销毁、清空子节点，留下一个空壳图层（每约 75 次快速切换中一次）。
 * 约定：Core 摘除前给图层打 data-zu-theme-released；包见到标记一律不重挂。宿主自己摘掉图层（实例仍在）照旧挂回。
 * 这里只接这道门：监看与其余协作件全部打桩。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const DOC_PATH = path.join(ROOT, "src/theme-pack/snowtale/07-document.js");
const RELEASED = "data-zu-theme-released";

function load() {
  const ctx = vm.createContext({ console, L: (zh) => zh });   /* 包内文案函数（构建期随包注入） */
  vm.runInContext(fs.readFileSync(DOC_PATH, "utf8"), ctx, { filename: "07-document.js" });
  /* 迷你 DOM：body → 宿主表面的父节点 → 宿主表面（root）；图层最初挂在 body 下 */
  const calls = [];
  const body = { isConnected: true, parentElement: null, appendChild(n) { calls.push(["body", n]); n.parentElement = body; return n; } };
  const surfaceParent = { isConnected: true, parentElement: body, appendChild(n) { calls.push(["surfaceParent", n]); n.parentElement = surfaceParent; return n; } };
  const root = { isConnected: true, parentElement: surfaceParent };
  const document = { body, querySelector: (selector) => selector === '[data-root-workspace-surface="interactive"]' ? root : null };
  const layer = { attrs: {}, isConnected: true, parentElement: body,
    setAttribute(name, value) { this.attrs[name] = String(value); }, getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; }, hasAttribute(name) { return Object.hasOwn(this.attrs, name); } };
  const captured = { onSnapshot: null, onUnsafe: null, createWatch: null };
  Object.assign(ctx, {
    zuSnowSettingsContract: () => ({ validateSettings: () => true, validateSession: () => true, defaults: () => ({}) }),
    zuThemeReadWorkspaceGate: () => ({ verified: true, capabilities: ["dom", "canvas2d"], channels: ["foreground", "interaction"] }),
    zuThemeExternalState: () => "none",
    zuThemeCreateHostReader: () => ({ isCurrent: () => true }),
    zuThemeSnowProvider: () => ({ manifest: { capabilities: ["scene"] } }),
    zuThemeRegistry: () => ({ register: () => ({ ok: true }), freeze() {}, resolve: () => ({ ok: true }) }),
    zuThemeLeaseBroker: () => ({}),
    zuThemeRuntime: () => ({ status: () => ({ status: "disabled" }), park: () => true, reconcile: () => ({ ok: true }) }),
    zuThemeCreateCoordinator: (options) => { captured.createWatch = options.createWatch; return { start: () => true, dispose() {} }; },
    zuThemeCreateHostWatch: (options) => { captured.onSnapshot = options.onSnapshot; captured.onUnsafe = options.onUnsafe; return { start: () => true, invalidate() {}, dispose() {} }; },
  });
  const session = ctx.zuThemeConnectDocument({ document, window: {}, generation: 3, post() {}, layer, settings: {},
    runtime: { quality: "adaptive" }, res: null, env: null, inTrial: () => false });
  assert.ok(session && typeof session.dispose === "function");
  const watch = captured.createWatch({ onUnsafe() {}, onStopped() {}, onSnapshot() {} });
  assert.equal(watch.start(), true, "宿主监看起跑");
  return { captured, layer, calls, watch, session, surfaceParent, root };
}
const HOST_OK = { ok: true, snapshot: { rev: 7, capabilities: ["dom", "canvas2d"] } };

test("宿主自己摘掉了图层（实例仍在）：读数正常时挂回宿主表面的父节点（既有行为保留）", () => {
  const h = load();
  h.layer.isConnected = false; h.layer.parentElement = null;   // 宿主重渲染把图层摘了
  h.captured.onSnapshot(HOST_OK);
  assert.deepEqual(h.calls, [["surfaceParent", h.layer]], "挂回一次");
  assert.equal(h.layer.parentElement, h.surfaceParent);
  h.layer.isConnected = true;
  h.captured.onSnapshot(HOST_OK);
  assert.equal(h.calls.length, 1, "在文档里就不动它");
});

test("#33 已释放的图层不重挂：Core 摘除前打了 data-zu-theme-released（dispose 还没到包，这一拍读数先到）", () => {
  const h = load();
  h.layer.setAttribute(RELEASED, "");   // Core：destroy() 里 post(dispose) 之后、remove() 之前
  h.layer.isConnected = false; h.layer.parentElement = null;
  h.captured.onSnapshot(HOST_OK);
  assert.deepEqual(h.calls, [], "已销毁实例的图层不得回到文档");
});

test("读数不正常、宿主表面失联、实例已关闭：都不重挂", () => {
  const h = load();
  h.layer.isConnected = false; h.layer.parentElement = null;
  h.captured.onSnapshot({ ok: false, reason: "covered" });
  assert.deepEqual(h.calls, [], "读数不 ok");
  h.root.isConnected = false;
  h.captured.onSnapshot(HOST_OK);
  assert.deepEqual(h.calls, [], "宿主表面不在文档里");
  h.root.isConnected = true;
  h.session.dispose();
  h.captured.onSnapshot(HOST_OK);
  assert.deepEqual(h.calls, [], "实例已关闭");
});

test("Core 热换只标记释放、没有 dispose 消息时，旧包也拆掉会话和监听器", () => {
  let release, disconnected = 0, disposed = 0;
  const listeners = new Set();
  const layer = { setAttribute() {}, released: false, hasAttribute(name) { return name === RELEASED && this.released; } };
  const window = {
    addEventListener(type, fn) { listeners.add(fn); },
    removeEventListener(type, fn) { listeners.delete(fn); },
    MutationObserver: class {
      constructor(fn) { release = fn; }
      observe(target, options) { assert.equal(target, layer); assert.deepEqual([...options.attributeFilter], [RELEASED]); }
      disconnect() { disconnected++; }
    }
  };
  const ctx = vm.createContext({ window, document: {}, zuSnowSettingsContract: () => ({ validateSettings: () => true }),
    zuThemeResCounter: () => ({ add() {}, all: () => ({}) }),
    zuThemeConnectDocument: () => ({ dispose() { disposed++; } }) });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/snowtale/20-scene-host.js"), "utf8"), ctx);
  const pack = ctx.zuThemeCreatePackInstance({ version: "1.3.2", instance: "a", nonce: "b", post() {} });
  assert.equal(pack.handle({ type: "mount", dir: "host", instance: "a", __raxTheme: "b", generation: 1,
    mode: "live", layer, settings: {}, runtime: { quality: "adaptive" } }), true);
  assert.equal(typeof release, "function");
  release();   /* 未打标记：不得误拆（丢掉 hasAttribute 门的实现在这里就会红） */
  assert.equal(disposed, 0);
  assert.equal(listeners.size, 1);
  layer.released = true;
  release();
  assert.equal(listeners.size, 0);
  assert.equal(disposed, 1);
  pack.dispose();
  assert.equal(disposed, 1);
  assert.equal(disconnected, 1);
});
