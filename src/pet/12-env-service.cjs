/* ---------------------------------------------------------------------------
 * ZCode Pet 4.0 Beta · 天气服务（D4 04-weather-environment（PC4 Beta 工作包文档，未入库），PC4 Beta 重建）
 *
 * 仅城市选择（旧 IP 定位、ipwho.is 端点、IP 同意字段与 IP 缓存全部删除）。只与两个白名单
 * 端点通信（HTTPS GET 固定路径+固定参数）：
 *   https://geocoding-api.open-meteo.com/v1/search   （地名候选，≤10 条）
 *   https://api.open-meteo.com/v1/forecast           （当前天气，缓存 1h）
 * 安全网络骨架沿用 03-fetch 的 petFetchBounded（HTTPS 强制 / host+路径白名单 / DNS 防重绑定 /
 * 非预期 redirect 逐跳重验 / 256KiB 体积上限 / 10s 总时限 / AbortController 取消）。
 *
 * 注入式工厂 pc4CreateWeatherService(deps)：deps={now,https,log,root}（可测试性第一，缺省
 * 真实实现；root 暂无落盘需求，仅保留；另注 setTimeout/clearTimeout 供定时器打桩）。测试注入
 * 假 https/假钟即零联网。应用级单例 pc4WeatherService 在本分片末尾创建（创建期零定时器零网络
 * 零文件 I/O）；10-companion-coordinator 以 typeof 探测 pc4WeatherService 后委托，action 名
 * 不带 pc4- 前缀（weather-get|weather-search|weather-select|weather-refresh|weather-cancel，
 * P1 冻结接缝）。handle(action, req, wc) → Promise<result>（回调式 reply 已废除，wc 仅留接缝
 * 兼容）。
 *
 * 授权语义（D4）：req.consent !== true 一律零网络（含预览/聊天/启动/配置回填）；显式
 * req.consent === false 视为撤权：bump placeEpoch、中止在途、清快照/缓存/候选、停自动刷新。
 * 单一城市：select 只认本会话 search 返回的 placeId（候选注册表精确匹配，不按城市名偷换
 * 同名地点）；select/清空/撤权 bump placeEpoch，先清旧快照、取消在途，旧回包即使成功也按
 * 代际丢弃（不采用 newest-any-city）。天气缓存键 = placeId + epoch，1h（now<expiresAt 才
 * 新鲜）；地名缓存 ≤7d（LRU 有界）；失败退避 60s/5m/15m/30m→cap 1h（按端点+placeId）；
 * 全应用单飞（同地同 epoch 合并在途）；手动刷新同走缓存/退避。自动刷新只在 城市已选+
 * consent+auto+应用可见 时由唯一的应用级 deadline 定时器驱动（停用/全窗隐藏/休眠取消，
 * 恢复至多一次合格刷新，无补发风暴）。
 *
 * 快照严格有限数校验：null/undefined 不转 0，缺值不推断；坐标只在主进程内存（候选注册表
 * 与 forecast URL 拼接），给渲染端的 view/candidates 永不含 latitude/longitude。主进程重启
 * 后的恢复：weather-get 带入 store rendererView 的已选身份（placeId，坐标已被剥除），按
 * placeId 在重新 search 的候选里精确认领，认领不到即失败，绝不按城市名换地点。七类 FX 映射
 * 逐字镜像 contracts/semantic-registry.json 的 weatherPriority（数组顺序=优先级）。许可归属
 * 常量 PC4_WEATHER_ATTRIBUTION 供 UI 常驻展示。日志不含坐标/城市外正文。
 * ------------------------------------------------------------------------- */

const PC4_WEATHER_PROTOCOL = 2;
const PC4_WEATHER_LIMIT_BYTES = 256 * 1024;
const PC4_WEATHER_TOTAL_MS = 10000;
const PC4_WEATHER_SNAP_TTL_MS = 3600 * 1000;              // 天气缓存 1h（now < expiresAt 才新鲜）
const PC4_WEATHER_GEO_TTL_MS = 7 * 24 * 3600 * 1000;      // 地名缓存 ≤7d
const PC4_WEATHER_OBS_MAX_AGE_MS = 7 * 24 * 3600 * 1000;  // observedAt 合理性窗口（±7d）
const PC4_WEATHER_GEO_CACHE_MAX = 32;
const PC4_WEATHER_WX_CACHE_MAX = 8;
const PC4_WEATHER_CANDIDATES_MAX = 10;
const PC4_WEATHER_REGISTRY_MAX = 64;                      // 本会话候选注册表（含坐标，私有）
const PC4_WEATHER_TASKS_MAX = 2;
const PC4_WEATHER_AUTO_FIRST_MS = 5000;                   // 有选中城市但无新鲜快照时的自动刷新时延
const PC4_WEATHER_QUERY_MAX_CP = 80;
const PC4_WEATHER_BACKOFF_STEPS_MS = [60000, 300000, 900000, 1800000];
const PC4_WEATHER_BACKOFF_CAP_MS = 3600000;

const PC4_WEATHER_ATTRIBUTION = { text: "Weather data by Open-Meteo.com", url: "https://open-meteo.com/" };

