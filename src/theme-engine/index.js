/* Public entry of the Theme FX package (fx@1.1.0, spec §3.2). Kept dependency-free so the
 * signed package can be loaded through __raxRequire without any npm runtime. The export
 * surface is exactly raxCreateThemeFxRuntime, raxCreateShaderLayer, raxCreateSurfaceRegistry and
 * raxCreateInstancedQuadBatch (runtime/fx-batch.js);
 * the SnowTale scene factory lives in the snowtale package (src/theme-pack/snowtale/42-scene.js). */
function raxCreateThemeFxRuntime(options) {
  return raxCreateFxRuntime(options || {});
}
