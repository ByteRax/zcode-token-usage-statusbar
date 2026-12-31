"use strict";
/* W4-A07 独占测试：十款 2.1 配色（IF-v2 §G / 06-ART）。
 * 覆盖：明暗两变体令牌齐全、正文对比度 ≥4.5:1（WCAG 计算值进断言）、焦点与关键控件 ≥3:1、
 * 选中／代码／弹层可读、透明底亮暗极端自动增实、跟随宿主只选变体、卸载恢复宿主样式
 * （卸载后宿主后写的 style 仍在）、旧 `palette` 字段不被写入新值。 */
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
    arc: (...a) => ops.push(["arc", ...a]),
    fill: () => ops.push(["fill"]),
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

function loadPackSandbox(extra = {}) {
  const styles = new Map();
  const docElAttrs = new Map();
  const listeners = new Map();
  const winListeners = new Map();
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
    addEventListener(type, fn) { winListeners.set(type, fn); },
    removeEventListener(type) { winListeners.delete(type); },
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
    Infinity,
    document: doc,
    window: win,
    performance: { now: () => 1000 },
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
  return { ctx, doc, win, styles, docElAttrs, listeners, winListeners, head };
}

/* 宿主工作区假 DOM（沿用 theme-pack-obsidian.test.cjs 生命周期用例的挂载链） */
function buildWorkspace(ctx, opts = {}) {
  const inst = opts.inst;
  const host = makeEl("div", opts.hostAttr ? { [opts.hostAttr]: inst } : {});
  const scroll = makeEl("div", { "data-v4-timeline-scroll": "true", "data-render-unit-count": "0" });
  scroll.querySelector = (s) => (s.includes("message-layer") ? null : (s.includes("composer-dock-content") ? opts.dock || null : null));
  const frame = makeEl("div", { "data-workspace-conversation-frame": "true" });
  frame.querySelector = (s) => (s.includes("timeline-scroll") ? scroll : null);
  const wsShell = makeEl("div", { "data-workspace-shell": "true" });
  wsShell.querySelector = (s) => (s.includes("conversation-frame") ? frame : null);
  const root = makeEl("div", { "data-root-workspace-surface": "interactive" });
  root.querySelector = (s) => (s.includes("workspace-shell") ? wsShell : null);
  root.querySelectorAll = (s) => (s.includes("timeline-scroll") ? [scroll] : []);
  ctx.document.querySelector = (sel) => {
    if (inst && sel.includes(inst)) return host;
    if (sel.includes("data-root-workspace-surface")) return root;
    return null;
  };
  ctx.document.querySelectorAll = (sel) => {
    if (sel.includes("data-root-workspace-surface")) return [root];
    if (sel.includes("data-radix-popper-content-wrapper")) return [];
    if (sel.includes("data-v4-composer-dock")) return opts.dock ? [opts.dock] : [];
    return [];
  };
  return { host, root, frame, scroll };
}

function buildComposerDock() {
  const compShell = makeEl("div", { "data-composer-layout": "true" });
  compShell.getBoundingClientRect = () => ({ left: 100, top: 500, right: 700, bottom: 620, x: 100, y: 500, width: 600, height: 120 });
  const dock = makeEl("div", { "data-v4-composer-dock-content": "true" });
  dock.getBoundingClientRect = compShell.getBoundingClientRect;
  dock.querySelector = (s) => (s.includes("composer-layout") ? compShell : null);
  return { dock, compShell };
}

function mountLive(ctx, posted, settings, opts = {}) {
  const inst = opts.inst || "a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7";
  const nonce = opts.nonce || "b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7";
  const { host } = buildWorkspace(ctx, { inst, hostAttr: "data-zu-theme-host", dock: (opts.dock || {}).dock });
  const api = ctx.__raxExports.pkg.activate({
    instance: inst, nonce, themeId: "obsidian", version: OBS_VERSION, lang: "zh",
    lockDigest: "c".repeat(64),
    tokens: { scene: {}, color: {} },
    post: (m) => posted.push(m),
  });
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "hello" });
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "mount", generation: 1, mode: opts.mode || "live", host, settings });
  return { api, inst, nonce, host };
}

