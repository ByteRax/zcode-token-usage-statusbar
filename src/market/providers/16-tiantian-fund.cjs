/* providers/16-tiantian-fund.cjs —— 天天基金（东方财富基金域，authType none、默认关闭、逐端点准入）。
 * 2026-12-16 随 LeekFund 线接入（契约 §2、admission 表 tiantian 行）：场外基金没有行情源，
 * 本源补上「检索任意基金 → 最新净值 → 档案」这条链路。
 * 端点面＝A03 冒烟通过的三族（wire-samples sp-1/sp-3/sp-5，2026-12-16），铁律：
 *  - GET https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx?m=1&key=<kw>
 *    纯 JSON 信封 { ErrCode, ErrMsg, Datas[] }（text/plain 但内容是 JSON，无回调包装）；
 *    条目取 CODE/NAME/CATEGORY(CATEGORYDESC)/JP，ErrCode!==0 是业务错 → unavailable；
 *  - GET https://fundf10.eastmoney.com/jjjz_<6位代码>.html
 *    HTML 净值表：按表头集合定位（净值日期＋单位净值 或 净值日期＋每万份收益/7日年化），
 *    只取首行数据。受限结构提取：定位不到表 / 表头漂移 / 单元格数不齐 / 日期非法 → parse 错误
 *    （fail-closed 不出垃圾）；缺失值 null；货基（无单位净值列）→ unitNav/accumulatedNav null ＋
 *    per10kYield/sevenDayAnnualized 有则给、无则 null；
 *  - GET https://fund.eastmoney.com/<6位代码>.html
 *    档案页一页多块（冒烟样本 18 张表）：按冻结标签白名单（基金管理人/成立日期/基金类型/资产规模/
 *    管理费率/托管费率/基金经理人…）逐字段提取，拿不到 null 不编造；页面一个冻结标签都没有
 *    （HTTP 200 伪装 404 页的判据）→ parse 错误，不冒充空档案。
 *  - 端点负清单：F10DataApi.aspx / FundArchivesDatas.aspx 已下线（sp-1-f10api / sp-2 / sp-4 均 404）不接；
 *    fundgz / fundmobapi / push2 域不接；fund.nav.history / fund.ranking / fund.estimate / fund.holdings
 *    无可用端点一律不声明。
 * HTML 解析只做行/单元格级正则切片（不做 DOM、不跑脚本、不追嵌套表）；数值字符串经
 * core/08-fund-types 归一（数值字符串进、数字出、未知 null）。线上结构以冒烟摘要为锚，
 * 单元格文本格式标「待线上校准」（同 hithink spec-based 先例）。 */
"use strict";

const PROV_TT_SEARCH_URL = "https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx";
const PROV_TT_NAV_URL = "https://fundf10.eastmoney.com/jjjz_";
const PROV_TT_PROFILE_URL = "https://fund.eastmoney.com/";

/* 数值/空白单元格："--"「—」「-」与空串 → null（上游的缺失占位），其余必须可解析为数；
 * 尾随 % 容忍（增长率列），千分位逗号容忍。undefined＝结构性垃圾（与 null 区分）。 */
function provTtNumCell(text) {
  const s = String(text == null ? "" : text).trim();
  if (s === "" || s === "--" || s === "—" || s === "-") return null;
  const n = Number(s.replace(/,/g, "").replace(/%\s*$/, ""));
  return Number.isFinite(n) ? n : undefined;
}

/* 文本单元格：trim 后空串 → null。 */
function provTtStr(v) {
  const s = String(v == null ? "" : v).trim();
  return s === "" ? null : s;
}

/* HTML 片段 → 纯文本：去标签＋解实体＋折叠空白。 */
function provTtCellText(html) {
  const s = String(html == null ? "" : html)
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch (e) { return " "; } })
    .replace(/&#(\d+);/g, (m, d) => { try { return String.fromCodePoint(Number(d)); } catch (e) { return " "; } })
    .replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"").replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
  return s;
}

/* 去掉 script/style（页面 chrome 与模板脚本不参与提取），行/单元格切片。 */
function provTtRows(html) {
  const clean = String(html == null ? "" : html)
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ");
  const rows = [];
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rm;
  while ((rm = rowRe.exec(clean)) != null) {
    const cells = [];
    const cellRe = /<t([hd])\b[^>]*>([\s\S]*?)<\/t\1>/gi;
    let cm;
    while ((cm = cellRe.exec(rm[1])) != null) cells.push({ th: cm[1].toLowerCase() === "h", text: provTtCellText(cm[2]) });
    if (cells.length) rows.push(cells);
  }
  return rows;
}

