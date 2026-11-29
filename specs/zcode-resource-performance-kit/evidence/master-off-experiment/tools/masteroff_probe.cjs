#!/usr/bin/env node
/* masteroff_probe.cjs —— 夹具页实验：总开关关闭后，观测器 / 补丁的停用是不是只能等「下一帧」才发生。
 * 步骤：等观测器启动 → 等一帧刚到 → 立刻关总开关 → 每 200ms 记一次 {观测器是否仍在跑, 最新帧序号}，
 * 直到下一帧到达后再记几拍 → 恢复总开关。只连夹具页（无头 Chrome），不碰用户的 ZCode。
 * 用法：node masteroff_probe.cjs <port> [maxMs=12000] */
"use strict";
const http = require("http");
const PORT = Number(process.argv[2] || 9336), MAX_MS = Number(process.argv[3] || 12000);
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
  const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true }); if (r.exceptionDetails) throw new Error("eval: " + JSON.stringify(r.exceptionDetails).slice(0, 200)); return r.result.value; };
  const snap = () => ev("(function(){var p=window.__zusageRc&&window.__zusageRc.perf?window.__zusageRc.perf():null;var d=window.__zusageDiag||{};var st=null;try{st=window.__zusageRc.store()}catch(e){}return JSON.stringify({t:Date.now(),started:((window.__zusageDiag||{}).perf||{}).on===1,master:window.__zusageRc.cfg()?undefined:undefined,seq:(st&&st.seq!=null)?st.seq:(d.rcV2&&d.rcV2.seq!=null?d.rcV2.seq:null),patch:(function(){try{var a=window.__zusageRc.patches();return a.filter(function(x){return x&&x.patchId==='pace'})[0].appliedState}catch(e){return 'ERR'}})()})})()");
  if (process.argv[4] === "--reload") { await send("Page.enable"); send("Page.reload", { ignoreCache: true }).catch(() => { }); await sleep(3500); }
  let s = JSON.parse(await snap());
  console.log("初始:", JSON.stringify(s), "build:", await ev("(function(){try{var st=Array.from(document.querySelectorAll('style')).map(function(x){return x.textContent}).join('');return st.indexOf('cancelprobe')>=0?'has-cancelprobe':'n/a'}catch(e){return 'ERR'}})()"));
  await ev("window.__zusageRc.master(true)");   // 夹具页默认总开关关：先打开，等观测器随帧启动
  const t0 = Date.now();
  while (s.started !== true && Date.now() - t0 < 15000) { await sleep(200); s = JSON.parse(await snap()); }
  console.log("观测器:", JSON.stringify(s));
  const seq0 = s.seq;
  while (s.seq === seq0 && Date.now() - t0 < 15000) { await sleep(50); s = JSON.parse(await snap()); }   // 等一帧刚到
  console.log("一帧刚到:", JSON.stringify(s));
  const at = Date.now();
  await ev("window.__zusageRc.master(false)");
  const rows = [];
  let lastSeq = s.seq, frames = 0;
  while (Date.now() - at < MAX_MS && frames < 1) {
    await sleep(200);
    s = JSON.parse(await snap());
    if (s.seq !== lastSeq) { frames++; }
    rows.push({ ms: Date.now() - at, started: s.started, seq: s.seq });
    lastSeq = s.seq;
  }
  for (let i = 0; i < 6; i++) { await sleep(200); s = JSON.parse(await snap()); rows.push({ ms: Date.now() - at, started: s.started, seq: s.seq }); }
  console.log("关总开关后逐拍（200ms）:");
  for (const r of rows) console.log("  ", JSON.stringify(r));
  await ev("window.__zusageRc.master(true)");
  await sleep(1500);
  console.log("恢复后:", await snap());
  ws.close();
})().catch((e) => { console.error("PROBE_ERROR " + (e && e.message)); process.exit(2); });