const PC4_WEATHER_GEO_ROUTE = { hosts: ["geocoding-api.open-meteo.com"], pathRe: /^\/v1\/search$/ };
const PC4_WEATHER_FORECAST_ROUTE = { hosts: ["api.open-meteo.com"], pathRe: /^\/v1\/forecast$/ };
const PC4_WEATHER_GEO_URL = "https://geocoding-api.open-meteo.com/v1/search?name=";
const PC4_WEATHER_FORECAST_URL = "https://api.open-meteo.com/v1/forecast?latitude=";
const PC4_WEATHER_FORECAST_QUERY = "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&temperature_unit=celsius&wind_speed_unit=kmh&timezone=auto";

const PC4_WEATHER_REQ_KEYS = {
  "weather-get": ["action", "requestId", "consent", "city"],
  "weather-search": ["action", "requestId", "consent", "query"],
  "weather-select": ["action", "requestId", "consent", "placeId"],
  "weather-refresh": ["action", "requestId", "consent", "mode", "auto", "visible"],
  "weather-cancel": ["action", "requestId", "consent"],
};
const PC4_WEATHER_ACTIONS = ["weather-get", "weather-search", "weather-select", "weather-refresh", "weather-cancel"];

/* 七类 FX（contracts/semantic-registry.json weatherPriority 逐字镜像；数组顺序=优先级，
 * heat/wind 无高优先级：仅当前面各类都不命中且字段为有效有限数时才判定）。 */
const PC4_WEATHER_FX_CLASSES = [
  { id: "thunder", codes: [95, 96, 99] },
  { id: "snow", codes: [71, 73, 75, 77, 85, 86] },
  { id: "rain", codes: [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82] },
  { id: "frost", codes: [48] },
  { id: "fog", codes: [45] },
  { id: "heat", codes: [], minTempC: 35 },
  { id: "wind", codes: [], minWindKph: 40 },
];

/* ---------- 纯函数 ---------- */

function pc4WeatherFail(code, extra) {
  const e = petErr(code, code);
  if (extra && typeof extra === "object") {
    const ks = Object.keys(extra);
    for (let i = 0; i < ks.length; i++) e[ks[i]] = extra[ks[i]];
  }
  return e;
}

function pc4WeatherNumIn(v, lo, hi) {
  if (typeof v !== "number" || !isFinite(v) || v < lo || v > hi) return null;
  return v;
}

/* 城市名归一（与渲染端 zuPetEnvNormCity 同规则）：小写、去空白、去一个「市/县/区/旗」后缀
 * （去后不足 2 码点则保留原名）。只作缓存键/查询归一，不作地点身份（身份=placeId）。 */
function pc4WeatherNormCity(s) {
  let t = String(s || "").trim().toLowerCase().replace(/\s+/g, "");
  const stripped = t.replace(/(市|县|区|旗)$/, "");
  if (stripped.length >= 2) t = stripped;
  return t;
}

function pc4WeatherPlaceLabel(name, admin1, country) {
  const parts = [];
  if (typeof name === "string" && name) parts.push(name);
  if (typeof admin1 === "string" && admin1) parts.push(admin1);
  if (typeof country === "string" && country) parts.push(country);
  return parts.join(" · ");
}

/* Open-Meteo geocoding 响应 → 校验后的候选（含坐标，私有；≤10 条）。缺 id/名字/坐标的剔除：
 * placeId 必须来自服务端稳定 id，不合成——身份不合成才能保证 select 不被同名偷换。 */
function pc4WeatherCandidatesFromGeo(json) {
  const raw = json && typeof json === "object" && Array.isArray(json.results) ? json.results : [];
  const out = [];
  for (let i = 0; i < raw.length && out.length < PC4_WEATHER_CANDIDATES_MAX; i++) {
    const r = raw[i];
    if (!r || typeof r !== "object") continue;
    if (!Number.isInteger(r.id) || r.id <= 0) continue;
    const name = typeof r.name === "string" && r.name.trim() ? r.name.trim() : null;
    const lat = pc4WeatherNumIn(r.latitude, -90, 90);
    const lon = pc4WeatherNumIn(r.longitude, -180, 180);
    if (!name || lat === null || lon === null) continue;
    const admin1 = typeof r.admin1 === "string" && r.admin1 ? r.admin1 : null;
    const country = typeof r.country === "string" ? r.country : null;
    const cc = typeof r.country_code === "string" ? r.country_code.toUpperCase() : null;
    out.push({
      placeId: String(r.id),
      name: name,
      admin1: admin1,
      country: country,
      countryCode: cc,
      label: pc4WeatherPlaceLabel(name, admin1, country),
      latitude: lat,
      longitude: lon,
    });
  }
  return out;
}

/* 候选 → 渲染端形状：剥坐标（坐标只在主进程内存+持久化私有）。 */
function pc4WeatherCandidateView(c) {
  return {
    placeId: c.placeId,
    name: c.name,
    admin1: c.admin1,
    country: c.country,
    countryCode: c.countryCode,
    label: c.label,
  };
}

