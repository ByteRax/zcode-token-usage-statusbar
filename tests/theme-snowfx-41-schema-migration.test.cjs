"use strict";
/* SnowFX 4.1 设置结构迁移对账（W4-A09 按 IF-v2 §G 哨兵契约重锚）：snowtale.schema 现网旧代 1.1.1（33 键）
 * → W4 新代（36 键，新增 weatherScene／buddyAutonomy／snowDetail）。迁移算法（IF-v2 §G 哨兵契约）：旧版精确
 * 键集校验 → 仅补 SETTINGS_MIGRATIONS.snowtale.add 登记的缺键，且取**表内哨兵值**（legacy＝旧用户升级前行为，
 * 不取 schema.defaults——那会把新用户默认擅改给旧用户）→ 新版精确校验 → 原子保存（theme-store 的 config 事务，
 * 文件锁内 CAS）；重复迁移幂等；未知键／非法值报 corrupt_config 且原存盘字节不动；下载失败／缓存不匹配
 * （无结构描述包）迁移不发生；降级（新值＋旧 schema）只剥等于表内哨兵值的新键，非哨兵值原样保留并报告
 * incompatible（不静默改写、不落盘；完整原值由 A01 的版本化快照保存）。落点：读路径
 * （theme-store.get(schemas)）内存补齐应答，theme-store.migrate(schemas) 原子写回。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createThemeStore } = require("../src/theme-store.cjs");
const { zuThemeContract } = require("../src/theme-contract.cjs");
const pack = require("./helpers/theme-pack-load.cjs");

const contract = zuThemeContract();
const pythonExe = () => process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
/* 真结构描述（与构建工具 node_extract_schema 同源）：W4 新代 36 键；旧代＝去掉三个 W4 新键的 33 键（即现网 1.1.1）。 */
const NEW_SCHEMA = pack.loadFragments(["01-config.js"], {}).zuSnowSettingsSpec();
const ADDED = ["weatherScene", "buddyAutonomy", "snowDetail"];
const OLD_SCHEMA = { schema: 1, key: "snowtale",
  fields: Object.fromEntries(Object.entries(NEW_SCHEMA.fields).filter(([k]) => !ADDED.includes(k))),
  defaults: Object.fromEntries(Object.entries(NEW_SCHEMA.defaults).filter(([k]) => !ADDED.includes(k))),
  stats: NEW_SCHEMA.stats };

function makeRoot(t, prefix) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  return parent;
}
function makeLock(themeId, version, seq = 1) {
  const lock = { schema: 1, themeId, version, hostApi: 1, catalogSequence: seq, catalogDigest: "a".repeat(64),
    packages: [{ id: "pixi", version: "8.23.0", rawSha256: "b".repeat(64), rawBytes: 1024 },
               { id: themeId, version, rawSha256: "c".repeat(64), rawBytes: 2048 }] };
  lock.digest = contract.lockDigest(lock);
  return lock;
}
function docWith(settings, revision = 5) {
  return { schemaVersion: 3, revision, activeThemeIds: ["snowtale"], locks: { snowtale: makeLock("snowtale", "1.2.3", 3) }, previousLocks: {},
    runtime: { quality: "adaptive" }, settings };
}
const configFile = (root) => path.join(root, "theme-config.json");
function writeDoc(root, doc) { fs.writeFileSync(configFile(root), JSON.stringify(doc)); }
function readDoc(root) { return JSON.parse(fs.readFileSync(configFile(root), "utf8")); }
function storedBytes(root) { return fs.readFileSync(configFile(root)); }
/* 旧代 33 键存盘值：带两处非缺省，证明迁移「原值全保留」。 */
function legacyStored() {
  const v = JSON.parse(JSON.stringify(OLD_SCHEMA.defaults));
  v.density = 500;
  v.sleighIntervalMin = 30;
  return v;
}

test("contract.migrateSettings：正向补迁移表哨兵、逆向剥哨兵新键、非哨兵逆迁移保留并报告、未知键/非法值判损坏", () => {
  const old33 = legacyStored();
  const up = contract.migrateSettings(NEW_SCHEMA, old33);
  assert.equal(up.ok, true);
  assert.equal(up.changed, true);
  assert.deepEqual(Object.keys(up.value).sort(), Object.keys(NEW_SCHEMA.defaults).sort(), "补齐后恰为新代 36 键");
  assert.equal(up.value.density, 500);
  assert.equal(up.value.sleighIntervalMin, 30, "旧值逐键保留");
  assert.equal(up.value.weatherScene, "legacy", "补的是迁移表哨兵（旧用户保持升级前行为），不取 schema.defaults 的新默认");
  assert.equal(up.value.buddyAutonomy, "legacy", "IF-v2 §G：哨兵＝旧行为");
  assert.equal(up.value.snowDetail, "legacy", "仅补迁移表登记的缺键");

  assert.deepEqual(contract.migrateSettings(NEW_SCHEMA, up.value), { ok: true, value: up.value, changed: false }, "重复迁移幂等");
});

