"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const context = vm.createContext({});
for (const file of ["05-theme-config.js", "05-theme-client.js", "05-theme-draft.js"]) vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay", file), "utf8"), context);
const contract = context.zuThemeConfigContract();
function harness(extra = {}) {
  let current = contract.defaults(), listeners = [], request = null;
  const copy = value => JSON.parse(JSON.stringify(value));
  const client = {
    snapshot: () => copy(current),
    subscribe(fn) { listeners.push(fn); return () => { listeners = listeners.filter(item => item !== fn); }; },
    apply(expected, candidate, done) { request = { expected, candidate: copy(candidate), done }; }
  };
  const draft = context.zuThemeCreateDraft({ client, contract, ...extra });
  return { draft, get request() { return request; }, publish(doc) { current = copy(doc); listeners.slice().forEach(fn => fn(copy(doc))); },
    reply(result, doc) { if (doc) current = copy(doc); request.done(result); }, get listeners() { return listeners.length; } };
}

test("native draft edits and preview are isolated until an explicit apply", () => {
  const events = [], h = harness({ onPreviewDraft: value => events.push(["draft", value.packSettings["builtin.snowtale"].wind]),
    onPreviewPark: () => events.push(["park"]), onPreviewDispose: () => events.push(["dispose"]) });
  assert.equal(h.draft.begin(), true);
  assert.equal(h.draft.setTab("custom"), true);
  const candidate = h.draft.state().draft;
  candidate.packSettings["builtin.snowtale"].wind = 0.4;
  assert.equal(h.draft.update(candidate), true);
  candidate.activeThemeId = "builtin.snowtale";
  assert.equal(h.draft.state().draft.activeThemeId, "builtin.native");
  assert.equal(h.draft.state().dirty, true);
  assert.equal(h.request, null);
  h.draft.setTab("advanced"); h.draft.close(); h.draft.close();
  assert.deepEqual(events.map(event => event[0]), ["draft", "draft", "park", "dispose"]);
  assert.equal(h.listeners, 0);
});

test("conflict parks preview through edits and tab changes until explicit rebase", () => {
  const events = [], h = harness({ onPreviewDraft: value => events.push(value.runtime.quality), onPreviewPark: () => events.push("park") });
  h.draft.begin(); h.draft.setTab("custom");
  const draft = h.draft.state().draft; draft.runtime.quality = "eco";
  h.draft.update(draft); h.draft.update(draft);
  const other = contract.defaults(); other.revision = 1; h.publish(other);
  draft.runtime.quality = "balanced"; h.draft.update(draft);
  h.draft.setTab("library"); h.draft.setTab("custom");
  assert.deepEqual(events, ["adaptive", "eco", "park"]);
  h.draft.rebase(); assert.deepEqual(events, ["adaptive", "eco", "park", "balanced"]);
  h.draft.close();
});

test("conflict preserves draft, requires rebase and keeps edits made while saving", () => {
  const h = harness(); h.draft.begin();
  const first = h.draft.state().draft; first.packSettings["builtin.snowtale"].wind = 0.2; h.draft.update(first);
  const other = contract.defaults(); other.revision = 1; other.activeThemeId = "builtin.snowtale"; h.publish(other);
  assert.equal(h.draft.state().conflict, true);
  assert.equal(h.draft.state().draft.activeThemeId, "builtin.native");
  assert.equal(h.draft.apply(), false);
  assert.equal(h.draft.rebase(), true);
  assert.equal(h.draft.apply(), true);
  assert.equal(h.request.expected, 1);
  assert.equal(h.request.candidate.activeThemeId, "builtin.snowtale");
  assert.equal(h.request.candidate.packSettings["builtin.snowtale"].wind, 0.2);
  const later = h.draft.state().draft; later.packSettings["builtin.snowtale"].wind = 0.6; h.draft.update(later);
  const committed = { schemaVersion: 1, revision: 2, ...h.request.candidate };
  h.reply({ ok: true, doc: committed }, committed);
  assert.equal(h.draft.state().baseRevision, 2);
  assert.equal(h.draft.state().draft.packSettings["builtin.snowtale"].wind, 0.6);
  assert.equal(h.draft.state().dirty, true);
  assert.equal(h.draft.state().conflict, false);
  h.draft.close();
});

test("late replies cannot revive a closed draft and failure after external update requires rebase", () => {
  const h = harness(); h.draft.begin();
  const candidate = h.draft.state().draft; candidate.runtime.quality = "eco"; h.draft.update(candidate);
  assert.equal(h.draft.apply(), true);
  const other = contract.defaults(); other.revision = 1; h.publish(other);
  h.reply({ ok: false, error: "io_error" });
  assert.equal(h.draft.state().conflict, true);
  assert.equal(h.draft.state().draft.runtime.quality, "eco");
  let called = false;
  h.draft.rebase(); h.draft.apply(() => { called = true; });
  const late = h.request.done;
  h.draft.close(); late({ ok: true });
  assert.equal(h.draft.state().open, false);
  assert.equal(called, false);
  assert.equal(h.listeners, 0);
});

