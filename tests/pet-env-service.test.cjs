/* pet-env-service.test.cjs（F）——12-env-service.cjs：同意门（首次/撤销/不授权）、IP/手动/同名
 * 消歧、VPN 标注、错误分类（超时/429/重定向/超限/非白名单 host/私网目标）、缺字段=null、
 * 缓存过期/切城/单飞/全局 ≤2/最短 60s、cancel/epoch、响应不含 IP/坐标。
 * 零联网：fetchJson 全注入；route/URL 校验用 03-fetch 的真实 petAssertAllowedUrl。 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { loadPetLibrary } = require("./helpers/pet_load.cjs");

const pet = loadPetLibrary();
const ENV = pet.PET_ENV_INTERNALS;
const T0 = 1700000000000;

/* ---------- 夹具 ---------- */

function makeSvc(opts) {
  const o = opts || {};
  const state = { cfgDoc: o.cfgDoc || null, fetches: [], revocations: 0 };
  let nowMs = o.now != null ? o.now : T0;
  const svc = pet.petEnvCreate({
    cfg: function () { return state.cfgDoc; },
    fetchJson: o.fetchJson || function (url, fopts) {
      state.fetches.push(url);
      return o.respond(url, fopts || {});
    },
    now: function () { return nowMs; },
    log: function () { state.logs.push(Array.prototype.slice.call(arguments).join(" ")); },
  });
  if (!state.logs) state.logs = [];
  return {
    svc, state,
    setNow: function (ms) { nowMs = ms; },
    advance: function (ms) { nowMs += ms; },
    replyOf: function () { return o; },
  };
}

