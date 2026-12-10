/* tests/extension-view-market-input.test.cjs
 *
 * 市场行情中心 V4 视图的真实鼠标/键盘回放——工作包 design/DESIGN.md「真实鼠标/键盘操作（隔离），不可仅 DOM stub」
 * 与 visual-contract.json 的 required_interaction 八项。VM 夹具里都是 element.click()／直接派发键盘事件，量不出
 * 「这个点上最上层的是谁」「焦点环画没画」「列表滚动位置还在不在」；这里把视图 HTML 原样开进隔离 Chrome（零联网），
 * 一律用 CDP Input.* 发真鼠标（移动/按下/松开/滚轮）和真按键：
 *   [V4-BR-INPUT-TWO-COLUMN] 960 宽两栏：Tab 焦点环、列表上下键、Ctrl+K 搜索与 Escape（关掉后焦点还给入口）、真点行看详情、
 *                            周期与指标、资产快切、类目芯片与收益率曲线、列表菜单、自选分组与排序、日历日期与筛选、
 *                            资讯收藏与加载更多、预警新建/暂停/删除、设置开关——全程零报错、零持久化、零外联
 *   [V4-BR-INPUT-NARROW]     360 宽窄栏：上下键只移焦点、Enter 才进详情；真点行进详情、真点返回——列表滚动位置与
 *                            筛选都还在；选中的类目芯片完整露出来
 *   [V4-BR-CONTEXT]          宿主上下文通道：换主题 / 换宿主字号 / 运行时换语言后整页跟上且焦点不丢（宿主界面语言由
 *                            Renderer 运行时报告，挂载随 env.onDidChange 一起换）；prefers-reduced-motion 下没有过渡动画；
 *                            行情关闭后零取数
 * click() 自证「这个点上最上层的就是目标」——被浮层或别的元素挡住算失败。没有 Chromium 时整文件跳过。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("./helpers/market-browser-session.cjs");
const page = require("./helpers/market-view-page.cjs");
const session = S.registerCleanup(test, { focus: true });   // 真按键要焦点仿真：无头 Chrome 里真按 Escape 会把页面藏起来

const A = "commodity:spot:XAUUSD", AG = "commodity:spot:XAGUSD", JPY = "fx:USD:JPY", SSE = "index:SSE:000001", BTC = "crypto:spot:BTCUSD";
const key = (k) => '[data-pkey="' + k + '"]';
const inContent = (k) => "#mktContent " + key(k);
const row = (id) => inContent("row:" + id);
const isSel = (b, k) => S.ev(b, "!!document.querySelector(" + S.q(inContent(k) + ".sel") + ")");
const focused = (b) => S.focusInfo(b);
const visibleRows = (b) => S.ev(b, 'Array.prototype.filter.call(document.querySelectorAll("#mktContent .rows .asset-row"), function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).length');
const rowIds = (b) => S.ev(b, 'Array.prototype.map.call(document.querySelectorAll("#mktContent .rows .asset-row"), function (e) { return e.getAttribute("data-instrument-id"); })');
const count = (b, sel) => S.ev(b, "document.querySelectorAll(" + S.q(sel) + ").length");
const backVisible = (b) => S.ev(b, "!!window.__mkt.rect(" + S.q('#mktContent [data-tool="back"]') + ")");
/* 资产列表真正的滚动容器：两栏/三栏是 .list-pane，窄栏是 .shell（整栏 display:block 自己滚）——不写死，问页面 */
const scroller = (b) => S.ev(b, '(function () { var cands = ["#mktContent .list-pane", "#mktContent .shell"]; for (var i = 0; i < cands.length; i++) { var e = document.querySelector(cands[i]); if (e && e.scrollHeight > e.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) return cands[i]; } return ""; })()');
/* 等一个数值连着两次读到一样（滚动等异步动作收尾）；只收字符串进失败信息 */
async function waitStable(b, expr, what) {
  await b.waitFor("(function () { var v = " + expr + "; var same = v === window.__mktPrev; window.__mktPrev = v; return same; })()", what, 800);
}

