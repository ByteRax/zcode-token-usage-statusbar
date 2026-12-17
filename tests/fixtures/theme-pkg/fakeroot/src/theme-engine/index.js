/* fakeroot fx entry: the three export-face names of the fx package. */
function raxCreateThemeFxRuntime(options) {
  return raxCreateFxRuntime(options || {});
}
function raxCreateShaderLayer(layer) {
  return { layer: layer || null };
}
function raxCreateSurfaceRegistry() {
  return { surfaces: [] };
}
