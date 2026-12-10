/* core/06-trading-clock.cjs —— 经验证交易时钟与动态日历 TTL（V4-08）。
 * 基于 IANA 时区 Intl.DateTimeFormat 精确提取当地字段（DST EST↔EDT、GMT↔BST 由 ICU 按时刻
 * 自动换算，绝不用固定 UTC 偏移）；内置主要交易所常规时段 + 2025/2026/2027 法定节假日与早收盘表
 * （美股至 2028）。2026-12-09 逐日核对过的官方来源：SSE 2027＝国办发明电〔2026〕10号（gov.cn）；
 * HKEX 2027＝gov.hk 年份公众假期页（12-28 非假期，已剔除）；NYSE 2026–2028＝nyse.com
 * hours-calendars（2026 早收盘仅 11-27、12-24，7 月 2 日已剔除）；LSE 2026/2027＝gov.uk bank holidays；
 * TSE 2026/2027＝JPX 休业日历（时段 9:00–11:30 / 12:30–15:30，午休仍在）。
 * 各表有覆盖截止日（MKT_HOLIDAY_COVERAGE）：超出截止日的日期节假日未知，时钟照常按时段推算
 * 但 verified:false + calendarNote，绝不把未知日当已验证的普通交易日。
 * 与报价新鲜度两维独立（R12）；未知交易所诚实返回 unknown（verified:false），绝不猜。 */
"use strict";

/* ---------- IANA 时区本地字段提取 ---------- */

const MKT_CLOCK_FORMATTERS = Object.create(null);
const MKT_CLOCK_WEEKDAY_BY_NAME = { Sun: 7, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/* 本地年/月/日/时/分/星期（ISO 1=周一…7=周日）。时区非法或 ICU 缺席 → null，调用方诚实降级。 */
function mktClockParts(epochMs, timezone) {
  if (typeof epochMs !== "number" || !Number.isFinite(epochMs)) return null;
  const tz = timezone == null || timezone === "" ? "UTC" : String(timezone);
  let fmt = MKT_CLOCK_FORMATTERS[tz];
  if (fmt == null) {
    try {
      fmt = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        weekday: "short",
      });
      fmt.formatToParts(new Date(0));   // 探针：部分实现延迟到首次格式化才拒绝非法时区
    } catch (e) {
      return null;                      // 非法时区不缓存
    }
    MKT_CLOCK_FORMATTERS[tz] = fmt;
  }
  let parts;
  try {
    parts = fmt.formatToParts(new Date(epochMs));
  } catch (e) {
    return null;
  }
  const pick = (type) => {
    for (const p of parts) if (p.type === type) return p.value;
    return null;
  };
  const y = Number(pick("year"));
  const mo = Number(pick("month"));
  const d = Number(pick("day"));
  const h = Number(pick("hour"));
  const mi = Number(pick("minute"));
  const wd = MKT_CLOCK_WEEKDAY_BY_NAME[pick("weekday")];
  if (!Number.isSafeInteger(y) || !Number.isSafeInteger(mo) || !Number.isSafeInteger(d) ||
    !Number.isSafeInteger(h) || !Number.isSafeInteger(mi) || wd == null) return null;
  return {
    year: y,
    month: mo,
    day: d,
    hour: h,
    minute: mi,
    weekday: wd,
    minuteOfDay: h * 60 + mi,
    dateKey: (y < 0 ? "-" : "") + String(Math.abs(y)).padStart(4, "0") + "-" + String(mo).padStart(2, "0") + "-" + String(d).padStart(2, "0"),
  };
}

function mktClockHm(p) {
  return String(p.hour).padStart(2, "0") + ":" + String(p.minute).padStart(2, "0");
}

/* 本地墙上时刻 → epoch ms（迭代校正处理 DST 跳变；最多 3 轮收敛）。 */
function mktLocalToEpoch(year, month, day, hour, minute, timezone) {
  const tz = timezone == null || timezone === "" ? "UTC" : String(timezone);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let ts = target;
  for (let i = 0; i < 3; i++) {
    const p = mktClockParts(ts, tz);
    if (!p) return null;
    const cur = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    if (cur === target) break;
    ts -= cur - target;
  }
  return ts;
}

/* ---------- 常规时段表（交易所本地分钟数；status: open/break/pre/post，缝隙 = closed） ---------- */

