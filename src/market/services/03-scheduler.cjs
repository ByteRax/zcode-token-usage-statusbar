/* services/03-scheduler.cjs —— 需求租约、自续约定时器、优先级、并发闸、deadline、降频。
 * - 自续约定时器：所有周期行为在 tick 结算后 setTimeout 续约；没有 per-subscriber
 *   setInterval（D15）；disable()/dispose() 同步清空待触发定时器。
 * - 需求租约：demand.expiresAt 过期即回收；unsubscribe 立即回收；订阅数 ≤64。
 * - 优先级：priority=0（前台）先于 1（后台）；并发闸内交替放行避免后台饥饿。
 * - 并发闸：全局 4、单源 2，覆盖 UI / 手动刷新（MCP 消费方已移除）。
 * - 降频：hidden 暂停；background TTL×4；同一资产连续 3 次刷新 providerTimestamp 无前进
 *   → 间隔 ×2，上限 15min，恢复前进立即还原。
 * - 睡眠恢复：时钟跳变 >60s 后合并到期排程为一次，不补发积压。
 * - 开市感知（LK-11/C7，2026-12-16）：轮换类能力族（MKT_ROTATION_CAPABILITIES）在目标市场全部闭市时
 *   冻结 due 采集——订阅保留、nextAt 按 marketClosedRecheckMs 复查，开市自动恢复；时钟 unknown/缺失
 *   fail-open 不冻结；披露类不在族内照常采集。钩子可注入（opts.marketClock），缺省=引擎 trading.clock。 */
"use strict";

/* 并发闸（全局 4 / 单源 2）：acquire 返回 Promise<{ok:true} | {ok:false, reason}>；
 * release 唤醒下一个等待者。优先级：前台优先，但每两次放行至少让一次给后台（避免饥饿）。
 * ADR D22（2026-12-06）：
 * - 队列硬上限 MKT_LIMITS.queueMax（64）：满时新请求即时 {ok:false, reason:"queue-full"}，不入队无限等；
 * - waiter 可取消、有绝对到期：携带 deadlineAt 与 AbortSignal，等待期间取消/到点即从队列移除并
 *   即时结算（reason "cancelled" / "deadline"），不得等闸位腾出才结算；
 * - 到期定时器结算后一律清理并 unref，不留挂起句柄。 */
