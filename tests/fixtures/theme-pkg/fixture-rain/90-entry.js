/* fixture-rain entry: theme package export face per spec §3.3. */
__raxExports.pkg = {
  hostApi: 1,
  id: "fixture.rain",
  version: "1.0.0",
  meta: {
    capabilities: { required: ["dom", "canvas2d"], optional: [] },
    channels: ["foreground"],
    settingsKey: "fixtureRain",
    statsMetrics: ["dropsLanded"]
  },
  activate: function (boot) {
    var scene = fixtureRainCreateScene(boot);
    scene.addDrop(0);
    return {
      handle: function (message) {
        if (message && message.type === "env") {
          scene.lang = message.lang || scene.lang;
        }
        return scene.dropCount();
      },
      dispose: function () { scene = null; }
    };
  }
};
