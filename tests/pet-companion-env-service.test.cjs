/* pet-companion-env-service.test.cjs —— PC4 Beta 12-env-service.cjs（D4 天气服务重建）。
 * 接缝冻结（P1）：pc4CreateWeatherService(deps) 工厂 + pc4WeatherService.handle(action,req,wc)
 * → Promise<result>，action ∈ weather-get|search|select|refresh|cancel（不带 pc4- 前缀）。
 * 覆盖：端点白名单/固定参数、未授权零网络（含撤权清库）、候选 ≤10 截断、256KiB/10s 上限、
 * 同地同 epoch 单飞、placeEpoch bump 后旧回包按代际丢弃、天气缓存 1h / 地名缓存 7d、
 * 退避 60s/5m/15m/30m→cap1h 与恢复、手动刷新走缓存、清空城市停一切、select 只认本会话
 * search 候选、view/candidates 无坐标、七类映射边界（缺值不推断/null 不转 0）、唯一自动刷新
 * deadline 定时器、冷恢复按 placeId 认领、归属常量。零联网：https/now/setTimeout 全注入。 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadPetLibrary } = require("./helpers/pet_load.cjs");

const pet = loadPetLibrary();
const ENV = pet.PC4_WEATHER_INTERNALS;
const T0 = 1700000000000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/* 宽限/等待两用：条件成立立即 true（快速失败），到点仍不成立 false（供断言原状） */
async function pollFlip(fn, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (fn()) return true;
    if (Date.now() > deadline) return false;
    await sleep(2);
  }
}
/* 宽限/等待两用：条件成立立即 true（快速失败），到点仍不成立 false（断言原状） */
async function pollFlip(fn, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (fn()) return true;
    if (Date.now() > deadline) return false;
    await sleep(2);
  }
}

/* ---------- 夹具 ---------- */

function makeSvc(opts) {
  const o = opts || {};
  const state = { urls: [], logs: [] };
  let nowMs = o.now != null ? o.now : T0;
  const timers = {
    scheduled: [],
    cleared: [],
    h: 0,
    setTimeout(fn, ms) { const t = { id: ++this.h, fn, ms }; this.scheduled.push(t); return t; },
    clearTimeout(t) { this.cleared.push(t); const i = this.scheduled.indexOf(t); if (i >= 0) this.scheduled.splice(i, 1); },
    fire() { const t = this.scheduled.shift(); if (!t) return false; t.fn(); return true; },
  };
  const svc = pet.pc4CreateWeatherService({
    now: function () { return nowMs; },
    https: function (url, fopts) {
      state.urls.push(url);
      state.lastSignal = fopts && fopts.signal;
      return Promise.resolve().then(function () {
        const h = o.https || function () { throw new Error("unexpected fetch: " + url.slice(0, 60)); };
        return h(url, fopts || {});
      });
    },
    log: function () { state.logs.push(Array.prototype.slice.call(arguments).join(" ")); },
    setTimeout: function (fn, ms) { return timers.setTimeout(fn, ms); },
    clearTimeout: function (t) { return timers.clearTimeout(t); },
  });
  return {
    svc, state, timers,
    setNow: function (ms) { nowMs = ms; },
    advance: function (ms) { nowMs += ms; },
    nowMs: function () { return nowMs; },
  };
}

function handle(svc, action, req) {
  return svc.handle(action, Object.assign({ requestId: "r" }, req || {}), { id: 1 });
}

function bytesOf(obj) {
  return { bytes: Buffer.from(JSON.stringify(obj), "utf8") };
}

function geoResults(pairs) {
  return { results: pairs.map(function (p, i) {
    return { id: p[6] != null ? p[6] : i + 1, name: p[0], admin1: p[1] || null, country: p[2] || null, country_code: p[3] || null, latitude: p[4], longitude: p[5] };
  }) };
}

function forecastJson(extra) {
  return Object.assign({
    timezone: "Asia/Shanghai",
    current: {
      time: "2026-12-03T12:00",
      temperature_2m: 8.4,
      apparent_temperature: 6.1,
      relative_humidity_2m: 41,
      wind_speed_10m: 12.3,
      weather_code: 61,
    },
  }, extra || {});
}

function geoAndWx(geoFn, wxFn) {
  return function (url, fopts) {
    if (url.indexOf("geocoding") >= 0) return geoFn(url, fopts);
    return wxFn(url, fopts);
  };
}

function beijingGeo() {
  return bytesOf(geoResults([["北京", "北京市", "中国", "CN", 39.9042, 116.4074]]));
}

function urlCount(urls, frag) {
  return urls.filter(function (u) { return u.indexOf(frag) >= 0; }).length;
}

async function searchAndSelect(h, query) {
  h.state.urls.length = 0;
  const s = await handle(h.svc, "weather-search", { consent: true, query: query || "北京" });
  assert.equal(s.ok, true, JSON.stringify(s));
  const sel = await handle(h.svc, "weather-select", { consent: true, placeId: s.candidates[0].placeId });
  return { search: s, select: sel };
}

/* ---------- 归属常量与单例接缝 ---------- */

