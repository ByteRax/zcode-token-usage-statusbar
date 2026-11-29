#!/usr/bin/env node
/* resmon_fixture_feed.cjs —— 给无头 Chrome 里的 QA 复刻页持续喂 V2 帧的「模拟主进程」（QA 用，非分发清单成员）。
 *
 * 验收脚本 resmon_live_accept.cjs 的场景默认依赖真实主进程采样；夹具里没有主进程，由本脚本经 CDP
 * 每隔 interval 毫秒调用页面里的 window.__zusageSysmon(frame) 推一帧：样本形状与数值来自 --samples
 * 指定的真机 store 只读导出，叠加小幅抖动。**这是夹具数据，不是实时采样。**
 *
 * 用法：node scripts/resmon_fixture_feed.cjs --port 9333 --samples live-samples.json [--interval 5000] [--seconds 600]
 * 页面导航 / 重载后自动重连；到时或收到 SIGTERM 即退出。 */
"use strict";
const http = require("http");
const fs = require("fs");

function arg(name, dflt) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : dflt;
}
const PORT = Number(arg("port", "9333"));
const INTERVAL = Number(arg("interval", "5000"));
const SECONDS = Number(arg("seconds", "600"));
const raw = JSON.parse(fs.readFileSync(arg("samples", ""), "utf8"));
const SAMPLES = typeof raw === "string" ? JSON.parse(raw) : raw;   // cdp_eval 的输出是再包一层的字符串
const started = Date.now();
let seq = 0;

function jitter(v, pct) { return typeof v === "number" && isFinite(v) ? v * (1 + (Math.random() * 2 - 1) * pct) : v; }
function frame() {
  const now = Date.now(), s = {};
  for (const key of Object.keys(SAMPLES)) {
    const x = Object.assign({}, SAMPLES[key], { sampledAt: now - Math.floor(Math.random() * 800) });
    if (x.state === "ok" && typeof x.value === "number") x.value = jitter(x.value, 0.08);
    if (x.values && typeof x.values === "object") {
      x.values = Object.assign({}, x.values);
      for (const k of Object.keys(x.values)) if (typeof x.values[k] === "number" && !/At|Min|procs|scanned|cores|n$|Total/.test(k)) x.values[k] = jitter(x.values[k], 0.08);
    }
    s[key] = x;
  }
  const cpuPct = 12 + Math.random() * 6, memPct = 62 + Math.random() * 3, free = 43 + Math.random() * 2;
  return {
    v: 1, ts: now,
    cpu: { state: "ok", pct: cpuPct, cores: 14, load: [1.8, 2.5, 2.9], sampledAt: now },
    mem: { state: "ok", total: 51539607552, used: Math.round(51539607552 * memPct / 100), avail: Math.round(51539607552 * (1 - memPct / 100) * 0.6), pct: memPct, wired: 41606840000, swap_total: 0, swap_used: 0, sampledAt: now },
    disk: { state: "ok", sampledAt: now, vols: [
      { id: "/", name: "Macintosh HD", mount: "/", role: "system", total: 994662586368, used: Math.round(994662586368 * (1 - free / 100)), avail: Math.round(994662586368 * free / 100), free_pct: free },
      { id: "/System/Volumes/Data", name: "Data", mount: "/System/Volumes/Data", role: "project", total: 994662586368, used: Math.round(994662586368 * (1 - free / 100)), avail: Math.round(994662586368 * free / 100), free_pct: free }],
      projects: [] },
    v2: { v: 2, gen: 1, seq: ++seq, ts: now, caps: {}, s },
  };
}

function listPages() {
  return new Promise((resolve, reject) => {
    http.get("http://127.0.0.1:" + PORT + "/json/list", (res) => {
      let buf = ""; res.on("data", (c) => { buf += c; });
      res.on("end", () => { try { resolve(JSON.parse(buf).filter((p) => p.type === "page")); } catch (e) { reject(e); } });
    }).on("error", reject);
  });
}

(async () => {
  while ((Date.now() - started) / 1000 < SECONDS) {
    let ws = null;
    try {
      const pages = await listPages();
      const page = pages[0];
      if (!page) throw new Error("no page");
      ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((ok, no) => { ws.addEventListener("open", ok); ws.addEventListener("error", () => no(new Error("ws"))); });
      let id = 0; const pending = new Map();
      ws.addEventListener("message", (ev) => { const d = JSON.parse(ev.data); if (pending.has(d.id)) { pending.get(d.id)(d.result); pending.delete(d.id); } });
      const send = (method, params) => new Promise((ok) => { const i = ++id; pending.set(i, ok); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
      while ((Date.now() - started) / 1000 < SECONDS) {
        const r = await send("Runtime.evaluate", { expression: "!!(window.__zusageSysmon && window.__zusageRc)", returnByValue: true });
        if (r && r.result && r.result.value) await send("Runtime.evaluate", { expression: "window.__zusageSysmon(" + JSON.stringify(frame()) + ")" });
        await new Promise((ok) => setTimeout(ok, INTERVAL));
      }
    } catch (e) { await new Promise((ok) => setTimeout(ok, 1000)); }
    if (ws) { try { ws.close(); } catch (e) { } }
  }
  process.exit(0);
})();
process.on("SIGTERM", () => process.exit(0));
