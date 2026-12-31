"use strict";
/* W4-A01（IF-v2 §H 版本化配置快照，合同和事务）独占测试。
 * 降级（目标锁 schema 比现用设置旧、migrateSettings 报 incompatible）时：先把该主题完整设置原子写入
 * assets/settings-snapshots/<themeId>/<目标锁摘要>.json（0600、≤32KiB、每主题 ≤8 份淘汰最旧），再投影进试用
 * （J02：不兼容配置不进 mount，旧实例健康）；重升到能表示的版本先从快照恢复（过目标 schema 校验才恢复，
 * X13：旧→新→修改→回退→重升无损），恢复随提交落盘成功后删快照。没有安全投影路径 → 明确 incompatible、
 * 保持当前可用版本、不清空设置。事务：中断于快照写／投影／提交任一步、重启后一致（孤儿按自愈规则回收）；
 * 提交在同一持久化边界校验 expectedRevision（并发窗口改 revision＝revision_conflict 不覆盖）、目标摘要与前后配置。
 * 附带：取消后迟到回执、离线（快照全流程零下载）、单包更新失败不影响他包（M31／J04）、
 * theme-list 带 settingsSchemas 与快照诊断。域层装载仓库根生成副本（改 src 后先 build_theme.py）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createThemeStore } = require("../src/theme-store.cjs");
const { zuThemeContract } = require("../src/theme-contract.cjs");
const { clone, createTimers, createMemFs, createTransport, createCatalogFixture, createFakeStore,
  loadThemeDomain, makeWindow, trialEvent, schemaPackage, SCHEMA_OBJ, ASSETS_ROOT, flush } = require("./helpers/theme-fixtures.cjs");

const contract = zuThemeContract();
const pythonExe = () => process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
const TOKENS = { scene: { "s-bg": "#fff" }, color: { "c-text": "#111" } };
const SNOW_PKGS = ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.0.1", "snowtale.schema@1.0.0"];
/* W4 新代合成 schema（真实三包 01-config 的新键由 A03/A05/A07 并行落地）：旧代＝夹具 5 键，新代加 weatherScene／snowDetail，
 * 迁移表哨兵（"legacy"）与 defaults（"natural"／"rich"）不同——升级擅改与否在这里可辨。 */
const SCHEMA_NEW = { schema: 1, key: "snowtale", stats: SCHEMA_OBJ.stats,
  fields: Object.assign({}, SCHEMA_OBJ.fields, {
    weatherScene: { type: "enum", values: ["legacy", "storm", "natural"] },
    snowDetail: { type: "enum", values: ["legacy", "rich"] } }),
  defaults: Object.assign({}, SCHEMA_OBJ.defaults, { weatherScene: "natural", snowDetail: "rich" }) };
const SNAP_DIR = ASSETS_ROOT + "/settings-snapshots/snowtale";
const snapPath = (digest) => SNAP_DIR + "/" + digest + ".json";
const readSnapDisk = (memfs, digest) => {
  try { return JSON.parse(memfs.readFileSync(snapPath(digest)).toString("utf8")); } catch (e) { return null; }
};
const snapCount = (memfs) => { try { return memfs.readdirSync(SNAP_DIR).filter((n) => /^[0-9a-f]{64}\.json$/.test(n)).length; } catch (e) { return 0; } };

function makeRoot(t, prefix) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  return parent;
}

