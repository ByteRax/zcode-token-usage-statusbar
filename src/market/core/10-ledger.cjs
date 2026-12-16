/* core/10-ledger.cjs —— 本地账本域（LK-09/10；契约增补 §5，specs/05-FINANCIAL-LEDGER.md 算例 1–5 为验收硬锚）。
 * 纯函数域：零 I/O、零定时器、零网络；账本文件读写归挂载层（LK-09，Main 独占写路径），文件 ≤1MB 字节上限
 * 由调用方裁（本域只出常量 LEDGER_DOC_BYTES_MAX）。
 *
 * 精度铁律（LK-10）：金额/份额/价格/汇率定点 1e8、净值域串 ≤4 位小数（逐域硬校验，超域拒绝不截断）；
 * 计算全 BigInt，禁 Number 累计金额；HALF_UP 只出现在冻结的会计舍入点——①除法（卖出结转 allocated、
 * 申购份额推导、avgCost 展示派生）②乘法换算（qty×price、金额×FX，操作数各 ≤8 位小数，一次 HALF_UP 归 1e8）
 * ③展示格式化。中间量不丢精度；余量成本恒等式 cost′ = costBefore − allocated 保持原精度。
 *
 * R1-A10 修订已并入：
 * ① fxRateDecimal 方向冻结＝「1 单位原币 = fxRate 单位基准币」（乘法方向；CNY/USD=7.2 时 USD×7.2=CNY）。
 * ② 账本准入白名单：instrumentId 前缀只接受 equity|etf|fund；sector|futures|fx|crypto|commodity|macro|index
 *   及未知前缀一律 unsupported, detail:"ledger-scope"（乘数/单位语义未冻结前不套股票公式）。
 * ③ REVERSAL 落盘＝type=REVERSAL + supersedesId + 符号取反的镜像金额（负数量/负毛额）；回放按落盘插入序
 *   逐条 replay（specs/05「按有效日期 replay」由本修订细化为：插入序为准，effectiveDate 只是展示元数据）；
 *   乱序导入按 createdAt（次序用数组下标）稳定排序后落盘。更正 = REVERSAL + 新交易两条。
 * ④ avgCost = remainingCost ÷ remainingQty（1e8 HALF_UP）只是展示派生点，永不落盘，避免双真相。
 *
 * 负零（-0 / -0.00）任何域拒绝；用户输入负数拒绝（REVERSAL 镜像内部使用除外，且镜像字段必须严格为负）。
 * 事件类型 v1：OPENING/BUY/SELL/SUBSCRIBE/REDEEM/DIVIDEND_CASH/DIVIDEND_REINVEST/SPLIT/FEE/ADJUST/REVERSAL；
 * MERGE/TRANSFER/DEPOSIT/WITHDRAW 与未知类型一律 unsupported（specs/05「按可核实范围拆分」）。 */
"use strict";

/* ---------------------------------------------------------------- 常量 */

const LEDGER_SCHEMA_ID = "raxbox.market.portfolio/1";
const LEDGER_SCHEMA_VERSION = 1;
const LEDGER_PORTFOLIOS_MAX = 20;            // 组合上限（契约 §4 portfolios-max）
const LEDGER_POSITIONS_MAX = 200;            // 每组合在持持仓上限（契约 §5 导入安全）
const LEDGER_TX_MAX_PER_PORTFOLIO = 10000;   // 每组合流水上限
const LEDGER_DOC_BYTES_MAX = 1048576;        // 文件 1MB；字节裁剪由调用方执行（挂载层）
const LEDGER_SCALE = 100000000n;             // 1e8 定点（金额/份额/价格/汇率）
const LEDGER_NAV_DIGITS = 4;                 // 净值域串小数位上限（中国基金法定 4 位）
const LEDGER_AMOUNT_DIGITS = 8;              // 金额/份额/价格/汇率域小数位上限

const LEDGER_TX_TYPES = [
  "OPENING", "BUY", "SELL", "SUBSCRIBE", "REDEEM", "DIVIDEND_CASH",
  "DIVIDEND_REINVEST", "SPLIT", "FEE", "ADJUST", "REVERSAL",
];
const LEDGER_TX_UNSUPPORTED_TYPES = ["MERGE", "TRANSFER", "DEPOSIT", "WITHDRAW"];
const LEDGER_INSTRUMENT_SCOPES = ["equity", "etf", "fund"];   // R1-A10 必改 2：账本准入白名单

/* 逐类型小数域：场外申赎/红利再投的单位价是净值（1e4 域），场内买卖是价格（1e8 域）。 */
const LEDGER_NAV_UNIT_PRICE_TYPES = Object.assign(Object.create(null), {
  SUBSCRIBE: true, REDEEM: true, DIVIDEND_REINVEST: true,
});

/* 交易记录已知字段白名单（specs/05 候选 schema）；未知未来字段原样保留不回写丢失。 */
const LEDGER_TX_FIELDS = Object.assign(Object.create(null), {
  id: true, portfolioId: true, instrumentId: true, type: true, status: true,
  tradeDate: true, effectiveDate: true, confirmedAt: true,
  quantityDecimal: true, unitPriceDecimal: true, grossDecimal: true, feeDecimal: true,
  currency: true, fxRateDecimal: true, fxDate: true, fxSource: true,
  note: true, externalId: true, supersedesId: true, createdAt: true,
});
const LEDGER_PORTFOLIO_FIELDS = Object.assign(Object.create(null), {
  id: true, name: true, baseCurrency: true, createdAt: true, costingMethod: true,
});

/* ------------------------------------------------------- 定点十进制层（内部 pf*） */

const PF_RE = /^(-?)(0|[1-9]\d{0,11})(?:\.(\d+))?$/;   // 整数部分 ≤12 位（幅面上限，防巨数）

/* 解析十进制串为 1e8 定点 BigInt。
 * - 只收规范形式：无前导零、无 +、无空白、无指数；整数部分 ≤12 位；小数位 ≤digits（逐域硬校验）。
 * - signed=false 时负数拒绝；负零（-0 / -0.00）任何情况拒绝。非字符串/非法 → null。 */
function pfParse(str, digits, signed) {
  if (typeof str !== "string" || str.length > 24) return null;
  const m = PF_RE.exec(str);
  if (m == null) return null;
  const neg = m[1] === "-";
  const frac = m[3];
  if (frac != null && frac.length > digits) return null;
  if (neg) {
    if (!signed) return null;
    if (!/[1-9]/.test(m[2] + (frac == null ? "" : frac))) return null;   // 负零（-0 / -0.00）拒绝
  }
  const fracLen = frac == null ? 0 : frac.length;
  const pad = (frac == null ? "" : frac) + "0".repeat(digits - fracLen);   // 整数也要补零到定点位
  const v = BigInt(m[2] + pad);
  return neg ? -v : v;
}

/* 1e8 定点 → 规范十进制串（去尾零；零 → "0"；不出 "-0"）。 */
function pfFormat(v) {
  const a = v < 0n ? -v : v;
  const i = a / LEDGER_SCALE;
  const f = a % LEDGER_SCALE;
  let s;
  if (f === 0n) {
    s = i.toString();
  } else {
    s = i.toString() + "." + f.toString().padStart(LEDGER_AMOUNT_DIGITS, "0").replace(/0+$/, "");
  }
  return (v < 0n && a !== 0n) ? "-" + s : s;
}

function pfNeg(v) { return -v; }
function pfAdd(a, b) { return a + b; }
function pfSub(a, b) { return a - b; }
function pfCmp(a, b) { return a < b ? -1 : (a > b ? 1 : 0); }

/* 乘法：操作数为 1e8 定点，积按 1e8 HALF_UP 一次（冻结的会计舍入点：qty×price、金额×FX）。 */
function pfMul(a, b) {
  const neg = (a < 0n) !== (b < 0n);
  const x = a < 0n ? -a : a;
  const y = b < 0n ? -b : b;
  const r = (x * y + LEDGER_SCALE / 2n) / LEDGER_SCALE;
  return neg ? -r : r;
}

