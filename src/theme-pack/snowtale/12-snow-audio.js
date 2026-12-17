function zuSnowCreateBell(win, allowed, res) {
  var context = null, tone = null, gain = null, closed = false;
  function silence() {
    if (tone) {
      tone.onended = null;
      try { tone.stop(); } catch (error) { }
      try { tone.disconnect(); } catch (error) { }
    }
    if (gain) { try { gain.disconnect(); } catch (error) { } }
    tone = null; gain = null;
  }
  function mute() {
    silence();
    var old = context; context = null;
    if (old) {
      try { Promise.resolve(old.close()).catch(function () {}); } catch (error) { }
      if (res) res.add("audioContexts", -1);
    }
  }
  function ring() {
    if (closed || !context || context.state !== "running" || !allowed()) return false;
    try {
      silence();
      var now = context.currentTime;
      tone = context.createOscillator(); gain = context.createGain();
      tone.type = "sine"; tone.frequency.setValueAtTime(880, now);
      tone.frequency.exponentialRampToValueAtTime(660, now + 0.16);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.025, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
      tone.connect(gain); gain.connect(context.destination);
      var playing = tone;
      tone.onended = function () { if (playing === tone) silence(); };
      tone.start(now); tone.stop(now + 0.25); return true;
    } catch (error) { silence(); return false; }
  }
  /* SnowTale Jingle.playSantaArrival (Audio.swift:64-114): a 2.4s celesta arpeggio
   * C5-E5-G5-C6-E6 + G5-C6-G6 with a high sleigh-bell shimmer. Built from the same
   * AudioContext as ring() so there is still only one audio owner. */
  function ringSanta() {
    if (closed || !context || context.state !== "running" || !allowed()) return false;
    try {
      var now = context.currentTime;
      var notes = [[0.00, 0.45, 523.25], [0.14, 0.45, 659.25], [0.28, 0.50, 783.99], [0.42, 0.65, 1046.50],
        [0.62, 0.85, 1318.51], [0.95, 0.35, 783.99], [1.12, 0.40, 1046.50], [1.30, 0.85, 1567.98]];
      notes.forEach(function (note) {
        var start = now + note[0], dur = note[1], freq = note[2];
        var osc = context.createOscillator(), g = context.createGain();
        osc.type = "sine"; osc.frequency.setValueAtTime(freq, start);
        g.gain.setValueAtTime(0.0001, start);
        g.gain.exponentialRampToValueAtTime(0.05, start + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
        osc.connect(g); g.connect(context.destination);
        osc.start(start); osc.stop(start + dur + 0.02);
        osc.onended = function () { try { osc.disconnect(); g.disconnect(); } catch (e) { } };
      });
      return true;
    } catch (error) { return false; }
  }
  async function enable(event) {
    if (closed || context || !event || event.isTrusted !== true || !allowed() || typeof win.AudioContext !== "function") return false;
    var created;
    try {
      created = new win.AudioContext(); context = created;
      if (res) res.add("audioContexts", 1);
      if (created.state !== "running") await created.resume();
      if (closed || context !== created) return false;
      if (ring()) return true;
    } catch (error) { }
    if (context === created) mute();
    return false;
  }
  return { enable: enable, ring: ring, ringSanta: ringSanta, mute: mute, dispose: function () { closed = true; mute(); } };
}
