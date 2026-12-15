/* Geometry cache: ResizeObserver + DPR watcher, never per-frame getBoundingClientRect. */
function raxCreateResize(opts) {
  var win = opts.window, el = opts.element, onResize = opts.onResize, raf = null, disposed = false, bindings = [];
  var last = { width: 0, height: 0, dpr: 0 }, ro = null, mq = null;
  function listen(target, name, fn) { target.addEventListener(name, fn); bindings.push([target, name, fn]); }
  function measure() {
    raf = null;
    if (disposed) return;
    var w = el.clientWidth || win.innerWidth || 0, h = el.clientHeight || win.innerHeight || 0;
    var dpr = Number.isFinite(win.devicePixelRatio) && win.devicePixelRatio > 0 ? win.devicePixelRatio : 1;
    if (w === last.width && h === last.height && dpr === last.dpr) return;
    last = { width: w, height: h, dpr: dpr };
    if (onResize) onResize(last);
  }
  function schedule() { if (raf === null && !disposed) raf = win.requestAnimationFrame(measure); }
  if (typeof win.ResizeObserver === "function" && el) { ro = new win.ResizeObserver(schedule); ro.observe(el); }
  else listen(win, "resize", schedule);
  listen(win, "resize", schedule);
  if (typeof win.matchMedia === "function") {
    try { mq = win.matchMedia("(resolution: " + (win.devicePixelRatio || 1) + "dppx)"); if (mq) listen(mq, "change", schedule); } catch (e) { mq = null; }
  }
  measure();
  return {
    get size() { return last; },
    invalidate: schedule,
    dispose: function () {
      disposed = true;
      if (raf !== null) { try { win.cancelAnimationFrame(raf); } catch (e) { } raf = null; }
      if (ro) { try { ro.disconnect(); } catch (e) { } ro = null; }
      while (bindings.length) { var b = bindings.pop(); try { b[0].removeEventListener(b[1], b[2]); } catch (e) { } }
    }
  };
}