function geoResults(pairs) {
  return { results: pairs.map(function (p) {
    return { name: p[0], admin1: p[1] || null, country: p[2] || null, country_code: p[3] || null, latitude: p[4], longitude: p[5] };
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

function makeFetcher(map) {
  /* map: url 前缀 → 函数(url) 返回 JSON 或抛错 */
  return function (url) {
    for (const prefix of Object.keys(map)) {
      if (url.indexOf(prefix) === 0) {
        const h = map[prefix];
        return Promise.resolve(typeof h === "function" ? h(url) : h);
      }
    }
    return Promise.reject(pet.petErr("network", "unexpected url " + url.slice(0, 40)));
  };
}

function respondCityAndWeather(map) {
  return makeFetcher(Object.assign({
    "https://geocoding-api.open-meteo.com/v1/search": function (url) {
      const m = decodeURIComponent(url.match(/name=([^&]*)/)[1]);
      if (map && map.geo) return map.geo(m);
      return geoResults([[m, "北京市", "中国", "CN", 39.9042, 116.4074]]);
    },
    "https://api.open-meteo.com/v1/forecast": function () { return map && map.wx ? map.wx() : forecastJson(); },
  }, (map && map.extra) || {}));
}

function callQuery(h, payload) {
  return new Promise(function (resolve) {
    h.svc.handle("pet-lib-env-query", Object.assign({ action: "pet-lib-env-query", requestId: "r" }, payload), { id: 1 }, resolve);
  });
}
function callGet(h) {
  return new Promise(function (resolve) {
    h.svc.handle("pet-lib-env-get", { action: "pet-lib-env-get", requestId: "r" }, { id: 1 }, resolve);
  });
}

/* ---------- 同意门 ---------- */

test("不授权：默认全部 false，查询 consent_required 且零网络", async () => {
  const h = makeSvc({ cfgDoc: { weather: {} }, respond: function () { throw new Error("must not fetch"); } });
  const res = await callQuery(h, { mode: "city", city: "北京" });
  assert.equal(res.ok, false);
  assert.equal(res.error, "consent_required");
  assert.equal(h.state.fetches.length, 0);
  const g = await callGet(h);
  assert.equal(g.ok, true);
  assert.deepEqual(g.consent, { lookup: false, ip: false, chatContext: false });
  assert.equal(g.view, null);
});

test("IP 模式需单独 ipConsent；chatContextConsent 独立透出", async () => {
  const h = makeSvc({ cfgDoc: { weather: { lookupConsent: true } }, respond: function () { throw new Error("must not fetch"); } });
  const res = await callQuery(h, { mode: "ip" });
  assert.equal(res.error, "consent_required");
  const g = await callGet(h);
  assert.deepEqual(g.consent, { lookup: true, ip: false, chatContext: false });
});

test("首次手动查询成功：城市链 + 天气链，view 无坐标/IP 字段", async () => {
  const h = makeSvc({ cfgDoc: { weather: { lookupConsent: true } }, respond: respondCityAndWeather() });
  const res = await callQuery(h, { mode: "city", city: "北京" });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.source, "city");
  assert.equal(res.approximate, false);
  assert.equal(res.cached, false);
  assert.equal(res.view.city, "北京");
  assert.equal(res.view.temperatureC, 8.4);
  assert.equal(res.view.weatherCode, 61);
  assert.equal(res.view.timezone, "Asia/Shanghai");
  const flat = JSON.stringify(res);
  assert.ok(flat.indexOf("latitude") < 0 && flat.indexOf("longitude") < 0, "响应不得含坐标");
  assert.ok(flat.indexOf("39.9042") < 0, "响应不得含精确坐标值");
  /* 地名/天气各一次网络 */
  assert.equal(h.state.fetches.filter(function (u) { return u.indexOf("geocoding") >= 0; }).length, 1);
  assert.equal(h.state.fetches.filter(function (u) { return u.indexOf("forecast") >= 0; }).length, 1);
  /* URL 形状：固定参数齐备 */
  const wx = h.state.fetches.find(function (u) { return u.indexOf("forecast") >= 0; });
  assert.ok(wx.indexOf("temperature_unit=celsius") > 0 && wx.indexOf("wind_speed_unit=kmh") > 0 && wx.indexOf("timezone=auto") > 0);
  assert.ok(wx.indexOf("current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code") > 0);
});

test("缺字段 = null（不用 0 冒充）；合法 0 值保留", async () => {
  const h = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: makeFetcher({
      "https://geocoding-api.open-meteo.com/v1/search": geoResults([["上海", null, "中国", "CN", 31.2, 121.5]]),
      "https://api.open-meteo.com/v1/forecast": { timezone: "Asia/Shanghai", current: { time: "2026-12-03T12:00", temperature_2m: 0, apparent_temperature: 0, relative_humidity_2m: 0, wind_speed_10m: 0, weather_code: 0 } },
    }),
  });
  const res = await callQuery(h, { mode: "city", city: "上海" });
  assert.equal(res.ok, true);
  assert.equal(res.view.temperatureC, 0);
  assert.equal(res.view.humidityPercent, 0);
  assert.equal(res.view.weatherCode, 0);
  const h2 = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: makeFetcher({
      "https://geocoding-api.open-meteo.com/v1/search": geoResults([["上海", null, "中国", "CN", 31.2, 121.5]]),
      "https://api.open-meteo.com/v1/forecast": { timezone: "x", current: { time: "bad" } },
    }),
  });
  const res2 = await callQuery(h2, { mode: "city", city: "上海" });
  assert.equal(res2.ok, true);
  assert.equal(res2.view.temperatureC, null);
  assert.equal(res2.view.apparentC, null);
  assert.equal(res2.view.humidityPercent, null);
  assert.equal(res2.view.windKph, null);
  assert.equal(res2.view.weatherCode, null);
  assert.equal(res2.view.observedAt, null);
});

test("越界值按缺失；观测时间非法按缺失", async () => {
  const h = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: makeFetcher({
      "https://geocoding-api.open-meteo.com/v1/search": geoResults([["杭州", null, "中国", "CN", 30.3, 120.2]]),
      "https://api.open-meteo.com/v1/forecast": { current: { time: "2026-12-03T12:00", temperature_2m: 200, apparent_temperature: -500, relative_humidity_2m: 180, wind_speed_10m: -3, weather_code: 777 } },
    }),
  });
  const res = await callQuery(h, { mode: "city", city: "杭州" });
  assert.equal(res.ok, true);
  assert.equal(res.view.temperatureC, null);
  assert.equal(res.view.apparentC, null);
  assert.equal(res.view.humidityPercent, null);
  assert.equal(res.view.windKph, null);
  assert.equal(res.view.weatherCode, null);
  assert.equal(res.view.observedAt, "2026-12-03T12:00");
});

