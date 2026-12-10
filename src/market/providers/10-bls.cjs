/* providers/10-bls.cjs —— 美国劳工统计局（BLS）官方发布日程源（公开免 key）。
 * 【准入状态 BLOCKED】2026-12-09 主代理实测：bls.ics 对非浏览器客户端返回 HTTP 403（Akamai
 * "Access Denied"；标识型 UA 与 curl 默认 UA 均被拒）。适配器保留为候选实现，准入登记表置
 * BLOCKED、默认配置关闭——绝不靠伪装浏览器 UA 绕过上游访问控制。解除 BLOCKED 需取得上游对
 * 程序化访问的许可或官方机器可读端点，并留存真实 smoke。
 * 端点：GET https://www.bls.gov/schedule/news_release/bls.ics（iCalendar / RFC 5545）。
 * 只有官方「日程表」：没有实际值/预期值/前值，也没有一致预期——actual/forecast/previous
 * 一律 null，warnings 带 "official-schedule-no-consensus"，事件标 scopeNote 表明口径。
 * DTSTART 反解：UTC 结尾 Z 直解；TZID=America/New_York 用 Intl.DateTimeFormat 反解精确
 * UTC epoch ms（EST/EDT 自动跟随 IANA 时区数据，绝不硬编码 -5/-4）；VALUE=DATE 全天事件
 * 取 UTC 零点作日期标记。其它 TZID / 浮动时间不支持 → 丢弃该事件（fail-closed，不猜）。
 * importance 只按 BLS 官方标题明确分类：CPI/就业报告/nonfarm → 5，PPI/JOLTS/实际收入/进出口
 * 物价 → 4，其余官方发布 → 3；标题缺失不猜，仍按官方发布记 3。
 * 免 key 源：401/403 视为反爬（provWrapErr 归 http 瞬败），错误不区分 auth。 */
"use strict";

const PROV_BLS_URL = "https://www.bls.gov/schedule/news_release/bls.ics";
const PROV_BLS_TZ = "America/New_York";
const PROV_BLS_COUNTRY = "美国";
/* BLS 对无人识别的客户端限流：带可识别 UA 的礼貌抓取（403 时按 http 瞬败，不冻结无凭据档）。 */
const PROV_BLS_UA = "raxbox-market-engine/4.0";
const PROV_BLS_IMP5_RE = /consumer price index|\bcpi\b|employment situation|nonfarm/i;
const PROV_BLS_IMP4_RE = /producer price|\bppi\b|jolts|job openings|real earnings|import and export price/i;

let provBlsTzFmt = null;   // 懒建 Intl.DateTimeFormat 缓存（加载期零副作用，同 core/03-time.cjs）

