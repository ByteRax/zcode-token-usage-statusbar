"use strict";
/* FrostRink 冬日联动独占测试（W2-A05，IF-v1.1 §B）：
 * - ready 在 caps 里新增声明 link:1（diag:1 保留）；
 * - rinkPhase 边沿上报：waiting→freezing→frozen→thawing→waiting 四个翻转各发一次
 *   linkReport {version:1, generation, seq, kind:"rinkPhase", phase}，seq 按实例单调，
 *   trial 不发，解冻回 waiting，无每帧进度多发；
 * - buddyTransfer 接收方：场景对象有 transferPoint 钩子（A06 已在 penguins 实现；测试以
 *   __zuStubScenes 桩场景注入，确定性控制落点时序）才发 transferReady（每次场景激活一次）；
 *   切场／解冻边沿／dispose 发 transferClosed；transferPrepare→prepareStandIn+
 *   transferPrepared、transferCommit→showStandIn、transferAbort→releaseStandIn，
 *   同一时刻替身 ≤1、token 幂等；无钩子场景不发 Ready；link 载荷精确键集（含同数异名）／
 *   旧代／seq 倒退／trial 一律丢弃计数。
 * 加载真包方式与 tests/theme-pack-frostrink-diag-instance.test.cjs 同构（夹具按其源逐字
 * 复制，差异：① timers 记 fireAt 供 pump 按时间轴到点；② assemblePackage 支持测试内
 * 源码补丁——锚点只在宿主自己的 createSceneByKey／注册表行，生产分片零改动）。 */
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

/* ---- 测试内源码补丁（只改内存里的包源，生产文件零改动）----
 * 锚点全部落在宿主自己的单一分发点 createSceneByKey（20-scene-host.js，本租约独占文件）——
 * 不再锚 11–16 场景文件的导出行（A06 改场景导出即断）。桩场景经 window.__zuStubScenes 注入，
 * 绕过真实工厂：带钩子／无钩子／带 resize／无 resize 各按用例需要构造，原验证意图不变。 */
const CREATE_ANCHOR = "function createSceneByKey(key) {";
const CREATE_PATCHED = 'function createSceneByKey(key) { if (typeof window !== "undefined" && window.__zuStubScenes && window.__zuStubScenes[key]) return window.__zuStubScenes[key];';

/* 桩场景：满足宿主场景合同的最小对象（setup/step/render/actorCount），按需叠加钩子与记账。
 * 全部是宿主域纯对象，断言不再需要 vm 域 JSON 往返。 */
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
  return Object.assign(stub, extra || {});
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

  /* 按时间轴推进：rAF 每步派发，单次定时器到 fireAt 才触发，interval 触发后顺延。
   * 低频档（场景 fps<60）的帧由 wake 定时器到点驱动，与真实浏览器同构。 */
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

  return { win, doc, dock, composer, textarea, stepRaf, pump, advanceNow: (ms) => { now += ms; }, now: () => now, timers, rafs, listeners };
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

/* 触发真实闲置链（与既有夹具同款）：推过闲置阈值后手动到点挂账的非 interval 定时器。 */
function fireIdleTimers(dom, idleSeconds) {
  dom.advanceNow((Number(idleSeconds) || 10) * 1000 + 100);
  let fired = 0;
  for (const [id, t] of [...dom.timers]) {
    if (!t.interval && t.ms >= 1000) { dom.timers.delete(id); t.fn(); fired++; }
  }
  return fired;
}

/* 手动到点 5s 低频自愈 interval（pump 之外的显式触发）。 */
function firePollTick(dom) {
  let fired = 0;
  for (const [id, t] of [...dom.timers]) {
    if (t.interval) { t.fn(); fired++; }
  }
  return fired;
}

function linkMsg(kind, seq, extra) {
  const payload = { version: 1, generation: 1, seq, source: "snowtale", kind, token: "tok-1" };
  if (kind === "transferAbort" && payload.reason === undefined) payload.reason = "timeout";  /* IF-v1.1 §B.2：abort 帧带 reason */
  return msg("link", Object.assign(payload, extra || {}));
}

