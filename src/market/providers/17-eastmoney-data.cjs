/* providers/17-eastmoney-data.cjs —— 东方财富数据中心源适配器（LeekFund 线 LK-06 / 工作包 A05）。
 * 契约依据＝specs/market-leekfund-contracts.md §2「disclosure.list」行与 §3「dataCenter」分节；
 * 准入登记＝providers/01-admission.cjs「eastmoney-data」条（2026-12-16 APPROVED、默认关闭）。
 * 端点（受控冒烟实证，goal-evidence run-001/S1/wire-samples/sp-6-lhb.txt / sp-6-dazong.txt / sp-6-rzrq.txt）：
 *   GET https://datacenter-web.eastmoney.com/api/data/v1/get
 *       ?reportName=<名>&columns=ALL&source=WEB&client=WEB&filter=(<字段>='<日期>')&pageSize=<n>&pageNumber=<p>
 *   lhb    → RPT_DAILYBILLBOARD_DETAILSNEW（filter 按 TRADE_DATE；2026-12-15 实测 85 行 / 17 页）
 *   dazong → RPT_DATA_BLOCKTRADE（filter 必须带日期：冒烟不带 filter 回 68.7 万行全量，生产一律带）
 * 健康判断看信封 success 字段（sp-6-rzrq 实证）：HTTP 200 只算传输成功；success:false + code:9501
 * 是业务错（报表名无效或缺必填参数）→ invalid_data（detail=upstream-<code>），绝不当网络成功。
 * 只实现冒烟通过的 lhb / dazong 两个子列表；rzrq / gaoguan / xingu（9501）与 zengfa / peigu / report
 * （形态未核实）不实现不声明——请求它们按 unsupported 收场，路由层自然不可用（契约能力门同口径）。
 * 行只取冻结字段白名单（字段名从冒烟样本钉住），值缺失 null；分页游标 = date + pageNumber：
 * pageSize = limit 钳 1..50，pageNumber = floor(offset/pageSize)+1，页内按 offset%pageSize 裁头，
 * rows 恰为 [offset, offset+limit) 窗口；total 只读上游 count，绝不翻页拉全量。 */
"use strict";

const PROV_DC_URL = "https://datacenter-web.eastmoney.com/api/data/v1/get";
const PROV_DC_PAGE_MAX = 50;
const PROV_DC_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/* 子列表 → reportName + 日期过滤字段 + 上游字段白名单（全部从冒烟样本 dataFields 冻结，未列字段不透传）。 */
const PROV_DC_LISTS = Object.create(null);
PROV_DC_LISTS.lhb = {
  reportName: "RPT_DAILYBILLBOARD_DETAILSNEW",
  dateField: "TRADE_DATE",
  fields: ["SECUCODE", "SECURITY_CODE", "SECURITY_NAME_ABBR", "TRADE_DATE", "MARKET", "CLOSE_PRICE", "CHANGE_RATE",
    "TURNOVERRATE", "FREE_MARKET_CAP", "BILLBOARD_DEAL_AMT", "BILLBOARD_BUY_AMT", "BILLBOARD_SELL_AMT",
    "BILLBOARD_NET_AMT", "DEAL_AMOUNT_RATIO", "EXPLANATION", "BUY_SEAT_NEW", "SELL_SEAT_NEW"],
};
PROV_DC_LISTS.dazong = {
  reportName: "RPT_DATA_BLOCKTRADE",
  dateField: "TRADE_DATE",
  fields: ["SECUCODE", "SECURITY_CODE", "SECURITY_NAME_ABBR", "SECURITY_TYPE", "TRADE_DATE", "DEAL_PRICE",
    "DEAL_VOLUME", "DEAL_AMT", "PREMIUM_RATIO", "BUYER_NAME", "SELLER_NAME", "CLOSE_PRICE", "CHANGE_RATE"],
};

/* 整数钳取（与 provHtClamp 同语义）：非有限数回缺省。 */
function provDcClamp(v, lo, hi, dflt) {
  const n = Math.floor(Number(v));
  return v != null && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}

/* 上游行 → 白名单行：空串与非有限数归 null，其余形态（null / undefined / 嵌套结构）一律 null——
 * 「无值」按未知如实给 null，不补零不猜。 */
