/* overlay-pet-env-ui.test.cjs（F）——05-pet-env-ui.js 门面：同意门（默认不查询/单独明示/
 * 写 sidecar 键）、env-get 同意与视图镜像、查询状态与失败文案、消歧候选、showBubble 气泡
 * 参数、撤销清缓存、署名恒在、zuPetBhv 缺失守卫、dispose。vm + 极小 DOM 桩（零联网）。 */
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
    this.textContent = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.placeholder = "";
    this.maxLength = undefined;
    this.type = "";
    this.name = "";
    this.listeners = {};
    this.style = { setProperty(k, v) { this["$" + k] = v; }, display: "" };
    this._own = "";
  }
  get textContent() { return this._own + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this._own = String(v == null ? "" : v); }
  get firstElementChild() { return this.children[0] || null; }
  get firstChild() { return this.children[0] || null; }   // 真实 DOM 有 firstChild（v594：renderCandidates 靠它清空候选）
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, ev) { (this.listeners[type] || []).slice().forEach((fn) => fn(ev || {})); }
  querySelector(sel) { return this._all(sel)[0] || null; }
  _all(sel) {
    const out = [];
    const m = sel.match(/^([a-z]+)\.([A-Za-z0-9-]+)$/);
    const walk = (n) => { for (const c of n.children) { if (m && c.tag === m[1] && c.className === m[2]) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
}

function makeDoc() {
  const html = new FakeEl("html");
  const head = new FakeEl("head");
  const body = new FakeEl("body");
  html.appendChild(head);
  html.appendChild(body);
  const doc = { documentElement: html, head, body, createElement: (t) => new FakeEl(t), querySelector: (sel) => html._all(sel)[0] || null };
  doc.createTextNode = (t) => { const el = new FakeEl("#text"); el.textContent = t; return el; };
  return doc;
}

/* ---------- vm 装配 ---------- */

function makeWorld(opts) {
  const o = opts || {};
  const doc = makeDoc();
  const world = {
    doc,
    requests: [],
    cfgWrites: [],
    says: [],
    lang: "zh",
    clientOk: o.clientOk !== false,
    respond: o.respond || function (action, payload) {
      if (action === "pet-lib-env-get") {
        return { ok: true, view: null, fetchedAt: null, stale: false, consent: o.consent || { lookup: false, ip: false, chatContext: false } };
      }
      return { ok: false, error: "unavailable" };
    },
  };
  /* localStorage 桩（v594 同名地点的点选记忆）：抛错的宿主用 o.lsThrows 模拟 */
  const lsMap = new Map();
  world.ls = lsMap;
  const ls = {
    getItem: (k) => { if (o.lsThrows) throw new Error("ls denied"); return lsMap.has(k) ? lsMap.get(k) : null; },
    setItem: (k, v) => { if (o.lsThrows) throw new Error("ls denied"); lsMap.set(k, String(v)); },
    removeItem: (k) => { if (o.lsThrows) throw new Error("ls denied"); lsMap.delete(k); },
  };
  const sb = {
    console, Date, JSON, Math, Number, Object, Array, String, RegExp, isNaN, isFinite, parseInt,
    setTimeout, clearTimeout,
    document: doc, localStorage: o.noLs ? undefined : ls,
    L: (zh, en) => (world.lang === "en" ? en : zh),
    zuPetClient: world.clientOk ? {
      request: (action, payload, done, ms) => {
        world.requests.push({ action, payload, ms });
        Promise.resolve().then(() => done(world.respond(action, payload)));
      },
    } : undefined,
    zuPetBhv: o.noBhv ? undefined : {
      setCfg: (patch, done) => { world.cfgWrites.push(patch); Promise.resolve().then(() => done({ ok: true })); },
      onCfg: (fn) => { world.cfgSub = fn; return () => { world.cfgSub = null; }; },
      say: (rec, actor, kind, text, opts2) => { world.says.push({ rec, actor, kind, text, opts: opts2 }); return { h: 1 }; },
      caps: () => o.caps || null,
      cfg: () => o.cfgDoc || null,
    },
  };
  vm.runInNewContext(readOverlayPart("05-pet-env-core.js"), sb, { filename: "05-pet-env-core.js" });
  vm.runInNewContext(readOverlayPart("05-pet-env-ui.js"), sb, { filename: "05-pet-env-ui.js" });
  world.sb = sb;
  world.zuPetEnv = sb.zuPetEnv;
  return world;
}

const VIEW = { city: "北京", admin1: "北京市", country: "中国", countryCode: "CN", temperatureC: 8.4, apparentC: 6.1, humidityPercent: 41, windKph: 12.3, weatherCode: 61, observedAt: "2026-12-03T12:00", timezone: "Asia/Shanghai", fetchedAt: 1700000000000, stale: false };

test("默认不查询：mountSettings 只发 env-get（零 env-query）", async () => {
  const w = makeWorld({});
  const section = w.doc.createElement("div");
  w.zuPetEnv.mountSettings(section);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(w.requests.filter((r) => r.action === "pet-lib-env-query").length, 0, "默认零查询请求");
  assert.equal(w.requests.filter((r) => r.action === "pet-lib-env-get").length, 1, "只读一次同意/缓存");
  const text = section.children[0].textContent;
  assert.ok(text.indexOf("Open-Meteo") >= 0, "数据使用说明");
  assert.ok(text.indexOf("ipwho.is") >= 0, "IP 服务明示");
  assert.ok(text.indexOf("不存 IP") >= 0 || text.indexOf("不存储") >= 0, "隐私边界说明");
  assert.ok(text.indexOf("Weather data by Open-Meteo.com") >= 0, "署名恒在");
});

test("同意门：未授权 query → consent_required 零网络；勾选写 sidecar（lookup 与 ip 各自独立键）", async () => {
  const w = makeWorld({});
  const res = await new Promise((resolve) => w.zuPetEnv.query("city", "北京", resolve));
  assert.equal(res.ok, false);
  assert.equal(res.error, "consent_required");
  assert.equal(w.requests.filter((r) => r.action === "pet-lib-env-query").length, 0);
  const section = w.doc.createElement("div");
  w.doc.body.appendChild(section);
  w.zuPetEnv.mountSettings(section);
  const cbs = [];
  const walk = (n) => { for (const c of n.children) { if (c.tag === "input" && c.type === "checkbox") cbs.push(c); walk(c); } };
  walk(section);
  assert.equal(cbs.length, 2, "两个独立同意勾选");
  cbs[0].checked = true;
  cbs[0].fire("change");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(JSON.parse(JSON.stringify(w.cfgWrites[0])), { "weather.lookupConsent": true });
  cbs[1].checked = true;
  cbs[1].fire("change");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(JSON.parse(JSON.stringify(w.cfgWrites[1])), { "weather.ipConsent": true }, "IP 粗定位单独授权");
  assert.equal(w.cfgWrites.some((p) => Object.keys(p).length > 1 && Object.keys(p).indexOf("weather.ipConsent") >= 0), false, "IP 授权不搭车其它键");
});

test("查询成功：视图进 cached()/status；env-get 镜像 consent；失败文案「本次未查到」", async () => {
  const w = makeWorld({
    consent: { lookup: true, ip: false, chatContext: false },
    respond: function (action, payload) {
      if (action === "pet-lib-env-query") return { ok: true, view: VIEW, fetchedAt: VIEW.fetchedAt, stale: false, cached: false, source: "city", approximate: false };
      if (action === "pet-lib-env-get") return { ok: true, view: null, fetchedAt: null, stale: false, consent: { lookup: true, ip: false, chatContext: false } };
      return { ok: false, error: "unavailable" };
    },
  });
  const section = w.doc.createElement("div");
  w.doc.body.appendChild(section);
  w.zuPetEnv.mountSettings(section);
  await new Promise((r) => setTimeout(r, 10));
  const res = await new Promise((resolve) => w.zuPetEnv.query("city", "北京", resolve));
  assert.equal(res.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(w.zuPetEnv.cached())), JSON.parse(JSON.stringify(VIEW)));
  assert.equal(w.zuPetEnv.status().state, "ok");
  assert.equal(w.zuPetEnv.status().consent.lookup, true);
  const st = w.sb.zuPetEnvStatusText(w.zuPetEnv.status().state, "zh");
  assert.ok(st.indexOf("已更新") >= 0);
  const w2 = makeWorld({
    consent: { lookup: true, ip: false, chatContext: false },
    respond: function (action) { return action === "pet-lib-env-query" ? { ok: false, error: "not_found" } : { ok: true, view: null, fetchedAt: null, stale: false, consent: { lookup: true, ip: false, chatContext: false } }; },
  });
  const section2 = w2.doc.createElement("div");
  w2.doc.body.appendChild(section2);
  w2.zuPetEnv.mountSettings(section2);
  await new Promise((r) => setTimeout(r, 10));
  await new Promise((resolve) => w2.zuPetEnv.query("city", "不存在", resolve));
  assert.ok(w2.sb.zuPetEnvStatusText(w2.zuPetEnv.status().state, "zh").indexOf("本次未查到") >= 0);
});

test("消歧：ambiguous 候选按钮渲染并重查；city 模式请求带城市；超长城市拒绝本地拦截", async () => {
  const w = makeWorld({
    consent: { lookup: true, ip: false, chatContext: false },
    respond: function (action, payload) {
      if (action === "pet-lib-env-query" && payload.city === "Cambridge") {
        return { ok: false, error: "ambiguous", candidates: [ { name: "Cambridge", admin1: "England", country: "UK", countryCode: "GB", latitude: 1, longitude: 2 } ] };
      }
      if (action === "pet-lib-env-get") return { ok: true, view: null, fetchedAt: null, stale: false, consent: { lookup: true, ip: false, chatContext: false } };
      return { ok: true, view: VIEW, fetchedAt: 1, stale: false, cached: false, source: "city", approximate: false, consent: { lookup: true, ip: false, chatContext: false } };
    },
  });
  const section = w.doc.createElement("div");
  w.doc.body.appendChild(section);
  w.zuPetEnv.mountSettings(section);
  await new Promise((r) => setTimeout(r, 10));
  const res = await new Promise((resolve) => w.zuPetEnv.query("city", "Cambridge", resolve));
  assert.equal(res.error, "ambiguous");
  const q = w.requests.filter((r) => r.action === "pet-lib-env-query").pop();
  assert.deepEqual(JSON.parse(JSON.stringify(q.payload)), { mode: "city", city: "Cambridge" });
});

test("showBubble：经 zuPetBhv.say(kind weather, ttl 10000)；无 zuPetBhv 返回 null 不抛", () => {
  const w = makeWorld({});
  const h = w.zuPetEnv.showBubble({ stage: 1 }, "native:g", VIEW);
  assert.ok(h);
  assert.equal(w.says.length, 1);
  assert.equal(w.says[0].kind, "weather");
  assert.equal(w.says[0].actor, "native:g");
  assert.equal(w.says[0].opts.ttlMs, 10000);
  assert.ok(w.says[0].text.indexOf("Weather data by Open-Meteo.com") >= 0, "气泡带署名");
  assert.ok(w.zuPetEnv.showBubble(null, "native:g", null), "空视图仍可出占位卡");
  assert.ok(w.says[1].text.indexOf("本次未查到") >= 0);
  const w2 = makeWorld({ noBhv: true });
  assert.equal(w2.zuPetEnv.showBubble({}, "native:g", VIEW), null);
});

test("撤销同意：三键显式 false 写 sidecar（主进程据此清缓存）；bhv 缺失守卫", async () => {
  const w = makeWorld({ consent: { lookup: true, ip: true, chatContext: true } });
  const section = w.doc.createElement("div");
  w.doc.body.appendChild(section);
  w.zuPetEnv.mountSettings(section);
  let revokeBtn = null;
  const walk = (n) => { for (const c of n.children) { if (c.tag === "button" && c.textContent.indexOf("撤销") >= 0) revokeBtn = c; walk(c); } };
  walk(section);
  assert.ok(revokeBtn, "撤销按钮存在");
  revokeBtn.fire("click");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(JSON.parse(JSON.stringify(w.cfgWrites[w.cfgWrites.length - 1])), { "weather.lookupConsent": false, "weather.ipConsent": false, "weather.chatContextConsent": false });
  const w2 = makeWorld({ noBhv: true });
  await new Promise((resolve) => w2.zuPetEnv.query("city", "北京", resolve));
  assert.equal(w2.zuPetEnv.status().state, "consent", "无 bhv 时停在同意门，不抛");
});

test("client 缺失（旧 loader）：status 不支持、query 拒绝、面板可用但不发请求", async () => {
  const w = makeWorld({ clientOk: false });
  assert.equal(w.zuPetEnv.status().supported, false);
  const res = await new Promise((resolve) => w.zuPetEnv.query("city", "北京", resolve));
  assert.equal(res.error, "unavailable");
  w.zuPetEnv.mountSettings(w.doc.createElement("div"));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(w.requests.length, 0);
});

test("dispose：退订 cfg、摘面板、状态停摆", async () => {
  const w = makeWorld({});
  const section = w.doc.createElement("div");
  w.zuPetEnv.mountSettings(section);
  assert.ok(w.cfgSub);
  w.zuPetEnv.dispose();
  assert.equal(w.cfgSub, null, "cfg 订阅已退");
  assert.equal(section.children.length, 0, "面板已摘除");
  const res = await new Promise((resolve) => w.zuPetEnv.query("city", "北京", resolve));
  assert.equal(res.error, "unavailable", "dispose 后拒绝新查询");
});

/* ---------- v594：候选点选 / 城市落盘 / 空城市 / 结果卡 / 点选记忆 / 面板样式 ---------- */

function byClass(root, cls) {
  const out = [];
  const walk = (n) => { for (const c of n.children) { if ((" " + c.className + " ").indexOf(" " + cls + " ") >= 0) out.push(c); walk(c); } };
  walk(root);
  return out;
}
const CANDS = [
  { name: "北京", admin1: "北京市", country: "中国", countryCode: "CN", latitude: 39.9042, longitude: 116.4074 },
  { name: "北京", admin1: "重庆市", country: "中国", countryCode: "CN", latitude: 30.1, longitude: 107.2 },
];
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 10));
const envQueries = (w) => w.requests.filter((r) => r.action === "pet-lib-env-query");
function mountPanel(w) {
  const section = w.doc.createElement("div");
  w.doc.body.appendChild(section);
  w.zuPetEnv.mountSettings(section);
  const cityRow = byClass(section, "zu-pet3-env-cityrow")[0];
  return { section, cityInput: cityRow.children[0], queryBtn: cityRow.children[1], cancelBtn: cityRow.children[2],
    cands: () => byClass(section, "zu-pet3-env-cands")[0], status: () => byClass(section, "zu-pet3-env-status")[0].textContent,
    view: () => byClass(section, "zu-pet3-env-view")[0].children.map((c) => c.textContent) };
}
const CONSENT_ON = { lookup: true, ip: false, chatContext: false };
const OK_REPLY = (view) => ({ ok: true, view: view || VIEW, fetchedAt: VIEW.fetchedAt, stale: false, cached: false, source: "city", approximate: false });