function mountLive(inst, dom, scene, posted) {
  const layerEl = dom.doc.querySelector('[data-zu-theme-instance="' + INSTANCE_ID + '"]') || dom.doc.createElement("div");
  if (!layerEl.parentNode) {
    layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
    dom.doc.body.appendChild(layerEl);
  }
  assert.equal(inst.handle(msg("hello", { hostApi: 1 })), true);
  return inst.handle(msg("mount", {
    layer: INSTANCE_ID, mode: "live", generation: 1, runtime: { quality: "adaptive" },
    settings: SETTINGS(scene), env: { busy: false, mobile: false, panelOpen: false }
  }));
}

function rinkReports(posted) {
  return posted.filter((m) => m.type === "linkReport" && m.kind === "rinkPhase");
}
function reportsOfKind(posted, kind) {
  return posted.filter((m) => m.type === "linkReport" && m.kind === kind);
}

test("ready 在 caps 里声明 link:1（保留 diag:1；rinkPhase 源方＋交接接收方的协商声明）", () => {
  const dom = makeFakeDom();
  const posted = [];
  const { pkg } = loadFrostRinkInVm(dom);
  const inst = pkg.activate(makeBoot(posted));
  assert.equal(inst.handle(msg("hello", { hostApi: 1 })), true);
  const ready = posted.find((m) => m.type === "ready");
  assert.ok(ready, "hello 必须回 ready");
  assert.deepEqual(JSON.parse(JSON.stringify(ready.caps)), { diag: 1, link: 1, weather: 1 }, "caps = { diag:1, link:1, weather:1 }（W4 §I 天气消费者）");
});

test("rinkPhase 四边沿各报一次、seq 单调、generation 取 mount、无每帧进度；解冻回 waiting", () => {
  const dom = makeFakeDom();
  const posted = [];
  const { pkg } = loadFrostRinkInVm(dom);
  const inst = pkg.activate(makeBoot(posted));
  assert.equal(mountLive(inst, dom, "hockey", posted), true);

  /* waiting→freezing：真实闲置链触发，恰好一次 */
  assert.ok(fireIdleTimers(dom, 10) >= 1, "idle 定时器在场");
  dom.stepRaf(16);
  let reps = rinkReports(posted);
  assert.deepEqual(reps.map((m) => m.phase), ["freezing"], "第一边沿 freezing 只发一次");
  assert.equal(reps[0].generation, 1, "generation 取 mount generation");
  assert.equal(reps[0].seq, 1, "seq 从 1 单调开始");
  assert.equal(Object.keys(reps[0]).length, 9, "linkReport 恰为信封 4 键＋载荷 5 键");

  /* freezing→frozen：结冰 5.5s 完成边沿；随后稳态泵帧不再多发（无每帧进度） */
  dom.pump(5800);
  reps = rinkReports(posted);
  assert.deepEqual(reps.map((m) => m.phase), ["freezing", "frozen"], "第二边沿 frozen 恰好一次");
  dom.pump(1200);
  assert.equal(rinkReports(posted).length, 2, "稳态冻结泵帧 1.2s 无进度上报");

  /* frozen→thawing：输入首事件 */
  dom.composer.dispatchEvent({ type: "keydown", target: dom.textarea });
  reps = rinkReports(posted);
  assert.deepEqual(reps.map((m) => m.phase), ["freezing", "frozen", "thawing"], "第三边沿 thawing 恰好一次");

  /* thawing→waiting：解冻结束边沿（随后的再冻结至少 9s 之后，不进本窗口） */
  dom.pump(1000);
  reps = rinkReports(posted);
  assert.deepEqual(reps.map((m) => m.phase), ["freezing", "frozen", "thawing", "waiting"], "第四边沿 waiting 恰好一次");
  const seqs = reps.map((m) => m.seq);
  for (let i = 1; i < seqs.length; i++) assert.ok(seqs[i] > seqs[i - 1], "seq 严格单调递增");
  for (const m of reps) {
    assert.equal(m.version, 1, "version 恒 1");
    assert.ok(["waiting", "freezing", "frozen", "thawing"].includes(m.phase), "phase 在枚举内");
  }
  inst.dispose();
});

test("中途禁用也走到 waiting：gate 拉起（covered）即刻解冻直接报 waiting", () => {
  const dom = makeFakeDom();
  const posted = [];
  const { pkg } = loadFrostRinkInVm(dom);
  const inst = pkg.activate(makeBoot(posted));
  assert.equal(mountLive(inst, dom, "hockey", posted), true);
  assert.ok(fireIdleTimers(dom, 10) >= 1);
  dom.pump(5800);  /* 冻到 frozen */
  assert.deepEqual(rinkReports(posted).map((m) => m.phase), ["freezing", "frozen"]);
  assert.equal(inst.handle(msg("suspend")), true, "Core 挂起＝中途禁用");
  assert.deepEqual(rinkReports(posted).map((m) => m.phase), ["freezing", "frozen", "waiting"], "即时解冻一步到 waiting");
  inst.dispose();
});

