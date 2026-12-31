/* SnowTale settings schema (spec §7). zuSnowSettingsSpec() is the single source: the
 * content-addressed snowtale.schema package is generated from it, the pack-side contract derives from it, and
 * the main process validates stored settings against the same data without running this code.
 * This factory performs no storage or DOM access. */
function zuSnowSettingsSpec() {
  return {
    schema: 1,
    key: "snowtale",
    fields: {
      scope: { type: "enum", values: ["composer", "workspace", "window"] },
      density: { type: "number", min: 40, max: 950, legacy: ["low", "medium", "high"] },
      flakeSize: { type: "number", min: 0.55, max: 1.65 },
      wind: { type: "number", min: -1, max: 1 },
      maxPileDepth: { type: "number", min: 10, max: 48 },
      accumulation: { type: "boolean" }, windowSnow: { type: "boolean" },
      dockSnow: { type: "boolean" }, cornerSnow: { type: "boolean" },
      blizzard: { type: "boolean" }, snowballs: { type: "boolean" }, snowmen: { type: "boolean" }, autoClear: { type: "boolean" },
      sweepIntervalMin: { type: "enum", values: [1, 3, 5, 10] },
      plowStyle: { type: "enum", values: ["classic", "christmas", "gingerbread", "ice"] },
      plowSpeed: { type: "number", min: 0.5, max: 2.2 },
      trees: { type: "boolean" }, treePlacement: { type: "enum", values: ["edges", "floor", "both"] },
      sleigh: { type: "boolean" }, santa: { type: "boolean" },
      sleighIntervalMin: { type: "enum", values: [1, 5, 10, 30] }, sleighRelease: { type: "boolean" }, bell: { type: "boolean" },
      gifts: { type: "boolean" }, meteors: { type: "boolean" },
      /* SnowFX 4.1（schema 1.1.0）：两条独立可关的联动开关；schema 1.1.1 起默认开（AI 风力只改天气目标，不直接加资源预算）。 */
      aiWeatherEnabled: { type: "boolean" }, pointerWindEnabled: { type: "boolean" },
      /* RaxBox 2.1（IF-v2 §G）：三个独立选择键，全部带 legacy 哨兵——旧用户缺键＝旧行为（迁移哨兵在
       * theme-contract 的 SETTINGS_MIGRATIONS，A01 维护），新装首次提交取 defaults 里的新用户默认。
       * validateSettings 仍由本文件的 spec 数据驱动，不加特判；版本号不在这里抬（主代理统一协调）。 */
      weatherScene: { type: "enum", values: ["legacy", "first", "light", "heavy", "storm", "clear", "aurora", "holiday", "natural"] },
      buddyAutonomy: { type: "enum", values: ["legacy", "quiet", "natural", "active"] },
      snowDetail: { type: "enum", values: ["legacy", "rich", "simple"] },
      buddyPuppy: { type: "integer", min: 0, max: 3 }, buddyPenguin: { type: "integer", min: 0, max: 3 },
      buddyReindeer: { type: "integer", min: 0, max: 3 }, buddyGingerbread: { type: "integer", min: 0, max: 3 },
      buddyPolarBear: { type: "integer", min: 0, max: 3 }, buddyElf: { type: "integer", min: 0, max: 3 }
    },
    defaults: {
      /* 2026-12-21 维护者定版的新用户缺省（原为 340／无风／经典铲车那一套轻雪）：暴雪鹅毛、右强风、积雪 44、
       * 暴雪爆发、每 1 分钟冰晶铲车 1.8×、树两头都有、雪橇 5 分钟。 */
      scope: "workspace", density: 950, flakeSize: 1.65, wind: 0.7, maxPileDepth: 44,
      accumulation: true, windowSnow: true, dockSnow: true, cornerSnow: true,
      blizzard: true, snowballs: true, snowmen: true, autoClear: true, sweepIntervalMin: 1,
      plowStyle: "ice", plowSpeed: 1.8,
      trees: true, treePlacement: "both", sleigh: true, santa: true, sleighIntervalMin: 5, sleighRelease: true, bell: false,
      gifts: true, meteors: true,
      aiWeatherEnabled: true, pointerWindEnabled: true,
      weatherScene: "natural", buddyAutonomy: "natural", snowDetail: "rich",
      buddyPuppy: 1, buddyPenguin: 1, buddyReindeer: 1, buddyGingerbread: 1, buddyPolarBear: 1, buddyElf: 1
    },
    stats: { metrics: ["landedFlakes", "snowmenBuilt", "cleansCompleted"] }
  };
}

/* Validators derived from the spec; no key, range or default is written twice. */
function zuSnowSettingsContract() {
  var spec = zuSnowSettingsSpec(), fields = spec.fields;
  function copy(value) { return JSON.parse(JSON.stringify(value)); }
  function exact(value, keys) {
    return value !== null && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).length === keys.length && keys.every(function (key) { return Object.prototype.hasOwnProperty.call(value, key); });
  }
  function validateField(rule, v) {
    if (rule.type === "boolean") return typeof v === "boolean";
    if (rule.type === "enum") return rule.values.indexOf(v) >= 0;
    if (!Number.isFinite(v) || v < rule.min || v > rule.max) return false;
    return rule.type !== "integer" || Number.isInteger(v);
  }
  function validateSettings(value) {
    try {
      if (!exact(value, Object.keys(fields))) return false;
      return Object.keys(fields).every(function (key) {
        var rule = fields[key], v = value[key];
        if (key === "density" && typeof v !== "number") return rule.legacy.indexOf(v) >= 0;
        return validateField(rule, v);
      });
    } catch (e) { return false; }
  }
  function defaults() { return copy(spec.defaults); }
  /* Session document the bridge hands to the coordinator: settings plus the mount runtime. */
  function validateSession(doc) {
    try {
      return exact(doc, ["revision", "activeThemeId", "settings", "runtime"]) &&
        Number.isSafeInteger(doc.revision) && doc.revision >= 0 && doc.activeThemeId === spec.key &&
        exact(doc.runtime, ["quality"]) && ["adaptive", "balanced", "eco"].indexOf(doc.runtime.quality) >= 0 &&
        validateSettings(doc.settings);
    } catch (e) { return false; }
  }
  return { spec: spec, validateSettings: validateSettings, validateSession: validateSession, defaults: defaults };
}
