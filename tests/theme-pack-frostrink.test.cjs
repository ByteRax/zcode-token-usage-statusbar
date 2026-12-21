"use strict";
/* FrostRink 主题包单元测试：schema 校验、vm 零泄漏加载、#30 试跑首帧、空闲结霜/输入瞬融、
 * onlyWhenEmpty 守卫、冰球/放风筝双场景切换、设置表单与统计清空、#33 释放守卫、dispose 零残留。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const CONTRACT = require(path.join(ROOT, "theme-contract.cjs")).zuThemeContract();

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
  const schemaSrc = assemblePackage("frostrink.schema", "1.0.1");
  const packSrc = assemblePackage("frostrink", "1.0.1");

  const schemaSb = {};
  vm.createContext(schemaSb);
  const schemaFactory = vm.runInNewContext(schemaSrc, schemaSb, { filename: "frostrink.schema@1.0.0.js" });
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
  const packFactory = vm.runInNewContext(packSrc, packSb, { filename: "frostrink@1.0.1.js" });
  assert.equal(typeof packFactory, "function");
  const packExports = {};
  packFactory((dep) => {
    if (dep === "frostrink.schema@1.0.1") return schemaExports;
    throw new Error("unknown dependency: " + dep);
  }, packExports);

  return { schema: schemaExports.schema, pkg: packExports.pkg };
}

function makeBoot(posted, overrides) {
  return Object.assign({
    instance: INSTANCE_ID,
    nonce: NONCE_ID,
    themeId: "frostrink",
    version: "1.0.1",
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
  assert.deepEqual(plain.fields.scene.values, ["hockey", "kite", "random"]);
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
    settings: { scene: "hockey", idleSeconds: 10, frostOpacity: 0.8, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true } })), true);
  assert.ok(posted.some((m) => m.type === "fault" && m.code === "init_failed"), "坏模式走 init_failed fault");

  // 正确 mount 后继续
  assert.equal(inst.handle(msg("mount", {
    layer: INSTANCE_ID, mode: "live", generation: 1, runtime: { quality: "balanced" },
    settings: { scene: "hockey", idleSeconds: 10, frostOpacity: 0.8, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true },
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
  assert.ok(posted.some((m) => m.type === "ready" && m.version === "1.0.1"));

  // mount in trial mode with panelOpen=true (#30: must still emit firstFrame!)
  assert.equal(inst.handle(msg("mount", {
    layer: INSTANCE_ID,
    mode: "trial",
    generation: 1,
    runtime: { quality: "balanced" },
    settings: { scene: "hockey", idleSeconds: 10, frostOpacity: 0.76, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true },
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
    settings: { scene: "kite", idleSeconds: 10, frostOpacity: 0.76, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true },
    runtime: { quality: "balanced" }
  })), true);
  dom.stepRaf(32);
  diag = dom.win.__raxThemeDiag();
  assert.equal(diag.scene, "kite");
  assert.equal(diag.frozen, true);

  // keydown on dock thaws immediately
  dom.dock.dispatchEvent({ type: "keydown", target: dom.textarea });
  diag = dom.win.__raxThemeDiag();
  assert.equal(diag.frozen, false, "keydown must immediately thaw");
  assert.ok(posted.some((m) => m.type === "stats" && m.delta && m.delta.thawCount === 1));

  // onlyWhenEmpty guard: non-empty textarea blocks freezing
  dom.textarea.value = "hello world";
  assert.ok(fireIdleTimers(dom, 10) >= 1, "idle timer 在场（真实闲置链）");
  assert.equal(dom.win.__raxThemeDiag().frozen, false, "onlyWhenEmpty=true must not freeze non-empty composer");

  // turning onlyWhenEmpty=false allows freezing even with text
  assert.equal(inst.handle(msg("settings", {
    settings: { scene: "random", idleSeconds: 10, frostOpacity: 0.76, blurPx: 4, onlyWhenEmpty: false, pixelScale: 2, frostCracks: true },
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
    settings: { scene: "hockey", idleSeconds: 10, frostOpacity: 0.76, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true },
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
    settings: { scene: "hockey", idleSeconds: 10, frostOpacity: 0.76, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true },
    env: { busy: false, mobile: false, panelOpen: false }
  }));
  assert.equal(fireIdleTimers(dom, 10), 0, "#33: released 层不挂 idle 定时器（机制级守卫）");
  assert.equal(dom.win.__raxThemeDiag().frozen, false, "#33: released layer must never freeze");
  inst.dispose();
});
