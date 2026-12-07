#!/usr/bin/env node
"use strict";
/* perf_cdp_probe.cjs —— 只读 CDP 实时性能探针（默认端口 9229；默认零写入/零副作用，--out 显式写报告文件例外）。
 * v670 审查修复：可信主帧校验真正接线——只在带插件标记（__zusageGen/__zusageDiag）的可信主帧上下文里采样，
 * 非插件页面一律不跑 rAF 循环。用法：node scripts/perf_cdp_probe.cjs [--port 9229] [--sec 5] [--out <file.json>] [--json] */
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

function parseCliArgs(argv = process.argv.slice(2)) {
  const args = { port: 9229, sec: 5, out: null, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i] || "");
    if (a === "-h" || a === "--help") args.help = true;
    else if (a === "--json") args.json = true;
    else if (a === "--port" && argv[i + 1]) args.port = Number(argv[++i]) || 9229;
    else if (a === "--sec" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n)) args.sec = Math.max(1, Math.min(60, Math.round(n)));
    } else if (a === "--out" && argv[i + 1]) args.out = argv[++i];
  }
  return args;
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
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || "cdp error"));
        else resolve(msg.result);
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
  }
  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(handler);
  }
  send(method, params) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error("cdp timeout: " + method));
        }
      }, 15000).unref();
    });
  }
  close() { try { this.ws.close(); } catch (_) { /* ignore */ } }
}

function metricMap(res) {
  const map = {};
  for (const m of (res && res.metrics) || []) map[m.name] = m.value;
  return map;
}

async function probeOne(page, opts) {
  const cdp = new Cdp(page.webSocketDebuggerUrl);
  await cdp.ready;
  try {
    // v670 审查修复：isTrustedMainFrameContext 真正接线——建执行上下文与主帧台账，锁定可信主帧 contextId
    const contextFrames = new Map();
    cdp.on("Runtime.executionContextCreated", (p) => {
      const c = p && p.context;
      if (!c) return;
      const aux = c.auxData || {};
      contextFrames.set(c.id, {
        isDefault: aux.isDefault !== false,
        contextType: "default",
        frameId: aux.frameId || null,
      });
    });
    await cdp.send("Runtime.enable");
    await cdp.send("Page.enable").catch(() => { /* Page 域不可用不阻塞，主帧校验退化为不比 frameId */ });
    let mainFrameId = null;
    try {
      const ft = await cdp.send("Page.getFrameTree");
      mainFrameId = ft && ft.frameTree && ft.frameTree.frame ? ft.frameTree.frame.id : null;
    } catch (_) { /* ignore */ }
    await new Promise((resolve) => { const t = setTimeout(resolve, 60); if (t && typeof t.unref === "function") t.unref(); });
    const findTrustedCtx = () => {
      for (const id of contextFrames.keys()) {
        if (isTrustedMainFrameContext({ executionContextId: id }, contextFrames, mainFrameId)) return id;
      }
      return null;
    };
    let trustedCtxId = findTrustedCtx();
    if (trustedCtxId == null) {
      // v670（R2 复审）：慢页面的上下文事件可能迟到，再等一拍重扫；仍没有才放弃（fail-safe 方向不变）
      await new Promise((resolve) => { const t = setTimeout(resolve, 150); if (t && typeof t.unref === "function") t.unref(); });
      trustedCtxId = findTrustedCtx();
    }
    if (trustedCtxId == null) return null;   // 找不到可信主帧上下文：不在此页采样
    const marker = await cdp.send("Runtime.evaluate", {
      expression: "!!(window.__zusageGen || window.__zusageDiag)",
      contextId: trustedCtxId,
      returnByValue: true,
    });
    if (!(marker && marker.result && marker.result.value === true)) return null;   // 非插件主帧：绝不把 rAF 采样循环跑进用户页面

    await cdp.send("Performance.enable");
    const m0 = metricMap(await cdp.send("Performance.getMetrics"));
    const expr = `(async () => {
      const frames = []; let last = 0; let id = 0;
      await new Promise((res) => {
        const tick = (t) => { if (last) frames.push(t - last); last = t; id = requestAnimationFrame(tick); };
        id = requestAnimationFrame(tick);
        setTimeout(() => { cancelAnimationFrame(id); res(); }, ${opts.sec * 1000});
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
    const evalRes = await cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true, contextId: trustedCtxId });
    const m1 = metricMap(await cdp.send("Performance.getMetrics"));
    return {
      port: opts.port,
      sec: opts.sec,
      target: { title: page.title || "", url: page.url || "" },
      trustedMainFrame: true,
      metricsDelta: diffMetrics(m0, m1),
      render: evalRes && evalRes.result ? evalRes.result.value : null,
    };
  } finally {
    cdp.close();
  }
}

async function runProbe(opts) {
  if (typeof WebSocket !== "function") throw new Error("Node >= 21 required (global WebSocket)");
  const targets = await httpGetJson(`http://127.0.0.1:${opts.port}/json/list`);
  const candidates = targets.filter((t) => t && t.type === "page" && t.webSocketDebuggerUrl && !String(t.url || "").startsWith("devtools://"));
  if (!candidates.length) throw new Error("no eligible page target on port " + opts.port);
  let lastError = null;
  for (const page of candidates) {
    try {
      const report = await probeOne(page, opts);
      if (report) return report;   // 只采带插件标记的可信主帧；其余目标跳过
    } catch (e) {
      lastError = e;   // v670（R2 复审）：目标级失败不静默吞掉，最终错误带上最后一条真实原因
    }
  }
  const reason = lastError ? `；最后目标错误：${lastError.message}` : "";
  throw new Error(`plugin main frame not found on port ${opts.port}（已检查 ${candidates.length} 个页面目标；非插件页面一律不采样${reason}）`);
}

async function main() {
  const opts = parseCliArgs();
  if (opts.help) {
    console.log("Usage: node scripts/perf_cdp_probe.cjs [--port 9229] [--sec 5] [--out file.json] [--json]");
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

module.exports = { parseCliArgs, diffMetrics, isTrustedMainFrameContext };
