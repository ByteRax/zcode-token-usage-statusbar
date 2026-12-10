/* tests/market-v4-core-modules.test.cjs —— V4-07/08/09：纯函数指标库、经验证交易时钟与动态日历 TTL、
 * 预警状态机。全部离线：只加载 core 层切片（00–07 拼接单作用域），零网络、零 DNS。
 * 黄金样本全部按手算值断言；节假日表对 2025/2026/2027 关键日期抽查。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadMarket } = require("./helpers/market-slices.cjs");

const core = loadMarket({
  layers: ["core"],
  expose: [
    "mktAggregateOhlc", "mktCalcSMA", "mktCalcEMA", "mktCalcBOLL", "mktCalcMACD",
    "mktCalcRSI", "mktCalcKDJ", "mktRangeStats", "mktCompareSeries",
    "mktGetTradingClock", "mktGetGlobalClocks", "mktDynamicCalendarTtlMs", "mktCreateAlertEngine",
  ],
});

function approx(actual, expected, eps, msg) {
  const tol = eps == null ? 1e-9 : eps;
  assert.ok(typeof actual === "number" && Math.abs(actual - expected) <= tol, (msg || "approx") + `: got ${actual}, want ${expected}`);
}

/* ============ 05-indicators：聚合 ============ */

test("[IND-AGG-1] 1d 直返拷贝：逐行归一化、barCount=1、不改动输入、脏行剔除", () => {
  const input = [
    { timestamp: Date.UTC(2026, 5, 10), open: "10", high: 12, low: 9, close: 11, volume: 1000 },
    { timestamp: Date.UTC(2026, 5, 11), open: 11, high: NaN, low: 9, close: 11, volume: 1200 },  // 脏行
    { timestamp: Date.UTC(2026, 5, 12), open: 11, high: 13, low: 10.5, close: 12.5, volume: 1500 },
  ];
  const snapshot = JSON.parse(JSON.stringify(input));
  const rows = core.mktAggregateOhlc(input, "1d");
  assert.equal(rows.length, 2);
  assert.equal(input[0].open, "10");   // 输入未被改写（数字化为拷贝）
  assert.deepEqual(JSON.parse(JSON.stringify(input)), snapshot);
  assert.deepEqual(
    [rows[0].open, rows[0].high, rows[0].low, rows[0].close, rows[0].volume],
    [10, 12, 9, 11, 1000]
  );
  assert.equal(rows[0].barCount, 1);
  assert.equal(rows[0].interval, "1d");
  assert.equal(rows[0].adjustment, "none");
  assert.equal(rows[0].endTimestamp, Date.UTC(2026, 5, 10));
  assert.equal(core.mktAggregateOhlc([], "1d").length, 0);
  assert.equal(core.mktAggregateOhlc(null, "1d").length, 0);
  assert.equal(core.mktAggregateOhlc(input, "2h").length, 0);
  assert.equal(core.mktAggregateOhlc(input).length, 2);   // 缺省 1d
});

test("[IND-AGG-2] 1w ISO 周桶：周一归桶、OHLC/volume 聚合、endTimestamp、adjustment 取首行", () => {
  const mk = (day, close, vol, adj) => ({
    timestamp: Date.UTC(2026, 0, day),
    open: close - 1,
    high: close + 1,
    low: close - 2,
    close,
    volume: vol,
    adjustment: adj,
  });
  const bars = [
    mk(5, 10, 100, "qfq"),   // 周一
    mk(6, 11, 200, "qfq"),
    mk(11, 15, 300, "qfq"),  // 周日
  ];
  const rows = core.mktAggregateOhlc(bars, "1w");
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.deepEqual([r.open, r.high, r.low, r.close], [9, 16, 8, 15]);
  assert.equal(r.volume, 600);
  assert.equal(r.barCount, 3);
  assert.equal(r.timestamp, Date.UTC(2026, 0, 5));
  assert.equal(r.endTimestamp, Date.UTC(2026, 0, 11));
  assert.equal(r.adjustment, "qfq");
  assert.equal(r.interval, "1w");
});

test("[IND-AGG-3] partial：nowMs 落在同周/同月 → 最新桶 true，历史完成周期 false", () => {
  const bars = [
    { timestamp: Date.UTC(2026, 0, 5), open: 1, high: 2, low: 0.5, close: 1.5 },   // 第 1 周周一
    { timestamp: Date.UTC(2026, 0, 8), open: 2, high: 3, low: 1.5, close: 2.5 },   // 第 2 周周一
    { timestamp: Date.UTC(2026, 0, 30), open: 3, high: 4, low: 2.5, close: 3.5 },  // 1 月末周六
    { timestamp: Date.UTC(2026, 1, 1), open: 4, high: 5, low: 3.5, close: 4.5 },   // 2 月 1 日
  ];
  const weekly = core.mktAggregateOhlc(bars, "1w", { nowMs: Date.UTC(2026, 0, 27) });   // 1/27 周二
  assert.equal(weekly.length, 2);           // [1/5,1/8] 同周 + [1/30,2/1] 同 ISO 周（1/30 周五、2/1 周日）
  assert.equal(weekly[0].barCount, 2);
  assert.equal(weekly[0].partial, false);   // 1/5 那周已完成
  assert.equal(weekly[1].partial, true);    // 1/26 那周未走完
  const weeklyDone = core.mktAggregateOhlc(bars, "1w", { nowMs: Date.UTC(2026, 1, 20) });
  assert.equal(weeklyDone[1].partial, false);
  const noNow = core.mktAggregateOhlc(bars, "1w");
  assert.equal(noNow[1].partial, false);    // 无 nowMs 不得猜 partial
  const monthly = core.mktAggregateOhlc(bars, "1M", { nowMs: Date.UTC(2026, 1, 10) });
  assert.equal(monthly.length, 2);          // 2026-01 桶（1/5、1/8、1/30）+ 2026-02 桶（2/1）
  assert.equal(monthly[0].barCount, 3);
  assert.equal(monthly[0].partial, false);
  assert.equal(monthly[1].barCount, 1);
  assert.equal(monthly[1].partial, true);
  const monthKey = monthly.map((r) => new Date(r.timestamp).getUTCMonth());
  assert.deepEqual(monthKey, [0, 1]);       // 按 YYYY-MM 归桶
});

test("[IND-AGG-4] volume 语义：桶内全为非负有限且单位一致才求和，否则 null（绝不插假 0）", () => {
  const mk = (day, vol, unit) => ({
    timestamp: Date.UTC(2026, 0, day), open: 1, high: 2, low: 0.5, close: 1.5,
    volume: vol, volumeUnit: unit,
  });
  const ok = core.mktAggregateOhlc([mk(5, 100, "share"), mk(6, 250, "share")], "1w");
  assert.equal(ok[0].volume, 350);
  const missing = core.mktAggregateOhlc([mk(5, 100, "share"), mk(6, undefined, "share")], "1w");
  assert.equal(missing[0].volume, null);
  const negative = core.mktAggregateOhlc([mk(5, 100, "share"), mk(6, -1, "share")], "1w");
  assert.equal(negative[0].volume, null);
  const mixedUnit = core.mktAggregateOhlc([mk(5, 100, "share"), mk(6, 100, "lot")], "1w");
  assert.equal(mixedUnit[0].volume, null);
  const allMissing = core.mktAggregateOhlc([mk(5, null), mk(6, null)], "1w");
  assert.equal(allMissing[0].volume, null);
});

/* ============ 05-indicators：均线族 ============ */

