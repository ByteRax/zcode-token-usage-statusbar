#!/usr/bin/env node
/* resmon_leak_probe.cjs —— 资源中心 30 分钟泄漏记录（QA 用，非分发清单成员）。
 *
 * 经真实 ZCode Electron 的 CDP 端口（默认 127.0.0.1:9229）只读采样：JS 堆、DOM 节点数、
 * 事件监听器数、脚本 / 文档数（CDP Performance.getMetrics + Runtime.getHeapUsage），以及渲染端
 * 资源中心自身的结构规模（V2 帧键数、观测帧环点数、任务条目数、diag 计数）。
 * 不注入输入、不改配置、不改窗口。
 *
 * 用法：node scripts/resmon_leak_probe.cjs [--port 9229] [--every 300000] [--minutes 30] [--out file.jsonl]
 * 输出：每次采样一行 JSON（stdout），并追加到 --out。口径见 plans/05「至少 30min 无持续增长」。 */
"use strict";
const http = require("http");
const fs = require("fs");

function arg(name, dflt) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : dflt;
}
const PORT = Number(arg("port", "9229"));
const EVERY_MS = Number(arg("every", "300000"));
const MINUTES = Number(arg("minutes", "30"));
const OUT = arg("out", "");

function listPages() {
  return new Promise((resolve, reject) => {
    http.get("http://127.0.0.1:" + PORT + "/json/list", (res) => {
      let buf = "";
      res.on("data", (c) => { buf += c; });
      res.on("end", () => {
        let pages;
        try { pages = JSON.parse(buf).filter((p) => p.type === "page"); } catch (e) { return reject(new Error("BAD_ENDPOINT " + buf.slice(0, 80))); }
        resolve(pages);
      });
    }).on("error", (e) => reject(new Error("CDP_DOWN " + e.message)));
  });
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.seq = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", () => reject(new Error("WS_ERROR")));
    });
    this.ws.addEventListener("message", (ev) => {
      const d = JSON.parse(ev.data);
      if (d.id && this.pending.has(d.id)) {
        const p = this.pending.get(d.id);
        this.pending.delete(d.id);
        if (d.error) p.reject(new Error(d.error.message)); else p.resolve(d.result);
      }
    });
  }
  send(method, params) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  close() { try { this.ws.close(); } catch (e) { } }
}

/* 页内只读：资源中心自身结构规模（ring 总点数 / 键数、事件条数、本地样本数、diag 计数） */
const PAGE_STATE = "(" + function () {
  var out = { domNodes: document.querySelectorAll("*").length, gen: window.__zusageGen || null, rc: null };
  try {
    var R = window.__zusageRc;
    if (R && R.store && R.perf) {
      var st = R.store(), perf = R.perf() || {};
      /* 门面不暴露历史查询；ring 点数由常量封顶（每键 512 点 × 15 分钟），这里只记录可见的结构规模 */
      var tasksLen = perf.tasks ? (Array.isArray(perf.tasks) ? perf.tasks.length : Object.keys(perf.tasks).length) : null;
      var d = window.__zusageDiag || {};
      out.rc = {
        v2: st ? { gen: st.gen, seq: st.seq, keys: Object.keys(st.s || {}).length } : null,
        tasks: tasksLen, notify: perf.notify ? { n: perf.notify.count !== undefined ? perf.notify.count : null } : null,
        perfRingFrames: perf.frame ? perf.frame.n : null,
        diag: { rcV2: d.rcV2 || null, perf: d.perf ? { on: d.perf.on, err: d.perf.err } : null, rcFrameErr: d.rcFrameErr || "", rcTickErr: d.rcTickErr || "", rcSetErr: d.rcSetErr || "" }
      };
    }
  } catch (e) { out.rcError = String(e && e.message || e); }
  return out;
}.toString() + ")()";

(async () => {
  const pages = await listPages();
  const page = pages.find((p) => /app\.asar\/out\/renderer\/index\.html/.test(p.url || "")) || pages[0];
  if (!page) { console.error("NO_PAGE"); process.exit(1); }
  const cdp = new Cdp(page.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send("Performance.enable").catch(() => { });
  const startedAt = Date.now();
  const samples = Math.max(2, Math.round(MINUTES * 60000 / EVERY_MS) + 1);
  for (let k = 0; k < samples; k++) {
    if (k) await new Promise((ok) => setTimeout(ok, EVERY_MS));
    const heap = await cdp.send("Runtime.getHeapUsage").catch(() => null);
    const met = await cdp.send("Performance.getMetrics").catch(() => null);
    const st = await cdp.send("Runtime.evaluate", { expression: PAGE_STATE, returnByValue: true }).catch(() => null);
    const pick = (name) => { const x = met && met.metrics.find((m) => m.name === name); return x ? x.value : null; };
    const row = {
      at: new Date().toISOString(), tMin: Math.round((Date.now() - startedAt) / 60000 * 10) / 10,
      visibility: await cdp.send("Runtime.evaluate", { expression: "document.visibilityState", returnByValue: true }).then((r) => r.result.value).catch(() => null),
      heapUsedMB: heap ? Math.round(heap.usedSize / 1048576 * 10) / 10 : null,
      heapTotalMB: heap ? Math.round(heap.totalSize / 1048576 * 10) / 10 : null,
      nodes: pick("Nodes"), listeners: pick("JSEventListeners"), documents: pick("Documents"), frames: pick("Frames"),
      taskSec: pick("TaskDuration"), scriptSec: pick("ScriptDuration"), layoutCount: pick("LayoutCount"), recalcStyleCount: pick("RecalcStyleCount"),
      page: st && st.result ? st.result.value : null
    };
    const line = JSON.stringify(row);
    console.log(line);
    if (OUT) fs.appendFileSync(OUT, line + "\n");
  }
  cdp.close();
})().catch((e) => { console.error("LEAK_PROBE_FAIL", e.message); process.exit(1); });