function mktCreateGates(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const globalLimit = MKT_LIMITS.concurrency.global;
  const perProviderLimit = MKT_LIMITS.concurrency.perProvider;
  let globalUsed = 0;
  const perProvider = new Map();
  const waiters = [];
  let lastWakeWasForeground = false;

  /* 从队列移除一个 waiter：清到期定时器与取消监听；返回 false 表示已不在队列（已结算/已放行）。 */
  function dropWaiter(w) {
    const i = waiters.indexOf(w);
    if (i < 0) return false;
    waiters.splice(i, 1);
    if (w.timer) { clearTimeout(w.timer); w.timer = null; }
    if (w.signal && w.onAbort) {
      try { w.signal.removeEventListener("abort", w.onAbort); } catch (e) { /* 旧宿主 signal */ }
      w.onAbort = null;
    }
    return true;
  }

  function settleWaiter(w, result) {
    if (!dropWaiter(w)) return;
    try { w.resolve(result); } catch (e) { /* 自吞 */ }
  }

  function pump() {
    while (globalUsed < globalLimit && waiters.length) {
      /* 只考虑「该源还有空位」的等待者；优先级：前台优先，但每两次放行至少让一次给后台。 */
      const eligible = [];
      for (let i = 0; i < waiters.length; i++) {
        if ((perProvider.get(waiters[i].providerId) || 0) < perProviderLimit) eligible.push(i);
      }
      if (!eligible.length) break;
      const hiList = eligible.filter((i) => waiters[i].priority === 0);
      const bgList = eligible.filter((i) => waiters[i].priority === 1);
      let idx;
      if (hiList.length && bgList.length) idx = lastWakeWasForeground ? bgList[0] : hiList[0];
      else if (hiList.length) idx = hiList[0];
      else idx = bgList[0];
      lastWakeWasForeground = waiters[idx].priority === 0;
      const w = waiters.splice(idx, 1)[0];
      if (w.timer) { clearTimeout(w.timer); w.timer = null; }
      if (w.signal && w.onAbort) {
        try { w.signal.removeEventListener("abort", w.onAbort); } catch (e) { /* 旧宿主 signal */ }
        w.onAbort = null;
      }
      globalUsed++;
      perProvider.set(w.providerId, (perProvider.get(w.providerId) || 0) + 1);
      try { w.resolve({ ok: true }); } catch (e) { /* 自吞 */ }
    }
  }

  function acquire(providerId, priority, waiterOpts) {
    const wo = waiterOpts == null ? {} : waiterOpts;
    return new Promise((resolve) => {
      /* 已取消的 signal：不入队，立即结算。 */
      if (wo.signal && wo.signal.aborted) { resolve({ ok: false, reason: "cancelled" }); return; }
      /* 队列硬上限（ADR D22）：满即拒，不计诊断以外的代价。 */
      if (waiters.length >= MKT_LIMITS.queueMax) { resolve({ ok: false, reason: "queue-full" }); return; }
      const w = { providerId, priority: priority === 1 ? 1 : 0, resolve, signal: wo.signal || null, deadlineAt: wo.deadlineAt != null ? wo.deadlineAt : null, timer: null, onAbort: null };
      waiters.push(w);
      if (wo.signal) {
        w.onAbort = () => settleWaiter(w, { ok: false, reason: "cancelled" });
        wo.signal.addEventListener("abort", w.onAbort, { once: true });
      }
      if (w.deadlineAt != null) {
        /* 绝对到期：到点即从队列移除并结算，不等闸位；结算后定时器清理。 */
        w.timer = setTimeout(() => settleWaiter(w, { ok: false, reason: "deadline" }), Math.max(0, w.deadlineAt - now()));
        if (w.timer && typeof w.timer.unref === "function") w.timer.unref();
      }
      pump();
    });
  }

  function release(providerId) {
    const n = perProvider.get(providerId) || 0;
    if (n > 0) perProvider.set(providerId, n - 1); else perProvider.set(providerId, 0);
    if (globalUsed > 0) globalUsed--;
    pump();
  }

  /* 停用：放行全部等待者（它们过代际检查后自行以 cancelled 收场），不留挂起句柄。 */
  function cancelAll() {
    const list = waiters.splice(0, waiters.length);
    for (const w of list) {
      if (w.timer) { clearTimeout(w.timer); w.timer = null; }
      if (w.signal && w.onAbort) {
        try { w.signal.removeEventListener("abort", w.onAbort); } catch (e) { /* 旧宿主 signal */ }
        w.onAbort = null;
      }
      try { w.resolve({ ok: false, reason: "cancelled" }); } catch (e) { /* 自吞 */ }
    }
    lastWakeWasForeground = false;
  }

  /* 单源中止（ADR D24）：移除该源的全部排队 waiter 并按 provider 级取消结算（其它源不动）。
   * reason="provider-cancelled"：路由器把它映射为「该候选跳过换下一候选」——不是管线级取消；
   * 旧实现按 "cancelled" 结算会被当成整批/整链收场（兄弟组孤儿请求、白耗预算）。 */
  function cancelProvider(providerId) {
    for (const w of waiters.slice()) {
      if (w.providerId === providerId) settleWaiter(w, { ok: false, reason: "provider-cancelled" });
    }
  }

  function stats() {
    const providers = {};
    for (const [k, v] of perProvider) if (v > 0) providers[k] = v;
    return { global: globalUsed, providers };
  }
  function waiting() { return waiters.length; }

  return { acquire, release, cancelAll, cancelProvider, stats, waiting };
}

