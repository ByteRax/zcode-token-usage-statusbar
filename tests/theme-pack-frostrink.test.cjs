"use strict";
/* FrostRink 主题包单元测试：schema 校验、vm 零泄漏加载、#30 试跑首帧、空闲结霜/输入瞬融、
 * onlyWhenEmpty 守卫、冰球/放风筝双场景切换、设置表单与统计清空、#33 释放守卫、dispose 零残留。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const packLoad = require("./helpers/theme-pack-load.cjs");
const CONTRACT = require(path.join(ROOT, "theme-contract.cjs")).zuThemeContract();
/* 包版本与 schema 依赖键从 90-entry 单点解析（assemblePackage 的 PKG_VERSION 重写随真版本走、恒等；
 * activate 校验 boot.version === PKG_VERSION，钉旧串会在升版时整文件红）。 */
const PKG_VERSION = packLoad.packEntryVersionOf("frostrink");
const SCHEMA_KEY = packLoad.packSchemaKeyOf("frostrink");

const INSTANCE_ID = "a".repeat(32);
const NONCE_ID = "b".repeat(32);
const LOCK_DIGEST = "c".repeat(64);

function makeStyleObj() {
  const map = Object.create(null);
  return new Proxy(map, {
    get(target, prop) {
      if (prop === "setProperty") return (k, v) => { target[k] = String(v); };
      if (prop === "removeProperty") return (k) => { delete target[k]; };
      return target[prop] || "";
    },
    set(target, prop, value) {
      target[prop] = String(value);
      return true;
    }
  });
}

function makeCanvasCtx() {
  const calls = [];
  const grad = { addColorStop() {} };
  return {
    calls,
    clearRect(...a) { calls.push(["clearRect", ...a]); },
    fillRect(...a) { calls.push(["fillRect", ...a]); },
    strokeRect(...a) { calls.push(["strokeRect", ...a]); },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    ellipse() {},
    stroke() { calls.push(["stroke"]); },
    fill() { calls.push(["fill"]); },
    save() {},
    restore() {},
    setTransform() {},
    scale() {},
    translate() {},
    createLinearGradient() { return grad; },
    createRadialGradient() { return grad; },
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    lineCap: "butt",
    lineJoin: "miter"
  };
}

function makeFakeDom(opts) {
  opts = opts || {};
  const listeners = new Map();
  function addEvt(target, type, fn) {
    if (!listeners.has(target)) listeners.set(target, []);
    listeners.get(target).push({ type, fn });
  }
  function removeEvt(target, type, fn) {
    const arr = listeners.get(target);
    if (!arr) return;
    const idx = arr.findIndex((item) => item.type === type && item.fn === fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  function dispatchEvt(target, type, ev) {
    const arr = (listeners.get(target) || []).slice();
    for (const item of arr) {
      if (item.type === type) item.fn(ev || { type, target });
    }
  }

  function makeEl(tag) {
    const el = {
      tagName: String(tag || "div").toUpperCase(),
      id: "",
      className: "",
      textContent: "",
      value: "",
      type: "",
      checked: false,
      disabled: false,
      width: 0,
      height: 0,
      children: [],
      parentNode: null,
      dataset: Object.create(null),
      style: makeStyleObj(),
      attrs: Object.create(null),
      _ctx: tag === "canvas" ? makeCanvasCtx() : null,
      _rect: { left: 120, top: 640, width: 640, height: 110, right: 760, bottom: 750 },
      get isConnected() {
        let cur = this;
        while (cur) {
          if (cur === html) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      get parentElement() { return this.parentNode; },
      classList: {
        contains(c) { return String(el.className).split(/\s+/).includes(c); },
        add(c) { const s = new Set(String(el.className).split(/\s+/).filter(Boolean)); s.add(c); el.className = Array.from(s).join(" "); },
        remove(c) { const s = new Set(String(el.className).split(/\s+/).filter(Boolean)); s.delete(c); el.className = Array.from(s).join(" "); }
      },
      hasAttribute(k) { return k in this.attrs; },
      setAttribute(k, v) {
        this.attrs[k] = String(v);
        if (k === "id") this.id = String(v);
        if (k === "class") this.className = String(v);
        if (k.startsWith("data-")) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          this.dataset[camel] = String(v);
        }
      },
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
      removeAttribute(k) { delete this.attrs[k]; },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      remove() {
        if (this.parentNode) this.parentNode.removeChild(this);
      },
      replaceChildren(...nodes) {
        for (const c of this.children.slice()) this.removeChild(c);
        for (const n of nodes) this.appendChild(n);
      },
      getContext(kind) { return kind === "2d" ? this._ctx : null; },
      getBoundingClientRect() { return Object.assign({}, this._rect); },
      closest(sel) {
        const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
        let cur = this;
        while (cur) {
          if (parts.some((p) => {
            if (p === "form") return cur.tagName === "FORM";
            if (p.startsWith(".")) return String(cur.className).split(/\s+/).includes(p.slice(1));
            if (p.startsWith("[") && p.endsWith("]")) {
              const inner = p.slice(1, -1);
              const eq = inner.indexOf("=");
              if (eq < 0) return inner in cur.attrs;
              const k = inner.slice(0, eq).trim();
              const v = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
              return cur.attrs[k] === v;
            }
            return cur.tagName.toLowerCase() === p.toLowerCase();
          })) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      contains(node) {
        if (node === this) return true;
        return this.children.some((c) => c.contains(node));
      },
      querySelector(sel) {
        const all = this.querySelectorAll(sel);
        return all[0] || null;
      },
      querySelectorAll(sel) {
        const out = [];
        const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
        function matches(node) {
          return parts.some((p) => {
            if (p.startsWith("#")) return node.id === p.slice(1);
            if (p.startsWith(".")) return String(node.className).split(/\s+/).includes(p.slice(1));
            if (p.startsWith("[") && p.endsWith("]")) {
              const inner = p.slice(1, -1);
              const eq = inner.indexOf("=");
              if (eq < 0) return inner in node.attrs;
              const k = inner.slice(0, eq).trim();
              const v = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
              return node.attrs[k] === v;
            }
            const bracketIdx = p.indexOf("[");
            if (bracketIdx > 0 && p.endsWith("]")) {
              const tagPart = p.slice(0, bracketIdx);
              if (node.tagName.toLowerCase() !== tagPart.toLowerCase()) return false;
              const inner = p.slice(bracketIdx + 1, -1);
              const eq = inner.indexOf("=");
              if (eq < 0) return inner in node.attrs;
              const k = inner.slice(0, eq).trim();
              const v = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
              return node.attrs[k] === v;
            }
            return node.tagName.toLowerCase() === p.toLowerCase();
          });
        }
        function walk(node) {
          for (const c of node.children) {
            if (matches(c)) out.push(c);
            walk(c);
          }
        }
        walk(this);
        return out;
      },
      addEventListener(type, fn) { addEvt(this, type, fn); },
      removeEventListener(type, fn) { removeEvt(this, type, fn); },
      dispatchEvent(ev) { dispatchEvt(this, ev.type, ev); },
      click() { dispatchEvt(this, "click", { type: "click", target: this, preventDefault() {}, stopPropagation() {} }); }
    };
    return el;
  }

  const head = makeEl("head");
  const body = makeEl("body");
  const html = makeEl("html");
  html.className = "dark";
  html.appendChild(head);
  html.appendChild(body);

  const wsRoot = makeEl("div");
  wsRoot.setAttribute("data-root-workspace-surface", "interactive");
  wsRoot._rect = { left: 0, top: 0, width: 1280, height: 860, right: 1280, bottom: 860 };
  const wsShell = makeEl("div");
  wsShell.setAttribute("data-workspace-shell", "true");
  wsShell._rect = { left: 0, top: 0, width: 1280, height: 860, right: 1280, bottom: 860 };
  const wsFrame = makeEl("div");
  wsFrame.setAttribute("data-workspace-conversation-frame", "true");
  wsFrame._rect = { left: 80, top: 0, width: 1120, height: 860, right: 1200, bottom: 860 };
  const timeline = makeEl("div");
  timeline.setAttribute("data-v4-timeline-scroll", "true");
  timeline._rect = { left: 80, top: 0, width: 1120, height: 860, right: 1200, bottom: 860 };
  const dock = makeEl("div");
  dock.setAttribute("data-v4-composer-dock-content", "true");
  dock._rect = { left: 120, top: 640, width: 640, height: 110, right: 760, bottom: 750 };
  const composer = makeEl("div");
  composer.className = "chat-composer-input-surface";
  composer._rect = { left: 120, top: 640, width: 640, height: 110, right: 760, bottom: 750 };
  const textarea = makeEl("textarea");
  textarea.value = opts.initialText || "";
  textarea._rect = { left: 136, top: 656, width: 600, height: 64, right: 736, bottom: 720 };
  composer.appendChild(textarea);
  dock.appendChild(composer);
  timeline.appendChild(dock);
  wsFrame.appendChild(timeline);
  wsShell.appendChild(wsFrame);
  wsRoot.appendChild(wsShell);
  body.appendChild(wsRoot);

  const timers = new Map();
  let nextTimerId = 1;
  const rafs = new Map();
  let nextRafId = 1;
  let now = 10000;

  const doc = {
    documentElement: html,
    head,
    body,
    visibilityState: "visible",
    hidden: false,
    activeElement: body,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => html.querySelector("#" + id),
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
    addEventListener: (type, fn) => addEvt(doc, type, fn),
    removeEventListener: (type, fn) => removeEvt(doc, type, fn),
    dispatchEvent: (ev) => dispatchEvt(doc, ev.type, ev)
  };

  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 860,
    devicePixelRatio: 2,
    location: { href: "https://zcode.local/" },
    performance: { now: () => now },
    Date: { now: () => now },
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, { fn, ms: Number(ms) || 0 });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, { fn, ms: Number(ms) || 0, interval: true });
      return id;
    },
    clearInterval(id) { timers.delete(id); },
    requestAnimationFrame(fn) {
      const id = nextRafId++;
      rafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) { rafs.delete(id); },
    getComputedStyle(el) {
      if (el === html || el === body) {
        return {
          backgroundColor: "rgb(20, 24, 32)",
          color: "rgb(235, 240, 248)",
          display: "block",
          visibility: "visible",
          opacity: "1"
        };
      }
      return {
        display: "block",
        visibility: "visible",
        opacity: "1",
        borderTopLeftRadius: "18px",
        borderTopRightRadius: "18px",
        borderBottomRightRadius: "18px",
        borderBottomLeftRadius: "18px",
        backgroundColor: "rgba(255,255,255,0.9)"
      };
    },
    matchMedia(q) {
      const matches = q.includes("reduced-motion") ? Boolean(opts.reducedMotion) : q.includes("dark");
      return { matches, addEventListener() {}, removeEventListener() {} };
    },
    addEventListener: (type, fn) => addEvt(win, type, fn),
    removeEventListener: (type, fn) => removeEvt(win, type, fn),
    dispatchEvent: (ev) => dispatchEvt(win, ev.type, ev),
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    }
  };
  win.window = win;

  function stepRaf(dtMs) {
    now += dtMs || 16;
    const batch = Array.from(rafs.entries());
    rafs.clear();
    for (const [, fn] of batch) fn(now);
  }

  return { win, doc, dock, composer, textarea, stepRaf, advanceNow: (ms) => { now += ms; }, timers, rafs, listeners };
}

