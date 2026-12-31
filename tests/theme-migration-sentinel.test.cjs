"use strict";
/* W4-A01（IF-v2 §G 迁移哨兵，合同和事务）独占测试。
 * migrateSettings 补缺键取 SETTINGS_MIGRATIONS[pack].add 的表内哨兵值（旧行为），不再取 s.defaults——
 * 取 defaults 会让旧用户在升级时拿到新用户默认（升级擅改）；新装首次提交才取 schema.defaults。
 * 降级剥离只认「等于表内哨兵的新键」；非哨兵值原样保留并标 incompatible（不覆盖）。
 * 准入保持：缺键必须全在 add 表里（缺旧代键＝corrupt_config）。三包 W4 新键哨兵：
 * snowtale weatherScene/buddyAutonomy/snowDetail＝"legacy"；frostrink playlistMode＝"legacy"、
 * pl00Scene..pl13Scene＝-1、plNNW＝3、plNND＝"1"；obsidian palette2/lightFx＝"legacy"、
 * lightIntensity 60／lightWidth 1.5／lightSpeed 1／lightSpread 12／lightSaturation 100。
 * 三包 01-config 的新键由 A03/A05/A07 并行落地——这里用自带新键的合成 schema 夹具验证合同逻辑。
 * 附带回归：迁移表跨代累积（4.1 的 aiWeatherEnabled／enableSubmitKick 在旧 schema 里也有）时，
 * 降级剥离只剥「目标 schema 没有的键」，不再把目标仍需要的表内键一并剥掉（33→31 键对账）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createThemeStore } = require("../src/theme-store.cjs");
const { zuThemeContract } = require("../src/theme-contract.cjs");

const contract = zuThemeContract();
const pythonExe = () => process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
const enumF = (values) => ({ type: "enum", values });
const boolF = () => ({ type: "boolean" });
const numF = (min, max) => ({ type: "number", min, max });
const intF = (min, max) => ({ type: "integer", min, max });
const STATS = { metrics: ["m1"] };

/* ---------- 合成 schema：旧代（现网）＋ W4 新代（A03/A05/A07 落地前的夹具） ---------- */
function snowtaleSchemas() {
  const old = { schema: 1, key: "snowtale", stats: STATS,
    fields: { scope: enumF(["composer", "workspace", "window"]), density: numF(40, 950),
      aiWeatherEnabled: boolF(), pointerWindEnabled: boolF() },
    defaults: { scope: "workspace", density: 340, aiWeatherEnabled: true, pointerWindEnabled: true } };
  const fields = Object.assign({}, old.fields, {
    weatherScene: enumF(["legacy", "first", "light", "heavy", "storm", "clear", "aurora", "holiday", "natural"]),
    buddyAutonomy: enumF(["legacy", "quiet", "natural", "active"]),
    snowDetail: enumF(["legacy", "rich", "simple"]) });
  const neu = { schema: 1, key: "snowtale", stats: STATS, fields,
    defaults: Object.assign({}, old.defaults, { weatherScene: "natural", buddyAutonomy: "natural", snowDetail: "rich" }) };
  return { old, neu };
}
function frostrinkSchemas() {
  const oldDefaults = { scene: "hockey", idle: "wait", fps: "high", sound: true, badge: false, glass: "on", crew: 2 };
  const oldFields = { scene: enumF(["hockey", "fishing", "kite"]), idle: enumF(["wait", "peek"]), fps: enumF(["high", "low"]),
    sound: boolF(), badge: boolF(), glass: enumF(["on", "off"]), crew: intF(0, 9) };
  const old = { schema: 1, key: "frostrink", stats: STATS, fields: oldFields, defaults: oldDefaults };
  const fields = Object.assign({}, oldFields, { playlistMode: enumF(["legacy", "order", "weighted", "shuffle"]) });
  const defaults = Object.assign({}, oldDefaults, { playlistMode: "weighted" });
  for (let i = 0; i < 14; i++) {
    const nn = (i < 10 ? "0" : "") + i;
    fields["pl" + nn + "Scene"] = intF(-1, 13);
    fields["pl" + nn + "W"] = intF(1, 5);
    fields["pl" + nn + "D"] = enumF(["0.75", "1", "1.5", "2"]);
    defaults["pl" + nn + "Scene"] = i;   // 新用户默认＝全选（旧用户哨兵＝空槽 -1）
    defaults["pl" + nn + "W"] = 3;
    defaults["pl" + nn + "D"] = "1";
  }
  const neu = { schema: 1, key: "frostrink", stats: STATS, fields, defaults };
  return { old, neu };
}
function obsidianSchemas() {
  const old = { schema: 1, key: "obsidian", stats: STATS,
    fields: { palette: enumF(["graphite", "arctic", "aurora", "sunset"]), enableSubmitKick: boolF(), rimWidth: numF(0.5, 4) },
    defaults: { palette: "graphite", enableSubmitKick: true, rimWidth: 1.5 } };
  const fields = Object.assign({}, old.fields, {
    palette2: enumF(["legacy", "obsidian21", "arctic", "aurora", "sakura", "sunset", "graphite", "cyberpunk", "paper", "forest", "midnight"]),
    lightFx: enumF(["legacy", "rainbow", "aurora", "breath", "duet", "pointer", "spark", "glass", "progress", "halo", "solid"]),
    lightIntensity: numF(0, 100), lightWidth: numF(1, 4), lightSpeed: numF(0.25, 2), lightSpread: numF(0, 24), lightSaturation: numF(0, 150) });
  const neu = { schema: 1, key: "obsidian", stats: STATS, fields,
    defaults: Object.assign({}, old.defaults, { palette2: "legacy", lightFx: "legacy", lightIntensity: 60, lightWidth: 1.5, lightSpeed: 1, lightSpread: 12, lightSaturation: 100 }) };
  return { old, neu };
}
/* 旧代存量值（非全默认，证明迁移逐键保留） */
const snowOldValue = { scope: "composer", density: 500, aiWeatherEnabled: false, pointerWindEnabled: true };
const frostOldValue = { scene: "fishing", idle: "peek", fps: "low", sound: false, badge: true, glass: "off", crew: 4 };
const obsOldValue = { palette: "arctic", enableSubmitKick: false, rimWidth: 2.5 };

