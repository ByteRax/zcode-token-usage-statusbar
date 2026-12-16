"use strict";
// 数据中心页（dataCenter 分节）离线回归：极小 DOM + 记录型 window.zcode。
// 夹具照契约增补 specs/market-leekfund-contracts.md §3（dataCenter：{list, date, rows[], page, sources, coverage}）。
// rows 字段名来自 S1 冒烟实证（run-001/S1/wire-samples/sp-6-lhb.txt / sp-6-dazong.txt：
// RPT_DAILYBILLBOARD_DETAILSNEW / RPT_DATA_BLOCKTRADE 的 dataFields；值打码，数值为合成）。
// 本文件自持夹具，不 require 挂载（extension-market.cjs 由 M1 并行改造）。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadMarketView } = require("./helpers/market-view-harness.cjs");

const T0 = 1764800000000;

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
  sourceNames: { "eastmoney-data": "东方财富数据", tiantian: "天天基金" },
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
// 龙虎榜行：字段名照契约 camelCase 键（09-disclosure SVC_DC_ROW_MAP 归一后的形状——A6b 真机轮实证
// 真实帧是 camelCase；此前的 UPPER_SNAKE 夹具只匹配Provider 原始键，真机上列名全落空），外加一个词典外的字段验「原样显示」
const LHB_FIELDS = ["date", "code", "name", "close", "changeRate", "netAmt", "buySeat", "WEIRD_FIELD"];
const lhbRow = (i) => ({
  date: "2026-12-15 00:00:00",   // 上游原样带 00:00:00：视图只显日期段（A6b）
  code: "60051" + (i % 10),
  name: "样本股份" + i,
  close: "1798.00",
  changeRate: 1.23,
  netAmt: 12345678.9,
  buySeat: null,   // 缺席位：照实出「—」
  WEIRD_FIELD: "x" + i,
});
const dazongRow = (i) => ({
  date: "2026-12-15 00:00:00",
  code: "00000" + (i % 10),
  name: "大宗样本" + i,
  type: "熊",
  price: "12.34",
  premiumRatio: -2.1,
  volume: 500000,
  amount: 6170000,
  buyer: "机构专用",
  seller: "某证券营业部",
});
const dcData = (params, rows, over) => {
  const o = over || {};
  const off = params && params.offset ? params.offset : 0;
  return Object.assign({
    list: params && params.list ? params.list : "lhb",
    date: o.date !== undefined ? o.date : "2026-12-15",
    rows: o.rows !== undefined ? o.rows : rows,
    page: o.page || { offset: off, limit: (params && params.limit) || 20, total: o.total != null ? o.total : 85 },
    sources: o.sources || ["eastmoney-data"],
    coverage: o.coverage != null ? o.coverage : "lhb-daily",
  }, o.top || {});
};
const settingsData = () => ({
  schema: "raxbox.market.config/4", version: 4, revision: 7, exists: true, corrupt: false,
  config: { market_enabled: true, market_color_mode: "cn", market_privacy_mode: false },
  providers: [], watchlist: { count: 0, max: 200, highFreq: 0, highFreqMax: 12, groups: 0, groupsMax: 24, revision: 7 },
  alerts: { enabled: false, rules: 0, max: 50 },
  limits: { watchlistMax: 200, highFreqMax: 12, groupsMax: 24, customInstrumentsMax: 100 },
  customInstruments: [], legacy: { configPresent: false, credentialPresent: false },
});
const marketData = () => ({
  category: "all", keyword: "", sort: "default", page: { offset: 0, limit: 50, total: 0 },
  categories: [{ id: "all", count: 0 }], items: [], breadth: null,
});

