"use strict";
/* tests/theme-presets-combos.test.cjs —— W2/W4 A08「预设与组合」独占测试（租约 W2-A08-01／W4-A08-01）。
 * W2：三基础预设（原生／冬日／专注）应用走 draft.update→apply（CAS），policy 只在 apply 成功回执后写偏好层；
 * 缺包显示「待安装」且不发下载；预览差异（启用／停用／设置变化）；取消清理（不写草稿、焦点回发起按钮）；
 * 自定义组合保存／恢复往返（zusage3.themeCombos）；导入拒绝矩阵（未知键、原型键、锁数据、超深、超大、
 * 非法枚举、缺 schema、坏 JSON）；合法导入往返；同名项不覆盖。
 * W4（IF-v2 §G／J）：五扩展组合（自然冬日／极光露营／圣诞快递／竞速之夜／安静阅读）逐一可达与应用
 * （J09：八套可达、同名不覆盖、缺包待安装不下载、功能冲突）；settings 校验放开——theme-list 带
 * settingsSchemas 时逐包按 schema 严格校验后接受，取不到仍整份拒；应用＝与权威文档逐包合并后校验，
 * 未过 schema 的包跳过设置并明示；预览差异逐键列「键：旧 → 新」。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const dom = require(path.join(ROOT, "tests/helpers/theme-core-dom.cjs"));

const CTX_FILES = ["05-theme-catalog.js", "05-theme-thumbnail.js", "05-theme-client.js", "05-theme-draft.js", "05-theme-center.js"];
const ctx = vm.createContext({ setTimeout, clearTimeout, TextEncoder });
globalThis.__themeCombosCtx = ctx;
for (const name of CTX_FILES) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), ctx, { filename: name });
}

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

/* W5-A08-11（r11，列数迟滞断点）桩：断点为 4 条窗口 matchMedia 查询（每阈值一对——低条管「拖窄已跨过」、
 * 高条管「拖宽已到达」，推导见 05-theme-center.js COLS_MQ 注释）。window.matchMedia 按查询名返回可手动
 * 发 change 的断点桩（记成对增减，mqByQuery 记最新挂上的那条供 fireColsChange 按名触发——断点未挂＝
 * 用例直接红，即变异自证）；setTimeout/clearTimeout 进手动队列（flushColsTimer 排干）——驱动与合并
 * 行为都可控可断言。断言只认列数节流的 120ms 档，轮询（2000）与草稿兜底（3000）等其余定时器不入列数断言。 */
const winMq = { added: [], removed: [] };
const mqByQuery = new Map();
ctx.window = {
  matchMedia(query) {
    const listeners = [];
    const mql = {
      matches: false,
      addEventListener(name, fn) { if (name === "change") { winMq.added.push(fn); listeners.push(fn); } },
      removeEventListener(name, fn) { if (name === "change") { winMq.removed.push(fn); const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); } },
      change() { listeners.slice().forEach((fn) => fn()); },
    };
    mqByQuery.set(query, mql);
    return mql;
  },
};
const timerPending = new Map();
let timerSeq = 0;
ctx.setTimeout = (fn, ms) => { const id = ++timerSeq; timerPending.set(id, { fn, ms }); return id; };
ctx.clearTimeout = (id) => { timerPending.delete(id); };
const COLS_THROTTLE_MS = 120;
const colsTimerCount = () => [...timerPending.values()].filter((t) => t.ms === COLS_THROTTLE_MS).length;
const flushColsTimer = () => { for (const [id, t] of [...timerPending]) if (t.ms === COLS_THROTTLE_MS) { timerPending.delete(id); t.fn(); } };
const fireColsChange = (query) => { const m = mqByQuery.get(query); assert.ok(m, "断点已挂上：" + query); m.change(); };

function resetPrefs() {
  for (const k of Object.keys(lsStore)) if (k !== "zusage3.themeCombos") delete lsStore[k];
  persistCalls = 0; policyChangedCalls = 0;
  ctx.state.themePolicy = "auto"; ctx.state.themeLink = 1;
}
const clearCombos = () => { delete lsStore["zusage3.themeCombos"]; };
const storedCombos = () => (lsStore["zusage3.themeCombos"] ? JSON.parse(lsStore["zusage3.themeCombos"]) : []);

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

/* 守合同客户端桩（2026-12-31 真机回修专用，makeFixture 默认用它）：
 * - apply＝theme-contract applyDoc 的锁规则镜像：expectedRevision≠当前修订→revision_conflict；候选 activeThemeIds 含当前
 *   文档 locks 之外的 id→invalid_config（旧实现直接发 theme-apply 撞的就是这条）；否则按成功快照（新修订、锁＝候选、
 *   设置随候选、被停用锁移入 previousLocks）回执并广播。
 * - theme-prepare＝操作模拟（卡片启用路径同款 ops／progress 机制）：受理即回执 operationId，测试用 commitOp
 *   （trial→commit→快照落锁→done）／failOp（failed）推进，pump() 把全部在途操作排干（串行链会在 done 后自动发下一个）。 */
function contractClient(doc) {
  const api = clientStub(doc);
  api.ops = [];
  api.request = (action, payload, done) => {
    api.requests.push({ action, payload, done });
    if (action === "theme-prepare") {
      const op = { id: "op-" + (api.ops.length + 1), themeId: payload.themeId, intent: payload.intent, settled: false };
      api.ops.push(op);
      if (done) done({ ok: true, operationId: op.id, intent: op.intent, themeId: op.themeId });
    }
    return "r" + api.requests.length;
  };
  const opOf = (key) => api.ops.find((o) => o.id === key) || api.ops.find((o) => o.themeId === key && !o.settled) || api.ops.filter((o) => o.themeId === key).at(-1);
  api.commitOp = (key) => {
    const op = opOf(key);
    assert.ok(op && !op.settled, "commitOp：操作存在且未终态（" + key + "）");
    op.settled = true;
    api.emit({ type: "progress", operationId: op.id, themeId: op.themeId, intent: op.intent, seq: 1, stage: "trial" });
    api.emit({ type: "progress", operationId: op.id, themeId: op.themeId, intent: op.intent, seq: 2, stage: "commit" });
    const cur = api.current;
    const locks = Object.assign({}, cur.locks);
    locks[op.themeId] = { themeId: op.themeId, version: "1.0.0", digest: "dg-" + op.themeId + "-" + (cur.revision + 1) };
    /* 新包首次落锁时由试用侧落种子设置（与主进程 commit 同口径）；已有设置的包保持不动 */
    const settings = cur.settings && cur.settings[op.themeId] ? cur.settings : Object.assign({}, cur.settings, { [op.themeId]: TOTAL_SETTINGS()[op.themeId] });
    const next = { schemaVersion: 3, revision: cur.revision + 1, activeThemeIds: Object.keys(locks).sort(), locks, previousLocks: Object.assign({}, cur.previousLocks), runtime: cur.runtime, settings };
    api.publish(next);
    api.emit({ type: "progress", operationId: op.id, themeId: op.themeId, intent: op.intent, seq: 3, stage: "done" });
  };
  api.failOp = (key, error) => {
    const op = opOf(key);
    assert.ok(op && !op.settled, "failOp：操作存在且未终态（" + key + "）");
    op.settled = true;
    api.emit({ type: "progress", operationId: op.id, themeId: op.themeId, intent: op.intent, seq: 1, stage: "failed", error: error || "io_error" });
  };
  api.pump = () => { for (let i = 0; i < 25; i++) { const op = api.ops.find((o) => !o.settled); if (!op) break; api.commitOp(op.id); } };
  api.apply = (expected, candidate, done) => {
    const cur = api.current;
    const ids = candidate && Array.isArray(candidate.activeThemeIds) ? candidate.activeThemeIds : [];
    api.applies.push({ expected, candidate, done });
    if (expected !== cur.revision) { if (done) done({ ok: false, error: "revision_conflict" }); return "a" + api.applies.length; }
    if (!ids.every((id) => Object.prototype.hasOwnProperty.call(cur.locks || {}, id))) { if (done) done({ ok: false, error: "invalid_config" }); return "a" + api.applies.length; }
    const locks = {}; ids.forEach((id) => { locks[id] = cur.locks[id]; });
    const previousLocks = Object.assign({}, cur.previousLocks);
    for (const k of Object.keys(cur.locks || {})) if (!locks[k]) previousLocks[k] = cur.locks[k];
    const next = { schemaVersion: 3, revision: cur.revision + 1, activeThemeIds: ids.slice().sort(), locks, previousLocks, runtime: candidate.runtime, settings: candidate.settings };
    api.publish(next);
    if (done) done({ ok: true, snapshot: JSON.parse(JSON.stringify(next)) });
    return "a" + api.applies.length;
  };
  return api;
}

