"use strict";
/* A09（R2 稳定性专项）：混装矩阵（旧/新 Core × 三包旧/新代＝16 种，06 §隔离故障注入「旧Core+新包与新Core+旧包
 * 全部16种」）与升级/回滚/重升链对账（任务 4）。
 * 旧代形状＝线上现役 snowtale 1.5.17／frostrink 1.2.2／obsidian 1.0.7（ThemeR2/release-observation.json，
 * 2027-01-01 dry-run --live 回读 stable 序号 1202）；新代形状＝源码 1.6.0／1.3.0／1.1.0（specs/theme-on-demand.md
 * §18 的哨兵键集合：snowtale +weatherScene/buddyAutonomy/snowDetail，frostrink +playlistMode/plNNScene…，
 * obsidian +palette2/lightFx/lightIntensity…）。
 * Core 代＝域能力探测面（domain-theme MIG 探测）：旧 Core＝无 migrate／migrateSettings／validateSettings
 * （热换窗口，域按 4.1 前行为保留 cur 并记日志）；新 Core＝真 contract＋真 store（完整迁移/快照链）。
 * 主进程层证据边界：这里验证 mount 载荷形状、「不兼容配置不进 mount」（J02）、「预取不等于激活」、失败后
 * 旧实例健康；渲染端会话的「无未知消息风暴／旧 SnowTale 仍收原 AI」属 05-theme-session（A05 独占），为主代理
 * 集成时的接口依赖。既有覆盖引用：升级哨兵/回滚投影/重升恢复＝theme-settings-snapshot；同版异摘要＝
 * theme-assets-catalog；低序号回放/过期＝theme-assets-catalog、theme-domain；错误跳转＝theme-assets-download；
 * 两窗口并发保存＝theme-commit-same-digest(M31)、theme-settings-snapshot(M31)。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const { createThemeStore } = require("../src/theme-store.cjs");
const { zuThemeContract } = require("../src/theme-contract.cjs");
const { clone, createTimers, createMemFs, createTransport, createCatalogFixture, loadThemeDomain, makeWindow,
  schemaPackage, SCHEMA_OBJ, ASSETS_ROOT, flush } = require("./helpers/theme-fixtures.cjs");

const contract = zuThemeContract();
const pythonExe = () => process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
const TOKENS = { scene: { "s-bg": "#fff" }, color: { "c-text": "#111" } };
const shaHex = (b) => require("node:crypto").createHash("sha256").update(b).digest("hex");

/* ---------- 本文件自带的矩阵清单构建器（真实主题 id 与 §18 哨兵键形状；不改共享夹具的目录宇宙） ---------- */
const shell = (id, ver, body) => "/* raxbox-theme-pkg " + id + "@" + ver + " */\n(function (__raxRequire, __raxExports) {\n\"use strict\";\n" + body + "\n})\n";
const PIXI_BODY = shell("pixi", "8.23.0", [
  "function Application(opts) { this.opts = opts || {}; this.name = \"Application\"; }",
  "Application.prototype.destroy = function () { this.destroyed = true; };",
  "__raxExports.Application = Application;",
  "__raxExports.Container = function Container() { this.children = []; };",
  "__raxExports.Sprite = function Sprite() { this.anchor = { x: 0, y: 0 }; };",
  "__raxExports.RendererType = { WEBGL: \"webgl\", CANVAS: \"canvas\" };",
].join("\n"));
const fxBody = (v) => shell("fx", v, [
  "var pixi = __raxRequire(\"pixi@8.23.0\");",
  "__raxExports.raxCreateThemeFxRuntime = function (opts) { return { kind: \"fx-runtime\", pixi: pixi, quality: (opts && opts.quality) || \"adaptive\" }; };",
].join("\n"));
const entryBody = (id, ver, fxv) => shell(id, ver, [
  "var pixi = __raxRequire(\"pixi@8.23.0\");",
  "var fx = __raxRequire(\"fx@" + fxv + "\");",
  "__raxExports.pkg = { hostApi: 1, id: \"" + id + "\", version: \"" + ver + "\",",
  "  meta: { capabilities: {}, channels: [\"foreground\"], settingsKey: \"" + id + "\", statsMetrics: [] },",
  "  activate: function (boot) { __raxExports.__lastBoot = boot; return { handle: function () {}, dispose: function () {} }; } };",
].join("\n"));

