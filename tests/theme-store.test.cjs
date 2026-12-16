"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { fork, spawn } = require("node:child_process");
const { once } = require("node:events");
const { createThemeStore } = require("../src/theme-store.cjs");
const { parseThemeJson } = require("../src/theme-json.cjs");
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay/05-theme-config.js"), "utf8"), ctx);

test("store uses CAS, preserves unknown and corrupt files, and defaults without writing", async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "theme-store-test-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "data"), contract = ctx.zuThemeConfigContract();
  const python = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const store = createThemeStore({ root, contract, python });
  const initial = store.get();
  assert.equal(initial.doc.activeThemeId, "builtin.native");
  assert.equal(fs.existsSync(root), false);
  const candidate = { activeThemeId: "builtin.snowtale", runtime: initial.doc.runtime, packSettings: initial.doc.packSettings };
  const request = { protocol: 1, expectedRevision: 0, candidate };
  const [first, second] = await Promise.all([store.apply(request), store.apply(request)]);
  assert.equal([first, second].filter(result => result.ok && result.doc.revision === 1).length, 1);
  assert.equal([first, second].filter(result => result.error === "revision_conflict").length, 1);
  assert.equal((await store.apply({ ...request, expectedRevision: 1 })).changed, false);
  const file = path.join(root, "theme-config.json");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const unknown = '{"schemaVersion":2,"keep":"original"}';
  fs.writeFileSync(file, unknown);
  assert.equal((await store.apply({ ...request, expectedRevision: 1 })).error, "unsupported_schema");
  assert.equal(fs.readFileSync(file, "utf8"), unknown);
  fs.writeFileSync(file, "{broken");
  assert.equal(store.get().error, "invalid_config");
  assert.equal(store.get().error, "invalid_config");
  assert.equal(fs.readFileSync(file, "utf8"), "{broken");
  assert.equal(fs.readdirSync(root).filter(name => name.startsWith("theme-config.json.corrupt-")).length, 1);
  const invalidUtf8 = Buffer.from([0x7b, 0xff, 0x7d]);
  fs.writeFileSync(file, invalidUtf8);
  assert.equal(store.get().error, "invalid_config");
  assert.deepEqual(fs.readFileSync(file), invalidUtf8);
  const backups = fs.readdirSync(root).filter(name => name.startsWith("theme-config.json.corrupt-"));
  assert.equal(backups.length, 2);
  assert.ok(backups.some(name => fs.readFileSync(path.join(root, name)).equals(invalidUtf8)));
});

test("failed fsync and replace preserve the previous revision, remove staging files and permit retry", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-write-error-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const contract = ctx.zuThemeConfigContract(), store = createThemeStore({ root, contract });
  const { runtime, packSettings } = contract.defaults();
  const candidate = { activeThemeId: "builtin.snowtale", runtime, packSettings };
  assert.equal((await store.apply({ protocol: 1, expectedRevision: 0, candidate })).doc.revision, 1);
  const file = path.join(root, "theme-config.json"), original = fs.readFileSync(file);
  const req = { protocol: 1, expectedRevision: 1, candidate: { ...candidate, activeThemeId: "builtin.native" } };
  for (const operation of ["fsync", "replace"]) {
    const script = `import sys, os, runpy, pathlib
sys.argv = sys.argv[2:]
def fail(*args):
    (pathlib.Path(sys.argv[1]) / '${operation}.reached').touch()
    raise OSError('injected ${operation}')
os.${operation} = fail
runpy.run_path(sys.argv[0], run_name='__main__')`;
    const broken = createThemeStore({ root, contract, python: () => ({ exe: process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3"), pre: ["-B", "-c", script] }) });
    assert.equal((await broken.apply(req)).error, "io_error");
    assert.ok(fs.existsSync(path.join(root, operation + ".reached")));
    assert.deepEqual(fs.readFileSync(file), original);
    assert.equal(store.get().doc.revision, 1);
    assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith(".theme-config-")), []);
  }
  assert.equal((await store.apply(req)).doc.revision, 2);
});

test("malformed JSON and invalid schema-one shapes are backed up once and cannot be reset by apply", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-corrupt-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const contract = ctx.zuThemeConfigContract(), store = createThemeStore({ root, contract });
  const { activeThemeId, runtime, packSettings } = contract.defaults();
  const file = path.join(root, "theme-config.json");
  for (const bad of ["{", '{"schemaVersion":1,"revision":0}', JSON.stringify({ ...contract.defaults(), runtime: { quality: false } })]) {
    fs.writeFileSync(file, bad);
    assert.equal(store.get().error, "invalid_config");
    assert.equal((await store.apply({ protocol: 1, expectedRevision: 0, candidate: { activeThemeId, runtime, packSettings } })).error, "invalid_config");
    assert.equal(fs.readFileSync(file, "utf8"), bad);
    assert.equal(fs.readdirSync(root).filter(name => name.includes(".corrupt-") && fs.readFileSync(path.join(root, name), "utf8") === bad).length, 1);
  }
});

