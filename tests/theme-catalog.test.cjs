"use strict";
/* 静态目录对账：overlay 的 ZU_THEME_CATALOG 必须与 theme-contract.cjs 的 catalog() 深相等（规格 §8.5）。
 * Core 与主进程各一份目录，这里证明两份一字不差。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const CONTRACT_PATH = path.join(ROOT, "theme-contract.cjs");

function readOverlayCatalog() {
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-catalog.js"), "utf8"), ctx);
  /* 分片在 vm 里求值，对象原型属于另一个 realm；按 JSON 往返取纯数据再比对 */
  return JSON.parse(JSON.stringify(ctx.ZU_THEME_CATALOG));
}

test("catalog entry shape matches the frozen spec (§8.5)", () => {
  const catalog = readOverlayCatalog();
  assert.ok(Array.isArray(catalog) && catalog.length >= 1);
  for (const entry of catalog) {
    assert.equal(Object.keys(entry).sort().join(","), "blurb,bytes,hostApi,id,mode,name,packages,slot,version");
    assert.ok(entry.mode === "overlay" || entry.mode === "exclusive");
    assert.ok(entry.slot === null || typeof entry.slot === "string");
    assert.ok(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(entry.id));
    assert.ok(!entry.id.startsWith("builtin."));
    assert.match(entry.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
    assert.deepEqual(Object.keys(entry.name).sort(), ["en", "zh"]);
    assert.deepEqual(Object.keys(entry.blurb).sort(), ["en", "zh"]);
    assert.equal(entry.hostApi, 1);
    assert.ok(entry.packages.every((pkg) => /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*@\d+\.\d+\.\d+$/.test(pkg)));
    assert.deepEqual(Object.keys(entry.bytes).sort(), ["compressed", "raw"]);
    assert.ok(Number.isSafeInteger(entry.bytes.raw) && entry.bytes.raw >= 0);
    assert.ok(Number.isSafeInteger(entry.bytes.compressed) && entry.bytes.compressed >= 0);
  }
  const ids = catalog.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length, "catalog ids are unique");
});

test("overlay catalog deep-equals theme-contract catalog()", () => {
  const contract = require(CONTRACT_PATH).zuThemeContract();
  assert.equal(typeof contract.catalog, "function", "theme-contract.cjs must expose catalog()");
  assert.deepEqual(readOverlayCatalog(), contract.catalog());
});

test("overlay catalog is the catalog the main process validates against", () => {
  /* 主进程文档校验只放行目录里的主题 id：两份目录一致时，渲染端能点到的主题主进程都认得。 */
  const contract = require(CONTRACT_PATH).zuThemeContract();
  for (const entry of readOverlayCatalog()) {
    const doc = contract.defaults();
    doc.activeThemeIds = [entry.id];
    assert.equal(contract.validate(doc), false, "non-native themes need a lock (cannot be applied directly)");
  }
  assert.deepEqual(readOverlayCatalog().map((entry) => entry.id), ["snowtale", "frostrink", "obsidian"]);
});
