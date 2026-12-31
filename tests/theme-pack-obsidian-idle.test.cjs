"use strict";
/* A07 独占测试（W2-A07-01，S2 Obsidian 空闲与 Worker 优化）：
 * 1) 静态收敛后主线程 rAF 回调数为零；失效事件后恰好一帧；
 * 2) Worker 死亡 → 单一后端、无孤儿 Worker，且回退后主循环被唤醒；
 * 3) 暂停时钟连续性：Worker 相位随 stats 下发、回退采纳，暂停／恢复相位不跳变；
 * 4) 13-chat-ripple 禁用／暂停时延迟脉冲定时器清账，主线程注入查 enabled；
 * 5) rim 纯位移触发失效（scroll→脏标→合并一帧），同帧只读一次布局（先读后写）。
 * 真包加载范式同 tests/theme-pack-obsidian.test.cjs（loadPackSandbox＋FakeWorker）；
 * OBS_PACK_DIR 环境变量可把装载目录指向基线快照（先红后绿取证用）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createResourceLedger } = require("./helpers/snowfx-resource-ledger.cjs");
const pack = require("./helpers/theme-pack-load.cjs");

const ROOT = path.resolve(__dirname, "..");
const PACK_DIR = process.env.OBS_PACK_DIR || path.join(ROOT, "src", "theme-pack", "obsidian");
/* 包版本与 schema 依赖键从「被装载目录自己」的 90-entry 单点解析（OBS_PACK_DIR 指向基线快照时随目录走，
 * 基线入口声明它自己的依赖；activate 校验 boot.version === PKG_VERSION，钉旧串会在升版时整文件红）。 */
const packLoad = require("./helpers/theme-pack-load.cjs");
const OBS_VERSION = packLoad.packEntryVersionOfDir("obsidian", PACK_DIR);
const OBS_SCHEMA_KEY = packLoad.packSchemaKeyOfDir("obsidian", PACK_DIR);

function makeCanvasCtx() {
  const ops = [];
  const grads = [];
  const mkGrad = (...args) => {
    const g = { args, stops: [], addColorStop: (o, c) => g.stops.push([o, c]) };
    grads.push(g);
    return g;
  };
  return {
    ops, grads,
    beginPath: () => ops.push(["beginPath"]),
    closePath: () => ops.push(["closePath"]),
    moveTo: (...a) => ops.push(["moveTo", ...a]),
    lineTo: (...a) => ops.push(["lineTo", ...a]),
    arcTo: (...a) => ops.push(["arcTo", ...a]),
    roundRect: (...a) => ops.push(["roundRect", ...a]),
    stroke: () => ops.push(["stroke"]),
    fillRect: (...a) => ops.push(["fillRect", ...a]),
    clearRect: (...a) => ops.push(["clearRect", ...a]),
    fillText: (...a) => ops.push(["fillText", ...a]),
    setTransform: (...a) => ops.push(["setTransform", ...a]),
    save: () => ops.push(["save"]),
    restore: () => ops.push(["restore"]),
    clip: () => ops.push(["clip"]),
    createRadialGradient: mkGrad,
    createLinearGradient: mkGrad,
  };
}

function makeEl(tag, attrs = {}) {
  const attrMap = new Map(Object.entries(attrs));
  const children = [];
  const el = {
    tagName: String(tag || "DIV").toUpperCase(),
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
        if (!el._ctx) el._ctx = makeCanvasCtx();
        return el._ctx;
      }
      return null;
    },
  };
  return el;
}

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

