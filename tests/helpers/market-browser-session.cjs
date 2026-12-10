/* tests/extension-view-market-{geometry,input,perf}.test.cjs 共用的真浏览器会话（隔离 Chrome，零联网）。
 * 与 tests/helpers/market-view-page.cjs 配套：那边是「视图页怎么造」，这边是「怎么开、怎么发真事件、怎么判一格」。
 *   - 一个文件一个 Chrome：首个用例启动，文件级 after 关闭并清临时目录。
 *   - 真输入一律走 CDP Input.*（鼠标移动/按下/松开/滚轮、按键），不用 element.click()——视觉契约要求
 *     「真实鼠标/键盘操作，不可仅 DOM stub」；click() 还自证「这个点上最上层的就是目标」，被浮层挡住算失败。
 *   - 一格（矩阵/页面扫描）的判定集中在一处：视觉契约 required_geometry 六项 ＋ 画布后备存储 ＋ 宿主字号/主题/语言/布局档
 *     ＋ 零报错、零持久化、零外联。只收字符串进问题清单，断言不比对 DOM 结构。 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const fx = require("./pill-theme-fixture.cjs");
const page = require("./market-view-page.cjs");

const WIDTHS = [320, 360, 420, 680, 960, 1280, 1440];   // design/visual-contract.json 的 viewport_widths
const FONTS = [12, 14, 16, 20];                         // 同上 font_sizes（宿主字号）
const HEIGHT = (width) => (width < 720 ? 800 : 900);
const layoutOf = (width) => (width >= 1360 ? "wide" : width >= 720 ? "mid" : "narrow");
const EVIDENCE = process.env.ZUSAGE_MARKET_EVIDENCE_DIR || "";

function registerCleanup(hooks, opts) {
  /* hooks：node:test 文件级的 after；opts.focus＝开焦点仿真（发真按键/真鼠标的文件要开）。返回本文件的会话工厂。 */
  const cleanup = [];
  hooks.after(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });
  let shared = null, seq = 0;
  return async function session() {
    if (shared) return shared;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mkt-view-"));
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 }));
    const b = await fx.startBrowser({ after(fn) { cleanup.push(fn); } });
    if (opts && opts.focus) {   // 无头 Chrome 里真按 Escape 会把页面变成 hidden：rAF 不再触发、之后的鼠标事件不回音（空白页同样，
      await b.call("Emulation.setFocusEmulationEnabled", { enabled: true });   // 是环境行为不是视图行为）；开着焦点仿真就不发生（Chrome 159 实测）
    }
    async function metrics(width, height, dpr) {
      await b.call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: dpr, mobile: false });
    }
    async function load(html, ready) {
      const file = path.join(dir, "p" + (++seq) + ".html");
      fs.writeFileSync(file, html, "utf8");
      await b.call("Page.navigate", { url: pathToFileURL(file).href });
      await b.waitFor('document.readyState === "complete" && location.pathname.endsWith("/' + path.basename(file) + '") && !!window.' + ready,
        "page did not load: " + path.basename(file), 400);
    }
    shared = {
      b, dir, metrics, load,
      openView: async (cfg) => {
        const c = Object.assign({ width: 960, height: 900, dpr: 2, theme: "dark", locale: "zh-CN", font: 14 }, cfg || {});
        await metrics(c.width, c.height, c.dpr);
        await load(page.buildPage({ theme: c.theme, locale: c.locale, font: c.font, width: c.width, height: c.height, mode: c.mode, agent: true }), "__mkt");
        await settle(b);
        return c;
      },
    };
    return shared;
  };
}

