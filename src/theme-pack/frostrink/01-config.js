/* FrostRink settings schema (spec §7). zuFrostRinkSettingsSpec() is the single source:
 * frostrink.schema is generated from it by scripts/theme_pkg.py, the pack-side contract
 * derives from it, and the main process validates stored settings against the same data
 * without running this code. Zero DOM or storage access. */
function zuFrostRinkSettingsSpec() {
  return {
    schema: 1,
    key: "frostrink",
    fields: {
      scene: { type: "enum", values: ["hockey", "fishing", "kite", "skating", "curling", "penguins", "random"] },
      idleSeconds: { type: "enum", values: [10, 30, 60, 180] },
      frostOpacity: { type: "number", min: 0.35, max: 0.95 },
      blurPx: { type: "integer", min: 0, max: 10 },
      onlyWhenEmpty: { type: "boolean" },
      pixelScale: { type: "enum", values: [1, 2] },
      frostCracks: { type: "boolean" }
    },
    defaults: {
      scene: "random",
      idleSeconds: 30,
      frostOpacity: 0.8,
      blurPx: 5,
      onlyWhenEmpty: true,
      pixelScale: 2,
      frostCracks: true
    },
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
