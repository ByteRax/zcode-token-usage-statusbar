"use strict";
/* 05-theme-center.js：主题中心面板——卡片、状态行、⋯ 菜单、五类错误区、总开关（T04）、
 * 进度恢复与键盘/窄屏可达（T23 渲染端部分）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const dom = require(path.join(ROOT, "tests/helpers/theme-core-dom.cjs"));

const CTX_FILES = ["05-theme-catalog.js", "05-theme-thumbnail.js", "05-theme-client.js", "05-theme-draft.js", "05-theme-center.js"];
const ctx = vm.createContext({ setTimeout, clearTimeout });
globalThis.__themeCenterCtx = ctx;
for (const name of CTX_FILES) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), ctx, { filename: name });
}

function docV2(overrides) {
  const o = Object.assign({}, overrides);
  if (o.schemaVersion === 3) return Object.assign({ schemaVersion: 3, revision: 1, activeThemeIds: [], locks: {}, previousLocks: {}, runtime: { quality: "adaptive" }, settings: {} }, o);
  const locks = {}, previousLocks = {};
  if (o.lock && o.lock.themeId) locks[o.lock.themeId] = o.lock;
  if (o.previous && o.previous.themeId) previousLocks[o.previous.themeId] = o.previous;
  return {
    schemaVersion: 3,
    revision: o.revision !== undefined ? o.revision : 1,
    activeThemeIds: Object.keys(locks).sort(),
    locks,
    previousLocks,
    runtime: o.runtime || { quality: "adaptive" },
    settings: o.settings || {}
  };
}

function clientStub(doc) {
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const api = { requests: [], applies: [], subs: [], evtSubs: [], current: doc, loadErr: null };
  api.snapshot = () => api.current && JSON.parse(JSON.stringify(api.current));
  api.subscribe = (fn) => { api.subs.push(fn); return () => { const i = api.subs.indexOf(fn); if (i >= 0) api.subs.splice(i, 1); }; };
  api.onEvent = (fn) => { api.evtSubs.push(fn); return () => { const i = api.evtSubs.indexOf(fn); if (i >= 0) api.evtSubs.splice(i, 1); }; };
  api.refSubs = [];
  api.onRefresh = (fn) => { api.refSubs.push(fn); return () => { const i = api.refSubs.indexOf(fn); if (i >= 0) api.refSubs.splice(i, 1); }; };
  api.emitRefresh = () => api.refSubs.slice().forEach((fn) => fn(copy(api.current)));   // 同 revision 的再广播（别的窗口删了主题）
  api.publish = (next) => { api.current = next; api.subs.slice().forEach((fn) => fn(copy(next))); };   // 真客户端把快照作为实参回传订阅者
  api.emit = (evt) => api.evtSubs.slice().forEach((fn) => fn(evt));
  api.request = (action, payload, done) => { api.requests.push({ action, payload, done }); return "r" + api.requests.length; };
  api.apply = (expected, candidate, done) => { api.applies.push({ expected, candidate, done }); return "a" + api.applies.length; };
  api.loadError = () => api.loadErr;
  api.lang = () => "zh";
  api.tokens = () => ({ scene: { "env-sun": "#f6b73c" }, color: { "c-bg": { fallback: "#161616" } } });
  api.replyList = (listing) => { const req = api.requests.find((r) => r.action === "theme-list" && r.done); if (req) { req.done(listing); req.done = null; } };
  return api;
}

function listingFixture(overrides) {
  return Object.assign({ ok: true,
    themes: [{ id: "snowtale", state: "available", installedVersion: null, bytes: { raw: 6291456, compressed: 2359296 }, reclaimable: 0, shared: 0 }],
    operations: [], catalog: { snowtale: { latest: null } }, channel: "stable", diagnostics: {} }, overrides);
}

function makeFixture(opts) {
  opts = opts || {};
  const client = clientStub(opts.doc || docV2());
  const ctx = opts.ctx || globalThis.__themeCenterCtx;
  const root = dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-1"));
  const calls = { openSettings: [], closeSettings: 0, navigate: [] };
  const makeSession = () => (opts.session === null ? null : {
    statistics: null,
    status: () => (opts.sessionStatus || { state: "idle" }),
    openSettings(el) { calls.openSettings.push(el); },
    closeSettings() { calls.closeSettings++; },
    applySettingsEdit() {},
  });
  const session = makeSession();
  const center = ctx.zuThemeCreateCenter({ root, client, L: (zh) => zh, session,
    navigate: (sec) => calls.navigate.push(sec) });
  function open(list) {
    assert.equal(center.open(), true);
    client.replyList(list || listingFixture());
    return center;
  }
  /* 关了再开＝同一客户端上新建一个面板中心（新根节点）：按客户端记的东西只有这样才能验到 */
  function reopen(list) {
    const root2 = dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-2"));
    const again = ctx.zuThemeCreateCenter({ root: root2, client, L: (zh) => zh, session: makeSession(),
      navigate: (sec) => calls.navigate.push(sec) });
    assert.equal(again.open(), true);
    client.replyList(list || listingFixture());
    return { center: again, root: root2 };
  }
  return { center, root, client, calls, open, reopen, docV2, ctx };
}

const stateOf = (root, id) => root.querySelector(`[data-theme-state="${id}"]`);
const applyBtn = (root, id) => root.querySelector(`[data-theme-apply="${id}"]`);
const menuBtn = (root, id) => root.querySelector(`[data-theme-menu="${id}"]`);
const menuList = (root, id) => root.querySelector(`[data-theme-menu-list="${id}"]`);
const errorBox = (root, id) => root.querySelector(`[data-theme-error="${id}"]`);
const master = (root) => root.querySelector("[data-theme-master]");

test("cards render the native default first plus one card per catalog entry with static thumbnails", () => {
  const { root } = makeFixture();
  const cards = root.querySelectorAll("[data-theme-card]");
  assert.equal(cards[0].getAttribute("data-theme-card"), "builtin.native");
  assert.ok(cards.some((c) => c.getAttribute("data-theme-card") === "snowtale"));
  const thumb = root.querySelector('[data-theme-card="snowtale"] img');
  assert.ok(thumb && thumb.getAttribute("src").startsWith("data:image/webp;base64,"), "SnowTale card shows the static thumbnail");
  assert.ok(root.textContent.includes("SnowTale · 冬日物语"));
  assert.ok(root.textContent.includes("输入框与工作区飘雪、积雪、雪人与铲雪车"));
  assert.equal(menuBtn(root, "builtin.native"), null, "the native default has no update menu");
  assert.ok(menuBtn(root, "snowtale"), "downloadable cards expose the menu");
  /* 键盘可达（T23）：菜单与按钮都是原生 button，菜单钮带 aria-haspopup/aria-expanded */
  assert.equal(menuBtn(root, "snowtale").tagName, "button");
  assert.equal(menuBtn(root, "snowtale").getAttribute("aria-haspopup"), "true");
  assert.equal(menuBtn(root, "snowtale").getAttribute("aria-expanded"), "false");
  assert.equal(applyBtn(root, "snowtale").tagName, "button");
});

test("使用中的主题卡带 data-theme-active=1、切换后翻转（审查回归路：亮白边 CSS 的 DOM 契约）", () => {
  const { root, client, open } = makeFixture();
  open();   /* 静态模板不含该属性：open()→sync() 首绘即写（真机同链路） */
  const cardOf = (id) => root.querySelector('[data-theme-card="' + id + '"]');
  assert.equal(cardOf("builtin.native").getAttribute("data-theme-active"), "1", "原生默认使用中");
  assert.equal(cardOf("snowtale").getAttribute("data-theme-active"), "0", "未下载的使用标记为 0");
  client.publish(docV2({ revision: 4, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.4.3", digest: "d1" }, settings: { snowtale: {} } }));
  assert.equal(cardOf("snowtale").getAttribute("data-theme-active"), "1", "切换后 snowtale 使用中");
  assert.equal(cardOf("builtin.native").getAttribute("data-theme-active"), "0", "原生翻转为非使用中");
});

test("卡片 HTML 标签严格配平：操作按钮不得落进错误区（真浏览器里未闭合的 button 会吞掉后面整行）", () => {
  /* tests/helpers/theme-core-dom.cjs 是宽松解析器，查得出节点却查不出错配——这里按真解析器的口径核对配平 */
  const html = ctx.zuThemeCenterHtml((zh) => zh, "pane-1");
  const voids = new Set(["img", "input", "br", "hr", "meta", "link"]);
  const stack = [];
  const re = /<\/?([a-zA-Z][\w-]*)(?:[^>"']|"[^"]*"|'[^']*')*>/g;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[1].toLowerCase();
    if (voids.has(tag)) continue;
    if (m[0].startsWith("</")) assert.equal(stack.pop(), tag, "结束标签必须与最近的开始标签配对：" + html.slice(Math.max(0, m.index - 70), m.index + 12));
    else stack.push(tag);
  }
  assert.deepEqual(stack, [], "所有标签闭合");
  const { root } = makeFixture();
  for (const id of ["snowtale", "builtin.native"]) {
    assert.equal(applyBtn(root, id).closest("[data-theme-error]"), null, id + " 的应用按钮不在错误区里");
    assert.ok(applyBtn(root, id).closest('[data-theme-card="' + id + '"]'), "应用按钮属于本卡片");
  }
});

test("status line covers every documented stage", () => {
  const { root, client, open } = makeFixture();
  open();
  assert.equal(stateOf(root, "snowtale").textContent, "", "未安装时无状态文案，按钮就是「☁ 应用」");
  assert.equal(applyBtn(root, "snowtale").textContent, "☁ 启用");
  const stages = [
    [{ stage: "resolve" }, "检查中"],
    [{ stage: "download", received: 36, total: 100 }, "下载中 36%"],
    [{ stage: "verify" }, "校验中"],
    [{ stage: "install" }, "正在应用"],
    [{ stage: "trial" }, "正在应用"],
    [{ stage: "commit" }, "正在应用"],
  ];
  let seq = 0;
  for (const [extra, text] of stages) {
    client.emit(Object.assign({ type: "progress", operationId: "op-" + (++seq), themeId: "snowtale", intent: "apply", seq: 1 }, extra));
    assert.equal(stateOf(root, "snowtale").textContent, text, extra.stage);
  }
  client.emit({ type: "progress", operationId: "op-x", themeId: "snowtale", intent: "apply", seq: 2, stage: "done" });   // 终态顺带刷新目录
  client.replyList(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.0", bytes: null, reclaimable: 0, shared: 0 }] }));
  client.publish(docV2({ revision: 3 }));   // still native: committed snapshot governs
  assert.equal(stateOf(root, "snowtale").textContent, "已下载");
  client.publish(docV2({ revision: 4, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" }, settings: { snowtale: {} } }));
  assert.equal(stateOf(root, "snowtale").textContent, "使用中");
  client.emit({ type: "progress", operationId: "op-u", themeId: "snowtale", intent: "update", seq: 3, stage: "done" });   // 再刷一次目录
  client.replyList(listingFixture({ themes: [{ id: "snowtale", state: "update", installedVersion: "1.0.0", latest: { version: "1.1.0", sequence: 2 }, bytes: null, reclaimable: 0, shared: 0 }] }));   // latest 是版本对象（域 theme-list 的形状）
  assert.ok(stateOf(root, "snowtale").textContent.startsWith("使用中 · 可更新"));
  const updateItem = root.querySelector('[data-theme-menu-item="update"]');
  assert.equal(updateItem.hidden, false, "可更新时菜单出现「更新并应用」");
});

test("已下载 · 应用：点击应用走 theme-prepare(apply)，不发 theme-apply（契约只许切回原生）", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.0", latest: null, bytes: null, reclaimable: 0, shared: 0 }] }));
  assert.equal(stateOf(root, "snowtale").textContent, "已下载");
  root.dispatchEvent("click", applyBtn(root, "snowtale"));
  const sent = client.requests.filter((r) => r.action === "theme-prepare" || r.action === "theme-apply");
  assert.deepEqual(sent.map((r) => r.action), ["theme-prepare"], "已安装未启用：核对→试用→提交，不经 theme-apply");
  assert.equal(sent[0].payload.intent, "apply");
  assert.equal(sent[0].payload.themeId, "snowtale");
  assert.equal(sent[0].payload.expectedRevision, 1);
  assert.deepEqual(client.applies, [], "theme-apply 候选不出现非原生活动主题");
  assert.equal(stateOf(root, "snowtale").textContent, "正在应用", "请求在途、首个进度事件未到时状态行先给文字反馈（真机：失焦窗口取件最长 5s，此前只灰按钮没有文字）");
  assert.equal(applyBtn(root, "snowtale").disabled, true);
});

test("theme-check 结果按版本比较：已是最新不标可更新；有新版才标；更新完成后摘掉（2026-12-17 隔离宿主 #16）", () => {
  const { root, client, open } = makeFixture();
  const installed = (state, version, latest) => listingFixture({ themes: [{ id: "snowtale", state, installedVersion: version, latest, bytes: null, reclaimable: 0, shared: 0 }] });
  open(installed("installed", "1.0.0", null));
  client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" }, settings: { snowtale: {} } }));
  const check = (latest) => { root.dispatchEvent("click", menuBtn(root, "snowtale")); root.dispatchEvent("click", root.querySelector('[data-theme-menu-item="check"]'));
    const req = client.requests.filter((r) => r.action === "theme-check" && r.done).at(-1); assert.ok(req); req.done({ ok: true, current: "1.0.0", latest }); req.done = null; };
  check({ version: "1.0.0", sequence: 2 });   // 域 theme-check 的形状：latest 是 { version, sequence }
  client.replyList(installed("installed", "1.0.0", null));
  assert.equal(stateOf(root, "snowtale").textContent, "使用中", "已是最新：检查后不得标可更新");
  assert.equal(root.querySelector('[data-theme-menu-item="update"]').hidden, true);
  check({ version: "1.0.1", sequence: 3 });
  assert.ok(stateOf(root, "snowtale").textContent.startsWith("使用中 · 可更新"), "有新版才标");
  assert.equal(root.querySelector('[data-theme-menu-item="update"]').hidden, false);
  client.publish(docV2({ revision: 3, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.1", digest: "d2" }, settings: { snowtale: {} } }));
  client.emit({ type: "progress", operationId: "op-u", themeId: "snowtale", intent: "update", seq: 3, stage: "done" });
  client.replyList(installed("installed", "1.0.1", null));
  assert.equal(stateOf(root, "snowtale").textContent, "使用中", "更新完成后旧的检查结果不再标「可更新」");
  assert.equal(root.querySelector('[data-theme-menu-item="update"]').hidden, true);
});

test("失败的更新：「重试」仍走 update 意图（2026-12-17 隔离宿主 #17：此前固定 apply，重放的是当前版本）", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "active", installedVersion: "1.0.1", latest: { version: "1.0.2", sequence: 3 }, bytes: null, reclaimable: 0, shared: 0 }] }));
  client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.1", digest: "d1" }, settings: { snowtale: {} } }));
  client.requests.filter((r) => r.action === "theme-prepare").forEach((r) => { r.done = null; });
  client.emit({ type: "progress", operationId: "op-f", themeId: "snowtale", intent: "update", seq: 6, stage: "failed", error: "init_failed" });
  const row = root.querySelector('[data-theme-error="snowtale"]');
  assert.equal(row.hidden, false);
  assert.match(row.textContent, /更新失败，继续使用/);   /* Theme Engine 3.1：新候选试用失败时说明继续使用在用版本 */
  client.requests.length = 0;
  root.dispatchEvent("click", row.querySelector('[data-theme-error-retry]'));
  const retry = client.requests.find((r) => r.action === "theme-prepare");
  assert.ok(retry, "错误区的「重试」发起 theme-prepare");
  assert.equal(retry.payload.intent, "update", "重试的是失败的那次更新");
  assert.equal(retry.payload.themeId, "snowtale");
});

test("menu opens with aria state, Escape closes and each item dispatches its action", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.0", latest: null, bytes: null, reclaimable: 0, shared: 0 }] }));
  const btn = menuBtn(root, "snowtale"), list = menuList(root, "snowtale");
  assert.equal(list.hidden, true);
  root.dispatchEvent("click", btn);
  assert.equal(list.hidden, false);
  assert.equal(btn.getAttribute("aria-expanded"), "true");
  const items = ["check", "update", "redownload", "remove"].map((n) => root.querySelector(`[data-theme-menu-item="${n}"]`));
  assert.ok(items.every(Boolean), "检查更新/更新并应用/校验并修复/删除");
  assert.equal(items[2].textContent, "校验并修复", "菜单项统一叫「校验并修复」（内部意图仍是 redownload）");
  assert.ok(!root.querySelector('[data-theme-menu-item="version"]'), "「查看版本」已取消（2026-12-20）：版本号写在体积行前面");
  assert.equal(items[1].hidden, true, "不可更新时隐藏「更新并应用」");
  root.dispatchEvent("keydown", items[0], { key: "Escape" });
  assert.equal(list.hidden, true);
  assert.equal(btn.getAttribute("aria-expanded"), "false");
  root.dispatchEvent("click", btn);
  root.dispatchEvent("click", items[0]);
  assert.ok(client.requests.some((r) => r.action === "theme-check" && r.payload.themeId === "snowtale"));
  root.dispatchEvent("click", items[2]);
  assert.ok(client.requests.some((r) => r.action === "theme-prepare" && r.payload.intent === "redownload"));
  root.dispatchEvent("click", items[3]);
  client.replyList(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.0", latest: null, bytes: null, reclaimable: 0, shared: 0 }] }));   /* 删除前现取目录（#20）：主题此刻仍是已安装 */
  root.dispatchEvent("click", items[3]);
  const remove = client.requests.find((r) => r.action === "theme-remove");
  assert.ok(remove, "闲置主题二次确认后删除");
  assert.deepEqual(JSON.parse(JSON.stringify(remove.payload)), { protocol: 1, themeId: "snowtale", expectedRevision: 1 });
});

test("error zones split the five failure classes and wire retry or repair actions", () => {
  const codes = [
    ["offline", /离线/, "retry", "theme-prepare", "apply"],
    ["no_space", /空间不足/, "retry", "theme-prepare", "apply"],
    ["integrity_failed", /校验失败/, "retry", "theme-prepare", "redownload"],
    ["unsupported_host_api", /版本不支持/, "repair", null, "update"],
    ["expired_catalog", /目录已过期/, "repair", null, "update"],
    ["replayed_catalog", /目录比已接受过的旧/, "repair", null, "update"],
    ["init_failed", /初始化失败/, "retry", "theme-prepare", "apply"],
  ];
  for (const [code, pattern, action, reqAction, arg] of codes) {
    const { root, client, calls, open } = makeFixture();
    open();
    client.emit({ type: "progress", operationId: "op-e", themeId: "snowtale", intent: "apply", seq: 1, stage: "failed", error: code });
    const box = errorBox(root, "snowtale");
    assert.equal(box.hidden, false, code);
    assert.match(box.textContent, pattern, code + " 文案分离展示");
    const retry = root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]');
    client.requests.length = 0;
    root.dispatchEvent("click", retry);
    if (reqAction) {
      const req = client.requests.find((r) => r.action === reqAction);
      assert.ok(req, code + " 重试动作");
      assert.equal(req.payload.intent || req.payload.themeId, arg);
    } else {
      assert.deepEqual(calls.navigate, ["update"], code + " 指向检查插件更新");
    }
    client.publish(docV2());   // 下一次快照清掉错误区
  }
  const { root, client, open } = makeFixture();
  open();
  client.emit({ type: "progress", operationId: "op-c", themeId: "snowtale", intent: "apply", seq: 1, stage: "failed", error: "corrupt_config" });
  const retry = root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]');
  root.dispatchEvent("click", retry);
  assert.ok(client.requests.some((r) => r.action === "theme-reset-config" && r.payload.confirmed === true), "配置不可用走重置主题配置");
});

test("错误表全量对账：每个错误码落到既定文案行与固定动作，未分类与原型键走兜底重试", () => {
  /* ERROR_ROW 把错误码折成文案行号，动作按行固定（ERROR_ACTION）：这里按 spec §10 逐码对账。 */
  const R = { o0: ["离线，无法连接主题源。", "重试", "prepare", null], o1: ["存储空间不足。", "重试", "prepare", null],
    o2: ["下载内容校验失败。", "校验并修复", "prepare", "redownload"], o3: ["当前插件版本不支持此主题。", "检查插件更新", "update", null],
    o4: ["场景初始化失败。", "重试", "prepare", null], o5: ["配置已被其他窗口修改。", "刷新", "refresh", null],
    o6: ["主题下载通道未配置，请升级插件。", "检查插件更新", "update", null], o7: ["主题配置不可用，原文件已保留。", "重置主题配置", "reset", null],
    o8: ["文件系统错误。", "重试", "prepare", null], o9: ["操作失败。", "重试", "prepare", null],
    o10: ["主题目录已过期，请检查插件更新。", "检查插件更新", "update", null],
    o11: ["主题目录比已接受过的旧或内容不同，已忽略。", "检查插件更新", "update", null] };
  const at = (row, codes) => codes.split(" ").map((code) => [code, row]);
  const table = [].concat(at("o0", "offline not_found timeout"), at("o1", "no_space"),
    at("o2", "integrity_failed catalog_invalid version_conflict too_large unsafe_redirect"),
    at("o3", "unsupported_host_api unsupported_format"), at("o10", "expired_catalog"), at("o11", "replayed_catalog"),
    at("o4", "init_failed"), at("o5", "revision_conflict"),
    at("o6", "channel_unconfigured"), at("o7", "unsupported_schema corrupt_config"), at("o8", "io_error file_in_use"),
    [["some_future_error", "o9"], ["constructor", "o9"], ["toString", "o9"], ["__proto__", "o9"], ["", "o9"]]);   // 原型键不得命中表项
  assert.equal(table.length, 25);
  for (const [code, key] of table) {
    const [baseText, label, action, intent] = R[key];
    /* v837：未收录的非空错误码随文案原样露出（排查有抓手）；空码在中心侧归一为 unavailable 后同样落兜底行露出；映射行文案不变 */
    const effCode = key === "o9" ? (code || "unavailable") : code;
    const text = key === "o9" && effCode ? baseText.replace(/。$/, "（" + effCode + "）。") : baseText;
    const { root, client, open } = makeFixture();
    open();
    client.emit({ type: "progress", operationId: "op-t", themeId: "snowtale", intent: "apply", seq: 1, stage: "failed", error: code });
    const box = errorBox(root, "snowtale"), retry = root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]');
    assert.equal(box.hidden, false, code);
    assert.equal(box.querySelector("[data-theme-error-text]").textContent, text, code + " 文案");
    assert.equal(retry.textContent, label, code + " 动作标签");
    assert.equal(retry.getAttribute("data-theme-error-action"), action, code + " 动作");
    assert.equal(retry.getAttribute("data-theme-error-intent"), intent, code + " intent");
  }
});

test("T04: master switch on an uninstalled theme downloads first and never shows 使用中 before the commit", () => {
  const { root, client, open } = makeFixture();
  open();
  assert.equal(master(root).checked, false);
  assert.equal(master(root).disabled, false);
  master(root).checked = true;
  root.dispatchEvent("change", master(root));
  const prepare = client.requests.find((r) => r.action === "theme-prepare");
  assert.ok(prepare, "未安装时开关触发 theme-prepare");
  assert.equal(prepare.payload.protocol, 1);
  assert.equal(prepare.payload.themeId, "snowtale");
  assert.equal(prepare.payload.intent, "apply");
  assert.equal(prepare.payload.expectedRevision, 1);
  assert.equal(prepare.payload.lang, "zh");
  assert.deepEqual(JSON.parse(JSON.stringify(prepare.payload.tokens)), { scene: { "env-sun": "#f6b73c" }, color: { "c-bg": { fallback: "#161616" } } });
  assert.equal(master(root).disabled, true, "操作进行中禁用");
  assert.equal(master(root).getAttribute("aria-busy"), "true");
  assert.equal(master(root).checked, false, "未提交成功前开关不显示为已启用");
  assert.notEqual(stateOf(root, "snowtale").textContent, "使用中", "未提交成功前不显示「使用中」");
  client.emit({ type: "progress", operationId: "op-t", themeId: "snowtale", intent: "apply", seq: 9, stage: "done" });
  assert.notEqual(stateOf(root, "snowtale").textContent, "使用中");
  client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" }, settings: { snowtale: {} } }));
  assert.equal(stateOf(root, "snowtale").textContent, "使用中");
  assert.equal(master(root).checked, true);
  assert.equal(master(root).disabled, false);
  assert.equal(master(root).getAttribute("aria-busy"), "false");
});

test("总开关关了再开（主题已下载未启用）：同样走 theme-prepare(apply)，不发 theme-apply——契约只许 theme-apply 保持当前值或切到原生，否则必回 invalid_config「操作失败」（2026-12-17 隔离宿主 #27）", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.0", latest: null, bytes: null, reclaimable: 0, shared: 0 }] }));
  assert.equal(applyBtn(root, "snowtale").textContent, "启用", "前置：已下载未启用");
  master(root).checked = true;
  root.dispatchEvent("change", master(root));
  assert.equal(client.applies.length, 0, "不发 theme-apply（候选把 activeThemeId 指向非原生主题，applyDoc 必拒）");
  const prepare = client.requests.filter((r) => r.action === "theme-prepare").at(-1);
  assert.ok(prepare, "走 theme-prepare：主进程对已安装锁核对→试用→提交");
  assert.equal(prepare.payload.intent, "apply");
  assert.equal(prepare.payload.themeId, "snowtale");
  assert.equal(master(root).checked, false, "提交前开关不显示为已启用");
  client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" }, settings: { snowtale: {} } }));
  assert.equal(master(root).checked, true, "快照确认后开关显示为已启用");
});

