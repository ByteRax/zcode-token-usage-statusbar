#!/usr/bin/env node
/* P2 冒烟 SP-7..SP-11（新浪板块域 + 东财历史净值/批量估值/档案持仓报告期）。
 * 纪律（与 tiantian_smoke.mjs 同款）：总请求 ≤12（脚本硬顶，含兜底）；每端点 1 发，
 * 失败只允许一次预定义变体兜底（robots http 变体 / SP-10 Referer 变体），不重试原样请求；
 * 相邻请求间隔 ≥5s（默认 5.2s）；超时 5s；诚实 UA；样本值打码只留字段名与结构；
 * 连续 3 次封禁信号（403/412/429/验证码/连接重置）→ 立即中止全轮。
 * 编码：新浪 vip.stock 返回 GBK，用 Node TextDecoder('gbk') 解码并记录实际使用的 charset。
 * Referer：SP-9 带 https://fundf10.eastmoney.com/、SP-10 带 https://fund.eastmoney.com/（如实记录为技术要求）。
 * --resume：读取既有 smoke2-result.json，已发过的端点不重发（解析缺陷的记录仅就地补注复判，不发请求）。
 * 用法：node tools/p2_smoke.mjs <输出目录> [--resume]
 * 环境变量：SMOKE_GAP_MS（下限 5000）、SMOKE_TIMEOUT_MS（默认 5000）、SMOKE_UA。 */
import fs from "node:fs";
import path from "node:path";

const UA = process.env.SMOKE_UA || "RaxBox-Market/4.0 (+https://github.com/ByteRax/zcode-token-usage-statusbar)";
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 5000);
const GAP_MS = Math.max(5000, Number(process.env.SMOKE_GAP_MS || 5200));
const MAX_TOTAL = 12;
const resume = process.argv.includes("--resume");
const outDir = process.argv.filter((a) => !a.startsWith("--"))[2] || ".";
fs.mkdirSync(outDir, { recursive: true });

const now = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let total = 0, consecBlocks = 0, aborted = false;
const results = [];               // 本轮新发请求的结果
let sinaNodeCandidates = [];      // SP-7 → SP-8 传递（内存内）
let lsjzP1 = null;                // SP-9 页1 → SP-9b 分页比对（仅同进程内存内）
let lsjzSeen = [];                // 跨 probe 的 TotalCount 读数（resume 时从既有结果恢复）

/* ---- resume：读既有结果，已发过的端点不重发 ---- */
const priorList = [];
const priorById = new Map();
if (resume) {
  const f = path.join(outDir, "smoke2-result.json");
  if (fs.existsSync(f)) {
    for (const r of JSON.parse(fs.readFileSync(f, "utf8")).results || []) { priorList.push(r); priorById.set(r.id, r); }
    console.log(`== resume：载入 ${priorList.length} 条既有结果，已发端点不重发 ==`);
    for (const r of priorList) patchPrior(r); // 就地复判 + 提前恢复 SP-7 候选（patch 幂等）
    // 恢复 lsjz TotalCount 读数序列（供 sp-9c 跨页一致性判定）
    for (const id of ["sp-9-em-lsjz-page1", "sp-9b-em-lsjz-page2"]) {
      const pr = priorById.get(id);
      if (pr?.summary && typeof pr.summary.TotalCount === "number")
        lsjzSeen.push({ probe: id, page: pr.summary.PageIndex, totalCount: pr.summary.TotalCount });
    }
  }
}

/* ---- 脱敏工具：字段名保留，值一律打码 ---- */
const maskVal = (v) => {
  if (v === null || v === undefined) return "<null>";
  if (typeof v === "number") return "<num>";
  const s = String(v).trim();
  if (!s) return "<empty>";
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return "<date>";
  if (/^[\d.,%+\-/]+$/.test(s)) return "<num>";
  return "<str>";
};
const maskRow = (row) =>
  Object.fromEntries(Object.keys(row).slice(0, 30).map((k) => [k, maskVal(row[k])]));
const stripTags = (s) => String(s).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

