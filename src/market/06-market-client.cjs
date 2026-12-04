/* 06-market-client.cjs —— 客户端工厂（状态所有者，§5/§7）+ Mock 数据源 + 命令行入口。
 * 拉取式（pull）：模块不起定时器；refreshQuotes/kline/calendar/flash 在数据过期时才发请求，
 * 未过期直接回缓存；并发同键请求合并为一次网络调用。stop() 中止在途请求、幂等。
 * Mock（§8）：opts.mock 为真时全部数据源换成确定性离线实现（价格由代码哈希与分钟数推导），
 * 零联网；"quota"/"badkey" 只影响金十 mock，免费源照常返回确定数据。
 * 命令行入口（仅技术验证，不写盘）：node market-client.cjs --smoke [--mock] [--json]；
 * 只有命令行入口读 JIN10_API_KEY / JIN10_MOCK（§6.6），模块本体不读 process.env。 */
"use strict";

/* ---------- Mock 免费源（确定性离线实现） ---------- */

function mktMockSeed(s) {
  let h = 7;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}
function mktMockPrice(code) {
  const h = mktMockSeed(code);
  const base = 10 + (h % 3000);
  return Number((base + (h % 100) / 100).toFixed(base > 500 ? 2 : 3));
}

function mktMockQuoteRow(code, source, now) {
  const p = mktMockPrice(code);
  const pct = ((mktMockSeed(code + "@" + Math.floor(now() / 6e4)) % 240) - 120) / 100;
  const prev = Number((p / (1 + pct / 100)).toFixed(p >= 10 ? 2 : 4));
  return mktNormalizeQuote({
    code, name: mktNameOf(code), price: p,
    open: prev, high: Number((p * 1.004).toFixed(2)), low: Number((p * 0.996).toFixed(2)),
    change: mktRound(p - prev, 4), changePercent: mktRound(pct, 2),
    volume: 1000 + (mktMockSeed(code) % 90000),
    decimals: mktDecimalsForPrice(p), time: mktBjStamp(now()), source,
  });
}

function mktMockKline(code, count, now) {
  const base = mktMockPrice(code);
  const end = Math.floor(now() / 1000);
  const bars = [];
  let acc = 0;
  for (let i = count - 1; i >= 0; i--) {   // 从旧到新，升序
    const t = end - i * 60;
    const r = (mktMockSeed(t) % 1001) / 1000 - 0.5;
    acc = acc * 0.96 + r * base * 0.0021;
    const c = base + acc;
    const o = c - r * base * 0.0007;
    const w = Math.abs(r) * base * 0.0012;
    bars.push(mktNormalizeBar({
      time: t, open: o.toFixed(3), high: (Math.max(o, c) + w).toFixed(3),
      low: (Math.min(o, c) - w).toFixed(3), close: c.toFixed(3),
      volume: String(100 + (mktMockSeed(t * 3) % 900)),
    }));
  }
  return bars;
}

const MARKET_MOCK_FLASH_TOPICS = ["美国至12月6日当周初请失业金人数", "美联储官员发表讲话", "现货黄金短线走高 5 美元",
  "欧洲央行公布货币政策会议纪要", "OPEC+ 重申减产节奏", "纳斯达克中国金龙指数收涨"];

/* 快讯条数上限：翻页只增不删会让长会话内存无界增长；新的在前，超出丢弃最旧的 */
const MARKET_FLASH_MAX_ITEMS = 200;

function mktMockFlashItems(page, now) {
  const items = [];
  for (let i = 0; i < 20; i++) {
    const n = page * 20 + i;
    const imp = (mktMockSeed(n) % 3) === 0;
    const bodyText = MARKET_MOCK_FLASH_TOPICS[mktMockSeed(n + 11) % MARKET_MOCK_FLASH_TOPICS.length];
    items.push({
      time: new Date(now() - n * 9e5).toISOString(),
      content: imp ? "【" + bodyText + "】" + bodyText + "，市场反应温和。" : bodyText + "，稍后公布。",
      url: "",
    });
  }
  return items;
}

