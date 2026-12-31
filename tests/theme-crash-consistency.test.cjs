"use strict";
/* Theme Engine 2.1 W2-A01（J04 中断一致性＋回滚关联，合同和事务）独占测试。
 * 故障注入两层：
 * - 真实 store＋真实 Python worker：注入脚本替换 os.replace 后 os._exit（「突然退出」），分别钉住
 *   「替换前死」与「替换后、回执前死」两个中断点；worker 的全文件 CAS 保证配置永无半写。
 * - 域层（tests/helpers/theme-fixtures.cjs 内存 fs）：install（写锁）与 commit（写配置）之间中断、
 *   写锁中途失败、半截锁文件、回滚「配置写盘后、广播前中断」——每个中断点重建域后核对：
 *   配置仍引用旧锁、revision 不回退、新锁是「已安装未激活」、GC 不误删仍被引用的对象、下一次 apply 用上新锁。
 * 另以纯合同钉住 rollbackDoc 只换该主题的锁：settings／runtime／其它主题逐字不动（不等于整文档还原）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createThemeStore } = require("../src/theme-store.cjs");
const { zuThemeContract } = require("../src/theme-contract.cjs");
const { clone, createTimers, createMemFs, createTransport, createFakeStore, createCatalogFixture,
  loadThemeDomain, makeWindow, trialEvent, ASSETS_ROOT } = require("./helpers/theme-fixtures.cjs");

const contract = zuThemeContract();
const pythonExe = () => process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
const TOKENS = { scene: { "s-bg": "#fff" }, color: { "c-text": "#111" } };
const SNOW_PKGS = ["pixi@8.23.0", "fx@1.0.1", "snowtale@1.0.1", "snowtale.schema@1.0.0"];
/* memfs.snapshot() 的键一律是 POSIX 形态（helper 的 canon 把 path.sep 归一成 "/"），而 ASSETS_ROOT 由 path.join 拼出——
 * win32 上以反斜杠开头，拿它当前缀比对在 Windows 上恒 false（每日巡检 2027-01-01 WDA-555）。前缀比对一律用 POSIX 形态；
 * 喂给 memfs 读写的路径经 canon 归一，不受影响。 */
const ASSETS_POSIX = ASSETS_ROOT.split(path.sep).join("/");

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
const SNOW_SCHEMA = { schema: 1, key: "snowtale",
  fields: { scope: { type: "enum", values: ["composer", "workspace", "window"] },
            density: { type: "number", min: 40, max: 950 },
            flakeSize: { type: "number", min: 0.55, max: 1.65 },
            buddyPuppy: { type: "integer", min: 0, max: 3 },
            accumulation: { type: "boolean" } },
  defaults: { scope: "workspace", density: 340, flakeSize: 1, buddyPuppy: 1, accumulation: true },
  stats: { metrics: ["landedFlakes"] } };
const SNOW_SETTINGS = { ...SNOW_SCHEMA.defaults };
const FROST_SCHEMA = { schema: 1, key: "frostrink",
  fields: { rinkIdle: { type: "enum", values: ["hockey", "fishing", "kite"] }, glow: { type: "boolean" } },
  defaults: { rinkIdle: "hockey", glow: true },
  stats: { metrics: ["goals"] } };
const FROST_SETTINGS = { ...FROST_SCHEMA.defaults };
const SCHEMAS = { snowtale: SNOW_SCHEMA, frostrink: FROST_SCHEMA };
/* worker 注入：runpy 前 os.replace 换成「突然退出」；替换后死的那档先真替换再退 */
const crashScript = (body) => "import sys, os, runpy, pathlib\nsys.argv = sys.argv[2:]\n" + body + "\nrunpy.run_path(sys.argv[0], run_name='__main__')";
const DIE_BEFORE_REPLACE = crashScript(`real = os.replace
def die(src, dst):
    pathlib.Path(dst).parent.joinpath("replace.reached").touch()
    os._exit(9)
os.replace = die`);
const DIE_AFTER_REPLACE = crashScript(`real = os.replace
def die(src, dst):
    real(src, dst)
    pathlib.Path(dst).parent.joinpath("replace.reached").touch()
    os._exit(9)
os.replace = die`);
const crashingStore = (root, script) => createThemeStore({ root, contract, python: () => ({ exe: pythonExe(), pre: ["-B", "-c", script] }) });

