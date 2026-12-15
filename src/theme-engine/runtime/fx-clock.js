/* Single requestAnimationFrame loop, fixed-step simulation with bounded catch-up,
 * and a monotonic clock. Wall-clock jumps never accelerate or freeze the scene. */
function raxCreateClock(opts) {
  var win = opts.window, fixedStep = opts.fixedStep || 1 / 60, maxSteps = opts.maxSteps || 4;
  var running = false, frame = null, lastTime = null, accumulator = 0, simTime = 0, disposed = false;
  var onFrame = opts.onFrame, onSim = opts.onSim, onDrift = opts.onDrift;
  function tick(time) {
    frame = null;
    if (disposed || !running) return;
    if (!Number.isFinite(time)) { schedule(); return; }
    if (lastTime === null) lastTime = time;
    var delta = (time - lastTime) / 1000;
    /* Negative or absurd deltas are clamped: no historical catch-up on resume. */
    if (!(delta > 0)) delta = 0;
    if (delta > 0.25) { if (onDrift) onDrift(delta); delta = 0.25; }
    lastTime = time;
    accumulator += delta;
    var steps = 0;
    try {
      while (accumulator >= fixedStep && steps < maxSteps) {
        simTime += fixedStep;
        if (onSim) onSim(fixedStep, simTime);
        accumulator -= fixedStep;
        steps++;
      }
      if (steps === maxSteps && accumulator >= fixedStep) accumulator = 0;  /* drop debt, never spiral */
      if (onFrame) onFrame(delta, time, simTime);
    } catch (e) {
      running = false;
      if (opts.onFault) opts.onFault("frame_error");
      return;
    }
    if (running) schedule();
  }
  function schedule() {
    try { frame = win.requestAnimationFrame(tick); }
    catch (e) { frame = null; running = false; if (opts.onFault) opts.onFault("frame_unavailable"); }
  }
  return {
    start: function () { if (disposed || running) return false; running = true; lastTime = null; accumulator = 0; schedule(); return true; },
    stop: function () { running = false; if (frame !== null) { try { win.cancelAnimationFrame(frame); } catch (e) { } frame = null; } },
    park: function () { lastTime = null; accumulator = 0; },
    get running() { return running; },
    get simTime() { return simTime; },
    get pendingFrame() { return frame !== null; },
    dispose: function () { disposed = true; this.stop(); }
  };
}