/* 三包两代的结构描述（§18 哨兵键；fields 恒为枚举/布尔/有界数值，defaults 必须落在 values 内） */
const S_OLD_SNOW = clone(SCHEMA_OBJ);
const S_NEW_SNOW = { schema: 1, key: "snowtale", stats: SCHEMA_OBJ.stats,
  fields: Object.assign({}, SCHEMA_OBJ.fields, {
    aiWeatherEnabled: { type: "boolean" }, pointerWindEnabled: { type: "boolean" },
    weatherScene: { type: "enum", values: ["legacy", "storm", "natural"] },
    buddyAutonomy: { type: "enum", values: ["legacy", "calm", "lively"] },
    snowDetail: { type: "enum", values: ["legacy", "rich"] } }),
  defaults: Object.assign({}, SCHEMA_OBJ.defaults, { aiWeatherEnabled: true, pointerWindEnabled: true, weatherScene: "natural", buddyAutonomy: "lively", snowDetail: "rich" }) };
const S_OLD_FROST = { schema: 1, key: "frostrink", stats: { metrics: ["goals"] },
  fields: { rinkIdle: { type: "enum", values: ["hockey", "fishing"] }, glow: { type: "boolean" } },
  defaults: { rinkIdle: "hockey", glow: true } };
const S_NEW_FROST = { schema: 1, key: "frostrink", stats: { metrics: ["goals"] },
  fields: Object.assign({}, S_OLD_FROST.fields, {
    playlistMode: { type: "enum", values: ["legacy", "single", "rotate"] },
    pl00Scene: { type: "integer", min: -1, max: 13 }, pl00W: { type: "integer", min: 0, max: 9 }, pl00D: { type: "enum", values: ["1", "2", "3"] } }),
  defaults: Object.assign({}, S_OLD_FROST.defaults, { playlistMode: "rotate", pl00Scene: 0, pl00W: 3, pl00D: "1" }) };
const S_OLD_OBS = { schema: 1, key: "obsidian", stats: { metrics: ["ripples"] },
  fields: { palette: { type: "enum", values: ["obsidian", "amber", "jade", "rose"] }, glow: { type: "boolean" } },
  defaults: { palette: "obsidian", glow: true } };
const S_NEW_OBS = { schema: 1, key: "obsidian", stats: { metrics: ["ripples"] },
  fields: Object.assign({}, S_OLD_OBS.fields, {
    enableSubmitKick: { type: "boolean" }, palette2: { type: "enum", values: ["legacy", "obsidian", "amber", "jade", "rose"] },
    lightFx: { type: "enum", values: ["legacy", "rainbow", "wave"] }, lightIntensity: { type: "integer", min: 0, max: 100 },
    lightWidth: { type: "number", min: 0.5, max: 4 }, lightSpeed: { type: "integer", min: 0, max: 9 },
    lightSpread: { type: "integer", min: 0, max: 90 }, lightSaturation: { type: "integer", min: 0, max: 200 } }),
  defaults: Object.assign({}, S_OLD_OBS.defaults, { enableSubmitKick: true, palette2: "legacy", lightFx: "legacy", lightIntensity: 60, lightWidth: 1.5, lightSpeed: 1, lightSpread: 12, lightSaturation: 100 }) };

const GEN = {
  snowtale: { old: { version: "1.5.17", fx: "1.0.1", schema: ["snowtale.schema", "1.1.1", S_OLD_SNOW] },
              new: { version: "1.6.0", fx: "1.1.0", schema: ["snowtale.schema", "1.2.0", S_NEW_SNOW] } },
  frostrink: { old: { version: "1.2.2", fx: null, schema: ["frostrink.schema", "1.0.2", S_OLD_FROST] },
               new: { version: "1.3.0", fx: null, schema: ["frostrink.schema", "1.1.0", S_NEW_FROST] } },
  obsidian: { old: { version: "1.0.7", fx: null, schema: ["obsidian.schema", "1.0.1", S_OLD_OBS] },
              new: { version: "1.1.0", fx: null, schema: ["obsidian.schema", "1.1.0", S_NEW_OBS] } },
};
const THEMES = ["snowtale", "frostrink", "obsidian"];