test("rollbackDoc 只换该主题的锁：settings／runtime／其它主题逐字不动（单一主题回滚不等于整文档还原）", () => {
  const s1 = makeLock("snowtale", "1.0.0", 1, "a".repeat(64));
  const s2 = makeLock("snowtale", "1.0.1", 2, "b".repeat(64));
  const f1 = makeLock("frostrink", "1.1.5", 3, "c".repeat(64));
  const doc = { schemaVersion: 3, revision: 9, activeThemeIds: ["frostrink", "snowtale"],
    locks: { snowtale: s2, frostrink: f1 }, previousLocks: { snowtale: s1 },
    runtime: { quality: "eco" },
    settings: { snowtale: { a: 1, b: { c: 2 } }, frostrink: { d: "x" } } };
  const next = contract.rollbackDoc(doc, "snowtale");
  assert.ok(next, JSON.stringify(next));
  assert.equal(next.revision, doc.revision, "rollbackDoc 自身不动 revision（递增是 store 事务的事）");
  assert.deepEqual(next.settings, doc.settings, "settings 原样");
  assert.deepEqual(next.runtime, doc.runtime, "runtime 原样");
  assert.deepEqual(next.locks.frostrink, doc.locks.frostrink, "其它主题的锁原样");
  assert.equal(next.previousLocks.frostrink, undefined, "其它主题的回滚锚点原样（本就没有）");
  assert.equal(next.locks.snowtale.digest, s1.digest);
  assert.equal(next.previousLocks.snowtale.digest, s2.digest, "回滚锚点换成被滚下来的锁");
  assert.deepEqual(next.activeThemeIds, ["frostrink", "snowtale"], "活动集不因单主题回滚缩水");
  assert.equal(contract.validate(next), true);
});

test("J04 commit：替换前突然退出——旧配置原样、revision 不回退、残留临时文件不挡重试", async t => {
  const root = makeRoot(t, "theme-crash-pre-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const lock1 = makeLock("snowtale", "1.0.0");
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock: lock1 })).doc.revision, 1);
  const file = path.join(root, "theme-config.json");
  const before = fs.readFileSync(file);
  const lock2 = makeLock("snowtale", "1.0.1", 2, "b".repeat(64));
  assert.equal((await crashingStore(root, DIE_BEFORE_REPLACE)
    .commit({ protocol: 1, expectedRevision: 1, themeId: "snowtale", lock: lock2 })).error, "io_error", "worker 突然退出＝io_error");
  assert.ok(fs.existsSync(path.join(root, "replace.reached")), "中断点真实落在替换前");
  assert.deepEqual(fs.readFileSync(file), before, "配置一个字节没动");
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(contract.validate(onDisk), true, "盘上文档完整（全文件 CAS，无半写）");
  assert.equal(onDisk.revision, 1, "revision 不回退");
  assert.equal(onDisk.locks.snowtale.digest, lock1.digest, "配置仍引用旧锁");
  assert.ok(fs.readdirSync(root).some((n) => n.startsWith(".theme-config-")), "被杀 worker 的临时文件在场（finally 没跑）");
  const retry = await store.commit({ protocol: 1, expectedRevision: 1, themeId: "snowtale", lock: lock2 });
  assert.deepEqual([retry.ok, retry.doc.revision], [true, 2], "残留临时文件不挡重试");
  assert.equal(retry.doc.locks.snowtale.digest, lock2.digest);
  assert.equal(contract.validate(store.get().doc), true);
});

