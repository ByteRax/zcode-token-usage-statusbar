"use strict";
// 资产页（portfolio 分节 + ledger 动作）离线回归：极小 DOM + 记录型 window.zcode，
// 夹具照契约 specs/market-leekfund-contracts.md §3（portfolio data 形状）与 §4（九动作 token/confirm 语义）、
// §5（账本域语义：PENDING 不计份额、partial 覆盖率不见 0）、§11（反例族 → UI 人话）。
// 分节聚合形状照挂载 M2 实装（extension-market.cjs sectionPortfolio）；持仓表按契约 §3
// 「valuation 逐标的独立块」字段渲染（挂载本期不投该块 → 视图 pfPosLater 人话，有块才出表）。
// 金额为合成但合规的十进制串（^-?\d+(\.\d+)?$）；本文件自持夹具，不 require 挂载。

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadMarketView } = require("./helpers/market-view-harness.cjs");

const T0 = 1764800000000;
const F1 = "fund:CN:000001";
const F2 = "fund:CN:000198";
const P1 = "pf111";
const P2 = "pf222";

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
  sourceNames: {},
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
// portfolio 条目（挂载 sectionPortfolio 实装形状）
const pfEntry = (over) => Object.assign({
  id: P1, name: "华夏稳健", revision: 3, currency: "CNY", costBasis: "WAC",
  counts: { transactions: 3, openPositions: 2, pending: 1 },
  totals: { masked: false, marketValue: null, cost: "11210.50000000", unrealized: null, realized: "356.80000000", coverage: "partial" },
}, over || {});
const pfData = (over) => {
  const o = over || {};
  const d = {
    privacy: { on: o.privacy === true },
    baseCurrency: "CNY",
    portfolios: o.portfolios !== undefined ? o.portfolios
      : [pfEntry(), pfEntry({ id: P2, name: "养老定投", counts: { transactions: 0, openPositions: 0, pending: 0 },
          totals: { masked: false, marketValue: null, cost: "0", unrealized: null, realized: "0", coverage: "full" } })],
  };
  // 照挂载语义：privacy:on → 金额字段全 null + masked（coverage 非金额，如实保留）
  if (d.privacy.on) {
    d.portfolios = d.portfolios.map((p) => Object.assign({}, p, {
      totals: Object.assign({}, p.totals, { masked: true, marketValue: null, cost: null, unrealized: null, realized: null }),
    }));
  }
  if (o.positions) d.positions = o.positions;   // 契约 §3「valuation 逐标的独立块」：挂载投了才在
  if (o.corrupt) { d.corrupt = true; d.corruptReason = "bad json"; }
  return d;
};
// 持仓行（引擎估值输出命名：qty/cost/avgCost/marketValue/unrealized/coverage/missing）
const posRow = (over) => Object.assign({
  portfolioId: P1, instrumentId: F1, currency: "CNY",
  qty: "792.00000000", cost: "1121.00000000", avgCost: "1.41540404",
  marketValue: null, unrealized: null, coverage: "partial", missing: ["price"], masked: false,
}, over || {});
// 流水（导出 payload 里的乱序样本：t3 最新、t1 最旧；t2 申购待确认）
const txList = () => [
  { id: "t3", portfolioId: P1, type: "DIVIDEND_CASH", tradeDate: "2026-12-10", createdAt: "2026-12-10T09:30:00.000Z", currency: "CNY", grossDecimal: "128.40" },
  { id: "t1", portfolioId: P1, type: "BUY", instrumentId: F1, tradeDate: "2026-12-01", createdAt: "2026-12-01T03:00:00.000Z", currency: "CNY", quantityDecimal: "792.00000000", unitPriceDecimal: "1.4154", grossDecimal: "1121.00", feeDecimal: "1.50" },
  { id: "t2", portfolioId: P1, type: "SUBSCRIBE", instrumentId: F2, status: "PENDING", tradeDate: "2026-12-12", createdAt: "2026-12-12T02:00:00.000Z", currency: "CNY", grossDecimal: "5000.00" },
];
const exportPayload = () => JSON.stringify({ schema: "raxbox.market.portfolio/1", version: 1,
  portfolios: [{ id: P1, name: "华夏稳健", baseCurrency: "CNY", costingMethod: "WAC" }], transactions: txList() });
