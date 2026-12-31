"use strict";
/* tests/overlay-theme-center-w2.test.cjs —— W2 A08「设置」独占测试（租约 W2-A08-01，IF-v1.1 §C／E）。
 * 覆盖：顶栏语义（恢复原生保留每包设置与锁、总开关恢复原选择、五档／联动写偏好层＋policyChanged）、
 * 栅格类名按容器宽度切 3/2/1 列、卡片状态文字＋图标并用、降级原因与「档位 —」缺省、
 * theme-list.diagnostics.incompatible 展示、暂停态、键盘可达。面板测试范式与 overlay-theme-center.test.cjs 同源。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const dom = require(path.join(ROOT, "tests/helpers/theme-core-dom.cjs"));

const CTX_FILES = ["05-theme-catalog.js", "05-theme-thumbnail.js", "05-theme-client.js", "05-theme-draft.js", "05-theme-center.js"];
const ctx = vm.createContext({ setTimeout, clearTimeout, TextEncoder });
globalThis.__themeCenterW2Ctx = ctx;
for (const name of CTX_FILES) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), ctx, { filename: name });
}

/* Core 偏好层替身（00 分片 state：themePolicy／themeLink）＋ persist／zuThemeSession.policyChanged 间谍。 */
const lsStore = {};
let persistCalls = 0, policyChangedCalls = 0;
ctx.localStorage = {
  getItem: (k) => (Object.prototype.hasOwnProperty.call(lsStore, k) ? lsStore[k] : null),
  setItem: (k, v) => { lsStore[k] = String(v); },
  removeItem: (k) => { delete lsStore[k]; },
};
ctx.state = { themePolicy: "auto", themeLink: 1 };
ctx.persist = () => { persistCalls++; lsStore["zusage3.themePolicy"] = ctx.state.themePolicy; lsStore["zusage3.themeLink"] = ctx.state.themeLink ? "1" : "0"; };
ctx.zuThemeSession = { policyChanged() { policyChangedCalls++; } };

function resetPrefs() {
  for (const k of Object.keys(lsStore)) delete lsStore[k];
  persistCalls = 0; policyChangedCalls = 0;
  ctx.state.themePolicy = "auto"; ctx.state.themeLink = 1;
}

function docV2(overrides) {
  const o = Object.assign({}, overrides);
  if (o.schemaVersion === 3) return Object.assign({ schemaVersion: 3, revision: 1, activeThemeIds: [], locks: {}, previousLocks: {}, runtime: { quality: "adaptive" }, settings: {} }, o);
  const locks = {}, previousLocks = {};
  if (o.lock && o.lock.themeId) locks[o.lock.themeId] = o.lock;
  if (o.previous && o.previous.themeId) previousLocks[o.previous.themeId] = o.previous;
  return { schemaVersion: 3, revision: o.revision !== undefined ? o.revision : 1, activeThemeIds: Object.keys(locks).sort(), locks, previousLocks, runtime: o.runtime || { quality: "adaptive" }, settings: o.settings || {} };
}

function clientStub(doc) {
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const api = { requests: [], applies: [], subs: [], evtSubs: [], current: doc, loadErr: null };
  api.snapshot = () => api.current && JSON.parse(JSON.stringify(api.current));
  api.subscribe = (fn) => { api.subs.push(fn); return () => { const i = api.subs.indexOf(fn); if (i >= 0) api.subs.splice(i, 1); }; };
  api.onEvent = (fn) => { api.evtSubs.push(fn); return () => { const i = api.evtSubs.indexOf(fn); if (i >= 0) api.evtSubs.splice(i, 1); }; };
  api.onRefresh = (fn) => { api.evtSubs.push(fn); return () => {}; };
  api.publish = (next) => { api.current = next; api.subs.slice().forEach((fn) => fn(copy(next))); };
  api.emit = (evt) => api.evtSubs.slice().forEach((fn) => fn(evt));
  api.request = (action, payload, done) => { api.requests.push({ action, payload, done }); return "r" + api.requests.length; };
  api.apply = (expected, candidate, done) => { api.applies.push({ expected, candidate, done }); return "a" + api.applies.length; };
  api.loadError = () => api.loadErr;
  api.lang = () => "zh";
  api.tokens = () => ({ scene: {}, color: {} });
  api.replyList = (listing) => { const req = api.requests.find((r) => r.action === "theme-list" && r.done); if (req) { req.done(listing); req.done = null; } };
  return api;
}

