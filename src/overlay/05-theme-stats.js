function zuThemeStatsQueue(client, cryptoApi, clock) {
  var queuedDay = null, backlog = [], draining = false, attempted = false;
  var source = null, sequence = 0, pending = null, sending = false, failed = false, queued = empty(), waiting = [];
  function empty() { return { landedFlakes: 0, snowmenBuilt: 0, cleansCompleted: 0 }; }
  function count() { return queued.landedFlakes + queued.snowmenBuilt + queued.cleansCompleted; }
  function finish(ok) {
    var callbacks = waiting; waiting = [];
    callbacks.forEach(function (callback) { try { callback(ok); } catch (error) { } });
  }
  function flush(done) {
    if (done) waiting.push(done);
    draining = true;
    if (sending) return;
    if (!pending && !backlog.length && !count()) { draining = false; finish(true); return; }
    try {
      if (!source) source = Array.from(cryptoApi.getRandomValues(new Uint8Array(16)), function (byte) { return byte.toString(16).padStart(2, "0"); }).join("");
      if (!pending && backlog.length) {
        var previous = backlog.shift();
        pending = { source: source, seq: ++sequence, day: previous.day, delta: previous.delta };
      }
      if (!pending) { pending = { source: source, seq: ++sequence, day: queuedDay, delta: queued }; queued = empty(); }
      draining = count() > 0;
      var firstAttempt = !attempted;
      attempted = true; sending = true;
      client.stats("add", pending, function (result) {
        sending = false; failed = !result || !result.ok;
        if (failed) {
          if (firstAttempt && result && result.error === "expired_source" && pending.seq > 1) {
            backlog.unshift({ day: pending.day, delta: pending.delta });
            pending = source = null; sequence = 0; attempted = false;
          }
          finish(false); return;
        }
        pending = null; attempted = false;
        if (backlog.length || (count() && (draining || waiting.length || count() >= 64))) flush(); else finish(true);
      });
    } catch (error) { sending = false; failed = true; finish(false); }
  }
  function record(metric) {
    if (!Object.prototype.hasOwnProperty.call(queued, metric)) return;
    var now = clock ? clock() : new Date();
    var day = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
    if ((queuedDay !== day || queued[metric] >= 1000000) && count()) {
      backlog.push({ day: queuedDay, delta: queued });
      queued = empty(); flush();
    }
    queuedDay = day;
    queued[metric]++;
    if (count() % 64 === 0) flush();
    if (metric !== "landedFlakes") flush();
  }
  function query(clear, done) {
    flush(function (ok) {
      if (!ok) { done({ ok: false, error: "unsaved" }); return; }
      client.stats(clear ? "clear" : "get", clear, done);
    });
  }
  return { record: record, flush: flush, query: query, unsaved: function () { return failed || !!pending || backlog.length > 0 || count() > 0; } };
}