test("attribution 常量冻结、应用级单例在场（coordinator typeof 探测接缝）、未知 action unsupported", async () => {
  assert.deepEqual({ text: pet.PC4_WEATHER_ATTRIBUTION.text, url: pet.PC4_WEATHER_ATTRIBUTION.url },
    { text: "Weather data by Open-Meteo.com", url: "https://open-meteo.com/" });
  assert.ok(pet.pc4WeatherService && typeof pet.pc4WeatherService.handle === "function", "typeof 探测目标");
  assert.deepEqual(pet.pc4WeatherService.caps(), { supported: true, protocol: 2 });
  assert.deepEqual(ENV.ACTIONS, ["weather-get", "weather-search", "weather-select", "weather-refresh", "weather-cancel"]);
  const h = makeSvc({});
  const r = await handle(h.svc, "weather-nope", {});
  assert.deepEqual([r.ok, r.error], [false, "unsupported"]);
  const g = await handle(pet.pc4WeatherService, "weather-get", {});   // 单例零网络路径可用
  assert.equal(g.snapshot, null);
});

/* ---------- R1-1 回归：授权→撤权→缺省/consent:false 再请求一律零网络 ---------- */

test("R1-1 授权门按当次请求判定：撤权后缺省/consent:false 的 search/get/select/refresh 零联网", async () => {
  const h = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () { return bytesOf(forecastJson()); }) });
  const before = function () { return urlCount(h.state.urls, "geocoding") + urlCount(h.state.urls, "forecast"); };
  const { select } = await searchAndSelect(h);
  assert.equal(select.ok, true, "授权选中成立");
  const afterAuth = before();
  assert.ok(afterAuth >= 1, "授权期确实联网（前置成立）");
  // 撤权：显式 consent:false（清理缓存/停自动）
  await handle(h.svc, "weather-search", { consent: false, query: "北京" });
  h.state.urls.length = 0;
  // 撤权后：缺省 consent 字段
  const g1 = await handle(h.svc, "weather-get", { city: { placeId: "1", city: "北京", admin1: "北京市", countryCode: "CN" } });
  assert.equal(g1.authorized, false, "get 缺省 → unauthorized");
  const s2 = await handle(h.svc, "weather-search", { query: "北京" });
  assert.deepEqual([s2.ok, s2.error], [false, "consent_required"], "search 缺省 → consent_required");
  const sel2 = await handle(h.svc, "weather-select", { placeId: "1" });
  assert.deepEqual([sel2.ok, sel2.error], [false, "consent_required"], "select 缺省 → consent_required");
  const r2 = await handle(h.svc, "weather-refresh", { mode: "manual" });
  assert.deepEqual([r2.ok, r2.error], [false, "consent_required"], "refresh 缺省 → consent_required");
  // 撤权后：显式 consent:false 同样零网络
  const s3 = await handle(h.svc, "weather-search", { consent: false, query: "上海" });
  assert.deepEqual([s3.ok, s3.error], [false, "consent_required"], "search consent:false → consent_required");
  assert.equal(before(), 0, "撤权后四动作零联网（R1-1 P0 回归锁）");
  h.svc.dispose();
});

/* ---------- 白名单 ---------- */

test("白名单硬门：只发两个冻结端点、固定路径与参数；route 拒绝其它 host/路径（真实 petAssertAllowedUrl）", async () => {
  const h = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () { return bytesOf(forecastJson()); }) });
  const { select } = await searchAndSelect(h);
  assert.equal(select.ok, true, JSON.stringify(select));
  for (const u of h.state.urls) {
    if (u.indexOf("geocoding") >= 0) {
      assert.doesNotThrow(function () { pet.petAssertAllowedUrl(u, ENV.GEO_ROUTE, false); }, u);
      assert.ok(u.indexOf("&count=10&language=zh&format=json") > 0, "地名请求固定参数");
    } else {
      assert.doesNotThrow(function () { pet.petAssertAllowedUrl(u, ENV.FORECAST_ROUTE, false); }, u);
      assert.ok(u.indexOf("current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code") > 0);
      assert.ok(u.indexOf("temperature_unit=celsius") > 0 && u.indexOf("wind_speed_unit=kmh") > 0 && u.indexOf("timezone=auto") > 0);
      assert.ok(u.indexOf("latitude=39.9042&longitude=116.4074&") > 0, "坐标只进主进程拼的 URL");
    }
  }
  /* 白名单外 host / 路径 / 明文 / 私网：route + DNS 守卫语义（骨架来自 03-fetch） */
  assert.throws(function () { pet.petAssertAllowedUrl("https://evil.example.com/v1/search?name=x", ENV.GEO_ROUTE, false); }, /unsupported_host/);
  assert.throws(function () { pet.petAssertAllowedUrl("https://api.open-meteo.com/v2/forecast?latitude=1", ENV.FORECAST_ROUTE, false); }, /unsupported_host/);
  assert.throws(function () { pet.petAssertAllowedUrl("http://geocoding-api.open-meteo.com/v1/search?name=x", ENV.GEO_ROUTE, false); }, /protocol/);
  assert.equal(pet.petIsPublicIp("10.0.0.1"), false);
  assert.equal(pet.petIsPublicIp("1.2.3.4"), true);
  /* 注入的 https 永远拿到 route 白名单对象 */
  let seenRoute = null;
  const h2 = makeSvc({ https: function (url, fopts) { seenRoute = fopts.route; throw pet.petErr("network", "stop"); } });
  await handle(h2.svc, "weather-search", { consent: true, query: "x" });
  assert.deepEqual(seenRoute.hosts, ["geocoding-api.open-meteo.com"]);
});

/* ---------- 授权门 ---------- */

