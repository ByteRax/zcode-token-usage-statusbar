"use strict";
// 市场行情中心原生视图（extension-view-market.js）离线回归：假 DOM + 假 window.zcode 驱动页面里的真实脚本。
// 规格 specs/market-ui.md；门禁映射 G12（六页状态与操作）/ G13（不可信文本渲染、零假按钮）。
// 页面动态数据一律 createElement + textContent（不用 innerHTML），本套件按真实 DOM 语义断言。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { loadMarketView } = require("./helpers/market-view-harness.cjs");

const SRC = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "extension-view-market.js");
const T0 = 1764800000000;
const MIN = 60 * 1000;

/* ---------- 投影构造（形状与 specs/market-ui.md §8 对齐；数据是测试夹具，不是生产行情） ---------- */
const quote = (price, pct) => ({ price, change: +(price * pct / 100).toFixed(4), changePercent: pct,
  open: price * 0.99, high: price * 1.01, low: price * 0.98, previousClose: price * (1 - pct / 100),
  volume: null, currency: "USD", quoteUnit: "USD/oz" });
const asset = (id, name, symbol, price, pct) => ({ instrumentId: id, name, symbol, quote: quote(price, pct),
  quality: { status: "ok", freshness: "live" }, source: { providerId: "sina", fallbackFrom: [] }, error: null });
const proj = (section, data, extra) => Object.assign({
  section, generation: 1, at: T0, locale: "zh-CN",
  module: { enabled: true, state: "active" },
  sources: { approved: 1, total: 4, blocked: ["tencent", "eastmoney", "jin10"] },
  prefs: { colorMode: "cn" }, data, error: null,
}, extra || {});

const overviewData = () => ({
  assets: [asset("commodity:spot:XAUUSD", "现货黄金", "XAUUSD", 2391.5, 0.42),
           asset("fx:USD:JPY", "美元/日元", "USDJPY", 151.2, -0.31)],
  chart: { instrumentId: "commodity:spot:XAUUSD", name: "现货黄金", range: "1h",
    points: Array.from({ length: 8 }, (_, i) => ({ timestamp: T0 + i * MIN, price: 2390 + i })),
    quality: { status: "ok", freshness: "live" }, source: { providerId: "sina" } },
  events: [{ id: "e1", sourceId: "jin10", scheduledAt: T0 + 3600 * 1000, timezone: "UTC+8", title: "美国非农就业人口",
    importance: 4, actual: null, forecast: "180K", previous: "175K", unit: null, status: "scheduled", updatedAt: T0 }],
  news: [],
});
const ranges = (unsupported4h) => ([
  { range: "1h", supported: true },
  { range: "4h", supported: !unsupported4h, reason: unsupported4h ? "no m5 depth" : undefined },
  { range: "1d", supported: true },
]);
const quotesData = (points, rangesList) => ({
  instrument: { instrumentId: "commodity:spot:XAUUSD", name: "现货黄金", symbol: "XAUUSD" },
  quote: quote(2391.5, 0.42),
  ranges: rangesList || ranges(false),
  intraday: points === null ? null : { range: "1h", points, quality: { status: "ok", freshness: "live" }, source: { providerId: "sina" } },
  quality: { status: "ok", freshness: "live" },
});
const settingsData = () => ({
  values: { market_enabled: false, market_chip_mode: "fixed", market_chip_instrument: "commodity:spot:XAUUSD",
    market_color_mode: "cn", market_refresh_base_seconds: 30 },   // values 不带 market_providers：真实挂载层只经 providers 给逐源状态
  credential: { hasKey: false },
  providers: [{ id: "sina", enabled: true, admission: "BLOCKED" }, { id: "jin10", enabled: false, admission: "BLOCKED" }],
});
const diagData = () => ({
  health: { generation: 1, role: "owner", uptimeMs: 1000,
    providers: [{ id: "sina", admission: "BLOCKED", enabled: false, circuit: { state: "closed", openUntil: null }, budget: { used: 0, limit: 3000, day: "2026-12-04" } }],
    counters: { queries: 0, upstreamRequests: 0, cacheHits: 0, failures: 0, inflight: 0, queued: 0 },
    latency: { p50Ms: null, p95Ms: null }, updatedAt: T0 },
  notes: ["跟随宿主网络设置（D13）"],
});

// 各分节的兜底投影：切到某节就回该节的合法形状，未提及的分节给空数据
function allSectionTools(overrides) {
  const ov = overrides || {};
  return {
    market_snapshot: (input) => {
      if (ov[input.section]) return ov[input.section](input);
      if (input.section === "overview") return proj("overview", overviewData());
      if (input.section === "settings") return proj("settings", settingsData());
      if (input.section === "diagnostics") return proj("diagnostics", diagData());
      if (input.section === "quotes") return proj("quotes", quotesData(gapPoints()));
      if (input.section === "watchlist") return proj("watchlist", { items: [], catalog: [], limits: { max: 50, highFreq: 12 } });
      if (input.section === "calendar") return proj("calendar", { range: "today", events: [] });
      if (input.section === "news") return proj("news", { items: [], cursor: null, hasMore: false });
      return proj(input.section, null);
    },
  };
}
function gapPoints() {
  const pts = [];
  for (let k = 0; k <= 4; k++) pts.push({ timestamp: T0 + k * MIN, price: 2390 + k });   // 常规 60s 间隔
  for (let k = 13; k <= 15; k++) pts.push({ timestamp: T0 + k * MIN, price: 2390 + k });  // 9 个常规间隔的缺口
  return pts;
}
// 在渲染树里找 .mkt-set-k 文案对应的设置行（文案在左、控件在右：向上找到 .mkt-set-row 整行）
function findRow(root, title) {
  let hit = root.all("div").find((d) => d.className === "mkt-set-k" && d.textContent === title);
  while (hit && hit.className !== "mkt-set-row") hit = hit.parentElement;
  return hit || null;
}
function findBtn(root, label) { return root.all("button").find((b) => b.textContent === label); }

/* ---------- [MC-VIEW-01] 启动：请求总览并渲染资产卡 ---------- */
test("[MC-VIEW-01] boot requests overview and renders asset cards from the snapshot", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", allSectionTools());
  await v.flush();
  const first = v.callsOf("market_snapshot")[0];
  assert.deepEqual(first.input, { section: "overview", params: {} }, "启动只发一次总览快照");
  const txt = v.htmlText();
  assert.ok(txt.includes("现货黄金") && txt.includes("XAUUSD"), "资产卡：名称与代码");
  assert.ok(txt.includes("+0.42%") && txt.includes("-0.31%"), "涨跌幅按 changePercent 原样格式化");
  assert.ok(txt.includes("美国非农就业人口"), "右栏：日历事件");
  assert.ok(v.callsOf("market_action").length === 0, "启动不触发任何写动作");
});

/* ---------- [MC-VIEW-02] 空态不画假图 ---------- */
test("[MC-VIEW-02] empty overview shows explicit empty states and draws no fake chart", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    overview: () => proj("overview", { assets: [], chart: null, events: [], news: [] }),
  }));
  await v.flush();
  const txt = v.htmlText();
  assert.ok(txt.includes("暂无可用数据"), "无资产 → 明确空态");
  assert.ok(txt.includes("暂无分时数据"), "无 chart → 图表空态");
  assert.equal(v.content().all("canvas").length, 0, "没有数据就不创建画布，更不画点");
});

/* ---------- [MC-VIEW-03] 模块关闭：启用入口 + 不自动触发写动作 ---------- */
test("[MC-VIEW-03] module-off state shows the enable entry and auto-fires no write action", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    overview: () => proj("overview", null, { module: { enabled: false, state: "disabled" }, data: null }),
  }));
  await v.flush();
  const txt = v.htmlText();
  assert.ok(txt.includes("行情模块未启用"), "状态与文案：模块关闭");
  assert.ok(txt.includes("启用行情模块"), "启用入口存在");
  assert.ok(txt.includes("启用后才会联网查询行情"), "写明启用代表联网");
  assert.ok(!txt.includes("目前没有已准入的数据源"), "夹具里有已准入源（approved=1）：关闭屏不得声称没有已准入的数据源");
  // approved=0 时才写这一句（如实呈现现状）
  const v0 = loadMarketView("extension-view-market.js", allSectionTools({
    overview: () => proj("overview", null, { module: { enabled: false, state: "disabled" }, data: null,
      sources: { approved: 0, total: 4, blocked: ["sina", "tencent", "eastmoney", "jin10"] } }),
  }));
  await v0.flush();
  assert.ok(v0.htmlText().includes("目前没有已准入的数据源"), "没有已准入源时写明这个现状");
  assert.ok(v.calls().every((c) => c.name === "market_snapshot"), "除快照外零调用（零假动作）");
});

/* ---------- [MC-VIEW-04] 不可信文本只按文字渲染 ---------- */
test("[MC-VIEW-04] hostile markup in news titles renders as text, never as elements", { timeout: 10000 }, async () => {
  const evil = [
    { id: "n1", providerId: "eastmoney", publishedAt: T0, title: '<img src=x onerror="alert(1)">标题A', summary: "", url: "", importance: null, tags: [] },
    { id: "n2", providerId: "eastmoney", publishedAt: T0, title: "<script>alert(2)</script>标题B", summary: "", url: "", importance: null, tags: [] },
  ];
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    news: () => proj("news", { items: evil, cursor: null, hasMore: false }),
  }));
  await v.flush();
  v.tabs[4].click();          // 切到快讯
  await v.flush();
  assert.ok(!v.doc.createdTags.includes("img"), "没有创建 <img> 元素");
  assert.ok(!v.doc.createdTags.includes("script"), "没有创建 <script> 元素");
  const txt = v.htmlText();
  assert.ok(txt.includes('<img src=x onerror="alert(1)">标题A'), "标题 A 按纯文本完整出现");
  assert.ok(txt.includes("<script>alert(2)</script>标题B"), "标题 B 按纯文本完整出现");
});

