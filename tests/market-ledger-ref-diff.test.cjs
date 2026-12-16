/* tests/market-ledger-ref-diff.test.cjs —— A1 审计：账本数学独立参考实现差分（加固轮 S2）。
 * 参考实现不 import 引擎数学：本文件自带一套定点十进制（BigInt @1e8、HALF_UP 舍入点按
 * specs/05-FINANCIAL-LEDGER.md「精度及收益定义」与契约 §5 独立推导），逐字段对照引擎 core.ledger：
 *   ① specs/05 算例 1–5 逐数字对照（人工核算锚）；
 *   ② 固定种子 ≥300 条随机事件流（含零费用卖光/同刻多事件/拆股后再卖/REVERSAL 链边界）逐字段差分；
 *   ③ 精度边界：1/3 股、1e-8 边界、12 位整数×1e8 scale 大数、连续 100 次部分卖出舍入漂移；
 *   ④ 幂等（重复导入）/乱序（createdAt 归序）/历史补录（tradeDate 不参与会计）语义对照。
 * 任何不一致 → 断言失败并输出完整事件序列与两侧值（证据 run-002/S2/ref-diff-report.md 汇总）。
 * 全部离线纯函数：零 I/O、零网络、零定时器。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadMarket } = require("./helpers/market-slices.cjs");

const L = loadMarket({
  layers: ["core"],
  expose: [
    "mktLedgerValidateTx", "mktLedgerReplay", "mktLedgerApplyTx", "mktLedgerCreateState",
    "mktLedgerPositions", "mktLedgerTotals", "mktLedgerRealizedByTx", "mktLedgerEffectsOf",
    "mktLedgerValuation", "mktLedgerPreviewImport", "mktLedgerImportSort", "mktLedgerConfirmPending",
    "mktLedgerFormatDecimal",
  ],
});

/* ================================================================= 参考实现
 * 独立推导（不读引擎源码逻辑，只按 specs/05 + 契约 §5 冻结公式重写）：
 * - 定点 1e8；HALF_UP（半值远离零）只出现在冻结会计舍入点：除法（卖出结转 allocated、申购份额推导、
 *   avgCost 派生）与乘法（qty×price、金额×FX）；
 * - BUY 成本 += qty×price + buyFee；SELL/REDEEM allocated = round(cost×sellQty÷qtyBefore)，
 *   realized = proceeds − sellFee − allocated，余量成本 = costBefore − allocated 原精度；
 * - SUBSCRIBE 份额 = round((gross−fee)÷nav)，成本 = 份额×nav + fee；费用单次；
 * - DIVIDEND_CASH 计已实现（非入金）；DIVIDEND_REINVEST 增份额增成本不计已实现；
 * - SPLIT 乘比率不调成本；ADJUST 绝对修正；FEE 计负已实现；REVERSAL 按被冲正交易精确增量取反；
 * - FX：1 原币 = fxRate 基准币（乘法一次 HALF_UP）；外币缺 FX → 基准币侧 null 且粘滞（partial）。
 */

const REF_S = 100000000n;   // 1e8 定点

/* 规范十进制串 → 1e8 定点 BigInt（独立解析；域：小数 ≤digits、无前导零/+/空白/指数、拒绝 -0）。 */
const REF_NUM_RE = /^(-?)(0|[1-9]\d{0,11})(?:\.(\d{1,8}))?$/;
function refParse(str, digits) {
  if (typeof str !== "string" || str.length > 24) return null;
  const m = REF_NUM_RE.exec(str);
  if (m == null) return null;
  const d = digits == null ? 8 : digits;
  if (m[3] != null && m[3].length > d) return null;
  const neg = m[1] === "-";
  if (neg && !/[1-9]/.test(m[2] + (m[3] == null ? "" : m[3]))) return null;
  const frac = (m[3] == null ? "" : m[3]) + "0".repeat(d - (m[3] == null ? 0 : m[3].length));
  const v = BigInt(m[2] + frac);
  return neg ? -v : v;
}
function refAmt(s) { return s == null ? 0n : refParse(s, 8); }           // 缺费用域按 0（引擎同）
function refNavAmt(s) { return s == null ? null : refParse(s, 4) * 10000n; }   // 净值域 ≤4 位 → 1e8（精确 ×1e4，独立推导）
function refFmt(v) {
  const a = v < 0n ? -v : v;
  const i = a / REF_S;
  const f = a % REF_S;
  const s = f === 0n ? i.toString() : i.toString() + "." + f.toString().padStart(8, "0").replace(/0+$/, "");
  return v < 0n && a !== 0n ? "-" + s : s;
}
/* HALF_UP（半值远离零）@1e8：乘法 (x·y + S/2)÷S；除法 (2·x·S + y)÷(2·y)。 */
function refMulH(a, b) {
  const neg = (a < 0n) !== (b < 0n);
  const x = a < 0n ? -a : a;
  const y = b < 0n ? -b : b;
  const r = (x * y + REF_S / 2n) / REF_S;
  return neg ? -r : r;
}
function refDivH(a, b) {
  const neg = (a < 0n) !== (b < 0n);
  const x = a < 0n ? -a : a;
  const y = b < 0n ? -b : b;
  const r = (2n * x * REF_S + y) / (2n * y);
  return neg ? -r : r;
}

function refCreateState(bases) {
  return {
    bases: bases || null,                       // pid → 基准币
    pos: new Map(),                             // key → {pid,iid,ccy,qty,cost,costBase}
    order: [],                                  // 首现序
    ids: new Set(),
    effects: new Map(),                         // id → {touchPos,qtyD,costD,costBaseD,realizedD,realizedBaseD}
    superseded: new Set(),
    pending: new Set(),
    txCount: new Map(),
    pendingCount: new Map(),
    realized: new Map(),                        // pid → BigInt（原币口径合计）
    realizedBase: new Map(),                    // pid → BigInt|null（基准币口径，null 粘滞）
  };
}
function refKey(pid, iid, ccy) { return pid + "\u0000" + iid + "\u0000" + ccy; }

