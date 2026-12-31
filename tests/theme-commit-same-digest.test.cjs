"use strict";
/* Theme Engine 2.1 W2-A01（J03／M31，合同和事务）独占测试：
 * - J03 同 digest 再提交＝设置事务：请求带的 settings 与当前文档该主题的设置不同 → 候选＝当前文档＋合并后的
 *   settings，经 schema validateSettings，revision 递增、changed:true；相同（或不带 settings）→ changed:false
 *   幂等、一字节不写；其它主题的设置原样保留（无丢值）。
 * - 设置单独恢复（面板「恢复默认设置」）走 theme-apply 同一条配置写入，不借提交锁之名（store.calls.commit === 0）。
 * - M31 并发：两窗口并发 theme-apply 命中 revision_conflict 的一方拿到权威快照、按它重组重放、不丢他方修改。
 * store 层用真实 theme-store.cjs＋真实 Python worker；域层用 tests/helpers/theme-fixtures.cjs（装载仓库根 domain-theme.cjs，
 * 跑本文件前先 python3 scripts/build_theme.py 再生生成副本）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createThemeStore } = require("../src/theme-store.cjs");
const { zuThemeContract } = require("../src/theme-contract.cjs");
const { clone, createTimers, createMemFs, createFakeStore, loadThemeDomain, makeWindow, SCHEMA_OBJ, schemaPackage, sha256Hex, ASSETS_ROOT } = require("./helpers/theme-fixtures.cjs");

const contract = zuThemeContract();
const pythonExe = () => process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");

function makeRoot(t, prefix) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  return parent;
}
function makeLock(themeId, version, seq = 1, catalogDigest = "a".repeat(64)) {
  const lock = { schema: 1, themeId, version, hostApi: 1, catalogSequence: seq, catalogDigest,
    packages: [{ id: "pixi", version: "8.23.0", rawSha256: "b".repeat(64), rawBytes: 1024 },
               { id: themeId, version, rawSha256: "c".repeat(64), rawBytes: 2048 }] };
  lock.digest = contract.lockDigest(lock);
  return lock;
}
/* 规格 §7 形状的结构描述夹具：snowtale 用与 tests/theme-store.test.cjs 同一款，frostrink 自造一款（字段集自洽即可） */
const SNOW_SCHEMA = { schema: 1, key: "snowtale",
  fields: { scope: { type: "enum", values: ["composer", "workspace", "window"] },
            density: { type: "number", min: 40, max: 950, legacy: ["low", "medium", "high"] },
            flakeSize: { type: "number", min: 0.55, max: 1.65 },
            buddyPuppy: { type: "integer", min: 0, max: 3 },
            accumulation: { type: "boolean" } },
  defaults: { scope: "workspace", density: 340, flakeSize: 1, buddyPuppy: 1, accumulation: true },
  stats: { metrics: ["landedFlakes", "snowmenBuilt", "cleansCompleted"] } };
const SNOW_SETTINGS = { ...SNOW_SCHEMA.defaults };
const FROST_SCHEMA = { schema: 1, key: "frostrink",
  fields: { rinkIdle: { type: "enum", values: ["hockey", "fishing", "kite"] }, glow: { type: "boolean" } },
  defaults: { rinkIdle: "hockey", glow: true },
  stats: { metrics: ["goals"] } };
const FROST_SETTINGS = { ...FROST_SCHEMA.defaults };
const SCHEMAS = { snowtale: SNOW_SCHEMA, frostrink: FROST_SCHEMA };