/* 生成一份混装清单：每包按代选择；共享包（pixi、两代 fx、两代 schema）字节跨清单一致（version_conflict 安全） */
function buildMatrixCatalog({ sequence = 7, vec, mutate } = {}) {
  const packs = [];
  const add = (id, version, deps, bodyText) => packs.push({ id, version, deps, bodyText });
  add("pixi", "8.23.0", [], PIXI_BODY);
  add("fx", "1.0.1", ["pixi@8.23.0"], fxBody("1.0.1"));
  add("fx", "1.1.0", ["pixi@8.23.0"], fxBody("1.1.0"));
  for (const tid of THEMES) for (const gen of ["old", "new"]) {
    const [, sv, spec] = GEN[tid][gen].schema;
    add(tid + ".schema", sv, [], schemaPackage(spec, tid + ".schema@" + sv));
  }
  for (const tid of THEMES) {
    const g = GEN[tid][vec[tid]];
    const deps = ["pixi@8.23.0"].concat(g.fx ? ["fx@" + g.fx] : []).concat([g.schema[0] + "@" + g.schema[1]]);
    add(tid, g.version, deps, entryBody(tid, g.version, g.fx || "1.0.1"));
  }
  const descriptors = packs.map((p) => {
    const buf = Buffer.from(p.bodyText, "utf8"), packed = zlib.brotliCompressSync(buf);
    return { id: p.id, version: p.version, hostApi: 1, deps: p.deps, format: "iife-factory", compression: "br",
      assetName: shaHex(buf) + ".br", compressedBytes: packed.length, compressedSha256: shaHex(packed),
      rawBytes: buf.length, rawSha256: shaHex(buf), __packed: packed };
  });
  const byKey = new Map(descriptors.map((p) => [p.id + "@" + p.version, p]));
  const closure = (key) => { const out = [], seen = new Set(), visit = (k) => { if (seen.has(k)) return; seen.add(k); for (const d of byKey.get(k).deps) visit(d); out.push(k); }; visit(key); return out; };
  const zhName = { snowtale: "SnowTale · 冬日物语", frostrink: "FrostRink · 冰霜待机", obsidian: "Obsidian · 黑曜棱镜" };
  const enName = { snowtale: "SnowTale", frostrink: "FrostRink", obsidian: "Obsidian" };
  const themes = THEMES.map((tid) => { const g = GEN[tid][vec[tid]], entry = tid + "@" + g.version;
    return { id: tid, version: g.version, hostApi: 1, entry, packages: closure(entry), name: { zh: zhName[tid], en: enName[tid] }, rawBytes: 0, compressedBytes: 0 }; });
  const obj = { schema: 1, channel: "stable", sequence,
    issuedAt: new Date(Date.now() - 3600e3).toISOString().replace(/\.\d{3}Z$/, "Z"),
    expiresAt: new Date(Date.now() + 30 * 86400e3).toISOString().replace(/\.\d{3}Z$/, "Z"),
    themes, packages: descriptors.map(({ __packed, ...rest }) => rest) };
  if (mutate) mutate(obj, byKey);
  const bytes = Buffer.from(JSON.stringify(obj), "utf8");
  const compressed = new Map(descriptors.map((p) => [p.id + "@" + p.version, p.__packed]));
  return { obj, bytes, compressed, byKey };
}