/* 单笔应用（raw 为已过引擎 validate 的引擎形状交易）。语义独立实现；不变量破坏 → throw（生成器保证不触发）。 */
function refApply(st, tx) {
  assert.ok(!st.ids.has(tx.id), "ref: duplicate id " + tx.id);
  st.ids.add(tx.id);
  st.byId = st.byId || new Map();
  st.byId.set(tx.id, tx);
  const pid = tx.portfolioId;
  st.txCount.set(pid, (st.txCount.get(pid) || 0) + 1);
  const signed = tx.type === "REVERSAL";
  const qty = tx.quantityDecimal == null ? null : refParse(tx.quantityDecimal, 8);
  const gross = tx.grossDecimal == null ? null : refParse(tx.grossDecimal, 8);
  const fee = tx.feeDecimal == null ? 0n : refParse(tx.feeDecimal, 8);
  assert.ok(signed || ((tx.quantityDecimal == null || qty > 0n || tx.type === "ADJUST" || qty === 0n)
    && (tx.grossDecimal == null || gross >= 0n)), "ref: unexpected negative field");

  const zeroFx = { need: false, fx: null };
  const fxInfo = (tx) => {
    const base = st.bases != null ? st.bases[tx.portfolioId] : null;
    const need = typeof base === "string" && tx.currency !== base;
    const fx = tx.fxRateDecimal == null ? null : refParse(tx.fxRateDecimal, 8);
    return { need: need, fx: fx };
  };

  if (tx.status === "PENDING") {
    st.pending.add(tx.id);
    st.pendingCount.set(pid, (st.pendingCount.get(pid) || 0) + 1);
    refEnsureAcc(st, pid);
    const d = { touchPos: false, qtyD: 0n, costD: 0n, costBaseD: 0n, realizedD: 0n, realizedBaseD: 0n };
    st.effects.set(tx.id, d);
    return;
  }

  if (tx.type === "REVERSAL") {
    const orig = st.origOf(tx.supersedesId);   // 由测试侧注入的回放现场（见 refReplayList）
    assert.ok(orig, "ref: supersedes-missing " + tx.id);
    assert.ok(!st.superseded.has(orig.id), "ref: already-superseded " + orig.id);
    const eff = st.effects.get(orig.id);
    const d = {
      touchPos: eff.qtyD !== 0n || eff.costD !== 0n,
      qtyD: -eff.qtyD,
      costD: -eff.costD,
      costBaseD: eff.costBaseD == null ? null : -eff.costBaseD,
      realizedD: -eff.realizedD,
      realizedBaseD: eff.realizedBaseD == null ? null : -eff.realizedBaseD,
    };
    refBook(st, tx, d);
    st.superseded.add(orig.id);
    if (st.pending.has(orig.id)) { st.pending.delete(orig.id); st.pendingCount.set(pid, (st.pendingCount.get(pid) || 0) - 1); }
    return;
  }

  const price = tx.unitPriceDecimal == null
    ? null
    : (tx.type === "SUBSCRIBE" || tx.type === "REDEEM" || tx.type === "DIVIDEND_REINVEST"
      ? refNavAmt(tx.unitPriceDecimal)   // 净值域（≤4 位）
      : refParse(tx.unitPriceDecimal, 8));
  const { need: nfx, fx } = fxInfo(tx);
  const conv = (v) => (!nfx ? v : (fx == null ? null : refMulH(v, fx)));
  const key = refKey(pid, tx.instrumentId, tx.currency);
  let d = null;
  switch (tx.type) {
    case "OPENING":
      d = { touchPos: true, qtyD: qty, costD: gross, costBaseD: conv(gross), realizedD: 0n, realizedBaseD: 0n };
      break;
    case "BUY": {
      const contrib = refMulH(qty, price) + fee;
      d = { touchPos: true, qtyD: qty, costD: contrib, costBaseD: conv(contrib), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "SELL":
    case "REDEEM": {
      const pos = st.pos.get(key);
      assert.ok(pos && pos.qty >= qty, "ref: insufficient " + tx.id);
      const qtyBefore = pos.qty;
      const full = qty === qtyBefore;
      const allocated = full ? pos.cost : refDivH(refMulH(pos.cost, qty), qtyBefore);
      const proceeds = refMulH(qty, price);
      const realizedD = proceeds - fee - allocated;
      let costBaseD = null;
      let realizedBaseD = null;
      if (!nfx) {
        const allocatedBase = pos.costBase == null ? null : (full ? pos.costBase : refDivH(refMulH(pos.costBase, qty), qtyBefore));
        costBaseD = allocatedBase == null ? null : -allocatedBase;
        realizedBaseD = realizedD;
      } else if (fx != null && pos.costBase != null) {
        const allocatedBase = full ? pos.costBase : refDivH(refMulH(pos.costBase, qty), qtyBefore);
        costBaseD = -allocatedBase;
        realizedBaseD = refMulH(proceeds, fx) - (refMulH(fee, fx) + allocatedBase);
      }
      d = { touchPos: true, qtyD: -qty, costD: -allocated, costBaseD: costBaseD, realizedD: realizedD, realizedBaseD: realizedBaseD };
      break;
    }
    case "SUBSCRIBE": {
      const net = gross - fee;
      assert.ok(net > 0n, "ref: fee-exceeds-gross " + tx.id);
      const q = refDivH(net, price);
      assert.ok(q > 0n, "ref: quantity-zero " + tx.id);
      const contrib = refMulH(q, price) + fee;
      d = { touchPos: true, qtyD: q, costD: contrib, costBaseD: conv(contrib), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "DIVIDEND_CASH": {
      const r = gross - fee;
      const rBase = !nfx ? r : (fx == null ? null : refMulH(gross, fx) - refMulH(fee, fx));   // 两次乘法形状（冻结）
      d = { touchPos: false, qtyD: 0n, costD: 0n, costBaseD: 0n, realizedD: r, realizedBaseD: rBase };
      break;
    }
    case "DIVIDEND_REINVEST": {
      const contrib = refMulH(qty, price) + fee;
      d = { touchPos: true, qtyD: qty, costD: contrib, costBaseD: conv(contrib), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "SPLIT": {
      const pos = st.pos.get(key);
      assert.ok(pos, "ref: no-position " + tx.id);
      const newQty = refMulH(pos.qty, qty);
      assert.ok(!(newQty === 0n && pos.cost !== 0n), "ref: split-dust " + tx.id);
      d = { touchPos: true, qtyD: newQty - pos.qty, costD: 0n, costBaseD: 0n, realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "ADJUST": {
      const pos = st.pos.get(key);
      assert.ok(pos, "ref: no-position " + tx.id);
      const newQty = qty == null ? pos.qty : qty;
      const newCost = gross == null ? pos.cost : gross;
      assert.ok(!(newQty === 0n && newCost !== 0n), "ref: adjust-dust " + tx.id);
      const costD = newCost - pos.cost;
      d = { touchPos: true, qtyD: newQty - pos.qty, costD: costD, costBaseD: conv(costD), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "FEE":
      d = { touchPos: false, qtyD: 0n, costD: 0n, costBaseD: 0n, realizedD: -fee, realizedBaseD: !nfx ? -fee : (fx == null ? null : -refMulH(fee, fx)) };
      break;
    default:
      throw new Error("ref: unsupported type " + tx.type);
  }
  refBook(st, tx, d);
}

function refEnsureAcc(st, pid) {
  if (!st.realized.has(pid)) { st.realized.set(pid, 0n); st.realizedBase.set(pid, 0n); }
}
function refBook(st, tx, d) {
  refEnsureAcc(st, tx.portfolioId);
  if (d.touchPos) {
    const key = refKey(tx.portfolioId, tx.instrumentId, tx.currency);
    let pos = st.pos.get(key);
    if (pos == null) {
      pos = { pid: tx.portfolioId, iid: tx.instrumentId, ccy: tx.currency, qty: 0n, cost: 0n, costBase: 0n };
      st.pos.set(key, pos);
      st.order.push(key);
    }
    const newQty = pos.qty + d.qtyD;
    const newCost = pos.cost + d.costD;
    assert.ok(newQty >= 0n, "ref: insufficient-position " + tx.id);
    assert.ok(newCost >= 0n, "ref: negative-cost " + tx.id);
    pos.qty = newQty;
    pos.cost = newCost;
    pos.costBase = (pos.costBase == null || d.costBaseD == null) ? null : pos.costBase + d.costBaseD;
  }
  const pid = tx.portfolioId;
  st.realized.set(pid, st.realized.get(pid) + d.realizedD);
  const rb = st.realizedBase.get(pid);
  st.realizedBase.set(pid, rb == null || d.realizedBaseD == null ? null : rb + d.realizedBaseD);
  st.effects.set(tx.id, d);
  st.byId = st.byId || new Map();
  st.byId.set(tx.id, tx);
}

/* 参考侧整列表回放：REVERSAL 的被冲正对象查这里维护的 byId。 */
function refReplayList(raws, bases) {
  const st = refCreateState(bases);
  st.origOf = (id) => (st.byId != null && st.byId.get(id)) || null;
  for (const raw of raws) {
    const v = L.mktLedgerValidateTx(raw);
    assert.ok(v.ok, "ref harness: generated tx invalid: " + v.code + ":" + v.detail);
    refApply(st, v.tx);
  }
  return st;
}

/* 参考侧 REVERSAL 镜像（镜像字段生成用；与引擎 mktLedgerReversalMirror 同一冻结推导——
 * 静态类型由原记录推导，ADJUST/REVERSAL 用本回放 effects）。返回 {quantityDecimal, grossDecimal, feeDecimal}（null 槽 = 无效果）。 */
function refMirror(tx, eff) {
  const negStr = (v) => (v == null || v === 0n ? null : refFmt(-v));
  const qty = tx.quantityDecimal == null ? null : refParse(tx.quantityDecimal, 8);
  const gross = tx.grossDecimal == null ? null : refParse(tx.grossDecimal, 8);
  const fee = tx.feeDecimal == null ? null : refParse(tx.feeDecimal, 8);
  const navTypes = tx.type === "SUBSCRIBE" || tx.type === "REDEEM" || tx.type === "DIVIDEND_REINVEST";
  const price = tx.unitPriceDecimal == null ? null : (navTypes ? refNavAmt(tx.unitPriceDecimal) : refParse(tx.unitPriceDecimal, 8));
  switch (tx.type) {
    case "OPENING": return { quantityDecimal: negStr(qty), grossDecimal: negStr(gross), feeDecimal: null };
    case "BUY": case "SELL": case "REDEEM": case "DIVIDEND_REINVEST": {
      if (qty == null || price == null) return null;
      return { quantityDecimal: negStr(qty), grossDecimal: negStr(refMulH(qty, price)), feeDecimal: negStr(fee) };
    }
    case "SUBSCRIBE": {
      if (gross == null) return null;
      if (tx.status === "PENDING") return { quantityDecimal: null, grossDecimal: negStr(gross), feeDecimal: negStr(fee) };
      if (price == null) return null;
      return { quantityDecimal: negStr(refDivH(gross - (fee == null ? 0n : fee), price)), grossDecimal: negStr(gross), feeDecimal: negStr(fee) };
    }
    case "DIVIDEND_CASH": return { quantityDecimal: null, grossDecimal: negStr(gross), feeDecimal: negStr(fee) };
    case "SPLIT": return { quantityDecimal: negStr(qty), grossDecimal: null, feeDecimal: null };
    case "FEE": return { quantityDecimal: null, grossDecimal: null, feeDecimal: negStr(fee) };
    case "ADJUST": return { quantityDecimal: negStr(eff.qtyD), grossDecimal: negStr(eff.costD), feeDecimal: null };
    case "REVERSAL": return { quantityDecimal: negStr(eff.qtyD), grossDecimal: negStr(eff.costD), feeDecimal: negStr(eff.realizedD) };
    default: return null;
  }
}

/* 参考侧估值（引擎 mktLedgerValuation 对照）。 */
function refValuation(pos, priceDecimal, fxDecimal, baseCurrency) {
  const price = priceDecimal == null ? null : refParse(priceDecimal, 8);
  let fx = null;
  if (fxDecimal != null) { fx = refParse(fxDecimal, 8); if (fx != null && fx <= 0n) fx = null; }
  const needFx = typeof baseCurrency === "string" && pos.ccy != null && pos.ccy !== baseCurrency;
  const mv = pos.qty === 0n ? 0n : (price == null ? null : refMulH(pos.qty, price));
  const un = mv == null ? null : mv - pos.cost;
  const baseMv = mv == null ? null : (!needFx ? mv : (fx == null ? null : refMulH(mv, fx)));
  const baseUn = baseMv == null ? null : (pos.costBase == null ? null : baseMv - pos.costBase);
  const missing = [];
  if (pos.qty > 0n && price == null) missing.push("price");
  if ((pos.qty > 0n || pos.cost !== 0n) && (pos.costBase == null || (needFx && fx == null))) missing.push("fx");
  return {
    qty: refFmt(pos.qty), cost: refFmt(pos.cost),
    avgCost: pos.qty > 0n ? refFmt(refDivH(pos.cost, pos.qty)) : null,
    marketValue: mv == null ? null : refFmt(mv),
    unrealized: un == null ? null : refFmt(un),
    baseMarketValue: baseMv == null ? null : refFmt(baseMv),
    baseUnrealized: baseUn == null ? null : refFmt(baseUn),
    coverage: missing.length > 0 ? "partial" : "full",
    missing: missing,
  };
}

/* ================================================================= 差分器 */

function big(v) { return typeof v === "bigint" ? v.toString() : v; }
function dumpVal(v) { return JSON.stringify(v, (k, x) => (typeof x === "bigint" ? x.toString() + "n" : x)); }

/* 引擎 vs 参考逐字段差分。返回问题串数组（空 = 一致）。 */
function diffState(engRp, refSt, tag, events) {
  const bad = [];
  const engPos = engRp.positions;
  const refPos = refSt.order.map((k) => refSt.pos.get(k));
  if (engPos.length !== refPos.length) {
    bad.push(tag + " positions length: eng=" + engPos.length + " ref=" + refPos.length);
  } else {
    for (let i = 0; i < engPos.length; i++) {
      const e = engPos[i];
      const r = refPos[i];
      const fields = [
        ["portfolioId", e.portfolioId, r.pid], ["instrumentId", e.instrumentId, r.iid], ["currency", e.currency, r.ccy],
        ["qty", big(e.qty), big(r.qty)], ["cost", big(e.cost), big(r.cost)],
        ["costBase", e.costBase == null ? null : big(e.costBase), r.costBase == null ? null : big(r.costBase)],
        ["avgCost", e.avgCost, r.qty > 0n ? refFmt(refDivH(r.cost, r.qty)) : null],
      ];
      for (const [name, ev, rv] of fields) {
        if (ev !== rv) bad.push(tag + " pos[" + i + "]." + name + ": eng=" + dumpVal(ev) + " ref=" + dumpVal(rv));
      }
    }
  }
  const pids = new Set([...Object.keys(engRp.totals), ...refSt.realized.keys()]);
  for (const pid of pids) {
    const et = engRp.totals[pid];
    const er = refSt.realized.has(pid) ? refSt.realized.get(pid) : 0n;
    const erb = refSt.realizedBase.has(pid) ? refSt.realizedBase.get(pid) : 0n;
    if (!et) { bad.push(tag + " totals missing pid=" + pid + " ref realized=" + big(er)); continue; }
    if (et.realized !== refFmt(er)) bad.push(tag + " totals[" + pid + "].realized: eng=" + et.realized + " ref=" + refFmt(er));
    const erbs = erb == null ? null : refFmt(erb);
    if (et.realizedBase !== erbs) bad.push(tag + " totals[" + pid + "].realizedBase: eng=" + dumpVal(et.realizedBase) + " ref=" + dumpVal(erbs));
    if (et.transactions !== (refSt.txCount.get(pid) || 0)) bad.push(tag + " totals[" + pid + "].transactions: eng=" + et.transactions + " ref=" + (refSt.txCount.get(pid) || 0));
    if (et.pending !== (refSt.pendingCount.get(pid) || 0)) bad.push(tag + " totals[" + pid + "].pending: eng=" + et.pending + " ref=" + (refSt.pendingCount.get(pid) || 0));
  }
  const refById = refSt.byId || new Map();
  for (const id of refSt.ids) {
    const engEff = L.mktLedgerEffectsOf(engRp.state, id);
    const refEff = refSt.effects.get(id);
    if (!engEff || !refEff) { bad.push(tag + " effects missing id=" + id + " eng=" + dumpVal(engEff || null) + " ref=" + dumpVal(refEff || null)); continue; }
    for (const k of ["touchPos", "qtyD", "costD", "costBaseD", "realizedD", "realizedBaseD"]) {
      const ev = big(engEff[k]);
      const rv = big(refEff[k]);
      if (ev !== rv) bad.push(tag + " effects[" + id + "]." + k + ": eng=" + dumpVal(ev) + " ref=" + dumpVal(rv));
    }
    const engR = engRp.realizedByTx[id] == null ? null : engRp.realizedByTx[id];
    const refR = refEff.realizedD === 0n ? null : refFmt(refEff.realizedD);
    if (engR !== refR) bad.push(tag + " realizedByTx[" + id + "]: eng=" + dumpVal(engR) + " ref=" + dumpVal(refR));
    assert.ok(refById.has(id), "ref harness: byId missing " + id);
  }
  if (bad.length > 0) {
    bad.push(tag + " EVENT DUMP: " + JSON.stringify(events, null, 1));
  }
  return bad;
}

/* ================================================================= 测试辅助 */

let txSeq = 0;
function txOf(over) {
  const raw = Object.assign({
    id: "t" + String(++txSeq).padStart(5, "0"),
    portfolioId: "pf1",
    type: "BUY",
    tradeDate: "2026-01-05",
    createdAt: "2026-01-05T10:00:00Z",
    currency: "CNY",
  }, over);
  const v = L.mktLedgerValidateTx(raw);
  assert.ok(v.ok, "harness tx invalid: " + v.code + ":" + v.detail + " <- " + JSON.stringify(over));
  return raw;
}
function replayOf(raws, bases) {
  const rp = L.mktLedgerReplay(raws, { bases: bases });
  assert.ok(rp.ok, "engine replay failed: " + rp.code + ":" + rp.detail + "@" + rp.index);
  return rp;
}
function posFind(rp, pid, iid, ccy) {
  return rp.positions.find((p) => p.portfolioId === pid && p.instrumentId === iid && p.currency === ccy) || null;
}

/* 确定性 PRNG（mulberry32，固定种子）。 */
function rng32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ================================================================= A1-① specs/05 算例 1–5（人工核算逐数字锚） */

test("A1.ref-diff 例1：两次买入+部分卖出+清仓（WAC）参考 vs 引擎 vs 人工锚", () => {
  const events = [
    txOf({ type: "BUY", instrumentId: "equity:T1", quantityDecimal: "100", unitPriceDecimal: "10", feeDecimal: "2" }),
    txOf({ type: "BUY", instrumentId: "equity:T1", quantityDecimal: "100", unitPriceDecimal: "12", feeDecimal: "2" }),
  ];
  let rp = replayOf(events);
  let ref = refReplayList(events);
  assert.equal(refFmt(ref.pos.get(refKey("pf1", "equity:T1", "CNY")).cost), "2204");   // 人工锚：200 股成本 2204
  let bad = diffState(rp, ref, "例1-两次买入", events);
  assert.deepEqual(bad, []);
  const p1 = posFind(rp, "pf1", "equity:T1", "CNY");
  assert.equal(p1.avgCost, "11.02");   // 人工锚：平均 11.02

  events.push(txOf({ type: "SELL", instrumentId: "equity:T1", quantityDecimal: "50", unitPriceDecimal: "13", feeDecimal: "1" }));
  rp = replayOf(events); ref = refReplayList(events);
  bad = diffState(rp, ref, "例1-部分卖出", events);
  assert.deepEqual(bad, []);
  const p2 = posFind(rp, "pf1", "equity:T1", "CNY");
  assert.equal(p2.qty, 15000000000n);    // 150 股
  assert.equal(p2.cost, 165300000000n);  // 人工锚：剩余成本 1653
  assert.equal(p2.avgCost, "11.02");
  assert.equal(rp.realizedByTx[events[2].id], "98");   // 人工锚：已实现 98（结转 551）

  const val = L.mktLedgerValuation(p2, "14", null, "CNY");
  const rval = refValuation(p2, "14", null, "CNY");
  assert.equal(val.marketValue, "2100");      // 人工锚：市值 2100
  assert.equal(val.unrealized, "447");        // 人工锚：未实现 447
  assert.deepEqual(val, rval);

  events.push(txOf({ type: "SELL", instrumentId: "equity:T1", quantityDecimal: "150", unitPriceDecimal: "14" }));
  rp = replayOf(events); ref = refReplayList(events);
  bad = diffState(rp, ref, "例1-清仓", events);
  assert.deepEqual(bad, []);
  const p3 = posFind(rp, "pf1", "equity:T1", "CNY");
  assert.equal(p3.qty, 0n);              // 人工锚：全卖后份额/成本归零
  assert.equal(p3.cost, 0n);
  assert.equal(rp.totals.pf1.realized, "545");   // 98 + 447 = 2750 毛回款 − 2204 含费成本 − 1 卖费
  assert.equal(rp.realizedByTx[events[3].id], "447");
});

test("A1.ref-diff 例2：拆股 2:1 不产生凭空盈亏 + 现金分红", () => {
  const events = [
    txOf({ type: "OPENING", instrumentId: "equity:T2", quantityDecimal: "100", grossDecimal: "1000" }),
    txOf({ type: "SPLIT", instrumentId: "equity:T2", quantityDecimal: "2" }),
  ];
  let rp = replayOf(events);
  let ref = refReplayList(events);
  let bad = diffState(rp, ref, "例2-拆股", events);
  assert.deepEqual(bad, []);
  let p = posFind(rp, "pf1", "equity:T2", "CNY");
  assert.equal(p.qty, 20000000000n);      // 200 股
  assert.equal(p.cost, 100000000000n);    // 人工锚：成本仍 1000
  const v5 = L.mktLedgerValuation(p, "5", null, "CNY");
  assert.equal(v5.unrealized, "0");       // 10→5 无凭空亏损

  events.push(txOf({ type: "DIVIDEND_CASH", instrumentId: "equity:T2", grossDecimal: "40" }));   // 0.2/股 × 200
  rp = replayOf(events); ref = refReplayList(events);
  bad = diffState(rp, ref, "例2-分红", events);
  assert.deepEqual(bad, []);
  assert.equal(rp.totals.pf1.realized, "40");   // 人工锚：分红 40 入已实现
  p = posFind(rp, "pf1", "equity:T2", "CNY");
  assert.equal(p.cost, 100000000000n);    // 分红不动成本
});

test("A1.ref-diff 例3：USD/FX 历史成本不重写 + 缺 FX partial", () => {
  const events = [
    txOf({ type: "OPENING", instrumentId: "equity:T3", quantityDecimal: "10", grossDecimal: "1000", currency: "USD", fxRateDecimal: "7" }),
  ];
  let rp = replayOf(events, { pf1: "CNY" });
  let ref = refReplayList(events, { pf1: "CNY" });
  let bad = diffState(rp, ref, "例3-入账", events);
  assert.deepEqual(bad, []);
  let p = posFind(rp, "pf1", "equity:T3", "USD");
  assert.equal(p.cost, 100000000000n);         // 原币成本 USD 1000
  assert.equal(p.costBase, 700000000000n);     // CNY 成本 7000（交易日 FX=7 一次乘法）
  const val = L.mktLedgerValuation(p, "110", "7.2", "CNY");
  const rval = refValuation({ qty: p.qty, cost: p.cost, costBase: p.costBase, ccy: "USD" }, "110", "7.2", "CNY");
  assert.equal(val.marketValue, "1100");           // 原币市值
  assert.equal(val.baseMarketValue, "7920");       // 人工锚：CNY 市值 7920（当前 FX=7.2，不改历史成本）
  assert.equal(val.baseUnrealized, "920");         // 人工锚：920
  assert.equal(val.coverage, "full");
  assert.deepEqual(val, rval);

  // 缺 FX：原币指标照算，基准币侧 null → partial（不硬加汇率）
  const events2 = [txOf({ type: "OPENING", instrumentId: "equity:T3", quantityDecimal: "10", grossDecimal: "1000", currency: "USD" })];
  const rp2 = replayOf(events2, { pf1: "CNY" });
  const ref2 = refReplayList(events2, { pf1: "CNY" });
  assert.deepEqual(diffState(rp2, ref2, "例3-缺FX", events2), []);
  const p2 = posFind(rp2, "pf1", "equity:T3", "USD");
  assert.equal(p2.costBase, null);   // 基准币成本缺 FX → null 粘滞
  const val2 = L.mktLedgerValuation(p2, "110", "7.2", "CNY");
  assert.equal(val2.marketValue, "1100");
  assert.equal(val2.baseMarketValue, "7920");   // 市值折算只需当前 FX（照算）
  assert.equal(val2.baseUnrealized, null);      // 未实现依赖 costBase（缺 FX → null，不给部分值）
  assert.equal(val2.coverage, "partial");
  assert.deepEqual(val2.missing.indexOf("fx") >= 0, true);
  assert.deepEqual(val2, refValuation({ qty: p2.qty, cost: p2.cost, costBase: p2.costBase, ccy: "USD" }, "110", "7.2", "CNY"));
});

test("A1.ref-diff 例4：申购 PENDING→CONFIRMED 792 份额 + 赎回费单列", () => {
  const pend = txOf({ type: "SUBSCRIBE", status: "PENDING", instrumentId: "fund:F1", grossDecimal: "1000" });
  let rp = replayOf([pend]);
  let ref = refReplayList([pend]);
  assert.deepEqual(diffState(rp, ref, "例4-PENDING", [pend]), []);
  assert.equal(posFind(rp, "pf1", "fund:F1", "CNY"), null);   // 待确认不计虚构份额
  assert.equal(rp.totals.pf1.pending, 1);

  const conf = L.mktLedgerConfirmPending(L.mktLedgerValidateTx(pend).tx,
    { unitPriceDecimal: "1.25", feeDecimal: "10", confirmedAt: "2026-01-06T03:00:00Z", effectiveDate: "2026-01-06" });
  assert.ok(conf.ok, "confirm failed: " + conf.code + ":" + conf.detail);
  // 转正＝同一 id 原位替换（PENDING→CONFIRMED 幂等转正），落盘只有一条
  const events = [conf.tx];
  rp = replayOf(events); ref = refReplayList(events);
  assert.deepEqual(diffState(rp, ref, "例4-CONFIRMED", events), []);
  const p = posFind(rp, "pf1", "fund:F1", "CNY");
  assert.equal(p.qty, 79200000000n);      // 人工锚：确认份额 792 = (1000−10)÷1.25
  assert.equal(p.cost, 100000000000n);    // 含费成本口径：792×1.25+10 = 1000
  const val = L.mktLedgerValuation(p, "1.30", null, "CNY");
  assert.equal(val.marketValue, "1029.6");     // 人工锚：1.30 净值市值 1029.60
  assert.equal(val.unrealized, "29.6");        // 人工锚：浮盈 29.60

  // 赎回费单列：全赎 792 @1.30，赎回费 5
  events.push(txOf({ type: "REDEEM", status: "CONFIRMED", instrumentId: "fund:F1", quantityDecimal: "792", unitPriceDecimal: "1.30", feeDecimal: "5" }));
  rp = replayOf(events); ref = refReplayList(events);
  assert.deepEqual(diffState(rp, ref, "例4-赎回", events), []);
  assert.equal(rp.realizedByTx[events[1].id], "24.6");   // 1029.6 − 5 − 1000
  const p2 = posFind(rp, "pf1", "fund:F1", "CNY");
  assert.equal(p2.qty, 0n);
  assert.equal(p2.cost, 0n);
});

/* ================================================================= A1-③ 精度边界专测 */

test("A1.ref-diff 精度：1/3 股申购→清仓（HALF_UP 单次舍入锚）", () => {
  const events = [
    txOf({ type: "SUBSCRIBE", status: "CONFIRMED", instrumentId: "fund:F3", grossDecimal: "1", unitPriceDecimal: "3" }),
  ];
  const rp = replayOf(events);
  const ref = refReplayList(events);
  assert.deepEqual(diffState(rp, ref, "1/3股", events), []);
  const p = posFind(rp, "pf1", "fund:F3", "CNY");
  assert.equal(p.qty, 33333333n);   // round8(1/3) = 0.33333333（1e8 HALF_UP 一次）
  assert.equal(refFmt(ref.pos.get(refKey("pf1", "fund:F3", "CNY")).cost), "0.99999999");   // 0.33333333×3 = 0.99999999（恰值，乘法不新增误差）
  assert.equal(L.mktLedgerFormatDecimal(p.cost), "0.99999999");
  events.push(txOf({ type: "REDEEM", status: "CONFIRMED", instrumentId: "fund:F3", quantityDecimal: "0.33333333", unitPriceDecimal: "3" }));
  const rp2 = replayOf(events); const ref2 = refReplayList(events);
  assert.deepEqual(diffState(rp2, ref2, "1/3股-清仓", events), []);
  assert.equal(rp2.realizedByTx[events[1].id], null);   // 清仓结转全额，proceeds 与 allocated 同式舍入 → 已实现恰 0（0 → null 槽）
  const p2 = posFind(rp2, "pf1", "fund:F3", "CNY");
  assert.equal(p2.qty, 0n); assert.equal(p2.cost, 0n);
});

test("A1.ref-diff 精度：1e-8 边界（乘积 0.5 ulp HALF_UP 入零）", () => {
  const events = [
    txOf({ type: "BUY", instrumentId: "equity:T4", quantityDecimal: "0.00000001", unitPriceDecimal: "0.00000001" }),
  ];
  const rp = replayOf(events);
  const ref = refReplayList(events);
  assert.deepEqual(diffState(rp, ref, "1e-8", events), []);
  const p = posFind(rp, "pf1", "equity:T4", "CNY");
  assert.equal(L.mktLedgerFormatDecimal(p.qty), "0.00000001");
  assert.equal(L.mktLedgerFormatDecimal(p.cost), "0");   // (1×1 + 0.5e8)/1e8 → 0.5 → HALF_UP 后 0（双方同式）
  events.push(txOf({ type: "SELL", instrumentId: "equity:T4", quantityDecimal: "0.00000001", unitPriceDecimal: "2" }));
  const rp2 = replayOf(events); const ref2 = refReplayList(events);
  assert.deepEqual(diffState(rp2, ref2, "1e-8-卖出", events), []);
  assert.equal(rp2.realizedByTx[events[1].id], "0.00000002");   // 零成本清仓：proceeds = 0.00000001 股 × 2 = 2e-8 raw，allocated 0
});

test("A1.ref-diff 精度：极大金额 1e12×1e8 scale（无 Number 溢出、无科学计数）", () => {
  const events = [
    txOf({ type: "OPENING", instrumentId: "equity:T5", quantityDecimal: "999999999999", grossDecimal: "999999999999" }),
    txOf({ type: "BUY", instrumentId: "equity:T5", quantityDecimal: "999999999999.99999999", unitPriceDecimal: "9.99999999", feeDecimal: "99999999.99999999" }),
  ];
  const rp = replayOf(events);
  const ref = refReplayList(events);
  assert.deepEqual(diffState(rp, ref, "大数", events), []);
  const p = posFind(rp, "pf1", "equity:T5", "CNY");
  // 独立 raw 空间锚（Python BigInt 三方核算一致）：mulH(qty,price) = (a·b + 5e7)//1e8，a=99999999999999999999、
  //   b=999999999 → 999999998999999999990 raw；total = 99999999999900000000 + 该值 + 9999999999999999
  //   = 1100009998998999999989 raw = 11000099989998.99999989
  assert.equal(L.mktLedgerFormatDecimal(p.qty), "1999999999998.99999999");
  assert.equal(L.mktLedgerFormatDecimal(p.cost), "11000099989998.99999989");
  assert.equal(p.cost.toString(), ref.pos.get(refKey("pf1", "equity:T5", "CNY")).cost.toString());
  // 市值探针：qty × 1e-8 价也不出 NaN/科学计数
  const val = L.mktLedgerValuation(p, "0.00000001", null, "CNY");
  const rval = refValuation({ qty: p.qty, cost: p.cost, costBase: p.costBase, ccy: "CNY" }, "0.00000001", null, "CNY");
  assert.deepEqual(val, rval);
  assert.ok(!/e/i.test(val.marketValue || ""));
});

test("A1.ref-diff 精度：连续 100 次部分卖出——同规则应零漂移（末笔全额结转吞尾差）", () => {
  const events = [txOf({ type: "OPENING", instrumentId: "equity:T6", quantityDecimal: "100", grossDecimal: "100.00000003" })];
  let rp = replayOf(events);
  let ref = refReplayList(events);
  for (let i = 0; i < 100; i++) {
    events.push(txOf({ type: "SELL", instrumentId: "equity:T6", quantityDecimal: "1", unitPriceDecimal: "1.00000001" }));
    rp = replayOf(events);
    ref = refReplayList(events);
    const bad = diffState(rp, ref, "百次卖出#" + (i + 1), events);
    assert.deepEqual(bad, []);   // 每一步都逐字段一致（任何独立舍入点漂移在此暴露）
  }
  const p = posFind(rp, "pf1", "equity:T6", "CNY");
  assert.equal(p.qty, 0n);
  assert.equal(p.cost, 0n);
  // 总已实现 = 100×1.00000001 − 100.00000003 = 0.00000097（精确有理数，BigInt 直接核）
  const proceeds100 = 100n * 100000001n;
  const cost0 = 10000000003n;
  const acc = refStSum(rp, "pf1");
  assert.equal(acc, proceeds100 - cost0);
  assert.equal(acc, 97n);   // 0.00000097
});
function refStSum(rp, pid) {
  const acc = rp.state.realizedByPortfolio[pid];
  return acc == null ? 0n : acc.realized;
}

/* ================================================================= A1-② 随机差分（固定种子 ≥300 序列） */

/* 生成一条随机事件流（参考侧同步增量记账保证可应用性；REVERSAL 镜像由参考 effects 推导）。
 * 返回 { raws, ref }。引擎侧整表 replay 后逐字段差分。 */
function genSequence(rng, seqIdx) {
  const st = refCreateState({ pf1: "CNY", pf2: "HKD" });
  st.origOf = (id) => (st.byId != null && st.byId.get(id)) || null;
  const raws = [];
  const sameInstant = rng() < 0.125;                       // 同刻多事件边界
  const zeroFee = rng() < 0.125;                           // 零费用边界（含卖光零费用）
  const insts = ["equity:A1", "equity:A2", "etf:E1", "fund:F1", "fund:F2", "equity:H1"];
  const ccyOf = { "equity:A1": "CNY", "equity:A2": "CNY", "etf:E1": "CNY", "fund:F1": "CNY", "fund:F2": "USD", "equity:H1": "HKD" };
  const n = 8 + Math.floor(rng() * 32);                    // 8–39 事件
  let minute = 0;
  for (let e = 0; e < n; e++) {
    const pid = rng() < 0.6 ? "pf1" : "pf2";
    const iid = insts[Math.floor(rng() * insts.length)];
    const ccy = ccyOf[iid];
    const key = refKey(pid, iid, ccy);
    const pos = st.pos.get(key) || null;
    const qtyStr = (q) => refFmt(q);
    const dec = (lo, hi, places) => (lo + rng() * (hi - lo)).toFixed(places).replace(/0+$/, "").replace(/\.$/, "");
    minute += Math.floor(rng() * 7);
    const createdAt = sameInstant
      ? "2026-0" + (1 + (seqIdx % 8)) + "-15T09:30:00Z"
      : "2026-0" + (1 + (seqIdx % 8)) + "-15T09:" + String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(minute % 60).padStart(2, "0") + "Z";
    const tradeDate = "2026-0" + (1 + (seqIdx % 8)) + "-" + String(1 + (e % 14)).padStart(2, "0");
    const foreign = ccy !== (pid === "pf1" ? "CNY" : "HKD");
    const fxField = foreign && rng() < 0.7 ? { fxRateDecimal: dec(3, 12, 8), fxDate: tradeDate, fxSource: "test" } : {};
    const feeField = zeroFee ? {} : (rng() < 0.5 ? { feeDecimal: dec(0, 5, 2) } : {});
    let raw = null;
    const roll = rng();

    const eligibleReversal = () => {
      const cands = [];
      for (const id of st.ids) {
        if (st.superseded.has(id)) continue;
        const orig = st.byId.get(id);
        if (!orig) continue;   // 冲正链（对 REVERSAL 再冲正）不特判：镜像符号规则自然裁决
        const mv = refMirror(orig, st.effects.get(id));
        if (!mv) continue;
        const slots = [mv.quantityDecimal, mv.grossDecimal, mv.feeDecimal];
        if (slots.every((s) => s == null)) continue;
        if (slots.some((s) => s != null && !(s.startsWith("-") && refParse(s, 8) < 0n))) continue;   // 镜像槽必须全负
        // 应用可行性：冲正增量不得把任何持仓推成负（与引擎 insufficient-position/negative-cost 同判）
        const eff = st.effects.get(id);
        if (eff.qtyD !== 0n || eff.costD !== 0n) {
          const p2 = st.pos.get(refKey(orig.portfolioId, orig.instrumentId, orig.currency));
          if ((p2 ? p2.qty : 0n) - eff.qtyD < 0n || (p2 ? p2.cost : 0n) - eff.costD < 0n) continue;
        }
        cands.push(orig);
      }
      return cands;
    };

    if (roll < 0.16) {
      raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "BUY", instrumentId: iid, currency: ccy,
        quantityDecimal: dec(1, 500, 2), unitPriceDecimal: dec(0.5, 200, iid.startsWith("fund") ? 4 : 2),
        tradeDate, createdAt, ...fxField, ...(zeroFee ? {} : feeField) });
    } else if (roll < 0.30) {
      if (pos && pos.qty > 0n) {
        const q = 1n + (pos.qty > 2n ? BigInt(Math.floor(Number(pos.qty / 2n) * rng())) % (pos.qty / 2n) : 0n) + (pos.qty > 1n ? 0n : 0n);
        const sellQ = pos.qty === 1n ? 1n : (rng() < 0.15 ? pos.qty : (q % pos.qty) + 1n);
        raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: iid.startsWith("fund") ? "REDEEM" : "SELL",
          ...(iid.startsWith("fund") ? { status: "CONFIRMED" } : {}),
          instrumentId: iid, currency: ccy, quantityDecimal: qtyStr(sellQ),
          unitPriceDecimal: dec(0.5, 200, iid.startsWith("fund") ? 4 : 2), tradeDate, createdAt, ...fxField, ...(zeroFee ? {} : feeField) });
      } else {
        raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "DIVIDEND_CASH", instrumentId: iid, currency: ccy,
          grossDecimal: dec(0.01, 300, 2), tradeDate, createdAt, ...fxField, ...(zeroFee ? {} : feeField) });
      }
    } else if (roll < 0.36) {
      raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "OPENING", instrumentId: iid, currency: ccy,
        quantityDecimal: dec(1, 100, 2), grossDecimal: dec(10, 9000, 2), tradeDate, createdAt, ...fxField });
    } else if (roll < 0.44) {
      raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "SUBSCRIBE", status: "PENDING", instrumentId: iid, currency: ccy,
        grossDecimal: dec(100, 9000, 2), tradeDate, createdAt, ...fxField });
    } else if (roll < 0.54) {
      raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "SUBSCRIBE", status: "CONFIRMED", instrumentId: iid, currency: ccy,
        grossDecimal: dec(100, 9000, 2), unitPriceDecimal: dec(0.5, 10, 4), tradeDate, createdAt, ...fxField, ...(zeroFee ? {} : feeField) });
    } else if (roll < 0.58) {
      raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "REDEEM", status: "PENDING", instrumentId: iid, currency: ccy,
        quantityDecimal: pos && pos.qty > 0n ? qtyStr((pos.qty / 4n) * 1n + 1n) : dec(1, 10, 2), tradeDate, createdAt, ...fxField });
    } else if (roll < 0.66) {
      if (pos && pos.qty > 0n) {
        raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "REDEEM", status: "CONFIRMED", instrumentId: iid, currency: ccy,
          quantityDecimal: qtyStr(rng() < 0.2 ? pos.qty : (pos.qty / 2n) + 1n > pos.qty ? pos.qty : (pos.qty / 2n) + 1n),
          unitPriceDecimal: dec(0.5, 10, 4), tradeDate, createdAt, ...fxField, ...(zeroFee ? {} : feeField) });
      } else {
        raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "FEE", instrumentId: iid, currency: ccy,
          feeDecimal: dec(0.01, 20, 2), tradeDate, createdAt, ...fxField });
      }
    } else if (roll < 0.72) {
      raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "DIVIDEND_REINVEST", instrumentId: iid, currency: ccy,
        quantityDecimal: dec(1, 80, 2), unitPriceDecimal: dec(0.5, 10, 4), tradeDate, createdAt, ...fxField, ...(zeroFee ? {} : feeField) });
    } else if (roll < 0.78) {
      if (pos && pos.qty > 0n) {
        const ratio = ["2", "3", "0.5", "1.5"][Math.floor(rng() * 4)];
        raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "SPLIT", instrumentId: iid, currency: ccy,
          quantityDecimal: ratio, tradeDate, createdAt, ...fxField });
      } else {
        raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "DIVIDEND_CASH", instrumentId: iid, currency: ccy,
          grossDecimal: dec(0.01, 50, 2), tradeDate, createdAt, ...fxField, ...(zeroFee ? {} : feeField) });
      }
    } else if (roll < 0.84) {
      if (pos) {
        const setQty = rng() < 0.6 || pos.qty === 0n;   // 已清仓残留位（qty=0）必须给正数量，否则 adjust-dust 双方同拒
        const setCost = !setQty || rng() < 0.5;   // 至少其一（ADJUST 校验：qty/cost 全缺席即拒）
        raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "ADJUST", instrumentId: iid, currency: ccy,
          ...(setQty ? { quantityDecimal: dec(1, 400, 2) } : {}), ...(setCost ? { grossDecimal: dec(10, 9000, 2) } : {}),
          tradeDate, createdAt, ...fxField });
      } else {
        raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "FEE", instrumentId: iid, currency: ccy,
          feeDecimal: dec(0.01, 9, 2), tradeDate, createdAt, ...fxField });
      }
    } else if (roll < 0.90) {
      raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "FEE", instrumentId: iid, currency: ccy,
        feeDecimal: dec(0.01, 30, 2), tradeDate, createdAt, ...fxField });
    } else {
      const cands = eligibleReversal();
      if (cands.length > 0) {
        const orig = cands[Math.floor(rng() * cands.length)];
        const mv = refMirror(orig, st.effects.get(orig.id));
        raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: orig.portfolioId, type: "REVERSAL", instrumentId: orig.instrumentId,
          currency: orig.currency, supersedesId: orig.id,
          ...(mv.quantityDecimal != null ? { quantityDecimal: mv.quantityDecimal } : {}),
          ...(mv.grossDecimal != null ? { grossDecimal: mv.grossDecimal } : {}),
          ...(mv.feeDecimal != null ? { feeDecimal: mv.feeDecimal } : {}),
          tradeDate, createdAt, ...(orig.fxRateDecimal != null ? { fxRateDecimal: orig.fxRateDecimal } : {}) });
      } else {
        raw = txOf({ id: "s" + seqIdx + "e" + e, portfolioId: pid, type: "DIVIDEND_CASH", instrumentId: iid, currency: ccy,
          grossDecimal: dec(0.01, 30, 2), tradeDate, createdAt, ...fxField });
      }
    }

    const v = L.mktLedgerValidateTx(raw);
    assert.ok(v.ok, "generator: invalid tx " + v.code + ":" + v.detail + " " + JSON.stringify(raw));
    refApply(st, v.tx);   // 参考侧同步记账（不可应用即生成器 bug，测试失败）
    raws.push(raw);
  }
  return { raws: raws, ref: st };
}

