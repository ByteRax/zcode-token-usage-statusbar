'use strict';
/* tests/community-view-reading.test.cjs —— T070 展开阅读（src/community-view/71-reading.js 模块、
 * 17-css-reading.js 样式、59-detail.js 的 #zc-reading-toggle 按钮）的行为与守卫回归。
 * 覆盖：
 *   1. 静态守卫：分片零动态执行／零宿主触碰（window.parent／top／postMessage）／零裸色／
 *      零 z-index／零 transition；登记位在 media 之后、shell（90-boot）之前（逆序卸载时
 *      shell 最先、layout 最后的相对约束不破）；词条中英键集与占位符一致。
 *   2. 进入／退出（stacked 420）：data-zc-reading 开关、弹幕经 ZC.ticker.setFolded 停跑并
 *      恢复、列表滚动位置按快照恢复（display:none 清 scrollTop 的真机行为以手工清零模拟）、
 *      按钮 aria-pressed／文案／焦点、Esc 退出、非 Esc 键不退出。
 *   3. 三档布局：stacked／collapsed／split 各验证进入退出；split 下 --zc-split 与保存值不动、
 *      分隔条节点不摘（CSS 隐藏）；collapsed 下 data-zc-pane 原值保持；退出零 community_ui_prefs
 *      写调用（不改写保存的分隔条偏好）。
 *   4. 详情关闭自动退出；窄屏（<520）无任何自动进入路径（显式点击仍可用）。
 *   5. unmount 释放：静默退出＋摘文档监听＋摘样式；零周期定时器（进入前后 pending 不增）。
 *   6. 能力差异用户可见：按钮 title 提示「页内展开／宿主未提供最大化」。
 * 全部 Mock：window.zcode.callTool 由 community-view-harness 提供，零真实网络零真实 GitHub。
 * 断言写法遵守仓库口径：DOM 存在性一律 assert.ok(node === null / 簿记布尔)。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/community-view-harness.cjs');
const { test, flush, plain, callsOf, SRC_DIR } = H;

const at = (hours) => new Date(Date.parse("2026-12-01T00:00:00Z") + hours * 3600000).toISOString();
const topic = (number, title) => ({
  number, title: title === undefined ? "话题" + number : title,
  state: "open", user: "alice", labels: [], comments: 0,
  created_at: at(1), updated_at: at(1), closed_at: null, draft: false,
  pull_request: null, html_url: null,
  body: "正文" + number, bodyTruncated: false, bodyLength: 0, kind: "issue", locked: false,
  author: "alice", authorAvatar: null, commentsCount: 0, createdAt: at(1), updatedAt: at(1),
});
const READY = {
  community_ready: { ok: true },
  community_preferences: { preferences: { sidebarVisible: false, revision: 0 } },
  community_status: { ok: true, inFlight: false, inFlightType: null, auth: "connected", identityKey: "user:alice", identity: { login: "alice", id: 1, avatarUrl: null } },
  community_list: { ok: true, items: [topic(1), topic(2), topic(3)], page: 1, perPage: 50, hasNext: false, totalPages: null },
  community_detail: { ok: true, topic: topic(1), links: { original: null } },
  community_comments: { ok: true, items: [], page: 1, perPage: 25, hasNext: false, totalPages: null },
  community_reaction_list: { ok: true, items: [] },
  community_quick_issue: { ok: true, quickIssue: null },
  community_ticker_prefs: { ok: true, ticker: { folded: false, paused: false, speed: 1 } },
  community_ui_prefs: { ok: true, ui: { splitWidth: 320 } },
  community_draft_get: { ok: true, draft: null },
  community_draft_set: { ok: true, savedAt: 1 },
  community_draft_drop: { ok: true, removed: true },
};

const READING_CSS = () => fs.readFileSync(path.join(SRC_DIR, "17-css-reading.js"), "utf8");
const READING_SRC = () => fs.readFileSync(path.join(SRC_DIR, "71-reading.js"), "utf8");
const DETAIL_SRC = () => fs.readFileSync(path.join(SRC_DIR, "59-detail.js"), "utf8");

const setWidth = (view, width) => {
  view.doc.body.setGeometry({ clientWidth: width });
  view.zc.layout.refresh();
};
/* T057 起首屏 list 成功会喂弹幕（在播帧链）：断言定时器前先推进播完归零（条目出屏即停） */
const drainTicker = (view) => view.advance(60000);
const appEl = (view) => view.el("zc-app");
const readingAttr = (view) => {
  const el = appEl(view);
  return el ? el.getAttribute("data-zc-reading") : undefined;
};
const uiPrefsCalls = (view, action) => view.calls.filter((c) => c.name === "community_ui_prefs" && c.input && c.input.action === action);
const docListenerCount = (view) => Object.values(view.doc.listeners).reduce((n, list) => n + list.length, 0);
const tickerFolded = (view) => plain(view.zc.ticker.stats()).folded === true;
const openDetail = async (view, number) => {
  view.zc.select(number);
  await flush();
};
/* 进入阅读的标准前奏：开详情、播完弹幕、记录文档监听基线 */
const enterReady = async (view, width) => {
  await openDetail(view, 1);
  if (width) setWidth(view, width);
  drainTicker(view);
  return docListenerCount(view);
};