const MKT_TRADING_SESSIONS = {
  SSE: {
    timezone: "Asia/Shanghai",
    weekdays: [1, 2, 3, 4, 5],
    sessions: [
      { start: 9 * 60 + 30, end: 11 * 60 + 30, status: "open" },
      { start: 11 * 60 + 30, end: 13 * 60, status: "break" },
      { start: 13 * 60, end: 15 * 60, status: "open" },
    ],
  },
  HKEX: {
    timezone: "Asia/Hong_Kong",
    weekdays: [1, 2, 3, 4, 5],
    sessions: [
      { start: 9 * 60 + 30, end: 12 * 60, status: "open" },
      { start: 12 * 60, end: 13 * 60, status: "break" },
      { start: 13 * 60, end: 16 * 60, status: "open" },
    ],
  },
  US: {
    timezone: "America/New_York",
    weekdays: [1, 2, 3, 4, 5],
    sessions: [
      { start: 4 * 60, end: 9 * 60 + 30, status: "pre" },
      { start: 9 * 60 + 30, end: 16 * 60, status: "open" },
      { start: 16 * 60, end: 20 * 60, status: "post" },
    ],
  },
  LSE: {
    timezone: "Europe/London",
    weekdays: [1, 2, 3, 4, 5],
    sessions: [{ start: 8 * 60, end: 16 * 60 + 30, status: "open" }],
  },
  TSE: {
    timezone: "Asia/Tokyo",
    weekdays: [1, 2, 3, 4, 5],
    sessions: [
      { start: 9 * 60, end: 11 * 60 + 30, status: "open" },
      { start: 11 * 60 + 30, end: 12 * 60 + 30, status: "break" },
      { start: 12 * 60 + 30, end: 15 * 60 + 30, status: "open" },
    ],
  },
  CRYPTO: {
    timezone: "UTC",
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    sessions: [{ start: 0, end: 24 * 60, status: "open" }],
  },
  /* OTC（现货金银、外汇）：交易周＝周日 17:00 纽约 → 周五 17:00 纽约（byWeekday 给出与常规不同的那两天）。
   * 没有官方休市日历（耶稣受难日、圣诞等休市未核对）→ 覆盖截止日留空，verified 恒 false。 */
  OTC: {
    timezone: "America/New_York",
    weekdays: [1, 2, 3, 4, 5, 7],
    sessions: [{ start: 0, end: 24 * 60, status: "open" }],
    byWeekday: { 5: [{ start: 0, end: 17 * 60, status: "open" }], 7: [{ start: 17 * 60, end: 24 * 60, status: "open" }] },
    coverage: null,
  },
};

const MKT_EXCHANGE_ALIASES = Object.create(null);
for (const ex of ["SSE", "SZSE", "HKEX", "US", "NYSE", "NASDAQ", "LSE", "TSE", "CRYPTO", "OTC"]) MKT_EXCHANGE_ALIASES[ex] = ex === "SZSE" ? "SSE" : ex === "NYSE" || ex === "NASDAQ" ? "US" : ex;
const MKT_EXCHANGE_TZ = Object.create(null);
for (const ex of Object.keys(MKT_TRADING_SESSIONS)) MKT_EXCHANGE_TZ[ex] = MKT_TRADING_SESSIONS[ex].timezone;

const MKT_SESSION_LABELS = Object.create(null);
MKT_SESSION_LABELS.open = "regular";
MKT_SESSION_LABELS.break = "lunch-break";
MKT_SESSION_LABELS.pre = "pre-market";
MKT_SESSION_LABELS.post = "post-market";

/* 早收盘线（分钟）：US 13:00（NYSE 早收盘日）、LSE 12:30（圣诞/新年除夕）、HKEX 12:00（半日市）。 */
const MKT_EARLY_CLOSE_MINUTE = Object.create(null);
MKT_EARLY_CLOSE_MINUTE.US = 13 * 60;
MKT_EARLY_CLOSE_MINUTE.LSE = 12 * 60 + 30;
MKT_EARLY_CLOSE_MINUTE.HKEX = 12 * 60;

/* ---------- 法定节假日表（2025/2026/2027，键 = 当地日期 "YYYY-MM-DD"） ---------- */

const MKT_HOLIDAYS = Object.create(null);

