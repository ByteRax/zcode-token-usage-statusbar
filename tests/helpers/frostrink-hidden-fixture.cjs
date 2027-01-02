'use strict';
/* FrostRink 隐藏期零自主唤醒夹具（A02 · R2 稳定性专项，IF-R2.0 §1/§2/§4a/§5）。
 *
 * - 唯一时钟：snowfx-test-clock 的 advanceTime(ms) 是唯一推时入口（用例内串行调用、不重入）；
 *   rAF 帧只经 advanceFrame(dt) 派发——隐藏窗口内只 advanceTime，rAF 永不自发执行。
 *   clock.stats（timersRun／framesScheduled／callbacksRun）与 pendingTimers／pendingFrames
 *   就是「隐藏期唤醒」的实测口径：拨钟窗口内定时器是否到点执行、挂账是否清空，全部可查。
 * - interval 以 setTimeout 自续模拟（到点→执行→重新挂账，与真实事件循环同构），5s 轮询若
 *   隐藏期仍在挂账，必然计入 pendingTimers 与 timersRun，不可遁形（probe-before.jsonl 实测
 *   基线在 5400／10400 各触发一次，正是这条账）。
 * - DOM 形态与 tests/theme-pack-frostrink-frameload.test.cjs 的 makeFakeDom 同构（工作区
 *   root>shell>frame>timeline>dock>composer 全链、canvas 2d 桩、监听派发表），只是计时
 *   内脏全部换成测试时钟；包装载复用 theme-pack-load.cjs 的通用三包面口径（external 前缀
 *   ＋分片名序＋单文件工厂外包，与构建器 assemble_package_bytes 同序）。
 * - FROSTRINK_HIDDEN_PACK_DIR 环境变量可把分片目录指到临时副本（负向变异只在 /tmp 副本
 *   上做，工作树零残留）；schema 恒取仓库 01-config 真源。
 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const packLoad = require("./theme-pack-load.cjs");
const { createThemeTestClock } = require("./snowfx-test-clock.cjs");

const INSTANCE_ID = "a".repeat(32);
const NONCE_ID = "b".repeat(32);
const LOCK_DIGEST = "c".repeat(64);

function packDirOf(opts) {
  return (opts && opts.packDir) || process.env.FROSTRINK_HIDDEN_PACK_DIR ||
    path.join(packLoad.ROOT, "src", "theme-pack", "frostrink");
}

function entryVersionOf(dir) {
  return packLoad.packEntryVersionOfDir("frostrink", dir);
}

/* 分片拼装：external 前缀＋包目录名序（与构建器同序）；patches 只改内存源码。 */
function assemblePackage(dir, patches) {
  const version = entryVersionOf(dir);
  const chunks = [fs.readFileSync(path.join(packLoad.ROOT, "src/overlay/05-theme-external.js"), "utf8")];
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith(".js")).sort()) {
    chunks.push(fs.readFileSync(path.join(dir, name), "utf8"));
  }
  let body = chunks.join("\n");
  for (const [from, to] of patches || []) {
    if (!body.includes(from)) throw new Error("fixture patch anchor missed: " + String(from).slice(0, 60));
    body = body.replace(from, to);
  }
  const schemaKey = packLoad.packSchemaKeyOf("frostrink");
  const schemaSpec = packLoad.packSettingsSpecOf("frostrink");
  const schemaSrc = `/* raxbox-theme-pkg frostrink.schema@${schemaKey.split("@")[1]} */\n(function (__raxRequire, __raxExports) {\n"use strict";\n__raxExports.schema = ${JSON.stringify(schemaSpec)};\n})\n`;
  const packSrc = `/* raxbox-theme-pkg frostrink@${version} */\n(function (__raxRequire, __raxExports) {\n"use strict";\n${body}\n})\n`;
  return { schemaSrc, packSrc, version, schemaKey };
}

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
  return {
    calls,
    clearRect(...a) { calls.push(["clearRect", ...a]); },
    fillRect(...a) { calls.push(["fillRect", ...a]); },
    strokeRect(...a) { calls.push(["strokeRect", ...a]); },
    beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arc() {}, ellipse() {},
    stroke() { calls.push(["stroke"]); },
    fill() { calls.push(["fill"]); },
    save() {}, restore() {}, setTransform() {}, scale() {}, translate() {},
    createLinearGradient() { return grad; },
    createRadialGradient() { return grad; },
    fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1, lineCap: "butt", lineJoin: "miter"
  };
}