function assemblePackage(pkgId, version) {
  if (pkgId === "frostrink.schema") {
    const cfgPath = path.join(ROOT, "src/theme-pack/frostrink/01-config.js");
    const sb = {};
    vm.createContext(sb);
    vm.runInContext(fs.readFileSync(cfgPath, "utf8"), sb, { filename: cfgPath });
    const spec = vm.runInContext('typeof zuFrostRinkSettingsSpec==="function"?zuFrostRinkSettingsSpec():null', sb);
    const body = "__raxExports.schema = " + JSON.stringify(spec) + ";\n";
    return `/* raxbox-theme-pkg ${pkgId}@${version} */\n(function (__raxRequire, __raxExports) {\n"use strict";\n${body}})\n`;
  }
  const chunks = [fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-external.js"), "utf8")];
  const dir = path.join(ROOT, "src/theme-pack/frostrink");
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith(".js")).sort()) {
    chunks.push(fs.readFileSync(path.join(dir, name), "utf8"));
  }
  const body = chunks.join("\n").replace(/^var PKG_VERSION = "[^"]+";$/m, `var PKG_VERSION = "${version}";`);
  return `/* raxbox-theme-pkg ${pkgId}@${version} */\n(function (__raxRequire, __raxExports) {\n"use strict";\n${body}\n})\n`;
}

function loadFrostRinkInVm(dom) {
  const schemaVer = packLoad.packSchemaKeyOf("frostrink").split("@")[1];   /* 抬升后动态取：不再写死 schema 版本 */
  const schemaSrc = assemblePackage("frostrink.schema", schemaVer);
  const packSrc = assemblePackage("frostrink", PKG_VERSION);   /* 与 boot.version 同源（activate 校验 version===PKG_VERSION） */

  const schemaSb = {};
  vm.createContext(schemaSb);
  const schemaFactory = vm.runInNewContext(schemaSrc, schemaSb, { filename: "frostrink.schema@" + schemaVer + ".js" });
  assert.equal(typeof schemaFactory, "function");
  assert.deepEqual(Object.getOwnPropertyNames(schemaSb), [], "schema package must have zero global leaks");
  const schemaExports = {};
  schemaFactory(() => { throw new Error("unexpected require"); }, schemaExports);

  const packSb = Object.assign({
    window: dom.win,
    document: dom.doc,
    performance: dom.win.performance,
    setTimeout: dom.win.setTimeout.bind(dom.win),
    clearTimeout: dom.win.clearTimeout.bind(dom.win),
    setInterval: dom.win.setInterval.bind(dom.win),
    clearInterval: dom.win.clearInterval.bind(dom.win),
    requestAnimationFrame: dom.win.requestAnimationFrame.bind(dom.win),
    cancelAnimationFrame: dom.win.cancelAnimationFrame.bind(dom.win),
    getComputedStyle: dom.win.getComputedStyle.bind(dom.win),
    matchMedia: dom.win.matchMedia.bind(dom.win),
    MutationObserver: dom.win.MutationObserver,
    ResizeObserver: dom.win.ResizeObserver,
    Math, Date, Number, String, Boolean, Array, Object, Error, RegExp, JSON, parseInt, parseFloat, isFinite, isNaN
  });
  vm.createContext(packSb);
  const packFactory = vm.runInNewContext(packSrc, packSb, { filename: "frostrink@" + PKG_VERSION + ".js" });
  assert.equal(typeof packFactory, "function");
  const packExports = {};
  packFactory((dep) => {
    if (dep === "frostrink.schema@" + schemaVer) return schemaExports;
    throw new Error("unknown dependency: " + dep);
  }, packExports);

  return { schema: schemaExports.schema, pkg: packExports.pkg };
}

function makeBoot(posted, overrides) {
  return Object.assign({
    instance: INSTANCE_ID,
    nonce: NONCE_ID,
    themeId: "frostrink",
    version: PKG_VERSION,
    lang: "zh",
    lockDigest: LOCK_DIGEST,
    tokens: {
      scene: { z: 200 },
      color: { bg: "#141820", fg: "#ebf0f8", accent: "#38bdf8" }
    },
    post: (msg) => posted.push(msg)
  }, overrides || {});
}

function msg(type, extra) {
  return Object.assign({ __raxTheme: NONCE_ID, dir: "host", instance: INSTANCE_ID, type }, extra || {});
}

/* 触发真实闲置链：scheduleIdleCheck 挂的是 idleSeconds*1000 的 setTimeout（包内唯一秒级定时器），
 * 先把 fake now 推过闲置阈值（syncScene 按 lastActivityAt 判 elapsed），再从 fake DOM 的 timers
 * 表手动到点——不经任何测试后门，走的是「到点 → syncScene → 判闲置 → 冻结」的真实路径。 */
function fireIdleTimers(dom, idleSeconds) {
  dom.advanceNow((Number(idleSeconds) || 10) * 1000 + 100);
  let fired = 0;
  for (const [id, t] of [...dom.timers]) {
    if (!t.interval && t.ms >= 1000) { dom.timers.delete(id); t.fn(); fired++; }
  }
  return fired;
}

