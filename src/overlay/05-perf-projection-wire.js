/* RaxBox Performance 2.0 · P2 ADR-P03：实时投影生产接线。
 * 从真实会话 store 快照流派生性能事件喂给 ZUsagePerfProjection（05-perf-projection-core，
 * 姊妹归约器的同构 wire——状态不共用、代码不 import）。生命周期按需挂载：bind 只登记
 * （WeakSet，不持强引用、零订阅，无消费者可被 GC；unbind 撤回登记——实例桥解除租约句柄时调用，
 * 桥每次重绑都是新句柄，不撤回计数只增不减，WDA-192）；acquire 引用计数 0→1 才对 store
 * 订阅（经 TS.createBudgetRunner 成本预算：廉价小窗仍同步逐帧，昂贵大窗按规则 12 合并尾部
 * 通知并以 merged=true 入库）并建投影与旁路 tap
 * tracker；release 归 0 即退订并 dispose。store 的 state 为 null（wrap 层 inactive 信号）
 * 时自回收。P2 无界面消费者时全程零订阅零成本（HUD 曲线仍走自己的采样环；第一个消费者
 * 是 P3 固定面板）。wire 只产生 store 里有证据的 10 种事件：请求级（request.*）与
 * heartbeat 无实时证据，不发。
 * 隐私：事件只含计数与身份；工具只发 P1 冻结的类别（terminal/file/search/skill/other，
 * 按工具名精确映射——turn-stats 的 groupClassify 返回的是 chip 分组 explore/terminal/
 * defer 且未导出，perf 事件类别用 P1 白名单表）；不发正文/文件名/命令参数。
 * 顶层零副作用；经 globalThis.ZUsagePerfProjectionWire 暴露（消费方 08 分片一行 bind）。 */