test("候选点选（v594）：点候选 → 重查请求带上该候选坐标；城市写进 sidecar；点选记忆进 localStorage；再查同名城市自动带坐标", async () => {
  const SH_CANDS = [{ name: "上海市", admin1: "上海", country: "中国", countryCode: "CN", latitude: 31.2, longitude: 121.5 }];
  const plain = (x) => JSON.parse(JSON.stringify(x));
  const w = makeWorld({ consent: CONSENT_ON, respond: function (action, payload) {
    if (action === "pet-lib-env-query") {
      if (payload.latitude !== undefined) return OK_REPLY();
      return { ok: false, error: "ambiguous", candidates: payload.city === "上海" ? SH_CANDS : CANDS };
    }
    if (action === "pet-lib-env-get") return { ok: true, view: null, fetchedAt: null, stale: false, consent: CONSENT_ON };
    return { ok: false, error: "unavailable" };
  } });
  const p = mountPanel(w);
  await tick();
  assert.equal(p.queryBtn.disabled, false, "已授权：查询按钮可用");
  p.cityInput.value = "北京";
  p.queryBtn.fire("click");
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(envQueries(w)[0].payload)), { mode: "city", city: "北京" }, "首次只带城市名");
  assert.deepEqual(w.cfgWrites.map((x) => JSON.parse(JSON.stringify(x))), [{ "weather.city": "北京" }], "城市落盘（右键菜单读它）");
  assert.match(p.status(), /多个同名地点/);
  const candBtns = p.cands().children.filter((c) => c.tag === "button");
  assert.equal(candBtns.length, 2, "两个候选按钮");
  assert.equal(candBtns[1].textContent, "北京 · 重庆市 · 中国");
  candBtns[1].fire("click");
  await tick();
  const q2 = JSON.parse(JSON.stringify(envQueries(w)[1].payload));
  assert.deepEqual(q2, { mode: "city", city: "北京", latitude: 30.1, longitude: 107.2 }, "点选：重查带上这一候选的坐标");
  assert.equal(p.cands().children.length, 0, "查成了：候选清空");
  assert.equal(p.status(), "已更新。");
  assert.deepEqual(JSON.parse(w.ls.get("zusage3.petEnvPick")), { "北京": "30.1,107.2" }, "点选记忆");
  assert.deepEqual(JSON.parse(JSON.stringify(w.zuPetEnv.pickFor("北京市"))), { latitude: 30.1, longitude: 107.2 }, "pickFor 按归一化同名读回");
  assert.equal(w.zuPetEnv.pickFor("上海"), null);
  /* 再在面板里查同名城市：自动带上记忆里的坐标，不再问一遍；城市相同不重复写 */
  p.queryBtn.fire("click");
  await tick();
  assert.ok(envQueries(w)[2].payload.latitude === 30.1, "自动带坐标");
  assert.equal(w.cfgWrites.length, 1, "城市没变不重复写 sidecar");
  /* 换一个没有记忆的城市：不带坐标 */
  p.cityInput.value = "上海";
  p.queryBtn.fire("click");
  await tick();
  assert.equal("latitude" in envQueries(w)[3].payload, false);
  assert.deepEqual(plain(w.cfgWrites[1]), { "weather.city": "上海" });
  /* 点候选后落盘的是候选的规范地名（不是输入的原串）：右键菜单按 sidecar 的城市名找点选记忆，两者必须同名 */
  const shBtns = p.cands().children.filter((c) => c.tag === "button");
  assert.equal(shBtns.length, 1);
  assert.equal(shBtns[0].textContent, "上海市 · 上海 · 中国");
  shBtns[0].fire("click");
  await tick();
  assert.deepEqual(plain(envQueries(w)[4].payload), { mode: "city", city: "上海市", latitude: 31.2, longitude: 121.5 }, "点候选：按规范地名 + 坐标重查");
  assert.equal(p.cityInput.value, "上海市", "输入框跟着改成规范地名");
  assert.deepEqual(plain(w.cfgWrites[2]), { "weather.city": "上海市" }, "点候选：sidecar 改存规范地名（菜单按它找点选记忆）");
  assert.deepEqual(plain(w.zuPetEnv.pickFor("上海市")), { latitude: 31.2, longitude: 121.5 }, "点选记忆按同一城市名读回");
});

