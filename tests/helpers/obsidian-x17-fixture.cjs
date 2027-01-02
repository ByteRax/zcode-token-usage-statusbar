'use strict';
/* X17 专属夹具（W2 稳定性专项：obsidian 全套配色×光效 100 组合实例级冒烟）。
 * 装载范式沿用 tests/helpers/obsidian-hidden-fixture.cjs（A04：external 前缀＋包名序 vm 沙箱、
 * 假钟、workspace 戏台）与 theme-pack-obsidian-lights.test.cjs 的实例挂载方式，差异三点：
 *  - 包目录可经 OBS_PACK_DIR 指向快照副本（负向变异取证：删 14-light-fx.js 分支后矩阵必须打红）；
 *  - 2D 上下文为记录型（lights 套件同款 ops 台账）——实例级可观測 fx 画布「画过／稳定后零重绘」；
 *  - 假钟暴露 pendingRaf()/pendingTimers()，配画布台账做 M28 口径「往返后回基线」断言。
 * 本文件只服务 tests/theme-pack-obsidian-x17-matrix.test.cjs；共享 helpers 一律不改。 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
/* 包版本与 schema 依赖键从「被装载目录自己」的 90-entry 单点解析（与 palettes/lights 套件同口径）。 */
const PACK_DIR = process.env.OBS_PACK_DIR || path.join(ROOT, "src", "theme-pack", "obsidian");
const OBS_VERSION = (() => {
  const src = fs.readFileSync(path.join(PACK_DIR, "90-entry.js"), "utf8");
  const m = /var PKG_VERSION = "([^"]+)";/.exec(src);
  if (!m) throw new Error("obsidian entry (dir=" + PACK_DIR + ") lost its PKG_VERSION declaration");
  return m[1];
})();
const OBS_SCHEMA_KEY = (() => {
  const src = fs.readFileSync(path.join(PACK_DIR, "90-entry.js"), "utf8");
  const m = /__raxRequire\("obsidian\.schema@([^"]+)"\)/.exec(src);
  if (!m) throw new Error("obsidian entry (dir=" + PACK_DIR + ") lost its schema require");
  return "obsidian.schema@" + m[1];
})();

/* 记录型 2D 上下文（lights 套件同款）：stroke/fill/arc 时快照 style/width，几何零实现。 */
function makeRecordingCtx() {
  const ops = [];
  const grads = [];
  const mkGrad = () => {
    const g = { stops: [], addColorStop: (o, c) => g.stops.push([o, c]) };
    grads.push(g);
    return g;
  };
  const ctx = {
    ops, grads,
    lineCap: "", lineJoin: "", strokeStyle: "", lineWidth: 1, fillStyle: "", globalAlpha: 1,
    beginPath() { ops.push({ op: "begin" }); },
    closePath() { ops.push({ op: "close" }); },
    moveTo(x, y) { ops.push({ op: "move", x, y }); },
    lineTo(x, y) { ops.push({ op: "line", x, y }); },
    arc(x, y, r) { ops.push({ op: "arc", x, y, r, style: ctx.fillStyle }); },
    fill() { ops.push({ op: "fill", style: ctx.fillStyle }); },
    fillRect(...a) { ops.push({ op: "fillRect", a, style: ctx.fillStyle }); },
    stroke() { ops.push({ op: "stroke", style: ctx.strokeStyle, width: ctx.lineWidth }); },
    clearRect() { ops.push({ op: "clear" }); },
    setTransform() { ops.push({ op: "transform" }); },
    save() { ops.push({ op: "save" }); },
    restore() { ops.push({ op: "restore" }); },
    clip() { ops.push({ op: "clip" }); },
    roundRect() { ops.push({ op: "roundRect", style: ctx.fillStyle }); },
    fillText(...a) { ops.push({ op: "fillText", a, style: ctx.fillStyle }); },
    createRadialGradient: mkGrad,
    createLinearGradient: mkGrad,
  };
  return ctx;
}

