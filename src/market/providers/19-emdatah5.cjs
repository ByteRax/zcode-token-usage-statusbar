/* providers/19-emdatah5.cjs —— 东财牛熊风向标源适配器（加固轮 LF-065 涨跌家数 / LF-070 热点主题）。
 * 契约依据＝specs/market-leekfund-contracts.md §2「market.breadth」行与 §3「market 分节 breadthMarket 块」；
 * 准入登记＝providers/01-admission.cjs「eastmoney-emdatah5」条（2026-12-16 APPROVED、默认关闭）。
 * 端点（P3 受控冒烟实证，goal-evidence leekfund-v2-20261216/run-002/S3/wire-samples3/）：
 *   GET https://emdatah5.eastmoney.com/dc/NXFXB/GetUpDownData   → 涨跌家数（真样本 emdatah5-updown.txt）
 *   GET https://emdatah5.eastmoney.com/dc/NXFXB/GetHotTheme     → 热点主题（真样本 emdatah5-hottheme.txt）
 * 线上形态（冒烟钉死）：HTTP 200 + Content-Type text/html，但响应体是 JSON 数组——按内容解析，
 * Content-Type 不校验（形态漂移由内容守卫兜住）。robots.txt 404（无禁抓声明）。
 * 冻结语义（不许猜）：
 *  - breadth 只取 [0] 的 time/up/down（数字；数值串按 provNum 收）。flat 无总数依据恒 null；
 *    limitUp/limitDown 恒 null——GetUpDownData 的 t/tn/b 与 rn/rp 族字段语义未解（上游组件快照缺失，
 *    run-001/S0/upstream-src/dc-nxfxb-index.tsx 只渲染了标题），不冒充涨跌停家数，coverage.note 写明。
 *  - asOf = time 串（"2026-12-16 16:12:03" 北京墙钟）转 epoch ms（Asia/Shanghai 固定 +08:00）；
 *    解析严格：正则 + Date.UTC 回读双查，滚日（2026-02-30 类）一律 parse。
 *  - hotTheme 行字段经上游渲染代码确证：CategoryCode/CategoryName/CZDF（类目涨跌幅）/SecurityCode/
 *    SecurityName/SZDF（领涨股涨跌幅）。TableName/TotalPage/ConsumeMSecond/SplitSymbol/FieldName 不透传；
 *    上游无分页参数证据（services 快照缺失）——不猜页参，全量返回由服务层切片。
 * fail-closed：顶层非数组 / 空数组 / [0] 非对象 / Data 非数组或空 / up·down·CZDF 非数值 /
 * 时间不可解析 → parse（整体）；行内其余字段类型垃圾 → 该行作废（SZDF 非数值归 null，是
 * 冻结语义「szdf(数字|null)」不是漂移）；全部行作废 → parse「no usable rows」。
 * 健康判断：本源无 success 信封——JSON 解析成功即业务成功，解析失败按 parse（瞬态），不当网络错。 */
"use strict";

const PROV_EM_BASE = "https://emdatah5.eastmoney.com/dc/NXFXB";
const PROV_EM_UPDOWN_URL = PROV_EM_BASE + "/GetUpDownData";
const PROV_EM_HOTTHEME_URL = PROV_EM_BASE + "/GetHotTheme";
/* 北京墙钟（Asia/Shanghai，1991 年起固定 +08:00 无夏令时）"YYYY-MM-DD HH:mm:ss" → epoch ms。 */
const PROV_EM_TIME_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;

function provEmBjTimeMs(s) {
  const m = PROV_EM_TIME_RE.exec(String(s == null ? "" : s));
  if (!m) return null;
  const y = +m[1], mo = +m[2] - 1, d = +m[3], h = +m[4], mi = +m[5], se = +m[6];
  const ms = Date.UTC(y, mo, d, h, mi, se) - 8 * 3600 * 1000;   // 北京墙钟 → epoch
  const back = new Date(ms + 8 * 3600 * 1000);                  // 回读核对：拒绝 Date.UTC 滚日
  return (back.getUTCFullYear() === y && back.getUTCMonth() === mo && back.getUTCDate() === d &&
    back.getUTCHours() === h && back.getUTCMinutes() === mi && back.getUTCSeconds() === se) ? ms : null;
}

