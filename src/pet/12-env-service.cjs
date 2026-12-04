/* ---------------------------------------------------------------------------
 * ZCode Pet 3.0 · 环境服务（specs/smart-pet-env-chat.md §2，F）
 *
 * Open-Meteo 地名/天气 + ipwho.is 出口 IP 粗定位。全部请求经既有 petFetchBounded
 * （03-fetch：HTTPS 强制/host 精确白名单/DNS 防重绑定/手动重定向逐跳重验/体积上限/总时限），
 * 本分片只做：同意门（sidecar weather.*，ctx.cfg() 现读）、内存缓存（IP 城市 6h、地名 7d/32、
 * 天气 1h/32）、同 key 单飞、全局 ≤2 任务、手动刷新最短 60s、瞬态退避重试至多 1 次、
 * 429 按限流处理（petFetchBounded 不透出响应头，Retry-After 读不到时用保守默认 60s，
 * 见 specs「已知差异」）、撤销同意清缓存并取消在途（epoch）。缓存只在内存；不持久化
 * 原始 IP/精确坐标；日志不含 IP/坐标/城市外正文。顶层只声明，零副作用；跨分片调用
 * petErr（00-parse）与 petFetchBounded（03-fetch）。
 * 参考移植：dsh-pet weather.ts/ip-city.ts 的缓存与归一化思路（MIT, Copyright (c) 2026
 * PC2005-cloud, pin bea9f734），实现为独立编写代码；其明文 HTTP 定位、无 429/体积/
 * 重定向/同意模型的形态一律未移植。
 * ------------------------------------------------------------------------- */

const PET_ENV_PROTOCOL = 1;
const PET_ENV_LIMIT_BYTES = 256 * 1024;
const PET_ENV_TOTAL_MS = 10000;
const PET_ENV_GEO_TTL_MS = 7 * 24 * 3600 * 1000;
const PET_ENV_GEO_MAX = 32;
const PET_ENV_WEATHER_TTL_MS = 3600 * 1000;
const PET_ENV_WEATHER_MAX = 32;
const PET_ENV_IP_TTL_MS = 6 * 3600 * 1000;
const PET_ENV_TASKS_MAX = 2;
const PET_ENV_REFRESH_MIN_MS = 60000;
const PET_ENV_RETRY_BACKOFF_MS = 400;
const PET_ENV_RATE_LIMIT_DEFAULT_SEC = 60;

const PET_ENV_REQ_KEYS = {
  "pet-lib-env-get": ["action", "requestId"],
  /* v594：latitude/longitude 成对可选，仅 city 模式点选候选时带（候选来自本服务自己的 ambiguous 回执） */
  "pet-lib-env-query": ["action", "requestId", "mode", "city", "country", "latitude", "longitude"],
  "pet-lib-env-cancel": ["action", "requestId"],
};
const PET_ENV_ACTIONS = ["pet-lib-env-get", "pet-lib-env-query", "pet-lib-env-cancel"];

const PET_ENV_GEO_ROUTE = { hosts: ["geocoding-api.open-meteo.com"], pathRe: /^\/v1\/search$/ };
const PET_ENV_FORECAST_ROUTE = { hosts: ["api.open-meteo.com"], pathRe: /^\/v1\/forecast$/ };
const PET_ENV_IP_ROUTE = { hosts: ["ipwho.is"], pathRe: /^\/$/ };
const PET_ENV_GEO_URL = "https://geocoding-api.open-meteo.com/v1/search?name=";
const PET_ENV_FORECAST_URL = "https://api.open-meteo.com/v1/forecast?latitude=";
const PET_ENV_FORECAST_QUERY = "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&temperature_unit=celsius&wind_speed_unit=kmh&timezone=auto";
/* success 必须列进 fields：带 fields 时 ipwho.is 只返回列出的字段，不列就没有 success，下面的采信规则会把成功判成 unavailable（v594 真机实证） */
const PET_ENV_IP_URL = "https://ipwho.is/?fields=success,city,region,country,country_code,latitude,longitude,timezone.id";

/* 服务侧错误：复用 petErr 的 code 集；consent_required / ambiguous / not_found / busy /
 * rate_limited 不在 00-parse 表里，petErr 会原样带 code（envelope 由 G 的分发器整形）。 */