/* ---- GBK/UTF-8 按响应 charset 解码，记录实际用到的 charset 与坏字节占比 ---- */
function decodeBody(buf, contentType) {
  const declared = (/charset=([\w-]+)/i.exec(contentType || "") || [])[1]?.toLowerCase() || "";
  const tryOrder = /gb/i.test(declared) ? ["gbk", "utf-8"] : ["utf-8", "gbk"];
  for (const cs of tryOrder) {
    try {
      const text = new TextDecoder(cs).decode(buf);
      const bad = (text.match(/\uFFFD/g) || []).length;
      if (bad === 0 || (cs === tryOrder[0] && bad / Math.max(1, text.length) < 0.02))
        return { text, charsetUsed: cs, declared, replacementChars: bad };
    } catch { /* decoder 缺失则试下一个 */ }
  }
  const text = new TextDecoder("utf-8").decode(buf);
  return { text, charsetUsed: "utf-8(fallback)", declared, replacementChars: "?" };
}

/* ---- 通用 JSON / JSONP 形态（只 JSON.parse，禁 eval）；Data/Datas 两种数组键都认 ---- */
function safeJson(body) {
  const t = body.trim();
  try { return JSON.parse(t); } catch { /* fallthrough */ }
  const cb = t.match(/^([\w$.]+)\s*\(([\s\S]*)\)\s*;?\s*$/);
  if (cb) { try { return { __callback: cb[1], __payload: JSON.parse(cb[2]) }; } catch { /* fallthrough */ } }
  return undefined;
}
function jsonBits(obj) {
  if (obj === undefined) return { form: "not-json-parseable", headMasked: "" };
  if (Array.isArray(obj))
    return { form: "json-array", len: obj.length, firstRowMasked: obj[0] && typeof obj[0] === "object" ? maskRow(obj[0]) : [maskVal(obj[0])] };
  const out = { form: obj.__payload ? "jsonp-wrapped-json" : "json-object", topKeys: Object.keys(obj).slice(0, 15) };
  if (obj.__callback) out.callback = obj.__callback;
  const p = obj.__payload || obj;
  for (const k of ["success", "code", "ErrCode", "ErrMsg", "message", "TotalCount", "PageSize", "PageIndex", "AllNum", "Num", "num", "count"])
    if (k in p) out[k] = typeof p[k] === "string" ? maskVal(p[k]) : p[k];
  for (const key of ["Datas", "Data", "data", "result"]) {
    const v = p[key];
    if (Array.isArray(v)) {
      out[key + "Len"] = v.length;
      if (v.length && typeof v[0] === "object") { out[key + "Fields"] = Object.keys(v[0]); out[key + "FirstMasked"] = maskRow(v[0]); }
      else if (v.length) out[key + "RowShape"] = { type: typeof v[0], firstMasked: maskVal(v[0]), pipeSplitFields: typeof v[0] === "string" ? v[0].split("|").length : undefined };
    } else if (v && typeof v === "object") out[key + "Keys"] = Object.keys(v).slice(0, 12);
  }
  return out;
}

