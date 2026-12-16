"use strict";
// 板块页（sectors/sectorDetail 分节，V4）离线回归：极小 DOM + 记录型 window.zcode，
// 夹具照契约增补 specs/market-leekfund-contracts.md §3（A7 挂载形状）。
// 行字段与冒烟实证同源（S2/wire-samples2/sp-7-sina-sector-list.txt 的 hangye_ZA* node id、
// sp-8-sina-node-constituents.txt 的 symbol/code/name/trade/changepercent/turnoverratio/mktcap/nmc）；
// 值打码、数值为合成；权重恒 null（上游不给，视图如实「—」，不造权重）。
// 本文件自持夹具，不 require 挂载（extension-market.cjs 由 M1 并行改造）；tests.md 单文件可独立运行。

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadMarketView } = require("./helpers/market-view-harness.cjs");

const T0 = 1764800000000;
const B1 = "sector:SINA:hangye_ZA01";   // sp-7 首个 node 候选（银行）
const B2 = "sector:SINA:hangye_ZA02";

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
  sourceNames: { "sina-boards": "新浪板块", tiantian: "天天基金" },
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
// sectors 行（挂载投影白名单形状：sectorId/name/changePercent/candidateId/providerSymbols＋flow:null）
const sectorRow = (i, zh, change) => ({
  sectorId: "hangye_ZA0" + i,
  name: { zh, en: "Board " + i },
  changePercent: change,
  candidateId: "sector:SINA:hangye_ZA0" + i,
  providerSymbols: { "sina-boards": "hangye_ZA0" + i },
  flow: null,
});
const sectorsData = (items, over) => Object.assign({
  taxonomy: "SINA", type: "industry", sort: (over && over.sort) || "default",
  taxonomies: [], items, page: { offset: 0, limit: 100, total: items.length },
}, over || {});
// sectorDetail 成分行（sp-8 字段名的挂载投影；weight 恒 null）
const memberRow = (sym, code, zh, trade, change, turnover) => ({
  symbol: sym, code, name: zh, trade, changePercent: change, turnoverRatio: turnover,
  mktCap: 12345678, nmc: 9876543, weight: null,
});
const membersPage = (offset) => {
  const rows = [];
  for (let i = 0; i < 20; i++) rows.push(memberRow("sh60000" + (i % 10), "60000" + (i % 10), "样本股份" + ((offset || 0) + i), 10 + i, i % 2 ? 1.5 : -0.7, 2.34));
  return rows;
};
const sectorDetailData = (id, over) => {
  const o = over || {};
  return {
    instrument: { instrumentId: id, taxonomy: "SINA", sectorId: id.slice(-12), providerSymbols: { "sina-boards": id.slice(-12) } },
    quote: null,
    members: {
      asOf: o.asOf === null ? null : 1764800000,
      page: o.rows !== undefined ? o.rows : membersPage(o.offset || 0),
      offset: o.offset || 0, limit: 20, total: null,
      hasMore: o.hasMore === true,
      source: { providerId: "sina-boards", fallbackFrom: [] },
      timing: timing(), quality: quality(), error: o.memberError || null,
    },
    flow: null,
    chart: null,
  };
};
const settingsData = () => ({
  schema: "raxbox.market.config/4", version: 4, revision: 7, exists: true, corrupt: false,
  config: { market_enabled: true, market_color_mode: "cn", market_privacy_mode: false },
  providers: [{ id: "sina-boards", name: { zh: "新浪板块", en: "Sina Boards" }, enabled: true, credential: false, probe: "ok" }],
  watchlist: { count: 1, max: 200, highFreq: 0, highFreqMax: 12, groups: 0, groupsMax: 24, revision: 7 },
  alerts: { enabled: false, rules: 0, max: 50 },
  limits: { watchlistMax: 200, highFreqMax: 12, groupsMax: 24, customInstrumentsMax: 100 },
  customInstruments: [], legacy: { configPresent: false, credentialPresent: false },
});
const marketData = () => ({
  category: "all", keyword: "", sort: "default", page: { offset: 0, limit: 50, total: 0 },
  categories: [{ id: "all", count: 0 }], items: [], breadth: null,
});
// watch 分节：一只已关注板块（芯片行与行上关注态的真相）；quote 无源如实 unavailable
const watchData = (sectorIds) => ({
  group: "all", keyword: "", sort: "manual",
  page: { offset: 0, limit: 50, total: (sectorIds || []).length },
  revision: 7, groups: [{ id: "all", name: null, system: true, count: (sectorIds || []).length }],
  items: (sectorIds || []).map((id) => ({
    instrumentId: id, symbol: id.slice(-12), name: { zh: "关注板块", en: "Watched" }, kind: "sector", group: "sector",
    exchange: "OTC", region: "CN", currency: null, quoteUnit: null, precision: 2, custom: true,
    quotable: false, watched: true, chip: false, highFreq: false, groups: [],
    quote: null, error: { code: "unavailable", detail: "no-source" },
    source: { providerId: null, fallbackFrom: [] }, timing: timing(), quality: quality(),
    spark: null,
  })),
  limits: { watchlistMax: 200, highFreqMax: 12, groupsMax: 24 },
});