/* 真实 store（tmp 根＋真 Python worker）＋域夹具（memfs 资产根）：配置持久化走真事务，资产（锁／对象／快照）在内存 fs。 */
function setup(t) {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const fx = createCatalogFixture();
  const built1 = fx.buildCatalog({ sequence: 7 });
  const built2 = fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.2", schema: "1.1.0" },
    rawText: (id) => (id === "snowtale.schema" ? schemaPackage(SCHEMA_NEW, "snowtale.schema@1.1.0") : undefined) });
  const transport = createTransport(timers);
  const root = makeRoot(t, "theme-snap-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const deps = (over = {}) => Object.assign({ themeTrust: { configured: true, trust: clone(fx.trust) }, themeStore: store, transport,
    themeExec: (wc, code, label) => { wc.isoCalls.push({ worldId: 1010, code, label }); return Promise.resolve({ ok: true, result: "null" }); } }, over);
  const mk = (over) => loadThemeDomain({ deps: deps(over), services: { fs: memfs, timers } });
  const wc = makeWindow(1);
  const waitTerminal = async (h, operationId, { budget = 2400 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await flush(4);
      const op = h.inst.api.debugOps().get(operationId);
      if (op && op.finished) return op;
    }
    throw new Error("operation did not settle: " + operationId);
  };
  const untilTrial = async (wc2, operationId, { budget = 2400 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await flush(4);
      const t2 = wc2.themeEvents.filter((e) => e.type === "trial" && e.operationId === operationId).pop();
      if (t2) return t2;
    }
    throw new Error("trial event did not arrive: " + operationId);
  };
  const prepare = (h, wc2, req) => h.request(wc2, Object.assign({ action: "theme-prepare", protocol: 1 }, req));
  const ready = (h, wc2, operationId, trial) => h.request(wc2, { action: "theme-ready", protocol: 1, operationId, token: trial.token });
  const program = (built, keys) => {
    transport.push({ body: built.bytes });
    for (const key of keys || []) {
      const asset = built.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
      transport.push({ match: (url) => url.endsWith(asset), body: built.compressed.get(key) });
    }
  };
  const doc = () => store.get().doc;   // 真实 store：读的就是盘上配置
  const rev = () => doc().revision;
  const settings = () => doc().settings.snowtale;
  return { h: null, mk, wc, fx, built1, built2, memfs, timers, transport, store, root, waitTerminal, untilTrial, prepare, ready, program, doc, rev, settings, makeWindow };
}

/* 首装 1.0.1（旧代 5 键默认落盘）→ 更新 1.0.2（新代 7 键，缺键补哨兵）→ 改 weatherScene=storm → 回滚到 1.0.1。
 * 返回每一步的观察值；此后「再应用旧版」即降级试用（migrateSettings incompatible → 快照＋投影）。 */
async function seedRoundTrip(s, { roll = true } = {}) {
  const h = s.h;
  s.program(s.built1, SNOW_PKGS);
  const first = await s.prepare(s.h, s.wc, { themeId: "snowtale", intent: "apply", expectedRevision: s.rev(), lang: "zh", tokens: TOKENS });
  assert.equal(first.ok, true, JSON.stringify(first));
  const trial1 = await s.untilTrial(s.wc, first.operationId);
  assert.equal(trial1.settings.weatherScene, undefined, "旧代试用不带新键");
  assert.equal(trial1.settings.snowDetail, undefined, "旧代试用不带新键");
  assert.equal((await s.ready(h, s.wc, first.operationId, trial1)).ok, true);
  const op1 = await s.waitTerminal(h, first.operationId);
  assert.equal(op1.error, null, "基线安装应成功");
  assert.deepEqual(Object.keys(s.settings()).sort(), Object.keys(SCHEMA_OBJ.defaults).sort(), "首装落 5 键默认（新装取 defaults）");

  /* 新清单先经 theme-check 接受落盘（更新从盘上最高序号清单取候选），再补新对象 */
  s.transport.push({ body: s.built2.bytes });
  const check = await h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok, true, JSON.stringify(check));
  assert.ok(check.latest, "check 报出可更新候选");
  for (const key of ["snowtale@1.0.2", "snowtale.schema@1.1.0"]) {
    const asset = s.built2.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
    s.transport.push({ match: (url) => url.endsWith(asset), body: s.built2.compressed.get(key) });
  }
  const downloadsBefore = s.transport.calls.length;
  const upd = await s.prepare(s.h, s.wc, { themeId: "snowtale", intent: "update", expectedRevision: s.rev(), lang: "zh", tokens: TOKENS });
  assert.equal(upd.ok, true, JSON.stringify(upd));
  const trial2 = await s.untilTrial(s.wc, upd.operationId);
  /* IF-v2 §G 核心断言：旧用户升级补的是表内哨兵，不是新用户默认 */
  assert.equal(trial2.settings.weatherScene, "legacy", "升级补哨兵 legacy（不擅改新默认 natural）");
  assert.equal(trial2.settings.snowDetail, "legacy", "升级补哨兵 legacy（不擅改新默认 rich）");
  assert.equal((await s.ready(h, s.wc, upd.operationId, trial2)).ok, true);
  const op2 = await s.waitTerminal(h, upd.operationId);
  assert.equal(op2.error, null, JSON.stringify(op2.error));
  assert.equal(s.transport.calls.length, downloadsBefore + 2, "更新只下载两个新对象（入口包＋schema），试用／提交零下载");
  assert.equal(s.settings().weatherScene, "legacy", "提交把哨兵补齐值落盘");
  assert.equal(Object.keys(s.settings()).length, 7, "落盘为新代 7 键");

  const ch = await h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: s.rev(),
    candidate: { activeThemeIds: ["snowtale"], runtime: { quality: "adaptive" },
      settings: { snowtale: Object.assign({}, s.settings(), { weatherScene: "storm" }) } } });
  assert.equal(ch.ok, true, JSON.stringify(ch));
  assert.equal(s.settings().weatherScene, "storm", "用户修改落盘");

  if (!roll) return { oldDigest: trial1.lockDigest, newDigest: trial2.lockDigest };
  /* W4-A01-02：回滚直滚同走快照＋投影——目标（旧）锁 schema 比现用设置旧 → 快照 storm、投影随锁换位同一事务落盘 */
  const rb = await h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal(s.settings().weatherScene, undefined, "回滚把投影落盘（与锁换位同一事务）");
  assert.deepEqual(s.settings(), SCHEMA_OBJ.defaults, "盘上设置＝旧代可表示投影");
  const snapAfterRoll = readSnapDisk(s.memfs, trial1.lockDigest);
  assert.ok(snapAfterRoll, "回滚写出快照");
  assert.equal(snapAfterRoll.settings.weatherScene, "storm", "完整值（含用户修改）在快照");
  assert.equal(snapCount(s.memfs), 1);
  return { oldDigest: trial1.lockDigest, newDigest: trial2.lockDigest };
}