function listingFixture(overrides) {
  return Object.assign({ ok: true,
    themes: [{ id: "snowtale", state: "available", installedVersion: null, bytes: { raw: 6291456, compressed: 2359296 }, reclaimable: 0, shared: 0 }],
    operations: [], catalog: { snowtale: { latest: null } }, channel: "stable", diagnostics: {} }, overrides);
}
const themesInstalled = (ids) => listingFixture({ themes: ids.map((id) => ({ id, state: "installed", installedVersion: "1.0.0", bytes: { raw: 1024, compressed: 512 } })) });

const copy = (v) => JSON.parse(JSON.stringify(v));
const diffText = (root) => root.querySelector("[data-theme-combo-diff]").textContent;
const noteText = (root) => root.querySelector("[data-theme-combo-note]").textContent;
const activeIds = (client) => copy((client.current && client.current.activeThemeIds) || []);
const errHidden = (root, id) => { const el = root.querySelector('[data-theme-error="' + id + '"]'); return !el || el.hidden; };
const statusText = (root) => root.querySelector("[data-theme-status]").textContent;

function makeFixture(opts) {
  opts = opts || {};
  resetPrefs();
  const client = contractClient(opts.doc || docV2());
  const w = dom.dialogWorld();
  const session = { status: () => ({ state: "idle" }), openSettings() {}, closeSettings() {}, applySettingsEdit() {} };
  const root = dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-combos"));
  const center = ctx.zuThemeCreateCenter({ root, client, L: (zh) => zh, session, document: w.document, navigate: () => {} });
  function open(list) { assert.equal(center.open(), true); client.replyList(list || listingFixture(opts.listing)); return center; }
  return { center, root, client, open, w };
}

function saveCombo(root, name) {
  const nameEl = root.querySelector("[data-theme-combo-name]");
  nameEl.value = name;
  root.dispatchEvent("click", root.querySelector('[data-theme-action="combo-save"]'));
}

test("预设·原生：预览显示将停用，确认后走 CAS 应用空选择", () => {
  const { root, client, open } = makeFixture({
    doc: docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["snowtale"], locks: { snowtale: { themeId: "snowtale", version: "1.5.17", digest: "d1" } }, settings: { snowtale: { density: 170 } } }),
    listing: themesInstalled(["snowtale"]),
  });
  open(themesInstalled(["snowtale"]));
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="native"]'));
  assert.equal(root.querySelector("[data-theme-combo-preview]").hidden, false, "应用前先出预览");
  assert.ok(diffText(root).includes("将停用"), "预览标明将停用哪些包");
  assert.equal(client.applies.length, 0, "预览不写草稿不发请求");
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  assert.equal(client.applies.length, 1, "确认后才应用");
  assert.equal(client.applies[0].expected, 2, "CAS：expectedRevision＝草稿基线");
  assert.deepEqual(copy(client.applies[0].candidate.activeThemeIds), [], "原生＝[]");
});

test("预设·冬日：从全关态逐个启用（同窗口单在途），全落锁后一次 CAS（候选按序⊆locks）＋联动将开启写进预览", () => {
  const { root, client, open } = makeFixture({ listing: themesInstalled(["snowtale", "frostrink"]) });
  ctx.state.themeLink = 0;   /* 联动当前是关的：预览应标明「将开启」 */
  open(themesInstalled(["snowtale", "frostrink"]));
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="winter"]'));
  assert.ok(diffText(root).includes("将启用"), "预览标明将启用");
  assert.ok(diffText(root).includes("联动"), "冬日联动变化写进预览");
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  const preps = () => client.requests.filter((r) => r.action === "theme-prepare");
  assert.equal(client.applies.length, 0, "未全部落锁不发 theme-apply（候选含未激活 id 必回 invalid_config）");
  assert.equal(preps().length, 1, "同窗口单在途：先只启用第一个");
  client.pump();
  assert.equal(preps().length, 2, "第一项落定后才启用第二项");
  assert.equal(client.applies.length, 1, "全部落锁后才发 theme-apply");
  assert.deepEqual(copy(client.applies[0].candidate.activeThemeIds), ["frostrink", "snowtale"]);
  assert.ok(client.applies[0].candidate.activeThemeIds.every((id) => !!client.current.locks[id]), "候选 ⊆ locks（守合同）");
  assert.equal(noteText(root), "组合已应用。");
});

test("预设·专注：obsidian＋策略 focus，policy 只在整体成功回执后写偏好层（启用先走启用链）", () => {
  const { root, client, open } = makeFixture({ listing: themesInstalled(["obsidian"]) });
  open(themesInstalled(["obsidian"]));
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="focus"]'));
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  assert.equal(client.applies.length, 0, "启用未落锁不发 theme-apply");
  assert.equal(ctx.state.themePolicy, "auto", "回执前不写偏好");
  assert.equal(policyChangedCalls, 0, "回执前不通知会话");
  client.pump();
  assert.deepEqual(copy(client.applies[0].candidate.activeThemeIds), ["obsidian"]);
  assert.equal(ctx.state.themePolicy, "focus", "成功后策略落偏好层");
  assert.ok(persistCalls >= 1, "persist 被调用");
  assert.equal(policyChangedCalls, 1, "zuThemeSession.policyChanged 被调用一次");
  assert.equal(client.applies[0].candidate.runtime.quality, "adaptive", "五档不写 runtime（IF §C）");
});

test("缺包显示待安装且不发下载：确认只应用已装子集（已装包照走启用链，缺包无 theme-prepare）", () => {
  const { root, client, open } = makeFixture({ listing: themesInstalled(["snowtale"]) });
  open(themesInstalled(["snowtale"]));
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="winter"]'));
  assert.ok(diffText(root).includes("待安装"), "缺包标「待安装」");
  assert.ok(diffText(root).includes("FrostRink"), "缺包名（FrostRink）");
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  client.pump();
  assert.deepEqual(copy(client.applies[0].candidate.activeThemeIds), ["snowtale"], "只应用已装的 snowtale");
  assert.ok(!client.requests.some((r) => r.action === "theme-prepare" && r.payload.themeId !== "snowtale"), "绝不默默下载（缺包无 theme-prepare）");
  assert.ok(noteText(root).includes("未下载"), "结果说明缺包未下载");
});

test("预览差异：同包设置变化逐键列出", () => {
  clearCombos();
  const doc1 = docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["obsidian"], locks: { obsidian: { themeId: "obsidian", version: "1.0.7", digest: "d3" } }, settings: { obsidian: { glow: 1 } } });
  const { root, client, open } = makeFixture({ doc: doc1, listing: themesInstalled(["obsidian"]) });
  open(themesInstalled(["obsidian"]));
  saveCombo(root, "mine");
  assert.equal(storedCombos().length, 1, "组合已保存");
  assert.equal(storedCombos()[0].settings.obsidian.glow, 1, "设置随组合保存");
  client.publish(docV2({ schemaVersion: 3, revision: 3, activeThemeIds: ["obsidian"], locks: { obsidian: { themeId: "obsidian", version: "1.0.7", digest: "d3" } }, settings: { obsidian: { glow: 2 } } }));
  root.dispatchEvent("click", root.querySelector('[data-theme-combo-apply="0"]'));
  assert.equal(root.querySelector("[data-theme-combo-preview]").hidden, false);
  assert.ok(diffText(root).includes("glow"), "预览列出将变的设置键");
  assert.ok(diffText(root).includes("设置将改"), "预览说明设置将改");
});

test("取消：清理预览不写草稿、不发请求、焦点回发起按钮", () => {
  const { root, client, open } = makeFixture({ listing: themesInstalled(["snowtale", "frostrink"]) });
  open(themesInstalled(["snowtale", "frostrink"]));
  const origin = root.querySelector('[data-theme-preset="winter"]');
  root.dispatchEvent("click", origin);
  assert.equal(root.querySelector("[data-theme-combo-confirm]").focused, true, "预览打开即聚焦确认按钮");
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-cancel]"));
  assert.equal(root.querySelector("[data-theme-combo-preview]").hidden, true, "预览收起");
  assert.equal(client.applies.length, 0, "没有应用请求");
  assert.equal(origin.focused, true, "焦点恢复到发起按钮");
});

