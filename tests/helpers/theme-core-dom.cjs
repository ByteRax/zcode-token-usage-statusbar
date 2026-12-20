"use strict";
/* 主题 Core 测试共用迷你 DOM：把 zuThemeCenterHtml 生成的静态 HTML 解析成可查询节点树。
 * 只支持中心面板实际用到的查询面：[attr]、[attr="value"] 属性选择器、closest 沿父链、
 * addEventListener 事件收集与 hidden/disabled/checked/value/aria 属性读写。
 * 不实现样式、布局与真实事件冒泡——行为测试直接调 handler({target})。 */

const VOID_TAGS = new Set(["img", "input", "br", "hr", "meta", "link", "source"]);

function parseAttrs(raw) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(raw))) attrs[m[1]] = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : "";
  return attrs;
}

function createNode(tagName, attrs, parent) {
  const node = {
    tagName: String(tagName).toLowerCase(), attrs: attrs || {}, children: [], parent: parent || null,
    hidden: false, disabled: false, checked: false, value: "", focused: false,
  };
  node.getAttribute = (name) => (Object.hasOwn(node.attrs, name) ? node.attrs[name] : null);
  node.setAttribute = (name, v) => { node.attrs[name] = String(v); };
  node.removeAttribute = (name) => { delete node.attrs[name]; };
  node.hasAttribute = (name) => Object.hasOwn(node.attrs, name);
  node.hasClass = (name) => String(node.attrs.class || "").split(/\s+/).includes(name);
  node.appendChild = (child) => { child.parent = node; node.children.push(child); return child; };
  node.removeChild = (child) => { const i = node.children.indexOf(child); if (i >= 0) node.children.splice(i, 1); child.parent = null; return child; };
  node.remove = () => { if (node.parent) node.parent.removeChild(node); };
  node.focus = () => { node.focused = true; };
  node.closest = (selector) => {
    const test = compileSelector(selector);
    for (let cur = node; cur; cur = cur.parent) if (test(cur)) return cur;
    return null;
  };
  if (node.attrs.type !== undefined) node.type = node.attrs.type;
  if (node.attrs.hidden !== undefined) node.hidden = true;
  if (node.attrs.disabled !== undefined) node.disabled = true;
  if (node.attrs.checked !== undefined) node.checked = true;
  if (node.attrs.value !== undefined) node.value = node.attrs.value;
  Object.defineProperty(node, "textContent", {
    configurable: true,
    get() { return textOf(node); },
    set(v) { node.textParts = [String(v)]; node.children = []; },   // 行为面只用到整段替换
  });
  return node;
}

function compileSelector(selector) {
  const single = (node, part) => {
    const m = /^\[\s*([^\]=\s]+)\s*(?:=\s*"([^"]*)")?\s*\]$/.exec(part);
    if (m) return node.hasAttribute(m[1]) && (m[2] === undefined || node.getAttribute(m[1]) === m[2]);
    return node.tagName === part.toLowerCase();
  };
  /* 逗号并列 + 后代组合器：每个候选按「祖先… 末段」匹配 */
  const alternatives = selector.split(",").map((alt) => alt.trim().split(/\s+/).filter(Boolean));
  const matchCompound = (node, parts) => {
    if (!single(node, parts[parts.length - 1])) return false;
    let depth = parts.length - 2, cur = node.parent;
    while (cur && depth >= 0) {
      if (single(cur, parts[depth])) depth--;
      cur = cur.parent;
    }
    return depth < 0;
  };
  return (node) => alternatives.some((parts) => matchCompound(node, parts));
}

function parseHtml(html) {
  const root = createNode("#root", {});
  const stack = [root];
  const tokenRe = /<\/?([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(html))) {
    if (m[4] !== undefined) {
      const top = stack[stack.length - 1];
      top.textParts = top.textParts || [];
      top.textParts.push(m[4]);
      continue;
    }
    const tag = m[1].toLowerCase();
    if (m[0].startsWith("</")) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === tag) { stack.length = i; break; }
      }
      continue;
    }
    const node = createNode(tag, parseAttrs(m[2]), stack[stack.length - 1]);
    stack[stack.length - 1].children.push(node);
    if (!VOID_TAGS.has(tag) && m[3] !== "/") stack.push(node);
  }
  return root;
}

function textOf(node) {
  let out = node.textParts ? node.textParts.join("") : "";
  for (const child of node.children) out += (out && !/\s$/.test(out) ? " " : "") + textOf(child);
  return out;
}

