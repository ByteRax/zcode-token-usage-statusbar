"use strict";
/* 无头 Chrome 里求值（隔离临时 profile，用完即清；不碰用户正在运行的 Chrome／ZCode）。
 * 没装 Chrome 或 Node 没有内建 WebSocket 时 skipReason 非空，调用方据此 { skip } 掉用例。
 *
 * SnowFX 5.2 R4 · 可执行能力探测：候选不再凭「文件在、可执行位在」入选（P2-02 的同类问题；上一轮的环境里
 * /usr/bin/chromium 是个启动脚本，主程序并不在——按旧写法它入选，每条浏览器用例都白等 20 秒再以「did not start」变红）。
 * 现在每个候选真跑一次带时限的 `--version`：退出码 0 且输出像 Chrome 才算可用（Windows 的 chrome.exe --version 不写控制台，
 * 那里只认退出码）；主程序不在、卡死、根本不是 Chrome 的一律落到下一个候选。探测在模块加载时做一次、按进程缓存
 * （node --test 每个文件一个进程：一个进程只探一次），单个候选至多 PROBE_TIMEOUT_MS、整轮至多 PROBE_BUDGET_MS。
 *
 * evalInChrome 的失败都是「执行失败」，不是「环境不可用」（环境不可用只走 skipReason）：错误带 code——
 *   CHROME_START_FAILED：探测通过的无头实例没在时限内开出调试端口；CDP_TIMEOUT：页面里求值超时；PAGE_EXCEPTION：页面抛错。
 * 测试体里的运行时跳过用 `t.skip(msg)`（模块级 test.skip() 只登记一条合成子测试，当前测试体照常跑）。 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const PROBE_TIMEOUT_MS = 4000, PROBE_BUDGET_MS = 10000;
const chromeCandidates = [process.env.ZUSAGE_TEST_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/chromium", "/usr/bin/google-chrome",
  process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, "Google/Chrome/Application/chrome.exe"),
  process.env["PROGRAMFILES(X86)"] && path.join(process.env["PROGRAMFILES(X86)"], "Google/Chrome/Application/chrome.exe")].filter(Boolean);

/* 探一个候选：能跑出 `--version` 且像 Chrome 才算可用。budgetMs 是这一轮剩多少时间可花。 */
function probeChrome(file, budgetMs) {
  const t0 = Date.now();
  let out = "";
  try {
    const res = spawnSync(file, ["--version"], { timeout: Math.max(250, Math.min(PROBE_TIMEOUT_MS, budgetMs)), killSignal: "SIGKILL", encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    if (res.error || res.signal || res.status !== 0) return { ok: false, why: res.error ? String(res.error.code || res.error.message) : res.signal ? "signal " + res.signal : "exit " + res.status };
    out = String(res.stdout || "") + String(res.stderr || "");
  } catch (e) { return { ok: false, why: String(e && e.code || e) }; }
  if (!/chrom/i.test(out) && process.platform !== "win32") return { ok: false, why: "not Chrome: " + out.trim().slice(0, 60) };
  return { ok: true, version: out.trim().split(/\r?\n/)[0], ms: Date.now() - t0 };
}
/* 逐个候选探，第一个可用的胜出；都不可用返回 null 并留下逐个的原因。 */
function resolveChrome(candidates) {
  const t0 = Date.now(), tried = [];
  let chrome = null, chromeVersion = null;
  for (const file of candidates) {
    const left = PROBE_BUDGET_MS - (Date.now() - t0);
    if (left <= 0) { tried.push(file + ": budget exhausted"); break; }
    const r = probeChrome(file, left);
    tried.push(file + ": " + (r.ok ? "ok " + r.version : r.why));
    if (r.ok) { chrome = file; chromeVersion = r.version; break; }
  }
  return { chrome, chromeVersion, tried };
}
const resolved = resolveChrome(chromeCandidates);
const chrome = resolved.chrome, chromeVersion = resolved.chromeVersion;
const skipReason = !chrome ? "Chromium/Chrome not available (" + resolved.tried.join("; ") + ")" : typeof WebSocket !== "function" ? "Node WebSocket not available" : false;

function chromeError(code, message) { const e = new Error(message); e.code = code; return e; }

/* opts.timeoutMs：页面里求值的时限（缺省 60 秒）；opts.startTimeoutMs：等调试端口开出来的时限（缺省 20 秒）。 */
async function evalInChrome(expression, opts) {
  const timeoutMs = opts && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 60000;
  const startTimeoutMs = opts && Number.isFinite(opts.startTimeoutMs) && opts.startTimeoutMs > 0 ? opts.startTimeoutMs : 20000;
  if (!chrome) throw chromeError("CHROME_UNAVAILABLE", String(skipReason));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "snowfx-headless-"));
  const fixture = path.join(temp, "fixture.html");
  fs.writeFileSync(fixture, "<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>");
  const args = ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-component-update",
    "--disable-extensions", "--disable-sync", "--no-proxy-server", "--use-mock-keychain", "--password-store=basic",
    "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "--user-data-dir=" + path.join(temp, "profile"), pathToFileURL(fixture).href];
  if (process.platform === "linux") args.push("--no-sandbox", "--disable-dev-shm-usage");
  const proc = spawn(chrome, args, { stdio: "ignore" });
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    let port = null;
    for (let i = 0; i < startTimeoutMs / 100 && !port; i++) { try { port = fs.readFileSync(path.join(temp, "profile", "DevToolsActivePort"), "utf8").split("\n")[0]; } catch (e) { await delay(100); } }
    if (!port) throw chromeError("CHROME_START_FAILED", "isolated Chrome did not start within " + startTimeoutMs + "ms: " + chrome + " (" + chromeVersion + ")");
    /* 调试端口文件已经出现、但 Chrome 在这一小段窗口里死掉或没开出页面：同样是「启动失败」，不是用例自己的异常。 */
    let ws;
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = Array.isArray(targets) ? targets.find((t) => t && t.type === "page") : null;
      if (!page || !page.webSocketDebuggerUrl) throw new Error("no page target");
      ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error("devtools socket error")); });
    } catch (e) {
      throw chromeError("CHROME_START_FAILED", "isolated Chrome started but its devtools endpoint is gone: " + String(e && e.message || e));
    }
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(chromeError("CDP_TIMEOUT", "CDP timed out after " + timeoutMs + "ms")), timeoutMs);
      ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) { clearTimeout(timer); resolve(m); } };
      ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    });
    ws.close();
    if (reply.result && reply.result.exceptionDetails) throw chromeError("PAGE_EXCEPTION", "page exception: " + JSON.stringify(reply.result.exceptionDetails.exception || reply.result.exceptionDetails.text));
    return reply.result.result.value;
  } finally {
    const running = proc.exitCode === null && !proc.signalCode;
    if (running) proc.kill("SIGKILL");
    if (running) await new Promise((resolve) => { const timer = setTimeout(resolve, 3000); proc.once("exit", () => { clearTimeout(timer); resolve(); }); });
    for (let i = 0; i < 3; i++) {
      try { fs.rmSync(temp, { recursive: true, force: true }); break; } catch (e) { await delay(200); }
    }
  }
}

module.exports = { evalInChrome, skipReason, chrome, chromeVersion, chromeCandidates, probeChrome, resolveChrome };