test("X13 旧→新→修改→回退→重升无损：降级试用进投影（J02 mount 可表示、旧实例健康），重升从快照恢复用户的 storm", async t => {
  const s = setup(t);
  s.h = s.mk();
  const { oldDigest, newDigest } = await seedRoundTrip(s);
  const downloadsBefore = s.transport.calls.length;

  /* 降级＝对活动中的旧版本再点「应用」：投影与快照已由回滚落盘，试用 mount 的就是投影（J02）；
   * trialSettings 命中恢复源但完整值过不了旧 schema → 保留现值（快照留给更高版本）。 */
  const dg = await s.prepare(s.h, s.wc, { themeId: "snowtale", intent: "apply", expectedRevision: s.rev(), lang: "zh", tokens: TOKENS });
  assert.equal(dg.ok, true, JSON.stringify(dg));
  const trial3 = await s.untilTrial(s.wc, dg.operationId);
  assert.equal(Object.prototype.hasOwnProperty.call(trial3.settings, "weatherScene"), false, "J02：mount 的是投影，不兼容新键不进 mount");
  assert.equal(contract.validateSettings(SCHEMA_OBJ, trial3.settings), true, "投影过目标（旧）schema 精确校验");
  assert.equal(s.settings().weatherScene, undefined, "现用设置＝投影（旧实例健康，mount 值可表示）");
  const snap = readSnapDisk(s.memfs, oldDigest);
  assert.ok(snap, "快照已原子写入");
  assert.equal(snap.v, 1);
  assert.equal(snap.themeId, "snowtale");
  assert.equal(snap.lockDigest, oldDigest);
  assert.equal(snap.settings.weatherScene, "storm", "完整值（含用户修改）进快照");
  assert.deepEqual(snap.projected, trial3.settings, "快照记录投影（重升时识别「用户没改过」）");
  assert.equal((s.memfs.lstatSync(snapPath(oldDigest)).mode & 0o777) & ~0o600, 0, "快照文件 0600");
  assert.equal((await s.ready(s.h, s.wc, dg.operationId, trial3)).ok, true);
  const op3 = await s.waitTerminal(s.h, dg.operationId);
  assert.equal(op3.error, null, JSON.stringify(op3.error));
  assert.equal(s.settings().weatherScene, undefined, "同 digest 再提交幂等（投影已在盘上，快照保留）");
  assert.deepEqual(s.settings(), SCHEMA_OBJ.defaults, "盘上设置＝旧代可表示投影");
  assert.equal(snapCount(s.memfs), 1, "恢复源快照保留");
  assert.equal(s.transport.calls.length, downloadsBefore, "降级全程零下载（离线可完成）");

  /* 面板可见：theme-list.diagnostics 快照计数与 settingsSchemas */
  const list = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  assert.equal(list.ok, true);
  assert.equal(list.diagnostics.settingsSnapshots.count, 1, "快照计数");
  /* 降级试用命中恢复源但完整值过不了旧 schema：保留现值并记 kept/invalid（快照留给更高版本；跨 realm 按 JSON 文本比） */
  const lr = list.diagnostics.settingsSnapshots.lastRestore;
  assert.equal(JSON.stringify(lr && { themeId: lr.themeId, outcome: lr.outcome, reason: lr.reason }),
    JSON.stringify({ themeId: "snowtale", outcome: "kept", reason: "invalid" }), JSON.stringify(lr));
  assert.ok(list.settingsSchemas && list.settingsSchemas.snowtale, "已装主题的设置 schema 随列表下发");
  assert.equal(Object.keys(list.settingsSchemas.snowtale.fields).length, 5, "schema 与活动锁一代（5 键）");
  assert.equal(list.settingsSchemas["builtin.native"], undefined, "builtin 不下发");
  assert.ok(JSON.stringify(list.settingsSchemas.snowtale).length <= 65536, "每份 ≤64KiB");

  /* 重升：快照完整值过新 schema 校验 → 恢复用户的 storm，提交落盘后删快照 */
  const up = await s.prepare(s.h, s.wc, { themeId: "snowtale", intent: "update", expectedRevision: s.rev(), lang: "zh", tokens: TOKENS });
  assert.equal(up.ok, true, JSON.stringify(up));
  const trial4 = await s.untilTrial(s.wc, up.operationId);
  assert.equal(trial4.settings.weatherScene, "storm", "重升试用恢复用户修改（无损）");
  assert.equal(trial4.settings.snowDetail, "legacy", "哨兵键保持哨兵值（用户没改过）");
  assert.equal(contract.validateSettings(SCHEMA_NEW, trial4.settings), true, "恢复值过新 schema 校验");
  assert.equal((await s.ready(s.h, s.wc, up.operationId, trial4)).ok, true);
  const op4 = await s.waitTerminal(s.h, up.operationId);
  assert.equal(op4.error, null, JSON.stringify(op4.error));
  assert.equal(s.settings().weatherScene, "storm", "恢复值随提交落盘");
  assert.equal(snapCount(s.memfs), 0, "恢复成功删快照");
  const list2 = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  assert.deepEqual(list2.diagnostics.settingsSnapshots.lastRestore && list2.diagnostics.settingsSnapshots.lastRestore.themeId,
    "snowtale", "最近一次恢复结果入 diagnostics");
  assert.equal(list2.diagnostics.settingsSnapshots.lastRestore.outcome, "restored");
  assert.equal(list2.diagnostics.settingsSnapshots.count, 0);
  assert.equal(Object.keys(list2.settingsSchemas.snowtale.fields).length, 7, "settingsSchemas 跟随新活动锁");
});

