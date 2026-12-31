"use strict";
/* W1-A01（02 S1 / 03 §1）· W4-A01-02 重锚（IF-v2 §G／§H）：试用设置失闭的新契约。
 * migrateSettings 报 incompatible（目标锁 schema 比现用设置旧）时不再整单拒绝：先写版本化配置快照
 * （assets/settings-snapshots/<themeId>/<目标锁摘要>.json），投影过目标锁 schema 的 validateSettings 才进
 * mount——未投影的不兼容值绝不进 mount、现用实例与设置保留、完整值不静默丢（在快照与现用文档里）。
 * 存量设置损坏（表外未知键，ok:false）仍 invalid_config 失闭、不退回 cur。
 * 详情／快照状态挂 theme-list.diagnostics（incompatible／settingsSnapshots）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createTimers, createMemFs, createTransport, createCatalogFixture, createFakeStore,
  makeWindow, loadThemeDomain, trialEvent, clone, SCHEMA_OBJ, ASSETS_ROOT } = require("./helpers/theme-fixtures.cjs");

const SNOW_PKGS = ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.0.1", "snowtale.schema@1.0.0"];
const json = (v) => JSON.stringify(v);   // 回执对象生在域的 vm 域里，跨 realm 不能 deepEqual：按 JSON 文本比
const TOKENS = { scene: { "s-bg": "#fff" }, color: { "c-text": "#111" } };
/* SETTINGS_MIGRATIONS.snowtale.add 里登记的新键；值取非默认（≠表内哨兵 false）→ 降级不剥、migrateSettings 报 incompatible */
const EXTRA = { aiWeatherEnabled: true };

function setup({ migrate = true } = {}) {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const fx = createCatalogFixture();
  const built = fx.buildCatalog();
  const transport = createTransport(timers);
  const inner = createFakeStore();
  let patch = {};   // themeId → 合并进 doc.settings[themeId] 的额外键（只影响读视图：模拟「从新版本带回来的存量设置」）
  const store = {
    calls: inner.calls,
    get doc() { return inner.doc; },
    get(...args) {
      const r = inner.get(...args);
      if (r && r.ok && r.doc) for (const [tid, kv] of Object.entries(patch)) {
        if (!kv || !Object.keys(kv).length) continue;
        r.doc.settings = Object.assign({}, r.doc.settings, { [tid]: Object.assign({}, r.doc.settings[tid], kv) });
      }
      return r;
    },
  };
  for (const k of ["apply", "commit", "rollback", "reset", "stats", "prunePrevious"]) if (typeof inner[k] === "function") store[k] = inner[k].bind(inner);
  if (migrate) store.migrate = async () => ({ ok: true, changed: false });   // 只为域的 MIG 能力探测；不真正跑迁移事务
  const h = loadThemeDomain({ deps: { themeStore: store, transport, themeTrust: { configured: true, trust: clone(fx.trust) } }, services: { fs: memfs, timers } });
  const wcA = makeWindow(1);
  const waitTerminal = async (operationId, { budget = 900 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await h.flush(4);
      const op = h.inst.api.debugOps().get(operationId);
      if (op && op.finished) return op;
    }
    return null;
  };
  const untilTrial = async (wc, { budget = 900 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await h.flush(4);
      const t = trialEvent(wc);
      if (t) return t;
    }
    throw new Error("trial event did not arrive");
  };
  const programCatalog = (catalogBuilt) => transport.push({ body: catalogBuilt.bytes });
  const programObjects = (catalogBuilt, keys) => {
    for (const key of keys) {
      const asset = catalogBuilt.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
      transport.push({ match: (url) => url.endsWith(asset), body: catalogBuilt.compressed.get(key) });
    }
  };
  const prepare = (wc, req) => h.request(wc, Object.assign({ action: "theme-prepare", protocol: 1 }, req));
  return { h, wcA, fx, built, memfs, timers, transport, store, waitTerminal, untilTrial, programCatalog, programObjects, prepare, setPatch: (p) => { patch = p; } };
}

/* 完整安装 snowtale@1.0.1（settings 落 5 键默认），推 seq 8 新清单（snowtale@1.0.2）并补其对象 */
async function seedUpdate(s) {
  s.programCatalog(s.built);
  s.programObjects(s.built, SNOW_PKGS);
  const first = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  assert.equal(first.ok, true, JSON.stringify(first));
  const trial = await s.untilTrial(s.wcA);
  const ready = await s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: first.operationId, token: trial.token });
  assert.equal(ready.ok, true, JSON.stringify(ready));
  const op0 = await s.waitTerminal(first.operationId);
  assert.equal(op0 && op0.error, null, "基线安装应成功");
  const built2 = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.2" } });
  s.programCatalog(built2);
  const check = await s.h.request(s.wcA, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok, true, JSON.stringify(check));
  s.programObjects(built2, ["snowtale@1.0.2"]);
  return { built2, doc0: s.store.doc, candidate: built2.obj.packages.find((p) => p.id === "snowtale") };
}

