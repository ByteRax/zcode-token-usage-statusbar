/* core/03-time.cjs —— 时间工具：引擎内部一律 epoch ms UTC；交易日按资产目录声明的
 * 市场时区（OTC 按 UTC 日切）；日预算换日锚点是 UTC+8 自然日 0 点。 */
"use strict";

/* 北京时间 0 点的毫秒数（日预算换日用；熔断不再依赖它——quota 暂停到明确恢复）。 */
function mktNextBjMidnight(now) {
  const ms = now == null ? Date.now() : now;
  return Math.floor((ms + 8 * 3600e3) / 86400e3) * 86400e3 - 8 * 3600e3 + 86400e3;
}

/* 北京时间 "YYYY-MM-DD HH:mm" / "YYYY-MM-DD" */
function mktBjStamp(ms) {
  return new Date((ms == null ? Date.now() : ms) + 8 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
}
function mktBjDay(ms) {
  return mktBjStamp(ms).slice(0, 10);
}

/* 北京时间日期串 + 时刻串 → epoch ms；"2026-12-04" / "2026/12/04" + "HH:mm[:ss]"。
 * 解析失败返回 null，绝不猜。 */
function mktParseBeijingTime(datePart, timePart) {
  const d = String(datePart == null ? "" : datePart).trim().replace(/\//g, "-");
  const t = String(timePart == null ? "" : timePart).trim();
  const md = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  const mt = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (!md || !mt) return null;
  return Date.UTC(Number(md[1]), Number(md[2]) - 1, Number(md[3]), Number(mt[1]) - 8, Number(mt[2]), Number(mt[3] || 0));
}

/* 腾讯 qt[30] 形如 YYYYMMDDHHMMSS → epoch ms（北京时间）。 */
function mktParseBeijingCompact(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(s == null ? "" : s).trim());
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]) - 8, Number(m[5]), Number(m[6]));
}

let mktTzFormatters = null;   // 懒建 Intl.DateTimeFormat 缓存（加载期零副作用）
function mktTimezoneDate(epochMs, timezone) {
  if (epochMs == null) return null;
  const tz = timezone == null || timezone === "" ? "UTC" : String(timezone);
  try {
    if (!mktTzFormatters) mktTzFormatters = Object.create(null);
    let fmt = mktTzFormatters[tz];
    if (!fmt) {
      fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
      mktTzFormatters[tz] = fmt;
    }
    return fmt.format(new Date(epochMs));   // en-CA → "YYYY-MM-DD"
  } catch (e) {
    /* 时区不存在或 ICU 缺席：OTC/UTC 语义回退 UTC 日切，绝不抛未捕获异常 */
    return new Date(epochMs + (tz === "UTC" ? 0 : 0)).toISOString().slice(0, 10);
  }
}

/* tradingDate：按资产目录声明的市场时区日切；OTC（timezone=UTC）按 UTC。 */
function mktTradingDate(timezone, epochMs) {
  return mktTimezoneDate(epochMs, timezone);
}
