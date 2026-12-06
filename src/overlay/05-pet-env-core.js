/* ---------------------------------------------------------------------------
 * ZCode Pet 4.0 Beta · 环境纯逻辑（D4 specs/04-weather-environment.md，PC4 Beta 重建）
 * 顶层零副作用：只允许 var/function 声明与纯数据。跨分片引用只在调用时解析。
 *
 * 与 V1（specs/smart-pet-env-chat.md）的差异：IP 定位视图/字段全部删除（渲染端不再解析
 * Open-Meteo forecast/geocode 原始响应——归一化唯一归主进程 12-env-service，本文件只做
 * 「服务快照 → 展示/判定」的纯函数）；新增 placeEpoch 比对、快照新鲜度（now<expiresAt 且
 * 非 stale 才算 fresh；过期是「历史天气/已过期」语义标志）、七类 FX 只读映射表（逐字镜像
 * contracts/semantic-registry.json 的 weatherPriority，与主进程 PC4_WEATHER_FX_CLASSES
 * 同表）、effectScope 资格纯函数与工作降档判定（busy→低强度档）及冻结渲染预算常量。
 * WMO 码表 zh/en 文案沿用 V1 自行撰写版本；图标用纯文本字符（无内联 SVG，不进 ZU_ICONS）。
 * ------------------------------------------------------------------------- */

/* 28 个已知 WMO 码 → {zh, en, glyph}；表外码显示「未知天气」。glyph 是纯文本字符。 */
var ZU_PET_ENV_WMO = {
  0: { zh: "晴", en: "Clear", glyph: "☀" },
  1: { zh: "基本晴", en: "Mainly clear", glyph: "🌤" },
  2: { zh: "多云", en: "Partly cloudy", glyph: "⛅" },
  3: { zh: "阴", en: "Overcast", glyph: "☁" },
  45: { zh: "雾", en: "Fog", glyph: "🌫" },
  48: { zh: "雾凇", en: "Rime fog", glyph: "🌫" },
  51: { zh: "小毛毛雨", en: "Light drizzle", glyph: "🌦" },
  53: { zh: "毛毛雨", en: "Drizzle", glyph: "🌦" },
  55: { zh: "大毛毛雨", en: "Dense drizzle", glyph: "🌧" },
  56: { zh: "冻毛毛雨", en: "Freezing drizzle", glyph: "🌧" },
  57: { zh: "强冻毛毛雨", en: "Dense freezing drizzle", glyph: "🌧" },
  61: { zh: "小雨", en: "Light rain", glyph: "🌦" },
  63: { zh: "中雨", en: "Rain", glyph: "🌧" },
  65: { zh: "大雨", en: "Heavy rain", glyph: "🌧" },
  66: { zh: "冻雨", en: "Freezing rain", glyph: "🌧" },
  67: { zh: "强冻雨", en: "Heavy freezing rain", glyph: "🌧" },
  71: { zh: "小雪", en: "Light snow", glyph: "🌨" },
  73: { zh: "中雪", en: "Snow", glyph: "🌨" },
  75: { zh: "大雪", en: "Heavy snow", glyph: "❄" },
  77: { zh: "雪粒", en: "Snow grains", glyph: "🌨" },
  80: { zh: "小阵雨", en: "Light showers", glyph: "🌦" },
  81: { zh: "阵雨", en: "Showers", glyph: "🌧" },
  82: { zh: "强阵雨", en: "Violent showers", glyph: "⛈" },
  85: { zh: "小阵雪", en: "Snow showers", glyph: "🌨" },
  86: { zh: "强阵雪", en: "Heavy snow showers", glyph: "❄" },
  95: { zh: "雷阵雨", en: "Thunderstorm", glyph: "⛈" },
  96: { zh: "雷阵雨伴冰雹", en: "Thunderstorm with hail", glyph: "⛈" },
  99: { zh: "强雷阵雨伴冰雹", en: "Severe thunderstorm with hail", glyph: "⛈" }
};

/* 七类 FX 只读映射（contracts/semantic-registry.json weatherPriority 逐字镜像；数组顺序=
 * 优先级。heat/wind 无高优先级：仅当前面各类都不命中且字段为有效有限数时才判定；
 * 其余代码与缺值一律 → null 氛围类，不推断、null 不转 0）。 */
var ZU_PC4_WEATHER_FX = [
  { id: "thunder", codes: [95, 96, 99] },
  { id: "snow", codes: [71, 73, 75, 77, 85, 86] },
  { id: "rain", codes: [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82] },
  { id: "frost", codes: [48] },
  { id: "fog", codes: [45] },
  { id: "heat", codes: [], minTempC: 35 },
  { id: "wind", codes: [], minWindKph: 40 }
];

