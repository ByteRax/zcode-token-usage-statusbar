/* FrostRink package entry (spec §3.1-§3.3). Pure Canvas2D + CSS frosted glass
 * idle overlay theme with zero Pixi dependency. */
var FROSTRINK_SCHEMA = __raxRequire("frostrink.schema@1.0.0").schema;
var ZU_TOKENS = null;
var L = null;
/* 包版本只在此处声明，供 scripts/theme_pkg.py build --version 盖戳。 */
var PKG_VERSION = "1.0.0";

__raxExports.pkg = {
  hostApi: 1,
  id: "frostrink",
  version: PKG_VERSION,
  meta: {
    capabilities: { required: ["dom", "canvas2d"], optional: [] },
    channels: ["foreground", "interaction"],
    settingsKey: "frostrink",
    statsMetrics: ["freezeCount", "goalsScored", "thawCount"]
  },
  activate: function (boot) {
    if (!boot || typeof boot !== "object") throw new Error("invalid boot");
    if (!/^[0-9a-f]{32}$/.test(String(boot.instance)) || !/^[0-9a-f]{32}$/.test(String(boot.nonce))) throw new Error("invalid boot ids");
    if (boot.themeId !== "frostrink" || boot.version !== PKG_VERSION) throw new Error("unknown theme");
    if (typeof boot.post !== "function" || (boot.lang !== "zh" && boot.lang !== "en")) throw new Error("invalid boot");
    if (!boot.tokens || !boot.tokens.scene || !boot.tokens.color) throw new Error("invalid boot tokens");
    if (!boot.lockDigest || !/^[0-9a-f]{64}$/.test(String(boot.lockDigest))) throw new Error("invalid boot lock");
    ZU_TOKENS = Object.freeze({ scene: Object.freeze(Object.assign({}, boot.tokens.scene)), color: Object.freeze(Object.assign({}, boot.tokens.color)) });
    L = boot.lang === "en" ? function (zh, en) { return en; } : function (zh, en) { return zh; };
    return zuFrostRinkCreateInstance(boot);
  }
};
