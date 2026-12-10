/* core/05-indicators.cjs —— 纯函数指标库（V4-07）：周/月 K 聚合、SMA/EMA/BOLL(总体标准差)/
 * MACD/RSI(Wilder)/KDJ、区间统计与同口径归一化对比。全部纯函数、无全局可变状态；
 * warm-up 不足或窗口含缺失值输出 null，绝不插假点、绝不伪造 0（M10）。 */
"use strict";

/* ---------- 周/月 K 聚合 ---------- */

/* UTC 周一归桶（ISO 周，周一为一周之首）：返回该日所在周的周一的 epoch-day 序号。
 * 1970-01-01 是周四 → dow = (dayIndex + 4) % 7（0=周日…6=周六）。 */
function mktWeekMondayIndex(ts) {
  const dayIndex = Math.floor(ts / 86400e3);
  const dow = (dayIndex + 4) % 7;
  return dayIndex - ((dow + 6) % 7);
}

/* UTC 月归桶键：year*12 + (month-1)；startTs = 该月 1 日 UTC 零点。 */
function mktMonthBucketKey(ts) {
  const d = new Date(ts);
  return { key: d.getUTCFullYear() * 12 + d.getUTCMonth(), startTs: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) };
}

function mktAggRow(timestamp, open, high, low, close, volume, barCount, interval, endTimestamp, partial, adjustment) {
  return {
    timestamp,
    open,
    high,
    low,
    close,
    volume,
    barCount,
    interval,
    endTimestamp,
    partial,
    adjustment: adjustment == null || adjustment === "" ? "none" : adjustment,
  };
}

/* dailyBars → "1d"（逐行清洗拷贝）/"1w"（ISO 周桶）/"1M"（YYYY-MM 桶）。
 * 脏行（timestamp/open/high/low/close 任一非有限）直接忽略；按 timestamp 升序处理；
 * 输入空或非数组返回 []。volume 仅当桶内所有 bar 均有非负有限 volume 且单位一致时求和，否则 null。
 * partial：仅当 opts.nowMs 落在该桶的周期边界内（周未走完/月未走完）为 true，历史已完成周期为 false。 */
function mktAggregateOhlc(dailyBars, targetInterval, opts) {
  if (!Array.isArray(dailyBars)) return [];
  const interval = targetInterval == null ? "1d" : String(targetInterval);
  if (interval !== "1d" && interval !== "1w" && interval !== "1M") return [];
  const nowMs = opts != null && typeof opts === "object" ? mktNum(opts.nowMs) : null;

  const bars = [];
  for (const raw of dailyBars) {
    const b = raw == null || typeof raw !== "object" ? null : raw;
    if (!b) continue;
    const ts = mktNum(b.timestamp);
    const open = mktNum(b.open);
    const high = mktNum(b.high);
    const low = mktNum(b.low);
    const close = mktNum(b.close);
    if (ts == null || open == null || high == null || low == null || close == null) continue;
    bars.push({
      timestamp: Math.floor(ts),
      open,
      high,
      low,
      close,
      volume: mktNum(b.volume),
      volumeUnit: b.volumeUnit == null ? null : String(b.volumeUnit),
      adjustment: b.adjustment == null ? null : String(b.adjustment),
    });
  }
  bars.sort((a, b) => a.timestamp - b.timestamp);
  if (bars.length === 0) return [];

  const partialOf = (startTs, endTs) => (nowMs != null && nowMs >= startTs && nowMs < endTs ? true : false);

  if (interval === "1d") {
    return bars.map((b) => {
      const startTs = Math.floor(b.timestamp / 86400e3) * 86400e3;
      let vol = b.volume;
      if (vol != null && vol < 0) vol = null;
      return mktAggRow(b.timestamp, b.open, b.high, b.low, b.close, vol, 1, interval, b.timestamp, partialOf(startTs, startTs + 86400e3), b.adjustment);
    });
  }

  const order = [];
  const buckets = Object.create(null);
  const starts = Object.create(null);
  for (const b of bars) {
    let key, startTs;
    if (interval === "1w") {
      key = mktWeekMondayIndex(b.timestamp);
      startTs = key * 86400e3;
    } else {
      const mk = mktMonthBucketKey(b.timestamp);
      key = mk.key;
      startTs = mk.startTs;
    }
    if (buckets[key] == null) {
      buckets[key] = [];
      starts[key] = startTs;
      order.push(key);
    }
    buckets[key].push(b);
  }

  const out = [];
  for (const key of order) {
    const group = buckets[key];
    const first = group[0];
    const last = group[group.length - 1];
    let hh = -Infinity;
    let ll = Infinity;
    for (const g of group) {
      if (g.high > hh) hh = g.high;
      if (g.low < ll) ll = g.low;
    }
    let volSum = 0;
    let volOk = true;
    let unit;
    for (const g of group) {
      if (g.volume == null || g.volume < 0) { volOk = false; break; }
      if (unit === undefined) unit = g.volumeUnit;
      else if (unit !== g.volumeUnit) { volOk = false; break; }
      volSum += g.volume;
    }
    const startTs = starts[key];
    const endTs = interval === "1w"
      ? startTs + 7 * 86400e3
      : Date.UTC(Math.floor(key / 12), (key % 12) + 1, 1);   // 次月 1 日（12 月由 Date.UTC 进位到次年 1 月）
    out.push(mktAggRow(first.timestamp, first.open, hh, ll, last.close, volOk ? volSum : null, group.length, interval, last.timestamp, partialOf(startTs, endTs), first.adjustment));
  }
  return out;
}

