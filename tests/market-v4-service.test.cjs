"use strict";
/* Market V4.0 服务层（facade / lifecycle）增量用例：R02/R12 逐资产交易状态、周月 K 聚合、日历多源合并与
 * 动态 TTL（R11）、显式时间窗、本地交易时钟与上游假日交叉核对、在线检索扇出、多源资讯按源取数、
 * 宏观序列、自定义资产、按页按周期刷新（R08）、高频标的（R09 配套）、排程分片、引擎导出面。
 * 全程离线：假源按路由器真实契约写（declares / execute(request, call) 回能力负载），零联网。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { loadMarket } = require("./helpers/market-slices.cjs");

const m = loadMarket({
  layers: ["core", "transport", "providers", "services"],
  expose: ["mktCreateService", "mktBuildRegistry", "MKT_INSTRUMENTS", "mktErr", "mktGetTradingClock", "mktDynamicCalendarTtlMs", "mktInstrumentOf", "mktAggregateOhlc", "mktRegisterCustomInstruments"],
});
const ENGINE = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "market-engine.cjs");

const XAU = "commodity:spot:XAUUSD";
/* 周三 10:00（北京）：A 股/港股盘中；美股前一日 21:00（美东）已收盘；现货外汇交易周内；加密 24×7。 */
const T0 = Date.UTC(2026, 11, 9, 2, 0, 0);

function fakeProvider(id, caps, execute, opts) {
  const o = opts || {};
  const calls = [];
  const manifest = {
    id, version: "t", authType: o.authType || "none", priority: o.priority == null ? 5 : o.priority,
    capabilities: caps, rateLimit: null, cachePolicy: {}, attribution: id, admission: "APPROVED",
  };
  return {
    id, manifest, priority: manifest.priority, calls,
    declares(capability, instrumentId) {
      for (const c of caps) {
        if (c.capability !== capability) continue;
        if (c.instrumentIds == null) return instrumentId == null;
        return instrumentId != null && c.instrumentIds.indexOf(instrumentId) >= 0;
      }
      return false;
    },
    symbolFor() { return null; },
    async execute(request, call) {
      calls.push({ request, call });
      return execute(request, call);
    },
  };
}

/* 构造服务：providers 为假源数组；时钟可控（clock.t 前进后手动 scheduler.tick()）。 */
function buildService(providers, opts) {
  const o = opts || {};
  const clock = { t: o.now == null ? T0 : o.now };
  const routes = Object.create(null);
  const byPriority = providers.slice().sort((a, b) => a.priority - b.priority);
  for (const p of byPriority) {
    for (const c of p.manifest.capabilities) {
      if (!routes[c.capability]) routes[c.capability] = [];
      if (routes[c.capability].indexOf(p.id) < 0) routes[c.capability].push(p.id);
    }
  }
  const providersCfg = Object.create(null);
  for (const p of providers) providersCfg[p.id] = { enabled: true };
  const transportCalls = [];
  const svc = m.mktCreateService({
    now: () => clock.t,
    jitter: () => 0,
    registry: { instruments: m.MKT_INSTRUMENTS, providers, routes },
    admission: providers.map((p) => ({ id: p.id, admission: "APPROVED", approvedAt: null, evidence: [], conditions: [], maintainerNeeds: [] })),
    config: { providers: providersCfg, refreshBaseSeconds: o.refreshBaseSeconds || 30, market_instruments_custom: o.custom },
    transport: { async fetch(url) { transportCalls.push(url); throw new Error("real network must not be used: " + url); } },
  });
  return { svc, clock, transportCalls, tick: () => svc.__internals().scheduler.tick() };
}
const q = (id, price, ts) => ({ instrumentId: id, price, change: 1, changePercent: 0.5, open: price - 1, high: price + 1, low: price - 2, previousClose: price - 1, volume: 10, providerTimestamp: ts });
const quoteRows = (ids, ts) => ({ quotes: ids.map((id, i) => q(id, 100 + i, ts)), providerTimestamp: ts });

/* 按工作日生成 n 根日线（末根 = 2026-12-04 周五）。 */
function dailyBars(n) {
  const out = [];
  const day = 24 * 3600e3;
  let ts = Date.UTC(2026, 11, 4);
  const asc = [];
  while (asc.length < n) {
    const wd = new Date(ts).getUTCDay();
    if (wd !== 0 && wd !== 6) asc.push(ts);
    ts -= day;
  }
  asc.reverse();
  for (let i = 0; i < asc.length; i++) {
    const open = 1000 + i * 3;
    asc[i] = { timestamp: asc[i], open, high: open + 9, low: open - 4, close: open + 5, volume: 100 + i, adjustment: "none", interval: "1d", session: "regular" };
  }
  return asc;
}

/* ============================================== R02 / R12 逐资产交易状态 ============================================== */
test("[V4-SVC-STATE-01] quote.batch 每一项的 marketStatus / marketSession / marketVerified 按该项自己的交易所算（R02/R12），不再恒为 unknown", async () => {
  const ids = ["index:SSE:000001", "index:HKEX:HSI", "index:US:SPX", "crypto:spot:BTCUSD", "fx:USD:JPY", "index:DE:GDAXI"];
  const fake = fakeProvider("fake", [{ capability: "quote.batch", instrumentIds: ids }], async (req) => quoteRows(req.instrumentIds, T0 - 60000));
  const { svc } = buildService([fake]);
  svc.enable();
  const res = await svc.query({ capability: "quote.batch", params: { instrumentIds: ids } });
  assert.ok(Array.isArray(res.data) && res.data.length === 6);
  const by = Object.fromEntries(res.data.map((r) => [r.instrumentId, r]));
  assert.equal(by["index:SSE:000001"].quality.marketStatus, "open", "周三 10:00 北京：A 股盘中");
  assert.equal(by["index:HKEX:HSI"].quality.marketStatus, "open", "周三 10:00 香港：港股盘中");
  assert.equal(by["index:US:SPX"].quality.marketStatus, "closed", "美东周二 21:00：美股已收盘");
  assert.equal(by["crypto:spot:BTCUSD"].quality.marketStatus, "open");
  assert.equal(by["crypto:spot:BTCUSD"].quality.marketSession, "24x7");
  assert.equal(by["fx:USD:JPY"].quality.marketStatus, "open", "现货外汇交易周内（纽约时间周二 21:00）");
  assert.equal(by["fx:USD:JPY"].quality.marketVerified, false, "现货外汇没有官方假日日历：交易周规则可用，但不声称「已验证」");
  assert.equal(by["index:DE:GDAXI"].quality.marketStatus, "unknown", "时钟不认识的交易所：诚实回 unknown");
  assert.equal(by["index:DE:GDAXI"].quality.marketVerified, false);
  for (const id of ids) {
    if (id === "index:DE:GDAXI" || id === "fx:USD:JPY") continue;
    assert.equal(by[id].quality.marketVerified, true, id + " 假日表覆盖期内：verified");
    assert.equal(typeof by[id].quality.marketSession, "string", id + " 带 sessionLabel");
  }
  /* 与纯函数时钟一致：状态映射 open→open / closed→closed / pre→pre-market / post→post-market / unknown→unknown */
  for (const id of ids) {
    const ins = m.mktInstrumentOf(id);
    const st = m.mktGetTradingClock(ins.exchange, T0).status;
    const want = st === "pre" ? "pre-market" : st === "post" ? "post-market" : (st === "open" || st === "closed" || st === "break") ? st : "unknown";
    assert.equal(by[id].quality.marketStatus, want, id);
  }
  /* 新鲜度与开闭市两维独立：同一批里数据都是 live，但市场状态各不相同 */
  assert.ok(res.data.every((r) => r.quality.freshness === "live"));
});

test("[V4-SVC-STATE-02] quote.latest 同样带市场状态；失败的项也带该项交易所的市场状态（界面能区分「休市」与「取数失败」）", async () => {
  const fake = fakeProvider("fake", [
    { capability: "quote.latest", instrumentIds: ["index:US:SPX"] },
    { capability: "quote.batch", instrumentIds: ["index:US:SPX", "index:SSE:000001"] },
  ], async (req) => {
    if (req.capability === "quote.latest") return { quotes: [q("index:US:SPX", 6821.45, T0 - 30000)], providerTimestamp: T0 - 30000 };
    return { quotes: [q("index:US:SPX", 6821.45, T0 - 30000)], providerTimestamp: T0 - 30000 };   // SSE 缺行 → 该项失败
  });
  const { svc } = buildService([fake]);
  svc.enable();
  const one = await svc.query({ capability: "quote.latest", instrumentId: "index:US:SPX" });
  assert.equal(one.quality.marketStatus, "closed");
  assert.equal(one.quality.marketVerified, true);
  const batch = await svc.query({ capability: "quote.batch", params: { instrumentIds: ["index:US:SPX", "index:SSE:000001"] } });
  const sse = batch.data.find((r) => r.instrumentId === "index:SSE:000001");
  assert.ok(sse.error, "缺行项带 error");
  assert.equal(sse.quality.status, "unavailable");
  assert.equal(sse.quality.marketStatus, "open", "取不到数不等于休市：该项交易所此刻在盘中");
});

