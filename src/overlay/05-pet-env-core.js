/* ---------------------------------------------------------------------------
 * ZCode Pet 3.0 · 环境纯逻辑（specs/smart-pet-env-chat.md §5.1，F）
 * 顶层零副作用：只允许 var/function 声明与纯数据。跨分片引用只在调用时解析。
 * WMO 码表 zh/en 文案参考公开 WMO 4677 语义自行撰写（dsh wmo-code.ts 只作对齐核对，
 * MIT pin bea9f734，未逐条复制）；图标用纯文本字符（无内联 SVG，不进 ZU_ICONS）。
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

function zuPetEnvWmoInfo(code, lang) {
  var hit = typeof code === "number" && Object.prototype.hasOwnProperty.call(ZU_PET_ENV_WMO, code) ? ZU_PET_ENV_WMO[code] : null;
  if (!hit) return { zh: "未知天气", en: "Unknown", glyph: "☁" };
  return { zh: hit.zh, en: hit.en, glyph: hit.glyph };
}

function zuPetEnvNumIn(v, lo, hi) {
  if (typeof v !== "number" || !isFinite(v) || v < lo || v > hi) return null;
  return v;
}

/* Open-Meteo forecast 响应 → 视图（严格校验；缺字段=null，不用 0 冒充；整块缺失=null）。
 * place = {city, admin1, country, countryCode}；fetchedAt 毫秒。 */
function zuPetEnvViewFromOpenMeteo(json, place, fetchedAt) {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  var cur = json.current && typeof json.current === "object" && !Array.isArray(json.current) ? json.current : null;
  if (!cur) return null;
  var wc = typeof cur.weather_code === "number" && Number.isInteger(cur.weather_code) && cur.weather_code >= 0 && cur.weather_code <= 99 ? cur.weather_code : null;
  var oa = typeof cur.time === "string" && cur.time && !isNaN(Date.parse(cur.time)) ? cur.time : null;
  var p = place && typeof place === "object" && !Array.isArray(place) ? place : {};
  return {
    city: typeof p.city === "string" && p.city ? p.city : null,
    admin1: typeof p.admin1 === "string" && p.admin1 ? p.admin1 : null,
    country: typeof p.country === "string" && p.country ? p.country : null,
    countryCode: typeof p.countryCode === "string" && p.countryCode ? p.countryCode : null,
    temperatureC: zuPetEnvNumIn(cur.temperature_2m, -90, 60),
    apparentC: zuPetEnvNumIn(cur.apparent_temperature, -90, 60),
    humidityPercent: zuPetEnvNumIn(cur.relative_humidity_2m, 0, 100),
    windKph: zuPetEnvNumIn(cur.wind_speed_10m, 0, 500),
    weatherCode: wc,
    observedAt: oa,
    timezone: typeof json.timezone === "string" && json.timezone ? json.timezone : null,
    fetchedAt: typeof fetchedAt === "number" && isFinite(fetchedAt) ? fetchedAt : 0,
    stale: false
  };
}

/* 对服务端送来的视图做防御性再校验（形状不对/越界 → 对应字段置 null）。 */
function zuPetEnvValidateView(view, nowMs) {
  if (!view || typeof view !== "object" || Array.isArray(view)) return null;
  var v = {
    city: typeof view.city === "string" && view.city ? view.city : null,
    admin1: typeof view.admin1 === "string" && view.admin1 ? view.admin1 : null,
    country: typeof view.country === "string" && view.country ? view.country : null,
    countryCode: typeof view.countryCode === "string" && view.countryCode ? view.countryCode : null,
    temperatureC: zuPetEnvNumIn(view.temperatureC, -90, 60),
    apparentC: zuPetEnvNumIn(view.apparentC, -90, 60),
    humidityPercent: zuPetEnvNumIn(view.humidityPercent, 0, 100),
    windKph: zuPetEnvNumIn(view.windKph, 0, 500),
    weatherCode: typeof view.weatherCode === "number" && Number.isInteger(view.weatherCode) && view.weatherCode >= 0 && view.weatherCode <= 99 ? view.weatherCode : null,
    observedAt: typeof view.observedAt === "string" && view.observedAt && !isNaN(Date.parse(view.observedAt)) ? view.observedAt : null,
    timezone: typeof view.timezone === "string" && view.timezone ? view.timezone : null,
    fetchedAt: typeof view.fetchedAt === "number" && isFinite(view.fetchedAt) ? view.fetchedAt : 0,
    stale: view.stale === true
  };
  return v;
}

/* 城市名归一（与服务端同规则）：小写、去空白、去一个「市/县/区/旗」后缀（去后不足 2 码点保留原名）。 */
function zuPetEnvNormCity(s) {
  var t = String(s || "").trim().toLowerCase().replace(/\s+/g, "");
  var stripped = t.replace(/(市|县|区|旗)$/, "");
  if (stripped.length >= 2) t = stripped;
  return t;
}

function zuPetEnvCandidates(json) {
  var raw = json && typeof json === "object" && Array.isArray(json.results) ? json.results : [];
  var out = [];
  for (var i = 0; i < raw.length && out.length < 5; i++) {
    var r = raw[i];
    if (!r || typeof r !== "object") continue;
    var name = typeof r.name === "string" && r.name.trim() ? r.name.trim() : null;
    var lat = zuPetEnvNumIn(r.latitude, -90, 90);
    var lon = zuPetEnvNumIn(r.longitude, -180, 180);
    if (!name || lat === null || lon === null) continue;
    out.push({
      name: name,
      admin1: typeof r.admin1 === "string" && r.admin1 ? r.admin1 : null,
      country: typeof r.country === "string" ? r.country : null,
      countryCode: typeof r.country_code === "string" ? r.country_code.toUpperCase() : null,
      latitude: lat, longitude: lon
    });
  }
  return out;
}

