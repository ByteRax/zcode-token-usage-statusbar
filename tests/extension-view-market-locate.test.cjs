"use strict";
// 全局快速定位（LF-094/095，38-locate 分片）离线回归：极小 DOM + 记录型 window.zcode。
// 候选只来自「已加载」快照（自选全组／基金／内置目录），断言零网络（不发 market_snapshot /
// market_action）、候选行形状（组名＋名称/代码＋现价涨跌）、键盘（↑↓/Enter/Esc）与动作回执
//（跳详情／基金详情／预警入口／watch.setChip）。本文件自持夹具，不 require 挂载。

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadMarketView } = require("./helpers/market-view-harness.cjs");

const T0 = 1764800000000;
const WA = "equity:SZSE:000001";   // 自选 · 平安银行（养老组，有报价）
const WB = "index:SSE:000001";     // 自选 · 上证指数（无组，有报价；同时出现在目录 → 去重保自选行）
const WF = "fund:CN:000001";       // 自选里的场外基金（无报价，纯场外 → 无预警入口）
const F2 = "fund:CN:270042";       // 基金页行（有单位净值、无报价）
const MA = "equity:SZSE:600519";   // 仅在内置目录（市场页行）

const timing = (at) => ({ fetchedAt: at == null ? T0 : at, providerTimestamp: (at == null ? T0 : at) - 500, tradingDate: "2026-12-15" });
const quality = () => ({ status: "ok", freshness: "live", marketStatus: "closed", marketSession: null, marketVerified: false, calendarNote: null, missingFields: [], warnings: [] });
const meta = (over) => Object.assign({
  schemaVersion: 4, generation: 2, configRevision: 7, locale: "zh-CN", at: T0,
  module: { enabled: true, state: "active", reason: "" },
  engine: { role: "owner", status: "active", reason: "" },
  sourceNames: { tiantian: "天天基金", tencent: "腾讯财经" },
}, over || {});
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
const assetRow = (id, sym, zh, price, chg, over) => Object.assign({
  instrumentId: id, symbol: sym, name: { zh, en: sym }, kind: "equity", group: "equity",
  exchange: "SZSE", region: "CN", currency: "CNY", quoteUnit: null, precision: 2, custom: false,
  quotable: true, watched: false, chip: false, highFreq: false, groups: [],
  quote: price == null ? null : { price, changePercent: chg, quoteUnit: null },
  error: null, source: { providerId: "tencent", fallbackFrom: [] }, timing: timing(), quality: quality(),
  spark: null,
}, over || {});
const fundRow = (id, sym, zh, over) => Object.assign({
  instrumentId: id, symbol: sym, name: { zh, en: sym }, kind: "fund", group: "fund",
  exchange: "OTC", region: "CN", currency: "CNY", quoteUnit: null, precision: 4, custom: true,
  quotable: false, watched: true, chip: false, highFreq: false, groups: [],
  quote: null, error: null,
  fund: { navDate: "2026-12-15", navPublishedAt: null, unitNav: 1.421, accumulatedNav: 3.456, per10kYield: null, sevenDayAnnualized: null, estimate: null, estimateAvailable: false, currency: "CNY" },
  fundAmounts: null, pnl: null, spark: null,
  source: { providerId: "tiantian", fallbackFrom: [] }, timing: timing(), quality: quality(),
}, over || {});
const marketData = () => ({
  category: "all", keyword: "", sort: "default",
  page: { offset: 0, limit: 50, total: 3 },
  categories: [{ id: "all", count: 3 }],
  items: [
    assetRow(WA, "000001", "平安银行", 10.5, 0.42),           // 与自选重复：定位去重保自选行
    assetRow(MA, "600519", "贵州茅台", 1400, 1.2),
  ],
  breadth: null,
});
const watchData = () => ({
  group: "all", keyword: "", sort: "manual",
  page: { offset: 0, limit: 50, total: 3 },
  revision: 7,
  groups: [
    { id: "all", name: null, system: true, count: 3 },
    { id: "pension", name: { zh: "养老", en: "Pension" }, count: 1 },
  ],
  items: [
    assetRow(WA, "000001", "平安银行", 10.5, 0.42, { watched: true, groups: ["pension"] }),
    assetRow(WB, "000001", "上证指数", 3000.5, -0.31, { watched: true, exchange: "SSE", group: "index", kind: "index" }),
    fundRow(WF, "000001", "华夏成长混合", { watched: true }),
  ],
  limits: { watchlistMax: 200, highFreqMax: 12, groupsMax: 24 },
});
const fundsData = () => ({
  revision: 7,
  items: [
    fundRow(WF, "000001", "华夏成长混合"),
    fundRow(F2, "270042", "QDII 基金", { watched: false }),
  ],
});
const settingsData = () => ({
  schema: "raxbox.market.config/4", version: 4, revision: 7, exists: true, corrupt: false,
  config: {
    market_enabled: true, market_nav_enabled: true, market_chip_enabled: true,
    market_chip_instrument: WA, market_chip_mode: "detail", market_color_mode: "cn", market_refresh_base_seconds: 30,
    market_privacy_mode: false,
  },
  providers: [], watchlist: { count: 3, max: 500, highFreq: 0, highFreqMax: 12, groups: 1, groupsMax: 24, revision: 7 },
  alerts: { enabled: false, rules: 0, max: 50 },
  limits: { watchlistMax: 200, highFreqMax: 12, groupsMax: 24, customInstrumentsMax: 100 },
  customInstruments: [], legacy: { configPresent: false, credentialPresent: false },
});
const detailData = (id) => ({
  instrument: assetRow(id, id.slice(-6), "测试资产", 10.5, 0.42),
  quote: { price: 10.5, changePercent: 0.42, quoteUnit: null },
  chart: { kind: "line", points: [], notes: "", stats: {}, error: null },
  periods: [{ id: "intraday", available: false }], period: "intraday",
  related: [], clock: null,
});
const fundDetailData = (id) => ({
  instrument: fundRow(id, id.slice(-6), "华夏成长混合"),
  nav: { navDate: "2026-12-15", navPublishedAt: null, unitNav: 1.421, accumulatedNav: 3.456, per10kYield: null, sevenDayAnnualized: null, currency: "CNY", source: { providerId: "tiantian", fallbackFrom: [] }, timing: timing(), quality: quality(), error: null },
  estimate: { estimateAvailable: false },
  history: { points: [] }, holdings: null, profile: null, related: [], clock: null, tab: "overview",
});