/* 除法：(a ÷ b) 的 1e8 定点，HALF_UP（半值远离零）。b=0 → null（禁除零）。 */
function pfDivRound(a, b) {
  if (b === 0n) return null;
  const neg = (a < 0n) !== (b < 0n);
  const x = a < 0n ? -a : a;
  const y = b < 0n ? -b : b;
  const num = x * LEDGER_SCALE;
  const r = (2n * num + y) / (2n * y);
  return neg ? -r : r;
}

/* 域解析便捷：金额/份额/价格/比率/汇率域（1e8、默认非负）与净值域（≤4 位小数，升到 1e8）。 */
function pfAmt(str) { return str == null ? null : pfParse(str, LEDGER_AMOUNT_DIGITS, false); }
function pfNav(str) {
  if (str == null) return null;
  const v4 = pfParse(str, LEDGER_NAV_DIGITS, false);
  return v4 == null ? null : v4 * 10000n;   // 1e4 → 1e8，精确无损失
}

/* 定点层公共出口（调用方与测试用）：parse/format/cmp/add/sub/mul/divRound。
 * HALF_UP 只在 divRound 与 mul（冻结会计舍入点）出现；金额累计一律走 BigInt 加法。 */
function mktLedgerParseDecimal(str, digits, allowNegative) {
  return pfParse(str, digits == null ? LEDGER_AMOUNT_DIGITS : digits, allowNegative === true);
}
function mktLedgerFormatDecimal(v) { return pfFormat(v); }
function mktLedgerAdd(a, b) { return pfAdd(a, b); }
function mktLedgerSub(a, b) { return pfSub(a, b); }
function mktLedgerCmp(a, b) { return pfCmp(a, b); }
function mktLedgerMul(a, b) { return pfMul(a, b); }
function mktLedgerDivRound(a, b) { return pfDivRound(a, b); }

/* ------------------------------------------------------- 校验辅助 */

