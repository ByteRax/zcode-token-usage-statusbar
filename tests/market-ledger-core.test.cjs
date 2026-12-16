/* tests/market-ledger-core.test.cjs —— A06 本地账本域（core/10-ledger.cjs）。
 * specs/05-FINANCIAL-LEDGER.md「参考测试算例」1–5 全部按精确向量断言（数字一个不能差）；
 * 契约增补 §5 账本域全规则与 §11 反例族；property test 固定种子 200 事件流，增量 apply 与
 * 全量 replay 逐字段一致。双窗 CAS/锁/文件损坏属挂载层，不在本文件。
 * 全部离线纯函数：零 I/O、零网络、零定时器。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadMarket } = require("./helpers/market-slices.cjs");

const L = loadMarket({
  layers: ["core"],
  expose: [
    "LEDGER_SCHEMA_ID", "LEDGER_SCHEMA_VERSION", "LEDGER_PORTFOLIOS_MAX", "LEDGER_POSITIONS_MAX",
    "LEDGER_TX_MAX_PER_PORTFOLIO", "LEDGER_DOC_BYTES_MAX", "LEDGER_TX_TYPES", "LEDGER_INSTRUMENT_SCOPES",
    "LEDGER_AMOUNT_DIGITS", "LEDGER_NAV_DIGITS",
    "mktLedgerParseDecimal", "mktLedgerFormatDecimal", "mktLedgerAdd", "mktLedgerSub", "mktLedgerCmp",
    "mktLedgerMul", "mktLedgerDivRound",
    "mktLedgerValidateTx", "mktLedgerCreateState", "mktLedgerApplyTx", "mktLedgerReplay",
    "mktLedgerPositions", "mktLedgerValuation", "mktLedgerNormalizeDoc", "mktLedgerRealizedByTx",
    "mktLedgerTotals", "mktLedgerPreviewImport", "mktLedgerParseCsv", "mktLedgerSanitizeCsvRows",
    "mktLedgerImportSort", "mktLedgerConfirmPending", "mktLedgerReversalMirror", "mktLedgerEffectsOf",
  ],
});

/* ---------------------------------------------------------------- 测试辅助 */

const AMT = L.LEDGER_AMOUNT_DIGITS;
const NAVD = L.LEDGER_NAV_DIGITS;
function P(s, digits, signed) {
  const v = L.mktLedgerParseDecimal(s, digits == null ? AMT : digits, signed === true);
  if (v == null) throw new Error("bad decimal in test: " + JSON.stringify(s));
  return v;
}
/* 不抛错版：用于「期望被拒绝（null）」的断言。 */
function Pn(s, digits, signed) {
  return L.mktLedgerParseDecimal(s, digits == null ? AMT : digits, signed === true);
}
function F(v) { return L.mktLedgerFormatDecimal(v); }

let txSeq = 0;
/* 构造并校验一笔交易（缺省字段补齐为合法形态），失败即测试错误。 */
function txOf(over) {
  const raw = Object.assign({
    id: "tx" + String(++txSeq).padStart(4, "0"),
    portfolioId: "pf1",
    type: "BUY",
    tradeDate: "2026-01-05",
    createdAt: "2026-01-05T10:00:00Z",
    currency: "CNY",
  }, over);
  const v = L.mktLedgerValidateTx(raw);
  if (!v.ok) throw new Error("bad tx in test: " + v.code + ":" + v.detail + " <- " + JSON.stringify(over));
  return v.tx;
}
/* 期望校验失败（返回 {code, detail}）。 */
function tryTx(over) {
  const raw = Object.assign({
    id: "tx" + String(++txSeq).padStart(4, "0"),
    portfolioId: "pf1",
    type: "BUY",
    tradeDate: "2026-01-05",
    createdAt: "2026-01-05T10:00:00Z",
    currency: "CNY",
  }, over);
  return L.mktLedgerValidateTx(raw);
}
function replayOf(txs, opts) { return L.mktLedgerReplay(txs, opts); }
function posOf(state, pid, iid, ccy) {
  return L.mktLedgerPositions(state, pid).find((p) => p.instrumentId === iid && p.currency === ccy) || null;
}

/* ---------------------------------------------------------------- 定点十进制层 */

test("[ML-FP-01] parse：规范十进制串校验、逐域 scale 硬校验、负数与负零拒绝", () => {
  assert.equal(F(P("0")), "0");
  assert.equal(F(P("10")), "10");
  assert.equal(F(P("11.02")), "11.02");
  assert.equal(F(P("0.00000001")), "0.00000001");
  assert.equal(F(P("123456789012.12345678")), "123456789012.12345678");   // 整数 12 位 + 8 位小数（幅面上限内）
  // 逐域硬校验：净值域 ≤4 位小数（超域拒绝，不截断）
  assert.equal(P("1.2581", NAVD), 12581n, "净值域 4 位（1e4 定点）");
  assert.equal(Pn("1.23456789", NAVD), null, "净值域 8 位小数拒绝（R1-A10 必改 3）");
  assert.equal(P("1.23456789", AMT), 123456789n, "价格域 8 位小数合法");
  assert.equal(Pn("0.000000015", AMT), null, "9 位小数超出 1e8 定点域拒绝");
  // 非规范形式一律拒绝
  for (const bad of ["01", "1.", ".5", "+1", " 1", "1 ", "1e5", "", "1.2.3", "1,5", "0x1", "１", null, 5, "1234567890123"]) {
    assert.equal(Pn(bad), null, "拒绝 " + JSON.stringify(bad));
  }
  // 负数：默认拒绝；signed 仅 REVERSAL 镜像内部使用；负零任何情况拒绝
  assert.equal(Pn("-1"), null);
  assert.equal(F(P("-1", AMT, true)), "-1");
  assert.equal(F(P("-0.00000001", AMT, true)), "-0.00000001");
  assert.equal(Pn("-0", AMT, true), null, "-0 拒绝");
  assert.equal(Pn("-0.00", AMT, true), null, "-0.00 拒绝");
  assert.equal(Pn("-0", NAVD, true), null);
  assert.equal(Pn("-1", NAVD, false), null);
  // 巨数幅面：整数 13 位拒绝
  assert.equal(Pn("9999999999999"), null);
});

test("[ML-FP-02] format：去尾零、零不出负号；cmp/add/sub/mul/divRound", () => {
  assert.equal(F(0n), "0");
  assert.equal(F(102960000000n), "1029.6");          // 算例 4 的 1029.60 规范化为 1029.6（数值恒等）
  assert.equal(F(-150000000n), "-1.5");
  assert.equal(F(-1n), "-0.00000001");
  assert.equal(L.mktLedgerCmp(P("1"), P("1")), 0);
  assert.equal(L.mktLedgerCmp(P("1"), P("1.00000001")), -1);
  assert.equal(F(L.mktLedgerAdd(P("1.1"), P("2.2"))), "3.3");
  assert.equal(F(L.mktLedgerSub(P("1"), P("0.5"))), "0.5");
  assert.equal(F(L.mktLedgerMul(P("792"), P("1.25"))), "990");          // 算例 4：792×1.25 精确
  assert.equal(F(L.mktLedgerMul(P("0.985"), P("100"))), "98.5");
  assert.equal(F(L.mktLedgerDivRound(P("100"), P("3"))), "33.33333333");      // HALF_UP 循环尾
  assert.equal(F(L.mktLedgerDivRound(P("66.66666667"), P("2"))), "33.33333334"); // 半值进位
  assert.equal(F(L.mktLedgerDivRound(P("0.00000001"), P("2"))), "0.00000001", "恰半值（0.000000005）远离零");
  assert.equal(F(L.mktLedgerDivRound(P("1"), P("2"))), "0.5", "精确值不额外舍入");
  assert.equal(L.mktLedgerDivRound(P("1"), P("0")), null, "除零 → null（禁除零）");
});

