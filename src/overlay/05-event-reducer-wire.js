/* RaxBox Foundation Phase II S05：事件归约器生产接线。
 * 从真实 producer（宿主 store 快照流，经 turn-stats tracker 的同一订阅机制）派生最小
 * metadata 事件（仅计数与身份，无正文/参数/路径），喂给 ZUsageEventReducer；消费方是
 * 状态条主 chip 的生成中速率（08 分片在 zusage3.evSpeed 非显式 false——v754 起缺省开——时读 liveRateFor）。
 * 顶层零副作用；每 store 至多一条 wire（幂等）；detachAll 释放订阅与 tracker；release 放掉单个
 * 句柄的 wire（实例桥每次重绑拿到的都是新的租约句柄，桥解除句柄时须随之放掉——WDA-192）。
 * legacy 链路（tracker 直读）逐字节不变——wire 是旁路 tap，不改变 tracker 输入输出。 */
(function () {
  var reducerApi = null;   // 延迟解析：本分片先于 05-event-reducer-core 加载时也无碍
  var wired = typeof WeakSet === "function" ? new WeakSet() : null;
  var allWires = [];
  var eventSeq = 0;

  function api() {
    if (reducerApi == null) {
      try { reducerApi = globalThis.ZUsageEventReducer || null; } catch (e) { reducerApi = null; }
    }
    return reducerApi;
  }

  function optIn() {
    /* v754 默认开启（opt-out）：缺键/损坏 JSON/偏好形状异常都按开——归约器路径
     * fail-safe（无实时速率时消费端逐字节回 legacy 直读），无需 fail-closed；
     * 仅形状合法偏好里的显式 evSpeed === false 才关。 */
    try {
      var raw = globalThis.localStorage && localStorage.getItem("zusage3");
      if (!raw) return true;
      var prefs = JSON.parse(raw);
      return !(prefs && typeof prefs === "object" && !Array.isArray(prefs) && prefs.evSpeed === false);
    } catch (e) { return true; }
  }

  function turnKeyOf(row) {
    if (!row) return null;
    return (typeof row.productTurnId === "string" && row.productTurnId) ||
      (typeof row.turnId === "string" ? row.turnId : null);
  }

  /* 单 store 的 wire：旁路 tracker（仅派生事件用）+ reducer。裸订阅但接
   * TS.createBudgetRunner（与 subscribeStore 同一规则 12 成本预算）：廉价小窗（<8ms）
   * 仍逐次同步派生；经桥深拷贝快照的大窗会话单次派生很贵时，按 cost×9 合并到尾部
   * 定时器只读最新状态，避免逐 token 帧同步 zuSnapshot 整窗深冻结打满主线程。
   * 仅未显式关闭时挂载（v754 默认开；关闭用户零额外成本），开关变更在
   * 下一次 store 绑定（切会话/重绑）时生效。 */
  function attachStore(store) {
    if (!store || typeof store.getState !== "function" ||
        typeof store.subscribe !== "function") return null;
    if (wired && wired.has(store)) return null;
    if (!optIn()) return null;
    var T = api();
    var TS = globalThis.ZUsageTurnStats || null;
    if (!T || !TS || typeof TS.createTracker !== "function") return null;
    var reducer = T.createReducer();
    var tapTracker = TS.createTracker();
    var lastEpoch = null;
    var lastChars = Object.create(null);   // streamId → 上帧 totalCharacters
    var lastComplete = Object.create(null);
    var lastWindowRows = 0;
    var derive = function () {
      var st = store.getState();
      if (st == null) { detach(); return; }   // wrap 层 inactive 信号（null state）→ 生产自回收
      var snap = st.snapshot;
      if (!snap) return;
      var epoch = snap.logEpoch != null ? String(snap.logEpoch) : null;
      var now = Date.now();
      if (epoch !== lastEpoch) {
        reducer.ingest({ schema_version: "1.0", kind: "stream.epoch",
                         eventId: "epoch:" + epoch + ":" + (++eventSeq),
                         streamId: "*", epoch: epoch, occurredAtMs: now });
        lastEpoch = epoch;
        lastChars = Object.create(null);
        lastComplete = Object.create(null);
      }
      if (epoch == null) return;
      try { tapTracker.ingest(snap, true); } catch (e) { return; }
      var rows = snap.rows && Array.isArray(snap.rows.window) ? snap.rows.window : [];
      lastWindowRows = rows.length;
      // 每 turn 每帧只 get 一次（同 turn 多行先按键折叠——大窗下逐行 get 是
      // 数百倍浪费，R1 审查实测 1212 行窗 ~2.85ms/通知）
      var seen = Object.create(null);
      for (var i = 0; i < rows.length; i++) {
        var key = turnKeyOf(rows[i]);
        if (!key || seen[key]) continue;
        seen[key] = true;
        var view = tapTracker.get(key);
        if (!view) continue;
        var total = typeof view.totalCharacters === "number" ? view.totalCharacters : 0;
        var prev = typeof lastChars[key] === "number" ? lastChars[key] : 0;
        var completeNow = view.complete === true;
        var wasComplete = lastComplete[key] === true;
        if (total > prev) {
          reducer.ingest({ schema_version: "1.0", kind: "model.output.delta",
                           eventId: "d:" + key + ":" + total,
                           streamId: key, epoch: epoch,
                           sequence: total, occurredAtMs: now,
                           replay: view.observedLive === false,
                           metadata: { charsDelta: total - prev } });
        } else if (total < prev) {
          // seq 水位用 total（同代内文本收缩回涨会被拒）——已知降级：该轮
          // 归约器速率静默退 legacy（消费端兜底），spec §3.4 已披露
        }
        if (completeNow && !wasComplete) {
          reducer.ingest({ schema_version: "1.0", kind: "turn.terminal",
                           eventId: "t:" + key + ":complete:" + total,
                           streamId: key, epoch: epoch,
                           outcome: "complete", occurredAtMs: now });
        }
        lastChars[key] = total;
        lastComplete[key] = completeNow;
      }
    };
    var budget = typeof TS.createBudgetRunner === "function"
      ? TS.createBudgetRunner(function () { derive(); }, { shouldBudget: function () { return lastWindowRows > 400; } }) : null;
    var onNotify = budget ? budget.onNotify : derive;
    function detach() {
      if (budget) budget.dispose();
      try { off(); } catch (e) { }
      try { tapTracker.dispose(); } catch (e) { }
      try { reducer.dispose(); } catch (e) { }
      var idx = allWires.indexOf(record);
      if (idx >= 0) allWires.splice(idx, 1);
      if (wired) wired.delete(store);
    }
    var off = store.subscribe(onNotify);
    if (typeof off !== "function") { if (budget) budget.dispose(); return null; }
    var record = { store: store, reducer: reducer, off: off,
                   detach: detach,
                   tapTracker: tapTracker,
                   liveRateFor: function (turnKey) {
                     var r = reducer.getLiveRate(turnKey);
                     return r ? r.rate : null;
                   } };
    if (wired) wired.add(store);
    allWires.push(record);
    return record;
  }

  try {
    globalThis.ZUsageEventReducerWire = {
      /* 实例桥绑 store 后调用（08 分片一处，幂等）；返回 record 或 null */
      ensure: function (store) { return attachStore(store); },
      /* 主 chip 消费点：返回归约器速率（t/s 字符速率）或 null——
       * null=已显式关闭/无实时速率，消费方逐字节走 legacy 路径 */
      liveRateFor: function (turnKey) {
        for (var i = 0; i < allWires.length; i++) {
          var rate = allWires[i].liveRateFor(turnKey);
          if (rate != null) return rate;
        }
        return null;
      },
      stats: function () {
        return allWires.map(function (w) { return w.reducer.stats(); });
      },
      /* v766：实例桥解除某个 store 句柄时调用（08 分片 bridgeDetach）：放掉绑在这个句柄上的 wire（订阅、旁路
       * tracker、归约器）。桥每次重绑拿到的都是新的租约句柄，ensure 的按对象判重挡不住「同一会话、
       * 新句柄」——不在这里放，每次重绑就多一条再也收不到通知的 wire（每日巡检 WDA-192）。
       * 返回是否确有释放；没绑过或已释放返回 false。WeakSet 不可用的降级模式下同一句柄可能挂着多条，
       * 这里只放最后一条（那个模式下「每 store 至多一条」本就不成立；Electron 渲染端恒有 WeakSet）。 */
      release: function (store) {
        for (var i = allWires.length - 1; i >= 0; i--) {
          if (allWires[i].store === store) { allWires[i].detach(); return true; }
        }
        return false;
      },
      detachAll: function () {
        for (var i = allWires.length - 1; i >= 0; i--) {
          try { allWires[i].detach(); } catch (e) { }   // 含 tapTracker.dispose（行对象持正文引用）
        }
        allWires = [];
        wired = typeof WeakSet === "function" ? new WeakSet() : null;
      },
      optIn: optIn,
    };
  } catch (e) { /* 非浏览器环境（VM 测试）由测试侧显式取用内部 */ }
})();
