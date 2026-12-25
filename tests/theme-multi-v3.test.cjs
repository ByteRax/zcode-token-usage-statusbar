"use strict";
/* End-to-end v3 multi-theme coexistence tests:
 * - session mounts snowtale + frostrink + obsidian simultaneously
 * - single theme fault isolates cleanly without destroying siblings
 * - openSettings(slot, themeId) routes UI slot to the requested theme
 * - theme-center renders multiple active cards with independent enable/disable & rollback
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const dom = require(path.join(ROOT, "tests/helpers/theme-core-dom.cjs"));

function makeDoc(overrides) {
  return Object.assign({
    schemaVersion: 3, revision: 1, activeThemeIds: [], locks: {}, previousLocks: {},
    runtime: { quality: "adaptive" }, settings: {}
  }, overrides);
}

function makeClient(doc) {
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const api = { current: doc, subs: [], evtSubs: [], refSubs: [], requests: [], applies: [], loadErr: null };
  api.snapshot = () => api.current && copy(api.current);
  api.subscribe = (fn) => { api.subs.push(fn); return () => { api.subs = api.subs.filter((x) => x !== fn); }; };
  api.onEvent = (fn) => { api.evtSubs.push(fn); return () => { api.evtSubs = api.evtSubs.filter((x) => x !== fn); }; };
  api.onRefresh = (fn) => { api.refSubs.push(fn); return () => { api.refSubs = api.refSubs.filter((x) => x !== fn); }; };
  api.publish = (next) => { api.current = next; api.subs.slice().forEach((fn) => fn(copy(next))); };
  api.request = (action, payload, done) => { api.requests.push({ action, payload, done }); return "r" + api.requests.length; };
  api.apply = (expected, candidate, done) => { api.applies.push({ expected, candidate, done }); return "a" + api.applies.length; };
  api.loadError = () => api.loadErr;
  api.lang = () => "zh";
  api.tokens = () => ({ scene: {}, color: {} });
  return api;
}

function loadSessionCtx() {
  const ctx = vm.createContext({ setTimeout, clearTimeout });
  for (const f of ["05-theme-catalog.js", "05-theme-thumbnail.js", "05-theme-client.js", "05-theme-stats.js", "05-theme-draft.js", "05-theme-session.js", "05-theme-center.js"]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", f), "utf8"), ctx, { filename: f });
  }
  return ctx;
}

test("session mounts snowtale, frostrink and obsidian simultaneously and isolates single fault", () => {
  const ctx = loadSessionCtx();
  const trioDoc = makeDoc({
    revision: 3,
    activeThemeIds: ["frostrink", "obsidian", "snowtale"],
    locks: {
      frostrink: { themeId: "frostrink", version: "1.1.5", digest: "df" },
      obsidian: { themeId: "obsidian", version: "1.0.0", digest: "do" },
      snowtale: { themeId: "snowtale", version: "1.5.10", digest: "ds" },
    },
  });
  const client = makeClient(trioDoc);
  const world = dom.sessionWorld();
  const sess = ctx.zuThemeCreateSession({ client, document: world.document, window: world.window, generation: 1, statistics: { record() {} } });

  const loads = client.requests.filter((r) => r.action === "theme-load");
  assert.deepEqual(loads.map((r) => r.payload.themeId).sort(), ["frostrink", "obsidian", "snowtale"]);

  const ids = {
    frostrink: { instance: "1".repeat(32), nonce: "a".repeat(32), lockDigest: "df", version: "1.1.5" },
    obsidian: { instance: "2".repeat(32), nonce: "b".repeat(32), lockDigest: "do", version: "1.0.0" },
    snowtale: { instance: "3".repeat(32), nonce: "c".repeat(32), lockDigest: "ds", version: "1.5.10" },
  };
  for (const r of loads) r.done(Object.assign({ ok: true }, ids[r.payload.themeId]));

  // All 3 instances mount & send firstFrame
  assert.equal(sess.status().themeIds.length, 3);
  for (const [, info] of Object.entries(ids)) {
    world.receive({ __raxTheme: info.nonce, dir: "pkg", instance: info.instance, type: "firstFrame" });
  }

  // openSettings routes specifically to obsidian
  const slot = world.document.createElement("div");
  sess.openSettings(slot, "obsidian");
  const uiMsg = world.posted.filter((m) => m.type === "ui").pop();
  assert.equal(uiMsg.instance, ids.obsidian.instance);

  // Fault on frostrink isolates cleanly: obsidian & snowtale stay live!
  world.receive({ __raxTheme: ids.frostrink.nonce, dir: "pkg", instance: ids.frostrink.instance, type: "fault", code: "runtime_err" });
  const st = JSON.parse(JSON.stringify(sess.status()));
  assert.deepEqual(st.themeIds, ["obsidian", "snowtale"]);
  assert.equal(st.lastFaults.frostrink.code, "runtime_err");
  assert.equal(st.lastFaults.obsidian, undefined);
  assert.equal(st.lastFaults.snowtale, undefined);

  // Disabling obsidian leaves snowtale untouched
  client.publish(makeDoc({
    revision: 4,
    activeThemeIds: ["snowtale"],
    locks: { snowtale: { themeId: "snowtale", version: "1.5.10", digest: "ds" } },
    previousLocks: { obsidian: { themeId: "obsidian", version: "1.0.0", digest: "do" } },
  }));
  assert.deepEqual(JSON.parse(JSON.stringify(sess.status().themeIds)), ["snowtale"]);
  sess.dispose();
});

test("theme-center shows multiple active cards and toggles one off without affecting others", () => {
  const ctx = loadSessionCtx();
  const trioDoc = makeDoc({
    revision: 5,
    activeThemeIds: ["frostrink", "obsidian", "snowtale"],
    locks: {
      frostrink: { themeId: "frostrink", version: "1.1.5", digest: "df" },
      obsidian: { themeId: "obsidian", version: "1.0.0", digest: "do" },
      snowtale: { themeId: "snowtale", version: "1.5.10", digest: "ds" },
    },
  });
  const client = makeClient(trioDoc);
  const root = dom.panelFromHtml(ctx.zuThemeCenterHtml((zh) => zh, "pane-1"));
  const opened = [];
  const center = ctx.zuThemeCreateCenter({
    root, client, L: (zh) => zh,
    session: { status: () => ({ state: "ready", themeIds: ["frostrink", "obsidian", "snowtale"], lastFaults: {} }), openSettings: (el, id) => opened.push(id), closeSettings() {}, applySettingsEdit() {} }
  });
  assert.equal(center.open(), true);
  const listReq = client.requests.find((r) => r.action === "theme-list");
  listReq.done({ ok: true, themes: [
    { id: "snowtale", state: "active", installedVersion: "1.5.10", bytes: { raw: 1000, compressed: 500 } },
    { id: "frostrink", state: "active", installedVersion: "1.1.5", bytes: { raw: 1000, compressed: 500 } },
    { id: "obsidian", state: "active", installedVersion: "1.0.0", bytes: { raw: 1000, compressed: 500 } },
  ], operations: [] });

  for (const id of ["snowtale", "frostrink", "obsidian"]) {
    assert.equal(root.querySelector(`[data-theme-card="${id}"]`).getAttribute("data-theme-active"), "1");
    assert.equal(root.querySelector(`[data-theme-apply="${id}"]`).textContent, "停用");
    assert.equal(root.querySelector(`[data-theme-config="${id}"]`).hidden, false);
  }
  assert.equal(root.querySelector('[data-theme-apply="builtin.native"]').textContent, "全部停用");
  assert.equal(root.querySelector('[data-theme-apply="builtin.native"]').disabled, false);

  // Clicking disable on obsidian sends candidate keeping frostrink + snowtale
  const obsBtn = root.querySelector('[data-theme-apply="obsidian"]');
  root.dispatchEvent("click", obsBtn);
  assert.equal(client.applies.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(client.applies[0].candidate.activeThemeIds)), ["frostrink", "snowtale"]);
  center.close();
});
