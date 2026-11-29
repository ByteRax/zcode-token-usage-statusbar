#!/usr/bin/env node
/* resmon_live_actions.cjs —— 在真实 ZCode 窗口上验证主进程白名单动作（冷文件 inject-main.cjs 是否生效）。
 *
 * 经渲染端的插件请求队列（window.__zusagePluginRequests）向主进程发动作，回执按 requestId 截获——
 * 与设置面板走的是同一条桥（仓库规则 tests.md §4「主进程模块行为可免 UI 验证」）。
 *
 * 默认只发两类动作，**对用户零副作用**：
 *   - 只读探测：resmon-caps / resmon-log-status / resmon-lagfix-scan / resmon-migrate-read / resmon-probe；
 *   - 应当被拒的非法入参（非法日志配置、非法行、空报告、非法来源、未知动作）。
 * 只有显式 --allow-writes 才跑会落盘的那几个（开关诊断日志、追加日志行、保存报告）；跑完会把本次生成的
 * 报告文件删掉，诊断日志开关恢复成跑前的状态。
 *
 * 冷文件只有完全重启 ZCode 才会加载：主进程还 answering「unknown …」时本脚本判 ready=false、退出码 3，
 * 不算失败，等重启后再跑。
 *
 * 用法：node scripts/resmon_live_actions.cjs [--port 9229] [--out <目录>] [--allow-writes] [--wait-ready-ms 0]
 *   --wait-ready-ms N：页面 / 桥还没就绪时最多等 N 毫秒（给守候进程用）。
 * 输出：<out>/summary.json、<out>/results.md；stdout 一行 JSON。QA 用，非分发清单成员。 */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");

if (typeof WebSocket !== "function") { console.error("需要 Node ≥ 21（全局 WebSocket）"); process.exit(1); }
function arg(name, dflt) { const i = process.argv.indexOf("--" + name); return i >= 0 && process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : dflt; }
const PORT = Number(arg("port", "9229"));
const OUT = path.resolve(arg("out", path.join("specs", "zcode-resource-performance-kit", "evidence", "accept-main-process")));
const ALLOW_WRITES = process.argv.indexOf("--allow-writes") >= 0;
const WAIT_READY = Number(arg("wait-ready-ms", "0"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function listPages() {
  return new Promise((resolve, reject) => {
    http.get("http://127.0.0.1:" + PORT + "/json/list", (res) => { let b = ""; res.on("data", (c) => { b += c; }); res.on("end", () => { try { resolve(JSON.parse(b).filter((t) => t.type === "page")); } catch (e) { reject(new Error("BAD_ENDPOINT")); } }); }).on("error", (e) => reject(new Error("CDP_DOWN " + e.code)));
  });
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url); this.seq = 0; this.pending = new Map(); this.dead = false;
    this.ready = new Promise((ok, no) => { this.ws.addEventListener("open", () => ok()); this.ws.addEventListener("error", () => no(new Error("WS_ERROR"))); });
    this.ws.addEventListener("close", () => { this.dead = true; for (const p of this.pending.values()) p.reject(new Error("CDP_CLOSED")); this.pending.clear(); });
    this.ws.addEventListener("message", (ev) => {
      let d; try { d = JSON.parse(ev.data); } catch (e) { return; }
      const pend = this.pending.get(d.id);
      if (!pend) return;
      this.pending.delete(d.id);
      if (d.error) pend.reject(new Error(d.error.message)); else pend.resolve(d.result);
    });
  }
  send(method, params, timeoutMs) {
    if (this.dead) return Promise.reject(new Error("CDP_DEAD"));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      let timer = null;
      const settle = (fn) => { if (timer) { clearTimeout(timer); timer = null; } fn(); };
      timer = setTimeout(() => { this.pending.delete(id); settle(() => reject(new Error("CDP_TIMEOUT " + method))); }, timeoutMs || 10000);
      if (timer.unref) timer.unref();
      this.pending.set(id, { resolve: (v) => settle(() => resolve(v)), reject: (e) => settle(() => reject(e)) });
      try { this.ws.send(JSON.stringify({ id, method, params: params || {} })); } catch (e) { this.pending.delete(id); settle(() => reject(e)); }
    });
  }
  close() { try { this.ws.close(); } catch (e) { } }
}