test("J03 同 digest 再提交带不同设置：走设置事务（validateSettings、revision+1、changed:true、其它主题不丢）", async t => {
  const root = makeRoot(t, "theme-commit-same-digest-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const lock = makeLock("snowtale", "1.0.0");
  const first = await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock });
  assert.deepEqual([first.ok, first.changed, first.doc.revision], [true, true, 1]);
  const seeded = await store.apply({ protocol: 1, expectedRevision: 1,
    candidate: { activeThemeIds: ["snowtale"], runtime: { quality: "adaptive" },
      settings: { snowtale: { ...SNOW_SETTINGS, density: 500 }, frostrink: FROST_SETTINGS } } }, { schemas: SCHEMAS });
  assert.deepEqual([seeded.ok, seeded.doc.revision], [true, 2]);
  const file = path.join(root, "theme-config.json");
  const beforeTx = fs.readFileSync(file);

  /* 修复前：这里短路 changed:false、density:640 被静默丢弃（红） */
  const again = await store.commit({ protocol: 1, expectedRevision: 2, themeId: "snowtale", lock,
    settings: { ...SNOW_SETTINGS, density: 640 } }, { schemas: SCHEMAS });
  assert.deepEqual([again.ok, again.changed, again.doc.revision], [true, true, 3], "同 digest＋设置变化＝设置事务");
  assert.deepEqual(again.doc.settings.snowtale, { ...SNOW_SETTINGS, density: 640 });
  assert.deepEqual(again.doc.settings.frostrink, FROST_SETTINGS, "其它主题的设置原样保留");
  assert.deepEqual(again.doc.activeThemeIds, ["snowtale"], "锁与活动集不动");
  assert.equal(again.doc.locks.snowtale.digest, lock.digest);
  assert.equal(contract.validate(again.doc), true);
  assert.notDeepEqual(fs.readFileSync(file), beforeTx, "设置事务已落盘");
  assert.equal(contract.validate(JSON.parse(fs.readFileSync(file, "utf8"))), true);

  /* 相同设置 → 幂等短路，一字节不写 */
  const before = fs.readFileSync(file);
  const same = await store.commit({ protocol: 1, expectedRevision: 3, themeId: "snowtale", lock,
    settings: { ...SNOW_SETTINGS, density: 640 } }, { schemas: SCHEMAS });
  assert.deepEqual([same.ok, same.changed, same.doc.revision], [true, false, 3]);
  assert.deepEqual(fs.readFileSync(file), before, "幂等命中不落盘");

  /* 请求不带 settings → 既有幂等语义保留 */
  const noSet = await store.commit({ protocol: 1, expectedRevision: 3, themeId: "snowtale", lock });
  assert.deepEqual([noSet.ok, noSet.changed, noSet.doc.revision], [true, false, 3]);
  assert.deepEqual(fs.readFileSync(file), before, "不带 settings 的幂等命中同样不落盘");
});

test("J03 同 digest＋设置变化但值非法／没有 schema：invalid_config，盘上不动；stale revision 仍先冲突", async t => {
  const root = makeRoot(t, "theme-commit-same-bad-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const lock = makeLock("snowtale", "1.0.0");
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock })).ok, true);
  const seeded = await store.apply({ protocol: 1, expectedRevision: 1,
    candidate: { activeThemeIds: ["snowtale"], runtime: { quality: "adaptive" }, settings: { snowtale: SNOW_SETTINGS } } },
    { schemas: { snowtale: SNOW_SCHEMA } });
  assert.equal(seeded.ok, true);
  const file = path.join(root, "theme-config.json");
  const before = fs.readFileSync(file);

  const badValue = await store.commit({ protocol: 1, expectedRevision: 2, themeId: "snowtale", lock,
    settings: { ...SNOW_SETTINGS, density: 39 } }, { schemas: SCHEMAS });
  assert.deepEqual([badValue.ok, badValue.error], [false, "invalid_config"], "不过 schema 的值拒绝");
  assert.deepEqual(fs.readFileSync(file), before);

  const noSchema = await store.commit({ protocol: 1, expectedRevision: 2, themeId: "snowtale", lock,
    settings: { ...SNOW_SETTINGS, density: 700 } });
  assert.deepEqual([noSchema.ok, noSchema.error], [false, "invalid_config"], "设置变化而调用方未供 schema：拒绝（不静默丢也不未验落盘）");
  assert.deepEqual(fs.readFileSync(file), before);

  assert.equal(contract.validateCommit({ protocol: 1, expectedRevision: 2, themeId: "snowtale", lock, settings: 42 }), false,
    "settings 非对象在入口校验就拒绝");
  const stale = await store.commit({ protocol: 1, expectedRevision: 1, themeId: "snowtale", lock,
    settings: { ...SNOW_SETTINGS, density: 640 } }, { schemas: SCHEMAS });
  assert.deepEqual([stale.ok, stale.error, stale.doc.revision], [false, "revision_conflict", 2], "修订号门在设置事务之前");
  assert.deepEqual(fs.readFileSync(file), before);
});