/* 给节点树挂上中心面板需要的查询面与事件收集器；root 与每个节点都有 querySelector(All)。 */
function attachHarness(root) {
  const events = new Map();
  function matches(node, selector) { return compileSelector(selector)(node); }
  function queryAll(node, selector, out) {
    for (const child of node.children) {
      if (matches(child, selector)) out.push(child);
      queryAll(child, selector, out);
    }
    return out;
  }
  root.querySelectorAll = (selector) => queryAll(root, selector, []);
  root.querySelector = (selector) => queryAll(root, selector, [])[0] || null;
  for (const node of [root, ...walkAll(root)]) {
    node.querySelectorAll = (selector) => queryAll(node, selector, []);
    node.querySelector = (selector) => queryAll(node, selector, [])[0] || null;
  }
  function walkAll(node) { return node.children.flatMap((c) => [c, ...walkAll(c)]); }
  root.contains = (node) => { for (let cur = node; cur; cur = cur.parent) if (cur === root) return true; return false; };
  root.addEventListener = (name, fn) => { events.set(name, fn); };
  root.removeEventListener = (name) => { events.delete(name); };
  root.dispatchEvent = (name, target, extra) => {
    const fn = events.get(name);
    if (fn) fn(Object.assign({ target, preventDefault() {}, type: name }, extra));
    return !!fn;
  };
  root.all = walkAll;
  root.events = events;
  return root;
}

/* 从 zuThemeCenterHtml 的返回值造一个带查询面的面板根。 */
function panelFromHtml(html) {
  return attachHarness(parseHtml(html));
}

/* 会话/桥测试用的 document/window 桩：createElement 造可挂载图层节点，postMessage 记录出站信封。 */
function sessionWorld() {
  /* postErrors：出站消息过不了结构化克隆的记录。真窗口的 postMessage 对 DOM 节点／函数抛 DataCloneError，
   * 跨世界消息里只能有纯数据（2026-12-17：mount 载荷里的图层元素让 mount 根本到不了隔离世界）。 */
  const world = { posted: [], postErrors: [], messageHandler: null, listeners: new Map(), timers: [], time: 0 };
  function element(tag) {
    const node = createNode(tag, {});
    node.isConnected = false;
    node.style = { cssText: "" };
    const realRemove = node.remove;
    node.remove = () => { node.isConnected = false; if (node.parent) node.parent.removeChild(node); };
    node.appendChild = (child) => { child.parent = node; node.children.push(child); child.isConnected = true; return child; };
    return node;
  }
  world.document = {
    visibilityState: "visible",
    documentElement: element("html"),
    body: element("body"),
    createElement: (tag) => element(tag),
  };
  world.document.body.isConnected = true;
  world.window = {
    addEventListener(name, fn) { if (name === "message") world.messageHandler = fn; world.listeners.set(name, fn); },
    removeEventListener(name) { if (name === "message") world.messageHandler = null; world.listeners.delete(name); },
    postMessage(msg) { try { structuredClone(msg); } catch (e) { world.postErrors.push(String(e && e.message || e)); throw e; } world.posted.push(msg); },
    setTimeout(fn, ms) { world.timers.push({ fn, ms, id: world.timers.length + 1 }); return world.timers.length; },
    clearTimeout(id) { world.timers = world.timers.filter((t) => t.id !== id); },
    matchMedia: () => ({ matches: false }),
    innerWidth: 1600, innerHeight: 1000,
  };
  world.receive = (data, source) => {
    if (!world.messageHandler) throw new Error("session did not register a message listener");
    world.messageHandler({ source: source === undefined ? world.window : source, data });
  };
  world.flushTimers = () => { const pending = world.timers; world.timers = []; pending.forEach((t) => t.fn()); };
  return world;
}

/* 主题「自定义配置」弹框挂在 body 上（05-theme-center 的 zuThemeCreateCenter({ document })）：带 body 的 document 桩。
 * createElement 造带事件收集器与查询面的节点，innerHTML 把 HTML 解析成可查询子树；focus 记到 document.activeElement
 * （弹框的 Tab 焦点圈读它）。 */
function dialogWorld() {
  const made = [];
  const document = { activeElement: null, body: null, createElement: null };
  /* adopt(root)：让一棵节点树的 focus 记到 activeElement 上（面板树、innerHTML 解析出来的子树都要过一遍） */
  const adopt = (root) => { const walk = (n) => { n.ownerDocument = document; n.focus = () => { n.focused = true; document.activeElement = n; }; (n.children || []).forEach(walk); }; walk(root); return root; };
  document.body = adopt(attachHarness(createNode("body", {})));
  document.createElement = (tag) => {
    const node = attachHarness(createNode(tag, {}));
    adopt(node);
    Object.defineProperty(node, "innerHTML", { configurable: true, set(html) {
      node.children = []; node.textParts = [];
      for (const child of parseHtml(html).children) node.appendChild(adopt(child));
    } });
    made.push(node); return node;
  };
  return { document, body: document.body, made, adopt };
}

module.exports = { panelFromHtml, parseHtml, attachHarness, createNode, sessionWorld, dialogWorld, textOf };