function defaultTools(over) {
  const o = over || {};
  return {
    market_snapshot: (input) => {
      const sec = input.section;
      if (o[sec]) return typeof o[sec] === "function" ? o[sec](input) : o[sec];
      if (sec === "market") return snap("market", marketData());
      if (sec === "watch") return snap("watch", watchData());
      if (sec === "funds") return snap("funds", fundsData());
      if (sec === "settings") return snap("settings", settingsData());
      if (sec === "detail") return snap("detail", detailData(input.params.instrumentId));
      if (sec === "fundDetail") return snap("fundDetail", fundDetailData(input.params.instrumentId));
      return snap(sec, null, { ok: false, error: { code: "invalid_input" } });
    },
    market_action: (input) => (o.action ? o.action(input) : { ok: true, data: {} }),
  };
}
async function boot(over, opts) {
  const v = loadMarketView("extension-view-market.js", defaultTools(over), opts);
  await v.flush();
  return v;
}
// 把三个候选池都装进内存：开一次自选页与基金页（各自拉快照），再回市场页
async function loadAllPools(v) {
  v.navButton("watch").click();
  await v.flush();
  v.navButton("funds").click();
  await v.flush();
  v.navButton("market").click();
  await v.flush();
}
function openLocate(v) {
  const btn = v.toolButton("locate");
  btn.focus();   // 键盘路径：点开前入口已持有焦点（关闭后按 data-pkey 回来）
  btn.click();
  return btn;
}
const locateInput = (v) => v.overlay().querySelector('[data-pkey="locate-input"]');
const locateRows = (v) => v.overlay().querySelectorAll("[data-locate-main]");

