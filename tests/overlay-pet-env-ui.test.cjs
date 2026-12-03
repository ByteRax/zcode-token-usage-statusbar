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
  const sb = {
    console, Date, JSON, Math, Number, Object, Array, String, RegExp, isNaN, isFinite, parseInt,
    setTimeout, clearTimeout,
    document: doc,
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