/* 触发 1Hz pollTimer（interval 项），验证 startObservers 的真实轮询路径。 */
function firePollTick(dom) {
  let fired = 0;
  for (const [id, t] of [...dom.timers]) {
    if (t.interval) { t.fn(); fired++; }
  }
  return fired;
}

test("frostrink.schema passes theme-contract validateSchemaAsset", () => {
  const dom = makeFakeDom();
  const { schema } = loadFrostRinkInVm(dom);
  const plain = JSON.parse(JSON.stringify(schema));
  assert.equal(CONTRACT.validateSchemaAsset(plain), true, "schema must pass host validateSchemaAsset");
  assert.equal(plain.key, "frostrink");
  assert.equal(plain.schema, 1);
  assert.deepEqual(plain.stats.metrics, ["freezeCount", "goalsScored", "thawCount"]);
  assert.equal(plain.fields.scene.type, "enum");
  assert.deepEqual(plain.fields.scene.values, ["hockey", "fishing", "kite", "skating", "curling", "penguins", "random"]);
  assert.equal(plain.fields.onlyWhenEmpty.type, "boolean");
});

test("frostrink activate rejects mismatched themeId/version; instance surface is exactly handle/dispose", () => {
  const dom = makeFakeDom();
  const { pkg } = loadFrostRinkInVm(dom);
  assert.equal(pkg.hostApi, 1);
  assert.equal(pkg.id, "frostrink");
  assert.throws(() => pkg.activate(makeBoot([], { themeId: "snowtale" })), /unknown theme/);
  assert.throws(() => pkg.activate(makeBoot([], { version: "9.9.9" })), /unknown theme/);
  const layerEl = dom.doc.createElement("div");
  layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
  dom.doc.body.appendChild(layerEl);
  const inst = pkg.activate(makeBoot([]));
  assert.deepEqual(Object.keys(inst).sort(), ["dispose", "handle"], "导出面恰为 handle/dispose 两键（spec §3.3，无测试后门）");
  inst.dispose();
});

test("frostrink bridge negative paths: envelope checks drop silently, bad mount faults, suspend/resume gate, 1Hz poll keeps idle scan", () => {
  const dom = makeFakeDom();
  const layerEl = dom.doc.createElement("div");
  layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
  dom.doc.body.appendChild(layerEl);
  const { pkg } = loadFrostRinkInVm(dom);
  const posted = [];
  const inst = pkg.activate(makeBoot(posted));
  assert.equal(inst.handle(msg("hello", { hostApi: 1 })), true);

  // 信封校验：nonce/dir/instance 任一不符、非纯对象、未知类型——一律静默丢弃并计数
  const drops = [
    { __raxTheme: "9".repeat(32), dir: "host", instance: INSTANCE_ID, type: "hello" },
    { __raxTheme: NONCE_ID, dir: "pkg", instance: INSTANCE_ID, type: "hello" },
    { __raxTheme: NONCE_ID, dir: "host", instance: "9".repeat(32), type: "hello" },
    [1, 2, 3], "hello", null,
    { __raxTheme: NONCE_ID, dir: "host", instance: INSTANCE_ID, type: "bogus" }
  ];
  for (const bad of drops) assert.equal(inst.handle(bad), false, "坏信封必须返回 false");
  assert.equal(dom.win.__raxThemeDiag().dropped, 1, "只有未知类型计 dropped（与 snowtale 同口径）");

  // 坏 mount 载荷：未知模式 fault(init_failed)（发在未挂载实例上，重复 mount 会被原地吸收）
  assert.equal(inst.handle(msg("mount", { layer: INSTANCE_ID, mode: "blast", generation: 2, runtime: { quality: "balanced" },
    settings: packLoad.frostRinkDefaults({ scene: "hockey", idleSeconds: 10, frostOpacity: 0.8, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true, playlistMode: "legacy" }) })), true);
  assert.ok(posted.some((m) => m.type === "fault" && m.code === "init_failed"), "坏模式走 init_failed fault");

  // 正确 mount 后继续
  assert.equal(inst.handle(msg("mount", {
    layer: INSTANCE_ID, mode: "live", generation: 1, runtime: { quality: "balanced" },
    settings: packLoad.frostRinkDefaults({ scene: "hockey", idleSeconds: 10, frostOpacity: 0.8, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true, playlistMode: "legacy" }),
    env: { busy: false, mobile: false, panelOpen: false }
  })), true);

  // suspend / resume：挂起时 idle 定时器被清账（不推进 fake now，resume 靠 syncScene 重新挂账）
  assert.equal(inst.handle(msg("suspend")), true);
  assert.equal([...dom.timers.values()].some((x) => !x.interval && x.ms >= 1000), false, "挂起时 idle 定时器不挂账");
  assert.equal(inst.handle(msg("resume")), true);
  assert.ok(fireIdleTimers(dom, 10) >= 1, "恢复后 idle 定时器重新在场");
  assert.equal(dom.win.__raxThemeDiag().frozen, true, "恢复后到点照常结霜");

  // 1Hz pollTimer：interval 在场，手动到点不抛错、实例保持在场
  assert.ok(firePollTick(dom) >= 1, "pollTimer interval 在场");
  assert.equal(dom.win.__raxThemeDiag().instances, 1, "poll 到点后实例正常存活");
  inst.dispose();
  const after = dom.win.__raxThemeDiag();
  assert.equal(after.tickers + after.listeners + after.canvases, 0, "负向用例 dispose 同样归零");
});