function mktCreateScheduler(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const collectDue = opts && typeof opts.collectDue === "function" ? opts.collectDue : null;
  const intervalFor = opts && typeof opts.intervalFor === "function" ? opts.intervalFor : () => MKT_TTL.chipMs;
  /* LK-11/C7（2026-12-16）：开市感知钩子——marketClock(exchange, nowMs) 返回交易时钟快照（含 status）或 null。
   * 缺省＝引擎本地交易时钟（core/06 mktGetTradingClock，零请求、IANA/DST 感知）；测试注入假钟。
   * 桩作用域没有 core 层（无 mktGetTradingClock）→ 钩子为 null：fail-open 不冻结。 */
  const marketClock = opts && typeof opts.marketClock === "function"
    ? opts.marketClock
    : (typeof mktGetTradingClock === "function" ? mktGetTradingClock : null);
  let timer = null;
  let disposed = false;
  let lastTickAt = now();
  const demands = new Map();   // subscriberId → demand
  const nextAt = new Map();    // "capability|instrumentId" → epoch ms（发出后置为将来）
  const stalls = new Map();    // "capability|instrumentId" → {lastTs, missed}

  /* 轮换类能力族的目标市场（LK-11）：market.breadth / sector.list 是 A 股能力（参数枚举 market:["CN"]、
   * taxonomy THS|EM 皆沪深日历管辖）→ 固定 SSE；逐资产能力按目录 exchange 查时钟（SZSE→SSE、NYSE/NASDAQ→US
   * 别名随 core/06 别名表）。目录外资产 / 时钟不支持的交易所（THS/EM、fund 的 OTC 语义另议）→ 空数组 fail-open。 */
  function rotationExchangesOf(capability, instrumentId) {
    if (capability === "market.breadth" || capability === "market.hotTheme" || capability === "sector.list") return ["SSE"];   // hotTheme 也是 A 股能力（emdatah5 NXFXB 族，加固波补齐闭市冻结映射）
    const ins = typeof mktInstrumentOf === "function" && instrumentId != null && instrumentId !== "" ? mktInstrumentOf(instrumentId) : null;
    const ex = ins && ins.exchange != null ? String(ins.exchange).trim().toUpperCase() : "";
    return ex ? [ex] : [];
  }

  /* 闭市冻结判定（只对 MKT_ROTATION_CAPABILITIES）：目标市场时钟全部已知且全部 "closed" 才冻结；
   * unknown / 任一未闭市 / 钩子缺失 → 照常采集（fail-open，有限节拍兜底，见 tick）。 */
  function rotationFrozenAt(capability, instrumentId, t) {
    if (!marketClock) return false;
    if (MKT_ROTATION_CAPABILITIES.indexOf(capability) < 0) return false;
    const exchanges = rotationExchangesOf(capability, instrumentId);
    if (!exchanges.length) return false;
    for (const ex of exchanges) {
      let c = null;
      try { c = marketClock(ex, t); } catch (e) { c = null; }
      if (!c || c.status !== "closed") return false;   // unknown / open / break / pre / post 都不冻结
    }
    return true;
  }

  function setDemands(map) {
    demands.clear();
    for (const [k, v] of map) demands.set(k, v);
    scheduleNext();
  }

  function clearDemands() {
    demands.clear();
    nextAt.clear();
    stalls.clear();
    if (timer) { clearTimeout(timer); timer = null; }
  }

  /* V4：间隔回调签名 intervalFor(capability, id, demand)——同一能力可按标的/需求区分（高频标的走短间隔）。
     降频倍率始终以「该键自己的基础间隔」为底，不会因为换了需求把上限算错。 */
  function stallFactor(capability, missedCount, id, demand) {
    if (missedCount < MKT_LIMITS.backoff.stallThreshold) return 1;
    const doublings = Math.floor(missedCount / MKT_LIMITS.backoff.stallThreshold);
    const base = Math.max(1000, intervalFor(capability, id || undefined, demand));
    return Math.min(MKT_LIMITS.backoff.maxIntervalMs / base, Math.pow(MKT_LIMITS.backoff.factor, doublings));
  }

  function intervalForKey(capability, id, demand) {
    const base = Math.max(1000, intervalFor(capability, id || undefined, demand));
    const s = stalls.get(capability + "|" + id);
    const missed = s ? s.missed : 0;
    return Math.min(MKT_LIMITS.backoff.maxIntervalMs, base * stallFactor(capability, missed, id, demand));
  }

  /* tick：收集到期工作并逐项发出（collectDue 回调 facade）；发出即把 nextAt 推到下一周期，
   * 不等结算——在途由并发闸与 SingleFlight 兜住。睡眠恢复（时钟大步进）天然合并为一次。 */
  function tick() {
    if (disposed) return;
    const t = now();
    const jumped = t - lastTickAt > MKT_LIMITS.sleepJumpMs;   // 合并到期排程，不补发积压
    lastTickAt = t;
    if (timer) { clearTimeout(timer); timer = null; }
    if (!collectDue) return;
    /* 过期租约回收 */
    for (const [sid, d] of demands) {
      if (d.expiresAt != null && d.expiresAt <= t) demands.delete(sid);
    }
    const due = [];
    for (const d of demands.values()) {
      if (disposed) break;
      if (d.visibility === "hidden") continue;               // hidden 暂停采集
      if (!Array.isArray(d.capabilities)) continue;
      for (const cap of d.capabilities) {
        const ids = Array.isArray(d.ids) && d.ids.length ? d.ids : [null];
        for (const id of ids) {
          const key = cap + "|" + (id == null ? "" : id);
          let at = nextAt.get(key);
          if (at === undefined) at = 0;                      // 新订阅：首个周期立即
          if (at <= t) {
            /* LK-11/C7：轮换类闭市冻结——不采集（订阅保留），nextAt 推到复查节拍；开市后 ≤60s 内下一拍恢复。
             * 闭市期间 scheduleNext 的 minAt 仍由该键撑住，定时器不会空转（不引入 busy loop）。 */
            if (rotationFrozenAt(cap, id, t)) { nextAt.set(key, t + MKT_TTL.marketClosedRecheckMs); continue; }
            const interval = intervalForKey(cap, id == null ? "" : id, d) * (d.visibility === "background" ? MKT_TTL.backgroundMultiplier : 1);
            nextAt.set(key, t + interval);
            due.push({ demand: d, capability: cap, instrumentId: id });
          }
        }
      }
    }
    if (due.length) {
      try { collectDue(due); } catch (e) { /* 回调自吞，排程继续 */ }
    }
    scheduleNext();
  }

  function scheduleNext() {
    if (disposed) return;
    if (timer) { clearTimeout(timer); timer = null; }
    if (!demands.size) return;
    const t = now();
    let minAt = Infinity;
    for (const d of demands.values()) {
      if (d.visibility === "hidden") continue;
      if (d.expiresAt != null && d.expiresAt <= t) continue;
      if (!Array.isArray(d.capabilities)) continue;
      for (const cap of d.capabilities) {
        const ids = Array.isArray(d.ids) && d.ids.length ? d.ids : [null];
        for (const id of ids) {
          const key = cap + "|" + (id == null ? "" : id);
          const at = nextAt.has(key) ? nextAt.get(key) : t;
          if (at < minAt) minAt = at;
        }
      }
    }
    if (!Number.isFinite(minAt)) return;
    const delay = Math.max(1, minAt - t);
    timer = setTimeout(tick, delay);
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  /* 结算回填：providerTimestamp 前进 → 立即还原降频；停滞 → 连续计数
   * （每满 3 次后续周期的间隔 ×2，上限 15min，由 intervalForKey 在下次排程时生效）。 */
  function noteResult(capability, instrumentId, providerTimestamp) {
    const key = capability + "|" + (instrumentId == null ? "" : instrumentId);
    const s = stalls.get(key) || { lastTs: null, missed: 0 };
    if (providerTimestamp != null && (s.lastTs == null || providerTimestamp > s.lastTs)) {
      s.lastTs = providerTimestamp;
      s.missed = 0;
    } else {
      s.missed++;
    }
    stalls.set(key, s);
  }

  function dispose() {
    disposed = true;
    clearDemands();
  }

  /* 只读观察面（测试/诊断，非冻结接口）：某键当前的停滞计数与最后时间戳。 */
  function stallOf(capability, instrumentId) {
    const s = stalls.get(capability + "|" + (instrumentId == null ? "" : instrumentId));
    return s ? { lastTs: s.lastTs, missed: s.missed } : null;
  }

  return {
    setDemands, clearDemands, tick, noteResult, stallOf, dispose,
    demandCount() { return demands.size; },
    nextDueAt() {
      const t = now();
      let minAt = Infinity;
      for (const d of demands.values()) {
        if (d.visibility === "hidden") continue;
        if (!Array.isArray(d.capabilities)) continue;
        for (const cap of d.capabilities) {
          const ids = Array.isArray(d.ids) && d.ids.length ? d.ids : [null];
          for (const id of ids) {
            const key = cap + "|" + (id == null ? "" : id);
            const at = nextAt.has(key) ? nextAt.get(key) : t;
            if (at < minAt) minAt = at;
          }
        }
      }
      return Number.isFinite(minAt) ? minAt : null;
    },
  };
}
