/* overlay-pet-chat-ui.test.cjs（A03'）——05-pet-chat-ui.js 门面（PC4 Beta 收敛重写）：
 * 文档级单例浮窗（body 级根、no-drag、z Token）、open/close 焦点恢复与取消、单入口 send 装配
 * （模型三态只读 cfg.chat.mode，选择器在陪伴区 UI；V2 wire action pet-lib-pc4-chat-*；
 * 本地模式不要求聊天能力 caps——T091；错误 / 取消回执不改模型选择）、本地 / AI 徽标、
 * 历史渲染 textContent 转义与钳高展开、停止/清理/能力缺失守卫、手机远控不创建；
 * v595：标题栏拖动（夹紧 / 记住位置 / dispose 复位）、右下角调大小、「⋯」菜单（历史轮数 +
 * 清理历史）、合并的发送/停止按钮、气泡元信息与宠物显示名。vm + 极小 DOM 桩（零联网）。 */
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
      get width() { return styleStore.width || ""; },
      set width(v) { styleStore.width = v; },
      get height() { return styleStore.height || ""; },
      set height(v) { styleStore.height = v; },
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
  removeEventListener(type, fn) { const a = this.listeners[type]; const i = a ? a.indexOf(fn) : -1; if (i >= 0) a.splice(i, 1); }
  fire(type, ev) { (this.listeners[type] || []).slice().forEach((fn) => fn(ev || {})); }
  setPointerCapture() { this.captured = true; }
  releasePointerCapture() { this.captured = false; }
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
  const doc = { documentElement: html, head, body, activeElement: o.activeElement || null, createElement: (t) => new FakeEl(t), listeners: {} };
  doc.addEventListener = (type, fn) => { (doc.listeners[type] = doc.listeners[type] || []).push(fn); };
  doc.removeEventListener = (type, fn) => { const a = doc.listeners[type]; const i = a ? a.indexOf(fn) : -1; if (i >= 0) a.splice(i, 1); };
  doc.createTextNode = (t) => { const el = new FakeEl("#text"); el.textContent = t; return el; };
  doc.querySelector = (sel) => {
    const m = sel.match(/^([a-z]+)\.([A-Za-z0-9-]+)$/);
    const walk = (n) => { for (const c of n.children) { if (m && c.tag === m[1] && c._cls.has(m[2])) return c; const r = walk(c); if (r) return r; } return null; };
    return walk(html);
  };
  const win = { innerWidth: 1024, innerHeight: 768, listeners: {} };   // 宿主窗口：v595 的 resize 监听挂在这里
  win.addEventListener = (type, fn) => { (win.listeners[type] = win.listeners[type] || []).push(fn); };
  win.removeEventListener = (type, fn) => { const a = win.listeners[type]; const i = a ? a.indexOf(fn) : -1; if (i >= 0) a.splice(i, 1); };
  win.fire = (type) => { (win.listeners[type] || []).slice().forEach((fn) => fn({})); };
  const world = {
    doc, win, requests: [], cfgWrites: [], confirms: [],
    lang: "zh", clientOk: o.clientOk !== false, mobileMode: o.mobileMode === true,
    respond: o.respond || function (action, payload) {
      if (action === "pet-lib-pc4-chat-history") return { ok: true, messages: o.history || [], rounds: (o.history || []).length / 2 };
      if (action === "pet-lib-pc4-chat-cancel") return { ok: true, cancelled: 1 };
      return { ok: false, error: "unavailable" };
    },
  };
  const sb = {
    console, Date, JSON, Math, Number, Object, Array, String, RegExp, isNaN, isFinite, parseInt,
    setTimeout, clearTimeout, document: doc,
    window: win,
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
  if (o.petNameFn) sb.zuMascotDisplayName = o.petNameFn;   // 舞台的名字表（v595 标题 / 气泡用；缺席时回「伙伴」）
  Object.defineProperty(sb, "mobileMode", { get: () => world.mobileMode, configurable: true });
  vm.runInNewContext(readOverlayPart("05-pet-env-core.js"), sb, { filename: "05-pet-env-core.js" });
  vm.runInNewContext(readOverlayPart("05-pet-corpus-data.js"), sb, { filename: "05-pet-corpus-data.js" });   // 唯一语料（桥缺席时的本地兜底选句）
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
  if (action === "pet-lib-pc4-chat-send") return { ok: true, kind: "model", reply: { text: "宠物回复正文", source: "model", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, model: "glm-x" }, budget: { used: 2, limit: 20 }, rounds: 3 };
  return { ok: false, error: "unavailable" };
};

