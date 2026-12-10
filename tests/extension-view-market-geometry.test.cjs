/* tests/extension-view-market-geometry.test.cjs
 *
 * 市场行情中心 V4 视图在真实 Chromium 里的几何——工作包 design/visual-contract.json「production_evidence」里
 * geometry replay 的那一半（图像与真鼠标键盘回放在 tests/extension-view-market-input.test.cjs）。
 * VM 夹具（tests/extension-view-market.test.cjs）没有布局，量不了这些；这里用 tests/helpers/market-view-page.cjs
 * 把视图 HTML 原样开进隔离 Chrome（零联网），逐格冷启动（每格一个顶格页面，视口＝配置的 CSS 尺寸 × DPR）、量尺、判合格：
 *   [V4-BR-MATRIX] 宽度 7 档 × 宿主字号 4 档 × DPR 1/2（主题交替；ZUSAGE_MARKET_MATRIX=full 跑主题×语言全交叉）
 *   [V4-BR-PAGES]  15 个页面/浮层 × {窄栏、宽三栏英文 DPR 1、最大字号}，加 离线/无源/回退/关闭 四态 × 两档宽度、
 *                  曲线入口在缺省字号下 720／960／1440 三种栏宽（入口必须始终独占标题下面一行）、
 *                  英文＋最大字号的 360／960（标签最长：列表头的按钮不落单、列头不压第一行资产）
 *   [V4-BR-RESIZE] 已经画好之后视图再变尺寸（S7 实机 ⑰）：同一布局档内变宽窄／只变高度、像素比变了而盒子没动（换屏幕、
 *                  缩放）、换布局档——每张画布的位图都等于 CSS 尺寸×DPR，档没换不重建页面
 * 每格判视觉契约 required_geometry：文档不横滚、没有元素伸出视口、控件不被 overflow:hidden 裁掉、文字不撑破盒子
 * 也不被固定高度裁掉、图表不压操作区、资产行右对齐、选中的类目芯片完整可见、列表头图标不分行；另判画布后备存储
 * ＝CSS 尺寸×DPR、宿主字号/主题/语言/布局档如实生效、零报错、零持久化（R04）、零外联。
 * 量尺自证：故意注入「横向溢出」「画布后备存储改坏」两种缺陷，量尺必须报出来（防夹具睡着的假绿）。
 * ZUSAGE_MARKET_EVIDENCE_DIR=<目录> 时另存逐格报告与 27 张设计目标位的截图。没有 Chromium 时整文件跳过。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("./helpers/market-browser-session.cjs");
const session = S.registerCleanup(test);

test("[V4-BR-MATRIX] width × host font × DPR matrix of the market page: every cell passes the visual-contract geometry, applies the host font/theme/locale/layout and leaves no footprint; the ruler itself catches injected defects", { skip: S.skipReason, timeout: 300000 }, async (t) => {
  const s = await session();
  const full = process.env.ZUSAGE_MARKET_MATRIX === "full";
  const cells = S.matrixCells(full);
  assert.equal(new Set(cells.map((c) => c.width)).size, 7, "七档宽度都在");
  assert.equal(new Set(cells.map((c) => c.font)).size, 4, "四档字号都在");
  assert.deepEqual([...new Set(cells.map((c) => c.dpr))].sort(), [1, 2], "DPR 1 和 2 都量");
  assert.deepEqual([...new Set(cells.map((c) => c.theme))].sort(), ["dark", "light"], "深浅主题都量");
  const run = await S.runMatrix(s, cells);
  S.assertCells(run, "宽度×字号×DPR 矩阵");
  // 量尺没睡着：每一格都真的量到了资产行，窄栏以外的格子都画了迷你图
  const idle = run.filter((r) => !r.res || r.res.error || r.res.measure.rows.n < 10 || (r.cell.width >= 720 && r.res.measure.canvases.length < 10));
  assert.equal(idle.length, 0, "量尺空转的格子：" + idle.map((r) => S.cellLabel(r.cell)).join(", "));
  const boot = run.map((r) => r.res.log.boot.toRowsFrame).filter((x) => x != null).sort((a, b) => a - b);
  t.diagnostic("冷启动到首批资产行上帧（毫秒，隔离 Chrome 无 GPU）：" + boot.length + " 格 中位 " + boot[Math.floor(boot.length / 2)] + "、P95 " + boot[Math.floor(boot.length * 0.95)] + "、最大 " + boot[boot.length - 1]);
  // 量尺自证：故意注入缺陷，必须报出来
  const probe = { width: 960, height: 900, font: 14, theme: "dark", locale: "zh-CN", page: "market", dpr: 2 };
  for (const [defect, want] of [["wide", /scrolls sideways/], ["canvas", /backing store/]]) {
    const res = (await S.runMatrix(s, [Object.assign({}, probe, { defect })]))[0].res;
    const problems = S.cellProblems(probe, res);
    assert.ok(problems.some((x) => want.test(x)), "量尺没抓到故意注入的缺陷 " + defect + "：" + problems.join("; "));
  }
  S.writeEvidence("matrix-report.json", {
    schema: "raxbox.market.view-geometry/1", browser: "isolated Chromium, one top-level page per cell, viewport emulated to the configured CSS size × DPR (tests/helpers/pill-theme-fixture.cjs)", full,
    viewFile: "plugins/zcode-token-usage-statusbar/extension-view-market.js", cells: run.length,
    bootToRowsFrameMs: { median: boot[Math.floor(boot.length / 2)], p95: boot[Math.floor(boot.length * 0.95)], max: boot[boot.length - 1] },
    results: run.map((r) => ({ cell: S.cellLabel(r.cell), problems: S.cellProblems(r.cell, r.res), measure: r.res && r.res.measure, boot: r.res && r.res.log.boot })),
  });
});

test("[V4-BR-PAGES] every page, dialog and degraded state passes the same geometry at narrow / wide-English-DPR1 / largest-font widths; dialogs are really open; each degraded state says the truth in its status bar and banner; the closed module fetches nothing", { skip: S.skipReason, timeout: 300000 }, async () => {
  const s = await session();
  const run = await S.runMatrix(s, S.pageCells());
  S.assertCells(run, "页面/状态扫描");
  const at = (pg, width) => {
    const r = run.find((x) => x.cell.page === pg && x.cell.width === width);
    assert.ok(r && r.res && !r.res.error, "没有跑到这一格：" + pg + "@" + width);
    return r.res;
  };
  // 浮层确实开着（几何合格不能是因为浮层没开）
  assert.ok(at("search", 360).overlay.indexOf("search-input") >= 0, "搜索浮层开着：" + at("search", 360).overlay.join(","));
  assert.ok(at("menu", 360).overlay.some((k) => k.indexOf("menu:") === 0), "列表菜单开着：" + at("menu", 360).overlay.join(","));
  assert.ok(at("alertForm", 360).overlay.indexOf("alert-submit") >= 0, "新建预警表单开着：" + at("alertForm", 360).overlay.join(","));
  // 窄栏：进详情后列表不可见（行还在 DOM 里，只是收起）、带返回键；宽栏：详情与列表并存、没有返回键
  const visibleRows = (r) => r.measure.counts.rows;
  assert.equal(at("detail", 360).back, true, "窄栏详情带返回键");
  assert.equal(visibleRows(at("detail", 360)), 0, "窄栏详情收起列表");
  assert.equal(visibleRows(at("market", 360)), 22, "对照：窄栏列表态 22 行可见");
  assert.equal(at("detail", 1440).back, false, "宽栏详情没有返回键");
  assert.equal(visibleRows(at("detail", 1440)), 22, "宽栏详情与列表并存");
  assert.equal(at("detail", 1440).measure.layout, "wide", "1440 是三栏");
  assert.ok(at("detail", 1440).measure.rows.n === 22, "宽栏量到了 22 行");
  // 各图表页的标志物：日K/详情/宏观至少一张主图，曲线页一张图且没有资产行，热力图没有迷你图
  const charts = (r) => r.measure.canvases.filter((c) => c.cls !== "spark").length;
  assert.ok(charts(at("candles", 1440)) >= 1, "日K 有主图");
  assert.ok(charts(at("detail", 1440)) >= 1, "分时详情有主图");
  assert.ok(charts(at("macro", 1440)) >= 1, "宏观详情有主图");
  assert.equal(charts(at("curve", 1440)), 1, "曲线页一张图");
  assert.equal(at("curve", 1440).measure.rows.n, 0, "曲线页没有资产行");
  assert.equal(at("heat", 1440).measure.canvases.length, 0, "热力图没有迷你图");
  assert.equal(at("macro", 1440).measure.rows.n, 3, "宏观类目 3 行");
  // 四态说实话（状态条 / 横幅）
  const state = (mode, width) => {
    const r = run.find((x) => x.cell.mode === mode && x.cell.width === width);
    assert.ok(r && r.res && !r.res.error, "没有跑到这一格：" + mode + "@" + width);
    return r.res;
  };
  const off = state("offline", 960);
  assert.ok(off.log.status.includes("离线 · 保留最后有效数据"), "离线：状态条 " + off.log.status);
  assert.ok(off.log.banner.includes("预警暂停"), "离线：横幅 " + off.log.banner);
  const nosrc = state("nosource", 960);
  assert.ok(nosrc.log.status.includes("无可用数据源"), "无源：状态条 " + nosrc.log.status);
  assert.ok(!nosrc.log.banner.includes("离线"), "无源：不谎称离线（设计稿此态不出横幅，由状态条说）：" + nosrc.log.banner);
  const fell = state("fallback", 960);
  assert.ok(fell.log.banner.includes("已切换备用来源"), "回退：横幅 " + fell.log.banner);
  assert.ok(!fell.log.status.includes("状态未知"), "回退态不说状态未知：" + fell.log.status);
  // 关闭态：整屏关闭说明、没有资产行；关闭之后 1.3 秒内不再有任何数据取数
  for (const width of [960, 360]) {
    const closed = state("off", width);
    assert.equal(visibleRows(closed), 0, "关闭态没有资产行 @" + width);
    const last = closed.log.callList.lastIndexOf("market_snapshot:market");
    const after = closed.log.callList.slice(last + 1).filter((c) => c.startsWith("market_snapshot:"));
    assert.deepEqual(after, [], "关闭后还在取数 @" + width + "：" + after.join(","));
  }
  // 量尺自证（列表专属的六条）：列头压首行、列头塌高、列表头溢出栏宽、图标落单、列表头不换行、工具组不靠右——注入后必须报出来
  for (const [defect, cell, want] of [
    ["thead", { width: 960, height: 900, font: 20, theme: "dark", locale: "zh-CN", page: "market", dpr: 2 }, /column header overlaps/],
    ["flatTools", { width: 960, height: 900, font: 20, theme: "dark", locale: "en-US", page: "market", dpr: 2 }, /icons split over 2 rows/],
    ["toolsLoose", { width: 960, height: 900, font: 14, theme: "dark", locale: "zh-CN", page: "market", dpr: 2 }, /list-head tools: tools right/],
    ["headNoWrap", { width: 360, height: 800, font: 20, theme: "dark", locale: "en-US", page: "watchManage", dpr: 2 }, /list-head content spills/],
    ["theadShort", { width: 960, height: 900, font: 12, theme: "dark", locale: "zh-CN", page: "market", dpr: 2 }, /column header shorter than 30px/],
    ["headSpill", { width: 360, height: 800, font: 20, theme: "dark", locale: "en-US", page: "watchManage", dpr: 2 }, /list-head content spills/],
  ]) {
    const res = (await S.runMatrix(s, [Object.assign({}, cell, { defect })]))[0].res;
    const problems = S.cellProblems(cell, res);
    assert.ok(problems.some((x) => want.test(x)), "量尺没抓到故意注入的缺陷 " + defect + "：" + problems.join("; "));
  }
  if (S.EVIDENCE) {   // 证据模式：27 张设计目标位各出一张同视口截图（DPR 2 与 DPR 1 各一套）
    for (const dpr of [2, 1]) {
      const targets = await S.runMatrix(s, S.targetCells(dpr));
      S.assertCells(targets, "设计目标位 DPR" + dpr);
    }
  }
  S.writeEvidence("pages-report.json", {
    schema: "raxbox.market.view-geometry/1", cells: run.length,
    results: run.map((r) => ({ cell: S.cellLabel(r.cell), problems: S.cellProblems(r.cell, r.res), overlay: r.res && r.res.overlay,
      status: r.res && r.res.log.status, banner: r.res && r.res.log.banner, measure: r.res && r.res.measure })),
  });
});

/* 改尺寸：位图只在落笔那一刻按盒子与像素比定尺寸，之后不会自己变；布局档没换时页面不重渲，旧位图会被 CSS 拉伸
   （横向压扁／发虚）。这里先真点进行情详情、切到日K，再改设备度量（视口 CSS 尺寸 × 像素比）逐步回放。
   设备度量模拟器只改像素比时 ResizeObserver 与分辨率媒体查询都不会自己报（真机上换屏幕、页面缩放会报），
   所以「像素比变了、盒子没动」那两步连着改一点视口宽度来触发浏览器上报，并把 body 钉成当前宽度——
   盒子一个都没动、ResizeObserver 不报（逐步核对上报次数），能让它合格的只有「分辨率媒体查询 → 重适配」这一条路。 */