test("没有安全投影路径：回滚明确拒绝（invalid_config）、当前版本不动、不清空设置、不写快照", async t => {
  /* density 上限新代放宽到 1200：存量 density=1000 只有新代能表示，旧代无哨兵 → 无安全投影（回滚面，W4-A01-02） */
  const s = setup(t);
  s.h = s.mk();
  const wideNew = { schema: 1, key: "snowtale", stats: SCHEMA_OBJ.stats,
    fields: Object.assign({}, SCHEMA_OBJ.fields, { density: { type: "number", min: 40, max: 1200 },
      weatherScene: { type: "enum", values: ["legacy", "storm", "natural"] }, snowDetail: { type: "enum", values: ["legacy", "rich"] } }),
    defaults: Object.assign({}, SCHEMA_OBJ.defaults, { weatherScene: "natural", snowDetail: "rich" }) };
  const built2w = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.2", schema: "1.1.0" },
    rawText: (id) => (id === "snowtale.schema" ? schemaPackage(wideNew, "snowtale.schema@1.1.0") : undefined) });
  s.h = s.mk();
  s.program(s.built1, SNOW_PKGS);
  const first = await s.prepare(s.h, s.wc, { themeId: "snowtale", intent: "apply", expectedRevision: s.rev(), lang: "zh", tokens: TOKENS });
  const trial1 = await s.untilTrial(s.wc, first.operationId);
  await s.ready(s.h, s.wc, first.operationId, trial1);
  await s.waitTerminal(s.h, first.operationId);
  s.transport.push({ body: built2w.bytes });
  const chk = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(chk.ok && !!chk.latest, true, JSON.stringify(chk));
  for (const key of ["snowtale@1.0.2", "snowtale.schema@1.1.0"]) {
    const asset = built2w.obj.packages.find((pk) => pk.id + "@" + pk.version === key).assetName;
    s.transport.push({ match: (url) => url.endsWith(asset), body: built2w.compressed.get(key) });
  }
  const upd = await s.prepare(s.h, s.wc, { themeId: "snowtale", intent: "update", expectedRevision: s.rev(), lang: "zh", tokens: TOKENS });
  const trial2 = await s.untilTrial(s.wc, upd.operationId);
  await s.ready(s.h, s.wc, upd.operationId, trial2);
  await s.waitTerminal(s.h, upd.operationId);
  const ch = await s.h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: s.rev(),
    candidate: { activeThemeIds: ["snowtale"], runtime: { quality: "adaptive" },
      settings: { snowtale: Object.assign({}, s.settings(), { density: 1000 }) } } });
  assert.equal(ch.ok, true, JSON.stringify(ch));
  const activeBefore = s.doc().locks.snowtale.digest;

  const rb = await s.h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.deepEqual({ ok: rb.ok, error: rb.error }, { ok: false, error: "invalid_config" }, "无安全投影 → 回滚明确拒绝");
  assert.deepEqual(rb.detail && rb.detail.keys, ["density"], "不可表示键入摘要");
  assert.equal(s.doc().locks.snowtale.digest, activeBefore, "当前版本不动");
  assert.deepEqual(s.settings().density, 1000, "设置原样保留（不清空、不覆盖）");
  assert.equal(snapCount(s.memfs), 0, "没有安全路径不写快照");
  const list = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  assert.ok(Array.isArray(list.diagnostics.incompatible) && list.diagnostics.incompatible.length === 1, "错误摘要进 diagnostics.incompatible");
  assert.equal(list.diagnostics.incompatible[0].themeId, "snowtale");
  assert.deepEqual(list.diagnostics.incompatible[0].keys, ["density"]);
  /* 重试同一回滚仍明确拒绝 */
  const rb2 = await s.h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb2.error, "invalid_config");
  assert.equal(s.doc().locks.snowtale.digest, activeBefore);
});

