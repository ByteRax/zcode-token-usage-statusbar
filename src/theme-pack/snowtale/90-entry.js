/* SnowTale package entry (spec §3.1–§3.3). The whole pack is one factory scope: content-addressed
 * dependencies are resolved once here, the overlay design tokens and the language selector
 * are bound per activation from `boot`, and the exported surface is exactly `pkg`. */
var PIXI = __raxRequire("pixi@8.23.0");
var FX = __raxRequire("fx@1.1.0");
var SNOW_SCHEMA = __raxRequire("snowtale.schema@1.1.1").schema;
/* Bound by activate(); every module above reads these through the shared factory scope.
 * ZU_TOKENS is the pure { scene, color } copy the main process ships in boot (the render
 * shards keep their original 31 read sites untouched); L mirrors the overlay helper. */
var ZU_TOKENS = null;
var L = null;
/* 包版本只在这一处声明；构建器按本次构建版本盖戳（scripts/theme_pkg.py），pkg.version 与
 * activate 的 boot.version 校验因此随 --version 同步前移。 */
var PKG_VERSION = "1.5.10";

__raxExports.pkg = {
  hostApi: 1,
  id: "snowtale",
  version: PKG_VERSION,
  meta: {
    capabilities: { required: ["dom", "canvas2d"], optional: ["audio"] },
    channels: ["foreground", "interaction"],
    settingsKey: "snowtale",
    statsMetrics: ["landedFlakes", "snowmenBuilt", "cleansCompleted"]
  },
  activate: function (boot) {
    if (!boot || typeof boot !== "object") throw new Error("invalid boot");
    if (!/^[0-9a-f]{32}$/.test(String(boot.instance)) || !/^[0-9a-f]{32}$/.test(String(boot.nonce))) throw new Error("invalid boot ids");
    if (boot.themeId !== "snowtale" || boot.version !== PKG_VERSION) throw new Error("unknown theme");
    if (typeof boot.post !== "function" || (boot.lang !== "zh" && boot.lang !== "en")) throw new Error("invalid boot");
    if (!boot.tokens || !boot.tokens.scene || !boot.tokens.color) throw new Error("invalid boot tokens");
    if (!boot.lockDigest || !/^[0-9a-f]{64}$/.test(String(boot.lockDigest))) throw new Error("invalid boot lock");
    ZU_TOKENS = Object.freeze({ scene: Object.freeze(Object.assign({}, boot.tokens.scene)), color: Object.freeze(Object.assign({}, boot.tokens.color)) });
    L = boot.lang === "en" ? function (zh, en) { return en; } : function (zh, en) { return zh; };
    return zuThemeCreatePackInstance(boot);
  }
};