/* ---------- [MC-VIEW-05] 链接策略 ---------- */
test("[MC-VIEW-05] link policy: https whitelist becomes a link, everything else is plain text", { timeout: 10000 }, async () => {
  const items = [
    { id: "a", providerId: "eastmoney", publishedAt: T0, title: "http 链接", summary: "", url: "http://finance.eastmoney.com/x.html", importance: null, tags: [] },
    { id: "b", providerId: "eastmoney", publishedAt: T0, title: "js 链接", summary: "", url: "javascript:alert(1)", importance: null, tags: [] },
    { id: "c", providerId: "eastmoney", publishedAt: T0, title: "陌生主机", summary: "", url: "https://evil.example.com/x", importance: null, tags: [] },
    { id: "d", providerId: "eastmoney", publishedAt: T0, title: "白名单", summary: "", url: "https://www.eastmoney.com/y.html", importance: null, tags: [] },
  ];
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    news: () => proj("news", { items, cursor: null, hasMore: false }),
  }));
  await v.flush();
  v.tabs[4].click();
  await v.flush();
  const links = v.content().all("a");
  assert.equal(links.length, 1, "只有白名单 https 生成可点链接");
  assert.equal(links[0].getAttribute("href"), "https://www.eastmoney.com/y.html");
  assert.equal(links[0].getAttribute("rel"), "noopener noreferrer");
  assert.equal(links[0].getAttribute("target"), "_blank");
  const txt = v.htmlText();
  assert.ok(txt.includes("https://evil.example.com/x"), "非白名单主机按纯文本展示 URL");
  assert.ok(txt.includes("javascript:alert(1)"), "javascript: 按纯文本展示");
  assert.ok(txt.includes("http://finance.eastmoney.com/x.html"), "http: 按纯文本展示");
});

/* ---------- [MC-VIEW-06] 图表：只画真实点、缺口断线、无数据空态 ---------- */
test("[MC-VIEW-06] chart draws only real points, breaks the line at gaps, empty state without data", { timeout: 10000 }, async () => {
  let points = gapPoints();   // 5 点 + 缺口 + 3 点 = 2 段，lineTo = (5-1)+(3-1) = 6
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    quotes: () => proj("quotes", quotesData(points)),
  }));
  await v.flush();
  v.tabs[2].click();          // 切到行情
  await v.flush();
  let canvases = v.content().all("canvas");
  assert.equal(canvases.length, 1, "有真实数据才创建画布");
  // 价格线只看首个 stroke 之前的路径；昨收基准虚线（2026-12-07 起，报价带 previousClose 就画）是其后的另一段路径
  const allOps = canvases[0].ctxOps;
  const firstStroke = allOps.findIndex((o) => o[0] === "stroke");
  const ops = allOps.slice(0, firstStroke).filter((o) => o[0] === "moveTo" || o[0] === "lineTo");
  const moveTos = ops.filter((o) => o[0] === "moveTo").length;
  const lineTos = ops.filter((o) => o[0] === "lineTo").length;
  assert.equal(moveTos, 2, "缺口处断线：两段各一个 moveTo");
  assert.equal(lineTos, 6, "只画真实点：8 个点恰有 6 条连线");
  assert.equal(allOps.filter((o) => o[0] === "stroke").length, 2, "价格线 + 昨收基准虚线共两段路径");
  points = [];
  await v.fireResource();
  await v.flush();
  canvases = v.content().all("canvas");
  assert.equal(canvases.length, 0, "数据清空后不画图");
  assert.ok(v.htmlText().includes("暂无分时数据"), "空态文案");
});

/* ---------- [MC-VIEW-07] 周期 Tab 能力不可用 → 禁用并写原因 ---------- */
test("[MC-VIEW-07] unsupported range tab is disabled with a reason", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    quotes: () => proj("quotes", quotesData(gapPoints(), ranges(true))),
  }));
  await v.flush();
  v.tabs[2].click();
  await v.flush();
  const four = findBtn(v.content(), "4h");
  assert.ok(four, "4h Tab 存在");
  assert.equal(four.disabled, true, "不支持 → 原生禁用");
  assert.ok((four.title || "").includes("当前数据源不支持该周期"), "title 写明原因");
  assert.ok(four.getAttribute("aria-describedby"), "aria-describedby 指向原因锚点");
  const one = findBtn(v.content(), "1h");
  assert.ok(one && one.disabled === false && typeof one.onclick === "function", "支持的周期仍可用");
});

/* ---------- [MC-VIEW-08] 涨跌色按符号与颜色模式，健康色不交换 ---------- */
test("[MC-VIEW-08] rise/fall classes follow changePercent sign; intl mode swaps only rise/fall", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", allSectionTools(), {});
  await v.flush();
  const up = v.content().all("div").find((d) => d.className.includes("acard-c") && d.textContent === "+0.42%");
  const down = v.content().all("div").find((d) => d.className.includes("acard-c") && d.textContent === "-0.31%");
  assert.ok(up && up.className.includes("mkt-up"), "涨 → mkt-up");
  assert.ok(down && down.className.includes("mkt-down"), "跌 → mkt-down");
  assert.equal(v.doc.documentElement.dataset.colormode, "cn", "默认 cn 模式");
  const v2 = loadMarketView("extension-view-market.js", allSectionTools({
    overview: () => proj("overview", overviewData(), { prefs: { colorMode: "intl" } }),
  }));
  await v2.flush();
  assert.equal(v2.doc.documentElement.dataset.colormode, "intl", "快照 prefs 切到 intl");
  const up2 = v2.content().all("div").find((d) => d.className.includes("acard-c") && d.textContent === "+0.42%");
  assert.ok(up2 && up2.className.includes("mkt-up"), "intl 下符号判定不变（红绿由 CSS 变量交换）");
  const src = fs.readFileSync(SRC, "utf8");
  const m = src.match(/html\[data-colormode="intl"\] \{([\s\S]*?)\}/);
  assert.ok(m, "intl 覆盖块存在");
  assert.ok(m[1].includes("--mkt-rise") && m[1].includes("--mkt-fall"), "intl 块只交换 rise/fall");
  assert.ok(!m[1].includes("--mkt-ok") && !m[1].includes("--mkt-warn") && !m[1].includes("--mkt-err"), "健康状态色不随涨跌模式交换");
});

/* ---------- [MC-VIEW-09] 窄屏：Tab 横向滚动、页面无横向溢出 ---------- */
test("[MC-VIEW-09] narrow layout: tabs scroll horizontally, nothing forces page overflow", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", allSectionTools());
  await v.flush();
  const src = fs.readFileSync(SRC, "utf8");
  assert.ok(/@media \(max-width: 639px\)[\s\S]*?\.mkt-tabs \{ flex-wrap: nowrap; overflow-x: auto; \}/.test(src),
    "窄屏：一级 Tab 进入横向滚动容器");
  assert.ok(/@media \(max-width: 639px\)[\s\S]*?\.mkt-cards \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/.test(src),
    "窄屏：资产卡 2 列");
  assert.ok(src.includes(".mkt-tabswrap"), "Tab 行有专门的滚动容器结构");
  // 渲染树里没有任何固定 px 宽度（canvas 的位图尺寸不是布局宽度；内联 width 只会出现在十字线上，且 hover 才写）
  const wide = v.content().all("*").filter((e) => typeof e.style.width === "string" && e.style.width.includes("px"));
  assert.equal(wide.length, 0, "内容区无固定 px 宽度元素（minmax(0,1fr) 流式布局）");
  assert.ok(src.includes("minmax(0, 1.75fr) minmax(290px, 1fr)"), "宽屏主内容列 = 1.75fr / minmax(290px,1fr)");
});

/* ---------- [MC-VIEW-10] 键盘：方向键切 Tab，禁用控件有原因 ---------- */
test("[MC-VIEW-10] arrow keys move between tabs; disabled controls always carry a reason", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    quotes: () => proj("quotes", quotesData(gapPoints(), ranges(true))),
  }));
  await v.flush();
  v.tabs[1].focus();
  v.tabs[1].fire("keydown", { key: "ArrowRight", preventDefault() {} });
  await v.flush();
  assert.ok(v.tabs[2].className.includes("on"), "ArrowRight：自选 → 行情");
  assert.equal(v.tabs[2].getAttribute("aria-selected"), "true", "aria-selected 跟随");
  assert.ok(v.tabs[1].getAttribute("aria-selected") === "false" && v.tabs[1].tabIndex === -1, "roving tabindex");
  // 禁用控件原因：行情页 4h 周期（趁内容区还在行情页时查）
  const four = findBtn(v.content(), "4h");
  assert.ok(four && four.disabled === true && (four.title || "").length > 4 && four.getAttribute("aria-describedby"),
    "禁用控件带 title + aria-describedby 原因");
  v.tabs[2].fire("keydown", { key: "End", preventDefault() {} });
  assert.ok(v.tabs[4].className.includes("on"), "End 跳到最后一个 Tab");
});

/* ---------- [MC-VIEW-11] 资源更新通知单飞 ---------- */
test("[MC-VIEW-11] multiple resource notifications collapse into one refetch (single flight)", { timeout: 10000 }, async () => {
  const resolvers = [];
  const v = loadMarketView("extension-view-market.js", {
    market_snapshot: () => new Promise((res) => { resolvers.push(res); }),
  });
  await v.flush();
  assert.equal(v.callsOf("market_snapshot").length, 1, "启动发出第一份快照（还在途）");
  v.fireResource();
  v.fireResource();
  v.fireResource();
  await v.flush();
  assert.equal(v.callsOf("market_snapshot").length, 1, "在途期间的三次通知全部合并");
  const snap = proj("overview", overviewData());
  resolvers.forEach((r) => r(snap));
  await v.flush(); await v.flush();
  assert.equal(v.callsOf("market_snapshot").length, 2, "读完后只补一次重拉");
});

