"use strict";
// 市场视图 V4 页（extension-view-market.js）的极小 DOM + 记录型 window.zcode 夹具。
// 只服务市场视图测试（tests/extension-view-market.test.cjs）；不从其它测试文件 import，
// 遵循 tests.md 单文件可独立运行的纪律。
//
// 设计要点：
// - 覆盖 V4 页面用到的 DOM 面：createElement/createElementNS、classList、dataset（与 data-* 属性双向同步）、
//   style.setProperty/getPropertyValue、addEventListener、appendChild/insertBefore/removeChild、
//   closest/matches、querySelector(All)（tag/.class/#id/[attr=val] + 空格后代组合）、textContent、
//   画布 2D 记录型上下文、IntersectionObserver/ResizeObserver/requestAnimationFrame/matchMedia/
//   getComputedStyle 桩。
// - 回链字段（doc/parentNode/children）一律 Object.defineProperty 不可枚举——防 assert 差分炸弹
//   （tests.md §2：失败断言的全深度 inspect 会把可枚举回链炸到指数膨胀）。
// - window.zcode 是记录型桥：callTool 记录每次调用并转发到测试注入的 tools；storage 记录器
//   （localStorage/sessionStorage/indexedDB）用于断言页面零持久化（R04）。
// - 定时器全部 unref：页面里的 30s tick / 1s 倒计时不许吊住 node --test 进程。

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const DIR = path.join(__dirname, "..", "..", "plugins", "zcode-token-usage-statusbar");

// 深色主题的语义变量种子（视图 CSS 的 --mkt-* 计算值；画布取色从这里读）
const SEM_DEFAULTS = {
  "--mkt-bg": "#161616",
  "--mkt-panel": "#2b2b2b",
  "--mkt-hover": "#ffffff0d",
  "--mkt-selected": "#ffffff1a",
  "--mkt-fg": "#f5f5f5",
  "--mkt-muted": "#d4d4d499",
  "--mkt-border": "#ffffff1a",
  "--mkt-accent": "#ffffff",
  "--mkt-on-accent": "#000000",
  "--mkt-warn": "#ff8a30",
  "--mkt-blue": "#4099ff",
  "--mkt-rise": "#e67c7e",
  "--mkt-fall": "#64bc99",
  "--mkt-gold": "#c7a25f",
  "--mkt-grid": "#ffffff14",
  "--ui-font-size": "14px",
};

const CANVAS_OPS = new Set([
  "setTransform", "clearRect", "beginPath", "closePath", "moveTo", "lineTo", "stroke", "fill",
  "rect", "fillRect", "fillText", "measureText", "setLineDash", "arc", "save", "restore",
]);

function makeCtx2d(el) {
  const ops = el.ctxOps;
  const ctx = {
    canvas: el,
  };
  ["strokeStyle", "fillStyle", "lineWidth", "globalAlpha", "textAlign", "font"].forEach((k) => {
    Object.defineProperty(ctx, k, {
      get() { return ctx["_" + k]; },
      set(v) { ctx["_" + k] = v; ops.push(["set:" + k, v]); },
      enumerable: true, configurable: true,
    });
  });
  CANVAS_OPS.forEach((name) => {
    ctx[name] = function (...args) {
      ops.push([name, ...args]);
      if (name === "measureText") return { width: 40 };
      return undefined;
    };
  });
  return ctx;
}

let EL_SEQ = 0;

// 测试可注入的布局尺寸表（opts.sizes）：类名 → [宽, 高]。只对已连接元素生效。
let SIZE_TABLE = {};
function sizeOf(el, idx) {
  const names = String(el.className || "").split(/\s+/).filter(Boolean);
  for (const n of names) if (SIZE_TABLE[n]) return SIZE_TABLE[n][idx];
  return 0;
}