const CHAT_LOCAL_OK = function (action, payload) {
  if (action === "pet-lib-pc4-chat-send") return { ok: true, kind: "local", line: { id: "chat.greeting.001", text: "你好呀，我一直在呢。", lang: "zh", subtype: "greeting" } };
  if (action === "pet-lib-pc4-chat-history") return { ok: true, messages: [], rounds: 0 };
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
  assert.ok(w.requests.some((r) => r.action === "pet-lib-pc4-chat-history"));
  assert.ok(w.requests.every((r) => r.action !== "pet-lib-pc4-chat-send"), "打开零模型请求");
  const root2 = w.zuPetChat.open("native:c", null);
  assert.equal(w.doc.body.children.length, 1, "重复 open 不叠窗");
  assert.ok(root2);
  assert.ok(w.zuPetChat.isOpen());
  // 独立审查 R2 MINOR-2：重入 open（先关后开）后窗口缩放跟随仍在——监听恰好一份，不少挂也不多挂
  assert.equal((w.sb.window.listeners.resize || []).length, 1, "开着再开：resize 监听仍恰好一份");
  w.sb.window.innerWidth = 600; w.sb.window.innerHeight = 400;
  w.sb.window.fire("resize");
  assert.ok(px(root2.style.left) <= 600 && px(root2.style.top) <= 400, "重入后的窗口仍跟随缩放");
  w.zuPetChat.close();
  assert.equal((w.sb.window.listeners.resize || []).length, 0, "关窗摘净");
});

test("send（follow）：模型来自会话注入点、V2 载荷（钳制齐备）、用户泡即时、回复渲染、输入清空", async () => {
  const w = makeWorld({ respond: CHAT_OK });
  w.zuPetChat.setSessionModel(() => ({ providerId: "plan:p1", modelId: "glm-x" }));
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  await new Promise((resolve) => w.zuPetChat.send("native:g", "你好呀", resolve));
  const sendReq = w.requests.filter((r) => r.action === "pet-lib-pc4-chat-send").pop();
  assert.deepEqual(JSON.parse(JSON.stringify(sendReq.payload)), {
    petKey: "native:g", text: "你好呀", mode: "follow",
    model: { providerId: "plan:p1", modelId: "glm-x" },
    outputLimit: 512, historyRounds: 6, dailyLimit: 20,
  }, "V2 载荷：mode/model/输出限长/轮数/日上限全部随载荷（缺省钳制值）");
  const texts = bubbleTexts(w).join("|");
  assert.ok(texts.indexOf("你好呀") >= 0 && texts.indexOf("宠物回复正文") >= 0);
  assert.ok(texts.indexOf("AI · glm-x") >= 0, "AI 徽标带模型名");
  assert.ok(texts.indexOf("本地台词") < 0, "模型回复无本地标注");
  const hist = w.doc.body._all("div.zu-pet3-chat-hist")[0];
  const input = w.doc.body._all("textarea")[0];
  assert.equal(input.value, "", "发送后输入清空");
  assert.ok(hist);
});

test("send（cfg mode=local）：本地哨兵透传主进程、回复带「本地台词」标注；本地模式不要求聊天能力 caps（T091）", async () => {
  const w = makeWorld({ cfgDoc: { chat: { mode: "local" } }, caps: { chat: { supported: false, reason: "restart-required" } }, respond: CHAT_LOCAL_OK });
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  const status0 = w.doc.body._all("div.zu-pet3-chat-status").map((c) => c.textContent).join("|");
  assert.ok(status0.indexOf("完全重启") < 0, "本地模式不因能力缺失禁用");
  const input = w.doc.body._all("textarea")[0];
  assert.equal(input.disabled, false, "本地聊天永远可用：输入不禁用");
  await new Promise((resolve) => w.zuPetChat.send("native:g", "hello there friend", resolve));
  const sendReq = w.requests.filter((r) => r.action === "pet-lib-pc4-chat-send").pop();
  const p = JSON.parse(JSON.stringify(sendReq.payload));
  assert.deepEqual(p.model, { providerId: "local" }, "本地哨兵透传主进程");
  assert.equal(p.mode, "local");
  assert.ok(bubbleTexts(w).join("|").indexOf("本地台词") >= 0, "来源标注");
  assert.equal(w.zuPetChat.status().modelMode, "local");
});