/* ---------- [MC-VIEW-12] 设置页动作参数与确认门 ---------- */
test("[MC-VIEW-12] settings actions carry correct params; reset/cache keep-good require confirmation", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", allSectionTools());
  await v.flush();
  v.get("mktSettings").click();   // 打开设置页（次级）
  await v.flush();
  const before = v.callsOf("market_action").length;
  assert.ok(before === 0, "打开设置页不触发写动作");
  // 总开关
  findBtn(findRow(v.content(), "总开关（启用即联网）"), "OFF").click();
  await v.flush();
  assert.deepEqual(v.callsOf("market_action").pop().input, { action: "settings.update", values: { market_enabled: true } },
    "总开关 → settings.update");
  // 涨跌色
  findBtn(findRow(v.content(), "涨跌色"), "绿涨红跌（国际）").click();
  await v.flush();
  assert.deepEqual(v.callsOf("market_action").pop().input, { action: "settings.update", values: { market_color_mode: "intl" } },
    "涨跌色 → settings.update");
  // 恢复默认：未勾选确认时禁用
  const resetRow = findRow(v.content(), "恢复默认设置");
  const resetBtn = findBtn(resetRow, "恢复默认设置");
  assert.equal(resetBtn.disabled, true, "未确认 → 禁用");
  assert.ok((resetBtn.title || "").includes("确认"), "禁用原因写明需要确认");
  const chk = resetRow.all("input")[0];
  chk.checked = true;
  chk.fire("change");
  await v.flush();
  const resetBtn2 = findBtn(findRow(v.content(), "恢复默认设置"), "恢复默认设置");
  assert.equal(resetBtn2.disabled, false, "勾选确认后可用");
  resetBtn2.click();
  await v.flush();
  assert.deepEqual(v.callsOf("market_action").pop().input, { action: "settings.reset", confirm: true },
    "恢复默认 → settings.reset + confirm");
  // 清除缓存：默认只清 L2（不带 confirm）；勾选后带 confirm
  const cacheRow = findRow(v.content(), "清除缓存");
  findBtn(cacheRow, "清除缓存").click();
  await v.flush();
  assert.deepEqual(v.callsOf("market_action").pop().input, { action: "cache.clear" }, "默认清除缓存不带 confirm");
  const cchk = findRow(v.content(), "清除缓存").all("input")[0];
  cchk.checked = true;
  cchk.fire("change");
  await v.flush();
  findBtn(findRow(v.content(), "清除缓存"), "清除缓存").click();
  await v.flush();
  assert.deepEqual(v.callsOf("market_action").pop().input, { action: "cache.clear", confirm: true },
    "勾选「同时清除保底数据」→ confirm: true");
  // 数据源：BLOCKED 的开关禁用并写原因
  const provBtn = v.content().all("button").find((b) => b.textContent.includes("新浪财经"));
  assert.ok(provBtn && provBtn.disabled === true && (provBtn.title || "").includes("未通过准入审核"),
    "BLOCKED 源开关禁用并写明原因");
});

/* ---------- [MC-VIEW-13] 诊断页零样本显示未知 ---------- */
test("[MC-VIEW-13] diagnostics reports zero-sample latency as unknown, never as 0", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", allSectionTools());
  await v.flush();
  v.get("mktDiag").click();
  await v.flush();
  const txt = v.htmlText();
  assert.equal((txt.match(/未知（暂无样本）/g) || []).length, 2, "P50/P95 零样本 → 未知（暂无样本）");
  assert.ok(!txt.includes("P50 0ms") && !txt.includes("P95 0ms"), "不得冒充 0ms");
  assert.ok(txt.includes("BLOCKED（未准入）"), "数据源准入状态如实显示");
  assert.ok(txt.includes("跟随宿主网络设置（D13）"), "备注透传");
  const probe = v.content().all("button").find((b) => b.textContent === "测试报价");
  assert.ok(probe && probe.disabled === true && (probe.title || "").includes("未准入"), "BLOCKED 源的探测按钮禁用并写原因");
});

/* ---------- [MC-VIEW-14] 各状态文案可辨 ---------- */
test("[MC-VIEW-14] each degraded state has a distinct, honest message", { timeout: 10000 }, async () => {
  const cases = [
    ["unconfigured", { error: { code: "unconfigured" } }, "数据源未配置凭据"],
    ["quota", { error: { code: "quota" } }, "数据源额度不足"],
    ["unsupported", { error: { code: "unsupported" } }, "该能力当前数据源不支持"],
  ];
  for (const [name, err, expect] of cases) {
    const v = loadMarketView("extension-view-market.js", allSectionTools({
      overview: () => proj("overview", null, { data: null, error: err.error }),
    }));
    await v.flush();
    assert.ok(v.htmlText().includes(expect), name + " → " + expect);
  }
  // 引擎文件加载失败：冻结表里也是 unsupported，但文案不能说成「数据源不支持」
  const vL = loadMarketView("extension-view-market.js", allSectionTools({
    overview: () => proj("overview", null, { data: null, error: { code: "unsupported", message: "load_failed" } }),
  }));
  await vL.flush();
  assert.ok(vL.htmlText().includes("行情引擎加载失败"), "load_failed → 引擎加载失败文案");
  assert.ok(!vL.htmlText().includes("该能力当前数据源不支持"), "load_failed 不显示成数据源不支持");
  const vLEn = loadMarketView("extension-view-market.js", allSectionTools({
    overview: () => proj("overview", null, { data: null, error: { code: "unsupported", message: "load_failed" }, locale: "en-US" }),
  }), { locale: "en-US" });
  await vLEn.flush();
  assert.ok(vLEn.htmlText().includes("Market engine failed to load"), "load_failed → 英文文案");
  assert.ok(!vLEn.htmlText().includes("Not supported by current sources"), "英文下同样不说成数据源不支持");
  // 离线保底：成功形状 + freshness=stale → 徽标「已过期」，内容仍是保底数据
  const v2 = loadMarketView("extension-view-market.js", allSectionTools({
    overview: () => proj("overview", Object.assign(overviewData(), { quality: { status: "partial", freshness: "stale" } })),
  }));
  await v2.flush();
  assert.ok(v2.status().text().includes("已过期"), "离线保底 → 徽标已过期");
  assert.ok(v2.htmlText().includes("现货黄金"), "保底数据照常展示");
  // 无已准入源：模块开启但 approved=0 → 显著横幅
  const v3 = loadMarketView("extension-view-market.js", allSectionTools({
    overview: () => proj("overview", { assets: [], chart: null, events: [], news: [] }, { sources: { approved: 0, total: 4, blocked: ["sina", "tencent", "eastmoney", "jin10"] } }),
  }));
  await v3.flush();
  assert.ok(v3.htmlText().includes("目前没有已准入的数据源，不会向任何行情接口发请求"), "无已准入源 → 横幅原文");
  assert.ok(v3.status().text().includes("无已准入数据源"), "状态徽标同步");
  assert.ok(v3.htmlText().includes("登记表里的数据源都未通过准入审核"), "无已准入源横幅的说明照实写原因，不再点名各源的状态");
});

/* ---------- [MC-VIEW-15] 凭据「保存」跟着输入走 ---------- */
test("[MC-VIEW-15] credential save follows the input length: disabled with a reason until 8 chars, enabled in range, submits once", { timeout: 10000 }, async () => {
  // 真机缺陷回归：保存按钮只在渲染时按草稿判一次、输入时不重判 → 永远停在初始禁用态，Token 根本存不了
  const v = loadMarketView("extension-view-market.js", allSectionTools());
  await v.flush();
  v.get("mktSettings").click();
  await v.flush();
  const row = findRow(v.content(), "金十 Token（存在插件自己的私密文件里）");
  assert.ok(row, "凭据设置行存在");
  const pw = row.all("input")[0];
  const save = findBtn(row, "保存");
  assert.strictEqual(save.disabled, true, "空草稿：禁用");
  assert.ok(String(save.title).includes("8–256"), "禁用带原因：" + save.title);
  assert.ok(save.getAttribute("aria-describedby"), "禁用原因可被辅助技术读到");
  pw.value = "abcdefg"; pw.fire("input");
  assert.strictEqual(save.disabled, true, "7 个字符仍禁用");
  pw.value = "abcdef12"; pw.fire("input");
  assert.strictEqual(save.disabled, false, "8 个字符可点");
  pw.value = "x".repeat(257); pw.fire("input");
  assert.strictEqual(save.disabled, true, "257 个字符禁用");
  pw.value = "tok-12345678"; pw.fire("input");
  assert.strictEqual(save.disabled, false);
  const before = v.callsOf("market_action").length;
  save.click();
  await v.flush();
  assert.strictEqual(v.callsOf("market_action").length, before + 1, "只提交一次");
  assert.deepEqual(v.callsOf("market_action").pop().input, { action: "credential.set", token: "tok-12345678" });
  assert.strictEqual(pw.value, "", "提交后输入框清空");
  assert.strictEqual(save.disabled, true, "提交后回到禁用态");
});

/* ---------- [MC-VIEW-16] 自选目录搜索跟着输入过滤 ---------- */
test("[MC-VIEW-16] watchlist catalog search filters rows as you type (name or symbol, case-insensitive) and Add submits the right instrument", { timeout: 10000 }, async () => {
  // 真机缺陷回归：搜索框没绑 input 处理，过滤条件永远是初始的空串——敲什么列表都不变（假控件）
  const catalog = [
    { instrumentId: "commodity:spot:XAUUSD", name: "现货黄金", symbol: "XAUUSD" },
    { instrumentId: "futures:NYMEX:CL:continuous", name: "WTI原油连续", symbol: "CL" },
    { instrumentId: "futures:ICE:BRN:continuous", name: "布伦特原油连续", symbol: "BRN" },
  ];
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    watchlist: () => proj("watchlist", { items: [], catalog, limits: { max: 50, highFreq: 12 } }),
  }));
  await v.flush();
  v.tabs[1].click();   // 自选
  await v.flush();
  const addCount = () => v.content().all("button").filter((b) => b.textContent === "添加").length;
  const box = () => v.content().all("input").find((i) => i.getAttribute("aria-label") === "搜索本地资产目录…");
  assert.strictEqual(addCount(), 3, "无关键字：全部列出");
  box().value = "原油"; box().fire("input");
  await v.flush();
  assert.strictEqual(addCount(), 2, "「原油」命中两条");
  assert.ok(!v.htmlText().includes("现货黄金"), "不匹配的行不渲染");
  assert.strictEqual(box().value, "原油", "重渲染后输入框保留已输入内容");
  box().value = "xau"; box().fire("input");
  await v.flush();
  assert.strictEqual(addCount(), 1, "按代码匹配，大小写不敏感");
  findBtn(v.content(), "添加").click();
  await v.flush();
  assert.deepEqual(v.callsOf("market_action").pop().input, { action: "watch.add", instrumentId: "commodity:spot:XAUUSD" });
  box().value = ""; box().fire("input");
  await v.flush();
  assert.strictEqual(addCount(), 3, "清空后恢复全部");
});