test("T04: switching back to native cancels this window's running operation before applying", () => {
  const { root, client, open } = makeFixture();
  open();
  client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" }, settings: { snowtale: {} } }));
  client.emit({ type: "progress", operationId: "op-run", themeId: "snowtale", intent: "update", seq: 1, stage: "download", received: 1, total: 9 });
  assert.equal(master(root).disabled, true, "操作进行中总开关禁用（§9.4.1）");
  /* 总开关禁用期间切回默认的入口是原生卡片「应用」：先取消本窗口该主题的操作，再 theme-apply 原生 */
  root.dispatchEvent("click", applyBtn(root, "builtin.native"));
  const cancel = client.requests.find((r) => r.action === "theme-cancel");
  assert.ok(cancel && JSON.stringify(cancel.payload) === JSON.stringify({ operationId: "op-run" }), "切回默认先取消本窗口该主题的操作");
  assert.equal(client.applies.length, 1, "随后 theme-apply 原生");
  assert.deepEqual(JSON.parse(JSON.stringify(client.applies[0].candidate.activeThemeIds)), []);
  assert.equal(client.applies[0].expected, 2);
});

test("reopening the panel restores running progress from theme-list operations", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ operations: [{ operationId: "op-9", themeId: "snowtale", intent: "apply", stage: "download", received: 40, total: 100, cancellable: true }] }));
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 40%", "重开面板按 operationId 恢复进度");
  client.emit({ type: "progress", operationId: "op-9", themeId: "snowtale", intent: "apply", seq: 2, stage: "download", received: 55, total: 100 });
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 55%");
});

test("removing the active theme switches back to native first and confirms before theme-remove", () => {
  const theme = { id: "snowtale", state: "installed", installedVersion: "1.0.0", bytes: { raw: 1434823, compressed: 312109 }, reclaimable: 1434823, shared: false, latest: null };
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [theme] }));
  client.publish(docV2({ revision: 3, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" }, settings: { snowtale: {} } }));
  const item = root.querySelector('[data-theme-menu-item="remove"]');
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  root.dispatchEvent("click", item);
  assert.equal(client.applies.length, 1, "删除当前主题先切回默认");
  assert.deepEqual(JSON.parse(JSON.stringify(client.applies[0].candidate.activeThemeIds)), []);
  assert.equal(client.requests.find((r) => r.action === "theme-remove"), undefined, "确认成功前不删除");
  assert.equal(stateOf(root, "snowtale").textContent, "正在切回默认…", "切回期间状态行说明正在做什么");
  client.applies[0].done({ ok: true, snapshot: docV2({ revision: 4 }) });
  client.publish(docV2({ revision: 4, activeThemeId: "builtin.native" }));
  assert.equal(stateOf(root, "snowtale").textContent, "正在准备删除…", "切回已确认但新目录未回来前仍不进入确认态");
  root.dispatchEvent("click", item);
  assert.equal(client.requests.find((r) => r.action === "theme-remove"), undefined, "目录未回来前再点也不删除");
  client.replyList(listingFixture({ themes: [theme] }));
  assert.match(stateOf(root, "snowtale").textContent, /^确认删除：可释放约 1\.4 MB$/, "确认前显示实际可释放大小（未压缩字节，一位小数）");
  assert.equal(item.textContent, "确认删除");
  root.dispatchEvent("click", item);
  const remove = client.requests.find((r) => r.action === "theme-remove");
  assert.ok(remove, "切回默认并确认成功后才删除");
  assert.equal(remove.payload.themeId, "snowtale");
});

test("菜单开着时 Escape 只关菜单并截住事件，不再冒泡关掉整个设置面板；没有菜单时放行（2026-12-17 隔离宿主 #21）", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.0", latest: null, bytes: null, reclaimable: 0, shared: 0 }] }));
  const esc = () => { const marks = { pd: false, sp: false }; root.events.get("keydown")({ key: "Escape", target: root, preventDefault() { marks.pd = true; }, stopPropagation() { marks.sp = true; } }); return marks; };
  const menuOpen = () => menuList(root, "snowtale").hidden === false;
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  assert.equal(menuOpen(), true);
  const first = esc();
  assert.equal(menuOpen(), false, "Escape 关菜单");
  assert.deepEqual(first, { pd: true, sp: true }, "菜单开着：事件被截住，设置面板收不到这下 Escape");
  const second = esc();
  assert.deepEqual(second, { pd: false, sp: false }, "菜单已关：Escape 放行，面板照常可关");
  assert.equal(errorBox(root, "snowtale").hidden, true);
  assert.equal(client.requests.some((r) => r.action === "theme-remove"), false);
  /* 键盘箭头在菜单项间移动的逻辑不受影响 */
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  assert.equal(menuOpen(), true);
  assert.equal(esc().sp, true, "再次打开后同样截住");
  /* Tab：菜单开着时先收菜单；焦点从菜单项回到 ⋯ 按钮后放行——默认移动把焦点带到卡片里的下一个控件，
   * 焦点圈不留豁口也不困住用户（P5 复审 2026-12-17：此前一律拦掉，键盘用户永远进不了菜单项） */
  const tab = (target, shiftKey) => { const marks = { pd: false }; root.events.get("keydown")({ key: "Tab", target, shiftKey: !!shiftKey, preventDefault() { marks.pd = true; }, stopPropagation() {} }); return marks; };
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  assert.equal(menuOpen(), true);
  assert.equal(root.querySelector('[data-theme-menu-item="check"]').focused, true, "打开即聚焦首个可见菜单项");
  assert.deepEqual(tab(root.querySelector('[data-theme-menu-item="check"]')), { pd: false }, "菜单项上按 Tab：收菜单、焦点回 ⋯ 按钮、不拦默认移动");
  assert.equal(menuOpen(), false, "Tab 关菜单");
  assert.equal(menuBtn(root, "snowtale").focused, true, "焦点回到 ⋯ 按钮");
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  assert.deepEqual(tab(menuBtn(root, "snowtale"), true), { pd: true }, "⋯ 按钮上 Shift+Tab（菜单开着）：同样先收菜单");
  assert.equal(menuOpen(), false);
  assert.deepEqual(tab(applyBtn(root, "snowtale")), { pd: false }, "菜单没开：Tab 不拦，照常走焦点圈");
  /* 方向键在可见项间循环，跳过隐藏的「更新并应用」（NodeList 没有 indexOf：此前在真浏览器里一按就抛 TypeError） */
  const item = (name) => root.querySelector(`[data-theme-menu-item="${name}"]`);
  const arrow = (target, key) => { const evt = { key, target, pd: false, preventDefault() { this.pd = true; } }; root.events.get("keydown")(evt); return evt; };
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  assert.equal(arrow(item("check"), "ArrowDown").pd, true);
  assert.equal(item("redownload").focused, true, "ArrowDown 落到下一个可见项");
  arrow(item("redownload"), "ArrowUp");
  assert.equal(item("check").focused, true, "ArrowUp 回到上一项");
  arrow(item("check"), "ArrowUp");
  assert.equal(item("remove").focused, true, "首项上 ArrowUp 循环到末项（跳过隐藏的更新项）");
  arrow(item("remove"), "ArrowDown");
  assert.equal(item("check").focused, true, "末项上 ArrowDown 循环回首项");
});

test("已关闭的中心不再响应迟到回执：关面板前发出的 theme-list 回执不会把重开后的分区画成「配置不可用」（2026-12-17 隔离宿主 #24）", () => {
  const { root, client, center } = makeFixture();
  assert.equal(center.open(), true, "首开：目录请求悬着未回");
  const stale = client.requests.find((r) => r.action === "theme-list");
  center.close();   /* 用户很快关掉面板 */
  const second = globalThis.__themeCenterCtx.zuThemeCreateCenter({ root, client, L: (zh) => zh, session: null, navigate() {} });
  assert.equal(second.open(), true, "重开：新中心绑定同一个分区节点");
  const fresh = client.requests.filter((r) => r.action === "theme-list" && r.done).at(-1);
  assert.notEqual(fresh, stale, "新中心自己又发了一笔目录请求");
  fresh.done(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.0", latest: null, bytes: null, reclaimable: 0, shared: 0 }] })); fresh.done = null;
  assert.equal(stateOf(root, "snowtale").textContent, "已下载");
  stale.done(listingFixture());   /* 旧中心那笔请求的回执这时才到（失焦窗口最长 5 s） */
  assert.equal(root.querySelector("[data-theme-status]").textContent, "配置已同步。", "不被旧回执改成「配置不可用或仍在加载」");
  assert.equal(root.querySelector("[data-theme-master]").disabled, false);
  assert.equal(stateOf(root, "snowtale").textContent, "已下载");
  assert.equal(applyBtn(root, "snowtale").disabled, false);
  assert.equal(menuBtn(root, "snowtale").disabled, false);
  second.close();
});

test("检查更新：在途有文字反馈且防重入；失败进错误区、「重试」仍是检查；已是最新在状态行说明", () => {
  const { root, client, open, center } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.0", latest: null, bytes: null, reclaimable: 0, shared: 0 }] }));
  const item = root.querySelector('[data-theme-menu-item="check"]');
  root.dispatchEvent("click", menuBtn(root, "snowtale")); root.dispatchEvent("click", item);
  assert.equal(stateOf(root, "snowtale").textContent, "检查中");
  assert.equal(applyBtn(root, "snowtale").disabled, true, "检查期间按钮禁用");
  assert.equal(menuBtn(root, "snowtale").disabled, true, "菜单同样禁用");
  root.dispatchEvent("click", menuBtn(root, "snowtale")); root.dispatchEvent("click", item);
  assert.equal(client.requests.filter((r) => r.action === "theme-check").length, 1, "防重入：不重复发请求");
  let req = client.requests.filter((r) => r.action === "theme-check").at(-1);
  req.done({ ok: false, error: "offline" }); req.done = null;
  assert.equal(errorBox(root, "snowtale").hidden, false, "检查失败不再静默");
  assert.match(errorBox(root, "snowtale").textContent, /离线/);
  assert.equal(stateOf(root, "snowtale").textContent, "已下载", "在途态解除");
  assert.equal(menuBtn(root, "snowtale").disabled, false);
  root.dispatchEvent("click", errorBox(root, "snowtale").querySelector("[data-theme-error-retry]"));
  req = client.requests.filter((r) => r.action === "theme-check" && r.done).at(-1);
  assert.ok(req, "「重试」重新检查");
  assert.equal(client.requests.some((r) => r.action === "theme-prepare"), false, "而不是去下载");
  req.done({ ok: true, current: "1.0.0", latest: { version: "1.0.0", sequence: 1 } }); req.done = null;
  assert.equal(errorBox(root, "snowtale").hidden, true, "检查成功清掉错误行");
  assert.equal(root.querySelector("[data-theme-status]").textContent, "已是最新版本。", "无新版不再毫无反馈");
  center.close();
});

test("卡片体积提示读目录 bytes，与「可释放约」同口径（sizeText）：不足 1 MiB 显示 KB；零字节与原生卡片不显示", () => {
  const theme = (bytes) => ({ id: "snowtale", state: "available", installedVersion: null, bytes, reclaimable: 0, shared: 0 });
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [theme({ raw: 1434823, compressed: 312109 })] }));
  assert.equal(root.querySelector('[data-theme-size="snowtale"]').textContent, "约 305 KB", "首包 312,109 B≈305 KB：此前四舍五入成「约 1 MB」，把下载量说大了三倍（P5 复审 2026-12-17）");
  client.emit({ type: "progress", operationId: "op-s", themeId: "snowtale", intent: "apply", seq: 1, stage: "done" });   // 操作终态触发重列
  client.replyList(listingFixture({ themes: [theme({ raw: 1434823, compressed: 1384383 })] }));
  assert.equal(root.querySelector('[data-theme-size="snowtale"]').textContent, "约 1.3 MB", "满 1 MiB 仍显示一位小数的 MB");
  assert.equal(root.querySelector('[data-theme-size="builtin.native"]').textContent, "", "原生卡片零资源，不显示体积");
  client.emit({ type: "progress", operationId: "op-s", themeId: "snowtale", intent: "apply", seq: 1, stage: "done" });   // 操作终态触发重列
  client.replyList(listingFixture({ themes: [theme({ raw: 0, compressed: 0 })] }));
  assert.equal(root.querySelector('[data-theme-size="snowtale"]').textContent, "", "零字节不显示体积");
});

