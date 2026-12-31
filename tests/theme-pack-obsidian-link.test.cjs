"use strict";
/* A07 独占测试（W2-A07-01，link 与 policy 消费，IF-v1.1 B／C）：
 * 1) rinkPhase：frozen → 彩边数百毫秒缓动收为冰蓝 → thawing／waiting 恢复；horizon frostTint 随相位；
 *    静态策略下 frozen 就地上色（零动画帧）——「不因天气或交接强制开启动画」；
 * 2) policy：各 level 预算单调折减（先环境装饰后闲置帧率），一次只改一级；诊断行带 policyLevel/policyReason；
 * 3) static（level 3）零动画帧：失效只重绘一帧、指针／事件不唤醒循环；
 * 4) link／policy 帧校验：旧代／重复／乱序／坏枚举／多余键一律丢弃计数。
 * 真包加载范式同 tests/theme-pack-obsidian.test.cjs；OBS_PACK_DIR 可指向基线快照（先红后绿取证）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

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
    requestAnimationFrame(fn) { rafQueue.push({ id: ++rid, fn }); return rid; },
    cancelAnimationFrame(id) { const i = rafQueue.findIndex((r) => r.id === id); if (i >= 0) rafQueue.splice(i, 1); },
    pumpFrames(count, stepMs) {
      for (let i = 0; i < count; i++) {
        if (stepMs) now += stepMs;
        const q = rafQueue.splice(0);
        if (!q.length) break;
        q.forEach((r) => r.fn(now));
      }
    },
    countRaf: { n: 0 },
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
  /* rAF 调度计数（clock.rafCount 经闭包累加） */
  const rawRaf = win.requestAnimationFrame;
  win.requestAnimationFrame = (fn) => { clock.countRaf.n++; return rawRaf(fn); };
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
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-external.js"), "utf8"), ctx);
  for (const name of fs.readdirSync(PACK_DIR).sort()) {
    if (!name.endsWith(".js")) continue;
    vm.runInContext(fs.readFileSync(path.join(PACK_DIR, name), "utf8"), ctx, { filename: name });
  }
  return { ctx, doc, win, clock, styles, docElAttrs, listeners, docListenerRecs, winListeners };
}

function buildStage(doc) {
  const rectOf = (r) => ({ left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height, x: r.x, y: r.y, width: r.width, height: r.height });
  const compRect = { x: 100, y: 500, width: 600, height: 120 };
  const scroll = makeEl("div", { "data-v4-timeline-scroll": "true", "data-render-unit-count": "0" });
  const frame = makeEl("div", { "data-workspace-conversation-frame": "true" });
  frame.querySelector = (s) => (s.includes("timeline-scroll") ? scroll : null);
  const compShell = makeEl("div", { "data-composer-layout": "true" });
  compShell.getBoundingClientRect = () => rectOf(compRect);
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
  return { scroll, frame, compShell, compParent, dock, root };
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
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "mount", generation: 1, mode: "live",
    host: makeEl("div", { "data-zu-theme-host": inst }),
    settings: Object.assign(ctx.zuObsidianSettingsContract().defaults(), settings || {}) });
}

function linkFrame(nonce, inst, seq, phase, over) {
  return Object.assign({ __raxTheme: nonce, dir: "host", instance: inst, type: "link",
    version: 1, generation: 1, seq, source: "frostrink", kind: "rinkPhase", phase }, over || {});
}

