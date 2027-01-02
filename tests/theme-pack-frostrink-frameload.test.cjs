"use strict";
/* FrostRink 帧循环与注册表独占测试（W2-A05，02-S2 FrostRink 条 / IF-v1 §8 / 05-RINK 场景合同）：
 * - 假时钟出帧：hockey 60fps 走 rAF 自然率、fishing 20fps 走单个可取消唤醒定时器；
 *   余数保留（lastTs += interval，迟到出帧后下一次 deadline 提前）；dt 截断 0.05；
 *   落后过多不追帧（10s 空窗只补 1 帧）；同一时刻至多一个唤醒定时器；
 * - hidden 判定先短路 document.visibilityState：隐藏路径零 DOM 查询（计数桩证明不读 gate）；
 * - waiting 态无 1Hz 全量同步：轮询降为 5s 低频自愈（interval 只剩 5000ms 一支）；
 * - 注册表未知 key 隔离：registry 删项后固定场景不静默回退 hockey，只跑冰霜层并给
 *   sceneReason=unknown_scene:<id>；
 * - 时长读注册表：random 轮换里 kite 按 30s 切（旧实现 28s）；每场景 tenure ≤ 注册表时长；
 * - 场景有 resize(w,h,r) 时画布变化只重投影不重跑 setup；无 resize 的旧场景退回 setup 路径。
 * 加载真包方式与 tests/theme-pack-frostrink-diag-instance.test.cjs 同构（夹具逐字复制，差异：
 * timers 记 fireAt 供 pump 按时间轴到点；assemblePackage 支持测试内源码补丁做计数桩/注册表漂移）。
 */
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
/* schema 依赖键也从同一入口单点解析（升版只改入口，require 面不再各存一份会过期的版本串）。 */
const SCHEMA_KEY = packLoad.packSchemaKeyOf("frostrink");

/* ---- 测试内源码补丁（只改内存里的包源，生产文件零改动）----
 * 锚点只落在宿主自己的文件（20-scene-host.js 单一分发点 createSceneByKey、
 * 17-scene-registry.js 注册表行），不再锚 11–16 场景文件的导出行（A06 改场景导出即断）。
 * 需要带钩子/带 resize/无 resize 的场景时经 window.__zuStubScenes 注入桩场景。 */
const CREATE_ANCHOR = "function createSceneByKey(key) {";
const CREATE_PATCHED = 'function createSceneByKey(key) { if (typeof window !== "undefined" && window.__zuStubScenes && window.__zuStubScenes[key]) return window.__zuStubScenes[key];';
/* 注册表漂移：registry 把 penguins 改名 penguin-x，settings.scene=penguins（config 枚举仍合法）
 * 变成注册表未知 key——宿主必须隔离而不是回退 hockey。 */
const REGISTRY_DRIFT_ANCHOR = '{ id: "penguins", nameZh: "企鹅", nameEn: "Penguins", seconds: 28, fps: 30, factory: "penguins", action: "lead-jump", actionZh: "领跳", actionEn: "Lead jump" }';
const REGISTRY_DRIFT_PATCHED = '{ id: "penguin-x", nameZh: "企鹅", nameEn: "Penguins", seconds: 28, fps: 30, factory: "penguins" }';