test("[V4-BR-INPUT-TWO-COLUMN] two-column layout, real mouse and keyboard: Tab focus ring, list arrow keys, Ctrl+K search with Escape, row click to detail, period and indicator, fast switching, category chip and yield curve, watch group and ordering, calendar date and filter, news bookmark and load-more, alert create/pause/delete, settings switch — no footprint", { skip: S.skipReason, timeout: 240000 }, async () => {
  const s = await session();
  await s.openView({ width: 960, height: 900 });
  const b = s.b;
  assert.equal(await S.ev(b, 'document.documentElement.getAttribute("data-layout")'), "mid", "960 宽是两栏");
  assert.equal(await S.rowCount(b), 22, "全部类目 22 行");

  // 1. 键盘焦点环（视觉契约 required_geometry「visible focus ring」）：真按 Tab，落点可见、画得出焦点环
  await S.press(b, "Tab");
  const f1 = await focused(b);
  assert.ok(f1.focused && f1.ring && f1.inView, "Tab 落到可见控件且焦点环画得出来：" + JSON.stringify(f1));
  await S.press(b, "Tab");
  const f2 = await focused(b);
  assert.ok(f2.focused && f2.key !== f1.key && f2.ring && f2.inView, "再按 Tab 走到下一个控件：" + JSON.stringify(f2));

  // 2. 列表上下键：焦点与选择一起下移、详情跟着换；重渲后焦点经 data-pkey 回到同一行
  assert.ok(await S.ev(b, "window.__mkt.focus(" + S.q(row(A)) + ")"), "行可以聚焦");
  await S.press(b, "ArrowDown");
  await S.settle(b);
  assert.equal((await focused(b)).key, "row:" + AG, "↓ 把焦点移到下一行");
  assert.equal(await S.title(b), "现货白银", "详情跟着换到下一行");
  await S.press(b, "ArrowUp");
  await S.settle(b);
  assert.equal((await focused(b)).key, "row:" + A, "↑ 把焦点移回上一行");
  assert.equal(await S.title(b), "现货黄金", "详情跟着换回来");

  // 3. 搜索：Ctrl+K 真按键打开、输入出结果、Escape 真按键关闭
  await S.press(b, "k", ["ctrl"]);
  await b.waitFor("window.__mkt.has(" + S.q('[data-pkey="search-input"]') + ")", "Ctrl+K 没打开搜索", 300);
  assert.equal((await focused(b)).key, "search-input", "搜索框拿到焦点");
  await S.type(b, "bit");
  await b.waitFor('document.querySelectorAll("#mktOverlay .dialog .results [data-pkey]").length > 0', "搜索没出结果", 400);
  const found = await S.text(b, "#mktOverlay .dialog .results");
  assert.ok(found.includes("比特币"), "结果里有比特币：" + found.slice(0, 80));
  await S.press(b, "Escape");
  await b.waitFor("!window.__mkt.has(" + S.q('[data-pkey="search-input"]') + ")", "Escape 没关搜索", 300);
  assert.equal(await S.ev(b, "document.visibilityState"), "visible", "Escape 之后页面仍然可见");
  assert.equal((await focused(b)).key, "row:" + A, "Escape 关搜索后焦点回到打开前所在的行（不掉回页面开头）");

  // 4. 真点行 → 详情换资产
  await S.click(b, row(JPY), "行 美元/日元");
  assert.equal(await S.title(b), "美元/日元", "真点行后详情是它");

  // 5. 周期 / 指标
  await S.click(b, inContent("period:1d"), "日K");
  assert.ok(await S.has(b, "#mktContent canvas.chart"), "日K 画出主图");
  assert.ok(await isSel(b, "period:1d"), "日K 选中");
  await S.click(b, inContent("ind:boll"), "指标 BOLL");
  assert.ok(await isSel(b, "ind:boll"), "BOLL 选中");
  assert.ok((await S.text(b, "#mktContent .chart-legend")).includes("BOLL"), "图例写出 BOLL");

  // 6. 资产快切：连点两行，详情停在后者；来一次数据推送，选择不变
  await S.click(b, row(SSE), "行 上证指数");
  assert.equal(await S.title(b), "上证指数", "快切到上证指数");
  await S.click(b, row(BTC), "行 比特币");
  assert.equal(await S.title(b), "比特币", "快切到比特币");
  await S.notifySettle(b);
  assert.equal(await S.title(b), "比特币", "数据推送后选择不变");

  // 7. 类目芯片 → 收益率曲线 → 返回；Escape 也关曲线
  await S.click(b, inContent("chip:market:macro"), "类目 宏观");
  assert.equal(await S.rowCount(b), 3, "宏观类目 3 行");
  await S.click(b, '#mktContent [data-tool="curve"]', "收益率曲线入口");
  await b.waitFor("window.__mkt.has(" + S.q(key("curve-back")) + ")", "没进收益率曲线", 400);
  assert.ok(await count(b, "#mktContent canvas.chart") >= 1, "曲线画出来了");
  await S.click(b, key("curve-back"), "曲线返回");
  await b.waitFor("document.querySelectorAll(" + S.q("#mktContent .rows .asset-row") + ").length === 3", "返回后没回到列表", 400);
  await S.click(b, '#mktContent [data-tool="curve"]', "收益率曲线入口");
  await b.waitFor("window.__mkt.has(" + S.q(key("curve-back")) + ")", "没进收益率曲线", 400);
  await S.press(b, "Escape");
  await b.waitFor("document.querySelectorAll(" + S.q("#mktContent .rows .asset-row") + ").length === 3", "Escape 没关曲线", 400);
  // 列表菜单：真点「更多」打开、Escape 关——焦点回到「更多」
  await S.click(b, '#mktContent [data-tool="listmenu"]', "更多");
  assert.ok((await S.overlayKeys(b)).some((k) => k.indexOf("menu:") === 0), "菜单开着");
  await S.press(b, "Escape");
  await S.settle(b);
  assert.equal((await focused(b)).key, "tool:listmenu", "Escape 关菜单后焦点回到「更多」");

  // 8. 自选：分组芯片、管理态上移/下移
  await S.nav(b, "watch");
  assert.equal(await S.rowCount(b), 8, "自选 8 行");
  await S.click(b, inContent("chip:watch:metals"), "分组 贵金属");
  assert.equal(await S.rowCount(b), 1, "贵金属分组 1 行");
  await S.click(b, inContent("chip:watch:all"), "分组 全部");
  assert.equal(await S.rowCount(b), 8, "回到全部分组");
  await S.click(b, '#mktContent [data-tool="listmenu"]', "更多");
  await b.waitFor("window.__mkt.has(" + S.q('#mktOverlay [data-pkey="menu:管理"]') + ")", "菜单里没有「管理」：" + (await S.overlayKeys(b)).join(","), 300);
  await S.click(b, '#mktOverlay [data-pkey="menu:管理"]', "菜单 管理");
  assert.equal((await focused(b)).key, "tool:listmenu", "点了菜单项之后焦点回到「更多」");
  const before = await rowIds(b);
  assert.ok(await S.has(b, '[data-pkey="row-down:' + before[0] + '"]'), "管理态出现下移按钮");
  await S.click(b, '[data-pkey="row-down:' + before[0] + '"]', "下移第一行");
  const moves = await S.actionInputs(b, "watch.reorder");
  assert.equal(moves.length, 1, "下移发出一次 watch.reorder");
  assert.equal(moves[0].order[0], before[1], "排序结果：第二行排到最前：" + JSON.stringify(moves[0].order));
  assert.equal(moves[0].order[1], before[0], "排序结果：原第一行排第二");

  // 9. 日历：地区筛选、周历点某一天
  await S.nav(b, "calendar");
  const evSel = "#mktContent [data-event-id]";
  const all = await count(b, evSel);
  assert.ok(all >= 5, "日历有事件：" + all);
  await S.click(b, inContent("cal-country:US"), "地区 美国");
  const us = await count(b, evSel);
  assert.ok(us >= 2 && us < all, "美国地区筛出一部分：" + us + "/" + all);
  await S.click(b, inContent("cal-country:all"), "地区 全部");
  assert.equal(await count(b, evSel), all, "取消地区筛选回到全部");
  const day = await S.ev(b, '(function () { var bs = document.querySelectorAll("#mktContent [data-cal-day]"); for (var i = 0; i < bs.length; i++) { var n = parseInt(bs[i].getAttribute("data-cal-day"), 10); if (n > 0) return bs[i].getAttribute("data-pkey"); } return ""; })()');
  assert.ok(day, "周历里有带事件的日子");
  await S.click(b, "#mktContent " + key(day), "周历某一天");
  const onDay = await count(b, evSel);
  assert.ok(onDay >= 1 && onDay < all, "点某一天只留那天的：" + onDay + "/" + all);
  assert.ok(await isSel(b, day), "那天选中");
  await S.click(b, "#mktContent " + key(day), "周历某一天（再点取消）");
  assert.equal(await count(b, evSel), all, "再点一次回到全部");

  // 10. 资讯：收藏、加载更多
  await S.nav(b, "news");
  const newsSel = "#mktContent [data-news-id]";
  const n0 = await count(b, newsSel);
  assert.ok(n0 >= 2, "资讯有内容：" + n0);
  await S.click(b, '#mktContent [data-tool="bookmark"]', "收藏");
  const marks = await S.actionInputs(b, "news.bookmark");
  assert.equal(marks.length, 1, "收藏发出一次 news.bookmark");
  assert.equal(marks[0].on, true, "收藏是打开");
  assert.ok(await count(b, '#mktContent [data-tool="bookmark"].sel') === 1, "收藏后那一行按钮亮起");
  await S.click(b, inContent("news-more"), "加载更多");
  await b.waitFor("document.querySelectorAll(" + S.q(newsSel) + ").length > " + n0, "加载更多没出新内容", 400);
  assert.ok(await count(b, newsSel) > n0, "加载更多后条数变多");

  // 11. 预警：暂停、删除、新建
  await S.nav(b, "alerts");
  const rule = await S.ev(b, '(document.querySelector("#mktContent [data-rule-id]") || {}).getAttribute ? document.querySelector("#mktContent [data-rule-id]").getAttribute("data-rule-id") : ""');
  assert.ok(rule, "有预警规则");
  await S.click(b, inContent("alert-toggle:" + rule), "暂停预警");
  const toggles = await S.actionInputs(b, "alert.toggle");
  assert.equal(toggles.length, 1, "暂停发出一次 alert.toggle");
  assert.equal(toggles[0].ruleId, rule, "暂停的是这一条");
  await S.click(b, inContent("alert-delete:" + rule), "删除预警");
  const dels = await S.actionInputs(b, "alert.delete");
  assert.equal(dels.length, 1, "删除发出一次 alert.delete");
  await S.click(b, inContent("alert-new"), "新建预警");
  await b.waitFor("window.__mkt.has(" + S.q(key("alert-submit")) + ")", "新建预警表单没开", 300);
  assert.ok(await S.ev(b, "window.__mkt.focus(" + S.q(key("alert-threshold")) + ")"), "阈值框可以聚焦");
  assert.ok(/2391\.5/.test(await S.ev(b, "document.querySelector(" + S.q(key("alert-threshold")) + ").value")), "前提：阈值框预填了现价（用户照着改）");
  await S.press(b, "a", [process.platform === "darwin" ? "meta" : "ctrl"], ["selectAll"]);   // 全选预填值再输入（macOS 是 ⌘A，其余是 Ctrl+A）
  await S.type(b, "2500");
  await S.settle(b);
  assert.equal(await S.ev(b, "document.querySelector(" + S.q(key("alert-threshold")) + ").value"), "2500", "输入替换了预填值");
  const canSubmit = await S.ev(b, "!document.querySelector(" + S.q(key("alert-submit")) + ").disabled");
  assert.ok(canSubmit, "必填项补齐后提交可用");
  await S.click(b, key("alert-submit"), "创建预警");
  const creates = await S.actionInputs(b, "alert.create");
  assert.equal(creates.length, 1, "创建发出一次 alert.create");
  assert.equal(creates[0].threshold, 2500, "阈值照填的送出去：" + JSON.stringify(creates[0]));
  await b.waitFor("!window.__mkt.has(" + S.q(key("alert-submit")) + ")", "创建成功后表单没关", 400);
  assert.equal((await focused(b)).key, "alert-new", "表单关闭后焦点回到「新建预警」");

  // 12. 设置：真点总开关
  await S.click(b, '#mktToolbar [data-tool="settings"]', "设置");
  await S.click(b, inContent("set-enabled"), "启用行情开关");
  const sets = await S.actionInputs(b, "settings.update");
  assert.equal(sets.length, 1, "开关发出一次 settings.update");
  assert.deepEqual(sets[0].values, { market_enabled: false }, "关掉行情：" + JSON.stringify(sets[0]));

  // 全程零足迹
  S.assertClean(await S.footprint(b), "两栏回放");
});