class FakeEl {
  constructor(doc, tag, ns) {
    this.tagName = String(tag || "div").toUpperCase();
    this.id = "";
    this.className = "";
    // option 保真（真实 DOM）：没设 value 的 <option> 取值等于它的文字；设过 value（属性赋值）就以它为准
    if (String(tag).toLowerCase() === "option") {
      Object.defineProperty(this, "value", {
        get() { return self.__optValue !== undefined ? self.__optValue : self.textContent; },
        set(v) { self.__optValue = v === null || v === undefined ? "" : String(v); },
        enumerable: true, configurable: true,
      });
    } else this.value = "";
    this.checked = false;
    this.disabled = false;
    this.title = "";
    this.tabIndex = 0;
    this.selectionStart = null;
    this.selectionEnd = null;
    // clientWidth/Height：显式赋值优先；否则已挂进文档的元素按 doc.sizes 的类名查「真实布局尺寸」，没挂一律 0
    // （页面据此把「挂好后才画」的画布推到下一帧，见 drawWhenLaidOut）
    this.__w = 0;
    this.__h = 0;
    Object.defineProperty(this, "clientWidth", {
      get() { return self.__w || (self.isConnected ? sizeOf(self, 0) : 0); },
      set(v) { self.__w = v; }, enumerable: true, configurable: true,
    });
    Object.defineProperty(this, "clientHeight", {
      get() { return self.__h || (self.isConnected ? sizeOf(self, 1) : 0); },
      set(v) { self.__h = v; }, enumerable: true, configurable: true,
    });
    this.scrollTop = 0;
    this.scrollWidth = 0;
    this.scrollHeight = 0;
    this.onclick = null;
    this.attributes = {};
    this.handlers = {};
    this.dataset = {};
    this.rect = { left: 0, top: 0, width: 0, height: 0 };
    const styleMap = {};
    this.__styleMap = styleMap;
    const self = this;
    this.style = {
      setProperty(k, v) { styleMap[String(k)] = String(v); },
      getPropertyValue(k) { return styleMap[String(k)] !== undefined ? styleMap[String(k)] : ""; },
      removeProperty(k) { delete styleMap[String(k)]; },
    };
    Object.defineProperty(this, "doc", { value: doc, enumerable: false });
    Object.defineProperty(this, "children", { value: [], enumerable: false });
    Object.defineProperty(this, "parentNode", { value: null, writable: true, configurable: true, enumerable: false });
    Object.defineProperty(this, "__uid", { value: ++EL_SEQ, enumerable: false });
    if (String(tag).toLowerCase() === "canvas") {
      this.ctxOps = [];
      this.getContext = () => {
        if (!this.__ctx) this.__ctx = makeCtx2d(this);
        return this.__ctx;
      };
    }
    if (ns) this.namespaceURI = ns;
  }
  get isConnected() {
    let n = this;
    while (n) { if (n === this.doc.body) return true; n = n.parentNode; }
    return false;
  }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get nextSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const i = p.children.indexOf(this);
    return p.children[i + 1] || null;
  }
  get textContent() {
    if (!this.children.length) return this.__text || "";
    return this.children.map((c) => c.textContent).join("");
  }
  set textContent(v) {
    while (this.children.length) this.removeChild(this.children[0]);
    this.__text = v === null || v === undefined ? "" : String(v);
  }
  get classList() {
    const self = this;
    const write = () => { self.className = self.__classes.join(" "); };
    if (!self.__classes) self.__classes = self.className ? self.className.split(/\s+/).filter(Boolean) : [];
    return {
      add(...cs) { cs.forEach((c) => { if (!self.__classes.includes(c)) self.__classes.push(c); }); write(); },
      remove(...cs) { self.__classes = self.__classes.filter((c) => !cs.includes(c)); write(); },
      contains(c) { return self.__classes.includes(c); },
      toggle(c, force) {
        const on = force === undefined ? !self.__classes.includes(c) : !!force;
        if (on) this.add(c); else this.remove(c);
        return on;
      },
    };
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === "id") this.id = String(v);
    if (k === "class") { this.className = String(v); this.__classes = this.className.split(/\s+/).filter(Boolean); }
    if (k.indexOf("data-") === 0) {
      const key = k.slice(5).replace(/-([a-z])/g, (m, c) => c.toUpperCase());
      this.dataset[key] = String(v);
    }
  }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
  }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); }
  removeAttribute(k) {
    delete this.attributes[k];
    if (k.indexOf("data-") === 0) {
      const key = k.slice(5).replace(/-([a-z])/g, (m, c) => c.toUpperCase());
      delete this.dataset[key];
    }
  }
  appendChild(child) {
    if (!child || typeof child !== "object") return child;
    if (child.parentNode) child.parentNode.removeChild(child);
    this.children.push(child);
    child.parentNode = this;
    // select 保真：首选项即值；显式 selected 的选项覆盖（真实 DOM 语义，表单门控依赖它）
    if (child.tagName === "OPTION" && this.tagName === "SELECT") {
      if (child.selected === true || this.value === "") this.value = child.value;
    }
    return child;
  }
  insertBefore(child, ref) {
    if (!child || typeof child !== "object") return child;
    if (child === ref) return child;
    if (child.parentNode) child.parentNode.removeChild(child);
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(child);
    else this.children.splice(i, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) { this.children.splice(i, 1); child.parentNode = null; }
    return child;
  }
  replaceChild(next, prev) {
    const i = this.children.indexOf(prev);
    if (i < 0) return this.appendChild(next);
    if (next.parentNode) next.parentNode.removeChild(next);
    this.children.splice(i, 1, next);
    next.parentNode = this;
    prev.parentNode = null;
    return prev;
  }
  contains(node) {
    let n = node;
    while (n) { if (n === this) return true; n = n.parentNode; }
    return false;
  }
  matches(selector) { return matchChain(this, String(selector).trim().split(/\s+/)) === true; }
  closest(selector) {
    const parts = String(selector).trim().split(/\s+/);
    let n = this;
    while (n) {
      if (matchChain(n, parts)) return n;
      n = n.parentNode;
    }
    return null;
  }
  querySelector(sel) { return queryTree(this, sel)[0] || null; }
  querySelectorAll(sel) { return queryTree(this, sel); }
  addEventListener(ev, fn) {
    (this.handlers[ev] = this.handlers[ev] || []).push(fn);
  }
  removeEventListener(ev, fn) {
    const arr = this.handlers[ev] || [];
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  }
  fire(ev, arg) { return this.doc.dispatch(this, ev, arg); }
  click() { return this.doc.dispatch(this, "click", {}); }
  focus() { this.doc.activeElement = this; }
  blur() { if (this.doc.activeElement === this) this.doc.activeElement = null; }
  setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
  getBoundingClientRect() {
    return { left: this.rect.left, top: this.rect.top, width: this.rect.width, height: this.rect.height, right: this.rect.left + this.rect.width, bottom: this.rect.top + this.rect.height };
  }
  // 记录型：键盘导航把焦点行滚进可视区（真实 DOM 的几何滚动这里不模拟）。doc.scrollIntoViews 留全量记录：
  // 随后的全渲会换掉节点，节点自带的计数不够断言
  scrollIntoView(arg) {
    this.scrollIntoViews = (this.scrollIntoViews || 0) + 1;
    (this.doc.scrollIntoViews = this.doc.scrollIntoViews || []).push({ el: this, arg: arg });
  }
  // 测试辅助：深度文本
  text() {
    if (!this.children.length) return this.textContent;
    return this.children.map((c) => c.text()).join(" ");
  }
  all(tag) {
    const out = [];
    const walk = (n) => n.children.forEach((c) => { if (!tag || c.tagName === String(tag).toUpperCase()) out.push(c); walk(c); });
    walk(this);
    return out;
  }
}