/* ---------- [MC-VIEW-17] 自选分组：徽标是纯文本，改动提交 watch.group ---------- */
// 去空白在挂载层做（MC-EXT-06d）；视图层只截 32 字符
test("[MC-VIEW-17] watchlist group renders as a text pill and edits submit watch.group with the instrumentId (capped at 32, empty clears)", { timeout: 10000 }, async () => {
  const XAU = "commodity:spot:XAUUSD";
  const items = [{ instrumentId: XAU, name: "现货黄金", symbol: "XAUUSD", group: "<贵金属>" }];
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    watchlist: () => proj("watchlist", { items, catalog: [], limits: { max: 50, highFreq: 12 } }),
  }));
  await v.flush();
  v.tabs[1].click();   // 自选
  await v.flush();
  const pill = v.content().all("span").find((s) => s.className === "mini-pill");
  assert.strictEqual(pill && pill.textContent, "<贵金属>", "分组以纯文本徽标显示，尖括号原样");
  const groupInput = () => v.content().all("input").find((i) => i.getAttribute("aria-label") === "分组（可选）");
  assert.strictEqual(groupInput().value, "<贵金属>", "输入框带出当前分组");
  const lastGroupAction = () => {
    const call = v.callsOf("market_action").pop();
    assert.strictEqual(call.input.action, "watch.group");
    return call.input;
  };
  // 每次提交后页面重拉自选，输入框按投影回填；夹具投影不变，所以每一步都重新取元素、重新填
  groupInput().value = "  能源  "; groupInput().fire("change");
  await v.flush();
  const a1 = lastGroupAction();
  assert.strictEqual(a1.instrumentId, XAU);
  assert.strictEqual(a1.group, "  能源  ", "提交输入框内容（去空白留给挂载层）");
  groupInput().value = "x".repeat(40); groupInput().fire("change");
  await v.flush();
  assert.strictEqual(lastGroupAction().group, "x".repeat(32), "超过 32 字符截断");
  groupInput().value = ""; groupInput().fire("change");
  await v.flush();
  assert.strictEqual(lastGroupAction().group, "", "清空即清除分组");
});

/* ---------- [MC-VIEW-18] AI 草稿先确认 ---------- */
// 宿主的 startDraft 会替换输入框里尚未发送的内容（分册 §3.7 真机结论），而页面读不到输入框：
// 首次点击不带 confirm；只有用户点「仍然新建草稿」那一次才带 confirm:true。
test("[MC-VIEW-18] AI draft asks first: the first click sends draft.create without confirm, only 'create anyway' sends confirm:true, copy goes to the clipboard", { timeout: 10000 }, async () => {
  const newsItem = { id: "n1", providerId: "jin10", publishedAt: T0, title: "美联储会议纪要发布", importance: 3 };
  const DRAFT = "【行情解读请求】\n…草稿文本…";
  const writes = [];
  const actions = [];
  const tools = allSectionTools({ news: () => proj("news", { items: [newsItem], cursor: null, hasMore: false }) });
  tools.market_action = (input) => {
    actions.push(JSON.parse(JSON.stringify(input)));
    if (input.action !== "draft.create") return { ok: false, error: { code: "invalid-input" } };
    return input.confirm === true
      ? { ok: true, data: { created: true, length: DRAFT.length } }
      : { ok: false, error: { code: "confirm_required" }, copyText: DRAFT };
  };
  const v = loadMarketView("extension-view-market.js", tools, {
    navigator: { clipboard: { writeText: (text) => { writes.push(text); return Promise.resolve(); } } },
  });
  await v.flush();
  v.tabs[4].click();   // 快讯
  await v.flush();
  const confirmRow = () => v.content().all("div").find((d) => d.className === "row"
    && d.children.some((c) => c.textContent === "仍然新建草稿"));
  assert.ok(findBtn(v.content(), "AI 解读"), "快讯行有「AI 解读」按钮");
  assert.ok(!v.htmlText().includes("替换输入框"), "确认之前没有替换提示");
  findBtn(v.content(), "AI 解读").click();
  await v.flush(); await v.flush();
  assert.deepStrictEqual(actions, [{ action: "draft.create", kind: "news", id: "n1" }], "首次点击不带 confirm");
  assert.ok(v.content().all("span").some((s) => s.textContent === "新建草稿会替换输入框里尚未发送的内容"), "回执 confirm_required 后出现替换提示");
  assert.ok(findBtn(v.content(), "复制解读文本") && findBtn(v.content(), "仍然新建草稿"), "两个出口都在");
  // 「复制解读文本」：只写剪贴板、不提交第二次；确认行收起，文本仍可再复制
  findBtn(v.content(), "复制解读文本").click();
  await v.flush();
  assert.deepStrictEqual(writes, [DRAFT], "复制写入剪贴板");
  assert.strictEqual(actions.length, 1, "复制不提交第二次");
  assert.strictEqual(confirmRow(), undefined, "复制后确认行收起");
  assert.ok(findBtn(v.content(), "复制解读文本"), "文本仍可再复制");
  // 再点一次「AI 解读」→「仍然新建草稿」：只有这一次带 confirm:true；成功后提示行消失
  findBtn(v.content(), "AI 解读").click();
  await v.flush(); await v.flush();
  assert.strictEqual(actions.length, 2);
  findBtn(v.content(), "仍然新建草稿").click();
  await v.flush(); await v.flush();
  assert.deepStrictEqual(actions[2], { action: "draft.create", kind: "news", id: "n1", confirm: true }, "只有「仍然新建草稿」带 confirm:true");
  assert.strictEqual(confirmRow(), undefined, "新建成功后提示行消失");
  assert.ok(!findBtn(v.content(), "复制解读文本"), "新建成功后复制行也消失");
  assert.strictEqual(v.get("mktToast").textContent, "草稿已放入输入框，编辑后再发送");
  assert.strictEqual(writes.length, 1, "新建不走剪贴板");

  // 新建失败：文本留着，行里只剩「复制」（降级形态），不再出现「仍然新建草稿」
  const v2 = loadMarketView("extension-view-market.js", Object.assign({}, tools, {
    market_action: (input) => {
      if (input.action !== "draft.create") return { ok: false, error: { code: "invalid-input" } };
      return input.confirm === true
        ? { ok: false, error: { code: "host-unavailable" }, copyText: DRAFT }
        : { ok: false, error: { code: "confirm_required" }, copyText: DRAFT };
    },
  }));
  await v2.flush();
  v2.tabs[4].click();
  await v2.flush();
  findBtn(v2.content(), "AI 解读").click();
  await v2.flush(); await v2.flush();
  findBtn(v2.content(), "仍然新建草稿").click();
  await v2.flush(); await v2.flush();
  assert.ok(findBtn(v2.content(), "复制解读文本"), "新建失败后仍可复制");
  assert.ok(!findBtn(v2.content(), "仍然新建草稿"), "失败后不再重复提供新建");
  assert.strictEqual(v2.get("mktToast").textContent, "草稿创建失败，文本已备好可复制");

  // 英文界面：提示与按钮文案跟随语言（页面语言取自投影的 locale，所以夹具投影也要标 en-US）
  const toolsEn = allSectionTools({ news: () => proj("news", { items: [newsItem], cursor: null, hasMore: false }, { locale: "en-US" }) });
  toolsEn.market_action = tools.market_action;
  const v3 = loadMarketView("extension-view-market.js", toolsEn, { locale: "en-US" });
  await v3.flush();
  v3.tabs[4].click();
  await v3.flush();
  findBtn(v3.content(), "AI note").click();
  await v3.flush(); await v3.flush();
  assert.ok(findBtn(v3.content(), "Create draft anyway") && findBtn(v3.content(), "Copy draft text"), "英文按钮文案");
  assert.ok(v3.htmlText().includes("Creating the draft replaces the unsent text in the composer"), "英文替换提示");
});

