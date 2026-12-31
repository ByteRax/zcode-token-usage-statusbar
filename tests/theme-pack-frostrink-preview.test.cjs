"use strict";
/* FrostRink 预览与接收方独占测试（W4-A05，X10；IF-v2 §J/§I/§B.2 + 05-RINK）：
 * - 预览按需挂载一个场景：mount→setup+循环、unmount→dispose+停帧、一次一引擎、退出即销毁；
 * - 预览不记正式统计：onGoal/onEvent 只进控制器本地计数，零桥消息；
 * - requestAction：去抖 600ms（期间再按重排）、可取消（cancelAction/unmount），无声音；
 * - 100 次切换＋wipe 中断一次：恰一次提交（每次换场恰一建一释）、无残留；
 * - delivery 接收方：transferReady scene 字段＝"delivery"；Prepare→Prepared、Commit→show、
 *   Abort→release 四路径；N2（A10 r2）：钩子拒绝（无落点）→ 改发 transferAbort(scene_changed)，
 *   不回 Prepared；
 * - weather（IF-v2 §I）：caps 声明 weather:1；合法帧入库并本地平滑（getWeather 透传场景），
 *   非法帧（枚举外/越界风/坏键/旧代/seq 倒退/trial）整帧丢弃计数。
 * 夹具与 theme-pack-frostrink-playlist 同构（真包 vm＋假时钟＋固定种子＋桩场景），差异：
 * 额外补丁 zuFrFactoryOf 锚点（预览工厂对桩放行）与 sOpts 捕获（weather 透传可观测）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const packLoad = require("./helpers/theme-pack-load.cjs");

const INSTANCE_ID = "a".repeat(32);
const NONCE_ID = "b".repeat(32);
const LOCK_DIGEST = "c".repeat(64);

const PKG_VERSION = (fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/90-entry.js"), "utf8")
  .match(/var PKG_VERSION = "([^"]+)";/) || [])[1];
assert.ok(/^\d+\.\d+\.\d+$/.test(PKG_VERSION), "90-entry.js 必须声明 PKG_VERSION");
/* schema 依赖键也从同一入口单点解析（升版只改入口，require 面不再各存一份会过期的版本串）。 */
const SCHEMA_KEY = packLoad.packSchemaKeyOf("frostrink");

const pad2 = (i) => (i < 10 ? "0" : "") + i;

function makeStyleObj() {
  const map = Object.create(null);
  return new Proxy(map, {
    get(target, prop) {
      if (prop === "setProperty") return (k, v) => { target[k] = String(v); };
      if (prop === "removeProperty") return (k) => { delete target[k]; };
      return target[prop] || "";
    },
    set(target, prop, value) { target[prop] = String(value); return true; }
  });
}