function listingFixture(overrides) {
  return Object.assign({ ok: true,
    themes: [{ id: "snowtale", state: "available", installedVersion: null, bytes: { raw: 6291456, compressed: 2359296 }, reclaimable: 0, shared: 0 }],
    operations: [], catalog: { snowtale: { latest: null } }, channel: "stable", diagnostics: {} }, overrides);
}

const TWO_ACTIVE = () => docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["snowtale", "frostrink"],
  locks: { snowtale: { themeId: "snowtale", version: "1.5.17", digest: "d1" }, frostrink: { themeId: "frostrink", version: "1.2.2", digest: "d2" } },
  settings: { snowtale: { density: 170 } } });
const SNOWTALE_ACTIVE = () => docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["snowtale"],
  locks: { snowtale: { themeId: "snowtale", version: "1.5.17", digest: "d1" } }, settings: { snowtale: { density: 170 } } });
const LISTING_BOTH = () => listingFixture({ themes: [
  { id: "snowtale", state: "installed", installedVersion: "1.5.17", bytes: { raw: 2142901, compressed: 458675 } },
  { id: "frostrink", state: "installed", installedVersion: "1.2.2", bytes: { raw: 344871, compressed: 78055 } }] });

function makeFixture(opts) {
  opts = opts || {};
  resetPrefs();
  const client = clientStub(opts.doc || docV2());
  const w = dom.dialogWorld();
  const session = opts.session === null ? null : {
    status: () => (opts.sessionStatus || { state: "idle" }),
    openSettings() {}, closeSettings() {}, applySettingsEdit() {},
  };
  const root = dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-w2"));
  const center = ctx.zuThemeCreateCenter({ root, client, L: opts.lang === "en" ? (zh, en) => en : (zh) => zh, session, document: w.document, navigate: () => {} });
  function open(list) { assert.equal(center.open(), true); client.replyList(list || listingFixture(opts.listing)); return center; }
  return { center, root, client, open, w };
}

const stateOf = (root, id) => root.querySelector(`[data-theme-state="${id}"]`);
const runOf = (root, id) => root.querySelector(`[data-theme-run="${id}"]`);
const icoOf = (root, id) => root.querySelector(`[data-theme-ico="${id}"]`);
/* vm 上下文里产出的数组／对象与宿主 realm 原型不同，deepStrictEqual 前先 JSON 往返（同既有 center 测试的 copy 手法）。 */
const copy = (v) => JSON.parse(JSON.stringify(v));

test("顶栏新控件：恢复原生按钮、五档下拉、联动开关、预设组——语义、枚举与读屏命名", () => {
  const { root, open } = makeFixture();
  open();
  const nat = root.querySelector('[data-theme-action="native"]');
  assert.ok(nat, "恢复原生按钮存在");
  assert.equal(nat.tagName, "button");
  assert.equal(nat.getAttribute("type"), "button");
  assert.ok(nat.getAttribute("aria-label"), "恢复原生带读屏命名");
  const pol = root.querySelector("[data-theme-policy]");
  assert.equal(pol.tagName, "select", "全局档是原生 select（键盘可达）");
  assert.ok(pol.getAttribute("aria-label"));
  assert.deepEqual(pol.children.map((o) => o.getAttribute("value")), ["auto", "quality", "eco", "focus", "static"], "五档枚举齐全");
  const link = root.querySelector("[data-theme-link]");
  assert.equal(link.tagName, "input");
  assert.ok(link.getAttribute("aria-label"), "联动开关带读屏命名");
  const group = root.querySelector('[role="group"]');
  assert.ok(group && group.getAttribute("aria-label"), "预设组带 role=group 与命名");
  assert.equal(group.querySelectorAll("[data-theme-preset]").length, 3, "三个基础预设");
  const nameInput = root.querySelector("[data-theme-combo-name]");
  assert.equal(nameInput.getAttribute("type"), "text");
  assert.ok(nameInput.getAttribute("aria-label"));
});

