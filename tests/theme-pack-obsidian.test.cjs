"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const PACK_DIR = path.join(ROOT, "src", "theme-pack", "obsidian");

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
    addEventListener() {},
    removeEventListener() {},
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
    addEventListener() {},
    removeEventListener() {},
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
    Map,
    Set,
    document: doc,
    window: win,
    performance: { now: () => 1000 },
    __raxRequire: (id) => {
      if (id === "obsidian.schema@1.0.0") return { schema: {} };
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
  return { ctx, doc, win, styles, docElAttrs, listeners };
}

test("obsidian settings contract covers all 4 palettes and 4 independent feature toggles", () => {
  const { ctx } = loadPackSandbox();
  const c = ctx.zuObsidianSettingsContract();
  const d = c.defaults();
  assert.equal(c.validateSettings(d), true);
  assert.deepEqual(JSON.parse(JSON.stringify(c.spec.fields.palette.values)), ["obsidian", "warm", "crystal", "alabaster"]);
  for (const key of ["enablePalette", "enableRim", "enableHorizon", "enableRipple"]) {
    assert.equal(d[key], true);
    assert.equal(c.validateSettings({ ...d, [key]: false }), true);
    assert.equal(c.validateSettings({ ...d, [key]: "yes" }), false);
  }
  assert.equal(c.validateSettings({ ...d, palette: "unknown" }), false);
  assert.equal(c.validateSettings({ ...d, ambientIntensity: 1.5 }), false);
});

test("obsidian resolves palette following host appearance or locked choice", () => {
  const { ctx } = loadPackSandbox();
  assert.equal(ctx.zuObsidianResolvePalette({ palette: "obsidian", followHostAppearance: true }, "light"), "crystal");
  assert.equal(ctx.zuObsidianResolvePalette({ palette: "warm", followHostAppearance: true }, "light"), "alabaster");
  assert.equal(ctx.zuObsidianResolvePalette({ palette: "crystal", followHostAppearance: true }, "dark"), "obsidian");
  assert.equal(ctx.zuObsidianResolvePalette({ palette: "alabaster", followHostAppearance: true }, "dark"), "warm");
  assert.equal(ctx.zuObsidianResolvePalette({ palette: "warm", followHostAppearance: false }, "light"), "warm");
});

test("obsidian host gate detects home vs chat, superellipse radii, and anchored popup exemption", () => {
  const { ctx } = loadPackSandbox();
  assert.equal(ctx.zuObsidianParseCornerExp("superellipse(2)"), 2);
  assert.equal(ctx.zuObsidianParseCornerExp("squircle"), 2);
  assert.equal(ctx.zuObsidianParseCornerExp("round"), 1);

  const radii = ctx.zuObsidianParseRadii(
    { borderTopLeftRadius: "32px", borderTopRightRadius: "32px", borderBottomRightRadius: "32px", borderBottomLeftRadius: "32px", cornerShape: "superellipse(2)" },
    600, 120
  );
  assert.equal(radii.tl, 32);
  assert.equal(radii.cornerExp, 2);

  const makeGateDoc = ({ count, hasMsgLayer, taggedHidden, popperOpen }) => {
    const scroll = makeEl("div", { "data-v4-timeline-scroll": "true", "data-render-unit-count": String(count) });
    scroll.querySelector = (s) => (s.includes("message-layer") && hasMsgLayer ? makeEl("div") : null);
    const frame = makeEl("div", { "data-workspace-conversation-frame": "true" });
    frame.querySelector = (s) => (s.includes("timeline-scroll") ? scroll : null);
    const shell = makeEl("div", { "data-workspace-shell": "true" });
    shell.querySelector = (s) => (s.includes("conversation-frame") ? frame : null);
    const root = makeEl("div", { "data-root-workspace-surface": "interactive" });
    root.querySelector = (s) => (s.includes("workspace-shell") ? shell : null);
    if (taggedHidden) {
      const hiddenParent = makeEl("div", { "aria-hidden": "true", "data-aria-hidden": "true" });
      root.closest = (s) => (s.includes("aria-hidden") ? hiddenParent : null);
    }
    return {
      visibilityState: "visible",
      documentElement: { classList: { contains: (c) => c === "dark" }, getAttribute: () => null },
      getElementById: () => null,
      querySelectorAll(sel) {
        if (sel.includes("data-root-workspace-surface")) return [root];
        if (sel.includes("data-radix-popper-content-wrapper")) return popperOpen ? [makeEl("div")] : [];
        return [];
      },
    };
  };

  const win = { innerWidth: 1440, innerHeight: 900, matchMedia: () => ({ matches: false }) };
  const homeGate = ctx.zuThemeReadWorkspaceGate(makeGateDoc({ count: 0, hasMsgLayer: false }), win, false, false);
  assert.equal(homeGate.verified, true);
  assert.equal(homeGate.viewKind, "home");

  const chatGate = ctx.zuThemeReadWorkspaceGate(makeGateDoc({ count: 3, hasMsgLayer: true }), win, false, false);
  assert.equal(chatGate.verified, true);
  assert.equal(chatGate.viewKind, "workspace");

  // Tagged aria-hidden exempt only while Radix popper shell is mounted
  assert.equal(ctx.zuThemeReadWorkspaceGate(makeGateDoc({ count: 0, hasMsgLayer: false, taggedHidden: true, popperOpen: true }), win, false, false).verified, true);
  assert.equal(ctx.zuThemeReadWorkspaceGate(makeGateDoc({ count: 0, hasMsgLayer: false, taggedHidden: true, popperOpen: false }), win, false, false).verified, false);
});