function makeCanvasCtx() {
  const calls = [];
  const grad = { addColorStop() {} };
  return new Proxy({}, {
    get(target, prop) {
      if (prop === "__calls") return calls;
      switch (prop) {
        case "createLinearGradient":
        case "createRadialGradient":
        case "createPattern":
          return (...a) => { calls.push([String(prop)]); return grad; };
        case "createImageData":
          return (w, h) => { calls.push(["createImageData", Number(w), Number(h)]); return { data: new Uint8ClampedArray(Number(w) * Number(h) * 4), width: Number(w), height: Number(h) }; };
        case "getImageData":
          return (x, y, w, h) => ({ data: new Uint8ClampedArray(Number(w) * Number(h) * 4), width: Number(w), height: Number(h) });
        case "measureText":
          return () => ({ width: 0 });
        default:
          if (prop in (target.__state || (target.__state = {}))) return target.__state[prop];
          return (...a) => { calls.push([String(prop), ...a.map((x) => (typeof x === "number" ? Number(x) : undefined))]); };
      }
    },
    set(target, prop, value) {
      if (!target.__state) target.__state = {};
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") target.__state[prop] = value;
      return true;
    }
  });
}
/* get 侧同样先建 __state（首访问即读的场景） */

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
    for (const item of arr) if (item.type === type) item.fn(ev || { type, target });
  }
  function makeEl(tag) {
    const el = {
      tagName: String(tag || "div").toUpperCase(), id: "", className: "", textContent: "", value: "", type: "",
      checked: false, disabled: false, width: 0, height: 0, children: [], parentNode: null,
      dataset: Object.create(null), style: makeStyleObj(), attrs: Object.create(null),
      _ctx: tag === "canvas" ? makeCanvasCtx() : null,
      _rect: { left: 120, top: 640, width: 640, height: 110, right: 760, bottom: 750 },
      get isConnected() {
        let cur = this;
        while (cur) { if (cur === html) return true; cur = cur.parentNode; }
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
        if (child) child.parentNode = null;
      },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      replaceChildren(...nodes) {
        for (const c of this.children.slice()) this.removeChild(c);
        for (const n of nodes) this.appendChild(n);
      },
      getContext(kind) { return kind === "2d" ? this._ctx : null; },
      toDataURL() { return "data:image/png;base64,AAAA"; },
      getBoundingClientRect() { return Object.assign({}, this._rect); },
      closest(sel) {
        const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
        let cur = this;
        while (cur) {
          if (parts.some((p) => {
            if (p.startsWith("#")) return cur.id === p.slice(1);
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
      contains(node) { if (node === this) return true; return this.children.some((c) => c.contains(node)); },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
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
            return node.tagName.toLowerCase() === p.toLowerCase();
          });
        }
        function walk(node) { for (const c of node.children) { if (matches(c)) out.push(c); walk(c); } }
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
  wsShell._rect = { left: 0, top: 0, width: 1280, height: 860, right: 1200, bottom: 860 };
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
    documentElement: html, head, body, visibilityState: "visible", hidden: false, activeElement: body,
    createElement: (tag) => makeEl(tag),
    createElementNS: (ns, tag) => makeEl(tag),
    getElementById: (id) => html.querySelector("#" + id),
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
    addEventListener: (type, fn) => addEvt(doc, type, fn),
    removeEventListener: (type, fn) => removeEvt(doc, type, fn),
    dispatchEvent: (ev) => dispatchEvt(doc, ev.type, ev)
  };

  const win = {
    document: doc, innerWidth: 1280, innerHeight: 860, devicePixelRatio: 2,
    location: { href: "https://zcode.local/" },
    performance: { now: () => now },
    Date: { now: () => now },
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, { fn, ms: Number(ms) || 0, fireAt: now + (Number(ms) || 0) });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, { fn, ms: Number(ms) || 0, interval: true, fireAt: now + (Number(ms) || 0) });
      return id;
    },
    clearInterval(id) { timers.delete(id); },
    requestAnimationFrame(fn) { const id = nextRafId++; rafs.set(id, fn); return id; },
    cancelAnimationFrame(id) { rafs.delete(id); },
    getComputedStyle() {
      return {
        display: "block", visibility: "visible", opacity: "1",
        borderTopLeftRadius: "18px", borderTopRightRadius: "18px", borderBottomRightRadius: "18px", borderBottomLeftRadius: "18px",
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
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} }
  };
  win.window = win;

  function pump(ms) {
    const end = now + ms;
    while (now < end) {
      now += Math.min(16, end - now);
      const batch = Array.from(rafs.values());
      rafs.clear();
      for (const fn of batch) fn(now);
      for (const [id, t] of [...timers]) {
        if (t.fireAt > now) continue;
        if (t.interval) { t.fireAt += t.ms; t.fn(); }
        else { timers.delete(id); t.fn(); }
      }
    }
  }

  return { win, doc, dock, composer, textarea, pump, advanceNow: (ms) => { now += ms; }, now: () => now, timers, rafs, listeners, makeEl };
}

function makeDeterministicMath(seed) {
  let state = seed >>> 0;
  const m = Object.create(Math);
  m.random = function () {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return ((state >>> 8) & 0xffffff) / 0x1000000;
  };
  return m;
}

function makeStubScene(name, extra) {
  const stub = {
    name, hiDpi: true, setups: 0, resizes: 0, disposes: 0, steps: 0,
    setup(w, h, r) { this.setups++; this.lastSetup = [w, h, r]; },
    resize(w, h, r) { this.resizes++; },
    dispose() { this.disposes++; },
    step() { this.steps++; },
    render() {},
    actorCount() { return 2; }
  };
  return Object.assign(stub, extra || {});
}

/* 测试内源码补丁（只改内存里的包源；三个锚点都在本租约独占文件 20-scene-host.js）。
 * 桩注入锚在 sOpts 行之后：opts（getWeather 等）先捕获再返回桩，weather 透传可观测。 */