/* ---------- 每组合独立环境：真实 store（tmp 根）＋memfs 资产根＋Core 代门面 ---------- */
function makeRoot(t, prefix) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  return parent;
}
function setupCombo(t, { core, catalog }) {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const transport = createTransport(timers);
  const store = createThemeStore({ root: makeRoot(t, "theme-mixed-"), contract, python: pythonExe() });
  const fx = createCatalogFixture();
  /* 旧 Core＝能力探测面整体降级：无 migrate（store）＋无 migrateSettings/projectSettings/validateSettings（contract） */
  const legacyContract = Object.assign({}, contract);
  delete legacyContract.migrateSettings; delete legacyContract.projectSettings; delete legacyContract.validateSettings;
  const legacyStore = Object.assign({}, store, { migrate: undefined, get: (...a) => store.get() });   // 旧 store 不认 schemas 参数
  const themeContract = Object.assign({}, core === "old" ? legacyContract : contract, { catalog: () => catalog.themesView });
  const deps = { themeTrust: { configured: true, trust: clone(fx.trust) }, themeStore: core === "old" ? legacyStore : store,
    themeContract, transport,
    themeExec: (wc, code, label) => { wc.isoCalls.push({ worldId: 1010, code, label }); return Promise.resolve({ ok: true, result: "null" }); } };
  const h = loadThemeDomain({ deps, services: { fs: memfs, timers } });
  const wc = makeWindow(1);
  const waitTerminal = async (operationId, { budget = 2400 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await flush(4);
      const op = h.inst.api.debugOps().get(operationId);
      if (op && op.finished) return op;
    }
    throw new Error("operation did not settle: " + operationId);
  };
  const untilTrial = async (operationId, { budget = 2400 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await flush(4);
      const t2 = wc.themeEvents.filter((e) => e.type === "trial" && e.operationId === operationId).pop();
      if (t2) return t2;
    }
    throw new Error("trial event did not arrive: " + operationId);
  };
  const prepare = (req) => h.request(wc, Object.assign({ action: "theme-prepare", protocol: 1, lang: "zh", tokens: TOKENS }, req));
  const ready = (operationId, trial) => h.request(wc, { action: "theme-ready", protocol: 1, operationId, token: trial.token });
  /* 把整份清单与全部对象按字节摆上 transport */
  const programAll = (built) => {
    transport.push({ body: built.bytes });
    for (const [key, packed] of built.compressed) transport.push({ match: (url) => url.endsWith(built.byKey.get(key).assetName), body: packed });
  };
  const doc = () => store.get().doc;
  const rev = () => doc().revision;
  return { h, wc, memfs, timers, transport, store, waitTerminal, untilTrial, prepare, ready, programAll, doc, rev, core, catalog };
}

/* 安装并提交一个主题（apply 全链）；返回 trial 事件 */
async function installTheme(s, themeId, { rev } = {}) {
  const reply = await s.prepare({ themeId, intent: "apply", expectedRevision: rev === undefined ? s.rev() : rev });
  assert.equal(reply.ok, true, themeId + " " + JSON.stringify(reply));
  const trial = await s.untilTrial(reply.operationId);
  assert.equal((await s.ready(reply.operationId, trial)).ok, true, themeId + " ready");
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.error, null, themeId + " 终态 " + JSON.stringify(op.error));
  return trial;
}