function makeFakeDom(clock) {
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
      id: "", className: "", textContent: "", value: "", type: "", checked: false, disabled: false,
      width: 0, height: 0, children: [], parentNode: null,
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
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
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
      querySelector(sel) { const all = this.querySelectorAll(sel); return all[0] || null; },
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
  textarea.value = "";
  textarea._rect = { left: 136, top: 656, width: 600, height: 64, right: 736, bottom: 720 };
  composer.appendChild(textarea);
  dock.appendChild(composer);
  timeline.appendChild(dock);
  wsFrame.appendChild(timeline);
  wsShell.appendChild(wsFrame);
  wsRoot.appendChild(wsShell);
  body.appendChild(wsRoot);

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

  /* interval＝setTimeout 自续（与真实事件循环同构）：到点→执行→重新挂账。
   * 自续链计入 clock.stats.timersRun／pendingTimers，隐藏期的 5s 轮询因此不可遁形。 */
  let nextIntervalId = 1;
  const intervals = new Map();
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 860,
    devicePixelRatio: 2,
    location: { href: "https://zcode.local/" },
    /* performance 用字面量对象钉在测试时钟上（不是墙钟）：test_fixture_portability 的守卫按文件认
     * `performance: {` 字面量，经变量转递（clock.performance）认不出；语义不变——同一个 clock.now。 */
    performance: { now: () => clock.performance.now(), timeOrigin: 0 },
    Date: { now: () => Date.now() },
    setTimeout: (fn, ms) => clock.setTimeout(fn, ms),
    clearTimeout: (id) => clock.clearTimeout(id),
    setInterval(fn, ms) {
      const id = nextIntervalId++;
      const entry = { fn, ms: Number(ms) || 0, clockId: null };
      intervals.set(id, entry);
      const arm = () => {
        entry.clockId = clock.setTimeout(() => {
          if (intervals.get(id) !== entry) return;
          entry.fn();
          if (intervals.get(id) === entry) arm();
        }, entry.ms);
      };
      arm();
      return id;
    },
    clearInterval(id) {
      const entry = intervals.get(id);
      if (!entry) return;
      intervals.delete(id);
      clock.clearTimeout(entry.clockId);
    },
    requestAnimationFrame: (fn) => clock.requestAnimationFrame(fn),
    cancelAnimationFrame: (id) => clock.cancelAnimationFrame(id),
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
      return { matches: q.includes("dark"), addEventListener() {}, removeEventListener() {} };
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
  doc.defaultView = win;
  return { win, doc, dock, composer, textarea };
}

/* 建一个带真包装载的隐藏期用例台。
 * opts.scene：固定场景键（默认 hockey）；opts.settings：frostRinkDefaults 覆盖；
 * opts.patches：内存源码补丁 [from,to][]；opts.packDir：分片目录覆盖（负向变异用）。 */
