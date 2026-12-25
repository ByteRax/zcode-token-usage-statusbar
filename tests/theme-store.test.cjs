"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { fork, spawn } = require("node:child_process");
const { once } = require("node:events");
const { createThemeStore } = require("../src/theme-store.cjs");
const { zuThemeContract, parseThemeJson } = require("../src/theme-contract.cjs");

const MAX_REVISION = 9007199254740990;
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
/* 规格规格 §7 形状的通用 schema 夹具（真实 37 键 schema 随主题包分发，此处只验证数据驱动校验器） */
const SNOW_SCHEMA = { schema: 1, key: "snowtale",
  fields: { scope: { type: "enum", values: ["composer", "workspace", "window"] },
            density: { type: "number", min: 40, max: 950, legacy: ["low", "medium", "high"] },
            flakeSize: { type: "number", min: 0.55, max: 1.65 },
            buddyPuppy: { type: "integer", min: 0, max: 3 },
            accumulation: { type: "boolean" } },
  defaults: { scope: "workspace", density: 340, flakeSize: 1, buddyPuppy: 1, accumulation: true },
  stats: { metrics: ["landedFlakes", "snowmenBuilt", "cleansCompleted"] } };
const SNOW_SETTINGS = { ...SNOW_SCHEMA.defaults };

test("contract exposes the v3 schema version, static catalog and default document", () => {
  assert.equal(contract.schemaVersion, 3);
  const [entry] = contract.catalog();
  const entrySrc = fs.readFileSync(path.join(__dirname, "..", "src", "theme-pack", "snowtale", "90-entry.js"), "utf8");
  const declared = (re) => { const m = re.exec(entrySrc); if (!m) throw new Error("90-entry declaration lost: " + re); return m[1]; };
  const sv = declared(/var PKG_VERSION = "([^"]+)";/);
  const pv = declared(/__raxRequire\("pixi@([^"]+)"\)/);
  const fv = declared(/__raxRequire\("fx@([^"]+)"\)/);
  const kv = declared(/__raxRequire\("snowtale\.schema@([^"]+)"\)/);
  assert.deepEqual(entry, { id: "snowtale", name: { zh: "SnowTale · 冬日物语", en: "SnowTale" },
    blurb: { zh: "输入框与工作区飘雪、积雪、雪人与铲雪车", en: "Snow, drifts, snowmen and plows on your workspace" },
    hostApi: 1, mode: "overlay", slot: null, version: sv, packages: ["pixi@" + pv, "fx@" + fv, "snowtale@" + sv, "snowtale.schema@" + kv],
    bytes: entry.bytes });
  assert.deepEqual(Object.keys(entry.bytes).sort(), ["compressed", "raw"]);
  assert.ok(Number.isSafeInteger(entry.bytes.raw) && entry.bytes.raw >= 0 && Number.isSafeInteger(entry.bytes.compressed) && entry.bytes.compressed >= 0);
  assert.equal(contract.catalog().length, 3);
  assert.equal(contract.catalog()[1].id, "frostrink");
  assert.equal(contract.catalog()[1].slot, "composer");
  assert.equal(contract.catalog()[2].id, "obsidian");
  assert.equal(contract.catalog()[2].slot, "palette");
  const mutable = contract.catalog();
  mutable[0].id = "mutated";
  assert.equal(contract.catalog()[0].id, "snowtale");
  assert.deepEqual(contract.defaults(), { schemaVersion: 3, revision: 0, activeThemeIds: [],
    locks: {}, previousLocks: {}, runtime: { quality: "adaptive" }, settings: {} });
  assert.equal(contract.validate(contract.defaults()), true);
  assert.equal(parseThemeJson, require("../src/theme-json.cjs").parseThemeJson);
});

test("结构描述的数值枚举（真实 sleighIntervalMin／sweepIntervalMin 形态）：合法整数通过，越界／字符串形态／小数拒绝", () => {
  /* 2026-12-17 真机：真实结构描述（31 字段）被 validateSchemaAsset 判否 → 主进程取不到 schema → 设置改动全被拒 */
  const schema = { schema: 1, key: "snowtale",
    fields: { sweepIntervalMin: { type: "enum", values: [1, 3, 5, 10] }, mode: { type: "enum", values: ["a", "b"] } },
    defaults: { sweepIntervalMin: 3, mode: "a" }, stats: { metrics: ["landedFlakes"] } };
  assert.equal(contract.validateSchemaAsset(schema), true, "枚举取值可为安全整数");
  assert.equal(contract.validateSettings(schema, { sweepIntervalMin: 10, mode: "b" }), true);
  assert.equal(contract.validateSettings(schema, { sweepIntervalMin: 4, mode: "a" }), false, "不在枚举内");
  assert.equal(contract.validateSettings(schema, { sweepIntervalMin: "3", mode: "a" }), false, "字符串形态的数字不是同一取值（严格相等）");
  assert.equal(contract.validateSettings(schema, { sweepIntervalMin: 3.5, mode: "a" }), false);
  const variant = (fields) => Object.assign({}, schema, { fields: Object.assign({ mode: schema.fields.mode }, fields) });
  assert.equal(contract.validateSchemaAsset(variant({ sweepIntervalMin: { type: "enum", values: [1, 3, 5, 1] } })), false, "重复取值");
  assert.equal(contract.validateSchemaAsset(variant({ sweepIntervalMin: { type: "enum", values: [] } })), false, "空枚举");
  assert.equal(contract.validateSchemaAsset(variant({ sweepIntervalMin: { type: "enum", values: [1.5, 3] } })), false, "小数不是合法取值");
  assert.equal(contract.validateSchemaAsset(variant({ sweepIntervalMin: { type: "enum", values: [1, "3"] } })), false, "整数与字符串混排拒绝（取值须清一色）");
});

test("canonicalJson sorts keys by UTF-16 code units, keeps array order and only accepts safe integers", () => {
  assert.equal(contract.canonicalJson({ b: 1, a: [2, 1] }), '{"a":[2,1],"b":1}');
  assert.equal(contract.canonicalJson({ "": null, A: true, a: false, "0": "x" }), '{"":null,"0":"x","A":true,"a":false}');
  assert.throws(() => contract.canonicalJson({ x: 1.5 }));
  assert.throws(() => contract.canonicalJson({ x: Number.MAX_SAFE_INTEGER + 1 }));
  assert.throws(() => contract.canonicalJson({ x: undefined }));
  const simple = { schema: 1, themeId: "snowtale", version: "1.0.0", hostApi: 1,
    catalogSequence: 7, catalogDigest: "a".repeat(64),
    packages: [{ id: "pixi", version: "8.23.0", rawSha256: "b".repeat(64), rawBytes: 1024 }] };
  const expected = crypto.createHash("sha256").update(
    '{"catalogDigest":"' + "a".repeat(64) + '","catalogSequence":7,"hostApi":1,' +
    '"packages":[{"id":"pixi","rawBytes":1024,"rawSha256":"' + "b".repeat(64) + '","version":"8.23.0"}],' +
    '"schema":1,"themeId":"snowtale","version":"1.0.0"}').digest("hex");
  assert.equal(contract.lockDigest(simple), expected);
  simple.digest = expected;
  assert.equal(contract.validateLock(simple), true);
  simple.digest = "f".repeat(64);
  assert.equal(contract.validateLock(simple), false, "digest must match the canonical content");
});

