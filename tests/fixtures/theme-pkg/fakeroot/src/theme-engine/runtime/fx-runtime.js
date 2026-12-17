/* fakeroot fx layer: fixture runtime factory. */
function raxCreateFxRuntime(options) {
  return { engine: "fakeroot-fx", quality: (options && options.quality) || "balanced" };
}