const CSV_PAYLOAD = "id,portfolioId,instrumentId,type,status,tradeDate,createdAt,currency\r\nt1,pf111,fund:CN:000001,BUY,CONFIRMED,2026-12-01,2026-12-01T03:00:00.000Z,CNY\r\n";
const settingsData = (privacy) => ({
  schema: "raxbox.market.config/4", version: 4, revision: 7, exists: true, corrupt: false,
  config: {
    market_enabled: true, market_nav_enabled: true, market_chip_enabled: true,
    market_chip_instrument: F1, market_chip_mode: "detail", market_color_mode: "cn", market_refresh_base_seconds: 30,
    market_privacy_mode: privacy === true,
  },
  providers: [], watchlist: { count: 0, max: 500, highFreq: 0, highFreqMax: 12, groups: 0, groupsMax: 24, revision: 7 },
  alerts: { enabled: false, rules: 0, max: 50 },
  limits: { watchlistMax: 200, highFreqMax: 12, groupsMax: 24 },
  customInstruments: [], legacy: { configPresent: false, credentialPresent: false },
});

/* 默认工具集：portfolio 分节随 state.privacy 出形状；账本动作可按用例覆盖 */
function makeTools(over) {
  const o = over || {};
  const state = { privacy: o.privacy === true, revision: 3 };
  const portfolioSnap = () => snap("portfolio", pfData({
    privacy: state.privacy, portfolios: o.portfolios, positions: o.positions, corrupt: o.corrupt,
  }), { queryKey: "portfolio|k" });
  const tools = {
    market_snapshot: (input) => {
      const sec = input.section;
      if (o[sec]) return typeof o[sec] === "function" ? o[sec](input) : o[sec];
      if (sec === "portfolio") return portfolioSnap();
      if (sec === "settings") return snap("settings", settingsData(state.privacy));
      if (sec === "market") return snap("market", { category: "all", keyword: "", sort: "default", page: { offset: 0, limit: 50, total: 0 }, categories: [{ id: "all", count: 0 }], items: [], breadth: null });
      if (sec === "watch") return snap("watch", { group: "all", keyword: "", sort: "manual", page: { offset: 0, limit: 50, total: 0 }, revision: 7, groups: [{ id: "all", name: null, system: true, count: 0 }], items: [], limits: {} });
      return snap(sec, null, { ok: false, error: { code: "invalid_input" } });
    },
    market_action: (input) => {
      const a = input;
      if (a.action === "portfolio.privacy.set") {
        if (typeof a.on !== "boolean") return { ok: false, error: { code: "invalid-input", detail: "on" } };
        state.privacy = a.on;
        return { ok: true, data: { on: a.on } };
      }
      if (a.action === "ledger.export") {
        if (o.exportReceipt) return o.exportReceipt(a, state);   // 用例覆盖（错误回执等）
        if (state.privacy && a.confirm !== true) return { ok: false, error: { code: "privacy-locked" } };
        return { ok: true, data: { payload: a.format === "csv" ? CSV_PAYLOAD : exportPayload(), revision: state.revision } };
      }
      if (o.action) return o.action(a, state);
      return { ok: true, data: {} };
    },
  };
  return { tools, state };
}
async function boot(over, opts) {
  const made = makeTools(over);
  const v = loadMarketView("extension-view-market.js", made.tools, opts);
  v.__state = made.state;
  await v.flush();
  return v;
}
async function gotoPortfolio(v) {
  v.navButton("portfolio").click();
  await v.flush();
}
async function openDetail(v, id) {
  v.content().querySelector('[data-pkey="pf-row:' + id + '"]').click();
  await v.flush();
}
const inContent = (v, key) => v.content().querySelector('[data-pkey="' + key + '"]');
const inOverlay = (v, key) => v.overlay().querySelector('[data-pkey="' + key + '"]');
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  promise.resolve = resolve;
  promise.reject = reject;
  return promise;
}