/* ---------- 16 种混装矩阵 ---------- */
for (const core of ["old", "new"]) {
  for (let mask = 0; mask < 8; mask++) {
    const vec = { snowtale: mask & 4 ? "new" : "old", frostrink: mask & 2 ? "new" : "old", obsidian: mask & 1 ? "new" : "old" };
    const tag = core + " Core ｜ snowtale " + vec.snowtale + " ／ frostrink " + vec.frostrink + " ／ obsidian " + vec.obsidian;
    test("混装[" + tag + "]：受控安装、mount 设置过目标 schema 校验、预取不等于激活、旧实例健康", async (t) => {
      const built = buildMatrixCatalog({ sequence: 7, vec });
      const s = setupCombo(t, { core, catalog: { themesView: null } });
      s.catalog.themesView = catalogThemesViewOf(built);
      s.programAll(built);
      const schemaOfActive = (tid) => GEN[tid][vec[tid]].schema[2];
      /* 活动主题（snowtale）全链安装：mount 载荷的设置必须过目标代 schema 的精确校验（两代 Core 都不得把
       * 未验证形状送进 mount；旧 Core 首装 cur=null → defaults，同样新鲜合法） */
      const trial = await installTheme(s, "snowtale");
      assert.equal(trial.themeId, "snowtale");
      assert.equal(trial.lockDigest.length, 64);
      if (core === "new") assert.equal(contract.validateSettings(schemaOfActive("snowtale"), trial.settings), true, "mount 设置过目标 schema 校验");
      else assert.deepEqual(trial.settings, schemaOfActive("snowtale").defaults, "旧 Core 首装 mount＝目标 schema defaults（无迁移链，仍形状合法）");
      assert.equal(s.doc().locks.snowtale.version, GEN.snowtale[vec.snowtale].version, "活动锁＝该组合的代");
      /* 预取通道对未安装主题受控拒绝（not_installed）：下载通道不能把没装过的主题带进配置——预取不等于激活 */
      for (const tid of ["frostrink", "obsidian"]) {
        const pf = await s.prepare({ action: "theme-prefetch", themeId: tid, expectedRevision: s.rev(), protocol: 1 });
        assert.equal(pf.ok, true, tid + " prefetch 受理 " + JSON.stringify(pf));
        const op = await s.waitTerminal(pf.operationId);
        assert.equal(op.error, "not_installed", tid + " 预取受控拒绝（实测 " + JSON.stringify(op.error) + "）");
      }
      const after = s.doc();
      assert.deepEqual(after.activeThemeIds, ["snowtale"], "配置只有受控安装的主题");
      assert.equal(after.locks.frostrink, undefined, "未安装主题不进配置锁表");
      assert.equal(after.locks.obsidian, undefined, "未安装主题不进配置锁表");
      assert.equal(s.memfs.readdirSync(ASSETS_ROOT + "/locks").filter((n) => /^[0-9a-f]{64}\.json$/.test(n)).length, 1, "盘上只有安装主题的锁");
      /* 旧实例健康：列表可读、revision 与锁一致、无诊断错误 */
      const list = await s.h.request(s.wc, { action: "theme-list", protocol: 1 });
      assert.equal(list.ok, true, JSON.stringify(list.diagnostics || list.error));
      assert.equal(s.doc().revision, after.revision, "列表不动配置");
      void schemaOfActive;
    });
  }
}
/* trial 事件查找（预取不推 trial，仅为安装路径准备） */
function trialOf(s, themeId) {
  for (let i = s.wc.themeEvents.length - 1; i >= 0; i--) { const e = s.wc.themeEvents[i]; if (e.type === "trial" && e.themeId === themeId) return e; }
  return null;
}
function catalogThemesViewOf(built) {
  const zhName = { snowtale: "SnowTale · 冬日物语", frostrink: "FrostRink · 冰霜待机", obsidian: "Obsidian · 黑曜棱镜" };
  return built.obj.themes.map((th) => ({ id: th.id, name: { zh: zhName[th.id], en: th.id }, blurb: { zh: th.name.zh, en: th.name.en },
    hostApi: 1, version: th.version, packages: th.packages.slice(), bytes: { raw: 0, compressed: 0 } }));
}

test("混装[旧 Core＋新包＋新代设置]：mount 保留现值并记日志（4.1 前行为）、零配置写入、无快照链、旧实例健康", async (t) => {
  const vec = { snowtale: "new", frostrink: "new", obsidian: "old" };
  const built = buildMatrixCatalog({ sequence: 7, vec });
  const s = setupCombo(t, { core: "old", catalog: { themesView: catalogThemesViewOf(built) } });
  s.programAll(built);
  await installTheme(s, "snowtale");
  const before = s.doc();
  const wide = Object.assign({}, S_NEW_SNOW.defaults, { weatherScene: "storm" });
  /* 直接经 store 落新代设置（模拟「Core 还没换、设置已是新代」的换代重叠态） */
  assert.equal((await s.store.apply({ protocol: 1, expectedRevision: before.revision,
    candidate: { activeThemeIds: before.activeThemeIds.slice(), runtime: clone(before.runtime), settings: { snowtale: wide } } },
    { schemas: { snowtale: S_NEW_SNOW } })).ok, true);
  const seeded = s.doc();
  const again = await s.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: s.rev() });
  assert.equal(again.ok, true, JSON.stringify(again));
  const trial = await s.untilTrial(again.operationId);
  assert.deepEqual(trial.settings, wide, "旧 Core：mount 保留现值（4.1 前行为，日志记录，不静默）");
  assert.ok(s.h.logs.some((l) => String(l).indexOf("kept as-is") >= 0), "保留行为有日志（不静默）");
  await s.ready(again.operationId, trial);
  const op = await s.waitTerminal(again.operationId);
  assert.equal(op.error, null, JSON.stringify(op.error));
  assert.equal(s.doc().revision, seeded.revision, "同摘要幂等提交＋旧 Core 无设置事务：revision 不动");
  assert.deepEqual(s.doc().settings.snowtale, wide, "配置原样（无快照链的旧 Core 不改写设置）");
  assert.equal(s.memfs.existsSync(ASSETS_ROOT + "/settings-snapshots") ? s.memfs.readdirSync(ASSETS_ROOT + "/settings-snapshots").length : 0, 0, "无快照目录（旧 Core 无快照链）");
});