/* Open-Meteo forecast → 快照（严格校验；缺字段=null 不转 0；current 整块缺失=null）。
 * observedAt 须可解析且与抓取时刻相差 ≤7d（「合理」），否则按缺失。 */
function pc4WeatherSnapshotFromForecast(json, place, placeEpoch, fetchedAt) {
  const o = json && typeof json === "object" && !Array.isArray(json) ? json : null;
  const cur = o && o.current && typeof o.current === "object" && !Array.isArray(o.current) ? o.current : null;
  if (!cur) return null;
  const wc = typeof cur.weather_code === "number" && Number.isInteger(cur.weather_code) &&
    cur.weather_code >= 0 && cur.weather_code <= 99 ? cur.weather_code : null;
  let oa = null;
  if (typeof cur.time === "string" && cur.time) {
    const t = Date.parse(cur.time);
    if (!isNaN(t) && Math.abs(fetchedAt - t) <= PC4_WEATHER_OBS_MAX_AGE_MS) oa = cur.time;
  }
  return {
    placeId: place.placeId,
    label: place.label,
    city: place.city,
    admin1: place.admin1,
    country: typeof place.country === "string" ? place.country : null,
    countryCode: place.countryCode,
    weatherCode: wc,
    temperatureC: pc4WeatherNumIn(cur.temperature_2m, -90, 60),
    apparentC: pc4WeatherNumIn(cur.apparent_temperature, -90, 60),
    windKph: pc4WeatherNumIn(cur.wind_speed_10m, 0, 500),
    humidityPercent: pc4WeatherNumIn(cur.relative_humidity_2m, 0, 100),
    observedAt: oa,
    fetchedAt: fetchedAt,
    expiresAt: fetchedAt + PC4_WEATHER_SNAP_TTL_MS,
    stale: false,
    timezone: typeof o.timezone === "string" && o.timezone ? o.timezone : null,
    placeEpoch: placeEpoch,
  };
}

/* 七类判定（只按 PC4_WEATHER_FX_CLASSES 表；缺值不推断，其余代码→null 氛围类）。 */
function pc4WeatherFxCategory(snap) {
  if (!snap || typeof snap !== "object") return null;
  const code = typeof snap.weatherCode === "number" && Number.isInteger(snap.weatherCode) &&
    snap.weatherCode >= 0 && snap.weatherCode <= 99 ? snap.weatherCode : null;
  for (let i = 0; i < PC4_WEATHER_FX_CLASSES.length; i++) {
    const c = PC4_WEATHER_FX_CLASSES[i];
    if (c.codes.length) {
      if (code !== null && c.codes.indexOf(code) >= 0) return c.id;
    } else if (c.id === "heat") {
      const t = typeof snap.temperatureC === "number" && isFinite(snap.temperatureC) ? snap.temperatureC : null;
      const a = typeof snap.apparentC === "number" && isFinite(snap.apparentC) ? snap.apparentC : null;
      if ((t !== null && t >= c.minTempC) || (a !== null && a >= c.minTempC)) return c.id;
    } else if (c.id === "wind") {
      const w = typeof snap.windKph === "number" && isFinite(snap.windKph) ? snap.windKph : null;
      if (w !== null && w >= c.minWindKph) return c.id;
    }
  }
  return null;
}

/* 传输层错误归类（复用 petErr code 集）：
 * cancelled/timeout/rate_limited 原样；429 → rate_limited；http_error/白名单外/重定向拒绝/
 * 超限/坏 JSON → unavailable；其余 → network。cancelled 与确定性 not_found 不进退避。 */
function pc4WeatherClassify(e) {
  const code = e && typeof e.code === "string" ? e.code : "";
  if (code === "cancelled") return { error: "cancelled" };
  if (code === "timeout") return { error: "timeout" };
  if (code === "busy") return { error: "busy" };
  if (code === "rate_limited") return { error: "rate_limited" };
  if (code === "http_error" && e && e.httpStatus === 429) return { error: "rate_limited" };
  if (code === "http_error" || code === "unsupported_host" || code === "unsafe_url" ||
    code === "redirect_rejected" || code === "too_large" || code === "bad_json") {
    return { error: "unavailable" };
  }
  return { error: "network" };
}

function pc4WeatherGeoUrl(query) {
  return PC4_WEATHER_GEO_URL + encodeURIComponent(query) + "&count=" + PC4_WEATHER_CANDIDATES_MAX + "&language=zh&format=json";
}

function pc4WeatherForecastUrl(lat, lon) {
  return PC4_WEATHER_FORECAST_URL + encodeURIComponent(Number(lat.toFixed(4))) +
    "&longitude=" + encodeURIComponent(Number(lon.toFixed(4))) + PC4_WEATHER_FORECAST_QUERY;
}

/* 缺省传输：petFetchBounded（03-fetch）。route 白名单在此传入，URL 一律由本服务按模板拼装。 */
function pc4WeatherDefaultHttps(url, opts) {
  return petFetchBounded(url, {
    route: opts && opts.route,
    limitBytes: PC4_WEATHER_LIMIT_BYTES,
    totalMs: PC4_WEATHER_TOTAL_MS,
    signal: opts && opts.signal,
  });
}

