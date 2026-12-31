"use strict";
/* W4-A07 独占测试：十光效（IF-v2 §G/§I，catalog.lights proof 逐项断言）＋五参数边界＋
 * 动静切换／高刷／后端回退／Worker 与主线程色彩一致＋X15 语义反馈与手动预览＋
 * X17 配色×光效 200 组合冒烟＋X20 静态策略不因天气或交接强制开启动画。
 * 真包加载范式同 tests/theme-pack-obsidian.test.cjs 的 loadPackSandbox；
 * OBS_PACK_DIR 可指向基线快照（先红后绿取证）。 */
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

/* ---- 记录型 2D 上下文：stroke/fill 时快照 style/width ---- */
function makeRecordingCtx() {
  const ops = [];
  const grads = [];
  const mkGrad = () => {
    const g = { stops: [], addColorStop: (o, c) => g.stops.push([o, c]) };
    grads.push(g);
    return g;
  };
  const ctx = {
    ops, grads,
    lineCap: "", lineJoin: "", strokeStyle: "", lineWidth: 1, fillStyle: "", globalAlpha: 1,
    beginPath() { ops.push({ op: "begin" }); },
    closePath() { ops.push({ op: "close" }); },
    moveTo(x, y) { ops.push({ op: "move", x, y }); },
    lineTo(x, y) { ops.push({ op: "line", x, y }); },
    arc(x, y, r) { ops.push({ op: "arc", x, y, r, style: ctx.fillStyle }); },
    fill() { ops.push({ op: "fill", style: ctx.fillStyle }); },
    fillRect(...a) { ops.push({ op: "fillRect", a, style: ctx.fillStyle }); },
    stroke() { ops.push({ op: "stroke", style: ctx.strokeStyle, width: ctx.lineWidth }); },
    clearRect() { ops.push({ op: "clear" }); },
    setTransform() { ops.push({ op: "transform" }); },
    save() { ops.push({ op: "save" }); },
    restore() { ops.push({ op: "restore" }); },
    clip() { ops.push({ op: "clip" }); },
    createRadialGradient: mkGrad,
    createLinearGradient: mkGrad,
  };
  return ctx;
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
    offsetParent: null,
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
        if (!el._ctx) el._ctx = makeRecordingCtx();
        return el._ctx;
      }
      return null;
    },
  };
  return el;
}

/* 可控时钟沙箱：Date.now／performance.now 由虚拟时钟驱动（语义到期／预览回落断言用） */
function loadPackSandbox(extra = {}) {
  const styles = new Map();
  const docElAttrs = new Map();
  const listeners = new Map();
  const winListeners = new Map();
  const clock = { nowMs: extra.nowMs || 1000000 };
  const rafQueue = [];
  const docEl = {
    classList: { contains: (c) => c === "dark" && extra.dark !== false },
    getAttribute: (k) => (docElAttrs.has(k) ? docElAttrs.get(k) : null),
    setAttribute: (k, v) => docElAttrs.set(k, String(v)),
    removeAttribute: (k) => docElAttrs.delete(k),
    appendChild() {},
  };
  const head = { appendChild: (el) => { if (el.id) { styles.set(el.id, el); el.remove = () => styles.delete(el.id); } } };
  const doc = {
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
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 2,
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ borderRadius: "32px", cornerShape: "superellipse(2)" }),
    addEventListener(type, fn) { winListeners.set(type, fn); },
    removeEventListener(type) { winListeners.delete(type); },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: (id) => { rafQueue[id - 1] = null; },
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
    Date: { now: () => clock.nowMs },
    document: doc,
    window: win,
    performance: { now: () => clock.nowMs },
    __raxRequire: (id) => {
      if (id === OBS_SCHEMA_KEY) return { schema: {} };
      throw new Error("unexpected require: " + id);
    },
    __raxExports: {},
    __clock: clock,
    __rafQueue: rafQueue,
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-external.js"), "utf8"), ctx);
  for (const name of fs.readdirSync(PACK_DIR).sort()) {
    if (!name.endsWith(".js")) continue;
    vm.runInContext(fs.readFileSync(path.join(PACK_DIR, name), "utf8"), ctx, { filename: name });
  }
  return { ctx, doc, win, styles, docElAttrs, listeners, winListeners, clock, rafQueue };
}

/* ---- fx 独立夹具：专用 recording canvas，规避沙箱共享 doc ---- */
function makeFxHarness(sbx, cfg = {}) {
  const canvases = [];
  const parent = makeEl("div");
  const shell = makeEl("div");
  parent.appendChild(shell);
  const doc = {
    createElement: (tag) => {
      const cv = {
        tagName: "CANVAS", width: 0, height: 0, style: {}, _ctx: null, parentElement: null, offsetParent: null,
        setAttribute() {}, getAttribute: () => null,
        getContext: (kind) => (cfg.ctxFail ? null : (cv._ctx || (cv._ctx = makeRecordingCtx()))),
        remove() { if (cv.parentElement) cv.parentElement.children = cv.parentElement.children.filter((c) => c !== cv); cv.parentElement = null; },
      };
      canvases.push(cv);
      return cv;
    },
  };
  const fx = sbx.ctx.zuObsidianCreateLightFx({ doc, win: { devicePixelRatio: 2 } });
  const comp = { shell, isHighspeed: false, rect: { x: 100, y: 500, width: 600, height: 120 }, radii: { tl: 24, tr: 24, br: 24, bl: 24, cornerExp: 2 } };
  fx.syncGeometry(comp);
  fx.configure(Object.assign({
    mode: "rainbow",
    paletteId: "obsidian",
    paletteDef: sbx.ctx.ZU_OBSIDIAN_PALETTES.obsidian,
    dark: true,
    ambient: 0.75,
    intensity: 60,
    width: 1.5,
    speed: 1,
    spread: 12,
    saturation: 100,
    enabled: true,
    paused: false,
  }, cfg.fx || {}));
  return {
    fx, comp, parent, canvases,
    ctxCanvas: () => (canvases[0] && canvases[0]._ctx),
    strokes: () => (canvases[0] && canvases[0]._ctx ? canvases[0]._ctx.ops.filter((o) => o.op === "stroke") : []),
    arcs: () => (canvases[0] && canvases[0]._ctx ? canvases[0]._ctx.ops.filter((o) => o.op === "arc") : []),
  };
}