test("M31 两窗口并发 theme-apply：败方拿到权威快照、按它重组重放、不丢他方修改（真 worker 事务）", async t => {
  const root = makeRoot(t, "theme-apply-race-");
  const options = { root, contract, python: pythonExe() };
  const a = createThemeStore(options), b = createThemeStore(options);
  const lock = makeLock("snowtale", "1.0.0");
  assert.equal((await a.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock })).ok, true);
  assert.equal((await a.apply({ protocol: 1, expectedRevision: 1,
    candidate: { activeThemeIds: ["snowtale"], runtime: { quality: "adaptive" }, settings: { snowtale: SNOW_SETTINGS } } },
    { schemas: { snowtale: SNOW_SCHEMA } })).doc.revision, 2);

  /* 两窗口各自基于 revision 2 的快照组装：A 改 snowtale 设置，B 改 runtime（组合变更） */
  const SA = { ...SNOW_SETTINGS, density: 500 };
  const req = (candidate) => ({ protocol: 1, expectedRevision: 2, candidate });
  const candA = { activeThemeIds: ["snowtale"], runtime: { quality: "adaptive" }, settings: { snowtale: SA } };
  const candB = { activeThemeIds: ["snowtale"], runtime: { quality: "eco" }, settings: { snowtale: SNOW_SETTINGS } };
  const [ra, rb] = await Promise.all([
    a.apply(req(candA), { schemas: { snowtale: SNOW_SCHEMA } }),
    b.apply(req(candB)),
  ]);
  const win = [ra, rb].find((r) => r.ok), lose = [ra, rb].find((r) => !r.ok);
  assert.ok(win && lose, "恰好一方落地");
  assert.deepEqual([lose.error, lose.doc.revision], ["revision_conflict", 3], "败方拿到权威文档");
  assert.deepEqual([win.doc.revision, win.doc.locks.snowtale.digest], [3, lock.digest]);

  /* 败方按权威快照重组自己的增量后重放（渲染端用回执 snapshot 重拼 candidate 的等价物） */
  const replay = lose === rb
    ? { activeThemeIds: lose.doc.activeThemeIds.slice(), runtime: { quality: "eco" }, settings: clone(lose.doc.settings) }
    : { activeThemeIds: lose.doc.activeThemeIds.slice(), runtime: clone(lose.doc.runtime), settings: { snowtale: SA } };
  const rr = await (lose === rb ? b : a).apply({ protocol: 1, expectedRevision: lose.doc.revision, candidate: replay },
    { schemas: { snowtale: SNOW_SCHEMA } });
  assert.deepEqual([rr.ok, rr.changed, rr.doc.revision], [true, true, 4], "重放落地");
  assert.equal(rr.doc.settings.snowtale.density, 500, "A 的设置修改未被重放覆盖");
  assert.equal(rr.doc.runtime.quality, "eco", "B 的组合变更重放后仍在");
  assert.equal(contract.validate(rr.doc), true);
});

test("设置单独恢复（恢复默认设置）走 theme-apply 同一条配置写入，不借提交锁之名；其它主题设置原样保留", async t => {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const schemaPkg = schemaPackage(SCHEMA_OBJ, "snowtale.schema@1.0.0");
  const schemaSha = sha256Hex(Buffer.from(schemaPkg, "utf8"));
  const lock = { schema: 1, themeId: "snowtale", version: "1.0.1", hostApi: 1, catalogSequence: 7,
    catalogDigest: "a".repeat(64),
    packages: [{ id: "pixi", version: "8.23.0", rawSha256: "b".repeat(64), rawBytes: 1024 },
               { id: "fx", version: "1.0.1", rawSha256: "c".repeat(64), rawBytes: 2048 },
               { id: "snowtale", version: "1.0.1", rawSha256: "d".repeat(64), rawBytes: 4096 },
               { id: "snowtale.schema", version: "1.0.0", rawSha256: schemaSha, rawBytes: Buffer.byteLength(schemaPkg) }] };
  lock.digest = contract.lockDigest(lock);
  assert.equal(contract.validateLock(lock), true);
  const seeded = { schemaVersion: 3, revision: 5, activeThemeIds: ["snowtale"], locks: { snowtale: lock }, previousLocks: {},
    runtime: { quality: "adaptive" },
    settings: { snowtale: { ...SCHEMA_OBJ.defaults, density: 500 }, "fixture.rain": { mode: "drizzle" } } };
  const store = createFakeStore({ doc: clone(seeded) });
  const h = loadThemeDomain({ deps: { themeStore: store }, services: { fs: memfs, timers } });
  memfs.mkdirSync(ASSETS_ROOT + "/objects", { recursive: true });
  memfs.writeFileSync(ASSETS_ROOT + "/objects/" + schemaSha, schemaPkg);
  const wc = makeWindow(1);

  const reply = await h.request(wc, { action: "theme-apply", protocol: 1, expectedRevision: 5,
    candidate: { activeThemeIds: ["snowtale"], runtime: { quality: "adaptive" },
      settings: { snowtale: clone(SCHEMA_OBJ.defaults), "fixture.rain": { mode: "drizzle" } } } });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.changed, true);
  const snap = clone(reply.snapshot);   // 域跑在 vm 里：跨 realm 对象先过 JSON 归一化再比对
  assert.deepEqual(snap.settings.snowtale, SCHEMA_OBJ.defaults, "snowtale 恢复默认");
  assert.deepEqual(snap.settings["fixture.rain"], { mode: "drizzle" }, "其它主题的设置原样保留");
  assert.equal(snap.revision, 6);
  assert.equal(snap.locks.snowtale.digest, lock.digest, "锁不动");
  assert.equal(store.calls.commit, 0, "设置恢复不借提交锁之名");
  assert.ok(h.broadcasts.length >= 1, "同一条配置写入照常广播");
});
