/* 05-diag-perf.js —— 按需 10 秒渲染性能体检（空闲态 0 rAF / 0 Observer / 0 定时器 / 0 DOM 监听）。 */
var __perfDiag = (function () {
  var BURST_MS = 10000;
  var LOAF_MS = 50;
  var SCRIPT_MIN_MS = 16;
  var TOP_N = 5;

  var state = {
    armed: false,
    running: false,
    result: null,
  };
  var activeRun = null;

  function percent(sorted, p) {
    if (!sorted.length) return 0;
    var idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
    return Math.round(sorted[idx] * 10) / 10;
  }

  function verdict(p95, gt100) {
    if (p95 <= 34 && gt100 === 0) return "ok";
    if (p95 <= 90) return "warn";
    return "bad";
  }

  function classifySource(url) {
    var s = String(url || "");
    if (/zusage-overlay|zcode-token-usage-statusbar/i.test(s)) return "zusage";
    if (!s || /^about:client/i.test(s)) return "other";
    return "host";
  }

  function stopRun(commit) {
    var r = activeRun;
    if (!r) return null;
    activeRun = null;
    state.running = false;
    r.stopped = true;
    if (r.timer) clearTimeout(r.timer);
    if (r.rafId && typeof cancelAnimationFrame === "function") {
      try { cancelAnimationFrame(r.rafId); } catch (_) { /* ignore */ }
    }
    if (r.lafObs) {
      try { r.lafObs.disconnect(); } catch (_) { /* ignore */ }
    }
    if (!commit) return null;

    var frames = r.frames.slice().sort(function (a, b) { return a - b; });
    var p95 = percent(frames, 0.95);
    var maxMs = frames.length ? Math.round(frames[frames.length - 1] * 10) / 10 : 0;
    var gt50 = 0;
    var gt100 = 0;
    for (var i = 0; i < frames.length; i++) {
      if (frames[i] >= 50) gt50++;
      if (frames[i] > 100) gt100++;
    }
    var topScripts = [];
    var keys = Object.keys(r.scriptTotals);
    for (var j = 0; j < keys.length; j++) {
      topScripts.push({ source: keys[j], ms: Math.round(r.scriptTotals[keys[j]] * 10) / 10 });
    }
    topScripts.sort(function (a, b) { return b.ms - a.ms; });
    if (topScripts.length > TOP_N) topScripts.length = TOP_N;

    state.result = {
      verdict: verdict(p95, gt100),
      durationMs: Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - r.startedAt),
      frameCount: frames.length,
      p95Ms: p95,
      maxMs: maxMs,
      gt50: gt50,
      gt100: gt100,
      lafSupported: r.lafSupported,
      lafCount: r.lafCount,
      styleAndLayoutMs: Math.round(r.styleAndLayoutMs * 10) / 10,
      attribution: {
        zusage: Math.round(r.attr.zusage * 10) / 10,
        host: Math.round(r.attr.host * 10) / 10,
        other: Math.round(r.attr.other * 10) / 10,
      },
      topScripts: topScripts,
      jumps: r.jumps,
    };
    return state.result;
  }

  function startBurst(durationMs) {
    if (activeRun) stopRun(false);
    state.armed = false;
    state.running = true;
    var ms = Math.max(500, Math.min(30000, Number(durationMs) || BURST_MS));
    var nowFn = function () { return typeof performance !== "undefined" ? performance.now() : Date.now(); };
    var r = {
      startedAt: nowFn(),
      frames: [],
      lastRaf: 0,
      rafId: 0,
      timer: 0,
      stopped: false,
      lafSupported: false,
      lafCount: 0,
      styleAndLayoutMs: 0,
      attr: { zusage: 0, host: 0, other: 0 },
      scriptTotals: Object.create(null),
      jumps: 0,
      lafObs: null,
    };
    activeRun = r;

    if (typeof requestAnimationFrame === "function") {
      var tick = function (t) {
        if (r.stopped) return;
        if (r.lastRaf > 0) {
          var dt = t - r.lastRaf;
          if (dt >= 0 && dt < 60000) r.frames.push(dt);
        }
        r.lastRaf = t;
        r.rafId = requestAnimationFrame(tick);
      };
      r.rafId = requestAnimationFrame(tick);
    }

    if (typeof PerformanceObserver === "function") {
      try {
        r.lafObs = new PerformanceObserver(function (list) {
          var entries = list.getEntries();
          for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            if ((Number(e.duration) || 0) < LOAF_MS) continue;
            r.lafCount++;
            if (e.styleAndLayoutStart && e.startTime !== undefined) {
              var frameEnd = Number(e.startTime) + Number(e.duration);
              var sl = Math.max(0, frameEnd - Number(e.styleAndLayoutStart));
              if (Number.isFinite(sl)) r.styleAndLayoutMs += sl;
            }
            var scripts = e.scripts || [];
            for (var s = 0; s < scripts.length; s++) {
              var sc = scripts[s];
              var d = Number(sc && sc.duration) || 0;
              if (d < SCRIPT_MIN_MS) continue;
              var url = (sc && sc.sourceURL) || "";
              var bucket = classifySource(url);
              r.attr[bucket] += d;
              var label = url || "(anonymous)";
              r.scriptTotals[label] = (r.scriptTotals[label] || 0) + d;
            }
          }
        });
        r.lafObs.observe({ type: "long-animation-frame", buffered: false });
        r.lafSupported = true;
      } catch (_) {
        r.lafObs = null;
      }
    }

    r.timer = setTimeout(function () { stopRun(true); }, ms);
    if (r.timer && typeof r.timer.unref === "function") r.timer.unref();
    return true;
  }

  function arm() {
    state.armed = true;
    return true;
  }

  function cancel() {
    state.armed = false;
    stopRun(false);
    return true;
  }

  function onChatView() {
    if (state.armed && !state.running) return startBurst(BURST_MS);
    return false;
  }

  function getSummary() {
    var r = state.result;
    if (!r) return "";
    return [
      "RaxBox Render-Perf Checkup (desensitized)",
      "verdict=" + r.verdict + " p95=" + r.p95Ms + "ms max=" + r.maxMs + "ms frames=" + r.frameCount,
      "gt50=" + r.gt50 + " gt100=" + r.gt100 + " laf=" + r.lafCount + " jumps=" + r.jumps,
      "attrib(ms): zusage=" + r.attribution.zusage + " host=" + r.attribution.host + " other=" + r.attribution.other,
    ].join("\n");
  }

  function copySummary() {
    var text = getSummary();
    if (!text) return false;
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try { navigator.clipboard.writeText(text); return true; } catch (_) { /* fallback */ }
    }
    return text;
  }

  var api = {
    arm: arm,
    cancel: cancel,
    onChatView: onChatView,
    startBurst: startBurst,
    stop: function () { return stopRun(true); },
    getState: function () { return { armed: state.armed, running: state.running, hasResult: !!state.result }; },
    getResult: function () { return state.result; },
    getSummary: getSummary,
    copySummary: copySummary,
    classifySource: classifySource,
    verdict: verdict,
  };
  try {
    if (typeof window !== "undefined") window.__zusagePerfDiag = api;
  } catch (_) { /* ignore */ }
  return api;
})();