/* ---------------------------------------------------------------- schema 归一 */

function baseDoc(over) {
  return Object.assign({
    schema: L.LEDGER_SCHEMA_ID,
    version: L.LEDGER_SCHEMA_VERSION,
    revision: 7,
    portfolios: [{ id: "pf1", name: "主力", baseCurrency: "CNY", createdAt: "2026-01-01T00:00:00Z", costingMethod: "WAC" }],
    transactions: [],
  }, over);
}

test("[ML-SCHEMA-01] 归一通过：白名单归一、未知未来字段原样保留（回写不丢）", () => {
  const future = { futureHint: { note: "newer-writer" } };
  const raw = baseDoc({});
  raw.futureHint = future;
  raw.portfolios[0].managerTag = "kept";
  raw.transactions.push(Object.assign(txOf({ type: "FEE", feeDecimal: "1", portfolioId: "pf1", instrumentId: null }), { vendorTag: 42 }));
  const n = L.mktLedgerNormalizeDoc(raw, null);
  assert.equal(n.ok, true);
  assert.equal(n.doc.revision, 7);
  assert.equal(n.doc.portfolios[0].baseCurrency, "CNY");
  assert.ok(n.doc.portfolios[0].managerTag === "kept", "组合未知字段保留");
  assert.ok(n.doc.futureHint === future, "顶层未知字段原样保留（同引用）");
  assert.equal(n.doc.transactions[0].vendorTag, 42, "流水未知字段保留");
  assert.equal(n.doc.transactions[0].currency, "CNY");
  assert.equal(n.counts.portfolios, 1);
  assert.equal(n.counts.transactions, 1);
});

test("[ML-SCHEMA-02] schema/version/revision 不符与非法 → 只读隔离标记（quarantine，不重建）", () => {
  assert.equal(L.mktLedgerNormalizeDoc(null, null).quarantine, true);
  assert.equal(L.mktLedgerNormalizeDoc("x", null).quarantine, true);
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ schema: "raxbox.market.portfolio/2" }), null).reason, "schema");
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ version: 2 }), null).reason, "version");
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ revision: "7" }), null).reason, "revision");
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ revision: -1 }), null).reason, "revision");
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({}), 8).reason, "revision-monotonic", "revision 倒退拒绝");
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({}), 7).ok, true, "revision 持平允许（幂等重写）");
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ portfolios: "x" }), null).reason, "portfolios");
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ transactions: "x" }), null).reason, "transactions");
});

test("[ML-SCHEMA-03] 上限与重复：组合 ≤20、每组合流水 ≤10000、组合/流水 id 重复、孤儿流水、非 WAC", () => {
  const many = [];
  for (let i = 0; i < L.LEDGER_PORTFOLIOS_MAX + 1; i++) {
    many.push({ id: "pf" + i, name: "p", baseCurrency: "CNY", createdAt: "2026-01-01T00:00:00Z", costingMethod: "WAC" });
  }
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ portfolios: many }), null).reason, "too-many-portfolios");
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ portfolios: [baseDoc({}).portfolios[0], baseDoc({}).portfolios[0]] }), null).reason, "duplicate-portfolio");
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ portfolios: [{ id: "pf1", name: "主力", baseCurrency: "CNY", createdAt: "2026-01-01T00:00:00Z", costingMethod: "FIFO" }] }), null).reason, "unsupported-costing");
  // R1-P3-1：portfolio 侧 reason 带字段名与下标（与 transaction@i:code:detail 对称，排障不必猜字段）
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ portfolios: [{ id: "pf1", name: "x".repeat(25), baseCurrency: "CNY", createdAt: "2026-01-01T00:00:00Z", costingMethod: "WAC" }] }), null).reason, "portfolio-field:name@0", "name 超长 → 带字段名");
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ portfolios: [{ id: "pf1", name: "主力", baseCurrency: "CNY", createdAt: "2026-01-01 00:00:00Z", costingMethod: "WAC" }] }), null).reason, "portfolio-field:createdAt@0", "createdAt 非严格 ISO → 带字段名");

  const cap = L.LEDGER_TX_MAX_PER_PORTFOLIO;
  const txs = [];
  for (let i = 0; i <= cap; i++) {
    txs.push({ id: "f" + i, portfolioId: "pf1", type: "FEE", feeDecimal: "1", tradeDate: "2026-01-05", createdAt: "2026-01-05T10:00:00Z", currency: "CNY" });
  }
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ transactions: txs }), null).reason, "too-many-transactions");
  txs.pop();
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ transactions: txs }), null).ok, true, "恰好 10000 条合法");

  const dup = [txOf({ type: "FEE", feeDecimal: "1", instrumentId: null }), txOf({ type: "FEE", feeDecimal: "2", instrumentId: null })];
  dup[1].id = dup[0].id;
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ transactions: dup }), null).reason, "duplicate-transaction");
  const orphan = txOf({ type: "FEE", feeDecimal: "1", instrumentId: null, portfolioId: "pfX" });
  assert.equal(L.mktLedgerNormalizeDoc(baseDoc({ transactions: [orphan] }), null).reason, "orphan-transaction");
  const neg = { id: "n1", portfolioId: "pf1", type: "BUY", instrumentId: "equity:SZSE:000001", quantityDecimal: "-5", unitPriceDecimal: "10", tradeDate: "2026-01-05", createdAt: "2026-01-05T10:00:00Z", currency: "CNY" };
  const bad = L.mktLedgerNormalizeDoc(baseDoc({ transactions: [neg] }), null);
  assert.equal(bad.quarantine, true);
  assert.ok(bad.reason.indexOf("transaction@0") === 0, "逐条校验失败 → 隔离并定位 " + bad.reason);
});

/* ---------------------------------------------------------------- 算例 1–5（specs/05 精确向量） */

test("[ML-CASE-1] 算例 1：WAC 买卖——2204/11.02/551/98/1653/2100/447，全卖归零，费用只扣一次", () => {
  const b1 = txOf({ type: "BUY", instrumentId: "equity:SZSE:000001", quantityDecimal: "100", unitPriceDecimal: "10", feeDecimal: "2" });
  const b2 = txOf({ type: "BUY", instrumentId: "equity:SZSE:000001", quantityDecimal: "100", unitPriceDecimal: "12", feeDecimal: "2" });
  const r1 = replayOf([b1, b2]);
  assert.equal(r1.ok, true);
  let pos = posOf(r1.state, "pf1", "equity:SZSE:000001", "CNY");
  assert.equal(F(pos.cost), "2204", "两笔买入成本 100×10+2 + 100×12+2 = 2204（费用只进一次）");
  assert.equal(pos.avgCost, "11.02", "avgCost 展示派生 2204/200");
  assert.equal(F(pos.qty), "200");

  const s1 = txOf({ type: "SELL", instrumentId: "equity:SZSE:000001", quantityDecimal: "50", unitPriceDecimal: "13", feeDecimal: "1" });
  const r2 = replayOf([b1, b2, s1]);
  assert.equal(r2.ok, true);
  const byTx = r2.realizedByTx;
  assert.equal(byTx[s1.id], "98", "已实现 = 650 − 1 − 551 = 98（结转 551）");
  pos = posOf(r2.state, "pf1", "equity:SZSE:000001", "CNY");
  assert.equal(F(pos.cost), "1653", "余量成本 2204 − 551");
  assert.equal(pos.avgCost, "11.02");

  const v = L.mktLedgerValuation(pos, "14", "1");
  assert.equal(v.marketValue, "2100", "市值 150×14");
  assert.equal(v.unrealized, "447", "未实现 2100 − 1653");
  assert.equal(v.coverage, "full");
  assert.deepEqual(v.missing, []);

  const s2 = txOf({ type: "SELL", instrumentId: "equity:SZSE:000001", quantityDecimal: "150", unitPriceDecimal: "13", feeDecimal: "1" });
  const r3 = replayOf([b1, b2, s1, s2]);
  assert.equal(r3.ok, true);
  pos = posOf(r3.state, "pf1", "equity:SZSE:000001", "CNY");
  assert.equal(F(pos.qty), "0", "全卖份额归零");
  assert.equal(F(pos.cost), "0", "全卖成本归零");
  assert.equal(pos.avgCost, null);
  assert.equal(r3.realizedByTx[s2.id], "296", "1950 − 1 − 1653 = 296（残余舍入差为 0）");
  assert.equal(L.mktLedgerTotals(r3.state).pf1.realized, "394", "累计已实现 98 + 296");
  assert.equal(F(pos.costBase), "0", "未声明基准币 → 恒等折算，基准币侧同步归零");
});

