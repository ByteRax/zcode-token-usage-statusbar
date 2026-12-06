#!/usr/bin/env node
/* pc4_cdp_probe.cjs —— PC4 像素伙伴真机只读探针（QA 用，非分发清单成员）。
 *
 * 用途（P8 验收基建）：对运行中的 ZCode Electron（默认 CDP 127.0.0.1:9229，可用 --port 指向隔离实例 9335）
 * 做「纯观察」探测与插件区域截图，为 PC4 的前后对比（D7 性能/证据条款）与 G5 UI 证据提供可重跑基线。
 *
 * 纪律（零写入是本脚本硬纪律；resmon_live_accept.cjs 允许 localStorage 备份-恢复写，本探针不写任何宿主状态）：
 *   - 全程零按键、零点击、零配置写入、零 localStorage 写入——Runtime.evaluate 只读表达式；
 *   - 截图只裁剪插件自身元素区域，找不到区域就不截，绝不整窗截（不把用户会话正文带进证据）；
 *   - 探测目标按「家族发现」而非硬编码选择器：zu-pc4-*（PC4 新前缀）、zu-pet3-*（V1 现状）、
 *     mascot canvas、状态条锚点、fx 层候选（PC4 单窗单层门禁 T114 的活体计数口径）。
 *   - 不存在的能力如实报 missing——V1 基线跑出来的 missing 清单就是 P8 的 before 证据。
 *
 * 用法：
 *   node scripts/pc4_cdp_probe.cjs [--port 9229] [--out <目录>] [--mode probe|shots|baseline] [--repeat-ms 0]
 * 输出：<out>/probe.json（机器可读）、<out>/summary.md（人读）；shots 与 baseline 模式另出 <out>/shots/*.png。
 * 前置：Node ≥ 21（全局 WebSocket）。
 * --repeat-ms N：以 N 毫秒周期重复 probe（Ctrl-C 结束），用于观察 grant/冷却/环境层的活体变化；0=单次。
 *   重复模式下连接失败不退出，打「round N: …」继续下一轮。
 * 退出码：0=探测完成（与「全部存在」无关——missing 是合法结果）；任何失败（Node<21、找不到页面、eval 失败、
 *   非重复模式的连接失败）=1。 */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");

function arg(name, dflt) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : dflt;
}
const PORT = Number(arg("port", "9229"));
const MODE = String(arg("mode", "baseline"));        // probe=纯探测 shots=截图 baseline=探测+快照存档
const REPEAT_MS = Number(arg("repeat-ms", "0"));
const now0 = new Date(), p2 = (n) => (n < 10 ? "0" : "") + n;
const STAMP = "" + now0.getFullYear() + p2(now0.getMonth() + 1) + p2(now0.getDate()) + "-" + p2(now0.getHours()) + p2(now0.getMinutes()) + p2(now0.getSeconds());
const OUT = path.resolve(arg("out", path.join("dist", "pc4-probe", STAMP)));

if (typeof WebSocket !== "function") {
  console.error("需要 Node ≥ 21（全局 WebSocket）；当前 " + process.version);
  process.exit(1);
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
    req.setTimeout(5000, () => { req.destroy(new Error("timeout")); });
  });
}

/* 极简 CDP 会话：单页面 WS，id 单调递增，命令 Promise 化（对照 resmon_live_accept 的最小形态） */
class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || "cdp error"));
        else resolve(msg.result);
      }
    });
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", () => reject(new Error("ws error")), { once: true });
    });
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
  async eval(expr) {
    const r = await this.send("Runtime.evaluate", {
      expression: expr, returnByValue: true, noBackrail: false, userGesture: false
    });
    if (r.exceptionDetails) return { error: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || "exception" };
    return { value: r.result && r.result.value };
  }
  close() { try { this.ws.close(); } catch (e) { /* 已断开 */ } }
}

/* 只读探测表达式：一次 evaluate 拿全量（页面侧组装，杜绝多往返竞态）。
 * 每个家族独立 try/catch——缺 DOM 不抛错，报 missing。 */
