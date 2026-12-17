/* services/09-disclosure.cjs —— disclosure.list 通用有界分页列表服务（LeekFund 线 / 工作包 A05）。
 * 契约 §3 dataCenter 分节形状：{ list, date, rows, page{offset,limit,total}, sources, coverage }。
 * 数据流：入参校验 → deps.run（路由器入口，熔断/预算/并发闸一个不绕）单次取页 → 按子列表冻结映射表
 * 行归一 → 组信封。deps.run 由装配方注入（facade 传 router.run；本文件不持有引擎内部状态）。
 * 入参校验（错误码不新造——引擎 16 码表没有 invalid_input，桥层按契约把 invalid_data + detail 映射为
 * invalid-input，见契约「分节」行「未知 list 值 → invalid-input, detail:list」）：
 *   - date 可省（契约 §3 date?）：给了须 YYYY-MM-DD 真日期（2026-02-30 这类假日期会被 Date.UTC 悄悄
 *     滚成别的日子，双查拦下）；缺省＝解「最近已收盘的 SSE 交易日」（视图首拉不带 date，解出的日期
 *     随信封回读填输入框；大宗不带日期 filter 会回 68.7 万行全量，所以缺省也必须落到具体某天）；
 *     解不出/非法 → invalid_data + detail:"date"；
 *   - list 必须在契约 8 值枚举内（枚举外 → invalid_data + detail:"list"）；枚举内未实现的子列表
 *     （rzrq/gaoguan/xingu/zengfa/peigu/report）放行到路由层，由唯一在册源按 unsupported 收场，不在这里谎报；
 *   - limit 钳 1..50（缺省 20）、offset 钳 0..10000（缺省 0），钳制不报错。
 * 边界：一页一请求（total 只读上游 count，绝不翻页拉全量）；instrumentId 过滤未核实不透传（行内含
 * code 供客户端过滤）；单子列表失败独立信封（ok:false + 原 error，code 不改写）。 */
"use strict";

/* 子列表冻结枚举（契约 §2）与已实现子集（providers/01-admission「eastmoney-data」conditions 同口径）。 */
const SVC_DC_ENUM = ["lhb", "dazong", "rzrq", "gaoguan", "xingu", "zengfa", "peigu", "report"];
const SVC_DC_IMPLEMENTED = ["lhb", "dazong"];

/* 逐子列表行归一映射表（冻结）：归一名 → 上游字段（providers/17 白名单的子集，字段名从冒烟样本钉住：
 * goal-evidence run-001/S1/wire-samples/sp-6-lhb.txt / sp-6-dazong.txt）。值缺失 null 原样保留——
 * 「无值」是真数据形态，不补零不猜。 */
const SVC_DC_ROW_MAP = Object.create(null);
SVC_DC_ROW_MAP.lhb = {
  code: "SECUCODE", market: "MARKET", name: "SECURITY_NAME_ABBR", date: "TRADE_DATE",
  close: "CLOSE_PRICE", changeRate: "CHANGE_RATE", turnoverRate: "TURNOVERRATE", freeCap: "FREE_MARKET_CAP",
  dealAmt: "BILLBOARD_DEAL_AMT", buyAmt: "BILLBOARD_BUY_AMT", sellAmt: "BILLBOARD_SELL_AMT",
  netAmt: "BILLBOARD_NET_AMT", dealRatio: "DEAL_AMOUNT_RATIO", reason: "EXPLANATION",
  buySeat: "BUY_SEAT_NEW", sellSeat: "SELL_SEAT_NEW",
};
SVC_DC_ROW_MAP.dazong = {
  code: "SECUCODE", name: "SECURITY_NAME_ABBR", type: "SECURITY_TYPE", date: "TRADE_DATE",
  price: "DEAL_PRICE", volume: "DEAL_VOLUME", amount: "DEAL_AMT", premiumRatio: "PREMIUM_RATIO",
  buyer: "BUYER_NAME", seller: "SELLER_NAME", close: "CLOSE_PRICE", changeRate: "CHANGE_RATE",
};

const SVC_DC_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SVC_DC_OFFSET_MAX = 10000;
const SVC_DC_LIMIT_MAX = 50;
const SVC_DC_LIMIT_DEFAULT = 20;

/* ---------- 缺省日期：最近已收盘的 SSE 交易日（date 缺省时用） ----------
 * 当天是交易日且已过收盘线（取当日最后一段 open 的 end，SSE＝15:00）→ 当天；否则向前扫最近的
 * 交易日（周末与内置假日表跳过，SSE 覆盖至 2027-12-31）。盘中不给当天——龙虎榜/大宗按日披露，
 * 收盘前查当天必空。解不出（钟面异常/扫尽 400 日）回 ""，由调用方按原必填口径拒绝，不硬猜日期。 */