/* 冻结渲染预算（CONTRACT_LOCK §6）：帧率空闲 30fps/工作 15fps；粒子 local≤24/window≤64、
 * 工作≤1/3；DPR≤2、backing pixels≤2M；连续长帧降静态、稳定 30s 迟滞恢复（防振荡）。 */
var ZU_PC4_ENV_BUDGET = {
  fpsIdle: 30,
  fpsWork: 15,
  particlesLocal: 24,
  particlesWindow: 64,
  workScale: 1 / 3,
  dprMax: 2,
  backingPixelsMax: 2000000,
  longFrameMs: 50,
  longFrameStreak: 3,
  staticRecoverMs: 30000
};

function zuPetEnvWmoInfo(code, lang) {
  var hit = typeof code === "number" && Object.prototype.hasOwnProperty.call(ZU_PET_ENV_WMO, code) ? ZU_PET_ENV_WMO[code] : null;
  if (!hit) return { zh: "未知天气", en: "Unknown", glyph: "☁" };
  return { zh: hit.zh, en: hit.en, glyph: hit.glyph };
}

function zuPetEnvNumIn(v, lo, hi) {
  if (typeof v !== "number" || !isFinite(v) || v < lo || v > hi) return null;
  return v;
}

/* 七类判定：weatherCode 须为 0..99 整数；heat 温度/体感、wind 风速只在字段为有效有限数时
 * 判定（≥minC / ≥minKph）。顺序即优先级；无命中返回 null（不推断氛围类）。 */
function zuPetEnvFxCategory(view) {
  if (!view || typeof view !== "object") return null;
  var code = typeof view.weatherCode === "number" && Number.isInteger(view.weatherCode) &&
    view.weatherCode >= 0 && view.weatherCode <= 99 ? view.weatherCode : null;
  for (var i = 0; i < ZU_PC4_WEATHER_FX.length; i++) {
    var c = ZU_PC4_WEATHER_FX[i];
    if (c.codes.length) {
      if (code !== null && c.codes.indexOf(code) >= 0) return c.id;
    } else if (c.id === "heat") {
      var t = typeof view.temperatureC === "number" && isFinite(view.temperatureC) ? view.temperatureC : null;
      var a = typeof view.apparentC === "number" && isFinite(view.apparentC) ? view.apparentC : null;
      if ((t !== null && t >= c.minTempC) || (a !== null && a >= c.minTempC)) return c.id;
    } else if (c.id === "wind") {
      var w = typeof view.windKph === "number" && isFinite(view.windKph) ? view.windKph : null;
      if (w !== null && w >= c.minWindKph) return c.id;
    }
  }
  return null;
}

/* 快照新鲜度：形状合法 + now < expiresAt + stale !== true 才算 fresh。
 * fresh = "fresh"；形状/时间非法 = "invalid"；过期 = "expired"（历史天气语义，仍可展示）。 */
function zuPetEnvFreshness(view, nowMs) {
  if (!view || typeof view !== "object" || Array.isArray(view)) return "invalid";
  if (typeof view.expiresAt !== "number" || !isFinite(view.expiresAt) || view.expiresAt <= 0) return "invalid";
  if (typeof nowMs !== "number" || !isFinite(nowMs)) return "invalid";
  if (view.stale === true) return "expired";
  return nowMs < view.expiresAt ? "fresh" : "expired";
}

function zuPetEnvIsFresh(view, nowMs) {
  return zuPetEnvFreshness(view, nowMs) === "fresh";
}

/* placeEpoch 比对：视图代际与当前配置代际一致才算当前城市（旧的=别的城市，整体不展示）。 */
function zuPetEnvEpochMatches(view, placeEpoch) {
  return !!(view && typeof view === "object" &&
    typeof view.placeEpoch === "number" && isFinite(view.placeEpoch) &&
    typeof placeEpoch === "number" && isFinite(placeEpoch) &&
    view.placeEpoch === placeEpoch);
}

/* effectScope 渲染资格（纯函数）：scope 只有 "local"|"window" 允许天气层；"off"（或其他值）
 * 拒绝。且要求代际一致 + 快照新鲜——过期快照不驱动特效（历史天气只进卡片文案）。 */
function zuPetEnvScopeAllows(scope, view, nowMs, placeEpoch) {
  if (scope !== "local" && scope !== "window") return false;
  if (!zuPetEnvEpochMatches(view, placeEpoch)) return false;
  return zuPetEnvIsFresh(view, nowMs);
}

/* 工作降档：busy → "work"（低强度档：15fps、粒子 ≤1/3），否则 "idle"。 */
function zuPetEnvWorkTier(busy) {
  return busy === true ? "work" : "idle";
}