test("send 失败：乐观泡回滚、错误状态文案、用户可再次发送（重试）、回执不改模型选择", async () => {
  let fail = true;
  const w = makeWorld({
    respond: function (action) {
      if (action === "pet-lib-pc4-chat-send") return fail ? { ok: false, error: "network", budget: { used: 1, limit: 20 } } : CHAT_OK(action);
      if (action === "pet-lib-pc4-chat-history") return { ok: true, messages: [], rounds: 0 };
      return { ok: true, cancelled: 1 };
    },
  });
  w.zuPetChat.setSessionModel(() => ({ providerId: "plan:p1", modelId: "glm-x" }));
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  const before = w.zuPetChat.status().modelMode;
  await new Promise((resolve) => w.zuPetChat.send("native:g", "你好", resolve));
  assert.ok(bubbleTexts(w).join("|").indexOf("你好") < 0, "失败的乐观泡回滚");
  const status = w.doc.body._all("div.zu-pet3-chat-status").map((c) => c.textContent).join("|");
  assert.ok(status.indexOf("网络失败") >= 0, "失败文案");
  assert.equal(w.zuPetChat.status().sending, false);
  assert.equal(w.zuPetChat.status().modelMode, before, "错误回执不改模型选择");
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
  assert.equal(w.requests.filter((r) => r.action === "pet-lib-pc4-chat-send").length, 0, "零模型请求");
  const res2 = await new Promise((resolve) => w.zuPetChat.send("native:g", "你好", resolve));
  assert.equal(res2.error, "model_unavailable");
});

test("本地兜底（T091 离线半边）：桥在途中断后本地模式仍可用——渲染端唯一语料选句、零模型请求、本地徽标", async () => {
  const w = makeWorld({ cfgDoc: { chat: { mode: "local" } }, respond: CHAT_LOCAL_OK });
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  const before = w.requests.length;
  w.sb.zuPetClient = undefined;   // 桥消失（极端降级）
  await new Promise((resolve) => w.zuPetChat.send("native:g", "晚安", resolve));
  assert.equal(w.requests.length, before, "零桥零请求（渲染端本地选句）");
  const texts = bubbleTexts(w).join("|");
  assert.ok(texts.indexOf("本地台词") >= 0, "本地徽标");
  assert.ok(texts.indexOf("晚安") >= 0, "用户泡保留");
});

test("能力缺失（AI 模式）：caps.chat 不支持 → 输入禁用 + 需重启状态；client 缺失 open 拒绝", async () => {
  const w = makeWorld({ caps: { chat: { supported: false, reason: "restart-required" } } });
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  const input = w.doc.body._all("textarea")[0];
  assert.equal(input.disabled, true);
  const status = w.doc.body._all("div.zu-pet3-chat-status").map((c) => c.textContent).join("|");
  assert.ok(status.indexOf("完全重启") >= 0);
  const w2 = makeWorld({ clientOk: false });
  assert.equal(w2.zuPetChat.open("native:g", null), null);
  assert.equal(w2.doc.body.children.length, 0);
});

test("转义与展开：历史/回复一律 textContent；钳高消息点击展开", async () => {
  const evil = "<img src=x onerror=alert(1)> " + "很长的一段内容".repeat(30) + " [动作:wave](https://x) `code` **md**";
  const w = makeWorld({ history: [{ role: "user", text: evil, at: 1 }, { role: "assistant", text: evil, at: 2 }, { role: "assistant", text: "你好", at: 3 }, { role: "assistant", text: "第一行\n第二行", at: 4 }] });
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  const hist = w.doc.body._all("div.zu-pet3-chat-hist")[0];
  const msgs = hist.children.filter((c) => c._cls.has("zu-pet3-chat-msg"));
  assert.ok(msgs.length >= 4);
  const textOf = (m) => m.children.filter((c) => c._cls.has("zu-pet3-chat-text")).map((c) => c.textContent).join("");
  assert.equal(textOf(msgs[0]), evil, "原始文本进 textContent，无 HTML 解析");
  assert.ok(msgs[0]._cls.has("clamp"), "长消息默认钳高");
  const hintOf = (m) => m.children.filter((c) => c._cls.has("zu-pet3-chat-expand"))[0];
  assert.ok(msgs[3]._cls.has("clamp"), "含换行的短消息也折叠（独立审查 R2 MINOR-3：规格「>160 字或含换行」的换行半边）");
  assert.equal(hintOf(msgs[3]) && hintOf(msgs[3]).textContent, "展开 ▾", "含换行的短消息带展开提示");
  assert.equal(hintOf(msgs[0]).textContent, "展开 ▾", "折叠时有展开提示");
  msgs[0].fire("click");
  assert.ok(!msgs[0]._cls.has("clamp"), "点击展开");
  assert.equal(hintOf(msgs[0]).textContent, "收起 ▴", "展开后提示变收起");
  msgs[0].fire("click");
  assert.ok(msgs[0]._cls.has("clamp"), "再点收起");
  assert.equal(hintOf(msgs[0]).textContent, "展开 ▾");
  const short = msgs.filter((m) => !m._cls.has("clamp"))[0];
  assert.equal(textOf(short), "你好");
  short.fire("click");
  assert.ok(!short._cls.has("clamp"), "短气泡点击不加折叠类（独立审查 R1 MINOR-1：点了凭空多出一行空白）");
  assert.equal(short.listeners.click === undefined, true, "短气泡不挂折叠切换器");
});