function svcDcDefaultDate(nowMs) {
  const now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
  const p = mktClockParts(now, MKT_EXCHANGE_TZ.SSE);
  if (!p) return "";
  const holidays = mktHolidayTable("SSE", null);
  const earlyCloses = mktEarlyCloseTable("SSE", null);
  const sessions = mktTradingDaySessions("SSE", holidays, earlyCloses, p.dateKey, p.weekday);
  if (sessions != null) {
    let close = null;
    for (const s of sessions) {
      if (s.status === "open" && (close == null || s.end > close)) close = s.end;
    }
    if (close != null && p.minuteOfDay >= close) return p.dateKey;
  }
  let y = p.year;
  let mo = p.month;
  let d = p.day;
  for (let i = 0; i < 400; i++) {
    d--;
    if (d < 1) {
      mo--;
      if (mo < 1) { mo = 12; y--; }
      d = mktDaysInMonth(y, mo);
    }
    const key = (y < 0 ? "-" : "") + String(Math.abs(y)).padStart(4, "0") + "-" + String(mo).padStart(2, "0") + "-" + String(d).padStart(2, "0");
    if (mktTradingDaySessions("SSE", holidays, earlyCloses, key, ((mktUtcWeekdayOf(y, mo, d) + 6) % 7) + 1) != null) return key;
  }
  return "";
}

function mktCreateDisclosureService(deps) {
  const run = deps && typeof deps.run === "function" ? deps.run : null;
  if (!run) throw mktErr("unconfigured", "disclosure service: deps.run (router) required");

  /* 整数钳取：非有限数回缺省（钳制不报错）。 */
  function clampInt(v, lo, hi, dflt) {
    const n = Math.floor(Number(v));
    return v != null && v !== "" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  }

  /* 入参不合法的统一出口：invalid_data + detail（桥层映射 invalid-input, detail:<键>）。 */
  function invalid(detail) {
    return { ok: false, error: mktErr("invalid_data", "disclosure: invalid " + detail, { detail }) };
  }

  async function list(q, opts) {
    const query = q == null ? {} : q;
    /* date 可省（契约 §3 date?）：给了按真日期校验（假日期会被 Date.UTC 悄悄滚成别的日子，双查拦下）；
     * 缺省解「最近已收盘的 SSE 交易日」，解出值回填后走同一校验（恒过）；解不出仍按 invalid:"date" 拒绝。 */
    let date = typeof query.date === "string" ? query.date : "";
    if (date === "") date = svcDcDefaultDate(opts && opts.nowMs);
    const m = SVC_DC_DATE_RE.exec(date);
    const asDay = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
    if (!asDay || asDay.getUTCMonth() !== Number(m[2]) - 1 || asDay.getUTCDate() !== Number(m[3])) return invalid("date");
    if (typeof query.list !== "string" || SVC_DC_ENUM.indexOf(query.list) < 0) return invalid("list");
    const limit = clampInt(query.limit, 1, SVC_DC_LIMIT_MAX, SVC_DC_LIMIT_DEFAULT);
    const offset = clampInt(query.offset, 0, SVC_DC_OFFSET_MAX, 0);
    let routed;
    try {
      routed = await run({ capability: "disclosure.list", instrumentId: null, params: { list: query.list, date, limit, offset } });
    } catch (e) {
      return { ok: false, error: e instanceof MarketError ? e : mktErr("network", "disclosure: router failed") };
    }
    if (!routed || routed.ok !== true) {
      /* 单子列表失败独立信封：原 error 透传（code 不改写），回退链原样带出。 */
      return {
        ok: false,
        error: routed && routed.error ? routed.error : mktErr("unavailable", "disclosure: no source"),
        fallbackFrom: routed && Array.isArray(routed.fallbackFrom) ? routed.fallbackFrom.slice() : [],
      };
    }
    const payload = routed.payload && typeof routed.payload === "object" ? routed.payload : {};
    const rawRows = Array.isArray(payload.rows) ? payload.rows : [];
    const map = mktIsOwn(SVC_DC_ROW_MAP, query.list);
    const rows = [];
    /* 未实现子列表拿不到 ok payload（唯一在册源对它们抛 unsupported），map 缺失按空行集收场即可达处。 */
    for (const r of map ? rawRows : []) {
      const src = r == null || typeof r !== "object" ? {} : r;
      const out = {};
      for (const k of Object.keys(map)) out[k] = src[map[k]] === undefined ? null : src[map[k]];
      rows.push(out);
    }
    const total = typeof payload.total === "number" && Number.isFinite(payload.total) ? payload.total : null;
    return {
      ok: true,
      list: query.list,
      date,
      rows,
      page: { offset, limit, total },
      sources: routed.providerId != null ? [routed.providerId] : [],
      coverage: { lists: SVC_DC_IMPLEMENTED.slice() },   // 覆盖口径 = 本服务已实现子列表（如实，不冒充全 8 类）
    };
  }

  return { list, implemented: SVC_DC_IMPLEMENTED.slice(), rowMap: SVC_DC_ROW_MAP };
}