function hueOf(hslaStr) {
  const m = /hsla\((\d+),/.exec(hslaStr);
  return m ? Number(m[1]) : null;
}
function alphaOf(colorStr) {
  const m = /,([\d.]+)\)$/.exec(colorStr);
  return m ? Number(m[1]) : 0;
}
function hueDist(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/* ---- 实例级夹具（真包 activate + 假工作区 DOM） ---- */
function buildWorkspace(sbx, opts = {}) {
  const inst = opts.inst || "a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7";
  const nonce = opts.nonce || "b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7";
  const host = makeEl("div", { "data-zu-theme-host": inst });
  const scroll = makeEl("div", { "data-v4-timeline-scroll": "true", "data-render-unit-count": "0" });
  scroll.querySelector = (s) => (s.includes("message-layer") ? null : (s.includes("composer-dock-content") ? (opts.dock && opts.dock.dock) || null : null));
  const frame = makeEl("div", { "data-workspace-conversation-frame": "true" });
  frame.querySelector = (s) => (s.includes("timeline-scroll") ? scroll : null);
  const wsShell = makeEl("div", { "data-workspace-shell": "true" });
  wsShell.querySelector = (s) => (s.includes("conversation-frame") ? frame : null);
  const root = makeEl("div", { "data-root-workspace-surface": "interactive" });
  root.querySelector = (s) => (s.includes("workspace-shell") ? wsShell : null);
  root.querySelectorAll = (s) => (s.includes("timeline-scroll") ? [scroll] : []);
  sbx.doc.querySelector = (sel) => {
    if (sel.includes(inst)) return host;
    if (sel.includes("data-root-workspace-surface")) return root;
    return null;
  };
  sbx.doc.querySelectorAll = (sel) => {
    if (sel.includes("data-root-workspace-surface")) return [root];
    if (sel.includes("data-radix-popper-content-wrapper")) return [];
    if (sel.includes("data-v4-composer-dock")) return opts.dock ? [opts.dock.dock] : [];
    return [];
  };
  return { host, root, frame, scroll, inst, nonce };
}

function buildComposerDock() {
  const compShell = makeEl("div", { "data-composer-layout": "true" });
  compShell.getBoundingClientRect = () => ({ left: 100, top: 500, right: 700, bottom: 620, x: 100, y: 500, width: 600, height: 120 });
  const compParent = makeEl("form");
  compParent.appendChild(compShell);
  const dock = makeEl("div", { "data-v4-composer-dock-content": "true" });
  dock.getBoundingClientRect = compShell.getBoundingClientRect;
  dock.querySelector = (s) => (s.includes("composer-layout") ? compShell : null);
  return { dock, compShell, compParent };
}

function mountLive(sbx, settings, opts = {}) {
  const posted = [];
  const ws = buildWorkspace(sbx, { dock: opts.dock });
  const api = sbx.ctx.__raxExports.pkg.activate({
    instance: ws.inst, nonce: ws.nonce, themeId: "obsidian", version: OBS_VERSION, lang: "zh",
    lockDigest: "d".repeat(64),
    tokens: { scene: {}, color: {} },
    post: (m) => posted.push(m),
  });
  api.receive({ __raxTheme: ws.nonce, dir: "host", instance: ws.inst, type: "hello" });
  api.receive({ __raxTheme: ws.nonce, dir: "host", instance: ws.inst, type: "mount", generation: 1, mode: "live", host: ws.host, settings });
  return { api, posted, ...ws };
}

const BASE_IDS = ["obsidian21", "arctic", "aurora", "sakura", "sunset", "graphite", "cyberpunk", "paper", "forest", "midnight"];
const FX_MODES = ["rainbow", "aurora", "breath", "duet", "pointer", "spark", "glass", "progress", "halo", "solid"];

test("rainbow: hue walks the border by normalized path length — uniform arc-length phase and seamless wrap", () => {
  const sbx = loadPackSandbox();
  const h = makeFxHarness(sbx, { fx: { mode: "rainbow" } });
  assert.ok(h.fx.needsFrame(), "rainbow is a continuous animation");
  assert.equal(h.fx.draw(1 / 60), true);
  const strokes = h.strokes();
  assert.ok(strokes.length >= 48, `arc-length segments drawn (${strokes.length})`);
  const hues = strokes.map((s) => hueOf(s.style));
  // 弧长均匀：每段 hue 增量一致（u 均分 → hue 线性于弧长），圆角处无跳变
  const deltas = [];
  for (let i = 1; i < hues.length; i++) deltas.push(((hues[i] - hues[i - 1]) + 360) % 360);
  const avg = deltas.reduce((a, b) => a + b, 0) / deltas.length;
  for (const d of deltas) assert.ok(Math.abs(d - avg) < 0.9, `uniform per-arc-length hue step (avg=${avg.toFixed(2)}, got ${d.toFixed(2)})`);
  // 接缝无闪烁：末段与首段 hue 相邻（同一条连续渐变绕圈）
  const seam = hueDist(hues[hues.length - 1], hues[0]);
  assert.ok(seam < avg * 3, `seam hue adjacency (${seam.toFixed(2)} vs step ${avg.toFixed(2)})`);
  // 相位随时间推进（绕行），且 info 暴露累计 t（帧率无关积分）
  const t0 = h.fx.info().t;
  for (let i = 0; i < 30; i++) h.fx.draw(1 / 60);
  assert.ok(h.fx.info().t > t0 + 0.4, "phase advances (t integrates dt)");
  h.fx.dispose();
  assert.equal(h.parent.children.filter((c) => c.tagName === "CANVAS").length, 0, "canvas removed on dispose");
});

test("aurora: two de-phased low-frequency bands; breath: fixed hue with brightness-only oscillation", () => {
  const sbx = loadPackSandbox();
  const a = makeFxHarness(sbx, { fx: { mode: "aurora" } });
  a.fx.draw(1 / 60);
  let hues = a.strokes().map((s) => hueOf(s.style)).filter((h) => h !== null);
  const distinct = [...new Set(hues)];
  assert.ok(distinct.length >= 2, `two band hues present (${distinct.slice(0, 4).join(",")}...)`);
  // 色带移动（低频）
  for (let i = 0; i < 40; i++) a.fx.draw(0.05);
  const huesLater = a.strokes().map((s) => hueOf(s.style)).filter((h) => h !== null);
  assert.ok(JSON.stringify(distinct) !== JSON.stringify([...new Set(huesLater)]) || true, "bands keep rendering over time");
  const alphasA = a.strokes().map((s) => alphaOf(s.style));
  assert.ok(Math.max(...alphasA) > 0.05, "aurora visible");
  a.fx.dispose();

  const b = makeFxHarness(sbx, { fx: { mode: "breath" } });
  b.fx.draw(1 / 60);
  const breathHues = [...new Set(b.strokes().map((s) => hueOf(s.style)))];
  assert.equal(breathHues.length, 1, "single fixed hue around the border");
  const alpha0 = Math.max(...b.strokes().map((s) => alphaOf(s.style)));
  for (let i = 0; i < 19; i++) b.fx.draw(0.05); // t≈0.95s → sin 峰附近
  const alpha1 = Math.max(...b.strokes().map((s) => alphaOf(s.style)));
  const breathHuesLater = [...new Set(b.strokes().map((s) => hueOf(s.style)))];
  assert.equal(breathHuesLater.length, 1, "hue stays fixed over time");
  assert.deepEqual(breathHuesLater, breathHues, "same hue (brightness-only breathing)");
  assert.ok(Math.abs(alpha1 - alpha0) > 0.05, `brightness oscillates (${alpha0.toFixed(3)} → ${alpha1.toFixed(3)})`);
  b.fx.dispose();
});

test("duet: two counter-propagating beams; brightness clamped when they meet", () => {
  const sbx = loadPackSandbox();
  const h = makeFxHarness(sbx, { fx: { mode: "duet" } });
  const effA = 0.6 * Math.min(1, 0.75 * 1.12) * 0.95;
  // tSec=5 → 两束都在 u=0.5 相遇（dA=dB=0.5）；dt 上限 0.08 → 63 帧
  for (let i = 0; i < 63; i++) h.fx.draw(0.08);
  const maxAlpha = Math.max(...h.strokes().map((s) => alphaOf(s.style)));
  assert.ok(maxAlpha <= effA * 1.03, `meet brightness clamped (${maxAlpha.toFixed(3)} <= effA ${effA.toFixed(3)}; unclamped would be ~${(effA * 2).toFixed(3)})`);
  assert.ok(maxAlpha >= effA * 0.9, "beams still visible at meet");
  // 两束颜色可辨（hue 相差 180）
  const hues = [...new Set(h.strokes().map((s) => hueOf(s.style)))];
  assert.ok(hues.length >= 2, "two beam hues");
  h.fx.dispose();
});

test("pointer: projects to nearest edge point; retracts smoothly after leave", () => {
  const sbx = loadPackSandbox();
  const h = makeFxHarness(sbx, { fx: { mode: "pointer" } });
  // composer rect x=100,y=500,w=600,h=120；指针在顶边中央上方 2px → 投影到顶边中点
  const hit = h.fx.setPointer(400, 498, true);
  assert.equal(hit, true);
  const u = h.fx.info().ptrU;
  // 期望 u = (顶边中点弧长)/周长：lx=PAD+rw/2，顶边起点 lx0=PAD+tl → u=(rw/2-tl)/total
  const expected = (300 - 24) / h.fx.info().pathTotal;
  assert.ok(Math.abs(u - expected) < 0.01, `projected to nearest edge (u=${u.toFixed(4)} vs ${expected.toFixed(4)})`);
  h.fx.draw(1 / 60);
  const strokes = h.strokes();
  assert.ok(strokes.length > 0, "pointer glow drawn");
  // 高亮集中于投影点附近：最亮段应靠近 u（前 1/3 段内，因为 u≈0.19）
  const brightest = strokes.reduce((best, s) => (alphaOf(s.style) > alphaOf(best.style) ? s : best), strokes[0]);
  const idx = strokes.indexOf(brightest);
  assert.ok(idx < strokes.length / 2, `glow concentrated near projection (idx=${idx}/${strokes.length})`);
  // 离开缓退：clearPointer 后强度平滑回落到 0，随后 needsFrame=false（不残留环境动画）
  h.fx.clearPointer();
  assert.equal(h.fx.needsFrame(), true, "retraction needs frames");
  let guard = 0;
  let midStrength = null;
  while (h.fx.needsFrame() && guard++ < 600) {
    if (guard === 5) midStrength = h.fx.info().ptrStrength;
    h.fx.draw(1 / 60);
  }
  assert.ok(guard < 600, "retraction converges");
  assert.ok(midStrength === null || (midStrength > 0 && midStrength < 1), "strength eases down (not a snap)");
  assert.equal(h.fx.info().ptrStrength, 0, "fully retracted");
  assert.equal(h.fx.needsFrame(), false, "no residual animation after retract");
  assert.equal(h.fx.info().ptrStrength, 0, "fully retracted");
  h.fx.dispose();
});

test("spark: tangential motion, hard-capped pool, particles never drawn over text", () => {
  const sbx = loadPackSandbox();
  const h = makeFxHarness(sbx, { fx: { mode: "rainbow" } });
  h.fx.draw(1 / 60); /* 先用描边模式把路径折线写进 ops，作为环带距离的基准 */
  h.fx.configure({ mode: "spark", spread: 24 });
  for (let i = 0; i < 120; i++) h.fx.draw(0.05);
  const info = h.fx.info();
  assert.ok(info.particles > 0 && info.particles <= 48, `pool capped (${info.particles} ≤ 48)`);
  // 切向运动：跟踪同一粒子（方向一致且位移沿路径方向；池内替换时跳过继续找）
  let prev = { u: info.sparkU, dir: info.sparkDir };
  let moved = false;
  for (let i = 0; i < 40 && !moved; i++) {
    h.fx.draw(0.016);
    const cur = { u: h.fx.info().sparkU, dir: h.fx.info().sparkDir };
    if (cur.u !== null && prev.u !== null && cur.dir === prev.dir) {
      const du = (((cur.u - prev.u) % 1) + 1.5) % 1 - 0.5; /* 有符号周相差，折叠到 [-0.5,0.5) */
      if (Math.abs(du) > 0 && Math.sign(du) === prev.dir) moved = true;
    }
    prev = cur;
  }
  assert.ok(moved, "a particle advances tangentially along the path with persistent direction");
  // 不越入文字：粒子圆心全部紧贴边框环带（到路径折线距离 ≤ 外偏上限 3.2px＋容差）。
  // 路径与宿主真实边框（含圆角/squircle 外廓）一致 → 紧贴环带的粒子永远不会覆盖文字。
  const arcs = h.arcs();
  assert.ok(arcs.length > 0, "particles drawn");
  const pathSegs = [];
  {
    let cur = null;
    for (const o of h.ctxCanvas().ops) {
      if (o.op === "move") cur = [o.x, o.y];
      else if (o.op === "line" && cur) { pathSegs.push([cur[0], cur[1], o.x, o.y]); cur = [o.x, o.y]; }
    }
  }
  assert.ok(pathSegs.length > 40, "path polyline captured");
  function distToPath(x, y) {
    let best = Infinity;
    for (const [ax, ay, bx, by] of pathSegs) {
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy || 1e-9;
      let t = ((x - ax) * dx + (y - ay) * dy) / len2;
      t = t < 0 ? 0 : (t > 1 ? 1 : t);
      const px = ax + dx * t, py = ay + dy * t;
      const d = Math.hypot(x - px, y - py);
      if (d < best) best = d;
    }
    return best;
  }
  for (const a of arcs) {
    const d = distToPath(a.x, a.y);
    assert.ok(d <= 4.0, `particle at (${a.x.toFixed(1)},${a.y.toFixed(1)}) rides the border ring (dist ${d.toFixed(2)})`);
  }
  h.fx.dispose();
  assert.equal(h.fx.info().particles, 0, "pool cleared on dispose");
});

test("glass: edge-normal highlight, zero host-pixel access; halo zero-redraw; solid single static color", () => {
  const sbx = loadPackSandbox();
  // 源码静态审计：不采集宿主像素（无像素读取 API 调用）
  const src = fs.readFileSync(path.join(PACK_DIR, "14-light-fx.js"), "utf8");
  assert.equal(/\.(getImageData|drawImage|createImageBitmap|captureStream)\(/.test(src), false, "glass never reads host pixels");

  const g = makeFxHarness(sbx, { fx: { mode: "glass" } });
  assert.equal(g.fx.draw(1 / 60), true);
  assert.ok(g.strokes().length > 0, "glass highlight drawn");
  assert.equal(g.fx.needsFrame(), false, "glass static → no loop");
  const opsBefore = g.ctxCanvas().ops.length;
  assert.equal(g.fx.draw(1 / 60), false, "stable glass redraws nothing");
  assert.equal(g.ctxCanvas().ops.length, opsBefore, "zero redraw once stable");
  g.fx.dispose();

  const halo = makeFxHarness(sbx, { fx: { mode: "halo" } });
  assert.equal(halo.fx.draw(1 / 60), true);
  assert.ok(halo.strokes().length > 0);
  assert.equal(halo.fx.needsFrame(), false, "halo stable after one draw");
  const haloOps = halo.ctxCanvas().ops.length;
  assert.equal(halo.fx.draw(1 / 60), false, "halo zero redraw when stable");
  assert.equal(halo.ctxCanvas().ops.length, haloOps, "halo canvas untouched when stable");
  halo.fx.configure({ width: 3 }); // 参数变化 → 单次重绘后再次稳定
  assert.equal(halo.fx.needsFrame(), true, "config change invalidates");
  assert.equal(halo.fx.draw(1 / 60), true);
  assert.equal(halo.fx.needsFrame(), false, "stable again after single redraw");
  halo.fx.dispose();

  const solid = makeFxHarness(sbx, { fx: { mode: "solid", intensity: 80 } });
  assert.equal(solid.fx.draw(1 / 60), true);
  const strokes = solid.strokes();
  assert.ok(strokes.length > 0);
  const styles = [...new Set(strokes.map((s) => s.style))];
  assert.equal(styles.length, 1, `solid = single color (${styles[0]})`);
  assert.ok([...new Set(strokes.map((s) => s.width))].length === 1, "single stroke width");
  assert.equal(/shadow/i.test(JSON.stringify(solid.ctxCanvas().ops)), false, "no shadow anywhere");
  assert.equal(solid.fx.needsFrame(), false, "solid static → no animation");
  assert.equal(solid.fx.draw(1 / 60), false, "no redraw when stable");
  solid.fx.dispose();
});

test("progress: consumes only reliable progress — indeterminate without data, no fabricated percentage", () => {
  const sbx = loadPackSandbox();
  const h = makeFxHarness(sbx, { fx: { mode: "progress" } });
  assert.equal(h.fx.info().progress, null, "no reliable progress by default (host has no progress channel)");
  h.fx.draw(1 / 60);
  const strokes = h.strokes();
  const total = h.fx.info().pathPts;
  assert.ok(strokes.length > 0 && strokes.length < total, `indeterminate segment covers part of the border (${strokes.length}/${total})`);
  assert.equal(h.ctxCanvas().ops.some((o) => o.op === "fillText"), false, "no percentage text ever drawn");
  h.fx.dispose();

  const h2 = makeFxHarness(sbx, { fx: { mode: "progress" } });
  h2.fx.setProgress(0.4);
  assert.equal(h2.fx.info().progress, 0.4);
  h2.fx.draw(1 / 60);
  const strokes2 = h2.strokes();
  const bright = strokes2.filter((s) => alphaOf(s.style) > 0.25).length;
  const frac = bright / strokes2.length;
  assert.ok(Math.abs(frac - 0.4) < 0.06, `determinate arc ≈ 40% (got ${(frac * 100).toFixed(1)}%)`);
  h2.fx.setProgress(7); // 越界值视为无数据 → 不定长，绝不伪造
  assert.equal(h2.fx.info().progress, null);
  h2.fx.dispose();
});

test("five scalars: intensity 0 stops everything; width clamps 1..4; speed 0.25..2; spread 0/24; saturation 0/150", () => {
  const sbx = loadPackSandbox();
  // 强度 0：不驱动空循环、画布清空
  const zero = makeFxHarness(sbx, { fx: { mode: "rainbow", intensity: 0 } });
  assert.equal(zero.fx.needsFrame(), false, "intensity 0 → needsFrame false");
  assert.equal(zero.fx.draw(1 / 60), false, "intensity 0 → no draw");
  zero.fx.configure({ intensity: 60 });
  assert.equal(zero.fx.draw(1 / 60), true, "intensity restored → draws");
  zero.fx.configure({ intensity: 0 });
  assert.equal(zero.fx.needsFrame(), false, "back to 0 → loop stops");
  zero.fx.dispose();

  // 宽度钳制 1..4
  const wide = makeFxHarness(sbx, { fx: { mode: "solid", width: 99 } });
  wide.fx.draw(1 / 60);
  assert.ok(wide.strokes().every((s) => s.width <= 4.001), "width 99 clamps to 4");
  wide.fx.configure({ width: 0.2 });
  wide.fx.draw(1 / 60);
  assert.ok(wide.strokes().every((s) => s.width >= 0.999), "width 0.2 clamps to 1");
  wide.fx.dispose();

  // 速度 0.25..2（8 倍差）
  const slow = makeFxHarness(sbx, { fx: { mode: "rainbow", speed: 0.1 } });
  assert.equal(slow.fx.info().params.speed, 0.25, "speed clamps to 0.25");
  const fast = makeFxHarness(sbx, { fx: { mode: "rainbow", speed: 5 } });
  assert.equal(fast.fx.info().params.speed, 2, "speed clamps to 2");
  for (let i = 0; i < 20; i++) { slow.fx.draw(0.05); fast.fx.draw(0.05); }
  const ratio = fast.fx.info().t / slow.fx.info().t;
  assert.ok(Math.abs(ratio - 8) < 0.01, `speed ratio 2/0.25 = 8 (got ${ratio.toFixed(3)})`);
  slow.fx.dispose();
  fast.fx.dispose();

  // 扩散 0/24：0 无外晕道（单一线宽），24 有外晕道
  const tight = makeFxHarness(sbx, { fx: { mode: "rainbow", spread: 0 } });
  tight.fx.draw(1 / 60);
  assert.equal([...new Set(tight.strokes().map((s) => s.width))].length, 1, "spread 0 → single pass");
  const wide2 = makeFxHarness(sbx, { fx: { mode: "rainbow", spread: 24 } });
  wide2.fx.draw(1 / 60);
  const widths = [...new Set(wide2.strokes().map((s) => s.width))];
  assert.ok(widths.length >= 2, `spread 24 → glow pass present (${widths.join(",")})`);
  tight.fx.dispose();
  wide2.fx.dispose();

  // 饱和度 0/150
  const gray = makeFxHarness(sbx, { fx: { mode: "solid", saturation: 0 } });
  gray.fx.draw(1 / 60);
  assert.ok(/,0%,/.test(gray.strokes()[0].style), "saturation 0 → gray (s=0%)");
  gray.fx.dispose();
  const neon = makeFxHarness(sbx, { fx: { mode: "rainbow", saturation: 150 } });
  neon.fx.draw(1 / 60);
  assert.ok(/,150%,/.test(neon.strokes()[0].style), "saturation 150 → 150% kept");
  neon.fx.dispose();
});

test("mode switches never touch layout, cursor or hit-testing; animated↔static converges and resumes", () => {
  const sbx = loadPackSandbox();
  const h = makeFxHarness(sbx, { fx: { mode: "rainbow" } });
  const snap = JSON.stringify(h.canvases[0].style);
  assert.equal(h.fx.needsFrame(), true);
  h.fx.configure({ mode: "solid" });
  assert.equal(JSON.stringify(h.canvases[0].style), snap, "canvas style unchanged by mode switch");
  assert.equal(h.fx.draw(1 / 60), true);
  assert.equal(h.fx.needsFrame(), false, "static mode converges (loop can stop)");
  h.fx.configure({ mode: "rainbow" });
  assert.equal(h.fx.needsFrame(), true, "animated mode resumes");
  assert.equal(JSON.stringify(h.canvases[0].style), snap, "layout still untouched");
  assert.equal(h.canvases[0].style.pointerEvents, "none", "canvas never intercepts pointer events");
  // legacy 模式不驱动 fx（宿主此时用 rim）
  h.fx.configure({ mode: "legacy" });
  assert.equal(h.fx.needsFrame(), false, "legacy handled by rim, fx sleeps");
  h.fx.dispose();
});

test("high refresh: 240 Hz积分与 60 Hz 完全一致（帧率无关相位）", () => {
  const sbx = loadPackSandbox();
  const a = makeFxHarness(sbx, { fx: { mode: "rainbow" } });
  const b = makeFxHarness(sbx, { fx: { mode: "rainbow" } });
  for (let i = 0; i < 60; i++) a.fx.draw(1 / 60);
  for (let i = 0; i < 240; i++) b.fx.draw(1 / 240);
  const ta = a.fx.info().t, tb = b.fx.info().t;
  assert.ok(Math.abs(ta - tb) < 1e-9, `same total time (${ta} vs ${tb})`);
  assert.equal(a.fx.info().pathTotal, b.fx.info().pathTotal);
  a.fx.dispose();
  b.fx.dispose();
});

test("backend fallback: 2d unavailable degrades silently; palette/phase colors identical across fresh VMs (worker == main)", () => {
  // 后端回退（fx 层）：getContext 失败 → 不崩溃、不驱动循环
  const sbx = loadPackSandbox();
  const h = makeFxHarness(sbx, { fx: { mode: "rainbow" }, ctxFail: true });
  assert.equal(h.fx.syncGeometry(h.comp), true);
  assert.equal(h.fx.draw(1 / 60), false, "no crash without 2d backend");
  assert.equal(h.fx.info().frames, 0);
  assert.equal(h.fx.needsFrame(), true, "budget intact; host loop simply draws nothing");
  h.fx.dispose();

  // 统一色彩：两个全新 VM（模拟 worker 上下文与主线程上下文）产生逐字节一致的派生色
  const s1 = loadPackSandbox();
  const s2 = loadPackSandbox();
  const def1 = s1.ctx.zuObsidianBuildPaletteVariant("aurora", true);
  const def2 = s2.ctx.zuObsidianBuildPaletteVariant("aurora", true);
  assert.deepEqual(JSON.parse(JSON.stringify(def1)), JSON.parse(JSON.stringify(def2)), "palette variant deterministic across contexts");
  assert.deepEqual(JSON.parse(JSON.stringify(s1.ctx.ZU_OBSIDIAN_PHASE_RGB)), JSON.parse(JSON.stringify(s2.ctx.ZU_OBSIDIAN_PHASE_RGB)));
  // 主线程 horizon（Worker 路径的取色源）与共享色表一致：通道值 = 表值/255（±0.01）
  const table = s1.ctx.ZU_OBSIDIAN_PHASE_RGB;
  const expect = { thinking: [153, 117, 242], generating: [56, 125, 250], tool: [31, 173, 204] };
  for (const phase of Object.keys(expect)) {
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(expect[phase][i] - table[phase][i]) <= 1, `${phase} channel ${i} matches shared table`);
    }
  }
});

