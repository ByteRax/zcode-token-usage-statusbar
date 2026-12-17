"use strict";
/* 05-theme-draft.js（单字段草稿）：活动主题选择的编辑/权威确认、revision 冲突与显式 rebase、
 * 迟到回执、快照异常与双编辑者竞争（客户端语义层）。
 * 主进程 CAS 存储的端到端用例随 theme-store v2 由存储侧测试接管，本文件只覆盖渲染端草稿机。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const context = vm.createContext({});
for (const file of ["05-theme-client.js", "05-theme-draft.js"]) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", file), "utf8"), context, { filename: file });
}

function docV2(overrides) {
  return Object.assign({ schemaVersion: 2, revision: 0, activeThemeId: "builtin.native", lock: null, previous: null,
    runtime: { quality: "adaptive" }, settings: { snowtale: { density: 170 } } }, overrides);
}
const copy = (value) => JSON.parse(JSON.stringify(value));

function harness(extra = {}) {
  let current = docV2(), listeners = [], request = null;
  const client = {
    snapshot: () => copy(current),
    subscribe(fn) { listeners.push(fn); return () => { listeners = listeners.filter((item) => item !== fn); }; },
    apply(expected, candidate, done) { request = { expected, candidate: copy(candidate), done }; },
  };
  const draft = context.zuThemeCreateDraft({ client, ...extra });
  return { draft, get request() { return request; }, publish(doc) { current = copy(doc); listeners.slice().forEach((fn) => fn(copy(doc))); },
    reply(result, doc) { if (doc) current = copy(doc); request.done(result); }, get listeners() { return listeners.length; } };
}

const pickValue = (h, id) => { const value = h.draft.state().draft; value.activeThemeId = id; assert.equal(h.draft.update(value), true); };
const snowtaleDoc = (revision) => docV2({ revision, activeThemeId: "snowtale", lock: { themeId: "snowtale", digest: "d1" } });

test("single-field edits stay local until an explicit apply and state keeps its shape", () => {
  const h = harness();
  assert.equal(h.draft.begin(), true);
  assert.deepEqual(Object.keys(h.draft.state()).sort(), ["baseRevision", "conflict", "dirty", "draft", "error", "open", "pending", "verified"]);
  pickValue(h, "snowtale");
  assert.equal(h.draft.state().draft.activeThemeId, "snowtale");
  assert.deepEqual(copy(h.draft.state().draft.runtime), { quality: "adaptive" }, "runtime 原样随行权威");
  assert.deepEqual(copy(h.draft.state().draft.settings), { snowtale: { density: 170 } }, "settings 原样随行权威");
  assert.equal(h.draft.state().dirty, true);
  const leaked = h.draft.state().draft; leaked.settings.snowtale.density = 1;
  assert.equal(h.draft.state().draft.settings.snowtale.density, 170, "draft 是克隆，外泄改动不回写");
  assert.equal(h.request, null, "apply 前编辑不外发");
  h.draft.close(); h.draft.close();
  assert.deepEqual(copy(h.draft.state()), { open: false });
  assert.equal(h.listeners, 0);
});

test("revision conflict keeps the pick; apply stays blocked until an explicit rebase which keeps it", () => {
  const h = harness(); h.draft.begin();
  pickValue(h, "snowtale");
  h.publish(docV2({ revision: 1 }));
  assert.equal(h.draft.state().conflict, true);
  assert.equal(h.draft.state().draft.activeThemeId, "snowtale", "冲突不清 pick");
  assert.equal(h.draft.apply(), false);
  assert.equal(h.draft.rebase(), true);
  assert.equal(h.draft.state().conflict, false);
  assert.equal(h.draft.state().draft.activeThemeId, "snowtale", "rebase 保留 pick");
  assert.equal(h.draft.state().baseRevision, 1);
  assert.equal(h.draft.apply(), true);
  assert.equal(h.request.expected, 1);
  assert.equal(h.request.candidate.activeThemeId, "snowtale");
  h.reply({ ok: true, snapshot: snowtaleDoc(2) }, snowtaleDoc(2));
  assert.equal(h.draft.state().dirty, false, "权威确认后 pick 落定");
  assert.equal(h.draft.state().error, null);
  assert.equal(h.draft.state().baseRevision, 2);
  h.draft.close();
});

test("edits made while saving survive the old success", () => {
  const h = harness(); h.draft.begin();
  pickValue(h, "snowtale");
  assert.equal(h.draft.apply(), true);
  pickValue(h, "builtin.native");
  h.reply({ ok: true, snapshot: snowtaleDoc(1) }, snowtaleDoc(1));
  assert.equal(h.draft.state().baseRevision, 1);
  assert.equal(h.draft.state().draft.activeThemeId, "builtin.native", "旧成功不清保存期间的新编辑");
  assert.equal(h.draft.state().dirty, true);
  assert.equal(h.draft.state().conflict, false);
  h.draft.close();
});

test("invalid candidates are rejected before any request leaves the window", () => {
  const h = harness(); h.draft.begin();
  const bad = h.draft.state().draft; bad.runtime.quality = "turbo";
  assert.equal(h.draft.update(bad), false);
  const badSettings = h.draft.state().draft; badSettings.settings.snowtale = "sneaky";
  assert.equal(h.draft.update(badSettings), false);
  assert.equal(h.draft.update(null), false);
  assert.equal(h.request, null);
  assert.equal(h.draft.state().dirty, false, "非法更新不计编辑");
  h.draft.close();
});

test("late replies cannot revive a closed draft and failure after external advance requires rebase", () => {
  const h = harness(); h.draft.begin();
  pickValue(h, "snowtale");
  assert.equal(h.draft.apply(), true);
  h.publish(docV2({ revision: 1 }));
  h.reply({ ok: false, error: "io_error" });
  assert.equal(h.draft.state().error, "io_error");
  assert.equal(h.draft.state().conflict, true, "保存期间权威已前进，失败即冲突");
  assert.equal(h.draft.state().baseRevision, 0);
  assert.equal(h.draft.state().draft.activeThemeId, "snowtale");
  assert.equal(h.draft.apply(), false);
  assert.equal(h.draft.rebase(), true);
  assert.equal(h.draft.state().baseRevision, 1);
  let called = false;
  assert.equal(h.draft.apply(() => { called = true; }), true);
  const late = h.request.done;
  h.draft.close(); late({ ok: true });
  assert.deepEqual(copy(h.draft.state()), { open: false });
  assert.equal(called, false, "关闭后迟到回执不回调");
  assert.equal(h.listeners, 0);
});

test("success without an authoritative snapshot cannot be presented as saved", () => {
  const h = harness(); h.draft.begin();
  pickValue(h, "snowtale");
  assert.equal(h.draft.apply(), true);
  h.reply({ ok: true });
  assert.equal(h.draft.state().pending, false);
  assert.equal(h.draft.state().error, "unavailable");
  assert.equal(h.draft.state().conflict, false);
  assert.equal(h.draft.state().draft.activeThemeId, "snowtale");
  assert.equal(h.draft.state().dirty, true, "未过权威确认：仍按未保存处理");
  h.draft.close();
});

test("a revision_conflict receipt flags conflict and rebase realigns to the new authority", () => {
  const h = harness(); h.draft.begin();
  pickValue(h, "snowtale");
  assert.equal(h.draft.apply(), true);
  h.publish(docV2({ revision: 1 }));
  h.reply({ ok: false, error: "revision_conflict" });
  assert.equal(h.draft.state().error, "revision_conflict");
  assert.equal(h.draft.state().conflict, true);
  assert.equal(h.draft.state().baseRevision, 0);
  assert.equal(h.draft.rebase(), true);
  assert.equal(h.draft.state().baseRevision, 1);
  assert.equal(h.draft.state().draft.activeThemeId, "snowtale", "pick 保留待重新提交");
  h.draft.close();
});

test("snapshot failures settle the request and closing during notification issues none", () => {
  let calls = 0, reply, unsubscribed = 0;
  const initial = docV2();
  const draft = context.zuThemeCreateDraft({ client: {
    snapshot() { if (++calls > 2) throw new Error("unavailable"); return copy(initial); },
    subscribe() { return () => { unsubscribed++; }; }, apply(expected, value, done) { reply = done; }
  } });
  assert.equal(draft.begin(), true); assert.equal(draft.apply(), true);
  reply({ ok: true });
  assert.equal(draft.state().pending, false);
  assert.equal(draft.state().error, "unavailable");
  draft.close(); assert.equal(unsubscribed, 1);
  let h;
  h = harness({ onChange: (state) => { if (state.pending) h.draft.close(); } });
  h.draft.begin();
  assert.equal(h.draft.apply(), false);
  assert.equal(h.request, null, "通知期间关闭不发请求");
  assert.deepEqual(copy(h.draft.state()), { open: false });
});

test("external active-theme change: unmet local pick conflicts, no local pick just follows", () => {
  const a = harness(); a.draft.begin();
  pickValue(a, "moonlight");
  a.publish(snowtaleDoc(1));
  assert.equal(a.draft.state().conflict, true, "未提交选择撞上别窗口的主题切换");
  assert.equal(a.draft.state().draft.activeThemeId, "moonlight");
  assert.equal(a.draft.state().dirty, true);
  assert.equal(a.draft.state().pending, false);
  assert.equal(a.draft.apply(), false);
  a.draft.close();
  const b = harness(); b.draft.begin();
  b.publish(snowtaleDoc(1));
  assert.equal(b.draft.state().conflict, false, "本窗口无编辑时直接跟权威走");
  assert.equal(b.draft.state().dirty, false);
  assert.equal(b.draft.state().draft.activeThemeId, "snowtale");
  assert.equal(b.draft.state().baseRevision, 1);
  assert.equal(b.draft.state().verified.revision, 1);
  b.draft.close();
});

test("two editors race one authoritative document; the loser rebases and re-applies", async () => {
  /* 单一权威文档 + CAS 语义的伪服务端：apply 仅在 expectedRevision 等于当前 revision 时成功，
   * 成功后向两个窗口广播同一快照（§8.1 broadcastTheme）。 */
  let doc = docV2(); const targets = [{}, {}];
  function broadcast() { targets.forEach((target) => { if (target.__zusageThemeSnapshot) target.__zusageThemeSnapshot(copy(doc)); }); }
  function request(action, payload, done) {
    if (action === "theme-get") { done({ ok: true, snapshot: copy(doc) }); return "r"; }
    if (action === "theme-apply") {
      if (payload.expectedRevision !== doc.revision) { done({ ok: false, error: "revision_conflict", snapshot: copy(doc) }); return "r"; }
      doc = docV2({ ...payload.candidate, revision: doc.revision + 1 });
      done({ ok: true, changed: true, snapshot: copy(doc) });
      broadcast();
      return "r";
    }
    done({ ok: false, error: "invalid_request" });
    return "r";
  }
  const clients = targets.map((target) => context.zuThemeCreateClient({ target, request, isAvailable: () => true, setTimeout: null, clearTimeout: null }));
  clients.forEach((client) => client.start());
  const editors = clients.map((client) => context.zuThemeCreateDraft({ client }));
  editors.forEach((editor, i) => {
    editor.begin();
    const value = editor.state().draft;
    value.activeThemeId = i ? "builtin.native" : "snowtale";
    assert.ok(editor.update(value));
  });
  const first = await new Promise((resolve) => { assert.ok(editors[0].apply(resolve)); });
  assert.equal(first.ok, true, "先到者成功提交");
  assert.equal(doc.activeThemeId, "snowtale");
  /* 成功广播先于后到者提交到达第二窗口：本地选择已被覆盖，冲突置位，直接 apply 被拒。 */
  const loser = editors[1];
  assert.ok(loser.state().conflict);
  assert.equal(loser.apply(), false);
  assert.ok(loser.rebase());
  assert.equal(loser.state().draft.activeThemeId, "builtin.native", "rebase 保留 pick");
  const second = await new Promise((resolve) => { assert.ok(loser.apply(resolve)); });
  assert.equal(second.ok, true, "rebase 后重新提交成功");
  assert.equal(doc.revision, 2);
  assert.equal(doc.activeThemeId, "builtin.native");
  assert.equal(loser.state().dirty, false, "权威确认后 pick 落定");
  editors.forEach((editor) => editor.close());
  clients.forEach((client) => client.dispose());
  assert.equal(targets[0].__zusageThemeSnapshot, undefined);
});