(function () {
  var coreApi = null;      // 延迟解析：本分片先于 core 加载时也无碍
  var bound = typeof WeakSet === "function" ? new WeakSet() : null;
  var boundCount = 0;
  var refCounts = typeof Map === "function" ? new Map() : null;   // store → 消费者计数（挂载期持有强引用）
  var records = [];

  function api() {
    if (coreApi == null) {
      try { coreApi = globalThis.ZUsagePerfProjection || null; } catch (e) { coreApi = null; }
    }
    return coreApi;
  }

  /* 工具类别（P1 perf 冻结的白名单映射，按工具名精确匹配；其余一律 other）。 */
  var TOOL_CLASS_NAMES = {
    Bash: "terminal", bash: "terminal", shell: "terminal", Shell: "terminal", PowerShell: "terminal",
    powershell: "terminal", cmd: "terminal", Terminal: "terminal", execute_command: "terminal", run_terminal_cmd: "terminal",
    Read: "file", read: "file", Edit: "file", edit: "file", Write: "file", write: "file", MultiEdit: "file",
    NotebookEdit: "file", Create: "file", Delete: "file", Move: "file", apply_patch: "file",
    str_replace_editor: "file", view: "file", create_file: "file",
    Grep: "search", grep: "search", Glob: "search", glob: "search", LS: "search", ListDir: "search",
    list_dir: "search", WebSearch: "search", WebFetch: "search", ToolSearch: "search", search_files: "search",
    find_file: "search", file_search: "search", web_search: "search",
    Skill: "skill", skill: "skill", load_skill: "skill",
  };
  function toolClassOf(name) {
    return TOOL_CLASS_NAMES[name] || "other";
  }
  function turnKeyOf(row) {
    if (!row) return null;
    return (typeof row.productTurnId === "string" && row.productTurnId) ||
      (typeof row.turnId === "string" ? row.turnId : null);
  }
  var TOOL_RUNNING = { inputStreaming: 1, pendingApproval: 1, running: 1 };
  /* 宿主 toolCall 行的终态（zcode-protocol-v4 rows.ts 的 status 枚举）。合并帧补齐只认它：
   * 状态缺失或将来新增的中间态不当成已结束。 */
  var TOOL_DONE = { success: 1, error: 1, cancelled: 1 };
  var OUTCOMES = { completedSuccess: "complete", completedInterrupted: "cancel", failed: "fail" };

  function usableStore(store) {
    return !!store && typeof store.getState === "function" && typeof store.subscribe === "function";
  }

  /* 单 store 的挂载记录：投影 + 旁路 tracker + 上帧差分缓存。换代（logEpoch 变化）不发
   * 事件——投影按信封 epoch 自切换（wire 的数字 epoch 是 logEpoch 的单调序号，信封要求
   * 非负整数而宿主 logEpoch 是不透明字符串）；本地缓存全清。 */
  function mount(store) {
    var C = api();
    var TS = globalThis.ZUsageTurnStats || null;
    if (!C || !TS || typeof TS.createTracker !== "function") return null;
    var projection = C.createProjection();
    var tapTracker = TS.createTracker();
    var lastLogEpoch = null;
    var epochSeq = -1;
    var prevChars = Object.create(null);    // turn key → 已见最大 totalCharacters（首见即基线，只记亲历增量）
    var started = Object.create(null);      // turn key → 已发 turn.started
    var completed = Object.create(null);    // turn key → 已发 turn.finished
    var toolRun = Object.create(null);      // turn key → { rowId: { cls, n } }（运行中的工具行，行滑出即视为离开）
    var agentRun = Object.create(null);     // turn key → { childSessionId: { n } }
    var approvalPend = Object.create(null); // turn key → { rowId: { n } }
    var toolSeq = Object.create(null);      // turn key → { rowId: 转移序号 }（单调，跨重入递增——同 id 去重与水位对齐的前提）
    var agentSeq = Object.create(null);     // turn key → { childSessionId: 转移序号 }
    var pendSeq = Object.create(null);      // turn key → { rowId: 转移序号 }
    var compactSeen = Object.create(null);  // turn key → 已发 context.compacted
    var nextSeq = Object.create(null);      // turn key → 分支内单调 seq（信封要求，core 去重兜重复派生）
    var maxRowSeen = Object.create(null);   // turn key → 上次观测帧里的最大行号（预算合并帧补齐工具边沿的判据）
    var obsAt = Object.create(null);        // turn key → 上次观测该轮的时刻
    var toolSpanAt = Object.create(null);   // turn key → 最近一段工具跨度的起点（合并帧补齐防同起点重复用）
    var toolOpen = Object.create(null);     // turn key → core 里这一轮还开着一条工具跨度（最近一条工具事件是 started）
    var lastWindowRows = 0;
    var off = null;
    var dead = false;

    /* at：事件发生时刻（缺省取当前时刻）。只有合并帧补齐的工具边沿会传——它发生在被跳过的帧里。 */
    function emit(view, key, sid, epoch, kind, payload, stableId, accuracy, at) {
      var now = Date.now();
      projection.ingest({
        schema_version: 1, source_key: "overlay:" + sid, stream_id: key,
        epoch: epoch, seq: nextSeq[key] = (typeof nextSeq[key] === "number" ? nextSeq[key] : -1) + 1,
        event_id: stableId, kind: kind, ts_ms: typeof at === "number" ? at : now, observed_at_ms: now,
        accuracy: accuracy, replay: view.observedLive === false,
        scope: { session_id: sid, turn_id: key, request_id: null },
        payload: payload,
      });
    }

    function turnFacts(key, sid, epoch, rows, merged) {
      var view = null;
      try { view = tapTracker.get(key); } catch (e) { return; }
      if (!view) return;
      if (completed[key]) return;   // 终态粘滞从源头做起：终态轮不再派生任何事件（seq 计数与水位保持对齐）
      var prevHigh = maxRowSeen[key], prevAt = obsAt[key];
      var obsNow = Date.now(), high = -1;
      for (var hi = 0; hi < rows.length; hi++) {
        if (rows[hi] && typeof rows[hi].rowId === "number" && rows[hi].rowId > high) high = rows[hi].rowId;
      }
      /* 高水位只增不减：行滑出窗口或分组残缺都不把它拉低，否则下一帧会把见过的行当成新出现的。 */
      if (high >= 0) {
        maxRowSeen[key] = typeof prevHigh === "number" && prevHigh > high ? prevHigh : high;
        obsAt[key] = obsNow;
      }
      var replay = view.observedLive === false;
      if (view.complete !== true && !started[key]) {
        started[key] = 1;
        emit(view, key, sid, epoch, "turn.started", {}, "t:" + key + ":start", "reported");
      }
      var total = typeof view.totalCharacters === "number" ? view.totalCharacters : 0;
      var prev = typeof prevChars[key] === "number" ? prevChars[key] : null;
      if (prev == null) {
        prevChars[key] = total;   // 首见即基线：绑定前的存量不算亲历增量（估算投影只记观测到的增长）
      } else if (total > prev) {
        /* 口径与 S05 wire 同源：totalCharacters 含工具行入参文本（tracker 的速率分子同源），
         * 这里只取其计数，正文与入参内容不出 wire。 */
        var activity = view.phase === "thinking" && view.kinds &&
          typeof view.kinds.indexOf === "function" && view.kinds.indexOf("reasoning") >= 0
          ? "thinking" : "generation";
        emit(view, key, sid, epoch, "stream.sample",
             { charsDelta: total - prev, activity: activity }, "d:" + key + ":" + total, "estimated");
        prevChars[key] = total;   // 只上移（收缩回涨按 seq 水位自然被 core 拒，同 S05 已知降级）
      }
      /* 工具行差分（原始行是唯一的多行证据源：tracker 视图只透出最后一个活动行）。
       * 事件 id 带行级转移序号（toolSeq 单调、跨「完成→再 running」重入递增）：同一行的
       * 多段运行是多个事实，各配各的 id；started/finished 是两条事件，后缀 :end 区分——
       * 共用 id 会让 core 把结束当重复拒掉，水位失配出假 gap。 */
      var run = {};
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        if (r && r.kind === "toolCall" && TOOL_RUNNING[r.status]) run[r.rowId] = toolClassOf(r.toolName);
      }
      var prevRun = toolRun[key];
      var rowId;
      if (prevRun) {
        for (rowId in prevRun) {
          if (!Object.prototype.hasOwnProperty.call(run, rowId)) {
            emit(view, key, sid, epoch, "tool.finished", { toolClass: prevRun[rowId].cls },
                 "w:" + key + ":" + rowId + ":" + prevRun[rowId].n + ":end", "reported");
            toolOpen[key] = false;   // core 的 finished 关掉的是那一条共享的工具跨度
          }
        }
      }
      /* 预算合并帧补齐（只有 merged 才进）：被跳过的中间帧里，一把工具可以从开始到结束都不曾被观测到——
       * 上次观测之后才出现的行（行号大于上次的最大行号）、这次读到已是终态（TOOL_DONE），就是整段落在
       * 缺口里的运行，逐帧差分永远补不回来。这里按行级证据补发一对 started/finished：起点取行自带的
       * startedAt（宿主毫秒时间戳，只认落在上次观测时刻与本次观测时刻之间的值；缺失、非法、过早或来自
       * 未来都按拿不到处理，退回上次观测时刻——那会把起点推后，时长可能低估），终点取下一把补齐工具的
       * 起点或本次观测时刻（上界）；accuracy 记 estimated。同一起点的多把并成一段，只记行号最小那把的
       * 类别（同类跨度同时只开一条，面板行 id 含起点）；与最近一段工具跨度同起点的不另发——那段从上次
       * 观测起一直画到本次观测，已经盖住了它，再发只是让面板多出一条 id 相同的重复行。本轮还有工具跨度
       * 开着时整帧不补：补出来的 started 会被 core 并进那条开着的跨度，紧跟的 finished 把它关掉——仍在
       * 运行的工具被提前截断、之后没有实时行；开着的跨度本来就盖住了缺口里并行的那些运行。只认终态、
       * 不认「非运行态」。同步路径不进这里：小窗行为与此前逐字节一致。 */
      if (merged && typeof prevHigh === "number" && !toolOpen[key]) {
        var fresh = [];
        for (var ti = 0; ti < rows.length; ti++) {
          var tr = rows[ti];
          if (!tr || tr.kind !== "toolCall" || !(tr.rowId > prevHigh) || !TOOL_DONE[tr.status]) continue;
          var raw = typeof tr.startedAt === "number" && isFinite(tr.startedAt) ? Math.floor(tr.startedAt) : NaN;
          fresh.push({ rowId: tr.rowId, cls: toolClassOf(tr.toolName),
                       start: raw >= prevAt && raw <= obsNow ? raw : prevAt });
        }
        if (fresh.length) {
          fresh.sort(function (a, b) { return a.start - b.start || a.rowId - b.rowId; });
          if (!toolSeq[key]) toolSeq[key] = {};
          for (var fj = 0; fj < fresh.length; fj++) {
            var ft = fresh[fj];
            /* 与最近一段工具跨度同起点的不另发（上一把刚补出来的也算最近一段：同一起点的多把自然并成一段） */
            if (toolSpanAt[key] === ft.start) continue;
            var fk = fj + 1;
            while (fk < fresh.length && fresh[fk].start === ft.start) fk++;
            toolSeq[key][ft.rowId] = (toolSeq[key][ft.rowId] || 0) + 1;
            emit(view, key, sid, epoch, "tool.started", { toolClass: ft.cls },
                 "w:" + key + ":" + ft.rowId + ":" + toolSeq[key][ft.rowId], "estimated", ft.start);
            emit(view, key, sid, epoch, "tool.finished", { toolClass: ft.cls },
                 "w:" + key + ":" + ft.rowId + ":" + toolSeq[key][ft.rowId] + ":end", "estimated",
                 fk < fresh.length ? fresh[fk].start : obsNow);
            toolSpanAt[key] = ft.start;   // 补出来的跨度也是「最近一段」：起点恰为本次观测时刻时就是下一帧的回退值。
            /* 取舍：这样补出来的是零长跨度，只盖住一个时刻；下一帧若有工具回退到同一时刻，会被判成同起点
             * 而不另发——那把工具因此不单独成段。条件极苛刻（startedAt 与观测时刻同毫秒，且下一把拿不到
             * startedAt），换来的是面板行 id 不重复。 */
          }
        }
      }
      for (rowId in run) {
        if (!prevRun || !Object.prototype.hasOwnProperty.call(prevRun, rowId)) {
          if (!toolSeq[key]) toolSeq[key] = {};
          toolSeq[key][rowId] = (toolSeq[key][rowId] || 0) + 1;
          run[rowId] = { cls: run[rowId], n: toolSeq[key][rowId] };
          emit(view, key, sid, epoch, "tool.started", { toolClass: run[rowId].cls },
               "w:" + key + ":" + rowId + ":" + run[rowId].n, "reported");
          /* 记 obsNow 而不是 emit 里现取的时刻：回退值 prevAt 取自同一处的 obsAt，两边同源才比得准
           * （真实时钟下两次 Date.now() 可以差 1ms）。 */
          toolSpanAt[key] = obsNow;
          toolOpen[key] = true;
        } else {
          run[rowId] = prevRun[rowId];
        }
      }
      toolRun[key] = run;
      /* 子代理差分（tracker 视图透出全部 running 行的 childSessionId），序号语义同工具行。 */
      var subs = {};
      for (var s = 0; s < view.runningSubagents.length; s++) subs[view.runningSubagents[s].childSessionId] = 1;
      var prevSubs = agentRun[key];
      var childId;
      if (prevSubs) {
        for (childId in prevSubs) {
          if (!Object.prototype.hasOwnProperty.call(subs, childId)) {
            emit(view, key, sid, epoch, "agent.finished", { childSessionId: childId },
                 "a:" + key + ":" + childId + ":" + prevSubs[childId].n + ":end", "reported");
          }
        }
      }
      for (childId in subs) {
        if (!prevSubs || !Object.prototype.hasOwnProperty.call(prevSubs, childId)) {
          if (!agentSeq[key]) agentSeq[key] = {};
          agentSeq[key][childId] = (agentSeq[key][childId] || 0) + 1;
          subs[childId] = { n: agentSeq[key][childId] };
          emit(view, key, sid, epoch, "agent.spawned", { childSessionId: childId },
               "a:" + key + ":" + childId + ":" + subs[childId].n, "reported");
        } else {
          subs[childId] = prevSubs[childId];
        }
      }
      agentRun[key] = subs;
      /* 审批差分：行进入/离开 pendingApproval，序号语义同工具行。行滑出窗口与真正解除不可
       * 分辨，按离开记 resolved（有界记账——否则未决审批的跨度要挂到终态才有界）。 */
      var pend = {};
      for (var p = 0; p < rows.length; p++) {
        var pr = rows[p];
        if (pr && pr.kind === "toolCall" && pr.status === "pendingApproval") pend[pr.rowId] = 1;
      }
      var prevPend = approvalPend[key];
      if (prevPend) {
        for (rowId in prevPend) {
          if (!Object.prototype.hasOwnProperty.call(pend, rowId)) {
            emit(view, key, sid, epoch, "approval.resolved", {}, "p:" + key + ":" + rowId + ":" + prevPend[rowId].n + ":end", "reported");
          }
        }
      }
      for (rowId in pend) {
        if (!prevPend || !Object.prototype.hasOwnProperty.call(prevPend, rowId)) {
          if (!pendSeq[key]) pendSeq[key] = {};
          pendSeq[key][rowId] = (pendSeq[key][rowId] || 0) + 1;
          pend[rowId] = { n: pendSeq[key][rowId] };
          emit(view, key, sid, epoch, "approval.waiting", {}, "p:" + key + ":" + rowId + ":" + pend[rowId].n, "reported");
        } else {
          pend[rowId] = prevPend[rowId];
        }
      }
      approvalPend[key] = pend;
      /* 压缩标记：每轮至多一条（marker 行滑出后 isCompact 翻回，靠 compactSeen 钉住已发事实）。 */
      if (view.isCompact && !compactSeen[key]) {
        compactSeen[key] = 1;
        emit(view, key, sid, epoch, "context.compacted", {}, "c:" + key, "reported");
      }
      if (view.complete === true) {
        completed[key] = 1;
        var outcome = OUTCOMES[view.state];
        if (outcome) emit(view, key, sid, epoch, "turn.finished", { outcome: outcome }, "t:" + key + ":finish", "reported");
      }
    }

    var derive = function (merged) {
      var st;
      try { st = store.getState(); } catch (e) { return; }
      if (st == null) { unmount(); return; }   // wrap 层 inactive 信号（null state）→ 生产自回收
      var snap = st.snapshot;
      if (!snap || typeof snap.logEpoch !== "string") return;
      if (snap.logEpoch !== lastLogEpoch) {
        lastLogEpoch = snap.logEpoch;
        epochSeq++;
        prevChars = Object.create(null); started = Object.create(null); completed = Object.create(null);
        toolRun = Object.create(null); agentRun = Object.create(null); approvalPend = Object.create(null);
        toolSeq = Object.create(null); agentSeq = Object.create(null); pendSeq = Object.create(null);
        compactSeen = Object.create(null); nextSeq = Object.create(null);
        maxRowSeen = Object.create(null); obsAt = Object.create(null);
        toolSpanAt = Object.create(null); toolOpen = Object.create(null);
      }
      var rows = snap.rows && snap.rows.window && typeof snap.rows.window.length === "number" ? snap.rows.window : null;
      if (!rows) return;
      lastWindowRows = rows.length;
      try { tapTracker.ingest(snap, merged === true); } catch (e) { return; }
      var sid = typeof snap.sessionId === "string" ? snap.sessionId : "";
      /* 每 turn 每帧只 get 一次；同一帧的原始行按 key 归组（工具/审批差分要逐行证据）。
       * 归组下标要按「有没有这个键」判，不能写成 `!seen[key]`：下标 0 是假值，落在首组的轮会被再拆一组
       * （第一行一组、其余一组），同一帧对它跑两遍差分——首组的轮里一直在跑的工具每帧先结束后再开，
       * 攒出一串零长跨度；合并帧补齐也会被第二遍的残缺高水位误导。 */
      var seen = Object.create(null);
      var grouped = [];
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (!row || typeof row.turnId !== "string") continue;
        var key = turnKeyOf(row);
        if (!key) continue;
        if (!Object.prototype.hasOwnProperty.call(seen, key)) { seen[key] = grouped.length; grouped.push({ key: key, rows: [] }); }
        grouped[seen[key]].rows.push(row);
      }
      for (var g = 0; g < grouped.length; g++) {
        try { turnFacts(grouped[g].key, sid, epochSeq, grouped[g].rows, merged === true); } catch (e) { /* 单轮失败不阻断其余轮 */ }
      }
    };

    var budget = typeof TS.createBudgetRunner === "function"
      ? TS.createBudgetRunner(function (merged) { derive(merged); }, { shouldBudget: function () { return lastWindowRows > 400; } }) : null;
    var onNotify = budget ? budget.onNotify : derive;
    function unmount() {
      if (dead) return;
      dead = true;
      if (budget) budget.dispose();
      try { if (off) off(); } catch (e) { }
      try { tapTracker.dispose(); } catch (e) { }
      try { projection.dispose(); } catch (e) { }
      var i = records.indexOf(record);
      if (i >= 0) records.splice(i, 1);
      if (refCounts) refCounts.delete(store);
    }
    off = store.subscribe(onNotify);
    if (typeof off !== "function") {
      if (budget) budget.dispose();
      try { tapTracker.dispose(); } catch (e) { }
      try { projection.dispose(); } catch (e) { }
      return null;
    }
    var record = { store: store, projection: projection, off: off, unmount: unmount };
    records.push(record);
    (budget ? budget.onNotify : function () { derive(false); })();
    if (dead) return null;   // 首次派生即自回收（state 已为 null）：不留死记录
    return record;
  }

  try {
    globalThis.ZUsagePerfProjectionWire = {
      /* 实例桥绑 store 后调用（08 分片一行，幂等）。只登记不订阅：无消费者时零成本。 */
      bind: function (store) {
        if (!usableStore(store)) return false;
        if (bound) {
          if (!bound.has(store)) { bound.add(store); boundCount++; }
        }
        return true;
      },
      /* v766：实例桥解除某个 store 句柄时调用（08 分片 bridgeDetach）：撤回 bind 的登记。桥每次重绑都是
       * 新句柄，不撤回则 bound 计数只增不减（每日巡检 WDA-192）。只动登记；消费者仍持有引用的
       * 挂载由它们自己 release。返回是否确有撤回；没登记过或已撤回返回 false。 */
      unbind: function (store) {
        if (!bound || !bound.has(store)) return false;
        bound.delete(store);
        boundCount--;
        return true;
      },
      /* 消费者入口：引用计数 0→1 挂载（未 bind 过的 store 先补登记），返回投影或 null。 */
      acquire: function (store) {
        if (!usableStore(store)) return null;
        if (bound) { if (!bound.has(store)) { bound.add(store); boundCount++; } }
        var n = refCounts ? (refCounts.get(store) || 0) + 1 : 1;
        if (refCounts) refCounts.set(store, n);
        if (n > 1) {
          for (var i = 0; i < records.length; i++) if (records[i].store === store) return records[i].projection;
          return null;
        }
        var record = mount(store);
        if (!record && refCounts) refCounts.set(store, 0);   // 挂载失败不悬空计数
        return record ? record.projection : null;
      },
      release: function (store) {
        if (!usableStore(store) || !refCounts) return;
        var n = (refCounts.get(store) || 0) - 1;
        if (n > 0) { refCounts.set(store, n); return; }
        for (var i = 0; i < records.length; i++) {
          if (records[i].store === store) { records[i].unmount(); return; }   // unmount 里清计数
        }
        refCounts.delete(store);   // 没有挂载记录（挂载失败/已自回收）：直接清
      },
      projectionFor: function (store) {
        for (var i = 0; i < records.length; i++) if (records[i].store === store) return records[i].projection;
        return null;
      },
      detachAll: function () {
        for (var i = records.length - 1; i >= 0; i--) {
          try { records[i].unmount(); } catch (e) { }   // 含 tapTracker/projection dispose
        }
        records = [];
        if (refCounts) refCounts.clear();
        bound = typeof WeakSet === "function" ? new WeakSet() : null;
        boundCount = 0;
      },
      stats: function () {
        var refs = 0;
        if (refCounts) refCounts.forEach(function (n) { refs += n > 0 ? n : 0; });
        return { bound: boundCount, mounted: records.length, refs: refs };
      },
    };
  } catch (e) { /* 非浏览器环境（VM 测试）由测试侧从上下文显式取用 */ }
})();