/* ---------- 消歧 ---------- */

test("同名多个候选 → ambiguous + candidates ≤5，不盲取第一项", async () => {
  const h = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: makeFetcher({
      "https://geocoding-api.open-meteo.com/v1/search": geoResults([
        ["Cambridge", "England", "United Kingdom", "GB", 52.2, 0.12],
        ["Cambridge", "Massachusetts", "United States", "US", 42.37, -71.11],
        ["Cambridgeshire", "England", "United Kingdom", "GB", 52.3, 0.1],
      ]),
      "https://api.open-meteo.com/v1/forecast": forecastJson(),
    }),
  });
  const res = await callQuery(h, { mode: "city", city: "Cambridge" });
  assert.equal(res.ok, false);
  assert.equal(res.error, "ambiguous");
  assert.ok(Array.isArray(res.candidates) && res.candidates.length === 3);
  assert.equal(h.state.fetches.filter(function (u) { return u.indexOf("forecast") >= 0; }).length, 0, "消歧期间不得查天气");
  /* 候选带国家/行政区，不带坐标外泄到 view 的担忧（候选本来就含坐标，用于重查） */
  assert.equal(res.candidates[0].countryCode, "GB");
});

test("严格同名 + country 匹配：country 限定后恰一条 → 直接采用", async () => {
  const h = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: makeFetcher({
      "https://geocoding-api.open-meteo.com/v1/search": geoResults([
        ["Cambridge", "England", "United Kingdom", "GB", 52.2, 0.12],
        ["Cambridge", "Massachusetts", "United States", "US", 42.37, -71.11],
      ]),
      "https://api.open-meteo.com/v1/forecast": forecastJson(),
    }),
  });
  const res = await callQuery(h, { mode: "city", city: "Cambridge", country: "US" });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.view.city, "Cambridge");
  assert.equal(res.view.countryCode, "US");
});

test("去「市」后缀严格同名：南京市 ↔ 南京 双向", async () => {
  for (const asked of ["南京", "南京市"]) {
    const h = makeSvc({
      cfgDoc: { weather: { lookupConsent: true } },
      respond: makeFetcher({
        "https://geocoding-api.open-meteo.com/v1/search": geoResults([["南京市", "江苏", "中国", "CN", 32.06, 118.79]]),
        "https://api.open-meteo.com/v1/forecast": forecastJson(),
      }),
    });
    const res = await callQuery(h, { mode: "city", city: asked });
    assert.equal(res.ok, true, asked);
    assert.equal(res.view.city, "南京市");
  }
});

test("零结果 → not_found；city 超长/缺 city → invalid", async () => {
  const h = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: makeFetcher({ "https://geocoding-api.open-meteo.com/v1/search": { results: [] } }),
  });
  const res = await callQuery(h, { mode: "city", city: "不存在的地方xyz" });
  assert.equal(res.error, "not_found");
  const h2 = makeSvc({ cfgDoc: { weather: { lookupConsent: true } }, respond: function () { throw new Error("no"); } });
  assert.equal((await callQuery(h2, { mode: "city" })).error, "invalid");
  assert.equal((await callQuery(h2, { mode: "city", city: "x".repeat(81) })).error, "invalid");
  assert.equal((await callQuery(h2, { mode: "city", city: "北京", country: "CHN" })).error, "invalid");
  assert.equal((await callQuery(h2, { mode: "nope" })).error, "invalid");
});

/* ---------- IP 粗定位 ---------- */

test("IP 模式成功：source=ip、approximate=true（VPN 标注由 view source 驱动）", async () => {
  const h = makeSvc({
    cfgDoc: { weather: { lookupConsent: true, ipConsent: true } },
    respond: makeFetcher({
      "https://ipwho.is/": { success: true, city: "Hangzhou", region: "Zhejiang", country: "China", country_code: "CN", latitude: 30.29, longitude: 120.16, timezone: { id: "Asia/Shanghai" } },
      "https://api.open-meteo.com/v1/forecast": forecastJson(),
    }),
  });
  const res = await callQuery(h, { mode: "ip" });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.source, "ip");
  assert.equal(res.approximate, true);
  assert.equal(res.view.city, "Hangzhou");
  const flat = JSON.stringify(res);
  assert.ok(flat.indexOf("30.29") < 0, "响应不得含 IP 定位坐标");
  assert.ok(flat.indexOf("ip") >= 0 ? flat.indexOf('"ip":') < 0 : true, "响应不得含 IP 字段");
});

