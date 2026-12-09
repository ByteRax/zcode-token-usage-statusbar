/* RaxBox Performance 2.0 · P2 ADR-P03：实时投影核心（性能事件归约器）。
 * Foundation S05 事件归约器的姊妹实现：同构的 envelope fail-closed 校验、epoch 生命周期、
 * event_id LRU 去重、seq 水位与 gap、终态粘滞、有界采样环——但状态不共用、代码不互引。
 * 差异：epoch 由每条信封自带（本项目没有 stream.epoch 事件），且代际只前进（更大 epoch
 * 切换并清态，更小 epoch 按迟到丢弃，否则 staleEpoch 永远不可观测）；replay 只计数不进
 * 采样环不延 lastAt（回填不产尖峰）；环值＝相邻样本的估算字符速率（charsDelta÷Δt，首样
 * 本无前值不进环），同一分支 500ms 内的后续样本替换末点而不是追加。活动跨度（生成/思考/
 * 工具/子代理/审批）按「同类同时只开一条、end=min(lastAt+1000 保持窗, 关闭时刻)」记账，
 * 已关闭跨度按 maxOpenSpans 上限保留（防单轮长会话无界增长，LRU 丢最旧）。纯逻辑，无
 * DOM/store/定时器依赖（VM 直测）；消费方是 05-perf-projection-wire（派生）与 P3 固定
 * 面板（读取）。顶层零副作用；经 globalThis.ZUsagePerfProjection 暴露。
 * 隐私边界：信封只含计数与身份（source_key/stream_id/epoch/seq），payload 白名单按 kind
 * （additionalProperties:false——多一个键、出现正文/参数/路径/错误文案即整条拒收）。 */