test("自定义组合保存／恢复往返；重开面板仍可应用", () => {
  clearCombos();
  const doc1 = docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["snowtale"], locks: { snowtale: { themeId: "snowtale", version: "1.5.17", digest: "d1" } }, settings: { snowtale: { density: 170 } } });
  const first = makeFixture({ doc: doc1, listing: themesInstalled(["snowtale"]) });
  first.open(themesInstalled(["snowtale"]));
  saveCombo(first.root, "a");
  assert.equal(storedCombos().length, 1);
  assert.deepEqual(storedCombos()[0].activeThemeIds, ["snowtale"]);
  first.center.close();
  /* 全关态重开（恢复原生后设置保留在文档里，与真机一致）；snowtale 未激活＝照走启用链 */
  const second = makeFixture({ doc: docV2({ settings: { snowtale: { density: 170 } } }), listing: themesInstalled(["snowtale"]) });
  second.open(themesInstalled(["snowtale"]));
  const items = second.root.querySelectorAll("[data-theme-combo-item]");
  assert.equal(items.length, 1, "重开面板组合仍在");
  second.root.dispatchEvent("click", second.root.querySelector('[data-theme-combo-apply="0"]'));
  second.root.dispatchEvent("click", second.root.querySelector("[data-theme-combo-confirm]"));
  second.client.pump();
  assert.equal(second.client.applies.length, 1);
  assert.deepEqual(copy(second.client.applies[0].candidate.activeThemeIds), ["snowtale"], "恢复组合＝原选择");
  assert.deepEqual(copy(second.client.applies[0].candidate.settings), { snowtale: { density: 170 } }, "组合设置随 CAS 恢复");
});

test("删除组合", () => {
  clearCombos();
  const doc1 = docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["snowtale"], locks: { snowtale: { themeId: "snowtale", version: "1.5.17", digest: "d1" } } });
  const { root, open } = makeFixture({ doc: doc1, listing: themesInstalled(["snowtale"]) });
  open(themesInstalled(["snowtale"]));
  saveCombo(root, "bye");
  root.dispatchEvent("click", root.querySelector('[data-theme-combo-del="0"]'));
  assert.equal(storedCombos().length, 0, "已删除");
});

test("导入拒绝矩阵：整份拒绝、原配置完整、原因可读", () => {
  const cases = [
    ["未知键", '{"name":"u","activeThemeIds":[],"weird":1}', "key:weird"],
    ["原型键", '{"__proto__":{},"name":"p","activeThemeIds":[]}', "bad_key"],
    ["constructor 键", '{"name":"c","activeThemeIds":[],"constructor":1}', "bad_key"],
    ["prototype 键", '{"name":"pp","activeThemeIds":[],"prototype":{}}', "bad_key"],
    ["锁数据（locks）", '{"name":"l","activeThemeIds":[],"locks":{}}', "bad_key"],   /* 递归禁键扫描先于白名单命中，原因码＝bad_key（同样整份拒绝） */
    ["锁数据（settings 内 digest）", '{"name":"d","activeThemeIds":[],"settings":{"snowtale":{"digest":"x"}}}', "bad_key"],
    ["超深", '{"name":"dd","activeThemeIds":[],"settings":{"snowtale":{"a":{"b":{"c":1}}}}}', "too_deep"],
    ["超大", '{"name":"' + "a".repeat(70000) + '","activeThemeIds":[]}', "too_large"],
    ["非法枚举", '{"name":"e","activeThemeIds":[],"policy":"turbo"}', "policy"],
    ["link 非布尔", '{"name":"f","activeThemeIds":[],"link":1}', "link"],
    ["目录外主题", '{"name":"g","activeThemeIds":["nope"]}', "id:nope"],
    ["重复主题", '{"name":"h","activeThemeIds":["snowtale","snowtale"]}', "id:snowtale"],
    ["缺 schema（带 settings）", '{"name":"s","activeThemeIds":["snowtale"],"settings":{"snowtale":{"density":170}}}', "schema"],
    ["坏 JSON", "{oops", "invalid_json"],
    ["空内容", "   ", "empty"],
  ];
  /* R6 回归：V8 的 JSON.parse 是迭代式，几千层深文本解析得出来——校验递归必须早停（否则 RangeError 从导入对话框漏出） */
  for (const [label, text] of [["12.6KB 深嵌套", "[".repeat(6300) + "]".repeat(6300)], ["64KB 深嵌套", "[".repeat(32768) + "]".repeat(32768)]]) {
    const r = ctx.zuThemeComboFromText(text);
    assert.equal(r.error, "too_deep", label + " 被深度门拒绝且不抛（R6 早停递归）");
    assert.ok(!r.combo, label + " 无半成品");
  }
  for (const [label, text, why] of cases) {
    const res = ctx.zuThemeComboFromText(text);
    assert.equal(res.error, why, label + " 拒绝原因");
    assert.ok(!res.combo, label + " 无半成品");
  }
});

test("导入 UI 流：拒绝时状态行给原因、组合表不变、原配置不动", () => {
  clearCombos();
  const { root, client, open, w } = makeFixture({ listing: themesInstalled(["snowtale"]) });
  open(themesInstalled(["snowtale"]));
  root.dispatchEvent("click", root.querySelector('[data-theme-action="combo-import"]'));
  const dlg = w.document.body.children[w.document.body.children.length - 1];
  assert.equal(dlg.getAttribute("role"), "dialog", "导入弹框打开");
  const ta = dlg.querySelector("[data-theme-dlg-text]");
  ta.value = '{"name":"s","activeThemeIds":["snowtale"],"settings":{"snowtale":{"density":170}}}';
  dlg.dispatchEvent("click", dlg.querySelector("[data-theme-dlg-import]"));
  assert.ok(dlg.querySelector("[data-theme-dlg-status]").textContent.includes("拒绝"), "拒绝原因可读");
  assert.ok(dlg.querySelector("[data-theme-dlg-status]").textContent.includes("schema"), "点明缺 schema");
  assert.equal(storedCombos().length, 0, "组合表未变");
  assert.equal(client.applies.length, 0, "原配置未被改动");
  ta.value = "not json";
  dlg.dispatchEvent("click", dlg.querySelector("[data-theme-dlg-import]"));
  assert.ok(dlg.querySelector("[data-theme-dlg-status]").textContent.includes("JSON"));
  dlg.dispatchEvent("keydown", ta, { key: "Escape" });
  assert.ok(!w.document.body.children.some((n) => n.getAttribute("role") === "dialog"), "Escape 关闭弹框");
});

test("合法导入往返：导入成功、导出 JSON 与导入等价", () => {
  clearCombos();
  const { root, open, w } = makeFixture({ listing: themesInstalled(["snowtale"]) });
  open(themesInstalled(["snowtale"]));
  root.dispatchEvent("click", root.querySelector('[data-theme-action="combo-import"]'));
  let dlg = w.document.body.children[w.document.body.children.length - 1];
  dlg.querySelector("[data-theme-dlg-text]").value = JSON.stringify({ name: "round", activeThemeIds: ["snowtale"], policy: "eco", link: false });
  dlg.dispatchEvent("click", dlg.querySelector("[data-theme-dlg-import]"));
  assert.equal(storedCombos().length, 1, "合法导入成功");
  assert.equal(storedCombos()[0].name, "round");
  assert.equal(storedCombos()[0].policy, "eco");
  assert.equal(storedCombos()[0].link, false);
  assert.equal(root.querySelectorAll("[data-theme-combo-item]").length, 1, "列表出现导入项");
  root.dispatchEvent("click", root.querySelector('[data-theme-combo-export="0"]'));
  dlg = w.document.body.children[w.document.body.children.length - 1];
  const exported = JSON.parse(dlg.querySelector("[data-theme-dlg-text]").value);
  assert.deepEqual(exported, { name: "round", activeThemeIds: ["snowtale"], policy: "eco", link: false }, "导出与导入等价");
});

test("同名项不覆盖：保存同名与导入同名都被拒，原组合保持", () => {
  clearCombos();
  const doc1 = docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["snowtale"], locks: { snowtale: { themeId: "snowtale", version: "1.5.17", digest: "d1" } } });
  const { root, client, open, w } = makeFixture({ doc: doc1, listing: themesInstalled(["snowtale"]) });
  open(themesInstalled(["snowtale"]));
  saveCombo(root, "x");
  assert.equal(storedCombos().length, 1);
  client.publish(docV2({ schemaVersion: 3, revision: 3, activeThemeIds: ["obsidian"], locks: { obsidian: { themeId: "obsidian", version: "1.0.7", digest: "d3" } } }));
  saveCombo(root, "x");
  assert.ok(noteText(root).includes("同名"), "保存同名被拒");
  assert.equal(storedCombos().length, 1, "未覆盖");
  assert.deepEqual(storedCombos()[0].activeThemeIds, ["snowtale"], "原组合内容不变");
  root.dispatchEvent("click", root.querySelector('[data-theme-action="combo-import"]'));
  const dlg = w.document.body.children[w.document.body.children.length - 1];
  dlg.querySelector("[data-theme-dlg-text]").value = JSON.stringify({ name: "x", activeThemeIds: ["obsidian"] });
  dlg.dispatchEvent("click", dlg.querySelector("[data-theme-dlg-import]"));
  assert.ok(dlg.querySelector("[data-theme-dlg-status]").textContent.includes("同名"), "导入同名被拒");
  assert.deepEqual(storedCombos()[0].activeThemeIds, ["snowtale"], "导入同名也不覆盖");
});