test("未授权零网络：search/select/refresh 全拒、get 只回空快照；缺省 consent!==true 同样零网络", async () => {
  const h = makeSvc({});
  const s = await handle(h.svc, "weather-search", { consent: false, query: "北京" });
  assert.deepEqual([s.ok, s.error], [false, "consent_required"]);
  const g = await handle(h.svc, "weather-get", {});
  assert.deepEqual([g.ok, g.authorized, g.snapshot], [true, false, null]);
  const r = await handle(h.svc, "weather-refresh", { consent: false, mode: "manual" });
  assert.equal(r.error, "consent_required");
  const sel = await handle(h.svc, "weather-select", { consent: false, placeId: "1" });
  assert.equal(sel.error, "consent_required");
  assert.equal(h.state.urls.length, 0, "全程零网络");
  assert.equal(h.svc.selected(), null);
});

test("撤权（consent 显式 false）：bump epoch、中止在途、清快照/缓存/候选、停自动刷新；再授权后全部重来", async () => {
  const h = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () { return bytesOf(forecastJson()); }) });
  const { select } = await searchAndSelect(h);
  assert.equal(select.ok, true, JSON.stringify(select));
  const ep1 = h.svc.epoch();
  assert.ok(ep1 > 0);
  await handle(h.svc, "weather-refresh", { consent: true, mode: "auto", auto: true, visible: true });
  assert.equal(h.timers.scheduled.length, 1);
  /* 撤权 */
  await handle(h.svc, "weather-get", { consent: false });
  assert.equal(h.svc.epoch(), ep1 + 1, "撤权 bump");
  assert.equal(h.svc.selected(), null);
  assert.equal(h.timers.scheduled.length, 0, "自动刷新已停");
  /* 缓存/候选已清：重新授权后 search 重联网、旧地名缓存不命中 */
  const s = await handle(h.svc, "weather-search", { consent: true, query: "北京" });
  assert.equal(s.cached, false, "地名缓存已清");
  assert.equal(urlCount(h.state.urls, "geocoding"), 2, "重新联网取候选（原 select 一次 + 撤权后一次）");
  const sel = await handle(h.svc, "weather-select", { consent: true, placeId: s.candidates[0].placeId });
  assert.equal(sel.ok, true, "重新 search 后 select 恢复可用");
  assert.equal(urlCount(h.state.urls, "forecast"), 2, "天气缓存也清了：重新拉取");
});

/* ---------- search：候选截断 / 剥坐标 / 缓存 7d / 输入校验 ---------- */

test("候选 ≤10 截断；candidates 剥坐标带 placeId/label", async () => {
  const twelve = [];
  for (let i = 0; i < 12; i++) twelve.push(["北京", "省" + i, "中国", "CN", 30 + i * 0.1, 107 + i * 0.1]);
  const h = makeSvc({ https: function () { return bytesOf(geoResults(twelve)); } });
  const r = await handle(h.svc, "weather-search", { consent: true, query: "北京" });
  assert.equal(r.ok, true);
  assert.equal(r.candidates.length, 10, "候选截到 10");
  for (const c of r.candidates) {
    assert.equal("latitude" in c, false, "候选不带坐标");
    assert.equal("longitude" in c, false);
    assert.ok(c.placeId && c.label.indexOf("省") >= 0, "placeId + label 在");
  }
});

test("地名缓存 ≤7d：期内零联网复用，过期重新联网；非法/空 query 拒绝且零网络", async () => {
  let geoCalls = 0;
  const h = makeSvc({ https: geoAndWx(function () { geoCalls++; return bytesOf(geoResults([["苏州", "江苏", "中国", "CN", 31.3, 120.6]])); }, function () { return bytesOf(forecastJson()); }) });
  const r1 = await handle(h.svc, "weather-search", { consent: true, query: "苏州" });
  assert.equal(r1.cached, false);
  const r2 = await handle(h.svc, "weather-search", { consent: true, query: "苏 州 市" });
  assert.deepEqual([r2.cached, geoCalls], [true, 1], "归一化同键：期内零联网");
  h.advance(7 * 24 * 3600 * 1000 - 1000);
  assert.deepEqual([(await handle(h.svc, "weather-search", { consent: true, query: "苏州" })).cached, geoCalls], [true, 1]);
  h.advance(2000);
  const r3 = await handle(h.svc, "weather-search", { consent: true, query: "苏州" });
  assert.deepEqual([r3.cached, geoCalls], [false, 2], "过 7 天重新联网");
  for (const bad of [{ query: "" }, { query: "   " }, { query: "x".repeat(81) }, {}]) {
    const r = await handle(h.svc, "weather-search", Object.assign({ consent: true }, bad));
    assert.equal(r.error, "invalid", JSON.stringify(bad));
  }
  assert.equal(geoCalls, 2, "非法请求不触网");
});

/* ---------- select：只认本会话候选 / 清空 / 偷换拒绝 ---------- */

