#!/usr/bin/env node
/* masteroff_real.cjs —— 在用户主窗口上验证「关总开关后观测器不等下一帧就停」（修复后的构建）。
 * 每一轮：读帧序号 → 关总开关 → 每 100ms 记一次 {观测器是否在跑（__zusageDiag.perf.on，实时）, 帧序号}，持续 2.5 秒
 * → 重开总开关，等观测器重新启动。重点看「关掉之后一帧都没来」的那些轮：观测器也必须停。
 * 只改 zusage3.show 里的 sysmon 位（经 __zusageRc.master，与设置面板等价）；跑前备份四个键，跑后逐字节比对，不一致就写回。
 * 用法：node masteroff_real.cjs [port=9229] [trials=6]   起跑前要求：键鼠空闲 ≥10 秒、页面可见。 */
"use strict";
const http = require("http");
const fs = require("fs");
const PORT = Number(process.argv[2] || 9229), TRIALS = Number(process.argv[3] || 6);
const KEYS = ["zusage3.show", "zusage3.sysmonCfg", "zusage3.sec", "zusage3.resTab"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { execFileSync } = require("child_process");
function listPages() {
  return new Promise((resolve, reject) => {
    http.get("http://127.0.0.1:" + PORT + "/json/list", (res) => { let b = ""; res.on("data", (c) => { b += c; }); res.on("end", () => { try { resolve(JSON.parse(b).filter((t) => t.type === "page" && t.title === "ZCode")); } catch (e) { reject(e); } }); }).on("error", reject);
  });
}
(async () => {
  const page = (await listPages())[0];
  if (!page) { console.error("NO_PAGE"); process.exit(2); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.addEventListener("open", ok); ws.addEventListener("error", () => no(new Error("ws"))); });
  let seq = 0; const pending = new Map();
  ws.addEventListener("message", (ev) => { const m = JSON.parse(ev.data); const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); });
  const send = (method, params) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params: params || {} })); });
  const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true }); if (r.exceptionDetails) throw new Error("eval: " + JSON.stringify(r.exceptionDetails).slice(0, 200)); return r.result.value; };
  const readKeys = () => ev("(function (keys) { var o = {}; keys.forEach(function (k) { o[k] = localStorage.getItem(k); }); return JSON.stringify(o); })(" + JSON.stringify(KEYS) + ")").then((v) => JSON.parse(v));
  const writeKeys = (b) => ev("(function (b) { Object.keys(b).forEach(function (k) { if (b[k] === null) localStorage.removeItem(k); else localStorage.setItem(k, b[k]); }); return true; })(" + JSON.stringify(b) + ")");
  const idle = () => { try { return Number(execFileSync("python3", ["/tmp/rc-guard/hid_idle.py"], { encoding: "utf8" }).trim()); } catch (e) { return -1; } };
  const st = () => ev("(function(){var d=window.__zusageDiag||{};var s=null;try{s=window.__zusageRc.store()}catch(e){}return JSON.stringify({on:d.perf?d.perf.on:null,seq:s&&s.seq!=null?s.seq:null,vis:document.visibilityState,master:!!(window.__zusageRc.cfg&&1)&&true})})()").then((v) => JSON.parse(v));

  if (idle() < 10) { console.error("NOT_IDLE " + idle()); process.exit(3); }
  const backup = await readKeys();
  fs.writeFileSync("/tmp/rc-guard/masteroff-real-backup.json", JSON.stringify(backup));
  const env0 = await st();
  if (env0.vis !== "visible" || env0.on !== 1) { console.error("PRECONDITION " + JSON.stringify(env0)); process.exit(4); }
  console.log("起跑：键鼠空闲 " + idle() + "s；观测器在跑，帧序号 " + env0.seq);
  const rows = [];
  for (let i = 1; i <= TRIALS; i++) {
    const s0 = await st();
    await ev("window.__zusageRc.master(false)");
    const t0 = Date.now();
    let firstOffMs = null, seqAtOff = null, last = s0, samples = [];
    while (Date.now() - t0 < 2500) {
      await sleep(100);
      last = await st();
      samples.push([Date.now() - t0, last.on, last.seq]);
      if (firstOffMs === null && last.on === 0) { firstOffMs = Date.now() - t0; seqAtOff = last.seq; }
    }
    const off = { trial: i, seqBefore: s0.seq, firstOffMs, seqAtOff, seqEnd: last.seq, framesUntilOff: firstOffMs === null ? null : seqAtOff - s0.seq, framesAfterOff: firstOffMs === null ? null : last.seq - seqAtOff, stopped: last.on === 0 };
    await ev("window.__zusageRc.master(true)");
    const t1 = Date.now();
    let restarted = null, s1;
    while (Date.now() - t1 < 4000) { await sleep(150); s1 = await st(); if (s1.on === 1) { restarted = Date.now() - t1; break; } }
    off.restartedMs = restarted;
    off.seqAfterRestart = s1 ? s1.seq : null;
    rows.push(off);
    console.log(JSON.stringify(off));
    if (idle() < 2) { console.error("USER_ACTIVE_ABORT at trial " + i); break; }
    await sleep(1500);
  }
  await sleep(300);
  const after = await readKeys();
  const diff = KEYS.filter((k) => after[k] !== backup[k]);
  let restoredNote = "配置与备份逐字节一致";
  if (diff.length) { await writeKeys(backup); const again = await readKeys(); restoredNote = "跑后不一致：" + diff.join(",") + " → 已写回，复核：" + (KEYS.every((k) => again[k] === backup[k]) ? "一致" : "仍不一致"); }
  const noFrame = rows.filter((r) => r.framesUntilOff === 0);
  const verdict = rows.every((r) => r.stopped) ? "PASS" : "FAIL";
  const summary = { at: new Date().toISOString(), port: PORT, trials: rows.length, verdict, stoppedAll: rows.every((r) => r.stopped), maxFirstOffMs: Math.max(...rows.map((r) => r.firstOffMs ?? 99999)), trialsWithoutAnyFrame: noFrame.length, stoppedInThose: noFrame.filter((r) => r.stopped).length, restartedAll: rows.every((r) => r.restartedMs !== null), restoredNote, rows };
  fs.writeFileSync("/tmp/rc-guard/masteroff-real-result.json", JSON.stringify(summary, null, 2));
  console.log("SUMMARY " + JSON.stringify({ ...summary, rows: undefined }));
  ws.close();
  process.exit(verdict === "PASS" && !diff.length ? 0 : 1);
})().catch((e) => { console.error("PROBE_ERROR " + (e && e.message)); process.exit(2); });
