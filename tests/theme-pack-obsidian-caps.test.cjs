"use strict";
/* A07 独占测试（W1-A07-01，IF-v1 v1.0.1 §2.1/§2.4/§3.1）：
 * 1) ready 声明 caps { ai, events, diag }（W2 起加 link/policy，IF-v1.1）；
 * 2) event 分支：合法路径／旧代／重复／乱序／坏 seq／坏 kind／多余缺键／dispose 后拒收／初始化不重播；
 * 3) 诊断按实例登记：登记值是读时现算的函数（t 前进、mode 随 promote 变化）、同主题 live＋trial 键独立、
 *    行有界、登记表 null 原型、销毁只删自己、单入口让渡、零资源快照；
 * 4) env.ai 可达性：真 Core 会话切片（src/overlay/05-theme-session.js）×真 obsidian 包双世界桥
 *    （范式同 tests/theme-bridge-stack.test.cjs）——W4-A02 caps 集成后 aiOk 门槛放行包报版本
 *    （包版本/依赖键从包 90-entry 单点解析），env.ai 断言在主树为常绿回归钉。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const packLoad = require("./helpers/theme-pack-load.cjs");

const ROOT = path.resolve(__dirname, "..");
const PACK_DIR = path.join(ROOT, "src", "theme-pack", "obsidian");
/* 包版本与 schema 依赖键从被装载包的 90-entry 单点解析（升版只改入口，测试不再各存一份会过期的版本串）。 */
const OBS_VERSION = packLoad.packEntryVersionOf("obsidian");
const OBS_SCHEMA_KEY = packLoad.packSchemaKeyOf("obsidian");

function makeCanvasCtx() {
  const ops = [];
  const grad = { addColorStop: (o, c) => ops.push(["stop", o, c]) };
  return {
    ops,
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
    createRadialGradient: () => grad,
    createLinearGradient: () => grad,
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

function loadPackSandbox(extra = {}) {
  const styles = new Map();
  const docElAttrs = new Map();
  const listeners = new Map();
  const winListeners = new Map();
  const docEl = {
    classList: { contains: (c) => c === "dark" && extra.dark !== false },
    getAttribute: (k) => (docElAttrs.has(k) ? docElAttrs.get(k) : null),
    setAttribute: (k, v) => docElAttrs.set(k, String(v)),
    removeAttribute: (k) => docElAttrs.delete(k),
    appendChild() {},
  };
  const head = { appendChild: (el) => { if (el.id) { styles.set(el.id, el); el.remove = () => styles.delete(el.id); } } };
  const doc = extra.doc || {
    visibilityState: "visible",
    documentElement: docEl,
    head,
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => styles.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const win = extra.win || {
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 2,
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ borderRadius: "32px", cornerShape: "superellipse(2)" }),
    addEventListener(type, fn) { winListeners.set(type, fn); },
    removeEventListener(type) { winListeners.delete(type); },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: null,
    cancelAnimationFrame: () => {},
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
    Date,
    Map,
    Set,
    document: doc,
    window: win,
    performance: { now: () => 1000 },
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
  return { ctx, doc, win, styles, docElAttrs, listeners, winListeners };
}

function activate(ctx, inst, nonce, posted) {
  return ctx.__raxExports.pkg.activate({
    instance: inst,
    nonce,
    themeId: "obsidian",
    version: OBS_VERSION,
    lang: "zh",
    lockDigest: "c".repeat(64),
    tokens: { scene: {}, color: {} },
    post: (m) => { if (posted) posted.push(m); },
  });
}

function mountHost(ctx, api, inst, nonce, generation, mode) {
  const host = makeEl("div", { "data-zu-theme-host": inst });
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "mount", generation, mode, host });
  return host;
}

