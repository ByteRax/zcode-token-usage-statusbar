/* 场景音频的唯一所有者（SnowFX 4.1 · F2/F14）：`bell` 设置是**总静音开关**——管场景里的全部声音（堆雪人摇铃、
 * 圣诞老人进场琶音，以及雪球／拆礼／风／铲雪总线声部），不是只管铃铛一项。默认关：不创建 AudioContext；
 * 只有用户可信手势后才创建；关闭／销毁即停掉所有正在响的音（含进场琶音与风声循环源）。
 * 总线全部合成：一份 1 秒白噪声 AudioBuffer 在首次用到时生成一次（不下载、不解码；AudioBuffer 不绑上下文，
 * 静音重建后沿用）；全总线节点总数上限 24，超限安静降级（不排队）；每个一次性声部并发 1 且带冷却。 */
function zuSnowCreateBell(win, allowed, res, wakes) {
  var context = null, tone = null, gain = null, closed = false, voices = 0;
  function audioStart() { if (wakes) wakes.audio++; }   /* IF-R2.0 §4a：音频启动实计 */
  var chorus = [];   /* 进场琶音等一次性的「振荡器＋增益」对：自然结束时自摘；静音／销毁时整批停掉 */
  var VOICE_MAX = 16, NODE_MAX = 24, nodes = 0;   /* 同时在响的振荡器上限 / 全总线节点上限 */
  var noise = null;   /* 1s 白噪声 AudioBuffer：所有噪声声源共用 */
  var wind = null, windLevel = 0;   /* 常驻循环风声 { source, filter, gain }；level ≤0.02 停源不出声 */
  var lastPlayed = { snowball: -1e9, gift: -1e9, plow: -1e9 }, live = { snowball: 0, gift: 0, plow: 0 };
  var fx = [];   /* 在响的一次性声部 { stop }：静音／销毁时整批停掉并断开 */
  /* 冷却（秒，按 AudioContext 时钟）；同时最响 snowball 0.06＋wind 0.05 ≈ 0.11 ≤ 总线 0.12 */
  var EFFECTS = { snowball: { cooldown: 0.12, nodes: 4 }, gift: { cooldown: 0.2, nodes: 4 }, plow: { cooldown: 2, nodes: 3 } };
  function nodeRoom(count) { return nodes + count <= NODE_MAX; }
  function releaseNodes(count) { nodes = Math.max(0, nodes - count); }
  function silence() {
    if (tone) {
      voices--; releaseNodes(2);   /* 铃本身也算一个声部／两个节点：上限按全总线计 */
      tone.onended = null;
      try { tone.stop(); } catch (error) { }
      try { tone.disconnect(); } catch (error) { }
    }
    if (gain) { try { gain.disconnect(); } catch (error) { } }
    tone = null; gain = null;
  }
  function silenceVoices() {
    releaseNodes(2 * chorus.length);
    chorus.splice(0).forEach(function (v) { v.osc.onended = null; try { v.osc.stop(); } catch (e) { } try { v.osc.disconnect(); } catch (e) { } try { v.gain.disconnect(); } catch (e) { } });
  }
  function windStop() {
    if (!wind) return;
    var stopped = wind; wind = null;
    try { stopped.source.onended = null; } catch (error) { }
    try { stopped.source.stop(); } catch (error) { }
    try { stopped.source.disconnect(); } catch (error) { }
    try { stopped.filter.disconnect(); } catch (error) { }
    try { stopped.gain.disconnect(); } catch (error) { }
    releaseNodes(3);
  }
  function mute() {
    windStop();
    fx.splice(0).forEach(function (entry) { try { entry.stop(); } catch (error) { } });
    silence(); silenceVoices(); voices = 0;
    live = { snowball: 0, gift: 0, plow: 0 }; nodes = 0;
    var old = context; context = null;
    if (old) {
      try { Promise.resolve(old.close()).catch(function () {}); } catch (error) { }
      if (res) res.add("audioContexts", -1);
    }
  }
  /* R2 零自唤醒（03-ZERO-WAKE §1「撤销……音频」）：隐藏即停——停掉常驻风声与在响声部，但**保留
   * 上下文**（关了恢复要新的用户手势，违背「保留恢复必需的资源」）。恢复不续期：风声只在下一帧
   * onWind 风强 >0.02 时重建，一次性声部不补播。 */
  function pause() {
    windStop();
    fx.splice(0).forEach(function (entry) { try { entry.stop(); } catch (error) { } });
    silence(); silenceVoices(); voices = 0;
    live = { snowball: 0, gift: 0, plow: 0 };
    return true;
  }
  function ring() {
    if (closed || !context || context.state !== "running" || !allowed() || !nodeRoom(2)) return false;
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
      voices++; nodes += 2;
      var playing = tone;
      tone.onended = function () { if (playing === tone) silence(); };
      tone.start(now); tone.stop(now + 0.25); audioStart(); return true;
    } catch (error) { silence(); voices = Math.max(0, voices - 1); releaseNodes(2); return false; }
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
        if (voices >= VOICE_MAX || !nodeRoom(2)) return;   /* 上限内才发声 */
        var start = now + note[0], dur = note[1], freq = note[2];
        var osc = context.createOscillator(), g = context.createGain();
        osc.type = "sine"; osc.frequency.setValueAtTime(freq, start);
        g.gain.setValueAtTime(0.0001, start);
        g.gain.exponentialRampToValueAtTime(0.05, start + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
        osc.connect(g); g.connect(context.destination);
        var entry = { osc: osc, gain: g }; chorus.push(entry);
        voices++; nodes += 2;
        osc.onended = function () { voices--; releaseNodes(2); var at = chorus.indexOf(entry); if (at >= 0) chorus.splice(at, 1);
          try { osc.disconnect(); g.disconnect(); } catch (e) { } };
        osc.start(start); osc.stop(start + dur + 0.02);
      });
      audioStart();
      return true;
    } catch (error) { return false; }
  }
  function noiseBuffer() {
    if (noise) return noise;
    try {
      var rate = Math.max(3000, Math.min(96000, context.sampleRate || 44100));
      var buffer = context.createBuffer(1, rate, rate), data = buffer.getChannelData(0);
      for (var i = 0, ns = 0x9e3779b9 >>> 0; i < data.length; i++) { ns = (Math.imul(ns, 1664525) + 1013904223) >>> 0; data[i] = ns / 2147483648 - 1; }   /* 种子 LCG：包内不新增 Math.random */
      noise = buffer;
    } catch (error) { noise = null; }
    return noise;
  }
  function noiseSource() {
    var buffer = noiseBuffer();
    if (!buffer) return null;
    try { var source = context.createBufferSource(); source.buffer = buffer; source.loop = false; return source; }
    catch (error) { return null; }
  }
  function envelope(param, at, peak, attack, decay) {
    param.setValueAtTime(0.0001, at);
    param.exponentialRampToValueAtTime(peak, at + attack);
    param.exponentialRampToValueAtTime(0.0001, at + attack + decay);
  }
  function windApply() { if (wind) wind.gain.gain.value = windLevel <= 0.02 ? 0 : windLevel * 0.05; }
  function windStart() {
    if (wind) return true;
    var buffer = noiseBuffer();
    if (!buffer || !nodeRoom(3)) return false;
    try {
      var source = context.createBufferSource(), filter = context.createBiquadFilter(), out = context.createGain();
      source.buffer = buffer; source.loop = true;
      filter.type = "bandpass"; filter.frequency.value = 320; filter.Q.value = 0.6;
      out.gain.value = 0;
      source.connect(filter); filter.connect(out); out.connect(context.destination);
      nodes += 3; wind = { source: source, filter: filter, gain: out };
      windApply();
      source.start();
      return true;
    } catch (error) { windStop(); return false; }
  }
  /* F14：风声循环源（带通噪声），增益随风场 0..1 连续变化；level ≤0.02 停源。
   * R2 零自唤醒：门不过（隐藏／失租／上下文不在）时连已在响的循环源一起停——allowed() 只能挡
   * 新的调度，挡不住已经 start() 的循环源，隐藏后它会在音频线程一直响到底。 */
  function setWind(level) {
    windLevel = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
    if (closed || !context || context.state !== "running" || !allowed()) { windStop(); return false; }
    if (windLevel <= 0.02) { windStop(); return true; }
    if (wind) { windApply(); return true; }
    return windStart();
  }
  function windInput() { return wind ? wind.gain : null; }
  function playSnowball(now) {
    var source = noiseSource(); if (!source) return false;
    var burst = context.createGain(), thump = context.createOscillator(), thumpGain = context.createGain();
    envelope(burst.gain, now, 0.06, 0.006, 0.13);
    source.connect(burst); burst.connect(context.destination);
    thump.type = "sine"; thump.frequency.setValueAtTime(120, now);
    thump.frequency.exponentialRampToValueAtTime(45, now + 0.12);
    envelope(thumpGain.gain, now, 0.05, 0.008, 0.15);
    thump.connect(thumpGain); thumpGain.connect(context.destination);
    nodes += 4; live.snowball = 1;
    var parts = [source, burst, thump, thumpGain], entry = { stop: null }, done = 0;
    var finish = function () {
      if (done++) return;
      var at = fx.indexOf(entry); if (at >= 0) fx.splice(at, 1);
      live.snowball = 0; releaseNodes(4);
      parts.forEach(function (n) { try { n.disconnect(); } catch (e) { } });
    };
    entry.stop = function () {
      source.onended = null; thump.onended = null;
      try { source.stop(); } catch (e) { } try { thump.stop(); } catch (e) { }
      finish();
    };
    source.onended = finish; thump.onended = finish;
    fx.push(entry);
    source.start(now); source.stop(now + 0.15);
    thump.start(now); thump.stop(now + 0.18);
    return true;
  }
  function playGift(now) {
    var oscs = [], gains = [], starts = [];
    /* 拆礼：两音上行 pluck（C5→E5，三角波短包络） */
    [[0, 523.25], [0.09, 659.25]].forEach(function (note) {
      var osc = context.createOscillator(), g = context.createGain();
      osc.type = "triangle"; osc.frequency.setValueAtTime(note[1], now + note[0]);
      envelope(g.gain, now + note[0], 0.045, 0.005, 0.16);
      osc.connect(g); g.connect(context.destination);
      oscs.push(osc); gains.push(g); starts.push(note[0]);
    });
    nodes += 4; live.gift = 1;
    var entry = { stop: null }, done = 0;
    var finish = function () {
      if (done++) return;
      var at = fx.indexOf(entry); if (at >= 0) fx.splice(at, 1);
      live.gift = 0; releaseNodes(4);
      oscs.concat(gains).forEach(function (n) { try { n.disconnect(); } catch (e) { } });
    };
    entry.stop = function () {
      oscs.forEach(function (osc) { osc.onended = null; try { osc.stop(); } catch (e) { } });
      finish();
    };
    oscs.forEach(function (osc) { osc.onended = finish; });
    fx.push(entry);
    oscs.forEach(function (osc, i) { osc.start(now + starts[i]); osc.stop(now + starts[i] + 0.18); });
    return true;
  }
  function playPlow(now) {
    var source = noiseSource(); if (!source) return false;
    var filter = context.createBiquadFilter(), out = context.createGain();
    filter.type = "bandpass"; filter.Q.value = 1.2;
    filter.frequency.setValueAtTime(380, now);
    filter.frequency.linearRampToValueAtTime(1500, now + 0.5);
    filter.frequency.linearRampToValueAtTime(300, now + 1.2);
    envelope(out.gain, now, 0.07, 0.04, 1.16);
    source.connect(filter); filter.connect(out); out.connect(context.destination);
    nodes += 3; live.plow = 1;
    var parts = [source, filter, out], entry = { stop: null }, done = 0;
    var finish = function () {
      if (done++) return;
      var at = fx.indexOf(entry); if (at >= 0) fx.splice(at, 1);
      live.plow = 0; releaseNodes(3);
      parts.forEach(function (n) { try { n.disconnect(); } catch (e) { } });
    };
    entry.stop = function () { source.onended = null; try { source.stop(); } catch (e) { } finish(); };
    source.onended = finish;
    fx.push(entry);
    source.start(now); source.stop(now + 1.25);
    return true;
  }
  /* F14：总线播放入口。autoplay 拒绝（未解锁／未 running）一律返回 false＝安静降级。 */
  function play(name) {
    if (closed || !context || context.state !== "running" || !allowed()) return false;
    if (name === "wind") return windLevel <= 0.02 ? (windStop(), true) : windStart();
    var effect = EFFECTS[name];
    if (!effect || live[name] > 0 || !nodeRoom(effect.nodes) || context.currentTime - lastPlayed[name] < effect.cooldown) return false;
    var now = context.currentTime, started = false;
    try { started = name === "snowball" ? playSnowball(now) : name === "gift" ? playGift(now) : playPlow(now); }
    catch (error) { live[name] = 0; releaseNodes(effect.nodes); started = false; }
    if (started) { lastPlayed[name] = now; audioStart(); }
    return started;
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
      audioStart();   /* 上下文已建立但静默降级：音频启动（上下文创建）已发生，照实计一笔 */
    } catch (error) { }
    if (context === created) mute();
    return false;
  }
  return { enable: enable, ring: ring, ringSanta: ringSanta, mute: mute, pause: pause, play: play, setWind: setWind, windInput: windInput,
    dispose: function () { closed = true; mute(); } };
}