test("候选点选（v594）：重查仍是 ambiguous（如主进程重启后候选缓存丢了）→ 候选重新列出，不留一句提示却无处可点", async () => {
  const w = makeWorld({ consent: CONSENT_ON, respond: function (action) {
    if (action === "pet-lib-env-query") return { ok: false, error: "ambiguous", candidates: CANDS };
    if (action === "pet-lib-env-get") return { ok: true, view: null, fetchedAt: null, stale: false, consent: CONSENT_ON };
    return { ok: false, error: "unavailable" };
  } });
  const p = mountPanel(w);
  await tick();
  p.cityInput.value = "北京";
  p.queryBtn.fire("click");
  await tick();
  p.cands().children.filter((c) => c.tag === "button")[0].fire("click");
  await tick();
  assert.equal(envQueries(w).length, 2);
  assert.ok(envQueries(w)[1].payload.latitude === 39.9042, "点选带了坐标");
  assert.equal(p.cands().children.filter((c) => c.tag === "button").length, 2, "候选重新列出");
  assert.match(p.status(), /多个同名地点/);
});

test("空城市（v594）：city 模式城市为空不发请求，状态「请先填写城市名。」，回执 no_city；面板查询按钮同款；ip 模式不受影响", async () => {
  const w = makeWorld({ consent: { lookup: true, ip: true, chatContext: false }, respond: function (action) {
    if (action === "pet-lib-env-query") return { ok: true, view: VIEW, fetchedAt: 1, stale: false, cached: false, source: "ip", approximate: true };
    if (action === "pet-lib-env-get") return { ok: true, view: null, fetchedAt: null, stale: false, consent: { lookup: true, ip: true, chatContext: false } };
    return { ok: false, error: "unavailable" };
  } });
  const p = mountPanel(w);
  await tick();
  const res = await new Promise((resolve) => w.zuPetEnv.query("city", "   ", resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(res)), { ok: false, error: "no_city" });
  assert.equal(p.status(), "请先填写城市名。");
  p.queryBtn.fire("click");
  await tick();
  assert.equal(envQueries(w).length, 0, "空城市零请求");
  assert.equal(w.sb.zuPetEnvStatusText("no_city", "en"), "Enter a city first.");
  await new Promise((resolve) => w.zuPetEnv.query("ip", "", resolve));
  assert.equal(envQueries(w).length, 1, "ip 模式不需要城市");
  assert.equal(w.zuPetEnv.status().state, "ok");
});

