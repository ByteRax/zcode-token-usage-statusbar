/* fakeroot fx entry: the four export-face names of the fx package. */
function raxCreateThemeFxRuntime(options) {
  return raxCreateFxRuntime(options || {});
}
function raxCreateShaderLayer(layer) {
  return { layer: layer || null };
}
function raxCreateSurfaceRegistry() {
  return { surfaces: [] };
}
function raxCreateInstancedQuadBatch() {
  return { stub: "quad-batch" };
}