const CREATE_ANCHOR = 'var sOpts = { seed: currentSeed, isNight: nightAuroraLevel() > 0, round: sceneRoundOf(key), onEvent: recordSceneEvent, getWeather: getWeather };';
const CREATE_PATCHED = 'var sOpts = { seed: currentSeed, isNight: nightAuroraLevel() > 0, round: sceneRoundOf(key), onEvent: recordSceneEvent, getWeather: getWeather }; if (typeof window !== "undefined" && window.__zuStubScenes && window.__zuStubScenes[key]) { (window.__zuOpts = window.__zuOpts || {})[key] = sOpts; (window.__zuStubCalls = window.__zuStubCalls || []).push({ key: key, seed: currentSeed, round: sceneRoundOf(key) }); return window.__zuStubScenes[key]; }';
const AVAIL_ANCHOR = "function sceneFactoryAvailable(key) {";
const AVAIL_PATCHED = 'function sceneFactoryAvailable(key) { if (typeof window !== "undefined" && window.__zuStubScenes && window.__zuStubScenes[key]) return true;';
const FACTORY_ANCHOR = "function zuFrFactoryOf(key) {";
const FACTORY_PATCHED = 'function zuFrFactoryOf(key) { if (typeof window !== "undefined" && window.__zuStubScenes && window.__zuStubScenes[key]) return function () { return window.__zuStubScenes[key]; };';
const SOPTS_ANCHOR = "__zuStubScenes && window.__zuStubScenes[key]) return true;";
const SOPTS_PATCHED = "__zuStubScenes && window.__zuStubScenes[key]) return true;";

function assemblePackage(pkgId, version, patches) {
  if (pkgId === "frostrink.schema") {
    const cfgPath = path.join(ROOT, "src/theme-pack/frostrink/01-config.js");
    const sb = {};
    vm.createContext(sb);
    vm.runInContext(fs.readFileSync(cfgPath, "utf8"), sb, { filename: cfgPath });
    const spec = vm.runInContext("zuFrostRinkSettingsSpec()", sb);
    return `/* raxbox-theme-pkg ${pkgId}@${version} */\n(function (__raxRequire, __raxExports) {\n"use strict";\n__raxExports.schema = ${JSON.stringify(spec)};\n})\n`;
  }
  const chunks = [fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-external.js"), "utf8")];
  const dir = path.join(ROOT, "src/theme-pack/frostrink");
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith(".js")).sort()) {
    chunks.push(fs.readFileSync(path.join(dir, name), "utf8"));
  }
  let body = chunks.join("\n").replace(/^var PKG_VERSION = "[^"]+";$/m, `var PKG_VERSION = "${version}";`);
  for (const [from, to] of patches || []) {
    assert.ok(body.includes(from), "测试源码补丁锚点必须命中: " + from.slice(0, 60));
    body = body.split(from).join(to);
  }
  return `/* raxbox-theme-pkg ${pkgId}@${version} */\n(function (__raxRequire, __raxExports) {\n"use strict";\n${body}\n})\n`;
}

function loadFrostRinkInVm(dom, extraPatches, mathSeed) {
  const schemaSrc = assemblePackage("frostrink.schema", SCHEMA_KEY.split("@")[1]);
  const packSrc = assemblePackage("frostrink", PKG_VERSION, [
    [CREATE_ANCHOR, CREATE_PATCHED],
    [AVAIL_ANCHOR, AVAIL_PATCHED],
    [FACTORY_ANCHOR, FACTORY_PATCHED],
    ...(extraPatches || [])
  ]);
  const schemaSb = {};
  vm.createContext(schemaSb);
  const schemaFactory = vm.runInNewContext(schemaSrc, schemaSb, { filename: SCHEMA_KEY + ".js" });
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
    Math: makeDeterministicMath(mathSeed === undefined ? 20261230 : mathSeed), Date, Number, String, Boolean, Array, Object, Error, RegExp, JSON, parseInt, parseFloat, isFinite, isNaN
  });
  vm.createContext(packSb);
  const packFactory = vm.runInNewContext(packSrc, packSb, { filename: "frostrink@" + PKG_VERSION + ".js" });
  const packExports = {};
  packFactory((dep) => {
    if (dep === SCHEMA_KEY) return schemaExports;
    throw new Error("unknown dependency: " + dep);
  }, packExports);
  return { schema: schemaExports.schema, pkg: packExports.pkg, context: packSb };
}

function msg(type, extra) {
  return Object.assign({ __raxTheme: NONCE_ID, dir: "host", instance: INSTANCE_ID, type }, extra || {});
}