/* 严格同名 + 国家匹配：恰一条命中返回该候选；否则 null（调用方显示 candidates，不盲取第一项）。 */
function zuPetEnvPickCandidate(cands, city, country) {
  var norm = zuPetEnvNormCity(city);
  var wantCountry = typeof country === "string" && country ? country.toUpperCase() : null;
  var hit = null, hits = 0;
  for (var i = 0; i < cands.length; i++) {
    var c = cands[i];
    if (zuPetEnvNormCity(c.name) !== norm) continue;
    if (wantCountry && c.countryCode !== wantCountry) continue;
    hit = c; hits++;
  }
  return hits === 1 ? hit : null;
}

/* 本地晴雨建议：只描述当下，不预测未来（规格 §2.4）。返回最多 2 条（lang="en" 取英文）。 */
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
    idle: ["未查询。首次使用请先阅读数据说明并选择定位方式。", "Not queried yet. Read the data notice and pick a location mode first."],
    loading: ["查询中…", "Querying…"],
    consent: ["需要先勾选同意才会联网查询。", "Consent is required before any network query."],
    no_city: ["请先填写城市名。", "Enter a city first."],
    not_found: ["本次未查到。", "Nothing found this time."],
    ambiguous: ["有多个同名地点，请选择一个候选。", "Multiple places share this name — pick a candidate."],
    busy: ["查询太频繁，稍后再试。", "Too frequent — try again shortly."],
    rate_limited: ["被限流了，稍后再试。", "Rate limited — try again later."],
    timeout: ["查询超时，本次未查到。", "Timed out — nothing found this time."],
    network: ["网络不可用，本次未查到。", "Network unavailable — nothing found this time."],
    unavailable: ["天气服务暂时不可用，本次未查到。", "Weather service unavailable — nothing found this time."],
    cancelled: ["已取消。", "Cancelled."],
    stale: ["显示的是上次结果（已过期）。", "Showing the last result (expired)."],
    ok: ["已更新。", "Updated."]
  };
  var hit = M[state] || M.idle;
  return en ? hit[1] : hit[0];
}

/* 天气卡文本（气泡/卡片用；缺失项显示「未知」；en 取英文；归因恒附加）。 */
function zuPetEnvCardLines(view, lang, source) {
  var en = lang === "en";
  if (!view || typeof view !== "object") return [en ? "Weather: nothing found this time." : "天气：本次未查到。"];
  var unknown = en ? "unknown" : "未知";
  var title = view.city || (en ? "Weather" : "天气");
  if (view.admin1 && view.admin1 !== view.city) title += " · " + view.admin1;
  if (view.country) title += " · " + view.country;
  var wmo = zuPetEnvWmoInfo(view.weatherCode, lang);
  var lines = [wmo.glyph + " " + title + " — " + (view.weatherCode !== null ? (en ? wmo.en : wmo.zh) : unknown)];
  lines.push((en ? "Temp " : "气温 ") + (view.temperatureC !== null ? Math.round(view.temperatureC) + "°C" : unknown) +
    (en ? " · Feels " : " · 体感 ") + (view.apparentC !== null ? Math.round(view.apparentC) + "°C" : unknown) +
    (en ? " · Humidity " : " · 湿度 ") + (view.humidityPercent !== null ? Math.round(view.humidityPercent) + "%" : unknown) +
    (en ? " · Wind " : " · 风速 ") + (view.windKph !== null ? Math.round(view.windKph) + "km/h" : unknown));
  var stamp = null;
  if (view.observedAt) {
    var d = new Date(view.observedAt);
    if (!isNaN(d.getTime())) {
      var p2 = function (n) { return n < 10 ? "0" + n : "" + n; };
      stamp = p2(d.getHours()) + ":" + p2(d.getMinutes());
    }
  }
  lines.push((en ? "Observed " : "观测 ") + (stamp || unknown) + (view.stale ? (en ? " (expired)" : "（已过期）") : "") +
    (source === "ip" ? (en ? " · IP-based rough estimate (VPN may skew it)" : " · 按 IP 粗估，可能受 VPN 影响") : ""));
  lines.push("Weather data by Open-Meteo.com (CC BY 4.0)");
  return lines;
}

/* 聊天上下文快照（渲染端镜像；fresh = 1 小时内且非 stale）。 */
function zuPetEnvChatContextFromView(view, nowMs) {
  if (!view || typeof view !== "object") return null;
  if (view.stale === true) return null;
  if (typeof view.fetchedAt !== "number" || !isFinite(view.fetchedAt) || nowMs - view.fetchedAt > 3600 * 1000) return null;
  return {
    approxCity: typeof view.city === "string" && view.city ? view.city : null,
    temperatureC: typeof view.temperatureC === "number" && isFinite(view.temperatureC) ? view.temperatureC : null,
    apparentC: typeof view.apparentC === "number" && isFinite(view.apparentC) ? view.apparentC : null,
    humidityPercent: typeof view.humidityPercent === "number" && isFinite(view.humidityPercent) ? view.humidityPercent : null,
    windKph: typeof view.windKph === "number" && isFinite(view.windKph) ? view.windKph : null,
    weatherCode: typeof view.weatherCode === "number" && Number.isInteger(view.weatherCode) && view.weatherCode >= 0 && view.weatherCode <= 99 ? view.weatherCode : null,
    observedAt: typeof view.observedAt === "string" && view.observedAt && !isNaN(Date.parse(view.observedAt)) ? view.observedAt : null,
    approximate: true
  };
}