test("A1.ref-diff 随机差分：固定种子 320 序列逐字段对照（含零费卖光/同刻多事件/拆股后再卖/REVERSAL）", () => {
  const rng = rng32(20261216);
  const SEQS = 320;
  let totalEvents = 0;
  let reversals = 0;
  let splits = 0;
  let fxPartial = 0;
  let problems = [];
  for (let s = 0; s < SEQS && problems.length === 0; s++) {
    const g = genSequence(rng, s);
    totalEvents += g.raws.length;
    reversals += g.raws.filter((r) => r.type === "REVERSAL").length;
    splits += g.raws.filter((r) => r.type === "SPLIT").length;
    const bases = { pf1: "CNY", pf2: "HKD" };
    const rp = L.mktLedgerReplay(g.raws, { bases });
    if (!rp.ok) {
      problems.push("seq#" + s + " engine rejected where reference accepted: " + rp.code + ":" + rp.detail + " @" + rp.index);
      problems.push(JSON.stringify(g.raws, null, 1));
      break;
    }
    problems = diffState(rp, g.ref, "seq#" + s, g.raws);
    if (problems.length > 0) break;
    // 估值探针：每序列取最多 2 个持仓，价格/FX 随机（含缺失）对照
    for (const k of g.ref.order.slice(0, 2)) {
      const pos = g.ref.pos.get(k);
      const base = bases[pos.pid] || null;
      const price = pos.qty % 7n === 0n ? "0.0001" : "12.3456";
      const needFxHere = base != null && pos.ccy !== base;
      const fx = needFxHere ? (pos.qty % 3n === 0n ? "7.89012345" : null) : null;   // 外币确定性半数缺 FX（partial 探针）
      const ev = L.mktLedgerValuation(L.mktLedgerPositions(rp.state).find((p) => p.portfolioId === pos.pid && p.instrumentId === pos.iid && p.currency === pos.ccy), price, fx, base);
      const rv = refValuation({ qty: pos.qty, cost: pos.cost, costBase: pos.costBase, ccy: pos.ccy }, price, fx, base);
      if (JSON.stringify(ev) !== JSON.stringify(rv)) {
        problems.push("seq#" + s + " valuation mismatch pos=" + JSON.stringify([pos.pid, pos.iid, pos.ccy]) + " eng=" + JSON.stringify(ev) + " ref=" + JSON.stringify(rv));
        break;
      }
      if (fx == null && needFxHere) fxPartial += 1;
    }
  }
  assert.equal(problems.length, 0, "随机差分不一致：" + problems.join("\n"));
  assert.ok(totalEvents >= 300 * 8, "事件总量覆盖不足: " + totalEvents);
  assert.ok(reversals >= 100, "REVERSAL 覆盖不足: " + reversals);
  assert.ok(splits >= 100, "SPLIT 覆盖不足: " + splits);
  assert.ok(fxPartial >= 10, "缺 FX partial 探针覆盖不足: " + fxPartial);
});

