/* Theme FX Runtime — tiny synchronous event bus. Zero side effects at top level. */
function raxCreateEventBus() {
  var listeners = Object.create(null), disposed = false;
  function on(name, fn) {
    if (disposed || typeof fn !== "function") return function () { };
    (listeners[name] || (listeners[name] = [])).push(fn);
    return function () { off(name, fn); };
  }
  function off(name, fn) {
    var list = listeners[name];
    if (!list) return;
    var i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  function emit(name, payload) {
    if (disposed) return 0;
    var list = listeners[name];
    if (!list || !list.length) return 0;
    var snapshot = list.slice(), delivered = 0;
    for (var i = 0; i < snapshot.length; i++) {
      try { snapshot[i](payload); delivered++; } catch (e) { /* isolate listeners */ }
    }
    return delivered;
  }
  function clear() { listeners = Object.create(null); }
  return { on: on, off: off, emit: emit, clear: clear, count: function (name) { return (listeners[name] || []).length; },
    dispose: function () { disposed = true; clear(); } };
}
