"use strict";
/* FrostRink 实例诊断登记（IF-v1 §3.1 v1.0.1 勘误 / W1-A05）独占测试：
 * - ready 回包在 { hostApi, version } 之外声明 caps: { diag: 1, link: 1, weather: 1 }（W2 起加 link、W4 起加 weather；不声明 ai/events）；
 * - window.__raxThemeDiags（Object.create(null)）按 instance 键登记——登记值优先是函数
 *   （与旧 themeId 键同为函数，读取时现算，frames/t 不陈旧），返回有界纯数据行
 *   { instance, themeId, version, mode, t, ...快照字段 }；同一 vm 上下文里同 themeId 的
 *   live＋trial 双实例各行独立、mode 取实例当前真实模式、每次调用 t 都是新的；
 * - 销毁只删自己的键；单入口 __raxThemeDiag 销毁时让渡给仍在运行的其它实例，
 *   全部销毁后返回零资源快照（既有「已销毁零资源快照」契约保持）。
 * 加载真包的方式与 tests/theme-pack-frostrink.test.cjs 的 assemblePackage／makeFakeDom 同构
 * （夹具按其源逐字复制，仅改实例常量、makeBoot/msg 签名与可注入时钟）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const packLoad = require("./helpers/theme-pack-load.cjs");

const INSTANCE_A = "a".repeat(32);
const INSTANCE_B = "b".repeat(32);
const NONCE_A = "c".repeat(32);
const NONCE_B = "d".repeat(32);
const LOCK_DIGEST = "c".repeat(64);

const PKG_VERSION = (fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/90-entry.js"), "utf8")
  .match(/var PKG_VERSION = "([^"]+)";/) || [])[1];
assert.ok(/^\d+\.\d+\.\d+$/.test(PKG_VERSION), "90-entry.js 必须声明 PKG_VERSION");
/* schema 依赖键也从同一入口单点解析（升版只改入口，require 面不再各存一份会过期的版本串）。 */
const SCHEMA_KEY = packLoad.packSchemaKeyOf("frostrink");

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

/* 受控时钟：包内裸 Date 的 now() 可推进（构造路径透传真实 Date，nightAurora 等不破）。 */
function makeFakeClock(startMs) {
  let now = startMs;
  const FakeDate = function (...args) { return new Date(...args); };
  FakeDate.now = () => now;
  return { Date: FakeDate, advance: (ms) => { now += ms; }, now: () => now };
}

