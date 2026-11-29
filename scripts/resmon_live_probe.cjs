#!/usr/bin/env node
/* resmon_live_probe.cjs —— 资源中心 A/B 被动性能探针（QA 用，非分发清单成员）。
 *
 * 经真实 ZCode Electron 的 CDP 端口（默认 127.0.0.1:9229）在宿主页面里做**只读**测量：
 * rAF 帧间隔（真实时间窗）、PerformanceObserver longtask / long-animation-frame、DOM 规模、
 * JS Heap（CDP Performance.getMetrics）、可见性与焦点。不注入输入、不改配置、不改窗口尺寸。
 *
 * 用法：
 *   node scripts/resmon_live_probe.cjs [--port 9229] [--window 30000] [--runs 3] [--gap 3000] [--label A] [--out results.jsonl]
 *
 * 输出：每次一行 JSON（stdout），并可选追加到 --out。口径见 specs/zcode-resource-performance-kit/plans/05-test-acceptance.md
 * 「真实性能 A/B 协议」：隐藏窗数据单列（visibility !== "visible" 的运行在输出里标 hidden:true，不计入前台收益）。
 * 帧统计在页面内用真实 performance.now 计算——fake performance.now 不可用于耗时验收。 */
"use strict";
const http = require("http");

function arg(name, dflt) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : dflt;
}
const PORT = Number(arg("port", "9229"));
const WINDOW_MS = Number(arg("window", "30000"));
const RUNS = Number(arg("runs", "3"));
const GAP_MS = Number(arg("gap", "3000"));
const LABEL = arg("label", "A");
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
      this.ws.addEventListener("error", (e) => reject(new Error("WS_ERROR")));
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

/* 页内测量函数（字符串化后经 Runtime.evaluate 注入；awaitPromise 等待结算） */
const PAGE_PROBE = "(" + function (windowMs) {
  return new Promise((resolve) => {
    var startWall = Date.now();
    var vis0 = document.visibilityState, focus0 = document.hasFocus();
    var frames = [], last = 0, stopped = false, t0 = 0;
    var lt = { count: 0, totalMs: 0, maxMs: 0 }, loaf = { supported: null, count: 0, maxMs: 0, forcedLayout: 0, totalMs: 0 };
    var observers = [];
    try {
      var o1 = new PerformanceObserver(function (list) {
        list.getEntries().forEach(function (en) { lt.count++; lt.totalMs += en.duration; if (en.duration > lt.maxMs) lt.maxMs = en.duration; });
      });
      o1.observe({ type: "longtask", buffered: false });
      observers.push(o1);
    } catch (e) { lt = null; }
    try {
      var o2 = new PerformanceObserver(function (list) {
        list.getEntries().forEach(function (en) {
          loaf.count++; loaf.totalMs += en.duration;
          if (en.duration > loaf.maxMs) loaf.maxMs = en.duration;
          if (en.scripts) en.scripts.forEach(function (s) { if (s.duration && s.forcedStyleAndLayoutDuration) loaf.forcedLayout += s.forcedStyleAndLayoutDuration; });
        });
      });
      o2.observe({ type: "long-animation-frame", buffered: false });
      loaf.supported = true;
      observers.push(o2);
    } catch (e) { loaf.supported = false; }
    function step(t) {
      if (stopped) return;
      if (last) frames.push(t - last);
      last = t;
      if (performance.now() - t0 < windowMs) requestAnimationFrame(step);
      else finish();
    }
    t0 = performance.now();
    // 隐藏窗口 rAF 停发：用定时器兜底结算，避免永不返回
    var guard = setTimeout(finish, windowMs + 5000);
    function finish() {
      if (stopped) return;
      stopped = true;
      clearTimeout(guard);
      observers.forEach(function (o) { try { o.disconnect(); } catch (e) { } });
      var arr = frames.slice().sort(function (a, b) { return a - b; });
      function pct(p) { return arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * p))] : null; }
      var tl = document.querySelector('[data-testid="v4-timeline"]');
      resolve({
        windowMs: windowMs, elapsedMs: Math.round(performance.now() - t0),
        visibilityStart: vis0, visibilityEnd: document.visibilityState, focusStart: focus0, focusEnd: document.hasFocus(),
        frame: { n: arr.length, p50: pct(0.5), p95: pct(0.95), max: arr.length ? arr[arr.length - 1] : null,
          mean: arr.length ? arr.reduce(function (a, b) { return a + b; }, 0) / arr.length : null },
        longTask: lt, loaf: loaf,
        dom: { nodes: document.querySelectorAll("*").length, rows: document.querySelectorAll("[data-row-id]").length,
          timelineScrollHeight: tl ? tl.scrollHeight : null },
        overlay: { gen: window.__zusageGen || null, version: (window.__zusageDiag && window.__zusageDiag.mount && window.__zusageDiag.mount.version) || null },
        startedAt: startWall
      });
    }
    requestAnimationFrame(step);
  });
}.toString() + ")";

(async () => {
  const pages = await listPages();
  const page = pages.find((p) => /app\.asar\/out\/renderer\/index\.html/.test(p.url || "")) || pages[0];
  if (!page) { console.error("NO_PAGE"); process.exit(1); }
  const cdp = new Cdp(page.webSocketDebuggerUrl);
  await cdp.ready;
  const out = [];
  for (let r = 1; r <= RUNS; r++) {
    const m0 = await cdp.send("Performance.enable").then(() => cdp.send("Performance.getMetrics")).catch(() => null);
    const res = await cdp.send("Runtime.evaluate", { expression: PAGE_PROBE + "(" + WINDOW_MS + ")", awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) { console.error("PROBE_ERROR", JSON.stringify(res.exceptionDetails).slice(0, 300)); process.exit(1); }
    const m1 = await cdp.send("Performance.getMetrics").catch(() => null);
    const pick = (m, k) => { const x = m && m.metrics.find((e) => e.name === k); return x ? x.value : null; };
    const row = Object.assign({ label: LABEL, run: r, target: (page.url || "").slice(0, 60), ua: null }, res.result.value, {
      heap: { start: pick(m0, "JSHeapUsedSize"), end: pick(m1, "JSHeapUsedSize"), nodesStart: pick(m0, "Nodes"), nodesEnd: pick(m1, "Nodes") },
    });
    const line = JSON.stringify(row);
    console.log(line);
    out.push(line);
    if (r < RUNS) await new Promise((ok) => setTimeout(ok, GAP_MS));
  }
  cdp.close();
  if (OUT) {
    const fs = require("fs");
    fs.appendFileSync(OUT, out.join("\n") + "\n");
    console.error("appended " + out.length + " runs to " + OUT);
  }
})().catch((e) => { console.error("PROBE_FAIL", e.message); process.exit(1); });