test("validateLock rejects malformed locks field by field", () => {
  const good = makeLock("snowtale", "1.0.0");
  assert.equal(contract.validateLock(good), true);
  const bad = mutate => {
    const lock = JSON.parse(JSON.stringify(good));
    mutate(lock);
    lock.digest = contract.lockDigest(lock) || lock.digest;
    return contract.validateLock(lock);
  };
  assert.equal(bad(l => { l.extra = 1; }), false);
  assert.equal(bad(l => { delete l.packages; }), false);
  assert.equal(bad(l => { l.schema = 2; }), false);
  assert.equal(bad(l => { l.themeId = "Builtin.Tool"; }), false);
  assert.equal(bad(l => { l.themeId = "builtin.snowtale"; }), false);
  assert.equal(bad(l => { l.version = "1.0"; }), false);
  assert.equal(bad(l => { l.version = "01.2.3"; }), false);
  assert.equal(bad(l => { l.hostApi = 2; }), false);
  assert.equal(bad(l => { l.catalogSequence = 0; }), false);
  assert.equal(bad(l => { l.catalogDigest = "A".repeat(64); }), false);
  assert.equal(bad(l => { l.packages = []; }), false);
  assert.equal(bad(l => { l.packages[0].rawSha256 = "zz"; }), false);
  assert.equal(bad(l => { l.packages[0].rawBytes = 0; }), false);
  assert.equal(bad(l => { l.packages[1].id = "pixi"; }), false, "duplicate package ids are rejected");
  assert.equal(contract.validateLock(makeLock("snowtale", "1.0.0", 1, "a".repeat(64))), true);
  const tampered = JSON.parse(JSON.stringify(good));
  tampered.digest = "e".repeat(64);
  assert.equal(contract.validateLock(tampered), false);
});

test("validate enforces the exact v3 key set, multi-theme locks and cross-field rules", () => {
  const lock = makeLock("snowtale", "1.0.0");
  const doc = { schemaVersion: 3, revision: 1, activeThemeIds: ["snowtale"], locks: { snowtale: lock }, previousLocks: {},
    runtime: { quality: "adaptive" }, settings: {} };
  assert.equal(contract.validate(doc), true);
  const bad = mutate => {
    const d = JSON.parse(JSON.stringify(doc));
    mutate(d);
    return contract.validate(d);
  };
  assert.equal(bad(d => { d.extra = 1; }), false);
  assert.equal(bad(d => { delete d.previousLocks; }), false);
  assert.equal(bad(d => { d.schemaVersion = 1; }), false);
  assert.equal(bad(d => { d.schemaVersion = 2; }), false);
  assert.equal(bad(d => { d.revision = -1; }), false);
  assert.equal(bad(d => { d.revision = 1.5; }), false);
  assert.equal(bad(d => { d.revision = MAX_REVISION + 1; }), false);
  assert.equal(bad(d => { d.activeThemeIds = ["builtin.snowtale"]; }), false);
  assert.equal(bad(d => { d.activeThemeIds = ["fixture.rain"]; }), false, "active theme must match its lock");
  assert.equal(bad(d => { d.locks = {}; }), false, "non-empty activeThemeIds requires locks");
  assert.equal(bad(d => { d.locks.snowtale.themeId = "othertool"; }), false);
  assert.equal(bad(d => { d.activeThemeIds = ["snowtale", "snowtale"]; }), false, "duplicate ids rejected");
  const native = contract.defaults();
  assert.equal(contract.validate(native), true);
  assert.equal(contract.validate({ ...native, activeThemeIds: ["snowtale"] }), false);
  assert.equal(contract.validate({ ...native, locks: { snowtale: lock } }), false);
  const swapped = { schemaVersion: 3, revision: 1, activeThemeIds: ["snowtale"], locks: { snowtale: lock },
    previousLocks: { snowtale: makeLock("snowtale", "1.0.0", 1) }, runtime: { quality: "adaptive" }, settings: {} };
  assert.equal(contract.validate(swapped), false, "locks[id] and previousLocks[id] must not share a digest");
  assert.equal(bad(d => { d.runtime = { quality: "ultra" }; }), false);
  assert.equal(bad(d => { d.runtime = { quality: "adaptive", extra: 1 }; }), false);
  assert.equal(bad(d => { d.settings = { "fixture.rain": {} }; }), false, "settings keys must come from the static catalog");
  assert.equal(bad(d => { d.settings = { snowtale: [] }; }), false);
  assert.equal(bad(d => { d.settings = { snowtale: { a: 1 } }; }), true, "values only need to be plain JSON objects here");
  assert.equal(contract.validate({ ...native, settings: { snowtale: null } }), false);
  // All three built-in themes coexist cleanly in v3
  const lObs = makeLock("obsidian", "1.0.0"), lFr = makeLock("frostrink", "1.1.5");
  const trio = { schemaVersion: 3, revision: 3, activeThemeIds: ["frostrink", "obsidian", "snowtale"],
    locks: { frostrink: lFr, obsidian: lObs, snowtale: lock }, previousLocks: {}, runtime: { quality: "adaptive" }, settings: {} };
  assert.equal(contract.validate(trio), true);
});