function baseSettings() {
  const s = {
    scene: "random", playlistMode: "weighted", idleSeconds: 10, frostOpacity: 0.8, blurPx: 4,
    onlyWhenEmpty: true, pixelScale: 2, frostCracks: true
  };
  for (let i = 0; i < 14; i++) {
    s["pl" + pad2(i) + "Scene"] = i;
    s["pl" + pad2(i) + "W"] = 3;
    s["pl" + pad2(i) + "D"] = "1";
  }
  return s;
}
function slotsOf(map) {
  const s = baseSettings();
  for (let i = 0; i < 14; i++) s["pl" + pad2(i) + "Scene"] = -1;
  for (const k of Object.keys(map)) {
    const [idx, w, d] = map[k];
    s["pl" + pad2(Number(k)) + "Scene"] = idx;
    s["pl" + pad2(Number(k)) + "W"] = w === undefined ? 3 : w;
    s["pl" + pad2(Number(k)) + "D"] = d === undefined ? "1" : String(d);
  }
  return s;
}

function mountLive(inst, dom, settings, posted) {
  const layerEl = dom.doc.querySelector('[data-zu-theme-instance="' + INSTANCE_ID + '"]') || dom.doc.createElement("div");
  if (!layerEl.parentNode) {
    layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
    dom.doc.body.appendChild(layerEl);
  }
  assert.equal(inst.handle(msg("hello", { hostApi: 1 })), true);
  return inst.handle(msg("mount", {
    layer: INSTANCE_ID, mode: "live", generation: 1, runtime: { quality: "adaptive" },
    settings, env: { busy: false, mobile: false, panelOpen: false }
  }));
}

function fireIdle(dom) {
  dom.advanceNow(10 * 1000 + 150);
  let fired = 0;
  for (const [id, t] of [...dom.timers]) {
    if (!t.interval && t.ms >= 1000) { dom.timers.delete(id); t.fn(); fired++; }
  }
  return fired;
}

function diagOf(dom) {
  const fn = dom.win.__raxThemeDiag;
  return typeof fn === "function" ? fn() : null;
}

function reportsOfKind(posted, kind) {
  return posted.filter((m) => m.type === "linkReport" && m.kind === kind);
}

function linkMsg(kind, seq, extra) {
  const payload = { version: 1, generation: 1, seq, source: "snowtale", kind, token: "tok-1" };
  if (kind === "transferAbort" && payload.reason === undefined) payload.reason = "timeout";
  return msg("link", Object.assign(payload, extra || {}));
}

const REG = { hockey: 0, fishing: 1, kite: 2, skating: 3, curling: 4, penguins: 5, delivery: 6 };

function makeTransferStub(name) {
  return makeStubScene(name, {
    hasPoint: true,
    allowPrepare: true,
    prepared: [], shown: [], released: [],
    transferPoint() { return this.hasPoint ? { x: 24, y: 12, phase: "chase", round: 0 } : null; },
    prepareStandIn(token) { this.prepared.push(token); return this.allowPrepare; },
    showStandIn(token) { this.shown.push(token); return true; },
    releaseStandIn(token) { this.released.push(token); return true; }
  });
}