test("[V4-SVC-BATCH-01] quote.batch 里没有批量来源的资产按自己的 quote.latest 候选链逐项取（回退链 / 熔断 / 预算 / 并发闸照常）；两类来源都没有的项只该项不可用", async () => {
  const GOLD = "commodity:spot:XAUUSD", CPI = "macro:US:CPIAUCSL", N225 = "index:JP:N225";
  const batchSrc = fakeProvider("batchsrc", [{ capability: "quote.batch", instrumentIds: [GOLD] }], async (req) => quoteRows(req.instrumentIds, T0 - 60000), { priority: 1 });
  const latestA = fakeProvider("latesta", [{ capability: "quote.latest", instrumentIds: [CPI] }], async () => { throw m.mktErr("http", "upstream status", { httpStatus: 503 }); }, { priority: 2 });
  const latestB = fakeProvider("latestb", [{ capability: "quote.latest", instrumentIds: [CPI] }], async (req) => quoteRows([req.instrumentId], T0 - 60000), { priority: 3 });
  const { svc } = buildService([batchSrc, latestA, latestB]);
  svc.enable();
  const res = await svc.query({ capability: "quote.batch", params: { instrumentIds: [GOLD, CPI, N225] } });
  assert.ok(Array.isArray(res.data) && res.data.length === 3);
  assert.deepEqual(res.data.map((r) => r.instrumentId), [GOLD, CPI, N225], "输出按输入顺序");
  assert.equal(res.data[0].source.providerId, "batchsrc");
  assert.equal(res.data[0].quote.price, 100);
  assert.equal(batchSrc.calls.length, 1, "有批量来源的项仍是一次批量请求");
  assert.equal(res.data[1].source.providerId, "latestb", "没有批量来源的项走单资产候选链：第一个失败换下一个");
  assert.deepEqual(res.data[1].source.fallbackFrom, ["latesta"], "该项的回退记录逐项保留");
  assert.equal(res.data[1].quote.instrumentId, CPI);
  assert.equal(res.data[1].quote.price, 100);
  assert.equal(res.data[1].quality.freshness, "live");
  assert.equal(latestA.calls.length, 1);
  assert.ok(latestA.calls.every((c) => c.request.capability === "quote.latest" && c.request.instrumentId === CPI && c.request.instrumentIds == null), "回退项按单资产形态发（不带批量的 instrumentIds）");
  assert.equal(latestB.calls.length, 1);
  assert.equal(res.data[2].error && res.data[2].error.code, "unavailable", "两类来源都没有：只该项不可用");
  assert.equal(res.data[2].quote, null);
  assert.equal(res.data[2].quality.status, "unavailable");
  assert.ok(res.data.every((r) => typeof r.quality.marketStatus === "string"), "逐项市场状态照常");
  /* 全部项都没有批量来源：整批都走单资产链，仍是 batch 形状 */
  const res2 = await svc.query({ capability: "quote.batch", params: { instrumentIds: [CPI] } });
  assert.equal(res2.data[0].source.providerId, "latestb");
  svc.dispose();
});

/* ============================================== 周月 K 聚合 ============================================== */
test("[V4-SVC-AGG-01] chart.ohlc 的周/月线由日线聚合（开=首/收=末/高低=极值、量求和、barCount）；缓存键含周期，周线请求不命中日线", async () => {
  const daily = dailyBars(45);   // 45 个工作日 ≈ 9 个 ISO 周、跨 11–12 月
  const fake = fakeProvider("fake", [{ capability: "chart.ohlc", instrumentIds: [XAU] }], async () => ({ bars: daily }));
  const { svc } = buildService([fake], { now: Date.UTC(2026, 11, 5, 12, 0) });   // 周六
  svc.enable();
  const d = await svc.query({ capability: "chart.ohlc", instrumentId: XAU, params: { limit: 320, interval: "1d" } });
  assert.equal(d.data.interval, "1d");
  assert.equal(d.data.bars.length, 45);
  assert.equal(fake.calls.length, 1);
  const w = await svc.query({ capability: "chart.ohlc", instrumentId: XAU, params: { limit: 320, interval: "1w" } });
  assert.equal(fake.calls.length, 2, "周线是独立缓存键：不命中日线");
  assert.equal(w.data.interval, "1w");
  assert.ok(w.quality.warnings.includes("aggregated-from-daily"), "聚合出来的周线必须标明来源是日线");
  assert.ok(!d.quality.warnings.includes("aggregated-from-daily"), "日线不带聚合警告");
  const expectW = m.mktAggregateOhlc(daily, "1w", { nowMs: Date.UTC(2026, 11, 5, 12, 0) });
  assert.equal(w.data.bars.length, expectW.length);
  for (let i = 0; i < expectW.length; i++) {
    const b = w.data.bars[i];
    assert.equal(b.timestamp, expectW[i].timestamp);
    assert.equal(b.open, expectW[i].open);
    assert.equal(b.close, expectW[i].close);
    assert.equal(b.high, expectW[i].high);
    assert.equal(b.low, expectW[i].low);
    assert.equal(b.volume, expectW[i].volume);
    assert.equal(b.barCount, expectW[i].barCount, "barCount = 该周并入的日线根数");
    assert.equal(typeof b.partial, "boolean");
    assert.equal(b.interval, "1w");
  }
  const firstWeek = expectW[0];
  const firstDayIdx = daily.findIndex((x) => x.timestamp === firstWeek.timestamp);
  assert.equal(w.data.bars[0].open, daily[firstDayIdx].open, "周开盘 = 该周第一根日线的开盘");
  await svc.query({ capability: "chart.ohlc", instrumentId: XAU, params: { limit: 320, interval: "1w" } });
  assert.equal(fake.calls.length, 2, "同周期同参数：命中缓存");
  const mo = await svc.query({ capability: "chart.ohlc", instrumentId: XAU, params: { limit: 320, interval: "1M" } });
  assert.equal(fake.calls.length, 3);
  assert.equal(mo.data.interval, "1M");
  assert.equal(mo.data.bars.length, 3, "45 个工作日（约 9 周）落在 10、11、12 三个月");
  assert.deepEqual(mo.data.bars.map((b) => new Date(b.timestamp).toISOString().slice(0, 7)), ["2026-10", "2026-11", "2026-12"]);
  assert.equal(mo.data.bars[2].close, daily[44].close, "月收盘 = 当月最后一根日线收盘");
  assert.equal(mo.data.bars.reduce((n, b) => n + b.barCount, 0), 45, "各月 barCount 之和 = 日线根数");
});

test("[V4-SVC-AGG-02] 上游已按目标周期给的（根上带 interval）不再二次聚合、不标 aggregated-from-daily", async () => {
  const weekly = dailyBars(10).slice(0, 4).map((b, i) => Object.assign({}, b, { interval: "1w", timestamp: Date.UTC(2026, 10, 2 + 7 * i) }));
  const fake = fakeProvider("fake", [{ capability: "chart.ohlc", instrumentIds: [XAU] }], async () => ({ bars: weekly }));
  const { svc } = buildService([fake], { now: Date.UTC(2026, 11, 9) });
  svc.enable();
  const w = await svc.query({ capability: "chart.ohlc", instrumentId: XAU, params: { limit: 320, interval: "1w" } });
  assert.equal(w.data.bars.length, 4);
  assert.deepEqual(w.data.bars.map((b) => b.open), weekly.map((b) => b.open));
  assert.equal(w.quality.warnings.includes("aggregated-from-daily"), false);
  assert.equal(w.data.bars[0].barCount, null, "上游没给 barCount：不知道就留 null");
});

/* ============================================== 日历：多源合并 / 动态 TTL / 时间窗 ============================================== */
const DAY = 86400e3;
const ev = (id, at, title) => ({ id, scheduledAt: at, title: title || id, importance: 3 });