test("ipwho success=false / 缺坐标 → unavailable", async () => {
  for (const body of [{ success: false }, { success: true, city: "X" }, { success: true, city: "X", latitude: 1 }]) {
    const h = makeSvc({
      cfgDoc: { weather: { lookupConsent: true, ipConsent: true } },
      respond: makeFetcher({ "https://ipwho.is/": body }),
    });
    const res = await callQuery(h, { mode: "ip" });
    assert.equal(res.error, "unavailable", JSON.stringify(body));
  }
});

/* ---------- 路由与传输边界（真实 petAssertAllowedUrl + petIsPublicIp） ---------- */

test("route 白名单：非白名单 host / 明文 http / 私网拒绝", () => {
  assert.throws(function () { pet.petAssertAllowedUrl("https://evil.example.com/v1/search?name=x", ENV.GEO_ROUTE, false); }, /unsupported_host/);
  assert.throws(function () { pet.petAssertAllowedUrl("http://geocoding-api.open-meteo.com/v1/search?name=x", ENV.GEO_ROUTE, false); }, /protocol/);
  assert.throws(function () { pet.petAssertAllowedUrl("https://api.open-meteo.com/v2/forecast?latitude=1", ENV.FORECAST_ROUTE, false); }, /unsupported_host/);
  assert.throws(function () { pet.petAssertAllowedUrl("https://ipwho.is/?fields=city&x=1#", ENV.IP_ROUTE, false); }, /fragment/);
  assert.doesNotThrow(function () { pet.petAssertAllowedUrl(ENV.GEO_URL + encodeURIComponent("北京") + "&count=5&language=zh&format=json", ENV.GEO_ROUTE, false); });
  assert.doesNotThrow(function () { pet.petAssertAllowedUrl(ENV.IP_URL, ENV.IP_ROUTE, false); });
  /* 重定向到白名单外 → redirect_rejected（isRedirect=true 同 host 校验） */
  assert.throws(function () { pet.petAssertAllowedUrl("https://evil.example.com/", ENV.GEO_ROUTE, true); }, /redirect_rejected/);
  /* 私网目标由 petFetchBounded 的 DNS 守卫拒绝：isPublicIp 语义抽查 */
  assert.equal(pet.petIsPublicIp("10.0.0.1"), false);
  assert.equal(pet.petIsPublicIp("192.168.1.1"), false);
  assert.equal(pet.petIsPublicIp("127.0.0.1"), false);
  assert.equal(pet.petIsPublicIp("1.2.3.4"), true);
});

/* ---------- 错误分类与重试 ---------- */

test("瞬态（timeout/network）退避重试 1 次；仍失败回 timeout/network", async () => {
  let n = 0;
  const h = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: function () { n++; const e = pet.petErr("timeout", "total"); throw e; },
  });
  const res = await callQuery(h, { mode: "city", city: "北京" });
  assert.equal(res.error, "timeout");
  assert.equal(n, 2, "瞬态恰重试 1 次");
  let m = 0;
  const h2 = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: makeFetcher({
      "https://geocoding-api.open-meteo.com/v1/search": geoResults([["成都", null, "中国", "CN", 30.6, 104.1]]),
      "https://api.open-meteo.com/v1/forecast": function () { m++; if (m === 1) { throw pet.petErr("network", "reset"); } return forecastJson(); },
    }),
  });
  const res2 = await callQuery(h2, { mode: "city", city: "成都" });
  assert.equal(res2.ok, true, "首次瞬态失败重试后成功");
  assert.equal(m, 2);
});