function assertBoundedValue(v, label, depth) {
  depth = depth || 0;
  if (typeof v === "number") assert.ok(Number.isFinite(v), label + " 数值必须有限");
  else if (typeof v === "string") assert.ok(v.length <= 64, label + " 字符串 ≤64");
  else if (v === null || typeof v === "boolean") { /* 有界 */ }
  else if (typeof v === "object") {
    assert.ok(depth < 3, label + " 嵌套超深");
    for (const k of Object.keys(v)) assertBoundedValue(v[k], label + "." + k, depth + 1);
  } else {
    assert.fail(label + " 非有界类型: " + typeof v);
  }
}

function assertBoundedRow(row, label) {
  const keys = Object.keys(row);
  assert.ok(keys.length <= 32, label + " 总键 ≤ 32，实际 " + keys.length);
  for (const k of keys) assertBoundedValue(row[k], label + "." + k, 0);
}

test("obsidian ready 声明 caps：hello→ready 在 hostApi/version/themeId 之外带 ai/events/diag/link/policy", () => {
  const { ctx } = loadPackSandbox();
  const posted = [];
  const inst = "a".repeat(32), nonce = "b".repeat(32);
  const api = activate(ctx, inst, nonce, posted);
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "hello" });
  const ready = posted.find((m) => m.type === "ready");
  assert.ok(ready, "hello 后回 ready");
  assert.equal(ready.hostApi, 1);
  assert.equal(ready.version, OBS_VERSION);
  assert.equal(ready.themeId, "obsidian");
  assert.deepEqual(JSON.parse(JSON.stringify(ready.caps)), { ai: 1, events: 1, diag: 1, link: 1, policy: 1, weather: 1 }, "跨 realm 对象先落成主世界纯数据再比对（W2 link/policy、W4 weather 加法）");
  assert.deepEqual(Object.keys(ready).sort(), ["__raxTheme", "caps", "dir", "hostApi", "instance", "themeId", "type", "version"]);
  api.dispose();
});

test("obsidian 诊断按实例登记（v1.0.1）：登记值是读时现算的函数——t 前进、mode 随 promote 变化、五要素齐", () => {
  const { ctx, win } = loadPackSandbox({ dark: true });
  const inst = "a".repeat(32), nonce = "b".repeat(32);
  const api = activate(ctx, inst, nonce, null);
  mountHost(ctx, api, inst, nonce, 1, "trial");
  const rowFn = win.__raxThemeDiags[inst];
  assert.equal(typeof rowFn, "function", "登记值优先是函数，读取时现算");
  const row1 = rowFn();
  assert.deepEqual(
    { instance: row1.instance, themeId: row1.themeId, version: row1.version, mode: row1.mode },
    { instance: inst, themeId: "obsidian", version: OBS_VERSION, mode: "trial" },
    "五要素 instance/themeId/version/mode/t 齐备",
  );
  assert.equal(typeof row1.t, "number");
  let t2 = rowFn().t, guard = 0;
  while (t2 <= row1.t && guard++ < 500000) t2 = rowFn().t;
  assert.ok(t2 > row1.t, "连续两次调用 t 前进（静态行会让差分永不前进）");
  assert.equal(rowFn().mode, "trial");
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "promote" });
  assert.equal(rowFn().mode, "live", "mode 随 promote 现算变化，无需重新登记");
  assertBoundedRow(rowFn(), "实例诊断行");
  api.dispose();
});

test("obsidian event 合法路径：lastEvent 记入实例诊断行，初始化不重播", () => {
  const { ctx, win } = loadPackSandbox({ dark: true });
  const inst = "a".repeat(32), nonce = "b".repeat(32);
  const api = activate(ctx, inst, nonce, null);
  mountHost(ctx, api, inst, nonce, 1, "live");
  const row = () => win.__raxThemeDiags[inst]();
  assert.equal(typeof win.__raxThemeDiags[inst], "function");
  assert.ok(row(), "mount 即登记实例诊断行（函数）");
  assert.equal(row().lastEvent, undefined, "初始化不重播：无事件账");
  assert.equal(api.status().unknownMessages, 0);
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "event", version: 1, generation: 1, seq: 5, kind: "success" });
  assert.deepEqual({ kind: row().lastEvent.kind, seq: row().lastEvent.seq }, { kind: "success", seq: 5 }, "诊断行读时现算，闭包账即见");
  assert.equal(typeof row().lastEvent.t, "number");
  assert.equal(api.status().unknownMessages, 0, "合法事件不计丢弃");
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "event", version: 1, generation: 1, seq: 6, kind: "inputPulse" });
  assert.deepEqual({ kind: row().lastEvent.kind, seq: row().lastEvent.seq }, { kind: "inputPulse", seq: 6 });
  api.dispose();
});