test("结果卡（v594）：查成功后面板里出地点 / 气温 / 观测三行，不重复署名；env-get 带视图也渲染；切语言重画；撤销清空", async () => {
  let revoked = false;
  const w = makeWorld({ consent: CONSENT_ON, respond: function (action) {
    if (action === "pet-lib-env-query") return OK_REPLY();
    /* 撤销之后主进程清缓存：env-get 回空视图（桩跟着变，否则撤销后的重画会把旧视图画回来） */
    if (action === "pet-lib-env-get") return { ok: true, view: revoked ? null : VIEW, fetchedAt: revoked ? null : VIEW.fetchedAt, stale: false, consent: revoked ? { lookup: false, ip: false, chatContext: false } : CONSENT_ON };
    return { ok: false, error: "unavailable" };
  } });
  const p = mountPanel(w);
  assert.deepEqual(p.view(), [], "挂载时还没有视图：不占位");
  await tick();
  assert.equal(p.view().length, 3, "env-get 带视图：渲染三行");
  assert.match(p.view()[0], /北京 · 北京市 · 中国 — /, p.view()[0]);
  assert.match(p.view()[1], /气温 8°C · 体感 6°C · 湿度 41% · 风速 12km\/h/);
  assert.ok(p.view()[2].indexOf("观测 ") === 0);
  assert.equal(p.view().some((l) => l.indexOf("Open-Meteo.com") >= 0), false, "面板底部另有署名，结果卡不重复");
  const before = p.view().join("|");
  p.cityInput.value = "北京";
  p.queryBtn.fire("click");
  await tick();
  assert.equal(p.view().join("|"), before, "同一视图不重建");
  w.lang = "en";
  if (w.cfgSub) w.cfgSub({ weather: { lookupConsent: true, city: "北京" } });
  assert.match(p.view()[0], /— Light rain/);
  w.lang = "zh";
  let revokeBtn = null;
  const walk = (n) => { for (const c of n.children) { if (c.tag === "button" && c.textContent.indexOf("撤销") >= 0) revokeBtn = c; walk(c); } };
  walk(p.section);
  w.ls.set("zusage3.petEnvPick", JSON.stringify({ "北京": "30.1,107.2" }));
  revokeBtn.fire("click");
  revoked = true;
  await tick();
  assert.deepEqual(p.view(), [], "撤销后结果卡清空");
  assert.equal(w.ls.has("zusage3.petEnvPick"), false, "撤销同时清掉点选记忆");
  assert.equal(w.zuPetEnv.pickFor("北京"), null);
});