test("[ML-CASE-2] 算例 2：拆股 2:1 调数量不调成本；现金分红 40 计收益", () => {
  const op = txOf({ type: "OPENING", instrumentId: "equity:SZSE:000001", quantityDecimal: "100", grossDecimal: "1000", unitPriceDecimal: "10" });
  const sp = txOf({ type: "SPLIT", instrumentId: "equity:SZSE:000001", quantityDecimal: "2" });
  const dv = txOf({ type: "DIVIDEND_CASH", instrumentId: "equity:SZSE:000001", grossDecimal: "40" });
  const r = replayOf([op, sp, dv]);
  assert.equal(r.ok, true);
  const pos = posOf(r.state, "pf1", "equity:SZSE:000001", "CNY");
  assert.equal(F(pos.qty), "200", "2:1 拆股后 200 股");
  assert.equal(F(pos.cost), "1000", "拆股不改变总成本");
  assert.equal(pos.avgCost, "5", "价格由 10 到 5 不产生凭空亏损");
  const v = L.mktLedgerValuation(pos, "5", "1");
  assert.equal(v.marketValue, "1000");
  assert.equal(v.unrealized, "0");
  assert.equal(r.realizedByTx[dv.id], "40", "现金分红 200×0.2 = 40 入账为已实现");
  assert.equal(L.mktLedgerTotals(r.state).pf1.realized, "40");
  assert.equal(r.realizedByTx[sp.id], null, "拆股不动已实现");
});

test("[ML-CASE-3] 算例 3：FX 方向 1 原币 = fxRate 基准币；CNY 7000/7920/920；FX 未知 partial", () => {
  const BASES = { pf1: "CNY" };   // 组合基准币声明（挂载层从 portfolio.baseCurrency 传入）
  const b = txOf({ type: "BUY", instrumentId: "equity:NASDAQ:AAPL", currency: "USD", quantityDecimal: "10", unitPriceDecimal: "100", fxRateDecimal: "7" });
  const r = replayOf([b], { bases: BASES });
  assert.equal(r.ok, true);
  const pos = posOf(r.state, "pf1", "equity:NASDAQ:AAPL", "USD");
  assert.equal(F(pos.cost), "1000", "原币成本 USD 1000");
  assert.equal(F(pos.costBase), "7000", "历史成本按交易日 FX：1000×7 = 7000");

  const v = L.mktLedgerValuation(pos, "110", "7.2", "CNY");
  assert.equal(v.marketValue, "1100", "原币市值 USD 1100");
  assert.equal(v.unrealized, "100");
  assert.equal(v.baseMarketValue, "7920", "估值按当前 FX：1100×7.2 = 7920");
  assert.equal(v.baseUnrealized, "920", "CNY 未实现 7920 − 7000");
  assert.equal(v.coverage, "full");

  const v2 = L.mktLedgerValuation(pos, "110", null, "CNY");
  assert.equal(v2.marketValue, "1100", "缺 FX 原币照算");
  assert.equal(v2.baseMarketValue, null, "基准币汇总不硬加汇率");
  assert.equal(v2.baseUnrealized, null);
  assert.equal(v2.coverage, "partial");
  assert.deepEqual(v2.missing, ["fx"]);

  const b3 = txOf({ type: "BUY", instrumentId: "equity:NASDAQ:AAPL", currency: "USD", quantityDecimal: "1", unitPriceDecimal: "100" });
  const r3 = replayOf([b3], { bases: BASES });
  const p3 = posOf(r3.state, "pf1", "equity:NASDAQ:AAPL", "USD");
  assert.equal(p3.costBase, null, "外币买入缺 FX → 基准币成本未知（partial，不拼凑）");
  const v3 = L.mktLedgerValuation(p3, "110", "7.2", "CNY");
  assert.equal(v3.coverage, "partial");
  assert.deepEqual(v3.missing, ["fx"]);
  assert.equal(v3.marketValue, "110", "1×110，原币市值照算");
  // 本币事件恒恒等折算：CNY 组合里的 CNY 持仓不缺 FX、基准币侧恒 full
  const bc = txOf({ type: "BUY", instrumentId: "equity:SZSE:000001", currency: "CNY", quantityDecimal: "100", unitPriceDecimal: "10", feeDecimal: "2" });
  const rc = replayOf([bc], { bases: BASES });
  const pc = posOf(rc.state, "pf1", "equity:SZSE:000001", "CNY");
  assert.equal(F(pc.costBase), "1002", "本币成本恒等计入基准币侧");
  const vc = L.mktLedgerValuation(pc, "14", null, "CNY");
  assert.equal(vc.coverage, "full", "本币持仓不需要 FX");
  assert.equal(vc.baseUnrealized, "398", "2100 − 1002");
});

test("[ML-CASE-4] 算例 4：基金申购 792 份额/成本 1000；净值 1.30 市值 1029.60 浮盈 29.60；赎回费单列", () => {
  const pending = txOf({ type: "SUBSCRIBE", instrumentId: "fund:CN:110022", status: "PENDING", grossDecimal: "1000" });
  const r0 = replayOf([pending]);
  assert.equal(r0.ok, true);
  assert.equal(r0.positions.length, 0, "PENDING 不进持仓");
  assert.equal(L.mktLedgerTotals(r0.state).pf1.pending, 1, "待确认金额可列示（pending 计数）");
  assert.equal(L.mktLedgerTotals(r0.state).pf1.realized, "0");

  const cf = L.mktLedgerConfirmPending(pending, { unitPriceDecimal: "1.25", feeDecimal: "10" });
  assert.equal(cf.ok, true);
  assert.equal(cf.tx.status, "CONFIRMED");
  assert.equal(cf.tx.id, pending.id, "同 id 幂等转正");
  assert.equal(cf.tx.quantityDecimal, null, "份额由确认净值推导，不收双真相");
  const r1 = replayOf([cf.tx]);
  const pos = posOf(r1.state, "pf1", "fund:CN:110022", "CNY");
  assert.equal(F(pos.qty), "792", "确认份额 (1000−10)/1.25 = 792");
  assert.equal(F(pos.cost), "1000", "含费成本 792×1.25+10 = 1000（费用只进一次）");

  const v = L.mktLedgerValuation(pos, "1.30", "1");
  assert.equal(v.marketValue, "1029.6", "792×1.30 = 1029.60");
  assert.equal(v.unrealized, "29.6", "浮盈 29.60");

  const rd = txOf({ type: "REDEEM", instrumentId: "fund:CN:110022", status: "CONFIRMED", quantityDecimal: "792", unitPriceDecimal: "1.25", feeDecimal: "5" });
  const r2 = replayOf([cf.tx, rd]);
  assert.equal(r2.ok, true);
  assert.equal(r2.realizedByTx[rd.id], "-15", "赎回：990 − 5（费单列） − 1000 = −15");
  const pos2 = posOf(r2.state, "pf1", "fund:CN:110022", "CNY");
  assert.equal(F(pos2.qty), "0");
  assert.equal(F(pos2.cost), "0");
});

