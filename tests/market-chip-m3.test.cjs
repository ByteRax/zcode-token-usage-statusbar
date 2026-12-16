"use strict";
/* tests/market-chip-m3.test.cjs —— M3 chip 族：multi 档拼接（LK-12）、模板 market_chip_template（LF-101 白名单
 * 占位符渲染）、盈亏摘要前缀（LF-104 纯函数）、归一诊断（multi<2 回退 / 模板形态 / privacy-locked）。
 * 全部离线纯函数：buildChipText / renderChipText / chipPortfolioPrefixText / normalizeMarketConfig
 * （与 tests/market-settings-roundtrip.test.cjs 分层：跨层写路径在那边对撞，这里锁单侧语义）。 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.ZUSAGE_PLUGIN_RUNTIME = fs.mkdtempSync(path.join(os.tmpdir(), "zu-market-chip-m3-"));
const ext = require("../plugins/zcode-token-usage-statusbar/extension-market.cjs");

const UP = { instrumentId: "index:SSE:000001", label: { zh: "上证指数", short: "上证", symbol: "000001", decimals: 2 } };
const DOWN = { instrumentId: "index:CSI:000300", label: { zh: "沪深300", short: "沪指", symbol: "000300", decimals: 2 } };
const FLAT = { instrumentId: "commodity:spot:XAUUSD", label: { zh: "现货黄金", short: "黄金", symbol: "XAUUSD", decimals: 2 } };
const quoteOf = (price, changePercent) => ({ result: { data: { price, changePercent, change: null, open: null, high: null, low: null, previousClose: null }, error: null } });
const rowsOf = (specs) => specs.map((s) => Object.assign({}, s.row, quoteOf(s.price, s.pct)));

test("[MKT-CHIP-M3-1] multi 拼接：名 价 ▲x.x% · 名 价 ▼x.x% · 名 价；tooltip 完整 3 只＋+N 更多（N=自选数−3）", () => {
  const built = ext.buildChipText({
    mode: "multi", locale: "zh-CN", watchCount: 5,
    rows: rowsOf([
      { row: UP, price: 1.5, pct: 0.8 },
      { row: DOWN, price: 2.5, pct: -1.2 },
      { row: FLAT, price: 3, pct: 0 },
    ]),
  });
  assert.equal(built.text, "上证 1.50 ▲0.8% · 沪指 2.50 ▼1.2% · 黄金 3.00");
  const tipLines = built.tooltip.split("\n");
  assert.equal(tipLines.length, 4, "逐行 3 只＋溢出行");
  assert.ok(tipLines[0].startsWith("上证指数 1.50 +0.80%"), "tooltip 行带全名与带符号涨跌：" + tipLines[0]);
  assert.ok(tipLines[1].startsWith("沪深300 2.50 -1.20%"), tipLines[1]);
  assert.ok(tipLines[2].startsWith("现货黄金 3.00"), "平盘行无箭头无涨跌段：" + tipLines[2]);
  assert.equal(tipLines[3], "+2 更多", "N=自选数−3");
});

test("[MKT-CHIP-M3-2] multi 边界：缺价行显示名 —；stale 行带 (旧)；40 UTF-16 上限截断照旧；无轮询纯拼接", () => {
  const rows = rowsOf([
    { row: UP, price: null, pct: null },
    { row: DOWN, price: 1.2345, pct: 0.4 },
    { row: FLAT, price: 99, pct: null },
  ]);
  rows[0].result.error = { code: "unavailable" };   // 无价且错误 → stale 形态
  const built = ext.buildChipText({ mode: "multi", locale: "zh-CN", watchCount: 2, rows });
  assert.ok(built.text.includes("上证 —"), "缺价段=名 —：" + built.text);
  assert.ok(built.text.includes("(旧)"), "离线回退的行不能看起来像实价");
  assert.ok(built.text.length <= 40, "40 上限照旧：" + built.text.length);
  assert.ok(!built.tooltip.includes("更多"), "自选数 2 −3 ≤ 0：无溢出行");
});

test("[MKT-CHIP-M3-3] 模板（LF-101）：白名单占位符逐个替换；非白名单 {...} 片段整段删除；渲染后仍走 40 截断", () => {
  const r = ext.renderChipTemplate;
  assert.equal(r("{name} {price} ({changePercent})", { name: "上证指数", price: "1,234.50", changePercent: "+0.80%" }), "上证指数 1,234.50 (+0.80%)");
  assert.equal(r("{code}@{bogus} {symbol}", { code: "000001", symbol: "SSE" }), "000001@ SSE", "{bogus} 整段删除（不执行不显示）");
  assert.equal(r("{constructor}{__proto__}", { constructor: "X", __proto__: "Y" }), "", "原型链名不在白名单：同样删除");
  assert.equal(r("no placeholders", {}), "no placeholders", "无占位符模板原样输出");
  assert.equal(r("", {}), null, "空模板=内置文案");
  const built = ext.buildChipText({
    mode: "detail", locale: "zh-CN", instrumentId: "index:SSE:000001",
    label: UP.label, result: { data: { price: 3123.45, changePercent: 0.8 }, error: null },
    template: "{name}|{price}|{code}|{x}",
  });
  assert.equal(built.text, "上证指数|3,123.45|000001|", "detail 档模板整体替换内置文案");
  const longTpl = "{name} ".repeat(30) + "{price}";
  const overflow = ext.buildChipText({
    mode: "compact", locale: "zh-CN", instrumentId: "index:SSE:000001", label: UP.label,
    result: { data: { price: 1, changePercent: null }, error: null }, template: longTpl,
  });
  assert.ok(overflow.text.length <= 40, "模板渲染后仍走 40 上限：" + overflow.text.length);
});

test("[MKT-CHIP-M3-4] 模板+multi 组合：逐只独立渲染后仍以「 · 」拼接；纯垃圾模板该只回落内置段", () => {
  const built = ext.buildChipText({
    mode: "multi", locale: "zh-CN", watchCount: 3,
    rows: rowsOf([
      { row: UP, price: 3123.45, pct: 0.8 },
      { row: DOWN, price: 2, pct: -1.2 },
    ]),
    template: "{symbol}={price}",
  });
  assert.equal(built.text, "000001=3,123.45 · 000300=2.00");
  const junky = ext.buildChipText({
    mode: "multi", locale: "zh-CN", watchCount: 3,
    rows: rowsOf([{ row: UP, price: 3123.45, pct: 0.8 }]),
    template: "{nope}",
  });
  assert.ok(junky.text.includes("上证"), "渲染为空 → 该只回落内置文案：" + junky.text);
});

test("[MKT-CHIP-M3-5] 盈亏摘要前缀（LF-104 纯函数）：资产 ¥x.x x.x%；成本 0 无百分比；非法缺席；中英两形态", () => {
  const f = ext.chipPortfolioPrefixText;
  assert.equal(f("12345.5", "617.275", true), "资产 ¥12,345.5 +5.0%");
  assert.equal(f("12345.5", "617.275", false), "Assets ¥12,345.5 +5.0%");
  assert.equal(f("0", "50", true), "资产 ¥0.0", "成本 0：无百分比（不除零）");
  assert.equal(f("12345.5", null, true), "资产 ¥12,345.5", "已实现缺席：只有资产段");
  assert.equal(f("12345.5", "-100", true), "资产 ¥12,345.5 -0.8%", "负已实现带负号");
  assert.equal(f("abc", "1", true), null, "资产非法 → 前缀整体缺席");
  assert.equal(f(null, "1", true), null);
});

test("[MKT-CHIP-M3-6] 归一：multi 在自选 <2 时按 detail 生效＋诊断；≥2 生效；缺自选键（预设 8 项）不回退", () => {
  const one = ext.normalizeMarketConfig({ market_chip_mode: "multi", market_watchlist: { items: ["commodity:spot:XAUUSD"], highFreq: [], groups: [], memberships: {} } });
  assert.equal(one.cfg.market_chip_mode, "detail", "契约 §6：<2 按 detail 生效");
  assert.deepEqual(one.diagnostics, [{ key: "market_chip_mode", issue: "multi-fallback-detail" }]);
  const two = ext.normalizeMarketConfig({ market_chip_mode: "multi", market_watchlist: { items: ["commodity:spot:XAUUSD", "index:SSE:000001"], highFreq: [], groups: [], memberships: {} } });
  assert.equal(two.cfg.market_chip_mode, "multi");
  assert.deepEqual(two.diagnostics, []);
  const preset = ext.normalizeMarketConfig({ market_chip_mode: "multi" });
  assert.equal(preset.cfg.market_chip_mode, "multi", "自选键缺失 → 精选预设 8 项，multi 生效");
});

test("[MKT-CHIP-M3-7] 归一：模板形态诊断（非 string/超长→缺省空）与盈亏摘要 privacy-locked", () => {
  const bad = ext.normalizeMarketConfig({ market_chip_template: 123, market_chip_portfolio_summary: "yes" });
  assert.equal(bad.cfg.market_chip_template, "");
  assert.equal(bad.cfg.market_chip_portfolio_summary, false);
  assert.deepEqual(bad.diagnostics.map((d) => ({ key: d.key, issue: d.issue })),
    [{ key: "market_chip_template", issue: "type" }, { key: "market_chip_portfolio_summary", issue: "type" }]);
  const long = ext.normalizeMarketConfig({ market_chip_template: "x".repeat(121) });
  assert.equal(long.cfg.market_chip_template, "");
  assert.deepEqual(long.diagnostics, [{ key: "market_chip_template", issue: "length" }]);
  const ok = ext.normalizeMarketConfig({ market_chip_template: "{name} {price}", market_chip_portfolio_summary: true });
  assert.equal(ok.cfg.market_chip_template, "{name} {price}");
  assert.equal(ok.cfg.market_chip_portfolio_summary, true);
  assert.deepEqual(ok.diagnostics, []);
  const locked = ext.normalizeMarketConfig({ market_chip_template: "{code}", market_chip_portfolio_summary: true, market_privacy_mode: true });
  assert.equal(locked.cfg.market_chip_portfolio_summary, false, "true+privacy on → 按 false 生效");
  assert.deepEqual(locked.diagnostics, [{ key: "market_chip_portfolio_summary", issue: "privacy-locked" }]);
});

test("[MKT-CHIP-M3-8] LF-106 等价核验：宿主无插件快捷键注册 API，等价实现＝chip mode hidden 一键切换（注释记录）", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "extension-market.cjs"), "utf8");
  assert.match(src, /宿主 window\.zcode 契约.*没有插件快捷键注册 API[\s\S]*chip mode "hidden" 一键切换/,
    "等价结论钉在 CHIP_MODES 常量注释里（LF-106：EQUIVALENT，无新代码）");
  assert.match(src, /const CHIP_MODES = \["fixed", "compact", "detail", "rotate", "multi", "hidden"\]/);
});