test("组合上限 20 条：满后拒绝新增且不挤掉已有项", () => {
  const raw = [];
  for (let i = 0; i < 20; i++) raw.push({ name: "c" + i, activeThemeIds: [] });
  lsStore["zusage3.themeCombos"] = JSON.stringify(raw);
  const { root, open } = makeFixture({ listing: themesInstalled(["snowtale"]) });
  open(themesInstalled(["snowtale"]));
  saveCombo(root, "extra");
  assert.ok(noteText(root).includes("已满"), "满员提示");
  assert.equal(storedCombos().length, 20, "仍是 20 条");
  assert.equal(storedCombos().filter((c) => c.name === "extra").length, 0, "新项未挤入");
});

/* ===== W4 A08（IF-v2 §G／J）：五扩展组合、settingsSchemas 校验、逐键差异 ===== */

/* IF-v2 §G schema 最小样本（渲染端校验只看 fields 对值；defaults/stats 不参与渲染端判定）。 */
const plFields = () => { const f = {}; for (let i = 0; i < 14; i++) f["pl" + (i < 10 ? "0" : "") + i + "Scene"] = { type: "integer", min: -1, max: 13 }; return f; };
const plTotal = (v) => { const o = {}; for (let i = 0; i < 14; i++) o["pl" + (i < 10 ? "0" : "") + i + "Scene"] = v; return o; };
/* 全量设置（严格校验＝键集恰等 schema.fields；权威文档里的每包设置本就是全量，合并后仍全量）。 */
const TOTAL_SETTINGS = () => ({
  snowtale: { density: 170, weatherScene: "legacy", buddyAutonomy: "legacy", snowDetail: "rich" },
  frostrink: Object.assign({ scene: "random", playlistMode: "legacy" }, plTotal(-1)),
  obsidian: { palette2: "legacy", lightFx: "legacy", lightIntensity: 60 } });
const SNOW_SCHEMA = () => ({ schema: 1, key: "snowtale", fields: {
  density: { type: "integer", min: 0, max: 1000 },
  weatherScene: { type: "enum", values: ["legacy", "first", "light", "heavy", "storm", "clear", "aurora", "holiday", "natural"] },
  buddyAutonomy: { type: "enum", values: ["legacy", "quiet", "natural", "active"] },
  snowDetail: { type: "enum", values: ["legacy", "rich", "simple"] } }, defaults: {}, stats: { metrics: [] } });
const FR_SCHEMA = () => ({ schema: 1, key: "frostrink", fields: Object.assign({
  scene: { type: "enum", values: ["random", "hockey", "kite", "fishing", "skating", "curling", "penguins"] },
  playlistMode: { type: "enum", values: ["legacy", "order", "weighted", "shuffle"] } }, plFields()), defaults: {}, stats: { metrics: [] } });
const OBS_SCHEMA = () => ({ schema: 1, key: "obsidian", fields: {
  palette2: { type: "enum", values: ["legacy", "obsidian21", "arctic", "aurora", "sakura", "sunset", "graphite", "cyberpunk", "paper", "forest", "midnight"] },
  lightFx: { type: "enum", values: ["legacy", "rainbow", "aurora", "breath", "duet", "pointer", "spark", "glass", "progress", "halo", "solid"] },
  lightIntensity: { type: "number", min: 0, max: 100 } }, defaults: {}, stats: { metrics: [] } });
const ALL_SCHEMAS = () => ({ snowtale: SNOW_SCHEMA(), frostrink: FR_SCHEMA(), obsidian: OBS_SCHEMA() });

const LIST_THREE = () => listingFixture({ themes: [
  { id: "snowtale", state: "installed", installedVersion: "1.5.17", bytes: { raw: 2142901, compressed: 458675 } },
  { id: "frostrink", state: "installed", installedVersion: "1.2.2", bytes: { raw: 344871, compressed: 78055 } },
  { id: "obsidian", state: "installed", installedVersion: "1.0.7", bytes: { raw: 201358, compressed: 37690 } }] });
const LIST_THREE_SCHEMAS = () => listingFixture({ themes: LIST_THREE().themes, settingsSchemas: ALL_SCHEMAS() });

const EXT_IDS = ["natural", "aurora", "holiday", "racing", "quiet"];

test("J09 八套可达：三基础＋五扩展预设按钮齐全，逐一可打开预览", () => {
  const { root, client, open } = makeFixture({ listing: LIST_THREE() });
  open(LIST_THREE());
  for (const id of ["native", "winter", "focus"].concat(EXT_IDS)) {
    const btn = root.querySelector(`[data-theme-preset="${id}"]`);
    assert.ok(btn, "预设按钮存在：" + id);
    assert.equal(btn.getAttribute("type"), "button");
    assert.ok(btn.getAttribute("aria-label") || ["native", "winter", "focus"].includes(id), "扩展预设带读屏命名：" + id);
    root.dispatchEvent("click", btn);
    assert.equal(root.querySelector("[data-theme-combo-preview]").hidden, false, id + " 预览打开");
    assert.equal(client.applies.length, 0, id + " 预览不写草稿");
    root.dispatchEvent("click", root.querySelector("[data-theme-combo-cancel]"));
  }
  const groups = root.querySelectorAll('[role="group"]');
  assert.equal(groups.length, 2, "预设分两组（基础＋扩展）");
  assert.equal(groups[0].querySelectorAll("[data-theme-preset]").length, 3, "基础组三个");
  assert.equal(groups[1].querySelectorAll("[data-theme-preset]").length, 5, "扩展组五个");
});

test("自然冬日：三包同启用，frostrink 播放列表＝order＋pl00=企鹅、其余空槽（合并后整体随 CAS）", () => {
  const doc1 = docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["snowtale"], locks: { snowtale: { themeId: "snowtale", version: "1.5.17", digest: "d1" } }, settings: TOTAL_SETTINGS() });
  const { root, client, open } = makeFixture({ doc: doc1, listing: LIST_THREE_SCHEMAS() });
  open(LIST_THREE_SCHEMAS());
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="natural"]'));
  assert.ok(diffText(root).includes("将启用"), "预览标明将启用三包");
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  const preps = () => client.requests.filter((r) => r.action === "theme-prepare");
  assert.equal(preps().length, 1, "同窗口单在途：先只启用第一个未激活包");
  assert.equal(preps()[0].payload.themeId, "frostrink", "snowtale 已激活不重复启用");
  client.pump();
  assert.equal(preps().length, 2, "第一项落定后再启用第二项（obsidian）");
  assert.equal(client.requests.filter((r) => r.action === "theme-prepare").length, 2, "启用链不重发");
  assert.deepEqual(copy(client.applies[0].candidate.activeThemeIds), ["frostrink", "obsidian", "snowtale"]);
  const se = copy(client.applies[0].candidate.settings);
  assert.deepEqual(se.snowtale, { density: 170, weatherScene: "natural", buddyAutonomy: "natural", snowDetail: "rich" }, "预设增量覆盖两键，其余键保留用户现值");
  assert.equal(se.frostrink.playlistMode, "order");
  assert.equal(se.frostrink.scene, "random", "旧键保留");
  assert.equal(se.frostrink.pl00Scene, 5, "pl00＝企鹅（场景下标 5）");
  for (let i = 1; i < 14; i++) assert.equal(se.frostrink["pl" + (i < 10 ? "0" : "") + i + "Scene"], -1, "pl" + i + " 空槽");
  assert.deepEqual(se.obsidian, { palette2: "arctic", lightFx: "legacy", lightIntensity: 60 });
  assert.equal(ctx.state.themePolicy, "auto", "policy auto 落偏好层（原值不变）");
});

