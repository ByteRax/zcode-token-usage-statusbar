"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createThemeStore } = require("../theme-store.cjs");
const { zuThemeConfigContract } = require("../theme-contract.cjs");

test("generated main-process artifacts perform a configuration transaction", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-build-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const contract = zuThemeConfigContract(), doc = contract.defaults();
  const python = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const store = createThemeStore({ root, contract, python: () => ({ exe: python, pre: ["-I"] }) });
  const result = await store.apply({ protocol: 1, expectedRevision: 0,
    candidate: { activeThemeId: "builtin.snowtale", runtime: doc.runtime, packSettings: doc.packSettings } });
  assert.equal(result.ok, true);
  assert.equal(store.get().doc.revision, 1);
});

test("plugin copy can load all theme dependencies and write in an isolated directory", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-plugin-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const plugin = path.join(__dirname, "../plugins/zcode-token-usage-statusbar");
  const contract = require(path.join(plugin, "theme-contract.cjs")).zuThemeConfigContract();
  const storeFactory = require(path.join(plugin, "theme-store.cjs")).createThemeStore;
  const python = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const doc = contract.defaults();
  const result = await storeFactory({ root, contract, python }).apply({ protocol: 1, expectedRevision: 0,
    candidate: { activeThemeId: "builtin.snowtale", runtime: doc.runtime, packSettings: doc.packSettings } });
  assert.equal(result.ok, true);
  assert.equal(result.doc.revision, 1);
});