/* ============================ 入口与候选分组 ============================ */
test("[LOCATE-01] toolbar entry opens the locate dialog; candidates come from watch (with group names), funds and catalog; duplicates keep the watch row", async () => {
  const v = await boot();
  await loadAllPools(v);
  assert.ok(v.toolButton("locate"), "头部工具栏有「快速定位」独立入口");
  openLocate(v);
  const input = locateInput(v);
  assert.ok(input, "弹层带定位输入框");
  const rows = locateRows(v);
  assert.equal(rows.length, 5, "候选 5 行：自选 3（含场外基金）＋基金页独有 1＋目录独有 1（重复项去重）");
  const texts = rows.map((r) => r.text());
  assert.ok(texts[0].includes("平安银行") && texts[0].includes("养老"), "自选行带组名（养老）");
  assert.ok(texts[0].includes("10.50") && texts[0].includes("+0.42%"), "现价涨跌来自已加载快照");
  assert.ok(texts[1].includes("上证指数") && texts[1].includes("全部"), "无组的自选行落「全部」组");
  assert.ok(texts[2].includes("华夏成长混合") && texts[2].includes("全部"), "自选里的场外基金保留自选行（组名「全部」）");
  assert.ok(texts[2].includes("1.4210"), "无报价的基金行显示单位净值");
  assert.ok(texts[3].includes("QDII") && texts[3].includes("基金"), "基金页独有的行带「基金」组名");
  assert.ok(texts[4].includes("贵州茅台") && texts[4].includes("本地目录"), "仅目录行带「本地目录」组名");
  assert.equal(texts.filter((tx) => tx.includes("平安银行")).length, 1, "同 id 目录行去重（保自选行）");
  // 纯场外基金：无场内报价 facet → 无预警入口（不放假按钮，契约增补 §4）；预警/芯片按钮在行（form-row）上
  assert.equal(v.overlay().querySelector('[data-pkey="locate-bell:' + WF + '"]'), null, "纯场外基金行没有预警入口");
  assert.ok(v.overlay().querySelector('[data-pkey="locate-bell:' + WA + '"]'), "有报价的自选行有预警入口");
  assert.ok(v.overlay().querySelector('[data-pkey="locate-chip:' + WF + '"]'), "每行都有「设为芯片」快捷动作");
});

/* ============================ 过滤与零网络 ============================ */
test("[LOCATE-02] keyword filters locally with zero network: no snapshot or action calls while typing; empty keyword lists all; no match speaks honestly", async () => {
  const v = await boot();
  await loadAllPools(v);
  const netCalls = () => v.calls().filter((c) => c.name === "market_snapshot" || c.name === "market_action").length;
  const before = netCalls();
  openLocate(v);
  assert.equal(netCalls(), before, "打开定位不发请求");
  const input = locateInput(v);
  input.value = "华夏";
  input.fire("input", { target: input });
  let rows = locateRows(v);
  assert.equal(rows.length, 1, "按名称过滤只剩基金行");
  assert.ok(rows[0].text().includes("华夏成长混合"), "过滤命中");
  assert.ok(v.overlay().text().includes("不联网"), "提示写明本地检索");
  input.value = "养老";
  input.fire("input", { target: input });
  rows = locateRows(v);
  assert.equal(rows.length, 1, "组名可检索");
  assert.ok(rows[0].text().includes("平安银行"), "按组名命中自选行");
  input.value = "不存在的代码";
  input.fire("input", { target: input });
  assert.ok(v.overlay().text().includes("无匹配结果"), "无匹配如实说");
  input.value = "270042";
  input.fire("input", { target: input });
  assert.equal(locateRows(v).length, 1, "按代码命中");
  assert.equal(netCalls(), before, "整个输入过程零网络");
});