test("select 只认本会话 search 的 placeId：陌生 placeId 拒 unknown_place 零网络；清空城市（placeId:null）真实写 null 并停一切", async () => {
  const h = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () { return bytesOf(forecastJson()); }) });
  const before = h.svc.epoch();
  const bad = await handle(h.svc, "weather-select", { consent: true, placeId: "999" });
  assert.deepEqual([bad.ok, bad.error], [false, "unknown_place"]);
  assert.equal(h.svc.epoch(), before, "拒绝不 bump");
  assert.equal(h.state.urls.length, 0, "拒绝零网络");
  /* 清空：未选过也受理 */
  const cleared = await handle(h.svc, "weather-select", { consent: true, placeId: null });
  assert.deepEqual([cleared.ok, cleared.cleared, cleared.snapshot], [true, true, null]);
  assert.ok(h.svc.epoch() > before, "清空 bump epoch");
  assert.equal(h.svc.selected(), null);
  /* 注册表随清空清掉：原候选不再可点 */
  const { search, select } = await searchAndSelect(h);
  assert.equal(select.ok, true, JSON.stringify(select));
  const pid = search.candidates[0].placeId;
  const cleared2 = await handle(h.svc, "weather-select", { consent: true, placeId: null });
  assert.equal(cleared2.ok, true);
  h.state.urls.length = 0;
  const again = await handle(h.svc, "weather-select", { consent: true, placeId: pid });
  assert.equal(again.error, "unknown_place", "清空后候选注册表已清");
  assert.equal(h.state.urls.length, 0, "清空后点旧候选零网络");
  const g = await handle(h.svc, "weather-get", { consent: true });
  assert.deepEqual([g.snapshot, g.reason], [null, "no_place"]);
});

test("select 成功：快照带 placeEpoch/placeId/label、view 无坐标；身份=placeId 不随城市名归一偷换", async () => {
  const h = makeSvc({ https: geoAndWx(function () { return bytesOf(geoResults([["南京市", "江苏", "中国", "CN", 32.06, 118.79]])); }, function () { return bytesOf(forecastJson()); }) });
  const s = await handle(h.svc, "weather-search", { consent: true, query: "南京" });
  assert.equal(s.ok, true);
  const sel = await handle(h.svc, "weather-select", { consent: true, placeId: s.candidates[0].placeId });
  assert.equal(sel.ok, true, JSON.stringify(sel));
  assert.deepEqual([sel.snapshot.city, sel.snapshot.admin1, sel.snapshot.countryCode], ["南京市", "江苏", "CN"]);
  assert.ok(sel.snapshot.label.indexOf("南京市") >= 0);
  assert.equal(sel.snapshot.placeEpoch, h.svc.epoch());
  assert.equal(sel.snapshot.fetchedAt, T0);
  assert.equal(sel.snapshot.expiresAt, T0 + ENV.SNAP_TTL_MS);
  assert.equal(sel.snapshot.stale, false);
  const flat = JSON.stringify(sel);
  assert.ok(flat.indexOf("latitude") < 0 && flat.indexOf("longitude") < 0, "view 无坐标字段");
  assert.ok(flat.indexOf("32.06") < 0, "view 无坐标值");
  assert.deepEqual(h.svc.selected(), { placeId: sel.snapshot.placeId, city: "南京市", admin1: "江苏", countryCode: "CN", label: sel.snapshot.label }, "诊断视图也不带坐标");
});

/* ---------- 快照归一：缺值不转 0 ---------- */

test("缺字段=null（不转 0）、合法 0 保留、越界=缺失、observedAt 超窗=缺失", async () => {
  const h = makeSvc({ https: geoAndWx(function () { return bytesOf(geoResults([["拉萨", null, "中国", "CN", 29.6, 91.1]])); }, function () {
    return bytesOf({ timezone: "Asia/Shanghai", current: { time: "2020-01-01T00:00", temperature_2m: 200, apparent_temperature: null, wind_speed_10m: -3, weather_code: 777 } });
  }) });
  const s = await handle(h.svc, "weather-search", { consent: true, query: "拉萨" });
  const sel = await handle(h.svc, "weather-select", { consent: true, placeId: s.candidates[0].placeId });
  assert.equal(sel.ok, true, JSON.stringify(sel));
  assert.deepEqual(
    [sel.snapshot.temperatureC, sel.snapshot.apparentC, sel.snapshot.windKph, sel.snapshot.humidityPercent, sel.snapshot.weatherCode, sel.snapshot.observedAt],
    [null, null, null, null, null, null], "越界/缺字段/超窗时间全部=null");
  const h2 = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () {
    return bytesOf(forecastJson({ current: { time: "2026-12-03T12:00", temperature_2m: 0, apparent_temperature: 0, relative_humidity_2m: 0, wind_speed_10m: 0, weather_code: 0 } }));
  }) });
  const sel2 = await searchAndSelect(h2);
  assert.equal(sel2.select.ok, true, JSON.stringify(sel2.select));
  assert.deepEqual(
    [sel2.select.snapshot.temperatureC, sel2.select.snapshot.apparentC, sel2.select.snapshot.humidityPercent, sel2.select.snapshot.windKph, sel2.select.snapshot.weatherCode],
    [0, 0, 0, 0, 0], "合法 0 原样保留");
});

/* ---------- 缓存 1h / 手动刷新走缓存 / 过期 stale ---------- */

test("天气缓存 1h：期内 cached 零网络；过期 refetch；失败回执附 stale 旧快照（历史天气语义）", async () => {
  let wxCalls = 0;
  const h = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () {
    wxCalls++;
    if (wxCalls === 1) return bytesOf(forecastJson());
    throw pet.petErr("network", "down");
  }) });
  const { select } = await searchAndSelect(h);
  assert.equal(select.cached, false);
  const r1 = await handle(h.svc, "weather-refresh", { consent: true, mode: "manual" });
  assert.deepEqual([r1.ok, r1.cached, wxCalls], [true, true, 1], "手动刷新走缓存");
  h.advance(ENV.SNAP_TTL_MS - 1000);
  const r2 = await handle(h.svc, "weather-refresh", { consent: true, mode: "manual" });
  assert.deepEqual([r2.cached, wxCalls], [true, 1], "差 1 秒满 1h 仍新鲜");
  h.advance(2000);
  const r3 = await handle(h.svc, "weather-refresh", { consent: true, mode: "manual" });
  assert.deepEqual([r3.ok, wxCalls], [false, 2], "过期后 refetch（本次失败）");
  assert.equal(r3.snapshot.stale, true, "失败回执附过期旧快照");
  assert.equal(r3.snapshot.expiresAt, select.snapshot.expiresAt, "旧快照原值");
  const g = await handle(h.svc, "weather-get", { consent: true });
  assert.equal(g.ok, false, "退避期内 get 同样拒绝");
});