test("恢复原生＝候选只清 activeThemeIds：每包设置原样随行、不删锁不回滚、偏好不被抹掉", () => {
  const { root, client, open } = makeFixture({ doc: TWO_ACTIVE() });
  open();
  root.dispatchEvent("click", root.querySelector('[data-theme-action="native"]'));
  assert.equal(client.applies.length, 1, "走一次 CAS 应用");
  const cand = client.applies[0].candidate;
  assert.deepEqual(copy(cand.activeThemeIds), [], "activeThemeIds → []");
  assert.deepEqual(copy(cand.settings), { snowtale: { density: 170 } }, "每包设置保留");
  assert.ok(!("locks" in cand), "锁不在候选里（不动锁）");
  assert.ok(!client.requests.some((r) => r.action === "theme-remove" || r.action === "theme-rollback"), "不删锁、不回滚");
  assert.equal(ctx.state.themePolicy, "auto", "全局档偏好不被抹掉");
  assert.equal(ctx.state.themeLink, 1, "联动偏好不被抹掉");
  assert.equal(persistCalls, 0, "恢复原生不写偏好层");
});

test("总开关恢复原选择：关记住原选择，开＝串行 theme-prepare(apply) 逐个启用（同窗口单在途），全落锁后一次 CAS 收口", () => {
  const { root, client, open } = makeFixture({ doc: TWO_ACTIVE(), listing: LISTING_BOTH() });
  open(LISTING_BOTH());
  root.dispatchEvent("click", root.querySelector('[data-theme-action="native"]'));
  client.applies[0].done({ ok: true, snapshot: docV2({ schemaVersion: 3, revision: 3, activeThemeIds: [], locks: {}, settings: { snowtale: { density: 170 } } }) });
  const m = root.querySelector("[data-theme-master]");
  m.checked = true;
  root.dispatchEvent("change", m);
  const preps = () => client.requests.filter((r) => r.action === "theme-prepare");
  assert.equal(preps().length, 1, "同窗口单在途：先只启用第一个（并行发第二个会被 busy 拒，2026-12-31 真机）");
  assert.ok(preps().every((r) => r.payload.intent === "apply"), "复用 theme-prepare(apply) 路径，不重复下载");
  let act = [];   /* 权威活动集由测试跟踪（手工 done 回执不发布快照，client.current 仍是恢复原生前的旧文档） */
  const settle = (themeId, rev) => {
    const opId = "op-" + themeId;
    client.emit({ type: "progress", operationId: opId, themeId, intent: "apply", seq: 1, stage: "commit" });
    act = act.concat([themeId]).sort();
    const locks = {};
    act.forEach((id) => { locks[id] = { themeId: id, version: "1.0.0", digest: "dm-" + id }; });
    client.publish(docV2({ schemaVersion: 3, revision: rev, activeThemeIds: act, locks }));
    client.emit({ type: "progress", operationId: opId, themeId, intent: "apply", seq: 2, stage: "done" });
  };
  settle(preps()[0].payload.themeId, 4);
  assert.equal(preps().length, 2, "第一项落定后才启用第二项");
  settle(preps()[1].payload.themeId, 5);
  assert.equal(client.applies.length, 2, "恢复原生一笔＋全部落锁后收口一笔（候选含未激活 id 必回 invalid_config）");
  assert.deepEqual(copy(client.applies[1].candidate.activeThemeIds).sort(), ["frostrink", "snowtale"], "候选＝原选择");
  assert.ok(client.applies[1].candidate.activeThemeIds.every((id) => !!client.current.locks[id]), "候选 ⊆ locks（守合同）");
  assert.equal(ctx.state.themePolicy, "auto", "偏好不变");
  client.applies[1].done({ ok: true, snapshot: docV2({ schemaVersion: 3, revision: 6, activeThemeIds: ["frostrink", "snowtale"], locks: { frostrink: { themeId: "frostrink", version: "1.2.2", digest: "d2" }, snowtale: { themeId: "snowtale", version: "1.5.17", digest: "d1" } }, settings: { snowtale: { density: 170 } } }) });
  assert.ok(root.querySelector("[data-theme-status]").textContent.includes("已恢复原选择"), "收口备注（成功口径）");
});