// ---- 迷你选择器引擎：tag / .cls / #id / [attr] / [attr=val]（引号可选）+ 空格后代组合 ----
const SEL_TOKEN = /([a-zA-Z][\w-]*)|\.([\w-]+)|#([\w-]+)|\[([-\w]+)(?:=("[^"]*"|'[^']*'|[^\]]*))?\]/g;
function matchCompound(el, part) {
  if (!el || !el.tagName) return false;
  let m;
  SEL_TOKEN.lastIndex = 0;
  let saw = false;
  while ((m = SEL_TOKEN.exec(part)) !== null) {
    saw = true;
    if (m[1] !== undefined) { if (el.tagName !== m[1].toUpperCase()) return false; }
    else if (m[2] !== undefined) { if (!el.classList.contains(m[2])) return false; }
    else if (m[3] !== undefined) { if (el.id !== m[3]) return false; }
    else if (m[4] !== undefined) {
      const attr = el.getAttribute(m[4]);
      if (attr === null) return false;
      if (m[5] !== undefined) {
        let want = m[5];
        if ((want.startsWith('"') && want.endsWith('"')) || (want.startsWith("'") && want.endsWith("'"))) want = want.slice(1, -1);
        if (attr !== want) return false;
      }
    }
  }
  return saw;
}
function matchChain(el, parts) {
  if (!matchCompound(el, parts[parts.length - 1])) return false;
  let i = parts.length - 2;
  let cur = el.parentNode;
  while (i >= 0 && cur) {
    if (matchCompound(cur, parts[i])) i--;
    cur = cur.parentNode;
  }
  return i < 0;
}
function queryTree(root, sel) {
  const parts = String(sel).trim().split(/\s+/).filter(Boolean);
  const out = [];
  const walk = (n) => n.children.forEach((c) => {
    if (matchChain(c, parts)) out.push(c);
    walk(c);
  });
  walk(root);
  return out;
}

