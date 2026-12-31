"use strict";
/* A07 独占测试（W2-A07-01，S3 语义状态光＋IME）：
 * 1) 四相位各配色：thinking 紫、generating 蓝、tool 青、idle 低亮；风险色（warn 黄／critical 红）优先可辨；
 * 2) 事件记账：error 后 10s 内到达的 success 不播庆祝（「失败后不播成功」）；
 * 3) 取消（phase 回 idle 且无 success）不庆祝；
 * 4) IME 合并：最终一次上屏最多一次轻波、取消为零；composition 期间 Enter 不触发 submitPulse；
 * 5) 副作用审计：全包无 preventDefault／stopPropagation／selection 写，新监听全部 passive。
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
    requestAnimationFrame: null,
    cancelAnimationFrame: () => {},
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
  return { scroll, frame, compShell, compParent, dock, root, rectOfComp: () => rectOf(compRect) };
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

function mountLive(ctx, api, inst, nonce) {
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "mount", generation: 1, mode: "live",
    host: makeEl("div", { "data-zu-theme-host": inst }), settings: ctx.zuObsidianSettingsContract().defaults() });
}

function stopAlpha(stop) {
  const m = /([\d.]+)\)$/.exec(String(stop[1]));
  return m ? parseFloat(m[1]) : -1;
}

test("semantic: 四相位各配色——thinking 紫、generating 蓝、tool 青；风险 warn 黄／critical 红优先可辨", () => {
  const { ctx, doc, win } = loadPackSandbox({ dark: true });
  const parent = makeEl("div");
  const glow = ctx.zuObsidianCreateHorizonGlow({ doc, win });
  assert.equal(glow.mount(parent), true);
  glow.resize(800, 600);
  const drawStops = (cfg) => {
    glow.configure(Object.assign({ paletteId: "obsidian", isHome: true, ambient: 0.8 }, cfg));
    glow.draw(0.016);
    return glow.draw ? parent.children[0]._ctx.grads.splice(0).flatMap((g) => g.stops) : [];
  };
  const has = (stops, frag) => stops.some(([, c]) => String(c).includes(frag));
  const idleStops = drawStops({ ai: { phase: "idle", quotaRisk: "normal", contextRisk: "normal", speedTps: 0 } });
  const thinkStops = drawStops({ ai: { phase: "thinking", quotaRisk: "normal", contextRisk: "normal", speedTps: 0 } });
  const genStops = drawStops({ ai: { phase: "generating", quotaRisk: "normal", contextRisk: "normal", speedTps: 90 } });
  const toolStops = drawStops({ ai: { phase: "tool", quotaRisk: "normal", contextRisk: "normal", speedTps: 0 } });
  assert.ok(has(thinkStops, "153,117,242"), "thinking 紫色已上色");
  assert.ok(has(genStops, "56,125,250"), "generating 蓝色已上色");
  assert.ok(has(toolStops, "31,173,204"), "tool 青色已上色");
  assert.ok(!has(idleStops, "153,117,242") && !has(idleStops, "56,125,250") && !has(idleStops, "31,173,204"), "idle 无任务相位色");
  /* idle 低亮：同一梯度位置 idle 的 alpha 低于忙碌相位 */
  const maxAlpha = (stops) => Math.max(...stops.map(stopAlpha));
  assert.ok(maxAlpha(idleStops) < maxAlpha(thinkStops), "空闲低亮（idle 最大 alpha < thinking）");
  /* 风险优先：warn 黄、critical 红盖过相位色 */
  const warnStops = drawStops({ ai: { phase: "thinking", quotaRisk: "normal", contextRisk: "warn", speedTps: 0 } });
  assert.ok(has(warnStops, "242,184,74"), "contextRisk warn 黄色仍可辨");
  const critStops = drawStops({ ai: { phase: "thinking", quotaRisk: "normal", contextRisk: "critical", speedTps: 0 } });
  assert.ok(has(critStops, "240,92,87"), "contextRisk critical 红色仍可辨");
  assert.ok(!has(critStops, "153,117,242"), "critical 时相位紫让位风险红");
  glow.dispose();
});

test("semantic: error 后 10s 内的 success 不播庆祝；抑制窗外的 success 正常庆祝", () => {
  const { ctx, doc, clock } = loadPackSandbox({ dark: true });
  buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce);
  const evt = (seq, kind) => api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "event", version: 1, generation: 1, seq, kind });
  evt(1, "error");
  assert.equal(api.status().semantic, "error", "error 短红已入语义态");
  assert.equal(api.status().lastEvent.kind, "error");
  evt(2, "success");
  assert.equal(api.status().semantic, "error", "失败后 10s 内的 success 不播成功");
  assert.equal(api.status().ripple.waves, 0, "无庆祝潮涌");
  clock.advance(10001);
  evt(3, "success");
  assert.equal(api.status().semantic, "long-task-complete", "抑制窗外 success 正常庆祝");
  assert.equal(api.status().ripple.waves, 1, "庆祝潮涌已注入");
  assert.equal(api.status().lastEvent.seq, 3);
  api.dispose();
});