test("极光露营／圣诞快递／竞速之夜：映射与策略各按表；policy 只在成功回执后写", () => {
  const doc1 = docV2({ schemaVersion: 3, revision: 2, activeThemeIds: [], locks: {}, settings: TOTAL_SETTINGS() });
  const { root, client, open } = makeFixture({ doc: doc1, listing: LIST_THREE_SCHEMAS() });
  open(LIST_THREE_SCHEMAS());
  const apply = (preset) => {
    root.dispatchEvent("click", root.querySelector(`[data-theme-preset="${preset}"]`));
    root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
    client.pump();   /* 全关态首个组合走启用链；后续组合全激活＝直发 CAS */
    const cand = client.applies[client.applies.length - 1];
    return { settings: copy(cand.candidate.settings) };
  };
  const aurora = apply("aurora");
  assert.equal(aurora.settings.snowtale.weatherScene, "aurora");
  assert.equal(aurora.settings.frostrink.pl00Scene, 12, "camp＝槽位下标 12");
  assert.equal(aurora.settings.obsidian.palette2, "aurora");
  const holiday = apply("holiday");
  assert.equal(holiday.settings.snowtale.weatherScene, "holiday");
  assert.equal(holiday.settings.frostrink.pl00Scene, 6, "delivery＝槽位下标 6");
  assert.equal(holiday.settings.obsidian.palette2, "sunset");
  const racing = apply("racing");
  assert.equal(racing.settings.snowtale.weatherScene, "light");
  assert.equal(racing.settings.frostrink.pl00Scene, 7, "racing＝槽位下标 7");
  assert.equal(racing.settings.obsidian.palette2, "midnight");
  assert.equal(racing.settings.obsidian.lightFx, "rainbow");
  assert.equal(ctx.state.themePolicy, "quality", "竞速之夜 policy＝quality（回执后写）");
});

test("安静阅读：不启用冰场（frostrink 被停用并写进预览），policy static，设置映射 clear/simple/paper/halo", () => {
  const doc1 = docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["frostrink"], locks: { frostrink: { themeId: "frostrink", version: "1.2.2", digest: "d2" } }, settings: TOTAL_SETTINGS() });
  const { root, client, open } = makeFixture({ doc: doc1, listing: LIST_THREE_SCHEMAS() });
  open(LIST_THREE_SCHEMAS());
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="quiet"]'));
  assert.ok(diffText(root).includes("将停用"), "预览标明冰场将停用");
  assert.ok(diffText(root).includes("FrostRink"), "停用对象＝FrostRink");
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  client.pump();   /* snowtale／obsidian 未激活：先逐个启用，落锁后收口 CAS 停用 frostrink */
  const cand = client.applies[0];
  assert.deepEqual(copy(cand.candidate.activeThemeIds), ["obsidian", "snowtale"], "frostrink 不在候选里");
  const se = copy(cand.candidate.settings);
  assert.equal(se.frostrink.playlistMode, "legacy", "冰场只是被停用：其设置保持用户现值、不被预设改动");
  assert.deepEqual(se.snowtale, { density: 170, weatherScene: "clear", buddyAutonomy: "legacy", snowDetail: "simple" });
  assert.deepEqual(se.obsidian, { palette2: "paper", lightFx: "halo", lightIntensity: 60 });
  assert.deepEqual(activeIds(client), ["obsidian", "snowtale"], "收口后 frostrink 已停用");
  assert.equal(ctx.state.themePolicy, "static", "安静阅读 policy＝static");
});

test("J09 同名不覆盖：用户组合与扩展预设同名时，应用预设不动用户组合", () => {
  clearCombos();
  lsStore["zusage3.themeCombos"] = JSON.stringify([{ name: "自然冬日", activeThemeIds: ["snowtale"], policy: "eco", link: null, settings: null }]);
  const { root, client, open } = makeFixture({ listing: LIST_THREE_SCHEMAS() });
  open(LIST_THREE_SCHEMAS());
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="natural"]'));
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  client.pump();
  assert.equal(client.applies.length, 1, "预设照常应用");
  assert.equal(storedCombos().length, 1, "用户组合仍在");
  assert.deepEqual(storedCombos()[0].activeThemeIds, ["snowtale"], "用户组合内容未被预设覆盖");
  assert.equal(storedCombos()[0].name, "自然冬日");
});

test("缺包待安装不下载（扩展组合口径）：未装的包只进「待安装」，确认只应用已装子集", () => {
  const { root, client, open } = makeFixture({ listing: listingFixture({ themes: [
    { id: "snowtale", state: "installed", installedVersion: "1.5.17", bytes: { raw: 1, compressed: 1 } }],
    settingsSchemas: { snowtale: SNOW_SCHEMA() } }) });
  open();
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="natural"]'));
  assert.ok(diffText(root).includes("待安装"), "缺包标「待安装」");
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  client.pump();
  assert.deepEqual(copy(client.applies[0].candidate.activeThemeIds), ["snowtale"], "只应用已装包");
  assert.ok(!client.requests.some((r) => r.action === "theme-prepare" && r.payload.themeId !== "snowtale"), "绝不默默下载（缺包无 theme-prepare）");
  assert.equal(copy(client.applies[0].candidate.settings).frostrink, undefined, "未装包的设置不提交");
  assert.ok(noteText(root).includes("未下载"), "结果说明缺包未下载");
});

test("功能冲突提示：启用包与将停用包同槽位时预览给 ⚠ 行（现目录三包不共槽，临时改槽位验证机制）", () => {
  const doc1 = docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["frostrink"], locks: { frostrink: { themeId: "frostrink", version: "1.2.2", digest: "d2" } } });
  const { root, open } = makeFixture({ doc: doc1, listing: LIST_THREE() });
  const savedSlot = ctx.ZU_THEME_CATALOG[2].slot;
  ctx.ZU_THEME_CATALOG[2].slot = "composer";   /* obsidian 临时与 frostrink 同槽：验证预览的冲突行路径 */
  try {
    open(LIST_THREE());
    root.dispatchEvent("click", root.querySelector('[data-theme-preset="focus"]'));
    assert.ok(diffText(root).includes("⚠"), "同槽位给出功能冲突行");
    assert.ok(diffText(root).includes("FrostRink"), "冲突行点明将被替换的包");
  } finally {
    ctx.ZU_THEME_CATALOG[2].slot = savedSlot;
  }
});

test("settingsSchemas 校验·导入：schema 全时按包严格校验接受，值非法或包缺 schema 整份拒", () => {
  const schemas = ALL_SCHEMAS();
  const good = JSON.stringify({ name: "g1", activeThemeIds: ["snowtale"], settings: { snowtale: { density: 170, weatherScene: "clear", buddyAutonomy: "legacy", snowDetail: "rich" } } });
  const okRes = ctx.zuThemeComboFromText(good, schemas);
  assert.equal(okRes.error, undefined, "合法设置导入接受");
  assert.equal(okRes.combo.settings.snowtale.weatherScene, "clear", "settings 随导入保留");
  assert.equal(ctx.zuThemeComboFromText(JSON.stringify({ name: "b1", activeThemeIds: ["snowtale"], settings: { snowtale: { density: 170, weatherScene: "bogus", buddyAutonomy: "legacy", snowDetail: "rich" } } }), schemas).error, "schema", "枚举值非法拒绝");
  assert.equal(ctx.zuThemeComboFromText(JSON.stringify({ name: "b2", activeThemeIds: ["snowtale"], settings: { snowtale: { density: "x", weatherScene: "clear", buddyAutonomy: "legacy", snowDetail: "rich" } } }), schemas).error, "schema", "类型非法拒绝");
  assert.equal(ctx.zuThemeComboFromText(JSON.stringify({ name: "b3", activeThemeIds: ["snowtale"], settings: { snowtale: { density: 170 } } }), schemas).error, "schema", "键数不足（严格＝恰等 schema.fields）拒绝");
  assert.equal(ctx.zuThemeComboFromText(JSON.stringify({ name: "b4", activeThemeIds: ["obsidian"], settings: { obsidian: { palette2: "arctic", lightFx: "halo", lightIntensity: 60 } } }), { snowtale: SNOW_SCHEMA() }).error, "schema", "缺包 schema 整份拒（fail-closed）");
  assert.equal(ctx.zuThemeComboFromText(good, null).error, "schema", "拿不到任何 schema 仍整份拒（W2 口径不回退）");
});

test("settingsSchemas 校验·导入 UI：合法设置组合导入成功并出现在列表", () => {
  clearCombos();
  const { root, open, w } = makeFixture({ listing: LIST_THREE_SCHEMAS() });
  open(LIST_THREE_SCHEMAS());
  root.dispatchEvent("click", root.querySelector('[data-theme-action="combo-import"]'));
  const dlg = w.document.body.children[w.document.body.children.length - 1];
  dlg.querySelector("[data-theme-dlg-text]").value = JSON.stringify({ name: "withset", activeThemeIds: ["obsidian"], policy: null, link: null, settings: { obsidian: { palette2: "midnight", lightFx: "halo", lightIntensity: 60 } } });
  dlg.dispatchEvent("click", dlg.querySelector("[data-theme-dlg-import]"));
  assert.equal(storedCombos().length, 1, "合法导入成功");
  assert.equal(storedCombos()[0].settings.obsidian.palette2, "midnight", "settings 入库");
  dlg.dispatchEvent("keydown", dlg.querySelector("[data-theme-dlg-close]"), { key: "Escape" });
});