MKT_HOLIDAYS.SSE = {
  "2025-01-01": "New Year's Day",
  "2025-01-28": "Spring Festival", "2025-01-29": "Spring Festival", "2025-01-30": "Spring Festival",
  "2025-01-31": "Spring Festival", "2025-02-03": "Spring Festival", "2025-02-04": "Spring Festival",
  "2025-04-04": "Qingming Festival",
  "2025-05-01": "Labour Day", "2025-05-02": "Labour Day", "2025-05-05": "Labour Day",
  "2025-06-02": "Dragon Boat Festival",
  "2025-10-01": "National Day", "2025-10-02": "National Day", "2025-10-03": "National Day",
  "2025-10-06": "National Day", "2025-10-07": "National Day", "2025-10-08": "National Day",
  "2026-01-01": "New Year's Day", "2026-01-02": "New Year's Day",
  "2026-02-16": "Spring Festival", "2026-02-17": "Spring Festival", "2026-02-18": "Spring Festival",
  "2026-02-19": "Spring Festival", "2026-02-20": "Spring Festival", "2026-02-23": "Spring Festival",
  "2026-04-06": "Qingming Festival",
  "2026-05-01": "Labour Day", "2026-05-04": "Labour Day", "2026-05-05": "Labour Day",
  "2026-06-19": "Dragon Boat Festival",
  "2026-09-25": "Mid-Autumn Festival",
  "2026-10-01": "National Day", "2026-10-02": "National Day", "2026-10-05": "National Day",
  "2026-10-06": "National Day", "2026-10-07": "National Day",
  "2027-01-01": "New Year's Day",
  "2027-02-05": "Spring Festival", "2027-02-08": "Spring Festival", "2027-02-09": "Spring Festival",
  "2027-02-10": "Spring Festival", "2027-02-11": "Spring Festival", "2027-02-12": "Spring Festival",
  "2027-04-05": "Qingming Festival",
  "2027-05-03": "Labour Day", "2027-05-04": "Labour Day", "2027-05-05": "Labour Day",
  "2027-06-09": "Dragon Boat Festival",
  "2027-09-15": "Mid-Autumn Festival",
  "2027-10-01": "National Day", "2027-10-02": "National Day", "2027-10-04": "National Day",
  "2027-10-05": "National Day", "2027-10-06": "National Day", "2027-10-07": "National Day",
};

MKT_HOLIDAYS.HKEX = {
  "2025-01-01": "New Year's Day",
  "2025-01-29": "Lunar New Year", "2025-01-30": "Lunar New Year", "2025-01-31": "Lunar New Year",
  "2025-04-04": "Ching Ming Festival",
  "2025-04-18": "Good Friday", "2025-04-21": "Easter Monday",
  "2025-05-01": "Labour Day", "2025-05-05": "Buddha's Birthday",
  "2025-07-01": "HKSAR Establishment Day",
  "2025-10-01": "National Day", "2025-10-07": "Day following Mid-Autumn Festival",
  "2025-10-29": "Chung Yeung Festival",
  "2025-12-25": "Christmas Day", "2025-12-26": "First weekday after Christmas",
  "2026-01-01": "New Year's Day",
  "2026-02-17": "Lunar New Year", "2026-02-18": "Lunar New Year", "2026-02-19": "Lunar New Year",
  "2026-04-03": "Good Friday", "2026-04-06": "Easter Monday", "2026-04-07": "Day following Ching Ming Festival",
  "2026-05-01": "Labour Day", "2026-05-25": "Buddha's Birthday",
  "2026-06-19": "Tuen Ng Festival",
  "2026-07-01": "HKSAR Establishment Day",
  "2026-10-01": "National Day", "2026-10-19": "Chung Yeung Festival",
  "2026-12-25": "Christmas Day", "2026-12-28": "First weekday after Christmas",
  "2027-01-01": "New Year's Day",
  "2027-02-08": "Lunar New Year", "2027-02-09": "Lunar New Year",
  "2027-03-26": "Good Friday", "2027-03-29": "Easter Monday",
  "2027-04-05": "Ching Ming Festival",
  "2027-05-13": "Buddha's Birthday",
  "2027-06-09": "Tuen Ng Festival",
  "2027-07-01": "HKSAR Establishment Day",
  "2027-09-16": "Day following Mid-Autumn Festival",
  "2027-10-01": "National Day", "2027-10-08": "Chung Yeung Festival",
  "2027-12-27": "The first weekday after Christmas Day",
};