const PROBE_EXPR = `(function () {
  function q(sel) { try { return document.querySelectorAll(sel).length; } catch (e) { return -1; } }
  function first(sel) { try { return document.querySelector(sel); } catch (e) { return null; } }
  function rect(el) { if (!el || !el.getBoundingClientRect) return null; var r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }
  function globals(names) {
    var out = {};
    names.forEach(function (n) {
      try { out[n] = (typeof window[n] === "undefined") ? "absent" : (typeof window[n]); } catch (e) { out[n] = "err"; }
    });
    return out;
  }
  // 环境层候选：PC4 门禁=每窗至多 1 个动态层（fxLayerPerWindow）。V1 无此概念，恒 0。
  var fxCandidates = [];
  try {
    document.querySelectorAll("canvas").forEach(function (c) {
      var r = c.getBoundingClientRect();
      fxCandidates.push({ cls: (c.className || "").toString().slice(0, 80), w: Math.round(r.width), h: Math.round(r.height),
        pe: getComputedStyle(c).pointerEvents, z: getComputedStyle(c).zIndex });
    });
  } catch (e) {}
  var bubbleStats = { stageBubbles: q('[class*="pet3-bubble"],[class*="pc4-bubble"]'),
    pc4Bubble: q('[class*="pc4-bubble"]'), pet3Bubble: q('[class*="pet3-bubble"]') };
  return {
    url: location.href.slice(0, 120),
    title: (document.title || "").slice(0, 60),
    theme: (function () { try { return document.documentElement.getAttribute("class") || ""; } catch (e) { return ""; } }()),
    dpr: (function () { try { return window.devicePixelRatio; } catch (e) { return null; } }()),
    viewport: { w: (function () { try { return window.innerWidth; } catch (e) { return null; } }()),
                h: (function () { try { return window.innerHeight; } catch (e) { return null; } }()) },
    gen: (function () { try { return window.__zusageGen; } catch (e) { return null; } }()),
    globals: globals(["__zusagePetLib", "__zusageRc", "__zuPc4", "__zuPc4Core", "__zuPc4Diag", "__zuAhRequest"]),
    families: {
      pc4Any: q('[class*="zu-pc4"],[data-zu-pc4]'),
      pet3Any: q('[class*="zu-pet3"],[data-zu-pet3]'),
      mascotAny: q('[class*="zu-mascot"],[class*="pixel-mascot"]'),
      mascotCanvas: q('[class*="mascot"] canvas'),
      statusbar: q('[class*="zu-band"],[class*="zu-pill"],[data-zusage]'),
      settingsPanel: q('[class*="zu-settings"]'),
      petCenter: q('[class*="pet3-center"],[class*="pc4-hub"],[class*="pc4-area"]'),
      petMenu: q('[class*="pet3-menu"],[class*="pc4-menu"]'),
      petChat: q('[class*="pet3-chat"],[class*="pc4-chat"]')
    },
    bubbles: bubbleStats,
    fx: { canvasCount: fxCandidates.length, layers: fxCandidates.slice(0, 8) },
    regions: (function () {
      var out = {};
      [["statusbar", '[class*="zu-band"]'], ["pill", '[class*="zu-pill"]'],
       ["petStage", '[class*="pet3-stage"],[class*="pc4-stage"],[class*="zu-mascot-wrap"],[class*="mascot-layer"]'],
       ["mascotCanvas", '[class*="mascot"] canvas'],
       ["petCenter", '[class*="pet3-center"],[class*="pc4-hub"]'],
       ["settings", '[class*="zu-settings"]'], ["petBubble", '[class*="pet3-bubble"],[class*="pc4-bubble"]']]
        .forEach(function (pair) { out[pair[0]] = rect(first(pair[1])); });
      return out;
    })(),
    takenAt: Date.now()
  };
})()`;

const SCREENSHOT_TARGETS = [
  ["petStage", '[class*="pet3-stage"],[class*="pc4-stage"],[class*="zu-mascot-wrap"],[class*="mascot-layer"]'],
  ["mascotCanvas", '[class*="mascot"] canvas'],
  ["petCenter", '[class*="pet3-center"],[class*="pc4-hub"]'],
  ["petMenu", '[class*="pet3-menu"],[class*="pc4-menu"]'],
  ["petBubble", '[class*="pet3-bubble"],[class*="pc4-bubble"]'],
  ["settings", '[class*="zu-settings"]']
];

async function pickPage() {
  const list = await httpGetJson("http://127.0.0.1:" + PORT + "/json/list");
  const pages = list.filter((p) => p.type === "page" && p.webSocketDebuggerUrl);
  if (!pages.length) throw new Error("无可用 page 目标");
  // 优先本地宿主页（isLocalHostPage 语义：file:// 或宿主应用页），避免误连扩展/商店页
  const local = pages.filter((p) => /^file:/.test(p.url || "") || /zcode/i.test(p.title || ""));
  return (local[0] || pages[0]);
}