function lfIsId(s) { return typeof s === "string" && /^[0-9A-Za-z._-]{1,64}$/.test(s); }
/* S1.1（加固轮）：真日历校验——正则只管形状，2026-02-30 / 2025-02-29 这类非法月末必须在这里拦下。 */
function lfIsDate(s) {
  if (typeof s !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return d <= dim;
}
/* S1.2（加固轮）：时间戳严格 ISO-8601 UTC（YYYY-MM-DDTHH:MM:SS[.mmm]Z）——挂载唯一写入方是
 * toISOString()（恒 Z 结尾），真实账本全兼容；无 Z 的 naive 串与跨Offset 串会让 importSort 的
 * 字典序比较失去时序含义，一律拒。日期段过 lfIsDate，时段 0-23/0-59/0-59。 */
function lfIsTimestamp(s) {
  if (typeof s !== "string") return false;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?Z$/.exec(s);
  if (!m) return false;
  if (!lfIsDate(m[1])) return false;
  const hh = Number(m[2]);
  const mi = Number(m[3]);
  const ss = Number(m[4]);
  return hh <= 23 && mi <= 59 && ss <= 59;
}
function lfIsShortStr(s, max) { return typeof s === "string" && s.length >= 1 && s.length <= max; }
function lfIsCurrency(s) { return typeof s === "string" && /^[A-Za-z]{3}$/.test(s); }

/* instrumentId 账本准入（R1-A10 ②）：前缀 equity|etf|fund 才可入账；
 * 有命名空间前缀但不属白名单 → unsupported detail "ledger-scope"；连前缀都没有 → invalid-input。 */
function lfCheckInstrumentId(raw) {
  if (raw == null) return { ok: false, code: "invalid-input", detail: "instrumentId" };
  const s = String(raw);
  if (s.length > 96) return { ok: false, code: "invalid-input", detail: "instrumentId" };
  for (let i = 0; i < LEDGER_INSTRUMENT_SCOPES.length; i++) {
    if (s.indexOf(LEDGER_INSTRUMENT_SCOPES[i] + ":") === 0) return { ok: true, id: s };
  }
  if (/^[A-Za-z][A-Za-z0-9]*:/.test(s)) return { ok: false, code: "unsupported", detail: "ledger-scope" };
  return { ok: false, code: "invalid-input", detail: "instrumentId" };
}

/* 逐字段要求为空（该类型禁止携带的字段，严格白名单）。 */
function lfMustNull(tx, names) {
  for (let i = 0; i < names.length; i++) {
    if (tx[names[i]] != null) return names[i];
  }
  return null;
}

/* ------------------------------------------------------- 交易归一与校验 */

/* 校验并归一单笔交易。输入为用户/文件侧原始对象；输出引擎形状（已知字段全集，缺席为 null）。
 * 负数：仅 type=REVERSAL 的镜像字段（quantity/gross/fee）允许且必须严格为负（负零拒绝）。
 * 返回 { ok:true, tx } 或 { ok:false, code, detail, txId? }。 */
function mktLedgerValidateTx(raw) {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, code: "invalid-input", detail: "tx" };
  }
  if (!lfIsId(raw.id)) return { ok: false, code: "invalid-input", detail: "id" };
  if (!lfIsId(raw.portfolioId)) return { ok: false, code: "invalid-input", detail: "portfolioId" };
  const type = raw.type;
  if (typeof type !== "string") return { ok: false, code: "invalid-input", detail: "type" };
  if (LEDGER_TX_TYPES.indexOf(type) < 0) {
    return { ok: false, code: "unsupported", detail: "type", txId: raw.id };
  }
  if (!lfIsCurrency(raw.currency)) return { ok: false, code: "invalid-input", detail: "currency", txId: raw.id };
  if (!lfIsDate(raw.tradeDate)) return { ok: false, code: "invalid-input", detail: "tradeDate", txId: raw.id };
  if (raw.effectiveDate != null && !lfIsDate(raw.effectiveDate)) {
    return { ok: false, code: "invalid-input", detail: "effectiveDate", txId: raw.id };
  }
  if (!lfIsTimestamp(raw.createdAt)) return { ok: false, code: "invalid-input", detail: "createdAt", txId: raw.id };
  if (raw.confirmedAt != null && !lfIsTimestamp(raw.confirmedAt)) {
    return { ok: false, code: "invalid-input", detail: "confirmedAt", txId: raw.id };
  }
  if (raw.fxDate != null && !lfIsDate(raw.fxDate)) {
    return { ok: false, code: "invalid-input", detail: "fxDate", txId: raw.id };
  }
  if (raw.fxSource != null && !lfIsShortStr(raw.fxSource, 32)) {
    return { ok: false, code: "invalid-input", detail: "fxSource", txId: raw.id };
  }
  if (raw.note != null && !lfIsShortStr(raw.note, 200)) {
    return { ok: false, code: "invalid-input", detail: "note", txId: raw.id };
  }
  if (raw.externalId != null && !lfIsShortStr(raw.externalId, 120)) {
    return { ok: false, code: "invalid-input", detail: "externalId", txId: raw.id };
  }
  /* FX（R1-A10 ①）：1 原币 = fxRate 基准币；必须为正；历史成本按交易日 FX（fxDate/fxSource 随事件留证）。 */
  let fx = null;
  if (raw.fxRateDecimal != null) {
    fx = pfAmt(raw.fxRateDecimal);
    if (fx == null || fx <= 0n) return { ok: false, code: "invalid-input", detail: "fxRateDecimal", txId: raw.id };
  }

  const navPrice = LEDGER_NAV_UNIT_PRICE_TYPES[type] === true;   // 净值域（≤4 位）还是价格域（≤8 位）
  const priceDigits = navPrice ? LEDGER_NAV_DIGITS : LEDGER_AMOUNT_DIGITS;

  let qty = null;
  if (raw.quantityDecimal != null) {
    qty = pfParse(raw.quantityDecimal, LEDGER_AMOUNT_DIGITS, type === "REVERSAL");
    if (qty == null) return { ok: false, code: "invalid-input", detail: "quantityDecimal", txId: raw.id };
  }
  let gross = null;
  if (raw.grossDecimal != null) {
    gross = pfParse(raw.grossDecimal, LEDGER_AMOUNT_DIGITS, type === "REVERSAL");
    if (gross == null) return { ok: false, code: "invalid-input", detail: "grossDecimal", txId: raw.id };
  }
  let fee = null;
  if (raw.feeDecimal != null) {
    fee = pfParse(raw.feeDecimal, LEDGER_AMOUNT_DIGITS, type === "REVERSAL");
    if (fee == null) return { ok: false, code: "invalid-input", detail: "feeDecimal", txId: raw.id };
  }
  let price = null;
  if (raw.unitPriceDecimal != null) {
    price = pfParse(raw.unitPriceDecimal, priceDigits, false);
    if (price == null) return { ok: false, code: "invalid-input", detail: "unitPriceDecimal", txId: raw.id };
  }

  let instrumentId = null;
  if ((type !== "FEE" && type !== "REVERSAL") || raw.instrumentId != null) {
    const ck = lfCheckInstrumentId(raw.instrumentId);
    if (!ck.ok) return { ok: false, code: ck.code, detail: ck.detail, txId: raw.id };
    instrumentId = ck.id;
  }

  /* 状态：只有 SUBSCRIBE/REDEEM 有 PENDING|CONFIRMED；其余类型必须无状态。 */
  let status = null;
  if (type === "SUBSCRIBE" || type === "REDEEM") {
    status = raw.status;
    if (status !== "PENDING" && status !== "CONFIRMED") {
      return { ok: false, code: "invalid-input", detail: "status", txId: raw.id };
    }
  } else if (raw.status != null) {
    return { ok: false, code: "invalid-input", detail: "status", txId: raw.id };
  }

  /* REVERSAL：supersedesId 必填，镜像字段至少其一，且在场字段必须严格为负（pfParse signed 已保证非负拒绝，
   * 这里补拒绝 0——镜像 0 额等于无证据）。 */
  let supersedesId = null;
  if (type === "REVERSAL") {
    if (!lfIsId(raw.supersedesId)) return { ok: false, code: "invalid-input", detail: "supersedesId", txId: raw.id };
    supersedesId = raw.supersedesId;
    if (supersedesId === raw.id) return { ok: false, code: "invalid-input", detail: "supersedes-self", txId: raw.id };
    if (qty == null && gross == null && fee == null) {
      return { ok: false, code: "invalid-input", detail: "mirror-empty", txId: raw.id };
    }
    if ((qty != null && qty >= 0n) || (gross != null && gross >= 0n) || (fee != null && fee >= 0n)) {
      return { ok: false, code: "invalid-input", detail: "mirror-sign", txId: raw.id };
    }
  } else if (raw.supersedesId != null) {
    return { ok: false, code: "invalid-input", detail: "supersedesId", txId: raw.id };
  }

  /* 逐类型字段形状（冻结）：哪些必填（且 >0 / ≥0）、哪些必须缺席（单一真相由派生给出）。 */
  const needPos = (v, field) => {   // 必填且 >0
    if (v == null) return field;
    if (v <= 0n) return field;
    return null;
  };
  let bad = null;
  switch (type) {
    case "OPENING":   // 初始持仓：份额 + 总成本口径；单价仅展示
      bad = needPos(qty, "quantityDecimal") || (gross == null || gross < 0n ? "grossDecimal" : null)
        || lfMustNull(raw, ["feeDecimal"]);
      break;
    case "BUY":
    case "SELL":      // 场内买卖：份额×价格，费用单列只计一次；毛额由公式派生，不收用户毛额
      bad = needPos(qty, "quantityDecimal") || needPos(price, "unitPriceDecimal")
        || (fee != null && fee < 0n ? "feeDecimal" : null) || lfMustNull(raw, ["grossDecimal"]);
      break;
    case "SUBSCRIBE": // 场外申购：PENDING 只收金额（不计虚构份额）；CONFIRMED 按净额÷净值推导份额
      if (status === "PENDING") {
        bad = needPos(gross, "grossDecimal") || lfMustNull(raw, ["quantityDecimal", "unitPriceDecimal", "feeDecimal"]);
      } else {
        bad = needPos(gross, "grossDecimal") || needPos(price, "unitPriceDecimal")
          || (fee != null && fee < 0n ? "feeDecimal" : null) || lfMustNull(raw, ["quantityDecimal"]);
      }
      break;
    case "REDEEM":    // 场外赎回：PENDING 只收份额意向；CONFIRMED 按净值推导赎回金额（赎回费单列）
      if (status === "PENDING") {
        bad = needPos(qty, "quantityDecimal") || lfMustNull(raw, ["grossDecimal", "unitPriceDecimal", "feeDecimal"]);
      } else {
        bad = needPos(qty, "quantityDecimal") || needPos(price, "unitPriceDecimal")
          || (fee != null && fee < 0n ? "feeDecimal" : null) || lfMustNull(raw, ["grossDecimal"]);
      }
      break;
    case "DIVIDEND_CASH":   // 现金分红：分红计收益而非外部入金；总额必填
      bad = needPos(gross, "grossDecimal") || (fee != null && fee < 0n ? "feeDecimal" : null)
        || lfMustNull(raw, ["quantityDecimal", "unitPriceDecimal"]);
      break;
    case "DIVIDEND_REINVEST":   // 红利再投：增份额增成本，不计已实现分红（避免重复收益）
      bad = needPos(qty, "quantityDecimal") || needPos(price, "unitPriceDecimal")
        || (fee != null && fee < 0n ? "feeDecimal" : null) || lfMustNull(raw, ["grossDecimal"]);
      break;
    case "SPLIT":     // 拆股比率制：quantity = 每股拆成的新股数（2 = 2:1）；调数量不调总成本
      bad = needPos(qty, "quantityDecimal") || lfMustNull(raw, ["unitPriceDecimal", "grossDecimal", "feeDecimal"]);
      break;
    case "ADJUST":    // 绝对修正：把（份额，剩余成本）改为给定值，至少其一；qty=0 表示清仓修正（须同时清成本）
      bad = ((qty == null && gross == null) ? "quantityDecimal" : null)
        || (qty != null && qty < 0n ? "quantityDecimal" : null)
        || (gross != null && gross < 0n ? "grossDecimal" : null)
        || lfMustNull(raw, ["unitPriceDecimal", "feeDecimal"]);
      break;
    case "FEE":       // 独立费用：不与交易内 feeDecimal 重复的费用（防双计是申报边界，引擎各只计一次）
      bad = (fee == null || fee <= 0n ? "feeDecimal" : null)
        || lfMustNull(raw, ["quantityDecimal", "unitPriceDecimal", "grossDecimal"]);
      break;
    case "REVERSAL":   // 镜像形状已在上文把关；unitPrice 仅信息用（非负，域随原事件）
      bad = null;
      break;
    default:
      bad = "type";
  }
  if (bad != null) return { ok: false, code: "invalid-input", detail: bad, txId: raw.id };

  const tx = {
    id: raw.id,
    portfolioId: raw.portfolioId,
    instrumentId: instrumentId,
    type: type,
    status: status,
    tradeDate: raw.tradeDate,
    effectiveDate: raw.effectiveDate == null ? null : raw.effectiveDate,
    confirmedAt: raw.confirmedAt == null ? null : raw.confirmedAt,
    quantityDecimal: raw.quantityDecimal == null ? null : raw.quantityDecimal,
    unitPriceDecimal: raw.unitPriceDecimal == null ? null : raw.unitPriceDecimal,
    grossDecimal: raw.grossDecimal == null ? null : raw.grossDecimal,
    feeDecimal: raw.feeDecimal == null ? null : raw.feeDecimal,
    currency: raw.currency.toUpperCase(),
    fxRateDecimal: raw.fxRateDecimal == null ? null : raw.fxRateDecimal,
    fxDate: raw.fxDate == null ? null : raw.fxDate,
    fxSource: raw.fxSource == null ? null : raw.fxSource,
    note: raw.note == null ? null : raw.note,
    externalId: raw.externalId == null ? null : raw.externalId,
    supersedesId: supersedesId,
    createdAt: raw.createdAt,
  };
  return { ok: true, tx: tx };
}