test("frostrink lifecycle: #30 firstFrame, idle freeze, hockey/kite render, instant thaw, #33 & zero-leak dispose", () => {
  const dom = makeFakeDom();
  const layerEl = dom.doc.createElement("div");
  layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
  dom.doc.body.appendChild(layerEl);

  const { pkg } = loadFrostRinkInVm(dom);
  const posted = [];
  const inst = pkg.activate(makeBoot(posted));

  // hello -> ready
  assert.equal(inst.handle(msg("hello", { hostApi: 1 })), true);
  assert.ok(posted.some((m) => m.type === "ready" && m.version === PKG_VERSION));

  // mount in trial mode with panelOpen=true (#30: must still emit firstFrame!)
  assert.equal(inst.handle(msg("mount", {
    layer: INSTANCE_ID,
    mode: "trial",
    generation: 1,
    runtime: { quality: "balanced" },
    settings: packLoad.frostRinkDefaults({ scene: "hockey", idleSeconds: 10, frostOpacity: 0.76, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true, playlistMode: "legacy" }),
    env: { busy: false, mobile: false, panelOpen: true }
  })), true);
  dom.stepRaf(16);
  assert.ok(posted.some((m) => m.type === "firstFrame"), "#30: trial firstFrame must fire even when panelOpen is true");

  // promote out of trial
  assert.equal(inst.handle(msg("promote", { generation: 1 })), true);

  // close panel and force idle -> should freeze and render hockey scene
  assert.equal(inst.handle(msg("env", { busy: false, mobile: false, panelOpen: false })), true);
  assert.ok(fireIdleTimers(dom, 10) >= 1, "idle timer 在场（真实闲置链）");
  dom.stepRaf(32);
  let diag = dom.win.__raxThemeDiag();
  assert.equal(diag.frozen, true, "idle composer should freeze");
  assert.equal(diag.scene, "hockey");
  assert.ok(posted.some((m) => m.type === "stats" && m.delta && m.delta.freezeCount === 1));

  // switch scene to kite while frozen
  assert.equal(inst.handle(msg("settings", {
    settings: packLoad.frostRinkDefaults({ scene: "kite", idleSeconds: 10, frostOpacity: 0.76, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true, playlistMode: "legacy" }),
    runtime: { quality: "balanced" }
  })), true);
  dom.stepRaf(32);
  diag = dom.win.__raxThemeDiag();
  assert.equal(diag.scene, "kite");
  assert.equal(diag.frozen, true);

  // hover (pointerenter) on composer shell gently dims frost & hides actors without thawing; pointerleave restores
  const frostBox = layerEl.querySelector('[data-zu-frostrink-box="1"]');
  const canvases = frostBox ? frostBox.querySelectorAll("canvas") : [];
  assert.equal(canvases.length, 2, "must render dual frost + scene canvases");
  dom.composer.dispatchEvent({ type: "pointerenter", target: dom.composer });
  assert.equal(dom.win.__raxThemeDiag().frozen, true, "hover dim must keep frozen state");
  assert.equal(canvases[0].style.opacity, "0.22", "hover dim must fade frost canvas to 0.22");
  assert.equal(canvases[1].style.opacity, "0", "hover dim must fade actor canvas to 0");
  dom.composer.dispatchEvent({ type: "pointerleave", target: dom.composer });
  assert.equal(canvases[0].style.opacity, "1", "pointerleave must restore frost canvas opacity");
  assert.equal(canvases[1].style.opacity, "1", "pointerleave must restore actor canvas opacity");

  // env.busy (AI thinking/streaming) must NOT block freezing or thaw frozen ice (matches AI Studio)
  assert.equal(inst.handle(msg("env", { busy: true, mobile: false, panelOpen: false })), true);
  assert.equal(dom.win.__raxThemeDiag().frozen, true, "busy=true must keep frozen ice");

  // clicking outside composer shell (on outer dock) must NOT thaw
  dom.dock.dispatchEvent({ type: "pointerdown", target: dom.dock, clientX: 20, clientY: 20 });
  assert.equal(dom.win.__raxThemeDiag().frozen, true, "pointerdown outside composer must NOT thaw");

  // switching to background (hidden) pauses rAF AND clears the 5s poll + idle/wake timers; foreground resumes both
  const tickersBeforeHidden = dom.win.__raxThemeDiag().tickers;
  assert.equal(tickersBeforeHidden, 2, "前台冻结稳态＝rAF ticker + 5s 自愈轮询两支");
  dom.doc.visibilityState = "hidden";
  dom.doc.dispatchEvent({ type: "visibilitychange" });
  assert.equal(dom.win.__raxThemeDiag().frozen, true, "background hidden must NOT thaw");
  assert.equal(dom.win.__raxThemeDiag().tickers, 0, "hidden 撤循环且撤 5s 轮询（前台/隐藏分开记账）");
  assert.equal([...dom.timers.values()].filter((x) => x.interval).length, 0, "hidden 清 pollTimer");
  const framesAtHide = dom.win.__raxThemeDiag().frames;
  let hiddenMs = 0;
  for (const step of [4999, 1, 1, 4998, 1, 1]) {  /* 5s/10s 边界逐点核查 */
    dom.advanceNow(step);
    hiddenMs += step;
    assert.equal(dom.win.__raxThemeDiag().frames, framesAtHide, "hidden " + hiddenMs + "ms 处零出帧");
    assert.equal(dom.rafs.size, 0, "hidden " + hiddenMs + "ms 处无挂账 rAF");
    assert.equal(dom.timers.size, 0, "hidden " + hiddenMs + "ms 处无挂账定时器");
  }
  dom.doc.visibilityState = "visible";
  dom.doc.dispatchEvent({ type: "visibilitychange" });
  assert.equal(dom.win.__raxThemeDiag().frozen, true, "returning to foreground must keep frozen ice");
  assert.equal(dom.win.__raxThemeDiag().tickers, tickersBeforeHidden, "returning to foreground should resume rAF and poll");

  // window blur -> refocus restoring focusin on the already-focused composer must NOT thaw
  dom.doc.activeElement = dom.textarea;
  dom.win.dispatchEvent({ type: "blur" });
  dom.composer.dispatchEvent({ type: "focusin", target: dom.textarea, relatedTarget: null });
  assert.equal(dom.win.__raxThemeDiag().frozen, true, "window focus restoration focusin must NOT thaw");

  // keydown inside composer thaws immediately
  dom.composer.dispatchEvent({ type: "keydown", target: dom.textarea });
  diag = dom.win.__raxThemeDiag();
  assert.equal(diag.frozen, false, "keydown must immediately thaw");
  assert.ok(posted.some((m) => m.type === "stats" && m.delta && m.delta.thawCount === 1));

  // onlyWhenEmpty guard: non-empty textarea blocks freezing
  dom.textarea.value = "hello world";
  assert.ok(fireIdleTimers(dom, 10) >= 1, "idle timer 在场（真实闲置链）");
  assert.equal(dom.win.__raxThemeDiag().frozen, false, "onlyWhenEmpty=true must not freeze non-empty composer");

  // turning onlyWhenEmpty=false allows freezing even with text
  assert.equal(inst.handle(msg("settings", {
    settings: packLoad.frostRinkDefaults({ scene: "random", idleSeconds: 10, frostOpacity: 0.76, blurPx: 4, onlyWhenEmpty: false, pixelScale: 2, frostCracks: true, playlistMode: "legacy" }),
    runtime: { quality: "balanced" }
  })), true);
  assert.ok(fireIdleTimers(dom, 10) >= 1, "idle timer 在场（真实闲置链）");
  assert.equal(dom.win.__raxThemeDiag().frozen, true, "onlyWhenEmpty=false should allow freezing");

  // settings UI mount + close
  const slotId = "d".repeat(32);
  const host = dom.doc.createElement("div");
  host.setAttribute("data-zu-theme-slot", slotId);
  dom.doc.body.appendChild(host);
  assert.equal(inst.handle(msg("ui", {
    open: true,
    slot: slotId,
    settings: packLoad.frostRinkDefaults({ scene: "hockey", idleSeconds: 10, frostOpacity: 0.76, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true, playlistMode: "legacy" }),
    runtime: { quality: "balanced" },
    stats: { today: { freezeCount: 1, goalsScored: 1, thawCount: 0 }, total: { freezeCount: 5, goalsScored: 2, thawCount: 4 } }
  })), true);
  assert.ok(String(host.innerHTML || "").includes("zu-theme-form"), "settings UI should render form HTML into host");
  /* 载荷形状与 Core 实发一致（{today,total}）。renderStats 的文本层断言（「今日：…」vs「统计不可用」）
   * 在本 fake DOM 不可达：innerHTML 赋值不建子树，slot.querySelector("[data-theme-stats]") 为 null、
   * renderStats 直接 return——两个分支都到不了 textContent，文本层由真浏览器夹具承担。 */
  assert.ok(String(host.innerHTML || "").includes("data-theme-stats"), "统计区块随表单渲染（载荷形状已对齐 Core 实发）");
  assert.equal(inst.handle(msg("ui", { open: false })), true);
  assert.equal(host.innerHTML, "", "closing settings UI should clear host");

  // dispose -> zero-leak check
  inst.dispose();
  const after = dom.win.__raxThemeDiag();
  assert.equal(after.instances, 0);
  assert.equal(after.tickers, 0);
  assert.equal(after.listeners, 0);
  assert.equal(after.canvases, 0);
  assert.equal(after.frozen, false);
});

test("frostrink respects #33 data-zu-theme-released guard", () => {
  const dom = makeFakeDom();
  const layerEl = dom.doc.createElement("div");
  layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
  layerEl.setAttribute("data-zu-theme-released", "1");
  dom.doc.body.appendChild(layerEl);
  const { pkg } = loadFrostRinkInVm(dom);
  const posted = [];
  const inst = pkg.activate(makeBoot(posted));
  inst.handle(msg("hello", { hostApi: 1 }));
  inst.handle(msg("mount", {
    layer: INSTANCE_ID,
    mode: "live",
    generation: 1,
    runtime: { quality: "balanced" },
    settings: packLoad.frostRinkDefaults({ scene: "hockey", idleSeconds: 10, frostOpacity: 0.76, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true, playlistMode: "legacy" }),
    env: { busy: false, mobile: false, panelOpen: false }
  }));
  assert.equal(fireIdleTimers(dom, 10), 0, "#33: released 层不挂 idle 定时器（机制级守卫）");
  assert.equal(dom.win.__raxThemeDiag().frozen, false, "#33: released layer must never freeze");
  inst.dispose();
});