test("混装[新 Core＋旧包＋新代设置残留]：降级快照＋投影进 mount（J02 不兼容配置不进 mount）、提交落投影、完整值在快照", async (t) => {
  const vec = { snowtale: "old", frostrink: "old", obsidian: "old" };
  const built = buildMatrixCatalog({ sequence: 7, vec });
  const s = setupCombo(t, { core: "new", catalog: { themesView: catalogThemesViewOf(built) } });
  s.programAll(built);
  await installTheme(s, "snowtale");
  const before = s.doc();
  const wide = Object.assign({}, S_NEW_SNOW.defaults, { weatherScene: "storm", snowDetail: "rich" });
  assert.equal((await s.store.apply({ protocol: 1, expectedRevision: before.revision,
    candidate: { activeThemeIds: before.activeThemeIds.slice(), runtime: clone(before.runtime), settings: { snowtale: wide } } },
    { schemas: { snowtale: S_NEW_SNOW } })).ok, true, "经 store 落新代设置（换代重叠态：设置已前移、包还是旧代）");
  const again = await s.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: s.rev() });
  assert.equal(again.ok, true, JSON.stringify(again));
  const trial = await s.untilTrial(again.operationId);
  assert.equal(contract.validateSettings(S_OLD_SNOW, trial.settings), true, "J02：mount 的是旧代投影（新键不进 mount）");
  assert.equal(Object.prototype.hasOwnProperty.call(trial.settings, "weatherScene"), false, "不兼容新键不进 mount");
  await s.ready(again.operationId, trial);
  const op = await s.waitTerminal(again.operationId);
  assert.equal(op.error, null, JSON.stringify(op.error));
  assert.equal(contract.validateSettings(S_OLD_SNOW, s.doc().settings.snowtale), true, "提交把投影落盘（旧包重挂不 fault）");
  const snapDir = ASSETS_ROOT + "/settings-snapshots/snowtale";
  const snaps = s.memfs.readdirSync(snapDir).filter((n) => /^[0-9a-f]{64}\.json$/.test(n));
  assert.equal(snaps.length, 1, "完整值（含新代设置）在快照，不丢");
  const snap = JSON.parse(s.memfs.readFileSync(snapDir + "/" + snaps[0], "utf8"));
  assert.equal(snap.settings.weatherScene, "storm", "用户的新代值逐字保留");
});

test("混装负例：闭包不相等（entry 声明与 packages 不符）→ catalog_invalid 受控拒绝；旧实例健康、盘上无残留锁", async (t) => {
  const vec = { snowtale: "new", frostrink: "old", obsidian: "old" };
  const built = buildMatrixCatalog({ sequence: 7, vec, mutate: (obj) => {
    const th = obj.themes.find((x) => x.id === "snowtale");
    th.packages = th.packages.filter((k) => !k.startsWith("snowtale.schema@"));   // 闭包少一项＝schema 包绕过核对
  } });
  const s = setupCombo(t, { core: "new", catalog: { themesView: catalogThemesViewOf(built) } });
  s.programAll(built);
  const reply = await s.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: s.rev() });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op.error, "catalog_invalid", "受控拒绝：" + JSON.stringify(op.error));
  assert.deepEqual(s.doc().activeThemeIds, [], "旧实例健康：配置不动");
  assert.equal(s.memfs.existsSync(ASSETS_ROOT + "/locks") ? s.memfs.readdirSync(ASSETS_ROOT + "/locks").filter((n) => /^[0-9a-f]{64}\.json$/.test(n)).length : 0, 0, "无锁落盘");
});

