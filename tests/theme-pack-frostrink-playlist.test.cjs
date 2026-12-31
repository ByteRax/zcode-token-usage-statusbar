"use strict";
/* FrostRink 播放列表独占测试（W4-A05，X07；IF-v2 §G + 05-RINK 播放列表）：
 * - 注册表 14 项与 01-config 槽位枚举构建时一致性（防漂移）；
 * - 严格键集 50 键：缺新键/越界槽位/非法权重时长一律拒绝；
 * - 新用户默认全选（plNNScene=NN、W=3、D=1、playlistMode=weighted）；一键加入八新场景；
 * - 顺序模式：槽序轮换、绕回、不重复当前项，tenure＝catalog 秒×槽位倍率（等比可复现）；
 * - 加权随机：排除当前项后按剩余权重抽取、单项可重复；固定种子下概率与序列可复现；
 * - 洗牌循环：一轮每项一次、跨轮首尾避同、权重只影响出场顺序；
 * - 空选拒绝起播（playlist_empty）＋修正设置后恢复；失效槽位只在运行中剔除；
 * - legacy 保持原六场：固定场不因截止切换、随机池不含八新场；
 * - 立即下一场：设置页按钮→宿主切场事务（合并、解冻取消未执行切换）；
 * - 100 次候选切换：相邻不重复、⊆启用集、全序列可复现（假时钟＋固定种子）。
 * 加载真包方式与 tests/theme-pack-frostrink-link.test.cjs 同构：夹具差异——
 * ① mount 用 50 键全量设置（严格键集）；② createSceneByKey/sceneFactoryAvailable 双锚点
 * 补丁注入桩场景并记录 opts.seed/opts.round（生产分片零改动）。 */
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

/* ---- 规格与注册表（node 侧直载，构建时一致性检查）---- */
function loadSpecAndRegistry() {
  const sb = { window: undefined };
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/01-config.js"), "utf8"), sb, { filename: "01-config.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/17-scene-registry.js"), "utf8"), sb, { filename: "17-scene-registry.js" });
  /* vm 域对象 → 测试域纯数据（deepEqual 不做跨域原型比较）；contract 保留活函数 */
  return {
    spec: JSON.parse(JSON.stringify(sb.zuFrostRinkSettingsSpec())),
    defs: JSON.parse(JSON.stringify(sb.ZU_FR_SCENE_DEFS)),
    contract: sb.zuFrostRinkSettingsContract()
  };
}
const pad2 = (i) => (i < 10 ? "0" : "") + i;

/* catalog.json 的 scenes 表（只读输入，钉时长/帧率/顺序） */
const CATALOG_IDS = ["hockey", "fishing", "kite", "skating", "curling", "penguins", "delivery", "racing", "snowfight", "train", "repair", "camp", "bearfish", "blocks"];
const CATALOG_SECONDS = { hockey: 28, fishing: 34, kite: 30, skating: 30, curling: 32, penguins: 28, delivery: 28, racing: 36, snowfight: 32, train: 34, repair: 30, camp: 36, bearfish: 32, blocks: 30 };
const CATALOG_FPS = { hockey: 60, fishing: 20, kite: 24, skating: 30, curling: 30, penguins: 30, delivery: 30, racing: 60, snowfight: 30, train: 24, repair: 24, camp: 20, bearfish: 24, blocks: 24 };

test("注册表 14 项与 01-config 槽位枚举构建时一致（顺序/时长/帧率/槽位映射防漂移）", () => {
  const { spec, defs } = loadSpecAndRegistry();
  assert.equal(defs.length, 14, "注册表必须恰 14 项");
  assert.deepEqual(defs.map((d) => d.id), CATALOG_IDS, "注册表顺序＝catalog.scenes 顺序");
  assert.equal(new Set(defs.map((d) => d.id)).size, 14, "id 互异");
  for (const d of defs) {
    assert.equal(d.seconds, CATALOG_SECONDS[d.id], `${d.id} seconds 钉 catalog`);
    assert.equal(d.fps, CATALOG_FPS[d.id], `${d.id} fps 钉 catalog`);
    assert.ok(d.factory && d.nameZh && d.nameEn && d.action, `${d.id} 工厂键/名称/动作齐全`);
  }
  assert.deepEqual(spec.fields.playlistMode.values, ["legacy", "order", "weighted", "shuffle"]);
  assert.equal(spec.defaults.playlistMode, "weighted", "新用户默认 weighted");
  for (let i = 0; i < 14; i++) {
    const scene = spec.fields["pl" + pad2(i) + "Scene"], w = spec.fields["pl" + pad2(i) + "W"], d = spec.fields["pl" + pad2(i) + "D"];
    assert.deepEqual(scene, { type: "integer", min: -1, max: 13 }, `槽 ${i} scene 标量`);
    assert.deepEqual(w, { type: "integer", min: 1, max: 5 }, `槽 ${i} 权重标量`);
    assert.deepEqual(d, { type: "enum", values: ["0.75", "1", "1.5", "2"] }, `槽 ${i} 时长标量（小数枚举以字符串序列化，主进程 validateSchemaAsset 才可表达）`);
    assert.equal(spec.defaults["pl" + pad2(i) + "Scene"], i, `新用户默认全选：槽 ${i}＝下标 ${i}`);
    assert.equal(spec.defaults["pl" + pad2(i) + "W"], 3);
    assert.equal(spec.defaults["pl" + pad2(i) + "D"], "1");
    assert.equal(defs[i].id, CATALOG_IDS[i], `槽 ${i} 映射注册表下标 ${i}`);
  }
  /* legacy 随机池＝原六场（注册表前六项） */
  assert.deepEqual(defs.slice(0, 6).map((d) => d.id), ["hockey", "fishing", "kite", "skating", "curling", "penguins"]);
});