/* ============================ 导航注册与列表 ============================ */
test("[PF-01] nav inserts 资产 between 基金 and 数据中心; list renders counts/totals; empty ledger says so; NAVKEY wrap intact", async () => {
  const v = await boot();
  assert.deepEqual(v.navButtons().map((b) => b.getAttribute("data-page")),
    ["market", "watch", "funds", "sectors", "portfolio", "dataCenter", "calendar", "news", "alerts"], "PAGES 顺序：sectors/portfolio 依次插在 funds 之后（V4 板块页，LK-12）");
  assert.equal(v.navButton("portfolio").textContent, "资产", "导航词条「资产」");
  // 行情族左绕语义不破：market ← 绕到末页 alerts（[V4-NAVKEY] 既有断言语义）
  v.navButton("market").fire("keydown", { key: "ArrowLeft" });
  await v.flush();
  assert.ok(v.navButton("alerts").classList.contains("nav-active"), "market 左绕仍是末页 alerts");
  v.navButton("market").fire("keydown", { key: "Home" });
  await v.flush();
  await gotoPortfolio(v);
  const call = v.snapshots().filter((c) => c.section === "portfolio")[0];
  assert.deepEqual(call.params, {}, "portfolio 分节无入参（全量组合列表随帧）");
  const txt = v.htmlText();
  assert.ok(txt.includes("华夏稳健") && txt.includes("养老定投"), "行：组合名");
  assert.ok(txt.includes("持仓 2 · 流水 3 · 待确认 1"), "计数行（openPositions/transactions/pending）");
  assert.ok(txt.includes("11,210.50000000"), "成本十进制串：千分位只进整数段、小数段原样");
  assert.ok(txt.includes("356.80000000"), "已实现合计");
  assert.ok(txt.includes("部分可估值"), "coverage partial → 人话");
  assert.ok(txt.includes("移动加权平均"), "costBasis WAC 人话");
  // 价格源缺席：市值/未实现为 null → 「—」，不见 0（详情 totals 行断言，见 PF-04）
  // 空账本：清晰空态 + 新建组合入口
  const v2 = await boot({ portfolios: [] });
  await gotoPortfolio(v2);
  assert.ok(v2.htmlText().includes("还没有组合"), "空账本是人话不是错误");
  assert.ok(inContent(v2, "pf-new"), "「新建组合」入口在场");
});

/* ============================ 隐私开关三态（关→开→遮挡→恢复） ============================ */
test("[PF-02] privacy toggle drives portfolio.privacy.set; masked rows hide amounts but keep coverage; detail masks txs without export", async () => {
  const v = await boot();
  await gotoPortfolio(v);
  assert.ok(v.htmlText().includes("11,210.50000000"), "前置：隐私关时金额可见");
  inContent(v, "pf-privacy").click();   // 关 → 开
  await v.flush();
  assert.deepEqual(v.actions().filter((a) => a.action === "portfolio.privacy.set").map((a) => a.on), [true], "动作：portfolio.privacy.set on:true");
  let txt = v.htmlText();
  assert.ok(!txt.includes("11,210.50000000"), "遮挡后不出金额");
  assert.ok(txt.includes("已遮蔽"), "金额位换「已遮蔽」占位");
  assert.ok(txt.includes("部分可估值"), "覆盖率非金额，照常在场");
  // 开 → 关：金额回来
  inContent(v, "pf-privacy").click();
  await v.flush();
  assert.ok(v.htmlText().includes("11,210.50000000"), "恢复后金额可见");
  // 隐私开时进详情：流水明细遮蔽、绝不调 ledger.export 绕门
  const v2 = await boot({ privacy: true });
  await gotoPortfolio(v2);
  await openDetail(v2, P1);
  txt = v2.htmlText();
  assert.ok(txt.includes("隐私模式已开启：流水明细已遮蔽"), "流水表：遮蔽人话");
  assert.equal(v2.actions().filter((a) => a.action === "ledger.export").length, 0, "隐私开：不发 ledger.export");
});

/* ============================ 持仓表：partial 人话/缺失原因/masked/缺席 ============================ */
test("[PF-03] positions table renders valuation rows: partial speaks, missing reasons shown; masked cells; absent block says 'later'", async () => {
  const v = await boot({ positions: [
    posRow(),
    posRow({ instrumentId: F2, coverage: "full", missing: [], qty: "5000.00000000", cost: "5000.00000000", avgCost: "1.00000000" }),
  ] });
  await gotoPortfolio(v);
  await openDetail(v, P1);
  const txt = v.htmlText();
  assert.ok(txt.includes("持仓") && txt.includes(F1), "持仓表渲染（标的 ID）");
  assert.ok(txt.includes("792.00000000") && txt.includes("1.41540404"), "数量/成本单价原样（精度不丢）");
  assert.ok(txt.includes("部分可估值"), "partial 行人话");
  assert.ok(txt.includes("缺最新净值或价格"), "missing: price → 人话原因");
  assert.ok(txt.includes("可估值"), "full 行人话");
  // masked 持仓行：金额位全占位
  const v2 = await boot({ privacy: true, positions: [posRow({ masked: true, qty: null, cost: null, avgCost: null, marketValue: null, unrealized: null })] });
  await gotoPortfolio(v2);
  await openDetail(v2, P1);
  const posTr = v2.content().querySelector("[data-pf-pos]");
  assert.ok(posTr && posTr.text().includes("已遮蔽"), "masked 行金额位占位");
  // 挂载本期不投 positions 块：不出假表，给人话
  const v3 = await boot();
  await gotoPortfolio(v3);
  await openDetail(v3, P1);
  assert.ok(v3.htmlText().includes("持仓明细随估值块批次提供"), "无 positions 块 → 人话（不视图侧重算账本）");
  assert.ok(!v3.content().querySelector("[data-pf-pos]"), "不出假表");
});