test("[IND-SMA] 黄金样本：等差数列、null 断窗、不足 warm-up", () => {
  assert.deepEqual(core.mktCalcSMA([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  assert.deepEqual(core.mktCalcSMA([1, 2, null, 4, 5], 2), [null, 1.5, null, null, 4.5]);
  assert.deepEqual(core.mktCalcSMA([1, 2, 3], 5), [null, null, null]);
  assert.deepEqual(core.mktCalcSMA([1, "2", 3], 2), [null, 1.5, 2.5]);   // 数字串宽容
  assert.deepEqual(core.mktCalcSMA([1, 2, 3], 0), [null, null, null]);
  assert.deepEqual(core.mktCalcSMA("x", 3), []);
});

test("[IND-EMA] 段内 SMA 初始化 + alpha 递推 + null 断段重置", () => {
  const r = core.mktCalcEMA([2, 4, 6, 8, 12], 4);
  assert.deepEqual(r.slice(0, 3), [null, null, null]);
  approx(r[3], 5, 1e-12, "EMA 初值=SMA4");           // (2+4+6+8)/4
  approx(r[4], 7.8, 1e-9, "EMA 递推");               // 12*0.4 + 5*0.6
  const b = core.mktCalcEMA([1, 2, null, 3, 4], 2);
  assert.equal(b[0], null);
  approx(b[1], 1.5, 1e-12);
  assert.equal(b[2], null);   // 断段
  assert.equal(b[3], null);   // 新段只有 1 个有效值
  approx(b[4], 3.5, 1e-12);   // 新段 SMA 初始化 (3+4)/2
});

test("[IND-BOLL] 中轨 + 总体标准差（除以 N 而非 N-1）", () => {
  const { mid, upper, lower } = core.mktCalcBOLL([2, 4, 6, 8, 10], 4, 2);
  assert.deepEqual(mid, [null, null, null, 5, 7]);
  approx(upper[3], 5 + 2 * Math.sqrt(5), 1e-9, "upper 总体σ");   // dev [-3,-1,1,3] → σ=√5
  approx(lower[3], 5 - 2 * Math.sqrt(5), 1e-9);
  approx(upper[4], 7 + 2 * Math.sqrt(5), 1e-9);                  // [4,6,8,10] dev 仍为 [-3,-1,1,3] → σ=√5
  approx(lower[4], 7 - 2 * Math.sqrt(5), 1e-9);
  assert.equal(upper[4] - lower[4], 4 * Math.sqrt(5), "带宽 = 2kσ，与中轨无关");
  const broken = core.mktCalcBOLL([2, 4, null, 8, 10], 4, 2);
  assert.equal(broken.upper[3], null);   // 窗口含缺值 → null
  assert.deepEqual(core.mktCalcBOLL([1, 2, 3]).mid, [null, null, null]);   // 默认 period=20 不足
});

test("[IND-MACD] dif/dea/hist 与 formula，warm-up 全 null", () => {
  const r = core.mktCalcMACD([1, 2, 3, 4, 5], 2, 3, 2);
  assert.equal(r.formula, "2*(DIF-DEA)");
  assert.deepEqual(r.dif.slice(0, 2), [null, null]);
  approx(r.dif[2], 0.5, 1e-9);   // EMA2(2.5) - EMA3(2)
  approx(r.dif[3], 0.5, 1e-9);
  assert.equal(r.dea[2], null);  // dea=EMA(dif,2) warm-up
  approx(r.dea[3], 0.5, 1e-9);
  approx(r.hist[3], 0, 1e-9);
  approx(r.hist[4], 0, 1e-9);
  const dflt = core.mktCalcMACD(new Array(60).fill(5));
  assert.equal(dflt.formula, "2*(DIF-DEA)");
  assert.deepEqual(dflt.dif.slice(0, 25), new Array(25).fill(null));   // slow=26 warm-up
  approx(dflt.dif[25], 0, 1e-9);   // 恒值序列 dif=0
  approx(dflt.hist[33], 0, 1e-9);
});

test("[IND-RSI] Wilder 14：全涨 100 / 全跌 0 / 全平 50，混合样本手算递推", () => {
  const up = core.mktCalcRSI(Array.from({ length: 15 }, (_, i) => 100 + i));
  assert.equal(up[13], null);
  assert.equal(up[14], 100);
  const down = core.mktCalcRSI(Array.from({ length: 15 }, (_, i) => 100 - i));
  assert.equal(down[14], 0);
  const flat = core.mktCalcRSI(new Array(15).fill(88));
  assert.equal(flat[14], 50);
  const mixed = core.mktCalcRSI([10, 11, 12, 11, 12, 13, 12], 5);
  assert.deepEqual(mixed.slice(0, 5), [null, null, null, null, null]);
  approx(mixed[5], 80, 1e-9, "首段 avgGain=0.8 avgLoss=0.2");
  approx(mixed[6], 64, 1e-9, "Wilder 递推");   // (0.64/(0.64+0.36))*100
  const broken = core.mktCalcRSI([1, 2, 3, 4, 5, 6, null, 1, 2], 2);
  assert.equal(broken[5], 100);
  assert.equal(broken[7], null);   // 断段后 warm-up 重新计
  assert.equal(broken[8], null);   // 新段仅 1 个有效差值，不足 p=2
  const dflt = core.mktCalcRSI(Array.from({ length: 30 }, (_, i) => i));   // 默认 14：全涨
  assert.equal(dflt[14], 100);
  assert.equal(dflt[15], 100);
});

test("[IND-KDJ] RSV/K/D/J 手算、零区间 rsv=50、缺值断段重置、warm-up null", () => {
  const bars = [
    { high: 10, low: 8, close: 9 },
    { high: 12, low: 9, close: 11 },
    { high: 12, low: 10, close: 10 },   // hh=12 ll=8 → rsv=50 → K=D=J=50
    { high: 11, low: 10, close: 11 },   // hh=12 ll=9 → rsv=200/3
  ];
  const { k, d, j, zeroRangeRule } = core.mktCalcKDJ(bars, 3, 3, 3);
  assert.equal(zeroRangeRule, "rsv=50");
  assert.deepEqual(k.slice(0, 2), [null, null]);
  approx(k[2], 50, 1e-9);
  approx(d[2], 50, 1e-9);
  approx(j[2], 50, 1e-9);
  approx(k[3], (2 * 50 + 200 / 3) / 3, 1e-9);
  approx(d[3], (2 * 50 + k[3]) / 3, 1e-9);
  approx(j[3], 3 * k[3] - 2 * d[3], 1e-9);
  const zero = core.mktCalcKDJ([
    { high: 5, low: 5, close: 5 },
    { high: 5, low: 5, close: 5 },
    { high: 5, low: 5, close: 5 },
  ], 3, 3, 3);
  assert.deepEqual([zero.k[2], zero.d[2], zero.j[2]], [50, 50, 50]);   // hh===ll → rsv=50
  const dirty = core.mktCalcKDJ([
    { high: 10, low: 8, close: 9 },
    { high: null, low: 8, close: 9 },   // 非法行 → 断段
    { high: 12, low: 9, close: 11 },
    { high: 12, low: 10, close: 10 },
    { high: 13, low: 11, close: 12 },
  ], 3, 3, 3);
  assert.equal(dirty.k[1], null);
  assert.equal(dirty.k[3], null);   // 重置后窗口仅 2 根
  approx(dirty.k[4], (2 * 50 + ((12 - 9) / (13 - 9)) * 100) / 3, 1e-9);   // hh=13 ll=9 close=12 → rsv=75
  const dflt = core.mktCalcKDJ(bars);
  assert.deepEqual(dflt.k, [null, null, null, null]);   // 默认 n=9 不足
});

/* ============ 05-indicators：区间与对比 ============ */

test("[IND-RANGE] 区间统计：涨跌、高低点、最大回撤；空输入全 null + count 0", () => {
  const bars = [
    { close: 10 }, { close: 12 }, { close: 9 }, { close: 11 },
  ];
  const s = core.mktRangeStats(bars);
  assert.deepEqual(
    [s.count, s.startPrice, s.endPrice, s.change, s.changePercent, s.high, s.low, s.maxDrawdownPercent],
    [4, 10, 11, 1, 10, 12, 9, 25]
  );
  const empty = core.mktRangeStats([]);
  assert.deepEqual(empty, { count: 0, startPrice: null, endPrice: null, change: null, changePercent: null, high: null, low: null, maxDrawdownPercent: null });
  const pts = core.mktRangeStats([{ price: 5 }, { price: 4 }]);   // 分时点 price 兜底
  assert.equal(pts.maxDrawdownPercent, 20);
  const noDrawdown = core.mktRangeStats([{ close: 1 }, { close: 2 }, { close: 3 }]);
  assert.equal(noDrawdown.maxDrawdownPercent, 0);
});

test("[IND-RANGE-WICK] K 线区间高低取影线（bar.high / bar.low）：只看收盘会漏掉上下影线；缺省或非数的影线回落到点值，回撤仍按点值算", () => {
  const candles = [
    { open: 100, high: 110, low: 95, close: 105 },
    { open: 105, high: 108, low: 90, close: 102 },
    { open: 102, high: "x", low: null, close: 107 },   // 影线非数：回落到点值
  ];
  const s = core.mktRangeStats(candles);
  assert.deepEqual([s.count, s.startPrice, s.endPrice, s.high, s.low], [3, 105, 107, 110, 90], "最高取影线 110（不是最大收盘 107），最低取影线 90");
  assert.equal(s.change, 2);
  const line = core.mktRangeStats([{ price: 3 }, { price: 5 }, { price: 4 }]);
  assert.deepEqual([line.high, line.low], [5, 3], "点序列没有影线：与从前一致");
  const mixed = core.mktRangeStats([{ close: 10, high: 12, low: 8 }, { price: 11 }, { close: 9, high: 9.5 }]);
  assert.deepEqual([mixed.high, mixed.low], [12, 8], "部分点带影线：与点值合起来取极值");
  assert.equal(mixed.maxDrawdownPercent, 2 / 11 * 100, "回撤按点值序列算（不受影线影响）");
});

test("[IND-CMP] 归一化对比 100×P/P0：对齐、拒绝收益率/宏观混比、拒绝复权不一致、正数过滤", () => {
  const a = [{ timestamp: 1000, close: 100 }, { timestamp: 2000, close: 110 }, { timestamp: 3000, close: 120 }, { timestamp: 4000, close: 0 }];
  const b = [{ timestamp: 1000, close: 200 }, { timestamp: 2000, close: 240 }, { timestamp: 3000, close: 270 }];
  const r = core.mktCompareSeries(a, b, { kind: "index", adjustment: "qfq" }, { kind: "index", adjustment: "qfq" });
  assert.equal(r.ok, true);
  assert.equal(r.baseTimestamp, 1000);
  assert.deepEqual(r.points, [
    { timestamp: 1000, a: 100, b: 100 },
    { timestamp: 2000, a: 110, b: 120 },
    { timestamp: 3000, a: 120, b: 135 },
  ]);
  const rej1 = core.mktCompareSeries(a, b, { kind: "index" }, { kind: "yield" });
  assert.deepEqual(rej1, { ok: false, reason: "kind-not-comparable" });
  const rej2 = core.mktCompareSeries(a, b, { kind: "macro" }, { kind: "index" });
  assert.equal(rej2.ok, false);
  const rej3 = core.mktCompareSeries(a, b, { adjustment: "qfq" }, { adjustment: "hfq" });
  assert.deepEqual(rej3, { ok: false, reason: "adjustment-mismatch" });
  const rej4 = core.mktCompareSeries(a, [{ timestamp: 1000, close: 1 }], null, null);
  assert.deepEqual(rej4, { ok: false, reason: "insufficient-common-points" });
  const rej5 = core.mktCompareSeries("x", b, null, null);
  assert.equal(rej5.ok, false);
  const negFiltered = core.mktCompareSeries(
    [{ timestamp: 1, close: 10 }, { timestamp: 2, close: 20 }],
    [{ timestamp: 1, close: -5 }, { timestamp: 2, close: 30 }],   // 负数点被剔除
    null, null
  );
  assert.equal(negFiltered.ok, false);   // 剩共同点 < 2
});

/* ============ 06-trading-clock：DST 与常规时段 ============ */

test("[CLK-DST] 美股 EST/EDT 切换由 IANA 时区自动处理（绝不用固定偏移）", () => {
  const winterPre = core.mktGetTradingClock("US", Date.UTC(2026, 0, 15, 14, 29));    // 09:29 EST
  assert.equal(winterPre.status, "pre");
  assert.equal(winterPre.sessionLabel, "pre-market");
  assert.equal(winterPre.localTime, "09:29");
  assert.equal(winterPre.localDate, "2026-01-15");
  assert.equal(winterPre.verified, true);
  assert.equal(core.mktGetTradingClock("US", Date.UTC(2026, 0, 15, 14, 30)).status, "open");   // 09:30 EST
  const summerPre = core.mktGetTradingClock("US", Date.UTC(2026, 6, 15, 13, 29));    // 09:29 EDT
  assert.equal(summerPre.status, "pre");
  assert.equal(core.mktGetTradingClock("US", Date.UTC(2026, 6, 15, 13, 30)).status, "open");   // 09:30 EDT
  assert.equal(core.mktGetTradingClock("US", Date.UTC(2026, 0, 15, 21, 0)).status, "post");    // 16:00 EST
  assert.equal(core.mktGetTradingClock("US", Date.UTC(2026, 0, 16, 1, 0)).status, "closed");   // 20:00 EST 收盘
  // 伦敦 GMT/BST
  assert.equal(core.mktGetTradingClock("LSE", Date.UTC(2026, 0, 15, 8, 0)).status, "open");    // 08:00 GMT
  assert.equal(core.mktGetTradingClock("LSE", Date.UTC(2026, 6, 15, 7, 0)).status, "open");    // 08:00 BST
  assert.equal(core.mktGetTradingClock("LSE", Date.UTC(2026, 6, 15, 6, 59)).status, "closed"); // 07:59 BST
  assert.equal(core.mktGetTradingClock("LSE", Date.UTC(2026, 0, 15, 16, 30)).status, "closed"); // 16:30 收
});

test("[CLK-SESS] A 股午休/开收市、周末；港股午休", () => {
  const lunch = core.mktGetTradingClock("SSE", Date.UTC(2026, 5, 10, 3, 30));   // 11:30 北京（周三）
  assert.equal(lunch.status, "break");
  assert.equal(lunch.sessionLabel, "lunch-break");
  assert.equal(core.mktGetTradingClock("SSE", Date.UTC(2026, 5, 10, 3, 29)).status, "open");
  assert.equal(core.mktGetTradingClock("SSE", Date.UTC(2026, 5, 10, 5, 0)).status, "open");    // 13:00
  const after = core.mktGetTradingClock("SSE", Date.UTC(2026, 5, 10, 7, 1));    // 15:01
  assert.equal(after.status, "closed");
  assert.equal(after.sessionLabel, "overnight");
  const sat = core.mktGetTradingClock("SSE", Date.UTC(2026, 5, 13, 2, 0));      // 周六
  assert.equal(sat.status, "closed");
  assert.equal(sat.sessionLabel, "weekend");
  assert.equal(core.mktGetTradingClock("SZSE", Date.UTC(2026, 5, 10, 2, 0)).status, "open");   // 深交所同表
  const hkLunch = core.mktGetTradingClock("HKEX", Date.UTC(2026, 5, 10, 4, 0)); // 12:00 香港
  assert.equal(hkLunch.status, "break");
  assert.equal(core.mktGetTradingClock("HKEX", Date.UTC(2026, 5, 10, 8, 0)).status, "closed"); // 16:00 收
  // 东京：09:00-11:30 / 12:30-15:30
  assert.equal(core.mktGetTradingClock("TSE", Date.UTC(2026, 5, 10, 0, 30)).status, "open");   // 09:30 JST
  assert.equal(core.mktGetTradingClock("TSE", Date.UTC(2026, 5, 10, 2, 45)).status, "break");  // 11:45 JST
  assert.equal(core.mktGetTradingClock("TSE", Date.UTC(2026, 5, 10, 6, 31)).status, "closed"); // 15:31 JST
});

test("[CLK-HOL] 节假日表抽查（2025/2026/2027）：A股/港股/美股/伦敦/东京", () => {
  const cases = [
    ["SSE", Date.UTC(2026, 9, 1, 2, 0), "National Day"],
    ["SSE", Date.UTC(2026, 1, 17, 2, 0), "Spring Festival"],
    ["SSE", Date.UTC(2026, 5, 19, 2, 0), "Dragon Boat Festival"],
    ["SSE", Date.UTC(2026, 8, 25, 2, 0), "Mid-Autumn Festival"],
    ["SSE", Date.UTC(2027, 1, 9, 2, 0), "Spring Festival"],
    ["SSE", Date.UTC(2027, 8, 15, 2, 0), "Mid-Autumn Festival"],
    ["SSE", Date.UTC(2025, 0, 28, 2, 0), "Spring Festival"],
    ["HKEX", Date.UTC(2026, 1, 18, 2, 0), "Lunar New Year"],
    ["HKEX", Date.UTC(2026, 3, 7, 2, 0), "Day following Ching Ming Festival"],
    ["HKEX", Date.UTC(2026, 9, 19, 2, 0), "Chung Yeung Festival"],
    ["HKEX", Date.UTC(2027, 1, 9, 2, 0), "Lunar New Year"],
    ["HKEX", Date.UTC(2027, 4, 13, 2, 0), "Buddha's Birthday"],
    ["HKEX", Date.UTC(2025, 9, 29, 2, 0), "Chung Yeung Festival"],
    ["US", Date.UTC(2026, 6, 3, 15, 0), "Independence Day"],
    ["US", Date.UTC(2027, 11, 24, 16, 0), "Christmas Day"],
    ["US", Date.UTC(2025, 0, 9, 15, 0), "National Day of Mourning"],
    ["US", Date.UTC(2026, 10, 26, 15, 0), "Thanksgiving Day"],
    ["LSE", Date.UTC(2026, 7, 31, 9, 0), "Summer bank holiday"],
    ["LSE", Date.UTC(2027, 11, 28, 9, 0), "Boxing Day"],
    ["TSE", Date.UTC(2026, 0, 12, 1, 0), "Coming of Age Day"],
    ["TSE", Date.UTC(2026, 8, 22, 1, 0), "Citizens' Holiday"],
    ["TSE", Date.UTC(2027, 2, 22, 1, 0), "Vernal Equinox Day"],
    ["TSE", Date.UTC(2026, 11, 31, 1, 0), "Year-end Holiday"],
  ];
  for (const [ex, ms, name] of cases) {
    const c = core.mktGetTradingClock(ex, ms);
    assert.equal(c.status, "closed", ex + " " + new Date(ms).toISOString() + " 应休市");
    assert.equal(c.sessionLabel, "holiday", ex);
    assert.equal(c.holidayName, name, ex + " " + new Date(ms).toISOString());
  }
  // 节假日表外的正常交易日
  assert.equal(core.mktGetTradingClock("SSE", Date.UTC(2026, 9, 8, 2, 0)).status, "open");    // 2026-10-08 周四（2026 年国庆只休到 10/7）
  assert.equal(core.mktGetTradingClock("US", Date.UTC(2026, 6, 6, 14, 0)).status, "open");    // 7/6 周一
});

test("[CLK-COVER] 假日表按官方来源逐日核对 + 覆盖截止日外诚实降级（verified:false）", () => {
  const clock = (...args) => core.mktGetTradingClock(...args);
  const label = (ex, ms) => clock(ex, ms).holidayName;
  // A 股 2027＝国办发明电〔2026〕10号：春节 2/5–2/13、清明 4/3–4/5、劳动节 5/1–5/5、端午 6/9、中秋 9/15、国庆 10/1–10/7
  for (const [m, d] of [[0, 1], [1, 5], [1, 8], [1, 9], [1, 10], [1, 11], [1, 12], [3, 5], [4, 3], [4, 4], [4, 5], [5, 9], [8, 15], [9, 1], [9, 2], [9, 4], [9, 5], [9, 6], [9, 7]]) {
    const ms = Date.UTC(2027, m, d, 2, 0);
    assert.equal(clock("SSE", ms).sessionLabel, "holiday", "SSE 2027-" + (m + 1) + "-" + d + " 应休市");
    assert.equal(clock("SSE", ms).verified, true);
  }
  // 调休上班的周末交易所仍不开市（1/31 周日、2/14 周日、5/8 周六、9/26 周日、10/9 周六）
  for (const [m, d] of [[0, 31], [1, 14], [4, 8], [8, 26], [9, 9]]) {
    assert.equal(clock("SSE", Date.UTC(2027, m, d, 2, 0)).sessionLabel, "weekend", "SSE 2027-" + (m + 1) + "-" + d);
  }
  // 港股 2027＝gov.hk 公众假期：12-28 不是假期（圣诞在周六、节礼日在周日 → 只补 12-27 周一）
  assert.equal(label("HKEX", Date.UTC(2027, 11, 27, 2, 0)), "The first weekday after Christmas Day");
  assert.equal(clock("HKEX", Date.UTC(2027, 11, 28, 2, 0)).status, "open", "2027-12-28 港股应开市");
  assert.equal(label("HKEX", Date.UTC(2027, 1, 8, 2, 0)), "Lunar New Year");
  assert.equal(label("HKEX", Date.UTC(2027, 1, 9, 2, 0)), "Lunar New Year");
  assert.equal(label("HKEX", Date.UTC(2027, 0, 6, 2, 0)), null, "2027-02-06 周六不是表内假期键（周末由星期判定）");
  for (const [m, d, name] of [[2, 26, "Good Friday"], [2, 29, "Easter Monday"], [3, 5, "Ching Ming Festival"], [4, 13, "Buddha's Birthday"], [5, 9, "Tuen Ng Festival"], [6, 1, "HKSAR Establishment Day"], [8, 16, "Day following Mid-Autumn Festival"], [9, 1, "National Day"], [9, 8, "Chung Yeung Festival"]]) {
    assert.equal(label("HKEX", Date.UTC(2027, m, d, 2, 0)), name, "HKEX 2027-" + (m + 1) + "-" + d);
  }
  // 东京 2027＝JPX 休业日历（春分日 3/21 为周日 → 3/22 振替休业）
  for (const [m, d] of [[0, 1], [0, 11], [1, 11], [1, 23], [2, 22], [3, 29], [4, 3], [4, 4], [4, 5], [6, 19], [7, 11], [8, 20], [8, 23], [9, 11], [10, 3], [10, 23], [11, 31]]) {
    assert.equal(clock("TSE", Date.UTC(2027, m, d, 1, 0)).sessionLabel, "holiday", "TSE 2027-" + (m + 1) + "-" + d);
  }
  // 东京时段：9:00–11:30 / 午休 11:30–12:30 / 12:30–15:30（2024-11-05 起收盘延长，午休保留）
  assert.equal(clock("TSE", Date.UTC(2026, 0, 15, 2, 29)).status, "open");       // 11:29 JST
  assert.equal(clock("TSE", Date.UTC(2026, 0, 15, 2, 30)).status, "break");      // 11:30 JST
  assert.equal(clock("TSE", Date.UTC(2026, 0, 15, 3, 29)).status, "break");      // 12:29 JST
  assert.equal(clock("TSE", Date.UTC(2026, 0, 15, 3, 30)).status, "open");       // 12:30 JST
  assert.equal(clock("TSE", Date.UTC(2026, 0, 15, 6, 29)).status, "open");       // 15:29 JST
  assert.equal(clock("TSE", Date.UTC(2026, 0, 15, 6, 30)).status, "closed");     // 15:30 JST
  // 美股 2028＝nyse.com（1/1 周六不补休市）
  assert.equal(clock("US", Date.UTC(2028, 0, 3, 15, 0)).status, "open", "2028-01-03 周一开市");
  for (const [m, d, name] of [[0, 17, "Martin Luther King Jr. Day"], [1, 21, "Washington's Birthday"], [3, 14, "Good Friday"], [4, 29, "Memorial Day"], [5, 19, "Juneteenth"], [6, 4, "Independence Day"], [8, 4, "Labour Day"], [10, 23, "Thanksgiving Day"], [11, 25, "Christmas Day"]]) {
    assert.equal(label("US", Date.UTC(2028, m, d, 16, 0)), name, "US 2028-" + (m + 1) + "-" + d);
  }
  // 覆盖截止日外：状态仍按时段推算供展示，但必须标未验证
  const sse28 = clock("SSE", Date.UTC(2028, 0, 4, 2, 0));                       // 2028-01-04 周二，假日表未覆盖
  assert.equal(sse28.status, "open");
  assert.equal(sse28.verified, false);
  assert.equal(sse28.calendarNote, "holiday-calendar-out-of-range");
  const us29 = clock("US", Date.UTC(2029, 0, 2, 15, 0));                        // 美股覆盖到 2028
  assert.equal(us29.verified, false);
  assert.equal(us29.calendarNote, "holiday-calendar-out-of-range");
  const lastDay = clock("US", Date.UTC(2028, 11, 29, 15, 0));                   // 2028-12-29 仍在覆盖内
  assert.equal(lastDay.verified, true);
  // 边界落在覆盖外：当日已验证但下一边界未验证
  const edge = clock("SSE", Date.UTC(2027, 11, 31, 7, 0));                      // 2027-12-31 15:00 收盘后
  assert.equal(edge.verified, true);
  assert.equal(edge.nextBoundaryVerified, false);
  // 已核实的在线日历源可向后延伸覆盖；非法值忽略；覆写可纠错
  const ext = clock("SSE", Date.UTC(2028, 0, 4, 2, 0), { verifiedThrough: "2028-12-31", holidays: { "2028-01-04": "Make-up test holiday" } });
  assert.equal(ext.verified, true);
  assert.equal(ext.sessionLabel, "holiday");
  assert.equal(clock("SSE", Date.UTC(2028, 0, 4, 2, 0), { verifiedThrough: "tomorrow" }).verified, false);
  assert.equal(clock("SSE", Date.UTC(2028, 0, 4, 2, 0), { verifiedThrough: "2026-01-01" }).verified, false, "覆写只能向后延伸不能收窄");
  // 预警：未验证日历不得用于交易时钟提醒
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule({ id: "r-unv", type: "trading_clock", exchange: "SSE", threshold: 60, direction: "before-open" });
  const T = Date.UTC(2028, 0, 3, 23, 30);                                       // 2028-01-04 07:30 北京，距 09:30 开盘 2h
  const far = core.mktGetTradingClock("SSE", T, { verifiedThrough: "2028-12-31", holidays: {} });
  assert.equal(far.nextBoundaryKind, "open");
  h.engine.evaluateClock({ ...far, verified: false, nextBoundaryVerified: false });
  h.setT(T + 90 * 60e3);                                                        // 距开盘 30min
  const unv = core.mktGetTradingClock("SSE", h.getT(), { verifiedThrough: "2028-12-31", holidays: {} });
  assert.equal(unv.nextBoundaryMs - h.getT(), 30 * 60e3);
  assert.deepEqual(h.engine.evaluateClock({ ...unv, verified: false, nextBoundaryVerified: false }).triggered, [], "未验证日历不猜");
});

test("[CLK-EARLY] 早收盘：美股 13:00、伦敦 12:30、港股半日市 12:00", () => {
  const usOpen = core.mktGetTradingClock("US", Date.UTC(2026, 11, 24, 17, 59));   // 12:59 EST
  assert.equal(usOpen.status, "open");
  assert.equal(usOpen.earlyClose, true);
  const usPost = core.mktGetTradingClock("US", Date.UTC(2026, 11, 24, 18, 0));    // 13:00 收盘
  assert.equal(usPost.status, "post");
  assert.equal(usPost.earlyClose, true);
  assert.equal(core.mktGetTradingClock("US", Date.UTC(2026, 11, 24, 22, 0)).status, "closed");  // 17:00 post 终
  // nyse.com 官方日历：改期观测独立日/圣诞的年份，节前交易日全天交易（不是早收盘）
  const jul26 = core.mktGetTradingClock("US", Date.UTC(2026, 6, 2, 17, 0));     // 2026-07-02 13:00 EDT
  assert.deepEqual([jul26.status, jul26.earlyClose], ["open", false]);
  const jul27 = core.mktGetTradingClock("US", Date.UTC(2027, 6, 2, 14, 0));     // 2027-07-02 10:00 EDT
  assert.deepEqual([jul27.status, jul27.earlyClose], ["open", false]);
  const dec27 = core.mktGetTradingClock("US", Date.UTC(2027, 11, 23, 18, 0));   // 2027-12-23 13:00 EST
  assert.deepEqual([dec27.status, dec27.earlyClose], ["open", false]);
  const tg27 = core.mktGetTradingClock("US", Date.UTC(2027, 10, 26, 18, 0));    // 2027-11-26 13:00 EST 感恩节次日
  assert.deepEqual([tg27.status, tg27.earlyClose], ["post", true]);
  const jul28 = core.mktGetTradingClock("US", Date.UTC(2028, 6, 3, 17, 0));     // 2028-07-03 13:00 EDT
  assert.deepEqual([jul28.status, jul28.earlyClose], ["post", true]);
  const lse = core.mktGetTradingClock("LSE", Date.UTC(2026, 11, 24, 12, 29));
  assert.equal(lse.status, "open");
  assert.equal(lse.earlyClose, true);
  assert.equal(core.mktGetTradingClock("LSE", Date.UTC(2026, 11, 24, 12, 30)).status, "closed");
  const hkAm = core.mktGetTradingClock("HKEX", Date.UTC(2026, 1, 16, 2, 0));      // 2026-02-16 春节前夕 10:00
  assert.equal(hkAm.status, "open");
  assert.equal(hkAm.earlyClose, true);
  const hkPm = core.mktGetTradingClock("HKEX", Date.UTC(2026, 1, 16, 4, 30));     // 12:30 后午市取消
  assert.equal(hkPm.status, "closed");
  assert.equal(hkPm.earlyClose, true);
  assert.equal(core.mktGetTradingClock("SSE", Date.UTC(2026, 5, 10, 2, 0)).earlyClose, false);  // A 股无早收盘
});

test("[CLK-BOUND] nextBoundary：盘前指 open、盘中指 close、隔夜跳到下一交易日 open", () => {
  const pre = core.mktGetTradingClock("US", Date.UTC(2026, 0, 15, 14, 0));   // 09:00 EST
  assert.equal(pre.nextBoundaryKind, "open");
  assert.equal(pre.nextBoundaryMs, Date.UTC(2026, 0, 15, 14, 30));
  const intra = core.mktGetTradingClock("US", Date.UTC(2026, 0, 15, 15, 0)); // 10:00 EST
  assert.equal(intra.nextBoundaryKind, "close");
  assert.equal(intra.nextBoundaryMs, Date.UTC(2026, 0, 15, 21, 0));
  const night = core.mktGetTradingClock("US", Date.UTC(2026, 0, 15, 23, 0)); // 18:00 EST 盘后后
  assert.equal(night.nextBoundaryKind, "open");
  assert.equal(night.nextBoundaryMs, Date.UTC(2026, 0, 16, 14, 30));         // 次日 09:30 EST
  // 周五夜 → 跳过周末到周一；跨假日（2026-01-19 MLK）→ 周二
  const fri = core.mktGetTradingClock("US", Date.UTC(2026, 0, 16, 23, 0));
  assert.equal(fri.nextBoundaryMs, Date.UTC(2026, 0, 20, 14, 30));
});

test("[CLK-MISC] CRYPTO 24×7、OTC/未知诚实 unknown、别名、四地时钟、覆写表", () => {
  const c = core.mktGetTradingClock("CRYPTO", Date.UTC(2026, 5, 13, 3, 0));   // 周日
  assert.deepEqual([c.status, c.sessionLabel, c.verified], ["open", "24x7", true]);
  assert.equal(c.holidayName, null);
  /* 用例侧更正（2026-12-09，主代理）：本例原以 "OTC" 当「未知交易所」样本；V4 把 OTC（现货金银/外汇，
     纽约时间周日 17:00–周五 17:00 交易周）纳入真实交易时钟后它不再是未知样本——换成确实不存在的交易所，
     断言内容不变（未知交易所必须诚实回 unknown），并在 [CLK-OTC] 单独覆盖 OTC 的真实规则。 */
  const otc = core.mktGetTradingClock("MARSX", 0);
  assert.deepEqual(otc, {
    exchange: "MARSX", timezone: "UTC", status: "unknown", sessionLabel: "unknown",
    holidayName: null, earlyClose: false, verified: false, calendarNote: null,
    localDate: null, localTime: null, nextBoundaryMs: null, nextBoundaryKind: null,
    nextBoundaryVerified: false,
  });
  assert.equal(core.mktGetTradingClock("MARSX", 0).status, "unknown");
  assert.equal(core.mktGetTradingClock(null, 0).verified, false);
  assert.equal(core.mktGetTradingClock("otc", 0).exchange, "otc");
  // 别名归一
  assert.equal(core.mktGetTradingClock("NYSE", Date.UTC(2026, 0, 15, 14, 30)).status, "open");
  assert.equal(core.mktGetTradingClock("NASDAQ", Date.UTC(2026, 0, 15, 14, 30)).timezone, "America/New_York");
  const g = core.mktGetGlobalClocks(Date.UTC(2026, 5, 10, 4, 0));
  assert.deepEqual(Object.keys(g), ["SSE", "HKEX", "LSE", "US"]);
  for (const k of Object.keys(g)) {
    assert.equal(g[k].verified, true, k);
    assert.equal(g[k].status !== "unknown", true, k);
  }
  // holidaysOverride：剔除 2026-07-03 独立日 → 当天正常交易
  const overridden = core.mktGetTradingClock("US", Date.UTC(2026, 6, 3, 15, 0), { holidays: { "2026-07-03": null } });
  assert.equal(overridden.status, "open");
  assert.equal(overridden.holidayName, null);
  const added = core.mktGetTradingClock("US", Date.UTC(2026, 11, 23, 15, 0), { holidays: { "2026-12-23": "Snow Day" } });
  assert.equal(added.holidayName, "Snow Day");
});

/* ============ 06-trading-clock：动态日历 TTL ============ */

test("[TTL] 事件临近五段 TTL + 源最小间隔地板 + 已公布复核 + 无事件", () => {
  const now = 1_800_000_000_000;
  const ev = (deltaMs, status) => ({ id: "e1", scheduledAt: now + deltaMs, status: status || "scheduled" });
  assert.equal(core.mktDynamicCalendarTtlMs([ev(7 * 3600e3)], now), 6 * 3600e3);
  assert.equal(core.mktDynamicCalendarTtlMs([ev(2 * 3600e3)], now), 15 * 60e3);
  assert.equal(core.mktDynamicCalendarTtlMs([ev(30 * 60e3)], now), 3 * 60e3);
  assert.equal(core.mktDynamicCalendarTtlMs([ev(5 * 60e3)], now), 30e3);
  assert.equal(core.mktDynamicCalendarTtlMs([ev(5 * 60e3)], now, 120e3), 120e3);   // 源地板抬高
  assert.equal(core.mktDynamicCalendarTtlMs([ev(-3 * 60e3)], now), 30e3);          // 已到点 3min 未公布
  assert.equal(core.mktDynamicCalendarTtlMs([ev(-3 * 60e3)], now, 500e3), 500e3);
  assert.equal(core.mktDynamicCalendarTtlMs([ev(-30 * 60e3)], now), 15 * 60e3);    // 过点 >10min
  assert.equal(core.mktDynamicCalendarTtlMs([ev(0, "released")], now), 30 * 60e3); // 仅已公布 → 复核修订
  assert.equal(core.mktDynamicCalendarTtlMs([ev(3600e3, "revised")], now), 30 * 60e3);
  assert.equal(core.mktDynamicCalendarTtlMs([], now), 6 * 3600e3);
  assert.equal(core.mktDynamicCalendarTtlMs(null, now), 6 * 3600e3);
  assert.equal(core.mktDynamicCalendarTtlMs([{ id: "x" }], now), 6 * 3600e3);      // 无 scheduledAt 不算事件
  // 边界：恰 6h → 15min 档；恰 1h → 3min 档；恰 10min → 地板档
  assert.equal(core.mktDynamicCalendarTtlMs([ev(6 * 3600e3)], now), 15 * 60e3);
  assert.equal(core.mktDynamicCalendarTtlMs([ev(60 * 60e3)], now), 3 * 60e3);
  assert.equal(core.mktDynamicCalendarTtlMs([ev(10 * 60e3)], now), 30e3);
  // 多事件取最近未公布
  assert.equal(core.mktDynamicCalendarTtlMs([ev(7 * 3600e3), ev(4 * 3600e3)], now), 15 * 60e3);
});

/* ============ 07-alerts：预警状态机 ============ */

const QUIET_FREE_T = Date.UTC(2026, 5, 10, 4, 0);      // 北京 12:00（默认静默窗外）
const QUIET_T = Date.UTC(2026, 5, 10, 16, 0);          // 北京 6/11 00:00（静默窗内）

function makeEngine(extraOpts, ruleExtra) {
  let t = QUIET_FREE_T;
  let deliverCalls = [];
  const opts = Object.assign({
    now: () => t,
    deliver: (p) => { deliverCalls.push(p); return true; },
    quietTimezone: "Asia/Shanghai",   // 钉死时区：用例按北京时间书写，不随运行机器时区漂移
  }, extraOpts || {});
  const engine = core.mktCreateAlertEngine(opts);
  return {
    engine,
    setT: (ms) => { t = ms; },
    getT: () => t,
    deliverCalls: () => deliverCalls,
  };
}

const CROSS_RULE = {
  id: "r-up", type: "price_cross_up", instrumentId: "commodity:spot:XAUUSD",
  threshold: 110, oneShot: false, cooldownMs: 60e3,
};

test("[ALERT-OFF] 默认关闭：评估直接跳过、绝不触发", () => {
  const h = makeEngine();
  h.engine.addRule(CROSS_RULE);
  assert.equal(h.engine.isEnabled(), false);
  const r = h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 111, quality: "live" });
  assert.equal(r.enabled, false);
  assert.deepEqual(r.triggered, []);
  assert.equal(h.engine.getHistory().length, 0);
  assert.equal(h.deliverCalls().length, 0);
});

test("[ALERT-ARM] 首个有效样本只建基线 ARMING→ARMED，绝不首样本即触发", () => {
  const h = makeEngine();
  assert.equal(h.engine.setEnabled(true), true);
  assert.ok(h.engine.addRule(CROSS_RULE));
  h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 111, quality: "live" });   // 首样本就穿阈值也不触发
  assert.equal(h.engine.getRules()[0].state, "ARMED");
  assert.deepEqual(h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 105, quality: "live" }).triggered, []);
  assert.equal(h.engine.getRules()[0].state, "ARMED");
  assert.equal(h.deliverCalls().length, 0);
});