test("升级→自动回滚退避→手动重试照走（任务4：回滚退避＋进度与错误原因对账）", async (t) => {
  const oldBuilt = buildMatrixCatalog({ sequence: 7, vec: { snowtale: "old", frostrink: "old", obsidian: "old" } });
  const newBuilt = buildMatrixCatalog({ sequence: 8, vec: { snowtale: "new", frostrink: "old", obsidian: "old" } });
  const s = setupCombo(t, { core: "new", catalog: { themesView: catalogThemesViewOf(newBuilt) } });
  s.programAll(oldBuilt);
  await installTheme(s, "snowtale");
  const oldDigest = trialOf(s, "snowtale").lockDigest;
  /* 更新前先把新清单落盘（theme-check 接受序号 8）＋补新对象 */
  s.transport.push({ body: newBuilt.bytes });
  const check = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok && !!check.latest, true, JSON.stringify(check));
  for (const key of ["snowtale@1.6.0", "snowtale.schema@1.2.0"]) {
    s.transport.push({ match: (url) => url.endsWith(newBuilt.byKey.get(key).assetName), body: newBuilt.compressed.get(key) });
  }
  const upd = await s.prepare({ themeId: "snowtale", intent: "update", expectedRevision: s.rev() });
  assert.equal(upd.ok, true, JSON.stringify(upd));
  const trial2 = await s.untilTrial(upd.operationId);
  assert.equal((await s.ready(upd.operationId, trial2)).ok, true);
  const op2 = await s.waitTerminal(upd.operationId);
  assert.equal(op2.error, null, JSON.stringify(op2.error));
  assert.equal(s.doc().locks.snowtale.version, "1.6.0", "升级落地");
  /* 回滚：换下的版本记 held */
  const rb = await s.h.request(s.wc, { action: "theme-rollback", protocol: 1, expectedRevision: s.rev(), themeId: "snowtale" });
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal(s.doc().locks.snowtale.digest, oldDigest, "回到旧版");
  /* 自动同步链（auto:true）被回滚保留拦住：原地核对收尾、不试运行（面板不当成「已是最新」） */
  const auto = await s.prepare({ themeId: "snowtale", intent: "update", expectedRevision: s.rev(), auto: true });
  assert.equal(auto.ok, true, JSON.stringify(auto));
  const autoOp = await s.waitTerminal(auto.operationId);
  assert.equal(autoOp.error, null);
  assert.deepEqual(autoOp.detail && autoOp.detail.skipped, "cooling", "自动更新对被回滚候选让路（skipped=cooling）");
  assert.equal(s.doc().locks.snowtale.digest, oldDigest, "自动链不换锁");
  /* 手动更新不受回滚保留约束：照走试运行＋提交，held 解除 */
  const manual = await s.prepare({ themeId: "snowtale", intent: "update", expectedRevision: s.rev() });
  assert.equal(manual.ok, true, JSON.stringify(manual));
  const trial3 = await s.untilTrial(manual.operationId);
  assert.equal((await s.ready(manual.operationId, trial3)).ok, true);
  const op3 = await s.waitTerminal(manual.operationId);
  assert.equal(op3.error, null, JSON.stringify(op3.error));
  assert.equal(s.doc().locks.snowtale.version, "1.6.0", "手动重试照走（明确重选）");
});