function normalizeEvent(target, type, arg) {
  const a = arg || {};
  return {
    type,
    target: a.target !== undefined ? a.target : target,
    currentTarget: target,
    key: a.key !== undefined ? a.key : "",
    isComposing: !!a.isComposing,   // 输入法组合中的按键（Esc 取消候选、回车上屏都带这个位）
    keyCode: a.keyCode !== undefined ? a.keyCode : 0,
    metaKey: !!a.metaKey,
    ctrlKey: !!a.ctrlKey,
    shiftKey: !!a.shiftKey,
    clientX: a.clientX || 0,
    clientY: a.clientY || 0,
    relatedTarget: a.relatedTarget || null,
    preventDefault() { if (a.preventDefault) a.preventDefault(); },
    stopPropagation() {},
  };
}

// 记录型 storage（页面不应触碰；测试断言日志为空 —— R04）
function storageStub(label, log) {
  return {
    __label: label,
    getItem(k) { log.push(label + ":get:" + k); return null; },
    setItem(k, v) { log.push(label + ":set:" + k); },
    removeItem(k) { log.push(label + ":del:" + k); },
    key() { log.push(label + ":key"); return null; },
    get length() { log.push(label + ":length"); return 0; },
    clear() { log.push(label + ":clear"); },
  };
}

// 页面 <body> 静态骨架（与视图 HTML 对齐的最小集合）
function buildSkeleton(doc) {
  const mk = (tag, cls, id) => {
    const e = new FakeEl(doc, tag);
    if (cls) e.setAttribute("class", cls);
    if (id) e.setAttribute("id", id);
    return e;
  };
  const head = mk("header", "head", "mktHead");
  const brand = mk("span", "brand-mark", "mktBrand");
  const title = mk("span", "brand", "mktTitle");
  const toolbar = mk("div", "toolbar", "mktToolbar");
  head.appendChild(brand);
  head.appendChild(title);
  head.appendChild(mk("div", "grow", null));
  head.appendChild(toolbar);
  const nav = mk("nav", "nav", "mktNav");
  const status = mk("div", null, "mktStatus");
  const banner = mk("div", null, "mktBanner");
  const content = mk("main", "grow", "mktContent");
  const overlay = mk("div", null, "mktOverlay");
  const toast = mk("div", "toast hidden", "mktToast");
  toast.setAttribute("role", "status");
  const notes = mk("div", "sr-only", "mktNotes");   // 禁用控件原因的读屏锚点容器（与视图 HTML 一致）
  notes.setAttribute("aria-live", "off");
  [head, nav, status, banner, content, overlay, toast, notes].forEach((n) => doc.body.appendChild(n));
  doc.body.clientWidth = 1280;   // 视图内容宽度缺省（mid 档；测试用 triggerResize 改）
  doc.body.clientHeight = 800;
  doc.registry = {};
  const register = (n) => {
    if (n.id) doc.registry[n.id] = n;
    n.children.forEach(register);
  };
  [head, nav, status, banner, content, overlay, toast, notes].forEach(register);
  doc.__skeleton = { head, nav, status, banner, content, overlay, toast, toolbar, brand, title };
}

