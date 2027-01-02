'use strict';
/* A04 专属夹具（R2 稳定性专项：Obsidian 两 Worker 验停、强绘、IME、wakes 诊断行）。
 * 范式沿用 tests/theme-pack-obsidian-idle.test.cjs 的 loadPackSandbox/buildStage/makeWorkerHarness，
 * 抽出为可复用 helper 并加三件东西：
 *  - 可脚本化的假 Worker（逐 Worker autoAck 开关、sent/terminate/revoke 计数，供验停协议用例）；
 *  - node:worker_threads 真实执行 Worker 主函数源码的探针（red 测试第 4 条：Worker 代码必须真的实现 pause→ack）；
 *  - ripple 触发调用计数包装（IME 单发波纹／菜单回车区分用例用）。
 * 本文件只服务 tests/theme-pack-obsidian-hidden.test.cjs；共享 helpers 一律不改。 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const OBS_PACK_DIR = path.join(ROOT, "src", "theme-pack", "obsidian");
const OBS_VERSION = (() => {
  const src = fs.readFileSync(path.join(OBS_PACK_DIR, "90-entry.js"), "utf8");
  const m = /var PKG_VERSION = "([^"]+)";/.exec(src);
  if (!m) throw new Error("obsidian entry lost its PKG_VERSION declaration");
  return m[1];
})();
const OBS_SCHEMA_KEY = (() => {
  const src = fs.readFileSync(path.join(OBS_PACK_DIR, "90-entry.js"), "utf8");
  const m = /__raxRequire\("obsidian\.schema@([^"]+)"\)/.exec(src);
  if (!m) throw new Error("obsidian entry lost its schema require");
  return "obsidian.schema@" + m[1];
})();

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
        if (!el._ctx) el._ctx = {
          ops: [],
          canvas: el,
          beginPath: () => {}, closePath: () => {}, moveTo: () => {}, lineTo: () => {},
          arcTo: () => {}, roundRect: () => {}, stroke: () => {}, fillRect: () => {},
          clearRect: () => {}, fillText: () => {}, setTransform: () => {}, save: () => {},
          restore: () => {}, clip: () => {}, arc: () => {}, fill: () => {},
          createRadialGradient: () => ({ addColorStop: () => {} }),
          createLinearGradient: () => ({ addColorStop: () => {} }),
        };
        return el._ctx;
      }
      return null; /* 无 webgl2＝夹具默认无 GPU，worker ready ok:false / initGL 失败路径可达 */
    },
  };
  el.matches = (sel) => String(sel).split(",").some((tok) => {
    tok = tok.trim();
    const m = /^\[([^=\]]+)="?([^\]"]*)"?\]$/.exec(tok);
    if (m) return el.getAttribute(m[1]) === m[2];
    if (tok.charAt(0) === ".") return (" " + el.className + " ").indexOf(" " + tok.slice(1).split(".")[0]) >= 0;
    return false;
  });
  return el;
}

/* 拨钟：唯一推时入口 advance；rAF/定时器同一时间轴（口径同 IF-R2.0 §1）。 */
function makeClock(startMs = 1000) {
  let now = startMs;
  const timers = new Map();
  let tid = 0;
  const rafQueue = [];
  let rid = 0;
  const raf = { scheduled: 0, executed: 0 };
  return {
    nowMs: () => now,
    raf,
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
    requestAnimationFrame(fn) { raf.scheduled++; rafQueue.push({ id: ++rid, fn }); return rid; },
    cancelAnimationFrame(id) { const i = rafQueue.findIndex((r) => r.id === id); if (i >= 0) rafQueue.splice(i, 1); },
    pumpFrames(count, stepMs) {
      for (let i = 0; i < count; i++) {
        if (stepMs) now += stepMs;
        const q = rafQueue.splice(0);
        if (!q.length) break;
        q.forEach((r) => { raf.executed++; r.fn(now); });
      }
    },
  };
}

/* 可脚本化假 Worker：postMessage 只记账不执行；autoAck=true 时对 pause 消息以同代际回 ack（微任务）。
 * sent() 供断言「Worker 收到的消息序列」，绝不把 DOM 节点放进断言。 */
class FakeBlob { constructor(parts, opts) { this.parts = parts; this.opts = opts; } }