test("settingsSchemas 校验·保存：文档设置与 schema 漂移时拒绝保存；schema 缺席沿用 W2 允许", () => {
  clearCombos();
  const doc1 = docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["snowtale"], locks: { snowtale: { themeId: "snowtale", version: "1.5.17", digest: "d1" } }, settings: { snowtale: { density: 170 } } });
  const withSchema = makeFixture({ doc: doc1, listing: listingFixture({ themes: LIST_THREE().themes, settingsSchemas: { snowtale: SNOW_SCHEMA() } }) });
  withSchema.open();
  saveCombo(withSchema.root, "drift");
  assert.ok(noteText(withSchema.root).includes("schema"), "保存被拒并点明 schema（文档缺 schema 键＝漂移）");
  assert.equal(storedCombos().length, 0, "未入库");
  const noSchema = makeFixture({ doc: doc1, listing: LIST_THREE() });
  noSchema.open();
  saveCombo(noSchema.root, "w2way");
  assert.equal(storedCombos().length, 1, "无 schema 时沿用 W2：允许保存（应用侧兜底）");
});

test("settingsSchemas 校验·应用：合并后未过 schema 的包跳过设置并明示，主题切换不受拦", () => {
  const doc1 = docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["snowtale"], locks: { snowtale: { themeId: "snowtale", version: "1.5.17", digest: "d1" } }, settings: TOTAL_SETTINGS() });
  const { root, client, open } = makeFixture({ doc: doc1, listing: listingFixture({ themes: LIST_THREE().themes, settingsSchemas: { snowtale: SNOW_SCHEMA(), frostrink: { schema: 1, key: "frostrink", fields: { scene: FR_SCHEMA().fields.scene }, defaults: {}, stats: { metrics: [] } }, obsidian: OBS_SCHEMA() } }) });
  open();
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="natural"]'));
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  client.pump();   /* frostrink／obsidian 未激活：先启用链落锁，再带（跳过坏包设置后的）增量收口 */
  const cand = client.applies[0];
  const se = copy(cand.candidate.settings);
  assert.equal(se.frostrink.playlistMode, "legacy", "frostrink 合并结果未过校验：设置增量被跳过（候选里只剩文档原值）");
  assert.equal(se.frostrink.pl00Scene, -1, "pl00 未被预设值覆盖＝增量确实没进 settingsEdit");
  assert.equal(se.snowtale.weatherScene, "natural", "其余包设置照常提交");
  assert.deepEqual(copy(cand.candidate.activeThemeIds), ["frostrink", "obsidian", "snowtale"], "主题切换不受拦");
  assert.ok(noteText(root).includes("跳过"), "结果行明示被跳过的包");
  assert.ok(noteText(root).includes("FrostRink"), "点明包名");
});

test("应用·合并语义：组合设置是与权威文档的增量（未列键保留用户现值）", () => {
  const doc1 = docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["obsidian"], locks: { obsidian: { themeId: "obsidian", version: "1.0.7", digest: "d3" } }, settings: { obsidian: { palette2: "legacy", lightFx: "solid", lightIntensity: 35 } } });
  const { root, client, open } = makeFixture({ doc: doc1, listing: listingFixture({ themes: LIST_THREE().themes, settingsSchemas: { obsidian: OBS_SCHEMA() } }) });
  open();
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="quiet"]'));
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  client.pump();   /* snowtale 未激活：先启用落锁，再收口 CAS */
  assert.deepEqual(copy(client.applies[0].candidate.settings).obsidian, { palette2: "paper", lightFx: "halo", lightIntensity: 35 }, "lightIntensity 保留用户现值，两键取预设");
});

test("预览差异逐键：设置变化列「键：旧 → 新」", () => {
  clearCombos();
  const doc1 = docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["obsidian"], locks: { obsidian: { themeId: "obsidian", version: "1.0.7", digest: "d3" } }, settings: { obsidian: { glow: 1 } } });
  const { root, client, open } = makeFixture({ doc: doc1, listing: LIST_THREE() });
  open(LIST_THREE());
  saveCombo(root, "mine");
  client.publish(docV2({ schemaVersion: 3, revision: 3, activeThemeIds: ["obsidian"], locks: { obsidian: { themeId: "obsidian", version: "1.0.7", digest: "d3" } }, settings: { obsidian: { glow: 2 } } }));
  root.dispatchEvent("click", root.querySelector('[data-theme-combo-apply="0"]'));
  const t = diffText(root);
  assert.ok(t.includes("设置将改"), "说明行在");
  assert.ok(t.includes("glow"), "逐键列出键名");
  assert.ok(t.includes("→"), "逐键给出旧 → 新");
  assert.ok(t.includes("1") && t.includes("2"), "旧值与新值都可见");
});

/* ===== 2026-12-31 真机回修（缺陷 1：启用未激活主题的组合一律 invalid_config；缺陷 2：预览把未变键列成「→ —」） ===== */

/* 全关态基准文档：主题都在 previousLocks（恢复原生后），locks 空、每包设置保留（与真机一致）。 */
const ALL_OFF = () => docV2({ schemaVersion: 3, revision: 2, activeThemeIds: [], locks: {},
  previousLocks: { snowtale: { themeId: "snowtale", version: "1.5.16", digest: "p1" }, frostrink: { themeId: "frostrink", version: "1.2.1", digest: "p2" }, obsidian: { themeId: "obsidian", version: "1.0.6", digest: "p3" } },
  settings: TOTAL_SETTINGS() });

/* 双包在用文档（陈旧备注用例起点）：冬日两包都在用——恢复原生后 nativeRemember 非空，状态行带「再开「启用主题」」长备注，与真机场景一致。 */
const TWO_ACTIVE = () => docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["frostrink", "snowtale"],
  locks: { snowtale: { themeId: "snowtale", version: "1.5.17", digest: "d1" }, frostrink: { themeId: "frostrink", version: "1.2.2", digest: "d2" } },
  settings: TOTAL_SETTINGS() });

test("缺陷1·冬日（全关态）：两个 theme-prepare 依次发出、各自落锁后才发 theme-apply，候选 ⊆ locks，无错误、备注「组合已应用。」", () => {
  const { root, client, open } = makeFixture({ doc: ALL_OFF(), listing: LIST_THREE_SCHEMAS() });
  ctx.state.themeLink = 0;
  open(LIST_THREE_SCHEMAS());
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="winter"]'));
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  const preps = () => client.requests.filter((r) => r.action === "theme-prepare");
  assert.equal(preps().length, 1, "先只发第一个 theme-prepare");
  assert.equal(preps()[0].payload.themeId, "snowtale");
  assert.equal(preps()[0].payload.intent, "apply", "启用链与卡片「启用」同参（intent apply）");
  assert.equal(client.applies.length, 0, "未全部落锁不发 theme-apply（旧实现此处直发，必回 invalid_config）");
  client.commitOp("snowtale");
  assert.deepEqual(activeIds(client), ["snowtale"], "第一个落锁（theme-ready→commit）");
  assert.equal(preps().length, 2, "第一个终态 done＋落锁后才发第二个");
  assert.equal(preps()[1].payload.themeId, "frostrink");
  assert.equal(client.applies.length, 0, "仍不早发 theme-apply");
  client.commitOp("frostrink");
  assert.equal(client.applies.length, 1, "全部落锁后一次 theme-apply 收口");
  assert.deepEqual(copy(client.applies[0].candidate.activeThemeIds), ["frostrink", "snowtale"]);
  assert.ok(client.applies[0].candidate.activeThemeIds.every((id) => !!client.current.locks[id]), "候选 ⊆ locks（守合同）");
  assert.equal(client.applies[0].expected, 4, "CAS＝发送时的当前修订（全关 rev2＋两包落锁→4；收口成功后权威才到 5）");
  assert.deepEqual(activeIds(client), ["frostrink", "snowtale"], "两包激活");
  assert.ok(errHidden(root, "snowtale") && errHidden(root, "frostrink"), "无卡片错误");
  assert.equal(noteText(root), "组合已应用。");
  assert.ok(!statusText(root).includes("失败"), "状态行不再自相矛盾");
  assert.equal(ctx.state.themeLink, 1, "联动随整体成功回执写回偏好层");
});

test("缺陷1·自然冬日（全关态）：三包依次启用＋设置增量随收口 CAS 落盘", () => {
  const { root, client, open } = makeFixture({ doc: ALL_OFF(), listing: LIST_THREE_SCHEMAS() });
  open(LIST_THREE_SCHEMAS());
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="natural"]'));
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  client.pump();
  const preps = client.requests.filter((r) => r.action === "theme-prepare");
  assert.deepEqual(preps.map((r) => r.payload.themeId), ["snowtale", "frostrink", "obsidian"], "三包依次启用");
  assert.equal(client.applies.length, 1, "全部落锁后一次 theme-apply");
  assert.deepEqual(copy(client.applies[0].candidate.activeThemeIds), ["frostrink", "obsidian", "snowtale"]);
  const se = copy(client.applies[0].candidate.settings);
  assert.equal(se.snowtale.weatherScene, "natural", "snowtale 增量落盘");
  assert.equal(se.snowtale.buddyAutonomy, "natural");
  assert.equal(se.frostrink.playlistMode, "order", "frostrink 增量落盘");
  assert.equal(se.frostrink.pl00Scene, 5, "pl00＝企鹅");
  assert.equal(se.frostrink.scene, "random", "未列键保留现值");
  assert.equal(se.obsidian.palette2, "arctic", "obsidian 增量落盘");
  assert.deepEqual(activeIds(client), ["frostrink", "obsidian", "snowtale"], "三包激活");
  assert.equal(noteText(root), "组合已应用。");
  assert.ok(errHidden(root, "snowtale") && errHidden(root, "frostrink") && errHidden(root, "obsidian"), "无卡片错误");
});

test("缺陷1·启用失败补偿：第二个启用失败→已启用的第一包被停用回原状，组合自身 theme-apply 未发出", () => {
  const { root, client, open } = makeFixture({ doc: ALL_OFF(), listing: LIST_THREE_SCHEMAS() });
  open(LIST_THREE_SCHEMAS());
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="winter"]'));
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  client.commitOp("snowtale");
  assert.deepEqual(activeIds(client), ["snowtale"], "第一包已启用");
  client.failOp("frostrink", "io_error");
  assert.equal(client.applies.length, 1, "只有一次 theme-apply＝补偿停用（组合收口 apply 未发出）");
  assert.deepEqual(copy(client.applies[0].candidate.activeThemeIds), [], "补偿＝停用本次已启用的包");
  assert.equal(client.applies[0].expected, 3, "补偿 CAS 钉在本次启用后的修订");
  assert.deepEqual(activeIds(client), [], "revision 仍属本次：已还原原状");
  assert.ok(noteText(root).includes("失败"), "失败备注");
  assert.ok(!noteText(root).includes("组合已应用"), "不再伪装成功备注");
  assert.equal(client.requests.filter((r) => r.action === "theme-prepare").length, 2, "失败后不再继续后面的启用");
});

test("缺陷1·他人已推进修订时不补偿：补偿 CAS 必回 revision_conflict，进既有冲突态（rebase 可用），他人修改保留", () => {
  const { root, client, open } = makeFixture({ doc: ALL_OFF(), listing: LIST_THREE_SCHEMAS() });
  open(LIST_THREE_SCHEMAS());
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="winter"]'));
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  client.commitOp("snowtale");
  /* 别的窗口推进修订：给文档加一个 obsidian 活动锁（他人修改） */
  const cur = client.current;
  client.publish({ schemaVersion: 3, revision: cur.revision + 1, activeThemeIds: ["obsidian", "snowtale"],
    locks: Object.assign({}, cur.locks, { obsidian: { themeId: "obsidian", version: "1.0.7", digest: "dz" } }),
    previousLocks: Object.assign({}, cur.previousLocks), runtime: cur.runtime, settings: cur.settings });
  client.failOp("frostrink", "io_error");
  assert.equal(client.applies.length, 1, "补偿以 CAS 钉修订发出（本身就是修订检查）");
  assert.equal(client.applies[0].expected, 3, "补偿钉在本次启用后的修订（3），权威已被推到 4");
  assert.deepEqual(activeIds(client), ["obsidian", "snowtale"], "不补偿：他人修改保留、snowtale 未被动过");
  assert.equal(root.querySelector('[data-theme-action="rebase"]').hidden, false, "既有冲突态：合并按钮可用");
  assert.ok(statusText(root).includes("其他窗口"), "状态行进冲突口径");
  assert.ok(noteText(root).includes("失败"), "失败备注，不伪装成功");
});

test("缺陷1·总开关恢复原选择（全关态）：串行启用链收口成功（旧实现并行 prepare 被同窗口单在途 busy 拒）", () => {
  const twoActive = docV2({ schemaVersion: 3, revision: 2, activeThemeIds: ["frostrink", "snowtale"],
    locks: { frostrink: { themeId: "frostrink", version: "1.2.2", digest: "d2" }, snowtale: { themeId: "snowtale", version: "1.5.17", digest: "d1" } }, settings: TOTAL_SETTINGS() });
  const { root, client, open } = makeFixture({ doc: twoActive, listing: LIST_THREE_SCHEMAS() });
  open(LIST_THREE_SCHEMAS());
  root.dispatchEvent("click", root.querySelector('[data-theme-action="native"]'));   /* 记住 [frostrink, snowtale] 并恢复原生 */
  assert.deepEqual(activeIds(client), [], "已恢复原生（原选择已记住）");
  root.querySelector("[data-theme-master]").checked = true;
  root.dispatchEvent("change", root.querySelector("[data-theme-master]"));
  const preps = () => client.requests.filter((r) => r.action === "theme-prepare");
  assert.equal(preps().length, 1, "串行：先只发第一个（并行发第二个必被 busy 拒）");
  client.pump();
  assert.equal(preps().length, 2, "两包都走启用链");
  assert.equal(client.applies.length, 2, "恢复原生一次＋全部落锁后收口一次");
  assert.deepEqual(copy(client.applies[1].candidate.activeThemeIds).sort(), ["frostrink", "snowtale"], "候选＝原选择");
  assert.deepEqual(activeIds(client), ["frostrink", "snowtale"], "原选择恢复");
  assert.ok(statusText(root).includes("已恢复原选择"), "收口备注（成功口径）");
});

test("缺陷1·自定义组合应用（全关态）：同一条启用链路径成功", () => {
  clearCombos();
  lsStore["zusage3.themeCombos"] = JSON.stringify([{ name: "mine", activeThemeIds: ["snowtale", "frostrink"], policy: null, link: null, settings: null }]);
  const { root, client, open } = makeFixture({ doc: ALL_OFF(), listing: LIST_THREE_SCHEMAS() });
  open(LIST_THREE_SCHEMAS());
  root.dispatchEvent("click", root.querySelector('[data-theme-combo-apply="0"]'));
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  client.pump();
  assert.equal(client.applies.length, 1, "落锁后一次 theme-apply");
  assert.deepEqual(copy(client.applies[0].candidate.activeThemeIds), ["frostrink", "snowtale"]);
  assert.deepEqual(activeIds(client), ["frostrink", "snowtale"], "组合恢复");
  assert.equal(noteText(root), "组合已应用。");
  assert.ok(errHidden(root, "snowtale") && errHidden(root, "frostrink"), "无卡片错误");
});

test("陈旧备注·恢复原生后应用「冬日」成功：状态行不再停留在「已恢复原生」，回到「配置已同步。」", () => {
  const { root, client, open } = makeFixture({ doc: TWO_ACTIVE(), listing: LIST_THREE_SCHEMAS() });
  open(LIST_THREE_SCHEMAS());
  root.dispatchEvent("click", root.querySelector('[data-theme-action="native"]'));
  assert.ok(statusText(root).includes("已恢复原生"), "前置：恢复原生后状态行为原生口径");
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="winter"]'));
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  client.pump();
  assert.equal(noteText(root), "组合已应用。", "组合备注＝成功口径");
  assert.ok(!statusText(root).includes("已恢复原生"), "状态行不再含旧备注「已恢复原生」（2026-12-31 真机缺陷 2）");
  assert.equal(statusText(root), "配置已同步。", "整体成功后状态行回到同步口径");
});

test("陈旧备注·应用失败维持失败口径：收口 CAS 失败→状态行「保存失败」，不残留「已恢复原生」也不清成同步口径", () => {
  const { root, client, open } = makeFixture({ doc: TWO_ACTIVE(), listing: LIST_THREE_SCHEMAS() });
  open(LIST_THREE_SCHEMAS());
  root.dispatchEvent("click", root.querySelector('[data-theme-action="native"]'));
  assert.ok(statusText(root).includes("已恢复原生"), "前置：恢复原生备注在");
  client.apply = (expected, candidate, done) => { client.applies.push({ expected, candidate, done }); if (done) done({ ok: false, error: "io_error" }); return "a-fail"; };
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="winter"]'));
  root.dispatchEvent("click", root.querySelector("[data-theme-combo-confirm]"));
  client.pump();
  assert.equal(noteText(root), "组合应用失败，请重试。", "组合备注＝失败口径（维持既有）");
  assert.ok(!statusText(root).includes("已恢复原生"), "状态行不含旧备注");
  assert.ok(statusText(root).includes("保存失败"), "状态行为失败口径（既有 s.error 文案，不改写）");
});