test("RB1 新→旧回滚投影无损＋再滚回新版本从快照恢复原值（直滚全链，不经试用）", async t => {
  const s = setup(t);
  s.h = s.mk();
  const { oldDigest } = await seedRoundTrip(s, { roll: false });
  /* 回滚（降级直滚）：快照 storm、投影随锁换位同一事务落盘 */
  const rb = await s.h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.deepEqual(s.settings(), SCHEMA_OBJ.defaults, "投影落盘（旧包重挂不再 fault）");
  assert.ok(readSnapDisk(s.memfs, oldDigest), "快照留存");
  const list = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  assert.equal(list.diagnostics.settingsSnapshots.count, 1);
  /* 再滚回新版本（重升直滚）：快照完整值过新 schema 校验 → 恢复用户的 storm，成功后删快照 */
  const rb2 = await s.h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb2.ok, true, JSON.stringify(rb2));
  assert.equal(s.settings().weatherScene, "storm", "原值无损恢复");
  assert.equal(snapCount(s.memfs), 0, "恢复成功删快照");
  const list2 = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  const lr = list2.diagnostics.settingsSnapshots.lastRestore;
  assert.equal(JSON.stringify(lr && { themeId: lr.themeId, outcome: lr.outcome, reason: lr.reason }),
    JSON.stringify({ themeId: "snowtale", outcome: "restored", reason: null }), JSON.stringify(lr));
  assert.equal(list2.diagnostics.settingsSnapshots.count, 0);
});

test("并发窗口改 revision（M31）：降级提交拿 revision_conflict、不覆盖他人修改；恢复源快照保留", async t => {
  const s = setup(t);
  s.h = s.mk();
  const { oldDigest } = await seedRoundTrip(s);
  const dg = await s.prepare(s.h, s.wc, { themeId: "snowtale", intent: "apply", expectedRevision: s.rev(), lang: "zh", tokens: TOKENS });
  const trial3 = await s.untilTrial(s.wc, dg.operationId);
  assert.ok(readSnapDisk(s.memfs, oldDigest), "快照在场（回滚写入）");
  /* 另一窗口此刻改了配置（真实 store 事务）：投影之上的 density 修改 */
  const cur = s.doc();
  void s.makeWindow(2);
  const bump = await s.store.apply({ protocol: 1, expectedRevision: cur.revision,
    candidate: { activeThemeIds: cur.activeThemeIds.slice(), runtime: clone(cur.runtime),
      settings: { snowtale: Object.assign({}, cur.settings.snowtale, { density: 700 }) } } }, { schemas: { snowtale: SCHEMA_OBJ } });
  assert.equal(bump.ok, true, JSON.stringify(bump));
  /* theme-ready 等操作终态并回快照：本操作的终态就是 revision_conflict（不带 ok:true） */
  const rdy = await s.ready(s.h, s.wc, dg.operationId, trial3);
  assert.deepEqual([rdy.ok, rdy.error], [false, "revision_conflict"], JSON.stringify(rdy));
  const op = await s.waitTerminal(s.h, dg.operationId);
  assert.equal(op.error, "revision_conflict", "提交在 expectedRevision 门上如实冲突");
  assert.deepEqual(s.settings().density, 700, "他窗修改不被覆盖");
  assert.equal(s.settings().weatherScene, undefined, "投影保持（本操作无设置可写）");
  assert.equal(snapCount(s.memfs), 1, "快照在场（他窗改动发生在试用期间，触摸还没跑）");
  /* 重启触摸：他窗把设置改到了投影之外（density 700 ≠ 快照投影 340）——快照被当孤儿清走，
   * 防止之后重升恢复时盖掉他窗修改（禁止自动撤销后续用户修改） */
  const h2 = s.mk();
  assert.equal(snapCount(s.memfs), 0, "重启后按「状态已前进」自愈");
  void h2;
});