function loadPackSandbox(extra = {}) {
  const clock = extra.clock || makeClock();
  const styles = new Map();
  const docElAttrs = new Map();
  const listeners = new Map();
  const docListenerRecs = [];
  const winListeners = new Map();
  const docEl = {
    classList: { contains: (c) => c === "dark" && extra.dark !== false },
    getAttribute: (k) => (docElAttrs.has(k) ? docElAttrs.get(k) : null),
    setAttribute: (k, v) => docElAttrs.set(k, String(v)),
    removeAttribute: (k) => docElAttrs.delete(k),
    appendChild() {},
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
  const doc = extra.doc || {
    visibilityState: "visible",
    documentElement: docEl,
    head,
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => styles.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn, opts) { docListenerRecs.push({ type, fn, opts }); listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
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
  if (extra.mutationObserver) win.MutationObserver = extra.mutationObserver;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-external.js"), "utf8"), ctx);
  for (const name of fs.readdirSync(PACK_DIR).sort()) {
    if (!name.endsWith(".js")) continue;
    vm.runInContext(fs.readFileSync(path.join(PACK_DIR, name), "utf8"), ctx, { filename: name });
  }
  return { ctx, doc, win, clock, styles, docElAttrs, listeners, docListenerRecs, winListeners };
}

/* workspace 戏台（范式同 theme-pack-obsidian-caps.test.cjs 集成用例）：
 * root→wsShell→frame→scroll→dock→compShell；compShell 矩形可移动且读数被计数。 */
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

function mountLive(ctx, api, inst, nonce, settings) {
  const base = ctx.zuObsidianSettingsContract().defaults();
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "mount", generation: 1, mode: "live",
    host: makeEl("div", { "data-zu-theme-host": inst }), settings: Object.assign(base, settings || {}) });
}

function frameCanvases(frame, attr) {
  const out = [];
  const walk = (el) => {
    if (!el) return;
    if (el.getAttribute && el.getAttribute(attr) === "1") out.push(el);
    (el.children || []).forEach(walk);
  };
  walk(frame);
  return out;
}

class FakeBlob { constructor(parts, opts) { this.parts = parts; this.opts = opts; } }

function makeWorkerHarness() {
  const created = [];
  let terminated = 0, revoked = 0;
  class FakeWorker {
    constructor(url) {
      this.url = url;
      this.onmessage = null;
      this.onerror = null;
      this.onmessageerror = null;
      this.terminated = false;
      created.push(this);
    }
    postMessage(msg) { this.sent = this.sent || []; this.sent.push(msg); }
    terminate() { terminated++; this.terminated = true; }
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

test("idle: 静态收敛后主线程 rAF 回调数为零；失效事件后恰好一帧且仍零 rAF", () => {
  const { ctx, clock } = loadPackSandbox({ dark: true });
  const stage = buildStage(ctx.document);
  const posted = [];
  const { api, inst, nonce } = activate(ctx, posted);
  /* 用户强度 0＝静态收敛：一切效果都不需要帧，首帧仍照发（真实首帧不伪造） */
  mountLive(ctx, api, inst, nonce, { ambientIntensity: 0 });
  assert.ok(posted.some((m) => m.type === "firstFrame" && m.width > 0), "静态下仍发真实首帧");
  assert.equal(clock.raf.scheduled, 0, "静态收敛后不调度任何 rAF");
  const f0 = api.status().frames;
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "invalidate" });
  assert.equal(api.status().frames, f0 + 1, "失效事件恰好重绘一帧");
  assert.equal(clock.raf.scheduled, 0, "失效重绘后仍零 rAF");
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "invalidate" });
  assert.equal(api.status().frames, f0 + 2, "再失效再恰好一帧");
  assert.equal(clock.raf.scheduled, 0);
  api.dispose();
  assert.equal(api.status().resources.tickers, 0);
});

test("idle: 有环境呼吸时 rAF 持续（动画期保留呼吸），指针驱动也能唤醒；禁用全部效果后收敛归零", () => {
  const { ctx, clock } = loadPackSandbox({ dark: true });
  const stage = buildStage(ctx.document);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, {});
  assert.ok(clock.raf.scheduled >= 1, "环境呼吸需要帧（动画期）");
  clock.pumpFrames(3, 16);
  assert.ok(clock.raf.executed >= 3, "循环持续运行");
  /* 全部禁用 → 静态收敛，循环停下 */
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "settings",
    settings: Object.assign(ctx.zuObsidianSettingsContract().defaults(), { enableHorizon: false, enableRipple: false, enableRim: false, enablePalette: false }) });
  assert.equal(api.status().resources.tickers, 0, "禁用后 tickers 归零");
  const scheduledAtStop = clock.raf.scheduled;
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "invalidate" });
  assert.equal(clock.raf.scheduled, scheduledAtStop, "禁用后失效只重绘一帧不重启循环");
  api.dispose();
});