function provDcPickRow(row, fields) {
  const src = row == null || typeof row !== "object" ? {} : row;
  const out = {};
  for (const f of fields) {
    const v = src[f];
    if (typeof v === "string") out[f] = v === "" ? null : v;
    else if (typeof v === "number") out[f] = Number.isFinite(v) ? v : null;
    else out[f] = null;
  }
  return out;
}

/* 信封判定：success !== true 一律业务错（invalid_data，上游 code 进 detail）——绝不当网络成功。
 * success:true 而 result 为 null（无数据日）按空集收场；result.data 不是数组才算 parse 错。 */
function provDcUnwrap(body, listKey) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw mktErr("parse", "eastmoney-data " + listKey + ": unexpected envelope");
  }
  if (body.success !== true) {
    const code = provNum(body.code);
    throw mktErr("invalid_data", "eastmoney-data " + listKey + ": " + mktScrubText(body.message != null ? body.message : "upstream refused"),
      { detail: "upstream-" + (code == null ? "unknown" : String(code)) });
  }
  const result = body.result == null ? { pages: 0, data: [], count: 0 } : body.result;
  if (!result || typeof result !== "object" || Array.isArray(result) || !Array.isArray(result.data)) {
    throw mktErr("parse", "eastmoney-data " + listKey + ": unexpected result");
  }
  return result;
}

function mktEastmoneyDataCreate(instruments) {   // instruments 未用：披露列表是全局能力，不挂资产目录
  const manifest = {
    id: "eastmoney-data",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY["eastmoney-data"],
    attribution: "东方财富数据中心",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "disclosure.list", instrumentIds: null, quality: "live", limits: { pageSizeMax: PROV_DC_PAGE_MAX, maxBodyBytes: 512 * 1024, lists: ["lhb", "dazong"] } },
      /* sector.list / members / flow、market.breadth、instrument.flow 一律不声明（push2 域 robots 禁抓，BLOCKED）。 */
    ],
  };

  async function execute(request, call) {
    const cap = request.capability;
    try {
      if (cap !== "disclosure.list") throw mktErr("unsupported", "eastmoney-data: capability not declared");
      const params = request.params || {};
      const entry = mktIsOwn(PROV_DC_LISTS, params.list);
      if (!entry) throw mktErr("unsupported", "eastmoney-data: list not implemented");
      /* 日期 fail-closed：filter 只出 YYYY-MM-DD 字面量（拼进查询串前严校），非法缺省零请求。 */
      const date = typeof params.date === "string" ? params.date : "";
      if (!PROV_DC_DATE_RE.test(date)) {
        throw mktErr("invalid_data", "eastmoney-data: date required (YYYY-MM-DD)", { detail: "bad-date" });
      }
      /* 参数由 core 白名单预校验，这里再钳一道（fail-closed，URL 只出整数与白名单日期）。 */
      const pageSize = provDcClamp(params.limit, 1, PROV_DC_PAGE_MAX, 20);
      const offset = provDcClamp(params.offset, 0, 10000, 0);
      const pageNumber = Math.floor(offset / pageSize) + 1;   // 分页游标 = date + pageNumber
      const drop = offset % pageSize;                          // 页内裁头：rows 对齐 [offset, offset+pageSize)
      const nowMs = call && call.now != null ? call.now : Date.now();
      const url = PROV_DC_URL + "?reportName=" + entry.reportName + "&columns=ALL&source=WEB&client=WEB&filter=" +
        encodeURIComponent("(" + entry.dateField + "='" + date + "')") +
        "&pageSize=" + String(pageSize) + "&pageNumber=" + String(pageNumber);
      const res = await call.transport.fetch(url, { method: "GET", limitBytes: 512 * 1024 }, call);
      const body = provParseJson(provDecodeUtf8(res.bytes), "eastmoney-data " + params.list + " JSON 解析失败");
      const result = provDcUnwrap(body, params.list);
      const rows = result.data.slice(drop, drop + pageSize).map((r) => provDcPickRow(r, entry.fields));
      return {
        list: params.list,
        date,
        rows,
        total: provNum(result.count),
        pages: provNum(result.pages),
        providerTimestamp: nowMs,
      };
    } catch (e) {
      /* provWrapErr 对 MarketError 原样放行：success:false 的 invalid_data 不会变成 network（健康判断口径）。 */
      throw provWrapErr(e, "eastmoney-data", cap);
    }
  }

  return {
    id: "eastmoney-data",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    execute,
  };
}