/* ---------- [MC-VIEW-19] AI 草稿确认行的边界 ---------- */
// 复审 r7 的三条：「仍然新建草稿」双击只提交一次，在途状态记在页面状态里（重渲染后的新按钮也置灰）；
// 待确认的快讯被本地过滤掉时提示行隐藏；确认在途时为另一条快讯发起了新的确认，旧回执不抹掉新的提示行。
test("[MC-VIEW-19] draft confirm edges: double click submits once (disabled across re-render), filtering the pending item hides the row, an in-flight receipt keeps a newer confirm row", { timeout: 10000 }, async () => {
  const n1 = { id: "n1", providerId: "jin10", publishedAt: T0, title: "美联储会议纪要发布", importance: 3 };
  const n2 = { id: "n2", providerId: "jin10", publishedAt: T0 + 1000, title: "欧洲央行利率决议", importance: 2 };
  const D1 = "【行情解读请求】\n…草稿一…", D2 = "【行情解读请求】\n…草稿二…";
  const actions = [];
  const writes = [];
  let confirmGate = null;   // 带确认的请求：回执由用例拿着，先挂起，再放行
  const tools = allSectionTools({ news: () => proj("news", { items: [n1, n2], cursor: null, hasMore: false }) });
  tools.market_action = (input) => {
    actions.push(JSON.parse(JSON.stringify(input)));
    if (input.action !== "draft.create") return { ok: false, error: { code: "invalid-input" } };
    if (input.confirm !== true) return { ok: false, error: { code: "confirm_required" }, copyText: input.id === "n1" ? D1 : D2 };
    return new Promise((resolve) => { confirmGate = () => resolve({ ok: true, data: { created: true, length: 1 } }); });
  };
  const v = loadMarketView("extension-view-market.js", tools, {
    navigator: { clipboard: { writeText: (text) => { writes.push(text); return Promise.resolve(); } } },
  });
  await v.flush();
  v.tabs[4].click();   // 快讯
  await v.flush();
  const goBtn = () => findBtn(v.content(), "仍然新建草稿");
  const aiBtns = () => v.content().all("button").filter((b) => b.textContent === "AI 解读");
  const warnShown = () => v.content().all("span").some((s) => s.textContent === "新建草稿会替换输入框里尚未发送的内容");

  // (1) 过滤：待确认的快讯被过滤掉 → 提示行隐藏；清掉过滤词 → 恢复（状态没丢，也不重新提交）
  aiBtns()[1].click();   // 第二条（欧洲央行）
  await v.flush(); await v.flush();
  assert.deepStrictEqual(actions, [{ action: "draft.create", kind: "news", id: "n2" }], "首次点击不带 confirm");
  assert.ok(warnShown() && goBtn(), "出现替换提示与「仍然新建草稿」");
  const filter = v.content().all("input").find((i) => i.className === "mkt-input");
  filter.value = "美联储"; filter.fire("input");
  await v.flush();
  assert.strictEqual(aiBtns().length, 1, "过滤后只剩匹配的那条快讯");
  assert.ok(!warnShown() && !goBtn(), "待确认的快讯被过滤掉：提示行隐藏");
  filter.value = ""; filter.fire("input");
  await v.flush();
  assert.ok(warnShown() && goBtn(), "清掉过滤词：提示行恢复");
  assert.strictEqual(actions.length, 1, "过滤与恢复都不重新提交");

  // (2) 双击只提交一次：回执挂着不放行时按钮置灰，整页重渲染之后的新按钮仍置灰，放行之后不补发
  goBtn().click(); goBtn().click();
  await v.flush();
  assert.deepStrictEqual(actions.slice(1), [{ action: "draft.create", kind: "news", id: "n2", confirm: true }], "双击只提交一次");
  assert.strictEqual(goBtn().disabled, true, "在途期间按钮置灰");
  v.tabs[0].click(); await v.flush(); v.tabs[4].click(); await v.flush();   // 切走再切回 = 整页重渲染
  assert.strictEqual(goBtn().disabled, true, "重渲染之后的新按钮仍置灰");
  goBtn().click();   // 夹具的 click() 不拦 disabled，由处理函数自己守
  await v.flush();
  assert.strictEqual(actions.length, 2, "在途期间再点不提交");
  confirmGate();
  await v.flush(); await v.flush();
  assert.strictEqual(actions.length, 2, "回执之后不补发");
  assert.ok(!goBtn() && !warnShown(), "新建成功后提示行消失");

  // (3) 在途回执不抹掉另一条的提示行：第一条的确认还挂着时，为第二条发起新的确认
  aiBtns()[0].click();   // 第一条（美联储）
  await v.flush(); await v.flush();
  assert.ok(goBtn(), "第一条出现确认行");
  goBtn().click();       // 确认第一条，回执挂起
  await v.flush();
  assert.strictEqual(goBtn().disabled, true, "第一条的确认在途");
  aiBtns()[1].click();   // 在途期间为第二条发起新的确认
  await v.flush(); await v.flush();
  assert.ok(warnShown(), "第二条的替换提示出现");
  confirmGate();         // 第一条的回执这时才到
  await v.flush(); await v.flush();
  assert.ok(warnShown() && goBtn(), "旧回执不抹掉第二条的提示行");
  assert.strictEqual(goBtn().disabled, false, "在途结束，第二条的「仍然新建草稿」可以点");
  findBtn(v.content(), "复制解读文本").click();
  await v.flush();
  assert.deepStrictEqual(writes, [D2], "提示行里留着的是第二条的文本，不是第一条的");

  // (4) 只剩「复制」的降级形态不受过滤影响：文本没有对应的待确认条目，过滤掉那条快讯后复制出口还在
  filter.value = "美联储"; filter.fire("input");
  await v.flush();
  assert.strictEqual(aiBtns().length, 1, "过滤后只剩第一条快讯");
  assert.ok(findBtn(v.content(), "复制解读文本") && !goBtn(), "降级形态的复制出口不随过滤消失");

  // (5) 旧回执是失败时同理：另一条的提示行不被抹掉；提示也不说「文本已备好」（行里是另一条的文本）
  let failGate = null;
  const tools4 = allSectionTools({ news: () => proj("news", { items: [n1, n2], cursor: null, hasMore: false }) });
  tools4.market_action = (input) => {
    if (input.action !== "draft.create") return { ok: false, error: { code: "invalid-input" } };
    if (input.confirm !== true) return { ok: false, error: { code: "confirm_required" }, copyText: input.id === "n1" ? D1 : D2 };
    return new Promise((resolve) => { failGate = () => resolve({ ok: false, error: { code: "host-unavailable" }, copyText: D1 }); });
  };
  const v4 = loadMarketView("extension-view-market.js", tools4);
  await v4.flush();
  v4.tabs[4].click();
  await v4.flush();
  const go4 = () => findBtn(v4.content(), "仍然新建草稿");
  const ai4 = () => v4.content().all("button").filter((b) => b.textContent === "AI 解读");
  ai4()[0].click();
  await v4.flush(); await v4.flush();
  go4().click();         // 确认第一条，失败回执挂起
  await v4.flush();
  ai4()[1].click();      // 在途期间为第二条发起新的确认
  await v4.flush(); await v4.flush();
  failGate();            // 第一条的失败回执这时才到
  await v4.flush(); await v4.flush();
  assert.ok(go4() && go4().disabled === false, "失败回执同样不抹掉第二条的提示行");
  assert.notStrictEqual(v4.get("mktToast").textContent, "草稿创建失败，文本已备好可复制", "行里是另一条的文本：不说「文本已备好」");
  assert.ok(v4.get("mktToast").textContent.length > 0, "仍给出失败提示");
});

/* ---------- [MC-VIEW-20] 数据源开关：写全量嵌套结构、以快照为底、挂载层读得懂 ---------- */
/* 12-05 实机（准入三源后第一次走完整路径）：旧写法写扁平的 {"id":true}，挂载层只认 {"id":{"enabled":…}}，
 * 条目被逐条忽略——点开关不生效；且底数取自 values.market_providers（快照根本不带）→ 每点一个源就把前一个冲掉。 */
// allSectionTools 只分发 market_snapshot；要让动作成功（ok:true，会触发刷新）得自己把 market_action 接上
const withAction = (ov) => Object.assign(allSectionTools(ov), { market_action: () => ({ ok: true }) });
process.env.ZUSAGE_PLUGIN_RUNTIME = process.env.ZUSAGE_PLUGIN_RUNTIME || require("node:os").tmpdir() + "/zusage-ext-view-test";
const { createMarketMount, normalizeMarketConfig } = require("../plugins/zcode-token-usage-statusbar/extension-market.cjs");
const { createCtx, createFakeEngine, flush, wait } = require("./helpers/extension-market-harness.cjs");
const provSettings = (state) => proj("settings", {
  values: { market_enabled: true, market_chip_mode: "fixed", market_chip_instrument: "commodity:spot:XAUUSD",
    market_color_mode: "cn", market_refresh_base_seconds: 30 },
  credential: { hasKey: false },
  providers: [
    { id: "sina", enabled: state.sina, admission: "APPROVED" },
    { id: "tencent", enabled: state.tencent, admission: "APPROVED" },
    { id: "eastmoney", enabled: state.eastmoney, admission: "APPROVED" },
    { id: "jin10", enabled: false, admission: "BLOCKED" },
  ],
}, { module: { enabled: true, state: "active" }, sources: { approved: 3, total: 4, blocked: ["jin10"] } });
const provBtn = (v, label) => v.content().all("button").find((b) => b.textContent.indexOf(label) === 0);
const lastProvidersJson = (v) => JSON.parse(v.callsOf("market_action").pop().input.values.market_providers);
const cardPrices = (v) => v.content().all("div").filter((d) => d.className === "acard-p").map((d) => d.textContent);

test("[MC-VIEW-20] provider switch writes the full nested shape from the snapshot and keeps already-enabled sources", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", withAction({
    settings: () => provSettings({ sina: false, tencent: true, eastmoney: false }),
  }));
  await v.flush();
  v.get("mktSettings").click();   // 打开设置页（次级）
  await v.flush();
  provBtn(v, "新浪财经").click();
  await v.flush();
  const input = v.callsOf("market_action").pop().input;
  assert.deepEqual(input, { action: "settings.update", values: { market_providers:
    '{"sina":{"enabled":true},"tencent":{"enabled":true},"eastmoney":{"enabled":false},"jin10":{"enabled":false}}' } },
    "翻当前这一个（新浪）；快照里已启用的腾讯保留；四源全量、嵌套结构");
  // 跨层：挂载层真的读得懂这份配置
  const norm = normalizeMarketConfig(Object.assign({ market_enabled: true }, input.values));
  assert.deepEqual(norm.cfg.market_providers,
    { sina: { enabled: true }, tencent: { enabled: true }, eastmoney: { enabled: false }, jin10: { enabled: false } });
  // 对照：旧写法（扁平）挂载层读不进来——实机踩到的正是这个；坏形态的源不落值、回默认（金十默认关，可判别）
  assert.equal(normalizeMarketConfig({ market_enabled: true, market_providers: '{"sina":true}' }).cfg.market_providers.jin10.enabled, false);
  // 未准入的金十：开关禁用，点不出更新
  const jin = provBtn(v, "金十数据");
  assert.equal(jin.disabled, true, "BLOCKED 源开关禁用");
  jin.click();
  await v.flush();
  assert.equal(v.callsOf("market_action").length, 1, "未准入的源点了也不发更新");
});

test("[MC-VIEW-21] a provider toggle outlives refreshes that have not caught up, and clears once the snapshot has", { timeout: 10000 }, async () => {
  const state = { sina: false, tencent: false, eastmoney: false };
  const v = loadMarketView("extension-view-market.js", withAction({ settings: () => provSettings(state) }));
  await v.flush();
  v.get("mktSettings").click();
  await v.flush();
  provBtn(v, "腾讯财经").click();   // 意图：腾讯开；快照还没回来
  await v.flush();
  v.fireResource();                 // 状态没变的一次刷新（宿主还没追上）
  await v.flush(); await v.flush();
  provBtn(v, "新浪财经").click();
  await v.flush();
  assert.deepEqual(lastProvidersJson(v),
    { sina: { enabled: true }, tencent: { enabled: true }, eastmoney: { enabled: false }, jin10: { enabled: false } },
    "快照未追上时叠加保留：前一次点击不被清掉");
  provBtn(v, "东方财富").click();
  await v.flush();
  assert.deepEqual(lastProvidersJson(v),
    { sina: { enabled: true }, tencent: { enabled: true }, eastmoney: { enabled: true }, jin10: { enabled: false } });
  // 宿主追上：快照回显三个都已启用
  state.tencent = true; state.sina = true; state.eastmoney = true;
  v.fireResource();
  await v.flush(); await v.flush();
  // 别处（例如宿主插件设置页）把腾讯关了，快照如实回显；叠加已经清掉，下一击以宿主为准
  state.tencent = false;
  v.fireResource();
  await v.flush(); await v.flush();
  provBtn(v, "新浪财经").click();   // 关掉新浪
  await v.flush();
  assert.deepEqual(lastProvidersJson(v),
    { sina: { enabled: false }, tencent: { enabled: false }, eastmoney: { enabled: true }, jin10: { enabled: false } },
    "快照追上后不再叠加旧的点击意图：腾讯按宿主现状是关的");
});