test("他窗操作的终态：目录里已没有的进行中记录被清掉，卡片不再卡在「下载中」", () => {
  const { root, client, open, center } = makeFixture();
  open(listingFixture({ operations: [{ operationId: "op-b", themeId: "snowtale", intent: "apply", stage: "download", received: 50, total: 100 }] }));
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 50%", "别窗发起的下载进度来自目录");
  assert.equal(applyBtn(root, "snowtale").disabled, true);
  client.emit({ type: "progress", operationId: "op-b", themeId: "snowtale", intent: "apply", seq: 9, stage: "cancelled" });   // 重列
  client.replyList(listingFixture());   /* 别窗那笔已结束：目录里不再有 */
  assert.equal(stateOf(root, "snowtale").textContent, "", "不残留旧进度");
  assert.equal(applyBtn(root, "snowtale").disabled, false);
  center.close();
});

test("删除两段式：切回默认失败即撤销确认态，错误落在被删主题卡上", () => {
  const theme = { id: "snowtale", state: "active", installedVersion: "1.0.0", bytes: null, reclaimable: 1434823, shared: false, latest: null };
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [theme] }));
  client.publish(docV2({ revision: 3, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" }, settings: { snowtale: {} } }));
  const item = root.querySelector('[data-theme-menu-item="remove"]');
  root.dispatchEvent("click", menuBtn(root, "snowtale")); root.dispatchEvent("click", item);
  client.applies[0].done({ ok: false, error: "io_error" });
  assert.equal(stateOf(root, "snowtale").textContent, "使用中", "确认态已撤销：不再挂着「正在切回默认…」");
  assert.equal(item.textContent, "删除", "菜单项回到「删除」");
  assert.equal(errorBox(root, "snowtale").hidden, false, "错误归到被删主题");
  assert.match(errorBox(root, "snowtale").textContent, /文件系统错误/);
  assert.equal(errorBox(root, "builtin.native").hidden, true);
  root.dispatchEvent("click", menuBtn(root, "snowtale")); root.dispatchEvent("click", item);
  assert.equal(client.applies.length, 2, "下一次删除从头开始");
});

test("弹框内容标签严格配平；保存状态与「将我的修改合入最新草稿」随会话状态同步，点它等于重排；Tab 留在弹框里", () => {
  const html = ctx.zuThemeConfigHtml((zh) => zh, "SnowTale · 冬日物语");
  const stack = [], re = /<\/?([a-zA-Z][\w-]*)(?:[^>"']|"[^"]*"|'[^']*')*>/g; let m;
  while ((m = re.exec(html))) { if (m[0].startsWith("</")) assert.equal(stack.pop(), m[1].toLowerCase(), "结束标签与最近的开始标签配对"); else stack.push(m[1].toLowerCase()); }
  assert.deepEqual(stack, [], "所有标签闭合");
  assert.ok(html.includes("SnowTale · 冬日物语") && html.includes("将我的修改合入最新草稿"));
  assert.ok(ctx.zuThemeConfigHtml((_zh, en) => en, "T").includes("Merge my edits into the latest draft"), "英文文案");
  const world = dom.dialogWorld();
  const client = clientStub(docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" }, settings: { snowtale: {} } }));
  const root = world.adopt(dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-1")));
  const session = { statistics: null, status: () => ({}), openSettings() {}, closeSettings() {}, applySettingsEdit() {} };
  const center = ctx.zuThemeCreateCenter({ root, client, document: world.document, L: (zh) => zh, session, navigate() {} });
  assert.equal(center.open(), true); client.replyList(activeListing());
  root.dispatchEvent("click", root.querySelector('[data-theme-config="snowtale"]'));
  const dlg = dlgOf(world), close = dlg.querySelector("[data-theme-config-close]"), rebase = dlg.querySelector("[data-theme-config-rebase]"), status = dlg.querySelector("[data-theme-config-status]");
  assert.equal(rebase.hidden, true, "没有冲突时不显示合并按钮");
  assert.equal(status.textContent, "配置已同步。");
  /* 冲突：关总开关（草稿里选了原生、theme-apply 在途）时另一个窗口改了配置，回执判版本冲突 */
  const masterToggle = root.querySelector("[data-theme-master]"); masterToggle.checked = false;
  root.dispatchEvent("change", masterToggle);
  client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" }, settings: { snowtale: {} } }));
  assert.equal(rebase.hidden, true, "请求在途（正在保存…）：还没判冲突");
  client.applies.at(-1).done({ ok: false, error: "revision_conflict" });
  assert.ok(dlgOf(world) === dlg, "冲突不关弹框");
  assert.equal(rebase.hidden, false, "冲突时弹框里出现合并按钮");
  assert.match(status.textContent, /其他窗口已更改配置/);
  assert.equal(root.querySelector('[data-theme-action="rebase"]').hidden, false, "面板底部那份照旧");
  assert.ok(world.document.activeElement === close, "焦点仍在关闭按钮上");
  dlg.dispatchEvent("keydown", close, { key: "Tab", shiftKey: true });
  assert.ok(world.document.activeElement === rebase, "关闭按钮上 Shift+Tab 绕到末尾");
  dlg.dispatchEvent("keydown", rebase, { key: "Tab" });
  assert.ok(world.document.activeElement === close, "末尾 Tab 绕回开头");
  world.document.activeElement = root.querySelector("[data-theme-master]");
  dlg.dispatchEvent("keydown", rebase, { key: "Tab" });
  assert.ok(world.document.activeElement === close, "焦点在弹框外时 Tab 拉回弹框");
  dlg.dispatchEvent("keydown", close, { key: "a" });
  assert.ok(dlgOf(world) === dlg, "别的按键不关弹框");
  /* 焦点圈兜底：浏览器把焦点送出弹框（清单与它自己的 Tab 顺序不一致时）→ 拉回来 */
  dlg.dispatchEvent("focusout", close, { relatedTarget: root.querySelector("[data-theme-master]") });
  assert.ok(world.document.activeElement === close, "焦点被送出弹框时拉回开头");
  dlg.dispatchEvent("focusout", rebase, { relatedTarget: root.querySelector("[data-theme-master]"), shiftKey: true });
  assert.ok(world.document.activeElement === rebase, "Shift+Tab 方向被送出去时拉到末尾");
  dlg.dispatchEvent("focusout", close, { relatedTarget: null });
  assert.ok(world.document.activeElement === close, "焦点控件被换掉（relatedTarget 为空）时落回开头");
  rebase.focus(); dlg.dispatchEvent("focusout", close, { relatedTarget: rebase });
  assert.ok(world.document.activeElement === rebase, "弹框内部之间移动不受影响");
  dlg.dispatchEvent("click", rebase);
  assert.equal(rebase.hidden, true, "点合并：冲突解除");
  center.close();
  assert.ok(!dlgOf(world), "关面板即关弹框");
});

test("没有会话、或拿不到 document 时点「自定义配置」什么都不发生；已下载未启用的主题不显示按钮；面板里不再有平铺的设置槽", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.0", latest: null, bytes: null, reclaimable: 0, shared: 0 }] }));
  const btn = root.querySelector('[data-theme-config="snowtale"]');
  assert.equal(btn.hidden, true, "已下载未启用：不显示（只有使用中的主题打得开）");
  assert.ok(!root.querySelector("[data-theme-settings-slot]"), "面板里没有平铺的设置槽");
  root.dispatchEvent("click", btn);
  assert.deepEqual(client.requests.map((r) => r.action), ["theme-list"], "点它不发任何请求");
  /* 使用中但没有 document（被切片进隔离 VM 的环境）：静默不动 */
  const client2 = clientStub(docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" }, settings: { snowtale: {} } }));
  const root2 = dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-1"));
  const seen = [];
  const center2 = ctx.zuThemeCreateCenter({ root: root2, client: client2, L: (zh) => zh, navigate() {},
    session: { statistics: null, status: () => ({}), openSettings(el) { seen.push(el); }, closeSettings() {}, applySettingsEdit() {} } });
  assert.equal(center2.open(), true); client2.replyList(activeListing());
  const btn2 = root2.querySelector('[data-theme-config="snowtale"]');
  assert.equal(btn2.hidden, false);
  assert.doesNotThrow(() => root2.dispatchEvent("click", btn2));
  assert.deepEqual(seen, [], "拿不到 document 就不开弹框、也不向会话要表单");
  /* 没有会话（session = null）：同样静默 */
  const client3 = clientStub(docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" }, settings: { snowtale: {} } }));
  const world3 = dom.dialogWorld(), root3 = dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-1"));
  const center3 = ctx.zuThemeCreateCenter({ root: root3, client: client3, document: world3.document, L: (zh) => zh, session: null, navigate() {} });
  assert.equal(center3.open(), true); client3.replyList(activeListing());
  assert.doesNotThrow(() => root3.dispatchEvent("click", root3.querySelector('[data-theme-config="snowtale"]')));
  assert.ok(!dlgOf(world3));
  assert.ok(world3.made.length === 0, "没有会话：连弹框节点都不建（不是建了再靠 sync 撤掉——那会白跑一遍焦点进出）");
  center2.close(); center3.close();
});

test("弹框是 body 直挂的文档级节点：登记点齐全，且都单独成行带接线标记（常驻体积按标记行计，规格 §14）", () => {
  const src = (name) => fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8");
  const marked = (text) => text.split("\n").filter((line) => line.includes("zu-theme-wire") && line.includes("zu-theme-cfg"));
  const tooltips = src("01-git-and-doc-tooltips.js");
  assert.match(tooltips, /ZU_SET_CHILD_MODAL_SEL \+= ",\.zu-theme-cfg"; \/\* zu-theme-wire/, "子弹窗名单：开着时设置窗的 Escape 与焦点圈让位");
  assert.match(tooltips, /ZU_SET_OWN_DIALOG_SEL \+= ",\.zu-theme-cfg"; \/\* zu-theme-wire/, "自有弹窗名单：内层 role=dialog 不被当成宿主模态");
  for (const name of ["ZU_SET_CHILD_MODAL_SEL", "ZU_SET_OWN_DIALOG_SEL"]) {
    const lines = tooltips.split("\n");
    const defineIdx = lines.findIndex((line) => line.includes("var " + name + " = "));
    const wireIdx = lines.findIndex((line) => line.includes(name + " +=") && line.includes("zu-theme-cfg"));
    assert.ok(defineIdx >= 0, name + " 的定义行存在");
    assert.ok(wireIdx > defineIdx, name + " 的登记行必须跟在定义行之后——var 提升会让前置的 += 先在 undefined 上拼接、再被声明覆盖成死代码");
    assert.ok(!lines[defineIdx].includes("zu-theme-cfg"), name + " 的定义行不夹带登记");
  }
  assert.equal(marked(tooltips).length, 2);
  assert.match(src("00-ui-a-tokens-and-icons.js"), /ZU_UI_ROOTS\.push\("\.zu-theme-cfg"\); \/\* zu-theme-wire/, "设计 Token 根");
  assert.match(src("00-boot-state-i18n.js"), /querySelectorAll\("\.zu-theme-cfg"\)\.forEach\(function \(el\) \{ el\.remove\(\); \}\); \} catch \(e\) \{ \} \/\* zu-theme-wire/, "启动自清");
  const s06 = src("06-instance-dom-and-styles.js"), css = s06.slice(s06.indexOf("/* zu-theme-css-begin */"), s06.indexOf("/* zu-theme-css-end */"));
  assert.match(css, /\.zu-theme-cfg\{position:fixed;inset:0;z-index:var\(--zu-ui-z-modal,2147483647\);[^}]*-webkit-app-region:no-drag\}/, "样式在主题 CSS 块里（进 ui 桶），自带 no-drag，层级走 Token");
  assert.match(css, /\.zu-theme-cfg-card\{--theme-line:[^}]*\}/, "卡片声明表单用的主题变量");
  assert.match(src("05-perf-observe.js"), /ZU_PERF_OWN_UI_SEL \+= ",\.zu-theme-cfg"; \/\* zu-theme-wire/, "性能观测的自有 UI");
  assert.match(src("08-instance-bridge-and-subrate.js"), /if \(t\.closest\("\.zu-theme-cfg"\)\) return; \/\* zu-theme-wire/, "tip 外点豁免");
  assert.match(src("09-instance-settings-and-notes.js"), /inModal = inModal \|\| !!\(t && t\.closest && t\.closest\("\.zu-theme-cfg"\)\); \/\* zu-theme-wire/, "设置面板的「面板外」判定");
  const s10 = src("10-instance-subpanel-and-composer.js");
  assert.match(s10, /OWN_LAYER_SEL \+= ",\.zu-theme-cfg"; \/\* zu-theme-wire/, "自有全屏弹层");
  assert.match(s10, /if \(el && el\.closest && el\.closest\("\.zu-theme-cfg"\)\) return true; \/\* zu-theme-wire/, "盖住输入框不算被罩住");
  for (const [name, count] of [["00-ui-a-tokens-and-icons.js", 1], ["00-boot-state-i18n.js", 1], ["05-perf-observe.js", 1], ["08-instance-bridge-and-subrate.js", 1], ["09-instance-settings-and-notes.js", 1], ["10-instance-subpanel-and-composer.js", 2]]) {
    assert.equal(marked(src(name)).length, count, name + "：登记行数");
  }
});

test("⋯ 菜单登记进设置窗子弹窗名单：菜单开着时设置窗的 Escape 处理让位（同 .zu-ep-model-list 先例）", () => {
  const tooltips = fs.readFileSync(path.join(ROOT, "src/overlay/01-git-and-doc-tooltips.js"), "utf8");
  assert.match(tooltips, /ZU_SET_CHILD_MODAL_SEL \+= ",\.zu-theme-menu"; \/\* zu-theme-wire \*\//, "主题菜单在子弹窗名单里，否则设置窗的捕获期 Escape 先把面板关了");
  assert.equal(/ZU_SET_CHILD_MODAL_SEL = "[^"]*\.zu-theme-menu/.test(tooltips), false, "登记行单独成行并带接线标记：混进 234 B 的名单常量定义行又不带标记，常驻体积就漏计了（P5 复审 2026-12-17）");
});

test("first open with the native theme issues no theme network work beyond the local listing (T01)", () => {
  const { client, open } = makeFixture();
  open();
  assert.deepEqual(client.requests.map((r) => r.action), ["theme-list"]);
  assert.deepEqual(client.applies, []);
});

const dlgOf = (world) => world.body.children.find((c) => c.hasClass("zu-theme-cfg"));
const activeListing = () => listingFixture({ themes: [{ id: "snowtale", state: "active", installedVersion: "1.2.3", latest: null, bytes: { raw: 1434823, compressed: 332800 }, reclaimable: 0, shared: 0 }] });

test("自定义配置：按钮只在使用中的可下载主题卡片上出现（排在「使用中」右边）；点开＝body 上的弹框，设置槽经 session 下发；主题切回默认即关并撤表单", () => {
  const world = dom.dialogWorld();
  const client = clientStub(docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" }, settings: { snowtale: {} } }));
  const root = world.adopt(dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-1")));
  const seen = [];
  const session = { statistics: null, status: () => ({}), applySettingsEdit() {},
    openSettings(el) { seen.push(el); }, closeSettings() { seen.push(null); } };
  const center = ctx.zuThemeCreateCenter({ root, client, document: world.document, L: (zh) => zh, session, navigate() {} });
  assert.equal(center.open(), true);
  client.replyList(activeListing());
  assert.ok(!root.querySelector("[data-theme-settings-slot]"), "设置表单不再平铺在卡片下面");
  const btn = root.querySelector('[data-theme-config="snowtale"]');
  assert.ok(btn && btn.tagName === "button", "可下载主题的卡片有「自定义配置」按钮");
  assert.equal(btn.textContent, "自定义配置");
  assert.equal(btn.getAttribute("aria-haspopup"), "dialog");
  assert.deepEqual(btn.parent.children.filter((c) => c.tagName === "button").map((c) => c.getAttribute("data-theme-apply") ? "apply" : c.getAttribute("data-theme-config") ? "config" : c.getAttribute("data-theme-cancel") ? "cancel" : "menu"),
    ["apply", "config", "cancel", "menu"], "操作行顺序：使用中 → 自定义配置 → 取消（Theme Engine 3.1：本窗在途操作时才显示）→ ⋯");
  assert.equal(btn.hidden, false, "使用中的主题显示按钮");
  assert.ok(!root.querySelector('[data-theme-config="builtin.native"]'), "默认主题没有");
  assert.deepEqual(seen, [], "没点开之前不向会话要表单");
  root.dispatchEvent("click", btn);
  const dlg = dlgOf(world);
  assert.ok(dlg, "弹框挂在 body 上");
  assert.deepEqual([dlg.getAttribute("role"), dlg.getAttribute("aria-modal"), dlg.getAttribute("aria-label")], ["dialog", "true", "SnowTale · 冬日物语 · 自定义配置"]);
  const slot = dlg.querySelector("[data-theme-settings-slot]");
  assert.ok(seen[seen.length - 1] === slot, "弹框里的设置槽经 session 下发 ui 消息");
  assert.ok(slot.hasClass("zu-theme-settings"), "槽沿用原来的类名");
  const card = dlg.children[0];
  assert.ok(card.hasClass("zu-settings") && !card.hasClass("panel"), "卡片带 .zu-settings 吃面板作用域下的控件样式，不带 .panel（面板自身的定位与尺寸规则不命中）");
  assert.ok(world.document.activeElement === dlg.querySelector("[data-theme-config-close]"), "打开后焦点落在关闭按钮上");
  assert.equal(dlg.querySelector("[data-theme-config-status]").textContent, "配置已同步。", "保存状态在弹框底部也有一份");
  client.publish(docV2({ revision: 2, activeThemeId: "builtin.native" }));
  assert.ok(seen[seen.length - 1] === null, "换回默认主题：撤表单");
  assert.ok(!dlgOf(world), "弹框节点移除");
  assert.equal(btn.hidden, true, "不再是使用中的主题：按钮藏起");
  center.close();
});

test("关闭弹框先提交草稿再撤表单（✕／Escape／点遮罩、换主题、关面板同一条路）；弹框节点移除、焦点回到按钮；保存失败亮卡片错误行", () => {
  const world = dom.dialogWorld();
  const client = clientStub(docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" }, settings: { snowtale: { density: 340 } } }));
  const root = world.adopt(dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-1")));
  const order = []; let saveDone = null, draft = false;   // draft＝会话里有待落盘草稿（与会话真实现同型：没有草稿直接返回 false，不回调）
  const session = { statistics: null, status: () => ({}), openSettings() { order.push("open"); }, closeSettings() { order.push("close"); },
    applySettingsEdit(done) { order.push("apply"); if (!draft) return false; draft = false; saveDone = done; return true; } };
  const center = ctx.zuThemeCreateCenter({ root, client, document: world.document, L: (zh) => zh, session, navigate() {} });
  assert.equal(center.open(), true);
  client.replyList(activeListing());
  assert.deepEqual(order, [], "面板开着但没点开弹框：不向会话要表单，也不落盘");
  const btn = root.querySelector('[data-theme-config="snowtale"]');
  const openDlg = () => { root.dispatchEvent("click", btn); return dlgOf(world); };
  let dlg = openDlg();
  assert.deepEqual(order, ["open"], "表单在位期间不落盘（草稿随编辑流进会话）");
  dlg.dispatchEvent("click", dlg.querySelector("[data-theme-config-close]"));
  assert.deepEqual(order, ["open", "apply", "close"], "点 ✕：先提交草稿，再撤表单（2026-12-17 隔离宿主 #14 的口径不变）");
  assert.ok(!dlgOf(world), "弹框节点移除");
  assert.ok(world.document.activeElement === btn, "焦点回到「自定义配置」按钮");
  order.length = 0; draft = true; dlg = openDlg();
  dlg.dispatchEvent("keydown", dlg.querySelector("[data-theme-config-close]"), { key: "Escape" });
  assert.deepEqual(order, ["open", "apply", "close"], "Escape：同一条路");
  assert.equal(typeof saveDone, "function");
  saveDone = null; order.length = 0; dlg = openDlg(); dlg.dispatchEvent("click", dlg);   /* 点在遮罩上 */
  assert.deepEqual(order, ["open", "apply", "close"], "点遮罩：同样先走一遍提交");
  assert.equal(saveDone, null, "没有草稿时 applySettingsEdit 不回调");
  order.length = 0; draft = true; dlg = openDlg();
  client.publish(docV2({ revision: 2, activeThemeId: "builtin.native" }));   /* 主题切回原生 */
  assert.deepEqual(order, ["open", "apply", "close"], "换主题同样先提交草稿");
  assert.ok(!dlgOf(world));
  /* 关面板：弹框随之收起，草稿先落盘；保存失败的回执在面板关闭之后才到，错误留给下一次打开时显示 */
  client.publish(docV2({ revision: 3, activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" }, settings: { snowtale: { density: 340 } } }));   /* 又用回这个主题 */
  center.close(); assert.equal(center.open(), true); client.replyList(activeListing());
  order.length = 0; draft = true; dlg = openDlg(); center.close();
  assert.deepEqual(order, ["open", "apply", "close"], "关面板：弹框收起，草稿先落盘");
  saveDone({ ok: false, error: "io_error" });
  assert.equal(center.open(), true);
  client.replyList(activeListing());
  const row = root.querySelector('[data-theme-error="snowtale"]');
  assert.equal(row.hidden, false, "保存失败在主题卡片亮错误行");
  assert.match(row.textContent, /文件系统错误/);
  saveDone = null; order.length = 0;
  dlg = openDlg(); dlg.dispatchEvent("click", dlg);
  assert.deepEqual(order, ["open", "apply", "close"], "没有草稿时也走一遍提交，只是不回调");
  assert.equal(saveDone, null);
  center.close();
});

test("unsupported or corrupt config shows the reset repair entry instead of a dead panel", () => {
  const { root, client, open } = makeFixture();
  client.loadErr = "unsupported_schema";
  open();
  const box = errorBox(root, "snowtale") || root.querySelector("[data-theme-config-error]");
  const retry = root.querySelector("[data-theme-error-retry]");
  assert.ok(retry, "配置不可用仍给出修复动作");
  root.dispatchEvent("click", retry);
  assert.ok(client.requests.some((r) => r.action === "theme-reset-config"));
});

test("narrow screens stack the cards via CSS and every menu item is a real button (T23)", () => {
  const source = fs.readFileSync(path.join(ROOT, "src/overlay/06-instance-dom-and-styles.js"), "utf8");
  const begin = source.indexOf("/* zu-theme-css-begin */");
  const end = source.indexOf("/* zu-theme-css-end */");
  assert.ok(begin >= 0 && end > begin, "06 的主题 CSS 用 zu-theme-css 标记包住");
  const css = source.slice(begin, end);
  assert.match(css, /@media\s*\(max-width:\s*480px\)/, "窄屏规则存在");
  const narrow = css.slice(css.indexOf("@media (max-width:480px)"));
  assert.match(narrow, /1fr/, "窄屏卡片纵向堆叠");
  assert.match(css, /zu-theme-state[^}]*white-space:\s*normal/, "状态行允许换行");
  const { root } = makeFixture();
  for (const node of root.querySelectorAll("[data-theme-menu-item]")) assert.equal(node.tagName, "button");
});

/* 宿主预检用的世界桩：外部主题（zprism）节点可见即「前景冲突」，沿用现网「不可选」的行为。 */
function hostCtx(world) {
  const beam = { isConnected: true, checkVisibility: () => true, getBoundingClientRect: () => ({ width: 40, height: 20, right: 50, bottom: 30, left: 10, top: 10 }) };
  const document = { getElementById: (id) => (world.external === "conflict" && id === "zprism-beam" ? beam : null),
    documentElement: { getAttribute: () => null } };
  const window = { innerWidth: 1200, innerHeight: 800, matchMedia: () => ({ matches: false }) };
  const sandbox = vm.createContext({ setTimeout, clearTimeout, document, window });
  for (const name of CTX_FILES.concat(["05-theme-external.js"])) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), sandbox, { filename: name });
  }
  return sandbox;
}

test("外部主题前景冲突时禁用「应用」与总开关且点击不发请求；冲突消失后恢复（现网行为）", () => {
  const world = { external: "conflict" }, sandbox = hostCtx(world);
  const { root, client, center, open } = makeFixture({ ctx: sandbox });
  open();
  assert.equal(applyBtn(root, "snowtale").disabled, true, "外部主题冲突：不可选");
  assert.equal(master(root).disabled, true, "未启用时开关同样禁用");
  const clear = makeFixture({ ctx: hostCtx({ external: "none" }) });
  clear.open();
  assert.equal(applyBtn(root, "builtin.native").disabled, applyBtn(clear.root, "builtin.native").disabled, "原生卡片的禁用态与预检无关（已启用原生时本就禁用）");
  root.dispatchEvent("click", applyBtn(root, "snowtale"));
  master(root).checked = true; root.dispatchEvent("change", master(root));
  assert.equal(client.requests.some((r) => r.action === "theme-prepare"), false, "点击与开关都不得发起下载");
  world.external = "none";
  center.sync();
  assert.equal(applyBtn(root, "snowtale").disabled, false, "冲突消失后恢复可选");
  assert.equal(master(root).disabled, false);
  root.dispatchEvent("click", applyBtn(root, "snowtale"));
  assert.ok(client.requests.some((r) => r.action === "theme-prepare"), "恢复后照常发起应用");
});

test("场景运行出错：有上一个锁给「回滚」（theme-rollback），否则「回到默认」", () => {
  const active = docV2({ revision: 4, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d2" }, settings: { snowtale: {} } });
  const faulted = { state: "failed", lastFault: { themeId: "snowtale", code: "gpu_context" } };
  const first = makeFixture({ doc: active, sessionStatus: faulted });
  first.open();
  let box = errorBox(first.root, "snowtale");
  assert.equal(box.hidden, false, "包上报 fault 后错误区可见");
  assert.match(box.textContent, /场景运行出错/);
  const retry = first.root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]');
  assert.equal(retry.textContent, "停用", "首次应用没有上一个锁：回到默认");
  first.root.dispatchEvent("click", retry);
  assert.equal(first.client.applies.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(first.client.applies[0].candidate.activeThemeIds)), []);
  assert.equal(first.client.requests.some((r) => r.action === "theme-rollback"), false);
  const second = makeFixture({ doc: Object.assign({}, active, { previousLocks: { snowtale: { themeId: "snowtale", version: "1.0.1", digest: "d1" } } }), sessionStatus: faulted });
  second.open();
  box = errorBox(second.root, "snowtale");
  assert.equal(box.hidden, false);
  const rollback = second.root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]');
  assert.equal(rollback.textContent, "回滚", "有上一个锁：回滚");
  second.root.dispatchEvent("click", rollback);
  const req = second.client.requests.find((r) => r.action === "theme-rollback");
  assert.ok(req, "回滚走 theme-rollback");
  assert.equal(req.payload.protocol, 1);
  assert.equal(req.payload.expectedRevision, 4, "带当前 revision：别的窗口改过配置即 revision_conflict");
  assert.equal(second.client.applies.length, 0, "有上一个锁时不直接切原生");
  /* 已切回原生后，残留的 lastFault 不得再在该主题卡片上显示出错入口 */
  second.client.publish(docV2({ revision: 5, activeThemeId: "builtin.native", previous: { themeId: "snowtale", version: "1.0.1", digest: "d1" } }));
  assert.equal(errorBox(second.root, "snowtale").hidden, true);
});

test("删除确认区分共用依赖：与其他主题共用的对象标明保留；小于 1 MB 用 KB", () => {
  const mk = (reclaimable, shared) => listingFixture({ themes: [Object.assign({ id: "snowtale", state: "installed", installedVersion: "1.0.0" },
    { bytes: { raw: 934983, compressed: 209102 }, reclaimable, shared, latest: null })] });
  for (const [reclaimable, shared, pattern] of [[934983, true, /可释放约 913 KB，与其他主题共用的依赖会保留$/], [0, true, /^确认删除：可释放约 1 KB，与其他主题共用的依赖会保留$/]]) {
    const { root, client, open } = makeFixture();
    open(mk(reclaimable, shared));
    client.publish(docV2({ revision: 3, activeThemeId: "builtin.native" }));
    root.dispatchEvent("click", menuBtn(root, "snowtale"));
    root.dispatchEvent("click", root.querySelector('[data-theme-menu-item="remove"]'));
    assert.equal(stateOf(root, "snowtale").textContent, "正在准备删除…", "闲置主题：点击后先现取目录，期间不显示旧数字");
    client.replyList(mk(reclaimable, shared));
    assert.match(stateOf(root, "snowtale").textContent, pattern);
    assert.equal(client.requests.some((r) => r.action === "theme-remove"), false, "闲置主题也要二次确认");
  }
});

test("删除确认的目录必须现取：主题在用时取到的旧目录不拿来报可释放字节（2026-12-17 隔离宿主 #20）", () => {
  const fresh = { id: "snowtale", state: "installed", installedVersion: "1.0.0", bytes: { raw: 1434823, compressed: 312109 }, reclaimable: 1434823, shared: false, latest: null };
  const { root, client, open } = makeFixture();
  /* 面板打开时主题还在用：窗口持有全部对象，目录只剩 1 KB 可释放、且标共用 */
  open(listingFixture({ themes: [Object.assign({}, fresh, { state: "active", reclaimable: 1024, shared: true })] }));
  client.publish(docV2({ revision: 3, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d1" }, settings: { snowtale: {} } }));
  const item = root.querySelector('[data-theme-menu-item="remove"]');
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  root.dispatchEvent("click", item);
  client.applies[0].done({ ok: true, snapshot: docV2({ revision: 4 }) });
  client.publish(docV2({ revision: 4, activeThemeId: "builtin.native" }));
  assert.equal(stateOf(root, "snowtale").textContent, "正在准备删除…", "切回已确认、目录在途：不显示旧目录的数字");
  assert.match(stateOf(root, "snowtale").textContent, /准备删除/, "不是旧目录的「切回默认」文案");
  client.replyList(listingFixture({ themes: [fresh] }));
  assert.equal(stateOf(root, "snowtale").textContent, "确认删除：可释放约 1.4 MB", "按现取目录显示，不带共用说明");
  assert.equal(item.textContent, "确认删除");
  root.dispatchEvent("click", item);
  assert.ok(client.requests.find((r) => r.action === "theme-remove"), "现取目录回来并确认后才删除");
  assert.equal(client.requests.filter((r) => r.action === "theme-list").length, 2, "只现取一次");
});

test("删除前的目录取不到就撤销确认态：不显示旧数字、不删除、后续操作照常", () => {
  const theme = { id: "snowtale", state: "installed", installedVersion: "1.0.0", bytes: { raw: 1434823, compressed: 312109 }, reclaimable: 1434823, shared: false, latest: null };
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [theme] }));
  client.publish(docV2({ revision: 3, activeThemeId: "builtin.native" }));
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  root.dispatchEvent("click", root.querySelector('[data-theme-menu-item="remove"]'));
  const pending = client.requests.find((r) => r.action === "theme-list" && r.done);
  assert.ok(pending, "点击删除先现取目录");
  pending.done({ ok: false, error: "io_error" });
  pending.done = null;
  assert.equal(stateOf(root, "snowtale").textContent, "已下载", "取不到目录回到常态，不拿旧数字冒充");
  assert.equal(client.requests.some((r) => r.action === "theme-remove"), false);
  assert.equal(errorBox(root, "snowtale").hidden, true, "不冒充成卡片错误：那个「重试」会去应用主题");
  /* 再点一次重新现取，这次回来就进入确认态 */
  root.dispatchEvent("click", root.querySelector('[data-theme-menu-item="remove"]'));
  client.replyList(listingFixture({ themes: [theme] }));
  assert.equal(stateOf(root, "snowtale").textContent, "确认删除：可释放约 1.4 MB");
});

test("P5 存储读失败（io_error）的载入错误：默认卡片给「文件系统错误。重试」，不引导重置；重试＝重读快照", () => {
  /* 真实形态：载入错误时没有快照（草稿未开）；客户端自带的有界重试（20×1.2s）早已停 */
  const { root, client, open, center } = makeFixture();
  const starts = [];
  client.start = () => { starts.push(1); client.requests.push({ action: "theme-get", payload: { protocol: 1 }, done: null }); };
  client.current = null;
  client.loadErr = "io_error";
  open();
  const box = errorBox(root, "builtin.native");
  assert.equal(box.hidden, false, "默认卡片显示错误区");
  assert.match(box.textContent, /文件系统错误。/);
  assert.match(box.textContent, /重试$/);
  assert.equal(box.querySelector("[data-theme-error-retry]").getAttribute("data-theme-error-action"), "prepare");
  assert.equal(root.querySelector("[data-theme-master]").disabled, true, "没有配置时控件仍禁用");
  assert.doesNotMatch(root.querySelector("[data-theme-status]").textContent, /加载/, "不再只说「仍在加载」");
  assert.equal(errorBox(root, "snowtale").hidden, true, "只显示在默认卡片");
  root.dispatchEvent("click", box.querySelector("[data-theme-error-retry]"));
  assert.equal(starts.length, 1, "重试＝重读快照");
  assert.equal(client.requests.filter((r) => r.action === "theme-reset-config").length, 0, "io_error 不触发重置配置");
  assert.equal(client.requests.filter((r) => r.action === "theme-prepare").length, 0, "没有配置时不发 prepare");
  /* 重读成功：快照落地，错误区收起、控件可用 */
  client.loadErr = null;
  client.publish(docV2({ revision: 3 }));
  center.sync();
  assert.equal(errorBox(root, "builtin.native").hidden, true);
  assert.equal(root.querySelector("[data-theme-master]").disabled, false);
});

test("菜单项上按 Escape：关菜单后焦点回到本卡片的 ⋯ 按钮，不落在已隐藏的菜单项上；焦点在菜单之外时不抢（P5 键盘复审 2026-12-17）", () => {
  const { root, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.0", latest: null, bytes: null, reclaimable: 0, shared: 0 }] }));
  const escOn = (target) => { const evt = { key: "Escape", target, pd: false, sp: false, preventDefault() { this.pd = true; }, stopPropagation() { this.sp = true; } }; root.events.get("keydown")(evt); return evt; };
  const item = root.querySelector('[data-theme-menu-item="check"]');
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  assert.equal(item.focused, true, "打开即聚焦首个可见菜单项");
  const first = escOn(item);
  assert.deepEqual({ pd: first.pd, sp: first.sp }, { pd: true, sp: true }, "事件照旧截住");
  assert.equal(menuList(root, "snowtale").hidden, true, "菜单关了");
  assert.equal(menuBtn(root, "snowtale").focused, true, "焦点回到 ⋯ 按钮（真机上此前落在 body：下一下 Tab 从页面头上重新开始）");
  /* ⋯ 按钮上（菜单开着）按 Escape：同样收菜单，焦点留在按钮上 */
  menuBtn(root, "snowtale").focused = false;
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  escOn(menuBtn(root, "snowtale"));
  assert.equal(menuList(root, "snowtale").hidden, true);
  assert.equal(menuBtn(root, "snowtale").focused, true, "按钮上按 Escape 焦点留在按钮");
  /* 焦点在菜单之外（总开关）时只关菜单，不把焦点拽走 */
  menuBtn(root, "snowtale").focused = false;
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  escOn(master(root));
  assert.equal(menuList(root, "snowtale").hidden, true, "菜单关了");
  assert.equal(menuBtn(root, "snowtale").focused, false, "焦点原在别处：不抢");
});

test("版本号写在体积行前面，「查看版本」已取消（2026-12-20）：已装版本优先，其次检查更新／目录给的最新版本；都不知道就只写体积", () => {
  const { root, client, open, center } = makeFixture();
  const theme = (o) => Object.assign({ id: "snowtale", state: "installed", installedVersion: "1.0.0", latest: null, bytes: { raw: 1434823, compressed: 327680 }, reclaimable: 0, shared: 0 }, o);
  const size = () => root.querySelector('[data-theme-size="snowtale"]').textContent;
  const relist = (t) => { client.emit({ type: "progress", operationId: "op-s", themeId: "snowtale", intent: "apply", seq: 1, stage: "done" }); client.replyList(listingFixture({ themes: [t] })); };
  open(listingFixture({ themes: [theme({})] }));
  assert.equal(size(), "1.0.0 · 约 320 KB", "已装版本写在体积前面");
  assert.equal(stateOf(root, "snowtale").textContent, "已下载", "状态行不再承担显示版本");
  assert.ok(!root.querySelector('[data-theme-menu-item="version"]'), "菜单里没有「查看版本」");
  assert.doesNotMatch(root.textContent, /查看版本/);
  relist(theme({ state: "available", installedVersion: null }));
  assert.equal(size(), "约 320 KB", "未安装、也没查过更新：不知道版本就只写体积");
  root.dispatchEvent("click", menuBtn(root, "snowtale")); root.dispatchEvent("click", root.querySelector('[data-theme-menu-item="check"]'));
  client.requests.filter((r) => r.action === "theme-check" && r.done).at(-1).done({ ok: true, current: null, latest: { version: "1.1.0", sequence: 7 } });
  assert.equal(size(), "1.1.0 · 约 320 KB", "检查更新查到的最新版本写在体积前面");
  relist(theme({ state: "available", installedVersion: null, latest: { version: "1.2.0", sequence: 8 } }));
  assert.equal(size(), "1.2.0 · 约 320 KB", "目录说有更新：同 updatable 的取值顺序");
  relist(theme({ bytes: null }));
  assert.equal(size(), "1.0.0", "有版本没有体积（旧目录不带 bytes）：只写版本号，格式与带体积时一致");
  relist(theme({ state: "available", installedVersion: null, bytes: null }));
  assert.equal(size(), "1.1.0", "未安装、体积不明，但检查更新说过最新是 1.1.0：仍写它");
  center.close();
  /* 全新的客户端（没有检查更新的记忆）：版本、体积都不知道 → 整行不显示 */
  const fresh = makeFixture();
  fresh.open(listingFixture({ themes: [theme({ state: "available", installedVersion: null, bytes: null })] }));
  assert.equal(fresh.root.querySelector('[data-theme-size="snowtale"]').textContent, "", "版本、体积都不知道：不显示这一行");
  fresh.center.close();
});
test("原生卡片的缩略图位与 SnowTale 缩略图同框同尺寸（共用 .zu-theme-thumb），不再是一块空白", () => {
  const { root } = makeFixture();
  const card = root.querySelector('[data-theme-card="builtin.native"]');
  const thumb = card.children.find((c) => c.hasClass("zu-theme-thumb"));
  assert.ok(thumb, "原生卡片有缩略图位");
  assert.equal(thumb.hasClass("zu-thumb-native"), true, "原生位只有虚线框＋一条示意条");
  assert.equal(thumb.children.length, 0, "位内不再放没有样式的空节点");
  assert.equal(thumb.getAttribute("aria-hidden"), "true");
  const snow = root.querySelector('[data-theme-card="snowtale"]');
  assert.equal(snow.children.find((c) => c.hasClass("zu-thumb-native")), undefined, "SnowTale 卡片仍是真图");
  const styles = fs.readFileSync(path.join(ROOT, "src/overlay/06-instance-dom-and-styles.js"), "utf8");
  assert.ok(/& \.zu-theme-thumb,\.zu-thumb-native\{width:100%;aspect-ratio:5\/2;border-radius:6px;border:1px solid var\(--theme-line\)\}/.test(styles), "两种缩略图共用一个尺寸框");
  assert.ok(/& \.zu-thumb-native\{display:block;border-style:dashed;background:linear-gradient\(var\(--theme-line\),var\(--theme-line\)\) 50% 50%\/76% 12px no-repeat\}/.test(styles), "原生位：虚线框＋居中的示意条");
});

test("主题分区 CSS：贴底条吸底时盖住滚动容器内边距、⋯ 菜单锚定在操作行下方右对齐；表单栅格样式不再占插件常驻体积（P5 视觉复审 2026-12-17）", () => {
  const styles = fs.readFileSync(path.join(ROOT, "src/overlay/06-instance-dom-and-styles.js"), "utf8");
  /* D1：bottom:-1px 只贴到内容盒边，滚动容器 20px 的 padding-bottom 里继续露出表单内容；同 .zu-ep-footer 的 -20/-20 手法 */
  assert.ok(/padding:0 16px 20px;box-sizing:border-box\}"/.test(styles), "编辑卡片底部留 20px，与贴底条的负外边距配平（滚到底时条下方不多出空白）");
  assert.ok(/& \.zu-theme-actions\{position:sticky;bottom:-20px;z-index:1;[^}]*margin:16px -16px -20px;padding:12px 16px 20px;/.test(styles), "贴底条吸到滚动容器底边并盖住 20px 内边距；下内边距 20px 让文字避开滚动容器的底部渐隐遮罩");
  assert.ok(/& \.zu-theme-actions\{[^}]*background:inherit\}/.test(styles), "条底色继承卡片的不透明底（半透明会透出底下滚动的内容）");
  /* D4：菜单没有 top/left/right，落点跟着行内静态位置走 */
  assert.ok(/& \.zu-theme-row\{[^}]*position:relative/.test(styles), "操作行是菜单的定位基准");
  assert.ok(/& \.zu-theme-menu\{position:absolute;[^}]*top:calc\(100% \+ 4px\);right:0;/.test(styles), "菜单挂在操作行正下方、右缘对齐 ⋯ 按钮");
  assert.equal(/\.zu-theme-menu\{[^}]*margin:4px 0 0/.test(styles), false, "不再用外边距把菜单从静态位置往下推");
  /* D7：表单的栅格／伙伴卡／底条样式是包内容（21-settings-ui.js 随表单注入），不进 ui 桶 */
  for (const cls of ["zu-theme-grid", "zu-grid-weather", "zu-grid-buddies", "zu-grid-advanced", "zu-theme-plows", "zu-row-range", "zu-row-checkbox", "zu-row-select", "zu-theme-section", "zu-settings-row"]) {
    assert.equal(styles.includes("." + cls), false, cls + " 的样式应随包分发，不该在插件样式里");
  }
});

/* ---------- 2026-12-19 SnowFX v2.1 R2 验收演练里撞出的面板行为 ---------- */
const activeDoc = (version, revision = 2) => docV2({ revision, activeThemeId: "snowtale", lock: { themeId: "snowtale", version, digest: "d-" + version }, settings: { snowtale: {} } });
const themeListing = (state, version, latest) => listingFixture({ themes: [{ id: "snowtale", state, installedVersion: version, latest, bytes: null, reclaimable: 0, shared: 0 }] });
function clickCheck(root, client) {
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  root.dispatchEvent("click", root.querySelector('[data-theme-menu-item="check"]'));
  return client.requests.filter((r) => r.action === "theme-check" && r.done).at(-1);
}
const statusLine = (root) => root.querySelector("[data-theme-status]").textContent;

test("「可更新」按数值逐段比版本：目录里的版本比已装的低时不标、不给「更新并应用」，检查后说已是最新（此前字符串不等就标，点更新被主进程按「已是最新」原地保持；2026-12-19 隔离实例）", () => {
  const { root, client, open } = makeFixture();
  open(themeListing("active", "1.2.10", null));
  client.publish(activeDoc("1.2.10"));
  const check = (latest) => { const req = clickCheck(root, client); assert.ok(req); req.done({ ok: true, current: "1.2.10", latest }); req.done = null; };
  check({ version: "1.2.9", sequence: 9 });   /* 比已装的 1.2.10 低 */
  assert.equal(stateOf(root, "snowtale").textContent, "使用中", "目录版本更低：不标可更新");
  assert.equal(root.querySelector('[data-theme-menu-item="update"]').hidden, true, "「更新并应用」不出现");
  assert.equal(statusLine(root), "已是最新版本。", "检查后如实说已是最新");
  check({ version: "1.3.0", sequence: 12 });
  assert.ok(stateOf(root, "snowtale").textContent.startsWith("使用中 · 可更新"), "确实有更新的版本才标");
  assert.equal(root.querySelector('[data-theme-menu-item="update"]').hidden, false);
  check({ version: "1.2.10", sequence: 13 });
  assert.equal(stateOf(root, "snowtale").textContent, "使用中", "同版本不标");
  check("1.10.0");   /* 主进程只给 x.y.z；别的形状不算更新 */
  assert.equal(stateOf(root, "snowtale").textContent, "使用中");
});

test("重开面板沿用同一客户端上一次「检查更新」的结果：theme-list 还没回来时就标「可更新」（失焦窗口取件最长 5s，此前要再点一次检查；2026-12-19 隔离实例）", () => {
  const { center, root, client, open } = makeFixture();
  open(themeListing("active", "1.0.0", null));
  client.publish(activeDoc("1.0.0"));
  const req = clickCheck(root, client);
  req.done({ ok: true, current: "1.0.0", latest: { version: "1.0.1", sequence: 3 } }); req.done = null;
  assert.ok(stateOf(root, "snowtale").textContent.startsWith("使用中 · 可更新"), "前置：检查后标可更新");
  /* 关面板（中心销毁）再开：同一个客户端、新的面板 DOM；theme-list 的回执先不回 */
  center.close();
  const session = { statistics: null, status: () => ({ state: "idle" }), openSettings() {}, closeSettings() {}, applySettingsEdit() {} };
  const root2 = dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-2"));
  const reopened = ctx.zuThemeCreateCenter({ root: root2, client, L: (zh) => zh, session });
  assert.equal(reopened.open(), true);
  assert.ok(stateOf(root2, "snowtale").textContent.startsWith("使用中 · 可更新"), "重开后立即沿用上次检查结果，不等目录");
  assert.equal(root2.querySelector('[data-theme-menu-item="update"]').hidden, false);
  client.replyList(themeListing("active", "1.0.0", { version: "1.0.1", sequence: 3 }));
  assert.ok(stateOf(root2, "snowtale").textContent.startsWith("使用中 · 可更新"), "目录回来后一致");
  /* 装好新版后旧结果自然失效（目录随更新的终态重取）；换一个客户端（页面重载后的新客户端）不沿用 */
  client.publish(activeDoc("1.0.1", 3));
  client.emit({ type: "progress", operationId: "op-u", themeId: "snowtale", intent: "update", seq: 4, stage: "done", cancellable: false });
  client.replyList(themeListing("active", "1.0.1", null));
  assert.equal(stateOf(root2, "snowtale").textContent, "使用中", "已装版本追上：不再标");
  assert.equal(root2.querySelector('[data-theme-menu-item="update"]').hidden, true);
  const fresh = clientStub(activeDoc("1.0.0"));
  const root3 = dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-3"));
  const other = ctx.zuThemeCreateCenter({ root: root3, client: fresh, L: (zh) => zh, session });
  assert.equal(other.open(), true);
  assert.equal(stateOf(root3, "snowtale").textContent, "使用中", "没检查过的客户端不凭空标可更新");
});

test("切回原生时，刚发出、主进程还没取走的 theme-prepare 也按主题取消（面板此时拿不到 operationId；不取消的话更新会在后台走到提交才失败、卡片误报「配置已被其他窗口修改」；2026-12-19 隔离实例）", () => {
  const { root, client, open } = makeFixture();
  open(themeListing("active", "1.0.0", { version: "1.0.1", sequence: 3 }));
  client.publish(activeDoc("1.0.0"));
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  root.dispatchEvent("click", root.querySelector('[data-theme-menu-item="update"]'));
  const prepare = client.requests.filter((r) => r.action === "theme-prepare").at(-1);
  assert.equal(prepare.payload.intent, "update");
  assert.equal(stateOf(root, "snowtale").textContent, "正在应用", "请求在途、还没有 operationId");
  client.requests.length = 0;
  root.dispatchEvent("click", applyBtn(root, "builtin.native"));
  const cancel = client.requests.find((r) => r.action === "theme-cancel");
  assert.ok(cancel, "请求在途也发取消");
  assert.deepEqual(JSON.parse(JSON.stringify(cancel.payload)), { themeId: "snowtale" }, "按主题取消（没有 operationId 可给）");
  assert.equal(client.applies.length, 1, "随后 theme-apply 原生");
  /* 迟到的受理回执与终态进度：域回 cancelled，不进错误区 */
  prepare.done({ ok: true, operationId: "op-late" }); prepare.done = null;
  client.emit({ type: "progress", operationId: "op-late", themeId: "snowtale", intent: "update", seq: 2, stage: "cancelled", cancellable: false });
  assert.equal(errorBox(root, "snowtale").hidden, true, "被自己取消的更新不进错误区");
  assert.ok(stateOf(root, "snowtale").textContent.startsWith("使用中 · 可更新"), "取消后不留「正在应用」的在途文案（切原生的回执由 theme-apply 自己确认）");
});

test("域判「目录不比已装新」的更新以 done 收尾并带 detail.same：摘掉过期的「可更新」、状态行说已是最新（比如检查过之后源站撤回了发布；此前点了没反应）", () => {
  const { root, client, open } = makeFixture();
  open(themeListing("active", "1.0.0", null));
  client.publish(activeDoc("1.0.0"));
  const req = clickCheck(root, client);
  req.done({ ok: true, current: "1.0.0", latest: { version: "1.0.1", sequence: 3 } }); req.done = null;
  assert.ok(stateOf(root, "snowtale").textContent.startsWith("使用中 · 可更新"), "前置：检查后标可更新");
  client.emit({ type: "progress", operationId: "op-same", themeId: "snowtale", intent: "update", seq: 3, stage: "done", detail: { same: true }, cancellable: false });
  client.replyList(themeListing("active", "1.0.0", null));
  assert.equal(stateOf(root, "snowtale").textContent, "使用中", "过期的检查结果被摘掉");
  assert.equal(root.querySelector('[data-theme-menu-item="update"]').hidden, true);
  assert.equal(statusLine(root), "已是最新版本。");
  assert.equal(errorBox(root, "snowtale").hidden, true, "不进错误区");
});

test("重开面板、目录还没回来那一拍：非活动的已装主题不凭记住的检查结果冒出「更新并应用」（卡片这时还显示「☁ 应用」）；目录回来后才标", () => {
  const { center, root, client, open } = makeFixture();
  open(themeListing("installed", "1.0.0", null));
  const req = clickCheck(root, client);
  req.done({ ok: true, current: "1.0.0", latest: { version: "1.0.1", sequence: 3 } }); req.done = null;
  assert.ok(stateOf(root, "snowtale").textContent.startsWith("已下载 · 可更新"), "前置");
  center.close();
  const session = { statistics: null, status: () => ({ state: "idle" }), openSettings() {}, closeSettings() {}, applySettingsEdit() {} };
  const root2 = dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-2"));
  const reopened = ctx.zuThemeCreateCenter({ root: root2, client, L: (zh) => zh, session });
  assert.equal(reopened.open(), true);
  assert.equal(stateOf(root2, "snowtale").textContent, "", "目录未回：状态行空");
  assert.equal(root2.querySelector('[data-theme-menu-item="update"]').hidden, true, "目录未回：不出「更新并应用」");
  /* Theme Engine 3.1 R2：检查更新成功后多了一次重列（给关掉的那个面板发的，回执到了也不采信）——这里回最后一条在途的列表请求 */
  const pendingList = client.requests.filter((r) => r.action === "theme-list" && r.done).at(-1);
  pendingList.done(themeListing("installed", "1.0.0", null)); pendingList.done = null;
  assert.ok(stateOf(root2, "snowtale").textContent.startsWith("已下载 · 可更新"), "目录回来后沿用记住的检查结果");
  assert.equal(root2.querySelector('[data-theme-menu-item="update"]').hidden, false);
});

/* ---------- #994 复审 T1：列表失败与乱序 ---------- */
/* 假时钟＋可控回执队列：列表请求的新旧、失败、乱序由用例逐笔回（replyList 先来先服务，回不出乱序）。
 * 事件口径：只有终态进度（done／cancelled）触发重列，进行中的进度事件只同步显示。 */
function clockCtx() {
  let seq = 0, now = 0;
  const timers = new Map();
  const c = vm.createContext({
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
  });
  c.__tcPending = () => Array.from(timers.values()).map((t) => t.at - now).sort((a, b) => a - b);
  c.__tcAdvance = (ms) => { now += ms; for (const [id, t] of Array.from(timers)) if (t.at <= now) { timers.delete(id); t.fn(); } };
  for (const name of CTX_FILES) vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), c, { filename: name });
  return c;
}
function listHarness() {
  const clock = clockCtx();
  const fx = makeFixture({ ctx: clock });
  const lists = () => fx.client.requests.filter((r) => r.action === "theme-list");
  const inflightLists = () => lists().filter((r) => r.done);
  const reply = (req, result) => { assert.ok(req && req.done, "这笔 theme-list 还没回过"); req.done(result); req.done = null; };
  return Object.assign(fx, { clock, lists, inflightLists, reply });
}
const availTheme = (mb) => ({ id: "snowtale", state: "available", installedVersion: null, bytes: { raw: mb * 1048576, compressed: mb * 1048576 }, reclaimable: 0, shared: 0 });
const runOp = (operationId, stage, extra) => Object.assign({ operationId, themeId: "snowtale", intent: "apply", stage, received: 40, total: 100, cancellable: true }, extra || {});
const prog = (operationId, stage, received, seq) => ({ type: "progress", operationId, themeId: "snowtale", intent: "apply", seq: seq || 1, stage, received, total: 100, cancellable: true });
const sizeOf = (root) => root.querySelector('[data-theme-size="snowtale"]').textContent;

test("列表失败不伪造完成：receipt_timeout／unavailable／成功但缺 operations 都不清进行中记录；仍有活动操作就按既有 2 s 节拍有界重试、至多一个定时器，连续取不到权威表后停表且可恢复；权威成功空表才清理；关闭后无新请求", () => {
  const { center, root, client, clock, lists, inflightLists, reply } = listHarness();
  assert.equal(center.open(), true);
  reply(lists()[0], listingFixture({ themes: [availTheme(6)], operations: [runOp("op-a", "download", { received: 40 })] }));
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 40%");
  assert.equal(applyBtn(root, "snowtale").disabled, true);
  assert.deepEqual(clock.__tcPending(), [2000], "有进行中操作：一拍 2 s 轮询");
  clock.__tcAdvance(2000);
  assert.equal(lists().length, 2, "到点重列");
  reply(lists()[1], { ok: false, error: "receipt_timeout" });
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 40%", "回执超时不是「操作已结束」");
  assert.equal(applyBtn(root, "snowtale").disabled, true, "不因列表失败把按钮放出来");
  assert.deepEqual(clock.__tcPending(), [2000], "失败后沿用既有节拍重试，且只有一个定时器");
  clock.__tcAdvance(2000);
  reply(lists()[2], { ok: false, error: "unavailable" });
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 40%", "不可用同样不伪造完成");
  assert.deepEqual(clock.__tcPending(), [2000], "第二次失败仍在有界重试内");
  clock.__tcAdvance(2000);
  reply(lists()[3], { ok: true, themes: [availTheme(6)], catalog: null, channel: null });   /* 成功但缺 operations：没有权威操作表；catalog／channel 为 null 是合法可选字段 */
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 40%", "成功回执不带 operations 不是权威空表：不清进行中记录");
  assert.equal(applyBtn(root, "snowtale").disabled, true);
  assert.deepEqual(clock.__tcPending(), [], "连续三次取不到权威操作表：停表，不再自动重试");
  client.emit(prog("op-a", "download", 90, 2));
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 90%", "停表期间实时进度照常显示");
  /* 可恢复：终态进度照常触发重列；成功回执重置失败计数——之后再失败一次仍进有界重试 */
  client.emit(prog("op-a", "done", 100, 3));
  assert.equal(inflightLists().length, 1, "终态事件触发新的列表请求");
  reply(lists()[4], listingFixture({ themes: [availTheme(6)], operations: [runOp("op-b", "download", { received: 10 })] }));
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 10%", "终态 op-a 留在账上，新操作按权威表进入");
  assert.deepEqual(clock.__tcPending(), [2000]);
  clock.__tcAdvance(2000);
  reply(lists()[5], { ok: false, error: "receipt_timeout" });
  assert.deepEqual(clock.__tcPending(), [2000], "失败计数已随上一次成功重置：又从有界重试的头一拍开始");
  /* 权威成功空表才清理 */
  clock.__tcAdvance(2000);
  reply(lists()[6], listingFixture({ themes: [availTheme(6)], operations: [] }));
  assert.equal(stateOf(root, "snowtale").textContent, "", "权威成功空表：操作已在他处结束，清掉");
  assert.equal(applyBtn(root, "snowtale").disabled, false);
  assert.deepEqual(clock.__tcPending(), []);
  center.close();
  const sent = lists().length;
  clock.__tcAdvance(20000);
  assert.equal(lists().length, sent, "关闭后不再发列表请求");
  assert.deepEqual(clock.__tcPending(), [], "关闭后不留定时器");
});

test("多笔重列同时在途、先回新再回旧：旧回执不覆盖新目录、不清掉新目录里的进度、不另起轮询", () => {
  const { center, root, client, clock, lists, inflightLists, reply } = listHarness();
  center.open();   /* 首笔目录请求在途 */
  client.emit(prog("op-x", "done", 100, 2));      /* 终态事件各触发一笔重列 */
  client.emit(prog("op-y", "cancelled", 100, 2));
  assert.equal(inflightLists().length, 3, "三笔同时在途");
  reply(lists()[0], listingFixture({ themes: [availTheme(1)] }));
  assert.equal(sizeOf(root), "约 1.0 MB");
  reply(lists()[2], listingFixture({ themes: [availTheme(2)], operations: [runOp("op-z", "download", { received: 80 })] }));   /* 最新的先回：他窗有一笔在下载 */
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 80%");
  assert.equal(sizeOf(root), "约 2.0 MB");
  assert.deepEqual(clock.__tcPending(), [2000]);
  reply(lists()[1], listingFixture({ themes: [availTheme(6)] }));   /* 较旧的后到：快照早于 op-z，目录也更旧 */
  assert.equal(sizeOf(root), "约 2.0 MB", "旧回执不得覆盖新目录");
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 80%", "旧回执不得清掉新目录里才有的进度");
  assert.equal(applyBtn(root, "snowtale").disabled, true, "按钮状态不被旧回执改写");
  assert.deepEqual(clock.__tcPending(), [2000], "旧回执不另起定时器");
  center.close();
  assert.deepEqual(clock.__tcPending(), [], "关闭后不留定时器");
});

test("列表请求发出之后才到的实时进度，不被这笔请求带回的旧快照清掉，也不被它复活成进行中", () => {
  const { center, root, client, lists, reply } = listHarness();
  assert.equal(center.open(), true);
  client.emit(prog("op-z", "download", 30, 1));   /* 请求发出之后才到的实时进度 */
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 30%");
  reply(lists()[0], listingFixture({ themes: [availTheme(6)], operations: [] }));   /* 这笔的快照早于 op-z：表里没有它 */
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 30%", "旧快照不丢掉请求之后的实时进度");
  assert.equal(applyBtn(root, "snowtale").disabled, true);
  center.close();
  const b = listHarness();
  assert.equal(b.center.open(), true);
  b.client.emit(prog("op-z", "download", 30, 1));
  b.client.emit(prog("op-z", "done", 100, 2));   /* 终态事件自己再触发一笔重列，两笔都还没回 */
  assert.equal(stateOf(b.root, "snowtale").textContent, "");
  reply(b.lists()[0], listingFixture({ themes: [availTheme(6)], operations: [runOp("op-z", "download", { received: 30 })] }));   /* 首笔的快照早于终态：仍说在下载 */
  assert.equal(stateOf(b.root, "snowtale").textContent, "", "已有终态不被旧快照复活成「下载中」");
  b.reply(b.lists()[1], listingFixture({ themes: [availTheme(6)], operations: [] }));
  b.center.close();
});

test("关闭即失效：关闭前发出的列表请求迟到，不改重开后的同一实例（进度、按钮、轮询都不动）", () => {
  const { center, root, clock, lists, inflightLists, reply } = listHarness();
  assert.equal(center.open(), true);
  center.close();
  assert.equal(center.open(), true, "同一实例重开");
  assert.equal(inflightLists().length, 2, "关闭前那笔还悬着，重开自己又发一笔；两笔都先不回");
  reply(lists()[0], listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.0", latest: null, bytes: { raw: 1434823, compressed: 312109 }, reclaimable: 1434823, shared: false }],
    operations: [runOp("op-q", "download", { received: 50 })] }));   /* 关闭前那笔这时才到（失焦窗口最长 5 s），比重开的那笔先到 */
  assert.equal(stateOf(root, "snowtale").textContent, "", "关闭前的回执不改重开后的进度");
  assert.equal(applyBtn(root, "snowtale").disabled, false, "按钮不被关闭前的回执禁用");
  assert.equal(menuBtn(root, "snowtale").disabled, false);
  assert.equal(sizeOf(root), "", "目录不被关闭前的回执替换");
  assert.deepEqual(clock.__tcPending(), [], "不因关闭前的回执起轮询");
  reply(lists()[1], listingFixture({ themes: [availTheme(6)] }));
  assert.equal(sizeOf(root), "约 6.0 MB", "重开后自己那笔到了：按它更新");
  assert.equal(stateOf(root, "snowtale").textContent, "");
  center.close();
});

test("共享同一客户端的另一个中心：已关闭中心的迟到回执不动它的进度与轮询", () => {
  const { center, root, client, clock, lists, reply } = listHarness();
  assert.equal(center.open(), true);
  center.close();
  const second = clock.zuThemeCreateCenter({ root, client, L: (zh) => zh, session: null, navigate() {} });
  assert.equal(second.open(), true);
  reply(lists()[1], listingFixture({ themes: [availTheme(6)] }));
  reply(lists()[0], listingFixture({ operations: [runOp("op-q", "download", { received: 50 })] }));   /* 旧中心那笔 */
  assert.equal(stateOf(root, "snowtale").textContent, "", "新中心不凭别的中心的回执长出进度");
  assert.equal(applyBtn(root, "snowtale").disabled, false);
  assert.deepEqual(clock.__tcPending(), []);
  second.close();
});

test("确认删除那笔目录请求被更新的重列压过时，结束回调照常结算：不卡在「正在准备删除…」；它自己失败仍撤销确认态", () => {
  const theme = { id: "snowtale", state: "installed", installedVersion: "1.0.0", bytes: { raw: 1434823, compressed: 312109 }, reclaimable: 1434823, shared: false, latest: null };
  const fresh = listingFixture({ themes: [theme] });
  const removeItem = (fx) => fx.root.querySelector('[data-theme-menu-item="remove"]');
  /* 迟到的成功：确认态照常进入，确认后的删除照发 */
  const a = listHarness();
  a.center.open();
  a.reply(a.lists()[0], fresh);
  a.root.dispatchEvent("click", menuBtn(a.root, "snowtale"));
  a.root.dispatchEvent("click", removeItem(a));
  assert.equal(stateOf(a.root, "snowtale").textContent, "正在准备删除…");
  a.client.emit(prog("op-n", "done", 100, 1));   /* 另一笔操作的终态触发更新的重列 */
  assert.equal(a.inflightLists().length, 2, "确认用的那笔与事件触发的那笔同时在途");
  a.reply(a.lists()[2], fresh);   /* 更新的先回 */
  assert.equal(stateOf(a.root, "snowtale").textContent, "正在准备删除…", "更新的那笔不是确认用的：确认态还在等自己那笔");
  a.reply(a.lists()[1], fresh);   /* 确认用的后到：被压过，但回调必须结算 */
  assert.equal(stateOf(a.root, "snowtale").textContent, "确认删除：可释放约 1.4 MB", "不卡在「正在准备删除…」");
  a.root.dispatchEvent("click", removeItem(a));
  assert.ok(a.client.requests.some((r) => r.action === "theme-remove"), "确认后照发删除");
  a.center.close();
  /* 迟到的失败：仍撤销确认态，不删除 */
  const b = listHarness();
  b.center.open();
  b.reply(b.lists()[0], fresh);
  b.root.dispatchEvent("click", menuBtn(b.root, "snowtale"));
  b.root.dispatchEvent("click", removeItem(b));
  b.client.emit(prog("op-n", "done", 100, 1));
  b.reply(b.lists()[2], fresh);
  b.reply(b.lists()[1], { ok: false, error: "io_error" });
  assert.equal(stateOf(b.root, "snowtale").textContent, "已下载", "失败回到常态");
  assert.equal(b.client.requests.some((r) => r.action === "theme-remove"), false);
  b.center.close();
});

test("同一个 2 秒窗口内连到两笔权威成功回执，也只挂一个轮询定时器（复审变异：去掉 poll === null 守卫）", () => {
  const { center, root, client, clock, lists, inflightLists, reply } = listHarness();
  center.open();
  reply(lists()[0], listingFixture({ themes: [availTheme(6)], operations: [runOp("op-a", "download", { received: 40 })] }));
  assert.deepEqual(clock.__tcPending(), [2000]);
  client.emit(Object.assign(prog("op-c", "done", 100, 1), { themeId: "builtin.native" }));   /* 别的主题上一笔操作的终态触发第二笔重列；回执仍说 op-a 在进行（同主题只以最新一条记录为准，故不用 snowtale） */
  assert.equal(inflightLists().length, 1);
  reply(lists()[1], listingFixture({ themes: [availTheme(6)], operations: [runOp("op-a", "download", { received: 60 })] }));
  assert.deepEqual(clock.__tcPending(), [2000], "已有轮询在挂：不叠第二个定时器");
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 40%", "进行中的记录不被另一份进行中的快照改写（字节进度以事件为准，既有口径）");
  clock.__tcAdvance(2000);
  assert.equal(inflightLists().length, 1, "到点只重列一次");
  center.close();
  assert.deepEqual(clock.__tcPending(), [], "关闭后不留定时器");
});

test("prepare 请求在途期间不排轮询：该主题的进行中操作由 prepare 回执负责重列（复审变异：listRunning 丢掉在途判定）", () => {
  const { center, root, client, clock, lists, inflightLists, reply } = listHarness();
  center.open();
  reply(lists()[0], listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.0", latest: null, bytes: null, reclaimable: 0, shared: false }] }));
  root.dispatchEvent("click", applyBtn(root, "snowtale"));
  const prepareReq = client.requests.filter((r) => r.action === "theme-prepare").at(-1);
  assert.ok(prepareReq && prepareReq.done, "点应用发出 theme-prepare（先不回）");
  client.emit(Object.assign(prog("op-d", "done", 100, 1), { themeId: "builtin.native" }));   /* 别的主题的终态触发重列（同主题的终态会清掉该主题的在途标记）；回执里 snowtale 有一笔进行中操作 */
  assert.equal(inflightLists().length, 1);
  reply(lists()[1], listingFixture({ themes: [availTheme(6)], operations: [runOp("op-e", "download", { received: 10 })] }));
  assert.deepEqual(clock.__tcPending(), [], "prepare 在途：不另排轮询");
  assert.equal(stateOf(root, "snowtale").textContent, "正在应用", "在途文案优先");
  prepareReq.done({ ok: true, operationId: "op-e" }); prepareReq.done = null;   /* prepare 回执落地 → 自动重列 */
  assert.equal(inflightLists().length, 1, "prepare 回执后重列一次");
  reply(lists()[2], listingFixture({ themes: [availTheme(6)], operations: [runOp("op-e", "download", { received: 20 })] }));
  assert.deepEqual(clock.__tcPending(), [2000], "在途解除后照常排一轮轮询");
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 10%", "进行中的记录不被另一份进行中的快照改写（既有口径）");
  center.close();
});

/* ---------- Theme Engine 3.1：修复语义、持久失败提示、跨窗口刷新、回滚可用性 ---------- */

test("Theme Engine 3.1：主进程持久的失败记录——重开面板后错误行说「更新失败，继续使用 x」，重试走 update，旧版状态不被顶替", () => {
  const lock = { schema: 1, themeId: "snowtale", version: "1.0.1", hostApi: 1, catalogSequence: 7, catalogDigest: "a".repeat(64), packages: [], digest: "b".repeat(64) };
  const { root, client, open } = makeFixture({ doc: docV2({ activeThemeId: "snowtale", lock }) });
  open(listingFixture({ themes: [{ id: "snowtale", state: "active", installedVersion: "1.0.1", latest: { version: "1.1.0", sequence: 8 },
    failed: { error: "init_failed", count: 1, version: "1.1.0" }, bytes: null, reclaimable: 0, shared: 0 }] }));
  assert.equal(stateOf(root, "snowtale").textContent, "使用中 · 可更新至 1.1.0", "在用版本不变，可更新到的版本写明");
  const box = errorBox(root, "snowtale");
  assert.equal(box.hidden, false, "重启后仍说明失败");
  assert.match(box.textContent, /更新失败，继续使用 1\.0\.1。/, "说明继续使用的是在用版本，不是失败候选的版本号");
  client.requests.length = 0;
  root.dispatchEvent("click", box.querySelector("[data-theme-error-retry]"));
  const retry = client.requests.find((r) => r.action === "theme-prepare");
  assert.ok(retry && retry.payload.intent === "update", "重试＝主动重试新候选");
});

test("Theme Engine 3.1：「校验并修复」的结果照实说——未发现损坏／已修复 N 项", () => {
  const { root, client, open } = makeFixture({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.1", digest: "b".repeat(64) } }) });
  open(listingFixture({ themes: [{ id: "snowtale", state: "active", installedVersion: "1.0.1", latest: null, bytes: null, reclaimable: 0, shared: 0 }] }));
  const status = () => root.querySelector("[data-theme-status]").textContent;
  client.emit({ type: "progress", operationId: "op-r", themeId: "snowtale", intent: "redownload", seq: 3, stage: "done", detail: { same: true, checked: 4 } });
  assert.equal(status(), "未发现损坏。");
  client.emit({ type: "progress", operationId: "op-r2", themeId: "snowtale", intent: "redownload", seq: 5, stage: "done", detail: { repaired: 2 } });
  assert.equal(status(), "已修复 2 项资源。");
  /* 校验失败的动作入口统一叫「校验并修复」，意图仍是 redownload */
  client.emit({ type: "progress", operationId: "op-r3", themeId: "snowtale", intent: "apply", seq: 1, stage: "failed", error: "integrity_failed" });
  const retry = root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]');
  assert.equal(retry.textContent, "校验并修复");
  client.requests.length = 0;
  root.dispatchEvent("click", retry);
  assert.ok(client.requests.some((r) => r.action === "theme-prepare" && r.payload.intent === "redownload"));
});

test("Theme Engine 3.1：别的窗口删了主题（同 revision 的再广播）——面板重列，不凭旧目录再装回来", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.1", latest: null, bytes: null, reclaimable: 10, shared: 0 }] }));
  const before = client.requests.filter((r) => r.action === "theme-list").length;
  client.emitRefresh();
  assert.equal(client.requests.filter((r) => r.action === "theme-list").length, before + 1, "刷新信号触发重列");
  client.replyList(listingFixture());
  assert.equal(stateOf(root, "snowtale").textContent, "", "目录回来说它已卸载：不再显示「已下载」");
});

test("Theme Engine 3.1：rollback: false（上一个锁已不在）时场景出错只给「回到默认」，不给不可执行的回滚", () => {
  const prev = { themeId: "snowtale", version: "0.9.0", digest: "c".repeat(64) };
  const mk = (rollback) => makeFixture({ doc: docV2({ activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.1", digest: "b".repeat(64) }, previous: prev }),
    sessionStatus: { state: "failed", lastFault: { themeId: "snowtale", code: "boot" } } });
  const ok = mk(undefined);
  ok.open(listingFixture({ themes: [{ id: "snowtale", state: "active", installedVersion: "1.0.1", latest: null, bytes: null, reclaimable: 0, shared: 0 }] }));
  assert.equal(ok.root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]').textContent, "回滚", "目录没说不可回滚：沿用原行为");
  const gone = mk(false);
  gone.open(listingFixture({ themes: [{ id: "snowtale", state: "active", installedVersion: "1.0.1", latest: null, rollback: false, bytes: null, reclaimable: 0, shared: 0 }] }));
  const btn = gone.root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]');
  assert.equal(btn.textContent, "停用");
  assert.equal(btn.getAttribute("data-theme-error-action"), "native");
});

/* ---------- Theme Engine 3.1：取消入口、菜单项可见性、内部错误码、他窗操作不锁面板、总开关不猜 ---------- */

test("Theme Engine 3.1：本窗在途操作显示「取消」，点击发 theme-cancel{operationId}；提交段与他窗操作不显示", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "available", installedVersion: null, latest: null, bytes: null, reclaimable: 0, shared: 0 }] }));
  const cancelBtn = () => root.querySelector('[data-theme-cancel="snowtale"]');
  assert.equal(cancelBtn().hidden, true, "没有在途操作不显示");
  client.emit({ type: "progress", operationId: "op-1", themeId: "snowtale", intent: "apply", seq: 2, stage: "download", received: 10, total: 100, cancellable: true });
  assert.equal(cancelBtn().hidden, false, "下载中显示取消");
  client.requests.length = 0;
  root.dispatchEvent("click", cancelBtn());
  assert.ok(client.requests.some((r) => r.action === "theme-cancel" && r.payload.operationId === "op-1"));
  client.emit({ type: "progress", operationId: "op-1", themeId: "snowtale", intent: "apply", seq: 3, stage: "commit", received: 100, total: 100, cancellable: false });
  assert.equal(cancelBtn().hidden, true, "提交段不可取消");
  client.emit({ type: "progress", operationId: "op-2", themeId: "snowtale", intent: "apply", seq: 9, stage: "done" });
  client.replyList(listingFixture({ themes: [{ id: "snowtale", state: "available", installedVersion: null, latest: null, bytes: null, reclaimable: 0, shared: 0 }],
    operations: [{ operationId: "op-x", themeId: "snowtale", intent: "apply", stage: "download", received: 1, total: 2, cancellable: false, error: null }] }));
  assert.equal(cancelBtn().hidden, true, "别的窗口的操作不可取消（cancellable=false）");
  assert.equal(applyBtn(root, "snowtale").disabled, false, "他窗操作不锁本窗按钮（域的 busy 口径是同窗口单在途）");
});