test("v2 to v3 lossless migration preserves lock, previous, runtime, settings and backs up original file", async t => {
  const root = makeRoot(t, "theme-store-v2-migrate-");
  const file = path.join(root, "theme-config.json");
  const l1 = makeLock("snowtale", "1.0.0", 1, "a".repeat(64));
  const l2 = makeLock("snowtale", "1.0.1", 2, "b".repeat(64));
  const v2 = { schemaVersion: 2, revision: 9, activeThemeId: "snowtale", lock: l2, previous: l1,
    runtime: { quality: "balanced" }, settings: { snowtale: SNOW_SETTINGS } };
  const raw = JSON.stringify(v2);
  fs.writeFileSync(file, raw, { mode: 0o600 });
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const got = store.get();
  assert.equal(got.ok, true);
  assert.equal(got.migrated, true);
  assert.equal(got.doc.schemaVersion, 3);
  assert.equal(got.doc.revision, 10);
  assert.deepEqual(got.doc.activeThemeIds, ["snowtale"]);
  assert.equal(got.doc.locks.snowtale.digest, l2.digest);
  assert.equal(got.doc.previousLocks.snowtale.digest, l1.digest);
  assert.deepEqual(got.doc.runtime, { quality: "balanced" });
  assert.deepEqual(got.doc.settings, { snowtale: SNOW_SETTINGS });

  const mig = await store.migrate();
  assert.equal(mig.ok, true);
  assert.equal(mig.changed, true);
  assert.equal(mig.doc.revision, 10);
  const backups = fs.readdirSync(root).filter(n => n.startsWith("theme-config.json.v2-"));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(root, backups[0]), "utf8"), raw);
  const onDisk = parseThemeJson(fs.readFileSync(file, "utf8"));
  assert.equal(onDisk.schemaVersion, 3);
  // Idempotent on second run
  assert.equal((await store.migrate()).changed, false);

  // Empty native v2 also upgrades losslessly
  const root2 = makeRoot(t, "theme-store-v2-empty-");
  fs.writeFileSync(path.join(root2, "theme-config.json"), JSON.stringify({
    schemaVersion: 2, revision: 0, activeThemeId: "builtin.native", lock: null, previous: null,
    runtime: { quality: "adaptive" }, settings: {}
  }), { mode: 0o600 });
  const s2 = createThemeStore({ root: root2, contract, python: pythonExe() });
  const g2 = s2.get();
  assert.equal(g2.ok, true);
  assert.equal(g2.doc.schemaVersion, 3);
  assert.deepEqual(g2.doc.activeThemeIds, []);
  assert.equal(g2.doc.revision, 1);
});

test("coexistence: snowtale + frostrink + obsidian enable together, disable and roll back independently", async t => {
  const root = makeRoot(t, "theme-store-trio-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const s1 = makeLock("snowtale", "1.0.0", 1, "a".repeat(64));
  const s2 = makeLock("snowtale", "1.0.1", 2, "b".repeat(64));
  const f1 = makeLock("frostrink", "1.1.5", 3, "c".repeat(64));
  const o1 = makeLock("obsidian", "1.0.0", 4, "d".repeat(64));
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock: s1 })).ok, true);
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 1, themeId: "snowtale", lock: s2 })).ok, true);
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 2, themeId: "frostrink", lock: f1 })).ok, true);
  const all = await store.commit({ protocol: 1, expectedRevision: 3, themeId: "obsidian", lock: o1 });
  assert.equal(all.ok, true);
  assert.deepEqual(all.doc.activeThemeIds, ["frostrink", "obsidian", "snowtale"]);
  assert.equal(all.doc.previousLocks.snowtale.digest, s1.digest);

  // Roll back snowtale independently without touching obsidian or frostrink
  const rb = await store.rollback({ protocol: 1, expectedRevision: 4, themeId: "snowtale" });
  assert.equal(rb.ok, true);
  assert.deepEqual(rb.doc.activeThemeIds, ["frostrink", "obsidian", "snowtale"]);
  assert.equal(rb.doc.locks.snowtale.digest, s1.digest);
  assert.equal(rb.doc.locks.obsidian.digest, o1.digest);
  assert.equal(rb.doc.locks.frostrink.digest, f1.digest);

  // Disable obsidian independently without touching snowtale or frostrink
  const dis = await store.apply({ protocol: 1, expectedRevision: 5,
    candidate: { activeThemeIds: ["frostrink", "snowtale"], runtime: { quality: "adaptive" }, settings: {} } });
  assert.equal(dis.ok, true);
  assert.deepEqual(dis.doc.activeThemeIds, ["frostrink", "snowtale"]);
  assert.equal(dis.doc.previousLocks.obsidian.digest, o1.digest);
});

test("coexistence rules: overlay + slot conflicts and displacedBy work cleanly", () => {
  assert.equal(contract.conflicts("obsidian", "snowtale"), false);
  assert.equal(contract.conflicts("obsidian", "frostrink"), false);
  assert.equal(contract.conflicts("snowtale", "frostrink"), false);
  assert.deepEqual(contract.displacedBy(["frostrink", "snowtale"], "obsidian"), []);
  assert.deepEqual(contract.displacedBy(["frostrink", "obsidian", "snowtale"], "snowtale"), []);
  // Catalog carries explicit mode/slot metadata
  const byId = Object.fromEntries(contract.catalog().map(t => [t.id, t]));
  assert.deepEqual([byId.snowtale.mode, byId.snowtale.slot], ["overlay", null]);
  assert.deepEqual([byId.frostrink.mode, byId.frostrink.slot], ["overlay", "composer"]);
  assert.deepEqual([byId.obsidian.mode, byId.obsidian.slot], ["overlay", "palette"]);
});

test("parseThemeJson enforces the byte budget argument and keeps strict grammar", () => {
  assert.deepEqual(parseThemeJson('{"a":[1,{"b":"x"}]}'), { a: [1, { b: "x" }] });
  for (const text of ['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{"__proto__":{}}', '{"n":1e999}', "{trailing:]"]) {
    assert.throws(() => parseThemeJson(text), SyntaxError);
  }
  assert.throws(() => parseThemeJson('{"a":' + "1".repeat(65540) + "}"), SyntaxError);
  assert.throws(() => parseThemeJson('{"a":1}', 6), SyntaxError);
  assert.deepEqual(parseThemeJson('{"a":1}', 7), { a: 1 });
  const big = JSON.stringify({ pad: "x".repeat(70000) });
  assert.throws(() => parseThemeJson(big), SyntaxError);
  assert.deepEqual(parseThemeJson(big, 262144), JSON.parse(big));
});

test("store defaults without writing and reads and writes v3 documents", async t => {
  const root = path.join(makeRoot(t, "theme-store-v3-"), "data");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const initial = store.get();
  assert.deepEqual(initial, { ok: true, doc: contract.defaults() });
  assert.equal(fs.existsSync(root), false);

  const lock = makeLock("snowtale", "1.0.0");
  const first = await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock });
  assert.equal(first.ok, true);
  assert.equal(first.doc.revision, 1);
  assert.deepEqual(first.doc.activeThemeIds, ["snowtale"]);
  assert.equal(first.doc.locks.snowtale.digest, lock.digest);
  assert.deepEqual(first.doc.previousLocks, {});
  assert.equal(first.changed, true);

  const file = path.join(root, "theme-config.json");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const stored = parseThemeJson(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(stored).sort(), ["activeThemeIds", "locks", "previousLocks", "revision", "runtime", "schemaVersion", "settings"]);

  const got = store.get();
  assert.equal(got.ok, true);
  assert.equal(got.doc.revision, 1);
  assert.deepEqual(got.doc.activeThemeIds, ["snowtale"]);
  const applied = await store.apply({ protocol: 1, expectedRevision: 1,
    candidate: { activeThemeIds: ["snowtale"], runtime: { quality: "eco" }, settings: {} } }, { schemas: {} });
  assert.equal(applied.ok, true);
  assert.equal(applied.doc.revision, 2);
  assert.equal(applied.doc.runtime.quality, "eco");
  assert.equal((await store.apply({ protocol: 1, expectedRevision: 2,
    candidate: { activeThemeIds: ["snowtale"], runtime: { quality: "eco" }, settings: {} } })).changed, false);
});