test("stop/close：停止发 cancel、关闭摘根并恢复焦点、Escape 关闭", async () => {
  const focusTarget = new FakeEl("button");
  const w = makeWorld({ respond: function (action) { return { ok: true, cancelled: 1 }; }, activeElement: focusTarget });
  w.zuPetChat.setSessionModel(() => ({ providerId: "plan:p1", modelId: "glm-x" }));
  w.zuPetChat.open("native:g", null);
  w.zuPetChat.send("native:g", "hi", null);
  await new Promise((r) => setTimeout(r, 10));
  w.zuPetChat.cancel();
  assert.ok(w.requests.some((r) => r.action === "pet-lib-pc4-chat-cancel"), "停止发取消");
  const texts = w.doc.body._all("button").map((b) => b.textContent);
  assert.ok(texts.indexOf("发送") >= 0 && texts.indexOf("停止") < 0, "回答结束后同一个按钮回到「发送」，没有独立的停止按钮");
  w.zuPetChat.close();
  assert.equal(w.zuPetChat.isOpen(), false);
  assert.equal(w.doc.body.children.length, 0, "根已摘除");
  assert.equal(focusTarget.focused, true, "焦点恢复");
  assert.ok(w.requests.some((r) => r.action === "pet-lib-pc4-chat-cancel"), "关闭也取消在途");
  // Escape 关闭
  const w3 = makeWorld({});
  const root3 = w3.zuPetChat.open("native:g", null);
  root3.fire("keydown", { key: "Escape", stopPropagation() { } });
  assert.equal(w3.zuPetChat.isOpen(), false);
});

