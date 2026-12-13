"use strict";
// 市场行情中心 V4 视图的独立网页宿主（真浏览器用）：把 extension-view-market.js（宿主按纯文本读的页面）
// 包成能直接打开的一页，全程离线、零真实行情。
// - 注入记录型 window.zcode 桩：callTool 按分节回一份「生产形状」的合成快照——信封与挂载层 envelope() 同形
//   （分节级 source/timing/quality 为 null、质量位在每一行上；只有日历分节带分节级块）。
// - 存储与外发全部包一层记录器：页面不许持久化（R04），谁写了谁留名。
// - 页面侧量尺 __mkt.measure()：横向溢出、被 overflow:hidden 裁掉的可交互控件、文字撑破盒子、
//   画布后备存储与 CSS 尺寸 × DPR 是否对得上。
// - 可选的矩阵控制器 buildMatrixPage()：一页里用 iframe 承载视图页，按 {宽, 高, 字号, 主题, 语言, 页面, 状态} 逐格摆好并出量尺报告
//   （iframe 的宽度就是视图内容宽度，和宿主面板里的真实情形一致），供内置浏览器走截图矩阵（那里不仿真 DPR）。
//   经 CDP 的夹具测试不用它：Chrome 159 起设备像素比仿真会作用到跨源 iframe 上（DPR 2 时内页视口折半），
//   改由 tests/helpers/market-browser-session.cjs 逐格开顶格页面、直接仿真视口，经 __cellRun 取报告。
// 服务 tests/extension-view-market-browser.test.cjs（隔离 Chrome）与验收取证。也可直接运行：
//   node tests/helpers/market-view-page.cjs <输出.html> [controller|page]
const fs = require("node:fs");
const path = require("node:path");

const VIEW_FILE = path.join(__dirname, "..", "..", "plugins", "zcode-token-usage-statusbar", "extension-view-market.js");

/* 宿主经 hostContext.styles.variables 下发的标准名（桥契约 §1）：取值 = S1 实采的 ZCode 4.2.0 令牌
   （runs/s1/host-theme.json）。桥不暴露 --color-card / --color-selected / --color-usage-chart-1，那几个位视图用回退值。 */
const FONT_SANS = 'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"';
const FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", monospace';
const HOST_TOKENS = {
  dark: {
    "--font-sans": FONT_SANS, "--font-mono": FONT_MONO,
    "--color-background-primary": "#161616", "--color-background-ghost": "#ffffff0d", "--color-background-inverse": "#ffffff",
    "--color-text-primary": "#f5f5f5", "--color-text-secondary": "#d4d4d499", "--color-text-inverse": "#000000",
    "--color-text-warning": "#ff8a30", "--color-text-success": "#46bf72", "--color-text-danger": "#ff5c5c",
    "--color-border-primary": "#ffffff1a",
  },
  light: {
    "--font-sans": FONT_SANS, "--font-mono": FONT_MONO,
    "--color-background-primary": "#f8f8f8", "--color-background-ghost": "#0d0d0d0d", "--color-background-inverse": "#000000",
    "--color-text-primary": "#171717", "--color-text-secondary": "#171717b3", "--color-text-inverse": "#ffffff",
    "--color-text-warning": "#e07b00", "--color-text-success": "#1e8a3e", "--color-text-danger": "#e03131",
    "--color-border-primary": "#0d0d0d1a",
  },
};

// 宿主上下文（桥契约 §1 hostContext）。font = --font-text-md-size（随宿主 --ui-font-size 12–20px 缩放）。
// 写成工厂是为了能靠 toString() 带进矩阵控制器（页面里没有 require）。
function hostContextFactory(tokens) {
  return function (o) {
    o = o || {};
    const theme = o.theme === "light" ? "light" : "dark";
    return {
      theme,
      locale: o.locale === "en-US" ? "en-US" : "zh-CN",
      displayMode: "inline",
      containerDimensions: { width: o.width || 1280, maxHeight: o.height || 900 },
      timeZone: "Asia/Shanghai",
      styles: { variables: Object.assign({ "--font-text-md-size": (o.font || 14) + "px" }, tokens[theme]) },
    };
  };
}
const hostContextOf = hostContextFactory(HOST_TOKENS);

/* ---------- 场景：契约形状的合成快照（页面侧求值；Node 侧也可直接调用核对期望值） ----------
   纯函数、只用 Date/Math：要靠 toString() 进页面，不能引用外面的任何变量。 */