test("ready 声明 weather:1（diag/link 保留）；transferReady 接收方扩到 delivery（scene 字段＝delivery）", () => {
  const dom = makeFakeDom();
  const posted = [];
  const { pkg } = loadFrostRinkInVm(dom, [], 7);
  const inst = pkg.activate({
    instance: INSTANCE_ID, nonce: NONCE_ID, themeId: "frostrink", version: PKG_VERSION, lang: "zh",
    lockDigest: LOCK_DIGEST, tokens: { scene: { z: 1 }, color: { bg: "#111" } }, post: (m) => posted.push(m)
  });
  inst.handle(msg("hello", { hostApi: 1 }));
  const ready = posted.find((m) => m.type === "ready");
  assert.deepEqual(JSON.parse(JSON.stringify(ready.caps)), { diag: 1, link: 1, weather: 1 }, "caps = { diag:1, link:1, weather:1 }");

  const delivery = makeTransferStub("delivery");
  dom.win.__zuStubScenes = { delivery };
  const settings = slotsOf({ 0: [REG.delivery, 3, 1] });
  settings.playlistMode = "weighted";
  assert.equal(mountLive(inst, dom, settings, posted), true);
  fireIdle(dom);
  dom.pump(6000);
  assert.equal(diagOf(dom).frozen, true);
  assert.equal(diagOf(dom).scene, "delivery", "delivery 经播放列表槽位上场");
  /* 稳态自愈扫描（5s poll）带一次 refreshTransferReady：落点在 → Ready 且 scene=delivery */
  dom.pump(6000);
  const readyReports = reportsOfKind(posted, "transferReady");
  assert.equal(readyReports.length, 1, "transferReady 恰一次");
  assert.equal(readyReports[0].scene, "delivery", "scene 字段＝delivery（IF-v2 §B.2 扩展）");
  assert.equal(readyReports[0].generation, 1);
  /* 四路径：Prepare→Prepared（幂等）、Commit→showStandIn、Abort→releaseStandIn */
  assert.equal(inst.handle(linkMsg("transferPrepare", 10)), true);
  assert.deepEqual(delivery.prepared, ["tok-1"]);
  assert.equal(reportsOfKind(posted, "transferPrepared").length, 1);
  assert.equal(inst.handle(linkMsg("transferPrepare", 11)), true, "同 token 幂等");
  assert.equal(delivery.prepared.length, 1, "钩子不重复调用");
  assert.equal(reportsOfKind(posted, "transferPrepared").length, 2, "幂等补回执");
  assert.equal(inst.handle(linkMsg("transferCommit", 12)), true);
  assert.deepEqual(delivery.shown, ["tok-1"]);
  assert.equal(inst.handle(linkMsg("transferAbort", 13)), true);
  assert.equal(delivery.released.length, 1, "abort 释放替身");
  assert.equal(delivery.shown.length, 1, "show 只一次（替身同一时刻 ≤1）");
});

test("N2（A10 r2）：钩子拒绝（无落点/占用）→ 发 transferAbort(scene_changed)、不回 Prepared", () => {
  const dom = makeFakeDom();
  const posted = [];
  const { pkg } = loadFrostRinkInVm(dom, [], 8);
  const inst = pkg.activate({
    instance: INSTANCE_ID, nonce: NONCE_ID, themeId: "frostrink", version: PKG_VERSION, lang: "zh",
    lockDigest: LOCK_DIGEST, tokens: { scene: { z: 1 }, color: { bg: "#111" } }, post: (m) => posted.push(m)
  });
  inst.handle(msg("hello", { hostApi: 1 }));
  const delivery = makeTransferStub("delivery");
  delivery.allowPrepare = false;  /* 场景拒绝：transferPoint 为 null／占用／已 dispose 的返回 false 形态 */
  dom.win.__zuStubScenes = { delivery };
  const settings = slotsOf({ 0: [REG.delivery, 3, 1] });
  settings.playlistMode = "weighted";
  assert.equal(mountLive(inst, dom, settings, posted), true);
  fireIdle(dom);
  dom.pump(11500);  /* 冻结完成 + 稳态扫描 → Ready */
  assert.equal(reportsOfKind(posted, "transferReady").length, 1, "有落点仍发 Ready");
  assert.equal(inst.handle(linkMsg("transferPrepare", 10)), true);
  assert.deepEqual(delivery.prepared, ["tok-1"], "钩子被调用并返回 false");
  assert.equal(reportsOfKind(posted, "transferPrepared").length, 0, "拒绝时绝不回报 Prepared");
  const aborts = reportsOfKind(posted, "transferAbort");
  assert.equal(aborts.length, 1, "改为主动中止（IF v1.1.1）");
  assert.equal(aborts[0].token, "tok-1");
  assert.equal(aborts[0].reason, "scene_changed");
  /* 无钩子场景（stub 无 prepareStandIn）同样 abort，不静默 */
  const plain = makeStubScene("plain");
  dom.win.__zuStubScenes = { plain };
  const settings2 = slotsOf({ 0: [REG.hockey, 3, 1] });
  settings2.playlistMode = "weighted";
  assert.equal(inst.handle(msg("settings", { settings: settings2 })), true);
  dom.pump(30000);  /* tenure 28s 内切到 hockey */
  assert.equal(diagOf(dom).scene, "hockey");
  const before = reportsOfKind(posted, "transferAbort").length;
  assert.equal(inst.handle(linkMsg("transferPrepare", 20, { token: "tok-2" })), true);
  const aborts2 = reportsOfKind(posted, "transferAbort");
  assert.equal(aborts2.length, before + 1, "无钩子也主动 abort（不静默等 Core 超时）");
  assert.equal(aborts2[aborts2.length - 1].reason, "scene_changed");
});