test("success without an authoritative document cannot be presented as saved", () => {
  const h = harness(); h.draft.begin();
  const value = h.draft.state().draft; value.runtime.quality = "eco"; h.draft.update(value);
  assert.equal(h.draft.apply(), true);
  h.reply({ ok: true });
  assert.equal(h.draft.state().pending, false);
  assert.equal(h.draft.state().error, "invalid_config");
  assert.equal(h.draft.state().draft.runtime.quality, "eco");
  assert.equal(h.draft.state().dirty, true);
  h.draft.close();
});

test("snapshot errors clear pending and closing during notification does not issue a request", () => {
  let calls = 0, reply, unsubscribed = 0;
  const initial = contract.defaults();
  const draft = context.zuThemeCreateDraft({ contract, client: {
    snapshot() { if (++calls > 2) throw new Error("unavailable"); return initial; },
    subscribe() { return () => { unsubscribed++; }; }, apply(expected, value, done) { reply = done; }
  } });
  assert.equal(draft.begin(), true); assert.equal(draft.apply(), true);
  reply({ ok: true, doc: initial });
  assert.equal(draft.state().pending, false);
  assert.equal(draft.state().error, "unavailable");
  draft.close(); assert.equal(unsubscribed, 1);
  let h;
  h = harness({ onChange: state => { if (state.pending) h.draft.close(); } });
  h.draft.begin();
  assert.equal(h.draft.apply(), false);
  assert.equal(h.request, null);
  assert.equal(h.draft.state().open, false);
});

test("two editors race real locked writes, retain the losing draft and merge only local edits", async t => {
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "theme-editors-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stores = [0, 1].map(() => require("../src/theme-store.cjs").createThemeStore({ root, contract }));
  const clients = stores.map(store => context.zuThemeCreateClient({ target: {}, contract, isAvailable: () => true,
    request(action, payload, done) {
      if (action === "theme-get") done(store.get()); else store.apply(payload).then(done);
      return action;
    } }));
  const editors = clients.map(client => { client.start(); return context.zuThemeCreateDraft({ client, contract }); });
  editors.forEach((editor, i) => {
    editor.begin(); const value = editor.state().draft;
    if (i) value.runtime.quality = "eco"; else value.packSettings["builtin.snowtale"].wind = 0.7;
    assert.ok(editor.update(value));
  });
  const save = editor => new Promise(resolve => assert.ok(editor.apply(resolve)));
  const results = await Promise.all(editors.map(save));
  assert.equal(results.filter(r => r.ok).length, 1);
  const loser = editors[results.findIndex(r => r.error === "revision_conflict")];
  assert.ok(loser.state().conflict); assert.equal(loser.apply(), false);
  assert.ok(loser.rebase()); assert.equal(stores[0].get().doc.revision, 1);
  assert.ok((await save(loser)).ok);
  const saved = stores[1].get().doc;
  assert.equal(saved.revision, 2); assert.equal(saved.runtime.quality, "eco");
  assert.equal(saved.packSettings["builtin.snowtale"].wind, 0.7);
  editors.forEach(editor => editor.close()); clients.forEach(client => client.dispose());
});

test("two real clients preserve an editor draft across a competing committed revision", () => {
  const copy = value => JSON.parse(JSON.stringify(value));
  let doc = contract.defaults(), writes = [], next = 0;
  const targets = [{}, {}];
  function request(action, payload, done) {
    if (action === "theme-get") done({ ok: true, doc: copy(doc) });
    else writes.push({ payload: copy(payload), done });
    return "request-" + (++next);
  }
  const clients = targets.map(target => context.zuThemeCreateClient({ target, contract, request, isAvailable: () => true }));
  clients.forEach(client => client.start());
  const editors = clients.map(client => context.zuThemeCreateDraft({ client, contract }));
  editors.forEach(editor => assert.equal(editor.begin(), true));
  const first = editors[0].state().draft; first.runtime.quality = "eco"; editors[0].update(first);
  const second = editors[1].state().draft; second.packSettings["builtin.snowtale"].wind = 0.8; editors[1].update(second);
  assert.equal(editors[0].apply(), true);
  const write = writes.shift();
  assert.equal(write.payload.expectedRevision, 0);
  doc = { schemaVersion: 1, revision: 1, ...write.payload.candidate };
  targets.forEach(target => target.__zusageThemeSnapshot(copy(doc)));
  write.done({ ok: true, doc: copy(doc) });
  assert.equal(editors[0].state().baseRevision, 1);
  assert.equal(editors[1].state().conflict, true);
  assert.equal(editors[1].state().draft.packSettings["builtin.snowtale"].wind, 0.8);
  assert.equal(editors[1].apply(), false);
  assert.equal(editors[1].rebase(), true);
  assert.equal(editors[1].apply(), true);
  assert.equal(writes[0].payload.expectedRevision, 1);
  assert.equal(writes[0].payload.candidate.runtime.quality, "eco");
  assert.equal(writes[0].payload.candidate.packSettings["builtin.snowtale"].wind, 0.8);
  editors.forEach(editor => editor.close()); clients.forEach(client => client.dispose());
  assert.equal(targets[0].__zusageThemeSnapshot, undefined);
});
