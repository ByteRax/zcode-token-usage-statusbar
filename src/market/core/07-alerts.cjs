/* core/07-alerts.cjs —— 预警状态机与低干扰联动（V4-09）。
 * DISABLED → ARMING → ARMED → TRIGGERED → COOLDOWN → ARMED；默认关闭，需显式 setEnabled(true)。
 * 防误触硬规则：首个有效样本只建基线（绝不首样本即触发）；只有 live（fresh）样本可评估，
 * invalid/stale/delayed/新鲜度未知（含缺质量位）/未开市/换源/单位或复权变化/代际变更/断网
 * 一律退回 ARMING 清基线，绝不跨源比较、绝不补发离线假触发。
 * 低干扰：跨午夜静默窗只记历史不投递、全局滚动 60s 限速、(ruleId,revision,episode) 去重、
 * deliver 失败有界重试、历史环形裁剪且默认不持久化行情价格。 */
"use strict";

/* opts: { now?, maxRules=50, maxNotifyPerMin=5, defaultCooldownMs=15min, quietStart="23:00",
 * quietEnd="06:00", quietTimezone?（缺省取设备时区；非法时区回退 UTC）, maxHistory=200, deliver? }。
 * now 可为函数或固定 ms；deliver(payload) 返回 true/undefined（或 resolving Promise）= 成功，
 * false / 抛错 / reject = 失败（有界重试，最多再加 2 次）。 */