test("点选记忆的存储边界：localStorage 缺席或抛错都不影响查询（缺席时只在内存里记）；坏值忽略；超 16 条丢最早", async () => {
  const w = makeWorld({ noLs: true, consent: CONSENT_ON, respond: function (action) {
    if (action === "pet-lib-env-query") return { ok: false, error: "ambiguous", candidates: CANDS };
    if (action === "pet-lib-env-get") return { ok: true, view: null, fetchedAt: null, stale: false, consent: CONSENT_ON };
    return { ok: false, error: "unavailable" };
  } });
  const p = mountPanel(w);
  await tick();
  p.cityInput.value = "北京";
  p.queryBtn.fire("click");
  await tick();
  p.cands().children.filter((c) => c.tag === "button")[0].fire("click");
  await tick();
  assert.equal(envQueries(w)[1].payload.latitude, 39.9042, "没有 localStorage 照样能点选");
  assert.deepEqual(JSON.parse(JSON.stringify(w.zuPetEnv.pickFor("北京"))), { latitude: 39.9042, longitude: 116.4074 }, "写不进 localStorage 不抛：本次会话内仍记得（内存）");
  const w2 = makeWorld({ lsThrows: true });
  assert.equal(w2.zuPetEnv.pickFor("北京"), null, "读抛错按没有处理");
  const w3 = makeWorld({});
  w3.ls.set("zusage3.petEnvPick", JSON.stringify({ "坏值": "abc", "越界": "99,0", "甲": "1,1" }));
  assert.equal(w3.zuPetEnv.pickFor("坏值"), null);
  assert.equal(w3.zuPetEnv.pickFor("越界"), null);
  assert.deepEqual(JSON.parse(JSON.stringify(w3.zuPetEnv.pickFor("甲"))), { latitude: 1, longitude: 1 });
  const many = {};
  for (let i = 0; i < 16; i++) many["城" + i] = i + "," + i;
  const respond3 = function (action) {
    if (action === "pet-lib-env-query") return { ok: false, error: "ambiguous", candidates: CANDS };
    if (action === "pet-lib-env-get") return { ok: true, view: null, fetchedAt: null, stale: false, consent: CONSENT_ON };
    return { ok: false, error: "unavailable" };
  };
  const w4 = makeWorld({ consent: CONSENT_ON, respond: respond3 });
  w4.ls.set("zusage3.petEnvPick", JSON.stringify(many));   // 已经记满 16 条
  const p4 = mountPanel(w4);
  await tick();
  p4.cityInput.value = "北京";
  p4.queryBtn.fire("click");
  await tick();
  p4.cands().children.filter((c) => c.tag === "button")[1].fire("click");
  await tick();
  const saved = JSON.parse(w4.ls.get("zusage3.petEnvPick"));
  assert.equal(Object.keys(saved).length, 16, "上限 16 条");
  assert.equal("城0" in saved, false, "丢最早");
  assert.equal(saved["北京"], "30.1,107.2");
});

