/* FrostRink settings schema (spec §7). zuFrostRinkSettingsSpec() is the single source:
 * frostrink.schema is generated from it by scripts/theme_pkg.py, the pack-side contract
 * derives from it, and the main process validates stored settings against the same data
 * without running this code. Zero DOM or storage access.
 * IF-v2 §G：7 键 → 50 键——`playlistMode` enum legacy|order|weighted|shuffle（legacy＝现行
 * `scene` 单选＋random；新用户默认 weighted）＋ 14 槽位三组标量 plNNScene(-1..13)／
 * plNNW(1..5)／plNND(0.75|1|1.5|2)。schema.defaults 是新装首提交的默认（全选，槽位＝下标）；
 * 旧用户缺键由主进程 SETTINGS_MIGRATIONS 按哨兵补（playlistMode=legacy、plNNScene=-1、
 * plNNW=3、plNND=1），本文件不承载迁移值。旧 `scene` 枚举保持六场＋random，不写新值。 */
function zuFrostRinkSettingsSpec() {
  var fields = {
    scene: { type: "enum", values: ["hockey", "fishing", "kite", "skating", "curling", "penguins", "random"] },
    playlistMode: { type: "enum", values: ["legacy", "order", "weighted", "shuffle"] },
    idleSeconds: { type: "enum", values: [10, 30, 60, 180] },
    frostOpacity: { type: "number", min: 0.35, max: 0.95 },
    blurPx: { type: "integer", min: 0, max: 10 },
    onlyWhenEmpty: { type: "boolean" },
    pixelScale: { type: "enum", values: [1, 2] },
    frostCracks: { type: "boolean" }
  };
  var defaults = {
    scene: "random",
    playlistMode: "weighted",
    idleSeconds: 30,
    frostOpacity: 0.8,
    blurPx: 5,
    onlyWhenEmpty: true,
    pixelScale: 2,
    frostCracks: true
  };
  for (var i = 0; i < 14; i++) {
    var nn = (i < 10 ? "0" : "") + i;
    fields["pl" + nn + "Scene"] = { type: "integer", min: -1, max: 13 };
    fields["pl" + nn + "W"] = { type: "integer", min: 1, max: 5 };
    /* 时长倍率枚举 0.75|1|1.5|2 以字符串序列化（"0.75"|"1"|"1.5"|"2"）：主进程
     * validateSchemaAsset 的 enum 只收全字符串或全安全整数，小数枚举会被判 corrupt_config；
     * 包侧运行时按 Number 归一（zuFrPlaylistEntries），字符串/数字双收。 */
    fields["pl" + nn + "D"] = { type: "enum", values: ["0.75", "1", "1.5", "2"] };
    defaults["pl" + nn + "Scene"] = i;  /* 新用户默认全选：槽位 NN＝注册表下标 NN */
    defaults["pl" + nn + "W"] = 3;
    defaults["pl" + nn + "D"] = "1";
  }
  return {
    schema: 1,
    key: "frostrink",
    fields: fields,
    defaults: defaults,
    stats: { metrics: ["freezeCount", "goalsScored", "thawCount"] }
  };
}

function zuFrostRinkSettingsContract() {
  var spec = zuFrostRinkSettingsSpec(), fields = spec.fields;
  function copy(value) { return JSON.parse(JSON.stringify(value)); }
  function exact(value, keys) {
    return value !== null && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).length === keys.length && keys.every(function (key) { return Object.prototype.hasOwnProperty.call(value, key); });
  }
  function validateField(rule, v) {
    if (rule.type === "boolean") return typeof v === "boolean";
    if (rule.type === "enum") return rule.values.indexOf(v) >= 0;
    if (typeof v !== "number" || !Number.isFinite(v) || v < rule.min || v > rule.max) return false;
    return rule.type !== "integer" || Number.isInteger(v);
  }
  function validateSettings(value) {
    try {
      if (!exact(value, Object.keys(fields))) return false;
      return Object.keys(fields).every(function (key) { return validateField(fields[key], value[key]); });
    } catch (e) { return false; }
  }
  function defaults() { return copy(spec.defaults); }
  return { spec: spec, validateSettings: validateSettings, defaults: defaults };
}