test("J04 commit：替换后、回执前突然退出——新配置已落盘，重试拿 revision_conflict＋权威文档（revision 不回退）", async t => {
  const root = makeRoot(t, "theme-crash-post-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const lock1 = makeLock("snowtale", "1.0.0");
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock: lock1 })).doc.revision, 1);
  const file = path.join(root, "theme-config.json");
  const lock2 = makeLock("snowtale", "1.0.1", 2, "b".repeat(64));
  assert.equal((await crashingStore(root, DIE_AFTER_REPLACE)
    .commit({ protocol: 1, expectedRevision: 1, themeId: "snowtale", lock: lock2 })).error, "io_error");
  assert.ok(fs.existsSync(path.join(root, "replace.reached")), "中断点真实落在替换后");
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(contract.validate(onDisk), true, "盘上文档完整（无半写）");
  assert.equal(onDisk.revision, 2, "新配置已落盘且 revision 前进");
  assert.equal(onDisk.locks.snowtale.digest, lock2.digest);
  assert.equal(fs.readdirSync(root).filter((n) => n.startsWith(".theme-config-")).length, 0, "替换已完成：无残留临时文件");
  assert.deepEqual([store.get().ok, store.get().doc.revision], [true, 2], "重启后读到的就是新配置");
  const stale = await store.commit({ protocol: 1, expectedRevision: 1, themeId: "snowtale", lock: lock1 });
  assert.deepEqual([stale.ok, stale.error, stale.doc.revision], [false, "revision_conflict", 2], "旧 revision 重试＝冲突，回执带权威文档");
  assert.equal(stale.doc.locks.snowtale.digest, lock2.digest);
  const onward = await store.commit({ protocol: 1, expectedRevision: 2, themeId: "snowtale", lock: lock1 });
  assert.deepEqual([onward.ok, onward.doc.revision], [true, 3], "以权威 revision 继续推进");
});

test("J04 回滚：配置写盘后、广播前中断——重启后状态一致、revision 单调、settings／runtime／其它主题不动", async t => {
  const root = makeRoot(t, "theme-crash-rb-");
  const store = createThemeStore({ root, contract, python: pythonExe() });
  const s1 = makeLock("snowtale", "1.0.0", 1, "a".repeat(64));
  const s2 = makeLock("snowtale", "1.0.1", 2, "b".repeat(64));
  const f1 = makeLock("frostrink", "1.1.5", 3, "c".repeat(64));
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 0, themeId: "snowtale", lock: s1 })).ok, true);
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 1, themeId: "snowtale", lock: s2 })).ok, true);
  assert.equal((await store.commit({ protocol: 1, expectedRevision: 2, themeId: "frostrink", lock: f1 })).ok, true);
  const seeded = await store.apply({ protocol: 1, expectedRevision: 3,
    candidate: { activeThemeIds: ["frostrink", "snowtale"], runtime: { quality: "eco" },
      settings: { snowtale: { ...SNOW_SETTINGS, density: 500 }, frostrink: FROST_SETTINGS } } }, { schemas: SCHEMAS });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  const file = path.join(root, "theme-config.json");

  assert.equal((await crashingStore(root, DIE_AFTER_REPLACE)
    .rollback({ protocol: 1, expectedRevision: 4, themeId: "snowtale" })).error, "io_error", "事务落盘后、回执前突然退出");
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(contract.validate(onDisk), true);
  assert.equal(onDisk.revision, 5, "revision 单调前进");
  assert.equal(onDisk.locks.snowtale.digest, s1.digest, "snowtale 已回滚到 previous");
  assert.equal(onDisk.previousLocks.snowtale.digest, s2.digest, "回滚锚点互换");
  assert.deepEqual(onDisk.settings, seeded.doc.settings, "settings 原样（回滚不丢设置）");
  assert.deepEqual(onDisk.runtime, seeded.doc.runtime, "runtime 原样");
  assert.equal(onDisk.locks.frostrink.digest, f1.digest, "其它主题的锁不动");
  assert.deepEqual(onDisk.activeThemeIds, ["frostrink", "snowtale"]);

  /* 重启（新 store 实例）读到的就是这份一致状态；旧 revision 重放回滚＝冲突不双滚 */
  const fresh = createThemeStore({ root, contract, python: pythonExe() });
  const got = fresh.get();
  assert.deepEqual([got.ok, got.doc.revision, got.doc.locks.snowtale.digest], [true, 5, s1.digest]);
  const replay = await fresh.rollback({ protocol: 1, expectedRevision: 4, themeId: "snowtale" });
  assert.deepEqual([replay.ok, replay.error, replay.doc.revision], [false, "revision_conflict", 5], "回滚重放被修订号门拦住");
  const again = await fresh.rollback({ protocol: 1, expectedRevision: 5, themeId: "snowtale" });
  assert.deepEqual([again.ok, again.doc.revision, again.doc.locks.snowtale.digest], [true, 6, s2.digest], "当前 revision 再滚一次才继续");
  assert.deepEqual(again.doc.settings, seeded.doc.settings, "多次回滚同样不碰 settings");
});