test("全局档与联动开关写 Core 偏好层并触发 policyChanged（存在才调）", () => {
  const { root, open } = makeFixture();
  open();
  const pol = root.querySelector("[data-theme-policy]");
  pol.value = "eco";
  root.dispatchEvent("change", pol);
  assert.equal(ctx.state.themePolicy, "eco", "五档写入偏好层");
  assert.ok(persistCalls >= 1, "persist 被调用");
  assert.ok(policyChangedCalls >= 1, "zuThemeSession.policyChanged 被调用");
  assert.equal(root.querySelector("[data-theme-policy]").value, "eco", "sync 回读偏好");
  const link = root.querySelector("[data-theme-link]");
  link.checked = false;
  root.dispatchEvent("change", link);
  assert.equal(ctx.state.themeLink, 0, "联动写入偏好层");
  assert.equal(lsStore["zusage3.themeLink"], "0", "按 zusage3.themeLink 键持久化");
});

test("栅格类名按容器宽度切换 3／2／1 列", () => {
  const { root, center, open } = makeFixture();
  open();
  const grid = root.querySelector("[data-theme-cards]");
  const setW = (wpx) => { grid.clientWidth = wpx; center.sync(); };
  setW(900);
  assert.ok(grid.hasClass("zu-cols-3"), "宽屏三列（三包等宽）");
  setW(600);
  assert.ok(grid.hasClass("zu-cols-2"), "中屏两列");
  setW(320);
  assert.ok(grid.hasClass("zu-cols-1"), "窄屏单列");
  setW(900);
  assert.ok(grid.hasClass("zu-cols-3"), "回宽恢复三列");
});

test("卡片状态文字＋图标并用：图标独立 aria-hidden 节点，状态行文字不受污染", () => {
  const { root, open } = makeFixture({
    doc: SNOWTALE_ACTIVE(),
    sessionStatus: { state: "ready", instances: [{ id: "a".repeat(32), themeId: "snowtale", mode: "live", state: "ready", caps: { ai: true, events: true }, version: "1.5.17" }] },
  });
  open();
  const ico = icoOf(root, "snowtale");
  assert.equal(ico.textContent, "●", "使用中图标");
  assert.equal(ico.getAttribute("aria-hidden"), "true", "图标纯装饰");
  assert.equal(ico.hidden, false);
  assert.ok(runOf(root, "snowtale").textContent.includes("运行中"), "运行摘要：running");
  assert.ok(runOf(root, "snowtale").textContent.includes("档位 —"), "policy 缺省显示「—」");
  assert.equal(stateOf(root, "snowtale").textContent, "使用中", "安装状态行文字保持原语义（图标不混入）");
});

test("降级原因展示：degraded 实例＋policy level/reason 进运行摘要；暂停态给「已暂停」", () => {
  const { root, open } = makeFixture({
    doc: SNOWTALE_ACTIVE(),
    sessionStatus: { state: "degraded", instances: [{ themeId: "snowtale", mode: "live", state: "degraded", caps: {}, version: "1.5.17" }], policy: { mode: "eco", level: 2, reason: "busy" } },
  });
  open();
  const run = runOf(root, "snowtale").textContent;
  assert.ok(run.includes("降级运行"), "实例 degraded 状态词");
  assert.ok(run.includes("已降级"), "policy 降级说明");
  assert.ok(run.includes("繁忙"), "降级原因（busy）");
  const second = makeFixture({
    doc: SNOWTALE_ACTIVE(),
    sessionStatus: { state: "suspended", instances: [{ themeId: "snowtale", mode: "live", state: "suspended", caps: {}, version: "1.5.17" }], policy: { mode: "eco", level: 1, reason: "hidden" } },
  });
  second.open();
  assert.ok(runOf(second.root, "snowtale").textContent.includes("已暂停"), "suspended 状态词");
});

