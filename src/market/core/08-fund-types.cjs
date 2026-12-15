/* core/08-fund-types.cjs —— 基金域类型归一（LeekFund 契约 §2 fund.profile 行、§3 fundDetail.nav 形状冻结）。
 * 形状冻结（键集合固定，多退少补）：数值字符串进、数字出、未知 null——绝不伪造 0（M10 语义同 02-types）。
 * 货基语义：unitNav / accumulatedNav 为 null，只有 per10kYield / sevenDayAnnualized；
 * navPublishedAt 是披露时刻（epoch ms，QDII 场景），缺披露 null——绝不用本地钟冒充。 */
"use strict";

/* 基金身份 = fund:CN:<6位数字>（契约 LK-02 冻结）；代码即映射：fund:CN:000001 → "000001"。
 * 其余形态（错命名空间 fund:SZSE:、非六位、其他资产类型）一律 null，不猜。 */
const MKT_FUND_ID_RE = /^fund:CN:([0-9]{6})$/;

function mktFundCodeOf(instrumentId) {
  const m = MKT_FUND_ID_RE.exec(String(instrumentId == null ? "" : instrumentId));
  return m ? m[1] : null;
}

/* "YYYY-MM-DD" 严格校验＋日历核验（2026-02-30 这类假日期拒绝，与 provBars 同口径）。 */
function mktFundDateOf(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v == null ? "" : v).trim());
  if (!m) return null;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(ts).toISOString().slice(0, 10) === m[1] + "-" + m[2] + "-" + m[3] ? m[1] + "-" + m[2] + "-" + m[3] : null;
}

/* FundNav（契约 §3 fundDetail.nav 冻结形状）：
 * { instrumentId, navDate, navPublishedAt, unitNav, accumulatedNav, per10kYield, sevenDayAnnualized, currency } */
function mktNormalizeFundNav(nav) {
  const o = nav == null ? {} : nav;
  const pub = mktNum(o.navPublishedAt);
  return {
    instrumentId: o.instrumentId == null ? null : String(o.instrumentId),
    navDate: mktFundDateOf(o.navDate),
    navPublishedAt: pub == null ? null : Math.floor(pub),
    unitNav: mktNum(o.unitNav),
    accumulatedNav: mktNum(o.accumulatedNav),
    per10kYield: mktNum(o.per10kYield),
    sevenDayAnnualized: mktNum(o.sevenDayAnnualized),
    currency: o.currency == null ? null : String(o.currency),
  };
}

/* 经理列表（fund.profile 冻结字段）：数组 → 去空白非空字符串数组；空 / 非数组 → null。 */
function mktFundManagerList(v) {
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const x of v) {
    const s = String(x == null ? "" : x).trim();
    if (s !== "") out.push(s);
  }
  return out.length ? out : null;
}

/* FundProfile（契约 §2 fund.profile 行冻结字段，逐字段独立：上游没披露 → null，不编造）：
 * { instrumentId, manager, establishedDate, fundType, scale, scaleAsOf, mgmtFeeRate, custodyFeeRate, riskLevel, managers, currency }
 * scale 口径＝资产规模（亿元，随 scaleAsOf 披露日）；成立日/规模行里的「份额规模」不是资产规模，不混算。 */
function mktNormalizeFundProfile(p) {
  const o = p == null ? {} : p;
  return {
    instrumentId: o.instrumentId == null ? null : String(o.instrumentId),
    manager: o.manager == null ? null : String(o.manager).trim() === "" ? null : String(o.manager).trim(),
    establishedDate: mktFundDateOf(o.establishedDate),
    fundType: o.fundType == null ? null : String(o.fundType).trim() === "" ? null : String(o.fundType).trim(),
    scale: mktNum(o.scale),
    scaleAsOf: mktFundDateOf(o.scaleAsOf),
    mgmtFeeRate: mktNum(o.mgmtFeeRate),
    custodyFeeRate: mktNum(o.custodyFeeRate),
    riskLevel: o.riskLevel == null ? null : String(o.riskLevel).trim() === "" ? null : String(o.riskLevel).trim(),
    managers: mktFundManagerList(o.managers),
    currency: o.currency == null ? null : String(o.currency),
  };
}
