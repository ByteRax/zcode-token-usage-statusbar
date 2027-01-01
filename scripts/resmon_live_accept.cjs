#!/usr/bin/env node
/* resmon_live_accept.cjs —— 资源中心真机验收脚本（QA 用，非分发清单成员）。
 *
 * 经真实 ZCode Electron 的 CDP 端口（默认 127.0.0.1:9229）操作用户正在使用的窗口：
 * 覆盖 01–42 全部设计场景（原设计实施包 designs/index.json，已随包移除） +
 * P（只读观测 / 报告 / 补丁安装链）。每个场景：截图 + 对照分片源码的可机器判定断言；
 * 无法机器判定的（配色观感、真实 guest 归因等）标 manual:true 只截图不判。
 * 跑完（正常结束 / 单场景异常或超时 / Ctrl-C / 中途崩溃）一律走 restore() 恢复用户原配置。
 *
 * ── 本脚本会对用户配置产生的持久写入（全部在 restore() 中逐字节恢复）──────────────
 *  1. localStorage["zusage3.sysmonCfg"]   —— 经 window.__zusageRc.setCfg（总开关 enabled / 皮肤 / 范围 / 指标 / 观测 / 补丁等）
 *  2. localStorage["zusage3.show"]        —— 经设置面板「状态条显示」里「系统状态」格的真实复选框（setCellSwitch）。
 *                                           2026-11-29 起它与资源中心总开关（cfg.enabled，门面 master）是两套独立开关，
 *                                           可以并行显示；谁都不替对方开关。
 *  3. localStorage["zusage3.sec"]         —— ⚙ 面板导航切分区（activateSettingsSec 持久化当前分区）
 *  4. localStorage["zusage3.resTab"]      —— 资源中心设置子 Tab（05-resmon-settings ZU_RC_TAB_KEY）
 *  5. window.__zuPatchDevBypass           —— 仅内存标记（非持久），补丁场景用后即删
 * ────────────────────────────────────────────────────────────────────────────────
 * 选择器全部对照最终分片源码（只读核实，2026-11-29）：
 *   顶栏  src/overlay/05-resmon-topbar.js   .zu-rc-root/.zu-rc-monitor/.zu-rc-metric[data-metric]/
 *                                           .zu-rc-scope/.zu-rc-ovf/.zu-rc-menu、data-rc-scope|pair|metric、
 *                                           危险图标 = .zu-rc-mico.zu-rc-red（无 .zu-rc-warnico）
 *   浮层  src/overlay/05-resmon-tooltip.js  .zu-rc-tip/.zu-rc-tabs/.zu-rc-tab[aria-selected]/
 *                                           .zu-rc-body/.zu-rc-head/.zu-rc-foot、卡片 = .zu-rc-stat
 *   设置  src/overlay/05-resmon-settings.js data-zu-rc-tab|act|skin|mode|patch|obs|key|int|th|mid|fid…、
 *                                           子 Tab 持久化 zusage3.resTab、子页 .zu-rc-subpage[data-zu-rc-page]
 *   分区  src/overlay/06-instance-dom-and-styles.js <section data-sec="resmon"> + .zu-navitem
 *   门面  src/overlay/05-resmon-zz-boot.js  window.__zusageRc.*
 *
 * 用法：
 *   node scripts/resmon_live_accept.cjs [--port 9229] [--out <目录>] [--only id1,id2] [--skip id1,id2] [--max-ms 600000] [--allow-esc] [--focus-emulation]
 * --allow-esc：只在无头夹具里用——让「关浮层」走真实 Escape 键。真实 ZCode 窗口上不要加：宿主把会话生成中的
 *   Escape 当作停止当前运行，会把正在跑脚本的那一轮对话掐断（默认不发任何按键，关浮层走插件 API 与外点）。
 * --allow-patches：允许 P-patches 场景经开发旁路把 14 个宿主补丁逐个装上再卸下。未验收的补丁不要装进用户正在用的
 *   会话——这个开关只给隔离第二实例 / 无头夹具用；要在用户正在用的主窗口上跑，须维护者当场授权，且收尾顺序是
 *   先关补丁、等同步拍把包装卸下，再撤旁路。
 *
 * 输出：<out>/shots/*.png、<out>/summary.json、<out>/results.md。
 * 截图：只截插件自己的区域（--header / --panel / --tip / --menu / --bar，一场景多张），不整窗截，
 *       免得把用户正在进行的会话正文带进证据目录；找不到区域就不截。
 * 状态：PASS / FAIL / NOT_RUN（附原因）/ MANUAL（只截图供人工比对）。
 * 纪律：所有配置修改经 window.__zusageRc（与设置面板等价的入口）。危险态（12）用真实采样 + 临时阈值验证，
 * 过期态（14）用真实停采验证——都不注入假帧；只有 P-patches（--allow-patches）经开发旁路装补丁，结果里标注 injected:true。 */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");

function arg(name, dflt) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : dflt;
}
const PORT = Number(arg("port", "9229"));
const now0 = new Date(), p2 = (n) => (n < 10 ? "0" : "") + n;
const STAMP = "" + now0.getFullYear() + p2(now0.getMonth() + 1) + p2(now0.getDate()) + "-" + p2(now0.getHours()) + p2(now0.getMinutes()) + p2(now0.getSeconds());   // 本地时间，无尾随字符
const OUT = path.resolve(arg("out", path.join("dist", "resmon-accept", "live", STAMP)));
const ONLY = arg("only", "").split(",").filter(Boolean);
const SKIP = arg("skip", "").split(",").filter(Boolean);
const MAX_MS = Number(arg("max-ms", "600000"));
const SCENE_MS = Number(arg("scene-ms", "150000"));   // 单场景看门狗：挂死也放行 restore
const SHOTS = path.join(OUT, "shots");
fs.mkdirSync(SHOTS, { recursive: true });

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
  constructor(url, sharedEvents) {
    this.ws = new WebSocket(url);
    this.seq = 0;
    this.pending = new Map();
    this.events = sharedEvents || [];   // 重连后沿用同一张表：控制台错误计数按整轮算
    this.dead = false;
    this.deadWhy = "";
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", () => reject(new Error("WS_ERROR")));
    });
    const kill = (why) => {
      this.dead = true; this.deadWhy = why;
      for (const pend of this.pending.values()) pend.reject(new Error("CDP_CLOSED " + why));
      this.pending.clear();
    };
    this.ws.addEventListener("close", (ev) => kill("close " + (ev && ev.code)));
    this.ws.addEventListener("error", () => kill("error"));
    this.ws.addEventListener("message", (ev) => {
      let d;
      try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (d.id && this.pending.has(d.id)) {
        const q = this.pending.get(d.id);
        this.pending.delete(d.id);
        q.settle(() => { if (d.error) q.reject(new Error(d.error.message)); else q.resolve(d.result); });
      } else if (d.method && (d.method === "Runtime.exceptionThrown" || d.method === "Runtime.consoleAPICalled")) this.events.push(d);
    });
  }
  /* 每条命令带超时：socket 半死 / 渲染进程忙时 pending 永不结算会把整个进程挂死，summary 不落盘、restore 不执行 */
  send(method, params, timeoutMs) {
    if (this.dead) return Promise.reject(new Error("CDP_DEAD " + this.deadWhy));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      let timer = null;
      const settle = (fn) => { if (timer) { clearTimeout(timer); timer = null; } fn(); };
      timer = setTimeout(() => { this.pending.delete(id); settle(() => reject(new Error("CDP_TIMEOUT " + method))); }, timeoutMs || 20000);
      if (typeof timer.unref === "function") timer.unref();
      this.pending.set(id, { resolve, reject, settle });
      try { this.ws.send(JSON.stringify({ id, method, params: params || {} })); }
      catch (e) { this.pending.delete(id); settle(() => reject(new Error("CDP_SEND " + e.message))); }
    });
  }
  close() { try { this.ws.close(); } catch (e) { } }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function rec(id, title, status, detail) {
  const d = detail || {};
  results.push(Object.assign({ id, title, status, pass: status === "PASS" }, d));
  console.error("[" + status + "] " + id + " " + title + (d.reason ? " — " + d.reason : ""));
}
/* 单场景看门狗：场景挂死（await 永不返回）时按超时判 FAIL，外层 finally 仍执行 restore。
   Promise.race 只是放弃等待，场景协程还会往下跑——所以超时的同一刻吊销它的令牌（onTimeout），
   它之后任何 CDP 调用都会在闸门处抛错，不会与后续场景或 restore 交错改配置。 */
function withTimeout(promise, ms, label, onTimeout) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((resolve, reject) => {
      timer = setTimeout(() => { if (onTimeout) { try { onTimeout(); } catch (e) { } } reject(new Error("场景超时 " + Math.round(ms / 1000) + "s: " + label)); }, ms);
      if (typeof timer.unref === "function") timer.unref();
    })
  ]).finally(() => { if (timer) { clearTimeout(timer); timer = null; } });
}

