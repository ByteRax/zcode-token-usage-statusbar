#!/usr/bin/env node
"use strict";
/* perf_cdp_probe.cjs —— 只读 CDP 实时性能探针（04「修正测量」修订版）。
 *
 * 目标纪律（独占隔离目标）：必须显式给出 --port 与 --target（页面目标 id 或 URL 特征）且恰好匹配 1 个
 * 页面目标；缺失、0 匹配或多匹配一律非零退出。禁止回退 pages[0]（历史缺陷：错窗采样）。
 *
 * 模式：
 * - --passive（默认）：只读 Performance.getMetrics 前后两端（可选 --trace 走 Tracing 域），除 marker
 *   身份校验外不往页面注入任何表达式——无 rAF、无定时器。零唤醒测量必须用本模式。
 * - --active-raf：会在页面里主动排 requestAnimationFrame 采样帧间隔——会主动排 rAF，禁止用于零唤醒测量；
 *   仅用于前台帧间隔健康检查，与 --passive 不得混用口径。
 *
 * 超时治理：采样时长上限 50s；RPC 超时 = 采样时长 + 15s（握手/排空余量）；任一 RPC 超时即断开连接、
 * 清空 pending 与定时器、进程不悬挂。采样窗口用 Node 侧外部时钟（外部时钟与页面采样隔离）。
 *
 * 用法：node scripts/perf_cdp_probe.cjs --port 9405 --target <id|url特征> [--sec 5] [--passive|--active-raf]
 *       [--trace] [--trace-out <file>] [--out <file.json>] [--json] */
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const SAMPLE_SEC_CAP = 50;           /* 采样时长上限：RPC 超时公式在长采样下才留得出握手/排空余量 */
const RPC_TIMEOUT_MARGIN_MS = 15000; /* RPC 超时 = 采样时长 + 15s */

function parseCliArgs(argv = process.argv.slice(2)) {
  const args = { port: null, sec: 5, out: null, json: false, help: false, target: null, mode: "passive", trace: false, traceOut: null };
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i] || "");
    if (a === "-h" || a === "--help") args.help = true;
    else if (a === "--json") args.json = true;
    else if (a === "--trace") args.trace = true;
    else if (a === "--passive") args.mode = "passive";
    else if (a === "--active-raf") args.mode = "active-raf";
    else if (a === "--port" && argv[i + 1]) {
      const n = Number(argv[++i]);
      args.port = Number.isFinite(n) && n > 0 ? n : null;   /* 不再默认 9229：探针不得自带可默认连上用户真机窗口的端口 */
    } else if (a === "--sec" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n)) args.sec = Math.max(1, Math.min(SAMPLE_SEC_CAP, Math.round(n)));
    } else if (a === "--target" && argv[i + 1]) {
      args.target = String(argv[++i]);
    } else if (a === "--out" && argv[i + 1]) args.out = argv[++i];
    else if (a === "--trace-out" && argv[i + 1]) args.traceOut = argv[++i];
  }
  return args;
}

function rpcTimeoutMs(sampleSec) {
  return Math.round(sampleSec * 1000) + RPC_TIMEOUT_MARGIN_MS;
}

/* 独占目标选择：id 精确匹配或 URL 特征子串；0/多匹配抛错（fail-closed，禁止回退首页面）。 */
function selectTarget(pages, spec) {
  if (!spec || !String(spec).trim()) throw new Error("--target 不能为空（独占隔离目标：id 或 URL 特征，且必须恰好匹配 1 个）");
  const matches = pages.filter((p) => p && (p.id === spec || (p.url && String(p.url).includes(spec))));
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) {
    throw new Error(`--target '${spec}' 有 0 个匹配页面目标（独占目标选择要求恰好 1 个；禁止回退 pages[0]）`);
  }
  const urls = matches.map((p) => `${p.id}:${String(p.url || "").slice(0, 80)}`).join(" | ");
  throw new Error(`--target '${spec}' 匹配 ${matches.length} 个页面目标（要求唯一，无法证明独占）：${urls}`);
}

