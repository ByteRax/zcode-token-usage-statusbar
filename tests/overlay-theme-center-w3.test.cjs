"use strict";
/* tests/overlay-theme-center-w3.test.cjs —— W4 A08「设置」独占测试（租约 W4-A08-01，IF-v2 §J）。
 * 覆盖：「自定义配置」弹框顶栏四件套——还原＝会话按权威快照重发表单（回到打开时的值）、
 * 取消＝丢弃草稿（不提交）并撤表单、焦点回发起按钮，应用＝唯一落盘口（会话 CAS applySettingsEdit），
 * 临时预览＝只改 draft 的明示开关（零请求、零提交、不落盘，aria-pressed 钉住）；
 * 125%／200% 缩放下栅格列数与四件套按钮排可换行；缩略图走本地静帧、预览不触发 live 挂载；
 * 卡片「当前场景摘要」读包诊断行 scene／sceneReason（resmon rows），缺席不显示。
 * 面板测试范式与 tests/overlay-theme-center-w2.test.cjs 同源。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const dom = require(path.join(ROOT, "tests/helpers/theme-core-dom.cjs"));

const CTX_FILES = ["05-theme-catalog.js", "05-theme-thumbnail.js", "05-theme-client.js", "05-theme-draft.js", "05-theme-center.js"];
const ctx = vm.createContext({ setTimeout, clearTimeout, TextEncoder });
globalThis.__themeCenterW3Ctx = ctx;
for (const name of CTX_FILES) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), ctx, { filename: name });
}

const lsStore = {};
ctx.localStorage = {
  getItem: (k) => (Object.prototype.hasOwnProperty.call(lsStore, k) ? lsStore[k] : null),
  setItem: (k, v) => { lsStore[k] = String(v); },
  removeItem: (k) => { delete lsStore[k]; },
};
ctx.state = { themePolicy: "auto", themeLink: 1 };
ctx.persist = () => {};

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
  api.onEvent = (fn) => { api.evtSubs.push(fn); return () => {}; };
  api.emit = (evt) => api.evtSubs.slice().forEach((fn) => fn(evt));
  api.onRefresh = (fn) => { api.evtSubs.push(fn); return () => {}; };
  api.publish = (next) => { api.current = next; api.subs.slice().forEach((fn) => fn(copy(next))); };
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
const LIST_INSTALLED = () => listingFixture({ themes: [{ id: "snowtale", state: "installed", installedVersion: "1.5.17", bytes: { raw: 2142901, compressed: 458675 } }] });
const SNOWTALE_ACTIVE = () => docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["snowtale"],
  locks: { snowtale: { themeId: "snowtale", version: "1.5.17", digest: "d1" } }, settings: { snowtale: { density: 170 } } });

/* 会话桩：openSettings/closeSettings/applySettingsEdit/discardEdit 全间谍；applyResult 决定 CAS 回执；
 * noDiscard 模拟没有 discardEdit 的旧会话（热换窗口）。 */
function sessionStub(opts) {
  opts = opts || {};
  const calls = { openSettings: [], closeSettings: 0, apply: [], discard: [] };
  const session = {
    status: () => (opts.status || { state: "idle" }),
    openSettings(slot, themeId) { calls.openSettings.push({ slot, themeId }); },
    closeSettings() { calls.closeSettings++; },
    applySettingsEdit(done) {
      if (opts.noEdit) return false;
      calls.apply.push(1);
      if (opts.applyResult !== undefined) done(opts.applyResult);
      return true;
    },
  };
  if (!opts.noDiscard) session.discardEdit = (themeId) => { calls.discard.push(themeId); };
  return { session, calls };
}

function makeFixture(opts) {
  opts = opts || {};
  const client = clientStub(opts.doc || SNOWTALE_ACTIVE());
  const w = dom.dialogWorld();
  const ss = sessionStub(opts);
  const root = dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-w3"));
  const center = ctx.zuThemeCreateCenter({ root, client, L: (zh) => zh, session: ss.session, document: w.document, navigate: () => {} });
  function open(list) { assert.equal(center.open(), true); client.replyList(list || LIST_INSTALLED()); return center; }
  function openCfg() {
    const btn = root.querySelector('[data-theme-config="snowtale"]');
    root.dispatchEvent("click", btn);
    const dlg = w.document.body.children[w.document.body.children.length - 1];
    assert.equal(dlg.getAttribute("role"), "dialog", "配置弹框已打开");
    return { btn, dlg };
  }
  return { center, root, client, open, openCfg, w, calls: ss.calls };
}