/* ---------- [MC-VIEW-22] 恢复默认成功后清掉还没回来的数据源点击意图 ---------- */
test("[MC-VIEW-22] a successful settings.reset drops pending provider toggles", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", withAction({
    settings: () => provSettings({ sina: false, tencent: false, eastmoney: false }),
  }));
  await v.flush();
  v.get("mktSettings").click();
  await v.flush();
  provBtn(v, "腾讯财经").click();   // 意图：腾讯开；快照还没回来
  await v.flush();
  const chk = findRow(v.content(), "恢复默认设置").all("input")[0];
  chk.checked = true;
  chk.fire("change");
  await v.flush();
  findBtn(findRow(v.content(), "恢复默认设置"), "恢复默认设置").click();
  await v.flush();
  assert.deepEqual(v.callsOf("market_action").pop().input, { action: "settings.reset", confirm: true });
  provBtn(v, "新浪财经").click();   // 重置后点别的源：不得把刚才的意图（腾讯开）带回去
  await v.flush();
  assert.deepEqual(lastProvidersJson(v),
    { sina: { enabled: true }, tencent: { enabled: false }, eastmoney: { enabled: false }, jin10: { enabled: false } },
    "恢复默认后残留的点击意图被清掉");
});

/* ---------- [MC-VIEW-24] news.more 回 reset:true（D17 陌生/过期游标 → 新首屏）：列表整体替换而非追加 ---------- */
test("[MC-VIEW-24] news.more with reset:true replaces the whole list with the fresh first page and shows a hint; without reset it appends", { timeout: 10000 }, async () => {
  const mk = (id, title) => ({ id, providerId: "eastmoney", publishedAt: T0, title, summary: "", url: "", importance: null, tags: [] });
  const p1 = [mk("a1", "旧页甲"), mk("a2", "旧页乙")];
  const fresh = [mk("f1", "新首屏一")];
  const appended = [mk("p2", "追加页")];
  let mode = "append";
  const tools = allSectionTools({ news: () => proj("news", { items: p1, cursor: "cur-1", hasMore: true }) });
  tools.market_action = (input) => {
    if (input.action !== "news.more") return { ok: true };
    return mode === "reset"
      ? { ok: true, data: { items: fresh, hasMore: true, cursor: "cur-2", reset: true } }
      : { ok: true, data: { items: appended, hasMore: true, cursor: "cur-1b" } };
  };
  const v = loadMarketView("extension-view-market.js", tools);
  await v.flush();
  v.tabs[4].click();   // 快讯
  await v.flush();
  assert.ok(v.htmlText().includes("旧页甲"), "首屏已渲染");
  const moreBtn = () => v.content().all("button").find((b) => b.textContent === "加载更多");
  // (1) 普通翻页：追加，旧内容保留（现状行为，钉住不回归）
  moreBtn().click();
  await v.flush();
  assert.ok(v.htmlText().includes("追加页") && v.htmlText().includes("旧页甲"), "无 reset：追加，旧页保留");
  // (2) reset:true：整列表替换为引擎回的新首屏，不残留旧页、不追加
  mode = "reset";
  moreBtn().click();
  await v.flush();
  const txt = v.htmlText();
  assert.ok(txt.includes("新首屏一"), "reset 回包的新首屏已渲染");
  assert.ok(!txt.includes("旧页甲") && !txt.includes("旧页乙") && !txt.includes("追加页"), "旧列表整体替换，不残留不追加");
  assert.ok(v.get("mktToast").text().includes("已回到最新一页"), "重置提示（中文）");
  // (3) 英文同款文案
  const toolsEn = allSectionTools({ news: () => proj("news", { items: p1, cursor: "cur-1", hasMore: true }, { locale: "en-US" }) });
  toolsEn.market_action = () => ({ ok: true, data: { items: fresh, hasMore: false, cursor: null, reset: true } });
  const ve = loadMarketView("extension-view-market.js", toolsEn, { locale: "en-US" });
  await ve.flush();
  ve.tabs[4].click();
  await ve.flush();
  ve.content().all("button").find((b) => b.textContent === "Load more").click();
  await ve.flush();
  assert.ok(ve.get("mktToast").text().includes("back to the latest page"), "重置提示（英文）");
});

/* ---------- [MC-VIEW-23] 跨层：挂载层的总览投影 → 页面渲染出价格 ---------- */
/* 12-05 实机：引擎的 quote.batch 逐项是信封 {instrumentId, quote, error}，挂载层把整个信封当报价塞给页面，
 * 六张资产卡的价格全是「—」。这条用例让真挂载层 + 与真引擎同形的假引擎产出投影，再交给真页面脚本渲染。 */
test("[MC-VIEW-23] the mount's overview projection renders prices in the view (engine envelope unwrapped)", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  const mount = createMarketMount(h.ctx, { marketEngine: fake.module, runtimeDir: h.runtimeDir });
  try {
    await mount.activate();
    await flush(); await wait(20); await flush();
    const tools = h.registeredViews.market.tools;
    const v = loadMarketView("extension-view-market.js", {
      market_snapshot: (input) => tools.market_snapshot.run(input),
      market_action: (input) => tools.market_action.run(input),
    });
    await v.flush(); await v.flush();
    const prices = cardPrices(v);
    assert.equal(prices.length, 6, "总览六张资产卡");
    assert.ok(prices.every((p) => p !== "—" && /2[,\s]?391\.5/.test(p)), "每张卡的价格来自信封里的报价对象：" + prices.join(" | "));
  } finally {
    mount.deactivate();
    h.cleanup();
  }
});

/* ---------- [MC-VIEW-25] D18 双态渲染：分节 error+data 并存时渲染数据 + 降级横幅，不再整节 errorCard ---------- */
/* 12-06 链路：投影层已按 D18 保留 last-good 数据（error + quality 并存，MC-EXT-30），
 * 页面把 section 级 error 短路成 errorCard，保底数据被错误卡盖住、stale 徽标链路卡死。
 * specs/market-architecture.md §4.1 投影降级规则 / specs/market-ui.md §2 状态表既有条目。 */
test("[MC-VIEW-25] section error with non-empty data renders data rows plus a degraded banner, not a full error card", { timeout: 10000 }, async () => {
  const DUAL = { error: { code: "network" }, quality: { status: "ok", freshness: "stale" } };
  // (1) 总览：报价 / 图表 / 事件 / 快讯四区块照常出，节首降级横幅（网络家族文案 + stale 说明行）
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    overview: () => proj("overview", overviewData(), DUAL),
  }));
  await v.flush();
  let txt = v.htmlText();
  assert.ok(/2[,\s]?391\.5/.test(txt), "资产卡价格照常渲染（数据行在）");
  assert.ok(txt.includes("美国非农就业人口"), "事件区块不被错误连坐清空");
  assert.ok(txt.includes("已保留上次数据"), "网络家族错误 → 「已保留上次数据」横幅（§2 状态表既有条目）");
  assert.ok(txt.includes("已过期（显示保底数据）"), "stale 质量 → 「已过期（显示保底数据）」说明行");
  // (2) quotes / calendar / news 同款双态
  const v2 = loadMarketView("extension-view-market.js", allSectionTools({
    quotes: () => proj("quotes", quotesData(gapPoints()), DUAL),
    calendar: () => proj("calendar", { range: "today", events: [{ id: "e1", sourceId: "jin10",
      scheduledAt: T0, timezone: "UTC+8", title: "美国CPI", importance: 3, actual: null,
      forecast: "170K", previous: "175K", unit: null, status: "scheduled", updatedAt: T0 }] }, DUAL),
    news: () => proj("news", { items: [{ id: "n1", providerId: "eastmoney", publishedAt: T0,
      title: "降级保底快讯", summary: "", url: "", importance: null, tags: [] }], cursor: null, hasMore: false }, DUAL),
  }));
  await v2.flush();
  v2.tabs[2].click(); await v2.flush();   // 行情
  txt = v2.htmlText();
  assert.ok(/2[,\s]?391\.5/.test(txt), "行情页报价数据行照常渲染");
  assert.ok(txt.includes("已保留上次数据"), "行情页同样出降级横幅");
  v2.tabs[3].click(); await v2.flush();   // 日历
  txt = v2.htmlText();
  assert.ok(txt.includes("美国CPI"), "日历事件行照常渲染");
  assert.ok(txt.includes("已过期（显示保底数据）"), "日历同样出横幅");
  v2.tabs[4].click(); await v2.flush();   // 快讯
  txt = v2.htmlText();
  assert.ok(txt.includes("降级保底快讯"), "快讯行照常渲染");
  assert.ok(txt.includes("已保留上次数据"), "快讯同样出横幅");
  // (3) 对照：error + 空数据 → 维持既有 errorCard 行为，不出双态横幅
  const v3 = loadMarketView("extension-view-market.js", allSectionTools({
    news: () => proj("news", null, { error: { code: "network" } }),
  }));
  await v3.flush();
  v3.tabs[4].click(); await v3.flush();
  txt = v3.htmlText();
  assert.ok(txt.includes("网络异常"), "无数据时错误文案仍在（errorCard 行为保持不变）");
  assert.ok(!txt.includes("已保留上次数据"), "无数据时不出「已保留上次数据」双态横幅");
});

/* ---------- [MC-VIEW-26] 日K切换：带 ohlc:true 重拉、渲染蜡烛与首末根文字摘要；再点回分时（V31-14） ----------
 * 夹具 = 真引擎形状：bars 无 per-bar tradingDate（信封 timing 才有），timestamp 恰是交易日 UTC 零点。 */
const ohlcBars = () => ([
  { timestamp: Date.UTC(2026, 10, 25), open: 3503.5, high: 3544.6, low: 3476.7, close: 3538.9, volume: 51219271400 },
  { timestamp: Date.UTC(2026, 10, 26), open: 3567.8, high: 3585.2, low: 3539.0, close: 3548.4, volume: 49352629600 },
  { timestamp: Date.UTC(2026, 10, 27), open: 3548.4, high: 3600, low: 3520, close: 3590.2, volume: null },
]);
const quotesOhlcTools = (overrides) => {
  const ov = overrides || {};
  return {
    market_snapshot: (input) => {
      if (ov.quotes) return ov.quotes(input);
      if (input.section !== "quotes") return allSectionTools()(input);
      if (input.params && input.params.ohlc === true) {
        return proj("quotes", Object.assign(quotesData(gapPoints()), { ohlc: { interval: "1d", bars: ohlcBars(),
          quality: { status: "ok", freshness: "live" }, source: { providerId: "tencent" } } }));
      }
      return proj("quotes", quotesData(gapPoints()));
    },
  };
};
test("[MC-VIEW-26] daily-K toggle refetches with ohlc:true, renders candles plus first/last trading-date summary, and toggles back without ohlc", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", quotesOhlcTools());
  await v.flush();
  v.tabs[2].click();          // 行情页
  await v.flush();
  assert.ok(!v.htmlText().includes("日K · 1d"), "初始是分时视图");
  const daily = findBtn(v.content(), "日K");
  assert.ok(daily && typeof daily.onclick === "function", "日K切换存在且可点（紧随周期 Tab 组）");
  daily.click();
  await v.flush();
  const ohlcCall = v.callsOf("market_snapshot").pop();
  assert.equal(ohlcCall.input.params.ohlc, true, "点日K → 快照参数带 ohlc:true");
  const txt = v.htmlText();
  assert.ok(txt.includes("日K · 1d"), "日K图区出现");
  assert.ok(txt.includes("2026-11-25") && txt.includes("2026-11-27"), "文字摘要带首末根交易日");
  assert.ok(txt.includes("3,600.00") && txt.includes("3,476.70"), "区间最高/最低");
  assert.ok(txt.includes("量 —"), "volume 缺失显示 — 不伪造");
  const canvases = v.content().all("canvas");
  assert.ok(canvases.length === 1 && canvases[0].ctxOps.some((op) => op[0] === "moveTo"), "蜡烛画在画布上");
  assert.ok(!txt.includes("分时 ·"), "日K视图不并排画分时卡");
  daily.click();              // 再点回分时
  await v.flush();
  const back = v.callsOf("market_snapshot").pop();
  assert.equal(back.input.params.ohlc, undefined, "点回分时 → 不带 ohlc 重拉");
  assert.ok(v.htmlText().includes("分时 ·"), "分时图回来");
});