/* mock 模式下注册全部四个源（与真实源同样的代码表与优先级，路由语义不变） */
function mktCreateMockSources(mode, now) {
  const list = [];
  list.push(new Jin10Source({ now, client: mktJin10MockCreate(mode, now) }));

  const sina = {
    name: "sina", priority: 1, capabilities: ["quote", "kline"], klineTimeCursor: false,
    can: mktSourceCan,
    supportsCodes(code, method) { return !!mktOwn(MARKET_SINA_MAP, code) && (method !== "kline" || !!mktOwn(MARKET_SINA_MIN_SYMBOL, code)); },
    async quote(code) {
      if (!mktOwn(MARKET_SINA_MAP, code)) throw mktErr("unsupported", "新浪源不支持 " + code);
      return mktMockQuoteRow(code, "sina", now);
    },
    async kline(code, count) {
      if (!mktOwn(MARKET_SINA_MIN_SYMBOL, code)) throw mktErr("unsupported", "新浪分钟线不支持 " + code);
      const n = mktNum(count) != null && count > 0 ? Math.floor(count) : 100;
      return { code, name: mktNameOf(code), klines: mktMockKline(code, n, now) };
    },
  };

  const tencent = {
    name: "tencent", priority: 2, capabilities: ["quote", "kline"], klineTimeCursor: false,
    can: mktSourceCan,
    supportsCodes(code) { return !!mktOwn(MARKET_TENCENT_MAP, code); },
    async quote(code) {
      if (!mktOwn(MARKET_TENCENT_MAP, code)) throw mktErr("unsupported", "腾讯源不支持 " + code);
      return mktMockQuoteRow(code, "tencent", now);
    },
    async kline(code, count) {
      if (!mktOwn(MARKET_TENCENT_MAP, code)) throw mktErr("unsupported", "腾讯源不支持 " + code);
      const n = mktNum(count) != null && count > 0 ? Math.floor(count) : 100;
      return { code, name: mktNameOf(code), klines: mktMockKline(code, n, now) };
    },
  };

  const east = {
    name: "eastmoney", priority: 10, capabilities: ["flash"],
    can: mktSourceCan, supportsCodes: null,
    async flash(cursor) {
      const page = Number(cursor != null && cursor !== "" ? cursor : 0) || 0;
      const items = mktMockFlashItems(page, now).map(mktCompactFlash);
      return { items, next_cursor: page < 4 ? String(page + 1) : null, has_more: page < 4 };
    },
  };

  list.push(sina, tencent, east);
  /* "down"：全部数据源不可用（测全失败降级与命令行退出码 2）；能力表原样保留，路由语义不变 */
  if (mode === "down") {
    const down = () => Promise.reject(mktErr("network", "mock: 数据源不可用"));
    return list.map((src) => ({
      name: src.name, priority: src.priority, capabilities: src.capabilities,
      klineTimeCursor: src.klineTimeCursor === true,
      can: src.can.bind(src),
      quote: down, kline: down, calendar: down, flash: down, searchFlash: down,
      close: () => Promise.resolve(),
    }));
  }
  return list;
}

/* ---------- 客户端工厂 ---------- */