/* ---------- 均线族 ---------- */

/* SMA：完整 period 个连续有限数值的算术均值；不足 warm-up 或窗口含 null → null。 */
function mktCalcSMA(values, period) {
  const nums = Array.isArray(values) ? values : [];
  const p = Math.floor(Number(period));
  if (!Number.isSafeInteger(p) || p <= 0) return nums.map(() => null);
  const out = new Array(nums.length).fill(null);
  let sum = 0;
  let bad = 0;
  const v = nums.map(mktNum);
  for (let i = 0; i < nums.length; i++) {
    if (v[i] == null) bad++;
    else sum += v[i];
    if (i >= p) {
      if (v[i - p] == null) bad--;
      else sum -= v[i - p];
    }
    if (i >= p - 1 && bad === 0) out[i] = sum / p;
  }
  return out;
}

/* EMA：alpha = 2/(period+1)；遇 null 断段（输出 null 并重置）；每段前 period 个有效值的
 * 第 period 位以这 period 个点的 SMA 初始化，之后 ema = val*alpha + prevEma*(1-alpha) 递推。 */
function mktCalcEMA(values, period) {
  const nums = Array.isArray(values) ? values : [];
  const p = Math.floor(Number(period));
  if (!Number.isSafeInteger(p) || p <= 0) return nums.map(() => null);
  const alpha = 2 / (p + 1);
  const out = new Array(nums.length).fill(null);
  let ema = null;
  let runSum = 0;
  let runLen = 0;
  for (let i = 0; i < nums.length; i++) {
    const x = mktNum(nums[i]);
    if (x == null) {
      ema = null;
      runSum = 0;
      runLen = 0;
      continue;
    }
    if (ema == null) {
      runSum += x;
      runLen++;
      if (runLen === p) {
        ema = runSum / p;
        out[i] = ema;
      }
    } else {
      ema = x * alpha + ema * (1 - alpha);
      out[i] = ema;
    }
  }
  return out;
}

/* BOLL：中轨 = SMA(period)；带宽 = k × 总体标准差 sqrt(Σ(x-mid)^2 / period)。
 * 返回 { mid, upper, lower }，窗口不满或含缺值对应位均 null。 */
function mktCalcBOLL(values, period, k) {
  const nums = Array.isArray(values) ? values : [];
  const p = Math.floor(Number(period == null ? 20 : period));
  const kk = mktNum(k) == null ? 2 : mktNum(k);
  const mid = mktCalcSMA(nums, p);
  const upper = new Array(nums.length).fill(null);
  const lower = new Array(nums.length).fill(null);
  for (let i = p - 1; i < nums.length; i++) {
    const m = mid[i];
    if (m == null) continue;
    let sq = 0;
    let ok = true;
    for (let j = i - p + 1; j <= i; j++) {
      if (vNum(nums[j]) == null) { ok = false; break; }
      const d = vNum(nums[j]) - m;
      sq += d * d;
    }
    if (!ok) continue;
    const sd = Math.sqrt(sq / p);
    upper[i] = m + kk * sd;
    lower[i] = m - kk * sd;
  }
  return { mid, upper, lower };
}

/* 数值窄解析（指标内部）：number 且有限 → 数值，其余 → null（不经字符串）。 */
function vNum(x) {
  return typeof x === "number" && Number.isFinite(x) ? x : null;
}