const PICK = (pages) => pages.find((p) => /app\.asar\/out\/renderer\/index\.html/.test(p.url || "") || /speed-tooltip-host|host\.html/.test(p.url || "")) || pages[0];
(async () => {
  if (typeof WebSocket !== "function") { console.error("需要 Node ≥ 21（全局 WebSocket）；当前 " + process.version); process.exit(1); }
  const pages = await listPages();
  const page = PICK(pages);
  if (!page) { console.error("NO_PAGE"); process.exit(1); }
  const EVENTS = [];
  let cdp = new Cdp(page.webSocketDebuggerUrl, EVENTS);
  /* 闸门：场景超时后它的协程还会往下跑，此后任何 CDP 调用一律抛错——不得在 restore 前后再改用户配置 */
  let TOK = null, ABORTED = false, RECONNECTING = null, SIGNALLED = false, RESTORING = 0;
  function gate() {
    if (TOK && !TOK.live) throw new Error("场景已超时，其后续操作作废（" + TOK.label + "）");
    if (ABORTED) throw new Error("验收已结束，拒绝新的 CDP 调用");
    /* 收到 Ctrl-C / SIGTERM 后，还在跑的那个场景此后的 CDP 调用一律作废：不得与 restore 并发改用户配置；
       restore 自己的调用（经 restoreGuarded）放行 */
    if (SIGNALLED && !RESTORING) throw new Error("已收到退出信号：场景的后续 CDP 调用作废");
  }
  async function reconnect(reason) {
    if (RECONNECTING) return RECONNECTING;
    RECONNECTING = (async () => {
      console.error("CDP 断连（" + reason + "），重连…");
      const pages2 = await listPages().catch(() => []);
      const p2 = PICK(pages2);
      if (!p2) throw new Error("渲染页不可达");
      const c2 = new Cdp(p2.webSocketDebuggerUrl, EVENTS);
      let t = null;
      await Promise.race([c2.ready, new Promise((_, no) => { t = setTimeout(() => no(new Error("重连握手超时")), 8000); if (t.unref) t.unref(); })]).finally(() => { if (t) clearTimeout(t); });
      try { cdp.close(); } catch (e) { }
      cdp = c2;
      await c2.send("Runtime.enable").catch(() => { });
      return c2;
    })().finally(() => { RECONNECTING = null; });
    return RECONNECTING;
  }
  async function send(method, params, timeoutMs) {
    gate();
    try { return await cdp.send(method, params, timeoutMs); }
    catch (e) {
      if (!/^CDP_(CLOSED|DEAD|SEND)/.test(String(e.message))) throw e;
      await reconnect(e.message);   // 断连 / 页面重载：重连一次再补发（命令本身幂等或只读）
      return cdp.send(method, params, timeoutMs);
    }
  }
  await cdp.ready;
  await send("Runtime.enable");
  await send("Page.enable");
  /* --focus-emulation（只给无头夹具用）：让夹具页像真实窗口一样「有焦点」——否则 CDP 的鼠标点击不会移动焦点，
     而真实窗口里点按钮会让按钮拿到焦点。「焦点在浮层内时重建被冻住、页签点不动」就是这样从七轮验收底下漏过去的。 */
  if (process.argv.indexOf("--focus-emulation") >= 0) await send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => { });

  async function ev(expr, awaitPromise) {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: !!awaitPromise, returnByValue: true });
    if (r.exceptionDetails) throw new Error("eval: " + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  }
  async function waitFor(expr, ms, step) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      let v = false;
      try { v = await ev(expr); } catch (e) { v = false; }
      if (v) return true;
      await sleep(step || 200);
    }
    return false;
  }
  /* 截图只截插件自己的区域（宿主标题栏、设置面板、Tooltip、菜单、旧位置状态条），每块一张：<名字>--<区域>.png。
     不整窗截——整窗截图会把用户正在进行的会话正文带进证据目录。找不到任何区域就不截（返回空串），
     由场景自己的断言说话。 */
  const REGIONS = `(function () {
    var out = [];
    function vis(el) { var cs = getComputedStyle(el); return cs.display !== "none" && cs.visibility !== "hidden"; }
    /* margin：标题栏右侧操作组 / 旧位置状态条四周留 10px（那一片没有会话正文）；盖在会话区上方的浮层
       （Tooltip / 菜单 / 设置面板 / 旧 Tooltip）只留 2px——外边距再大就会把底下的会话文字带进证据截图 */
    function R2(el, tag, margin) {
      if (!el) return false;
      var b = el.getBoundingClientRect();
      if (b.width < 2 || b.height < 2 || !vis(el)) return false;
      out.push({ sel: tag, tag: tag, x: b.x, y: b.y, w: b.width, h: b.height, m: margin });
      return true;
    }
    function R(sel, tag, margin) { return R2(document.querySelector(sel), tag, margin); }
    /* 只截标题栏右侧操作组（顶栏与原生按钮都在里面）；整条 header 会把工作区路径带进证据 */
    var grp = document.querySelector('header[data-testid="workspace-header"] > div > div:last-child');
    R2(grp, 'group', 10) || R2(document.querySelector('header[data-testid="workspace-header"]'), 'header', 10);
    R('.zusage-panel.open', 'panel', 2);
    R('.zu-rc-tip', 'tip', 2);
    R('.zu-rc-menu', 'menu', 2);
    R('.zu-sys-tip', 'systip', 2);
    R('.zusage-root', 'bar', 10);
    return JSON.stringify(out);
  })()`;
  let SHOT_ERR = null;   // 截图链自身出错时记在这里（进 summary.json），不静默吞掉
  async function shot(name) {
    let regs = [];
    try { regs = JSON.parse(await ev(REGIONS)) || []; if (SHOT_ERR === null) SHOT_ERR = false; }
    catch (e) { regs = []; SHOT_ERR = String(e.message || e).slice(0, 300); }
    const files = [];
    for (const r of regs) {
      const vw = await ev("innerWidth"), vh = await ev("innerHeight");
      const m = typeof r.m === "number" ? r.m : 2;
      const x = Math.max(0, r.x - m), y = Math.max(0, r.y - m);
      const width = Math.min(r.w + 2 * m, vw - x), height = Math.min(r.h + 2 * m, vh - y);
      if (width < 2 || height < 2) continue;
      const cap = await send("Page.captureScreenshot", { format: "png", clip: { x, y, width, height, scale: 1 }, captureBeyondViewport: false });
      const f = path.join(SHOTS, name + "--" + r.tag + ".png");
      fs.writeFileSync(f, Buffer.from(cap.data, "base64"));
      files.push(path.relative(process.cwd(), f));
    }
    return files.join(",");
  }
  const RECT = (sel) => "(function(){var el=document.querySelector(" + JSON.stringify(sel) + ");if(!el)return null;var r=el.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom};})()";
  const rect = (sel) => ev(RECT(sel));
  async function mouse(type, x, y) {
    await send("Input.dispatchMouseEvent", { type, x: Math.round(x), y: Math.round(y), button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  }
  async function clickSel(sel) {
    const r = await rect(sel);
    if (!r || !r.w) throw new Error("no visible element " + sel);
    const x = r.x + r.w / 2, y = r.y + r.h / 2;
    await mouse("mouseMoved", x, y); await sleep(80);
    await mouse("mousePressed", x, y); await sleep(40);
    await mouse("mouseReleased", x, y); await sleep(250);
  }
  /* 面板内可能被折叠在视口外的控件：先 scrollIntoView 再点 */
  async function clickSelScrolled(_rootSel, sel) {
    const ok = await ev("(function(){var el=document.querySelector(" + JSON.stringify(sel) + ");if(!el)return false;if(el.scrollIntoView)el.scrollIntoView({block:'center'});return true;})()");
    if (!ok) throw new Error("no element " + sel);
    await sleep(200);
    await clickSel(sel);
  }
  async function hoverSel(sel) {
    const r = await rect(sel);
    if (!r || !r.w) throw new Error("no visible element " + sel);
    await mouse("mouseMoved", r.x + r.w / 2, r.y + r.h / 2);
  }
  async function neutral() {
    const w = await ev("innerWidth"), h = await ev("innerHeight");
    await mouse("mouseMoved", w - 6, Math.round(h * 0.2));
  }
  async function key(name, code, vk) {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: code || name, windowsVirtualKeyCode: vk || 0 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: code || name, windowsVirtualKeyCode: vk || 0 });
    await sleep(250);
  }
  /* 真实窗口上不发 Escape：宿主在「焦点落在会话分栏内 + 正在生成」时把 Escape 当作停止当前运行
     （packages/ui/src/v4/SessionPane.tsx 的窗口级 keydown → handleStop("escape")）。验收脚本运行时这个会话
     正在生成，发 Escape 可能把跑脚本的那一轮掐断、restore 也跟着没了。关浮层一律走插件自己的 API + 外点；
     键盘路径只在显式 --allow-esc（无头夹具）时启用，用来验证 Escape 关 Tooltip / 菜单的行为本身。 */
  const ALLOW_ESC = process.argv.indexOf("--allow-esc") >= 0;
  async function closeOverlays() {
    try { await ev("window.__zusageRc && window.__zusageRc.tipHide()"); } catch (e) { }
    if (await ev("!!document.querySelector('.zu-rc-menu')").catch(() => false)) {
      await ev("document.body.dispatchEvent(new MouseEvent('pointerdown',{bubbles:true}))");   // 顶栏菜单的外点关闭协议
      await sleep(150);
    }
  }
  async function pressEsc() {
    if (ALLOW_ESC) { await key("Escape", "Escape", 27); return; }
    await closeOverlays();
  }
  async function viewport(w, h) {
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 0, mobile: false });
    await sleep(1200);
  }
  async function clearViewport() {
    await send("Emulation.clearDeviceMetricsOverride");
    await sleep(900);
  }
  /* 浅色：QA 复刻页（夹具）自带 __zuSetTheme → 直接切页面主题并还原；真机宿主没有 → 回退 prefers-color-scheme 模拟
     （宿主固定深色时是空操作，由场景判 MANUAL） */
  const HAS_PAGE_THEME = "typeof window.__zuSetTheme === 'function'";
  async function mediaLight(on) {
    if (await ev(HAS_PAGE_THEME)) { await ev("window.__zuSetTheme(" + JSON.stringify(on ? "light" : "dark") + ")"); await sleep(900); return "page"; }
    await send("Emulation.setEmulatedMedia", { features: on ? [{ name: "prefers-color-scheme", value: "light" }] : [] });
    await sleep(900);
    return "media";
  }

  /* 顶栏几何快照（ground truth = DOM 实测；锚点推导与 05-resmon-topbar zuRcTopFindAnchor 同式） */
  const GEO = `(function () {
    function R(el) { if (!el) return null; var r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; }
    function rnd(o) { if (!o) return o; var out = {}; Object.keys(o).forEach(function (k) { out[k] = typeof o[k] === "number" ? Math.round(o[k] * 10) / 10 : o[k]; }); return out; }
    var h = document.querySelector('header[data-testid="workspace-header"]');
    var row = h && h.firstElementChild, grp = row && row.lastElementChild;
    /* 标题簇 = 标题栏行首格（里面是路径图标按钮 + 标题 h1 + 更多按钮）。别量 button[data-testid="workspace-path"]：
       真实宿主里它本身就是一个 28px 的图标按钮，量它会把每一次都判成「标题被挤到 28px」（2026-11-29 真机首跑 9 个假失败）。 */
    var title = row && row.firstElementChild;
    var titleH1 = h && h.querySelector('[data-testid="workspace-title"]');
    var native = grp ? Array.prototype.filter.call(grp.querySelectorAll('button'), function (b) { return !b.closest('.zu-rc-root'); }).map(function (b) {
      var r = b.getBoundingClientRect();
      return { tid: b.getAttribute('data-testid') || '', x: Math.round(r.x), w: Math.round(r.width), y: Math.round(r.y), h: Math.round(r.height) };
    }) : [];
    var mon = document.querySelector('.zu-rc-root .zu-rc-monitor');
    var ovf = document.querySelector('.zu-rc-root .zu-rc-ovf');
    return { header: rnd(R(h)), root: rnd(R(root0())), group: rnd(R(grp)), title: rnd(R(title)), titleH1: rnd(R(titleH1)), native: native,
      /* lead = 标题簇左缘 − 行左缘（宿主标题栏行首的左侧区域）；nativeW = 原生按钮宽度合计 */
      lead: (row && title) ? Math.round((title.getBoundingClientRect().left - row.getBoundingClientRect().left) * 10) / 10 : null,
      nativeW: native.reduce((m, b) => m + (b.w || 0), 0),
      inner: { w: innerWidth, h: innerHeight }, dpr: devicePixelRatio,
      drag: (function(){var r=document.querySelector('.zu-rc-root');return r?getComputedStyle(r).webkitAppRegion:null;})(),
      rootInGroup: !!(function(){var r=document.querySelector('.zu-rc-root');return !!(r&&grp&&r.parentNode===grp&&grp.firstElementChild===r);})(),
      rootCount: document.querySelectorAll('.zu-rc-root').length,
      monClass: mon ? mon.className : null,
      ds: mon && mon.dataset ? { visible: mon.dataset.visible || '', folded: mon.dataset.folded || '', density: mon.dataset.density || '' } : null,
      metrics: document.querySelectorAll('.zu-rc-root .zu-rc-metric').length,
      legend: document.querySelectorAll('.zu-rc-root .zu-rc-legend').length,
      legendInline: document.querySelectorAll('.zu-rc-root .zu-rc-legend-inline').length,
      scopeTxt: (function(){var t=document.querySelector('.zu-rc-root .zu-rc-scope .zu-rc-scope-text');return t?t.textContent:null;})(),
      iconly: !!document.querySelector('.zu-rc-root .zu-rc-monitor.zu-rc-iconly'),
      ovfTxt: ovf ? ovf.textContent : null,
      reds: document.querySelectorAll('.zu-rc-root .zu-rc-val.zu-rc-red').length,
      redIcos: document.querySelectorAll('.zu-rc-root .zu-rc-mico.zu-rc-red').length,
      texts: Array.prototype.map.call(document.querySelectorAll('.zu-rc-root .zu-rc-metric'), function (b) { return b.getAttribute('data-metric') + '=' + b.textContent; }) };
    function root0() { return document.querySelector('.zu-rc-root'); }
  })()`;
  const geo = () => ev(GEO);
  function checkTop(g, baseHeaderH, label) {
    const notes = [];
    let ok = true;
    if (!g.root || !g.root.w) { notes.push("顶栏未挂载"); return { ok: false, notes }; }
    if (g.rootCount !== 1) { ok = false; notes.push("顶栏根数量=" + g.rootCount + "（应唯一，U07）"); }
    if (g.root.h > 32.5) { ok = false; notes.push("高度 " + g.root.h + " > 32（宿主内容盒，U03）"); }
    if (baseHeaderH && Math.abs(g.header.h - baseHeaderH) > 0.5) { ok = false; notes.push("宿主顶栏被撑高 " + baseHeaderH + "→" + g.header.h + "（U03）"); }
    const minX = g.native.reduce((m, b) => (b.w > 0 && b.x < m ? b.x : m), Infinity);
    if (g.native.length && g.root.right > minX + 0.5) { ok = false; notes.push("与原生按钮重叠：right=" + g.root.right + " nativeMinX=" + minX + "（U03）"); }
    if (g.title && g.title.w < 48) { ok = false; notes.push("标题簇被挤到 " + g.title.w + "px（U03 挤压下限）"); }
    if (g.drag !== "no-drag") { ok = false; notes.push("根未显式 no-drag（" + g.drag + "，impl-brief §4）"); }
    if (!g.rootInGroup) { ok = false; notes.push("未挂在右侧操作组首子节点（topbar 锚点契约）"); }
    notes.push(label + " h=" + g.root.h + " w=" + g.root.w + " density=" + (String(g.monClass).match(/zu-rc-density-\w+|zu-rc-iconly/g) || []).join(",") + " ovf=" + (g.ovfTxt || "-") + " 标题簇 " + (g.title && g.title.w) + "px（标题 " + (g.titleH1 ? g.titleH1.w : "—") + "px；左侧区域 " + g.lead + "px，原生按钮 " + g.nativeW + "px）");
    return { ok, notes };
  }

  /* ---------- 状态备份 / 恢复（正常、异常、超时、Ctrl-C 都走这里） ---------- */
  const LSKEYS = ["zusage3.show", "zusage3.sysmonCfg", "zusage3.sec", "zusage3.resTab"];
  const LSEXPR = "(function (keys) { var o = {}; keys.forEach(function (k) { o[k] = localStorage.getItem(k); }); return o; })(" + JSON.stringify(LSKEYS) + ")";
  const backup = await ev(LSEXPR);
  const origSysmon = !!(backup["zusage3.show"] && (function (s) { try { return JSON.parse(s).sysmon; } catch (e) { return false; } })(backup["zusage3.show"]));
  let cellTouched = false;   // 脚本动过状态条「系统状态」格的开关：restore 时经真实复选框改回原值
  const cfgBackup = await ev("window.__zusageRc ? JSON.stringify(window.__zusageRc.cfg()) : null");
  const cfgBackupObj = cfgBackup ? JSON.parse(cfgBackup) : null;
  try { fs.writeFileSync(path.join(OUT, "backup.json"), JSON.stringify(backup, null, 2)); } catch (e) { }   // 跑前配置留档，供事后核对 / 手工恢复
  const startErrors = cdp.events.length;
  const panelOpen0 = await ev("!!document.querySelector('.zusage-panel.open')").catch(() => false);
  /* 返回是否「四个键与备份逐字节一致」。每跑一遍只保留一条 RESTORE 记录（finally 里会重试）。 */
  async function restore() {
    let ok = false;
    try {
      try { await ev("window.__zusageRc && window.__zusageRc.tipHide()"); } catch (e) { }
      try { await ev("document.body.dispatchEvent(new MouseEvent('pointerdown',{bubbles:true}))"); } catch (e) { }   // 关顶栏菜单（外点协议）
      await clearViewport();
      try { await send("Emulation.setEmulatedMedia", { features: [] }); } catch (e) { }
      try { await ev("delete window.__zuPatchDevBypass; true"); } catch (e) { }
      /* 脚本打过的标记摘掉；设置面板回到跑前的开合状态（中途失败时面板可能还开着） */
      try { await ev("document.querySelectorAll('[data-rc-acc-mark]').forEach(function (b) { b.removeAttribute('data-rc-acc-mark'); }); true"); } catch (e) { }
      if (!panelOpen0) {
        for (let i = 0; i < 2 && (await ev("!!document.querySelector('.zusage-panel.open')").catch(() => false)); i++) {
          try { await clickSel(".zu-gear"); } catch (e) { break; }
          await sleep(350);
        }
      }
      try {
        if (await ev("!!window.__zusageRc") && cfgBackupObj) {   // 跑前门面还没挂上（热重注入间隙）时没有配置备份：不动内存态，只靠下面的 LS 回写
          await ev("window.__zusageRc.master(" + (cfgBackupObj.enabled === true ? "true" : "false") + ")");   // 资源中心总开关 = cfg.enabled
          if (cfgBackup) await ev("(function (c) { try { window.__zusageRc.setCfg(JSON.parse(c)); } catch (e) { } })(" + JSON.stringify(cfgBackup) + ")");
          /* 第二次只回保护模式 / 补丁 / 自定义快照：第一次从 custom 切回原模式时，注册表会把当前的全关快照
             覆写进内存里的 customPatchSnapshot（LS 由下面的字节级回写挽回，但内存态会与 LS 不一致，用户此后
             改任一设置就会把被覆写的快照落盘）。同模式下再 set 一次不再触发那条覆写路径。 */
          if (cfgBackupObj && cfgBackupObj.protectionMode) {
            await ev("(function (c) { try { window.__zusageRc.setCfg(c); } catch (e) { } })(" + JSON.stringify({ protectionMode: cfgBackupObj.protectionMode, patches: cfgBackupObj.patches, customPatchSnapshot: cfgBackupObj.customPatchSnapshot }) + ")");
          }
        }
      } catch (e) { console.error("RESTORE_RUNTIME_ERR", e.message); }
      /* 状态条「系统状态」格的开关（state.show.sysmon 的内存态）：脚本动过就经真实复选框改回原值；LS 另有字节级回写兜底 */
      let cellOk = true;
      /* 这一步走不通（面板打不开、找不到复选框）时内存里的开关没改回来——不能让 RESTORE 只凭 LS 记 PASS */
      if (cellTouched) { try { await setCellSwitch(origSysmon); } catch (e) { cellOk = false; console.error("RESTORE_CELL_ERR", e.message); } }
      /* 字节级回写兜底：setCfg 走归一化持久化，再直接覆写 LS 保证与备份逐字节一致 */
      await ev("(function (b) { Object.keys(b).forEach(function (k) { if (b[k] === null) localStorage.removeItem(k); else localStorage.setItem(k, b[k]); }); return true; })(" + JSON.stringify(backup) + ")");
      await neutral();
      const after = await ev(LSEXPR);
      const same = LSKEYS.every((k) => after[k] === backup[k]);
      const lsNote = same ? "zusage3.show/sysmonCfg/sec/resTab 逐字节一致" : "localStorage 与备份不一致：" + LSKEYS.filter((k) => after[k] !== backup[k]).join(",");
      const cellNote = cellTouched ? (cellOk ? "；状态条「系统状态」格的开关已改回原值" : "；状态条「系统状态」格的开关没能改回（设置面板打不开），本次会话里它仍是脚本留下的值，重载后才一致") : "";
      for (let k = results.length - 1; k >= 0; k--) if (results[k].id === "RESTORE") results.splice(k, 1);
      rec("RESTORE", "恢复用户原配置", same && cellOk ? "PASS" : "FAIL", { reason: lsNote + cellNote });
      ok = same && cellOk;
    } catch (e) {
      for (let k = results.length - 1; k >= 0; k--) if (results[k].id === "RESTORE") results.splice(k, 1);
      rec("RESTORE", "恢复用户原配置", "FAIL", { reason: "restore 自身异常：" + e.message });
    }
    return ok;
  }
  /* Ctrl-C / kill：拦下信号先恢复再退出（restore 已挂后才有意义） */
  /* restore 的入口：信号路径与主流程 finally 都走这里。同一时刻只跑一次（两条路径先后触发时共用同一次在途恢复，
     不并发写配置），并在恢复期间放行它自己的 CDP 调用（见 gate 的 SIGNALLED 判定）。 */
  let restoreInflight = null;
  const restoreGuarded = () => {
    if (!restoreInflight) { RESTORING++; restoreInflight = restore().catch(() => false).finally(() => { RESTORING--; restoreInflight = null; }); }
    return restoreInflight;
  };
  let signalRestore = false;
  const onSignal = (sig) => {
    if (signalRestore) { process.exit(130); return; }
    signalRestore = true;
    SIGNALLED = true;   // 当前场景此后的 CDP 调用一律作废（见 gate）
    console.error(sig + "：先恢复用户配置再退出…");
    restoreGuarded().catch(() => { }).then(() => process.exit(130));
  };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));   // 被外部终止（看门狗 / 工具超时）时同样先恢复

  /* 改配置后顶栏的重建经 250ms 节流延后落地（实测 setCfg 返回后 41~231ms）：每次决策都会整体换掉按钮节点，
     若重建恰好落在点击的按下 / 松开之间，点击目标变成公共祖先、被吞掉（2026-11-29 夹具全量运行 S06 偶发失败的原因，
     非产品缺陷——真人无法在改配置后的 250ms 内点到顶栏）。这里给当前首按钮打标记，等它被换掉（或确认不会重建）再继续。 */
  const setCfg = async (patch) => {
    const marked = await ev("(function(){var b=document.querySelector('.zu-rc-root .zu-rc-scope, .zu-rc-root .zu-rc-legend, .zu-rc-root .zu-rc-iconbtn');if(!b)return false;b.setAttribute('data-rc-acc-mark','1');return true;})()");
    await ev("(function (p) { var r = window.__zusageRc.setCfg(p); if (!r || !r.ok) throw new Error('setCfg rejected: ' + JSON.stringify(r && r.errors)); return true; })(" + JSON.stringify(patch) + ")");
    if (marked) {
      const gone = await waitFor("!document.querySelector('.zu-rc-root [data-rc-acc-mark=\"1\"]')", 1200, 25);   // 最坏：600ms 对账拍 + 250ms 节流
      if (!gone) await ev("document.querySelectorAll('[data-rc-acc-mark]').forEach(function (b) { b.removeAttribute('data-rc-acc-mark'); }); true");   // 配置没引起重建：别把标记留在页面里
    }
  };
  const ALL_ON = { cpu: true, memory: true, storage: true, network: true, diskIo: true, gpu: true, temperature: true, battery: true, processes: true, uptime: true, performance: true };
  const METRIC_IDS = Object.keys(ALL_ON);
  const PATCH_KEYS = ["throttle", "adaptive", "switchGuard", "hidden", "bigSession", "paneSwitch", "paneHold", "refocus", "pace", "quiet", "backfill", "stormGuard"];   /* v923 起 12 项（mask 已退役：4.0.0 起宿主消息层没有渐隐遮罩） */
  const EXP_KEYS = ["pace", "quiet", "backfill", "stormGuard"];   /* v570 起四项实验（cv 已退役） */
  const tipVisible = "!!(document.querySelector('.zu-rc-tip') && document.querySelector('.zu-rc-tip').getBoundingClientRect().width > 0)";
  async function ensureTop(ms) {
    if (!(await waitFor("!!document.querySelector('.zu-rc-root')", ms || 8000))) throw new Error("顶栏未在限时内挂载");
    await sleep(700);
  }
  async function topShot(name) { await sleep(500); const g = await geo(); const s = await shot(name); return { g, s }; }
  const SEC = '.zu-settings-section[data-sec="resmon"]';
  async function openResmonSec() {
    await neutral();
    if (!(await ev("!!document.querySelector('.zusage-panel.open')"))) {   // 幂等：面板已开时齿轮再点是「关闭」
      await clickSel(".zu-gear");
      if (!(await waitFor("!!document.querySelector('.zusage-panel.open')", 4000, 150))) throw new Error("点击齿轮后设置面板未打开");
    }
    if (!(await waitFor("!!document.querySelector('.zu-navitem[data-sec=\"resmon\"]')", 2000, 150))) throw new Error("导航无 resmon 项（06 分片 SETTINGS_SECTIONS 未登记）");
    await clickSel('.zusage-panel .zu-navitem[data-sec="resmon"]');
    if (!(await waitFor("!document.querySelector('" + SEC + "').hidden", 3000, 100))) throw new Error("resmon 分区未显示");
    await sleep(300);
  }
  async function closePanel() {
    await pressEsc();
    await sleep(300);
    if (await ev("!!document.querySelector('.zusage-panel.open')")) { await clickSel(".zu-gear"); await sleep(300); }   // 面板 keydown 需焦点在面板内；兜底齿轮再点
  }
  /* 状态条「系统状态」格的开关（state.show.sysmon）：走设置面板「状态条显示」排序卡里的真实复选框
     （09 分片 panel 的 change 委托 → persist）。它和资源中心总开关（cfg.enabled，门面 master）是两套独立开关。
     面板没开时先开，改完恢复成原来的开合状态。sysmon 不在六格自动精简名单里，不会牵动条面主题。 */
  async function setCellSwitch(on) {
    const wasOpen = await ev("!!document.querySelector('.zusage-panel.open')");
    await neutral();
    if (!wasOpen) {
      await clickSel(".zu-gear");
      if (!(await waitFor("!!document.querySelector('.zusage-panel.open')", 4000, 150))) throw new Error("点击齿轮后设置面板未打开");
    }
    try {
      await clickSel('.zusage-panel .zu-navitem[data-sec="display"]');
      if (!(await waitFor("!document.querySelector('.zusage-panel .zu-settings-section[data-sec=\"display\"]').hidden", 3000, 100))) throw new Error("display 分区未显示");
      const done = await ev("(function (on) { var cb = document.querySelector('.zusage-panel.open input.zu-layout-vis[data-k=\"sysmon\"]'); if (!cb) return false; if (cb.checked !== on) { cb.checked = on; cb.dispatchEvent(new Event('change', { bubbles: true })); } return true; })(" + (on ? "true" : "false") + ")");
      if (!done) throw new Error("「状态条显示」里找不到系统状态格的复选框");
      cellTouched = true;
      await sleep(900);   // 顶栏决策 250ms 节流 + 状态条重渲染
    } finally {
      if (!wasOpen) await closePanel();
    }
  }
  const SHOW_VAL = "JSON.parse(localStorage.getItem('zusage3.show')||'{}').sysmon";   // 状态条「系统状态」格的开关
  const CELL = '.it[data-zu-key="sysmon"], .zu-sysm';   // 状态条那一格（默认/药丸条面 .it 格；精简条面 .zu-sysm chip）
  async function rcTab(tab) {
    await clickSelScrolled(SEC, SEC + ' .zu-rc-tab[data-zu-rc-tab="' + tab + '"]');
    await sleep(400);
    return ev("(function(){var t=document.querySelector('" + SEC + ' .zu-rc-tab[data-zu-rc-tab="' + tab + "\"]');return t?t.getAttribute('aria-selected'):null;})()");
  }
  const secText = () => ev("document.querySelector('" + SEC + "').textContent.length");

  const S = {};
  /* ---- 00 · 基线（非设计场景：资源中心关闭时宿主顶栏原样） ---- */
  S["S00-baseline"] = async () => {
    await ev("window.__zusageRc && window.__zusageRc.master(false)");
    if (!(await waitFor("!document.querySelector('.zu-rc-root')", 3000, 150))) throw new Error("关闭后顶栏根 3s 内未撤除");
    await sleep(500);
    const g = await geo();
    const s = await shot("00-baseline-no-topbar");
    rec("S00-baseline", "基线：资源中心关闭时的宿主顶栏", g.root ? "FAIL" : "PASS", { shot: s, geo: g, reason: "顶栏应不存在；宿主 header " + (g.header && g.header.h) + "px，原生按钮 " + g.native.map((b) => b.tid).join(",") });
  };
  /* ---- 13 + 01 · 开启 → 首次采集中 → 默认 C 系统 ---- */
  S["S01-enable"] = async () => {
    await setCfg({ skin: "C", activeScope: "system" });
    await ev("window.__zusageRc.master(true)");
    if (!(await waitFor("!!document.querySelector('.zu-rc-root')", 8000))) throw new Error("开启后 8s 内未挂载");
    const v0 = await ev("JSON.stringify(window.__zusageRc.view('cpu','system',{}))");
    const s13 = await shot("13-loading-first-mount");
    rec("S13-loading", "13 首次采集中", /"state":"(loading|unknown)"/.test(v0) ? "PASS" : "NOT_RUN", { shot: s13, injected: false, reason: "挂载瞬间 cpu 视图 " + v0.slice(0, 160) + "（已有真实样本时本项不适用）" });
    await waitFor("/\"state\":\"ok\"/.test(JSON.stringify(window.__zusageRc.view('cpu','system',{})))", 8000, 400).catch(() => { });
    await sleep(1500);
    const { g, s } = await topShot("01-C-default-system");
    const c = checkTop(g, null, "C·系统");
    rec("S01-default", "01 C · 默认系统范围", c.ok ? "PASS" : "FAIL", { shot: s, geo: g, reason: c.notes.join("；") + "；" + g.texts.join(" ") });
  };
  /* ---- 02 / 03 · 皮肤 A 双层 / B 单行（U01） ---- */
  S["S02-skin-A"] = async () => {
    await setCfg({ skin: "A" });
    const { g, s } = await topShot("02-A-dual");
    const c = checkTop(g, null, "A·双层");
    const dualOk = g.legend === 1 && !g.legendInline;
    rec("S02-A", "02 A · 双层融合", c.ok && dualOk ? "PASS" : "FAIL", { shot: s, geo: g, reason: c.notes.join("；") + " 图例行 " + g.legend + "（应为 1 个 .zu-rc-legend）" });
  };
  S["S03-skin-B"] = async () => {
    await setCfg({ skin: "B" });
    const { g, s } = await topShot("03-B-inline");
    const c = checkTop(g, null, "B·单行");
    const inlOk = g.legendInline === 1 && g.legend === 1;   // 1 个 .zu-rc-legend 内含 1 个 .zu-rc-legend-inline
    rec("S03-B", "03 B · 单行双数值", c.ok && inlOk ? "PASS" : "FAIL", { shot: s, geo: g, reason: c.notes.join("；") + " 行内图例 " + g.legendInline + "（应为 1 个 .zu-rc-legend-inline）" });
  };
  /* ---- 04 / 05 · C 范围切换（U01：切换不重采样不清历史——快照同拍只换 scope 文本） ---- */
  S["S04-scope-electron"] = async () => {
    await setCfg({ skin: "C", activeScope: "electron" });
    const { g, s } = await topShot("04-C-electron");
    const c = checkTop(g, null, "C·应用");
    rec("S04-electron", "04 C · Electron 范围", c.ok && /应用|App/.test(String(g.scopeTxt)) ? "PASS" : "FAIL", { shot: s, geo: g, reason: c.notes.join("；") + " scope 文本=" + g.scopeTxt });
  };
  S["S05-scope-plugin"] = async () => {
    await setCfg({ activeScope: "plugin" });
    const { g, s } = await topShot("05-C-plugin");
    const c = checkTop(g, null, "C·插件");
    rec("S05-plugin", "05 C · 插件范围", c.ok && /插件|Plugin/.test(String(g.scopeTxt)) ? "PASS" : "FAIL", { shot: s, geo: g, reason: c.notes.join("；") + " scope 文本=" + g.scopeTxt });
    await setCfg({ activeScope: "system" });
  };
  /* ---- 06 · 范围切换菜单（menuitemradio + aria-checked + Esc 关） ---- */
  S["S06-scope-menu"] = async () => {
    await clickSel(".zu-rc-root .zu-rc-scope");
    const open = await waitFor("!!document.querySelector('.zu-rc-menu')", 2000);
    const s = await shot("06-scope-menu");
    const info = await ev("(function(){var m=document.querySelector('.zu-rc-menu');if(!m)return JSON.stringify({items:'',role:'',checked:0});var rows=m.querySelectorAll('[data-rc-scope]');var checked=0;for(var i=0;i<rows.length;i++){if(rows[i].getAttribute('aria-checked')==='true')checked++;}return JSON.stringify({items:Array.prototype.map.call(rows,function(b){return b.getAttribute('data-rc-scope');}).join(','),role:rows[0]?rows[0].getAttribute('role'):'',checked:checked});})()");
    const j = JSON.parse(info);
    await pressEsc();
    const closed = !(await ev("!!document.querySelector('.zu-rc-menu')"));
    const ok = open && closed && j.items === "system,electron,plugin" && j.role === "menuitemradio" && j.checked === 1;
    rec("S06-menu", "06 范围切换菜单", ok ? "PASS" : "FAIL", { shot: s, reason: "open=" + open + " items=" + j.items + " role=" + j.role + " checked=" + j.checked + " escClosed=" + closed + (ALLOW_ESC ? "" : "（经外点关闭）") });
  };
  /* ---- 07 · 全部 11 项 + 自动折叠（U02：可见+折叠 == 11，+N 计数精确） ---- */
  S["S07-all-metrics"] = async () => {
    await setCfg({ metrics: ALL_ON });
    const { g, s } = await topShot("07-all-metrics-auto-collapse");
    const c = checkTop(g, null, "全 11 项");
    const vis = g.ds && g.ds.visible ? g.ds.visible.split(",").filter(Boolean).length : g.metrics;
    const fold = g.ds && g.ds.folded ? g.ds.folded.split(",").filter(Boolean).length : 0;
    const ovfN = g.ovfTxt ? Number(String(g.ovfTxt).replace(/\D/g, "")) || 0 : 0;
    const ok = c.ok && vis + fold === 11 && fold === ovfN && (fold === 0 ? !g.ovfTxt : !!g.ovfTxt);
    rec("S07-all", "07 全部 11 项 · 自动折叠", ok ? "PASS" : "FAIL", { shot: s, geo: g, reason: c.notes.join("；") + " 可见 " + vis + " + 折叠 " + fold + "（ovf 文本 " + (g.ovfTxt || "无") + "）：" + g.texts.join(" ") });
  };
  /* ---- 08 · +N 菜单（role=menuitem，行数 == +N） ---- */
  S["S08-overflow"] = async () => {
    /* 宽窗下 11 项可能全放得下（真机 1996px 就是）：没有折叠项时模拟 1024px 再验（designs/09 在这个宽度有 +N） */
    let emulated = false;
    try {
      if (!(await ev("!!document.querySelector('.zu-rc-root .zu-rc-ovf')"))) {
        await viewport(1024, 800);
        emulated = true;
        if (!(await waitFor("!!document.querySelector('.zu-rc-root .zu-rc-ovf')", 4000, 150))) { rec("S08-overflow", "08 更多指标 +N 菜单", "NOT_RUN", { reason: "原宽度与模拟 1024px 下都没有折叠项（无 +N 按钮）" }); return; }
      }
      await clickSel(".zu-rc-root .zu-rc-ovf");
      const open = await waitFor("!!document.querySelector('.zu-rc-menu [data-rc-metric]')", 2000);
      const s = await shot("08-overflow-menu");
      const info = await ev("(function(){var rows=document.querySelectorAll('.zu-rc-menu [data-rc-metric]');var role=rows[0]?rows[0].getAttribute('role'):null;var btn=document.querySelector('.zu-rc-root .zu-rc-ovf');return JSON.stringify({rows:rows.length,role:role,btn:btn?btn.textContent:'',hasAll:!!document.querySelector('.zu-rc-menu [data-rc-overview]')});})()");
      const j = JSON.parse(info);
      await pressEsc();
      const n = Number(String(j.btn).replace(/\D/g, "")) || 0;
      const ok = open && j.role === "menuitem" && j.rows === n && j.hasAll;
      rec("S08-overflow", "08 更多指标 +N 菜单", ok ? "PASS" : "FAIL", { shot: s, reason: "按钮 " + j.btn + "，菜单 " + j.rows + " 行 role=" + j.role + " 含「查看全部资源」=" + j.hasAll + (emulated ? "（原宽度无折叠项，模拟 1024px 视口）" : "") });
    } finally { if (emulated) await clearViewport(); }
  };