test("trial 实例不发 rinkPhase；promote 转 live 后才开始发", () => {
  const dom = makeFakeDom();
  const posted = [];
  const { pkg } = loadFrostRinkInVm(dom);
  const inst = pkg.activate(makeBoot(posted));
  const layerEl = dom.doc.createElement("div");
  layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
  dom.doc.body.appendChild(layerEl);
  assert.equal(inst.handle(msg("hello", { hostApi: 1 })), true);
  assert.equal(inst.handle(msg("mount", {
    layer: INSTANCE_ID, mode: "trial", generation: 1, runtime: { quality: "adaptive" },
    settings: SETTINGS("hockey"), env: { busy: false, mobile: false, panelOpen: false }
  })), true);
  dom.pump(3000);
  assert.equal(rinkReports(posted).length, 0, "trial 全程零 linkReport");
  assert.equal(inst.handle(msg("promote", { generation: 1 })), true);
  assert.equal(rinkReports(posted).length, 0, "promote 本身不产生 phase 上报（回到 waiting 不变即不发）");
  assert.ok(fireIdleTimers(dom, 10) >= 1);
  dom.stepRaf(16);
  assert.deepEqual(rinkReports(posted).map((m) => m.phase), ["freezing"], "转 live 后第一边沿才开始发");
  inst.dispose();
});

test("交接接收方：transferReady 每次场景激活一次；Prepare/Commit/Abort 各调对应钩子且 token 幂等", () => {
  const dom = makeFakeDom();
  const posted = [];
  const pg = makeStubScene("penguins", {
    tpCalls: 0,
    noPoint: false,
    prepared: [], shown: [], released: [],
    transferPoint() { this.tpCalls++; return this.noPoint ? null : { x: 10, y: 10, phase: "chase", round: 0 }; },
    prepareStandIn(token) { this.prepared.push(token); return true; },
    showStandIn(token) { this.shown.push(token); return true; },
    releaseStandIn(token) { this.released.push(token); return true; }
  });
  dom.win.__zuStubScenes = { penguins: pg };
  const { pkg } = loadFrostRinkInVm(dom, [[CREATE_ANCHOR, CREATE_PATCHED]]);
  const inst = pkg.activate(makeBoot(posted));
  assert.equal(mountLive(inst, dom, "penguins", posted), true);

  /* 冻结到稳态后，低频自愈拍查一次落点 → transferReady 恰好一次 */
  assert.ok(fireIdleTimers(dom, 10) >= 1);
  dom.pump(5800);
  firePollTick(dom);
  let ready = reportsOfKind(posted, "transferReady");
  assert.equal(ready.length, 1, "transferReady 恰好一次");
  assert.equal(ready[0].scene, "penguins", "scene 取活跃场景 id");
  firePollTick(dom);
  dom.pump(1000);
  firePollTick(dom);
  assert.equal(reportsOfKind(posted, "transferReady").length, 1, "稳态内不重复发 Ready");
  assert.ok(pg.tpCalls >= 1 && pg.tpCalls <= 3, "transferPoint 只在激活/自愈检查时被调，非每帧");

  /* transferPrepare → prepareStandIn 钩子 + transferPrepared 回执；同 token 重复 prepare 幂等（不重复调钩子） */
  assert.equal(inst.handle(linkMsg("transferPrepare", 1)), true);
  assert.deepEqual(pg.prepared, ["tok-1"], "prepareStandIn 收到 token");
  assert.deepEqual(reportsOfKind(posted, "transferPrepared").map((m) => m.token), ["tok-1"], "回执 transferPrepared");
  assert.equal(inst.handle(linkMsg("transferPrepare", 2)), true);
  assert.deepEqual(pg.prepared, ["tok-1"], "同 token 幂等：钩子不再调");
  assert.deepEqual(reportsOfKind(posted, "transferPrepared").map((m) => m.token), ["tok-1", "tok-1"], "幂等补回执");

  /* transferCommit → showStandIn；abort 后 commit 被忽略 */
  assert.equal(inst.handle(linkMsg("transferCommit", 3)), true);
  assert.deepEqual(pg.shown, ["tok-1"], "showStandIn 收到 token");
  assert.equal(inst.handle(linkMsg("transferAbort", 4)), true);
  assert.deepEqual(pg.released, ["tok-1"], "releaseStandIn 收到 token");
  assert.equal(inst.handle(linkMsg("transferCommit", 5)), true);
  assert.deepEqual(pg.shown, ["tok-1"], "已释放的 token 再 commit 不再调钩子");
  assert.equal(inst.handle(linkMsg("transferAbort", 6)), true);
  assert.deepEqual(pg.released, ["tok-1"], "abort 幂等：重复 abort 不重复调钩子");
  inst.dispose();
});

