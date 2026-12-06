/* overlay-pet-env-core.test.cjs —— PC4 Beta 05-pet-env-core.js 纯逻辑重建（D4）。
 * 覆盖：WMO 表、七类 FX 只读映射（registry 冻结镜像，顺序=优先级、缺值不推断/null 不转 0）、
 * 快照新鲜度（now<expiresAt 且非 stale）、placeEpoch 比对、effectScope 渲染资格、工作降档、
 * 渲染预算冻结常量、防御性再校验（白名单剥坐标）、天气卡行（过期标注/署名恒在）、状态文案、
 * 本地晴雨建议（不预测未来）、聊天上下文快照边界。vm 夹具，顶层零副作用断言。 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readOverlayPart } = require("./helpers/overlay-extract.cjs");

const SRC = readOverlayPart("05-pet-env-core.js");
const sandbox = { console, Date, JSON, Math, Number, Object, Array, String, RegExp, isNaN, isFinite, parseInt, encodeURIComponent, decodeURIComponent };
vm.runInNewContext(SRC, sandbox, { filename: "05-pet-env-core.js" });
const {
  ZU_PET_ENV_WMO, zuPetEnvWmoInfo, ZU_PC4_WEATHER_FX, ZU_PC4_ENV_BUDGET,
  zuPetEnvFxCategory, zuPetEnvFreshness, zuPetEnvIsFresh, zuPetEnvEpochMatches,
  zuPetEnvScopeAllows, zuPetEnvWorkTier, zuPetEnvValidateView, zuPetEnvNormCity,
  zuPetEnvAdvice, zuPetEnvStatusText, zuPetEnvCardLines, zuPetEnvChatContextFromView,
} = sandbox;

const host = (v) => (v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : v);
const T0 = 1700000000000;

function view(over) {
  return Object.assign({
    placeId: "3371196",
    label: "北京 · 北京市 · 中国",
    city: "北京",
    admin1: "北京市",
    country: "中国",
    countryCode: "CN",
    weatherCode: 61,
    temperatureC: 8.4,
    apparentC: 6.1,
    windKph: 12.3,
    humidityPercent: 41,
    observedAt: "2026-12-03T12:00",
    fetchedAt: T0,
    expiresAt: T0 + 3600 * 1000,
    stale: false,
    timezone: "Asia/Shanghai",
    placeEpoch: 3,
  }, over || {});
}

test("顶层零副作用：分片源码只声明 var/function，不触碰 DOM/定时器/监听", () => {
  assert.ok(!/\b(document|window|setTimeout|setInterval|requestAnimationFrame|addEventListener)\s*[.(]/.test(SRC), "纯分片不得触碰 DOM/定时器/监听");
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

test("七类 FX 表与 registry 冻结值逐字一致（渲染侧只读镜像）", () => {
  assert.deepEqual(host(ZU_PC4_WEATHER_FX), [
    { id: "thunder", codes: [95, 96, 99] },
    { id: "snow", codes: [71, 73, 75, 77, 85, 86] },
    { id: "rain", codes: [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82] },
    { id: "frost", codes: [48] },
    { id: "fog", codes: [45] },
    { id: "heat", codes: [], minTempC: 35 },
    { id: "wind", codes: [], minWindKph: 40 },
  ]);
});

test("渲染预算冻结常量（CONTRACT_LOCK §6）", () => {
  assert.deepEqual(host(ZU_PC4_ENV_BUDGET), {
    fpsIdle: 30, fpsWork: 15,
    particlesLocal: 24, particlesWindow: 64, workScale: 1 / 3,
    dprMax: 2, backingPixelsMax: 2000000,
    longFrameMs: 50, longFrameStreak: 3, staticRecoverMs: 30000,
  });
});

test("zuPetEnvFxCategory：代码类精确、heat/wind 需有效有限数达阈、null 不转 0、优先级按表序", () => {
  const f = zuPetEnvFxCategory;
  const base = { weatherCode: null, temperatureC: null, apparentC: null, windKph: null };
  assert.equal(f(view({ weatherCode: 95 })), "thunder");
  assert.equal(f(view({ weatherCode: 71 })), "snow");
  assert.equal(f(view({ weatherCode: 65 })), "rain");
  assert.equal(f(view({ weatherCode: 48 })), "frost", "霜雾只按 WMO 48");
  assert.equal(f(view({ weatherCode: 45 })), "fog", "雾只按 WMO 45");
  assert.equal(f(view({ weatherCode: 0 })), null);
  assert.equal(f(view({ weatherCode: 3 })), null);
  assert.equal(f(view({ weatherCode: 46 })), null, "表外码不推断");
  assert.equal(f(view({ weatherCode: 42 })), null);
  assert.equal(f(view({ weatherCode: 51, temperatureC: 40 })), "rain", "高优先级压过 heat");
  assert.equal(f(view({ weatherCode: 45, windKph: 60 })), "fog", "高优先级压过 wind");
  assert.equal(f(view({ weatherCode: null, temperatureC: 35 })), "heat");
  assert.equal(f(view({ weatherCode: null, temperatureC: 34.9 })), null);
  assert.equal(f(view({ weatherCode: null, temperatureC: null, apparentC: 36.2 })), "heat", "体感达阈同样成立");
  assert.equal(f(view({ weatherCode: null, temperatureC: null, apparentC: 34 })), null);
  assert.equal(f(view({ weatherCode: null, temperatureC: "40" })), null, "字符串不推断");
  assert.equal(f(view({ weatherCode: null, temperatureC: NaN })), null);
  assert.equal(f(view({ weatherCode: null, temperatureC: Infinity })), null);
  assert.equal(f(view({ weatherCode: null, temperatureC: null })), null, "null 不转 0");
  assert.equal(f(view({ weatherCode: null, windKph: 40 })), "wind");
  assert.equal(f(view({ weatherCode: null, windKph: 39.9 })), null);
  assert.equal(f(view({ weatherCode: null, windKph: "40" })), null);
  assert.equal(f(view({ weatherCode: null, windKph: null })), null);
  assert.equal(f(null), null);
  assert.equal(f({}), null);
});

test("新鲜度：now<expiresAt 且非 stale 才 fresh；过期=expired（历史天气语义）；形状非法=invalid", () => {
  assert.equal(zuPetEnvFreshness(view(), T0 + 3600 * 1000 - 1), "fresh");
  assert.equal(zuPetEnvFreshness(view(), T0 + 3600 * 1000), "expired", "差 1ms 满 1h 即过期");
  assert.equal(zuPetEnvIsFresh(view(), T0 + 3600 * 1000), false);
  assert.equal(zuPetEnvFreshness(view({ stale: true }), T0 + 1), "expired", "显式 stale 恒过期");
  assert.equal(zuPetEnvIsFresh(view({ stale: true }), T0 + 1), false);
  assert.equal(zuPetEnvFreshness(view({ expiresAt: 0 }), T0 + 1), "invalid");
  assert.equal(zuPetEnvFreshness(view({ expiresAt: "x" }), T0 + 1), "invalid");
  assert.equal(zuPetEnvFreshness(null, T0), "invalid");
  assert.equal(zuPetEnvFreshness(view(), "x"), "invalid");
});

test("placeEpoch 比对：严格 ===；缺/非法代际一律不匹配（旧城市视图整体不展示）", () => {
  assert.equal(zuPetEnvEpochMatches(view(), 3), true);
  assert.equal(zuPetEnvEpochMatches(view(), 4), false);
  assert.equal(zuPetEnvEpochMatches(view({ placeEpoch: null }), 3), false);
  assert.equal(zuPetEnvEpochMatches(view({ placeEpoch: "3" }), 3), false);
  assert.equal(zuPetEnvEpochMatches(null, 3), false);
  assert.equal(zuPetEnvEpochMatches(view(), undefined), false);
});

test("effectScope 渲染资格：off 拒绝；local/window 需代际一致+快照新鲜", () => {
  assert.equal(zuPetEnvScopeAllows("off", view(), T0, 3), false);
  assert.equal(zuPetEnvScopeAllows("local", view(), T0, 3), true);
  assert.equal(zuPetEnvScopeAllows("window", view(), T0, 3), true);
  assert.equal(zuPetEnvScopeAllows("local", view(), T0, 4), false, "代际不一致=别的城市");
  assert.equal(zuPetEnvScopeAllows("local", view({ stale: true }), T0, 3), false, "过期快照不驱动特效");
  assert.equal(zuPetEnvScopeAllows("local", view(), T0 + 3600 * 1000, 3), false);
  assert.equal(zuPetEnvScopeAllows("nonsense", view(), T0, 3), false);
});

test("工作降档：busy→work（低强度档），否则 idle", () => {
  assert.equal(zuPetEnvWorkTier(true), "work");
  assert.equal(zuPetEnvWorkTier(false), "idle");
  assert.equal(zuPetEnvWorkTier(undefined), "idle");
});

test("zuPetEnvValidateView：白名单重建（latitude/longitude 等多余字段丢弃）、越界/非法→null、null 不转 0", () => {
  const dirty = view({
    latitude: 39.9, longitude: 116.4, secret: "x",
    temperatureC: "hot", weatherCode: 999, observedAt: "nope", fetchedAt: "x", humidityPercent: 500,
    countryCode: "chn", placeEpoch: "3",
  });
  const v = zuPetEnvValidateView(dirty, T0);
  assert.ok(v);
  assert.equal("latitude" in v, false, "坐标不进渲染端视图");
  assert.equal("longitude" in v, false);
  assert.equal("secret" in v, false);
  assert.equal(v.temperatureC, null);
  assert.equal(v.weatherCode, null);
  assert.equal(v.observedAt, null);
  assert.equal(v.fetchedAt, 0);
  assert.equal(v.expiresAt, T0 + 3600 * 1000, "expiresAt 未脏时原样通过");
  assert.equal(v.humidityPercent, null);
  assert.equal(v.countryCode, null, "国家码须大写两字母");
  assert.equal(v.placeEpoch, null, "非法代际→null（比对恒假，宁可少渲染）");
  const zero = zuPetEnvValidateView(view({ temperatureC: 0, weatherCode: 0, humidityPercent: 0, windKph: 0 }), T0);
  assert.deepEqual([zero.temperatureC, zero.weatherCode, zero.humidityPercent, zero.windKph], [0, 0, 0, 0], "合法 0 不得变 null");
  assert.equal(zuPetEnvValidateView(null, T0), null);
  assert.equal(zuPetEnvValidateView([1], T0), null);
  const good = zuPetEnvValidateView(view(), T0);
  assert.equal(good.temperatureC, 8.4);
  assert.equal(good.placeEpoch, 3);
  assert.equal(good.expiresAt, T0 + 3600 * 1000);
});

test("归一化与本地晴雨建议：去「市」后缀；建议只描述当下、不预测未来", () => {
  assert.equal(zuPetEnvNormCity("北 京 市"), "北京");
  assert.equal(zuPetEnvNormCity("Cambridge"), "cambridge");
  assert.equal(zuPetEnvNormCity("县"), "县", "去后不足 2 码点保留原名");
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
  assert.ok(!/将|会来|预计|明[天日]|later|will (rain|snow)|forecast|tomorrow/i.test(all.join(";")), "不凭当前天气断言未来");
});

test("状态文案：全部状态键双语（含 PC4 新键），idle 不再提定位方式", () => {
  for (const s of ["idle", "loading", "consent", "no_city", "no_place", "unknown_place", "place_gone", "backoff", "not_found", "ambiguous", "busy", "rate_limited", "timeout", "network", "unavailable", "cancelled", "stale", "ok"]) {
    assert.ok(zuPetEnvStatusText(s, "zh").length > 0, s);
    assert.ok(zuPetEnvStatusText(s, "en").length > 0, s);
  }
  assert.match(zuPetEnvStatusText("idle", "zh"), /选择城市并授权/);
  assert.ok(zuPetEnvStatusText("idle", "zh").indexOf("定位") < 0, "IP 定位语义已删");
  assert.match(zuPetEnvStatusText("stale", "zh"), /历史天气/);
  assert.match(zuPetEnvStatusText("no_city", "en"), /Enter a city first/);
  assert.ok(zuPetEnvStatusText("unknown-state", "zh").length > 0, "未知状态回退 idle 文案");
});

test("天气卡行：缺失=未知、观测时间、过期标注、署名恒在（与 env-ui 去重过滤共用同一字符串）；无 IP 标注", () => {
  const full = zuPetEnvCardLines(view({ observedAt: "2026-12-03T12:34:00" }), "zh");
  assert.equal(full.length, 4);
  assert.ok(full[0].indexOf("北京 · 北京市 · 中国") >= 0 && full[0].indexOf("小雨") >= 0);
  assert.ok(full[1].indexOf("8°C") >= 0 && full[1].indexOf("体感 6°C") >= 0 && full[1].indexOf("41%") >= 0 && full[1].indexOf("12km/h") >= 0);
  assert.ok(full[2].indexOf("观测 12:34") >= 0);
  assert.equal(full[3], "Weather data by Open-Meteo.com (CC BY 4.0)", "署名行原样（去重过滤依赖）");
  const holes = zuPetEnvCardLines(view({ temperatureC: null, apparentC: null, humidityPercent: null, windKph: null, weatherCode: null, observedAt: null, country: null }), "zh");
  assert.ok(holes[0].indexOf("未知") >= 0);
  assert.ok(holes[1].indexOf("未知") >= 0);
  assert.ok(holes[2].indexOf("观测 未知") >= 0);
  assert.ok(holes.join("|").indexOf("IP") < 0 && holes.join("|").indexOf("粗估") < 0, "IP 模式已删：无来源标注");
  const stale = zuPetEnvCardLines(view({ stale: true, observedAt: "2026-12-03T12:34:00" }), "zh");
  assert.ok(stale[2].indexOf("已过期") >= 0);
  const en = zuPetEnvCardLines(view({ city: "Berlin", admin1: null, country: null, observedAt: "2026-12-03T12:34:00", stale: true }), "en");
  assert.ok(en[0].indexOf("Berlin") >= 0);
  assert.ok(en[2].indexOf("expired") >= 0);
  assert.deepEqual(host(zuPetEnvCardLines(null, "zh")), ["天气：本次未查到。"]);
});

test("聊天上下文快照：expiresAt 新鲜边界；坐标/fetchedAt 永不外泄", () => {
  const snap = zuPetEnvChatContextFromView(view(), T0 + 3600 * 1000 - 1);
  assert.ok(snap);
  assert.equal(snap.city, "北京");
  assert.equal(snap.temperatureC, 8.4);
  assert.equal(snap.weatherCode, 61);
  assert.ok(!("latitude" in snap) && !("fetchedAt" in snap) && !("expiresAt" in snap));
  assert.equal(zuPetEnvChatContextFromView(view(), T0 + 3600 * 1000), null, "超 1h 不给");
  assert.equal(zuPetEnvChatContextFromView(view({ stale: true }), T0 + 1), null);
  assert.equal(zuPetEnvChatContextFromView(null, T0), null);
  assert.equal(zuPetEnvChatContextFromView({ fetchedAt: "x" }, T0), null);
});