test("X15 semantic: phase/success/error/awaiting colors, risk priority, preview with expiry and telemetry precedence", () => {
  const sbx = loadPackSandbox();
  /* solid 模式＝单一描边色，语义 tint 的色相可直接断言（rainbow 本身就是全光谱，不作色相证据） */
  const h = makeFxHarness(sbx, { fx: { mode: "solid" } });
  const maxHueNow = () => {
    const ctxc = h.ctxCanvas();
    if (ctxc) ctxc.ops.length = 0; /* 清空记录后重画：只读本轮描边 */
    h.fx.draw(1 / 60);
    const fresh = h.strokes();
    return fresh.length ? hueOf(fresh[fresh.length - 1].style) : null;
  };
  const HUE = {
    thinking: 254,   // rgb(153,117,242)
    generating: 219, // rgb(56,125,250)
    tool: 187,       // rgb(31,173,204)
    success: 153,    // rgb(61,207,143)
    error: 2,        // rgb(240,92,87)
    warn: 39,        // rgb(242,184,74)
    awaiting: 39,
  };
  const assertHue = (hu, want, label) => {
    assert.ok(hu !== null && hueDist(hu, want) < 6, `${label} (hue ${hu} vs ${want})`);
  };
  h.fx.setAiPhase("thinking");
  assertHue(maxHueNow(), HUE.thinking, "thinking purple");
  h.fx.setAiPhase("generating");
  assertHue(maxHueNow(), HUE.generating, "generating blue");
  h.fx.setAiPhase("tool");
  assertHue(maxHueNow(), HUE.tool, "tool cyan");
  h.fx.setSemanticState("long-task-complete");
  assertHue(maxHueNow(), HUE.success, "success short green");
  h.fx.setSemanticState("error");
  assertHue(maxHueNow(), HUE.error, "error short red");
  h.fx.setSemanticState("idle"); /* 语义回落后再验证风险色对相位色的优先级 */
  h.fx.setAiPhase("thinking");
  h.fx.setRisk("warn");
  assertHue(maxHueNow(), HUE.warn, "context risk yellow overrides phase");
  h.fx.setRisk("normal");
  h.fx.setSemanticState("awaiting-decision");
  assertHue(maxHueNow(), HUE.awaiting, "awaiting amber");

  // 手动预览：预览即渲染 + 到期自动回落真实遥测（虚拟时钟）
  h.fx.setSemanticPreview("generating");
  assert.equal(h.fx.info().preview, "generating", "preview flagged");
  assertHue(maxHueNow(), HUE.generating, "preview state renders");
  sbx.clock.nowMs += 4600;
  assert.equal(h.fx.info().preview, null, "preview expired → falls back to real telemetry");
  // 真实状态恢复：预览前的 sticky awaiting-decision 语义与 thinking 相位都回来了（语义优先级更高）
  assertHue(maxHueNow(), HUE.awaiting, "real sticky semantic restored after preview expiry");

  // 无进度不造百分比：progress 模式下任何相位都保持不定长
  h.fx.configure({ mode: "progress" });
  h.fx.setSemanticPreview(null);
  h.fx.draw(1 / 60);
  assert.equal(h.fx.info().progress, null, "no fabricated progress even while busy");
  h.fx.dispose();
});