const cfgSel = {
  restore: "[data-theme-config-restore]", cancel: "[data-theme-config-cancel]",
  apply: "[data-theme-config-apply]", preview: "[data-theme-config-preview]",
  close: "[data-theme-config-close]", note: "[data-theme-config-note]", slot: "[data-theme-settings-slot]",
};
const dlgOf = (w) => w.document.body.children.find((n) => n.getAttribute("role") === "dialog") || null;
/* 迷你 DOM 只支持标签名与 [attr] 选择器，类名/子代要手写遍历。 */
const walkAll = (n, out) => { out = out || []; (n.children || []).forEach((c) => { out.push(c); walkAll(c, out); }); return out; };
const runOf = (root, id) => root.querySelector(`[data-theme-run="${id}"]`);

test("四件套在顶栏：还原／取消／应用／临时预览依序就位，原生 button 带读屏命名，临时预览带 aria-pressed 初值", () => {
  const { root, open, openCfg, w } = makeFixture();
  open();
  const { dlg } = openCfg();
  const card = dlg.children[0];
  const head = card.children[0];
  const acts = head.children.find((n) => n.hasClass && n.hasClass("zu-theme-cfg-actions"));
  assert.ok(acts, "顶栏有按钮排容器");
  assert.deepEqual(acts.children.map((n) => n.hasAttribute("data-theme-config-restore") ? "restore" : n.hasAttribute("data-theme-config-cancel") ? "cancel" : n.hasAttribute("data-theme-config-apply") ? "apply" : "preview"), ["restore", "cancel", "apply", "preview"], "顺序＝还原、取消、应用、临时预览（06-ART）");
  for (const key of ["restore", "cancel", "apply", "preview"]) {
    const el = dlg.querySelector(cfgSel[key]);
    assert.equal(el.tagName, "button", key + " 是 button");
    assert.equal(el.getAttribute("type"), "button", key + " type=button（键盘可达）");
    assert.ok(el.getAttribute("aria-label"), key + " 带读屏命名");
  }
  assert.equal(dlg.querySelector(cfgSel.preview).getAttribute("aria-pressed"), "false", "临时预览初态＝未开启");
  assert.ok(dlg.querySelector(cfgSel.note).getAttribute("role") === "status", "操作说明行走 role=status");
});

test("还原＝回到打开时快照：会话按权威快照重发表单（同槽位同主题），弹框保持、说明行点明", () => {
  const { root, client, open, openCfg, calls, w } = makeFixture();
  open();
  const { dlg } = openCfg();
  assert.equal(calls.openSettings.length, 1, "打开＝第一次 openSettings");
  assert.equal(calls.discard.length, 0, "打开弹框不作废任何草稿");
  const slot = dlg.querySelector(cfgSel.slot);
  dlg.dispatchEvent("click", dlg.querySelector(cfgSel.restore));
  assert.equal(calls.openSettings.length, 2, "还原＝重发 ui（第二次 openSettings）");
  assert.equal(calls.openSettings[1].slot, slot, "同一表单槽位");
  assert.equal(calls.openSettings[1].themeId, "snowtale", "同一主题");
  assert.ok(dlgOf(w), "弹框保持打开");
  assert.ok(dlg.querySelector(cfgSel.note).textContent.includes("还原"), "说明行点明已还原");
  assert.equal(client.applies.length, 0, "还原不落盘");
  assert.equal(calls.apply.length, 0, "还原不走 CAS");
});

/* 每日巡检 2027-01-01 WDA-557：还原必须作废会话侧的在途草稿。openSettings 对同主题重开有意保留草稿，而包侧只在
 * 用户输入时发 edit 帧——不丢的话，还原后点 ✕（dropSlot → applySettingsEdit）会把还原前的改动落盘，与说明行
 * 「未保存的改动已丢弃」相反。会话层 discardEdit 的效果由 tests/theme-link-arbiter.test.cjs 钉住。 */