function diffMetrics(a, b) {
  const keys = ["LayoutCount", "LayoutDuration", "RecalcStyleCount", "RecalcStyleDuration", "ScriptDuration", "TaskDuration"];
  const out = {};
  for (const k of keys) {
    if (typeof a[k] === "number" && typeof b[k] === "number") {
      const d = b[k] - a[k];
      out[k] = k.endsWith("Duration") ? Math.round(d * 10000) / 10 : Math.round(d);
    }
  }
  if (typeof b.JSHeapUsedSize === "number") {
    out.JSHeapUsedMB = Math.round((b.JSHeapUsedSize / (1024 * 1024)) * 10) / 10;
  }
  return out;
}

function isTrustedMainFrameContext(params, contextFrames, mainFrameId) {
  const ctxId = params && params.executionContextId;
  if (ctxId == null || !contextFrames || !contextFrames.has(ctxId)) return false;
  const meta = contextFrames.get(ctxId);
  if (!meta || !meta.isDefault) return false;
  if (meta.contextType && meta.contextType !== "default") return false;
  if (mainFrameId && meta.frameId && meta.frameId !== mainFrameId) return false;
  return true;
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let buf = "";
      res.on("data", (c) => { buf += c; });
      res.on("end", () => {
        try { resolve(JSON.parse(buf)); } catch (e) { reject(new Error("bad json: " + e.message)); }
      });
    });
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("timeout")));
  });
}

class Cdp {
  constructor(wsUrl, opts = {}) {
    const WSImpl = opts.WebSocketImpl || global.WebSocket;
    if (typeof WSImpl !== "function") throw new Error("Node >= 21 required (global WebSocket) 或显式注入 WebSocketImpl");
    this.timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 15000;
    this.id = 0;
    this.pending = new Map();
    this._timers = new Set();
    this._closed = false;
    this._closeCalled = false;
    this.listeners = new Map();
    this.ws = new WSImpl(wsUrl);
    this.ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch (e) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        this._timers.delete(p.timer);
        if (msg.error) p.reject(new Error(msg.error.message || "cdp error"));
        else p.resolve(msg.result);
        return;
      }
      if (msg.method && this.listeners.has(msg.method)) {
        for (const h of this.listeners.get(msg.method)) h(msg.params);
      }
    });
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", () => reject(new Error("ws error")), { once: true });
    });
    /* 目标断开/连接错误：快速失败——拒绝全部 pending、清定时器，绝不悬挂 */
    this.ws.addEventListener("close", () => this._onDown("cdp disconnected"));
    this.ws.addEventListener("error", () => this._onDown("cdp disconnected"));
  }
  get closeCalled() { return this._closeCalled; }
  get pendingCount() { return this.pending.size; }
  get activeTimers() { return this._timers.size; }
  _onDown(reason) {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pending.clear();
    this._timers.clear();
    this._closed = true;
  }
  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(handler);
  }
  send(method, params, { timeoutMs } = {}) {
    if (this._closed) return Promise.reject(new Error("cdp closed: " + method + "（连接已断开/关闭后再 send 一律拒绝）"));
    const id = ++this.id;
    try {
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    } catch (e) {
      this._onDown("cdp disconnected");
      return Promise.reject(new Error("cdp disconnected: " + method + "（" + e.message + "）"));
    }
    return new Promise((resolve, reject) => {
      const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : this.timeoutMs;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this._timers.delete(timer);
        reject(new Error("cdp timeout: " + method + "（" + limit + "ms）"));
        this.close();   /* 超时即断开：不留半开探针、不挂进程 */
      }, limit);
      this._timers.add(timer);
      this.pending.set(id, { resolve, reject, timer });
    });
  }
  close() {
    this._closeCalled = true;
    this._closed = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("cdp closed: pending RPC 已随连接关闭取消"));
    }
    this.pending.clear();
    for (const t of this._timers) clearTimeout(t);
    this._timers.clear();
    try { this.ws.close(); } catch (_) { /* ignore */ }
  }
}

