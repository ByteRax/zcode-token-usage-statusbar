"use strict";
/* 无头 Chrome 里求值（隔离临时 profile，用完即清；不碰用户正在运行的 Chrome／ZCode）。
 * 没装 Chrome 或 Node 没有内建 WebSocket 时 skipReason 非空，调用方据此 { skip } 掉用例。
 *
 * SnowFX 5.2 R4 · 可执行能力探测：候选不再凭「文件在、可执行位在」入选（P2-02 的同类问题；上一轮的环境里
 * /usr/bin/chromium 是个启动脚本，主程序并不在——按旧写法它入选，每条浏览器用例都白等 20 秒再以「did not start」变红）。
 * 现在每个候选真跑一次带时限的 `--version`：退出码 0 且输出像 Chrome 才算可用（Windows 的 chrome.exe --version 不写控制台，
 * 那里只认退出码）；主程序不在、卡死、根本不是 Chrome 的一律落到下一个候选。探测在模块加载时做一次、按进程缓存
 * （node --test 每个文件一个进程：一个进程只探一次），单个候选至多 PROBE_TIMEOUT_MS、整轮至多 PROBE_BUDGET_MS。
 * ZUSAGE_TEST_CHROME 显式指定的路径排在第一位、照旧优先；它不可用时同样落到后面的候选，但 browserNote 会写明
 * 「哪个候选为什么落选、最后用的是哪个」——浏览器用例把这一行报进诊断，回退不再无声。
 *
 * SnowFX 5.2 R4.1（P1-01 配套）· 执行失败与环境缺失分清：evalInChrome 的失败都是「执行失败」，不是「环境不可用」
 * （环境不可用只走 skipReason），错误带 code：
 *   CHROME_UNAVAILABLE   没有探测可用的浏览器；
 *   CDP_UNAVAILABLE      Node 没有 fetch／WebSocket，连不上调试端口；
 *   CHROME_START_FAILED  探测通过的无头实例没在时限内开出调试端口（含端口文件残缺、/json 取不到页面、套接字开不了）；
 *   CHROME_EXITED        隔离实例在开出调试端口之前、或在应答之前就退出了（崩溃）；
 *   CDP_TIMEOUT          页面里求值超时；
 *   CDP_CLOSED           应答到达前调试套接字出错或关闭；
 *   CDP_PROTOCOL／CDP_ERROR 调试回话不是 JSON、或 CDP 自己回了 error；
 *   PAGE_EXCEPTION       页面抛错。
 * 等端口、等套接字打开、等应答三段都有时限，进程一退出立刻收场，不再空等满时限；临时 profile 在所有出口都清，清不掉的
 * 记进 leftoverProfiles（正常恒为空）。测试体里的运行时跳过用 `t.skip(msg)`（模块级 test.skip() 只登记一条合成子测试）。
 * createHeadlessEvaluator(deps) 把 spawn／fetch／WebSocket／目录操作做成可注入的依赖——只为测试能用假件走完故障路径，
 * 生产用模块级的 evalInChrome（真件）。 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const PROBE_TIMEOUT_MS = 4000, PROBE_BUDGET_MS = 10000;
const START_TIMEOUT_MS = 20000, EVAL_TIMEOUT_MS = 60000, KILL_WAIT_MS = 3000;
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
/* 实际选中的浏览器＋落选的候选（有回退时才列）：测试把它报进诊断行。 */
const browserNote = chrome ? chrome + "（" + chromeVersion + "）" + (resolved.tried.length > 1 ? "；落选：" + resolved.tried.slice(0, -1).join("；") : "") : null;

function chromeError(code, message) { const e = new Error(message); e.code = code; return e; }

/* 端口文件两行：首行端口号、次行浏览器目标的路径。文件还是空的、或写了一半（"内容不完整"）都当作还没好，返回 null。
 * 端口按 --remote-debugging-port=0 由系统从临时端口段里挑，恒 ≥1024——半截的 "93"／"933" 过不了这一条；上界 65535（超出不是端口号）。 */
function parseDevToolsPort(text) {
  const lines = String(text).split("\n");
  const port = lines[0].trim();
  return /^\d{1,5}$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535 && (lines[1] || "").trim().length > 0 ? port : null;
}