test("[ALERT-CROSS] 严格穿越 + 触发转 COOLDOWN + 到期回 ARMED + 等值不重复", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule(CROSS_RULE);
  const q = (p) => ({ instrumentId: "commodity:spot:XAUUSD", price: p, quality: "live" });
  h.engine.evaluateQuote(q(100));           // 布防
  assert.deepEqual(h.engine.evaluateQuote(q(109.99)).triggered, []);
  const keys = h.engine.evaluateQuote(q(110)).triggered;   // prev 109.99 < 110 && now >= 110
  assert.equal(keys.length, 1);
  assert.match(keys[0], /^r-up:1:0$/);
  assert.equal(h.deliverCalls().length, 1);
  assert.equal(h.engine.getRules()[0].state, "COOLDOWN");
  assert.equal(h.engine.getRules()[0].episode, 1);
  h.setT(QUIET_FREE_T + 30e3);
  assert.deepEqual(h.engine.evaluateQuote(q(120)).triggered, []);   // 冷却内不触发（只更新基线）
  h.setT(QUIET_FREE_T + 61e3);
  assert.deepEqual(h.engine.evaluateQuote(q(110)).triggered, []);   // 惰性到期回 ARMED；prev=120 等值不再触发
  assert.equal(h.engine.getRules()[0].state, "ARMED");
  assert.deepEqual(h.engine.evaluateQuote(q(105)).triggered, []);   // 回落到阈值下方
  const keys2 = h.engine.evaluateQuote(q(110)).triggered;           // prev 105 < 110 → 新 episode
  assert.equal(keys2.length, 1);
  assert.match(keys2[0], /^r-up:1:1$/);
});