function metricMap(res) {
  const map = {};
  for (const m of (res && res.metrics) || []) map[m.name] = m.value;
  return map;
}

const wait = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); if (typeof t.unref === "function") t.unref(); });

/* 建立可信主帧上下文并做 marker 身份校验；失败一律抛错（fail-closed，绝不换目标采样）。 */
async function attachTrustedMainFrame(cdp, page) {
  const contextFrames = new Map();
  cdp.on("Runtime.executionContextCreated", (p) => {
    const c = p && p.context;
    if (!c) return;
    const aux = c.auxData || {};
    contextFrames.set(c.id, { isDefault: aux.isDefault !== false, contextType: "default", frameId: aux.frameId || null });
  });
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable").catch(() => { /* Page 域不可用不阻塞，主帧校验退化为不比 frameId */ });
  let mainFrameId = null;
  try {
    const ft = await cdp.send("Page.getFrameTree");
    mainFrameId = ft && ft.frameTree && ft.frameTree.frame ? ft.frameTree.frame.id : null;
  } catch (_) { /* ignore */ }
  await wait(60);
  const findTrustedCtx = () => {
    for (const id of contextFrames.keys()) {
      if (isTrustedMainFrameContext({ executionContextId: id }, contextFrames, mainFrameId)) return id;
    }
    return null;
  };
  let trustedCtxId = findTrustedCtx();
  if (trustedCtxId == null) {
    // 慢页面的上下文事件可能迟到，再等一拍重扫；仍没有才放弃（fail-closed）
    await wait(150);
    trustedCtxId = findTrustedCtx();
  }
  if (trustedCtxId == null) throw new Error("非插件主帧（找不到可信主帧上下文）：拒绝采样 " + JSON.stringify(page.url || ""));
  const marker = await cdp.send("Runtime.evaluate", {
    expression: "!!(window.__zusageGen || window.__zusageDiag)",
    contextId: trustedCtxId,
    returnByValue: true,
  });
  if (!(marker && marker.result && marker.result.value === true)) {
    throw new Error("非插件主帧（marker 校验未通过）：拒绝采样 " + JSON.stringify(page.url || "") + "（显式目标也必须通过插件身份校验）");
  }
  return trustedCtxId;
}

/* 主动排 rAF 的采样表达式——仅 --active-raf 模式使用；会主动排 rAF，禁止用于零唤醒测量。 */
function buildActiveRafExpression(sampleMs) {
  return `(async () => {
      const frames = []; let last = 0; let id = 0;
      await new Promise((res) => {
        const tick = (t) => { if (last) frames.push(t - last); last = t; id = requestAnimationFrame(tick); };
        id = requestAnimationFrame(tick);
        setTimeout(() => { cancelAnimationFrame(id); res(); }, ${sampleMs});
      });
      frames.sort((a, b) => a - b);
      const p95 = frames.length ? Math.round(frames[Math.min(frames.length - 1, Math.ceil(frames.length * 0.95) - 1)] * 10) / 10 : 0;
      const gt100 = frames.filter((x) => x > 100).length;
      return {
        gen: window.__zusageGen ?? null,
        version: (window.__zusageDiag && window.__zusageDiag.version) || null,
        frameCount: frames.length,
        p95Ms: p95,
        gt100,
        verdict: (p95 <= 34 && gt100 === 0) ? "HEALTHY" : (p95 <= 90 ? "WARN" : "STALLED")
      };
    })()`;
}