test("Theme Engine 3.1：未安装的主题不给「校验并修复」「删除」；安装后才出现", () => {
  const row = { id: "snowtale", installedVersion: "1.0.0", latest: null, bytes: null, reclaimable: 10, shared: false };
  const fresh = makeFixture();
  fresh.open(listingFixture({ themes: [Object.assign({ state: "available", installedVersion: null }, row)] }));
  const item = (n) => fresh.root.querySelector(`[data-theme-menu-item="${n}"]`);
  assert.equal(item("redownload").hidden, true, "未安装：没有可修复的东西");
  assert.equal(item("remove").hidden, true, "未安装：没有可删除的东西");
  const installedFx = makeFixture();
  installedFx.open(listingFixture({ themes: [Object.assign({ state: "installed" }, row)] }));
  const item2 = (n) => installedFx.root.querySelector(`[data-theme-menu-item="${n}"]`);
  assert.equal(item2("redownload").hidden, false);
  assert.equal(item2("remove").hidden, false);
});

test("Theme Engine 3.1：busy／no_previous 不再以「操作失败（busy）」露出内部错误码；busy 只说明不重试", () => {
  const { root, client, open } = makeFixture();
  open();
  client.emit({ type: "progress", operationId: "op-b", themeId: "snowtale", intent: "apply", seq: 1, stage: "failed", error: "busy" });
  const box = errorBox(root, "snowtale");
  assert.match(box.textContent, /另一个操作正在进行/);
  assert.equal(box.querySelector("[data-theme-error-retry]").hidden, true, "busy 没有可执行的动作");
  client.publish(docV2());
  client.emit({ type: "progress", operationId: "op-n", themeId: "snowtale", intent: "update", seq: 1, stage: "failed", error: "not_installed" });
  assert.match(errorBox(root, "snowtale").textContent, /主题尚未安装/);
});