test("[ALERT-CROSS-EDGE] 穿越的边界：上一价恰好停在阈值上不算「从下方穿越」（在阈值上反复报价不得反复触发）；向下同理", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule(CROSS_RULE);
  const q = (p) => ({ instrumentId: "commodity:spot:XAUUSD", price: p, quality: "live" });
  h.engine.evaluateQuote(q(110));                        // 布防：首个样本就停在阈值上
  assert.equal(h.engine.getRules()[0].state, "ARMED");
  assert.deepEqual(h.engine.evaluateQuote(q(110.5)).triggered, [], "上一价＝阈值（并未处在阈值下方）→ 不算穿越");
  assert.deepEqual(h.engine.evaluateQuote(q(110)).triggered, [], "阈值上原地：不算穿越");
  assert.equal(h.engine.getRules()[0].state, "ARMED");
  assert.equal(h.deliverCalls().length, 0, "阈值上逗留不投递");
  assert.deepEqual(h.engine.evaluateQuote(q(109.9)).triggered, []);   // 回到阈值下方
  assert.equal(h.engine.evaluateQuote(q(110)).triggered.length, 1, "109.9 < 110 → 真穿越");
  // 向下：上一价＝阈值时并未处在阈值上方，不算下穿
  const h2 = makeEngine();
  h2.engine.setEnabled(true);
  h2.engine.addRule({ id: "r-dn", type: "price_cross_down", instrumentId: "commodity:spot:XAUUSD", threshold: 100, oneShot: false, cooldownMs: 60e3 });
  h2.engine.evaluateQuote(q(100));                       // 布防
  assert.deepEqual(h2.engine.evaluateQuote(q(99.5)).triggered, [], "上一价＝阈值（并未处在阈值上方）→ 不算下穿");
  assert.equal(h2.deliverCalls().length, 0);
  assert.deepEqual(h2.engine.evaluateQuote(q(101)).triggered, []);   // 回到阈值上方
  assert.equal(h2.engine.evaluateQuote(q(99.5)).triggered.length, 1, "101 > 100 → 真下穿");
});