test("frostrink review regressions: fishing/skating scenes, freeze/thaw phases, mid-thaw bg resume, and settings preserve freezeProgress", () => {
  const dom = makeFakeDom();
  const layerEl = dom.doc.createElement("div");
  layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
  dom.doc.body.appendChild(layerEl);
  const { pkg } = loadFrostRinkInVm(dom);
  const posted = [];
  const inst = pkg.activate(makeBoot(posted));
  inst.handle(msg("hello", { hostApi: 1 }));
  inst.handle(msg("mount", {
    layer: INSTANCE_ID,
    mode: "live",
    generation: 1,
    runtime: { quality: "adaptive" },
    settings: packLoad.frostRinkDefaults({ scene: "fishing", idleSeconds: 10, frostOpacity: 0.8, blurPx: 5, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true, playlistMode: "legacy" }),
    env: { busy: false, mobile: false, panelOpen: false }
  }));

  // fishing idle freeze -> freezing -> frozen
  assert.ok(fireIdleTimers(dom, 10) >= 1);
  assert.equal(dom.win.__raxThemeDiag().scene, "fishing");
  assert.equal(dom.win.__raxThemeDiag().animPhase, "freezing");
  for (let i = 0; i < 145; i++) dom.stepRaf(40);
  assert.equal(dom.win.__raxThemeDiag().animPhase, "frozen");

  // skating scene switch while frozen
  assert.equal(inst.handle(msg("settings", {
    settings: packLoad.frostRinkDefaults({ scene: "skating", idleSeconds: 10, frostOpacity: 0.8, blurPx: 5, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true, playlistMode: "legacy" }),
    runtime: { quality: "adaptive" }
  })), true);
  dom.stepRaf(32);
  assert.equal(dom.win.__raxThemeDiag().scene, "skating");
  assert.equal(dom.win.__raxThemeDiag().animPhase, "frozen");

  // start thaw -> hide to background -> return to foreground must resume rAF (never stuck half-melted)
  dom.composer.dispatchEvent({ type: "keydown", target: dom.textarea });
  assert.equal(dom.win.__raxThemeDiag().animPhase, "thawing");
  const tickersDuringThaw = dom.win.__raxThemeDiag().tickers;
  assert.equal(tickersDuringThaw, 2, "前台融冰＝rAF ticker + 5s 自愈轮询两支");
  dom.doc.visibilityState = "hidden";
  dom.doc.dispatchEvent({ type: "visibilitychange" });
  assert.equal(dom.win.__raxThemeDiag().tickers, 0, "hidden pauses thawing rAF and clears poll");
  const thawFramesAtHide = dom.win.__raxThemeDiag().frames;
  dom.advanceNow(9999);
  dom.advanceNow(1);
  dom.advanceNow(1);
  assert.equal(dom.win.__raxThemeDiag().frames, thawFramesAtHide, "融冰隐藏 10s 窗口（9999/10000/10001 边界）零出帧");
  assert.equal(dom.rafs.size, 0, "融冰隐藏 10s 窗口无挂账 rAF");
  assert.equal(dom.timers.size, 0, "融冰隐藏 10s 窗口无挂账定时器");
  dom.doc.visibilityState = "visible";
  dom.doc.dispatchEvent({ type: "visibilitychange" });
  assert.equal(dom.win.__raxThemeDiag().animPhase, "thawing", "foreground keeps thawing phase");
  assert.equal(dom.win.__raxThemeDiag().tickers, tickersDuringThaw, "foreground MUST resume thawing rAF even while elapsed < idleMs");
  for (let i = 0; i < 25; i++) dom.stepRaf(40);
  assert.equal(dom.win.__raxThemeDiag().animPhase, "waiting", "thaw completes to waiting");

  // changing settings mid-freeze must NOT jump straight to frozen
  /* 隐藏往返后的闲置链：elapsed 已跨阈值，包挂 50ms 精确补拍定时器（非秒级）——推进时间轴
   * 并按「到点→syncScene→判闲置」的真实路径触发（fireIdleTimers 只认 ≥1s 挂账）。 */
  dom.advanceNow(60);
  let firedIdleAfterHidden = 0;
  for (const [id, t] of [...dom.timers]) {
    if (!t.interval) { dom.timers.delete(id); t.fn(); firedIdleAfterHidden++; }
  }
  assert.ok(firedIdleAfterHidden >= 1, "隐藏往返后的闲置补拍定时器在场");
  assert.equal(dom.win.__raxThemeDiag().animPhase, "freezing");
  assert.equal(inst.handle(msg("settings", {
    settings: packLoad.frostRinkDefaults({ scene: "skating", idleSeconds: 10, frostOpacity: 0.7, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true, playlistMode: "legacy" }),
    runtime: { quality: "adaptive" }
  })), true);
  assert.equal(dom.win.__raxThemeDiag().animPhase, "freezing", "settings update mid-freeze must preserve freezeProgress");

  // huge single-frame rAF stall (2000ms) must be clamped to 100ms so freeze doesn't teleport
  dom.stepRaf(2000);
  assert.equal(dom.win.__raxThemeDiag().animPhase, "freezing", "clamped animMs must prevent 1-frame teleport");

  // finish freeze cleanly, start thaw. 全局规则（站长 2026-12-18 裁定）：动画忽略系统「减少动态效果」——系统报 reduce 时融冰照常走完
  // （此前这里断言「中途开启 reduceMotion 立刻清掉 thawing」，该降级已随裁定删除）。
  for (let i = 0; i < 145; i++) dom.stepRaf(40);
  assert.equal(dom.win.__raxThemeDiag().animPhase, "frozen");
  dom.composer.dispatchEvent({ type: "keydown", target: dom.textarea });
  assert.equal(dom.win.__raxThemeDiag().animPhase, "thawing");
  const origMatchMedia = dom.win.matchMedia;
  dom.win.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  assert.equal(inst.handle(msg("invalidate")), true);
  assert.equal(dom.win.__raxThemeDiag().animPhase, "thawing", "system reduce-motion is ignored: thaw keeps animating");
  dom.win.matchMedia = origMatchMedia;

  inst.dispose();
  const after = dom.win.__raxThemeDiag();
  assert.equal(after.tickers + after.listeners + after.canvases, 0);
});