/* =====================================================================
 * ① 静态守卫与登记位
 * ===================================================================== */

test("静态守卫：71-reading／17-css-reading／59-detail 零动态执行、零宿主触碰、零裸色零 z-index 零 transition", () => {
  const banned = [/(\W|^)eval\s*\(/, /new\s+Function\s*\(/, /document\s*\.\s*write\s*\(/, /insertAdjacentHTML/, /\.innerHTML\s*=/, /\.outerHTML\s*=/, /XMLHttpRequest/, /new\s+WebSocket/, /EventSource\s*\(/, /(^|[^'"`\w])fetch\s*\(/, /document\s*\.\s*cookie/, /localStorage/, /sessionStorage/, /indexedDB/];
  for (const name of ["71-reading.js", "17-css-reading.js", "59-detail.js"]) {
    const src = fs.readFileSync(path.join(SRC_DIR, name), "utf8");
    for (const bannedRe of banned) {
      assert.ok(!bannedRe.test(src), name + " 命中禁用形态 " + bannedRe);
    }
  }
  const reading = READING_SRC();
  /* 不覆盖聊天主视图的静态面：无跨文档／宿主窗口通道，无向宿主 DOM 的任何出口 */
  for (const hostTouch of ["window.parent", "window.top", "postMessage", "parent.document", "top.document", "frameElement"]) {
    assert.ok(!reading.includes(hostTouch), "71-reading.js 不得出现宿主触碰形态 " + hostTouch);
  }
  const cssSrc = READING_CSS().replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssSrc), "17-css-reading 无 hex 颜色字面量");
  assert.ok(!/\b(?:rgba?|hsla?)\(/.test(cssSrc), "无 rgb/hsl 颜色函数");
  assert.ok(!/font-size\s*:[^;}]*(?:px|pt)\b/i.test(cssSrc), "字号不用绝对长度");
  assert.ok(!/font-family/i.test(cssSrc), "不硬编码字族");
  assert.ok(!/z-index/i.test(cssSrc), "不引入 z-index");
  assert.ok(!/transition|animation/i.test(cssSrc), "零动画零过渡（reduced-motion 下天然无动效）");
  const varRefs = cssSrc.match(/var\(--[a-z0-9-]*/g) || [];
  assert.deepEqual(varRefs.filter((v) => v.indexOf("var(--zc-") !== 0), [], "CSS 令牌只用 --zc-* 族");
});

test("登记位与卸载序：reading 在 media 之后、shell 之前登记；逆序卸载 shell 最先、layout 最后、reading 在 shell 后下一个", async () => {
  const src = READING_SRC();
  const regAt = src.indexOf('ZC.register("reading"');
  assert.ok(regAt > 0, "71-reading 顶层自登记（不经 45-modules／90-boot）");
  const view = await H.boot(READY);
  const names = view.zc.modules.map((m) => m.name);
  assert.ok(names.indexOf("media") < names.indexOf("reading"), "reading 登记在 media 之后");
  assert.ok(names.indexOf("reading") < names.indexOf("shell"), "reading 登记在 shell（90-boot）之前");
  const order = [];
  for (const entry of view.zc.modules) {
    const orig = entry.module && typeof entry.module.unmount === "function" ? entry.module.unmount : null;
    entry.module.unmount = function () { order.push(entry.name); return orig ? orig.call(this) : undefined; };
  }
  for (let i = view.zc.modules.length - 1; i >= 0; i -= 1) view.zc.modules[i].module.unmount();
  assert.equal(order[0], "shell", "壳最先卸载（既有约束不破）");
  assert.equal(order[order.length - 1], "layout", "layout 最后卸载（既有约束不破）");
  /* 逆序卸载语义：reading 之前卸载的只有壳与登记序在 reading 之后的模块（并行新增分片
     如 72-pr-submit 登记在 71-reading 之后，落在 reading 与 shell 之间不破本约束） */
  const regIndexOf = {};
  names.forEach((n, i) => { regIndexOf[n] = i; });
  const beforeReading = order.slice(0, order.indexOf("reading"));
  assert.ok(beforeReading.every((n) => n === "shell" || regIndexOf[n] > regIndexOf.reading),
    "reading 之前卸载的只有壳与登记更晚的模块（登记序的逆）");
  assert.equal(new Set(order).size, order.length, "每模块恰卸载一次");
});

test("词条：reading.* 中英键集一致、占位符一致；59-detail 引用的 reading 键全部存在", async () => {
  const view = await H.boot(READY);
  const table = view.zc.strings();
  const keysOf = (lang) => Object.keys(table[lang]).filter((k) => k.indexOf("reading.") === 0).sort();
  const zhKeys = keysOf("zh");
  assert.ok(zhKeys.length >= 4, "reading 词条数量合理");
  assert.deepEqual(zhKeys, keysOf("en"), "zh/en 键集一致");
  const placeholders = (text) => (String(text).match(/\{[a-zA-Z]+\}/g) || []).sort().join(",");
  zhKeys.forEach((key) => {
    assert.equal(placeholders(table.zh[key]), placeholders(table.en[key]), key + " 占位符中英不一致");
  });
  const src = DETAIL_SRC();
  const used = [...new Set([...src.matchAll(/zcT\((readingOn \? )?"(reading\.[a-z.]+)"/g)].map((m) => m[2]))];
  used.forEach((key) => {
    assert.ok(Object.prototype.hasOwnProperty.call(table.zh, key), "zh 缺 " + key);
    assert.ok(Object.prototype.hasOwnProperty.call(table.en, key), "en 缺 " + key);
  });
});

/* =====================================================================
 * ② 进入／退出（stacked 420）：开关、弹幕折叠、滚动恢复、按钮与焦点、Esc
 * ===================================================================== */

test("进入／退出（stacked）：data-zc-reading 开关、弹幕 setFolded 停跑并恢复原值、列表滚动按快照还原、按钮状态与焦点", async () => {
  const view = await H.boot(READY);
  const base = await enterReady(view, 420);
  assert.equal(readingAttr(view), null, "前置：未进入");
  const list = view.el("zc-list");
  list.scrollTop = 120;   /* 进入前列表已滚动 */
  /* SPEC2 §4.6：详情里的 #zc-reading-toggle 已复用为 OP 正文折叠钮（见 59/71 分片与
   * community-view-detail 套件），阅读模式改由公开 API 进入（页头入口归页头工作流），
   * 本用例只证模块机制：开关、弹幕停跑恢复、滚动快照、Esc 监听台账。 */
  const foldBtn = view.el("zc-reading-toggle");
  assert.ok(foldBtn === null || foldBtn.textContent.indexOf("展开阅读") === -1, "详情按钮不再是阅读模式入口（折叠钮短文不渲染）");

  assert.equal(view.zc.reading.toggle(), true, "进入");
  assert.equal(readingAttr(view), "on");
  assert.equal(tickerFolded(view), true, "进入即经公开接口停跑弹幕");
  assert.equal(view.clock.pending(), 0, "停跑后零在播定时器");
  assert.equal(docListenerCount(view), base + 1, "进入期间只有一条 Esc 文档监听");

  list.scrollTop = 0;   /* 真机 display:none 会清 scrollTop：手工清零模拟 */
  assert.equal(view.zc.reading.toggle(), true, "再点退出");
  assert.equal(readingAttr(view), null);
  assert.equal(tickerFolded(view), false, "退出恢复弹幕原值");
  assert.equal(list.scrollTop, 120, "列表滚动位置按进入前快照还原");
  assert.equal(docListenerCount(view), base, "退出摘掉 Esc 文档监听");
  assert.equal(view.clock.pending(), 0, "进入退出全程不新增定时器（弹幕恢复的重启帧由 advance 清）");
  await flush();
  drainTicker(view);
  assert.equal(view.clock.pending(), 0);
});

test("Esc 退出且只认 Escape：Esc 关闭阅读模式、Enter 等其余键不退出", async () => {
  const view = await H.boot(READY);
  await enterReady(view, 420);
  assert.equal(view.zc.reading.toggle(), true);
  assert.equal(readingAttr(view), "on");
  view.doc.fire("keydown", { key: "Enter" });
  assert.equal(readingAttr(view), "on", "非 Esc 键不退出");
  view.doc.fire("keydown", { key: "Escape" });
  assert.equal(readingAttr(view), null, "Esc 退出");
  assert.equal(view.clock.pending(), 0);
  drainTicker(view);
});

/* =====================================================================
 * ③ 三档布局：collapsed／split 下的进入退出与「不改写保存的分隔条偏好」
 * ===================================================================== */

test("single（800，旧折叠窗格随参考移除）：进入退出不碰布局状态，返回列表按钮只在 CSS 层隐藏（节点不动）", async () => {
  const view = await H.boot(READY);
  await enterReady(view, 800);
  const hub = view.el("zc-hub");
  assert.ok(hub.getAttribute("data-zc-pane") === null, "W2 起：折叠窗格（一次一栏）已随参考移除，无窗格标记");
  assert.equal(view.zc.layout.state().mode, "single");
  assert.equal(view.zc.reading.toggle(), true);
  assert.equal(readingAttr(view), "on");
  assert.equal(view.zc.layout.state().mode, "single", "reading 不触碰 layout 状态");
  assert.ok(hub.getAttribute("data-zc-pane") === null, "进入阅读不新增窗格标记");
  assert.equal(view.zc.reading.toggle(), true);
  assert.ok(view.el("zc-detail-back") !== null, "返回列表按钮仍在 DOM（W2 栅格下恒由 CSS 隐藏）");
  assert.equal(view.clock.pending(), 0);
  drainTicker(view);
});

test("split（1024，固定双列无分隔条）：进入退出布局状态与栅格 DOM 原样；零 community_ui_prefs 调用", async () => {
  const view = await H.boot(READY);
  setWidth(view, 1024);
  await flush();
  await enterReady(view);
  drainTicker(view);
  const hub = view.el("zc-hub");
  assert.ok(view.el("zc-splitbar") === null, "W2 起：固定双列（参考同款）无分隔条节点");
  assert.ok(hub.style.getPropertyValue("--zc-split") === "", "分隔宽度变量已随参考移除");
  const getsBefore = uiPrefsCalls(view, "get").length;
  const setsBefore = uiPrefsCalls(view, "set").length;
  const stBefore = plain(view.zc.layout.state());
  assert.deepEqual(view.el("zc-hub").children.map((n) => n.id), ["zc-list", "zc-detail"], "前置：栅格子结构恒定");

  assert.equal(view.zc.reading.toggle(), true);
  assert.equal(readingAttr(view), "on");
  assert.deepEqual(view.el("zc-hub").children.map((n) => n.id), ["zc-list", "zc-detail"], "阅读中栅格 DOM 不动（收起面交给 17-css-reading）");
  assert.equal(view.zc.reading.toggle(), true);
  assert.equal(readingAttr(view), null);
  const stAfter = plain(view.zc.layout.state());
  assert.deepEqual(stAfter, stBefore, "布局状态快照前后一致（无分隔偏好可改写）");
  assert.equal(uiPrefsCalls(view, "get").length, getsBefore, "进入退出零偏好读取");
  assert.equal(uiPrefsCalls(view, "set").length, setsBefore, "进入退出零偏好写盘");
  drainTicker(view);
});

/* =====================================================================
 * ④ 自动进入面：详情关闭自动退出；窄屏无自动进入路径
 * ===================================================================== */

test("详情关闭（选中清空）自动退出；详情未开时 toggle 是 no-op", async () => {
  const view = await H.boot(READY);
  await enterReady(view, 1024);
  await flush();
  drainTicker(view);
  assert.equal(view.zc.reading.toggle(), true);
  assert.equal(readingAttr(view), "on");
  view.zc.filters.setCategory("closed");   /* 列表无 closed 条目：选中清空、详情关闭 */
  await flush();
  assert.equal(view.state().currentIssue, null, "前置：选中已清空");
  assert.equal(readingAttr(view), null, "详情关闭自动退出（阅读模式不悬空）");
  assert.equal(view.zc.reading.toggle(), false, "详情未开：显式 toggle 也拒绝");
  assert.equal(readingAttr(view), null);
  drainTicker(view);
});

test("窄屏（<520）无自动进入：启动与布局刷新都不进入；显式点击仍可用（三档都可用）", async () => {
  const view = await H.boot(READY);
  setWidth(view, 419);
  await flush();
  drainTicker(view);
  await openDetail(view, 1);
  drainTicker(view);
  assert.equal(readingAttr(view), null, "启动＋选帖＋刷新：窄屏零自动进入");
  view.zc.layout.refresh();
  view.advance(5000);
  assert.equal(readingAttr(view), null, "手动重判后仍不自动进入");
  assert.equal(view.zc.reading.toggle(), true, "显式点击可用");
  assert.equal(readingAttr(view), "on");
  assert.equal(view.zc.reading.toggle(), true);
  drainTicker(view);
});

/* =====================================================================
 * ⑤ unmount 释放与零周期定时器
 * ===================================================================== */

test("unmount 释放：静默退出＋摘 Esc 文档监听＋摘样式；重挂后可再次进入", async () => {
  const view = await H.boot(READY);
  const base = await enterReady(view, 420);
  assert.equal(view.zc.reading.toggle(), true);
  assert.ok(view.el("zc-reading-style") !== null, "前置：样式元素在场");
  const entry = view.zc.modules.find((m) => m.name === "reading");
  entry.module.unmount();
  assert.equal(readingAttr(view), null, "unmount 退出阅读模式");
  assert.equal(docListenerCount(view), base, "Esc 文档监听摘净");
  assert.ok(view.el("zc-reading-style") === null, "样式元素已摘");
  entry.module.mount();
  assert.ok(view.el("zc-reading-style") !== null, "重挂样式恢复");
  assert.equal(view.zc.reading.toggle(), true, "重挂后可再次进入");
  assert.equal(readingAttr(view), "on");
  entry.module.unmount();
  assert.equal(readingAttr(view), null);
  drainTicker(view);
});

test("零周期定时器：静止阅读态零新增定时器；long 阅读后卸载全清（harness 兜底逆序 unmount）", async () => {
  const view = await H.boot(READY);
  const base = await enterReady(view, 1024);
  await flush();
  drainTicker(view);
  const pendingBefore = view.clock.pending();
  assert.equal(view.zc.reading.toggle(), true);
  assert.ok(view.clock.pending() <= pendingBefore, "进入不新增定时器（弹幕停跑只会清）");
  view.advance(60000);
  assert.equal(view.clock.pending(), 0, "静止阅读态零定时器（零周期轮询）");
  view.doc.fire("keydown", { key: "Escape" });
  drainTicker(view);
  assert.equal(view.clock.pending(), 0, "退出后零定时器");
  assert.equal(docListenerCount(view), base);
});

/* =====================================================================
 * ⑥ 能力差异的用户可见记录 + CSS 规则在场（三档同源）
 * ===================================================================== */

test("能力差异可见：按钮 title 说明「页内展开／宿主未提供最大化」；中英文双语在场", async () => {
  const view = await H.boot(READY);
  await openDetail(view, 1);
  const table = view.zc.strings();
  assert.ok(table.zh["reading.enter.title"].indexOf("页内") >= 0 && table.zh["reading.enter.title"].indexOf("最大化") >= 0,
    "zh tooltip 记录能力差异（页内展开、宿主无最大化）");
  assert.ok(table.en["reading.enter.title"].indexOf("within the page") >= 0, "en tooltip 同源记录");
  /* 入口改走公开 API 后，能力差异记录保留在模块词条（页头入口接线时作 title 挂载） */
  assert.ok(table.zh["reading.exit.title"].indexOf("恢复") >= 0, "退出态词条说明恢复语义");
  assert.equal(view.zc.reading.toggle(), true);
  assert.equal(readingAttr(view), "on");
  view.zc.reading.toggle();
  drainTicker(view);
});

test("CSS 规则在场（三档同源）：收起面覆盖公告／搜索分类／双轨动态／快捷输入／列表／分隔条／返回按钮／工具栏次要按钮；hub 单轨道覆盖", () => {
  const css = READING_CSS();
  /* 全部规则都挂在 #zc-app[data-zc-reading="on"] 作用域内（只在视图文档内部布局） */
  const rules = css.split("\n").filter((line) => line.trim().indexOf("'#zc-app") === 0);
  assert.ok(rules.length >= 4, "阅读规则条数合理");
  rules.forEach((line) => {
    assert.ok(line.indexOf('#zc-app[data-zc-reading="on"]') >= 0, "每条规则都以阅读作用域开头：" + line.slice(0, 60));
    assert.ok(line.indexOf("body") < 0 || line.indexOf('#zc-app[data-zc-reading="on"]') === 1, "不越出 #zc-app 作用域");
  });
  const hideLine = rules.find((line) => line.indexOf("#zc-list") >= 0);
  assert.ok(hideLine, "列表收起规则在场");
  for (const slot of ["#zc-banner", "#zc-filters", "#zc-ticker", "#zc-quick", "#zc-list"]) {
    assert.ok(hideLine.indexOf(slot) >= 0, "收起面含 " + slot);
  }
  const chromeLine = rules.find((line) => line.indexOf("#zc-mine-btn") >= 0);
  assert.ok(chromeLine, "工具栏次要按钮收起规则在场");
  for (const slot of ["#zc-mine-btn", "#zc-new-topic", "#zc-sync-btn"]) {
    assert.ok(chromeLine.indexOf(slot) >= 0, "工具栏次要按钮含 " + slot);
  }
  /* SPEC2 §3 新栅格：hub／quick 槽位 display:contents，整页是 .zc-app 的两列网格——阅读态让详情与
     编辑器横跨两列（分隔条与折叠态「返回列表」已随参考复刻移除） */
  const spanLine = rules.find((line) => line.indexOf("#zc-detail") >= 0 && line.indexOf("grid-column: 1 / -1") >= 0);
  assert.ok(spanLine, "详情横跨两列占满");
  const composerLine = rules.find((line) => line.indexOf("#zc-composer") >= 0 && line.indexOf("grid-column: 1 / -1") >= 0);
  assert.ok(composerLine, "编辑器随详情横跨两列");
  assert.ok(css.indexOf("zc-splitbar") < 0 && css.indexOf("zc-detail-back") < 0, "分隔条与折叠态规则不再出现");
  assert.ok(css.indexOf("#zc-qk-row") >= 0 && hideLine.indexOf("#zc-quick .zc-quick") >= 0, "发弹幕行与快捷建话题行随列表收起");
  /* 保留面不被误伤：设置齿轮与回复编辑器不在任何收起规则里 */
  assert.ok(css.indexOf("#zc-settings-btn") < 0, "设置齿轮保留");
  assert.ok(!rules.some((line) => line.indexOf("#zc-composer") >= 0 && line.indexOf("display: none") >= 0), "回复编辑器不被收起（只横跨两列）");
  /* #zc-reading-toggle 已由 59-detail 复用为 OP 正文折叠钮（SPEC2 §4.6）；阅读模式入口＝OP 卡状态行的 #zc-reading-open 图标钮 */
  assert.ok(DETAIL_SRC().includes('id: "zc-reading-toggle"'), "59-detail 渲染折叠钮（复用该 id）");
  assert.ok(DETAIL_SRC().includes('id: "zc-reading-open"'), "59-detail 渲染阅读模式入口图标钮");
});