async function runUpdateTrial(s, rev) {
  const trialsBefore = s.wcA.themeEvents.filter((e) => e.type === "trial").length;
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: rev, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const op = await s.waitTerminal(reply.operationId);
  const trials = s.wcA.themeEvents.filter((e) => e.type === "trial").length;
  return { reply, op, newTrials: trials - trialsBefore };
}

test("降级更新试用（MIG 开）：存量设置带目标 schema 不可表示的新键 → 快照＋投影进 mount（未投影值不进 mount、旧实例健康、不静默丢值）", async () => {
  const s = setup({ migrate: true });
  const { doc0 } = await seedUpdate(s);
  const oldDigest = doc0.locks.snowtale.digest;
  s.setPatch({ snowtale: EXTRA });
  /* IF-v2 §H：incompatible → 先写版本化快照，投影过目标 schema 校验才进 mount；操作按投影推进，不再整单拒绝 */
  const trialsBefore = s.wcA.themeEvents.filter((e) => e.type === "trial").length;
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: doc0.revision, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  let trial = null;
  for (let i = 0; i < 900 && !trial; i++) {
    await s.h.flush(4);
    const evts = s.wcA.themeEvents.filter((e) => e.type === "trial");
    if (evts.length > trialsBefore) trial = evts[evts.length - 1];
  }
  assert.ok(trial, "试用事件照常推出");
  assert.equal(trial.operationId, reply.operationId);
  assert.equal(json(trial.settings), json(SCHEMA_OBJ.defaults), "mount＝目标 schema 可表示的投影（恰 5 键）");
  assert.equal("aiWeatherEnabled" in trial.settings, false, "未投影的键不进 mount 载荷");
  /* 现用实例与设置保留：活动锁不变；完整值仍在现用设置里（不静默丢；投影随提交落盘由 theme-settings-snapshot 真实 store 套件钉住） */
  const got = await s.h.request(s.wcA, { action: "theme-get", protocol: 1 });
  assert.equal(got.ok, true);
  assert.equal(got.snapshot.locks.snowtale.digest, oldDigest, "活动锁不变（现用实例保留）");
  assert.equal(got.snapshot.settings.snowtale.aiWeatherEnabled, true, "完整值保留在现用设置（不丢）");
  assert.equal(got.snapshot.settings.snowtale.density, SCHEMA_OBJ.defaults.density, "原值未被动过");
  /* 版本化快照：完整值＋投影按目标锁摘要落受控目录 */
  const snap = JSON.parse(s.memfs.readFileSync(ASSETS_ROOT + "/settings-snapshots/snowtale/" + trial.lockDigest + ".json").toString("utf8"));
  assert.equal(snap.v, 1);
  assert.equal(snap.settings.aiWeatherEnabled, true, "完整值进快照");
  assert.equal("aiWeatherEnabled" in snap.projected, false, "投影不含不可表示键");
  /* 走完提交；失败不记版本健康（配置对齐不是版本问题），diagnostics：incompatible 清空、快照计数可见 */
  const ready = await s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
  assert.equal(ready.ok, true, JSON.stringify(ready));
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op && op.error, null, "按投影推进走完：" + JSON.stringify({ error: op && op.error }));
  const list = await s.h.request(s.wcA, { action: "theme-list", protocol: 1 });
  assert.equal(json(list.diagnostics.incompatible), "[]");
  assert.equal(list.diagnostics.settingsSnapshots.count, 1, "快照计数进 diagnostics");
  assert.equal(list.themes.find((t) => t.id === "snowtale").failed, undefined);
});