test("frostrink voxel & layer helpers: ground layer sort, hockey no-arg/resize safety, 0px radius, and settings reset", () => {
  const ops = [];
  const makeCtx = () => ({
    save() {}, restore() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {},
    arcTo() {}, arc() {}, ellipse() {}, rect() {}, fill() { ops.push({ op: "fill", fill: this.fillStyle }); }, stroke() {}, clip() {},
    fillRect(x, y, w, h) { ops.push({ op: "fillRect", fill: this.fillStyle, x, y, w, h }); },
    clearRect() {}, strokeRect() {}, drawImage() { ops.push({ op: "drawImage", fill: this.fillStyle }); },
    transform() {}, translate() {}, scale() {}, rotate() {}, setTransform() {}, setLineDash() {},
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; },
    createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
    putImageData() {},
    globalAlpha: 1, globalCompositeOperation: "source-over", fillStyle: "#000", strokeStyle: "#000", lineWidth: 1, imageSmoothingEnabled: false
  });
  const makeCanvas = () => ({
    width: 0, height: 0,
    style: { cssText: "", setProperty() {}, removeProperty() {} },
    setAttribute() {}, getAttribute() { return null; }, remove() {},
    getContext() { return makeCtx(); }
  });
  const win = { devicePixelRatio: 1 };
  const doc = {
    createElement(tag) {
      if (tag === "canvas") return makeCanvas();
      return { style: { cssText: "", setProperty() {}, removeProperty() {} }, appendChild() {}, removeChild() {}, setAttribute() {}, querySelector() { return null; }, parentNode: null };
    }
  };
  const sb = {
    console, Math, Date, Array, Object, Number, String, Boolean, Float32Array, Uint8ClampedArray, Map, Set, JSON, RegExp, isNaN, isFinite, parseInt, parseFloat,
    document: doc, window: win, __raxRequire() { return {}; }, __raxExports: {}
  };
  vm.createContext(sb);
  const dir = path.join(ROOT, "src/theme-pack/frostrink");
  for (const f of ["01-config.js", "08-voxel-engine.js", "10-frost-layer.js", "11-scene-hockey.js", "17-scene-registry.js", "20-scene-host.js", "21-settings-ui.js"]) {  /* W4：设置页依赖 17 注册表与 20 宿主同作用域声明 */
    vm.runInNewContext(fs.readFileSync(path.join(dir, f), "utf8"), sb, { filename: f });
  }

  // cornerExp checks
  assert.equal(sb.zuFrVoxel.cornerExp("squircle"), 4);
  assert.equal(sb.zuFrVoxel.cornerExp("superellipse(2)"), 4);
  assert.equal(sb.zuFrVoxel.cornerExp("round"), 2);

  // hockey no-arg safety + setup resize preserves active state
  const hk = sb.zuFrostRinkCreateHockeyScene();
  hk.setup(640, 100);
  for (let i = 0; i < 10; i++) hk.step(0.05);
  assert.equal(hk.actorCount(), 7);
  hk.setup(660, 102); // minor resize must NOT throw or drop actors
  assert.equal(hk.actorCount(), 7);

  // 0px square radius must NOT fall back to 24px; DPR change updates geomSig cleanly
  const layerEl = doc.createElement("div");
  const layer = sb.zuFrostRinkCreateLayer({ document: doc, window: win, layer: layerEl, res: { add() {} } });
  const g0 = layer.update({ x: 0, y: 0, width: 500, height: 96 }, { tl: 0, tr: 0, br: 0, bl: 0, cornerShape: "square" }, { frostOpacity: 0.8, blurPx: 4, frostCracks: true }, "dark", false);
  assert.equal(g0.borderRadius, 0, "explicit 0px borderRadius must stay 0");
  assert.equal(g0.cornerExp, 256);
  win.devicePixelRatio = 2;
  const g1 = layer.update({ x: 0, y: 0, width: 500, height: 96 }, { tl: 0, tr: 0, br: 0, bl: 0, cornerShape: "square" }, { frostOpacity: 0.8, blurPx: 4, frostCracks: true }, "dark", false);
  assert.equal(g1.width, 500);
  sb.zuFrVoxel.clearScratch();

  // ground (0) vs actor (1) sorting: ground line must flush BEFORE actor line even with higher gB
  ops.length = 0;
  const c = makeCanvas(); c.width = 400; c.height = 156;
  sb.zuFrVoxel.drawFrame(c.getContext("2d"), {
    lines: [
      { from: { x: 20, y: 80, z: 0 }, to: { x: 40, y: 80, z: 0 }, color: "#ff0000", layer: "ground", gB: 99 },
      { from: { x: 20, y: 20, z: 0 }, to: { x: 40, y: 20, z: 0 }, color: "#00ff00", layer: "actor", gB: 1 }
    ]
  }, 400, 100, true, 1, { hH: 56 });
  const drawColors = ops.filter((o) => o.op === "fill").map((o) => o.fill);
  const redIdx = drawColors.indexOf("rgb(255,0,0)");
  const greenIdx = drawColors.indexOf("rgb(0,255,0)");
  assert.ok(redIdx >= 0 && greenIdx >= 0 && redIdx < greenIdx, "ground layer (0) must draw before actor layer (1)");

  // blur-only update must NOT rebuild static layers (createImageData count stays unchanged)
  const imgDataCountBefore = (() => {
    let n = 0;
    const origCreate = doc.createElement;
    doc.createElement = (tag) => { const el = origCreate(tag); if (tag === "canvas") n++; return el; };
    layer.update({ x: 0, y: 0, width: 500, height: 96 }, { tl: 0, tr: 0, br: 0, bl: 0, cornerShape: "square" }, { frostOpacity: 0.8, blurPx: 8, frostCracks: true }, "dark", false);
    doc.createElement = origCreate;
    return n;
  })();
  assert.equal(imgDataCountBefore, 0, "blur-only update must not rebuild static offscreen canvases");

  // settings UI reset hides stats-confirm, open/refresh resets pendingConfirm, and keeps pixelScale: 2
  const confirmBtn = { hidden: true, disabled: false, getAttribute: () => "stats-confirm" };
  const clearBtn = { hidden: false, disabled: false, getAttribute: () => "stats-clear", closest: () => clearBtn };
  const resetBtn = { hidden: false, disabled: false, getAttribute: () => "reset", closest: () => resetBtn };
  const listeners = new Map();
  const fakeSlot = {
    innerHTML: "",
    addEventListener(t, fn) { listeners.set(t, fn); },
    removeEventListener(t) { listeners.delete(t); },
    contains() { return true; },
    querySelector(sel) { return sel === '[data-theme-action="stats-confirm"]' ? confirmBtn : null; },
    querySelectorAll() { return []; }
  };
  const edits = [];
  const ui = sb.zuFrostRinkCreateSettingsUi({
    slot: fakeSlot, contract: sb.zuFrostRinkSettingsContract(),
    post(type, payload) { if (type === "edit") edits.push(payload); }
  });
  ui.open({ settings: sb.zuFrostRinkSettingsContract().defaults(), runtime: { quality: "adaptive" }, stats: null });
  listeners.get("click")({ target: clearBtn });
  assert.equal(confirmBtn.hidden, false, "first clear click opens confirm");
  // refresh() re-renders hidden confirm button; pendingConfirm must reset so next click opens immediately
  confirmBtn.hidden = true;
  ui.refresh({ settings: sb.zuFrostRinkSettingsContract().defaults(), runtime: { quality: "adaptive" }, stats: null });
  listeners.get("click")({ target: clearBtn });
  assert.equal(confirmBtn.hidden, false, "after refresh(), single clear click must open confirm again");
  listeners.get("click")({ target: resetBtn });
  assert.equal(confirmBtn.hidden, true, "reset must hide pending stats-confirm button");
  assert.equal(edits.length, 1);
  assert.equal(edits[0].settings.pixelScale, 2, "reset edit must keep pixelScale aligned to schema default 2");
  ui.close();
});

test("frostrink 1.1.2：首帧只认真正画出来的一帧——拿不到 2d 上下文时不发 firstFrame；上下文恢复、宿主重读后才发", () => {
  const dom = makeFakeDom();
  const layerEl = dom.doc.createElement("div");
  layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
  dom.doc.body.appendChild(layerEl);
  const { pkg } = loadFrostRinkInVm(dom);
  const posted = [];
  const inst = pkg.activate(makeBoot(posted));
  assert.equal(inst.handle(msg("hello", { hostApi: 1 })), true);
  /* 画布拿不到 2d 上下文（GPU 不可用／画布被外部重置等）：此时不能报首帧 */
  const realCreate = dom.doc.createElement;
  let deny = true;
  const denied = [];
  dom.doc.createElement = function (tag) { const el = realCreate(tag); if (deny && String(tag).toLowerCase() === "canvas") { el._ctx = null; denied.push(el); } return el; };
  assert.equal(inst.handle(msg("mount", {
    layer: INSTANCE_ID, mode: "trial", generation: 1, runtime: { quality: "balanced" },
    settings: packLoad.frostRinkDefaults({ scene: "hockey", idleSeconds: 10, frostOpacity: 0.76, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true, playlistMode: "legacy" }),
    env: { busy: false, mobile: false, panelOpen: true }
  })), true);
  assert.ok(denied.length >= 1, "夹具确实造了拿不到上下文的画布");
  for (let i = 0; i < 6; i++) dom.stepRaf(16);
  assert.ok(!posted.some((m) => m.type === "firstFrame"), "没画出来就不报首帧");
  deny = false;
  for (const el of denied) el._ctx = makeCanvasCtx();
  /* 上下文恢复后不会自己重试（避免空转）：宿主几何变化／轮询到点时重读，才画下一帧 */
  assert.equal(inst.handle(msg("invalidate")), true);
  for (let i = 0; i < 6 && !posted.some((m) => m.type === "firstFrame"); i++) { firePollTick(dom); dom.stepRaf(16); }
  assert.ok(posted.some((m) => m.type === "firstFrame"), "画得出来后才报首帧");
  assert.equal(posted.filter((m) => m.type === "firstFrame").length, 1, "只报一次");
  inst.dispose();
});