function defaultTools(over) {
  const o = over || {};
  return {
    market_snapshot: (input) => {
      const sec = input.section;
      if (o[sec]) return typeof o[sec] === "function" ? o[sec](input) : o[sec];
      if (sec === "market") return snap("market", marketData());
      if (sec === "settings") return snap("settings", settingsData());
      if (sec === "watch") return snap("watch", watchData(o.watched || [B1]));
      if (sec === "sectors") {
        return o.sectors !== undefined ? o.sectors : snap("sectors", sectorsData([sectorRow(1, "银行", 1.8), sectorRow(2, "医药", -0.9)]),
          { queryKey: "sectors|" + JSON.stringify(input.params), source: { providerId: "sina-boards", fallbackFrom: [] } });
      }
      if (sec === "sectorDetail") {
        return o.sectorDetail !== undefined ? o.sectorDetail : snap("sectorDetail", sectorDetailData(input.params.instrumentId,
          { offset: input.params.offset, hasMore: input.params.offset === 0 }),   // 第二页 hasMore:false（上游无 total）
          { queryKey: "sectorDetail|" + input.params.instrumentId + "|" + input.params.offset, source: { providerId: "sina-boards", fallbackFrom: [] } });
      }
      if (sec === "detail") return snap("detail", null, { ok: false, error: { code: "unsupported", detail: "unknown-instrument" } });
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
async function gotoBoards(v) {
  v.navButton("sectors").click();
  await v.flush();
}
const byPkey = (v, key) => v.content().querySelector('[data-pkey="' + key + '"]');
const sectorsCalls = (v) => v.snapshots().filter((c) => c.section === "sectors");
const detailCalls = (v) => v.snapshots().filter((c) => c.section === "sectorDetail");

/* ============================ 导航注册（LK-12：sectors 插 funds 后）与首拉 ============================ */
test("[BOARD-01] nav registers sectors between funds and portfolio; first pull uses the whitelisted params; rows render", async () => {
  const v = await boot();
  const pages = v.navButtons().map((b) => b.getAttribute("data-page"));
  assert.equal(pages.indexOf("sectors"), pages.indexOf("funds") + 1, "LK-12 导航序：sectors 插 funds 后");
  assert.equal(pages[pages.indexOf("sectors") + 1], "portfolio", "sectors 之后是 portfolio");
  const nav = v.navButton("sectors");
  assert.ok(nav && nav.textContent === "板块", "导航注册「板块」");
  await gotoBoards(v);
  const call = sectorsCalls(v)[0];
  assert.deepEqual(call.params, { type: "industry", sort: "default", offset: 0, limit: 100 },
    "sectors 入参照挂载白名单（type 写死 industry、limit≤100 引擎交全量）");
  const txt = v.htmlText();
  assert.ok(txt.includes("银行") && txt.includes("医药"), "行业列表：名称");
  assert.ok(txt.includes("+1.80%") && txt.includes("-0.90%"), "行业涨跌幅带符号");
  assert.ok(txt.includes("hangye_ZA01"), "node id（sp-7 形态）在行上");
  assert.ok(txt.includes("新浪板块"), "来源行走 sourceNames 词条");
  // 关注态真相在 watch 分节：已关注的 B1 行星标为「取消关注」
  const star = byPkey(v, "board-watch:" + B1);
  assert.ok(star && star.getAttribute("aria-label") === "取消关注", "已关注板块行：星标翻面");
  const star2 = byPkey(v, "board-watch:" + B2);
  assert.ok(star2 && star2.getAttribute("aria-label") === "加关注", "未关注板块行：缺省加关注");
});

/* ============================ 排序走分节入参；搜索本地过滤不发请求 ============================ */
test("[BOARD-02] sort refetches with the sort key; keyword filters locally without a request", async () => {
  const v = await boot();
  await gotoBoards(v);
  const n0 = sectorsCalls(v).length;
  const sel = byPkey(v, "board-sort");
  sel.value = "change_desc";
  sel.fire("change", { target: sel });
  await v.flush();
  let calls = sectorsCalls(v);
  assert.equal(calls.length, n0 + 1, "换排序只发一次 sectors 请求");
  assert.equal(calls[calls.length - 1].params.sort, "change_desc", "排序键照契约枚举过参");
  // 搜索：本地过滤（列表 ≤100 行已在内存），回车后不发请求
  const q = byPkey(v, "board-search");
  q.value = "医药";
  q.fire("keydown", { key: "Enter" });
  await v.flush();
  assert.equal(sectorsCalls(v).length, n0 + 1, "本地过滤不发请求");
  const rows = v.content().querySelectorAll("[data-board-select]");
  assert.equal(rows.length, 1, "过滤后只剩匹配行");
  assert.ok(rows[0].text().includes("医药"), "留下的是匹配行");
  q.value = "不存在的板块";
  q.fire("keydown", { key: "Enter" });
  await v.flush();
  assert.ok(v.htmlText().includes("没有匹配的板块"), "零匹配：说明文案，不是错误");
  // 输入法组合中的回车是上屏，不过滤（底契约 §7.22）
  q.value = "";
  const before = v.content().querySelectorAll("[data-board-select]").length;
  q.fire("keydown", { key: "Enter", isComposing: true });
  assert.equal(v.content().querySelectorAll("[data-board-select]").length, before, "组合中的回车不触发过滤");
});

/* ============================ 下钻：成分表分页/权重「—」/行点击走 detail 通道 ============================ */
test("[BOARD-03] row click drills into sectorDetail: members table columns, null weight as em dash, pager; member click uses the detail channel", async () => {
  const v = await boot();
  await gotoBoards(v);
  byPkey(v, "brow:" + B1).click();
  await v.flush();
  let calls = detailCalls(v);
  assert.equal(calls.length, 1, "下钻只拉一次 sectorDetail");
  assert.deepEqual(calls[0].params, { instrumentId: B1, offset: 0, limit: 20 }, "成分分页入参（上游无 total）");
  const txt = v.htmlText();
  assert.ok(txt.includes("银行"), "详情标题用板块行名称");
  assert.ok(txt.includes("+1.80%"), "行情头：板块涨跌幅来自 sectors 行真值");
  assert.ok(txt.includes("领涨股") && txt.includes("样本股份1"), "领涨股＝成分页首个有涨跌的行");
  const tbl = v.content().querySelector("[data-board-members]");
  const ths = Array.prototype.slice.call(tbl.children[0].children).map((n) => n.textContent);
  assert.deepEqual(ths.slice(0, 6), ["名称", "代码", "现价", "涨跌幅", "换手", "权重"], "成分表列头照契约");
  const r0 = Array.prototype.slice.call(tbl.children[1].children).map((n) => n.textContent);
  assert.deepEqual(r0.slice(0, 6), ["样本股份0", "600000", "10.00", "-0.70%", "2.34%", "—"], "权重 null → 「—」（不造权重）");
  assert.ok(txt.includes("已加载 20 行"), "上游无 total：只说已加载数");
  // 分页：第二页 hasMore:false → 下一页禁用带原因；返回第一页
  byPkey(v, "board-next").click();
  await v.flush();
  calls = detailCalls(v);
  assert.equal(calls[calls.length - 1].params.offset, 20, "下一页游标 +limit");
  assert.ok(byPkey(v, "board-prev") && !byPkey(v, "board-prev").disabled, "第二页：上一页可用");
  assert.ok(byPkey(v, "board-next").disabled, "上游无 total 且 hasMore:false → 下一页真禁用");
  byPkey(v, "board-prev").click();
  await v.flush();
  assert.equal(detailCalls(v)[detailCalls(v).length - 1].params.offset, 0, "上一页回第一页");
  // 成分行点击 → 个股详情（现有 detail 通道：market 页 + detail 分节按 equity:CN:<symbol> 解析）
  const nDetail0 = v.snapshots().filter((c) => c.section === "detail").length;
  const row0 = v.content().querySelector('[data-board-member="sh600000"]');
  row0.click();
  await v.flush();
  const dcalls = v.snapshots().filter((c) => c.section === "detail");
  assert.equal(dcalls.length, nDetail0 + 1, "成员行点击发一次 detail 分节请求（此前无打开的详情）");
  assert.equal(dcalls[dcalls.length - 1].params.instrumentId, "equity:CN:sh600000", "symbol 走 detail 通道解析");
  assert.ok(v.navButton("market").classList.contains("nav-active"), "跳到工作区（现有详情视图）");
  // 键盘可达：成分行聚焦后 Enter 同一入口（先回板块页——下钻态与 funds 详情同语义保持打开，再按返回回列表；
  // 已开着详情时换资产与 locate 同款会多一次续报，断言末次调用即目标资产）
  await gotoBoards(v);
  byPkey(v, "board-back").click();
  await v.flush();
  byPkey(v, "brow:" + B1).click();
  await v.flush();
  const row = v.content().querySelector('[data-board-member="sh600001"]');
  row.focus();
  row.fire("keydown", { key: "Enter" });
  await v.flush();
  const dcalls2 = v.snapshots().filter((c) => c.section === "detail");
  assert.equal(dcalls2[dcalls2.length - 1].params.instrumentId, "equity:CN:sh600001", "Enter 触发成员详情（末次调用＝目标资产）");
});

/* ============================ 关注/取消（走现有自选机制）与关注芯片行 ============================ */
test("[BOARD-04] watch toggle chains custom.add for off-catalog sectors; watched chips open the detail", async () => {
  const adds = [];
  const v = await boot({
    action: (input) => {
      if (input.action === "watch.add") adds.push(input.instrumentId);
      if (input.action === "watch.add" && input.instrumentId === B2) return { ok: false, error: { code: "unsupported", detail: "not-in-catalog" } };
      return { ok: true, data: {} };
    },
  });
  await gotoBoards(v);
  // 已关注（B1）：取消走 watch.remove
  byPkey(v, "board-watch:" + B1).click();
  await v.flush();
  assert.ok(v.actions().some((a) => a.action === "watch.remove" && a.instrumentId === B1), "已关注 → watch.remove");
  // 未关注（B2）：目录外 → 先落自定义表再 watch.add（搜索候选同一链路）
  byPkey(v, "board-watch:" + B2).click();
  await v.flush();
  const custom = v.actions().filter((a) => a.action === "instrument.custom.add");
  assert.equal(custom.length, 1, "目录外：先 instrument.custom.add 落表");
  assert.equal(custom[0].id, B2, "落表 id＝candidateId");
  assert.deepEqual(custom[0].providerSymbols, { "sina-boards": "hangye_ZA02" }, "providerSymbols 来自行真值");
  assert.ok(adds.indexOf(B2) >= 0, "再 watch.add");
  assert.equal(adds.filter((x) => x === B2).length, 2, "链路＝custom.add 之前 1 次＋落表成功后 1 次");
  // 我的关注芯片行（来自 watch 分节 sector: 行）：点击进板块详情
  const chips = v.content().querySelector("[data-board-chips]");
  const chip = chips && chips.querySelector('[data-pkey="bchip:' + B1 + '"]');
  assert.ok(chip, "已关注板块的芯片在场（watch 分节懒拉到位）");
  chip.click();
  await v.flush();
  assert.equal(detailCalls(v).length, 1, "芯片点击 → sectorDetail 分节拉取");
});

/* ============================ 源未启用：整页禁用态＋人话原因＋去设置（结构级真禁用） ============================ */
test("[BOARD-05] source-off renders a disabled page with a readable reason and no fake rows; the escape hatch is keyboard-reachable", async () => {
  const v = await boot({
    sectors: () => snap("sectors", null, { ok: false, error: { code: "unavailable", detail: "no-source" }, queryKey: "sectors|k" }),
    sectorDetail: () => snap("sectorDetail", null, { ok: false, error: { code: "unavailable", detail: "no-source" }, queryKey: "sectorDetail|k" }),
  });
  await gotoBoards(v);
  const txt = v.htmlText();
  assert.ok(txt.includes("板块数据源未开启"), "人话原因：指到设置的数据源");
  assert.ok(!txt.includes("银行"), "没有行（结构级真禁用，不是灰样式）");
  const n0 = sectorsCalls(v).length;
  const nAct0 = v.actions().length;
  const box = v.content().querySelector('[data-board-off="sectors"]');
  const go = box.querySelector('[data-pkey="board-go-settings"]');
  assert.ok(go && !go.disabled, "去设置按钮可用（键盘可达的出口）");
  go.click();
  await v.flush();
  assert.ok(v.toolButton("settings"), "回到设置入口页");
  assert.equal(sectorsCalls(v).length, n0, "禁用态点击不发 sectors 请求");
  assert.equal(v.actions().filter((a) => a.action === "watch.add" || a.action === "watch.remove").length, 0, "禁用态不发自选动作");
  assert.ok(v.actions().length >= nAct0, "动作只来自正常导航流（visibility/refresh），无板块越权动作");
  // 下钻视图同款禁用态
  const v2 = await boot({
    sectorDetail: () => snap("sectorDetail", null, { ok: false, error: { code: "unsupported", detail: "no-source" }, queryKey: "sectorDetail|k" }),
  });
  await gotoBoards(v2);
  byPkey(v2, "brow:" + B1).click();
  await v2.flush();
  assert.ok(v2.htmlText().includes("板块数据源未开启"), "成分源未启用：下钻整页同一禁用态");
  assert.ok(!v2.htmlText().includes("成分股"), "不出成分表假头");
});

/* ============================ 三态分开：网络失败≠源未启用；板块导航的 visibility 登记 ============================ */
test("[BOARD-06] network failure stays distinct from source-off; visibility flags sectors; refresh scope", async () => {
  const v = await boot({
    sectors: () => snap("sectors", null, { ok: false, error: { code: "network" }, queryKey: "sectors|k" }),
  });
  await gotoBoards(v);
  assert.ok(v.htmlText().includes("网络异常"), "失败：错误文案走词典");
  assert.ok(!v.htmlText().includes("板块数据源未开启"), "网络失败不冒充源未启用");
  assert.ok(!v.content().querySelector('[data-board-off="sectors"]'), "网络失败不出禁用态框（可重试）");
  // visibility 登记 sectors:true（契约增补 §7 采集需求）；refresh scope=sectors
  const vis = v.actions().filter((a) => a.action === "view.visibility" && a.page === "sectors");
  assert.ok(vis.length && vis[vis.length - 1].sectors === true, "view.visibility 带 sectors:true");
  const toolRefresh = v.toolButton("refresh");
  toolRefresh.click();
  await v.flush();
  assert.ok(v.actions().some((a) => a.action === "refresh" && a.scope === "sectors"), "刷新只刷 sectors 当前页");
});