/* GetUpDownData[0] → 广度快照（冻结形状）。up/down 非有限数、time 不可解析 → parse（fail-closed）。 */
function provEmBreadthParse(body) {
  if (!Array.isArray(body) || !body.length) {
    throw mktErr("parse", "eastmoney-emdatah5 breadth: unexpected envelope");
  }
  const row = body[0];
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    throw mktErr("parse", "eastmoney-emdatah5 breadth: row is not an object");
  }
  const up = provNum(row.up);
  const down = provNum(row.down);
  const asOf = provEmBjTimeMs(row.time);
  if (up == null || down == null) throw mktErr("parse", "eastmoney-emdatah5 breadth: up/down not numeric");
  if (asOf == null) throw mktErr("parse", "eastmoney-emdatah5 breadth: time unparseable");
  /* flat 无总数依据恒 null；limitUp/limitDown/amountTotal 恒 null（t/tn/b 与 rn/rp 族语义未解，不冒充）。 */
  return {
    up,
    down,
    flat: null,
    limitUp: null,
    limitDown: null,
    amountTotal: null,
    asOf,
    coverage: {
      note: "t/tn/b/rn*/rp* 字段语义未解（上游组件快照缺失），不冒充涨跌停家数；flat 无总数依据恒 null",
    },
  };
}

/* GetHotTheme[0].Data → 热点主题行（白名单投影）。行关键字段（CategoryCode/CategoryName/CZDF/
 * SecurityCode/SecurityName）缺或类型垃圾 → 该行作废；SZDF 非数值 → null（冻结语义 数字|null）。 */
function provEmHotThemeRows(arr) {
  const rows = [];
  for (const raw of arr) {
    const o = raw != null && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
    if (!o) continue;
    const categoryCode = typeof o.CategoryCode === "string" && o.CategoryCode !== "" ? o.CategoryCode : null;
    const categoryName = typeof o.CategoryName === "string" && o.CategoryName !== "" ? o.CategoryName : null;
    const changePercent = provNum(o.CZDF);
    const securityCode = typeof o.SecurityCode === "string" && o.SecurityCode !== "" ? o.SecurityCode : null;
    const securityName = typeof o.SecurityName === "string" && o.SecurityName !== "" ? o.SecurityName : null;
    if (categoryCode == null || categoryName == null || changePercent == null ||
      securityCode == null || securityName == null) continue;    // 关键字段垃圾：行作废，不连坐整表
    rows.push({
      categoryCode,
      categoryName,
      changePercent,
      securityCode,
      securityName,
      szdf: provNum(o.SZDF),
    });
  }
  return rows;
}

function provEmHotThemeParse(body) {
  if (!Array.isArray(body) || !body.length) {
    throw mktErr("parse", "eastmoney-emdatah5 hotTheme: unexpected envelope");
  }
  const head = body[0];
  if (!head || typeof head !== "object" || Array.isArray(head) || !Array.isArray(head.Data) || !head.Data.length) {
    throw mktErr("parse", "eastmoney-emdatah5 hotTheme: Data is not a non-empty array");
  }
  const rows = provEmHotThemeRows(head.Data);
  if (!rows.length) throw mktErr("parse", "eastmoney-emdatah5 hotTheme: no usable rows");
  /* 端点无机器可读时刻（冒烟样本全字段核对）：asOf 如实 null，不拿取数时刻冒充。 */
  return { rows, asOf: null };
}

function mktEmdatah5Create(instruments) {   // instruments 未用：两能力都是全局快照，不挂资产目录
  const manifest = {
    id: "eastmoney-emdatah5",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY["eastmoney-emdatah5"],
    attribution: "东方财富（牛熊风向标）",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "market.breadth", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 64 * 1024 } },
      { capability: "market.hotTheme", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
    ],
  };

  async function execute(request, call) {
    const cap = request.capability;
    try {
      if (cap !== "market.breadth" && cap !== "market.hotTheme") {
        throw mktErr("unsupported", "eastmoney-emdatah5: capability not declared");
      }
      const url = cap === "market.breadth" ? PROV_EM_UPDOWN_URL : PROV_EM_HOTTHEME_URL;
      const limitBytes = cap === "market.breadth" ? 64 * 1024 : 256 * 1024;
      const res = await call.transport.fetch(url, { method: "GET", limitBytes }, call);
      const body = provParseJson(provDecodeUtf8(res.bytes), "eastmoney-emdatah5 " + cap + " JSON 解析失败");
      /* 错误页（robots 404 同款 HTML）在这里被 provParseJson 拒 → parse；响应体是 JSON 数组才继续。 */
      return cap === "market.breadth"
        ? provEmBreadthParse(body)
        : provEmHotThemeParse(body);
    } catch (e) {
      /* provWrapErr 对 MarketError 原样放行：parse 不折算成 network（健康判断口径）。 */
      throw provWrapErr(e, "eastmoney-emdatah5", cap);
    }
  }

  return {
    id: "eastmoney-emdatah5",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    execute,
  };
}