test("[ALERT-BREAK] 换源/单位/复权变化断段重置清基线，绝不跨源比较（切换样本即新段基线）", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule(CROSS_RULE);
  const q = (p, source, unit, adjustment) => ({
    instrumentId: "commodity:spot:XAUUSD", price: p, quality: "live", source, unit, adjustment,
  });
  h.engine.evaluateQuote(q(100, "sina", "USD/oz"));
  const r = h.engine.evaluateQuote(q(111, "tencent", "USD/oz"));   // 换源：绝不跨源比较 → 不触发
  assert.deepEqual(r.triggered, []);
  assert.equal(h.engine.getRules()[0].state, "ARMED");             // 切换样本即新段基线（ARMING→ARMED）
  assert.deepEqual(h.engine.evaluateQuote(q(100, "tencent", "USD/oz")).triggered, []);
  assert.equal(h.engine.evaluateQuote(q(111, "tencent", "USD/oz")).triggered.length, 1);   // 新段第二次样本触发
  // 单位变化同样断段
  h.engine.evaluateQuote(q(100, "tencent", "USD/oz"));
  assert.deepEqual(h.engine.evaluateQuote(q(111, "tencent", "USD")).triggered, []);   // 单位变了
  assert.equal(h.engine.getRules()[0].state, "ARMED");
  // 复权变化
  assert.deepEqual(h.engine.evaluateQuote(q(100, "tencent", "USD", "qfq")).triggered, []);
  assert.deepEqual(h.engine.evaluateQuote(q(111, "tencent", "USD", "qfq")).triggered.length, 1);
});

test("[ALERT-DIRTY] invalid/stale/delayed 样本一律退回 ARMING，绝不触发、绝不补发", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule(CROSS_RULE);
  const q = (p, quality = "live") => ({ instrumentId: "commodity:spot:XAUUSD", price: p, quality });
  h.engine.evaluateQuote(q(100));
  assert.deepEqual(h.engine.evaluateQuote(q(111, "stale")).triggered, []);
  assert.equal(h.engine.getRules()[0].state, "ARMING");
  assert.deepEqual(h.engine.evaluateQuote(q(111, "delayed")).triggered, []);
  assert.equal(h.engine.getRules()[0].state, "ARMING");
  assert.deepEqual(h.engine.evaluateQuote(q(NaN)).triggered, []);     // 非有限价 → invalid
  assert.equal(h.engine.getRules()[0].state, "ARMING");
  assert.deepEqual(h.engine.evaluateQuote(q(111, "unknown")).triggered, []);   // 新鲜度未知：不可评估
  assert.equal(h.engine.getRules()[0].state, "ARMING");
  const bare = q(111);
  delete bare.quality;
  assert.deepEqual(h.engine.evaluateQuote(bare).triggered, []);   // 缺质量位同样不可评估（fail-closed）
  assert.equal(h.engine.getRules()[0].state, "ARMING");
  // 断网恢复后重新布防，两次样本后才可触发
  h.engine.evaluateQuote(q(100));
  h.engine.evaluateQuote(q(105));
  assert.equal(h.engine.evaluateQuote(q(111)).triggered.length, 1);
});

test("[ALERT-MKT] requireMarketOpen：非 open 一律退回 ARMING", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule(Object.assign({}, CROSS_RULE, { id: "r-mkt", requireMarketOpen: true }));
  h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 100, marketStatus: "open", quality: "live" });
  assert.deepEqual(h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 111, marketStatus: "closed", quality: "live" }).triggered, []);
  assert.equal(h.engine.getRules()[0].state, "ARMING");
  h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 100, marketStatus: "open", quality: "live" });
  assert.equal(h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 111, marketStatus: "open", quality: "live" }).triggered.length, 1);
  // 只认 open：盘前 / 未知 / 缺状态 / 午休都退回 ARMING（不限于「休市」一种）
  const h2 = makeEngine();
  h2.engine.setEnabled(true);
  h2.engine.addRule(Object.assign({}, CROSS_RULE, { id: "r-mkt2", requireMarketOpen: true }));
  for (const st of ["pre", "unknown", undefined, "break"]) {
    h2.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 100, marketStatus: "open", quality: "live" });
    assert.equal(h2.engine.getRules()[0].state, "ARMED", String(st));
    assert.deepEqual(h2.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 111, marketStatus: st, quality: "live" }).triggered, [], String(st));
    assert.equal(h2.engine.getRules()[0].state, "ARMING", String(st));
  }
});

test("[ALERT-GEN] 代际变更全量退回 ARMING；onNetworkReset 同效", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule(CROSS_RULE);
  h.engine.addRule(Object.assign({}, CROSS_RULE, { id: "r-dn", type: "price_cross_down", threshold: 50 }));
  h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 100, generation: "g1", quality: "live" });
  assert.equal(h.engine.getRules().every((r) => r.state === "ARMED"), true);
  assert.deepEqual(h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 111, generation: "g2", quality: "live" }).triggered, []);
  assert.equal(h.engine.getRules().every((r) => r.state === "ARMED"), true);   // 代际断段后本样本即新基线
  assert.equal(h.engine.snapshot().generation, "g2");
  h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 100, generation: "g2", quality: "live" });
  h.engine.onNetworkReset();
  assert.equal(h.engine.getRules().every((r) => r.state === "ARMING"), true);
  assert.deepEqual(h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 111, generation: "g2", quality: "live" }).triggered, []);
});

test("[ALERT-ONESHOT] 一次性规则触发后 DISABLED 且不再评估", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule(Object.assign({}, CROSS_RULE, { id: "r-once", oneShot: true }));
  h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 100, quality: "live" });
  assert.equal(h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 111, quality: "live" }).triggered.length, 1);
  const r = h.engine.getRules()[0];
  assert.equal(r.enabled, false);
  assert.equal(r.state, "DISABLED");
  assert.deepEqual(h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 100, quality: "live" }).triggered, []);
  assert.deepEqual(h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 200, quality: "live" }).triggered, []);
});

