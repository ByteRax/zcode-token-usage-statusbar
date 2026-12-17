/* fakeroot snowtale entry: theme export face per spec §3.3. 版本声明与真实入口同形
 * （单处 var PKG_VERSION），供 --version 盖戳演练；activate 同样校验 boot.version。 */
var PKG_VERSION = "1.0.0";

__raxExports.pkg = {
  hostApi: 1,
  id: "snowtale",
  version: PKG_VERSION,
  meta: {
    capabilities: { required: ["dom", "canvas2d"], optional: ["audio"] },
    channels: ["foreground", "interaction"],
    settingsKey: "snowtale",
    statsMetrics: ["landedFlakes"]
  },
  activate: function (boot) {
    if (!boot || boot.themeId !== "snowtale" || boot.version !== PKG_VERSION) throw new Error("unknown theme");
    var shapes = zuSnowShapeNames();
    return {
      handle: function (message) { return message && message.type ? message.type : "noop"; },
      dispose: function () { shapes = null; }
    };
  }
};