test("W4 哨兵表登记完整：三包每个新键的补齐值＝表内哨兵，与 schema defaults 不同也不擅改", () => {
  const snow = snowtaleSchemas();
  const up = contract.migrateSettings(snow.neu, snowOldValue);
  assert.equal(up.ok, true, JSON.stringify(up));
  assert.equal(up.changed, true);
  assert.deepEqual(Object.keys(up.value).sort(), Object.keys(snow.neu.defaults).sort(), "补齐后恰为新代全键");
  assert.equal(up.value.weatherScene, "legacy", "旧用户＝手动天气（哨兵），不是新默认 natural");
  assert.equal(up.value.buddyAutonomy, "legacy", "旧用户＝旧自主行为（哨兵），不是新默认 natural");
  assert.equal(up.value.snowDetail, "legacy", "旧用户＝现行材质（哨兵），不是新默认 rich");
  assert.equal(up.value.density, 500, "旧值逐键保留");
  assert.equal(up.value.aiWeatherEnabled, false);
  assert.equal(contract.validateSettings(snow.neu, up.value), true);

  const frost = frostrinkSchemas();
  const fup = contract.migrateSettings(frost.neu, frostOldValue);
  assert.equal(fup.ok, true, JSON.stringify(fup));
  assert.equal(fup.value.playlistMode, "legacy", "旧用户＝scene 单选＋random");
  for (let i = 0; i < 14; i++) {
    const nn = (i < 10 ? "0" : "") + i;
    assert.equal(fup.value["pl" + nn + "Scene"], -1, "pl" + nn + "Scene 哨兵＝空槽 -1（新默认是 " + i + "）");
    assert.equal(fup.value["pl" + nn + "W"], 3, "pl" + nn + "W 哨兵＝3");
    assert.equal(fup.value["pl" + nn + "D"], "1", "pl" + nn + "D 哨兵＝\"1\"");
  }
  assert.equal(fup.value.scene, "fishing", "旧值逐键保留");
  assert.equal(contract.validateSettings(frost.neu, fup.value), true);

  const obs = obsidianSchemas();
  const oup = contract.migrateSettings(obs.neu, obsOldValue);
  assert.equal(oup.ok, true, JSON.stringify(oup));
  assert.equal(oup.value.palette2, "legacy", "旧用户继续用旧 palette");
  assert.equal(oup.value.lightFx, "legacy");
  assert.equal(oup.value.lightIntensity, 60);
  assert.equal(oup.value.lightWidth, 1.5);
  assert.equal(oup.value.lightSpeed, 1);
  assert.equal(oup.value.lightSpread, 12);
  assert.equal(oup.value.lightSaturation, 100);
  assert.equal(oup.value.enableSubmitKick, false, "旧值逐键保留（含表内老键的显式值）");
  assert.equal(oup.value.palette, "arctic");
  assert.equal(contract.validateSettings(obs.neu, oup.value), true);
});