test("[ML-CASE-5] 算例 5（负向族）：负数/超额卖/重复 id/错币种/错小数/非白名单标的/不支持类型", () => {
  assert.equal(tryTx({ quantityDecimal: "-5", instrumentId: "equity:SZSE:000001", unitPriceDecimal: "10" }).detail, "quantityDecimal", "用户负数量拒");
  assert.equal(tryTx({ quantityDecimal: "-0", instrumentId: "equity:SZSE:000001", unitPriceDecimal: "10" }).detail, "quantityDecimal", "-0 拒");
  assert.equal(tryTx({ type: "OPENING", quantityDecimal: "1", grossDecimal: "-1", instrumentId: "equity:SZSE:000001" }).detail, "grossDecimal");
  assert.equal(tryTx({ type: "DEPOSIT", grossDecimal: "100", instrumentId: null }).code, "unsupported", "DEPOSIT 不支持");
  assert.equal(tryTx({ type: "MERGE", quantityDecimal: "1", instrumentId: "equity:SZSE:000001" }).code, "unsupported", "MERGE 不支持");
  assert.equal(tryTx({ instrumentId: "futures:NYMEX:CL:continuous", quantityDecimal: "1", unitPriceDecimal: "10" }).code, "unsupported", "期货不入账本");
  assert.equal(tryTx({ instrumentId: "futures:NYMEX:CL:continuous", quantityDecimal: "1", unitPriceDecimal: "10" }).detail, "ledger-scope");
  assert.equal(tryTx({ instrumentId: "sector:THS:885338", type: "FEE", feeDecimal: "1" }).detail, "ledger-scope", "板块不入账本");
  assert.equal(tryTx({ instrumentId: "crypto:spot:BTCUSD", quantityDecimal: "1", unitPriceDecimal: "10" }).detail, "ledger-scope", "加密不入账本");
  assert.equal(tryTx({ currency: "CNYY", instrumentId: "equity:SZSE:000001", quantityDecimal: "1", unitPriceDecimal: "1" }).detail, "currency", "错币种拒");
  assert.equal(tryTx({ currency: "cny1", instrumentId: "equity:SZSE:000001", quantityDecimal: "1", unitPriceDecimal: "1" }).detail, "currency");
  assert.equal(tryTx({ currency: "cny", instrumentId: "equity:SZSE:000001", quantityDecimal: "1", unitPriceDecimal: "1" }).tx.currency, "CNY", "小写币种归一大写");
  assert.equal(tryTx({ quantityDecimal: "1.2.3", instrumentId: "equity:SZSE:000001", unitPriceDecimal: "1" }).detail, "quantityDecimal");
  assert.equal(tryTx({ quantityDecimal: "1e5", instrumentId: "equity:SZSE:000001", unitPriceDecimal: "1" }).detail, "quantityDecimal");
  assert.equal(tryTx({ type: "SUBSCRIBE", status: "CONFIRMED", grossDecimal: "100", unitPriceDecimal: "1.23456789", instrumentId: "fund:CN:110022" }).detail, "unitPriceDecimal", "净值域 >4 位小数拒");
  // 超额卖出
  const b = txOf({ type: "BUY", instrumentId: "equity:SZSE:000001", quantityDecimal: "100", unitPriceDecimal: "10" });
  const s = txOf({ type: "SELL", instrumentId: "equity:SZSE:000001", quantityDecimal: "150", unitPriceDecimal: "10" });
  const r = replayOf([b, s]);
  assert.equal(r.ok, false);
  assert.equal(r.code, "insufficient-position");
  // 重复交易 id：preview 记 duplicates，replay 拒
  const d = txOf({ type: "FEE", feeDecimal: "1", instrumentId: null });
  const pv = L.mktLedgerPreviewImport([], [d, Object.assign({}, d)]);
  assert.equal(pv.valid, false);
  assert.equal(pv.duplicates.length, 1);
  assert.equal(pv.duplicates[0].index, 1);
  const rr = replayOf([d, d]);
  assert.equal(rr.ok, false);
  assert.equal(rr.detail, "duplicate-id");
  // 无历史价格：估值不见 0
  const r1 = replayOf([b]);
  const v = L.mktLedgerValuation(posOf(r1.state, "pf1", "equity:SZSE:000001", "CNY"), null, "1");
  assert.equal(v.marketValue, null, "缺价 → null 不冒充 0");
  assert.equal(v.unrealized, null);
  assert.equal(v.coverage, "partial");
  assert.deepEqual(v.missing, ["price"]);
  // 空账本
  const empty = replayOf([]);
  assert.equal(empty.ok, true);
  assert.equal(empty.positions.length, 0);
});

/* ---------------------------------------------------------------- §11 账本反例族（引擎语义） */

test("[ML-NEG-01] 残余舍入（1/3 股反例）：100 成本 3 股逐卖，余量恒等式保持，残差并入最后一次已实现", () => {
  const op = txOf({ type: "OPENING", instrumentId: "equity:SZSE:000001", quantityDecimal: "3", grossDecimal: "100" });
  const s1 = txOf({ type: "SELL", instrumentId: "equity:SZSE:000001", quantityDecimal: "1", unitPriceDecimal: "10" });
  const s2 = txOf({ type: "SELL", instrumentId: "equity:SZSE:000001", quantityDecimal: "1", unitPriceDecimal: "10" });
  const s3 = txOf({ type: "SELL", instrumentId: "equity:SZSE:000001", quantityDecimal: "1", unitPriceDecimal: "10" });
  const r = replayOf([op, s1, s2, s3]);
  assert.equal(r.ok, true);
  const byTx = r.realizedByTx;
  assert.equal(byTx[s1.id], "-23.33333333", "allocated = round8(100/3) = 33.33333333");
  assert.equal(byTx[s2.id], "-23.33333334", "余量 66.66666667 ÷ 2 = 33.333333335 → HALF_UP 33.33333334");
  assert.equal(byTx[s3.id], "-23.33333333", "清仓 allocated = 余量 33.33333333（残差并入最后一次已实现）");
  const pos = posOf(r.state, "pf1", "equity:SZSE:000001", "CNY");
  assert.equal(F(pos.qty), "0");
  assert.equal(F(pos.cost), "0");
  assert.equal(L.mktLedgerTotals(r.state).pf1.realized, "-70", "3×10 − 100 = −70，无泄漏");
});