test("semantic: 取消不庆祝——generating 回 idle（无 success 事件）无潮涌、语义回 idle", () => {
  const { ctx, doc } = loadPackSandbox({ dark: true });
  buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce);
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "env", busy: true, mobile: false, panelOpen: false,
    ai: { version: 1, phase: "generating", speedTps: 120, contextRisk: "normal", quotaRisk: "normal" } });
  assert.equal(api.status().semantic, "running", "忙碌即 running");
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "env", busy: false, mobile: false, panelOpen: false,
    ai: { version: 1, phase: "idle", speedTps: null, contextRisk: "normal", quotaRisk: "normal" } });
  assert.equal(api.status().semantic, "idle", "取消（phase 回 idle 且无 success）不庆祝，直接回 idle");
  assert.equal(api.status().ripple.waves, 0, "取消无庆祝潮涌");
  api.dispose();
});

test("semantic: IME 合并——上屏一次一轻波、取消零波；composition 期间 Enter 不触发 submitPulse", () => {
  const { ctx, doc, clock, listeners } = loadPackSandbox({ dark: true });
  const stage = buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce);
  const compShell = stage.compShell;
  const fakeInput = makeEl("textarea");
  fakeInput.closest = (sel) => (String(sel).includes("data-composer-layout") ? compShell : null);
  const fire = (type, ev) => listeners.get(type)(Object.assign({ target: fakeInput }, ev));
  /* 取消：compositionend 空 data → input 不出波 */
  fire("compositionstart", {});
  fire("compositionupdate", { data: "ni" });
  fire("compositionend", { data: "" });
  fire("input", { data: "" });
  assert.equal(api.status().ripple.waves, 0, "取消的 IME 提交零波");
  /* 正常上屏：compositionend 带 data 后首个 input → 恰好一次轻波 */
  clock.advance(200);
  fire("compositionstart", {});
  fire("compositionupdate", { data: "nihao" });
  fire("compositionend", { data: "你好" });
  fire("input", { data: "你好" });
  assert.equal(api.status().ripple.waves, 1, "最终一次上屏恰好一次轻波");
  const peak = api.status().ripple.peak;
  assert.ok(peak > 0 && peak <= 0.5, "轻波幅度（peak=" + peak + "）");
  /* 同一提交的第二个 input（去重）：不再加波 */
  fire("input", { data: "你好" });
  assert.equal(api.status().ripple.waves, 1, "合并：后续 input 不再加波");
  /* composition 期间的 Enter（候选确认）：不触发 submitPulse／submit kick */
  const kick = listeners.get("keydown");
  kick({ key: "Enter", shiftKey: false, isComposing: true, target: fakeInput });
  kick({ key: "Enter", shiftKey: false, keyCode: 229, target: fakeInput });
  assert.equal(compShell.getAttribute("data-zu-obs-submit-kick"), null, "组合输入期间的 Enter 不触发 submit kick");
  /* 非组合 Enter 照常触发（同一监听） */
  clock.advance(400);
  const fakeSend = makeEl("button", { "data-testid": "v4-composer-send" });
  fakeSend.disabled = false;
  compShell.querySelector = () => fakeSend;
  kick({ key: "Enter", shiftKey: false, isComposing: false, target: fakeInput });
  assert.equal(compShell.getAttribute("data-zu-obs-submit-kick"), "1", "非组合 Enter 照常提交");
  api.dispose();
});

test("semantic: 副作用审计——无 preventDefault／stopPropagation／selection 写；composition／input／scroll 监听全部 passive", () => {
  const files = fs.readdirSync(PACK_DIR).filter((n) => n.endsWith(".js")).sort();
  /* 去注释后扫代码本体（注释里的禁词是合规说明，不是调用） */
  const stripComments = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
  const banned = [
    [/preventDefault/, "preventDefault"],
    [/stopPropagation|stopImmediatePropagation/, "stopPropagation"],
    [/removeAllRanges|addRange\(|selectAllChildren|setSelectionRange|selectionStart\s*=|selectionEnd\s*=/, "selection 写"],
  ];
  for (const f of files) {
    const src = stripComments(fs.readFileSync(path.join(PACK_DIR, f), "utf8"));
    for (const [re, label] of banned) {
      assert.equal(re.test(src), false, f + " 不得包含 " + label);
    }
    /* W4（IF-v2 §J「取消／关闭清理并恢复原焦点」）：唯一允许的 .focus( 是设置页关闭时把焦点
     * 还给打开前记录的元素（prevFocus 保存→恢复），且仅存在于 21-settings-ui.js；
     * 其余任何对宿主元素的 focus 调用仍视为抢焦点。 */
    const focusCalls = [...src.matchAll(/\.focus\(/g)];
    if (f === "21-settings-ui.js") {
      assert.equal(focusCalls.length, 1, f + " 仅允许 prevFocus 恢复这一处 .focus(");
      assert.match(src, /prevFocus && typeof prevFocus\.focus === "function"/, f + " 恢复焦点必须守卫在打开前记录的元素上");
    } else {
      assert.equal(focusCalls.length, 0, f + " 不得包含 .focus(（抢焦点）");
    }
  }
  const { ctx, doc, listeners, docListenerRecs } = loadPackSandbox({ dark: true });
  buildStage(doc);
  const { api, inst, nonce } = activate(ctx, null);
  mountLive(ctx, api, inst, nonce);
  for (const type of ["compositionstart", "compositionupdate", "compositionend", "input", "scroll", "transitionrun"]) {
    const rec = docListenerRecs.find((r) => r.type === type);
    assert.ok(rec, type + " 监听已挂 document");
    assert.equal(rec.opts && rec.opts.passive, true, type + " 监听为 passive");
  }
  assert.equal(api.status().resources.listeners, 15, "监听总数记账（桥 1＋既有 8＋新增 6）");
  api.dispose();
  assert.equal(api.status().resources.listeners, 0, "dispose 全部解绑");
});