test("新装首次提交取 schema.defaults（不走迁移）；迁移幂等", () => {
  for (const [name, gen] of [["snowtale", snowtaleSchemas()], ["frostrink", frostrinkSchemas()], ["obsidian", obsidianSchemas()]]) {
    assert.deepEqual(contract.migrateSettings(gen.neu, gen.neu.defaults), { ok: true, value: gen.neu.defaults, changed: false },
      name + " 新代全键＝新用户默认，精确通过不迁移");
    assert.deepEqual(contract.migrateSettings(gen.old, gen.old.defaults), { ok: true, value: gen.old.defaults, changed: false },
      name + " 旧代全键同样精确通过");
  }
  const snow = snowtaleSchemas();
  const once = contract.migrateSettings(snow.neu, snowOldValue);
  assert.deepEqual(contract.migrateSettings(snow.neu, once.value), { ok: true, value: once.value, changed: false }, "补齐结果幂等");
});

test("降级只剥等于表内哨兵的新键：全哨兵剥成旧代；非哨兵报 incompatible 且值不覆盖", () => {
  const snow = snowtaleSchemas();
  const sentinelValue = Object.assign({}, snow.neu.defaults, { scope: "composer", density: 620, weatherScene: "legacy", buddyAutonomy: "legacy", snowDetail: "legacy" });
  const stripped = contract.migrateSettings(snow.old, sentinelValue);
  assert.equal(stripped.ok, true);
  assert.equal(stripped.changed, true);
  assert.deepEqual(stripped.value, { scope: "composer", density: 620, aiWeatherEnabled: true, pointerWindEnabled: true }, "剥到恰好旧代键集，旧键值保留");
  assert.equal(contract.validateSettings(snow.old, stripped.value), true);
  /* 回归（W4-A01 实测出的跨代表缺陷）：aiWeatherEnabled 在迁移表里、也在目标旧 schema 里——不能被一并剥掉 */
  assert.ok("aiWeatherEnabled" in stripped.value && "pointerWindEnabled" in stripped.value, "目标 schema 仍需要的表内老键不被剥");

  const custom = Object.assign({}, sentinelValue, { weatherScene: "storm" });
  const kept = contract.migrateSettings(snow.old, custom);
  assert.deepEqual(kept, { ok: true, value: custom, changed: false, incompatible: true }, "非哨兵新键不静默改写、不剥离，显式 incompatible");

  const obs = obsidianSchemas();
  const obsSent = Object.assign({}, obs.neu.defaults, { palette2: "legacy", lightFx: "legacy" });
  const obsStrip = contract.migrateSettings(obs.old, obsSent);
  assert.equal(obsStrip.ok && obsStrip.changed, true);
  assert.deepEqual(obsStrip.value, obs.old.defaults, "obsidian 数值哨兵（60/1.5/1/12/100）全部剥净");
  const obsKept = contract.migrateSettings(obs.old, Object.assign({}, obsSent, { lightIntensity: 80 }));
  assert.equal(obsKept.incompatible, true, "60→80 的显式选择不当作默认剥掉");
});