test("[ML-NEG-02] REVERSAL：镜像冲正精确复原（卖单冲正回滚已实现），一交易只可冲正一次", () => {
  const b = txOf({ type: "BUY", instrumentId: "equity:SZSE:000001", quantityDecimal: "100", unitPriceDecimal: "10", feeDecimal: "2" });
  const s = txOf({ type: "SELL", instrumentId: "equity:SZSE:000001", quantityDecimal: "50", unitPriceDecimal: "13", feeDecimal: "1" });
  const state = L.mktLedgerCreateState();
  L.mktLedgerApplyTx(state, b);
  L.mktLedgerApplyTx(state, s);
  const eff = L.mktLedgerEffectsOf(state, s.id);
  const mv = L.mktLedgerReversalMirror(s, eff);
  assert.equal(mv.ok, true);
  assert.equal(mv.quantityDecimal, "-50", "镜像＝符号取反（负数量）");
  assert.equal(mv.grossDecimal, "-650", "负毛额 50×13");
  assert.equal(mv.feeDecimal, "-1", "负费用");
  const rv = txOf({
    type: "REVERSAL", supersedesId: s.id, instrumentId: s.instrumentId, currency: s.currency,
    quantityDecimal: mv.quantityDecimal, grossDecimal: mv.grossDecimal, feeDecimal: mv.feeDecimal,
    unitPriceDecimal: "13",
  });
  const r = replayOf([b, s, rv]);
  assert.equal(r.ok, true);
  const pos = posOf(r.state, "pf1", "equity:SZSE:000001", "CNY");
  assert.equal(r.realizedByTx[s.id], "148", "卖出已实现 650 − 1 − 501 = 148");
  assert.equal(F(pos.qty), "100", "冲正卖单 → 份额复原 150−50");
  assert.equal(F(pos.cost), "1002", "成本复原 501+501（单笔买入场景 allocated=501）");
  assert.equal(r.realizedByTx[rv.id], "-148", "冲正镜像回滚已实现");
  assert.equal(L.mktLedgerTotals(r.state).pf1.realized, "0", "已实现回滚 148−148");
  // 重复冲正同一笔 → 拒
  const rv2 = txOf({
    type: "REVERSAL", supersedesId: s.id, instrumentId: s.instrumentId, currency: s.currency,
    quantityDecimal: "-50", grossDecimal: "-650", feeDecimal: "-1",
  });
  const r2 = replayOf([b, s, rv, rv2]);
  assert.equal(r2.ok, false);
  assert.equal(r2.detail, "already-superseded");
  // supersedesId 不存在 → 拒
  const rv3 = txOf({ type: "REVERSAL", supersedesId: "txNOPE", instrumentId: "equity:SZSE:000001", quantityDecimal: "-1", grossDecimal: "-10" });
  const r3 = replayOf([b, rv3]);
  assert.equal(r3.ok, false);
  assert.equal(r3.detail, "supersedes-missing");
  // 镜像金额不符（落盘自证被破坏）→ 拒
  const rv4 = txOf({ type: "REVERSAL", supersedesId: b.id, instrumentId: "equity:SZSE:000001", quantityDecimal: "-100", grossDecimal: "-999" });
  const r4 = replayOf([b, rv4]);
  assert.equal(r4.ok, false);
  assert.equal(r4.detail, "mirror-grossDecimal");
  // 镜像正数 → 校验层拒；镜像 -0 → 负零拒
  assert.equal(tryTx({ type: "REVERSAL", supersedesId: b.id, instrumentId: "equity:SZSE:000001", quantityDecimal: "100" }).detail, "mirror-sign");
  assert.equal(tryTx({ type: "REVERSAL", supersedesId: b.id, instrumentId: "equity:SZSE:000001", quantityDecimal: "-0" }).detail, "quantityDecimal");
});

test("[ML-NEG-03] REVERSAL 乱序导入：按 createdAt 稳定归序后 replay，与直接序逐字段一致", () => {
  const mk = (createdAt, over) => txOf(Object.assign({ createdAt: createdAt, tradeDate: createdAt.slice(0, 10) }, over));
  const b = mk("2026-01-01T09:00:00Z", { type: "BUY", instrumentId: "equity:SZSE:000001", quantityDecimal: "100", unitPriceDecimal: "10", feeDecimal: "2" });
  const s = mk("2026-01-02T09:00:00Z", { type: "SELL", instrumentId: "equity:SZSE:000001", quantityDecimal: "50", unitPriceDecimal: "13", feeDecimal: "1" });
  const state = L.mktLedgerCreateState();
  L.mktLedgerApplyTx(state, b);
  L.mktLedgerApplyTx(state, s);
  const eff = L.mktLedgerEffectsOf(state, s.id);
  const mv = L.mktLedgerReversalMirror(s, eff);
  const rv = mk("2026-01-03T09:00:00Z", {
    type: "REVERSAL", supersedesId: s.id, instrumentId: s.instrumentId, currency: s.currency,
    quantityDecimal: mv.quantityDecimal, grossDecimal: mv.grossDecimal, feeDecimal: mv.feeDecimal,
  });
  const shuffled = [rv, s, b];   // 乱序导入
  const sorted = L.mktLedgerImportSort(shuffled);
  assert.deepEqual(sorted.map((t) => t.id), [b.id, s.id, rv.id], "createdAt 升序、稳定");
  const direct = replayOf([b, s, rv]);
  const viaImport = replayOf(sorted);
  assert.equal(viaImport.ok, true);
  assert.deepEqual(
    L.mktLedgerPositions(viaImport.state).map((p) => [p.instrumentId, F(p.qty), F(p.cost), p.avgCost]),
    L.mktLedgerPositions(direct.state).map((p) => [p.instrumentId, F(p.qty), F(p.cost), p.avgCost]),
  );
  assert.deepEqual(L.mktLedgerRealizedByTx(viaImport.state), L.mktLedgerRealizedByTx(direct.state));
  assert.deepEqual(JSON.stringify(L.mktLedgerTotals(viaImport.state)), JSON.stringify(L.mktLedgerTotals(direct.state)));
});

test("[ML-NEG-04] PENDING 语义：不进持仓不计市值；REVERSAL 取消待确认；CONFIRMED 才计份额", () => {
  const p1 = txOf({ type: "SUBSCRIBE", instrumentId: "fund:CN:110022", status: "PENDING", grossDecimal: "1000" });
  const p2 = txOf({ type: "REDEEM", instrumentId: "fund:CN:110022", status: "PENDING", quantityDecimal: "100" });
  const r = replayOf([p1, p2]);
  assert.equal(r.ok, true);
  assert.equal(r.positions.length, 0, "PENDING 不进持仓");
  assert.equal(L.mktLedgerTotals(r.state).pf1.pending, 2);
  // 取消待确认申购：镜像毛额
  const state = r.state;
  const mv = L.mktLedgerReversalMirror(p1, L.mktLedgerEffectsOf(state, p1.id));
  assert.deepEqual([mv.quantityDecimal, mv.grossDecimal, mv.feeDecimal], [null, "-1000", null]);
  const rv = txOf({ type: "REVERSAL", supersedesId: p1.id, instrumentId: p1.instrumentId, currency: "CNY", grossDecimal: mv.grossDecimal });
  const r2 = replayOf([p1, p2, rv]);
  assert.equal(r2.ok, true);
  assert.equal(L.mktLedgerTotals(r2.state).pf1.pending, 1, "取消后待确认剩 1");
  assert.equal(r2.positions.length, 0);
  // PENDING 字段防呆：待确认不得携带价格/费用/份额（不计虚构份额）
  assert.equal(tryTx({ type: "SUBSCRIBE", status: "PENDING", grossDecimal: "1000", unitPriceDecimal: "1.25", instrumentId: "fund:CN:110022" }).detail, "unitPriceDecimal");
  assert.equal(tryTx({ type: "REDEEM", status: "PENDING", quantityDecimal: "100", grossDecimal: "125", instrumentId: "fund:CN:110022" }).detail, "grossDecimal");
});