test("[V4-BR-INPUT-NARROW] narrow layout, real mouse and keyboard: arrow keys only move focus and Enter opens the detail; a real click opens the detail and the back button restores the list with its scroll position and filter; the selected chip is fully visible", { skip: S.skipReason, timeout: 180000 }, async () => {
  const s = await session();
  await s.openView({ width: 360, height: 800 });
  const b = s.b;
  assert.equal(await S.ev(b, 'document.documentElement.getAttribute("data-layout")'), "narrow", "360 宽是单栏窄布局");
  assert.equal(await visibleRows(b), 22, "窄栏列表 22 行可见");
  assert.equal(await backVisible(b), false, "列表态没有返回键");

  // 上下键只移焦点：不进详情
  assert.ok(await S.ev(b, "window.__mkt.focus(" + S.q(row(A)) + ")"), "行可以聚焦");
  await S.press(b, "ArrowDown");
  await S.settle(b);
  assert.equal((await focused(b)).key, "row:" + AG, "↓ 只把焦点移到下一行");
  assert.equal(await visibleRows(b), 22, "↓ 之后还在列表");
  assert.equal(await backVisible(b), false, "↓ 不进详情");
  // Enter：行是原生按钮，Enter 触发 click → 窄栏选中即进详情
  await S.press(b, "Enter");
  await b.waitFor("!!window.__mkt.rect(" + S.q('#mktContent [data-tool="back"]') + ")", "Enter 没进详情", 400);
  assert.equal(await S.title(b), "现货白银", "详情是按 Enter 时聚焦的那一行");
  assert.equal(await visibleRows(b), 0, "窄栏详情收起列表");
  await S.click(b, '#mktContent [data-tool="back"]', "返回");
  await b.waitFor("Array.prototype.filter.call(document.querySelectorAll(" + S.q("#mktContent .rows .asset-row") + "), function (e) { return e.getBoundingClientRect().height > 0; }).length === 22", "返回后列表没回来", 400);
  assert.equal(await backVisible(b), false, "回到列表后返回键收起");

  // 滚列表 → 真点行进详情 → 真点返回：滚动位置还在
  const rowsSel = await scroller(b);
  assert.ok(rowsSel, "窄栏列表有滚动容器（22 行放不下）");
  await S.wheel(b, rowsSel, 240);
  await b.waitFor("window.__mkt.scrollTop(" + S.q(rowsSel) + ") > 20", "滚轮没滚动列表", 400);
  await waitStable(b, "window.__mkt.scrollTop(" + S.q(rowsSel) + ")", "列表滚动没停下来");
  const scrolled = await S.ev(b, "window.__mkt.scrollTop(" + S.q(rowsSel) + ")");
  assert.ok(scrolled > 20, "滚轮真的滚了：" + scrolled);
  const target = await S.ev(b, '(function () { var r = document.querySelector("#mktContent .rows").getBoundingClientRect(); var e = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 200)); var row = e && e.closest ? e.closest("[data-asset-select]") : null; return row ? row.getAttribute("data-asset-select") : ""; })()');
  assert.ok(target, "列表中部有一行");
  await S.click(b, '#mktContent [data-asset-select="' + target + '"]', "滚到的那一行");
  await b.waitFor("!!window.__mkt.rect(" + S.q('#mktContent [data-tool="back"]') + ")", "真点行没进详情", 400);
  await S.click(b, '#mktContent [data-tool="back"]', "返回");
  await b.waitFor("Array.prototype.filter.call(document.querySelectorAll(" + S.q("#mktContent .rows .asset-row") + "), function (e) { return e.getBoundingClientRect().height > 0; }).length === 22", "返回后列表没回来", 400);
  const after = await S.ev(b, "window.__mkt.scrollTop(" + S.q(rowsSel) + ")");
  assert.ok(Math.abs(after - scrolled) <= 2, "返回后列表滚动位置还在：走前 " + scrolled + "、回来 " + after);

  // 筛选还在：先切类目（行少、不用滚），进详情再返回，类目芯片仍是它
  await S.click(b, inContent("chip:market:index"), "类目 指数");
  assert.equal(await visibleRows(b), 5, "指数类目 5 行");
  await S.click(b, row(SSE), "行 上证指数");
  await b.waitFor("!!window.__mkt.rect(" + S.q('#mktContent [data-tool="back"]') + ")", "真点行没进详情", 400);
  assert.equal(await S.title(b), "上证指数", "详情是上证指数");
  await S.click(b, '#mktContent [data-tool="back"]', "返回");
  await b.waitFor("Array.prototype.filter.call(document.querySelectorAll(" + S.q("#mktContent .rows .asset-row") + "), function (e) { return e.getBoundingClientRect().height > 0; }).length === 5", "返回后没回到指数类目", 400);
  assert.ok(await isSel(b, "chip:market:index"), "返回后类目筛选还在");

  // 选中的类目芯片完整露出来（芯片行放不下时会横向滚动）
  const geo = await S.ev(b, '(function () { var c = document.querySelector("#mktContent .chips"), s = c.querySelector(".sel"); var cr = c.getBoundingClientRect(), sr = s.getBoundingClientRect(); return { right: sr.right - cr.right, left: cr.left - sr.left, chip: s.getAttribute("data-pkey") }; })()');
  assert.ok(geo.right <= 0.5 && geo.left <= 0.5, "选中的芯片完整可见：" + JSON.stringify(geo));

  S.assertClean(await S.footprint(b), "窄栏回放");
});

