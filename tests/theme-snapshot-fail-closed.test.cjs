"use strict";
/* IF-v2 §H 快照与设置的失败关闭（每日巡检 2027-01-01 WDA-553/554）。
 * 配置文档「读不出」（store.get → ok:false；Windows 上杀软／索引器对刚换名的 theme-config.json 的瞬时共享冲突、
 * 瞬态 EBUSY/EPERM 都会落到这里）与「该主题没有设置」是两回事：
 *  - 启动自愈（activate → touchSnapshots）：文档读不出时说不清现用设置是什么 → 整目录不动，不当孤儿删；
 *    文档可读但该主题无设置键 → 照旧按「状态已前进」回收（既有语义）。
 *  - 试用（trial）：受理时可读、到 trial() 这一刻读不出 → 操作以 io_error 收尾：不把缺省值当有效设置带进提交，
 *    不清快照，不往隔离世界引导候选实例，不推 trial 事件；现用设置、活动锁、快照原样。
 * 真实 store（tmp 根＋真 Python worker）＋域夹具（memfs 资产根）；域层装载仓库根生成副本（改 src 后先 build_theme.py）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createThemeStore } = require("../src/theme-store.cjs");
const { zuThemeContract } = require("../src/theme-contract.cjs");
const { clone, createTimers, createMemFs, createTransport, createCatalogFixture, loadThemeDomain, makeWindow,
  schemaPackage, SCHEMA_OBJ, ASSETS_ROOT, flush } = require("./helpers/theme-fixtures.cjs");

const contract = zuThemeContract();
const pythonExe = () => process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
const TOKENS = { scene: { "s-bg": "#fff" }, color: { "c-text": "#111" } };
const SNOW_PKGS = ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.0.1", "snowtale.schema@1.0.0"];
const SCHEMA_NEW = { schema: 1, key: "snowtale", stats: SCHEMA_OBJ.stats,
  fields: Object.assign({}, SCHEMA_OBJ.fields, {
    weatherScene: { type: "enum", values: ["legacy", "storm", "natural"] },
    snowDetail: { type: "enum", values: ["legacy", "rich"] } }),
  defaults: Object.assign({}, SCHEMA_OBJ.defaults, { weatherScene: "natural", snowDetail: "rich" }) };
const SNAP_DIR = ASSETS_ROOT + "/settings-snapshots/snowtale";
const SNAP_DIGEST = "a".repeat(64);
const snapPath = SNAP_DIR + "/" + SNAP_DIGEST + ".json";
const readSnap = (memfs) => { try { return JSON.parse(memfs.readFileSync(snapPath).toString("utf8")); } catch (e) { return null; } };
const UNREADABLE = { ok: false, error: "io_error", revision: null };

function setup(t) {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const fx = createCatalogFixture();
  const built1 = fx.buildCatalog({ sequence: 7 });
  const built2 = fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.2", schema: "1.1.0" },
    rawText: (id) => (id === "snowtale.schema" ? schemaPackage(SCHEMA_NEW, "snowtale.schema@1.1.0") : undefined) });
  const transport = createTransport(timers);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "theme-failclosed-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const store = createThemeStore({ root: parent, contract, python: pythonExe() });
  const ref = { h: null, trialUnreadable: false };
  /* 只有「运行中的操作停在 trial 段」时那一次 get 读不出，其余一律转发真 store */
  const atTrial = () => {
    if (!ref.trialUnreadable || !ref.h) return false;
    for (const op of ref.h.inst.api.debugOps().values()) if (!op.finished && op.stage === "trial") return true;
    return false;
  };
  const trialBlind = Object.assign({}, store, { get: (...a) => (atTrial() ? UNREADABLE : store.get(...a)) });
  const deps = (over = {}) => Object.assign({ themeTrust: { configured: true, trust: clone(fx.trust) }, themeStore: store, transport,
    themeExec: (wc, code, label) => { wc.isoCalls.push({ worldId: 1010, code, label }); return Promise.resolve({ ok: true, result: "null" }); } }, over);
  const mk = (over) => { const h = loadThemeDomain({ deps: deps(over), services: { fs: memfs, timers } }); ref.h = h; return h; };
  const wc = makeWindow(1);
  const waitTerminal = async (operationId, { budget = 2400 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await flush(4);
      const op = ref.h.inst.api.debugOps().get(operationId);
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
  const prepare = (h, wc2, req) => h.request(wc2, Object.assign({ action: "theme-prepare", protocol: 1 }, req));
  const ready = (h, wc2, operationId, trial) => h.request(wc2, { action: "theme-ready", protocol: 1, operationId, token: trial.token });
  const program = (built, keys) => {
    transport.push({ body: built.bytes });
    for (const key of keys || []) {
      const asset = built.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
      transport.push({ match: (url) => url.endsWith(asset), body: built.compressed.get(key) });
    }
  };
  const doc = () => store.get().doc;
  const rev = () => doc().revision;
  const settings = () => doc().settings.snowtale;
  return { mk, wc, fx, built1, built2, memfs, timers, transport, store, ref, trialBlind, waitTerminal, untilTrial, prepare, ready, program, doc, rev, settings };
}

/* 首装 1.0.1（5 键缺省落盘）→ 用户把 density 改成 700 → 盘上留一份合法快照：完整值 density 500、投影值＝现用设置。
 * 可读文档下 touchSnapshots 把它判为「恢复源」（投影原样在用）——健康态自愈不会动它。 */
async function seedWithSnapshot(s, over) {
  const h = s.mk(over);
  s.program(s.built1, SNOW_PKGS);
  const first = await s.prepare(h, s.wc, { themeId: "snowtale", intent: "apply", expectedRevision: s.rev(), lang: "zh", tokens: TOKENS });
  assert.equal(first.ok, true, JSON.stringify(first));
  const trial1 = await s.untilTrial(first.operationId);
  assert.equal((await s.ready(h, s.wc, first.operationId, trial1)).ok, true);
  const op1 = await s.waitTerminal(first.operationId);
  assert.equal(op1.error, null, "基线安装应成功");
  const ch = await h.request(s.wc, { action: "theme-apply", protocol: 1, expectedRevision: s.rev(),
    candidate: { activeThemeIds: ["snowtale"], runtime: { quality: "adaptive" }, settings: { snowtale: Object.assign({}, s.settings(), { density: 700 }) } } });
  assert.equal(ch.ok, true, JSON.stringify(ch));
  assert.equal(s.settings().density, 700, "用户修改落盘");
  const current = clone(s.settings());
  s.memfs.mkdirSync(SNAP_DIR, { recursive: true });
  /* 真实形态（降级时 writeSnapshot 写的）：完整值是新版 schema 的 7 键，投影值＝旧 schema 的现用设置 */
  s.memfs.writeFileSync(snapPath, JSON.stringify({ v: 1, themeId: "snowtale", lockDigest: SNAP_DIGEST, at: 1,
    settings: Object.assign({}, current, { density: 500, weatherScene: "storm", snowDetail: "rich" }), projected: current }), { mode: 0o600 });
  assert.equal(s.memfs.readdirSync(SNAP_DIR).length, 1, "快照在盘");
  return { h, current };
}

test("启动自愈：配置文档读不出时不动任何快照（失败关闭）；文档可读但该主题无设置才按「状态已前进」回收", async (t) => {
  const s = setup(t);
  const { current } = await seedWithSnapshot(s);
  /* 对照：一份真正「状态已前进」的孤儿——完整值与投影值都不是现用设置（用户改过），健康态自愈照旧回收 */
  const ORPHAN = "b".repeat(64);
  s.memfs.writeFileSync(SNAP_DIR + "/" + ORPHAN + ".json", JSON.stringify({ v: 1, themeId: "snowtale", lockDigest: ORPHAN, at: 2,
    settings: Object.assign({}, current, { density: 420, weatherScene: "storm", snowDetail: "rich" }), projected: Object.assign({}, current, { density: 430 }) }),
    { mode: 0o600 });
  /* 文档读不出（Windows 瞬时共享冲突）：整目录不动——恢复源与孤儿都原样 */
  const blind = Object.assign({}, s.store, { get: () => UNREADABLE });
  const h2 = s.mk({ themeStore: blind });
  assert.ok(h2, "域在读不出配置时照样能激活");
  const snap = readSnap(s.memfs);
  assert.ok(snap, "文档读不出：快照不得被当孤儿删掉");
  assert.equal(snap.settings.density, 500);
  assert.equal(s.memfs.readdirSync(SNAP_DIR).length, 2, "文档读不出：孤儿也不在这一拍动（说不清就都不动）");
  /* 恢复可读后下一次重挂：自愈照常——孤儿回收、恢复源保留（没有过度保护，也没有后遗症） */
  s.mk();
  assert.equal(s.memfs.readdirSync(SNAP_DIR).length, 1, "健康态自愈回收孤儿");
  assert.equal(readSnap(s.memfs).settings.density, 500, "恢复源保留");
});

test("试用：受理后到 trial() 这一刻配置读不出 → 操作 io_error 收尾，设置／活动锁／快照原样，不推 trial 事件", async (t) => {
  const s = setup(t);
  const { h } = await seedWithSnapshot(s, { themeStore: s.trialBlind });   // 域从一开始就挂在「trial 段读不出」的包装 store 上
  const lockBefore = s.doc().locks.snowtale.digest;
  /* 新清单落盘＋对象就位：更新到 1.0.2 会进 trial 段 */
  s.transport.push({ body: s.built2.bytes });
  const check = await h.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok, true, JSON.stringify(check));
  for (const key of ["snowtale@1.0.2", "snowtale.schema@1.1.0"]) {
    const asset = s.built2.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
    s.transport.push({ match: (url) => url.endsWith(asset), body: s.built2.compressed.get(key) });
  }
  const isoBefore = s.wc.isoCalls.length;
  s.ref.trialUnreadable = true;
  const upd = await s.prepare(h, s.wc, { themeId: "snowtale", intent: "update", expectedRevision: s.rev(), lang: "zh", tokens: TOKENS });
  assert.equal(upd.ok, true, JSON.stringify(upd));
  /* 等到终态或 trial 事件（先到者）。失败打开的实现在这里会推出 trial 事件——把它驱动到底，记录后果 */
  let op = null, trial = null;
  for (let i = 0; i < 2400 && !op && !trial; i++) {
    await flush(4);
    const o = s.ref.h.inst.api.debugOps().get(upd.operationId);
    if (o && o.finished) op = o;
    trial = s.wc.themeEvents.filter((e) => e.type === "trial" && e.operationId === upd.operationId).pop() || null;
  }
  let after = null;
  if (trial) {
    await s.ready(h, s.wc, upd.operationId, trial);
    op = await s.waitTerminal(upd.operationId);
    after = { error: op.error, density: s.settings().density, snap: !!readSnap(s.memfs) };
  }
  s.ref.trialUnreadable = false;
  assert.ok(!trial, "读不出配置时不推 trial 事件（未验证的设置不进 mount 载荷）；实测 trial.settings=" +
    JSON.stringify(trial && trial.settings) + "，驱动到底后 error=" + (after && after.error) + "、现用 density=" +
    (after && after.density) + "、快照在盘=" + (after && after.snap));
  assert.ok(op, "操作应已收尾");
  assert.equal(op.error, "io_error", "读不出配置：io_error 收尾（实际 " + JSON.stringify(op.error) + "）");
  assert.equal(s.wc.themeEvents.filter((e) => e.type === "trial" && e.operationId === upd.operationId).length, 0,
    "读不出配置时不推 trial 事件（未验证的设置不进 mount 载荷）");
  assert.equal(s.wc.isoCalls.length, isoBefore, "读不出配置时不往隔离世界引导候选实例");
  assert.equal(s.settings().density, 700, "现用设置原样（不被缺省值顶掉）");
  assert.equal(s.doc().locks.snowtale.digest, lockBefore, "活动锁不动");
  const snap = readSnap(s.memfs);
  assert.ok(snap, "快照不得被清");
  assert.equal(snap.settings.density, 500);
  /* 恢复可读后重试照常走完（瞬时故障不留后遗症）：投影原样在用且完整值过新 schema 校验 → 恢复落盘、提交后删快照 */
  const retry = await s.prepare(h, s.wc, { themeId: "snowtale", intent: "update", expectedRevision: s.rev(), lang: "zh", tokens: TOKENS });
  assert.equal(retry.ok, true, JSON.stringify(retry));
  const trial2 = await s.untilTrial(retry.operationId);
  assert.equal((await s.ready(h, s.wc, retry.operationId, trial2)).ok, true);
  const op2 = await s.waitTerminal(retry.operationId);
  assert.equal(op2.error, null, JSON.stringify(op2.error));
  assert.equal(s.settings().density, 500, "重试：快照完整值恢复落盘（既有重升语义）");
  assert.equal(s.settings().weatherScene, "storm");
  assert.equal(readSnap(s.memfs), null, "恢复随提交落盘成功后删快照");
});

