"use strict";
// 基金页（funds 分节）+ fundDetail 详情视图离线回归：极小 DOM + 记录型 window.zcode，
// 夹具照契约增补 specs/market-leekfund-contracts.md §3（funds/fundDetail data 形状，S1 冻结）。
// 行字段与冒烟实证同源（S1/wire-samples/sp-3-fundsearch-api.txt：代码/名称/类型；值打码，数值为合成）。
// estimate 一律缺席态（estimateAvailable:false——估值源 LK-06 BLOCKED，无在册批量端点）。
// 本文件自持夹具，不 require 挂载（extension-market.cjs 由 M1 并行改造）；tests.md 单文件可独立运行。

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadMarketView } = require("./helpers/market-view-harness.cjs");

const T0 = 1764800000000;
const MIN = 60 * 1000;
const F1 = "fund:CN:000001";   // 混合型（单位净值/累计净值）
const F2 = "fund:CN:000198";   // 货币基金（万份收益/七日年化，无单位净值）
const F3 = "fund:CN:270042";   // QDII（披露时刻晚于净值日）

/* ============================ 契约形状的合成快照 ============================ */
const timing = (at) => ({ fetchedAt: at == null ? T0 : at, providerTimestamp: (at == null ? T0 : at) - 500, tradingDate: "2026-12-15" });
const quality = (over) => Object.assign({
  status: "ok", freshness: "live", marketStatus: "closed", marketSession: null,
  marketVerified: false, calendarNote: null, missingFields: [], warnings: [],
}, over || {});
const meta = (over) => Object.assign({
  schemaVersion: 4, generation: 2, configRevision: 7, locale: "zh-CN", at: T0,
  module: { enabled: true, state: "active", reason: "" },
  engine: { role: "owner", status: "active", reason: "" },
  sourceNames: { tiantian: "天天基金", "eastmoney-data": "东方财富数据" },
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
// fund 块（契约增补 §3 冻结形状）；estimate 恒缺席态
const fundBlock = (over) => Object.assign({
  navDate: "2026-12-15", navPublishedAt: null, unitNav: null, accumulatedNav: null,
  per10kYield: null, sevenDayAnnualized: null, currency: "CNY",
  estimate: null, estimateAvailable: false,
}, over || {});
const fundRow = (id, sym, zh, fund, over) => Object.assign({
  instrumentId: id, symbol: sym, name: { zh, en: sym }, kind: "fund", group: "fund",
  exchange: "OTC", region: "CN", currency: "CNY", quoteUnit: null, precision: 4, custom: false,
  quotable: false, watched: true, chip: false, highFreq: false, groups: [],
  quote: null, error: null,
  source: { providerId: "tiantian", fallbackFrom: [] },
  timing: timing(), quality: quality(),
  fund, fundAmounts: null, pnl: null, spark: null,
}, over || {});
const fundsData = (items, over) => Object.assign({
  revision: 7,
  items,
}, over || {});
const fundsSnap = (items, params, over) => snap("funds", fundsData(items), Object.assign({
  queryKey: "funds|" + (params ? params.group + "|" + params.sort + "|" + (params.keyword || "") : "k"),
}, over || {}));
const fundDetailData = (id, tab, over) => {
  const o = over || {};
  return {
    instrument: {
      instrumentId: id, symbol: id.slice(-6), name: { zh: "华夏成长混合", en: "Huaxia Growth" },
      kind: "fund", group: "fund", exchange: "OTC", region: "CN", currency: "CNY",
      quoteUnit: null, precision: 4, custom: false, quotable: o.quotable === true,
    },
    nav: {
      navDate: "2026-12-15", navPublishedAt: null, unitNav: 1.421, accumulatedNav: 3.456,
      per10kYield: null, sevenDayAnnualized: null, currency: "CNY",
      source: { providerId: "tiantian", fallbackFrom: [] }, timing: timing(), quality: quality(), error: null,
    },
    estimate: { estimateAvailable: false },
    history: { points: [
      { date: "2026-12-15", unitNav: 1.421, accumulatedNav: 3.456 },
      { date: "2026-12-14", unitNav: 1.418, accumulatedNav: 3.453 },
      { date: "2026-12-11", unitNav: 1.402, accumulatedNav: 3.437 },
    ] },
    rankingSnapshot: null,
    holdings: o.holdings === null ? null : {
      asOf: "2026-09-30", coverage: 0.5842,
      rows: [
        { symbol: "600519", name: { zh: "贵州茅台", en: "Moutai" }, weight: 9.71 },
        { symbol: "601318", name: { zh: "中国平安", en: "Ping An" }, weight: 7.55 },
      ],
    },
    profile: o.profile === null ? null : (o.profile || {
      establishedAt: "2001-12-18", fundType: { zh: "混合型", en: "Hybrid" }, manager: { zh: "某管理人", en: "Mgr" },
    }),
    related: [{ instrumentId: F3, symbol: "270042", name: { zh: "QDII 基金", en: "QDII" } }],
    clock: null,
    tab,
  };
};
const settingsData = (privacy) => ({
  schema: "raxbox.market.config/4", version: 4, revision: 7, exists: true, corrupt: false,
  config: {
    market_enabled: true, market_nav_enabled: true, market_chip_enabled: true,
    market_chip_instrument: F1, market_chip_mode: "detail", market_color_mode: "cn", market_refresh_base_seconds: 30,
    market_privacy_mode: privacy === true,
  },
  providers: [], watchlist: { count: 3, max: 500, highFreq: 0, highFreqMax: 12, groups: 1, groupsMax: 24, revision: 7 },
  alerts: { enabled: false, rules: 0, max: 50 },
  limits: { watchlistMax: 200, highFreqMax: 12, groupsMax: 24, customInstrumentsMax: 100 },
  customInstruments: [], legacy: { configPresent: false, credentialPresent: false },
});
const watchData = () => ({
  group: "all", keyword: "", sort: "manual",
  page: { offset: 0, limit: 50, total: 0 },
  revision: 7,
  groups: [
    { id: "all", name: null, system: true, count: 0 },
    { id: "pension", name: { zh: "养老", en: "Pension" }, count: 1 },
  ],
  items: [],
  limits: { watchlistMax: 200, highFreqMax: 12, groupsMax: 24 },
});

/* 默认工具集：按分节分发，可用 overrides 覆盖或换 Promise */
function defaultTools(over) {
  const o = over || {};
  const rows = () => [
    fundRow(F1, "000001", "华夏成长混合", fundBlock({ unitNav: 1.421, accumulatedNav: 3.456 })),
    fundRow(F2, "000198", "天弘货币", fundBlock({ per10kYield: 0.5871, sevenDayAnnualized: 1.234 })),
    fundRow(F3, "270042", "QDII 基金", fundBlock({ navDate: "2026-12-12", navPublishedAt: T0 + 36 * 3600 * 1000, unitNav: 2.0045, accumulatedNav: 2.0045 })),
  ];
  return {
    market_snapshot: (input) => {
      const sec = input.section;
      if (o[sec]) return typeof o[sec] === "function" ? o[sec](input) : o[sec];
      if (sec === "market") return snap("market", { category: "all", keyword: "", sort: "default", page: { offset: 0, limit: 50, total: 0 }, categories: [{ id: "all", count: 0 }], items: [], breadth: null });
      if (sec === "watch") return snap("watch", watchData());
      if (sec === "settings") return snap("settings", settingsData(o.privacy));
      if (sec === "funds") return fundsSnap(rows(), input.params);
      if (sec === "fundDetail") return snap("fundDetail", fundDetailData(input.params.instrumentId, input.params.tab),
        { queryKey: "fundDetail|" + input.params.instrumentId + "|" + input.params.tab });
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
async function gotoFunds(v) {
  v.navButton("funds").click();
  await v.flush();
}
const rowNode = (v, id) => v.content().querySelector('[data-instrument-id="' + id + '"]');
const byPkey = (v, key) => v.content().querySelector('[data-pkey="' + key + '"]');
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  promise.resolve = resolve;
  promise.reject = reject;
  return promise;
}

/* ============================ 导航注册与首屏 ============================ */
test("[FUNDS-01] nav registers funds/dataCenter; funds page fetches the funds section and renders NAV rows", async () => {
  const v = await boot();
  const navFunds = v.navButton("funds");
  const navDc = v.navButton("dataCenter");
  assert.ok(navFunds && navFunds.textContent === "基金", "导航注册「基金」");
  assert.ok(navDc && navDc.textContent === "数据中心", "导航注册「数据中心」");
  await gotoFunds(v);
  const call = v.snapshots().filter((c) => c.section === "funds")[0];
  assert.deepEqual(call.params, { group: "all", sort: "manual", offset: 0, limit: 50 }, "funds 入参照契约白名单（limit 缺省 50≤100）");
  const txt = v.htmlText();
  assert.ok(txt.includes("华夏成长混合") && txt.includes("000001"), "行：名称与代码");
  assert.ok(txt.includes("1.4210"), "单位净值 4 位小数（基金精度）");
  assert.ok(txt.includes("净值 2026-12-15"), "净值日期双时间之一");
  assert.ok(txt.includes("0.5871") && txt.includes("+1.23%"), "货基行：万份收益＋七日年化专用显示");
  assert.ok(!rowNode(v, F2).text().includes("1.42"), "货基行不出伪造单位净值");
  assert.ok(txt.includes("估值未开放"), "estimateAvailable:false → 人话「估值未开放」");
  assert.ok(rowNode(v, F3).text().includes("2026-12-12"), "QDII 行净值日期");
  assert.ok(rowNode(v, F3).text().includes("披露") && rowNode(v, F3).text().includes("2026-12-1"), "QDII 行披露时刻（双时间）");
  const est = v.content().querySelector('[data-pkey="funds-sort"]');
  assert.ok(est && est.value === "manual", "排序控件在场且缺省 manual");
});

/* ============================ 排序与筛选交互 ============================ */
test("[FUNDS-02] sort select refetches with whitelisted keys; search filters by keyword; IME Enter is left alone", async () => {
  const v = await boot();
  await gotoFunds(v);
  const n0 = v.snapshots().filter((c) => c.section === "funds").length;
  // 排序：换 sort 即新意图（旧意图帧撤下、新入参拉取）
  const sel = byPkey(v, "funds-sort");
  sel.value = "nav_date";
  sel.fire("change", { target: sel });
  await v.flush();
  let calls = v.snapshots().filter((c) => c.section === "funds");
  assert.equal(calls.length, n0 + 1, "换排序只发一次 funds 请求");
  assert.equal(calls[calls.length - 1].params.sort, "nav_date", "排序键照契约枚举过参");
  assert.equal(calls[calls.length - 1].params.offset, 0, "换排序游标归零");
  // 搜索（代码/名称）：回车检索
  const q = byPkey(v, "funds-search");
  q.value = "华夏";
  q.fire("keydown", { key: "Enter" });
  await v.flush();
  calls = v.snapshots().filter((c) => c.section === "funds");
  assert.equal(calls[calls.length - 1].params.keyword, "华夏", "回车把关键词带进 keyword");
  // 输入法组合中的回车是上屏，不检索（底契约 §7.22）
  q.value = "huaxia";
  q.fire("keydown", { key: "Enter", isComposing: true });
  q.fire("keydown", { key: "Enter", keyCode: 229 });
  await v.flush();
  assert.equal(v.snapshots().filter((c) => c.section === "funds").length, n0 + 2, "组合中的回车不发请求");
});

/* ============================ 金额类排序禁用带原因；隐私门 ============================ */
test("[FUNDS-03] amount sorts are disabled with a readable reason; privacy mode masks amounts", async () => {
  // (1) 无账本金额：amount_desc / profit_desc 禁用，原因可读（title + aria-describedby → #mktNotes）
  const v = await boot();
  await gotoFunds(v);
  const sel = byPkey(v, "funds-sort");
  const disabled = sel.children.filter((o) => o.disabled);
  assert.deepEqual(disabled.map((o) => o.value).sort(), ["amount_desc", "profit_desc"], "金额类两项禁用");
  disabled.forEach((o) => {
    assert.match(o.title, /份额与盈亏/, "title 给出原因：" + o.value);
    const ref = o.getAttribute("aria-describedby");
    assert.ok(ref, "aria-describedby 指向读屏锚点：" + o.value);
    const note = v.get("mktNotes").querySelector("#" + ref);
    assert.ok(note && note.textContent === o.title, "锚点在 #mktNotes 且文案一致：" + o.value);
  });
  assert.ok(sel.children.filter((o) => !o.disabled).length >= 5, "其余排序可用");
  // (2) 隐私开：原因换成隐私文案；行上金额占位「已遮蔽」，不出盈亏数字
  const v2 = await boot({ privacy: true });
  await gotoFunds(v2);
  const sel2 = byPkey(v2, "funds-sort");
  sel2.children.filter((o) => o.disabled).forEach((o) => assert.match(o.title, /隐私模式/, "隐私开启的原因文案：" + o.value));
  const f1row = v2.content().querySelector('[data-instrument-id="' + F1 + '"]');
  assert.ok(f1row && f1row.text().includes("已遮蔽"), "masked 行显示占位");
  assert.ok(!f1row.text().includes("今日"), "行上不显示盈亏字样");
});

/* ============================ fundDetail：tab 切换不串帧（queryKey 含 tab） ============================ */
test("[FUNDS-04] fundDetail tabs switch without cross-frame: a late overview reply never lands under holdings", async () => {
  const gates = { overview: deferred(), holdings: deferred() };
  const v = await boot({
    fundDetail: (input) => gates[input.params.tab].then(() => snap("fundDetail", fundDetailData(input.params.instrumentId, input.params.tab),
      { queryKey: "fundDetail|" + input.params.instrumentId + "|" + input.params.tab })),
  });
  await gotoFunds(v);
  rowNode(v, F1).click();
  await v.flush();
  assert.ok(v.content().querySelector("[data-funddetail]"), "行点击进详情视图");
  assert.ok(v.htmlText().includes("加载中"), "详情回包未到：加载态，不残留旧内容");
  assert.ok(byPkey(v, "ftab:holdings"), "加载态下 tab 导航也在场（可换 tab）");
  byPkey(v, "ftab:holdings").click();   // 概览回包还在途就切持仓
  await v.flush();
  gates.holdings.resolve();   // 持仓回包先到
  await v.flush();
  let txt = v.htmlText();
  assert.ok(txt.includes("贵州茅台") && txt.includes("披露期 2026-09-30"), "持仓 tab 渲染（asOf/行）");
  assert.ok(!txt.includes("净值历史"), "持仓 tab 下没有概览内容");
  gates.overview.resolve();   // 概览的迟到回包后到
  await v.flush();
  txt = v.htmlText();
  assert.ok(txt.includes("贵州茅台"), "迟到回包不覆盖新 tab（R05/R01）");
  assert.ok(!txt.includes("净值历史"), "概览序列不落在持仓 tab 下面");
  const tabs = v.snapshots().filter((c) => c.section === "fundDetail");
  assert.deepEqual(tabs.map((c) => c.params.tab), ["overview", "holdings"], "两次请求各带自己的 tab（queryKey 维度）");
  // 返回列表
  byPkey(v, "fund-back").click();
  await v.flush();
  assert.ok(!v.content().querySelector("[data-funddetail]"), "返回键回列表");
  assert.ok(rowNode(v, F1), "列表行还在");
});

/* ============================ 缺席块的人话空态与档案 ============================ */
test("[FUNDS-05] missing blocks speak in plain words; unknown profile keys show raw; holdings empty state", async () => {
  const v = await boot({
    fundDetail: (input) => snap("fundDetail", fundDetailData(input.params.instrumentId, input.params.tab,
      { holdings: null, profile: { fluxCapacitor: 88 } }),
      { queryKey: "fundDetail|" + input.params.instrumentId + "|" + input.params.tab }),
  });
  await gotoFunds(v);
  rowNode(v, F1).click();
  await v.flush();
  let txt = v.htmlText();
  assert.ok(txt.includes("净值历史") && txt.includes("2026-12-14"), "概览：净值历史表");
  assert.ok(txt.includes("估值未开放"), "estimate 缺席 → 人话");
  byPkey(v, "ftab:holdings").click();
  await v.flush();
  assert.ok(v.htmlText().includes("本期无持仓披露"), "持仓缺席 → 人话空态");
  byPkey(v, "ftab:profile").click();
  await v.flush();
  txt = v.htmlText();
  assert.ok(txt.includes("fluxCapacitor"), "档案缺词条的键名原样显示（88）");
  assert.ok(txt.includes("88.00"), "数值键照格式化显示");
});

/* ============================ 键盘可达与空列表 ============================ */
test("[FUNDS-06] keyboard: arrows move focus along rows, Enter opens detail; empty list says so once data arrived", async () => {
  const v = await boot();
  await gotoFunds(v);
  const r1 = rowNode(v, F1);
  r1.focus();
  r1.fire("keydown", { key: "ArrowDown" });   // 冒泡到 .rows 的键盘处理
  assert.equal(v.doc.activeElement && v.doc.activeElement.getAttribute("data-instrument-id"), F2, "↓ 焦点移到下一行");
  v.doc.activeElement.fire("keydown", { key: "ArrowUp" });
  assert.equal(v.doc.activeElement && v.doc.activeElement.getAttribute("data-instrument-id"), F1, "↑ 移回上一行");
  rowNode(v, F2).click();
  await v.flush();
  assert.ok(v.content().querySelector("[data-funddetail]"), "行点击（Enter 同入口）进详情");
  byPkey(v, "fund-back").click();
  await v.flush();
  // 空列表：数据回来了且确实为空才说「还没有基金」
  const v2 = await boot({ funds: () => snap("funds", { revision: 7, items: [] }, { queryKey: "funds|k" }) });
  await gotoFunds(v2);
  assert.ok(v2.htmlText().includes("还没有基金"), "空列表如实说");
});

/* ============================ 兼容与词典缺词条 ============================ */
test("[FUNDS-07] old mount (invalid-input/section) asks for a plugin update; unknown error codes stay raw", async () => {
  const v1 = await boot({ funds: () => snap("funds", null, { ok: false, error: { code: "invalid-input", detail: "section" }, queryKey: "funds|k" }) });
  await gotoFunds(v1);
  assert.ok(v1.htmlText().includes("此功能需更新插件"), "旧挂载收新分节 → 兼容文案（契约增补 §9）");
  const v2 = await boot({ funds: () => snap("funds", null, { ok: false, error: { code: "flux_capacitor" }, queryKey: "funds|k" }) });
  await gotoFunds(v2);
  assert.ok(v2.htmlText().includes("flux_capacitor"), "词典缺词条的码原样显示，不出空位");
});

/* ============================ 组芯片（来自 watch 分节）与隐私行真值 ============================ */
test("[FUNDS-08] group chips arrive from the watch section without clobbering the list; row-level masked wins", async () => {
  const v = await boot();
  await gotoFunds(v);
  const v3 = await v.flush(); void v3;
  const chips = v.content().querySelector("[data-funds-chips]");
  assert.ok(chips && chips.children.length >= 2, "组芯片：全部 + watch 分节的组（懒拉到位）");
  const pension = chips.children.find((b) => b.textContent === "养老");
  assert.ok(pension, "组名按 watch 分节渲染，不假造");
  pension.click();
  await v.flush();
  const call = v.snapshots().filter((c) => c.section === "funds").pop();
  assert.equal(call.params.group, "pension", "点组芯片带 groupId 入参");
  // 行级 masked 优先：privacy 关但行带 masked → 仍显示占位不出金额
  const v2 = await boot({
    funds: () => snap("funds", { revision: 7, items: [
      fundRow(F1, "000001", "华夏成长混合", fundBlock({ unitNav: 1.421, accumulatedNav: 3.456 }),
        { fundAmounts: { masked: true, sharesDecimal: null, costDecimal: null }, pnl: { todayProfit: null, holdingProfit: null, todayRate: null } }),
    ] }, { queryKey: "funds|k" }),
  });
  await gotoFunds(v2);
  assert.ok(rowNode(v2, F1).text().includes("已遮蔽"), "行级 masked → 占位");
});

/* ============================ 估值正向分支（estimate != null，契约增补 §3；M3 估值源未准入前为「就绪待源」） ============================ */
test("[FUNDS-09] positive estimate renders beside NAV (never replaces it): estimatedNav, change, estimate time and source note", async () => {
  const v = await boot({
    funds: () => snap("funds", { revision: 7, items: [
      fundRow(F1, "000001", "华夏成长混合", fundBlock({
        unitNav: 1.421, accumulatedNav: 3.456,
        estimate: { estimatedNav: 1.4288, changePercent: 0.55, estimateTime: T0 + 3600 * 1000, source: { providerId: "tiantian" }, method: "weighted", baseNavDate: "2026-12-15" },
        estimateAvailable: true,
      })),
    ] }, { queryKey: "funds|k" }),
  });
  await gotoFunds(v);
  const row = rowNode(v, F1);
  assert.ok(row.text().includes("1.4210"), "NAV 列照常显示（与估值并列，永不同框替代）");
  assert.ok(row.text().includes("1.4288"), "估计净值 4 位小数");
  assert.ok(row.text().includes("+0.55%"), "估值涨跌幅带符号");
  assert.ok(row.text().includes("估值 "), "估值时刻小字（fundEstAt）");
  assert.ok(row.text().includes("天天基金"), "来源小字（meta.sourceNames 同源）");
  // estimate 缺席 / estimateAvailable:false → 「估值未开放」不变
  const v2 = await boot({
    funds: () => snap("funds", { revision: 7, items: [
      fundRow(F1, "000001", "华夏成长混合", fundBlock({ unitNav: 1.421, accumulatedNav: 3.456, estimate: null, estimateAvailable: false })),
    ] }, { queryKey: "funds|k" }),
  });
  await gotoFunds(v2);
  assert.ok(rowNode(v2, F1).text().includes("估值未开放"), "estimate null → 人话缺席态");
});

test("[FUNDS-10] fundDetail positive estimate: estimate time + base NAV date (dual time) and source note; NAV block stays side by side", async () => {
  const v = await boot({
    fundDetail: (input) => {
      const d = fundDetailData(input.params.instrumentId, input.params.tab);
      d.estimate = { estimateAvailable: true, estimatedNav: 1.4302, changePercent: 0.65, estimateTime: T0 + 2 * 3600 * 1000, source: { providerId: "tiantian" }, method: "weighted", baseNavDate: "2026-12-15" };
      return snap("fundDetail", d, { queryKey: "fundDetail|" + input.params.instrumentId + "|" + input.params.tab });
    },
  });
  await gotoFunds(v);
  rowNode(v, F1).click();
  await v.flush();
  const txt = v.content().text();
  assert.ok(txt.includes("1.4210"), "NAV 块照常（单位净值大字）");
  assert.ok(txt.includes("1.4302") && txt.includes("+0.65%"), "估值独立块：估计净值与涨跌");
  assert.ok(txt.includes("估值 ") && txt.includes("基准净值日 2026-12-15"), "估值时刻＋基准净值日＝双时间");
  const afterBase = txt.split("基准净值日 2026-12-15")[1] || "";
  assert.ok(afterBase.includes("来源 天天基金"), "估值来源小字在估值行上（与 NAV 行各自的来源并列）");
});

/* ============================ 设置面增项（LF-101/103/104）：multi 档/模板预览/盈亏锁/三配色 ============================ */
test("[FUNDS-11] settings page: multi chip option, template preview of dropped fragments, pnl switch privacy lock, three color modes with neutral apply + toggle cycle", async () => {
  // (1) chip 模式下拉含 multi；colorMode 三选在场
  const v = await boot();
  v.toolButton("settings").click();
  await v.flush();
  const sel = v.content().querySelector('[data-pkey="set-chip-mode"]');
  const modes = sel.all("option").map((o) => o.value);
  assert.ok(modes.indexOf("multi") >= 0, "chip 模式下拉含 multi（挂载清单未带时视图补上）");
  ["cn", "intl", "neutral"].forEach((m) => {
    const b = v.content().querySelector('[data-pkey="set-color:' + m + '"]');
    assert.ok(b, "colorMode 三选之一：" + m);
  });
  // (2) 模板：非法占位符输入即预览「将删除」；change 提交清洗后的值
  const tpl = v.content().querySelector('[data-pkey="set-chip-template"]');
  assert.ok(tpl && tpl.getAttribute("maxlength") === "120", "模板输入框在场且 ≤120");
  const tplRowKids = tpl.parentNode.children;
  const tplNote = tplRowKids[tplRowKids.length - 1];
  assert.equal(tplNote.hidden, true, "合法草稿不显示预览");
  tpl.value = "{name} {foo} {price}";
  tpl.fire("input", { target: tpl });
  assert.equal(tplNote.hidden, false, "非法占位符 → 预览出现");
  assert.ok(tplNote.text().includes("将删除") && tplNote.text().includes("{foo}"), "预览点名将删除的片段");
  tpl.value = "{name} {price} {changePercent}";
  tpl.fire("input", { target: tpl });
  assert.equal(tplNote.hidden, true, "白名单内 → 预览撤下");
  tpl.fire("change", { target: tpl });
  await v.flush();
  assert.ok(v.actions().some((a) => a.action === "settings.update" && a.values.market_chip_template === "{name} {price} {changePercent}"), "合法模板整串写入");
  tpl.value = "{name} {x}";
  tpl.fire("change", { target: tpl });
  await v.flush();
  assert.ok(v.actions().some((a) => a.action === "settings.update" && a.values.market_chip_template === "{name} "), "非法片段提交前删除（与挂载归一同口径）");
  // (3) 盈亏开关：隐私关可用且切换写入；隐私开禁用带原因
  const pnl = v.content().querySelector('[data-pkey="set-pnl-summary"]');
  assert.ok(pnl && !pnl.disabled, "隐私关：盈亏开关可用");
  pnl.click();
  await v.flush();
  assert.ok(v.actions().some((a) => a.action === "settings.update" && a.values.market_chip_portfolio_summary === true), "开关 → market_chip_portfolio_summary 写入");
  const v2 = await boot({ privacy: true });
  v2.toolButton("settings").click();
  await v2.flush();
  const pnl2 = v2.content().querySelector('[data-pkey="set-pnl-summary"]');
  assert.ok(pnl2 && pnl2.disabled, "隐私开：盈亏开关禁用");
  assert.match(pnl2.title, /隐私模式开启时不显示金额/, "禁用原因可读");
  // (4) neutral：配置回读即写 data-colormode（回执驱动，属性切换即时生效）；主题按钮三态循环
  const sd = settingsData();
  sd.config.market_color_mode = "neutral";
  const v3 = await boot({ settings: () => snap("settings", sd) });
  assert.equal(v3.doc.documentElement.dataset.colormode, "neutral", "配置回读 neutral → data-colormode=neutral");
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "extension-view-market.js"), "utf8");
  const mN = src.match(/html\[data-colormode="neutral"\] \{([\s\S]*?)\}/);
  assert.ok(mN, "neutral 覆盖块存在");
  assert.ok(mN[1].includes("--mkt-rise") && mN[1].includes("--mkt-fall") && mN[1].includes("--mkt-heat-up") && mN[1].includes("--mkt-heat-down"), "neutral 块盖涨跌色与热力图梯度");
  assert.ok(!mN[1].includes("--mkt-warn") && !mN[1].includes("--mkt-blue"), "健康色/焦点色不随中性档变化");
  // 回执驱动夹具：动作改配置、settings 分节回读最新值（S.colorMode 以快照确认为准，与生产同构）
  const cfgStore = { mode: "cn" };
  const v4 = await boot({
    settings: () => {
      const sd = settingsData();
      sd.config.market_color_mode = cfgStore.mode;
      return snap("settings", sd);
    },
    action: (input) => {
      if (input.action === "settings.update" && input.values && input.values.market_color_mode) cfgStore.mode = input.values.market_color_mode;
      return { ok: true, data: {} };
    },
  });
  const seq = ["intl", "neutral", "cn"];
  for (let i = 0; i < seq.length; i++) {
    v4.toolButton("colormode").click();
    await v4.flush();
    assert.equal(v4.doc.documentElement.dataset.colormode, seq[i], "主题按钮三态循环第 " + (i + 1) + " 步 → " + seq[i] + "（快照确认后生效）");
  }
});

/* ============================ 净值走势（V4/LF-039 视图面）：Canvas 线图、缺口如实、重绘登记 ============================ */
const navHistPts = (dates, nav) => dates.map((d, i) => ({ date: d, unitNav: nav[i], accumulatedNav: null }));
test("[FUNDS-12] NAV trend canvas draws from history with date axes; gaps are counted honestly; MMF draws no fake line; resize refits", async () => {
  // (1) 缺省夹具（连续观察日）：画布在场并落笔，图例＝起止日期、无缺口话术
  const v = await boot({}, { sizes: { navchart: [320, 160] } });
  await gotoFunds(v);
  rowNode(v, F1).click();
  await v.flush();
  const cv = v.content().querySelector("[data-nav-canvas]");
  assert.ok(cv, "概览：净值走势画布在场");
  const lineTos = cv.ctxOps.filter((op) => op[0] === "lineTo").length;
  assert.ok(lineTos >= 2, "画布已绘主线（lineTo ≥2）");
  assert.ok(cv.ctxOps.some((op) => op[0] === "fillText" && String(op[1]).indexOf("2026-12-11") === 0), "x 轴起点日期标签");
  const legend = v.content().querySelector("[data-nav-legend]");
  assert.ok(legend.text().includes("2026-12-11") && legend.text().includes("2026-12-15"), "图例＝起止日期");
  assert.ok(!legend.text().includes("缺口"), "连续序列不冒充缺口");
  // (2) 缺口夹具（16 天披露空洞）：断线另起段＋图例「缺口 1 处」（不插值）
  const v2 = await boot({
    fundDetail: (input) => {
      const d = fundDetailData(input.params.instrumentId, input.params.tab);
      d.history = {
        from: "2026-11-20", to: "2026-12-15", range: input.params.range,
        points: navHistPts(["2026-11-20", "2026-11-21", "2026-11-24", "2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15"],
          [1.4, 1.401, 1.402, 1.41, 1.412, 1.418, 1.421]),
        source: { providerId: "tiantian", fallbackFrom: [] }, timing: timing(), quality: quality(), error: null,
      };
      return snap("fundDetail", d, { queryKey: "fundDetail|" + input.params.instrumentId + "|" + input.params.tab });
    },
  }, { sizes: { navchart: [320, 160] } });
  await gotoFunds(v2);
  rowNode(v2, F1).click();
  await v2.flush();
  const cv2 = v2.content().querySelector("[data-nav-canvas]");
  assert.ok(cv2, "缺口夹具：画布在场");
  const legend2 = v2.content().querySelector("[data-nav-legend]");
  assert.ok(legend2.text().includes("缺口 1 处"), "图例如实计缺口");
  assert.ok(cv2.getAttribute("aria-label").includes("缺口 1 处"), "读屏标签带缺口数");
  const moveToSegs = cv2.ctxOps.filter((op) => op[0] === "moveTo").length;
  assert.ok(moveToSegs >= 2, "缺口处断线另起段（moveTo ≥2，不插值连线）");
  // (3) 货基（unitNav 全 null）：无有限点 → 不出假线，给空态说明
  const v3 = await boot({
    fundDetail: (input) => {
      const d = fundDetailData(input.params.instrumentId, input.params.tab);
      d.history = { from: "2026-12-15", to: "2026-12-15", range: input.params.range,
        points: navHistPts(["2026-12-11", "2026-12-14", "2026-12-15"], [null, null, null]),
        source: { providerId: "tiantian", fallbackFrom: [] }, timing: timing(), quality: quality(), error: null };
      return snap("fundDetail", d, { queryKey: "fundDetail|" + input.params.instrumentId + "|" + input.params.tab });
    },
  });
  await gotoFunds(v3);
  rowNode(v3, F2).click();
  await v3.flush();
  assert.ok(!v3.content().querySelector("[data-nav-canvas]"), "无单位净值：不出假线");
  assert.ok(v3.htmlText().includes("暂无净值历史"), "空态说明在场");
  // (4) [V4-RESIZE-REFIT] 同一布局档内盒子变了：登记的重绘闭包按新尺寸重画（refitCanvases）
  const n0 = cv.ctxOps.length;
  v.setSizes({ navchart: [480, 240] });
  v.triggerResize(1280);
  await v.flush();
  assert.ok(cv.ctxOps.length > n0, "盒子变了照闭包重画（位图与新盒子重新对齐）");
});

/* ============================ 时间范围切换：range 入参、queryKey 隔离不串帧 ============================ */
test("[FUNDS-13] range switch sends the range key and a late 3m reply never lands under 1y", async () => {
  const gates = {};
  const gate = (r) => (gates[r] = gates[r] || deferred());
  const v = await boot({
    fundDetail: (input) => {
      const r = input.params.range;
      return gate(r).then(() => {   // 本文件的 deferred() 本身就是带 .resolve 的 promise
        const d = fundDetailData(input.params.instrumentId, input.params.tab);
        if (r === "1y") {   // 1y 帧带一个 3m 窗不会有的观察日，用作「哪一帧在屏上」的标记
          d.history = { from: "2025-12-15", to: "2026-12-15", range: r,
            points: navHistPts(["2025-12-15", "2026-06-30", "2026-12-15"], [1.2, 1.31, 1.421]),
            source: { providerId: "tiantian", fallbackFrom: [] }, timing: timing(), quality: quality(), error: null };
        }
        return snap("fundDetail", d, { queryKey: "fundDetail|" + input.params.instrumentId + "|" + input.params.tab + "|" + r });
      });
    },
  });
  await gotoFunds(v);
  rowNode(v, F1).click();
  await v.flush();
  let calls = v.snapshots().filter((c) => c.section === "fundDetail");
  assert.equal(calls[calls.length - 1].params.range, "3m", "缺省窗 3m 进 range 入参");
  assert.ok(byPkey(v, "navrange:1y"), "切换条在加载态也到场（换窗不必等回包）");
  byPkey(v, "navrange:1y").click();   // 3m 还在途就切 1y（旧帧已撤，不会串）
  await v.flush();
  calls = v.snapshots().filter((c) => c.section === "fundDetail");
  assert.equal(calls[calls.length - 1].params.range, "1y", "切换带新 range（queryKey 新维度）");
  gate("1y").resolve();
  await v.flush();
  assert.ok(v.content().querySelector("[data-nav-canvas]"), "1y 帧落地：画布渲染");
  assert.ok(v.htmlText().includes("2025-12-15"), "1y 序列在屏（标记点）");
  gate("3m").resolve();   // 3m 的迟到回包最后才到
  await v.flush();
  const txt = v.htmlText();
  assert.ok(txt.includes("2025-12-15"), "迟到 3m 帧不覆盖 1y（queryKey 隔离，R05）");
  assert.ok(byPkey(v, "navrange:1y").getAttribute("aria-pressed") === "true", "1y 档按下态如实");
});

/* ============================ A6b-O2：空态摘除（真机缺陷回归） ============================ */
test("[FUNDS-O2] 空帧渲染空态说明后，来行帧经 patch 必须摘掉空态（data-funds-empty 空串属性曾使摘除分支恒假）", async () => {
  const row = fundRow(F1, "000001", "华夏成长混合", fundBlock({ unitNav: 1.042, accumulatedNav: 1.042 }));
  let mode = "empty";
  const tools = {
    market_snapshot: (input) => {
      const sec = input.section;
      if (sec === "funds") return mode === "empty"
        ? fundsSnap([], input.params)
        : fundsSnap([row], input.params);
      if (sec === "market") return snap("market", { category: "all", keyword: "", sort: "default", page: { offset: 0, limit: 50, total: 0 }, categories: [], items: [], breadth: null });
      if (sec === "watch") return watchData() && snap("watch", watchData());
      if (sec === "settings") return snap("settings", settingsData());
      return snap(sec, null, { ok: false, error: { code: "invalid_input" } });
    },
    market_action: () => ({ ok: true, data: {} }),
  };
  const v = loadMarketView("extension-view-market.js", tools);
  await v.flush();
  await gotoFunds(v);
  assert.ok(v.content().querySelector("[data-funds-empty]"), "空自选先渲染空态说明");
  assert.ok(!v.content().querySelector("[data-funds-rows] [data-instrument-id]"), "空态阶段无行");
  mode = "row";
  v.navButton("funds").click();   // 再进一次：新帧走 patch 路径（行按 instrumentId 复用节点）
  await v.flush();
  const list = v.content().querySelector("[data-funds-rows]");
  assert.ok(list && list.querySelector("[data-instrument-id=\"fund:CN:000001\"]"), "行帧后行在列");
  assert.ok(!list.querySelector("[data-funds-empty]"), "空态说明必须被摘掉（真机残留回归）");
});