test("[V4-SVC-CAL-01] 日历是多源合并：在册源全部各跑一次，按 id 去重、丢无 id / 无时间的行，结果带 sources", async () => {
  const calA = fakeProvider("calA", [{ capability: "calendar.economic", instrumentIds: null }], async () => ({ events: [ev("a1", T0 + 5 * DAY), ev("dup", T0 + 6 * DAY, "dup from A")] }), { priority: 1 });
  const calB = fakeProvider("calB", [{ capability: "calendar.economic", instrumentIds: null }], async () => ({
    events: [ev("b1", T0 + 4 * DAY), ev("dup", T0 + 6 * DAY, "dup from B"), { scheduledAt: T0 + 6.5 * DAY }, { id: "bad-time" }, ev("far", T0 + 9 * DAY)],
  }), { priority: 2 });
  const { svc } = buildService([calA, calB]);
  svc.enable();
  const res = await svc.query({ capability: "calendar.economic", params: { range: "week" } });
  assert.ok(Array.isArray(res.data), JSON.stringify(res.error));
  assert.deepEqual(res.data.map((e) => e.id), ["b1", "a1", "dup"], "range=week 窗外的 far 被裁；无 id/无时间的行丢弃；dup 只留一条");
  assert.equal(calA.calls.length, 1);
  assert.equal(calB.calls.length, 1, "两个源都跑（不是首源即停）");
  assert.deepEqual(res.sources, ["calA", "calB"]);
  assert.equal(res.data.filter((e) => e.id === "dup").length, 1);
  const one = calB.calls[0];
  assert.equal(one.request.capability, "calendar.economic");
  assert.equal(one.request.instrumentId, null);
});

test("[V4-SVC-CAL-02] 动态 TTL（R11）：事件都在数天外 → 条目 6 小时内命中缓存；有临近事件 → 很快就重新取", async () => {
  const far = fakeProvider("far", [{ capability: "calendar.economic", instrumentIds: null }], async () => ({ events: [ev("f1", T0 + 4 * DAY)] }));
  const a = buildService([far]);
  a.svc.enable();
  await a.svc.query({ capability: "calendar.economic", params: { range: "week" } });
  a.clock.t += 3600e3;
  await a.svc.query({ capability: "calendar.economic", params: { range: "week" } });
  assert.equal(far.calls.length, 1, "远期事件：1 小时后仍命中缓存");
  assert.equal(m.mktDynamicCalendarTtlMs([ev("f1", T0 + 4 * DAY)], T0, 30e3), 6 * 3600e3, "纯函数：最近的_event 4 天外 → 6 小时上限");
  a.clock.t += 6 * 3600e3 + 1000;
  await a.svc.query({ capability: "calendar.economic", params: { range: "week" } });
  assert.equal(far.calls.length, 2, "过了条目自己的有效期就重新取（不是死等 6 小时上限再由读路径判）");

  const near = fakeProvider("near", [{ capability: "calendar.economic", instrumentIds: null }], async (req, call) => ({ events: [ev("n1", call.now + 3 * 60000)] }));
  const b = buildService([near]);
  b.svc.enable();
  const first = await b.svc.query({ capability: "calendar.economic", params: { range: "week" } });
  assert.equal(first.error, null, "首轮必须取到数：" + JSON.stringify(first.error));
  assert.deepEqual(first.data.map((e) => e.id), ["n1"]);
  const ttl = m.mktDynamicCalendarTtlMs([ev("n1", T0 + 3 * 60000)], T0, 30e3);
  assert.ok(ttl >= 30e3 && ttl <= 10 * 60000, "临近事件：TTL 落在 30 秒地板与 10 分钟短窗上限之间，实际 " + ttl);
  b.clock.t += ttl + 1000;
  await b.svc.query({ capability: "calendar.economic", params: { range: "week" } });
  assert.equal(near.calls.length, 2, "临近事件：TTL 一过就重新取");
  a.svc.dispose(); b.svc.dispose();
});

test("[V4-SVC-CAL-03] 显式时间窗：fromMs/toMs 必须同给、to > from、窗口 ≤ 62 天；合法窗口优先于 range", async () => {
  const cal = fakeProvider("cal", [{ capability: "calendar.economic", instrumentIds: null }], async () => ({ events: [ev("e1", T0 + 3600e3), ev("e2", T0 + 3 * DAY), ev("e3", T0 + 40 * DAY)] }));
  const { svc } = buildService([cal]);
  svc.enable();
  for (const bad of [{ fromMs: T0 }, { toMs: T0 + DAY }, { fromMs: T0 + DAY, toMs: T0 }, { fromMs: T0, toMs: T0 }, { fromMs: T0, toMs: T0 + 63 * DAY }]) {
    const r = await svc.query({ capability: "calendar.economic", params: bad });
    assert.equal(r.error && r.error.code, "invalid_data", JSON.stringify(bad));
    assert.match(r.error.message, /calendarWindow/);
  }
  assert.equal(cal.calls.length, 0, "非法窗口零请求");
  const win = await svc.query({ capability: "calendar.economic", params: { range: "today", fromMs: T0, toMs: T0 + 45 * DAY } });
  assert.deepEqual(win.data.map((e) => e.id), ["e1", "e2", "e3"], "显式窗口优先于 range=today");
  const narrow = await svc.query({ capability: "calendar.economic", params: { fromMs: T0 + 2 * DAY, toMs: T0 + 45 * DAY } });
  assert.deepEqual(narrow.data.map((e) => e.id), ["e2", "e3"]);
});

/* ============================================== 本地交易时钟与上游假日交叉核对 ============================================== */
test("[V4-SVC-CLOCK-01] trading.clock 是本地能力：零请求；带交易所时钟、四地时钟与假日表覆盖范围；没有上游日历时 crossCheck 为 null（不把「没比」说成「一致」）", async () => {
  const fake = fakeProvider("fake", [{ capability: "quote.latest", instrumentIds: [XAU] }], async () => ({ quotes: [q(XAU, 2000, T0)] }));
  const { svc, transportCalls } = buildService([fake]);
  svc.enable();
  const res = await svc.query({ capability: "trading.clock", params: { exchange: "US" } });
  assert.equal(transportCalls.length, 0);
  assert.equal(fake.calls.length, 0);
  assert.equal(res.data.now, T0);
  assert.equal(res.data.clock.status, "closed");
  assert.equal(res.data.clock.timezone, "America/New_York");
  assert.equal(res.data.crossCheck, null);
  assert.deepEqual(Object.keys(res.data.global), ["SSE", "HKEX", "LSE", "US"], "四地时钟：沪/港/伦/美");
  assert.equal(res.data.global.SSE.status, "open");
  assert.equal(res.data.global.US.status, "closed");
  assert.equal(res.data.global.LSE.status, "closed", "伦敦 02:00Z 未开");
  assert.ok(res.data.coverage.US, "假日表覆盖截止日");
  const none = await svc.query({ capability: "trading.clock", params: {} });
  assert.equal(none.data.clock, null, "不带交易所：只给全球时钟");
});

test("[V4-SVC-CLOCK-02] 在册源声明 calendar.trading 时取其休市表交叉核对：一致 → verified 照旧；有内置表没有的休市日 → 时钟按并集重算并标 verified:false + source-mismatch", async () => {
  const mk = (holidays) => fakeProvider("calx", [{ capability: "calendar.trading", instrumentIds: null }], async (req, call) => ({
    status: { exchange: String(req.params.exchange).toUpperCase(), isOpen: true, session: "regular", t: Math.floor(call.now / 1000), timezone: "America/New_York", holiday: null },
    holidays: holidays.map((date) => ({ name: "upstream " + date, date, tradingHour: null })),
    providerTimestamp: call.now,
  }), { priority: 1 });
  const match = buildService([mk(["2026-12-25", "2027-01-01", "2027-01-18"])]);   // 与内置表在 60 天窗内的休市日完全一致
  match.svc.enable();
  const ok = await match.svc.query({ capability: "trading.clock", params: { exchange: "US" } });
  assert.equal(ok.data.crossCheck.checked, true);
  assert.equal(ok.data.crossCheck.mismatch, false);
  assert.equal(ok.data.clock.verified, true);
  assert.equal(ok.data.clock.calendarNote, null);
  assert.deepEqual(ok.data.crossCheck.builtinOnly, []);
  assert.deepEqual(ok.data.crossCheck.sourceOnly, []);

  const extra = buildService([mk(["2026-12-25", "2027-01-01", "2027-01-18", "2027-01-06"])]);   // 多一个内置表没有的 2027-01-06
  extra.svc.enable();
  const bad = await extra.svc.query({ capability: "trading.clock", params: { exchange: "US" } });
  assert.equal(bad.data.crossCheck.checked, true);
  assert.equal(bad.data.crossCheck.mismatch, true);
  assert.deepEqual(bad.data.crossCheck.sourceOnly, ["2027-01-06"]);
  assert.equal(bad.data.clock.verified, false, "有分歧：不再声称已验证");
  assert.equal(bad.data.clock.calendarNote, "source-mismatch");
  assert.equal(bad.data.crossCheck.source, "calx");

  /* 并集生效：2027-01-06（周三）这天上游说休市，时钟不得再报开市 */
  const onDay = buildService([mk(["2027-01-06"])], { now: Date.UTC(2027, 0, 6, 15, 0) });   // 10:00 美东
  onDay.svc.enable();
  const at = await onDay.svc.query({ capability: "trading.clock", params: { exchange: "US" } });
  assert.equal(at.data.crossCheck.mismatch, true);
  assert.equal(at.data.clock.status, "closed", "上游说这天休市：不得再报开市");
  assert.equal(at.data.clock.sessionLabel, "holiday");
  assert.equal(at.data.clock.holidayName, "upstream-calendar");
  const control = m.mktGetTradingClock("US", Date.UTC(2027, 0, 6, 15, 0));
  assert.equal(control.status, "open", "对照：内置表单独看这天是开市的（所以必须交叉核对才看得出分歧）");
  match.svc.dispose(); extra.svc.dispose(); onDay.svc.dispose();
});