async function shoot(cdp, probe, outDir) {
  fs.mkdirSync(path.join(outDir, "shots"), { recursive: true });
  const shots = [];
  for (const [name, sel] of SCREENSHOT_TARGETS) {
    const region = probe.regions && probe.regions[name];
    if (!region || region.w < 8 || region.h < 8) {
      shots.push({ name, ok: false, reason: "no region" });
      continue;
    }
    const clip = { x: Math.max(0, region.x), y: Math.max(0, region.y),
      width: Math.min(region.w, probe.viewport.w || region.w), height: Math.min(region.h, probe.viewport.h || region.h),
      scale: probe.dpr || 1 };
    const r = await cdp.send("Page.captureScreenshot", { format: "png", clip });
    const file = path.join(outDir, "shots", name + ".png");
    fs.writeFileSync(file, Buffer.from(r.data, "base64"));
    shots.push({ name, ok: true, file, region });
  }
  return shots;
}

function summarize(p, shots) {
  const lines = [];
  lines.push("# PC4 只读探针 · " + new Date(p.takenAt).toISOString());
  lines.push("");
  lines.push("- 目标页：" + p.url + "（gen=" + p.gen + "，dpr=" + p.dpr + "，viewport=" + (p.viewport && p.viewport.w) + "x" + (p.viewport && p.viewport.h) + "）");
  lines.push("- 主题 class：" + JSON.stringify(p.theme));
  const g = p.globals || {};
  lines.push("- 诊断全局量：" + Object.keys(g).map((k) => k + "=" + g[k]).join("，"));
  const f = p.families || {};
  lines.push("- DOM 家族：pc4=" + f.pc4Any + "，pet3=" + f.pet3Any + "，mascotCanvas=" + f.mascotCanvas +
    "，statusbar=" + f.statusbar + "，settings=" + f.settingsPanel + "，petCenter=" + f.petCenter +
    "，menu=" + f.petMenu + "，chat=" + f.petChat);
  lines.push("- 气泡：pc4=" + p.bubbles.pc4Bubble + "，pet3=" + p.bubbles.pet3Bubble + "（门禁上限：每舞台≤1）");
  lines.push("- fx 层候选 canvas：" + p.fx.canvasCount + "（PC4 门禁：每窗动态层≤1）" +
    (p.fx.layers.length ? "；" + p.fx.layers.map((l) => l.cls + "@" + l.w + "x" + l.h + " pe=" + l.pe).join("；") : ""));
  if (shots) {
    lines.push("");
    lines.push("## 截图");
    shots.forEach((s) => lines.push("- " + s.name + "：" + (s.ok ? s.file : "未截（" + s.reason + "）")));
  }
  return lines.join("\n") + "\n";
}

async function once(outDir, doShots) {
  const page = await pickPage();
  const cdp = new Cdp(page.webSocketDebuggerUrl);
  await cdp.ready;
  try { await cdp.send("Runtime.enable"); } catch (e) { /* 旧宿主可省 */ }
  const r = await cdp.eval(PROBE_EXPR);
  if (r.error) throw new Error("probe eval 失败: " + r.error);
  const probe = r.value;
  let shots = null;
  if (doShots) {
    try { await cdp.send("Page.enable"); } catch (e) { /* 可省 */ }
    shots = await shoot(cdp, probe, outDir);
  }
  cdp.close();
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "probe.json"), JSON.stringify(probe, null, 1));
  fs.writeFileSync(path.join(outDir, "summary.md"), summarize(probe, shots));
  console.log("probe ok → " + outDir + "（pc4 家族=" + probe.families.pc4Any +
    "，pet3 家族=" + probe.families.pet3Any + "，fx 候选=" + probe.fx.canvasCount + "）");
  return probe;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  if (REPEAT_MS > 0) {
    let n = 0;
    for (;;) {
      const dir = path.join(OUT, "r" + (++n));
      try { await once(dir, false); } catch (e) { console.error("round " + n + ": " + e.message); }
      await new Promise((res) => {
        const t = setTimeout(res, REPEAT_MS);
        if (typeof t.unref === "function") t.unref();
      });
    }
  }
  await once(OUT, MODE !== "probe");
  if (MODE === "baseline") {
    const marker = path.join(OUT, "BASELINE.txt");
    fs.writeFileSync(marker, "read-only baseline " + new Date().toISOString() + " port=" + PORT + "\n");
    console.log("baseline 存档：" + OUT);
  }
}

main().catch((e) => { console.error("probe failed: " + e.message); process.exit(1); });