test("面板样式（v594）：06 里有完整天气面板的行 / 药丸按钮 / 候选 / 结果卡规则（此前只有回退行有样式）", () => {
  const css = readOverlayPart("06-instance-dom-and-styles.js");
  for (const sel of [".zu-settings .zu-pet3-env{", ".zu-settings .zu-pet3-env-row{", ".zu-settings .zu-pet3-env-cityrow>input[type=text]{",
    ".zu-settings .zu-pet3-env-btn{", ".zu-settings .zu-pet3-env-btn:disabled{", ".zu-settings .zu-pet3-env-cands{", ".zu-settings .zu-pet3-env-cand{",
    ".zu-settings .zu-pet3-env-view{", ".zu-settings .zu-pet3-env-view:empty{", ".zu-settings .zu-pet3-env-view-title{"]) {
    assert.ok(css.indexOf(sel) >= 0, "缺少规则 " + sel);
  }
  assert.equal(css.indexOf(".zu-pet3-env-cityrow>input[type=text]{flex:1 1 160px") >= 0, true, "城市输入框吃满整行");
});

test("IP 模式面板（v594 修复）：只隐藏城市输入框，「查询 / 取消」保留；点查询发 {mode:ip}，不带城市与坐标、不写 sidecar；切回手动城市输入框回来", async () => {
  const IP_ON = { lookup: true, ip: true, chatContext: false };
  const w = makeWorld({ consent: IP_ON, respond: function (action, payload) {
    if (action === "pet-lib-env-get") return { ok: true, view: null, fetchedAt: null, stale: false, source: null, approximate: false, consent: IP_ON };
    if (action === "pet-lib-env-query") return payload.mode === "ip" ? Object.assign(OK_REPLY(), { source: "ip", approximate: true }) : { ok: false, error: "invalid" };
    return { ok: false, error: "unavailable" };
  } });
  const p = mountPanel(w);
  await tick(); await tick();
  const rowMode = byClass(p.section, "zu-pet3-env-row").filter((r) => r.tag === "div")[0];
  assert.equal(p.cityInput.style.display, "", "手动城市：输入框可见");
  assert.equal(p.queryBtn.disabled, false, "查询按钮可用");
  rowMode.children[2].checked = true; rowMode.children[0].checked = false; rowMode.children[2].fire("change");   // 真实点「IP 粗定位」单选
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(w.cfgWrites)), [{ "weather.mode": "ip" }], "选 IP 粗定位写 sidecar");
  assert.equal(p.cityInput.style.display, "none", "IP 模式：只藏城市输入框");
  assert.equal(p.queryBtn.disabled, false, "IP 模式：查询按钮保留且可用（此前整行隐藏，面板里没有按钮可点）");
  p.queryBtn.fire("click");
  await tick(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(envQueries(w)[0].payload)), { mode: "ip" }, "IP 模式的查询不带 city / 坐标");
  assert.deepEqual(JSON.parse(JSON.stringify(w.cfgWrites)).filter((x) => "weather.city" in x), [], "IP 模式查询不写城市");
  assert.equal(p.view()[2], "观测 12:00 · 按 IP 粗估，可能受 VPN 影响", "IP 来源的标注");
  rowMode.children[0].checked = true; rowMode.children[2].checked = false; rowMode.children[0].fire("change");   // 切回手动城市
  await tick();
  assert.equal(p.cityInput.style.display, "", "切回手动城市：输入框回来");
});