test("[ALERT-PCT] pct_change：方向与绝对值口径、触发后重定基准", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule({ id: "r-pct", type: "pct_change", instrumentId: "x", threshold: 5, direction: "up" });
  const q = (p) => ({ instrumentId: "x", price: p, quality: "live" });
  h.engine.evaluateQuote(q(100));
  assert.deepEqual(h.engine.evaluateQuote(q(104)).triggered, []);
  assert.equal(h.engine.evaluateQuote(q(106)).triggered.length, 1);   // +6%
  // 触发后基准重定到 106：回落不触发涨口径
  assert.deepEqual(h.engine.evaluateQuote(q(100)).triggered, []);
  const h2 = makeEngine();
  h2.engine.setEnabled(true);
  h2.engine.addRule({ id: "r-pctd", type: "pct_change", instrumentId: "x", threshold: 5, direction: "down" });
  h2.engine.evaluateQuote(q(100));
  assert.deepEqual(h2.engine.evaluateQuote(q(96)).triggered, []);
  assert.equal(h2.engine.evaluateQuote(q(94)).triggered.length, 1);
  const h3 = makeEngine();
  h3.engine.setEnabled(true);
  h3.engine.addRule({ id: "r-pcta", type: "pct_change", instrumentId: "x", threshold: 5 });
  h3.engine.evaluateQuote(q(100));
  assert.deepEqual(h3.engine.evaluateQuote(q(104)).triggered, []);
  assert.equal(h3.engine.evaluateQuote(q(94)).triggered.length, 1);   // 双向 -6%
});

test("[ALERT-VOL] short_volatility：满窗才判定，剧烈波动触发、平稳不触发", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule({ id: "r-vol", type: "short_volatility", instrumentId: "x", threshold: 2, windowSamples: 5 });
  const q = (p) => ({ instrumentId: "x", price: p, quality: "live" });
  for (const p of [100, 110, 95, 115]) assert.deepEqual(h.engine.evaluateQuote(q(p)).triggered, []);
  assert.equal(h.engine.evaluateQuote(q(90)).triggered.length, 1);    // 第 5 个样本满窗
  const h2 = makeEngine();
  h2.engine.setEnabled(true);
  h2.engine.addRule({ id: "r-vol2", type: "short_volatility", instrumentId: "x", threshold: 2, windowSamples: 5 });
  for (const p of [100, 100.1, 100.2, 100.15, 100.05]) {
    assert.deepEqual(h2.engine.evaluateQuote(q(p)).triggered, []);
  }
});

test("[ALERT-HL] period_high_low：满窗后才判（与短期波动同口径），突破窗口高/低点触发", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule({ id: "r-hl", type: "period_high_low", instrumentId: "x", threshold: null, direction: "up", windowSamples: 4 });
  const q = (p) => ({ instrumentId: "x", price: p, quality: "live" });
  h.engine.evaluateQuote(q(100));
  assert.deepEqual(h.engine.evaluateQuote(q(101)).triggered, []);
  assert.deepEqual(h.engine.evaluateQuote(q(150)).triggered, []);      // 窗口未满：再高的价也不算「阶段新高」
  assert.equal(h.engine.evaluateQuote(q(160)).triggered.length, 1);    // 第 4 个样本窗口刚满：> 先验窗最高 150
  assert.deepEqual(h.engine.evaluateQuote(q(170)).triggered, []);      // 冷却
  const h2 = makeEngine();
  h2.engine.setEnabled(true);
  h2.engine.addRule({ id: "r-hl2", type: "period_high_low", instrumentId: "x", direction: "down", windowSamples: 3 });
  h2.engine.evaluateQuote(q(100));
  h2.engine.evaluateQuote(q(99));
  assert.equal(h2.engine.evaluateQuote(q(98)).triggered.length, 1);    // 第 3 个样本窗口刚满：< 先验窗最低 99
  // 等于窗口高点不算突破（严格大于 / 小于）
  const h3 = makeEngine();
  h3.engine.setEnabled(true);
  h3.engine.addRule({ id: "r-hl3", type: "period_high_low", instrumentId: "x", direction: "up", windowSamples: 3 });
  h3.engine.evaluateQuote(q(100));
  h3.engine.evaluateQuote(q(99));
  assert.deepEqual(h3.engine.evaluateQuote(q(100)).triggered, []);     // 第 3 个样本窗口刚满：100 不高于先验窗最高 100
  assert.equal(h3.engine.evaluateQuote(q(100.5)).triggered.length, 1); // 窗口滑动后严格高于才触发
});

test("[ALERT-CAL] calendar_before：首评只布防、临窗触发、已公布跳过", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule({ id: "r-cal", type: "calendar_before", eventId: "e1", threshold: 30 });
  const schedAt = QUIET_FREE_T + 20 * 60e3;
  const events = [{ id: "e1", scheduledAt: schedAt, status: "scheduled" }];
  assert.deepEqual(h.engine.evaluateCalendar(events).triggered, []);   // 首评布防
  assert.equal(h.engine.getRules()[0].state, "ARMED");
  assert.equal(h.engine.evaluateCalendar(events).triggered.length, 1); // 距事件 20min ≤ 30min
  assert.equal(h.engine.getRules()[0].state, "COOLDOWN");
  assert.deepEqual(h.engine.evaluateCalendar(events).triggered, []);   // 冷却 + 同事件键去重
  // 已公布不再提醒
  const h2 = makeEngine();
  h2.engine.setEnabled(true);
  h2.engine.addRule({ id: "r-cal2", type: "calendar_before", eventId: "e2", threshold: 30 });
  h2.engine.evaluateCalendar([{ id: "e2", scheduledAt: QUIET_FREE_T, status: "scheduled" }]);
  h2.engine.evaluateCalendar([{ id: "e2", scheduledAt: QUIET_FREE_T, status: "released" }]);
  assert.deepEqual(h2.engine.evaluateCalendar([{ id: "e2", scheduledAt: QUIET_FREE_T, status: "released" }]).triggered, []);
  // 窗口外（>lead）不触发
  const h3 = makeEngine();
  h3.engine.setEnabled(true);
  h3.engine.addRule({ id: "r-cal3", type: "calendar_before", eventId: "e3", threshold: 10 });
  const far = [{ id: "e3", scheduledAt: QUIET_FREE_T + 60 * 60e3, status: "scheduled" }];
  h3.engine.evaluateCalendar(far);
  assert.deepEqual(h3.engine.evaluateCalendar(far).triggered, []);
});

test("[ALERT-CLK] trading_clock：开盘前 N 分钟提醒、方向不匹配不触发", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule({ id: "r-clk", type: "trading_clock", exchange: "US", threshold: 30, direction: "before-open" });
  const T_OPEN = Date.UTC(2026, 0, 15, 14, 5);                     // 09:05 EST，09:30 开盘
  const snap = () => { h.setT(T_OPEN); return core.mktGetTradingClock("US", T_OPEN); };   // 快照与引擎同刻（真实运行即如此）
  assert.deepEqual(h.engine.evaluateClock(snap()).triggered, []);   // 首评布防
  const keys = h.engine.evaluateClock(snap()).triggered;
  assert.equal(keys.length, 1);                                     // 距开盘 25min ≤ 30min
  assert.match(keys[0], /^r-clk:1:2026-01-15@open@/);
  const h2 = makeEngine();
  h2.engine.setEnabled(true);
  h2.engine.addRule({ id: "r-clk2", type: "trading_clock", exchange: "US", threshold: 5, direction: "before-open" });
  const snap2 = () => { h2.setT(T_OPEN); return core.mktGetTradingClock("US", T_OPEN); };
  h2.engine.evaluateClock(snap2());
  assert.deepEqual(h2.engine.evaluateClock(snap2()).triggered, []);  // 25min > 5min 窗外
  const h3 = makeEngine();
  h3.engine.setEnabled(true);
  h3.engine.addRule({ id: "r-clk3", type: "trading_clock", exchange: "US", threshold: 30, direction: "before-close" });
  const snap3 = () => { h3.setT(T_OPEN); return core.mktGetTradingClock("US", T_OPEN); };
  h3.engine.evaluateClock(snap3());
  assert.deepEqual(h3.engine.evaluateClock(snap3()).triggered, []);  // 边界是 open，规则要 close
  const T_CLOSE = Date.UTC(2026, 0, 15, 20, 45);                    // 15:45 EST
  const closeSnap = () => { h3.setT(T_CLOSE); return core.mktGetTradingClock("US", T_CLOSE); };
  const fired = h3.engine.evaluateClock(closeSnap());               // 规则已在开盘评估中 ARMED；距收盘 15min ≤ 30min
  assert.equal(fired.triggered.length, 1);
  assert.match(fired.triggered[0], /^r-clk3:1:2026-01-15@close@/);
  assert.deepEqual(h3.engine.evaluateClock(closeSnap()).triggered, []);   // 同一边界冷却内不重复
});

test("[ALERT-QUIET] 静默窗（跨午夜 23:00–06:00 北京时间）：只记历史不投递、默认不补发", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule(CROSS_RULE);
  const q = (p, ts) => { h.setT(ts); return { instrumentId: "commodity:spot:XAUUSD", price: p, quality: "live" }; };
  h.engine.evaluateQuote(q(100, QUIET_FREE_T));       // 北京 12:00 布防
  // 进入静默窗（北京 23:00–06:00 = UTC 15:00–22:00）
  const r = h.engine.evaluateQuote(q(111, QUIET_T));
  assert.equal(r.triggered.length, 1);
  assert.equal(h.deliverCalls().length, 0);           // 不投递
  const hist = h.engine.getHistory();
  assert.equal(hist.length, 1);
  assert.equal(hist[0].status, "suppressed");
  assert.equal(hist[0].suppressedReason, "quiet-hours");
  assert.equal(h.engine.getRules()[0].state, "COOLDOWN");   // 状态照常推进，不补发
  // 静默边界：北京 05:59 静默、06:00 放行
  const h2 = makeEngine();
  h2.engine.setEnabled(true);
  h2.engine.addRule({ id: "r-q2", type: "price_cross_up", instrumentId: "x", threshold: 10 });
  const q2 = (p, ts) => { h2.setT(ts); return { instrumentId: "x", price: p, quality: "live" }; };
  h2.engine.evaluateQuote(q2(5, Date.UTC(2026, 5, 10, 21, 59)));   // 北京 05:59
  assert.equal(h2.engine.evaluateQuote(q2(11, Date.UTC(2026, 5, 10, 21, 59))).triggered.length, 1);
  assert.equal(h2.deliverCalls().length, 0);
  h2.engine.addRule({ id: "r-q3", type: "price_cross_down", instrumentId: "y", threshold: 20, cooldownMs: 0 });
  const q3 = (p, ts) => { h2.setT(ts); return { instrumentId: "y", price: p, quality: "live" }; };
  h2.engine.evaluateQuote(q3(30, Date.UTC(2026, 5, 10, 22, 0)));   // 北京 06:00 放行
  assert.equal(h2.engine.evaluateQuote(q3(19, Date.UTC(2026, 5, 10, 22, 0))).triggered.length, 1);
  assert.equal(h2.deliverCalls().length, 1);
  // 非法 HH:mm 拒绝且保留旧窗
  assert.equal(h.engine.setQuietHours("25:00", "07:00"), false);
  assert.equal(h.engine.snapshot().quietStart, "23:00");
});