test("还原作废会话侧草稿：discardEdit(该主题) 恰一次并照常重发 ui；打开弹框不误伤草稿；旧会话没有 discardEdit 时照旧还原", () => {
  const { open, openCfg, calls } = makeFixture();
  open();
  const { dlg } = openCfg();
  dlg.dispatchEvent("click", dlg.querySelector(cfgSel.restore));
  assert.deepEqual(calls.discard, ["snowtale"], "还原＝discardEdit(该主题) 恰一次");
  assert.equal(calls.openSettings.length, 2, "还原照常重发 ui（第二次 openSettings）");
  const old = makeFixture({ noDiscard: true });
  old.open();
  const { dlg: dlg2 } = old.openCfg();
  assert.doesNotThrow(() => dlg2.dispatchEvent("click", dlg2.querySelector(cfgSel.restore)), "旧会话没有 discardEdit：还原不抛错");
  assert.equal(old.calls.openSettings.length, 2, "旧会话：照旧只重发表单");
});

test("取消＝丢弃草稿恢复焦点：不提交、撤表单、弹框关闭、焦点回「自定义配置」按钮", () => {
  const { root, open, openCfg, calls, w } = makeFixture();
  open();
  const { btn, dlg } = openCfg();
  dlg.dispatchEvent("click", dlg.querySelector(cfgSel.cancel));
  assert.equal(dlgOf(w), null, "弹框已关闭");
  assert.equal(calls.apply.length, 0, "取消不提交（丢弃草稿）");
  assert.equal(calls.closeSettings, 1, "表单撤下");
  assert.equal(btn.focused, true, "焦点恢复到发起按钮");
});

test("应用＝CAS：会话 applySettingsEdit 提交、弹框保持；成功给「已保存」，无草稿说明、失败给重试口径", () => {
  const okCase = makeFixture({ applyResult: { ok: true, snapshot: docV2({ schemaVersion: 3, revision: 3, activeThemeIds: ["snowtale"], locks: SNOWTALE_ACTIVE().locks, settings: { snowtale: { density: 220 } } }) } });
  okCase.open();
  const { dlg } = okCase.openCfg();
  dlg.dispatchEvent("click", dlg.querySelector(cfgSel.apply));
  assert.equal(okCase.calls.apply.length, 1, "应用＝一次会话 CAS");
  assert.ok(dlgOf(okCase.w), "应用后弹框保持（可继续改）");
  assert.ok(dlg.querySelector(cfgSel.note).textContent.includes("已保存"), "成功说明");
  const noEdit = makeFixture({ noEdit: true });
  noEdit.open();
  const dlg2 = noEdit.openCfg().dlg;
  dlg2.dispatchEvent("click", dlg2.querySelector(cfgSel.apply));
  assert.ok(dlg2.querySelector(cfgSel.note).textContent.includes("没有可应用的修改"), "无草稿说明");
  const failCase = makeFixture({ applyResult: { ok: false, error: "revision_conflict" } });
  failCase.open();
  const dlg3 = failCase.openCfg().dlg;
  dlg3.dispatchEvent("click", dlg3.querySelector(cfgSel.apply));
  assert.ok(dlg3.querySelector(cfgSel.note).textContent.includes("保存失败"), "失败口径");
});

test("临时预览＝只改 draft 不落盘：aria-pressed 切换、零请求零提交、可取消回初态", () => {
  const { root, client, open, openCfg, calls } = makeFixture();
  open();
  const { dlg } = openCfg();
  const pv = dlg.querySelector(cfgSel.preview);
  const reqsBefore = client.requests.length;
  dlg.dispatchEvent("click", pv);
  assert.equal(pv.getAttribute("aria-pressed"), "true", "开启后 aria-pressed=true");
  assert.ok(dlg.querySelector(cfgSel.note).textContent.includes("临时预览"), "说明行点明预览态");
  assert.ok(dlg.querySelector(cfgSel.note).textContent.includes("未保存"), "说明行点明不落盘");
  assert.equal(calls.apply.length, 0, "预览不走 CAS");
  assert.equal(client.applies.length, 0, "预览不写草稿机");
  assert.equal(client.requests.length, reqsBefore, "预览不发任何新请求");
  dlg.dispatchEvent("click", pv);
  assert.equal(pv.getAttribute("aria-pressed"), "false", "再点退出预览");
  assert.equal(client.applies.length, 0, "退出预览仍不落盘");
});