async function probeOne(page, opts, deps) {
  const cdp = new deps.CdpImpl(page.webSocketDebuggerUrl, { timeoutMs: rpcTimeoutMs(opts.sec) });
  await cdp.ready;
  try {
    const trustedCtxId = await attachTrustedMainFrame(cdp, page);
    await cdp.send("Performance.enable");
    const m0 = metricMap(await cdp.send("Performance.getMetrics"));

    let traceChunks = 0;
    if (opts.trace) {
      cdp.on("Tracing.dataCollected", () => { traceChunks++; });
      await cdp.send("Tracing.start").catch(() => { });
    }
    /* 采样窗口用 Node 侧外部时钟（deps.delay），与页面采样隔离：被动模式不向页面注入任何计时器 */
    await deps.delay(opts.sec * 1000);
    const m1 = metricMap(await cdp.send("Performance.getMetrics"));
    if (opts.trace) await cdp.send("Tracing.end").catch(() => { });

    const report = {
      port: opts.port,
      sec: opts.sec,
      mode: opts.mode,
      rpcTimeoutMs: rpcTimeoutMs(opts.sec),
      target: { id: page.id || null, title: page.title || "", url: page.url || "" },
      trustedMainFrame: true,
      metricsDelta: diffMetrics(m0, m1),
    };
    if (opts.trace) {
      report.trace = { chunks: traceChunks };
      if (opts.traceOut) {
        fs.mkdirSync(path.dirname(path.resolve(opts.traceOut)), { recursive: true });
        fs.writeFileSync(opts.traceOut, JSON.stringify({ chunks: traceChunks }, null, 2) + "\n", "utf8");
        report.trace.out = opts.traceOut;
      }
    }
    if (opts.mode === "active-raf") {
      const expr = buildActiveRafExpression(opts.sec * 1000);
      const evalRes = await cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true, contextId: trustedCtxId });
      report.render = evalRes && evalRes.result ? evalRes.result.value : null;
    }
    return report;
  } finally {
    cdp.close();
  }
}

async function runProbe(opts, deps = {}) {
  if (!opts || !opts.port || !opts.target) {
    throw new Error("usage: 必须显式给出 --port 与 --target（独占隔离目标；缺失/多目标一律非零退出；禁止回退 pages[0]）");
  }
  const listTargets = deps.listTargets || httpGetJson;
  const CdpImpl = deps.CdpImpl || Cdp;
  const delay = deps.delay || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const targets = await listTargets(`http://127.0.0.1:${opts.port}/json/list`);
  const pages = (targets || []).filter((t) => t && t.type === "page" && t.webSocketDebuggerUrl && !String(t.url || "").startsWith("devtools://"));
  const page = selectTarget(pages, opts.target);   /* 0/多匹配在此抛错，绝不回退首页面 */
  return probeOne(page, opts, { CdpImpl, delay });
}

async function main() {
  const opts = parseCliArgs();
  if (opts.help) {
    console.log(`Usage: node scripts/perf_cdp_probe.cjs --port <N> --target <id|url特征> [--sec 5] [--out file.json] [--json]
  --passive（默认）  只读 Performance.getMetrics 前后两端（可选 --trace）；不往页面注入任何 rAF/定时器；零唤醒测量必须用本模式
  --active-raf      会主动排 rAF 测帧间隔——会主动排 rAF，禁止用于零唤醒测量
  --trace / --trace-out <file>   可选 Tracing 域采样与轨迹落盘
约束：--port 与 --target 必须显式给出且恰好匹配 1 个页面目标（缺失/0/多匹配一律非零退出，禁止回退 pages[0]）；
采样时长上限 ${SAMPLE_SEC_CAP}s；RPC 超时 = 采样时长 + ${RPC_TIMEOUT_MARGIN_MS / 1000}s；任一 RPC 超时即断开清理，进程不悬挂。`);
    return;
  }
  const report = await runProbe(opts);
  const text = JSON.stringify(report, null, 2);
  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, text + "\n", "utf8");
  }
  console.log(text);
}

if (require.main === module) {
  main().catch((e) => { console.error(e.message || e); process.exit(1); });
}

module.exports = { parseCliArgs, rpcTimeoutMs, selectTarget, diffMetrics, isTrustedMainFrameContext, Cdp, runProbe, buildActiveRafExpression, SAMPLE_SEC_CAP };
