/* fixture-rain scene: minimal theme exercising shared dependency topology. */
var __fixtureRainPixi = __raxRequire("pixi@8.23.0");
var __fixtureRainFx = __raxRequire("fx@1.1.0");
function fixtureRainCreateScene(boot) {
  var pixiApplication = __fixtureRainPixi.Application;
  var createFx = __fixtureRainFx.raxCreateThemeFxRuntime;
  var drops = [];
  return {
    pixiMarker: typeof pixiApplication,
    fxMarker: typeof createFx,
    lang: boot && boot.lang ? boot.lang : "zh",
    themeId: boot && boot.themeId ? boot.themeId : null,
    addDrop: function (x) { drops.push(x); },
    dropCount: function () { return drops.length; }
  };
}