/* 桩场景：满足宿主场景合同的最小对象；带 resize／无 resize／带 dispose 记账按需构造。 */
function makeStubScene(name, extra) {
  const stub = {
    name,
    hiDpi: true,
    setups: 0,
    resizes: 0,
    disposes: 0,
    resizeArgs: [],
    setup(w, h, r) { this.setups++; this.lastSetup = [w, h, r]; },
    resize(w, h, r) { this.resizes++; this.resizeArgs.push([w, h, r]); },
    dispose() { this.disposes++; },
    step() {},
    render() {},
    actorCount() { return 3; }
  };
  const out = Object.assign(stub, extra || {});
  if (extra && extra.noResize) delete out.resize;
  return out;
}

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
        if (child) child.parentNode = null;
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

  /* 画布资源台账（与 tests/helpers/snowfx-resource-ledger.cjs 同口径）：createElement('canvas') 计
   * created 并入活跃集，remove() 首次调用移出并计 removed（幂等，重复 remove 不重复计数）。
   * live＝创建后从未 remove 的画布数——08 硬门「销毁后残留活动资源为零」的钉就钉在它上。 */
  const canvasLive = new Set();
  let canvasCreatedCount = 0;
  let canvasRemovedCount = 0;
  const ledger = {
    canvases: {
      get created() { return canvasCreatedCount; },
      get removed() { return canvasRemovedCount; },
      get live() { return canvasLive.size; }
    }
  };

  const doc = {
    documentElement: html,
    head,
    body,
    visibilityState: "visible",
    hidden: false,
    activeElement: body,
    createElement: (tag) => {
      const el = makeEl(tag);
      if (String(tag).toLowerCase() === "canvas") {
        canvasCreatedCount++;
        canvasLive.add(el);
        const origRemove = el.remove;
        el.remove = function () {
          if (canvasLive.delete(el)) canvasRemovedCount++;
          return origRemove.call(this);
        };
      }
      return el;
    },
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

  /* 按时间轴推进：rAF 每步派发，单次定时器到 fireAt 才触发，interval 触发后顺延。 */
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

  /* 当前挂账的「帧唤醒」定时器（低频档下一帧）：非 interval 且 ms < 1000 的单次定时器。 */
  function wakeTimers() {
    return [...timers.entries()].filter(([, t]) => !t.interval && t.ms < 1000);
  }

  return { win, doc, dock, composer, textarea, stepRaf, pump, wakeTimers, advanceNow: (ms) => { now += ms; }, now: () => now, timers, rafs, listeners, ledger };
}

function assemblePackage(pkgId, version, patches) {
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
  let body = chunks.join("\n").replace(/^var PKG_VERSION = "[^"]+";$/m, `var PKG_VERSION = "${version}";`);
  for (const [from, to] of patches || []) {
    assert.ok(body.includes(from), "测试源码补丁锚点必须命中: " + from.slice(0, 60));
    body = body.replace(from, to);
  }
  return `/* raxbox-theme-pkg ${pkgId}@${version} */\n(function (__raxRequire, __raxExports) {\n"use strict";\n${body}\n})\n`;
}