/* ============================================== 在线检索扇出 ============================================== */
test("[V4-SVC-SEARCH-01] instrument.search：本地目录分页（零请求）；online=true 才对在册在线源逐源扇出，条目归一并尽量拼规范候选 ID", async () => {
  const coingecko = fakeProvider("coingecko", [{ capability: "instrument.search", instrumentIds: null }], async () => ({
    results: [{ symbol: "PEPE", name: "Pepe", kind: "crypto", exchange: "CRYPTO", currency: "USD", providerSymbol: "pepe" }, { symbol: "bad sym!", providerSymbol: "x-1" }],
  }), { priority: 1 });
  const tickflow = fakeProvider("tickflow", [{ capability: "instrument.search", instrumentIds: null }], async () => ({
    items: [{ symbol: "AAPL", exchange: "US", instrumentType: "equity", providerSymbol: "AAPL.US" }],
  }), { priority: 2 });
  const broken = fakeProvider("broken", [{ capability: "instrument.search", instrumentIds: null }], async () => { throw m.mktErr("network", "down"); }, { priority: 3 });
  const { svc } = buildService([coingecko, tickflow, broken]);
  svc.enable();
  const local = await svc.query({ capability: "instrument.search", params: { keyword: "gold", limit: 5 } });
  assert.ok(Array.isArray(local.data) && local.data.length >= 1);
  assert.equal(local.page.total, local.data.length);
  assert.equal(local.online, undefined, "没要求在线：不出网");
  assert.equal(coingecko.calls.length + tickflow.calls.length + broken.calls.length, 0);
  const all = await svc.query({ capability: "instrument.search", params: { limit: 5, offset: 10 } });
  assert.equal(all.page.total, 126);
  assert.equal(all.page.offset, 10);
  const online = await svc.query({ capability: "instrument.search", params: { keyword: "pe", online: true } });
  assert.equal(coingecko.calls.length + tickflow.calls.length + broken.calls.length, 3, "三个在册在线源各跑一次");
  assert.equal(online.online.status, "ok");
  assert.equal(online.online.sources.length, 3);
  const cg = online.online.sources.find((s) => s.providerId === "coingecko");
  assert.equal(cg.ok, true);
  assert.deepEqual(cg.items.map((it) => it.candidateId), ["crypto:spot:PEPEUSD", null], "能按确定性规则拼的才给候选 ID；拼不出留 null");
  assert.equal(cg.items[0].providerSymbol, "pepe");
  const tf = online.online.sources.find((s) => s.providerId === "tickflow");
  assert.equal(tf.items[0].candidateId, "equity:US:AAPL");
  const bk = online.online.sources.find((s) => s.providerId === "broken");
  assert.equal(bk.ok, false);
  assert.equal(bk.error, "network", "失败的源如实列出，不影响其它源");
  const noKw = await svc.query({ capability: "instrument.search", params: { online: true } });
  assert.equal(noKw.online.status, "skipped", "没有关键词不做在线检索");
});

test("[V4-SVC-SEARCH-02] tiantian 基金候选进在线扇出（A6b 真机轮补）：kind=fund 行拼 fund:CN:<六位代码>；非六位代码不给候选 ID", async () => {
  const tiantian = fakeProvider("tiantian", [{ capability: "instrument.search", instrumentIds: null }], async () => ({
    results: [
      { symbol: "000001", name: "华夏成长混合", kind: "fund", providerSymbol: "000001", currency: null },
      { symbol: "12ab", name: "坏行", kind: "fund", providerSymbol: "12ab", currency: null },
    ],
  }), { priority: 1 });
  const { svc } = buildService([tiantian]);
  svc.enable();
  const online = await svc.query({ capability: "instrument.search", params: { keyword: "华夏", online: true } });
  assert.equal(online.online.status, "ok");
  const tt = online.online.sources.find((x) => x.providerId === "tiantian");
  assert.equal(tt.ok, true);
  assert.deepEqual(tt.items.map((it) => it.candidateId), ["fund:CN:000001", null], "六位代码才拼 fund:CN 候选 ID");
  assert.equal(tt.items[0].instrumentType, "fund");
});

/* ============================================== 多源资讯按源取数 ============================================== */
test("[V4-SVC-NEWS-01] news.feed 的 params.source 指定在册源：只跑该源、不回退；未知源 → unavailable 零请求", async () => {
  const item = (i, ts) => ({ id: "x" + i, title: "T" + i, publishedAt: ts });
  const newsA = fakeProvider("newsA", [{ capability: "news.feed", instrumentIds: null }], async () => ({ items: [item(1, T0 - 1000)], hasMore: false, cursor: null }), { priority: 1 });
  const newsB = fakeProvider("newsB", [{ capability: "news.feed", instrumentIds: null }], async () => ({ items: [item(2, T0 - 2000)], hasMore: false, cursor: null }), { priority: 2 });
  const { svc } = buildService([newsA, newsB]);
  svc.enable();
  const any = await svc.query({ capability: "news.feed", params: { limit: 20 } });
  assert.equal(any.data.items[0].id, "x1", "不指定源：按路由顺序首源");
  const fromB = await svc.query({ capability: "news.feed", params: { source: "newsB", limit: 20 } });
  assert.equal(fromB.source.providerId, "newsB");
  assert.equal(fromB.data.items[0].id, "x2");
  assert.equal(newsA.calls.length, 1, "指定 newsB 时不再跑 newsA");
  assert.equal(newsB.calls.length, 1);
  const none = await svc.query({ capability: "news.feed", params: { source: "nope" } });
  assert.equal(none.error && none.error.code, "unavailable");
});

/* ============================================== 宏观序列 ============================================== */
test("[V4-SVC-MACRO-01] macro.series 透传观测序列；宏观资产的报价与 K 线允许 0 / 负值（利差是观测值不是价格），价格资产仍拒绝", async () => {
  const KEY = "macro:US:T10Y2Y";
  const obs = [{ date: "2026-12-03", value: 0.11 }, { date: "2026-12-04", value: 0.09 }, { date: "2026-12-07", value: 0 }, { date: "2026-12-08", value: -0.02 }];
  const ts = Date.UTC(2026, 11, 8);
  const fake = fakeProvider("mac", [
    { capability: "macro.series", instrumentIds: [KEY] },
    { capability: "quote.latest", instrumentIds: [KEY, XAU] },
    { capability: "chart.ohlc", instrumentIds: [KEY] },
  ], async (req) => {
    if (req.capability === "macro.series") return { seriesId: "T10Y2Y", instrumentId: KEY, observations: obs.map((o) => Object.assign({ timestamp: Date.parse(o.date) }, o)), latest: -0.02, previous: 0, change: -0.02, warnings: [] };
    if (req.capability === "quote.latest") return { quotes: [q(req.instrumentId, req.instrumentId === KEY ? -0.02 : 0, ts)], providerTimestamp: ts };
    return { bars: obs.map((o) => ({ timestamp: Date.parse(o.date), open: o.value, high: o.value, low: o.value, close: o.value, volume: null })) };
  });
  const { svc } = buildService([fake]);
  svc.enable();
  const series = await svc.query({ capability: "macro.series", instrumentId: KEY, params: { limit: 120 } });
  assert.equal(series.data.observations.length, 4);
  assert.equal(series.data.latest, -0.02);
  assert.equal(series.error, null);
  const quote = await svc.query({ capability: "quote.latest", instrumentId: KEY });
  assert.equal(quote.data.price, -0.02, "宏观观测值可为负");
  const bars = await svc.query({ capability: "chart.ohlc", instrumentId: KEY, params: { limit: 30 } });
  assert.equal(bars.data.bars.length, 4, "含 0 与负值的观测 K 线不被按价格规则拒掉");
  const bad = await svc.query({ capability: "quote.latest", instrumentId: XAU });
  assert.equal(bad.error, null, "报价路径不做 >0 校验（价格 0 由装配层按缺价处理，行为与 V3 一致）");
});