function makeEl(tag, attrs = {}) {
  const attrMap = new Map(Object.entries(attrs));
  const children = [];
  const el = {
    tagName: String(tag || "DIV").toUpperCase(),
    nodeType: 1,
    className: attrs.class || "",
    isConnected: true,
    parentElement: null,
    style: { display: "", setProperty() {} },
    width: 0,
    height: 0,
    textContent: "",
    innerHTML: "",
    children,
    _ctx: null,
    get firstChild() { return children[0] || null; },
    getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
    setAttribute: (k, v) => { attrMap.set(k, String(v)); if (k === "class") el.className = String(v); },
    hasAttribute: (k) => attrMap.has(k),
    removeAttribute: (k) => attrMap.delete(k),
    appendChild(child) { child.parentElement = el; children.push(child); return child; },
    insertBefore(child) { child.parentElement = el; children.unshift(child); return child; },
    remove() {
      if (el.parentElement) {
        const idx = el.parentElement.children.indexOf(el);
        if (idx >= 0) el.parentElement.children.splice(idx, 1);
      }
      el.isConnected = false;
    },
    contains: (node) => node === el || children.some((c) => c === node || (c.contains && c.contains(node))),
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1200, bottom: 800, x: 0, y: 0, width: 1200, height: 800 }),
    checkVisibility: () => true,
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) { (el._listeners || (el._listeners = new Map())).set(type, fn); },
    removeEventListener(type) { if (el._listeners) el._listeners.delete(type); },
    getContext(kind) {
      if (kind === "2d") {
        if (!el._ctx) el._ctx = makeRecordingCtx();
        return el._ctx;
      }
      return null; /* 无 webgl2＝夹具默认无 GPU，Worker/探针走失败回退路径 */
    },
  };
  return el;
}

/* 拨钟：唯一推时入口 pumpFrames/advance；rAF/定时器同一时间轴（口径同 IF-R2.0 §1，A04 同款＋pending 计量）。 */
function makeClock(startMs = 1000) {
  let now = startMs;
  const timers = new Map();
  let tid = 0;
  const rafQueue = [];
  let rid = 0;
  return {
    nowMs: () => now,
    setTimeout(fn, ms) { timers.set(++tid, { fn, at: now + (ms || 0) }); return tid; },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      now += ms;
      for (let guard = 0; guard < 500; guard++) {
        let dueId = null, dueAt = Infinity;
        for (const [id, t] of timers) { if (t.at <= now && t.at < dueAt) { dueAt = t.at; dueId = id; } }
        if (dueId === null) break;
        const t = timers.get(dueId);
        timers.delete(dueId);
        t.fn();
      }
    },
    pendingTimers: () => timers.size,
    requestAnimationFrame(fn) { rafQueue.push({ id: ++rid, fn }); return rid; },
    cancelAnimationFrame(id) { const i = rafQueue.findIndex((r) => r.id === id); if (i >= 0) rafQueue.splice(i, 1); },
    pendingRaf: () => rafQueue.length,
    pumpFrames(count, stepMs) {
      for (let i = 0; i < count; i++) {
        if (stepMs) now += stepMs;
        const q = rafQueue.splice(0);
        if (!q.length) break;
        q.forEach((r) => r.fn(now));
      }
    },
  };
}

/* 沙箱装载：external 前缀＋obsidian 名序（与构建器同序）。doc.createElement 带画布台账。 */
function loadSandbox(extra = {}) {
  const clock = extra.clock || makeClock();
  const styles = new Map();
  const docElAttrs = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const canvases = []; /* 画布台账：本轮装载创建的全部 canvas（探针/画布自生自灭由 isConnected 反映） */
  const docEl = {
    nodeType: 1,
    classList: { contains: (c) => c === "dark" && extra.dark !== false },
    getAttribute: (k) => (docElAttrs.has(k) ? docElAttrs.get(k) : null),
    setAttribute: (k, v) => docElAttrs.set(k, String(v)),
    removeAttribute: (k) => docElAttrs.delete(k),
    appendChild() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1440, bottom: 900, x: 0, y: 0, width: 1440, height: 900 }),
    checkVisibility: () => true,
  };
  const head = { appendChild: (el) => { if (el.id) { styles.set(el.id, el); el.remove = () => styles.delete(el.id); } } };
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 2,
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ borderRadius: "32px", cornerShape: "superellipse(2)" }),
    addEventListener(type, fn) { winListeners.set(type, fn); },
    removeEventListener(type) { winListeners.delete(type); },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
  };
  const doc = {
    visibilityState: "visible",
    documentElement: docEl,
    body: docEl,
    head,
    activeElement: null,
    createElement: (tag) => {
      const el = makeEl(tag);
      if (String(tag).toLowerCase() === "canvas") canvases.push(el);
      return el;
    },
    getElementById: (id) => styles.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) { docListeners.set(type, fn); },
    removeEventListener(type) { docListeners.delete(type); },
    emit(type, event) { const fn = docListeners.get(type); if (fn) fn(event || { type: type }); },
  };
  const ctx = {
    console,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    Map,
    Set,
    Promise,
    Date: { now: () => clock.nowMs() },
    document: doc,
    window: win,
    performance: { now: () => clock.nowMs() },
    __raxRequire: (id) => {
      if (id === OBS_SCHEMA_KEY) return { schema: {} };
      throw new Error("unexpected require: " + id);
    },
    __raxExports: {},
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-external.js"), "utf8"), ctx);
  for (const name of fs.readdirSync(PACK_DIR).sort()) {
    if (!name.endsWith(".js")) continue;
    vm.runInContext(fs.readFileSync(path.join(PACK_DIR, name), "utf8"), ctx, { filename: name });
  }
  return { ctx, doc, win, clock, styles, docElAttrs, docListeners, winListeners, head, canvases };
}