test("严格键集 50 键：缺新键/越界槽位/非法权重/非法时长倍率/未知模式一律拒绝", () => {
  const { contract } = loadSpecAndRegistry();
  const keys = Object.keys(contract.spec.fields);
  assert.equal(keys.length, 50, "7 原键＋playlistMode＋14×3 槽位＝50 键");
  const ok = contract.defaults();
  assert.equal(contract.validateSettings(ok), true);
  const mutate = (fn) => { const s = JSON.parse(JSON.stringify(ok)); fn(s); return contract.validateSettings(s); };
  assert.equal(mutate((s) => { delete s.pl00W; }), false, "缺槽位键拒绝");
  assert.equal(mutate((s) => { delete s.playlistMode; }), false, "缺 playlistMode 拒绝");
  assert.equal(mutate((s) => { s.pl00Scene = 14; }), false, "越界槽位拒绝");
  assert.equal(mutate((s) => { s.pl00Scene = -2; }), false, "低于 -1 拒绝");
  assert.equal(mutate((s) => { s.pl00Scene = 1.5; }), false, "非整数拒绝");
  assert.equal(mutate((s) => { s.pl07W = 0; }), false, "权重 <1 拒绝");
  assert.equal(mutate((s) => { s.pl07W = 6; }), false, "权重 >5 拒绝");
  assert.equal(mutate((s) => { s.pl07D = "1.2"; }), false, "时长倍率不在枚举拒绝");
  assert.equal(mutate((s) => { s.pl07D = 1.5; }), false, "时长倍率数字形态拒绝（存储为字符串枚举）");
  assert.equal(mutate((s) => { s.playlistMode = "random"; }), false, "未知模式拒绝");
  assert.equal(mutate((s) => { s.extra = 1; }), false, "多键拒绝（严格键集）");
  assert.equal(mutate((s) => { s.scene = "delivery"; }), false, "旧 scene 枚举不得写新值");
});

test("一键加入八新场景：空槽写入注册表 6..13，已在队列跳过，不产生重复", () => {
  const sb = { window: undefined };
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/01-config.js"), "utf8"), sb, { filename: "01-config.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/17-scene-registry.js"), "utf8"), sb, { filename: "17-scene-registry.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/20-scene-host.js"), "utf8"), sb, { filename: "20-scene-host.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/21-settings-ui.js"), "utf8"), sb, { filename: "21-settings-ui.js" });
  const d1 = JSON.parse(JSON.stringify(sb.zuFrostRinkSettingsContract().defaults()));
  for (let i = 0; i < 14; i++) d1["pl" + pad2(i) + "Scene"] = -1;  /* 旧用户形态（全空槽） */
  d1.playlistMode = "legacy";
  const added1 = sb.zuFrAddNewScenesToSlots(d1);
  assert.equal(added1.length, 8, "八场全部写入");
  for (let i = 6; i < 14; i++) assert.equal(d1["pl" + pad2(i) + "Scene"], i, `新场 ${i} 写入下标槽`);
  for (let i = 0; i < 6; i++) assert.equal(d1["pl" + pad2(i) + "Scene"], -1, "原六场槽保持空（legacy 行为不擅改）");
  assert.equal(sb.zuFrAddNewScenesToSlots(d1).length, 0, "重复点击为 no-op");
  const d2 = JSON.parse(JSON.stringify(sb.zuFrostRinkSettingsContract().defaults()));  /* 新用户全选形态 */
  assert.equal(sb.zuFrAddNewScenesToSlots(d2).length, 0, "全选时 no-op");
  const d3 = JSON.parse(JSON.stringify(sb.zuFrostRinkSettingsContract().defaults()));
  d3.pl06Scene = -1;  /* 槽 6 空 */
  d3.pl07Scene = 6;   /* delivery 已被拖到槽 7（互异保持） */
  const added3 = sb.zuFrAddNewScenesToSlots(d3);
  assert.deepEqual(Array.from(added3), [7], "只补缺失的 racing（delivery 已在队列）");
  assert.equal(d3.pl06Scene, 7, "racing 找到首个空槽（槽 6）写入");
  assert.equal(d3.pl07Scene, 6, "delivery 原位不动");
  const seen = new Set();
  for (let i = 0; i < 14; i++) { const v = d3["pl" + pad2(i) + "Scene"]; if (v !== -1) assert.ok(!seen.has(v), "互异保持"), seen.add(v); }
});