function scene(now) {
  var MIN = 60 * 1000;
  var HOUR = 60 * MIN;
  var T0 = now || Date.now();
  // 画面状态（视觉契约截图的状态位）：offline＝全部行只剩最后有效数据；fallback＝部分行走了备用来源；
  // nosource＝当前配置下没有可用数据源（每行标明不可报价）；都不是＝正常实时画面
  var MODE = { offline: false, fallback: false, nosource: false, off: false, locale: "zh-CN" };   // off＝行情总开关关闭（数据分节一律回 disabled）
  var timing = function (at) { return { fetchedAt: at == null ? T0 : at, providerTimestamp: (at == null ? T0 : at) - 400, tradingDate: "2026-12-09" }; };
  var quality = function (over) { return Object.assign({ status: "ok", freshness: "live", marketStatus: "open", marketSession: "regular", marketVerified: false, calendarNote: null, missingFields: [], warnings: [] }, over || {}); };
  var line = function (n, base, step, amp) {
    var pts = [];
    for (var i = 0; i < n; i++) pts.push({ timestamp: T0 - (n - 1 - i) * MIN * 5, price: +(base + i * step + Math.sin(i / 3) * amp).toFixed(3), volume: null });
    return pts;
  };
  var quote = function (price, pct) {
    return { price: price, change: +(price * pct / 100).toFixed(4), changePercent: pct, open: +(price * (1 - pct / 400)).toFixed(3),
      high: +(price * (1 + Math.abs(pct) / 300)).toFixed(3), low: +(price * (1 - Math.abs(pct) / 260)).toFixed(3),
      previousClose: +(price / (1 + pct / 100)).toFixed(3), volume: null, currency: "USD" };
  };
  // [id, symbol, 中文名, 英文名, 分类, 价格, 涨跌%, 小数位, 单位, 报价源, 交易所, 状态备注]
  var DEFS = [
    ["commodity:spot:XAUUSD", "XAUUSD", "现货黄金", "Spot Gold", "commodity", 2391.5, 0.42, 2, "USD/oz", "sina", "OTC", ""],
    ["commodity:spot:XAGUSD", "XAGUSD", "现货白银", "Spot Silver", "commodity", 31.24, 1.18, 3, "USD/oz", "sina", "OTC", ""],
    ["futures:NYMEX:CL:continuous", "CL", "WTI 原油连续", "WTI Crude Oil", "futures", 71.38, -1.26, 2, "USD/bbl", "tencent", "NYMEX", "delayed"],
    ["futures:COMEX:GC:continuous", "GC", "COMEX 黄金连续", "COMEX Gold", "futures", 2402.8, 0.35, 1, "USD/oz", "tencent", "COMEX", "delayed"],
    ["index:SSE:000001", "000001", "上证指数", "SSE Composite", "index", 3412.66, 0.68, 2, "pt", "tencent", "SSE", "closed"],
    ["index:HKEX:HSI", "HSI", "恒生指数", "Hang Seng", "index", 19884.12, -0.53, 2, "pt", "tencent", "HKEX", "closed"],
    ["index:US:SPX", "SPX", "标普 500", "S&P 500", "index", 6049.28, 0.24, 2, "pt", "tencent", "US", ""],
    ["index:US:NDX", "NDX", "纳斯达克 100", "Nasdaq 100", "index", 21628.4, 0.61, 2, "pt", "tencent", "US", ""],
    ["index:JP:NIKKEI:400", "JP400", "日经 225", "Nikkei 225", "index", 39370.4, 0.12, 2, "JPY", "tencent", "JPX", "closed"],
    ["fx:USD:JPY", "USDJPY", "美元/日元", "USD/JPY", "fx", 151.204, -0.31, 3, "JPY", "tencent", "OTC", ""],
    ["fx:EUR:USD", "EURUSD", "欧元/美元", "EUR/USD", "fx", 1.0842, 0.09, 4, "USD", "frankfurter", "OTC", ""],
    ["fx:GBP:USD", "GBPUSD", "英镑/美元", "GBP/USD", "fx", 1.2715, -0.14, 4, "USD", "frankfurter", "OTC", ""],
    ["fx:AUD:USD", "AUDUSD", "澳元/美元", "AUD/USD", "fx", 0.6488, 0.22, 4, "USD", "frankfurter", "OTC", ""],
    ["fx:USD:CNH", "USDCNH", "美元/离岸人民币", "USD/CNH", "fx", 7.2662, 0.05, 4, "CNH", "tencent", "OTC", ""],
    ["crypto:spot:BTCUSD", "BTCUSD", "比特币", "Bitcoin", "crypto", 97214.6, 2.36, 1, "USD", "coingecko", "CRYPTO", ""],
    ["crypto:spot:ETHUSD", "ETHUSD", "以太坊", "Ethereum", "crypto", 3712.4, 3.15, 2, "USD", "coinbase", "CRYPTO", ""],
    ["crypto:spot:SOLUSD", "SOLUSD", "Solana", "Solana", "crypto", 228.7, 6.42, 2, "USD", "coingecko", "CRYPTO", ""],
    ["macro:US:DGS10", "US10Y", "美国 10 年期国债收益率", "US 10Y Yield", "macro", 4.228, 1.2, 3, "%", "ustreasury", "UST", "stale"],
    ["macro:US:DGS2", "US2Y", "美国 2 年期国债收益率", "US 2Y Yield", "macro", 4.127, 0.8, 3, "%", "ustreasury", "UST", ""],
    ["macro:US:CPIAUCSL", "USCPI", "美国 CPI 同比", "US CPI YoY", "macro", 2.7, 0, 1, "%", "fred", "FRED", ""],
    ["commodity:spot:PTUSD", "PTUSD", "现货铂金", "Spot Platinum", "commodity", 0, 0, 2, "USD/oz", null, "OTC", "nosource"],
    ["equity:US:AAPL", "AAPL", "苹果", "Apple", "equity", 0, 0, 2, "USD", null, "NASDAQ", "nosource"],
  ];
  var NAMES = { sina: "新浪财经", tencent: "腾讯财经", frankfurter: "Frankfurter", coingecko: "CoinGecko", coinbase: "Coinbase", ustreasury: "美国财政部", fred: "FRED", eastmoney: "东方财富", jin10: "金十数据", hithink: "同花顺金融数据", fednews: "美联储官网", "builtin-calendar": "内置央行日程" };

  function rowOf(d) {
    var id = d[0], symbol = d[1], zh = d[2], en = d[3], group = d[4], price = d[5], pct = d[6], note = d[11];
    var pid = d[9];
    var nosrc = note === "nosource" || MODE.nosource;   // 没有可用数据源的行：报价为空、标明原因
    var q = quality(note === "delayed" ? { freshness: "delayed", marketStatus: "pre-market", marketSession: "pre-market" }
      : note === "closed" ? { marketStatus: "closed", marketSession: "closed" }
      : note === "stale" ? { freshness: "stale", warnings: ["last-good"] } : {});
    var tm = timing(note === "stale" ? T0 - 26 * MIN : T0);
    if (MODE.offline && !nosrc) { q = quality({ freshness: "stale", warnings: ["last-good"], marketStatus: "unknown", marketSession: "unknown" }); tm = timing(T0 - 42 * MIN); }
    var fell = MODE.fallback && (id === "futures:NYMEX:CL:continuous" || id === "index:SSE:000001");   // 主源失败、行上带备用来源链
    var base = {
      instrumentId: id, symbol: symbol, name: { zh: zh, en: en }, kind: group === "index" ? "index" : group === "macro" ? "macro" : "spot", group: group,
      exchange: d[10], region: "GLOBAL", currency: "USD", quoteUnit: d[8], precision: d[7], custom: false,
      quotable: !nosrc, watched: false, chip: id === "commodity:spot:XAUUSD", highFreq: false, groups: [],
      quote: null, error: null, source: { providerId: pid, fallbackFrom: fell ? ["sina"] : [] }, timing: tm, quality: q, spark: null,
    };
    if (nosrc) { base.error = { code: "unsupported", detail: "no-source" }; base.quality = quality({ status: "unavailable", freshness: "unknown", marketStatus: "unknown", marketSession: "unknown" }); base.source = { providerId: null, fallbackFrom: [] }; }
    else base.quote = quote(price, pct);
    return base;
  }
  // 行随画面状态变：状态一换就重算（同一状态下复用，几次取数之间引用稳定）
  var STAMP = modeStamp(), ROWS = DEFS.map(rowOf);
  function modeStamp() { return (MODE.offline ? "o" : "") + (MODE.fallback ? "f" : "") + (MODE.nosource ? "n" : ""); }
  function rows() {
    var s = modeStamp();
    if (s !== STAMP) { STAMP = s; ROWS = DEFS.map(rowOf); }
    return ROWS;
  }
  var WATCHED = ["commodity:spot:XAUUSD", "index:SSE:000001", "index:HKEX:HSI", "index:US:SPX", "fx:USD:JPY", "crypto:spot:BTCUSD", "macro:US:DGS10", "futures:NYMEX:CL:continuous"];
  function byId(id) { var rs = rows(); for (var i = 0; i < rs.length; i++) if (rs[i].instrumentId === id) return rs[i]; return null; }

  var CATS = ["all", "commodity", "futures", "index", "fx", "crypto", "macro", "equity"];
  function breadthOf(items) {
    var b = { total: items.length, valid: 0, up: 0, down: 0, flat: 0, unavailable: 0, staleExcluded: 0 };
    items.forEach(function (r) {
      if (!r.quote) { b.unavailable++; return; }
      if (r.quality && r.quality.freshness === "stale") { b.staleExcluded++; b.unavailable++; return; }
      b.valid++;
      if (r.quote.changePercent > 0) b.up++; else if (r.quote.changePercent < 0) b.down++; else b.flat++;
    });
    return b;
  }
  // 快照信封（契约 §1，与挂载层 envelope() 同形）：分节级 source/timing/quality 缺省 null
  function envelope(section, data, params, extra) {
    var o = extra || {};
    return {
      schema: "raxbox.market.snapshot/4", section: section, ok: data != null, data: data == null ? null : data,
      error: o.error || null, source: o.source || null, timing: o.timing || null, quality: o.quality || null,
      meta: { schemaVersion: 4, generation: 2, configRevision: 7, queryKey: section + "|" + JSON.stringify(params || {}) + "|r7",
        locale: MODE.locale, at: T0, module: MODE.off ? { enabled: false, state: "disabled", reason: "" } : { enabled: true, state: "active", reason: "" },
        engine: { role: "owner", status: "active", reason: "", generation: 2 },
        sourceNames: NAMES },
    };
  }
  function fail(section, params, error) { return envelope(section, null, params, { error: error }); }

  function marketFrame(params) {
    var p = params || {};
    var cat = p.category || "all";
    var kw = p.keyword ? String(p.keyword).toLowerCase() : "";
    var items = rows().filter(function (r) { return (cat === "all" || r.group === cat) && (!kw || (r.name.zh + " " + r.name.en + " " + r.symbol).toLowerCase().indexOf(kw) >= 0); });
    var sort = p.sort || "default";
    if (sort === "change_desc") items = items.slice().sort(function (a, b) { return (b.quote ? b.quote.changePercent : -1e9) - (a.quote ? a.quote.changePercent : -1e9); });
    if (sort === "change_asc") items = items.slice().sort(function (a, b) { return (a.quote ? a.quote.changePercent : 1e9) - (b.quote ? b.quote.changePercent : 1e9); });
    var cats = CATS.map(function (c) {
      var inCat = rows().filter(function (r) { return c === "all" || r.group === c; });
      return { id: c, count: inCat.length, quotable: inCat.filter(function (r) { return r.quotable; }).length };
    });
    var off = p.offset || 0, lim = p.limit || 50;
    return envelope("market", { category: cat, keyword: p.keyword || "", sort: sort, page: { offset: off, limit: lim, total: items.length },
      categories: cats, items: items.slice(off, off + lim), breadth: breadthOf(items) }, p);
  }
  function watchFrame(params) {
    var p = params || {};
    var g = p.group || "all";
    var items = WATCHED.map(byId).filter(Boolean).map(function (r) { return Object.assign({}, r, { watched: true, highFreq: r.instrumentId === "commodity:spot:XAUUSD", groups: r.group === "commodity" ? ["metals"] : r.group === "index" ? ["indices"] : r.group === "crypto" ? ["crypto"] : [] }); });
    if (g !== "all") items = items.filter(function (r) { return r.groups.indexOf(g) >= 0; });
    return envelope("watch", { group: g, keyword: p.keyword || "", sort: p.sort || "manual", page: { offset: 0, limit: 50, total: items.length }, revision: 7,
      groups: [{ id: "all", name: null, system: true, count: WATCHED.length }, { id: "metals", name: { zh: "贵金属", en: "Metals" }, system: false, count: 1 },
        { id: "indices", name: { zh: "指数", en: "Indices" }, system: false, count: 3 }, { id: "crypto", name: { zh: "加密", en: "Crypto" }, system: false, count: 1 }],
      items: items, breadth: breadthOf(items), limits: { watchlistMax: 200, highFreqMax: 12, groupsMax: 24 } }, p);
  }
  function sparksFrame(params) {
    var ids = (params && params.instrumentIds) || [];
    return envelope("sparks", { items: ids.map(function (id, i) {
      if (i >= 8) return { instrumentId: id, state: "skipped", spark: null };   // 与挂载同口径：单次最多取 8 个
      var r = byId(id);
      if (!r || !r.quote) return { instrumentId: id, state: "error", spark: null };
      return { instrumentId: id, state: "ok", spark: { points: line(14, r.quote.price * 0.992, r.quote.price * 0.0006, r.quote.price * 0.0012), source: null, timing: timing(), quality: quality(), error: null } };
    }) }, params);
  }
  var day0 = new Date();
  day0.setHours(0, 0, 0, 0);
  function at(dayOffset, h, m) { var d = new Date(day0.getTime()); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d.getTime(); }
  // [id, 日偏移, 时, 分, 国家, 币种, 标题, 英文标题, 重要性, 状态, 数据位]
  var EVS = [
    ["fomc:rate", -1, 1, 0, "US", "USD", "美联储 FOMC 利率决议", "FOMC Rate Decision", 5, "released", { actual: "3.75%", forecast: "3.75%", previous: "4.00%" }],
    ["bls:cpi", 0, 9, 30, "US", "USD", "美国 11 月 CPI 同比", "US CPI YoY (Nov)", 5, "released", { actual: "2.7%", forecast: "2.8%", previous: "2.9%" }],
    ["bls:cpi:core", 0, 9, 30, "US", "USD", "美国 11 月核心 CPI 同比", "US Core CPI YoY (Nov)", 4, "revised", { actual: "3.1%", forecast: "3.2%", previous: "3.2%" }],
    ["cn:pbc:mlf", 0, 9, 20, "CN", "CNY", "中国央行 MLF 操作", "PBoC MLF Operation", 4, "awaiting", { forecast: "1.8%", previous: "1.8%" }],
    ["ecb:accounts", 0, 16, 30, "EU", "EUR", "欧洲央行会议纪要", "ECB Meeting Accounts", 3, "scheduled", {}],
    ["us:jobless", 0, 21, 30, "US", "USD", "美国初请失业金人数", "US Initial Jobless Claims", 3, "scheduled", { forecast: "22.3万", previous: "22.4万" }],
    ["boe:rate", 1, 14, 0, "GB", "GBP", "英国央行利率决议", "BoE Rate Decision", 5, "scheduled", { forecast: "4.00%", previous: "4.25%" }],
    ["jp:boj:rate", 1, 10, 0, "JP", "JPY", "日本央行利率决议", "BoJ Rate Decision", 5, "scheduled", { forecast: "0.75%", previous: "0.75%" }],
    ["us:nfp", 2, 21, 30, "US", "USD", "美国 11 月非农就业人数", "US Nonfarm Payrolls (Nov)", 5, "scheduled", { forecast: "19.5万", previous: "18.2万" }],
    ["de:ifo", 3, 17, 0, "DE", "EUR", "德国 IFO 商业景气指数", "German IFO Business Climate", 2, "scheduled", { forecast: "87.4", previous: "87.3" }],
    ["cn:pmi", 5, 9, 30, "CN", "CNY", "中国官方制造业 PMI", "China Official Manufacturing PMI", 4, "scheduled", { forecast: "49.8", previous: "49.8" }],
    ["fed:minutes", 9, 3, 0, "US", "USD", "美联储公布会议纪要", "FOMC Minutes", 4, "scheduled", {}],
  ];
  var EVENTS = EVS.map(function (e) {
    var x = e[10] || {};
    return { id: e[0], sourceId: /^(fomc|ecb|boe|jp:boj|fed):/.test(e[0]) ? "builtin-calendar" : "fednews", scheduledAt: at(e[1], e[2], e[3]), timezone: "UTC", allDay: null,
      timeVerified: true, country: e[4], currency: e[5], title: e[6], titleEn: e[7], importance: e[8],
      actual: x.actual == null ? null : x.actual, forecast: x.forecast == null ? null : x.forecast, previous: x.previous == null ? null : x.previous, unit: "%",
      status: e[9], affect: null, updatedAt: e[9] === "revised" ? new Date(T0 - 3 * HOUR).toISOString() : null,
      scopeNote: null, tentative: e[1] >= 5, bookmarked: e[0] === "bls:cpi", alertRuleId: e[0] === "boe:rate" ? "r1" : null };
  }).filter(function (e) { return e.scheduledAt > T0 - 6 * HOUR; });
  function calendarFrame(params) {
    var p = params || {};
    var from = p.fromMs != null ? p.fromMs : day0.getTime(), to = p.toMs != null ? p.toMs : from + 7 * 24 * HOUR;
    var evs = EVENTS.filter(function (e) { return e.scheduledAt >= from && e.scheduledAt < to; });
    if (p.minImportance != null) evs = evs.filter(function (e) { return e.importance != null && e.importance >= p.minImportance; });
    evs = evs.slice().sort(function (a, b) { return a.scheduledAt - b.scheduledAt; });
    function dayKey(ms) { var d = new Date(ms); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
    var days = [];
    for (var t = from; t < to && days.length <= 62; t += 24 * HOUR) {
      var k = dayKey(t), todays = evs.filter(function (e) { return dayKey(e.scheduledAt) === k; });
      days.push({ date: k, count: todays.length, important: todays.filter(function (e) { return e.importance >= 4; }).length });
    }
    var countries = {};
    evs.forEach(function (e) { countries[e.country] = (countries[e.country] || 0) + 1; });
    var upcoming = evs.filter(function (e) { return e.scheduledAt >= T0 - 10 * MIN; });
    return envelope("calendar", { window: { fromMs: from, toMs: to, timezone: "Asia/Shanghai" }, days: days, events: evs,
      countries: Object.keys(countries).map(function (id) { return { id: id, count: countries[id] }; }).sort(function (a, b) { return b.count - a.count || (a.id < b.id ? -1 : 1); }),
      nextEvent: upcoming.filter(function (e) { return e.importance >= 4; })[0] || upcoming[0] || null,
      sources: ["builtin-calendar", "fednews"], coverage: { builtin: true, note: null } }, p,
    { source: { providerId: null, fallbackFrom: [] }, timing: timing(), quality: quality() });   // 日历是唯一带分节级块的分节（与挂载同形）
  }
  // [id, 源, 几分钟前, 标题, 摘要, 链接, 重要性, 标签, 官方, 与自选相关]
  var NEWS = [
    ["em-1", "eastmoney", 2, "国新办举行新闻发布会 介绍 11 月经济运行情况", null, "https://finance.eastmoney.com/a/1.html", null, ["宏观"], true, false],
    ["em-2", "eastmoney", 9, "两市早盘震荡分化，贵金属板块走强", "现货黄金盘中刷新日内高点，贵金属板块逆市活跃。", "https://finance.eastmoney.com/a/2.html", null, ["A股", "贵金属"], false, true],
    ["em-3", "eastmoney", 16, "央行开展 3,000 亿元 1 年期 MLF 操作", null, "https://finance.eastmoney.com/a/3.html", null, ["央行"], true, false],
    ["em-4", "eastmoney", 25, "北向资金今日净流入 42 亿元", null, "https://finance.eastmoney.com/a/4.html", null, ["资金"], false, false],
    ["em-5", "eastmoney", 41, "多家银行下调存款挂牌利率", null, "https://finance.eastmoney.com/a/5.html", null, ["银行"], false, false],
    ["em-6", "eastmoney", 58, "证监会：进一步深化资本市场改革开放", null, "https://finance.eastmoney.com/a/6.html", null, ["监管"], true, false],
    ["em-7", "eastmoney", 74, "新能源车 11 月销量数据出炉", null, "https://finance.eastmoney.com/a/7.html", null, ["新能源"], false, false],
    ["em-8", "eastmoney", 95, "半导体设备板块午后拉升", null, "https://finance.eastmoney.com/a/8.html", null, ["半导体"], false, false],
    ["j-1", "fednews", 3, "美国 11 月 CPI 同比上涨 2.7%，低于市场预期", "数据公布后，现货黄金短线拉升 6 美元。", "https://www.federalreserve.gov/newsevents/pressreleases/20261210a.htm", 5, ["美国", "CPI"], true, true],
    ["j-2", "fednews", 6, "美联储 12 月维持利率不变 符合预期", null, "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm", 5, ["美联储"], true, true],
    ["j-3", "fednews", 12, "欧元区 11 月 CPI 终值同比 2.3%", null, "https://www.federalreserve.gov/newsevents/pressreleases/20261209a.htm", 4, ["欧元区"], true, false],
    ["j-4", "fednews", 21, "日本央行行长：将继续密切关注汇率变动", null, "https://www.federalreserve.gov/newsevents/pressreleases/20261208a.htm", 3, ["日本央行"], false, false],
    ["j-5", "fednews", 33, "英国财政大臣发表秋季预算声明", null, "https://www.federalreserve.gov/newsevents/pressreleases/20261205a.htm", 2, ["英国"], false, false],
    ["j-6", "fednews", 47, "OPEC+ 将减产协议延长至 2027 年年中", null, "https://www.federalreserve.gov/newsevents/pressreleases/20261203a.htm", 4, ["原油"], true, false],
  ];
  var NEWS_MORE = [   // 续页才有的两条（首页没有）
    ["em-9", "eastmoney", 110, "国债收益率曲线趋平，长端利率下行", null, "https://finance.eastmoney.com/a/9.html", 3, ["债券"], false, false],
    ["em-10", "eastmoney", 140, "离岸人民币兑美元升破 7.25", null, "https://finance.eastmoney.com/a/10.html", null, ["外汇"], false, false],
  ];
  function newsItem(n) { return { id: n[0], providerId: n[1], publishedAt: T0 - n[2] * MIN, title: n[3], summary: n[4], url: n[5], safeUrl: n[5], importance: n[6], tags: n[7], official: n[8], bookmarked: n[0] === "j-1", relevant: n[9] }; }
  function newsFrame(params) {
    var p = params || {};
    if (p.cursors) {   // 续页：东财再给两条然后到底；美联储新闻稿这一路出错（一条流失败不影响另一条）
      var more = NEWS_MORE.map(newsItem);
      return envelope("news", { streams: [
        { providerId: "eastmoney", items: more, cursor: null, hasMore: false, reset: false, error: null, timing: timing(), quality: quality() },
        { providerId: "fednews", items: [], cursor: "b0", hasMore: false, reset: false, error: { code: "network" }, timing: null, quality: quality({ status: "unavailable", freshness: "unknown" }) },
      ], items: more, sources: [{ providerId: "eastmoney", available: true, reason: null }, { providerId: "fednews", available: false, reason: "network" }], search: null }, p);
    }
    var em = NEWS.filter(function (n) { return n[1] === "eastmoney"; }).map(newsItem);
    var j = NEWS.filter(function (n) { return n[1] === "fednews"; }).map(newsItem);
    // 两路可用的流＝声明 news.feed 的已启用源（东财快讯＋美联储新闻稿，与 V4 登记表一致）；没进路由的源（需凭据的 finnhub）
    // 只出现在 sources 里说原因，不产生流——挂载的 sectionNews 就是这样组装的
    return envelope("news", { streams: [
      { providerId: "eastmoney", items: em, cursor: "em-c1", hasMore: true, reset: false, error: null, timing: timing(), quality: quality() },
      { providerId: "fednews", items: j, cursor: "j-c1", hasMore: false, reset: false, error: null, timing: timing(), quality: quality() },
    ], items: em.concat(j), sources: [{ providerId: "eastmoney", available: true, reason: null }, { providerId: "fednews", available: true, reason: null }, { providerId: "finnhub", available: false, reason: "credential" }],
    search: null }, p);
  }
  function alertsFrame() {
    return envelope("alerts", {
      settings: { enabled: true, quietStart: "23:00", quietEnd: "06:00", defaultCooldownMin: 15, petNotifyEnabled: false },
      rules: [
        { id: "r1", revision: 1, type: "calendar_before", instrumentId: null, eventId: "boe:rate", exchange: null, threshold: 30, direction: null, oneShot: true, cooldownMs: 15 * MIN, enabled: true, requireMarketOpen: false, windowSamples: 20, title: "英国央行决议前提醒", state: "ARMED" },   // 事件在缺省日历窗口（今天起 7 天）内，规则行才解析得到事件标题
        { id: "r2", revision: 3, type: "price_cross_up", instrumentId: "commodity:spot:XAUUSD", eventId: null, exchange: null, threshold: 2400, direction: null, oneShot: false, cooldownMs: 15 * MIN, enabled: true, requireMarketOpen: false, windowSamples: 20, title: "黄金 · 向上穿越 2,400", state: "ARMED" },
        { id: "r3", revision: 1, type: "pct_change", instrumentId: "fx:USD:JPY", eventId: null, exchange: null, threshold: 1.5, direction: "down", oneShot: true, cooldownMs: 30 * MIN, enabled: false, requireMarketOpen: false, windowSamples: 20, title: "日元 · 跌 1.5%", state: "DISABLED" },
        { id: "r4", revision: 1, type: "trading_clock", instrumentId: null, eventId: null, exchange: "SSE", threshold: 15, direction: "before-open", oneShot: false, cooldownMs: 15 * MIN, enabled: true, requireMarketOpen: false, windowSamples: 20, title: "上证指数开盘提醒", state: "ARMED" },
      ],
      history: [
        { at: T0 - 4 * MIN, ruleId: "r2", title: "黄金 · 向上穿越 2,400", type: "price_cross_up", status: "notified", suppressedReason: null, price: 2401.2 },
        { at: T0 - 38 * MIN, ruleId: "r2", title: "黄金 · 向上穿越 2,400", type: "price_cross_up", status: "suppressed", suppressedReason: "rate-limited" },
        { at: T0 - 3 * HOUR, ruleId: "r4", title: "上证指数开盘提醒", type: "trading_clock", status: "notified", suppressedReason: null, price: null },
        { at: T0 - 7 * HOUR, ruleId: "r2", title: "黄金 · 向上穿越 2,400", type: "price_cross_up", status: "suppressed", suppressedReason: "quiet-hours" },
        { at: T0 - 26 * HOUR, ruleId: "r2", title: "黄金 · 向上穿越 2,400", type: "price_cross_up", status: "suppressed", suppressedReason: "duplicate" },
      ],
      engine: { enabled: true, generation: 2, notifiedLastMinute: 1, maxRules: 50, maxNotifyPerMin: 5 },
      channel: { available: true, kind: "chip-takeover", reason: null },
      types: ["price_cross_up", "price_cross_down", "pct_change", "short_volatility", "period_high_low", "calendar_before", "trading_clock"],
    }, {});
  }
  function settingsFrame() {
    // 能力表与署名取自引擎 describeRegistry 的真实输出；权利分类取自准入登记表（挂载 rightsOf）；未准入的源不在登记表里 → 能力空、署名回落为中文名
    // 金十 2026-12-12 解禁、同花顺同日接入（都需凭据、默认关；能力表取自引擎登记表）：这两行各带凭据行与「如何设置」——设置页凭据行布局的真实 Chromium 验收靠它们
    function p(id, zh, en, admission, needsCred, credMode, credSet, consent, registered, gate, caps, attribution, rights, enabled) {
      return { id: id, name: { zh: zh, en: en }, admission: admission, enabled: !!enabled, defaultEnabled: admission === "APPROVED" && !needsCred,
        needsCredential: !!needsCred, credentialMode: credMode, credentialSet: !!credSet, consentRecorded: !!consent, registered: !!registered,
        gateReason: gate || null, capabilities: caps, attribution: attribution, rights: rights };
    }
    return envelope("settings", {
      schema: "raxbox.market.config/4", version: 4, revision: 7, exists: true, corrupt: false,
      config: { market_enabled: true, market_nav_enabled: true, market_chip_enabled: true, market_chip_instrument: "commodity:spot:XAUUSD", market_chip_mode: "rotate",
        market_color_mode: "cn", market_refresh_base_seconds: 30, market_alerts: { enabled: true, quietStart: "23:00", quietEnd: "06:00", defaultCooldownMin: 15, petNotifyEnabled: false } },
      chipModes: ["fixed", "compact", "detail", "rotate", "hidden"], colorModes: ["cn", "intl"],
      providers: [
        p("sina", "新浪财经", "Sina Finance", "APPROVED", false, "none", false, true, true, null, ["quote.latest", "quote.batch", "chart.intraday", "chart.ohlc"], "新浪财经", "maintainer-decision", true),
        p("tencent", "腾讯财经", "Tencent Quotes", "APPROVED", false, "none", false, true, true, null, ["quote.latest", "quote.batch", "chart.intraday", "chart.ohlc"], "腾讯财经", "maintainer-decision", true),
        p("eastmoney", "东方财富", "Eastmoney", "APPROVED", false, "none", false, true, true, null, ["news.feed"], "东方财富", "maintainer-decision", true),
        p("coingecko", "CoinGecko", "CoinGecko", "APPROVED", true, "optional", false, true, true, null, ["quote.latest", "quote.batch", "chart.intraday", "chart.ohlc", "instrument.search"], "Data provided by CoinGecko", "maintainer-decision", true),
        p("coinbase", "Coinbase", "Coinbase", "APPROVED", false, "none", false, true, true, null, ["quote.latest", "chart.intraday", "chart.ohlc"], "Coinbase Exchange", "maintainer-decision", true),
        p("frankfurter", "Frankfurter 汇率", "Frankfurter FX", "APPROVED", false, "none", false, true, true, null, ["quote.latest", "quote.batch", "chart.ohlc"], "ECB reference rates (via Frankfurter API)", "maintainer-decision", true),
        p("ustreasury", "美国财政部", "U.S. Treasury", "APPROVED", false, "none", false, true, true, null, ["macro.series", "quote.latest", "quote.batch", "chart.ohlc"], "U.S. Department of the Treasury, Daily Treasury Par Yield Curve Rates (public domain, 17 U.S.C. §105)", "rights-recorded", true),
        p("fred", "圣路易斯联储 FRED", "FRED (St. Louis Fed)", "APPROVED", true, "optional", true, true, true, null, ["macro.series", "quote.latest", "chart.ohlc", "calendar.economic"], "This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.", "maintainer-decision", true),
        p("fednews", "美联储新闻稿", "Fed Press", "APPROVED", false, "none", false, true, true, null, ["news.feed"], "Federal Reserve Board (press releases)", "rights-recorded", true),
        p("builtin-calendar", "内置央行日程", "Builtin central-bank calendar", "APPROVED", false, "none", false, true, true, null, ["calendar.economic"], "Official central bank meeting schedules (Federal Reserve, ECB, BoE, BoJ)", "unknown", true),
        p("tickflow", "TickFlow", "TickFlow", "APPROVED", true, "required", false, false, false, "credential", ["quote.latest", "quote.batch", "chart.intraday", "chart.ohlc", "fundamental.snapshot", "instrument.search"], "TickFlow", "maintainer-decision", false),
        p("finnhub", "Finnhub", "Finnhub", "APPROVED", true, "required", false, false, false, "credential", ["instrument.search", "quote.latest", "news.feed", "news.search", "fundamental.snapshot", "calendar.trading"], "Finnhub", "maintainer-decision", false),
        p("bls", "美国劳工统计局", "U.S. BLS", "BLOCKED", false, "none", false, false, false, "admission", [], "美国劳工统计局", "not-admitted", false),
        p("twelvedata", "Twelve Data", "Twelve Data", "BLOCKED", false, "none", false, false, false, "admission", [], "Twelve Data", "not-admitted", false),
        // 金十＝已设凭据但未启用（门结论 disabled，照挂载 providerGate 的判定顺序）；同花顺＝已记录同意、未设凭据（照 2026-12-13 真机设置页）
        p("jin10", "金十数据", "Jin10", "APPROVED", true, "required", true, true, false, "disabled", ["quote.latest", "chart.intraday", "calendar.economic", "news.feed", "news.search"], "金十数据", "maintainer-decision", false),
        p("hithink", "同花顺金融数据", "Hithink Finance Data", "APPROVED", true, "required", false, true, false, "credential", ["instrument.search", "quote.latest", "quote.batch", "chart.ohlc", "calendar.economic", "news.feed"], "同花顺金融数据", "maintainer-decision", false),
      ],
      watchlist: { count: 8, max: 200, highFreq: 1, highFreqMax: 12, groups: 3, groupsMax: 24, revision: 7 },
      alerts: { enabled: true, rules: 4, max: 50 },
      limits: { watchlistMax: 200, highFreqMax: 12, groupsMax: 24, customInstrumentsMax: 100 },
      customInstruments: [{ id: "custom:my:gold-ratio", name: { zh: "金银比", en: "Gold/Silver Ratio" }, providerIds: ["sina"] }],
      legacy: { configPresent: false, credentialPresent: false },
    }, {});
  }
  function diagnosticsFrame() {
    return envelope("diagnostics", {
      module: { enabled: true, state: "active", reason: "" },
      engine: { role: "owner", status: "active", reason: "", generation: 2 },
      // routes／providers 照引擎登记表真实输出（describeRegistry，FRED 带可选密钥的组合；只读探针取值）：
      // 8 个能力各一条路由；providers 只装登记内的源、按登记优先级排序，BLOCKED 源不出现在真实 health 里
      health: { generation: 2, routes: { "instrument.search": ["coingecko"], "quote.latest": ["sina", "tencent", "ustreasury", "coinbase", "coingecko", "fred", "frankfurter"], "quote.batch": ["sina", "tencent", "ustreasury", "coingecko", "frankfurter"], "chart.intraday": ["sina", "tencent", "coinbase", "coingecko"], "calendar.economic": ["builtin-calendar", "fred"], "news.feed": ["fednews", "eastmoney"], "chart.ohlc": ["sina", "tencent", "ustreasury", "coinbase", "coingecko", "fred", "frankfurter"], "macro.series": ["ustreasury", "fred"] },
        customInstruments: 1, owner: { instanceId: "3f1c9a2e-7d4b-4c11-9e60-52a0b7d1c881", startedAt: Math.floor(T0 / 1000) - 9182, endpointKind: "unix" }, uptimeMs: 9182000,
        providers: [
          { id: "builtin-calendar", admission: "APPROVED", enabled: true, consentOk: true, gateReason: null, circuit: { state: "closed", openUntil: null, halfOpenProbe: false }, budget: { used: 0, limit: null, day: "2026-12-09" }, usage: { day: "2026-12-09", counts: {} } },
          { id: "sina", admission: "APPROVED", enabled: true, consentOk: true, gateReason: null, circuit: { state: "closed", openUntil: null, halfOpenProbe: false }, budget: { used: 212, limit: 480, day: "2026-12-09" }, usage: { day: "2026-12-09", counts: { "quote.batch": 96, "chart.intraday": 31, "chart.ohlc": 85 } } },
          { id: "tencent", admission: "APPROVED", enabled: true, consentOk: true, gateReason: null, circuit: { state: "closed", openUntil: null, halfOpenProbe: false }, budget: { used: 187, limit: 480, day: "2026-12-09" }, usage: { day: "2026-12-09", counts: { "quote.batch": 71, "chart.intraday": 40, "chart.ohlc": 76 } } },
          { id: "ustreasury", admission: "APPROVED", enabled: true, consentOk: true, gateReason: null, circuit: { state: "closed", openUntil: null, halfOpenProbe: false }, budget: { used: 45, limit: 600, day: "2026-12-09" }, usage: { day: "2026-12-09", counts: { "macro.series": 18, "chart.ohlc": 27 } } },
          { id: "coinbase", admission: "APPROVED", enabled: true, consentOk: true, gateReason: null, circuit: { state: "closed", openUntil: null, halfOpenProbe: false }, budget: { used: 38, limit: 360, day: "2026-12-09" }, usage: { day: "2026-12-09", counts: { "quote.latest": 22, "chart.ohlc": 16 } } },
          { id: "coingecko", admission: "APPROVED", enabled: true, consentOk: true, gateReason: null, circuit: { state: "closed", openUntil: null, halfOpenProbe: false }, budget: { used: 96, limit: 720, day: "2026-12-09" }, usage: { day: "2026-12-09", counts: { "quote.latest": 41, "chart.intraday": 19, "chart.ohlc": 28, "instrument.search": 8 } } },
          { id: "fred", admission: "APPROVED", enabled: true, consentOk: true, gateReason: null, circuit: { state: "closed", openUntil: null, halfOpenProbe: false }, budget: { used: 22, limit: 480, day: "2026-12-09" }, usage: { day: "2026-12-09", counts: { "macro.series": 14, "chart.ohlc": 8 } } },
          { id: "fednews", admission: "APPROVED", enabled: true, consentOk: true, gateReason: null, circuit: { state: "closed", openUntil: null, halfOpenProbe: false }, budget: { used: 12, limit: 240, day: "2026-12-09" }, usage: { day: "2026-12-09", counts: { "news.feed": 12 } } },
          { id: "frankfurter", admission: "APPROVED", enabled: true, consentOk: true, gateReason: null, circuit: { state: "closed", openUntil: null, halfOpenProbe: false }, budget: { used: 31, limit: 480, day: "2026-12-09" }, usage: { day: "2026-12-09", counts: { "quote.latest": 19, "chart.ohlc": 12 } } },
          { id: "eastmoney", admission: "APPROVED", enabled: true, consentOk: true, gateReason: null, circuit: { state: "half-open", openUntil: null, halfOpenProbe: true }, budget: { used: 54, limit: 120, day: "2026-12-09" }, usage: { day: "2026-12-09", counts: { "news.feed": 54 } } },
        ],
        counters: { queries: 1284, upstreamRequests: 611, cacheHits: 603, failures: 4, inflight: 1, queued: 0, providerExecutions: 611, httpAttempts: 607, queueFull: 0 },
        latency: { p50Ms: 183, p95Ms: 742 }, updatedAt: T0 },
      config: { revision: 7, exists: true, corrupt: false, diagnostics: [] },
      credentialSet: { coingecko: false, fred: true, tickflow: false, finnhub: false },
      platform: { os: "darwin", endpointKind: "unix" },
      counts: { engine_start_failed: 1, engine_deactivate_failed: 2 },
      notes: ["market-mcp-removed", "local-only", "module=active", "engine=owner/active", "pet-notify-channel-blocked", "triggers=view,boot", "diag engine_start_failed×1", "diag engine_deactivate_failed×2"],
    }, {});
  }
  function railFrame() {
    function clock(exchange, timezone, status, sessionLabel, verified, localDate, localTime, kind) {
      return { exchange: exchange, timezone: timezone, status: status, sessionLabel: sessionLabel, holidayName: null, earlyClose: false, verified: verified, calendarNote: verified ? null : "trading-calendar-unverified",
        localDate: localDate, localTime: localTime, nextBoundaryMs: T0 + 95 * MIN, nextBoundaryKind: kind, nextBoundaryVerified: verified };
    }
    var evs = EVENTS.filter(function (e) { return e.scheduledAt >= T0 - 10 * MIN; });
    var nxt = evs.filter(function (e) { return e.importance >= 4; })[0] || evs[0];
    return envelope("rail", {
      clocks: { data: { now: T0, nextChangeMs: T0 + 95 * MIN, coverage: {}, global: {
        SSE: clock("SSE", "Asia/Shanghai", "break", "lunch-break", true, "2026-12-09", "11:45", "open"),
        HKEX: clock("HKEX", "Asia/Hong_Kong", "break", "lunch-break", true, "2026-12-09", "11:45", "open"),
        US: clock("US", "America/New_York", "closed", "closed", true, "2026-12-08", "22:45", "open"),
        LSE: clock("LSE", "Europe/London", "closed", "closed", true, "2026-12-08", "15:45", "open"),
        FX: clock("FX", "UTC", "open", "regular", false, "2026-12-08", "15:45", "close"),
      } }, error: null, source: null, timing: null, quality: null },
      event: nxt ? { data: { event: nxt, inMs: nxt.scheduledAt - T0 }, error: null, source: null, timing: null, quality: null } : { data: null, error: { code: "unavailable", message: "no events" }, source: null, timing: null, quality: null },
      news: { data: { items: NEWS.slice(0, 5).map(newsItem) }, error: null, source: null, timing: null, quality: null },
    }, {});
  }
  function detailFrame(params) {
    var p = params || {};
    var r = byId(p.instrumentId);
    if (!r) return fail("detail", p, { code: "invalid_input", detail: "unknown-instrument" });
    var period = p.period || "intraday";
    var q = r.quote || quote(100, 0);
    var chart;
    if (period === "intraday") {
      chart = { kind: "line", period: "intraday", range: p.range || "1d", interval: null, adjustment: null, points: line(72, q.price * 0.985, q.price * 0.0002, q.price * 0.003),
        bars: null, prevClose: q.previousClose, unit: r.quoteUnit, indicators: {},
        stats: { count: 72, startPrice: q.price * 0.985, endPrice: q.price, change: q.change, changePercent: q.changePercent, high: q.high, low: q.low, maxDrawdownPercent: -1.8 },
        notes: [], source: { providerId: r.source.providerId, fallbackFrom: r.source.fallbackFrom }, timing: timing(), quality: quality(r.quality.freshness === "stale" ? { freshness: "stale", warnings: ["last-good"] } : {}), error: null };
    } else if (period === "1M") {
      chart = { kind: "line", period: "1M", range: null, interval: null, adjustment: null, points: null, bars: null, prevClose: null, unit: r.quoteUnit, indicators: {}, stats: null, notes: [],
        source: null, timing: null, quality: { status: "unavailable", freshness: "unknown" }, error: { code: "unavailable", message: "no source for this period" } };
    } else {
      var bars = [];
      for (var i = 0; i < 48; i++) {
        var o = q.price * (0.94 + i * 0.0012), c = o * (1 + ((i * 7) % 11 - 5) / 220);
        bars.push({ timestamp: T0 - (48 - i) * 24 * HOUR, open: +o.toFixed(3), high: +(Math.max(o, c) * 1.004).toFixed(3), low: +(Math.min(o, c) * 0.996).toFixed(3), close: +c.toFixed(3), volume: 12000 + i * 137, partial: false, barCount: 1 });
      }
      chart = { kind: "candle", period: period, range: null, interval: period, adjustment: "none", points: null, bars: bars, prevClose: null, unit: r.quoteUnit,
        indicators: { ma: { "5": bars.map(function (b, i2) { return i2 >= 4 ? +(b.close * 0.999).toFixed(3) : null; }), "20": bars.map(function (b, i2) { return i2 >= 19 ? +(b.close * 1.002).toFixed(3) : null; }) } },
        stats: { count: 48, startPrice: bars[0].open, endPrice: bars[47].close, change: bars[47].close - bars[0].open, changePercent: (bars[47].close / bars[0].open - 1) * 100, high: bars[10].high, low: bars[2].low, maxDrawdownPercent: -3.4 },
        notes: [], source: { providerId: r.source.providerId, fallbackFrom: r.source.fallbackFrom }, timing: timing(), quality: quality(r.quality.freshness === "delayed" ? { freshness: "delayed" } : {}), error: null };
    }
    var related = rows().filter(function (x) { return x !== r && x.group === r.group && x.quote; }).slice(0, 3).map(function (x) { return { instrumentId: x.instrumentId, symbol: x.symbol, name: x.name }; });
    return envelope("detail", {
      instrument: { instrumentId: r.instrumentId, symbol: r.symbol, name: r.name, kind: r.kind, group: r.group, exchange: r.exchange, region: r.region, currency: r.currency,
        quoteUnit: r.quoteUnit, precision: r.precision, custom: false, frequency: null, providerIds: r.source.providerId ? [r.source.providerId] : [] },
      quote: r.quote, error: r.error, source: r.source, timing: r.timing, quality: r.quality,
      watched: WATCHED.indexOf(r.instrumentId) >= 0, chip: r.chip, period: period,
      periods: [{ id: "intraday", available: !!r.quote, reason: r.quote ? null : "no-source" }, { id: "1d", available: !!r.quote, reason: r.quote ? null : "no-source" },
        { id: "1w", available: !!r.quote, reason: r.quote ? null : "no-source" }, { id: "1M", available: false, reason: "no-source" }],
      chart: chart, compare: null, clock: null, related: related, alerts: [],
      macro: r.group === "macro" ? { observationDate: "2026-12-08", change: q.change, previous: +(q.price - q.change).toFixed(3), frequency: "daily", unit: r.quoteUnit } : null,
    }, p);
  }
  // 收益率曲线：分节名是 macro、scope:"curve"（视图 openCurve 的取数形状）
  function curveFrame() {
    var tenors = [["1M", 4.31], ["3M", 4.18], ["6M", 4.09], ["1Y", 4.13], ["2Y", 4.127], ["3Y", 4.09], ["5Y", 4.05], ["7Y", 4.14], ["10Y", 4.228], ["20Y", 4.51], ["30Y", 4.62]];
    var d0 = new Date(day0.getTime() - 24 * HOUR), d1 = new Date(day0.getTime() - 7 * 24 * HOUR);
    function ymd(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
    return envelope("macro", { curve: { data: { observationDate: ymd(d0), unit: "%", previousDate: ymd(d1), sameDate: true,
      points: tenors.map(function (t) { return { tenor: t[0], value: t[1], date: ymd(d0) }; }),
      previousPoints: tenors.map(function (t) { return { tenor: t[0], value: +(t[1] + 0.03).toFixed(3), date: ymd(d1) }; }) }, error: null } }, { scope: "curve" });
  }
  return {
    setLocale: function (loc) { MODE.locale = loc === "en-US" ? "en-US" : "zh-CN"; },   // 生产里每帧的 meta.locale 就是宿主当前语言
    setMode: function (mode) {   // 一次只处一种画面状态
      MODE.offline = mode === "offline"; MODE.fallback = mode === "fallback"; MODE.nosource = mode === "nosource"; MODE.off = mode === "off";
    },
    snapshot: function (input) {
      var sec = input && input.section, p = (input && input.params) || {};
      if (MODE.off && sec !== "settings" && sec !== "diagnostics") return fail(sec, p, { code: "disabled" });   // 关闭态：数据分节不采集
      if (sec === "market") return marketFrame(p);
      if (sec === "watch") return watchFrame(p);
      if (sec === "sparks") return sparksFrame(p);
      if (sec === "calendar") return calendarFrame(p);
      if (sec === "news") return newsFrame(p);
      if (sec === "alerts") return alertsFrame();
      if (sec === "settings") return settingsFrame();
      if (sec === "diagnostics") return diagnosticsFrame();
      if (sec === "rail") return railFrame();
      if (sec === "detail") return detailFrame(p);
      if (sec === "macro") return p.scope === "curve" ? curveFrame() : fail("macro", p, { code: "invalid_input", detail: "scope" });
      return fail(sec, p, { code: "invalid_input", detail: "section" });
    },
    action: function (input) {
      var a = input && input.action;
      if (a === "search.instruments") {
        var kw = input.keyword ? String(input.keyword).toLowerCase() : "";
        var hits = rows().filter(function (r) { return !kw || (r.name.zh + " " + r.name.en + " " + r.symbol + " " + r.instrumentId).toLowerCase().indexOf(kw) >= 0; })
          .map(function (r) { return { instrumentId: r.instrumentId, symbol: r.symbol, name: r.name, kind: r.kind, group: r.group, quotable: r.quotable }; });
        var off = input.offset || 0, lim = input.limit || 20;
        return { ok: true, data: { items: hits.slice(off, off + lim), total: hits.length, offset: off, limit: lim } };
      }
      if (a === "probe") return { ok: true, data: { ok: false, latencyMs: 214, error: { code: "network" } } };
      return { ok: true, data: {} };
    },
    // 仅供用例核对期望（页面里不调用）
    ids: function () { return rows().map(function (r) { return r.instrumentId; }); },
  };
}

/* ---------- 页面侧：zcode 桩 ＋ 记录器 ＋ 量尺 ＋ 驱动面 ----------
   靠 toString() 进页面：函数体不引用模块作用域，场景与宿主上下文作实参传入（不 eval）。 */
function pageRuntime(scene, HOST_CONTEXT) {
  "use strict";
  var LOG = window.__mktLog = { calls: [], storage: [], externals: [], downloads: [], errors: [], consoleErrors: [], consoleWarnings: [], longTasks: [],
    firstRowsAt: null, firstRowsFrameAt: null, firstCanvasAt: null, firstCanvasFrameAt: null };
  var T_START = performance.now();
  // 首屏计时：视图脚本在本桩之后执行；首批资产行 / 首张图画进 DOM 的时刻与随后的一帧
  var mo = new MutationObserver(function () {
    if (LOG.firstRowsAt == null && document.querySelector("#mktContent [data-asset-select]")) {
      LOG.firstRowsAt = performance.now();
      requestAnimationFrame(function () { LOG.firstRowsFrameAt = performance.now(); });
    }
    if (LOG.firstCanvasAt == null && document.querySelector("#mktContent canvas")) {
      LOG.firstCanvasAt = performance.now();
      requestAnimationFrame(function () { LOG.firstCanvasFrameAt = performance.now(); });
    }
    if (LOG.firstRowsAt != null && LOG.firstCanvasAt != null) mo.disconnect();
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });
  try {
    new PerformanceObserver(function (list) { list.getEntries().forEach(function (en) { LOG.longTasks.push(Math.round(en.duration)); }); }).observe({ entryTypes: ["longtask"] });
  } catch (e) { /* 不支持长任务观测的平台没有这项 */ }
  // 存储记录器：页面不许持久化（R04）
  ["localStorage", "sessionStorage"].forEach(function (name) {
    try {
      var store = window[name];
      ["setItem", "removeItem", "clear"].forEach(function (m) {
        var orig = store[m];
        store[m] = function () { LOG.storage.push(name + "." + m); return orig.apply(this, arguments); };
      });
    } catch (e2) { /* 拿不到存储（隐私模式等）：记录后继续 */ }
  });
  try {
    var idbOpen = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function () { LOG.storage.push("indexedDB.open"); return idbOpen.apply(this, arguments); };
  } catch (e3) { /* 尽力记录 */ }
  window.addEventListener("error", function (e) { LOG.errors.push(String((e.error && e.error.stack) || e.message || "error")); });
  window.addEventListener("unhandledrejection", function (e) { LOG.errors.push("unhandledrejection: " + String((e.reason && e.reason.stack) || e.reason)); });
  var ce = console.error.bind(console), cw = console.warn.bind(console);
  console.error = function () { LOG.consoleErrors.push(Array.prototype.map.call(arguments, function (x) { return x && x.stack ? x.stack : String(x); }).join(" ")); return ce.apply(null, arguments); };
  console.warn = function () { LOG.consoleWarnings.push(Array.prototype.map.call(arguments, String).join(" ")); return cw.apply(null, arguments); };
  var ctxSubs = [], resSubs = [];
  var CTX = JSON.parse(HOST_CONTEXT);   // 宿主上下文（序列化进来的，页面里独此一份）
  if (CTX.locale) scene.setLocale(CTX.locale);
  var LATENCY = { ms: 0 };   // callTool 人为延迟（量重渲耗时时保持 0，排除等待）
  var pending = 0;
  window.zcode = {
    ready: function () { return Promise.resolve(); },
    hostContext: CTX,
    subscribe: function (fn) { ctxSubs.push(fn); return function () { var i = ctxSubs.indexOf(fn); if (i >= 0) ctxSubs.splice(i, 1); }; },
    onResourceUpdated: function (fn) { resSubs.push(fn); },
    subscribeResource: function () {},
    unsubscribeResource: function () {},
    callTool: function (name, input) {
      var rec = { name: name, input: JSON.parse(JSON.stringify(input == null ? null : input)), at: performance.now() };
      LOG.calls.push(rec);
      pending++;
      var out;
      try {
        out = name === "market_snapshot" ? scene.snapshot(input) : name === "market_action" ? scene.action(input) : { ok: false, error: { code: "invalid_input", detail: "no-tool:" + name } };
      } catch (err) {
        out = { ok: false, error: { code: "internal", message: String(err && err.message || err) } };
        LOG.errors.push("tool threw: " + (err && err.stack || err));
      }
      var payload = JSON.parse(JSON.stringify(out));
      var wait = LATENCY.ms ? new Promise(function (r) { setTimeout(r, LATENCY.ms); }) : Promise.resolve();
      return wait.then(function () { pending--; rec.done = performance.now(); return payload; });
    },
    downloadFile: function (rec) { LOG.downloads.push(rec); },
    openExternal: function (rec) { LOG.externals.push(rec); },
  };
  function desc(e) {
    if (!e) return "";
    var s = e.tagName ? e.tagName.toLowerCase() : String(e.nodeName);
    if (e.id) s += "#" + e.id;
    if (e.className && typeof e.className === "string" && e.className.trim()) s += "." + e.className.trim().split(/\s+/).join(".");
    var key = e.getAttribute && e.getAttribute("data-pkey");
    if (key) s += "[" + key + "]";
    return s;
  }
  function visible(e) {
    var cs = getComputedStyle(e);
    if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) return false;
    var r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function inViewport(r) { return r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight; }
  // 可交互控件被「overflow:hidden/clip 的祖先」裁掉：按轴找最近的裁剪祖先（overflow 不是 visible 的第一个祖先），
  // 它若可滚动（auto/scroll）就算正常滚出去；是 hidden/clip 而盒子又伸出去、且控件与视口相交，才算裁掉。
  function clipInfo(e) {
    var r = e.getBoundingClientRect(), out = [];
    ["x", "y"].forEach(function (axis) {
      for (var p = e.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        var cs = getComputedStyle(p), ov = axis === "x" ? cs.overflowX : cs.overflowY;
        if (ov === "visible") continue;
        var pr = p.getBoundingClientRect();
        var over = axis === "x" ? (r.right > pr.right + 0.5 || r.left < pr.left - 0.5) : (r.bottom > pr.bottom + 0.5 || r.top < pr.top - 0.5);
        if (over && ov !== "auto" && ov !== "scroll") out.push(axis + " by " + desc(p) + "(" + Math.round(axis === "x" ? pr.width : pr.height) + ")");
        break;
      }
    });
    return out;
  }
  function measure() {
    var vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight, dpr = window.devicePixelRatio || 1;
    var overflowX = [], clipped = [], canvases = [], textSpill = [], vClip = [], chartOverlap = [], chipClipped = [], headIconRows = [], curveRowBad = [], headerOverlap = [], headerShort = [], headToolsBad = [], headSpill = [], controls = [], chartEls = [];
    var minControl = null, hiddenCanvases = 0;
    var focusables = 0, buttons = 0, rows = 0;
    var all = document.body.querySelectorAll("*");
    for (var i = 0; i < all.length; i++) {
      var e = all[i];
      var tag = e.tagName.toLowerCase();
      if (tag === "canvas") {
        if (!visible(e)) { hiddenCanvases++; continue; }   // 藏起来的列表里的迷你图（窄栏进了详情）量不到 CSS 尺寸，不算
        var cr = e.getBoundingClientRect();
        canvases.push({ cssW: Math.round(cr.width * 100) / 100, cssH: Math.round(cr.height * 100) / 100, bw: e.width, bh: e.height, cls: e.className });
        if (e.className !== "spark") chartEls.push(e);
        continue;
      }
      if (!visible(e) || e.closest(".sr-only")) continue;
      var r = e.getBoundingClientRect();
      if ((r.right > vw + 0.5 || r.left < -0.5) && inViewport(r)) {
        var scroller = false;
        for (var p = e.parentElement; p && p !== document.body; p = p.parentElement) { var ox = getComputedStyle(p).overflowX; if (ox === "auto" || ox === "scroll") { scroller = true; break; } }
        if (!scroller) overflowX.push(desc(e) + "[" + Math.round(r.left) + ".." + Math.round(r.right) + "/" + vw + "]");
      }
      var interactive = tag === "button" || tag === "input" || tag === "select" || tag === "textarea" || (e.hasAttribute("tabindex") && e.getAttribute("tabindex") !== "-1");
      if (interactive) {
        focusables++;
        if (tag === "button") buttons++;
        if (e.hasAttribute("data-asset-select")) rows++;
        if (inViewport(r)) {
          controls.push(r);
          var cl = clipInfo(e);
          if (cl.length) clipped.push(desc(e) + ": " + cl.join(", "));
          var m = Math.min(r.width, r.height);
          if (minControl == null || m < minControl.m) minControl = { m: Math.round(m * 10) / 10, w: Math.round(r.width), h: Math.round(r.height), el: desc(e) };
        }
      }
      // 文字撑破自己的盒子：scrollWidth 超出、没有省略号也不滚动（被裁掉的是内容本身）
      if (e.children.length === 0 && e.textContent && e.scrollWidth > e.clientWidth + 1 && inViewport(r)) {
        var cs2 = getComputedStyle(e);
        if (cs2.textOverflow !== "ellipsis" && cs2.overflowX === "visible" && cs2.whiteSpace === "nowrap") textSpill.push(desc(e) + "[" + e.scrollWidth + ">" + e.clientWidth + "]");
      }
      // 固定高度裁掉放大的文字：盒子自己不滚动（overflow hidden/clip）而内容比可视高度高、盒子里有自己的直接文字
      if (e.clientWidth > 0 && e.scrollHeight > e.clientHeight + 1 && inViewport(r)) {
        var cs3 = getComputedStyle(e);
        var own = Array.prototype.some.call(e.childNodes, function (n) { return n.nodeType === 3 && /\S/.test(n.textContent || ""); });
        if (own && (cs3.overflowY === "hidden" || cs3.overflowY === "clip")) vClip.push(desc(e) + "[" + e.clientHeight + "<" + e.scrollHeight + "]");
      }
    }
    // 资产行基线稳定、末列右对齐（视觉契约）：可见行等高、行右缘一致
    var rowRights = [], rowHeights = [];
    Array.prototype.forEach.call(document.querySelectorAll("#mktContent .rows .asset-row"), function (e) {
      var rr = e.getBoundingClientRect();
      if (rr.width > 0 && rr.height > 0) { rowRights.push(rr.right); rowHeights.push(rr.height); }
    });
    function spread(a) { return a.length < 2 ? 0 : Math.round((Math.max.apply(null, a) - Math.min.apply(null, a)) * 100) / 100; }
    // 选中的类目芯片要完整露出来（芯片行横向可滚，栏窄时放不下全部类目，选中的那枚不能被切在边上）
    Array.prototype.forEach.call(document.querySelectorAll("#mktContent .chips"), function (c) {
      var s = c.querySelector(".sel");
      if (!s || !visible(c)) return;
      var a = c.getBoundingClientRect(), b = s.getBoundingClientRect();
      if (b.left < a.left - 0.5 || b.right > a.right + 0.5) chipClipped.push(desc(s) + "[" + Math.round(b.left - a.left) + ".." + Math.round(b.right - a.left) + "/" + Math.round(a.width) + "]");
    });
    // 列表头里的图标按钮要在同一行：不许有谁被挤到下一行落单
    Array.prototype.forEach.call(document.querySelectorAll("#mktContent .pane-head"), function (h) {
      if (!visible(h)) return;
      var tops = {};
      Array.prototype.forEach.call(h.querySelectorAll("button.icon"), function (b) {
        if (visible(b)) tops[Math.round(b.getBoundingClientRect().top)] = true;
      });
      if (Object.keys(tops).length > 1) headIconRows.push(Object.keys(tops).length);
      // 宏观类目的收益率曲线入口独占标题下面一行：要在标题行（含图标按钮）的下方，不能挤回标题行
      var entry = h.querySelector('[data-tool="curve"]'), row = entry && entry.closest(".curve-row");
      var icons = Array.prototype.filter.call(h.querySelectorAll("button.icon"), visible);
      if (entry) {
        if (!row) curveRowBad.push("curve entry is not on its own row");
        else if (icons.length && row.getBoundingClientRect().top < Math.max.apply(null, icons.map(function (b) { return b.getBoundingClientRect().bottom; })) - 1) {
          curveRowBad.push("curve entry row intrudes into the title row");
        }
      }
      // 列表头的工具组（计数＋图标按钮）永远靠右：与标题同行也好、整组换到下一行也好，右缘都贴齐栏内缘，且不压标题
      if (h.scrollWidth > h.clientWidth + 1) headSpill.push("content " + h.scrollWidth + "px wide in a " + h.clientWidth + "px head");   // 列表栏自己是滚动容器，通用横向溢出检查会放过它
      var tools = h.querySelector(".pane-tools"), title = h.querySelector(".pane-title");
      if (tools && title && visible(tools)) {
        var hr = h.getBoundingClientRect(), tr = tools.getBoundingClientRect(), tir = title.getBoundingClientRect();
        var inner = hr.right - parseFloat(getComputedStyle(h).paddingRight);
        if (Math.abs(tr.right - inner) > 1.5) headToolsBad.push("tools right " + Math.round(tr.right) + " vs head inner right " + Math.round(inner));
        if (tr.left < tir.right - 0.5 && tr.top < tir.bottom - 0.5) headToolsBad.push("tools overlap the title");
      }
    });
    // 列头（资产／走势／现价）不许压到第一行资产：宿主字号放大、列头折成两行时尤其容易（写死高度的列头会溢出到行上）
    var thead = document.querySelector("#mktContent .table-head"), firstRow = document.querySelector("#mktContent .rows .asset-row");
    if (thead && firstRow && visible(thead) && visible(firstRow)) {
      var frTop = firstRow.getBoundingClientRect().top;
      Array.prototype.forEach.call(thead.children, function (c) {
        var cr = c.getBoundingClientRect();
        if (cr.height > 0 && cr.bottom > frTop + 0.5) headerOverlap.push(desc(c) + " bottom " + Math.round(cr.bottom) + " > first row top " + Math.round(frTop));
      });
    }
    // 列头不矮于 30px（设计基线）：没有它，小字号下列头会塌成一行字的高度
    if (thead && visible(thead) && thead.getBoundingClientRect().height < 29.5) headerShort.push("height " + Math.round(thead.getBoundingClientRect().height));
    // 图表不压操作区和说明区（视觉契约）：每张可见主/副图对每个可见控件、图例/工具条块都不相交
    var blocks = Array.prototype.slice.call(document.querySelectorAll("#mktContent .chart-toolbar, #mktContent .subnav, #mktContent .chart-legend, #mktContent .sub-legend")).filter(visible);
    chartEls.forEach(function (c) {
      var cr2 = c.getBoundingClientRect();
      var others = controls.concat(blocks.map(function (b) { return b.getBoundingClientRect(); }));
      others.forEach(function (br) {
        if (!(br.bottom <= cr2.top + 1 || cr2.bottom <= br.top + 1 || br.right <= cr2.left + 1 || cr2.right <= br.left + 1)) {
          chartOverlap.push(c.className + "×" + Math.round(br.left) + "," + Math.round(br.top) + " " + Math.round(br.width) + "x" + Math.round(br.height));
        }
      });
    });
    return { vw: vw, vh: vh, dpr: dpr, innerW: window.innerWidth, innerH: window.innerHeight, vvScale: window.visualViewport ? window.visualViewport.scale : 1,   // 诊断：布局视口／可视视口
      layout: document.documentElement.getAttribute("data-layout") || "", theme: document.documentElement.getAttribute("data-theme") || "",
      colorMode: document.documentElement.getAttribute("data-colormode") || "", font: getComputedStyle(document.body).fontSize, lang: document.documentElement.lang,
      overflowX: overflowX, scrollX: Math.max(0, document.documentElement.scrollWidth - vw, document.body.scrollWidth - document.body.clientWidth),
      clipped: clipped, canvases: canvases, hiddenCanvases: hiddenCanvases, textSpill: textSpill.slice(0, 20), textSpillCount: textSpill.length,
      vClip: vClip.slice(0, 20), vClipCount: vClip.length, chartOverlap: chartOverlap.slice(0, 12), chipClipped: chipClipped, headIconRows: headIconRows, curveRowBad: curveRowBad, headerOverlap: headerOverlap, headerShort: headerShort, headToolsBad: headToolsBad, headSpill: headSpill,
      minControl: minControl,
      rows: { n: rowRights.length, rightSpread: spread(rowRights), heightSpread: spread(rowHeights) },
      counts: { focusables: focusables, buttons: buttons, rows: rows, domNodes: all.length } };
  }
  function focusInfo() {
    var a = document.activeElement;
    if (!a || a === document.body || a === document.documentElement) return { focused: false };
    var cs = getComputedStyle(a);
    var ring = (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== "none";
    var fv = false;
    try { fv = a.matches(":focus-visible"); } catch (e) { /* 老引擎没有这个伪类 */ }
    var r = a.getBoundingClientRect();
    return { focused: true, el: desc(a), key: a.getAttribute("data-pkey") || "", label: a.getAttribute("aria-label") || (a.textContent || "").trim().slice(0, 40),
      focusVisible: fv, ring: ring, inView: r.top >= -0.5 && r.bottom <= innerHeight + 0.5 && r.left >= -0.5 && r.right <= innerWidth + 0.5 };
  }
  function tick(n) {   // 等若干帧（图画在帧回调里）
    var k = n == null ? 2 : n;
    return new Promise(function (resolve) { (function step() { if (k-- <= 0) resolve(); else requestAnimationFrame(step); })(); });
  }
  function settle() {   // 等在途的取数全部回来，再等两帧
    return tick(2).then(function () { return pending > 0 ? new Promise(function (r) { setTimeout(r, 5); }).then(settle) : tick(2); });
  }
  window.__mkt = {
    log: LOG,
    tStart: T_START,
    setLatency: function (ms) { LATENCY.ms = ms; },
    setMode: function (mode) { scene.setMode(mode); },
    // 换主题 / 字号 / 语言：走宿主的上下文订阅通道（与真实宿主同一条路）。patch = {theme?, locale?, font?, variables?}；
    // 返回这次同步重渲的耗时（毫秒）
    setContext: function (patch) {
      if (patch.theme) CTX.theme = patch.theme;
      if (patch.locale) { CTX.locale = patch.locale; scene.setLocale(patch.locale); }
      if (patch.variables) CTX.styles = { variables: patch.variables };
      if (patch.font) {   // 宿主字号变了：只改字号那一个变量，主题令牌原样带着
        var fv = Object.assign({}, (CTX.styles && CTX.styles.variables) || {});
        fv["--font-text-md-size"] = patch.font + "px";
        CTX.styles = { variables: fv };
      }
      var snap = JSON.parse(JSON.stringify(CTX)), t0 = performance.now();
      ctxSubs.slice().forEach(function (fn) { fn(snap); });
      return performance.now() - t0;
    },
    // 资源通知（挂载推帧那条路）。返回发出时刻；调用方 settle() 后用 performance.now() 减它
    notify: function () { var t0 = performance.now(); resSubs.slice().forEach(function (fn) { fn("ui://market/state"); }); return t0; },
    pending: function () { return pending; },
    click: function (sel) { var e = document.querySelector(sel); if (!e) return false; e.click(); return true; },
    has: function (sel) { return !!document.querySelector(sel); },
    text: function (sel) { var e = document.querySelector(sel); return e ? e.textContent : null; },
    page: function () { var b = document.querySelector('#mktNav [aria-current="page"]'); return b ? b.getAttribute("data-page") : ""; },
    measure: measure,
    focusInfo: focusInfo,
    focus: function (sel) { var e = document.querySelector(sel); if (!e || !e.focus) return false; e.focus(); return true; },
    tick: tick,
    settle: settle,
    desc: desc,
    // 真鼠标事件用：选择器命中的第一个可见元素的中心点（视口坐标）；at = 某个点上实际是最上层的是谁
    rect: function (sel) {
      var list = document.querySelectorAll(sel);
      for (var i = 0; i < list.length; i++) {
        if (!visible(list[i])) continue;
        var r = list[i].getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, left: r.left, top: r.top };
      }
      return null;
    },
    at: function (x, y) { var e = document.elementFromPoint(x, y); return e ? desc(e) + (e.parentElement ? " < " + desc(e.parentElement) : "") : ""; },
    // 真点击的前置与自证：先把目标滚进可视区（只动最近的滚动容器），再问「这个点上最上层的是不是目标自己或它的后代」
    reveal: function (sel) { var e = document.querySelector(sel); if (!e || !e.scrollIntoView) return false; e.scrollIntoView({ block: "nearest", inline: "nearest" }); return true; },
    hitOk: function (sel, x, y) { var e = document.querySelector(sel), h = document.elementFromPoint(x, y); return !!e && !!h && (e === h || (e.contains && e.contains(h))); },
    // 列表滚动位置与行几何（资产行基线稳定：推送前后每行的位置和高度不变）
    rowsGeo: function () { return Array.prototype.map.call(document.querySelectorAll("#mktContent .rows .asset-row"), function (r) {
      var b = r.getBoundingClientRect(); return [r.getAttribute("data-instrument-id"), Math.round(b.top * 10) / 10, Math.round(b.height * 10) / 10]; }); },
    scrollTop: function (sel) { var e = document.querySelector(sel); return e ? e.scrollTop : null; },
    resourceEntries: function () { return performance.getEntriesByType("resource").map(function (en) { return en.name; }); },
  };
}

function runtimeScript(hostContext, mode) {
  return "<script>\n(" + pageRuntime.toString() + ")((function () { var sc = (" + scene.toString() + ")(); if (" + JSON.stringify(mode || "") + ") sc.setMode(" +
    JSON.stringify(mode || "") + "); return sc; })(), " + JSON.stringify(JSON.stringify(hostContext)) + ");\n</script>\n";
}

/* 视图页本体：extension-view-market.js 从 <!doctype html> 起是完整文档（文件头的说明注释不是页面内容）。
   在视图自己的 <script> 之前插入桩——视图启动时会立刻用到 window.zcode。agent = true 时在 </body> 前装内页驱动面。 */
function buildPage(opts) {
  const o = opts || {};
  const raw = fs.readFileSync(o.viewFile || VIEW_FILE, "utf8");
  const at = raw.indexOf("<!doctype html>");
  if (at < 0) throw new Error("view file has no doctype: " + (o.viewFile || VIEW_FILE));
  let html = raw.slice(at);
  const first = html.indexOf("<script>");
  if (first < 0) throw new Error("view file has no <script> block");
  html = html.slice(0, first) + runtimeScript(hostContextOf(o), o.mode) + html.slice(first);
  if (o.agent) {
    const end = html.lastIndexOf("</body>");
    if (end < 0) throw new Error("view file has no </body>");
    html = html.slice(0, end) + "<script>\n(" + pageAgent.toString() + ")();\n</script>\n" + html.slice(end);
  }
  return html;
}

/* 矩阵控制器：一页里用 iframe 承载视图页，逐格摆好并出量尺报告。
   协议：控制器 postMessage({mkt:1,id,cmd,args}) → 内页回 postMessage({mkt:1,id,ok,result})；内页启动链跑完先发 {mkt:1,hello:1}。
   show(cfg) = 按 cfg 设 iframe 宽高 → 冷启动 → 切页面/状态 → 等稳定 → 量尺；返回 {measure, focus, log}。 */
function matrixController() {
  "use strict";
  var SEQ = 0, WAIT = {}, ENSURE = {}, current = null, lastUrl = "";
  var frame = document.getElementById("frame"), bar = document.getElementById("bar"), host = document.getElementById("host");
  var VIEW = __VIEW_PAGE__, ctxOf = __CTX_OF__;
  function call(cmd, args) {
    return new Promise(function (resolve, reject) {
      var id = ++SEQ;
      WAIT[id] = { resolve: resolve, reject: reject };
      frame.contentWindow.postMessage({ mkt: 1, id: id, cmd: cmd, args: args || null }, "*");
      setTimeout(function () { if (WAIT[id]) { delete WAIT[id]; reject(new Error("iframe call timed out: " + cmd)); } }, 20000);
    });
  }
  function fail(e) {
    if (!current) return;
    var done = ENSURE[current.token];
    delete ENSURE[current.token];
    done({ error: String((e && e.message) || e) });
  }
  window.addEventListener("message", function (ev) {
    var m = ev.data;
    if (!m || !m.mkt) return;
    if (m.hello) {   // 内页启动链跑完：按当前格的配置切页面/状态，再取报告
      var cfg = current;
      Promise.resolve().then(function () { return call("prepare", cfg); })
        .then(function (res) { return call("report").then(function (rep) {
          var done = ENSURE[cfg.token];
          delete ENSURE[cfg.token];
          done(Object.assign({ measure: rep.measure, focus: rep.focus, log: rep.log }, res || {}));
        }); })
        .catch(fail);
      return;
    }
    if (m.id && WAIT[m.id]) {
      var w = WAIT[m.id];
      delete WAIT[m.id];
      if (m.ok) w.resolve(m.result); else w.reject(new Error(m.error || "iframe call failed"));
    }
  });
  function label(cfg, extra) {
    bar.textContent = [cfg.width + "×" + cfg.height, cfg.font + "px", cfg.theme, cfg.locale || "zh-CN", cfg.page || "market", cfg.mode ? cfg.mode : "",
      extra || ""].filter(Boolean).join(" · ");
  }
  window.__matrix = {
    // cfg: {width, height, font, theme, locale, page, mode, row}
    // page = market | watch | calendar | news | alerts | settings | diagnostics | detail | candles | macro | curve | heat | search | menu | alertForm
    // mode = live | offline | fallback | nosource | off（off 也可作为 buildPage({mode:"off"}) 的启动态）
    show: function (cfg) {
      var c = Object.assign({ width: 1280, height: 800, font: 14, theme: "dark", locale: "zh-CN", page: "market", mode: "live" }, cfg || {});
      c.token = "t" + (++SEQ);
      current = c;
      var fit = Math.min(1, (host.clientWidth - 16) / c.width, (host.clientHeight - 16) / c.height);   // 面板放不下时整体缩小显示；内页几何不受影响
      frame.style.width = c.width + "px";
      frame.style.height = c.height + "px";
      frame.style.transform = fit === 1 ? "none" : "scale(" + fit + ")";
      frame.style.marginBottom = fit === 1 ? "0" : (-(c.height * (1 - fit))) + "px";
      label(c, fit === 1 ? "" : "（面板放不下，显示缩到 " + Math.round(fit * 100) + "%；内页几何按原尺寸量）");
      var html = VIEW.replace("__MKT_HOST_CONTEXT__", JSON.stringify(JSON.stringify(ctxOf(c))));
      if (html.indexOf("__MKT_HOST_CONTEXT__") >= 0) return Promise.resolve({ error: "host context placeholder not replaced" });
      if (lastUrl) URL.revokeObjectURL(lastUrl);
      lastUrl = URL.createObjectURL(new Blob([html], { type: "text/html" }));
      return new Promise(function (resolve) { ENSURE[c.token] = resolve; frame.src = lastUrl; });
    },
  };
}

/* 内页的驱动面（矩阵协议的内页一半，只在被 iframe 承载时装）：切页面、切状态、等稳定、出报告 */
function pageAgent() {
  (function () {
    "use strict";
    var M = window.__mkt;
    function clickTool(tool) {
      var b = document.querySelector('#mktContent [data-tool="' + tool + '"], #mktHead [data-tool="' + tool + '"]');
      if (!b) throw new Error("no tool button: " + tool);
      b.click();
      return true;
    }
    function clickText(tag, text) {
      var list = document.querySelectorAll(tag);
      for (var i = 0; i < list.length; i++) if ((list[i].textContent || "").trim() === text) { list[i].click(); return true; }
      throw new Error("no " + tag + " with text: " + text);
    }
    var HANDLERS = {
      prepare: function (cfg) {
        var p = cfg.page || "market", row = cfg.row || "commodity:spot:XAUUSD";
        var chain = Promise.resolve();
        if (cfg.mode && cfg.mode !== "live") chain = chain.then(function () { M.setMode(cfg.mode); M.notify(); return M.settle(); });
        function clickKey(key) {   // 视图给每个可聚焦控件发的稳定键（data-pkey）
          var b = document.querySelector('#mktContent [data-pkey="' + key + '"]');
          if (!b) throw new Error("no control with data-pkey " + key);
          b.click();
          return M.settle();
        }
        function select(id) {
          var cell = document.querySelector('#mktContent [data-asset-select="' + id + '"]');
          if (!cell) throw new Error("no row " + id);
          cell.click();
          return M.settle();
        }
        if (p === "heat") chain = chain.then(function () { clickTool("mode"); return M.settle(); });
        if (p === "detail") chain = chain.then(function () { return select(row); });
        if (p === "candles") chain = chain.then(function () { return select(row); }).then(function () { return clickKey("period:1d"); });
        if (p === "macro" || p === "curve") chain = chain.then(function () { return clickKey("chip:market:macro"); });
        if (p === "macro") chain = chain.then(function () { return select(cfg.row || "macro:US:DGS10"); });
        if (p === "curve") chain = chain.then(function () { clickTool("curve"); return M.settle(); });
        if (p === "watch" || p === "calendar" || p === "news" || p === "alerts") chain = chain.then(function () {
          var nb = document.querySelector('#mktNav [data-page="' + p + '"]');
          if (!nb) throw new Error("no nav button: " + p);
          nb.click();
          return M.settle();
        });
        if (p === "settings") chain = chain.then(function () { clickTool("settings"); return M.settle(); });
        if (p === "diagnostics") chain = chain.then(function () { clickTool("settings"); return M.settle(); }).then(function () { return clickKey("set-diag"); });
        if (p === "search") chain = chain.then(function () { clickTool("search"); return M.settle(); });
        if (p === "menu") chain = chain.then(function () { clickTool("listmenu"); return M.settle(); });
        if (p === "watchManage") chain = chain.then(function () {   // 自选页批量管理模式：列表头工具组最宽的状态
          var wnb = document.querySelector('#mktNav [data-page="watch"]');
          if (!wnb) throw new Error("no nav button: watch");
          wnb.click();
          return M.settle();
        }).then(function () { clickTool("listmenu"); return M.settle(); }).then(function () {
          var key = document.documentElement.lang.indexOf("en") === 0 ? "menu:Manage" : "menu:管理";   // 菜单项在浮层里，不在 #mktContent 下
          var it = document.querySelector('#mktOverlay [data-pkey="' + key + '"]');
          if (!it) throw new Error("no menu item " + key);
          it.click();
          return M.settle();
        });
        if (p === "watchManageGroup") chain = chain.then(function () {   // 选中自定义分组的批量管理态：按钮最多（多出改名／删除分组）
          var gnb = document.querySelector('#mktNav [data-page="watch"]');
          if (!gnb) throw new Error("no nav button: watch");
          gnb.click();
          return M.settle();
        }).then(function () { return clickKey("chip:watch:metals"); }).then(function () { clickTool("listmenu"); return M.settle(); }).then(function () {
          var gkey = document.documentElement.lang.indexOf("en") === 0 ? "menu:Manage" : "menu:管理";
          var git = document.querySelector('#mktOverlay [data-pkey="' + gkey + '"]');
          if (!git) throw new Error("no menu item " + gkey);
          git.click();
          return M.settle();
        });
        if (p === "alertForm") chain = chain.then(function () {
          var nb = document.querySelector('#mktNav [data-page="alerts"]');
          if (!nb) throw new Error("no nav button: alerts");
          nb.click();
          return M.settle();
        }).then(function () { clickTool("alert-new"); return M.settle(); });
        if (cfg.mode === "off") chain = chain.then(function () { return new Promise(function (r) { setTimeout(r, 1300); }); });   // 关闭态：多等一会儿看还有没有取数
        var injectStyle = function (css) {   // 量尺自证用：往页面里塞一条样式
          var st = document.createElement("style");
          st.textContent = css;
          document.head.appendChild(st);
        };
        if (cfg.defect === "thead") injectStyle(".table-head{height:30px !important;min-height:0 !important;padding-top:0 !important;padding-bottom:0 !important}");   // 列头写回固定高度：字号放大时压到第一行资产上
        if (cfg.defect === "flatTools") injectStyle(".pane-tools{display:contents !important}");   // 拆散工具组：后面的图标按钮会被挤到下一行落单
        if (cfg.defect === "toolsLoose") injectStyle(".pane-tools{margin-left:0 !important}");   // 工具组不靠右
        if (cfg.defect === "headNoWrap") injectStyle(".pane-head{flex-wrap:nowrap !important}");   // 列表头不换行：批量管理那一行被挤到栏外
        if (cfg.defect === "headSpill") injectStyle(".manage-row .row-manage{flex-wrap:nowrap !important}");   // 批量管理按钮不折行：整行挤出栏外
        if (cfg.defect === "theadShort") injectStyle(".table-head{min-height:0 !important;padding-top:0 !important;padding-bottom:0 !important}");   // 列头塌成一行字高
        if (cfg.defect === "wide") {   // 量尺自证用：故意让文档横向溢出
          var wide = document.createElement("div");
          wide.style.cssText = "width:5000px;height:2px";
          document.querySelector("#mktContent").appendChild(wide);
        }
        if (cfg.defect === "canvas") {   // 量尺自证用：故意把一张画布的后备存储改得和 CSS 尺寸×DPR 对不上
          var cvd = document.querySelector("#mktContent canvas");
          if (cvd) cvd.width = cvd.width + 7;
        }
        return chain.then(function () {
          return { page: M.page(), rows: document.querySelectorAll("#mktContent .rows .asset-row").length,
            back: !!M.rect('#mktContent [data-tool="back"]'),   // 窄栏详情的返回键看得见（宽栏 DOM 里有、但 display:none）
            overlay: Array.prototype.slice.call(document.querySelectorAll("#mktOverlay [data-pkey]")).slice(0, 16).map(function (e) { return e.getAttribute("data-pkey"); }) };
        });
      },
      report: function () {
        return M.settle().then(function () {
          return { measure: M.measure(), focus: M.focusInfo(), log: {
            errors: M.log.errors, consoleErrors: M.log.consoleErrors, consoleWarnings: M.log.consoleWarnings, storage: M.log.storage, externals: M.log.externals,
            longTasks: M.log.longTasks, calls: M.log.calls.length, resources: M.resourceEntries(),
            status: M.text("#mktStatus") || "", banner: M.text("#mktBanner") || "",
            callList: M.log.calls.map(function (c) { return c.name + ":" + (c.input && (c.input.section || c.input.action) || ""); }),
            boot: { toRows: M.log.firstRowsAt == null ? null : Math.round(M.log.firstRowsAt - M.tStart),
              toRowsFrame: M.log.firstRowsFrameAt == null ? null : Math.round(M.log.firstRowsFrameAt - M.tStart),
              toCanvas: M.log.firstCanvasAt == null ? null : Math.round(M.log.firstCanvasAt - M.tStart) },
          } };
        });
      },
    };
    window.addEventListener("message", function (ev) {
      var m = ev.data;
      if (!m || !m.mkt || !m.cmd) return;
      Promise.resolve().then(function () {
        var fn = HANDLERS[m.cmd];
        if (!fn) throw new Error("unknown cmd: " + m.cmd);
        return fn(m.args || {});
      }).then(function (result) { ev.source.postMessage({ mkt: 1, id: m.id, ok: true, result: result }, "*"); },
        function (e) { ev.source.postMessage({ mkt: 1, id: m.id, ok: false, error: String((e && e.message) || e) }, "*"); });
    });
    M.settle().then(function () { if (window.parent !== window) window.parent.postMessage({ mkt: 1, hello: 1 }, "*"); });
    // 顶格跑法（不经 iframe 与消息协议）：测试进程直接调 __cellRun(cfg)，返回与矩阵协议同样形状的一格报告
    window.__cellRun = function (cfg) {
      return Promise.resolve().then(function () { return HANDLERS.prepare(cfg || {}); }).then(function (res) {
        return HANDLERS.report().then(function (rep) { return Object.assign({ measure: rep.measure, focus: rep.focus, log: rep.log }, res || {}); });
      });
    };
  })();
}

function buildMatrixPage(opts) {
  const base = { theme: "dark", locale: "zh-CN", font: 14, width: 1280, height: 800 };
  const inner = buildPage(Object.assign({}, opts, base, { agent: true }));
  const marker = JSON.stringify(JSON.stringify(hostContextOf(base)));
  const at = inner.indexOf(marker);
  if (at < 0 || inner.indexOf(marker, at + 1) >= 0) throw new Error("host context marker not unique in the built page");
  const templ = inner.slice(0, at) + "__MKT_HOST_CONTEXT__" + inner.slice(at + marker.length);
  const ctl = "var __CTX_OF__ = (" + hostContextFactory.toString() + ")(" + JSON.stringify(HOST_TOKENS) + ");\n" +
    "var __VIEW_PAGE__ = " + JSON.stringify(templ).replace(/<\//g, "<\\/") + ";\n" +
    "(" + matrixController.toString() + ")();";
  return "<!doctype html>\n<html>\n<head>\n<meta charset=\"utf-8\" />\n<title>market view matrix</title>\n<style>\n" +
    "html,body{margin:0;height:100%;background:#2c2c2e;overflow:hidden;font:12px/1.4 " + FONT_SANS + ";color:#e8e8e8}\n" +
    "#host{position:absolute;left:0;right:0;top:0;bottom:28px;display:flex;align-items:flex-start;justify-content:center;overflow:hidden}\n" +
    "#frame{border:0;background:#000;flex:none;transform-origin:top center}\n" +
    "#bar{position:absolute;left:0;right:0;bottom:0;height:28px;background:#000c;color:#ddd;font-size:12px;display:flex;gap:14px;align-items:center;padding:0 10px;white-space:nowrap;overflow:hidden}\n" +
    "</style>\n</head>\n<body>\n<div id=\"host\"><iframe id=\"frame\" title=\"market view\"></iframe></div>\n<div id=\"bar\"></div>\n" +
    "<script>\n" + ctl + "\n</script>\n</body>\n</html>\n";
}

module.exports = { scene, hostContextOf, buildPage, buildMatrixPage, HOST_TOKENS, VIEW_FILE };

if (require.main === module) {
  const out = process.argv[2], kind = process.argv[3] || "controller";
  if (!out) {
    process.stderr.write("usage: node market-view-page.cjs <out.html> [controller|page]\n");
    process.exit(2);
  }
  fs.writeFileSync(out, kind === "page" ? buildPage({}) : buildMatrixPage({}), "utf8");
  process.stdout.write("written " + out + " (" + fs.statSync(out).size + " bytes)\n");
}