// 单次 ResizeObserver 回调的耗时上限：同档内只是重画主图（个位数毫秒），换档那次是整页重渲（冷启动到首批行上帧 P95 也在这个量级）。
// 无 GPU 的隔离 Chrome 取 80ms：远低于长任务线（50ms 是长任务的定义线，这里只拦「卡成一下没反应」级的回归）
const RO_CALLBACK_MS_MAX = 80;
test("[V4-BR-RESIZE] a view that changes size inside one layout bucket, or moves to another pixel ratio, re-fits every drawn canvas (backing store = CSS size × DPR) without rebuilding the page and leaves no footprint", { skip: S.skipReason, timeout: 120000 }, async (t) => {
  const s = await session();
  const b = s.b;
  // 数 ResizeObserver 的每次上报并计时（视图只建一个，盯 body）：回调里就是「换档重渲＋画布重适配」的全部代价
  const counter = await b.call("Page.addScriptToEvaluateOnNewDocument", { source: "window.__roDelivered = 0; window.__roMsMax = 0; window.__roMsTotal = 0; (function () { var RO = window.ResizeObserver; window.ResizeObserver = function (cb) { return new RO(function () { var t0 = performance.now(); window.__roDelivered++; cb.apply(null, arguments); var dt = performance.now() - t0; window.__roMsTotal += dt; if (dt > window.__roMsMax) window.__roMsMax = dt; }); }; })();" });
  await s.openView({ width: 1280, height: 850, dpr: 1 });
  await S.click(b, '#mktContent [data-pkey="row:commodity:spot:XAUUSD"]', "行");
  await S.click(b, '#mktContent [data-pkey="period:1d"]', "日K");
  await S.settle(b);
  const layout = () => S.ev(b, 'document.documentElement.getAttribute("data-layout")');
  const ro = () => S.ev(b, "window.__roDelivered");
  // 合格＝每张画布位图＝CSS 尺寸×像素比（封顶 2），差不超过 1 个设备像素（布局宽可以带小数）
  const FIT = '(function () { var d = Math.min(window.devicePixelRatio, 2), cs = document.querySelectorAll("#mktContent canvas"), n = 0; for (var i = 0; i < cs.length; i++) { var e = cs[i], r = e.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0 || Math.abs(e.width - r.width * d) > 1 || Math.abs(e.height - r.height * d) > 1) return false; n++; } return n > 0; })()';
  const misfit = () => S.ev(b, '(function () { var d = Math.min(window.devicePixelRatio, 2), out = []; var cs = document.querySelectorAll("#mktContent canvas"); for (var i = 0; i < cs.length; i++) { var e = cs[i], r = e.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0 || Math.abs(e.width - r.width * d) > 1 || Math.abs(e.height - r.height * d) > 1) out.push(e.className + " " + Math.round(r.width * 10) / 10 + "×" + Math.round(r.height * 10) / 10 + " → " + e.width + "×" + e.height + " @" + window.devicePixelRatio); } return out; })()');
  const mainBox = () => S.ev(b, '(function () { var e = document.querySelector("#mktContent canvas.chart"), r = e.getBoundingClientRect(); return { css: Math.round(r.width * 100) / 100 + "×" + Math.round(r.height * 100) / 100, backing: e.width + "×" + e.height }; })()');
  const mainSide = (side) => S.ev(b, 'Math.round(document.querySelector("#mktContent canvas.chart").getBoundingClientRect().' + side + ')');
  const marked = () => S.ev(b, '(function () { var e = document.querySelector("#mktContent canvas.chart"); return !!e && e.__resizeProbe === 1; })()');
  const steps = [];
  const record = async (step) => steps.push(Object.assign({ step, viewport: await S.ev(b, 'window.innerWidth + "×" + window.innerHeight'), dpr: await S.ev(b, "window.devicePixelRatio"),
    layout: await layout(), resizeObserverDeliveries: await ro(), resizeObserverCallbackMs: { maxSoFar: await S.ev(b, "window.__roMsMax"), totalSoFar: await S.ev(b, "window.__roMsTotal") } }, await mainBox()));
  // 有界轮询到「盒子确实变了」且「位图跟上了」为止：只等后者的话，新布局还没应用时会拿着旧尺寸的合格结果空过
  const until = (what, moved) => b.waitFor("(function () { return (" + moved + ") && " + FIT + "; })()", what, 60);
  const movedSide = (side, limit) => '(function () { var e = document.querySelector("#mktContent canvas.chart"); return !!e && e.getBoundingClientRect().' + side + ' < ' + limit + '; })()';
  // 等 ResizeObserver 的上报停下来（连着改尺寸之后、改样式之后，最后几次上报可能还在排队）：有界轮询到连 6 次计数不变
  async function roQuiet() {
    let last = -1, same = 0;
    for (let i = 0; i < 80 && same < 6; i++) {
      const n = await ro();
      same = n === last ? same + 1 : 0;
      last = n;
      if (same < 6) await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(same >= 6, "ResizeObserver 的上报 4 秒内停不下来（最后一次计数 " + last + "）");
  }
  try {
    assert.equal(await layout(), "mid", "1280 宽是两栏");
    assert.ok(await S.ev(b, 'document.querySelectorAll("#mktContent canvas").length') > 10, "前提：迷你图与主图都画了");
    assert.deepEqual(await misfit(), [], "前提：初始位图＝CSS 尺寸×DPR");
    await S.ev(b, '(document.querySelector("#mktContent canvas.chart").__resizeProbe = 1, true)');   // 给主图做记号：同档各步都还是它
    await record("载入 1280×850 DPR 1");
    const width0 = await mainSide("width"), height0 = await mainSide("height");

    // 1. 同一布局档内变窄（拖侧栏）：主图的盒子跟着变、位图重建；页面没重建（画布还是同一个节点）
    await s.metrics(1100, 850, 1);
    await until("同一布局档内变窄：主图位图没有按新盒子重建（被 CSS 横向拉伸）", movedSide("width", width0 - 50));
    assert.equal(await layout(), "mid", "仍在同一布局档");
    assert.ok(await marked(), "画布还是原来那一个（档没换，不整页重渲）");
    await record("同档变窄 1100×850");

    // 2. 只变高度（拖窗口高度）
    await s.metrics(1100, 700, 1);
    await until("只变高度：主图位图没有按新盒子重建", movedSide("height", height0 - 20));
    assert.ok(await marked(), "画布还是原来那一个");
    await record("只变高度 1100×700");

    // 2b. 连续拖动（同一布局档内连着改 12 次宽高，中间不等）：收尾后同样全部合格，页面仍没重建
    for (let i = 0; i < 12; i++) await s.metrics(1092 + (i % 4) * 16, 700 + (i % 3) * 10, 1);
    await b.waitFor(FIT, "连续拖动之后画布位图不合格", 60);
    assert.ok(await marked(), "连续拖动：画布还是原来那一个");
    await record("连续拖动 12 次（1092–1140 × 700–720）");
    await roQuiet();
    // 3. 换屏幕／缩放：像素比变了、盒子一个都没动（定宽面板）。把 body 钉成当前宽度，再连着改一点视口宽度触发浏览器上报
    const bodyWidth = await S.ev(b, "document.body.getBoundingClientRect().width");
    const vpW = await S.ev(b, "window.innerWidth"), vpH = await S.ev(b, "window.innerHeight");   // 视口高度保持不变：body 的高度跟着视口走，变了就是真的动了盒子
    await S.ev(b, '(function () { var st = document.createElement("style"); st.id = "resize-pin"; st.textContent = ' + S.q("body { width: " + bodyWidth + "px !important; max-width: " + bodyWidth + "px !important; }") + '; document.head.appendChild(st); return true; })()');
    await roQuiet();   // 钉宽度本身要是动了盒子，它的上报要先落定
    for (const [dpr, what] of [[2, "换到 2 倍屏"], [1, "换回 1 倍屏"]]) {
      const width = vpW + 10 + (dpr === 2 ? 0 : 1);   // 每次都动一点视口宽度（比钉住的 body 宽），高度不动
      const deliveries = await ro(), box = await mainBox();
      await s.metrics(width, vpH, dpr);
      await b.waitFor("(window.devicePixelRatio === " + dpr + ") && " + FIT, what + "：盒子没动、像素比变了，画布位图没有重建（" + (dpr > 1 ? "发虚" : "位图白白大一倍") + "）", 60);
      assert.equal(await ro(), deliveries, what + "：前提——ResizeObserver 这一步没有上报");
      assert.ok(await marked(), what + "：画布还是原来那一个（不重建页面）");
      const after = await mainBox();
      assert.equal(after.css, box.css, what + "：盒子的 CSS 尺寸没变");
      assert.notEqual(after.backing, box.backing, what + "：位图按新像素比重建了");
      await record(what + " " + width + "×700 DPR " + dpr + "（盒子没动）");
    }
    await S.ev(b, '(function () { var st = document.getElementById("resize-pin"); if (st) st.remove(); return true; })()');

    // 4. 换布局档（参照）：整页重渲，新画布同样合格
    await s.metrics(1500, 900, 2);
    await b.waitFor('document.documentElement.getAttribute("data-layout") === "wide" && ' + FIT, "换布局档后画布位图不合格", 60);
    assert.equal(await marked(), false, "换档：整页重渲，画布是新节点");
    await record("换档 1500×900 DPR 2");
    assert.deepEqual(await misfit(), [], "全程收尾：位图＝CSS 尺寸×DPR");
    S.assertClean(await S.footprint(b), "改尺寸与换像素比");
    // 代价：单次 ResizeObserver 回调（含换档那次整页重渲＋全部画布重画）不许拖成长任务
    const roMax = await S.ev(b, "window.__roMsMax");
    t.diagnostic("ResizeObserver 回调耗时（毫秒，隔离 Chrome 无 GPU）：" + (await ro()) + " 次，单次最大 " + roMax + "、合计 " + (await S.ev(b, "window.__roMsTotal")));
    assert.ok(roMax < RO_CALLBACK_MS_MAX, "单次 ResizeObserver 回调 " + roMax + "ms 超过 " + RO_CALLBACK_MS_MAX + "ms（拖侧栏时会卡顿）");
  } finally {
    S.writeEvidence("resize-report.json", { schema: "raxbox.market.view-resize/1", browser: "isolated Chromium, one top-level page, viewport emulated (tests/helpers/pill-theme-fixture.cjs)", steps });
    await b.call("Page.removeScriptToEvaluateOnNewDocument", { identifier: counter.identifier });
  }
});