test("obsidian event 校验：旧代／重复／乱序／坏 seq／坏 kind／多余缺键一律丢弃并计数", () => {
  const { ctx, win } = loadPackSandbox({ dark: true });
  const inst = "a".repeat(32), nonce = "b".repeat(32);
  const api = activate(ctx, inst, nonce, null);
  mountHost(ctx, api, inst, nonce, 1, "live");
  const row = () => win.__raxThemeDiags[inst]();
  const evt = (over) => Object.assign({ __raxTheme: nonce, dir: "host", instance: inst, type: "event", version: 1, generation: 1, seq: 5, kind: "success" }, over);
  api.receive(evt({}));
  assert.equal(row().lastEvent.seq, 5, "基线：合法事件已记");
  api.receive(evt({ generation: 9, seq: 6 }));            // 旧代/异代
  api.receive(evt({ seq: 5 }));                            // 重复
  api.receive(evt({ seq: 4 }));                            // 乱序
  api.receive(evt({ seq: 5.5 }));                          // 非安全整数
  api.receive(evt({ version: 2, seq: 7 }));                // 版本不符
  api.receive(evt({ kind: "celebrate", seq: 8 }));         // kind 不在白名单
  api.receive(evt({ seq: 9, junk: 1 }));                   // 多余键
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "event", version: 1, generation: 1, seq: 10 }); // 缺 kind
  assert.equal(api.status().unknownMessages, 8, "全部丢弃并同款计数");
  assert.deepEqual({ kind: row().lastEvent.kind, seq: row().lastEvent.seq }, { kind: "success", seq: 5 }, "被丢事件不得改动 lastEvent");
  api.receive(evt({ seq: 11, kind: "retry" }));
  assert.deepEqual({ kind: row().lastEvent.kind, seq: row().lastEvent.seq }, { kind: "retry", seq: 11 }, "丢弃后合法事件恢复单调推进");
  api.dispose();
});

test("obsidian event dispose 后拒收：信封直接拒，lastEvent 不再变化", () => {
  const { ctx, win } = loadPackSandbox({ dark: true });
  const inst = "a".repeat(32), nonce = "b".repeat(32);
  const api = activate(ctx, inst, nonce, null);
  mountHost(ctx, api, inst, nonce, 1, "live");
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "event", version: 1, generation: 1, seq: 1, kind: "success" });
  const rowFn = win.__raxThemeDiags[inst];
  assert.equal(rowFn().lastEvent.seq, 1);
  api.dispose();
  assert.equal(win.__raxThemeDiags[inst], undefined, "销毁后实例诊断键已注销");
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "event", version: 1, generation: 1, seq: 2, kind: "error" });
  assert.equal(rowFn().lastEvent.seq, 1, "dispose 后事件不再被接受");
  assert.equal(api.status().disposed, true);
  assert.equal(api.status().resources.listeners, 0, "已销毁零资源快照契约保持");
});

