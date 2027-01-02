"use strict";
/* A07 独占测试（W5-A07-03，真机回修：策略回升唤醒与遮挡检测确定化）：
 * ① trial/promote 路径 level 3 挂载 → policy 回升 level 0 → 1 秒内 frames 前进（缺陷 A；
 *   变异钉：删 applyBudgetStep 的唤醒调用此用例必红）；
 * ② 遮挡面加入 DOM → 500ms 内 frames 停；移除 → 500ms 内恢复；循环 20 次无卡死（缺陷 B；
 *   变异钉：预筛恒 false 此用例必红）；
 * ③ 遮挡期间收到 policy 变化 → 撤遮挡后按新档位恢复（s7k-remount-static 真机链路复刻）；
 * ④ lightFx=rainbow 下重复②③（fx 路径同保）；
 * ⑤ 无关 DOM 变更不触发 syncScene／任何布局读取（MutationObserver 回调零布局读，计数桩）。
 * 夹具范式同 tests/theme-pack-obsidian-idle.test.cjs（loadPackSandbox＋FakeMutationObserver）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const pack = require("./helpers/theme-pack-load.cjs");

const ROOT = path.resolve(__dirname, "..");
const PACK_DIR = path.join(ROOT, "src", "theme-pack", "obsidian");
const OBS_VERSION = pack.packEntryVersionOfDir("obsidian", PACK_DIR);
const OBS_SCHEMA_KEY = pack.packSchemaKeyOfDir("obsidian", PACK_DIR);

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
          beginPath: () => {}, closePath: () => {}, moveTo: () => {}, lineTo: () => {},
          arcTo: () => {}, roundRect: () => {}, stroke: () => {}, fillRect: () => {},
          clearRect: () => {}, fillText: () => {}, setTransform: () => {}, save: () => {},
          restore: () => {}, clip: () => {},
          createRadialGradient: () => ({ addColorStop: () => {} }),
          createLinearGradient: () => ({ addColorStop: () => {} }),
        };
        return el._ctx;
      }
      return null;
    },
  };
  /* 遮挡预筛用的简易选择器匹配：只支持测试用到的 [k="v"] 与 .class 形态 */
  el.matches = (sel) => String(sel).split(",").some((tok) => {
    tok = tok.trim();
    const m = /^\[([^=\]]+)="?([^\]"]*)"?\]$/.exec(tok);
    if (m) return el.getAttribute(m[1]) === m[2];
    if (tok.charAt(0) === ".") return (" " + el.className + " ").indexOf(" " + tok.slice(1).split(".")[0]) >= 0 && tok.slice(1).split(".").every((c) => (" " + el.className + " ").indexOf(" " + c) >= 0);
    return false;
  });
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

/* FakeMutationObserver：记录实例与 observe 配置，支持手工投递 records（真机遮挡面增删的等价物） */
function makeMoHarness() {
  const obs = [];
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.target = null; this.opts = null; obs.push(this); }
    observe(t, o) { this.target = t; this.opts = o; }
    disconnect() { this.target = null; this.opts = null; }
    fire(records) { if (this.target) this.cb(records, this); }
  }
  return { FakeMutationObserver, obs };
}

function loadPackSandbox(extra = {}) {
  const clock = extra.clock || makeClock();
  const styles = new Map();
  const docElAttrs = new Map();
  const listeners = new Map();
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
    body: docEl, /* 遮挡观察器落点（真机为 document.body；sandbox 里与 documentElement 同体） */
    head,
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => styles.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) { listeners.set(type, fn); },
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
  return { ctx, doc, win, clock, styles, docElAttrs, listeners, winListeners };
}

/* workspace 戏台（范式同 theme-pack-obsidian-idle.test.cjs） */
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

/* 门控 covers 查询劫持：doc.querySelectorAll 对以 [role="dialog"] 开头的 covers 选择器返回 coversInDom */
function hijackCovers(doc, coversInDom) {
  const base = doc.querySelectorAll;
  doc.querySelectorAll = (sel) => (String(sel).indexOf('[role="dialog"]') === 0 ? coversInDom : base(sel));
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

function mountInstance(ctx, api, inst, nonce, mode, settings) {
  const base = ctx.zuObsidianSettingsContract().defaults();
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "mount", generation: 1, mode,
    host: makeEl("div", { "data-zu-theme-host": inst }), settings: Object.assign(base, settings || {}) });
}

function policyMsg(inst, nonce, seq, level, mode, reason) {
  return { __raxTheme: nonce, dir: "host", instance: inst, type: "policy", version: 1, generation: 1,
    seq, mode: mode || "auto", level, reason: reason || "user" };
}