function petEnvFail(code, extra) {
  const e = petErr(code, code);
  if (extra && typeof extra === "object") {
    const ks = Object.keys(extra);
    for (let i = 0; i < ks.length; i++) e[ks[i]] = extra[ks[i]];
  }
  return e;
}

function petEnvNumIn(v, lo, hi) {
  if (typeof v !== "number" || !isFinite(v) || v < lo || v > hi) return null;
  return v;
}

/* 城市名归一：小写、去空白、去一个「市/县/区/旗」后缀（去后不足 2 码点则保留原名）。
 * 参考 dsh weather.ts 的备选名思路，独立实现。 */
function petEnvNormCity(s) {
  let t = String(s || "").trim().toLowerCase().replace(/\s+/g, "");
  const stripped = t.replace(/(市|县|区|旗)$/, "");
  if (stripped.length >= 2) t = stripped;
  return t;
}

function petEnvClassify(e) {
  const code = e && typeof e.code === "string" ? e.code : "";
  if (code === "cancelled") return { error: "cancelled" };
  if (code === "timeout") return { error: "timeout" };
  if (code === "rate_limited") return { error: "rate_limited", retryAfterSec: e.retryAfterSec || PET_ENV_RATE_LIMIT_DEFAULT_SEC };
  if (code === "http_error" && e.httpStatus === 429) return { error: "rate_limited", retryAfterSec: PET_ENV_RATE_LIMIT_DEFAULT_SEC };
  if (code === "http_error" || code === "unsupported_host" || code === "unsafe_url" ||
    code === "redirect_rejected" || code === "too_large" || code === "bad_json" || code === "manifest_bad_field") {
    return { error: "unavailable" };
  }
  return { error: "network" };
}

function petEnvEnvFailFrom(e) {
  const cls = petEnvClassify(e);
  const err = petEnvFail(cls.error);
  if (cls.retryAfterSec != null) err.retryAfterSec = cls.retryAfterSec;
  return err;
}

/* 地名候选过滤：形状与范围逐项校验，非法候选剔除；最多 5 条。 */
function petEnvCandidates(json) {
  const raw = json && typeof json === "object" && Array.isArray(json.results) ? json.results : [];
  const out = [];
  for (let i = 0; i < raw.length && out.length < 5; i++) {
    const r = raw[i];
    if (!r || typeof r !== "object") continue;
    const name = typeof r.name === "string" && r.name.trim() ? r.name.trim() : null;
    const lat = petEnvNumIn(r.latitude, -90, 90);
    const lon = petEnvNumIn(r.longitude, -180, 180);
    if (!name || lat === null || lon === null) continue;
    out.push({
      name: name,
      admin1: typeof r.admin1 === "string" && r.admin1 ? r.admin1 : null,
      country: typeof r.country === "string" ? r.country : null,
      countryCode: typeof r.country_code === "string" ? r.country_code.toUpperCase() : null,
      latitude: lat, longitude: lon,
    });
  }
  return out;
}

/* 严格同名 + 国家匹配：恰一条命中才采用；否则返回 null（调用方给 ambiguous/not_found）。 */
function petEnvPickCandidate(cands, city, country) {
  const norm = petEnvNormCity(city);
  const wantCountry = typeof country === "string" && country ? country.toUpperCase() : null;
  let hit = null;
  let hits = 0;
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i];
    if (petEnvNormCity(c.name) !== norm) continue;
    if (wantCountry && c.countryCode !== wantCountry) continue;
    hit = c;
    hits++;
  }
  return hits === 1 ? hit : null;
}

/* 候选点选（v594）：归一化同名 + 坐标逐值相等，恰一条命中才算；否则返回 null（调用方照旧回 ambiguous 并重列候选，不替用户改选）。
   坐标来自本服务自己发出的 ambiguous 回执，渲染端原样带回；只用来在候选里认人，不拼进任何 URL。 */
function petEnvPickByCoords(cands, city, pick) {
  const norm = petEnvNormCity(city);
  let hit = null;
  let hits = 0;
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i];
    if (petEnvNormCity(c.name) !== norm) continue;
    if (c.latitude !== pick.latitude || c.longitude !== pick.longitude) continue;
    hit = c;
    hits++;
  }
  return hits === 1 ? hit : null;
}

