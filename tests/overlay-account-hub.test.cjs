'use strict';
/* 账号管家顶栏胶囊 / 轻面板（src/overlay/05-account-hub-capsule.js）的渲染端行为测试。
 *
 * 规格 account-hub.md（git 历史） §1、§7：默认关闭零 DOM / 零定时器 / 零监听；首个启用帧才建节点，关闭即摘除；
 * 对账拍走 createVisibleInterval；上游字段一律转义；文案全部经 L()；乱序的旧帧不回写；确认重绘后焦点落回按钮。
 * 用最小假 DOM（按类名 / id / 属性选择器查找，innerHTML 解析成节点树）直接加载分片源码。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(path.join(__dirname, "..", "src", "overlay", "05-account-hub-capsule.js"), "utf8");
const VOID = new Set(["br", "input", "img", "hr", "meta", "link"]);
const CJK = /[\u3400-\u9fff\uff01-\uffef\u3000-\u303f]/;
const XSS = '<img src=x onerror=1>';
const XSS_ESC = "&lt;img src=x onerror=1&gt;";

/* ---------- 最小 DOM ---------- */
let activeDocument = null;

function matchCompound(el, compound) {
  const m = compound.match(/^[A-Za-z][\w-]*|\*|^/)[0];
  if (m && m !== "*" && el.tagName !== m.toUpperCase()) return false;
  const rest = compound.slice(m.length);
  const classes = rest.match(/\.[\w-]+/g) || [];
  const ids = rest.match(/#[\w-]+/g) || [];
  const attrs = rest.match(/\[[^\]]+\]/g) || [];
  if (ids.length && ids.some((id) => el.id !== id.slice(1))) return false;
  const own = el.className.split(/\s+/).filter(Boolean);
  if (classes.some((c) => !own.includes(c.slice(1)))) return false;
  return attrs.every((a) => {
    const am = a.slice(1, -1).match(/^([\w-]+)(?:="([^"]*)")?$/);
    if (!am) return false;
    if (!(am[1] in el.attrs)) return false;
    return am[2] === undefined || el.attrs[am[1]] === am[2];
  });
}
function matches(el, selector) {
  return selector.split(",").some((sel) => {
    const parts = sel.trim().split(/\s+/);
    if (!matchCompound(el, parts[parts.length - 1])) return false;
    let node = el.parentNode;
    for (let k = parts.length - 2; k >= 0; k--) {
      while (node && !matchCompound(node, parts[k])) node = node.parentNode;
      if (!node) return false;
      node = node.parentNode;
    }
    return true;
  });
}
function parseInto(parent, html) {
  const stack = [parent];
  const re = /<([A-Za-z][\w-]*)([^>]*)>|<\/([A-Za-z][\w-]*)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[4]) { stack[stack.length - 1]._text += m[4]; continue; }
    if (m[3]) {   // closing tag
      const idx = stack.map((el) => el.tagName).lastIndexOf(m[3].toUpperCase());
      if (idx > 0) stack.length = idx;
      continue;
    }
    const el = new Element(m[1]);
    const attrRe = /([A-Za-z-:]+)(?:="([^"]*)"|'([^']*)')?/g;
    let a;
    while ((a = attrRe.exec(m[2]))) el.attrs[a[1]] = a[2] !== undefined ? a[2] : (a[3] !== undefined ? a[3] : "");
    if ("class" in el.attrs) el.className = el.attrs.class;
    const top = stack[stack.length - 1];
    el.parentNode = top;
    top.children.push(el);
    if (!VOID.has(el.tagName.toLowerCase()) && !/\/\s*$/.test(m[2])) stack.push(el);
  }
}
class ClassList {
  constructor(el) { this.el = el; }
  values() { return this.el.className.split(/\s+/).filter(Boolean); }
  add(...names) { this.el.className = [...new Set(this.values().concat(names))].join(" "); }
  remove(...names) { const drop = new Set(names); this.el.className = this.values().filter((n) => !drop.has(n)).join(" "); }
  toggle(name, force) { const on = force === undefined ? !this.contains(name) : !!force; if (on) this.add(name); else this.remove(name); return on; }
  contains(name) { return this.values().includes(name); }
}
class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.id = ""; this.className = ""; this.attrs = {}; this.style = {};
    this.children = []; this.parentNode = null; this.classList = new ClassList(this);
    this._text = ""; this._html = ""; this.disabled = false; this.listeners = {};
  }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
  get nextElementSibling() { if (!this.parentNode) return null; const s = this.parentNode.children; return s[s.indexOf(this) + 1] || null; }
  get parentElement() { return this.parentNode; }
  get isConnected() { for (let n = this; n; n = n.parentNode) if (n.isRoot) return true; return false; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  get title() { return this.attrs.title || ""; }
  set title(v) { this.attrs.title = String(v); }
  get innerHTML() { return this._html; }
  set innerHTML(html) { this._html = String(html); this.children = []; this._text = ""; parseInto(this, this._html); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this._text = String(v); this.children = []; this._html = ""; }
  appendChild(child) { if (child.parentNode) child.parentNode.removeChild(child); child.parentNode = this; this.children.push(child); return child; }
  removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); child.parentNode = null; return child; }
  insertBefore(node, ref) { if (node.parentNode) node.parentNode.removeChild(node); const i = ref ? this.children.indexOf(ref) : -1; this.children.splice(i < 0 ? this.children.length : i, 0, node); node.parentNode = this; return node; }
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  closest(selector) { for (let n = this; n; n = n.parentNode) if (n.matches && n.matches(selector)) return n; return null; }
  matches(selector) { return matches(this, selector); }
  querySelectorAll(selector) { const out = []; const walk = (el) => { el.children.forEach((c) => { if (c.matches(selector)) out.push(c); walk(c); }); }; walk(this); return out; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  focus() { if (activeDocument) activeDocument.activeElement = this; }
  getBoundingClientRect() { return { top: 0, bottom: 28, left: 0, right: 200, width: 200, height: 28 }; }
}