test("取消后迟到回执：操作取消收尾、配置不动；迟到 ready 拿不到令牌；恢复源快照保留（可再升恢复）", async t => {
  const s = setup(t);
  s.h = s.mk();
  const { oldDigest } = await seedRoundTrip(s);
  const dg = await s.prepare(s.h, s.wc, { themeId: "snowtale", intent: "apply", expectedRevision: s.rev(), lang: "zh", tokens: TOKENS });
  const trial3 = await s.untilTrial(s.wc, dg.operationId);
  const cancel = await s.h.request(s.wc, { action: "theme-cancel", protocol: 1, operationId: dg.operationId });
  assert.equal(cancel.ok, true);
  const op = await s.waitTerminal(s.h, dg.operationId);
  assert.equal(op.stage, "cancelled", "取消收尾");
  assert.deepEqual(s.settings(), SCHEMA_OBJ.defaults, "取消不动配置（投影保持）");
  const late = await s.ready(s.h, s.wc, dg.operationId, trial3);
  assert.equal(late.ok, false, "迟到回执拿不到一次性令牌");
  assert.equal(snapCount(s.memfs), 1, "恢复源快照保留（取消不抹掉回滚成果）");
  const h2 = s.mk();
  assert.equal(snapCount(s.memfs), 1, "重启后仍保留（现值＝快照投影）");
  void h2; void oldDigest;
});

test("回滚中断于快照写：io_error、无半写、当前版本不动；重启后重试走通", async t => {
  const s = setup(t);
  s.h = s.mk();
  const { oldDigest } = await seedRoundTrip(s, { roll: false });
  const activeBefore = s.doc().locks.snowtale.digest;
  s.memfs.failNext("writeFileSync", { pathRe: /settings-snapshots\/snowtale\/[0-9a-f]{64}\.json\.tmp-/, code: "EACCES" });
  const rb = await s.h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.deepEqual([rb.ok, rb.error], [false, "io_error"], "快照写不出＝不能在丢备份保障的情况下回滚，如实报错");
  assert.equal(s.doc().locks.snowtale.digest, activeBefore, "当前版本不动");
  assert.deepEqual(s.settings().weatherScene, "storm", "配置原样");
  assert.equal(snapCount(s.memfs), 0, "无半写落盘");
  /* 重启后重试：同一目标锁摘要写快照，投影随事务落盘 */
  const h2 = s.mk();
  const rb2 = await h2.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb2.ok, true, JSON.stringify(rb2));
  assert.ok(readSnapDisk(s.memfs, oldDigest), "重试写出快照");
  assert.deepEqual(s.settings(), SCHEMA_OBJ.defaults, "投影落盘");
});

test("回滚中断于提交／恢复删除：配置不自相矛盾、重启自愈、重试收敛", async t => {
  const s = setup(t);
  s.h = s.mk();
  const { oldDigest } = await seedRoundTrip(s, { roll: false });
  const failing = Object.create(s.store);
  let killNext = true;
  failing.rollback = async (req, opts) => {
    if (killNext) { killNext = false; return { ok: false, error: "io_error" }; }
    return s.store.rollback(req, opts);
  };
  const h1 = s.mk({ themeStore: failing });
  s.h = h1;
  /* 中断于提交：worker 突然退出＝io_error，锁换位与投影都没落盘（单事务，无半写） */
  const rb = await s.h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.deepEqual([rb.ok, rb.error], [false, "io_error"], JSON.stringify(rb));
  assert.deepEqual(s.settings().weatherScene, "storm", "配置原样（投影未落盘）");
  assert.equal(snapCount(s.memfs), 1, "快照已写（提交前一步）＝孤儿：现用设置＝快照完整值");
  const h2 = s.mk();
  assert.equal(snapCount(s.memfs), 0, "重启后孤儿自愈");
  /* 重试：投影落盘、快照转恢复源；再滚回新版本做恢复删除中断 */
  const rb2 = await h2.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb2.ok, true, JSON.stringify(rb2));
  assert.deepEqual(s.settings(), SCHEMA_OBJ.defaults, "投影落盘");
  assert.equal(snapCount(s.memfs), 1, "快照转为恢复源保留");
  s.memfs.failNext("unlinkSync", { pathRe: /settings-snapshots\/snowtale\/[0-9a-f]{64}\.json$/, code: "EBUSY" });
  const rb3 = await h2.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb3.ok, true, JSON.stringify(rb3));
  assert.equal(s.settings().weatherScene, "storm", "恢复值已落盘");
  assert.equal(snapCount(s.memfs), 1, "删除被占用＝快照暂留（重启自愈）");
  const h3 = s.mk();
  assert.equal(snapCount(s.memfs), 0, "重启后按「现用设置＝快照完整值」回收");
  void h3; void oldDigest;
});