/* 中式/ISO 日期 → "YYYY-MM-DD"（日历核验，假日期 null）。 */
function provTtCnDate(text) {
  const m = /(\d{4})[年./\-](\d{1,2})[月./\-](\d{1,2})/.exec(String(text == null ? "" : text));
  if (!m) return null;
  const iso = m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
  return mktFundDateOf(iso);
}

function provTtPct(text) {
  const m = /([\d.]+)\s*%/.exec(String(text == null ? "" : text));
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) ? n : null;
}

/* 资产规模（亿元）→ 数字；「份额规模」的 亿份 不进 scale（口径不混）。 */
function provTtScaleYi(text) {
  const m = /([\d,]+(?:\.\d+)?)\s*亿(?!份)/.exec(String(text == null ? "" : text));
  const n = m ? Number(m[1].replace(/,/g, "")) : NaN;
  return Number.isFinite(n) ? n : null;
}

function provTtManagerList(text) {
  const s = provTtStr(text);
  if (s == null) return null;
  const out = [];
  for (const part of s.split(/[、,，;；\s]+/)) {
    const t = part.trim();
    if (t !== "") out.push(t);
  }
  return out.length ? out : null;
}

/* 净值表表头 → 列语义（受限白名单：只认这六个表头，其余列忽略）。 */
function provTtNavColOf(thText) {
  if (thText === "净值日期") return "date";
  if (thText === "单位净值") return "unit";
  if (thText === "累计净值") return "accum";
  if (thText.indexOf("每万份收益") >= 0) return "per10k";
  if (thText.indexOf("7日年化") >= 0) return "sevenDay";
  if (thText.indexOf("日增长率") >= 0) return "changePct";
  return null;
}

/* jjjz 页 → 最新一行净值（受限结构提取）：
 * 逐行找「表头行」（同时含 净值日期 与 单位净值/每万份收益/7日年化 列），表头行之后取第一个
 * 「td 数＝表头数」的数据行；日期非法或数值列出垃圾 → 该候选作废，继续找下一个表头行。
 * 全部候选作废（页面没有净值表 / 伪装 404 / 结构漂移）→ parse 错误。 */
function provTtNavParse(html, instrumentId) {
  const rows = provTtRows(html);
  for (let i = 0; i < rows.length; i++) {
    const head = rows[i];
    if (!head.some((c) => c.th)) continue;
    const cols = head.map((c) => (c.th ? provTtNavColOf(c.text) : null));
    const hasDate = cols.indexOf("date") >= 0;
    const money = cols.indexOf("per10k") >= 0 || cols.indexOf("sevenDay") >= 0;
    if (!hasDate || (!money && cols.indexOf("unit") < 0)) continue;
    for (let j = i + 1; j < rows.length; j++) {
      const tds = rows[j].filter((c) => !c.th);
      if (rows[j].some((c) => c.th)) break;                     // 进了下一张表：本表头没有数据行
      if (tds.length !== head.length) continue;                 // 单元格数不齐：结构漂移，不用
      const dateIdx = cols.indexOf("date");
      const navDate = mktFundDateOf(tds[dateIdx].text);
      if (!navDate) continue;                                   // 首列不是合法净值日期：本候选作废
      const vals = {};
      let bad = false;
      for (let k = 0; k < cols.length; k++) {
        const col = cols[k];
        if (col == null || col === "date") continue;
        const n = provTtNumCell(tds[k].text);
        if (n === undefined) { bad = true; break; }             // 数值列出垃圾：本候选作废
        vals[col] = n;
      }
      if (bad) continue;
      return mktNormalizeFundNav({
        instrumentId,
        navDate,
        navPublishedAt: null,                                   // jjjz 页无机器可读披露时刻：如实 null（freshness unknown）
        unitNav: vals.unit != null ? vals.unit : null,          // 货基无单位净值列 → null
        accumulatedNav: vals.accum != null ? vals.accum : null,
        per10kYield: vals.per10k != null ? vals.per10k : null,
        sevenDayAnnualized: vals.sevenDay != null ? vals.sevenDay : null,
        currency: "CNY",
      });
    }
  }
  throw mktErr("parse", "tiantian nav: net-value table not found or unusable");
}

/* 档案页冻结标签（契约 §2 fund.profile 字段面；exact 匹配清洗后的 th 文本）。
 * 成立日期/规模 单元格只取成立日期；资产规模单元格同时给 scale 与 scaleAsOf（披露日）。 */