function mkDoc(opts) {
  const doc = {
    activeElement: null,
    createdTags: [],
    createdNS: [],
    innerHTMLWrites: 0,
    visibilityState: (opts && opts.visibility) || "visible",
    title: "Market",
    registry: {},
  };
  doc.body = new FakeEl(doc, "body");
  doc.documentElement = new FakeEl(doc, "html");
  doc.documentElement.appendChild(doc.body);
  doc.head = new FakeEl(doc, "head");
  doc.documentElement.children.unshift(doc.head); // head 在 body 前
  doc.head.parentNode = doc.documentElement;
  doc.body.parentNode = doc.documentElement;
  doc.documentElement.setAttribute("data-theme", (opts && opts.theme) || "dark");
  doc.createElement = (tag) => {
    doc.createdTags.push(String(tag).toLowerCase());
    return new FakeEl(doc, tag);
  };
  doc.createElementNS = (ns, tag) => {
    doc.createdNS.push({ ns: String(ns), tag: String(tag).toLowerCase() });
    return new FakeEl(doc, tag, ns);
  };
  doc.createTextNode = (text) => ({
    nodeType: 3,
    textContent: String(text),
    text() { return String(text); },
    children: [],
  });
  doc.getElementById = (id) => doc.registry[id] || null;
  doc.addEventListener = function (ev, fn) {
    (doc.handlers = doc.handlers || {})[ev] = (doc.handlers[ev] || []).concat(fn);
  };
  doc.removeEventListener = function (ev, fn) {
    const arr = (doc.handlers || {})[ev] || [];
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  };
  doc.fire = function (ev, target, arg) {
    const arr = ((doc.handlers || {})[ev] || []).slice();
    const evObj = normalizeEvent(target || doc.body, ev, arg);
    arr.forEach((fn) => fn(evObj));
    return evObj;
  };
  doc.querySelectorAll = (sel) => queryTree(doc.body, sel);
  doc.querySelector = (sel) => queryTree(doc.body, sel)[0] || null;
  // 事件派发：从 target 沿祖先链冒泡（真实 DOM 语义；工具栏/文档级委托依赖它），最后到 document 级
  doc.dispatch = function (target, type, arg) {
    const evObj = normalizeEvent(target, type, arg);
    let called = false;
    let node = target;
    while (node && node.handlers !== undefined) {
      const arr = (node.handlers[type] || []).slice();
      arr.forEach((fn) => fn(evObj));
      if (typeof node["on" + type] === "function") node["on" + type](evObj);
      if (arr.length || typeof node["on" + type] === "function") called = true;
      if (node === doc.body) break;
      node = node.parentNode;
    }
    const darr = ((doc.handlers || {})[type] || []).slice();
    darr.forEach((fn) => fn(evObj));
    if (darr.length) called = true;
    return called;
  };
  doc.ioInstances = [];
  doc.roInstances = [];
  return doc;
}

// 深拷贝入参，防测试与页面共享可变对象；同时把调用记录留给断言
function deepCopy(v) {
  try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
}