function makeScriptedWorkerHarness() {
  const created = [];
  let terminated = 0, revoked = 0;
  class FakeWorker {
    constructor(url) {
      this.url = url;
      this.onmessage = null;
      this.onerror = null;
      this.onmessageerror = null;
      this.terminated = false;
      this.autoAck = false;
      this._sent = [];
      created.push(this);
    }
    get sent() { return this._sent; }
    postMessage(msg) {
      this._sent.push(msg);
      if (this.autoAck && msg && msg.type === "pause") {
        const w = this, gen = msg.gen;
        queueMicrotask(() => { if (!w.terminated && typeof w.onmessage === "function") w.onmessage({ data: { type: "ack", gen: gen } }); });
      }
    }
    terminate() { terminated++; this.terminated = true; this.onmessage = null; }
  }
  return {
    FakeWorker, FakeBlob, created,
    terminated: () => terminated,
    revoked: () => revoked,
    install(win) {
      win.Blob = FakeBlob;
      win.Worker = FakeWorker;
      win.URL = { createObjectURL: () => "blob:fake-worker", revokeObjectURL: () => { revoked++; } };
    },
  };
}

/* 沙箱装载：external 前缀＋obsidian 名序（与构建器同序）。extra.workerHarness 给了就装 Blob/Worker/URL。 */
function loadObsidianSandbox(extra = {}) {
  const clock = extra.clock || makeClock();
  const styles = new Map();
  const docElAttrs = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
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
  if (extra.mutationObserver) win.MutationObserver = extra.mutationObserver;
  const doc = extra.doc || {
    visibilityState: "visible",
    documentElement: docEl,
    body: docEl,
    head,
    activeElement: null,
    createElement: (tag) => {
      const el = makeEl(tag);
      if (extra.offscreenCanvas && String(tag).toLowerCase() === "canvas") {
        el.transferControlToOffscreen = () => ({ kind: "offscreen" });
      }
      return el;
    },
    getElementById: (id) => styles.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) { docListeners.set(type, fn); },
    removeEventListener(type) { docListeners.delete(type); },
    emit(type, event) { const fn = docListeners.get(type); if (fn) fn(event || { type: type }); },
  };
  if (extra.workerHarness) extra.workerHarness.install(win);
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
    Float32Array,
    Uint8Array,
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
  for (const name of fs.readdirSync(OBS_PACK_DIR).sort()) {
    if (!name.endsWith(".js")) continue;
    vm.runInContext(fs.readFileSync(path.join(OBS_PACK_DIR, name), "utf8"), ctx, { filename: name });
  }
  return { ctx, doc, win, clock, styles, docElAttrs, docListeners, winListeners };
}

/* workspace 戏台：root→wsShell→frame→scroll→dock→compShell；compShell 布局读计数。 */
function buildStage(doc) {
  const counters = { compRectReads: 0 };
  let compRect = { x: 100, y: 500, width: 600, height: 120 };
  const rectOf = (r) => ({ left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height, x: r.x, y: r.y, width: r.width, height: r.height });
  const scroll = makeEl("div", { "data-v4-timeline-scroll": "true", "data-render-unit-count": "0" });
  const frame = makeEl("div", { "data-workspace-conversation-frame": "true" });
  frame.querySelector = (s) => (s.includes("timeline-scroll") ? scroll : null);
  const compShell = makeEl("div", { "data-composer-layout": "true" });
  compShell.getBoundingClientRect = () => { counters.compRectReads++; return rectOf(compRect); };
  const compParent = makeEl("form");
  compParent.appendChild(compShell);
  const dock = makeEl("div", { "data-v4-composer-dock-content": "true" });
  dock.getBoundingClientRect = () => rectOf(compRect);
  dock.querySelector = (s) => (s.includes("composer-layout") ? compShell : null);
  scroll.querySelector = (s) => (s.includes("composer-dock-content") ? dock : null);
  const wsShell = makeEl("div", { "data-workspace-shell": "true" });
  wsShell.querySelector = (s) => (s.includes("conversation-frame") ? frame : null);
  const root = makeEl("div", { "data-root-workspace-surface": "interactive" });
  root.querySelector = (s) => (s.includes("workspace-shell") ? wsShell : null);
  root.querySelectorAll = (s) => (s.includes("timeline-scroll") ? [scroll] : []);
  doc.querySelectorAll = (sel) => (sel.includes("data-root-workspace-surface") ? [root] : (sel.includes("data-v4-composer-dock") ? [dock] : []));
  doc.querySelector = (sel) => (String(sel).includes("data-root-workspace-surface") ? root : null);
  return {
    scroll, frame, compShell, compParent, dock, root, counters,
    rect: () => rectOf(compRect),
    setCompRect: (r) => { compRect = Object.assign({}, compRect, r); },
  };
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

function mountLive(ctx, api, inst, nonce, settings, mode) {
  const base = ctx.zuObsidianSettingsContract().defaults();
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "mount", generation: 1, mode: mode || "live",
    host: makeEl("div", { "data-zu-theme-host": inst }), settings: Object.assign(base, settings || {}) });
}