test("frostrink 3.0 状态迁移（U04）：非场景设置变化原位生效、场景引擎不重建（帧计数与演员连续）；换场景才重建", () => {
  const dom = makeFakeDom();
  const layerEl = dom.doc.createElement("div");
  layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
  dom.doc.body.appendChild(layerEl);
  const { pkg } = loadFrostRinkInVm(dom);
  const posted = [];
  const inst = pkg.activate(makeBoot(posted));
  const settings = (extra) => packLoad.frostRinkDefaults(Object.assign({ scene: "hockey", playlistMode: "legacy", idleSeconds: 10, frostOpacity: 0.76, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true }, extra || {}));
  assert.equal(inst.handle(msg("hello", { hostApi: 1 })), true);
  assert.equal(inst.handle(msg("mount", { layer: INSTANCE_ID, mode: "live", generation: 1, runtime: { quality: "balanced" }, settings: settings(), env: { busy: false, mobile: false, panelOpen: false } })), true);
  for (let i = 0; i < 4; i++) dom.stepRaf(32);
  assert.ok(fireIdleTimers(dom, 10) >= 1, "闲置链在场");
  for (let i = 0; i < 12; i++) dom.stepRaf(32);   // 闲置冻结后冰球场景出帧
  const before = dom.win.__raxThemeDiag();
  assert.equal(before.scene, "hockey");
  assert.equal(before.frozen, true);
  assert.equal(before.sceneBuilds, 1, "场景引擎只建过一次");
  assert.equal(typeof before.sceneElapsed, "number", "诊断里有场景进度");
  /* 只改显示类设置（磨砂不透明度、闲置秒数、画质）：同一实例原位生效，场景引擎不重建 */
  assert.equal(inst.handle(msg("settings", { settings: settings({ frostOpacity: 0.5, idleSeconds: 30 }), runtime: { quality: "eco" } })), true);
  for (let i = 0; i < 6; i++) dom.stepRaf(32);
  const after = dom.win.__raxThemeDiag();
  assert.equal(after.scene, "hockey", "场景没换");
  assert.equal(after.sceneBuilds, before.sceneBuilds, "场景引擎没有重建");
  assert.equal(after.sceneElapsed, before.sceneElapsed, "场景进度没有被重置");
  assert.equal(after.instances, 1, "只有一个实例");
  assert.equal(after.generation, before.generation, "没有换代重挂");
  assert.equal(after.frozen, true, "冻结状态（场景进度）跨设置变化保留");
  assert.equal(posted.filter((m) => m.type === "firstFrame").length, 1, "首帧只报一次：设置变化不重走首帧");
  assert.equal(after.canvases, before.canvases, "画布数量不变");
  /* 换场景：引擎重建是预期行为（冰球 → 风筝） */
  assert.equal(inst.handle(msg("settings", { settings: settings({ scene: "kite" }) })), true);
  dom.stepRaf(64);
  const switched = dom.win.__raxThemeDiag();
  assert.equal(switched.scene, "kite");
  assert.equal(switched.sceneBuilds, before.sceneBuilds + 1, "换场景：引擎重建一次");
  assert.equal(switched.instances, 1);
  inst.dispose();
  assert.equal(dom.win.__raxThemeDiag().instances, 0, "释放后零实例");
});
/* ---------- 2026-12-24 真机（在 SnowTale 上定位；FrostRink 同逻辑、未单独真机验证）：锚定弹层豁免 ----------
 * 宿主「选择模型」＝Radix Popover modal:true：内容默认 role=dialog 会命中 covers 清单（covered→挂起藏画布）；
 * 打开期间 aria-hidden 包的 hideOthers 给弹层以外的节点挂 aria-hidden="true" 并加自己的标记 data-aria-hidden="true"。
 * 豁免判据与 SnowTale 的网关／reader 是同一条（改一处必改全部，tests/overlay-theme-gate.test.cjs 静态看守）：
 * 只豁免「带标记的 aria-hidden 祖先＋弹层壳在文档里」；不带标记的 aria-hidden 与 inert 照旧。
 * 本包有两层要走这条判据：网关 zuThemeReadWorkspaceGate，以及输入壳读取 zuFrostRinkFindComposer——
 * 后者漏了的话，20-scene-host 拿不到 comp 会 thaw("gate") 瞬时解冻，或把霜层贴到整个 dock 上。 */
function frostNode(tag, attrs, rect, parent) {
  const self = {
    tagName: tag, attrs: Object.assign({}, attrs || {}), children: [], className: "", isConnected: true,
    rect: Object.assign({ left: 0, top: 0, width: 400, height: 80 }, rect || {}),
  };
  self.parentElement = parent || null;
  if (parent) parent.children.push(self);
  self.checkVisibility = () => true;
  self.getBoundingClientRect = () => ({ left: self.rect.left, top: self.rect.top, width: self.rect.width, height: self.rect.height,
    right: self.rect.left + self.rect.width, bottom: self.rect.top + self.rect.height });
  self.getAttribute = (k) => (Object.hasOwn(self.attrs, k) ? self.attrs[k] : null);
  self.hasAttribute = (k) => Object.hasOwn(self.attrs, k);
  self.classList = { contains: (name) => self.className.split(/\s+/).includes(name) };
  const matchesOne = (part) => {
    if (part.startsWith(".")) return self.classList.contains(part.slice(1));
    const m = /^([a-zA-Z]*)((?:\[[^\]]+\])*)$/.exec(part);
    if (!m) return false;
    if (m[1] && m[1].toUpperCase() !== tag.toUpperCase()) return false;
    const re = /\[([^\]=]+)(?:="([^"]*)")?\]/g;
    let a;
    while ((a = re.exec(m[2]))) { if (!self.hasAttribute(a[1]) || (a[2] !== undefined && self.attrs[a[1]] !== a[2])) return false; }
    return true;
  };
  self.matches = (sel) => sel.split(",").map((s) => s.trim()).some(matchesOne);
  self.closest = (sel) => { for (let cur = self; cur; cur = cur.parentElement) if (cur.matches(sel)) return cur; return null; };
  self.querySelectorAll = (sel) => { const out = []; const walk = (n) => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } }; walk(self); return out; };
  self.querySelector = (sel) => self.querySelectorAll(sel)[0] || null;
  return self;
}
/* on="root"：标记打在工作区根上（网关看的那一层）；on="wrap"：打在输入区的包装层上（输入壳读取看的那一层）。
 * farInert：在被标记的节点外面再套一层 inert——被豁免的命中之外还有更远的命中。 */
function frostPopupWorld(marks, withShell, farInert, on) {
  const html = frostNode("html"), body = frostNode("body", null, null, html), app = frostNode("div", null, null, body);
  if (withShell) frostNode("div", { "data-radix-popper-content-wrapper": "" }, null, body);
  const rootOuter = frostNode("div", farInert && on === "root" ? { inert: "" } : {}, null, app);
  const root = frostNode("div", Object.assign({ "data-root-workspace-surface": "interactive" }, on === "root" ? (marks || {}) : {}), { width: 1200, height: 800 }, rootOuter);
  const wsShell = frostNode("div", { "data-workspace-shell": "true" }, null, root);
  const frame = frostNode("div", { "data-workspace-conversation-frame": "true" }, null, wsShell);
  const timeline = frostNode("div", { "data-v4-timeline-scroll": "true" }, { left: 240, top: 48, width: 960, height: 752 }, frame);
  const wrapOuter = frostNode("div", farInert && on === "wrap" ? { inert: "" } : {}, null, timeline);
  const wrap = frostNode("div", on === "wrap" ? (marks || {}) : {}, null, wrapOuter);   // 真机上被 hideOthers 标的输入区包装层
  const dock = frostNode("div", { "data-v4-composer-dock-content": "true" }, { left: 400, top: 300, width: 500, height: 200 }, wrap);
  const surface = frostNode("div", { "data-highspeed-composer": "true" }, { left: 412, top: 304, width: 476, height: 160 }, dock);
  surface.className = "chat-composer-input-surface";
  frostNode("div", { "data-composer-layout": "true" }, { left: 412, top: 304, width: 476, height: 160 }, surface);
  const style = { borderRadius: "16px", borderTopLeftRadius: "16px", borderTopRightRadius: "16px", borderBottomLeftRadius: "16px", borderBottomRightRadius: "16px",
    backgroundColor: "rgba(0, 0, 0, 0)", getPropertyValue: () => "" };
  const doc = { visibilityState: "visible", documentElement: html, activeElement: null, getElementById: () => null, elementFromPoint: () => null,
    querySelector: (sel) => html.querySelector(sel), querySelectorAll: (sel) => html.querySelectorAll(sel) };
  const win = { innerWidth: 1600, innerHeight: 1000, matchMedia: () => ({ matches: false }), getComputedStyle: () => style };
  return { doc, win, body };
}
function loadFrostGate() {
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-external.js"), "utf8"), ctx, { filename: "05-theme-external.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/05a-host-gate.js"), "utf8"), ctx, { filename: "05a-host-gate.js" });
  return ctx;
}
const TAGGED_BY_HIDE_OTHERS = { "aria-hidden": "true", "data-aria-hidden": "true" };