/* ============================================== 自定义资产 ============================================== */
test("[V4-SVC-CUSTOM-01] 自定义资产：构造配置即登记；applyConfig 重登记有增/删/改则强制重建登记表并清缓存；移除后旧条目读不到、查询回 unsupported", async () => {
  const NEW = "crypto:spot:NEWUSD";
  const custom = { id: NEW, name: { zh: "新币", en: "NewCoin" }, currency: "USD", exchange: "CRYPTO", providerSymbols: { coingecko: "newcoin", coinbase: "NEW-USD" } };
  const providersCfg = { coingecko: { enabled: true } };
  const mkSvc = (cfgCustom) => {
    const clock = { t: T0 };
    return m.mktCreateService({
      now: () => clock.t, jitter: () => 0, admission: undefined,
      config: { providers: providersCfg, refreshBaseSeconds: 30, market_instruments_custom: cfgCustom },
      transport: { async fetch(url) {
        if (url.startsWith("https://api.coingecko.com/api/v3/coins/markets?")) {
          const json = JSON.stringify([{ id: "newcoin", symbol: "NEW", name: "NewCoin", current_price: 1.25, total_volume: 1000, high_24h: 1.3, low_24h: 1.2, price_change_24h: 0.05, price_change_percentage_24h: 4.1, last_updated: new Date(T0 - 20000).toISOString() }]);
          return { statusCode: 200, headers: {}, bytes: Buffer.from(json) };
        }
        throw new Error("unexpected url " + url);
      } },
    });
  };
  try {
    const svc = mkSvc([custom]);
    svc.enable();
    assert.equal(m.mktInstrumentOf(NEW) != null, true, "构造即登记");
    const ok = await svc.query({ capability: "quote.latest", instrumentId: NEW });
    assert.equal(ok.error, null, "自定义资产经 coingecko 适配器按 providerSymbol 取数：" + JSON.stringify(ok.error));
    assert.equal(ok.data.price, 1.25);
    assert.equal(ok.data.instrumentId, NEW);
    assert.equal(svc.health().customInstruments, 1);
    /* 同 id 改内容（updated）→ 强制重建 */
    svc.applyConfig({ enabled: true, providers: providersCfg, market_instruments_custom: [Object.assign({}, custom, { name: { zh: "新币2", en: "NewCoin2" } })] });
    assert.equal(m.mktInstrumentOf(NEW).name.zh, "新币2");
    /* 移除 → unsupported、缓存不可读 */
    svc.applyConfig({ enabled: true, providers: providersCfg, market_instruments_custom: [] });
    assert.equal(m.mktInstrumentOf(NEW), undefined);
    const gone = await svc.query({ capability: "quote.latest", instrumentId: NEW });
    assert.equal(gone.error && gone.error.code, "unsupported");
    assert.equal(svc.health().customInstruments, 0);
    svc.dispose();
    /* 非法条目（与内置目录撞名 / 形态不符）被拒，不影响合法条目 */
    const svc2 = mkSvc([{ id: "crypto:spot:BTCUSD", name: "x", providerSymbols: { coingecko: "bitcoin" } }, { id: "bad id", name: "x" }, custom]);
    svc2.enable();
    assert.equal(svc2.health().customInstruments, 1, "只有合法的一条在册");
    svc2.dispose();
  } finally {
    m.mktRegisterCustomInstruments([]);   // 全进程一张表：用例收尾清空，不串到别的用例
  }
});

/* ============================================== 按页按周期刷新 ============================================== */
test("[V4-SVC-REFRESH-01] refresh 按页按周期：watchlist 按 32 分片；quote 的 period 决定发 K 线还是分时；calendar/news/macro 各自发对应能力", async () => {
  const ids = m.MKT_INSTRUMENTS.slice(0, 40).map((x) => x.id);
  const cal = fakeProvider("cal", [
    { capability: "quote.batch", instrumentIds: ids },
    { capability: "quote.latest", instrumentIds: [XAU] },
    { capability: "chart.intraday", instrumentIds: [XAU] },
    { capability: "chart.ohlc", instrumentIds: [XAU] },
    { capability: "calendar.economic", instrumentIds: null },
    { capability: "news.feed", instrumentIds: null },
    { capability: "macro.series", instrumentIds: ["macro:US:DGS10"] },
  ], async (req) => {
    if (req.capability === "quote.batch") return quoteRows(req.instrumentIds, T0 - 1000);
    if (req.capability === "quote.latest") return { quotes: [q(XAU, 2000, T0 - 1000)], providerTimestamp: T0 - 1000 };
    if (req.capability === "chart.ohlc") return { bars: dailyBars(10) };
    if (req.capability === "chart.intraday") return { points: [{ timestamp: T0 - 60000, price: 2000, volume: 1 }], providerTimestamp: T0 - 60000 };
    if (req.capability === "calendar.economic") return { events: [ev("c1", T0 + 3600e3)] };
    if (req.capability === "news.feed") return { items: [{ id: "n1", title: "N", publishedAt: T0 - 1000 }], hasMore: false, cursor: null };
    return { seriesId: "DGS10", observations: [{ date: "2026-12-08", value: 4.2, timestamp: Date.UTC(2026, 11, 8) }], latest: 4.2, previous: 4.1, change: 0.1 };
  });
  const { svc } = buildService([cal]);
  svc.enable();
  const caps = () => cal.calls.map((c) => c.request.capability);
  const wl = await svc.refresh({ scope: "watchlist", instrumentIds: ids });
  assert.ok(Array.isArray(wl) && wl.length === 2, "40 项 → 2 片");
  const chunkMap = new Map();
  for (const c of cal.calls) if (c.request.capability === "quote.batch") chunkMap.set(c.request.params.instrumentIds.join(","), c.request.params.instrumentIds);
  const chunkList = Array.from(chunkMap.values());
  assert.deepEqual(chunkList.map((c) => c.length), [32, 8], "整片 32 + 8（子组调用各自带所属整片的参数）");
  cal.calls.length = 0;
  const qs = await svc.refresh({ scope: "quotes", instrumentIds: ids.concat([ids[0], "not-an-id", 7]) });
  assert.ok(Array.isArray(qs) && qs.length === 2, "quotes（市场页可见行等任意资产集）与 watchlist 同一分片口径：去重丢非法后 41 项 → 2 片");
  const qChunks = new Map();
  for (const c of cal.calls) if (c.request.capability === "quote.batch") qChunks.set(c.request.params.instrumentIds.join(","), c.request.params.instrumentIds);
  const qList = Array.from(qChunks.values());
  assert.deepEqual(qList.map((c) => c.length), [32, 9], "32 + 9（重复项去掉、非字符串丢弃）");
  assert.equal(qList[1][8], "not-an-id", "服务层不剔目录外 id：交路由按 ADR D20 逐项回 unsupported");
  cal.calls.length = 0;
  assert.deepEqual(await svc.refresh({ scope: "quotes", instrumentIds: [] }), [], "quotes 空集：零任务零请求");
  assert.deepEqual(await svc.refresh({ scope: "quotes", instrumentIds: ["", 7] }), [], "全是非法项：同空集");
  assert.deepEqual(cal.calls, [], "空集不发任何请求");
  cal.calls.length = 0;
  await svc.refresh({ scope: "quote", instrumentId: XAU, period: "1M" });
  assert.deepEqual(caps(), ["quote.latest", "chart.ohlc"], "月K：报价 + K 线，不发分时 (R08)");
  assert.equal(cal.calls[1].request.params.interval, "1M");
  cal.calls.length = 0;
  await svc.refresh({ scope: "quote", instrumentId: XAU, period: "1h" });
  assert.deepEqual(caps(), ["quote.latest", "chart.intraday"]);
  assert.equal(cal.calls[1].request.params.range, "1h");
  cal.calls.length = 0;
  await svc.refresh({ scope: "quote", instrumentId: XAU });            // 只带旧调用形态（无 period）：语义不变
  assert.deepEqual(caps(), ["quote.latest", "chart.intraday"]);
  assert.equal(cal.calls[1].request.params.range, "1d");
  cal.calls.length = 0;
  const calRes = await svc.refresh({ scope: "calendar", fromMs: T0, toMs: T0 + 2 * DAY });
  assert.deepEqual(caps(), ["calendar.economic"]);
  assert.deepEqual(calRes[0].data.map((e) => e.id), ["c1"]);
  cal.calls.length = 0;
  await svc.refresh({ scope: "news" });
  assert.deepEqual(caps(), ["news.feed"]);
  cal.calls.length = 0;
  const mac = await svc.refresh({ scope: "macro", instrumentId: "macro:US:DGS10" });
  assert.deepEqual(caps(), ["macro.series"]);
  assert.equal(mac[0].data.latest, 4.2);
  const noId = await svc.refresh({ scope: "macro" });
  assert.equal(noId[0].error.code, "invalid_data", "macro 刷新必须带 instrumentId");
  const unknown = await svc.refresh({ scope: "nope" });
  assert.equal(unknown[0].error.code, "invalid_data", "未知 scope 拒绝");
});