/* ---------- 服务实例 ---------- */

function pc4CreateWeatherService(deps) {
  const d = deps || {};
  const now = typeof d.now === "function" ? d.now : Date.now;
  const log = typeof d.log === "function" ? d.log : function () { };
  const httpsFetch = typeof d.https === "function" ? d.https : pc4WeatherDefaultHttps;
  const root = typeof d.root === "string" && d.root ? d.root : null;   // 保留：当前无落盘需求
  let persistCityFn = typeof d.persistCity === "function" ? d.persistCity : null;   // 城市落盘钩子（06 接线注入 store 特权写；可后置 setPersistCity）
  const setTimer = typeof d.setTimeout === "function" ? d.setTimeout : function (fn, ms) {
    const t = setTimeout(fn, ms);
    if (t && typeof t.unref === "function") t.unref();
    return t;
  };
  const clearTimer = typeof d.clearTimeout === "function" ? d.clearTimeout : function (t) { clearTimeout(t); };

  let seq = 0;
  let epoch = 0;                 // placeEpoch：select/清空/撤权 bump；快照带此戳，渲染端比对
  let authorized = false;        // 上一次收到的授权态（显式 false 触发撤权清理）
  let selected = null;           // {placeId,city,admin1,country,countryCode,label,latitude,longitude}
  let autoOn = false;            // 配置 refreshMode === "auto"
  let autoVisible = false;       // 应用可见（全窗隐藏/休眠时 false）
  let armed = false;             // 自动刷新武装（唯一 deadline 定时器的驱动条件）
  let timer = null;
  let dueAt = null;

  const geoCache = new Map();    // normQuery → { candidates(含坐标), at }，TTL 7d，LRU
  const weatherCache = new Map();// placeId|epoch → { snapshot, at }，LRU；新鲜度看 expiresAt
  const registry = new Map();    // placeId → 候选（本会话 search 结果，含坐标，私有）
  const backoff = new Map();     // "geo:<q>" | "wx:<placeId>" → { stage, until }
  const inflight = new Map();    // key → { promise, controller, epoch }

  /* ---------- 基础设施 ---------- */

  function cachePut(map, key, value, max) {
    map.set(key, value);
    while (map.size > max) {
      let oldest = null;
      map.forEach(function (v, k) { if (!oldest || v.at < oldest.v.at) oldest = { k: k, v: v }; });
      if (oldest) map.delete(oldest.k); else break;
    }
  }

  function abortAll() {
    inflight.forEach(function (t) { try { t.controller.abort(); } catch (e) { } });
    inflight.clear();
  }

  /* 全应用单飞：同 key 合并在途；任务捕获启动时代际（随 fn 第二参传入），旧代际回包在
   * 任务体内按代际丢弃。 */
  function runTask(key, fn) {
    const ex = inflight.get(key);
    if (ex) return ex.promise;
    if (inflight.size >= PC4_WEATHER_TASKS_MAX) throw pc4WeatherFail("busy", { detail: "global" });
    const controller = new AbortController();
    const taskEpoch = epoch;
    const task = { controller: controller, epoch: taskEpoch, promise: null };
    const p = Promise.resolve().then(function () { return fn(controller.signal, taskEpoch); }).then(
      function (v) { if (inflight.get(key) === task) inflight.delete(key); return v; },
      function (e) { if (inflight.get(key) === task) inflight.delete(key); throw e; }
    );
    task.promise = p;
    inflight.set(key, task);
    return p;
  }

  /* JSON 有界取回：注入 https 返回 {bytes}；体积上限双保险（petFetchBounded 流式断 + 本处
   * 复核，后者保证注入替身同样受 256KiB 约束）。 */
  function jsonFetch(url, route, signal) {
    return Promise.resolve().then(function () {
      return httpsFetch(url, { route: route, signal: signal });
    }).then(function (res) {
      const bytes = res && res.bytes;
      if (!bytes || typeof bytes.length !== "number") throw pc4WeatherFail("network", "no body");
      if (bytes.length > PC4_WEATHER_LIMIT_BYTES) throw pc4WeatherFail("too_large", "body");
      let obj;
      try { obj = JSON.parse(bytes.toString("utf8")); } catch (e) { throw pc4WeatherFail("bad_json", "env"); }
      return obj;
    });
  }

  /* ---------- 退避（按端点+placeId；60s/5m/15m/30m → cap 1h） ---------- */

  function backoffCheck(key) {
    const b = backoff.get(key);
    if (!b) return null;
    const n = now();
    if (n < b.until) return { retryAfterSec: Math.max(1, Math.ceil((b.until - n) / 1000)) };
    return null;
  }

  function backoffRecord(key) {
    const b = backoff.get(key) || { stage: 0, until: 0 };
    const step = b.stage < PC4_WEATHER_BACKOFF_STEPS_MS.length
      ? PC4_WEATHER_BACKOFF_STEPS_MS[b.stage]
      : PC4_WEATHER_BACKOFF_CAP_MS;
    b.stage = Math.min(b.stage + 1, PC4_WEATHER_BACKOFF_STEPS_MS.length);
    b.until = now() + step;
    backoff.set(key, b);
    return Math.round(step / 1000);
  }

  function backoffClear(key) { backoff.delete(key); }

  /* 网络类失败才晋级退避；cancelled / not_found / invalid / busy 不进。 */
  function backoffAdvanceOn(cls, key) {
    if (cls.error === "rate_limited" || cls.error === "timeout" ||
      cls.error === "network" || cls.error === "unavailable") {
      return backoffRecord(key);
    }
    return null;
  }

  /* ---------- 状态机 ---------- */

  function stopTimer() {
    if (timer) { try { clearTimer(timer); } catch (e) { } timer = null; }
  }

  function stopAuto() {
    armed = false;
    autoOn = false;
    autoVisible = false;
    dueAt = null;
    stopTimer();
  }

  function revoke() {
    epoch++;
    stopAuto();
    selected = null;
    abortAll();
    geoCache.clear();
    weatherCache.clear();
    registry.clear();
    backoff.clear();
    log("pc4 weather: consent revoked, epoch", epoch);
  }

  /* 城市落盘钩子（特权通道由 06 接线注入 store.setWeatherCity）：selected 含坐标，渲染端 view
   * 永不含（D4）。钩子缺席（隔离测试/未接线）静默跳过；异步失败只记日志，不参与回执语义。 */
  function persistCitySafe(cityOrNull) {
    if (typeof persistCityFn !== "function") return;
    try {
      const r = persistCityFn(cityOrNull);
      if (r && typeof r.catch === "function") r.catch(function (e) { log("pc4 weather: persist city failed:", e && e.message); });
    } catch (e) { log("pc4 weather: persist city failed:", e && e.message); }
  }

  /* selected → V2 doc 城市对象（schema 恰 6 键：placeId/city/admin1/countryCode/latitude/longitude）。 */
  function pc4WeatherCityDoc() {
    return selected ? {
      placeId: selected.placeId, city: selected.city, admin1: selected.admin1,
      countryCode: selected.countryCode, latitude: selected.latitude, longitude: selected.longitude,
    } : null;
  }

  function clearCity() {
    epoch++;
    stopAuto();
    selected = null;
    abortAll();
    geoCache.clear();
    weatherCache.clear();
    registry.clear();
    backoff.clear();
    log("pc4 weather: city cleared, epoch", epoch);
  }

  /* 授权位（R1-1 修复）：显式 consent === false 触发清理并复位 authorized（撤权后能力位归零，
   * 旧实现只清数据不清位 → 撤权后缺省请求仍可联网，D4「req.consent !== true 一律零网络」被绕过）。
   * 各 action 的网络门一律按「当次 req.consent === true」判定（见 613/659/668/712 四门）。 */
  function syncAuth(req) {
    if (req.consent === false) {
      if (authorized) revoke();
      authorized = false;
    } else if (req.consent === true) {
      authorized = true;
    }
  }

  /* 自动刷新武装条件（D4）：城市已选 + consent + auto + 应用可见。 */
  function rearm() {
    stopTimer();
    armed = !!(authorized && selected && autoOn && autoVisible);
    if (!armed) { dueAt = null; return; }
    const n = now();
    const hit = weatherCache.get(selected.placeId + "|" + epoch);
    let due;
    if (hit && n < hit.snapshot.expiresAt) due = hit.snapshot.expiresAt;
    else {
      const bo = backoff.get("wx:" + selected.placeId);
      if (bo && bo.until > n) due = bo.until;
      else due = n + PC4_WEATHER_AUTO_FIRST_MS;
    }
    dueAt = due;
    timer = setTimer(function () {
      timer = null;
      autoPass();
    }, Math.max(0, due - n));
  }

  function autoPass() {
    if (!armed || !authorized || !selected) return;
    serveOrFetch(null).then(function () { rearm(); }, function () { rearm(); });
  }

  /* ---------- 结果形状 ---------- */

  function snapshotOut(raw) {
    const out = Object.assign({}, raw);
    out.stale = !(now() < raw.expiresAt);   // 过期 =「历史天气/已过期」语义，保留展示
    return out;
  }

  function okSnapshot(reqId, raw, cached) {
    return {
      ok: true,
      protocol: PC4_WEATHER_PROTOCOL,
      requestId: reqId || null,
      snapshot: snapshotOut(raw),
      cached: cached === true,
      placeEpoch: epoch,
      attribution: PC4_WEATHER_ATTRIBUTION,
    };
  }

  function errResult(reqId, code, retryAfterSec, fallbackSnap) {
    const r = {
      ok: false,
      error: code,
      requestId: reqId || null,
      placeEpoch: epoch,
      attribution: PC4_WEATHER_ATTRIBUTION,
      snapshot: fallbackSnap || null,
    };
    if (retryAfterSec != null) r.retryAfterSec = retryAfterSec;
    return r;
  }

  /* ---------- 读取与拉取（weather-get / manual refresh / 自动刷新共用） ---------- */

  /* 新鲜缓存直出（零网络）→ 退避期内拒绝（附过期旧快照）→ 单飞拉取（旧代际丢弃）。 */
  function serveOrFetch(reqId) {
    const sel = selected;
    if (!sel) {
      return Promise.resolve({
        ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
        snapshot: null, reason: "no_place", placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
      });
    }
    const n = now();
    const ck = sel.placeId + "|" + epoch;
    const hit = weatherCache.get(ck);
    if (hit && n < hit.snapshot.expiresAt) return Promise.resolve(okSnapshot(reqId, hit.snapshot, true));
    const fallback = hit ? snapshotOut(hit.snapshot) : null;
    const boKey = "wx:" + sel.placeId;
    const bo = backoffCheck(boKey);
    if (bo) return Promise.resolve(errResult(reqId, "backoff", bo.retryAfterSec, fallback));
    const taskKey = "wx:" + ck;
    return runTask(taskKey, function (signal, taskEpoch) {
      return jsonFetch(pc4WeatherForecastUrl(sel.latitude, sel.longitude), PC4_WEATHER_FORECAST_ROUTE, signal)
        .then(function (json) {
          if (epoch !== taskEpoch) throw pc4WeatherFail("cancelled", "stale epoch");
          const snap = pc4WeatherSnapshotFromForecast(json, sel, taskEpoch, now());
          if (!snap) throw pc4WeatherFail("unavailable", { detail: "forecast" });
          cachePut(weatherCache, ck, { snapshot: snap, at: now() }, PC4_WEATHER_WX_CACHE_MAX);
          backoffClear(boKey);
          return snap;
        });
    }).then(function (snap) {
      return okSnapshot(reqId, snap, false);
    }, function (e) {
      const cls = pc4WeatherClassify(e);
      const retry = backoffAdvanceOn(cls, boKey);
      return errResult(reqId, cls.error, retry, fallback);
    });
  }

  /* ---------- 地名搜索 ---------- */

  function registerCandidates(cands) {
    for (let i = 0; i < cands.length; i++) registry.set(cands[i].placeId, cands[i]);
    while (registry.size > PC4_WEATHER_REGISTRY_MAX) {
      let oldest = null;
      registry.forEach(function (v, k) { if (!oldest || v.at < oldest.at) oldest = { k: k, at: v.at }; });
      if (oldest) registry.delete(oldest.k); else break;
    }
  }

  function doSearch(reqId, query) {
    const norm = pc4WeatherNormCity(query);
    const geoKey = "geo:" + norm;
    const hit = geoCache.get(norm);
    if (hit && now() - hit.at <= PC4_WEATHER_GEO_TTL_MS) {
      registerCandidates(hit.candidates);
      return Promise.resolve({
        ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
        query: query, candidates: hit.candidates.map(pc4WeatherCandidateView),
        cached: true, placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
      });
    }
    const bo = backoffCheck(geoKey);
    if (bo) return Promise.resolve(errResult(reqId, "backoff", bo.retryAfterSec, null));
    return runTask(geoKey, function (signal, taskEpoch) {
      return jsonFetch(pc4WeatherGeoUrl(norm), PC4_WEATHER_GEO_ROUTE, signal)
        .then(function (json) {
          if (epoch !== taskEpoch) throw pc4WeatherFail("cancelled", "stale epoch");
          const cands = pc4WeatherCandidatesFromGeo(json);
          if (!cands.length) throw pc4WeatherFail("not_found", { detail: "geocode" });
          const at = now();
          for (let i = 0; i < cands.length; i++) cands[i].at = at;
          cachePut(geoCache, norm, { candidates: cands, at: at }, PC4_WEATHER_GEO_CACHE_MAX);
          registerCandidates(cands);
          backoffClear(geoKey);
          return cands;
        });
    }).then(function (cands) {
      return {
        ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
        query: query, candidates: cands.map(pc4WeatherCandidateView),
        cached: false, placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
      };
    }, function (e) {
      if (e && e.code === "not_found") return errResult(reqId, "not_found", null, null);
      const cls = pc4WeatherClassify(e);
      const retry = backoffAdvanceOn(cls, geoKey);
      return errResult(reqId, cls.error, retry, null);
    });
  }

  /* ---------- 地点采用与恢复 ---------- */

  function adoptPlace(c) {
    selected = {
      placeId: c.placeId,
      city: c.name,
      admin1: c.admin1,
      country: c.country,
      countryCode: c.countryCode,
      label: c.label,
      latitude: c.latitude,
      longitude: c.longitude,
    };
  }

  /* req.city 是 V2 store rendererView 的 environment.weather.city（坐标已被 pc4SanitizeForRenderer
   * 剥除）：{placeId, city, admin1, countryCode} | null。形状非法按无城市处理（零网络）。
   * 注册表命中（本会话搜过且同名）→ 直接恢复；否则返回待认领标记，由调用方重新 search 后按
   * placeId 精确认领（认领不到即失败，绝不按城市名偷换同名地点）。 */
  function restoreFromCity(cityObj) {
    if (!cityObj || typeof cityObj !== "object" || Array.isArray(cityObj)) return null;
    if (typeof cityObj.placeId !== "string" || !cityObj.placeId) return null;
    if (typeof cityObj.city !== "string" || !cityObj.city) return null;
    if (cityObj.admin1 != null && typeof cityObj.admin1 !== "string") return null;
    if (typeof cityObj.countryCode !== "string" || !/^[A-Z]{2}$/.test(cityObj.countryCode)) return null;
    const known = registry.get(cityObj.placeId);
    if (known && pc4WeatherNormCity(known.name) === pc4WeatherNormCity(cityObj.city)) return known;
    return { pending: cityObj };
  }

  function claimPending(pending) {
    const known = registry.get(pending.placeId);
    if (known && pc4WeatherNormCity(known.name) === pc4WeatherNormCity(pending.city)) return known;
    return null;
  }

  /* ---------- 动作 ---------- */

  function actionGet(reqId, req) {
    syncAuth(req);
    if (req.consent !== true) {   // R1-1：授权门按当次请求判定（非「曾授权过」）
      return Promise.resolve({
        ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
        authorized: false, snapshot: null, placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
      });
    }
    const cityReq = req.city;
    /* store 明确回 city:null（用户已清空）：同步作废服务侧选择（bump 代际，渲染端据此丢弃
     * 旧城市视觉）；破坏性清理（清缓存/候选/定时器）仍只归 weather-select(null)。 */
    if ("city" in req && cityReq === null && selected) {
      epoch++;
      selected = null;
      abortAll();
    }
    const needRestore = !selected || (cityReq && typeof cityReq === "object" && !Array.isArray(cityReq) &&
      typeof cityReq.placeId === "string" && cityReq.placeId !== selected.placeId);
    if (needRestore) {
      const rest = restoreFromCity(cityReq);
      if (!rest) {
        return Promise.resolve({
          ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
          authorized: true, snapshot: null, reason: "no_place",
          placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
        });
      }
      if (rest.pending) {
        /* 冷恢复 / 身份切换：按 placeId 重新 search 认领（带授权+已选城市的显式读取路径；
         * 缓存/退避/单飞全程生效）。认领不到 → place_gone，绝不按城市名换地点。 */
        return doSearch(reqId, rest.pending.city).then(function (res) {
          if (!res.ok) return res;
          const picked = claimPending(rest.pending);
          if (!picked) return errResult(reqId, "place_gone", null, null);
          if (selected && picked.placeId !== selected.placeId) epoch++;   // 换了地点=新代际
          adoptPlace(picked);
          persistCitySafe(pc4WeatherCityDoc());   // 冷恢复认领成功：坐标补落盘（迁移/首建后首次）
          return serveOrFetch(reqId);
        });
      }
      if (selected && rest.placeId !== selected.placeId) epoch++;
      adoptPlace(rest);
    }
    return serveOrFetch(reqId);
  }

  function actionSearch(reqId, req) {
    syncAuth(req);
    if (req.consent !== true) return Promise.resolve(errResult(reqId, "consent_required", null, null));
    if (typeof req.query !== "string") return Promise.resolve(errResult(reqId, "invalid", null, null));
    const q = req.query.trim();
    if (!q || Array.from(q).length > PC4_WEATHER_QUERY_MAX_CP) return Promise.resolve(errResult(reqId, "invalid", null, null));
    return doSearch(reqId, q);
  }

  function actionSelect(reqId, req) {
    syncAuth(req);
    if (req.consent !== true) return Promise.resolve(errResult(reqId, "consent_required", null, null));
    if (req.placeId === null) {
      clearCity();
      persistCitySafe(null);   // 清空城市真实写 null（V2 doc 同步）
      return Promise.resolve({
        ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
        cleared: true, snapshot: null, placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
      });
    }
    if (typeof req.placeId !== "string" || !registry.has(req.placeId)) {
      return Promise.resolve(errResult(reqId, "unknown_place", null, null));
    }
    const c = registry.get(req.placeId);
    epoch++;                       // 选择变更：先 bump 代际，旧在途/旧快照全部作废
    stopTimer();
    armed = false;
    dueAt = null;
    selected = null;
    abortAll();
    backoffClear("wx:" + c.placeId);   // 显式用户选择覆盖既有退避（下次失败从 60s 重新晋级）
    adoptPlace(c);
    persistCitySafe(pc4WeatherCityDoc());   // 选择落盘（含坐标，主进程私有）
    log("pc4 weather: selected", c.placeId, "epoch", epoch);
    return serveOrFetch(reqId).then(function (res) {
      rearm();                     // 若此前 auto+visible 仍成立，按新城市重排下次刷新
      return res;
    }, function (e) {
      rearm();
      throw e;
    });
  }

  function actionRefresh(reqId, req) {
    syncAuth(req);
    if (req.mode === "auto") {
      if (req.consent !== true) {
        autoOn = false;
        stopAuto();
        return Promise.resolve(errResult(reqId, "consent_required", null, null));
      }
      autoOn = req.auto === true;
      autoVisible = req.visible === true;
      rearm();
      return Promise.resolve({
        ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
        armed: armed, nextRefreshAt: armed ? dueAt : null,
        placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
      });
    }
    if (req.consent !== true) return Promise.resolve(errResult(reqId, "consent_required", null, null));
    if (!selected) return Promise.resolve(errResult(reqId, "no_place", null, null));
    return serveOrFetch(reqId);
  }

  function actionCancel(reqId, req) {
    /* R2-04：weather-cancel 同接撤权链——req.consent 显式 false 与四读动作一样走 syncAuth
     * （revoke 清数据并复位授权位），不只在途中止；consent 缺席/true 不动授权态。 */
    syncAuth(req);
    let n = 0;
    inflight.forEach(function () { n++; });
    abortAll();
    return Promise.resolve({
      ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
      cancelled: n > 0, placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
    });
  }

  function handle(action, req, wc) {
    const r = req && typeof req === "object" && !Array.isArray(req) ? req : {};
    const reqId = typeof r.requestId === "string" ? r.requestId : null;
    const allowed = PC4_WEATHER_REQ_KEYS[action];
    return Promise.resolve().then(function () {
      if (!allowed) {
        return { ok: false, error: "unsupported", requestId: reqId || null, attribution: PC4_WEATHER_ATTRIBUTION };
      }
      const keys = Object.keys(r);
      for (let i = 0; i < keys.length; i++) {
        if (allowed.indexOf(keys[i]) < 0) return errResult(reqId, "invalid", null, null);
      }
      if (action === "weather-get") return actionGet(reqId, r);
      if (action === "weather-search") return actionSearch(reqId, r);
      if (action === "weather-select") return actionSelect(reqId, r);
      if (action === "weather-refresh") return actionRefresh(reqId, r);
      return actionCancel(reqId, r);
    }).catch(function (e) {
      /* 兜底：同步抛出的 petErr（如全局任务上限 busy）按归类落码，不让异常冒泡成 unhandled。 */
      const cls = pc4WeatherClassify(e);
      return errResult(reqId, cls.error, null, null);
    });
  }

  function dispose() {
    stopAuto();
    authorized = false;
    selected = null;
    epoch = 0;
    abortAll();
    geoCache.clear();
    weatherCache.clear();
    registry.clear();
    backoff.clear();
  }

  return {
    handle: handle,
    dispose: dispose,
    caps: function () { return { supported: true, protocol: PC4_WEATHER_PROTOCOL }; },
    /* 城市落盘钩子注入（06 接线：store.setWeatherCity 特权写；传 null/非函数即摘除）。 */
    setPersistCity: function (fn) { persistCityFn = typeof fn === "function" ? fn : null; },
    attribution: PC4_WEATHER_ATTRIBUTION,
    fxCategory: pc4WeatherFxCategory,
    epoch: function () { return epoch; },
    /* 诊断视图：坐标永不出服务。 */
    selected: function () {
      return selected
        ? { placeId: selected.placeId, city: selected.city, admin1: selected.admin1, countryCode: selected.countryCode, label: selected.label }
        : null;
    },
  };
}