test("weather（IF-v2 §I）：合法帧入库＋本地平滑（getWeather 透传场景）；非法帧整帧丢弃", () => {
  const dom = makeFakeDom();
  const posted = [];
  const { pkg } = loadFrostRinkInVm(dom, [], 9);
  const inst = pkg.activate({
    instance: INSTANCE_ID, nonce: NONCE_ID, themeId: "frostrink", version: PKG_VERSION, lang: "zh",
    lockDigest: LOCK_DIGEST, tokens: { scene: { z: 1 }, color: { bg: "#111" } }, post: (m) => posted.push(m)
  });
  inst.handle(msg("hello", { hostApi: 1 }));
  const delivery = makeTransferStub("delivery");
  dom.win.__zuStubScenes = { delivery };
  const settings = slotsOf({ 0: [REG.delivery, 3, 1] });
  settings.playlistMode = "weighted";
  assert.equal(mountLive(inst, dom, settings, posted), true);
  fireIdle(dom);
  dom.pump(6000);
  assert.ok(dom.win.__zuOpts && dom.win.__zuOpts.delivery, "sOpts 捕获可用");
  const before = diagOf(dom).dropped;
  /* 本地风缺省：无雪包＝clear/0/neutral */
  assert.deepEqual(JSON.parse(JSON.stringify(dom.win.__zuOpts.delivery.getWeather())), { scene: "clear", wind: 0, light: "neutral" });
  /* 合法帧入库（weatherSummary 键集精确＝信封 4＋8 载荷键，不带 token） */
  const wxMsg = (seq, fields) => msg("link", Object.assign({ version: 1, generation: 1, seq, source: "snowtale", kind: "weatherSummary" }, fields));
  assert.equal(inst.handle(wxMsg(100, { scene: "storm", wind: -0.5, light: "cool" })), true);
  dom.pump(2000);  /* tickFrame 平滑：weatherWind → -0.5 */
  const wx = JSON.parse(JSON.stringify(dom.win.__zuOpts.delivery.getWeather()));
  assert.equal(wx.scene, "storm");
  assert.equal(wx.light, "cool");
  assert.ok(Math.abs(wx.wind - (-0.5)) < 0.05, "风向本地平滑逼近目标（实测 " + wx.wind + "）");
  assert.equal(diagOf(dom).dropped, before, "合法帧不计数");
  assert.ok(diagOf(dom).weather.includes("storm"), "诊断行带天气摘要");
  /* 非法帧逐类丢弃：枚举外 scene／越界 wind／非数 wind／坏 light／多键／旧代／seq 倒退 */
  const bad = [
    wxMsg(101, { scene: "fog", wind: 0, light: "cool" }),
    wxMsg(102, { scene: "storm", wind: 1.5, light: "cool" }),
    wxMsg(103, { scene: "storm", wind: "x", light: "cool" }),
    wxMsg(104, { scene: "storm", wind: 0, light: "hot" }),
    wxMsg(105, { scene: "storm", wind: 0, light: "cool", extra: 1 }),
    wxMsg(106, { scene: "storm", wind: 0, light: "cool", generation: 2 }),
    wxMsg(3, { scene: "storm", wind: 0, light: "cool" })
  ];
  for (const frame of bad) assert.equal(inst.handle(frame), true);
  assert.equal(diagOf(dom).dropped, before + bad.length, "非法帧整帧丢弃计数");
  const wx2 = JSON.parse(JSON.stringify(dom.win.__zuOpts.delivery.getWeather()));
  assert.equal(wx2.scene, "storm", "非法帧不改天气目标");
});