test("idle: Worker 死亡 → 单一后端、无孤儿 Worker，回退后主循环被唤醒且相位不跳变", () => {
  const harness = makeWorkerHarness();
  const { ctx, doc, win, clock } = loadPackSandbox({ dark: true });
  harness.install(win);
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    if (String(tag).toLowerCase() === "canvas") el.transferControlToOffscreen = () => ({ kind: "offscreen" });
    return el;
  };
  const stage = buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  /* rim 禁用：horizon／ripple 双双 offload 后主线程完全无帧可跑（休眠），死亡唤醒才可观察 */
  mountLive(ctx, api, inst, nonce, { enableRim: false });
  const hz = api.status().horizon;
  assert.equal(hz.mode, "worker-webgl2", "horizon 已 offload");
  /* horizon＋ripple 各一个 Worker */
  assert.equal(harness.created.length, 2, "mount 后恰两个 Worker（horizon＋ripple）");
  assert.equal(clock.raf.scheduled, 0, "双 offload＋rim 禁用＝主线程休眠（rAF 停）");
  const w = harness.created[0];
  w.onmessage({ data: { type: "ready", ok: true } });
  w.onmessage({ data: { type: "stats", frames: 5, t: 42.5 } });
  assert.equal(api.status().horizon.workerReady, true);
  /* Worker 死亡（onerror）：terminate＋revoke、旧画布移除、只剩一个后端、主循环被唤醒 */
  w.onerror();
  assert.equal(harness.terminated(), 1, "死亡 Worker 被终止（ripple 的仍在跑）");
  assert.equal(harness.revoked(), 1, "Blob URL 被回收");
  assert.equal(harness.created.length, 2, "不重建 Worker——留在回退，不做重启风暴");
  const hzAfter = frameCanvases(stage.frame, "data-zu-obsidian-horizon");
  assert.equal(hzAfter.length, 1, "画布后端只剩一个");
  assert.equal(api.status().horizon.mode, "2d");
  assert.equal(api.status().horizon.workerErrors, 1);
  assert.equal(api.status().horizon.t, 42.5, "采纳 Worker 累计相位，不跳回 0");
  assert.equal(clock.raf.scheduled, 1, "回退后主循环被唤醒（W0 缺口修复：0→1 帧）");
  clock.pumpFrames(1, 33);
  assert.ok(api.status().horizon.t > 42.5, "回退侧从采纳相位继续推进");
  /* dispose 收尾：全部 Worker 都被终止，无孤儿 */
  api.dispose();
  assert.equal(harness.terminated(), 2, "dispose 后无存活孤儿 Worker");
});

test("idle: ripple Worker 初始化失败同款单后端回退；ripple 相位随 stats 采纳", () => {
  const harness = makeWorkerHarness();
  const { ctx, doc, win } = loadPackSandbox({ dark: true });
  harness.install(win);
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    if (String(tag).toLowerCase() === "canvas") el.transferControlToOffscreen = () => ({ kind: "offscreen" });
    return el;
  };
  const stage = buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, {});
  assert.equal(api.status().ripple.mode, "worker-webgl2");
  const w = harness.created[1]; /* horizon 先建、ripple 后建 */
  w.onmessage({ data: { type: "stats", frames: 3, waves: 0, t: 12.25 } });
  w.onmessage({ data: { type: "ready", ok: false } });
  assert.equal(harness.terminated(), 1, "ok:false 也走 terminate（只有 ripple 的被终止）");
  assert.equal(frameCanvases(stage.frame, "data-zu-obsidian-ripple").length, 1, "单一 ripple 后端");
  assert.equal(api.status().ripple.mode, "2d");
  assert.equal(api.status().ripple.t, 12.25, "相位采纳");
  api.dispose();
  assert.equal(harness.terminated(), 2, "dispose 后无存活孤儿 Worker");
});