MKT_HOLIDAYS.US = {
  "2025-01-01": "New Year's Day", "2025-01-09": "National Day of Mourning",
  "2025-01-20": "Martin Luther King Jr. Day", "2025-02-17": "Washington's Birthday",
  "2025-04-18": "Good Friday", "2025-05-26": "Memorial Day", "2025-06-19": "Juneteenth",
  "2025-07-04": "Independence Day", "2025-09-01": "Labour Day",
  "2025-11-27": "Thanksgiving Day", "2025-12-25": "Christmas Day",
  "2026-01-01": "New Year's Day", "2026-01-19": "Martin Luther King Jr. Day",
  "2026-02-16": "Washington's Birthday", "2026-04-03": "Good Friday",
  "2026-05-25": "Memorial Day", "2026-06-19": "Juneteenth", "2026-07-03": "Independence Day",
  "2026-09-07": "Labour Day", "2026-11-26": "Thanksgiving Day", "2026-12-25": "Christmas Day",
  "2027-01-01": "New Year's Day", "2027-01-18": "Martin Luther King Jr. Day",
  "2027-02-15": "Washington's Birthday", "2027-03-26": "Good Friday",
  "2027-05-31": "Memorial Day", "2027-06-18": "Juneteenth", "2027-07-05": "Independence Day",
  "2027-09-06": "Labour Day", "2027-11-25": "Thanksgiving Day", "2027-12-24": "Christmas Day",
  "2028-01-17": "Martin Luther King Jr. Day", "2028-02-21": "Washington's Birthday",
  "2028-04-14": "Good Friday", "2028-05-29": "Memorial Day", "2028-06-19": "Juneteenth",
  "2028-07-04": "Independence Day", "2028-09-04": "Labour Day",
  "2028-11-23": "Thanksgiving Day", "2028-12-25": "Christmas Day",
};

MKT_HOLIDAYS.LSE = {
  "2025-01-01": "New Year's Day", "2025-04-18": "Good Friday", "2025-04-21": "Easter Monday",
  "2025-05-05": "Early May bank holiday", "2025-05-26": "Spring bank holiday",
  "2025-08-25": "Summer bank holiday", "2025-12-25": "Christmas Day", "2025-12-26": "Boxing Day",
  "2026-01-01": "New Year's Day", "2026-04-03": "Good Friday", "2026-04-06": "Easter Monday",
  "2026-05-04": "Early May bank holiday", "2026-05-25": "Spring bank holiday",
  "2026-08-31": "Summer bank holiday", "2026-12-25": "Christmas Day", "2026-12-28": "Boxing Day",
  "2027-01-01": "New Year's Day", "2027-03-26": "Good Friday", "2027-03-29": "Easter Monday",
  "2027-05-03": "Early May bank holiday", "2027-05-31": "Spring bank holiday",
  "2027-08-30": "Summer bank holiday", "2027-12-27": "Christmas Day", "2027-12-28": "Boxing Day",
};

MKT_HOLIDAYS.TSE = {
  "2025-01-01": "New Year's Day", "2025-01-02": "New Year's Day", "2025-01-03": "New Year's Day",
  "2025-01-13": "Coming of Age Day", "2025-02-11": "National Foundation Day",
  "2025-02-24": "Emperor's Birthday", "2025-03-20": "Vernal Equinox Day",
  "2025-04-29": "Showa Day", "2025-05-06": "Constitution Day",
  "2025-07-21": "Marine Day", "2025-08-11": "Mountain Day",
  "2025-09-15": "Respect for the Aged Day", "2025-09-23": "Autumnal Equinox Day",
  "2025-10-13": "Sports Day", "2025-11-03": "Culture Day", "2025-11-24": "Labour Thanksgiving Day",
  "2025-12-31": "Year-end Holiday",
  "2026-01-01": "New Year's Day", "2026-01-02": "New Year's Day", "2026-01-12": "Coming of Age Day",
  "2026-02-11": "National Foundation Day", "2026-02-23": "Emperor's Birthday",
  "2026-03-20": "Vernal Equinox Day", "2026-04-29": "Showa Day",
  "2026-05-04": "Greenery Day", "2026-05-05": "Children's Day", "2026-05-06": "Constitution Day",
  "2026-07-20": "Marine Day", "2026-08-11": "Mountain Day",
  "2026-09-21": "Respect for the Aged Day", "2026-09-22": "Citizens' Holiday",
  "2026-09-23": "Autumnal Equinox Day", "2026-10-12": "Sports Day",
  "2026-11-03": "Culture Day", "2026-11-23": "Labour Thanksgiving Day",
  "2026-12-31": "Year-end Holiday",
  "2027-01-01": "New Year's Day", "2027-01-11": "Coming of Age Day",
  "2027-02-11": "National Foundation Day", "2027-02-23": "Emperor's Birthday",
  "2027-03-22": "Vernal Equinox Day", "2027-04-29": "Showa Day",
  "2027-05-03": "Constitution Day", "2027-05-04": "Greenery Day", "2027-05-05": "Children's Day",
  "2027-07-19": "Marine Day", "2027-08-11": "Mountain Day",
  "2027-09-20": "Respect for the Aged Day", "2027-09-23": "Autumnal Equinox Day",
  "2027-10-11": "Sports Day", "2027-11-03": "Culture Day", "2027-11-23": "Labour Thanksgiving Day",
  "2027-12-31": "Year-end Holiday",
};

