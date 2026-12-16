"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createThemeStore } = require("../src/theme-store.cjs");

test("theme domain delegates persisted CAS and only broadcasts changed successful writes", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-domain-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const contractContext = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-config.js"), "utf8"), contractContext);
  const contract = contractContext.zuThemeConfigContract();
  const python = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const store = createThemeStore({ root, contract, python });
  const replies = [], broadcasts = [];
  const sandbox = { module: { exports: {} }, __zusageBind: () => ({ scope: { idle: () => Promise.resolve() }, deps: {
    themeStore: store, themeContract: contract,
    deliverPluginRequest: (wc, id, result) => { replies.push({ wc, id, result }); },
    broadcastTheme: doc => broadcasts.push(doc.revision)
  } }) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../domain-theme.cjs"), "utf8"), sandbox);
  const domain = sandbox.module.exports.create();
  assert.equal(domain.health().ok, true);
  await domain.api.handleRequest({ action: "theme-get", requestId: "get", protocol: 1 }, 1);
  assert.equal(replies.at(-1).result.doc.activeThemeId, "builtin.native");
  assert.equal(replies.at(-1).result.doc.revision, 0);
  assert.deepEqual(fs.readdirSync(root), []);
  const doc = contract.defaults();
  const req = { action: "theme-apply", requestId: "set", protocol: 1, expectedRevision: 0,
    candidate: { activeThemeId: "builtin.snowtale", runtime: doc.runtime, packSettings: doc.packSettings } };
  for (const invalid of [{ wind: NaN }, { wind: 1.01 }, { wind: "0" }, { snowballs: 1 }, { future: true },
    JSON.parse('{"__proto__":{"polluted":true}}'), { constructor: {} }]) {
    const candidate = structuredClone(req.candidate);
    candidate.packSettings["builtin.snowtale"] = { ...candidate.packSettings["builtin.snowtale"], ...invalid };
    await domain.api.handleRequest({ ...req, candidate }, 1);
    assert.equal(replies.at(-1).result.error, "invalid_config");
    assert.deepEqual(broadcasts, []); assert.deepEqual(fs.readdirSync(root), []);
  }
  await domain.api.handleRequest(req, 1);
  assert.equal(replies.at(-1).result.doc.revision, 1);
  assert.deepEqual(broadcasts, [1]);
  await domain.api.handleRequest(req, 2);
  assert.equal(replies.at(-1).result.error, "revision_conflict");
  await domain.api.handleRequest({ ...req, expectedRevision: 1 }, 2);
  assert.equal(replies.at(-1).result.changed, false);
  await domain.api.handleRequest({ ...req, protocol: 2 }, 2);
  assert.equal(replies.at(-1).result.error, "protocol_mismatch");
  const batch = { source: "a".repeat(32), seq: 1, delta: { landedFlakes: 8, snowmenBuilt: 2, cleansCompleted: 1 } };
  const stats = async (action, extra = {}) => {
    await domain.api.handleRequest({ action: "theme-stats-" + action, protocol: 1, requestId: action, ...extra }, 1);
    return replies.at(-1).result;
  };
  assert.equal((await stats("add", { batch })).today.landedFlakes, 8);
  assert.equal((await stats("clear")).ok, false);
  assert.equal((await stats("get")).total.snowmenBuilt, 2);
  assert.equal((await stats("clear", { confirmed: true })).total.landedFlakes, 0);
  /* E4（清空代际，复审采纳的新契约）：clear 清 sources＋generation++——同一写方携带旧身份
   * （无 generation）的重加批次按 expired_source 拒绝，不会复活清零后的总数；持当前
   * generation 的重新准入正常入账（从 0 起算）。 */
  assert.equal((await stats("add", { batch })).error, "expired_source");
  const readmitted = { ...batch, generation: (await stats("get")).generation };
  assert.equal((await stats("add", { batch: readmitted })).total.landedFlakes, 8);
  assert.equal(store.get().doc.revision, 1);
  assert.deepEqual(broadcasts, [1]);
});