test("缺陷2·预览差异只列真正会变的键：不再把未变键列成「→ —」（像要被清空）", () => {
  const { root, open } = makeFixture({ doc: ALL_OFF(), listing: LIST_THREE_SCHEMAS() });
  open(LIST_THREE_SCHEMAS());
  root.dispatchEvent("click", root.querySelector('[data-theme-preset="natural"]'));
  const t = diffText(root);
  assert.ok(t.includes("设置将改"), "变化说明行在");
  assert.ok(t.includes("weatherScene"), "增量键（weatherScene）列出");
  assert.ok(t.includes("→"), "「键：旧 → 新」格式保持");
  assert.ok(t.includes('"legacy"') && t.includes('"natural"'), "旧值与新值都可见");
  assert.ok(!t.includes("→ —"), "不再出现「改成 —」行");
  assert.ok(!t.includes("density"), "未变键（density）不再列出");
  assert.ok(!t.includes("lightIntensity"), "未变键（lightIntensity）不再列出");
});

test("缺陷3·面板开着跨断点列数跟随：栅格 801→365 降单列、365→801 回三列（断点 change 触发、列数按实测宽定，多次触发合并一拍）", () => {
  const { root, center, open } = makeFixture();
  open();
  const grid = root.querySelector("[data-theme-cards]");
  const added0 = winMq.added.length;
  assert.ok(added0 >= 4, "open 挂上四条迟滞断点 change 兜底");
  grid.clientWidth = 801; center.sync();
  assert.ok(grid.hasClass("zu-cols-3"), "初始三列（801px）");
  /* 801→365：断点连续多次 change 只留一个在途节流定时器（合并成一拍再重量） */
  grid.clientWidth = 365;
  winMq.added[added0 - 1]();
  assert.equal(colsTimerCount(), 1, "首个断点 change 起一个在途节流定时器");
  winMq.added[added0 - 1]();
  winMq.added[added0 - 2]();
  assert.equal(colsTimerCount(), 1, "后续断点 change（含另一条断点）合并，不新增定时器");
  flushColsTimer();
  assert.equal(colsTimerCount(), 0, "节流定时器排干");
  assert.ok(grid.hasClass("zu-cols-1"), "801→365 单列（真机卡片被压到 111px 的缺陷回归）");
  /* 365→801：断点 change 同样能跟回来（列数由实测宽决定，断点只当触发器） */
  grid.clientWidth = 801;
  winMq.added[added0 - 2]();
  flushColsTimer();
  assert.ok(grid.hasClass("zu-cols-3"), "365→801 回三列（真机单列 801px 不跟随的缺陷回归）");
});

test("缺陷3·关面板资源回基线：断点 change 监听成对移除、节流定时器清掉，重开再挂新的监听", () => {
  const { root, center, open } = makeFixture();
  open();
  const grid = root.querySelector("[data-theme-cards]");
  const added0 = winMq.added.length;
  assert.ok(added0 >= 4, "open 挂了迟滞断点 change 兜底");
  /* 先留一个在途节流定时器再关面板 */
  grid.clientWidth = 365;
  winMq.added[added0 - 1]();
  assert.equal(colsTimerCount(), 1, "关前有一个在途节流定时器");
  const removed0 = winMq.removed.length;
  center.close();
  assert.equal(colsTimerCount(), 0, "关面板清掉在途节流定时器");
  assert.equal(winMq.removed.length, removed0 + 4, "关面板恰好移除四条断点监听（成对拆）");
  assert.deepEqual(winMq.removed.slice(removed0), winMq.added.slice(added0 - 4, added0), "移除的正是本次挂上去的四个监听");
  open();
  const added1 = winMq.added.length;
  assert.equal(added1, added0 + 4, "重开重新挂四条断点兜底");
  assert.equal(winMq.removed.length, removed0 + 4, "重开不额外移除监听");
  assert.ok(grid.hasClass("zu-cols-1"), "重开 sync 重量回单列（365px，关闭时 lastCols 已归零）");
  grid.clientWidth = 801;
  winMq.added[added1 - 1]();
  flushColsTimer();
  assert.ok(grid.hasClass("zu-cols-3"), "重开后新监听仍驱动列数跟随");
  center.close();
  assert.equal(colsTimerCount(), 0, "再次关闭同样清定时器");
});

/* ===== W5-A08-11（r11）：列数迟滞断点回归（2026-12-31 真机回程缺陷：1200→840 拖窄在 900／880 仍停在 3 列被压到 170–176px） =====
 * 按真机量到的 视口→容器 映射走步进（520→365、790→477、830→505、900→561、870→532、780→466、1100→753、1140→791、1200→801），
 * 每步只对「该步真实翻转的断点」发 change（断点翻转只发生一次跨界，用 fireColsChange 按名触发）。 */

test("列数迟滞·由宽拖窄：801 三列跨 1140／1080→两列，900／870 无断点变化仍两列（旧断点在此停 3 列压到 176px），跨 830→单列（466），再跨 770 仍单列", () => {
  const { root, center, open } = makeFixture();
  open();
  const grid = root.querySelector("[data-theme-cards]");
  grid.clientWidth = 801; center.sync();
  assert.ok(grid.hasClass("zu-cols-3"), "视口 1200（容器 801）：三列");
  /* 视口 1200→1100：跌破 1140、1080 两条，两个 change 合并一拍重量 */
  grid.clientWidth = 753;
  fireColsChange("(min-width: 1140px)");
  fireColsChange("(min-width: 1080px)");
  flushColsTimer();
  assert.ok(grid.hasClass("zu-cols-2"), "视口 1100（容器 753<760）：跨 1140／1080 重量→两列");
  /* 视口 900／870：容器 561／532，均无断点翻转（830..1080 段无落点）→ 保持两列（旧断点 [876,1156] 在此停在 3 列） */
  grid.clientWidth = 561;
  flushColsTimer();
  assert.equal(colsTimerCount(), 0, "无断点变化不起节流定时器");
  assert.ok(grid.hasClass("zu-cols-2"), "视口 900（容器 561）：无断点变化仍两列（回程 3 列压到 176px 的缺陷回归）");
  grid.clientWidth = 532;
  assert.ok(grid.hasClass("zu-cols-2"), "视口 870（容器 532）：仍两列");
  /* 视口 870→780：跌破 830 → 容器 466<480 → 单列；继续跌破 770 不再变列（迟滞死区内保持） */
  grid.clientWidth = 466;
  fireColsChange("(min-width: 830px)");
  flushColsTimer();
  assert.ok(grid.hasClass("zu-cols-1"), "视口 780（容器 466）：跨 830→单列");
  fireColsChange("(min-width: 770px)");
  flushColsTimer();
  assert.ok(grid.hasClass("zu-cols-1"), "继续跨 770（容器仍 466）：保持单列");
});

test("列数迟滞·由窄拖宽：365 单列跨 770 仍单列（477 未达阈值不早重量），跨 830→两列（505），跨 1080 仍两列（753 未达 760），跨 1140→三列（791）", () => {
  const { root, center, open } = makeFixture();
  open();
  const grid = root.querySelector("[data-theme-cards]");
  grid.clientWidth = 365; center.sync();
  assert.ok(grid.hasClass("zu-cols-1"), "视口 520（容器 365）：单列");
  /* 视口 520→790：涨破 770 → 容器 477<480 → 仍单列（迟滞：不早重量；旧断点 876 在此段无触发、停在单列） */
  grid.clientWidth = 477;
  fireColsChange("(min-width: 770px)");
  flushColsTimer();
  assert.ok(grid.hasClass("zu-cols-1"), "视口 790（容器 477<480）：跨 770 保持单列");
  /* 视口 830：涨破 830 → 容器 505≥480 → 两列 */
  grid.clientWidth = 505;
  fireColsChange("(min-width: 830px)");
  flushColsTimer();
  assert.ok(grid.hasClass("zu-cols-2"), "视口 830（容器 505）：跨 830→两列");
  /* 视口 1100：涨破 1080 → 容器 753<760 → 仍两列（迟滞：不早升三列） */
  grid.clientWidth = 753;
  fireColsChange("(min-width: 1080px)");
  flushColsTimer();
  assert.ok(grid.hasClass("zu-cols-2"), "视口 1100（容器 753<760）：跨 1080 仍两列");
  /* 视口 1140：涨破 1140 → 容器 791≥760 → 三列 */
  grid.clientWidth = 791;
  fireColsChange("(min-width: 1140px)");
  flushColsTimer();
  assert.ok(grid.hasClass("zu-cols-3"), "视口 1140（容器 791）：跨 1140→三列");
});