/* ================================================================= A1-④ 幂等 / 乱序 / 历史补录 */

function buildBatch12() {
  const mk = (i, over) => txOf(Object.assign({ id: "b12-" + i, createdAt: "2026-03-01T08:" + String(i).padStart(2, "0") + ":00Z" }, over));
  return [
    mk(0, { type: "OPENING", instrumentId: "equity:B1", quantityDecimal: "100", grossDecimal: "1000" }),
    mk(1, { type: "BUY", instrumentId: "equity:B1", quantityDecimal: "50", unitPriceDecimal: "10.5", feeDecimal: "3" }),
    mk(2, { type: "DIVIDEND_CASH", instrumentId: "equity:B1", grossDecimal: "20", feeDecimal: "1" }),
    mk(3, { type: "SUBSCRIBE", status: "PENDING", instrumentId: "fund:FB", grossDecimal: "500" }),
    mk(4, { type: "SUBSCRIBE", status: "CONFIRMED", instrumentId: "fund:FB", grossDecimal: "500", unitPriceDecimal: "1.2345", feeDecimal: "9" }),
    mk(5, { type: "SPLIT", instrumentId: "equity:B1", quantityDecimal: "2" }),
    mk(6, { type: "SELL", instrumentId: "equity:B1", quantityDecimal: "80", unitPriceDecimal: "11", feeDecimal: "2" }),
    mk(7, { type: "REDEEM", status: "PENDING", instrumentId: "fund:FB", quantityDecimal: "100" }),
    mk(8, { type: "FEE", instrumentId: "equity:B1", feeDecimal: "1.5" }),
    mk(9, { type: "ADJUST", instrumentId: "equity:B1", grossDecimal: "1500.05" }),
    mk(10, { type: "DIVIDEND_REINVEST", instrumentId: "equity:B1", quantityDecimal: "10", unitPriceDecimal: "11.2", feeDecimal: "0.5" }),
    mk(11, { type: "REVERSAL", instrumentId: "equity:B1", supersedesId: "b12-8", feeDecimal: "-1.5" }),
  ];
}