test("contract.migrateSettings：逆迁移只剥哨兵新键；带非哨兵新键的值原样保留并标 incompatible", () => {
  /* 可剥的「哨兵值」按迁移表：legacy＝旧行为；natural／rich 是明确的新选择，不剥。 */
  const newGen = Object.assign(JSON.parse(JSON.stringify(NEW_SCHEMA.defaults)),
    { weatherScene: "legacy", buddyAutonomy: "legacy", snowDetail: "legacy" });
  const stripped = contract.migrateSettings(OLD_SCHEMA, newGen);
  assert.equal(stripped.ok, true);
  assert.equal(stripped.changed, true);
  assert.deepEqual(stripped.value, OLD_SCHEMA.defaults, "哨兵新键剥掉，33 键回旧代");
  assert.equal(contract.validateSettings(OLD_SCHEMA, stripped.value), true, "剥完过旧代精确校验");

  const custom = Object.assign({}, newGen, { weatherScene: "natural" });
  const kept = contract.migrateSettings(OLD_SCHEMA, custom);
  assert.deepEqual(kept, { ok: true, value: custom, changed: false, incompatible: true }, "非哨兵新键不静默改写，报告 incompatible");

  const unknown = Object.assign({}, legacyStored(), { mystery: 1 });
  assert.deepEqual(contract.migrateSettings(NEW_SCHEMA, unknown), { ok: false, error: "corrupt_config" }, "未知键不静默吞掉");
  const invalid = Object.assign({}, legacyStored(), { density: 99999 });
  assert.deepEqual(contract.migrateSettings(NEW_SCHEMA, invalid), { ok: false, error: "corrupt_config" }, "非法值不静默吞掉");
  const missing = Object.assign({}, legacyStored());
  delete missing.density;
  assert.deepEqual(contract.migrateSettings(NEW_SCHEMA, missing), { ok: false, error: "corrupt_config" }, "旧代键不齐不是迁移形态");
  assert.deepEqual(contract.migrateSettings(NEW_SCHEMA, "junk"), { ok: false, error: "corrupt_config" }, "非对象判损坏");
});