/* ---- 以下走真包 vm 挂载（假时钟＋固定 Math 种子＋桩场景） ---- */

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
    beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arc() {}, ellipse() {},
    stroke() {}, fill() {}, save() {}, restore() {}, setTransform() {}, scale() {}, translate() {},
    createLinearGradient() { return grad; }, createRadialGradient() { return grad; },
    fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1, lineCap: "butt", imageSmoothingEnabled: true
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
    documentElement: html, head, body, visibilityState: "visible", hidden: false, activeElement: body,
    createElement: (tag) => makeEl(tag),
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
    getComputedStyle(el) {
      if (el === html || el === body) {
        return { backgroundColor: "rgb(20, 24, 32)", color: "rgb(235, 240, 248)", display: "block", visibility: "visible", opacity: "1" };
      }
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

/* 确定性 Math：random 走 LCG，其余方法继承原生（场景内部 imul/pow 不受影响） */
function makeDeterministicMath(seed) {
  let state = seed >>> 0;
  const m = Object.create(Math);
  m.random = function () {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return ((state >>> 8) & 0xffffff) / 0x1000000;
  };
  m.__state = () => state;
  return m;
}

/* 与包内 zuFrSeedFor 一致的测试侧实现（交叉验证预生成种子） */
function seedFor(sessionSeed, sceneId, round) {
  let h = 2166136261 >>> 0;
  h = Math.imul(h ^ ((sessionSeed || 0) >>> 0), 16777619) >>> 0;
  const s = String(sceneId);
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  h = Math.imul(h ^ ((round || 0) >>> 0), 16777619) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
}
function makeRng(seed) {
  let b = seed >>> 0;
  return function () {
    b = (b + 1831565813) >>> 0;
    let c = Math.imul(b ^ (b >>> 15), 1 | b);
    c ^= c + Math.imul(c ^ (c >>> 7), 61 | c);
    return ((c ^ (c >>> 14)) >>> 0) / 4294967296;
  };
}

function assemblePackage(pkgId, version, patches) {
  if (pkgId === "frostrink.schema") {
    const cfgPath = path.join(ROOT, "src/theme-pack/frostrink/01-config.js");
    const sb = {};
    vm.createContext(sb);
    vm.runInContext(fs.readFileSync(cfgPath, "utf8"), sb, { filename: cfgPath });
    const spec = vm.runInContext('zuFrostRinkSettingsSpec()', sb);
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
    body = body.split(from).join(to);
  }
  return `/* raxbox-theme-pkg ${pkgId}@${version} */\n(function (__raxRequire, __raxExports) {\n"use strict";\n${body}\n})\n`;
}

/* 桩场景：满足宿主场景合同；记账 setups/resizes/disposes 供差值断言 */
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

/* 测试内源码补丁（只改内存里的包源）：stub 注入＋opts 记账＋可用性对桩放行。
 * 两锚点都在本租约独占文件 20-scene-host.js，生产文件零改动。 */
const CREATE_ANCHOR = "function createSceneByKey(key) {";
const CREATE_PATCHED = 'function createSceneByKey(key) { if (typeof window !== "undefined" && window.__zuStubScenes && window.__zuStubScenes[key]) { (window.__zuStubCalls = window.__zuStubCalls || []).push({ key: key, seed: currentSeed, round: sceneRoundOf(key) }); return window.__zuStubScenes[key]; }';
const AVAIL_ANCHOR = "function sceneFactoryAvailable(key) {";
const AVAIL_PATCHED = 'function sceneFactoryAvailable(key) { if (typeof window !== "undefined" && window.__zuStubScenes && window.__zuStubScenes[key]) return true;';
/* 运行时失效注入（r3）：集成态八场工厂俱在——「工厂缺失」不再可由槽位指向推出；
 * 确定性失效＝宿主锚点把 blocks 的工厂判 null（同 unknown_scene 隔离路径）。 */
const FACTORY_NULL_ANCHOR = "function zuFrFactoryOf(key) {";
const FACTORY_NULL_PATCHED = 'function zuFrFactoryOf(key) { if (key === "blocks") return null; /* 测试注入：blocks 运行时失效 */';

function loadFrostRinkInVm(dom, patches, mathSeed) {
  const schemaSrc = assemblePackage("frostrink.schema", SCHEMA_KEY.split("@")[1]);
  const packSrc = assemblePackage("frostrink", PKG_VERSION, [
    [CREATE_ANCHOR, CREATE_PATCHED],
    [AVAIL_ANCHOR, AVAIL_PATCHED],
    ...(patches || [])
  ]);
  const schemaSb = {};
  vm.createContext(schemaSb);
  const schemaFactory = vm.runInNewContext(schemaSrc, schemaSb, { filename: SCHEMA_KEY + ".js" });
  const schemaExports = {};
  schemaFactory(() => { throw new Error("unexpected require"); }, schemaExports);

  const mathObj = makeDeterministicMath(mathSeed === undefined ? 20261230 : mathSeed);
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
    Math: mathObj, Date, Number, String, Boolean, Array, Object, Error, RegExp, JSON, parseInt, parseFloat, isFinite, isNaN
  });
  vm.createContext(packSb);
  const packFactory = vm.runInNewContext(packSrc, packSb, { filename: "frostrink@" + PKG_VERSION + ".js" });
  const packExports = {};
  packFactory((dep) => {
    if (dep === SCHEMA_KEY) return schemaExports;
    throw new Error("unknown dependency: " + dep);
  }, packExports);
  return { schema: schemaExports.schema, pkg: packExports.pkg, mathObj, context: packSb };
}

function makeBoot(posted, overrides) {
  return Object.assign({
    instance: INSTANCE_ID, nonce: NONCE_ID, themeId: "frostrink", version: PKG_VERSION,
    lang: "zh", lockDigest: LOCK_DIGEST,
    tokens: { scene: { z: 200 }, color: { bg: "#141820", fg: "#ebf0f8", accent: "#38bdf8" } },
    post: (msg2) => posted.push(msg2)
  }, overrides || {});
}

function msg(type, extra) {
  return Object.assign({ __raxTheme: NONCE_ID, dir: "host", instance: INSTANCE_ID, type }, extra || {});
}