function defaultTools(over) {
  const o = over || {};
  return {
    market_snapshot: (input) => {
      const sec = input.section;
      if (o[sec]) return typeof o[sec] === "function" ? o[sec](input) : o[sec];
      if (sec === "market") return snap("market", marketData());
      if (sec === "settings") return snap("settings", settingsData());
      if (sec === "dataCenter") {
        const p = input.params || {};
        const rows = p.list === "dazong" ? [dazongRow(0), dazongRow(1)] : [lhbRow(0), lhbRow(1), lhbRow(2)];
        return snap("dataCenter", dcData(p, rows, o.dataCenterExtra || {}), { queryKey: "dataCenter|" + JSON.stringify(p) });
      }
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
async function gotoDc(v) {
  v.navButton("dataCenter").click();
  await v.flush();
}
const byPkey = (v, key) => v.content().querySelector('[data-pkey="' + key + '"]');
const headers = (v) => Array.prototype.slice.call(v.content().querySelectorAll("th")).map((n) => n.textContent);
const dcCalls = (v) => v.snapshots().filter((c) => c.section === "dataCenter");

/* ============================ 导航、类型卡（两开六禁）与首拉 ============================ */
test("[DC-01] nav registers dataCenter; two lists open, six disabled with a readable reason (not hidden)", async () => {
  const v = await boot();
  await gotoDc(v);
  const call = dcCalls(v)[0];
  assert.deepEqual(call.params, { list: "lhb", offset: 0, limit: 20 }, "首拉入参：list 必填、limit≤50、无 date（挂载缺省最近交易日）");
  const cards = v.content().querySelectorAll("[data-dc-list]");
  assert.equal(cards.length, 8, "八张类型卡都在（禁用不隐藏）");
  const enabled = cards.filter((b) => !b.disabled);
  assert.deepEqual(enabled.map((b) => b.getAttribute("data-dc-list")).sort(), ["dazong", "lhb"], "本期只有 lhb/大宗可用");
  cards.filter((b) => b.disabled).forEach((b) => {
    assert.equal(b.title, "该列表数据源未开放", "禁用原因给鼠标：" + b.getAttribute("data-dc-list"));
    const ref = b.getAttribute("aria-describedby");
    assert.ok(ref, "aria-describedby 指向读屏锚点：" + b.getAttribute("data-dc-list"));
    const note = v.get("mktNotes").querySelector("#" + ref);
    assert.ok(note && note.textContent === "该列表数据源未开放", "锚点在 #mktNotes 且文案一致：" + b.getAttribute("data-dc-list"));
  });
  const txt = v.htmlText();
  assert.ok(txt.includes("龙虎榜") && txt.includes("大宗交易"), "可用卡有名字");
  assert.ok(txt.includes("融资融券") && txt.includes("新股"), "禁用卡也显示名字（不隐藏）");
});

/* ============================ 日期：缺省回读、必填、可改 ============================ */
test("[DC-02] date defaults from the snapshot, is changeable, and clearing it only warns (required)", async () => {
  const v = await boot();
  await gotoDc(v);
  const dIn = byPkey(v, "dc-date");
  assert.equal(dIn.value, "2026-12-15", "缺省日期从分节快照回读（最近交易日）");
  // 改日期 → 新意图重拉（游标归零）
  dIn.value = "2026-12-14";
  dIn.fire("change", { target: dIn });
  await v.flush();
  let calls = dcCalls(v);
  assert.equal(calls[calls.length - 1].params.date, "2026-12-14", "新日期进 date 入参");
  assert.equal(calls[calls.length - 1].params.offset, 0, "换日期游标归零");
  // 清空 → 必填提示，不发请求
  const n0 = dcCalls(v).length;
  dIn.value = "";
  dIn.fire("change", { target: dIn });
  await v.flush();
  assert.ok(v.htmlText().includes("请先选择日期"), "必填提示在场");
  assert.equal(dcCalls(v).length, n0, "清空后不发请求");
  // 再选有效日期 → 恢复拉取
  dIn.value = "2026-12-10";
  dIn.fire("change", { target: dIn });
  await v.flush();
  assert.equal(dcCalls(v).pop().params.date, "2026-12-10", "重选日期恢复拉取");
});

/* ============================ 表格：列按 rows 字段，缺词条原样显示 ============================ */
test("[DC-R3] 宽表横向滚动在位（R3-P2-1）：[data-dc-table] 包裹 overflow-x + 表 max-content，右端列可达", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "extension-view-market.js"), "utf8");
  assert.ok(src.includes("[data-dc-table] { overflow-x: auto; }"), "包裹层横向滚动规则在位");
  assert.ok(src.includes("[data-dc-table] .curve-points { width: max-content; min-width: 100%; }"), "表按内容取宽（列不挤压）且小表占满");
  assert.ok(src.includes('box.setAttribute("data-dc-table", "")'), "dc 表包裹属性在位");
});

