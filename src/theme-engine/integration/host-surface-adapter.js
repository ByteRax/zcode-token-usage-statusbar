/* SurfaceRegistry — adapts the verified ZCode host snapshot into unified surfaces.
 * Coordinates are CSS pixels with a top-left origin. Geometry is event-driven and
 * cached; this module never reads layout on its own. */
function raxCreateSurfaceRegistry() {
  var surfaces = Object.create(null), order = [], version = 0;
  function replace(list) {
    var next = Object.create(null), ids = [];
    for (var i = 0; i < list.length; i++) {
      var s = list[i], r = s.rect;
      if (!s || !s.id || !r || !(r.width > 0) || !(r.height > 0)) continue;
      var existing = surfaces[s.id];
      next[s.id] = { id: s.id, kind: s.kind || "floor", rect: { x: r.x, y: r.y, width: r.width, height: r.height }, raised: s.raised || null,
        topY: r.y + r.height, occluded: false, allowAccumulation: true, epoch: s.epoch === undefined ? 0 : s.epoch,
        heightMap: existing ? existing.heightMap : null };
      ids.push(s.id);
    }
    surfaces = next; order = ids; version++;
    return version;
  }
  return {
    replace: replace,
    get version() { return version; },
    list: function () { return order.map(function (id) { return surfaces[id]; }); },
    get: function (id) { return surfaces[id] || null; },
    findLedge: function (minWidth) {
      for (var i = 0; i < order.length; i++) { var s = surfaces[order[i]]; if (s.kind === "ledge" && s.rect.width >= (minWidth || 1)) return s; }
      return null;
    },
    floors: function (minWidth) {
      var out = [];
      for (var i = 0; i < order.length; i++) { var s = surfaces[order[i]]; if (s.kind !== "ledge" && s.rect.width >= (minWidth || 1)) out.push(s); }
      return out;
    },
    dispose: function () { surfaces = Object.create(null); order = []; }
  };
}