test("Theme Engine 3.1：面板关着时失败的操作，重开后仍看到原因与重试（记录还在的 60 s 内）", () => {
  const { root, center, client, open } = makeFixture();
  open();
  center.close();
  open(listingFixture({ operations: [{ operationId: "op-f", themeId: "snowtale", intent: "apply", stage: "failed", error: "offline", cancellable: false, own: true }] }));
  const box = errorBox(root, "snowtale");
  assert.equal(box.hidden, false);
  assert.match(box.textContent, /离线/);
});

test("Theme Engine 3.1：目录没回来前打开总开关不凭静态目录第一项去下载并切换", () => {
  const { root, client, center } = makeFixture({ doc: docV2({ activeThemeId: "builtin.native" }) });
  assert.equal(center.open(), true);   // theme-list 已发出、目录未回
  client.requests.length = 0;
  root.dispatchEvent("change", master(root));
  assert.deepEqual(client.requests.filter((r) => r.action === "theme-prepare"), [], "目录没回来：不发任何 prepare");
});

/* ---------- review-fix-merge 第 1 轮审查的回归用例 ---------- */

const availRow = { id: "snowtale", state: "available", installedVersion: null, latest: null, bytes: null, reclaimable: 0, shared: 0 };
const failedRec = (over) => Object.assign({ operationId: "op-f", themeId: "snowtale", intent: "apply", stage: "failed", received: 0, total: 1, cancellable: false, own: true, error: "offline" }, over || {});