function loadFrostRinkInVm(dom, patches) {
  const schemaSrc = assemblePackage("frostrink.schema", SCHEMA_KEY.split("@")[1]);
  const packSrc = assemblePackage("frostrink", PKG_VERSION, patches);

  const schemaSb = {};
  vm.createContext(schemaSb);
  const schemaFactory = vm.runInNewContext(schemaSrc, schemaSb, { filename: SCHEMA_KEY + ".js" });
  assert.equal(typeof schemaFactory, "function");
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
    if (dep === SCHEMA_KEY) return schemaExports;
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

/* W4 严格键集 50 键：defaults 派生＋旧用户槽位哨兵（legacy 行为不变，用例原意保留） */
const SETTINGS = (scene) => packLoad.frostRinkDefaults({ scene, __legacySlots: true, idleSeconds: 10, frostOpacity: 0.8, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true });

function fireIdleTimers(dom, idleSeconds) {
  dom.advanceNow((Number(idleSeconds) || 10) * 1000 + 100);
  let fired = 0;
  for (const [id, t] of [...dom.timers]) {
    if (!t.interval && t.ms >= 1000) { dom.timers.delete(id); t.fn(); fired++; }
  }
  return fired;
}

function firePollTick(dom) {
  let fired = 0;
  for (const [id, t] of [...dom.timers]) {
    if (t.interval) { t.fn(); fired++; }
  }
  return fired;
}

function makeInstance(dom, posted, patches, scene) {
  const layerEl = dom.doc.createElement("div");
  layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
  dom.doc.body.appendChild(layerEl);
  const { pkg } = loadFrostRinkInVm(dom, patches);
  const inst = pkg.activate(makeBoot(posted));
  assert.equal(inst.handle(msg("hello", { hostApi: 1 })), true);
  assert.equal(inst.handle(msg("mount", {
    layer: INSTANCE_ID, mode: "live", generation: 1, runtime: { quality: "adaptive" },
    settings: SETTINGS(scene), env: { busy: false, mobile: false, panelOpen: false }
  })), true);
  return inst;
}

/* 冻到稳态（freezing 走 16ms rAF 档，5.5s 结冰完成后进入场景 fps 档）。 */
function freezeToSteady(dom) {
  assert.ok(fireIdleTimers(dom, 10) >= 1, "idle 定时器在场（真实闲置链）");
  dom.pump(5800);
  assert.equal(dom.win.__raxThemeDiag().frozen, true);
  assert.equal(dom.win.__raxThemeDiag().animPhase, "frozen");
}

test("假时钟：hockey 60fps 走 rAF 无唤醒定时器；fishing 20fps 走单个可取消唤醒定时器且余数保留", () => {
  const dom = makeFakeDom();
  const posted = [];
  const inst = makeInstance(dom, posted, null, "hockey");
  freezeToSteady(dom);
  assert.equal(dom.wakeTimers().length, 0, "60fps 档不挂唤醒定时器（rAF 自然率）");
  const frames0 = dom.win.__raxThemeDiag().frames;

  /* 切 fishing（20fps→50ms 间隔）：下一帧起 rAF 档切换为单定时器档 */
  assert.equal(inst.handle(msg("settings", { settings: SETTINGS("fishing"), runtime: { quality: "adaptive" } })), true);
  dom.stepRaf(16);  /* 该帧 elapsed<50 → 只重排程，不画帧 */
  assert.equal(dom.wakeTimers().length, 1, "低频档恰有一个唤醒定时器");
  const framesAfterSwitch = dom.win.__raxThemeDiag().frames;
  assert.equal(framesAfterSwitch, frames0 + 1, "切换帧本身照画");

  /* 1000ms 出帧数 ≈ 20fps（粒度 16ms，允许 ±3）：上限生效，不再 60fps */
  const f0 = dom.win.__raxThemeDiag().frames;
  dom.pump(1000);
  const frames1s = dom.win.__raxThemeDiag().frames - f0;
  assert.ok(frames1s >= 17 && frames1s <= 23, "fishing 1s 出帧 " + frames1s + " ∈ [17,23]（20fps 上限）");

  /* 余数保留：每次出帧 lastTs += 50（而非 = ts），定时器迟到 δ 时下一支 deadline 为 50-δ<50。
   * 16ms 泵步长下 δ 按 50 mod 16 相位轮转（偶有恰为 50 的相位），取样取最小值判定。 */
  let minDelay = Infinity;
  for (let i = 0; i < 12; i++) {
    dom.pump(60);
    const wakes = dom.wakeTimers();
    assert.equal(wakes.length, 1, "任意时刻至多一支唤醒定时器");
    minDelay = Math.min(minDelay, wakes[0][1].ms);
  }
  assert.ok(minDelay < 50, "迟到出帧后下一支 deadline 提前（余数保留），12 次采样最小 " + minDelay + "ms < 50ms");

  inst.dispose();
});

test("dt 截断与恢复不追帧：10s 空窗首帧重置基准，逐帧 dt ≤ 0.051s，无追帧爆发", () => {
  const dom = makeFakeDom();
  const posted = [];
  const inst = makeInstance(dom, posted, null, "random");
  freezeToSteady(dom);
  const e0 = dom.win.__raxThemeDiag().sceneElapsed;
  const f0 = dom.win.__raxThemeDiag().frames;

  dom.advanceNow(10000);  /* 后台限流式空窗：不出帧不定时器 */
  firePollTick(dom);      /* 自愈拍触发 syncScene（frozen 稳态循环仍在，基准未动） */

  dom.pump(1);            /* 空窗后第一帧：落后过多 → 重置基准，不追帧 */
  let diag = dom.win.__raxThemeDiag();
  assert.ok(diag.frames - f0 <= 2, "10s 空窗首拍只补 " + (diag.frames - f0) + " 帧");
  let delta1 = diag.sceneElapsed - e0;
  assert.ok(delta1 <= 0.051, "首帧 dt 截断：sceneElapsed 增量 " + delta1.toFixed(4) + " ≤ 0.051s");

  dom.pump(1);
  diag = dom.win.__raxThemeDiag();
  assert.ok(diag.sceneElapsed - e0 - delta1 <= 0.051, "第二帧单帧 dt 同样 ≤ 0.051s（无追帧连发）");

  dom.pump(100);
  diag = dom.win.__raxThemeDiag();
  const total = diag.sceneElapsed - e0;
  assert.ok(total <= 0.22, "空窗后 101ms 总增量 " + total.toFixed(3) + "s ≤ 0.22s（10s 空窗不折算进场景时间）");
  assert.ok(diag.frozen, "空窗恢复后仍在冻结稳态");
  inst.dispose();
});

test("hidden 判定先短路 document.visibilityState：隐藏路径零 DOM 查询（不读 gate），轮询一并撤账，恢复后恢复读", () => {
  const dom = makeFakeDom();
  const posted = [];
  let qsaCalls = 0;
  const origQsa = dom.doc.querySelectorAll;
  dom.doc.querySelectorAll = (sel) => { qsaCalls++; return origQsa(sel); };
  const inst = makeInstance(dom, posted, null, "hockey");
  freezeToSteady(dom);
  dom.pump(300);

  qsaCalls = 0;
  dom.doc.visibilityState = "hidden";
  dom.doc.dispatchEvent({ type: "visibilitychange" });
  assert.equal(qsaCalls, 0, "hidden 短路：gate 与 composer 两轮 DOM 查询全部跳过");
  const diag = dom.win.__raxThemeDiag();
  assert.equal(diag.frozen, true, "hidden 保冰不解冻");
  assert.equal(diag.tickers, 0, "循环与 5s 自愈轮询全部撤账（前台/隐藏分开记账，隐藏 ticker=0）");
  assert.equal([...dom.timers.values()].filter((t) => t.interval).length, 0, "hidden 清 pollTimer（轮询与恢复监听分离）");

  /* 5s/10s 边界（4999/5000/5001 与 9999/10000/10001 模拟毫秒）：隐藏窗口零出帧、零定时器触发 */
  const framesAtHide = dom.win.__raxThemeDiag().frames;
  let hiddenMs = 0;
  for (const step of [4999, 1, 1, 4998, 1, 1]) {
    dom.pump(step);
    hiddenMs += step;
    assert.equal(dom.win.__raxThemeDiag().frames, framesAtHide, "隐藏窗口累计 " + hiddenMs + "ms 处零出帧");
    assert.equal([...dom.timers.values()].length, 0, "隐藏窗口累计 " + hiddenMs + "ms 处无挂账定时器");
  }

  dom.doc.visibilityState = "visible";
  dom.doc.dispatchEvent({ type: "visibilitychange" });
  assert.ok(qsaCalls > 0, "恢复可见后照常读 gate");
  assert.equal(dom.win.__raxThemeDiag().tickers, 2, "循环恢复（rAF ticker + 自愈 interval）");
  inst.dispose();
});

test("waiting 态无 1Hz 全量同步：轮询只剩 5000ms 低频自愈一支，到点照常工作", () => {
  const dom = makeFakeDom();
  const posted = [];
  const inst = makeInstance(dom, posted, null, "hockey");
  const intervals = [...dom.timers.values()].filter((t) => t.interval);
  assert.equal(intervals.length, 1, "waiting 态只有一个 interval");
  assert.equal(intervals[0].ms, 5000, "自愈间隔 5s（不再是 1Hz 全量扫描）");
  assert.ok(firePollTick(dom) >= 1);
  assert.equal(dom.win.__raxThemeDiag().instances, 1, "自愈拍后实例正常存活");
  assert.ok(fireIdleTimers(dom, 10) >= 1, "精确 deadline 的 idle 定时器链保持");
  assert.equal(dom.win.__raxThemeDiag().frozen, true, "到点照常冻结");
  inst.dispose();
});

test("注册表未知 key 隔离：不回退 hockey、只跑冰霜层、sceneReason=unknown_scene:<id>", () => {
  const dom = makeFakeDom();
  const posted = [];
  const inst = makeInstance(dom, posted, [[REGISTRY_DRIFT_ANCHOR, REGISTRY_DRIFT_PATCHED]], "penguins");
  assert.equal(dom.win.__raxThemeDiag().scene, "penguins", "scene 保留请求项（不静默改名）");
  assert.equal(dom.win.__raxThemeDiag().sceneReason, "unknown_scene:penguins", "降级原因进诊断");
  assert.ok(posted.some((m) => m.type === "firstFrame"), "只跑冰霜层也必须出首帧");
  assert.ok(dom.win.__raxThemeDiag().frames > 0, "冰霜层照画");

  assert.ok(fireIdleTimers(dom, 10) >= 1);
  dom.pump(5800);
  const diag = dom.win.__raxThemeDiag();
  assert.equal(diag.frozen, true, "隔离态照常冻结");
  assert.equal(diag.scene, "penguins", "稳态仍是被隔离的请求项");
  assert.equal(diag.sceneReason, "unknown_scene:penguins", "不回退 hockey（回退则 scene=hockey 且 reason 空）");
  assert.ok(diag.frames > 10, "隔离态稳态帧持续推进");
  inst.dispose();
});

/* 注册表时长钉：把全部场景时长钉成 30s（锚在 17-scene-registry.js，本租约独占文件）——
 * 轮换测试从此确定性：任一场景的 tenure 都必须顶到 30s（旧内联实现 28s 会提前切）。 */
const REG_SECONDS_ANCHORS = [
  ['{ id: "hockey", nameZh: "冰球", nameEn: "Hockey", seconds: 28,', '{ id: "hockey", nameZh: "冰球", nameEn: "Hockey", seconds: 30,'],
  ['{ id: "fishing", nameZh: "冰钓", nameEn: "Ice Fishing", seconds: 34,', '{ id: "fishing", nameZh: "冰钓", nameEn: "Ice Fishing", seconds: 30,'],
  ['{ id: "kite", nameZh: "风筝", nameEn: "Kite", seconds: 30,', '{ id: "kite", nameZh: "风筝", nameEn: "Kite", seconds: 30,'],
  ['{ id: "skating", nameZh: "滑冰", nameEn: "Skating", seconds: 30,', '{ id: "skating", nameZh: "滑冰", nameEn: "Skating", seconds: 30,'],
  ['{ id: "curling", nameZh: "冰壶", nameEn: "Curling", seconds: 32,', '{ id: "curling", nameZh: "冰壶", nameEn: "Curling", seconds: 30,'],
  ['{ id: "penguins", nameZh: "企鹅", nameEn: "Penguins", seconds: 28,', '{ id: "penguins", nameZh: "企鹅", nameEn: "Penguins", seconds: 30,']
];

test("时长读注册表：random 轮换按注册时长切换（全场景钉 30s，tenure 顶满 30，非旧实现 28s）", () => {
  const dom = makeFakeDom();
  const posted = [];
  const inst = makeInstance(dom, posted, REG_SECONDS_ANCHORS, "random");
  freezeToSteady(dom);
  const maxSeen = {};
  let crossed = null;
  let switches = 0;
  let prev = dom.win.__raxThemeDiag().scene;
  /* 每隔 ≤400ms 读一次 diag，记录各场景 tenure 的最大 sceneElapsed；任一场顶到 ≥29.5 记 crossed，
   * 之后继续泵到该场真正被切走（wipe 中点换厂在 700ms 过渡的后半程才换标签）。 */
  for (let i = 0; i < 200 && !(crossed !== null && switches >= 1); i++) {
    dom.pump(400);
    const diag = dom.win.__raxThemeDiag();
    if (diag.scene !== prev) { switches++; prev = diag.scene; }
    maxSeen[diag.scene] = Math.max(maxSeen[diag.scene] || 0, diag.sceneElapsed);
    if (crossed === null && (maxSeen[diag.scene] || 0) >= 29.5) crossed = { scene: diag.scene, max: maxSeen[diag.scene] };
  }
  assert.ok(crossed !== null, "有场景 tenure 顶到 29.5s+（tenure 采样 " + JSON.stringify(maxSeen) + "）");
  assert.ok(switches >= 1, "至少发生一次轮换切场");
  assert.ok(crossed.max <= 30.6, crossed.scene + " tenure max " + crossed.max.toFixed(2) + " ≤ 30.6s（注册 30s 截止，不超时）");
  inst.dispose();
});

test("场景有 resize 时画布变化只重投影不重跑 setup；无 resize 的旧场景退回 setup 路径", () => {
  const dom = makeFakeDom();
  const posted = [];
  const hk = makeStubScene("hockey");  /* 桩带 resize：记账 setups/resizes/resizeArgs */
  dom.win.__zuStubScenes = { hockey: hk };
  const inst = makeInstance(dom, posted, [[CREATE_ANCHOR, CREATE_PATCHED]], "hockey");
  freezeToSteady(dom);
  dom.pump(300);
  assert.equal(hk.setups, 1, "开局恰好一次 setup");
  assert.equal(dom.win.__raxThemeDiag().sceneBuilds, 1);

  /* 画布尺寸变化（composer rect 变宽）→ invalidate 驱动 syncScene → 尺寸变化走 resize */
  const oldRight = dom.composer._rect.right;
  dom.composer._rect = { left: 120, top: 640, width: 700, height: 110, right: 820, bottom: 750 };
  assert.notEqual(dom.composer._rect.right, oldRight);
  assert.equal(inst.handle(msg("invalidate")), true);
  dom.pump(100);
  assert.deepEqual(hk.resizeArgs, [[700, 110, 18]], "resize(w,h,r) 只重投影");
  assert.equal(hk.setups, 1, "有 resize 的场景不重跑 setup（不重置计时）");
  assert.equal(dom.win.__raxThemeDiag().sceneBuilds, 1, "引擎不重建");

  /* 无 resize 的旧场景对象（桩显式去掉 resize）：同路径退回 setup（兼容旧行为） */
  const dom2 = makeFakeDom();
  const posted2 = [];
  const pLegacy = makeStubScene("penguins", { noResize: true });
  dom2.win.__zuStubScenes = { penguins: pLegacy };
  const inst2 = makeInstance(dom2, posted2, [[CREATE_ANCHOR, CREATE_PATCHED]], "penguins");
  freezeToSteady(dom2);
  dom2.pump(300);
  assert.equal(pLegacy.setups, 1);
  dom2.composer._rect = { left: 120, top: 640, width: 700, height: 110, right: 820, bottom: 750 };
  assert.equal(inst2.handle(msg("invalidate")), true);
  dom2.pump(100);
  assert.equal(pLegacy.setups, 2, "旧场景对象无 resize：退回现有 setup 路径");
  assert.equal(dom2.win.__raxThemeDiag().sceneBuilds, 1, "兼容路径同样不重建引擎");
  inst2.dispose();
  inst.dispose();
});

test("切场三路径旧场景 dispose 恰好一次（settings 换场／wipe 中点换厂／实例销毁）", () => {
  /* 路径一：settings 换场（hockey→penguins）→ ensureSceneEngine 换 key 弃旧引擎 */
  const dom = makeFakeDom();
  const posted = [];
  const hk = makeStubScene("hockey");
  const pg = makeStubScene("penguins");
  dom.win.__zuStubScenes = { hockey: hk, penguins: pg };
  const inst = makeInstance(dom, posted, [[CREATE_ANCHOR, CREATE_PATCHED]], "hockey");
  freezeToSteady(dom);
  dom.pump(300);
  assert.equal(hk.disposes, 0, "冻结稳态中不弃引擎");
  assert.equal(inst.handle(msg("settings", { settings: SETTINGS("penguins"), runtime: { quality: "adaptive" } })), true);
  dom.stepRaf(16);
  assert.equal(hk.disposes, 1, "settings 换场：旧场景 dispose 恰好一次");
  assert.equal(pg.setups, 1, "新场进场 setup 一次");
  inst.dispose();
  assert.equal(hk.disposes, 1, "实例销毁不重复 dispose 已弃引擎");
  assert.equal(pg.disposes, 1, "实例销毁：在场场景 dispose 恰好一次");

  /* 路径二：wipe 中点换厂（random 轮换；注册表时长钉 30s → 首次切场 ~36s 内必现）→ 旧厂 dispose 恰一次 */
  const dom2 = makeFakeDom();
  const posted2 = [];
  const stubs2 = {};
  for (const id of ["hockey", "fishing", "kite", "skating", "curling", "penguins"]) stubs2[id] = makeStubScene(id);
  dom2.win.__zuStubScenes = stubs2;
  const inst2 = makeInstance(dom2, posted2, [[CREATE_ANCHOR, CREATE_PATCHED], ...REG_SECONDS_ANCHORS], "random");
  const mountScene = dom2.win.__raxThemeDiag().scene;  /* mount 挑中的首场（wipe 可能合法重进，setups 累计会 +1） */
  freezeToSteady(dom2);
  const firstScene = dom2.win.__raxThemeDiag().scene;
  const baseDisposes = {}, baseSetups = {};
  for (const id of Object.keys(stubs2)) {
    baseDisposes[id] = stubs2[id].disposes;
    baseSetups[id] = stubs2[id].setups;  /* 冻结期基线（含 mount 与 mount→freeze 换场的账） */
  }
  let wiped = false;
  let switchLog = "";
  let prev = firstScene;
  for (let i = 0; i < 120 && !wiped; i++) {
    dom2.pump(400);
    const s = dom2.win.__raxThemeDiag().scene;
    if (s !== prev) { switchLog += prev + "->" + s + " "; prev = s; }
    wiped = s !== firstScene;
  }
  assert.ok(wiped, "random 轮换在预算内发生 wipe 切场（" + switchLog + "）");
  const delta = {}, setupsDelta = {};
  for (const id of Object.keys(stubs2)) {
    delta[id] = stubs2[id].disposes - baseDisposes[id];
    setupsDelta[id] = stubs2[id].setups - baseSetups[id];
  }
  const dbg = dom2.win.__raxThemeDiag();
  const diagDump = "切场 " + switchLog + " mount=" + mountScene + " 现场scene=" + dbg.scene + " anim=" + dbg.animPhase + " frozen=" + dbg.frozen + " builds=" + dbg.sceneBuilds + " elapsed=" + dbg.sceneElapsed.toFixed(2);
  assert.equal(delta[firstScene], 1, "被换下的 " + firstScene + " dispose 恰一次（dispose差值 " + JSON.stringify(delta) + " " + diagDump + "）");
  for (const id of Object.keys(delta)) {
    if (id !== firstScene) assert.equal(delta[id], 0, id + " 未被换下不 dispose（差值 " + JSON.stringify(delta) + "）");
  }
  /* 新场（wipe 进场）setup 恰一次——按基线差值记账：桩对象按 key 复用，wipe 合法重进 mount
   * 首选场景时累计 setups 本就是 2（历史局＋本局），累计断言会以 ~1/5 概率误报（W3 已证）。
   * 若宿主真有双重建局竞态，差值会 ≥2 依旧红。 */
  const newScene = dom2.win.__raxThemeDiag().scene;
  assert.equal(setupsDelta[newScene], 1, "新场 " + newScene + " setup 恰一次（setup差值 " + JSON.stringify(setupsDelta) + " " + diagDump + "）");
  const beforeInstanceDispose = Object.values(stubs2).reduce((sum, s) => sum + s.disposes, 0);
  inst2.dispose();
  const afterDispose = Object.values(stubs2).reduce((sum, s) => sum + s.disposes, 0);
  assert.equal(afterDispose - beforeInstanceDispose, 1, "实例销毁只补当前场一次（旧场不重复）");

  /* 路径三：同场 reseed（新冻结周期换种）也弃旧局引擎——dispose 一次、同场不报 transferClosed */
  const dom3 = makeFakeDom();
  const posted3 = [];
  const hk3 = makeStubScene("hockey");
  dom3.win.__zuStubScenes = { hockey: hk3 };
  const inst3 = makeInstance(dom3, posted3, [[CREATE_ANCHOR, CREATE_PATCHED]], "hockey");
  freezeToSteady(dom3);
  dom3.composer.dispatchEvent({ type: "keydown", target: dom3.textarea });
  dom3.pump(1000);  /* 解冻完成回 waiting */
  assert.ok(fireIdleTimers(dom3, 10) >= 1);  /* 新冻结周期：freezeCycles>0 → reseed 弃旧局 */
  dom3.pump(100);
  assert.equal(hk3.disposes, 1, "reseed 换种：旧局场景 dispose 恰好一次");
  assert.equal(hk3.setups, 2, "同场新局重建引擎 setup 两次");
  inst3.dispose();
});

/* W4-A05-r4 画布硬门钉（08「销毁后残留活动资源为零」）：实例从创建到销毁经 createElement('canvas')
 * 领走的每一块画布（冰霜/场景两层、位移图与冰面缓存、体素引擎离屏/atlas/sprite/scratch）在
 * dispose 后都必须已 remove——台账 live 归零，且 created>0 证明夹具真的记到了账。 */
test("dispose 后画布资源台账归零：ledger.canvases.live 为 0（创建过的每块画布都已 remove）", () => {
  const dom = makeFakeDom();
  const posted = [];
  const inst = makeInstance(dom, posted, null, "hockey");
  freezeToSteady(dom);
  dom.pump(300);
  assert.ok(dom.ledger.canvases.created > 0, "夹具台账记到实例创建的画布（created=" + dom.ledger.canvases.created + "）");
  inst.dispose();
  assert.equal(dom.ledger.canvases.live, 0, "dispose 后 ledger.canvases.live 为 0（无残留画布，实际 " + dom.ledger.canvases.live + "）");
});