test("125%／200% 缩放：栅格随容器实测宽降列（两列→单列），四件套按钮排与预设组均可换行", () => {
  const { root, center, open } = makeFixture();
  open();
  const grid = root.querySelector("[data-theme-cards]");
  grid.clientWidth = 512; center.sync();   /* 640px 面板 @125% 缩放 ≈ 512 CSS px */
  assert.ok(grid.hasClass("zu-cols-2"), "125% 缩放下两列");
  grid.clientWidth = 320; center.sync();   /* @200% 缩放 ≈ 320 CSS px */
  assert.ok(grid.hasClass("zu-cols-1"), "200% 缩放下单列");
  const css = fs.readFileSync(path.join(ROOT, "src/overlay/06-instance-dom-and-styles.js"), "utf8");
  const block = css.slice(css.indexOf("/* zu-theme-css-begin */"), css.indexOf("/* zu-theme-css-end */"));
  assert.ok(/\.zu-theme-cfg-actions\{[^}]*flex-wrap:wrap/.test(block), "四件套按钮排可换行（窄屏／高缩放不溢出）");
  assert.ok(/\.zu-theme-combo-presets[^{]*\{[^}]*flex-wrap:wrap/.test(block), "预设组（含扩展组）可换行");
});

test("主题区键盘焦点可辨：focus-visible 重申环（前景色 outline＋halo 双 !important，不依赖宿主焦点变量）覆盖卡片按钮/预设/菜单项、头部开关下拉与配置弹框", () => {
  const css = fs.readFileSync(path.join(ROOT, "src/overlay/06-instance-dom-and-styles.js"), "utf8");
  const block = css.slice(css.indexOf("/* zu-theme-css-begin */"), css.indexOf("/* zu-theme-css-end */"));
  /* r8 判据（2026-12-31 真机回修）：真机 --zu-ui-c-focus＝15% 白，与常驻 1px 描边（10% 白）同档无从分辨——
   * outline 与 halo 都改取前景色链并都带 !important（halo 无 !important 会被宿主 :focus box-shadow:none!important 压掉）。 */
  const fg = "color-mix(in srgb,var(--zu-ui-c-text,var(--color-foreground,#fff)) 65%,transparent)";
  const ring = "outline:2px solid " + fg + "!important";
  const halo = "box-shadow:0 0 0 2px " + fg + "!important";
  /* 编辑区（卡片按钮/预设/组合/菜单项/组合名输入）：特异性 (0,4,1)+!important 压过面板全局 .zu-settings button:focus-visible（(0,2,1)+!important）与宿主 box-shadow:none!important */
  assert.ok(block.includes(".zu-settings-card.zu-theme-editor button:focus-visible,& .zu-settings-card.zu-theme-editor select:focus-visible,& .zu-settings-card.zu-theme-editor input:focus-visible"), "编辑区按钮/下拉/开关选择器在");
  const editorRule = block.match(/& \.zu-settings-card\.zu-theme-editor button:focus-visible[^}]*\}/);
  assert.ok(editorRule && editorRule[0].includes(ring), "编辑区环用前景色链且带 !important");
  assert.ok(editorRule && editorRule[0].includes("outline-offset:2px"), "outline-offset 2px");
  assert.ok(editorRule && editorRule[0].includes(halo), "前景色 halo 带 !important（真机缺陷 1：无 !important 被宿主 box-shadow:none!important 压掉）");
  assert.ok(editorRule && !editorRule[0].includes("--zu-ui-c-focus"), "环色不引用宿主焦点变量（真机＝15% 白，与常驻描边同档）");
  /* 头部：总开关/联动/自动更新开关（label.zu-theme-master 内 input）与全局档下拉、恢复原生按钮（与编辑区同一条规则） */
  assert.ok(block.includes("& .zu-theme-header .zu-theme-master input:focus-visible,& .zu-theme-header .zu-theme-master select:focus-visible,& .zu-theme-header .zu-theme-native-btn:focus-visible"), "头部开关/下拉/按钮选择器在");
  /* 「自定义配置」／导入导出弹框（body 直挂，卡片不在面板 .zu-settings 树内） */
  const cfgRule = block.match(/\.zu-theme-cfg \.zu-theme-cfg-card button:focus-visible[^}]*\}/);
  assert.ok(cfgRule, "弹框焦点环规则在");
  assert.ok(cfgRule && cfgRule[0].includes(ring) && cfgRule[0].includes(halo), "弹框环同口径（前景色 outline＋halo 双 !important）");
  assert.ok(cfgRule && !cfgRule[0].includes("--zu-ui-c-focus"), "弹框环色不引用宿主焦点变量");
  /* 常驻描边不受影响：button 的 border 规则仍是 1px var(--theme-line)，未混入焦点态属性 */
  assert.ok(/& \.zu-theme-editor button\{min-height:32px;padding:5px 12px;border:1px solid var\(--theme-line\)/.test(block), "常驻描边保持 1px --theme-line");
});