/* ---------- 域层：install（写锁）与 commit（写配置）之间中断 ---------- */
function setup() {
  const timers = createTimers();
  const memfs = createMemFs(timers);
  const fx = createCatalogFixture();
  const built = fx.buildCatalog();
  const transport = createTransport(timers);
  const store = createFakeStore();
  const deps = (over = {}) => Object.assign({ themeTrust: { configured: true, trust: clone(fx.trust) }, themeStore: store, transport,
    themeExec: (wc, code, label) => { wc.isoCalls.push({ worldId: 1010, code, label }); return Promise.resolve({ ok: true, result: "null" }); } }, over);
  const mk = (over) => loadThemeDomain({ deps: deps(over), services: { fs: memfs, timers } });
  const wc = makeWindow(1);
  const waitTerminal = async (h, operationId, { budget = 900 } = {}) => {
    for (let i = 0; i < budget; i++) {
      await h.flush(4);
      const op = h.inst.api.debugOps().get(operationId);
      if (op && op.finished) return op;
    }
    throw new Error("operation did not settle: " + operationId);
  };
  const untilTrial = async (h, wc2, { budget = 900 } = {}) => {
    for (let i = 0; i < budget; i++) { await h.flush(4); const t2 = trialEvent(wc2); if (t2) return t2; }
    throw new Error("trial event did not arrive");
  };
  const prepare = (h, wc2, req) => h.request(wc2, Object.assign({ action: "theme-prepare", protocol: 1 }, req));
  const lockPath = (digest) => ASSETS_ROOT + "/locks/" + digest + ".json";
  return { mk, wc, fx, built, memfs, timers, transport, store, waitTerminal, untilTrial, prepare, lockPath };
}
/* 完整安装驱动（目录＋对象＋试用＋就绪），返回 { reply, trial } */
async function install(s, h, wc, { themeId = "snowtale", rev = 1, crash = null } = {}) {
  s.transport.push({ body: s.built.bytes });
  for (const key of SNOW_PKGS) {
    const asset = s.built.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
    s.transport.push({ match: (url) => url.endsWith(asset), body: s.built.compressed.get(key) });
  }
  const themeStore = crash || s.store;
  const reply = await s.prepare(h, wc, { themeId, intent: "apply", expectedRevision: rev, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const trial = await s.untilTrial(h, wc);
  const ready = await h.request(wc, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial.token });
  const op = await s.waitTerminal(h, reply.operationId);
  return { reply, ready, trial, op };
}

test("J04 域层：install（写锁）与 commit（写配置）之间中断——重启域后配置仍旧、新锁已安装未激活、GC 不误删、下一次 apply 用上新锁", async t => {
  const s = setup();
  const crashedStore = Object.assign(Object.create(s.store), { commit: async () => ({ ok: false, error: "io_error" }) });
  const h1 = s.mk({ themeStore: crashedStore });
  const out = await install(s, h1, s.wc, { crash: crashedStore });
  assert.equal(out.op.error, "io_error", "提交段中断＝操作以 io_error 终态");
  const digest = out.trial.lockDigest;
  const before = s.store.get().doc;
  assert.deepEqual([before.revision, before.activeThemeIds.length], [1, 0], "配置仍引用旧锁（空）、revision 不回退");

  /* 新锁是「已安装未激活」：锁文件完整自洽在盘（wAtom 临时文件＋原子改名，无半写），对象完整落盘 */
  const lockRaw = JSON.parse(s.memfs.readFileSync(s.lockPath(digest), "utf8"));
  assert.equal(contract.validateLock(lockRaw), true, "盘上锁文件完整自洽");
  assert.equal(lockRaw.digest, digest);
  assert.ok(s.memfs.snapshot().some((p) => p.startsWith(ASSETS_POSIX + "/objects/")), "对象完整在盘");
  assert.equal(s.memfs.snapshot().filter((p) => p.startsWith(ASSETS_POSIX + "/locks/")).length, 1);

  /* 重启域＝同一内存 fs／store 上新装载一份域；第一个域的窗口销毁触发 GC */
  const h2 = s.mk();
  for (const cb of h1.goneCallbacks) cb(s.wc);
  assert.equal(s.memfs.snapshot().filter((p) => p.startsWith(ASSETS_POSIX + "/locks/")).length, 1, "GC 不删「已安装未激活」的锁");
  assert.ok(s.memfs.snapshot().some((p) => p.startsWith(ASSETS_POSIX + "/objects/")), "GC 不删仍被引用的对象");

  /* 下一次 apply 能用上新锁：零下载（对象与目录都在盘）、零重写锁，试用后提交落地 */
  const wc2 = makeWindow(2);
  const out2 = await install(s, h2, wc2, { rev: 1 });
  assert.equal(out2.op.error, null, JSON.stringify(out2.op.error));
  assert.equal(out2.ready.ok, true, JSON.stringify(out2.ready));
  const after = s.store.get().doc;
  assert.deepEqual([after.revision, after.locks.snowtale.digest], [2, digest], "同一代新锁落地，revision 单调前进");
  assert.deepEqual([...after.activeThemeIds], ["snowtale"]);
  const downloads = s.transport.calls.filter((c) => /\.(br|gz)$/.test(c.url)).length;
  assert.equal(downloads, SNOW_PKGS.length, "中断前已下载的对象全部复用（只首装那一次下载）");
});

test("J04 域层：写锁中途失败（原子写保护）——盘上无锁无半写，配置原样；重启后无引用对象被收走，重试重新补齐走完", async t => {
  const s = setup();
  s.memfs.failNext("writeFileSync", { pathRe: /\/locks\/[0-9a-f]{64}\.json\.tmp-/, code: "EACCES" });
  const h1 = s.mk();
  /* 安装段（写锁）就失败：到不了试运行——直接等终态 */
  s.transport.push({ body: s.built.bytes });
  for (const key of SNOW_PKGS) {
    const asset = s.built.obj.packages.find((p) => p.id + "@" + p.version === key).assetName;
    s.transport.push({ match: (url) => url.endsWith(asset), body: s.built.compressed.get(key) });
  }
  const reply = await s.prepare(h1, s.wc, { themeId: "snowtale", intent: "apply", expectedRevision: 1, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const op = await s.waitTerminal(h1, reply.operationId);
  assert.equal(op.error, "io_error", "写锁失败＝安装段 io_error");
  assert.equal(s.memfs.snapshot().filter((p) => p.startsWith(ASSETS_POSIX + "/locks/")).length, 0, "锁文件没有半写落盘");
  assert.deepEqual([s.store.get().doc.revision, s.store.get().doc.activeThemeIds.length], [1, 0], "配置原样");
  assert.equal(s.memfs.snapshot().filter((p) => p.startsWith(ASSETS_POSIX + "/objects/")).length, SNOW_PKGS.length, "对象已落盘（下载段完成）");
  /* 重启域：锁没写成＝对象无人引用，启动维护把它们收走（GC 只保「仍被引用」，不保孤儿） */
  const h2 = s.mk();
  assert.equal(s.memfs.snapshot().filter((p) => p.startsWith(ASSETS_POSIX + "/objects/")).length, 0, "无引用对象被重启维护收走");
  const wc2 = makeWindow(2);
  const out2 = await install(s, h2, wc2, { rev: 1 });
  assert.equal(out2.ready.ok, true, JSON.stringify(out2.ready));
  const after = s.store.get().doc;
  assert.deepEqual([after.revision, after.locks.snowtale.digest], [2, out2.trial.lockDigest]);
  const downloads = s.transport.calls.filter((c) => /\.(br|gz)$/.test(c.url)).length;
  assert.equal(downloads, SNOW_PKGS.length * 2, "对象被收走后重试重新补齐（首跑 4＋重试 4）");
});

test("J04 域层：半截锁文件（未提交的新锁）——重启域按盘上清单重建，下一次 apply 用上新锁", async t => {
  const s = setup();
  const crashedStore = Object.assign(Object.create(s.store), { commit: async () => ({ ok: false, error: "io_error" }) });
  const h1 = s.mk({ themeStore: crashedStore });
  const out = await install(s, h1, s.wc, { crash: crashedStore });
  const digest = out.trial.lockDigest;
  s.memfs.writeFileSync(s.lockPath(digest), "{\"schema\":1,\"themeId\":\"sno");   // 写入中断形态：半截 JSON
  assert.throws(() => JSON.parse(s.memfs.readFileSync(s.lockPath(digest), "utf8")));
  const h2 = s.mk();
  const wc2 = makeWindow(2);
  const list = await h2.request(wc2, { action: "theme-list", protocol: 1 });
  assert.equal(list.ok, true, "扫描（重建）不拖垮列表");
  assert.deepEqual([...s.store.get().doc.activeThemeIds], [], "配置仍未指向新锁（重建只修锁文件，不改配置）");
  assert.equal(contract.validateLock(JSON.parse(s.memfs.readFileSync(s.lockPath(digest), "utf8"))), true, "锁文件已被按盘上清单重建为自洽内容");
  const out2 = await install(s, h2, wc2, { rev: 1 });
  assert.equal(out2.ready.ok, true, JSON.stringify(out2.ready));
  const after = s.store.get().doc;
  assert.deepEqual([after.revision, after.locks.snowtale.digest], [2, digest], "重建后的同一代新锁落地");
});

test("F2 同 digest 提交遇语义失败（invalid_config）：不被「回执丢失认账」吞成成功——invalid_config 收尾、不清回滚保留、不广播", async t => {
  const s = setup();
  const h1 = s.mk();
  const out = await install(s, h1, s.wc, {});
  assert.equal(out.ready.ok, true, JSON.stringify(out.ready));
  const rev2 = s.store.get().doc.revision;
  const digest = out.trial.lockDigest;
  /* 认账身份＝主题@版本:依赖闭包摘要（域 ident 同式）——首装成功已记 good；人为把它改成 held（回滚保留），
   * 吞错路径会经 markGood 把它一并清掉，如实失败则必须留着 */
  const crypto2 = require("node:crypto");
  const active = s.store.get().doc.locks.snowtale;
  const closure = active.packages.map((p) => p.id + "@" + p.version + ":" + p.rawSha256).sort().join("\n");
  const ident = active.themeId + "@" + active.version + ":" + crypto2.createHash("sha256").update(closure).digest("hex").slice(0, 32);
  const hp = ASSETS_ROOT + "/health.json";
  const health = JSON.parse(s.memfs.readFileSync(hp, "utf8"));
  assert.ok(health.good[ident], "首装成功已记 good");
  delete health.good[ident];
  health.held[ident] = { at: 1 };
  s.memfs.writeFileSync(hp, JSON.stringify(health));
  s.memfs.setMtime(hp, 999);
  /* 同 digest 再提交以 invalid_config 应答（设置没过 schema／无 schema 的失败面）：
   * redownload 修好锁文件后照旧试运行＋提交——锁摘要与活动锁恒相等，正是「按摘要认账」会吞错的场景 */
  const failing = Object.assign(Object.create(s.store), { commit: async () => ({ ok: false, error: "invalid_config" }) });
  const h2 = s.mk({ themeStore: failing });
  s.memfs.writeFileSync(s.lockPath(digest), "{\"schema\":1,\"themeId\":\"sno");
  const wc2 = makeWindow(2);
  const reply = await s.prepare(h2, wc2, { themeId: "snowtale", intent: "redownload", expectedRevision: rev2, lang: "zh", tokens: TOKENS });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const trial2 = await s.untilTrial(h2, wc2);
  await h2.request(wc2, { action: "theme-ready", protocol: 1, operationId: reply.operationId, token: trial2.token });
  const op = await s.waitTerminal(h2, reply.operationId);
  assert.equal(op.error, "invalid_config", "语义失败如实收尾（修复前：按摘要认账吞成成功）");
  assert.equal(s.store.get().doc.revision, rev2, "配置未动");
  const health2 = JSON.parse(s.memfs.readFileSync(hp, "utf8"));
  assert.ok(health2.held && health2.held[ident], "回滚保留未解除（markGood 未被吞错触发）");
  assert.equal(h2.broadcasts.length, 0, "不广播成功");
});

test("回滚关联（域层）：配置写盘后、广播前中断——重启域状态一致、revision 单调；旧 revision 重放＝冲突且带权威快照", async t => {
  const s = setup();
  const h1 = s.mk();
  const out = await install(s, h1, s.wc, {});
  assert.equal(out.ready.ok, true, JSON.stringify(out.ready));
  const rev2 = s.store.get().doc.revision;
  assert.equal(rev2, 2);
  /* 更新到 1.0.2（换锁＋留回滚锚点），随后回滚——用「事务落盘但按 io_error 应答」的替身模拟回执丢失＋进程中断 */
  const built2 = s.fx.buildCatalog({ sequence: 8, versions: { snowtale: "1.0.2" } });
  s.transport.push({ body: built2.bytes });
  const asset = built2.obj.packages.find((p) => p.id + "@" + p.version === "snowtale@1.0.2").assetName;
  s.transport.push({ match: (url) => url.endsWith(asset), body: built2.compressed.get("snowtale@1.0.2") });
  const check = await h1.request(s.wc, { action: "theme-check", protocol: 1, themeId: "snowtale" });
  assert.equal(check.ok, true, JSON.stringify(check));
  assert.equal(check.latest.version, "1.0.2", "theme-check 先把新目录接受落盘");
  const upd = await s.prepare(h1, s.wc, { themeId: "snowtale", intent: "update", expectedRevision: rev2, lang: "zh", tokens: TOKENS });
  const trial2 = await s.untilTrial(h1, s.wc);
  await h1.request(s.wc, { action: "theme-ready", protocol: 1, operationId: upd.operationId, token: trial2.token });
  await s.waitTerminal(h1, upd.operationId);
  const rev3 = s.store.get().doc.revision;
  assert.equal(s.store.get().doc.locks.snowtale.version, "1.0.2");

  const landThenFail = Object.assign(Object.create(s.store), {
    rollback: async (req) => {
      const r = await s.store.rollback(req);
      return r && r.ok ? { ok: false, error: "io_error" } : r;   // 已落盘，回执按 io_error 丢（进程随之中断）
    } });
  const h2 = s.mk({ themeStore: landThenFail });
  const wc2 = makeWindow(2);
  const rb = await h2.request(wc2, { action: "theme-rollback", protocol: 1, expectedRevision: rev3, themeId: "snowtale" });
  assert.deepEqual([rb.ok, rb.error], [false, "io_error"], "回执丢失＝面板看到失败");
  const mid = s.store.get().doc;
  assert.deepEqual([mid.revision, mid.locks.snowtale.version], [rev3 + 1, "1.0.1"], "配置其实已回滚且 revision 单调");
  assert.equal(mid.previousLocks.snowtale.version, "1.0.2", "锚点互换");
  assert.deepEqual(mid.settings, s.store.get().doc.settings, "settings 原样");

  /* 重启域：读到的就是回滚后的一致状态；用旧 revision 重放＝revision_conflict＋权威快照（不双滚） */
  const h3 = s.mk();
  const wc3 = makeWindow(3);
  const get = await h3.request(wc3, { action: "theme-get", protocol: 1 });
  assert.deepEqual([get.ok, get.snapshot.revision, get.snapshot.locks.snowtale.version], [true, rev3 + 1, "1.0.1"]);
  const replay = await h3.request(wc3, { action: "theme-rollback", protocol: 1, expectedRevision: rev3, themeId: "snowtale" });
  assert.deepEqual([replay.ok, replay.error], [false, "revision_conflict"]);
  assert.equal(replay.snapshot.revision, rev3 + 1, "冲突回执带权威快照");
  assert.equal(s.store.get().doc.revision, rev3 + 1, "不双滚");
});
