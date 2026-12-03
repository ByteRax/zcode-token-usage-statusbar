/* 05-market-manager.cjs —— 数据源管理器：按能力路由 + 失败回退 + 额度熔断 + 预算让位（§4）。
 * - 源链 = 按 priority 升序、声明了该能力、支持该品种、且该 (源, 能力) 未被熔断的源；空链 → no_source。
 * - 失败回退：逐个尝试，首个成功返回 { result, source, timeCursor }；全部失败抛最后一个错误。
 * - 额度熔断：code === "quota" → 只熔断该 (源, 能力) 到北京时间次日 0 点（金十额度按工具计），
 *   经 onQuota 通知后免费源接手；其余能力不受影响。
 * - 预算让位：code === "budget" → 静默落到下一源，不计入错误。
 * - 无凭据：未配置金十 Token 时不注册金十源（§4.5）。 */
"use strict";

function createSourceManager(opts) {
  opts = opts || {};
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const onQuota = typeof opts.onQuota === "function" ? opts.onQuota : null;
  const entries = [];

  if (opts.mock) {
    /* mock 模式：全部数据源换成确定性离线实现（含免费源），零联网（§8） */
    const mocks = mktCreateMockSources(opts.mock === true ? "ok" : String(opts.mock), now);
    for (const s of mocks) entries.push({ src: s, disabled: new Map() });
  } else {
    const net = { transport: opts.transport, lookupImpl: opts.lookupImpl };
    if (opts.apiKey) {
      entries.push({ src: new Jin10Source({ apiKey: opts.apiKey, transport: opts.transport, lookupImpl: opts.lookupImpl, now }), disabled: new Map() });
    }
    entries.push({ src: new SinaSource(net), disabled: new Map() });
    entries.push({ src: new TencentSource(net), disabled: new Map() });
    entries.push({ src: new EastmoneySource({ transport: net.transport, lookupImpl: net.lookupImpl, now }), disabled: new Map() });
  }
  entries.sort((a, b) => a.src.priority - b.src.priority);

  function isOff(entry, cap) {
    const u = entry.disabled.get(cap);
    return u != null && u > now();
  }
  function offUntil(entry) {
    let max = 0;
    const t = now();
    for (const u of entry.disabled.values()) if (u > t && u > max) max = u;
    return max || null;
  }

  function chain(method, code) {
    const out = [];
    for (const entry of entries) {
      if (isOff(entry, method)) continue;
      if (entry.src.can(code, method)) out.push(entry.src);
    }
    return out;
  }

  /* 核心方法：按优先级尝试，失败回退。返回 { result, source, timeCursor } */
  async function withFallback(method, args, call) {
    const sources = chain(method, args.code);
    if (!sources.length) throw mktErr("no_source", "没有可用的数据源提供 " + method);
    let lastErr = null;
    for (const src of sources) {
      try {
        let result;
        if (method === "kline") result = await src.kline(args.code, args.count, args.time, call);
        else if (method === "flash") result = await src.flash(args.cursor, call);
        else if (method === "searchFlash") result = await src.searchFlash(args.keyword, call);
        else if (method === "calendar") result = await src.calendar(null, call);
        else result = await src.quote(args.code, call);
        return { result, source: src.name, timeCursor: src.klineTimeCursor !== false };
      } catch (e) {
        lastErr = e;
        if (e && e.code === "quota") {
          /* 该源该能力今日额度耗尽：只熔断这一项，其余能力继续可用 */
          for (const entry of entries) {
            if (entry.src === src) { entry.disabled.set(method, mktNextBjMidnight(now())); break; }
          }
          if (onQuota) {
            try { onQuota(src.name, method, e.message); } catch (e2) { /* 通知回调自吞 */ }
          }
          continue;   // 免费源接手
        }
        if (e && e.code === "budget") continue;   // 预算耗尽（静默）：不当成错误上报
        /* 其它错误（网络/解析/http）：记录后继续回退 */
      }
    }
    throw lastErr || mktErr("all_failed", method + " 所有数据源都失败");
  }

  return {
    /* 某品种的 K 线是否有「非金十」的源可提供：迷你走势这类装饰性数据没有免费源就不该烧额度（§4.6） */
    hasFreeKline(code) {
      for (const entry of entries) {
        if (entry.src.name !== "jin10" && entry.src.can(code, "kline")) return true;
      }
      return false;
    },
    hasSource(name) {
      for (const entry of entries) if (entry.src.name === name) return true;
      return false;
    },
    quote(code, call) { return withFallback("quote", { code }, call); },
    kline(code, count, time, call) { return withFallback("kline", { code, count, time }, call); },
    calendar(call) { return withFallback("calendar", {}, call); },
    flash(cursor, call) { return withFallback("flash", { cursor }, call); },
    searchFlash(keyword, call) { return withFallback("searchFlash", { keyword }, call); },
    /* 测试辅助：手动禁用一个源（模拟熔断） */
    disable(name, cap) {
      for (const entry of entries) {
        if (entry.src.name === name) { entry.disabled.set(cap || "quote", now() + 86400e3); return; }
      }
    },
    /* 日历只有金十提供：该能力额度熔断后链为空，给出明确错误（上层走缓存降级） */
    sourcesInfo() {
      const t = now();
      return entries.map((entry) => ({
        name: entry.src.name,
        priority: entry.src.priority,
        capabilities: entry.src.capabilities.slice(),
        disabledUntil: offUntil(entry),
        disabledCaps: [...entry.disabled.entries()].filter(([, u]) => u > t).map(([c]) => c),
        /* 金十暴露当日预算用量（无凭据内容），设置页据此显示额度消耗 */
        usage: typeof entry.src.usageInfo === "function" ? entry.src.usageInfo() : null,
      }));
    },
    closeAll() {
      const ps = [];
      for (const entry of entries) {
        if (typeof entry.src.close === "function") {
          try { ps.push(Promise.resolve(entry.src.close())); } catch (e) { /* 关闭自吞 */ }
        }
      }
      return Promise.all(ps).then(() => undefined);
    },
  };
}
