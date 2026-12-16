function zuThemeStatsQueue(client, cryptoApi, clock, timers) {
  var queuedDay = null, backlog = [], draining = false;   /* R1a-06：attempted 死变量已清（A06-02 去 firstAttempt 门后仅写不读） */
  var source = null, sequence = 0, pending = null, sending = false, failed = false, queued = empty(), waiting = [];
  /* Dual threshold (count + time): entertainment stats must not spawn a store transaction per
   * 64 flakes under dense snowfall. Batches go out at STATS_FLUSH_COUNT records or after
   * STATS_FLUSH_MS with unsaved data; rare special events still flush immediately. */
  var STATS_FLUSH_COUNT = 256, STATS_FLUSH_MS = 30000, STATS_RECEIPT_TIMEOUT_MS = 60000;
  var setTimer = timers && typeof timers.setTimeout === "function" ? timers.setTimeout : null;
  var clearTimer = timers && typeof timers.clearTimeout === "function" ? timers.clearTimeout : null;
  var tickTimer = null;
  function empty() { return { landedFlakes: 0, snowmenBuilt: 0, cleansCompleted: 0 }; }
  function count() { return queued.landedFlakes + queued.snowmenBuilt + queued.cleansCompleted; }
  function armTick() {
    if (!setTimer || tickTimer !== null) return;
    /* 复审 E1：到期失败后数据停在 pending/backlog——tick 必须对「任何未保存状态」保持武装，
     * 否则首次 io_error 之后队列再无事件，120 秒内没有同批次恢复机会。 */
    if (!count() && !pending && !backlog.length) return;
    tickTimer = setTimer(function () {
      tickTimer = null;
      if (count() > 0 || pending || backlog.length) flush();
    }, STATS_FLUSH_MS);
  }
  function disarmTick() {
    if (tickTimer !== null && clearTimer) { try { clearTimer(tickTimer); } catch (error) { } tickTimer = null; }
  }
  function finish(ok) {
    var callbacks = waiting; waiting = [];
    if (!count() && !pending && !backlog.length) disarmTick();
    else armTick();   /* 失败收尾（pending/backlog 残留）同样 re-arm：有界恢复窗口 */
    callbacks.forEach(function (callback) { try { callback(ok); } catch (error) { } });
  }
  function flush(done) {
    if (done) waiting.push(done);
    draining = true;
    if (sending) return;
    if (!pending && !backlog.length && !count()) { draining = false; disarmTick(); finish(true); return; }
    try {
      if (!source) source = Array.from(cryptoApi.getRandomValues(new Uint8Array(16)), function (byte) { return byte.toString(16).padStart(2, "0"); }).join("");
      if (!pending && backlog.length) {
        var previous = backlog.shift();
        pending = { source: source, seq: ++sequence, day: previous.day, delta: previous.delta };
      }
      if (!pending) { pending = { source: source, seq: ++sequence, day: queuedDay, delta: queued }; queued = empty(); }
      draining = count() > 0;
      sending = true;
      /* 2.1 R1b-01（第三种楔死形态：回执丢失型）：传输层回调表（32 FIFO，1Hz 每拍拉 8 条）在
       * 请求在途期间积压满即逐出回调——done 永不到达，sending 永真、tick 不再重发、query 永挂。
       * 回执看门狗（60s＝远大于正常 spawn 往返）超时按 io_error 语义上浮，走既有退避/重 Pin
       * 路径；迟到回执被 answered 门先到先算，双达不再二次进状态机。 */
      var watchdog = null, answered = false;
      if (setTimer) watchdog = setTimer(function () {
        watchdog = null;
        if (answered || !sending) return;
        answered = true;
        sending = false; failed = true;
        finish(false);
      }, STATS_RECEIPT_TIMEOUT_MS);
      client.stats("add", pending, function (result) {
        if (answered) return;   // 看门狗已裁决：迟到回执不再进状态机（pending 已按失败退避）
        answered = true;
        if (watchdog !== null && clearTimer) { try { clearTimer(watchdog); } catch (e) { } watchdog = null; }
        sending = false; failed = !result || !result.ok;
        if (failed) {
          /* 2.1 A06-02：expired_source 是服务端「身份过期」的明确语义，与是否首投无关——
           * 首投瞬时失败（io_error）后 attempted 不复位，旧 firstAttempt 门会把这个唯一
           * 的自愈出口永久闩死（clear 后管线楔死，exp1 场景 A）。保留 seq>1 门：seq=1 批
           * 的重 Pin 走 client 层 admission 删除（A06-01）。 */
          if (result && result.error === "expired_source" && pending.seq > 1) {
            backlog.unshift({ day: pending.day, delta: pending.delta });
            pending = source = null; sequence = 0;
          }
          finish(false); return;
        }
        pending = null;
        if (backlog.length || (count() && (draining || waiting.length || count() >= STATS_FLUSH_COUNT))) flush(); else finish(true);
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
    if (count() >= STATS_FLUSH_COUNT) flush();
    else if (metric !== "landedFlakes") flush();
    else armTick();
  }
  function query(clear, done) {
    flush(function (ok) {
      if (!ok) { done({ ok: false, error: "unsaved" }); return; }
      client.stats(clear ? "clear" : "get", clear, done);
    });
  }
  return { record: record, flush: flush, query: query, unsaved: function () { return failed || !!pending || backlog.length > 0 || count() > 0; } };
}