test("frostrink 槽位哨兵降级：-1/3/\"1\" 全哨兵剥净；任一槽位非哨兵（排了节目单）报 incompatible", () => {
  const frost = frostrinkSchemas();
  const sent = Object.assign({}, frost.neu.defaults, { playlistMode: "legacy" });
  for (let i = 0; i < 14; i++) { const nn = (i < 10 ? "0" : "") + i; sent["pl" + nn + "Scene"] = -1; sent["pl" + nn + "W"] = 3; sent["pl" + nn + "D"] = "1"; }
  const stripped = contract.migrateSettings(frost.old, sent);
  assert.equal(stripped.ok && stripped.changed, true);
  assert.deepEqual(stripped.value, frost.old.defaults, "50 键剥回 7 键旧代");
  const booked = Object.assign({}, sent, { pl07Scene: 5, pl07W: 4, pl07D: "1.5" });
  const kept = contract.migrateSettings(frost.old, booked);
  assert.equal(kept.incompatible, true, "用户排好的节目单不当作默认剥掉");
  assert.equal(kept.value.pl07Scene, 5, "值原样保留");
});

test("准入保持：缺旧代键／未知键不在表内 → corrupt_config（新键缺键才补哨兵）", () => {
  const snow = snowtaleSchemas();
  const missingOld = Object.assign({}, snowOldValue);
  delete missingOld.density;
  assert.deepEqual(contract.migrateSettings(snow.neu, missingOld), { ok: false, error: "corrupt_config" }, "缺旧代键不是迁移形态");
  assert.deepEqual(contract.migrateSettings(snow.neu, Object.assign({}, snowOldValue, { mystery: 1 })), { ok: false, error: "corrupt_config" }, "表外未知键不吞");
  assert.deepEqual(contract.migrateSettings(snow.neu, "junk"), { ok: false, error: "corrupt_config" }, "非对象判损坏");
  const frost = frostrinkSchemas();
  const partial = Object.assign({}, frostOldValue);
  delete partial.playlistMode;   // 槽位键缺一半：缺键不全在表里（scene 是旧代键）
  const half = Object.assign({}, frostOldValue);
  delete half.scene;
  assert.deepEqual(contract.migrateSettings(frost.neu, half), { ok: false, error: "corrupt_config" }, "缺旧代键不补");
});

test("降级投影 projectSettings：新键剥除、不可表示枚举落哨兵、无安全路径显式拒绝", () => {
  const snow = snowtaleSchemas();
  const proj = contract.projectSettings(snow.old, Object.assign({}, snow.neu.defaults, { weatherScene: "storm", buddyAutonomy: "quiet", snowDetail: "simple", scope: "composer" }));
  assert.equal(proj.ok, true, JSON.stringify(proj));
  assert.deepEqual(proj.value, { scope: "composer", density: 340, aiWeatherEnabled: true, pointerWindEnabled: true }, "新键剥除、旧键保留");
  assert.equal(contract.validateSettings(snow.old, proj.value), true, "投影必过目标 schema 校验");
  assert.equal(contract.projectSettings(snow.old, null).ok, false);
  assert.equal(contract.projectSettings(snow.old, { junk: 1 }).ok, false, "旧代键不齐＝无安全投影");

  /* 键在新旧两代都有、但值只有新代枚举可表示：落迁移表哨兵（weatherScene 在表内，哨兵 legacy） */
  const bothOld = { schema: 1, key: "snowtale", stats: STATS,
    fields: { scope: enumF(["composer", "workspace"]), weatherScene: enumF(["legacy", "natural"]) },
    defaults: { scope: "composer", weatherScene: "legacy" } };
  const bothNew = { schema: 1, key: "snowtale", stats: STATS,
    fields: { scope: enumF(["composer", "workspace", "window"]), weatherScene: enumF(["legacy", "natural", "storm"]) },
    defaults: { scope: "workspace", weatherScene: "natural" } };
  const fallback = contract.projectSettings(bothOld, { scope: "composer", weatherScene: "storm" });
  assert.equal(fallback.ok, true, JSON.stringify(fallback));
  assert.deepEqual(fallback.value, { scope: "composer", weatherScene: "legacy" }, "storm 落哨兵 legacy（表内值）");

  const noSafe = contract.projectSettings(bothOld, { scope: "window", weatherScene: "storm" });
  assert.equal(noSafe.ok, false, "scope 不可表示且无哨兵＝没有安全投影路径");
});