/* ============================ 流水表：时间倒序/类型人话/PENDING 徽标/错误人话 ============================ */
test("[PF-04] transactions table sorts desc, humanizes types, badges PENDING; export failure speaks; realized total from section", async () => {
  const v = await boot();
  await gotoPortfolio(v);
  await openDetail(v, P1);
  const calls = v.actions().filter((a) => a.action === "ledger.export");
  assert.deepEqual(calls[0], { action: "ledger.export", portfolioId: P1, format: "json" }, "流水取自 ledger.export json");
  const rows = Array.prototype.slice.call(v.content().querySelectorAll("[data-pf-tx]"));
  assert.deepEqual(rows.map((r) => r.getAttribute("data-pf-tx")), ["t2", "t3", "t1"], "时间倒序（createdAt desc）");
  const t2 = rows[0].text();
  assert.ok(t2.includes("申购") && t2.includes("待确认"), "类型人话 + PENDING 徽标");
  const t1 = rows[2].text();
  assert.ok(t1.includes("买入") && t1.includes("1,121.00"), "毛额千分位");
  const dtxt = v.htmlText();
  assert.ok(dtxt.includes("356.80000000"), "已实现合计（来自分节 totals）");
  assert.ok(dtxt.includes("市值") && dtxt.includes("未实现"), "totals 行：市值/未实现标签在场（null 值出「—」不见 0）");
  // 导出失败（锁 busy）：错误码过词典人话
  const v2 = await boot({ exportReceipt: () => ({ ok: false, error: { code: "busy" } }) });
  await gotoPortfolio(v2);
  await openDetail(v2, P1);
  assert.ok(v2.htmlText().includes("配置锁被占用"), "busy → 人话");
});