/* ------------------------------------------------------- 引擎状态与应用 */

function mktLedgerCreateState(opts) {
  const o = opts == null ? {} : opts;
  return {
    bases: o.bases != null && typeof o.bases === "object" ? o.bases : null,   // pid → 基准币（组合 baseCurrency）
    posMap: Object.create(null),            // key → 持仓（qty/cost/costBase 为 1e8 BigInt；costBase 可 null）
    posOrder: [],                           // 首现序（确定性输出）
    txById: Object.create(null),            // id → 已回放交易（含 REVERSAL 的被冲正对象索引）
    effects: Object.create(null),           // id → 该交易在本 replay 中的精确增量（REVERSAL 反冲依据）
    supersededBy: Object.create(null),      // id → 冲正它的 REVERSAL id（一交易只可被冲正一次）
    pendingById: Object.create(null),       // id → true（PENDING 未确认，不进持仓）
    realizedByPortfolio: Object.create(null), // pid → { realized: BigInt, realizedBase: BigInt|null }
    txCountByPortfolio: Object.create(null),
    openCountByPortfolio: Object.create(null),
    pendingCountByPortfolio: Object.create(null),
    count: 0,
  };
}

/* 该交易是否需要 FX 折算：声明了组合基准币且持仓币种 ≠ 基准币。
 * 未声明基准币 → 各币种自为本位（恒等折算，基准币侧恒 full）；本币事件恒恒等折算。
 * 外币事件缺 FX → 基准币侧按 partial 语义置 null（不硬加汇率）。 */
function lfNeedFx(state, tx) {
  if (state.bases == null) return false;
  const base = state.bases[tx.portfolioId];
  return typeof base === "string" && tx.currency !== base;
}

function lfPosKey(pid, iid, ccy) { return pid + "\u0000" + iid + "\u0000" + ccy; }

function lfGetPos(state, pid, iid, ccy) {
  return state.posMap[lfPosKey(pid, iid, ccy)] || null;
}

/* 新建持仓（卖/拆/修不建仓——作用于不存在持仓一律 fail-closed，不静默建空仓）。 */
function lfCreatePos(state, pid, iid, ccy) {
  if ((state.openCountByPortfolio[pid] || 0) >= LEDGER_POSITIONS_MAX) return null;
  const key = lfPosKey(pid, iid, ccy);
  const pos = { key: key, portfolioId: pid, instrumentId: iid, currency: ccy, qty: 0n, cost: 0n, costBase: 0n, order: state.posOrder.length };
  state.posMap[key] = pos;
  state.posOrder.push(key);
  return pos;
}

/* 增量记账：把一笔交易的精确增量写进持仓/组合累计与 effects 表。先算后写——任何校验失败
 * 都不落半笔状态（增量调用方〈preview/confirm〉的状态不被失败 apply 腐蚀）。
 * costBaseD/realizedBaseD 为 null 表示该增量缺 FX 无法折算 → 基准币侧按 partial 语义置 null（不硬加汇率）。 */
function lfBook(state, tx, d) {
  const pid = tx.portfolioId;
  if (d.touchPos) {
    let pos = lfGetPos(state, pid, tx.instrumentId, tx.currency);
    if (pos == null) {
      pos = lfCreatePos(state, pid, tx.instrumentId, tx.currency);
      if (pos == null) return { ok: false, code: "invalid_data", detail: "too-many-positions", txId: tx.id };
    }
    const newQty = pos.qty + d.qtyD;
    const newCost = pos.cost + d.costD;
    if (newQty < 0n) return { ok: false, code: "insufficient-position", detail: "quantity", txId: tx.id };
    if (newCost < 0n) return { ok: false, code: "invalid_data", detail: "negative-cost", txId: tx.id };
    const newCostBase = (pos.costBase == null || d.costBaseD == null) ? null : pos.costBase + d.costBaseD;
    const wasOpen = pos.qty > 0n || pos.cost !== 0n;
    pos.qty = newQty;
    pos.cost = newCost;
    pos.costBase = newCostBase;
    const nowOpen = pos.qty > 0n || pos.cost !== 0n;
    if (!wasOpen && nowOpen) state.openCountByPortfolio[pid] = (state.openCountByPortfolio[pid] || 0) + 1;
    if (wasOpen && !nowOpen) state.openCountByPortfolio[pid] = (state.openCountByPortfolio[pid] || 0) - 1;
  }
  let acc = state.realizedByPortfolio[pid];
  if (acc == null) { acc = { realized: 0n, realizedBase: 0n }; state.realizedByPortfolio[pid] = acc; }
  acc.realized += d.realizedD;
  acc.realizedBase = (acc.realizedBase == null || d.realizedBaseD == null) ? null : acc.realizedBase + d.realizedBaseD;
  state.effects[tx.id] = d;
  state.txById[tx.id] = tx;
  return { ok: true };
}

/* 单笔应用（交易须已经 mktLedgerValidateTx 归一）。原地更新 state。
 * 返回 { ok:true } 或 { ok:false, code, detail, txId }。
 * code：invalid-input（未归一）/ unsupported / insufficient-position / invalid_data（结构与不变量）。 */