/* ---- 09 / 10 / 11 · 响应式（U03） ---- */
  S["S09-1024"] = async () => { await responsive("S09-1024", "09-1024", 1024, 800); };
  S["S10-800"] = async () => { await responsive("S10-800", "10-800", 800, 740); };
  S["S11-icon"] = async () => {
    const baseW = (await geo()).inner.w;   // 模拟前真实视口宽
    await viewport(360, 720);
    await sleep(900);
    const g = await geo();
    const s = await shot("11-icon-only");
    let st = "PASS", notes = [];
    if (g.root && g.root.w) {
      const c = checkTop(g, null, "360px");
      notes = c.notes;
      if (!c.ok) st = "FAIL";
      if (!g.iconly) { st = "FAIL"; notes.push("360px 应降为图标入口 .zu-rc-iconly，实际 " + g.monClass); }
      const iconBtn = await ev("!!document.querySelector('.zu-rc-root [data-rc-icon=\"1\"]')");
      if (!iconBtn) { st = "FAIL"; notes.push("缺 [data-rc-icon=1] 图标按钮"); }
      rec("S11-icon", "11 360px 极窄 · 图标入口", st, { shot: s, geo: g, reason: notes.join("；") });
    } else {
      /* 没有根：按实测空间判断。行宽 − 标题簇左侧区域 − 原生按钮 − 边距 连图标入口（约 40px）都放不下时，
         「连图标都放不下才隐藏」是规格要求的 fail-closed（§B.7）；此时 designs/11 的 360px 图标入口在当前
         宿主标题栏布局上物理不可达，如实记 BLOCKED，不硬凑 PASS（ZCode 4.0.0：351 − 232 − 160 − 28 < 0）。 */
      const room = Math.round((g.header ? g.header.w : g.inner.w) - (g.lead || 0) - (g.nativeW || 0) - 28);
      const hidden = await ev("!!(window.__zusageDiag && window.__zusageDiag.FATAL)");
      const hid = await ev("(function(){var d=window.__zusageDiag||{};return d.rcTopHidden===undefined?null:d.rcTopHidden;})()");
      const nativeBtns = g.native.map((b) => b.tid).filter(Boolean).join(",");
      /* 图标入口自身约 40px，还要给标题留下限 48px：剩余空间不足这两项之和才是「物理不可达」 */
      if (room < 40 + 48 && hid === 1 && g.title) {
        rec("S11-icon", "11 360px 极窄 · 图标入口", "BLOCKED", { shot: s, geo: g, reason: "行宽 " + g.header.w + "px − 标题簇左侧区域 " + g.lead + "px − 原生按钮 " + g.nativeW + "px（" + nativeBtns + "）− 边距 28px = " + room + "px，连图标入口（约 40px）都放不下；designs/11 的 360px 图标入口在当前宿主标题栏布局上物理不可达" });
        rec("S11-hide", "11 360px · 连图标都放不下 → 整体隐藏（fail-closed）", "PASS", { shot: s, geo: g, reason: "无顶栏根；FATAL.rcTopHidden=" + hid + "；原生按钮未被遮挡" + (g.titleH1 ? "，标题 h1 " + g.titleH1.w + "px 仍在" : "") });
      } else {
        rec("S11-icon", "11 360px 极窄 · 图标入口", "FAIL", { shot: s, geo: g, reason: "无顶栏根但空间并非放不下（剩余 " + room + "px）或未记隐藏标记（rcTopHidden=" + hid + "）" });
      }
    }
    await clearViewport();
    const back = await geo();
    rec("S11-restore", "窄屏后恢复原视口", back.inner.w === baseW && back.root && back.root.w ? "PASS" : "FAIL", { reason: "innerWidth " + back.inner.w + "（基线 " + baseW + "）" });
  };
  async function responsive(id, name, w, h) {
    const base = await geo();
    await viewport(w, h);
    await sleep(900);
    const g = await geo();
    const s = await shot(name);
    let st = "PASS", notes = [];
    if (g.root && g.root.w) {
      const c = checkTop(g, base.header && base.header.h, name);
      notes = c.notes;
      if (!c.ok) st = "FAIL";
    } else { st = "FAIL"; notes.push(w + "px 顶栏未挂载（designs " + name + " 应保留降级后的入口）：" + (g.monClass || "") + "；innerW=" + g.inner.w); }
    rec(id, name + " 窄屏", st, { shot: s, geo: g, reason: notes.join("；") });
    await clearViewport();
  }
  /* ---- 16 + 17–22 · Tooltip 真实指针悬停 + 六个数据 Tab（U04；v852 起壳里还有第七个「主题」页签，它要有主题域才有内容，
     夹具页里只是一行短提示，过不了下面的「正文 > 40 字」判据——由 tests/overlay-resmon-tooltip.test.cjs 与真机验收单独覆盖） ---- */
  S["S16-overview"] = async () => {
    await setCfg({ skin: "C", activeScope: "system", metrics: ALL_ON });
    await ensureTop();
    if (!(await ev("!!document.querySelector('.zu-rc-root .zu-rc-metric[data-metric=\"cpu\"]')"))) throw new Error("cpu 指标段不可见，无法悬停");
    await hoverSel('.zu-rc-root .zu-rc-metric[data-metric="cpu"]');
    const opened = await waitFor(tipVisible, 4000, 120);
    if (!opened) throw new Error("真实指针悬停 4s 内 Tooltip 未打开");
    await sleep(500);
    const s = await shot("16-overview-context");
    const box = await rect(".zu-rc-tip");
    const anchors = await rect(".zu-rc-root");
    const below = box.y >= anchors.bottom - 1;
    const widthOk = box.w <= 450.5 && box.w <= (await ev("innerWidth")) - 16;
    const head = await ev("(function(){var t=document.querySelector('.zu-rc-tip');return JSON.stringify({head:!!t.querySelector('.zu-rc-head'),foot:!!t.querySelector('.zu-rc-foot'),tabs:t.querySelectorAll('.zu-rc-tab').length});})()");
    const j = JSON.parse(head);
    rec("S16-overview", "16 总览 · 真实指针悬停", opened && below && widthOk && j.head && j.foot && j.tabs === 7 ? "PASS" : "FAIL", { shot: s, reason: "锚点下方=" + below + " 宽=" + Math.round(box.w) + " head/foot=" + j.head + "/" + j.foot + " Tab 数=" + j.tabs });
    const tabs = ["overview", "system", "electron", "plugin", "performance", "diagnostics"];   /* 六个数据 Tab；「主题」页签见上方说明 */
    /* 指针先归中性区：停在指标段上时，布局变化会让 Chromium 补发一次鼠标移动、重新触发悬停开门，
       把 API 切过去的页签又翻回该指标所属页（2026-11-29 夹具冒烟里 performance 页就是这样偶发红的） */
    await neutral();
    await sleep(400);
    for (const t of tabs) {
      /* 首个页签经 API 打开（固定）；之后每个页签都用真实鼠标点页签按钮切过去。鼠标按下会让按钮拿到焦点，
         这条路径 API 切页签走不到——2026-11-29 用户真机手点页签没反应（焦点在浮层内时重建被冻住），
         而之前七轮验收都是 API 切页签，全绿。 */
      if (t === tabs[0]) {
        await ev("window.__zusageRc.tip('.zu-rc-root', " + JSON.stringify(t) + ", '', true)");
      } else {
        await clickSel('.zu-rc-tip .zu-rc-tab[data-zu-rc-tab="' + t + '"]');
      }
      await waitFor(tipVisible, 2000, 100);
      await waitFor("!!document.querySelector('.zu-rc-tip .zu-rc-tab[data-zu-rc-tab=\"" + t + "\"][aria-selected=\"true\"]')", 4000, 80);
      await sleep(450);
      const idx = String(17 + tabs.indexOf(t));
      const s2 = await shot(idx + "-" + t);
      const info = await ev("(function () { var tip = document.querySelector('.zu-rc-tip'); var act = tip && tip.querySelector('.zu-rc-tab[data-zu-rc-tab=\"" + t + "\"][aria-selected=\"true\"]'); var b = tip && tip.querySelector('.zu-rc-body'); return JSON.stringify({ active: !!act, scrollW: b ? b.scrollWidth : null, clientW: b ? b.clientWidth : null, chars: tip ? tip.textContent.length : 0 }); })()");
      const jj = JSON.parse(info);
      rec("S" + idx + "-" + t, idx + " " + t + " Tab", jj.active && jj.chars > 40 && !(jj.scrollW > jj.clientW + 1) ? "PASS" : "FAIL", { shot: s2, reason: "aria-selected=" + jj.active + " chars=" + jj.chars + " 横向溢出=" + (jj.scrollW > jj.clientW + 1) });
    }
    await pressEsc();
    await neutral();
    await sleep(700);
    rec("T-esc", "Escape 关闭 Tooltip", ALLOW_ESC ? ((await ev(tipVisible)) ? "FAIL" : "PASS") : "NOT_RUN", { reason: ALLOW_ESC ? "无头夹具里走真实 Escape 键" : "真实窗口在会话生成中不发 Escape（宿主会据此停止当前运行），改经 tipHide() 关闭；Escape 路径由无头夹具覆盖" });
  };
  /* ---- 23 · 浏览器 guest 归因边界（文本可判，真实 guest 归因需人工开浏览器面板） ---- */
  S["S23-browser"] = async () => {
    if (!(await ev(tipVisible))) { await ev("window.__zusageRc.tip('.zu-rc-root', 'electron', '', true)"); await waitFor(tipVisible, 2000, 100); }
    await ev("window.__zusageRc.tip('.zu-rc-root', 'electron', '', true)");
    await waitFor(tipVisible, 2000, 100);
    await sleep(450);
    const s = await shot("23-browser-attribution");
    const txt = await ev("(document.querySelector('.zu-rc-tip')||{textContent:''}).textContent");
    const ok = /宿主 Renderer 帧观测不代表浏览器|guest 内部性能/.test(txt);
    await pressEsc();
    rec("S23-browser", "23 浏览器 guest 归因边界", ok ? "PASS" : "FAIL", { shot: s, manual: true, reason: "Electron Tab 边界注记存在=" + ok + "；真实 guest 归因需打开内置浏览器面板人工复核" });
  };
  /* ---- 24 · 浅色主题（模拟 prefers-color-scheme；宿主固定深色则 MANUAL） ---- */
  S["S24-light"] = async () => {
    const bg0 = await ev("getComputedStyle(document.body).backgroundColor");
    await mediaLight(true);
    const bg1 = await ev("getComputedStyle(document.body).backgroundColor");
    await hoverSel('.zu-rc-root .zu-rc-metric[data-metric="cpu"]').catch(async () => { await ev("window.__zusageRc.tip('.zu-rc-root', 'overview', '', true)"); });
    await waitFor(tipVisible, 3000, 100);
    await sleep(500);
    const s = await shot("24-light");
    const lite = await ev("!!(document.querySelector('.zu-rc-root.zu-light') || document.querySelector('.zu-rc-tip[data-zusage-light]'))");
    await pressEsc();
    await mediaLight(false);
    /* 页面确实切到浅色时，资源中心必须也标成浅色（顶栏根 .zu-light 或 Tooltip data-zusage-light），否则是缺陷；
       宿主固定深色、页面背景没变 → 只是观感留档（MANUAL） */
    const pageLight = bg0 !== bg1;
    rec("S24-light", "24 浅色主题", pageLight ? (lite ? "PASS" : "FAIL") : "MANUAL", { shot: s, manual: !pageLight, reason: "body 背景 " + bg0 + " → " + bg1 + "，资源中心浅色标记=" + lite + (!pageLight ? "（宿主固定深色时需手动切主题复验）" : lite ? "" : "（页面已是浅色但资源中心未标浅色）") });
  };
  /* ---- 25 · 极窄 Tooltip（卡片 = .zu-rc-stat；无 data-rc-card） ---- */
  S["S25-narrow-tip"] = async () => {
    await viewport(390, 800);
    /* 390px 下顶栏可能挂不上（宿主标题栏的行首左侧区域 + 原生按钮已超宽，见 S11）。极窄 Tooltip 的版式与锚点无关：
       顶栏在就用顶栏；不在就看状态条「系统状态」格开没开——开着就用它当锚点照样验版式。两套开关相互独立，
       没有「展示位置」可切（2026-11-29），所以这里不临时改任何配置；两个锚点都不在就如实记 BLOCKED。 */
    const hasTop = await waitFor("!!document.querySelector('.zu-rc-root')", 2500, 150);
    let anchor = ".zu-rc-root", how = "顶栏";
    if (!hasTop) {
      /* 折叠格会留在 DOM 里（display:none）：锚点必须真的可见，否则 Tooltip 会贴着一个看不见的矩形定位 */
      const chip = await waitFor("(function(){var el=document.querySelector('" + CELL + "');if(!el||!el.getBoundingClientRect)return false;var r=el.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(el).visibility!=='hidden';})()", 1500, 150);
      if (!chip) { await clearViewport(); rec("S25-tip", "25 极窄 Tooltip", "BLOCKED", { reason: "390px 下顶栏挂不上，状态条「系统状态」格也没开，没有可用锚点" }); return; }
      anchor = CELL;
      how = "状态条「系统状态」格（390px 下顶栏挂不上）";
    }
    let j = null, s = "";
    try {
      await ev("window.__zusageRc.tip(" + JSON.stringify(anchor) + ", 'overview', '', true)");   // 门面收选择器串
      await waitFor(tipVisible, 2500, 100);
      await sleep(300);
      s = await shot("25-narrow-tooltip");
      j = JSON.parse(await ev("(function(){var t=document.querySelector('.zu-rc-tip');if(!t)return JSON.stringify({w:0,iw:innerWidth});var r=t.getBoundingClientRect();var b=t.querySelector('.zu-rc-body');return JSON.stringify({w:r.width,x:r.x,iw:innerWidth,ox:b?b.scrollWidth>b.clientWidth+1:null,stats:t.querySelectorAll('.zu-rc-stat').length});})()"));
    } finally {
      await pressEsc();
      await clearViewport();
    }
    /* 宽度必须是真实值：量到 0 说明开门后被关掉了，不能靠「0 ≤ 视口宽」白拿一个 PASS */
    const ok = !!j && j.w >= 200 && j.w <= j.iw - 15 && j.x >= 0 && !j.ox;
    rec("S25-tip", "25 极窄 Tooltip", ok ? "PASS" : "FAIL", { shot: s, reason: "锚点=" + how + "；宽 " + (j ? Math.round(j.w) : "—") + "/视口 " + (j ? j.iw : "—") + " x=" + (j ? Math.round(j.x) : "—") + " 横向溢出=" + (j ? j.ox : "—") + " 统计卡 " + (j ? j.stats : "—") });
  };
