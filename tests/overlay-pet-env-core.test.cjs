/* overlay-pet-env-core.test.cjs（F）——05-pet-env-core.js 纯逻辑：WMO 表、Open-Meteo 视图
 * 严格校验（缺字段=null/越界=缺失/0 保留）、消歧选择、本地晴雨建议（不预测未来）、状态文案、
 * 天气卡行（含署名）、聊天上下文快照边界。vm 夹具，顶层零副作用断言。 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readOverlayPart } = require("./helpers/overlay-extract.cjs");

const SRC = readOverlayPart("05-pet-env-core.js");
const sandbox = { console, Date, JSON, Math, Number, Object, Array, String, RegExp, isNaN, isFinite, parseInt, encodeURIComponent, decodeURIComponent };
vm.runInNewContext(SRC, sandbox, { filename: "05-pet-env-core.js" });
const {
  ZU_PET_ENV_WMO, zuPetEnvWmoInfo, zuPetEnvViewFromOpenMeteo, zuPetEnvValidateView,
  zuPetEnvNormCity, zuPetEnvCandidates, zuPetEnvPickCandidate, zuPetEnvAdvice,
  zuPetEnvStatusText, zuPetEnvCardLines, zuPetEnvChatContextFromView,
} = sandbox;

const host = (v) => (v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : v);

test("顶层零副作用：分片源码只声明 var/function", () => {
  assert.ok(!/\b(document|window|setTimeout|setInterval|addEventListener)\s*[.(]/.test(SRC), "纯分片不得触碰 DOM/定时器/监听");
});

test("WMO 表：28 个已知码齐全且两语言+字形齐备；未知码回退", () => {
  const want = [0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99];
  for (const code of want) {
    const hit = ZU_PET_ENV_WMO[code];
    assert.ok(hit && hit.zh && hit.en && hit.glyph, "码 " + code);
  }
  assert.equal(Object.keys(ZU_PET_ENV_WMO).length, want.length);
  assert.equal(zuPetEnvWmoInfo(61, "zh").zh, "小雨");
  assert.equal(zuPetEnvWmoInfo(61, "en").en, "Light rain");
  assert.deepEqual(host(zuPetEnvWmoInfo(42, "zh")), { zh: "未知天气", en: "Unknown", glyph: "☁" });
  assert.deepEqual(host(zuPetEnvWmoInfo(null, "en")), { zh: "未知天气", en: "Unknown", glyph: "☁" });
});

function forecast(extra) {
  return Object.assign({ timezone: "Asia/Shanghai", current: {
    time: "2026-12-03T12:00", temperature_2m: 8.4, apparent_temperature: 6.1,
    relative_humidity_2m: 41, wind_speed_10m: 12.3, weather_code: 61,
  } }, extra || {});
}

test("zuPetEnvViewFromOpenMeteo：严格校验、缺字段=null、合法 0 保留、整块缺失=null", () => {
  const place = { city: "北京", admin1: "北京市", country: "中国", countryCode: "CN" };
  const v = zuPetEnvViewFromOpenMeteo(forecast(), place, 1700000000000);
  assert.equal(v.city, "北京");
  assert.equal(v.temperatureC, 8.4);
  assert.equal(v.humidityPercent, 41);
  assert.equal(v.weatherCode, 61);
  assert.equal(v.observedAt, "2026-12-03T12:00");
  assert.equal(v.timezone, "Asia/Shanghai");
  assert.equal(v.fetchedAt, 1700000000000);
  assert.equal(v.stale, false);
  const zero = zuPetEnvViewFromOpenMeteo(forecast({ current: { time: "2026-12-03T12:00", temperature_2m: 0, apparent_temperature: 0, relative_humidity_2m: 0, wind_speed_10m: 0, weather_code: 0 } }), place, 1);
  assert.equal(zero.temperatureC, 0, "合法 0 不得变 null");
  assert.equal(zero.weatherCode, 0);
  const holes = zuPetEnvViewFromOpenMeteo(forecast({ current: { time: "bad" } }), place, 1);
  assert.equal(holes.temperatureC, null);
  assert.equal(holes.apparentC, null);
  assert.equal(holes.humidityPercent, null);
  assert.equal(holes.windKph, null);
  assert.equal(holes.weatherCode, null);
  assert.equal(holes.observedAt, null);
  assert.equal(zuPetEnvViewFromOpenMeteo(forecast({ current: null }), place, 1), null);
  assert.equal(zuPetEnvViewFromOpenMeteo(null, place, 1), null);
  assert.equal(zuPetEnvViewFromOpenMeteo(forecast(), null, 1).city, null, "place 缺失字段按 null");
  assert.equal(zuPetEnvViewFromOpenMeteo({ current: { time: "x", temperature_2m: 999 } }, place, 1).temperatureC, null, "越界=缺失");
});

test("zuPetEnvValidateView：防御性再校验（形状/越界/时间）", () => {
  const good = zuPetEnvValidateView({ city: "北京", temperatureC: 8.4, weatherCode: 61, observedAt: "2026-12-03T12:00", fetchedAt: 5 }, 1000);
  assert.equal(good.temperatureC, 8.4);
  assert.equal(good.weatherCode, 61);
  const bad = zuPetEnvValidateView({ temperatureC: "hot", weatherCode: 999, observedAt: "nope", fetchedAt: "x", humidityPercent: 500 });
  assert.equal(bad.temperatureC, null);
  assert.equal(bad.weatherCode, null);
  assert.equal(bad.observedAt, null);
  assert.equal(bad.fetchedAt, 0);
  assert.equal(bad.humidityPercent, null);
  assert.equal(zuPetEnvValidateView(null, 1), null);
  assert.equal(zuPetEnvValidateView([1], 1), null);
});

test("归一化与消歧：去「市」后缀、严格同名+国家、恰一条才采用、候选 ≤5 且剔除非法", () => {
  assert.equal(zuPetEnvNormCity("北 京 市"), "北京");
  assert.equal(zuPetEnvNormCity("Cambridge"), "cambridge");
  assert.equal(zuPetEnvNormCity("县"), "县", "去后不足 2 码点保留原名");
  const cands = zuPetEnvCandidates({ results: [
    { name: "Cambridge", admin1: "England", country: "United Kingdom", country_code: "gb", latitude: 52.2, longitude: 0.12 },
    { name: "Cambridge", admin1: "Massachusetts", country: "United States", country_code: "US", latitude: 42.37, longitude: -71.11 },
    { name: "Cambridgeshire", country: "United Kingdom", country_code: "GB", latitude: 52.3, longitude: 0.1 },
    { name: "Bad", latitude: 999, longitude: 0 },
    { name: "", latitude: 1, longitude: 1 },
    "junk",
  ] });
  assert.equal(cands.length, 3, "非法候选剔除");
  assert.equal(cands[0].countryCode, "GB", "国家码大写");
  assert.equal(zuPetEnvPickCandidate(cands, "Cambridge"), null, "同名两条 → 不盲取");
  assert.equal(zuPetEnvPickCandidate(cands, "Cambridge", "US").countryCode, "US", "country 限定后恰一条");
  assert.equal(zuPetEnvPickCandidate(cands, "cambridgeshire", null).name, "Cambridgeshire");
  assert.equal(zuPetEnvPickCandidate(cands, "南京市", null), null);
  assert.equal(zuPetEnvCandidates({ results: [] }).length, 0);
  assert.equal(zuPetEnvCandidates(null).length, 0);
});

test("本地晴雨建议：只描述当下，不预测未来", () => {
  const base = { temperatureC: 20, windKph: 5, weatherCode: 0 };
  assert.deepEqual(host(zuPetEnvAdvice(base, "zh")), ["眼下天气平稳。"]);
  assert.ok(zuPetEnvAdvice({ weatherCode: 61 }, "zh")[0].indexOf("现在有雨") >= 0);
  assert.ok(zuPetEnvAdvice({ weatherCode: 61 }, "en")[0].match(/^Rain right now/));
  assert.ok(zuPetEnvAdvice({ weatherCode: 75 }, "zh")[0].indexOf("现在有雪") >= 0);
  assert.ok(zuPetEnvAdvice({ weatherCode: 48 }, "zh")[0].indexOf("雾") >= 0);
  assert.ok(zuPetEnvAdvice({ temperatureC: -3 }, "zh")[0].indexOf("冰点") >= 0);
  assert.ok(zuPetEnvAdvice({ temperatureC: 36 }, "zh")[0].indexOf("补水") >= 0);
  assert.ok(zuPetEnvAdvice({ windKph: 40 }, "zh")[0].indexOf("风") >= 0);
  assert.equal(zuPetEnvAdvice(null, "zh").length, 0);
  const all = zuPetEnvAdvice({ temperatureC: -5, windKph: 50, weatherCode: 65 }, "zh");
  assert.ok(all.length <= 2, "至多两条");
  const joined = all.join(";");
  assert.ok(!/将|会来|预计|明[天日]|later|will (rain|snow)|forecast|tomorrow/i.test(joined), "不凭当前天气断言未来");
});

test("状态文案：全部状态键双语", () => {
  for (const s of ["idle", "loading", "consent", "not_found", "ambiguous", "busy", "rate_limited", "timeout", "network", "unavailable", "cancelled", "stale", "ok"]) {
    assert.ok(zuPetEnvStatusText(s, "zh").length > 0, s);
    assert.ok(zuPetEnvStatusText(s, "en").length > 0, s);
  }
  assert.ok(zuPetEnvStatusText("not_found", "zh").indexOf("本次未查到") >= 0);
  assert.ok(zuPetEnvStatusText("unknown-state", "zh").length > 0, "未知状态回退 idle 文案");
});

test("天气卡行：缺失=未知、观测时间、IP 粗估标注、过期标注、署名恒在", () => {
  const full = zuPetEnvCardLines({ city: "北京", admin1: "北京市", country: "中国", temperatureC: 8.4, apparentC: 6.1, humidityPercent: 41, windKph: 12.3, weatherCode: 61, observedAt: "2026-12-03T12:34:00", stale: false }, "zh", "city");
  assert.equal(full.length, 4);
  assert.ok(full[0].indexOf("北京 · 北京市 · 中国") >= 0 && full[0].indexOf("小雨") >= 0);
  assert.ok(full[1].indexOf("8°C") >= 0 && full[1].indexOf("体感 6°C") >= 0 && full[1].indexOf("41%") >= 0 && full[1].indexOf("12km/h") >= 0);
  assert.ok(full[2].indexOf("观测 12:34") >= 0);
  assert.ok(full[3].indexOf("Weather data by Open-Meteo.com") >= 0 && full[3].indexOf("CC BY 4.0") >= 0);
  const holes = zuPetEnvCardLines({ city: "X", temperatureC: null, apparentC: null, humidityPercent: null, windKph: null, weatherCode: null, observedAt: null }, "zh", "ip");
  assert.ok(holes[0].indexOf("未知") >= 0);
  assert.ok(holes[1].indexOf("未知") >= 0);
  assert.ok(holes[2].indexOf("观测 未知") >= 0);
  assert.ok(holes[2].indexOf("VPN") >= 0 || holes[2].indexOf("粗估") >= 0, "IP 源标注网络粗估");
  const stale = zuPetEnvCardLines({ city: "X", temperatureC: 1, observedAt: "2026-12-03T12:34:00", stale: true }, "zh", "city");
  assert.ok(stale[2].indexOf("已过期") >= 0);
  assert.deepEqual(host(zuPetEnvCardLines(null, "zh", "city")), ["天气：本次未查到。"]);
  const en = zuPetEnvCardLines({ city: "Berlin", temperatureC: 2, observedAt: "2026-12-03T12:34:00" }, "en", "city");
  assert.ok(en[0].indexOf("Berlin") >= 0);
});

test("聊天上下文快照：fresh（≤1h、非 stale）边界", () => {
  const view = { city: "北京", temperatureC: 8.4, apparentC: 6.1, humidityPercent: 41, windKph: 12.3, weatherCode: 61, observedAt: "2026-12-03T12:00", fetchedAt: 1000, stale: false };
  const snap = zuPetEnvChatContextFromView(view, 1000 + 3600 * 1000);
  assert.ok(snap && snap.approximate === true && snap.approxCity === "北京");
  assert.ok(!("latitude" in snap) && !("fetchedAt" in snap));
  assert.equal(zuPetEnvChatContextFromView(view, 1000 + 3600 * 1000 + 1), null, "超 1h 不给");
  assert.equal(zuPetEnvChatContextFromView(Object.assign({}, view, { stale: true }), 2000), null);
  assert.equal(zuPetEnvChatContextFromView(null, 2000), null);
  assert.equal(zuPetEnvChatContextFromView({ fetchedAt: "x" }, 2000), null);
});

test('zuPetEnvStatusText：no_city（v594，空城市本地拦截）中英都有、不落到 idle 兜底', () => {
  assert.match(sandbox.zuPetEnvStatusText('no_city', 'zh'), /请先填写城市名/);
  assert.match(sandbox.zuPetEnvStatusText('no_city', 'en'), /Enter a city first/);
  assert.doesNotMatch(sandbox.zuPetEnvStatusText('no_city', 'zh'), /未查询/);
});