test("A1.ref-diff 幂等：重复导入同批 → 全部判重；重复 id 落账被引擎拒绝（不双计）", () => {
  const batch = buildBatch12();
  const rp1 = replayOf(batch);
  const ref1 = refReplayList(batch);
  assert.deepEqual(diffState(rp1, ref1, "幂等-基线", batch), []);
  // 对既有账本再导同一批：预览全 duplicates，accepted=0
  const pv = L.mktLedgerPreviewImport(batch.map((b) => b.id), batch);
  assert.equal(pv.counts.duplicates, 12);
  assert.equal(pv.counts.accepted, 0);
  assert.equal(pv.valid, false);
  // 若同名 id 直接进 replay：duplicate-id 拒绝（不存在静默双计窗口）
  const dup = L.mktLedgerReplay(batch.concat([batch[1]]), {});
  assert.equal(dup.ok, false);
  assert.equal(dup.code, "invalid_data");
  assert.equal(dup.detail, "duplicate-id");
});

test("A1.ref-diff 乱序：打乱后按 createdAt 归序回放，与插入序逐字段一致", () => {
  const batch = buildBatch12();
  const baseline = replayOf(batch);
  const refBase = refReplayList(batch);
  // 确定性乱序：倒置 + 固定种子洗牌
  const shuffled = batch.slice().reverse();
  const rng = rng32(99);
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  assert.notDeepEqual(shuffled.map((t) => t.id), batch.map((t) => t.id));
  const sorted = L.mktLedgerImportSort(shuffled);
  assert.deepEqual(sorted.map((t) => t.id), batch.map((t) => t.id));   // createdAt 全异 → 完全还原插入序
  const rp = replayOf(sorted);
  assert.deepEqual(diffState(rp, refBase, "乱序-归序", sorted), []);
  assert.deepEqual(dumpVal(rp.positions), dumpVal(baseline.positions));
});