test("启动自愈：文档可读但该主题没有设置键——快照照旧按「状态已前进」回收（失败关闭只挡「读不出」，不过度保护）", async (t) => {
  const s = setup(t);
  await seedWithSnapshot(s);
  assert.equal(readSnap(s.memfs).settings.density, 500, "前提：快照在盘");
  /* 对照：文档可读、现用设置＝快照投影（该主题有设置键）→ 恢复源，健康态自愈保留 */
  s.mk();
  assert.equal(readSnap(s.memfs).settings.density, 500, "该主题有设置：恢复源保留");
  /* 文档可读、settings 是普通对象但没有该主题的键（该主题从未落过设置）：cur 折成 null → 每份快照都算「状态已前进」→ 回收 */
  const noKey = Object.assign({}, s.store, { get: (...a) => { const r = s.store.get(...a); return r.ok ? { ok: true, doc: Object.assign({}, r.doc, { settings: {} }) } : r; } });
  s.mk({ themeStore: noKey });
  assert.equal(s.memfs.readdirSync(SNAP_DIR).length, 0, "该主题无设置键：快照按状态已前进回收");
  assert.equal(readSnap(s.memfs), null);
});

test("快照文件读失败（EACCES，Windows 瞬时占用）：readSnapshot 按瞬时 io 处理、不当坏文件——快照原样保留、不被自愈清掉（A10 P2-F2）", async (t) => {
  const s = setup(t);
  const { current } = await seedWithSnapshot(s);
  const before = s.memfs.readFileSync(snapPath);
  /* 读快照文件的那一次 readFileSync 抛 EACCES（failNext 一次性注入面）：激活自愈说不清就整份不动 */
  s.memfs.failNext("readFileSync", { pathRe: /settings-snapshots\/snowtale\/[0-9a-f]{64}\.json$/, code: "EACCES" });
  s.mk();
  const snap = readSnap(s.memfs);
  assert.ok(snap, "EACCES 读失败：快照不得被当坏文件删掉（catch 若改 {bad:true} 会被 touchSnapshots 清走＝红）");
  assert.deepEqual(snap, JSON.parse(before.toString("utf8")), "快照内容原样（逐键一致）");
  assert.equal(s.memfs.readdirSync(SNAP_DIR).length, 1, "目录里仍然只有这一份快照");
  assert.equal(s.memfs.calls.filter((c2) => c2.op === "unlink" && /settings-snapshots\/snowtale\/[0-9a-f]{64}\.json$/.test(String(c2.p))).length, 0,
    "自愈对读失败的快照零 unlink");
  void current;
});
