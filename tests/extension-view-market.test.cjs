"use strict";
// 市场行情中心 V4 视图（extension-view-market.js）离线回归：极小 DOM + 记录型 window.zcode
// 驱动页面里的真实脚本。接口依据 specs/market-v4-bridge-contract.md（快照信封 §1、行投影 §2、
// 分节形状 §3、动作 §4、可见性 §6、状态机硬规则 §7）。
// 页面动态数据一律 createElement/createElementNS + textContent（不用 innerHTML），本套件按真实
// DOM 语义断言；夹具是契约形状的合成快照，不是生产行情（生产零 mock）。
//
// ============================ 旧 → 新不变量映射表 ============================
// 旧 tests/extension-view-market.test.cjs（V3）逐条 → V4 对应用例或 N/A 理由：
//  MC-VIEW-01 启动请求总览并渲染资产卡      → [V4-01]（分节由 overview 改为 market，契约 §7 表）
//  MC-VIEW-02 空态不画假图                  → [V4-HEAT]（空行无 canvas、无匹配文案）
//  MC-VIEW-03 模块关闭入口 + 零假动作       → [V4-OFF]（V4 为整屏关闭态 + 设置入口）
//  MC-VIEW-04 不可信文本只按文字渲染        → [V4-XSS]
//  MC-VIEW-05 链接策略（https 白名单才可点）→ [V4-XSS]（V4 只走 safeUrl + openExternal，不建 <a>）
//  MC-VIEW-06 图表只画真实点/缺口断线       → [V4-CHART]（只画真实点）＋ [V4-GAP]（缺口断线＋图例缺口数）。
//                                             更正（2026-12-09）：迁移初稿把「缺口断线」标成 N/A，但 PRODUCT §B
//                                             要求「缺口明确」——已补回实现与用例
//  MC-VIEW-07 周期不可用禁用并写原因        → [V4-PERIOD]（ranges 改 periods[].available/reason）
//  MC-VIEW-08 涨跌类按符号；intl 只交换涨跌 → [V4-COLOR]
//  MC-VIEW-09 窄屏无横滚/流式布局           → [V4-LAYOUT]（V4 按内容宽度 data-layout，非窗口媒体查询）
//  MC-VIEW-10 方向键切 Tab/禁用带原因       → 方向键换页 → [V4-NAVKEY]（nav 地标保持原生 Tab 序，不设 roving
//                                             tabindex）；禁用带原因 → [V4-PERIOD]（可读名称含原因）＋ [V4-A11Y]
//                                             （title + aria-describedby 锚点）。更正（2026-12-09）：迁移初稿把
//                                             aria-describedby 锚点丢了、也没了方向键换页，均已补回
//  MC-VIEW-11 资源通知单飞                  → [V4-R05]（合并重拉 ≥1s 节流，契约 §7）
//  MC-VIEW-12 设置动作参数与确认门          → [V4-SET2]
//  MC-VIEW-13 诊断零样本显示未知            → [V4-DIAG]
//  MC-VIEW-14 各降级状态文案可辨            → [V4-R03]/[V4-OFF]（V4 错误码表契约 §5）
//  MC-VIEW-15 凭据保存跟随输入长度与字符    → [V4-SET2]/[V4-CRED-LEN]/[V4-CRED-CHARS]/[V4-CRED-LEN-CLICK]/
//                                             [V4-CRED-CHARS-CLICK]/[V4-CRED-RESTORE]
//  MC-VIEW-16 自选目录搜索即时过滤          → [V4-SEARCH]（V4 为 search.instruments 动作 + 在线块）
//  MC-VIEW-17 分组徽标纯文本/提交 watch.group → [V4-MENU]（V4 动作改为 watch.group.assign + 组 chips）
//  MC-VIEW-20/21 数据源开关写全量嵌套/意图叠加 → N/A：契约 §4 已改 provider.set 单源动作；回执驱动
//                                             渲染（[V4-SET1]）后不再有「未追上的点击意图」需要叠加
//  MC-VIEW-22 reset 清残留意图              → N/A（同上；reset 确认门在 [V4-SET2]）
//  MC-VIEW-23 跨层真挂载投影                → N/A（挂载层归集成者；本套件纯离线，契约形状由夹具复刻）
//  MC-VIEW-24 news.more reset 整表替换      → N/A 第二批（资讯分页/合并 R06 由第二批接手）
//  MC-VIEW-25 error+data 双态               → [V4-R03]
//  MC-VIEW-26 日K切换带 ohlc/蜡烛/摘要      → [V4-CHART]（V4 为 period=1d + chart.bars）
//  MC-VIEW-27 ohlcReason 禁用入口/落回分时  → [V4-PERIOD]
//  MC-VIEW-28 watch.reorder CAS/冲突提示    → [V4-WATCH]
//  MC-VIEW-29 日K按 UTC 取日               → [V4-CHART]（横轴 UTC 日期标签）
//  MC-VIEW-30 昨收基准线 + 摘要             → [V4-CHART]（V4 为画布虚线 + 图例文案）
//  MC-VIEW-31 日历 affect pill/临近高亮     → N/A 第二批（日历最小实现）
//  MC-VIEW-32 下一重磅倒计时                → [V4-RAIL]（V4 倒计时在右栏「市场脉搏」）
//  MC-VIEW-34/35 v680 会话缓存（localStorage）→ [V4-R04]（V4 禁止 storage，改内存 LRU；
//                                             「过期不绘」由「只缓存 ok 帧 + 模块关清空」承接）
//  MC-VIEW-36 快讯行 details 展开           → N/A 第二批（资讯最小实现）
//  新增（契约 §6/§7 新增验收）：[V4-R01][V4-VIS][V4-REFRESH]。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { loadMarketView } = require("./helpers/market-view-harness.cjs");

const SRC = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "extension-view-market.js");
const T0 = 1764800000000;
const MIN = 60 * 1000;
const A = "commodity:spot:XAUUSD";
const B = "fx:USD:JPY";

/* ============================ 契约形状的合成快照 ============================ */
const timing = (at) => ({ fetchedAt: at == null ? T0 : at, providerTimestamp: (at == null ? T0 : at) - 500, tradingDate: "2026-12-09" });
const quality = (over) => Object.assign({
  status: "ok", freshness: "live", marketStatus: "open", marketSession: "regular",
  marketVerified: false, calendarNote: null, missingFields: [], warnings: [],
}, over || {});
const quote = (price, pct) => ({
  price, change: +(price * pct / 100).toFixed(4), changePercent: pct,
  open: +(price * 0.99).toFixed(3), high: +(price * 1.01).toFixed(3), low: +(price * 0.98).toFixed(3),
  previousClose: +(price / (1 + pct / 100)).toFixed(3), volume: null, currency: "USD", quoteUnit: "USD/oz",
});
const row = (id, sym, zh, price, pct, over) => Object.assign({
  instrumentId: id, symbol: sym, name: { zh, en: sym }, kind: "spot", group: id.indexOf("fx:") === 0 ? "fx" : "commodity",
  exchange: "OTC", region: "GLOBAL", currency: "USD", quoteUnit: "USD/oz", precision: 2, custom: false,
  quotable: true, watched: false, chip: false, highFreq: false, groups: [],
  quote: quote(price, pct), error: null,
  source: { providerId: id === B ? "tencent" : "sina", fallbackFrom: [] },
  timing: timing(), quality: quality(), spark: null,
}, over || {});
const meta = (over) => Object.assign({
  schemaVersion: 4, generation: 2, configRevision: 7, queryKey: "k", locale: "zh-CN", at: T0,
  module: { enabled: true, state: "active", reason: "" },
  engine: { role: "owner", status: "active", reason: "" },
  sourceNames: { sina: "新浪财经", tencent: "腾讯财经" },
}, over || {});
// 快照信封（契约 §1）：data 缺省 null；ok 自动推导（data != null 且未被 ok:false 覆盖）
const snap = (section, data, over) => {
  const o = over || {};
  const m = meta(o.meta || {});
  m.queryKey = o.queryKey != null ? o.queryKey : (section + "|k");
  delete o.meta;
  return Object.assign({
    schema: "raxbox.market.snapshot/4", section,
    ok: o.ok !== undefined ? o.ok : data != null,
    data: data === undefined ? null : data,
    error: o.error || null,
    source: o.source || null,
    timing: o.timing || timing(),
    quality: o.quality || quality(),
    meta: m,
  }, o.extra || {});
};

const breadth = (n) => ({ total: n, valid: n, up: Math.ceil(n / 2), down: Math.floor(n / 2), flat: 0, unavailable: 0, staleExcluded: 0 });
const marketData = (items, over) => Object.assign({
  category: "all", keyword: "", sort: "default",
  page: { offset: 0, limit: 50, total: items.length },
  categories: [
    { id: "all", count: items.length, quotable: items.length },
    { id: "commodity", count: 1, quotable: 1 },
    { id: "fx", count: 1, quotable: 1 },
  ],
  items, breadth: breadth(items.length),
}, over || {});
const watchData = (items, over) => Object.assign({
  group: "all", keyword: "", sort: "manual",
  page: { offset: 0, limit: 50, total: items.length },
  revision: 7,
  groups: [
    { id: "all", name: null, system: true, count: items.length },
    { id: "metals", name: { zh: "贵金属", en: "Metals" }, count: 1 },
  ],
  items: items.map((r) => Object.assign({}, r, { watched: true })),
  breadth: breadth(items.length),
  limits: { watchlistMax: 200, highFreqMax: 12, groupsMax: 24 },
}, over || {});
const linePoints = (n, base) => Array.from({ length: n }, (_, i) => ({ timestamp: T0 - (n - 1 - i) * MIN, price: +(base + i * 0.8).toFixed(3), volume: null }));
const detailData = (id, period, over) => {
  const price = id === B ? 151.2 : 2391.5;
  const o = over || {};
  return Object.assign({
    instrument: { instrumentId: id, symbol: id === B ? "USDJPY" : "XAUUSD", name: { zh: id === B ? "美元/日元" : "现货黄金", en: "x" },
      kind: "spot", group: id === B ? "fx" : "commodity", exchange: "OTC", region: "GLOBAL", currency: "USD",
      quoteUnit: "USD/oz", precision: 2, custom: false, frequency: null, providerIds: ["sina"] },
    quote: quote(price, 0.42),
    error: null, source: { providerId: "sina", fallbackFrom: [] }, timing: timing(), quality: quality(),
    watched: true, chip: false, period,
    periods: o.periods || [
      { id: "intraday", available: true, reason: null },
      { id: "1d", available: true, reason: null },
      { id: "1w", available: true, reason: null },
      { id: "1M", available: true, reason: null },
    ],
    chart: o.chart || {
      kind: "line", period: period, range: "1d", interval: null, adjustment: null,
      points: linePoints(16, 2380), bars: null, prevClose: 2380.0, unit: "USD/oz",
      indicators: {},
      stats: { count: 16, startPrice: 2380, endPrice: 2391.5, change: 11.5, changePercent: 0.48, high: 2393, low: 2379, maxDrawdownPercent: null },
      notes: [], source: { providerId: "sina", fallbackFrom: [] }, timing: timing(), quality: quality(), error: null,
    },
    compare: null, clock: null,
    related: [{ instrumentId: B, symbol: "USDJPY", name: { zh: "美元/日元", en: "x" } }],
    alerts: [], macro: null,
  }, o.top || {});
};
const candleChart = () => ({
  kind: "candle", period: "1d", range: null, interval: "1d", adjustment: "none",
  points: null,
  bars: Array.from({ length: 6 }, (_, i) => ({
    timestamp: Date.UTC(2026, 11, 8 - (5 - i)), open: 2380 + i, high: 2385 + i, low: 2378 + i, close: 2383 + i,
    volume: null, partial: false, barCount: 1,
  })),
  prevClose: null, unit: "USD/oz",
  indicators: { ma: { "5": [null, null, null, null, 2382, 2384], "20": [null, null, null, null, null, null] } },
  stats: { count: 6, startPrice: 2380, endPrice: 2388, change: 8, changePercent: 0.34, high: 2391, low: 2377, maxDrawdownPercent: null },
  notes: [], source: { providerId: "tencent", fallbackFrom: [] }, timing: timing(), quality: quality(), error: null,
});
const settingsData = (over) => {
  const o = over || {};
  return {
    schema: "raxbox.market.config/4", version: 4, revision: 7, exists: true, corrupt: false,
    config: Object.assign({
      market_enabled: true, market_nav_enabled: true, market_chip_enabled: true,
      market_chip_instrument: A, market_chip_mode: "detail", market_color_mode: "cn", market_refresh_base_seconds: 30,
    }, o.config || {}),
    chipModes: ["fixed", "compact", "detail", "hidden"], colorModes: ["cn", "intl"],
    // 「行情芯片资产」的选项：与浮层面板同一条来源（挂载按「自选顺序＋当前品种」算好，随 settings 快照下发；2026-12-12 起）。
    // 缺省照默认工具集的自选行给 A、B；传 chipChoices: null＝旧挂载的形状（没有这个键，视图走回退推导）
    ...(o.chipChoices === null ? {} : { chipChoices: o.chipChoices || [
      { id: A, name: { zh: "现货黄金", en: "XAUUSD" }, symbol: "XAUUSD" },
      { id: B, name: { zh: "美元/日元", en: "USDJPY" }, symbol: "USDJPY" },
    ] }),
    providers: o.providers || [
      { id: "sina", name: { zh: "新浪财经", en: "Sina" }, admission: "APPROVED", enabled: false, defaultEnabled: true,
        needsCredential: false, credentialMode: "none", credentialSet: false, consentRecorded: true, registered: true,
        gateReason: null, capabilities: ["quote.latest", "quote.batch", "chart.intraday"], attribution: "新浪财经", rights: "maintainer-decision" },
      { id: "tickflow", name: { zh: "TickFlow", en: "TickFlow" }, admission: "APPROVED", enabled: false, defaultEnabled: false,
        needsCredential: true, credentialMode: "required", credentialSet: false, consentRecorded: false, registered: false,
        gateReason: "credential", capabilities: ["quote.latest"], attribution: "TickFlow", rights: "maintainer-decision" },
    ],
    watchlist: { count: 2, max: 200, highFreq: 1, highFreqMax: 12, groups: 2, groupsMax: 24, revision: 7 },
    alerts: { enabled: false, rules: 0, max: 50 },
    limits: { watchlistMax: 200, highFreqMax: 12, groupsMax: 24, customInstrumentsMax: 100 },
    customInstruments: [],
    legacy: { configPresent: false, credentialPresent: false },
  };
};
const diagData = () => ({
  module: { enabled: true, state: "active", reason: "" },
  engine: { role: "owner", status: "active", reason: "", generation: 2 },
  health: {
    generation: 2, routes: { "quote.batch": ["sina", "tencent"] }, customInstruments: 0, uptimeMs: 1000,
    providers: [
      { id: "sina", admission: "APPROVED", enabled: true, consentOk: true, gateReason: null,
        circuit: { state: "closed", openUntil: null, halfOpenProbe: false }, budget: { used: 3, limit: 480, day: "2026-12-09" } },
      { id: "jin10", admission: "BLOCKED", enabled: false, consentOk: false, gateReason: "admission",
        circuit: { state: "closed", openUntil: null, halfOpenProbe: false }, budget: { used: 0, limit: 480, day: "2026-12-09" } },
    ],
    counters: { queries: 9, upstreamRequests: 3, cacheHits: 4, failures: 0, inflight: 0, queued: 0, httpAttempts: 3, queueFull: 0 },
    latency: { p50Ms: null, p95Ms: null }, updatedAt: T0,
  },
  config: { revision: 7, exists: true, corrupt: false, diagnostics: [] },
  credentialSet: { finnhub: false },
  platform: { os: "darwin", endpointKind: "unix" },
  counts: {},
  notes: ["local-only"],
});
const newsRow = (id, over) => Object.assign({
  id, providerId: "eastmoney", publishedAt: T0 - MIN, title: "标题 " + id, summary: "摘要 " + id,
  url: null, safeUrl: null, importance: null, tags: [], official: false, bookmarked: false, relevant: false,
}, over || {});
const railData = () => ({
  clocks: {
    data: {
      now: T0, nextChangeMs: T0 + 3600 * 1000, coverage: {},
      global: {
        SSE: { exchange: "SSE", timezone: "Asia/Shanghai", status: "closed", sessionLabel: "closed", holidayName: null, earlyClose: false, verified: true, calendarNote: null, localDate: "2026-12-09", localTime: "02:00", nextBoundaryMs: 0, nextBoundaryKind: "open", nextBoundaryVerified: true },
        HKEX: { exchange: "HKEX", timezone: "Asia/Hong_Kong", status: "closed", sessionLabel: "closed", holidayName: null, earlyClose: false, verified: true, calendarNote: null, localDate: "2026-12-09", localTime: "02:00", nextBoundaryMs: 0, nextBoundaryKind: "open", nextBoundaryVerified: true },
        LSE: { exchange: "LSE", timezone: "Europe/London", status: "open", sessionLabel: "regular", holidayName: null, earlyClose: false, verified: true, calendarNote: null, localDate: "2026-12-08", localTime: "18:00", nextBoundaryMs: 0, nextBoundaryKind: "close", nextBoundaryVerified: true },
        US: { exchange: "US", timezone: "America/New_York", status: "open", sessionLabel: "regular", holidayName: null, earlyClose: false, verified: false, calendarNote: null, localDate: "2026-12-08", localTime: "13:00", nextBoundaryMs: 0, nextBoundaryKind: "close", nextBoundaryVerified: false },
      },
    }, error: null, source: null, timing: timing(), quality: quality(),
  },
  event: {
    data: { event: { id: "e1", sourceId: "builtin-calendar", scheduledAt: T0 + 3661 * 1000, timezone: "UTC", title: "美国 CPI 年率", titleEn: "CPI", importance: 5, actual: null, forecast: "2.8%", previous: "2.9%", unit: "%", status: "scheduled", affect: null, updatedAt: null, scopeNote: null, tentative: null, bookmarked: false, alertRuleId: null }, inMs: 3661 * 1000 },
    error: null, source: null, timing: timing(), quality: quality(),
  },
  news: {
    data: { items: [newsRow("n1"), newsRow("n2"), newsRow("n3")] },
    error: null, source: null, timing: timing(), quality: quality(),
  },
});
const calendarData = () => {
  const evDay = new Date(T0 + 3600 * 1000);
  const dayKey = evDay.getFullYear() + "-" + String(evDay.getMonth() + 1).padStart(2, "0") + "-" + String(evDay.getDate()).padStart(2, "0");
  return {
  window: { fromMs: T0, toMs: T0 + 7 * 86400 * 1000, timezone: "Asia/Shanghai" },
  days: [{ date: dayKey, count: 1, important: 1 }],
  events: [
    { id: "fomc:1", sourceId: "builtin-calendar", scheduledAt: T0 + 3600 * 1000, timezone: "America/New_York", allDay: null,
      timeVerified: false, country: "US", currency: "USD", title: "美联储 FOMC 利率决议", titleEn: "FOMC", importance: 5,
      actual: null, forecast: null, previous: null, unit: null, status: "scheduled", affect: null, updatedAt: null,
      scopeNote: null, tentative: null, bookmarked: false, alertRuleId: null },
  ],
  countries: [{ id: "US", count: 1 }],
  nextEvent: null,
  sources: ["builtin-calendar"],
  coverage: { builtin: true, note: "builtin-central-bank-schedule" },
  };
};
const alertsData = () => ({
  settings: { enabled: false, quietStart: "23:00", quietEnd: "06:00", defaultCooldownMin: 15, petNotifyEnabled: false },
  rules: [
    { id: "r1", revision: 1, type: "price_cross_up", instrumentId: A, eventId: null, exchange: null, threshold: 2400,
      direction: null, oneShot: false, cooldownMs: 15 * MIN, enabled: true, requireMarketOpen: false, windowSamples: 20, title: "黄金 · 向上穿越 2,400", state: "ARMED" },
    { id: "r2", revision: 1, type: "pct_change", instrumentId: B, eventId: null, exchange: null, threshold: 3,
      direction: null, oneShot: true, cooldownMs: 15 * MIN, enabled: false, requireMarketOpen: false, windowSamples: 20, title: "日元 · 涨跌幅 3%", state: "DISABLED" },
  ],
  history: [{ at: T0, ruleId: "r1", title: "黄金 · 向上穿越 2,400", type: "price_cross_up", status: "notified", suppressedReason: null, price: 2401 }],
  engine: { enabled: true, generation: 2, notifiedLastMinute: 0, maxRules: 50, maxNotifyPerMin: 5 },
  channel: { available: true, kind: "chip-takeover", reason: null },
  types: ["price_cross_up", "price_cross_down", "pct_change", "short_volatility", "period_high_low", "calendar_before", "trading_clock"],
});

/* 默认工具集：按分节分发，可用 overrides 覆盖或换 Promise。
   over.sys = { on: boolean } 共享模块开关：所有内置分节帧的 meta.module 跟随它
   （契约里每帧都带 meta.module，夹具若各自为政会互相把模块状态改回去）。 */
function defaultTools(over) {
  const o = over || {};
  const sys = o.sys || { on: true };
  const sysMeta = () => ({ module: { enabled: !!sys.on, state: sys.on ? "active" : "disabled", reason: "" } });
  const sSnap = (sec, data, so) => snap(sec, data, Object.assign({}, so, {
    meta: Object.assign(sysMeta(), (so && so.meta) || {}),
  }));
  return {
    market_snapshot: (input) => {
      const sec = input.section;
      if (o[sec]) return typeof o[sec] === "function" ? o[sec](input) : o[sec];
      if (sec === "market") return sSnap("market", marketData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42), row(B, "USDJPY", "美元/日元", 151.2, -0.31)]));
      if (sec === "watch") return sSnap("watch", watchData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42), row(B, "USDJPY", "美元/日元", 151.2, -0.31)]));
      if (sec === "detail") return sSnap("detail", detailData(input.params.instrumentId, input.params.period || "intraday"),
        { source: { providerId: input.params.instrumentId === B ? "tencent" : "sina", fallbackFrom: [] } });
      if (sec === "sparks") return sSnap("sparks", { items: [] });
      if (sec === "rail") return sSnap("rail", railData());
      if (sec === "calendar") return sSnap("calendar", calendarData());
      if (sec === "news") return sSnap("news", { streams: [], items: [newsRow("n1")], sources: [], search: null });
      if (sec === "alerts") return sSnap("alerts", alertsData());
      if (sec === "settings") return sSnap("settings", settingsData());
      if (sec === "diagnostics") return sSnap("diagnostics", diagData());
      return sSnap(sec, null, { ok: false, error: { code: "invalid_input" } });
    },
    market_action: (input) => (o.action ? o.action(input) : { ok: true, data: {} }),
  };
}
async function boot(over, opts) {
  const v = loadMarketView("extension-view-market.js", defaultTools(over), opts);
  await v.flush();
  return v;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  promise.resolve = resolve;
  promise.reject = reject;
  return promise;
}
const rowNode = (v, id) => v.content().querySelector('[data-instrument-id="' + id + '"]');
const btnByLabel = (root, label) => root.all("button").find((b) => b.getAttribute("aria-label") === label || b.textContent === label);

/* ============================ [V4-01] 启动：market 快照与首屏 ============================ */
test("[V4-01] boot fetches the market section, renders rows, and fires only the visibility action", { timeout: 10000 }, async () => {
  const v = await boot();
  const first = v.snapshots()[0];
  assert.deepEqual(first, { section: "market", params: { category: "all", sort: "default", limit: 50 } }, "启动只发一次 market 快照（契约 §7 表入参）");
  const txt = v.htmlText();
  assert.ok(txt.includes("现货黄金") && txt.includes("XAUUSD"), "资产行：名称与代码");
  assert.ok(txt.includes("+0.42%") && txt.includes("-0.31%"), "涨跌幅按 changePercent 原样格式化");
  assert.ok(txt.includes("观察样本 2 项"), "状态条：观察样本广度");
  const writes = v.actions().filter((a) => a.action !== "view.visibility");
  assert.equal(writes.length, 0, "启动除可见性上报外零写动作（零假动作）");
  const vis = v.actions().filter((a) => a.action === "view.visibility").pop();
  assert.ok(vis && vis.visible === true && vis.page === "market", "可见性上报带 visible+page");
  assert.deepEqual(vis.rows, [A, B], "可见性行清单 = 当前可见行（契约 §6）");
});

/* ============================ [V4-R01] 快切资产：稳定 ID + 旧回包不覆盖 ============================ */
test("[V4-R01] fast asset switch keeps the stable id and a stale detail reply never overwrites the new one", { timeout: 10000 }, async () => {
  const d1 = deferred(), d2 = deferred();
  const details = [d1, d2];
  const v = await boot({
    detail: (input) => details.shift().then(() => snap("detail",
      detailData(input.params.instrumentId, input.params.period || "intraday"),
      { queryKey: "detail|" + input.params.instrumentId + "|" + (input.params.period || "intraday") })),
  });
  rowNode(v, A).click();
  await v.flush();
  rowNode(v, B).click();
  await v.flush();
  const detCalls = v.snapshots().filter((c) => c.section === "detail");
  assert.deepEqual(detCalls.map((c) => c.params.instrumentId), [A, B], "两次快切各发一次 detail 请求");
  // 两个回包都未到：详情区必须是加载态，不残留任何旧序列
  assert.ok(!v.content().querySelector("canvas.chart"), "快切后立即无旧图（R01 停绘）");
  assert.ok(v.htmlText().includes("加载中"), "快切后详情为加载态");
  d2.resolve();   // B 的回包先到
  await v.flush();
  assert.ok(v.htmlText().includes("美元/日元"), "B 渲染");
  d1.resolve();   // A 的旧回包后到
  await v.flush();
  const title = v.content().querySelector(".asset-title");
  assert.ok(title && title.textContent === "美元/日元", "旧资产回包不覆盖当前意图（R01）");
});

/* ============================ [V4-R02] 逐行 source/timing/quality 真值 ============================ */
test("[V4-R02] rows render their own source/timing/quality; two rows can differ", { timeout: 10000 }, async () => {
  const v = await boot({
    market: () => snap("market", marketData([
      row(A, "XAUUSD", "现货黄金", 2391.5, 0.42),
      row(B, "USDJPY", "美元/日元", 151.2, -0.31, { quality: quality({ freshness: "stale", warnings: ["last-good"] }), timing: timing(T0 - 30 * MIN) }),
    ])),
  });
  const ra = rowNode(v, A), rb = rowNode(v, B);
  assert.ok(ra && rb, "两行都在");
  assert.ok(!ra.text().includes("缓存"), "A（live）无缓存标");
  assert.ok(rb.text().includes("· 缓存"), "B（stale）行带缓存标（逐行 quality 渲染）");
  // 详情来源行随所选资产走：A → 新浪财经；B → 腾讯财经（meta.sourceNames 本地化名）
  rowNode(v, A).click();
  await v.flush();
  assert.ok(v.htmlText().includes("新浪财经"), "A 的来源行 = A 自己的 source");
  rowNode(v, B).click();
  await v.flush();
  assert.ok(v.htmlText().includes("腾讯财经"), "B 的来源行 = B 自己的 source");
  const srcFirst = v.content().querySelector(".src-line").all("span")[0];
  assert.equal(srcFirst.textContent, "来源 腾讯财经", "详情来源行只认所选资产自己的 source（不借用别行的值）");
});

/* ============================ [V4-R03] data+error 双态；空/不可用分开 ============================ */
test("[V4-R03] detail with data+error shows the quote plus a stale warning; empty and unavailable stay distinct", { timeout: 10000 }, async () => {
  // (1) 保底：ok:true + error.network + stale → 报价照常 + 过期警示 + 离线横幅
  const v = await boot({
    detail: () => snap("detail", detailData(A, "intraday", {
      top: { error: { code: "network", message: "offline" } },
    }), {
      quality: quality({ freshness: "stale", warnings: ["last-good"] }),
      timing: timing(T0 - 30 * MIN),
      source: { providerId: "sina", fallbackFrom: [] },
    }),
  });
  rowNode(v, A).click();
  await v.flush();
  const price = v.content().querySelector(".price");
  assert.ok(price && price.textContent !== "—", "保底报价照常渲染");
  assert.ok(v.htmlText().includes("过期数据 · 保底显示"), "详情带过期警示（R03）");
  assert.ok(v.content().querySelector("canvas.chart"), "过期序列仍画（保底图）");
  // (1b) 分节级双态（整页离线）→ 横幅「离线保留」
  const v1b = await boot({
    market: () => snap("market", marketData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42)]),
      { error: { code: "network" }, quality: quality({ freshness: "stale", warnings: ["last-good"] }), timing: timing(T0 - 30 * MIN) }),
  });
  assert.ok(v1b.htmlText().includes("离线 · 保留最后有效数据"), "分节级保底 → 离线横幅");
  assert.ok(v1b.htmlText().includes("现货黄金"), "横幅下数据照常展示");
  // (2) 空：ok:false + network → 错误文案、无报价
  const v2 = await boot({
    market: () => snap("market", null, { ok: false, error: { code: "network" } }),
  });
  assert.ok(v2.htmlText().includes("网络异常"), "空数据 → 错误文案");
  assert.ok(!v2.content().querySelector(".asset-row"), "无资产行");
  assert.ok(!v2.htmlText().includes("离线 · 保留最后有效数据"), "无数据不出保底横幅（与 (1) 分开）");
  // (3) 不可用：ok:false + unsupported → 「无可用数据源」，不是网络文案
  const v3 = await boot({
    market: () => snap("market", null, { ok: false, error: { code: "unsupported", detail: "no-source" } }),
  });
  assert.ok(v3.htmlText().includes("无可用数据源"), "unsupported → 无可用数据源");
  assert.ok(!v3.htmlText().includes("网络异常"), "与网络态分开");
  assert.ok(v3.htmlText().includes("数据源中心"), "横幅指路设置");
});

/* ============================ [V4-R04] 零 storage 持久化；内存缓存与模块关闭 ============================ */
test("[V4-R04] nothing touches storage; the memory cache repaints revisits and is purged when the module goes off", { timeout: 15000 }, async () => {
  const sys = { on: true };
  const receipts = [];
  let settingsEnabled = true;
  const sysMeta = () => ({ module: { enabled: sys.on, state: sys.on ? "active" : "disabled", reason: "" } });
  const v = await boot({
    sys,
    action: (input) => { receipts.push(input); return { ok: true, data: {} }; },
    settings: () => snap("settings", settingsData({ config: { market_enabled: settingsEnabled } }), { meta: sysMeta() }),
    detail: (input) => {
      if (input.params.instrumentId === A && pendingDetail) return pendingDetail;
      return snap("detail", detailData(input.params.instrumentId, input.params.period || "intraday"), { meta: sysMeta() });
    },
  });
  let pendingDetail = null;
  // (0) 模块开着时点设置页总开关：载荷就是「关」
  v.toolButton("settings").click();
  await v.flush();
  v.content().all("button").find((b) => b.getAttribute("aria-label") === "启用行情").click();
  await v.flush();
  assert.deepEqual(receipts.find((r) => r.action === "settings.update"), { action: "settings.update", values: { market_enabled: false } }, "总开关关闭的载荷");
  v.navButton("market").click();
  await v.flush();
  // (1) A 的 detail 进缓存
  rowNode(v, A).click();
  await v.flush();
  assert.ok(v.htmlText().includes("现货黄金"), "A 正常渲染");
  // (2) 切走再切回：网络挂起也立即由缓存重绘
  rowNode(v, B).click();
  await v.flush();
  pendingDetail = deferred();
  rowNode(v, A).click();
  await v.flush();
  assert.ok(v.htmlText().includes("现货黄金"), "回访由内存缓存秒开（网络未回）");
  pendingDetail.reject(new Error("no reply"));
  await v.flush();
  // (3) 模块关闭：经设置页总开关关闭 → 市场页整屏关闭态；缓存清空
  sys.on = false; settingsEnabled = false;
  v.toolButton("settings").click();
  await v.flush();
  const swOff = v.content().all("button").find((b) => b.getAttribute("aria-label") === "启用行情");
  assert.ok(swOff, "设置页有启用行情开关");
  swOff.click();
  await v.flush();
  assert.deepEqual(receipts.filter((r) => r.action === "settings.update").pop(), { action: "settings.update", values: { market_enabled: true } },
    "夹具已把模块翻成关闭：此时点开关是重新开启，载荷为 true（状态由快照回读，视图不自己翻）");
  v.navButton("market").click();
  await v.flush();
  assert.ok(v.htmlText().includes("行情已关闭"), "关闭态文案");
  assert.ok(v.htmlText().includes("不采集数据"), "关闭态说明");
  assert.ok(!rowNode(v, A), "关闭态不渲染行情行");
  // (4) 重新启用后回市场页：缓存已清 → 网络挂起期间详情必须是加载态，不得复现旧数据
  sys.on = true; settingsEnabled = true;
  pendingDetail = deferred();   // 在回市场页前就挂起 detail 网络
  v.toolButton("settings").click();
  await v.flush();
  const sw = v.content().all("button").find((b) => b.getAttribute("aria-label") === "启用行情");
  sw.click();
  await v.flush();
  v.navButton("market").click();
  await v.flush();
  assert.ok(rowNode(v, A), "市场页恢复");
  const title = v.content().querySelector(".asset-title");
  assert.ok(!title || title.textContent !== "现货黄金", "缓存已被模块关闭清空：不复现旧数据");
  assert.ok(v.htmlText().includes("加载中"), "加载态");
  pendingDetail.resolve(snap("detail", detailData(A, "intraday"), { meta: sysMeta() }));
  await v.flush();
  assert.ok(v.content().querySelector(".asset-title").textContent === "现货黄金", "新帧到达后照常渲染");
  // (5) 全程零 storage 触碰（R04：禁止 localStorage/sessionStorage/indexedDB）
  assert.deepEqual(v.storageLog, [], "storage 访问日志为空");
});

/* ============================ [V4-R05] 乱序/倒退回包丢弃 + 通知合并 ============================ */
test("[V4-R05] out-of-order and regressed replies are dropped; resource notifications merge into one refetch", { timeout: 20000 }, async () => {
  const q = [];
  const v = loadMarketView("extension-view-market.js", defaultTools({
    market: (input) => {
      // 载荷在「请求发出时」定下来，不是回包时求值：旧请求的回包必须真带旧数据，否则「丢弃旧回包」的断言空转
      const first = q.length === 0;
      const reply = snap("market", marketData(first
        ? [row(A, "XAUUSD", "现货黄金", 1, 1)]                       // seq1：旧数据（configRevision 7）
        : [row(A, "XAUUSD", "现货黄金", 1, 1), row(B, "USDJPY", "美元/日元", 2, -1),
           { instrumentId: "index:SSE:000001", symbol: "000001.SH", name: { zh: "上证指数", en: "SSE" }, kind: "index", group: "index", exchange: "SSE", region: "CN", currency: "CNY", quoteUnit: "点", precision: 2, custom: false, quotable: true, watched: false, chip: false, highFreq: false, groups: [], quote: quote(3897.56, 0.62), error: null, source: { providerId: "sina", fallbackFrom: [] }, timing: timing(), quality: quality(), spark: null }],
        first ? {} : { meta: { configRevision: 8 } }));
      const p = deferred();
      q.push(p);
      return p.then(() => reply);
    },
  }));
  await v.flush();
  const marketSnaps = () => v.snapshots().filter((c) => c.section === "market").length;
  assert.equal(marketSnaps(), 1, "启动第一帧在途");
  v.fireResource(); v.fireResource(); v.fireResource();   // 在途期间三次通知
  assert.equal(marketSnaps(), 1, "通知合并：在途不重入");
  const merged = await v.until(() => marketSnaps() >= 2, 6000);
  assert.ok(merged, "节流窗口后补一次重拉（≥1s 合并）");
  assert.equal(marketSnaps(), 2, "三次通知只补一拉");
  q[1].resolve();   // seq2（新，configRevision 8）先到
  await v.flush();
  assert.equal(v.rows().length, 3, "新帧应用");
  q[0].resolve();   // seq1（旧，configRevision 7）后到 → 必须被丢弃
  await v.flush();
  assert.equal(v.rows().length, 3, "乱序旧回包丢弃（seq + configRevision 双守卫，R05）");
  assert.ok(rowNode(v, B) && v.row("index:SSE:000001"), "旧回包（只有 1 行）后到：新帧独有的两行没有被挤掉");
});

/* ============================ [V4-R05c] 两道守卫各自独立生效 ============================ */
test("[V4-R05c] the seq guard and the revision guard each drop a stale reply on their own", { timeout: 30000 }, async () => {
  const q = [];
  const rowsFor = (n) => Array.from({ length: n }, (_, i) => row("commodity:spot:S" + i, "S" + i, "品种" + i, 100 + i, 0.1));
  const v = await boot({
    market: (input) => {
      // (rows, configRevision) 在请求发出时定下来：旧请求回旧内容
      const PLAN = [[1, 8], [1, 8], [3, 8], [3, 9], [2, 8]];   // 按请求序号：[行数, configRevision]
      const plan = PLAN[Math.min(q.length, PLAN.length - 1)];
      const reply = snap("market", marketData(rowsFor(plan[0])), { meta: { configRevision: plan[1] } });
      const p = deferred();
      q.push({ p, reply });
      return p.then(() => reply);
    },
  });
  q[0].p.resolve();
  await v.flush();
  assert.equal(v.rows().length, 1, "首帧 1 行（修订 8）");
  // 同一修订、只差 seq：q[1]（1 行，旧 seq）与 q[2]（3 行，新 seq）都在途，新的先到、旧的后到
  v.fireResource();
  await v.until(() => q.length === 2, 6000);
  v.fireResource();
  await v.until(() => q.length === 3, 6000);
  q[2].p.resolve();
  await v.flush();
  assert.equal(v.rows().length, 3, "新 seq 的回包应用");
  q[1].p.resolve();
  await v.flush();
  assert.equal(v.rows().length, 3, "同一修订下 seq 更小的回包后到 → 由 seq 守卫丢弃");
  // 只差修订：q[3]（3 行，修订 9）先到；q[4]（2 行、修订 8、seq 更大）后到 → 由修订水位丢弃
  v.fireResource();
  await v.until(() => q.length === 4, 6000);
  v.fireResource();
  await v.until(() => q.length === 5, 6000);
  q[3].p.resolve();
  await v.flush();
  assert.equal(v.rows().length, 3, "修订 9 的回包应用");
  q[4].p.resolve();
  await v.flush();
  assert.equal(v.rows().length, 3, "seq 更大但修订倒退的回包 → 由修订水位丢弃");
});

/* ============================ [V4-R10] 刷新后焦点/值/菜单/滚动/选中保持 ============================ */
test("[V4-R10] a data refresh keeps input focus+value, open menu, scroll position and row selection", { timeout: 20000 }, async () => {
  const v = await boot();
  // 选中 + 滚动 + 打开菜单
  rowNode(v, A).click();
  await v.flush();
  const pane = v.content().querySelector(".list-pane");
  pane.scrollTop = 120;
  const more = btnByLabel(v.content(), "更多操作");
  more.click();
  await v.flush();
  assert.ok(v.overlay().children.length === 1, "菜单已打开");
  const snapsBefore = v.snapshots().length;
  v.fireResource();
  const refreshed = await v.until(() => v.snapshots().length > snapsBefore, 6000);
  assert.ok(refreshed, "刷新到达");
  assert.ok(v.overlay().children.length === 1, "弹层容器不被数据刷新清空（菜单保持）");
  assert.equal(v.content().querySelector(".list-pane").scrollTop, 120, "滚动位置保持");
  assert.ok(rowNode(v, A).classList.contains("selected"), "选中保持");
  // 设置页输入框焦点与值保持
  v.toolButton("settings").click();
  await v.flush();
  const pw = v.content().querySelector('[data-pkey="cred:tickflow"]');
  assert.ok(pw, "凭据输入框在");
  pw.focus();
  pw.value = "tok-12345678";
  pw.fire("input", { target: pw });
  pw.setSelectionRange(4, 4);
  const sBefore = v.snapshots().length;
  v.fireResource();
  const refreshed2 = await v.until(() => v.snapshots().length > sBefore, 6000);
  assert.ok(refreshed2, "设置页的刷新到达（没刷新的话下面的保持断言会因为什么都没重绘而平凡成立）");
  const pw2 = v.content().querySelector('[data-pkey="cred:tickflow"]');
  assert.equal(doc_active(v), pw2, "焦点保持（keyed 恢复）");
  assert.equal(pw2.value, "tok-12345678", "输入值保持");
  assert.equal(pw2.selectionStart, 4, "光标位置保持");
});
function doc_active(v) { return v.doc.activeElement; }

/* ============================ [V4-XSS] 不可信文本只走 textContent ============================ */
test("[V4-XSS] hostile markup stays text; no img/script is ever created, links only via safeUrl + openExternal", { timeout: 10000 }, async () => {
  const evil = newsRow("e1", { title: '<img src=x onerror="alert(1)">标题A', safeUrl: null, url: "javascript:alert(1)" });
  const good = newsRow("e2", { title: "<script>alert(2)</script>标题B", safeUrl: "https://www.eastmoney.com/y.html" });
  const v = await boot({
    news: () => snap("news", { streams: [], items: [evil, good], sources: [], search: null }),
  });
  v.navButton("news").click();
  await v.flush();
  assert.ok(!v.doc.createdTags.includes("img"), "没有创建 <img>");
  assert.ok(!v.doc.createdTags.includes("script"), "没有创建 <script>");
  assert.ok(!v.doc.createdTags.includes("a"), "不创建 <a>（链接只走 openExternal）");
  const txt = v.htmlText();
  assert.ok(txt.includes('<img src=x onerror="alert(1)">标题A'), "标题 A 按纯文本完整出现");
  assert.ok(txt.includes("<script>alert(2)</script>标题B"), "标题 B 按纯文本完整出现");
  const links = v.content().all("button").filter((b) => b.textContent.indexOf("原文") === 0);
  assert.equal(links.length, 1, "只有白名单 https 的 safeUrl 有原文入口（javascript: 不可点）");
  assert.equal(v.window.zcode.__externals.length, 0, "未点击前不外发");
  const link = links[0];
  assert.ok(link, "白名单 https 的 safeUrl 有原文入口");
  link.click();
  assert.deepEqual(v.window.zcode.__externals, [{ href: "https://www.eastmoney.com/y.html" }], "点击 → openExternal(https)");
  const src = fs.readFileSync(SRC, "utf8");
  assert.ok(!/\.innerHTML\s*=/.test(src) && !/innerHTML\s*\(/.test(src), "源码不拼 innerHTML（读/写都不用）");
});

/* ============================ [V4-PERIOD] 不可用周期禁用并给原因；宏观 obs ============================ */
test("[V4-PERIOD] unavailable periods are disabled with the reason; macro keeps only obs enabled", { timeout: 10000 }, async () => {
  const v = await boot({
    detail: () => snap("detail", detailData(A, "intraday", {
      periods: [
        { id: "intraday", available: true, reason: null },
        { id: "1d", available: false, reason: "no-ohlc-source" },
        { id: "1w", available: false, reason: "no-ohlc-source" },
        { id: "1M", available: false, reason: "no-ohlc-source" },
      ],
    })),
  });
  rowNode(v, A).click();
  await v.flush();
  const oneD = v.content().querySelector('[data-period="1d"]');
  assert.equal(oneD.disabled, true, "不可用周期原生禁用");
  assert.ok(oneD.title.includes("K 线"), "title 写明原因");
  const intra = v.content().querySelector('[data-period="intraday"]');
  assert.equal(intra.disabled, false, "可用周期可点");
  // 宏观资产：只有 obs 可用，其余全禁用并写宏观原因
  const macroDetail = detailData("macro:US:DGS10", "obs", {
    periods: [
      { id: "intraday", available: false, reason: "macro-observation-series" },
      { id: "1d", available: false, reason: "macro-observation-series" },
      { id: "1w", available: false, reason: "macro-observation-series" },
      { id: "1M", available: false, reason: "macro-observation-series" },
      { id: "obs", available: true, reason: null },
    ],
    chart: {
      kind: "macro", period: "obs", range: null, interval: null, adjustment: null,
      points: linePoints(10, 4.1), bars: null, prevClose: null, unit: "%",
      indicators: {}, stats: { count: 10, startPrice: 4.1, endPrice: 4.18, change: 0.08, changePercent: 1.95, high: 4.2, low: 4.05, maxDrawdownPercent: null },
      notes: [], source: { providerId: "fred", fallbackFrom: [] }, timing: timing(), quality: quality(), error: null,
    },
    top: { macro: { frequency: "daily", observationDate: "2026-12-08", previous: 4.19, change: -0.01, yearsCovered: "2025-2026", revisions: "not-available", unit: "%", warnings: [] } },
  });
  const v2 = await boot({
    market: () => snap("market", marketData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42), { instrumentId: "macro:US:DGS10", symbol: "DGS10", name: { zh: "美国10年国债", en: "US 10Y" }, kind: "macro", group: "macro", exchange: "FRED", region: "US", currency: "USD", quoteUnit: "%", precision: 2, custom: false, quotable: true, watched: false, chip: false, highFreq: false, groups: [], quote: quote(4.18, -0.02), error: null, source: { providerId: "fred", fallbackFrom: [] }, timing: timing(), quality: quality(), spark: null }])),
    detail: () => snap("detail", macroDetail),
  });
  rowNode(v2, "macro:US:DGS10").click();
  await v2.flush();
  const obs = v2.content().querySelector('[data-period="obs"]');
  assert.ok(obs && obs.disabled === false, "宏观 obs 可用");
  const intra2 = v2.content().querySelector('[data-period="intraday"]');
  assert.equal(intra2.disabled, true, "宏观分时禁用");
  assert.ok(intra2.title.includes("观测序列"), "禁用原因写明宏观无日内走势");
  assert.ok(v2.htmlText().includes("宏观观测序列"), "图例按 macro kind 标注");
});

/* ============================ [V4-VIS] 隐藏必报 visible:false ============================ */
test("[V4-VIS] hiding the page reports visible:false immediately and returning renews with rows", { timeout: 10000 }, async () => {
  const v = await boot();
  const lastVis = () => { const a = v.actions().filter((x) => x.action === "view.visibility"); return a[a.length - 1]; };
  assert.equal(lastVis().visible, true, "启动可见");
  v.setVisibility("hidden");
  assert.equal(lastVis().visible, false, "隐藏必报 visible:false");
  v.setVisibility("visible");
  assert.equal(lastVis().visible, true, "恢复可见续约");
  assert.deepEqual(lastVis().rows, [A, B], "续约带可见行");
  // IntersectionObserver 判不可见同样上报
  v.triggerIO(false);
  assert.equal(lastVis().visible, false, "IO 不可见 → visible:false");
});

/* ============================ [V4-REFRESH] 刷新只发当前页/当前周期（R08） ============================ */
test("[V4-REFRESH] manual refresh only requests the current page and current period (daily-K sends no intraday)", { timeout: 10000 }, async () => {
  const v = await boot({
    detail: (input) => {
      const period = input.params.period || "intraday";
      return snap("detail", period === "1d"
        ? detailData(input.params.instrumentId, "1d", { chart: candleChart() })
        : detailData(input.params.instrumentId, period));
    },
  });
  rowNode(v, A).click();
  await v.flush();
  const intraBefore = v.snapshots().filter((c) => c.section === "detail" && (c.params.period || "intraday") === "intraday").length;
  const oneD = v.content().querySelector('[data-period="1d"]');
  oneD.click();
  await v.flush();
  const intraAfterSwitch = v.snapshots().filter((c) => c.section === "detail" && (c.params.period || "intraday") === "intraday").length;
  assert.equal(intraAfterSwitch, intraBefore, "切日K后没有新的分时请求");
  const refreshBefore = v.actions().length;
  v.toolButton("refresh").click();
  await v.flush();
  const refreshes = v.actions().slice(refreshBefore).filter((a) => a.action === "refresh");
  const scopes = refreshes.map((r) => r.scope).sort();
  assert.deepEqual(scopes, ["detail", "market"], "刷新只发当前页 + 详情（mid 布局无 rail）");
  const dref = refreshes.find((r) => r.scope === "detail");
  assert.equal(dref.period, "1d", "detail 刷新带当前周期 1d");
  const intraAfterRefresh = v.snapshots().filter((c) => c.section === "detail" && (c.params.period || "intraday") === "intraday").length;
  assert.equal(intraAfterRefresh, intraBefore, "日K 模式刷新不请求分时（R08）");
});

/* ============================ [V4-LAYOUT] 宽/窄切换与返回恢复 ============================ */
test("[V4-LAYOUT] content-width driven layout: narrow shows detail and back restores the list with scroll", { timeout: 10000 }, async () => {
  const v = await boot();
  const pane = v.content().querySelector(".list-pane");
  pane.scrollTop = 55;
  assert.equal(v.doc.documentElement.dataset.layout, "mid", "1280 默认两栏");
  assert.ok(!v.content().querySelector(".right-rail") || v.content().querySelector("[data-railpane]"), "右栏节点存在但 CSS 隐藏");
  rowNode(v, A).click();
  await v.flush();
  v.triggerResize(360);
  await v.flush();
  assert.equal(v.doc.documentElement.dataset.layout, "narrow", "360 → 单栏");
  const shell = v.content().querySelector("[data-shell]");
  assert.ok(shell.classList.contains("show-detail"), "选中过资产 → 直接进详情");
  const back = v.content().querySelector('[data-tool="back"]');
  assert.ok(back, "返回按钮在");
  back.click();
  await v.flush();
  const shell2 = v.content().querySelector("[data-shell]");
  assert.ok(!shell2.classList.contains("show-detail"), "返回 → 列表恢复");
  assert.equal(v.content().querySelector(".list-pane").scrollTop, 55, "列表滚动位置恢复");
  assert.equal(shell2.scrollTop, 55, "窄栏里滚的是整个 .shell：列表位置交给它");
  assert.ok(rowNode(v, A), "筛选/列表内容保持");
  // 宽栏：rail 分节被拉取并渲染
  const railBefore = v.snapshots().filter((c) => c.section === "rail").length;
  v.triggerResize(1440);
  const railFetched = await v.until(() => v.snapshots().filter((c) => c.section === "rail").length > railBefore, 3000);
  assert.ok(railFetched, "进入 wide 布局拉取 rail 分节");
  assert.ok(v.doc.documentElement.dataset.layout === "wide", "1440 → 三栏");
  assert.ok(v.htmlText().includes("市场脉搏"), "右栏渲染");
});

/* ============================ [V4-WATCH] 自选手动排序：CAS + 冲突提示不自动重试 ============================ */
test("[V4-WATCH] manage mode reorder sends expectedRevision; a conflict toasts and refetches without auto-retry", { timeout: 10000 }, async () => {
  const receipts = [];
  const v = await boot({
    action: (input) => { receipts.push(input); return { ok: true, data: {} }; },
  });
  v.navButton("watch").click();
  await v.flush();
  const more = btnByLabel(v.content(), "更多操作");
  more.click();
  await v.flush();
  const manage = v.overlay().all("button").find((b) => b.textContent === "管理");
  manage.click();
  await v.flush();
  const rows = v.rows();
  assert.equal(rows.length, 2, "管理态两行");
  const up = rows[1].all("button").find((b) => b.getAttribute("aria-label") === "上移");
  assert.ok(up, "第二行有上移（键盘等价入口）");
  up.click();
  await v.flush();
  const reorder = receipts.filter((r) => r.action === "watch.reorder");
  assert.equal(reorder.length, 1, "watch.reorder 提交一次");
  assert.equal(reorder[0].expectedRevision, 7, "expectedRevision = 快照 revision");
  assert.deepEqual(reorder[0].order, [B, A], "order 是交换后的新顺序");
  // 冲突：提示重读、不自动重试
  const receipts2 = [];
  const v2 = await boot({
    action: (input) => {
      receipts2.push(input);
      if (input.action === "watch.reorder") return { ok: false, error: { code: "conflict" }, revision: 8 };
      return { ok: true, data: {} };
    },
  });
  v2.navButton("watch").click();
  await v2.flush();
  btnByLabel(v2.content(), "更多操作").click();
  await v2.flush();
  v2.overlay().all("button").find((b) => b.textContent === "管理").click();
  await v2.flush();
  const snapsBefore = v2.snapshots().length;
  v2.rows()[1].all("button").find((b) => b.getAttribute("aria-label") === "上移").click();
  await v2.flush();
  assert.equal(receipts2.filter((r) => r.action === "watch.reorder").length, 1, "conflict 后不自动重发");
  assert.ok(v2.toast().textContent.includes("排序有变化"), "双语冲突提示");
  const refetched = await v2.until(() => v2.snapshots().length > snapsBefore, 3000);
  assert.ok(refetched, "conflict → 单飞重拉快照（提示重读）");
});

/* ============================ [V4-SET1] 数据源开关：回执驱动，不预切 UI ============================ */
test("[V4-SET1] a provider switch flips only after the mount receipt (and its snapshot) confirms", { timeout: 10000 }, async () => {
  let enabled = false;          // 挂载配置里的真实状态（快照回读源）
  const v = await boot({
    settings: () => snap("settings", settingsData({
      providers: [Object.assign({}, settingsData().providers[0], { enabled })],
    })),
    action: (input) => {
      if (input.action === "provider.set") return { ok: true, data: {} }; // 回执成功 ≠ 配置已可回读（挂载写盘有窗口）
      return { ok: true, data: {} };
    },
  });
  v.toolButton("settings").click();
  await v.flush();
  const sw = () => v.content().all("button").find((b) => b.getAttribute("aria-label") === "新浪财经" && b.getAttribute("role") === "switch");
  assert.equal(sw().getAttribute("aria-checked"), "false", "初始未启用");
  sw().click();
  await v.flush();
  assert.ok(v.actions().some((a) => a.action === "provider.set" && a.providerId === "sina" && a.enabled === true), "provider.set 已发");
  assert.equal(sw().getAttribute("aria-checked"), "false", "快照未确认前 UI 不预切（回执为准）");
  enabled = true;   // 挂载配置落定：下一次快照回读
  v.fireResource();
  const flipped = await v.until(() => sw().getAttribute("aria-checked") === "true", 3000);
  assert.ok(flipped, "快照确认后才切 UI");
});

/* ============================ [V4-SET3] 数据源中心的显示顺序 ============================ */
/* 2026-12-13 用户指定：金十数据排在腾讯财经前面；同花顺金融数据紧跟金十数据（原先垫底、在两个未准入源之后，
 * 用户反馈在设置项里找不到）。挂载按登记表顺序给，呈现顺序由视图调：只挪点名的源，其余保持来料顺序。 */
test("[V4-SET3] the Data sources list places Jin10 right before Tencent Quotes with Hithink right after Jin10, and keeps every other row in the snapshot's order", { timeout: 10000 }, async () => {
  const rows = (ids) => ids.map((id) => Object.assign({}, settingsData().providers[0], { id, name: { zh: id, en: id } }));
  const switches = (v) => v.content().all("button").filter((b) => (b.getAttribute("data-pkey") || "").indexOf("provider-enabled:") === 0);
  const order = (v) => switches(v).map((b) => b.getAttribute("data-pkey").slice("provider-enabled:".length));
  const open = async (ids) => {
    const v = await boot({ settings: () => snap("settings", settingsData({ providers: rows(ids) })) });
    v.toolButton("settings").click();
    await v.flush();
    return v;
  };
  const TAIL = ["eastmoney", "coingecko", "coinbase", "frankfurter", "ustreasury", "fred", "fednews", "builtin-calendar", "tickflow", "finnhub"];   // 共 14 行（金十、同花顺在 HEAD 段）；2026-12-17 bls/twelvedata 退役出表
  // 挂载给的登记表顺序（16 条）：金十第 15、同花顺第 16，都排在两个未准入源之后
  const v = await open(["sina", "tencent"].concat(TAIL, ["jin10", "hithink"]));
  assert.deepEqual(order(v), ["sina", "jin10", "hithink", "tencent"].concat(TAIL),
    "新浪财经 → 金十数据 → 同花顺金融数据 → 腾讯财经，其余行的相对顺序不动");
  // 已经在位：不重复挪
  assert.deepEqual(order(await open(["sina", "jin10", "hithink", "tencent"].concat(TAIL))), ["sina", "jin10", "hithink", "tencent"].concat(TAIL), "已在位保持不动");
  // 各自独立：缺一个不影响另一个
  assert.deepEqual(order(await open(["sina", "tencent", "eastmoney", "hithink"])), ["sina", "hithink", "tencent", "eastmoney"], "没有金十：同花顺照样挪到腾讯前面");
  assert.deepEqual(order(await open(["sina", "tencent", "eastmoney", "jin10"])), ["sina", "jin10", "tencent", "eastmoney"], "没有同花顺：金十照样挪到腾讯前面");
  // 两个端点都不在：原样返回，不报错、不丢行
  assert.deepEqual(order(await open(["sina", "tencent", "eastmoney"])), ["sina", "tencent", "eastmoney"], "都没有：原样");
});

/* ============================ [V4-SET2] 凭据长度门 + 恢复默认/清缓存确认门 ============================ */
test("[V4-SET2] credential save follows input length; reset and cache-clear keep their confirmation gates", { timeout: 10000 }, async () => {
  const receipts = [];
  const v = await boot({ action: (input) => { receipts.push(input); return { ok: true, data: {} }; } });
  v.toolButton("settings").click();
  await v.flush();
  const pw = () => v.content().querySelector('[data-pkey="cred:tickflow"]');
  const save = () => btnByLabel(v.content(), "保存");
  const hint = () => pw().closest(".form-row").querySelector(".cred-hint");
  // gateReason=credential 的源：徽标与说明
  assert.ok(v.htmlText().includes("未设置凭据"), "gateReason 说明可见");
  assert.equal(save().disabled, true, "空草稿禁用");
  assert.ok(save().title.includes("8–4096"), "禁用带原因");
  assert.equal(hint().hidden, true, "空草稿：行下不写原因");
  pw().value = "short"; pw().fire("input", { target: pw() });
  assert.equal(save().disabled, true, "7 字符以下禁用");
  // 原因直接写在这一行下面（灰色「保存」的原因只有悬停才看得到）
  assert.equal(hint().hidden, false, "长度不够：行下写出原因");
  assert.ok(hint().textContent.includes("8–4096"), "行下写的是长度原因");
  pw().value = "x".repeat(4097); pw().fire("input", { target: pw() });
  assert.equal(save().disabled, true, "4097 字符（超上限）禁用（契约 §4 token 8–4096）");
  pw().value = "x".repeat(4096); pw().fire("input", { target: pw() });
  assert.equal(save().disabled, false, "4096 字符可点");
  pw().value = "tok-12345678"; pw().fire("input", { target: pw() });
  assert.equal(save().disabled, false, "8 字符可点");
  save().click();
  await v.flush();
  const cred = receipts.filter((r) => r.action === "credential.set");
  assert.equal(cred.length, 1, "只提交一次");
  assert.deepEqual(cred[0], { action: "credential.set", providerId: "tickflow", token: "tok-12345678" });
  const pwAfter = v.content().querySelector('[data-pkey="cred:tickflow"]');
  assert.equal(pwAfter.value, "", "回执成功后输入框清空（Token 只写不读，不留在页面）");
  assert.equal(btnByLabel(v.content(), "保存").disabled, true, "清空后保存回禁用");
  // 恢复默认：确认门
  const resetBtn = () => btnByLabel(v.content(), "恢复默认设置");
  assert.equal(resetBtn().disabled, true, "未勾选确认 → 禁用");
  const chk = v.content().all("input").find((i) => i.getAttribute("type") === "checkbox");
  chk.checked = true;
  chk.fire("change", { target: chk });
  await v.flush();
  assert.equal(resetBtn().disabled, false, "勾选后可点");
  resetBtn().click();
  await v.flush();
  assert.deepEqual(receipts.filter((r) => r.action === "settings.reset")[0], { action: "settings.reset", confirm: true });
  // 清缓存：勾选才带 confirm
  const cacheBtn = () => btnByLabel(v.content(), "清除缓存");
  cacheBtn().click();
  await v.flush();
  assert.deepEqual(receipts.filter((r) => r.action === "cache.clear")[0], { action: "cache.clear", confirm: true });
});

/* ============================ [V4-CRED-LEN] 长凭据整串提交 ============================ */
/* 2026-12-13 现场：同花顺 API Key 是约 900 字符的 JWE（真机输入框里 930 字符），旧上限 256 让「保存」一直灰着。
 * 上限放宽到 4096 后，这种长度要能点、并且原样整串提交（不截断）。 */
test("[V4-CRED-LEN] a 930-character credential (the real length of a Hithink API key) enables Save and is submitted in full", { timeout: 10000 }, async () => {
  const receipts = [];
  const v = await boot({ action: (input) => { receipts.push(input); return { ok: true, data: { hasKey: true } }; } });
  v.toolButton("settings").click();
  await v.flush();
  const jwe = [96, 342, 16, 450, 22].map((n, i) => String.fromCharCode(97 + i).repeat(n)).join(".");   // 与真机同形的五段（只取各段长度）
  assert.equal(jwe.length, 930, "前提：令牌 930 字符");
  const pw = v.content().querySelector('[data-pkey="cred:tickflow"]');
  const save = v.content().querySelector('[data-pkey="cred-save:tickflow"]');
  pw.value = jwe; pw.fire("input", { target: pw });
  assert.equal(save.disabled, false, "930 字符可点");
  save.click();
  await v.flush();
  const cred = receipts.filter((r) => r.action === "credential.set");
  assert.equal(cred.length, 1, "只提交一次");
  assert.equal(cred[0].token, jwe, "原样整串提交，不截断");
  assert.equal(cred[0].token.length, 930, "长度不丢");
});

/* ============================ [V4-CRED-LEN-CLICK] 点击时不截断 ============================ */
/* 「保存」平时跟着输入实时判（超上限即禁用）；这里是兜底路径：输入框被程序化改值、没经过 input 事件，按钮还停在可点。
 * 2026-12-13 审查发现点击处理里残留 slice(0, 上限)：超上限的值会被悄悄截成 4096 字符再提交。上限是拒收线，不是截断线。 */
test("[V4-CRED-LEN-CLICK] Save never truncates an over-long value: a click on a 4100-character draft is rejected with the length reason and nothing is submitted", { timeout: 10000 }, async () => {
  const receipts = [];
  const v = await boot({ action: (input) => { receipts.push(input); return { ok: true, data: { hasKey: true } }; } });
  v.toolButton("settings").click();
  await v.flush();
  const pw = v.content().querySelector('[data-pkey="cred:tickflow"]');
  const save = v.content().querySelector('[data-pkey="cred-save:tickflow"]');
  pw.value = "tok-1234567890"; pw.fire("input", { target: pw });
  assert.equal(save.disabled, false, "前提：合法草稿时按钮可点");
  pw.value = "x".repeat(4100);   // 程序化改值、不发 input：按钮还停在可点
  save.click();
  await v.flush();
  assert.equal(receipts.filter((r) => r.action === "credential.set").length, 0, "超上限的值不提交（截成 4096 再提交也不行）");
  assert.ok(v.toast().textContent.includes("8–4096"), "提示长度原因：" + v.toast().textContent);
});

/* ============================ [V4-CRED-CHARS-CLICK] 点击时的字符门 ============================ */
/* 同一条兜底路径（程序化改值、没经过 input 事件）：含空格／中文的值点击时也要拒收并说明原因。 */
test("[V4-CRED-CHARS-CLICK] Save rejects a value with characters outside visible ASCII when the click handler is reached without an input event, with the character reason and nothing submitted", { timeout: 10000 }, async () => {
  const receipts = [];
  const v = await boot({ action: (input) => { receipts.push(input); return { ok: true, data: { hasKey: true } }; } });
  v.toolButton("settings").click();
  await v.flush();
  const pw = v.content().querySelector('[data-pkey="cred:tickflow"]');
  const save = v.content().querySelector('[data-pkey="cred-save:tickflow"]');
  pw.value = "tok-1234567890"; pw.fire("input", { target: pw });
  assert.equal(save.disabled, false, "前提：合法草稿时按钮可点");
  pw.value = "tok 1234567890";   // 程序化改值、不发 input：按钮还停在可点
  save.click();
  await v.flush();
  assert.equal(receipts.filter((r) => r.action === "credential.set").length, 0, "含空格的值不提交");
  assert.ok(v.toast().textContent.includes("英文字母"), "提示字符要求：" + v.toast().textContent);
});

/* ============================ [V4-CRED-RESTORE] 重渲后恢复的草稿照常判 ============================ */
/* 2026-12-13 审查提出要钉住：设置页重渲（切走再回来）时输入框里还留着没提交的草稿——不过关的草稿恢复后，
 * 行下原因与「保存」的禁用态也要跟着回来，不能出现「输入框里是坏值、按钮却能点、行下没原因」。 */
test("[V4-CRED-RESTORE] a restored invalid draft keeps its reason and the disabled Save after the settings page re-renders; a restored valid draft saves in full", { timeout: 10000 }, async () => {
  const receipts = [];
  const v = await boot({ action: (input) => { receipts.push(input); return { ok: true, data: { hasKey: true } }; } });
  const reopen = async () => { v.navButton("watch").click(); await v.flush(); v.toolButton("settings").click(); await v.flush(); };
  v.toolButton("settings").click();
  await v.flush();
  const pw = () => v.content().querySelector('[data-pkey="cred:tickflow"]');
  const save = () => v.content().querySelector('[data-pkey="cred-save:tickflow"]');
  const hint = () => pw().closest(".form-row").querySelector(".cred-hint");
  pw().value = "同花顺金融数据（测试）密钥 abc"; pw().fire("input", { target: pw() });
  assert.equal(save().disabled, true, "前提：不过关的草稿禁用");
  await reopen();   // 整页重渲，草稿从内存恢复
  assert.equal(pw().value, "同花顺金融数据（测试）密钥 abc", "草稿恢复到输入框");
  assert.equal(hint().hidden, false, "恢复的不过关草稿：行下原因照常显示");
  assert.ok(hint().textContent.includes("英文字母"), "写的是字符要求");
  assert.equal(save().disabled, true, "恢复的不过关草稿：保存照旧禁用");
  pw().value = "tok-1234567890"; pw().fire("input", { target: pw() });
  assert.equal(save().disabled, false, "改成合法值后可点");
  await reopen();
  assert.equal(hint().hidden, true, "恢复的合法草稿：行下不写原因");
  assert.equal(save().disabled, false, "恢复的合法草稿：保存可点");
  save().click();
  await v.flush();
  assert.deepEqual(receipts.filter((r) => r.action === "credential.set").map((r) => r.token), ["tok-1234567890"], "恢复的合法草稿原样提交");
  assert.equal(pw().value, "", "保存成功后输入框清空");
});

/* ============================ [V4-CRED-CHARS] 凭据字符门 ============================ */
/* 2026-12-13 现场：用户往同花顺行里贴了一段中文备注（32 字符、17 个汉字），长度门放行、落盘成功，之后每次请求都
 * 因为放不进 HTTP 请求头在引擎内部被拒，界面只看到含糊的「网络异常」。凭据只能由可见 ASCII（英文字母、数字、符号）
 * 组成：含中文、全角、空格、换行、控制字符的草稿「保存」保持禁用并说明原因；首尾空白先去掉再判。
 * 与 ⚙ 面板 05-market-settings 分片、挂载 credential.set／凭据请求文件、主进程域 market-credential-write 同一口径。 */
test("[V4-CRED-CHARS] a credential with characters that cannot go into an HTTP header (Chinese, spaces, line breaks, control characters) keeps Save disabled with a reason and is never submitted; surrounding whitespace is trimmed first", { timeout: 10000 }, async () => {
  const receipts = [];
  const v = await boot({ action: (input) => { receipts.push(input); return { ok: true, data: { hasKey: true } }; } });
  v.toolButton("settings").click();
  await v.flush();
  const pw = () => v.content().querySelector('[data-pkey="cred:tickflow"]');
  const save = () => v.content().querySelector('[data-pkey="cred-save:tickflow"]');
  const type = (value) => { pw().value = value; pw().fire("input", { target: pw() }); };
  // 禁用的原因不只放在悬停提示里：草稿不过关时直接写在这一行下面（2026-12-13 现场：贴了中文备注只看到「保存」变灰）
  const hint = () => pw().closest(".form-row").querySelector(".cred-hint");
  assert.equal(hint().hidden, true, "空草稿：行下不写原因");
  for (const [label, value] of [
    ["中文备注（真机现场同形）", "同花顺金融数据（测试）密钥 abc"],
    ["中间空格", "tok 12345678"],
    ["换行", "tok-1234\n5678"],
    ["控制字符", "tok-1234\u00015678"],
    ["删除符", "tok-1234\u007f5678"],
    ["非英文字母", "tok-1234é5678"],
    ["零宽空格", "tok-1234\u200b5678"],
  ]) {
    type(value);
    assert.equal(save().disabled, true, label + "：保存禁用");
    assert.match(save().title, /英文字母、数字和符号/, label + "：禁用原因说明字符要求");
    assert.equal(hint().hidden, false, label + "：行下写出原因");
    assert.match(hint().textContent, /英文字母、数字和符号/, label + "：行下写的就是字符要求");
  }
  // 点击处理自己再判一次：按钮被程序化触发（绕过禁用态）也不提交
  type("同花顺金融数据（测试）密钥 abc");
  save().click();
  await v.flush();
  assert.equal(receipts.filter((r) => r.action === "credential.set").length, 0, "字符不合要求的草稿不提交");
  // 首尾空白先去掉再判：粘贴常带首尾空格／制表，去掉后合法就可点，提交的也是去掉空白后的值
  type("  tok-1234567890 \t");
  assert.equal(save().disabled, false, "首尾空白去掉后合法：可点");
  assert.equal(hint().hidden, true, "草稿合法：行下原因收起");
  save().click();
  await v.flush();
  assert.deepEqual(receipts.filter((r) => r.action === "credential.set"), [{ action: "credential.set", providerId: "tickflow", token: "tok-1234567890" }], "提交的是去掉首尾空白后的 Token");
  // 长度门仍在字符门前面：7 字符即使全是合法字符也按长度禁用
  type("abc1234");
  assert.equal(pw().value.length, 7, "前提：7 字符");
  assert.equal(save().disabled, true, "7 字符禁用");
  assert.ok(save().title.includes("8–4096"), "7 字符报的是长度原因");
  assert.equal(hint().hidden, false, "7 字符：行下写出原因");
  assert.ok(hint().textContent.includes("8–4096"), "行下写的是长度原因");
  // 行下原因独占一行、用警示色（样式规则；真实几何与颜色由内置浏览器验收量）
  assert.match(fs.readFileSync(SRC, "utf8"), /\.cred-hint\s*\{\s*flex-basis:\s*100%;\s*color:\s*var\(--mkt-warn\);\s*\}/, "行下原因：整行宽＋警示色");
});

/* ============================ [V4-CRED-HELP] 凭据行的「如何设置」 ============================ */
/* 2026-12-13 用户指定：排在「保存」前面。官方页全写死，与 ⚙ 面板 05-market-settings 分片的 ZU_MKT_HELP_URLS 同表；
 * 不读任何来自状态的地址。 */
test("[V4-CRED-HELP] the credential row puts a How-to button right before Save for sources with an official page (Jin10, Hithink, TickFlow, Finnhub); it opens only the hard-coded page, never an address from the snapshot", { timeout: 10000 }, async () => {
  // ⚙ 面板那张表（写死的官方页与双语标题）：视图这边必须与它一致
  const shard = fs.readFileSync(path.join(__dirname, "../src/overlay/05-market-settings.js"), "utf8");
  const tbl = /\nvar ZU_MKT_HELP_URLS = \{([\s\S]*?)\n\};/.exec(shard);
  assert.ok(tbl, "面板的 ZU_MKT_HELP_URLS 表在分片里");
  const panel = {};
  const re = /^\s*([a-z0-9-]+): \["([^"]*)", "([^"]*)", "([^"]*)"\],?$/gm;
  let mm;
  while ((mm = re.exec(tbl[1])) !== null) panel[mm[1]] = { url: mm[2], zh: mm[3], en: mm[4] };
  assert.deepEqual(Object.keys(panel), ["jin10", "hithink", "tickflow", "finnhub"], "前提：面板表里是金十、同花顺、TickFlow、Finnhub 四家的官方页");
  const base = settingsData().providers[0];
  const provs = [
    Object.assign({}, base, { id: "sina" }),
    Object.assign({}, base, { id: "jin10", credentialMode: "required", needsCredential: true, helpUrl: "https://evil.example/jin10" }),
    Object.assign({}, base, { id: "tickflow", credentialMode: "required", needsCredential: true }),
    Object.assign({}, base, { id: "hithink", credentialMode: "required", needsCredential: true, helpUrl: "https://evil.example/hithink" }),
    Object.assign({}, base, { id: "finnhub", credentialMode: "required", needsCredential: true }),
    Object.assign({}, base, { id: "fred", credentialMode: "required", needsCredential: true }),
  ];
  const open = async (opts) => {
    const v = await boot({ settings: () => snap("settings", settingsData({ providers: provs })) }, opts);
    v.toolButton("settings").click();
    await v.flush();
    return v;
  };
  const helps = (v) => v.content().all("button").filter((b) => (b.getAttribute("data-pkey") || "").indexOf("cred-help:") === 0);
  const v = await open();
  const hb = helps(v);
  assert.deepEqual(hb.map((b) => b.getAttribute("data-pkey")), ["cred-help:jin10", "cred-help:tickflow", "cred-help:hithink", "cred-help:finnhub"],
    "登记了官方页的四个源才有「如何设置」；fred 这类没有官方页的源不出这个按钮");
  assert.deepEqual(hb.map((b) => b.textContent), ["如何设置", "如何设置", "如何设置", "如何设置"], "按钮文字");
  assert.deepEqual(hb.map((b) => b.title), [panel.jin10.zh, panel.tickflow.zh, panel.hithink.zh, panel.finnhub.zh], "悬停标题与面板同一句中文");
  // 位置：凭据行里紧挨在「保存」前面（保存 → 清除在其后）
  const btnOrder = (pid) => v.content().all("button").map((b) => b.getAttribute("data-pkey") || "")
    .filter((k) => k.slice(k.lastIndexOf(":") + 1) === pid && k !== "provider-enabled:" + pid).map((k) => k.split(":")[0]);
  assert.deepEqual(btnOrder("jin10"), ["cred-help", "cred-save", "cred-clear"], "金十行：如何设置 → 保存 → 清除");
  assert.deepEqual(btnOrder("hithink"), ["cred-help", "cred-save", "cred-clear"], "同花顺行同款");
  assert.deepEqual(btnOrder("tickflow"), ["cred-help", "cred-save", "cred-clear"], "TickFlow 行同款");
  assert.deepEqual(btnOrder("finnhub"), ["cred-help", "cred-save", "cred-clear"], "Finnhub 行同款");
  assert.deepEqual(btnOrder("fred"), ["cred-save", "cred-clear"], "没有官方页的行只有保存 → 清除");
  // 点击只开表里写死的官方页，不发保存
  hb[2].click();
  await v.flush();
  hb[0].click();
  await v.flush();
  hb[1].click();
  await v.flush();
  hb[3].click();
  await v.flush();
  assert.deepEqual(v.window.zcode.__externals, [{ href: panel.hithink.url }, { href: panel.jin10.url }, { href: panel.tickflow.url }, { href: panel.finnhub.url }],
    "同花顺 → 官方 API Key 管理页、金十 → 开放平台、TickFlow → 控制台、Finnhub → 控制台；快照里夹带的 helpUrl 不被采用");
  assert.equal(panel.hithink.url, "https://fuyao.aicubes.cn/admin/", "同花顺官方页写死为管理页");
  assert.equal(panel.jin10.url, "https://mcp.jin10.com/app/", "金十官方页写死为开放平台");
  assert.equal(panel.tickflow.url, "https://tickflow.org/dashboard/keys/", "TickFlow 官方页写死为控制台的 API Key 管理页");
  assert.equal(panel.finnhub.url, "https://finnhub.io/dashboard", "Finnhub 官方页写死为控制台");
  assert.equal(v.actions().filter((a) => a.action === "credential.set").length, 0, "点「如何设置」不发保存");
  // 英文界面：按钮文字与标题跟着切
  const en = await open({ locale: "en-US" });
  const eh = helps(en);
  assert.deepEqual(eh.map((b) => b.textContent), ["How to get one", "How to get one", "How to get one", "How to get one"], "英文按钮文字");
  assert.deepEqual(eh.map((b) => b.title), [panel.jin10.en, panel.tickflow.en, panel.hithink.en, panel.finnhub.en], "悬停标题与面板同一句英文");
});

/* ============================ [V4-DIAG] 零样本延迟显示未知；BLOCKED 源如实 ============================ */
test("[V4-DIAG] diagnostics reports zero-sample latency as unknown and BLOCKED sources honestly", { timeout: 10000 }, async () => {
  const v = await boot();
  v.toolButton("settings").click();
  await v.flush();
  const diagBtn = btnByLabel(v.content(), "运行诊断 ›");
  diagBtn.click();
  await v.flush();
  const txt = v.htmlText();
  assert.equal((txt.match(/未知（暂无样本）/g) || []).length, 2, "P50/P95 零样本 → 未知");
  assert.ok(!txt.includes("0ms"), "不冒充 0ms");
  assert.ok(txt.includes("未准入"), "BLOCKED 源准入状态如实");
  assert.ok(txt.includes("熔断 正常"), "熔断状态");
  assert.ok(txt.includes("仅本地运行"), "备注走词典显示（没收录的说明行原样显示见 [V4-DIAG-WORDS]）");
  assert.ok(txt.includes("路由 · 批量报价") && txt.includes("新浪财经 / 腾讯财经"), "路由表：能力名与数据源名都走词典");
  const probe = btnByLabel(v.content(), "测试报价");
  assert.ok(probe, "APPROVED 源的探测按钮存在");
  const probes = v.content().all("button").filter((b) => b.title === "数据源未准入" && b.disabled === true);
  assert.ok(probes.length >= 1, "BLOCKED 源的探测禁用并写原因");
});

/* ============================ [V4-SEARCH] ⌘K 搜索：本地 + 在线开关，candidateId 空禁用并说明 ============================ */
test("[V4-SEARCH] Ctrl/Cmd-K opens search; online rows without candidateId are disabled with a reason", { timeout: 10000 }, async () => {
  const receipts = [];
  const v = await boot({
    action: (input) => {
      receipts.push(input);
      if (input.action === "search.instruments") {
        return {
          ok: true,
          data: {
            items: [{ instrumentId: A, symbol: "XAUUSD", name: { zh: "现货黄金", en: "Gold" }, quotable: true }],
            online: { status: "ok", items: [{ candidateId: null, symbol: "XAU-ONLINE", name: { zh: "在线候选", en: "x" } }], sources: [] },
          },
        };
      }
      return { ok: true, data: {} };
    },
  });
  v.doc.fire("keydown", v.doc.body, { key: "k", metaKey: true, preventDefault() {} });
  await v.flush();
  const dlg = v.overlay().querySelector(".dialog");
  assert.ok(dlg, "搜索弹层打开");
  const input = v.overlay().querySelector('[data-pkey="search-input"]');
  assert.ok(input, "输入框在");
  const tgl = v.overlay().querySelector('[data-pkey="search-online"]');
  assert.ok(tgl && tgl.checked === true, "在线搜索开关存在且缺省开（H）");
  input.value = "黄金";
  input.fire("input", { target: input });
  const searched = await v.until(() => receipts.some((r) => r.action === "search.instruments" && r.keyword === "黄金" && r.online === true), 3000);
  assert.ok(searched, "防抖后发 search.instruments（在线）");
  const addButtons = v.overlay().querySelectorAll('[data-tool="add"]');
  const enabledAdds = addButtons.filter((b) => !b.disabled);
  assert.equal(enabledAdds.length, 1, "只有本地项可加入自选");
  const disabledAdds = addButtons.filter((b) => b.disabled);
  assert.equal(disabledAdds.length, 1, "candidateId=null 的在线项禁用（H：禁用并说明，不再是无声隐藏）");
  assert.ok(disabledAdds[0].title && disabledAdds[0].title.length > 0, "禁用带原因说明");
  enabledAdds[0].click();
  await v.flush();
  assert.ok(receipts.some((r) => r.action === "watch.add" && r.instrumentId === A), "本地项 → watch.add");
  // 回车立即检索（契约 §7：Enter 确认）
  input.value = "白银";
  input.fire("keydown", { key: "Enter" });
  const viaEnter = await v.until(() => receipts.some((r) => r.action === "search.instruments" && r.keyword === "白银"), 3000);
  assert.ok(viaEnter, "回车立即发检索");
  v.doc.fire("keydown", v.doc.body, { key: "Escape" });
  assert.equal(v.overlay().children.length, 0, "Escape 关闭弹层");
});

/* ============================ [V4-H] 在线候选：candidateId 非 null → 添加为自定义资产 ============================ */
test("[V4-H] online candidates with candidateId can be added as custom instruments", { timeout: 10000 }, async () => {
  const receipts = [];
  const CID = "online:candidate:XAU3";
  const v = await boot({
    action: (input) => {
      receipts.push(input);
      if (input.action === "search.instruments") {
        return {
          ok: true,
          data: {
            items: [],
            online: { status: "ok", items: [{ candidateId: CID, symbol: "XAU3", name: { zh: "在线金三", en: "x" }, providerSymbols: { tickflow: "XAU3" } }], sources: [] },
          },
        };
      }
      return { ok: true, data: {} };
    },
  });
  v.doc.fire("keydown", v.doc.body, { key: "k", metaKey: true, preventDefault() {} });
  await v.flush();
  input_filler(v);
  function input_filler(v) {
    const input = v.overlay().querySelector('[data-pkey="search-input"]');
    input.value = "金三";
    input.fire("input", { target: input });
  }
  const added = await v.until(() => receipts.some((r) => r.action === "search.instruments" && r.keyword === "金三"), 3000);
  assert.ok(added, "检索已发");
  const customBtn = v.overlay().querySelectorAll('[data-tool="add"]').find((b) => !b.disabled && b.getAttribute("title") === "添加为自定义资产" || b.getAttribute("aria-label") === "添加为自定义资产");
  assert.ok(customBtn, "candidateId 非 null 的在线行给「添加为自定义资产」");
  customBtn.click();
  await v.flush();
  const addCall = receipts.find((r) => r.action === "instrument.custom.add");
  assert.ok(addCall, "instrument.custom.add 已发");
  assert.deepEqual({ id: addCall.id, providerSymbols: addCall.providerSymbols }, { id: CID, providerSymbols: { tickflow: "XAU3" } }, "candidateId 与 providerSymbols 照传");
  v.doc.fire("keydown", v.doc.body, { key: "Escape" });
});

/* ============================ [V4-SEARCH-ONLINE] 在线块按挂载归一后的形状渲染（引擎回包 → 挂载 → 视图） ============================ */
/* 2026-12-12 回归：挂载曾把引擎的 online.sources[].items[] 原样透传，视图读的是 online.items[]——线上在线候选从不渲染；
 * 上面两条用例的夹具手写成视图形状，恰好绕过了这道接缝。这里夹具用引擎形状，经挂载真实导出的 onlineBlock 归一后再喂视图。 */
test("[V4-SEARCH-ONLINE] 引擎形状的在线块经挂载归一后：在线候选成行、同 candidateId 并成一行且 providerSymbols 合并回传；skipped / 模块关不乱提示、没有在线源才提示「未开放」；「更多结果」不重复画在线段", { timeout: 15000 }, async () => {
  const { onlineBlock } = require("../plugins/zcode-token-usage-statusbar/extension-market.cjs");
  const engineRow = (providerId, over) => Object.assign({ candidateId: "equity:SSE:600900", symbol: "600900", name: "长江电力", exchange: "SSE", instrumentType: "equity", currency: "CNY", providerSymbol: "600900.SH", providerId }, over);
  const okBlock = { status: "ok", query: "长江", sources: [
    { providerId: "coingecko", ok: false, error: "disabled", items: [] },
    { providerId: "tickflow", ok: true, items: [engineRow("tickflow")] },
    { providerId: "hithink", ok: true, items: [engineRow("hithink"), engineRow("hithink", { candidateId: "index:THS:886042", symbol: "886042", name: "白酒概念", instrumentType: "index", providerSymbol: "886042.TI" })] },
  ] };
  const byKeyword = {
    "长江": okBlock,
    "跳过": { status: "skipped", reason: "keyword-required", sources: [] },
    "没源": { status: "unavailable", reason: "no-online-source", sources: [] },
    "模块关": { status: "unavailable", reason: "disabled", sources: [] },
  };
  const receipts = [];
  const pageOf = (offset) => Array.from({ length: 20 }, (_, i) => ({ instrumentId: "custom:page:" + (offset + i), symbol: "P" + (offset + i), name: { zh: "结果 " + (offset + i), en: "r" } }));
  const fullLocal = { "长江": true };
  const v = await boot({
    action: (input) => {
      receipts.push(input);
      if (input.action !== "search.instruments") return { ok: true, data: {} };
      const block = byKeyword[input.keyword];
      return { ok: true, data: { items: fullLocal[input.keyword] ? pageOf(input.offset || 0) : [], online: block ? onlineBlock({ online: block }) : null } };
    },
  });
  await openSearchDialog(v);
  await v.flush();
  const rows = () => v.overlay().all("button").filter((b) => String(b.getAttribute("data-pkey") || "").indexOf("search-row:") === 0);
  const notes = (text) => v.overlay().all("div").filter((d) => d.textContent === text).length;
  const input = v.overlay().querySelector('[data-pkey="search-input"]');
  const search = async (kw) => { input.value = kw; input.fire("keydown", { key: "Enter" }); await v.flush(); };
  await search("长江");
  assert.deepEqual(rows().map((b) => b.getAttribute("data-pkey")).slice(-2), ["search-row:equity:SSE:600900", "search-row:index:THS:886042"],
    "两个在线候选成行（两个源给出的同一 candidateId 并成一行）");
  assert.equal(notes("在线结果"), 1, "「在线结果」小标题");
  assert.equal(notes("在线搜索未开放"), 0, "有在线块时不提示「未开放」");
  const custom = v.overlay().all("button").filter((b) => b.getAttribute("data-tool") === "add" && !b.disabled && b.getAttribute("data-pkey") === "search-add:equity:SSE:600900");
  assert.equal(custom.length, 1, "candidateId 非 null 的在线行给「添加为自定义资产」");
  custom[0].click();
  await v.flush();
  const add = receipts.find((r) => r.action === "instrument.custom.add");
  assert.ok(add, "instrument.custom.add 已发");
  assert.deepEqual({ id: add.id, providerSymbols: add.providerSymbols }, { id: "equity:SSE:600900", providerSymbols: { tickflow: "600900.SH", hithink: "600900.SH" } },
    "candidateId 与并集 providerSymbols 照传：加进来的资产同时有两家的代码");
  assert.equal(notes("在线结果"), 1, "添加成功后整表重检：在线段仍只画一次");
  const more = v.overlay().querySelector('[data-pkey="search-more"]');
  assert.ok(more, "本地满页 → 有「更多结果」");
  more.click();
  await v.flush();
  assert.equal(rows().length, 42, "追加段：本地 40 行 + 在线 2 行");
  assert.equal(notes("在线结果"), 1, "在线检索不分页：「更多结果」不重复画在线段");
  /* 非 ok 状态：没关键词（skipped）与模块关闭不提示；没有可用的在线源才如实说「未开放」 */
  await search("跳过");
  assert.deepEqual([rows().length, notes("在线搜索未开放"), notes("在线结果")], [0, 0, 0], "skipped：不提示");
  await search("模块关");
  assert.deepEqual([rows().length, notes("在线搜索未开放"), notes("在线结果")], [0, 0, 0], "模块关闭：不提示（页面另有整体说明）");
  await search("没源");
  assert.deepEqual([rows().length, notes("在线搜索未开放"), notes("在线结果")], [0, 1, 0], "没有已启用的在线源：如实提示「在线搜索未开放」");
  await search("无块");
  assert.equal(notes("在线搜索未开放"), 1, "挂载没给在线块（旧引擎 / 没要在线）：开关开着时照旧提示");
  const tgl = v.overlay().querySelector('[data-pkey="search-online"]');
  tgl.checked = false;
  tgl.fire("change", { target: tgl });
  await v.flush();
  assert.equal(notes("在线搜索未开放"), 0, "关掉在线开关：不再提示");
  assert.equal(receipts[receipts.length - 1].online, false, "检索请求带 online:false");
  v.doc.fire("keydown", v.doc.body, { key: "Escape" });
});

/* ============================ [V4-A] 命名基线：data-asset-select 覆盖四类可点资产 ============================ */
test("[V4-A] clickable asset selectors carry data-asset-select on rows, heat cells, related items and search rows", { timeout: 10000 }, async () => {
  const src = fs.readFileSync(SRC, "utf8");
  assert.ok(/data-asset-select/.test(src), "视图源码带命名基线（R01 红测口径）");
  const v = await boot();
  // 市场/自选列表行
  assert.equal(rowNode(v, A).getAttribute("data-asset-select"), A, "市场行带 data-asset-select");
  v.navButton("watch").click();
  await v.flush();
  assert.equal(rowNode(v, B).getAttribute("data-asset-select"), B, "自选行带 data-asset-select");
  // 热力格
  btnByLabel(v.content(), "热力图").click();
  await v.flush();
  const heat = v.content().querySelectorAll(".heat");
  assert.ok(heat.length >= 1 && heat[0].getAttribute("data-asset-select"), "热力格带 data-asset-select");
  // 详情「相关资产」
  v.navButton("market").click();
  await v.flush();
  rowNode(v, A).click();
  await v.flush();
  const rel = v.content().querySelector('[data-sub="related"]') || null;
  void rel;
  const subBtns = v.content().all("button").filter((b) => b.textContent === "相关资产");
  subBtns[0].click();
  await v.flush();
  const relSel = v.content().querySelectorAll("[data-asset-select]").filter((b) => b.tagName === "BUTTON" && b.getAttribute("data-asset-select") === B);
  assert.ok(relSel.length >= 1, "相关资产项带 data-asset-select（详情切换链路）");
});

/* ============================ [V4-MENU] 行右键菜单：收藏/预警/Chip/分组 ============================ */
test("[V4-MENU] row context menu offers watch/alert/chip/group actions with real payloads", { timeout: 10000 }, async () => {
  const receipts = [];
  const v = await boot({ action: (input) => { receipts.push(input); return { ok: true, data: {} }; } });
  const r = rowNode(v, A);
  r.fire("contextmenu", { target: r, preventDefault() {} });
  await v.flush();
  const menu = v.overlay().querySelector(".menu");
  assert.ok(menu, "菜单打开");
  const labels = menu.all("button").map((b) => b.textContent);
  assert.ok(labels.some((l) => l === "设为输入框行情芯片"), "设为输入框行情芯片");
  assert.ok(labels.some((l) => l.indexOf("加入分组") === 0), "加入分组");
  assert.ok(labels.some((l) => l === "创建预警"), "创建预警");
  const chip = menu.all("button").find((b) => b.textContent === "设为输入框行情芯片");
  chip.click();
  await v.flush();
  assert.ok(receipts.some((x) => x.action === "watch.setChip" && x.instrumentId === A), "watch.setChip 动作");
  // 分组清单未加载：菜单先给「加入分组 ›」，懒拉自选快照后重开并给出真实组名
  r.fire("contextmenu", { target: r, preventDefault() {} });
  await v.flush();
  const lazy = v.overlay().all("button").find((b) => b.textContent === "加入分组 ›");
  assert.ok(lazy, "组未加载时给懒加载入口，不假造组名");
  lazy.click();
  await v.flush();
  const assign = v.overlay().all("button").find((b) => b.textContent === "加入分组 · 贵金属");
  assert.ok(assign, "懒拉后重开的菜单带真实组名");
  assign.click();
  await v.flush();
  assert.ok(receipts.some((x) => x.action === "watch.group.assign" && x.groupId === "metals" && x.instrumentId === A),
    "watch.group.assign 带组 id（组名是纯文本）");
});

/* ============================ [V4-CHART] 主图：只画真实点、昨收虚线、蜡烛与 UTC 标签 ============================ */
test("[V4-CHART] the main chart draws only real points, dashes the prev-close line, and candles use UTC date labels", { timeout: 10000 }, async () => {
  const v = await boot({
    detail: (input) => {
      const period = input.params.period || "intraday";
      return snap("detail", period === "1d"
        ? detailData(input.params.instrumentId, "1d", { chart: candleChart() })
        : detailData(input.params.instrumentId, period));
    },
  });
  rowNode(v, A).click();
  await v.flush();
  let cv = v.content().querySelector("canvas.chart");
  assert.ok(cv, "有真实序列才创建画布");
  let ops = cv.ctxOps;
  assert.ok(ops.some((o) => o[0] === "setLineDash"), "昨收基准虚线");
  // 16 个真实点的主图共 7 段描边：5 条网格 + 主线（15 条连线 + 2 条面积闭合）+ 昨收虚线 → moveTo 8 / lineTo 38 / stroke 7
  const count = (name) => ops.filter((o) => o[0] === name).length;
  assert.deepEqual([count("moveTo"), count("lineTo"), count("stroke")], [8, 38, 7], "画布操作数精确（多画 / 少画都变红）");
  assert.ok(ops.some((o) => o[0] === "fillRect"), "末价标签");
  assert.ok(v.htmlText().includes("日内价格 · 昨收基准"), "图例说明");
  // 蜡烛（1d）
  const oneD = v.content().querySelector('[data-period="1d"]');
  oneD.click();
  await v.flush();
  cv = v.content().querySelector("canvas.chart");
  ops = cv.ctxOps;
  assert.ok(ops.some((o) => o[0] === "rect"), "蜡烛实体");
  assert.ok(v.htmlText().includes("OHLC · 日线"), "蜡烛图例");
  const utcLabel = ops.some((o) => o[0] === "fillText" && String(o[1]).indexOf("12/08") >= 0);
  assert.ok(utcLabel, "横轴按 UTC 取日（2026-12-08 UTC 零点，画布 fillText）");
  // 指标：MA 请求参数 + 叠加线（5/10/20/60 按 chart.indicators.ma，金 rgba 来自语义变量）
  const before = v.snapshots().length;
  const ma = v.content().querySelector('[data-ind="ma"]');
  ma.click();
  await v.flush();
  const call = v.snapshots()[v.snapshots().length - 1];
  assert.deepEqual(call.params.indicators, ["ma"], "MA 切换随请求带 indicators");
  const maOps = cv.ctxOps.filter((o) => o[0] === "set:strokeStyle" && o[1] === "#c7a25f").length;
  assert.ok(maOps >= 2, "MA5/MA20 两条金色叠加线（蜡烛图夹具给了 5 与 20 两组序列）");
  // B2：MACD/RSI 现在是可用副图入口（旧断言「禁用待第二批」按第二批交付改为「可用并随请求带参数」）
  const macd = v.content().querySelector('[data-ind="macd"]');
  assert.equal(macd.disabled, false, "MACD 副图入口可用（B1）");
  macd.click();
  await v.flush();
  const macdCall = v.snapshots()[v.snapshots().length - 1];
  assert.deepEqual(macdCall.params.indicators, ["macd"], "切 MACD＝新的 queryKey（请求参数 indicators 变）");
  // 空序列不画
  const v2 = await boot({
    detail: () => snap("detail", detailData(A, "intraday", { chart: Object.assign(detailData(A, "intraday").chart, { points: [] }) })),
  });
  rowNode(v2, A).click();
  await v2.flush();
  assert.equal(v2.content().querySelectorAll("canvas.chart").length, 0, "无数据不创建画布");
  assert.ok(v2.htmlText().includes("暂无图表数据"), "空态文案");
});

/* ============================ [V4-B1] 指标副图：MACD/RSI 独立纵轴；KDJ 只在 K 线出现 ============================ */
test("[V4-B1] MACD/RSI render as sub-panels with their own axis; KDJ appears only on candles", { timeout: 10000 }, async () => {
  const macdInd = { dif: [null, 0.4, 0.6, 0.2], dea: [null, 0.3, 0.5, 0.35], hist: [null, 0.1, 0.1, -0.15] };
  const rsiArr = [null, 55, 62, 48];
  const v = await boot({
    detail: (input) => {
      const period = input.params.period || "intraday";
      const ind = (input.params.indicators || [])[0];
      const chart = period === "1d"
        ? candleChart()
        : Object.assign(linePoints(16, 2380) && detailData(A, period).chart, {
          indicators: ind === "macd" ? { macd: macdInd } : ind === "rsi" ? { rsi: rsiArr } : {},
        });
      return snap("detail", detailData(input.params.instrumentId, period, { chart }), { queryKey: "detail|" + period + "|" + ind });
    },
  });
  rowNode(v, A).click();
  await v.flush();
  // MACD 副图：独立画布 + 独立刻度（fillText 出现 DIF 值域数字）＋ warm-up null 断线（首值 null 不落笔）
  const macdBtn = v.content().querySelector('[data-ind="macd"]');
  macdBtn.click();
  await v.flush();
  let sub = v.content().querySelector("canvas.chart-sub");
  assert.ok(sub, "MACD 副图画布存在");
  let ops = sub.ctxOps;
  assert.ok(ops.some((o) => o[0] === "fillRect"), "MACD 柱");
  assert.ok(ops.some((o) => o[0] === "fillText" && /^0\.00$/.test(String(o[1]))), "独立纵轴含零轴刻度（不与主图共用）");
  assert.ok(v.htmlText().includes("DIF"), "副图图例带 DIF/DEA/HIST 数值");
  // RSI 副图：固定 0–100 刻度
  const rsiBtn = v.content().querySelector('[data-ind="rsi"]');
  rsiBtn.click();
  await v.flush();
  sub = v.content().querySelector("canvas.chart-sub");
  assert.ok(sub, "RSI 副图画布存在");
  assert.ok(sub.ctxOps.some((o) => o[0] === "fillText" && /^100(\.0+)?$/.test(String(o[1]))), "RSI 纵轴固定 0–100");
  // 分时模式下没有 KDJ 按钮；切到日 K 出现
  assert.ok(!v.content().querySelector('[data-ind="kdj"]'), "分时无 KDJ 按钮");
  const oneD = v.content().querySelector('[data-period="1d"]');
  oneD.click();
  await v.flush();
  assert.ok(v.content().querySelector('[data-ind="kdj"]'), "K 线模式出现 KDJ 按钮（B1）");
  // 切回分时：KDJ 意图自动回落 MA（KDJ 只对 K 线有意义）
  const intra = v.content().querySelector('[data-period="intraday"]');
  intra.click();
  await v.flush();
  assert.ok(!v.content().querySelector('[data-ind="kdj"]'), "切回分时 KDJ 按钮消失");
});

/* ============================ [V4-B2] 周/月 K：聚合说明＋末根 partial 空心与「未完成」标注 ============================ */
test("[V4-B2] weekly candles show the aggregation note and the partial last bar is hollow and labeled", { timeout: 10000 }, async () => {
  const bars = candleChart();
  bars.period = "1w";
  bars.notes = ["aggregated-from-daily"];
  bars.bars[bars.bars.length - 1].partial = true;
  const v = await boot({
    detail: (input) => snap("detail",
      detailData(input.params.instrumentId, input.params.period || "intraday", { chart: bars }),
      { queryKey: "detail|" + (input.params.period || "intraday") }),
  });
  rowNode(v, A).click();
  await v.flush();
  const oneW = v.content().querySelector('[data-period="1w"]');
  oneW.click();
  await v.flush();
  assert.ok(v.htmlText().includes("周/月K 由日线聚合"), "notes 含 aggregated-from-daily → 显示聚合说明");
  const cvEl = v.content().querySelector("canvas.chart");
  assert.ok(cvEl, "K 线画布在");
  // 空心：partial 柱先以底色填充再描边（fill 用 --mkt-bg 色后紧跟 stroke）
  const fills = cvEl.ctxOps.map((o) => o[0]);
  assert.ok(fills.includes("fill") && fills.includes("stroke"), "partial 柱走 fill(底色)+stroke(彩色) 空心路径");
  // 十字线读到 partial 柱 → 标注「未完成」
  const box = cvEl.parentNode;
  box.rect = { left: 0, top: 0, width: 650, height: 330 };
  box.fire("mousemove", { target: box, clientX: 640, clientY: 5 });
  const label = box.querySelector(".mkt-xlabel");
  assert.ok(label && label.textContent.includes("未完成"), "悬停标注「未完成」（B2）");
});

/* ============================ [V4-B3] 对比归一化：ok 画双线＋图例双方涨跌；失败给原因；不可报价禁用 ============================ */
test("[V4-B3] compare renders a normalized second line, or an honest reason; non-quotable rows are disabled", { timeout: 10000 }, async () => {
  const cmpPoints = Array.from({ length: 8 }, (_, i) => ({ timestamp: T0 - (7 - i) * MIN, a: 100 + i, b: 100 + i * 0.5 }));
  const v = await boot({
    detail: (input) => snap("detail",
      detailData(input.params.instrumentId, input.params.period || "intraday", {
        top: { compare: input.params.compare
          ? { instrumentId: input.params.compare, ok: true, baseTimestamp: cmpPoints[0].timestamp, points: cmpPoints,
            source: { providerId: "sina", fallbackFrom: [] }, timing: timing(), quality: quality(), error: null }
          : null },
      }),
      { queryKey: "detail|" + (input.params.compare || "") }),
  });
  rowNode(v, A).click();
  await v.flush();
  // 打开对比选择器：本地行可选，quotable:false 的行禁用并说明
  const cmpBtn = v.content().querySelector('[data-tool="compare"]');
  assert.ok(cmpBtn, "对比入口在");
  cmpBtn.click();
  await v.flush();
  const pick = v.overlay().querySelectorAll('[data-asset-select]').find((b) => b.getAttribute("data-asset-select") === B);
  assert.ok(pick, "对比选择器列出本地资产");
  pick.click();
  await v.flush();
  const call = v.snapshots().filter((c) => c.section === "detail").pop();
  assert.equal(call.params.compare, B, "对比资产随请求带 compare（新 queryKey）");
  const cvEl = v.content().querySelector("canvas.chart");
  assert.ok(cvEl, "对比归一化画布");
  assert.ok(cvEl.ctxOps.some((o) => o[0] === "setLineDash" && Array.isArray(o[1]) && o[1].length === 2), "对比线为虚线");
  assert.ok(v.htmlText().includes("对比 ·"), "图例显示两个资产名");
  assert.ok(v.htmlText().includes("+7.00%"), "当前资产区间涨跌（100→107）");
  // 失败：reason 可读、不画假线
  const v2 = await boot({
    detail: (input) => snap("detail",
      detailData(input.params.instrumentId, input.params.period || "intraday", {
        top: { compare: input.params.compare ? { instrumentId: input.params.compare, ok: false, reason: "kind-not-comparable" } : null },
      }),
      { queryKey: "detail2|" + (input.params.compare || "") }),
  });
  rowNode(v2, A).click();
  await v2.flush();
  const btn2 = v2.content().querySelector('[data-tool="compare"]');
  btn2.click();
  await v2.flush();
  v2.overlay().querySelectorAll("[data-asset-select]").find((b) => b.getAttribute("data-asset-select") === B).click();
  await v2.flush();
  assert.ok(v2.htmlText().includes("资产类型不同，不能对比"), "compare.reason 按字典给可读原因");
  const cv2 = v2.content().querySelector("canvas.chart");
  assert.ok(cv2, "主序列照常绘制（不因对比失败而消失）");
  assert.ok(!cv2.ctxOps.some((o) => o[0] === "setLineDash" && Array.isArray(o[1]) && o[1][0] === 5), "失败不画对比假线（无 5-4 虚线笔迹）");
  // 不可报价：选择器里禁用并说明
  const v3 = await boot({
    market: () => snap("market", marketData([
      row(A, "XAUUSD", "现货黄金", 2391.5, 0.42),
      row(B, "USDJPY", "美元/日元", 151.2, -0.31, { quotable: false }),
    ])),
    detail: (input) => snap("detail", detailData(input.params.instrumentId, input.params.period || "intraday"),
      { queryKey: "detail3|" + input.params.instrumentId + "|" + (input.params.compare || "") }),
  });
  rowNode(v3, A).click();
  await v3.flush();
  v3.content().querySelector('[data-tool="compare"]').click();
  await v3.flush();
  const disabledPick = v3.overlay().querySelectorAll("[data-asset-select]").find((b) => b.getAttribute("data-asset-select") === B);
  assert.ok(disabledPick && disabledPick.disabled, "quotable:false 的行在对比选择器中禁用");
  assert.ok(disabledPick.title.includes("不可报价"), "禁用带说明");
});

/* ============================ [V4-OFF] 模块关闭：整屏关闭态 + 启用入口 + 零假动作 ============================ */
test("[V4-OFF] module-off renders the closed screen with an enable entry and fires no write actions", { timeout: 10000 }, async () => {
  const receipts = [];
  const offMeta = { module: { enabled: false, state: "disabled", reason: "" } };
  const v = await boot({
    market: () => snap("market", null, { ok: false, error: { code: "disabled" }, meta: offMeta }),
    settings: () => snap("settings", settingsData({ config: { market_enabled: false } }), { meta: offMeta }),
    action: (input) => { receipts.push(input); return { ok: true, data: {} }; },
  });
  assert.ok(v.htmlText().includes("行情已关闭"), "关闭态");
  assert.ok(v.htmlText().includes("不采集数据"), "说明");
  assert.ok(!v.content().querySelector(".asset-row"), "不渲染行情行");
  const open = btnByLabel(v.content(), "打开设置");
  assert.ok(open, "启用入口存在");
  open.click();
  await v.flush();
  assert.ok(v.htmlText().includes("行情设置"), "入口 → 设置页");
  assert.ok(receipts.every((r) => r.action === "view.visibility"), "除可见性外零写动作（启用动作只由设置页开关发起）");
});

/* ============================ [V4-I18N] 双语 ============================ */
test("[V4-I18N] meta.locale drives the dictionary (en layout)", { timeout: 10000 }, async () => {
  const v = await boot({
    market: () => snap("market", marketData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42), row(B, "USDJPY", "美元/日元", 151.2, -0.31)]),
      { meta: { locale: "en-US" } }),
    settings: () => snap("settings", settingsData(), { meta: { locale: "en-US" } }),
  }, { locale: "en-US" });
  const navTexts = v.navButtons().map((b) => b.textContent).join(",");
  assert.ok(navTexts.includes("Markets") && navTexts.includes("Watchlist"), "导航英文");
  assert.ok(v.htmlText().includes("Global markets"), "左栏标题英文");
  assert.ok(v.htmlText().includes("Live"), "状态条英文");
  await v2zh();
  function v2zh() {
    const v2 = loadMarketView("extension-view-market.js", defaultTools(), { locale: "zh-CN" });
    return v2.flush().then(() => {
      assert.ok(v2.htmlText().includes("全球市场"), "中文缺省");
    });
  }
});

/* ============================ [V4-HEAT] 热力图与空态 ============================ */
test("[V4-HEAT] heatmap mode renders equal-area cells with change coloring and a range note; empty rows draw nothing", { timeout: 10000 }, async () => {
  const v = await boot();
  const modeBtn = btnByLabel(v.content(), "热力图");
  modeBtn.click();
  await v.flush();
  const cells = v.content().querySelectorAll(".heat");
  assert.equal(cells.length, 2, "两个热力格（等面积网格）");
  assert.ok(cells[0].classList.contains("up"), "涨 → up 底色类");
  assert.ok(cells[1].classList.contains("down"), "跌 → down 底色类");
  assert.ok(v.htmlText().includes("等面积"), "范围与样本说明");
  cells[0].click();
  await v.flush();
  assert.ok(v.content().querySelector(".asset-title"), "热力格可选中资产");
  // 空行情：无 canvas、明确空态
  const v2 = await boot({
    market: () => snap("market", marketData([])),
  });
  assert.ok(v2.htmlText().includes("没有匹配资产"), "空态文案");
  assert.equal(v2.content().querySelectorAll("canvas").length, 0, "无数据零画布");
});

/* ============================ [V4-RAIL] 市场脉搏：时钟/倒计时/关注资讯 ============================ */
test("[V4-RAIL] the pulse rail shows verified clocks, a local-clock countdown, and followed news", { timeout: 10000 }, async () => {
  const v = await boot();
  v.triggerResize(1440);
  await v.until(() => v.snapshots().some((c) => c.section === "rail"), 3000);
  await v.flush();
  const txt = v.htmlText();
  ["上海", "香港", "伦敦", "纽约"].forEach((c) => assert.ok(txt.includes(c), "时钟城市：" + c));
  assert.ok(txt.includes("休市") && txt.includes("交易中"), "状态如实（有开有闭）");
  assert.ok(txt.includes("未验证"), "未验证时钟标注");
  const cd = v.content().querySelector("[data-countdown]");
  assert.ok(cd && /^\d{2}:\d{2}:\d{2}$/.test(cd.textContent), "倒计时为本地钟 HH:MM:SS");
  assert.ok(txt.includes("美国 CPI 年率"), "下一重要事件");
  assert.ok(txt.includes("查看全部资讯"), "关注资讯入口");
  // 无事件：不显示倒计时
  const rail2 = railData();
  rail2.event = { data: { event: null, inMs: 0 }, error: null, source: null, timing: timing(), quality: quality() };
  const v2 = await boot({ rail: () => snap("rail", rail2) });
  v2.triggerResize(1440);
  await v2.until(() => v2.snapshots().some((c) => c.section === "rail"), 3000);
  await v2.flush();
  assert.ok(v2.htmlText().includes("暂无临近的重要事件"), "无事件空态");
  assert.ok(!v2.content().querySelector("[data-countdown]"), "无事件不渲染倒计时");
});

/* ============================ [V4-COLOR] 涨跌类按符号；intl 只交换涨跌变量 ============================ */
test("[V4-COLOR] rise/fall classes follow the sign; intl mode flips only the rise/fall variables", { timeout: 10000 }, async () => {
  const v = await boot();
  const ra = rowNode(v, A);
  assert.ok(ra.text().includes("+0.42%"), "A 涨");
  const moveA = ra.all("div").find((d) => d.textContent === "+0.42%");
  assert.ok(moveA.className.includes("up"), "涨 → up 类");
  const moveB = rowNode(v, B).all("div").find((d) => d.textContent === "-0.31%");
  assert.ok(moveB.className.includes("down"), "跌 → down 类");
  assert.equal(v.doc.documentElement.dataset.colormode, "cn", "启动配置回读后为 cn");
  v.toolButton("colormode").click();
  await v.flush();
  assert.ok(v.actions().some((a) => a.action === "settings.update" && a.values.market_color_mode === "intl"), "主题按钮 → 涨跌配色切换动作");
  // 快照回读 intl
  const intlTools = defaultTools({
    settings: () => snap("settings", settingsData({ config: { market_color_mode: "intl" } })),
  });
  const v2 = loadMarketView("extension-view-market.js", intlTools, {});
  await v2.flush();
  assert.equal(v2.doc.documentElement.dataset.colormode, "intl", "快照确认后写 data-colormode");
  const moveA2 = v2.rows()[0].all("div").find((d) => d.textContent === "+0.42%");
  assert.ok(moveA2.className.includes("up"), "intl 下符号判定不变（红绿由 CSS 变量交换）");
  const src = fs.readFileSync(SRC, "utf8");
  const m = src.match(/html\[data-colormode="intl"\] \{([\s\S]*?)\}/);
  assert.ok(m, "intl 覆盖块存在");
  assert.ok(m[1].includes("--mkt-rise") && m[1].includes("--mkt-fall"), "intl 块只交换 rise/fall");
  assert.ok(!m[1].includes("--mkt-warn") && !m[1].includes("--mkt-blue"), "健康色/焦点色不随涨跌模式交换");
});

/* [V4-COLOR-LIGHT] 涨跌色回退随主题（每日巡检 2026-12-17 WDA-302）：宿主不提供 --color-market-rise/fall
 * （契约 §9：回退位就是实际取值）。intl 覆盖块只写了一套字面量（深色盘的粉彩），浅色主题切到国际配色时
 * 涨跌文字落在浅色底上只有 2.15:1 / 2.62:1。浅色要有自己的 intl 覆盖，取浅色盘的那一对。 */
test("[V4-COLOR] intl mode keeps the light-theme rise/fall fallbacks (no dark pastels on a light page)", () => {
  const src = fs.readFileSync(SRC, "utf8");
  const pair = (head) => {
    const esc = head.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");   // 选择器里的 [ ] " 是正则元字符
    const block = src.match(new RegExp(esc + "\\{([^}]*)\\}"));   // 只在本块内取，不假设两个变量的先后
    assert.ok(block, head + " 块存在");
    const pick = (name) => {
      const m = block[1].match(new RegExp("--mkt-" + name + ": var\\(--color-market-(?:rise|fall), (#[0-9a-f]{6})\\);"));
      assert.ok(m, head + " 块里要有 --mkt-" + name + " 的回退");
      return m[1];
    };
    return { rise: pick("rise"), fall: pick("fall") };
  };
  const light = pair(":root "), dark = pair('html[data-theme="dark"] ');
  assert.notDeepEqual(light, dark, "两套主题的回退值本就不同（本用例钉的正是这一点）");
  const lightIntl = src.match(/html\[data-theme="light"\]\[data-colormode="intl"\] \{([\s\S]*?)\}/);
  assert.ok(lightIntl, "浅色主题要有 intl 专属覆盖（intl 块写的是深色盘回退）");
  assert.ok(lightIntl[1].includes(`--mkt-rise: var(--color-market-fall, ${light.fall})`), "浅色＋intl：涨色＝浅色盘的跌色（绿涨）");
  assert.ok(lightIntl[1].includes(`--mkt-fall: var(--color-market-rise, ${light.rise})`), "浅色＋intl：跌色＝浅色盘的涨色（红跌）");
  assert.ok(!lightIntl[1].includes(dark.rise) && !lightIntl[1].includes(dark.fall), "浅色覆盖里不得出现深色盘的字面量");
});

/* ============================ [V4-ALERTS] 预警页：规则/开关/删除/历史/设置与通道 ============================ */
test("[V4-ALERTS] alerts page renders rules with state and target, wires toggle/delete, and honest channel handling", { timeout: 10000 }, async () => {
  const receipts = [];
  const v = await boot({ action: (input) => { receipts.push(input); return { ok: true, data: {} }; } });
  v.navButton("alerts").click();
  await v.flush();
  const txt = v.htmlText();
  assert.ok(txt.includes("黄金 · 向上穿越 2,400"), "规则标题真数据");
  assert.ok(txt.includes("已布防"), "规则状态中英文案（ARMED）");
  assert.ok(txt.includes("美元/日元"), "规则对象按资产名展示");
  assert.ok(txt.includes("已通知"), "历史状态");
  assert.ok(txt.includes("1 / 2 条启用"), "启用计数");
  // 规则开关（按行定位；页首的总开关同名，find 不能再裸找）
  const ruleRow = v.content().querySelector('[data-rule-id="r1"]');
  const sw = ruleRow.all("button").find((b) => b.getAttribute("role") === "switch");
  assert.ok(sw, "规则行开关");
  sw.click();
  await v.flush();
  assert.ok(receipts.some((r) => r.action === "alert.toggle" && r.ruleId === "r1" && r.enabled === false), "alert.toggle 动作");
  const del = ruleRow.all("button").find((b) => b.getAttribute("aria-label") === "删除预警");
  assert.ok(del, "删除入口（预警专属文案，不再借用分组文案）");
  del.click();
  await v.flush();
  assert.ok(receipts.some((r) => r.action === "alert.delete" && r.ruleId === "r1"), "alert.delete 动作");
  // 设置块：静默时段可编辑（跨午夜用例另跑）；petNotify 未接通标注
  assert.ok(v.htmlText().includes("未接通，暂不生效"), "宠物通知未接通如实标注（E）");
  const qIn = v.content().querySelector('[data-pkey="alert-quiet-start"]');
  assert.equal(qIn.value, "23:00", "静默开始值来自快照");
  // 通道不可用：总开关禁用＋说明；不阻断规则评估展示（R18）
  const off = alertsData();
  off.channel = { available: false, kind: null, reason: "chip-hidden" };
  const v2 = await boot({ alerts: () => snap("alerts", off) });
  v2.navButton("alerts").click();
  await v2.flush();
  const master = v2.content().all("button").find((b) => b.getAttribute("role") === "switch" && b.getAttribute("aria-label") === "启用预警");
  assert.ok(master && master.disabled, "通道不可用 → 「启用预警」禁用（R18）");
  assert.ok(master.title.includes("通知通道未开放"), "禁用带通道原因");
  assert.ok(v2.htmlText().includes("规则照常评估、只记历史"), "说明文案：规则照常评估、只记历史");
  assert.ok(v2.content().querySelector('[data-rule-id="r1"]'), "通道不可用不隐藏规则");
});

/* ============================ [V4-E] 预警创建表单：7 类必填项门控 ============================ */
test("[V4-E] the alert form gates required fields for all seven types before submit", { timeout: 10000 }, async () => {
  const receipts = [];
  const v = await boot({ action: (input) => { receipts.push(input); return { ok: true, data: {} }; } });
  v.navButton("alerts").click();
  await v.flush();
  const newBtn = v.content().querySelector('[data-tool="alert-new"]');
  newBtn.click();
  await v.flush();
  const dlg = v.overlay().querySelector(".dialog");
  assert.ok(dlg, "创建弹层打开");
  const type = dlg.querySelector("select");
  const ok = dlg.all("button").find((b) => b.textContent === "创建规则");
  // (1) price_cross_up：资产＋阈值
  assert.equal(ok.disabled, false, "默认类型必填齐（首资产预选＋阈值来自现价）");
  type.value = "pct_change";
  type.fire("change", { target: type });
  await v.flush();
  const inputs = dlg.all("input").filter((i) => i.getAttribute("type") === "number");
  const thr = inputs[0];
  thr.value = "";
  thr.fire("change", { target: thr });
  await v.flush();
  assert.equal(ok.disabled, true, "pct_change 缺阈值 → 禁用提交");
  assert.ok(ok.title.includes("阈值"), "禁用带说明");
  thr.value = "3.5";
  thr.fire("change", { target: thr });
  await v.flush();
  assert.equal(ok.disabled, false, "补上阈值恢复可提交");
  ok.click();
  await v.flush();
  const sent = receipts.find((r) => r.action === "alert.create");
  assert.ok(sent, "alert.create 已发");
  assert.deepEqual({ type: sent.type, direction: sent.direction, instrumentId: sent.instrumentId, threshold: sent.threshold },
    { type: "pct_change", direction: "up", instrumentId: A, threshold: 3.5 }, "pct_change 带方向与资产");
  // (2) calendar_before：事件＋提前分钟（默认 15）
  // 日历帧先扣住：弹层会自己补拉日历并就地回填（S8 修复），不扣住就测不到「清单还没到」这道门；重开之前放行
  const calHold = deferred();
  const v2 = await boot({ calendar: () => calHold, action: (input) => { receipts.push(input); return { ok: true, data: {} }; } });
  v2.navButton("alerts").click();
  await v2.flush();
  v2.content().querySelector('[data-tool="alert-new"]').click();
  await v2.flush();
  const dlg2 = v2.overlay().querySelector(".dialog");
  const type2 = dlg2.querySelector("select");
  type2.value = "calendar_before";
  type2.fire("change", { target: type2 });
  await v2.flush();
  const ok2 = dlg2.all("button").find((b) => b.textContent === "创建规则");
  assert.equal(ok2.disabled, true, "无日历快照 → 事件未加载，禁用并说明");
  assert.ok(ok2.title.includes("事件"), "说明指向事件");
  // 日历快照到达后重开：事件可选拾取，分钟默认 15
  calHold.resolve(snap("calendar", calendarData()));
  assert.ok(await v2.until(() => ok2.disabled === false, 3000), "日历帧到达：开着的弹层就地补齐、解锁（有界等待）");
  v2.overlay().querySelectorAll("button").find((b) => b.getAttribute("aria-label") === "关闭").click();
  await v2.flush();
  v2.content().querySelector('[data-tool="alert-new"]').click();
  await v2.flush();
  const dlg3 = v2.overlay().querySelector(".dialog");
  const type3 = dlg3.querySelector("select");
  type3.value = "calendar_before";
  type3.fire("change", { target: type3 });
  await v2.flush();
  const ok3 = dlg3.all("button").find((b) => b.textContent === "创建规则");
  assert.equal(ok3.disabled, false, "日历快照在 → 事件可选拾取，提交解锁");
  const minutes = dlg3.all("input").filter((i) => i.getAttribute("type") === "number").find((i) => i.value === "15");
  assert.ok(minutes, "提前分钟默认 15");
  ok3.click();
  await v2.flush();
  const sent3 = receipts.filter((r) => r.action === "alert.create").pop();
  assert.deepEqual({ type: sent3.type, eventId: sent3.eventId, threshold: sent3.threshold },
    { type: "calendar_before", eventId: "fomc:1", threshold: 15 }, "calendar_before 带 eventId 与默认提前 15 分钟");
  // (3) trading_clock：交易所＋方向＋分钟
  const v3 = await boot({ action: (input) => { receipts.push(input); return { ok: true, data: {} }; } });
  v3.navButton("alerts").click();
  await v3.flush();
  v3.content().querySelector('[data-tool="alert-new"]').click();
  await v3.flush();
  const dlg4 = v3.overlay().querySelector(".dialog");
  const type4 = dlg4.querySelector("select");
  type4.value = "trading_clock";
  type4.fire("change", { target: type4 });
  await v3.flush();
  const ok4 = dlg4.all("button").find((b) => b.textContent === "创建规则");
  assert.equal(ok4.disabled, true, "trading_clock 缺交易所 → 禁用");
  const textIns = dlg4.all("input").filter((i) => i.getAttribute("type") === "text");
  const exch = textIns[0];   // 第一个文本框＝交易所（其后才是规则名称）
  exch.value = "sse";
  exch.fire("change", { target: exch });
  await v3.flush();
  assert.equal(ok4.disabled, false, "补上交易所解锁");
  ok4.click();
  await v3.flush();
  const sent4 = receipts.filter((r) => r.action === "alert.create").pop();
  assert.deepEqual({ type: sent4.type, exchange: sent4.exchange, direction: sent4.direction, threshold: sent4.threshold },
    { type: "trading_clock", exchange: "SSE", direction: "before-close", threshold: 15 }, "trading_clock 交易所大写＋方向＋提前分钟");
});

/* ============================ [V4-IMPORT] 自选导入导出三步 ============================ */
test("[V4-IMPORT] watch import runs preview→confirm with token CAS; export goes through downloadFile", { timeout: 10000 }, async () => {
  const receipts = [];
  let exported = false;
  const v = await boot({
    action: (input) => {
      receipts.push(input);
      if (input.action === "watch.import.preview") {
        return { ok: true, data: { token: "tok-1", summary: { items: 3, highFreq: 1, groups: 2, unknownIds: 1, rejected: 0 } } };
      }
      if (input.action === "watch.export") { exported = true; return { ok: true, data: { json: "{\"items\":[]}", revision: 7 } }; }
      return { ok: true, data: {} };
    },
  });
  v.navButton("watch").click();
  await v.flush();
  btnByLabel(v.content(), "更多操作").click();
  await v.flush();
  v.overlay().all("button").find((b) => b.textContent === "导入 JSON").click();
  await v.flush();
  const ta = v.overlay().querySelector('[data-pkey="import-json"]');
  assert.ok(ta, "导入弹层");
  ta.value = "{}";
  const preview = v.overlay().all("button").find((b) => b.textContent === "预览");
  preview.click();
  await v.flush();
  assert.ok(receipts.some((r) => r.action === "watch.import.preview" && typeof r.json === "string"), "preview 先行");
  assert.ok(v.overlay().textContent.includes("未知 1"), "校验摘要如实（unknown 1）");
  const confirm = v.overlay().all("button").find((b) => b.textContent === "确认导入");
  confirm.click();
  await v.flush();
  const conf = receipts.filter((r) => r.action === "watch.import.confirm")[0];
  assert.deepEqual(conf, { action: "watch.import.confirm", token: "tok-1", expectedRevision: 7 }, "confirm 带 token + CAS 修订");
  // 成功后弹层已收
  assert.equal(v.overlay().children.length, 0, "导入成功关闭弹层");
  // 导出
  btnByLabel(v.content(), "更多操作").click();
  await v.flush();
  v.overlay().all("button").find((b) => b.textContent === "导出").click();
  await v.flush();
  assert.ok(exported, "watch.export 已发");
  assert.deepEqual(v.window.zcode.__downloads, [{ name: "raxbox-market-watch.json", content: "{\"items\":[]}", mediaType: "application/json" }],
    "导出走 zcode.downloadFile");
});

/* ============================ [V4-C] 日历：本地筛选／诚实字段／书签与提前提醒／翻窗 ============================ */
test("[V4-C] calendar filters stay local, rows show honest fields, bookmark/reminder wire real actions, window shifts", { timeout: 10000 }, async () => {
  const receipts = [];
  const calCalls = [];
  const v = await boot({
    action: (input) => { receipts.push(input); return { ok: true, data: {} }; },
    calendar: (input) => {
      calCalls.push(Object.assign({}, input.params));
      return snap("calendar", calendarData());
    },
  });
  v.navButton("calendar").click();
  await v.flush();
  // 日期条（days 计数）＋点选当天＝纯本地过滤
  const dayBtn = v.content().querySelector("[data-cal-day]");
  assert.ok(dayBtn, "日期条按 days 渲染");
  const snapsBefore = v.snapshots().length;
  dayBtn.click();
  await v.flush();
  assert.equal(v.snapshots().length, snapsBefore, "点选日期不触发网络（本地筛选）");
  assert.ok(v.content().querySelector('[data-event-id="fomc:1"]'), "当天事件保留");
  // 事件行：timeVerified:false 标注、缺失值「—」、星级
  const row = v.content().querySelector('[data-event-id="fomc:1"]');
  assert.ok(row.text().includes("时刻为惯例"), "timeVerified:false →「时刻为惯例」");
  assert.ok(row.text().includes("—"), "缺失的实际值显示「—」，不伪造 0");
  assert.ok(row.text().includes("★★★★★"), "重要性星级");
  // 国家筛选（countries 派生）＋重要性（本地）
  v.content().querySelector('[data-cal-country="US"]').click();
  await v.flush();
  assert.ok(v.content().querySelector('[data-event-id="fomc:1"]'), "国家筛选命中");
  assert.equal(v.snapshots().length, snapsBefore, "国家筛选不触发网络");
  // 书签
  row.all("button").find((b) => b.getAttribute("data-tool") === "event-bookmark").click();
  await v.flush();
  assert.ok(receipts.some((r) => r.action === "calendar.bookmark" && r.eventId === "fomc:1" && r.on === true), "calendar.bookmark 动作");
  // 提前提醒：打开创建弹层（事件预填）
  row.all("button").find((b) => b.getAttribute("data-tool") === "event-bell").click();
  await v.flush();
  assert.ok(v.overlay().querySelector(".dialog"), "提醒 → 创建弹层");
  v.overlay().querySelectorAll("button").find((b) => b.getAttribute("aria-label") === "关闭").click();
  await v.flush();
  // 翻窗：fromMs/toMs 显式入参（跨度 ≤62 天）
  const before2 = calCalls.length;
  btnByLabel(v.content(), "下一窗 ›").click();
  await v.flush();
  assert.ok(calCalls.length > before2, "翻窗重拉日历");
  const shifted = calCalls[calCalls.length - 1];
  assert.ok(Number.isFinite(shifted.fromMs) && Number.isFinite(shifted.toMs) && shifted.toMs - shifted.fromMs === 7 * 86400000, "翻窗带显式窗口");
  const vis = v.actions().filter((a) => a.action === "view.visibility").pop();
  assert.ok(vis.calendar && vis.calendar.fromMs === shifted.fromMs, "窗口进采集需求（契约 §6）");
  // 覆盖范围如实
  assert.ok(v.htmlText().includes("覆盖范围仅内置央行日程"), "coverage.note → 央行日程标注");
});

/* ============================ [V4-R11] 临近事件 ≤30 分钟触发一次提前重拉 ============================ */
test("[V4-R11] an imminent nextEvent triggers exactly one calendar pre-pull via the page clock", { timeout: 15000 }, async () => {
  const cal = calendarData();
  cal.nextEvent = Object.assign({}, cal.events[0], { scheduledAt: Date.now() + 20 * 60 * 1000 });
  const v = await boot({ calendar: () => snap("calendar", cal) });
  v.navButton("calendar").click();
  await v.flush();
  const refreshes = () => v.actions().filter((a) => a.action === "refresh" && a.scope === "calendar").length;
  assert.equal(refreshes(), 0, "进入页面尚不重拉");
  const pulled = await v.until(() => refreshes() >= 1, 5000);
  assert.ok(pulled, "≤30 分钟的临近事件触发提前重拉（页面本地钟）");
  await v.flush();
  assert.equal(refreshes(), 1, "每个临近事件只触发一次");
});

/* ============================ [V4-D] 资讯合并（R06）：游标续页／去重／非顶部新消息条／流失败重试 ============================ */
test("[V4-D] news merges by cursor, dedupes by id, parks new items off-top, and retries a failed stream (R06)", { timeout: 20000 }, async () => {
  let firstScreen = 0;
  const v = await boot({
    news: (input) => {
      const p = input.params || {};
      if (p.cursors) {
        const st = { providerId: "eastmoney", items: [newsRow("n3")], cursor: null, hasMore: false, reset: false, error: null, timing: timing(), quality: quality() };
        return snap("news", { streams: [st], items: [newsRow("n3")], sources: [{ providerId: "eastmoney", available: true, reason: null }], search: null },
          { queryKey: "news|more" });
      }
      firstScreen += 1;
      const items = firstScreen === 1 ? [newsRow("n1"), newsRow("n2")] : [newsRow("n0"), newsRow("n1")];
      const errStream = firstScreen === 1 ? null
        : { providerId: "finnhub", items: [], cursor: null, hasMore: false, reset: false, error: { code: "network" }, timing: timing(), quality: quality() };
      const streams = [{ providerId: "eastmoney", items, cursor: "c1", hasMore: true, reset: false, error: null, timing: timing(), quality: quality() }];
      if (errStream) streams.push(errStream);
      return snap("news", { streams, items, sources: [{ providerId: "eastmoney", available: true, reason: null }], search: null },
        { queryKey: "news|first|" + firstScreen });
    },
  });
  v.navButton("news").click();
  await v.flush();
  assert.ok(v.content().querySelector('[data-news-id="n1"]'), "首屏渲染");
  // 加载更多：带 cursors 只续列出的源，合并去重后旧条目保留
  v.content().querySelector('[data-tool="news-more"]').click();
  await v.flush();
  assert.ok(v.content().querySelector('[data-news-id="n3"]'), "续页条目并入");
  assert.ok(v.content().querySelector('[data-news-id="n1"]'), "旧条目保留（合并不清空）");
  const moreCall = v.snapshots().filter((c) => c.section === "news").pop();
  assert.deepEqual(moreCall.params.cursors, { eastmoney: "c1" }, "加载更多只带列出的源游标");
  // 非顶部：新首屏条目进「查看 N 条新消息」，点击才插入
  v.content().querySelector(".page").scrollTop = 120;
  v.fireResource();
  await v.until(() => v.content().querySelector('[data-tool="news-pending"]'), 8000);
  const pendBtn = v.content().querySelector('[data-tool="news-pending"]');
  assert.ok(pendBtn, "非顶部时顶部出现新消息条（R06）");
  assert.ok(pendBtn.textContent.includes("1"), "新消息计数");
  assert.ok(!v.content().querySelector('[data-news-id="n0"]'), "未点击前不插入");
  pendBtn.click();
  await v.flush();
  assert.ok(v.content().querySelector('[data-news-id="n0"]'), "点击后插入");
  // 流失败：该流位置显示自己的 error.code 与重试，另一流不受影响
  const retry = v.content().querySelector('[data-tool="news-retry"]');
  assert.ok(retry, "失败流给重试入口");
  assert.ok(v.content().querySelector('[data-news-stream="finnhub"]').text().includes("网络异常"), "失败流显示自己的错误码");
  assert.ok(v.content().querySelector('[data-news-id="n1"]'), "失败不影响其它流展示");
  retry.click();
  await v.flush();
  const retryCall = v.snapshots().filter((c) => c.section === "news").pop();
  assert.deepEqual(retryCall.params.cursors, { finnhub: "" }, "重试＝空 cursor 重取该流首屏");
});

/* ============================ [V4-D2] 资讯页签／官方标记／R07 检索（回车、原因、离线范围） ============================ */
test("[V4-D2] news tabs filter locally, official badge shows, search needs Enter and reports honest scope (R07)", { timeout: 10000 }, async () => {
  const v = await boot({
    news: () => snap("news", {
      streams: [{ providerId: "eastmoney", items: [newsRow("n1"), newsRow("n2", { relevant: true }), newsRow("n3", { bookmarked: true, official: true })],
        cursor: null, hasMore: false, reset: false, error: null, timing: timing(), quality: quality() }],
      items: [newsRow("n1"), newsRow("n2", { relevant: true }), newsRow("n3", { bookmarked: true, official: true })],
      sources: [{ providerId: "eastmoney", available: true, reason: null }],
      search: null,
    }),
  });
  v.navButton("news").click();
  await v.flush();
  assert.ok(v.content().querySelector('[data-news-id="n3"]').text().includes("官方"), "official 官方机构标记");
  // 关注页签（relevant 本地过滤）
  v.content().querySelector('[data-news-tab="rel"]').click();
  await v.flush();
  assert.ok(v.content().querySelector('[data-news-id="n2"]'), "关注页签命中 relevant");
  assert.ok(!v.content().querySelector('[data-news-id="n1"]'), "非 relevant 不在关注页签");
  // 收藏页签
  v.content().querySelector('[data-news-tab="fav"]').click();
  await v.flush();
  assert.ok(v.content().querySelector('[data-news-id="n3"]'), "收藏页签");
  assert.ok(v.htmlText().includes("收藏 1 条"), "收藏页签的范围说明带条数（范围＝全部收藏，契约 §3.7）");
  // R07：检索 unavailable → reason + 离线查找（明确范围）
  const v2 = await boot({
    news: () => snap("news", { streams: [], items: [newsRow("n1"), newsRow("n2", { relevant: true })], sources: [], search: null }),
  });
  v2.navButton("news").click();
  await v2.flush();
  const sIn = v2.content().querySelector('[data-pkey="news-search"]');
  sIn.value = "标题 n1";
  sIn.fire("keydown", { key: "Enter" });
  await v2.flush();
  const snapCalls = v2.snapshots().filter((c) => c.section === "news" && c.params && c.params.search);
  assert.equal(snapCalls.length, 1, "回车才发检索");
  assert.equal(snapCalls[0].params.search.keyword, "标题 n1", "关键词照传");
  // 挂载 unavailable 形状
  const v3 = await boot({
    news: (input) => {
      const p = input.params || {};
      if (p.search) {
        return snap("news", { streams: [], items: [newsRow("n1")], sources: [],
          search: { status: "unavailable", reason: "credential", items: [], cursor: null, hasMore: false, sources: [], error: null, timing: null, quality: null } },
          { queryKey: "news|search" });
      }
      return snap("news", { streams: [], items: [newsRow("n1"), newsRow("n9")], sources: [], search: null });
    },
  });
  v3.navButton("news").click();
  await v3.flush();
  const sIn3 = v3.content().querySelector('[data-pkey="news-search"]');
  sIn3.value = "黄金";
  sIn3.fire("keydown", { key: "Enter" });
  await v3.flush();
  assert.ok(v3.htmlText().includes("检索源缺少凭据"), "unavailable 按 reason 说明（credential）");
  v3.content().querySelector('[data-tool="news-offline"]').click();
  await v3.flush();
  assert.ok(v3.content().querySelector('[data-news-id="n9"]'), "离线查找命中已加载内容");
  assert.ok(v3.htmlText().includes("仅在上面标注的范围内匹配"), "离线查找明确标注范围（R07）");
});

/* ============================ [V4-G] 拖拽排序：CAS 提交／冲突不写本地序／非手动序禁用 ============================ */
test("[V4-G] drag reorder commits via CAS, a conflict never writes local order, and non-manual sort disables drag", { timeout: 10000 }, async () => {
  const receipts = [];
  let conflict = false;
  const v = await boot({
    action: (input) => {
      receipts.push(input);
      if (input.action === "watch.reorder" && conflict) return { ok: false, error: { code: "conflict" }, revision: 8 };
      return { ok: true, data: {} };
    },
  });
  v.navButton("watch").click();
  await v.flush();
  btnByLabel(v.content(), "更多操作").click();
  await v.flush();
  v.overlay().all("button").find((b) => b.textContent === "管理").click();
  await v.flush();
  const rows = v.rows();
  const ra = rows[0], rb = rows[1];
  ra.rect = { left: 0, top: 0, width: 340, height: 43 };
  rb.rect = { left: 0, top: 43, width: 340, height: 43 };
  assert.equal(ra.getAttribute("draggable"), "true", "手动排序下可拖拽");
  ra.fire("dragstart", { target: ra, dataTransfer: { effectAllowed: null, setData() {} } });
  rb.fire("dragover", { target: rb, clientY: 50, preventDefault() {} });
  assert.ok(rb.classList.contains("drop-mark"), "拖拽悬停带插入位指示");
  rb.fire("drop", { target: rb, clientY: 70, preventDefault() {} });   // 落点过中线 → 插到目标之后
  await v.flush();
  const reorder = receipts.find((r) => r.action === "watch.reorder");
  assert.ok(reorder, "放手后 watch.reorder 提交");
  assert.deepEqual(reorder.order, [B, A], "拖到目标下半部 → 插入其后");
  assert.equal(reorder.expectedRevision, 7, "expectedRevision = 快照 revision（CAS）");
  // 冲突：不写本地顺序，提示并重读
  conflict = true;
  ra.fire("dragstart", { target: ra, dataTransfer: { setData() {} } });
  rb.fire("drop", { target: rb, clientY: 70, preventDefault() {} });
  await v.flush();
  assert.ok(v.toast().textContent.includes("自选已在别处变更") || v.toast().textContent.includes("排序有变化"), "冲突提示");
  const firstInDom = v.rows()[0].getAttribute("data-instrument-id");
  assert.equal(firstInDom, A, "冲突不写本地顺序（等快照重读）");
  assert.equal(receipts.filter((r) => r.action === "watch.reorder").length, 2, "冲突后不自动重试");
  // 非手动排序：拖拽禁用并说明
  const v2 = await boot({});
  v2.navButton("watch").click();
  await v2.flush();
  btnByLabel(v2.content(), "更多操作").click();
  await v2.flush();
  v2.overlay().all("button").find((b) => b.textContent === "管理").click();
  await v2.flush();
  btnByLabel(v2.content(), "更多操作").click();
  await v2.flush();
  v2.overlay().all("button").find((b) => b.textContent === "按涨跌幅排序").click();
  await v2.flush();
  const row2 = v2.rows()[0];
  assert.equal(row2.getAttribute("draggable"), "false", "排序态（非 manual）拖拽禁用");
  assert.ok(row2.title.includes("手动排序"), "禁用带说明");
});

/* ============================ [V4-G2] 热力中性档／高频上限／分组改名删除确认／导入令牌过期 ============================ */
test("[V4-G2] heatmap stays neutral for stale rows, high-freq caps at max, groups rename/delete confirm, import token expiry", { timeout: 10000 }, async () => {
  const receipts = [];
  const v = await boot({
    action: (input) => { receipts.push(input); return { ok: true, data: {} }; },
    market: () => snap("market", marketData([
      row(A, "XAUUSD", "现货黄金", 2391.5, 0.42),
      row(B, "USDJPY", "美元/日元", 151.2, -0.31, { quality: quality({ freshness: "stale", warnings: ["last-good"] }) }),
    ])),
    settings: () => snap("settings", settingsData({
      providers: settingsData().providers,
    }).config ? settingsData() : settingsData()),
  });
  // 热力：stale 行中性不染色
  const modeBtn = btnByLabel(v.content(), "热力图");
  modeBtn.click();
  await v.flush();
  const cells = v.content().querySelectorAll(".heat");
  assert.ok(cells[0].classList.contains("up"), "live 行照常染色");
  assert.ok(cells[1].classList.contains("neutral"), "stale 行中性不染色（G）");
  assert.ok(v.htmlText().includes("过期或不可用显示中性"), "分档图例说明");
  // 高频钉选：settings 报 12/12 → 行内钉选按钮禁用并说明
  const v2 = await boot({
    action: (input) => { receipts.push(input); return { ok: true, data: {} }; },
    settings: () => {
      const sd = settingsData();
      sd.watchlist = { count: 2, max: 200, highFreq: 12, highFreqMax: 12, groups: 1, groupsMax: 24, revision: 7 };
      return snap("settings", sd);
    },
  });
  v2.navButton("watch").click();
  await v2.flush();
  btnByLabel(v2.content(), "更多操作").click();
  await v2.flush();
  v2.overlay().all("button").find((b) => b.textContent === "管理").click();
  await v2.flush();
  const hfBtn = v2.rows()[0].all("button").find((b) => (b.getAttribute("aria-label") || "").indexOf("高频") >= 0);
  const hfDisabled = v2.rows()[1].all("button").find((b) => (b.getAttribute("aria-label") || "").indexOf("高频") >= 0);
  assert.ok(hfDisabled && hfDisabled.disabled, "高频满 12 → 未钉行的钉选禁用");
  assert.ok(hfDisabled.getAttribute("aria-label").includes("12"), "禁用带上限说明");
  assert.ok(hfBtn, "行内钉选入口在");
  // 分组改名/删除确认（已在管理态；先选中组 = metals，工具条才出改名/删除）
  const metalChip = v2.content().all("button").find((b) => b.textContent === "贵金属");
  metalChip.click();
  await v2.flush();
  const rn = btnByLabel(v2.content(), "重命名");
  assert.ok(rn, "当前组工具条给重命名");
  rn.click();
  await v2.flush();
  const nameIn = v2.overlay().querySelector('[data-pkey="group-name"]');
  nameIn.value = "避险";
  v2.overlay().all("button").find((b) => b.textContent === "已重命名").click();
  await v2.flush();
  assert.ok(receipts.some((r) => r.action === "watch.group.rename" && r.groupId === "metals" && r.name === "避险"), "watch.group.rename 动作");
  btnByLabel(v2.content(), "删除分组").click();
  await v2.flush();
  assert.ok(v2.overlay().textContent.includes("删除分组"), "删除确认弹层");
  v2.overlay().all("button").find((b) => b.textContent === "删除").click();
  await v2.flush();
  assert.ok(receipts.some((r) => r.action === "watch.group.delete" && r.groupId === "metals"), "确认后才发 watch.group.delete");
  // 导入令牌过期：提示重新预览，确认按钮禁用
  const v3 = await boot({
    action: (input) => {
      receipts.push(input);
      if (input.action === "watch.import.preview") return { ok: true, data: { token: "tok-1", summary: { items: 1, highFreq: 0, groups: 0, unknownIds: [], rejected: [] } } };
      if (input.action === "watch.import.confirm") return { ok: false, error: { code: "invalid-input", detail: "token-expired" } };
      return { ok: true, data: {} };
    },
  });
  v3.navButton("watch").click();
  await v3.flush();
  btnByLabel(v3.content(), "更多操作").click();
  await v3.flush();
  v3.overlay().all("button").find((b) => b.textContent === "导入 JSON").click();
  await v3.flush();
  const ta3 = v3.overlay().querySelector('[data-pkey="import-json"]');
  ta3.value = "{}";
  v3.overlay().all("button").find((b) => b.textContent === "预览").click();
  await v3.flush();
  const conf3 = v3.overlay().all("button").find((b) => b.textContent === "确认导入");
  conf3.click();
  await v3.flush();
  assert.ok(v3.toast().textContent.includes("重新预览"), "token-expired → 提示重新预览");
  assert.equal(conf3.disabled, true, "过期后确认禁用");
});

/* ============================ [V4-F] 宏观收益率曲线：折线与点／上期对照／缺值断开／手动刷新 ============================ */
test("[V4-F] the UST yield curve draws points with the previous overlay, gaps missing tenors, and refreshes via scope macro", { timeout: 10000 }, async () => {
  const receipts = [];
  const tenors = ["1M", "2M", "3M", "6M", "1Y", "2Y", "3Y", "5Y", "7Y", "10Y", "20Y", "30Y"];
  const curveData = {
    observationDate: "2026-12-08", sameDate: false, unit: "%",
    points: tenors.map((tn, i) => ({ tenor: tn, months: i + 1, value: i === 4 ? null : +(4.0 + i * 0.02).toFixed(3), date: i === 4 ? null : "2026-12-08", instrumentId: "macro:US:x" + i })),
    previousDate: "2026-12-05",
    previousPoints: tenors.map((tn, i) => ({ tenor: tn, value: +(3.98 + i * 0.02).toFixed(3) })),
  };
  const v = await boot({
    action: (input) => { receipts.push(input); return { ok: true, data: {} }; },
    market: () => snap("market", marketData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42), row(B, "USDJPY", "美元/日元", 151.2, -0.31)],
      { categories: [{ id: "all", count: 2, quotable: 2 }, { id: "macro", count: 1, quotable: 1 }] })),
    macro: () => snap("macro", { curve: { data: curveData, error: null, source: { providerId: "ustreasury", fallbackFrom: [] }, timing: timing(), quality: quality() } }),
  });
  v.navButton("market").click();
  await v.flush();
  // 宏观芯片 → 曲线入口
  const macroChip = v.content().all("button").find((b) => b.textContent.indexOf("宏观") >= 0 && b.closest(".chips"));
  assert.ok(macroChip, "分类芯片有宏观");
  macroChip.click();
  await v.flush();
  const entry = v.content().querySelector('[data-tool="curve"]');
  assert.ok(entry, "宏观芯片下给曲线入口");
  entry.click();
  await v.flush();
  assert.ok(v.htmlText().includes("美债收益率曲线"), "曲线视图标题");
  const cvEl = v.content().querySelector("canvas.chart");
  assert.ok(cvEl, "曲线画布");
  assert.ok(cvEl.ctxOps.some((o) => o[0] === "arc"), "12 个期限的数据点");
  assert.ok(cvEl.ctxOps.some((o) => o[0] === "setLineDash" && Array.isArray(o[1]) && o[1][0] === 4), "上一期对照线（虚线）");
  assert.ok(v.htmlText().includes("上一期 · 2026-12-05"), "previousDate 标注");
  assert.ok(v.htmlText().includes("各期限展示各自最近可得观测日"), "sameDate:false 说明");
  // 缺值期限：表格如实「—」，断开不插值
  const gapRow = v.content().querySelector('[data-curve-tenor="1Y"]');
  assert.ok(gapRow && gapRow.text().includes("—"), "缺值期限如实「—」");
  // 手动刷新走 refresh {scope:"macro"}
  v.content().querySelector('[data-tool="curve-refresh"]').click();
  await v.flush();
  assert.ok(receipts.some((r) => r.action === "refresh" && r.scope === "macro"), "手动刷新 scope=macro");
  // 返回市场
  v.content().querySelector('[data-tool="curve-back"]').click();
  await v.flush();
  assert.ok(v.content().querySelector(".asset-row"), "返回列表");
});

/* ============================ [V4-I] 设置收口：损坏提示／自定义资产移除／optional 凭据输入；诊断探测冷却与 rate_limit ============================ */
test("[V4-I] settings shows corrupt note, custom instruments and optional credentials; diagnostics probe cooldown and rate_limit", { timeout: 10000 }, async () => {
  const receipts = [];
  let probeReply = { ok: true, data: {} };
  const v = await boot({
    action: (input) => {
      receipts.push(input);
      if (input.action === "probe") return probeReply;
      return { ok: true, data: {} };
    },
    settings: () => {
      const sd = settingsData();
      sd.corrupt = true;
      sd.providers = [
        Object.assign({}, settingsData().providers[0]),
        Object.assign({}, settingsData().providers[1]),
        { id: "coingecko", name: { zh: "CoinGecko", en: "CoinGecko" }, admission: "APPROVED", enabled: false, defaultEnabled: true,
          needsCredential: false, credentialMode: "optional", credentialSet: false, consentRecorded: false, registered: false,
          gateReason: "consent", capabilities: ["quote.latest"], attribution: "CoinGecko", rights: "maintainer-decision" },
      ];
      sd.customInstruments = [{ id: "online:candidate:XAU3", name: { zh: "在线金三", en: "x" }, providerIds: ["tickflow"] }];
      return snap("settings", sd);
    },
    diagnostics: () => {
      const dd = diagData();
      dd.counts = { snapshotsServed: 96 };
      dd.health.providers[0].circuit = { state: "open", openUntil: T0 + 60000, halfOpenProbe: false };
      return snap("diagnostics", dd);
    },
  });
  v.toolButton("settings").click();
  await v.flush();
  assert.ok(v.htmlText().includes("配置文件损坏，已按默认设置运行"), "corrupt:true 提示");
  const optRow = v.content().querySelector('[data-pkey="cred:coingecko"]');
  assert.ok(optRow, "credentialMode=optional 的源也给只写输入框（I）");
  assert.ok(v.htmlText().includes("未记录同意"), "consentRecorded 说明");
  const rm = v.content().querySelector('[data-custom-id="online:candidate:XAU3"]');
  assert.ok(rm, "自定义资产列表在");
  rm.click();
  await v.flush();
  assert.ok(receipts.some((r) => r.action === "instrument.custom.remove" && r.id === "online:candidate:XAU3"), "instrument.custom.remove 动作");
  // 诊断：熔断 openUntil、counts 逐行、探测冷却与 rate_limit
  v.toolButton("settings").click();
  await v.flush();
  btnByLabel(v.content(), "运行诊断 ›").click();
  await v.flush();
  const untilD = new Date(T0 + 60000);
  const untilHm = String(untilD.getHours()).padStart(2, "0") + ":" + String(untilD.getMinutes()).padStart(2, "0");
  assert.ok(v.htmlText().includes("至 " + untilHm), "熔断 openUntil 显示（按本地时刻 HH:mm）：" + untilHm);
  assert.ok(v.htmlText().includes("计数 · snapshotsServed"), "counts 逐行显示");
  const probeBtn = v.content().all("button").find((b) => b.textContent === "测试报价");
  assert.ok(probeBtn && !probeBtn.disabled, "探测初始可用");
  probeReply = { ok: false, error: { code: "rate_limit" } };
  probeBtn.click();
  await v.flush();
  assert.ok(v.toast().textContent.includes("已限流"), "rate_limit 回执如实显示");
  assert.ok(probeBtn.disabled, "冷却中按钮禁用");
  assert.match(probeBtn.textContent, /冷却 \d+s/, "冷却倒计时标注");
  probeBtn.click();
  await v.flush();
  const probes = receipts.filter((r) => r.action === "probe");
  assert.equal(probes.length, 1, "冷却中重复点击不再发送");
});

/* ============================ [V4-J] 可访问性与词典：zh/en 键齐、reduced-motion、Esc、新页英文可渲染 ============================ */
test("[V4-J] dictionary keys are parity-complete, reduced motion is ignored (global rule), and secondary pages render in English", { timeout: 10000 }, async () => {
  const src = fs.readFileSync(SRC, "utf8");
  const zhBody = src.match(/zh: \{([\s\S]*?)\n        \},\n        en: \{/)[1];
  const enBody = src.match(/en: \{([\s\S]*?)\n        \}\n      \};/)[1];
  const keysOf = (body) => {
    // 只清「冒号后」的字符串值（prose 里的「word:」会冒充键）；键位不受影响
    const cleaned = body.replace(/(:\s*)"[^"\n]*\s[^"\n]*"/g, '$1""');
    const out = [];
    const re = /(^|[\s{,\n])(?:"([^"]+)"|([A-Za-z_][\w-]*)):/g;
    let m;
    while ((m = re.exec(cleaned)) !== null) out.push(m[2] !== undefined ? m[2] : m[3]);
    return out.filter((k) => k !== "zh" && k !== "en");
  };
  const zhKeys = new Set(keysOf(zhBody));
  const enKeys = new Set(keysOf(enBody));
  const onlyZh = [...zhKeys].filter((k) => !enKeys.has(k));
  const onlyEn = [...enKeys].filter((k) => !zhKeys.has(k));
  assert.deepEqual(onlyZh, [], "zh 独有的键必须补 en：" + onlyZh.join(","));
  assert.deepEqual(onlyEn, [], "en 独有的键必须补 zh：" + onlyEn.join(","));
  // prefers-reduced-motion
  assert.ok(!/prefers-reduced-motion/.test(src), "全局规则（站长 2026-12-18 裁定）：市场视图不设减少动效降级（J）");
  // 新三页英文可渲染（无裸 key 泄漏；meta.locale 随快照走）
  const enMeta = { locale: "en-US" };
  const v = await boot({
    calendar: () => snap("calendar", calendarData(), { meta: enMeta }),
    news: () => snap("news", { streams: [], items: [newsRow("n1")], sources: [], search: null }, { meta: enMeta }),
    alerts: () => snap("alerts", alertsData(), { meta: enMeta }),
  }, { locale: "en-US" });
  v.navButton("calendar").click();
  await v.flush();
  assert.ok(v.htmlText().includes("Economic calendar"), "日历英文");
  v.navButton("news").click();
  await v.flush();
  assert.ok(v.htmlText().includes("News"), "资讯英文");
  assert.ok(!/calTitle|newsTitle|alertsTitle/.test(v.htmlText()), "无裸字典键泄漏");
  v.navButton("alerts").click();
  await v.flush();
  assert.ok(v.htmlText().includes("Armed"), "预警状态英文");
  // Esc 关浮层（契约 §7：键盘可达）
  const v2 = await boot();
  v2.doc.fire("keydown", v2.doc.body, { key: "k", metaKey: true, preventDefault() {} });
  await v2.flush();
  assert.ok(v2.overlay().querySelector(".dialog"), "搜索弹层已开");
  v2.doc.fire("keydown", v2.doc.body, { key: "Escape" });
  assert.equal(v2.overlay().children.length, 0, "Esc 关闭弹层");
});

/* ============================ [V4-VIS2] 可见性上报带日历窗口与资讯标记（契约 §6） ============================ */
test("[V4-VIS2] visibility reports carry the calendar window on window shift and the news flag on the news page", { timeout: 10000 }, async () => {
  const v = await boot({ calendar: () => snap("calendar", calendarData()) });
  v.navButton("news").click();
  await v.flush();
  let vis = v.actions().filter((a) => a.action === "view.visibility").pop();
  assert.equal(vis.news, true, "资讯页上报 news 标记");
  v.navButton("calendar").click();
  await v.flush();
  vis = v.actions().filter((a) => a.action === "view.visibility").pop();
  assert.equal(vis.calendar, undefined, "缺省窗口不显式上报（挂载按今天起 7 天）");
  btnByLabel(v.content(), "下一窗 ›").click();
  await v.flush();
  vis = v.actions().filter((a) => a.action === "view.visibility").pop();
  assert.ok(vis.calendar && Number.isFinite(vis.calendar.fromMs) && Number.isFinite(vis.calendar.toMs), "翻窗后窗口进上报");
});

/* ============================ [V4-B5] 图级保底：chart.error + stale 序列照画并带警示（R03 图版本） ============================ */
test("[V4-B5] a chart-level error keeps the stale series on canvas with a visible warning", { timeout: 10000 }, async () => {
  const chart = detailData(A, "intraday").chart;
  chart.error = { code: "network" };
  chart.data = { stale: true };
  chart.quality = quality({ freshness: "stale", warnings: ["last-good"] });
  const v = await boot({
    detail: () => snap("detail", detailData(A, "intraday", { chart }), { quality: quality() }),
  });
  rowNode(v, A).click();
  await v.flush();
  assert.ok(v.content().querySelector("canvas.chart"), "过期序列照画（chart.data 只是个 {stale:true} 标记）");
  assert.ok(v.htmlText().includes("过期数据 · 保底显示"), "图例带过期警示");
  assert.ok(v.content().querySelector(".chart-legend").text().includes("过期"), "警示在图例区可见（B5）");
});

/* ============================ 第三批（主代理复核两份独立审计后的修正，逐项回归） ============================
 * 来源：视图 × 契约审计（D-1…D-10）与视图测试削弱审计（R05 夹具空转等）。每条先红后绿或经变异自证。 */

/* ---------- R05 最新意图：换了类目 / 窗口之后，旧意图的迟到回包不盖在新选择下面 ---------- */
test("[V4-R05b] a late reply for a previous category or calendar window never lands under the new selection; the old rows are withdrawn at once", { timeout: 30000 }, async () => {
  const q = [];
  const both = [row(A, "XAUUSD", "现货黄金", 2391.5, 0.42), row(B, "USDJPY", "美元/日元", 151.2, -0.31)];
  const v = await boot({
    market: (input) => {
      const reply = snap("market", marketData(input.params.category === "fx" ? [both[1]] : both), { queryKey: "market|" + input.params.category });
      const p = deferred();
      q.push({ p, reply, category: input.params.category });
      return p.then(() => reply);
    },
  });
  q[0].p.resolve();
  await v.flush();
  const ids = () => v.rows().map((r) => r.getAttribute("data-instrument-id"));
  assert.deepEqual(ids(), [A, B], "首帧：两行");
  v.fireResource();                                   // 合并重拉（仍是「全部」，在途）
  assert.ok(await v.until(() => q.length === 2, 6000), "在途补一拉已发出");
  const chipFx = v.content().querySelector(".chips").all("button")[2];
  chipFx.click();                                     // 切到「外汇」：新意图的请求发出
  await v.flush();
  assert.equal(q.length, 3, "新意图的请求已发出");
  assert.equal(q[2].category, "fx");
  assert.deepEqual(ids(), [], "切换后旧类目的行立即撤下（不拿旧行充数）");
  assert.ok(v.content().querySelector(".rows").text().includes("加载中"), "回包到达前是加载态，不是「没有匹配资产」");
  q[2].p.resolve();                                   // 新意图的回包先到
  await v.flush();
  assert.deepEqual(ids(), [B], "「外汇」类目渲染");
  q[1].p.resolve();                                   // 「全部」的回包迟到：另一个 key，seq 守卫管不到它
  await v.flush();
  assert.deepEqual(ids(), [B], "旧类目的迟到回包被丢弃，不盖在「外汇」下面（契约 §7.1 最新意图）");
  assert.ok(!v.row(A), "旧类目独有的行没有回来");
  v.content().querySelector(".chips").all("button")[0].click();   // 切回「全部」：被丢弃的帧没有进缓存，必须重新请求
  await v.flush();
  assert.equal(q.length, 4, "切回旧类目：重新请求（迟到的旧帧没被当成缓存）");
  q[3].p.resolve();
  await v.flush();
  assert.deepEqual(ids(), [A, B], "切回后照常渲染");

  // 日历窗口同理：翻窗后旧窗口的迟到回包不盖掉当前窗口
  const cq = [];
  const v2 = await boot({
    calendar: (input) => {
      const shifted = input.params.fromMs !== undefined;
      const reply = snap("calendar", shifted ? Object.assign(calendarData(), { events: [] }) : calendarData(), { queryKey: "calendar|" + (shifted ? "w" : "today") });
      const p = deferred();
      cq.push({ p, reply, shifted });
      return p.then(() => reply);
    },
  });
  v2.navButton("calendar").click();
  await v2.flush();
  cq[0].p.resolve();
  await v2.flush();
  const fomc = () => v2.htmlText().includes("美联储 FOMC 利率决议");
  assert.ok(fomc(), "今天窗口的事件");
  v2.fireResource();                                  // 今天窗口的重拉在途
  assert.ok(await v2.until(() => cq.length === 2, 6000), "重拉已发出");
  btnByLabel(v2.content(), "下一窗 ›").click();       // 翻窗
  await v2.flush();
  assert.equal(cq.length, 3);
  assert.ok(!fomc(), "翻窗后旧窗口的事件立即撤下");
  cq[2].p.resolve();                                  // 新窗口（空）先到
  await v2.flush();
  assert.ok(!fomc() && !v2.htmlText().includes("加载中"), "新窗口渲染（无事件）");
  cq[1].p.resolve();                                  // 旧窗口（含 FOMC）迟到
  await v2.flush();
  assert.ok(!fomc(), "旧窗口的迟到回包被丢弃，不盖掉当前窗口");
});

/* ---------- 桥调用失败：按错误帧入仓库 ---------- */
test("[V4-BRIDGE] a failing bridge call shows an error state (not an empty match, not endless loading) and a later frame recovers", { timeout: 20000 }, async () => {
  let fail = true;
  const v = await boot({
    market: () => (fail ? Promise.reject(new Error("bridge down")) : snap("market", marketData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42)]))),
    settings: () => (fail ? Promise.reject(new Error("bridge down")) : snap("settings", settingsData())),
  });
  assert.ok(v.content().querySelector(".rows").text().includes("与行情扩展通信失败"), "列表区显示桥失败原因");
  assert.ok(!v.htmlText().includes("没有匹配资产"), "不冒充「没有匹配资产」");
  v.toolButton("settings").click();
  await v.flush();
  assert.ok(v.content().text().includes("与行情扩展通信失败"), "设置页显示同一原因");
  assert.ok(!v.content().text().includes("加载中"), "不是永远的「加载中…」");
  fail = false;
  v.fireResource();
  assert.ok(await v.until(() => v.row(A) !== null || v.snapshots().filter((c) => c.section === "settings").length >= 2, 6000), "桥恢复后照常重拉");
  v.navButton("market").click();
  assert.ok(await v.until(() => v.row(A) !== null, 6000), "列表恢复");
});

/* ---------- 错误码 → 可读文案（含挂载的连字符码 invalid-input）；未知码原文透出 ---------- */
test("[V4-ERRTEXT] error codes map to distinct readable text; unknown codes pass through raw", { timeout: 20000 }, async () => {
  const cases = [["quota", "数据源额度不足"], ["load_failed", "行情引擎加载失败"], ["auth", "凭据无效或已过期"],
    ["invalid-input", "请求参数无效"], ["network", "网络异常"], ["no_owner", "引擎未就绪"], ["disabled", "行情模块未启用"],
    ["unconfigured", "凭据未配置"]];
  for (const [code, text] of cases) {
    const v = await boot({ market: () => snap("market", null, { ok: false, error: { code } }) });
    const rowsTxt = v.content().querySelector(".rows").text();
    assert.ok(rowsTxt.includes(text), code + " → " + text + "；实际：" + rowsTxt);
  }
  const v2 = await boot({ market: () => snap("market", null, { ok: false, error: { code: "some_new_code" } }) });
  assert.ok(v2.content().querySelector(".rows").text().includes("some_new_code"), "未知码按原文透出，不吞不猜");
  // unconfigured 是引擎登记的码（需要凭据的能力没拿到凭据）：契约错误码表曾漏掉、视图没有措辞，资讯页的来源行原样显示英文码（S7 实机 ⑱）
  const v3 = await boot({ news: () => snap("news", { streams: [{ providerId: "finnhub", items: [], cursor: null, hasMore: false, reset: false,
    error: { code: "unconfigured", detail: "credential" }, timing: null, quality: quality({ status: "unavailable", freshness: "unknown" }) }],
    items: [newsRow("n1")], sources: [{ providerId: "finnhub", available: false, reason: "credential" }], search: null }) });
  v3.navButton("news").click();
  await v3.flush();
  const line = v3.content().querySelector("[data-news-stream]");
  assert.ok(line, "前提：失败的资讯流有自己的来源行");
  assert.ok(/ · 凭据未配置/.test(line.text()) && !line.text().includes("unconfigured"), "来源行用中文措辞，不露英文码：" + line.text());
  const v4 = await boot({ news: () => snap("news", { streams: [{ providerId: "finnhub", items: [], cursor: null, hasMore: false, reset: false,
    error: { code: "unconfigured", detail: "credential" }, timing: null, quality: quality({ status: "unavailable", freshness: "unknown" }) }],
    items: [newsRow("n1")], sources: [], search: null }) }, { locale: "en-US" });
  v4.navButton("news").click();
  await v4.flush();
  const lineEn = v4.content().querySelector("[data-news-stream]");
  assert.ok(lineEn && / · Credential not set/.test(lineEn.text()) && !lineEn.text().includes("unconfigured"), "英文同样有措辞：" + (lineEn && lineEn.text()));
});

/* ---------- 迷你趋势：被 skipped 的一批紧接着请求；失败的在节流窗口内不再请求 ---------- */
test("[V4-SPARKS2] sparks: the ids a mount skipped are requested right after the first reply; a failed id is held for the throttle window", { timeout: 15000 }, async () => {
  const ids = Array.from({ length: 16 }, (_, i) => "commodity:spot:S" + i);
  const rows = ids.map((id, i) => row(id, "S" + i, "品种" + i, 100 + i, 0.1));
  const calls = [];
  const sparkOf = (id) => ({ instrumentId: id, state: "ok", spark: { points: linePoints(6, 100), source: null, timing: timing(), quality: quality(), error: null } });
  const v = await boot({
    market: () => snap("market", marketData(rows)),
    sparks: (input) => {
      calls.push(input.params.instrumentIds.slice());
      // 与挂载同口径：单次最多取 8 个、其余回 skipped；S3 这次取数失败
      return snap("sparks", { items: input.params.instrumentIds.map((id, i) => (i >= 8 ? { instrumentId: id, state: "skipped", spark: null }
        : id === "commodity:spot:S3" ? { instrumentId: id, state: "error", spark: null } : sparkOf(id))) });
    },
  });
  assert.ok(await v.until(() => calls.length >= 2, 4000), "紧跟着发了第二批（实际 " + calls.length + " 批）");
  await v.flush();
  assert.equal(calls.length, 2, "两批：第一批 16 个，第二批是没排上的 8 个");
  assert.deepEqual(calls[0], ids, "第一批：可见行里还没有迷你趋势的 16 个");
  assert.deepEqual(calls[1], ids.slice(8), "第二批紧接着请求被 skipped 的 8 个（契约 §3.4：不等下一次列表帧）");
  // 列表刷新后：已取到的不再请求、失败的 S3 在节流窗口内也不请求
  const before = v.snapshots().filter((c) => c.section === "market").length;
  v.fireResource();
  assert.ok(await v.until(() => v.snapshots().filter((c) => c.section === "market").length > before, 6000), "列表刷新到达");
  await v.flush();
  assert.equal(calls.length, 2, "刷新后没有多余的迷你趋势请求（成功的不重取、失败的在节流窗口内不重试）");
});

/* ---------- 收藏页签：范围＝全部收藏（data.bookmarks 的链接行） ---------- */
test("[V4-BOOKMARKS] the saved tab lists every bookmark: loaded items in full, the rest as link rows that open only safeUrl", { timeout: 10000 }, async () => {
  const receipts = [];
  const fr = "https://www.federalreserve.gov/newsevents/pressreleases/x.htm";
  const v = await boot({
    news: () => snap("news", {
      streams: [{ providerId: "eastmoney", items: [newsRow("n3", { bookmarked: true })], cursor: null, hasMore: false, reset: false, error: null, timing: timing(), quality: quality() }],
      items: [newsRow("n1"), newsRow("n3", { bookmarked: true })],
      sources: [{ providerId: "eastmoney", available: true, reason: null }], search: null,
      bookmarks: [
        { id: "b9", providerId: "fednews", url: fr, safeUrl: fr, at: T0 - 5 * MIN },
        { id: "b10", providerId: "eastmoney", url: "http://example.com/not-whitelisted", safeUrl: null, at: T0 - 9 * MIN },
        { id: "b11", providerId: "eastmoney", url: null, safeUrl: null, at: T0 - 12 * MIN },
      ],
    }),
    action: (input) => { receipts.push(input); return { ok: true, data: {} }; },
  });
  v.navButton("news").click();
  await v.flush();
  v.content().querySelector('[data-news-tab="fav"]').click();
  await v.flush();
  const art = (id) => v.content().querySelector('[data-news-id="' + id + '"]');
  assert.ok(art("n3"), "已加载的收藏条目整行显示");
  assert.ok(art("b9") && art("b10") && art("b11"), "不在各流里的 3 个书签也出现在收藏页签（范围＝全部收藏）");
  assert.ok(v.htmlText().includes("收藏 4 条"), "范围说明带条数");
  const linkOf = (id) => art(id).all("button").find((b) => b.getAttribute("data-tool") === "news-link");
  assert.ok(linkOf("b9"), "白名单链接给「原文」按钮");
  assert.equal(linkOf("b10"), undefined, "没有 safeUrl 的书签不出链接按钮");
  assert.ok(art("b10").text().includes("链接不可点"), "非白名单链接只出文字");
  assert.equal(art("b11").all("h3")[0].textContent, "已收藏条目（无链接）", "无链接的书签如实标注（不编造标题）");
  assert.ok(art("b9").all("h3")[0].textContent.includes("federalreserve.gov"), "链接行的标题位给链接本身（正文未加载，不编造标题）");
  linkOf("b9").click();
  assert.deepEqual(v.window.zcode.__externals, [{ href: fr }], "链接只经 openExternal 打开 safeUrl");
  art("b9").all("button").find((b) => b.getAttribute("aria-label") === "取消收藏").click();
  await v.flush();
  assert.deepEqual(receipts.find((r) => r.action === "news.bookmark"), { action: "news.bookmark", id: "b9", providerId: "fednews", url: fr, on: false }, "链接行可取消收藏");
});

/* ---------- 资讯 reset:true：该流整体替换；reset:false：合并 ---------- */
test("[V4-D-RESET] news reset:true replaces that stream's list with a note; reset:false merges and keeps earlier items", { timeout: 20000 }, async () => {
  let n = 0;
  const v = await boot({
    news: () => snap("news", {
      streams: [{ providerId: "eastmoney", items: [newsRow("old" + n)], cursor: null, hasMore: false, reset: n === 1, error: null, timing: timing(), quality: quality() }],
      items: n === 2 ? [newsRow("old1"), newsRow("old2")] : [newsRow("old" + n)],
      sources: [{ providerId: "eastmoney", available: true, reason: null }], search: null,
    }),
  });
  v.navButton("news").click();
  await v.flush();
  const has = (id) => v.content().querySelector('[data-news-id="' + id + '"]') !== null;
  assert.ok(has("old0"), "首帧条目");
  n = 1;
  v.fireResource();
  assert.ok(await v.until(() => has("old1"), 6000), "reset 帧到达");
  assert.ok(!has("old0"), "reset:true：该流旧条目整体替换，不残留");
  assert.ok(v.htmlText().includes("游标已失效"), "重置提示如实说明该流已重载首屏");
  n = 2;
  v.fireResource();
  assert.ok(await v.until(() => has("old2"), 6000), "reset:false 帧到达");
  assert.ok(has("old1") && has("old2") && !has("old0"), "reset:false：新条目并入、已加载的保留、被重置掉的不回来");
});

/* ---------- 预警表单：冷却留空＝跟随当前默认（不落键） ---------- */
test("[V4-ALERT-CD] the alert form leaves cooldown blank by default and sends cooldownMin only when the user fills it", { timeout: 15000 }, async () => {
  const receipts = [];
  const alerts = alertsData();
  alerts.settings.defaultCooldownMin = 45;
  const v = await boot({
    alerts: () => snap("alerts", alerts),
    action: (input) => { receipts.push(input); return { ok: true, data: {} }; },
  });
  v.navButton("alerts").click();                      // 先让 alerts 分节进仓库：默认冷却取自它（45）
  await v.flush();
  v.navButton("market").click();
  await v.flush();
  rowNode(v, A).fire("contextmenu", { target: rowNode(v, A), preventDefault() {} });
  await v.flush();
  btnByLabel(v.overlay(), "创建预警").click();
  await v.flush();
  const CD_LABEL = "冷却（分钟，留空＝跟随默认）";
  let cd = v.overlay().all("input").find((i) => i.getAttribute("aria-label") === CD_LABEL);
  const create = () => v.overlay().all("button").find((b) => b.textContent === "创建规则");
  assert.ok(cd, "冷却输入框在");
  assert.equal(cd.value, "", "缺省留空（不把当前默认写死进规则）");
  assert.equal(cd.getAttribute("placeholder"), "默认 45", "占位符如实显示当前默认冷却");
  assert.equal(create().disabled, false, "留空可提交");
  create().click();
  await v.flush();
  const first = receipts.find((r) => r.action === "alert.create");
  assert.ok(first && !("cooldownMin" in first), "留空：载荷不带 cooldownMin（规则跟随当前默认）：" + JSON.stringify(first));
  // 用户显式填写：落键
  v.content().all("button").find((b) => b.textContent.indexOf("新建预警") >= 0).click();
  await v.flush();
  cd = v.overlay().all("input").find((i) => i.getAttribute("aria-label") === CD_LABEL);
  cd.value = "30";
  cd.fire("change", { target: cd });
  assert.equal(create().disabled, false);
  create().click();
  await v.flush();
  assert.equal(receipts.filter((r) => r.action === "alert.create")[1].cooldownMin, 30, "显式填写：cooldownMin 落键");
  // 越界：禁用并说明
  v.content().all("button").find((b) => b.textContent.indexOf("新建预警") >= 0).click();
  await v.flush();
  cd = v.overlay().all("input").find((i) => i.getAttribute("aria-label") === CD_LABEL);
  cd.value = "2000";
  cd.fire("change", { target: cd });
  assert.equal(create().disabled, true, "越界的冷却值禁用提交");
  assert.ok(create().title.includes("冷却分钟需在 0–1440"), "禁用带原因");
});

/* ---------- 设置分节失败：显示原因 ---------- */
test("[V4-SET-ERR] a failed settings section shows the reason instead of an endless loading state", { timeout: 10000 }, async () => {
  const v = await boot({ settings: () => snap("settings", null, { ok: false, error: { code: "busy" } }) });
  v.toolButton("settings").click();
  await v.flush();
  assert.ok(v.content().text().includes("配置锁被占用，稍后再试"), "显示失败原因");
  assert.ok(!v.content().text().includes("加载中"), "不是永远的「加载中…」");
});

/* ---------- 凭据落盘失败：可读原因 + 明细（含明文残留警告） ---------- */
test("[V4-CRED-ERR] credential-store-failed shows a readable reason and the detail (plaintext-residue warning for cleanup-unlink-failed)", { timeout: 10000 }, async () => {
  const mk = (error) => boot({ action: () => ({ ok: false, error }) });
  const saveTok = async (v) => {
    v.toolButton("settings").click();
    await v.flush();
    const pw = v.content().querySelector('[data-pkey="cred:tickflow"]');
    pw.value = "tok-12345678"; pw.fire("input", { target: pw });
    btnByLabel(v.content(), "保存").click();
    await v.flush();
    return v.toast().textContent;
  };
  const t1 = await saveTok(await mk({ code: "credential-store-failed", detail: "cleanup-unlink-failed" }));
  assert.ok(t1.includes("凭据写入插件私密文件失败"), "不只是原始代码：" + t1);
  assert.ok(t1.includes("明文可能残留"), "清场失败的明文残留警告照实显示：" + t1);
  assert.ok(!t1.includes("tok-12345678"), "提示里不带 Token");
  const t2 = await saveTok(await mk({ code: "credential-store-failed" }));
  assert.ok(t2.includes("凭据写入插件私密文件失败") && !t2.includes("明文"), "没有明细时只给基础文案");
  const t3 = await saveTok(await mk({ code: "credential-store-failed", detail: "unsafe-file" }));
  assert.ok(t3.includes("凭据文件不安全"), "unsafe-file 明细有词条");
});

/* ---------- 分组：行上徽标 + 加入 / 移出（契约 §4：assign 只加入，null 移出全部） ---------- */
test("[V4-GROUPS] group membership shows on rows and is manageable: remove one group, remove one of several, add from an unwatched row", { timeout: 15000 }, async () => {
  const receipts = [];
  const act = (input) => { receipts.push(input); return { ok: true, data: {} }; };
  const BTC = "crypto:spot:BTCUSD";
  const groups = [
    { id: "all", name: null, system: true, count: 2 },
    { id: "metals", name: { zh: "贵金属", en: "Metals" }, count: 2 },
    { id: "crypto", name: { zh: "加密", en: "Crypto" }, count: 1 },
  ];
  const v = await boot({
    watch: () => snap("watch", watchData([
      Object.assign(row(A, "XAUUSD", "现货黄金", 2391.5, 0.42), { groups: ["metals"] }),
      Object.assign(row(BTC, "BTCUSD", "比特币", 97000, 1.2), { groups: ["metals", "crypto"] }),
    ], { groups })),
    action: act,
  });
  v.navButton("watch").click();
  await v.flush();
  const badges = (id) => v.row(id).all("span").map((s) => s.textContent).filter((x) => x === "贵金属" || x === "加密");
  assert.deepEqual(badges(A), ["贵金属"], "行上有所属分组徽标");
  assert.deepEqual(badges(BTC), ["贵金属", "加密"], "多组归属都显示");
  const assigns = () => receipts.filter((r) => r.action === "watch.group.assign");
  const openMenu = (id) => { const r = v.row(id); r.fire("contextmenu", { target: r, preventDefault() {} }); };
  openMenu(A);
  await v.flush();
  const rmMetals = v.overlay().all("button").find((b) => b.textContent === "✓ 移出分组 · 贵金属");
  assert.ok(rmMetals, "已在的组标 ✓ 且可移出");
  assert.ok(v.overlay().all("button").some((b) => b.textContent === "加入分组 · 加密"), "没在的组是加入");
  rmMetals.click();                                   // A 只在贵金属：移出＝一步 groupId:null
  await v.flush();
  assert.deepEqual(assigns(), [{ action: "watch.group.assign", instrumentId: A, groupId: null }], "只在一个组：移出＝groupId:null");
  openMenu(BTC);
  await v.flush();
  v.overlay().all("button").find((b) => b.textContent === "✓ 移出分组 · 贵金属").click();   // BTC 在两个组
  await v.flush();
  assert.deepEqual(assigns().slice(1), [
    { action: "watch.group.assign", instrumentId: BTC, groupId: null },      // 契约只有「移出全部」
    { action: "watch.group.assign", instrumentId: BTC, groupId: "crypto" },  // 所以把还要留的组加回
  ], "移出单个组＝先移出全部、再把其余的组加回（不丢别的组）");
  // 没在自选里的行（市场页）：先加自选再入组（挂载只接受自选内的资产）
  const receipts2 = [];
  const v2 = await boot({ action: (input) => { receipts2.push(input); return { ok: true, data: {} }; } });
  openMenu2(v2, A);
  await v2.flush();
  v2.overlay().all("button").find((b) => b.textContent === "加入分组 ›").click();   // 组清单懒拉
  await v2.flush();
  v2.overlay().all("button").find((b) => b.textContent === "加入分组 · 贵金属").click();
  await v2.flush();
  const acts2 = receipts2.filter((r) => r.action !== "view.visibility");   // 可见性上报也走 market_action
  assert.deepEqual(acts2.map((r) => r.action), ["watch.add", "watch.group.assign"], "未加自选的行：先加自选再入组");
  assert.deepEqual(acts2[1], { action: "watch.group.assign", instrumentId: A, groupId: "metals" });
  function openMenu2(vv, id) { const r = rowNode(vv, id); r.fire("contextmenu", { target: r, preventDefault() {} }); }
});

/* ---------- 右栏：块级失败如实显示；按交易所状态翻转时刻重拉 ---------- */
test("[V4-RAIL2] the rail shows per-block failures and stale data, and refetches itself at the next exchange status flip", { timeout: 20000 }, async () => {
  const bootRail = async (railFn) => {
    const v = await boot({ rail: railFn });
    v.triggerResize(1440);
    await v.until(() => v.snapshots().some((c) => c.section === "rail"), 3000);
    await v.flush();
    return v;
  };
  const railText = (v) => v.content().querySelector("[data-railpane]").text();
  const bad = railData();
  bad.clocks = { data: null, error: { code: "unavailable" }, source: null, timing: timing(), quality: quality() };
  bad.news = { data: { items: [] }, error: { code: "network" }, source: null, timing: timing(), quality: quality() };
  const v = await bootRail(() => snap("rail", bad));
  const t1 = railText(v);
  assert.ok(t1.includes("暂无可用数据"), "时钟块失败且没有保底数据 → 显示原因：" + t1);
  assert.ok(t1.includes("网络异常"), "资讯块失败 → 显示原因");
  assert.ok(!t1.includes("休市") && !t1.includes("交易中"), "没有造出来的时钟状态");
  assert.ok(t1.includes("美国 CPI 年率"), "事件块正常：不受别的块影响");
  const stale = railData();
  stale.clocks.quality = quality({ freshness: "stale" });
  const v2 = await bootRail(() => snap("rail", stale));
  const t2 = railText(v2);
  assert.ok(t2.includes("缓存数据") && t2.includes("休市"), "只有过期数据：照常显示并标「缓存」：" + t2);
  // nextChangeMs（距 clocks.data.now 的毫秒数，契约 §3.5）：到点自动重拉右栏
  let railCalls = 0;
  const v3 = await bootRail(() => {
    railCalls += 1;
    const d = railData();
    d.clocks.data.now = Date.now();
    d.clocks.data.nextChangeMs = 1200;
    return snap("rail", d);
  });
  assert.equal(railCalls, 1, "首帧一次");
  assert.ok(await v3.until(() => railCalls >= 2, 8000), "交易所状态翻转后自动重拉右栏（不等常规刷新）");
});

/* ============================ 第四批（对照工作包 PRODUCT.md：早期迁移表误标「N/A」的不变量补回 + 真浏览器才暴露的缺陷） ============================
 * 迁移表更正：MC-VIEW-06「缺口断线」与 MC-VIEW-10「禁用带原因（aria-describedby）」不是 N/A——PRODUCT §B 要求「缺口明确」，
 * 读屏要能读到禁用原因；分别由 [V4-GAP] 与 [V4-A11Y] 承接。列表键盘（PRODUCT §A「键盘 Up/Down/Enter」）、图表缩放/平移/重置与
 * 键盘取样、自选批量编辑（PRODUCT §A「批量编辑」／R22 多选）此前缺失，见 [V4-KEY][V4-NAVKEY][V4-ZOOM][V4-BATCH]。 */

const fireKey = (v, node, k, extra) => {
  let prevented = false;
  v.doc.dispatch(node, "keydown", Object.assign({ key: k, preventDefault() { prevented = true; } }, extra || {}));
  return prevented;
};
// 禁用控件的原因锚点：aria-describedby → #mktNotes 里的说明文字
const noteText = (v, b) => {
  const id = b.getAttribute("aria-describedby");
  if (!id) return null;
  const n = v.get("mktNotes").querySelector("#" + id);
  return n ? n.textContent : "";
};

/* ---------- 列表键盘：Up/Down/Enter；窄档只移焦点；热力图四方向 ---------- */
test("[V4-KEY] ArrowDown/ArrowUp move the selection (detail follows) in two-column layouts; narrow moves focus only and Enter opens", { timeout: 15000 }, async () => {
  const asked = [];
  const v = await boot({
    detail: (input) => {
      asked.push(input.params.instrumentId);
      return snap("detail", detailData(input.params.instrumentId, input.params.period || "intraday"));
    },
  });
  const rowA = () => rowNode(v, A);
  const rowB = () => rowNode(v, B);
  // 两栏：上下键移动选中，详情随动，焦点跟到新行
  rowA().focus();
  assert.equal(fireKey(v, rowA(), "ArrowDown"), true, "ArrowDown 被处理（不让页面滚）");
  await v.flush();
  assert.equal(v.doc.activeElement, rowB(), "焦点移到下一行");
  assert.ok(rowB().classList.contains("selected") && rowB().getAttribute("aria-pressed") === "true", "下一行成为选中行");
  assert.ok(asked.indexOf(B) >= 0, "详情随选中切到下一行");
  assert.ok((v.doc.scrollIntoViews || []).some((e) => e.el.getAttribute("data-instrument-id") === B), "焦点行滚进可视区");
  const askedAtEnd = asked.length;
  assert.equal(fireKey(v, rowB(), "ArrowDown"), true, "末尾再往下仍拦截默认滚动");
  assert.equal(v.doc.activeElement, rowB(), "末尾原地不动");
  assert.equal(asked.length, askedAtEnd, "没有多余的详情请求");
  assert.equal(fireKey(v, rowB(), "ArrowUp"), true, "ArrowUp 被处理");
  await v.flush();
  assert.equal(v.doc.activeElement, rowA(), "焦点回到上一行");
  assert.ok(rowA().classList.contains("selected") && !rowB().classList.contains("selected"), "选中随焦点回到上一行");
  assert.equal(fireKey(v, rowA(), "ArrowRight"), false, "列表态左右键不接管（留给浏览器）");
  // 窄档：上下键只移焦点、不发详情请求、不进详情；行是原生按钮，Enter/空格＝click 才选中进详情
  v.triggerResize(360);
  await v.flush();
  v.content().querySelector('[data-tool="back"]').click();
  await v.flush();
  const shell = () => v.content().querySelector("[data-shell]");
  assert.ok(!shell().classList.contains("show-detail"), "返回列表");
  const askedNarrow = asked.length;
  rowA().focus();
  assert.equal(fireKey(v, rowA(), "ArrowDown"), true, "窄档 ArrowDown 被处理");
  assert.equal(v.doc.activeElement, rowB(), "窄档：焦点移到下一行");
  assert.ok(!rowB().classList.contains("selected") && rowA().classList.contains("selected"), "窄档：上下键不改选中");
  assert.equal(asked.length, askedNarrow, "窄档：上下键不发详情请求");
  assert.ok(!shell().classList.contains("show-detail"), "窄档：仍停在列表");
  rowB().click();   // 原生按钮的 Enter/空格激活就是 click
  await v.flush();
  assert.ok(shell().classList.contains("show-detail"), "Enter（click）→ 进该资产详情");
  assert.ok(rowB().classList.contains("selected") && !rowA().classList.contains("selected"), "Enter 选中下一行");
  assert.equal(v.content().querySelector(".detail .asset-title").textContent, "美元/日元", "详情标题是下一行资产");
  // 热力图（资产网格）：左右 ±1、上下 ±一行；mid 档 3 列、窄档 2 列
  const heatRows = ["1", "2", "3", "4", "5", "6", "7"].map((i) => row("x:" + i, "X" + i, "资产" + i, 100 + Number(i), 0.3));
  const hv = await boot({ market: () => snap("market", marketData(heatRows)) });
  btnByLabel(hv.content(), "热力图").click();
  await hv.flush();
  const cells = () => hv.content().querySelector(".rows").all("button").filter((b) => b.hasAttribute("data-asset-select"));
  assert.equal(cells().length, 7, "7 个热力格");
  cells()[1].focus();
  fireKey(hv, cells()[1], "ArrowRight");
  await hv.flush();
  assert.equal(hv.doc.activeElement.getAttribute("data-instrument-id"), "x:3", "右移一格：第 2 格 → 第 3 格（焦点经 data-pkey 恢复到新格）");
  fireKey(hv, cells()[2], "ArrowDown");
  await hv.flush();
  assert.equal(hv.doc.activeElement.getAttribute("data-instrument-id"), "x:6", "下移一行（3 列）：第 3 格 → 第 6 格");
  assert.ok(hv.snapshots().some((c) => c.section === "detail" && c.params.instrumentId === "x:6"), "两栏下热力格键盘移动同样联动详情（请求的是第 6 格的资产）");
  fireKey(hv, cells()[5], "ArrowUp");
  await hv.flush();
  assert.equal(hv.doc.activeElement.getAttribute("data-instrument-id"), "x:3", "上移一行");
  fireKey(hv, cells()[2], "ArrowLeft");
  await hv.flush();
  assert.equal(hv.doc.activeElement.getAttribute("data-instrument-id"), "x:2", "左移一格");
  hv.triggerResize(360);
  await hv.flush();
  hv.content().querySelector('[data-tool="back"]').click();
  await hv.flush();
  cells()[0].focus();
  fireKey(hv, cells()[0], "ArrowDown");
  assert.equal(hv.doc.activeElement.getAttribute("data-instrument-id"), "x:3", "窄档 2 列：下移一行到第 3 格");
});

/* ---------- 导航键盘：左右/Home/End 换页，焦点随页面走；nav 保持原生 Tab 序 ---------- */
test("[V4-NAVKEY] Left/Right/Home/End switch pages with focus following; every page button stays in the natural Tab order", { timeout: 10000 }, async () => {
  const v = await boot();
  const nav = (page) => v.navButton(page);
  ["market", "watch", "calendar", "news", "alerts"].forEach((p) => {
    assert.equal(nav(p).getAttribute("tabindex"), null, p + " 不设 roving tabindex（nav 地标：每个页面都 Tab 得到）");
  });
  nav("market").focus();
  assert.equal(fireKey(v, nav("market"), "ArrowRight"), true, "ArrowRight 被处理");
  await v.flush();
  assert.ok(nav("watch").classList.contains("nav-active") && nav("watch").getAttribute("aria-current") === "page", "→ 自选页");
  assert.equal(v.doc.activeElement, nav("watch"), "焦点跟到新页面按钮");
  assert.ok(v.snapshots().some((c) => c.section === "watch"), "新页面的分节已请求");
  fireKey(v, nav("watch"), "ArrowLeft");
  await v.flush();
  assert.ok(nav("market").classList.contains("nav-active"), "← 回市场页");
  fireKey(v, nav("market"), "ArrowLeft");
  await v.flush();
  assert.ok(nav("alerts").classList.contains("nav-active"), "首页再往左绕到末页");
  assert.equal(v.doc.activeElement, nav("alerts"), "焦点跟到末页");
  fireKey(v, nav("alerts"), "Home");
  await v.flush();
  assert.ok(nav("market").classList.contains("nav-active"), "Home → 市场页");
  fireKey(v, nav("market"), "End");
  await v.flush();
  assert.ok(nav("alerts").classList.contains("nav-active"), "End → 预警页");
  assert.equal(fireKey(v, nav("alerts"), "ArrowDown"), false, "上下键不是导航键");
  assert.equal(fireKey(v, nav("alerts"), "Enter"), false, "Enter 不接管（原生按钮自己激活）");
  assert.ok(nav("alerts").classList.contains("nav-active"), "其余按键不换页");
});

/* ---------- 图表缺口：断线不插假点，图例写明缺口数与历史深度 ---------- */
test("[V4-GAP] the line chart breaks at data gaps (no bridging segment) and the legend states the gap count; a continuous series shows none", { timeout: 10000 }, async () => {
  const gapPoints = [];
  for (let k = 0; k <= 4; k++) gapPoints.push({ timestamp: T0 + k * MIN, price: 2390 + k });    // 常规 60s 间隔
  for (let k = 13; k <= 15; k++) gapPoints.push({ timestamp: T0 + k * MIN, price: 2390 + k });  // 中间缺 7 分钟
  const gapped = () => Object.assign({}, detailData(A, "intraday").chart, { points: gapPoints });
  const v = await boot({ detail: (input) => snap("detail", detailData(input.params.instrumentId, "intraday", { chart: gapped() })) });
  rowNode(v, A).click();
  await v.flush();
  const count = (ops, name) => ops.filter((o) => o[0] === name).length;
  const ops = v.content().querySelector("canvas.chart").ctxOps;
  // 8 点两段：moveTo＝网格 5＋面积 2 段＋主线 2 段＋昨收 1＝10；lineTo＝网格 5＋面积 (4+2)+(2+2)＋主线 4+2＋昨收 1＝22；描边 5+2+1+1＝9
  // moveTo＝网格 5＋面积 2 段＋主线 2 段＋昨收 1＝10；lineTo＝网格 5＋面积 (4+2)+(2+2)＋主线 4+2＋昨收 1＝22；描边＝网格 5＋主线 1＋昨收 1
  assert.deepEqual([count(ops, "moveTo"), count(ops, "lineTo"), count(ops, "stroke"), count(ops, "fill")], [10, 22, 7, 2],
    "缺口处断线另起一段：面积两块、主线两个子路径（多一条 bridging 线或少一段都会变红）");
  // 主线那一条路径＝两个子路径：5 点一段（1 moveTo＋4 lineTo）＋3 点一段（1 moveTo＋2 lineTo），中间没有跨缺口的 lineTo
  const PATH_OPS = ["moveTo", "lineTo", "stroke", "fill", "closePath", "rect"];
  const groups = [];
  ops.forEach((o) => { if (o[0] === "beginPath") groups.push([]); if (groups.length && PATH_OPS.indexOf(o[0]) >= 0) groups[groups.length - 1].push(o[0]); });
  assert.ok(groups.some((g) => g.join(",") === "moveTo,lineTo,lineTo,lineTo,lineTo,moveTo,lineTo,lineTo,stroke"),
    "主线恰为两段，缺口处是 moveTo 而不是 lineTo：" + groups.map((g) => g.join(",")).join(" | "));
  const legend = v.content().querySelector(".chart-legend").text();
  assert.ok(legend.includes("缺口 1 处"), "图例写明缺口数");
  assert.ok(legend.includes("8 个点"), "图例写明历史深度（点数）");
  // 时间倒退也按缺口处理
  const back = gapPoints.slice();
  back[3] = Object.assign({}, back[3], { timestamp: back[2].timestamp - MIN });
  const v2 = await boot({ detail: () => snap("detail", detailData(A, "intraday", { chart: Object.assign({}, detailData(A, "intraday").chart, { points: back }) })) });
  rowNode(v2, A).click();
  await v2.flush();
  const legend2 = v2.content().querySelector(".chart-legend").text();
  assert.ok(legend2.includes("缺口 2 处"), "时间倒退＝缺口：" + legend2);
  // 连续序列：没有缺口说明
  const v3 = await boot();
  rowNode(v3, A).click();
  await v3.flush();
  const legend3 = v3.content().querySelector(".chart-legend").text();
  assert.ok(!legend3.includes("缺口"), "连续序列不显示缺口");
  assert.ok(legend3.includes("16 个点"), "连续序列只写深度");
});

/* ---------- 蜡烛图例：复权与历史深度明确；聚合桶悬停标注天数 ---------- */
test("[V4-LEGEND] candle legends state the adjustment and the bar range; aggregated bars show their day count on hover", { timeout: 10000 }, async () => {
  const v = await boot({
    detail: (input) => {
      const period = input.params.period || "intraday";
      const chart = period === "1d" ? Object.assign(candleChart(), { adjustment: "forward" }) : detailData(input.params.instrumentId, period).chart;
      return snap("detail", detailData(input.params.instrumentId, period, { chart }), { queryKey: "detail|" + period });
    },
  });
  rowNode(v, A).click();
  await v.flush();
  v.content().querySelector('[data-period="1d"]').click();
  await v.flush();
  const legend = v.content().querySelector(".chart-legend").text();
  assert.ok(legend.includes("复权 前复权"), "复权口径明确：" + legend);
  assert.ok(legend.includes("6 根 · 2026-12-03 至 2026-12-08"), "历史深度明确：" + legend);
  assert.ok(!legend.includes("缺口"), "蜡烛图不按线图判据标缺口（交易日之间的自然间隔不是缺数）");
  // 来源没说复权 → 如实「来源未说明」，不猜「不复权」
  const v2 = await boot({
    detail: (input) => snap("detail", detailData(input.params.instrumentId, input.params.period || "intraday",
      { chart: input.params.period === "1d" ? Object.assign(candleChart(), { adjustment: null }) : detailData(A, "intraday").chart }),
      { queryKey: "detail|" + (input.params.period || "intraday") }),
  });
  rowNode(v2, A).click();
  await v2.flush();
  v2.content().querySelector('[data-period="1d"]').click();
  await v2.flush();
  assert.ok(v2.content().querySelector(".chart-legend").text().includes("复权 来源未说明"), "来源未说明复权时如实标注");
  // 聚合周K：barCount>1 的桶悬停带「N 日」
  const weekly = {
    kind: "candle", period: "1w", range: null, interval: "1w", adjustment: "none", points: null,
    bars: [
      { timestamp: Date.UTC(2026, 11, 4), open: 100, high: 110, low: 95, close: 108, volume: null, partial: false, barCount: 3 },
      { timestamp: Date.UTC(2026, 11, 11), open: 108, high: 115, low: 100, close: 112, volume: null, partial: true, barCount: 2 },
    ],
    prevClose: null, unit: "USD/oz", indicators: {}, stats: { count: 2 }, notes: ["aggregated-from-daily"],
    source: { providerId: "sina", fallbackFrom: [] }, timing: timing(), quality: quality(), error: null,
  };
  const v3 = await boot({
    detail: (input) => snap("detail", detailData(input.params.instrumentId, input.params.period || "intraday",
      { chart: input.params.period === "1w" ? weekly : detailData(A, "intraday").chart }), { queryKey: "detail|" + (input.params.period || "intraday") }),
  });
  rowNode(v3, A).click();
  await v3.flush();
  v3.content().querySelector('[data-period="1w"]').click();
  await v3.flush();
  const cvEl = v3.content().querySelector("canvas.chart");
  const box = cvEl.parentNode;
  box.rect = { left: 0, top: 0, width: 650, height: 330 };
  box.fire("mousemove", { target: box, clientX: 60, clientY: 5 });
  const label = box.querySelector(".mkt-xlabel");
  assert.ok(label && label.textContent.includes("3 日"), "首根周K 悬停标注「3 日」（当周只有 3 个交易日）： " + (label && label.textContent));
});

/* ---------- 缩放 / 平移 / 重置：主图、叠加指标、副图、十字线共用一个窗口；键盘取样 ---------- */
test("[V4-ZOOM] zoom, pan and reset share one window across candles, overlays, the sub-chart and the crosshair; the chart is keyboard-sampleable", { timeout: 20000 }, async () => {
  const N = 16;
  const bars = Array.from({ length: N }, (_, i) => ({
    timestamp: Date.UTC(2026, 11, i + 1), open: 100 + i, high: 105 + i, low: 95 + i, close: 102 + i, volume: null, partial: false, barCount: 1,
  }));
  const day = (i) => "2026-12-" + String(i + 1).padStart(2, "0");
  const chart = Object.assign(candleChart(), {
    bars, adjustment: "none",
    indicators: {
      ma: { "5": bars.map((_, i) => (i >= 12 ? 100 + i : null)), "20": [] },
      macd: { dif: bars.map((_, i) => i + 0.5), dea: bars.map((_, i) => i + 0.25), hist: bars.map((_, i) => (i % 2 ? 0.3 : -0.3)) },
    },
  });
  const v = await boot({
    detail: (input) => {
      const period = input.params.period || "intraday";
      return snap("detail", period === "1d" ? detailData(input.params.instrumentId, "1d", { chart }) : detailData(input.params.instrumentId, period),
        { queryKey: "detail|" + period });
    },
  });
  rowNode(v, A).click();
  await v.flush();
  v.content().querySelector('[data-period="1d"]').click();
  await v.flush();
  const ctl = (k) => v.content().querySelector('[data-view="' + k + '"]');
  // 画布路径分组：beginPath 起一组；蜡烛组带 rect，均线组不带 rect 且不止一个点
  const groupsOf = (cvEl) => {
    const gs = [];
    let g = null;
    cvEl.ctxOps.forEach((o) => {
      if (o[0] === "beginPath") { g = []; gs.push(g); } else if (g) g.push(o);
    });
    return gs;
  };
  const wickXs = (cvEl) => groupsOf(cvEl).filter((g) => g.some((o) => o[0] === "rect")).map((g) => g[0][1]);
  const overlayXs = (cvEl) => groupsOf(cvEl)
    .filter((g) => !g.some((o) => o[0] === "rect") && g.filter((o) => o[0] === "moveTo").length === 1 && g.filter((o) => o[0] === "lineTo").length >= 2)
    .map((g) => g.filter((o) => o[0] === "moveTo" || o[0] === "lineTo").map((o) => o[1]));
  const main = () => v.content().querySelector("canvas.chart");
  assert.equal(ctl("zoom").textContent, "1×", "初始完整序列");
  assert.equal(wickXs(main()).length, 16, "完整序列 16 根");
  // 完整序列：MA5 的非空值（下标 12–15）与对应蜡烛逐根对齐
  assert.deepEqual(overlayXs(main())[0], wickXs(main()).slice(12), "完整序列：MA 叠加线落在对应蜡烛上");
  // 不可用的控件禁用并带读屏原因
  assert.equal(ctl("out").disabled, true, "1× 时不能再缩小");
  assert.ok(noteText(v, ctl("out")).includes("最小缩放"), "缩小禁用的原因可被读屏读到");
  assert.equal(ctl("left").disabled, true, "完整序列没有可平移部分");
  assert.ok(noteText(v, ctl("left")).includes("没有可平移"), "平移禁用的原因");
  assert.equal(ctl("reset").disabled, true, "已是完整视图时重置禁用");
  assert.ok(noteText(v, ctl("reset")).includes("完整视图"), "重置禁用的原因");
  // 放大：窗口＝末 8 根
  ctl("in").focus();
  ctl("in").click();
  await v.flush();
  assert.equal(ctl("zoom").textContent, "2×", "放大一档");
  assert.equal(wickXs(main()).length, 8, "窗口里只剩末 8 根");
  assert.deepEqual(overlayXs(main())[0], wickXs(main()).slice(4), "放大后 MA 叠加线仍与窗口内蜡烛逐根对齐（不再按全长错位）");
  assert.equal(ctl("in").disabled, true, "16 根放大到 8 根到顶");
  assert.ok(noteText(v, ctl("in")).includes("样本不足"), "到顶的原因");
  assert.equal(v.doc.activeElement.getAttribute("data-pkey"), "chart", "焦点所在按钮变禁用后焦点落到主图（不丢回 body）");
  assert.equal(ctl("left").disabled, false, "放大后可向左平移");
  assert.equal(ctl("right").disabled, true, "已在最新一处：不能再向右");
  assert.ok(noteText(v, ctl("right")).includes("最新"), "向右禁用的原因");
  // 十字线按窗口取样：鼠标在最左侧 → 窗口第一根（第 9 根），不是全序列第一根
  const box = () => main().parentNode;
  box().rect = { left: 0, top: 0, width: 650, height: 330 };
  box().fire("mousemove", { target: box(), clientX: 5, clientY: 5 });
  const label = () => box().querySelector(".mkt-xlabel");
  assert.ok(label().textContent.includes(day(8)), "放大后最左侧取样是窗口首根 " + day(8) + "：" + label().textContent);
  assert.ok(!label().textContent.includes(day(0)), "不是全序列第一根");
  // 绘图区中段：x=300 → (300−4)/588×8＝4.03 → 窗口第 5 根（全序列第 13 根）；不扣留白会算成第 12 根
  box().fire("mousemove", { target: box(), clientX: 300, clientY: 5 });
  assert.ok(label().textContent.includes(day(12)), "中段取样按扣除左右留白换算（第 13 根）：" + label().textContent);
  // 平移：向左一步（窗口长度的 1/4＝2 根）→ 末根变成第 14 根
  ctl("left").focus();
  ctl("left").click();
  await v.flush();
  assert.equal(v.doc.activeElement.getAttribute("data-pkey"), "view-left", "平移按钮仍可用：焦点回到它（可连续按）");
  assert.equal(ctl("right").disabled, false, "平移后可向右回去");
  assert.equal(wickXs(main()).length, 8, "平移不改变窗口长度");
  box().rect = { left: 0, top: 0, width: 650, height: 330 };
  box().fire("mousemove", { target: box(), clientX: 640, clientY: 5 });
  assert.ok(box().querySelector(".mkt-xlabel").textContent.includes(day(13)), "平移后窗口末根是第 14 根：" + box().querySelector(".mkt-xlabel").textContent);
  // 键盘取样：画布聚焦，← 从窗口末根起步逐根左移；Esc 收起（鼠标先离开，游标清空）
  box().fire("mouseleave", { target: box() });
  assert.equal(box().querySelector(".mkt-xhair").style.display, "none", "鼠标离开收起游标");
  main().focus();
  assert.equal(fireKey(v, main(), "ArrowLeft"), true, "← 被处理");
  assert.ok(label().textContent.includes(day(13)), "键盘取样首按落在窗口末根：" + label().textContent);
  fireKey(v, main(), "ArrowLeft");
  assert.ok(label().textContent.includes(day(12)), "再按一次左移一根：" + label().textContent);
  assert.equal(box().querySelector(".mkt-xhair").style.display, "block", "十字线可见");
  fireKey(v, main(), "Escape");
  assert.equal(box().querySelector(".mkt-xhair").style.display, "none", "Esc 收起游标");
  // 键盘平移 / 缩放 / 重置
  fireKey(v, main(), "ArrowRight", { shiftKey: true });
  await v.flush();
  box().rect = { left: 0, top: 0, width: 650, height: 330 };
  box().fire("mousemove", { target: box(), clientX: 640, clientY: 5 });
  assert.ok(box().querySelector(".mkt-xlabel").textContent.includes(day(15)), "Shift+→ 回到最新一处：" + box().querySelector(".mkt-xlabel").textContent);
  fireKey(v, main(), "+");
  await v.flush();
  assert.equal(ctl("zoom").textContent, "2×", "已到顶：＋ 键不再放大（与按钮同一判据）");
  fireKey(v, main(), "-");
  await v.flush();
  assert.equal(ctl("zoom").textContent, "1×", "－ 键缩小");
  fireKey(v, main(), "-");
  await v.flush();
  assert.equal(ctl("zoom").textContent, "1×", "到底：－ 键不再缩小");
  fireKey(v, main(), "+");
  await v.flush();
  assert.equal(ctl("zoom").textContent, "2×", "＋ 键放大");
  assert.equal(v.doc.activeElement.getAttribute("data-pkey"), "chart", "键盘缩放重渲后焦点仍在画布上");
  fireKey(v, main(), "0");
  await v.flush();
  assert.equal(ctl("zoom").textContent, "1×", "0 键重置");
  assert.equal(wickXs(main()).length, 16, "重置回到完整序列");
  assert.equal(ctl("reset").disabled, true, "重置后按钮回禁用");
  // 副图与主图同一窗口：MACD 柱只画窗口内的根数
  ctl("in").click();
  await v.flush();
  v.content().querySelector('[data-ind="macd"]').click();
  await v.flush();
  const sub = v.content().querySelector("canvas.chart-sub");
  assert.ok(sub, "MACD 副图画布");
  assert.equal(sub.ctxOps.filter((o) => o[0] === "fillRect").length, 8, "副图柱数＝窗口内根数（不是全序列 16）");
  assert.equal(sub.ctxOps.filter((o) => o[0] === "moveTo").length, 5, "副图刻度 3＋DIF/DEA 两条线各一个起点（首值不断线）");
});

/* ---------- 画布按真实布局尺寸绘制（挂进文档后才画） ---------- */
test("[V4-CANVAS] canvases are drawn only once attached and sized from their real laid-out box", { timeout: 10000 }, async () => {
  const spark = { points: linePoints(8, 2380) };
  const v = await boot({
    market: () => snap("market", marketData([
      row(A, "XAUUSD", "现货黄金", 2391.5, 0.42, { spark }),
      row(B, "USDJPY", "美元/日元", 151.2, -0.31, { spark }),
    ])),
  }, { sizes: { chart: [300, 200], spark: [65, 22], "chart-sub": [300, 110] } });
  const sparks = v.content().querySelectorAll("canvas.spark");
  assert.equal(sparks.length, 2, "两行迷你趋势画布");
  sparks.forEach((c) => {
    assert.deepEqual([c.width, c.height], [65, 22], "迷你趋势按真实 65×22 建位图（回退的 640×300 会被 CSS 压扁、还各占一张全尺寸位图）");
    assert.ok(c.ctxOps.some((o) => o[0] === "stroke"), "挂好后已绘制");
  });
  rowNode(v, A).click();
  await new Promise((r) => setImmediate(r));   // 快照已回、详情区已建并挂进文档，但「下一帧」还没到
  const early = v.content().querySelector("canvas.chart");
  assert.ok(early && early.isConnected, "画布已建并已挂进文档");
  assert.equal(early.ctxOps.length, 0, "详情区先建后挂：挂进文档前不落笔");
  await v.flush();
  const cv = v.content().querySelector("canvas.chart");
  assert.deepEqual([cv.width, cv.height], [300, 200], "主图按真实尺寸建位图");
  assert.ok(cv.ctxOps.some((o) => o[0] === "stroke"), "下一帧已绘制");
  // 取样十字线也按真实宽度定位：末点 x＝4＋(300−62)×15.5/16≈234.6 → 78.2%（按回退 640 算会是 36.7%）
  const box = cv.parentNode;
  box.rect = { left: 0, top: 0, width: 300, height: 200 };
  box.fire("mousemove", { target: box, clientX: 295, clientY: 5 });
  const left = parseFloat(box.querySelector(".mkt-xhair").style.left);
  assert.ok(left > 77 && left < 79, "十字线按真实宽度定位（末点应在 78% 附近）：" + left);
});

/* ---------- 视图尺寸变了：已画的画布跟着重新适配（S7 实机 ⑰：同一布局档内拖侧栏／拖窗口高度、换屏幕或缩放改像素比） ---------- */
test("[V4-RESIZE-REFIT] drawn canvases re-fit on resize inside the same layout bucket and on pixel-ratio change; untouched and box-less canvases are left alone", { timeout: 10000 }, async () => {
  const strokes = (cv) => cv.ctxOps.filter((o) => o[0] === "stroke").length;
  const lastTransform = (cv) => cv.ctxOps.filter((o) => o[0] === "setTransform").pop();
  // 行里不带迷你趋势：由 sparks 分节单独取回，而且先压着不让它回、等行和详情都建好之后才到（分节到了只画不重渲）。
  // 这条路画上去的点，之后按新尺寸重画时也必须是它，不能是行初建时的「没有」
  const gate = deferred();
  const v = await boot({
    market: () => snap("market", marketData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42), row(B, "USDJPY", "美元/日元", 151.2, -0.31)])),
    sparks: () => gate,   // deferred() 返回的就是这个 Promise 本身（另挂了 resolve／reject）
  }, { sizes: { chart: [300, 200], spark: [65, 22] } });
  rowNode(v, A).click();
  await v.flush();
  gate.resolve(snap("sparks", { items: [A, B].map((id) => ({ instrumentId: id, state: "ok",
    spark: { points: linePoints(6, 100 + (id === A ? 1 : 2)), source: null, timing: timing(), quality: quality(), error: null } })) }));
  assert.ok(await v.until(() => v.content().querySelectorAll("canvas.spark").filter((c) => strokes(c) > 0).length === 2, 4000), "前提：两行的迷你趋势已由 sparks 分节画上（行建好之后才到）");
  await v.flush();
  const main = v.content().querySelector("canvas.chart");
  const sparks = () => v.content().querySelectorAll("canvas.spark");
  assert.deepEqual([main.width, main.height], [300, 200], "前提：主图按 300×200 建位图");
  const sparkBefore = sparks().map(strokes), mainBefore = strokes(main);
  assert.ok(mainBefore > 0 && sparkBefore.every((n) => n > 0), "前提：都画过了");
  // 同一布局档内（1100 仍是 mid）视图变了尺寸：主图换了盒子，迷你趋势列没变
  v.setSizes({ chart: [220, 180] });
  v.triggerResize(1100);
  await v.flush();
  assert.equal(v.doc.documentElement.dataset.layout, "mid", "前提：仍在同一布局档");
  assert.equal(v.content().querySelector("canvas.chart"), main, "前提：画布还是原来那一个（档没换，不整页重渲）");
  assert.deepEqual([main.width, main.height], [220, 180], "主图位图按新盒子重建（否则被 CSS 横向拉伸变形）");
  assert.equal(strokes(main), mainBefore * 2, "主图照原来的数据重画了一遍（且只一遍）");
  sparks().forEach((c, i) => assert.equal(strokes(c), sparkBefore[i], "盒子没变的画布不重画（拖侧栏时每一帧都会走到这里）"));
  // 迷你趋势列也变窄：用 sparks 分节取回的点重画
  v.setSizes({ spark: [40, 22] });
  v.triggerResize(1100);
  await v.flush();
  sparks().forEach((c, i) => {
    assert.deepEqual([c.width, c.height], [40, 22], "迷你趋势位图按新宽度重建");
    assert.equal(strokes(c), sparkBefore[i] * 2, "迷你趋势照画上去的点重画（取回的点还在）");
  });
  // 换屏幕／缩放：像素比变了、盒子没变——分辨率媒体查询报变化（ResizeObserver 不报）
  v.setDpr(2);
  v.fireResolution();
  await v.flush();
  assert.deepEqual([main.width, main.height], [440, 360], "像素比翻倍：位图按 2 倍重建（否则发虚）");
  assert.deepEqual(lastTransform(main), ["setTransform", 2, 0, 0, 2, 0, 0], "绘图缩放跟着新像素比");
  assert.deepEqual([sparks()[0].width, sparks()[0].height], [80, 44], "迷你趋势同样按新像素比重建");
  v.setDpr(1.5);
  v.fireResolution();
  await v.flush();
  assert.deepEqual([main.width, main.height], [330, 270], "1.5 倍：位图按实际像素比");
  assert.deepEqual(lastTransform(main), ["setTransform", 1.5, 0, 0, 1.5, 0, 0], "绘图缩放 1.5");
  assert.equal(strokes(main), mainBefore * 4, "两次换像素比各重画一遍（旧查询即便还活着也不重复画）");
  assert.equal(v.mqCount(), 3, "像素比监听始终只有一条：换了像素比是换一条新的，不叠加");
  // 没有布局盒（视图收起）时不画：不趁看不见落一张 640×300 的回退位图；重新排出来再按当时的像素比补画
  const drawnBefore = strokes(main);
  v.setSizes({ chart: [0, 0] });
  v.setDpr(1);
  v.fireResolution();
  await v.flush();
  assert.deepEqual([main.width, main.height], [330, 270], "没有布局盒：位图原样不动");
  assert.equal(strokes(main), drawnBefore, "没有布局盒：不落笔");
  v.setSizes({ chart: [220, 180] });
  v.triggerResize(1100);
  await v.flush();
  assert.deepEqual([main.width, main.height], [220, 180], "重新排出来：按当时的像素比（已回到 1）重建");
  assert.deepEqual(lastTransform(main), ["setTransform", 1, 0, 0, 1, 0, 0], "绘图缩放回到 1");
  // 这一步像素比回到 1：最早那条 1dppx 查询的匹配结果又翻转了，它要是还没被回收会再报一次——不许因此多挂出监听
  assert.equal(v.mqCount(), 4, "像素比监听始终只有一条：换了四次像素比、建了四条，旧查询再报也不叠加");
});

/* ---------- 自选批量编辑：多选 → 批量操作菜单 → 一次原子 watch.batch ---------- */
test("[V4-BATCH] manage mode batch-edits ticked rows through one atomic watch.batch action per operation", { timeout: 15000 }, async () => {
  const receipts = [];
  const v = await boot({
    action: (input) => {
      receipts.push(input);
      return { ok: true, data: { op: input.op, affected: input.instrumentIds.length, revision: 8 } };
    },
  });
  v.navButton("watch").click();
  await v.flush();
  const tool = (k) => v.content().querySelector('[data-tool="' + k + '"]');
  assert.equal(tool("batch"), null, "默认浏览态没有批量入口（无常驻管理控件）");
  btnByLabel(v.content(), "更多操作").click();
  await v.flush();
  v.overlay().all("button").find((b) => b.textContent === "管理").click();
  await v.flush();
  const pickOf = (id) => rowNode(v, id).all("button").find((b) => /^(选择|取消选择) /.test(b.getAttribute("aria-label") || ""));
  assert.ok(pickOf(A) && pickOf(B), "管理态每行有勾选按钮（键盘等价：Tab＋Enter/空格）");
  assert.equal(pickOf(A).getAttribute("aria-pressed"), "false", "初始未勾选");
  assert.equal(tool("batch").disabled, true, "没勾选：批量操作禁用");
  assert.ok(noteText(v, tool("batch")).includes("先勾选"), "禁用原因可被读屏读到");
  pickOf(A).focus();
  pickOf(A).click();
  await v.flush();
  assert.equal(pickOf(A).getAttribute("aria-pressed"), "true", "勾选态");
  assert.equal(tool("batch").disabled, false, "勾选后可批量操作");
  assert.equal(tool("batch").textContent, "批量操作（1）", "数量进按钮文字");
  assert.equal(v.doc.activeElement.getAttribute("data-pkey"), "pick:" + A, "重渲后焦点回到本行勾选按钮（可连续勾选）");
  tool("select-all").click();
  await v.flush();
  assert.equal(tool("batch").textContent, "批量操作（2）", "全选");
  assert.equal(tool("select-all").textContent, "全不选", "全选后按钮变全不选");
  tool("batch").click();
  await v.flush();
  const menuBtn = (text) => v.overlay().all("button").find((b) => b.textContent === text);
  assert.ok(menuBtn("移除所选（2）") && menuBtn("加入分组…") && menuBtn("移出全部分组") && menuBtn("设为高频") && menuBtn("取消高频"), "批量菜单五项");
  assert.equal(menuBtn("取消高频").disabled, true, "所选都没钉高频 → 取消高频禁用");
  assert.ok(noteText(v, menuBtn("取消高频")).includes("都没有钉高频"), "禁用原因");
  assert.equal(menuBtn("移出全部分组").disabled, true, "所选不在任何分组 → 移出分组禁用");
  assert.ok(noteText(v, menuBtn("移出全部分组")).includes("不在任何分组"), "禁用原因");
  const writes = () => receipts.filter((r) => r.action !== "view.visibility");
  assert.equal(writes().length, 0, "打开菜单不发写动作");
  menuBtn("加入分组…").click();
  await v.flush();
  const gBtn = v.overlay().all("button").find((b) => b.textContent === "贵金属");
  assert.ok(gBtn, "分组选择弹层列出分组");
  assert.equal(v.overlay().all("button").some((b) => b.textContent === "全部" || b.textContent === "all"), false, "系统组「全部」不可作为加入目标");
  gBtn.click();
  await v.flush();
  const batch = () => receipts.filter((r) => r.action === "watch.batch");
  assert.deepEqual(batch(), [{ action: "watch.batch", instrumentIds: [A, B], op: "group.assign", groupId: "metals" }],
    "一次原子批量动作（整组一次写入）");
  assert.equal(tool("batch").disabled, true, "成功后清空勾选");
  assert.equal(pickOf(A).getAttribute("aria-pressed"), "false", "行内勾选态清空");
  assert.ok(v.toast().textContent.includes("批量操作完成"), "成功提示");
  // 批量移除要确认：确认前不发、取消不发、初始焦点在取消
  pickOf(B).click();
  await v.flush();
  tool("batch").click();
  await v.flush();
  menuBtn("移除所选（1）").click();
  await v.flush();
  assert.equal(batch().length, 1, "确认前不发移除");
  assert.ok(v.overlay().text().includes("移除所选 1 项"), "确认框写明数量与后果");
  assert.equal(v.doc.activeElement.textContent, "关闭", "确认框初始焦点在取消");
  v.overlay().all("button").find((b) => b.textContent === "关闭").click();
  await v.flush();
  assert.equal(batch().length, 1, "取消不发");
  assert.equal(tool("batch").disabled, false, "取消后勾选保留");
  tool("batch").click();
  await v.flush();
  menuBtn("移除所选（1）").click();
  await v.flush();
  v.overlay().all("button").find((b) => b.textContent === "删除").click();
  await v.flush();
  assert.deepEqual(batch()[1], { action: "watch.batch", instrumentIds: [B], op: "remove" }, "确认后一次批量移除");
  // 退出管理态清空勾选；高频容量不足 → 设为高频禁用并写原因
  const receipts2 = [];
  const hfRows = [
    row(A, "XAUUSD", "现货黄金", 2391.5, 0.42, { highFreq: true }),
    row(B, "USDJPY", "美元/日元", 151.2, -0.31),
  ];
  const v2 = await boot({
    watch: () => snap("watch", watchData(hfRows, { limits: { watchlistMax: 200, highFreqMax: 1, groupsMax: 24 } })),
    action: (input) => { receipts2.push(input); return { ok: true, data: { op: input.op, affected: 1 } }; },
  });
  v2.navButton("watch").click();
  await v2.flush();
  btnByLabel(v2.content(), "更多操作").click();
  await v2.flush();
  v2.overlay().all("button").find((b) => b.textContent === "管理").click();
  await v2.flush();
  const tool2 = (k) => v2.content().querySelector('[data-tool="' + k + '"]');
  const pick2 = (id) => rowNode(v2, id).all("button").find((b) => /^(选择|取消选择) /.test(b.getAttribute("aria-label") || ""));
  pick2(B).click();
  await v2.flush();
  tool2("batch").click();
  await v2.flush();
  const pin = v2.overlay().all("button").find((b) => b.textContent === "设为高频");
  assert.equal(pin.disabled, true, "高频已满（上限 1）：设为高频禁用");
  assert.ok(noteText(v2, pin).includes("上限"), "原因写明上限：" + noteText(v2, pin));
  assert.equal(receipts2.filter((r) => r.action !== "view.visibility").length, 0, "禁用项不可点、不发写动作");
  v2.doc.fire("Escape", v2.doc.body);   // 收菜单
  await v2.flush();
  v2.content().all("button").find((b) => b.textContent === "完成").click();
  await v2.flush();
  assert.equal(tool2("batch"), null, "退出管理态：批量入口撤下");
  assert.ok(!pick2(A), "勾选按钮撤下");
});

/* ---------- 禁用原因读屏可达；过期说明被清掉；BLOCKED 数据源开关禁用 ---------- */
test("[V4-A11Y] every disabled control exposes its reason to assistive tech; stale notes are pruned; a BLOCKED provider switch is disabled", { timeout: 15000 }, async () => {
  const base = settingsData();
  const v = await boot({
    settings: () => snap("settings", settingsData({
      providers: base.providers.concat([
        Object.assign({}, base.providers[0], { id: "jin10", name: { zh: "金十数据", en: "Jin10" }, admission: "BLOCKED", enabled: false, registered: false, gateReason: "admission", consentRecorded: false }),
      ]),
    })),
  });
  v.toolButton("settings").click();
  await v.flush();
  // 开关的可读名称取 sourceNames（快照 meta），没有登记名时回落 providerId
  const sw = () => v.content().all("button").find((b) => b.getAttribute("aria-label") === "jin10" && b.getAttribute("role") === "switch");
  assert.ok(sw(), "BLOCKED 源也有开关行（如实列出）");
  assert.equal(sw().disabled, true, "BLOCKED 源开关禁用");
  assert.ok((noteText(v, sw()) || "").includes("准入"), "禁用原因（未通过准入）可被读屏读到：" + noteText(v, sw()));
  assert.equal(sw().getAttribute("aria-checked"), "false", "BLOCKED 源未启用");
  sw().click();   // 夹具的 click 不认 disabled：真浏览器点不了；这里证明处理器本身也不放行
  await v.flush();
  assert.equal(v.actions().filter((a) => a.action === "provider.set" && a.providerId === "jin10").length, 0, "处理器对 BLOCKED 源直接返回，不发 provider.set");
  // 凭据保存：长度门的原因随输入出现/消失
  const save = () => btnByLabel(v.content(), "保存");
  assert.equal(save().disabled, true, "空草稿禁用");
  assert.ok((noteText(v, save()) || "").includes("8–4096"), "原因锚点文字");
  const pw = v.content().querySelector('[data-pkey="cred:tickflow"]');
  pw.value = "tok-12345678";
  pw.fire("input", { target: pw });
  assert.equal(save().disabled, false, "合法长度可点");
  assert.equal(save().getAttribute("aria-describedby"), null, "可点后不再挂禁用原因");
  // 恢复默认：确认门的原因；勾选后撤掉
  const resetBtn = () => btnByLabel(v.content(), "恢复默认设置");
  assert.ok((noteText(v, resetBtn()) || "").includes("先勾选"), "重置按钮的禁用原因");
  const chk = v.content().all("input").find((i) => i.getAttribute("type") === "checkbox");
  chk.checked = true;
  chk.fire("change", { target: chk });
  await v.flush();
  assert.equal(resetBtn().disabled, false, "勾选后可点");
  assert.equal(resetBtn().getAttribute("aria-describedby"), null, "可点后撤掉原因锚点");
  // 离开设置页：没人引用的说明被清掉，不留读屏噪音
  v.navButton("market").click();
  await v.flush();
  const notesNow = v.get("mktNotes").children.map((n) => n.textContent);
  assert.deepEqual(notesNow, [], "离开设置页后原因锚点清零");
  // 导入确认门：预览通过前禁用并带原因，通过后可点
  const v2 = await boot({
    action: (input) => {
      if (input.action === "watch.import.preview") return { ok: true, data: { token: "tok-1", summary: { items: 1, highFreq: 0, groups: 0, unknownIds: [], rejected: [] } } };
      return { ok: true, data: {} };
    },
  });
  v2.navButton("watch").click();
  await v2.flush();
  btnByLabel(v2.content(), "更多操作").click();
  await v2.flush();
  v2.overlay().all("button").find((b) => b.textContent === "导入 JSON").click();
  await v2.flush();
  const confirm = () => v2.overlay().all("button").find((b) => b.textContent === "确认导入");
  assert.equal(confirm().disabled, true, "预览前确认禁用");
  assert.ok((noteText(v2, confirm()) || "").includes("先预览"), "原因：先预览并校验通过");
  v2.overlay().querySelector('[data-pkey="import-json"]').value = "{}";
  v2.overlay().all("button").find((b) => b.textContent === "预览").click();
  await v2.flush();
  assert.equal(confirm().disabled, false, "预览通过后可确认");
  assert.equal(confirm().getAttribute("aria-describedby"), null, "撤掉原因锚点");
  assert.deepEqual(v2.get("mktNotes").children.map((n) => n.textContent), [], "没有悬空的原因说明");
});

/* ---------- 变异自证后的补测：对比图同窗口／换缩放回到最新／到头不重渲／全不选／批量只带仍在列表的 id ---------- */
test("[V4-ZOOM-CMP] the compare chart shares the zoom window (normalization base unchanged); a zoom change restarts from the latest; panning at the latest does not re-render", { timeout: 15000 }, async () => {
  const cmpPoints = Array.from({ length: 16 }, (_, i) => ({ timestamp: T0 - (15 - i) * MIN, a: 100 + i, b: 100 + i * 0.5 }));
  const v = await boot({
    detail: (input) => snap("detail",
      detailData(input.params.instrumentId, input.params.period || "intraday", {
        top: { compare: input.params.compare
          ? { instrumentId: input.params.compare, ok: true, baseTimestamp: cmpPoints[0].timestamp, points: cmpPoints,
            source: { providerId: "sina", fallbackFrom: [] }, timing: timing(), quality: quality(), error: null }
          : null },
      }),
      { queryKey: "detail|" + (input.params.compare || "") }),
  });
  rowNode(v, A).click();
  await v.flush();
  v.content().querySelector('[data-tool="compare"]').click();
  await v.flush();
  v.overlay().querySelectorAll("[data-asset-select]").find((b) => b.getAttribute("data-asset-select") === B).click();
  await v.flush();
  const ctl = (k) => v.content().querySelector('[data-view="' + k + '"]');
  const main = () => v.content().querySelector("canvas.chart");
  const lineTos = () => main().ctxOps.filter((o) => o[0] === "lineTo").length;
  const cmpLegend = () => v.content().querySelector(".chart-legend").all("span").map((x) => x.textContent).filter((x) => x.indexOf("对比 ·") === 0)[0];
  assert.equal(lineTos(), 36, "完整序列：网格 5＋两条 16 点线各 15＋100 基准 1");
  const legendBefore = cmpLegend();
  assert.ok(legendBefore && legendBefore.includes("+15.00%") && legendBefore.includes("+7.50%"), "对比图例带双方区间涨跌（以序列起点为基准：100→115、100→107.5）：" + legendBefore);
  ctl("in").click();
  await v.flush();
  // 窗口内两条线各 7 条连线＋网格 5；100 基准线不在窗口纵轴范围内（108–115）所以不画
  assert.equal(lineTos(), 19, "放大后对比图只画窗口内 8 点（两条线各 7 条连线）——与主图同一窗口");
  assert.equal(cmpLegend(), legendBefore, "归一化基准不随窗口变（区间涨跌仍从序列起点算）");
  ctl("out").click();
  await v.flush();
  assert.equal(lineTos(), 36, "缩回完整序列");
  // 换缩放回到最新一段：平移后缩放，向右（更新）按钮回禁用
  ctl("in").click();
  await v.flush();
  ctl("left").click();
  await v.flush();
  assert.equal(ctl("right").disabled, false, "平移后可向右回去");
  ctl("out").click();
  await v.flush();
  assert.equal(ctl("right").disabled, true, "缩回 1×：平移归零");
  ctl("in").click();
  await v.flush();
  assert.equal(ctl("right").disabled, true, "再放大：从最新一段看起（不继承平移）");
  // 已在最新一处再往右平移：状态不变、不重渲（画布节点还是同一个）
  const nodeBefore = main();
  main().focus();
  assert.equal(fireKey(v, main(), "ArrowRight", { shiftKey: true }), true, "Shift+→ 被处理");
  await v.flush();
  assert.equal(main(), nodeBefore, "到头不重渲");
  assert.equal(ctl("right").disabled, true, "平移状态没有变成负数");
});

test("[V4-BATCH2] select-none clears every tick; the batch only carries ids still listed; the system group is not an add target", { timeout: 15000 }, async () => {
  const receipts = [];
  const items = [
    row(A, "XAUUSD", "现货黄金", 2391.5, 0.42),
    row(B, "USDJPY", "美元/日元", 151.2, -0.31, { groups: ["metals"] }),
  ];
  const v = await boot({
    watch: (input) => snap("watch", watchData(input.params.group === "metals" ? [items[1]] : items, { group: input.params.group || "all" }),
      { queryKey: "watch|" + (input.params.group || "all") }),
    action: (input) => { receipts.push(input); return { ok: true, data: { op: input.op, affected: input.instrumentIds.length } }; },
  });
  v.navButton("watch").click();
  await v.flush();
  btnByLabel(v.content(), "更多操作").click();
  await v.flush();
  v.overlay().all("button").find((b) => b.textContent === "管理").click();
  await v.flush();
  const tool = (k) => v.content().querySelector('[data-tool="' + k + '"]');
  const pickOf = (id) => rowNode(v, id).all("button").find((b) => /^(选择|取消选择) /.test(b.getAttribute("aria-label") || ""));
  tool("select-all").click();
  await v.flush();
  assert.equal(tool("batch").textContent, "批量操作（2）", "全选");
  tool("select-all").click();   // 此时按钮是「全不选」
  await v.flush();
  assert.equal(tool("batch").disabled, true, "全不选：清空后批量操作回禁用");
  assert.equal(tool("select-all").textContent, "全选", "按钮回到「全选」");
  assert.equal(pickOf(A).getAttribute("aria-pressed"), "false", "黄金行勾选清空");
  assert.equal(pickOf(B).getAttribute("aria-pressed"), "false", "日元行勾选清空");
  // 勾选两项后切到只剩一行的分组：批量只带仍在列表里的那一项
  tool("select-all").click();
  await v.flush();
  v.content().querySelector(".chips").all("button").find((b) => b.textContent === "贵金属").click();
  await v.flush();
  assert.equal(tool("batch").textContent, "批量操作（1）", "切分组后只算仍在列表里的已勾选项");
  tool("batch").click();
  await v.flush();
  assert.equal(v.overlay().all("button").some((b) => b.textContent === "全部" || b.textContent === "all"), false, "批量菜单里没有系统组入口");
  v.overlay().all("button").find((b) => b.textContent === "加入分组…").click();
  await v.flush();
  assert.equal(v.overlay().all("button").some((b) => b.textContent === "全部" || b.textContent === "all"), false, "分组选择弹层不列系统组「全部」");
  v.overlay().all("button").find((b) => b.textContent === "贵金属").click();
  await v.flush();
  assert.deepEqual(receipts.filter((r) => r.action === "watch.batch"),
    [{ action: "watch.batch", instrumentIds: [B], op: "group.assign", groupId: "metals" }], "只提交仍在列表里的那一项");
});

/* ============================ 第六批（2026-12-10）：S5/S6 视图审计修复（先红后绿） ============================ */
const FOCUS_TAGS = ["BUTTON", "INPUT", "SELECT", "TEXTAREA"];
// 页面内全部可聚焦控件（未禁用的按钮/输入/选择/文本域）：头栏＋导航＋内容区＋弹层
function focusablesOf(v) {
  const out = [];
  [v.els.head, v.els.nav, v.content(), v.overlay()].forEach((root) => {
    root.all().forEach((n) => {
      if (FOCUS_TAGS.indexOf(n.tagName) >= 0 && !n.disabled && n.getAttribute("type") !== "hidden") out.push(n);
    });
  });
  return out;
}
// 每个可聚焦控件都要有、且页面内唯一的焦点键（R10）：缺键＝重渲后焦点丢回 body；重键＝焦点落到别的控件
function assertKeys(v, label) {
  const missing = [];
  const seen = new Map();
  focusablesOf(v).forEach((n) => {
    const k = n.getAttribute("data-pkey");
    if (!k) missing.push(n.tagName.toLowerCase() + "[" + (n.getAttribute("aria-label") || n.getAttribute("data-tool") || String(n.textContent).slice(0, 8)) + "]");
    else seen.set(k, (seen.get(k) || 0) + 1);
  });
  assert.equal(missing.length, 0, label + "：可聚焦控件缺焦点键 → " + missing.join(", "));
  assert.equal(Array.from(seen.keys()).filter((k) => seen.get(k) > 1).length, 0,
    label + "：焦点键重复 → " + Array.from(seen.keys()).filter((k) => seen.get(k) > 1).join(", "));
}
const dkey = (ts) => { const d = new Date(ts); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
// 生产形状：挂载只给日历分节填分节级 quality/timing/source，其余分节这三个是 null（snap() 会把 null 换成缺省值，这里显式覆盖）
const prodFrame = (s) => Object.assign(s, { quality: null, timing: null, source: null });
// 相对本地日历日的多事件夹具（故意乱序给：视图负责按时间排、按本地日期分组）
function calendarRich() {
  const base = calendarData().events[0];
  const day0 = new Date();
  day0.setHours(0, 0, 0, 0);
  const at = (dayOffset, h, m) => { const d = new Date(day0.getTime()); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d.getTime(); };
  const ev = (id, scheduledAt, title, importance, extra) => Object.assign({}, base,
    { id, scheduledAt, title, titleEn: title, importance, timeVerified: true }, extra || {});
  const events = [
    ev("e-m1", at(1, 9, 0), "FOMC 决议", 5),
    ev("e-t2", at(0, 23, 58), "日本央行决议", 3, { country: "JP" }),
    ev("e-l1", at(3, 9, 0), "欧元区 CPI", 2, { country: "EU" }),
    ev("e-t1", at(0, 23, 59), "美国 CPI", 5),
  ];
  const future = events.filter((e) => e.scheduledAt > Date.now()).sort((a, b) => a.scheduledAt - b.scheduledAt);
  return Object.assign(calendarData(), { events, nextEvent: future[0] || null,
    countries: [{ id: "US", count: 1 }, { id: "JP", count: 1 }, { id: "EU", count: 1 }] });
}

test("[V4-PKEY] every focusable control on every page, menu and dialog carries a unique focus key (R10: focus survives a full re-render and never lands on another row)", { timeout: 60000 }, async () => {
  const rich = {
    calendar: () => snap("calendar", calendarRich()),
    news: () => snap("news", {
      streams: [{ providerId: "eastmoney", items: [newsRow("n1"), newsRow("n2", { importance: 3 })], cursor: "c1", hasMore: true, reset: false, error: null, timing: timing(), quality: quality() }],
      items: [newsRow("n1"), newsRow("n2", { importance: 3 })],
      sources: [{ providerId: "eastmoney", available: true, reason: null }], search: null }),
    settings: () => { const sd = settingsData(); sd.chipModes = ["fixed", "compact", "detail", "rotate", "hidden"]; return snap("settings", sd); },
  };
  for (const width of [1440, 1280, 360]) {
    for (const page of ["market", "watch", "calendar", "news", "alerts", "settings", "diagnostics"]) {
      const v = await boot(rich, { width });
      if (["watch", "calendar", "news", "alerts"].indexOf(page) >= 0) v.navButton(page).click();
      else if (page === "settings") v.toolButton("settings").click();
      else if (page === "diagnostics") { v.toolButton("settings").click(); await v.flush(); btnByLabel(v.content(), "运行诊断 ›").click(); }
      await v.flush();
      assertKeys(v, width + " " + page);
    }
  }
  // 弹层与菜单
  const v = await boot(rich);
  v.navButton("watch").click();
  await v.flush();
  btnByLabel(v.content(), "更多操作").click();
  await v.flush();
  assertKeys(v, "自选页更多菜单");
  v.overlay().all("button").find((b) => b.textContent === "管理").click();
  await v.flush();
  assertKeys(v, "自选管理态（行内上移/下移/高频/移除）");
  const v2 = await boot(rich);
  v2.navButton("alerts").click();
  await v2.flush();
  v2.content().querySelector('[data-tool="alert-new"]').click();
  await v2.flush();
  assertKeys(v2, "预警创建弹层");
  const v3 = await boot(rich);
  v3.navButton("watch").click();
  await v3.flush();
  btnByLabel(v3.content(), "更多操作").click();
  await v3.flush();
  v3.overlay().all("button").find((b) => b.textContent === "导入 JSON").click();
  await v3.flush();
  assertKeys(v3, "导入弹层");
  // 离线查找：同一条资讯同时出现在时间轴与离线结果里（焦点键必须带位置，否则重键）
  const v4 = await boot(rich);
  v4.navButton("news").click();
  await v4.flush();
  const kw = v4.content().querySelector('[data-pkey="news-search"]');
  kw.value = "标题";
  kw.fire("input", { target: kw });
  v4.content().querySelector('[data-tool="news-offline"]').click();
  await v4.flush();
  assert.equal(v4.content().querySelectorAll("[data-news-id]").length, 4, "两条资讯各出现两次（时间轴＋离线结果）");
  assertKeys(v4, "资讯页离线查找（同条两处出现）");
});

test("[V4-FOCUS-ROW] a full re-render brings focus back to the same row's control, not the first row's", { timeout: 15000 }, async () => {
  const v = await boot({ calendar: () => snap("calendar", calendarRich()) });
  v.navButton("calendar").click();
  await v.flush();
  const rows = () => v.content().querySelectorAll("[data-event-id]");
  const target = rows()[1].getAttribute("data-event-id");
  const btn = rows()[1].all("button").find((b) => b.getAttribute("data-tool") === "event-bell");
  assert.ok(btn, "第二条事件的提醒按钮");
  btn.focus();
  const firstBefore = rows()[0];
  v.fireResource();                                   // 数据更新 → 合并重拉 → 整页重渲
  const redone = await v.until(() => rows()[0] && rows()[0] !== firstBefore, 8000);
  assert.ok(redone, "合并重拉后整页重渲了");
  const act = v.doc.activeElement;
  assert.ok(act && act.getAttribute, "焦点没有丢回 body");
  assert.equal(act.getAttribute("data-tool"), "event-bell", "焦点回到同类控件");
  assert.equal(act.closest("[data-event-id]").getAttribute("data-event-id"), target, "回到的是同一条事件的那一个");
});

test("[V4-CAL-GROUP] the calendar groups events by local day (今天/明天 labelled, then the date) in time order and offers 今日/明日 quick filters — all local, zero network", { timeout: 15000 }, async () => {
  const v = await boot({ calendar: () => snap("calendar", calendarRich()) });
  v.navButton("calendar").click();
  await v.flush();
  const order = () => v.content().querySelectorAll("[data-event-id]").map((n) => n.getAttribute("data-event-id"));
  const heads = () => v.content().querySelectorAll("[data-cal-dayhead]");
  assert.deepEqual(order(), ["e-t2", "e-t1", "e-m1", "e-l1"], "按时间先后排列（夹具故意乱序给）");
  assert.equal(heads().length, 3, "按本地日期分组：今天／明天／第 4 天");
  assert.ok(heads()[0].text().includes("今天") && heads()[1].text().includes("明天"), "今天与明天有专门标注：" + heads()[0].text() + " / " + heads()[1].text());
  assert.equal(heads()[0].getAttribute("data-cal-dayhead"), dkey(Date.now()), "组头带本地日期键");
  const snapsBefore = v.snapshots().length;
  v.content().querySelector('[data-cal-preset="tomorrow"]').click();
  await v.flush();
  assert.deepEqual(order(), ["e-m1"], "明日：只剩明天的事件");
  assert.equal(heads().length, 1);
  v.content().querySelector('[data-cal-preset="today"]').click();
  await v.flush();
  assert.deepEqual(order(), ["e-t2", "e-t1"], "今日：只剩今天的事件");
  v.content().querySelector('[data-cal-preset="all"]').click();
  await v.flush();
  assert.equal(order().length, 4, "全部日期");
  assert.equal(v.snapshots().length, snapsBefore, "快捷筛选不触发网络（本地筛选）");
});

test("[V4-CAL-IME] the keyword box filters locally without re-rendering the page: the input node keeps identity and focus (IME composition is not interrupted) and composition text is not filtered until it ends", { timeout: 15000 }, async () => {
  const v = await boot({ calendar: () => snap("calendar", calendarRich()) });
  v.navButton("calendar").click();
  await v.flush();
  const snapsBefore = v.snapshots().length;
  const order = () => v.content().querySelectorAll("[data-event-id]").map((n) => n.getAttribute("data-event-id"));
  const qIn = v.content().querySelector('[data-pkey="cal-q"]');
  assert.ok(qIn, "关键词输入框");
  qIn.focus();
  qIn.value = "CPI";
  qIn.fire("input", { target: qIn });
  await v.flush();
  assert.deepEqual(order(), ["e-t1", "e-l1"], "本地关键词命中两场 CPI");
  assert.equal(v.content().querySelector('[data-pkey="cal-q"]'), qIn, "输入框没有被整页重渲换掉（节点同一）");
  assert.equal(v.doc.activeElement, qIn, "焦点仍在输入框");
  // 输入法组合中：拼音字母还在候选，不按半截字母筛；组合结束按最终文本筛
  qIn.fire("compositionstart", { target: qIn });
  qIn.value = "ribe";
  qIn.fire("input", { target: qIn });
  await v.flush();
  assert.deepEqual(order(), ["e-t1", "e-l1"], "组合中不按拼音字母筛（列表不变）");
  assert.equal(v.content().querySelector('[data-pkey="cal-q"]'), qIn, "组合中不换输入框");
  qIn.value = "央行";
  qIn.fire("compositionend", { target: qIn });
  await v.flush();
  assert.deepEqual(order(), ["e-t2"], "组合结束按最终文本筛");
  qIn.fire("input", { target: qIn });
  await v.flush();
  assert.deepEqual(order(), ["e-t2"]);
  assert.equal(v.content().querySelector('[data-pkey="cal-q"]'), qIn, "全程没有换过输入框");
  // 无匹配要说清是筛选造成的，不是窗口里没有事件
  qIn.value = "不存在的关键词";
  qIn.fire("input", { target: qIn });
  await v.flush();
  assert.equal(order().length, 0);
  assert.ok(v.content().text().includes("筛选"), "无匹配文案指向筛选条件");
  assert.equal(v.snapshots().length, snapsBefore, "关键词筛选零网络");
});

test("[V4-CAL-TIME] when the next event's time arrives the calendar is refreshed exactly once more (status and next event move on); a hidden page never refreshes", { timeout: 20000 }, async () => {
  const cal = calendarRich();
  cal.nextEvent = Object.assign({}, cal.events[0], { scheduledAt: Date.now() + 1500 });
  const v = await boot({ calendar: () => snap("calendar", cal) });
  v.navButton("calendar").click();
  await v.flush();
  const refreshes = () => v.actions().filter((a) => a.action === "refresh" && a.scope === "calendar").length;
  assert.ok(await v.until(() => refreshes() >= 1, 5000), "≤30 分钟的临近事件：进场先提前重拉一次（R11）");
  assert.ok(await v.until(() => refreshes() >= 2, 6000), "时点到了：补拉一次（事件状态与下一事件前移）");
  const mark = Date.now();
  await v.until(() => Date.now() - mark > 3200, 6000);     // 再走几拍页面钟
  assert.equal(refreshes(), 2, "同一事件到点只补拉一次，不重复");
  // 页面隐藏：页面钟不推进，不发任何重拉
  const cal2 = calendarRich();
  cal2.nextEvent = Object.assign({}, cal2.events[0], { scheduledAt: Date.now() + 1300 });
  const v2 = await boot({ calendar: () => snap("calendar", cal2) });
  v2.navButton("calendar").click();
  v2.setVisibility("hidden");
  await v2.flush();
  const t0 = Date.now();
  await v2.until(() => Date.now() - t0 > 3500, 7000);
  assert.equal(v2.actions().filter((a) => a.action === "refresh").length, 0, "隐藏期间零重拉");
});

test("[V4-IME-DEFER] a full re-render is deferred while an input is mid-IME-composition and runs right after compositionend (focus, value and caret restored)", { timeout: 15000 }, async () => {
  const v = await boot();
  v.navButton("news").click();
  await v.flush();
  const sIn = v.content().querySelector('[data-pkey="news-search"]');
  sIn.focus();
  sIn.fire("compositionstart", { target: sIn });
  sIn.value = "huang";
  sIn.fire("input", { target: sIn });
  const before = v.snapshots().filter((c) => c.section === "news").length;
  v.fireResource();                                   // 数据更新 → 合并重拉（回包已处理）
  assert.ok(await v.until(() => v.snapshots().filter((c) => c.section === "news").length > before, 8000), "合并重拉已发出");
  await v.flush();
  await v.flush();
  assert.equal(v.content().querySelector('[data-pkey="news-search"]'), sIn, "组合期间不换输入框（换了就打断输入法）");
  assert.equal(v.doc.activeElement, sIn);
  sIn.value = "黄金";
  sIn.fire("compositionend", { target: sIn });
  sIn.fire("input", { target: sIn });
  const redone = await v.until(() => v.content().querySelector('[data-pkey="news-search"]') !== sIn, 4000);
  assert.ok(redone, "组合结束后补做那次重渲");
  const now = v.content().querySelector('[data-pkey="news-search"]');
  assert.notEqual(now, sIn);
  assert.equal(now.value, "黄金", "补渲后输入值保留");
  assert.equal(v.doc.activeElement, now, "焦点回到新的输入框");
});

test("[V4-NEWS-IMP] the news page has a 重要 tab (importance ≥ 3) with stars on rows; it is disabled with a reason while no loaded item carries a rating", { timeout: 15000 }, async () => {
  const feed = (items) => snap("news", {
    streams: [{ providerId: "eastmoney", items, cursor: null, hasMore: false, reset: false, error: null, timing: timing(), quality: quality() }],
    items, sources: [{ providerId: "eastmoney", available: true, reason: null }], search: null });
  const v = await boot({ news: () => feed([newsRow("n1"), newsRow("n2", { importance: 3 }), newsRow("n3", { importance: 5 }), newsRow("n4", { importance: 1 })]) });
  v.navButton("news").click();
  await v.flush();
  const ids = () => v.content().querySelectorAll("[data-news-id]").map((n) => n.getAttribute("data-news-id"));
  assert.deepEqual(ids(), ["n1", "n2", "n3", "n4"], "全部页签不按重要性筛");
  const tab = v.content().querySelector('[data-news-tab="imp"]');
  assert.ok(tab, "有「重要」页签");
  assert.equal(tab.disabled, false);
  assert.ok(v.content().querySelector('[data-news-id="n3"]').text().includes("★★★★★"), "5 星评级行上显示");
  assert.ok(v.content().querySelector('[data-news-id="n2"]').text().includes("★★★"), "3 星评级行上显示");
  tab.click();
  await v.flush();
  assert.deepEqual(ids(), ["n2", "n3"], "重要页签＝重要性 ≥ 3 星");
  // 没有任何评级：页签禁用并说明（不留点了只是空白的入口）
  const v2 = await boot({ news: () => feed([newsRow("n1"), newsRow("n5")]) });
  v2.navButton("news").click();
  await v2.flush();
  const tab2 = v2.content().querySelector('[data-news-tab="imp"]');
  assert.equal(tab2.disabled, true, "无评级时「重要」页签禁用");
  assert.ok(tab2.title.includes("重要性"), "禁用原因提到重要性：" + tab2.title);
  assert.ok(tab2.getAttribute("aria-describedby"), "读屏能读到原因");
});

test("[V4-NEWS-SEARCH] online search shows an in-flight state, discards the reply of a replaced keyword, pages by cursor exactly once per click", { timeout: 20000 }, async () => {
  const first = deferred();
  const pageMore = deferred();
  let calls = [];
  const okSearch = (items, cursor, hasMore) => ({ status: "ok", items, cursor, hasMore, sources: [], error: null, timing: timing(), quality: quality() });
  const v = await boot({
    news: (input) => {
      const p = input.params || {};
      if (p.search) {
        calls.push(p.search);
        const n = calls.length;
        const body = { streams: [], items: [newsRow("n1")], sources: [], search: okSearch([newsRow("s" + n)], n === 2 ? "cur2" : null, n === 2) };
        return (n === 1 ? first : n === 3 ? pageMore : Promise.resolve()).then(() => snap("news", body, { queryKey: "news|s" + n }));
      }
      return snap("news", { streams: [], items: [newsRow("n1")], sources: [], search: null });
    },
  });
  v.navButton("news").click();
  await v.flush();
  const sIn = v.content().querySelector('[data-pkey="news-search"]');
  sIn.value = "黄金";
  sIn.fire("keydown", { key: "Enter" });
  await v.flush();
  assert.equal(calls.length, 1, "回车才发");
  assert.ok(v.content().text().includes("检索中"), "在途状态可见");
  // 改了词没再回车：旧词的在途回包作废（发出检索时页面重渲过，输入要落在当前输入框上）
  const sIn2 = v.content().querySelector('[data-pkey="news-search"]');
  assert.notEqual(sIn2, sIn, "发出检索后页面已重渲");
  sIn2.value = "美元";
  sIn2.fire("input", { target: sIn2 });
  await v.flush();
  assert.equal(v.content().text().includes("检索中"), false, "改词即取消：在途状态撤下");
  first.resolve();
  await v.flush();
  await v.flush();
  assert.equal(v.content().querySelector('[data-news-id="s1"]'), null, "被替换的关键词的回包丢弃");
  sIn2.fire("keydown", { key: "Enter" });
  await v.flush();
  await v.flush();
  assert.ok(v.content().querySelector('[data-news-id="s2"]'), "新词的结果落地");
  // 游标翻页：在途期间重复点击只发一次
  const more = v.content().querySelector('[data-pkey="news-search-more"]');
  assert.ok(more, "hasMore → 有加载更多");
  more.click();
  more.click();
  await v.flush();
  assert.equal(calls.length, 3, "在途期间重复点击只发一次翻页");
  assert.deepEqual({ keyword: calls[2].keyword, cursor: calls[2].cursor }, { keyword: "美元", cursor: "cur2" }, "翻页带关键词＋游标");
  pageMore.resolve();
  await v.flush();
  await v.flush();
  assert.ok(v.content().querySelector('[data-news-id="s2"]') && v.content().querySelector('[data-news-id="s3"]'), "翻页结果追加在上一页之后");
  assert.equal(v.content().querySelector('[data-pkey="news-search-more"]'), null, "没有下一页了：入口收起");
});

test("[V4-NEWS-LOADMORE] load-more is single-flight and a cursor reply only replaces the streams it lists: another stream's failure and retry entry survive", { timeout: 20000 }, async () => {
  const more = deferred();
  let moreCalls = 0;
  const v = await boot({
    news: (input) => {
      const p = input.params || {};
      if (p.cursors) {
        moreCalls += 1;
        return more.then(() => snap("news", {
          streams: [{ providerId: "eastmoney", items: [newsRow("n9")], cursor: null, hasMore: false, reset: false, error: null, timing: timing(), quality: quality() }],
          items: [newsRow("n9")], sources: [{ providerId: "eastmoney", available: true, reason: null }, { providerId: "finnhub", available: false, reason: "credential" }], search: null,
        }, { queryKey: "news|more" }));
      }
      return snap("news", {
        streams: [
          { providerId: "eastmoney", items: [newsRow("n1")], cursor: "c1", hasMore: true, reset: false, error: null, timing: timing(), quality: quality() },
          { providerId: "finnhub", items: [], cursor: "b0", hasMore: false, reset: false, error: { code: "network" }, timing: timing(), quality: quality() },
          { providerId: "cls", items: [], cursor: null, hasMore: false, reset: false, error: { code: "timeout" }, timing: timing(), quality: quality() },
        ],
        items: [newsRow("n1")],
        sources: [{ providerId: "eastmoney", available: true, reason: null }, { providerId: "finnhub", available: false, reason: "credential" },
          { providerId: "cls", available: false, reason: "credential" }], search: null,
      });
    },
  });
  v.navButton("news").click();
  await v.flush();
  const btn = v.content().querySelector('[data-tool="news-more"]');
  assert.ok(btn, "有可续的流 → 加载更多");
  btn.click();
  btn.click();
  await v.flush();
  assert.equal(moreCalls, 1, "在途期间重复点击只发一次");
  more.resolve();
  await v.flush();
  await v.flush();
  assert.ok(v.content().querySelector('[data-news-id="n9"]'), "续页条目并入");
  assert.ok(v.content().querySelector('[data-news-stream="finnhub"]'), "回包只列了 eastmoney：finnhub 的失败行仍在（流状态按源合并，不整表替换）");
  assert.equal(v.content().querySelectorAll('[data-tool="news-retry"]').length, 2, "两条失败流的重试入口都在");
  assertKeys(v, "资讯页两条失败流");
  assert.equal(v.content().querySelector('[data-tool="news-more"]'), null, "eastmoney 没有下一页了");
});

test("[V4-NEWS-SOURCE] the source filter is a keyed select that filters the timeline locally; unavailable sources are listed with their reason and not selectable", { timeout: 15000 }, async () => {
  const items = [newsRow("a1", { providerId: "eastmoney" }), newsRow("b1", { providerId: "cls" })];
  const v = await boot({ news: () => snap("news", {
    streams: [
      { providerId: "eastmoney", items: [items[0]], cursor: null, hasMore: false, reset: false, error: null, timing: timing(), quality: quality() },
      { providerId: "cls", items: [items[1]], cursor: null, hasMore: false, reset: false, error: null, timing: timing(), quality: quality() },
    ],
    items, sources: [{ providerId: "eastmoney", available: true, reason: null }, { providerId: "cls", available: true, reason: null },
      { providerId: "finnhub", available: false, reason: "credential" }], search: null }) });
  v.navButton("news").click();
  await v.flush();
  const ids = () => v.content().querySelectorAll("[data-news-id]").map((n) => n.getAttribute("data-news-id"));
  assert.deepEqual(ids(), ["a1", "b1"]);
  const sel = v.content().querySelector('[data-pkey="news-source"]');
  assert.ok(sel, "来源筛选带焦点键");
  const blocked = sel.all("option").find((o) => o.value === "finnhub");
  assert.equal(blocked.disabled, true, "不可用源不可选");
  assert.ok(blocked.textContent.includes("未设置凭据"), "原因用人话写在文案里：" + blocked.textContent);
  assert.equal(blocked.textContent.includes("credential"), false, "不露内部码（契约 §7：码先过词典再上屏）");
  sel.value = "cls";
  sel.fire("change", { target: sel });
  await v.flush();
  assert.deepEqual(ids(), ["b1"], "只看所选来源");
});

test("[V4-ALERTS2] quiet hours save per field and reject impossible times; history names the suppression reason in words; the pet switch is an honest disabled row", { timeout: 15000 }, async () => {
  const receipts = [];
  const data = alertsData();
  data.history = [
    { at: T0, ruleId: "r1", title: "黄金 · 向上穿越 2,400", type: "price_cross_up", status: "suppressed", suppressedReason: "quiet-hours", price: null },
    { at: T0, ruleId: "r1", title: "黄金 · 向上穿越 2,400", type: "price_cross_up", status: "suppressed", suppressedReason: "rate-limited", price: null },
    { at: T0, ruleId: "r1", title: "黄金 · 向上穿越 2,400", type: "price_cross_up", status: "suppressed", suppressedReason: "duplicate", price: null },
  ];
  const v = await boot({ action: (input) => { receipts.push(input); return { ok: true, data: {} }; }, alerts: () => snap("alerts", data) });
  v.navButton("alerts").click();
  await v.flush();
  const txt = v.content().text();
  assert.ok(txt.includes("静默时段内") && txt.includes("限速") && txt.includes("重复"), "抑制原因按人话显示：" + txt.slice(-160));
  assert.equal(txt.includes("quiet-hours") || txt.includes("rate-limited"), false, "不露内部代码");
  // 宠物通知：通道未接通 → 禁用的开关＋原因（点了不发请求）
  const pet = v.content().querySelector('[data-pkey="alert-pet"]');
  assert.ok(pet, "宠物通知行");
  assert.equal(pet.disabled, true, "通道未接通：开关禁用");
  assert.ok(pet.title.includes("未接通"), "禁用原因：" + pet.title);
  pet.click();
  await v.flush();
  assert.equal(receipts.filter((r) => r.action === "alert.settings" && "petNotifyEnabled" in r).length, 0, "不留能点开的假开关");
  // 静默时段：非法时刻不发；合法的按字段保存（跨午夜由挂载接受）
  const qs = v.content().querySelector('[data-pkey="alert-quiet-start"]');
  qs.value = "25:00";
  qs.fire("change", { target: qs });
  await v.flush();
  assert.equal(receipts.filter((r) => r.action === "alert.settings").length, 0, "非法时刻不发");
  qs.value = "23:30";
  qs.fire("change", { target: qs });
  await v.flush();
  assert.ok(receipts.some((r) => r.action === "alert.settings" && r.quietStart === "23:30"), "开始时刻可改");
  const qe = v.content().querySelector('[data-pkey="alert-quiet-end"]');
  qe.value = "06:30";
  qe.fire("change", { target: qe });
  await v.flush();
  assert.ok(receipts.some((r) => r.action === "alert.settings" && r.quietEnd === "06:30"), "结束时刻可改");
});

test("[V4-CHIP-ROTATE-LABEL] the Chip mode select names the rotate mode in the page language", { timeout: 15000 }, async () => {
  const sd = settingsData();
  sd.chipModes = ["fixed", "compact", "detail", "rotate", "hidden"];
  sd.config.market_chip_mode = "rotate";
  const v = await boot({ settings: () => snap("settings", sd) });
  v.toolButton("settings").click();
  await v.flush();
  const sel = v.content().querySelector('[data-pkey="set-chip-mode"]');
  const opt = sel.all("option").find((o) => o.value === "rotate");
  assert.ok(opt, "轮播档在选项里");
  assert.equal(opt.textContent, "轮播（已关注资产）");
  assert.equal(sel.value, "rotate", "当前档位选中");
  const enMeta = { locale: "en-US" };
  // 英文页＝宿主上下文是英文（挂载随宿主语言走，帧里的 meta.locale 与之一致）；只改帧的语言不算换语言，见 [V4-LANG-ATTR]
  const v2 = await boot({ settings: () => snap("settings", sd, { meta: enMeta }), alerts: () => snap("alerts", alertsData(), { meta: enMeta }) }, { locale: "en-US" });
  v2.toolButton("settings").click();
  await v2.flush();
  assert.equal(v2.doc.documentElement.lang, "en-US", "前提：英文页");
  assert.equal(v2.content().querySelector('[data-pkey="set-chip-mode"]').all("option").find((o) => o.value === "rotate").textContent, "Rotate (watched assets)");
});

test("[V4-DETAIL-STATUS] the detail price row says when the market status is unknown and when the quote is delayed / of unknown freshness, instead of a bare timestamp", { timeout: 15000 }, async () => {
  const mk = (q) => { const dd = detailData(A, "intraday"); dd.quality = q; return prodFrame(snap("detail", dd)); };
  const v = await boot({ detail: () => mk(quality({ freshness: "unknown", marketStatus: "unknown" })) });
  v.row(A).click();
  await v.flush();
  const txt = v.content().text();
  assert.ok(txt.includes("交易状态未知"), "未知市况有文案");
  assert.ok(txt.includes("时效未知"), "未知时效有文案");
  const v2 = await boot({ detail: () => mk(quality({ freshness: "delayed", marketStatus: "pre-market" })) });   // 引擎 marketStateOf 的真实取值是 pre-market（夹具以前喂 V3 的 pre）
  v2.row(A).click();
  await v2.flush();
  assert.ok(v2.content().text().includes("延迟行情") && v2.content().text().includes("盘前"), "延迟行情＋盘前都有标注");
  const v3 = await boot();
  v3.row(A).click();
  await v3.flush();
  assert.equal(v3.content().text().includes("时效未知"), false, "实时样本不加时效标注");
});

test("[V4-DETAIL-SRCLINE] with the production frame shape (section-level source/timing/quality null, the quote block carries them in data) the detail page names its source, time and freshness", { timeout: 15000 }, async () => {
  const dd = detailData(A, "intraday");
  dd.quality = quality({ freshness: "delayed", marketStatus: "pre-market" });
  dd.source = { providerId: "tencent", fallbackFrom: ["sina"] };
  dd.timing = timing(T0);
  const prod = (over) => Object.assign(prodFrame(snap("detail", dd)), over || {});
  const v = await boot({ detail: () => prod() });
  v.row(A).click();
  await v.flush();
  const line = v.content().querySelector(".src-line");
  assert.ok(line, "来源 · 时间行");
  assert.ok(line.text().includes("腾讯财经"), "来源取 data.source：" + line.text());
  const at = new Date(T0);
  const hhmmss = [at.getHours(), at.getMinutes(), at.getSeconds()].map((x) => String(x).padStart(2, "0")).join(":");
  assert.ok(line.text().includes(hhmmss), "时间取 data.timing：" + line.text());
  assert.ok(line.querySelector("[data-src-fresh]").textContent === "延迟", "时效取 data.quality");
  const txt = v.content().text();
  assert.ok(txt.includes("延迟行情") && txt.includes("盘前"), "价格行状态同样取 data.quality");
  // 保底：data.error 与报价并存 → 过期警示照出
  const dd2 = detailData(A, "intraday");
  dd2.quality = quality({ freshness: "stale", marketStatus: "unknown" });
  dd2.timing = timing(T0 - 30 * MIN);
  const v2 = await boot({ detail: () => prodFrame(snap("detail", dd2)) });
  v2.row(A).click();
  await v2.flush();
  assert.ok(v2.content().text().includes("过期数据 · 保底显示"), "保底报价带过期警示（R03）");
  assert.equal(v2.content().querySelector(".price").textContent.replace(/,/g, ""), "2391.50", "保底报价照常");
});

test("[V4-STATUS-ROWS] with the production frame shape the status bar derives its state from the rows: live, all-last-good (+banner), partly last-good, and honest unknown", { timeout: 15000 }, async () => {
  const mk = (frs, at) => prodFrame(snap("market", marketData(frs.map((fr, i) => row(i === 0 ? A : B, i === 0 ? "XAUUSD" : "USDJPY", i === 0 ? "现货黄金" : "美元/日元", 2391.5 - i, 0.42 - i,
    { quality: quality(fr ? { freshness: fr } : { freshness: undefined }), timing: timing(at) })))));
  const statusOf = (over) => boot({ market: () => over }).then(async (v) => {
    await v.flush();
    return { text: v.els.status.text() + " │ " + v.els.banner.text(), warn: !!v.els.status.querySelector(".dot.off") };
  });
  const live = await statusOf(mk(["live", "live"], T0));
  assert.ok(live.text.includes("实时") && !live.text.includes("状态未知"), "行全实时 → 实时：" + live.text);
  assert.equal(live.text.includes("离线"), false, "实时不出离线横幅");
  assert.equal(live.warn, false, "实时：状态点不着警色");
  const kept = await statusOf(mk(["stale", "stale"], T0 - 30 * MIN));
  assert.ok(kept.text.includes("离线 · 保留最后有效数据"), "行全是保底 → 离线保留：" + kept.text);
  assert.equal(kept.warn, true, "状态点着警色");
  const at = new Date(T0 - 30 * MIN);
  assert.ok(kept.text.includes(String(at.getHours()).padStart(2, "0") + ":" + String(at.getMinutes()).padStart(2, "0")), "横幅带保底数据的取回时刻（取自行上）：" + kept.text);
  const mixed = await statusOf(mk(["stale", "live"], T0));
  assert.ok(mixed.text.includes("部分数据"), "一部分保底 → 部分数据（不说整页离线）：" + mixed.text);
  assert.equal(mixed.text.includes("离线"), false, "部分保底不出整页离线横幅");
  const delayed = await statusOf(mk(["delayed", "delayed"], T0));
  assert.ok(delayed.text.includes("延迟"), "行多数延迟 → 延迟：" + delayed.text);
  const unknown = await statusOf(mk([null, null], T0));
  assert.ok(unknown.text.includes("状态未知"), "行上没有质量位 → 如实未知（不替数据下结论）：" + unknown.text);
});

test("[V4-CAL-WIN62] a window wider than 62 days is never pushed further (contract §1 input table)", { timeout: 15000 }, async () => {
  const cal = calendarRich();
  cal.window = { fromMs: T0, toMs: T0 + 70 * 86400000, timezone: "Asia/Shanghai" };
  const v = await boot({ calendar: () => snap("calendar", cal) });
  v.navButton("calendar").click();
  await v.flush();
  const before = v.snapshots().filter((c) => c.section === "calendar").length;
  btnByLabel(v.content(), "下一窗 ›").click();
  await v.flush();
  assert.equal(v.snapshots().filter((c) => c.section === "calendar").length, before, "跨度超 62 天的窗口不外推");
});

test("[V4-WATCH-HINT] the watch page's detail placeholder tells the truth: with assets in the list and none selected it says to pick an asset; only a list that came back empty says the watchlist is empty; nothing is claimed before the list arrives or when it failed", { timeout: 15000 }, async () => {
  const hint = async (watch) => {
    const v = await boot({ watch });
    v.navButton("watch").click();
    await v.flush();
    return v.content().querySelector(".detail .empty").textContent;
  };
  const has = await hint(() => snap("watch", watchData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42)])));
  assert.ok(has.includes("选择资产查看详情"), "自选里有资产、没选中：提示去选资产：" + has);
  assert.equal(has.includes("自选为空"), false, "列表里有资产却说自选为空＝假话：" + has);
  const empty = await hint(() => snap("watch", watchData([])));
  assert.ok(empty.includes("自选为空"), "自选确实为空才这么说：" + empty);
  const pending = await hint(() => deferred());   // 列表还没回来
  assert.equal(pending.includes("自选为空"), false, "列表没回来之前不下结论：" + pending);
  const failed = await hint(() => snap("watch", null, { ok: false, error: { code: "no_owner" } }));
  assert.equal(failed.includes("自选为空"), false, "取数失败不等于自选为空：" + failed);
  const back = await (async () => {   // 自选确实为空，也不串到市场页的提示
    const v = await boot({ watch: () => snap("watch", watchData([])) });
    v.navButton("watch").click();
    await v.flush();
    v.navButton("market").click();
    await v.flush();
    return v.content().querySelector(".detail .empty").textContent;
  })();
  assert.ok(back.includes("选择资产查看详情") && !back.includes("自选为空"), "自选为空不该串到市场页的提示：" + back);
});

test("[V4-CHIP-ASSET-LABEL] older mount (its settings snapshot has no chipChoices → fallback): the Chip asset select names the asset instead of showing its internal id, in the page language, taking names from the loaded lists; an asset that is in no loaded list still shows its id so it stays selectable", { timeout: 15000 }, async () => {
  const old = (over) => settingsData(Object.assign({ chipChoices: null }, over || {}));   // 旧挂载的 settings 快照：没有 chipChoices
  const open = async (over) => {
    const v = await boot(over);
    v.toolButton("settings").click();
    await v.flush();
    return v.content().querySelector('[data-pkey="set-chip-asset"]');
  };
  const sel = await open({ settings: () => snap("settings", old()) });   // 默认工具集：市场/自选各给 A、B 两行
  const opt = sel.all("option").find((o) => o.value === A);
  assert.ok(opt, "芯片资产在选项里");
  assert.equal(opt.textContent, "现货黄金 XAUUSD", "选项写资产名和代码，不写内部 id");
  assert.equal(sel.value, A, "当前芯片资产选中");
  // 回退路径里自选快照为空：名字到行情列表里找（新挂载不靠这两个列表，见下一条用例）
  const selW = await open({ settings: () => snap("settings", old()), watch: () => snap("watch", watchData([])),
    market: () => snap("market", marketData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42)])) });
  assert.equal(selW.all("option").find((o) => o.value === A).textContent, "现货黄金 XAUUSD", "自选里没有它，也要叫得出名字");
  const enMeta = { locale: "en-US" };
  // 语言随每一帧的 meta.locale 走（生产里各帧同一个 locale）：这里把每一帧都改成英文，免得后到的中文帧把语言改回去
  const enBase = defaultTools({ market: () => snap("market", marketData([row(A, "XAUUSD", "Gold", 2391.5, 0.42)])), settings: () => snap("settings", old()) });
  const enTools = {
    market_snapshot: (input) => Promise.resolve(enBase.market_snapshot(input)).then((fr) => Object.assign({}, fr, { meta: Object.assign({}, fr.meta, enMeta) })),
    market_action: (input) => enBase.market_action(input),
  };
  const v2 = loadMarketView("extension-view-market.js", enTools, { locale: "en-US" });
  await v2.flush();
  v2.toolButton("settings").click();
  await v2.flush();
  const sel2 = v2.content().querySelector('[data-pkey="set-chip-asset"]');
  assert.equal(sel2.all("option").find((o) => o.value === A).textContent, "XAUUSD", "英文页按英文名（夹具英文名即代码时不重复写）");
  const C = "equity:US:AAPL";
  const sel3 = await open({ settings: () => snap("settings", old({ config: { market_chip_instrument: C } })) });
  assert.equal(sel3.value, C, "不在任何已加载列表里的芯片资产照样可选");
  assert.equal(sel3.all("option").find((o) => o.value === C).textContent, C, "叫不出名字时如实显示 id");
});

test("[V4-CHIP-ASSET-SOURCE] the Chip asset options are the settings snapshot's chipChoices — the same list the overlay panel reads — not the watch page's last frame: complete without ever opening the watch page, in watchlist order whatever the watch page returned, localized, and still listing the current asset if a mount leaves it out", { timeout: 15000 }, async () => {
  const XAG = "commodity:spot:XAGUSD", HSI = "index:HKEX:HSI", AAPL = "equity:US:AAPL";
  const CH = [
    { id: HSI, name: { zh: "恒生指数", en: "Hang Seng" }, symbol: "HSI" },
    { id: XAG, name: { zh: "现货白银", en: "Spot Silver" }, symbol: "XAGUSD" },
    { id: AAPL, name: { zh: "苹果", en: "Apple" }, symbol: "AAPL" },
  ];
  const ids = (sel) => sel.all("option").map((o) => o.value);
  const texts = (sel) => sel.all("option").map((o) => o.textContent);
  const asset = (v) => v.content().querySelector('[data-pkey="set-chip-asset"]');
  // 没进过自选页（设置页不拉自选分节，它的快照不存在）就直接开设置：2026-12-12 真机上这里只剩当前品种一项，
  // 而浮层面板列着整个自选——两处下拉的选项不一致
  const v = await boot({ settings: () => snap("settings", settingsData({ chipChoices: CH, config: { market_chip_instrument: XAG } })) });
  assert.equal(v.snapshots().some((c) => c.section === "watch"), false, "前提：设置页确实没拉过自选分节");
  v.toolButton("settings").click();
  await v.flush();
  const sel = asset(v);
  assert.deepEqual(ids(sel), [HSI, XAG, AAPL], "选项与顺序都来自 settings.chipChoices");
  assert.deepEqual(texts(sel), ["恒生指数 HSI", "现货白银 XAGUSD", "苹果 AAPL"], "写资产名和代码，不写内部 id");
  assert.equal(sel.value, XAG, "当前芯片品种选中");
  sel.value = HSI;
  sel.fire("change", { target: sel });
  await v.flush();
  assert.ok(v.calls().some((c) => c.name === "market_action" && c.input.action === "settings.update" && c.input.values.market_chip_instrument === HSI), "换选项发 settings.update");
  // 进过自选页、那里回的是筛选＋排序后的子集（只有 B）：芯片资产选项不跟着它走
  const v2 = await boot({ settings: () => snap("settings", settingsData({ chipChoices: CH, config: { market_chip_instrument: XAG } })),
    watch: () => snap("watch", watchData([row(B, "USDJPY", "美元/日元", 151.2, -0.31)])) });
  v2.navButton("watch").click();
  await v2.flush();
  v2.toolButton("settings").click();
  await v2.flush();
  assert.deepEqual(ids(asset(v2)), [HSI, XAG, AAPL], "自选页上次回的子集不进芯片资产选项");
  // 挂载没把当前品种放进 chipChoices（形状不全的回包）：当前品种照样列在第一项，不断选
  const v3 = await boot({ settings: () => snap("settings", settingsData({ chipChoices: CH.slice(0, 2), config: { market_chip_instrument: B } })) });
  v3.toolButton("settings").click();
  await v3.flush();
  assert.deepEqual(ids(asset(v3)), [B, HSI, XAG], "当前品种排在第一项");
  assert.equal(asset(v3).value, B);
  // 英文页按英文名
  const enBase = defaultTools({ settings: () => snap("settings", settingsData({ chipChoices: CH, config: { market_chip_instrument: XAG } })) });
  const enTools = {
    market_snapshot: (input) => Promise.resolve(enBase.market_snapshot(input)).then((fr) => Object.assign({}, fr, { meta: Object.assign({}, fr.meta, { locale: "en-US" }) })),
    market_action: (input) => enBase.market_action(input),
  };
  const v4 = loadMarketView("extension-view-market.js", enTools, { locale: "en-US" });
  await v4.flush();
  v4.toolButton("settings").click();
  await v4.flush();
  assert.deepEqual(texts(asset(v4)), ["Hang Seng HSI", "Spot Silver XAGUSD", "Apple AAPL"], "英文页按英文名");
});

test("[V4-STATUS-GLOBAL] the status bar is the workspace-wide quote state on pages that carry no quote rows (news / alerts / settings / diagnostics): it follows the market list instead of saying unknown; a page-level failure still wins there; an inconclusive market list still says unknown honestly", { timeout: 20000 }, async () => {
  const rows = (frs) => prodFrame(snap("market", marketData(frs.map((fr, i) => row(i === 0 ? A : B, i === 0 ? "XAUUSD" : "USDJPY", i === 0 ? "现货黄金" : "美元/日元", 2391.5 - i, 0.42 - i,
    fr === "none" ? { quality: undefined } : { quality: quality({ freshness: fr }) })))));
  // 生产形状：资讯／预警帧的分节级 quality/timing/source 是 null（质量在行上，资讯行没有报价）
  const prod = (section, data, so) => prodFrame(snap(section, data, so));
  const quiet = { news: () => prod("news", { streams: [], items: [newsRow("n1")], sources: [], search: null }), alerts: () => prod("alerts", alertsData()) };
  const visit = async (over, go) => {
    const v = await boot(Object.assign({}, quiet, over));
    go(v);
    await v.flush();
    return { text: v.els.status.text(), warn: !!v.els.status.querySelector(".dot.off") };
  };
  const to = (page) => (v) => v.navButton(page).click();
  const settings = (v) => v.toolButton("settings").click();
  const diag = (v) => { v.toolButton("settings").click(); };
  for (const [name, go] of [["资讯", to("news")], ["预警", to("alerts")], ["设置", settings]]) {
    const live = await visit({ market: () => rows(["live", "live"]) }, go);
    assert.ok(live.text.includes("实时") && !live.text.includes("状态未知"), name + "页：行情实时 → " + live.text);
    assert.equal(live.warn, false, name + "页：不着警色");
  }
  const v = await boot(Object.assign({}, quiet, { market: () => rows(["live", "live"]) }));
  v.toolButton("settings").click();
  await v.flush();
  btnByLabel(v.content(), "运行诊断 ›").click();
  await v.flush();
  const diagText = v.els.status.text();
  assert.ok(diagText.includes("实时") && !diagText.includes("状态未知"), "诊断页：行情实时 → " + diagText);
  const v3 = await boot(Object.assign({}, quiet, { market: () => rows(["live", "live"]),
    diagnostics: () => snap("diagnostics", null, { ok: false, error: { code: "internal", message: "diag exploded" } }) }));
  v3.toolButton("settings").click();
  await v3.flush();
  btnByLabel(v3.content(), "运行诊断 ›").click();
  await v3.flush();
  const diagFail = v3.els.status.text();
  assert.ok(diagFail.includes("实时") && !diagFail.includes("diag exploded"), "诊断帧自己失败：状态条仍说行情状态（失败在页身说明）：" + diagFail);
  const kept = await visit({ market: () => rows(["stale", "stale"]) }, to("news"));
  assert.ok(kept.text.includes("离线 · 保留最后有效数据") && kept.warn, "资讯页：行情全是保底 → " + kept.text);
  const net = await visit({ market: () => prodFrame(snap("market", null, { ok: false, error: { code: "network" } })) }, to("alerts"));
  assert.ok(net.text.includes("网络不可用") && net.warn, "预警页：行情整体失败 → " + net.text);
  const ownErr = await visit({ market: () => rows(["live", "live"]), news: () => snap("news", null, { ok: false, error: { code: "network" } }) }, to("news"));
  assert.ok(ownErr.text.includes("网络不可用"), "资讯页自己整体失败：本页的失败照旧优先 → " + ownErr.text);
  const unknown = await visit({ market: () => rows(["none", "none"]) }, to("news"));
  assert.ok(unknown.text.includes("状态未知"), "行情列表下不了结论 → 仍如实未知：" + unknown.text);
});

test("[V4-PROV-RIGHTS-TEXT] the provider line words the rights classification in the page language instead of the registry's internal code; a code with no wording still shows as-is", { timeout: 15000 }, async () => {
  const codes = ["rights-recorded", "maintainer-decision", "terms-missing", "not-admitted", "retired", "unknown", "some-new-code"];
  const zh = ["权利已登记", "维护者决定", "无官方接口条款", "未准入", "已下线", "未知", "some-new-code"];
  const en = ["rights recorded", "maintainer decision", "no official API terms", "not admitted", "retired", "unknown", "some-new-code"];
  codes.push(undefined);   // 契约里 rights 恒为字符串；真缺了这个字段也不能露出「undefined」
  zh.push("未知");
  en.push("unknown");
  const mk = (rights) => rights.map((r, i) => {
    const rec = { id: "p" + i, name: { zh: "源" + i, en: "src" + i }, admission: "APPROVED", enabled: false, defaultEnabled: false,
      needsCredential: false, credentialMode: "none", credentialSet: false, consentRecorded: true, registered: true, gateReason: null, capabilities: [], attribution: "源" + i };
    if (r !== undefined) rec.rights = r;
    return rec;
  });
  const notes = (v) => {
    const out = [];
    v.content().querySelectorAll(".form-row").forEach((r) => {
      const n = r.querySelector(".small.muted");
      if (n && (/权利 /.test(n.textContent) || /Rights /.test(n.textContent))) out.push(n.textContent);
    });
    return out;
  };
  const v = await boot({ settings: () => snap("settings", settingsData({ providers: mk(codes) })) });
  v.toolButton("settings").click();
  await v.flush();
  const got = notes(v);
  assert.equal(got.length, codes.length, "每个数据源一行说明：" + got.join(" | "));
  got.forEach((text, i) => {
    assert.ok(text.endsWith("权利 " + zh[i]), "第 " + i + " 行（" + codes[i] + "）：" + text);
    if (typeof codes[i] === "string" && codes[i] !== "some-new-code") assert.equal(text.includes(codes[i]), false, "内部码不该原样出现：" + text);
    assert.equal(text.includes("undefined"), false, "缺字段不露出 undefined：" + text);
  });
  const enMeta = { locale: "en-US" };
  const enBase = defaultTools({ settings: () => snap("settings", settingsData({ providers: mk(codes) })) });
  const enTools = {
    market_snapshot: (input) => Promise.resolve(enBase.market_snapshot(input)).then((fr) => Object.assign({}, fr, { meta: Object.assign({}, fr.meta, enMeta) })),
    market_action: (input) => enBase.market_action(input),
  };
  const v2 = loadMarketView("extension-view-market.js", enTools, { locale: "en-US" });
  await v2.flush();
  v2.toolButton("settings").click();
  await v2.flush();
  notes(v2).forEach((text, i) => assert.ok(text.endsWith("Rights " + en[i]), "en 第 " + i + " 行（" + codes[i] + "）：" + text));
});

test("[V4-LANG-ATTR] the document language follows the host context: before the first frame the context alone sets it; a runtime context switch re-renders the whole page in the new language at once (dictionary, <html lang>) before any new frame arrives; a frame from a mount that has not switched yet does not flip the page back; without a context language the frame's meta.locale is used", { timeout: 15000 }, async () => {
  let loc = "en-US";   // 生产里各帧带的是宿主当前语言：这里让它可切
  const gate = deferred();   // 首批帧先攥着：单看宿主上下文自己能把页面带到什么语言（首屏在帧到之前就画了）
  const base = defaultTools({});
  const tools = {
    market_snapshot: (input) => gate.then(() => base.market_snapshot(input)).then((fr) => Object.assign({}, fr, { meta: Object.assign({}, fr.meta, { locale: loc }) })),
    market_action: (input) => base.market_action(input),
  };
  const v = loadMarketView("extension-view-market.js", tools, { locale: "en-US" });
  await v.flush();
  assert.equal(v.doc.documentElement.lang, "en-US", "宿主语言英文、帧还没到：<html lang> 已是 en-US");
  const before = v.htmlText();
  assert.ok(before.includes("Global markets") && !before.includes("全球市场"), "帧还没到，首屏外壳已经按宿主语言画：" + before.slice(0, 60));
  gate.resolve();
  await v.flush();
  assert.equal(v.doc.documentElement.lang, "en-US", "英文页：<html lang> 是 en-US");
  assert.ok(v.navButtons().map((b) => b.textContent).join(",").includes("Market"), "词典是英文");
  // 宿主运行时切到中文：上下文通道一到，整页立刻换语言（不等挂载重拉的帧）
  v.ctxChange({ theme: "dark", locale: "zh-CN", displayMode: "inline", containerDimensions: { width: 1280, maxHeight: 900 }, styles: { variables: { "--font-text-md-size": "14px" } } });
  await v.flush();
  assert.equal(v.doc.documentElement.lang, "zh-CN", "运行时切语言：<html lang> 立刻跟着换（读屏据此选语音）");
  const zh = v.htmlText();
  assert.ok(zh.includes("全球市场") && !zh.includes("Global markets"), "整页重渲成中文，不留半页英文：" + zh.slice(0, 80));
  assert.ok(v.navButtons().map((b) => b.textContent).join(",").includes("市场"), "词典同步换到中文");
  // 挂载还没换语言时推来的帧（meta.locale 仍是英文；合并重拉有节流定时器）：不把页面翻回去
  const pulled = v.snapshots().length;
  v.fireResource();
  assert.equal(await v.until(() => v.snapshots().length > pulled, 6000), true, "前提：重拉真的发出去了");
  await v.flush();
  await v.flush();
  assert.equal(v.doc.documentElement.lang, "zh-CN", "挂载滞后的帧不把页面翻回英文");
  assert.ok(v.navButtons().map((b) => b.textContent).join(",").includes("市场"), "词典仍是中文");
  // 宿主上下文没给语言时（hostContext.locale 为 null）：帧里的 meta.locale 兜底
  loc = "en-US";
  const bare = loadMarketView("extension-view-market.js", tools, { locale: null });
  await bare.flush();
  assert.equal(bare.doc.documentElement.lang, "en-US", "上下文没有语言：按帧的语言");
  assert.ok(bare.navButtons().map((b) => b.textContent).join(",").includes("Market"), "词典按帧的语言是英文");
});

test("[V4-MENU-CLAMP] a menu stays inside the view: anchored near the right edge it shifts left, near the bottom edge it opens above the anchor; away from the edges it keeps its place", { timeout: 15000 }, async () => {
  const v = await boot({}, { sizes: { menu: [150, 96] } });   // 菜单量得出来的尺寸：150×96
  const more = v.content().querySelector('[data-tool="listmenu"]');
  const place = async (left, top, vw, vh) => {
    more.rect = { left, top, width: 28, height: 28 };
    v.doc.body.clientWidth = vw;
    v.doc.body.clientHeight = vh;
    more.click();   // 再点一次＝先收掉旧菜单再开新的
    const m = v.overlay().querySelector(".menu");
    assert.ok(m, "菜单开了");
    assert.equal(m.clientWidth, 150, "菜单尺寸取自布局（夹具尺寸表）");
    return { left: parseFloat(m.style.left), top: parseFloat(m.style.top) };
  };
  assert.deepEqual(await place(400, 200, 1280, 800), { left: 400, top: 232 }, "离边缘远：贴着锚点左缘、正下方 4px");
  assert.deepEqual(await place(303, 200, 360, 800), { left: 204, top: 232 }, "贴右缘（360 宽、锚点左缘 303）：向左收到 360−150−6");
  assert.deepEqual(await place(100, 780, 1280, 800), { left: 100, top: 680 }, "贴底缘：改到锚点上方（780−96−4）");
  assert.deepEqual(await place(303, 380, 360, 400), { left: 204, top: 280 }, "右下角：两个方向都收");
  assert.deepEqual(await place(0, 0, 120, 400), { left: 6, top: 32 }, "视口比菜单还窄（收不进右侧留白）时也不往左出屏");
});

test("[V4-STATUS-NOSRC-ROWS] a list where no row has a quote and the rows say why shows no available source in the status bar (warn dot) — on its own page and, through the global fallback, on a page without quote rows; rows without a quote and without a reason stay honestly unknown", { timeout: 20000 }, async () => {
  const dark = (over) => prodFrame(snap("market", marketData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42, over), row(B, "USDJPY", "美元/日元", 151.2, -0.31, over)])));
  const status = async (market, go) => {
    const v = await boot(Object.assign({ market, news: () => prodFrame(snap("news", { streams: [], items: [newsRow("n1")], sources: [], search: null })) }, {}));
    if (go) go(v);
    await v.flush();
    return { text: v.els.status.text(), warn: !!v.els.status.querySelector(".dot.off"), banner: v.els.banner.text() };
  };
  const nosrc = { quote: null, error: { code: "unsupported", detail: "no-source" }, quality: quality({ status: "unavailable", freshness: "unknown" }) };
  const own = await status(() => dark(nosrc));
  assert.ok(own.text.includes("无可用数据源") && !own.text.includes("状态未知"), "整页无报价且行上写明原因 → 无可用数据源：" + own.text);
  assert.equal(own.warn, true, "着警色");
  assert.equal(own.banner, "", "设计稿：整页无源只由状态条说，不出横幅（横幅留给整帧失败）：" + own.banner);
  // 生产投影里「不可用」两个信号一起给（error ＋ quality.status）；只给质量位、或只给 error，都该认
  const qualityOnly = await status(() => dark({ quote: null, quality: quality({ status: "unavailable", freshness: "unknown" }) }));
  assert.ok(qualityOnly.text.includes("无可用数据源"), "只带质量位 unavailable：" + qualityOnly.text);
  const errorOnly = await status(() => dark({ quote: null, error: { code: "unavailable", detail: "no-route" } }));
  assert.ok(errorOnly.text.includes("无可用数据源"), "只带 error：" + errorOnly.text);
  const away = await status(() => dark(nosrc), (v) => v.navButton("news").click());
  assert.ok(away.text.includes("无可用数据源") && !away.text.includes("状态未知"), "资讯页跟随行情整体状态：" + away.text);
  const clueless = await status(() => dark({ quote: null, quality: quality({ freshness: "unknown" }) }));
  assert.ok(clueless.text.includes("状态未知"), "没报价也没原因 → 如实未知，不替数据下结论：" + clueless.text);
  const partly = await status(() => prodFrame(snap("market", marketData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42),
    row(B, "USDJPY", "美元/日元", 151.2, -0.31, nosrc)]))));   // 一半行有报价：不是「无源」，不被这条抢走
  assert.ok(!partly.text.includes("无可用数据源"), "有报价的页面不被判成无源：" + partly.text);
  // 有报价行（数据在），只是新鲜度未知、行上还带着保底标记：不是「无源」，仍如实未知
  const quotedUnknown = await status(() => dark({ quality: quality({ freshness: "unknown" }), error: { code: "timeout", detail: "kept" } }));
  assert.ok(quotedUnknown.text.includes("状态未知") && !quotedUnknown.text.includes("无可用数据源"), "有报价就不是无源：" + quotedUnknown.text);
  const frameDead = await status(() => prodFrame(snap("market", null, { ok: false, error: { code: "unavailable" } })));
  assert.ok(frameDead.text.includes("无可用数据源") && frameDead.banner.includes("没有可用的数据源"), "对照：整帧失败仍由状态条＋横幅一起说：" + frameDead.text + " / " + frameDead.banner);
});

/* ============================ [V4-NARROW-BACK-SCROLL] 窄栏返回恢复列表滚动位置 ============================ */
test("[V4-NARROW-BACK-SCROLL] in the narrow layout the whole shell scrolls, so the keyed list-pane restore alone cannot hold the position: the list position from before opening a detail is restored when back returns to the list, tracks later scrolling, and is not re-applied once the list is back at the top", { timeout: 10000 }, async () => {
  const v = await boot();
  v.triggerResize(360);
  await v.flush();
  const shell = () => v.content().querySelector("[data-shell]");
  const back = () => shell().querySelector('[data-tool="back"]');
  assert.equal(v.doc.documentElement.dataset.layout, "narrow", "前提：单栏");
  shell().scrollTop = 240;   // 列表滚到中部（真浏览器里窄栏滚的是整个 .shell，.list-pane 自己不滚）
  rowNode(v, A).click();
  await v.flush();
  assert.ok(shell().classList.contains("show-detail"), "进了详情");
  assert.equal(shell().scrollTop, 0, "详情态的壳不带着列表的滚动位置");
  back().click();
  await v.flush();
  assert.ok(!shell().classList.contains("show-detail"), "回到列表");
  assert.equal(shell().scrollTop, 240, "返回后列表停在进详情前的位置");
  // 之后滚到别处：以最近一次为准
  shell().scrollTop = 60;
  rowNode(v, B).click();
  await v.flush();
  back().click();
  await v.flush();
  assert.equal(shell().scrollTop, 60, "返回后是最近一次的位置");
  // 滚回顶部再进出：留在顶部（不把老位置硬放回去）
  shell().scrollTop = 0;
  rowNode(v, A).click();
  await v.flush();
  back().click();
  await v.flush();
  assert.equal(shell().scrollTop, 0, "从顶部进出的仍停在顶部");
});

/* ============================ [V4-OVERLAY-FOCUS-RETURN] 浮层关闭后焦点还给入口 ============================ */
test("[V4-OVERLAY-FOCUS-RETURN] closing an overlay hands keyboard focus back to the control that opened it — the search dialog on Escape, a menu on item click and on Escape, a dialog via its close button and via the backdrop; a dialog opened from a menu item returns to the menu's anchor; a dialog opened with nothing focused leaves focus alone", { timeout: 15000 }, async () => {
  const v = await boot();
  const activeKey = () => (v.doc.activeElement && v.doc.activeElement.getAttribute ? v.doc.activeElement.getAttribute("data-pkey") : "");
  const esc = async () => { v.doc.fire("keydown", v.doc.body, { key: "Escape" }); await v.flush(); };
  const more = () => v.content().querySelector('[data-tool="listmenu"]');
  // 搜索：Escape
  const search = v.toolButton("search");
  search.focus();
  search.click();
  await v.flush();
  assert.equal(activeKey(), "search-input", "前提：搜索框拿到焦点");
  await esc();
  assert.equal(v.overlay().querySelector('[data-pkey="search-input"]'), null, "前提：搜索关了");
  assert.equal(activeKey(), "tool:search", "Escape 关搜索：焦点回到搜索按钮");
  // 菜单：点菜单项
  more().focus();
  more().click();
  await v.flush();
  const items = () => v.overlay().querySelectorAll('[role="menuitem"]').filter((b) => !b.disabled);   // 夹具选择器引擎不认 :not()
  assert.ok(items().length >= 2, "前提：菜单开着");
  items()[0].focus();   // 真浏览器里点按钮会把焦点放在它上：这里显式给（夹具的 click() 不动焦点）
  items()[0].click();   // 第一项＝切换排序（整页重渲）：焦点仍要回到「更多」
  await v.flush();
  assert.equal(activeKey(), "tool:listmenu", "点菜单项之后：焦点回到「更多」");
  // 菜单：Escape
  more().focus();
  more().click();
  await v.flush();
  assert.ok(items().length >= 2, "前提：菜单又开了");
  items()[0].focus();
  await esc();
  assert.equal(activeKey(), "tool:listmenu", "Escape 关菜单：焦点回到「更多」");
  // 一个菜单还开着时从别的锚点再开一个：不先把焦点甩回旧锚点（焦点一落过去，页面会被拉着滚过去）
  v.doc.activeElement = null;
  more().click();
  await v.flush();
  assert.ok(items().length >= 2, "前提：列表菜单开着");
  rowNode(v, A).fire("contextmenu", { target: rowNode(v, A), preventDefault() {} });   // 行菜单：锚点是这一行
  await v.flush();
  assert.equal(v.doc.activeElement, null, "换开另一个菜单时焦点不被甩回旧锚点");
  await esc();
  assert.equal(activeKey(), "row:" + A, "关掉行菜单：焦点回到那一行");
  // 从菜单项再开的对话框（导入自选，只在自选页的菜单里）：焦点在菜单项上时打开，关闭后回到菜单的锚点（不是已消失的菜单项）
  v.navButton("watch").click();
  await v.flush();
  assert.equal(v.doc.documentElement.dataset.layout, "mid", "前提：两栏（自选页的列表头有「更多」）");
  more().click();
  await v.flush();
  const imp = v.overlay().querySelectorAll('[role="menuitem"]').filter((b) => b.textContent === "导入 JSON")[0];
  assert.ok(imp, "前提：菜单里有「导入 JSON」");
  imp.focus();
  imp.click();
  await v.flush();
  assert.ok(v.overlay().querySelector('[data-pkey="import-json"]'), "前提：导入对话框开了");
  await esc();
  assert.equal(v.overlay().querySelector('[data-pkey="import-json"]'), null, "前提：导入对话框关了");
  assert.equal(activeKey(), "tool:listmenu", "从菜单项开的对话框关闭后：焦点回到菜单的锚点「更多」");
  // 对话框：关闭按钮 / 点遮罩
  v.navButton("alerts").click();
  await v.flush();
  const openForm = async () => {
    const nb = v.content().querySelector('[data-pkey="alert-new"]');
    nb.focus();
    nb.click();
    await v.flush();
    assert.ok(v.overlay().querySelector('[data-pkey="alert-submit"]'), "前提：新建预警表单开了");
  };
  await openForm();
  v.overlay().querySelector('[data-tool="close"]').click();
  await v.flush();
  assert.equal(activeKey(), "alert-new", "点关闭按钮：焦点回到「新建预警」");
  await openForm();
  v.overlay().querySelector(".modal").click();
  await v.flush();
  assert.equal(v.overlay().querySelector('[data-pkey="alert-submit"]'), null, "前提：点遮罩关了表单");
  assert.equal(activeKey(), "alert-new", "点遮罩关闭：焦点回到「新建预警」");
  // 打开前没有焦点（对话框）：关闭后也不替用户挪焦点。菜单不在此列——它的入口就是锚点，关闭一律回到锚点
  v.doc.activeElement = null;
  v.content().querySelector('[data-pkey="alert-new"]').click();
  await v.flush();
  v.overlay().querySelector('[data-tool="close"]').click();
  await v.flush();
  assert.equal(v.doc.activeElement, null, "打开前没有焦点：关闭后焦点仍是空的");
});

/* ============================ [V4-CSS-COMMENT] 样式块里不许有 // 行注释 ============================ */
test("[V4-CSS-COMMENT] the style block carries no // line comments: inside CSS a stray // is not a comment, it swallows the next declaration silently (the column head's min-height was lost exactly this way)", () => {
  const src = fs.readFileSync(SRC, "utf8");
  const css = src.slice(src.indexOf("<style>") + 7, src.lastIndexOf("</style>"));
  // /* */ 注释、字符串与 url(...) 里的 // 不算（说明文字、地址）
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\)/g, "url()").replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
  const bad = stripped.split("\n").filter((l) => l.includes("//")).map((l) => l.trim().slice(0, 120));
  assert.deepEqual(bad, [], "样式块里的 // 行注释会连带吃掉下一条声明（共 " + bad.length + " 处）");
});

/* ============================ [V4-EN-PLURAL] 英文数量词单复数；占位符必须被替换 ============================ */
test("[V4-EN-PLURAL] English count phrases take the singular for exactly one (1 sample / 1 item / 1 event / 1 source / 1 rule / View 1 new item) and the plural otherwise; the unread marker and the pending button never show a raw @placeholder", { timeout: 10000 }, async () => {
  const has = (v, re) => re.test(v.htmlText());
  // 一行、一条 → 单数
  let newsScreens = 0;
  const one = await boot({
    market: () => snap("market", marketData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42)])),
    alerts: () => { const d = alertsData(); d.rules = d.rules.slice(0, 1); return snap("alerts", d); },
    news: () => {
      newsScreens += 1;
      const items = newsScreens === 1 ? [newsRow("n1", { importance: 1 }), newsRow("n2", { importance: 3 })] : [newsRow("n0"), newsRow("n-1"), newsRow("n1")];
      return snap("news", { streams: [{ providerId: "eastmoney", items, cursor: "c1", hasMore: false, reset: false, error: null, timing: timing(), quality: quality() }], items,
        sources: [{ providerId: "eastmoney", available: true, reason: null }], search: null }, { queryKey: "news|first|" + newsScreens });
    },
  }, { locale: "en-US" });
  assert.ok(has(one, /\b1 sample\b/) && !has(one, /\b1 samples\b/), "状态条：1 sample（不是 1 samples）");
  assert.equal(one.content().querySelector("[data-rowcount]").textContent, "1 item", "列表计数：1 item");
  one.navButton("calendar").click();
  await one.flush();
  assert.ok(has(one, /\b1 event\b/) && !has(one, /\b1 events\b/), "日历：1 event");
  one.navButton("news").click();
  await one.flush();
  assert.ok(has(one, /\b1 source\b/) && !has(one, /\b1 sources\b/), "资讯：1 source");
  const dot = one.content().querySelector(".timeline.new");
  assert.ok(dot, "前提：资讯未读标记在");
  assert.equal(dot.getAttribute("title"), "View 1 new item", "未读标记的提示：占位符已替换且用单数");
  const imp = one.content().querySelectorAll(".news-imp");
  assert.equal(imp.length, 2, "前提：两条资讯都带重要性星级");
  assert.equal(imp[0].title, "≥ 1 star", "重要性一星：≥ 1 star");
  assert.equal(imp[1].title, "≥ 3 stars", "重要性三星：≥ 3 stars");
  // 非顶部来了 2 条新消息：新消息条写 2 new items（复数；单数由上面的未读标记钉住）
  one.content().querySelector(".page").scrollTop = 120;
  one.fireResource();
  await one.until(() => one.content().querySelector('[data-tool="news-pending"]'), 8000);
  assert.equal(one.content().querySelector('[data-tool="news-pending"]').textContent, "View 2 new items", "新消息条：View 2 new items（占位符已替换、用复数）");
  one.navButton("alerts").click();
  await one.flush();
  assert.ok(has(one, /\b1 rule\b/) && !has(one, /\b1 rules\b/), "预警：1 rule");
  // 多行、多条 → 复数
  const two = await boot({}, { locale: "en-US" });
  assert.ok(has(two, /\b2 samples\b/) && has(two, /\b2 items\b/), "状态条 2 samples、计数 2 items");
  two.navButton("alerts").click();
  await two.flush();
  assert.ok(has(two, /\b2 rules\b/), "预警：2 rules");
  // 中文没有单复数：一行仍写「观察样本 1 项」「1 项」
  const zh = await boot({ market: () => snap("market", marketData([row(A, "XAUUSD", "现货黄金", 2391.5, 0.42)])) });
  assert.ok(zh.htmlText().includes("观察样本 1 项"), "中文状态条：观察样本 1 项");
  assert.equal(zh.content().querySelector("[data-rowcount]").textContent, "1 项", "中文列表计数：1 项");
});

/* ============================ 第九批（S7 实机：中文界面露英文内部码的四族 ⑲⑳㉑㉒，逐族对照引擎真实取值后补） ============================ */

/* ---------- ⑲ 设置页的能力标签：引擎 13 个能力都有页面语言的措辞，没有词条的码照原样显示 ---------- */
test("[V4-CAP-LABEL] provider capability badges read as page-language words for all 13 engine capabilities; codes without wording pass through raw", { timeout: 10000 }, async () => {
  const ALL = ["instrument.search", "quote.latest", "quote.batch", "chart.intraday", "chart.sparkline", "calendar.economic",
    "news.feed", "news.search", "chart.ohlc", "macro.series", "fundamental.snapshot", "calendar.trading", "trading.clock"];   // 与挂载 CAPABILITY_NAMES 同表
  const WORDS = {
    "zh-CN": ["资产搜索", "最新价", "批量报价", "分时", "迷你趋势", "经济日历", "资讯流", "资讯搜索", "K 线", "宏观序列", "基本面", "交易日历", "交易时钟"],
    "en-US": ["Instrument search", "Latest quote", "Batch quotes", "Intraday", "Sparkline", "Economic calendar", "News feed", "News search", "OHLC", "Macro series", "Fundamentals", "Trading calendar", "Trading clock"],
  };
  // 一个源最多露 6 枚标签：拆成 3 组，末组带一个没有词条的码
  const groups = [ALL.slice(0, 5), ALL.slice(5, 10), ALL.slice(10).concat(["some.new_cap"])];
  for (const locale of ["zh-CN", "en-US"]) {
    const sd = settingsData({ providers: groups.map((caps, i) => ({ id: "p" + i, name: { zh: "来源" + i, en: "Source " + i },
      admission: "APPROVED", enabled: true, needsCredential: false, credentialMode: "none", credentialSet: false, consentRecorded: true,
      registered: true, gateReason: null, capabilities: caps, attribution: "来源" + i, rights: "maintainer-decision" })) });
    const v = await boot({ settings: () => snap("settings", sd) }, { locale });
    v.toolButton("settings").click();
    await v.flush();
    const txt = v.content().text();
    ALL.forEach((code, i) => {
      assert.equal(txt.includes(code), false, locale + " 能力标签不露内部码 " + code + "：" + txt.slice(0, 500));
      assert.ok(txt.includes(WORDS[locale][i]), locale + " " + code + " → " + WORDS[locale][i]);
    });
    assert.ok(txt.includes("some.new_cap"), locale + "：没有词条的码照原样显示，不出空位");
  }
});

/* ---------- ⑳ 预警类型措辞：契约 §3.8 的 7 个类型在规则行（含没填标题的）与新建表单的类型下拉里都有人话 ---------- */
test("[V4-ALERT-TYPE-WORDING] all seven alert rule types read as page-language words in the rule rows (untitled rules too) and in the create form's type dropdown", { timeout: 10000 }, async () => {
  const TYPES = ["price_cross_up", "price_cross_down", "pct_change", "short_volatility", "period_high_low", "calendar_before", "trading_clock"];
  const WORDS = {
    "zh-CN": ["向上穿越", "向下穿越", "涨跌幅阈值", "短期波动", "阶段高低点", "事件前提醒", "交易时钟"],
    "en-US": ["Cross up", "Cross down", "Percent change", "Short volatility", "Period high/low", "Before event", "Trading clock"],
  };
  // 规则形状照挂载 alertRuleViews：价格类带 instrumentId；日历类带 eventId、时钟类带 exchange，阈值是提前分钟数；没填标题的规则 title 是空串
  const mk = (type, i) => ({ id: "t" + i, revision: 1, type, instrumentId: i < 5 ? A : null, eventId: type === "calendar_before" ? "fomc:rate" : null,
    exchange: type === "trading_clock" ? "SSE" : null, threshold: i < 3 ? 2400 + i : 30, direction: null, oneShot: false, cooldownMs: 15 * MIN,
    enabled: true, requireMarketOpen: false, windowSamples: 20, title: "", state: "ARMED" });
  for (const locale of ["zh-CN", "en-US"]) {
    const d = alertsData();
    d.rules = TYPES.map(mk);
    d.types = TYPES.slice();
    const v = await boot({ alerts: () => snap("alerts", d) }, { locale });
    v.navButton("alerts").click();
    await v.flush();
    const rows = v.content().querySelectorAll("[data-rule-id]");
    assert.equal(rows.length, TYPES.length, "前提：7 条规则各一行");
    TYPES.forEach((tp, i) => {
      const line = rows[i].text();
      assert.equal(line.includes(tp), false, locale + " 规则行不露内部码 " + tp + "：" + line);
      assert.ok(line.includes(WORDS[locale][i]), locale + " 规则行 " + tp + " → " + WORDS[locale][i] + "：" + line);
    });
    v.content().querySelector('[data-tool="alert-new"]').click();
    await v.flush();
    const opts = v.overlay().querySelector(".dialog").querySelector("select").all("option").map((o) => o.textContent);
    assert.deepEqual(opts, WORDS[locale], locale + " 新建表单的类型下拉全是人话：" + opts.join(" / "));
  }
});

/* ---------- ㉑ 交易状态措辞：引擎的状态名（午休 break、盘前 pre-market、盘后 post-market）在右栏时钟、详情价格行与概览事实格里都有人话 ---------- */
test("[V4-MS-WORDING] engine market-status names (break, pre-market, post-market) read as page-language words in the rail clocks, the detail price row and the overview facts", { timeout: 15000 }, async () => {
  const WORDS = { "zh-CN": { break: "午休", "pre-market": "盘前", "post-market": "盘后" },
    "en-US": { break: "Lunch break", "pre-market": "Pre-market", "post-market": "Post-market" } };
  for (const locale of ["zh-CN", "en-US"]) {
    // 右栏时钟：午休（上交所 11:30–13:00、港交所 12:00–13:00，每个交易日都经过）
    const rd = railData();
    rd.clocks.data.global.SSE.status = "break";
    const v = await boot({ rail: () => snap("rail", rd) }, { locale });
    v.triggerResize(1440);
    await v.until(() => v.snapshots().some((c) => c.section === "rail"), 3000);
    await v.flush();
    const clocks = v.content().querySelector("[data-railpane]").text();
    assert.ok(clocks.includes(WORDS[locale].break + " · "), locale + " 时钟：午休有人话：" + clocks.slice(0, 300));
    if (locale === "zh-CN") assert.equal(clocks.includes("break"), false, "中文时钟不露 break：" + clocks.slice(0, 300));   // 英文词条本身含 break，只看正向
    // 详情：价格行的状态位＋概览事实格的「市场状态」（美股盘前 4:00–9:30、盘后 16:00–20:00）
    for (const st of ["pre-market", "post-market"]) {
      const dd = detailData(A, "intraday");
      dd.quality = quality({ marketStatus: st });
      const vx = await boot({ detail: () => prodFrame(snap("detail", dd)) }, { locale });
      vx.row(A).click();
      await vx.flush();
      const txt = vx.content().text();
      assert.equal(txt.includes(st), false, locale + " 详情不露 " + st + "：" + txt.slice(0, 400));
      assert.ok(txt.includes(WORDS[locale][st]), locale + " 详情 " + st + " → " + WORDS[locale][st]);
    }
  }
  // 没词条的状态码照原样显示，不吞不猜
  const dd = detailData(A, "intraday");
  dd.quality = quality({ marketStatus: "some_new_status" });
  const v = await boot({ detail: () => prodFrame(snap("detail", dd)) });
  v.row(A).click();
  await v.flush();
  assert.ok(v.content().text().includes("some_new_status"), "未知状态码按原文透出");
});

/* ---------- ㉒ 资讯检索不可用的原因：门结论里的 admission／consent 也有词条（之前这两种原样显示英文码） ---------- */
test("[V4-NS-REASON] news-search unavailability reasons from the provider gate (admission, consent) read as page-language words; unknown reasons pass through raw", { timeout: 15000 }, async () => {
  const cases = [["admission", "检索源未准入", "Search source not admitted"], ["consent", "检索源未记录同意", "Search source has no consent record"]];
  const newsTools = (reason) => (input) => {
    const p = input.params || {};
    return p.search
      ? snap("news", { streams: [], items: [newsRow("n1")], sources: [],
        search: { status: "unavailable", reason, items: [], cursor: null, hasMore: false, sources: [], error: null, timing: null, quality: null } },
        { queryKey: "news|search" })
      : snap("news", { streams: [], items: [newsRow("n1")], sources: [], search: null });
  };
  const search = async (tools, locale) => {
    const v = await boot({ news: tools }, { locale });
    v.navButton("news").click();
    await v.flush();
    const sIn = v.content().querySelector('[data-pkey="news-search"]');
    sIn.value = "黄金";
    sIn.fire("keydown", { key: "Enter" });
    await v.flush();
    return v.htmlText();
  };
  for (const [reason, zh, en] of cases) {
    const tz = await search(newsTools(reason), "zh-CN");
    assert.equal(tz.includes(reason), false, "zh-CN 不露 " + reason + "：" + tz.slice(0, 400));
    assert.ok(tz.includes(zh), "zh-CN " + reason + " → " + zh);
    const te = await search(newsTools(reason), "en-US");
    if (!en.includes(reason)) assert.equal(te.includes(reason), false, "en-US 不露 " + reason + "：" + te.slice(0, 400));   // 英文词条本身可能含原因词（no consent record），只看正向
    assert.ok(te.includes(en), "en-US " + reason + " → " + en);
  }
  const tr = await search(newsTools("some_new_reason"), "zh-CN");
  assert.ok(tr.includes("some_new_reason"), "未知原因码按原文透出：" + tr.slice(0, 400));
});

/* ---------- ㉓ 预警页直接打开：日历类规则行写事件标题，不露内部事件 id（日历快照与「新建预警」同一条懒拉）；提前量带单位 ---------- */
test("[V4-ALERT-EVENT-TITLE] opening Alerts directly pulls the calendar snapshot for calendar rules so their rows name the event instead of its internal id; lead time carries its unit", { timeout: 10000 }, async () => {
  const WORDS = { "zh-CN": ["美联储 FOMC 利率决议", "提前 30 分钟"], "en-US": ["FOMC", "30 min before"] };
  for (const locale of ["zh-CN", "en-US"]) {
    const d = alertsData();
    // 规则形状照挂载 alertRuleViews：没填标题的规则 title 是空串；日历类带 eventId、时钟类带 exchange，阈值是提前分钟数
    d.rules = [
      { id: "c1", revision: 1, type: "calendar_before", instrumentId: null, eventId: "fomc:1", exchange: null, threshold: 30, direction: null,
        oneShot: false, cooldownMs: 15 * MIN, enabled: true, requireMarketOpen: false, windowSamples: 20, title: "", state: "ARMED" },
      { id: "k1", revision: 1, type: "trading_clock", instrumentId: null, eventId: null, exchange: "SSE", threshold: 30, direction: "before-open",
        oneShot: false, cooldownMs: 15 * MIN, enabled: true, requireMarketOpen: false, windowSamples: 20, title: "", state: "ARMED" },
    ];
    d.types = ["calendar_before", "trading_clock"];
    const v = await boot({ alerts: () => snap("alerts", d) }, { locale });
    v.navButton("alerts").click();
    await v.flush();
    assert.ok(await v.until(() => v.snapshots().some((c) => c.section === "calendar"), 3000), "预警页为日历类规则拉了日历快照");
    await v.flush();
    const rows = v.content().querySelectorAll("[data-rule-id]");
    const cal = rows[0].text(), clk = rows[1].text();
    assert.equal(cal.includes("fomc:1"), false, locale + " 日历类规则行不露内部事件 id：" + cal);
    assert.ok(cal.includes(WORDS[locale][0]), locale + " 日历类规则行写事件标题：" + cal);
    [cal, clk].forEach((line, i) => assert.ok(line.includes(WORDS[locale][1]), locale + " 规则 " + i + " 的提前量带单位：" + line));
    // 日历快照到手后，alerts 分节再来帧不重复拉日历（没有这条门，每次刷新都多一次取数）
    const pulls = () => v.snapshots().filter((c) => c.section === "calendar").length;
    const before = pulls();
    v.toolButton("settings").click();   // 设置页的可见分节含 alerts：会再拉一次 alerts
    await v.flush();
    assert.ok(v.snapshots().filter((c) => c.section === "alerts").length >= 2, "前提：设置页又拉了一次 alerts");
    assert.equal(pulls(), before, locale + " 日历快照已在手，alerts 再来帧不重复拉日历");
  }
  // 没有日历类规则就不多拉日历（后台不采集页面用不着的分节）
  const v0 = await boot({ alerts: () => snap("alerts", alertsData()) });
  v0.navButton("alerts").click();
  await v0.flush();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(v0.snapshots().some((c) => c.section === "calendar"), false, "没有日历类规则不拉日历快照");
});

/* ---------- ㉔ 资讯检索关键词上限与引擎契约一致（32）：输入框封顶、超长不发、占位符照实写 ---------- */
test("[V4-NEWS-KW-LIMIT] the news-search keyword limit is the engine contract's 32: the input is capped, an over-long keyword is never sent, and the placeholder states the real limit", { timeout: 10000 }, async () => {
  for (const locale of ["zh-CN", "en-US"]) {
    const v = await boot({}, { locale });
    v.navButton("news").click();
    await v.flush();
    const input = () => v.content().querySelector('[data-pkey="news-search"]');
    const sent = () => v.snapshots().filter((c) => c.section === "news" && c.params && c.params.search).map((c) => c.params.search.keyword);
    const sIn = input();
    assert.equal(sIn.getAttribute("maxlength"), "32", locale + " 输入框按引擎上限封顶");
    assert.ok(/1–32/.test(sIn.getAttribute("placeholder")), locale + " 占位符照实写上限：" + sIn.getAttribute("placeholder"));
    assert.equal(/64/.test(sIn.getAttribute("placeholder")), false, locale + " 占位符不再写 64");
    const kw = "k".repeat(32);
    sIn.value = kw;
    sIn.fire("keydown", { key: "Enter" });
    await v.flush();
    assert.deepEqual(sent(), [kw], locale + " 32 字关键词原样发出");
    const sIn2 = input();   // 回车会整页重渲，输入框换了新的
    assert.ok(sIn2, "重渲后仍有检索框");
    sIn2.value = kw + "x";
    sIn2.fire("keydown", { key: "Enter" });
    await v.flush();
    assert.deepEqual(sent(), [kw], locale + " 33 字关键词不发（不静默截断）：" + JSON.stringify(sent()));
  }
});

/* ---------- ㉕ 主图末价标签与纵轴刻度不叠字：末价落在某一档刻度附近时，那档刻度文字让位（网格线照画），其余刻度照画 ---------- */
test("[V4-CHART-TICK-TAG] when the last price sits on a gridline the axis tick text under the price tag is skipped (the gridline stays) and the other ticks are drawn", { timeout: 10000 }, async () => {
  // 16 个点在 100／200 之间交替、末点 150：补 6% 边距后值域 94–206，中线刻度正好是末价 150
  const points = Array.from({ length: 16 }, (_, i) => ({ timestamp: T0 - (16 - i) * MIN, price: i === 15 ? 150 : (i % 2 ? 200 : 100), volume: null }));
  const chart = { kind: "line", period: "intraday", range: "1d", interval: null, adjustment: null, points, bars: null, prevClose: 140, unit: "USD/oz",
    indicators: {}, stats: {}, notes: [], source: { providerId: "sina", fallbackFrom: [] }, timing: timing(), quality: quality(), error: null };
  const v = await boot({ detail: (input) => snap("detail", detailData(input.params.instrumentId, "intraday", { chart })) });
  v.row(A).click();
  await v.flush();
  const ops = v.content().querySelector("canvas.chart").ctxOps;
  const rects = ops.filter((o) => o[0] === "fillRect");
  assert.equal(rects.length, 1, "前提：一枚末价标签");
  const tagX = rects[0][1], tagY = rects[0][2], tagH = rects[0][4];
  const fs = tagH - 4;
  const axisTexts = ops.filter((o) => o[0] === "fillText" && o[2] === tagX + 4);   // 刻度文字与标签文字同一列
  const inTag = (y) => y + 2 > tagY && y - fs < tagY + tagH;
  const inside = axisTexts.filter((o) => inTag(o[3])), outside = axisTexts.filter((o) => !inTag(o[3]));
  assert.deepEqual(inside.map((o) => String(o[1])), ["150.00"], "标签范围内只有末价标签自己的文字（刻度文字不与它叠字）");
  assert.equal(outside.length, 4, "五档刻度画了四档（落在标签下的中线让位）：" + JSON.stringify(outside.map((o) => [String(o[1]), o[3]])));
  assert.equal(outside.some((o) => String(o[1]) === "150.00"), false, "与末价同值的中线刻度不画第二遍");
  // 网格线不受影响：最先落的 5 次 moveTo 仍是 5 条网格线的起点（夹具画布 640×300：padT 10、绘图高 266；昨收虚线也是从左缘起笔，所以不数总数）
  const gridStarts = ops.filter((o) => o[0] === "moveTo").slice(0, 5);
  assert.ok(gridStarts.every((o, i) => o[1] === 4 && Math.abs(o[2] - (10 + 266 * i / 4)) < 0.01), "网格线照画（5 条）：" + JSON.stringify(gridStarts));
});

/* ============================ S8 对抗审查回归（视图侧） ============================ */

const openAlertDialog = async (v) => {
  v.navButton("alerts").click();
  await v.flush();
  v.content().querySelector('[data-tool="alert-new"]').click();
  await v.flush();
  return v.overlay().querySelector(".dialog");
};
const openDiagPage = async (v) => {
  v.toolButton("settings").click();
  await v.flush();
  v.content().querySelector('[data-pkey="set-diag"]').click();
  await v.flush();
};
const openSearchDialog = async (v) => {
  v.doc.fire("keydown", v.doc.body, { key: "k", metaKey: true, preventDefault() {} });
  await v.flush();
  return v.overlay().querySelector(".dialog");
};
const diagWithProviders = (providers) => {
  const dd = diagData();
  dd.health.providers = providers;
  return dd;
};
const APPROVED_PROV = (id, gate, circuit) => ({ id, admission: "APPROVED", enabled: true, consentOk: true, gateReason: gate || null,
  circuit: circuit || { state: "closed", openUntil: null, halfOpenProbe: false }, budget: { used: 0, limit: 480, day: "2026-12-09" } });

test("[V4-ALERT-DIALOG-LOADING] 事件清单还没到时打开事件预警弹层：占位项不算已选事件（提交禁用并说明清单在加载）；日历帧到达后弹层里的事件选项补齐、可提交", { timeout: 10000 }, async () => {
  const cal = deferred();
  const receipts = [];
  const act = (input) => { receipts.push(input); return { ok: true, data: {} }; };
  const v = await boot({ calendar: () => cal, action: act });
  const dlg = await openAlertDialog(v);
  assert.ok(dlg, "创建弹层打开");
  const type = dlg.querySelector("select");
  const eventSel = dlg.querySelector('[data-pkey="alert-event"]');
  const ok = dlg.all("button").find((b) => b.textContent === "创建规则");
  type.value = "calendar_before";
  type.fire("change", { target: type });
  await v.flush();
  assert.equal(eventSel.value, "", "占位项的值为空：不算选了事件（真实 DOM 里没设值的 option 取值等于文字）");
  assert.equal(ok.disabled, true, "事件清单未到：提交禁用");
  assert.ok(ok.title.indexOf("加载") >= 0, "说明是清单还在加载：" + ok.title);
  ok.click();   // 禁用态下强点：门控函数也不放行
  assert.equal(receipts.filter((r) => r.action === "alert.create").length, 0, "缺事件不发 alert.create");
  const event = calendarData().events[0];
  cal.resolve(snap("calendar", calendarData()));
  await v.flush();
  await v.flush();
  assert.ok(eventSel.all("option").some((o) => o.value === event.id), "日历帧到达后事件选项补齐（弹层不必重开）");
  assert.equal(ok.disabled, false, "选中事件后可提交");
  ok.click();
  await v.flush();
  const sent = receipts.find((r) => r.action === "alert.create");
  assert.ok(sent, "alert.create 已发");
  assert.equal(sent.eventId, event.id, "事件 id 是日历里的真事件");
  // 清单到了但窗口内没有事件：如实说没有，仍不能提交
  const v2 = await boot({ calendar: () => snap("calendar", Object.assign(calendarData(), { events: [] })), action: act });
  const dlg2 = await openAlertDialog(v2);
  const type2 = dlg2.querySelector("select");
  type2.value = "calendar_before";
  type2.fire("change", { target: type2 });
  await v.flush();
  const ok2 = dlg2.all("button").find((b) => b.textContent === "创建规则");
  assert.equal(ok2.disabled, true, "窗口内没有事件：提交禁用");
  assert.ok(ok2.title.indexOf("没有") >= 0, "说明是窗口内没有事件：" + ok2.title);
});

test("[V4-R01-IND] 快切指标：旧意图的迟到回包不落地（与资产、周期同一道乱序防线）", { timeout: 10000 }, async () => {
  const pend = [];
  const v = await boot({
    detail: (input) => {
      // 回包在「请求发出时」按当时的意图定下来：MACD 帧 10 个点、带对比的帧 12 个点、其余 16 个点
      const ind = input.params.indicators && input.params.indicators[0];
      const cmp = input.params.compare;
      const base = detailData(input.params.instrumentId, input.params.period || "intraday");
      const chart = Object.assign({}, base.chart, {
        points: linePoints(ind === "macd" ? 10 : cmp ? 12 : 16, 2380),
        indicators: ind === "macd" ? { macd: [{ timestamp: T0, macd: 1, signal: 1, histogram: 1 }] } : (ind ? { ma: { "5": [1, 2] } } : {}),
      });
      const data = Object.assign(base, { chart });
      if (cmp) data.compare = { instrumentId: cmp, ok: true, points: linePoints(12, 150), source: { providerId: "tencent", fallbackFrom: [] }, timing: timing(), quality: quality(), error: null };
      const reply = snap("detail", data, { queryKey: "detail|" + JSON.stringify(input.params) });
      const p = deferred();
      pend.push(p);
      return p.then(() => reply);
    },
  });
  const depth = () => { const m = /(\d+) 个点/.exec(v.content().text()); return m ? Number(m[1]) : null; };
  v.row(A).click();
  await v.flush();
  pend.shift().resolve();                     // 首帧：无指标
  await v.flush();
  assert.equal(depth(), 16, "前提：首帧 16 个点");
  v.content().querySelector('[data-pkey="ind:macd"]').click();
  v.content().querySelector('[data-pkey="ind:ma"]').click();   // 紧接着切 MA
  await v.flush();
  assert.equal(pend.length, 2, "两次切换各发一次请求");
  pend[1].resolve();                          // MA 的回包先到
  await v.flush();
  assert.equal(depth(), 16, "当前意图 MA：回包落地");
  pend[0].resolve();                          // MACD 的旧回包后到
  await v.flush();
  assert.equal(depth(), 16, "旧指标（MACD 帧 10 个点）的迟到回包不盖住当前意图");
  // 对比这一维今天换不出「在途时再换」：选了对比会先把详情快照作废（整块转加载），清除／换对比的入口要等新帧落地才回来。
  // 入参一致性检查（intentIsCurrent）对指标、对比一视同仁；离线用例只锁走得到的指标这一维。
});

test("[V4-DIAG-CIRCUIT] 诊断页熔断状态走词典、取值与引擎一致：half-open 与 frozen-* 各有人话，不再把半开和冻结显示成「正常」", { timeout: 30000 }, async () => {
  const CASES = [
    ["zh-CN", "half-open", "半开"], ["zh-CN", "frozen-auth", "冻结 · 凭据失效"], ["zh-CN", "frozen-quota", "冻结 · 额度用尽"], ["zh-CN", "frozen-rate", "冻结 · 触发限流"],
    ["en-US", "frozen-auth", "frozen · auth rejected"], ["en-US", "frozen-quota", "frozen · quota exhausted"], ["en-US", "frozen-rate", "frozen · rate limited"],
  ];
  for (const [locale, state, word] of CASES) {
    const v = await boot({ diagnostics: () => prodFrame(snap("diagnostics", diagWithProviders([APPROVED_PROV("sina", null, { state, openUntil: null, halfOpenProbe: state === "half-open" })]))) }, { locale });
    await openDiagPage(v);
    const txt = v.content().text();
    assert.ok(txt.includes("熔断 " + word) || txt.includes("Circuit " + word), locale + " " + state + " → " + word + "：" + txt.slice(0, 400));
    assert.equal(txt.includes("熔断 正常"), false, locale + " " + state + " 不得显示成正常");
    assert.equal(txt.includes("Circuit closed"), false, locale + " " + state + " 不得显示成 closed");
  }
  // 对照：closed 照旧是「正常」
  const v = await boot({ diagnostics: () => prodFrame(snap("diagnostics", diagWithProviders([APPROVED_PROV("sina")]))) });
  await openDiagPage(v);
  assert.ok(v.content().text().includes("熔断 正常"), "closed → 正常");
});

test("[V4-DIAG-GATE] 诊断页数据源行的门结论走词典（与设置页同一批码、同一份词条），不露内部码", { timeout: 15000 }, async () => {
  const dd = diagWithProviders([APPROVED_PROV("finnhub", "credential"), { id: "jin10", admission: "BLOCKED", enabled: false, consentOk: false, gateReason: "admission",
    circuit: { state: "closed", openUntil: null, halfOpenProbe: false }, budget: { used: 0, limit: 480, day: "2026-12-09" } }]);
  const v = await boot({ diagnostics: () => prodFrame(snap("diagnostics", dd)) });
  await openDiagPage(v);
  const txt = v.content().text();
  assert.ok(txt.includes("未设置凭据"), "credential → 未设置凭据：" + txt.slice(0, 400));
  assert.ok(txt.includes("未通过准入审核"), "admission → 未通过准入审核");
  assert.equal(/\bcredential\b/.test(txt), false, "不露内部码 credential");
  assert.equal(/\badmission\b/.test(txt), false, "不露内部码 admission");
  const ve = await boot({ diagnostics: () => prodFrame(snap("diagnostics", dd)) }, { locale: "en-US" });
  await openDiagPage(ve);
  const txe = ve.content().text();
  assert.ok(txe.includes("credential missing") && txe.includes("not admitted"), "英文同样走词条：" + txe.slice(0, 400));
  assert.equal(/\badmission\b/.test(txe), false, "英文不露内部码 admission");
});

test("[V4-IME-ESC] 输入法组合中按 Esc（取消候选词）不关弹层：归输入法，弹层与草稿保留；组合结束后普通 Esc 照常关闭", { timeout: 10000 }, async () => {
  const v = await boot();
  await openSearchDialog(v);
  const input = v.overlay().querySelector('[data-pkey="search-input"]');
  assert.ok(input, "搜索弹层打开");
  v.doc.fire("compositionstart", input, { target: input });
  input.value = "黄";
  v.doc.fire("keydown", v.doc.body, { key: "Escape", isComposing: true, target: input });
  await v.flush();
  assert.ok(v.overlay().querySelector(".dialog"), "组合中的 Escape 不关弹层");
  assert.equal(v.overlay().querySelector('[data-pkey="search-input"]').value, "黄", "草稿保留");
  v.doc.fire("compositionend", input, { target: input });
  await v.flush();
  v.doc.fire("keydown", v.doc.body, { key: "Escape", target: input });
  await v.flush();
  assert.equal(v.overlay().children.length, 0, "组合结束后普通 Escape 关闭弹层");
  // Safari 式：结束组合的那次 Escape 不带 isComposing、但 keyCode 是 229——同样不关
  const v2 = await boot();
  await openSearchDialog(v2);
  const input2 = v2.overlay().querySelector('[data-pkey="search-input"]');
  v2.doc.fire("compositionstart", input2, { target: input2 });
  v2.doc.fire("keydown", v2.doc.body, { key: "Escape", keyCode: 229, target: input2 });
  await v.flush();
  assert.ok(v2.overlay().querySelector(".dialog"), "keyCode 229 的 Escape 不关弹层");
});

test("[V4-SEARCH-MORE] 「更多结果」是追加：上一段的行留着、总数增加；换关键词从头开始", { timeout: 10000 }, async () => {
  const calls = [];
  const pageOf = (offset) => Array.from({ length: 20 }, (_, i) => ({ instrumentId: "custom:page:" + (offset + i), symbol: "P" + (offset + i), name: { zh: "结果 " + (offset + i), en: "r" + (offset + i) } }));
  const v = await boot({
    action: (input) => {
      if (input.action !== "search.instruments") return { ok: true, data: {} };
      calls.push(input);
      return { ok: true, data: { items: pageOf(input.offset || 0), online: null } };
    },
  });
  await openSearchDialog(v);
  await v.flush();
  const rows = () => v.overlay().all("button").filter((b) => String(b.getAttribute("data-pkey") || "").indexOf("search-row:") === 0);
  const rowKey = (i) => "search-row:custom:page:" + i;
  assert.deepEqual(rows().map((b) => b.getAttribute("data-pkey")).slice(0, 2), [rowKey(0), rowKey(1)], "第一页 20 行");
  assert.equal(rows().length, 20);
  const more = () => v.overlay().querySelector('[data-pkey="search-more"]');
  assert.ok(more(), "满页 → 有「更多结果」");
  more().click();
  await v.flush();
  assert.deepEqual(calls.map((c) => c.offset), [0, 20], "第二段请求 offset=20");
  assert.equal(rows().length, 40, "追加：两段都在");
  assert.equal(rows()[0].getAttribute("data-pkey"), rowKey(0), "第一段的首行还在最前");
  assert.equal(rows()[39].getAttribute("data-pkey"), rowKey(39), "第二段的末行接在最后");
  assert.equal(v.overlay().all("button").filter((b) => b.getAttribute("data-pkey") === "search-more").length, 1, "「更多结果」按钮只有一枚");
  assert.equal(v.overlay().all("div").filter((d) => d.getAttribute("class") === "empty" && d.textContent === "加载中…").length, 0, "加载占位不残留");
  more().click();                                                    // 第三段：满页就继续有「更多结果」
  await v.flush();
  assert.deepEqual(calls.map((c) => c.offset), [0, 20, 40], "第三段请求 offset=40");
  assert.equal(rows().length, 60, "三段都在");
  assert.equal(v.overlay().all("button").filter((b) => b.getAttribute("data-pkey") === "search-more").length, 1, "「更多结果」按钮仍只有一枚");
  assert.equal(v.overlay().all("div").filter((d) => d.textContent === "本地目录").length, 1, "「本地目录」小标题只在段首写一次，不随追加重复");
  // 换关键词：从头开始
  const input = v.overlay().querySelector('[data-pkey="search-input"]');
  input.value = "白银";
  input.fire("keydown", { key: "Enter" });
  await v.flush();
  assert.equal(calls[calls.length - 1].offset, 0, "新检索 offset 归零");
  assert.equal(calls[calls.length - 1].keyword, "白银");
  assert.equal(rows().length, 20, "新检索整表替换");
});

test("[V4-ALERT-SINGLE-FLIGHT] 创建规则的回执没回来之前重复点「创建规则」只发一次 alert.create（建规则不幂等）；失败后表单保留、按钮恢复", { timeout: 10000 }, async () => {
  const reply = deferred();
  const receipts = [];
  const v = await boot({ action: (input) => { receipts.push(input); return input.action === "alert.create" ? reply : { ok: true, data: {} }; } });
  const dlg = await openAlertDialog(v);
  const ok = dlg.all("button").find((b) => b.textContent === "创建规则");
  assert.equal(ok.disabled, false, "前提：默认类型必填齐");
  ok.click();
  ok.click();   // 双击
  await v.flush();
  assert.equal(receipts.filter((r) => r.action === "alert.create").length, 1, "在途期间只发一次");
  assert.equal(ok.disabled, true, "在途期间按钮禁用");
  reply.resolve({ ok: false, error: { code: "busy" } });
  await v.flush();
  assert.ok(v.overlay().querySelector(".dialog"), "失败：弹层不关");
  assert.equal(ok.disabled, false, "失败后可重试");
});

test("[V4-ALERT-PCT-DEFAULT] 阈值缺省随类型走：百分比／波动类不拿现价当阈值（2400% 永远不会触发），要用户自己填；切回价格类恢复现价缺省", { timeout: 10000 }, async () => {
  const v = await boot();
  const dlg = await openAlertDialog(v);
  const type = dlg.querySelector("select");
  const ok = dlg.all("button").find((b) => b.textContent === "创建规则");
  const thr = dlg.all("input").find((i) => i.getAttribute("type") === "number");
  assert.equal(Number(thr.value), 2391.5, "前提：价格类预填现价");
  type.value = "pct_change";
  type.fire("change", { target: type });
  await v.flush();
  assert.equal(thr.value, "", "百分比类不预填现价");
  assert.equal(ok.disabled, true, "要用户填一个百分比");
  type.value = "short_volatility";
  type.fire("change", { target: type });
  await v.flush();
  assert.equal(thr.value, "", "波动类同样不预填");
  type.value = "period_high_low";
  type.fire("change", { target: type });
  await v.flush();
  assert.equal(Number(thr.value), 2391.5, "区间高低类是价格口径：预填现价");
  type.value = "price_cross_down";
  type.fire("change", { target: type });
  await v.flush();
  assert.equal(Number(thr.value), 2391.5, "切回价格类：现价缺省恢复");
  assert.equal(ok.disabled, false);
});

test("[V4-SEARCH-IME-ENTER] 搜索框里输入法组合中的回车是上屏，不发检索；组合结束后回车照常立即检索", { timeout: 10000 }, async () => {
  const calls = [];
  const v = await boot({ action: (input) => { if (input.action === "search.instruments") calls.push(input); return { ok: true, data: { items: [], online: null } }; } });
  await openSearchDialog(v);
  await v.flush();
  assert.equal(calls.length, 1, "前提：打开时发了一次空检索");
  const input = v.overlay().querySelector('[data-pkey="search-input"]');
  v.doc.fire("compositionstart", input, { target: input });
  input.value = "白";
  input.fire("keydown", { key: "Enter", isComposing: true });
  await v.flush();
  assert.equal(calls.length, 1, "组合中的回车不发检索");
  v.doc.fire("compositionend", input, { target: input });
  await v.flush();
  input.fire("keydown", { key: "Enter" });
  await v.flush();
  assert.equal(calls.length, 2, "组合结束后回车立即检索");
  assert.equal(calls[1].keyword, "白");
});

test("[V4-PROBE-PER-SOURCE] 诊断页探测冷却是按源的：探了一个源，别的已准入源的「测试报价」照常可点（与挂载按源计冷却同口径）", { timeout: 10000 }, async () => {
  const v = await boot({ diagnostics: () => prodFrame(snap("diagnostics", diagWithProviders([APPROVED_PROV("sina"), APPROVED_PROV("tencent")]))) });
  await openDiagPage(v);
  v.content().querySelector('[data-pkey="probe:sina"]').click();
  await v.flush();
  const sina = v.content().querySelector('[data-pkey="probe:sina"]');
  const tc = v.content().querySelector('[data-pkey="probe:tencent"]');
  assert.equal(sina.disabled, true, "探测过的源进入冷却");
  assert.ok(sina.textContent.indexOf("冷却") === 0, "冷却倒计时写在按钮上：" + sina.textContent);
  assert.equal(tc.disabled, false, "别的源的探测按钮不受影响");
  assert.equal(tc.textContent, "测试报价");
  // 重渲不丢冷却：离开诊断页再回来（整页重建），探测过的源仍是冷却态，别的源照常可点
  v.content().querySelector('[data-pkey="diag-back"]').click();
  await v.flush();
  await openDiagPage(v);
  const sina2 = v.content().querySelector('[data-pkey="probe:sina"]');
  const tc2 = v.content().querySelector('[data-pkey="probe:tencent"]');
  assert.equal(sina2 === sina, false, "前提：按钮是重建出来的新节点");
  assert.equal(sina2.disabled, true, "重建后冷却还在：按钮仍是禁用态：" + sina2.textContent);
  assert.ok(sina2.textContent.indexOf("冷却") === 0, "倒计时接着写：" + sina2.textContent);
  assert.equal(tc2.disabled, false, "别的源重建后照常可点");
});

test("[V4-EN-PLURAL-2] 英文单复数补齐：日历某天 1 项、图例 1 根 K 线、收藏 1 条，数量为 1 用单数", { timeout: 15000 }, async () => {
  const v = await boot({}, { locale: "en-US" });
  v.navButton("calendar").click();
  await v.flush();
  const dayKey = calendarData().days[0].date;
  const dayBtn = v.content().all("button").find((b) => String(b.getAttribute("aria-label") || "").indexOf(dayKey) >= 0);
  assert.ok(dayBtn, "日历上有这一天");
  assert.equal(dayBtn.getAttribute("aria-label"), dayKey + " · 1 item · 1 important", "日历某天 1 项");
  const one = candleChart();
  one.bars = one.bars.slice(0, 1);
  const v2 = await boot({ detail: (input) => prodFrame(snap("detail", detailData(A, input.params.period || "intraday", { chart: one }))) }, { locale: "en-US" });
  v2.row(A).click();
  await v2.flush();
  assert.ok(v2.content().text().includes("1 bar · "), "图例 1 根 K 线用单数：" + v2.content().text().slice(0, 300));
  const v3 = await boot({ news: () => prodFrame(snap("news", { streams: [], bookmarks: [newsRow("bm1", { bookmarked: true, safeUrl: "https://www.eastmoney.com/a/bm1", url: "https://www.eastmoney.com/a/bm1" })],
    items: [], sources: [], search: null })) }, { locale: "en-US" });
  v3.navButton("news").click();
  await v3.flush();
  v3.content().querySelector('[data-pkey="news-tab:fav"]').click();
  await v3.flush();
  // 整句相等才算：复数句「Saved: 1 items …」包含单数句做前缀，includes 分不出来（变异 bookmarks-scope-plural 因此活过一轮）
  const scope3 = v3.content().all("div").filter((d) => d.textContent.indexOf("Saved: ") === 0).map((d) => d.textContent);
  assert.deepEqual(scope3, ["Saved: 1 item (includes bookmark links without loaded text)"], "收藏 1 条用单数（整句相等）");
  // 批量移除确认框：只选 1 项用单数
  const v4 = await boot({}, { locale: "en-US" });
  v4.navButton("watch").click();
  await v4.flush();
  const tool4 = (k) => v4.content().querySelector('[data-tool="' + k + '"]');
  tool4("listmenu").click();
  await v4.flush();
  v4.overlay().all("button").find((b) => b.textContent === "Manage").click();
  await v4.flush();
  v4.content().querySelector('[data-pkey="pick:' + A + '"]').click();
  await v4.flush();
  tool4("batch").click();
  await v4.flush();
  v4.overlay().all("button").find((b) => b.textContent === "Remove selected (1)").click();
  await v4.flush();
  assert.ok(v4.overlay().text().includes("Remove the 1 selected item? "), "批量移除 1 项用单数：" + v4.overlay().text().slice(0, 300));
});

test("[V4-ALERT-DESC-UNITS] 规则摘要里的冷却与「一次性」走词典：中文「15 分钟 · 仅一次」、英文「15 min · once」，不露 min／1× 字面量", { timeout: 10000 }, async () => {
  const vz = await boot();
  vz.navButton("alerts").click();
  await vz.flush();
  const zh = vz.content().text();
  assert.ok(zh.includes("15 分钟"), "冷却带中文单位：" + zh.slice(0, 300));
  assert.equal(zh.includes("15min"), false, "中文不露 min 字面量");
  assert.ok(zh.includes("仅一次"), "一次性规则有中文说法");
  assert.equal(zh.includes("1×"), false, "中文不露 1× 字面量");
  const ve = await boot({}, { locale: "en-US" });
  ve.navButton("alerts").click();
  await ve.flush();
  const en = ve.content().text();
  assert.ok(en.includes("15 min"), "英文冷却单位：" + en.slice(0, 300));
  assert.equal(en.includes("15min"), false, "英文不留连写");
  assert.ok(/\bonce\b/.test(en), "一次性规则的英文说法");
  assert.equal(en.includes("1×"), false, "英文不露 1× 字面量");
});

test("[V4-NEWS-REFRESH-DURING-MORE] 续页在途时来了首屏刷新（用户不在顶部）：刷新帧仍按首屏处理——新条目进「查看 N 条新消息」，不被当成续页悄悄接在后面", { timeout: 15000 }, async () => {
  const more = deferred();
  let fullCalls = 0;
  const v = await boot({
    news: (input) => {
      const p = input.params || {};
      if (p.cursors) return more.then(() => snap("news", {
        streams: [{ providerId: "eastmoney", items: [newsRow("n9")], cursor: null, hasMore: false, reset: false, error: null, timing: timing(), quality: quality() }],
        items: [newsRow("n9")], sources: [{ providerId: "eastmoney", available: true, reason: null }], search: null }, { queryKey: "news|more" }));
      fullCalls += 1;
      const fresh = fullCalls >= 2 ? [newsRow("n0", { publishedAt: T0 - MIN })] : [];   // 第二次首屏：多了一条更新的 n0
      return snap("news", {
        streams: [{ providerId: "eastmoney", items: fresh.concat([newsRow("n1", { publishedAt: T0 - 5 * MIN })]), cursor: "c1", hasMore: true, reset: false, error: null, timing: timing(), quality: quality() }],
        items: fresh.concat([newsRow("n1", { publishedAt: T0 - 5 * MIN })]), sources: [{ providerId: "eastmoney", available: true, reason: null }], search: null,
      }, { queryKey: "news|full" + fullCalls });
    },
  });
  v.navButton("news").click();
  await v.flush();
  const ids = () => v.content().querySelectorAll("[data-news-id]").map((n) => n.getAttribute("data-news-id"));
  assert.deepEqual(ids(), ["n1"], "前提：首屏一条");
  v.content().querySelector('[data-tool="news-more"]').click();     // 续页在途
  await v.flush();
  v.content().querySelector(".page").scrollTop = 200;               // 用户往下读着（不在顶部）
  v.triggerIO(false);
  v.triggerIO(true);                                                // 回到可见：首屏刷新，多了一条更新的 n0
  await v.flush();
  await v.flush();
  const pend = () => v.content().all("button").find((b) => b.textContent.indexOf("查看 ") === 0 && b.textContent.indexOf("条新消息") > 0);
  assert.ok(pend(), "首屏刷新的新条目进「查看 N 条新消息」，不直接接在列表后面");
  assert.equal(pend().textContent, "查看 1 条新消息");
  assert.equal(ids().indexOf("n0") >= 0, false, "用户没点之前不插进列表");
  pend().click();
  await v.flush();
  assert.ok(ids().indexOf("n0") >= 0, "点击后插入");
  more.resolve();
  await v.flush();
  await v.flush();
  assert.ok(ids().indexOf("n9") >= 0, "续页条目随后并入");
});

test("[V4-NEWS-REFRESH-DROPS-SOURCE] 续页在途时来了首屏刷新、其中不再列出某个出过错的源：那个源的重试入口随首屏帧撤下（首屏帧是全量，不按续页合并）", { timeout: 15000 }, async () => {
  const more = deferred();
  let fullCalls = 0;
  const okStream = (items, cursor, hasMore) => ({ providerId: "eastmoney", items, cursor, hasMore, reset: false, error: null, timing: timing(), quality: quality() });
  const badStream = { providerId: "jin10", items: [], cursor: null, hasMore: false, reset: false, error: { code: "credential" }, timing: timing(), quality: quality() };
  const v = await boot({
    news: (input) => {
      const p = input.params || {};
      if (p.cursors) return more.then(() => snap("news", { streams: [okStream([newsRow("n9")], null, false)], items: [newsRow("n9")], search: null }, { queryKey: "news|more" }));
      fullCalls += 1;
      const first = fullCalls === 1;
      return snap("news", {
        streams: first ? [okStream([newsRow("n1")], "c1", true), badStream] : [okStream([newsRow("n1")], "c1", true)],
        items: [newsRow("n1")],
        sources: first ? [{ providerId: "eastmoney", available: true, reason: null }, { providerId: "jin10", available: false, reason: "credential" }]
          : [{ providerId: "eastmoney", available: true, reason: null }],
        search: null,
      }, { queryKey: "news|full" + fullCalls });
    },
  });
  v.navButton("news").click();
  await v.flush();
  const retry = () => v.content().querySelector('[data-pkey="news-retry:jin10"]');
  assert.ok(retry(), "前提：出错的源有自己的重试入口");
  v.content().querySelector('[data-tool="news-more"]').click();     // 续页在途
  await v.flush();
  v.content().querySelector(".page").scrollTop = 200;               // 不在顶部：回可见触发首屏刷新
  v.triggerIO(false);
  v.triggerIO(true);
  await v.flush();
  await v.flush();
  assert.equal(retry(), null, "首屏帧不再列出这个源：重试入口撤下（不按续页把旧流留下来）");
  more.resolve();
  await v.flush();
  await v.flush();
  assert.equal(retry(), null, "续页回包（只列 eastmoney）之后仍不回来");
});

test("[V4-ALERT-DIALOG-KEEP-SELECTION] 弹层开着时又来一帧日历（回到可见触发的刷新）：事件选项就地重填，选中的那一个不变", { timeout: 10000 }, async () => {
  const two = calendarData();
  two.events.push(Object.assign({}, two.events[0], { id: "ecb:2", scheduledAt: T0 + 2 * 3600 * 1000, title: "欧央行利率决议", importance: 4 }));
  let calCalls = 0;
  const receipts = [];
  const v = await boot({
    calendar: () => { calCalls += 1; return prodFrame(snap("calendar", two)); },
    action: (input) => { receipts.push(input); return { ok: true, data: {} }; },
  });
  v.navButton("calendar").click();
  await v.flush();
  assert.equal(v.content().querySelectorAll('[data-tool="event-bell"]').length, 2, "前提：两个事件各有提醒入口");
  // 从第二个事件的铃铛进来：事件预填
  v.content().querySelector('[data-pkey="event-bell:ecb:2"]').click();
  await v.flush();
  const eventSel = () => v.overlay().querySelector('[data-pkey="alert-event"]');
  assert.equal(eventSel().value, "ecb:2", "前提：预填的是点铃铛的那个事件");
  assert.equal(eventSel().all("option").length, 2, "前提：两个事件都在选项里");
  assert.equal(v.overlay().querySelector(".dialog").querySelector("select").value, "calendar_before", "从事件铃铛进来：类型落在事件预警上（否则建出的是价格规则）");
  const before = calCalls;
  v.triggerIO(false);
  v.triggerIO(true);                                    // 回到可见：日历页重拉一帧
  assert.ok(await v.until(() => calCalls > before, 3000), "前提：日历又拉了一帧");
  await v.flush();
  await v.flush();
  assert.equal(eventSel().all("option").length, 2, "重填后还是两个选项");
  assert.equal(eventSel().value, "ecb:2", "选中的那一个不变（不落回第一项）");
  const okBtn = v.overlay().querySelector(".dialog").all("button").find((b) => b.textContent === "创建规则");
  assert.equal(okBtn.disabled, false, "前提：可提交（缺项说明：" + okBtn.title + "）");
  okBtn.click();
  await v.flush();
  const sent = receipts.find((r) => r.action === "alert.create");
  assert.equal(sent && sent.eventId, "ecb:2", "提交的仍是选中的事件：" + JSON.stringify(sent));
});

/* ============================ S8 修复环 1e（审查线索 C-F7／B-P3-6／B-P3-11） ============================ */
test("[V4-ALERT-STATE-INVALID] 引擎拒收的规则（state INVALID）在规则行如实说「规则无效」：不说布防中、不露内部码；其他规则照旧", { timeout: 10000 }, async () => {
  for (const [locale, word, wrong] of [["zh-CN", "规则无效", "布防中"], ["en-US", "Invalid rule", "Arming"]]) {
    const d = alertsData();
    d.rules.push(Object.assign({}, d.rules[0], { id: "r3", title: "旧版本写法", state: "INVALID" }));
    d.settings.enabled = true;
    const v = await boot({ alerts: () => snap("alerts", d) }, { locale });
    v.navButton("alerts").click();
    await v.flush();
    const txt = v.content().text();
    assert.ok(txt.includes(word), locale + " 规则行说规则无效：" + txt.slice(0, 500));
    assert.equal(txt.includes("INVALID"), false, locale + " 不露内部码 INVALID：" + txt.slice(0, 500));
    assert.equal(txt.includes(wrong), false, locale + " 不说成布防中：" + txt.slice(0, 500));
    assert.equal((txt.match(new RegExp(word, "g")) || []).length, 1, locale + " 只有那一条规则说无效：" + txt.slice(0, 500));
  }
});

// 诊断页取值照挂载真实输出（extension-market.cjs 的 moduleState / engineBrief / sectionDiagnostics / startEngineIfNeeded，
// 引擎 lifecycle 的 setState 取值）：码 → 人话；没收录的码原样显示（与来源行权限分类同一口径，契约 §7 规则 16）。
test("[V4-DIAG-WORDS] 诊断页全页人话：模块、引擎、路由、计数、平台、挂载计数、说明行都走词典（没收录的码原样显示）；与结构化行重复的说明行不再重复", { timeout: 15000 }, async () => {
  const dd = diagData();
  dd.health.routes = { "instrument.search": ["coingecko"], "quote.batch": ["sina", "tencent"] };
  dd.module = { enabled: true, state: "loading", reason: "not_started" };
  dd.engine = { role: "peer", status: "starting", reason: "owner_lost", generation: 3 };
  dd.platform = { os: "darwin", endpointKind: "short-dir-fallback" };
  dd.counts = { engine_start_failed: 1, market_alerts: 2, some_future_key: 3 };
  dd.notes = ["market-mcp-removed", "local-only", "module=loading reason=not_started", "engine=peer/starting reason=owner_lost",
    "engine-load-failed (market-engine.cjs 缺失或损坏，其它扩展功能不受影响)", "engine-dir=dir_ancestor", "pet-notify-channel-blocked",
    "triggers=boot,view,config,credential", "diag engine_start_failed×1", "something-new=1"];
  const v = await boot({ diagnostics: () => prodFrame(snap("diagnostics", dd)) });
  await openDiagPage(v);
  const txt = v.content().text();
  const WANT = ["启动中 · 引擎尚未启动", "跟随其他窗口 · 启动中 · 代际 3 · 主控窗口已退出", "路由 · 资产搜索", "路由 · 批量报价", "新浪财经 / 腾讯财经",
    "查询 9 · 外部请求 3 · 缓存命中 4 · 失败 0", "macOS · 本地套接字（短目录回退）", "挂载计数 · 引擎启动失败", "挂载计数 · 配置项 market_alerts",
    "some_future_key", "行情 MCP 已移除", "仅本地运行", "其它扩展功能不受影响", "引擎目录不可用 · 上级目录不可信", "宠物通知通道未接通",
    "引擎启动触发源：扩展加载、打开行情页、修改设置、填入凭据", "something-new=1"];
  for (const w of WANT) assert.ok(txt.includes(w), "应显示「" + w + "」：" + txt.slice(0, 900));
  const RAW = ["owner", "peer", "starting", "owner_lost", "not_started", "loading", "darwin", "short-dir-fallback", "queries", "→", "engine_start_failed",
    "market-mcp-removed", "local-only", "pet-notify-channel-blocked", "triggers=", "diag ", "module=", "engine=", "engine-dir", "dir_ancestor",
    "engine-load-failed", "market-engine.cjs", "boot", "view,", "credential"];
  for (const r of RAW) assert.equal(txt.includes(r), false, "不露内部码 " + r + "：" + txt.slice(0, 900));
  // 与结构化行重复的说明行只出现一次
  assert.equal((txt.match(/引擎尚未启动/g) || []).length, 1, "模块说明行与模块状态行重复：不显示第二遍：" + txt.slice(0, 900));
  assert.equal((txt.match(/跟随其他窗口/g) || []).length, 1, "引擎说明行与引擎行重复：不显示第二遍：" + txt.slice(0, 900));
  assert.equal((txt.match(/引擎启动失败/g) || []).length, 1, "挂载计数的说明行与计数行重复：不显示第二遍：" + txt.slice(0, 900));
  // 没有结构化字段的帧（旧挂载）：说明行照常显示，不丢信息
  const d2 = diagData();
  delete d2.counts;
  delete d2.engine;
  delete d2.module;
  d2.notes = ["module=active", "engine=owner/active", "diag engine_start_failed×1"];
  const v2 = await boot({ diagnostics: () => prodFrame(snap("diagnostics", d2)) });
  await openDiagPage(v2);
  const t2 = v2.content().text();
  assert.ok(t2.includes("挂载计数：引擎启动失败×1"), "没有结构化计数时说明行照常显示：" + t2.slice(0, 600));
  assert.ok(t2.includes("引擎：主控窗口／运行中"), "没有结构化引擎字段时说明行照常显示：" + t2.slice(0, 600));
  assert.ok(t2.includes("模块：运行中"), "没有结构化模块字段时说明行照常显示：" + t2.slice(0, 600));
  // 英文同一份取值
  const ve = await boot({ diagnostics: () => prodFrame(snap("diagnostics", dd)) }, { locale: "en-US" });
  await openDiagPage(ve);
  const txe = ve.content().text();
  const WANTE = ["Starting · engine not started yet", "Following another window · Starting · ", "owner window gone; re-electing", "Routes · Batch quotes",
    "queries 9 · upstream 3 · cache hits 4 · failures 0", "macOS · local socket (short-directory fallback)", "Mount counters · engine start failed",
    "Market MCP removed", "Local only", "Pet notification channel not wired", "Engine file missing or damaged; other extension features are unaffected"];
  for (const w of WANTE) assert.ok(txe.includes(w), "en 应显示「" + w + "」：" + txe.slice(0, 900));
  const RAWE = ["peer", "starting", "owner_lost", "darwin", "short-dir-fallback", "→", "market-mcp-removed", "local-only", "triggers=", "module=", "engine="];
  for (const r of RAWE) assert.equal(txe.includes(r), false, "en 不露内部码 " + r + "：" + txe.slice(0, 900));
});

/* 环境结论（挂载层 ENGINE_VERDICT_REASONS：平台门 platform-unsupported / 端点放不下 endpoint-too-long）。用户反馈
 * （2026-12-15，Windows 实机截图）：状态条「引擎未就绪」、诊断页引擎行「无 · 启动失败 · 代际 0 · 当前平台不支持行情引擎」——
 * 都像「再等等就起得来」或「起过一次没起成」，而实际是本进程内不会变的结论。取值照挂载真实输出（engineBrief / absentGate /
 * sectionDiagnostics）。现引擎在 win32 上同样运行、不再给出 platform-unsupported（留着是为配旧产物）；这里用合成帧锁视图逻辑，
 * 真实链路见 V4-ENGINE-LIVE-WIN。 */
test("[V4-ENGINE-VERDICT] 环境结论如实：平台不支持时状态条与数据页说结论（不说「引擎未就绪」），诊断页引擎行不说「启动失败 · 代际 0」；其他 no_owner 原因照旧", { timeout: 20000 }, async () => {
  const cases = [
    ["zh-CN", "当前平台不支持行情引擎", "引擎未就绪", "启动失败", "代际 0"],
    ["en-US", "not supported on this platform", "Engine not ready", "Failed to start", "Gen 0"],
  ];
  for (const [locale, verdict, notReady, failedToStart, gen0] of cases) {
    const engine = { role: "none", status: "failed", reason: "platform-unsupported", generation: 0 };
    const fail = (section) => snap(section, null, { ok: false, error: { code: "no_owner", detail: "platform-unsupported" },
      meta: { engine, module: { enabled: true, state: "unsupported", reason: "platform-unsupported" } } });
    const dd = diagData();
    dd.module = { enabled: true, state: "unsupported", reason: "platform-unsupported" };
    dd.engine = engine;
    dd.health = null;
    dd.platform = { os: "win32", endpointKind: "unsupported" };
    dd.counts = {};
    dd.notes = ["market-mcp-removed", "local-only", "module=unsupported reason=platform-unsupported", "engine=not-running",
      "pet-notify-channel-blocked", "triggers=boot,view,config"];
    const v = await boot({ market: () => fail("market"), diagnostics: () => prodFrame(snap("diagnostics", dd)) }, { locale });
    assert.equal(v.els.status.text().trim(), verdict, locale + " 状态条说结论，不说「引擎未就绪」：" + v.els.status.text());   // 迷你 DOM 的 text() 在圆点与文字之间留一个空格
    assert.ok(v.els.status.querySelector(".dot.off"), locale + "仍是警示态（不是运行中）");
    assert.ok(v.content().querySelector(".rows").text().includes(verdict), locale + "数据页错误说结论：" + v.content().querySelector(".rows").text());
    await openDiagPage(v);
    const txt = v.content().text();
    for (const w of [verdict]) assert.ok(txt.includes(w), locale + "诊断页应显示「" + w + "」：" + txt.slice(0, 900));
    for (const r of [failedToStart, gen0, notReady, "platform-unsupported"]) assert.equal(txt.includes(r), false, locale + "不显示「" + r + "」：" + txt.slice(0, 900));
  }
  // 不是环境结论的 no_owner（如数据目录不可用）：照旧说「引擎未就绪」
  const other = (reason) => snap("market", null, { ok: false, error: { code: "no_owner", detail: reason },
    meta: { engine: { role: "none", status: "failed", reason, generation: 0 } } });
  const v2 = await boot({ market: () => other("unconfigured") });
  assert.equal(v2.els.status.text().trim(), "引擎未就绪", "其他原因照旧：" + v2.els.status.text());
  assert.ok(v2.content().querySelector(".rows").text().includes("引擎未就绪"));
  // endpoint-too-long 同为结论：说「数据目录路径过长」
  const v3 = await boot({ market: () => other("endpoint-too-long") });
  assert.equal(v3.els.status.text().trim(), "数据目录路径过长", v3.els.status.text());
  assert.ok(v3.content().querySelector(".rows").text().includes("数据目录路径过长"), v3.content().querySelector(".rows").text());
  // statusInfo 的结论分支：本页下不了结论时（诊断页没有报价行），状态条说的是整体状态——结论只随诊断帧的 meta 到达、
  // 市场页快照一切正常。诊断页上状态条仍说结论：不说「引擎未就绪」，也不退回市场页的「实时」
  const verdictEngine = { role: "none", status: "failed", reason: "endpoint-too-long", generation: 0 };
  const dd4 = diagData();
  dd4.module = { enabled: true, state: "unsupported", reason: "endpoint-too-long" };
  dd4.engine = verdictEngine;
  dd4.health = null;
  dd4.platform = { os: "win32", endpointKind: "unsupported" };
  dd4.counts = {};
  dd4.notes = [];
  const v4 = await boot({ diagnostics: () => prodFrame(snap("diagnostics", dd4, { meta: { engine: verdictEngine, module: dd4.module } })) });
  assert.equal(v4.els.status.text().includes("数据目录路径过长"), false, "市场页上结论还没到（诊断帧没请求），状态条说的是市场页自己的状态：" + v4.els.status.text());
  await openDiagPage(v4);
  assert.equal(v4.els.status.text().includes("数据目录路径过长"), true, "诊断页上：结论随诊断帧到达后，状态条说的是结论（后面照常跟整体样本条）：" + v4.els.status.text());
  assert.equal(v4.els.status.text().includes("引擎未就绪"), false, "诊断页上不说「引擎未就绪」：" + v4.els.status.text());
  assert.ok(v4.els.status.querySelector(".dot.off"), "仍是警示态（不是运行中）");
});

/* 跨层钉（Windows 独有：真实挂载＋真实引擎，数据源显式全关、零上游请求）：2026-12-15 起引擎在 win32 上经具名管道启动
 * （架构分册 §5.8）。把用户反馈截图那条链路原样重放——全新数据目录、模块启用、boot / view / config 三个触发源——然后拿
 * 挂载真实产出的 market / diagnostics 帧喂真实视图页。锁的是挂载 → 视图这道接缝在 win32 上的终态：状态条不再说
 * 「引擎未就绪」/「当前平台不支持」，诊断页模块运行中、引擎是主控窗口、端点形态是具名管道，没有任何故障计数
 * （含「凭据目录不安全」那条误报：全新安装的凭据目录还没建，不是不安全，见 MC-EXT-42b）。 */
test("[V4-ENGINE-LIVE-WIN] 真实挂载＋真实引擎（Windows 具名管道）→ 真实帧 → 视图页：模块运行中、主控窗口、端点形态＝具名管道，无故障计数、不说「引擎未就绪」", { timeout: 20000, skip: process.platform !== "win32" && "只在 Windows 上运行（验证具名管道链路）" }, async () => {
  const { createCtx } = require("./helpers/extension-market-harness.cjs");
  const ext = require("../plugins/zcode-token-usage-statusbar/extension-market.cjs");
  const settle = () => new Promise((r) => setImmediate(() => setImmediate(() => setTimeout(r, 60))));
  const allOff = Object.fromEntries(ext.PROVIDER_MIRROR.map((p) => [p.id, { enabled: false }]));   // 显式全关：全程零上游请求（PROVIDER_MIRROR 是数组）
  const h = createCtx({ marketConfig: { market_enabled: true, market_providers: allOff } });
  const mount = ext.createMarketMount(h.ctx, { runtimeDir: h.runtimeDir });
  try {
    await mount.activate();   // boot 触发源
    await settle();
    h.registeredViews.market.onDidOpen({ id: "lv", notify() {}, onDidClose() { return { dispose() {} }; } });   // view 触发源
    await settle();
    const t = h.registeredViews.market.tools;
    assert.equal((await t.market_action.run({ action: "settings.update", values: { market_chip_mode: "compact" } })).ok, true);   // config 触发源
    await settle();
    assert.equal(mount.status().engine.role, "owner", "真实引擎在 win32 上成为 owner：" + JSON.stringify(mount.status()));
    // 全部分节都走真实挂载：合成帧的 meta.generation 是 2，会抬高页面的代际水位线，真实帧（generation 1）就被拒收了
    const real = Object.fromEntries(["market", "watch", "detail", "sparks", "rail", "calendar", "news", "alerts", "macro", "settings", "diagnostics"]
      .map((sec) => [sec, (i) => t.market_snapshot.run(i)]));
    const v = await boot(real);
    // 数据源显式全关：引擎在运行，页面上是「无可用数据源」——不是「引擎未就绪」，也不是平台结论
    assert.ok(await v.until(() => v.els.status.text().includes("无可用数据源"), 6000), "状态条：" + v.els.status.text());
    assert.ok(v.content().text().includes("无来源"), "资产行按「无来源」如实显示（目录在、数据源没开）");
    assert.ok(v.els.status.querySelector(".dot.off"), "无数据源仍是警示态（不是运行中）");
    await openDiagPage(v);
    assert.ok(await v.until(() => v.content().text().includes("引擎启动触发源：扩展加载、打开行情页、修改设置"), 6000), "诊断帧：" + v.content().text().slice(0, 600));
    const txt = v.content().text();
    for (const w of ["运行中", "主控窗口 · 运行中", "Windows · 具名管道", "引擎启动触发源：扩展加载、打开行情页、修改设置"]) {
      assert.ok(txt.includes(w), "诊断页应显示「" + w + "」：" + txt.slice(0, 900));
    }
    for (const r of ["引擎未就绪", "当前平台不支持", "启动失败", "不安全", "不可用", "platform-unsupported", "named-pipe", "engine_start_failed", "credential_unsafe_dir"]) {
      assert.equal(txt.includes(r), false, "诊断页不显示「" + r + "」：" + txt.slice(0, 900));
    }
    const diag = await t.market_snapshot.run({ section: "diagnostics" });
    assert.deepEqual(diag.data.counts, {}, "没有任何故障计数：" + JSON.stringify(diag.data.counts));
    assert.equal(diag.data.health.counters.upstreamRequests, 0, "全程零上游请求");
    assert.deepEqual(h.logLines.filter((l) => l[0] === "error"), [], "不打 error 日志：" + JSON.stringify(h.logLines));
  } finally {
    mount.deactivate();
    h.cleanup();
  }
});

/* 乱序防线（契约 §7.1：同 key 只接受更大的 seq）靠一张「查询 → 已接受的最大 seq」的表。查询键带入参（搜索词、续页游标、
   指标与对比…），长会话里只增不减。封顶后淘汰最久没用的查询：只影响早就不再使用的查询的乱序防线，在途的请求不受影响。 */
const APPLIED_MAX = 256;   // 镜像视图常量 APPLIED_MAX（用例开头与源码对账）
test("[V4-APPLIED-BOUND] 乱序防线的「已接受 seq」记录表有上限：重复刷新不涨条数；超限淘汰最久没用的查询，淘汰前刚刷新过的照常挡住乱序回包", { timeout: 60000 }, async () => {
  const src = fs.readFileSync(SRC, "utf8");
  const constMatch = /var APPLIED_MAX = (\d+);/.exec(src);
  assert.ok(constMatch, "视图里有 APPLIED_MAX 常量");
  assert.equal(Number(constMatch[1]), APPLIED_MAX, "镜像常量与视图源码一致");
  // 诊断页每刷新一次按脚本回一帧：key＝帧自己的 queryKey，rev＝页面上读得到的配置修订；hold＝扣住的乱序回包。
  // 表里另有启动时各分节记下的键（市场、设置、预警…），下面的步骤只依赖与它们个数无关的性质。
  const script = [];
  const frameOf = (row) => { const d = diagData(); d.config.revision = row.rev; return prodFrame(snap("diagnostics", d, { queryKey: row.key })); };
  let req = 0;
  const v = await boot({ diagnostics: () => {
    const row = script[Math.min(req++, script.length - 1)];
    return row.hold ? row.hold.then(() => frameOf(row)) : frameOf(row);
  } });
  const shownRev = () => Number(/修订 (\d+)/.exec(v.content().text())[1]);
  const refresh = async () => { v.toolButton("refresh").click(); await v.flush(); };
  const settle = async () => { await v.flush(); await v.flush(); };
  const KA = "diagnostics|kA|1", KX = "diagnostics|kX|1";
  script.push({ key: KA, rev: 1 });
  await openDiagPage(v);                                                   // 首帧
  const holdA1 = script.push({ key: KA, rev: 202, hold: deferred() }) - 1;   // kA 的两枚乱序回包：早发晚到，都扣住
  await refresh();
  const holdA2 = script.push({ key: KA, rev: 303, hold: deferred() }) - 1;
  await refresh();
  script.push({ key: KA, rev: 101 });
  await refresh();                                                         // 后发先到：落地，kA 记录在案
  assert.equal(shownRev(), 101, "前提：后发的帧已落地");
  // B：只重复刷新 kX 这一个查询 300 次。表很小，重复刷新不涨条数 → 不该触发淘汰 → kA 仍在表里，它的旧回包被挡住
  for (let i = 0; i < 300; i++) { script.push({ key: KX, rev: 5 }); await refresh(); }
  assert.equal(shownRev(), 5, "前提：重复刷新的帧已落地");
  script[holdA1].hold.resolve();
  await settle();
  assert.equal(shownRev(), 5, "重复刷新同一个查询不涨条数：最久没用的 kA 没被挤出，它的乱序回包照旧被挡住");
  // A：kX 的乱序回包扣住后再刷新一次 kX（记录在案，之后不再刷新）；然后新增 296 个查询——必然溢出，kA、kX 这些最老的被淘汰
  const holdX = script.push({ key: KX, rev: 404, hold: deferred() }) - 1;
  await refresh();
  script.push({ key: KX, rev: 6 });
  await refresh();                                                         // kX 记录在案（没再刷新）
  for (let i = 1; i <= 296; i++) { script.push({ key: "diagnostics|kB" + i + "|1", rev: 7 }); await refresh(); }
  assert.equal(shownRev(), 7, "前提：末帧落地");
  // C：溢出后最老的 33 个幸存键一定包含 B73（淘汰每轮删最老的 33 条，删掉的只会是 B1…B72 里的前一段）。
  // 扣住 B73 的一枚乱序回包，刷新 B73（＝最近使用），再新增 33 个查询——恰好触发一轮淘汰
  const KP = "diagnostics|kB73|1";
  const holdP = script.push({ key: KP, rev: 505, hold: deferred() }) - 1;
  await refresh();
  script.push({ key: KP, rev: 9 });
  await refresh();                                                         // B73 刚刷新过＝最近使用
  for (let i = 1; i <= 33; i++) { script.push({ key: "diagnostics|kC" + i + "|1", rev: 11 }); await refresh(); }
  assert.equal(shownRev(), 11, "前提：末帧落地");
  assert.equal(req, script.length, "每次刷新各发一次快照请求");
  script[holdX].hold.resolve();
  await settle();
  assert.equal(shownRev(), 404, "kX 早就没再刷新过：被淘汰出记录表，它的迟到回包按新帧落地（上限生效）");
  script[holdP].hold.resolve();
  await settle();
  assert.equal(shownRev(), 404, "B73 在淘汰前刚刷新过（最近使用）：留在表里，它的迟到回包仍被挡住");
});

/* ============================ S8 修复环 2（第二轮复审） ============================ */
test("[V4-NEWS-PLACEHOLDER] 资讯页不漏格式化占位符：来源下拉的无障碍名与离线查找按钮的计数都替换成真实数字", { timeout: 10000 }, async () => {
  const st = (pid, id) => ({ providerId: pid, items: [newsRow(id)], cursor: null, hasMore: false, reset: false, error: null, timing: timing() });
  const d = { streams: [st("eastmoney", "n1"), st("fednews", "n4")], items: [newsRow("n1"), newsRow("n2"), newsRow("n3"), newsRow("n4")],
    sources: [{ providerId: "eastmoney", available: true, reason: null }, { providerId: "fednews", available: true, reason: null }], search: null };
  const v = await boot({ news: () => snap("news", d) });
  v.navButton("news").click();
  await v.flush();
  const txt = v.content().text();
  assert.equal(/@\d/.test(txt), false, "页面文本不漏 @数字 占位符：" + txt.slice(0, 500));
  assert.ok(txt.includes("当前已加载的 4 条"), "离线查找按钮带真实条数：" + txt.slice(0, 500));
  const sel = v.content().querySelector('[data-pkey="news-source"]');
  assert.ok(sel, "来源下拉存在");
  assert.equal(sel.getAttribute("aria-label"), "2 个来源", "来源下拉的无障碍名带真实来源数：" + sel.getAttribute("aria-label"));
  const ve = await boot({ news: () => snap("news", d) }, { locale: "en-US" });
  ve.navButton("news").click();
  await ve.flush();
  const txe = ve.content().text();
  assert.equal(/@\d/.test(txe), false, "en 页面文本不漏占位符：" + txe.slice(0, 500));
  assert.ok(txe.includes("the 4 loaded items"), "en 离线查找按钮带真实条数：" + txe.slice(0, 500));
  assert.equal(ve.content().querySelector('[data-pkey="news-source"]').getAttribute("aria-label"), "2 sources", "en 来源下拉无障碍名");
});

test("[V4-DICT-PLACEHOLDER] 词典值里的占位符必须是 @数字：tf 只认 @1..@N，命名占位符（@I/@R/@P 这类）会原样漏到界面上", () => {
  const src = fs.readFileSync(SRC, "utf8");
  const bad = [];
  const re = /([A-Za-z0-9_]+): "([^"]*)"/g;
  let m;
  while ((m = re.exec(src))) {
    if (/@[A-Za-z]/.test(m[2])) bad.push(m[1] + " = " + m[2].slice(0, 60));
  }
  assert.deepEqual(bad, [], "词典里不允许 @字母 占位符（应改用 @1..@N）：" + bad.join(" | "));
});

/* ============================ 每日巡检 2026-12-11（WDA-173）：桥被拒不留悬挂 ============================ */
/* window.zcode.callTool 的 Promise 被拒（扩展重载、宿主桥断、回执丢失）时，四处 fire-and-forget 调用曾没有
 * .catch：除了未处理 rejection，界面还会卡死——检索停在「加载中…」、导入预览与导出没有任何反馈、探测没有
 * 回执提示。这里让桥对指定动作直接 reject，钉住：无未处理 rejection、界面给出「与行情扩展通信失败」
 * （契约错误码 bridge 的词条）并回到可操作态。同文件 fetchSection / 资讯检索早有同款守卫。 */
const BRIDGE_ERR_ZH = "与行情扩展通信失败";
function trackUnhandled(t) {
  const seen = [];
  const onUnhandled = (reason) => { seen.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  t.after(() => { process.off("unhandledRejection", onUnhandled); });
  return seen;
}
const rejectActions = (actions) => (input) => (actions.includes(input.action) ? Promise.reject(new Error("bridge gone")) : { ok: true, data: {} });

test("[V4-BRIDGE-REJECT-SEARCH] 检索的桥调用被拒：撤掉加载占位、如实报通信失败，不停在「加载中…」", { timeout: 10000 }, async (t) => {
  const unhandled = trackUnhandled(t);
  const v = await boot({ action: rejectActions(["search.instruments"]) });
  const dlg = await openSearchDialog(v);
  assert.ok(dlg, "检索弹层打开");
  await v.until(() => dlg.textContent.includes(BRIDGE_ERR_ZH), 2000);
  assert.ok(dlg.textContent.includes(BRIDGE_ERR_ZH), "通信失败如实可见：" + dlg.textContent.slice(0, 200));
  assert.ok(!dlg.textContent.includes("加载中…"), "加载占位已撤：" + dlg.textContent.slice(0, 200));
  await v.flush();
  assert.deepEqual(unhandled, [], "无未处理 rejection");
});

test("[V4-BRIDGE-REJECT-IMPORT] 导入预览的桥调用被拒：摘要给通信失败，上一次预览留下的令牌作废（确认键回到不可点）", { timeout: 10000 }, async (t) => {
  const unhandled = trackUnhandled(t);
  let bridgeDown = false;
  const v = await boot({
    action: (input) => {
      if (input.action !== "watch.import.preview") return { ok: true, data: {} };
      return bridgeDown ? Promise.reject(new Error("bridge gone"))
        : { ok: true, data: { token: "tok-1", summary: { items: 1, highFreq: 0, groups: 0, unknownIds: [], rejected: [] } } };
    },
  });
  v.navButton("watch").click();
  await v.flush();
  btnByLabel(v.content(), "更多操作").click();
  await v.flush();
  v.overlay().all("button").find((b) => b.textContent === "导入 JSON").click();
  await v.flush();
  const ta = v.overlay().querySelector('[data-pkey="import-json"]');
  const confirm = v.overlay().all("button").find((b) => b.textContent === "确认导入");
  ta.value = "{}";
  v.overlay().all("button").find((b) => b.textContent === "预览").click();
  await v.until(() => confirm.disabled === false, 2000);
  assert.equal(confirm.disabled, false, "前提：上一次预览通过，确认键已解锁（持有令牌）");
  bridgeDown = true;   // 用户改了内容再点预览，这次桥被拒：旧令牌不得继续有效
  ta.value = '{"items":[]}';
  v.overlay().all("button").find((b) => b.textContent === "预览").click();
  await v.until(() => v.overlay().textContent.includes(BRIDGE_ERR_ZH), 2000);
  assert.ok(v.overlay().textContent.includes(BRIDGE_ERR_ZH), "摘要如实给通信失败：" + v.overlay().textContent.slice(0, 200));
  await v.flush();
  assert.equal(confirm.disabled, true, "这次预览没拿到令牌：确认键回到不可点（旧令牌作废）");
  assert.deepEqual(unhandled, [], "无未处理 rejection");
});

test("[V4-BRIDGE-REJECT-EXPORT] 导出的桥调用被拒：提示通信失败，不下载任何文件", { timeout: 10000 }, async (t) => {
  const unhandled = trackUnhandled(t);
  const v = await boot({ action: rejectActions(["watch.export"]) });
  v.navButton("watch").click();
  await v.flush();
  btnByLabel(v.content(), "更多操作").click();
  await v.flush();
  v.overlay().all("button").find((b) => b.textContent === "导出").click();
  await v.until(() => v.toast().textContent.includes(BRIDGE_ERR_ZH), 2000);
  assert.ok(v.toast().textContent.includes(BRIDGE_ERR_ZH), "提示如实：" + v.toast().textContent);
  assert.deepEqual(v.window.zcode.__downloads, [], "没有可下载的内容就不下载");
  await v.flush();
  assert.deepEqual(unhandled, [], "无未处理 rejection");
});

test("[V4-BRIDGE-REJECT-PROBE] 诊断页探测的桥调用被拒：提示通信失败（冷却照常，由既有倒计时恢复）", { timeout: 10000 }, async (t) => {
  const unhandled = trackUnhandled(t);
  const v = await boot({ action: rejectActions(["probe"]), diagnostics: () => prodFrame(snap("diagnostics", diagWithProviders([APPROVED_PROV("sina"), APPROVED_PROV("tencent")]))) });
  await openDiagPage(v);
  v.content().querySelector('[data-pkey="probe:sina"]').click();
  await v.until(() => v.toast().textContent.includes(BRIDGE_ERR_ZH), 2000);
  assert.ok(v.toast().textContent.includes(BRIDGE_ERR_ZH), "提示如实：" + v.toast().textContent);
  await v.flush();
  assert.deepEqual(unhandled, [], "无未处理 rejection");
});

/* ============================ S8 后续修复（用户真机反馈） ============================ */
test("[V4-MENU-SOURCES] ···菜单「管理数据源」跳到设置次级页（settings 是次级页，gotoPage 的 PAGES 不收它——曾静默无反应）", { timeout: 10000 }, async () => {
  const v = await boot();
  const more = v.content().querySelector('[data-tool="listmenu"]');
  assert.ok(more, "「···」菜单锚点存在");
  more.click();
  await v.flush();
  const item = v.overlay().all("button").find((b) => b.textContent === "管理数据源");
  assert.ok(item, "「管理数据源」菜单项存在");
  item.click();
  await v.flush();
  assert.ok(v.content().querySelector('[data-pkey="set-diag"]'), "点击后应切到设置次级页（有「运行诊断 ›」入口）：" + (v.content().text() || "").replace(/\s+/g, " ").slice(0, 120));
  assert.ok(v.content().text().indexOf("管理数据源") < 0 || !v.overlay().querySelector(".menu"), "菜单已收起");
});

test("[V4-ALERTS-OFFNOTE] 「预警默认关闭」只在预警确实没开时显示：预警开关已开后，预警页与设置页的开关旁边不再出现这句（2026-12-12 写死状态文案自查）", { timeout: 10000 }, async () => {
  // 关着：照显（提醒用户还有一步）
  const v1 = await boot({ action: () => ({ ok: true, data: {} }) });
  v1.navButton("alerts").click();
  await v1.flush();
  assert.ok(v1.htmlText().includes("预警默认关闭"), "预警未开：预警页显示「预警默认关闭」");
  v1.toolButton("settings").click();
  await v1.flush();
  assert.ok(v1.htmlText().includes("预警默认关闭"), "预警未开：设置页显示「预警默认关闭」");
  // 开着：两页都不再显示
  const on = alertsData();
  on.settings.enabled = true;
  const v2 = await boot({ action: () => ({ ok: true, data: {} }), alerts: () => snap("alerts", on) });
  v2.navButton("alerts").click();
  await v2.flush();
  assert.equal(v2.htmlText().includes("预警默认关闭"), false, "预警已开：预警页不再写「默认关闭」（否则与开关状态自相矛盾）");
  v2.toolButton("settings").click();
  await v2.flush();
  assert.equal(v2.htmlText().includes("预警默认关闭"), false, "预警已开：设置页不再写「默认关闭」");
  assert.ok(v2.htmlText().includes("启用预警"), "开关本身还在");
});