/* ============================ 键盘与跳转 ============================ */
test("[LOCATE-03] ArrowDown/ArrowUp move the selection; Enter jumps: fund row opens fund detail, asset row opens workspace detail", async () => {
  const v = await boot();
  await loadAllPools(v);
  openLocate(v);
  const input = locateInput(v);
  let rows = locateRows(v);
  assert.ok(rows[0].classList.contains("sel"), "首行缺省选中");
  input.fire("keydown", { key: "ArrowDown" });
  rows = locateRows(v);
  assert.ok(rows[1].classList.contains("sel") && !rows[0].classList.contains("sel"), "↓ 选中第二行");
  input.fire("keydown", { key: "ArrowUp" });
  rows = locateRows(v);
  assert.ok(rows[0].classList.contains("sel"), "↑ 移回首行");
  // Enter 在基金行 → 基金详情（fundDetail 分节请求 + 详情视图渲染，弹层关闭）
  input.value = "华夏";
  input.fire("input", { target: input });
  input.fire("keydown", { key: "Enter" });
  await v.flush();
  const fdCalls = v.snapshots().filter((c) => c.section === "fundDetail");
  assert.equal(fdCalls.length, 1, "Enter 跳基金详情：拉 fundDetail 分节");
  assert.equal(fdCalls[0].params.instrumentId, WF, "对象正确");
  assert.ok(v.content().querySelector("[data-funddetail]"), "基金详情视图在场");
  assert.ok(!locateInput(v), "弹层已关");
  // Enter 在自选资产行 → 工作区详情（detail 分节请求）
  openLocate(v);
  const input2 = locateInput(v);
  input2.value = "平安银行";
  input2.fire("input", { target: input2 });
  input2.fire("keydown", { key: "Enter" });
  await v.flush();
  const dCalls = v.snapshots().filter((c) => c.section === "detail");
  assert.equal(dCalls.length, 1, "Enter 跳工作区详情：拉 detail 分节");
  assert.equal(dCalls[0].params.instrumentId, WA, "对象正确");
  assert.ok(!locateInput(v), "弹层已关");
});

/* ============================ 行内动作回执 ============================ */
test("[LOCATE-04] row actions: bell opens the alert dialog; chip button sends watch.setChip and toasts", async () => {
  const receipts = [];
  const v = await boot({ action: (input) => { receipts.push(input); return { ok: true, data: {} }; } });
  await loadAllPools(v);
  openLocate(v);
  // 先做芯片动作：预警按钮会整层替换弹层（openDialog 清浮层），顺序反了会找不到芯片按钮
  const chip = v.overlay().querySelector('[data-pkey="locate-chip:' + WA + '"]');
  chip.click();
  await v.flush();
  assert.ok(receipts.some((r) => r.action === "watch.setChip" && r.instrumentId === WA), "芯片按钮 → watch.setChip 动作回执");
  assert.ok(v.toast().text().includes("已设为输入框行情芯片"), "成功 toast");
  assert.ok(!locateInput(v), "动作后弹层关闭");
  openLocate(v);
  const bell = v.overlay().querySelector('[data-pkey="locate-bell:' + WA + '"]');
  bell.click();
  assert.ok(v.overlay().text().includes("创建预警"), "预警按钮 → 创建预警弹层");
});

/* ============================ Esc 关闭与焦点回入口；窄档可用 ============================ */
test("[LOCATE-05] Escape closes and focus returns to the toolbar entry by data-pkey; dialog stays usable at narrow width", async () => {
  const v = await boot();
  await loadAllPools(v);
  const btn = openLocate(v);
  assert.ok(locateInput(v), "弹层开着");
  v.doc.fire("keydown", locateInput(v), { key: "Escape" });
  assert.ok(!locateInput(v), "Esc 关闭弹层");
  assert.equal(v.doc.activeElement && v.doc.activeElement.getAttribute("data-pkey"), "locate", "焦点经 data-pkey 回到工具栏入口");
  // 窄档：弹层宽度 min(480px,100%)，同样可用
  v.triggerResize(360);
  await v.flush();
  openLocate(v);
  assert.ok(locateInput(v), "窄档下定位弹层照常打开");
  const input = locateInput(v);
  input.value = "茅台";
  input.fire("input", { target: input });
  assert.equal(locateRows(v).length, 1, "窄档下过滤照常工作");
});
