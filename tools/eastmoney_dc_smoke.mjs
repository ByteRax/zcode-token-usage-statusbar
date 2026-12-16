#!/usr/bin/env node
/* A03 冒烟 SP-6（eastmoney-data = datacenter-web 披露五类，准入证据）。
 * 纪律同 tiantian 探针：总请求 ≤30（本脚本上限 5：五个报告名各 1 发、失败换下一个不重试）；
 * 相邻请求间隔 ≥5s（默认 5.2s，下限 5s）；超时 5s；诚实 UA；
 * 只测冻结清单里的 5 个 reportName，五类之外任何表不碰；连续 3 次封禁信号 → 立即中止全轮。
 * 响应只记：HTTP 状态、信封形状（success/code/message/result 键）、字段名清单、行数、首行值打码、实际主机。
 * 用法：node tools/eastmoney_dc_smoke.mjs <输出目录>
 * 环境变量：SMOKE_GAP_MS、SMOKE_TIMEOUT_MS、SMOKE_UA。 */
import fs from "node:fs";
import path from "node:path";

const UA = process.env.SMOKE_UA || "RaxBox-Market/4.0 (+https://github.com/ByteRax/zcode-token-usage-statusbar)";
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 5000);
const GAP_MS = Math.max(5000, Number(process.env.SMOKE_GAP_MS || 5200));
const outDir = process.argv[2] || ".";
fs.mkdirSync(outDir, { recursive: true });

const now = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let total = 0, consecBlocks = 0, aborted = false;
const results = [];

/* ---- 脱敏：字段名保留，值打码 ---- */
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
  Object.fromEntries(Object.keys(row).slice(0, 40).map((k) => [k, maskVal(row[k])]));

function jsonBits(obj) {
  if (obj === undefined) return { form: "not-json-parseable", headMasked: "" };
  if (Array.isArray(obj))
    return { form: "json-array", len: obj.length, firstRowMasked: obj[0] && typeof obj[0] === "object" ? maskRow(obj[0]) : [maskVal(obj[0])] };
  const out = { form: "json-object", topKeys: Object.keys(obj).slice(0, 15) };
  for (const k of ["success", "code", "message", "resultCount"])
    if (k in obj) out[k] = typeof obj[k] === "string" ? maskVal(obj[k]) : obj[k];
  const r = obj.result;
  if (r && typeof r === "object" && !Array.isArray(r)) {
    out.resultKeys = Object.keys(r).slice(0, 12);
    out.count = r.count; out.pages = r.pages; out.pageNumber = r.pageNumber; out.pageSize = r.pageSize; out.hasData = Array.isArray(r.data);
    if (Array.isArray(r.data) && r.data.length) {
      out.rowCount = r.data.length;
      out.dataFields = Object.keys(r.data[0]);
      out.firstRowMasked = maskRow(r.data[0]);
    }
  }
  return out;
}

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
    "",
    "-- 脱敏结构摘要（值打码，仅字段名/结构）--",
  ].filter(Boolean).join("\n");
  let out = head + "\n" + JSON.stringify(r.summary ?? { note: "无响应体摘要" }, null, 1) + "\n";
  if (Buffer.byteLength(out) > 4096) out = out.slice(0, 4050) + "\n…[trunc]";
  fs.writeFileSync(path.join(outDir, p.id + ".txt"), out);
}

async function probe(p) {
  if (aborted) return null;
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
    r.actualHost = new URL(res.url).host;
    r.contentType = res.headers.get("content-type") || "";
    r.latencyMs = Date.now() - t0;
    const body = await res.text();
    r.bytes = body.length;
    const blocked = res.status === 403 || res.status === 412 || res.status === 429
      || /验证码|安全验证|访问异常|captcha/i.test(body.slice(0, 4000));
    r.blocked = blocked;
    consecBlocks = blocked ? consecBlocks + 1 : 0;
    let parsed;
    try { parsed = JSON.parse(body.trim()); } catch { parsed = undefined; }
    r.summary = jsonBits(parsed);
    const s = r.summary;
    r.expected = s && s.rowCount > 0 && (s.success === true || s.code === 0)
      && (s.dataFields || []).some((f) => /DATE|TIME|DAY/i.test(f)); // 披露日期字段
    r.verdict = blocked ? "BLOCKED" : r.status === 200 && r.expected ? "PASS" : "FAIL";
  } catch (e) {
    r.error = String((e && (e.cause && e.cause.code || e.message)) || e).slice(0, 120);
    const netBlock = /ECONNRESET|ETIMEDOUT|UND_ERR|ECONNREFUSED|aborted|socket/i.test(r.error);
    r.blocked = netBlock;
    r.verdict = netBlock ? "BLOCKED" : "FAIL";
    consecBlocks = netBlock ? consecBlocks + 1 : 0;
  }
  console.log(`<-- [${p.id}] ${now()} status=${r.status ?? "-"} ${r.latencyMs ?? "-"}ms host=${r.actualHost ?? "-"} verdict=${r.verdict}${r.error ? " err=" + r.error : ""}`);
  results.push(r);
  writeSample(p, r);
  if (consecBlocks >= 3) { aborted = true; console.log("== 连续 3 次封禁信号，按纪律中止全轮 =="); }
  await sleep(GAP_MS);
  return r;
}

const BASE = "https://datacenter-web.eastmoney.com/api/data/v1/get";
const TPL = `${BASE}?reportName=<RN>&columns=ALL&source=WEB&client=WEB&pageSize=5&pageNumber=1`;
const probes = [
  { id: "sp-6-lhb", name: "eastmoney-data 龙虎榜 RPT_DAILYBILLBOARD_DETAILSNEW", url: `${BASE}?reportName=RPT_DAILYBILLBOARD_DETAILSNEW&columns=ALL&source=WEB&client=WEB&filter=(TRADE_DATE='2026-12-15')&pageSize=5&pageNumber=1` },
  { id: "sp-6-dazong", name: "eastmoney-data 大宗交易 RPT_DATA_BLOCKTRADE", url: TPL.replace("<RN>", "RPT_DATA_BLOCKTRADE") },
  { id: "sp-6-rzrq", name: "eastmoney-data 融资融券汇总 RPT_RZRQ_LSHJ", url: TPL.replace("<RN>", "RPT_RZRQ_LSHJ") },
  { id: "sp-6-gaoguan", name: "eastmoney-data 高管持股 RPT_EXECUTIVE_HOLDINGS", url: TPL.replace("<RN>", "RPT_EXECUTIVE_HOLDINGS") },
  { id: "sp-6-xingu", name: "eastmoney-data 新股 RPT_IPO_REQUEST", url: TPL.replace("<RN>", "RPT_IPO_REQUEST") },
];

for (const p of probes) {
  const r = await probe(p);
  if (!r) break; // 中止
}

console.log(`\n== eastmoney-data 冒烟完成：总请求 ${total} ==`);
fs.writeFileSync(path.join(outDir, "dc-result.part.json"),
  JSON.stringify({ source: "eastmoney-data", totalRequests: total, aborted, gapMs: GAP_MS, timeoutMs: TIMEOUT_MS, ua: UA, results }, null, 2));
console.log("part-result 已写入 " + path.join(outDir, "dc-result.part.json"));
if (aborted) process.exitCode = 3;
else if (results.some((x) => x.verdict !== "PASS")) process.exitCode = 1;