function makeDoc() {
  const doc = {
    hidden: false, activeElement: null, listeners: {},
    head: Object.assign(new Element("head"), { isRoot: true }),
    body: Object.assign(new Element("body"), { isRoot: true }),
    createElement: (tag) => new Element(tag),
    addEventListener(type, fn) { (doc.listeners[type] = doc.listeners[type] || []).push(fn); },
    removeEventListener(type, fn) { const l = doc.listeners[type] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
    querySelector: () => null,
    querySelectorAll: () => [],
    listenerCount: () => Object.values(doc.listeners).reduce((n, l) => n + l.length, 0),
  };
  activeDocument = doc;
  return doc;
}

/* ---------- 夹具 ---------- */
function boot({ lang = "zh", previous = null, document = null } = {}) {
  const timers = new Map();
  const intervals = [];
  const cleared = [];
  let seq = 0;
  const calls = { L: 0 };
  const win = { innerWidth: 1200, innerHeight: 900, __zusageMobileMode: false };
  if (previous) win.__zuAhStore = { frame: previous, subs: [] };
  const ctx = vm.createContext({
    window: win, document, console, queueMicrotask,
    mobileMode: false,
    state: { lang },
    L: (zh, en) => { calls.L++; return lang === "en" ? en : zh; },
    createVisibleInterval: (fn, ms) => { intervals.push({ fn, ms }); return ++seq; },
    setInterval: (fn, ms) => { intervals.push({ fn, ms, raw: true }); return ++seq; },
    clearInterval: (id) => { cleared.push(id); },
    setTimeout: (fn, ms) => { timers.set(++seq, { fn, ms }); return seq; },
    clearTimeout: (id) => timers.delete(id),
  });
  vm.runInContext(SRC, ctx);
  const fire = (ms) => { const hit = [...timers].find(([, t]) => t.ms === ms); if (hit) { timers.delete(hit[0]); hit[1].fn(); } return !!hit; };
  return { ctx, win, timers, intervals, cleared, fire, calls, frame: (f) => win.__zuAhFrame(f), api: () => win };
}
const ENABLED = (at = 1) => ({ enabled: true, at, settings: { refreshMinutes: 3 }, refreshing: false, switching: false, lastRefreshAt: 0, message: "", dataDir: "D:/accounts",
  current: { accountKey: "cur", label: "cur@example.com", channelLabel: "BigModel", family: "bigmodel" }, currentQuota: null,
  accounts: [
    { id: "cur", accountKey: "cur", label: "cur", channelLabel: "BigModel", family: "bigmodel", quota: null, hasApiKey: false },
    { id: "other", accountKey: "oth", label: "other", channelLabel: "Z.ai", family: "zai", quota: null, hasApiKey: false },
  ],
  hasLast: false, lastSwitch: null });

/* ---------- 默认关闭的零足迹 ---------- */

test("loading the capsule touches no DOM, timer or listener, and a disabled frame keeps it that way", () => {
  const touched = [];
  const tripwire = new Proxy({}, { get: (_t, key) => { touched.push(String(key)); return undefined; } });
  const h = boot({ document: tripwire, previous: { enabled: false, at: 0 } });
  assert.deepEqual(touched, []);
  assert.equal(typeof h.win.__zuAhFrame, "function");
  assert.equal(typeof h.win.__zuAhDetail.render, "function");
  assert.equal(h.timers.size, 0);
  assert.equal(h.intervals.length, 0);
  h.frame({ enabled: false, at: 2 });
  h.frame({ enabled: true, at: 3, storageError: "denied" });   // 读不到存储同样不建节点
  assert.deepEqual(touched, []);
  assert.equal(h.timers.size, 0);
  assert.equal(h.intervals.length, 0);
});

test("the first enabled frame creates style, chip and panel and starts the visible reconciliation; disabling removes them", () => {
  const doc = makeDoc();
  const h = boot({ document: doc });
  assert.equal(doc.body.children.length + doc.head.children.length, 0);
  h.frame(ENABLED(1));
  assert.equal(doc.head.children.length, 1);
  assert.equal(doc.head.children[0].getAttribute("data-zu-ah"), "style");
  assert.deepEqual(doc.body.children.map((c) => c.id), ["zu-ah-chip", "zu-ah-panel"]);
  assert.ok(doc.body.children.every((c) => c.classList.contains("zu-ah-root")));   // 设计 Token 根（ZU_UI_ROOTS）
  // 对账拍走可见性门控：区间里没有裸 setInterval
  assert.deepEqual(h.intervals.map((i) => [i.ms, !!i.raw]), [[600, false]]);
  h.fire(0);   // 首次挂载：没有标题栏就不挂
  assert.equal(doc.listenerCount(), 0);   // 面板没开：document 上零监听
  h.frame({ enabled: false, at: 2 });
  assert.equal(doc.body.children.length + doc.head.children.length, 0);
  assert.deepEqual(h.cleared, [1]);
  // 重新启用会重建
  h.frame(ENABLED(3));
  assert.deepEqual(doc.body.children.map((c) => c.id), ["zu-ah-chip", "zu-ah-panel"]);
  assert.equal(h.intervals.filter((i) => i.ms === 600).length, 2);   // 第二代的对账拍
});

/* ---------- 转义 ---------- */

test("detail and list rendering escape every upstream string", () => {
  const h = boot({ document: makeDoc() });
  const at = Date.now() + 3600e3;
  const detail = {
    fetchedAt: Date.now(), family: "zai",
    channel: { label: XSS, provider: 'x"<b>', family: "zai", host: "https://api.z.ai" },
    credential: { via: "project-token", expiresAt: at },
    customer: { nickName: XSS, email: 'a"<b>', phone: "138****1234", customerNumber: XSS },
    subscription: [{ productName: XSS, version: "<v1>", validStart: XSS, validEnd: XSS, autoRenew: false, nextRenewTime: XSS, billingCycle: XSS, initialPrice: 0 }],
    startPlan: { status: "active", plan: { name: XSS, startsAt: at, endsAt: at }, buckets: [{ models: [XSS], total: 1, used: 0, remaining: 1, usedPct: 0 }],
      claimable: { plans: [{ name: XSS, entitlements: [{ showName: XSS, grantUnits: 5, period: XSS }] }] } },
    quota: { level: XSS, limits: [{ type: XSS, unit: 3, number: 5, percentage: 50, nextResetTime: at }, { type: "TOKENS_LIMIT", unit: 99, number: 7, percentage: 10 }] },
    mcpUsage: { used: 1, limit: 10, remaining: 9 },
    modelUsage: { totalTokens: 1, totalCalls: 1, byModel: [{ name: XSS, tokens: 1 }], series: [{ t: XSS, v: 1 }] },
    toolUsage: { search: 1, webRead: 1, zread: 1, total: 3 },
    performance: [{ date: XSS, proMaxDecodeSpeed: 1, liteDecodeSpeed: 1, proMaxSuccessRate: 1, liteSuccessRate: 1 }],
    errors: [XSS],
  };
  const html = h.win.__zuAhDetail.render(detail);
  assert.equal(html.includes("<img"), false, "raw <img leaked");
  assert.equal(html.includes('x"<b>'), false, "raw quote/tag leaked");   // 渲染器自己的 <b> 是合法标记，只看载荷有没有原样进来
  assert.ok(html.includes(XSS_ESC));
  assert.ok(html.includes("&lt;v1&gt;"));
  assert.ok(html.includes("a&quot;&lt;b&gt;"));
  // 未知 type 原样转义后显示；已知类型走数值分支，额度类型字段本身不进 HTML
  assert.ok(html.includes('<span class="zu-ah-dmn">&lt;img src=x onerror=1&gt;</span>'));
  assert.ok(html.includes('<span class="zu-ah-dmn">额度</span>'));
  assert.equal(html.includes('<span class="zu-ah-dmn">TIME_LIMIT'), false);
  // 列表辅助：额度条、🔑 徽标、通道徽标
  const H = h.win.__zuAhHelpers;
  const bars = H.listBars({ stale: true, error: XSS, limits: [{ type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 50, nextResetTime: at }, { type: XSS, percentage: 5 }] });
  assert.equal(bars.includes("<img"), false);
  assert.ok(bars.includes(XSS_ESC));   // 陈旧行的错误文案
  assert.ok(bars.includes("数据陈旧"));
  const badge = H.keyBadge({ id: '"><img>', autoToken: null, hasApiKey: false }, "x");
  assert.equal(badge.includes("<img"), false);
  assert.ok(badge.includes("data-id=\"&quot;&gt;&lt;img&gt;\""));
  const meta = H.metaBadges({ channelLabel: XSS, family: "zai" });
  assert.equal(meta.includes("<img"), false);
  assert.equal(H.planTitle({ quota: { subscription: { productName: XSS } } }).includes("<img"), true);   // 标题是纯文本，由调用方转义
  assert.equal(H.esc("<b>&\"'"), "&lt;b&gt;&amp;&quot;&#39;");
  // 体验套餐未开通时的「可领取」分支：套餐名、权益名与周期都来自上游
  const claimable = h.win.__zuAhDetail.render({ family: "bigmodel", startPlan: { status: "none", plan: null, planVersion: null, buckets: [],
    claimable: { plans: [{ name: XSS, entitlements: [{ showName: XSS, grantUnits: 5, period: XSS }] }] } } });
  assert.equal(claimable.includes("<img"), false);
  assert.ok(claimable.includes(XSS_ESC));
});

/* ---------- 双语 ---------- */

test("every user-visible string goes through the bilingual dictionary", () => {
  const at = Date.now() + 3600e3;
  const asciiDetail = {
    fetchedAt: Date.now(), family: "zai",
    channel: { label: "Z.ai global", provider: "zai", family: "zai", host: "https://api.z.ai" },
    credential: { via: "manual", expiresAt: at },
    customer: { nickName: "alice", email: "alice@example.com", phone: "138****1234", customerNumber: "C1" },
    subscription: [{ productName: "Plan", version: "V2", validStart: "2026-11-01", validEnd: "2027-11-01", autoRenew: true, nextRenewTime: "2027-11-01", billingCycle: "annually", initialPrice: 5628 }],
    startPlan: { status: "active", plan: { name: "Start", startsAt: at, endsAt: at }, buckets: [{ models: ["glm-x"], total: 1, used: 0, remaining: 1, usedPct: 0 }], claimable: { plans: [{ name: "Start", entitlements: [{ showName: "glm-x", grantUnits: 5, period: "daily" }] }] } },
    quota: { level: "max", limits: [{ type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 50, nextResetTime: at }, { type: "TIME_LIMIT", unit: 1, number: 1, percentage: 10, usage: 4000, currentValue: 400, remaining: 3600 }, { type: "CREDIT_LIMIT", unit: 3, number: 5, percentage: 50, usage: 100, currentValue: 50, remaining: 50 }, { type: "MCP_USAGE_LIMIT", percentage: 50 }] },
    resetCards: { fiveHour: [at], week: [at], lastWeek: at },
    mcpUsage: { used: 1, limit: 10, remaining: 9, nextResetAt: at },
    modelUsage: { totalTokens: 123456789, totalCalls: 321, byModel: [{ name: "glm-x", tokens: 100 }], series: [{ t: "11-25", v: 1 }, { t: "11-26", v: 2 }], activeDays: 2, avgTokensPerCall: 3000 },
    toolUsage: { search: 11, webRead: 8, zread: 0, total: 19 },
    performance: [{ date: "2026-12-01", proMaxDecodeSpeed: 112, liteDecodeSpeed: 93, proMaxSuccessRate: 0.997, liteSuccessRate: 0.997 }],
  };
  const zh = boot({ document: makeDoc(), lang: "zh" });
  zh.win.__zuAhFrame(ENABLED(1));
  const zhHtml = zh.win.__zuAhDetail.render(asciiDetail) + zh.win.__zuAhHelpers.listBars({ limits: [{ type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 50 }] });
  assert.ok(CJK.test(zhHtml));
  const en = boot({ document: makeDoc(), lang: "en" });
  en.win.__zuAhFrame(ENABLED(1));
  const enHtml = en.win.__zuAhDetail.render(asciiDetail) + en.win.__zuAhHelpers.listBars({ limits: [{ type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 50 }, { type: "TOKENS_LIMIT", unit: 6, number: 1, percentage: 10 }] });
  assert.equal(CJK.test(enHtml), false, "English render still contains CJK text");
  assert.ok(enHtml.includes("Account & subscription") && enHtml.includes("Quota details") && enHtml.includes("Reset cards"));
  assert.ok(enHtml.includes("123.5M") && enHtml.includes("5-hour quota"));   // 英文用 K/M/B
  assert.ok(en.calls.L > 80);
  // 两种语言的面板骨架、空态与凭据页也都走字典
  const panel = en.ctx.document.body.children[1];
  assert.equal(CJK.test(panel.innerHTML), false);
  assert.ok(panel.innerHTML.includes("Account hub") && panel.innerHTML.includes("Refresh quota"));
  const zhPanel = zh.ctx.document.body.children[1];
  assert.ok(zhPanel.innerHTML.includes("账号管家") && zhPanel.innerHTML.includes("刷额度"));
});

/* ---------- 帧时序与焦点 ---------- */

test("a stale frame arriving late does not overwrite a newer one", () => {
  const h = boot({ document: makeDoc() });
  h.frame(ENABLED(10));
  h.frame({ ...ENABLED(10), message: "same stamp, later arrival" });   // 同一毫秒的帧按到达顺序：后来的赢
  assert.equal(h.win.__zuAhStore.frame.message, "same stamp, later arrival");
  h.frame({ enabled: false, at: 4 });   // 迟到的旧帧（比如关闭前发出的慢回执）：丢弃
  assert.equal(h.win.__zuAhStore.frame.enabled, true);
  assert.equal(h.ctx.document.body.children.length, 2);
  h.frame({ enabled: false, at: 11 });
  assert.equal(h.win.__zuAhStore.frame.enabled, false);
});

test("the inline switch confirm keeps focus on the re-rendered button and Escape stays inside the panel", () => {
  const doc = makeDoc();
  const h = boot({ document: doc });
  h.frame(ENABLED(1));
  const chip = doc.body.children[0];
  const panel = doc.body.children[1];
  h.fire(0);   // 没有标题栏（欢迎页）：胶囊不挂，面板骨架留在 body
  assert.equal(chip.parentNode, null);
  assert.deepEqual(doc.body.children, [panel]);
  chip.listeners.click[0]({ preventDefault() {}, stopPropagation() {} });
  assert.equal(panel.classList.contains("open"), true);
  assert.equal(doc.listenerCount(), 2);   // 点外部收起 / Escape，只在面板开着时挂（resize 挂在 window 上）
  const first = panel.querySelector(".zu-ahp-use");
  assert.equal(first.getAttribute("data-id"), "other");
  const click = (target) => panel.listeners.click[0]({ target });
  click(first);
  assert.equal(doc.activeElement.getAttribute("data-id"), "other");   // 重绘换掉了按钮：焦点落回新按钮
  assert.notEqual(doc.activeElement, first);
  h.fire(3100);   // 确认态 3s 过期后再重绘一次：焦点仍在
  assert.equal(doc.activeElement.getAttribute("data-id"), "other");
  // Escape：焦点在面板里 → 收起并把焦点还给胶囊
  const esc = (target) => doc.listeners.keydown[0]({ key: "Escape", target, preventDefault() {}, stopPropagation() {} });
  esc(doc.activeElement);
  assert.equal(panel.classList.contains("open"), false);
  assert.equal(doc.activeElement, chip);
  assert.equal(doc.listenerCount(), 0);
});

/* ---------- 启动分片契约（跨热重载的回调与请求交接） ---------- */

test("the boot fragment keeps account-hub callbacks per generation and never re-sends last generation's requests", () => {
  const boot = fs.readFileSync(path.join(__dirname, "..", "src", "overlay", "00-boot-state-i18n.js"), "utf8");
  assert.equal(boot.includes("__zuAhRequestCallbacks"), false);   // 回调表不再挂在 window 上跨代存活
  assert.equal(boot.includes("/^account-hub-/.test(prevRequests[ci].action)"), false);
  /* 跨代只保留取消类动作（增强 + 建议）：旧代的取消若被丢弃，主进程在途请求会跑到自然结算；
   * 其余动作（尤其 account-hub-*）一律不带入新代重发。 */
  assert.ok(boot.includes('prevReq.action === "prompt-enhance-cancel" || prevReq.action === "prompt-suggest-cancel"'));
  assert.ok(boot.includes('typeof prevReq.requestId === "string"'));
  assert.ok(boot.includes('"#zu-ah-chip,#zu-ah-panel,style[data-zu-ah]"'));   // 旧代节点启动自清
  assert.ok(boot.includes("delete accountHubCallbacks[id]"));
});

/* ---------- 第 2 轮复审（渲染端）的补充用例 ---------- */

test("card counts use the English singular for one card", () => {
  const at = Date.now() + 3600e3;
  const en = boot({ document: makeDoc(), lang: "en" });
  const meta = en.win.__zuAhHelpers.metaBadges({ channelLabel: "BigModel", family: "bigmodel", quota: { resetCards: { fiveHour: [at], week: [] } } });
  assert.ok(meta.includes("5H card 1 card"), meta);
  assert.equal(meta.includes("1 cards"), false);
  const zh = boot({ document: makeDoc(), lang: "zh" });
  assert.ok(zh.win.__zuAhHelpers.metaBadges({ channelLabel: "BigModel", family: "bigmodel", quota: { resetCards: { fiveHour: [at, at + 60000], week: [] } } }).includes("5H 卡 2 张"));
  const two = en.win.__zuAhHelpers.metaBadges({ channelLabel: "BigModel", family: "bigmodel", quota: { resetCards: { fiveHour: [at, at + 60000], week: [at] } } });
  assert.ok(two.includes("5H card 2 cards") && two.includes("weekly card 1 card"), two);
});

/* ---------- 贡献者追加提交（d4541ae6）并入后的契约 ---------- */

test("subscription prices are shown in yuan as paid, never divided by 100", () => {
  const h = boot({ document: makeDoc(), lang: "zh" });
  const base = { fetchedAt: Date.now(), family: "bigmodel",
    channel: { label: "BigModel", provider: "bigmodel", family: "bigmodel", host: "https://bigmodel.cn" } };
  const sub = { productName: "GLM Coding Max", version: "v2", validStart: "2026-01-01", validEnd: "2027-01-01", autoRenew: true, nextRenewTime: "2027-01-01", billingCycle: "annually" };
  const full = h.win.__zuAhDetail.render({ ...base, subscription: [{ ...sub, initialPrice: 5628, actualPrice: 4999, renewPrice: 5628 }] });
  assert.ok(full.includes("¥4999.00"), full.slice(Math.max(0, full.indexOf("购买价") - 40), full.indexOf("购买价") + 160));   // 实付价优先
  assert.ok(full.includes("续费价") && full.includes("¥5628.00"));
  assert.equal(full.includes("56.28"), false);   // 旧版把元当成分
  const list = h.win.__zuAhDetail.render({ ...base, subscription: [{ ...sub, initialPrice: 5628 }] });
  assert.ok(list.includes("¥5628.00") && !list.includes("续费价"));   // 没有实付价时回落到列表价；没有续费价就不出这一行
  const bad = h.win.__zuAhDetail.render({ ...base, subscription: [{ ...sub, initialPrice: "5628", actualPrice: NaN, renewPrice: "7" }] });
  assert.equal(bad.includes("5628") || bad.includes("NaN"), false);   // 非数值不显示
  const en = boot({ document: makeDoc(), lang: "en" });
  const enHtml = en.win.__zuAhDetail.render({ ...base, family: "zai", subscription: [{ ...sub, initialPrice: 5628, actualPrice: 4999, renewPrice: 5628 }] });
  assert.ok(enHtml.includes("Purchase price") && enHtml.includes("Renewal price") && enHtml.includes("$4999.00"), "bilingual labels");
  assert.equal(CJK.test(enHtml), false);
});

test("account names fall back from label to nickname before the email", () => {
  const h = boot({ document: makeDoc() });
  const H = h.win.__zuAhHelpers;
  assert.equal(H.accName({ label: "备注", name: "nick", email: "a@b.c" }), "备注");
  assert.equal(H.accName({ name: "nick", email: "a@b.c" }), "nick");
  assert.equal(H.accName({ email: "a@b.c" }), "a@b.c");
});

/* ---------- 胶囊显示偏好（v547 ah_capsule_*，frame.settings.capsule） ---------- */

test("capsule prefs hide the dot, name, tier and cap the quota bars; frames without the field keep everything on", () => {
  const doc = makeDoc();
  // 标题栏组：ahMount 找到组才渲染胶囊（无头窗口不挂，规格 §1）
  const group = new Element("div");
  group.appendChild(new Element("button"));
  const row = new Element("div");
  row.appendChild(group);
  const header = new Element("header");
  header.attrs["data-testid"] = "workspace-header";
  header.appendChild(row);
  header.isRoot = true;
  doc.querySelector = () => header;
  const h = boot({ document: doc });
  const chip = () => doc.body.children.find((c) => c.id === "zu-ah-chip") || group.querySelector("#zu-ah-chip");   // 挂载后迁入标题栏组
  const tick = () => { const hit = h.intervals.filter((i) => i.ms === 600).at(-1); hit.fn(); };   // 对账拍在 intervals 里，手动触发
  const quota = { level: "Pro", limits: [{ percentage: 10, unit: "t", number: 1 }, { percentage: 20, unit: "t", number: 2 }, { percentage: 30, unit: "t", number: 3 }, { percentage: 40, unit: "t", number: 4 }] };
  // 旧主进程（无 settings.capsule 字段）：全开、3 条——原行为向后兼容
  h.frame(Object.assign(ENABLED(1), { currentQuota: quota }));
  h.fire(0);
  assert.equal(chip().querySelector(".zu-ah-dot").style.display, "");
  assert.equal(chip().querySelector(".zu-ah-name").style.display, "");
  assert.equal(chip().querySelector(".zu-ah-tier").style.display, "");
  assert.equal(chip().querySelector(".zu-ah-bars").children.length, 3);
  // 偏好帧：点/徽标隐藏、名字保留、额度条封顶 1 条
  h.frame(Object.assign(ENABLED(2), { settings: { refreshMinutes: 3, capsule: { dot: false, name: true, tier: false, bars: 1 } }, currentQuota: quota }));
  tick();
  assert.equal(chip().querySelector(".zu-ah-dot").style.display, "none");
  assert.equal(chip().querySelector(".zu-ah-name").style.display, "");
  assert.equal(chip().querySelector(".zu-ah-name").textContent, "cur@example.com");
  assert.equal(chip().querySelector(".zu-ah-tier").style.display, "none");
  assert.equal(chip().querySelector(".zu-ah-bars").children.length, 1, "bars 封顶按偏好条数");
  assert.equal(chip().querySelector(".zu-ah-bars").style.display, "");
  // 非法 bars 负值与越界都夹取；全关时额度条容器隐藏
  h.frame(Object.assign(ENABLED(3), { settings: { refreshMinutes: 3, capsule: { dot: true, name: false, tier: true, bars: 9 } }, currentQuota: quota }));
  tick();
  assert.equal(chip().querySelector(".zu-ah-bars").children.length, 3);
  h.frame(Object.assign(ENABLED(4), { settings: { refreshMinutes: 3, capsule: { dot: true, name: false, tier: true, bars: 0 } }, currentQuota: quota }));
  tick();
  assert.equal(chip().querySelector(".zu-ah-bars").children.length, 0);
  assert.equal(chip().querySelector(".zu-ah-bars").style.display, "none");
});

/* ---------- 巡检修复（WDA-73/74） ---------- */

test("WDA-73/74: account hub registers #zu-ah-panel in overlay exemptions, uses onPrimary on confirm, has narrow rules, and guards IME Enter", () => {
  const rootDir = path.join(__dirname, "..");
  const bootSrc = fs.readFileSync(path.join(rootDir, "src/overlay/00-boot-state-i18n.js"), "utf8");
  const s10Src = fs.readFileSync(path.join(rootDir, "src/overlay/10-instance-subpanel-and-composer.js"), "utf8");
  const capSrc = fs.readFileSync(path.join(rootDir, "src/overlay/05-account-hub-capsule.js"), "utf8");
  const setSrc = fs.readFileSync(path.join(rootDir, "src/overlay/09-account-hub-settings.js"), "utf8");
  assert.ok(bootSrc.includes("#zu-ah-panel"), "00 启动自清含 #zu-ah-panel");
  assert.ok(s10Src.includes("#zu-ah-panel"), "10 isOwnOverlay/OWN_LAYER_SEL 含 #zu-ah-panel");
  assert.ok(capSrc.includes('#zu-ah-panel .fbtn.zu-ah-confirm{background:" + C.red + ";border-color:" + C.red + ";color:" + C.onPrimary'),
    "轻面板确认按钮使用 C.onPrimary 反色令牌");
  assert.ok(capSrc.includes('.zu-ah-acc button.zu-ah-confirm{background:" + C.red + ";color:" + C.onPrimary'),
    "行内确认按钮使用 C.onPrimary 反色令牌");
  assert.equal(/\.zu-ah-confirm\{[^}]*C\.text/.test(capSrc), false, "任何 .zu-ah-confirm 规则都不得用 C.text");
  assert.ok(capSrc.includes("@media (max-width:860px)") && capSrc.includes("@media (max-width:720px)"), "窄窗胶囊降级媒体查询就位");
  assert.ok(capSrc.includes("e.isComposing"), "输入确认守卫 IME 组合态");
  assert.ok(capSrc.includes("Math.max(120,"), "紧凑视口高度下限收紧至 120px");
  assert.ok(setSrc.includes("color-scheme:inherit") && setSrc.includes(".zu-ah .zu-ah-select option"), "设置页下拉含 color-scheme 与 option 令牌");
});

