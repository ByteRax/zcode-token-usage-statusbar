#!/usr/bin/env node
"use strict";
/* probe_host_compat.cjs —— 宿主 DOM 契约只读探针（支持 --snapshot <htmlPath> 与 --live）。 */
const fs = require("node:fs");
const http = require("node:http");

const HOST_SELECTOR_CONTRACTS = [
  { id: "sessionPane", critical: true, primary: '[data-testid="v4-session-pane-workspace-main"]', fallback: "[data-session-id]" },
  { id: "timeline", critical: true, primary: '[data-testid="v4-timeline"]', fallback: "[data-workspace-conversation-frame]" },
  { id: "composer", critical: true, primary: '[data-testid="v4-composer"]', fallback: "textarea" },
];

function evaluateSnapshotHtml(html) {
  const src = String(html || "");
  const results = HOST_SELECTOR_CONTRACTS.map((c) => {
    const pMatch = /data-testid="([^"]+)"/.exec(c.primary);
    const hitPrimary = pMatch ? src.includes(`data-testid="${pMatch[1]}"`) : false;
    const hitFallback = c.fallback.startsWith("[")
      ? src.includes(c.fallback.slice(1, -1))
      : new RegExp(`<${c.fallback}[\\s>]`, "i").test(src);
    const status = hitPrimary ? "ok" : (hitFallback ? "fallback" : "broken");
    return { id: c.id, critical: c.critical, status };
  });
  const brokenCritical = results.filter((r) => r.critical && r.status === "broken").length;
  return { mode: "snapshot", brokenCritical, results };
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let buf = "";
      res.on("data", (c) => { buf += c; });
      res.on("end", () => { try { resolve(JSON.parse(buf)); } catch (e) { reject(e); } });
    });
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("timeout")));
  });
}

async function evaluateLive(port = 9229) {
  if (typeof WebSocket !== "function") throw new Error("Node >= 21 required");
  const targets = await httpGetJson(`http://127.0.0.1:${port}/json/list`);
  const page = targets.find((t) => t && t.type === "page" && t.webSocketDebuggerUrl && !String(t.url || "").startsWith("devtools://"));
  if (!page) throw new Error("no eligible page target");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", () => rej(new Error("ws error")), { once: true });
  });
  const expr = `(() => {
    const contracts = ${JSON.stringify(HOST_SELECTOR_CONTRACTS)};
    const results = contracts.map((c) => {
      const p = !!document.querySelector(c.primary);
      const f = !!document.querySelector(c.fallback);
      return { id: c.id, critical: c.critical, status: p ? "ok" : (f ? "fallback" : "broken") };
    });
    return { mode: "live", brokenCritical: results.filter((r) => r.critical && r.status === "broken").length, results };
  })()`;
  const result = await new Promise((resolve, reject) => {
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id === 1) resolve(m.result && m.result.result && m.result.result.value);
    });
    ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: expr, returnByValue: true } }));
    setTimeout(() => reject(new Error("cdp timeout")), 5000).unref();
  });
  ws.close();
  if (result && typeof result === "object") {
    result.target = { title: page.title || "", url: page.url || "" };   // v670 审查修复：结果带目标标识，多窗口时连错目标可人工核对
  }
  return result;
}

async function main() {
  const argv = process.argv.slice(2);
  const snapIdx = argv.indexOf("--snapshot");
  if (snapIdx >= 0 && argv[snapIdx + 1]) {
    const html = fs.readFileSync(argv[snapIdx + 1], "utf8");
    console.log(JSON.stringify(evaluateSnapshotHtml(html), null, 2));
    return;
  }
  const portIdx = argv.indexOf("--port");
  const port = portIdx >= 0 && argv[portIdx + 1] ? Number(argv[portIdx + 1]) : 9229;
  console.log(JSON.stringify(await evaluateLive(port), null, 2));
}

if (require.main === module) {
  main().catch((e) => { console.error(e.message || e); process.exit(1); });
}

module.exports = { HOST_SELECTOR_CONTRACTS, evaluateSnapshotHtml };
