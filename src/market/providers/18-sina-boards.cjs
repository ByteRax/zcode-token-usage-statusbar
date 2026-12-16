/* providers/18-sina-boards.cjs —— 新浪行业板块（vip.stock.finance.sina.com.cn；authType none、
 * 默认关闭、独立源行准入——不复用 sina 主源条件面，见 admission「sina-boards」行）。
 * 2026-12-16 随 LeekFund 线接入（契约 §2、工作包 A7）：板块域唯一在册源。
 * 端点面＝P2 冒烟通过的两族（wire-samples2 sp-7/sp-8，2026-12-16），铁律：
 *  - GET https://vip.stock.finance.sina.com.cn/q/view/newFLJK.php?num=200
 *    GBK 页面，`var S_Finance_bankuai_ = {...}` 顶层赋值；对象键＝行业 node id（hangye_ZA01 形态），
 *    值＝逗号串（首段行业名，次段当日涨跌幅）。行＝{sectorId, name, changePercent|null,
 *    candidateId:"sector:SINA:<nodeId>", providerSymbols}——候选形状照契约「基金/板块候选项带
 *    candidateId 与 providerSymbols」；缺权重/流量等一律 null（不造数）。
 *  - GET https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData
 *    ?page=N&num=100&sort=changepercent&asc=0&node=<id>
 *    GBK JSON 数组（20 字段）；行字段白名单 symbol/code/name/trade/changepercent/turnoverratio/
 *    mktcap/nmc → 成分行（桥行投影所需子集）＋权重位 null；分页按 node+page；首页空＝node 不存在
 *    或空板块 → unavailable（不冒充空成分）。
 *  - instrument.search：同 newFLJK 端点本地关键词过滤（不加端点面）——板块候选经 search.instruments
 *    在线扇出进自选链路（契约「fund.search 同款模式」）；空关键词零请求返回空。
 * 漂移守卫（fail-closed）：GBK 解码后找不到包装变量 / 不是 JSON 对象 / 零可用行 → parse；
 * 成分非数组 / 行形状垃圾 → parse 或跳行；ErrCode 语义照 P2 零封禁纪律（不重试、不猜）。
 * GBK 解码走 provDecode（transport.decodeGbk，迁移自旧 core 分片；full-icu 缺席回退 latin1 时
 * 名称可能乱码——解析以数值字段与结构为主，不因解码器缺席而崩，MC-XPORT-07 同口径）。 */
"use strict";

const PROV_SB_LIST_URL = "https://vip.stock.finance.sina.com.cn/q/view/newFLJK.php";
const PROV_SB_MEMBERS_URL = "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData";
/* node id 形态（sp-7 冒烟锚定 hangye_Z*）：ID symbol 位字符集与 core/04 自定义 ID 正则同款。 */
const PROV_SB_NODE_RE = /^[A-Za-z0-9._-]{1,32}$/;
/* sector:SINA:<nodeId> 全 ID（LK-02/LK-04；服务/挂载按同一形态切分）。 */
const PROV_SB_ID_RE = /^sector:SINA:([A-Za-z0-9._-]{1,32})$/;
const PROV_SB_PAGE_NUM = 100;        // 成分分页页大小（上游 num 上限内取整百）
const PROV_SB_PAGE_MAX = 120;        // 单次 execute 硬页帽（offset≤10000 → ≤101 页可达，120 兜底防失控）

/* 文本单元格：trim 后空串 → null。 */
function provSbStr(v) {
  const s = String(v == null ? "" : v).trim();
  return s === "" ? null : s;
}

/* newFLJK 页 → 板块行数组（受限结构提取）：
 * 包装变量缺失 / 花括号体不是 JSON 对象 / 零可用行 → parse（结构漂移不出垃圾）；
 * 单行值不是字符串或无名段 → 跳行（一行漂移不连坐整表）。 */