/* MACD：dif = EMA(fast) − EMA(slow)；dea = EMA(dif, signal)；hist = 2×(dif−dea)。 */
function mktCalcMACD(values, fast, slow, signal) {
  const nums = Array.isArray(values) ? values : [];
  const f = mktCalcEMA(nums, fast == null ? 12 : fast);
  const s = mktCalcEMA(nums, slow == null ? 26 : slow);
  const dif = nums.map((_, i) => (vNum(f[i]) == null || vNum(s[i]) == null ? null : f[i] - s[i]));
  const dea = mktCalcEMA(dif, signal == null ? 9 : signal);
  const hist = nums.map((_, i) => (vNum(dif[i]) == null || vNum(dea[i]) == null ? null : 2 * (dif[i] - dea[i])));
  return { dif, dea, hist, formula: "2*(DIF-DEA)" };
}

/* ---------- RSI（Wilder 平滑） ---------- */

function mktRsiOf(avgGain, avgLoss) {
  if (avgLoss === 0 && avgGain === 0) return 50;
  if (avgLoss === 0) return 100;
  if (avgGain === 0) return 0;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

/* RSI（Wilder）：需至少 period+1 个连续有限值；null 断段重置。首段取前 period 个相邻差值的
 * avgGain/avgLoss；之后 avgGain = (avgGain*(p-1)+gain)/p 递推。 */
function mktCalcRSI(values, period) {
  const nums = Array.isArray(values) ? values : [];
  const p = Math.floor(Number(period == null ? 14 : period));
  const out = new Array(nums.length).fill(null);
  if (!Number.isSafeInteger(p) || p <= 0) return out;
  let avgGain = null;
  let avgLoss = null;
  let count = 0;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i < nums.length; i++) {
    const prev = vNum(nums[i - 1]);
    const cur = vNum(nums[i]);
    if (prev == null || cur == null) {
      avgGain = null;
      avgLoss = null;
      count = 0;
      gainSum = 0;
      lossSum = 0;
      continue;
    }
    const chg = cur - prev;
    const gain = chg > 0 ? chg : 0;
    const loss = chg < 0 ? -chg : 0;
    if (avgGain == null) {
      count++;
      gainSum += gain;
      lossSum += loss;
      if (count === p) {
        avgGain = gainSum / p;
        avgLoss = lossSum / p;
        out[i] = mktRsiOf(avgGain, avgLoss);
      }
    } else {
      avgGain = (avgGain * (p - 1) + gain) / p;
      avgLoss = (avgLoss * (p - 1) + loss) / p;
      out[i] = mktRsiOf(avgGain, avgLoss);
    }
  }
  return out;
}

/* ---------- KDJ ---------- */

/* KDJ：近 n 根最高/最低 → RSV；hh===ll（零区间）固定 rsv=50；K/D 初始 50，
 * K = ((m1-1)*prevK + rsv)/m1，D = ((m2-1)*prevD + K)/m2，J = 3K − 2D。
 * 任一 bar 缺有限 high/low/close 即断段重置（K/D 回 50）。 */
function mktCalcKDJ(bars, n, m1, m2) {
  const list = Array.isArray(bars) ? bars : [];
  const nn = Math.floor(Number(n == null ? 9 : n));
  const mm1 = Math.floor(Number(m1 == null ? 3 : m1));
  const mm2 = Math.floor(Number(m2 == null ? 3 : m2));
  const k = new Array(list.length).fill(null);
  const d = new Array(list.length).fill(null);
  const j = new Array(list.length).fill(null);
  if (!Number.isSafeInteger(nn) || nn <= 0 || !Number.isSafeInteger(mm1) || mm1 <= 0 || !Number.isSafeInteger(mm2) || mm2 <= 0) {
    return { k, d, j, zeroRangeRule: "rsv=50" };
  }
  let prevK = 50;
  let prevD = 50;
  let run = [];
  for (let i = 0; i < list.length; i++) {
    const b = list[i] == null || typeof list[i] !== "object" ? null : list[i];
    const high = b ? vNum(b.high) : null;
    const low = b ? vNum(b.low) : null;
    const close = b ? vNum(b.close) : null;
    if (high == null || low == null || close == null) {
      run = [];
      prevK = 50;
      prevD = 50;
      continue;
    }
    run.push({ high, low });
    if (run.length > nn) run.shift();
    if (run.length < nn) continue;
    let hh = -Infinity;
    let ll = Infinity;
    for (const r of run) {
      if (r.high > hh) hh = r.high;
      if (r.low < ll) ll = r.low;
    }
    const rsv = hh === ll ? 50 : ((close - ll) / (hh - ll)) * 100;
    prevK = ((mm1 - 1) * prevK + rsv) / mm1;
    prevD = ((mm2 - 1) * prevD + prevK) / mm2;
    k[i] = prevK;
    d[i] = prevD;
    j[i] = 3 * prevK - 2 * prevD;
  }
  return { k, d, j, zeroRangeRule: "rsv=50" };
}