/* NY 时区的墙钟分解（en-US + formatToParts；hour 归 0–23 防旧 ICU 的 24 点表示）。 */
function provBlsParts(ms) {
  if (!provBlsTzFmt) {
    provBlsTzFmt = new Intl.DateTimeFormat("en-US", {
      timeZone: PROV_BLS_TZ, hour12: false,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
  }
  const out = { y: 1970, mo: 1, d: 1, h: 0, mi: 0, s: 0 };
  const parts = provBlsTzFmt.formatToParts(new Date(ms));
  for (const q of parts) {
    if (q.type === "year") out.y = Number(q.value);
    else if (q.type === "month") out.mo = Number(q.value);
    else if (q.type === "day") out.d = Number(q.value);
    else if (q.type === "hour") out.h = Number(q.value) % 24;
    else if (q.type === "minute") out.mi = Number(q.value);
    else if (q.type === "second") out.s = Number(q.value);
  }
  return out;
}

/* 该时刻的 NY 时区偏移（毫秒，东正西负）。秒级对齐，避免亚秒残差。 */
function provBlsZoneOffsetMs(ms) {
  const t = Math.floor((ms == null ? 0 : ms) / 1000) * 1000;
  const p = provBlsParts(t);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - t;
}

/* NY 墙钟时刻 → 精确 UTC epoch ms。先按「当作 UTC」求偏移再回代，偏移不一致（跨 DST 边界）
 * 时用回代后的偏移再解一次即收敛；纽约的 DST 切换发生在 02:00–03:00 本地，午夜不落在跳变缝里。 */
function provBlsNyWallToMs(y, mo, d, h, mi, s) {
  const naive = Date.UTC(y, mo - 1, d, h, mi, s);
  const off = provBlsZoneOffsetMs(naive);
  const t = naive - off;
  const off2 = provBlsZoneOffsetMs(t);
  return off2 === off ? t : naive - off2;
}

/* 含某时刻的 NY 市场日的本地零点 epoch ms（DST 日按真实日长，不用 86400e3 硬算）。 */
function provBlsDayStartMs(ms) {
  const p = provBlsParts(ms);
  const noon = Date.UTC(p.y, p.mo - 1, p.d, 12);
  const off = provBlsZoneOffsetMs(noon);
  const t = Date.UTC(p.y, p.mo - 1, p.d) - off;
  const off2 = provBlsZoneOffsetMs(t);
  return off2 === off ? t : Date.UTC(p.y, p.mo - 1, p.d) - off2;
}

/* 从 now 所在 NY 市场日起的 count 个连续零点。步进 +26h 保证跨过任意长度的市场日
 * （DST 致 23–25h）都落到下一个市场日内，再锚到该日零点。 */
function provBlsDayBoundaries(nowMs, count) {
  const out = [provBlsDayStartMs(nowMs)];
  for (let i = 1; i < count; i++) out.push(provBlsDayStartMs(out[i - 1] + 26 * 3600e3));
  return out;
}

/* 重要性映射（只认 BLS 官方标题的明确分类，不加启发式）。 */
function provBlsImportanceOf(title) {
  const s = String(title == null ? "" : title);
  if (PROV_BLS_IMP5_RE.test(s)) return 5;
  if (PROV_BLS_IMP4_RE.test(s)) return 4;
  return 3;
}

/* iCalendar 文本转义还原（TEXT 规则）：\\n 换行、\\, 与 \\; 还原、\\\\ 还原反斜杠。 */
function provIcsUnescape(v) {
  return String(v == null ? "" : v)
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

/* DTSTART 属性 → epoch ms；三种受支持形态之外的（其它 TZID、浮动时间）返回 null，不猜。 */
function provBlsParseDtstart(propName, value) {
  const v = String(value == null ? "" : value).trim();
  if (!v) return null;
  let m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i.exec(v);
  if (m) return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  let tzid = null;
  let isDate = false;
  const segs = String(propName == null ? "" : propName).split(";");
  for (let k = 1; k < segs.length; k++) {
    const eq = segs[k].indexOf("=");
    if (eq < 0) continue;
    const pk = segs[k].slice(0, eq).trim().toUpperCase();
    const pv = segs[k].slice(eq + 1).trim().replace(/^"|"$/g, "");
    if (pk === "TZID") tzid = pv;
    else if (pk === "VALUE" && pv.toUpperCase() === "DATE") isDate = true;
  }
  if (isDate || /^\d{8}$/.test(v)) {
    const md = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    if (!md) return null;
    return Date.UTC(Number(md[1]), Number(md[2]) - 1, Number(md[3]));   // 全天事件：UTC 零点日期标记
  }
  if (tzid != null && tzid.toLowerCase() === PROV_BLS_TZ.toLowerCase()) {
    const mt = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(v);
    if (!mt) return null;
    return provBlsNyWallToMs(Number(mt[1]), Number(mt[2]), Number(mt[3]), Number(mt[4]), Number(mt[5]), Number(mt[6]));
  }
  return null;
}

/* 零依赖 iCalendar（RFC 5545）解析器：先展开折行（CRLF/‘n + 空白续行），逐个提取
 * BEGIN:VEVENT … END:VEVENT 块，抽 UID / SUMMARY / DESCRIPTION / DTSTART。
 * 返回 [{ uid, summary, description, dtstart }]；dtstart 为 epoch ms 或 null（不可解/不支持）。 */
function provParseIcsEvents(text) {
  const unfolded = String(text == null ? "" : text).replace(/\r?\n[ \t]/g, "");
  const lines = unfolded.split(/\r?\n/);
  const events = [];
  let cur = null;
  for (const line of lines) {
    if (/^BEGIN:VEVENT\s*$/i.test(line)) { cur = { uid: null, summary: null, description: null, dtstart: null, dtstartProp: null, dtstartRaw: null }; continue; }
    if (/^END:VEVENT\s*$/i.test(line)) {
      if (cur) {
        cur.dtstart = cur.dtstartRaw != null ? provBlsParseDtstart(cur.dtstartProp, cur.dtstartRaw) : null;
        events.push({ uid: cur.uid, summary: cur.summary, description: cur.description, dtstart: cur.dtstart });
      }
      cur = null;
      continue;
    }
    if (!cur) continue;
    const i = line.indexOf(":");
    if (i < 0) continue;
    const name = line.slice(0, i);
    const value = line.slice(i + 1);
    const base = name.split(";")[0].trim().toUpperCase();
    if (base === "UID") cur.uid = value.trim() !== "" ? value.trim() : null;
    else if (base === "SUMMARY") cur.summary = provIcsUnescape(value).trim();
    else if (base === "DESCRIPTION") cur.description = provIcsUnescape(value).trim();
    else if (base === "DTSTART") { cur.dtstartProp = name; cur.dtstartRaw = value; }
  }
  return events;
}

/* ---------- BLS 源适配器（manifest 声明 + execute 统一签名） ---------- */

function mktBlsCreate(instruments) {
  /* 全局能力（instrumentIds: null），不用资产目录；参数仅为注册表统一签名保留。 */
  void instruments;
  const manifest = {
    id: "bls",
    version: "2026.12",
    authType: "none",
    priority: null,
    attribution: "U.S. Bureau of Labor Statistics",
    admission: "BLOCKED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "calendar.economic", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
    ],
  };

  async function execute(request, call) {
    if (request.capability !== "calendar.economic") throw mktErr("unsupported", "bls: capability not declared");
    const nowMs = call.now != null ? call.now : Date.now();
    let res;
    try {
      res = await call.transport.fetch(PROV_BLS_URL, { method: "GET", headers: { "User-Agent": PROV_BLS_UA }, limitBytes: 1024 * 1024 }, call);
    } catch (e) { throw provWrapErr(e, "bls", "calendar.economic"); }
    const rows = provParseIcsEvents(provDecodeUtf8(res.bytes));
    /* 过滤（core 已按白名单校验参数）：range 按纽约市场日切窗；minImportance 下限；keyword
     * 大小写不敏感匹配 title/country。dtstart 不可解的行没有时间位，直接丢弃（不猜）。 */
    const params = request.params || {};
    let winStart = null;
    let winEnd = null;
    if (params.range === "today" || params.range === "tomorrow" || params.range === "week") {
      const b = provBlsDayBoundaries(nowMs, 8);
      if (params.range === "today") { winStart = b[0]; winEnd = b[1]; }
      else if (params.range === "tomorrow") { winStart = b[1]; winEnd = b[2]; }
      else { winStart = b[0]; winEnd = b[7]; }   // week：今起 7 个市场日
    }
    const minImp = params.minImportance != null ? Number(params.minImportance) : null;
    const kw = params.keyword != null && String(params.keyword).trim() !== "" ? String(params.keyword).trim().toLowerCase() : null;
    const events = [];
    for (const row of rows) {
      if (row.dtstart == null) continue;
      const summary = row.summary != null && row.summary !== "" ? row.summary : null;
      const importance = provBlsImportanceOf(summary);
      if (winStart != null && (row.dtstart < winStart || row.dtstart >= winEnd)) continue;
      if (minImp != null && (importance == null || importance < minImp)) continue;
      if (kw != null) {
        const hay = ((summary == null ? "" : summary) + "\n" + PROV_BLS_COUNTRY).toLowerCase();
        if (hay.indexOf(kw) < 0) continue;
      }
      events.push({
        id: "bls:" + (row.uid != null ? row.uid : provStableHash(row.dtstart + "|" + (summary == null ? "" : summary))),
        sourceId: "bls",
        scheduledAt: row.dtstart,
        timezone: PROV_BLS_TZ,
        country: PROV_BLS_COUNTRY,
        title: summary,
        importance,
        actual: null,
        forecast: null,
        previous: null,
        unit: null,
        status: row.dtstart > nowMs ? "scheduled" : "awaiting",   // 日程源没有实际值：过期未回填按 awaiting
        affect: null,
        updatedAt: null,
        scopeNote: "official-schedule-only",
      });
    }
    events.sort((a, b) => a.scheduledAt - b.scheduledAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { events, providerTimestamp: nowMs, warnings: ["official-schedule-no-consensus"] };
  }

  return {
    id: "bls",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor() { return null; },
    execute,
  };
}