test("statistics independently serialize two sources, retries, midnight and clock rollback", async testContext => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-stats-"));
  testContext.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let date = new Date(2026, 11, 11, 23, 59);
  const options = { root, contract: ctx.zuThemeConfigContract(), clock: () => date };
  const first = createThemeStore(options), second = createThemeStore(options);
  const batch = { source: "a".repeat(32), seq: 1, delta: { landedFlakes: 6, snowmenBuilt: 1, cleansCompleted: 2 } };
  const results = await Promise.all([first.stats(batch), second.stats(batch), second.stats({ ...batch, source: "b".repeat(32) })]);
  assert.equal(results.filter(result => result.changed).length, 2);
  assert.equal((await first.stats()).today.landedFlakes, 12);
  date = new Date(2026, 11, 12, 0, 1);
  const midnight = await second.stats({ ...batch, seq: 2 });
  assert.equal(midnight.day, "2026-12-12"); assert.equal(midnight.today.snowmenBuilt, 1); assert.equal(midnight.total.cleansCompleted, 6);
  const delayed = await second.stats({ ...batch, source: "c".repeat(32), day: "2026-12-11" });
  assert.equal(delayed.today.landedFlakes, 6); assert.equal(delayed.total.landedFlakes, 24);
  date = new Date(2026, 11, 10, 20);
  const rollback = await first.stats({ ...batch, seq: 3 });
  assert.equal(rollback.today.landedFlakes, 6); assert.equal(rollback.total.landedFlakes, 30);
  assert.equal((await first.stats({ ...batch, seq: 5 })).error, "sequence_gap");
  assert.equal((await first.stats({ ...batch, source: "invalid" })).error, "invalid_batch");
  assert.equal(fs.existsSync(path.join(root, "theme-config.json")), false);
  const statsFile = path.join(root, "theme-stats.json");
  fs.writeFileSync(statsFile, '{"schemaVersion":2}');
  assert.equal((await first.stats(batch)).error, "invalid_stats");
  assert.equal(fs.readFileSync(statsFile, "utf8"), '{"schemaVersion":2}');
});

test("statistics admit a 129th writer without allowing evicted first batches to replay", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-rollover-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createThemeStore({ root, contract: ctx.zuThemeConfigContract() });
  const batch = i => ({ source: i.toString(16).padStart(32, "0"), seq: 1,
    delta: { landedFlakes: 1, snowmenBuilt: 0, cleansCompleted: 0 } });
  const file = path.join(root, "theme-stats.json");
  await store.stats(batch(0));
  const doc = JSON.parse(fs.readFileSync(file));
  for (let i = 1; i < 128; i++) doc.sources[batch(i).source] = 1;
  fs.writeFileSync(file, JSON.stringify(doc));
  const admitted = await store.stats(batch(128));
  assert.equal(admitted.ok, true);
  assert.equal(admitted.total.landedFlakes, 2);
  assert.equal((await store.stats(batch(128))).changed, false);
  assert.equal((await store.stats(batch(0))).error, "expired_source");
  await store.stats(null, true);
  assert.equal((await store.stats(batch(0))).error, "expired_source");
  /* E4（清空代际，Theme Engine 2.0 复审采纳的新契约）：clear 清 sources＋generation++——
   * 清空后旧身份作废（上方 expired_source 断言），下一个合法准入从空表重新开始；
   * 旧契约「clear 保留 sources、迟到已知批次复活计数」随本策略废止。 */
  const next = { ...batch(129), generation: (await store.stats()).generation };
  assert.equal((await store.stats(next)).total.landedFlakes, 1);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(file)).sources).length, 1);
});

