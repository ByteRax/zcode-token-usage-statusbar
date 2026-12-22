/* FrostRink package entry (spec §3.1-§3.3). Pure Canvas2D + CSS frosted glass
 * idle overlay theme with zero Pixi dependency. */
/* require 即触发依赖装载与冻结导出校验；场景色板当前硬编码，设置结构暂不直接消费。 */
var FROSTRINK_SCHEMA = __raxRequire("frostrink.schema@1.0.2").schema;
/* activate 绑定的设计 tokens（boot.tokens 快照）：当前场景色板硬编码未消费，保留绑定形制
 * 与 snowtale 入口同构，供后续渲染层按 tokens 上色。 */
var ZU_TOKENS = null;
var L = null;
/* 包版本只在此处声明，供 scripts/theme_pkg.py build --version 盖戳。 */
var PKG_VERSION = "1.1.1";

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