/* ============================ 两段式交易录入：preview → 确认摘要 → confirm ============================ */
test("[PF-05] two-stage booking: confirm gated until preview; summary shows impact; confirm carries token+expectedRevision; single-flight", async () => {
  const gate = deferred();
  let previews = 0;
  const v = await boot({
    action: (a) => {
      if (a.action === "ledger.transaction.preview") {
        previews += 1;
        return gate.then(() => ({ ok: true, data: {
          token: "led01",
          summary: { type: "BUY", instrumentId: F1, impact: { masked: false, quantity: "100.00000000", cost: "142.00000000", realized: "0.00000000", cash: null }, warnings: ["净值口径以确认日为准"] },
          ttlMs: 300000,
        } }));
      }
      if (a.action === "ledger.transaction.confirm") {
        if (a.token !== "led01" || a.expectedRevision !== 3) return { ok: false, error: { code: "invalid-input", detail: "token-expired" } };
        return { ok: true, data: { revision: 4, txId: "txNew" } };
      }
      return undefined;
    },
  });
  await gotoPortfolio(v);
  await openDetail(v, P1);
  inContent(v, "pf-new-tx").click();
  await v.flush();
  assert.ok(inOverlay(v, "pf-form-type"), "交易表单弹层在场");
  const go = inOverlay(v, "pf-tx-confirm");
  assert.ok(go.disabled === true, "确认键先禁用");
  assert.match(go.title, /先预览/, "禁用原因：先预览");
  // 填表（input 事件写草稿）
  const inst = inOverlay(v, "pf-form-instrumentId");
  inst.value = F1;
  inst.fire("input", {});
  const qty = inOverlay(v, "pf-form-quantityDecimal");
  qty.value = "100";
  qty.fire("input", {});
  const price = inOverlay(v, "pf-form-unitPriceDecimal");
  price.value = "1.42";
  price.fire("input", {});
  // 预览在途连点两次：单飞只发一次
  inOverlay(v, "pf-tx-preview").click();
  inOverlay(v, "pf-tx-preview").click();
  await v.flush();
  assert.equal(previews, 1, "写动作单飞：在途不重发");
  gate.resolve();
  await v.flush();
  const pv = v.actions().filter((a) => a.action === "ledger.transaction.preview")[0];
  assert.equal(pv.portfolioId, P1, "preview 带组合");
  assert.deepEqual(pv.tx, { type: "BUY", currency: "CNY", tradeDate: pv.tx.tradeDate, instrumentId: F1, quantityDecimal: "100", unitPriceDecimal: "1.42" }, "preview 载荷：空槽不带");
  assert.match(pv.tx.tradeDate, /^\d{4}-\d{2}-\d{2}$/, "tradeDate 缺省今天（YYYY-MM-DD）");
  const sum = v.overlay().querySelector("[data-pf-txsum]").text();
  assert.ok(sum.includes("买入") && sum.includes(F1), "摘要头：类型+标的");
  assert.ok(sum.includes("100.00000000") && sum.includes("142.00000000"), "摘要：份额/成本影响");
  assert.ok(sum.includes("净值口径以确认日为准"), "warnings 原文在场");
  assert.ok(go.disabled === false, "预览通过后确认键可用");
  go.click();
  await v.flush();
  const cf = v.actions().filter((a) => a.action === "ledger.transaction.confirm")[0];
  assert.deepEqual(cf, { action: "ledger.transaction.confirm", token: "led01", expectedRevision: 3 }, "confirm：token + 分节 revision（CAS）");
  assert.ok(v.toast().text().includes("已入账"), "成功 toast");
  assert.ok(!inOverlay(v, "pf-tx-confirm"), "成功后弹层关闭");
  assert.ok(v.snapshots().some((c) => c.section === "portfolio"), "成功后重拉分节");
});

/* ============================ 两段式失败路径：token 过期/超额/负数——表单保留 ============================ */
test("[PF-06] failure receipts keep the form: token-expired re-previews, insufficient-position and negative decimal speak", async () => {
  const v = await boot({
    action: (a, state) => {
      if (a.action === "ledger.transaction.preview") {
        const neg = a.tx.quantityDecimal === "-5";
        if (neg) return { ok: false, error: { code: "invalid-input", detail: "decimal" } };
        if (a.tx.type === "SELL") return { ok: false, error: { code: "insufficient-position", detail: "quantity" } };
        state.tokenSeq = (state.tokenSeq || 0) + 1;
        return { ok: true, data: { token: "led" + state.tokenSeq, summary: { type: a.tx.type, instrumentId: a.tx.instrumentId, impact: { masked: false, quantity: "1.00000000", cost: "1.00000000", realized: null, cash: null }, warnings: [] }, ttlMs: 300000 } };
      }
      if (a.action === "ledger.transaction.confirm") {
        return { ok: false, error: { code: "invalid-input", detail: "token-expired" } };   // 5 分钟 TTL 过期（契约 §11 反例族）
      }
      return undefined;
    },
  });
  await gotoPortfolio(v);
  await openDetail(v, P1);
  inContent(v, "pf-new-tx").click();
  await v.flush();
  const set = (key, val) => { const n = inOverlay(v, key); n.value = val; n.fire("input", {}); };
  set("pf-form-instrumentId", F1);
  set("pf-form-quantityDecimal", "100");
  set("pf-form-unitPriceDecimal", "1.42");
  inOverlay(v, "pf-tx-preview").click();
  await v.flush();
  const go = inOverlay(v, "pf-tx-confirm");
  go.click();
  await v.flush();
  assert.match(v.toast().text(), /预览令牌已过期/, "token-expired → 人话");
  assert.ok(go.disabled === true, "令牌失效后确认键回到禁用");
  assert.equal(inOverlay(v, "pf-form-instrumentId").value, F1, "失败保留输入：标的还在");
  assert.equal(inOverlay(v, "pf-form-quantityDecimal").value, "100", "失败保留输入：数量还在");
  // 超额卖出：回执渲染人话
  const typeSel = inOverlay(v, "pf-form-type");
  typeSel.value = "SELL";
  typeSel.fire("change", {});
  inOverlay(v, "pf-tx-preview").click();
  await v.flush();
  assert.match(v.toast().text(), /卖出\/赎回数量超过当前持有/, "insufficient-position detail → 人话");
  // 负数数量：十进制串校验拒绝的人话
  typeSel.value = "BUY";
  typeSel.fire("change", {});
  set("pf-form-quantityDecimal", "-5");
  inOverlay(v, "pf-tx-preview").click();
  await v.flush();
  assert.match(v.toast().text(), /非负十进制数/, "负数 → 人话（invalid-input:decimal）");
});

