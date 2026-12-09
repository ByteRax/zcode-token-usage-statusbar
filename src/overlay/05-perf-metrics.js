/* RaxBox Performance 2.0 · 指标纯函数（P2 冻结 §3 ＋ P3 冻结 §2/§3 的追踪镜像）。
 * 与 zusage.py 的 _perf_* 区块同名同语义（此处驼峰命名），共用
 * tests/helpers/perf_scenarios.json 的手算期望逐值对账（tests/perf-metrics.test.cjs，
 * 两边各自与期望对账，不做跨语言字符串比较）。全部无 I/O、无全局状态、不提前四舍五入；
 * 「不可用」一律 value=null 并给 reason，真实的 0 单独保留；非有限数与字符串数字一律
 * 不认（isFinite 会把 "1000" 当数，必须先查 typeof）。ES5（var、函数表达式），与
 * 05-event-reducer-core.js 同风格；顶层零副作用，不依赖其它分片；经
 * globalThis.ZUsagePerfMetrics 暴露（P3 的固定面板与追踪消费）。 */
(function () {
  var DEFAULT_GATES = { p10: 10, p50: 10, p90: 30, p95: 100, p99: 500 };
  var EXCLUSIVE_KEYS = ["generation", "waiting", "thinking", "tool", "subagent", "approval", "other",
    "overlap", "unknown"];
  var CATS = { generation: true, waiting: true, thinking: true, tool: true,
    subagent: true, approval: true, other: true };

  function isNum(v) {
    return typeof v === "number" && isFinite(v);
  }

  /* Python int() 的截断语义（向零取整）；负值跨度在校验段已被排除，这里只为墙钟兜底 */
  function trunc(v) {
    return v < 0 ? -Math.floor(-v) : Math.floor(v);
  }

  function bump(map, key) {
    map[key] = (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : 0) + 1;
  }

  /* 统一指标形状（冻结 §2.3 <metric>）：缺失显式 null；reason 只在不可用时非 null。 */
  function metric(value, unit, method, n, accuracy, reason) {
    return { value: value == null ? null : value, unit: unit == null ? null : unit,
      method: method, n: n, accuracy: accuracy, reason: reason == null ? null : reason };
  }

  /* 加权速度（§5）：Σeligible 输出 ×1000 ÷ Σeligible 生成窗口毫秒——绝不平均各条 tps
   * （手算：1000/10s＋1000/2s → 166.666…，不是 300）。rows 认 eligible／output_tokens／
   * gen_ms／ineligible_reason；n=0 → 不可用（no_samples）；method 恒 derived_token_window
   * （与 zusage.py §2.2 history 桶同款钉法）。 */
  function weightedTps(rows) {
    var outSum = 0, msSum = 0, n = 0;
    var excluded = {};
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (row.eligible !== true) {
        bump(excluded, row.ineligible_reason || "unknown");
        continue;
      }
      var out = row.output_tokens, ms = row.gen_ms;
      if (!isNum(out) || !isNum(ms)) { bump(excluded, "non_finite"); continue; }
      outSum += out;
      msSum += ms;
      n++;
    }
    var m = (n > 0 && msSum > 0)
      ? metric(outSum * 1000 / msSum, "tok/s", "derived_token_window", n, "derived")
      : metric(null, "tok/s", "derived_token_window", 0, "unavailable", "no_samples");
    m.eligible = n;
    m.total = n + Object.keys(excluded).reduce(function (acc, k) { return acc + excluded[k]; }, 0);
    m.excluded_by_reason = excluded;
    return m;
  }

  /* 最近秩：第 ceil(n·p/100) 个；min_n 是样本门限，不足显式 null（与 zusage._perf_nearest_rank 同式）。 */
  function nearestRank(sortedVals, p, minN) {
    if (!sortedVals.length) return null;
    if (minN != null && sortedVals.length < minN) return null;
    var rank = Math.ceil(sortedVals.length * p / 100);
    return sortedVals[rank - 1];
  }

  /* 最近秩分位组（冻结 §2.3）：调用方给有序样本，这里不排序、不去重；gates 是
   * {p<基数>: 最小样本数}，键集即输出键集；n 不足 → insufficient_samples，空 → no_samples；
   * 非有限数不认（剔除后再计 n）。unit/method 是通用占位，由调用方按样本族改写。 */
  function percentiles(sortedVals, gates) {
    if (!gates) gates = DEFAULT_GATES;
    var vals = [];
    for (var i = 0; i < sortedVals.length; i++) {
      if (isNum(sortedVals[i])) vals.push(sortedVals[i]);
    }
    var out = {};
    for (var key in gates) {
      if (!Object.prototype.hasOwnProperty.call(gates, key)) continue;
      var value = nearestRank(vals, parseInt(key.slice(1), 10), gates[key]);
      out[key] = value == null
        ? metric(null, null, "unavailable", vals.length, "unavailable",
                 vals.length ? "insufficient_samples" : "no_samples")
        : metric(value, null, "derived", vals.length, "derived");
    }
    return out;
  }

  /* 区间扫线（冻结 §3）：与 zusage._perf_intervals 同一套纪律——同一时刻先处理结束再
   * 处理开始（marks 批内先 −1 后 +1，首尾相接不算重叠也不抬峰值，且峰值与输入顺序
   * 无关）；容器（leaf:false）不进任何量；缺端点/非有限/负值/反向/整段越界逐因排除；
   * 部分越界裁剪并计 clipped；working_ms 是未裁剪原时长之和；九桶之和恒等于 wall。
   * wall 缺失或 hi≤lo 时不修不猜：区间量全 null、桶全 0、working 照给。 */
  function intervals(spans, wall) {
    var exclusive = {};
    for (var k = 0; k < EXCLUSIVE_KEYS.length; k++) exclusive[EXCLUSIVE_KEYS[k]] = 0;
    var excludedCov = {};
    var total = spans.length;
    var containers = 0, eligible = 0, clipped = 0, working = 0;
    var wallMs = null, activeMs = null, overlapMs = null, concurrency = null, peak = null;
    var haveWall = false;
    var lo = 0, hi = 0;
    if (wall != null && isNum(wall[0]) && isNum(wall[1])) {
      lo = trunc(wall[0]);
      hi = trunc(wall[1]);
      wallMs = hi - lo;
      haveWall = hi > lo;
    }
    var seen = {};
    var marks = {};
    var clippedSum = 0;
    for (var i = 0; i < spans.length; i++) {
      var sp = spans[i];
      if (sp.leaf === false) { containers++; continue; }
      var sid = sp.id;
      if (sid != null) {
        if (Object.prototype.hasOwnProperty.call(seen, sid)) { bump(excludedCov, "duplicate_id"); continue; }
        seen[sid] = true;   // 同 id 只保留第一条（无论它本身是否有效）
      }
      var start = sp.start, end = sp.end;
      if (start == null || end == null) { bump(excludedCov, "missing_endpoint"); continue; }
      if (!isNum(start) || !isNum(end)) { bump(excludedCov, "non_finite"); continue; }
      start = trunc(start);
      end = trunc(end);
      if (start < 0 || end < 0) { bump(excludedCov, "negative_span"); continue; }
      if (end < start) { bump(excludedCov, "inverted_span"); continue; }
      if (haveWall && (start >= hi || end <= lo)) { bump(excludedCov, "outside_wall"); continue; }
      eligible++;
      working += end - start;
      if (haveWall) {
        var cs = start > lo ? start : lo;
        var ce = end < hi ? end : hi;
        if (cs < ce) {   // 零长跨度合法但贡献为 0（与 _perf_composition 的裁剪跳过同款）
          if (cs > start || ce < end) clipped++;
          var cat = sp.category;
          if (!Object.prototype.hasOwnProperty.call(marks, cs)) marks[cs] = [];
          marks[cs].push([cat, 1]);
          if (!Object.prototype.hasOwnProperty.call(marks, ce)) marks[ce] = [];
          marks[ce].push([cat, -1]);
          clippedSum += ce - cs;
        }
      }
    }
    if (haveWall) {
      activeMs = 0;
      concurrency = 0.0;
      peak = 0;
      var active = {};
      var prev = lo;
      var times = Object.keys(marks).map(Number).sort(function (a, b) { return a - b; });
      for (var t2 = 0; t2 < times.length; t2++) {
        var t = times[t2];
        if (t > prev) {
          var dt = t - prev;
          var n = 0;
          for (var c in active) {
            if (Object.prototype.hasOwnProperty.call(active, c)) n += active[c];
          }
          if (n > 1) {
            exclusive.overlap += dt;
            activeMs += dt;
          } else if (n === 1) {
            for (var only in active) {
              if (Object.prototype.hasOwnProperty.call(active, only)) break;
            }
            exclusive[CATS[only] ? only : "other"] += dt;
            activeMs += dt;
          } else {
            exclusive.unknown += dt;
          }
        }
        /* 同一时刻先处理结束再处理开始（§5）：结束批后测一次峰值，开始批后再测一次——
         * 首尾相接的两个时刻状态不并存，峰值与输入顺序无关（变异自检钉住此结构）。 */
        for (var b2 = 0; b2 < marks[t].length; b2++) {
          var item = marks[t][b2];
          if (item[1] < 0) {
            active[item[0]] = (Object.prototype.hasOwnProperty.call(active, item[0]) ? active[item[0]] : 0) + item[1];
            if (!active[item[0]]) delete active[item[0]];
          }
        }
        var live = 0;
        for (var c3 in active) {
          if (Object.prototype.hasOwnProperty.call(active, c3)) live += active[c3];
        }
        if (live > peak) peak = live;   // 峰值按活跃跨度数（同类并存也计）
        for (var b3 = 0; b3 < marks[t].length; b3++) {
          var item2 = marks[t][b3];
          if (item2[1] > 0) {
            active[item2[0]] = (Object.prototype.hasOwnProperty.call(active, item2[0]) ? active[item2[0]] : 0) + item2[1];
            if (!active[item2[0]]) delete active[item2[0]];
          }
        }
        live = 0;
        for (var c4 in active) {
          if (Object.prototype.hasOwnProperty.call(active, c4)) live += active[c4];
        }
        if (live > peak) peak = live;
        prev = t;
      }
      if (prev < hi) exclusive.unknown += hi - prev;
      overlapMs = exclusive.overlap;
      concurrency = clippedSum / wallMs;
    }
    var partial = false;
    for (var r in excludedCov) {
      if (Object.prototype.hasOwnProperty.call(excludedCov, r)) { partial = true; break; }
    }
    return {
      wall_ms: wallMs, working_ms: working,
      active_ms: activeMs, overlap_ms: overlapMs,
      concurrency: concurrency, peak_concurrency: peak,
      exclusive_ms: exclusive,
      coverage: { eligible: eligible, total: total, containers: containers,
        clipped: clipped, excluded_by_reason: excludedCov,
        partial: partial || clipped > 0 || !haveWall, wall_missing: wall == null },
    };
  }

  /* 终态比例（§5）：分母＝completed＋error＋cancelled；running/unknown 不进分母，进
   * excluded／excluded_by_reason；取消独立成 cancel，不计入失败。分母 0 → 三个比例
   * null、no_known_terminal（「没有已知终态」不冒充 100%）。非有限数或负数不认（当 0）；
   * attempts 恒 null（本宿主没有 attempt 行）。 */
  function reliability(counts) {
    function cnt(v) {
      return isNum(v) && v >= 0 ? v : 0;
    }
    var completed = cnt(counts.completed), error = cnt(counts.error), cancelled = cnt(counts.cancelled);
    var running = cnt(counts.running), unknown = cnt(counts.unknown);
    var denom = completed + error + cancelled;
    return {
      denominator: denom,
      success: denom ? completed / denom : null,
      failure: denom ? error / denom : null,
      cancel: denom ? cancelled / denom : null,
      excluded: running + unknown,
      excluded_by_reason: { running: running, unknown: unknown },
      attempts: null,
      accuracy: denom ? "derived" : "unavailable",
      reason: denom ? null : "no_known_terminal",
    };
  }

  /* 重试占比（§5）：retry_count 为 null/undefined（列缺席或值为空）是「未知」，不当 0——
   * 进 unknown 单独计数，不进 known 分母；非有限数与负数同样不认。known=0 → 不可用；
   * 只有真算出了占比才算派生成功（与 latest_request 的 r9 先例同款）。 */
  function retryRatio(rows) {
    var known = 0, withRetries = 0, unknown = 0;
    for (var i = 0; i < rows.length; i++) {
      var rc = rows[i].retry_count;
      if (rc != null && isNum(rc) && rc >= 0) {
        known++;
        if (rc > 0) withRetries++;
      } else {
        unknown++;
      }
    }
    var m = known
      ? metric(withRetries / known, "ratio", "derived", known, "derived")
      : metric(null, "ratio", "unavailable", 0, "unavailable", "no_samples");
    m.with_retries = withRetries;
    m.known = known;
    m.unknown = unknown;
    return m;
  }

  /* 任务吞吐（§5）：同范围去重后的总有效输出 ÷ 墙钟——多代理并行时不是模型 TPS，
   * 标签写明是否含子代理。输出缺失或墙钟缺失/≤0 → 不可用，不猜墙钟。 */
  function taskThroughput(outputTokens, wallMs, includesSubagents) {
    var m = (outputTokens != null && isNum(outputTokens) && isNum(wallMs) && wallMs > 0)
      ? metric(outputTokens * 1000 / wallMs, "tok/s", "derived_token_window", 1, "derived")
      : metric(null, "tok/s", "unavailable", 0, "unavailable", "no_samples");
    m.includes_subagents = !!includesSubagents;
    return m;
  }

  /* ===== P3 追踪镜像（冻结 §2/§3）：选区统计与瀑布几何，与 zusage._perf_trace_kpi
   * 同名同语义，共用 perf_scenarios.json 的 trace_kpi 条目对账。路径只在服务端算，
   * 浮层只消费它的结果与本镜像的选区重算。 ===== */

  /* KPI 扫线：框选一段窗口后用本函数重算该段的六桶/峰值/覆盖。纪律与 intervals 一致：
   * 同刻先 end 后 start（峰值不虚高）；≥2 活跃入 overlap（unknown 类并行也是）；
   * working=去重原时长（可 > wall）；active=并集裁剪到墙钟。complete 仅当无截断、
   * 无排除（重复 id／缺端点／非有限／负值／反向／整段越出墙钟）、无裁剪——此时墙内
   * 空档入 unknown_ms 且六桶之和==wall；一旦 partial，空档不入桶（可能有没看到的
   * 活动落在里面，差值=未覆盖，不假全量）。items=[start,end,category(,id)]，wall
   * 缺失或不合法（hi≤lo/非有限，不修不猜）取叶子包络，两皆无 → wall null。 */
  function traceKpi(items, wall, truncated) {
    var buckets = { gen_ms: 0, wait_ms: 0, tool_ms: 0, other_ms: 0, overlap_ms: 0, unknown_ms: 0 };
    var working = 0, peak = 0, bad = false;
    var seen = {};
    var spans = [];
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var ident = item.length > 3 ? item[3] : null;
      if (ident != null) {
        if (Object.prototype.hasOwnProperty.call(seen, ident)) { bad = true; continue; }
        seen[ident] = true;   // 重复 id 只认第一条（与 intervals 同款）
      }
      var start = item[0], end = item[1], cat = item[2];
      if (start == null || end == null || !isNum(start) || !isNum(end)) { bad = true; continue; }
      start = trunc(start);
      end = trunc(end);
      if (start < 0 || end < 0 || end < start) { bad = true; continue; }
      working += end - start;
      var known = cat === "gen" || cat === "wait" || cat === "tool" ||
        cat === "other" || cat === "unknown";
      spans.push([start, end, known ? cat : "other"]);
    }
    var lo = null, hi = null;
    /* 墙钟不合法（给了 wall 但形状/数值/半开序不达标）视同缺墙：退叶子包络并置 partial
     * ——与 zusage._perf_trace_kpi 的 wall_bad 同口径（F1：不修不猜，真实 0 不冒充完整） */
    var wallBad = wall != null &&
      !(wall.length === 2 && isNum(wall[0]) && isNum(wall[1]) && wall[1] > wall[0]);
    if (wall != null && !wallBad) {
      lo = trunc(wall[0]);
      hi = trunc(wall[1]);
    } else if (spans.length) {
      for (var s2 = 0; s2 < spans.length; s2++) {
        if (lo == null || spans[s2][0] < lo) lo = spans[s2][0];
        if (hi == null || spans[s2][1] > hi) hi = spans[s2][1];
      }
    }
    var marks = {};
    for (var m = 0; m < spans.length; m++) {
      var sp = spans[m];
      var cs = sp[0], ce = sp[1];
      if (lo != null) {
        if (cs >= hi || ce <= lo) { bad = true; continue; }   // 整段在墙钟外
        var ncs = cs > lo ? cs : lo;
        var nce = ce < hi ? ce : hi;
        if (ncs > cs || nce < ce) bad = true;                 // clip 部分不冒充真实持续
        cs = ncs;
        ce = nce;
      }
      if (ce > cs) {   // 零长跨度合法但不产生标记
        if (!Object.prototype.hasOwnProperty.call(marks, cs)) marks[cs] = [];
        marks[cs].push([sp[2], 1]);
        if (!Object.prototype.hasOwnProperty.call(marks, ce)) marks[ce] = [];
        marks[ce].push([sp[2], -1]);
      }
    }
    var complete = !bad && !truncated && !wallBad;
    var wallMs = null, activeMs = 0;
    if (lo != null) {
      wallMs = hi - lo;
      var active = {};
      var prev = lo;
      var times = Object.keys(marks).map(Number).sort(function (a, b) { return a - b; });
      for (var t2 = 0; t2 < times.length; t2++) {
        var t = times[t2];
        if (t > prev) {
          var dt = t - prev;
          var n = 0;
          for (var c in active) {
            if (Object.prototype.hasOwnProperty.call(active, c)) n += active[c];
          }
          if (n > 1) {
            buckets.overlap_ms += dt;
            activeMs += dt;
          } else if (n === 1) {
            var only = null;
            for (var c2 in active) {
              if (Object.prototype.hasOwnProperty.call(active, c2)) { only = c2; break; }
            }
            buckets[only + "_ms"] += dt;
            activeMs += dt;
          } else if (complete) {
            buckets.unknown_ms += dt;   // 完整知识下的真空闲；partial 时不假全量
          }
        }
        /* 同刻先 end 后 start：结束批与开始批各测一次峰值（与 intervals 同款结构）。 */
        for (var b2 = 0; b2 < marks[t].length; b2++) {
          var it = marks[t][b2];
          if (it[1] < 0) {
            active[it[0]] = (Object.prototype.hasOwnProperty.call(active, it[0]) ? active[it[0]] : 0) + it[1];
            if (!active[it[0]]) delete active[it[0]];
          }
        }
        var live = 0;
        for (var c3 in active) {
          if (Object.prototype.hasOwnProperty.call(active, c3)) live += active[c3];
        }
        if (live > peak) peak = live;
        for (var b3 = 0; b3 < marks[t].length; b3++) {
          var it2 = marks[t][b3];
          if (it2[1] > 0) {
            active[it2[0]] = (Object.prototype.hasOwnProperty.call(active, it2[0]) ? active[it2[0]] : 0) + it2[1];
            if (!active[it2[0]]) delete active[it2[0]];
          }
        }
        live = 0;
        for (var c4 in active) {
          if (Object.prototype.hasOwnProperty.call(active, c4)) live += active[c4];
        }
        if (live > peak) peak = live;
        prev = t;
      }
      if (prev < hi && complete) buckets.unknown_ms += hi - prev;
    }
    return { wall_ms: wallMs, working_ms: working, active_ms: activeMs,
      buckets: buckets, peak: peak, coverage: complete ? "complete" : "partial" };
  }

  /* 瀑布几何（冻结 §3-5）：x=(ts−root_start)/window_ms 的 0..1 分数坐标，越界钳到
   * [0,1]，端点缺失/非有限的跨度无几何（null 占位）——坐标只来自真实时刻，禁止用
   * 事件索引伪造等时距。window_ms 非有限或 ≤0 → 全 null（不修不猜）。开放端
   * （end null）w=0，是否延伸到窗口右缘由消费方决定。 */
  function waterfallGeometry(spans, rootStart, windowMs) {
    var out = [];
    if (!isNum(rootStart) || !isNum(windowMs) || windowMs <= 0) {
      for (var i = 0; i < spans.length; i++) out.push(null);
      return out;
    }
    function frac(ts) {
      var f = (ts - rootStart) / windowMs;
      return f < 0 ? 0 : f > 1 ? 1 : f;
    }
    for (var j = 0; j < spans.length; j++) {
      var sp = spans[j];
      if (!isNum(sp.start)) { out.push(null); continue; }
      var x1 = frac(sp.start);
      var x2 = isNum(sp.end) ? frac(sp.end) : x1;
      out.push({ x: x1, w: x2 > x1 ? x2 - x1 : 0 });
    }
    return out;
  }

  var api = { metric: metric, weightedTps: weightedTps, percentiles: percentiles,
    intervals: intervals, reliability: reliability, retryRatio: retryRatio,
    taskThroughput: taskThroughput, traceKpi: traceKpi, waterfallGeometry: waterfallGeometry };
  try {
    globalThis.ZUsagePerfMetrics = api;
  } catch (e) {
    this.ZUsagePerfMetrics = api;
  }
})();