test("清理历史：经 zuConfirm 确认后 delete；无 zuConfirm 直接执行", async () => {
  const w = makeWorld({ respond: function (action) { return action === "pet-lib-pc4-chat-delete" ? { ok: true, protocol: 2 } : { ok: true, messages: [], rounds: 0 }; } });
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  const clearBtn = w.doc.body._all("button").find((b) => b.textContent === "清理历史…");
  assert.ok(clearBtn, "清理历史在「⋯」菜单里");
  clearBtn.fire("click");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(w.confirms.length, 1, "破坏操作走确认");
  const delReq = w.requests.find((r) => r.action === "pet-lib-pc4-chat-delete");
  assert.ok(delReq, "delete 已发");
  assert.deepEqual(JSON.parse(JSON.stringify(delReq.payload)), { petKey: "native:g" }, "V2 delete 只带 petKey");
  const w2 = makeWorld({ noConfirm: true, respond: function (action) { return action === "pet-lib-pc4-chat-delete" ? { ok: true, protocol: 2 } : { ok: true, messages: [], rounds: 0 }; } });
  w2.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  const clearBtn2 = w2.doc.body._all("button").find((b) => b.textContent === "清理历史…");
  clearBtn2.fire("click");
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(w2.requests.some((r) => r.action === "pet-lib-pc4-chat-delete"));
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

/* ---------- v595：拖动 / 调大小 / 「⋯」菜单 / 合并按钮 / 气泡元信息 ---------- */

const byCls = (w, tag, cls) => w.doc.body._all(tag + "." + cls)[0];
const btnByText = (w, text) => w.doc.body._all("button").find((b) => b.textContent === text);
const px = (v) => Number.parseInt(v, 10);
function press(el, x, y, extra) { el.fire("pointerdown", Object.assign({ button: 0, clientX: x, clientY: y, pointerId: 7, target: el, preventDefault() { } }, extra || {})); }
function move(el, x, y) { el.fire("pointermove", { clientX: x, clientY: y, pointerId: 7 }); }
function release(el, x, y) { el.fire("pointerup", { clientX: x, clientY: y, pointerId: 7 }); }
function drag(el, x0, y0, x1, y1) { press(el, x0, y0); move(el, x1, y1); release(el, x1, y1); }

test("拖动（v595）：按住标题栏拖、整窗留在视口内；抬起后监听器摘净；位置关闭再开沿用；dispose 后门面停用", () => {
  const w = makeWorld({});
  const root = w.zuPetChat.open("native:g", null);
  assert.equal(root.style.left, "672px", "默认右上角：1024 - 340 - 12");
  assert.equal(root.style.top, "12px");
  const head = byCls(w, "div", "zu-pet3-chat-head");
  press(head, 300, 300);
  assert.ok(head._cls.has("zu-pet3-chat-dragging") && head.captured === true, "按下即捕获指针");
  move(head, 240, 320);
  assert.equal(root.style.left, "612px", "左移 60");
  assert.equal(root.style.top, "32px", "下移 20");
  release(head, 240, 320);
  assert.equal((head.listeners.pointermove || []).length, 0, "抬起后 pointermove 监听摘净");
  assert.equal((head.listeners.pointerup || []).length + (head.listeners.pointercancel || []).length, 0, "抬起 / 取消监听摘净");
  assert.ok(!head._cls.has("zu-pet3-chat-dragging") && head.captured === false, "拖动态与指针捕获复位");
  drag(head, 200, 200, -500, -900);                                   // 左上越界
  assert.equal(root.style.left, "0px", "左越界：钳在 0");
  assert.equal(root.style.top, "0px", "上越界：钳在视口顶");
  drag(head, 0, 0, 3000, 3000);                                       // 右下越界
  assert.equal(root.style.left, (1024 - 340) + "px", "右越界：整窗留在视口内");
  assert.equal(root.style.top, (768 - 440) + "px", "下越界");
  const left = root.style.left, top = root.style.top;
  w.zuPetChat.close();
  const root2 = w.zuPetChat.open("native:g", { left: 10, top: 10, right: 60, bottom: 30 });   // 换了伙伴锚点也不动
  assert.equal(root2.style.left, left, "关闭再开：沿用记住的位置");
  assert.equal(root2.style.top, top);
  assert.equal((w.doc.listeners.pointerdown || []).length, 0, "拖动不在 document 上留监听");
  w.zuPetChat.dispose();
  assert.equal(w2(w).zuPetChat.open("native:g", null), null, "dispose 后门面停用（热重载的新模块从默认位置开始）");
  function w2(x) { return x; }
});

test("拖动（v595）：标题栏上的按钮不触发拖动；右键不触发；pointercancel 也收尾；视口很小时窗贴左上", () => {
  const w = makeWorld({});
  const root = w.zuPetChat.open("native:g", null);
  const head = byCls(w, "div", "zu-pet3-chat-head");
  const onBtn = new FakeEl("span");
  onBtn.closest = (sel) => (/button/.test(sel) ? onBtn : null);
  press(head, 5, 5, { target: onBtn });
  move(head, 500, 500);
  assert.equal(root.style.left, "672px", "按在按钮上：不拖");
  assert.equal((head.listeners.pointermove || []).length, 0, "也没挂拖动监听");
  press(head, 5, 5, { button: 2 });
  move(head, 500, 500);
  assert.equal(root.style.left, "672px", "右键：不拖");
  press(head, 300, 300);
  assert.equal((head.listeners.pointermove || []).length, 1, "左键按在标题栏空白：开始拖");
  head.fire("pointercancel", { clientX: 300, clientY: 300, pointerId: 7 });
  assert.equal((head.listeners.pointermove || []).length, 0, "pointercancel 同样收尾");
  assert.ok(!head._cls.has("zu-pet3-chat-dragging"));
  w.sb.window.innerWidth = 300; w.sb.window.innerHeight = 250;   // 视口比窗还小
  w.zuPetChat.close();
  const root2 = w.zuPetChat.open("native:g", null);
  assert.equal(root2.style.left, "0px", "窗比视口大：贴左");
  assert.equal(root2.style.top, "0px", "贴顶");
});

test("调大小（v595）：拖右下角改宽高，最小 280×220、最大不超视口；变大后位置重新钳制；大小关闭再开沿用；视口变小后重开会收回", () => {
  const w = makeWorld({});
  const root = w.zuPetChat.open("native:g", null);
  const rs = byCls(w, "div", "zu-pet3-chat-rs");
  assert.ok(rs, "右下角把手");
  drag(rs, 0, 0, -500, -500);
  assert.equal(root.style.width, "280px", "最小宽");
  assert.equal(root.style.height, "220px", "最小高");
  assert.equal(root.style.left, "672px", "变小不动位置");
  drag(rs, 0, 0, 1000, 1000);
  assert.equal(root.style.width, (1024 - 16) + "px", "最大宽：不超视口（与 CSS max-width 同口径）");
  assert.equal(root.style.height, (768 - 24) + "px", "最大高");
  assert.equal(root.style.left, (1024 - (1024 - 16)) + "px", "变大后位置重新钳制");
  assert.equal(root.style.top, "12px");
  w.zuPetChat.close();
  const root2 = w.zuPetChat.open("native:g", null);
  assert.equal(root2.style.width, (1024 - 16) + "px", "关闭再开：沿用记住的大小");
  w.sb.window.innerWidth = 600; w.sb.window.innerHeight = 400;   // 视口变小
  w.zuPetChat.close();
  const root3 = w.zuPetChat.open("native:g", null);
  assert.equal(root3.style.width, (600 - 16) + "px", "重开时先把记住的大小收回视口");
  assert.equal(root3.style.height, (400 - 24) + "px");
  assert.ok(px(root3.style.left) <= 16 && px(root3.style.top) <= 24, "位置也钳回视口");
});

test("宿主窗口缩放（v595）：浮窗开着时窗口变小，浮窗被拉回视口、大小收回；关窗 / dispose 即摘 resize 监听；没开浮窗不挂", () => {
  const w = makeWorld({});
  const win = w.sb.window;
  assert.equal((win.listeners.resize || []).length, 0, "没开浮窗时不挂 resize 监听");
  const root = w.zuPetChat.open("native:g", null);
  assert.equal((win.listeners.resize || []).length, 1, "开浮窗才挂");
  const head = byCls(w, "div", "zu-pet3-chat-head");
  const rs = byCls(w, "div", "zu-pet3-chat-rs");
  drag(head, 300, 20, 5000, 5000);                                      // 拖到右下角贴边
  assert.equal(root.style.left, (1024 - 340) + "px");
  drag(rs, 1000, 760, 1100, 880);                                       // 调到 440×560
  assert.equal(root.style.width, "440px");
  assert.equal(root.style.height, "560px");
  assert.equal(root.style.left, (1024 - 440) + "px", "变大后位置重新钳制");
  assert.equal(root.style.top, (768 - 560) + "px");
  win.innerWidth = 600; win.innerHeight = 400;                          // 宿主窗口缩小（例如最大化 → 半屏）
  win.fire("resize");
  assert.equal(root.style.height, (400 - 24) + "px", "高收回新视口");
  assert.equal(root.style.width, "440px", "宽没超就不动");
  assert.equal(root.style.left, (600 - 440) + "px", "位置钳回视口内（修复前：整个跑到屏幕外、标题栏也拖不到）");
  assert.equal(root.style.top, (400 - (400 - 24)) + "px");
  win.innerWidth = 1024; win.innerHeight = 768;                         // 再放大：停在收回后的位置，不乱跳
  win.fire("resize");
  assert.equal(root.style.height, (400 - 24) + "px", "放大不自动变回（收回即记住）");
  assert.equal(root.style.left, (600 - 440) + "px");
  w.zuPetChat.close();
  assert.equal((win.listeners.resize || []).length, 0, "关窗即摘");
  w.zuPetChat.open("native:g", null);
  w.zuPetChat.dispose();
  assert.equal((win.listeners.resize || []).length, 0, "dispose（热重载）也摘");
});

test("「⋯」菜单（v595）：默认收起；点开才挂 document 监听；点菜单外 / Esc / 关窗都收起并摘监听；Esc 先收菜单再关窗", () => {
  const w = makeWorld({});
  const root = w.zuPetChat.open("native:g", null);
  const menu = byCls(w, "div", "zu-pet3-chat-menu");
  const more = btnByText(w, "⋯");
  assert.ok(menu && menu.hidden === true && more, "默认收起");
  assert.equal((w.doc.listeners.pointerdown || []).length, 0, "菜单没开：document 上零监听");
  more.fire("click");
  assert.equal(menu.hidden, false, "点「⋯」展开");
  assert.equal((w.doc.listeners.pointerdown || []).length, 1, "开着时才挂一个 document 监听");
  assert.equal(menu.children.filter((c) => c.tag === "label").length, 1, "历史轮数一行（模型三态选择器在陪伴区 UI，specs §5 单入口）");
  assert.ok(btnByText(w, "清理历史…"), "清理历史在菜单里");
  const poke = (target) => w.doc.listeners.pointerdown.slice().forEach((fn) => fn({ target }));
  poke(menu);
  assert.equal(menu.hidden, false, "点在菜单里：不收");
  poke(more);
  assert.equal(menu.hidden, false, "按在「⋯」上：交给它自己的 click 切换");
  poke(w.doc.body._all("textarea")[0]);
  assert.equal(menu.hidden, true, "点浮窗内其它位置：收起");
  assert.equal((w.doc.listeners.pointerdown || []).length, 0, "收起即摘监听");
  more.fire("click");
  assert.equal(menu.hidden, false, "再点「⋯」展开");
  root.fire("keydown", { key: "Escape", stopPropagation() { } });
  assert.equal(menu.hidden, true, "Esc 先收菜单");
  assert.equal(w.zuPetChat.isOpen(), true, "菜单收了，窗还开着");
  assert.equal((w.doc.listeners.pointerdown || []).length, 0);
  more.fire("click");
  w.zuPetChat.close();
  assert.equal((w.doc.listeners.pointerdown || []).length, 0, "关窗时菜单的监听一并摘掉");
  const root2 = w.zuPetChat.open("native:g", null);
  assert.equal(byCls(w, "div", "zu-pet3-chat-menu").hidden, true, "重开时菜单是收起的");
  root2.fire("keydown", { key: "Escape", stopPropagation() { } });
  assert.equal(w.zuPetChat.isOpen(), false, "菜单没开时 Esc 关窗");
});

test("合并按钮（v595）：空文本时「发送」禁用；输入后启用；回答中变「停止」，点击发 cancel；底部只剩状态与今日用量", async () => {
  const w = makeWorld({ respond: (action) => (action === "pet-lib-pc4-chat-send" ? { ok: true, kind: "model", reply: { text: "好", source: "model" }, budget: null } : { ok: true, cancelled: 1 }) });
  w.zuPetChat.setSessionModel(() => ({ providerId: "plan:p1", modelId: "glm-x" }));
  w.zuPetChat.open("native:g", null);
  const input = w.doc.body._all("textarea")[0];
  const btn = btnByText(w, "发送");
  assert.ok(btn && btn.disabled === true, "没有可发文本：禁用");
  input.value = "   ";
  input.fire("input");
  assert.equal(btn.disabled, true, "只有空白：仍禁用");
  input.value = "你好";
  input.fire("input");
  assert.equal(btn.disabled, false, "有文本：启用");
  btn.fire("click");
  assert.equal(w.requests.filter((r) => r.action === "pet-lib-pc4-chat-send").length, 1, "点「发送」发出请求");
  assert.equal(input.value, "", "发送后输入清空");
  assert.equal(btn.textContent, "停止", "回答中变「停止」");
  assert.equal(btn.disabled, false, "「停止」可点");
  btn.fire("click");
  assert.ok(w.requests.some((r) => r.action === "pet-lib-pc4-chat-cancel"), "点「停止」发取消");
  assert.equal(btn.textContent, "发送", "停止后回到「发送」");
  const foot = byCls(w, "div", "zu-pet3-chat-foot");
  assert.deepEqual(foot.children.map((c) => Array.from(c._cls).join(" ")), ["zu-pet3-chat-status", "zu-pet3-chat-src"], "底部只有状态行 + 今日用量（两个下拉与清理都进了菜单）");
  assert.equal(w.doc.body._all("select").length, 1, "只剩历史轮数下拉（模型选择器移至陪伴区 UI）");
  await new Promise((r) => setTimeout(r, 10));
});

test("气泡元信息与标题（v595）：角色名 · 时间；助手用宠物显示名；标题「和 <显示名> 聊天」；名字表缺席回「伙伴」；英文界面", async () => {
  const at = new Date(2026, 11, 4, 8, 5).getTime();
  const w = makeWorld({ petNameFn: (kind) => ({ glm: "GLM 小智" })[kind], history: [
    { role: "user", text: "之前的问题", at },
    { role: "assistant", text: "之前的回答", at: at + 60000, source: "local" },
    { role: "assistant", text: "没有时间", at: 0 },
  ] });
  w.zuPetChat.open("native:g", null);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(byCls(w, "div", "zu-pet3-chat-title").textContent, "和 GLM 小智 聊天", "标题用显示名");
  assert.deepEqual(w.doc.body._all("div.zu-pet3-chat-meta").map((c) => c.textContent), ["我 · 08:05", "GLM 小智 · 08:06", "GLM 小智"], "角色名 · 本地时间；时间取不到就不带");
  assert.ok(bubbleTexts(w).join("|").indexOf("本地台词") >= 0, "本地台词标注保留");
  const w2 = makeWorld({});
  w2.zuPetChat.open("lib:some-pack", null);
  assert.equal(byCls(w2, "div", "zu-pet3-chat-title").textContent, "和 伙伴 聊天", "第三方宠物 / 没有名字表：回「伙伴」");
  w2.zuPetChat.close();
  w2.lang = "en";
  const root3 = w2.zuPetChat.open("native:k", null);
  assert.equal(byCls(w2, "div", "zu-pet3-chat-title").textContent, "Chat with buddy", "英文界面");
  assert.equal(byCls(w2, "div", "zu-pet3-chat-hist").children.length, 1, "空历史有一行提示");
  assert.ok(/history yet/.test(byCls(w2, "div", "zu-pet3-chat-hist").children[0].textContent));
  assert.equal(btnByText(w2, "Send").disabled, true, "英文界面按钮文案");
  void root3;
});

test("样式与结构（v595）：标题栏是拖动把手、菜单在浮窗内（没有新增 body 级根）、无裸层级、无周期定时器、不加 scroll 监听（resize 只随浮窗开关挂摘）、不写 localStorage", () => {
  const w = makeWorld({});
  const root = w.zuPetChat.open("native:g", null);
  const css = w.doc.querySelector("style.zu-pet3-chat-style").textContent;
  assert.ok(/\.zu-pet3-chat-head\{[^}]*cursor:grab/.test(css), "标题栏 cursor:grab");
  assert.ok(/\.zu-pet3-chat-head\{[^}]*touch-action:none/.test(css), "标题栏 touch-action:none（拖动不被触摸滚动打断）");
  assert.ok(/\.zu-pet3-chat-rs\{[^}]*cursor:nwse-resize/.test(css), "右下角把手");
  assert.ok(/\.zu-pet3-chat-menu\{[^}]*position:absolute/.test(css), "菜单浮窗内绝对定位");
  assert.ok(!/z-index:\s*\d/.test(css), "没有裸层级");
  assert.ok(/\.zu-pet3-chat-msg\.clamp \.zu-pet3-chat-expand\{[^}]*position:absolute/.test(css), "折叠时展开提示贴在气泡右下角（排在正文末尾会被折叠高度切掉）");
  assert.ok(/\.zu-pet3-chat-msg\.clamp\{[^}]*padding-bottom:calc\(/.test(css), "折叠气泡底部给提示留出一行");
  assert.ok(/\.zu-pet3-chat-msg\.clamp \.zu-pet3-chat-text\{[^}]*-webkit-line-clamp:5;/.test(css), "折叠按整行截断为 5 行（按高度钳会露出被切的半行）");
  assert.ok(!/\.zu-pet3-chat-msg\.clamp\{[^}]*max-height/.test(css), "折叠不再按高度钳");
  assert.ok(/\.zu-pet3-chat-msg\.me\.clamp \.zu-pet3-chat-expand\{[^}]*background:var\(--zu-ui-c-surface-active/.test(css), "「我」的气泡里提示底色跟气泡走");
  assert.equal(w.doc.body.children.length, 1, "仍然只有一个 body 级根");
  assert.equal(root.children.length, 6, "头 / 历史 / 输入 / 状态行 / 菜单 / 把手");
  const SRC = readOverlayPart("05-pet-chat-ui.js");
  assert.ok(!/\b(setTimeout|setInterval|requestAnimationFrame)\s*\(/.test(SRC), "无周期定时器");
  assert.ok(!/addEventListener\(\s*["']scroll["']/.test(SRC), "不加 scroll 监听");
  assert.equal((SRC.match(/addEventListener\(\s*["']resize["']/g) || []).length, 1, "resize 监听只有一处挂载点（随浮窗开关挂摘，见「宿主窗口缩放」用例）");
  assert.ok(!/localStorage/.test(SRC), "位置 / 大小不落 localStorage（只在本次运行记住）");
});

test("输入框高度（v595）：随内容自适应，上限 140px（与 CSS max-height 一致），量不到高度就不写", () => {
  const w = makeWorld({});
  w.zuPetChat.open("native:g", null);
  const input = w.doc.body._all("textarea")[0];
  input.value = "第一行";
  input.fire("input");
  assert.equal(input.style.height, "", "量不到 scrollHeight：不写内联高度（用 CSS 的最小高）");
  input.scrollHeight = 60;
  input.fire("input");
  assert.equal(input.style.height, "60px", "按内容高");
  input.scrollHeight = 999;
  input.fire("input");
  assert.equal(input.style.height, "140px", "上限 140px");
  input.scrollHeight = 44;
  input.fire("input");
  assert.equal(input.style.height, "44px", "内容变少会缩回");
});