test("link: frozen → 彩边数百毫秒缓动收冰蓝 → thawing/waiting 恢复；horizon frostTint 随相位", () => {
  const { ctx, doc, clock } = loadPackSandbox({ dark: true });
  const stage = buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce);
  const rimCanvas = stage.compParent.children.find((c) => c.getAttribute("data-zu-obsidian-rim") === "1");
  assert.ok(rimCanvas, "rim 画布在位");
  assert.equal(api.status().linkPhase, "waiting", "初始 waiting");
  clock.pumpFrames(1);   /* 冲掉 mount 时的首轮 rAF（ambient 呼吸） */
  rimCanvas._ctx.grads.length = 0;
  api.receive(linkFrame(nonce, inst, 1, "frozen"));
  assert.equal(api.status().linkPhase, "frozen");
  assert.equal(api.status().horizon.frostTint, true, "horizon 冰晶 tint 随 frozen");
  assert.equal(api.status().rim.iceTarget, 1);
  /* 缓动：数帧内连续逼近（dt 钳 0.08、速率 2.6/s → 全程约 380ms 动画时） */
  const mid = () => { clock.pumpFrames(1, 80); rimCanvas._ctx.grads.length = 0; return api.status().rim.iceMix; };
  const m1 = mid();
  assert.ok(m1 > 0 && m1 < 1, "第一帧部分过渡（iceMix=" + m1.toFixed(3) + "）");
  for (let i = 0; i < 8; i++) mid();
  assert.equal(api.status().rim.iceMix, 1, "约 0.4s 动画时后完全冰蓝");
  /* 完全冰蓝后的静止轮廓渐变即冰蓝 stop */
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "invalidate" });
  clock.pumpFrames(1);
  const grads = rimCanvas._ctx.grads.filter((g) => g.stops.length >= 3);
  const allIce = grads.some((g) => g.stops.some(([, c]) => String(c).includes("150,200,255")));
  assert.ok(allIce, "静止轮廓渐变收为冰蓝（150,200,255）");
  /* thawing → 恢复原配色 */
  api.receive(linkFrame(nonce, inst, 2, "thawing"));
  assert.equal(api.status().horizon.frostTint, false, "thawing 撤 tint");
  for (let i = 0; i < 10; i++) { clock.pumpFrames(1, 80); rimCanvas._ctx.grads.length = 0; }
  assert.equal(api.status().rim.iceMix, 0, "解冻恢复原彩边");
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "invalidate" });
  clock.pumpFrames(1);
  const gradsBack = rimCanvas._ctx.grads.filter((g) => g.stops.length >= 3);
  assert.ok(gradsBack.some((g) => g.stops.some(([, c]) => String(c).includes("66,133,244"))), "原棱镜蓝回归");
  /* waiting（撤销）同向恢复 */
  api.receive(linkFrame(nonce, inst, 3, "frozen"));
  for (let i = 0; i < 10; i++) { clock.pumpFrames(1, 80); rimCanvas._ctx.grads.length = 0; }
  api.receive(linkFrame(nonce, inst, 4, "waiting"));
  assert.equal(api.status().linkPhase, "waiting");
  for (let i = 0; i < 10; i++) { clock.pumpFrames(1, 80); rimCanvas._ctx.grads.length = 0; }
  assert.equal(api.status().rim.iceMix, 0, "waiting 撤销后回到原配色");
  api.dispose();
});

test("link: 静态策略下 frozen 就地上色不缓动；效果全关时联动不强制开启动画", () => {
  const { ctx, doc, clock } = loadPackSandbox({ dark: true });
  const stage = buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce, { enableHorizon: false, enableRipple: false, enableRim: false });
  assert.equal(clock.countRaf.n, 0, "全关＝零 rAF");
  api.receive(linkFrame(nonce, inst, 1, "frozen"));
  assert.equal(api.status().linkPhase, "frozen");
  assert.equal(clock.countRaf.n, 0, "联动不强制开启动画（rim 已禁用）");
  assert.equal(api.status().horizon.frostTint, true, "状态仍随相位（重启用时即生效）");
  /* rim 启用＋静态策略：frozen 就地上色，零动画帧 */
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "settings",
    settings: Object.assign(ctx.zuObsidianSettingsContract().defaults(), { enableRim: true, ambientIntensity: 0 }) });
  clock.pumpFrames(1);
  const rafMark = clock.countRaf.n;
  api.receive(linkFrame(nonce, inst, 2, "thawing"));
  api.receive(linkFrame(nonce, inst, 3, "frozen"));
  assert.equal(clock.countRaf.n, rafMark, "静态／零预算不占动画帧");
  assert.equal(api.status().rim.iceMix, 1, "零预算下直接贴合冰蓝目标（无缓动悬账）");
  api.dispose();
});