/* ---- SP-7 新浪行业列表：文本 JS 形态 + 行业 node 候选提取（hangye_* 与 new_* 都认，名字打码） ---- */
function sinaSectorBits(body) {
  const out = { form: "unknown", wrapper: "" };
  const va = body.match(/^\s*var\s+([\w$]+)\s*=/);
  const cb = body.match(/^([\w$.]+)\s*\(/);
  if (va) { out.form = "js-var-assignment"; out.wrapper = va[1]; }
  else if (cb) { out.form = "jsonp-callback"; out.wrapper = cb[1]; }
  else if (body.trim().startsWith("{")) out.form = "json-object-text";
  out.bytes = body.length;
  const cands = [];
  for (const m of body.matchAll(/\b((?:new|hangye)_[a-z0-9]{2,10})\b/g)) {
    if (!cands.some((c) => c.id === m[1])) cands.push({ id: m[1], nameMasked: "<zh>" });
    if (cands.length >= 30) break;
  }
  out.nodeIdCandidates = cands.slice(0, 10);
  out.nodeIdCandidateCount = cands.length;
  const keys = new Set();
  for (const kv of body.matchAll(/["']?(\w{1,20})["']?\s*:/g)) keys.add(kv[1]);
  out.inlineKeys = [...keys].slice(0, 30);
  return out;
}

/* ---- SP-8 新浪成分行：JSON 数组字段清单 ---- */
function sinaRowBits(body) {
  const obj = safeJson(body);
  const b = jsonBits(obj);
  if (obj && Array.isArray(obj?.__payload || obj)) {
    const arr = obj.__payload || obj;
    b.rowCount = arr.length;
    if (arr[0] && typeof arr[0] === "object") b.rowFields = Object.keys(arr[0]);
  }
  return b;
}

/* ---- SP-11 档案页：持仓报告期标签形状 + 持仓表行数（th 与首行 td 双通道定位） ---- */
function holdingsBits(html) {
  const out = {};
  const labels = new Map();
  for (const m of html.matchAll(/20\d{2}[-/年.]\d{1,2}[-/月.]\d{1,2}日?[^<>]{0,20}?(?:年度|季度|中报|年报|半年报|季报|报告)/g)) {
    const shape = m[0].replace(/20\d{2}[-/年.]\d{1,2}[-/月.]\d{1,2}日?/, "<date>").replace(/\s+/g, "");
    labels.set(shape, (labels.get(shape) || 0) + 1);
  }
  out.reportLabelShapes = [...labels].map(([shape, count]) => ({ shape, count })).slice(0, 12);
  out.kw = { has报告期: /报告期/.test(html), has占净值比例: /占净值比例/.test(html), has股票代码: /股票代码/.test(html), has持仓: /持仓/.test(html) };
  const tables = html.split(/<table/i).slice(1);
  let found = false, rows = -1, headers = [];
  for (const t of tables) {
    const end = t.indexOf("</table>");
    const seg = t.slice(0, end > 0 ? end + 8 : 20000);
    let heads = [...seg.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => stripTags(m[1]));
    if (!heads.length) {
      const tr1 = seg.match(/<tr[^>]*>([\s\S]*?)<\/tr>/i);
      if (tr1) heads = [...tr1[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => stripTags(m[1]));
    }
    if (heads.some((h) => h.includes("占净值比例")) || heads.some((h) => h.includes("股票代码"))) {
      found = true; headers = heads.slice(0, 15);
      rows = Math.max(0, (seg.match(/<tr/gi) || []).length - 1);
      break;
    }
  }
  out.holdingsTable = { found, dataRowCount: rows, headerLabels: headers };
  if (!found && out.kw.has占净值比例) {
    const i = html.indexOf("占净值比例");
    const seg = html.slice(Math.max(0, i - 3000), i + 3000);
    out.holdingsContextFallback = {
      trCountInWindow: (seg.match(/<tr/gi) || []).length,
      firstCellsMasked: [...seg.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].slice(0, 12).map((m) => maskVal(stripTags(m[1]))),
    };
  }
  out.jsHoldingsTrace = {
    hasJjccLikeVar: /var\s+[\w$]*(jjcc|stockcodes)/i.test(html),
    archiveDatasLinkCount: (html.match(/FundArchivesDatas\.aspx/gi) || []).length,
    archiveDatasTypes: [...new Set([...html.matchAll(/FundArchivesDatas\.aspx\?[^"'<>]*?type=(\w+)/gi)].map((m) => m[1]))].slice(0, 8),
  };
  return out;
}

/* ---- robots.txt 解析：User-agent 分组 + Disallow 前缀，判定目标路径 ---- */
function robotsBits(body, targetPaths) {
  const groups = [];
  let cur = null;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const m = line.match(/^(user-agent|disallow|allow|crawl-delay|sitemap)\s*:\s*(.*)$/i);
    if (!m) continue;
    const [, k, v] = m;
    if (k.toLowerCase() === "user-agent") {
      if (!cur || cur.rules.length) { cur = { agents: [v], rules: [] }; groups.push(cur); }
      else cur.agents.push(v);
    } else if (cur) cur.rules.push({ [k.toLowerCase()]: v });
  }
  const hits = [];
  for (const g of groups)
    for (const r of g.rules) {
      const d = r.disallow;
      if (!d) continue;
      if (d === "/") hits.push({ path: "ALL", disallowBy: g.agents.join(",") });
      else for (const p of targetPaths) if (p.startsWith(d)) hits.push({ path: p, disallowBy: g.agents.join(",") });
    }
  return {
    groupCount: groups.length,
    starRules: groups.filter((g) => g.agents.includes("*")).flatMap((g) => g.rules).slice(0, 20),
    targetPathHits: hits,
  };
}

/* ---- 样本落盘：≤4KB 脱敏摘要 ---- */
function writeSample(p, r) {
  const head = [
    `== ${p.id} ${p.name} ==`,
    `time: ${r.at}`,
    `url: ${p.url}`,
    `status: ${r.status ?? "-"}`,
    r.finalUrl ? `final_url: ${r.finalUrl}` : "",
    `latency_ms: ${r.latencyMs ?? "-"}`,
    `content_type: ${r.contentType ?? "-"}`,
    `bytes_read: ${r.bytes ?? "-"}`,
    r.charsetUsed ? `charset_used: ${r.charsetUsed} (declared: ${r.charsetDeclared || "-"}, replacement_chars: ${r.replacementChars ?? "-"})` : "",
    `referer_sent: ${p.headers?.Referer || "(无)"}`,
    `verdict: ${r.verdict}${r.blocked ? "（封禁/拦截信号）" : ""}`,
    r.error ? `error: ${r.error}` : "",
    r.note ? `note: ${r.note}` : "",
    "",
    "-- 脱敏结构摘要（值打码，仅字段名/结构）--",
  ].filter(Boolean).join("\n");
  let out = head + "\n" + JSON.stringify(r.summary ?? { note: "无响应体摘要" }, null, 1) + "\n";
  if (Buffer.byteLength(out) > 4096) out = out.slice(0, 4050) + "\n…[trunc]";
  fs.writeFileSync(path.join(outDir, p.id + ".txt"), out);
}

/* ---- 单发请求（每端点 1 发，不重试；间隔强制 ≥5s）---- */
async function probe(p) {
  if (aborted) return null;
  if (total >= MAX_TOTAL) { aborted = true; console.log("== 总请求预算 12 用尽，中止全轮 =="); return null; }
  console.log(`--> [${p.id}] ${now()} GET ${p.url}`);
  const r = { id: p.id, name: p.name, url: p.url, at: now() };
  try {
    total += 1;
    const t0 = Date.now();
    const res = await fetch(p.url, {
      headers: { "User-Agent": UA, Accept: "*/*", ...(p.headers || {}) },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    r.status = res.status;
    r.finalUrl = res.url;
    r.contentType = res.headers.get("content-type") || "";
    r.latencyMs = Date.now() - t0;
    const buf = await res.arrayBuffer();
    r.bytes = buf.byteLength;
    const dec = decodeBody(buf, r.contentType);
    const body = dec.text;
    r.charsetUsed = dec.charsetUsed;
    r.charsetDeclared = dec.declared;
    r.replacementChars = dec.replacementChars;
    const blocked = res.status === 403 || res.status === 412 || res.status === 429
      || /验证码|安全验证|访问异常|captcha/i.test(body.slice(0, 4000));
    r.blocked = blocked;
    consecBlocks = blocked ? consecBlocks + 1 : 0;
    r.summary = p.summary ? p.summary(body, r) : jsonBits(safeJson(body));
    r.expected = p.check ? !!p.check(body, r) : true;
    r.verdict = blocked ? "BLOCKED" : r.status === 200 && r.expected ? "PASS" : "FAIL";
    if (p.after) p.after(r, body);
  } catch (e) {
    r.error = String((e && (e.cause && e.cause.code || e.message)) || e).slice(0, 120);
    const netBlock = /ECONNRESET|ETIMEDOUT|UND_ERR|ECONNREFUSED|aborted|socket/i.test(r.error);
    r.blocked = netBlock;
    r.verdict = netBlock ? "BLOCKED" : "FAIL";
    consecBlocks = netBlock ? consecBlocks + 1 : 0;
  }
  console.log(`<-- [${p.id}] ${now()} status=${r.status ?? "-"} ${r.latencyMs ?? "-"}ms ct=${r.contentType ?? "-"} charset=${r.charsetUsed ?? "-"} verdict=${r.verdict}${r.error ? " err=" + r.error : ""}`);
  results.push(r);
  writeSample(p, r);
  if (consecBlocks >= 3) { aborted = true; console.log("== 连续 3 次封禁信号，按纪律中止全轮 =="); }
  await sleep(GAP_MS);
  return r;
}
/* resume 模式：该端点已有结果则直接复用，不重发 */
async function fireOnce(p) {
  const pre = priorById.get(p.id);
  if (pre) { console.log(`== [${p.id}] resume 已有结果，不重发 ==`); return pre; }
  return probe(p);
}

/* ---- 探针清单（本轮冻结）---- */
const probes = {
  "sp-7-robots": {
    id: "sp-7-robots", name: "新浪 vip.stock robots.txt 禁抓规则（https）", kind: "robots",
    url: "https://vip.stock.finance.sina.com.cn/robots.txt",
    summary: (body) => robotsBits(body, ["/q/view/newFLJK.php", "/quotes_service/api/json_v2.php/Market_Center.getHQNodeData"]),
    check: (body) => /user-agent\s*:/i.test(body),
  },
  "sp-7b-robots-http": {
    id: "sp-7b-robots-http", name: "新浪 vip.stock robots.txt（http 变体，一次兜底）", kind: "robots",
    url: "http://vip.stock.finance.sina.com.cn/robots.txt",
    summary: (body) => robotsBits(body, ["/q/view/newFLJK.php", "/quotes_service/api/json_v2.php/Market_Center.getHQNodeData"]),
    check: (body) => /user-agent\s*:/i.test(body),
  },
  "sp-7-sina-sector-list": {
    id: "sp-7-sina-sector-list", name: "新浪行业板块列表 newFLJK.php（GBK）", kind: "sina",
    url: "https://vip.stock.finance.sina.com.cn/q/view/newFLJK.php?num=20",
    summary: (body) => sinaSectorBits(body),
    check: (_body, r) => (r.summary.nodeIdCandidateCount || 0) >= 1,
    after: (r, body) => {
      sinaNodeCandidates = [...body.matchAll(/\b((?:new|hangye)_[a-z0-9]{2,10})\b/g)].map((m) => m[1])
        .filter((v, i, a) => a.indexOf(v) === i);
      r.summary.note = "node 候选只留 id 形态（hangye_*/new_*），行业名打码；SP-8 用首个候选";
    },
  },
  "sp-8-sina-node-constituents": {
    id: "sp-8-sina-node-constituents", name: "新浪板块成分 Market_Center.getHQNodeData", kind: "sina",
    url: "", // 运行时用 SP-7 首个候选填充
    summary: (body) => sinaRowBits(body),
    check: (_body, r) => (r.summary.rowCount || 0) >= 1 && Array.isArray(r.summary.rowFields) && r.summary.rowFields.length >= 5,
  },
  "sp-9-em-lsjz-page1": {
    id: "sp-9-em-lsjz-page1", name: "东财历史净值现代接口 f10/lsjz 页1（Referer: fundf10）", kind: "json",
    url: "https://api.fund.eastmoney.com/f10/lsjz?fundCode=000001&pageIndex=1&pageSize=5",
    headers: { Referer: "https://fundf10.eastmoney.com/" },
    summary: (body) => jsonBits(safeJson(body)),
    check: (_body, r) => "TotalCount" in (r.summary || {}) && r.summary.ErrCode === 0 && ((r.summary.DataLen || r.summary.DatasLen || 0) >= 1),
    after: (r, body) => {
      const p = safeJson(body)?.__payload || safeJson(body) || {};
      lsjzP1 = { totalCount: p.TotalCount, firstRow: Array.isArray(p.Data) ? p.Data[0] : (Array.isArray(p.Datas) ? p.Datas[0] : null), rowKey: Array.isArray(p.Data) ? "Data" : "Datas" };
      if (typeof p.TotalCount === "number") lsjzSeen.push({ probe: r.id, page: p.PageIndex, totalCount: p.TotalCount });
      r.summary.paginationSemantics = {
        envelopeKeys: Object.keys(p).slice(0, 10),
        rowCountKey: lsjzP1.rowKey,
        totalCountType: typeof p.TotalCount,
        pagesDerived: Number.isFinite(Number(p.TotalCount)) && Number(p.PageSize) > 0 ? Math.ceil(Number(p.TotalCount) / Number(p.PageSize)) : null,
      };
    },
  },
  "sp-9b-em-lsjz-page2": {
    id: "sp-9b-em-lsjz-page2", name: "东财历史净值 f10/lsjz 页2（TotalCount 分页语义验证）", kind: "json",
    url: "https://api.fund.eastmoney.com/f10/lsjz?fundCode=000001&pageIndex=2&pageSize=5",
    headers: { Referer: "https://fundf10.eastmoney.com/" },
    summary: (body) => jsonBits(safeJson(body)),
    check: (_body, r) => (r.summary.DataLen || r.summary.DatasLen || 0) >= 1,
    after: (r, body) => {
      const p = safeJson(body)?.__payload || safeJson(body) || {};
      const d2 = Array.isArray(p.Data) ? p.Data : (Array.isArray(p.Datas) ? p.Datas : null);
      if (typeof p.TotalCount === "number") lsjzSeen.push({ probe: r.id, page: p.PageIndex, totalCount: p.TotalCount });
      r.summary.paginationSemantics = {
        pageIndexEcho: p.PageIndex,
        pageSizeEcho: p.PageSize,
        dataIsObject: p.Data && typeof p.Data === "object" && !Array.isArray(p.Data),
        totalCountEqualsPage1: lsjzP1 ? p.TotalCount === lsjzP1.totalCount : "not-comparable(page1-rows-not-retained)",
        firstRowDiffersFromPage1: lsjzP1?.firstRow != null && d2 ? JSON.stringify(lsjzP1.firstRow) !== JSON.stringify(d2[0]) : "not-comparable(page1-rows-not-retained)",
      };
    },
  },
  "sp-9c-em-lsjz-datarows": {
    id: "sp-9c-em-lsjz-datarows", name: "东财历史净值 f10/lsjz 页3（Data.LSJZList 行形态 + 跨页 TotalCount 一致性）", kind: "json",
    url: "https://api.fund.eastmoney.com/f10/lsjz?fundCode=000001&pageIndex=3&pageSize=5",
    headers: { Referer: "https://fundf10.eastmoney.com/" },
    summary: (body) => {
      const p = safeJson(body)?.__payload || safeJson(body) || {};
      const out = jsonBits(p);
      const list = p?.Data?.LSJZList;
      if (Array.isArray(list)) {
        out.LSJZList = {
          len: list.length,
          rowType: typeof list[0],
          rowFields: list[0] && typeof list[0] === "object" ? Object.keys(list[0]) : undefined,
          firstRowMasked: list[0] && typeof list[0] === "object" ? maskRow(list[0]) : maskVal(list[0]),
          pipeSplitFields: typeof list[0] === "string" ? list[0].split("|").length : undefined,
        };
      }
      return out;
    },
    check: (_body, r) => (r.summary.LSJZList?.len || 0) >= 1,
    after: (r, body) => {
      const p = safeJson(body)?.__payload || safeJson(body) || {};
      if (typeof p.TotalCount === "number") lsjzSeen.push({ probe: r.id, page: p.PageIndex, totalCount: p.TotalCount });
      r.summary.paginationSemantics = {
        pageIndexEcho: p.PageIndex,
        pageSizeEcho: p.PageSize,
        totalCountReads: lsjzSeen,
        totalCountStableAcrossPages: lsjzSeen.length >= 2 && lsjzSeen.every((x) => x.totalCount === lsjzSeen[0].totalCount),
      };
    },
  },
  "sp-10-em-gzlist": {
    id: "sp-10-em-gzlist", name: "东财批量估值列表 FundGuZhi/GetFundGZList（Referer: fund 首页）", kind: "json",
    url: "https://api.fund.eastmoney.com/FundGuZhi/GetFundGZList?type=1&sort=3&order=desc&pageSize=20&pageIndex=1&_=" + Date.now(),
    headers: { Referer: "https://fund.eastmoney.com/" },
    summary: (body) => {
      const b = jsonBits(safeJson(body));
      const n = (safeJson(body)?.__payload || safeJson(body) || {})?.Datas?.length;
      if (typeof n === "number") b.batchSemantics = { rowsReturned: n, singleHttpCoversManyFunds: n >= 2 };
      return b;
    },
    check: (_body, r) => r.summary.ErrCode === 0 && (r.summary.DatasLen || 0) >= 1,
  },
  "sp-10b-em-gzlist-referer": {
    id: "sp-10b-em-gzlist-referer", name: "东财批量估值列表（变体：具体列表页 Referer，一次兜底）", kind: "json",
    url: "https://api.fund.eastmoney.com/FundGuZhi/GetFundGZList?type=1&sort=3&order=desc&pageSize=20&pageIndex=1&_=" + Date.now(),
    headers: { Referer: "https://fund.eastmoney.com/data/fundguzhi.html" },
    summary: (body) => {
      const b = jsonBits(safeJson(body));
      const n = (safeJson(body)?.__payload || safeJson(body) || {})?.Datas?.length;
      if (typeof n === "number") b.batchSemantics = { rowsReturned: n, singleHttpCoversManyFunds: n >= 2 };
      return b;
    },
    check: (_body, r) => r.summary.ErrCode === 0 && (r.summary.DatasLen || 0) >= 1,
  },
  "sp-11-em-archive-holdings": {
    id: "sp-11-em-archive-holdings", name: "东财档案页内嵌持仓表报告期标签专项", kind: "html",
    url: "https://fund.eastmoney.com/000001.html",
    summary: (body) => ({ titleLen: ((body.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || ["", ""])[1] || "").length, ...holdingsBits(body) }),
    check: (_body, r) => r.summary.holdingsTable?.found && r.summary.holdingsTable?.dataRowCount >= 1 && r.summary.reportLabelShapes.length >= 1,
  },
};

/* ---- resume：对 phase1 因解析缺陷误判 FAIL 的两条就地复判（不发请求），并恢复 SP-7 候选 ---- */
function patchPrior(r) {
  if (!r) return r;
  if (r.id === "sp-7-sina-sector-list" && r.verdict === "FAIL" && r.status === 200) {
    const ids = (r.summary?.inlineKeys || []).filter((k) => /^(hangye|new)_/.test(k));
    if (ids.length) {
      r.phase2Reverdict = "PASS";
      r.phase2Note = "探针初判正则缺陷：候选只找 new_*，实际 node id 形如 hangye_Z*（样本 inlineKeys 已含 25+ 个）；端点 200 + GBK 解码 0 坏字节，复判 PASS，不重发";
      sinaNodeCandidates = ids;
    }
  }
  if (r.id === "sp-9-em-lsjz-page1" && r.verdict === "FAIL" && r.status === 200 && r.summary?.ErrCode === 0 && "TotalCount" in (r.summary || {})) {
    r.phase2Reverdict = "PASS";
    r.phase2Note = "信封已证 TotalCount/ErrCode=0；初判只认 Datas 键，实际行数组键为 Data（行形态由 sp-9b 佐证），复判 PASS，不重发";
  }
  return r;
}

/* ---- 执行顺序：robots(https→http 兜底) → SP-7 → SP-8（依赖 SP-7）→ SP-9(+b) → SP-10(+b) → SP-11 ---- */
const rRobots = await fireOnce(probes["sp-7-robots"]);
const robotsAlive = rRobots && rRobots.status === 200 && rRobots.verdict === "PASS";
if (!robotsAlive && !priorById.has("sp-7b-robots-http")) await probe(probes["sp-7b-robots-http"]);
else if (!robotsAlive) console.log("== robots http 变体 resume 已有结果，不重发 ==");

const rS7 = await fireOnce(probes["sp-7-sina-sector-list"]);
if (!resume) { /* 新鲜轮次：after 钩子已填 sinaNodeCandidates */ }
let rS8 = null;
if (sinaNodeCandidates.length && !priorById.has("sp-8-sina-node-constituents")) {
  const node = sinaNodeCandidates[0];
  probes["sp-8-sina-node-constituents"].url =
    "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=1&num=20&sort=changepercent&asc=0&node=" + node;
  probes["sp-8-sina-node-constituents"].name += "（node=" + node + "）";
  rS8 = await probe(probes["sp-8-sina-node-constituents"]);
} else if (priorById.has("sp-8-sina-node-constituents")) {
  console.log("== SP-8 resume 已有结果，不重发 ==");
} else {
  console.log("== SP-7 未产出 node 候选，SP-8 跳过（不发请求） ==");
  results.push({ id: "sp-8-sina-node-constituents", name: probes["sp-8-sina-node-constituents"].name, at: now(), verdict: "SKIPPED", note: "SP-7 未提供行业 node id，按依赖关系跳过" });
}

const rS9 = await fireOnce(probes["sp-9-em-lsjz-page1"]);
const s9Ok = rS9 && (rS9.verdict === "PASS" || rS9.phase2Reverdict === "PASS");
if (s9Ok && !priorById.has("sp-9b-em-lsjz-page2")) await probe(probes["sp-9b-em-lsjz-page2"]);
else if (!s9Ok) console.log("== SP-9 未 PASS，SP-9b 分页验证跳过 ==");
// 信封 Data 为对象（行在 Data.LSJZList）时补一发行形态探针（pageIndex=3，不与 9b 同页）
const s9bRec = results.find((x) => x.id === "sp-9b-em-lsjz-page2") || priorById.get("sp-9b-em-lsjz-page2");
if (s9Ok && s9bRec?.summary?.DataKeys && !priorById.has("sp-9c-em-lsjz-datarows")) await probe(probes["sp-9c-em-lsjz-datarows"]);

const rS10 = await fireOnce(probes["sp-10-em-gzlist"]);
if (rS10 && rS10.verdict !== "PASS" && !priorById.has("sp-10b-em-gzlist-referer")) await probe(probes["sp-10b-em-gzlist-referer"]);

if (!priorById.has("sp-11-em-archive-holdings")) {
  await probe(probes["sp-11-em-archive-holdings"]);
} else if (!priorById.has("sp-11b-em-archive-holdings")) {
  // phase1 已发但解析器缺陷（只认 <th>、报告期正则过窄）→ 以新 id 重发一次（同轮第二发，如实标注）
  const p11b = { ...probes["sp-11-em-archive-holdings"], id: "sp-11b-em-archive-holdings", name: probes["sp-11-em-archive-holdings"].name + "（v2 解析器；同轮第二发如实标注）" };
  await probe(p11b);
} else console.log("== sp-11b resume 已有结果，不重发 ==");

/* ---- 汇总：prior（就地复判标注）+ 新结果，按 id 去重（后发覆盖先发）→ smoke2-result.json ---- */
const byId = new Map();
for (const r of [...priorList.map(patchPrior), ...results]) byId.set(r.id, r);
const merged = [...byId.values()];
const s7Final = merged.find((r) => r.id === "sp-7-sina-sector-list");
console.log(`\n== P2 冒烟完成：本轮新发 ${total}/${MAX_TOTAL}（累计 ${merged.filter((r) => r.status || r.verdict === "SKIPPED").length} 条记录），robots=${robotsAlive ? "PASS" : "404/FAIL"}，SP-7=${s7Final?.phase2Reverdict || s7Final?.verdict}，SP-8=${(rS8 || merged.find((r) => r.id === "sp-8-sina-node-constituents"))?.verdict} ==`);
fs.writeFileSync(path.join(outDir, "smoke2-result.json"),
  JSON.stringify({ source: "p2", round: "SP-7..11", resumed: resume, newRequestsThisRun: total, maxTotal: MAX_TOTAL, aborted, gapMs: GAP_MS, timeoutMs: TIMEOUT_MS, ua: UA, results: merged }, null, 2));
console.log("smoke2-result.json 已写入 " + path.join(outDir, "smoke2-result.json"));
const finalBad = merged.filter((r) => {
  const v = r.phase2Reverdict || r.verdict;
  return v !== "PASS" && v !== "SKIPPED";
});
if (aborted) process.exitCode = 3;
else if (finalBad.length) { process.exitCode = 1; console.log("非 PASS 记录: " + finalBad.map((r) => r.id + "=" + (r.phase2Reverdict || r.verdict)).join(", ")); }
