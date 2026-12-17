"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createThemeStore } = require("../theme-store.cjs");
const { zuThemeContract } = require("../theme-contract.cjs");

test("generated main-process artifacts perform a configuration transaction", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-build-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const contract = zuThemeContract(), doc = contract.defaults();
  const python = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const store = createThemeStore({ root, contract, python: () => ({ exe: python, pre: ["-I"] }) });
  const result = await store.apply({ protocol: 1, expectedRevision: 0,
    candidate: { activeThemeId: "builtin.native", runtime: { quality: "balanced" }, settings: doc.settings } });
  assert.equal(result.ok, true);
  assert.equal(store.get().doc.revision, 1, "运行目录生成件：v2 文档一次事务落盘");
  assert.deepEqual(store.get().doc.runtime, { quality: "balanced" });
});

test("plugin copy can load all theme dependencies and write in an isolated directory", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-plugin-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const plugin = path.join(__dirname, "../plugins/zcode-token-usage-statusbar");
  const contract = require(path.join(plugin, "theme-contract.cjs")).zuThemeContract();
  const storeFactory = require(path.join(plugin, "theme-store.cjs")).createThemeStore;
  const python = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const doc = contract.defaults();
  const result = await storeFactory({ root, contract, python }).apply({ protocol: 1, expectedRevision: 0,
    candidate: { activeThemeId: "builtin.native", runtime: { quality: "eco" }, settings: doc.settings } });
  assert.equal(result.ok, true);
  assert.equal(result.doc.revision, 1);
  assert.deepEqual(storeFactory({ root, contract, python }).get().doc.runtime, { quality: "eco" }, "插件副本可独立读回自己写入的 v2 文档");
});