/* ripple 触发调用计数：包装包全局 zuObsidianCreateRippleField（实例创建时取该全局，activate 前装好）。 */
function installRippleCallCounter(ctx) {
  const calls = { keyRipple: 0, liftoff: 0, tide: 0, disturb: 0, impulseInjects: 0 };
  const orig = ctx.zuObsidianCreateRippleField;
  ctx.zuObsidianCreateRippleField = function (opts) {
    const ctrl = orig(opts);
    /* 只计真实发生的触发（返回 true）；被暂停／守卫拒绝的调用不算——隐藏期守卫断言依赖这一点 */
    const wrap = (name, counter) => {
      const fn = ctrl[name];
      ctrl[name] = function () { const r = fn.apply(ctrl, arguments); if (r === true) calls[counter]++; return r; };
    };
    wrap("triggerKeyRipple", "keyRipple");
    wrap("triggerLiftoffBurst", "liftoff");
    wrap("triggerTideSwell", "tide");
    wrap("disturb", "disturb");
    return ctrl;
  };
  return calls;
}

/* 从包文件里抽出 Worker 主函数源码（function NAME() { ... }，括号配平），供真实执行探针用。 */
function extractWorkerMainSource(fileName, fnName) {
  const src = fs.readFileSync(path.join(OBS_PACK_DIR, fileName), "utf8");
  const marker = "function " + fnName + "() {";
  const start = src.indexOf(marker);
  if (start < 0) throw new Error(fileName + " lost " + fnName);
  let i = start + marker.length, depth = 1, inStr = null;
  while (i < src.length && depth > 0) {
    const ch = src.charAt(i);
    if (inStr) {
      if (ch === "\\") { i += 2; continue; }
      if (ch === inStr) inStr = null;
    } else if (ch === "\"" || ch === "'") { inStr = ch; }
    else if (ch === "{" ) depth++;
    else if (ch === "}") depth--;
    i++;
  }
  if (depth !== 0) throw new Error(fnName + " brace mismatch");
  return src.slice(start, i);
}

/* 真实执行探针：node:worker_threads eval 执行 Worker 主函数源码（self/postMessage 桥到 parentPort）。
 * 返回 { worker, messages, send, waitMessage, close }；messages 记录 Worker 实发消息（不伪造数值）。 */
function spawnRealWorkerMain(fnSource) {
  const { Worker } = require("node:worker_threads");
  const shim =
    "const { parentPort } = require('node:worker_threads');\n" +
    "var self = { postMessage: function (m) { parentPort.postMessage(m); } };\n" +
    "Object.defineProperty(self, 'onmessage', { set: function (fn) { parentPort.removeAllListeners('message'); parentPort.on('message', function (v) { fn({ data: v }); }); }, get: function () { return null; } });\n" +
    "var requestAnimationFrame = undefined, cancelAnimationFrame = undefined;\n";
  const code = shim + "(" + fnSource + ")();";
  const worker = new Worker(code, { eval: true });
  const messages = [];
  const waiters = [];
  worker.on("message", (m) => { messages.push(m); for (let i = waiters.length - 1; i >= 0; i--) { const w = waiters[i]; if (w.pred(m)) { waiters.splice(i, 1); w.resolve(m); } } });
  return {
    worker,
    messages,
    send: (m) => worker.postMessage(m),
    waitMessage(pred, ms) {
      const hit = messages.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("real worker: expected message not arrived")), ms || 2000);
        waiters.push({ pred, resolve: (m) => { clearTimeout(t); resolve(m); } });
      });
    },
    close: () => new Promise((res) => { worker.terminate().then(() => res()); }),
  };
}

module.exports = {
  ROOT, OBS_PACK_DIR, OBS_VERSION, OBS_SCHEMA_KEY,
  makeEl, makeClock, FakeBlob, makeScriptedWorkerHarness,
  loadObsidianSandbox, buildStage, activate, mountLive,
  installRippleCallCounter, extractWorkerMainSource, spawnRealWorkerMain,
};