function mktCreateAlertEngine(opts) {
  const o = opts == null || typeof opts !== "object" ? {} : opts;
  const maxRules = Number.isSafeInteger(o.maxRules) && o.maxRules > 0 ? o.maxRules : 50;
  const maxNotifyPerMin = Number.isSafeInteger(o.maxNotifyPerMin) && o.maxNotifyPerMin > 0 ? o.maxNotifyPerMin : 5;
  const defaultCooldownMs = mktNum(o.defaultCooldownMs) != null && mktNum(o.defaultCooldownMs) >= 0 ? Math.floor(mktNum(o.defaultCooldownMs)) : 15 * 60e3;
  const maxHistory = Number.isSafeInteger(o.maxHistory) && o.maxHistory >= 0 ? o.maxHistory : 200;
  const deliverFn = typeof o.deliver === "function" ? o.deliver : null;
  const quietTz = mktAlertResolveQuietTz(o.quietTimezone);

  let nowFn = typeof o.now === "function" ? o.now : typeof o.now === "number" && Number.isFinite(o.now) ? () => o.now : null;
  const now = () => {
    const t = nowFn ? nowFn() : Date.now();
    return typeof t === "number" && Number.isFinite(t) ? t : Date.now();
  };

  const ALL_TYPES = ["price_cross_up", "price_cross_down", "pct_change", "short_volatility", "period_high_low", "calendar_before", "trading_clock"];

  let enabled = false;
  let generation = null;
  let quietStart = mktAlertParseHm(o.quietStart == null ? "23:00" : o.quietStart);
  let quietEnd = mktAlertParseHm(o.quietEnd == null ? "06:00" : o.quietEnd);
  const rules = [];
  const notifyTimes = [];       // 滚动 60s 投递时间戳
  const history = [];           // 环形（最旧在前）
  const deliveredKeys = new Set();
  const deliveredOrder = [];
  const pendingKeys = new Set();
  /* id → 该 id 到过的最大轮次（S8 审查 C-F1）。去重键＝id:修订:轮次；规则重同步（同 id 同修订的 setRules 或删＋加，
   * 如改默认冷却）会经 normRule 重建、轮次归零，下一次真实触发算出的键和上次触发时相同，被当成重复吞掉。
   * 重建的规则从这里起步，保证同一条规则在同一修订下键不复用。键只在触发那一刻被占用，所以只需在 fire 之后更新。 */
  const episodeFloor = new Map();

  /* ---- 规则归一 ---- */

  function normRule(raw) {
    if (raw == null || typeof raw !== "object") return null;
    const id = raw.id == null ? null : String(raw.id);
    if (id === "" || id == null || id.length > 96) return null;
    const type = raw.type == null ? "" : String(raw.type);
    if (ALL_TYPES.indexOf(type) < 0) return null;
    const threshold = mktNum(raw.threshold);
    if (type !== "period_high_low" && type !== "calendar_before" && type !== "trading_clock" && threshold == null) return null;
    let ws = mktNum(raw.windowSamples);
    ws = ws == null ? 20 : Math.max(3, Math.min(240, Math.floor(ws)));
    const cd = mktNum(raw.cooldownMs);
    return {
      id,
      revision: Number.isSafeInteger(raw.revision) && raw.revision >= 1 ? raw.revision : 1,
      type,
      instrumentId: raw.instrumentId == null ? null : String(raw.instrumentId),
      eventId: raw.eventId == null ? null : String(raw.eventId),
      exchange: raw.exchange == null ? null : String(raw.exchange),
      threshold,
      direction: raw.direction == null ? null : String(raw.direction),
      oneShot: raw.oneShot === true,
      cooldownMs: cd != null && cd >= 0 ? Math.floor(cd) : null,
      enabled: raw.enabled !== false,
      requireMarketOpen: raw.requireMarketOpen === true,
      windowSamples: ws,
      title: raw.title == null ? type : String(raw.title),
      allowPricePersist: raw.allowPricePersist === true,
      /* 运行态 */
      state: raw.enabled !== false ? "ARMING" : "DISABLED",
      episode: 0,
      hasPrev: false,
      basePrice: null,
      lastPrice: null,
      window: [],
      srcKey: null,
      unit: null,
      adjustment: null,
      cooldownUntil: 0,
    };
  }

  function resetRuleState(r) {
    r.hasPrev = false;
    r.basePrice = null;
    r.lastPrice = null;
    r.window = [];
    r.srcKey = null;
    r.unit = null;
    r.adjustment = null;
    r.cooldownUntil = 0;
    r.episode++;
    r.state = r.enabled ? "ARMING" : "DISABLED";
  }

  function resetAllRules() {
    for (const r of rules) resetRuleState(r);
  }

  function ruleById(id) {
    for (const r of rules) if (r.id === id) return r;
    return null;
  }

  /* ---- 历史与投递 ---- */

  function pushHistory(entry) {
    history.push(entry);
    while (history.length > maxHistory) history.shift();
  }

  function pruneNotify(atMs) {
    while (notifyTimes.length > 0 && atMs - notifyTimes[0] >= 60e3) notifyTimes.shift();
  }

  function inQuietWindow(atMs) {
    if (quietStart == null || quietEnd == null || quietStart === quietEnd) return false;
    const p = mktClockParts(atMs, quietTz);
    if (!p) return false;
    const m = p.hour * 60 + p.minute;
    if (quietStart < quietEnd) return m >= quietStart && m < quietEnd;
    return m >= quietStart || m < quietEnd;   // 跨午夜（如 23:00–06:00）
  }

  function markDelivered(key) {
    deliveredKeys.add(key);
    deliveredOrder.push(key);
    while (deliveredOrder.length > 512) deliveredKeys.delete(deliveredOrder.shift());
  }

  /* 触发投递：静默窗/限速只记历史不投递（默认不补发）；deliver 有界重试；同去重键绝不重复成功投递。 */
  function emitAlert(rule, key, atMs, payload) {
    if (deliveredKeys.has(key) || pendingKeys.has(key)) {
      pushHistory({ at: atMs, ruleId: rule.id, title: rule.title, type: rule.type, status: "suppressed", suppressedReason: "duplicate" });
      return "duplicate";
    }
    if (inQuietWindow(atMs)) {
      pushHistory({ at: atMs, ruleId: rule.id, title: rule.title, type: rule.type, status: "suppressed", suppressedReason: "quiet-hours" });
      return "quiet-hours";
    }
    pruneNotify(atMs);
    if (notifyTimes.length >= maxNotifyPerMin) {
      pushHistory({ at: atMs, ruleId: rule.id, title: rule.title, type: rule.type, status: "suppressed", suppressedReason: "rate-limited" });
      return "rate-limited";
    }
    if (!deliverFn) {
      markDelivered(key);          // 无投递通道：视为已送达（仅占用限速窗口）
      notifyTimes.push(atMs);
      pushHistory({ at: atMs, ruleId: rule.id, title: rule.title, type: rule.type, status: "notified" });
      return "notified";
    }
    pendingKeys.add(key);
    const settle = (ok) => {
      pendingKeys.delete(key);
      if (ok) {
        markDelivered(key);
        pruneNotify(atMs);
        notifyTimes.push(atMs);
        const entry = { at: atMs, ruleId: rule.id, title: rule.title, type: rule.type, status: "notified" };
        if (rule.allowPricePersist && payload != null && payload.price != null) entry.price = payload.price;
        pushHistory(entry);
      } else {
        pushHistory({ at: atMs, ruleId: rule.id, title: rule.title, type: rule.type, status: "failed" });
      }
    };
    const attempt = (i) => {
      let result;
      try {
        result = deliverFn(payload);
      } catch (e) {
        result = false;
      }
      if (result != null && typeof result.then === "function") {
        result.then((v) => {
          if (v === false) {
            if (i < 2) attempt(i + 1);
            else settle(false);
          } else settle(true);
        }, () => {
          if (i < 2) attempt(i + 1);
          else settle(false);
        });
        return "pending";
      }
      if (result === false) {
        if (i < 2) return attempt(i + 1);
        settle(false);
        return "failed";
      }
      settle(true);
      return "notified";
    };
    /* 同步路径把结果带回来（S8 审查 C-F2）：三次全败如实回 "failed"，调用方才知道这一次没送达；
       异步路径返回时结果未知，按已发起处理（回 "notified"），成败落历史。 */
    const status = attempt(0);
    return status === "pending" ? "notified" : status;
  }

  /* 触发：一次性规则送达后转 DISABLED，重复规则转 COOLDOWN（到期回 ARMED）。 */
  function fire(rule, key, atMs, price) {
    rule.state = "TRIGGERED";
    const payload = {
      key,
      ruleId: rule.id,
      revision: rule.revision,
      title: rule.title,
      type: rule.type,
      at: atMs,
      threshold: rule.threshold,
      instrumentId: rule.instrumentId,
      eventId: rule.eventId,
      exchange: rule.exchange,
      price: price == null ? null : price,
      message: rule.title + " @" + (rule.type === "calendar_before" || rule.type === "trading_clock" ? rule.exchange || rule.eventId || "" : rule.instrumentId || ""),
    };
    const outcome = emitAlert(rule, key, atMs, payload);
    /* 一次性规则＝送达一次才作废（S8 审查 C-F2）：静默窗／限速抑制、通道失败都没送达，规则照常进冷却、
       到期回 ARMED，等下一次真实触发；送达了才停用。 */
    if (rule.oneShot && outcome === "notified") {
      rule.enabled = false;
      rule.state = "DISABLED";
    } else {
      rule.state = "COOLDOWN";
      rule.cooldownUntil = atMs + (rule.cooldownMs != null ? rule.cooldownMs : defaultCooldownMs);
    }
    rule.episode++;
    episodeFloor.set(rule.id, rule.episode);
    if (price != null && rule.hasPrev) rule.basePrice = price;   // 触发后重定基准（pct 口径）
    return outcome;
  }

  /* ---- 样本评估 ---- */

  function evaluateQuote(sample) {
    const atMs = now();
    if (!enabled) return { enabled: false, evaluated: 0, triggered: [] };
    const s = sample == null || typeof sample !== "object" ? {} : sample;
    /* 代际变更：引擎级，任一规则命中即全部退回 ARMING */
    const gen = s.generation == null ? null : s.generation;
    if (gen != null) {
      if (generation == null) generation = gen;
      else if (gen !== generation) {
        generation = gen;
        resetAllRules();
      }
    }
    const instId = s.instrumentId == null ? null : String(s.instrumentId);
    const price = mktNum(s.price);
    const quality = s.quality == null ? (s.freshness == null ? "unknown" : String(s.freshness)) : String(s.quality);   // 缺质量位＝unknown，绝不当 live
    const srcKey = s.source == null ? "" : String(s.source);
    const unit = s.unit == null ? null : String(s.unit);
    const adjustment = s.adjustment == null ? null : String(s.adjustment);
    const marketStatus = s.marketStatus == null ? null : String(s.marketStatus);

    let evaluated = 0;
    const triggered = [];
    for (const r of rules) {
      if (r.type === "calendar_before" || r.type === "trading_clock") continue;
      if (r.instrumentId == null || r.instrumentId !== instId) continue;
      evaluated++;
      if (!r.enabled) { r.state = "DISABLED"; continue; }
      if (r.state === "COOLDOWN" && atMs >= r.cooldownUntil) r.state = "ARMED";   // 冷却到期惰性回 ARMED
      if (r.state === "DISABLED") continue;
      /* 硬门：只有 live（fresh）样本可评估；invalid/stale/delayed/unknown（含缺质量位）或价格非有限
       * → 退回 ARMING，绝不评估、绝不跨源比较、绝不拿未知新鲜度的价当 prev */
      if (quality !== "live" || price == null) {
        resetRuleState(r);
        continue;
      }
      /* 规则要求开市而非 open → 退回 ARMING（绝不基于盘外价触发） */
      if (r.requireMarketOpen && marketStatus !== "open") {
        resetRuleState(r);
        continue;
      }
      /* 源/单位/复权一致性：变化即断段重置，然后本样本作为新段首样本建基线 */
      const broke = (r.srcKey != null && r.srcKey !== srcKey) || (r.unit != null && r.unit !== unit) || (r.adjustment != null && r.adjustment !== adjustment);
      if (broke) resetRuleState(r);
      if (!r.hasPrev) {
        /* 首个有效样本：只建基线，ARMING → ARMED，绝不触发 */
        r.srcKey = srcKey;
        r.unit = unit;
        r.adjustment = adjustment;
        r.basePrice = price;
        r.lastPrice = price;
        r.window = [price];
        r.hasPrev = true;
        r.state = "ARMED";
        continue;
      }
      const prev = r.lastPrice;
      const canFire = r.state === "ARMED";   // TRIGGERED/COOLDOWN 期间只更新基线，不评估触发
      let hit = false;
      if (r.type === "price_cross_up") {
        hit = prev != null && prev < r.threshold && price >= r.threshold;
      } else if (r.type === "price_cross_down") {
        hit = prev != null && prev > r.threshold && price <= r.threshold;
      } else if (r.type === "pct_change") {
        if (r.basePrice != null && r.basePrice > 0) {
          const chg = ((price - r.basePrice) / r.basePrice) * 100;
          hit = r.direction === "up" ? chg >= r.threshold : r.direction === "down" ? chg <= -r.threshold : Math.abs(chg) >= r.threshold;
        }
      } else if (r.type === "short_volatility" || r.type === "period_high_low") {
        const prior = r.window;
        const next = prior.concat([price]);
        if (next.length > r.windowSamples) next.shift();
        if (r.type === "short_volatility") {
          /* 满窗后才判定。收益序列按滑后的窗 next 逐对相邻算——按下标回看 prior 会在窗口滑动后
           * 读到 next 之外的越界位（undefined → NaN → 标准差恒 NaN，规则从此静默失效）。 */
          if (next.length >= r.windowSamples) {
            const rets = [];
            for (let i = 1; i < next.length; i++) {
              if (next[i - 1] > 0) rets.push(((next[i] - next[i - 1]) / next[i - 1]) * 100);
            }
            if (rets.length >= 2) {
              const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
              const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rets.length);
              hit = sd >= r.threshold;
            }
          }
        } else if (next.length >= r.windowSamples) {   // 同口径：满窗才判——窗口不满时的「新高」不是阶段高点
          let hh = -Infinity;
          let ll = Infinity;
          for (const x of prior) {
            if (x > hh) hh = x;
            if (x < ll) ll = x;
          }
          hit = r.direction === "up" ? price > hh : r.direction === "down" ? price < ll : price > hh || price < ll;
        }
        r.window = next;
      }
      r.lastPrice = price;
      if (canFire && hit) {
        const key = r.id + ":" + r.revision + ":" + r.episode;
        fire(r, key, atMs, price);
        triggered.push(key);
      }
    }
    return { enabled: true, evaluated, triggered };
  }

  /* ---- 日历事件评估 ---- */

  function evaluateCalendar(events) {
    const atMs = now();
    if (!enabled) return { enabled: false, evaluated: 0, triggered: [] };
    const list = Array.isArray(events) ? events : [];
    let evaluated = 0;
    const triggered = [];
    for (const r of rules) {
      if (r.type !== "calendar_before" || !r.enabled) continue;
      if (r.state === "DISABLED") continue;
      if (r.state === "COOLDOWN" && atMs >= r.cooldownUntil) r.state = "ARMED";
      evaluated++;
      if (r.eventId == null) continue;
      let ev = null;
      for (const raw of list) {
        const e = raw == null || typeof raw !== "object" ? null : raw;
        if (!e) continue;
        if (e.id == null) continue;
        if (String(e.id) === r.eventId) { ev = e; break; }
      }
      if (!ev) continue;
      const st = ev.status == null ? null : String(ev.status);
      const schedAt = mktNum(ev.scheduledAt);
      if (schedAt == null) continue;
      /* 已公布/已修订且时点已过：无需提前提醒。时点未到却带 revised（改期）：按新时点照常提醒——
       * 去重键含 scheduledAt，改期即新一轮，不会与旧时点那轮撞键。 */
      if ((st === "released" || st === "revised") && atMs >= schedAt) continue;
      if (r.state === "ARMING") { r.state = "ARMED"; continue; }   // 首评只布防，绝不首评即触发
      if (r.state !== "ARMED") continue;                            // 冷却未到期不重复触发
      const leadMin = r.threshold == null ? 15 : r.threshold;
      const due = schedAt - leadMin * 60e3;
      if (atMs >= due && atMs <= schedAt) {
        const key = r.id + ":" + r.revision + ":" + r.eventId + "@" + schedAt;
        fire(r, key, atMs, null);
        triggered.push(key);
      }
    }
    return { enabled: true, evaluated, triggered };
  }

  /* ---- 交易时钟评估 ---- */

  function evaluateClock(clockSnap) {
    const atMs = now();
    if (!enabled) return { enabled: false, evaluated: 0, triggered: [] };
    const snap = clockSnap == null || typeof clockSnap !== "object" ? {} : clockSnap;
    let evaluated = 0;
    const triggered = [];
    for (const r of rules) {
      if (r.type !== "trading_clock" || !r.enabled) continue;
      if (r.state === "DISABLED") continue;
      if (r.state === "COOLDOWN" && atMs >= r.cooldownUntil) r.state = "ARMED";
      evaluated++;
      /* 目标交易所与快照交易所都齐才比较：快照缺交易所时不评估（别处的边界不是本规则的目标） */
      if (r.exchange == null || snap.exchange == null || String(r.exchange).toUpperCase() !== String(snap.exchange).toUpperCase()) continue;
      if (snap.nextBoundaryMs == null || snap.nextBoundaryKind == null) continue;   // 无边界信息不猜
      if (r.state === "ARMING") { r.state = "ARMED"; continue; }                     // 首评只布防
      if (r.state !== "ARMED") continue;                                             // 冷却未到期不重复触发
      if (snap.verified === false || snap.nextBoundaryVerified === false) continue;   // 未验证日历不猜
      const want = r.direction === "before-close" ? "close" : "open";
      if (snap.nextBoundaryKind !== want) continue;
      const leadMin = r.threshold == null ? 15 : r.threshold;
      const delta = snap.nextBoundaryMs - atMs;
      if (delta > 0 && delta <= leadMin * 60e3) {
        const key = r.id + ":" + r.revision + ":" + (snap.localDate == null ? "" : snap.localDate) + "@" + snap.nextBoundaryKind + "@" + snap.nextBoundaryMs;
        fire(r, key, atMs, null);
        triggered.push(key);
      }
    }
    return { enabled: true, evaluated, triggered };
  }

  /* ---- 对外方法 ---- */

  return {
    setEnabled(v) {
      const next = v === true;
      const changed = next !== enabled;
      enabled = next;
      if (changed && next) resetAllRules();   // 重新启用：旧基线一律作废，重新布防
      return enabled;
    },
    isEnabled() {
      return enabled;
    },
    setQuietHours(start, end) {
      const s = mktAlertParseHm(start);
      const e = mktAlertParseHm(end);
      if (s == null || e == null) return false;
      quietStart = s;
      quietEnd = e;
      return true;
    },
    setRules(list) {
      if (!Array.isArray(list)) return 0;
      const next = [];
      const seen = new Set();
      for (const raw of list) {
        const r = normRule(raw);
        if (r != null && episodeFloor.has(r.id)) r.episode = episodeFloor.get(r.id);   // 同 id 重建不归零轮次（去重键不复用）
        if (r == null || seen.has(r.id)) continue;
        seen.add(r.id);
        next.push(r);
        if (next.length >= maxRules) break;
      }
      rules.length = 0;
      for (const r of next) rules.push(r);
      return rules.length;
    },
    addRule(raw) {
      const r = normRule(raw);
      if (r == null) return false;
      if (episodeFloor.has(r.id)) r.episode = episodeFloor.get(r.id);   // 同 id 重建不归零轮次（去重键不复用）
      if (ruleById(r.id) != null) return false;
      if (rules.length >= maxRules) return false;
      rules.push(r);
      return true;
    },
    toggleRule(id, flag) {
      const r = ruleById(id);
      if (r == null) return false;
      const next = flag == null ? !r.enabled : flag === true;
      r.enabled = next;
      resetRuleState(r);
      return true;
    },
    removeRule(id) {
      const idx = rules.findIndex((r) => r.id === id);
      if (idx < 0) return false;
      rules.splice(idx, 1);
      return true;
    },
    getRules() {
      return rules.map((r) => ({
        id: r.id,
        revision: r.revision,
        type: r.type,
        instrumentId: r.instrumentId,
        eventId: r.eventId,
        exchange: r.exchange,
        threshold: r.threshold,
        direction: r.direction,
        oneShot: r.oneShot,
        cooldownMs: r.cooldownMs,
        enabled: r.enabled,
        requireMarketOpen: r.requireMarketOpen,
        windowSamples: r.windowSamples,
        title: r.title,
        state: r.state,
        episode: r.episode,
      }));
    },
    getHistory(limit) {
      const n = Number.isSafeInteger(limit) && limit > 0 ? limit : history.length;
      return history.slice(-n).map((e) => {
        const copy = { at: e.at, ruleId: e.ruleId, title: e.title, type: e.type, status: e.status };
        if (e.suppressedReason != null) copy.suppressedReason = e.suppressedReason;
        if (e.price != null) copy.price = e.price;
        return copy;
      });
    },
    onNetworkReset() {
      resetAllRules();
    },
    onGenerationChange(gen) {
      generation = gen;
      resetAllRules();
    },
    evaluateQuote,
    evaluateCalendar,
    evaluateClock,
    snapshot() {
      pruneNotify(now());
      return {
        enabled,
        generation,
        quietStart: quietStart == null ? null : mktAlertHmStr(quietStart),
        quietEnd: quietEnd == null ? null : mktAlertHmStr(quietEnd),
        quietTimezone: quietTz,
        maxRules,
        maxNotifyPerMin,
        defaultCooldownMs,
        maxHistory,
        rules: this.getRules(),
        historyCount: history.length,
        notifiedLastMinute: notifyTimes.length,
      };
    },
  };
}

/* "HH:mm" → 当日分钟；非法 → null。 */
/* 静默窗时区：显式传入则校验——无效时区会让静默判断整体失效（mktClockParts → null → 视为不在窗内），
 * 必须回退到可用时区；未传入取设备时区（"23:00–06:00" 指用户所在的本地夜晚），仍不可得回退 UTC。 */
function mktAlertResolveQuietTz(explicit) {
  if (explicit != null && explicit !== "") {
    const s = String(explicit);
    return mktClockParts(0, s) ? s : "UTC";
  }
  let device = null;
  try {
    device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch (e) {
    device = null;
  }
  if (device != null && device !== "" && mktClockParts(0, device)) return String(device);
  return "UTC";
}

function mktAlertParseHm(v) {
  if (v == null) return null;
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(v).trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function mktAlertHmStr(mins) {
  return String(Math.floor(mins / 60)).padStart(2, "0") + ":" + String(mins % 60).padStart(2, "0");
}