function mktLedgerApplyTx(state, tx) {
  if (state == null || tx == null || typeof tx !== "object" || tx.type == null) {
    return { ok: false, code: "invalid-input", detail: "tx" };
  }
  if (state.txById[tx.id] != null) return { ok: false, code: "invalid_data", detail: "duplicate-id", txId: tx.id };
  const pid = tx.portfolioId;
  if ((state.txCountByPortfolio[pid] || 0) >= LEDGER_TX_MAX_PER_PORTFOLIO) {
    return { ok: false, code: "invalid_data", detail: "too-many-transactions", txId: tx.id };
  }

  const signed = tx.type === "REVERSAL";   // 镜像金额是唯一允许负数的入口
  const fx = tx.fxRateDecimal == null ? null : pfAmt(tx.fxRateDecimal);   // 1 原币 = fx 基准币
  const qty = tx.quantityDecimal == null ? null : pfParse(tx.quantityDecimal, LEDGER_AMOUNT_DIGITS, signed);
  const price = tx.unitPriceDecimal == null
    ? null
    : (LEDGER_NAV_UNIT_PRICE_TYPES[tx.type] === true ? pfNav(tx.unitPriceDecimal) : pfAmt(tx.unitPriceDecimal));
  const gross = tx.grossDecimal == null ? null : pfParse(tx.grossDecimal, LEDGER_AMOUNT_DIGITS, signed);
  const fee = tx.feeDecimal == null ? 0n : pfParse(tx.feeDecimal, LEDGER_AMOUNT_DIGITS, signed);
  if ((tx.quantityDecimal != null && qty == null) || (tx.unitPriceDecimal != null && price == null)
    || (tx.grossDecimal != null && gross == null) || (tx.feeDecimal != null && fee == null)
    || (tx.fxRateDecimal != null && fx == null)) {
    return { ok: false, code: "invalid-input", detail: "decimal", txId: tx.id };
  }

  /* PENDING（申购/赎回待确认）：登记不应用——待确认金额可列示但不计虚构份额，不进持仓市值。 */
  if (tx.status === "PENDING") {
    state.pendingById[tx.id] = true;
    state.pendingCountByPortfolio[pid] = (state.pendingCountByPortfolio[pid] || 0) + 1;
    state.txCountByPortfolio[pid] = (state.txCountByPortfolio[pid] || 0) + 1;
    state.count += 1;
    return lfBook(state, tx, { touchPos: false, qtyD: 0n, costD: 0n, costBaseD: 0n, realizedD: 0n, realizedBaseD: 0n });
  }

  /* REVERSAL（R1-A10 ③）：按被冲正交易在本 replay 中的精确增量取反应用；镜像字段只作落盘自证与校验。 */
  if (tx.type === "REVERSAL") {
    const orig = state.txById[tx.supersedesId];
    if (orig == null) return { ok: false, code: "invalid_data", detail: "supersedes-missing", txId: tx.id };
    if (state.supersededBy[orig.id] != null) {
      return { ok: false, code: "invalid_data", detail: "already-superseded", txId: tx.id };
    }
    if (orig.instrumentId !== tx.instrumentId || orig.currency !== tx.currency || orig.portfolioId !== tx.portfolioId) {
      return { ok: false, code: "invalid_data", detail: "mirror-mismatch", txId: tx.id };
    }
    const eff = state.effects[orig.id];
    const mv = mktLedgerReversalMirror(orig, eff);
    if (!mv.ok) return { ok: false, code: "invalid_data", detail: mv.detail, txId: tx.id };
    const badField =
      (mv.quantityDecimal !== (tx.quantityDecimal == null ? null : tx.quantityDecimal) ? "quantityDecimal" : null) ||
      (mv.grossDecimal !== (tx.grossDecimal == null ? null : tx.grossDecimal) ? "grossDecimal" : null) ||
      (mv.feeDecimal !== (tx.feeDecimal == null ? null : tx.feeDecimal) ? "feeDecimal" : null);
    if (badField != null) return { ok: false, code: "invalid_data", detail: "mirror-" + badField, txId: tx.id };
    const d = {
      touchPos: eff.qtyD !== 0n || eff.costD !== 0n,
      qtyD: -eff.qtyD,
      costD: -eff.costD,
      costBaseD: eff.costBaseD == null ? null : -eff.costBaseD,
      realizedD: -eff.realizedD,
      realizedBaseD: eff.realizedBaseD == null ? null : -eff.realizedBaseD,
    };
    const r = lfBook(state, tx, d);
    if (!r.ok) return r;
    state.supersededBy[orig.id] = tx.id;
    if (state.pendingById[orig.id]) { delete state.pendingById[orig.id]; state.pendingCountByPortfolio[pid] = (state.pendingCountByPortfolio[pid] || 0) - 1; }
    state.txCountByPortfolio[pid] = (state.txCountByPortfolio[pid] || 0) + 1;
    state.count += 1;
    return { ok: true };
  }

  let d = null;
  const nfx = lfNeedFx(state, tx);   // true＝外币事件（需 FX，缺则基准币侧 null）；false＝恒等折算（本币或未声明基准币）
  switch (tx.type) {
    case "OPENING": {   // 份额+总成本口径；FX 折算按本事件汇率一次 HALF_UP
      d = { touchPos: true, qtyD: qty, costD: gross, costBaseD: !nfx ? gross : (fx == null ? null : pfMul(gross, fx)), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "BUY": {       // 买入成本 += qty×price + buyFee（乘法一次 HALF_UP，费用只进这一次）
      const contrib = pfAdd(pfMul(qty, price), fee);
      d = { touchPos: true, qtyD: qty, costD: contrib, costBaseD: !nfx ? contrib : (fx == null ? null : pfMul(contrib, fx)), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "SELL":
    case "REDEEM": {    // 卖出/赎回结转：allocated = round8(remainingCost×sellQty ÷ qtyBefore) 单次 HALF_UP；
      const pos = lfGetPos(state, pid, tx.instrumentId, tx.currency);
      if (pos == null || pos.qty < qty) {
        return { ok: false, code: "insufficient-position", detail: "quantity", txId: tx.id };
      }
      const qtyBefore = pos.qty;
      const full = qty === qtyBefore;
      const allocated = full ? pos.cost : pfDivRound(pfMul(pos.cost, qty), qtyBefore);
      const proceeds = pfMul(qty, price);
      const realizedD = proceeds - fee - allocated;   // 余量成本 = costBefore − allocated 原精度保持；
      let costBaseD = null;                           // 总量归零时 allocated=costBefore，残余舍入差并入本次已实现
      let realizedBaseD = null;
      if (!nfx) {                                     // 恒等：基准币＝持仓币种，已实现原样计入
        const allocatedBase = pos.costBase == null ? null : (full ? pos.costBase : pfDivRound(pfMul(pos.costBase, qty), qtyBefore));
        costBaseD = allocatedBase == null ? null : -allocatedBase;
        realizedBaseD = realizedD;
      } else if (fx != null && pos.costBase != null) {
        const allocatedBase = full ? pos.costBase : pfDivRound(pfMul(pos.costBase, qty), qtyBefore);
        costBaseD = -allocatedBase;
        realizedBaseD = pfAdd(pfMul(proceeds, fx), -pfAdd(pfMul(fee, fx), allocatedBase));
      }
      d = { touchPos: true, qtyD: -qty, costD: -allocated, costBaseD: costBaseD, realizedD: realizedD, realizedBaseD: realizedBaseD };
      break;
    }
    case "SUBSCRIBE": { // 确认：净额 = 毛额 − 费用；份额 = round8(净额 ÷ 确认净值)；成本 = 份额×净值 + 费用
      const net = gross - fee;
      if (net <= 0n) return { ok: false, code: "invalid-input", detail: "fee-exceeds-gross", txId: tx.id };
      const q = pfDivRound(net, price);
      if (q <= 0n) return { ok: false, code: "invalid_data", detail: "quantity-zero", txId: tx.id };
      const contrib = pfAdd(pfMul(q, price), fee);
      d = { touchPos: true, qtyD: q, costD: contrib, costBaseD: !nfx ? contrib : (fx == null ? null : pfMul(contrib, fx)), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "DIVIDEND_CASH": {   // 现金分红计收益（非外部入金），不动份额与成本
      d = { touchPos: false, qtyD: 0n, costD: 0n, costBaseD: 0n, realizedD: gross - fee, realizedBaseD: !nfx ? gross - fee : (fx == null ? null : pfMul(gross, fx) - pfMul(fee, fx)) };
      break;
    }
    case "DIVIDEND_REINVEST": {   // 增份额增成本，不计已实现分红
      const contrib = pfAdd(pfMul(qty, price), fee);
      d = { touchPos: true, qtyD: qty, costD: contrib, costBaseD: !nfx ? contrib : (fx == null ? null : pfMul(contrib, fx)), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "SPLIT": {   // 比率制：新数量 = 旧数量 × 比率；总成本不变（价格变化不产生凭空盈亏）
      const pos = lfGetPos(state, pid, tx.instrumentId, tx.currency);
      if (pos == null) return { ok: false, code: "invalid_data", detail: "no-position", txId: tx.id };
      const newQty = pfMul(pos.qty, qty);
      if (newQty === 0n && pos.cost !== 0n) {
        return { ok: false, code: "invalid_data", detail: "split-dust", txId: tx.id };   // 合股零碎用 ADJUST 显式记录
      }
      d = { touchPos: true, qtyD: newQty - pos.qty, costD: 0n, costBaseD: 0n, realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "ADJUST": {  // 绝对修正（对账/合股零碎）：份额与剩余成本改为给定值；清仓修正必须同时清成本
      const pos = lfGetPos(state, pid, tx.instrumentId, tx.currency);
      if (pos == null) return { ok: false, code: "invalid_data", detail: "no-position", txId: tx.id };
      const newQty = qty == null ? pos.qty : qty;
      const newCost = gross == null ? pos.cost : gross;
      if (newQty === 0n && newCost !== 0n) return { ok: false, code: "invalid_data", detail: "adjust-dust", txId: tx.id };
      const costD = newCost - pos.cost;
      d = { touchPos: true, qtyD: newQty - pos.qty, costD: costD, costBaseD: !nfx ? costD : (fx == null ? null : pfMul(costD, fx)), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "FEE": {     // 独立费用：计入已实现（负向），不动成本基数字径——费用只扣一次由笔内公式保证
      d = { touchPos: false, qtyD: 0n, costD: 0n, costBaseD: 0n, realizedD: -fee, realizedBaseD: !nfx ? -fee : (fx == null ? null : -pfMul(fee, fx)) };
      break;
    }
    default:
      return { ok: false, code: "unsupported", detail: "type", txId: tx.id };
  }
  const r = lfBook(state, tx, d);
  if (!r.ok) return r;
  state.txCountByPortfolio[pid] = (state.txCountByPortfolio[pid] || 0) + 1;
  state.count += 1;
  return { ok: true };
}

/* 全量回放：按落盘插入序逐条 validate + apply（单写者锁保证全序；乱序导入由 mktLedgerImportSort 先归序）。
 * 返回 { ok:true, state, positions, realizedByTx, totals } 或 { ok:false, code, detail, index, txId }。 */
function mktLedgerReplay(transactions, opts) {
  const state = mktLedgerCreateState(opts);
  const list = Array.isArray(transactions) ? transactions : [];
  for (let i = 0; i < list.length; i++) {
    const v = mktLedgerValidateTx(list[i]);
    if (!v.ok) {
      return { ok: false, code: v.code, detail: v.detail, index: i, txId: v.txId == null ? null : v.txId };
    }
    const a = mktLedgerApplyTx(state, v.tx);
    if (!a.ok) {
      return { ok: false, code: a.code, detail: a.detail, index: i, txId: v.tx.id };
    }
  }
  return { ok: true, state: state, positions: mktLedgerPositions(state), realizedByTx: mktLedgerRealizedByTx(state), totals: mktLedgerTotals(state) };
}

/* ------------------------------------------------------- 派生输出（avgCost 永不落盘，只在派生） */

/* 派生持仓列表（首现序）。qty/cost/costBase 为 1e8 BigInt；avgCost 为展示串（qty=0 → null）。
 * 清仓后份额/成本归零的持仓保留在列表里（审计残留），调用方按 qty>0 过滤展示。 */
function mktLedgerPositions(state, portfolioId) {
  const out = [];
  const order = state.posOrder;
  for (let i = 0; i < order.length; i++) {
    const pos = state.posMap[order[i]];
    if (pos == null) continue;
    if (portfolioId != null && pos.portfolioId !== portfolioId) continue;
    out.push({
      portfolioId: pos.portfolioId,
      instrumentId: pos.instrumentId,
      currency: pos.currency,
      qty: pos.qty,
      cost: pos.cost,
      costBase: pos.costBase,
      avgCost: pos.qty > 0n ? pfFormat(pfDivRound(pos.cost, pos.qty)) : null,
    });
  }
  return out;
}

function mktLedgerRealizedByTx(state) {
  const out = Object.create(null);
  const ids = Object.keys(state.effects);
  for (let i = 0; i < ids.length; i++) {
    const d = state.effects[ids[i]];
    out[ids[i]] = d.realizedD === 0n ? null : pfFormat(d.realizedD);
  }
  return out;
}

function mktLedgerTotals(state) {
  const out = Object.create(null);
  const pids = Object.keys(state.realizedByPortfolio);
  for (let i = 0; i < pids.length; i++) {
    const pid = pids[i];
    const acc = state.realizedByPortfolio[pid];
    let open = 0;
    for (let j = 0; j < state.posOrder.length; j++) {
      const pos = state.posMap[state.posOrder[j]];
      if (pos != null && pos.portfolioId === pid && (pos.qty > 0n || pos.cost !== 0n)) open += 1;
    }
    out[pid] = {
      realized: pfFormat(acc.realized),
      realizedBase: acc.realizedBase == null ? null : pfFormat(acc.realizedBase),
      transactions: state.txCountByPortfolio[pid] || 0,
      openPositions: open,
      pending: state.pendingCountByPortfolio[pid] || 0,
    };
  }
  return out;
}

/* ------------------------------------------------------- 估值（partial 语义） */

/* 单持仓估值：marketValue = qty × price（原币）；FX 方向＝1 原币 = fx 基准币（R1-A10 ①，乘法）。
 * price/fx 传 null 或非法串 → 对应值 null + missing 记账，绝不见 0（partial，不冒充完整）。
 * costBase 为 null（历史事件缺 FX）→ 基准币未实现同样 null。qty=0（已清仓）→ 市值/未实现 "0"。
 * 返回字段全部为规范十进制串或 null；avgCost 为展示派生（1e8 HALF_UP），不落盘。 */
function mktLedgerValuation(pos, priceDecimal, fxDecimal, baseCurrency) {
  const price = priceDecimal == null ? null : pfAmt(priceDecimal);
  let fx = null;
  if (fxDecimal != null) {
    fx = pfAmt(fxDecimal);
    if (fx != null && fx <= 0n) fx = null;   // 非正汇率视为缺失，不硬加
  }
  const needFx = typeof baseCurrency === "string" && pos.currency != null && pos.currency !== baseCurrency;
  const qty = pos.qty;
  const cost = pos.cost;
  const costBase = pos.costBase;
  const marketValue = qty === 0n ? 0n : (price == null ? null : pfMul(qty, price));
  const unrealized = marketValue == null ? null : marketValue - cost;
  const baseMarketValue = marketValue == null ? null : (!needFx ? marketValue : (fx == null ? null : pfMul(marketValue, fx)));
  const baseUnrealized = baseMarketValue == null ? null : (costBase == null ? null : baseMarketValue - costBase);
  const missing = [];
  if (qty > 0n && price == null) missing.push("price");
  if ((qty > 0n || cost !== 0n) && (costBase == null || (needFx && fx == null))) missing.push("fx");   // 空仓无敞口不缺 FX
  return {
    qty: pfFormat(qty),
    cost: pfFormat(cost),
    avgCost: qty > 0n ? pfFormat(pfDivRound(cost, qty)) : null,
    marketValue: marketValue == null ? null : pfFormat(marketValue),
    unrealized: unrealized == null ? null : pfFormat(unrealized),
    baseMarketValue: baseMarketValue == null ? null : pfFormat(baseMarketValue),
    baseUnrealized: baseUnrealized == null ? null : pfFormat(baseUnrealized),
    coverage: missing.length > 0 ? "partial" : "full",
    missing: missing,
  };
}

/* ------------------------------------------------------- REVERSAL 镜像（落盘自证） */

/* 被冲正交易的镜像金额期望值（符号取反）。静态类型由原记录直接推导；ADJUST 与 REVERSAL 的增量
 * 依赖回放现场，必须传入 deltas（mktLedgerEffectsOf 的输出）。镜像字段为 null 表示该槽无效果。
 * 返回 { ok:true, quantityDecimal, grossDecimal, feeDecimal } 或 { ok:false, detail }。 */
function mktLedgerReversalMirror(origTx, deltas) {
  if (origTx == null || origTx.type == null) return { ok: false, detail: "tx" };
  const qty = origTx.quantityDecimal == null ? null : pfAmt(origTx.quantityDecimal);
  const gross = origTx.grossDecimal == null ? null : pfAmt(origTx.grossDecimal);
  const feeRaw = origTx.feeDecimal == null ? null : pfAmt(origTx.feeDecimal);
  const negStr = (v) => (v == null || v === 0n ? null : pfFormat(-v));
  switch (origTx.type) {
    case "OPENING":
      return { ok: true, quantityDecimal: negStr(qty), grossDecimal: negStr(gross), feeDecimal: null };
    case "BUY":
    case "SELL":
    case "REDEEM":
    case "DIVIDEND_REINVEST": {
      const price = origTx.unitPriceDecimal == null
        ? null
        : (LEDGER_NAV_UNIT_PRICE_TYPES[origTx.type] === true ? pfNav(origTx.unitPriceDecimal) : pfAmt(origTx.unitPriceDecimal));
      if (qty == null || price == null) return { ok: false, detail: "mirror-fields" };
      return { ok: true, quantityDecimal: negStr(qty), grossDecimal: negStr(pfMul(qty, price)), feeDecimal: negStr(feeRaw) };
    }
    case "SUBSCRIBE": {
      if (gross == null) return { ok: false, detail: "mirror-fields" };
      if (origTx.status === "PENDING") {   // 待确认无会计效果：只镜像毛额/费用
        return { ok: true, quantityDecimal: null, grossDecimal: negStr(gross), feeDecimal: negStr(feeRaw) };
      }
      const price = pfNav(origTx.unitPriceDecimal);
      if (price == null) return { ok: false, detail: "mirror-fields" };
      const q = pfDivRound(gross - (feeRaw == null ? 0n : feeRaw), price);   // 确认份额＝净额÷净值（与引擎同式）
      return { ok: true, quantityDecimal: negStr(q), grossDecimal: negStr(gross), feeDecimal: negStr(feeRaw) };
    }
    case "DIVIDEND_CASH":
      return { ok: true, quantityDecimal: null, grossDecimal: negStr(gross), feeDecimal: negStr(feeRaw) };
    case "SPLIT":
      return { ok: true, quantityDecimal: negStr(qty), grossDecimal: null, feeDecimal: null };
    case "FEE":
      return { ok: true, quantityDecimal: null, grossDecimal: null, feeDecimal: negStr(feeRaw) };
    case "ADJUST": {
      if (deltas == null) return { ok: false, detail: "mirror-needs-deltas" };
      return { ok: true, quantityDecimal: negStr(deltas.qtyD), grossDecimal: negStr(deltas.costD), feeDecimal: null };
    }
    case "REVERSAL": {
      if (deltas == null) return { ok: false, detail: "mirror-needs-deltas" };
      return {
        ok: true,
        quantityDecimal: negStr(deltas.qtyD),
        grossDecimal: negStr(deltas.costD),
        feeDecimal: negStr(deltas.realizedD),
      };
    }
    default:
      return { ok: false, detail: "type" };
  }
}

/* 某交易在本 state 中的精确增量（ BigInt 槽位；REVERSAL 镜像构造与 property test 用）。 */
function mktLedgerEffectsOf(state, txId) {
  if (state == null || txId == null) return null;
  return state.effects[txId] == null ? null : state.effects[txId];
}

/* PENDING → CONFIRMED：同一 id 幂等转正。SUBSCRIBE 保留毛额、补确认净值（份额由引擎推导）；
 * REDEEM 保留份额、补确认净值。确认前份额/毛额字段不接收（单一真相）。 */
function mktLedgerConfirmPending(pendingTx, confirmed) {
  if (pendingTx == null || typeof pendingTx !== "object") return { ok: false, code: "invalid-input", detail: "tx" };
  if (pendingTx.status !== "PENDING" || (pendingTx.type !== "SUBSCRIBE" && pendingTx.type !== "REDEEM")) {
    return { ok: false, code: "invalid-input", detail: "status" };
  }
  const c = confirmed == null ? {} : confirmed;
  const cand = Object.assign({}, pendingTx, {
    status: "CONFIRMED",
    unitPriceDecimal: c.unitPriceDecimal == null ? null : c.unitPriceDecimal,
    feeDecimal: c.feeDecimal == null ? null : c.feeDecimal,
    effectiveDate: c.effectiveDate == null ? (pendingTx.effectiveDate == null ? pendingTx.tradeDate : pendingTx.effectiveDate) : c.effectiveDate,
    confirmedAt: c.confirmedAt == null ? pendingTx.confirmedAt : c.confirmedAt,
  });
  if (pendingTx.type === "SUBSCRIBE") cand.quantityDecimal = null;   // 份额由净额÷净值推导
  if (pendingTx.type === "REDEEM") cand.grossDecimal = null;         // 赎回金额由份额×净值推导
  return mktLedgerValidateTx(cand);
}

/* ------------------------------------------------------- schema 归一（raxbox.market.portfolio/1） */

/* 归一整份账本文档：
 * - schema/version 严格相等，不符 → { ok:false, quarantine:true, reason }（只读隔离标记，调用方不重建不覆盖）。
 * - revision 单调：给 prevRevision 时 revision < prev → quarantine；等号允许（幂等重写）。
 *   挂载刻意恒传 null（契约 §5 冻结口径：.bak 恢复是合法回退路径，跨进程高水位会把恢复件永久隔离）；
 *   该参数是给「有可信高水位」的调用方留的钩子，语义由 core 用例钉住（revision-monotonic）。
 * - 严格字段白名单：已知字段校验归一；未知未来字段原样保留（回写不丢）。
 * - 上限：组合 ≤20、每组合流水 ≤10000、每组合在持持仓 ≤200（在回放时把关）；文件 ≤1MB 由调用方裁。
 * 返回 { ok:true, doc, counts } 或 { ok:false, quarantine:true, reason }。 */
function mktLedgerNormalizeDoc(raw, prevRevision) {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, quarantine: true, reason: "not-object" };
  }
  if (raw.schema !== LEDGER_SCHEMA_ID) return { ok: false, quarantine: true, reason: "schema" };
  if (raw.version !== LEDGER_SCHEMA_VERSION) return { ok: false, quarantine: true, reason: "version" };
  if (typeof raw.revision !== "number" || !Number.isSafeInteger(raw.revision) || raw.revision < 0) {
    return { ok: false, quarantine: true, reason: "revision" };
  }
  if (prevRevision != null && raw.revision < prevRevision) {
    return { ok: false, quarantine: true, reason: "revision-monotonic" };
  }
  if (!Array.isArray(raw.portfolios)) return { ok: false, quarantine: true, reason: "portfolios" };
  if (raw.portfolios.length > LEDGER_PORTFOLIOS_MAX) {
    return { ok: false, quarantine: true, reason: "too-many-portfolios" };
  }
  if (!Array.isArray(raw.transactions)) return { ok: false, quarantine: true, reason: "transactions" };

  const portfolios = [];
  const pidSeen = Object.create(null);
  for (let i = 0; i < raw.portfolios.length; i++) {
    const p = raw.portfolios[i];
    if (p == null || typeof p !== "object" || Array.isArray(p)) {
      return { ok: false, quarantine: true, reason: "portfolio-shape" };
    }
    if (!lfIsId(p.id)) return { ok: false, quarantine: true, reason: "portfolio-field:id@" + i };
    if (pidSeen[p.id]) return { ok: false, quarantine: true, reason: "duplicate-portfolio" };
    pidSeen[p.id] = true;
    if (!lfIsShortStr(p.name, 24)) return { ok: false, quarantine: true, reason: "portfolio-field:name@" + i };
    if (!lfIsCurrency(p.baseCurrency)) return { ok: false, quarantine: true, reason: "portfolio-field:baseCurrency@" + i };
    if (!lfIsTimestamp(p.createdAt)) return { ok: false, quarantine: true, reason: "portfolio-field:createdAt@" + i };
    if (p.costingMethod !== "WAC") return { ok: false, quarantine: true, reason: "unsupported-costing" };
    const np = {
      id: p.id, name: p.name, baseCurrency: p.baseCurrency.toUpperCase(),
      createdAt: p.createdAt, costingMethod: p.costingMethod,
    };
    lfKeepUnknown(np, p, LEDGER_PORTFOLIO_FIELDS);
    portfolios.push(np);
  }

  const transactions = [];
  const idSeen = Object.create(null);
  const perPortfolio = Object.create(null);
  for (let i = 0; i < raw.transactions.length; i++) {
    const v = mktLedgerValidateTx(raw.transactions[i]);
    if (!v.ok) return { ok: false, quarantine: true, reason: "transaction@" + i + ":" + v.code + ":" + v.detail };
    if (idSeen[v.tx.id]) return { ok: false, quarantine: true, reason: "duplicate-transaction" };
    idSeen[v.tx.id] = true;
    if (!pidSeen[v.tx.portfolioId]) return { ok: false, quarantine: true, reason: "orphan-transaction" };
    perPortfolio[v.tx.portfolioId] = (perPortfolio[v.tx.portfolioId] || 0) + 1;
    if (perPortfolio[v.tx.portfolioId] > LEDGER_TX_MAX_PER_PORTFOLIO) {
      return { ok: false, quarantine: true, reason: "too-many-transactions" };
    }
    const nt = Object.assign({}, v.tx);
    lfKeepUnknown(nt, raw.transactions[i], LEDGER_TX_FIELDS);
    transactions.push(nt);
  }

  const doc = { schema: LEDGER_SCHEMA_ID, version: LEDGER_SCHEMA_VERSION, revision: raw.revision, portfolios: portfolios, transactions: transactions };
  lfKeepUnknown(doc, raw, Object.assign(Object.create(null), {
    schema: true, version: true, revision: true, portfolios: true, transactions: true,
  }));
  return { ok: true, doc: doc, counts: { portfolios: portfolios.length, transactions: transactions.length, perPortfolio: perPortfolio } };
}

/* 把 raw 上不属于已知白名单的自有键原样拷到 norm（未知未来字段回写不丢）。
 * S1.4（加固轮）：JSON.parse 会把 "__proto__" 造成自有键——直接 norm[k]=raw[k] 会触发原型 setter
 * 把整份账本对象的原型换掉（D-审计实证 prototype poisoned）。危险键一律丢弃：合法 JSON 语义里
 * 这三个名字不可能是有意义的业务字段。 */
function lfKeepUnknown(norm, raw, known) {
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (mktIsOwn(known, k) == null && mktIsOwn(norm, k) == null) norm[k] = raw[k];
  }
}

/* ------------------------------------------------------- 导入预览与 CSV 防护 */

/* 导入预览（纯校验，不落盘）：逐笔校验 + 重复 id（批内与对既有流水）；负数/错币种/不支持类型/
 * 非白名单标的在 validate 内拒绝。duplicates/rejected 不进入 accepted；valid = 两者皆空。
 * existingIds：既有流水 id 数组（可 null）。 */
function mktLedgerPreviewImport(existingIds, incoming) {
  const seen = Object.create(null);
  if (Array.isArray(existingIds)) {
    for (let i = 0; i < existingIds.length; i++) seen[existingIds[i]] = true;
  }
  const list = Array.isArray(incoming) ? incoming : [];
  const duplicates = [];
  const rejected = [];
  const accepted = [];
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    const id = raw != null && typeof raw === "object" && typeof raw.id === "string" ? raw.id : null;
    if (id != null && seen[id]) {
      duplicates.push({ index: i, id: id });
      continue;
    }
    const v = mktLedgerValidateTx(raw);
    if (!v.ok) {
      rejected.push({ index: i, id: id, reason: v.code + ":" + v.detail });
      continue;
    }
    if (id != null) seen[id] = true;
    accepted.push(v.tx);
  }
  return {
    valid: duplicates.length === 0 && rejected.length === 0,
    duplicates: duplicates,
    rejected: rejected,
    accepted: accepted,
    counts: { total: list.length, accepted: accepted.length, rejected: rejected.length, duplicates: duplicates.length },
  };
}

/* 乱序导入归序：按 createdAt 稳定排序（同刻保原相对序＝数组下标即 seq）。输入须已过 validate。 */
function mktLedgerImportSort(transactions) {
  const list = Array.isArray(transactions) ? transactions : [];
  const idx = list.map(function (t, i) { return [t, i]; });
  idx.sort(function (a, b) {
    const ca = String(a[0] && a[0].createdAt != null ? a[0].createdAt : "");
    const cb = String(b[0] && b[0].createdAt != null ? b[0].createdAt : "");
    if (ca < cb) return -1;
    if (ca > cb) return 1;
    return a[1] - b[1];
  });
  return idx.map(function (p) { return p[0]; });
}

/* CSV 解析（严格 RFC4180，加固轮 S1.3）：逗号分隔、双引号包裹、"" 转义、CRLF/LF/CR 换行、BOM 剥离。
 * 严格性：未闭合引号 / 闭合引号后跟非法字符 / 重复表头 / 数据行列数与表头不一致 → 返回
 * { error:{ row, col, reason } }（row 从 1 起、col 为格下标从 0 起；格式异常绝不进入确认入账）。
 * 只切格子不做列映射——列→字段映射是挂载层职责（契约未冻结列序，不猜）。 */
function mktLedgerParseCsv(text) {
  if (typeof text !== "string") return { rows: [] };
  const s = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let cell = "";
  let inQ = false;
  let justClosed = false;   // S1.3：闭合引号后下一个字符只允许 , 换行 或 EOF——否则静默拼接（"b"x → bx）
  let quoteRow = 0;
  let quoteCol = 0;
  let dirty = false;
  const fail = (r1, col, reason) => ({ rows: [], error: { row: r1, col: col, reason: reason } });
  const closeRow = (r1) => {
    row.push(cell);
    cell = "";
    if (rows.length === 0) { rows.push(row); row = []; return; }
    if (row.length === 1 && row[0] === "") { row = []; return fail(r1, 0, "empty-row"); }
    if (row.length !== rows[0].length) { const c = row.length; row = []; return fail(r1, c, "column-count"); }
    if (row.join("\u0000") === rows[0].join("\u0000")) { row = []; return fail(r1, 0, "duplicate-header"); }
    rows.push(row);
    row = [];
    dirty = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    const row1 = rows.length + 1;
    if (inQ) {
      if (c === "\"") {
        if (s.charAt(i + 1) === "\"") { cell += "\""; i += 1; } else { inQ = false; justClosed = true; }
      } else {
        cell += c;
      }
      continue;
    }
    if (justClosed) {
      if (c !== "," && c !== "\n" && c !== "\r") return fail(row1, row.length, "quote-after-close");
      justClosed = false;   // 分隔符：落到下方正常分隔/收行分支
    }
    if (c === "\"") {
      if (cell !== "") return fail(row1, row.length, "quote-after-text");
      inQ = true;
      quoteRow = row1;
      quoteCol = row.length;
      dirty = true;
    } else if (c === ",") {
      row.push(cell);
      cell = "";
      dirty = true;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s.charAt(i + 1) === "\n") i += 1;
      const r = closeRow(row1);
      if (r && r.error) return r;
    } else {
      cell += c;
      dirty = true;
    }
  }
  if (inQ) return fail(quoteRow, quoteCol, "unclosed-quote");
  if (dirty || row.length > 0) {
    row.push(cell);   // 先收尾格再比列数（加固轮自审修正：先比后收会差一列）
    if (rows.length > 0) {
      if (row.length !== rows[0].length) return fail(rows.length + 1, row.length, "column-count");   // R1-P2-1：列号口径与 closeRow 统一＝本行实际列数
      if (row.join("\u0000") === rows[0].join("\u0000")) return fail(rows.length + 1, 0, "duplicate-header");
    }
    rows.push(row);
  }
  return { rows: rows };
}

/* 单格危险判定（加固 R2-P1-1：导入导出两侧共用同一谓词，禁再各写一份）：
 * = + @ 或制表符开头 → 危险；跳过前导空白后是 = + @ → 危险（个别表格解释器 trim 后求值）；
 * '-' 仅在整串非合法十进制时危险（REVERSAL 镜像负金额往返保真）。 */
function lfCsvCellDangerous(c) {
  if (c.length === 0) return false;
  const ch = c.charAt(0);
  if (ch === "=" || ch === "+" || ch === "@" || ch === "\t") return true;
  if (ch === "-" && !/^-?(0|[1-9]\d*)(\.\d{1,8})?$/.test(c)) return true;
  let k = 0;
  while (k < c.length && (c.charAt(k) === " " || c.charAt(k) === "\t")) k += 1;
  if (k > 0 && k < c.length) {
    const t = c.charAt(k);
    if (t === "=" || t === "+" || t === "@") return true;
  }
  return false;
}

/* 电子表格公式注入防护（契约 §5）：单元格以 = + - @ 或制表符开头 → 前置 ' 退出公式模式并记录。
 * 返回 { rows, sanitized:[{row,col}], count }。 */
function mktLedgerSanitizeCsvRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const sanitized = [];
  const out = list.map(function (row, ri) {
    return (Array.isArray(row) ? row : [row]).map(function (cell, ci) {
      const c = cell == null ? "" : String(cell);
      if (c.length === 0) return c;
      if (lfCsvCellDangerous(c)) {
        sanitized.push({ row: ri, col: ci });
        return "'" + c;
      }
      return c;
    });
  });
  return { rows: out, sanitized: sanitized, count: sanitized.length };
}