test("429 → rate_limited + retryAfterSec（默认 60；显式 Retry-After 透出）；4xx/5xx → unavailable", async () => {
  const e429 = pet.petErr("http_error", "status 429");
  e429.httpStatus = 429;
  const h = makeSvc({ cfgDoc: { weather: { lookupConsent: true } }, respond: function () { throw e429; } });
  const res = await callQuery(h, { mode: "city", city: "北京" });
  assert.equal(res.error, "rate_limited");
  assert.equal(res.retryAfterSec, 60);
  const e429b = pet.petErr("rate_limited", "rl");
  e429b.retryAfterSec = 120;
  const h2 = makeSvc({ cfgDoc: { weather: { lookupConsent: true } }, respond: function () { throw e429b; } });
  const res2 = await callQuery(h2, { mode: "city", city: "北京" });
  assert.equal(res2.error, "rate_limited");
  assert.equal(res2.retryAfterSec, 120);
  const h3 = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: makeFetcher({
      "https://geocoding-api.open-meteo.com/v1/search": function () { const e = pet.petErr("http_error", "status 500"); e.httpStatus = 500; throw e; },
    }),
  });
  const res3 = await callQuery(h3, { mode: "city", city: "北京" });
  assert.equal(res3.error, "unavailable");
});

test("redirect_rejected / too_large / unsupported_host → unavailable；bad_json → unavailable", async () => {
  for (const code of ["redirect_rejected", "too_large", "unsupported_host", "unsafe_url"]) {
    const h = makeSvc({ cfgDoc: { weather: { lookupConsent: true } }, respond: function () { throw pet.petErr(code, code); } });
    const res = await callQuery(h, { mode: "city", city: "北京" });
    assert.equal(res.error, "unavailable", code);
  }
  const h2 = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: makeFetcher({
      "https://geocoding-api.open-meteo.com/v1/search": geoResults([["苏州", null, "中国", "CN", 31.3, 120.6]]),
      "https://api.open-meteo.com/v1/forecast": function () { return Promise.reject(pet.petErr("bad_json", "x")); },
    }),
  });
  const res2 = await callQuery(h2, { mode: "city", city: "苏州" });
  assert.equal(res2.error, "unavailable");
});

/* ---------- 缓存 / 单飞 / 并发 / 60s 地板 ---------- */

test("缓存：同城 1h 内回缓存（cached:true，零网络）；过期后重新拉取并标 stale", async () => {
  const fetcher = respondCityAndWeather();
  const h = makeSvc({ cfgDoc: { weather: { lookupConsent: true } }, respond: fetcher });
  const r1 = await callQuery(h, { mode: "city", city: "北京" });
  assert.equal(r1.cached, false);
  const before = h.state.fetches.length;
  const r2 = await callQuery(h, { mode: "city", city: "北京市" });
  assert.equal(r2.cached, true);
  assert.equal(h.state.fetches.length, before);
  h.advance(3600 * 1000 + 1000);
  const g = await callGet(h);
  assert.equal(g.stale, true, "过期快照在 get 里标注 stale");
  const r3 = await callQuery(h, { mode: "city", city: "北京" });
  assert.equal(r3.cached, false);
  assert.ok(h.state.fetches.length > before);
});

test("切城：不同城市独立缓存与拉取", async () => {
  const h = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: makeFetcher({
      "https://geocoding-api.open-meteo.com/v1/search": function (url) {
        const name = decodeURIComponent(url.match(/name=([^&]*)/)[1]);
        return geoResults([[name, null, "中国", "CN", name === "北京" ? 39.9 : 31.2, 116.4]]);
      },
      "https://api.open-meteo.com/v1/forecast": forecastJson(),
    }),
  });
  await callQuery(h, { mode: "city", city: "北京" });
  const n1 = h.state.fetches.length;
  await callQuery(h, { mode: "city", city: "上海" });
  assert.ok(h.state.fetches.length > n1, "切城必须重新拉取");
  await callQuery(h, { mode: "city", city: "北京" });
  const wxCount = h.state.fetches.filter(function (u) { return u.indexOf("forecast") >= 0; }).length;
  assert.ok(wxCount >= 2, "两城各拉一次天气");
});

