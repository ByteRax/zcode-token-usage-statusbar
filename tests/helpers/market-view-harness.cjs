"use strict";
// 市场视图页的假 DOM + 假 window.zcode 夹具（只服务 tests/extension-view-market.test.cjs；
// 不从其它测试文件 import，遵循 tests.md 单文件可独立运行的纪律）。
// 与 extension-views.test.cjs 的 mkEl 思路同源，但本页动态数据一律走 createElement+textContent，
// 所以这里实现了一个极小的 DOM：记录创建过的标签名（不可信文本用例断言 img/script 从未被创建）、
// 画布记录 2D 绘制操作（断言只画真实点、缺口断线）。回链字段不可枚举，防 assert 差分炸弹。
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const DIR = path.join(__dirname, "..", "..", "plugins", "zcode-token-usage-statusbar");

class FakeEl {
  constructor(doc, tag) {
    this.tagName = String(tag || "div").toUpperCase();
    this.children = [];
    this.attributes = {};
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.title = "";
    this.tabIndex = 0;
    this.style = {};
    this.handlers = {};
    this.clientWidth = 0;
    this.clientHeight = 0;
    this.width = 0;
    this.height = 0;
    this.onclick = null;
    this.oninput = null;
    this.onchange = null;
    Object.defineProperty(this, "doc", { value: doc, enumerable: false });   // 回链不可枚举
    // writable/configurable 必须开：appendChild 要改写 parentElement；写死会静默失败、回链恒 null
    Object.defineProperty(this, "parentElement", { value: null, writable: true, configurable: true, enumerable: false });
  }
  get firstChild() { return this.children[0] || null; }
  get classList() {
    const self = this;
    return {
      add(...cs) { cs.forEach((c) => { if (!self.className.includes(c)) self.className = (self.className + " " + c).trim(); }); },
      remove(...cs) { cs.forEach((c) => { self.className = self.className.split(/\s+/).filter((x) => x && x !== c).join(" "); }); },
      toggle(c, on) { if (on === undefined ? !self.className.includes(c) : on) self.classList.add(c); else self.classList.remove(c); },
    };
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; }
  appendChild(child) {
    if (!child || typeof child !== "object") return child;
    if (child.parentElement) {
      const i = child.parentElement.children.indexOf(child);
      if (i >= 0) child.parentElement.children.splice(i, 1);
    }
    this.children.push(child);
    try { Object.defineProperty(child, "parentElement", { value: this, configurable: true, enumerable: false }); } catch { /* 忽略 */ }
    return child;
  }
  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    try { Object.defineProperty(child, "parentElement", { value: null, configurable: true, enumerable: false }); } catch { /* 忽略 */ }
    return child;
  }
  addEventListener(ev, fn) { this.handlers[ev] = fn; }
  removeEventListener(ev) { delete this.handlers[ev]; }
  focus() { this.doc.activeElement = this; }
  // 同时派发 addEventListener 与 on<ev> 属性两种登记（页面两种写法都有）
  fire(ev, arg) {
    const fn = this.handlers[ev] || this["on" + ev];
    if (fn) fn(arg || { key: "", preventDefault() {} });
    return !!fn;
  }
  click() { if (this.onclick) { this.onclick({ preventDefault() {}, stopPropagation() {} }); return true; } return this.fire("click"); }
  // 深度文本（断言渲染产物）
  text() { return this.textContent + this.children.map((c) => c.text()).join(" "); }
  // 深度查找
  all(tag) {
    const out = [];
    const walk = (n) => n.children.forEach((c) => { if (!tag || c.tagName === tag.toUpperCase()) out.push(c); walk(c); });
    walk(this);
    return out;
  }
  querySelector(sel) { return this.all(sel)[0] || null; }
  querySelectorAll(sel) { return this.all(sel); }
}

function mkDoc() {
  const doc = {
    activeElement: null,
    createdTags: [],
    documentElement: { dataset: {}, className: "" },
    body: null,
  };
  doc.createElement = (tag) => {
    doc.createdTags.push(String(tag).toLowerCase());
    const e = new FakeEl(doc, tag);
    if (String(tag).toLowerCase() === "canvas") {
      e.ctxOps = [];
      e.getContext = () => ({
        setTransform(...a) { e.ctxOps.push(["setTransform", ...a]); },
        clearRect(...a) { e.ctxOps.push(["clearRect", ...a]); },
        beginPath() { e.ctxOps.push(["beginPath"]); },
        moveTo(...a) { e.ctxOps.push(["moveTo", ...a]); },
        lineTo(...a) { e.ctxOps.push(["lineTo", ...a]); },
        stroke() { e.ctxOps.push(["stroke"]); },
      });
    }
    return e;
  };
  doc.createTextNode = (text) => ({ nodeType: 3, text: String(text), text() { return String(text); }, children: [] });
  doc.getElementById = (id) => doc.registry[id] || null;
  doc.registry = {};
  return doc;
}

const TAB_NAMES = ["overview", "watchlist", "quotes", "calendar", "news"];

function loadMarketView(file, tools, opts = {}) {
  console.log("DBG-HARNESS opts.localStorage:", typeof opts.localStorage, opts.localStorage ? Object.keys(opts.localStorage) : null);
  const src = fs.readFileSync(path.join(DIR, file), "utf8");
  const script = src.match(/<script>([\s\S]*?)<\/script>/)[1];
  const doc = mkDoc();
  // 静态骨架（与页面 <body> 对齐的最小集合）
  const ids = ["mktTitle", "mktStatus", "mktRefresh", "mktSettings", "mktDiag", "mktTabs", "mktContent", "mktNotes", "mktToast"];
  ids.forEach((id) => { doc.registry[id] = new FakeEl(doc, "div"); });
  const tabs = TAB_NAMES.map((n) => {
    const b = new FakeEl(doc, "button");
    b.setAttribute("data-tab", n);
    b.className = "mkt-tab" + (n === "overview" ? " on" : "");
    doc.registry.mktTabs.appendChild(b);
    return b;
  });
  doc.querySelectorAll = (sel) => (sel === ".mkt-tab" ? tabs : []);
  const window = {
    localStorage: opts.localStorage || null,   // v680 会话缓存测试注入点；缺省无（页面对应链路静默退出）
    zcode: {
      ready: () => Promise.resolve(),
      hostContext: { theme: opts.theme || "dark", locale: opts.locale || "zh-CN" },
      subscribe(fn) { window.zcode.__ctxSub = fn; },
      onResourceUpdated(fn) { window.zcode.__resUpdated = fn; },
      subscribeResource() {},
      callTool: async (name, input) => {
        window.__calls.push({ name, input: JSON.parse(JSON.stringify(input)) });
        const fn = tools[name];
        if (!fn) return { ok: false, error: "no tool" };
        return fn(input);
      },
    },
  };
  window.__calls = [];
  const sandbox = { window, document: doc, URL, setTimeout, clearTimeout, console };
  if (opts.navigator) sandbox.navigator = opts.navigator;   // 需要观察剪贴板写入的用例自己注入（页面只在用户点击时写剪贴板）
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: file });
  const flush = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); };
  return {
    doc, tabs, window,
    calls: () => window.__calls,
    callsOf: (name) => window.__calls.filter((c) => c.name === name),
    content: () => doc.registry.mktContent,
    status: () => doc.registry.mktStatus,
    get: (id) => doc.registry[id],
    fireResource: () => window.zcode.__resUpdated && window.zcode.__resUpdated("ui://market/state"),
    htmlText: () => doc.registry.mktContent.text(),
    flush,
  };
}

module.exports = { loadMarketView, TAB_NAMES, FakeEl };
