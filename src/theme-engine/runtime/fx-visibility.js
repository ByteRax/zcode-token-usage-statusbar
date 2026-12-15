/* Page visibility and window focus drive pause/resume. Listeners are owned and
 * removed exactly once on dispose. */
function raxCreateVisibility(win, doc, onHidden, onVisible) {
  var bindings = [], disposed = false;
  function listen(target, name, fn) { target.addEventListener(name, fn); bindings.push([target, name, fn]); }
  function check() {
    if (disposed) return;
    var hidden = doc.visibilityState !== "visible";
    if (hidden) { if (onHidden) onHidden("hidden"); }
    else if (onVisible) onVisible("visible");
  }
  listen(doc, "visibilitychange", check);
  listen(win, "pagehide", function () { if (!disposed && onHidden) onHidden("pagehide"); });
  listen(win, "pageshow", function () { if (!disposed && onVisible) onVisible("pageshow"); });
  return {
    get visible() { return doc.visibilityState === "visible"; },
    dispose: function () {
      disposed = true;
      while (bindings.length) { var b = bindings.pop(); try { b[0].removeEventListener(b[1], b[2]); } catch (e) { } }
    }
  };
}