/* 城市名归一（与主进程 pc4WeatherNormCity 同规则）：小写、去空白、去一个「市/县/区/旗」
 * 后缀（去后不足 2 码点保留原名）。只作显示归一，不作地点身份（身份=placeId）。 */
function zuPetEnvNormCity(s) {
  var t = String(s || "").trim().toLowerCase().replace(/\s+/g, "");
  var stripped = t.replace(/(市|县|区|旗)$/, "");
  if (stripped.length >= 2) t = stripped;
  return t;
}

/* 对服务端送来的快照做防御性再校验并重建白名单对象（多余字段——含 latitude/longitude——
 * 一律丢弃；形状不对/越界 → 对应字段置 null；null/undefined 不转 0）。 */
function zuPetEnvValidateView(view, nowMs) {
  if (!view || typeof view !== "object" || Array.isArray(view)) return null;
  var num = function (v, lo, hi) {
    return typeof v === "number" && isFinite(v) && v >= lo && v <= hi ? v : null;
  };
  return {
    placeId: typeof view.placeId === "string" && view.placeId ? view.placeId : null,
    label: typeof view.label === "string" && view.label ? view.label : null,
    city: typeof view.city === "string" && view.city ? view.city : null,
    admin1: typeof view.admin1 === "string" && view.admin1 ? view.admin1 : null,
    country: typeof view.country === "string" && view.country ? view.country : null,
    countryCode: typeof view.countryCode === "string" && /^[A-Z]{2}$/.test(view.countryCode) ? view.countryCode : null,
    weatherCode: num(view.weatherCode, 0, 99) !== null && typeof view.weatherCode === "number" && Number.isInteger(view.weatherCode) ? view.weatherCode : null,
    temperatureC: num(view.temperatureC, -90, 60),
    apparentC: num(view.apparentC, -90, 60),
    humidityPercent: num(view.humidityPercent, 0, 100),
    windKph: num(view.windKph, 0, 500),
    observedAt: typeof view.observedAt === "string" && view.observedAt && !isNaN(Date.parse(view.observedAt)) ? view.observedAt : null,
    fetchedAt: typeof view.fetchedAt === "number" && isFinite(view.fetchedAt) && view.fetchedAt > 0 ? view.fetchedAt : 0,
    expiresAt: typeof view.expiresAt === "number" && isFinite(view.expiresAt) && view.expiresAt > 0 ? view.expiresAt : 0,
    stale: view.stale === true,
    timezone: typeof view.timezone === "string" && view.timezone ? view.timezone : null,
    placeEpoch: typeof view.placeEpoch === "number" && isFinite(view.placeEpoch) ? view.placeEpoch : null
  };
}

/* 本地晴雨建议：只描述当下，不预测未来。返回最多 2 条（lang="en" 取英文）。 */
function zuPetEnvAdvice(view, lang) {
  var en = lang === "en";
  var out = [];
  if (!view || typeof view !== "object") return out;
  var code = typeof view.weatherCode === "number" ? view.weatherCode : null;
  if (code !== null) {
    if ((code >= 51 && code <= 57) || (code >= 61 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) {
      out.push(en ? "Rain right now — take an umbrella." : "现在有雨，出门带伞。");
    } else if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
      out.push(en ? "Snow right now — keep warm." : "现在有雪，注意保暖。");
    } else if (code === 45 || code === 48) {
      out.push(en ? "Fog right now — take care on the way." : "现在有雾，出行注意视线。");
    }
  }
  var t = typeof view.temperatureC === "number" ? view.temperatureC : null;
  if (t !== null && t <= 0) out.push(en ? "Below freezing — dress warm." : "气温在冰点以下，注意保暖。");
  if (t !== null && t >= 35) out.push(en ? "Hot out — stay hydrated." : "天气炎热，注意补水防暑。");
  var w = typeof view.windKph === "number" ? view.windKph : null;
  if (w !== null && w >= 30 && out.length < 2) out.push(en ? "Windy right now." : "现在风比较大。");
  if (!out.length) out.push(en ? "Weather looks calm right now." : "眼下天气平稳。");
  return out.slice(0, 2);
}