function createMarketClient(opts) {
  opts = opts || {};
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const log = typeof opts.log === "function" ? opts.log : function () {};
  const mockRaw = opts.mock == null || opts.mock === false ? "" : (opts.mock === true ? "ok" : String(opts.mock));
  const mock = mockRaw === "ok" || mockRaw === "quota" || mockRaw === "badkey" || mockRaw === "down" ? mockRaw : (mockRaw ? "ok" : "");
  let apiKey = typeof opts.apiKey === "string" ? opts.apiKey.trim() : "";

  let quota = { until: 0, caps: [], message: "" };
  const quotes = new Map();     // code → { q, at, source, stale }
  const klines = new Map();     // code → { entry: {bars,name,source}, at, stale }
  let calendarCache = null;     // { events, at }
  const flashStore = { items: [], at: 0, cursor: null, hasMore: false, source: null };
  let lastError = "";
  const inflight = new Map();   // key → Promise（并发同键合并为一次网络调用）
  const pendingCtrls = new Set();
  let stopped = false;
  /* 数据代际：setApiKey / stop 各递增一次；旧代在途请求即使结算也不得写入新缓存 */
  let generation = 0;
  function isCurrent(gen) { return !stopped && gen === generation; }

  function onQuota(sourceName, cap, message) {
    const caps = quota.caps.slice();
    if (caps.indexOf(cap) < 0) caps.push(cap);
    quota = { until: mktNextBjMidnight(now()), caps, message: String(message == null ? "" : message) };
    log("quota:", sourceName, cap, "until", new Date(quota.until).toISOString());
  }

  function buildManager() {
    const gen = generation;
    return createSourceManager({
      apiKey,
      mock: mock || undefined,
      now,
      transport: opts.transport,
      lookupImpl: opts.lookupImpl,
      /* 管理器属于某一代：它迟到的额度通知只对本代有效，不挂回换 Key 之后的新状态 */
      onQuota: (sourceName, cap, message) => { if (isCurrent(gen)) onQuota(sourceName, cap, message); },
    });
  }
  let manager = buildManager();

  function newCall() {
    if (stopped) throw mktErr("cancelled", "客户端已停止");
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    if (ctrl) pendingCtrls.add(ctrl);
    return { signal: ctrl ? ctrl.signal : undefined, ctrl };
  }
  function endCall(call) {
    if (call && call.ctrl) pendingCtrls.delete(call.ctrl);
  }

  function mergeInflight(key, fn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      try { return await fn(); } finally {
        /* 只清自己：setApiKey/stop 清空映射后新请求的合并键不被旧代结算误删 */
        if (inflight.get(key) === p) inflight.delete(key);
      }
    })();
    inflight.set(key, p);
    return p;
  }

  /* 缓存条数上限：超出时淘汰最久未刷新的条目（at 最小） */
  function evictOldest(map, max) {
    if (map.size <= max) return;
    const entries = [...map.entries()].sort((a, b) => a[1].at - b[1].at);
    for (let i = 0; map.size > max; i++) map.delete(entries[i][0]);
  }

  /* 报价：→ { ok, failed, error }；失败的品种保留最近成功值并标 stale（§5）。
   * 写回一律过代际守卫：setApiKey/stop 之后旧代在途的结算不得污染新缓存。 */
  async function refreshQuotes(codesArg) {
    const gen = generation;
    const list = mktParseCodes(codesArg == null || codesArg === "" ? MARKET_DEFAULT_WATCHLIST : codesArg);
    const call = newCall();
    const results = [];
    await Promise.all(list.map(async (code, idx) => {
      try {
        const hit = quotes.get(code);
        if (hit && now() - hit.at < MARKET_TTL.quoteMs) {
          results[idx] = { code, ok: true };
          return;
        }
        await mergeInflight("q:" + code, async () => {
          const r = await manager.quote(code, call);
          if (!isCurrent(gen)) throw mktErr("cancelled", "客户端状态已变更");   // 旧代在途：丢弃且不报成功
          const q = Object.assign({}, r.result, { source: r.source });
          quotes.set(code, { q, at: now(), source: r.source, stale: false });
          evictOldest(quotes, MARKET_CACHE_MAX.quotes);
        });
        results[idx] = { code, ok: true };
      } catch (e) {
        const hit = quotes.get(code);
        if (isCurrent(gen) && hit) hit.stale = true;
        results[idx] = { code, ok: false, error: e && e.message ? e.message : String(e) };
      }
    }));
    endCall(call);
    const ok = [];
    const failed = [];
    let firstErr = "";
    for (const r of results) {
      if (!r) continue;
      if (r.ok) ok.push(r.code);
      else {
        failed.push({ code: r.code, error: r.error });
        if (!firstErr) firstErr = r.error;
      }
    }
    if (isCurrent(gen)) lastError = firstErr;
    return { ok, failed, error: firstErr || null };
  }

  /* 分钟线：→ { code, name, minutes, bars, at, source, stale, error }；minutes ∈ [60,120,240]（§7）。
   * 首次请求直接向管理器要 minutes 根（金十 count 1-100 在源内钳位，客户端按 100 根/页翻页补齐；
   * 免费源无游标一次给全天，不被 100 截断）。缓存命中只看 TTL——盘中数据不足（bars < minutes）
   * 属正常，不得绕过 TTL 反复打行情源。并发合并键带 minutes，避免不同窗口并发时大窗口拿到小窗口结果。 */
  async function kline(codeArg, minutesArg) {
    const gen = generation;
    const code = mktNormCode(codeArg);
    if (!code) throw mktErr("unsupported", "空品种代码");
    /* 入参非法仍抛：无金十凭据时代码必须落在已知代码表内，否则 unsupported（不发请求） */
    if (!manager.hasSource("jin10") && !mktOwn(MARKET_SINA_MAP, code) && !mktOwn(MARKET_TENCENT_MAP, code)) {
      throw mktErr("unsupported", "未知品种代码 " + code);
    }
    const minutes = mktClampMinutes(minutesArg);
    const hit = klines.get(code);
    if (hit && now() - hit.at < MARKET_TTL.klineMs) {
      return { code, name: hit.entry.name, minutes, bars: hit.entry.bars.slice(-minutes), at: hit.at, source: hit.entry.source, stale: false, error: null };
    }
    const call = newCall();
    try {
      const entry = await mergeInflight("k:" + code + ":" + minutes, async () => {
        let first = await manager.kline(code, minutes, null, call);
        let bars = (first.result && first.result.klines) || [];
        /* 支持游标的源：继续按 100 根/页往前翻，直到够数或没有更早数据 */
        if (first.timeCursor && bars.length < minutes) {
          const maxPages = Math.ceil(minutes / 100);
          for (let p = 1; p < maxPages; p++) {
            let oldest = Infinity;
            for (const b of bars) if (b.time != null && b.time < oldest) oldest = b.time;
            if (!Number.isFinite(oldest)) break;
            let page;
            try { page = await manager.kline(code, 100, oldest - 60, call); } catch (e) { break; }
            const list = (page.result && page.result.klines) || [];
            if (!list.length) break;
            const before = bars.length;
            const merged = bars.concat(list);
            const seenT = {};
            bars = [];
            for (const b of merged) { if (seenT[b.time]) continue; seenT[b.time] = true; bars.push(b); }
            if (bars.length === before) break;   // 没有更早数据了
          }
        }
        bars.sort((a, b) => a.time - b.time);
        return {
          bars: bars.map(mktNormalizeBar),
          name: (first.result && first.result.name) || mktNameOf(code),
          source: first.source,
        };
      });
      const at = now();
      if (isCurrent(gen)) { klines.set(code, { entry, at, stale: false }); evictOldest(klines, MARKET_CACHE_MAX.klines); }   // 旧代在途不写回
      return { code, name: entry.name, minutes, bars: entry.bars.slice(-minutes), at, source: entry.source, stale: false, error: null };
    } catch (e) {
      if (e && e.code === "cancelled") throw e;   // 已 stop 的客户端仍抛
      const msg = e && e.message ? e.message : String(e);
      const old = isCurrent(gen) ? klines.get(code) : null;   // 旧代失败不复用新代缓存
      if (old) {
        return { code, name: old.entry.name, minutes, bars: old.entry.bars.slice(-minutes), at: old.at, source: old.entry.source, stale: true, error: msg };
      }
      /* 失败且无缓存：安全降级不抛（统一口径） */
      return { code, name: mktNameOf(code), minutes, bars: [], at: 0, source: null, stale: false, error: msg };
    } finally {
      endCall(call);
    }
  }

  /* 日历：→ { events, at, today, stale, degraded, reason, error }；仅金十提供（§2）。
   * 无凭据时不发请求直接降级（§4.5）。 */
  async function calendar() {
    const gen = generation;
    if (!manager.hasSource("jin10")) {
      return { events: [], at: 0, today: mktBjDay(now()), stale: false, degraded: true, reason: "no_credentials", error: null };
    }
    if (calendarCache && now() - calendarCache.at < MARKET_TTL.calendarMs) {
      return { events: calendarCache.events, at: calendarCache.at, today: mktBjDay(now()), stale: false, degraded: false, reason: null, error: null };
    }
    const call = newCall();
    try {
      const events = await mergeInflight("cal", async () => {
        const r = await manager.calendar(call);
        return r.result || [];
      });
      const at = now();
      if (isCurrent(gen)) calendarCache = { events, at };   // 旧代在途不写回
      return { events, at, today: mktBjDay(now()), stale: false, degraded: false, reason: null, error: null };
    } catch (e) {
      if (e && e.code === "cancelled") throw e;   // 已 stop 的客户端仍抛
      const msg = e && e.message ? e.message : String(e);
      const cached = isCurrent(gen) ? calendarCache : null;
      if (cached) {
        return { events: cached.events, at: cached.at, today: mktBjDay(now()), stale: true, degraded: false, reason: null, error: msg };
      }
      /* 失败且无缓存：安全降级不抛（统一口径）。
       * 熔断存续期收到的是 no_source（链为空）：日历熔断仍在生效时按额度归类。 */
      const quotaLike = (e && e.code === "quota") ||
        (e && e.code === "no_source" && quota.until > now() && quota.caps.indexOf("calendar") >= 0);
      return { events: [], at: 0, today: mktBjDay(now()), stale: false, degraded: true, reason: quotaLike ? "quota" : "error", error: msg };
    } finally {
      endCall(call);
    }
  }

  function flashSnapshot(errMsg) {
    return {
      items: flashStore.items.slice(), at: flashStore.at, hasMore: flashStore.hasMore,
      nextCursor: flashStore.cursor, source: flashStore.source,
      stale: !!errMsg, degraded: false, reason: null,
      error: errMsg || null,
    };
  }
  async function fetchFlashPage(cursor, call, gen) {
    const r = await manager.flash(cursor, call);
    if (!isCurrent(gen)) return;   // 旧代在途：迟到翻页不写回
    const d = r.result || {};
    const seen = {};
    for (const f of flashStore.items) seen[f.time + "|" + f.content] = true;
    for (const f of d.items || []) {
      const key = f.time + "|" + f.content;
      if (seen[key]) continue;
      seen[key] = true;
      flashStore.items.push(f);
    }
    flashStore.items.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));   // 新的在前
    if (flashStore.items.length > MARKET_FLASH_MAX_ITEMS) {
      flashStore.items.length = MARKET_FLASH_MAX_ITEMS;   // 截掉最旧的
    }
    flashStore.cursor = d.next_cursor != null ? d.next_cursor : null;
    flashStore.hasMore = !!d.has_more;
    flashStore.source = r.source;
    flashStore.at = now();
  }

  /* 快讯：→ { items, at, hasMore, nextCursor, source, stale, error }；keyword 走金十搜索（不缓存） */
  async function flash(optsArg) {
    const gen = generation;
    const o = optsArg || {};
    const kw = typeof o.keyword === "string" ? o.keyword.trim() : "";
    if (kw) {
      if (!manager.hasSource("jin10")) {
        return { items: [], at: now(), hasMore: false, nextCursor: null, source: null, stale: false, degraded: true, reason: "no_credentials", error: null };
      }
      const call = newCall();
      try {
        const r = await manager.searchFlash(kw, call);
        return { items: (r.result && r.result.items) || [], at: now(), hasMore: false, nextCursor: null, source: r.source, stale: false, degraded: false, reason: null, error: null };
      } catch (e) {
        if (e && e.code === "cancelled") throw e;   // 已 stop 的客户端仍抛
        return { items: [], at: 0, hasMore: false, nextCursor: null, source: null, stale: false, degraded: true, reason: e && e.code === "quota" ? "quota" : "error", error: e && e.message ? e.message : String(e) };
      } finally {
        endCall(call);
      }
    }
    const call = newCall();
    try {
      if (o.more && flashStore.cursor) {
        await fetchFlashPage(flashStore.cursor, call, gen);
      } else if (!(flashStore.at && now() - flashStore.at < MARKET_TTL.flashMs)) {
        await fetchFlashPage(null, call, gen);
      }
      if (!isCurrent(gen)) throw mktErr("cancelled", "客户端状态已变更");   // 旧代在途：不把新代快讯当自己的成功返回
      return flashSnapshot(null);
    } catch (e) {
      if (e && e.code === "cancelled") throw e;   // 已 stop 的客户端仍抛
      const msg = e && e.message ? e.message : String(e);
      if (isCurrent(gen) && flashStore.items.length) return flashSnapshot(msg);
      /* 失败且无缓存：安全降级不抛（统一口径） */
      return { items: [], at: 0, hasMore: false, nextCursor: null, source: null, stale: false, degraded: true, reason: e && e.code === "quota" ? "quota" : "error", error: msg };
    } finally {
      endCall(call);
    }
  }

  /* 快照：纯读，不发请求（§7） */
  function snapshot(optsArg) {
    const o = optsArg || {};
    const asked = o.codes != null && o.codes !== "" ? mktParseCodes(o.codes) : null;
    const list = asked && asked.length ? asked
      : (quotes.size ? [...quotes.keys()] : MARKET_DEFAULT_WATCHLIST.slice());
    const outQuotes = [];
    let anyStale = false;
    let at = 0;
    for (const code of list) {
      const hit = quotes.get(code);
      if (hit) {
        outQuotes.push(Object.assign({}, hit.q, { stale: !!hit.stale, at: hit.at }));
        if (hit.stale) anyStale = true;
        if (hit.at > at) at = hit.at;
      } else {
        outQuotes.push({ code, name: mktNameOf(code), pending: true });
      }
    }
    const quotaActive = quota.until > now();
    return {
      at,
      quotes: outQuotes,
      stale: anyStale,
      error: lastError || null,
      quota: quotaActive ? { until: quota.until, caps: quota.caps.slice(), message: quota.message } : null,
      sources: manager.sourcesInfo(),
    };
  }

  function hasFreeKline(code) {
    return manager.hasFreeKline(mktNormCode(code));
  }

  /* 换 Key：重建金十源并清空熔断（§7）；缓存一并清空（数据归属随凭据变化）。
   * 先终结旧代：代际递增使旧代在途写回失效、中止在途请求、关闭旧 manager，再重建。 */
  function setApiKey(key) {
    generation++;
    for (const ctrl of [...pendingCtrls]) {
      try { ctrl.abort(); } catch (e) { /* 已毁 */ }
    }
    pendingCtrls.clear();
    inflight.clear();
    const oldManager = manager;
    apiKey = typeof key === "string" ? key.trim() : "";
    manager = buildManager();
    quota = { until: 0, caps: [], message: "" };
    quotes.clear();
    klines.clear();
    calendarCache = null;
    flashStore.items = [];
    flashStore.at = 0;
    flashStore.cursor = null;
    flashStore.hasMore = false;
    flashStore.source = null;
    lastError = "";
    try {
      const closing = oldManager.closeAll();
      if (closing && typeof closing.catch === "function") closing.catch(function () { /* 关闭自吞 */ });
    } catch (e) { /* 关闭自吞 */ }
    return { hasJin10: manager.hasSource("jin10") };
  }

  /* 中止在途请求，幂等（§7/M24）；等待在途 promise 全部结算，不留挂起句柄。
   * 代际一并递增：结算中的旧代写回（含失败标 stale）全部失效。 */
  async function stop() {
    if (stopped) return;
    stopped = true;
    generation++;
    for (const ctrl of [...pendingCtrls]) {
      try { ctrl.abort(); } catch (e) { /* 已毁 */ }
    }
    pendingCtrls.clear();
    const waiters = [...inflight.values()];
    inflight.clear();
    if (waiters.length) await Promise.allSettled(waiters);
    try { await manager.closeAll(); } catch (e) { /* 关闭自吞 */ }
  }

  return {
    refreshQuotes,
    kline,
    calendar,
    flash,
    snapshot,
    hasFreeKline,
    setApiKey,
    stop,
    get sourcesInfo() { return manager.sourcesInfo(); },
  };
}