/* ---- 12 · 危险值注入（真实指针路径之外的最小干预：仅注入帧，主开关保持开） ---- */
  S["S12-critical"] = async () => {
    await setCfg({ skin: "C", activeScope: "system", metrics: ALL_ON });
    await ensureTop();
    /* 用真实采样验证危险态呈现：把阈值临时调到当前真实值必触发的水平，等下一帧真实采样把值染红。
       不再注入假帧——真机 1 秒一帧的实时流会在 900ms 内把注入帧覆盖掉（2026-11-29 真机首跑 S12 假失败），
       而且用真实数据验证也更贴近「不拿模拟数据冒充真实数据」。restore() 会整体回写用户原阈值。 */
    const th0 = await cfgJson("window.__zusageRc.cfg().thresholds");
    await setCfg({ thresholds: { cpuWarn: 1, cpuCrit: 2, memWarn: 1, memCrit: 2, diskFreeWarn: 99, diskFreeCrit: 98, warnMs: 1, badMs: 2 } });
    const got = await waitFor("document.querySelectorAll('.zu-rc-root .zu-rc-val.zu-rc-red').length >= 3 && document.querySelectorAll('.zu-rc-root .zu-rc-mico.zu-rc-red').length >= 1", 15000, 250);
    const { g, s } = await topShot("12-critical-REAL");
    /* 危险即时生效（两拍确认只针对预警升级）：红值段 + 警告三角图标（.zu-rc-mico.zu-rc-red） */
    const ok = got && g.root && g.reds >= 3 && g.redIcos >= 1;
    await setCfg({ thresholds: th0 });
    rec("S12-critical", "12 严重负载与帧卡顿（真实采样 + 临时阈值）", ok ? "PASS" : "FAIL", { shot: s, geo: g, injected: false, reason: "红值段 " + g.reds + "（≥3），警告图标 " + g.redIcos + "（≥1）；" + g.texts.join(" ") });
  };