/* ---------- 早收盘日期表（键 = 当地日期，值 = 收盘线分钟） ---------- */

const MKT_EARLY_CLOSE_DATES = Object.create(null);

MKT_EARLY_CLOSE_DATES.US = {
  "2025-07-03": 13 * 60, "2025-11-28": 13 * 60, "2025-12-24": 13 * 60,
  "2026-11-27": 13 * 60, "2026-12-24": 13 * 60,
  "2027-11-26": 13 * 60,
  "2028-07-03": 13 * 60, "2028-11-24": 13 * 60,
  /* 2026-07-02、2027-07-02、2027-12-23 不在官方早收盘表：独立日/圣诞落在周末而改期观测的年份，
   * 改期休市日的前一个交易日全天交易（nyse.com hours-calendars，2026-12-09 核对）。 */
};
MKT_EARLY_CLOSE_DATES.LSE = {
  "2025-12-24": 12 * 60 + 30, "2025-12-31": 12 * 60 + 30,
  "2026-12-24": 12 * 60 + 30, "2026-12-31": 12 * 60 + 30,
  "2027-12-24": 12 * 60 + 30, "2027-12-31": 12 * 60 + 30,
};
MKT_EARLY_CLOSE_DATES.HKEX = {
  "2025-01-28": 12 * 60, "2025-12-24": 12 * 60, "2025-12-31": 12 * 60,
  "2026-02-16": 12 * 60, "2026-12-24": 12 * 60, "2026-12-31": 12 * 60,
  "2027-02-05": 12 * 60, "2027-12-24": 12 * 60, "2027-12-31": 12 * 60,
};
MKT_EARLY_CLOSE_DATES.SSE = {};
MKT_EARLY_CLOSE_DATES.TSE = {};

/* 假日表覆盖截止日（当地日期，含当日）。超出范围的日期节假日未知 → verified:false。
 * holidaysOverride.verifiedThrough（"YYYY-MM-DD"）可由已核实的在线日历源向后延伸覆盖。 */
const MKT_HOLIDAY_COVERAGE = Object.create(null);
MKT_HOLIDAY_COVERAGE.SSE = "2027-12-31";
MKT_HOLIDAY_COVERAGE.HKEX = "2027-12-31";
MKT_HOLIDAY_COVERAGE.US = "2028-12-31";
MKT_HOLIDAY_COVERAGE.LSE = "2027-12-31";
MKT_HOLIDAY_COVERAGE.TSE = "2027-12-31";

/* 该交易所假日表覆盖到的最后一天：内置与覆写 verifiedThrough 取较晚者；非法覆写值忽略。 */
function mktHolidayCoverageEnd(exKey, holidaysOverride) {
  const cfg = mktIsOwn(MKT_TRADING_SESSIONS, exKey) ? MKT_TRADING_SESSIONS[exKey] : null;
  if (cfg && cfg.coverage === null) {
    /* 该交易所明确没有假日日历（OTC）：任何覆写都不能把它「验证」成已核对 */
    return null;
  }
  const builtin = mktIsOwn(MKT_HOLIDAY_COVERAGE, exKey) ? MKT_HOLIDAY_COVERAGE[exKey] : null;
  const o = holidaysOverride == null || typeof holidaysOverride !== "object" ? null : holidaysOverride;
  const raw = o != null && mktIsOwn(o, "verifiedThrough") ? String(o.verifiedThrough) : "";
  const patch = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
  if (builtin == null) return patch;
  if (patch == null) return builtin;
  return patch > builtin ? patch : builtin;
}

/* 覆写合并：patch 值为 null/undefined → 删除该日（用于纠错），其余 String() 覆盖。 */
function mktMergedDateTable(base, patch) {
  const out = Object.create(null);
  if (base != null && typeof base === "object") {
    for (const k of Object.keys(base)) out[k] = base[k];
  }
  if (patch != null && typeof patch === "object") {
    for (const k of Object.keys(patch)) {
      if (patch[k] == null) delete out[k];
      else out[k] = patch[k];
    }
  }
  return out;
}

function mktHolidayTable(exKey, holidaysOverride) {
  const o = holidaysOverride == null || typeof holidaysOverride !== "object" ? null : holidaysOverride;
  if (!o) return MKT_HOLIDAYS[exKey];
  const patch = mktIsOwn(o, "holidays") && o.holidays != null && typeof o.holidays === "object" ? o.holidays : null;
  if (!patch) return MKT_HOLIDAYS[exKey];
  return mktMergedDateTable(MKT_HOLIDAYS[exKey], patch);
}