/* ---------- 模块导出（加载期零副作用） ---------- */

module.exports = {
  createMarketClient,
  _internals: {
    SourceError, mktErr,
    MARKET_TTL, MARKET_LIMITS, MARKET_HOSTS, MARKET_RANGES, MARKET_DAILY_BUDGET,
    MARKET_DEFAULT_WATCHLIST, MARKET_CODES, MARKET_SHORT, MARKET_SINA_MAP, MARKET_TENCENT_MAP,
    MARKET_JIN10_URL,
    mktNum, mktDecimalsOf, mktDecimalsForPrice, mktRound, mktNormalizeQuote, mktNormalizeBar,
    mktNextBjMidnight, mktBjStamp, mktBjDay, mktIsQuotaText, mktDecodeGbk, mktParseJson,
    mktNameOf, mktNormCode, mktParseCodes, mktClampMinutes,
    mktIsPublicIp, mktIsFakeIpV4, mktAssertAllowedUrl, mktMakeGuardedLookup, mktFetchBounded, mktHttpsTransport,
    mktParseHf, mktParseFx, mktParseRt, mktParseQt, mktParseMinRow,
    mktCompactQuote, mktCompactEvent, mktCompactFlash, mktSseExtract, mktRpcFromBytes,
    mktJin10Create, mktJin10MockCreate, Jin10Source,
    createSourceManager, mktCreateMockSources, mktMockPrice,
  },
};