test("Theme Engine 3.1：重试成功后旧的失败记录不复活——主进程把失败记录留 60 s，面板每条只采纳一次", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [availRow], operations: [failedRec()] }));
  assert.equal(errorBox(root, "snowtale").hidden, false, "面板开着时到达的本窗失败记录：采纳");
  client.requests.length = 0;
  root.dispatchEvent("click", root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]'));
  const prep = client.requests.find((r) => r.action === "theme-prepare" && r.payload.intent === "apply");
  assert.ok(prep, "重试走 prepare");
  assert.equal(errorBox(root, "snowtale").hidden, true, "发起重试即清错误区");
  prep.done({ ok: true, operationId: "op-new" });   // 受理：inflight 清掉
  /* 受理回执后、操作 done 后都会重列；两次重列都还带着那条 60 s 内的旧失败记录 */
  client.emit({ type: "progress", operationId: "op-new", themeId: "snowtale", intent: "apply", seq: 1, stage: "download", received: 1, total: 2, cancellable: true });
  client.replyList(listingFixture({ themes: [availRow], operations: [failedRec(), { operationId: "op-new", themeId: "snowtale", intent: "apply", stage: "download", received: 1, total: 2, cancellable: true, own: true }] }));
  assert.equal(errorBox(root, "snowtale").hidden, true, "旧失败记录不随重列复活（重试进行中）");
  client.emit({ type: "progress", operationId: "op-new", themeId: "snowtale", intent: "apply", seq: 2, stage: "done" });
  client.replyList(listingFixture({ themes: [availRow], operations: [failedRec()] }));
  assert.equal(errorBox(root, "snowtale").hidden, true, "重试成功后旧失败记录不复活");
  assert.equal(stateOf(root, "snowtale").textContent, "", "状态行不被旧失败污染");
});