function provSbListParse(text) {
  const m = /var\s+S_Finance_bankuai_\s*=\s*(\{[\s\S]*?\})\s*;?/.exec(String(text == null ? "" : text));   /* 分号可省（D-e2e：上游已去掉尾分号，尾字节实证 ...综艺股份"}） */
  if (!m) throw mktErr("parse", "sina-boards list: S_Finance_bankuai_ wrapper not found");
  let obj;
  try { obj = JSON.parse(m[1]); } catch (e) {
    throw mktErr("parse", "sina-boards list: wrapper body is not JSON");
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw mktErr("parse", "sina-boards list: wrapper is not an object");
  }
  const items = [];
  for (const key of Object.keys(obj)) {
    if (!PROV_SB_NODE_RE.test(key)) continue;                 // 非 node id 键（注释/杂项）：忽略
    const raw = obj[key];
    if (typeof raw !== "string") continue;                    // 值漂移行：跳过
    /* 真实值段布局（D-e2e 真实取数钉死）：[0]=nodeId、[1]=中文板块名、[2]=成分股数、
     * [4]=板块涨跌幅（小数 → ×100 出百分比）、[8]=领涨股代码、[9]=领涨股涨跌幅（小数）、
     * [12]=领涨股名。A7 初版按 [0]=名 的假设布局是错的——真实轮正是为抓这类漂移。 */
    const parts = raw.split(",");
    const name = (parts[1] || "").trim();
    if (name === "") continue;                                // 无名段行：跳过
    const pctRaw = parts.length > 4 ? Number(parts[4]) : NaN;
    const pct = Number.isFinite(pctRaw) ? Math.round(pctRaw * 100 * 100) / 100 : null;
    const numAt = (i) => { const v = parts.length > i ? Number(parts[i]) : NaN; return Number.isFinite(v) ? v : null; };
    const leaderName = (parts[12] || "").trim();
    items.push({
      sectorId: key,
      name,
      changePercent: pct,
      memberCount: numAt(2),
      leaderSymbol: (parts[8] || "").trim() || null,
      leaderName: leaderName === "" ? null : leaderName,
      leaderChangePercent: (() => { const v = numAt(9); return v == null ? null : Math.round(v * 100 * 100) / 100; })(),
      candidateId: "sector:SINA:" + key,
      providerSymbols: { "sina-boards": key },
    });
  }
  if (!items.length) throw mktErr("parse", "sina-boards list: no usable rows");
  return items;
}

/* 成分页 → 行白名单投影（sp-8 锚定 20 字段，只取桥行投影子集）；weight 上游不给恒 null。 */
function provSbMembersRows(arr) {
  const rows = [];
  for (const r of arr) {
    const o = r == null || typeof r !== "object" || Array.isArray(r) ? null : r;
    if (!o) continue;
    const symbol = typeof o.symbol === "string" && o.symbol !== "" ? o.symbol : null;
    if (!symbol) continue;                                    // 无 symbol 的垃圾行：跳过
    rows.push({
      symbol,
      code: o.code == null ? null : String(o.code),
      name: provSbStr(o.name),
      trade: provNum(o.trade),
      changePercent: provNum(o.changepercent),
      turnoverRatio: provNum(o.turnoverratio),
      mktCap: provNum(o.mktcap),
      nmc: provNum(o.nmc),
      weight: null,
    });
  }
  return rows;
}

function mktSinaBoardsCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const ids = [];
  for (const ins of all) {
    if (!ins || typeof ins.id !== "string") continue;
    if (PROV_SB_ID_RE.test(ins.id)) ids.push(ins.id);          // 只认 sector:SINA:<node>（已登记的板块资产）
  }
  function symbolFor(instrumentId) {
    const m = PROV_SB_ID_RE.exec(String(instrumentId == null ? "" : instrumentId));
    return m ? m[1] : null;                                    // node id 即映射（契约 LK-02：ID 后缀＝provider symbol）
  }

  const manifest = {
    id: "sina-boards",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY["sina-boards"],
    attribution: "新浪财经（行业板块）",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      /* 板块域两能力（taxonomy 固定 SINA、type industry；概念/地区族未冒烟不接，sector.flow push2 域不接）。 */
      { capability: "sector.list", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "sector.members", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 512 * 1024 } },
      /* 板块候选→自选链路（A7）：search.instruments 在线扇出的扇出源——同 newFLJK 端点本地过滤，
       * 不扩端点面（准入条件「端点面只有行业板块列表与成分」不变）。 */
      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
    ],
  };

  /* 一次 execute 的截止时刻（同 tiantian/hithink：分页串行共用一份时限，必超时的请求不发）。 */
  const deadlineOf = new WeakMap();
  function deadlineAtOf(call) {
    let at = deadlineOf.get(call);
    if (at == null) {
      const dm = call.deadlineMs;
      at = Date.now() + (Number.isFinite(dm) ? Math.min(MKT_LIMITS.requestMs, Math.max(1, dm)) : MKT_LIMITS.requestMs);
      deadlineOf.set(call, at);
    }
    return at;
  }

  async function fetchGbk(url, limitBytes, capability, call, deadlineLeft) {
    let res;
    try {
      res = await call.transport.fetch(url, { method: "GET", limitBytes },
        Object.assign({}, call, { deadlineMs: Math.max(1, deadlineLeft) }));
    } catch (e) { throw provWrapErr(e, "sina-boards", capability); }
    return provDecode(res.bytes, call);
  }

  async function fetchBoardList(capability, call) {
    const left = deadlineAtOf(call) - Date.now();
    if (left <= 0) throw mktErr("timeout", "sina-boards: query deadline reached");
    const text = await fetchGbk(PROV_SB_LIST_URL + "?num=200", 256 * 1024, capability, call, left);
    return provSbListParse(text);
  }

  async function execute(request, call) {
    const cap = request.capability;
    const nowMs = call && call.now != null ? call.now : Date.now();
    try {
      if (cap === "sector.list") {
        const items = await fetchBoardList(cap, call);
        return { items, hasMore: false, providerTimestamp: null };   // 快照列表无机器可读披露时刻
      }
      if (cap === "sector.members") {
        const params = request.params || {};
        const rawId = params.instrumentId != null ? String(params.instrumentId) : request.instrumentId;
        const m = PROV_SB_ID_RE.exec(String(rawId == null ? "" : rawId));
        if (!m) throw mktErr("unsupported", "sina-boards members: not a SINA sector instrument");
        const node = m[1];
        const limit = Math.min(100, Math.max(1, Math.floor(Number(params.limit)) || 20));
        const offset = Math.min(10000, Math.max(0, Math.floor(Number(params.offset)) || 0));
        const need = offset + limit;
        const collected = [];
        let page = 1;                                                // 自第 1 页顺序收齐到 need（跳页会让切片错位）
        let more = true;                                             // 未见到短页/空页前，按「可能还有」如实
        for (let guard = 0; guard < PROV_SB_PAGE_MAX; guard++) {
          const left = deadlineAtOf(call) - Date.now();
          if (left <= 0) throw mktErr("timeout", "sina-boards members: query deadline reached");
          const url = PROV_SB_MEMBERS_URL + "?page=" + page + "&num=" + PROV_SB_PAGE_NUM +
            "&sort=changepercent&asc=0&node=" + encodeURIComponent(node);
          const text = await fetchGbk(url, 512 * 1024, cap, call, left);
          const arr = provParseJson(text, "sina-boards members JSON 解析失败");
          if (!Array.isArray(arr)) throw mktErr("parse", "sina-boards members: not an array");
          if (page === 1 && arr.length === 0) {
            throw mktErr("unavailable", "sina-boards members: node not found or empty", { detail: "unknown-node" });
          }
          collected.push.apply(collected, provSbMembersRows(arr));
          if (arr.length < PROV_SB_PAGE_NUM) { more = false; break; }   // 短页/空页＝成分末端
          if (collected.length >= need) break;
          page++;
        }
        if (collected.length < need) more = false;                   // 已见末端（页帽/短页收口）
        return {
          rows: collected.slice(offset, need),
          hasMore: more && collected.length >= need,
          total: null,                                               // 上游无 total：如实 null（不数页冒充）
          providerTimestamp: null,
        };
      }
      if (cap === "instrument.search") {
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword).trim() : "";
        if (kw === "") return { results: [], providerTimestamp: null };   // 空关键词零请求（同 coingecko）
        const limit = Math.min(20, Math.max(1, Math.floor(Number(params.limit)) || 20));
        const items = await fetchBoardList(cap, call);
        const results = [];
        for (const it of items) {
          if (it.name.indexOf(kw) < 0) continue;
          results.push({ symbol: it.sectorId, name: it.name, kind: "sector", providerSymbol: it.sectorId, currency: null });
          if (results.length >= limit) break;
        }
        return { results, providerTimestamp: null };
      }
      throw mktErr("unsupported", "sina-boards: capability not declared");
    } catch (e) {
      throw provWrapErr(e, "sina-boards", cap);
    }
  }

  return {
    id: "sina-boards",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