/* ============================================== 排程：32 分片与高频标的 ============================================== */
test("[V4-SVC-SCHED-01] 排程 quote.batch 一律按 ≤32 分片；需求级 params 透传；高频标的走短间隔并绕过 TTL，普通标的照旧走缓存", async () => {
  const ids = m.MKT_INSTRUMENTS.slice(0, 36).map((x) => x.id);
  const FAST = ids[0];
  const chunks = new Map();
  const fake = fakeProvider("fake", [
    { capability: "quote.batch", instrumentIds: ids },
    { capability: "chart.intraday", instrumentIds: [XAU] },
  ], async (req, call) => {
    if (req.capability === "quote.batch") {
      const chunk = req.params.instrumentIds;
      chunks.set(chunk.join(","), chunk.slice());
      return quoteRows(req.instrumentIds, call.now - 1000);
    }
    return { points: [{ timestamp: call.now - 30000, price: 1, volume: 1 }], providerTimestamp: call.now - 30000 };
  });
  const { svc, clock, tick } = buildService([fake], { refreshBaseSeconds: 30 });
  svc.enable();
  const h = svc.subscribe({ visibility: "visible", capabilities: ["quote.batch", "chart.intraday"], ids: ids.concat([XAU]), priority: 0,
    params: { "chart.intraday": { range: "4h", points: 120 }, "quote.batch": { instrumentIds: ["evil"] } },   // 批量参数由排程器决定：需求里的 instrumentIds 不得生效
    fastIds: [FAST], expiresAt: null });
  assert.ok(h, "订阅成功");
  await new Promise((r) => setTimeout(r, 30));   // 首个周期（定时器 1ms）
  const first = Array.from(chunks.values());
  assert.equal(first.length, 3, "36 个资产 → 普通标的 2 片 + 高频标的单独 1 片");
  assert.deepEqual(first.map((c) => c.length).sort((a, b) => b - a), [32, 3, 1]);
  assert.deepEqual(first.find((c) => c.length === 1), [FAST], "高频标的单独成片");
  const intra = fake.calls.find((c) => c.request.capability === "chart.intraday");
  assert.ok(intra, "chart.intraday 也被排程");
  assert.equal(intra.request.params.range, "4h", "需求级参数透传");
  assert.equal(intra.request.params.points, 120);
  assert.ok(first.every((c) => c.indexOf("evil") < 0), "需求里塞的 instrumentIds 不生效");
  assert.equal(m.mktInstrumentOf("evil"), undefined);
  const batchCalls = () => fake.calls.filter((c) => c.request.capability === "quote.batch");
  const normalChunkCalls = () => batchCalls().filter((c) => c.request.params.instrumentIds.length > 1).length;
  const normal0 = normalChunkCalls();
  const before = fake.calls.length;
  clock.t += 31000;                                 // 31 秒后：只有高频标的到期（30s），普通标的 120s 未到
  tick();
  await new Promise((r) => setTimeout(r, 30));
  const afterFast = batchCalls().slice(batchCalls().length - (fake.calls.length - before > 0 ? 1 : 0)).concat([]);
  void afterFast;
  const newFast = batchCalls().filter((c) => c.request.params.instrumentIds.length === 1).length;
  assert.equal(newFast, 2, "31 秒后高频标的重新取数一次（首轮 + 本轮）");
  assert.equal(normalChunkCalls(), normal0, "普通标的在 120s 内不重复取数");
  clock.t += 31000;                                 // 62 秒：仍在普通标的的 120s 间隔内
  tick();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(batchCalls().filter((c) => c.request.params.instrumentIds.length === 1).length, 3, "62 秒：高频标的第三次");
  assert.equal(normalChunkCalls(), normal0, "普通标的仍未重复");
  svc.dispose();
});

/* ============================================== 引擎导出面 ============================================== */
test("[V4-SVC-EXPORT-01] 引擎整包导出：VERSION 4.0.0 / 协议 2 / 默认启用表 / 能力与限额 / core 纯函数面与引擎同源", () => {
  const eng = require(ENGINE);
  assert.equal(eng.VERSION, "4.0.0");
  assert.equal(eng.PROTOCOL_VERSION, 2);
  assert.equal(eng.PROVIDER_ADMISSION.length, 18);   // 2026-12-16 P2 波：+sina-boards → 19 条；加固轮 → 20 条；2026-12-17 bls/twelvedata 退役 → 18 条
  assert.deepEqual(Object.keys(eng.PROVIDER_DEFAULTS).sort(), ["builtin-calendar", "coinbase", "coingecko", "eastmoney", "eastmoney-data", "eastmoney-emdatah5", "fednews", "finnhub", "frankfurter", "fred", "hithink", "jin10", "sina", "sina-boards", "tencent", "tiantian", "tickflow", "ustreasury"]);
  assert.ok(eng.CAPABILITIES.includes("trading.clock") && eng.CAPABILITIES.includes("macro.series") && eng.CAPABILITIES.includes("calendar.trading"));
  assert.deepEqual(eng.LOCAL_CAPABILITIES, ["trading.clock"]);
  assert.equal(eng.LIMITS.batchMax, 32);
  assert.equal(eng.LIMITS.chartBarsMax, 320);
  assert.equal(eng.DEFAULT_CHIP_INSTRUMENT, "commodity:spot:XAUUSD");
  assert.ok(eng.DEFAULT_WATCHLIST.length > 0);
  assert.ok(Object.isFrozen(eng) && Object.isFrozen(eng.core) && Object.isFrozen(eng.core.indicators));
  const c = eng.core;
  assert.equal(c.instruments.all().length, 126);
  assert.equal(typeof c.indicators.rsi, "function");
  assert.equal(typeof c.indicators.kdj, "function");
  assert.equal(typeof c.clock.get, "function");
  assert.equal(c.clock.get("SSE", T0).status, "open");
  assert.equal(typeof c.alerts.createEngine, "function");
  assert.equal(typeof c.instruments.search, "function");
  const rsi = c.indicators.rsi(Array.from({ length: 40 }, (_, i) => 100 + Math.sin(i / 3) * 5), 14);
  assert.ok(rsi != null && rsi.length === 40, "纯函数面可用");
  assert.equal(eng.LIMITS.watchlistMax, 200, "V4 自选容量 200（契约 B；原 50）");
  assert.equal(eng.LIMITS.customInstrumentsMax, 100);
  assert.equal(typeof eng.describeRegistry, "function", "V4：登记表描述导出（挂载据此算 quotable / 周期可达）");
});

