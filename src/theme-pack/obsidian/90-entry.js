/* Obsidian package entry (spec §3.1-§3.3, clean-room MIT).
 * Pure CSS + Canvas2D + WebGL2 (with 2D fallback); zero Pixi dependency. */
var OBSIDIAN_SCHEMA = __raxRequire("obsidian.schema@1.0.0").schema;
var ZU_TOKENS = null;
var L = null;
/* Package version declared in one place for scripts/theme_pkg.py build --version stamping. */
var PKG_VERSION = "1.0.4";

__raxExports.pkg = {
  hostApi: 1,
  id: "obsidian",
  version: PKG_VERSION,
  meta: {
    capabilities: { required: ["dom", "canvas2d"], optional: ["webgl2"] },
    channels: ["foreground", "interaction"],
    settingsKey: "obsidian",
    statsMetrics: ["rippleCount", "rimHovers", "paletteSwitches"]
  },
  activate: function (boot) {
    if (!boot || typeof boot !== "object") throw new Error("invalid boot");
    if (!/^[0-9a-f]{32}$/.test(String(boot.instance)) || !/^[0-9a-f]{32}$/.test(String(boot.nonce))) throw new Error("invalid boot ids");
    if (boot.themeId !== "obsidian" || boot.version !== PKG_VERSION) throw new Error("unknown theme");
    if (typeof boot.post !== "function" || (boot.lang !== "zh" && boot.lang !== "en")) throw new Error("invalid boot");
    if (!boot.tokens || !boot.tokens.scene || !boot.tokens.color) throw new Error("invalid boot tokens");
    if (!boot.lockDigest || !/^[0-9a-f]{64}$/.test(String(boot.lockDigest))) throw new Error("invalid boot lock");
    ZU_TOKENS = Object.freeze({ scene: Object.freeze(Object.assign({}, boot.tokens.scene)), color: Object.freeze(Object.assign({}, boot.tokens.color)) });
    L = boot.lang === "en" ? function (zh, en) { return en; } : function (zh, en) { return zh; };
    return zuObsidianCreateInstance(boot);
  }
};