/* ============================ 组合管理：新建/重命名/删除（确认词+.bak 提示） ============================ */
test("[PF-07] manage: create posts name+currency (dup name keeps dialog); rename posts; remove needs the checkbox and mentions .bak", async () => {
  const list = [pfEntry(), pfEntry({ id: P2, name: "养老定投", counts: { transactions: 0, openPositions: 0, pending: 0 },
    totals: { masked: false, marketValue: null, cost: "0", unrealized: null, realized: "0", coverage: "full" } })];
  const v = await boot({
    portfolios: list,
    action: (a) => {
      if (a.action === "portfolio.create") {
        if (a.name === "华夏稳健") return { ok: false, error: { code: "invalid-input", detail: "name" } };
        return { ok: true, data: { id: "pfNew", revision: 4 } };
      }
      if (a.action === "portfolio.rename") return { ok: true, data: { portfolioId: a.portfolioId, name: a.name, revision: 4 } };
      if (a.action === "portfolio.remove") {
        if (a.confirm !== true) return { ok: false, error: { code: "invalid-input", detail: "confirm" } };
        list.splice(list.findIndex((p) => p.id === a.portfolioId), 1);   // 盘上出清：下一次分节快照不再有它
        return { ok: true, data: { revision: 4, backup: "portfolio-v1.json.bak" } };
      }
      return undefined;
    },
  });
  await gotoPortfolio(v);
  // 新建：成功关弹层 + toast
  inContent(v, "pf-new").click();
  await v.flush();
  const nameIn = inOverlay(v, "pf-dlg-name");
  nameIn.value = "婴儿组合";
  nameIn.fire("input", {});
  inOverlay(v, "pf-dlg-create").click();
  await v.flush();
  assert.deepEqual(v.actions().filter((a) => a.action === "portfolio.create")[0],
    { action: "portfolio.create", name: "婴儿组合", baseCurrency: "CNY" }, "create 载荷：name + 缺省币种");
  assert.ok(v.toast().text().includes("已创建"), "创建 toast");
  assert.ok(!inOverlay(v, "pf-dlg-create"), "成功后弹层关闭");
  // 重名：toast 人话，弹层与输入保留
  inContent(v, "pf-new").click();
  await v.flush();
  const nameIn2 = inOverlay(v, "pf-dlg-name");
  nameIn2.value = "华夏稳健";
  nameIn2.fire("input", {});
  inOverlay(v, "pf-dlg-create").click();
  await v.flush();
  assert.match(v.toast().text(), /名称无效或与现有组合重名/, "重名 → 人话");
  assert.ok(inOverlay(v, "pf-dlg-create") && inOverlay(v, "pf-dlg-name").value === "华夏稳健", "失败保留弹层与输入");
  v.doc.fire("keydown", v.doc.body, { key: "Escape" });
  await v.flush();
  // 重命名
  await openDetail(v, P1);
  inContent(v, "pf-rename").click();
  await v.flush();
  const rn = inOverlay(v, "pf-rn-name");
  rn.value = "稳健二号";
  rn.fire("input", {});
  inOverlay(v, "pf-rn-save").click();
  await v.flush();
  assert.deepEqual(v.actions().filter((a) => a.action === "portfolio.rename")[0],
    { action: "portfolio.rename", portfolioId: P1, name: "稳健二号" }, "rename 载荷");
  v.doc.fire("keydown", v.doc.body, { key: "Escape" });
  await v.flush();
  // 删除：确认词勾选才可用；.bak 提示在场
  inContent(v, "pf-remove").click();
  await v.flush();
  const dlgText = v.overlay().text();
  assert.ok(dlgText.includes("portfolio-v1.json.bak"), ".bak 提示在场");
  assert.ok(dlgText.includes("华夏稳健"), "确认词点名组合");
  const rmGo = inOverlay(v, "pf-rm-go");
  assert.ok(rmGo.disabled === true, "未勾选确认框：删除禁用");
  const chk = inOverlay(v, "pf-rm-confirm");
  chk.checked = true;
  chk.fire("change", {});
  assert.ok(rmGo.disabled === false, "勾选后可用");
  rmGo.click();
  await v.flush();
  assert.deepEqual(v.actions().filter((a) => a.action === "portfolio.remove")[0],
    { action: "portfolio.remove", portfolioId: P1, confirm: true }, "remove 载荷带 confirm:true（缺省→invalid-input:confirm）");
  assert.ok(v.toast().text().includes("已删除"), "删除 toast");
  assert.ok(!v.content().querySelector('[data-pkey="pf-row:' + P1 + '"]'), "详情开着删除：回列表且行消失");
});