/* 找到遮挡预筛观察器（落点是 body／documentElement 且 childList+subtree；wsMo 观察的是 workspace root，据此区分） */
function findCoverObserver(moObs, doc) {
  return moObs.filter((o) => o.target && o.opts && o.opts.childList === true && o.opts.subtree === true &&
    (o.target === doc.body || o.target === doc.documentElement));
}

/* 分步推进：clock.advance 一次性跳时会让链式 setTimeout 以跳后时刻为基准（真实定时器从回调时刻起算，
 * 无此偏差），policy 一次只改一级的步进链（每级 120ms）必须小步推进才符合真机时序 */
function advanceMs(clock, total, step) {
  for (let left = total; left > 0; left -= step) clock.advance(Math.min(step, left));
}

test("真机回修①：trial/promote 路径在 level 3 挂载 → policy 回升 level 0 → 1 秒内 frames 前进；live 冷挂载同链路行为一致", () => {
  const { ctx, clock } = loadPackSandbox({ dark: true });
  buildStage(ctx.document);
  const { api, inst, nonce } = activate(ctx, null);
  mountInstance(ctx, api, inst, nonce, "trial");
  assert.ok(clock.raf.scheduled >= 1, "trial mount 默认档有循环");
  /* static level 3：一次降一级步进到底，最终循环全停 */
  api.receive(policyMsg(inst, nonce, 1, 3, "static"));
  advanceMs(clock, 600, 100);
  assert.equal(api.status().resources.tickers, 0, "static 下循环收敛归零");
  assert.equal(api.status().policyLevel, 3);
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "promote" });
  assert.equal(api.status().resources.tickers, 0, "promote 本身不改变预算");
  /* 档位回升：1 秒内（步进 3→0 各 120ms）frames 必须前进、循环必须起跑 */
  const f0 = api.status().frames;
  api.receive(policyMsg(inst, nonce, 2, 0, "auto"));
  advanceMs(clock, 1000, 100);
  assert.ok(api.status().resources.tickers >= 1, "档位回升后循环被唤醒（tickers≥1）");
  clock.pumpFrames(5, 16);
  assert.ok(api.status().frames > f0, "1 秒内 frames 前进（" + f0 + "→" + api.status().frames + "）");
  api.dispose();

  /* 对照：live 冷挂载同链路（static→auto）同结果 */
  const ctx2Sandbox = loadPackSandbox({ dark: true });
  buildStage(ctx2Sandbox.doc);
  const live = activate(ctx2Sandbox.ctx, null);
  mountInstance(ctx2Sandbox.ctx, live.api, live.inst, live.nonce, "live");
  live.api.receive(policyMsg(live.inst, live.nonce, 1, 3, "static"));
  advanceMs(ctx2Sandbox.clock, 600, 100);
  assert.equal(live.api.status().resources.tickers, 0, "live 冷挂载 static 同样收敛归零");
  const fLive = live.api.status().frames;
  live.api.receive(policyMsg(live.inst, live.nonce, 2, 0, "auto"));
  advanceMs(ctx2Sandbox.clock, 1000, 100);
  assert.ok(live.api.status().resources.tickers >= 1, "live 冷挂载档位回升同被唤醒");
  ctx2Sandbox.clock.pumpFrames(5, 16);
  assert.ok(live.api.status().frames > fLive, "live 冷挂载 frames 前进");
  live.api.dispose();
});

test("真机回修②：遮挡面加入 DOM → 500ms 内 frames 停；移除 → 500ms 内恢复；循环 20 次无卡死、定时器零残留", () => {
  const mo = makeMoHarness();
  const { ctx, doc, clock } = loadPackSandbox({ dark: true, mutationObserver: mo.FakeMutationObserver });
  buildStage(doc);
  const coversInDom = [];
  hijackCovers(doc, coversInDom);
  const { api, inst, nonce } = activate(ctx, null);
  mountInstance(ctx, api, inst, nonce, "live");
  const coverObs = findCoverObserver(mo.obs, doc);
  assert.equal(coverObs.length, 1, "遮挡预筛观察器恰好一个");
  assert.ok(coverObs[0].opts.attributes === undefined, "childList 观察不带 attributes");
  clock.pumpFrames(3, 16);
  const fRun = api.status().frames;
  assert.ok(fRun >= 1, "基线：无遮挡时有帧");

  /* 遮挡加入 → ≤500ms 内暂停（frames 停、tickers 归零） */
  const dlg = makeEl("div", { role: "dialog" });
  coversInDom.push(dlg);
  coverObs[0].fire([{ addedNodes: [dlg], removedNodes: [] }]);
  clock.advance(500);
  assert.equal(api.status().resources.tickers, 0, "遮挡加入后循环暂停");
  const fPaused = api.status().frames;
  clock.pumpFrames(5, 16);
  assert.equal(api.status().frames, fPaused, "遮挡期间 frames 停");

  /* 遮挡移除 → ≤500ms 内恢复 */
  coversInDom.pop();
  coverObs[0].fire([{ addedNodes: [], removedNodes: [dlg] }]);
  clock.advance(500);
  assert.ok(api.status().resources.tickers >= 1, "遮挡移除后循环恢复");
  clock.pumpFrames(3, 16);
  assert.ok(api.status().frames > fPaused, "遮挡移除后 frames 前进");

  /* 循环 20 次开合无卡死；每次命中排一个 180ms timer，advance 后清账 */
  for (let i = 0; i < 20; i++) {
    coversInDom.push(dlg);
    coverObs[0].fire([{ addedNodes: [dlg], removedNodes: [] }]);
    clock.advance(500);
    assert.equal(api.status().resources.tickers, 0, "第 " + (i + 1) + " 轮遮挡加入后暂停");
    coversInDom.pop();
    coverObs[0].fire([{ addedNodes: [], removedNodes: [dlg] }]);
    clock.advance(500);
  }
  assert.ok(api.status().resources.tickers >= 1, "20 轮开合后仍能恢复（无卡死）");
  clock.pumpFrames(3, 16);
  assert.ok(api.status().frames > fPaused, "20 轮开合后 frames 继续前进");
  assert.equal(clock.pendingTimers(), 0, "稳态零常驻定时器");
  api.dispose();
});