test("256KiB/10s 上限：超限 → too_large 归类 unavailable；坏 JSON → unavailable；无响应体 → network；常量冻结", async () => {
  assert.equal(ENV.LIMIT_BYTES, 256 * 1024);
  assert.equal(ENV.TOTAL_MS, 10000);
  const big = Buffer.alloc(256 * 1024 + 1, 97);
  const h = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () { return Promise.resolve({ bytes: big }); }) });
  const { select } = await searchAndSelect(h);
  assert.equal(select.error, "unavailable", "超限拒绝");
  const h2 = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () { return Promise.resolve({ bytes: Buffer.from("{not json", "utf8") }); }) });
  const { select: sel2 } = await searchAndSelect(h2);
  assert.equal(sel2.error, "unavailable", "坏 JSON");
  const h3 = makeSvc({ https: function () { return Promise.resolve({}); } });
  const r3 = await handle(h3.svc, "weather-search", { consent: true, query: "x" });
  assert.equal(r3.error, "network", "无响应体");
});

/* ---------- 单飞与代际 ---------- */

test("同地同 epoch 单飞：缓存过期后并发 refresh 合并一次拉取", async () => {
  let wxCalls = 0;
  let release = null;
  const h = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () {
    wxCalls++;
    if (wxCalls === 1) return bytesOf(forecastJson());
    const gate = new Promise(function (r) { release = r; });
    return gate.then(function () { return bytesOf(forecastJson()); });
  }) });
  const { select } = await searchAndSelect(h);
  assert.equal(select.ok, true, JSON.stringify(select));
  assert.equal(wxCalls, 1);
  h.advance(ENV.SNAP_TTL_MS + 1000);
  const p1 = handle(h.svc, "weather-refresh", { consent: true, mode: "manual" });
  const p2 = handle(h.svc, "weather-refresh", { consent: true, mode: "manual" });
  await sleep(10);
  release();
  const r1 = await p1;
  const r2 = await p2;
  assert.deepEqual([r1.ok, r2.ok, r1.cached, r2.cached], [true, true, false, false]);
  assert.equal(wxCalls, 2, "同地同 epoch 合并：只多一次网络");
});

test("placeEpoch bump 后旧回包按代际丢弃：旧 select 即使成功也回 cancelled、不写缓存；重选重新拉取", async () => {
  let wxCalls = 0;
  let release = null;
  const h = makeSvc({ https: geoAndWx(function (url) {
    const name = decodeURIComponent(url.match(/name=([^&]*)/)[1]);
    if (name === "上海") return bytesOf(geoResults([["上海", "上海", "中国", "CN", 31.2, 121.5]]));
    return bytesOf(geoResults([["北京", "北京市", "中国", "CN", 39.9, 116.4]]));
  }, function () {
    wxCalls++;
    /* 只有第一次 wx 拉取走 gate，且无视 abort（回包照样成功返回） */
    if (wxCalls === 1) {
      const gate = new Promise(function (r) { release = r; });
      return gate.then(function () { return bytesOf(forecastJson()); });
    }
    return bytesOf(forecastJson());
  }) });
  const sA = await handle(h.svc, "weather-search", { consent: true, query: "北京" });
  const sB = await handle(h.svc, "weather-search", { consent: true, query: "上海" });
  const selP = handle(h.svc, "weather-select", { consent: true, placeId: sA.candidates[0].placeId });
  await sleep(10);
  const ep = h.svc.epoch();
  /* 切到 B：bump epoch + abort（替身无视 abort），旧回包此刻才放行 */
  const selB = await handle(h.svc, "weather-select", { consent: true, placeId: sB.candidates[0].placeId });
  assert.equal(selB.ok, true, JSON.stringify(selB));
  assert.ok(h.svc.epoch() > ep);
  release();
  const oldRes = await selP;
  assert.deepEqual([oldRes.ok, oldRes.error], [false, "cancelled"], "旧代际回包丢弃（成功回包也不采用）");
  /* 旧回包没写缓存：切回 A 要重新拉取 */
  const back = await handle(h.svc, "weather-select", { consent: true, placeId: sA.candidates[0].placeId });
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.equal(back.cached, false, "丢弃未写缓存");
  assert.equal(wxCalls, 3, "select A → select B → 重选 A：三次拉取");
  assert.equal(back.snapshot.placeEpoch, h.svc.epoch(), "新快照带新代际");
});

/* ---------- 退避 ---------- */