function baseSettings() {
  /* 新用户全量默认（50 键），idle 10s 便于快进 */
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
  /* map: { slotIndex: [registryIdx, weight, mult] } → 50 键设置，未列槽位清空 */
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

/* 场景切换序列：按 250ms 步进 pump，记录 diag.scene 的变化（上限 maxSwitch 次切换即停） */
function driveSwitches(dom, msTotal, maxSwitch) {
  const seq = [];
  let last = diagOf(dom) ? diagOf(dom).scene : null;
  seq.push(last);
  let done = 0;
  const stepMs = 250;
  let elapsed = 0;
  while (elapsed < msTotal && (maxSwitch === undefined || done < maxSwitch)) {
    dom.pump(stepMs);
    elapsed += stepMs;
    const d = diagOf(dom);
    if (d && d.scene !== last) { last = d.scene; seq.push(last); done++; }
  }
  return seq;
}

function rinkReports(posted) {
  return posted.filter((m) => m.type === "linkReport" && m.kind === "rinkPhase");
}

const REG = { hockey: 0, fishing: 1, kite: 2, skating: 3, curling: 4, penguins: 5, delivery: 6, racing: 7, snowfight: 8, train: 9, repair: 10, camp: 11, bearfish: 12, blocks: 13 };
const ID_OF = CATALOG_IDS;

function makeWorld(mathSeed, extraPatches) {
  const dom = makeFakeDom();
  const posted = [];
  const { pkg } = loadFrostRinkInVm(dom, extraPatches || [], mathSeed);
  const inst = pkg.activate(makeBoot(posted));
  return { dom, posted, pkg, inst };
}

test("顺序模式：槽序轮换绕回、不重复当前项；tenure＝catalog 秒×槽位倍率（等比可复现）", () => {
  const { dom, posted, inst } = makeWorld(7);
  const hockey = makeStubScene("hockey");
  const delivery = makeStubScene("delivery");
  dom.win.__zuStubScenes = { hockey, delivery };
  /* slot0=hockey(D=0.75→21s)、slot1=delivery(D=2→56s)，其余空 → 顺序 hockey→delivery→hockey… */
  assert.equal(mountLive(inst, dom, slotsOf({ 0: [REG.hockey, 3, 0.75], 1: [REG.delivery, 3, 2] }), true), true);
  assert.equal(fireIdle(dom), 1);
  dom.pump(6000);  /* 冻结完成 5.5s */
  assert.equal(diagOf(dom).frozen, true, "空闲后起播");
  const seq = driveSwitches(dom, 21 * 1000 + 5 * 1000 + 56 * 1000 + 5 * 1000, 3);
  assert.equal(seq[0], "hockey");
  assert.equal(seq[1], "delivery", "顺序下一个＝槽 1 的 delivery（不重复当前）");
  assert.equal(seq[2], "hockey", "绕回槽 0");
  const phases = rinkReports(posted).map((r) => r.phase);
  assert.deepEqual(phases.slice(0, 2), ["freezing", "frozen"], "首轮 waiting→freezing→frozen 两边沿");
  assert.ok(!phases.includes("thawing"), "顺序切场走 wipe 不解冻：无 thawing 边沿");
});

test("加权随机：排除当前项后按剩余权重抽取；单项可重复；概率归一化可复现", () => {
  /* 纯函数：归一化概率 */
  const sb = { window: undefined };
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/01-config.js"), "utf8"), sb, { filename: "01-config.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/17-scene-registry.js"), "utf8"), sb, { filename: "17-scene-registry.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/20-scene-host.js"), "utf8"), sb, { filename: "20-scene-host.js" });
  const entries = [
    { slot: 0, index: 0, id: "hockey", weight: 1, mult: 1 },
    { slot: 1, index: 1, id: "fishing", weight: 3, mult: 1 },
    { slot: 2, index: 2, id: "kite", weight: 5, mult: 1 }
  ];
  const p1 = JSON.parse(JSON.stringify(sb.zuFrPlaylistProbabilities(entries, null)));
  assert.ok(Math.abs(p1.reduce((a, b) => a + b.p, 0) - 1) < 1e-9, "概率和为 1");
  assert.deepEqual(p1.map((x) => x.id), ["hockey", "fishing", "kite"]);
  assert.ok(Math.abs(p1[0].p - 1 / 9) < 1e-9 && Math.abs(p1[1].p - 3 / 9) < 1e-9 && Math.abs(p1[2].p - 5 / 9) < 1e-9, "权重 1/3/5 → 1/9, 3/9, 5/9");
  const p2 = sb.zuFrPlaylistProbabilities(entries, "kite");
  assert.ok(Math.abs(p2.reduce((a, b) => a + b.p, 0) - 1) < 1e-9, "排除当前后重新归一");
  assert.ok(!p2.some((x) => x.id === "kite"), "当前项不在概率表");
  assert.ok(Math.abs(p2[0].p - 1 / 4) < 1e-9, "1/(1+3)");
  const p3 = sb.zuFrPlaylistProbabilities([entries[0]], "hockey");
  assert.equal(p3.length, 1, "单项排除后仍有一项（可重复）");
  assert.ok(Math.abs(p3[0].p - 1) < 1e-9, "单项 p=1");
});

test("100 次候选切换：相邻不重复、⊆启用集；同种子重放全序列一致（预生成可复现）", () => {
  function runOnce(mathSeed) {
    const world = makeWorld(mathSeed);
    const stubs = {};
    for (const id of ["hockey", "fishing", "kite"]) stubs[id] = makeStubScene(id);
    world.dom.win.__zuStubScenes = stubs;
    const settings = slotsOf({ 0: [REG.hockey, 1, 0.75], 1: [REG.fishing, 3, 0.75], 2: [REG.kite, 5, 0.75] });
    settings.playlistMode = "weighted";
    assert.equal(mountLive(world.inst, world.dom, settings, true), true);
    fireIdle(world.dom);
    world.dom.pump(6000);
    const seq = driveSwitches(world.dom, 100 * 22 * 1000 + 20 * 1000, 100);
    return seq;
  }
  const seq1 = runOnce(99);
  assert.ok(seq1.length >= 100, "驱动出 ≥100 次切换（实得 " + (seq1.length - 1) + "）");
  const enabled = new Set(["hockey", "fishing", "kite"]);
  for (let i = 1; i < seq1.length; i++) {
    assert.ok(enabled.has(seq1[i]), "切换目标 ⊆ 启用集: " + seq1[i]);
    assert.notEqual(seq1[i], seq1[i - 1], "相邻不重复（排除当前项）");
  }
  const seq2 = runOnce(99);
  assert.deepEqual(seq2.slice(0, seq1.length), seq1, "同种子重放：切换序列逐项一致");
  const seq3 = runOnce(100);
  assert.notDeepEqual(seq3.slice(0, 8), seq1.slice(0, 8), "异种子序列不同（种子确实进入抽取流）");
});

test("洗牌循环：一轮每项一次、跨轮首尾避同；加权洗牌权重只影响顺序（对拍纯函数）", () => {
  const sb = { window: undefined };
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/01-config.js"), "utf8"), sb, { filename: "01-config.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/17-scene-registry.js"), "utf8"), sb, { filename: "17-scene-registry.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/20-scene-host.js"), "utf8"), sb, { filename: "20-scene-host.js" });
  const entries = [
    { slot: 0, index: 0, id: "hockey", weight: 5, mult: 1 },
    { slot: 1, index: 1, id: "fishing", weight: 1, mult: 1 },
    { slot: 2, index: 2, id: "kite", weight: 1, mult: 1 },
    { slot: 3, index: 3, id: "skating", weight: 1, mult: 1 }
  ];
  /* 加权洗牌对拍：同 rng 流下与测试侧实现一致（权重=5 者按 Efraimidis–Spirakis 参与排序） */
  const rngA = makeRng(424242);
  const got = JSON.parse(JSON.stringify(sb.zuFrShuffleIds(entries, rngA, null)));
  const rngB = makeRng(424242);
  const keyed = entries.map((e) => ({ id: e.id, k: Math.pow(rngB() + 1e-12, 1 / Math.max(1, e.weight)) }));
  keyed.sort((a, b) => b.k - a.k);
  assert.deepEqual(got, keyed.map((x) => x.id), "加权洗牌实现与规格对拍一致");
  /* 跨轮首尾避同：上轮末项 avoid 不出现在下轮首位（≥2 项） */
  for (let seed = 1; seed <= 40; seed++) {
    const r1 = sb.zuFrShuffleIds(entries, makeRng(seed), null);
    const r2 = sb.zuFrShuffleIds(entries, makeRng(seed + 1000), r1[r1.length - 1]);
    assert.deepEqual(new Set(r2), new Set(["hockey", "fishing", "kite", "skating"]), "一轮恰为全项排列");
    assert.notEqual(r2[0], r1[r1.length - 1], "跨轮首尾避同");
  }

  /* 真宿主驱动：4 项洗牌 ≥12 次切换。宿主级可见不变量：
   * ① 播放流无相邻重复（跨轮首尾避同 ⇒ 任何相邻两次都不同）；
   * ② 覆盖均衡：任一 12 连窗内每项 ≥2 次（重排轮界会被 mount 首抽/冻结重抽预消耗错位，
   *    但每轮仍是全项排列——轮界级语义由上面纯函数对拍钉死） */
  const world = makeWorld(11);
  const stubs = {};
  for (const id of ["hockey", "fishing", "kite", "skating"]) stubs[id] = makeStubScene(id);
  world.dom.win.__zuStubScenes = stubs;
  const settings = slotsOf({ 0: [REG.hockey, 5, 0.75], 1: [REG.fishing, 1, 0.75], 2: [REG.kite, 1, 0.75], 3: [REG.skating, 1, 0.75] });
  settings.playlistMode = "shuffle";
  assert.equal(mountLive(world.inst, world.dom, settings, true), true);
  fireIdle(world.dom);
  world.dom.pump(6000);
  const picks = driveSwitches(world.dom, 14 * 22 * 1000 + 10 * 1000, 15).slice(1);
  assert.ok(picks.length >= 12, "驱动 ≥12 次切换（实得 " + picks.length + "）");
  for (let i = 1; i < picks.length; i++) {
    assert.notEqual(picks[i], picks[i - 1], `相邻不重复（跨轮首尾避同）@${i}: ${picks[i - 1]}→${picks[i]}`);
  }
  for (let start = 0; start + 12 <= picks.length; start += 4) {
    const window = picks.slice(start, start + 12);
    for (const id of ["hockey", "fishing", "kite", "skating"]) {
      assert.ok(window.includes(id), `12 连窗覆盖均衡（含 ${id}）: ${window.join(",")}`);
    }
  }
});

test("legacy 保持原六场：固定场不因截止自动切换；随机池不进八新场", () => {
  const world = makeWorld(21);
  const stubs = {};
  for (const id of CATALOG_IDS) stubs[id] = makeStubScene(id);
  world.dom.win.__zuStubScenes = stubs;
  const fixed = baseSettings();
  fixed.playlistMode = "legacy";
  fixed.scene = "kite";
  assert.equal(mountLive(world.inst, world.dom, fixed, true), true);
  fireIdle(world.dom);
  world.dom.pump(6000);
  const before = diagOf(world.dom).scene;
  const seq = driveSwitches(world.dom, 90 * 1000, 1);
  assert.equal(seq.length, 1, "固定场景 90s 内零自动切换（不因截止）");
  assert.equal(seq[0], "kite");

  const world2 = makeWorld(22);
  world2.dom.win.__zuStubScenes = stubs;
  const rnd = baseSettings();
  rnd.playlistMode = "legacy";
  rnd.scene = "random";
  assert.equal(mountLive(world2.inst, world2.dom, rnd, true), true);
  fireIdle(world2.dom);
  world2.dom.pump(6000);
  const seq2 = driveSwitches(world2.dom, 45 * 1000, 40);
  for (const s of seq2) assert.ok(CATALOG_IDS.slice(0, 6).includes(s), "legacy 随机只出原六场: " + s);
});

test("空选拒绝起播并提供恢复；失效槽位只在运行中剔除、重复声明只认首槽", () => {
  const world = makeWorld(31);
  const fishing = makeStubScene("fishing");
  world.dom.win.__zuStubScenes = { fishing };
  const empty = slotsOf({});
  empty.playlistMode = "weighted";
  assert.equal(mountLive(world.inst, world.dom, empty, true), true);
  fireIdle(world.dom);
  world.dom.pump(6500);
  const d0 = diagOf(world.dom);
  assert.equal(d0.frozen, false, "空选不起播");
  assert.equal(d0.sceneReason, "playlist_empty", "诊断给出停播原因");
  assert.equal(rinkReports(world.posted).length, 0, "无 freezing 边沿（停播而非卡死）");
  /* 修正槽位 → settings 消息 → 恢复起播 */
  const fixed = slotsOf({ 1: [REG.fishing, 3, 1] });
  fixed.playlistMode = "weighted";
  assert.equal(world.inst.handle(msg("settings", { settings: fixed })), true);
  fireIdle(world.dom);
  world.dom.pump(6500);
  assert.equal(diagOf(world.dom).frozen, true, "修正设置后恢复播放");
  assert.equal(diagOf(world.dom).scene, "fishing");
  assert.equal(fishing.setups, 1, "恢复＝新起一局，恰一次 setup");

  /* 失效槽位（blocks＝注册表内但工厂经宿主锚点注入「运行时失效」，运行中剔除）与重复
   * 声明（槽 2 重复 fishing）：只认首槽。越界值（99 等）连 schema 校验都过不了
   * （Core/包一致拒绝）；集成态八场俱在，「失效」必须确定性注入而非依赖工厂缺失 */
  const world2 = makeWorld(32, [[FACTORY_NULL_ANCHOR, FACTORY_NULL_PATCHED]]);
  const fish2 = makeStubScene("fishing");
  world2.dom.win.__zuStubScenes = { fishing: fish2 };
  const dirty = slotsOf({ 0: [REG.blocks, 3, 1], 1: [REG.fishing, 3, 1], 2: [REG.fishing, 5, 1] });
  dirty.playlistMode = "order";
  assert.equal(mountLive(world2.inst, world2.dom, dirty, true), true);
  fireIdle(world2.dom);
  world2.dom.pump(6500);
  const seq = driveSwitches(world2.dom, 4 * 40 * 1000, 5);
  for (const s of seq) assert.equal(s, "fishing", "失效/重复槽剔除后只剩 fishing");
  assert.ok(fish2.setups >= 3, "切场在发生（单一在场场景 diag 不变化，按 stub 记账验证）");
  assert.equal(fish2.disposes, fish2.setups - 1, "每次换场恰释放旧局一次（首局无 dispose）");
});

test("立即下一场：设置页按钮直达切场事务；在途合并（用户优先不重排）、解冻取消未执行切换", () => {
  const world = makeWorld(41);
  const hockey = makeStubScene("hockey");
  const delivery = makeStubScene("delivery");
  world.dom.win.__zuStubScenes = { hockey, delivery };
  const settings = slotsOf({ 0: [REG.hockey, 3, 0.75], 1: [REG.delivery, 3, 2] });
  settings.playlistMode = "order";
  assert.equal(mountLive(world.inst, world.dom, settings, true), true);
  fireIdle(world.dom);
  world.dom.pump(6000);
  /* 顺序模式：mount 挑槽 0（hockey）后，首次冻结重挑即推进到槽 1（delivery）——
   * order 每轮前进一位，首轮开局即占住槽 1，初始在播＝delivery */
  assert.equal(diagOf(world.dom).scene, "delivery");
  const baseSetups = hockey.setups + delivery.setups;
  const baseDisposes = hockey.disposes + delivery.disposes;

  /* 打开设置页并点击「立即下一场」按钮（键盘可达按钮 → onNextScene → requestNextScene(true)）。
   * 夹具无冒泡：click 事件以 btn 为 target 直派给挂监听的 slot（与真实 DOM 委托同语义）。 */
  const slotEl = world.dom.doc.querySelector('[data-zu-theme-slot="' + INSTANCE_ID + '"]') || world.dom.doc.createElement("div");
  if (!slotEl.parentNode) {
    slotEl.setAttribute("data-zu-theme-slot", INSTANCE_ID);
    world.dom.doc.body.appendChild(slotEl);
  }
  assert.equal(world.inst.handle(msg("ui", { open: true, slot: INSTANCE_ID, settings, runtime: { quality: "adaptive" } })), true);
  const btn = world.dom.makeEl("button");
  btn.setAttribute("data-theme-action", "next-scene");
  slotEl.appendChild(btn);
  const clickBtn = () => slotEl.dispatchEvent({ type: "click", target: btn });
  /* 合并窗口：两次点击零 pump 间隔（必落同一段 wipe 中点前）→ 合并为一次切换 */
  clickBtn();
  clickBtn();
  world.dom.pump(1500); /* 越过中点完成切换 */
  assert.equal(hockey.setups + delivery.setups - baseSetups, 1, "两次点击合并为一次切换");
  assert.equal(hockey.disposes + delivery.disposes - baseDisposes, 1, "旧场恰释放一次");
  assert.equal(diagOf(world.dom).scene, "hockey", "delivery 的下一场＝hockey（order 绕回）");

  /* wipe 中点后的用户触发：排队一次紧随切换（不吞请求；同步窗口内绝不立刻重建） */
  clickBtn();            /* wipe2 启动 */
  world.dom.pump(500);   /* 必已越过 wipe2 中点 → 换厂 2（hockey→delivery） */
  assert.equal(hockey.setups + delivery.setups - baseSetups, 2, "第二段切换完成");
  assert.equal(diagOf(world.dom).scene, "delivery");
  const setupsAfterSecond = hockey.setups + delivery.setups;
  clickBtn();            /* wipe2 尾段（已过中点）→ 排队紧随切换 */
  assert.equal(hockey.setups + delivery.setups, setupsAfterSecond, "排队瞬间不重建（同步窗口）");
  world.dom.pump(2200);  /* wipe2 完成 → wipe3 越过中点：排队请求恰兑现一次 */
  assert.equal(hockey.setups + delivery.setups - setupsAfterSecond, 1, "中点后用户触发在 wipe 完成后恰兑现一次");
  assert.equal(diagOf(world.dom).scene, "hockey", "order 模式下一场绕回＝hockey");

  /* 解冻取消未执行切换：wipe 请求后零 pump 间隔输入解冻 → 无换厂 */
  const setupsBefore = hockey.setups + delivery.setups;
  clickBtn();
  world.dom.composer.dispatchEvent({ type: "pointerdown", clientX: 200, clientY: 700, target: world.dom.composer });
  world.dom.pump(1500);
  assert.equal(hockey.setups + delivery.setups, setupsBefore, "解冻取消未执行切换（无 setup）");
  assert.equal(diagOf(world.dom).frozen, false, "输入已解冻");
});

test("设置变更（改权重/时长/其它槽）不重建当前局；种子＝hash(sessionSeed,sceneId,round) 可复现", () => {
  const world = makeWorld(51);
  const hockey = makeStubScene("hockey");
  const delivery = makeStubScene("delivery");
  world.dom.win.__zuStubScenes = { hockey, delivery };
  const settings = slotsOf({ 0: [REG.hockey, 3, 1], 1: [REG.delivery, 3, 1] });
  settings.playlistMode = "weighted";
  assert.equal(mountLive(world.inst, world.dom, settings, true), true);
  fireIdle(world.dom);
  world.dom.pump(6000);
  /* 加权首抽随种子确定，但不把用例钉在具体场次上：当前局从 diag 取，断言「该局不动」 */
  const cur = diagOf(world.dom).scene;
  assert.ok(cur === "hockey" || cur === "delivery", "首局 ∈ 启用集（实得 " + cur + "）");
  const curStub = cur === "hockey" ? hockey : delivery;
  assert.equal(curStub.setups, 1, "当前局恰建一次");
  const baseSetups = hockey.setups + delivery.setups;
  /* 拖动播放列表：改其它槽位/权重/时长各处 → 当前局不动 */
  const changed = JSON.parse(JSON.stringify(settings));
  changed.pl01W = 5;
  changed.pl01D = "2";
  changed.pl13Scene = REG.blocks;
  assert.equal(world.inst.handle(msg("settings", { settings: changed })), true);
  world.dom.pump(2000);
  assert.equal(hockey.setups + delivery.setups, baseSetups, "播放列表编辑不重建当前局");
  assert.equal(curStub.resizes, 0, "设置路径不触发重投影");
  assert.equal(diagOf(world.dom).scene, cur, "当前局标签不变");
  /* 预生成可复现种子：初始局 seed＝sessionSeed 原值（mount 即建局）；此后每局
   * seed＝hash(sessionSeed, sceneId, round)。sessionSeed＝freshSeed()＝LCG 第 2 次输出
   * （第 1 次被冰霜层 uid 消费），测试侧重放验证。 */
  const calls = () => (world.dom.win.__zuStubCalls || []);
  assert.ok(calls().length >= 1, "createSceneByKey 记账可用");
  const first = calls()[0];
  let state = 51 >>> 0, ss = 0;
  for (let k = 1; k <= 3; k++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    const r = ((state >>> 8) & 0xffffff) / 0x1000000;
    if (k === 2) ss = (Math.floor(r * 2147483000) + 1) >>> 0;
  }
  assert.equal(first.seed, ss, "初始局 seed＝sessionSeed 原值（mount 建局）");
  assert.equal(first.round, 0, "首局 round=0");
  /* 驱动一次 tenure 切场：换场进场局的 seed 必须＝hash(sessionSeed, sceneId, round) */
  world.dom.pump(30 * 1000 + 6 * 1000);
  const after = calls();
  assert.ok(after.length >= 2, "tenure 切场已发生");
  const second = after[after.length - 1];
  assert.equal(second.seed, seedFor(ss, second.key, second.round), "切场局 seed＝hash(sessionSeed,sceneId,round)（预生成可复现）");
});

/* ------------------------------------------------------------------ X08 面板内 14 槽位键盘排序与重开持久化（W4-A09-03 补测） */
test("[X08] 面板草稿槽位操作（21-settings-ui 纯函数）：↑↓ 整组交换三标量、边界／空槽／非 ±1 拒绝、勾选不产生重复、entries 只认首槽并剔除越界", () => {
  const sb = { window: undefined };
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/01-config.js"), "utf8"), sb, { filename: "01-config.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/17-scene-registry.js"), "utf8"), sb, { filename: "17-scene-registry.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/20-scene-host.js"), "utf8"), sb, { filename: "20-scene-host.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/21-settings-ui.js"), "utf8"), sb, { filename: "21-settings-ui.js" });
  const d = JSON.parse(JSON.stringify(sb.zuFrostRinkSettingsContract().defaults()));
  d.pl00Scene = 0; d.pl00W = 3; d.pl00D = "0.75";    /* 槽 0＝hockey */
  d.pl01Scene = 6; d.pl01W = 2; d.pl01D = "1.5";     /* 槽 1＝delivery */
  d.pl13Scene = 13; d.pl13W = 4; d.pl13D = "2";      /* 槽 13＝blocks */
  for (let i = 2; i < 13; i++) d["pl" + pad2(i) + "Scene"] = -1;
  /* ↓ 键（delta=+1）：delivery 与 hockey 整组互换——场景跟权重/时长一起走 */
  assert.equal(sb.zuFrMoveDraftSlot(d, 0, 1), true, "合法下移受理");
  assert.deepEqual([d.pl00Scene, d.pl00W, d.pl00D], [6, 2, "1.5"], "delivery 带参到槽 0");
  assert.deepEqual([d.pl01Scene, d.pl01W, d.pl01D], [0, 3, "0.75"], "hockey 带参到槽 1");
  /* ↑ 键移回；边界与非 ±1 一律拒绝且草稿不动 */
  assert.equal(sb.zuFrMoveDraftSlot(d, 1, -1), true, "合法上移受理");
  const snapshot = JSON.stringify(d);
  assert.equal(sb.zuFrMoveDraftSlot(d, 0, -1), false, "首槽上移越界拒绝");
  assert.equal(sb.zuFrMoveDraftSlot(d, 13, 1), false, "末槽下移越界拒绝");
  assert.equal(sb.zuFrMoveDraftSlot(d, 5, -1), false, "空槽不可移（源槽为空拒绝）");
  assert.equal(sb.zuFrMoveDraftSlot(d, 5, 1), false, "空槽不可移（delta=+1 同拒）");
  assert.equal(sb.zuFrMoveDraftSlot(d, 0, 0), false, "delta=0 拒绝");
  assert.equal(sb.zuFrMoveDraftSlot(d, 0, 2), false, "delta=2 拒绝");
  assert.equal(sb.zuFrMoveDraftSlot(d, 0, -2), false, "delta=−2 拒绝");
  assert.equal(JSON.stringify(d), snapshot, "全部拒绝路径草稿一字不变");
  /* 下移入空槽：三标量整组落位，空槽标量原样换出 */
  assert.equal(sb.zuFrMoveDraftSlot(d, 13, -1), true, "末槽上移入空槽受理");
  assert.deepEqual([d.pl12Scene, d.pl12W, d.pl12D], [13, 4, "2"], "blocks 带参落空槽 12");
  assert.deepEqual([d.pl13Scene, d.pl13W, d.pl13D], [-1, 3, "1"], "槽 13 变空（空标量整组换入）");
  /* 勾选去重：已在队列的场景再勾选不产生第二份 */
  const at = sb.zuFrDraftSceneAt(d, 6);
  assert.equal(sb.zuFrToggleDraftScene(d, 6, true), true, "重复勾选幂等受理");
  assert.equal(sb.zuFrDraftSceneAt(d, 6), at, "不换槽、不产生重复");
  assert.equal(sb.zuFrCountEnabledSlots(d), 3, "启用槽计数不变");
  /* 运行面兜底：重复声明只认首槽、越界槽值剔除（非法槽位进不了播放队列） */
  const dirty = sb.zuFrostRinkSettingsContract().defaults();
  dirty.pl00Scene = 3; dirty.pl03Scene = 3; dirty.pl04Scene = 99; dirty.pl05Scene = -1;
  const entries = JSON.parse(JSON.stringify(sb.zuFrPlaylistEntries(dirty, null)));
  assert.deepEqual(entries.filter((x) => x.id === "skating").map((x) => x.slot), [0], "重复 skating 只认首槽");
  assert.equal(entries.some((x) => x.index === 99 || x.index < 0), false, "越界槽值不进队列");
});

test("[X08] 面板内 14 槽位键盘排序与重开持久化：↑↓ 键整组移动三标量、首／末边界拒绝不改草稿、重开草稿==持久化、非法回填落默认草稿", () => {
  const world = makeWorld(61);
  const hockey = makeStubScene("hockey");
  const delivery = makeStubScene("delivery");
  world.dom.win.__zuStubScenes = { hockey, delivery };
  const settings = slotsOf({ 0: [REG.hockey, 3, "0.75"], 1: [REG.delivery, 2, "1.5"], 13: [REG.blocks, 4, "2"] });
  settings.playlistMode = "order";
  assert.equal(mountLive(world.inst, world.dom, settings, true), true);
  const slotEl = world.dom.doc.querySelector('[data-zu-theme-slot="' + INSTANCE_ID + '"]') || world.dom.doc.createElement("div");
  if (!slotEl.parentNode) {
    slotEl.setAttribute("data-zu-theme-slot", INSTANCE_ID);
    world.dom.doc.body.appendChild(slotEl);
  }
  assert.equal(world.inst.handle(msg("ui", { open: true, slot: INSTANCE_ID, settings, runtime: { quality: "adaptive" } })), true);
  const edits = () => world.posted.filter((m) => m.type === "edit");
  const lastEdit = () => edits()[edits().length - 1];
  /* 键盘可达的 ↑/↓ 按钮（aria-label 上移/下移）→ data-theme-action=slot-up/slot-down；
   * 夹具无冒泡：click 以 btn 为 target 直派给挂监听的 slot（与下一场用例同语义）。 */
  const clickAction = (action, slot) => {
    const b = world.dom.makeEl("button");
    b.setAttribute("data-theme-action", action);
    b.setAttribute("data-slot", String(slot));
    slotEl.appendChild(b);
    slotEl.dispatchEvent({ type: "click", target: b });
  };
  /* ↑ 键：槽 1 整组上移与槽 0 交换三标量 */
  clickAction("slot-up", 1);
  let e = lastEdit();
  assert.equal(e.valid, true, "移动后草稿仍有效");
  assert.deepEqual([e.settings.pl00Scene, e.settings.pl00W, e.settings.pl00D], [6, 2, "1.5"], "delivery 连权重/时长上移到槽 0");
  assert.deepEqual([e.settings.pl01Scene, e.settings.pl01W, e.settings.pl01D], [0, 3, "0.75"], "hockey 整组换到槽 1");
  /* 边界拒绝：首槽 ↑／末槽 ↓——编辑照发但草稿一字不变（拒绝可观测） */
  const beforeBoundary = JSON.stringify(lastEdit().settings);
  clickAction("slot-up", 0);
  clickAction("slot-down", 13);
  assert.equal(JSON.stringify(lastEdit().settings), beforeBoundary, "首槽↑／末槽↓ 越界，草稿不变");
  /* ↓ 键把 hockey 移入空槽 2：三标量整组落位 */
  clickAction("slot-down", 1);
  e = lastEdit();
  assert.deepEqual([e.settings.pl01Scene, e.settings.pl01W, e.settings.pl01D], [-1, 3, "1"], "槽 1 变空（空标量换出）");
  assert.deepEqual([e.settings.pl02Scene, e.settings.pl02W, e.settings.pl02D], [0, 3, "0.75"], "hockey 带参落空槽 2");
  /* 关面板 → 宿主持久化的就是最后一条 edit 的 settings；重开必须逐键还原同一草稿 */
  const persisted = JSON.parse(JSON.stringify(lastEdit().settings));
  assert.equal(world.inst.handle(msg("ui", { open: false, slot: INSTANCE_ID })), true, "面板关闭");
  assert.equal(world.inst.handle(msg("ui", { open: true, slot: INSTANCE_ID, settings: persisted, runtime: { quality: "adaptive" } })), true, "以持久化设置重开");
  const editsAtReopen = edits().length;
  clickAction("slot-up", 0);   /* 无效移动：edit 照发、草稿不动 → 藉此读出重开后的草稿 */
  assert.equal(edits().length, editsAtReopen + 1, "重开后编辑通道可用");
  assert.deepEqual(lastEdit().settings, persisted, "重开草稿与持久化等价（deepEqual）");
  /* 重开后的会话与直接以持久化设置开新面板的会话等价：同一操作产出同一草稿 */
  clickAction("slot-up", 13);  /* blocks 从槽 13 上移入空槽 12 */
  const afterReopenMove = JSON.parse(JSON.stringify(lastEdit().settings));
  const world2 = makeWorld(61);
  world2.dom.win.__zuStubScenes = { hockey: makeStubScene("hockey"), delivery: makeStubScene("delivery") };
  assert.equal(mountLive(world2.inst, world2.dom, persisted, true), true);
  const slotEl2 = world2.dom.doc.querySelector('[data-zu-theme-slot="' + INSTANCE_ID + '"]') || world2.dom.doc.createElement("div");
  if (!slotEl2.parentNode) {
    slotEl2.setAttribute("data-zu-theme-slot", INSTANCE_ID);
    world2.dom.doc.body.appendChild(slotEl2);
  }
  assert.equal(world2.inst.handle(msg("ui", { open: true, slot: INSTANCE_ID, settings: persisted, runtime: { quality: "adaptive" } })), true);
  const b2 = world2.dom.makeEl("button");
  b2.setAttribute("data-theme-action", "slot-up");
  b2.setAttribute("data-slot", "13");
  slotEl2.appendChild(b2);
  slotEl2.dispatchEvent({ type: "click", target: b2 });
  const e2 = world2.posted.filter((m) => m.type === "edit").pop();
  assert.deepEqual(e2.settings, afterReopenMove, "重开会话 == 直接以持久化设置新开会话（同操作同草稿）");
  /* 非法回填（越界槽值 99）：open 时被合同拒收 → 草稿落回默认，不带进编辑流 */
  const bad = JSON.parse(JSON.stringify(persisted));
  bad.pl07Scene = 99;
  assert.equal(world.inst.handle(msg("ui", { open: true, slot: INSTANCE_ID, settings: bad, runtime: { quality: "adaptive" } })), true);
  clickAction("slot-up", 0);
  const e3 = lastEdit();
  assert.deepEqual([e3.settings.pl00Scene, e3.settings.pl00W, e3.settings.pl00D], [0, 3, "1"], "非法回填落默认草稿（槽 0=hockey 缺省参数）");
  assert.equal(e3.settings.pl07Scene, 7, "越界值 99 未进入草稿（默认槽 7=racing）");
  assert.equal(e3.valid, true, "默认草稿有效");
});