test("[DC-03] table columns follow the rows fields; unknown field names stay raw; nulls show as em dash", async () => {
  const v = await boot();
  await gotoDc(v);
  const ths = headers(v);
  assert.deepEqual(ths, ["交易日", "代码", "名称", "收盘价", "涨跌幅", "龙虎榜净额", "买方席位", "WEIRD_FIELD"],
    "列头按 rows 契约键走词典（A6b：camelCase 键必须有中文列名），缺词条的原样");
  const tbl = v.content().querySelector("[data-dc-table] table");
  assert.ok(tbl && tbl.children.length === 4, "表头 + 三行都在");
  const cells = tbl.children[1].children.map((c) => c.textContent);
  assert.deepEqual(cells.slice(0, 6), ["2026-12-15", "600510", "样本股份0", "1798.00", "+1.23%", "12,345,678.90"],
    "单元格：字符串原样、比率加 %、金额千分位");
  assert.equal(cells[6], "—", "空值照实出「—」");
  // 换大宗卡：列随 rows 字段换
  const dazong = v.content().querySelector('[data-dc-list="dazong"]');
  dazong.click();
  await v.flush();
  const ths2 = headers(v);
  assert.ok(ths2.includes("成交价") && ths2.includes("溢价率") && ths2.includes("买方营业部"), "大宗列头按自己的字段");
  assert.ok(!ths2.includes("龙虎榜净额"), "旧列表的列不残留");
  const call = dcCalls(v).pop();
  assert.equal(call.params.list, "dazong", "换卡带新 list");
});

/* ============================ 分页：游标与到头禁用 ============================ */
test("[DC-04] pagination moves the offset cursor and disables with a reason at both ends", async () => {
  const v = await boot();
  await gotoDc(v);
  const prev = byPkey(v, "dc-prev");
  const next = byPkey(v, "dc-next");
  assert.ok(prev.disabled, "第一页：上一页禁用");
  assert.match(prev.title, /第一页/, "禁用原因可读");
  assert.ok(!next.disabled, "下一页可用");
  assert.ok(v.htmlText().includes("第 1 / 5 页 · 85 条"), "页码与总数如实（85/20）");
  next.click();
  await v.flush();
  assert.equal(dcCalls(v).pop().params.offset, 20, "下一页游标 +limit");
  // 最后一页（offset 80，total 85）
  const v2 = await boot({
    dataCenterExtra: { page: { offset: 80, limit: 20, total: 85 } },
  });
  await gotoDc(v2);
  const next2 = byPkey(v2, "dc-next");
  assert.ok(next2.disabled, "最后一页：下一页禁用");
  assert.match(next2.title, /最后一页/, "禁用原因可读");
  byPkey(v2, "dc-prev").click();
  await v2.flush();
  assert.equal(dcCalls(v2).pop().params.offset, 60, "上一页游标 −limit");
});

/* ============================ 三态分开：无数据 / 失败 /（未开放在 DC-01） ============================ */
test("[DC-05] no-data, failure and loading states stay distinct", async () => {
  const v1 = await boot({ dataCenterExtra: { rows: [], total: 0, page: { offset: 0, limit: 20, total: 0 } } });
  await gotoDc(v1);
  assert.ok(v1.htmlText().includes("该日期暂无披露记录"), "无数据：这是数据，不是错误");
  assert.ok(!v1.htmlText().includes("网络异常"), "无数据不冒充失败");
  const v2 = await boot({ dataCenter: () => snap("dataCenter", null, { ok: false, error: { code: "network" }, queryKey: "dataCenter|k" }) });
  await gotoDc(v2);
  assert.ok(v2.htmlText().includes("网络异常"), "失败：错误文案走词典");
  assert.ok(!v2.htmlText().includes("该日期暂无披露记录"), "失败不下「没有数据」的结论");
  const v3 = await boot({ dataCenter: () => snap("dataCenter", null, { ok: false, error: { code: "unsupported", detail: "no-source" }, queryKey: "dataCenter|k" }) });
  await gotoDc(v3);
  assert.ok(v3.htmlText().includes("无可用数据源"), "未开放/无源：与网络失败分开");
});

/* ============================ 来源行：署名＋日期（来源名走词条） ============================ */
test("[DC-06] the source line credits the provider (localized) and the disclosure date", async () => {
  const v = await boot();
  await gotoDc(v);
  const txt = v.htmlText();
  assert.ok(txt.includes("东方财富数据"), "来源名走 meta.sourceNames 词条");
  assert.ok(txt.includes("2026-12-15"), "披露日期在场");
});