test("同 key 单飞：并发同城共享一次拉取", async () => {
  let geoCalls = 0;
  let release;
  const gate = new Promise(function (r) { release = r; });
  const h = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: function (url) {
      if (url.indexOf("geocoding") >= 0) {
        geoCalls++;
        return gate.then(function () { return geoResults([["北京", null, "中国", "CN", 39.9, 116.4]]); });
      }
      return forecastJson();
    },
  });
  const p1 = callQuery(h, { mode: "city", city: "北京" });
  const p2 = callQuery(h, { mode: "city", city: "北京" });
  await new Promise(function (r) { setTimeout(r, 10); });
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(geoCalls, 1, "单飞共享");
});

test("全局 ≤2 任务：第三路 busy", async () => {
  let release;
  const gate = new Promise(function (r) { release = r; });
  const h = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: function (url) {
      if (url.indexOf("geocoding") >= 0) {
        const name = decodeURIComponent(url.match(/name=([^&]*)/)[1]);
        return gate.then(function () { return geoResults([[name, null, "中国", "CN", 39.9, 116.4]]); });
      }
      return forecastJson();
    },
  });
  const p1 = callQuery(h, { mode: "city", city: "城市甲" });
  const p2 = callQuery(h, { mode: "city", city: "城市乙" });
  await new Promise(function (r) { setTimeout(r, 10); });
  const r3 = await callQuery(h, { mode: "city", city: "城市丙" });
  assert.equal(r3.ok, false);
  assert.equal(r3.error, "busy");
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
});

test("最短 60s：缓存被逐出后 60s 内重查同 key → busy（不轰炸）", async () => {
  const h = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: makeFetcher({
      "https://geocoding-api.open-meteo.com/v1/search": function (url) {
        const name = decodeURIComponent(url.match(/name=([^&]*)/)[1]);
        const idx = parseInt(name.slice(1), 10) || 0;
        return geoResults([[name, null, "中国", "CN", 39 + idx * 0.01, 116]]);
      },
      "https://api.open-meteo.com/v1/forecast": forecastJson(),
    }),
  });
  /* 填满 32 条天气缓存（每城独立坐标）：第 33 城把第 1 城逐出 */
  for (let i = 0; i < 33; i++) {
    const r = await callQuery(h, { mode: "city", city: "城" + i });
    assert.equal(r.ok, true, "城" + i);
  }
  /* 同一时刻重查被逐出的城0：缓存缺失 + 60s 地板 → busy */
  const r = await callQuery(h, { mode: "city", city: "城0" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "busy");
  assert.ok(r.retryAfterSec >= 1);
  /* 地板过后可重查 */
  h.advance(61000);
  const r2 = await callQuery(h, { mode: "city", city: "城0" });
  assert.equal(r2.ok, true);
});

/* ---------- cancel / epoch / 撤销 ---------- */

test("cancel：中止本窗在途查询并回执 cancelled", async () => {
  let release;
  const gate = new Promise(function (r) { release = r; });
  let captured = null;
  const h = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: function (url, opts) {
      if (url.indexOf("geocoding") >= 0) {
        return new Promise(function (resolve, reject) {
          captured = opts && opts.signal;
          const on = function () { reject(pet.petErr("cancelled", "stub")); };
          if (captured && captured.aborted) return on();
          captured.addEventListener("abort", on);
          gate.then(function () { resolve(geoResults([["北京", null, "中国", "CN", 39.9, 116.4]])); });
        });
      }
      return forecastJson();
    },
  });
  const p = callQuery(h, { mode: "city", city: "北京" });
  await new Promise(function (r) { setTimeout(r, 10); });
  const cres = await new Promise(function (resolve) {
    h.svc.handle("pet-lib-env-cancel", { action: "pet-lib-env-cancel", requestId: "c" }, { id: 1 }, resolve);
  });
  assert.equal(cres.ok, true);
  assert.equal(cres.cancelled, true);
  const res = await p;
  assert.equal(res.ok, false);
  assert.equal(res.error, "cancelled");
  release();
});

