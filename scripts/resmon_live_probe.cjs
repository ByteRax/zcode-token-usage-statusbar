#!/usr/bin/env node
/* resmon_live_probe.cjs —— 资源中心 A/B 被动性能探针（QA 用，非分发清单成员；04「修正测量」修订版）。
 *
 * 经真实 ZCode Electron 的 CDP 端口在宿主页面里做**只读、前台**测量：
 * rAF 帧间隔（真实时间窗）、PerformanceObserver longtask / long-animation-frame、DOM 规模、
 * JS Heap（CDP Performance.getMetrics）、可见性与焦点。不注入输入、不改配置、不改窗口尺寸。
 *
 * 目标纪律（04「修正测量」）：--port 必须显式给出（探针不得自带可默认连上用户真机窗口的端口）；
 * 目标必须唯一且匹配 app.asar renderer 特征——0 匹配或多匹配一律非零退出，禁止回退 pages[0]
 * （历史缺陷：错窗采样）。只测前台：采样前 document.visibilityState !== 'visible' 即拒绝并说明。
 * 隐藏期禁用本探针（隐藏窗 rAF 停发，数据无意义且违反隐藏期纪律）。
 *
 * 用法：
 *   node scripts/resmon_live_probe.cjs --port <N> [--window 30000] [--runs 3] [--gap 3000] [--label A] [--out results.jsonl]
 *
 * 输出：每次一行 JSON（stdout），并可选追加到 --out。帧统计在页面内用真实 performance.now 计算——
 * fake performance.now 不可用于耗时验收。 */
"use strict";
const http = require("http");

function parseArgs(argv) {
  const arg = (name) => {
    const i = argv.indexOf("--" + name);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : undefined;
  };
  const numOr = (name, dflt) => {
    const raw = arg(name);
    if (raw === undefined) return dflt;
    const n = Number(raw);
    return Number.isFinite(n) ? n : dflt;
  };
  const rawPort = arg("port");
  const portNum = rawPort === undefined ? NaN : Number(rawPort);
  return {
    port: Number.isFinite(portNum) && portNum > 0 ? portNum : null,   /* 必须显式给出；缺省为空 → main 非零退出 */
    windowMs: numOr("window", 30000),
    runs: numOr("runs", 3),
    gapMs: numOr("gap", 3000),
    label: arg("label") !== undefined ? String(arg("label")) : "A",
    out: arg("out") !== undefined ? String(arg("out")) : "",
  };
}

const RENDERER_URL_PATTERN = /app\.asar\/out\/renderer\/index\.html/;

/* 独占目标选择：必须唯一且匹配 app.asar renderer 特征；0/多匹配抛错，禁止回退 pages[0]。 */
function selectPage(pages) {
  const matches = (pages || []).filter((p) => p && RENDERER_URL_PATTERN.test(p.url || ""));
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) {
    throw new Error("NO_RENDERER_TARGET: 0 个匹配 app.asar renderer 特征的页面目标（目标必须唯一；禁止回退 pages[0]）");
  }
  const urls = matches.map((p) => String(p.url || "").slice(0, 80)).join(" | ");
  throw new Error("AMBIGUOUS_TARGET: 匹配到 " + matches.length + " 个 app.asar renderer 页面目标（要求唯一，无法证明独占）：" + urls);
}

/* 只测前台：非 visible 一律拒绝，拒绝原因必须说明前台专用语义。 */
function visibilityRefusal(visibilityState) {
  if (visibilityState === "visible") return null;
  return "HIDDEN_WINDOW: visibilityState=" + visibilityState + "（本探针只测前台；隐藏窗 rAF 停发、数据不可用作前台收益口径）";
}

function listPages(port) {
  return new Promise((resolve, reject) => {
    http.get("http://127.0.0.1:" + port + "/json/list", (res) => {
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
    // 隐藏窗口 rAF 停发：用定时器兜底结算，避免永不返回（正常使用前置检查已拒绝隐藏窗）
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

async function runSession(opts) {
  if (!opts.port) throw new Error("USAGE: --port 必须显式给出（探针不得默认连上 9229 等真机端口）");
  const pages = await listPages(opts.port);
  const page = selectPage(pages);   /* 0/多匹配在此抛错，绝不回退 pages[0] */
  const cdp = new Cdp(page.webSocketDebuggerUrl);
  await cdp.ready;
  /* 前台门：采样前拒绝隐藏窗（只测前台） */
  const vis = await cdp.send("Runtime.evaluate", { expression: "document.visibilityState", returnByValue: true });
  const refusal = visibilityRefusal(vis && vis.result ? vis.result.value : null);
  if (refusal) { cdp.close(); throw new Error(refusal); }
  const out = [];
  for (let r = 1; r <= opts.runs; r++) {
    const m0 = await cdp.send("Performance.enable").then(() => cdp.send("Performance.getMetrics")).catch(() => null);
    const res = await cdp.send("Runtime.evaluate", { expression: PAGE_PROBE + "(" + opts.windowMs + ")", awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) { cdp.close(); throw new Error("PROBE_ERROR " + JSON.stringify(res.exceptionDetails).slice(0, 300)); }
    const m1 = await cdp.send("Performance.getMetrics").catch(() => null);
    const pick = (m, k) => { const x = m && m.metrics.find((e) => e.name === k); return x ? x.value : null; };
    const row = Object.assign({ label: opts.label, run: r, target: (page.url || "").slice(0, 60), ua: null }, res.result.value, {
      heap: { start: pick(m0, "JSHeapUsedSize"), end: pick(m1, "JSHeapUsedSize"), nodesStart: pick(m0, "Nodes"), nodesEnd: pick(m1, "Nodes") },
    });
    const line = JSON.stringify(row);
    console.log(line);
    out.push(line);
    if (r < opts.runs) await new Promise((ok) => setTimeout(ok, opts.gapMs));
  }
  cdp.close();
  return out;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const out = await runSession(opts);
  if (opts.out) {
    const fs = require("fs");
    fs.appendFileSync(opts.out, out.join("\n") + "\n");
    console.error("appended " + out.length + " runs to " + opts.out);
  }
}

if (require.main === module) {
  main().catch((e) => {
    const msg = e && e.message || String(e);
    console.error(/^USAGE:/.test(msg) ? msg : "PROBE_FAIL " + msg);
    process.exit(1);
  });
}

module.exports = { parseArgs, selectPage, visibilityRefusal, RENDERER_URL_PATTERN, PAGE_PROBE };