test("缩略图走本地静帧、预览不触发 live 挂载：卡片 img 为内联 data URL，预览无图层无 theme-load", () => {
  const { root, client, open } = makeFixture();
  open();
  const thumbs = ctx.ZU_THEME_THUMBNAILS;
  assert.ok(thumbs && thumbs.snowtale && String(thumbs.snowtale).startsWith("data:image/"), "缩略图常量为内联静帧");
  const cardEl = root.querySelector('[data-theme-card="snowtale"]');
  const img = cardEl.children.find((n) => n.tagName === "img");
  assert.ok(img && String(img.getAttribute("src")).startsWith("data:image/"), "卡片 img 用本地 data URL");
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="native"]'));
  assert.ok(!client.requests.some((r) => r.action === "theme-load" || r.action === "theme-prepare"), "预览不下载不挂载");
  assert.equal(walkAll(root).filter((n) => n.hasAttribute("data-zu-theme-layer")).length, 0, "面板内无 live 图层节点");
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-cancel]"));
});

test("场景摘要：读包诊断行 scene／sceneReason（resmon rows），运行中显示「场景 X（原因）」，缺席不显示", () => {
  const ID_A = "a".repeat(32), ID_B = "b".repeat(32), ID_C = "c".repeat(32);
  const world1 = makeFixture({ status: { state: "ready", instances: [{ id: ID_A, themeId: "snowtale", mode: "live", state: "ready", caps: {}, version: "1.5.17" }] } });
  ctx.zuRcThemeView = () => ({ kind: "ok", s: { rows: { [ID_A]: { instance: ID_A, themeId: "snowtale", last: { instance: ID_A, scene: "penguins", sceneReason: "edge", frames: 10 } } } } });
  try {
    world1.open();
    const run = runOf(world1.root, "snowtale").textContent;
    assert.ok(run.includes("场景 企鹅"), "场景名进运行摘要（已知 id 译名）");
    assert.ok(run.includes("edge"), "sceneReason 随行");
    const fr = makeFixture({ status: { state: "ready", instances: [{ id: ID_B, themeId: "frostrink", mode: "live", state: "ready", caps: {}, version: "1.2.2" }] },
      doc: docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["frostrink"], locks: { frostrink: { themeId: "frostrink", version: "1.2.2", digest: "d2" } } }) });
    ctx.zuRcThemeView = () => ({ kind: "ok", s: { rows: { [ID_B]: { instance: ID_B, themeId: "frostrink", last: { instance: ID_B, theme: { scene: "hockey", sceneReason: "" } } } } } });
    fr.open(listingFixture({ themes: [{ id: "frostrink", state: "installed", installedVersion: "1.2.2", bytes: { raw: 1, compressed: 1 } }] }));
    assert.ok(runOf(fr.root, "frostrink").textContent.includes("冰球"), "旧单入口形状（d.theme.scene）同读，空原因不加括号");
    const none = makeFixture({ status: { state: "ready", instances: [{ id: ID_C, themeId: "snowtale", mode: "live", state: "ready", caps: {}, version: "1.5.17" }] } });
    ctx.zuRcThemeView = () => ({ kind: "loading", s: null });
    none.open();
    assert.ok(!runOf(none.root, "snowtale").textContent.includes("场景 "), "无样本（页签没开）不显示场景摘要");
  } finally {
    ctx.zuRcThemeView = undefined;
  }
});