/* 隔离实例的求值器。deps 只给测试注入假件；缺省全是真件。 */
function createHeadlessEvaluator(deps) {
  const d = deps || {};
  const spawnImpl = d.spawn || spawn;
  const fetchImpl = "fetch" in d ? d.fetch : (typeof fetch === "function" ? fetch : null);
  const WebSocketImpl = "WebSocket" in d ? d.WebSocket : (typeof WebSocket === "function" ? WebSocket : null);
  const chromePath = "chrome" in d ? d.chrome : chrome;
  const chromeVer = "chromeVersion" in d ? d.chromeVersion : chromeVersion;
  const unavailable = "skipReason" in d ? d.skipReason : skipReason;
  const io = {
    mkdtempSync: d.mkdtempSync || fs.mkdtempSync, writeFileSync: d.writeFileSync || fs.writeFileSync, readFileSync: d.readFileSync || fs.readFileSync,
    rmSync: d.rmSync || fs.rmSync, tmpdir: d.tmpdir || os.tmpdir, toFileURL: d.pathToFileURL || pathToFileURL,
  };
  const leftoverProfiles = [];   /* 没清掉的临时目录：正常恒为空 */
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  /* opts.timeoutMs：页面里求值的时限（缺省 60 秒）；opts.startTimeoutMs：等调试端口开出来、套接字连上的时限（缺省 20 秒）。 */
  async function evalInChrome(expression, opts) {
    const timeoutMs = opts && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : EVAL_TIMEOUT_MS;
    const startTimeoutMs = opts && Number.isFinite(opts.startTimeoutMs) && opts.startTimeoutMs > 0 ? opts.startTimeoutMs : START_TIMEOUT_MS;
    if (!chromePath) throw chromeError("CHROME_UNAVAILABLE", String(unavailable));
    if (!fetchImpl || !WebSocketImpl) throw chromeError("CDP_UNAVAILABLE", "Node 没有 fetch／WebSocket，连不上隔离实例的调试端口");
    const temp = io.mkdtempSync(path.join(io.tmpdir(), "snowfx-headless-"));
    let proc = null, exited = false, exitInfo = null, spawnError = null;
    const onExit = (code, signal) => { exited = true; exitInfo = { code: code, signal: signal }; };
    try {
      /* 建夹具、拼参数也在 try 里：写盘失败（磁盘满等）同样要走到 finally 清掉临时目录（R4.1 对抗审查 P3）。 */
      const fixture = path.join(temp, "fixture.html");
      io.writeFileSync(fixture, "<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>");
      const args = ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-component-update",
        "--disable-extensions", "--disable-sync", "--no-proxy-server", "--use-mock-keychain", "--password-store=basic",
        "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "--user-data-dir=" + path.join(temp, "profile"), io.toFileURL(fixture).href];
      if (process.platform === "linux") args.push("--no-sandbox", "--disable-dev-shm-usage");
      proc = spawnImpl(chromePath, args, { stdio: "ignore" });
      proc.once("exit", onExit);
      proc.once("error", (err) => { spawnError = err; });
      const exitText = () => "isolated Chrome exited (code " + (exitInfo && exitInfo.code) + ", signal " + (exitInfo && exitInfo.signal) + ")";
      /* 启动段（同一个时限 startTimeoutMs）：等端口文件写完整 → 向 /json 要页面目标 → 打开页面套接字。每一步没成都在时限内
       * 重试并重读端口文件（半截的端口、还没开出的页面目标都是暂时的）；进程先退（或 spawn 出错）→ CHROME_EXITED／
       * CHROME_START_FAILED；到时限 → CHROME_START_FAILED，端口文件残缺的内容与最后一次故障写进原因。 */
      const deadline = Date.now() + startTimeoutMs;
      const where = chromePath + " (" + chromeVer + ")";
      let ws = null, malformed = null, lastFault = null;
      while (ws === null) {
        if (spawnError) throw chromeError("CHROME_START_FAILED", "isolated Chrome could not be spawned: " + String(spawnError && spawnError.message || spawnError));
        if (exited) throw chromeError("CHROME_EXITED", exitText() + " before its devtools endpoint was ready: " + where);
        const left = deadline - Date.now();
        if (left <= 0) throw chromeError("CHROME_START_FAILED", "isolated Chrome did not start within " + startTimeoutMs + "ms: " + where +
          (malformed !== null ? " — DevToolsActivePort 内容不完整：" + JSON.stringify(malformed) : "") + (lastFault ? " — " + lastFault : ""));
        let raw = null;
        try { raw = io.readFileSync(path.join(temp, "profile", "DevToolsActivePort"), "utf8"); } catch (e) { /* 文件还没出现 */ }
        const port = raw === null ? null : parseDevToolsPort(raw);
        if (port === null) {
          if (raw !== null) malformed = String(raw).split("\n")[0].trim().slice(0, 40);
          await delay(100);
          continue;
        }
        try {
          const targets = await (await (fetchImpl)("http://127.0.0.1:" + port + "/json", { signal: AbortSignal.timeout(left) })).json();
          const page = Array.isArray(targets) ? targets.find((t) => t && t.type === "page" && t.webSocketDebuggerUrl) : null;
          if (!page) { lastFault = (Array.isArray(targets) ? "no page target in /json (targets=" + targets.length + ")" : "/json is not a target list") + " on port " + port; await delay(100); continue; }
          const socket = new WebSocketImpl(page.webSocketDebuggerUrl);
          const openMs = Math.max(1, deadline - Date.now());
          await new Promise((resolve, reject) => {
            const finish = (err) => { clearTimeout(timer); socket.onopen = socket.onerror = socket.onclose = null; if (err) reject(err); else resolve(); };
            const timer = setTimeout(() => finish(new Error("devtools socket did not open within " + openMs + "ms")), openMs);
            socket.onopen = () => finish(null);
            socket.onerror = () => finish(new Error("devtools socket error"));
            socket.onclose = (ev) => finish(new Error("devtools socket closed before opening" + (ev && ev.code !== undefined ? " (code " + ev.code + ")" : "")));
          });
          ws = socket;
        } catch (e) {
          if (exited) throw chromeError("CHROME_EXITED", exitText() + " before its devtools endpoint was ready: " + String(e && e.message || e));
          lastFault = String(e && e.message || e);
          await delay(100);
        }
      }
      /* 发求值、等 id＝1 的应答：超时／套接字关闭／进程退出都立即收场。 */
      const reply = await new Promise((resolve, reject) => {
        const onProcExit = () => settle(chromeError("CHROME_EXITED", exitText() + " before replying"));
        const settle = (err, value) => {
          clearTimeout(timer);
          proc.removeListener("exit", onProcExit);
          ws.onmessage = ws.onerror = ws.onclose = null;
          if (err) reject(err); else resolve(value);
        };
        const timer = setTimeout(() => settle(chromeError("CDP_TIMEOUT", "CDP timed out after " + timeoutMs + "ms")), timeoutMs);
        proc.once("exit", onProcExit);
        ws.onmessage = (e) => {
          let m;
          try { m = JSON.parse(e.data); } catch (err) { return settle(chromeError("CDP_PROTOCOL", "devtools message is not JSON: " + String(e && e.data).slice(0, 80))); }
          if (m && m.id === 1) settle(null, m);
        };
        ws.onerror = () => settle(chromeError("CDP_CLOSED", "devtools socket error while waiting for the reply"));
        ws.onclose = (ev) => settle(chromeError("CDP_CLOSED", "devtools socket closed before the reply" + (ev && ev.code !== undefined ? " (code " + ev.code + (ev.reason ? ", " + ev.reason : "") + "))" : "")));
        if (exited) return onProcExit();
        try { ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })); }
        catch (e) { settle(chromeError("CDP_CLOSED", "devtools send failed: " + String(e && e.message || e))); }
      });
      try { ws.close(); } catch (e) { /* 已关 */ }
      if (reply.error) throw chromeError("CDP_ERROR", "CDP error " + reply.error.code + ": " + reply.error.message);
      if (!reply.result) throw chromeError("CDP_PROTOCOL", "CDP reply has no result: " + JSON.stringify(reply).slice(0, 160));
      if (reply.result.exceptionDetails) throw chromeError("PAGE_EXCEPTION", "page exception: " + JSON.stringify(reply.result.exceptionDetails.exception || reply.result.exceptionDetails.text));
      if (!reply.result.result || typeof reply.result.result !== "object") throw chromeError("CDP_PROTOCOL", "CDP reply carries no evaluation result: " + JSON.stringify(reply).slice(0, 160));
      return reply.result.result.value;
    } finally {
      if (proc && !exited) {
        try { proc.kill("SIGKILL"); } catch (e) { /* 已退 */ }
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, KILL_WAIT_MS);
          if (typeof proc.once === "function") proc.once("exit", () => { clearTimeout(timer); resolve(); }); else { clearTimeout(timer); resolve(); }
        });
      }
      let cleaned = false;   /* 这里不能写 return：finally 里的 return 会吞掉 try 抛出的执行失败 */
      for (let i = 0; i < 3; i++) {
        try { io.rmSync(temp, { recursive: true, force: true }); cleaned = true; break; } catch (e) { await delay(200); }
      }
      if (!cleaned) leftoverProfiles.push(temp);
    }
  }
  evalInChrome.leftoverProfiles = leftoverProfiles;
  return evalInChrome;
}

const evalInChrome = createHeadlessEvaluator();

module.exports = { evalInChrome, createHeadlessEvaluator, parseDevToolsPort, skipReason, chrome, chromeVersion, browserNote, chromeCandidates, probeChrome, resolveChrome };
