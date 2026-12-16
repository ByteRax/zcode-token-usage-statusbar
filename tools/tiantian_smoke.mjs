#!/usr/bin/env node
/* A03 冒烟 SP-1..SP-5（tiantian = 天天基金/东财公开页，准入证据）。
 * 纪律（provider-reviews/smoke-plan.md 冻结版 + goal 冒烟指令）：总请求 ≤30（脚本硬顶）；
 * 本轮每端点 1 发（含 SP-3 兜底，换 host 不重试）；相邻请求间隔 ≥5s（默认 5.2s，可参数化但下限 5s）；
 * 超时 5s；诚实 UA；禁 fundgz / push2 / fundmobapi / 新浪排行 / 一切登录态端点；
 * 连续 3 次封禁信号（403/验证码/连接重置）→ 立即中止全轮。
 * 无新依赖（node>=18 内置 fetch）。响应体不落仓库、不整存：只写脱敏结构摘要（值打码）到 <输出目录>。
 * 用法：node tools/tiantian_smoke.mjs <输出目录>
 * 环境变量：SMOKE_GAP_MS（间隔，下限 5000）、SMOKE_TIMEOUT_MS（超时，默认 5000）、SMOKE_UA。 */
import fs from "node:fs";
import path from "node:path";

const UA = process.env.SMOKE_UA || "RaxBox-Market/4.0 (+https://github.com/ByteRax/zcode-token-usage-statusbar)";
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 5000);
const GAP_MS = Math.max(5000, Number(process.env.SMOKE_GAP_MS || 5200));
const MAX_TOTAL = 30;
const outDir = process.argv[2] || ".";
fs.mkdirSync(outDir, { recursive: true });

const now = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let total = 0, consecBlocks = 0, aborted = false;
const results = [];
let f10Page1FirstCell = null; // SP-2 分页语义比对用（内存内比对，不落值）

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

/* ---- HTML 结构摘要（只留标签数、表头字段名、首行格子打码）---- */
function htmlBits(html) {
  const th = [...html.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => stripTags(m[1])).filter(Boolean);
  const td = [...html.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => stripTags(m[1]));
  return {
    tableCount: (html.match(/<table/gi) || []).length,
    trCount: (html.match(/<tr/gi) || []).length,
    thLabels: th.slice(0, 15),
    firstCellsMasked: td.slice(0, 12).map(maskVal),
  };
}

/* ---- F10 文本 JS 形态：wrapper 名 + content 表格解码 ---- */
function f10WrapperInfo(body) {
  const info = { form: "unknown", wrapper: "" };
  const va = body.match(/^\s*var\s+(\w+)\s*=/);
  const cb = body.match(/^([\w$.]+)\s*\(/);
  if (va) { info.form = "js-var-assignment"; info.wrapper = va[1]; }
  else if (cb) { info.form = "jsonp-callback"; info.wrapper = cb[1]; }
  return info;
}
function decodeF10Content(body) {
  const m = body.match(/content\s*:\s*"((?:\\.|[^"\\])*)"/);
  if (!m) return null;
  let html;
  try { html = JSON.parse('"' + m[1] + '"'); } // 只允许严格转义解码，禁 eval（契约 LK-06）
  catch {
    html = m[1]
      .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return html;
}
function f10Meta(body) {
  const m = body.match(/"((?:\\.|[^"\\])*)"\s*,\s*([\s\S]{0,120})/); // content 字符串之后的元键
  const meta = {};
  if (m) for (const kv of m[2].matchAll(/(\w+)\s*:\s*(\d+(?:\.\d+)?|\[[^\]]*\])/g)) meta[kv[1]] = kv[2];
  return meta;
}
function f10Summary(body) {
  const content = decodeF10Content(body);
  return {
    wrapper: f10WrapperInfo(body),
    meta: f10Meta(body),
    content: content ? htmlBits(content) : { note: "content 字段未解出" },
  };
}