test("实例 caps.policy 决定实际降级文案：false 写「不支持档位·保持原样」，true／未定义沿用「已降级」（中英）", () => {
  const listing3 = { themes: [
    { id: "snowtale", state: "installed", installedVersion: "1.5.17", bytes: { raw: 2142901, compressed: 458675 } },
    { id: "frostrink", state: "installed", installedVersion: "1.2.2", bytes: { raw: 344871, compressed: 78055 } },
    { id: "obsidian", state: "installed", installedVersion: "1.1.0", bytes: { raw: 259808, compressed: 48885 } }] };
  const sessionStatus = { state: "ready", policy: { mode: "static", level: 3, reason: "user" }, instances: [
    { themeId: "snowtale", mode: "live", state: "ready", caps: { policy: true }, version: "1.5.17" },
    { themeId: "frostrink", mode: "live", state: "ready", caps: { policy: false }, version: "1.2.2" },
    { themeId: "obsidian", mode: "live", state: "ready", caps: {}, version: "1.1.0" },
  ] };
  const zh = makeFixture({ doc: docV2(), listing: listing3, sessionStatus });
  zh.open();
  assert.ok(runOf(zh.root, "snowtale").textContent.includes("已降级"), "实例 A caps.policy=true → 已降级");
  const runB = runOf(zh.root, "frostrink").textContent;
  assert.ok(runB.includes("不支持档位·保持原样"), "实例 B caps.policy=false → 不支持档位·保持原样");
  assert.ok(!runB.includes("已降级"), "实例 B 不写「已降级」");
  assert.ok(runOf(zh.root, "obsidian").textContent.includes("已降级"), "实例 C caps.policy 未定义 → 沿用已降级（兼容旧桩／旧 Core）");
  const en = makeFixture({ doc: docV2(), listing: listing3, sessionStatus, lang: "en" });
  en.open();
  assert.ok(runOf(en.root, "snowtale").textContent.includes("Reduced"), "实例 A 英文 Reduced");
  const runBEn = runOf(en.root, "frostrink").textContent;
  assert.ok(runBEn.includes("Tier not supported · unchanged"), "实例 B 英文 Tier not supported · unchanged");
  assert.ok(!runBEn.includes("Reduced"), "实例 B 英文不写 Reduced");
  assert.ok(runOf(en.root, "obsidian").textContent.includes("Reduced"), "实例 C 英文沿用 Reduced");
});

/* r13（W5-A08-13）：「联动生效」三条件门——本实例 caps.link＋面板联动偏好（与 [data-theme-link] 同一份偏好状态，缺省开）＋
 * sessCache.instances 里另有 mode==="live" 且 caps.link 的对端实例；三条件同时成立才追加，不满足不写任何联动文案。 */
const LINK_BOTH_STATUS = () => ({ state: "ready", instances: [
  { themeId: "snowtale", mode: "live", state: "ready", caps: { link: true }, version: "1.5.17" },
  { themeId: "frostrink", mode: "live", state: "ready", caps: { link: true }, version: "1.2.2" }] });

test("联动生效三条件门：偏好开＋两个 caps.link live 实例 → 两卡都显示（中英）", () => {
  const zh = makeFixture({ doc: TWO_ACTIVE(), listing: LISTING_BOTH(), sessionStatus: LINK_BOTH_STATUS() });
  zh.open();
  assert.ok(runOf(zh.root, "snowtale").textContent.includes("联动生效"), "偏好开＋双对端：snowtale 显示联动生效");
  assert.ok(runOf(zh.root, "frostrink").textContent.includes("联动生效"), "偏好开＋双对端：frostrink 显示联动生效");
  const en = makeFixture({ doc: TWO_ACTIVE(), listing: LISTING_BOTH(), sessionStatus: LINK_BOTH_STATUS(), lang: "en" });
  en.open();
  assert.ok(runOf(en.root, "snowtale").textContent.includes("Linked"), "偏好开＋双对端：snowtale 显示 Linked");
  assert.ok(runOf(en.root, "frostrink").textContent.includes("Linked"), "偏好开＋双对端：frostrink 显示 Linked");
});