test("切场与解冻边沿发 transferClosed；dispose 前也撤收；同一时刻替身 ≤1", () => {
  const dom = makeFakeDom();
  const posted = [];
  const pg = makeStubScene("penguins", {
    prepared: [], shown: [], released: [],
    transferPoint() { return { x: 8, y: 9, phase: "settle", round: 0 }; },
    prepareStandIn(token) { this.prepared.push(token); return true; },
    showStandIn(token) { this.shown.push(token); return true; },
    releaseStandIn(token) { this.released.push(token); return true; }
  });
  const hk = makeStubScene("hockey");
  dom.win.__zuStubScenes = { penguins: pg, hockey: hk };
  const { pkg } = loadFrostRinkInVm(dom, [[CREATE_ANCHOR, CREATE_PATCHED]]);
  const inst = pkg.activate(makeBoot(posted));
  assert.equal(mountLive(inst, dom, "penguins", posted), true);
  assert.ok(fireIdleTimers(dom, 10) >= 1);
  dom.pump(5800);
  firePollTick(dom);
  assert.equal(reportsOfKind(posted, "transferReady").length, 1);

  /* 备好替身后切场（settings 改 hockey）：先撤替身再发 transferClosed{scene:penguins} */
  assert.equal(inst.handle(linkMsg("transferPrepare", 1)), true);
  assert.deepEqual(pg.prepared, ["tok-1"]);
  assert.equal(inst.handle(msg("settings", { settings: SETTINGS("hockey"), runtime: { quality: "adaptive" } })), true);
  dom.stepRaf(16);
  assert.deepEqual(pg.released, ["tok-1"], "切场先释放替身");
  assert.deepEqual(reportsOfKind(posted, "transferClosed").map((m) => m.scene), ["penguins"], "切场发 transferClosed");

  /* 切回 penguins＝第二次场景激活：重新就绪后再次 Ready（每次激活一次） */
  assert.equal(inst.handle(msg("settings", { settings: SETTINGS("penguins"), runtime: { quality: "adaptive" } })), true);
  dom.stepRaf(16);
  firePollTick(dom);
  assert.equal(reportsOfKind(posted, "transferReady").length, 2, "第二次激活再发一次 Ready");

  /* 解冻边沿撤收 */
  assert.equal(inst.handle(linkMsg("transferPrepare", 2, { token: "tok-2" })), true);
  assert.deepEqual(pg.prepared, ["tok-1", "tok-2"], "同一时刻替身按 token 覆盖（旧替身已随切场释放）");
  dom.composer.dispatchEvent({ type: "keydown", target: dom.textarea });
  assert.deepEqual(pg.released, ["tok-1", "tok-2"], "解冻边沿先释放替身");
  assert.deepEqual(reportsOfKind(posted, "transferClosed").map((m) => m.scene), ["penguins", "penguins"], "解冻边沿发 transferClosed");
  inst.dispose();

  /* dispose 路径单独起一套：frozen 中销毁也要 Closed（在 disposed 置位前发出） */
  const dom2 = makeFakeDom();
  const posted2 = [];
  const pg2 = makeStubScene("penguins", {
    transferPoint() { return { x: 8, y: 9, phase: "settle", round: 0 }; },
    prepareStandIn() { return true; },
    showStandIn() { return true; },
    releaseStandIn() { return true; }
  });
  dom2.win.__zuStubScenes = { penguins: pg2 };
  const { pkg: pkg2 } = loadFrostRinkInVm(dom2, [[CREATE_ANCHOR, CREATE_PATCHED]]);
  const inst2 = pkg2.activate(makeBoot(posted2));
  assert.equal(mountLive(inst2, dom2, "penguins", posted2), true);
  assert.ok(fireIdleTimers(dom2, 10) >= 1);
  dom2.pump(5800);
  firePollTick(dom2);
  assert.equal(reportsOfKind(posted2, "transferReady").length, 1);
  inst2.dispose();
  assert.deepEqual(reportsOfKind(posted2, "transferClosed").map((m) => m.scene), ["penguins"], "dispose 发 transferClosed");
});