test("真机回修③：遮挡期间收到 policy 变化 → 撤遮挡后按新档位恢复（s7k remount 真机链路复刻）", () => {
  const mo = makeMoHarness();
  const { ctx, doc, clock } = loadPackSandbox({ dark: true, mutationObserver: mo.FakeMutationObserver });
  buildStage(doc);
  const coversInDom = [];
  hijackCovers(doc, coversInDom);
  const { api, inst, nonce } = activate(ctx, null);
  /* 面板遮挡期间 trial 挂载（s7k：面板停用→再启用的全程面板都开着）。
   * FIXOBS R1（规格 §9.1 #30① 勘误①落包）：首帧前 covered 豁免——遮挡中挂载首帧必须照出、
   * 首帧拍不暂停；转正（promote）后 covered 恢复计数，下方「维持暂停」断言原样保留。 */
  const dlg = makeEl("div", { role: "dialog" });
  coversInDom.push(dlg);
  mountInstance(ctx, api, inst, nonce, "trial");
  const coverObs = findCoverObserver(mo.obs, doc);
  assert.ok(api.status().frames >= 1, "遮挡中挂载首帧照出（#30①：首帧前豁免 covered，不得 8s init_failed）");
  /* 遮挡中 policy → static level 3 */
  api.receive(policyMsg(inst, nonce, 1, 3, "static"));
  advanceMs(clock, 1000, 100);
  assert.equal(api.status().policyLevel, 3, "档位实到 3");
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "promote" });
  /* 遮挡中切回 auto level 0：正确行为是保持暂停（面板仍挡着），但唤醒判据必须已按新档位就绪 */
  api.receive(policyMsg(inst, nonce, 2, 0, "auto"));
  advanceMs(clock, 1000, 100);
  assert.equal(api.status().policyLevel, 0);
  assert.equal(api.status().resources.tickers, 0, "面板仍遮挡：维持暂停");
  const fBlocked = api.status().frames;
  clock.pumpFrames(5, 16);
  assert.equal(api.status().frames, fBlocked, "遮挡期间 frames 停");
  /* 撤遮挡（关面板）：≤500ms 内按新档位（level 0）恢复 */
  coversInDom.pop();
  coverObs[0].fire([{ addedNodes: [], removedNodes: [dlg] }]);
  clock.advance(500);
  assert.ok(api.status().resources.tickers >= 1, "撤遮挡后按新档位恢复循环");
  clock.pumpFrames(3, 16);
  assert.ok(api.status().frames > fBlocked, "撤遮挡后 frames 前进");
  api.dispose();
});