function mktEarlyCloseTable(exKey, holidaysOverride) {
  const o = holidaysOverride == null || typeof holidaysOverride !== "object" ? null : holidaysOverride;
  if (!o) return MKT_EARLY_CLOSE_DATES[exKey];
  const patch = mktIsOwn(o, "earlyCloses") && o.earlyCloses != null && typeof o.earlyCloses === "object" ? o.earlyCloses : null;
  if (!patch) return MKT_EARLY_CLOSE_DATES[exKey];
  return mktMergedDateTable(MKT_EARLY_CLOSE_DATES[exKey], patch);
}

/* ---------- 交易日推算 ---------- */

function mktDaysInMonth(y, mo) {
  const dim = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (mo === 2) {
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    return leap ? 29 : 28;
  }
  return dim[mo - 1];
}

/* 该 UTC 日历日的星期（0=周日…6=周六），不依赖本地时区。 */
function mktUtcWeekdayOf(y, mo, d) {
  const days = Math.floor(Date.UTC(y, mo - 1, d) / 86400e3);
  return ((days + 4) % 7 + 7) % 7;
}

/* 某交易所某日（当地日历日）的调整后时段：周末/假日 → null；早收盘日截断 open 段、
 * post 段平移到收盘线之后（时长不变）、break/pre 段只保留收盘线之前部分。 */
function mktTradingDaySessions(exKey, holidays, earlyCloses, dateKey, weekdayIso) {
  const cfg = MKT_TRADING_SESSIONS[exKey];
  if (cfg.weekdays.indexOf(weekdayIso) < 0) return null;
  if (cfg.byWeekday && mktIsOwn(cfg.byWeekday, weekdayIso)) return cfg.byWeekday[weekdayIso];   // 星期限定的时段（OTC 周五/周日）
  const holidayName = mktIsOwn(holidays, dateKey) ? holidays[dateKey] : null;
  if (holidayName) return null;
  const earlyRaw = mktIsOwn(earlyCloses, dateKey) ? earlyCloses[dateKey] : null;
  const early = typeof earlyRaw === "number" && Number.isFinite(earlyRaw) ? earlyRaw : null;
  if (early == null) return cfg.sessions;
  const out = [];
  for (const s of cfg.sessions) {
    if (s.status === "open") {
      const end = Math.min(s.end, early);
      if (end > s.start) out.push({ start: s.start, end, status: "open" });
    } else if (s.status === "post") {
      out.push({ start: early, end: early + (s.end - s.start), status: "post" });
    } else if (s.start < early) {
      out.push({ start: s.start, end: Math.min(s.end, early), status: s.status });
    }
  }
  return out;
}

/* 市场边界（只认常规 open 段）：start → "open"，end → "close"。 */
function mktOpenBoundsOfDay(exKey, holidays, earlyCloses, y, mo, d) {
  const dateKey = (y < 0 ? "-" : "") + String(Math.abs(y)).padStart(4, "0") + "-" + String(mo).padStart(2, "0") + "-" + String(d).padStart(2, "0");
  const weekdayIso = ((mktUtcWeekdayOf(y, mo, d) + 6) % 7) + 1;
  const sessions = mktTradingDaySessions(exKey, holidays, earlyCloses, dateKey, weekdayIso);
  if (sessions == null) return [];
  const bounds = [];
  for (const s of sessions) {
    if (s.status !== "open") continue;
    bounds.push({ minute: s.start, kind: "open" });
    bounds.push({ minute: s.end, kind: "close" });
  }
  return bounds;
}

/* 下一个市场边界：先看今天剩余边界，再向后扫最多 400 个自然日（跳过周末/假日）。 */
function mktNextBoundaryFor(exKey, holidays, earlyCloses, tz, parts) {
  const today = mktOpenBoundsOfDay(exKey, holidays, earlyCloses, parts.year, parts.month, parts.day);
  for (const b of today) {
    if (parts.minuteOfDay < b.minute) {
      const ms = mktLocalToEpoch(parts.year, parts.month, parts.day, Math.floor(b.minute / 60), b.minute % 60, tz);
      if (ms != null) return { ms, kind: b.kind };
    }
  }
  let y = parts.year;
  let mo = parts.month;
  let d = parts.day;
  for (let i = 0; i < 400; i++) {
    d++;
    if (d > mktDaysInMonth(y, mo)) {
      d = 1;
      mo++;
      if (mo > 12) { mo = 1; y++; }
    }
    const bounds = mktOpenBoundsOfDay(exKey, holidays, earlyCloses, y, mo, d);
    if (bounds.length > 0) {
      const b0 = bounds[0];
      const ms = mktLocalToEpoch(y, mo, d, Math.floor(b0.minute / 60), b0.minute % 60, tz);
      if (ms != null) return { ms, kind: b0.kind };
    }
  }
  return null;
}

