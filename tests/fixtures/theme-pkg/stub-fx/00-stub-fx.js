/* Stub stand-in for the fx package: same export face, no real runtime. */
__raxExports.raxCreateThemeFxRuntime = function (options) {
  return { stub: "fx", quality: (options && options.quality) || "balanced" };
};
__raxExports.raxCreateShaderLayer = function (layer) {
  return { stub: "shader", layer: layer || null };
};
__raxExports.raxCreateSurfaceRegistry = function () {
  return { stub: "surface", surfaces: [] };
};
__raxExports.raxCreateInstancedQuadBatch = function () {
  return { stub: "quad-batch" };
};