test("退避序列 60s/5m/15m/30m→cap1h；期内拒绝 backoff；成功后恢复从 60s 重新晋级", async () => {
  let wxCalls = 0;
  let fail = true;
  const h = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () {
    wxCalls++;
    if (fail) throw pet.petErr("network", "down");
    return bytesOf(forecastJson());
  }) });
  await handle(h.svc, "weather-search", { consent: true, query: "北京" });
  const s0 = await handle(h.svc, "weather-select", { consent: true, placeId: "1" });
  assert.equal(s0.error, "network", "首败回网络错误");
  const steps = [60, 300, 900, 1800, 3600];
  for (let i = 0; i < steps.length; i++) {
    const b = await handle(h.svc, "weather-refresh", { consent: true, mode: "manual" });
    assert.deepEqual([b.ok, b.error, b.retryAfterSec], [false, "backoff", steps[i]], "第 " + (i + 1) + " 档 " + steps[i] + "s");
    h.advance(steps[i] * 1000);
    const again = await handle(h.svc, "weather-refresh", { consent: true, mode: "manual" });
    assert.equal(again.error, "network", "退避到期重新尝试仍失败，晋级下一档");
  }
  const cap = await handle(h.svc, "weather-refresh", { consent: true, mode: "manual" });
  assert.deepEqual([cap.error, cap.retryAfterSec], ["backoff", 3600], "持续失败封顶 1h");
  /* 恢复：成功清除退避，下次失败从 60s 重新开始 */
  fail = false;
  h.advance(3600 * 1000);
  const ok = await handle(h.svc, "weather-refresh", { consent: true, mode: "manual" });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.cached, false);
  fail = true;
  h.advance(ENV.SNAP_TTL_MS + 1000);
  assert.equal((await handle(h.svc, "weather-refresh", { consent: true, mode: "manual" })).error, "network");
  const b2 = await handle(h.svc, "weather-refresh", { consent: true, mode: "manual" });
  assert.equal(b2.retryAfterSec, 60, "恢复后重新从 60s");
});

test("429 → rate_limited（进退避）；not_found 是确定性回答不进退避", async () => {
  const e429 = pet.petErr("http_error", "status 429");
  e429.httpStatus = 429;
  let fail = true;
  const h = makeSvc({ https: geoAndWx(function () {
    if (fail) throw e429;
    return beijingGeo();
  }, function () { return bytesOf(forecastJson()); }) });
  const r = await handle(h.svc, "weather-search", { consent: true, query: "北京" });
  assert.equal(r.error, "rate_limited");
  const b = await handle(h.svc, "weather-search", { consent: true, query: "北京" });
  assert.deepEqual([b.error, b.retryAfterSec], ["backoff", 60], "429 进退避");
  h.advance(60000);
  fail = false;
  assert.equal((await handle(h.svc, "weather-search", { consent: true, query: "北京" })).ok, true);
  const h2 = makeSvc({ https: geoAndWx(function () { return bytesOf({ results: [] }); }, function () { return bytesOf(forecastJson()); }) });
  const nf = await handle(h2.svc, "weather-search", { consent: true, query: "不存在的地方xyz" });
  assert.equal(nf.error, "not_found");
  const nf2 = await handle(h2.svc, "weather-search", { consent: true, query: "不存在的地方xyz" });
  assert.deepEqual([nf2.error, nf2.retryAfterSec], ["not_found", undefined], "not_found 不退避（用户主动行为有界）");
});

/* ---------- 自动刷新：唯一 deadline 定时器 ---------- */

test("自动刷新：只在 城市已选+consent+auto+可见 时武装唯一 deadline 定时器；到点一次合格刷新；隐藏/停用取消；恢复至多一次", async () => {
  let wxCalls = 0;
  const h = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () {
    wxCalls++;
    return bytesOf(forecastJson());
  }) });
  const { select } = await searchAndSelect(h);
  assert.equal(select.ok, true);
  const armed1 = await handle(h.svc, "weather-refresh", { consent: true, mode: "auto", auto: true, visible: true });
  assert.deepEqual([armed1.armed, wxCalls, h.timers.scheduled.length], [true, 1, 1], "武装且只排一个定时器");
  assert.equal(armed1.nextRefreshAt, select.snapshot.expiresAt, "deadline=快照过期时刻");
  assert.equal(h.timers.scheduled[0].ms, select.snapshot.expiresAt - T0, "定时器时延对齐");
  /* 未到期触发（快照新鲜）：零网络，重排同一次 */
  h.advance(select.snapshot.expiresAt - T0 - 1000);
  assert.equal(h.timers.fire(), true);
  assert.equal(await pollFlip(() => wxCalls !== 1, 10), false, "快照新鲜：不重发");   // 宽限窗口：重发一现形即快速失败
  assert.equal(h.timers.scheduled.length, 1, "重排一次");
  /* 到期触发：恰好一次合格刷新 */
  h.advance(2000);
  assert.equal(h.timers.fire(), true);
  for (let t = 0; t < 50 && wxCalls < 2; t++) { await sleep(5); }
  assert.equal(wxCalls, 2, "到点一次刷新");

  assert.equal(h.timers.scheduled.length, 1, "无补发风暴：仍只有一个定时器");
  /* 全窗隐藏：立即取消 */
  const off = await handle(h.svc, "weather-refresh", { consent: true, mode: "auto", auto: true, visible: false });
  assert.equal(off.armed, false);
  assert.equal(h.timers.scheduled.length, 0, "隐藏即取消");
  assert.ok(h.timers.cleared.length >= 1, "定时器句柄已清");
  /* 恢复可见：至多重排一次；refreshMode 手动不武装 */
  const on = await handle(h.svc, "weather-refresh", { consent: true, mode: "auto", auto: true, visible: true });
  assert.equal(on.armed, true);
  assert.equal(h.timers.scheduled.length, 1, "恢复至多一次排程");
  const manualOff = await handle(h.svc, "weather-refresh", { consent: true, mode: "auto", auto: false, visible: true });
  assert.equal(manualOff.armed, false, "refreshMode 手动不武装");
  /* 清空城市后自动刷新不武装 */
  await handle(h.svc, "weather-select", { consent: true, placeId: null });
  const afterClear = await handle(h.svc, "weather-refresh", { consent: true, mode: "auto", auto: true, visible: true });
  assert.deepEqual([afterClear.armed, h.timers.scheduled.length], [false, 0], "无城市不武装");
});