function petEnvCoordIn(v, lo, hi) { return typeof v === "number" && isFinite(v) && v >= lo && v <= hi; }

/* Open-Meteo forecast → 视图。缺字段 = null（不用 0 冒充）；整块缺失返回 null。 */
function petEnvViewFromForecast(json, place, fetchedAt) {
  const o = json && typeof json === "object" && !Array.isArray(json) ? json : null;
  const cur = o && o.current && typeof o.current === "object" && !Array.isArray(o.current) ? o.current : null;
  if (!cur) return null;
  const wc = typeof cur.weather_code === "number" && Number.isInteger(cur.weather_code) && cur.weather_code >= 0 && cur.weather_code <= 99 ? cur.weather_code : null;
  const oa = typeof cur.time === "string" && cur.time && !isNaN(Date.parse(cur.time)) ? cur.time : null;
  return {
    city: place.city || null,
    admin1: place.admin1 || null,
    country: place.country || null,
    countryCode: place.countryCode || null,
    temperatureC: petEnvNumIn(cur.temperature_2m, -90, 60),
    apparentC: petEnvNumIn(cur.apparent_temperature, -90, 60),
    humidityPercent: petEnvNumIn(cur.relative_humidity_2m, 0, 100),
    windKph: petEnvNumIn(cur.wind_speed_10m, 0, 500),
    weatherCode: wc,
    observedAt: oa,
    timezone: typeof o.timezone === "string" && o.timezone ? o.timezone : null,
    fetchedAt: fetchedAt,
    stale: false,
  };
}

/* ipwho.is → 城市级定位（不保留 IP；坐标只在内存缓存与 weather cache key 里）。 */
function petEnvIpCityFrom(json, at) {
  const o = json && typeof json === "object" && !Array.isArray(json) ? json : null;
  if (!o || o.success !== true) return null;
  const city = typeof o.city === "string" && o.city.trim() ? o.city.trim() : null;
  const lat = petEnvNumIn(o.latitude, -90, 90);
  const lon = petEnvNumIn(o.longitude, -180, 180);
  if (!city || lat === null || lon === null) return null;
  return {
    city: city,
    region: typeof o.region === "string" && o.region ? o.region : null,
    country: typeof o.country === "string" && o.country ? o.country : null,
    countryCode: typeof o.country_code === "string" ? o.country_code.toUpperCase() : null,
    latitude: lat, longitude: lon, at: at,
  };
}

function petEnvDelay(ms) {
  return new Promise(function (resolve) {
    const t = setTimeout(function () { resolve(); }, ms);
    if (t && typeof t.unref === "function") t.unref();
  });
}

/* ---------- 服务实例 ---------- */