test("a v1 document answers unsupported_schema and stays byte-identical (no migration, no double track)", async t => {
  const root = makeRoot(t, "theme-store-v1doc-");
  const legacy = JSON.stringify({ schemaVersion: 1, revision: 6, activeThemeId: "builtin.snowtale",
    runtime: { quality: "adaptive" }, packSettings: {} });
  fs.writeFileSync(path.join(root, "theme-config.json"), legacy, { mode: 0o600 });
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const got = store.get();
  assert.deepEqual(got, { ok: false, error: "unsupported_schema", revision: null });
  assert.equal(fs.readFileSync(path.join(root, "theme-config.json"), "utf8"), legacy);
  const applied = await store.apply({ protocol: 1, expectedRevision: 6,
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" }, settings: {} } });
  assert.equal(applied.error, "unsupported_schema");
  assert.equal(fs.readFileSync(path.join(root, "theme-config.json"), "utf8"), legacy);
  assert.equal(fs.readdirSync(root).filter(name => name.includes(".corrupt-") || name.includes(".unsupported-")).length, 0);
});

test("corrupt documents answer corrupt_config, stay untouched and are backed up once", async t => {
  const root = makeRoot(t, "theme-store-corrupt-");
  const file = path.join(root, "theme-config.json");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const cases = ["{broken", '{"schemaVersion":2,"revision":0}',
    JSON.stringify({ ...contract.defaults(), runtime: { quality: false } })];
  for (const text of cases) {
    fs.writeFileSync(file, text);
    const got = store.get();
    assert.deepEqual(got, { ok: false, error: "corrupt_config", revision: null });
    assert.equal(fs.readFileSync(file, "utf8"), text);
    assert.equal(fs.readdirSync(root).filter(name => name.startsWith("theme-config.json.corrupt-") &&
      fs.readFileSync(path.join(root, name), "utf8") === text).length, 1);
  }
  const invalidUtf8 = Buffer.from([0x7b, 0xff, 0x7d]);
  fs.writeFileSync(file, invalidUtf8);
  assert.deepEqual(store.get(), { ok: false, error: "corrupt_config", revision: null });
  assert.deepEqual(fs.readFileSync(file), invalidUtf8);
  assert.equal(fs.readdirSync(root).filter(name => name.startsWith("theme-config.json.corrupt-")).length, 4);
});

test("apply only allows a subset of active themes and moves removed lock to previousLocks", async t => {
  const root = makeRoot(t, "theme-apply-switch-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const lock = makeLock("snowtale", "1.0.0");
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock })).doc.revision, 1);

  const foreign = await store.apply({ protocol: 1, expectedRevision: 1,
    candidate: { activeThemeIds: ["othertool"], runtime: { quality: "adaptive" }, settings: {} } });
  assert.equal(foreign.error, "invalid_config");
  assert.equal(store.get().doc.revision, 1);

  const back = await store.apply({ protocol: 1, expectedRevision: 1,
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" }, settings: {} } });
  assert.equal(back.ok, true);
  assert.equal(back.doc.revision, 2);
  assert.deepEqual(back.doc.activeThemeIds, []);
  assert.deepEqual(back.doc.locks, {});
  assert.equal(back.doc.previousLocks.snowtale.digest, lock.digest);

  const again = await store.apply({ protocol: 1, expectedRevision: 2,
    candidate: { activeThemeIds: [], runtime: { quality: "adaptive" }, settings: {} } });
  assert.deepEqual([again.ok, again.changed, again.doc.revision], [true, false, 2]);

  const rollback = await store.rollback({ protocol: 1, expectedRevision: 2 });
  assert.deepEqual([rollback.ok, rollback.doc.activeThemeIds, rollback.doc.locks.snowtale.digest, rollback.doc.previousLocks], [true, ["snowtale"], lock.digest, {}]);
  assert.equal(rollback.doc.revision, 3);
  assert.equal((await store.rollback({ protocol: 1, expectedRevision: 3 })).error, "no_previous");
  assert.equal(store.get().doc.revision, 3);
});

test("prunePrevious（卸载事务）：previousLocks 属于被删主题才清空并递增 revision；别的主题不改；revision 不等冲突；坏请求拒绝", async t => {
  const root = makeRoot(t, "theme-prune-previous-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const lock = makeLock("snowtale", "1.0.0");
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock, settings: SNOW_SETTINGS })).doc.revision, 1);
  assert.equal((await store.apply({ protocol: 1, expectedRevision: 1,
    candidate: { activeThemeIds: [], runtime: { quality: "eco" }, settings: { snowtale: SNOW_SETTINGS } } })).doc.revision, 2);
  assert.equal(store.get().doc.previousLocks.snowtale.digest, lock.digest);
  const before = fs.readFileSync(path.join(root, "theme-config.json"));
  const other = await store.prunePrevious({ protocol: 1, expectedRevision: 2, themeId: "frostrink" });
  assert.deepEqual([other.ok, other.changed, other.doc.previousLocks.snowtale.digest], [true, false, lock.digest]);
  assert.ok(fs.readFileSync(path.join(root, "theme-config.json")).equals(before));
  assert.equal((await store.prunePrevious({ protocol: 1, expectedRevision: 1, themeId: "snowtale" })).error, "revision_conflict");
  assert.ok(fs.readFileSync(path.join(root, "theme-config.json")).equals(before));
  assert.equal((await store.prunePrevious({ protocol: 1, expectedRevision: 2, themeId: "builtin.native" })).error, "invalid_config");
  assert.equal((await store.prunePrevious({ protocol: 1, expectedRevision: 2 })).error, "invalid_config");
  const pruned = await store.prunePrevious({ protocol: 1, expectedRevision: 2, themeId: "snowtale" });
  assert.deepEqual([pruned.ok, pruned.changed, pruned.doc.previousLocks, pruned.doc.revision, pruned.doc.activeThemeIds, pruned.doc.locks], [true, true, {}, 3, [], {}]);
  assert.deepEqual(pruned.doc.runtime, { quality: "eco" });
  assert.deepEqual(pruned.doc.settings, { snowtale: SNOW_SETTINGS });
  assert.deepEqual(store.get().doc, pruned.doc);
  assert.equal((await store.rollback({ protocol: 1, expectedRevision: 3 })).error, "no_previous");
  assert.deepEqual([(await store.prunePrevious({ protocol: 1, expectedRevision: 3, themeId: "snowtale" })).changed, store.get().doc.revision], [false, 3]);
});