/* ---------- [MC-VIEW-29] 日K交易日按 UTC 取日（V3.1 修订）：无 per-bar tradingDate，页面按 UTC 取日 ----------
 * 真引擎 bars 无 per-bar tradingDate（只有信封 timing 有），旧实现的 barDate 首选 tradingDate、回退
 * fmtDate 用**本地时区** getter 格式化「交易日 UTC 零点」→ UTC 以西时区日期倒退一天；VIEW-26 夹具伪造
 * per-bar tradingDate 掩盖了这条路径。 */
const utcDayLabel = (ts) => {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate());
};
const localDayLabel = (ts) => {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
};
test("[MC-VIEW-29] daily-K dates are UTC-based: legacy per-bar tradingDate is ignored, and a bar whose UTC date differs from the local date still renders the trading day", { timeout: 10000 }, async (t) => {
  // 兼容变体：bar 带旧 per-bar tradingDate 字段（伪值 1999）→ 页面不理会，按 UTC 取日（字段已从形状里删除）
  const legacyBars = [
    { timestamp: Date.UTC(2026, 10, 25), tradingDate: "1999-01-01", open: 3503.5, high: 3544.6, low: 3476.7, close: 3538.9, volume: 1 },
    { timestamp: Date.UTC(2026, 10, 27), tradingDate: "1999-01-02", open: 3548.4, high: 3600, low: 3520, close: 3590.2, volume: null },
  ];
  const ohlcTools = (bars) => quotesOhlcTools({
    quotes: (input) => {
      if (input.params && input.params.ohlc === true) {
        return proj("quotes", Object.assign(quotesData(gapPoints()), { ohlc: { interval: "1d", bars, quality: { status: "ok", freshness: "live" }, source: { providerId: "tencent" } } }));
      }
      return proj("quotes", quotesData(gapPoints()));
    },
  });
  const v = loadMarketView("extension-view-market.js", ohlcTools(legacyBars));
  await v.flush();
  v.tabs[2].click();
  await v.flush();
  findBtn(v.content(), "日K").click();
  await v.flush();
  let txt = v.htmlText();
  assert.ok(txt.includes("2026-11-25") && txt.includes("2026-11-27"), "UTC 零点时间戳按 UTC 日期渲染");
  assert.ok(!txt.includes("1999"), "per-bar tradingDate（兼容期字段）不再优先");
  // 跨时区正确性：找「本地日期 ≠ UTC 日期」的时间戳（UTC 零点恰落在本地日期边界另一侧）。
  // UTC 时区本地取日与 UTC 恒一致，旧实现也不会倒退——无从构造差异夹具，跳过。
  let divergent = null;
  for (let h = 0; h < 24 && !divergent; h++) {
    const ts = Date.UTC(2026, 10, 27, h);
    if (localDayLabel(ts) !== "2026-11-27") divergent = { ts, local: localDayLabel(ts) };
  }
  if (!divergent) { t.skip("UTC 时区：本地日期恒等于 UTC 日期，无法构造倒退夹具"); return; }
  const tzBars = [
    { timestamp: divergent.ts, open: 3503.5, high: 3544.6, low: 3476.7, close: 3538.9, volume: 1 },
    { timestamp: Date.UTC(2026, 11, 1), open: 3567.8, high: 3585.2, low: 3539.0, close: 3548.4, volume: 1 },
  ];
  const v2 = loadMarketView("extension-view-market.js", ohlcTools(tzBars));
  await v2.flush();
  v2.tabs[2].click();
  await v2.flush();
  findBtn(v2.content(), "日K").click();
  await v2.flush();
  txt = v2.htmlText();
  assert.ok(txt.includes("2026-11-27"), "首根交易日按 UTC 取日（本地 " + divergent.local + " 会显示成别的日子）");
  assert.ok(!txt.includes(divergent.local), "不按本地时区取日（UTC 以西时区曾把日期倒退一天）");
});

/* ---------- [MC-VIEW-27] ohlcReason → 日K按钮禁用并带原因（title + aria-describedby）；视图落回分时不把用户困在空态 ---------- */
test("[MC-VIEW-27] ohlcReason disables the daily-K entry with the reason and the view falls back to intraday", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", quotesOhlcTools({
    quotes: (input) => {
      if (input.params && input.params.ohlc === true) {
        return proj("quotes", Object.assign(quotesData(gapPoints()), { ohlc: null, ohlcReason: "ohlc-unsupported" }));
      }
      return proj("quotes", quotesData(gapPoints()));
    },
  }));
  await v.flush();
  v.tabs[2].click();
  await v.flush();
  const daily = findBtn(v.content(), "日K");
  assert.ok(daily && daily.disabled === false, "未知能力前入口可用");
  daily.click();
  await v.flush();
  const after = findBtn(v.content(), "日K");
  assert.equal(after.disabled, true, "ohlcReason 在 → 原生禁用");
  assert.ok((after.title || "").includes("当前数据源不支持日K"), "title 写明为什么");
  assert.ok(after.getAttribute("aria-describedby"), "aria-describedby 指向原因锚点");
  const notes = v.get("mktNotes");
  assert.ok(notes.text().includes("当前数据源不支持日K"), "锚点文本在 #mktNotes");
  assert.ok(v.htmlText().includes("分时 ·"), "视图落回分时（不困在空态）");
  // 瞬时失败（无 ohlcReason）→ 空态 + 保持可点，不画假图
  const v2 = loadMarketView("extension-view-market.js", quotesOhlcTools({
    quotes: (input) => {
      if (input.params && input.params.ohlc === true) {
        return proj("quotes", Object.assign(quotesData(null), { ohlc: { interval: "1d", bars: [], quality: null, source: null } }));
      }
      return proj("quotes", quotesData(null));
    },
  }));
  await v2.flush();
  v2.tabs[2].click();
  await v2.flush();
  findBtn(v2.content(), "日K").click();
  await v2.flush();
  assert.ok(v2.htmlText().includes("暂无日K数据"), "bars 空 → 空态文字");
  assert.equal(v2.content().all("canvas").length, 0, "无数据不画假图");
  assert.equal(findBtn(v2.content(), "日K").disabled, false, "瞬时失败不禁用入口");
});

/* ---------- [MC-VIEW-28] 自选排序回传 expectedRevision；conflict → 双语 toast + 单飞重拉，不自动重试覆盖 ---------- */
const watchTwo = () => proj("watchlist", {
  items: [
    { instrumentId: "commodity:spot:XAUUSD", name: "现货黄金", symbol: "XAUUSD", quote: quote(2391.5, 0.42),
      pinned: true, group: null, quality: { status: "ok", freshness: "live" }, source: { providerId: "sina" }, error: null },
    { instrumentId: "fx:USD:JPY", name: "美元/日元", symbol: "USDJPY", quote: quote(151.2, -0.31),
      pinned: false, group: null, quality: { status: "ok", freshness: "live" }, source: { providerId: "sina" }, error: null },
  ],
  catalog: [],
  limits: { max: 50, highFreq: 12 },
  revision: 7,
});
const watchActionTools = (receipts) => Object.assign(allSectionTools({ watchlist: () => watchTwo() }), {
  market_action: (input) => {
    receipts.push(input);
    return receipts.conflict ? { ok: false, error: { code: "conflict" }, revision: 8, watchlist: {} } : { ok: true, data: {} };
  },
});
test("[MC-VIEW-28] watch.reorder carries expectedRevision from the snapshot; a conflict receipt toasts and refetches once, without auto-retrying", { timeout: 10000 }, async () => {
  const receipts = [];
  const v = loadMarketView("extension-view-market.js", watchActionTools(receipts));
  await v.flush();
  v.tabs[1].click();          // 自选页
  await v.flush();
  const up = findBtn(v.content(), "上移");
  assert.ok(up, "第二行的上移按钮存在");
  const snapsBefore = v.callsOf("market_snapshot").length;
  up.click();
  await v.flush();
  const reorder = receipts.filter((r) => r.action === "watch.reorder")[0];
  assert.ok(reorder, "watch.reorder 已提交");
  assert.equal(reorder.expectedRevision, 7, "expectedRevision = 当前快照 revision");
  assert.deepEqual(reorder.order, ["fx:USD:JPY", "commodity:spot:XAUUSD"], "order 是交换后的新顺序");
  assert.ok(v.callsOf("market_snapshot").length > snapsBefore, "成功回执照旧触发刷新");

  // conflict 回执：双语 toast + 单飞重拉快照；不自动重发 reorder（不自动重试覆盖）
  const receipts2 = [];
  receipts2.conflict = true;
  const v2 = loadMarketView("extension-view-market.js", watchActionTools(receipts2));
  await v2.flush();
  v2.tabs[1].click();
  await v2.flush();
  const snaps2 = v2.callsOf("market_snapshot").length;
  findBtn(v2.content(), "上移").click();
  await v2.flush();
  assert.equal(receipts2.filter((r) => r.action === "watch.reorder").length, 1, "conflict 后不自动重试（只发过一次）");
  const toast = v2.get("mktToast");
  assert.ok(String(toast.textContent).includes("排序有变化"), "toast 双语提示出现");
  assert.ok(String(toast.className).indexOf("show") >= 0, "toast 可见");
  assert.ok(v2.callsOf("market_snapshot").length > snaps2, "conflict → 单飞重拉快照");
});