function petEnvCreate(ctx) {
  const c = ctx || {};
  const cfgOf = typeof c.cfg === "function" ? c.cfg : function () { return null; };
  const fetchJson = typeof c.fetchJson === "function" ? c.fetchJson : null;
  const fetchBounded = typeof c.fetchBounded === "function" ? c.fetchBounded : petFetchBounded;
  const now = typeof c.now === "function" ? c.now : Date.now;
  const log = c.log || function () { };
  let seq = 0;

  const geoCache = new Map();      // key → { place, at }
  const candCache = new Map();     // geoKey → { cands, at }：发 ambiguous 时列过的候选，点选重查时零联网认人（v594）
  const weatherCache = new Map();  // "lat,lon" → { view, at }
  let ipCity = null;               // {city,region,country,countryCode,latitude,longitude,at} | null
  const inflight = new Map();      // key → promise（同 key 单飞）
  const tasks = new Map();         // id → { wcId, controller, key, epoch }
  const lastFetchAt = new Map();   // 网络 key → 上次网络拉取时刻（60s 地板）
  let epoch = 0;
  let consentSig = null;

  function weatherCfg() {
    const d = cfgOf();
    const w = d && typeof d === "object" && d.weather && typeof d.weather === "object" && !Array.isArray(d.weather) ? d.weather : {};
    return {
      mode: w.mode === "ip" ? "ip" : "manual",
      city: typeof w.city === "string" && w.city ? w.city : null,
      lookupConsent: w.lookupConsent === true,
      ipConsent: w.ipConsent === true,
      chatContextConsent: w.chatContextConsent === true,
    };
  }

  /* 同意撤销检测：任一键 true→false → epoch+1、中止在途、清全部缓存（升位不清）。 */
  function syncConsent() {
    const w = weatherCfg();
    const sig = (w.lookupConsent ? "1" : "0") + (w.ipConsent ? "1" : "0") + (w.chatContextConsent ? "1" : "0");
    if (consentSig !== null && sig !== consentSig) {
      let dropped = false;
      for (let i = 0; i < 3; i++) if (sig.charAt(i) === "0" && consentSig.charAt(i) === "1") dropped = true;
      if (dropped) {
        epoch++;
        abortAll();
        geoCache.clear();
        candCache.clear();
        weatherCache.clear();
        ipCity = null;
        lastFetchAt.clear();
        log("pet env consent revoked: caches cleared, in-flight cancelled, epoch", epoch);
      }
    }
    consentSig = sig;
  }

  function abortAll() {
    tasks.forEach(function (t) { try { t.controller.abort(); } catch (e) { } });
    tasks.clear();
    inflight.clear();
  }

  function wcIdOf(wc) { return wc && typeof wc.id !== "undefined" ? wc.id : null; }

  function cachePut(map, key, value, max) {
    map.set(key, value);
    while (map.size > max) {
      let oldest = null;
      map.forEach(function (v, k) { if (!oldest || v.at < oldest.v.at) oldest = { k: k, v: v }; });
      if (oldest) map.delete(oldest.k); else break;
    }
  }

  /* 有界 JSON GET：测试注入 ctx.fetchJson（零联网）；生产走 petFetchBounded。 */
  function jsonFetch(url, route, signal) {
    if (fetchJson) return Promise.resolve().then(function () { return fetchJson(url, { route: route, signal: signal }); });
    return fetchBounded(url, { route: route, limitBytes: PET_ENV_LIMIT_BYTES, totalMs: PET_ENV_TOTAL_MS, signal: signal })
      .then(function (res) {
        let obj;
        try { obj = JSON.parse(res.bytes.toString("utf8")); } catch (e) { throw petErr("bad_json", "env"); }
        return obj;
      });
  }

  /* 瞬态（network/timeout）退避 400ms 重试至多 1 次；权限/限流/确定性失败不重试。 */
  function jsonFetchRetry(url, route, signal) {
    return jsonFetch(url, route, signal).catch(function (e) {
      const cls = petEnvClassify(e);
      if ((cls.error === "network" || cls.error === "timeout") && !(signal && signal.aborted)) {
        return petEnvDelay(PET_ENV_RETRY_BACKOFF_MS).then(function () {
          if (signal && signal.aborted) throw petErr("cancelled", "env");
          return jsonFetch(url, route, signal);
        });
      }
      throw e;
    });
  }

  /* 全局 ≤2 任务 + 同 key 单飞。任务控制器是唯一取消源：fn 接收任务自己的 signal，
   * cancel/撤销/dispose 中止任务即中止 fetch（单飞共享的任务被任一窗取消对全体生效）。 */
  function runTask(key, wcId, fn) {
    const ex = inflight.get(key);
    if (ex) return ex;
    if (tasks.size >= PET_ENV_TASKS_MAX) throw petEnvFail("busy", { detail: "global" });
    const id = "t" + (++seq);
    const controller = new AbortController();
    const task = { wcId: wcId, controller: controller, key: key, epoch: epoch };
    tasks.set(id, task);
    let p;
    p = Promise.resolve().then(function () { return fn(controller.signal); }).then(
      function (v) { tasks.delete(id); if (inflight.get(key) === p) inflight.delete(key); return v; },
      function (e) { tasks.delete(id); if (inflight.get(key) === p) inflight.delete(key); throw e; }
    );
    inflight.set(key, p);
    return p;
  }

  function floorBlock(key) {
    const t = lastFetchAt.get(key);
    return t !== undefined && now() - t < PET_ENV_REFRESH_MIN_MS;
  }

  function geoUrl(city) { return PET_ENV_GEO_URL + encodeURIComponent(city) + "&count=5&language=zh&format=json"; }

  function resolvePlace(mode, city, country, wcId, pick) {
    if (mode === "ip") {
      if (ipCity && now() - ipCity.at <= PET_ENV_IP_TTL_MS) return Promise.resolve(ipCity);
      const key = "ip";
      return runTask(key, wcId, function (signal) {
        lastFetchAt.set(key, now());
        return jsonFetchRetry(PET_ENV_IP_URL, PET_ENV_IP_ROUTE, signal).then(function (json) {
          const got = petEnvIpCityFrom(json, now());
          if (!got) throw petEnvFail("unavailable", { detail: "ip locate" });
          ipCity = got;
          return got;
        });
      });
    }
    const geoKey = petEnvNormCity(city) + "|" + (country || "");
    const hit = geoCache.get(geoKey);
    const remembered = hit && now() - hit.at <= PET_ENV_GEO_TTL_MS ? hit.place : null;
    /* 没点选、或点选的就是记住的那个地点：直接用；带了别的坐标：按这次的点选重新认（不拿旧选择顶替） */
    if (remembered && (!pick || (remembered.latitude === pick.latitude && remembered.longitude === pick.longitude))) {
      return Promise.resolve(remembered);
    }
    const placeOf = function (c) {
      return { city: c.name, admin1: c.admin1, country: c.country, countryCode: c.countryCode, latitude: c.latitude, longitude: c.longitude };
    };
    /* 选定地点记进地名缓存：之后只带城市名的查询（右键菜单）直接用它，不再回落 ambiguous */
    const remember = function (c) {
      const place = placeOf(c);
      cachePut(geoCache, geoKey, { place: place, at: now() }, PET_ENV_GEO_MAX);
      return place;
    };
    /* 点选候选且当时的候选还在缓存里：零联网直接采用 */
    if (pick) {
      const cc = candCache.get(geoKey);
      if (cc && now() - cc.at <= PET_ENV_GEO_TTL_MS) {
        const chosen = petEnvPickByCoords(cc.cands, city, pick);
        if (chosen) return Promise.resolve(remember(chosen));
      }
    }
    return runTask("geo:" + geoKey, wcId, function (signal) {
      lastFetchAt.set("geo:" + geoKey, now());
      return jsonFetchRetry(geoUrl(city), PET_ENV_GEO_ROUTE, signal).then(function (json) {
        const cands = petEnvCandidates(json);
        if (!cands.length) throw petEnvFail("not_found", { detail: "geocode" });
        const picked = pick ? petEnvPickByCoords(cands, city, pick) : petEnvPickCandidate(cands, city, country);
        if (!picked) {
          cachePut(candCache, geoKey, { cands: cands, at: now() }, PET_ENV_GEO_MAX);
          const e = petEnvFail("ambiguous");
          e.candidates = cands;
          throw e;
        }
        return remember(picked);
      });
    });
  }

  function forecastUrlFor(lat, lon) {
    return PET_ENV_FORECAST_URL + encodeURIComponent(Number(lat.toFixed(4))) + "&longitude=" + encodeURIComponent(Number(lon.toFixed(4))) + PET_ENV_FORECAST_QUERY;
  }

  function viewWithMeta(view, cached, source) {
    const age = now() - view.fetchedAt;
    const stale = age > PET_ENV_WEATHER_TTL_MS;
    return {
      ok: true, protocol: PET_ENV_PROTOCOL,
      view: stale ? Object.assign({}, view, { stale: true }) : view,
      fetchedAt: view.fetchedAt,
      stale: stale,
      cached: cached === true,
      source: source,
      approximate: source === "ip",
    };
  }

  function fetchWeather(place, source, wcId) {
    const wkey = place.latitude.toFixed(4) + "," + place.longitude.toFixed(4);
    const hit = weatherCache.get(wkey);
    if (hit && now() - hit.view.fetchedAt <= PET_ENV_WEATHER_TTL_MS) return Promise.resolve(viewWithMeta(hit.view, true, source));
    /* 60s 地板：同地点两次真实网络拉取的最短间隔（缓存新鲜时不触达；过期/逐出后立即重查被拦） */
    if (floorBlock(wkey)) throw petEnvFail("busy", { retryAfterSec: Math.ceil((PET_ENV_REFRESH_MIN_MS - (now() - (lastFetchAt.get(wkey) || now()))) / 1000) });
    return runTask("wx:" + wkey, wcId, function (signal) {
      lastFetchAt.set(wkey, now());
      return jsonFetchRetry(forecastUrlFor(place.latitude, place.longitude), PET_ENV_FORECAST_ROUTE, signal).then(function (json) {
        const view = petEnvViewFromForecast(json, place, now());
        if (!view) throw petEnvFail("unavailable", { detail: "forecast" });
        cachePut(weatherCache, wkey, { view: view, at: now(), source: source }, PET_ENV_WEATHER_MAX);   // 记下来源：env-get 回执要带，渲染端重开后才知道要不要标「按 IP 粗估」
        return viewWithMeta(view, false, source);
      });
    });
  }

  function newestWeather() {
    let best = null;
    weatherCache.forEach(function (v) { if (!best || v.view.fetchedAt > best.view.fetchedAt) best = v; });
    if (!best) return null;
    const stale = now() - best.view.fetchedAt > PET_ENV_WEATHER_TTL_MS;
    return { view: stale ? Object.assign({}, best.view, { stale: true }) : best.view, stale: stale, source: best.source === "ip" ? "ip" : "city" };
  }

  /* ---------- 动作 ---------- */

  function handleEnvGet(req, wc, reply) {
    syncConsent();
    const w = weatherCfg();
    const fresh = newestWeather();
    return Promise.resolve(reply({
      ok: true, protocol: PET_ENV_PROTOCOL,
      view: fresh ? fresh.view : null,
      fetchedAt: fresh ? fresh.view.fetchedAt : null,
      stale: fresh ? fresh.stale : false,
      source: fresh ? fresh.source : null,
      approximate: fresh ? fresh.source === "ip" : false,
      consent: { lookup: w.lookupConsent, ip: w.ipConsent, chatContext: w.chatContextConsent },
    })).catch(function () { });
  }

  function handleEnvQuery(req, wc, reply) {
    syncConsent();
    const w = weatherCfg();
    if (!w.lookupConsent) return failReply(reply, petEnvFail("consent_required"));
    const mode = req.mode;
    if (mode !== "ip" && mode !== "city") return failReply(reply, petEnvFail("invalid"));
    let city = null, country = null, pick = null;
    const hasCoords = req.latitude !== undefined || req.longitude !== undefined;
    if (mode === "city") {
      if (typeof req.city !== "string") return failReply(reply, petEnvFail("invalid"));
      city = req.city;
      const cps = Array.from(city).length;
      if (cps < 1 || cps > 80) return failReply(reply, petEnvFail("invalid"));
      if (req.country != null) {
        if (typeof req.country !== "string" || !/^[A-Za-z]{2}$/.test(req.country)) return failReply(reply, petEnvFail("invalid"));
        country = req.country.toUpperCase();
      }
      /* 点选候选：坐标成对且在范围内才受理；只给一边按非法请求拒绝 */
      if (hasCoords) {
        if (!petEnvCoordIn(req.latitude, -90, 90) || !petEnvCoordIn(req.longitude, -180, 180)) return failReply(reply, petEnvFail("invalid"));
        pick = { latitude: req.latitude, longitude: req.longitude };
      }
    } else {
      if (hasCoords) return failReply(reply, petEnvFail("invalid"));   /* ip 模式不接受坐标：地点只来自出口 IP 粗定位 */
      if (!w.ipConsent) return failReply(reply, petEnvFail("consent_required"));
    }
    const wcId = wcIdOf(wc);
    let p;
    p = Promise.resolve().then(function () {
      return resolvePlace(mode, city, country, wcId, pick).then(function (place) {
        return fetchWeather(place, mode, wcId);
      });
    }).then(function (out) {
      return Promise.resolve(reply(out)).catch(function () { });
    }, function (e) {
      return failReply(reply, e);
    });
    return p;
  }

  function failReply(reply, e) {
    const code = e && typeof e.code === "string" ? e.code : "";
    /* 协议级错误码原样透传（busy/invalid/not_found/ambiguous/consent_required/unavailable）；
     * 传输层错误经 petEnvClassify 归类。 */
    if (code === "busy" || code === "invalid" || code === "not_found" || code === "ambiguous" ||
      code === "consent_required" || code === "unavailable" || code === "rate_limited" || code === "cancelled" || code === "timeout") {
      const err = { ok: false, error: code };
      if (code === "ambiguous" && Array.isArray(e.candidates)) err.candidates = e.candidates;
      if (e && e.retryAfterSec != null) err.retryAfterSec = e.retryAfterSec;
      return Promise.resolve(reply(err)).catch(function () { });
    }
    const cls = petEnvClassify(e);
    const err = { ok: false, error: cls.error };
    if (cls.retryAfterSec != null) err.retryAfterSec = cls.retryAfterSec;
    return Promise.resolve(reply(err)).catch(function () { });
  }

  function handleEnvCancel(req, wc, reply) {
    const wcId = wcIdOf(wc);
    /* 窗口身份缺席不退化成「取消全部窗口在途」：按非法请求拒绝（真实桥恒带 wc.id） */
    if (wcId === null || wcId === "") return failReply(reply, petEnvFail("invalid"));
    let cancelled = false;
    tasks.forEach(function (t) {
      if (wcId === null || t.wcId === wcId) { try { t.controller.abort(); cancelled = true; } catch (e) { } }
    });
    return Promise.resolve(reply({ ok: true, cancelled: cancelled })).catch(function () { });
  }

  function handle(action, req, wc, reply) {
    syncConsent();
    if (action === "pet-lib-env-get") return handleEnvGet(req, wc, reply);
    if (action === "pet-lib-env-query") return handleEnvQuery(req, wc, reply);
    if (action === "pet-lib-env-cancel") return handleEnvCancel(req, wc, reply);
    return Promise.resolve(reply({ ok: false, kind: "unsupported", error: "unsupported" })).catch(function () { });
  }

  function dispose() {
    abortAll();
    geoCache.clear();
    candCache.clear();
    weatherCache.clear();
    ipCity = null;
    lastFetchAt.clear();
    consentSig = null;
  }

  /* 聊天上下文快照：仅在 chatContextConsent 且快照新鲜（≤1h、非 stale）时给出。 */
  function chatContextSnapshot() {
    syncConsent();
    const w = weatherCfg();
    if (!w.chatContextConsent) return null;
    const fresh = newestWeather();
    if (!fresh || fresh.stale) return null;
    const v = fresh.view;
    return {
      approxCity: v.city || null,
      temperatureC: v.temperatureC,
      apparentC: v.apparentC,
      humidityPercent: v.humidityPercent,
      windKph: v.windKph,
      weatherCode: v.weatherCode,
      observedAt: v.observedAt,
      approximate: true,
    };
  }

  return {
    handle: handle,
    dispose: dispose,
    caps: function () { return { supported: true }; },
    sync: syncConsent,
    chatContextSnapshot: chatContextSnapshot,
  };
}

const PET_ENV_INTERNALS = {
  REQ_KEYS: PET_ENV_REQ_KEYS,
  ACTIONS: PET_ENV_ACTIONS,
  GEO_ROUTE: PET_ENV_GEO_ROUTE,
  FORECAST_ROUTE: PET_ENV_FORECAST_ROUTE,
  IP_ROUTE: PET_ENV_IP_ROUTE,
  GEO_URL: PET_ENV_GEO_URL,
  FORECAST_URL: PET_ENV_FORECAST_URL,
  IP_URL: PET_ENV_IP_URL,
  LIMIT_BYTES: PET_ENV_LIMIT_BYTES,
  TOTAL_MS: PET_ENV_TOTAL_MS,
  normCity: petEnvNormCity,
  candidates: petEnvCandidates,
  pickCandidate: petEnvPickCandidate,
  pickByCoords: petEnvPickByCoords,
  coordIn: petEnvCoordIn,
  viewFromForecast: petEnvViewFromForecast,
  ipCityFrom: petEnvIpCityFrom,
  classify: petEnvClassify,
};