/* ---- 14 · 数据过期（真实停采 26s；样本超过 max(3×周期, 20s)） ---- */
  S["S14-stale"] = async () => {
    await setCfg({ metrics: ALL_ON });
    /* 两套开关独立：状态条「系统状态」格开着时它自己就是订阅者，采样不会停——先把它关掉，量完恢复 */
    const cell0 = !!(await ev(SHOW_VAL));
    if (cell0) await setCellSwitch(false);
    await ev("window.__zusageRc.master(false)");
    await sleep(26000);   // 无订阅 → 采样停表 → 样本超过 max(3×周期, 20s)
    await ev("window.__zusageRc.master(true)");
    if (cell0) await setCellSwitch(true);
    await waitFor("!!document.querySelector('.zu-rc-root')", 8000, 50);
    /* 重订后采样器会立刻刷出新样本，「数据过期」只在重订后的第一拍短暂出现（2026-11-29 真机：一轮抓到、一轮没抓到）。
       所以开门后高频轮询状态文字，抓到即截图；始终没出现就如实记 NOT_RUN。 */
    const t0 = Date.now();
    let seen = false, txt = "";
    while (Date.now() - t0 < 4000) {
      try { await ev("window.__zusageRc.tip('.zu-rc-root', 'overview', '', true)"); } catch (e) { }
      txt = await ev("(function(){var t=document.querySelector('.zu-rc-tip');return t?(t.querySelector('.zu-rc-status')||t).textContent:'';})()").catch(() => "");
      if (/数据过期|过期 \d|stale/i.test(txt)) { seen = true; break; }
      await sleep(50);
    }
    const s = await shot("14-stale");
    const ages = await ev("(function(){var d=window.__zusageRc.store();if(!d||!d.s)return 'no-store';var o=[],n=Date.now();Object.keys(d.s).forEach(function(k){o.push(k+':'+Math.round((n-d.s[k].sampledAt)/1000)+'s:'+d.s[k].state);});return o.join(' ');})()");
    await pressEsc();
    rec("S14-stale", "14 数据过期（真实停采 26s 后重订）", seen ? "PASS" : "NOT_RUN", { shot: s, injected: false, reason: "头部状态=" + txt.slice(0, 60) + "；" + (seen ? "重订后第一拍出现过期态" : "重订后未出现过期态（采样器立即刷新了样本）") + "；样本年龄 " + ages.slice(0, 200) });
  };
