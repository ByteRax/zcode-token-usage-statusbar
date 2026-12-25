/* Obsidian theme settings schema (spec §7, clean-room MIT implementation).
 * zuObsidianSettingsSpec() is the single source of truth: obsidian.schema is
 * generated from it by scripts/theme_pkg.py and validated without running DOM code. */
function zuObsidianSettingsSpec() {
  return {
    schema: 1,
    key: "obsidian",
    fields: {
      palette: { type: "enum", values: ["obsidian", "warm", "crystal", "alabaster"] },
      followHostAppearance: { type: "boolean" },
      accent: { type: "enum", values: ["follow", "cobalt", "iris", "amber", "mono"] },
      surfaceMode: { type: "enum", values: ["translucent", "solid"] },
      corners: { type: "enum", values: ["native", "sharp", "balanced", "soft"] },
      enablePalette: { type: "boolean" },
      enableRim: { type: "boolean" },
      enableHorizon: { type: "boolean" },
      enableRipple: { type: "boolean" },
      enableTypingRipple: { type: "boolean" },
      enableHorizonPulse: { type: "boolean" },
      ambientIntensity: { type: "number", min: 0, max: 1 },
      rippleDensity: { type: "enum", values: ["subtle", "medium", "full"] }
    },
    defaults: {
      palette: "obsidian",
      followHostAppearance: true,
      accent: "follow",
      surfaceMode: "translucent",
      corners: "native",
      enablePalette: true,
      enableRim: true,
      enableHorizon: true,
      enableRipple: true,
      enableTypingRipple: true,
      enableHorizonPulse: true,
      ambientIntensity: 0.75,
      rippleDensity: "medium"
    },
    stats: { metrics: ["rippleCount", "rimHovers", "paletteSwitches"] }
  };
}

function zuObsidianSettingsContract() {
  var spec = zuObsidianSettingsSpec(), fields = spec.fields;
  function copy(value) { return JSON.parse(JSON.stringify(value)); }
  function exact(value, keys) {
    return value !== null && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).length === keys.length && keys.every(function (key) {
        return Object.prototype.hasOwnProperty.call(value, key);
      });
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