/* ---------- 测试/诊断内部件导出 ---------- */

const PC4_WEATHER_INTERNALS = {
  PROTOCOL: PC4_WEATHER_PROTOCOL,
  REQ_KEYS: PC4_WEATHER_REQ_KEYS,
  ACTIONS: PC4_WEATHER_ACTIONS,
  GEO_ROUTE: PC4_WEATHER_GEO_ROUTE,
  FORECAST_ROUTE: PC4_WEATHER_FORECAST_ROUTE,
  GEO_URL: PC4_WEATHER_GEO_URL,
  FORECAST_URL: PC4_WEATHER_FORECAST_URL,
  FORECAST_QUERY: PC4_WEATHER_FORECAST_QUERY,
  LIMIT_BYTES: PC4_WEATHER_LIMIT_BYTES,
  TOTAL_MS: PC4_WEATHER_TOTAL_MS,
  SNAP_TTL_MS: PC4_WEATHER_SNAP_TTL_MS,
  GEO_TTL_MS: PC4_WEATHER_GEO_TTL_MS,
  BACKOFF_STEPS_MS: PC4_WEATHER_BACKOFF_STEPS_MS,
  BACKOFF_CAP_MS: PC4_WEATHER_BACKOFF_CAP_MS,
  CANDIDATES_MAX: PC4_WEATHER_CANDIDATES_MAX,
  FX_CLASSES: PC4_WEATHER_FX_CLASSES,
  normCity: pc4WeatherNormCity,
  placeLabel: pc4WeatherPlaceLabel,
  candidatesFromGeo: pc4WeatherCandidatesFromGeo,
  candidateView: pc4WeatherCandidateView,
  snapshotFromForecast: pc4WeatherSnapshotFromForecast,
  classify: pc4WeatherClassify,
  fxCategory: pc4WeatherFxCategory,
  geoUrl: pc4WeatherGeoUrl,
  forecastUrl: pc4WeatherForecastUrl,
  defaultHttps: pc4WeatherDefaultHttps,
};

/* 应用级单例：创建期零副作用（无定时器/无网络/无文件 I/O）；coordinator 以 typeof 探测后
 * 按 action 委托（P1 冻结接缝）。 */
var pc4WeatherService = pc4CreateWeatherService({});