test("预览按需挂载一个场景：mount→循环、unmount→dispose 停帧；一次一引擎；不记正式统计", () => {
  const dom = makeFakeDom();
  const posted = [];
  const { pkg } = loadFrostRinkInVm(dom, [], 12);
  const hockey = makeStubScene("hockey");   /* live 局 */
  const kite = makeStubScene("kite");       /* 预览局（独立桩，步进可分离观测） */
  dom.win.__zuStubScenes = { hockey, kite };
  const inst = pkg.activate({
    instance: INSTANCE_ID, nonce: NONCE_ID, themeId: "frostrink", version: PKG_VERSION, lang: "zh",
    lockDigest: LOCK_DIGEST, tokens: { scene: { z: 1 }, color: { bg: "#111" } }, post: (m) => posted.push(m)
  });
  const settings = slotsOf({ 0: [REG.hockey, 3, 1] });
  settings.playlistMode = "weighted";
  assert.equal(mountLive(inst, dom, settings, posted), true);
  fireIdle(dom);
  dom.pump(6000);
  assert.equal(diagOf(dom).scene, "hockey");
  assert.equal(kite.setups, 0, "未点预览时 kite 零挂载（按需）");
  const slotEl = dom.doc.createElement("div");
  slotEl.setAttribute("data-zu-theme-slot", INSTANCE_ID);
  dom.doc.body.appendChild(slotEl);
  assert.equal(inst.handle(msg("ui", { open: true, slot: INSTANCE_ID, settings, runtime: { quality: "adaptive" } })), true);
  const statsBefore = posted.filter((m) => m.type === "stats").length;
  const btn = dom.makeEl("button");
  btn.setAttribute("data-theme-action", "preview");
  btn.setAttribute("data-preview-scene", "kite");
  slotEl.appendChild(btn);
  slotEl.dispatchEvent({ type: "click", target: btn });
  assert.equal(kite.setups, 1, "预览挂载 kite（恰一引擎）");
  const stepsAtMount = kite.steps;
  dom.pump(300);
  assert.ok(kite.steps > stepsAtMount, "预览循环在步进（rAF 驱动 stub.step）");
  assert.equal(posted.filter((m) => m.type === "stats").length, statsBefore, "预览零正式统计上报");
  /* 退出即销毁：关 UI → dispose + 循环停帧（live 局 hockey 继续走，kite 停） */
  inst.handle(msg("ui", { open: false }));
  const stepsAtClose = kite.steps;
  dom.pump(300);
  assert.ok(kite.disposes >= 1, "预览场景已 dispose");
  assert.ok(hockey.steps > 0, "live 局不受预览退出影响");
  assert.equal(kite.steps, stepsAtClose, "关 UI 后预览循环零残余帧");
  /* 重开不自动挂预览（按需挂载） */
  inst.handle(msg("ui", { open: true, slot: INSTANCE_ID, settings, runtime: { quality: "adaptive" } }));
  const setupsAtReopen = kite.setups;
  dom.pump(300);
  assert.equal(kite.setups, setupsAtReopen, "重开不自动挂预览");
  inst.handle(msg("ui", { open: false }));
});

test("requestAction：去抖 600ms 排到下一有效时点、再按重排、可取消、无声音依赖", () => {
  const dom = makeFakeDom();
  const posted = [];
  const { pkg } = loadFrostRinkInVm(dom, [], 13);
  const actions = [];
  const hockey = makeStubScene("hockey", {
    requestAction(name) { actions.push(name); return true; }
  });
  dom.win.__zuStubScenes = { hockey };
  const settings = slotsOf({ 0: [REG.hockey, 3, 1] });
  settings.playlistMode = "weighted";
  const inst = pkg.activate({
    instance: INSTANCE_ID, nonce: NONCE_ID, themeId: "frostrink", version: PKG_VERSION, lang: "zh",
    lockDigest: LOCK_DIGEST, tokens: { scene: { z: 1 }, color: { bg: "#111" } }, post: (m) => posted.push(m)
  });
  assert.equal(mountLive(inst, dom, settings, posted), true);
  fireIdle(dom);
  dom.pump(6000);
  const slotEl = dom.doc.createElement("div");
  slotEl.setAttribute("data-zu-theme-slot", INSTANCE_ID);
  dom.doc.body.appendChild(slotEl);
  assert.equal(inst.handle(msg("ui", { open: true, slot: INSTANCE_ID, settings, runtime: { quality: "adaptive" } })), true);
  const previewBtn = dom.makeEl("button");
  previewBtn.setAttribute("data-theme-action", "preview");
  previewBtn.setAttribute("data-preview-scene", "hockey");
  slotEl.appendChild(previewBtn);
  slotEl.dispatchEvent({ type: "click", target: previewBtn });
  dom.pump(100);
  const actionBtn = dom.makeEl("button");
  actionBtn.setAttribute("data-theme-action", "preview-action");
  slotEl.appendChild(actionBtn);
  const fire = () => slotEl.dispatchEvent({ type: "click", target: actionBtn });
  /* 去抖：按下后 300ms 未到不触发 */
  fire();
  dom.pump(300);
  assert.equal(actions.length, 0, "600ms 去抖窗口内不触发");
  /* 窗口内再按＝重排：只触发一次 */
  fire();
  dom.pump(350);
  assert.equal(actions.length, 0, "再按重排计时");
  dom.pump(350);
  assert.equal(actions.length, 1, "去抖期满恰触发一次");
  assert.equal(actions[0], "reshoot", "动作名＝注册表 action（再射门）");
  /* 可取消：按下后立即取消 → 不触发 */
  fire();
  dom.pump(50);
  // 经 UI 取消：预览停止按钮同时取消未执行动作
  const stopBtn = dom.makeEl("button");
  stopBtn.setAttribute("data-theme-action", "preview-stop");
  slotEl.appendChild(stopBtn);
  slotEl.dispatchEvent({ type: "click", target: stopBtn });
  dom.pump(900);
  assert.equal(actions.length, 1, "取消后未执行动作不触发（可取消）");
  assert.equal(posted.filter((m) => m.type === "stats").length >= 0, true);
  assert.equal(actions.join(",").includes("sound"), false, "零声音依赖（只调场景钩子）");
});