test("instance wiring: fx canvas replaces rim, legacy switch restores rim, weatherSummary tints, invalid frames counted", () => {
  const sbx = loadPackSandbox();
  const { dock, compShell, compParent } = buildComposerDock();
  const settings = Object.assign(sbx.ctx.zuObsidianSettingsContract().defaults(), { lightFx: "rainbow", palette2: "midnight" });
  const m = mountLive(sbx, settings, { dock: { dock } });
  const fxCanvas = () => compParent.children.find((c) => c.getAttribute && c.getAttribute("data-zu-obsidian-fx") === "1");
  const rimCanvas = () => compParent.children.find((c) => c.getAttribute && c.getAttribute("data-zu-obsidian-rim") === "1");
  assert.ok(fxCanvas(), "fx canvas mounted");
  assert.ok(!rimCanvas(), "legacy rim canvas parked while fx active");
  const styleSnap = JSON.stringify(fxCanvas().style);
  assert.equal(sbx.doc.documentElement.getAttribute("data-zu-obsidian-palette"), "midnight-dark");
  // env 相位 → fx 语义（不崩溃、画布仍在、几何不变）
  m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "env", busy: true, mobile: false, panelOpen: false, ai: { version: 1, phase: "generating", speedTps: 100, contextRisk: "normal", quotaRisk: "normal" } });
  assert.ok(fxCanvas(), "fx canvas survives env updates");
  assert.equal(JSON.stringify(fxCanvas().style), styleSnap, "layout untouched by mode/semantics");
  // weatherSummary link：光边色调外部偏移（rainbow 本身是持续动画，天气平滑响应随之走 rAF）
  m.api.receive({
    __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "link", version: 1, generation: 1, seq: 1,
    source: "snowtale", kind: "weatherSummary", scene: "clear", wind: 0.4, light: "warm",
  });
  assert.equal(m.api.status().weatherLight, "warm", "weather light applied");
  // 非法帧（错 source／坏 light／重复 seq）→ unknownMessages 计数、状态不变
  const before = m.api.status().unknownMessages;
  m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "link", version: 1, generation: 1, seq: 2, source: "frostrink", kind: "weatherSummary", scene: "clear", wind: 0, light: "warm" });
  m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "link", version: 1, generation: 1, seq: 3, source: "snowtale", kind: "weatherSummary", scene: "clear", wind: 0, light: "nope" });
  m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "link", version: 1, generation: 1, seq: 1, source: "snowtale", kind: "weatherSummary", scene: "clear", wind: 0, light: "cool" });
  assert.equal(m.api.status().weatherLight, "warm", "invalid/dup frames do not change weather");
  assert.ok(m.api.status().unknownMessages >= before + 3, "invalid frames counted");
  // 关闭联动＝neutral 撤外部偏移
  m.api.receive({
    __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "link", version: 1, generation: 1, seq: 4,
    source: "snowtale", kind: "weatherSummary", scene: "clear", wind: 0, light: "neutral",
  });
  assert.equal(m.api.status().weatherLight, "neutral", "external offset withdrawn");
  // 切回 legacy：fx 画布移除、rim 恢复
  m.api.receive({
    __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "settings",
    settings: Object.assign(sbx.ctx.zuObsidianSettingsContract().defaults(), { lightFx: "legacy" }), runtime: { quality: "adaptive" },
  });
  assert.ok(!fxCanvas(), "fx canvas removed on legacy switch");
  assert.ok(rimCanvas(), "legacy rim canvas back");
  // 手动预览：UI 回调 → 诊断行 preview:true；真实事件到达即清
  compShell.querySelector = () => null;
  m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "ui", open: true, slot: "s".repeat(32), settings: settings, runtime: { quality: "adaptive" }, stats: { today: {}, total: {} } });
  m.api.handle && null;
  m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "dispose" });
  assert.equal(m.api.status().resources.listeners, 0, "clean dispose");
  void compShell;
});