test("Theme Engine 3.1：别的窗口的失败记录不串台到本窗卡片（own:false 或字段缺席都不采纳）", () => {
  const a = makeFixture();
  a.open(listingFixture({ themes: [availRow], operations: [failedRec({ own: false })] }));
  assert.equal(errorBox(a.root, "snowtale").hidden, true, "他窗的失败不显示在本窗");
  const b = makeFixture();
  const legacy = failedRec(); delete legacy.own;
  b.open(listingFixture({ themes: [availRow], operations: [legacy] }));
  assert.equal(errorBox(b.root, "snowtale").hidden, true, "旧域不带 own：不采纳");
});

test("Theme Engine 3.1：no_previous 的文案是「没有可回滚的版本。」，不带重试按钮", () => {
  const { root, client, open } = makeFixture();
  open();
  client.emit({ type: "progress", operationId: "op-n", themeId: "snowtale", intent: "update", seq: 1, stage: "failed", error: "no_previous" });
  const box = errorBox(root, "snowtale");
  assert.match(box.textContent, /没有可回滚的版本/);
  assert.equal(box.querySelector("[data-theme-error-retry]").hidden, true);
});

test("Theme Engine 3.1：他窗提交段的记录（cancellable:false）不算本窗在途——不显示「正在应用」、不禁用按钮", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [availRow], operations: [{ operationId: "op-c", themeId: "snowtale", intent: "apply", stage: "commit", received: 2, total: 2, cancellable: false, own: false }] }));
  assert.equal(stateOf(root, "snowtale").textContent, "", "不是本窗的在途操作");
  assert.equal(applyBtn(root, "snowtale").disabled, false);
  assert.equal(root.querySelector('[data-theme-cancel="snowtale"]').hidden, true);
});

test("Theme Engine 3.1：激活菜单项时先把焦点放回 ⋯ 按钮再执行动作（动作一开始按钮就被禁用，之后再聚焦无效）", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.0", latest: null, bytes: null, reclaimable: 0, shared: 0 }] }));
  const order = [], btn = menuBtn(root, "snowtale");
  const realFocus = btn.focus; btn.focus = function () { order.push("focus"); return realFocus.apply(this, arguments); };
  const realRequest = client.request; client.request = function (action, payload, done) { order.push("request:" + action); return realRequest.call(client, action, payload, done); };
  root.dispatchEvent("click", btn);
  root.dispatchEvent("click", root.querySelector('[data-theme-menu-item="check"]'));
  assert.deepEqual(order, ["focus", "request:theme-check"], "聚焦发生在动作之前");
  assert.equal(btn.disabled, true, "动作开始后 ⋯ 已被禁用（所以必须先聚焦）");
});

test("Theme Engine 3.1：失败经实时进度事件到达（面板开着）→重试成功后同一条 60 秒内的记录不复活", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [availRow] }));
  client.emit({ type: "progress", operationId: "op-e", themeId: "snowtale", intent: "apply", seq: 3, stage: "failed", error: "offline" });   // 面板开着：失败先由事件写进错误区
  assert.equal(errorBox(root, "snowtale").hidden, false);
  client.requests.length = 0;
  root.dispatchEvent("click", root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]'));
  const prep = client.requests.find((r) => r.action === "theme-prepare");
  assert.ok(prep && prep.payload.intent === "apply");
  prep.done({ ok: true, operationId: "op-n" });
  /* 受理回执后的重列带着那条旧记录（60 秒内） */
  client.replyList(listingFixture({ themes: [availRow], operations: [failedRec({ operationId: "op-e" }), { operationId: "op-n", themeId: "snowtale", intent: "apply", stage: "download", received: 1, total: 2, cancellable: true, own: true }] }));
  assert.equal(errorBox(root, "snowtale").hidden, true, "重试进行中：旧记录不复活");
  client.emit({ type: "progress", operationId: "op-n", themeId: "snowtale", intent: "apply", seq: 4, stage: "done" });
  client.replyList(listingFixture({ themes: [availRow], operations: [failedRec({ operationId: "op-e" })] }));
  assert.equal(errorBox(root, "snowtale").hidden, true, "重试成功：经事件到达的旧记录不复活");
  assert.equal(stateOf(root, "snowtale").textContent, "");
});

test("Theme Engine 3.1：失败经实时事件到达后关面板再开、重列带着同一条记录——错误区不复活", () => {
  const { center, root, client, open } = makeFixture();
  open(listingFixture({ themes: [availRow] }));
  client.emit({ type: "progress", operationId: "op-e", themeId: "snowtale", intent: "apply", seq: 3, stage: "failed", error: "offline" });
  assert.equal(errorBox(root, "snowtale").hidden, false, "面板开着：事件到达即显示");
  center.close();
  open(listingFixture({ themes: [availRow], operations: [failedRec({ operationId: "op-e" })] }));
  assert.equal(errorBox(root, "snowtale").hidden, true, "经事件到达时已登记：关面板再开不重新采纳");
});

test("Theme Engine 3.1：已采纳的失败记录按客户端记——关掉面板后在同一客户端上新建的面板不重新采纳", () => {
  const { center, root, open, reopen, ctx } = makeFixture();
  assert.equal(typeof ctx.zuThemeAdoptedFor(null).has, "function", "客户端缺席时不抛错");
  open(listingFixture({ themes: [availRow], operations: [failedRec()] }));
  assert.equal(errorBox(root, "snowtale").hidden, false, "第一个面板：采纳");
  center.close();
  const again = reopen(listingFixture({ themes: [availRow], operations: [failedRec()] }));
  assert.equal(errorBox(again.root, "snowtale").hidden, true, "同一客户端的新面板：同一条记录不再采纳");
});

test("Theme Engine 3.1：重试成功后 60 秒内关面板再开，旧失败记录不重新采纳（按客户端记）", () => {
  const { center, root, client, open } = makeFixture();
  open(listingFixture({ themes: [availRow], operations: [failedRec()] }));
  assert.equal(errorBox(root, "snowtale").hidden, false, "第一次：采纳");
  center.close();
  open(listingFixture({ themes: [availRow], operations: [failedRec()] }));
  assert.equal(errorBox(root, "snowtale").hidden, true, "关面板再开：同一条记录不再采纳");
  /* 新的一条失败记录照常采纳（先触发一次重列） */
  client.emit({ type: "progress", operationId: "op-z", themeId: "snowtale", intent: "apply", seq: 9, stage: "cancelled" });
  client.replyList(listingFixture({ themes: [availRow], operations: [failedRec(), failedRec({ operationId: "op-g", error: "timeout" })] }));
  assert.equal(errorBox(root, "snowtale").hidden, false, "新的失败记录仍会显示");
  assert.match(errorBox(root, "snowtale").textContent, /离线/, "timeout 归「离线」类文案");
});

test("Theme Engine 3.1：面板关着时本窗操作走到提交段，重开后算本窗在途（显示正在应用、按钮禁用）", () => {
  const { root, open } = makeFixture();
  open(listingFixture({ themes: [availRow], operations: [{ operationId: "op-c", themeId: "snowtale", intent: "apply", stage: "commit", received: 2, total: 2, cancellable: false, own: true }] }));
  assert.equal(stateOf(root, "snowtale").textContent, "正在应用");
  assert.equal(applyBtn(root, "snowtale").disabled, true, "提交段不可点");
  assert.equal(root.querySelector('[data-theme-cancel="snowtale"]').hidden, true, "提交段不可取消");
});

/* ---------- Theme Engine 3.1 R2：候选状态与选锁同一口径（held／prefetched／damaged） ---------- */

test("Theme Engine 3.1 R2：主动回滚后——状态行说「已回滚至 x · 可手动重试 y」，实际运行版本不被「可更新」盖掉；更新并应用仍是明确重选", () => {
  const lock = { schema: 1, themeId: "snowtale", version: "1.0.1", hostApi: 1, catalogSequence: 7, catalogDigest: "a".repeat(64), packages: [], digest: "b".repeat(64) };
  const { root, client, open } = makeFixture({ doc: docV2({ activeThemeId: "snowtale", lock }) });
  open(listingFixture({ themes: [{ id: "snowtale", state: "active", installedVersion: "1.0.1", latest: { version: "1.1.0", sequence: 8 },
    held: { version: "1.1.0" }, bytes: null, reclaimable: 0, shared: 0 }] }));
  assert.equal(stateOf(root, "snowtale").textContent, "已回滚至 1.0.1 · 可手动重试 1.1.0");
  assert.match(root.querySelector('[data-theme-size="snowtale"]').textContent, /^1\.0\.1/, "版本行是实际在用的 A");
  assert.equal(errorBox(root, "snowtale").hidden, true, "回滚不是错误：不挂错误行");
  const item = menuList(root, "snowtale").querySelector('[data-theme-menu-item="update"]');
  assert.equal(item.hidden, false, "手动重试入口仍在（明确重选才解除回滚）");
  client.requests.length = 0;
  root.dispatchEvent("click", item);
  const req = client.requests.find((r) => r.action === "theme-prepare");
  assert.ok(req && req.payload.themeId === "snowtale" && req.payload.intent === "update", "更新并应用＝用户明确重选被回滚的版本");
});

test("Theme Engine 3.1 R2：回滚后已下载未启用——「已跳过 y，可手动重试」，应用按钮用的是 x", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "update", installedVersion: "1.0.1", latest: { version: "1.1.0", sequence: 8 },
    held: { version: "1.1.0" }, bytes: null, reclaimable: 10, shared: 0 }] }));
  assert.equal(stateOf(root, "snowtale").textContent, "已跳过 1.1.0，可手动重试");
  assert.match(root.querySelector('[data-theme-size="snowtale"]').textContent, /^1\.0\.1/);
  assert.equal(applyBtn(root, "snowtale").textContent, "启用");
  client.requests.length = 0;
  root.dispatchEvent("click", applyBtn(root, "snowtale"));
  const req = client.requests.find((r) => r.action === "theme-prepare");
  assert.ok(req && req.payload.intent === "apply", "普通应用：主进程按选锁口径用 A（不选回被回滚的 B）");
});

test("Theme Engine 3.1 R2：预下载候选——「使用中 · y 已下载，可应用」，在用版本仍是 x；候选不报成失败", () => {
  const lock = { schema: 1, themeId: "snowtale", version: "1.0.1", hostApi: 1, catalogSequence: 7, catalogDigest: "a".repeat(64), packages: [], digest: "b".repeat(64) };
  const { root, open } = makeFixture({ doc: docV2({ activeThemeId: "snowtale", lock }) });
  open(listingFixture({ themes: [{ id: "snowtale", state: "active", installedVersion: "1.0.1", latest: { version: "1.1.0", sequence: 8 },
    prefetched: { version: "1.1.0" }, bytes: null, reclaimable: 0, shared: 0 }] }));
  assert.equal(stateOf(root, "snowtale").textContent, "使用中 · 1.1.0 已下载，可应用");
  assert.match(root.querySelector('[data-theme-size="snowtale"]').textContent, /^1\.0\.1/, "实际运行版本是 A，不是预下载的 B");
  assert.equal(errorBox(root, "snowtale").hidden, true, "预下载不是失败");
  assert.equal(menuList(root, "snowtale").querySelector('[data-theme-menu-item="update"]').hidden, false, "可应用：更新并应用在");
});

test("Theme Engine 3.1 R2：只剩坏锁的主题——状态行「资源损坏，可校验并修复」，错误区给修复入口（redownload），删除可用", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: null, latest: null, damaged: 1, bytes: null, reclaimable: 10, shared: 0 }] }));
  assert.equal(stateOf(root, "snowtale").textContent, "资源损坏，可校验并修复");
  const box = errorBox(root, "snowtale");
  assert.equal(box.hidden, false);
  assert.match(box.textContent, /部分资源损坏，可校验并修复。/);
  const repair = box.querySelector("[data-theme-error-retry]");
  assert.equal(repair.textContent, "校验并修复");
  assert.equal(menuList(root, "snowtale").querySelector('[data-theme-menu-item="remove"]').hidden, false, "可确认归属的损坏主题能卸载");
  client.requests.length = 0;
  root.dispatchEvent("click", repair);
  assert.ok(client.requests.some((r) => r.action === "theme-prepare" && r.payload.themeId === "snowtale" && r.payload.intent === "redownload"));
});

test("Theme Engine 3.1 R2：好锁与坏锁并存——状态行照常说在用／已下载，错误区另说明资源损坏", () => {
  const lock = { schema: 1, themeId: "snowtale", version: "1.0.1", hostApi: 1, catalogSequence: 7, catalogDigest: "a".repeat(64), packages: [], digest: "b".repeat(64) };
  const { root, open } = makeFixture({ doc: docV2({ activeThemeId: "snowtale", lock }) });
  open(listingFixture({ themes: [{ id: "snowtale", state: "active", installedVersion: "1.0.1", latest: null, damaged: 1, bytes: null, reclaimable: 0, shared: 0 }] }));
  assert.equal(stateOf(root, "snowtale").textContent, "使用中");
  assert.match(errorBox(root, "snowtale").textContent, /部分资源损坏，可校验并修复。/);
});

test("Theme Engine 3.1 R2：盘上只剩判失败的版本——错误区说初始化失败并给重试，重试走 apply（出手应用＝明确重试）", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.1", latest: null,
    failed: { error: "init_failed", count: 2, version: "1.0.1" }, bytes: null, reclaimable: 10, shared: 0 }] }));
  const box = errorBox(root, "snowtale");
  assert.equal(box.hidden, false);
  assert.match(box.textContent, /场景初始化失败。/, "没有可继续使用的旧版本：不说「继续使用 x」");
  client.requests.length = 0;
  root.dispatchEvent("click", box.querySelector("[data-theme-error-retry]"));
  const req = client.requests.find((r) => r.action === "theme-prepare");
  assert.ok(req && req.payload.intent === "update", "重试走更新（主进程对最新候选再试运行）");
});

/* ---------- Theme Engine 3.1 R2：在途守卫、按错误码给入口、取消反馈、检查后重列（审计 06 处置） ---------- */

function r2Center(client, root, session) { return globalThis.__themeCenterCtx.zuThemeCreateCenter({ root, client, L: (zh) => zh, session, navigate() {} }); }

test("R2：确认删除发出后——状态行「正在卸载…」、按钮与菜单禁用、不重复发；回执后恢复", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.1", latest: null, bytes: null, reclaimable: 10, shared: 0 }] }));
  const items = menuList(root, "snowtale").querySelectorAll("[data-theme-menu-item]");
  root.dispatchEvent("click", items[3]);   // 删除 → 确认删除
  client.replyList(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.1", latest: null, bytes: null, reclaimable: 10, shared: 0 }] }));   /* 删除前现取目录 */
  assert.equal(items[3].textContent, "确认删除");
  client.requests.length = 0;
  root.dispatchEvent("click", items[3]);   // 确认
  assert.equal(stateOf(root, "snowtale").textContent, "正在卸载…");
  assert.equal(applyBtn(root, "snowtale").disabled, true, "卸载在途：应用按钮禁用");
  assert.equal(menuBtn(root, "snowtale").disabled, true, "菜单禁用");
  root.dispatchEvent("click", items[3]);
  root.dispatchEvent("click", applyBtn(root, "snowtale"));
  assert.equal(client.requests.filter((r) => r.action === "theme-remove").length, 1, "不重复发");
  assert.equal(client.requests.filter((r) => r.action === "theme-prepare").length, 0);
  client.requests.find((r) => r.action === "theme-remove").done({ ok: true, freed: 10 }); client.requests.find((r) => r.action === "theme-remove").done = null;
  client.replyList(listingFixture());
  assert.equal(stateOf(root, "snowtale").textContent, "", "卸载完成：目录回来说它已卸载");
});