test("settings are validated against the schema objects passed by the caller", async t => {
  const root = makeRoot(t, "theme-settings-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const lock = makeLock("snowtale", "1.0.0");
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock })).doc.revision, 1);
  const apply = (expectedRevision, settings, schemas) =>
    store.apply({ protocol: 1, expectedRevision, candidate: { activeThemeIds: ["snowtale"], runtime: { quality: "adaptive" }, settings } },
      schemas === undefined ? undefined : { schemas });
  const file = path.join(root, "theme-config.json");
  const snapshot = () => fs.readFileSync(file, "utf8");

  assert.equal((await apply(1, { snowtale: SNOW_SETTINGS }, { snowtale: SNOW_SCHEMA })).doc.revision, 2);
  assert.equal((await apply(2, { snowtale: { ...SNOW_SETTINGS, density: "medium" } }, { snowtale: SNOW_SCHEMA })).doc.revision, 3);
  assert.equal((await apply(3, { snowtale: { ...SNOW_SETTINGS, flakeSize: 1.64 } }, { snowtale: SNOW_SCHEMA })).doc.revision, 4);

  for (const settings of [
    { snowtale: { ...SNOW_SETTINGS, density: 39 } },
    { snowtale: { ...SNOW_SETTINGS, density: 951 } },
    { snowtale: { ...SNOW_SETTINGS, flakeSize: 2 } },
    { snowtale: { ...SNOW_SETTINGS, buddyPuppy: 1.5 } },
    { snowtale: { ...SNOW_SETTINGS, accumulation: "yes" } },
    { snowtale: { ...SNOW_SETTINGS, scope: "universe" } },
    { snowtale: { ...SNOW_SETTINGS, snowmen: true } },
    { snowtale: { ...SNOW_SETTINGS, extra: 1 } },
    { snowtale: { ...SNOW_SETTINGS, density: NaN } },
    { othertool: SNOW_SETTINGS }
  ]) {
    const before = snapshot();
    assert.equal((await apply(4, settings, { snowtale: SNOW_SCHEMA })).error, "invalid_config", JSON.stringify(settings));
    assert.equal(snapshot(), before);
  }
  assert.equal(store.get().doc.revision, 4);

  const missing = await apply(4, { snowtale: { ...SNOW_SETTINGS, density: 500 } }, {});
  assert.equal(missing.error, "invalid_config", "a changed value without its schema is rejected");
  const unchanged = await apply(4, { snowtale: { ...SNOW_SETTINGS, flakeSize: 1.64 } });
  assert.deepEqual([unchanged.ok, unchanged.changed, unchanged.doc.revision], [true, false, 4], "unchanged values need no schema");
  assert.equal((await apply(4, { snowtale: { ...SNOW_SETTINGS, density: 500 } })).error, "invalid_config");
});

test("commit is atomic when the worker fails to write and permits retry", async t => {
  const root = makeRoot(t, "theme-commit-atomic-");
  const store = createThemeStore({ root, contract });
  const lock1 = makeLock("snowtale", "1.0.0");
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock: lock1 })).doc.revision, 1);
  const file = path.join(root, "theme-config.json"), original = fs.readFileSync(file);
  const lock2 = makeLock("snowtale", "1.0.1", 2, "b".repeat(64));
  const request = { protocol: 1, expectedRevision: 1, themeId: "snowtale", lock: lock2 };
  for (const operation of ["fsync", "replace"]) {
    const script = `import sys, os, runpy, pathlib
sys.argv = sys.argv[2:]
def fail(*args):
    (pathlib.Path(sys.argv[1]) / '${operation}.reached').touch()
    raise OSError('injected ${operation}')
os.${operation} = fail
runpy.run_path(sys.argv[0], run_name='__main__')`;
    const broken = createThemeStore({ root, contract, python: () => ({ exe: pythonExe(), pre: ["-B", "-c", script] }) });
    assert.equal((await broken.commit(request)).error, "io_error");
    assert.ok(fs.existsSync(path.join(root, operation + ".reached")));
    assert.deepEqual(fs.readFileSync(file), original);
    assert.equal(store.get().doc.revision, 1);
    assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith(".theme-config-")), []);
  }
  const retried = await store.commit(request);
  assert.equal(retried.doc.revision, 2);
  assert.equal(retried.doc.locks.snowtale.digest, lock2.digest);
  assert.equal(retried.doc.previousLocks.snowtale.digest, lock1.digest);
});

test("commit detects CAS conflicts, honours revision guards and is idempotent for the active digest", async t => {
  const root = makeRoot(t, "theme-commit-cas-");
  const options = { root, contract, python: pythonExe() };
  const a = createThemeStore(options), b = createThemeStore(options);
  const lock = makeLock("snowtale", "1.0.0");
  const request = { protocol: 1, expectedRevision: 0, themeId: "snowtale", lock };
  const [first, second] = await Promise.all([a.commit(request), b.commit(request)]);
  assert.equal([first, second].filter(r => r.ok && r.doc.revision === 1).length, 1);
  assert.equal([first, second].filter(r => r.error === "revision_conflict").length, 1);
  assert.equal([first, second].find(r => r.error === "revision_conflict").doc.revision, 1, "冲突回执携带权威文档（渲染端先落账，§8.1）");

  assert.equal((await a.commit(request)).error, "revision_conflict", "stale revision never overwrites");
  const file = path.join(root, "theme-config.json");
  const before = fs.readFileSync(file);
  const idempotent = await a.commit({ protocol: 1, expectedRevision: 1, themeId: "snowtale", lock });
  assert.deepEqual([idempotent.ok, idempotent.changed, idempotent.doc.revision], [true, false, 1]);
  assert.deepEqual(fs.readFileSync(file), before, "idempotent hit must not write");

  /* 候选组装后必须再过一次 validate：过得了入口结构校验、过不了文档校验的候选不得落盘 */
  const tampered = { protocol: 1, expectedRevision: 1, themeId: "snowtale",
    lock: { ...makeLock("snowtale", "1.0.1", 2, "b".repeat(64)), digest: "e".repeat(64) } };
  assert.equal(contract.validateCommit(tampered), false);
  assert.equal((await a.commit(tampered)).error, "invalid_config");
  assert.deepEqual(fs.readFileSync(file), before);

  const mismatched = { protocol: 1, expectedRevision: 1, themeId: "snowtale", lock: makeLock("othertool", "1.0.0") };
  assert.equal(contract.validateCommit(mismatched), true, "entry validation is purely structural");
  assert.equal((await a.commit(mismatched)).error, "invalid_config", "assembled candidate is rejected by validate");
  assert.deepEqual(fs.readFileSync(file), before);

  /* 原生主题 + previous 持有同一把锁（切回默认后再应用同一内容）：提交成功，previous 清空而不是与新锁同摘要 */
  const nativeDoc = { schemaVersion: 3, revision: 7, activeThemeIds: [], locks: {},
    previousLocks: { snowtale: lock }, runtime: { quality: "adaptive" }, settings: {} };
  fs.writeFileSync(file, JSON.stringify(nativeDoc), { mode: 0o600 });
  const reapply = await a.commit({ protocol: 1, expectedRevision: 7, themeId: "snowtale", lock });
  assert.deepEqual([reapply.ok, reapply.changed, reapply.doc.activeThemeIds, reapply.doc.previousLocks, reapply.doc.revision],
    [true, true, ["snowtale"], {}, 8]);
  assert.equal(contract.validate(reapply.doc), true);
  assert.equal((await a.rollback({ protocol: 1, expectedRevision: 8 })).error, "no_previous");
});