// V4：挂载层要回答「这个资产现在报价可用吗、哪些周期可达、谁供的数据」——目录可用 ≠ 报价可用。
// describeRegistry 按三道门（配置启用 → 准入登记 → 凭据/同意）装配后，逐资产逐能力列出在册的源。
test("[V4-SVC-EXPORT-02] describeRegistry 按门装配的覆盖表：默认门 14 家在册（2026-12-16 四新源默认开）；关源即从覆盖消失；需凭据源有凭据才出现；准入表过滤生效；只列目录资产且无原型", () => {
  const eng = require(ENGINE);
  const defaults = Object.fromEntries(Object.keys(eng.PROVIDER_DEFAULTS).map((id) => [id, { enabled: eng.PROVIDER_DEFAULTS[id] }]));
  const everything = Object.fromEntries(Object.keys(eng.PROVIDER_DEFAULTS).map((id) => [id, { enabled: true }]));
  const flat = (row) => Object.assign({}, row);   // coverage 行是无原型宿主：与字面量比较前摊成普通对象
  const r0 = eng.describeRegistry({ providers: defaults });
  assert.deepEqual(r0.providers.map((p) => p.id).sort(),
    ["builtin-calendar", "coinbase", "coingecko", "eastmoney", "eastmoney-data", "eastmoney-emdatah5", "fednews", "frankfurter", "fred", "sina", "sina-boards", "tencent", "tiantian", "ustreasury"],
    "默认门：14 个免 key 源在册（2026-12-16 维护者决定四新源默认开；与 ADM-02 登记门口径一致）");
  assert.deepEqual(r0.routes["quote.batch"], ["sina", "tencent", "ustreasury", "coingecko", "frankfurter"]);
  assert.deepEqual(r0.routes["calendar.economic"], ["builtin-calendar"]);
  assert.equal(r0.routes["calendar.trading"], undefined, "默认门下没有交易日历源（路由表里根本没有这项能力）");
  assert.ok(r0.providers.every((p) => Array.isArray(p.capabilities) && p.capabilities.length > 0 && Number.isFinite(p.priority)), "逐源带能力清单与优先级");
  assert.deepEqual(flat(r0.coverage["commodity:spot:XAUUSD"]),
    { "quote.latest": ["sina", "tencent"], "quote.batch": ["sina", "tencent"], "chart.intraday": ["sina"] },
    "逐资产逐能力列源：黄金分时只有新浪");
  assert.deepEqual(flat(r0.coverage["crypto:spot:BTCUSD"]),
    { "quote.latest": ["coinbase", "coingecko"], "quote.batch": ["coingecko"], "chart.intraday": ["coinbase", "coingecko"], "chart.ohlc": ["coinbase", "coingecko"] });
  assert.deepEqual(flat(r0.coverage["macro:US:DGS10"]),
    { "macro.series": ["ustreasury", "fred"], "quote.latest": ["ustreasury", "fred"], "quote.batch": ["ustreasury"], "chart.ohlc": ["ustreasury", "fred"] });
  assert.deepEqual(flat(r0.coverage["equity:US:AAPL"]), {}, "默认门下美股个股无源（目录可用 ≠ 报价可用）");
  assert.equal(Object.keys(r0.coverage).length, 126, "覆盖表只列目录资产（内置）");
  assert.equal(Object.getPrototypeOf(r0.coverage), null, "无原型宿主：__proto__ / constructor 穿透不了");
  assert.equal(Object.getPrototypeOf(r0.coverage["equity:US:AAPL"]), null, "逐资产覆盖表同样无原型");
  /* 关掉新浪：黄金的报价只剩腾讯、分时变空（周期不可达要给原因） */
  const offSina = eng.describeRegistry({ providers: Object.assign({}, defaults, { sina: { enabled: false } }) });
  assert.deepEqual(flat(offSina.coverage["commodity:spot:XAUUSD"]), { "quote.latest": ["tencent"], "quote.batch": ["tencent"] }, "关源后不留空数组以外的残迹");
  assert.equal(offSina.providers.some((p) => p.id === "sina"), false);
  /* 需凭据源：全部启用但没凭据 → 不在册；有凭据 → 出现并把能力挂到资产上 */
  const noCred = eng.describeRegistry({ providers: everything });
  assert.equal(noCred.providers.some((p) => p.id === "finnhub" || p.id === "tickflow"), false, "需凭据源无凭据不登记");
  assert.deepEqual(flat(noCred.coverage["equity:US:AAPL"]), {});
  const withCred = eng.describeRegistry({ providers: everything, credentials: { finnhub: true } });
  assert.equal(withCred.providers.some((p) => p.id === "finnhub"), true);
  assert.deepEqual(flat(withCred.coverage["equity:US:AAPL"]), { "quote.latest": ["finnhub"], "fundamental.snapshot": ["finnhub"] },
    "只给 finnhub 凭据：个股报价与基本面可用，批量/K 线仍无源（那是 tickflow 的能力）");
  assert.deepEqual(withCred.routes["calendar.trading"], ["finnhub"], "路由随门变化：交易日历变得可达");
  assert.equal(withCred.providers.some((p) => p.id === "tickflow"), false, "启用但没给 tickflow 凭据：仍不在册");
  assert.equal(withCred.providers.some((p) => p.id === "jin10"), false, "jin10 需凭据但夹具未给：永不在册（bls/twelvedata 2026-12-17 已退役出表）");
  /* 同意门（第三道门）：记录与登记状态不符的源被拦下——与 facade 登记装配同规则（roundtrip「D27 consent 门」的镜像面） */
  const consentBlocked = eng.describeRegistry({ providers: defaults, consents: { sina: { admission: "BLOCKED", at: 1 } } });
  assert.equal(consentBlocked.providers.some((p) => p.id === "sina"), false, "consent.admission ≠ 登记状态 → 不在册");
  assert.deepEqual(consentBlocked.routes["quote.batch"], ["tencent", "ustreasury", "coingecko", "frankfurter"]);
  const consentOk = eng.describeRegistry({ providers: defaults, consents: { sina: { admission: "APPROVED", at: 1 } } });
  assert.deepEqual(consentOk.routes["quote.batch"], r0.routes["quote.batch"], "记录匹配 → 照常在册");
  const consentMissing = eng.describeRegistry({ providers: defaults, consents: {} });
  assert.deepEqual(consentMissing.routes["quote.batch"], r0.routes["quote.batch"], "缺记录的已准入源放行（默认开启不经显式开关）");
  assert.equal(typeof r0.providers.find((p) => p.id === "fednews").attribution, "string", "逐源带署名（设置页数据源中心如实显示）");
  /* 准入表过滤（第二道门的输入）：被同意门拦下的源即使启用也不在覆盖里 */
  const filtered = eng.describeRegistry({ providers: defaults, admission: eng.PROVIDER_ADMISSION.filter((r) => r.id !== "tencent") });
  assert.equal(filtered.providers.some((p) => p.id === "tencent"), false);
  assert.deepEqual(flat(filtered.coverage["index:US:SPX"]), {}, "标普 500 只有腾讯一家：腾讯被拦下即无源");
  /* 非法门 fail-closed：providers 非对象 → 无源在册；admission 非数组 → 当没给（沿用内置登记表，不看它） */
  assert.deepEqual(eng.describeRegistry({ providers: null }).providers, []);
  assert.deepEqual(eng.describeRegistry({ admission: [] }).providers, []);
  assert.deepEqual(eng.describeRegistry().providers, [], "空门（没启用任何源）→ 空");
  assert.deepEqual(eng.describeRegistry({ providers: defaults, admission: "nope" }).routes, r0.routes, "admission 非数组按没给处理");
  assert.deepEqual(eng.describeRegistry({ providers: defaults, admission: [] }).providers, [], "显式空准入表 → 一个都不登记");
});

/* 同一事件 id 多行（同一源重复给，或多个源共用一套稳定 id）：按信息量取行，不按先到先得。
 * 在册各源的 id 自带前缀（jin10: / fred: 等；bls: / twelvedata: 为退役前的历史留档前缀），内置日程是 fomc: / ecb:，实际互不相撞——
 * 这条锁的是装配层契约：收藏与提醒按稳定 id（PRODUCT.md），预期/实际/修订不混写（DATA_SOURCES.md）。 */