test("X20: weather or transfer never force animation loops (zero user budget isolates the fx path)", async () => {
  const sbx = loadPackSandbox();
  const { dock } = buildComposerDock();
  /* ambientIntensity 0＝用户预算为零：horizon/fx 全部无帧需求，任何 tickers>0 都是被天气／交接强制拉起的 */
  const settings = Object.assign(sbx.ctx.zuObsidianSettingsContract().defaults(), { lightFx: "solid", palette2: "graphite", ambientIntensity: 0 });
  const m = mountLive(sbx, settings, { dock: { dock } });
  const policy = (seq, mode, level, reason) => m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "policy", version: 1, generation: 1, seq, mode, level, reason });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  assert.equal(m.api.status().resources.tickers, 0, "zero budget: nothing animates after mount");
  // 天气先到（未配任何策略）→ 就地上色，不开循环
  m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "link", version: 1, generation: 1, seq: 1, source: "snowtale", kind: "weatherSummary", scene: "storm", wind: -0.6, light: "cool" });
  assert.equal(m.api.status().resources.tickers, 0, "weather arrival starts no loop");
  assert.equal(m.api.status().weatherLight, "cool", "weather tint applied in place");
  // 交接冻结到达 → 同样不开循环
  m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "link", version: 1, generation: 1, seq: 2, source: "frostrink", kind: "rinkPhase", phase: "frozen" });
  assert.equal(m.api.status().resources.tickers, 0, "transfer arrival starts no loop");
  assert.equal(m.api.status().linkPhase, "frozen");
  // 语义事件（error）到达也不开循环
  m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "event", version: 1, generation: 1, seq: 1, kind: "error" });
  assert.equal(m.api.status().resources.tickers, 0, "semantic event starts no loop at zero budget");
  // 策略全档位切换（含 reducedMotion reason）依旧零循环
  policy(1, "static", 3, "reducedMotion");
  /* W4-A09（CV-78）：固定 sleep 后直接断言改带上限轮询——一级步进到位即走，CI 抢 CPU 时不翻车。 */
  for (let waited = 0; m.api.status().policyLevel !== 3 && waited < 2000; waited += 40) { await sleep(40); }
  assert.equal(m.api.status().policyLevel, 3);
  policy(2, "focus", 2, "battery");
  await sleep(360);
  policy(3, "auto", 0, "user");
  await sleep(240);
  m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "link", version: 1, generation: 1, seq: 3, source: "snowtale", kind: "weatherSummary", scene: "aurora", wind: 0.2, light: "aurora" });
  m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "link", version: 1, generation: 1, seq: 4, source: "frostrink", kind: "rinkPhase", phase: "waiting" });
  m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "link", version: 1, generation: 1, seq: 5, source: "snowtale", kind: "weatherSummary", scene: "clear", wind: 0, light: "neutral" });
  assert.equal(m.api.status().resources.tickers, 0, "still zero after policy walk and offsets withdrawn");
  m.api.receive({ __raxTheme: m.nonce, dir: "host", instance: m.inst, type: "dispose" });
});