(function () {
  var SCHEMA_MAJOR = 1;
  var KINDS = {
    "turn.started": true,
    "turn.finished": true,
    "request.started": true,       // 请求级事件 core 认、wire 不发（ZCode 实时链路无请求级证据）
    "request.first_chunk": true,
    "request.first_token": true,
    "request.finished": true,
    "request.failed": true,
    "request.retry": true,
    "stream.sample": true,
    "tool.started": true,
    "tool.finished": true,
    "agent.spawned": true,
    "agent.finished": true,
    "approval.waiting": true,
    "approval.resolved": true,
    "context.compacted": true,
    "heartbeat": true,
  };
  var TERMINAL_OUTCOMES = { complete: true, cancel: true, fail: true };
  var ACTIVITIES = { generation: true, thinking: true };
  var TOOL_CLASSES = { terminal: true, file: true, search: true, skill: true, other: true };
  var ACCURACIES = { reported: true, derived: true, estimated: true, unavailable: true };
  var ENVELOPE_KEYS = {   // additionalProperties:false：信封顶层多一个键即整条拒收
    schema_version: 1, source_key: 1, stream_id: 1, epoch: 1, seq: 1, event_id: 1,
    kind: 1, ts_ms: 1, observed_at_ms: 1, accuracy: 1, replay: 1, scope: 1, payload: 1,
  };
  var SCOPE_KEYS = { session_id: 1, turn_id: 1, request_id: 1 };
  /* payload 白名单按 kind：允许出现的键（缺省可缺，多出即拒）。空数组＝只允许空对象。 */
  var PAYLOAD_KEYS = {
    "turn.started": {},
    "turn.finished": { outcome: 1 },
    "request.started": {}, "request.first_chunk": {}, "request.first_token": {},
    "request.finished": {}, "request.failed": {}, "request.retry": {},
    "stream.sample": { charsDelta: 1, activity: 1 },
    "tool.started": { toolClass: 1 }, "tool.finished": { toolClass: 1 },
    "agent.spawned": { childSessionId: 1 }, "agent.finished": { childSessionId: 1 },
    "approval.waiting": {}, "approval.resolved": {},
    "context.compacted": {}, "heartbeat": {},
  };
  var LIMITS = {
    maxSeenEvents: 4096,     // event_id 去重表上限（LRU）
    ringMax: 240,            // 每活跃分支采样环点数上限
    ringWindowMs: 120000,    // 采样环时间窗
    ringMergeMs: 500,        // 窗内后续样本替换末点（不追加）
    maxBranches: 32,         // 全局分支上限（LRU 逐出，逐出计 evicted）
    maxOpenSpans: 64,        // 每分支跨度上限（冻结只给「未关闭 ≤64」；关闭跨度按同上限保留）
  };
  var SPAN_KEEP_MS = 1000;   // 关闭时刻 = min(lastAt + 1000 保持窗, 关闭事件时刻)

  function nowMs() {
    return Date.now();
  }
  function isNonNegInt(v) {
    return typeof v === "number" && isFinite(v) && Math.floor(v) === v && v >= 0;
  }
  function isPlainObject(v) {
    return !!v && typeof v === "object" && typeof v.length !== "number";
  }
  function sameKeySet(obj, table) {
    for (var k in obj) if (!Object.prototype.hasOwnProperty.call(table, k)) return false;
    for (var t in table) if (!Object.prototype.hasOwnProperty.call(obj, t)) return false;
    return true;
  }
  function subsetKeys(obj, table) {
    for (var k in obj) if (!Object.prototype.hasOwnProperty.call(table, k)) return false;
    return true;
  }

  function createProjection(opts) {
    opts = opts || {};
    var clock = opts.now || nowMs;
    var limits = LIMITS;
    if (opts.limits) {
      limits = {};
      for (var lk in LIMITS) limits[lk] = typeof opts.limits[lk] === "number" ? opts.limits[lk] : LIMITS[lk];
    }
    var branches = Object.create(null);   // stream_id → 分支状态（含环与跨度）
    var branchOrder = [];                 // LRU 逐出序
    var seenEvents = Object.create(null); // event_id → true（LRU）
    var seenOrder = [];
    var currentEpoch = null;
    var subscribers = [];
    var disposed = false;
    var stats = {
      accepted: 0, rejectedEnvelope: 0, unknownKind: 0, duplicates: 0,
      staleEpoch: 0, afterTerminal: 0, gaps: 0, evicted: 0, replays: 0,
      epochSwitches: 0,
    };

    function touch(key) {
      var i = branchOrder.indexOf(key);
      if (i >= 0) branchOrder.splice(i, 1);
      branchOrder.push(key);
      while (branchOrder.length > limits.maxBranches) {
        var evict = branchOrder.shift();
        delete branches[evict];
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
      while (seenOrder.length > limits.maxSeenEvents) delete seenEvents[seenOrder.shift()];
    }
    function publish() {
      for (var i = 0; i < subscribers.length; i++) {
        try { subscribers[i](); } catch (e) { /* 订阅者异常不出模块 */ }
      }
    }
    /* 代际只前进：更大 epoch ＝ 新一代（清全部分支与去重表——不清 seen 会让新代重放的
     * event_id 被旧代表遮蔽）；更小 epoch ＝ 已离开代际的迟到事件。 */
    function resetForEpoch(epoch) {
      branches = Object.create(null);
      branchOrder = [];
      seenEvents = Object.create(null);
      seenOrder = [];
      currentEpoch = epoch;
      stats.epochSwitches++;
    }
    function getBranch(key) {
      var b = Object.prototype.hasOwnProperty.call(branches, key) ? branches[key] : null;
      if (!b) {
        b = { chars: 0, terminal: null, gap: false, seq: -1, lastAt: null,
              ring: [], ringAnchorAt: 0, spans: [], open: null, lastSampleAt: null, samples: 0, replays: 0 };
        branches[key] = b;
        touch(key);
      }
      touch(key);
      return b;
    }
    /* 同类同时只开一条：已有开着的同类跨度只延 lastAt。 */
    function openSpan(b, activity, at) {
      var s = b.open ? b.open[activity] : null;
      if (s) { s.lastAt = at; return; }
      s = { activity: activity, start: at, lastAt: at, end: null };
      if (!b.open) b.open = {};
      b.open[activity] = s;
      b.spans.push(s);
      while (b.spans.length > limits.maxOpenSpans) {
        for (var i = 0; i < b.spans.length; i++) {
          if (b.spans[i].end != null) { b.spans.splice(i, 1); break; }   // 只丢已关闭的；全开（≤5 类）不丢
        }
        if (i >= b.spans.length) break;
      }
    }
    function closeSpan(b, activity, at) {
      var s = b.open ? b.open[activity] : null;
      if (!s) return;
      s.lastAt = at;   // 关闭事件同样是该类活动的事件：lastAt 先延到此刻，end 公式才落在关闭时刻
      delete b.open[activity];
      s.end = Math.min(s.lastAt + SPAN_KEEP_MS, at);
      if (s.end < s.start) s.end = s.start;
    }
    function closeAllSpans(b, at) {
      if (!b.open) return;
      for (var a in b.open) {
        var s = b.open[a];
        s.end = Math.min(s.lastAt + SPAN_KEEP_MS, at);
        if (s.end < s.start) s.end = s.start;
      }
      b.open = null;
    }
    /* 环值＝该样本到上一样本的估算速率；首样本无前值不进环；500ms 内替换末点。 */
    function pushSample(b, at, delta) {
      var rate = null;
      if (b.lastSampleAt != null && at > b.lastSampleAt) rate = delta * 1000 / (at - b.lastSampleAt);
      if (rate != null) {
        /* 节流追加（R1 主要 1）：合并窗口的锚点是末点「首次落环」的时刻，窗内后续样本只刷新末点的值、
         * 不动锚点——锚点随替换前移会让窗口永远关不上（逐帧采样下环退化成 1 点），120 秒 × 240 点落空。 */
        var n = b.ring.length;
        if (n > 0 && at - b.ringAnchorAt < limits.ringMergeMs) b.ring[n - 1].value = rate;
        else { b.ring.push({ at: at, value: rate }); b.ringAnchorAt = at; }
      }
      if (b.lastSampleAt == null || at > b.lastSampleAt) b.lastSampleAt = at;
      while (b.ring.length && b.ring[0].at < at - limits.ringWindowMs) b.ring.shift();
      while (b.ring.length > limits.ringMax) b.ring.shift();
    }
    function ringOf(b) {
      var out = [];
      for (var i = 0; i < b.ring.length; i++) out.push({ at: b.ring[i].at, value: b.ring[i].value });
      return out;
    }
    function spansOf(b) {
      var out = [];
      for (var i = 0; i < b.spans.length; i++) {
        var s = b.spans[i];
        out.push({ activity: s.activity, start: s.start, end: s.end != null ? s.end : null });
      }
      return out;
    }
    function branchOut(key) {
      var b = branches[key];
      return { streamId: key,   // 消费方（P3 固定面板）把分支映射回轮用；冻结 §11 A03-3 裁定补
               epoch: currentEpoch, chars: b.chars, terminal: b.terminal, gap: b.gap,
               lastSeq: b.seq, lastAt: b.lastAt,
               estimated: true,   // 本投影全程是估算（估算速率只在终态前有新点，终态后环冻结）
               ring: ringOf(b), spans: spansOf(b),
               stats: { samples: b.samples, replays: b.replays } };
    }

    /* 信封校验 fail-closed：任一层不认识即整条拒收（rejectedEnvelope 或对应计数器）。 */
    function validate(ev) {
      if (!ev || typeof ev !== "object") return false;
      for (var k in ev) if (!ENVELOPE_KEYS[k]) { stats.rejectedEnvelope++; return false; }
      if (!ev.schema_version || Number(String(ev.schema_version).split(".")[0]) !== SCHEMA_MAJOR) {
        stats.rejectedEnvelope++; return false;
      }
      if (!KINDS[ev.kind]) { stats.unknownKind++; return false; }
      if (typeof ev.source_key !== "string" || !ev.source_key ||
          typeof ev.stream_id !== "string" || !ev.stream_id ||
          typeof ev.event_id !== "string" || !ev.event_id) { stats.rejectedEnvelope++; return false; }
      if (!isNonNegInt(ev.epoch) || !isNonNegInt(ev.seq) ||
          !isNonNegInt(ev.ts_ms) || !isNonNegInt(ev.observed_at_ms)) { stats.rejectedEnvelope++; return false; }
      if (!ACCURACIES[ev.accuracy] || typeof ev.replay !== "boolean") { stats.rejectedEnvelope++; return false; }
      if (!isPlainObject(ev.scope) || !sameKeySet(ev.scope, SCOPE_KEYS)) { stats.rejectedEnvelope++; return false; }
      if (!isPlainObject(ev.payload) || !subsetKeys(ev.payload, PAYLOAD_KEYS[ev.kind])) {
        stats.rejectedEnvelope++; return false;
      }
      /* 白名单键的值域：终态必须有合法 outcome；其余键出现即须合法（fail-closed）。 */
      var p = ev.payload;
      if (ev.kind === "turn.finished") {
        if (!TERMINAL_OUTCOMES[p.outcome]) { stats.rejectedEnvelope++; return false; }
      } else if (ev.kind === "stream.sample") {
        if (p.charsDelta != null && !(typeof p.charsDelta === "number" && isFinite(p.charsDelta) && p.charsDelta >= 0)) {
          stats.rejectedEnvelope++; return false;
        }
        if (p.activity != null && !ACTIVITIES[p.activity]) { stats.rejectedEnvelope++; return false; }
      } else if (ev.kind === "tool.started" || ev.kind === "tool.finished") {
        if (p.toolClass != null && !TOOL_CLASSES[p.toolClass]) { stats.rejectedEnvelope++; return false; }
      } else if ((ev.kind === "agent.spawned" || ev.kind === "agent.finished") &&
                 p.childSessionId != null && (typeof p.childSessionId !== "string" || !p.childSessionId)) {
        stats.rejectedEnvelope++; return false;
      }
      return true;
    }

    function ingest(ev) {
      if (disposed) return false;
      if (!validate(ev)) return false;
      /* epoch 生命周期：先于去重——迟到的旧代事件不去污染新代去重表（同 id 新代可再入）。 */
      if (currentEpoch == null || ev.epoch > currentEpoch) resetForEpoch(ev.epoch);
      else if (ev.epoch < currentEpoch) { stats.staleEpoch++; return false; }
      if (seenHas(ev.event_id)) { stats.duplicates++; return false; }
      seenAdd(ev.event_id);
      var b = getBranch(ev.stream_id);
      /* seq 水位：≤水位＝重复投递（id 去重兜不住的换 id 重发），丢弃；跳号标记 gap 照常接受。 */
      if (ev.seq <= b.seq) { stats.duplicates++; return false; }
      if (b.seq >= 0 && ev.seq > b.seq + 1) { b.gap = true; stats.gaps++; }
      b.seq = ev.seq;
      if (ev.replay) {
        /* 回填：计数并累计字符（真实内容量），但不进环、不延 lastAt、不开延跨度（不产尖峰）。 */
        stats.replays++;
        b.replays++;
        if (ev.kind === "stream.sample" && typeof ev.payload.charsDelta === "number") b.chars += ev.payload.charsDelta;
        stats.accepted++;
        publish();
        return true;
      }
      if (ev.kind === "turn.finished") {
        /* 终态粘滞：首个终态定格并收拢全部开着的跨度；迟到终态不改写（可接受，幂等事实）。 */
        if (b.terminal == null) { b.terminal = ev.payload.outcome; closeAllSpans(b, ev.ts_ms); }
        stats.accepted++;
        publish();
        return true;
      }
      if (b.terminal != null) { stats.afterTerminal++; return false; }   // 终态后运行事件不倒退
      var delta = ev.kind === "stream.sample" && typeof ev.payload.charsDelta === "number" ? ev.payload.charsDelta : 0;
      if (ev.kind === "stream.sample") {
        b.chars += delta;
        if (ev.payload.activity) openSpan(b, ev.payload.activity, ev.ts_ms);
        pushSample(b, ev.ts_ms, delta);
        b.samples++;
      } else if (ev.kind === "tool.started") {
        openSpan(b, "tool", ev.ts_ms);
      } else if (ev.kind === "tool.finished") {
        closeSpan(b, "tool", ev.ts_ms);
      } else if (ev.kind === "agent.spawned") {
        openSpan(b, "agent", ev.ts_ms);
      } else if (ev.kind === "agent.finished") {
        closeSpan(b, "agent", ev.ts_ms);
      } else if (ev.kind === "approval.waiting") {
        openSpan(b, "approval", ev.ts_ms);
      } else if (ev.kind === "approval.resolved") {
        closeSpan(b, "approval", ev.ts_ms);
      }
      b.lastAt = ev.ts_ms;
      stats.accepted++;
      publish();
      return true;
    }

    return {
      ingest: ingest,
      branch: function (streamId) {
        if (disposed || typeof streamId !== "string" ||
            !Object.prototype.hasOwnProperty.call(branches, streamId)) return null;
        return branchOut(streamId);
      },
      snapshot: function () {
        var keys = branchOrder.slice().sort(function (a, bkey) {
          var la = branches[a].lastAt, lb = branches[bkey].lastAt;
          return (lb == null ? 0 : lb) - (la == null ? 0 : la);   // lastAt 降序（null 视作最旧）
        });
        var out = [];
        for (var i = 0; i < keys.length && out.length < limits.maxBranches; i++) out.push(branchOut(keys[i]));
        return { epoch: currentEpoch, branches: out, stats: statsOut() };
      },
      stats: statsOut,
      subscribe: function (fn) {
        if (disposed || typeof fn !== "function") return function () { };
        subscribers.push(fn);
        return function () {
          var i = subscribers.indexOf(fn);
          if (i >= 0) subscribers.splice(i, 1);
        };
      },
      dispose: function () {
        if (disposed) return;
        disposed = true;
        branches = Object.create(null);
        branchOrder = [];
        seenEvents = Object.create(null);
        seenOrder = [];
        subscribers = [];
      },
    };
    function statsOut() {
      var out = {};
      for (var k in stats) if (Object.prototype.hasOwnProperty.call(stats, k)) out[k] = stats[k];
      out.openBranches = branchOrder.length;
      return out;
    }
  }

  var api = { createProjection: createProjection, KINDS: Object.keys(KINDS), LIMITS: LIMITS, SCHEMA_MAJOR: SCHEMA_MAJOR };
  try {
    globalThis.ZUsagePerfProjection = api;
  } catch (e) {
    this.ZUsagePerfProjection = api;
  }
})();