/* ---------- 页面侧小工具（经 __mkt 驱动面） ---------- */
const ev = (b, expr) => b.evaluate(expr);
const q = JSON.stringify;
async function settle(b) { await ev(b, "window.__mkt.settle()"); }
async function notifySettle(b) {   // 资源通知走合并节流（最多等 MERGE_MS）：等这次重拉真的发出并回来
  const n = await ev(b, "window.__mkt.log.calls.length");
  await ev(b, "window.__mkt.notify()");
  await b.waitFor("window.__mkt.log.calls.length > " + n, "a resource notification did not trigger a refetch", 400);
  await settle(b);
}
const has = (b, sel) => ev(b, "window.__mkt.has(" + q(sel) + ")");
const text = (b, sel) => ev(b, "window.__mkt.text(" + q(sel) + ")");
const title = (b) => text(b, "#mktContent .detail .asset-title");
const rowCount = (b) => ev(b, 'document.querySelectorAll("#mktContent .rows .asset-row").length');
const statusText = (b) => ev(b, '(document.querySelector("#mktStatus") || {}).textContent || ""');
const bannerText = (b) => ev(b, '(document.querySelector("#mktBanner") || {}).textContent || ""');
const calls = (b) => ev(b, 'window.__mkt.log.calls.map(function (c) { return c.name.replace("market_", "") + ":" + (c.input && (c.input.section || c.input.action) || ""); })');
async function nav(b, pg) { await click(b, '#mktNav [data-page="' + pg + '"]', "导航 " + pg); }
const focusInfo = (b) => ev(b, "window.__mkt.focusInfo()");
const overlayKeys = (b) => ev(b, 'Array.prototype.map.call(document.querySelectorAll("#mktOverlay [data-pkey]"), function (e) { return e.getAttribute("data-pkey"); })');
const actionInputs = (b, action) => ev(b, 'window.__mkt.log.calls.filter(function (c) { return c.name === "market_action" && c.input && c.input.action === ' + q(action) + '; }).map(function (c) { return c.input; })');
/* 页面足迹：报错、控制台错误/警告、持久化、外链、外部资源——一趟操作走完应当全空 */
const footprint = (b) => ev(b, 'JSON.stringify({ errors: window.__mkt.log.errors, consoleErrors: window.__mkt.log.consoleErrors, consoleWarnings: window.__mkt.log.consoleWarnings,' +
  ' storage: window.__mkt.log.storage, externals: window.__mkt.log.externals, resources: window.__mkt.resourceEntries() })').then(JSON.parse);
function assertClean(fp, what) {
  const bad = Object.keys(fp).filter((k) => fp[k].length).map((k) => k + ": " + fp[k].slice(0, 3).join(" | "));
  assert.equal(bad.length, 0, what + "留下了足迹：" + bad.join(" ; "));
}