test("reset confirms, backs the old file up as unsupported-<sha256> and keeps the revision monotonic", async t => {
  const root = makeRoot(t, "theme-reset-");
  const file = path.join(root, "theme-config.json");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");

  const seeded = { ...contract.defaults(), revision: 5, settings: { snowtale: SNOW_SETTINGS } };
  fs.writeFileSync(file, JSON.stringify(seeded), { mode: 0o600 });
  const reset = await store.reset({ confirmed: true });
  assert.deepEqual([reset.ok, reset.doc.revision, reset.doc.activeThemeIds, reset.doc.locks, reset.doc.previousLocks, reset.doc.settings],
    [true, 6, [], {}, {}, {}]);
  const oldBackup = path.join(root, "theme-config.json.unsupported-" + digest(Buffer.from(JSON.stringify(seeded))));
  assert.equal(fs.readFileSync(oldBackup, "utf8"), JSON.stringify(seeded));
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  for (const request of [{}, { confirmed: false }, { confirmed: "yes" }, { confirmed: true, extra: 1 }, null, "x"]) {
    const before = fs.readFileSync(file);
    assert.equal((await store.reset(request)).error, "invalid_request");
    assert.deepEqual(fs.readFileSync(file), before);
  }

  const legacy = JSON.stringify({ schemaVersion: 1, revision: 7, activeThemeId: "builtin.snowtale",
    runtime: { quality: "adaptive" }, packSettings: {} });
  fs.writeFileSync(file, legacy);
  assert.equal((await store.reset({ confirmed: true })).doc.revision, 8);
  assert.equal(fs.readFileSync(path.join(root, "theme-config.json.unsupported-" + digest(Buffer.from(legacy))), "utf8"), legacy);

  fs.writeFileSync(file, "{broken");
  assert.equal((await store.reset({ confirmed: true })).doc.revision, 1);
  assert.equal(fs.existsSync(path.join(root, "theme-config.json.unsupported-" + digest(Buffer.from("{broken")))), true);

  const oversized = Buffer.alloc(70000, 0x7b);
  fs.writeFileSync(file, oversized);
  assert.equal(store.get().error, "corrupt_config", "an oversized file is an unusable document");
  assert.equal((await store.reset({ confirmed: true })).doc.revision, 1, "the reset repair path tolerates unreadable files");
  assert.equal(store.get().doc.revision, 1);
});

test("validateSchemaAsset enforces the spec section 7 shape, legacy only on density", () => {
  assert.equal(contract.validateSchemaAsset(SNOW_SCHEMA), true);
  assert.equal(contract.validateSettings(SNOW_SCHEMA, SNOW_SCHEMA.defaults), true);
  assert.equal(contract.validateSettings(SNOW_SCHEMA, { ...SNOW_SCHEMA.defaults, density: "low" }), true);
  assert.equal(contract.validateSettings(SNOW_SCHEMA, { ...SNOW_SCHEMA.defaults, density: 39 }), false);
  assert.equal(contract.validateSettings(SNOW_SCHEMA, { ...SNOW_SCHEMA.defaults, extra: 1 }), false);
  assert.equal(contract.validateSettings(SNOW_SCHEMA, null), false);
  const bad = mutate => {
    const schema = JSON.parse(JSON.stringify(SNOW_SCHEMA));
    mutate(schema);
    return contract.validateSchemaAsset(schema);
  };
  assert.equal(bad(s => { s.extra = 1; }), false);
  assert.equal(bad(s => { s.schema = 2; }), false);
  assert.equal(bad(s => { s.key = "builtin.snowtale"; }), false);
  assert.equal(bad(s => { s.fields = {}; }), false);
  assert.equal(bad(s => { s.fields.flakeSize = { type: "number", min: 2, max: 1 }; }), false);
  assert.equal(bad(s => { s.fields.scope.values = []; }), false);
  assert.equal(bad(s => { s.fields.scope.values = ["a", "a"]; }), false);
  assert.equal(bad(s => { s.fields.accumulation = { type: "bool" }; }), false);
  assert.equal(bad(s => { s.fields.flakeSize.legacy = ["tiny"]; }), false, "legacy is only allowed on density");
  assert.equal(bad(s => { s.fields.density.legacy = []; }), false);
  assert.equal(bad(s => { s.defaults = { ...s.defaults, extra: 1 }; }), false);
  assert.equal(bad(s => { delete s.defaults.accumulation; }), false);
  assert.equal(bad(s => { s.defaults.density = 9999; }), false, "defaults must satisfy their own schema");
  assert.equal(bad(s => { s.stats = { metrics: [] }; }), false);
  assert.equal(bad(s => { s.stats = { metrics: ["BadName"] }; }), false);
});

