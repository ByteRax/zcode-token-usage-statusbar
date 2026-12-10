/* providers/12-builtin-calendar.cjs —— 内置央行会议日程源（零网络）。
 * 金十（上游 MCP-only）退役后，免 key 的官方经济日历缺口由本源兜底：只收录官方页面公布、且逐日核对过的
 * 央行议息日程，不出网、不抓取、不猜。核对记录（2026-12-09，均为官方页面直接取回）：
 *  - FOMC：federalreserve.gov/monetarypolicy/fomccalendars.htm（2026/2027 会议日；决议日＝两日会议第二天；
 *    带 * 的会议配套经济预测摘要 SEP；官方注明「每次会议日期在此前一次会议上确认前均为暂定」）
 *  - ECB：ecb.europa.eu/press/calendars/mgcgc/html/index.en.html（2026/2027 货币政策会议；决议日＝第二天）
 *  日期均已逐日核对；时刻则三家央行页面都没有列：FOMC 声明 14:00 美东、ECB 决议 14:15 / 新闻发布会 14:45
 *  中欧时间为各央行一贯安排，非取自所核对页面 → 这些事件 timeVerified:false（界面须标注「时刻为惯例」）。
 *  - BoE：bankofengland.co.uk/monetary-policy/upcoming-mpc-dates（2026/2027 公布日；官方页未列时刻，
 *    12:00 伦敦为央行惯例公布时间 → timeVerified:false）
 *  - BoJ：boj.or.jp/en/mopo/mpmsche_minu/index.htm（2026/2027 议息会议日及展望报告/意见摘要/纪要公布日；
 *    决议时刻不固定 → 全天事件；意见摘要与纪要 08:50、展望报告全文 14:00 为官方页所列）
 * 日程源没有公布值：actual/forecast/previous 恒 null；到点后 status="awaiting"，绝不伪造公布结果。
 * 覆盖截止日 MKT_BUILTIN_CAL_COVERAGE（含当日）；之外的日期不编造事件。 */
"use strict";

const MKT_BUILTIN_CAL_SOURCE = "builtin-calendar";
const MKT_BUILTIN_CAL_COVERAGE = "2027-12-31";   // 最后一个已收录事件所在日（当地日期）
const MKT_BUILTIN_CAL_MAX_EVENTS = 400;