/* ---------- store 层（真实 worker）：哨兵补齐落盘、降级剥离/incompatible 的持久化行为 ---------- */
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

test("store：旧存盘升级补哨兵原子写回（不再拿 defaults 擅改）；重复迁移幂等", async t => {
  const root = makeRoot(t, "w4-sentinel-up-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  writeDoc(root, docWith({ snowtale: snowOldValue }));
  const got = store.get({ snowtale: snowtaleSchemas().neu });
  assert.equal(got.ok && got.migrated, true);
  assert.equal(got.doc.settings.snowtale.weatherScene, "legacy", "读路径应答即补哨兵");
  const res = await store.migrate({ snowtale: snowtaleSchemas().neu });
  assert.equal(res.ok && res.changed, true);
  const onDisk = readDoc(root);
  assert.equal(onDisk.settings.snowtale.weatherScene, "legacy", "落盘是哨兵不是新默认 natural");
  assert.equal(onDisk.settings.snowtale.density, 500);
  const again = await store.migrate({ snowtale: snowtaleSchemas().neu });
  assert.equal(again.changed, false, "重复迁移幂等");
});

test("store：降级（W4 新键存盘值＋旧 schema）全哨兵原子剥回；非哨兵保留并报 incompatible、盘上不动", async t => {
  const snow = snowtaleSchemas();
  const root = makeRoot(t, "w4-sentinel-down-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const sentinelValue = Object.assign({}, snow.neu.defaults, { weatherScene: "legacy", buddyAutonomy: "legacy", snowDetail: "legacy" });
  writeDoc(root, docWith({ snowtale: sentinelValue }, 7));
  const got = store.get({ snowtale: snow.old });
  assert.equal(got.ok && got.migrated, true);
  assert.equal(Object.keys(got.doc.settings.snowtale).length, 4, "全哨兵降级读路径即剥");
  const res = await store.migrate({ snowtale: snow.old });
  assert.equal(res.ok && res.changed, true);
  assert.equal(Object.keys(readDoc(root).settings.snowtale).length, 4, "落盘剥回旧代");

  const root2 = makeRoot(t, "w4-sentinel-down2-");
  const store2 = createThemeStore({ root: root2, contract, python: pythonExe() });
  const custom = Object.assign({}, sentinelValue, { weatherScene: "storm" });
  writeDoc(root2, docWith({ snowtale: custom }, 7));
  const before = fs.readFileSync(configFile(root2));
  const got2 = store2.get({ snowtale: snow.old });
  assert.equal(got2.ok, true);
  assert.deepEqual(got2.incompatible, ["snowtale"], "非哨兵新键显式报告");
  assert.deepEqual(got2.doc.settings.snowtale, custom, "值原样保留（不覆盖，投影/快照在域层做）");
  assert.deepEqual(fs.readFileSync(configFile(root2)), before, "盘上字节不动");
  const res2 = await store2.migrate({ snowtale: snow.old });
  assert.equal(res2.ok && res2.changed, false, "写回也不发生");
});