(async () => {
  const deadline = Date.now() + WAIT_READY;
  let cdp = null;
  // 等页面与桥：窗口可能刚起、浮层还没注入
  for (;;) {
    try {
      const pages = await listPages();
      const page = pages.find((p) => /app\.asar\/out\/renderer/.test(p.url || "")) || pages[0];
      if (page) {
        cdp = new Cdp(page.webSocketDebuggerUrl);
        await Promise.race([cdp.ready, sleep(5000).then(() => { throw new Error("握手超时"); })]);
        const ok = await cdp.send("Runtime.evaluate", { expression: "!!(window.__zusageRc && typeof window.__zusageRc.cfg === \"function\" && Array.isArray(window.__zusagePluginRequests))", returnByValue: true });
        if (ok.result && ok.result.value === true) break;
      }
      if (cdp) { cdp.close(); cdp = null; }
    } catch (e) { if (cdp) { cdp.close(); cdp = null; } }
    if (Date.now() >= deadline) {
      const summary = { at: new Date().toISOString(), port: PORT, ready: false, reason: "页面或插件桥不可用（ZCode 未运行、调试端口未开或浮层未注入）", results: [] };
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
      console.log(JSON.stringify({ ready: false, reason: summary.reason }));
      process.exit(3);
    }
    await sleep(Math.min(3000, Math.max(250, deadline - Date.now())));
  }

  const ev = async (expr) => {
    const r = await cdp.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }, 15000);
    if (r.exceptionDetails) throw new Error("eval: " + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  };
  let n = 0;
  const call = async (action, payload, waitMs) => {
    const id = "rc-actions-" + Date.now().toString(36) + "-" + (++n);
    const expr = `(async () => {
      const id = ${JSON.stringify(id)};
      const orig = window.__zusagePluginResult;
      window.__rcActionReplies = window.__rcActionReplies || {};
      window.__zusagePluginResult = function (r) { if (r && r.id === id) { window.__rcActionReplies[id] = r; return; } if (typeof orig === "function") { try { orig(r); } catch (e) { } } };
      if (!Array.isArray(window.__zusagePluginRequests)) window.__zusagePluginRequests = [];
      window.__zusagePluginRequests.push(Object.assign({ requestId: id }, ${JSON.stringify(Object.assign({ action }, payload || {}))}));
      const t0 = Date.now();
      while (Date.now() - t0 < ${waitMs || 8000}) {
        if (window.__rcActionReplies[id]) { const r = window.__rcActionReplies[id]; window.__zusagePluginResult = orig; delete window.__rcActionReplies[id]; return JSON.stringify(r); }
        await new Promise((ok) => setTimeout(ok, 100));
      }
      window.__zusagePluginResult = orig;
      return "null";
    })()`;
    const raw = await ev(expr);
    return raw === "null" ? null : JSON.parse(raw);
  };

  const results = [];
  const rec = (id, title, status, detail) => { results.push(Object.assign({ id, title, status }, detail || {})); };
  const ready = await call("resmon-caps", {});
  const env = JSON.parse(await ev("JSON.stringify({ platform: navigator.platform, inner: [innerWidth, innerHeight], version: (window.__zusageDiag && window.__zusageDiag.mount && window.__zusageDiag.mount.version) || null, gen: window.__zusageGen || null })"));
  if (!ready || ready.ok !== true) {
    const reason = ready && ready.error ? String(ready.error) : "无回执";
    if (/unknown|not supported|不支持/i.test(reason) || !ready) {
      const summary = { at: new Date().toISOString(), port: PORT, ready: false, reason: "主进程还没加载含资源中心的冷文件（" + reason + "）——需要完全退出并重启 ZCode", env, results: [] };
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
      console.log(JSON.stringify({ ready: false, reason: summary.reason }));
      cdp.close(); process.exit(3);
    }
  }

  /* ---------- 只读探测 ---------- */
  const caps = ready;
  rec("caps", "resmon-caps：能力表与日志状态", caps && caps.ok === true && caps.caps && typeof caps.caps === "object" && caps.log ? "PASS" : "FAIL",
    { reply: caps, note: caps && caps.caps ? "能力表 " + Object.keys(caps.caps).length + " 项" : "" });
  const log0 = await call("resmon-log-status", {});
  rec("log-status", "resmon-log-status：只读状态", log0 && log0.ok === true && typeof log0.enabled === "boolean" ? "PASS" : "FAIL", { reply: log0 });
  const scan = await call("resmon-lagfix-scan", {});
  const scanShape = scan && scan.ok === true && ["installed", "pending", "optout", "asarMarked"].every((k) => typeof scan[k] === "boolean" || scan[k] === null);
  rec("lagfix-scan", "resmon-lagfix-scan：外部 lagfix 静态扫描", scanShape ? (scan.asarMarked === null ? "FAIL" : "PASS") : "FAIL",
    { reply: scan, note: scan && scan.asarMarked === null ? "asarMarked 为 null：归档本体读不到（Electron 归档感知 fs 问题回归）" : "" });
  const mig = await call("resmon-migrate-read", { source: "lagfix-settings" });
  rec("migrate-read", "resmon-migrate-read：只读迁移镜像", mig && (mig.ok === true || mig.ok === false) ? "PASS" : "FAIL", { reply: mig, note: mig && mig.ok === false ? "无外部 lagfix 设置或读不到，按契约返回错误" : "" });
  const probe = await call("resmon-probe", { timeoutMs: 200 });
  const expectWinOnly = /darwin|mac/i.test(env.platform || "");
  rec("probe", "resmon-probe：窗口响应探针", probe && (expectWinOnly ? probe.ok === false && probe.error === "windows-only" : typeof probe.ok === "boolean") ? "PASS" : "FAIL", { reply: probe });

  /* ---------- 应当被拒的非法入参（零副作用） ---------- */
  const rejects = [
    ["log-config-bad-budget", "resmon-log-config：预算不在档位", "resmon-log-config", { enabled: true, budgetMB: 7, retentionDays: 14 }],
    ["log-config-bad-type", "resmon-log-config：enabled 不是布尔", "resmon-log-config", { enabled: "yes", budgetMB: 50, retentionDays: 14 }],
    ["log-config-bad-days", "resmon-log-config：保留天数越界", "resmon-log-config", { enabled: true, budgetMB: 50, retentionDays: 99 }],
    ["log-append-bad", "resmon-log-append：lines 不是数组", "resmon-log-append", { lines: "not-an-array" }],
    ["report-save-bad", "resmon-report-save：text 不是字符串", "resmon-report-save", { text: 123 }],
    ["report-save-empty", "resmon-report-save：空文本", "resmon-report-save", { text: "" }],
    ["migrate-read-bad", "resmon-migrate-read：非法来源", "resmon-migrate-read", { source: "other" }],
    ["probe-bad", "resmon-probe：超时越界", "resmon-probe", { timeoutMs: 5 }],
    ["unknown", "未知动作", "resmon-nope", {}],
  ];
  if (log0 && log0.ok === true && log0.enabled === false) rejects.push(["log-append-disabled", "resmon-log-append：日志未启用时拒写", "resmon-log-append", { lines: ["[00:00:00] rc-actions probe (must be rejected)"] }]);
  for (const [id, title, action, payload] of rejects) {
    const r = await call(action, payload);
    const rejected = r && r.ok === false && typeof r.error === "string";
    rec(id, title + " → 应被拒", rejected ? "PASS" : "FAIL", { reply: r });
  }
  /* 手动取消是后加的冷文件动作：没有在途探针时任何平台都答 no probe in flight（非 Windows 的探测立即 windows-only，不会在途）。
   * 入参一律不看；旧冷文件会把它当未知动作——用它区分「冷文件已加载」 */
  const cx = await call("resmon-probe-cancel", { srcKey: 999, id: 999 });
  rec("probe-cancel-none", "resmon-probe-cancel：没有在途探针 → no probe in flight（入参一律不看）",
    cx && cx.ok === false && cx.error === "no probe in flight" ? "PASS" : "FAIL", { reply: cx });
  if (!(log0 && log0.ok === true && log0.enabled === false)) rec("log-append-disabled", "resmon-log-append：日志未启用时拒写", "SKIP", { note: "用户当前开着诊断日志，不向用户的日志写测试行" });

  /* ---------- 会落盘的动作（显式 --allow-writes） ---------- */
  if (ALLOW_WRITES && log0 && log0.ok === true) {
    const wasEnabled = !!log0.enabled;
    const budget = log0.budgetMB, days = log0.retentionDays;
    let savedPath = null;
    try {
      const on = await call("resmon-log-config", { enabled: true, budgetMB: budget, retentionDays: days });
      rec("log-config-on", "resmon-log-config：开日志", on && on.ok === true && on.log && on.log.enabled === true ? "PASS" : "FAIL", { reply: on });
      const ap = await call("resmon-log-append", { lines: ["[00:00:00] rc-actions 写入验证（可忽略）", "[00:00:01] rc-actions 含 URL 的行应被整行丢弃 https://example.invalid/x"] });
      rec("log-append", "resmon-log-append：两行里含 URL 的一行被丢弃", ap && ap.ok === true && ap.written === 1 && ap.dropped >= 1 ? "PASS" : "FAIL", { reply: ap });
      const st = await call("resmon-log-status", {});
      rec("log-status-on", "resmon-log-status：开日志后字节数 > 0", st && st.ok === true && st.enabled === true && st.bytes > 0 && st.files >= 1 ? "PASS" : "FAIL", { reply: st });
      const rep = await call("resmon-report-save", { text: "# 资源与性能诊断报告\n\nresmon_live_actions 写入验证（可忽略）。\n" });
      rec("report-save", "resmon-report-save：落盘并返回路径", rep && rep.ok === true && typeof rep.path === "string" ? "PASS" : "FAIL", { reply: rep });
      if (rep && rep.ok === true && typeof rep.path === "string") {
        let exists = false; try { exists = fs.statSync(rep.path).isFile(); } catch (e) { exists = false; }
        rec("report-file", "报告文件确实存在", exists ? "PASS" : "FAIL", { path: rep.path });
        savedPath = rep.path;
      }
    } finally {
      if (savedPath) { try { fs.unlinkSync(savedPath); } catch (e) { } }   // 只删本次生成的这一个报告文件
      if (!wasEnabled) { const off = await call("resmon-log-config", { enabled: false, budgetMB: budget, retentionDays: days }); rec("log-config-off", "resmon-log-config：恢复成跑前（关）", off && off.ok === true && off.log && off.log.enabled === false ? "PASS" : "FAIL", { reply: off }); }
    }
  } else if (ALLOW_WRITES) {
    rec("writes", "会落盘的动作", "SKIP", { note: "读不到日志状态，未执行写入验证" });
  }

  const counts = results.reduce((m, r) => { m[r.status] = (m[r.status] || 0) + 1; return m; }, {});
  const summary = { at: new Date().toISOString(), port: PORT, ready: true, allowWrites: ALLOW_WRITES, env, counts, results };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
  const md = ["# 主进程动作验证（" + summary.at + "）", "", "环境：`" + JSON.stringify(env) + "`；端口 " + PORT + "；写入验证：" + (ALLOW_WRITES ? "开" : "关"), "",
    "| 状态 | ID | 场景 | 回执 / 备注 |", "|---|---|---|---|"]
    .concat(results.map((r) => "| " + r.status + " | " + r.id + " | " + r.title + " | " + String((r.note ? r.note + " " : "") + JSON.stringify(r.reply || {})).replace(/\|/g, "／").slice(0, 300) + " |"));
  fs.writeFileSync(path.join(OUT, "results.md"), md.join("\n") + "\n");
  console.log(JSON.stringify({ ready: true, counts, out: path.relative(process.cwd(), OUT) }));
  cdp.close();
  process.exit(counts.FAIL ? 1 : 0);
})().catch((e) => { console.error("ACTIONS_FAIL", e.message); process.exit(2); });