test("联动生效三条件门：偏好关（与 [data-theme-link] 同一份偏好）→ 都不显示（中英）", () => {
  const zh = makeFixture({ doc: TWO_ACTIVE(), listing: LISTING_BOTH(), sessionStatus: LINK_BOTH_STATUS() });
  zh.open();
  assert.ok(runOf(zh.root, "snowtale").textContent.includes("联动生效"), "前置：同一偏好状态在开时显示");
  const link = zh.root.querySelector("[data-theme-link]");
  link.checked = false;
  zh.root.dispatchEvent("change", link);
  assert.equal(ctx.state.themeLink, 0, "开关写偏好层 themeLink=0");
  assert.ok(!runOf(zh.root, "snowtale").textContent.includes("联动生效"), "偏好关：snowtale 不显示联动生效");
  assert.ok(!runOf(zh.root, "frostrink").textContent.includes("联动生效"), "偏好关：frostrink 不显示联动生效");
  const en = makeFixture({ doc: TWO_ACTIVE(), listing: LISTING_BOTH(), sessionStatus: LINK_BOTH_STATUS(), lang: "en" });
  en.open();
  const linkEn = en.root.querySelector("[data-theme-link]");
  linkEn.checked = false;
  en.root.dispatchEvent("change", linkEn);
  assert.ok(!runOf(en.root, "snowtale").textContent.includes("Linked"), "偏好关：snowtale 不显示 Linked");
  assert.ok(!runOf(en.root, "frostrink").textContent.includes("Linked"), "偏好关：frostrink 不显示 Linked");
});

test("联动生效三条件门：偏好开但仅一个 caps.link 实例（对端 caps:{}）→ 都不显示（中英）", () => {
  const sessionStatus = { state: "ready", instances: [
    { themeId: "snowtale", mode: "live", state: "ready", caps: { link: true }, version: "1.5.17" },
    { themeId: "frostrink", mode: "live", state: "ready", caps: {}, version: "1.2.2" }] };
  const zh = makeFixture({ doc: TWO_ACTIVE(), listing: LISTING_BOTH(), sessionStatus });
  zh.open();
  assert.ok(!runOf(zh.root, "snowtale").textContent.includes("联动生效"), "无 live caps.link 对端：snowtale 不显示");
  assert.ok(!runOf(zh.root, "frostrink").textContent.includes("联动生效"), "无 live caps.link 对端：frostrink 不显示");
  const en = makeFixture({ doc: TWO_ACTIVE(), listing: LISTING_BOTH(), sessionStatus, lang: "en" });
  en.open();
  assert.ok(!runOf(en.root, "snowtale").textContent.includes("Linked"), "无对端：snowtale 不显示 Linked");
  assert.ok(!runOf(en.root, "frostrink").textContent.includes("Linked"), "无对端：frostrink 不显示 Linked");
});

test("theme-list.diagnostics.incompatible 在运行摘要行展示（主题＋键）", () => {
  const listing = listingFixture({ diagnostics: { incompatible: [{ themeId: "snowtale", lockDigest: "zz", keys: ["density", "flake"] }] } });
  const { root, open } = makeFixture({ doc: SNOWTALE_ACTIVE() });
  open(listing);
  const run = runOf(root, "snowtale").textContent;
  assert.ok(run.includes("不兼容"), "不兼容说明");
  assert.ok(run.includes("density"), "不兼容键名");
});

test("键盘可达：预览确认／取消、组合保存／导入均为原生 button[type=button]", () => {
  const { root, open } = makeFixture();
  open();
  for (const sel of ['[data-theme-action="native"]', '[data-theme-action="combo-save"]', '[data-theme-action="combo-import"]', "[data-theme-combo-confirm]", "[data-theme-combo-cancel]"]) {
    const el = root.querySelector(sel);
    assert.equal(el.tagName, "button", sel + " 是 button");
    assert.equal(el.getAttribute("type"), "button", sel + " type=button");
  }
  assert.equal(root.querySelector("[data-theme-combo-preview]").getAttribute("role"), null, "预览块不是独立 role（差异文本走 role=status）");
  assert.ok(root.querySelector("[data-theme-combo-diff]").getAttribute("role") === "status");
});