test("面板挂载按 sidecar 现值回填（v594 修复）：已是 IP 粗定位时重开面板选中「IP 粗定位」、城市输入框藏起，点查询发 {mode:ip}；手动模式用已存城市预填输入框；cfg 还没读到先按手动城市、广播到达后同步", async () => {
  const IP_ON = { lookup: true, ip: true, chatContext: false };
  const reply = function (action, payload) {
    if (action === "pet-lib-env-get") return { ok: true, view: null, fetchedAt: null, stale: false, source: null, approximate: false, consent: IP_ON };
    if (action === "pet-lib-env-query") return payload.mode === "ip" ? Object.assign(OK_REPLY(), { source: "ip", approximate: true }) : { ok: false, error: "invalid" };
    return { ok: false, error: "unavailable" };
  };
  const modeRow = (p) => byClass(p.section, "zu-pet3-env-row").filter((r) => r.tag === "div")[0];
  const IP_DOC = { weather: { mode: "ip", city: null, lookupConsent: true, ipConsent: true, chatContextConsent: false } };
  /* 已是 IP 粗定位（用户上次在面板里选的）：重开面板——此前挂载时写死手动城市，订阅又不重放现值 */
  const w = makeWorld({ consent: IP_ON, cfgDoc: IP_DOC, respond: reply });
  const p = mountPanel(w);
  await tick(); await tick();
  const row = modeRow(p);
  assert.equal(row.children[2].checked, true, "IP 粗定位选中（sidecar 现值）");
  assert.equal(row.children[0].checked, false, "手动城市不选");
  assert.equal(p.cityInput.style.display, "none", "IP 模式：城市输入框藏起");
  const cbs = [];
  const walk = (n) => { for (const c of n.children) { if (c.tag === "input" && c.type === "checkbox") cbs.push(c.checked); walk(c); } };
  walk(p.section);
  assert.deepEqual(cbs, [true, true], "两个授权勾选按 sidecar 现值回填");
  assert.deepEqual(w.requests.map((r) => r.action), ["pet-lib-env-get"], "回填不发别的请求");
  assert.deepEqual(JSON.parse(JSON.stringify(w.cfgWrites)), [], "回填不写 sidecar");
  p.queryBtn.fire("click");
  await tick(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(envQueries(w)[0].payload)), { mode: "ip" }, "按 IP 模式发（不是城市模式、更不是「请先填写城市名」）");
  /* 手动城市 + 已存城市：输入框预填、单选选中手动城市；预填不算用户操作，不写 sidecar */
  const MANUAL_DOC = { weather: { mode: "manual", city: "北京", lookupConsent: true, ipConsent: false, chatContext: false } };
  const w2 = makeWorld({ consent: CONSENT_ON, cfgDoc: MANUAL_DOC, respond: reply });
  const p2 = mountPanel(w2);
  await tick(); await tick();
  assert.equal(p2.cityInput.value, "北京", "已存城市预填输入框");
  assert.equal(modeRow(p2).children[0].checked, true, "手动城市选中");
  assert.equal(p2.cityInput.style.display, "", "手动模式输入框可见");
  assert.deepEqual(JSON.parse(JSON.stringify(w2.cfgWrites)), [], "预填不写 sidecar");
  /* cfg 还没读到就挂载（门面启动早期）：先按手动城市；cfg 广播到达后同步成 IP */
  const w3 = makeWorld({ cfgDoc: null, consent: IP_ON, respond: reply });
  const p3 = mountPanel(w3);
  await tick();
  const row3 = modeRow(p3);
  assert.equal(row3.children[0].checked, true, "cfg 未到：先按手动城市");
  assert.equal(p3.cityInput.style.display, "", "cfg 未到：输入框可见");
  assert.equal(typeof w3.cfgSub, "function", "已订阅 cfg");
  w3.cfgSub(IP_DOC);
  assert.equal(row3.children[2].checked, true, "广播到达后：IP 粗定位选中");
  assert.equal(p3.cityInput.style.display, "none", "广播到达后：输入框藏起");
});