/* ---- 通用 JSON / JSONP 形态（只 JSON.parse，禁 eval）---- */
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
  for (const key of ["result", "Datas", "data", "DATA"]) {
    const v = p[key];
    if (key === "result" && v && typeof v === "object" && !Array.isArray(v)) {
      out.resultKeys = Object.keys(v).slice(0, 12);
      out.count = v.count; out.pages = v.pages;
      if (Array.isArray(v.data) && v.data.length) {
        out.rowCount = v.data.length;
        out.dataFields = Object.keys(v.data[0]);
        out.firstRowMasked = maskRow(v.data[0]);
      }
    } else if (Array.isArray(v)) {
      out[key + "Len"] = v.length;
      if (v.length && typeof v[0] === "object") {
        out[key + "Fields"] = Object.keys(v[0]);
        out[key + "FirstMasked"] = maskRow(v[0]);
      }
    }
  }
  for (const k of ["success", "code", "ErrCode", "ErrMsg", "message", "TotalCount", "PageSize", "PageIndex"])
    if (k in p) out[k] = typeof p[k] === "string" ? maskVal(p[k]) : p[k];
  return out;
}

/* ---- 静态 .js 文件形态（SP-3 兜底 FundSuggestList.js）---- */
function jsFileBits(body) {
  const va = body.match(/^\s*(?:var|let|const)?\s*([\w$]+)\s*=/);
  return {
    form: va ? "js-var:" + va[1] : body.trim().startsWith("[") ? "json-array-text" : "unknown",
    bytes: body.length,
    headMasked: body.slice(0, 300).replace(/[\u4e00-\u9fa5]{2,}/g, "<zh>").replace(/\d{6}/g, "<code>").slice(0, 200),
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
  if (total >= MAX_TOTAL) { aborted = true; console.log("== 总请求预算 30 用尽，中止全轮 =="); return null; }
  console.log(`--> [${p.id}] ${now()} GET ${p.url}`);
  const r = { id: p.id, name: p.name, url: p.url, at: now() };
  try {
    total += 1;
    const t0 = Date.now();
    const res = await fetch(p.url, {
      headers: { "User-Agent": UA, Accept: "*/*" },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    r.status = res.status;
    r.finalUrl = res.url;
    r.contentType = res.headers.get("content-type") || "";
    r.latencyMs = Date.now() - t0;
    const body = await res.text();
    r.bytes = body.length;
    const blocked = res.status === 403 || res.status === 412 || res.status === 429
      || /验证码|安全验证|访问异常|captcha/i.test(body.slice(0, 4000));
    r.blocked = blocked;
    consecBlocks = blocked ? consecBlocks + 1 : 0;
    r.summary = p.kind === "html"
      ? { titleLen: ((body.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || ["", ""])[1] || "").length, ...htmlBits(body) }
      : p.kind === "f10js" ? f10Summary(body)
      : p.kind === "js" ? jsFileBits(body)
      : jsonBits(safeJson(body));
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
  console.log(`<-- [${p.id}] ${now()} status=${r.status ?? "-"} ${r.latencyMs ?? "-"}ms ct=${r.contentType ?? "-"} verdict=${r.verdict}${r.error ? " err=" + r.error : ""}`);
  results.push(r);
  writeSample(p, r);
  if (consecBlocks >= 3) { aborted = true; console.log("== 连续 3 次封禁信号，按纪律中止全轮 =="); }
  await sleep(GAP_MS);
  return r;
}

/* ---- 探针清单（本轮冻结）---- */
const B = "https://fund.eastmoney.com/f10/F10DataApi.aspx?type=lsjz&code=000001";
const probes = {
  "sp-1-nav-latest-jjjz": {
    id: "sp-1-nav-latest-jjjz", name: "tiantian nav.latest 净值 HTML 页", kind: "html",
    url: "https://fundf10.eastmoney.com/jjjz_000001.html",
    check: (body) => {
      const b = htmlBits(body);
      return b.thLabels.some((t) => t.includes("净值日期")) && b.thLabels.some((t) => t.includes("单位净值"));
    },
  },
  "sp-1-nav-latest-f10api": {
    id: "sp-1-nav-latest-f10api", name: "tiantian nav.latest F10DataApi 文本", kind: "f10js",
    url: B + "&page=1&per=5",
    check: (body) => {
      const c = decodeF10Content(body);
      if (!c) return false;
      const b = htmlBits(c);
      return b.trCount > 1 && b.thLabels.some((t) => t.includes("单位净值"));
    },
    after: (r, body) => {
      const c = decodeF10Content(body);
      f10Page1FirstCell = c ? (stripTags((c.match(/<td[^>]*>([\s\S]*?)<\/td>/i) || ["", ""])[1])) : null;
    },
  },
  "sp-2-nav-history-p2": {
    id: "sp-2-nav-history-p2", name: "tiantian nav.history F10DataApi page=2 分页", kind: "f10js",
    url: B + "&page=2&per=5",
    check: (body) => {
      const c = decodeF10Content(body);
      if (!c) return false;
      const meta = f10Meta(body);
      return htmlBits(c).trCount > 1 && Number(meta.curpage) === 2;
    },
    after: (r, body) => {
      const c = decodeF10Content(body);
      const cell = c ? stripTags((c.match(/<td[^>]*>([\s\S]*?)<\/td>/i) || ["", ""])[1]) : null;
      r.summary.pagination = { pageRequested: 2, firstCellDiffersFromPage1: cell !== null && cell !== f10Page1FirstCell };
    },
  },
  "sp-3-fundsearch-api": {
    id: "sp-3-fundsearch-api", name: "tiantian search FundSearchAPI（形态 UNKNOWN 求证）", kind: "json",
    url: "https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx?m=1&key=%E5%8D%8E%E5%A4%8F",
    check: (_body, r) => {
      const f = (r.summary.DatasFields || []).join(",");
      return /CODE/i.test(f) && /NAME/i.test(f) && /(TYPE|JP)/i.test(f);
    },
  },
  "sp-3b-fundsuggestlist-js": {
    id: "sp-3b-fundsuggestlist-js", name: "tiantian search 兜底 FundSuggestList.js", kind: "js",
    url: "https://fund.eastmoney.com/js/FundSuggestList.js",
    check: (_body, r) => r.summary.form !== "unknown" && r.summary.bytes > 0,
  },
  "sp-4-holdings-jjcc": {
    id: "sp-4-holdings-jjcc", name: "tiantian holdings FundArchivesDatas jjcc（JSONP/包装形态）", kind: "f10js",
    url: "https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code=000001&topline=10&year=&month=",
    check: (body) => {
      const c = decodeF10Content(body);
      if (!c) return false;
      const meta = f10Meta(body);
      const b = htmlBits(c);
      return b.trCount > 1 && (meta.arryear || meta.curyear || b.thLabels.some((t) => /报告期|股票代码/.test(t)));
    },
  },
  "sp-5-profile": {
    id: "sp-5-profile", name: "tiantian profile 档案页结构化区块", kind: "html",
    url: "https://fund.eastmoney.com/000001.html",
    check: (body) => /(管理人|成立日|基金类型)/.test(body) && htmlBits(body).tableCount > 0,
  },
};

/* ---- 执行顺序：SP-1(a+b) → SP-2 → SP-3(失败才兜底 b) → SP-4 → SP-5 ---- */
const r1a = await probe(probes["sp-1-nav-latest-jjjz"]);
const r1b = await probe(probes["sp-1-nav-latest-f10api"]);
const r2 = await probe(probes["sp-2-nav-history-p2"]);
const r3a = await probe(probes["sp-3-fundsearch-api"]);
if (!r3a || r3a.verdict !== "PASS") await probe(probes["sp-3b-fundsuggestlist-js"]);
await probe(probes["sp-4-holdings-jjcc"]);
await probe(probes["sp-5-profile"]);

const anyPass1 = [r1a, r1b].some((x) => x && x.verdict === "PASS");
console.log(`\n== tiantian 冒烟完成：总请求 ${total}，SP-1=${anyPass1 ? "PASS" : "FAIL"} ==`);
fs.writeFileSync(path.join(outDir, "tiantian-result.part.json"),
  JSON.stringify({ source: "tiantian", totalRequests: total, aborted, gapMs: GAP_MS, timeoutMs: TIMEOUT_MS, ua: UA, results }, null, 2));
console.log("part-result 已写入 " + path.join(outDir, "tiantian-result.part.json"));
if (aborted) process.exitCode = 3;
else if (results.some((x) => x.verdict !== "PASS")) process.exitCode = 1;
