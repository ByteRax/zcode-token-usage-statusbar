"use strict";
/* 无头 Chrome 里求值（隔离临时 profile，用完即清；不碰用户正在运行的 Chrome／ZCode）。
 * 没装 Chrome 或 Node 没有内建 WebSocket 时 skipReason 非空，调用方据此 { skip } 掉用例。
 * 与 theme-snowfx-52-glsl-compile 同一套起法，抽成助手给「真实材质输出」这类需要真 GL 像素的用例复用。 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const chromeCandidates = [process.env.ZUSAGE_TEST_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/chromium", "/usr/bin/google-chrome",
  process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, "Google/Chrome/Application/chrome.exe"),
  process.env["PROGRAMFILES(X86)"] && path.join(process.env["PROGRAMFILES(X86)"], "Google/Chrome/Application/chrome.exe")].filter(Boolean);
const chrome = chromeCandidates.find((file) => { try { fs.accessSync(file, fs.constants.X_OK); return true; } catch (e) { return false; } });
const skipReason = !chrome ? "Chromium/Chrome not available" : typeof WebSocket !== "function" ? "Node WebSocket not available" : false;

async function evalInChrome(expression) {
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
    for (let i = 0; i < 200 && !port; i++) { try { port = fs.readFileSync(path.join(temp, "profile", "DevToolsActivePort"), "utf8").split("\n")[0]; } catch (e) { await delay(100); } }
    if (!port) throw new Error("isolated Chrome did not start");
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const page = targets.find((t) => t.type === "page");
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP timed out")), 60000);
      ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) { clearTimeout(timer); resolve(m); } };
      ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    });
    ws.close();
    if (reply.result && reply.result.exceptionDetails) throw new Error("page exception: " + JSON.stringify(reply.result.exceptionDetails.exception || reply.result.exceptionDetails.text));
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

module.exports = { evalInChrome, skipReason };