/* ============================ 导入：预览摘要 → 确认；导出：downloadFile 与隐私门 ============================ */
test("[PF-08] import preview summary gates confirm; export downloads via host and privacy-locked asks before confirm:true", async () => {
  const goodJson = JSON.stringify([{ id: "x1", type: "BUY", tradeDate: "2026-12-14", createdAt: "2026-12-14T01:00:00.000Z", currency: "CNY", quantityDecimal: "10", unitPriceDecimal: "1.42" }]);
  const v = await boot({
    action: (a) => {
      if (a.action === "ledger.import.preview") {
        if (a.json === goodJson) {
          return { ok: true, data: { token: "imp01", ttlMs: 300000, summary: { valid: true, sanitized: 1,
            counts: { total: 3, accepted: 2, rejected: 1, duplicates: 1 },
            rejected: [{ index: 2, id: "t9", reason: "invalid-input:duplicate-id" }], duplicates: ["t9"] } } };
        }
        return { ok: true, data: { token: "imp02", ttlMs: 300000, summary: { valid: false, sanitized: 0,
          counts: { total: 2, accepted: 1, rejected: 1, duplicates: 0 }, rejected: [{ index: 1, id: null, reason: "invalid-input:portfolioId" }], duplicates: [] } } };
      }
      if (a.action === "ledger.import.confirm") {
        if (a.token !== "imp01") return { ok: false, error: { code: "invalid-input", detail: "token-expired" } };
        return { ok: true, data: { revision: 4, imported: 2 } };
      }
      return undefined;
    },
  });
  await gotoPortfolio(v);
  await openDetail(v, P1);
  // 导入：粘贴 → 预览 → 摘要（valid/rejected/duplicates/消毒）→ 确认
  inContent(v, "pf-import").click();
  await v.flush();
  const ta = inOverlay(v, "pf-imp-text");
  ta.value = goodJson;
  inOverlay(v, "pf-imp-preview").click();
  await v.flush();
  const pv = v.actions().filter((a) => a.action === "ledger.import.preview")[0];
  assert.equal(pv.portfolioId, P1, "import preview 带组合");
  const sum = v.overlay().querySelector("[data-pf-impsum]").text();
  assert.ok(sum.includes("有效 2 · 拒绝 1 · 重复 1") && sum.includes("消毒 1 处"), "摘要：valid/rejected/duplicates/ sanitized");
  assert.ok(sum.includes("duplicate-id"), "被拒行原因在场");
  const impGo = inOverlay(v, "pf-imp-confirm");
  assert.ok(impGo.disabled === false, "校验通过：确认可用");
  impGo.click();
  await v.flush();
  assert.deepEqual(v.actions().filter((a) => a.action === "ledger.import.confirm")[0],
    { action: "ledger.import.confirm", token: "imp01", expectedRevision: 3 }, "import confirm：token + revision");
  assert.match(v.toast().text(), /已导入 2 笔/, "导入 toast 带条数");
  // valid:false → 确认禁用带原因
  inContent(v, "pf-import").click();
  await v.flush();
  const ta2 = inOverlay(v, "pf-imp-text");
  ta2.value = '{"transactions":[{"id":"x2","type":"BUY","tradeDate":"2026-12-14","createdAt":"2026-12-14T01:00:00.000Z","currency":"CNY"}]}';
  inOverlay(v, "pf-imp-preview").click();
  await v.flush();
  const impGo2 = inOverlay(v, "pf-imp-confirm");
  assert.ok(impGo2.disabled === true, "有被拒行：确认禁用");
  assert.match(impGo2.title, /修正后再导入/, "禁用原因人话");
  v.doc.fire("keydown", v.doc.body, { key: "Escape" });
  await v.flush();
  // 导出 csv：宿主 downloadFile 带名与媒体类型
  inContent(v, "pf-export").click();
  await v.flush();
  const fmt = inOverlay(v, "pf-exp-format");
  fmt.value = "csv";
  fmt.fire("change", {});
  inOverlay(v, "pf-exp-go").click();
  await v.flush();
  const dl = v.window.zcode.__downloads;
  assert.equal(dl.length, 1, "downloadFile 恰一次");
  assert.deepEqual(dl[0], { name: "raxbox-market-portfolio-" + P1 + ".csv", content: CSV_PAYLOAD, mediaType: "text/csv" }, "文件名/内容/媒体类型");
  // 隐私开：先 privacy-locked → 人话确认 → confirm:true 放行
  const v2 = await boot({ privacy: true });
  await gotoPortfolio(v2);
  await openDetail(v2, P1);
  inContent(v2, "pf-export").click();
  await v2.flush();
  inOverlay(v2, "pf-exp-go").click();
  await v2.flush();
  let expCalls = v2.actions().filter((a) => a.action === "ledger.export");
  assert.equal(expCalls.length, 1, "privacy:on 首发不带 confirm");
  const ask = v2.overlay().querySelector("[data-pf-expask]").text();
  assert.ok(ask.includes("明文金额"), "隐私门：人话确认块（将导出明文金额）");
  const askGo = inOverlay(v2, "pf-exp-confirm");
  assert.ok(askGo, "「确认导出明文金额」按钮在场");
  askGo.click();
  await v2.flush();
  expCalls = v2.actions().filter((a) => a.action === "ledger.export");
  assert.equal(expCalls.length, 2, "确认后重发");
  assert.equal(expCalls[1].confirm, true, "重发带 confirm:true（挂载放行＋审计计数）");
  assert.ok(inOverlay(v2, "pf-exp-payload"), "payload 展示可复制");
});