test("idle: 暂停时钟连续性——suspend 把 paused 随状态下发 Worker；回退／恢复相位不跳变", () => {
  const harness = makeWorkerHarness();
  const { ctx, doc, win, clock } = loadPackSandbox({ dark: true });
  harness.install(win);
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    if (String(tag).toLowerCase() === "canvas") el.transferControlToOffscreen = () => ({ kind: "offscreen" });
    return el;
  };
  buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, {});
  const w = harness.created[0];
  w.onmessage({ data: { type: "ready", ok: true } });
  w.onmessage({ data: { type: "stats", frames: 9, t: 30 } });
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "suspend" });
  const stateMsg = (w.sent || []).filter((m) => m.type === "state").pop();
  assert.ok(stateMsg, "suspend 后向 Worker 下发 state");
  assert.equal(stateMsg.paused, true, "暂停标志随状态下发");
  assert.equal(stateMsg.softPaused, false);
  /* 暂停期间 Worker 死亡：回退侧采纳 30s 相位，恢复后从该相位继续、不跳回 0 */
  w.onerror();
  assert.equal(api.status().horizon.mode, "2d");
  assert.equal(api.status().horizon.t, 30, "暂停中回退：相位保持 Worker 上报值");
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "resume" });
  clock.pumpFrames(2, 33);
  const t = api.status().horizon.t;
  assert.ok(t >= 30 && t < 31, "恢复后相位连续推进（t=" + t + "），无跳变");
  api.dispose();
});

test("idle: 13-chat-ripple 禁用／暂停即清延迟脉冲账；主线程注入查 enabled", () => {
  const { ctx, doc, win, clock } = loadPackSandbox({ dark: true });
  const parent = makeEl("div");
  const ripple = ctx.zuObsidianCreateRippleField({ doc, win });
  assert.equal(ripple.mount(parent), true);
  ripple.resize(640, 480);
  assert.equal(ripple.triggerLiftoffBurst(0.5, 0.7), true);
  assert.ok(clock.pendingTimers() >= 2, "liftoff 有延迟脉冲定时器在账");
  assert.equal(ripple.info().waves, 1);
  /* 禁用：延迟脉冲清账 + 主线程注入被守卫 */
  ripple.configure({ enabled: false });
  assert.equal(clock.pendingTimers(), 0, "禁用清空延迟脉冲定时器（无残留）");
  assert.equal(ripple.info().waves, 0, "禁用同时清波场");
  assert.equal(ripple.disturb(100, 100, 1.0, false), false, "禁用后 disturb 拒绝");
  assert.equal(ripple.triggerLiftoffBurst(0.5, 0.7), false, "禁用后 burst 拒绝");
  assert.equal(ripple.triggerTideSwell(), false, "禁用后 tide 拒绝");
  /* 暂停：同样清账 */
  ripple.configure({ enabled: true, paused: false });
  ripple.triggerLiftoffBurst(0.5, 0.7);
  assert.ok(clock.pendingTimers() >= 2);
  ripple.configure({ paused: true });
  assert.equal(clock.pendingTimers(), 0, "暂停清空延迟脉冲定时器");
  /* 零预算（ambient 0）注入同样被守卫：先禁用清掉旧波场，再零预算重启用 */
  ripple.configure({ enabled: false });
  ripple.configure({ enabled: true, paused: false, ambient: 0 });
  ripple.disturb(100, 100, 1.0, false);
  assert.equal(ripple.info().waves, 0, "零预算下注入被守卫（无新波）");
  ripple.dispose();
  assert.equal(clock.pendingTimers(), 0, "dispose 清账");
});