test("obsidian palette CSS covers all 4 palettes and respects translucent/solid + corner modes", () => {
  const { ctx } = loadPackSandbox();
  for (const pal of ["obsidian", "warm", "crystal", "alabaster"]) {
    const css = ctx.zuObsidianBuildPaletteCss(pal, { palette: pal, enablePalette: true, enableHorizon: true, enableRipple: true, surfaceMode: "translucent", corners: "native", accent: "follow" });
    assert.match(css, new RegExp(`data-zu-obsidian-palette="${pal}"`));
    assert.match(css, /--color-background:/);
    assert.match(css, /--color-sidebar:/);
    assert.match(css, /--color-input:/);
  }
  const solid = ctx.zuObsidianBuildPaletteCss("obsidian", { palette: "obsidian", enablePalette: true, surfaceMode: "solid", corners: "sharp", accent: "iris" });
  assert.match(solid, /background-color:#0e0f13/);
  assert.match(solid, /border-radius:10px/);
  assert.match(solid, /--color-brand:#a58af8/);
});

test("obsidian rainbow rim draws superellipse path, yields to highspeed composer, and disposes cleanly", () => {
  const { ctx, doc, win } = loadPackSandbox();
  const parent = makeEl("div");
  const shell = makeEl("div");
  parent.appendChild(shell);
  let hovered = 0;
  const rim = ctx.zuObsidianCreateRimController({ doc, win, onHover: () => hovered++ });
  const comp = { shell, isHighspeed: false, rect: { x: 100, y: 500, width: 600, height: 120 }, radii: { tl: 32, tr: 32, br: 32, bl: 32, cornerExp: 2 } };
  assert.equal(rim.syncGeometry(comp), true);
  assert.equal(rim.updatePointer(200, 540), true);
  assert.equal(hovered, 1);
  assert.equal(rim.draw(0.05, true), true);
  const cv = parent.children.find((c) => c.getAttribute("data-zu-obsidian-rim") === "1");
  assert.ok(cv);
  assert.ok(cv._ctx.ops.some((op) => op[0] === "stroke"));
  // Highspeed composer yields cleanly
  assert.equal(rim.syncGeometry({ ...comp, isHighspeed: true }), false);
  assert.equal(cv.style.display, "none");
  rim.dispose();
  assert.equal(parent.children.find((c) => c.getAttribute("data-zu-obsidian-rim") === "1"), undefined);
});

test("obsidian horizon glow falls back to Canvas2D and reacts to env.ai", () => {
  const { ctx, doc, win } = loadPackSandbox();
  const parent = makeEl("div");
  const glow = ctx.zuObsidianCreateHorizonGlow({ doc, win });
  assert.equal(glow.mount(parent), true);
  glow.resize(1000, 700);
  glow.configure({ paletteId: "obsidian", isHome: true, ambient: 0.8, ai: { phase: "generating", quotaRisk: "critical", speedTps: 120 } });
  assert.equal(glow.draw(0.016), true);
  assert.equal(glow.info().mode, "2d");
  assert.equal(glow.info().frames, 1);
  const cv = parent.children[0];
  const fillRects = cv._ctx.ops.filter((op) => op[0] === "fillRect");
  assert.ok(fillRects.length >= 5, "Canvas2D fallback draws bottom + radial + left + right + top edge glows");
  // Verify left/right/top edge coordinates were painted
  assert.ok(fillRects.some((op) => op[1] === 0 && op[2] === 0 && op[4] === cv.height), "left edge glow");
  assert.ok(fillRects.some((op) => op[1] > 0 && op[2] === 0 && op[4] === cv.height), "right edge glow");
  assert.ok(fillRects.some((op) => op[1] === 0 && op[2] === 0 && op[3] === cv.width && op[4] < cv.height), "top edge glow");
  glow.dispose();
  assert.equal(parent.children.length, 0);
});

test("obsidian horizon glow reacts to env.ai phase/risk/speed", () => {
  const { ctx, doc, win } = loadPackSandbox();
  const parent = makeEl("div");
  const glow = ctx.zuObsidianCreateHorizonGlow({ doc, win });
  const gradStops = [];
  const origCreate = makeEl;
  const customParent = origCreate("div");
  const origCreateEl = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (String(tag).toLowerCase() === "canvas") {
      el.getContext = (kind) => {
        if (kind !== "2d") return null;
        if (!el._ctx) {
          el._ctx = makeCanvasCtx();
          const mkGrad = () => ({ addColorStop: (pos, color) => gradStops.push([pos, color]) });
          el._ctx.createLinearGradient = mkGrad;
          el._ctx.createRadialGradient = mkGrad;
        }
        return el._ctx;
      };
    }
    return el;
  };
  assert.equal(glow.mount(customParent), true);
  glow.resize(800, 600);
  glow.configure({ paletteId: "obsidian", isHome: true, ambient: 0.8, ai: { phase: "idle", quotaRisk: "normal", speedTps: 0 } });
  glow.draw(0.016);
  const idleStops = gradStops.splice(0);
  glow.configure({ paletteId: "obsidian", isHome: true, ambient: 0.8, ai: { phase: "generating", quotaRisk: "critical", speedTps: 180 } });
  glow.draw(0.016);
  const critStops = gradStops.splice(0);
  // Critical quota risk shifts accent color c to red (~rgb(240,92,87))
  assert.ok(critStops.some(([, c]) => c.includes("240,92,87")), "critical risk switches glow color to red");
  assert.ok(!idleStops.some(([, c]) => c.includes("240,92,87")), "idle glow has no critical red");
  glow.dispose();
  void parent;
});

test("obsidian rainbow rim yields softly via yieldScale without shutting off", () => {
  const { ctx, doc, win } = loadPackSandbox();
  const parent = makeEl("div");
  const shell = makeEl("div");
  parent.appendChild(shell);
  const rim = ctx.zuObsidianCreateRimController({ doc, win });
  const comp = { shell, isHighspeed: false, rect: { x: 100, y: 500, width: 600, height: 120 }, radii: { tl: 24, tr: 24, br: 24, bl: 24, cornerExp: 2 } };
  rim.syncGeometry(comp);
  rim.configure({ yieldScale: 0.55 });
  assert.equal(rim.updatePointer(240, 520), true);
  assert.equal(rim.draw(0.05, true), true);
  assert.equal(rim.info().active, true);
  rim.dispose();
});

test("obsidian emits rippleCount, rimHovers, and paletteSwitches stats only in live mode", () => {
  const { ctx, listeners } = loadPackSandbox({ dark: true });
  const posted = [];
  const inst = "11111111111111111111111111111111";
  const nonce = "22222222222222222222222222222222";
  const lockDigest = "3".repeat(64);
  const host = makeEl("div", { "data-zu-theme-instance": inst });
  const scroll = makeEl("div", { "data-v4-timeline-scroll": "true", "data-render-unit-count": "0" });
  const frame = makeEl("div", { "data-workspace-conversation-frame": "true" });
  frame.querySelector = (s) => (s.includes("timeline-scroll") ? scroll : null);
  const compParent = makeEl("form");
  const compShell = makeEl("div", { "data-composer-layout": "true" });
  compShell.getBoundingClientRect = () => ({ left: 100, top: 500, right: 700, bottom: 620, x: 100, y: 500, width: 600, height: 120 });
  compParent.appendChild(compShell);
  const dock = makeEl("div", { "data-v4-composer-dock-content": "true" });
  dock.getBoundingClientRect = () => ({ left: 100, top: 500, right: 700, bottom: 620, x: 100, y: 500, width: 600, height: 120 });
  dock.querySelector = (s) => (s.includes("composer-layout") ? compShell : null);
  scroll.querySelector = (s) => (s.includes("composer-dock-content") ? dock : null);
  const wsShell = makeEl("div", { "data-workspace-shell": "true" });
  wsShell.querySelector = (s) => (s.includes("conversation-frame") ? frame : null);
  const root = makeEl("div", { "data-root-workspace-surface": "interactive" });
  root.querySelector = (s) => (s.includes("workspace-shell") ? wsShell : null);
  root.querySelectorAll = (s) => (s.includes("timeline-scroll") ? [scroll] : []);
  ctx.document.querySelector = (sel) => {
    if (sel.includes(inst)) return host;
    if (sel.includes("data-root-workspace-surface")) return root;
    return null;
  };
  ctx.document.querySelectorAll = (sel) => {
    if (sel.includes("data-root-workspace-surface")) return [root];
    if (sel.includes("data-v4-composer-dock")) return [dock];
    return [];
  };
  const api = ctx.__raxExports.pkg.activate({
    instance: inst, nonce, themeId: "obsidian", version: "1.0.0", lockDigest, lang: "zh",
    tokens: { scene: { "s-bg": "#000" }, color: { "c-text": "#fff" } },
    post: (m) => posted.push(m),
  });
  const baseSettings = ctx.zuObsidianSettingsContract().defaults();
  // Mount as trial first: stats must NOT be emitted
  api.handle({ __raxTheme: nonce, dir: "host", instance: inst, type: "mount", layer: inst, mode: "trial", trial: true, settings: baseSettings, runtime: { quality: "adaptive" }, env: {} });
  const pDown = listeners.get("pointerdown");
  const pMove = listeners.get("pointermove");
  assert.ok(pDown && pMove);
  pDown({ clientX: 200, clientY: 200, target: makeEl("div") });
  pMove({ clientX: 220, clientY: 540, target: makeEl("div") });
  api.handle({ __raxTheme: nonce, dir: "host", instance: inst, type: "settings", settings: Object.assign({}, baseSettings, { palette: "warm" }), runtime: { quality: "adaptive" } });
  assert.equal(posted.filter((m) => m.type === "stats").length, 0, "trial mode must not emit stats");

  // Promote to live: all 3 stats metrics should emit
  api.handle({ __raxTheme: nonce, dir: "host", instance: inst, type: "promote" });
  pMove({ clientX: 10, clientY: 10, target: makeEl("div") });
  pDown({ clientX: 250, clientY: 250, target: makeEl("div") });
  pMove({ clientX: 220, clientY: 540, target: makeEl("div") });
  api.handle({ __raxTheme: nonce, dir: "host", instance: inst, type: "settings", settings: Object.assign({}, baseSettings, { palette: "obsidian" }), runtime: { quality: "adaptive" } });
  const deltas = posted.filter((m) => m.type === "stats").map((m) => Object.keys(m.delta)[0]);
  assert.ok(deltas.includes("rippleCount"), "emits rippleCount");
  assert.ok(deltas.includes("rimHovers"), "emits rimHovers");
  assert.ok(deltas.includes("paletteSwitches"), "emits paletteSwitches");
  api.dispose();
});

test("obsidian settings UI renders followHostAppearance hint, emits valid edits, updates stats, resets, and cleans up", () => {
  const { ctx } = loadPackSandbox();
  const contract = ctx.zuObsidianSettingsContract();
  const emitted = [];
  const slotListeners = new Map();
  const fieldEls = [
    "palette", "enablePalette", "enableRim", "enableHorizon", "enableRipple",
    "followHostAppearance", "accent", "surfaceMode", "corners", "ambientIntensity", "rippleDensity",
  ].map((k) => {
    const type = k === "palette" ? "radio" : k.startsWith("enable") || k === "followHostAppearance" ? "checkbox" : k === "ambientIntensity" ? "range" : "select";
    return {
      type, value: type === "radio" ? "obsidian" : "", checked: false,
      getAttribute: (a) => (a === "data-theme-field" ? k : null),
    };
  });
  const diagNode = { textContent: "" };
  const statsNode = { textContent: "" };
  const statusNode = { textContent: "" };
  const outNode = { textContent: "" };
  const slot = {
    innerHTML: "",
    contains: () => true,
    addEventListener: (t, fn) => { (slotListeners.get(t) || slotListeners.set(t, []).get(t)).push(fn); },
    removeEventListener: (t, fn) => { const list = slotListeners.get(t) || []; slotListeners.set(t, list.filter((x) => x !== fn)); },
    querySelectorAll: (sel) => (sel === "[data-theme-field]" ? fieldEls : []),
    querySelector: (sel) => {
      if (sel === "[data-theme-diagnostics]") return diagNode;
      if (sel === "[data-theme-stats]") return statsNode;
      if (sel === "[data-theme-form-status]") return statusNode;
      if (sel === '[data-theme-value="ambientIntensity"]') return outNode;
      return null;
    },
  };
  const ui = ctx.zuObsidianCreateSettingsUi({
    slot, contract,
    L: (zh) => zh,
    post: (type, payload) => emitted.push({ type, payload }),
    status: () => ({ palette: "obsidian", horizon: { mode: "webgl2" }, frames: 42 }),
  });
  ui.open({ settings: contract.defaults(), runtime: { quality: "adaptive" }, stats: { today: { rippleCount: 5, rimHovers: 3, paletteSwitches: 1 }, total: {} } });
  assert.ok(slot.innerHTML.includes("跟随宿主明暗"));
  assert.ok(slot.innerHTML.includes("白昼冷晶或暖白画册"));
  assert.ok(diagNode.textContent.includes("webgl2") && diagNode.textContent.includes("42"));
  assert.ok(statsNode.textContent.includes("5") && statsNode.textContent.includes("3") && statsNode.textContent.includes("1"));

  // Update statsView
  ui.setStats({ today: { rippleCount: 9, rimHovers: 4, paletteSwitches: 2 }, total: {} });
  assert.ok(statsNode.textContent.includes("9"));

  // Simulate user editing palette
  const onInput = (slotListeners.get("input") || [])[0];
  onInput({ target: { type: "radio", value: "warm", getAttribute: (a) => (a === "data-theme-field" ? "palette" : null) } });
  assert.equal(emitted[0].type, "edit");
  assert.equal(emitted[0].payload.valid, true);
  assert.equal(emitted[0].payload.settings.palette, "warm");

  // Simulate reset button click
  const onClick = (slotListeners.get("click") || [])[0];
  onClick({ target: { closest: () => ({ getAttribute: (a) => (a === "data-theme-action" ? "reset" : null) }) } });
  assert.equal(emitted[1].payload.settings.palette, "obsidian");

  ui.close();
  assert.equal(slot.innerHTML, "");
  assert.equal((slotListeners.get("input") || []).length, 0);
  assert.equal((slotListeners.get("change") || []).length, 0);
  assert.equal((slotListeners.get("click") || []).length, 0);
});

test("obsidian ripple field creates concentric wave impulses and cleans up", () => {
  const { ctx, doc, win } = loadPackSandbox();
  const parent = makeEl("div");
  let count = 0;
  const ripple = ctx.zuObsidianCreateRippleField({ doc, win, onRipple: () => count++ });
  assert.equal(ripple.mount(parent), true);
  ripple.resize(640, 480);
  assert.equal(ripple.disturb(320, 240, 1.0, true), true);
  assert.equal(count, 1);
  assert.equal(ripple.info().waves, 1);
  assert.equal(ripple.draw(0.05), true);
  assert.equal(ripple.info().frames, 1);
  ripple.dispose();
  assert.equal(parent.children.length, 0);
});

test("obsidian full lifecycle emits firstFrame, toggles palette CSS, and releases cleanly on dispose", () => {
  const { ctx, styles, docElAttrs } = loadPackSandbox();
  const posted = [];
  const inst = "a".repeat(32), nonce = "b".repeat(32), digest = "c".repeat(64);
  const host = makeEl("div", { "data-zu-theme-host": inst });
  const api = ctx.__raxExports.pkg.activate({
    instance: inst,
    nonce,
    themeId: "obsidian",
    version: "1.0.0",
    lang: "zh",
    lockDigest: digest,
    tokens: { scene: {}, color: {} },
    post: (msg) => posted.push(msg),
  });
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "hello" });
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "mount", generation: 1, mode: "trial", host, settings: ctx.zuObsidianSettingsContract().defaults() });
  assert.equal(typeof api.handle, "function");
  assert.ok(posted.some((m) => m.type === "ready" && m.themeId === "obsidian"));
  assert.ok(posted.some((m) => m.type === "firstFrame"));
  assert.equal(docElAttrs.get("data-zu-obsidian-palette"), "obsidian");
  assert.ok(styles.has("zu-obsidian-theme-style"));
  assert.ok(styles.get("zu-obsidian-theme-style").textContent.includes('[role="dialog"]'));
  assert.ok(styles.get("zu-obsidian-theme-style").textContent.includes(".zu-settings"));
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.window.__raxThemeDiags.obsidian())), JSON.parse(JSON.stringify(api.status())));
  assert.equal(ctx.window.__raxThemeDiags.obsidian.__zuInstance, inst);
  // FrostRink soft-yield coordination: while data-zu-frostrink-frozen="1", rainbow rim yields
  const rimParent = makeEl("div");
  const rimShell = makeEl("div");
  rimParent.appendChild(rimShell);
  const rim = ctx.zuObsidianCreateRimController({ doc: ctx.document, win: ctx.window });
  rim.syncGeometry({ shell: rimShell, rect: { x: 100, y: 500, width: 600, height: 120 }, radii: { tl: 24, tr: 24, br: 24, bl: 24, cornerExp: 2 }, isHighspeed: false });
  rim.configure({ paused: true });
  assert.equal(rim.updatePointer(200, 540), false);
  rim.configure({ paused: false });
  assert.equal(rim.updatePointer(200, 540), true);
  rim.dispose();

  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "promote" });
  assert.equal(api.status().mode, "live");
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "suspend" });
  assert.equal(api.status().suspended, true);
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "resume" });
  assert.equal(api.status().suspended, false);

  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "dispose" });
  assert.equal(docElAttrs.has("data-zu-obsidian-palette"), false);
  assert.equal(styles.has("zu-obsidian-theme-style"), false);
  assert.equal(host.getAttribute("data-zu-theme-released"), "1");
  assert.equal(api.status().resources.tickers, 0);
  assert.equal(api.status().resources.listeners, 0);
});

test("theme auto-update preference gates zuThemeAutoSync and passes periodic flag", () => {
  const store = new Map();
  const calls = [];
  const ctx = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    window: { setTimeout, clearTimeout },
    Object, Array, JSON, String, Number, Boolean,
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-client.js"), "utf8"), ctx);
  assert.equal(ctx.zuThemeAutoUpdateEnabled(), true);
  const client = {
    request: (action, payload, cb) => { calls.push([action, payload]); cb({ ok: true, skipped: true }); },
  };
  ctx.zuThemeAutoSync(client, { periodic: true });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [["theme-sync", { periodic: true }]]);

  calls.length = 0;
  ctx.zuThemeSetAutoUpdate(false);
  assert.equal(ctx.zuThemeAutoUpdateEnabled(), false);
  ctx.zuThemeAutoSync(client);
  assert.equal(calls.length, 0);
});