/* ---- 15 · 平台受限 / 共享资源不可用 ---- */
  S["S15-unavailable"] = async () => {
    await sleep(2000);
    await ev("window.__zusageRc.tip('.zu-rc-root', 'overview', '', true)");
    await waitFor(tipVisible, 2000, 100);
    await sleep(500);
    const s = await shot("15-unavailable");
    const caps = await ev("JSON.stringify(window.__zusageRc.store()?window.__zusageRc.store().caps:{})");
    const txt = await ev("(document.querySelector('.zu-rc-tip')||{textContent:''}).textContent");
    await pressEsc();
    const c = JSON.parse(caps);
    const hasCaps = !!(c["temperature:system"] && c["cpu:plugin"]);
    const naOk = /不适用|共享进程/.test(txt);
    rec("S15-unavailable", "15 平台受限 / 共享资源不可用", hasCaps && naOk ? "PASS" : (hasCaps ? "FAIL" : "NOT_RUN"), { shot: s, caps: c, reason: hasCaps ? "能力表 " + Object.keys(c).length + " 项；「不适用/共享进程」呈现=" + naOk : "能力表为空（需完全重启加载新采样器收到 V2 帧），本项不适用" });
  };
  /* ---- 26–32 · ⚙ 五分类设置（子 Tab = .zu-rc-tab[data-zu-rc-tab]，键持久化 zusage3.resTab） ---- */
  S["S26-settings"] = async () => {
    await openResmonSec();
    const sel = await rcTab("display");
    await ev("(function(){var b=document.querySelector('.zusage-panel .zu-settings-body');if(b)b.scrollTop=0;})()");
    await sleep(300);
    const s = await shot("26-settings-display");
    const info = await ev("(function(){var sec=document.querySelector('" + SEC + "');return JSON.stringify({skins:sec.querySelectorAll('.zu-rc-skin').length,master:!!sec.querySelector('.zu-rc-master'),loc:!!sec.querySelector('[data-zu-rc-fid=\"loc\"]'),chars:sec.textContent.length});})()");
    const j = JSON.parse(info);
    rec("S26-display", "26 设置 · 显示与皮肤", sel === "true" && j.skins === 3 && j.master && !j.loc && j.chars > 200 ? "PASS" : "FAIL", { shot: s, reason: "aria-selected=" + sel + " 皮肤卡 " + j.skins + "/3 总开关=" + j.master + " 「展示位置」行=" + j.loc + "（应无）" });
  };
  const cfgJson = (expr) => ev("JSON.stringify(" + expr + ")").then((v) => JSON.parse(v));
  S["S27-order"] = async () => {
    await openResmonSec();
    await rcTab("display");   // 自给自足：--only 单跑时也能落到位（幂等）
    await ev("(function(){var l=document.querySelector('" + SEC + " [data-zu-rc-mlist]');if(l&&l.scrollIntoView)l.scrollIntoView({block:'center'});})()");
    await sleep(300);
    const s = await shot("27-settings-order");
    const j = JSON.parse(await ev("(function(){var sec=document.querySelector('" + SEC + "');return JSON.stringify({rows:sec.querySelectorAll('.zu-rc-mrow[data-zu-rc-mid]').length,shift:sec.querySelectorAll('[data-zu-rc-shift]').length,sel:!!document.getElementById('zu-rc-movesel'),prio:sec.querySelectorAll('.zu-rc-mprio').length});})()"));
    /* 行为：真实点击首行「下移」→ metricOrder 前两位互换；再点它的「上移」→ 还原 */
    const order0 = await cfgJson("window.__zusageRc.cfg().metricOrder");
    const first = order0[0];
    await clickSelScrolled(SEC, SEC + ' [data-zu-rc-shift="1"][data-zu-rc-mid="' + first + '"]');
    await sleep(450);
    const order1 = await cfgJson("window.__zusageRc.cfg().metricOrder");
    await clickSelScrolled(SEC, SEC + ' [data-zu-rc-shift="-1"][data-zu-rc-mid="' + first + '"]');
    await sleep(450);
    const order2 = await cfgJson("window.__zusageRc.cfg().metricOrder");
    const moved = order1[0] === order0[1] && order1[1] === order0[0] && JSON.stringify(order2) === JSON.stringify(order0);
    const struct = j.rows === 11 && j.shift === 22 && j.sel && j.prio === 11;
    rec("S27-order", "27 设置 · 11 项指标拖拽 / 优先级", struct && moved ? "PASS" : "FAIL", { shot: s, reason: "行 " + j.rows + "/11 上下移按钮 " + j.shift + "/22 键排选择器=" + j.sel + " 优先级选择器 " + j.prio + "/11；真实点击下移后首两位 " + order0[0] + "→" + order1[0] + "，上移还原=" + (JSON.stringify(order2) === JSON.stringify(order0)) });
  };
  S["S28-resources"] = async () => {
    const sel = await rcTab("resources");
    const s = await shot("28-resources");
    /* 第 9 个间隔输入 = 应用网络（ZCode 进程树的进程级网络，默认 10 秒、范围 10–60；app-scope-process-tree.md（git 历史）） */
    const j = JSON.parse(await ev("(function(){var sec=document.querySelector('" + SEC + "');var pn=sec.querySelector('[data-zu-rc-int=\"procNetIntervalMs\"]');return JSON.stringify({int:sec.querySelectorAll('[data-zu-rc-int]').length,th:sec.querySelectorAll('[data-zu-rc-th]').length,therr:!!sec.querySelector('[data-zu-rc-therr]'),caps:sec.querySelectorAll('.zu-rc-caprow').length,pn:pn?{min:pn.getAttribute('min'),max:pn.getAttribute('max')}:null});})()"));
    /* 行为：改一个采样间隔（输入框单位秒）→ 配置里的毫秒键跟着变；改回原值 */
    const intKey = "netIntervalMs";
    const v0 = await ev("window.__zusageRc.cfg()." + intKey);
    const v1 = v0 === 10000 ? 15000 : 10000;
    const setNum = (k, v) => ev("(function(){var el=document.querySelector('" + SEC + " [data-zu-rc-int=\"" + k + "\"]');if(!el)return false;el.value='" + v + "';el.dispatchEvent(new Event('change',{bubbles:true}));return true;})()");
    const c1 = await setNum(intKey, v1 / 1000); await sleep(350);
    const got1 = await ev("window.__zusageRc.cfg()." + intKey);
    const c2 = await setNum(intKey, v0 / 1000); await sleep(350);
    const got2 = await ev("window.__zusageRc.cfg()." + intKey);
    const wired = c1 && c2 && got1 === v1 && got2 === v0;
    /* 应用网络：改到 20 秒再改回（输入框单位秒） */
    const pnKey = "procNetIntervalMs";
    const p0 = await ev("window.__zusageRc.cfg()." + pnKey);
    const p1 = p0 === 20000 ? 30000 : 20000;
    const d1 = await setNum(pnKey, p1 / 1000); await sleep(350);
    const gotP1 = await ev("window.__zusageRc.cfg()." + pnKey);
    const d2 = await setNum(pnKey, p0 / 1000); await sleep(350);
    const gotP2 = await ev("window.__zusageRc.cfg()." + pnKey);
    const pnOk = d1 && d2 && gotP1 === p1 && gotP2 === p0 && !!j.pn && j.pn.min === "10" && j.pn.max === "60";
    rec("S28-resources", "28 设置 · 采集与阈值", sel === "true" && j.int === 9 && j.th === 7 && j.therr && wired && pnOk ? "PASS" : "FAIL", { shot: s, reason: "间隔输入 " + j.int + "/9 阈值输入 " + j.th + "/7 错误框=" + j.therr + " 能力行 " + j.caps + "；" + intKey + " " + v0 + "→" + got1 + "→" + got2 + "（应为 " + v0 + "→" + v1 + "→" + v0 + "）" + "；应用网络 " + JSON.stringify(j.pn) + " " + p0 + "→" + gotP1 + "→" + gotP2 + "（应为 " + p0 + "→" + p1 + "→" + p0 + "）" });
  };
  S["S29-observe"] = async () => {
    const sel = await rcTab("observe");
    const s = await shot("29-observe");
    const j = JSON.parse(await ev("(function(){var sec=document.querySelector('" + SEC + "');return JSON.stringify({obs:sec.querySelectorAll('[data-zu-rc-obs]').length,main:!!sec.querySelector('[data-zu-rc-key=\"observe\"]'),exp:sec.querySelectorAll('.zu-rc-exp').length});})()"));
    /* 行为：真实点击第一个可用的观测开关 → observations.<key> 翻转；再点回去 */
    let obsOk = false, obsNote = "无可点击的观测开关（观测总开关关）";
    const obsKey = await ev("(function(){var el=document.querySelector('" + SEC + " [data-zu-rc-obs]:not([disabled])');return el?el.getAttribute('data-zu-rc-obs'):null;})()");
    if (obsKey) {
      const o0 = await ev("!!window.__zusageRc.cfg().observations." + obsKey);
      await clickSelScrolled(SEC, SEC + ' [data-zu-rc-obs="' + obsKey + '"]');
      await sleep(350);
      const o1 = await ev("!!window.__zusageRc.cfg().observations." + obsKey);
      await clickSelScrolled(SEC, SEC + ' [data-zu-rc-obs="' + obsKey + '"]');
      await sleep(350);
      const o2 = await ev("!!window.__zusageRc.cfg().observations." + obsKey);
      obsOk = o1 === !o0 && o2 === o0;
      obsNote = "开关 " + obsKey + " " + o0 + "→" + o1 + "→" + o2;
    }
    rec("S29-observe", "29 设置 · 性能观测", sel === "true" && j.obs === 15 && j.main && (obsKey ? obsOk : true) ? "PASS" : "FAIL", { shot: s, reason: "观测开关 " + j.obs + "/15 主开关=" + j.main + " 实验标记 " + j.exp + "/2；" + obsNote });
  };
  /* 真实点击补丁开关两下（开 → 关），核对配置翻转与复原，并读开启时的补丁状态 */
  async function flipPatch(pid) {
    const sel = SEC + ' [data-zu-rc-patch="' + pid + '"]';
    const enabled = () => ev("!!document.querySelector(" + JSON.stringify(sel + ":not([disabled])") + ")");
    let has = await enabled(), viaCustom = false;
    if (!has) {
      /* 「仅观测」模式下全部补丁开关都是禁用的（modeOff）：先点「自定义」预设进入可配置态（restore() 会把模式与快照整体还原） */
      if (await ev("!!document.querySelector(" + JSON.stringify(SEC + ' [data-zu-rc-mode="custom"]:not([disabled])') + ")")) {
        await clickSelScrolled(SEC, SEC + ' [data-zu-rc-mode="custom"]');
        await sleep(500);
        viaCustom = true;
        has = await enabled();
      }
    }
    if (!has) return { ok: false, note: "补丁开关 " + pid + " 不存在或被禁用" + (viaCustom ? "（进入自定义模式后仍禁用）" : "") + "，交互项未验证" };
    const p0 = await ev("!!window.__zusageRc.cfg().patches." + pid);
    const stOf = async () => { const all = await cfgJson("window.__zusageRc.patches()"); const mine = Array.isArray(all) ? all.filter((x) => x && x.patchId === pid)[0] : null; return mine ? (mine.appliedState + (mine.reason ? "(" + mine.reason + ")" : "")) : "缺条目"; };
    await clickSelScrolled(SEC, sel); await sleep(1400);
    const p1 = await ev("!!window.__zusageRc.cfg().patches." + pid), st1 = await stOf();
    await clickSelScrolled(SEC, sel);
    /* 补丁状态随模块同步更新（帧入口或 600ms 对账拍），不是点一下立刻变。固定延时读数是在跟帧抢时间：
       真机 1～2 秒一帧、夹具 5 秒一帧时，600ms 后读到的常常还是开着的旧状态。这里 600ms 时读一次留档，
       再轮询到状态离开 unverified / applied 为止（最长 6 秒），以稳定后的状态判定。 */
    const tOff = Date.now();
    await sleep(600);
    const p2 = await ev("!!window.__zusageRc.cfg().patches." + pid), st600 = await stOf();
    let st2 = st600;
    while (/^(unverified|applied)/.test(st2) && Date.now() - tOff < 6000) { await sleep(150); st2 = await stOf(); }
    const settleMs = Date.now() - tOff;
    return { ok: p1 === true && p2 === p0 && st2 === "off", note: (viaCustom ? "经「自定义」预设进入可配置态；" : "") + pid + " 配置 " + p0 + "→" + p1 + "→" + p2 + "；开启时状态 " + st1 + "，关回后 " + st2 + "（" + settleMs + "ms 后稳定；600ms 时读到 " + st600 + "）" };
  }
  S["S30-optimize"] = async () => {
    const sel = await rcTab("optimize");
    const s = await shot("30-optimize");
    const j = JSON.parse(await ev("(function(){var sec=document.querySelector('" + SEC + "');var b=sec.querySelector('[data-zu-rc-mode=\"balanced\"]');var r=window.__zuPatchRegistry;return JSON.stringify({presets:sec.querySelectorAll('.zu-rc-preset').length,patches:sec.querySelectorAll('[data-zu-rc-patch]').length,balancedDisabled:b?b.disabled:null,balancedMark:b?b.getAttribute('data-zu-rc-balanced'):null,balancedAvailable:!!(r&&typeof r.balancedAvailable==='function'&&r.balancedAvailable()===true)});})()"));
    /* v505：均衡卡片随当前 ZCode 版本的验收记录放开或禁用——禁用状态必须与注册表的「当前宿主是否已验收」一致，
       卡面标记同向（旧浮层没有 balancedAvailable 门面时按未验收，卡片应禁用） */
    const balOk = j.balancedDisabled === !j.balancedAvailable && (j.balancedMark === null || j.balancedMark === (j.balancedAvailable ? "ready" : "unverified"));
    /* 行为：真实点击一个常规补丁开关 → 配置进入 custom 且该键为真；关回 → 恢复。宿主未验收时补丁只会
       显示「未验证」、不会真的安装（验收门），所以这一步在用户真实窗口上是安全的；已验收宿主上请保持点的是
       未登记项：按注册表现读（hostVerified）挑第一个未登记的常规项。mask 已于 v923 退役（设置页不再有这一行，
       补丁开关共 12 行），不再是可点的未登记项；12 项全登记的宿主上没有未登记项可点——不在用户真实窗口安装
       补丁，开关翻转记 NOT_RUN（结构核对照常判：预设 3、开关 12、均衡门）。 */
    const unreg = JSON.parse(await ev("(function(){var r=window.__zuPatchRegistry;var K=" + JSON.stringify(PATCH_KEYS) + ";return JSON.stringify(K.filter(function(k){return !(r&&typeof r.hostVerified==='function'&&r.hostVerified(k)===true);}));})()"));
    let pw, flip = "RUN";
    if (unreg.length) pw = await flipPatch(unreg[0]);
    else { pw = { ok: true, note: "当前宿主的 " + PATCH_KEYS.length + " 项补丁全部登记，没有未登记项可点；为不在真实窗口安装补丁，开关翻转未执行" }; flip = "NOT_RUN"; }
    rec("S30-optimize", "30 设置 · 性能优化", sel === "true" && j.presets === 3 && j.patches === PATCH_KEYS.length && balOk && pw.ok ? "PASS" : "FAIL", { shot: s, interaction: flip, reason: "预设 " + j.presets + "/3 补丁开关 " + j.patches + "/" + PATCH_KEYS.length + " 均衡预设禁用=" + j.balancedDisabled + "（当前宿主已验收=" + j.balancedAvailable + "，卡面标记=" + j.balancedMark + "）；" + (unreg.length ? "未登记项 " + unreg.join("/") + "；" : "") + pw.note });
  };
  S["S31-experimental"] = async () => {
    const on = await ev("(function(){var b=document.querySelector('.zusage-panel .zu-settings-body');if(b)b.scrollTop=b.scrollHeight*0.9;return true;})()");
    await sleep(300);
    const s = await shot("31-experimental");
    const found = {};
    for (const k of EXP_KEYS) found[k] = await ev("!!document.querySelector('" + SEC + " [data-zu-rc-patch=\"" + k + "\"]')");
    const allFound = EXP_KEYS.every((k) => found[k]);
    const pw = await flipPatch("pace");
    rec("S31-experimental", "31 设置 · 四项实验性优化及恢复", allFound && pw.ok ? "PASS" : "FAIL", { shot: s, reason: "实验开关 " + JSON.stringify(found) + "（滚动=" + on + "）；" + pw.note });
  };
  S["S32-maintenance"] = async () => {
    const sel = await rcTab("maintenance");
    const s = await shot("32-maintenance");
    const j = JSON.parse(await ev("(function(){var sec=document.querySelector('" + SEC + "');var acts=['report','ab','probe','migrate','restore','resetall'],o={};for(var i=0;i<acts.length;i++)o[acts[i]]=!!sec.querySelector('[data-zu-rc-act=\"'+acts[i]+'\"]');o.dlog=!!sec.querySelector('[data-zu-rc-key=\"diaglog\"]');return JSON.stringify(o);})()"));
    const ok = sel === "true" && j.report && j.ab && j.probe && j.migrate && j.restore && j.resetall && j.dlog;
    rec("S32-maintenance", "32 设置 · 维护诊断", ok ? "PASS" : "FAIL", { shot: s, reason: JSON.stringify(j) });
    rec("S26-nav", "设置导航出现「资源与性能中心」分区", ok ? "PASS" : "FAIL", { reason: "resmon 导航项与分区已验证（26–32 各步）；本轮维护页断言=" + ok });
  };
  /* ---- 34 / 35 / 36 / 37 · 维护诊断子页（分区内覆盖，data-zu-rc-page） ---- */
  async function subpage(act, pageName, shotName, id, title, textChecks, extraNote) {
    /* 自给自足：全量顺序里 S32 已停在维护诊断页；--only 单跑时这里要自己把面板与子页打开（幂等） */
    await openResmonSec();
    await rcTab("maintenance");
    await clickSelScrolled(SEC, SEC + ' [data-zu-rc-act="' + act + '"]');
    await sleep(600);
    const s = await shot(shotName);
    const j = JSON.parse(await ev("(function(){var p=document.querySelector('" + SEC + ' .zu-rc-subpage[data-zu-rc-page="' + pageName + "\"]');if(!p)return JSON.stringify({page:false});return JSON.stringify({page:true,chars:p.textContent.length,txt:p.textContent});})()"));
    const txtOk = j.page && textChecks.every((re) => re.test(j.txt));
    const back = await ev("!!document.querySelector('" + SEC + ' [data-zu-rc-act="back"]' + "')");
    await clickSelScrolled(SEC, SEC + ' [data-zu-rc-act="back"]');
    await sleep(400);
    rec(id, title, j.page && txtOk && back ? "PASS" : "FAIL", { shot: s, reason: "子页=" + j.page + " 文本断言=" + txtOk + " 返回钮=" + back + (extraNote ? "；" + extraNote : "") });
  }
  S["S34-report"] = async () => {
    await subpage("report", "report", "34-report", "S34-report", "34 本地诊断报告",
      [/不包含会话正文|脱敏/, /本地诊断报告/], "报告预 <pre data-zu-rc-report> 呈现；复制/下载按钮不实际触发（避免剪贴板与下载副作用）");
  };
  S["S35-benchmark"] = async () => {
    await subpage("ab", "ab", "35-benchmark", "S35-benchmark", "35 A/B 验收模板", [/不是测量结果|验收结构/], "模板须自称「不是测量结果」");
  };
  S["S36-migrate"] = async () => {
    await subpage("migrate", "migrate", "36-migrate", "S36-migrate", "36 旧 lagfix 配置迁移预览", [/导入为关|不自动开启|不卸载外部插件/], "无外部 lagfix 时显「未检测到」，导入语义文本仍在");
  };
  S["S37-probe"] = async () => {
    await subpage("probe", "probe", "37-probe", "S37-probe", "37 Windows 外部响应探针入口", [/WM_NULL/, /手动|manual/i], "非 Windows 平台显「不适用」");
  };
  /* ---- 38 · 窄屏设置（主内容不横滚） ---- */
  S["S38-narrow-settings"] = async () => {
    await viewport(650, 760);
    await openResmonSec();
    const s = await shot("38-narrow-settings");
    const j = JSON.parse(await ev("(function(){var b=document.querySelector('.zusage-panel .zu-settings-body');var sec=document.querySelector('" + SEC + "');return JSON.stringify({ox:b?b.scrollWidth>b.clientWidth+1:null,secOx:sec?sec.scrollWidth>sec.clientWidth+1:null});})()"));
    await closePanel();
    await clearViewport();
    rec("S38-narrow-set", "38 窄屏设置适配", j.ox === false && j.secOx === false ? "PASS" : "FAIL", { shot: s, reason: "主内容横向溢出=" + j.ox + " 分区横向溢出=" + j.secOx });
  };
  /* ---- 39 · 浅色设置（观感比对，manual） ---- */
  S["S39-light-settings"] = async () => {
    const bg0 = await ev("getComputedStyle(document.body).backgroundColor");
    await mediaLight(true);
    const bg1 = await ev("getComputedStyle(document.body).backgroundColor");
    await openResmonSec();
    const s = await shot("39-light-settings");
    await closePanel();
    await mediaLight(false);
    const on = bg0 !== bg1;   // 页面主题确实切到浅色才算覆盖到；否则只是观感留档
    rec("S39-light-set", "39 浅色设置", on ? "PASS" : "MANUAL", { shot: s, manual: !on, reason: on ? "body 背景 " + bg0 + " → " + bg1 + "；设置分区在浅色下渲染（配色观感另见截图）" : "body 背景 " + bg0 + " → " + bg1 + "（宿主固定深色时需手动切主题复验）" });
  };
  /* ---- 33 · 独立 lagfix 冲突暂停（未装外部 lagfix 时冲突态无法真实出现，属预期） ---- */
  S["S33-conflict"] = async () => {
    await openResmonSec();
    await rcTab("optimize");
    const s = await shot("30b-optimize-no-conflict");
    const detect = await ev("JSON.stringify(window.__zusageRc.lagfix())");
    const banner = await ev("!!document.querySelector('" + SEC + " .zu-rc-warnbanner')");
    await closePanel();
    rec("S33-conflict", "33 独立 lagfix 冲突暂停", detect === "null" && !banner ? "PASS" : "FAIL", { shot: s, reason: "外部 lagfix 检测 " + detect + "，冲突横幅=" + banner + "（null+无横幅=通过；检测到信号时需人工核对冲突详情子页）" });
  };
  /* ---- 40 · 远端会话（代码路径由单测覆盖；实机需远端分栏） ---- */
  S["S40-remote"] = async () => {
    const remote = await ev("!!document.querySelector('[data-zusage-scope-workspace-identity]:not([data-zusage-scope-workspace-identity=\"\"]), [data-zusage-scope-remote=\"1\"]')");
    rec("S40-remote", "40 远端会话 · 本机指标不冒充远端", "NOT_RUN", { reason: remote ? "存在远端分栏，需人工确认其入口不显示（fail-closed 由 zuRcTopAllRemote 保证，单测覆盖）" : "本机当前无远端分栏，无法复现" });
  };
  /* ---- 41 / 42 · 关闭入口与旧位置兼容（U07） ---- */
  S["S41-disabled"] = async () => {
    /* 关总开关后渲染端退订、主进程不再推帧：观测器必须不等下一帧就停（模块同步的对账拍触发点）。
       2026-11-29 真机验收后的夹具实验：只有帧入口时它会一直跑到下一帧才停。记下帧序号，证明期间没有新帧。 */
    const obsOn = "() => (window.__zusageRc.perf() || {}).started === true";
    const frameSeq = "() => { try { var s = window.__zusageRc.store(); return s && s.seq != null ? s.seq : null; } catch (e) { return null; } }";
    const obs0 = await ev("(" + obsOn + ")()"), seq0 = await ev("(" + frameSeq + ")()");
    const show0 = await ev(SHOW_VAL);
    await ev("window.__zusageRc.master(false)");
    if (!(await waitFor("!document.querySelector('.zu-rc-root')", 4000, 150))) throw new Error("关闭后顶栏根 4s 内未撤除");
    const t0 = Date.now();
    const stopped = obs0 ? await waitFor("(" + obsOn + ")() === false", 4000, 150) : true;
    const stopMs = Date.now() - t0, seq1 = await ev("(" + frameSeq + ")()");
    await sleep(500);
    const g = await geo();
    const s = await shot("41-disabled");
    /* 精简主题下条面没有 .it 格（只有 chip）：这时以精简条面根还在为准 */
    const theme0 = await ev("localStorage.getItem('zusage3.theme') || 'default'");
    const barCells = await ev("document.querySelectorAll('.it').length");
    const barKept = theme0 === 'compact' ? await ev("!!document.querySelector('.zusage-root.zu-compact')") : barCells > 0;
    const obsNote = !obs0 ? "观测器关之前没在跑" : (stopped ? "观测器 " + stopMs + "ms 内停止（期间帧序号 " + seq0 + "→" + seq1 + (seq0 === seq1 ? "，没有新帧）" : "）") : "观测器 4s 内没停（帧序号 " + seq0 + "→" + seq1 + "）");
    const enabled1 = await ev("window.__zusageRc.cfg().enabled"), show1 = await ev(SHOW_VAL);
    const cellOn = !show1 || !!(await ev("!!document.querySelector('" + CELL + "')"));   // 那一格原本开着 → 关资源中心后它仍在
    rec("S41-disabled", "41 关闭资源中心 · 状态条不受影响", !g.root && barKept && stopped && enabled1 === false && show0 === show1 && cellOn ? "PASS" : "FAIL", { shot: s, geo: g, reason: "顶栏根已撤=" + !g.root + "（cfg.enabled=" + enabled1 + "）" + (theme0 === 'compact' ? "精简条面仍在" : "状态条 .it 格 " + barCells + " 个仍在") + "；状态条「系统状态」格的开关 " + show0 + " → " + show1 + "（不随资源中心总开关变），该格仍在=" + cellOn + "；" + obsNote });
  };
  S["S42-parallel"] = async () => {
    /* 前置：当前分栏得能渲染状态条那一格——远端 / 非本地分栏不渲染格（07 分片 fail-closed），精简主题下是 .zu-sysm chip。
       渲染不了就如实记 NOT_RUN，不把环境限制报成「并行显示」的缺陷。 */
    const themeA = await ev("localStorage.getItem('zusage3.theme') || 'default'");
    const barCapable = themeA === 'compact' ? await ev("!!document.querySelector('.zusage-root.zu-compact')") : (await ev("document.querySelectorAll('.it[data-zu-key]').length")) > 0;
    if (!barCapable) { rec("S42-parallel", "42 两套并行与各自独立", "NOT_RUN", { reason: "当前分栏不渲染状态条格（远端 / 非本地分栏），在这里验证不了并行显示" }); return; }
    await setCfg({ metrics: { cpu: true, memory: true, storage: true } });
    const steps = [];
    try {
      /* A · 两个都开：顶栏与状态条那一格同时存在 */
      await ev("window.__zusageRc.master(true)");
      await setCellSwitch(true);
      const topA = await waitFor("!!document.querySelector('.zu-rc-root')", 6000, 200), cellA = await waitFor("!!document.querySelector('" + CELL + "')", 6000, 200);
      await sleep(900);
      const sA = await shot("42-parallel-both-on");
      steps.push({ step: "A 两个都开", ok: !!topA && !!cellA, shot: sA, reason: "顶栏=" + !!topA + " 状态条格=" + !!cellA });
      /* B · 只关状态条那一格：顶栏不受影响 */
      await setCellSwitch(false);
      const cellB = await waitFor("!!document.querySelector('" + CELL + "')", 2000, 150), topB = await ev("!!document.querySelector('.zu-rc-root')");
      const sB = await shot("42-parallel-topbar-only");
      steps.push({ step: "B 关状态条格", ok: !cellB && !!topB, shot: sB, reason: "状态条格已撤=" + !cellB + " 顶栏仍在=" + !!topB });
      /* C · 状态条那一格开着、资源中心总开关关：那一格不受影响 */
      await setCellSwitch(true);
      await ev("window.__zusageRc.master(false)");
      const topC = await waitFor("!document.querySelector('.zu-rc-root')", 4000, 150), cellC = await waitFor("!!document.querySelector('" + CELL + "')", 4000, 150);
      await sleep(500);
      const sC = await shot("42-parallel-cell-only");
      steps.push({ step: "C 关资源中心", ok: !!topC && !!cellC, shot: sC, reason: "顶栏已撤=" + !!topC + " 状态条格仍在=" + !!cellC });
      /* D · 两个都关：两边都不显示 */
      await setCellSwitch(false);
      const cellD = await waitFor("!!document.querySelector('" + CELL + "')", 2000, 150), topD = await ev("!!document.querySelector('.zu-rc-root')");
      steps.push({ step: "D 两个都关", ok: !cellD && !topD, reason: "顶栏存在=" + !!topD + "（应无） 状态条格存在=" + !!cellD + "（应无）" });
    } finally {
      await ev("window.__zusageRc.master(true)");   // 后续场景（P-observe）需要资源中心开着；状态条那一格由 restore 恢复
    }
    const bad = steps.filter((x) => !x.ok);
    rec("S42-parallel", "42 两套并行与各自独立", bad.length ? "FAIL" : "PASS", { steps, shot: steps[0].shot, reason: bad.length ? bad.map((x) => x.step + "：" + x.reason).join("；") : "A 两个都开时同时显示；B / C 各自关互不影响；D 两个都关时都不显示" });
  };
  /* ---- P · 只读观测与报告（观察 12s 真实 rAF 帧） ---- */
  S["P-observe"] = async () => {
    await setCfg({ metrics: ALL_ON, observe: true });
    await ev("window.__zusageRc.master(true)");
    await ensureTop();
    await sleep(12000);
    const snap = await ev("JSON.stringify(window.__zusageRc.perf())");
    const j = snap === "null" ? null : JSON.parse(snap);
    const f = j && j.frame;
    const st = j && j.started && f && f.n > 0 && isFinite(f.p95) ? "PASS" : "FAIL";
    const heapMB = await ev("performance.memory ? Math.round(performance.memory.usedJSHeapSize/1048576) : null");
    rec("P-observe", "只读观测：真实 rAF 帧窗 / 长任务 / LoAF（12s）", st, { perf: j, reason: j ? "started=" + j.started + " 帧 n=" + (f && f.n) + " p50=" + (f && Math.round(f.p50 * 10) / 10) + " p95=" + (f && Math.round(f.p95 * 10) / 10) + " max=" + (f && Math.round(f.max)) + " 长任务=" + (j.longTask && j.longTask.count) + " LoAF=" + (j.laf && j.laf.supported) + "/" + (j.laf && j.laf.count) + " heap=" + heapMB + "MB（窗口被遮挡时 rAF 冻结，帧样本可能为 0）" : "无快照" });
    const rep = await ev("window.__zusageRc.report()");
    const okRep = rep && rep.length > 400 && !/\/Users\/|https?:\/\//.test(rep);
    rec("P-report", "本地诊断报告文本（脱敏）", okRep ? "PASS" : "FAIL", { reason: rep ? "长度 " + rep.length + " 字；含路径/URL=" + /\/Users\/|https?:\/\//.test(rep) : "无" });
  };
  /* ---- P-patches · 宿主补丁逐项安装链（必须最后；只做安装 + 读状态 + 卸载） ---- */
  const ALLOW_PATCHES = process.argv.indexOf("--allow-patches") >= 0;
  S["P-patches"] = async () => {
    if (!ALLOW_PATCHES) { rec("P-patches", "宿主补丁逐项安装与还原（开发旁路，当前宿主未登记验收）", "NOT_RUN", { reason: "未加 --allow-patches：未验收的补丁不装进用户正在用的会话；只在隔离第二实例 / 无头夹具里跑，或经用户当场授权在主窗口上跑" }); return; }
    await ev("window.__zuPatchDevBypass = true; true");   // 验证门旁路（真机验证安装链专用，非 UI 通道）
    /* 单项开关 = 传全量 patches + customPatchSnapshot（与 zuRcSetPatchToggle 同形，规避
     * protectionMode 切换时快照回灌覆盖单项的语义） */
    const patchSet = (on) => {
      const m = {};
      for (const k of PATCH_KEYS) m[k] = on;
      return m;
    };
    const patchOne = async (id, on) => {
      const map = patchSet(false);
      map[id] = on;
      await ev("(function (p) { var r = window.__zusageRc.setCfg(p); if (!r || !r.ok) throw new Error('setCfg ' + JSON.stringify(r && r.errors)); return true; })({ protectionMode: 'custom', patches: " + JSON.stringify(map) + ", customPatchSnapshot: " + JSON.stringify(map) + " })");
    };
    /* 「全 off」只断言本场景的 14 个补丁键：T1（timer）由 cfg.observe.observations.internal 驱动、
     * 不经补丁开关，旁路会话且 internal 开着时它合法地停在 applied（2026-12-08 4.2.0 活窗实证——
     * 全表扫描会让基线与收尾永远等不到全 off，macOS 旧例只是当年 internal 恰好关着）。 */
    const NONE_ACTIVE = "(function(){var a=window.__zusageRc.patches();var K=" + JSON.stringify(PATCH_KEYS) + ";for(var i=0;i<a.length;i++){if(K.indexOf(a[i].patchId)>=0&&a[i].appliedState!==\"off\")return false;}return true;})()";
    await patchOne(PATCH_KEYS[0], false);   // 先落 custom 模式（全关基线）
    /* 基线必须先稳定到全 off 再逐项开：跑前用户的配置里补丁可能已配置开启（状态停在 unverified），
       不等这一拍就去读「离开 off」会立刻读到遗留值（2026-11-30 主窗口上 throttle 被误记成 unverified） */
    const baseSettled = await waitFor(NONE_ACTIVE, 8000, 150);
    const out = [];
    const stateOf = async (id) => { let st = null; try { st = JSON.parse(await ev("JSON.stringify(window.__zusageRc.patches())")); } catch (e) { st = null; } const mine = Array.isArray(st) ? st.filter((p) => p && p.patchId === id)[0] : null; return mine ? mine.appliedState + (mine.reason ? "(" + mine.reason + ")" : "(无原因)") : "缺条目"; };
    for (const id of PATCH_KEYS) {
      await patchOne(id, true);
      /* 补丁同步是异步拍（真机约 1 秒一拍）：开启后的状态一定不是 off，轮询到它离开 off 再读——固定等 1.4 秒
         在真实宿主上会读到上一拍的状态（2026-11-29 隔离实例上 mask / paneSwitch 就这样被误记成 off） */
      await waitFor("(function(){var a=window.__zusageRc.patches();for(var i=0;i<a.length;i++){if(a[i].patchId===" + JSON.stringify(id) + "&&a[i].appliedState!==\"off\")return true;}return false;})()", 5000, 150);
      out.push(id + "=" + await stateOf(id));
      await patchOne(id, false);
      await waitFor("(function(){var a=window.__zusageRc.patches();for(var i=0;i<a.length;i++){if(a[i].patchId===" + JSON.stringify(id) + "&&a[i].appliedState!==\"off\")return false;}return true;})()", 5000, 150);
    }
    /* 测完把补丁配置全部恢复为关 + 回仅观测，并等同步拍把包装真的卸下，然后才撤旁路
       （restore() 还会整体回写用户原 cfg，双保险）。先撤旁路再等的话，中途异常会留下「旁路已撤、包装还在」 */
    await ev("(function () { var off = {}; var K = " + JSON.stringify(PATCH_KEYS) + "; for (var i = 0; i < K.length; i++) off[K[i]] = false; window.__zusageRc.setCfg({ protectionMode: 'observe', patches: off, customPatchSnapshot: off }); return true; })()");
    const allOff = await waitFor(NONE_ACTIVE, 8000, 150);
    await ev("delete window.__zuPatchDevBypass; true");
    await waitFor(NONE_ACTIVE, 6000, 150);
    const restored = await ev("JSON.stringify(window.__zusageRc.patches())");
    const anyApplied = (function () { try { const arr = JSON.parse(restored); const K = JSON.parse(JSON.stringify(PATCH_KEYS)); return arr.some((p) => K.indexOf(p.patchId) >= 0 && p.appliedState === "applied"); } catch (e) { return true; } })();   // 只看本场景 13 键（timer 由观测开关驱动，见 NONE_ACTIVE 注）
    const allSeen = out.every((s) => s.indexOf("=缺条目") < 0);
    /* 每一项开启后都必须读到非 off 的状态：读到 off 说明总开关是关的或没等到同步拍，不能算通过 */
    const anyOff = out.some((s) => /=off\b/.test(s));
    rec("P-patches", "宿主补丁逐项安装与还原（开发旁路，当前宿主未登记验收）", allSeen && !anyApplied && baseSettled && allOff && !anyOff ? "PASS" : "FAIL", { injected: true, reason: out.join(" ") + "；基线全off=" + baseSettled + " 全部关闭后 " + (anyApplied ? "仍有 applied（异常）" : "无残留 applied") + "（等同步拍全off=" + allOff + "）" });
  };

  const ORDER = [
    "S00-baseline", "S01-enable",
    "S02-skin-A", "S03-skin-B", "S04-scope-electron", "S05-scope-plugin", "S06-scope-menu", "S07-all-metrics", "S08-overflow",
    "S09-1024", "S10-800", "S11-icon",
    "S16-overview", "S17-overview", "S18-system", "S19-electron", "S20-plugin", "S21-performance", "S22-diagnostics", "S23-browser", "S25-narrow-tip",
    "S26-settings", "S27-order", "S28-resources", "S29-observe", "S30-optimize", "S31-experimental", "S32-maintenance",
    "S34-report", "S35-benchmark", "S36-migrate", "S37-probe", "S38-narrow-settings", "S39-light-settings", "S33-conflict",
    "S40-remote", "S41-disabled", "S42-parallel",
    "S12-critical", "S14-stale", "S15-unavailable",
    "S24-light",
    "P-observe", "P-patches"   // 补丁场景恒最后
  ];
  const t0 = Date.now();
  try {
    if (!(await ev("!!window.__zusageRc"))) throw new Error("window.__zusageRc 不存在：运行目录尚未部署含资源中心的 overlay.js，或热重注入未发生");
    if (!(await waitFor("!!window.__zusageRc.cfg", 3000, 200))) throw new Error("window.__zusageRc.cfg 不可用");
    for (const id of ORDER) {
      if (signalRestore) break;
      if (ONLY.length && ONLY.indexOf(id) < 0) { rec(id, id, "NOT_RUN", { reason: "未选中" }); continue; }
      if (SKIP.indexOf(id) >= 0) { rec(id, id, "NOT_RUN", { reason: "已跳过" }); continue; }
      if (Date.now() - t0 > MAX_MS) { rec(id, id, "NOT_RUN", { reason: "超出时间预算 --max-ms" }); continue; }
      const a = Date.now(), mark = results.length;
      /* S17–S22 由 S16 的 Tab 循环产出：已有真实记录就不再追加 NOT_RUN 占位（否则汇总里同 id 一真一假） */
      if (typeof S[id] !== "function") {
        if (results.some((r) => r.id === id)) continue;
        rec(id, id, "NOT_RUN", { reason: "应由 S16-overview 场景一并产出，但该场景未跑到这里（见 S16-overview 的记录）" });
        continue;
      }
      const tok = { live: true, label: id };
      TOK = tok;
      try { await withTimeout(S[id](), SCENE_MS, id, () => { tok.live = false; }); }
      catch (e) { rec(id, id, "FAIL", { reason: String(e.message || e).slice(0, 300) }); }
      for (let k = mark; k < results.length; k++) results[k].ms = Date.now() - a;   // 一个场景可产出多条记录（Tab 组等）
    }
  } catch (e) {
    rec("FATAL", "验收脚本", "FAIL", { reason: e.message });
  } finally {
    /* 恢复最多试三轮：断连 / 页面重载导致的第一轮失败，重连后再来；仍失败就在控制台大字告警（summary 照样落盘） */
    TOK = null;
    let restored = false;
    for (let attempt = 1; attempt <= 3 && !restored; attempt++) {
      try { restored = await restoreGuarded(); } catch (e) { console.error("RESTORE_ATTEMPT_ERR", e.message); }
      if (!restored) {
        try { await reconnect("restore 第 " + attempt + " 次未成功"); await waitFor("!!(window.__zusageRc && window.__zusageRc.cfg)", 15000, 300); }
        catch (e) { console.error("重连失败：" + e.message); break; }
      }
    }
    if (!restored) console.error("!!! 用户配置未确认恢复——请检查 localStorage 的 zusage3.show / sysmonCfg / sec / resTab（跑前备份在本轮输出目录的 backup.json）");
  }
  const errs = cdp.events.slice(startErrors).filter((d) => d.method === "Runtime.exceptionThrown" || (d.method === "Runtime.consoleAPICalled" && d.params && d.params.type === "error")).map((d) => (d.method === "Runtime.exceptionThrown"
    ? ((d.params.exceptionDetails.exception && d.params.exceptionDetails.exception.description) || d.params.exceptionDetails.text)
    : ((d.params.args || []).map((a) => a.value || a.description).join(" "))).slice(0, 200));
  let env = 'null';
  try { env = await ev("JSON.stringify({ inner: [innerWidth, innerHeight], dpr: devicePixelRatio, vis: document.visibilityState, focus: document.hasFocus(), nodes: document.querySelectorAll('*').length, gen: window.__zusageGen || null, version: (window.__zusageDiag && window.__zusageDiag.mount && window.__zusageDiag.mount.version) || null, v2: !!(window.__zusageRc && window.__zusageRc.store()) })").catch(() => "null"); } catch (e) { console.error("env 读取失败：" + e.message); }
  const counts = results.reduce((m, r) => { m[r.status] = (m[r.status] || 0) + 1; return m; }, {});
  const summary = { at: new Date().toISOString(), elapsedMs: Date.now() - t0, out: path.relative(process.cwd(), OUT), counts, env: JSON.parse(env), consoleErrors: errs, shotError: SHOT_ERR, shots: "plugin-regions-only", results };
  fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
  const md = ["# 真机验收结果（" + summary.at + "）", "", "环境：`" + env + "`", "", "控制台新增错误：" + errs.length + (errs.length ? "\n" + errs.map((e) => "- " + e).join("\n") : ""), "", "| 状态 | ID | 场景 | 耗时 | 备注 | 截图 |", "|---|---|---|---|---|---|"]
    .concat(results.map((r) => "| " + r.status + " | " + r.id + " | " + r.title + " | " + (r.ms ? Math.round(r.ms / 100) / 10 + "s" : "") + " | " + String((r.reason || r.note || "")).replace(/\|/g, "／").slice(0, 220) + " | " + (r.shot ? String(r.shot).split(",").map((f) => path.basename(f)).join("<br>") : "") + " |"));
  fs.writeFileSync(path.join(OUT, "results.md"), md.join("\n") + "\n");
  console.log(JSON.stringify({ counts, consoleErrors: errs.length, out: path.relative(process.cwd(), OUT) }));
  if (counts.FAIL) process.exitCode = 1;   // 有场景 FAIL 就以非 0 退出（夹具脚本与看门狗按退出码判）；中断路径另有 130
  ABORTED = true;
  cdp.close();
})().catch((e) => { console.error("ACCEPT_FAIL", e.message); process.exit(1); });