/* ============================ 键盘可达 / 损坏隔离 / 旧挂载兼容 ============================ */
test("[PF-09] Escape closes the dialog and returns focus to its data-pkey opener; corrupt is quarantined with guidance; old mount asks for update", async () => {
  const v = await boot();
  await gotoPortfolio(v);
  const opener = inContent(v, "pf-new");
  opener.focus();   // 真实 DOM 里点击即聚焦：harness 的 click 不动焦点，显式补上
  opener.click();
  await v.flush();
  assert.ok(inOverlay(v, "pf-dlg-name"), "弹层在场");
  v.doc.fire("keydown", v.doc.body, { key: "Escape" });
  await v.flush();
  assert.ok(!inOverlay(v, "pf-dlg-name"), "Escape 关弹层");
  assert.equal(v.doc.activeElement && v.doc.activeElement.getAttribute("data-pkey"), "pf-new", "焦点回到打开者（data-pkey）");
  // 表单 tab 序：表单控件都在 DOM 序里（可聚焦、带 data-pkey）
  await openDetail(v, P1);
  inContent(v, "pf-new-tx").click();
  await v.flush();
  const keys = v.overlay().querySelectorAll("[data-pkey]").map((n) => n.getAttribute("data-pkey"));
  ["pf-form-type", "pf-form-instrumentId", "pf-form-quantityDecimal", "pf-form-unitPriceDecimal",
   "pf-form-grossDecimal", "pf-form-feeDecimal", "pf-form-currency", "pf-form-tradeDate", "pf-tx-preview", "pf-tx-confirm"]
    .forEach((k) => assert.ok(keys.includes(k), "表单控件带稳定 pkey（tab 序即 DOM 序）：" + k));
  // 损坏隔离：只读说明 + 恢复引导
  const v2 = await boot({ corrupt: true });
  await gotoPortfolio(v2);
  assert.ok(v2.htmlText().includes("只读隔离") && v2.htmlText().includes("portfolio-v1.json.bak"), "corrupt → 人话＋恢复引导");
  // 旧挂载收新分节：兼容口径
  const v3 = await boot({ portfolio: () => snap("portfolio", null, { ok: false, error: { code: "invalid-input", detail: "section" }, queryKey: "portfolio|k" }) });
  await gotoPortfolio(v3);
  assert.ok(v3.htmlText().includes("此功能需更新插件"), "旧挂载 → 需更新插件");
});
