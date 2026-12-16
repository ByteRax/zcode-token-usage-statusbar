#!/usr/bin/env node
/* P3 探测轮（加固 goal S3 解阻候选，2026-12-16）：emdatah5 两端点＋sina 排行 https 变体。
 * 纪律：诚实 UA、每端点 1 发、间隔 ≥5s、超时 5s、总 ≤5、样本脱敏（字段名＋行数）。 */
import https from "node:https";
import fs from "node:fs";
import path from "node:path";

const UA = "RaxBox-Market/4.0 (+https://github.com/ByteRax/zcode-token-usage-statusbar)";
const OUT = process.argv[2] || "/Users/smzdm/Projects/AI/goal-evidence/leekfund-v2-20261216/run-002/S3/wire-samples3";
fs.mkdirSync(OUT, { recursive: true });
const GAP = 5200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function get(url, extraHeaders = {}) {
  return new Promise((resolve) => {
    const req = https.get(url, { headers: { "User-Agent": UA, ...extraHeaders }, timeout: 5000 }, (res) => {
      const chunks = [];
      let n = 0;
      res.on("data", (c) => { n += c.length; if (n <= 200000) chunks.push(c); });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, bytes: Buffer.concat(chunks), total: n }));
      res.on("error", (e) => resolve({ status: 0, error: e.message }));
    });
    req.on("timeout", () => { req.destroy(); resolve({ status: 0, error: "timeout" }); });
    req.on("error", (e) => resolve({ status: 0, error: e.message }));
  });
}

const probes = [
  { name: "emdatah5-robots", url: "https://emdatah5.eastmoney.com/robots.txt" },
  { name: "emdatah5-updown", url: "https://emdatah5.eastmoney.com/dc/NXFXB/GetUpDownData" },
  { name: "emdatah5-hottheme", url: "https://emdatah5.eastmoney.com/dc/NXFXB/GetHotTheme" },
  { name: "sina-fund-rank-https", url: "https://vip.stock.finance.sina.com.cn/fund_center/data/jsonp.php/IO.XSRV2.CallbackList['raxboxprobe']/NetValueReturn_Service.NetValueReturnOpen?page=1&num=5&sort=form_year&asc=0&ccode=&type2=0&type3=" },
];

const results = [];
for (const p of probes) {
  const t0 = Date.now();
  const r = await get(p.url);
  const ms = Date.now() - t0;
  let body = r.bytes ? r.bytes.toString("utf8") : (r.error || "");
  const sample = {
    name: p.name, url: p.url, status: r.status, ms, totalBytes: r.total,
    contentType: r.headers ? r.headers["content-type"] : null,
    head: body.slice(0, 400).replace(/[^\x20-\x7e\u4e00-\u9fff]/g, "·"),
  };
  results.push(sample);
  fs.writeFileSync(path.join(OUT, p.name + ".txt"),
    `url: ${p.url}\nstatus: ${r.status}\nms: ${ms}\ntotalBytes: ${r.total}\ncontentType: ${sample.contentType}\nhead400: ${sample.head}\n`);
  console.log(`${p.name}: ${r.status} ${ms}ms ${r.total}B ${sample.contentType || r.error || ""}`);
  await sleep(GAP);
}
fs.writeFileSync(path.join(OUT, "p3-result.json"), JSON.stringify(results, null, 2));
console.log("done:", results.length, "probes");