test("快照 ≤8 份：回滚写第 9 份前淘汰最旧；计数进 theme-list", async t => {
  const s = setup(t);
  s.h = s.mk();
  const { oldDigest } = await seedRoundTrip(s, { roll: false });
  const seeds = [];
  for (let i = 0; i < 8; i++) {
    const name = snapPath((i + 1).toString(16).padStart(2, "0").repeat(32));
    s.memfs.writeFileSync(name, JSON.stringify({ v: 1, themeId: "snowtale", lockDigest: path.basename(name, ".json"), at: 0, settings: {}, projected: {} }), { mode: 0o600 });
    s.memfs.setMtime(name, 1000 + i);
    seeds.push(name);
  }
  const rb = await s.h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal(snapCount(s.memfs), 8, "第 9 份写入前淘汰最旧");
  assert.equal(s.memfs.existsSync(seeds[0]), false, "mtime 最旧的被淘汰");
  assert.equal(s.memfs.existsSync(seeds[7]), true, "最新的保留");
  assert.ok(s.memfs.existsSync(snapPath(oldDigest)), "本次回滚的快照写入");
  const list = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
  assert.equal(list.diagnostics.settingsSnapshots.count, 8);
});

test("单包更新失败不影响他包（M31／J04）：失败主题的设置事务整体拒绝，他包字节不动", async t => {
  const root = makeRoot(t, "theme-snap-two-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const mkLock = (themeId, version, seq, digestSeed) => {
    const lock = { schema: 1, themeId, version, hostApi: 1, catalogSequence: seq, catalogDigest: digestSeed,
      packages: [{ id: "pixi", version: "8.23.0", rawSha256: "b".repeat(64), rawBytes: 1024 },
                 { id: themeId, version, rawSha256: "c".repeat(64), rawBytes: 2048 }] };
    lock.digest = contract.lockDigest(lock);
    return lock;
  };
  const frostSchema = { schema: 1, key: "frostrink", stats: { metrics: ["g"] },
    fields: { rinkIdle: { type: "enum", values: ["hockey", "fishing"] }, glow: { type: "boolean" } },
    defaults: { rinkIdle: "hockey", glow: true } };
  const l1 = mkLock("snowtale", "1.0.1", 1, "a".repeat(64));
  const f1 = mkLock("frostrink", "1.1.0", 2, "c".repeat(64));
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock: l1 })).ok, true);
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 1, themeId: "frostrink", lock: f1, settings: frostSchema.defaults })).ok, true);
  const seeded = await store.apply({ protocol: 1, expectedRevision: 2,
    candidate: { activeThemeIds: ["frostrink", "snowtale"], runtime: { quality: "eco" },
      settings: { snowtale: Object.assign({}, SCHEMA_OBJ.defaults, { density: 500 }), frostrink: { rinkIdle: "fishing", glow: false } } } },
    { schemas: { snowtale: SCHEMA_OBJ, frostrink: frostSchema } });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  const before = fs.readFileSync(root + "/theme-config.json");
  /* snowtale 携带目标 schema 不可表示的设置提交 → invalid_config；frostrink 的锁与设置逐字不动 */
  const bad = Object.assign({}, SCHEMA_NEW.defaults, { density: 500, weatherScene: "storm", snowDetail: "rich" });
  const res = await store.commit({ protocol: 1, expectedRevision: seeded.doc.revision, themeId: "snowtale", lock: mkLock("snowtale", "1.0.2", 3, "b".repeat(64)), settings: bad },
    { schemas: { snowtale: SCHEMA_OBJ, frostrink: frostSchema } });
  assert.equal(res.ok, false, "过不了目标 schema 校验的设置随提交被拒");
  assert.deepEqual(fs.readFileSync(root + "/theme-config.json"), before, "整个配置事务一个字节不动（他包不受影响）");
  /* 降级投影的合法路径照常：snowtale 带旧代可表示投影提交成功，frostrink 依旧不动 */
  const proj = contract.projectSettings(SCHEMA_OBJ, bad);
  assert.equal(proj.ok, true);
  const ok = await store.commit({ protocol: 1, expectedRevision: seeded.doc.revision, themeId: "snowtale", lock: mkLock("snowtale", "1.0.0", 3, "d".repeat(64)), settings: proj.value },
    { schemas: { snowtale: SCHEMA_OBJ, frostrink: frostSchema } });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const onDisk = JSON.parse(fs.readFileSync(root + "/theme-config.json", "utf8"));
  assert.deepEqual(onDisk.settings.snowtale, proj.value, "投影随提交落盘");
  assert.deepEqual(onDisk.settings.frostrink, { rinkIdle: "fishing", glow: false }, "他包设置逐字不动");
  assert.equal(onDisk.locks.frostrink.digest, f1.digest, "他包锁不动");
  assert.equal(contract.validate(onDisk), true);
});