test("无 transferPoint 钩子的场景不发 Ready；link 载荷校验（键集/旧代/seq 倒退/未知 kind/trial）全部丢弃计数", () => {
  const dom = makeFakeDom();
  const posted = [];
  const { pkg } = loadFrostRinkInVm(dom);
  const inst = pkg.activate(makeBoot(posted));
  assert.equal(mountLive(inst, dom, "hockey", posted), true);
  assert.ok(fireIdleTimers(dom, 10) >= 1);
  dom.pump(5800);
  firePollTick(dom);
  dom.pump(1000);
  firePollTick(dom);
  assert.equal(reportsOfKind(posted, "transferReady").length, 0, "hockey 无钩子＝无接收点＝不发 Ready");

  const droppedBefore = dom.win.__raxThemeDiag().dropped;
  assert.equal(inst.handle(linkMsg("rinkPhase", 1)), true, "rinkPhase kind 对接收方是未知，吃掉不抛");
  assert.equal(inst.handle(linkMsg("transferPrepare", 1, { generation: 2 })), true, "旧代丢弃");
  assert.equal(inst.handle(linkMsg("transferPrepare", 9)), true, "seq 9 建立");
  assert.equal(inst.handle(linkMsg("transferPrepare", 3)), true, "seq 倒退丢弃");
  assert.equal(inst.handle(msg("link", { version: 1, generation: 1, seq: 20, source: "snowtale", kind: "transferPrepare", token: "tok-x", extra: 1 })), true, "多余键整帧丢弃");
  assert.equal(inst.handle(msg("link", { version: 1, generation: 1, seq: 30, source: "snowtale", kind: "weatherHint", token: "tok-x" })), true, "未知 kind 丢弃");
  /* F6（A10 对抗审查）：同数异名键被拒——键数恰合但键名错（tok 顶替 token、rationale 顶替 reason），整帧丢弃 */
  assert.equal(inst.handle(msg("link", { version: 1, generation: 1, seq: 40, source: "snowtale", kind: "transferPrepare", tok: "tok-x" })), true, "prepare 同数异名（tok）丢弃");
  assert.equal(inst.handle(msg("link", { version: 1, generation: 1, seq: 41, source: "snowtale", kind: "transferAbort", token: "tok-x", rationale: "timeout" })), true, "abort 同数异名（rationale）丢弃");
  const droppedAfter = dom.win.__raxThemeDiag().dropped;
  assert.equal(droppedAfter - droppedBefore, 7, "七种坏帧各计一次 dropped（含两种同数异名）");
  assert.equal(reportsOfKind(posted, "transferPrepared").length + reportsOfKind(posted, "transferReady").length, 0, "坏帧不产生任何出站联动报文");

  /* trial 实例收 link：丢弃计数 */
  const dom2 = makeFakeDom();
  const posted2 = [];
  const { pkg: pkg2 } = loadFrostRinkInVm(dom2);
  const inst2 = pkg2.activate(makeBoot(posted2));
  const layerEl = dom2.doc.createElement("div");
  layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
  dom2.doc.body.appendChild(layerEl);
  assert.equal(inst2.handle(msg("hello", { hostApi: 1 })), true);
  assert.equal(inst2.handle(msg("mount", {
    layer: INSTANCE_ID, mode: "trial", generation: 1, runtime: { quality: "adaptive" },
    settings: SETTINGS("penguins"), env: { busy: false, mobile: false, panelOpen: false }
  })), true);
  dom2.pump(200);
  const drop2 = dom2.win.__raxThemeDiag().dropped;
  assert.equal(inst2.handle(linkMsg("transferPrepare", 1)), true);
  assert.equal(dom2.win.__raxThemeDiag().dropped - drop2, 1, "trial 收 link 丢弃计数");
  assert.equal(reportsOfKind(posted2, "transferReady").length + reportsOfKind(posted2, "transferPrepared").length, 0, "trial 零出站联动报文");
  inst2.dispose();
  inst.dispose();
});