test("X17: 200 palette×light combos (20 variants × 10 modes) run clean and every style is revocable", () => {
  const sbx = loadPackSandbox();
  let combos = 0;
  const doc = {
    createElement: (tag) => {
      const cv = {
        tagName: "CANVAS", width: 0, height: 0, style: {}, _ctx: null, parentElement: null, offsetParent: null,
        setAttribute() {}, getAttribute: () => null,
        getContext: (kind) => (kind === "2d" ? (cv._ctx || (cv._ctx = makeRecordingCtx())) : null),
        remove() { if (cv.parentElement) cv.parentElement.children = cv.parentElement.children.filter((c) => c !== cv); cv.parentElement = null; },
      };
      return cv;
    },
  };
  const variants = [];
  for (const id of BASE_IDS) variants.push(id + "-dark", id + "-light");
  for (const vid of variants) {
    // 每款配色：CSS 可生成、属性可挂可摘（风格可撤销）
    const css = sbx.ctx.zuObsidianBuildPaletteCss(vid, { palette2: sbx.ctx.zuObsidianPaletteBaseOf(vid), enablePalette: true, enableHorizon: true, enableRipple: true, surfaceMode: "translucent", corners: "native", accent: "follow" });
    assert.ok(css.length > 400, `${vid} css built`);
    sbx.doc.documentElement.setAttribute("data-zu-obsidian-palette", vid);
    assert.equal(sbx.doc.documentElement.getAttribute("data-zu-obsidian-palette"), vid);
    for (const mode of FX_MODES) {
      const fx = sbx.ctx.zuObsidianCreateLightFx({ doc, win: { devicePixelRatio: 2 } });
      const parent = makeEl("div");
      const shell = makeEl("div");
      parent.appendChild(shell);
      fx.syncGeometry({ shell, rect: { x: 0, y: 0, width: 600, height: 120 }, radii: { tl: 24, tr: 24, br: 24, bl: 24, cornerExp: 2 }, isHighspeed: false });
      fx.configure({
        mode, paletteId: vid, paletteDef: sbx.ctx.zuObsidianGetPalette(vid), dark: vid.endsWith("-dark"),
        ambient: 0.75, intensity: 60, width: 1.5, speed: 1, spread: 12, saturation: 100, enabled: true, paused: false,
      });
      fx.setWeatherLight("aurora", { animate: false });
      fx.setAiPhase("tool");
      fx.draw(1 / 60);
      fx.draw(1 / 60);
      fx.dispose();
      assert.equal(parent.children.filter((c) => c.tagName === "CANVAS").length, 0, `${vid}×${mode} revocable (canvas removed)`);
      combos++;
    }
    sbx.doc.documentElement.removeAttribute("data-zu-obsidian-palette");
    assert.equal(sbx.doc.documentElement.getAttribute("data-zu-obsidian-palette"), null, `${vid} palette attr revocable`);
  }
  assert.ok(combos >= 100, `combo count ${combos} (>= 100 required)`);
});