test("strict parser rejects duplicate and dangerous keys, including escaped spellings", () => {
  for (const text of ['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{"__proto__":{}}', '{"n":1e999}']) {
    assert.throws(() => parseThemeJson(text), SyntaxError);
  }
  assert.deepEqual(parseThemeJson('{"a":[1,{"b":"x\\\"y"}]}'), { a: [1, { b: 'x"y' }] });
});

test("two actual processes contend and dead process lock is recovered", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-process-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const worker = path.join(__dirname, "helpers/theme-store-worker.cjs");
  const code = "import sys; from runtime_lock import file_lock; lock=file_lock(sys.argv[1]); lock.__enter__(); print('held',flush=True); sys.stdin.read()";
  const testPython = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const holder = spawn(testPython, ["-B", "-c", code, path.join(root, "theme-config.lock")], { cwd: path.join(__dirname, ".."), stdio: ["pipe", "pipe", "ignore"] });
  await once(holder.stdout, "data");
  const exited = once(holder, "exit"); holder.kill("SIGKILL"); await exited;
  const a = fork(worker, [root], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const b = fork(worker, [root], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const responses = [once(a, "message"), once(b, "message")];
  a.send("apply"); b.send("apply");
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
  const contract = ctx.zuThemeConfigContract(), doc = contract.defaults();
  const python = process.env.ZUSAGE_TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const store = createThemeStore({ root, contract, python });
  const request = { protocol: 1, expectedRevision: 0, candidate: {
    activeThemeId: "builtin.snowtale", runtime: doc.runtime, packSettings: doc.packSettings } };
  assert.equal(store.get().ok, false);
  assert.equal((await store.apply(request)).ok, false);
  assert.equal(fs.readFileSync(target, "utf8"), "untouched");
  fs.unlinkSync(file);
  fs.unlinkSync(path.join(root, "theme-config.lock"));
  fs.symlinkSync(target, path.join(root, "theme-config.lock"));
  assert.equal((await store.apply(request)).ok, false);
  assert.equal(fs.readFileSync(target, "utf8"), "untouched");
});

test("a symlinked store directory cannot cause a read or corrupt backup outside the store", async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "theme-root-link-test-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const outside = path.join(parent, "outside"), root = path.join(parent, "data");
  fs.mkdirSync(outside, { mode: 0o700 });
  fs.writeFileSync(path.join(outside, "theme-config.json"), "{broken");
  try { fs.symlinkSync(outside, root, "dir"); } catch (e) { t.skip("symlinks unavailable"); return; }
  const contract = ctx.zuThemeConfigContract(), doc = contract.defaults();
  const store = createThemeStore({ root, contract });
  assert.equal(store.get().error, "io_error");
  assert.equal((await store.apply({ protocol: 1, expectedRevision: 0, candidate: {
    activeThemeId: "builtin.snowtale", runtime: doc.runtime, packSettings: doc.packSettings } })).error, "io_error");
  assert.deepEqual(fs.readdirSync(outside), ["theme-config.json"]);
  assert.equal(fs.readFileSync(path.join(outside, "theme-config.json"), "utf8"), "{broken");
});