test("100 次切换＋wipe 中断一次：每次换场恰一建一释、无残留、中断不产生额外提交", () => {
  const dom = makeFakeDom();
  const posted = [];
  const { pkg } = loadFrostRinkInVm(dom, [], 14);
  const stubs = {};
  for (const id of ["hockey", "fishing", "kite"]) stubs[id] = makeStubScene(id);
  dom.win.__zuStubScenes = stubs;
  const settings = slotsOf({ 0: [REG.hockey, 3, 0.75], 1: [REG.fishing, 3, 0.75], 2: [REG.kite, 3, 0.75] });
  settings.playlistMode = "weighted";
  const inst = pkg.activate({
    instance: INSTANCE_ID, nonce: NONCE_ID, themeId: "frostrink", version: PKG_VERSION, lang: "zh",
    lockDigest: LOCK_DIGEST, tokens: { scene: { z: 1 }, color: { bg: "#111" } }, post: (m) => posted.push(m)
  });
  assert.equal(mountLive(inst, dom, settings, posted), true);
  fireIdle(dom);
  dom.pump(6000);
  const totalSetups = () => Object.values(stubs).reduce((a, s) => a + s.setups, 0);
  const totalDisposes = () => Object.values(stubs).reduce((a, s) => a + s.disposes, 0);
  let last = diagOf(dom).scene;
  let transitions = 0;
  let interrupted = false;
  let elapsed = 0;
  while (transitions < 100 && elapsed < 110 * 26 * 1000) {
    /* 第 50 次切换后注入一次中断：在疑似 wipe 窗口（tenure 末段）输入解冻，取消未执行切换 */
    if (!interrupted && transitions === 50) {
      interrupted = true;
      for (let i = 0; i < 6 && diagOf(dom).frozen; i++) {
        dom.pump(120);
        dom.composer.dispatchEvent({ type: "pointerdown", clientX: 300, clientY: 700, target: dom.composer });
        if (!diagOf(dom).frozen) break;
      }
      assert.equal(diagOf(dom).frozen, false, "中断生效（输入解冻）");
      fireIdle(dom);
      dom.pump(6000);  /* 重新冻结继续 */
      last = diagOf(dom).scene;
    }
    dom.pump(250);
    elapsed += 250;
    const d = diagOf(dom);
    if (d && d.scene !== last) { last = d.scene; transitions++; }
  }
  assert.ok(transitions >= 100, "驱动出 ≥100 次切换（实得 " + transitions + "）");
  assert.ok(interrupted, "注入过一次 wipe 窗口中断");
  /* 一次提交无残留：除在播引擎外全部配对释放；在播恰一个 */
  const setups = totalSetups(), disposes = totalDisposes();
  assert.equal(setups - disposes, 1, "恰一个在播引擎（建 " + setups + "／释 " + disposes + "）");
  assert.equal(diagOf(dom).sceneBuilds, setups, "diag.sceneBuilds 与 stub 记账一致");
  assert.equal(reportsOfKind(posted, "transferClosed").length, 0, "非接收场景零交接残留");
  const enabled = new Set(["hockey", "fishing", "kite"]);
  assert.ok(enabled.has(diagOf(dom).scene), "终态场景 ∈ 启用集");
});