test("R2：回滚在途——快照到达、新实例起跑之前这一段按钮不再可点，只发一条 theme-rollback", () => {
  const active = docV2({ revision: 4, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d2" }, previous: { themeId: "snowtale", version: "0.9.0", digest: "d1" }, settings: { snowtale: {} } });
  const { root, client, open } = makeFixture({ doc: active, sessionStatus: { state: "failed", lastFault: { themeId: "snowtale", code: "gpu_context" } } });
  open(themeListing("active", "1.0.0", null));
  const rollback = root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]');
  assert.equal(rollback.textContent, "回滚");
  root.dispatchEvent("click", rollback);
  assert.equal(stateOf(root, "snowtale").textContent, "正在回滚…");
  assert.equal(rollback.hidden, true, "在途：错误行的按钮收起");
  root.dispatchEvent("click", rollback);
  assert.equal(client.requests.filter((r) => r.action === "theme-rollback").length, 1, "只发一条");
});

test("R2：点「取消」立即反馈——状态行「正在取消…」、取消按钮收起，终态前不重复发；终态后恢复", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.1", latest: { version: "1.1.0", sequence: 8 }, bytes: null, reclaimable: 10, shared: 0 }] }));
  client.emit({ type: "progress", operationId: "op-c", themeId: "snowtale", intent: "update", seq: 2, stage: "download", received: 10, total: 100, cancellable: true });
  const cancel = root.querySelector('[data-theme-cancel="snowtale"]');
  assert.equal(cancel.hidden, false, "下载中：取消按钮在");
  assert.equal(stateOf(root, "snowtale").textContent, "下载中 10%");
  client.requests.length = 0;
  root.dispatchEvent("click", cancel);
  assert.equal(stateOf(root, "snowtale").textContent, "正在取消…");
  assert.equal(cancel.hidden, true, "点了就收起");
  root.dispatchEvent("click", cancel);
  assert.equal(client.requests.filter((r) => r.action === "theme-cancel" && r.payload.operationId === "op-c").length, 1, "终态前不重复发");
  client.emit({ type: "progress", operationId: "op-c", themeId: "snowtale", intent: "update", seq: 3, stage: "cancelled" });
  client.replyList(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.1", latest: { version: "1.1.0", sequence: 8 }, bytes: null, reclaimable: 10, shared: 0 }], operations: [] }));
  assert.equal(stateOf(root, "snowtale").textContent, "已下载 · 可更新至 1.1.0", "取消后回到常态");
});

test("R2：实载失败按错误码给入口——资源损坏→「校验并修复」；窗口一时没空→「重试载入」；包运行出错→照旧回滚", () => {
  const active = docV2({ revision: 4, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d2" }, previous: { themeId: "snowtale", version: "0.9.0", digest: "d1" }, settings: { snowtale: {} } });
  const damaged = makeFixture({ doc: active, sessionStatus: { state: "failed", lastFault: { themeId: "snowtale", code: "integrity_failed" } } });
  damaged.open(themeListing("active", "1.0.0", null));
  assert.match(errorBox(damaged.root, "snowtale").textContent, /场景资源损坏，可校验并修复。/);
  const repair = damaged.root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]');
  assert.equal(repair.textContent, "校验并修复");
  damaged.root.dispatchEvent("click", repair);
  assert.ok(damaged.client.requests.some((r) => r.action === "theme-prepare" && r.payload.intent === "redownload"), "不引导去回滚一个没出错的上一版");
  /* 瞬态：重试载入走会话的 retry() */
  let retried = 0;
  const client = clientStub(active);
  const root2 = dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-r2"));
  const session = { statistics: null, status: () => ({ state: "failed", lastFault: { themeId: "snowtale", code: "window_busy" } }), openSettings() {}, closeSettings() {}, applySettingsEdit() {}, retry() { retried++; return true; } };
  const center = r2Center(client, root2, session);
  assert.equal(center.open(), true);
  client.replyList(themeListing("active", "1.0.0", null));
  assert.match(errorBox(root2, "snowtale").textContent, /场景暂时没能载入，可以重试。/);
  const reload = root2.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]');
  assert.equal(reload.textContent, "重试载入");
  root2.dispatchEvent("click", reload);
  assert.equal(retried, 1, "走会话的重试载入");
  assert.equal(client.requests.filter((r) => r.action === "theme-rollback" || r.action === "theme-prepare").length, 0, "不乱发别的动作");
  center.close();
  /* 包运行出错（gpu_context）：照旧给回滚 */
  const faulted = makeFixture({ doc: active, sessionStatus: { state: "failed", lastFault: { themeId: "snowtale", code: "gpu_context" } } });
  faulted.open(themeListing("active", "1.0.0", null));
  assert.equal(faulted.root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]').textContent, "回滚");
});

test("R2：不在用的主题更新失败——不说「继续使用」，说「已安装的 x 仍可应用」；在用的版本自己失败才说初始化失败", () => {
  const { root, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "update", installedVersion: "1.0.1", latest: { version: "1.1.0", sequence: 8 }, failed: { error: "init_failed", count: 1, version: "1.1.0" }, bytes: null, reclaimable: 10, shared: 0 }] }));
  assert.match(errorBox(root, "snowtale").textContent, /更新失败，已安装的 1\.0\.1 仍可应用。/);
  const second = makeFixture();
  second.open(listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.0.1", latest: null, failed: { error: "init_failed", count: 2, version: "1.0.1" }, bytes: null, reclaimable: 10, shared: 0 }] }));
  assert.match(errorBox(second.root, "snowtale").textContent, /场景初始化失败。/, "失败的就是这把锁本身：不说它仍可应用");
});

test("R2：检查更新后重列——状态行的「可更新至」跟着新目录走", () => {
  const { root, client, open } = makeFixture();
  open(themeListing("installed", "1.0.0", { version: "1.1.0", sequence: 3 }));
  assert.match(stateOf(root, "snowtale").textContent, /可更新至 1\.1\.0/, "前置");
  const before = client.requests.filter((r) => r.action === "theme-list").length;
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  root.dispatchEvent("click", menuList(root, "snowtale").querySelector('[data-theme-menu-item="check"]'));
  const check = client.requests.filter((r) => r.action === "theme-check").at(-1);
  check.done({ ok: true, current: "1.0.0", latest: { version: "1.2.0", sequence: 5 } }); check.done = null;
  const lists = client.requests.filter((r) => r.action === "theme-list");
  assert.equal(lists.length, before + 1, "检查成功后发起一次重列");
  const pending = lists.at(-1);
  pending.done(themeListing("installed", "1.0.0", { version: "1.2.0", sequence: 5 })); pending.done = null;
  assert.match(stateOf(root, "snowtale").textContent, /可更新至 1\.2\.0/, "跟着新目录走");
});

test("Theme Engine 3.1 R2（审查修复）：「校验并修复」能修到的只有回滚过的版本——错误区说明「没有替你切换」，不带按钮（rolled_back）", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [{ id: "snowtale", state: "active", installedVersion: "1.0.1", latest: null, bytes: null, reclaimable: 0, shared: 0 }] }));
  client.publish(docV2({ revision: 2, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.1", digest: "d1" }, settings: { snowtale: {} } }));
  client.requests.filter((r) => r.action === "theme-prepare").forEach((r) => { r.done = null; });
  client.emit({ type: "progress", operationId: "op-r", themeId: "snowtale", intent: "redownload", seq: 4, stage: "failed", error: "rolled_back" });
  const row = root.querySelector('[data-theme-error="snowtale"]');
  assert.equal(row.hidden, false);
  assert.match(row.textContent, /能修复到的只有你回滚过的版本，没有替你切换/);
  assert.doesNotMatch(row.textContent, /rolled_back/, "收录的错误码不露内部码");
  const retry = row.querySelector('[data-theme-error-retry]');
  assert.equal(retry.getAttribute("data-theme-error-action"), "none", "说明即可：没有可执行的动作");
  assert.equal(retry.hidden, true, "按钮收起");
  assert.equal(stateOf(root, "snowtale").textContent, "使用中", "在用版本不变");
});

test("卸载失败（排水期 unavailable、io_error）：错误行的「重试」回到「确认删除」——不当成应用去发 theme-prepare，也不直接再删（收口审查）", () => {
  const theme = { id: "snowtale", state: "installed", installedVersion: "1.0.0", bytes: { raw: 1434823, compressed: 312109 }, reclaimable: 1434823, shared: false, latest: null };
  for (const code of ["unavailable", "io_error"]) {
    const cur = makeFixture();
    cur.open(listingFixture({ themes: [theme] }));
    const entry = cur.root.querySelector('[data-theme-menu-item="remove"]');
    cur.root.dispatchEvent("click", menuBtn(cur.root, "snowtale"));
    cur.root.dispatchEvent("click", entry);
    cur.client.replyList(listingFixture({ themes: [theme] }));
    assert.match(stateOf(cur.root, "snowtale").textContent, /^确认删除/, "前提：进入了确认态");
    cur.root.dispatchEvent("click", entry);
    const remove = cur.client.requests.find((r) => r.action === "theme-remove" && r.done);
    assert.ok(remove, "确认后发 theme-remove");
    remove.done({ ok: false, error: code });
    const row = errorBox(cur.root, "snowtale");
    assert.equal(row.hidden, false, "卸载失败落在被删主题的卡片上（" + code + "）");
    cur.client.requests.length = 0;
    cur.root.dispatchEvent("click", row.querySelector('[data-theme-error-retry]'));
    assert.equal(cur.client.requests.find((r) => r.action === "theme-prepare"), undefined, "「重试」不当成应用（" + code + "）");
    assert.equal(cur.client.requests.find((r) => r.action === "theme-remove"), undefined, "也不绕过确认直接再删（" + code + "）");
    assert.equal(errorBox(cur.root, "snowtale").hidden, true, "重试后错误行收起（" + code + "）");
    cur.client.replyList(listingFixture({ themes: [theme] }));
    assert.match(stateOf(cur.root, "snowtale").textContent, /^确认删除/, "回到确认态（" + code + "）");
    cur.root.dispatchEvent("click", entry);
    assert.ok(cur.client.requests.find((r) => r.action === "theme-remove"), "再点确认才重发 theme-remove（" + code + "）");
    cur.center.close();
  }
});

test("卸载回执说主题已不在（别的窗口抢先删了）：重试不卡在「确认删除」——新清单里主题已不在，退出确认态", () => {
  const theme = { id: "snowtale", state: "installed", installedVersion: "1.0.0", bytes: { raw: 1434823, compressed: 312109 }, reclaimable: 1434823, shared: false, latest: null };
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [theme] }));
  const entry = root.querySelector('[data-theme-menu-item="remove"]');
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  root.dispatchEvent("click", entry);
  client.replyList(listingFixture({ themes: [theme] }));
  root.dispatchEvent("click", entry);
  const remove = client.requests.find((r) => r.action === "theme-remove" && r.done);
  assert.ok(remove, "确认后发 theme-remove");
  remove.done({ ok: false, error: "not_installed" });
  const row = errorBox(root, "snowtale");
  assert.equal(row.hidden, false, "回执落在被删主题的卡片上");
  client.requests.length = 0;
  root.dispatchEvent("click", row.querySelector('[data-theme-error-retry]'));
  client.replyList(listingFixture({ themes: [Object.assign({}, theme, { state: "available", installedVersion: null, reclaimable: 0 }) ] }));
  assert.doesNotMatch(stateOf(root, "snowtale").textContent, /确认删除|正在准备删除/, "主题已不在：不进确认态");
  assert.equal(entry.hidden, true, "未安装的主题不显示删除");
  assert.equal(client.requests.find((r) => r.action === "theme-remove"), undefined, "没什么可删：不再发 theme-remove");
  assert.equal(client.requests.find((r) => r.action === "theme-prepare"), undefined, "也不当成应用去重装");
});

test("卸载失败后重试时新清单已把主题刷成「未安装」（别的窗口抢先删了）：不进确认态、不发任何请求", () => {
  const theme = { id: "snowtale", state: "installed", installedVersion: "1.0.0", bytes: { raw: 1434823, compressed: 312109 }, reclaimable: 1434823, shared: false, latest: null };
  const gone = Object.assign({}, theme, { state: "available", installedVersion: null, reclaimable: 0 });
  const { root, client, open } = makeFixture();
  open(listingFixture({ themes: [theme] }));
  const entry = root.querySelector('[data-theme-menu-item="remove"]');
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  root.dispatchEvent("click", entry);
  client.replyList(listingFixture({ themes: [theme] }));
  root.dispatchEvent("click", entry);
  const remove = client.requests.find((r) => r.action === "theme-remove" && r.done);
  assert.ok(remove, "确认后发 theme-remove");
  remove.done({ ok: false, error: "unavailable" });
  client.replyList(listingFixture({ themes: [gone] }));   // 卸载回执之后的那次重列：主题已是「未安装」
  const row = errorBox(root, "snowtale");
  assert.equal(row.hidden, false, "失败仍落在卡片上");
  client.requests.length = 0;
  root.dispatchEvent("click", row.querySelector('[data-theme-error-retry]'));
  assert.equal(client.requests.length, 0, "主题已不在：没什么可删，不进确认态、不再取清单");
  assert.equal(row.hidden, true, "错误行收起");
  assert.doesNotMatch(stateOf(root, "snowtale").textContent, /确认删除|正在准备删除/);
});

test("回滚请求在途：同主题别的操作的终态事件不提前清掉在途标记——状态行仍是「正在回滚…」，也不重复发 theme-rollback（收口审查）", () => {
  const active = docV2({ revision: 4, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d2" }, previous: { themeId: "snowtale", version: "1.0.1", digest: "d1" }, settings: { snowtale: {} } });
  const { root, client, open } = makeFixture({ doc: active, sessionStatus: { state: "failed", lastFault: { themeId: "snowtale", code: "gpu_context" } } });
  open();
  root.dispatchEvent("click", root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]'));
  assert.equal(stateOf(root, "snowtale").textContent, "正在回滚…");
  client.emit({ type: "progress", operationId: "op-other-window", themeId: "snowtale", intent: "update", seq: 9, stage: "done" });   /* 别的窗口对同一主题的操作先收尾 */
  assert.equal(stateOf(root, "snowtale").textContent, "正在回滚…", "回滚请求还没回来：仍显示在途");
  root.dispatchEvent("click", root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]'));
  assert.equal(client.requests.filter((r) => r.action === "theme-rollback").length, 1, "在途期间不重复发");
});

test("取消请求被主进程拒收：撤掉「正在取消…」标记，取消按钮回来、终态前还能再点", () => {
  const { root, client, open } = makeFixture();
  open(listingFixture({ operations: [{ operationId: "op-1", themeId: "snowtale", intent: "apply", stage: "download", received: 40, total: 100, cancellable: true }] }));
  const cancel = () => root.querySelector('[data-theme-cancel="snowtale"]');
  assert.equal(cancel().hidden, false, "前提：有可取消的在途操作");
  root.dispatchEvent("click", cancel());
  assert.equal(stateOf(root, "snowtale").textContent, "正在取消…");
  assert.equal(cancel().hidden, true, "点了立即反馈：按钮收起");
  client.requests.filter((r) => r.action === "theme-cancel").pop().done({ ok: false, error: "unknown_operation" });   /* 回执丢了、操作其实已结束，或排水期拒收 */
  assert.doesNotMatch(stateOf(root, "snowtale").textContent, /正在取消/, "「正在取消…」撤掉");
  assert.equal(cancel().hidden, false, "取消按钮回来");
  root.dispatchEvent("click", cancel());
  assert.equal(client.requests.filter((r) => r.action === "theme-cancel").length, 2, "终态前还能再点");
});

test("回滚失败后的「重试」仍是回滚（theme-rollback），不当成应用去重放当前版本", () => {
  const active = docV2({ revision: 4, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d2" }, previous: { themeId: "snowtale", version: "1.0.1", digest: "d1" }, settings: { snowtale: {} } });
  const { root, client, open } = makeFixture({ doc: active, sessionStatus: { state: "failed", lastFault: { themeId: "snowtale", code: "gpu_context" } } });
  open();
  const retry = () => root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]');
  root.dispatchEvent("click", retry());
  client.requests.find((r) => r.action === "theme-rollback").done({ ok: false, error: "io_error" });   /* 上一个锁的对象此刻读不出（规格 §17.11） */
  assert.equal(retry().textContent, "重试", "回滚失败进错误区，给「重试」");
  client.requests.length = 0;
  root.dispatchEvent("click", retry());
  assert.equal(client.requests.filter((r) => r.action === "theme-rollback").length, 1, "重试仍走 theme-rollback");
  assert.equal(client.requests.some((r) => r.action === "theme-prepare"), false, "不发 theme-prepare");
  assert.equal(client.applies.length, 0, "不重新应用出错的当前版本");
});

test("回滚在途时不进入删除确认：⋯ 菜单的「删除」点了不切回默认、不发请求", () => {
  const active = docV2({ revision: 4, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d2" }, previous: { themeId: "snowtale", version: "1.0.1", digest: "d1" }, settings: { snowtale: {} } });
  const { root, client, open } = makeFixture({ doc: active, sessionStatus: { state: "failed", lastFault: { themeId: "snowtale", code: "gpu_context" } } });
  const theme = { id: "snowtale", state: "installed", installedVersion: "1.0.0", bytes: { raw: 1434823, compressed: 312109 }, reclaimable: 1434823, shared: false, latest: null };
  open(listingFixture({ themes: [theme] }));
  root.dispatchEvent("click", root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]'));   /* 回滚在途 */
  assert.equal(stateOf(root, "snowtale").textContent, "正在回滚…");
  client.requests.length = 0; client.applies.length = 0;
  root.dispatchEvent("click", menuBtn(root, "snowtale"));
  root.dispatchEvent("click", root.querySelector('[data-theme-menu-item="remove"]'));
  assert.equal(client.requests.length, 0, "不发任何请求");
  assert.equal(client.applies.length, 0, "不切回默认");
  assert.doesNotMatch(stateOf(root, "snowtale").textContent, /确认删除|切回默认|准备删除/, "不进入删除确认");
});

test("主题有在途操作时不切到「资源损坏」视图：操作收尾后才说明并给「校验并修复」", () => {
  const { root, client, open } = makeFixture();
  const theme = { id: "snowtale", state: "installed", installedVersion: "1.0.0", bytes: { raw: 1434823, compressed: 312109 }, reclaimable: 1434823, shared: false, latest: null, damaged: 1 };
  open(listingFixture({ themes: [theme], operations: [{ operationId: "op-1", themeId: "snowtale", intent: "update", stage: "download", received: 40, total: 100, cancellable: true }] }));
  assert.equal(errorBox(root, "snowtale").hidden, true, "操作在途：不显示资源损坏视图");
  client.emit({ type: "progress", operationId: "op-1", themeId: "snowtale", intent: "update", seq: 9, stage: "done" });
  assert.equal(errorBox(root, "snowtale").hidden, false, "操作收尾后显示");
  assert.match(errorBox(root, "snowtale").textContent, /资源损坏/);
});

test("回滚回「配置已被其他窗口修改」后点「刷新」：清掉这条错误，会话故障的「回滚」入口回来", () => {
  const active = docV2({ revision: 4, activeThemeId: "snowtale", lock: { themeId: "snowtale", version: "1.0.0", digest: "d2" }, previous: { themeId: "snowtale", version: "1.0.1", digest: "d1" }, settings: { snowtale: {} } });
  const { root, client, open } = makeFixture({ doc: active, sessionStatus: { state: "failed", lastFault: { themeId: "snowtale", code: "gpu_context" } } });
  open();
  const retry = () => root.querySelector('[data-theme-card="snowtale"] [data-theme-error-retry]');
  root.dispatchEvent("click", retry());   /* 回滚在途 */
  client.requests.find((r) => r.action === "theme-rollback").done({ ok: false, error: "revision_conflict" });   /* 在途的这一瞬别的窗口改了配置 */
  assert.match(errorBox(root, "snowtale").textContent, /其他窗口修改/);
  assert.equal(retry().textContent, "刷新");
  root.dispatchEvent("click", retry());
  assert.doesNotMatch(errorBox(root, "snowtale").textContent, /其他窗口修改/, "刷新后这条错误清掉");
  assert.equal(retry().textContent, "回滚", "会话故障的回滚入口回来，不用关面板重开");
});