test("存量设置损坏（未知键不在迁移表，migrateSettings ok:false）→ 不退回 cur 进 mount，同样 invalid_config 失闭", async () => {
  const s = setup({ migrate: true });
  const { doc0 } = await seedUpdate(s);
  s.setPatch({ snowtale: { totallyUnknown: "x" } });
  const { op, newTrials } = await runUpdateTrial(s, doc0.revision);
  assert.equal(op && op.finished, true);
  assert.equal(op.error, "invalid_config", JSON.stringify({ error: op.error }));
  assert.equal(newTrials, 0);
  const got = await s.h.request(s.wcA, { action: "theme-get", protocol: 1 });
  assert.equal(got.snapshot.settings.snowtale.totallyUnknown, "x", "设置不清空、不静默改写");
  const list = await s.h.request(s.wcA, { action: "theme-list", protocol: 1 });
  assert.equal(json(list.diagnostics.incompatible.map((r) => [r.themeId, r.keys])), json([["snowtale", ["totallyUnknown"]]]));
});

test("旧 store/contract 热换窗口（MIG 关）：设置过不了目标 schema validateSettings 同样失闭，不静默退回 cur", async () => {
  const s = setup({ migrate: false });
  const { doc0 } = await seedUpdate(s);
  s.setPatch({ snowtale: EXTRA });
  const { op, newTrials } = await runUpdateTrial(s, doc0.revision);
  assert.equal(op && op.finished, true);
  assert.equal(op.error, "invalid_config", JSON.stringify({ error: op.error }));
  assert.equal(newTrials, 0);
  const list = await s.h.request(s.wcA, { action: "theme-list", protocol: 1 });
  assert.equal(json(list.diagnostics.incompatible.map((r) => r.keys)), json([["aiWeatherEnabled"]]));
});

test("设置修正后：同一候选再试用成功，mount 设置＝过目标锁 schema 校验的值，diagnostics 清空（快照按状态自愈保留）", async () => {
  const s = setup({ migrate: true });
  const { doc0 } = await seedUpdate(s);
  s.setPatch({ snowtale: EXTRA });
  /* 第一次更新试用：按投影推进（快照留存完整值） */
  const r1 = await s.prepare(s.wcA, { themeId: "snowtale", intent: "update", expectedRevision: doc0.revision, lang: "zh", tokens: TOKENS });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  const trial1 = await s.untilTrial(s.wcA);
  assert.equal(json(trial1.settings), json(SCHEMA_OBJ.defaults), "第一次 mount＝投影");
  const ready1 = await s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: r1.operationId, token: trial1.token });
  assert.equal(ready1.ok, true, JSON.stringify(ready1));
  const op1 = await s.waitTerminal(r1.operationId);
  assert.equal(op1 && op1.error, null, "第一次按投影走完");
  /* 「修正」：存量文档不再带目标 schema 无法表示的键（用户重置／新版本已并入） */
  s.setPatch({});
  const trialsBefore = s.wcA.themeEvents.filter((e) => e.type === "trial").length;
  /* 候选已随第一次提交落锁（「已是最新」不再重试）：对活动版本再点「应用」＝原地重试（apply-on-active 走试用面） */
  const reply = await s.prepare(s.wcA, { themeId: "snowtale", intent: "apply", expectedRevision: s.store.doc.revision, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  let trial = null;
  for (let i = 0; i < 900 && !trial; i++) {
    await s.h.flush(4);
    const evts = s.wcA.themeEvents.filter((e) => e.type === "trial");
    if (evts.length > trialsBefore) trial = evts[evts.length - 1];
  }
  assert.ok(trial && trial.operationId === reply.operationId, "正常推试用事件");
  assert.equal(json(trial.settings), json(SCHEMA_OBJ.defaults), "mount 设置＝目标 schema 校验通过的值（恰 5 键默认）");
  const ready = await s.h.request(s.wcA, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
  assert.equal(ready.ok, true, JSON.stringify(ready));
  const op = await s.waitTerminal(reply.operationId);
  assert.equal(op && op.error, null, "同一候选这次应走完：" + JSON.stringify({ error: op && op.error }));
  const list = await s.h.request(s.wcA, { action: "theme-list", protocol: 1 });
  assert.equal(json(list.diagnostics.incompatible), "[]", "试用成功后 incompatible 明细清空");
  /* 修正后现值＝快照投影、但完整值含已并走的旧键过不了目标 schema：保留现值并记 kept/invalid（跨 realm 按 JSON 文本比） */
  const lr = list.diagnostics.settingsSnapshots.lastRestore;
  assert.equal(JSON.stringify(lr && { themeId: lr.themeId, outcome: lr.outcome, reason: lr.reason }),
    JSON.stringify({ themeId: "snowtale", outcome: "kept", reason: "invalid" }), JSON.stringify(lr));
  assert.equal(list.diagnostics.settingsSnapshots.count, 1, "快照对更高版本仍有效：保留不删");
  assert.equal(list.themes.find((t) => t.id === "snowtale").failed, undefined);
});
