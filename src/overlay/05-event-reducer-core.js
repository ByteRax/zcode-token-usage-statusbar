/* RaxBox Foundation Phase II S05：事件归约器核心（specs/raxbox-foundation.md §3.4）。
 * 纯逻辑层：envelope 校验 fail-closed、epoch 生命周期、同事件去重、终态粘滞、gap 标记、
 * 有界状态与退订清理。无 DOM/store/定时器依赖（VM 直测）；速率窗口口径与 turn-stats
 * tracker 同款（≥200ms 跨度、末样本 ≤2s 新），但状态只来自本归约器消费的事件流。
 * 顶层零副作用；经 globalThis.ZUsageEventReducer 暴露（消费方 05-event-reducer-wire）。
 * 隐私边界：事件只含计数与身份（streamId/epoch/seq），不含任何正文/参数/路径。 */
(function () {
  var SCHEMA_MAJOR = 1;
  var KINDS = {
    "stream.epoch": true,        // 可信生命周期代际切换（唯一能换 epoch 的事件）
    "model.output.delta": true,  // 流式输出增量（仅计数，不含文本）
    "turn.terminal": true,       // 轮终态（complete/cancel/fail）——粘滞
  };
  var TERMINAL_OUTCOMES = { complete: true, cancel: true, fail: true };
  var MAX_TURNS = 1024;          // 活跃 turn 状态上限（LRU 逐出，逐出记 gap）
  var MAX_SEEN_EVENTS = 4096;    // event_id 去重表上限（LRU）
  var MAX_METADATA_CHARS = 16384; // metadata 序列化尺寸上限
  var RATE_WINDOW_MS = 2000;     // 末样本新鲜度（与 tracker windowRate 同款）
  var RATE_MIN_SPAN_MS = 200;    // 速率窗最小跨度
  var MAX_SAMPLES = 64;          // 每流速率样本上限（LRU，合并高频 delta）

  function nowMs() {
    return Date.now();
  }

  function createReducer(opts) {
    opts = opts || {};
    var clock = opts.now || nowMs;
    var turns = Object.create(null);   // streamId → 状态（含样本窗与计数）
    var turnOrder = [];                // LRU 逐出序
    var seenEvents = Object.create(null); // event_id → true（LRU）
    var seenOrder = [];
    var currentEpoch = null;
    var epochAt = 0;
    var subscribers = [];
    var disposed = false;
    var stats = {
      accepted: 0, rejectedEnvelope: 0, unknownKind: 0, duplicates: 0,
      staleEpoch: 0, afterTerminal: 0, gaps: 0, evicted: 0, replays: 0,
      epochSwitches: 0,
    };

    function touch(streamId) {
      var i = turnOrder.indexOf(streamId);
      if (i >= 0) turnOrder.splice(i, 1);
      turnOrder.push(streamId);
      while (turnOrder.length > MAX_TURNS) {
        var evict = turnOrder.shift();
        delete turns[evict];
        stats.evicted++;
      }
    }

    function seenHas(id) {
      return Object.prototype.hasOwnProperty.call(seenEvents, id);
    }
    function seenAdd(id) {
      if (seenHas(id)) return;
      seenEvents[id] = true;
      seenOrder.push(id);
      while (seenOrder.length > MAX_SEEN_EVENTS) {
        delete seenEvents[seenOrder.shift()];
      }
    }

    function publish() {
      for (var i = 0; i < subscribers.length; i++) {
        try { subscribers[i](); } catch (e) { /* 订阅者异常不出模块 */ }
      }
    }

    function resetForEpoch(epoch) {
      /* 新 epoch 激活：清理全部旧状态（turns 与 seenEvents 都属旧代——不清 seen
       * 会让新代重放的 event_id 被旧代去重表遮蔽；旧代迟到事件此后按 staleEpoch 丢弃） */
      turns = Object.create(null);
      turnOrder = [];
      seenEvents = Object.create(null);
      seenOrder = [];
      currentEpoch = epoch;
      epochAt = clock();
      stats.epochSwitches++;
    }

    function acceptEnvelope(ev) {
      if (disposed) return false;
      if (!ev || typeof ev !== "object") { stats.rejectedEnvelope++; return false; }
      if (!ev.schema_version || Number(String(ev.schema_version).split(".")[0]) !== SCHEMA_MAJOR) {
        stats.rejectedEnvelope++; return false;
      }
      if (!KINDS[ev.kind]) { stats.unknownKind++; return false; }
      if (ev.epoch == null || typeof ev.streamId !== "string" || !ev.streamId) {
        stats.rejectedEnvelope++; return false;
      }
      if (ev.metadata != null) {
        try {
          if (JSON.stringify(ev.metadata).length > MAX_METADATA_CHARS) {
            stats.rejectedEnvelope++; return false;
          }
        } catch (e) { stats.rejectedEnvelope++; return false; }
      }
      return true;
    }

    function getTurn(streamId, create) {
      var t = Object.prototype.hasOwnProperty.call(turns, streamId) ? turns[streamId] : null;
      if (!t && create) {
        t = { samples: [], chars: 0, seq: -1, gap: false, terminal: null,
              events: 0 };
        turns[streamId] = t;
        touch(streamId);
      }
      if (t) touch(streamId);
      return t;
    }

    function pushSample(t, atMs, chars) {
      t.samples.push({ at: atMs, chars: chars });
      while (t.samples.length > MAX_SAMPLES) t.samples.shift();
    }

    function windowRate(t, now) {
      /* 与 tracker windowRate 同口径：跨度 ≥200ms 且末样本 ≤2s 新才算速率 */
      if (!t.samples.length) return null;
      var last = t.samples[t.samples.length - 1];
      if (now - last.at > RATE_WINDOW_MS) return null;
      var span = last.at - t.samples[0].at;
      if (span < RATE_MIN_SPAN_MS) return null;
      var total = 0;
      for (var i = 1; i < t.samples.length; i++) total += t.samples[i].chars;
      return total * 1000 / span;
    }

    function ingest(ev) {
      if (!acceptEnvelope(ev)) return false;
      // epoch 生命周期：只有 stream.epoch 事件能切换（不透明，不可比较先后——
      // 同值幂等、异值即切换并清状态；绝不允许普通事件改 epoch）
      if (ev.kind === "stream.epoch") {
        seenAdd(String(ev.eventId));
        if (ev.epoch !== currentEpoch) resetForEpoch(ev.epoch);
        publish();
        return true;
      }
      if (ev.epoch !== currentEpoch) { stats.staleEpoch++; return false; }
      var id = String(ev.eventId);
      if (seenHas(id)) { stats.duplicates++; return false; }
      seenAdd(id);
      var t = getTurn(ev.streamId, true);
      if (!t) { stats.rejectedEnvelope++; return false; }   // dispose 后等防御路径
      if (ev.replay) stats.replays++;
      if (ev.kind === "turn.terminal") {
        if (!TERMINAL_OUTCOMES[ev.outcome]) { stats.rejectedEnvelope++; return false; }
        // 终态粘滞：首个终态定格；迟到 terminal 不改写（retry 是新 streamId）
        if (t.terminal == null) t.terminal = ev.outcome;
        t.events++;
        publish();
        stats.accepted++;
        return true;
      }
      // model.output.delta：终态粘滞（终态后运行事件不倒退）；seq 单调 + gap 标记
      if (t.terminal != null) { stats.afterTerminal++; return false; }
      var seq = typeof ev.sequence === "number" && ev.sequence >= 0 ? ev.sequence : null;
      if (seq != null) {
        if (seq <= t.seq) { stats.duplicates++; return false; }
        if (t.seq >= 0 && seq > t.seq + 1) { t.gap = true; stats.gaps++; }
        t.seq = seq;
      }
      var chars = typeof ev.metadata === "object" && ev.metadata &&
        typeof ev.metadata.charsDelta === "number" &&
        isFinite(ev.metadata.charsDelta) && ev.metadata.charsDelta > 0
        ? ev.metadata.charsDelta : 0;
      if (ev.replay) {
        // 回填：计数但不进速率窗（不产尖峰、不发通知）
        t.chars += chars;
        t.events++;
      } else {
        t.chars += chars;
        t.events++;
        pushSample(t, clock(), chars);
      }
      publish();
      stats.accepted++;
      return true;
    }

    function getLiveRate(streamId) {
      if (disposed || currentEpoch == null) return null;
      var t = Object.prototype.hasOwnProperty.call(turns, streamId) ? turns[streamId] : null;
      if (!t || t.terminal != null) return null;
      var rate = windowRate(t, clock());
      if (rate == null) return null;
      return { rate: rate, chars: t.chars, gap: t.gap, epoch: currentEpoch };
    }

    function getTurnState(streamId) {
      var t = Object.prototype.hasOwnProperty.call(turns, streamId) ? turns[streamId] : null;
      if (!t) return null;
      return { chars: t.chars, terminal: t.terminal, gap: t.gap,
               events: t.events, epoch: currentEpoch };
    }

    return {
      ingest: ingest,
      getLiveRate: getLiveRate,
      getTurnState: getTurnState,
      get currentEpoch() { return currentEpoch; },
      subscribe: function (fn) {
        if (disposed || typeof fn !== "function") return function () { };
        subscribers.push(fn);
        var off = function () {
          var i = subscribers.indexOf(fn);
          if (i >= 0) subscribers.splice(i, 1);
        };
        return off;
      },
      stats: function () {
        var out = {};
        for (var k in stats) if (Object.prototype.hasOwnProperty.call(stats, k)) out[k] = stats[k];
        out.openTurns = turnOrder.length;
        out.epoch = currentEpoch;
        return out;
      },
      dispose: function () {
        if (disposed) return;
        disposed = true;
        turns = Object.create(null);
        turnOrder = [];
        seenEvents = Object.create(null);
        seenOrder = [];
        subscribers = [];
      },
    };
  }

  var api = { createReducer: createReducer, KINDS: Object.keys(KINDS),
              MAX_METADATA_CHARS: MAX_METADATA_CHARS, SCHEMA_MAJOR: SCHEMA_MAJOR };
  try {
    globalThis.ZUsageEventReducer = api;
  } catch (e) {
    this.ZUsageEventReducer = api;
  }
})();