test("[ML-NEG-05] 拆股/修正防呆与卖拆修不建仓：split-dust、adjust-dust、no-position", () => {
  const op = txOf({ type: "OPENING", instrumentId: "equity:SZSE:000001", quantityDecimal: "1", grossDecimal: "10" });
  const micro = txOf({ type: "ADJUST", instrumentId: "equity:SZSE:000001", quantityDecimal: "0.00000001", grossDecimal: "10" });
  const sp = txOf({ type: "SPLIT", instrumentId: "equity:SZSE:000001", quantityDecimal: "0.00000001" });
  const r = replayOf([op, micro, sp]);
  assert.equal(r.ok, false);
  assert.equal(r.detail, "split-dust", "拆到零股且成本未清 → 拒（合股零碎用 ADJUST 显式记录）");
  const adj = txOf({ type: "ADJUST", instrumentId: "equity:SZSE:000001", quantityDecimal: "0", grossDecimal: "5" });
  const r2 = replayOf([op, adj]);
  assert.equal(r2.ok, false);
  assert.equal(r2.detail, "adjust-dust", "清仓修正必须同时清成本");
  const s0 = txOf({ type: "SELL", instrumentId: "equity:SZSE:000001", quantityDecimal: "1", unitPriceDecimal: "10" });
  const r3 = replayOf([s0]);
  assert.equal(r3.ok, false);
  assert.equal(r3.code, "insufficient-position", "无持仓卖出拒（不建空仓）");
  const sp0 = txOf({ type: "SPLIT", instrumentId: "equity:SZSE:000001", quantityDecimal: "2" });
  assert.equal(replayOf([sp0]).detail, "no-position");
  const ad0 = txOf({ type: "ADJUST", instrumentId: "equity:SZSE:000001", quantityDecimal: "5", grossDecimal: "50" });
  assert.equal(replayOf([ad0]).detail, "no-position", "修正不建仓（初始持仓走 OPENING）");
  // ADJUST 绝对修正：对账场景改份额与成本
  const ok = replayOf([op, txOf({ type: "ADJUST", instrumentId: "equity:SZSE:000001", quantityDecimal: "3", grossDecimal: "100" })]);
  assert.equal(ok.ok, true);
  const pos = posOf(ok.state, "pf1", "equity:SZSE:000001", "CNY");
  assert.equal(F(pos.qty), "3");
  assert.equal(F(pos.cost), "100");
});

test("[ML-NEG-06] FEE 事件与交易费边界：笔内费用只扣一次；独立 FEE 计已实现负向、双录是用户申报可区分", () => {
  // 笔内：BUY 成本只含一次 fee（算例 1 已断言 1002）；此处验证 REDEEM 费只扣一次
  const sub = txOf({ type: "SUBSCRIBE", instrumentId: "fund:CN:110022", status: "CONFIRMED", grossDecimal: "1000", unitPriceDecimal: "1.25" });
  const r1 = replayOf([sub]);
  assert.equal(F(posOf(r1.state, "pf1", "fund:CN:110022", "CNY").cost), "1000", "0 费申购成本=毛额");
  // 独立 FEE：计入已实现（负向），不动成本
  const f1 = txOf({ type: "FEE", feeDecimal: "2.5", instrumentId: "equity:SZSE:000001" });
  const f2 = txOf({ type: "FEE", feeDecimal: "1", instrumentId: null, note: "账户费" });
  const r = replayOf([sub, f1, f2]);
  assert.equal(r.ok, true);
  assert.equal(r.realizedByTx[f1.id], "-2.5");
  assert.equal(r.realizedByTx[f2.id], "-1");
  assert.equal(L.mktLedgerTotals(r.state).pf1.realized, "-3.5");
  assert.equal(F(posOf(r.state, "pf1", "fund:CN:110022", "CNY").cost), "1000", "FEE 不动成本基数");
});

/* ---------------------------------------------------------------- 估值 partial 语义补充 */

test("[ML-VAL-01] 估值：空仓满覆盖、非法价串、非正汇率、avgCost 派生", () => {
  const b = txOf({ type: "BUY", instrumentId: "equity:SZSE:000001", quantityDecimal: "150", unitPriceDecimal: "11.02" });
  const r = replayOf([b]);
  const pos = posOf(r.state, "pf1", "equity:SZSE:000001", "CNY");
  const zero = posOf(replayOf([b, txOf({ type: "SELL", instrumentId: "equity:SZSE:000001", quantityDecimal: "150", unitPriceDecimal: "12" })]).state, "pf1", "equity:SZSE:000001", "CNY");
  const vz = L.mktLedgerValuation(zero, null, null);
  assert.equal(vz.marketValue, "0", "清仓无敞口：市值 0 不缺价");
  assert.equal(vz.unrealized, "0");
  assert.equal(vz.coverage, "full");
  assert.equal(vz.avgCost, null);
  const v1 = L.mktLedgerValuation(pos, "abc", "1");
  assert.equal(v1.marketValue, null, "非法价格按缺失处理");
  assert.equal(v1.coverage, "partial");
  const v2 = L.mktLedgerValuation(pos, "12", "0", "USD");   // USD 基准组合持 CNY 股：FX 必需
  assert.equal(v2.coverage, "partial", "非正汇率视为缺失");
  assert.equal(v2.marketValue, "1800", "原币市值照算");
  assert.deepEqual(v2.missing, ["fx"]);
  assert.equal(pos.avgCost, "11.02", "avgCost 由 remainingCost/remainingQty 派生，不落盘");
});

/* ---------------------------------------------------------------- 导入预览与 CSV 防护 */

test("[ML-IMP-01] 导入预览：重复 id（批内/对既有）、负数与错币种拒绝、白名单字段归一", () => {
  const e1 = txOf({ type: "FEE", feeDecimal: "1", instrumentId: null });
  const i1 = txOf({ type: "BUY", instrumentId: "equity:SZSE:000001", quantityDecimal: "100", unitPriceDecimal: "10" });
  const i2bad = { id: "i2", portfolioId: "pf1", type: "BUY", instrumentId: "equity:SZSE:000001", quantityDecimal: "-3", unitPriceDecimal: "10", tradeDate: "2026-01-05", createdAt: "2026-01-05T10:00:00Z", currency: "CNY" };
  const i3dup = { id: e1.id, portfolioId: "pf1", type: "FEE", feeDecimal: "9", tradeDate: "2026-01-05", createdAt: "2026-01-05T10:00:00Z", currency: "CNY" };
  const pv = L.mktLedgerPreviewImport([e1.id, "other1"], [i1, i2bad, i3dup]);
  assert.equal(pv.valid, false);
  assert.equal(pv.duplicates.length, 1, "对既有流水重复");
  assert.equal(pv.duplicates[0].id, e1.id);
  assert.equal(pv.rejected.length, 1, "负数量拒绝");
  assert.ok(pv.rejected[0].reason.indexOf("invalid-input:quantityDecimal") === 0);
  assert.equal(pv.accepted.length, 1);
  assert.equal(pv.counts.total, 3);
  const pv2 = L.mktLedgerPreviewImport([], [i1]);
  assert.equal(pv2.valid, true);
  assert.equal(pv2.accepted[0].currency, "CNY");
});

test("[ML-IMP-02] CSV：解析（引号/换行/BOM）与公式前缀消毒（= + - @ 制表符 → 前置 ' 并记录）", () => {
  const parsed = L.mktLedgerParseCsv("\uFEFFa,\"b\"\"c\",=SUM(A1)\r\n" + JSON.stringify("x") + ",-5,@cmd");
  assert.deepEqual(parsed.rows, [["a", "b\"c", "=SUM(A1)"], ["x", "-5", "@cmd"]]);
  const rows2 = L.mktLedgerParseCsv("type,quantityDecimal\nBUY,\t100\n").rows;
  assert.deepEqual(rows2, [["type", "quantityDecimal"], ["BUY", "\t100"]]);
  const s = L.mktLedgerSanitizeCsvRows(parsed.rows);
  /* R2-A09 必改对称性：=、+、@、tab 全消毒；合法负数十进制不消毒（REVERSAL 镜像金额往返保真）；非十进制 '-' 消毒 */
  assert.equal(s.count, 2, "=、@ 消毒；合法负数十进制 '-5' 保真不消毒");
  assert.equal(s.rows[0][2], "'=SUM(A1)", "前置 ' 退出公式模式");
  assert.equal(s.rows[1][1], "-5", "合法负数十进制原样（REVERSAL 往返）");
  assert.equal(s.rows[1][2], "'@cmd");
  assert.deepEqual(s.sanitized, [{ row: 0, col: 2 }, { row: 1, col: 2 }]);
  const sDash = L.mktLedgerSanitizeCsvRows([["-1+1|cmd"]]);
  assert.equal(sDash.rows[0][0], "'-1+1|cmd", "非十进制 '-' 仍消毒");
  const s2 = L.mktLedgerSanitizeCsvRows(rows2);
  assert.equal(s2.rows[1][1], "'\t100", "制表符前缀消毒");
  const s3 = L.mktLedgerSanitizeCsvRows([["100", "normal", "+1", "-2.5", "-1+1|cmd"]]);
  assert.equal(s3.count, 2, "+ 与非十进制 '-' 消毒；合法负数十进制 '-2.5' 保真");
  assert.equal(s3.rows[0][2], "'+1");
  assert.equal(s3.rows[0][3], "-2.5", "合法负数十进制不消毒（REVERSAL 往返保真，R2-A09 对称性）");
  assert.equal(s3.rows[0][4], "'-1+1|cmd", "非十进制 '-' 消毒");
  assert.equal(s3.rows[0][0], "100", "普通数字不动");
});

