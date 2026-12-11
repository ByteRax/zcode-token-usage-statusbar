/* services/02-budget.cjs —— 本地日预算：按真实出网 HTTP 计（ADR D22，2026-12-06 修订——
 * 每次真实 HTTP 发起前经 charge() 检查+占用，含重定向跳与数据源内部翻页；count() 保留供
 * 快照恢复与测试灌数）。键 = (provider × capability × UTC+8 日)；换日锚点 UTC+8 自然日 0 点
 * （旧实现语义保留；金十真实 reset 规则取得后以准入记录更新）。超限静默让位（budget 错误
 * 不外显为失败）。换凭据不清零；持久化 deps.budgetStore 可选 {load, save}（A 阶段默认内存，
 * 不落盘）。不查询服务端余额。 */
"use strict";

function mktCreateBudget(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const store = opts && opts.budgetStore && typeof opts.budgetStore === "object" ? opts.budgetStore : null;
  const counts = new Map();   // "provider|capability|day" → n
  let globalDay = null;
  let globalCount = 0;
  let loaded = false;

  function bjDayOf(ms) {
    return new Date((ms == null ? Date.now() : ms) + 8 * 3600e3).toISOString().slice(0, 10);
  }

  /* 换日锚点只前进不后退：系统时钟回拨到前一天时继续按已记的那一天计数，否则当日预算会被清零重计。 */
  function day() {
    const d = bjDayOf(now());
    if (globalDay != null && d < globalDay) return globalDay;
    if (d !== globalDay) { globalDay = d; globalCount = 0; prune(d); }
    return d;
  }

  function prune(today) {
    if (counts.size < 256) return;
    for (const k of Array.from(counts.keys())) {
      if (k.slice(k.length - 10) !== today) counts.delete(k);
    }
  }

  /* 金十按工具日额度（报价 50 / 分时 30 / 搜索 30；日历与快讯无可替代能力不设预算）——真实额度未查证，
   * 沿用保守自设硬顶（2026-12-12 解禁后生效）；V4 各源按 MKT_DAILY_BUDGET.perProvider 的保守硬顶（预算按「源 × 能力 × 日」分桶：该源的每个能力
   * 各有一份这个上限，源级日上限＝各能力限额之和，与 core/00-const.cjs 的「每能力」口径一致）；
   * 其余免费源每能力 3000。返回 null 表示该能力不设本地预算。 */
  function limitOf(providerId, capability) {
    if (providerId === "jin10") return mktIsOwn(MKT_DAILY_BUDGET.jin10, capability);
    const per = mktIsOwn(MKT_DAILY_BUDGET, "perProvider");
    const v = per ? mktIsOwn(per, providerId) : undefined;
    return v == null ? MKT_DAILY_BUDGET.freePerCapability : v;
  }

  function hasHeadroom(providerId, capability) {
    const d = day();
    if (globalCount >= MKT_DAILY_BUDGET.global) return false;
    const limit = limitOf(providerId, capability);
    if (limit == null) return true;
    return (counts.get(providerId + "|" + capability + "|" + d) || 0) < limit;
  }

  /* 发起即计：进入候选链的实际请求（含注定失败的）。 */
  function count(providerId, capability) {
    const d = day();
    globalCount++;
    const limit = limitOf(providerId, capability);
    if (limit != null) {
      const k = providerId + "|" + capability + "|" + d;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    persist();
    return { day: d };
  }

  /* 检查+占用同一段同步代码（ADR D22 §2.8）：每次真实 HTTP 发起前调用；
   * 有余量才计数并返回 true，无余量不计数返回 false（该 HTTP 不发起）。
   * 与「先看余量、发起才计数」的两段式不同，这里没有跨 await 的窗口，无并发超发。 */
  function charge(providerId, capability) {
    if (!hasHeadroom(providerId, capability)) return false;
    count(providerId, capability);
    return true;
  }

  function usageOf(providerId) {
    const d = day();
    const out = {};
    let used = 0;
    for (const [k, n] of counts) {
      const parts = k.split("|");
      if (parts[0] === providerId && parts[2] === d) { out[parts[1]] = n; used += n; }
    }
    return { day: d, counts: out, used };
  }

  function totalUsed() {
    day();
    return globalCount;
  }

  function snapshot() {
    const providers = {};
    for (const [k, n] of counts) providers[k] = n;
    return { day: globalDay, global: globalCount, providers };
  }

  function apply(s) {
    if (!s || typeof s !== "object") return;
    if (typeof s.day !== "string" || s.day !== bjDayOf(now())) return;   // 旧日计数直接作废
    globalDay = s.day;
    globalCount = typeof s.global === "number" && Number.isSafeInteger(s.global) && s.global >= 0 ? s.global : 0;
    if (s.providers && typeof s.providers === "object") {
      for (const k of Object.keys(s.providers)) {
        const n = Number(s.providers[k]);
        if (Number.isSafeInteger(n) && n >= 0 && /^[A-Za-z0-9_.:-]+\|[A-Za-z0-9_.:-]+\|\d{4}-\d{2}-\d{2}$/.test(k)) {
          counts.set(k, n);
        }
      }
    }
  }

  function load() {
    if (loaded || !store || typeof store.load !== "function") return;
    loaded = true;
    try {
      const r = store.load();
      if (r && typeof r.then === "function") r.then(apply).catch(() => { /* 持久化失败不阻塞 */ });
      else apply(r);
    } catch (e) { /* 自吞 */ }
  }

  function persist() {
    if (!store || typeof store.save !== "function") return;
    try {
      const r = store.save(snapshot());
      if (r && typeof r.catch === "function") r.catch(() => { /* 自吞 */ });
    } catch (e) { /* 自吞 */ }
  }

  return { limitOf, hasHeadroom, charge, count, usageOf, totalUsed, load, snapshot };
}