const PROV_TT_PROFILE_FIELDS = [
  { key: "manager", labels: ["基金管理人"] },
  { key: "establishedDate", labels: ["成立日期", "成立日", "成立日期/规模"] },
  { key: "fundType", labels: ["基金类型"] },
  { key: "scale", labels: ["资产规模", "最新规模"] },
  { key: "mgmtFeeRate", labels: ["管理费率"] },
  { key: "custodyFeeRate", labels: ["托管费率"] },
  { key: "riskLevel", labels: ["风险等级", "风险收益特征"] },
  { key: "managers", labels: ["基金经理人", "基金经理"] },
];

/* 档案页 → 受限字段集。一个冻结标签都没有 → parse（HTTP 200 伪装 404 / 结构漂移的判据）。 */
function provTtProfileParse(html) {
  const rows = provTtRows(html);
  const got = {};
  let matched = 0;
  for (const cells of rows) {
    for (let i = 0; i < cells.length; i++) {
      if (!cells[i].th) continue;
      const field = PROV_TT_PROFILE_FIELDS.find((f) => f.labels.indexOf(cells[i].text) >= 0);
      if (!field || got[field.key] !== undefined) continue;
      const td = cells.slice(i + 1).find((c) => !c.th);
      if (!td) continue;
      got[field.key] = td.text;
      matched++;
    }
  }
  if (!matched) throw mktErr("parse", "tiantian profile: no known labels on page");
  const scaleAsOf = got.scale != null ? provTtCnDate(got.scale) : null;
  return {
    manager: provTtStr(got.manager),
    establishedDate: got.establishedDate != null ? provTtCnDate(got.establishedDate) : null,
    fundType: provTtStr(got.fundType),
    scale: got.scale != null ? provTtScaleYi(got.scale) : null,
    scaleAsOf,
    mgmtFeeRate: got.mgmtFeeRate != null ? provTtPct(got.mgmtFeeRate) : null,
    custodyFeeRate: got.custodyFeeRate != null ? provTtPct(got.custodyFeeRate) : null,
    riskLevel: provTtStr(got.riskLevel),
    managers: got.managers != null ? provTtManagerList(got.managers) : null,
  };
}

function mktTiantianFundCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const ids = [];
  for (const ins of all) {
    if (!ins || typeof ins.id !== "string") continue;
    if (ins.kind !== "fund" || !mktFundCodeOf(ins.id)) continue;   // 只认 fund:CN:<6位数字>
    ids.push(ins.id);
  }
  function symbolFor(instrumentId) {
    return mktFundCodeOf(instrumentId);                            // 代码即映射（契约 LK-02：ID 后缀＝6 位代码）
  }

  const manifest = {
    id: "tiantian",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.tiantian,
    attribution: "天天基金（东方财富）",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "fund.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "fund.nav.latest", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 512 * 1024 } },
      { capability: "fund.profile", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 512 * 1024 } },
      /* fund.nav.history / fund.ranking / fund.estimate / fund.holdings 无冒烟通过的端点：不声明（admission 条件）。 */
    ],
  };

  /* 一次 execute 的截止时刻（同 hithink：批量逐码串行共用一份时限，必超时的请求不发）。 */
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

  async function fetchText(url, limitBytes, capability, call, deadlineLeft) {
    let res;
    try {
      res = await call.transport.fetch(url, { method: "GET", limitBytes },
        Object.assign({}, call, { deadlineMs: Math.max(1, deadlineLeft) }));
    } catch (e) { throw provWrapErr(e, "tiantian", capability); }
    return provDecodeUtf8(res.bytes);
  }

  async function execute(request, call) {
    const cap = request.capability;
    const nowMs = call && call.now != null ? call.now : Date.now();
    try {
      if (cap === "fund.search") {
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword).trim() : "";
        if (kw === "") return { items: [], hasMore: false, providerTimestamp: nowMs };   // 纯空白不出网
        const limit = Math.min(50, Math.max(1, Math.floor(Number(params.limit)) || 20));
        const offset = Math.min(2000, Math.max(0, Math.floor(Number(params.offset)) || 0));
        const q = encodeURIComponent(kw);
        /* 关键词编码后带传输层拒收的编码分隔符或整条 URL 超长：不发必被拒的请求，按无匹配收场（同 hithink）。 */
        if (/%(?:2f|5c|00|25)/i.test(q) || (PROV_TT_SEARCH_URL + "?m=1&key=" + q).length > MKT_LIMITS.urlMax) {
          return { items: [], hasMore: false, providerTimestamp: nowMs };
        }
        const body = await fetchText(PROV_TT_SEARCH_URL + "?m=1&key=" + q, 256 * 1024, cap, call, deadlineAtOf(call) - Date.now());
        const env = provParseJson(body, "tiantian search JSON 解析失败");
        if (!env || typeof env !== "object" || Array.isArray(env)) throw mktErr("parse", "tiantian search: unexpected envelope");
        const errCode = provNum(env.ErrCode);
        if (errCode == null) throw mktErr("parse", "tiantian search: envelope without ErrCode");
        if (errCode !== 0) throw mktErr("unavailable", "tiantian search: upstream error", { detail: "upstream-" + errCode });   // HTTP 200 业务错不冒充数据
        if (!Array.isArray(env.Datas)) throw mktErr("parse", "tiantian search: unexpected shape");
        const usable = [];
        const seen = Object.create(null);
        for (const r of env.Datas) {
          const o = r == null || typeof r !== "object" ? {} : r;
          const code = String(o.CODE == null ? "" : o.CODE);
          if (!/^[0-9]{6}$/.test(code) || seen[code]) continue;      // 非六位代码（非基金条目）与重复行不入候选
          seen[code] = true;
          usable.push({
            code,
            name: provTtStr(o.NAME),
            category: provTtStr(o.CATEGORYDESC) != null ? provTtStr(o.CATEGORYDESC)
              : (o.CATEGORY == null ? null : String(o.CATEGORY)),
            jp: provTtStr(o.JP),
          });
        }
        const page = usable.slice(offset, offset + limit);
        return { items: page, hasMore: usable.length > offset + page.length, providerTimestamp: nowMs };
      }
      if (cap === "fund.nav.latest") {
        const idsIn = Array.isArray(request.instrumentIds) ? request.instrumentIds : [];
        if (!idsIn.length || idsIn.length > MKT_LIMITS.batchMax) throw mktErr("invalid_data", "tiantian nav: batch size out of range");
        const navs = [];
        const failures = [];
        let firstErr = null;
        let dead = false;
        for (const id of idsIn) {
          const code = mktFundCodeOf(id);
          if (!code) {
            const e = mktErr("unsupported", "tiantian nav: not a fund instrument");
            failures.push({ instrumentId: id, code: e.code, message: e.message });
            if (!firstErr) firstErr = e;
            continue;
          }
          if (dead) {                                                // 时限已尽：剩余项不再出网（不占预算），逐项记超时
            failures.push({ instrumentId: id, code: "timeout", message: "tiantian nav: query deadline reached" });
            continue;
          }
          const left = deadlineAtOf(call) - Date.now();
          if (left <= 0) {
            dead = true;
            if (!firstErr) firstErr = mktErr("timeout", "tiantian nav: query deadline reached");
            failures.push({ instrumentId: id, code: "timeout", message: "tiantian nav: query deadline reached" });
            continue;
          }
          try {
            const html = await fetchText(PROV_TT_NAV_URL + code + ".html", 512 * 1024, cap, call, left);
            navs.push(provTtNavParse(html, id));
          } catch (e) {
            if (e instanceof MarketError && e.code === "cancelled") throw e;   // 用户取消：整批上抛
            if (!firstErr) firstErr = e;
            failures.push({ instrumentId: id, code: e instanceof MarketError ? e.code : "network", message: e instanceof MarketError ? e.message : "request failed" });
            continue;                                                // 单只失败不连坐：其余代码照常取
          }
        }
        if (!navs.length) throw firstErr || mktErr("unavailable", "tiantian nav: no usable rows", { detail: "empty-series" });
        return { navs, failures, providerTimestamp: null };
      }
      if (cap === "fund.profile") {
        const code = mktFundCodeOf(request.instrumentId);
        if (!code) throw mktErr("unsupported", "tiantian profile: not a fund instrument");
        const html = await fetchText(PROV_TT_PROFILE_URL + code + ".html", 512 * 1024, cap, call, deadlineAtOf(call) - Date.now());
        const fields = provTtProfileParse(html);
        return {
          profile: mktNormalizeFundProfile(Object.assign({ instrumentId: request.instrumentId, currency: "CNY" }, fields)),
          providerTimestamp: null,                                   // 档案页无机器可读披露时刻：按披露快照交付
          warnings: ["profile-disclosure-snapshot"],
        };
      }
      throw mktErr("unsupported", "tiantian: capability not declared");
    } catch (e) {
      throw provWrapErr(e, "tiantian", cap);
    }
  }

  return {
    id: "tiantian",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