test("[V4-BR-CONTEXT] the host context channel: switching theme, host font size and language re-renders the whole page without losing focus or breaking geometry; prefers-reduced-motion leaves no transition; a closed module fetches nothing", { skip: S.skipReason, timeout: 180000 }, async () => {
  const s = await session();
  await s.openView({ width: 1280, height: 800 });
  const b = s.b;
  const attr = (name) => S.ev(b, "document.documentElement.getAttribute(" + S.q(name) + ")");
  const bodyBg = () => S.ev(b, "getComputedStyle(document.body).backgroundColor");
  const bg0 = await bodyBg();
  assert.ok(await S.ev(b, "window.__mkt.focus(" + S.q(row(AG)) + ")"), "行可以聚焦");
  await S.settle(b);

  // 换主题：属性与实际背景色都换；焦点还在原来那一行
  await S.ev(b, "window.__mkt.setContext(" + JSON.stringify({ theme: "light", variables: page.HOST_TOKENS.light }) + ")");   // 真实宿主换主题时变量随上下文一起到
  await S.settle(b);
  assert.equal(await attr("data-theme"), "light", "主题属性换成 light");
  assert.notEqual(await bodyBg(), bg0, "页面背景色跟着换");
  assert.equal((await focused(b)).key, "row:" + AG, "换主题后焦点还在原来那一行");
  await S.ev(b, "window.__mkt.setContext(" + JSON.stringify({ theme: "dark", variables: page.HOST_TOKENS.dark }) + ")");
  await S.settle(b);
  assert.equal(await attr("data-theme"), "dark", "换回 dark");

  // 换宿主字号：正文字号跟着换，几何仍然合格
  await S.ev(b, "window.__mkt.setContext({ font: 20 })");
  await S.settle(b);
  const big = await S.ev(b, "window.__mkt.measure()");
  assert.equal(big.font, "20px", "正文字号跟着宿主换成 20px");
  const problems = S.cellProblems({ width: 1280, height: 800, font: 20, theme: "dark", locale: "zh-CN" }, { measure: big, log: { errors: [], consoleErrors: [], consoleWarnings: [], storage: [], externals: [], resources: [] } });
  assert.equal(problems.length, 0, "换字号后的几何：" + problems.join("; "));
  assert.equal((await focused(b)).key, "row:" + AG, "换字号后焦点还在原来那一行");
  await S.ev(b, "window.__mkt.setContext({ font: 14 })");
  await S.settle(b);

  // 换语言：整页重渲成英文，<html lang> 跟着换；换回中文
  await S.ev(b, 'window.__mkt.setContext({ locale: "en-US" })');
  await S.settle(b);
  assert.equal(await attr("lang"), "en-US", "<html lang> 换成 en-US");
  const nav = await S.text(b, "#mktNav");
  assert.ok(!/市场|自选|日历|资讯|预警/.test(nav), "导航整排换成英文：" + nav);
  assert.ok(/Market|Watch/.test(nav), "导航是英文：" + nav);
  assert.equal((await focused(b)).key, "row:" + AG, "换语言后焦点还在原来那一行");
  await S.ev(b, 'window.__mkt.setContext({ locale: "zh-CN" })');
  await S.settle(b);
  assert.equal(await attr("lang"), "zh-CN", "换回 zh-CN");
  assert.ok(/市场/.test(await S.text(b, "#mktNav")), "导航换回中文");

  // prefers-reduced-motion：页面上没有在跑的过渡/动画
  await b.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await S.settle(b);
  const animated = await S.ev(b, '(function () { var n = 0; Array.prototype.forEach.call(document.querySelectorAll("body *"), function (e) { var cs = getComputedStyle(e); if (cs.animationName !== "none" || (cs.transitionDuration !== "0s" && cs.transitionDuration !== "")) n++; }); return n; })()');
  assert.equal(animated, 0, "减弱动态效果下没有过渡/动画的元素数");
  await b.call("Emulation.setEmulatedMedia", { features: [] });

  // 关闭态：整屏关闭说明，之后不再取数
  await s.openView({ width: 960, height: 900, mode: "off" });
  await S.settle(b);
  assert.ok((await S.text(b, "#mktContent") || "").includes("行情已关闭"), "关闭态整屏说明");
  const n = await S.ev(b, "window.__mkt.log.calls.length");
  await S.ev(b, "new Promise(function (r) { setTimeout(r, 1300); })");
  assert.equal(await S.ev(b, "window.__mkt.log.calls.length"), n, "关闭后 1.3 秒内没有任何取数");
  assert.equal(await visibleRows(b), 0, "关闭态没有资产行");
  S.assertClean(await S.footprint(b), "上下文通道");
});