test("idle: rim 纯位移触发失效——scroll→脏标→合并一帧重读一次布局，读完再写样式；无失效帧零布局读", () => {
  const { ctx, doc, clock, listeners } = loadPackSandbox({ dark: true });
  const stage = buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, {});
  const rimCanvas = stage.compParent.children.find((c) => c.getAttribute("data-zu-obsidian-rim") === "1");
  assert.ok(rimCanvas, "rim 画布已挂 composer 父级");
  assert.equal(rimCanvas.style.left, "96px");
  stage.counters.compRectReads = 0;
  /* 纯位移（left+40）：ResizeObserver 检测不到，scroll 失效源触发 */
  stage.setCompRect({ x: 140 });
  const scrollListener = listeners.get("scroll");
  assert.equal(typeof scrollListener, "function", "scroll 失效监听已挂");
  scrollListener();
  assert.equal(stage.counters.compRectReads, 0, "打脏标本身不读布局");
  clock.pumpFrames(1);
  assert.equal(stage.counters.compRectReads, 3, "同帧有界次读（visible×2＋取矩形），全部读完才写样式");
  assert.equal(rimCanvas.style.left, "136px", "合并一帧后样式落位（100+40-4）");
  /* pending 期间再滚动只合并，不叠加读数 */
  const reads = stage.counters.compRectReads;
  scrollListener();
  scrollListener();
  clock.pumpFrames(1);
  assert.equal(stage.counters.compRectReads, reads + 3, "多次失效合并成一帧一次布局读");
  /* 无失效的动画帧零布局读（P1 每帧 getBoundingClientRect 已消除） */
  stage.counters.compRectReads = 0;
  clock.pumpFrames(5, 16);
  assert.equal(stage.counters.compRectReads, 0, "常规动画帧不做布局读");
  api.dispose();
});

/* W4-A07-02 画布台账钉（M28 三真包 soak 的 obsidian 单包版）：
 * 1) Worker 死亡回退换画布后，旧画布已 remove（资源台账出账）、新画布在账且 DOM 只剩一张；
 * 2) 实例 dispose 后 ledger.canvases.live 为 0——含每次门控读取的 WebGL 探针画布（自生自灭）
 *    与上传完即释放的 ripple 图集画布，任何「创建了却从不 remove」的路径都会被这条钉抓住。 */
test("idle: 画布台账钉——回退换画布旧画布已 remove；dispose 后 ledger.canvases.live 为 0", () => {
  const harness = makeWorkerHarness();
  const { ctx, doc, win } = loadPackSandbox({ dark: true });
  harness.install(win);
  const ledger = createResourceLedger();
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    if (String(tag).toLowerCase() === "canvas") {
      ledger.canvasCreated(el);
      el.transferControlToOffscreen = () => ({ kind: "offscreen" });
    }
    return el;
  };
  const stage = buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, {});
  assert.ok(ledger.summary().canvases.created >= 3, "mount 已创建多张画布（horizon／ripple／rim＋探针）");
  const hzCanvas = frameCanvases(stage.frame, "data-zu-obsidian-horizon")[0];
  assert.ok(hzCanvas && ledger.canvases.has(hzCanvas), "horizon 画布在账");
  /* horizon Worker 死亡 → 回退：disposeWorker＋旧画布 remove＋新建画布接手 */
  harness.created[0].onerror();
  assert.equal(api.status().horizon.mode, "2d", "horizon 已回退主线程");
  const hzAfter = frameCanvases(stage.frame, "data-zu-obsidian-horizon");
  assert.equal(hzAfter.length, 1, "回退后 DOM 只剩一张 horizon 画布");
  assert.ok(hzAfter[0] !== hzCanvas, "回退后是新建画布接手");
  assert.ok(!ledger.canvases.has(hzCanvas), "旧 horizon 画布已 remove（台账出账）");
  assert.ok(ledger.canvases.has(hzAfter[0]), "新 horizon 画布在账");
  /* dispose：全包画布（含复用中的）逐个 remove，台账归零 */
  api.dispose();
  const after = ledger.summary().canvases;
  assert.equal(after.live, 0, "dispose 后 ledger.canvases.live 为 0（实际 " + after.live + "）");
  assert.equal(frameCanvases(stage.frame, "data-zu-obsidian-horizon").length, 0, "dispose 后 DOM 无 horizon 画布");
  assert.equal(frameCanvases(stage.frame, "data-zu-obsidian-ripple").length, 0, "dispose 后 DOM 无 ripple 画布");
});