function loadFrostRinkInVm(dom, dateOverride) {
  const schemaSrc = assemblePackage("frostrink.schema", SCHEMA_KEY.split("@")[1]);
  const packSrc = assemblePackage("frostrink", PKG_VERSION);

  const schemaSb = {};
  vm.createContext(schemaSb);
  const schemaFactory = vm.runInNewContext(schemaSrc, schemaSb, { filename: SCHEMA_KEY + ".js" });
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
    Math, Date: dateOverride || Date, Number, String, Boolean, Array, Object, Error, RegExp, JSON, parseInt, parseFloat, isFinite, isNaN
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

function makeBoot(posted, instance, nonce) {
  return {
    instance,
    nonce,
    themeId: "frostrink",
    version: PKG_VERSION,
    lang: "zh",
    lockDigest: LOCK_DIGEST,
    tokens: {
      scene: { z: 200 },
      color: { bg: "#141820", fg: "#ebf0f8", accent: "#38bdf8" }
    },
    post: (msg) => posted.push(msg)
  };
}

function msg(instance, nonce, type, extra) {
  return Object.assign({ __raxTheme: nonce, dir: "host", instance, type }, extra || {});
}

/* W4 严格键集 50 键：defaults 派生＋旧用户槽位哨兵 */
const MOUNT_SETTINGS = packLoad.frostRinkDefaults({ scene: "hockey", __legacySlots: true, idleSeconds: 10, frostOpacity: 0.8, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true });

/* 造「A=live、B=trial」双实例（同一 vm 上下文／同一 window），B 后激活＝单入口持有者。 */
function setupTwoInstances(dateOverride) {
  const dom = makeFakeDom();
  const { pkg } = loadFrostRinkInVm(dom, dateOverride);
  const postedA = [], postedB = [];
  const layerA = dom.doc.createElement("div");
  layerA.setAttribute("data-zu-theme-instance", INSTANCE_A);
  dom.doc.body.appendChild(layerA);
  const layerB = dom.doc.createElement("div");
  layerB.setAttribute("data-zu-theme-instance", INSTANCE_B);
  dom.doc.body.appendChild(layerB);
  const instA = pkg.activate(makeBoot(postedA, INSTANCE_A, NONCE_A));
  const instB = pkg.activate(makeBoot(postedB, INSTANCE_B, NONCE_B));
  const handle = (inst, instance, nonce, type, extra) => inst.handle(msg(instance, nonce, type, extra));
  assert.equal(handle(instA, INSTANCE_A, NONCE_A, "hello", { hostApi: 1 }), true);
  assert.equal(handle(instB, INSTANCE_B, NONCE_B, "hello", { hostApi: 1 }), true);
  const mount = (instance, nonce, mode) => handle(instance === INSTANCE_A ? instA : instB, instance, nonce, "mount",
    { layer: instance, mode, generation: 1, runtime: { quality: "adaptive" }, settings: MOUNT_SETTINGS, env: { busy: false, mobile: false, panelOpen: false } });
  assert.equal(mount(INSTANCE_A, NONCE_A, "live"), true);
  assert.equal(mount(INSTANCE_B, NONCE_B, "trial"), true);
  return { dom, pkg, instA, instB, postedA, postedB };
}

function assertBoundedRow(row, instance, mode) {
  assert.equal(typeof row, "object", "调用登记函数须返回纯数据行");
  assert.notEqual(row, null);
  /* vm 域字面量原型 ≠ 宿主 Object.prototype，用 JSON 往返证明是纯数据（无函数／符号键） */
  const round = JSON.parse(JSON.stringify(row));
  assert.deepEqual(Object.keys(round).sort(), Object.keys(row).sort(), "行是 JSON 可序列化纯数据");
  assert.equal(row.instance, instance);
  assert.equal(row.themeId, "frostrink");
  assert.equal(row.version, PKG_VERSION);
  assert.equal(row.mode, mode);
  assert.equal(typeof row.t, "number");
  assert.ok(Number.isFinite(row.t), "t 是有限毫秒数");
  assert.ok(Object.keys(row).length <= 32, "总键数 ≤ 32");
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === "number") assert.ok(Number.isFinite(v), `字段 ${k} 数值必须有限`);
    if (typeof v === "string") assert.ok(v.length <= 64, `字段 ${k} 字符串 ≤ 64`);
  }
}

test("ready 回包在 hostApi/version 之外声明 caps: { diag: 1, link: 1, weather: 1 }，不声明 ai/events", () => {
  const { dom, postedA, postedB } = setupTwoInstances();
  for (const posted of [postedA, postedB]) {
    const ready = posted.find((m) => m.type === "ready");
    assert.ok(ready, "hello 必须回 ready");
    assert.equal(ready.hostApi, 1, "hostApi 形状不变");
    assert.equal(ready.version, PKG_VERSION, "version 等于锁钉版本");
    assert.deepEqual(JSON.parse(JSON.stringify(ready.caps)), { diag: 1, link: 1, weather: 1 }, "caps 声明 diag:1＋link:1＋weather:1（IF-v1.1 rinkPhase/交接＋IF-v2 §I 天气消费）");
    assert.equal(Object.keys(ready.caps).length, 3, "不声明 ai/events/policy（恰 diag/link/weather 三键）");
  }
  assert.equal(typeof dom.win.__raxThemeDiag, "function", "单入口仍在");
});

test("同 vm 上下文同 themeId 的 live＋trial 双实例：instance 键登记的是函数，调用各行独立且 themeId/mode 正确", () => {
  const { dom } = setupTwoInstances();
  const reg = dom.win.__raxThemeDiags;
  assert.ok(reg, "登记表存在");
  assert.equal(Object.getPrototypeOf(reg), null, "登记表用 Object.create(null) 建");
  assert.equal(typeof reg.frostrink, "function", "旧 themeId 键继续写（单入口函数，旧消费者）");

  const fnA = reg[INSTANCE_A];
  const fnB = reg[INSTANCE_B];
  assert.equal(typeof fnA, "function", "instance 键登记值是函数（读取时现算，IF-v1 §3.1 v1.0.1）");
  assert.equal(typeof fnB, "function", "instance 键登记值是函数");
  assert.notEqual(fnA, fnB, "两实例的登记函数互为独立闭包");
  assert.equal(fnA.__zuInstance, INSTANCE_A, "instance 键归属标记正确");
  assert.equal(fnB.__zuInstance, INSTANCE_B, "instance 键归属标记正确");

  const rowA = fnA();
  const rowB = fnB();
  assertBoundedRow(rowA, INSTANCE_A, "live");
  assertBoundedRow(rowB, INSTANCE_B, "trial");
  assert.ok("tickers" in rowA && "listeners" in rowA && "animPhase" in rowA, "行带既有单入口快照字段");
  /* instance 行与 themeId 键/单入口同为现算函数：frames、t 不会陈旧 */
  assert.notEqual(rowA, rowB, "两次调用返回独立对象");
  /* 单入口＝最后激活者（B） */
  assert.equal(dom.win.__raxThemeDiag.__zuInstance, INSTANCE_B);
  assert.equal(dom.win.__raxThemeDiag().instances, 1, "单入口按持有者实例计数");
});