/* ---------- 命令行入口（仅技术验证；require 时不执行） ---------- */

if (require.main === module) {
  (async () => {
    const argv = process.argv.slice(2);
    const has = (f) => argv.indexOf(f) >= 0;
    if (!has("--smoke")) {
      process.stderr.write("用法: node market-client.cjs --smoke [--mock] [--json]\n");
      process.exit(2);
      return;
    }
    /* 环境变量只有命令行入口读取（§6.6） */
    const envMock = process.env.JIN10_MOCK === "quota" || process.env.JIN10_MOCK === "badkey" || process.env.JIN10_MOCK === "down"
      ? process.env.JIN10_MOCK
      : (process.env.JIN10_MOCK ? "ok" : "");
    const mock = has("--mock") ? "ok" : envMock;
    const apiKey = mock ? "" : String(process.env.JIN10_API_KEY || "").trim();
    const client = createMarketClient({ apiKey, mock: mock || undefined, log() {} });
    const codes = MARKET_DEFAULT_WATCHLIST.slice();
    const res = await client.refreshQuotes(codes);
    const snap = client.snapshot({ codes });
    if (has("--json")) {
      process.stdout.write(JSON.stringify({
        mock: !!mock,
        ok: res.ok,
        failed: res.failed,
        error: res.error,
        quotes: snap.quotes.map((q) => ({
          code: q.code, name: q.name, price: q.price == null ? null : q.price,
          changePercent: q.changePercent == null ? null : q.changePercent,
          source: q.source == null ? null : q.source, pending: !!q.pending, stale: !!q.stale,
        })),
      }, null, 2) + "\n");
    } else {
      if (mock) process.stdout.write("(mock 模式：离线确定数据，非真实行情)\n");
      for (const q of snap.quotes) {
        const priceText = q.price == null ? "--" : q.price.toFixed(Math.min(q.decimals == null ? 2 : q.decimals, 4));
        const pctText = q.changePercent == null ? "--" : (q.changePercent > 0 ? "+" : "") + q.changePercent.toFixed(2) + "%";
        const srcText = q.pending ? "pending" : String(q.source == null ? "unknown" : q.source);
        process.stdout.write(q.code + " " + q.name + " " + priceText + " " + pctText + " " + srcText + "\n");
      }
    }
    const exitCode = res.ok.length > 0 ? 0 : 2;
    await client.stop();
    process.exit(exitCode);
  })().catch((e) => {
    process.stderr.write("smoke 失败: " + (e && e.message ? e.message : e) + "\n");
    process.exit(2);
  });
}