test("预取不等于激活（已装主题更新通道）：预取落新锁与对象、配置与设置逐字不动；下一次 apply 才换到预取版（先试运行把门）", async (t) => {
  const oldBuilt = buildMatrixCatalog({ sequence: 7, vec: { snowtale: "old", frostrink: "old", obsidian: "old" } });
  const newBuilt = buildMatrixCatalog({ sequence: 8, vec: { snowtale: "new", frostrink: "old", obsidian: "old" } });
  const s = setupCombo(t, { core: "new", catalog: { themesView: catalogThemesViewOf(newBuilt) } });
  s.programAll(oldBuilt);
  await installTheme(s, "snowtale");
  const before = s.doc(), beforeRev = before.revision, oldDigest = before.locks.snowtale.digest;
  /* 新清单经 theme-check 接受落盘（序号 8），再补两个新对象 */
  s.transport.push({ body: newBuilt.bytes });
  const check = await s.h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok && !!check.latest, true, JSON.stringify(check));
  for (const key of ["snowtale@1.6.0", "snowtale.schema@1.2.0"]) {
    s.transport.push({ match: (url) => url.endsWith(newBuilt.byKey.get(key).assetName), body: newBuilt.compressed.get(key) });
  }
  const pf = await s.prepare({ action: "theme-prefetch", themeId: "snowtale", expectedRevision: s.rev(), protocol: 1 });
  assert.equal(pf.ok, true, JSON.stringify(pf));
  const op = await s.waitTerminal(pf.operationId);
  assert.equal(op.error, null, JSON.stringify(op.error));
  assert.ok(op.detail && op.detail.prefetched, "预取终态 detail.prefetched");
  const after = s.doc();
  assert.equal(after.revision, beforeRev, "预取零配置写入");
  assert.equal(after.locks.snowtale.digest, oldDigest, "活动锁不变（预取不激活）");
  assert.deepEqual(after.settings.snowtale, before.settings.snowtale, "设置逐字不动");
  /* 新锁在盘（预下载候选）。活动主题的 apply 锚定活动锁（§17.1 selected＝活动锁优先，apply 只对在用版本重试）；
   * 换到预取版走「更新并应用」（update＝明确重选，先试运行把门） */
  const locksOnDisk = s.memfs.readdirSync(ASSETS_ROOT + "/locks").filter((n) => /^[0-9a-f]{64}\.json$/.test(n));
  assert.equal(locksOnDisk.length, 2, "两把锁在盘（在用＋预下载候选）");
  const next = await s.prepare({ themeId: "snowtale", intent: "update", expectedRevision: s.rev() });
  assert.equal(next.ok, true, JSON.stringify(next));
  const trial = await s.untilTrial(next.operationId);
  assert.equal(trial.themeId, "snowtale");
  await s.ready(next.operationId, trial);
  const op2 = await s.waitTerminal(next.operationId);
  assert.equal(op2.error, null, JSON.stringify(op2.error));
  assert.equal(s.doc().locks.snowtale.version, "1.6.0", "「更新并应用」才换到预取版（试运行通过）");
});

test("离线：有锁已装主题离线可应用（缓存清单核对，零网络）；未安装主题 fail closed（offline 可重试类）", async (t) => {
  const built = buildMatrixCatalog({ sequence: 7, vec: { snowtale: "new", frostrink: "new", obsidian: "new" } });
  const s = setupCombo(t, { core: "new", catalog: { themesView: catalogThemesViewOf(built) } });
  /* 只摆清单＋snowtale 闭包对象：装完即队列清空＝真离线 */
  s.transport.push({ body: built.bytes });
  for (const key of built.obj.themes.find((th) => th.id === "snowtale").packages) {
    s.transport.push({ match: (url) => url.endsWith(built.byKey.get(key).assetName), body: built.compressed.get(key) });
  }
  await installTheme(s, "snowtale");
  /* 之后 transport 不再应答（队列为空＝404）：离线态 */
  const netBefore = s.transport.calls.length;
  const offline = await s.prepare({ themeId: "snowtale", intent: "apply", expectedRevision: s.rev() });
  assert.equal(offline.ok, true, JSON.stringify(offline));
  const trial = await s.untilTrial(offline.operationId);
  assert.equal((await s.ready(offline.operationId, trial)).ok, true);
  const op = await s.waitTerminal(offline.operationId);
  assert.equal(op.error, null, "已装主题离线应用走通：" + JSON.stringify(op.error));
  assert.equal(s.transport.calls.length, netBefore, "离线零网络（缓存清单＋在盘对象）");
  /* 未安装主题（obsidian 未装）离线：not_found/offline 类可重试错误，不动配置与盘 */
  const miss = await s.prepare({ themeId: "obsidian", intent: "apply", expectedRevision: s.rev() });
  assert.equal(miss.ok, true, JSON.stringify(miss));
  const missOp = await s.waitTerminal(miss.operationId);
  assert.ok(["offline", "not_found"].indexOf(missOp.error) >= 0, "未安装离线＝网络类错误（可重试），实测 " + JSON.stringify(missOp.error));
  assert.deepEqual(s.doc().activeThemeIds, ["snowtale"], "配置不动");
});