test("statistics generalize metric names, reject out-of-range batches and overflow", async testContext => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-stats-gen-"));
  testContext.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let date = new Date(2026, 11, 11, 23, 59);
  const options = { root, contract, clock: () => date };
  const first = createThemeStore(options), second = createThemeStore(options);
  const batch = { source: "a".repeat(32), seq: 1, delta: { landedFlakes: 6, plowsSent: 1 } };
  const results = await Promise.all([first.stats(batch), second.stats(batch), second.stats({ ...batch, source: "b".repeat(32) })]);
  assert.equal(results.filter(result => result.changed).length, 2);
  const view = await first.stats();
  assert.equal(view.today.landedFlakes, 12);
  assert.equal(view.today.plowsSent, 2);
  date = new Date(2026, 11, 12, 0, 1);
  const midnight = await second.stats({ ...batch, seq: 2 });
  assert.equal(midnight.day, "2026-12-12");
  assert.equal(midnight.today.plowsSent, 1);
  assert.equal(midnight.total.landedFlakes, 18);
  const delayed = await second.stats({ ...batch, source: "c".repeat(32), day: "2026-12-11" });
  assert.equal(delayed.today.landedFlakes, 6);
  assert.equal(delayed.total.landedFlakes, 24);
  date = new Date(2026, 11, 10, 20);
  const rollback = await first.stats({ ...batch, seq: 3 });
  assert.equal(rollback.total.landedFlakes, 30);
  assert.equal((await first.stats({ ...batch, seq: 5 })).error, "sequence_gap");

  const invalid = [
    { ...batch, source: "invalid" },
    { ...batch, seq: 4, delta: {} },
    { ...batch, seq: 4, delta: { landedFlakes: 1, ...Object.fromEntries(Array.from({ length: 16 }, (_, i) => ["m" + i, 1])) } },
    { ...batch, seq: 4, delta: { "9lives": 1 } },
    { ...batch, seq: 4, delta: { Upper: 1 } },
    { ...batch, seq: 4, delta: { landedFlakes: -1 } },
    { ...batch, seq: 4, delta: { landedFlakes: 1.5 } },
    { ...batch, seq: 4, delta: { landedFlakes: Number.MAX_SAFE_INTEGER + 1 } },
    { ...batch, seq: 4, delta: { landedFlakes: null } },
    { ...batch, seq: 4, day: "20261212" }
  ];
  for (const delta of invalid) assert.equal((await first.stats(delta)).error, "invalid_batch", JSON.stringify(delta));

  const overflow = createThemeStore({ ...options, root: fs.mkdtempSync(path.join(os.tmpdir(), "theme-stats-ovf-")) });
  assert.equal((await overflow.stats({ source: "d".repeat(32), seq: 1, delta: { big: Number.MAX_SAFE_INTEGER } })).ok, true);
  assert.equal((await overflow.stats({ source: "d".repeat(32), seq: 2, delta: { big: 1 } })).error, "stats_overflow");
});

test("statistics admit a 129th writer without allowing evicted first batches to replay and accept legacy metric docs", async t => {
  const root = makeRoot(t, "theme-rollover-");
  const store = createThemeStore({ root, contract });
  const batch = i => ({ source: i.toString(16).padStart(32, "0"), seq: 1, delta: { flakes: 1 } });
  const file = path.join(root, "theme-stats.json");
  await store.stats(batch(0));
  const doc = JSON.parse(fs.readFileSync(file));
  for (let i = 1; i < 128; i++) doc.sources[batch(i).source] = 1;
  fs.writeFileSync(file, JSON.stringify(doc));
  const admitted = await store.stats(batch(128));
  assert.equal(admitted.ok, true);
  assert.equal(admitted.total.flakes, 2);
  assert.equal((await store.stats(batch(128))).changed, false);
  assert.equal((await store.stats(batch(0))).error, "expired_source");
  await store.stats(null, true);
  assert.equal((await store.stats(batch(0))).error, "expired_source");
  const next = { ...batch(129), generation: (await store.stats()).generation };
  assert.equal((await store.stats(next)).total.flakes, 1);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(file)).sources).length, 1);

  /* 旧三指标文档是泛化指标名的子集，无需迁移即可继续读写 */
  const legacy = { schemaVersion: 1, day: "2026-12-16",
    today: { landedFlakes: 3, snowmenBuilt: 0, cleansCompleted: 0 },
    total: { landedFlakes: 30, snowmenBuilt: 2, cleansCompleted: 1 },
    sources: { ["a".repeat(32)]: 1 } };
  fs.writeFileSync(file, JSON.stringify(legacy), { mode: 0o600 });
  const view = await store.stats();
  assert.deepEqual([view.ok, view.total.landedFlakes], [true, 30]);
});

test("stats reads and provable no-ops answer without spawning a worker (fast path)", async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "theme-stats-fast-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "data");
  fs.mkdirSync(root, { mode: 0o700 });
  // python 替身必然 spawn 失败：任何落到事务路径的调用都会得到 io_error，快路径则正常回答。
  // 时钟钉在夹具文件的 day（2026-12-16）：换日判定走真实时钟时，合并次日整例必红（每日巡检 2026-12-17）。
  const store = createThemeStore({ root, contract, clock: () => new Date(2026, 11, 16, 12),
    python: () => ({ exe: "definitely-not-a-real-python", pre: [] }) });
  const SRC_A = "a".repeat(32), SRC_B = "b".repeat(32);
  const miss = await store.stats();
  assert.equal(miss.ok, false, "无/坏 stats 文件回落事务路径");
  const doc = { schemaVersion: 1, day: "2026-12-16",
    today: { landedFlakes: 3, snowmenBuilt: 0, cleansCompleted: 0 },
    total: { landedFlakes: 30, snowmenBuilt: 2, cleansCompleted: 1 },
    sources: { [SRC_A]: 1 } };
  fs.writeFileSync(path.join(root, "theme-stats.json"), JSON.stringify(doc), { mode: 0o600 });
  const got = await store.stats();
  assert.deepEqual([got.ok, got.total.landedFlakes, got.generation], [true, 30, 0]);
  const noop = await store.stats({ source: SRC_A, seq: 1, delta: { landedFlakes: 5, snowmenBuilt: 0, cleansCompleted: 0 } });
  assert.deepEqual([noop.ok, noop.changed], [true, false], "seq<=last 的 add 是可证 no-op");
  const expired = await store.stats({ source: SRC_B, seq: 1, delta: { landedFlakes: 1, snowmenBuilt: 0, cleansCompleted: 0 }, generation: 7 });
  assert.equal(expired.error, "expired_source", "未知 source 带过期 generation 在快路径拒绝");
  const stale = JSON.parse(JSON.stringify(doc)); stale.day = "2000-01-01"; stale.sources = {};
  fs.writeFileSync(path.join(root, "theme-stats.json"), JSON.stringify(stale), { mode: 0o600 });
  const rollover = await store.stats();
  assert.equal(rollover.ok, false, "换日必须持久化：不假成功，落回事务路径");
});

test("two actual processes contend on commit and a dead lock holder is recovered", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-process-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const worker = path.join(__dirname, "helpers/theme-store-worker.cjs");
  const code = "import sys; from runtime_lock import file_lock; lock=file_lock(sys.argv[1]); lock.__enter__(); print('held',flush=True); sys.stdin.read()";
  const holder = spawn(pythonExe(), ["-B", "-c", code, path.join(root, "theme-config.lock")], { cwd: path.join(__dirname, ".."), stdio: ["pipe", "pipe", "ignore"] });
  await once(holder.stdout, "data");
  const exited = once(holder, "exit"); holder.kill("SIGKILL"); await exited;
  const a = fork(worker, [root], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const b = fork(worker, [root], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const responses = [once(a, "message"), once(b, "message")];
  a.send("commit"); b.send("commit");
  const results = (await Promise.all(responses)).map(x => x[0]);
  assert.equal(results.filter(x => x.ok && x.doc.revision === 1).length, 1);
  assert.equal(results.filter(x => x.error === "revision_conflict").length, 1);
  assert.equal(fs.existsSync(path.join(root, "theme-config.lock")), true);
});

test("configuration and lock symlinks are rejected without touching their target", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-symlink-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, "outside"), file = path.join(root, "theme-config.json");
  fs.writeFileSync(target, "untouched");
  try { fs.symlinkSync(target, file); } catch (e) { t.skip("symlinks unavailable"); return; }
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const request = { protocol: 1, expectedRevision: 0, themeId: "snowtale", lock: makeLock("snowtale", "1.0.0") };
  assert.equal(store.get().ok, false);
  assert.equal((await store.commit(request)).ok, false);
  assert.equal(fs.readFileSync(target, "utf8"), "untouched");
  fs.unlinkSync(file);
  fs.unlinkSync(path.join(root, "theme-config.lock"));
  fs.symlinkSync(target, path.join(root, "theme-config.lock"));
  assert.equal((await store.commit(request)).ok, false);
  assert.equal(fs.readFileSync(target, "utf8"), "untouched");
});