test("frostrink gate: ancestor aria-hidden is exempt only when hideOthers tagged it and a Radix popper shell is in the document", () => {
  const gate = loadFrostGate().zuThemeReadWorkspaceGate;
  const run = (marks, withShell, farInert) => { const w = frostPopupWorld(marks, withShell, farInert, "root"); return gate(w.doc, w.win, false, false); };
  assert.equal(run(TAGGED_BY_HIDE_OTHERS, true).verified, true, "带标记＋壳在场：放行");
  assert.equal(run(TAGGED_BY_HIDE_OTHERS, false).verified, false, "壳不在场：维持原保护");
  assert.equal(run({ "aria-hidden": "true" }, true).verified, false, "不带标记的 aria-hidden（宿主自己藏的视图）：不豁免");
  assert.equal(run({ inert: "" }, true).verified, false, "inert：不豁免");
  assert.equal(run({ inert: "", "aria-hidden": "true", "data-aria-hidden": "true" }, true).verified, false, "inert 即使同时带 hideOthers 标记也不豁免");
  assert.equal(run(TAGGED_BY_HIDE_OTHERS, true, true).verified, false, "被豁免的命中之外还有更远的 inert：仍判败");
});

test("frostrink gate: system reduce-motion preference is ignored (站长 2026-12-18 裁定：所有动画忽略系统减少动态效果)", () => {
  const gate = loadFrostGate().zuThemeReadWorkspaceGate;
  const w = frostPopupWorld({}, true, false, "root");
  w.win.matchMedia = () => ({ matches: true });   // 系统报「减少动态效果」
  const r = gate(w.doc, w.win, false, false);
  assert.equal(r.verified, true);
  assert.equal(r.reduceMotion, false);
});

test("frostrink gate: a dialog inside a Radix popper shell is an anchored popup, not a cover", () => {
  const gate = loadFrostGate().zuThemeReadWorkspaceGate;
  const w = frostPopupWorld({}, true, false, "root");
  const wrapper = w.body.children.find((c) => c.hasAttribute("data-radix-popper-content-wrapper"));
  frostNode("div", { role: "dialog" }, null, wrapper);
  const r = gate(w.doc, w.win, false, false);
  assert.equal(r.verified, true);
  assert.equal(r.covered, false, "壳内 dialog 不是遮挡：主题继续画");
  const bare = frostPopupWorld({}, false, false, "root");
  frostNode("div", { role: "dialog" }, null, bare.body);
  assert.equal(gate(bare.doc, bare.win, false, false).covered, true, "真对话框直挂 body：照常算遮挡");
});

test("frostrink composer reader applies the same exemption: tagged ancestors with a shell in the document still yield the input shell", () => {
  const find = loadFrostGate().zuFrostRinkFindComposer;
  const run = (marks, withShell, farInert) => { const w = frostPopupWorld(marks, withShell, farInert, "wrap"); return find(w.doc, w.win); };
  const shellOf = (c) => (c && c.shell ? c.shell.className : null);
  assert.equal(shellOf(run({}, false)), "chat-composer-input-surface", "基线：读到输入壳");
  assert.equal(shellOf(run(TAGGED_BY_HIDE_OTHERS, true)), "chat-composer-input-surface", "带标记＋壳在场：照常读到输入壳（漏了会瞬时解冻或霜层贴整个 dock）");
  assert.equal(run({ "aria-hidden": "true" }, true), null, "不带标记的 aria-hidden：输入区仍判隐藏");
  assert.equal(run(TAGGED_BY_HIDE_OTHERS, false), null, "壳不在场：维持原保护");
  assert.equal(run({ inert: "" }, true), null, "inert：不豁免");
  assert.equal(run({ inert: "", "aria-hidden": "true", "data-aria-hidden": "true" }, true), null, "inert 即使同时带 hideOthers 标记也不豁免");
  assert.equal(run(TAGGED_BY_HIDE_OTHERS, true, true), null, "被豁免的命中之外还有更远的 inert：仍判隐藏");
});

test("frostrink fun upgrades: curling/penguins scenes, pixelScale=1/2, hover peephole, random wipe, reseed, and zero-leak dispose", () => {
  const dom = makeFakeDom();
  const layerEl = dom.doc.createElement("div");
  layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
  dom.doc.body.appendChild(layerEl);

  const { pkg } = loadFrostRinkInVm(dom);
  const posted = [];
  const inst = pkg.activate(makeBoot(posted));

  // Mount directly with curling + pixelScale=1
  assert.equal(inst.handle(msg("hello", { hostApi: 1 })), true);
  assert.equal(inst.handle(msg("mount", {
    mode: "live", generation: 1, layer: INSTANCE_ID,
    settings: packLoad.frostRinkDefaults({ scene: "curling", idleSeconds: 10, frostOpacity: 0.65, blurPx: 5, onlyWhenEmpty: true, pixelScale: 1, frostCracks: true, playlistMode: "legacy" }),
    runtime: { quality: "adaptive" }, env: { busy: false, mobile: false, panelOpen: false }
  })), true);
  assert.equal(dom.win.__raxThemeDiag().scene, "curling");

  // Trigger freeze and step through prelude + curling shots + collisions
  assert.ok(fireIdleTimers(dom, 10) >= 1);
  for (let i = 0; i < 150; i++) dom.stepRaf(40);
  assert.equal(dom.win.__raxThemeDiag().animPhase, "frozen");
  for (let i = 0; i < 80; i++) dom.stepRaf(40);

  // Hover peephole: pointerenter + pointermove + pointerleave must not leak or throw
  dom.composer.dispatchEvent({ type: "pointerenter", clientX: 220, clientY: 540, target: dom.composer });
  dom.composer.dispatchEvent({ type: "pointermove", clientX: 260, clientY: 545, target: dom.composer });
  dom.stepRaf(32);
  dom.composer.dispatchEvent({ type: "pointerleave", target: dom.composer });

  // Switch to penguins + pixelScale=2
  assert.equal(inst.handle(msg("settings", {
    settings: packLoad.frostRinkDefaults({ scene: "penguins", idleSeconds: 10, frostOpacity: 0.8, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true, playlistMode: "legacy" }),
    runtime: { quality: "adaptive" }
  })), true);
  assert.equal(dom.win.__raxThemeDiag().scene, "penguins");
  for (let i = 0; i < 60; i++) dom.stepRaf(40);

  // Switch to random and verify statsView seeds totalGoals cleanly
  assert.equal(inst.handle(msg("statsView", { stats: { today: { freezeCount: 1, goalsScored: 4, thawCount: 0 }, total: { freezeCount: 3, goalsScored: 9, thawCount: 1 } } })), true);
  assert.equal(inst.handle(msg("settings", {
    settings: packLoad.frostRinkDefaults({ scene: "random", idleSeconds: 10, frostOpacity: 0.8, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true, playlistMode: "legacy" }),
    runtime: { quality: "adaptive" }
  })), true);
  for (let i = 0; i < 20; i++) dom.stepRaf(40);

  // Verify settings UI renders curling, penguins, and pixelScale control
  const slot = dom.doc.createElement("div");
  slot.setAttribute("data-zu-theme-slot", INSTANCE_ID);
  dom.doc.body.appendChild(slot);
  assert.equal(inst.handle(msg("ui", {
    open: true, slot: INSTANCE_ID,
    settings: packLoad.frostRinkDefaults({ scene: "curling", idleSeconds: 10, frostOpacity: 0.8, blurPx: 4, onlyWhenEmpty: true, pixelScale: 1, frostCracks: true, playlistMode: "legacy" }),
    runtime: { quality: "adaptive" },
    stats: { today: { freezeCount: 1, goalsScored: 0, thawCount: 0 }, total: { freezeCount: 1, goalsScored: 0, thawCount: 0 } }
  })), true);
  assert.ok(slot.innerHTML.includes('value="curling"'), "UI includes curling radio");
  assert.ok(slot.innerHTML.includes('value="penguins"'), "UI includes penguins radio");
  assert.ok(slot.innerHTML.includes('data-theme-field="pixelScale"'), "UI exposes pixelScale selector");

  inst.dispose();
  const after = dom.win.__raxThemeDiag();
  assert.equal(after.tickers + after.listeners + after.canvases, 0, "zero leaks after dispose with pointermove");
});