/* ---------- 真输入（CDP Input.*） ---------- */
const KEYS = { Tab: 9, Escape: 27, Enter: 13, " ": 32, Home: 36, End: 35, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
async function press(b, key, mods, commands) {
  const vk = KEYS[key] || key.toUpperCase().charCodeAt(0);
  const code = key === " " ? "Space" : KEYS[key] ? key : "Key" + key.toUpperCase();
  const modifiers = (mods || []).reduce((n, m) => n | MOD[m], 0);
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
  // Enter／空格要走带 text 的 keyDown：原生按钮的 click 由按键的字符事件触发（rawKeyDown 触发不了，实测 0 次 click）
  const text = key === "Enter" ? "\r" : key === " " ? " " : undefined;
  // commands＝编辑命令（如 ["selectAll"]）：无头 Chrome 不把 ⌘A／Ctrl+A 翻译成编辑命令，要随按键带上（实测：不带就不全选）
  await b.call("Input.dispatchKeyEvent", Object.assign({ type: text ? "keyDown" : "rawKeyDown", text }, base, commands ? { commands } : {}));
  await b.call("Input.dispatchKeyEvent", Object.assign({ type: "keyUp" }, base));
  if (key === "Escape" && (await ev(b, "document.visibilityState")) !== "visible") {   // 见 registerCleanup 的说明：藏起来了就立刻报错，不让后面的真输入全挂住
    await b.call("Page.bringToFront");
    throw new Error("Escape made the headless page hidden — open the session with { focus: true }");
  }
}
async function type(b, str) {   // 逐字符真按键（keyDown 带 text 才会进输入框）
  for (const ch of str) {
    const vk = ch.toUpperCase().charCodeAt(0);
    const base = { key: ch, code: "Key" + ch.toUpperCase(), windowsVirtualKeyCode: vk };
    await b.call("Input.dispatchKeyEvent", Object.assign({ type: "keyDown", text: ch }, base));
    await b.call("Input.dispatchKeyEvent", Object.assign({ type: "keyUp" }, base));
  }
}
async function click(b, sel, label) {   // 真鼠标左键单击：先滚进可视区，再移动、按下、松开
  await ev(b, "window.__mkt.reveal(" + q(sel) + ")");
  const r = await ev(b, "window.__mkt.rect(" + q(sel) + ")");
  assert.ok(r, "no visible element for " + sel + (label ? "（" + label + "）" : ""));
  const top = await ev(b, "window.__mkt.at(" + r.x + "," + r.y + ")");
  assert.ok(await ev(b, "window.__mkt.hitOk(" + q(sel) + "," + r.x + "," + r.y + ")"),
    "click target is covered: " + sel + (label ? "（" + label + "）" : "") + " — topmost at its centre: " + top);
  await b.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y });
  await b.call("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: r.y, button: "left", clickCount: 1 });
  await b.call("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x, y: r.y, button: "left", clickCount: 1 });
  await settle(b);
}
async function wheel(b, sel, deltaY) {   // 真滚轮：落在选择器命中的元素中心
  const r = await ev(b, "window.__mkt.rect(" + q(sel) + ")");
  assert.ok(r, "no visible element to wheel over: " + sel);
  await b.call("Input.dispatchMouseEvent", { type: "mouseWheel", x: r.x, y: r.y, deltaX: 0, deltaY });
}

/* ---------- 矩阵 / 页面扫描（每格一个顶格页面） ---------- */
function matrixCells(full) {
  const out = [];
  WIDTHS.forEach((width, wi) => FONTS.forEach((font, fi) => [2, 1].forEach((dpr, di) => {
    const base = { width, height: HEIGHT(width), font, dpr, page: "market", locale: "zh-CN" };
    const theme = (wi + fi + di) % 2 ? "dark" : "light";   // 缺省集：每档宽度 × 每档字号 × DPR 1/2，主题交替各占一半
    out.push(Object.assign({}, base, { theme }));
    if (full) {   // 全交叉：主题 × 语言都齐
      out.push(Object.assign({}, base, { theme: theme === "dark" ? "light" : "dark" }));
      out.push(Object.assign({}, base, { theme, locale: "en-US" }));
      out.push(Object.assign({}, base, { theme: theme === "dark" ? "light" : "dark", locale: "en-US" }));
    }
  })));
  return out;
}
const PAGES = ["market", "watch", "watchManage", "calendar", "news", "alerts", "settings", "diagnostics", "detail", "candles", "macro", "curve", "heat", "search", "menu", "alertForm"];
const STATES = ["offline", "nosource", "fallback", "off"];
function pageCells() {
  const out = [];
  PAGES.forEach((pg) => {
    out.push({ width: 360, height: 800, font: 14, theme: "dark", locale: "zh-CN", page: pg, dpr: 2 });      // 窄栏
    out.push({ width: 1440, height: 900, font: 14, theme: "light", locale: "en-US", page: pg, dpr: 1 });    // 宽三栏、英文、DPR 1
    out.push({ width: 960, height: 900, font: 20, theme: "dark", locale: "zh-CN", page: pg, dpr: 2 });      // 最大宿主字号
  });
  // 收益率曲线入口在缺省字号下的三种栏宽（720 两栏最窄／960／1440 三栏）：入口必须始终独占标题下面一行
  // （变异实测：把它的 flex 改成 auto，720／960 下仍会换行，1440 下会挤回标题行——三格都要）
  [[720, 1], [960, 2], [1440, 2]].forEach(([width, dpr]) => {
    out.push({ width, height: 850, font: 14, theme: "dark", locale: "zh-CN", page: "macro", dpr });
  });
  // 英文＋最大宿主字号：标签最长的时候，列表头与列头最容易挤
  [360, 960].forEach((width) => {
    out.push({ width, height: width < 720 ? 800 : 900, font: 20, theme: "dark", locale: "en-US", page: "market", dpr: 2 });
  });
  // 自选批量管理模式（批量管理的按钮独占一行，最多八个）：英文最大字号下整行折行，720 是两栏里列表栏最窄的
  [360, 960].forEach((width) => {
    out.push({ width, height: width < 720 ? 800 : 900, font: 20, theme: "dark", locale: "en-US", page: "watchManage", dpr: 2 });
  });
  out.push({ width: 720, height: 850, font: 14, theme: "dark", locale: "zh-CN", page: "watchManage", dpr: 1 });
  // 自选页英文最大字号的最窄两档：标题行放不下「计数＋三个图标按钮」，整组换到标题下面一行（图标不落单、右缘贴齐）
  [320, 360].forEach((width) => {
    out.push({ width, height: 800, font: 20, theme: "dark", locale: "en-US", page: "watch", dpr: 2 });
  });
  // 选中自定义分组的批量管理态（多出改名／删除分组两个按钮）：缺省字号下曾经溢出的两种栏宽
  out.push({ width: 720, height: 850, font: 14, theme: "dark", locale: "zh-CN", page: "watchManageGroup", dpr: 1 });
  out.push({ width: 1440, height: 900, font: 14, theme: "light", locale: "en-US", page: "watchManageGroup", dpr: 1 });
  STATES.forEach((state) => {
    out.push({ width: 960, height: 850, font: 14, theme: "dark", locale: "zh-CN", page: "market", mode: state, dpr: 2 });
    out.push({ width: 360, height: 800, font: 14, theme: "light", locale: "zh-CN", page: "market", mode: state, dpr: 1 });
  });
  return out;
}
/* 工作包 design/visual-contract.json 冻结的 27 张设计目标位（同视口/同主题/同状态各出一张实际截图） */
const TARGETS = [
  ["market-dark", 1440, 900, "dark", "market", ""], ["market-light", 1440, 900, "light", "market", ""],
  ["standard-dark", 960, 850, "dark", "market", ""], ["standard-light", 960, 850, "light", "market", ""],
  ["watch-dark", 1280, 900, "dark", "watch", ""], ["watch-light", 1280, 900, "light", "watch", ""],
  ["candles-dark", 1280, 850, "dark", "candles", ""], ["candles-light", 1280, 850, "light", "candles", ""],
  ["heatmap-dark", 1280, 850, "dark", "heat", ""], ["heatmap-light", 1280, 850, "light", "heat", ""],
  ["calendar-dark", 960, 820, "dark", "calendar", ""], ["calendar-light", 960, 820, "light", "calendar", ""],
  ["news-dark", 960, 900, "dark", "news", ""], ["news-light", 960, 900, "light", "news", ""],
  ["alerts-dark", 960, 740, "dark", "alerts", ""], ["alerts-light", 960, 740, "light", "alerts", ""],
  ["settings-dark", 960, 900, "dark", "settings", ""], ["settings-light", 960, 900, "light", "settings", ""],
  ["narrow-list-dark", 360, 800, "dark", "market", ""], ["narrow-list-light", 360, 800, "light", "market", ""],
  ["narrow-detail-dark", 360, 800, "dark", "detail", ""], ["narrow-detail-light", 360, 800, "light", "detail", ""],
  ["offline-dark", 960, 850, "dark", "market", "offline"], ["no-source-dark", 960, 850, "dark", "market", "nosource"],
  ["fallback-dark", 960, 850, "dark", "market", "fallback"], ["diagnostics-dark", 960, 850, "dark", "diagnostics", ""],
  ["macro-dark", 960, 850, "dark", "macro", ""],
];
const targetCells = (dpr) => TARGETS.map(([name, width, height, theme, pg, mode]) => ({ name, width, height, font: 14, theme, locale: "zh-CN", page: pg, mode: mode || "live", dpr }));
/* 逐格冷启动：每格开一个顶格视图页，直接仿真视口（宽 × 高 CSS 像素 × DPR）——页面看到的视口就是配置值，
   与宿主面板里的情形一致。不嵌 iframe：Chrome 159 起设备像素比仿真会作用到跨源 iframe 上，DPR 2 时内页视口折半。 */
async function runMatrix(s, cells) {
  const out = [];
  if (EVIDENCE) fs.mkdirSync(EVIDENCE, { recursive: true });
  for (const c of cells) {
    await s.metrics(c.width, c.height, c.dpr == null ? 2 : c.dpr);
    await s.load(page.buildPage({ theme: c.theme, locale: c.locale, font: c.font, width: c.width, height: c.height, agent: true }), "__cellRun");
    const res = await s.b.evaluate("window.__cellRun(" + JSON.stringify(c) + ")");
    if (EVIDENCE && c.name && res && res.measure) {
      const shot = await s.b.call("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(EVIDENCE, c.name + "-dpr" + c.dpr + ".png"), Buffer.from(shot.data, "base64"));
    }
    out.push({ cell: c, res });
  }
  return out;
}
const cellLabel = (c) => [c.page + (c.mode && c.mode !== "live" ? "/" + c.mode : ""), c.width + "×" + c.height, c.font + "px", c.theme, c.locale, "DPR" + c.dpr].join(" ");
function cellProblems(cell, res) {
  if (!res || res.error) return ["cell did not run: " + (res && res.error)];
  const m = res.measure, log = res.log, p = [];
  if (m.scrollX > 1) p.push("document scrolls sideways by " + m.scrollX + "px");
  if (m.overflowX.length) p.push("outside the viewport: " + m.overflowX.slice(0, 3).join("; "));
  if (m.clipped.length) p.push("controls clipped by overflow:hidden: " + m.clipped.slice(0, 3).join("; "));
  if (m.textSpillCount) p.push("text spills its box: " + m.textSpill.slice(0, 3).join("; "));
  if (m.vClipCount) p.push("fixed-height box clips its text: " + m.vClip.slice(0, 3).join("; "));
  if (m.chartOverlap.length) p.push("chart overlaps controls/legends: " + m.chartOverlap.slice(0, 3).join("; "));
  if (m.chipClipped.length) p.push("selected chip cut off: " + m.chipClipped.join("; "));
  if (m.headIconRows.length) p.push("list-head icons split over " + m.headIconRows.join(",") + " rows");
  if (m.curveRowBad.length) p.push("curve entry placement: " + m.curveRowBad.join("; "));
  if (m.headerOverlap.length) p.push("column header overlaps the first asset row: " + m.headerOverlap.join("; "));
  if (m.headerShort.length) p.push("column header shorter than 30px: " + m.headerShort.join(", "));
  if (m.headSpill.length) p.push("list-head content spills its width: " + m.headSpill.join("; "));
  if (m.headToolsBad.length) p.push("list-head tools: " + m.headToolsBad.join("; "));
  if (m.rows.n >= 2 && m.rows.rightSpread > 1) p.push("asset rows not right-aligned (spread " + m.rows.rightSpread + "px)");
  const d = Math.min(m.dpr, 2);
  // 差不超过 1 个设备像素：画布后备存储按 clientWidth／clientHeight（取整值）× DPR 定，布局宽可以带小数（如 578.61）
  const bad = m.canvases.filter((c) => c.cssW <= 0 || c.cssH <= 0 || Math.abs(c.bw - c.cssW * d) > 1 || Math.abs(c.bh - c.cssH * d) > 1);
  if (bad.length) p.push("canvas backing store ≠ CSS size × DPR: " + bad.length + "/" + m.canvases.length);
  if (m.font !== cell.font + "px") p.push("host font not applied: " + m.font);
  if (m.theme !== cell.theme) p.push("theme attr " + m.theme);
  if (m.lang !== cell.locale) p.push("lang " + m.lang);
  if (m.layout !== layoutOf(cell.width)) p.push("layout " + m.layout + " (want " + layoutOf(cell.width) + ")");
  const noisy = log.errors.concat(log.consoleErrors, log.consoleWarnings);
  if (noisy.length) p.push("errors/console: " + noisy.slice(0, 3).join(" | "));
  if (log.storage.length) p.push("page persisted state: " + log.storage.slice(0, 3).join(","));
  if (log.externals.length) p.push("page opened external links: " + log.externals.length);
  if (log.resources.length) p.push("page loaded external resources: " + log.resources.slice(0, 3).join(","));
  return p;
}
function assertCells(run, what) {
  const bad = run.filter((r) => cellProblems(r.cell, r.res).length)
    .map((r) => cellLabel(r.cell) + " → " + cellProblems(r.cell, r.res).join("; "));
  assert.ok(bad.length === 0, what + "：" + bad.length + "/" + run.length + " 格不合格\n  " + bad.slice(0, 14).join("\n  "));
}
function writeEvidence(name, data) {
  if (!EVIDENCE) return;
  fs.mkdirSync(EVIDENCE, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE, name), JSON.stringify(data, null, 1), "utf8");
}

module.exports = {
  skipReason: fx.skipReason, EVIDENCE, WIDTHS, FONTS, PAGES, STATES, layoutOf, registerCleanup,
  ev, q, settle, notifySettle, has, text, title, rowCount, statusText, bannerText, calls, nav, focusInfo, overlayKeys, actionInputs, footprint, assertClean,
  press, type, click, wheel, matrixCells, pageCells, targetCells, runMatrix, cellLabel, cellProblems, assertCells, writeEvidence,
};