function loadMarketView(file, tools, opts = {}) {
  const src = fs.readFileSync(path.join(DIR, file), "utf8");
  const m = src.match(/<script>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("no <script> block in " + file);
  SIZE_TABLE = Object.assign({}, opts.sizes);
  const doc = mkDoc(opts);
  buildSkeleton(doc);
  const storageLog = [];
  const els = doc.__skeleton;
  const bodyText = els.content;

  const calls = [];
  const downloads = [];
  const externals = [];
  const resSubs = [];
  const ctxSubs = [];
  let subscribedRes = [];
  const mqInstances = [];   // matchMedia 建过的分辨率媒体查询（含页面已经换掉、还没被回收的旧实例）

  const zcode = {
    __calls: calls,
    __downloads: downloads,
    __externals: externals,
    ready: () => Promise.resolve(),
    hostContext: {
      theme: opts.theme || "dark",
      locale: opts.locale === undefined ? "zh-CN" : opts.locale,   // 显式 null＝宿主没给语言
      displayMode: "inline",
      containerDimensions: { width: opts.width || 1280, maxHeight: 900 },
      styles: { variables: Object.assign({ "--font-text-md-size": String((opts.font || 14)) + "px" }, opts.hostVars || {}) },
    },
    subscribe(fn) { ctxSubs.push(fn); return () => { const i = ctxSubs.indexOf(fn); if (i >= 0) ctxSubs.splice(i, 1); }; },
    onResourceUpdated(fn) { resSubs.push(fn); },
    subscribeResource(uri) { subscribedRes.push(uri); },
    unsubscribeResource(uri) { subscribedRes = subscribedRes.filter((u) => u !== uri); },
    callTool: async (name, input) => {
      calls.push({ name, input: deepCopy(input) });
      const fn = tools && tools[name];
      if (!fn) return { ok: false, error: { code: "invalid_input", detail: "no-tool:" + name } };
      return fn(deepCopy(input));
    },
    downloadFile(rec) { downloads.push(deepCopy(rec)); },
    openExternal(rec) { externals.push(deepCopy(rec)); },
  };

  const window = {
    zcode,
    localStorage: storageStub("localStorage", storageLog),
    sessionStorage: storageStub("sessionStorage", storageLog),
    indexedDB: { open() { storageLog.push("idb:open"); return {}; } },
    location: { search: "" },
  };

  // 定时器 unref：页面里的周期 tick 不许吊住测试进程
  const unref = (t) => { if (t && typeof t.unref === "function") t.unref(); return t; };
  const sandbox = {
    window,
    document: doc,
    getComputedStyle(el) {
      const merged = {};
      if (!el || el === doc.documentElement) Object.assign(merged, SEM_DEFAULTS);
      if (el && el.__styleMap) Object.assign(merged, el.__styleMap);
      if (el === doc.body && merged["--font-sans"] === undefined) merged["--font-sans"] = "ui-sans-serif, system-ui, sans-serif";
      return {
        getPropertyValue: (n) => (merged[n] !== undefined ? merged[n] : ""),
        fontSize: merged["--ui-font-size"] || "14px",
        fontFamily: merged["--font-sans"] || "sans-serif",
      };
    },
    ResizeObserver: class {
      constructor(cb) { this.cb = cb; doc.roInstances.push(this); }
      observe() {}
      disconnect() {}
      unobserve() {}
      trigger(width, height) { this.cb([{ contentRect: { width: width, height: height == null ? 800 : height } }], this); }
    },
    IntersectionObserver: class {
      constructor(cb) { this.cb = cb; doc.ioInstances.push(this); }
      observe() {}
      disconnect() {}
      unobserve() {}
      trigger(isIntersecting) { this.cb([{ isIntersecting: !!isIntersecting, target: doc.body }], this); }
    },
    // 帧回调用 setImmediate：页面把「挂进文档后才画」的画布推到下一帧，flush() 的一轮 await 必然排到它（定时器版会偶发漏到 flush 之后）
    requestAnimationFrame(fn) { return unref(setImmediate(() => fn(Date.now()))); },
    // 分辨率媒体查询（页面用它盯像素比变化）：matches 跟着 devicePixelRatio 走；fireResolution 只给「匹配结果翻转了」的
    // 实例派发 change（与浏览器一致：同一条查询只在匹配↔不匹配翻转时才报）
    matchMedia(q) {
      const want = parseFloat(/\(resolution:\s*([\d.e+]+)dppx\)/.exec(String(q))[1]);
      const mq = { media: q, handlers: [], last: sandbox.devicePixelRatio === want,
        get matches() { return sandbox.devicePixelRatio === want; },
        addEventListener(ev, fn) { this.handlers.push(fn); } };
      mqInstances.push(mq);
      return mq;
    },
    devicePixelRatio: opts.dpr || 1,
    setTimeout: (fn, ms, ...rest) => unref(setTimeout(fn, ms, ...rest)),
    clearTimeout,
    setInterval: (fn, ms, ...rest) => unref(setInterval(fn, ms, ...rest)),
    clearInterval,
    console: { log() {}, warn() {}, error() {} },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(m[1], sandbox, { filename: file });

  let flushing = false;
  const flush = async () => {
    if (flushing) { await new Promise((r) => setImmediate(r)); return; }
    flushing = true;
    try {
      for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
    } finally { flushing = false; }
  };
  // 有界条件等待（tests.md §1：不用固定 sleep）
  const until = async (cond, ms) => {
    const deadline = Date.now() + (ms == null ? 3000 : ms);
    for (;;) {
      let ok = false;
      try { ok = !!cond(); } catch (e) { ok = false; }
      if (ok) return true;
      if (Date.now() > deadline) return false;
      await new Promise((r) => unref(setTimeout(r, 10)));
      await flush();
    }
  };

  return {
    doc, window, els, flush, until,
    storageLog,
    calls: () => calls,
    callsOf: (name) => calls.filter((c) => c.name === name),
    lastCall: (name) => { for (let i = calls.length - 1; i >= 0; i--) if (!name || calls[i].name === name) return calls[i]; return null; },
    actions: () => calls.filter((c) => c.name === "market_action").map((c) => c.input),
    snapshots: () => calls.filter((c) => c.name === "market_snapshot").map((c) => c.input),
    fireResource: (uri) => resSubs.forEach((fn) => fn(uri == null ? "ui://market/state" : uri)),
    ctxChange: (ctx) => ctxSubs.forEach((fn) => fn(ctx)),
    triggerResize: (width) => doc.roInstances.forEach((ro) => ro.trigger(width)),
    triggerIO: (visible) => doc.ioInstances.forEach((io) => io.trigger(visible)),
    // 视图的盒子与像素比变化：setSizes 改「布局尺寸表」里的条目（同一个元素换了尺寸，不是重建）；
    // setDpr 改全局 devicePixelRatio；fireResolution 给匹配结果翻转了的媒体查询实例派发 change（含页面已经换掉、
    // 还没被回收的旧实例——浏览器没回收它们时照样会报）；mqCount 是建过的实例数（钉「监听不叠加」）
    setSizes: (sizes) => { Object.assign(SIZE_TABLE, sizes); },
    setDpr: (dpr) => { sandbox.devicePixelRatio = dpr; },
    fireResolution: () => mqInstances.forEach((mq) => { const now = mq.matches, flip = now !== mq.last; mq.last = now; if (flip) mq.handlers.slice().forEach((fn) => fn({ type: "change", matches: now })); }),
    mqCount: () => mqInstances.length,
    setVisibility: (state) => { doc.visibilityState = state; doc.fire("visibilitychange"); },
    navButtons: () => els.nav.all("button"),
    navButton: (page) => els.nav.all("button").find((b) => b.getAttribute("data-page") === page) || null,
    toolButton: (tool) => els.toolbar.all("button").find((b) => b.getAttribute("data-tool") === tool) || null,
    content: () => bodyText,
    overlay: () => els.overlay,
    toast: () => els.toast,
    get: (id) => doc.registry[id] || null,
    rows: () => { const list = bodyText.querySelector(".rows"); return list ? list.children.filter((c) => c.tagName === "BUTTON") : []; },
    row: (id) => bodyText.querySelector('[data-instrument-id="' + id + '"]') || null,
    htmlText: () => bodyText.text() + " " + els.status.text() + " " + els.banner.text(),
  };
}

module.exports = { loadMarketView, FakeEl, SEM_DEFAULTS };
