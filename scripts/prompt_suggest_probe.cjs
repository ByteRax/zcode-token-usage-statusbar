#!/usr/bin/env node
"use strict";
/* prompt_suggest_probe.cjs —— 只读 CDP 探针：读取「建议下一条提示词」的宿主现场。
 * 零写入、零副作用：只做一次 Runtime.evaluate，不改 window、不发插件请求、不动输入框。
 * 用法：node scripts/prompt_suggest_probe.cjs [--port 9229] [--json]
 * 前置：ZCode 以 --remote-debugging-port=9229 启动，且建议功能已开启（否则诊断钩子不存在）。 */
const http = require("node:http");

function parseArgs(argv = process.argv.slice(2)) {
  const args = { port: 9229, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i] || "");
    if (a === "-h" || a === "--help") args.help = true;
    else if (a === "--json") args.json = true;
    else if (a === "--port" && argv[i + 1]) args.port = Number(argv[++i]) || 9229;
  }
  return args;
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { raw += c; });
      res.on("end", () => { try { resolve(JSON.parse(raw)); } catch (e) { reject(e); } });
    });
    req.on("error", reject);
    req.setTimeout(4000, () => { req.destroy(new Error("timeout")); });
  });
}

/* 只读表达式：只读状态与 DOM 计数，不写任何东西 */
const READ_ONLY_EXPR = `(() => {
  try {
    var st = window.__zusagePluginState || null;
    return JSON.stringify({
      gen: window.__zusageGen || null,
      suggestEnabled: st ? st.suggestEnabled : null,
      suggestContext: st ? st.suggestContext : null,
      enhanceContext: st ? st.enhanceContext : null,
      diagnostics: typeof window.__zuSuggestDiagnostics === "function" ? window.__zuSuggestDiagnostics() : null,
      ghostOverlays: document.querySelectorAll(".zu-ghost-overlay").length,
      panes: document.querySelectorAll("[data-session-pane-root]").length,
      composers: document.querySelectorAll('[data-testid="v4-composer-input"]').length,
      modelAnchors: document.querySelectorAll('[data-testid="v4-model-config"]').length,
      bridge: typeof window.__zusageGetExistingConversationStore === "function" &&
              typeof window.__zusageConversationDiagnostics === "function",
      lexicalBridges: document.querySelectorAll('[data-e2e-lexical-bridge="ready"]').length
    });
  } catch (e) { return JSON.stringify({ error: String((e && e.message) || e) }); }
})()`;

async function main() {
  const args = parseArgs();
  if (args.help) { console.log("用法：node scripts/prompt_suggest_probe.cjs [--port 9229] [--json]"); return 0; }
  if (typeof WebSocket !== "function") { console.error("需要 Node >= 21（全局 WebSocket）"); return 2; }
  let targets;
  try { targets = await httpGetJson(`http://127.0.0.1:${args.port}/json/list`); }
  catch (e) { console.error("连不上 CDP：" + e.message); return 2; }
  const pages = (targets || []).filter((t) => t && t.type === "page" && typeof t.webSocketDebuggerUrl === "string");
  if (!pages.length) { console.error("没有可用的页面目标"); return 2; }
  const out = [];
  for (const page of pages) {
    const result = await new Promise((resolve) => {
      let ws;
      const done = (v) => { try { ws && ws.close(); } catch (e) { } resolve(v); };
      try { ws = new WebSocket(page.webSocketDebuggerUrl); } catch (e) { return done({ error: String(e.message || e) }); }
      const timer = setTimeout(() => done({ error: "evaluate timeout" }), 5000);
      ws.addEventListener("open", () => {
        ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: READ_ONLY_EXPR, returnByValue: true, awaitPromise: false } }));
      });
      ws.addEventListener("message", (ev) => {
        let msg;
        try { msg = JSON.parse(String(ev.data)); } catch (e) { return; }
        if (msg.id !== 1) return;
        clearTimeout(timer);
        const value = msg.result && msg.result.result ? msg.result.result.value : null;
        let parsed = null;
        try { parsed = value ? JSON.parse(value) : null; } catch (e) { parsed = { raw: value }; }
        done({ url: page.url, title: page.title, data: parsed });
      });
      ws.addEventListener("error", () => { clearTimeout(timer); done({ error: "websocket error" }); });
    });
    out.push(result);
  }
  if (args.json) { console.log(JSON.stringify(out, null, 2)); return 0; }
  for (const item of out) {
    console.log("── " + (item.title || "") + " " + (item.url || ""));
    if (item.error) { console.log("   错误：" + item.error); continue; }
    const d = item.data || {};
    console.log("   代际：" + d.gen + "  建议开关：" + d.suggestEnabled + "  用途授权：" + JSON.stringify(d.suggestContext || null));
    console.log("   诊断：" + JSON.stringify(d.diagnostics || null));
    console.log("   幽灵层：" + d.ghostOverlays + "  pane：" + d.panes + "  输入框：" + d.composers +
                "  模型锚点：" + d.modelAnchors + "  Lexical 桥：" + d.lexicalBridges + "  宿主桥：" + d.bridge);
  }
  return 0;
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });
