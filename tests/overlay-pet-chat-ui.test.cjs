/* overlay-pet-chat-ui.test.cjs（F）——05-pet-chat-ui.js 门面：文档级单例浮窗（body 级根、
 * no-drag、z Token）、open/close 焦点恢复与取消、send 装配（follow/local 模型来源、乐观泡、
 * 错误回滚与重试文案）、历史渲染 textContent 转义与钳高展开、停止/清理/能力缺失守卫、
 * 手机远控不创建。vm + 极小 DOM 桩（零联网）。 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readOverlayPart } = require("./helpers/overlay-extract.cjs");

/* ---------- 极小 DOM 桩 ---------- */

class FakeEl {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    this.children = [];
    this.parentNode = null;
    this.className = "";
    this._own = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.placeholder = "";
    this.type = "";
    this.tagName = String(tag).toUpperCase();
    this.listeners = {};
    const styleStore = {};
    this.style = {
      setProperty(k, v) { styleStore[k] = v; },
      getPropertyValue(k) { return styleStore[k] === undefined ? "" : styleStore[k]; },
      display: "",
      get left() { return styleStore.left || ""; },
      set left(v) { styleStore.left = v; },
      get top() { return styleStore.top || ""; },
      set top(v) { styleStore.top = v; },
    };
    this._cls = new Set();
  }
  get classList() {
    const self = this;
    return {
      add(...cs) { cs.forEach((c) => self._cls.add(c)); },
      remove(...cs) { cs.forEach((c) => self._cls.delete(c)); },
      toggle(c) { self._cls.has(c) ? self._cls.delete(c) : self._cls.add(c); return self._cls.has(c); },
      contains(c) { return self._cls.has(c); },
    };
  }
  get className() { return Array.from(this._cls).join(" "); }
  set className(v) { this._cls = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get textContent() { return this._own + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this._own = String(v == null ? "" : v); }
  get offsetWidth() { return 340; }
  get offsetHeight() { return 440; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, ev) { (this.listeners[type] || []).slice().forEach((fn) => fn(ev || {})); }
  focus() { this.focused = true; }
  querySelector(sel) { return this._all(sel)[0] || null; }
  _all(sel) {
    const out = [];
    const m = sel.match(/^([a-z]+)\.([A-Za-z0-9-]+)$/);
    const tagOnly = /^[a-z]+$/.test(sel) ? sel : null;
    const walk = (n) => { for (const c of n.children) { if ((m && c.tag === m[1] && c._cls.has(m[2])) || (tagOnly && c.tag === tagOnly)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
}

/* ---------- vm 装配 ---------- */

function makeWorld(opts) {
  const o = opts || {};
  const html = new FakeEl("html");
  const head = new FakeEl("head");
  const body = new FakeEl("body");
  html.appendChild(head);
  html.appendChild(body);
  const doc = { documentElement: html, head, body, activeElement: o.activeElement || null, createElement: (t) => new FakeEl(t) };
  doc.createTextNode = (t) => { const el = new FakeEl("#text"); el.textContent = t; return el; };
  doc.querySelector = (sel) => {
    const m = sel.match(/^([a-z]+)\.([A-Za-z0-9-]+)$/);
    const walk = (n) => { for (const c of n.children) { if (m && c.tag === m[1] && c._cls.has(m[2])) return c; const r = walk(c); if (r) return r; } return null; };
    return walk(html);
  };
  const world = {
    doc, requests: [], cfgWrites: [], confirms: [],
    lang: "zh", clientOk: o.clientOk !== false, mobileMode: o.mobileMode === true,
    respond: o.respond || function (action, payload) {
      if (action === "pet-lib-chat-history") return { ok: true, messages: o.history || [], rounds: (o.history || []).length / 2, bytes: 10, budget: { date: "2026-12-03", used: 1, max: 20 } };
      if (action === "pet-lib-chat-cancel") return { ok: true, cancelled: true };
      return { ok: false, error: "unavailable" };
    },
  };
  const sb = {
    console, Date, JSON, Math, Number, Object, Array, String, RegExp, isNaN, isFinite, parseInt,
    setTimeout, clearTimeout, document: doc,
    window: { innerWidth: 1024, innerHeight: 768 },
    MY_GEN: "G1",
    L: (zh, en) => (world.lang === "en" ? en : zh),
    mobileMode: undefined,   // 由用例按 world.mobileMode 注入
    zuPetClient: world.clientOk ? {
      request: (action, payload, done, ms) => {
        world.requests.push({ action, payload, ms });
        Promise.resolve().then(() => done(world.respond(action, payload)));
      },
    } : undefined,
    zuPetBhv: o.noBhv ? undefined : {
      caps: () => o.caps || { chat: { supported: true } },
      cfg: () => o.cfgDoc || null,
      onCfg: (fn) => { world.cfgSub = fn; return () => { world.cfgSub = null; }; },
      setCfg: (patch, done) => { world.cfgWrites.push(patch); if (done) Promise.resolve().then(() => done({ ok: true })); },
    },
    zuConfirm: o.noConfirm ? undefined : (title, desc, okText, onOk) => { world.confirms.push({ title, desc }); onOk(); },
  };
  Object.defineProperty(sb, "mobileMode", { get: () => world.mobileMode, configurable: true });
  vm.runInNewContext(readOverlayPart("05-pet-env-core.js"), sb, { filename: "05-pet-env-core.js" });
  vm.runInNewContext(readOverlayPart("05-pet-chat-core.js"), sb, { filename: "05-pet-chat-core.js" });
  vm.runInNewContext(readOverlayPart("05-pet-chat-ui.js"), sb, { filename: "05-pet-chat-ui.js" });
  world.sb = sb;
  world.zuPetChat = sb.zuPetChat;
  return world;
}

function bubbleTexts(world) {
  const hist = world.doc.body._all("div.zu-pet3-chat-hist")[0];
  return hist ? hist.children.map((c) => c.textContent) : [];
}

const CHAT_OK = function (action, payload) {
  if (action === "pet-lib-chat-send") return { ok: true, reply: { text: "宠物回复正文", at: 1, source: "model", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, model: "glm-x" }, budget: { date: "2026-12-03", used: 2, max: 20 }, history: { rounds: 3 } };
  return { ok: false, error: "unavailable" };
};

test("顶层零副作用", () => {
  const SRC = readOverlayPart("05-pet-chat-ui.js");
  assert.ok(!/\b(setTimeout|setInterval|requestAnimationFrame)\s*\(/.test(SRC), "无周期定时器");
});

test("open：body 级单例根、no-drag、z Token、aria、历史加载；重复 open 不叠窗", async () => {
  const w = makeWorld({ history: [{ role: "user", text: "之前的问题", at: 1 }, { role: "assistant", text: "之前的回答", at: 2 }] });
  const root = w.zuPetChat.open("native:g", { left: 10, top: 10, right: 60, bottom: 30 });
  assert.ok(root);
  assert.equal(w.doc.body.children.length, 1, "body 单一根");
  assert.equal(root.getAttribute("role"), "dialog");
  assert.ok(root.style.getPropertyValue("-webkit-app-region") === "no-drag", "no-drag 显式声明");
  const style = w.doc.querySelector("style.zu-pet3-chat-style");
  assert.ok(style && style.textContent.indexOf("--zu-ui-z-modal") >= 0, "层级走 z Token");
  assert.ok(style.textContent.indexOf(".zu-pet3-chat") >= 0);
  await new Promise((r) => setTimeout(r, 10));
  const texts = bubbleTexts(w);
  assert.ok(texts.some((t) => t.indexOf("之前的问题") >= 0) && texts.some((t) => t.indexOf("之前的回答") >= 0), "历史渲染");
  assert.ok(w.requests.some((r) => r.action === "pet-lib-chat-history"));
  assert.ok(w.requests.every((r) => r.action !== "pet-lib-chat-send"), "打开零模型请求");
  const root2 = w.zuPetChat.open("native:c", null);
  assert.equal(w.doc.body.children.length, 1, "重复 open 不叠窗");
  assert.ok(root2);
  assert.ok(w.zuPetChat.isOpen());
});

test("send（follow）：模型来自会话注入点、用户泡即时、回复渲染、输入清空", async () => {
  const w = makeWorld({ respond: CHAT_OK });
  w.zuPetChat.setSessionModel(() => ({ providerId: "plan:p1", modelId: "glm-x" }));
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  await new Promise((resolve) => w.zuPetChat.send("native:g", "你好呀", resolve));
  const sendReq = w.requests.filter((r) => r.action === "pet-lib-chat-send").pop();
  assert.deepEqual(JSON.parse(JSON.stringify(sendReq.payload)), { petKey: "native:g", text: "你好呀", model: { providerId: "plan:p1", modelId: "glm-x" } });
  const texts = bubbleTexts(w).join("|");
  assert.ok(texts.indexOf("你好呀") >= 0 && texts.indexOf("宠物回复正文") >= 0);
  assert.ok(texts.indexOf("本地台词") < 0, "模型回复无本地标注");
  const hist = w.doc.body._all("div.zu-pet3-chat-hist")[0];
  const input = w.doc.body._all("textarea")[0];
  assert.equal(input.value, "", "发送后输入清空");
  assert.ok(hist);
});

test("send（本地哨兵）：payload model={providerId:local}、回复带「本地台词」标注、预算行更新", async () => {
  const w = makeWorld({
    respond: function (action) {
      if (action === "pet-lib-chat-send") return { ok: true, reply: { text: "我一直在这儿。", at: 1, source: "local", usage: null, model: null }, budget: { date: "d", used: 0, max: 20 }, history: { rounds: 1 } };
      if (action === "pet-lib-chat-history") return { ok: true, messages: [], rounds: 0, bytes: 0, budget: { date: "d", used: 0, max: 20 } };
      return { ok: false, error: "unavailable" };
    },
  });
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  const modelSel = w.doc.body._all("select")[1];
  modelSel.value = "local";
  modelSel.fire("change");
  await new Promise((resolve) => w.zuPetChat.send("native:g", "hello there friend", resolve));
  const sendReq = w.requests.filter((r) => r.action === "pet-lib-chat-send").pop();
  assert.deepEqual(JSON.parse(JSON.stringify(sendReq.payload.model)), { providerId: "local" }, "本地哨兵透传主进程");
  assert.ok(bubbleTexts(w).join("|").indexOf("本地台词") >= 0, "来源标注");
});

test("send 失败：乐观泡回滚、错误状态文案、用户可再次发送（重试）", async () => {
  let fail = true;
  const w = makeWorld({
    respond: function (action) {
      if (action === "pet-lib-chat-send") return fail ? { ok: false, error: "network" } : CHAT_OK(action);
      if (action === "pet-lib-chat-history") return { ok: true, messages: [], rounds: 0, bytes: 0, budget: null };
      return { ok: true, cancelled: true };
    },
  });
  w.zuPetChat.setSessionModel(() => ({ providerId: "plan:p1", modelId: "glm-x" }));
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  await new Promise((resolve) => w.zuPetChat.send("native:g", "你好", resolve));
  assert.ok(bubbleTexts(w).join("|").indexOf("你好") < 0, "失败的乐观泡回滚");
  const status = w.doc.body._all("div.zu-pet3-chat-src").map((c) => c.textContent).join("|");
  assert.ok(status.indexOf("网络失败") >= 0, "失败文案");
  assert.equal(w.zuPetChat.status().sending, false);
  fail = false;
  await new Promise((resolve) => w.zuPetChat.send("native:g", "你好", resolve));
  assert.ok(bubbleTexts(w).join("|").indexOf("宠物回复正文") >= 0, "重试成功");
});

test("model_unavailable：无会话模型时明确报不可用，不隐式换源；本地哨兵可用", async () => {
  const w = makeWorld({ respond: CHAT_OK });
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  const res = await new Promise((resolve) => w.zuPetChat.send("native:g", "你好", resolve));
  assert.equal(res.error, "model_unavailable");
  assert.equal(w.requests.filter((r) => r.action === "pet-lib-chat-send").length, 0, "零模型请求");
  const res2 = await new Promise((resolve) => w.zuPetChat.send("native:g", "你好", resolve));
  assert.equal(res2.error, "model_unavailable");
});

test("能力缺失：caps.chat 不支持 → 输入禁用 + 需重启状态；client 缺失 open 拒绝", async () => {
  const w = makeWorld({ caps: { chat: { supported: false, reason: "restart-required" } } });
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  const input = w.doc.body._all("textarea")[0];
  assert.equal(input.disabled, true);
  const status = w.doc.body._all("div.zu-pet3-chat-src").map((c) => c.textContent).join("|");
  assert.ok(status.indexOf("完全重启") >= 0);
  const w2 = makeWorld({ clientOk: false });
  assert.equal(w2.zuPetChat.open("native:g", null), null);
  assert.equal(w2.doc.body.children.length, 0);
});

test("转义与展开：历史/回复一律 textContent；钳高消息点击展开", async () => {
  const evil = "<img src=x onerror=alert(1)> " + "很长的一段内容".repeat(30) + " [动作:wave](https://x) `code` **md**";
  const w = makeWorld({ history: [{ role: "user", text: evil, at: 1 }, { role: "assistant", text: evil, at: 2 }] });
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  const hist = w.doc.body._all("div.zu-pet3-chat-hist")[0];
  const msgs = hist.children.filter((c) => c._cls.has("zu-pet3-chat-msg"));
  assert.ok(msgs.length >= 2);
  assert.equal(msgs[0].textContent, evil, "原始文本进 textContent，无 HTML 解析");
  assert.ok(msgs[0]._cls.has("clamp"), "长消息默认钳高");
  msgs[0].fire("click");
  assert.ok(!msgs[0]._cls.has("clamp"), "点击展开");
  msgs[0].fire("click");
  assert.ok(msgs[0]._cls.has("clamp"), "再点收起");
});

test("stop/close：停止发 cancel、关闭摘根并恢复焦点、Escape 关闭", async () => {
  const focusTarget = new FakeEl("button");
  const w = makeWorld({ respond: function (action) { return { ok: true, cancelled: true }; }, activeElement: focusTarget });
  w.zuPetChat.setSessionModel(() => ({ providerId: "plan:p1", modelId: "glm-x" }));
  w.zuPetChat.open("native:g", null);
  w.zuPetChat.send("native:g", "hi", null);
  await new Promise((r) => setTimeout(r, 10));
  w.zuPetChat.cancel();
  assert.ok(w.requests.some((r) => r.action === "pet-lib-chat-cancel"), "停止发取消");
  const stopBtn = w.doc.body._all("button").find((b) => b.textContent === "停止");
  assert.ok(stopBtn);
  w.zuPetChat.close();
  assert.equal(w.zuPetChat.isOpen(), false);
  assert.equal(w.doc.body.children.length, 0, "根已摘除");
  assert.equal(focusTarget.focused, true, "焦点恢复");
  assert.ok(w.requests.some((r) => r.action === "pet-lib-chat-cancel"), "关闭也取消在途");
  // Escape 关闭
  const w3 = makeWorld({});
  const root3 = w3.zuPetChat.open("native:g", null);
  root3.fire("keydown", { key: "Escape", stopPropagation() { } });
  assert.equal(w3.zuPetChat.isOpen(), false);
});

test("清理历史：经 zuConfirm 确认后 delete；无 zuConfirm 直接执行", async () => {
  const w = makeWorld({ respond: function (action) { return action === "pet-lib-chat-delete" ? { ok: true } : { ok: true, messages: [], rounds: 0, bytes: 0, budget: null }; } });
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  const clearBtn = w.doc.body._all("button").find((b) => b.textContent === "清理历史");
  assert.ok(clearBtn);
  clearBtn.fire("click");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(w.confirms.length, 1, "破坏操作走确认");
  assert.ok(w.requests.some((r) => r.action === "pet-lib-chat-delete" && r.payload.mode === "all"));
  const w2 = makeWorld({ noConfirm: true, respond: function (action) { return action === "pet-lib-chat-delete" ? { ok: true } : { ok: true, messages: [], rounds: 0, bytes: 0, budget: null }; } });
  w2.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  const clearBtn2 = w2.doc.body._all("button").find((b) => b.textContent === "清理历史");
  clearBtn2.fire("click");
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(w2.requests.some((r) => r.action === "pet-lib-chat-delete"));
});

test("历史轮数下拉变更写 sidecar；手机远控不创建浮窗", async () => {
  const w = makeWorld({});
  w.zuPetChat.open("native:g", null);
  const sel = w.doc.body._all("select")[0];
  assert.ok(sel && sel.children.some((c) => c.value === "6"));
  sel.value = "10";
  sel.fire("change");
  assert.deepEqual(JSON.parse(JSON.stringify(w.cfgWrites[w.cfgWrites.length - 1])), { "chat.historyRounds": 10 });
  w.zuPetChat.close();
  const w2 = makeWorld({ mobileMode: true });
  assert.equal(w2.zuPetChat.open("native:g", null), null);
  assert.equal(w2.doc.body.children.length, 0);
});

test("dispose：close + 样式表摘除 + 会话模型注入点清空", async () => {
  const w = makeWorld({});
  w.zuPetChat.setSessionModel(() => ({ providerId: "p", modelId: "m" }));
  w.zuPetChat.open("native:g", null);
  const style = w.doc.querySelector("style.zu-pet3-chat-style");
  w.zuPetChat.dispose();
  assert.equal(w.zuPetChat.isOpen(), false);
  assert.ok(!style.parentNode, "样式表已摘除");
  assert.equal(w.doc.body.children.length, 0);
});
