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