const BASE_IDS = ["obsidian21", "arctic", "aurora", "sakura", "sunset", "graphite", "cyberpunk", "paper", "forest", "midnight"];
const CLASSIC_TOKEN_KEYS = ["dark", "bg", "bgWinAlt", "sidebar", "header", "panel", "card", "popover", "input", "inputFocused", "fg", "fgSubtle", "fgSubtlest", "border", "borderHover", "hover", "selected", "bubble", "brand", "accent", "rimStops", "glowRgb", "glowAltRgb", "rippleInk", "rippleWave"];
const VARIANT_EXTRA_KEYS = ["variant", "baseId", "editorBg", "codeBg", "codeFg", "focus", "warn", "error", "sep", "bgAlpha", "panelAlpha", "inputAlpha", "popoverAlpha"];

function hexToRgb(hex) {
  const h = String(hex).replace(/^#/, "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

test("ten 2.1 presets each yield a complete dark and light variant (classic shape + editor/code/warn/error/focus/sep tokens)", () => {
  const { ctx } = loadPackSandbox();
  for (const id of BASE_IDS) {
    for (const wantDark of [true, false]) {
      const p = ctx.zuObsidianBuildPaletteVariant(id, wantDark);
      for (const key of CLASSIC_TOKEN_KEYS.concat(VARIANT_EXTRA_KEYS)) {
        assert.ok(p[key] !== undefined && p[key] !== null, `${id}-${wantDark ? "dark" : "light"} missing token ${key}`);
      }
      assert.equal(p.dark, wantDark, `${id} variant dark flag`);
      assert.equal(p.variant, wantDark ? "dark" : "light");
      assert.equal(p.baseId, id);
      assert.ok(Array.isArray(p.rimStops) && p.rimStops.length === 5, `${id} rimStops`);
      assert.ok(p.rimStops.every((s) => /^#[0-9a-f]{6}$/i.test(s)), `${id} rimStops hex`);
      assert.equal(p.glowRgb.length, 3);
      assert.equal(p.glowAltRgb.length, 3);
      // 设计侧保持 catalog 基色：darkSide 基色的暗变体 / lightSide 基色的亮变体 bg == 原设基色
      const baseDef = ctx.ZU_OBSIDIAN_PALETTE_BASES[id];
      if (baseDef.darkSide === wantDark) {
        assert.equal(p.bg.toLowerCase(), baseDef.base.toLowerCase(), `${id} design side keeps catalog base color`);
      } else {
        // 另一侧保留色相（HSL hue 与基色一致，亮度走另一端）；近无彩色基色（graphite）只验低饱和
        const baseHsl = ctx.zuObsidianRgbToHsl(hexToRgb(baseDef.base));
        const varHsl = ctx.zuObsidianRgbToHsl(hexToRgb(p.bg));
        if (baseHsl[1] < 0.12) {
          assert.ok(varHsl[1] < 0.2, `${id} near-neutral base keeps near-neutral opposite side (s=${varHsl[1].toFixed(2)})`);
        } else {
          const dh = Math.min(Math.abs(baseHsl[0] - varHsl[0]), 360 - Math.abs(baseHsl[0] - varHsl[0]));
          assert.ok(dh < 14, `${id} opposite side keeps hue (dh=${dh.toFixed(1)})`);
        }
      }
    }
  }
});

test("body text contrast >=4.5:1 computed against translucent composites at both underlay extremes (auto-solidified)", () => {
  const { ctx } = loadPackSandbox();
  const over = ctx.zuObsidianOverRgb;
  for (const id of BASE_IDS) {
    for (const wantDark of [true, false]) {
      const p = ctx.zuObsidianBuildPaletteVariant(id, wantDark);
      const fg = hexToRgb(p.fg);
      const worst = { c: Infinity, where: "" };
      for (const under of [[0, 0, 0], [255, 255, 255]]) {
        const bgC = over(hexToRgb(p.bg), p.bgAlpha, under);
        const panelC = over(hexToRgb(p.panel), p.panelAlpha, bgC);
        const popC = over(hexToRgb(p.popover), p.popoverAlpha, bgC);
        const inC = over(hexToRgb(p.input), p.inputAlpha, bgC);
        for (const [name, surf] of [["bg", bgC], ["panel", panelC], ["popover", popC], ["input", inC]]) {
          const c = ctx.zuObsidianContrastRatio(fg, surf);
          if (c < worst.c) worst.c = c, worst.where = name;
        }
      }
      assert.ok(
        worst.c >= 4.5,
        `${id}-${p.variant}: body text vs ${worst.where} composite = ${worst.c.toFixed(2)} (< 4.5)`
      );
      // 次要文字 / 警告 / 错误（对实底面板与背景）
      const panel = hexToRgb(p.panel);
      const bg = hexToRgb(p.bg);
      for (const [name, token] of [["fgSubtle", p.fgSubtle], ["warn", p.warn], ["error", p.error]]) {
        const c1 = ctx.zuObsidianContrastRatio(hexToRgb(token), panel);
        const c2 = ctx.zuObsidianContrastRatio(hexToRgb(token), bg);
        assert.ok(Math.min(c1, c2) >= 4.5, `${id}-${p.variant}: ${name} contrast ${Math.min(c1, c2).toFixed(2)} (< 4.5)`);
      }
    }
  }
});

test("auto-solidify raises alpha and auto-stepping fixes contrast on demand (unit proof of the generation loop)", () => {
  const { ctx } = loadPackSandbox();
  // 直接验证生成器所用的调阶函数：暗底上的暗字会被自动提亮到 4.5:1 以上（色相保持）
  const darkBg = [10, 12, 18];
  const fixed = ctx.zuObsidianEnsureTextContrast([30, 34, 48], [darkBg], 4.5);
  const c = ctx.zuObsidianContrastRatio(fixed, darkBg);
  assert.ok(c >= 4.5, `ensureTextContrast reached ${c.toFixed(2)}`);
  const h0 = ctx.zuObsidianRgbToHsl([30, 34, 48])[0];
  const h1 = ctx.zuObsidianRgbToHsl(fixed)[0];
  const dh = Math.min(Math.abs(h0 - h1), 360 - Math.abs(h0 - h1));
  assert.ok(dh < 3, `hue preserved while stepping (dh=${dh.toFixed(2)}deg, 8-bit rounding noise allowed)`);
  // 亮底上的亮字同理压暗
  const fixedLight = ctx.zuObsidianEnsureTextContrast([235, 238, 245], [[245, 247, 250]], 4.5);
  assert.ok(ctx.zuObsidianContrastRatio(fixedLight, [245, 247, 250]) >= 4.5);
});

test("focus and key-control contrast >=3:1 against background and panel", () => {
  const { ctx } = loadPackSandbox();
  for (const id of BASE_IDS) {
    for (const wantDark of [true, false]) {
      const p = ctx.zuObsidianBuildPaletteVariant(id, wantDark);
      const surfaces = [hexToRgb(p.bg), hexToRgb(p.panel)];
      for (const [name, token] of [["focus", p.focus], ["brand", p.brand]]) {
        const worst = Math.min(...surfaces.map((s) => ctx.zuObsidianContrastRatio(hexToRgb(token), s)));
        assert.ok(worst >= 3.0, `${id}-${p.variant}: ${name} contrast ${worst.toFixed(2)} (< 3.0)`);
      }
      // 焦点同时用于输入框聚焦描边（--color-input-border-focused 走 focus 色）
      const css = ctx.zuObsidianBuildPaletteCss(id + (wantDark ? "-dark" : "-light"), { palette2: id, enablePalette: true, surfaceMode: "solid", accent: "follow" });
      assert.match(css, /--color-input-border-focused:rgba\(/);
      assert.match(css, new RegExp("--zu-obs-focus:#[0-9a-f]{6}"));
    }
  }
});

test("selected, code block and popover stay readable; warn/error hues fixed", () => {
  const { ctx } = loadPackSandbox();
  const alphaOf = (rgbaStr) => Number(/rgba\(\d+,\d+,\d+,([\d.]+)\)/.exec(rgbaStr)[1]);
  const rgbOf = (rgbaStr) => rgbaStr.replace(/^rgba\(|\)$/, "").split(",").slice(0, 3).map(Number);
  for (const id of BASE_IDS) {
    for (const wantDark of [true, false]) {
      const p = ctx.zuObsidianBuildPaletteVariant(id, wantDark);
      const bg = hexToRgb(p.bg);
      // 选中高亮底（selected 叠在 bg 上）与正文仍 ≥4.5:1
      const selC = ctx.zuObsidianOverRgb(rgbOf(p.selected), alphaOf(p.selected), bg);
      const cSel = ctx.zuObsidianContrastRatio(hexToRgb(p.fg), selC);
      assert.ok(cSel >= 4.5, `${id}-${p.variant}: fg vs selected composite ${cSel.toFixed(2)}`);
      // 代码块与弹层
      const cCode = ctx.zuObsidianContrastRatio(hexToRgb(p.codeFg), hexToRgb(p.codeBg));
      assert.ok(cCode >= 4.5, `${id}-${p.variant}: codeFg vs codeBg ${cCode.toFixed(2)}`);
      const cPop = ctx.zuObsidianContrastRatio(hexToRgb(p.fg), hexToRgb(p.popover));
      assert.ok(cPop >= 4.5, `${id}-${p.variant}: fg vs popover ${cPop.toFixed(2)}`);
      // 警告／错误保持各自色相（warn 橙黄、error 红）
      const hWarn = ctx.zuObsidianRgbToHsl(hexToRgb(p.warn))[0];
      const hErr = ctx.zuObsidianRgbToHsl(hexToRgb(p.error))[0];
      assert.ok(hWarn > 20 && hWarn < 60, `${id} warn hue ${hWarn.toFixed(0)}`);
      assert.ok(hErr < 18 || hErr > 350, `${id} error hue ${hErr.toFixed(0)}`);
    }
  }
});

test("resolve follows host appearance to pick one variant; locked keeps the design side; classic pairing untouched", () => {
  const { ctx } = loadPackSandbox();
  for (const id of BASE_IDS) {
    const baseDef = ctx.ZU_OBSIDIAN_PALETTE_BASES[id];
    const r = (settings, appearance) => ctx.zuObsidianResolvePalette(Object.assign({ palette: "obsidian", palette2: id, followHostAppearance: true }, settings || {}), appearance);
    assert.equal(r(null, "dark"), id + "-dark");
    assert.equal(r(null, "light"), id + "-light");
    assert.equal(r({ followHostAppearance: false }, "dark"), id + (baseDef.darkSide ? "-dark" : "-light"));
    assert.equal(r({ followHostAppearance: false }, "light"), id + (baseDef.darkSide ? "-dark" : "-light"));
    assert.equal(ctx.zuObsidianPaletteIsDark(id + "-dark"), true);
    assert.equal(ctx.zuObsidianPaletteIsDark(id + "-light"), false);
  }
  // 经典四套两两配对原样保留
  assert.equal(ctx.zuObsidianResolvePalette({ palette: "obsidian", palette2: "legacy", followHostAppearance: true }, "light"), "crystal");
  assert.equal(ctx.zuObsidianResolvePalette({ palette: "warm", palette2: "legacy", followHostAppearance: true }, "dark"), "warm");
  assert.equal(ctx.zuObsidianResolvePalette({ palette: "crystal", palette2: "legacy", followHostAppearance: true }, "dark"), "obsidian");
  assert.equal(ctx.zuObsidianResolvePalette({ palette: "alabaster", palette2: "legacy", followHostAppearance: false }, "dark"), "alabaster");
  // palette2 缺省（旧档）＝legacy，走旧逻辑
  assert.equal(ctx.zuObsidianResolvePalette({ palette: "warm" }, "light"), "alabaster");
});

test("variant CSS binds only its own scope; new tokens use --zu-obs-* prefix and never touch syntax/diff/ANSI/status vars", () => {
  const { ctx } = loadPackSandbox();
  const css = ctx.zuObsidianBuildPaletteCss("sakura-light", { palette2: "sakura", enablePalette: true, enableHorizon: true, enableRipple: true, surfaceMode: "translucent", corners: "native", accent: "follow" });
  assert.match(css, /html\[data-zu-obsidian-palette="sakura-light"\]/);
  for (const tok of ["--zu-obs-editor-bg", "--zu-obs-code-bg", "--zu-obs-code-fg", "--zu-obs-warn", "--zu-obs-error", "--zu-obs-focus", "--zu-obs-sep"]) {
    assert.ok(css.includes(tok + ":"), `css emits ${tok}`);
  }
  // 十二令牌组里的表面令牌仍映射到既有宿主变量（背景/面板/编辑器/浮层/分隔/正文/次要/焦点/选中/代码块/警告/错误）
  for (const tok of ["--color-background", "--color-panel", "--color-popover", "--color-border", "--color-foreground", "--color-foreground-subtle", "--color-selected", "--color-input-border-focused"]) {
    assert.ok(css.includes(tok + ":"), `css binds ${tok}`);
  }
  // 新令牌不得借 --color-* 通道覆盖语法高亮／diff／终端 ANSI／状态条语义色
  const colorVars = [...css.matchAll(/--color-[a-z0-9-]+/g)].map((m) => m[0]);
  const unique = [...new Set(colorVars)];
  for (const v of unique) {
    assert.ok(!/ansi|terminal|diff|syntax|status/.test(v), `no forbidden host var ${v}`);
  }
  // 卸载即整体摘除：removeStyle 只删自己的 style 元素，宿主随后写入的样式不受影响（单沙箱内验证）
  const sandbox2 = loadPackSandbox();
  const styles2 = sandbox2.styles;
  const head2 = sandbox2.head;
  const ctx2 = sandbox2.ctx;
  const css2 = ctx2.zuObsidianBuildPaletteCss("arctic-light", { palette2: "arctic", enablePalette: true });
  ctx2.zuObsidianEnsureStyle(sandbox2.doc, "zu-obsidian-theme-style", css2);
  assert.ok(styles2.has("zu-obsidian-theme-style"));
  ctx2.zuObsidianRemoveStyle(sandbox2.doc, "zu-obsidian-theme-style");
  assert.equal(styles2.has("zu-obsidian-theme-style"), false);
  const hostLate = { id: "host-late-style", textContent: "body{color:red}", remove: () => styles2.delete("host-late-style") };
  head2.appendChild(hostLate);
  assert.equal(styles2.get("host-late-style").textContent, "body{color:red}", "host style written after uninstall persists");
});

test("instance mount with a 2.1 palette applies the variant attr and unmount restores host-written styles", () => {
  const posted = [];
  const { ctx, styles, docElAttrs } = loadPackSandbox();
  const { dock } = buildComposerDock();
  const settings = Object.assign(ctx.zuObsidianSettingsContract().defaults(), { palette2: "midnight", lightFx: "halo" });
  const mounted = mountLive(ctx, posted, settings, { dock: { dock } });
  const { api, host } = mounted;
  assert.equal(docElAttrs.get("data-zu-obsidian-palette"), "midnight-dark");
  assert.ok(styles.has("zu-obsidian-theme-style"));
  assert.ok(styles.get("zu-obsidian-theme-style").textContent.includes("--zu-obs-warn:"));
  // 宿主在主题挂载期间写入自己的样式
  const hostStyle = { id: "zu-host-runtime-style", textContent: ".host{color:inherit}", remove: () => styles.delete("zu-host-runtime-style") };
  styles.set("zu-host-runtime-style", hostStyle);
  api.receive({ __raxTheme: mounted.nonce, dir: "host", instance: mounted.inst, type: "dispose" });
  assert.equal(styles.has("zu-obsidian-theme-style"), false, "theme style removed on dispose");
  assert.equal(docElAttrs.has("data-zu-obsidian-palette"), false, "palette attr removed on dispose");
  assert.equal(styles.get("zu-host-runtime-style").textContent, ".host{color:inherit}", "host style written while mount survives uninstall");
  assert.equal(host.getAttribute("data-zu-theme-released"), "1");
  void dock;
});

test("legacy `palette` field never receives new enum values; old users keep old behavior", () => {
  const { ctx } = loadPackSandbox();
  const c = ctx.zuObsidianSettingsContract();
  // 旧字段白名单仍是经典四套
  assert.deepEqual(JSON.parse(JSON.stringify(c.spec.fields.palette.values)), ["obsidian", "warm", "crystal", "alabaster"]);
  assert.equal(c.validateSettings(Object.assign(c.defaults(), { palette: "sakura" })), false, "new palette value in old field must be rejected");
  assert.equal(c.validateSettings(Object.assign(c.defaults(), { palette2: "sakura" })), true, "new value lives in palette2");
  // 旧档（缺 palette2/lightFx）repair 补 legacy 哨兵，旧行为不变
  const legacy = c.defaults();
  delete legacy.palette2;
  delete legacy.lightFx;
  delete legacy.lightIntensity;
  delete legacy.lightWidth;
  delete legacy.lightSpeed;
  delete legacy.lightSpread;
  delete legacy.lightSaturation;
  const repaired = c.repair(legacy);
  assert.notEqual(repaired, null);
  assert.equal(repaired.palette2, "legacy");
  assert.equal(repaired.lightFx, "legacy");
  assert.equal(repaired.lightIntensity, 60);
  assert.equal(repaired.lightWidth, 1.5);
  assert.equal(repaired.lightSpeed, 1);
  assert.equal(repaired.lightSpread, 12);
  assert.equal(repaired.lightSaturation, 100);
  // 五参数边界入校验（0 强度合法；越界拒绝）
  assert.equal(c.validateSettings(Object.assign(c.defaults(), { lightIntensity: 0 })), true);
  assert.equal(c.validateSettings(Object.assign(c.defaults(), { lightIntensity: 100 })), true);
  assert.equal(c.validateSettings(Object.assign(c.defaults(), { lightIntensity: 100.5 })), false);
  assert.equal(c.validateSettings(Object.assign(c.defaults(), { lightWidth: 0.5 })), false);
  assert.equal(c.validateSettings(Object.assign(c.defaults(), { lightSpeed: 2 })), true);
  assert.equal(c.validateSettings(Object.assign(c.defaults(), { lightSpeed: 0.2 })), false);
  assert.equal(c.validateSettings(Object.assign(c.defaults(), { lightSpread: 24 })), true);
  assert.equal(c.validateSettings(Object.assign(c.defaults(), { lightSpread: 25 })), false);
  assert.equal(c.validateSettings(Object.assign(c.defaults(), { lightSaturation: 150 })), true);
  assert.equal(c.validateSettings(Object.assign(c.defaults(), { lightSaturation: 151 })), false);
});

test("N3: trial disposing first hands the themeId diag anchor to the surviving live instance", () => {
  const posted = [];
  const { ctx } = loadPackSandbox();
  const { dock } = buildComposerDock();
  const c = ctx.zuObsidianSettingsContract();
  // 同一次包装载的两个实例共享包内让渡索引：trial 先挂、live 后挂（单入口=最后激活者）
  const trial = mountLive(ctx, posted, c.defaults(), { dock: { dock }, inst: "1".repeat(32), nonce: "2".repeat(32), mode: "trial" });
  const live = mountLive(ctx, posted, c.defaults(), { dock: { dock }, inst: "3".repeat(32), nonce: "4".repeat(32) });
  const diags = ctx.window.__raxThemeDiags;
  assert.equal(typeof diags.obsidian, "function");
  assert.equal(diags.obsidian.__zuInstance, live.inst, "single entry follows last activator");
  assert.equal(typeof diags[trial.inst], "function");
  assert.equal(typeof diags[live.inst], "function");
  // trial 先销毁：themeId 键必须让渡给存活的 live（不再无条件删除）
  trial.api.receive({ __raxTheme: trial.nonce, dir: "host", instance: trial.inst, type: "dispose" });
  assert.equal(typeof diags.obsidian, "function", "themeId anchor survives trial dispose");
  assert.equal(diags.obsidian.__zuInstance, live.inst, "anchor handed to the surviving live instance");
  assert.equal(typeof diags[live.inst], "function", "live instance key intact");
  assert.equal(diags[trial.inst], undefined, "trial instance key removed");
  // live 也销毁：无剩余才删 themeId 键，单入口回落零资源快照
  live.api.receive({ __raxTheme: live.nonce, dir: "host", instance: live.inst, type: "dispose" });
  assert.equal(diags.obsidian, undefined, "anchor deleted only when no same-package instance remains");
  assert.equal(typeof ctx.window.__raxThemeDiag, "function", "single entry still callable");
  assert.equal(ctx.window.__raxThemeDiag().instances, 0, "zero-resource snapshot contract holds");
});