test("登记函数读取时现算：t 每次调用前进，mode 随 promote 从 trial 变 live", () => {
  const clock = makeFakeClock(77000);
  const { dom, instB } = setupTwoInstances(clock.Date);
  const reg = dom.win.__raxThemeDiags;
  const rowB1 = reg[INSTANCE_B]();
  assert.equal(rowB1.t, 77000, "t 取调用时刻（受控时钟起点）");
  assert.equal(rowB1.mode, "trial", "trial 模式现算正确");
  clock.advance(100);
  const rowB2 = reg[INSTANCE_B]();
  assert.equal(rowB2.t, 77100, "连续两次调用 t 前进（不再陈旧）");
  assert.notEqual(rowB1, rowB2, "每次调用返回新对象");
  assert.equal(reg[INSTANCE_A]().t, 77100, "另一实例的行同样现算");
  /* promote 后 mode 即时变 live：登记处无须重写，读取即真实模式 */
  assert.equal(instB.handle(msg(INSTANCE_B, NONCE_B, "promote", { generation: 1 })), true);
  assert.equal(reg[INSTANCE_B]().mode, "live", "mode 取实例当前真实模式");
  assert.equal(dom.win.__raxThemeDiag().mode, "live", "单入口（同一函数）同样现算");
});

test("销毁非单入口持有者：只删自己的 instance 键，别人键与单入口不动", () => {
  const { dom, instA, instB } = setupTwoInstances();
  const reg = dom.win.__raxThemeDiags;
  instA.dispose();
  assert.equal(INSTANCE_A in reg, false, "A 只删自己的 instance 键");
  assert.equal(INSTANCE_B in reg, true, "B 的键不动");
  assertBoundedRow(reg[INSTANCE_B](), INSTANCE_B, "trial");
  assert.equal(reg.frostrink.__zuInstance, INSTANCE_B, "themeId 键仍归 B");
  assert.equal(dom.win.__raxThemeDiag.__zuInstance, INSTANCE_B, "单入口不动");
  assert.equal(dom.win.__raxThemeDiag().instances, 1, "单入口仍反映存活实例");
  instB.dispose();  /* 收尾，不参与断言 */
});

test("销毁单入口持有者：instance 键删除，单入口与 themeId 键让渡给仍在运行的其它实例", () => {
  const { dom, instA, instB } = setupTwoInstances();
  const reg = dom.win.__raxThemeDiags;
  instB.dispose();
  assert.equal(INSTANCE_B in reg, false, "B 删自己的 instance 键");
  assert.equal(INSTANCE_A in reg, true, "A 的键不动");
  assertBoundedRow(reg[INSTANCE_A](), INSTANCE_A, "live");
  assert.equal(reg.frostrink.__zuInstance, INSTANCE_A, "themeId 键让渡给 A");
  assert.equal(dom.win.__raxThemeDiag.__zuInstance, INSTANCE_A, "单入口让渡给 A");
  assert.equal(dom.win.__raxThemeDiag().instances, 1, "让渡后单入口反映幸存实例");
});

test("全部销毁：登记表清空，单入口保留并返回零资源快照", () => {
  const { dom, instA, instB } = setupTwoInstances();
  const reg = dom.win.__raxThemeDiags;
  instA.dispose();
  instB.dispose();
  assert.equal(Object.keys(reg).length, 0, "登记表无残留键");
  assert.equal(INSTANCE_A in reg, false);
  assert.equal(INSTANCE_B in reg, false);
  assert.equal("frostrink" in reg, false, "无剩余实例时自己的 themeId 键删除");
  const zero = dom.win.__raxThemeDiag;
  assert.equal(typeof zero, "function", "单入口保留一个函数");
  const snap = zero();
  assert.equal(snap.instances, 0, "零实例");
  for (const k of ["tickers", "listeners", "textures", "canvases", "audioContexts"]) {
    assert.equal(snap[k], 0, `零资源快照 ${k} 归零`);
  }
});