/* workspace 戏台（A04 同款）：root→wsShell→frame→scroll→dock→compShell；compParent 收留 rim/fx 画布。 */
function buildStage(doc) {
  const scroll = makeEl("div", { "data-v4-timeline-scroll": "true", "data-render-unit-count": "0" });
  const frame = makeEl("div", { "data-workspace-conversation-frame": "true" });
  frame.querySelector = (s) => (s.includes("timeline-scroll") ? scroll : null);
  const compShell = makeEl("div", { "data-composer-layout": "true" });
  const compRect = { x: 100, y: 500, width: 600, height: 120 };
  const rectOf = (r) => ({ left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height, x: r.x, y: r.y, width: r.width, height: r.height });
  compShell.getBoundingClientRect = () => rectOf(compRect);
  const compParent = makeEl("form");
  compParent.appendChild(compShell);
  const dock = makeEl("div", { "data-v4-composer-dock-content": "true" });
  dock.getBoundingClientRect = compShell.getBoundingClientRect;
  dock.querySelector = (s) => (s.includes("composer-layout") ? compShell : null);
  scroll.querySelector = (s) => (s.includes("composer-dock-content") ? dock : null);
  const wsShell = makeEl("div", { "data-workspace-shell": "true" });
  wsShell.querySelector = (s) => (s.includes("conversation-frame") ? frame : null);
  const root = makeEl("div", { "data-root-workspace-surface": "interactive" });
  root.querySelector = (s) => (s.includes("workspace-shell") ? wsShell : null);
  root.querySelectorAll = (s) => (s.includes("timeline-scroll") ? [scroll] : []);
  doc.querySelectorAll = (sel) => (sel.includes("data-root-workspace-surface") ? [root] : (sel.includes("data-v4-composer-dock") ? [dock] : []));
  doc.querySelector = (sel) => (String(sel).includes("data-root-workspace-surface") ? root : null);
  return { scroll, frame, compShell, compParent, dock, root, rectOf };
}

function activate(ctx, posted) {
  const inst = "a".repeat(32), nonce = "b".repeat(32);
  const api = ctx.__raxExports.pkg.activate({
    instance: inst, nonce, themeId: "obsidian", version: OBS_VERSION, lang: "zh",
    lockDigest: "c".repeat(64), tokens: { scene: {}, color: {} },
    post: (m) => { if (posted) posted.push(m); },
  });
  return { api, inst, nonce };
}

/* hello＋mount（lights 套件实例挂载方式）：settings 缺省用真 spec defaults 打底（validateSettings 不缺键）。 */
function mountLive(ctx, api, inst, nonce, settings) {
  const base = ctx.zuObsidianSettingsContract().defaults();
  const host = makeEl("div", { "data-zu-theme-host": inst });
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "hello" });
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "mount", generation: 1, mode: "live",
    host, settings: Object.assign({}, base, settings || {}) });
  return host;
}

function aliveCanvases(canvases) {
  return canvases.filter((el) => el.isConnected !== false).length;
}

function resetCanvasRecords(canvases) {
  for (const el of canvases) {
    if (el._ctx) { el._ctx.ops.length = 0; el._ctx.grads.length = 0; }
  }
  canvases.length = 0;
}

module.exports = {
  ROOT, PACK_DIR, OBS_VERSION, OBS_SCHEMA_KEY,
  makeRecordingCtx, makeEl, makeClock, loadSandbox, buildStage, activate, mountLive,
  aliveCanvases, resetCanvasRecords,
};
