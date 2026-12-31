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
      enableSubmitKick: { type: "boolean" },
      ambientIntensity: { type: "number", min: 0, max: 1 },
      rippleDensity: { type: "enum", values: ["subtle", "medium", "full"] },
      /* IF-v2 §G（W4）：十款 2.1 配色与十种光效走独立键＋legacy 哨兵——旧 `palette` 枚举只保留
       * 经典四套，新枚举值绝不写入旧字段（旧 Core validateSettings 白名单整拒＝丢全部设置）。
       * 旧用户缺键＝legacy（继续旧行为）；五参数为光效全局标量，作用域见 14-light-fx.js。 */
      palette2: { type: "enum", values: ["legacy", "obsidian21", "arctic", "aurora", "sakura", "sunset", "graphite", "cyberpunk", "paper", "forest", "midnight"] },
      lightFx: { type: "enum", values: ["legacy", "rainbow", "aurora", "breath", "duet", "pointer", "spark", "glass", "progress", "halo", "solid"] },
      lightIntensity: { type: "number", min: 0, max: 100 },
      lightWidth: { type: "number", min: 1, max: 4 },
      lightSpeed: { type: "number", min: 0.25, max: 2 },
      lightSpread: { type: "number", min: 0, max: 24 },
      lightSaturation: { type: "number", min: 0, max: 150 }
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
      enableSubmitKick: true,
      ambientIntensity: 0.75,
      rippleDensity: "medium",
      palette2: "legacy",
      lightFx: "legacy",
      lightIntensity: 60,
      lightWidth: 1.5,
      lightSpeed: 1,
      lightSpread: 12,
      lightSaturation: 100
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
  /* 旧代键集兼容：缺键按缺省补齐（新字段发布前旧档照常可用），未知键／坏值整拒（与 validateSettings 同口径）。 */
  function repair(value) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    var vk = Object.keys(value), merged = defaults(), i;
    if (vk.length > Object.keys(fields).length) return null;
    for (i = 0; i < vk.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(fields, vk[i])) return null;
      merged[vk[i]] = value[vk[i]];
    }
    return validateSettings(merged) ? merged : null;
  }
  return { spec: spec, validateSettings: validateSettings, defaults: defaults, repair: repair };
}