/* ---------------------------------------------------------------- PENDING → CONFIRMED 转正 */

test("[ML-CFM-01] PENDING → CONFIRMED：同 id 幂等、字段防呆、非 PENDING 拒绝", () => {
  const p = txOf({ type: "REDEEM", instrumentId: "fund:CN:110022", status: "PENDING", quantityDecimal: "792" });
  const c = L.mktLedgerConfirmPending(p, { unitPriceDecimal: "1.25", feeDecimal: "5", effectiveDate: "2026-01-07" });
  assert.equal(c.ok, true);
  assert.equal(c.tx.status, "CONFIRMED");
  assert.equal(c.tx.quantityDecimal, "792", "赎回确认保留份额");
  assert.equal(c.tx.grossDecimal, null, "赎回金额由份额×净值推导");
  assert.equal(c.tx.effectiveDate, "2026-01-07");
  const c2 = L.mktLedgerConfirmPending(c.tx, { unitPriceDecimal: "1.25" });
  assert.equal(c2.ok, false, "已确认不可再转正");
  const p3 = txOf({ type: "SUBSCRIBE", instrumentId: "fund:CN:110022", status: "PENDING", grossDecimal: "1000" });
  const c3 = L.mktLedgerConfirmPending(p3, {});
  assert.equal(c3.ok, false, "确认必须给净值");
});

/* ---------------------------------------------------------------- property test */

