#!/usr/bin/env node
/* tiptap_probe.cjs —— 夹具 / 真机通用：资源中心 Tooltip 的页签，真实鼠标点击能不能切过去。
 * 步骤：开焦点模拟（让文档像真实窗口一样有焦点）→ 经 API 打开 Tooltip（总览）→ 用 CDP 真实鼠标点「系统」页签
 * → 读 aria-selected 与 document.activeElement；再用合成 .click() 点一次作对照。
 * 用法：node tiptap_probe.cjs <port> [--no-focus-emulation] [openTab] */
"use strict";
const http = require("http");
const PORT = Number(process.argv[2] || 9340), NOFE = process.argv.indexOf("--no-focus-emulation") >= 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function listPages() {
  return new Promise((resolve, reject) => {
    http.get("http://127.0.0.1:" + PORT + "/json/list", (res) => { let b = ""; res.on("data", (c) => { b += c; }); res.on("end", () => { try { resolve(JSON.parse(b).filter((t) => t.type === "page")); } catch (e) { reject(e); } }); }).on("error", reject);
  });
}
(async () => {
  const page = (await listPages())[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.addEventListener("open", ok); ws.addEventListener("error", () => no(new Error("ws"))); });
  let seq = 0; const pending = new Map();
  ws.addEventListener("message", (ev) => { const m = JSON.parse(ev.data); const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); });
  const send = (method, params) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params: params || {} })); });
  const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error("eval: " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  if (!NOFE) await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const sel = () => ev("(function(){var tip=document.querySelector('.zu-rc-tip');if(!tip)return 'no-tip';var a=document.activeElement;return JSON.stringify({disp:getComputedStyle(tip).display,hasFocus:document.hasFocus(),active:a?(a.tagName+'.'+String(a.className).slice(0,30)+'['+(a.getAttribute('data-zu-rc-tab')||a.getAttribute('data-testid')||'')+']'):null,tabs:[].map.call(tip.querySelectorAll('.zu-rc-tab'),function(t){return t.getAttribute('data-zu-rc-tab')+'='+t.getAttribute('aria-selected')}).join(' ')})})()");
  await ev("window.__zusageRc.master(true)");
  await sleep(1200);
  await ev("window.__zusageRc.tip('.zu-rc-root', 'overview', '', true)");
  await sleep(600);
  console.log("打开后：", await sel());
  const rect = JSON.parse(await ev("(function(){var t=document.querySelector('.zu-rc-tip .zu-rc-tab[data-zu-rc-tab=\"system\"]');if(!t)return 'null';var r=t.getBoundingClientRect();return JSON.stringify({x:r.x,y:r.y,w:r.width,h:r.height})})()"));
  const x = rect.x + rect.w / 2, y = rect.y + rect.h / 2;
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" }); await sleep(80);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 }); await sleep(40);
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 }); await sleep(400);
  console.log("真实点击「系统」后：", await sel());
  await ev("document.querySelector('.zu-rc-tip .zu-rc-tab[data-zu-rc-tab=\"performance\"]').click()");
  await sleep(300);
  console.log("合成 .click()「性能」后：", await sel());
  await ev("window.__zusageRc.tipHide()");
  ws.close();
})().catch((e) => { console.error("PROBE_ERROR " + (e && e.message)); process.exit(2); });