/* ---------- 冷恢复（主进程重启后按 store 身份找回地点） ---------- */

test("冷恢复：weather-get 按 placeId 在重新 search 里认领（不按城市名偷换）；认领不到 → place_gone；形状非法 → no_place 零网络", async () => {
  let geoCalls = 0;
  const h = makeSvc({ https: geoAndWx(function (url) {
    geoCalls++;
    return bytesOf(geoResults([
      ["北京", "北京市", "中国", "CN", 39.9042, 116.4074, 3371196],
      ["北京", "重庆市", "中国", "CN", 30.1, 107.2, 3371197],
    ]));
  }, function () { return bytesOf(forecastJson()); }) });
  const g = await handle(h.svc, "weather-get", {
    consent: true,
    city: { placeId: "3371197", city: "北京", admin1: "重庆市", countryCode: "CN" },
  });
  assert.equal(g.ok, true, JSON.stringify(g));
  assert.deepEqual([g.snapshot.placeId, g.snapshot.admin1], ["3371197", "重庆市"], "按 placeId 认领（不是第一条同名候选）");
  assert.equal(geoCalls, 1, "恢复走一次 search");
  /* 认领不到：绝不偷换 */
  const g2 = await handle(h.svc, "weather-get", {
    consent: true,
    city: { placeId: "424242", city: "北京", admin1: "北京市", countryCode: "CN" },
  });
  assert.deepEqual([g2.ok, g2.error, g2.snapshot], [false, "place_gone", null]);
  /* 形状非法 / 无 city：no_place 零网络 */
  geoCalls = 0;
  for (const city of [null, { placeId: "x", city: "北京" }, { placeId: "3371196", city: "北京", admin1: null, countryCode: "cn" }, "北京"]) {
    const r = await handle(h.svc, "weather-get", { consent: true, city: city });
    assert.deepEqual([r.ok, r.snapshot, r.reason], [true, null, "no_place"], JSON.stringify(city));
  }
  assert.equal(geoCalls, 0, "非法形状零网络");
});

/* ---------- 协议杂项 ---------- */

test("req 键白名单：多余键 invalid；requestId 透传；FX 表与 registry 冻结值逐字一致", async () => {
  const h = makeSvc({});
  const r = await handle(h.svc, "weather-search", { consent: true, query: "x", latitude: 1 });
  assert.equal(r.error, "invalid", "白名单外键拒绝");
  const r2 = await handle(h.svc, "weather-search", { query: "y", requestId: "my-id" });
  assert.equal(r2.error, "consent_required");
  assert.equal(r2.requestId, "my-id", "requestId 透传");
  assert.deepEqual(ENV.FX_CLASSES, [
    { id: "thunder", codes: [95, 96, 99] },
    { id: "snow", codes: [71, 73, 75, 77, 85, 86] },
    { id: "rain", codes: [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82] },
    { id: "frost", codes: [48] },
    { id: "fog", codes: [45] },
    { id: "heat", codes: [], minTempC: 35 },
    { id: "wind", codes: [], minWindKph: 40 },
  ]);
});

test("七类映射边界：48→frost、45→fog、表外码不推断；heat/wind 需有效有限数达阈；null 不转 0；优先级按表序", () => {
  const f = ENV.fxCategory;
  const base = { placeId: "1", weatherCode: null, temperatureC: null, apparentC: null, windKph: null };
  assert.equal(f(Object.assign({}, base, { weatherCode: 95 })), "thunder");
  assert.equal(f(Object.assign({}, base, { weatherCode: 96 })), "thunder");
  assert.equal(f(Object.assign({}, base, { weatherCode: 99 })), "thunder");
  assert.equal(f(Object.assign({}, base, { weatherCode: 71 })), "snow");
  assert.equal(f(Object.assign({}, base, { weatherCode: 86 })), "snow");
  assert.equal(f(Object.assign({}, base, { weatherCode: 61 })), "rain");
  assert.equal(f(Object.assign({}, base, { weatherCode: 80 })), "rain");
  assert.equal(f(Object.assign({}, base, { weatherCode: 48 })), "frost", "霜雾只按 WMO 48");
  assert.equal(f(Object.assign({}, base, { weatherCode: 45 })), "fog", "雾只按 WMO 45");
  assert.equal(f(Object.assign({}, base, { weatherCode: 46 })), null, "表外码不推断");
  assert.equal(f(Object.assign({}, base, { weatherCode: 43 })), null);
  assert.equal(f(Object.assign({}, base, { weatherCode: 0 })), null);
  assert.equal(f(Object.assign({}, base, { weatherCode: 3 })), null);
  assert.equal(f(Object.assign({}, base, { weatherCode: 51, temperatureC: 40 })), "rain", "高优先级压过 heat");
  assert.equal(f(Object.assign({}, base, { weatherCode: 45, windKph: 60 })), "fog", "高优先级压过 wind");
  assert.equal(f(Object.assign({}, base, { temperatureC: 35 })), "heat");
  assert.equal(f(Object.assign({}, base, { temperatureC: 34.9 })), null);
  assert.equal(f(Object.assign({}, base, { temperatureC: null, apparentC: 36 })), "heat");
  assert.equal(f(Object.assign({}, base, { temperatureC: null, apparentC: 34.9 })), null);
  assert.equal(f(Object.assign({}, base, { temperatureC: "40" })), null, "字符串不推断");
  assert.equal(f(Object.assign({}, base, { temperatureC: NaN })), null);
  assert.equal(f(Object.assign({}, base, { temperatureC: Infinity })), null);
  assert.equal(f(Object.assign({}, base, { temperatureC: null })), null, "null 不转 0");
  assert.equal(f(Object.assign({}, base, { windKph: 40 })), "wind");
  assert.equal(f(Object.assign({}, base, { windKph: 39.9 })), null);
  assert.equal(f(Object.assign({}, base, { windKph: "40" })), null);
  assert.equal(f(Object.assign({}, base, { windKph: null })), null);
  assert.equal(f(null), null);
  assert.equal(f({}), null);
});

test("weather-cancel：中止在途回 cancelled；dispose 清定时器/缓存/状态", async () => {
  let release = null;
  const h = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function (url, fopts) {
    /* 替身尊重 abort 信号（真实 petFetchBounded 的语义） */
    return new Promise(function (resolve, reject) {
      const sig = fopts && fopts.signal;
      const onAbort = function () { reject(pet.petErr("cancelled", "stub")); };
      if (sig && sig.aborted) return onAbort();
      if (sig && typeof sig.addEventListener === "function") sig.addEventListener("abort", onAbort);
      release = function () {
        if (sig && typeof sig.removeEventListener === "function") { try { sig.removeEventListener("abort", onAbort); } catch (e) { } }
        resolve(bytesOf(forecastJson()));
      };
    });
  }) });
  h.state.urls.length = 0;
  const s = await handle(h.svc, "weather-search", { consent: true, query: "北京" });
  assert.equal(s.ok, true);
  const selP = handle(h.svc, "weather-select", { consent: true, placeId: s.candidates[0].placeId });
  await sleep(10);
  const c = await handle(h.svc, "weather-cancel", {});
  assert.deepEqual([c.ok, c.cancelled], [true, true]);
  const done = await selP;
  assert.deepEqual([done.ok, done.error], [false, "cancelled"]);
  /* dispose */
  const h2 = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () { return bytesOf(forecastJson()); }) });
  await searchAndSelect(h2);
  await handle(h2.svc, "weather-refresh", { consent: true, mode: "auto", auto: true, visible: true });
  assert.equal(h2.timers.scheduled.length, 1);
  h2.svc.dispose();
  assert.equal(h2.timers.scheduled.length, 0, "定时器清空");
  assert.equal(h2.svc.epoch(), 0, "状态归零");
  const g = await handle(h2.svc, "weather-get", { consent: true });
  assert.equal(g.snapshot, null, "dispose 后无快照");
});

test("weather-cancel 撤权链（R2-04）：{consent:false} 受理且授权态清零（bump epoch/停自动/清城市）；consent 缺席或 true 不撤权", async () => {
  const h = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () { return bytesOf(forecastJson()); }) });
  const { select } = await searchAndSelect(h);
  assert.equal(select.ok, true, JSON.stringify(select));
  await handle(h.svc, "weather-refresh", { consent: true, mode: "auto", auto: true, visible: true });
  assert.equal(h.timers.scheduled.length, 1, "自动刷新武装中（前置成立）");
  const ep = h.svc.epoch();
  /* 探针 [W1] 场景：生产泵烙键形状（action/requestId 在 req 整包）+ consent:false 打 weather-cancel。 */
  const c = await handle(h.svc, "weather-cancel", { action: "weather-cancel", consent: false });
  assert.deepEqual([c.ok, c.placeEpoch], [true, ep + 1], "受理且回执带撤权后的代际");
  assert.equal(h.svc.epoch(), ep + 1, "授权态清零：revoke bump epoch");
  assert.equal(h.svc.selected(), null, "已选城市随撤权清空");
  assert.equal(h.timers.scheduled.length, 0, "自动刷新已停");
  h.state.urls.length = 0;
  const s = await handle(h.svc, "weather-search", { query: "北京" });
  assert.deepEqual([s.ok, s.error], [false, "consent_required"], "撤权后缺省请求仍零网络");
  assert.equal(h.state.urls.length, 0, "零网络");
  /* consent 缺席：只中止在途，授权态与城市不动。 */
  const h2 = makeSvc({ https: geoAndWx(function () { return beijingGeo(); }, function () { return bytesOf(forecastJson()); }) });
  await searchAndSelect(h2);
  const ep2 = h2.svc.epoch();
  const c2 = await handle(h2.svc, "weather-cancel", {});
  assert.deepEqual([c2.ok, c2.cancelled], [true, false]);
  assert.equal(h2.svc.epoch(), ep2, "consent 缺席不撤权");
  assert.ok(h2.svc.selected(), "已选城市保持");
  /* consent:true 同样不撤权。 */
  const c3 = await handle(h2.svc, "weather-cancel", { consent: true });
  assert.equal(c3.ok, true);
  assert.equal(h2.svc.epoch(), ep2, "consent:true 不触发撤权");
  assert.ok(h2.svc.selected());
});