test("读路径：旧存盘 33 键 → 应答即补齐 36（revision+1、原值保留），写回前盘上字节不动", async t => {
  const root = makeRoot(t, "snowfx41-mig-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  writeDoc(root, docWith({ snowtale: legacyStored() }));
  const before = storedBytes(root);
  const got = store.get({ snowtale: NEW_SCHEMA });
  assert.equal(got.ok, true);
  assert.equal(got.migrated, true, "读路径内存补齐");
  assert.equal(got.doc.revision, 6, "迁移写回的文档 revision+1");
  assert.equal(Object.keys(got.doc.settings.snowtale).length, 36);
  assert.equal(got.doc.settings.snowtale.density, 500);
  assert.equal(got.doc.settings.snowtale.weatherScene, "legacy");
  assert.deepEqual(storedBytes(root), before, "写回前原存盘字节不变");
});

test("原子写回：config 事务补齐落盘；重复迁移幂等（不再改写、revision 不再前进）", async t => {
  const root = makeRoot(t, "snowfx41-persist-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  writeDoc(root, docWith({ snowtale: legacyStored() }));
  store.get({ snowtale: NEW_SCHEMA });
  const res = await store.migrate({ snowtale: NEW_SCHEMA });
  assert.equal(res.ok, true);
  assert.equal(res.changed, true);
  const onDisk = readDoc(root);
  assert.equal(onDisk.revision, 6, "落盘文档带 revision+1");
  assert.equal(Object.keys(onDisk.settings.snowtale).length, 36, "36 键原子落盘");
  assert.equal(onDisk.settings.snowtale.density, 500, "原值保留");
  assert.equal(onDisk.settings.snowtale.buddyAutonomy, "legacy");
  assert.equal(contract.validate(onDisk), true, "落盘文档过 v2 全量校验");

  const again = await store.migrate({ snowtale: NEW_SCHEMA });
  assert.deepEqual(again, { ok: true, changed: false, doc: again.doc }, "重复迁移幂等：不再写盘");
  const got = store.get({ snowtale: NEW_SCHEMA });
  assert.equal(got.migrated, undefined, "已是当前代：读路径不再标迁移");
  assert.equal(got.doc.revision, 6, "revision 不再前进");
});

test("损坏：未知键／非法值 → corrupt_config、revision null、原存盘字节不变；迁移事务同样拒绝", async t => {
  for (const bad of [Object.assign({}, legacyStored(), { mystery: 1 }), Object.assign({}, legacyStored(), { density: 99999 })]) {
    const root = makeRoot(t, "snowfx41-bad-");
    const store = createThemeStore({ root, contract, python: pythonExe() });
    writeDoc(root, docWith({ snowtale: bad }));
    const before = storedBytes(root);
    const got = store.get({ snowtale: NEW_SCHEMA });
    assert.deepEqual({ ok: got.ok, error: got.error, revision: got.revision }, { ok: false, error: "corrupt_config", revision: null }, "未知键/非法值按损坏应答");
    assert.deepEqual(storedBytes(root), before, "原存盘字节不动");
    const res = await store.migrate({ snowtale: NEW_SCHEMA });
    assert.deepEqual({ ok: res.ok, error: res.error }, { ok: false, error: "corrupt_config" });
    assert.deepEqual(storedBytes(root), before, "迁移失败保留原存盘");
  }
});

test("无结构描述包（下载失败／缓存不匹配／对象缺失）：迁移不发生，值原样透传", async t => {
  const root = makeRoot(t, "snowfx41-noschema-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  writeDoc(root, docWith({ snowtale: legacyStored() }));
  const bare = store.get();
  assert.equal(bare.ok, true);
  assert.equal(Object.keys(bare.doc.settings.snowtale).length, 33, "不传 schemas：老口径逐字返回");
  const empty = store.get({});
  assert.equal(Object.keys(empty.doc.settings.snowtale).length, 33, "schemas 为空（包解析失败）：跳过迁移");
  const res = await store.migrate({});
  assert.equal(res.changed, false);
  const partial = store.get({ unknownTheme: OLD_SCHEMA });
  assert.equal(Object.keys(partial.doc.settings.snowtale).length, 33, "只有别的主题的 schema：snowtale 不迁移");
});

test("降级（新存盘值＋旧 schema 包）：哨兵新键剥掉并原子写回；非哨兵保留、报告 incompatible、盘上不动", async t => {
  const root = makeRoot(t, "snowfx41-down-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  writeDoc(root, docWith({ snowtale: Object.assign(JSON.parse(JSON.stringify(NEW_SCHEMA.defaults)),
    { weatherScene: "legacy", buddyAutonomy: "legacy", snowDetail: "legacy" }) }, 7));
  const got = store.get({ snowtale: OLD_SCHEMA });
  assert.equal(got.ok, true);
  assert.equal(got.migrated, true);
  assert.deepEqual(got.doc.settings.snowtale, OLD_SCHEMA.defaults, "回滚方向：哨兵新键剥成 33 键");
  const res = await store.migrate({ snowtale: OLD_SCHEMA });
  assert.equal(res.ok && res.changed, true);
  assert.deepEqual(readDoc(root).settings.snowtale, OLD_SCHEMA.defaults);

  const root2 = makeRoot(t, "snowfx41-down2-");
  const store2 = createThemeStore({ root: root2, contract, python: pythonExe() });
  const custom = Object.assign({}, JSON.parse(JSON.stringify(NEW_SCHEMA.defaults)),
    { weatherScene: "legacy", buddyAutonomy: "legacy", snowDetail: "natural" });
  writeDoc(root2, docWith({ snowtale: custom }, 7));
  const before = storedBytes(root2);
  const got2 = store2.get({ snowtale: OLD_SCHEMA });
  assert.equal(got2.ok, true);
  assert.deepEqual(got2.incompatible, ["snowtale"], "非哨兵新键显式报告");
  assert.deepEqual(got2.doc.settings.snowtale, custom, "值原样保留（旧包挂载会显式 fault，不静默改写）");
  assert.deepEqual(storedBytes(root2), before);
  const res2 = await store2.migrate({ snowtale: OLD_SCHEMA });
  assert.equal(res2.ok, true);
  assert.equal(res2.changed, false);
  assert.deepEqual(storedBytes(root2), before, "写回也不发生");
});

test("写回失败（worker 不可用）：应答仍是补齐文档、原存盘字节不变，重试不受节流卡死", async t => {
  const root = makeRoot(t, "snowfx41-iofail-");
  const store = createThemeStore({ root, contract, python: () => ({ exe: process.platform === "win32" ? "no-such-python.exe" : "/no-such/python3", pre: [] }) });
  writeDoc(root, docWith({ snowtale: legacyStored() }));
  const before = storedBytes(root);
  const got = store.get({ snowtale: NEW_SCHEMA });
  assert.equal(got.ok && got.migrated, true, "读路径内存补齐不依赖写回");
  const res = await store.migrate({ snowtale: NEW_SCHEMA });
  assert.equal(res.ok, false, "写回失败如实报错");
  assert.deepEqual(storedBytes(root), before, "原存盘字节不变");
  const res2 = await store.migrate({ snowtale: NEW_SCHEMA });
  assert.equal(res2.ok, false, "再次尝试仍如实（io 失败不缓存成功）");
  assert.deepEqual(storedBytes(root), before);
});