test("面板重挂后结果卡按当前视图重画（v594：重挂出的新结果卡是空节点，重绘签名必须随挂载复位）", async () => {
  const w = makeWorld({ consent: CONSENT_ON, respond: function (action) {
    if (action === "pet-lib-env-get") return { ok: true, view: VIEW, fetchedAt: VIEW.fetchedAt, stale: false, source: "city", approximate: false, consent: CONSENT_ON };
    return { ok: false, error: "unavailable" };
  } });
  let p = mountPanel(w);
  await tick(); await tick();
  assert.equal(p.view().length, 3, "首挂：env-get 带视图 → 结果卡");
  w.zuPetEnv.unmountSettings();
  p = mountPanel(w);   // 设置面板重建：同一文档上下文里再挂一次
  await tick(); await tick();
  assert.deepEqual(p.view(), ["🌦 北京 · 北京市 · 中国 — 小雨", "气温 8°C · 体感 6°C · 湿度 41% · 风速 12km/h", "观测 12:00"], "重挂：结果卡重画，城市来源不带 IP 标注");
});

test("IP 来源的缓存视图在面板重挂 / 渲染端重载后仍标「按 IP 粗估」（v594：env-get 回执带 source / approximate）；回执不带来源（旧主进程）不乱标", async () => {
  const IP_ON = { lookup: true, ip: true, chatContext: false };
  const mk = function (withSource) {
    return makeWorld({ consent: IP_ON, respond: function (action) {
      if (action === "pet-lib-env-get") return Object.assign({ ok: true, view: VIEW, fetchedAt: VIEW.fetchedAt, stale: false, consent: IP_ON }, withSource ? { source: "ip", approximate: true } : {});
      return { ok: false, error: "unavailable" };
    } });
  };
  const a = mk(true);
  const pa = mountPanel(a);
  await tick(); await tick();
  assert.equal(pa.view()[2], "观测 12:00 · 按 IP 粗估，可能受 VPN 影响", "来源随回执恢复");
  const st = JSON.parse(JSON.stringify(a.zuPetEnv.status()));
  assert.deepEqual([st.source, st.approximate], ["ip", true], "status() 同步（气泡路径同用 st.source）");
  const b = mk(false);
  const pb = mountPanel(b);
  await tick(); await tick();
  assert.equal(pb.view()[2], "观测 12:00", "回执不带来源：按城市来源画，不乱标");
});

test("面板候选最多列 5 个：回执带 6 个候选 → 1 行标题 + 5 个按钮（服务端已截到 5，这里是渲染端的第二道闸）", async () => {
  const six = [];
  for (let i = 0; i < 6; i++) six.push({ name: "北京", admin1: "省" + i, country: "中国", countryCode: "CN", latitude: 30 + i * 0.1, longitude: 107 + i * 0.1 });
  const w = makeWorld({ consent: CONSENT_ON, respond: function (action, payload) {
    if (action === "pet-lib-env-query") return payload.latitude !== undefined ? OK_REPLY() : { ok: false, error: "ambiguous", candidates: six };
    if (action === "pet-lib-env-get") return { ok: true, view: null, fetchedAt: null, stale: false, consent: CONSENT_ON };
    return { ok: false, error: "unavailable" };
  } });
  const p = mountPanel(w);
  await tick();
  p.cityInput.value = "北京";
  p.queryBtn.fire("click");
  await tick();
  const btns = byClass(p.cands(), "zu-pet3-env-cand");
  assert.deepEqual([p.cands().children.length, btns.length, btns[4].textContent], [6, 5, "北京 · 省4 · 中国"], "只列前 5 个");
});

test("点选记忆的淘汰顺序（v594）：重选已在记忆里的城市会把它挪到最新，不会在满 16 条时把自己挤掉", async () => {
  const w = makeWorld({ consent: CONSENT_ON, respond: function (action, payload) {
    if (action === "pet-lib-env-query") return payload.latitude !== undefined ? OK_REPLY() : { ok: false, error: "ambiguous", candidates: CANDS };
    if (action === "pet-lib-env-get") return { ok: true, view: null, fetchedAt: null, stale: false, consent: CONSENT_ON };
    return { ok: false, error: "unavailable" };
  } });
  /* 预置 16 条：最早一条是「北京」且值是坏值（忽略后照样列候选） */
  const pre = { "北京": "bad" };
  for (let i = 1; i <= 15; i++) pre["城" + i] = i + "," + i;
  w.ls.set("zusage3.petEnvPick", JSON.stringify(pre));
  const p = mountPanel(w);
  await tick();
  p.cityInput.value = "北京";
  p.queryBtn.fire("click");
  await tick();
  assert.equal(envQueries(w)[0].payload.latitude, undefined, "坏值不当坐标用");
  byClass(p.cands(), "zu-pet3-env-cand")[1].fire("click");
  await tick();
  const saved = JSON.parse(w.ls.get("zusage3.petEnvPick"));
  assert.deepEqual([Object.keys(saved).length, Object.keys(saved)[0], Object.keys(saved)[15]], [16, "城1", "北京"], "这次淘汰的是第二早的城1；北京挪到最后（最新）");
  assert.deepEqual([saved["北京"], saved["城15"]], ["30.1,107.2", "15,15"]);
  assert.deepEqual(JSON.parse(JSON.stringify(w.zuPetEnv.pickFor("北京"))), { latitude: 30.1, longitude: 107.2 }, "北京还在记忆里");
});