test("真机回修④：lightFx=rainbow 下重复②③——遮挡停／撤恢复与遮挡中 policy 变化同保", () => {
  const mo = makeMoHarness();
  const { ctx, doc, clock } = loadPackSandbox({ dark: true, mutationObserver: mo.FakeMutationObserver });
  buildStage(doc);
  const coversInDom = [];
  hijackCovers(doc, coversInDom);
  const { api, inst, nonce } = activate(ctx, null);
  mountInstance(ctx, api, inst, nonce, "live", { lightFx: "rainbow" });
  assert.equal(api.status().lightFx, "rainbow");
  const coverObs = findCoverObserver(mo.obs, doc);
  clock.pumpFrames(3, 16);
  const fRun = api.status().frames;
  assert.ok(fRun >= 1, "rainbow 基线有帧（fx 路径）");

  /* ② 遮挡加入 → 停；移除 → 恢复 */
  const dlg = makeEl("div", { role: "dialog" });
  coversInDom.push(dlg);
  coverObs[0].fire([{ addedNodes: [dlg], removedNodes: [] }]);
  clock.advance(500);
  assert.equal(api.status().resources.tickers, 0, "rainbow：遮挡加入后暂停");
  const fPaused = api.status().frames;
  clock.pumpFrames(5, 16);
  assert.equal(api.status().frames, fPaused, "rainbow：遮挡期间 frames 停");
  coversInDom.pop();
  coverObs[0].fire([{ addedNodes: [], removedNodes: [dlg] }]);
  clock.advance(500);
  assert.ok(api.status().resources.tickers >= 1, "rainbow：遮挡移除后恢复");
  clock.pumpFrames(3, 16);
  assert.ok(api.status().frames > fPaused, "rainbow：恢复后 frames 前进");

  /* ③ 遮挡中 policy 变化 → 撤遮挡后按新档位恢复 */
  coversInDom.push(dlg);
  coverObs[0].fire([{ addedNodes: [dlg], removedNodes: [] }]);
  clock.advance(500);
  assert.equal(api.status().resources.tickers, 0, "rainbow：再次遮挡暂停");
  api.receive(policyMsg(inst, nonce, 1, 3, "static"));
  advanceMs(clock, 1000, 100);
  assert.equal(api.status().policyLevel, 3, "rainbow：档位实到 3");
  api.receive(policyMsg(inst, nonce, 2, 0, "auto"));
  advanceMs(clock, 1000, 100);
  assert.equal(api.status().policyLevel, 0);
  assert.equal(api.status().resources.tickers, 0, "rainbow：遮挡中维持暂停");
  const fBlocked = api.status().frames;
  coversInDom.pop();
  coverObs[0].fire([{ addedNodes: [], removedNodes: [dlg] }]);
  clock.advance(500);
  assert.ok(api.status().resources.tickers >= 1, "rainbow：撤遮挡后按新档位恢复");
  clock.pumpFrames(3, 16);
  assert.ok(api.status().frames > fBlocked, "rainbow：撤遮挡后 frames 前进");
  assert.equal(clock.pendingTimers(), 0, "稳态零常驻定时器");
  api.dispose();
});

test("真机回修⑤：无关 DOM 变更不触发 syncScene／任何布局读取（回调零布局读，计数桩）；子树含遮挡面仍命中", () => {
  const mo = makeMoHarness();
  const { ctx, doc, clock } = loadPackSandbox({ dark: true, mutationObserver: mo.FakeMutationObserver });
  const stage = buildStage(doc);
  const coversInDom = [];
  hijackCovers(doc, coversInDom);
  const { api, inst, nonce } = activate(ctx, null);
  mountInstance(ctx, api, inst, nonce, "live");
  const coverObs = findCoverObserver(mo.obs, doc);
  clock.advance(300);
  clock.pumpFrames(2, 16);
  const reads0 = stage.counters.compRectReads;

  /* 无关 DOM 变更（时间线文本／普通节点）：回调同步执行后、advance 之后都不读布局（syncScene 未跑） */
  const textish = makeEl("span");
  textish.textContent = "timeline text changed";
  coverObs[0].fire([{ addedNodes: [textish], removedNodes: [] }]);
  assert.equal(stage.counters.compRectReads, reads0, "预筛回调同步执行零布局读取");
  clock.advance(500);
  clock.pumpFrames(3, 16);
  assert.equal(stage.counters.compRectReads, reads0, "未命中预筛不触发 syncScene（布局读计数不变）");
  assert.ok(api.status().resources.tickers >= 1, "无关变更不打断既有循环");

  /* 对照：子树含遮挡面的容器节点命中预筛（querySelector 分支），syncScene 真跑（布局读计数前进） */
  const dlg = makeEl("div", { role: "dialog" });
  coversInDom.push(dlg);
  const wrapper = makeEl("div");
  wrapper.querySelector = (s) => (String(s).includes('role="dialog"') ? dlg : null);
  coverObs[0].fire([{ addedNodes: [wrapper], removedNodes: [] }]);
  assert.equal(stage.counters.compRectReads, reads0, "命中回调本身仍零布局读取");
  clock.advance(500);
  assert.ok(stage.counters.compRectReads > reads0, "子树命中触发 syncScene（门控重验真实发生）");
  assert.equal(api.status().resources.tickers, 0, "遮挡生效循环暂停");
  coversInDom.pop();
  coverObs[0].fire([{ addedNodes: [], removedNodes: [wrapper] }]);
  clock.advance(500);
  assert.ok(api.status().resources.tickers >= 1, "容器移除（removedNodes 子树命中）后恢复");
  assert.equal(clock.pendingTimers(), 0, "稳态零常驻定时器");
  api.dispose();
});
