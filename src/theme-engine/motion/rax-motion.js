/* RaxMotion — timeline/spring/easing/stagger/squash-stretch with cancellation and
 * reduced-motion. Original implementation; no Prism code. Driven by the FX clock. */
function raxCreateMotion() {
  var tracks = [], nextId = 1, reduced = false, time = 0;
  var ease = {
    linear: function (t) { return t; },
    out: function (t) { return 1 - (1 - t) * (1 - t); },
    in: function (t) { return t * t; },
    inOut: function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; },
    outCubic: function (t) { return 1 - Math.pow(1 - t, 3); },
    outBack: function (t) { var c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); }
  };
  function springStep(x, v, target, stiffness, damping, dt) {
    var force = -stiffness * (x - target) - damping * v;
    v += force * dt;
    return { x: x + v * dt, v: v };
  }
  function cancel(id) {
    for (var i = 0; i < tracks.length; i++) if (tracks[i].id === id) { tracks.splice(i, 1); return true; }
    return false;
  }
  function to(opts) {
    var duration = reduced ? 0 : (opts.duration || 0.3);
    var track = { id: nextId++, kind: "tween", elapsed: 0, duration: duration, easing: ease[opts.ease || "out"] || ease.out,
      from: opts.from, to: opts.to, onUpdate: opts.onUpdate, onComplete: opts.onComplete, stagger: opts.stagger || 0, done: false };
    tracks.push(track);
    if (duration === 0 && track.stagger === 0) { apply(track, 1); track.done = true; tracks.splice(tracks.indexOf(track), 1); }
    return track.id;
  }
  function spring(opts) {
    var track = { id: nextId++, kind: "spring", x: opts.from, v: opts.velocity || 0, target: opts.to,
      stiffness: opts.stiffness || 170, damping: opts.damping || 14, mass: opts.mass || 1,
      onUpdate: opts.onUpdate, onComplete: opts.onComplete, done: false, settle: 0 };
    tracks.push(track);
    return track.id;
  }
  function apply(track, t) {
    var a = track.from, b = track.to, out = {};
    if (typeof a === "number") out = a + (b - a) * track.easing(t);
    else for (var k in b) if (Object.prototype.hasOwnProperty.call(b, k)) out[k] = a[k] + (b[k] - a[k]) * track.easing(t);
    if (track.onUpdate) track.onUpdate(out, t);
  }
  function step(dt) {
    time += dt;
    for (var i = tracks.length - 1; i >= 0; i--) {
      var tr = tracks[i];
      if (tr.kind === "spring") {
        /* fixed sub-steps keep the integrator stable regardless of frame rate */
        var sub = Math.min(4, Math.max(1, Math.ceil(dt / (1 / 120)))), h = dt / sub;
        for (var s = 0; s < sub; s++) { var r = springStep(tr.x, tr.v, tr.target, tr.stiffness, tr.damping, h); tr.x = r.x; tr.v = r.v; }
        if (tr.onUpdate) tr.onUpdate(tr.x);
        if (Math.abs(tr.x - tr.target) < 0.01 && Math.abs(tr.v) < 0.5) {
          tr.settle += dt;
          if (tr.settle > 0.08 || reduced) { if (tr.onUpdate) tr.onUpdate(tr.target); if (tr.onComplete) tr.onComplete(tr.target); tracks.splice(i, 1); }
        } else tr.settle = 0;
        continue;
      }
      if (tr.stagger > 0) { tr.stagger -= dt; continue; }
      tr.elapsed += dt;
      var t = tr.duration <= 0 ? 1 : Math.min(1, tr.elapsed / tr.duration);
      apply(tr, tr.easing(t));
      if (t >= 1) { if (tr.onComplete) tr.onComplete(tr.to); tracks.splice(i, 1); }
    }
  }
  function squashStretch(amount, axis) { return { x: 1 + amount * (axis === "x" ? 1 : -0.6), y: 1 / (1 + amount * (axis === "x" ? 1 : -0.6)) }; }
  return {
    step: step, to: to, spring: spring, cancel: cancel, squashStretch: squashStretch, ease: ease,
    setReduced: function (v) { reduced = !!v; if (reduced) tracks.forEach(function (t) { if (t.kind === "tween") { apply(t, 1); if (t.onComplete) t.onComplete(t.to); } }); tracks = []; },
    get reduced() { return reduced; },
    get active() { return tracks.length; },
    get time() { return time; },
    dispose: function () { tracks = []; }
  };
}