test("a symlinked store directory cannot cause a read or corrupt backup outside the store", async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "theme-root-link-test-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const outside = path.join(parent, "outside"), root = path.join(parent, "data");
  fs.mkdirSync(outside, { mode: 0o700 });
  fs.writeFileSync(path.join(outside, "theme-config.json"), "{broken");
  try { fs.symlinkSync(outside, root, "dir"); } catch (e) { t.skip("symlinks unavailable"); return; }
  const store = createThemeStore({ root, contract });
  assert.equal(store.get().error, "io_error");
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock: makeLock("snowtale", "1.0.0") })).error, "io_error");
  assert.deepEqual(fs.readdirSync(outside), ["theme-config.json"]);
  assert.equal(fs.readFileSync(path.join(outside, "theme-config.json"), "utf8"), "{broken");
});

/* docs/rules/tests.md §6：运行期拉起的子进程在 Windows 下不得闪控制台黑框。worker 由 child_process.spawn
 * 拉起，这里换掉 spawn 看真实调用参数（整串断言），并让替身走完一次完整的 worker 往返。 */
test("store spawns its Python worker with windowsHide and the transaction kind", async t => {
  const cp = require("node:child_process"), { EventEmitter } = require("node:events"), { PassThrough } = require("node:stream");
  const original = cp.spawn, calls = [];
  cp.spawn = function (exe, args, options) {
    calls.push({ exe, args, options });
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stdin = new PassThrough();
    child.stdin.on("data", () => child.stdout.write(JSON.stringify({ ok: true }) + "\n"));
    child.stdin.on("finish", () => child.emit("close", 0));
    process.nextTick(() => child.stdout.write(JSON.stringify({ data: null }) + "\n"));
    return child;
  };
  const fresh = path.join(__dirname, "..", "src", "theme-store.cjs");
  delete require.cache[require.resolve(fresh)];
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "theme-store-winhide-"));
  t.after(() => { cp.spawn = original; delete require.cache[require.resolve(fresh)]; fs.rmSync(parent, { recursive: true, force: true }); });
  const { createThemeStore: freshCreate } = require(fresh);
  const store = freshCreate({ root: path.join(parent, "data"), contract, python: () => ({ exe: "python3", pre: ["-X", "utf8"] }) });
  const result = await store.apply({ protocol: 1, expectedRevision: 0,
    candidate: { activeThemeIds: [], runtime: { quality: "eco" }, settings: {} } });
  assert.equal(result.ok, true, "the worker round trip completes through the stand-in child");
  assert.equal(result.changed, true); assert.equal(result.doc.revision, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].exe, "python3");
  assert.deepEqual(calls[0].args.slice(0, 3), ["-X", "utf8", "-B"]);
  assert.equal(calls[0].args[5], "config", "the transaction kind is passed to the worker");
  assert.equal(calls[0].options.windowsHide, true, "spawn options carry windowsHide");
  assert.deepEqual(calls[0].options.stdio, ["pipe", "pipe", "ignore"]);
});

test("P5 损坏的统计文档按空账重建：批次可重新准入并落盘为合法文档，「清空」也走得通；合法文档不重建", async t => {
  const root = makeRoot(t, "theme-stats-corrupt-");   // mkdtemp：私有（0700）根
  // 时钟钉在夹具文件的 day（2026-12-17）：缺省真实时钟时重建写的是今天、换日判定还会滚动清 today——合并次日整例必红
  // （每日巡检 2026-12-18 WDA-332；同文件快路径用例在 12-17 的巡检里已按同款钉过，钉的是它自己夹具的 2026-12-16）
  const store = createThemeStore({ root, contract, clock: () => new Date(2026, 11, 17, 12), python: pythonExe() });
  const file = path.join(root, "theme-stats.json"), source = "a".repeat(32), batch = { source, seq: 1, delta: { landedFlakes: 6 } };
  const corrupt = [
    '{"schemaVersion":1,"day":"2026-12-17","today":{"landedFlakes":"many"},"total":{},"sources":{}}',   // 形状不合规
    "\ufffd\ufffe not json"];                                                                                                          // 解析失败
  for (const text of corrupt) {
    for (const action of ["batch", "clear"]) {
      fs.writeFileSync(file, text);
      const before = fs.readFileSync(file);
      /* 旧代际的批次仍被显式拒绝（不落盘）：只有重新准入（generation 0）才在空账上重建 */
      assert.equal((await store.stats({ ...batch, generation: 3 })).error, "expired_source", text);
      assert.ok(fs.readFileSync(file).equals(before), "拒绝不改写文件");
      const reply = action === "clear" ? await store.stats(null, true) : await store.stats(batch);
      assert.equal(reply.ok, true, JSON.stringify(reply));
      const view = await store.stats();
      assert.equal(view.ok, true);
      assert.equal(view.today.landedFlakes, action === "clear" ? undefined : 6);   // 清空后今日账为空对象
      const rebuilt = { schemaVersion: 1, day: "2026-12-17" };   // 清空＝空账＋代际 1；重建后落首批＝只含这一批
      Object.assign(rebuilt, action === "clear" ? { today: {}, total: {}, sources: {}, generation: 1 } : { today: { landedFlakes: 6 }, total: { landedFlakes: 6 }, sources: { [source]: 1 } });
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), rebuilt, "重建为合法文档");
    }
  }
  /* 对照：合法文档不重建——既有累计与写手账保留 */
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, day: "2026-12-17", today: { landedFlakes: 4 }, total: { landedFlakes: 9 }, sources: { ["b".repeat(32)]: 7 } }));
  assert.equal((await store.stats(batch)).ok, true);
  const kept = await store.stats();
  assert.equal(kept.today.landedFlakes, 10);
  assert.equal(kept.total.landedFlakes, 15);
  assert.equal(kept.generation, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).sources, { ["b".repeat(32)]: 7, [source]: 1 });
});