test("[V4-SVC-CAL-04] 同一 id 多源各给一行时按信息量取行：已修订＞已公布＞等待数据＞待公布（先看状态，再看实际/预期/前值齐不齐，再看 updatedAt 新旧，全同留路由靠前的），与源顺序无关；修订标记穿过归一不丢", async () => {
  const mk = (name, events, priority) => fakeProvider(name, [{ capability: "calendar.economic", instrumentIds: null }], async () => ({ events }), { priority });
  const at = T0 + 2 * DAY;
  const scheduledRow = Object.assign(ev("cpi", at, "CPI"), { status: "scheduled", importance: 5 });
  const awaitingRow = Object.assign(ev("cpi", at, "CPI"), { status: "awaiting", importance: 5 });
  const releasedRow = Object.assign(ev("cpi", at, "CPI"), { status: "released", actual: "2.8%", forecast: "2.9%", previous: "3.0%", importance: 5, updatedAt: "2026-12-10T13:31:00Z" });
  const rowOf = async (h) => {
    const r = await h.svc.query({ capability: "calendar.economic", params: { range: "week" } });
    assert.ok(Array.isArray(r.data), JSON.stringify(r.error));
    return r.data.filter((e) => e.id === "cpi");
  };
  // 对照：只有待公布行时照旧给待公布，不凭空造值
  const onlyScheduled = buildService([mk("sched", [scheduledRow], 1)]);
  onlyScheduled.svc.enable();
  const rows0 = await rowOf(onlyScheduled);
  assert.equal(rows0.length, 1);
  assert.equal(rows0[0].status, "scheduled");
  assert.equal(rows0[0].actual, null);
  // 1) 状态：日程源在路由前面，先到的是没有实际值的待公布行——不能把它当结论
  const a = buildService([mk("sched", [scheduledRow], 1), mk("data", [releasedRow], 2)]);
  a.svc.enable();
  const rowsA = await rowOf(a);
  assert.equal(rowsA.length, 1, "同一 id 只留一行");
  assert.equal(rowsA[0].status, "released", "已公布的那份胜出（不随源序）");
  assert.equal(rowsA[0].actual, "2.8%");
  assert.equal(rowsA[0].forecast, "2.9%");
  assert.equal(rowsA[0].previous, "3.0%");
  // 2) 状态：源序反过来，结论相同
  const b = buildService([mk("data", [releasedRow], 1), mk("sched", [scheduledRow], 2)]);
  b.svc.enable();
  const rowsB = await rowOf(b);
  assert.equal(rowsB[0].status, "released", "与源顺序无关");
  assert.equal(rowsB[0].actual, "2.8%");
  // 3) 状态：过期未回填的「等待数据」同样让位给带实际值的行
  const aw = buildService([mk("sched", [awaitingRow], 1), mk("data", [releasedRow], 2)]);
  aw.svc.enable();
  assert.equal((await rowOf(aw))[0].status, "released", "等待数据＜已公布");
  const aw2 = buildService([mk("sched", [scheduledRow], 1), mk("late", [awaitingRow], 2)]);
  aw2.svc.enable();
  assert.equal((await rowOf(aw2))[0].status, "awaiting", "到点没回填的「等待数据」比「待公布」新：不能被待公布行顶回去");
  const oddRow = Object.assign(ev("cpi", at, "CPI"), { status: "postponed", importance: 5 });   // 契约外的状态：归一成 null
  const odd = buildService([mk("odd", [oddRow], 1), mk("sched", [scheduledRow], 2)]);
  odd.svc.enable();
  assert.equal((await rowOf(odd))[0].status, "scheduled", "认不出状态的行排在最后（不让来路不明的行当结论）");
  const consensusAhead = Object.assign(ev("cpi", at, "CPI"), { status: "scheduled", forecast: "2.9%", previous: "3.0%", importance: 5 });
  const bareAwaiting = Object.assign(ev("cpi", at, "CPI"), { status: "awaiting", importance: 5 });
  const aw3 = buildService([mk("cons", [consensusAhead], 1), mk("late", [bareAwaiting], 2)]);
  aw3.svc.enable();
  assert.equal((await rowOf(aw3))[0].status, "awaiting", "状态先于字段齐不齐：到点未回填的行虽然没值，也不能被还停在「待公布」的行顶回去");
  // 4) 状态优先于时间戳：已修订的那份 updatedAt 反而更旧，仍是它胜（修订标记不丢）
  const revisedOlder = Object.assign({}, releasedRow, { status: "revised", actual: "2.7%", updatedAt: "2026-12-10T13:00:00Z" });
  const releasedNewer = Object.assign({}, releasedRow, { actual: "2.5%", updatedAt: "2026-12-10T18:00:00Z" });
  const c = buildService([mk("data", [releasedNewer], 1), mk("fix", [revisedOlder], 2)]);
  c.svc.enable();
  const rowsC = await rowOf(c);
  assert.equal(rowsC[0].status, "revised", "修订标记穿过归一不丢");
  assert.equal(rowsC[0].actual, "2.7%");
  // 5) 同状态同时间戳：实际/预期/前值齐的胜（缺行的源排在前面也一样）
  const partialRow = Object.assign(ev("cpi", at, "CPI"), { status: "released", actual: "2.6%", importance: 5, updatedAt: "2026-12-10T13:31:00Z" });
  const d = buildService([mk("part", [partialRow], 1), mk("data", [releasedRow], 2)]);
  d.svc.enable();
  const rowsD = await rowOf(d);
  assert.equal(rowsD[0].previous, "3.0%", "同状态同时间戳：实际/预期/前值更齐的那份胜");
  assert.equal(rowsD[0].actual, "2.8%");
  const consensusOnly = Object.assign(ev("cpi", at, "CPI"), { status: "released", forecast: "2.9%", previous: "3.0%", importance: 5, updatedAt: "2026-12-10T13:31:00Z" });
  const d2 = buildService([mk("cons", [consensusOnly], 1), mk("act", [partialRow], 2)]);
  d2.svc.enable();
  assert.equal((await rowOf(d2))[0].actual, "2.6%", "同状态：有实际值的胜过只有预期/前值的");
  // 6) 同状态、字段一样齐：updatedAt 新的胜（新的排在路由后面也一样）
  const newerRow = Object.assign({}, releasedRow, { actual: "2.5%", updatedAt: "2026-12-10T18:00:00Z" });
  const e = buildService([mk("data", [releasedRow], 1), mk("late", [newerRow], 2)]);
  e.svc.enable();
  assert.equal((await rowOf(e))[0].actual, "2.5%", "同状态：updatedAt 更新的那份胜");
  // 7) 认不出的时间戳当未知：不会赢过任何认得出的时间，也不抛错
  const bogusRow = Object.assign({}, releasedRow, { actual: "2.4%", updatedAt: "yesterday-ish" });
  const g1 = buildService([mk("bogus", [bogusRow], 1), mk("data", [releasedRow], 2)]);
  g1.svc.enable();
  assert.equal((await rowOf(g1))[0].actual, "2.8%", "认不出的 updatedAt 不当成最新");
  const g2 = buildService([mk("data", [releasedRow], 1), mk("bogus", [bogusRow], 2)]);
  g2.svc.enable();
  assert.equal((await rowOf(g2))[0].actual, "2.8%", "认不出的 updatedAt 不会把认得出的挤掉");
  const g3 = buildService([mk("bogus", [bogusRow], 1)]);
  g3.svc.enable();
  assert.equal((await rowOf(g3))[0].actual, "2.4%", "只有它自己时照常给（时间戳认不出不丢行）");
  const isoLate = "2026-12-10T19:00:00Z";
  const digitRow = Object.assign({}, releasedRow, { actual: "2.3%", updatedAt: String(Date.parse(isoLate)) });
  const g4 = buildService([mk("data", [releasedRow], 1), mk("digit", [digitRow], 2)]);
  g4.svc.enable();
  assert.equal((await rowOf(g4))[0].actual, "2.3%", "毫秒数字串的时间戳也按时间比，不当成认不出");
  const isoRow = Object.assign({}, releasedRow, { actual: "2.2%", updatedAt: isoLate });
  const g5 = buildService([mk("digit", [digitRow], 1), mk("iso", [isoRow], 2)]);
  g5.svc.enable();
  assert.equal((await rowOf(g5))[0].actual, "2.3%", "同一时刻的毫秒写法与 ISO 写法算相同：全同留路由靠前的");
  const bogusA = Object.assign({}, releasedRow, { title: "A bogus", updatedAt: "not-a-time" });
  const bogusB = Object.assign({}, releasedRow, { title: "B bogus", updatedAt: "whenever" });
  const g6 = buildService([mk("ba", [bogusA], 1), mk("bb", [bogusB], 2)]);
  g6.svc.enable();
  assert.equal((await rowOf(g6))[0].title, "A bogus", "两行时间戳都认不出：算相同，留路由靠前的（不因认不出就改成后到的赢）");
  // 8) 全同：留路由靠前的那一份，结果稳定
  const copyA = Object.assign({}, releasedRow, { title: "A copy" });
  const copyB = Object.assign({}, releasedRow, { title: "B copy" });
  const h1 = buildService([mk("pa", [copyA], 1), mk("pb", [copyB], 2)]);
  h1.svc.enable();
  assert.equal((await rowOf(h1))[0].title, "A copy", "全同留先到的（路由靠前）");
  const h2 = buildService([mk("pb", [copyB], 1), mk("pa", [copyA], 2)]);
  h2.svc.enable();
  assert.equal((await rowOf(h2))[0].title, "B copy", "路由顺序反过来，留的还是路由靠前的那份");
  // 9) 同一源自己重复给同一 id：同样取信息量大的那行
  const same = buildService([mk("one", [scheduledRow, releasedRow], 1)]);
  same.svc.enable();
  assert.equal((await rowOf(same))[0].status, "released", "源内重复同 id 也按信息量取行");
  // 10) 重要性/关键词过滤照旧逐行生效：留下的行必须自己过筛
  const lowRow = Object.assign(ev("cpi", at, "CPI"), { status: "revised", actual: "2.1%", importance: 1 });
  const f = buildService([mk("data", [releasedRow], 1), mk("low", [lowRow], 2)]);
  f.svc.enable();
  const filtered = await f.svc.query({ capability: "calendar.economic", params: { range: "week", minImportance: 3 } });
  assert.equal(filtered.data.filter((x) => x.id === "cpi").length, 1, "过不了筛的行不参与取行");
  assert.equal(filtered.data.filter((x) => x.id === "cpi")[0].status, "released");
  assert.equal(filtered.data.filter((x) => x.id === "cpi")[0].importance, 5, "留的是过了筛、且过了重要性门的那行");
  for (const h of [a, b, aw, aw2, odd, aw3, c, d, d2, e, g1, g2, g3, g4, g5, g6, h1, h2, same, f, onlyScheduled]) h.svc.dispose();
});