/* 状态文案（UI 状态行；en 取英文）。 */
function zuPetEnvStatusText(state, lang) {
  var en = lang === "en";
  var M = {
    idle: ["未查询。选择城市并授权后才会联网查询天气。", "Not queried yet. Weather is queried only after you pick a city and consent."],
    loading: ["查询中…", "Querying…"],
    consent: ["需要先勾选同意才会联网查询。", "Consent is required before any network query."],
    no_city: ["请先填写城市名。", "Enter a city first."],
    no_place: ["请先选择一个城市。", "Pick a city first."],
    unknown_place: ["该候选已失效，请重新搜索选择。", "That candidate is stale — search again."],
    place_gone: ["之前选的地点已不在候选里，请重新搜索选择。", "The chosen place is no longer listed — search again."],
    backoff: ["查询太频繁，稍后再试。", "Too frequent — try again shortly."],
    not_found: ["本次未查到。", "Nothing found this time."],
    ambiguous: ["有多个同名地点，请选择一个候选。", "Multiple places share this name — pick a candidate."],
    busy: ["查询太频繁，稍后再试。", "Too frequent — try again shortly."],
    rate_limited: ["被限流了，稍后再试。", "Rate limited — try again later."],
    timeout: ["查询超时，本次未查到。", "Timed out — nothing found this time."],
    network: ["网络不可用，本次未查到。", "Network unavailable — nothing found this time."],
    unavailable: ["天气服务暂时不可用，本次未查到。", "Weather service unavailable — nothing found this time."],
    cancelled: ["已取消。", "Cancelled."],
    stale: ["显示的是历史天气（已过期）。", "Showing the last result (expired)."],
    ok: ["已更新。", "Updated."]
  };
  var hit = M[state] || M.idle;
  return en ? hit[1] : hit[0];
}

/* 天气卡文本（气泡/卡片用；缺失项显示「未知」；en 取英文；过期标注；署名恒附加——
 * 该行与 05-pet-env-ui 的去重过滤共用同一字符串，勿改写措辞）。 */
function zuPetEnvCardLines(view, lang) {
  var en = lang === "en";
  if (!view || typeof view !== "object") return [en ? "Weather: nothing found this time." : "天气：本次未查到。"];
  var unknown = en ? "unknown" : "未知";
  var title = view.city || (en ? "Weather" : "天气");
  if (view.admin1 && view.admin1 !== view.city) title += " · " + view.admin1;
  if (view.country) title += " · " + view.country;
  var wmo = zuPetEnvWmoInfo(view.weatherCode, lang);
  var lines = [wmo.glyph + " " + title + " — " + (view.weatherCode !== null && view.weatherCode !== undefined ? (en ? wmo.en : wmo.zh) : unknown)];
  lines.push((en ? "Temp " : "气温 ") + (view.temperatureC !== null && view.temperatureC !== undefined ? Math.round(view.temperatureC) + "°C" : unknown) +
    (en ? " · Feels " : " · 体感 ") + (view.apparentC !== null && view.apparentC !== undefined ? Math.round(view.apparentC) + "°C" : unknown) +
    (en ? " · Humidity " : " · 湿度 ") + (view.humidityPercent !== null && view.humidityPercent !== undefined ? Math.round(view.humidityPercent) + "%" : unknown) +
    (en ? " · Wind " : " · 风速 ") + (view.windKph !== null && view.windKph !== undefined ? Math.round(view.windKph) + "km/h" : unknown));
  var stamp = null;
  if (view.observedAt) {
    var d = new Date(view.observedAt);
    if (!isNaN(d.getTime())) {
      var p2 = function (n) { return n < 10 ? "0" + n : "" + n; };
      stamp = p2(d.getHours()) + ":" + p2(d.getMinutes());
    }
  }
  lines.push((en ? "Observed " : "观测 ") + (stamp || unknown) + (view.stale ? (en ? " (expired)" : "（已过期）") : ""));
  lines.push("Weather data by Open-Meteo.com (CC BY 4.0)");
  return lines;
}

/* 聊天上下文快照（渲染端镜像）：新鲜（now<expiresAt 且非 stale）才给；坐标永不进入。 */
function zuPetEnvChatContextFromView(view, nowMs) {
  if (!view || typeof view !== "object") return null;
  if (!zuPetEnvIsFresh(view, nowMs)) return null;
  var num = function (v) { return typeof v === "number" && isFinite(v) ? v : null; };
  var code = typeof view.weatherCode === "number" && Number.isInteger(view.weatherCode) &&
    view.weatherCode >= 0 && view.weatherCode <= 99 ? view.weatherCode : null;
  return {
    city: typeof view.city === "string" && view.city ? view.city : null,
    admin1: typeof view.admin1 === "string" && view.admin1 ? view.admin1 : null,
    countryCode: typeof view.countryCode === "string" && /^[A-Z]{2}$/.test(view.countryCode) ? view.countryCode : null,
    temperatureC: num(view.temperatureC),
    apparentC: num(view.apparentC),
    humidityPercent: num(view.humidityPercent),
    windKph: num(view.windKph),
    weatherCode: code,
    observedAt: typeof view.observedAt === "string" && view.observedAt && !isNaN(Date.parse(view.observedAt)) ? view.observedAt : null
  };
}