test("legacy v1 SnowTale config with ledgeSnow and garland fields migrates cleanly on read", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-legacy-migrate-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const legacy = {
    schemaVersion: 1, revision: 4, activeThemeId: "builtin.snowtale", runtime: { quality: "adaptive" },
    packSettings: { "builtin.snowtale": {
      scope: "workspace", density: "medium", flakeSize: 1, wind: 0.6, maxPileDepth: 24,
      accumulation: true, ledgeSnow: false, snowballs: true, snowmen: true, autoClear: true,
      sweepIntervalMin: 3, plowStyle: "classic", plowSpeed: 1, garland: true, garlandPalette: "classic",
      twinkle: 0.45, trees: true, treePlacement: "edges", sleigh: true, santa: true, sleighIntervalMin: 10,
      gifts: true, meteors: true
    } }
  };
  fs.writeFileSync(path.join(root, "theme-config.json"), JSON.stringify(legacy), { mode: 0o600 });
  const contract = ctx.zuThemeConfigContract(), store = createThemeStore({ root, contract });
  const res = store.get();
  assert.equal(res.ok, true);
  assert.equal(res.doc.revision, 4);
  assert.equal(res.doc.activeThemeId, "builtin.snowtale");
  assert.equal(res.doc.packSettings["builtin.snowtale"].windowSnow, false);
  assert.equal("garland" in res.doc.packSettings["builtin.snowtale"], false);
  assert.equal(res.doc.packSettings["builtin.snowtale"].buddyPuppy, 1);
});

test("configs carrying removed sound and pc4Interaction fields migrate on read, unknown fields stay invalid", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-removed-fields-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const contract = ctx.zuThemeConfigContract();
  const current = contract.defaults();
  current.revision = 6; current.activeThemeId = "builtin.snowtale";
  const withRemoved = JSON.parse(JSON.stringify(current));
  Object.assign(withRemoved.packSettings["builtin.snowtale"], { sound: true, pc4Interaction: true });
  const file = path.join(root, "theme-config.json");
  fs.writeFileSync(file, JSON.stringify(withRemoved), { mode: 0o600 });
  const store = createThemeStore({ root, contract });
  const migrated = store.get();
  assert.equal(migrated.ok, true, "removed fields must not brick the config");
  assert.equal(migrated.doc.revision, 6);
  const pack = migrated.doc.packSettings["builtin.snowtale"];
  assert.equal("sound" in pack, false); assert.equal("pc4Interaction" in pack, false);
  assert.equal(pack.gifts, true, "every other value survives untouched");
  assert.equal(JSON.stringify(pack), JSON.stringify(current.packSettings["builtin.snowtale"]));

  const withUnknown = JSON.parse(JSON.stringify(current));
  withUnknown.packSettings["builtin.snowtale"].totallyUnknown = 1;
  fs.writeFileSync(file, JSON.stringify(withUnknown), { mode: 0o600 });
  const rejected = createThemeStore({ root, contract }).get();
  assert.equal(rejected.ok, false, "unrelated unknown fields are still rejected");
  assert.equal(rejected.error, "invalid_config");
});

/* docs/rules/tests.md §6：运行期拉起的子进程在 Windows 下不得闪控制台黑框。worker 由 child_process.spawn
 * 拉起，这里换掉 spawn 看真实调用参数（整串断言），并让替身走完一次完整的 worker 往返。 */
test("store spawns its Python worker with windowsHide (no console flash on Windows)", async t => {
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
  const contract = ctx.zuThemeConfigContract();
  const store = freshCreate({ root: path.join(parent, "data"), contract, python: () => ({ exe: "python3", pre: ["-X", "utf8"] }) });
  const { runtime, packSettings } = contract.defaults();
  const result = await store.apply({ protocol: 1, expectedRevision: 0, candidate: { activeThemeId: "builtin.snowtale", runtime, packSettings } });
  assert.equal(result.ok, true, "the worker round trip completes through the stand-in child");
  assert.equal(result.changed, true); assert.equal(result.doc.revision, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].exe, "python3");
  assert.deepEqual(calls[0].args.slice(0, 3), ["-X", "utf8", "-B"]);
  assert.equal(calls[0].options.windowsHide, true, "spawn options carry windowsHide");
  assert.deepEqual(calls[0].options.stdio, ["pipe", "pipe", "ignore"]);
});

test("stats reads and provable no-ops answer without spawning a worker (R14 fast path)", async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "theme-stats-fast-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "data");
  fs.mkdirSync(root, { mode: 0o700 });
  const contract = ctx.zuThemeConfigContract();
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