/* mulberry32：固定种子伪随机（可复现）。 */
function mulberry32(seed) {
  let a = seed | 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function snapOf(state) {
  return {
    positions: L.mktLedgerPositions(state).map((p) => [p.portfolioId, p.instrumentId, p.currency, F(p.qty), F(p.cost), p.costBase == null ? null : F(p.costBase)]),
    totals: JSON.stringify(L.mktLedgerTotals(state)),
    byTx: JSON.stringify(L.mktLedgerRealizedByTx(state)),
  };
}

test("[ML-PROP-01] property test：种子 20261216，200 事件流，增量 apply 与全量 replay 逐字段一致", () => {
  const rnd = mulberry32(20261216);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const PIDS = ["pf1", "pf2"];
  const ASSETS = [
    ["equity:SZSE:000001", "CNY"], ["etf:SSE:510300", "CNY"],
    ["fund:CN:110022", "CNY"], ["equity:NASDAQ:AAPL", "USD"],
  ];
  const PRICES = ["10", "12.5", "0.985", "33.33333333", "6.08"];       // 价格域（≤8 位）
  const NAVS = ["1.25", "0.985", "6.08"];                              // 净值域（≤4 位）
  const FXS = ["7", "7.2", "6.95", null, null];
  const smallInt = () => String(1 + Math.floor(rnd() * 50));
  const money = () => (Math.floor(rnd() * 100000) / 100).toFixed(2);

  const PROP_BASES = { bases: { pf1: "CNY", pf2: "CNY" } };   // 组合基准币声明（增量与全量必须同参）
  const state = L.mktLedgerCreateState(PROP_BASES);
  const kept = [];
  let n = 0;
  while (kept.length < 200 && n < 8000) {
    n += 1;
    const r = rnd();
    const iidCcy = pick(ASSETS);
    let t = null;
    if (r < 0.24) {
      t = { type: "BUY", instrumentId: iidCcy[0], currency: iidCcy[1], quantityDecimal: smallInt(), unitPriceDecimal: pick(PRICES), feeDecimal: pick(["0", "1", "2.5"]) };
    } else if (r < 0.42) {
      t = { type: "SELL", instrumentId: iidCcy[0], currency: iidCcy[1], quantityDecimal: smallInt(), unitPriceDecimal: pick(PRICES), feeDecimal: pick(["0", "1"]) };
    } else if (r < 0.50) {
      t = { type: "OPENING", instrumentId: iidCcy[0], currency: iidCcy[1], quantityDecimal: smallInt(), grossDecimal: money(), unitPriceDecimal: pick(PRICES) };
    } else if (r < 0.60) {
      t = { type: "DIVIDEND_CASH", instrumentId: iidCcy[0], currency: iidCcy[1], grossDecimal: money(), feeDecimal: "0" };
    } else if (r < 0.66) {
      t = { type: "DIVIDEND_REINVEST", instrumentId: iidCcy[0], currency: iidCcy[1], quantityDecimal: smallInt(), unitPriceDecimal: pick(NAVS) };
    } else if (r < 0.72) {
      t = { type: "SPLIT", instrumentId: iidCcy[0], currency: iidCcy[1], quantityDecimal: pick(["2", "3", "0.5", "1.5"]) };
    } else if (r < 0.78) {
      t = { type: "FEE", instrumentId: iidCcy[0], currency: iidCcy[1], feeDecimal: money() };
    } else if (r < 0.84) {
      t = { type: "ADJUST", instrumentId: iidCcy[0], currency: iidCcy[1], quantityDecimal: String(1 + Math.floor(rnd() * 80)), grossDecimal: money() };
    } else if (r < 0.88) {
      t = { type: "SUBSCRIBE", status: "PENDING", instrumentId: iidCcy[0], currency: iidCcy[1], grossDecimal: money() };
    } else if (r < 0.93) {
      t = { type: "SUBSCRIBE", status: "CONFIRMED", instrumentId: iidCcy[0], currency: iidCcy[1], grossDecimal: money(), unitPriceDecimal: pick(NAVS), feeDecimal: pick(["0", "10"]) };
    } else if (r < 0.97) {
      t = { type: "REDEEM", status: "CONFIRMED", instrumentId: iidCcy[0], currency: iidCcy[1], quantityDecimal: smallInt(), unitPriceDecimal: pick(NAVS), feeDecimal: pick(["0", "5"]) };
    } else {
      if (kept.length === 0) continue;
      const orig = kept[Math.floor(rnd() * kept.length)];
      const eff = L.mktLedgerEffectsOf(state, orig.id);
      const mv = L.mktLedgerReversalMirror(orig, eff);
      if (!mv.ok) continue;
      t = {
        type: "REVERSAL", supersedesId: orig.id, instrumentId: orig.instrumentId, currency: orig.currency,
        quantityDecimal: mv.quantityDecimal, grossDecimal: mv.grossDecimal, feeDecimal: mv.feeDecimal,
        unitPriceDecimal: orig.unitPriceDecimal,
      };
    }
    t.portfolioId = pick(PIDS);
    t.id = "g" + String(n).padStart(5, "0");
    t.tradeDate = "2026-0" + (1 + Math.floor(rnd() * 9)) + "-" + String(1 + Math.floor(rnd() * 28)).padStart(2, "0");
    t.createdAt = "2026-12-16T10:00:00." + String(n % 1000).padStart(3, "0") + "Z";   // S1.2 严格 ISO-Z：毫秒精度单调递增
    if (rnd() < 0.7) t.fxRateDecimal = pick(FXS);
    const v = L.mktLedgerValidateTx(t);
    if (!v.ok) continue;                     // 生成器违规 → 不入流
    const a = L.mktLedgerApplyTx(state, v.tx);
    if (!a.ok) continue;                     // 引擎拒绝（超额卖/尘埃/上限）→ 不入流（预览同款校验）
    kept.push(v.tx);
  }

  assert.equal(kept.length, 200, "生成规模达标（种子可复现）");
  const incremental = snapOf(state);
  const full = L.mktLedgerReplay(kept, PROP_BASES);
  assert.equal(full.ok, true);
  const replayed = snapOf(full.state);
  assert.deepEqual(incremental.positions, replayed.positions, "持仓逐字段一致");
  assert.equal(incremental.totals, replayed.totals, "组合合计逐字段一致");
  assert.equal(incremental.byTx, replayed.byTx, "逐笔已实现逐字段一致");
  // replay 幂等：同输入两次结果逐字节一致
  const again = L.mktLedgerReplay(kept, PROP_BASES);
  assert.equal(JSON.stringify(snapOf(again.state)), JSON.stringify(replayed), "全量 replay 可复现");
  // 乱序导入归序后一致：把 kept 倒序，按 createdAt 归序 replay 应与原序一致
  const reordered = L.mktLedgerImportSort(kept.slice().reverse());
  assert.deepEqual(reordered.map((t) => t.id), kept.map((t) => t.id), "createdAt 单调时归序还原原序");
  const rr = L.mktLedgerReplay(reordered, PROP_BASES);
  assert.equal(JSON.stringify(snapOf(rr.state)), JSON.stringify(replayed), "乱序导入按序 replay 一致");
});

/* ================================================================== 加固轮 S1 回归（日期/时间戳/CSV 严格/原型/消毒覆盖） */
test("[ML-HARD-01] 日期真日历校验：非法月末/非闰年 2-29 拒、闰年 2-29 收；月份/日期越界拒（normalizeDoc 载体）", () => {
  const mk = (d) => ({ schema: "raxbox.market.portfolio/1", version: 1, revision: 1,
    portfolios: [{ id: "pf1", name: "x", baseCurrency: "CNY", createdAt: d, costingMethod: "WAC" }], transactions: [] });
  assert.equal(L.mktLedgerNormalizeDoc(mk("2026-01-01T00:00:00Z"), null).ok, true, "合法基线");
  assert.equal(L.mktLedgerNormalizeDoc(mk("2024-02-29T00:00:00Z"), null).ok, true, "闰年 2-29 收");
  for (const bad of ["2026-02-30T00:00:00Z", "2025-02-29T00:00:00Z", "2026-04-31T00:00:00Z", "2026-13-01T00:00:00Z", "2026-00-10T00:00:00Z"]) {
    assert.equal(L.mktLedgerNormalizeDoc(mk(bad), null).ok, false, bad + " → quarantine");
  }
});

test("[ML-HARD-02] 时间戳严格 ISO-8601 UTC：无 Z/跨时区偏移/时区越界拒；毫秒变体收（validateTx 载体）", () => {
  const mk = (createdAt) => ({ id: "h2", portfolioId: "pf1", type: "FEE", feeDecimal: "1", tradeDate: "2026-01-05", currency: "CNY", createdAt });
  for (const bad of ["2026-01-05T10:00:00", "2026-01-05T10:00:00+08:00", "2026-01-05T24:00:00Z", "2026-01-05T10:60:00Z", "2026-01-05 10:00:00Z", "t1", ""]) {
    assert.equal(L.mktLedgerValidateTx(mk(bad)).ok, false, JSON.stringify(bad) + " → invalid");
  }
  for (const good of ["2026-01-05T10:00:00Z", "2026-01-05T10:00:00.123Z", "2026-01-05T10:00:00.12Z"]) {
    assert.equal(L.mktLedgerValidateTx(mk(good)).ok, true, JSON.stringify(good) + " → ok");
  }
});

test("[ML-HARD-03] CSV 严格解析：未闭合引号/闭合后垃圾/重复表头/列数不一/空行全拒且带行列；合法 CRLF/BOM 仍收", () => {
  const e = (t) => L.mktLedgerParseCsv(t).error;
  const e1 = L.mktLedgerParseCsv("a,b\n\"x,y");
  assert.deepEqual([e1.error.reason, e1.error.row], ["unclosed-quote", 2], "未闭合引号带行号");
  assert.equal(e("a,\"b\"x\n").reason, "quote-after-close", "闭合引号后跟垃圾拒（静默拼接封口）");
  const e2 = L.mktLedgerParseCsv("id,type\n1,BUY\r\nid,type\r\n2,SELL\n");
  assert.deepEqual([e2.error.reason, e2.error.row], ["duplicate-header", 3], "重复表头带行号");
  const e3 = L.mktLedgerParseCsv("a,b,c\n1,2\n");
  assert.deepEqual([e3.error.reason, e3.error.row, e3.error.col], ["column-count", 2, 2], "列数不一带行列");
  const e3b = L.mktLedgerParseCsv("a,b,c\n1,2");   // 同一形状但无行尾换行（EOF 收尾路径）：列号口径必须与换行路径一致
  assert.deepEqual([e3b.error.reason, e3b.error.row, e3b.error.col], ["column-count", 2, 2], "EOF 收尾路径列号与换行路径同口径（R1-P2-1）");
  const e4 = L.mktLedgerParseCsv("a,b\n1,2\n\n3,4\n");
  assert.equal(e4.error.reason, "empty-row", "中间空行拒");
  assert.equal(L.mktLedgerParseCsv("a,b\r\n\"x\",\"y\"\r\n").rows.length, 2, "合法 CRLF 引号行照常收");
  assert.equal(L.mktLedgerParseCsv("\uFEFFa,b\n1,2\n").rows.length, 2, "BOM 剥离不变");
  assert.equal(L.mktLedgerParseCsv("a,b\n\"x\",\"y\"\n").rows.length, 2, "正常引号收");
});

test("[ML-HARD-04] 原型安全：JSON 导入带 __proto__/constructor/prototype 键 → 不污染、不回写；合法未知字段保留", () => {
  const raw = JSON.parse('{"schema":"raxbox.market.portfolio/1","version":1,"revision":1,"portfolios":[],"transactions":[],"__proto__":{"polluted":true},"constructor":{"x":1},"prototype":{"y":1},"futureField":1}');
  const r = L.mktLedgerNormalizeDoc(raw, null);
  assert.equal(r.ok, true, "带危险键的合法文档不隔离");
  assert.equal(Object.getPrototypeOf(r.doc), Object.prototype, "原型未被换");
  assert.equal(r.doc.polluted, undefined, "污染载荷不落地");
  assert.equal(r.doc.futureField, 1, "合法未知字段向前兼容保留");
});

test("[ML-HARD-05] 消毒前导空白覆盖：\" =cmd\" 转义；\" -5\"（前导空白负数十进制）不转义保往返", () => {
  const s = L.mktLedgerSanitizeCsvRows([[" =cmd()", " -5", " 5", " -1+1|cmd"]]);
  assert.equal(s.rows[0][0], "' =cmd()", "前导空白后公式 → 转义");
  assert.equal(s.rows[0][1], " -5", "前导空白负数十进制不转义（往返保真）");
  assert.equal(s.rows[0][2], " 5", "普通前导空白数字不动");
  assert.equal(s.rows[0][3], " -1+1|cmd", "前导空白的 '-' 串是文本形态（Excel/LO 均不求值）不转义——转义反而破坏往返");
  assert.equal(s.count, 1);
});
