#!/usr/bin/env node
/* 金十 MCP 冒烟（准入证据用）：Token 只从环境变量 JIN10_TOKEN 读，不落盘、不回显；输出里出现 Token 原文一律替换。
 * 用法：JIN10_TOKEN='你的 Token' node scripts/jin10_smoke.mjs [输出目录]
 * 步骤：initialize → tools/list →（可选）get_quote 一档。离线分析之外的唯一真实请求入口，手动运行。 */
import fs from "node:fs";
import path from "node:path";

const URL_ = "https://mcp.jin10.com/mcp";
const token = process.env.JIN10_TOKEN || "";
if (!token) { console.error("缺 JIN10_TOKEN（在命令行临时传入，不要写进任何文件）"); process.exit(2); }
const outDir = process.argv[2] || "";
const scrub = (s) => String(s).split(token).join("<token>");
let session = "";

async function rpc(method, params, id) {
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer " + token };
  if (session) headers["Mcp-Session-Id"] = session;
  const t0 = Date.now();
  const res = await fetch(URL_, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }), signal: AbortSignal.timeout(20000) });
  const sid = res.headers.get("mcp-session-id");
  if (sid) session = sid;
  const text = scrub(await res.text());
  const ct = res.headers.get("content-type") || "";
  let msg = null;
  const line = text.split("\n").map((x) => x.trim()).filter((x) => x.startsWith("data:")).map((x) => x.slice(5).trim()).pop();
  const body = line || text;
  try { msg = JSON.parse(body); } catch { /* 非 JSON 原样留证 */ }
  return { status: res.status, ms: Date.now() - t0, contentType: ct, raw: text.slice(0, 2000), msg };
}

const steps = [];
let failed = false;
/* 结论进退出码：任一步不是 2xx、回包不是 JSON、JSON-RPC 报错、或工具调用回了 isError，都算没过
 * （MCP 的工具级错误载荷在 result.isError 里，不在 JSON-RPC error 字段）。证据照常落盘（含失败现场），
 * 但自动化与存档流程据退出码判定——以前除缺 Token（2）外一律 0，失败冒烟与成功不可区分。 */
const stepFailed = (r) => !(r.status >= 200 && r.status < 300) || !r.msg || !!r.msg.error
  || !!(r.msg.result && r.msg.result.isError === true);
const step = (name, r) => {
  if (stepFailed(r)) failed = true;
  steps.push({ name, status: r.status, ms: r.ms, contentType: r.contentType, body: r.msg || r.raw });
  console.log(`[${name}] http=${r.status} ${r.ms}ms ${r.contentType}`);
  console.log(scrub(JSON.stringify(r.msg || r.raw)).slice(0, 1500));
};
try {
  step("initialize", await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raxbox-jin10-smoke", version: "1" } }, 1));
  step("tools/list", await rpc("tools/list", {}, 2));
  if (process.env.JIN10_SMOKE_QUOTE === "1") {
    step("tools/call get_quote", await rpc("tools/call", { name: "get_quote", arguments: { symbol: "XAUUSD" } }, 3));
  }
} catch (e) {
  failed = true;
  steps.push({ name: "error", message: scrub(e && e.message ? e.message : e) });
  console.log("[error]", scrub(e && e.message ? e.message : e));
}
if (outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, "jin10-smoke-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json");
  fs.writeFileSync(file, scrub(JSON.stringify({ url: URL_, at: new Date().toISOString(), ok: !failed, steps }, null, 2)));
  console.log("saved", file);
}
if (failed) {
  console.error("冒烟未通过（见上方步骤；退出码 1）");
  process.exitCode = 1;
}