test("obsidian 诊断多实例：同主题 live＋trial 键独立、行有界、登记表 null 原型、旧 themeId 键继续写", () => {
  const { ctx, win } = loadPackSandbox({ dark: true });
  const instA = "11".repeat(16), nonceA = "31".repeat(16);
  const instB = "22".repeat(16), nonceB = "32".repeat(16);
  const apiA = activate(ctx, instA, nonceA, null);
  mountHost(ctx, apiA, instA, nonceA, 1, "live");
  const apiB = activate(ctx, instB, nonceB, null);
  mountHost(ctx, apiB, instB, nonceB, 2, "trial");
  const reg = win.__raxThemeDiags;
  assert.equal(Object.getPrototypeOf(reg), null, "登记表为 Object.create(null)");
  assert.equal(typeof reg[instA], "function", "A 持有读时现算的诊断函数");
  assert.equal(typeof reg[instB], "function", "B 持有读时现算的诊断函数");
  const rowA = reg[instA](), rowB = reg[instB]();
  assert.equal(rowA.instance, instA);
  assert.equal(rowA.themeId, "obsidian");
  assert.equal(rowA.version, OBS_VERSION);
  assert.equal(rowA.mode, "live");
  assert.equal(rowB.mode, "trial");
  assert.ok(Number.isFinite(rowA.t) && Number.isFinite(rowA.frames));
  assert.equal(reg.obsidian.__zuInstance, instB, "旧 themeId 键继续写（最后发布者）");
  assert.equal(win.__raxThemeDiag.__zuInstance, instB, "单入口=最后激活者");
  assertBoundedRow(rowA, "rowA");
  assertBoundedRow(rowB, "rowB");
  apiA.receive({ __raxTheme: nonceA, dir: "host", instance: instA, type: "event", version: 1, generation: 1, seq: 3, kind: "submitPulse" });
  assert.equal(reg[instA]().lastEvent.kind, "submitPulse");
  assert.equal(reg[instB]().lastEvent, undefined, "B 的事件账不受 A 影响");
  apiA.dispose();
  apiB.dispose();
});

test("obsidian 诊断销毁：instance 键只删自己；themeId 键让渡给同包存活实例（N3）；无存活才删＋零资源快照", () => {
  const { ctx, win } = loadPackSandbox({ dark: true });
  const instA = "11".repeat(16), nonceA = "31".repeat(16);
  const instB = "22".repeat(16), nonceB = "32".repeat(16);
  const apiA = activate(ctx, instA, nonceA, null);
  mountHost(ctx, apiA, instA, nonceA, 1, "live");
  const apiB = activate(ctx, instB, nonceB, null);
  mountHost(ctx, apiB, instB, nonceB, 2, "live");
  apiB.receive({ __raxTheme: nonceB, dir: "host", instance: instB, type: "dispose" });
  assert.equal(win.__raxThemeDiags[instB], undefined, "B 只删自己的 instance 键");
  assert.equal(typeof win.__raxThemeDiags[instA], "function", "A 的键不动");
  assert.equal(win.__raxThemeDiags.obsidian.__zuInstance, instA, "N3：themeId 键让渡给同包存活的 A（trial 先销毁不失锚）");
  const served = win.__raxThemeDiag();
  assert.ok(served && typeof served === "object", "单入口让渡后仍可调用");
  assert.equal(served.instance, instA, "让渡给仍在运行的 A");
  apiA.receive({ __raxTheme: nonceA, dir: "host", instance: instA, type: "dispose" });
  const zero = win.__raxThemeDiag();
  assert.deepEqual(
    { instances: zero.instances, tickers: zero.tickers, listeners: zero.listeners, textures: zero.textures, canvases: zero.canvases, audioContexts: zero.audioContexts },
    { instances: 0, tickers: 0, listeners: 0, textures: 0, canvases: 0, audioContexts: 0 },
    "无存活实例时单入口返回零资源快照",
  );
  assert.equal(Object.keys(win.__raxThemeDiags).length, 0, "登记表清空");
});