/* ---------- 对外出口 ---------- */

/* 交易时钟：{ exchange, timezone, status, sessionLabel, holidayName, earlyClose, verified,
 * calendarNote, localDate, localTime, nextBoundaryMs, nextBoundaryKind, nextBoundaryVerified }。
 * 未知交易所诚实 unknown；超出假日表覆盖范围时 verified:false + calendarNote（状态仍按时段推算，
 * 供界面照常展示，但不得当作已验证日历用于预警判定）。 */
function mktGetTradingClock(exchange, nowMs, holidaysOverride) {
  const exRaw = exchange == null ? "" : String(exchange).trim();
  const exKey = exRaw === "" ? null : mktIsOwn(MKT_EXCHANGE_ALIASES, exRaw.toUpperCase());
  const now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
  const unknownClock = (tz) => ({
    exchange: exRaw,
    timezone: tz,
    status: "unknown",
    sessionLabel: "unknown",
    holidayName: null,
    earlyClose: false,
    verified: false,
    calendarNote: null,
    localDate: null,
    localTime: null,
    nextBoundaryMs: null,
    nextBoundaryKind: null,
    nextBoundaryVerified: false,
  });
  if (exKey == null) return unknownClock("UTC");
  if (exKey === "CRYPTO") {
    const pu = mktClockParts(now, "UTC");
    return {
      exchange: exRaw,
      timezone: "UTC",
      status: "open",
      sessionLabel: "24x7",
      holidayName: null,
      earlyClose: false,
      verified: true,
      calendarNote: null,
      localDate: pu ? pu.dateKey : null,
      localTime: pu ? mktClockHm(pu) : null,
      nextBoundaryMs: null,
      nextBoundaryKind: null,
      nextBoundaryVerified: false,
    };
  }
  const tz = MKT_EXCHANGE_TZ[exKey];
  const p = mktClockParts(now, tz);
  if (!p) return unknownClock(tz);
  const holidays = mktHolidayTable(exKey, holidaysOverride);
  const earlyCloses = mktEarlyCloseTable(exKey, holidaysOverride);
  const holidayName = mktIsOwn(holidays, p.dateKey) ? holidays[p.dateKey] : null;
  const sessions = mktTradingDaySessions(exKey, holidays, earlyCloses, p.dateKey, p.weekday);
  const earlyDay = sessions != null && mktIsOwn(earlyCloses, p.dateKey) ? true : false;
  let status = "closed";
  let label = holidayName ? "holiday" : sessions == null ? "weekend" : "overnight";
  if (sessions != null) {
    for (const s of sessions) {
      if (p.minuteOfDay >= s.start && p.minuteOfDay < s.end) {
        status = s.status;
        label = MKT_SESSION_LABELS[s.status];
        break;
      }
    }
  }
  const nb = mktNextBoundaryFor(exKey, holidays, earlyCloses, tz, p);
  const coveredThrough = mktHolidayCoverageEnd(exKey, holidaysOverride);
  const verified = coveredThrough == null ? false : p.dateKey <= coveredThrough;
  const nbDate = nb ? mktClockParts(nb.ms, tz) : null;
  return {
    exchange: exRaw,
    timezone: tz,
    status,
    sessionLabel: label,
    holidayName: holidayName || null,
    earlyClose: earlyDay,
    verified,
    /* 备注要说对原因（S8 审查 A-F5）：OTC 这类交易所本来就没有官方休市日历（coverage 留空），不是「日期超出假日表覆盖」 */
    calendarNote: verified ? null : (coveredThrough == null ? "no-official-holiday-calendar" : "holiday-calendar-out-of-range"),
    localDate: p.dateKey,
    localTime: mktClockHm(p),
    nextBoundaryMs: nb ? nb.ms : null,
    nextBoundaryKind: nb ? nb.kind : null,
    nextBoundaryVerified: nbDate != null && coveredThrough != null ? nbDate.dateKey <= coveredThrough : nb == null,
  };
}

/* 四地时钟：上海 / 香港 / 伦敦 / 纽约。 */
function mktGetGlobalClocks(nowMs) {
  const out = {};
  for (const ex of ["SSE", "HKEX", "LSE", "US"]) out[ex] = mktGetTradingClock(ex, nowMs);
  return out;
}