test("[ALERT-QUIET-TZ] 非法时区回退 UTC（不得静默关掉静默窗）；缺省取设备时区", () => {
  const h = makeEngine({ quietTimezone: "Mars/Olympus_Mons", now: QUIET_T });
  h.engine.setEnabled(true);
  h.engine.addRule(CROSS_RULE);
  const q = (p) => ({ instrumentId: "commodity:spot:XAUUSD", price: p, quality: "live" });
  h.engine.evaluateQuote(q(100));                      // 首样本布防
  const r = h.engine.evaluateQuote(q(111));
  assert.equal(r.triggered.length, 1);
  assert.equal(h.engine.snapshot().quietTimezone, "UTC");
  // QUIET_T = 北京 00:00 = UTC 16:00 → 按 UTC 不在 23:00–06:00 窗内 → 正常投递
  assert.equal(h.deliverCalls().length, 1, "回退 UTC 后静默判断必须照常生效而非整体失效");
  const h2 = makeEngine({ now: Date.UTC(2026, 5, 10, 23, 30) });   // UTC 23:30
  assert.notEqual(h2.engine.snapshot().quietTimezone, "", "缺省必须解析出可用时区");
  const devTz = h2.engine.snapshot().quietTimezone;
  assert.doesNotThrow(() => new Intl.DateTimeFormat("en-US", { timeZone: devTz }).format(0), "缺省时区必须被 Intl 接受");
  assert.equal(devTz, Intl.DateTimeFormat().resolvedOptions().timeZone, "缺省时区必须是设备时区");
});

test("[ALERT-RATE] 全局 5/min 限速：滚动 60s 窗口，超限记 rate-limited", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  for (let i = 0; i < 6; i++) {
    h.engine.addRule({ id: "rr" + i, type: "price_cross_up", instrumentId: "i" + i, threshold: 10, cooldownMs: 0 });
    h.engine.evaluateQuote({ instrumentId: "i" + i, price: 5, quality: "live" });
  }
  for (let i = 0; i < 6; i++) {
    h.engine.evaluateQuote({ instrumentId: "i" + i, price: 11, quality: "live" });   // 同一时刻连发 6 条
  }
  assert.equal(h.deliverCalls().length, 5);
  const hist = h.engine.getHistory();
  const notified = hist.filter((e) => e.status === "notified");
  const limited = hist.filter((e) => e.status === "suppressed" && e.suppressedReason === "rate-limited");
  assert.equal(notified.length, 5);
  assert.equal(limited.length, 1);
  // 61s 后窗口滚动，恢复投递
  h.setT(QUIET_FREE_T + 61e3);
  h.engine.addRule({ id: "rr-late", type: "price_cross_up", instrumentId: "late", threshold: 10 });
  h.engine.evaluateQuote({ instrumentId: "late", price: 5, quality: "live" });
  assert.equal(h.engine.evaluateQuote({ instrumentId: "late", price: 11, quality: "live" }).triggered.length, 1);
  assert.equal(h.deliverCalls().length, 6);
});

test("[ALERT-RETRY] deliver 失败有界重试（首投+2 重试）+ 成功后同键不重复投递", async () => {
  let calls = 0;
  let t = QUIET_FREE_T;
  const engine = core.mktCreateAlertEngine({
    now: () => t,
    deliver: () => {
      calls++;
      return calls >= 3;   // 前两次失败，第三次成功
    },
  });
  engine.setEnabled(true);
  engine.addRule(Object.assign({}, CROSS_RULE, { id: "r-retry" }));
  engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 100, quality: "live" });
  engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 111, quality: "live" });
  assert.equal(calls, 3);
  const notified = engine.getHistory().filter((e) => e.status === "notified");
  assert.equal(notified.length, 1);   // 同一去重键只成功投递一次
  const alwaysFail = core.mktCreateAlertEngine({ now: () => QUIET_FREE_T, deliver: () => false });
  alwaysFail.setEnabled(true);
  alwaysFail.addRule(Object.assign({}, CROSS_RULE, { id: "r-fail" }));
  alwaysFail.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 100, quality: "live" });
  alwaysFail.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 111, quality: "live" });
  const failed = alwaysFail.getHistory().filter((e) => e.status === "failed");
  assert.equal(failed.length, 1);
  // 异步 deliver（Promise reject → 重试 → resolve）
  let asyncCalls = 0;
  const asyncEngine = core.mktCreateAlertEngine({
    now: () => QUIET_FREE_T,
    deliver: () => {
      asyncCalls++;
      return asyncCalls >= 2 ? Promise.resolve(true) : Promise.reject(new Error("down"));
    },
  });
  asyncEngine.setEnabled(true);
  asyncEngine.addRule(Object.assign({}, CROSS_RULE, { id: "r-async" }));
  asyncEngine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 100, quality: "live" });
  asyncEngine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 111, quality: "live" });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(asyncCalls, 2);
  assert.equal(asyncEngine.getHistory().filter((e) => e.status === "notified").length, 1);
});

test("[ALERT-HIST] 历史环形裁剪 + 默认不持久化价格（allowPricePersist 例外）", () => {
  const h = makeEngine({ maxHistory: 3 });
  h.engine.setEnabled(true);
  h.engine.addRule(CROSS_RULE);
  h.engine.addRule({ id: "r-price", type: "price_cross_up", instrumentId: "p", threshold: 1, allowPricePersist: true });
  h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 100, quality: "live" });
  h.engine.evaluateQuote({ instrumentId: "commodity:spot:XAUUSD", price: 111, quality: "live" });   // 触发1
  h.engine.addRule({ id: "tmp", type: "price_cross_up", instrumentId: "tmp-i", threshold: 0 });
  assert.deepEqual(h.engine.evaluateQuote({ instrumentId: "p", price: 0.5, quality: "live" }).triggered, []);
  assert.deepEqual(h.engine.evaluateQuote({ instrumentId: "p", price: 2, quality: "live" }).triggered.length, 1);   // 触发2（带价）
  h.engine.evaluateQuote({ instrumentId: "tmp-i", price: -1, quality: "live" });
  h.engine.evaluateQuote({ instrumentId: "tmp-i", price: 2, quality: "live" });                     // 触发3
  const hist = h.engine.getHistory();
  assert.equal(hist.length, 3);       // 环形裁剪到 maxHistory
  const withPrice = hist.filter((e) => e.price != null);
  assert.equal(withPrice.length, 1);  // 只有 allowPricePersist 规则持久化价格
  assert.equal(withPrice[0].ruleId, "r-price");
  // snapshot 不含任何行情价格
  const snap = h.engine.snapshot();
  assert.equal(JSON.stringify(snap).indexOf("basePrice") < 0, true);
  assert.equal(JSON.stringify(snap).indexOf("lastPrice") < 0, true);
  assert.equal(snap.rules.every((r) => r.price === undefined), true);
});

test("[ALERT-MGMT] 规则管理：上限、去重、替换、开关、删除、快照", () => {
  const h = makeEngine({ maxRules: 2 });
  h.engine.setEnabled(true);
  assert.equal(h.engine.addRule({ id: "a", type: "price_cross_up", threshold: 1 }), true);
  assert.equal(h.engine.addRule({ id: "b", type: "price_cross_down", threshold: 1 }), true);
  assert.equal(h.engine.addRule({ id: "c", type: "pct_change", threshold: 1 }), false);   // 超 maxRules
  assert.equal(h.engine.addRule({ id: "a", type: "price_cross_up", threshold: 2 }), false); // 重复 id
  assert.equal(h.engine.setRules([{ id: "x", type: "pct_change", threshold: 3, instrumentId: "x0" }, { id: "x", type: "pct_change", threshold: 4 }, { id: "y", type: "pct_change", threshold: 5 }]), 2);
  assert.deepEqual(h.engine.getRules().map((r) => r.id), ["x", "y"]);
  assert.deepEqual(h.engine.getRules().map((r) => r.threshold), [3, 5]);
  assert.equal(h.engine.toggleRule("x"), true);
  assert.equal(h.engine.getRules()[0].enabled, false);
  assert.equal(h.engine.getRules()[0].state, "DISABLED");
  assert.equal(h.engine.toggleRule("x", true), true);
  assert.equal(h.engine.getRules()[0].state, "ARMING");
  assert.equal(h.engine.removeRule("y"), true);
  assert.equal(h.engine.removeRule("y"), false);
  assert.equal(h.engine.setRules("x"), 0);   // 非数组拒绝
  assert.equal(h.engine.addRule({ id: "bad", type: "unknown_type", threshold: 1 }), false);
  assert.equal(h.engine.addRule({ type: "price_cross_up", threshold: 1 }), false);   // 缺 id
  assert.equal(h.engine.addRule({ id: "nothr", type: "price_cross_up" }), false);    // 缺 threshold
  const snap = h.engine.snapshot();
  assert.equal(snap.enabled, true);
  assert.equal(snap.rules.length, 1);
  assert.equal(snap.quietStart, "23:00");
  assert.equal(snap.quietEnd, "06:00");
  assert.equal(snap.maxRules, 2);
  assert.ok(snap.maxNotifyPerMin === 5 && snap.defaultCooldownMs === 15 * 60e3 && snap.maxHistory === 200);
  // 重新启用：基线作废重布防
  h.engine.evaluateQuote({ instrumentId: "x0", price: 100, quality: "live" });
  assert.equal(h.engine.getRules()[0].state, "ARMED");
  h.engine.setEnabled(false);
  h.engine.setEnabled(true);
  assert.equal(h.engine.getRules()[0].state, "ARMING");
});

test("[ALERT-QUALITY-UNKNOWN] 质量位缺失或 unknown 的样本一律不可评估（退回 ARMING），只有 live 才建基线/判定", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule(CROSS_RULE);
  const s = (extra) => Object.assign({ instrumentId: "commodity:spot:XAUUSD", price: 111 }, extra);
  assert.deepEqual(h.engine.evaluateQuote(s({})).triggered, []);                   // 缺质量位
  assert.equal(h.engine.getRules()[0].state, "ARMING");
  assert.deepEqual(h.engine.evaluateQuote(s({ quality: "unknown" })).triggered, []);
  assert.equal(h.engine.getRules()[0].state, "ARMING");
  assert.deepEqual(h.engine.evaluateQuote(s({ freshness: "unknown" })).triggered, []);
  assert.equal(h.engine.getRules()[0].state, "ARMING");
  assert.deepEqual(h.engine.evaluateQuote(s({ price: 105, quality: "live" })).triggered, []);  // 首个 live 样本只建基线
  assert.equal(h.engine.getRules()[0].state, "ARMED");
  assert.equal(h.engine.evaluateQuote(s({ price: 111, freshness: "live" })).triggered.length, 1);   // freshness 字段同样认
  // live 基线后被 unknown 打断：重新布防，绝不拿 unknown 样本当 prev 去比
  const h2 = makeEngine();
  h2.engine.setEnabled(true);
  h2.engine.addRule(CROSS_RULE);
  h2.engine.evaluateQuote(s({ price: 100, quality: "live" }));
  assert.deepEqual(h2.engine.evaluateQuote(s({ price: 120, quality: "unknown" })).triggered, []);   // 120 本应上穿 110
  assert.equal(h2.engine.getRules()[0].state, "ARMING");
  assert.deepEqual(h2.engine.evaluateQuote(s({ price: 111, quality: "live" })).triggered, []);      // 新段首样本只建基线
  assert.equal(h2.engine.getRules()[0].state, "ARMED");
});