/* 日程表：at＝[Y, M(1-12), D, hh, mm]，tz 为 IANA 时区；allDay 行 at 只取日期。 */
const MKT_BUILTIN_CAL_ROWS = [
  /* ---- FOMC 利率决议（14:00 America/New_York） ---- */
  { id: "fomc:2026-01-28", at: [2026, 1, 28, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议", en: "FOMC Rate Decision", sep: false },
  { id: "fomc:2026-03-18", at: [2026, 3, 18, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（含经济预测摘要）", en: "FOMC Rate Decision (with SEP)", sep: true },
  { id: "fomc:2026-04-29", at: [2026, 4, 29, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议", en: "FOMC Rate Decision", sep: false },
  { id: "fomc:2026-06-17", at: [2026, 6, 17, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（含经济预测摘要）", en: "FOMC Rate Decision (with SEP)", sep: true },
  { id: "fomc:2026-07-29", at: [2026, 7, 29, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议", en: "FOMC Rate Decision", sep: false },
  { id: "fomc:2026-09-16", at: [2026, 9, 16, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（含经济预测摘要）", en: "FOMC Rate Decision (with SEP)", sep: true },
  { id: "fomc:2026-10-28", at: [2026, 10, 28, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议", en: "FOMC Rate Decision", sep: false },
  { id: "fomc:2026-12-09", at: [2026, 12, 9, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（含经济预测摘要）", en: "FOMC Rate Decision (with SEP)", sep: true },
  { id: "fomc:2027-01-27", at: [2027, 1, 27, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-03-17", at: [2027, 3, 17, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-04-28", at: [2027, 4, 28, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-06-09", at: [2027, 6, 9, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-07-28", at: [2027, 7, 28, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-09-15", at: [2027, 9, 15, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-10-27", at: [2027, 10, 27, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-11-17", at: [2027, 11, 17, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },

  /* ---- 欧洲央行利率决议（14:15）与新闻发布会（14:45），Europe/Berlin ---- */
  { id: "ecb:2026-12-17", at: [2026, 12, 17, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2026-12-17", at: [2026, 12, 17, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-02-04", at: [2027, 2, 4, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-02-04", at: [2027, 2, 4, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-03-18", at: [2027, 3, 18, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-03-18", at: [2027, 3, 18, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-04-29", at: [2027, 4, 29, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-04-29", at: [2027, 4, 29, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-06-10", at: [2027, 6, 10, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-06-10", at: [2027, 6, 10, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-07-22", at: [2027, 7, 22, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-07-22", at: [2027, 7, 22, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-09-09", at: [2027, 9, 9, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-09-09", at: [2027, 9, 9, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-10-28", at: [2027, 10, 28, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-10-28", at: [2027, 10, 28, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-12-16", at: [2027, 12, 16, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-12-16", at: [2027, 12, 16, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },

  /* ---- 英国央行 Bank Rate 决议（公布日；时刻为惯例 12:00 伦敦，官方页未列 → timeVerified:false） ---- */
  { id: "boe:2026-12-17", at: [2026, 12, 17, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-02-04", at: [2027, 2, 4, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-03-18", at: [2027, 3, 18, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-04-29", at: [2027, 4, 29, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-06-17", at: [2027, 6, 17, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-07-29", at: [2027, 7, 29, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-09-16", at: [2027, 9, 16, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-11-04", at: [2027, 11, 4, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-12-16", at: [2027, 12, 16, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },

  /* ---- 日本央行议息会议（决议日全天事件，时刻不固定） ---- */
  { id: "boj:2026-12-18", at: [2026, 12, 18, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-so:2026-12-28", at: [2026, 12, 28, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-01-27", at: [2027, 1, 27, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-01-22", at: [2027, 1, 22, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-or:2027-01-22", at: [2027, 1, 22, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 4, zh: "日本央行经济·物价形势展望（展望报告）", en: "BoJ Outlook for Economic Activity and Prices", allDay: true },
  { id: "boj-so:2027-02-01", at: [2027, 2, 1, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-03-24", at: [2027, 3, 24, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-03-18", at: [2027, 3, 18, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-so:2027-03-29", at: [2027, 3, 29, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-05-07", at: [2027, 5, 7, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-04-28", at: [2027, 4, 28, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-or:2027-04-28", at: [2027, 4, 28, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 4, zh: "日本央行经济·物价形势展望（展望报告）", en: "BoJ Outlook for Economic Activity and Prices", allDay: true },
  { id: "boj-so:2027-05-12", at: [2027, 5, 12, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-06-16", at: [2027, 6, 16, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-06-11", at: [2027, 6, 11, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-so:2027-06-21", at: [2027, 6, 21, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-07-27", at: [2027, 7, 27, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-07-22", at: [2027, 7, 22, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-or:2027-07-22", at: [2027, 7, 22, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 4, zh: "日本央行经济·物价形势展望（展望报告）", en: "BoJ Outlook for Economic Activity and Prices", allDay: true },
  { id: "boj-so:2027-07-30", at: [2027, 7, 30, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-09-28", at: [2027, 9, 28, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-09-22", at: [2027, 9, 22, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-so:2027-10-01", at: [2027, 10, 1, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-11-04", at: [2027, 11, 4, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-10-29", at: [2027, 10, 29, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-or:2027-10-29", at: [2027, 10, 29, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 4, zh: "日本央行经济·物价形势展望（展望报告）", en: "BoJ Outlook for Economic Activity and Prices", allDay: true },
  { id: "boj-so:2027-11-09", at: [2027, 11, 9, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-12-22", at: [2027, 12, 22, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-12-17", at: [2027, 12, 17, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-so:2027-12-27", at: [2027, 12, 27, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
];

/* 行 → 事件（加载后一次性物化并冻结；墙钟→epoch 由 mktLocalToEpoch 按 IANA 时区精确换算，DST 自动跟随）。 */
function mktBuiltinCalBuild(nowMs) {
  const out = [];
  const seen = Object.create(null);
  for (const r of MKT_BUILTIN_CAL_ROWS) {
    if (!r || !Array.isArray(r.at) || r.at.length < 3 || typeof r.id !== "string" || seen[r.id]) continue;
    seen[r.id] = true;
    const at = r.allDay
      ? mktLocalToEpoch(r.at[0], r.at[1], r.at[2], 0, 0, r.tz)   // 全天事件：当地零点作日期标记
      : mktLocalToEpoch(r.at[0], r.at[1], r.at[2], r.at[3], r.at[4], r.tz);
    if (at == null) continue;
    out.push({
      id: r.id,
      sourceId: MKT_BUILTIN_CAL_SOURCE,
      scheduledAt: at,
      timezone: r.tz,
      allDay: r.allDay === true,
      timeVerified: !(r.allDay === true || r.timeUnverified === true || r.note === "official-page-lists-no-time" ||
        r.id.indexOf("fomc:") === 0),
      country: r.country,
      currency: r.currency,
      title: r.zh,
      titleEn: r.en,
      importance: r.imp,
      actual: null,
      forecast: null,
      previous: null,
      unit: null,
      status: at > nowMs ? "scheduled" : "awaiting",   // 日程源没有公布值：到点后 awaiting，不伪造
      affect: null,
      updatedAt: null,
      scopeNote: "official-schedule-only",
      tentative: r.zh.indexOf("（暂定）") >= 0 ? true : null,
    });
  }
  out.sort((a, b) => a.scheduledAt - b.scheduledAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

function mktBuiltinCalendarCreate() {
  /* 全局能力（instrumentIds: null），不用资产目录；零网络——execute 不触网。 */
  const manifest = {
    id: MKT_BUILTIN_CAL_SOURCE,
    version: "2026.12",
    authType: "none",
    priority: 1,                                   // 零成本且已核对：日历链首位
    attribution: "Official central bank meeting schedules (Federal Reserve, ECB, BoE, BoJ)",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "calendar.economic", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 0 } },
    ],
  };

  async function execute(request, call) {
    if (request.capability !== "calendar.economic") throw mktErr("unsupported", "builtin-calendar: capability not declared");
    const nowMs = call && typeof call.now === "number" && Number.isFinite(call.now) ? call.now : Date.now();
    const all = mktBuiltinCalBuild(nowMs);
    const params = request.params || {};
    const lo = provNum(params.fromMs);
    const hi = provNum(params.toMs);
    let events = all;
    if (lo != null || hi != null) {
      events = all.filter((e) => (lo == null || e.scheduledAt >= lo) && (hi == null || e.scheduledAt < hi));
    } else {
      events = all.filter((e) => e.scheduledAt >= nowMs - 30 * 24 * 3600e3);   // 无窗口：近 30 天起（范围过滤由服务层做）
    }
    if (events.length > MKT_BUILTIN_CAL_MAX_EVENTS) events = events.slice(0, MKT_BUILTIN_CAL_MAX_EVENTS);
    return {
      events,
      providerTimestamp: nowMs,
      warnings: ["official-schedule-no-values"],
      coverage: { through: MKT_BUILTIN_CAL_COVERAGE, sources: 4 },
    };
  }

  return {
    id: MKT_BUILTIN_CAL_SOURCE,
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor() { return null; },
    execute,
  };
}