/* 内置假日表里某交易所在 [fromMs, toMs] 当地日期区间内的休市日（键 "YYYY-MM-DD" 的升序数组）。 */
function mktBuiltinHolidaysBetween(exchange, fromMs, toMs) {
  const exRaw = exchange == null ? "" : String(exchange).trim();
  const exKey = mktIsOwn(MKT_EXCHANGE_ALIASES, exRaw.toUpperCase());
  if (!exKey || exKey === "CRYPTO") return [];
  const holidays = MKT_HOLIDAYS[exKey] || {};
  const tz = MKT_EXCHANGE_TZ[exKey];
  const out = [];
  const start = mktClockParts(typeof fromMs === "number" && Number.isFinite(fromMs) ? fromMs : Date.now(), tz);
  const end = mktClockParts(typeof toMs === "number" && Number.isFinite(toMs) ? toMs : start, tz);
  if (!start || !end) return [];
  const cursor = new Date(Date.UTC(start.year, start.month - 1, start.day));
  const endKey = end.dateKey;
  for (let guard = 0; guard < 400 && cursor.toISOString().slice(0, 10) <= endKey; guard++) {
    const key = cursor.toISOString().slice(0, 10);
    if (mktIsOwn(holidays, key)) out.push(key);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

/* 上游交易日历与内置假日表交叉核对（R12「特殊休市」）：比较同一区间内两边的休市日。
 * 返回 { comparedFrom, comparedTo, builtinOnly:[日期], sourceOnly:[日期], mismatch }。
 * 只有上游给了合法日期数组才比；上游缺数据 → mismatch:false、checked:false（不把「没比」说成「一致」）。 */
function mktCrossCheckTradingCalendar(exchange, sourceHolidayDates, fromMs, toMs) {
  const exRaw = exchange == null ? "" : String(exchange);
  const from = typeof fromMs === "number" && Number.isFinite(fromMs) ? fromMs : Date.now();
  const to = typeof toMs === "number" && Number.isFinite(toMs) ? toMs : from + 30 * 24 * 3600e3;
  const builtin = mktBuiltinHolidaysBetween(exRaw, from, to);
  const list = Array.isArray(sourceHolidayDates)
    ? sourceHolidayDates.map((d) => (typeof d === "string" ? d.trim() : "")).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    : null;
  if (!list) return { checked: false, mismatch: false, comparedFrom: from, comparedTo: to, builtinOnly: [], sourceOnly: [], sourceCount: 0 };
  const srcSet = Object.create(null);
  for (const d of list) srcSet[d] = true;
  const biSet = Object.create(null);
  for (const d of builtin) biSet[d] = true;
  const p = mktClockParts(from, "UTC");
  const day0 = p ? p.dateKey : "";
  const inWindow = (d) => d >= day0;
  const builtinOnly = builtin.filter((d) => !srcSet[d]);
  const sourceOnly = list.filter((d) => !biSet[d] && inWindow(d)).sort();
  return {
    checked: true,
    mismatch: builtinOnly.length > 0 || sourceOnly.length > 0,
    comparedFrom: from,
    comparedTo: to,
    builtinOnly,
    sourceOnly,
    sourceCount: list.length,
  };
}

/* 事件临近动态 TTL（R11）：
 * 远期 >6h → 6h；6h≥Δ>1h → 15min；1h≥Δ>10min → 3min；Δ≤10min（含已到点 10min 内未公布）
 * → max(30s, providerMinIntervalMs||0)；已过点 >10min 未公布 → 15min；
 * 仅已公布事件（复核修订）→ 30min；无事件 → 6h。 */
function mktDynamicCalendarTtlMs(events, nowMs, providerMinIntervalMs) {
  const now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
  const list = Array.isArray(events) ? events : [];
  let haveAny = false;
  let publishedOnly = true;
  let nearest = null;
  for (const raw of list) {
    const e = raw == null || typeof raw !== "object" ? null : raw;
    if (!e) continue;
    const t = mktNum(e.scheduledAt);
    if (t == null) continue;
    haveAny = true;
    const st = e.status == null ? null : String(e.status);
    if (st === "released" || st === "revised") continue;
    publishedOnly = false;
    const delta = t - now;
    if (nearest == null || Math.abs(delta) < Math.abs(nearest)) nearest = delta;
  }
  if (!haveAny) return 6 * 3600e3;
  if (publishedOnly || nearest == null) return 30 * 60e3;
  const floorMs = Math.max(30e3, mktNum(providerMinIntervalMs) == null ? 0 : mktNum(providerMinIntervalMs));
  if (nearest < 0) return -nearest <= 10 * 60e3 ? floorMs : 15 * 60e3;
  if (nearest > 6 * 3600e3) return 6 * 3600e3;
  if (nearest > 60 * 60e3) return 15 * 60e3;
  if (nearest > 10 * 60e3) return 3 * 60e3;
  return floorMs;
}