test("取消：窗口身份缺席按 invalid 拒绝，不退化成取消全部窗口在途（I-02）", async () => {
  let geoAborted = 0;
  const h = makeSvc({
    cfgDoc: { weather: { lookupConsent: true } },
    respond: function (url, fopts) {
      if (url.indexOf("geocoding") >= 0) {
        return new Promise(function (resolve) {
          fopts.signal.addEventListener("abort", function () { geoAborted++; resolve({ ok: false }); });
          resolve(geoResults([["北京", null, "中国", "CN", 39.9, 116.4]]));
        });
      }
      return forecastJson();
    },
  });
  const p = callQuery(h, { mode: "city", city: "北京" });
  await new Promise(function (r) { setTimeout(r, 10); });
  const bad = await new Promise(function (resolve) {
    h.svc.handle("pet-lib-env-cancel", { action: "pet-lib-env-cancel", requestId: "c0" }, {}, resolve);   // wc 无 id
  });
  assert.deepEqual({ ok: bad.ok, error: bad.error }, { ok: false, error: "invalid" });
  assert.equal(geoAborted, 0, "在途请求未被中止");
  const res = await p;
  assert.equal(res.ok, true, "在途查询不受无身份取消影响，照常完成");
});

test("撤销同意：sync() 后 epoch 生效——在途中止、缓存清空、下次重查", async () => {
  let release;
  const gate = new Promise(function (r) { release = r; });
  const doc = { weather: { lookupConsent: true, ipConsent: true, chatContextConsent: false } };
  const h = makeSvc({
    cfgDoc: doc,
    respond: function (url, opts) {
      if (url.indexOf("geocoding") >= 0) {
        const sig = opts && opts.signal;
        return new Promise(function (resolve, reject) {
          const on = function () { reject(pet.petErr("cancelled", "stub")); };
          if (sig && sig.aborted) return on();
          if (sig && typeof sig.addEventListener === "function") sig.addEventListener("abort", on);
          gate.then(function () { resolve(geoResults([["北京", null, "中国", "CN", 39.9, 116.4]])); });
        });
      }
      return forecastJson();
    },
  });
  const p = callQuery(h, { mode: "city", city: "北京" });
  await new Promise(function (r) { setTimeout(r, 10); });
  doc.weather.lookupConsent = false;   // 撤销
  h.svc.sync();
  const res = await p;
  assert.equal(res.ok, false);
  assert.equal(res.error, "cancelled", "撤销必须取消在途");
  release();
  /* 缓存已清：重新授权后必须重查（网络计数归零后重新累计） */
  doc.weather.lookupConsent = true;
  h.state.fetches.length = 0;
  const r2 = await callQuery(h, { mode: "city", city: "北京" });
  assert.equal(r2.ok, true);
  assert.ok(h.state.fetches.length >= 1, "撤销清缓存后重新拉取");
});

test("chatContextSnapshot：仅 chatContextConsent 且快照新鲜", async () => {
  const h = makeSvc({ cfgDoc: { weather: { lookupConsent: true, chatContextConsent: true } }, respond: respondCityAndWeather() });
  await callQuery(h, { mode: "city", city: "北京" });
  const snap = h.svc.chatContextSnapshot();
  assert.ok(snap && snap.approximate === true);
  assert.equal(snap.approxCity, "北京");
  assert.equal(snap.temperatureC, 8.4);
  assert.ok(!("latitude" in snap) && !("ip" in snap));
  /* 无 consent → null */
  doc2: {
    const h2 = makeSvc({ cfgDoc: { weather: { lookupConsent: true } }, respond: respondCityAndWeather() });
    await callQuery(h2, { mode: "city", city: "北京" });
    assert.equal(h2.svc.chatContextSnapshot(), null);
  }
  /* 过期 → null */
  h.advance(3601 * 1000);
  assert.equal(h.svc.chatContextSnapshot(), null);
});

test("dispose 清空状态：get 回空视图，服务仍可重新查询", async () => {
  const logs = [];
  const h = makeSvc({ cfgDoc: { weather: { lookupConsent: true } }, respond: respondCityAndWeather() });
  await callQuery(h, { mode: "city", city: "北京" });
  h.svc.dispose();
  const g = await callGet(h);
  assert.equal(g.view, null, "dispose 后缓存为空");
  const res = await callQuery(h, { mode: "city", city: "北京" });
  assert.equal(res.ok, true, "dispose 后仍可重新查询");
});