test("键盘：焦点圈首＝关闭、末＝合并按钮（共享口径），四件套在圈内可达；Escape 仍沿「先提交再撤表单」既有路", () => {
  const { root, open, openCfg, calls, w } = makeFixture();
  open();
  const { dlg } = openCfg();
  const close = dlg.querySelector(cfgSel.close), preview = dlg.querySelector(cfgSel.preview);
  close.focus();
  dlg.dispatchEvent("keydown", close, { key: "Tab", shiftKey: true });
  assert.equal(preview.focused, true, "首个（关闭）上 Shift+Tab 回绕到末尾（无冲突时末＝临时预览；合并按钮出现后由共享测试钉住）");
  preview.focus();
  dlg.dispatchEvent("keydown", preview, { key: "Tab" });
  assert.equal(close.focused, true, "末尾 Tab 绕回关闭按钮");
  const baseApply = calls.apply.length;
  dlg.dispatchEvent("keydown", close, { key: "Escape" });
  assert.equal(calls.apply.length, baseApply + 1, "Escape 走既有提交路（共享测试口径不变）");
  assert.equal(dlgOf(w), null, "Escape 后弹框关闭");
});

test("组合启用链：progress done 抢在受理回执前到也结算（终态按 operationId 有界缓存，回执一到补登），链不卡到面板关闭（A10 r4 P3）", () => {
  const { root, client, open } = makeFixture({ doc: docV2({ schemaVersion: 3, revision: 1, activeThemeIds: [], locks: {}, previousLocks: {}, settings: {} }) });
  open(listingFixture({ themes: [
    { id: "snowtale", state: "installed", installedVersion: "1.5.17", bytes: { raw: 1024, compressed: 512 } },
    { id: "frostrink", state: "installed", installedVersion: "1.2.2", bytes: { raw: 1024, compressed: 512 } },
  ] }));
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="winter"]'));
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  const preps = () => client.requests.filter((r) => r.action === "theme-prepare");
  assert.equal(preps().length, 1, "同窗口单在途：先只启用第一个");
  /* 真域乱序复现（快照经 theme-list 拉取，落锁晚于事件与回执）：trial→done 事件先推，受理回执（operationId）后到，落锁快照最后到 */
  const applyLock = (themeId) => {
    const cur = client.current;
    const locks = Object.assign({}, cur.locks); locks[themeId] = { themeId, version: "1.0.0", digest: "dg-" + themeId };
    client.publish({ schemaVersion: 3, revision: cur.revision + 1, activeThemeIds: Object.keys(locks).sort(), locks, previousLocks: Object.assign({}, cur.previousLocks), runtime: cur.runtime, settings: cur.settings });
  };
  const settleOutOfOrder = () => {
    const req = client.requests.find((r) => r.action === "theme-prepare" && r.done);
    assert.ok(req, "有在途的 theme-prepare 受理回执");
    const themeId = req.payload.themeId, opId = "op-" + themeId;
    client.emit({ type: "progress", operationId: opId, themeId, seq: 1, stage: "trial" });
    client.emit({ type: "progress", operationId: opId, themeId, seq: 2, stage: "done" });   /* 终态先到（此时链还没有 operationId，旧实现直接丢弃） */
    req.done({ ok: true, operationId: opId, themeId, intent: "apply" });   /* 受理回执后到 */
    req.done = null;
    applyLock(themeId);   /* 落锁快照最后到：修复后链按补登的终态继续，旧实现 terminal 已丢、卡死 */
    return themeId;
  };
  const first = settleOutOfOrder();
  assert.equal(preps().length, 2, "第一步终态先到也结算：落锁后链继续启用第二个（旧实现卡死在此）");
  const second = settleOutOfOrder();
  assert.notEqual(first, second, "两步各启用一个主题");
  assert.equal(client.applies.length, 1, "全部落锁后发出 theme-apply（链没等到面板关闭）");
  const ids = JSON.parse(JSON.stringify(client.applies[0].candidate.activeThemeIds)).sort();
  assert.deepEqual(ids, ["frostrink", "snowtale"], "候选＝启用链落锁的两主题");
});