test("J04：带设置的提交中断于替换前／替换后——配置无半写、revision 不回退、重试或以权威 revision 继续", async t => {
  const root = makeRoot(t, "theme-snap-j04-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const mkLock = (themeId, version, seq, digestSeed) => {
    const lock = { schema: 1, themeId, version, hostApi: 1, catalogSequence: seq, catalogDigest: digestSeed,
      packages: [{ id: "pixi", version: "8.23.0", rawSha256: "b".repeat(64), rawBytes: 1024 },
                 { id: themeId, version, rawSha256: "c".repeat(64), rawBytes: 2048 }] };
    lock.digest = contract.lockDigest(lock);
    return lock;
  };
  const crashScript = (body) => "import sys, os, runpy, pathlib\nsys.argv = sys.argv[2:]\n" + body + "\nrunpy.run_path(sys.argv[0], run_name='__main__')";
  const dieBefore = crashScript(`real = os.replace
def die(src, dst):
    pathlib.Path(dst).parent.joinpath("replace.reached").touch()
    os._exit(9)
os.replace = die`);
  const dieAfter = crashScript(`real = os.replace
def die(src, dst):
    real(src, dst)
    pathlib.Path(dst).parent.joinpath("replace.reached").touch()
    os._exit(9)
os.replace = die`);
  const l1 = mkLock("snowtale", "1.0.1", 1, "a".repeat(64));
  const l2 = mkLock("snowtale", "1.0.2", 2, "b".repeat(64));
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock: l1, settings: SCHEMA_OBJ.defaults })).ok, true);
  const file = root + "/theme-config.json";
  const before = fs.readFileSync(file);
  const crashing = createThemeStore({ root, contract, python: () => ({ exe: pythonExe(), pre: ["-B", "-c", dieBefore] }) });
  assert.equal((await crashing.commit({ protocol: 1, expectedRevision: 1, themeId: "snowtale", lock: l2, settings: SCHEMA_NEW.defaults }, { schemas: { snowtale: SCHEMA_NEW } })).error, "io_error");
  assert.deepEqual(fs.readFileSync(file), before, "替换前中断：配置一个字节没动");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).revision, 1, "revision 不回退");
  const crash2 = createThemeStore({ root, contract, python: () => ({ exe: pythonExe(), pre: ["-B", "-c", dieAfter] }) });
  assert.equal((await crash2.commit({ protocol: 1, expectedRevision: 1, themeId: "snowtale", lock: l2, settings: SCHEMA_NEW.defaults }, { schemas: { snowtale: SCHEMA_NEW } })).error, "io_error");
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(onDisk.revision, 2, "替换后中断：新配置（含设置）已整体落盘");
  assert.deepEqual(onDisk.settings.snowtale, SCHEMA_NEW.defaults, "设置与锁同一事务落盘，无半写");
  assert.equal(contract.validate(onDisk), true);
  const stale = await store.commit({ protocol: 1, expectedRevision: 1, themeId: "snowtale", lock: l2, settings: SCHEMA_NEW.defaults }, { schemas: { snowtale: SCHEMA_NEW } });
  assert.deepEqual([stale.ok, stale.error, stale.doc.revision], [false, "revision_conflict", 2], "旧 revision 重放＝冲突，回执带权威文档");
});
