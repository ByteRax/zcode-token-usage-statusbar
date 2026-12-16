"use strict";
/* 基金域类型归一离线用例（core/08-fund-types.cjs）。
 * 形状冻结锚点：LeekFund 契约 §3 fundDetail.nav 形状、§2 fund.profile 字段面。
 * 口径：数值字符串进、数字出、未知 null；货基语义（unitNav/accumulatedNav null ＋
 * per10kYield/sevenDayAnnualized）；ID 前缀映射 fund:CN:<6位> → 六位代码。全程零联网。 */
const test = require("node:test");
const assert = require("node:assert/strict");

const { loadMarket } = require("./helpers/market-slices.cjs");

const scope = loadMarket({
  layers: ["core"],
  expose: ["mktFundCodeOf", "mktNormalizeFundNav", "mktNormalizeFundProfile", "MKT_FUND_ID_RE"],
});

const NAV_KEYS = ["instrumentId", "navDate", "navPublishedAt", "unitNav", "accumulatedNav", "per10kYield", "sevenDayAnnualized", "currency"].sort();
const PROFILE_KEYS = ["instrumentId", "manager", "establishedDate", "fundType", "scale", "scaleAsOf", "mgmtFeeRate", "custodyFeeRate", "riskLevel", "managers", "currency"].sort();

test("[FUND-TYPE-01] ID 前缀映射：fund:CN:<6位数字> → 六位代码；错命名空间/非六位/其他资产类型一律 null", () => {
  assert.equal(scope.mktFundCodeOf("fund:CN:000001"), "000001");
  assert.equal(scope.mktFundCodeOf("fund:CN:123456"), "123456");
  assert.equal(scope.mktFundCodeOf("fund:SZSE:000001"), null, "错市场命名空间不是基金 ID（LK-02：与 equity:SZSE:000001 不互斥不合并）");
  assert.equal(scope.mktFundCodeOf("fund:CN:12"), null, "非六位拒");
  assert.equal(scope.mktFundCodeOf("fund:CN:00001a"), null, "非数字拒");
  assert.equal(scope.mktFundCodeOf("fund:CN:0000011"), null, "七位拒");
  assert.equal(scope.mktFundCodeOf("equity:SZSE:000001"), null);
  assert.equal(scope.mktFundCodeOf(""), null);
  assert.equal(scope.mktFundCodeOf(null), null);
  assert.equal(scope.mktFundCodeOf(undefined), null);
});

test("[FUND-TYPE-02] FundNav 形状冻结：键集合固定；数值字符串进、数字出；未知/垃圾 null；假日期拒", () => {
  const nav = scope.mktNormalizeFundNav({
    instrumentId: "fund:CN:000001",
    navDate: "2026-12-15",
    navPublishedAt: "1767225600000",
    unitNav: "1.2345",
    accumulatedNav: "2.8760",
    per10kYield: "--",
    sevenDayAnnualized: null,
    currency: "CNY",
  });
  assert.deepEqual(Object.keys(nav).sort(), NAV_KEYS);
  assert.equal(nav.instrumentId, "fund:CN:000001");
  assert.equal(nav.navDate, "2026-12-15");
  assert.equal(nav.navPublishedAt, 1767225600000);
  assert.equal(nav.unitNav, 1.2345);
  assert.equal(nav.accumulatedNav, 2.876);
  assert.equal(nav.per10kYield, null, "「--」缺失占位 → null，不当 0");
  assert.equal(nav.sevenDayAnnualized, null);
  assert.equal(nav.currency, "CNY");
  const garbage = scope.mktNormalizeFundNav({
    instrumentId: "fund:CN:000001",
    navDate: "2026-02-30",
    navPublishedAt: "not-a-time",
    unitNav: "abc",
    accumulatedNav: Infinity,
    currency: 7,
  });
  assert.equal(garbage.navDate, null, "假日期（2026-02-30）拒");
  assert.equal(garbage.navPublishedAt, null);
  assert.equal(garbage.unitNav, null);
  assert.equal(garbage.accumulatedNav, null, "非有限数 null");
  assert.equal(garbage.currency, "7", "币种照上游字符串给，不校验枚举（披露币种随 QDII 而异）");
  const empty = scope.mktNormalizeFundNav(null);
  assert.deepEqual(Object.keys(empty).sort(), NAV_KEYS, "null 入参也回完整形状");
  assert.equal(empty.unitNav, null);
});

test("[FUND-TYPE-03] 货基语义：unitNav/accumulatedNav null 与 per10kYield/sevenDayAnnualized 互不牵连", () => {
  const nav = scope.mktNormalizeFundNav({
    instrumentId: "fund:CN:000198",
    navDate: "2026-12-15",
    unitNav: null,
    accumulatedNav: null,
    per10kYield: "0.6173",
    sevenDayAnnualized: "1.2036",
    currency: "CNY",
  });
  assert.equal(nav.unitNav, null);
  assert.equal(nav.accumulatedNav, null);
  assert.equal(nav.per10kYield, 0.6173);
  assert.equal(nav.sevenDayAnnualized, 1.2036);
});

test("[FUND-TYPE-04] FundProfile 形状冻结：逐字段独立 null；经理列表去空白；空列表不是空数组而是 null", () => {
  const p = scope.mktNormalizeFundProfile({
    instrumentId: "fund:CN:000001",
    manager: " 华夏基金 ",
    establishedDate: "2001-12-18",
    fundType: "混合型",
    scale: "45.98",
    scaleAsOf: "2026-09-30",
    mgmtFeeRate: "1.5",
    custodyFeeRate: "0.25",
    riskLevel: "中风险",
    managers: [" 张三 ", "", "李四"],
    currency: "CNY",
  });
  assert.deepEqual(Object.keys(p).sort(), PROFILE_KEYS);
  assert.equal(p.manager, "华夏基金");
  assert.equal(p.establishedDate, "2001-12-18");
  assert.equal(p.scale, 45.98);
  assert.equal(p.mgmtFeeRate, 1.5);
  assert.deepEqual(p.managers, ["张三", "李四"]);
  const sparse = scope.mktNormalizeFundProfile({ instrumentId: "fund:CN:000001" });
  assert.equal(sparse.manager, null, "没披露 → null，不编造");
  assert.equal(sparse.managers, null);
  assert.equal(sparse.scale, null);
  const emptyManagers = scope.mktNormalizeFundProfile({ managers: [] });
  assert.equal(emptyManagers.managers, null, "空数组归 null（未知 null，不是空集合）");
  assert.equal(emptyManagers.managers, null);
  const cnDate = scope.mktNormalizeFundProfile({ establishedDate: "2001年12月18日" });
  assert.equal(cnDate.establishedDate, null, "归一器只收 ISO；中式日期由 provider 的 provTtCnDate 先转换");
});
