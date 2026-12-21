/* Geometry cache: ResizeObserver + DPR watcher, never per-frame getBoundingClientRect. */
function raxCreateResize(opts) {
  var win = opts.window, el = opts.element, onResize = opts.onResize, raf = null, disposed = false, bindings = [];
  var last = { width: 0, height: 0, dpr: 0 }, ro = null, mq = null, resBinding = null;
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
  /* The resolution query only fires for the DPR it was created at: after each change it is recreated for
   * the new value, so a second move between displays (1 → 1.25 → 2) is still seen. The binding record is
   * reused so dispose() removes the listener from whichever query is current. */
  function watchResolution() {
    if (typeof win.matchMedia !== "function") return;
    try { mq = win.matchMedia("(resolution: " + (win.devicePixelRatio || 1) + "dppx)"); } catch (e) { mq = null; return; }
    if (!mq) return;
    if (!resBinding) { resBinding = [mq, "change", onResolution]; bindings.push(resBinding); } else resBinding[0] = mq;
    mq.addEventListener("change", onResolution);
  }
  function onResolution() { try { mq.removeEventListener("change", onResolution); } catch (e) { } schedule(); watchResolution(); }   /* 旧查询上的监听当场摘掉 */
  watchResolution();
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