function createFrostRinkHiddenCase(opts) {
  opts = opts || {};
  const clock = createThemeTestClock({ frameMs: 16 });
  const dom = makeFakeDom(clock);
  const posted = [];
  const dir = packDirOf(opts);
  const { schemaSrc, packSrc, version, schemaKey } = assemblePackage(dir, opts.patches);

  const schemaSb = {};
  vm.createContext(schemaSb);
  const schemaFactory = vm.runInNewContext(schemaSrc, schemaSb, { filename: schemaKey + ".js" });
  const schemaExports = {};
  schemaFactory(() => { throw new Error("unexpected schema require"); }, schemaExports);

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
  const packFactory = vm.runInNewContext(packSrc, packSb, { filename: "frostrink@" + version + ".js" });
  const packExports = {};
  packFactory((dep) => {
    if (dep === schemaKey) return schemaExports;
    throw new Error("unknown dependency: " + dep);
  }, packExports);

  const layerEl = dom.doc.createElement("div");
  layerEl.setAttribute("data-zu-theme-instance", INSTANCE_ID);
  dom.doc.body.appendChild(layerEl);

  /* 桩场景必须在 mount 前就位：createSceneByKey 的注入点在开局与每次换场都会查询。 */
  if (opts.stubScenes) dom.win.__zuStubScenes = opts.stubScenes;

  /* 基座用 __legacySlots（playlistMode=legacy、14 槽清哨兵）＋固定场景：选场确定性，
   * 不受真源默认（weighted＋全槽）影响；opts.settings 显式键（如 order 播放列表）仍可覆盖。 */
  const settings = packLoad.frostRinkDefaults(Object.assign(
    { __legacySlots: true, scene: opts.scene || "hockey", idleSeconds: 10, frostOpacity: 0.8, blurPx: 4, onlyWhenEmpty: true, pixelScale: 2, frostCracks: true },
    opts.settings || {}
  ));

  const inst = packExports.pkg.activate({
    instance: INSTANCE_ID,
    nonce: NONCE_ID,
    themeId: "frostrink",
    version,
    lang: "zh",
    lockDigest: LOCK_DIGEST,
    tokens: { scene: { z: 200 }, color: { bg: "#141820", fg: "#ebf0f8", accent: "#38bdf8" } },
    post: (msg) => posted.push(msg)
  });

  function msg(type, extra) {
    return Object.assign({ __raxTheme: NONCE_ID, dir: "host", instance: INSTANCE_ID, type }, extra || {});
  }

  inst.handle(msg("hello", { hostApi: 1 }));
  inst.handle(msg("mount", {
    layer: INSTANCE_ID, mode: "live", generation: 1, runtime: { quality: "adaptive" },
    settings, env: { busy: false, mobile: false, panelOpen: false }
  }));

  function diag() { return dom.win.__raxThemeDiag[INSTANCE_ID] ? dom.win.__raxThemeDiag[INSTANCE_ID]() : dom.win.__raxThemeDiag(); }

  /* 前台出帧泵：advanceFrame 是 rAF 的唯一派发入口，到点定时器在每帧起点先执行。 */
  function pumpFrames(ms, step) {
    let left = ms;
    const dt = step || 16;
    while (left > 0) {
      const d = Math.min(dt, left);
      clock.advanceFrame(d);
      left -= d;
    }
  }

  function goToHidden() {
    dom.doc.visibilityState = "hidden";
    dom.doc.hidden = true;
    dom.doc.dispatchEvent({ type: "visibilitychange" });
  }

  function goToVisible() {
    dom.doc.visibilityState = "visible";
    dom.doc.hidden = false;
    dom.doc.dispatchEvent({ type: "visibilitychange" });
  }

  /* 冻到稳态：走真实闲置链（advanceTime 到点→idle 定时器→syncScene→冻结），再出帧到 frozen。 */
  function freezeToSteady(idleSeconds) {
    const idleMs = (Number(idleSeconds) || Number(settings.idleSeconds) || 10) * 1000;
    clock.advanceTime(idleMs + 150);
    for (let i = 0; i < 400; i++) {
      clock.advanceFrame(16);
      if (diag().animPhase === "frozen") break;
    }
    pumpFrames(200);
    return diag().animPhase === "frozen" && diag().frozen === true;
  }

  /* 计数快照：诊断行 wakes＋时钟账＋场景账，供区间差分。 */
  function snapshot() {
    const row = diag();
    return {
      wakes: row.wakes ? Object.assign({}, row.wakes) : null,
      timersRun: clock.stats.timersRun,
      timersSet: clock.stats.timersSet,
      callbacksRun: clock.stats.callbacksRun,
      framesScheduled: clock.stats.framesScheduled,
      pendingTimers: clock.pendingTimers,
      pendingFrames: clock.pendingFrames,
      sceneBuilds: row.sceneBuilds,
      scene: row.scene,
      frozen: row.frozen,
      animPhase: row.animPhase,
      frames: row.frames,
      dropped: row.dropped,
      linkPosted: posted.filter((m) => m.type === "linkReport").length,
      statsPosted: posted.filter((m) => m.type === "stats").length
    };
  }

  return {
    clock, dom, posted, inst, msg, diag, settings, version,
    pumpFrames, goToHidden, goToVisible, freezeToSteady, snapshot,
    link: (kind, seq, extra) => inst.handle(msg("link", Object.assign(
      { version: 1, generation: 1, seq, source: "snowtale", kind, token: "tok-" + seq }, extra || {})))
  };
}

module.exports = { createFrostRinkHiddenCase, INSTANCE_ID, NONCE_ID };