test("policy: 各 level 预算单调折减、一次只改一级；诊断行带 policyLevel/policyReason；恢复逐级回升", () => {
  const { ctx, doc, clock } = loadPackSandbox({ dark: true });
  buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce);
  const pol = (seq, mode, level, reason) => api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "policy",
    version: 1, generation: 1, seq, mode, level, reason });
  assert.equal(api.status().policyLevel, 0);
  assert.equal(api.status().effAmbient, 0.75, "初始预算＝用户上限");
  pol(1, "eco", 3, "pressure");
  assert.equal(api.status().policyLevel, 1, "一次只降一级");
  assert.equal(api.status().effAmbient, 0.525);
  clock.advance(120);
  assert.equal(api.status().policyLevel, 2, "再降一级");
  assert.equal(api.status().effAmbient, 0.338);
  clock.advance(120);
  assert.equal(api.status().policyLevel, 3, "到位最低档");
  assert.equal(api.status().effAmbient, 0, "static 档环境装饰归零");
  assert.equal(api.status().policyReason, "pressure", "降级原因入诊断行");
  /* 单调性：0.75 > 0.525 > 0.338 > 0 */
  pol(2, "static", 3, "user");
  clock.advance(120);
  clock.advance(120);
  assert.equal(api.status().policyLevel, 3);
  /* 恢复：一次升一级 */
  pol(3, "auto", 0, "user");
  assert.equal(api.status().policyLevel, 2, "逐级回升 3→2（立即一步）");
  clock.advance(120);
  clock.advance(120);
  assert.equal(api.status().policyLevel, 0, "回到全额");
  assert.equal(api.status().effAmbient, 0.75);
  /* level 越界／坏枚举丢弃 */
  const unk0 = api.status().unknownMessages;
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "policy", version: 1, generation: 1, seq: 9, mode: "eco", level: 4, reason: "user" });
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "policy", version: 1, generation: 1, seq: 10, mode: "turbo", level: 1, reason: "user" });
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "policy", version: 1, generation: 1, seq: 11, mode: "eco", level: 1, reason: "whatever" });
  assert.equal(api.status().unknownMessages, unk0 + 3, "坏 level／mode／reason 一律丢弃计数");
  api.dispose();
});

test("policy: static（level 3）零动画帧——失效只重绘、指针与事件不唤醒循环", () => {
  const { ctx, doc, clock, listeners } = loadPackSandbox({ dark: true });
  const stage = buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce);
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "policy", version: 1, generation: 1, seq: 1, mode: "static", level: 3, reason: "user" });
  clock.advance(120);
  clock.advance(120);
  assert.equal(api.status().policyLevel, 3);
  clock.pumpFrames(5);   /* 冲掉残余循环帧 */
  const rafMark = clock.countRaf.n;
  const frames0 = api.status().frames;
  /* 失效 → 恰好一帧重绘（经 16ms 定时器／syncScene，不经 rAF 动画） */
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "invalidate" });
  assert.equal(api.status().frames, frames0 + 1, "静态按失效重绘一帧");
  /* 指针激活 rim 也不唤醒循环 */
  const pMove = listeners.get("pointermove");
  pMove({ clientX: 200, clientY: 540, target: stage.compShell });
  assert.equal(clock.countRaf.n, rafMark, "指针不唤醒静态循环");
  /* 庆祝类事件同样不唤醒 */
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "event", version: 1, generation: 1, seq: 1, kind: "success" });
  assert.equal(clock.countRaf.n, rafMark, "事件不唤醒静态循环");
  assert.equal(api.status().ripple.waves, 0, "零预算下潮涌被守卫");
  /* rim 失效重绘路径（脏标）也走定时器，不占 rAF */
  const scrollFn = listeners.get("scroll");
  scrollFn();
  clock.advance(20);
  assert.equal(clock.countRaf.n, rafMark, "静态下 rim 重同步走定时器（零动画帧）");
  assert.ok(api.status().frames > frames0 + 1, "失效重绘确实发生");
  api.dispose();
});

test("link: 帧校验——旧代／重复／乱序／坏 phase／坏 kind／多余键／坏 source 一律丢弃；晚加入取回放快照", () => {
  const { ctx, doc } = loadPackSandbox({ dark: true });
  buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce);
  const unk0 = api.status().unknownMessages;
  /* 晚加入：Core 回放缓存快照（seq 按 Core 重编号，从 1 起） */
  api.receive(linkFrame(nonce, inst, 1, "frozen"));
  assert.equal(api.status().linkPhase, "frozen", "晚加入按 Core 回放快照生效");
  api.receive(linkFrame(nonce, inst, 1, "thawing"));                    // 重复
  api.receive(linkFrame(nonce, inst, 0, "thawing"));                    // 乱序
  api.receive(linkFrame(nonce, inst, 2, "melting"));                    // 坏 phase
  api.receive(linkFrame(nonce, inst, 3, "frozen", { kind: "weather" }));   // 坏 kind
  api.receive(linkFrame(nonce, inst, 4, "frozen", { source: "snowtale" })); // 坏 source
  api.receive(linkFrame(nonce, inst, 5, "frozen", { junk: 1 }));        // 多余键
  api.receive(linkFrame(nonce, inst, 6, "frozen", { generation: 9 }));  // 旧代
  assert.equal(api.status().unknownMessages, unk0 + 7, "全部丢弃计数");
  assert.equal(api.status().linkPhase, "frozen", "被丢帧不改状态");
  api.receive(linkFrame(nonce, inst, 7, "thawing"));
  assert.equal(api.status().linkPhase, "thawing", "丢弃后合法帧恢复单调推进");
  api.dispose();
});