/* ---------- [MC-VIEW-30/31/32] 2026-12-07：图上昨收线与摘要、日历利多/利空与临近高亮、下一重磅倒计时 ---------- */
const relEvents = () => {
  const now = Date.now();
  return [
    { id: "c1", sourceId: "jin10", scheduledAt: now + 20 * MIN, timezone: "UTC+8", title: "美国CPI",
      importance: 4, actual: null, forecast: "0.3%", previous: "0.2%", unit: null, status: "scheduled", affect: "bearish", updatedAt: null },
    { id: "c2", sourceId: "jin10", scheduledAt: now + 3 * 3600 * 1000, timezone: "UTC+8", title: "美联储利率决议",
      importance: 5, actual: null, forecast: null, previous: null, unit: null, status: "scheduled", affect: "bullish", updatedAt: null },
    { id: "c3", sourceId: "jin10", scheduledAt: now - 60 * MIN, timezone: "UTC+8", title: "已公布数据",
      importance: 3, actual: "1.2", forecast: "1.1", previous: "1.0", unit: null, status: "released", affect: "bearish", updatedAt: null },
    { id: "c4", sourceId: "jin10", scheduledAt: now + 90 * MIN, timezone: "UTC+8", title: "低重要性",
      importance: 2, actual: null, forecast: null, previous: null, unit: null, status: "scheduled", affect: null, updatedAt: null },
    { id: "c5", sourceId: "jin10", scheduledAt: now + 50 * MIN, timezone: "UTC+8", title: "未归一方向",
      importance: 3, actual: null, forecast: null, previous: null, unit: null, status: "scheduled", affect: "利多", updatedAt: null },
  ];
};

test("[MC-VIEW-30] chart: prev-close baseline is a second stroke; summary carries prev close and window change", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    quotes: () => proj("quotes", quotesData(gapPoints())),
  }));
  await v.flush();
  v.tabs[2].click();          // 行情页：报价带 previousClose
  await v.flush();
  const canvas = v.content().all("canvas")[0];
  assert.ok(canvas, "行情页有画布");
  assert.equal(canvas.ctxOps.filter((o) => o[0] === "stroke").length, 2, "价格线 + 昨收基准虚线");
  const html = v.htmlText();
  assert.ok(html.includes("昨收"), "文字摘要带昨收（与基准线同口径）");
  assert.ok(html.includes("区间涨跌"), "文字摘要带区间涨跌");
  // 总览主图：chart 的 instrumentId 能在总览资产报价里对上 previousClose → 同样画基准线
  const v2 = loadMarketView("extension-view-market.js", allSectionTools({}));
  await v2.flush();
  const oc = v2.content().all("canvas")[0];
  assert.ok(oc, "总览有画布");
  assert.equal(oc.ctxOps.filter((o) => o[0] === "stroke").length, 2, "总览主图同样画昨收基准线");
  assert.ok(v2.htmlText().includes("昨收"), "总览摘要带昨收");
});

test("[MC-VIEW-31] calendar: affect pills only for normalized codes; rows within 30min get the imminent class", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    calendar: () => proj("calendar", { range: "today", events: relEvents() }),
  }));
  await v.flush();
  v.tabs[3].click();          // 日历页
  await v.flush();
  const html = v.htmlText();
  assert.ok(html.includes("利多") && html.includes("利空"), "利多/利空 pill 渲染");
  const imminent = v.content().all("div").filter((d) => String(d.className).indexOf("mkt-imminent") >= 0);
  assert.equal(imminent.length, 1, "未来 30 分钟内待公布的事件行才临近高亮");
  assert.ok(String(imminent[0].text()).includes("美国CPI"), "高亮的是 20 分钟后的那条");
  assert.ok(html.includes("未归一方向"), "未归一方向的原始文案不渲染 pill（本条只是行文本存在）");
  assert.equal(html.split("利多").length - 1, 1, "原始字符串「利多」不生成第二个 pill");
});

test("[MC-VIEW-32] next-big countdown: soonest future ≥3★ scheduled event in calendar and overview heads; none when absent", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    calendar: () => proj("calendar", { range: "today", events: relEvents() }),
    overview: () => proj("overview", Object.assign(overviewData(), { events: relEvents() })),
  }));
  await v.flush();
  assert.ok(v.htmlText().includes("下一重磅"), "总览事件卡头有下一重磅倒计时");
  v.tabs[3].click();
  await v.flush();
  const html = v.htmlText();
  assert.ok(html.includes("下一重磅"), "日历页头有下一重磅倒计时");
  assert.ok(html.includes("分钟后"), "倒计时带相对时间");
  // 阈值杀手：比 4★ 更早的 2★ 事件不得入选（阈值误放宽到 2 时倒计时会指向它）。
  // 40 与 13 分钟相差 27 分钟，HH:MM 字符串必然不同。
  const now32 = Date.now();
  const big = { id: "b32", sourceId: "jin10", scheduledAt: now32 + 40 * MIN, timezone: "UTC+8", title: "美国GDP",
    importance: 4, actual: null, forecast: null, previous: null, unit: null, status: "scheduled", affect: null, updatedAt: null };
  const low = { id: "l32", sourceId: "jin10", scheduledAt: now32 + 13 * MIN, timezone: "UTC+8", title: "低重要性早到",
    importance: 2, actual: null, forecast: null, previous: null, unit: null, status: "scheduled", affect: null, updatedAt: null };
  const v3 = loadMarketView("extension-view-market.js", allSectionTools({
    calendar: () => proj("calendar", { range: "today", events: [big, low] }),
  }));
  await v3.flush();
  v3.tabs[3].click();
  await v3.flush();
  const heads = v3.content().all("span").filter((s) => String(s.textContent).includes("下一重磅"));
  assert.equal(heads.length, 1, "倒计时只渲染一处");
  const cd = String(heads[0].textContent);
  assert.ok(cd.includes(fmtTimeHM(big.scheduledAt)), "倒计时指向 ≥3★ 的最近一条（" + fmtTimeHM(big.scheduledAt) + "）");
  assert.ok(!cd.includes(fmtTimeHM(low.scheduledAt)), "2★ 早到事件不得入选倒计时");
  // 负例：全 past/低重要 → 不显示
  const past = relEvents().map((e) => Object.assign({}, e, { scheduledAt: Date.now() - 3600 * 1000, status: "released" }));
  const v2 = loadMarketView("extension-view-market.js", allSectionTools({
    calendar: () => proj("calendar", { range: "today", events: past }),
  }));
  await v2.flush();
  v2.tabs[3].click();
  await v2.flush();
  assert.ok(!v2.htmlText().includes("下一重磅"), "没有符合条件的事件就不显示倒计时");
});
// 与生产 fmtTime 同口径的 HH:MM（测试内独立实现，避免依赖视图闭包）
function fmtTimeHM(ts) {
  const d = new Date(ts);
  const p = (n) => (n < 10 ? "0" : "") + n;
  return p(d.getHours()) + ":" + p(d.getMinutes());
}

/* ---------- [MC-VIEW-24] v678 懒加载占位：pending 块显「加载中」，不带 pending 仍是「暂无」 ---------- */
test("[MC-VIEW-27] slow-leg pending renders loading placeholders, not fake empty conclusions", { timeout: 10000 }, async () => {
  const v = loadMarketView("extension-view-market.js", allSectionTools({
    overview: () => proj("overview", { assets: overviewData().assets, chart: null, events: [], news: [], pending: ["calendar", "news"] }),
  }));
  await v.flush();
  const txt = v.htmlText();
  assert.ok(txt.includes("日历加载中…"), "日历 pending=「加载中」（此刻没有下「暂无」结论的依据）");
  assert.ok(txt.includes("快讯加载中…"), "快讯 pending=「加载中」");
  const v2 = loadMarketView("extension-view-market.js", allSectionTools({
    overview: () => proj("overview", { assets: [], chart: null, events: [], news: [] }),
  }));
  await v2.flush();
  const txt2 = v2.htmlText();
  assert.ok(txt2.includes("所选范围内暂无事件"), "无 pending=「暂无」（这是数据结论）");
  assert.ok(txt2.includes("暂无快讯"), "快讯同理");
});

/* ---------- [MC-VIEW-25] v680 会话缓存：先绘缓存秒开（带缓存标），成功快照回写，过期忽略 ---------- */
function cacheStub(store) {
  return { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
}
test("[MC-VIEW-34] v680 session cache: fresh cache paints instantly with marker, snapshot rewrites it", { timeout: 10000 }, async () => {
  const store = {};
  store["zusage3.mktViewCache"] = JSON.stringify({ overview: { data: overviewData(), at: Date.now() - 60 * 1000 } });
  const v = loadMarketView("extension-view-market.js", allSectionTools(), { localStorage: cacheStub(store) });
  const txt0 = v.htmlText();   // boot 同步首绘：此刻真快照还没回来
  assert.ok(txt0.includes("缓存数据"), "缓存小标在案");
  assert.ok(txt0.includes("现货黄金"), "缓存数据先绘（不等网络）");
  await v.flush();             // 真快照回来原样替换
  const txt1 = v.htmlText();
  assert.ok(!txt1.includes("缓存数据"), "替换后缓存标撤下");
  assert.ok(txt1.includes("现货黄金"), "真快照照常渲染");
  const written = JSON.parse(store["zusage3.mktViewCache"] || "{}");
  assert.ok(written.overview && written.overview.data && written.overview.at > Date.now() - 60 * 1000,
    "成功快照回写缓存（at 刷新）");
});

test("[MC-VIEW-35] v680 session cache: expired cache is ignored (loading instead of stale data)", { timeout: 10000 }, async () => {
  const store = {};
  store["zusage3.mktViewCache"] = JSON.stringify({ overview: { data: overviewData(), at: Date.now() - 31 * 60 * 1000 } });
  const v = loadMarketView("extension-view-market.js", allSectionTools(), { localStorage: cacheStub(store) });
  const txt0 = v.htmlText();   // boot 首绘：过期缓存不可见
  assert.ok(!txt0.includes("缓存数据"), "过期缓存不绘不误导");
  assert.ok(!txt0.includes("现货黄金"), "过期缓存不冒充数据（此刻应还是加载态）");
  await v.flush();             // 真快照回来照常渲染
  assert.ok(v.htmlText().includes("现货黄金"), "真快照照常渲染");
});
