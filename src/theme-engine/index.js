/* Public entry of the Theme FX Runtime. Kept dependency-free so the IIFE bundle
 * can be loaded from the overlay bridge without any npm runtime. */
function raxCreateThemeFxRuntime(options) {
  return raxCreateFxRuntime(options || {});
}
function raxCreateThemeSnowScene(options) {
  return raxCreateSnowTaleScene(options || {});
}