test("真 Core 会话×真 obsidian 包双世界桥：ready 带 caps 过桥；env.ai 到包（W4-A02 caps 集成后转绿：aiOk 门槛放行包报版本）", async () => {
  /* 共享 DOM 桩＋workspace 戏台（范式同 tests/theme-pack-obsidian.test.cjs 的 stats 用例：
   * root→wsShell→frame→scroll→dock→compShell，两世界看同一份 DOM，彼此只经 postMessage 往来） */
  const { ctx, doc, win: packWin } = loadPackSandbox({ dark: true });
  const created = [];
  const origCreate = doc.createElement;
  doc.createElement = (tag) => { const el = origCreate(tag); created.push(el); return el; };
  const scroll = makeEl("div", { "data-v4-timeline-scroll": "true", "data-render-unit-count": "0" });
  const frame = makeEl("div", { "data-workspace-conversation-frame": "true" });
  frame.querySelector = (s) => (s.includes("timeline-scroll") ? scroll : null);
  const compShell = makeEl("div", { "data-composer-layout": "true" });
  compShell.getBoundingClientRect = () => ({ left: 100, top: 500, right: 700, bottom: 620, x: 100, y: 500, width: 600, height: 120 });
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
  doc.querySelector = (sel) => {
    const m = /^\[data-zu-theme-(instance|host|slot)="([0-9a-f]{32})"\]$/.exec(sel);
    if (m) return created.find((el) => el.getAttribute("data-zu-theme-" + m[1]) === m[2]) || null;
    return null;
  };

  /* 双世界桥：出站消息 JSON 克隆后派发给两个世界的 message 监听（source=接收方窗口，浏览器语义）。 */
  const INST = "d".repeat(32), NONCE = "e".repeat(32), DIGEST = "f".repeat(64);
  const packListeners = [];
  packWin.addEventListener = (t, fn) => { if (t === "message") packListeners.push(fn); };
  packWin.removeEventListener = (t, fn) => { const i = packListeners.indexOf(fn); if (i >= 0) packListeners.splice(i, 1); };
  const mainListeners = [];
  const mainWin = {
    setTimeout, clearTimeout,
    addEventListener: (t, fn) => { if (t === "message") mainListeners.push(fn); },
    removeEventListener: (t, fn) => { const i = mainListeners.indexOf(fn); if (i >= 0) mainListeners.splice(i, 1); },
  };
  const traffic = [];
  const deliver = (raw, from) => {
    const data = JSON.parse(JSON.stringify(raw));
    traffic.push({ dir: data.dir, type: data.type, data });
    if (from === "pkg") mainListeners.forEach((fn) => fn({ source: mainWin, data }));
    else packListeners.forEach((fn) => fn({ source: packWin, data }));
  };
  mainWin.postMessage = (msg) => deliver(msg, "host");

  /* 隔离世界：真 obsidian 包（先于会话激活，包出站帧经 boot.post 过桥）。 */
  const api = ctx.__raxExports.pkg.activate({
    instance: INST,
    nonce: NONCE,
    themeId: "obsidian",
    version: OBS_VERSION,
    lang: "zh",
    lockDigest: DIGEST,
    tokens: { scene: {}, color: {} },
    post: (m) => deliver(m, "pkg"),
  });

  /* 主世界：真 Core 会话切片（05-theme-client.js 提供 zuTheme* 助手 + 05-theme-session.js）。 */
  const ctxA = vm.createContext({ window: mainWin, document: doc, setTimeout, clearTimeout, Date, console });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-client.js"), "utf8"), ctxA, { filename: "05-theme-client.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-session.js"), "utf8"), ctxA, { filename: "05-theme-session.js" });
  const DOC = {
    schemaVersion: 3, revision: 1,
    activeThemeIds: ["obsidian"],
    locks: { obsidian: { themeId: "obsidian", digest: DIGEST } },
    previousLocks: {},
    runtime: { quality: "adaptive" },
    settings: {},
  };
  const client = {
    snapshot: () => JSON.parse(JSON.stringify(DOC)),
    subscribe: (fn) => { client.subs = (client.subs || []).concat(fn); return () => {}; },
    onEvent: (fn) => { client.evt = (client.evt || []).concat(fn); return () => {}; },
    request: (action, payload, done) => {
      if (action === "theme-load") done({ ok: true, instance: INST, nonce: NONCE, lockDigest: DIGEST, version: OBS_VERSION });
      return action + ":" + (client.n = (client.n || 0) + 1);
    },
    lang: () => "zh", tokens: () => ({}), loadError: () => null,
  };
  const statistics = { record() {}, query(clear, done) { done({ ok: true, today: {}, total: {} }); } };
  const session = ctxA.zuThemeCreateSession({ client, document: doc, window: mainWin, generation: 1, lang: "zh", statistics });

  /* 绿（包端）：hello→ready 过桥且带 caps；live 实例 ready。 */
  const ready = traffic.find((t) => t.dir === "pkg" && t.type === "ready");
  assert.ok(ready, "真包 ready 过桥：" + JSON.stringify(traffic.map((t) => [t.dir, t.type])));
  assert.deepEqual(ready.data.caps, { ai: 1, events: 1, diag: 1, link: 1, policy: 1, weather: 1 });
  assert.equal(ready.data.version, OBS_VERSION);
  const status = () => JSON.parse(JSON.stringify(session.status()));
  assert.deepEqual(status().instances.map((i) => [i.themeId, i.mode, i.state]), [["obsidian", "live", "ready"]], "真包出首帧后会话转 ready");
  const firstFrame = traffic.find((t) => t.dir === "pkg" && t.type === "firstFrame");
  assert.ok(firstFrame && firstFrame.data.width > 0, "workspace 戏台出真首帧");

  /* 红（预期）：喂 ai 样本＋忙碌翻转 → 广播 env；aiOk 门槛放行包报版本（W4-A02 caps 集成）→ env 携带 ai。
   * Core 语义（envStateFor）：!envBusy 时 phase 恒 "idle"——aiUpdate 的同步广播（busy 尚未翻转）必然是
   * idle 帧，generating 在 workChanged(true) 的 150ms 去抖广播里；断言取「最后一帧 ai」。 */
  session.aiUpdate({ tps: 90, phase: "generating", contextPct: 40, quotaPct: 20 });
  session.workChanged(true);
  await new Promise((r) => setTimeout(r, 260));   // 冲掉 workChanged 的 150ms env 去抖定时器
  const envFrames = traffic.filter((t) => t.dir === "host" && t.type === "env");
  assert.ok(envFrames.length >= 1, "Core 至少广播过一次 env");
  const withAi = envFrames.filter((t) => t.data.ai && typeof t.data.ai === "object");
  assert.ok(withAi.length >= 1, "env 未携带 ai（W4-A02 caps 集成后 env 必带 ai 对象）——env 帧样例 " + JSON.stringify(envFrames.map((t) => t.data)));
  const busyEnv = withAi[withAi.length - 1];
  assert.equal(busyEnv.data.busy, true, "忙碌翻转已随 env 送达");
  assert.equal(busyEnv.data.ai.phase, "generating", "忙时 ai.phase 现算为 generating");
  assert.equal(busyEnv.data.ai.speedTps, 90);
  assert.equal(withAi[0].data.ai.phase, "idle", "不忙时 phase 恒 idle（envStateFor 既有语义）");
  const horizon = api.status().horizon;
  assert.equal(horizon && horizon.semantic, "running", "包内 aiSink（horizon 语义态）随 env 收到 phase");
  /* 忙碌解除：phase 回 idle（ai 仍随协商持续附带） */
  session.workChanged(false);
  await new Promise((r) => setTimeout(r, 260));
  const lastEnv = traffic.filter((t) => t.dir === "host" && t.type === "env").pop();
  assert.equal(lastEnv.data.busy, false, "忙碌解除已随 env 送达");
  assert.equal(lastEnv.data.ai.phase, "idle", "不忙时 phase 回 idle");
  session.dispose();
  api.dispose();
});
