/* V1 configuration contract. This factory does not read or write storage. */
function zuThemeConfigContract() {
  var snow = {
    scope: ["composer", "workspace", "window"], density: { min: 40, max: 950, legacy: ["low", "medium", "high"] },
    flakeSize: [0.55, 1.65], wind: [-1, 1], maxPileDepth: [10, 48],
    accumulation: "boolean", windowSnow: "boolean", dockSnow: "boolean", cornerSnow: "boolean",
    blizzard: "boolean", snowballs: "boolean", snowmen: "boolean", autoClear: "boolean",
    sweepIntervalMin: [1, 3, 5, 10], plowStyle: ["classic", "christmas", "gingerbread", "ice"], plowSpeed: [0.5, 2.2],
    trees: "boolean", treePlacement: ["edges", "floor", "both"], sleigh: "boolean", santa: "boolean",
    sleighIntervalMin: [1, 5, 10, 30], sleighRelease: "boolean", bell: "boolean",
    gifts: "boolean", meteors: "boolean",
    buddyPuppy: [0, 3], buddyPenguin: [0, 3], buddyReindeer: [0, 3], buddyGingerbread: [0, 3], buddyPolarBear: [0, 3], buddyElf: [0, 3]
  };
  var ranges = ["flakeSize", "wind", "maxPileDepth", "plowSpeed",
    "buddyPuppy", "buddyPenguin", "buddyReindeer", "buddyGingerbread", "buddyPolarBear", "buddyElf"];
  var integers = ["buddyPuppy", "buddyPenguin", "buddyReindeer", "buddyGingerbread", "buddyPolarBear", "buddyElf"];
  function exact(value, keys) {
    return value !== null && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).length === keys.length && keys.every(function (key) { return Object.prototype.hasOwnProperty.call(value, key); });
  }
  function validateSettings(value) {
    if (!exact(value, Object.keys(snow))) return false;
    return Object.keys(snow).every(function (key) {
      var v = value[key], rule = snow[key];
      if (key === "density") {
        if (typeof v === "number") return Number.isFinite(v) && v >= rule.min && v <= rule.max;
        return rule.legacy.indexOf(v) >= 0;
      }
      if (rule === "boolean") return typeof v === "boolean";
      if (ranges.indexOf(key) >= 0) return typeof v === "number" && Number.isFinite(v) && v >= rule[0] && v <= rule[1] &&
        (integers.indexOf(key) < 0 || Number.isInteger(v));
      return rule.indexOf(v) >= 0;
    });
  }
  function validate(doc) {
    try {
      return exact(doc, ["schemaVersion", "revision", "activeThemeId", "runtime", "packSettings"]) &&
        doc.schemaVersion === 1 && Number.isSafeInteger(doc.revision) && doc.revision >= 0 && doc.revision <= 9007199254740990 &&
        (doc.activeThemeId === "builtin.native" || doc.activeThemeId === "builtin.snowtale") &&
        exact(doc.runtime, ["quality"]) && ["adaptive", "balanced", "eco"].indexOf(doc.runtime.quality) >= 0 &&
        exact(doc.packSettings, ["builtin.snowtale"]) && validateSettings(doc.packSettings["builtin.snowtale"]);
    } catch (e) { return false; }
  }
  function defaults() {
    return { schemaVersion: 1, revision: 0, activeThemeId: "builtin.native", runtime: { quality: "adaptive" },
      packSettings: { "builtin.snowtale": { scope: "workspace", density: 340, flakeSize: 1, wind: 0, maxPileDepth: 24,
        accumulation: true, windowSnow: true, dockSnow: true, cornerSnow: true,
        blizzard: false, snowballs: true, snowmen: true, autoClear: true, sweepIntervalMin: 3,
        plowStyle: "classic", plowSpeed: 1,
        trees: true, treePlacement: "edges", sleigh: true, santa: true, sleighIntervalMin: 10, sleighRelease: true, bell: false,
        gifts: true, meteors: true,
        buddyPuppy: 1, buddyPenguin: 1, buddyReindeer: 1, buddyGingerbread: 1, buddyPolarBear: 1, buddyElf: 1 } } };
  }
  function validateApply(request) {
    try {
      if (!exact(request, ["protocol", "expectedRevision", "candidate"]) || request.protocol !== 1 ||
          !Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0 || request.expectedRevision > 9007199254740990 ||
          !exact(request.candidate, ["activeThemeId", "runtime", "packSettings"])) return false;
      return validate({ schemaVersion: 1, revision: request.expectedRevision, activeThemeId: request.candidate.activeThemeId,
        runtime: request.candidate.runtime, packSettings: request.candidate.packSettings });
    } catch (e) { return false; }
  }
  return { defaults: defaults, validate: validate, validateSettings: validateSettings, validateApply: validateApply };
}

module.exports = { zuThemeConfigContract };