test("[ALERT-VOL-SLIDE] short_volatility：窗口开始滑动后照常判定（回归：滑动后取到越界下标得 NaN，规则静默失效）", () => {
  // 窗口 3：第 3 个样本刚满窗，收益 10% 与 -18.18% 的总体标准差 ≈ 14.09；
  // 第 4 个样本窗口已滑动，收益 -18.18% 与 0%，标准差 ≈ 9.09
  const run = (thr) => {
    const h = makeEngine();
    h.engine.setEnabled(true);
    h.engine.addRule({ id: "v", type: "short_volatility", instrumentId: "x", threshold: thr, windowSamples: 3, cooldownMs: 0 });
    const q = (p) => ({ instrumentId: "x", price: p, quality: "live" });
    h.engine.evaluateQuote(q(100));
    h.engine.evaluateQuote(q(110));
    const full = h.engine.evaluateQuote(q(90)).triggered;
    const slid = h.engine.evaluateQuote(q(90)).triggered;
    return { full, slid };
  };
  assert.equal(run(14).full.length, 1);
  assert.deepEqual(run(14.2).full, []);                                // 口径锁定：总体标准差（÷n）
  assert.equal(run(9).slid.length, 1);                                 // 滑动后：≈ 9.09
  assert.deepEqual(run(9.2).slid, []);
  assert.deepEqual(run(14).slid, []);                                  // 9.09 < 14
  // 满窗后持续剧烈波动：每次都照常触发
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule({ id: "r-vs", type: "short_volatility", instrumentId: "x", threshold: 2, windowSamples: 5, cooldownMs: 0 });
  const q = (p) => ({ instrumentId: "x", price: p, quality: "live" });
  for (const p of [100, 110, 95, 115]) assert.deepEqual(h.engine.evaluateQuote(q(p)).triggered, []);
  assert.equal(h.engine.evaluateQuote(q(90)).triggered.length, 1);     // 第 5 个样本刚满窗
  assert.equal(h.engine.evaluateQuote(q(130)).triggered.length, 1);    // 第 6 个样本：窗口已滑动，仍须判定
  assert.equal(h.engine.evaluateQuote(q(80)).triggered.length, 1);
  // 滑动后的平稳序列不触发
  const h2 = makeEngine();
  h2.engine.setEnabled(true);
  h2.engine.addRule({ id: "r-vs2", type: "short_volatility", instrumentId: "x", threshold: 2, windowSamples: 5, cooldownMs: 0 });
  for (const p of [100, 100.1, 100.2, 100.15, 100.05, 100.1, 100.08, 100.12]) {
    assert.deepEqual(h2.engine.evaluateQuote(q(p)).triggered, []);
  }
});

test("[ALERT-CAL-RESCHED] 日历事件改期（时点未到但被标 revised）按新时点提醒；已过时点的 released/revised 不再提醒", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule({ id: "r-rs", type: "calendar_before", eventId: "e9", threshold: 30 });
  h.engine.evaluateCalendar([{ id: "e9", scheduledAt: QUIET_FREE_T + 20 * 60e3, status: "scheduled" }]);   // 首评布防
  // 改期到 40 分钟后：超出 30 分钟提前量 → 不触发
  const movedAt = QUIET_FREE_T + 40 * 60e3;
  const moved = [{ id: "e9", scheduledAt: movedAt, status: "revised" }];
  assert.deepEqual(h.engine.evaluateCalendar(moved).triggered, []);
  // 进入新时点的提前量 → 按新时点触发，去重键含新时点
  h.setT(QUIET_FREE_T + 12 * 60e3);
  const keys = h.engine.evaluateCalendar(moved).triggered;
  assert.equal(keys.length, 1);
  assert.equal(keys[0], "r-rs:1:e9@" + movedAt);
  // 已公布且时点已过：不再提醒
  h.setT(QUIET_FREE_T + 60 * 60e3);
  assert.deepEqual(h.engine.evaluateCalendar([{ id: "e9", scheduledAt: movedAt, status: "released" }]).triggered, []);
});

test("[ALERT-CLK-NOEX] 交易时钟快照缺交易所字段时不评估（不把别处的边界当成目标交易所）", () => {
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule({ id: "r-nx", type: "trading_clock", exchange: "US", threshold: 30, direction: "before-open" });
  const T_OPEN = Date.UTC(2026, 0, 15, 14, 5);
  h.setT(T_OPEN);
  const full = core.mktGetTradingClock("US", T_OPEN);
  const bare = Object.assign({}, full);
  delete bare.exchange;
  assert.deepEqual(h.engine.evaluateClock(bare).triggered, []);      // 首评
  assert.deepEqual(h.engine.evaluateClock(bare).triggered, []);      // 缺交易所：临窗也不触发
  assert.equal(h.engine.getRules()[0].state, "ARMING");
  assert.deepEqual(h.engine.evaluateClock(full).triggered, []);      // 同刻带交易所：先布防
  assert.equal(h.engine.evaluateClock(full).triggered.length, 1);    // 再评才触发
  // 规则自己没写交易所：无从评估，不把任何快照当成目标
  const h2 = makeEngine();
  h2.engine.setEnabled(true);
  h2.engine.addRule({ id: "r-noex", type: "trading_clock", threshold: 30, direction: "before-open" });
  assert.deepEqual(h2.engine.evaluateClock(full).triggered, []);
  assert.deepEqual(h2.engine.evaluateClock(full).triggered, []);
  assert.equal(h2.engine.getRules()[0].state, "ARMING");
});

/* ---------- S8 对抗审查回归（预警状态机 / 交易时钟） ---------- */

test("[ALERT-RESYNC-KEY] 规则重同步（同 id 同修订重建：改默认冷却触发的全量 setRules、增量路径的删＋加）之后，下一次真实触发不得被当成重复吞掉", () => {
  const q = (p) => ({ instrumentId: "commodity:spot:XAUUSD", price: p, quality: "live" });
  const fireOnce = (h) => {
    assert.equal(h.engine.evaluateQuote(q(100)).triggered.length, 0, "重新布防");
    assert.deepEqual(h.engine.evaluateQuote(q(105)).triggered, []);
    return h.engine.evaluateQuote(q(111)).triggered;
  };
  const h = makeEngine();
  h.engine.setEnabled(true);
  h.engine.addRule(CROSS_RULE);
  assert.equal(fireOnce(h).length, 1, "前提：首次穿越触发");
  assert.equal(h.deliverCalls().length, 1);
  h.engine.setRules([CROSS_RULE]);              // 全量重同步：配置没变，只是换了缺省冷却
  assert.equal(h.engine.getRules()[0].state, "ARMING", "重同步后重新布防");
  assert.equal(fireOnce(h).length, 1, "全量重同步后的首次真实穿越要触发");
  assert.equal(h.deliverCalls().length, 2, "而且真的投递了");
  h.engine.removeRule("r-up");                  // 增量路径：持久化字段变了 → 删＋加（修订号未变时同理）
  h.engine.addRule(CROSS_RULE);
  assert.equal(fireOnce(h).length, 1, "删＋加之后的首次真实穿越要触发");
  assert.equal(h.deliverCalls().length, 3);
  const hist = h.engine.getHistory();
  assert.equal(hist.filter((e) => e.status === "notified").length, 3);
  assert.equal(hist.filter((e) => e.suppressedReason === "duplicate").length, 0, "没有一次被记成重复");
});

test("[ALERT-ONESHOT-QUIET] 一次性规则没送达就不作废：静默窗内、通道失败时触发后仍启用，之后下一次真实触发照常投递；送达后才停用", async () => {
  const ONCE = Object.assign({}, CROSS_RULE, { id: "r-once", oneShot: true, cooldownMs: 0 });
  const h0 = makeEngine();
  const q = (p, ts) => { h0.setT(ts); return { instrumentId: "commodity:spot:XAUUSD", price: p, quality: "live" }; };
  h0.engine.setEnabled(true);
  h0.engine.addRule(ONCE);
  h0.engine.evaluateQuote(q(100, QUIET_FREE_T));
  assert.equal(h0.engine.evaluateQuote(q(111, QUIET_T)).triggered.length, 1, "静默窗内触发");
  assert.equal(h0.deliverCalls().length, 0, "静默窗：不投递");
  let r = h0.engine.getRules()[0];
  assert.equal(r.enabled, true, "没送达 → 规则不作废");
  assert.equal(h0.engine.getHistory().filter((e) => e.suppressedReason === "quiet-hours").length, 1, "历史如实记抑制原因");
  const OUT = Date.UTC(2026, 5, 10, 22, 0);     // 北京 06:00：静默窗结束
  assert.deepEqual(h0.engine.evaluateQuote(q(100, OUT)).triggered, [], "回到阈值下方");
  assert.equal(h0.engine.evaluateQuote(q(111, OUT)).triggered.length, 1, "静默窗外再次真实穿越");
  assert.equal(h0.deliverCalls().length, 1, "这次投递了");
  r = h0.engine.getRules()[0];
  assert.equal(r.enabled, false, "送达后一次性规则才停用");
  assert.equal(r.state, "DISABLED");
  // 通道失败（芯片不可用）：三次投递全失败 → 也不作废
  let up = false;
  const h1 = makeEngine({ deliver: () => up });
  const q1 = (p) => ({ instrumentId: "commodity:spot:XAUUSD", price: p, quality: "live" });
  h1.engine.setEnabled(true);
  h1.engine.addRule(Object.assign({}, ONCE, { id: "r-fail" }));
  h1.engine.evaluateQuote(q1(100));
  assert.equal(h1.engine.evaluateQuote(q1(111)).triggered.length, 1);
  assert.equal(h1.engine.getHistory().filter((e) => e.status === "failed").length, 1, "历史如实记失败");
  assert.equal(h1.engine.getRules()[0].enabled, true, "通道失败 → 不作废");
  up = true;
  h1.engine.evaluateQuote(q1(100));
  assert.equal(h1.engine.evaluateQuote(q1(111)).triggered.length, 1);
  assert.equal(h1.engine.getRules()[0].enabled, false, "通道恢复后送达 → 停用");
  // 异步投递（返回 Promise）：返回那一刻结果未知，按「已发起」处理——一次性规则在这次触发后停用
  const h2 = makeEngine({ deliver: () => Promise.resolve(true) });
  h2.engine.setEnabled(true);
  h2.engine.addRule(Object.assign({}, ONCE, { id: "r-async" }));
  h2.engine.evaluateQuote(q1(100));
  assert.equal(h2.engine.evaluateQuote(q1(111)).triggered.length, 1);
  assert.equal(h2.engine.getRules()[0].enabled, false, "异步投递已发起：一次性规则停用，不等回执");
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(h2.engine.getHistory().filter((e) => e.status === "notified").length, 1, "异步送达落历史");
});

test("[CLK-OTC-NOTE] OTC（现货金银/外汇）没有官方休市日历：verified 诚实为 false，calendarNote 说「没有官方日历」而不是「超出假日表覆盖范围」", () => {
  const at = Date.UTC(2026, 5, 10, 4, 0);
  const otc = core.mktGetTradingClock("OTC", at);
  assert.equal(otc.verified, false);
  assert.equal(otc.calendarNote, "no-official-holiday-calendar");
  const covered = core.mktGetTradingClock("SSE", at);
  assert.equal(covered.verified, true);
  assert.equal(covered.calendarNote, null, "对照：假日表覆盖内的交易所不带备注");
});