/* ---------- 区间统计 ---------- */

/* 区间统计：close（无则 price）为点值；无有效点 → 全 null + count 0。
 * high / low 是区间的最高 / 最低价：K 线取影线（bar.high / bar.low，缺省或非数时回落到点值）——
 * 只看收盘会把上下影线漏掉；点序列（没有 high / low）与从前一致。
 * maxDrawdownPercent = max((peak − v)/peak × 100)，峰值为历史运行最高（peak>0 才计），按点值算。 */
function mktRangeStats(bars) {
  const list = Array.isArray(bars) ? bars : [];
  const vals = [];
  const highs = [];
  const lows = [];
  for (const raw of list) {
    const b = raw == null || typeof raw !== "object" ? null : raw;
    if (!b) continue;
    let x = vNum(b.close);
    if (x == null) x = vNum(b.price);
    if (x == null) continue;
    vals.push(x);
    const hi = vNum(b.high);
    const lo = vNum(b.low);
    if (hi != null) highs.push(hi);
    if (lo != null) lows.push(lo);
  }
  if (vals.length === 0) {
    return { count: 0, startPrice: null, endPrice: null, change: null, changePercent: null, high: null, low: null, maxDrawdownPercent: null };
  }
  let high = -Infinity;
  let low = Infinity;
  let peak = -Infinity;
  let maxDd = 0;
  let ddKnown = false;
  for (const x of vals.concat(highs)) if (x > high) high = x;
  for (const x of vals.concat(lows)) if (x < low) low = x;
  for (const x of vals) {
    if (x > peak) peak = x;
    if (peak > 0) {
      const dd = ((peak - x) / peak) * 100;
      if (dd > maxDd) maxDd = dd;
      ddKnown = true;
    }
  }
  const start = vals[0];
  const end = vals[vals.length - 1];
  return {
    count: vals.length,
    startPrice: start,
    endPrice: end,
    change: end - start,
    changePercent: start > 0 ? ((end - start) / start) * 100 : null,
    high,
    low,
    maxDrawdownPercent: ddKnown ? maxDd : null,
  };
}

/* ---------- 归一化对比 ---------- */

function mktCmpSeriesMap(series) {
  const map = Object.create(null);
  for (const raw of series) {
    const p = raw == null || typeof raw !== "object" ? null : raw;
    if (!p) continue;
    const t = mktNum(p.timestamp);
    if (t == null) continue;
    let v = vNum(p.close);
    if (v == null) v = vNum(p.price);
    if (v == null) v = vNum(p.value);
    if (v == null || v <= 0) continue;   // 只保留严格正数
    map[Math.floor(t)] = v;              // 同刻重复以后到者为准
  }
  return map;
}

/* 归一化对比：100 × P / P0。拒绝 kind 为 yield/macro 与价格资产混比；双方均声明 adjustment
 * 且不一致时拒绝；只保留严格正数并按共同时间戳对齐；共同点 < 2 → { ok:false, reason }。 */
function mktCompareSeries(seriesA, seriesB, metaA, metaB) {
  if (!Array.isArray(seriesA) || !Array.isArray(seriesB)) return { ok: false, reason: "series-not-array" };
  const kindOf = (m) => (m == null || typeof m !== "object" || m.kind == null ? null : String(m.kind));
  const ka = kindOf(metaA);
  const kb = kindOf(metaB);
  if (ka === "yield" || ka === "macro" || kb === "yield" || kb === "macro") return { ok: false, reason: "kind-not-comparable" };
  const adjOf = (m) => (m == null || typeof m !== "object" || m.adjustment == null ? null : String(m.adjustment));
  const adjA = adjOf(metaA);
  const adjB = adjOf(metaB);
  if (adjA != null && adjB != null && adjA !== adjB) return { ok: false, reason: "adjustment-mismatch" };
  const mapA = mktCmpSeriesMap(seriesA);
  const mapB = mktCmpSeriesMap(seriesB);
  const tsList = [];
  for (const t of Object.keys(mapA)) {
    if (Object.prototype.hasOwnProperty.call(mapB, t)) tsList.push(Number(t));
  }
  if (tsList.length < 2) return { ok: false, reason: "insufficient-common-points" };
  tsList.sort((a, b) => a - b);
  const a0 = mapA[tsList[0]];
  const b0 = mapB[tsList[0]];
  const points = tsList.map((t) => ({ timestamp: t, a: (100 * mapA[t]) / a0, b: (100 * mapB[t]) / b0 }));
  return { ok: true, baseTimestamp: tsList[0], points };
}