test("A1.ref-diff 乱序：同刻多事件保原相对序（数组下标即 seq）", () => {
  const a = txOf({ id: "same-a", type: "BUY", instrumentId: "equity:S1", quantityDecimal: "10", unitPriceDecimal: "5", createdAt: "2026-03-02T09:00:00Z" });
  const b = txOf({ id: "same-b", type: "SELL", instrumentId: "equity:S1", quantityDecimal: "4", unitPriceDecimal: "6", createdAt: "2026-03-02T09:00:00Z" });
  const c = txOf({ id: "same-c", type: "BUY", instrumentId: "equity:S1", quantityDecimal: "2", unitPriceDecimal: "7", createdAt: "2026-03-02T09:00:00Z" });
  const sorted = L.mktLedgerImportSort([c, a, b]);
  assert.deepEqual(sorted.map((t) => t.id), ["same-c", "same-a", "same-b"]);   // 同刻稳定：保持输入相对序（数组下标即 seq）
  const rp = replayOf(sorted);
  const ref = refReplayList(sorted);
  assert.deepEqual(diffState(rp, ref, "同刻多事件", sorted), []);
});

test("A1.ref-diff 历史补录：tradeDate 早于已入账不改变会计序（插入序为准），两侧一致", () => {
  const base = [
    txOf({ id: "bf-1", type: "BUY", instrumentId: "equity:BF", quantityDecimal: "10", unitPriceDecimal: "10", tradeDate: "2026-03-10", createdAt: "2026-03-10T09:00:00Z" }),
    txOf({ id: "bf-2", type: "SELL", instrumentId: "equity:BF", quantityDecimal: "5", unitPriceDecimal: "12", tradeDate: "2026-03-12", createdAt: "2026-03-12T09:00:00Z" }),
  ];
  // 补录：tradeDate 更早，但 createdAt 在后（补录动作发生在今天）
  const backfill = txOf({ id: "bf-3", type: "BUY", instrumentId: "equity:BF", quantityDecimal: "10", unitPriceDecimal: "9", tradeDate: "2026-03-01", createdAt: "2026-03-20T09:00:00Z" });
  const withBf = base.concat([backfill]);
  const rp = replayOf(withBf);
  const ref = refReplayList(withBf);
  assert.deepEqual(diffState(rp, ref, "补录", withBf), []);
  // 会计序＝插入序（createdAt）：补录买 10@9 不影响此前卖出的结转（卖 5 的 allocated 仍按 10@10 全额）
  assert.equal(rp.realizedByTx["bf-2"], "10");   // 60 − 50（10 股 @10 的 WAC 结转 50），不受后补 10@9 影响
  const p = posFind(rp, "pf1", "equity:BF", "CNY");
  assert.equal(L.mktLedgerFormatDecimal(p.qty), "15");      // 10−5+10
  assert.equal(L.mktLedgerFormatDecimal(p.cost), "140");    // 50 + 90
  // importSort 归序后（createdAt 序）与本回放一致：tradeDate 重排不影响
  const sorted = L.mktLedgerImportSort(withBf.slice().reverse());
  assert.deepEqual(sorted.map((t) => t.id), ["bf-1", "bf-2", "bf-3"]);
  const rp2 = replayOf(sorted);
  assert.deepEqual(diffState(rp2, ref, "补录-归序", sorted), []);
});
