"use strict";
// T036 缓存回归：按仓库＋账号隔离（命名空间与磁盘分桶、账号切换不串数据）、LRU（类别上限、
// 总量上限、命中刷新）、过期（fresh:false 仍可离线回退）、ETag（etagOf / 304 / 200 更新）、
// 限流与网络错误不改写（lastError / retryAt）、磁盘快照（原子写、同 tick 写合并、重启保留）、
// 损坏恢复（坏 JSON / v 不符 / 结构错 / 单条目坏形状）、字节上限、invalidate / clearAll、
// 身份键与缓存键合法性（结构化不抛、不改磁盘）、scope() 视图一致性、与 GitHub 客户端协作
// （首开缓存后同步：200 → If-None-Match/304 → 断网回退）、源码静态守卫、
// isRepoUrl 点段路径穿越拒绝矩阵（A10 复核 T035 的 F1 回归，修复在 community-github.cjs）。
// 全部走临时目录真写读 + 假时钟 + 注入 transport，零真实网络、零真实定时等待。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-cache.cjs");
const GH_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-github.cjs");
const mod = require(MODULE_PATH);
const gh = require(GH_PATH);
const { createCommunityCache, CONSTANTS } = mod;

const ID = "guest";
const ALICE = "user:alice";
const NS_REPO = gh.CONSTANTS.repoOwner + "/" + gh.CONSTANTS.repoName;
const NS_GUEST = NS_REPO + "@" + ID;

/* ---------------------------------------------------------------- 测试工具 */

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "t036-cache-"));
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (error) { /* 清理失败不遮断言 */ }
}

function fakeClock(start) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

// 真实 fs 的计数包装：真写读，同时记录关键调用次数（原子写与写合并断言用）。
function countingFs(real) {
  const calls = { readFileSync: 0, mkdirSync: 0, writeFileSync: 0, renameSync: 0, unlinkSync: 0 };
  return {
    calls: calls,
    readFileSync: (...a) => { calls.readFileSync += 1; return real.readFileSync(...a); },
    mkdirSync: (...a) => { calls.mkdirSync += 1; return real.mkdirSync(...a); },
    writeFileSync: (...a) => { calls.writeFileSync += 1; return real.writeFileSync(...a); },
    renameSync: (...a) => { calls.renameSync += 1; return real.renameSync(...a); },
    unlinkSync: (...a) => { calls.unlinkSync += 1; return real.unlinkSync(...a); },
  };
}

/* ---------------------------------------------------------------- 命名空间与身份隔离 */

test("T01 命名空间隔离：guest 与 user:alice 同键互不可见；entry.ns = 仓库常量 + 身份键", () => {
  const c = createCommunityCache({ now: () => 1000 });
  assert.deepEqual(c.set(ID, "topic:7", { t: "guest" }), { ok: true });
  assert.deepEqual(c.get(ALICE, "topic:7"), { hit: false });
  assert.deepEqual(c.set(ALICE, "topic:7", { t: "alice" }), { ok: true });
  assert.equal(c.get(ID, "topic:7").entry.data.t, "guest");
  assert.equal(c.get(ALICE, "topic:7").entry.data.t, "alice");
  assert.equal(c.get(ID, "topic:7").entry.ns, NS_GUEST);
  assert.equal(c.get(ALICE, "topic:7").entry.ns, NS_REPO + "@" + ALICE);
  assert.equal(c.stats().entries, 2);
});

test("T02 磁盘物理分桶：快照 ns 下按身份键各占顶层桶；重启读回互不可见、invalidate 只清本桶文件", async () => {
  const dir = tempDir();
  const c1 = createCommunityCache({ dataPath: dir, now: () => 1000 });
  c1.set(ID, "topic:7", "g");
  c1.set(ALICE, "topic:7", "a");
  assert.equal(c1.flush().ok, true);
  const raw = JSON.parse(fs.readFileSync(c1.cachePath, "utf8"));
  assert.equal(raw.v, CONSTANTS.schemaVersion);
  assert.deepEqual(Object.keys(raw.ns).sort(), [ID, ALICE]);   // 字典序：guest < user:alice
  assert.equal(raw.ns[ID]["topic:7"].data, "g");
  assert.equal(raw.ns[ALICE]["topic:7"].data, "a");
  assert.equal(raw.ns[ID]["topic:7"].ns, NS_GUEST);
  const c2 = createCommunityCache({ dataPath: dir, now: () => 1000 });
  assert.equal(c2.get(ID, "topic:7").entry.data, "g");
  assert.equal(c2.get(ALICE, "topic:7").entry.data, "a");
  c2.invalidate(ID);
  await c2.flush();
  const raw2 = JSON.parse(fs.readFileSync(c2.cachePath, "utf8"));
  assert.equal(raw2.ns[ID], undefined);
  assert.equal(raw2.ns[ALICE]["topic:7"].data, "a");
  cleanup(dir);
});

/* ---------------------------------------------------------------- LRU */

test("T03 LRU 类别上限：topic 桶插 31 条 → 最旧被逐出，计数保持上限 30", () => {
  const c = createCommunityCache({ now: () => 1000 });
  for (let n = 1; n <= 31; n += 1) c.set(ID, "topic:" + n, n);
  assert.equal(c.get(ID, "topic:1").hit, false);
  assert.equal(c.get(ID, "topic:31").hit, true);
  assert.equal(c.stats(ID).byKind.topic, CONSTANTS.kindLimits.topic);
  assert.equal(c.stats().entries, 30);
});

test("T04 LRU 命中刷新：先 get(topic:1) 再插入第 31 条 → 逐出的是 topic:2 而非 topic:1", () => {
  const c = createCommunityCache({ now: () => 1000 });
  for (let n = 1; n <= 30; n += 1) c.set(ID, "topic:" + n, n);
  assert.equal(c.get(ID, "topic:1").hit, true);   // 命中刷新使用时间
  c.set(ID, "topic:31", 31);
  assert.equal(c.get(ID, "topic:1").hit, true);
  assert.equal(c.get(ID, "topic:2").hit, false);
  assert.equal(c.get(ID, "topic:31").hit, true);
});

test("T05 总量上限 maxEntries：跨类别、跨身份按全局最旧逐出", () => {
  const c = createCommunityCache({ now: () => 1000, maxEntries: 3 });
  c.set(ID, "topic:1", 1);
  c.set(ID, "list:all:updated:1", 2);
  c.set(ALICE, "topic:1", 3);
  assert.equal(c.stats().entries, 3);
  c.set(ALICE, "topic:2", 4);
  assert.equal(c.get(ID, "topic:1").hit, false);   // 全局最旧者出
  assert.equal(c.get(ID, "list:all:updated:1").hit, true);
  assert.equal(c.get(ALICE, "topic:1").hit, true);
  assert.equal(c.get(ALICE, "topic:2").hit, true);
  assert.equal(c.stats().entries, 3);
});

test("T23 comments 每帖上限：第 201 页逐出本帖最旧一页；另一帖计数不受影响", () => {
  const c = createCommunityCache({ now: () => 1000 });
  c.set(ID, "comments:9:1", "keep");
  for (let p = 1; p <= 200; p += 1) c.set(ID, "comments:7:" + p, p);
  c.set(ID, "comments:7:201", 201);
  assert.equal(c.get(ID, "comments:7:1").hit, false);
  assert.equal(c.get(ID, "comments:7:201").hit, true);
  assert.equal(c.get(ID, "comments:9:1").hit, true);
  assert.equal(c.stats().entries, CONSTANTS.kindLimits.comments + 1);
});

/* ---------------------------------------------------------------- 过期 */

test("T06 过期：假时钟拨过 ttl → fresh:false 但 hit:true 且 data 仍在（离线回退）", () => {
  const clock = fakeClock(1700000000000);
  const c = createCommunityCache({ now: clock.now });
  c.set(ID, "topic:7", { n: 7 }, { ttlMs: 1000 });
  clock.advance(999);
  assert.equal(c.get(ID, "topic:7").fresh, true);
  clock.advance(2);
  const got = c.get(ID, "topic:7");
  assert.equal(got.hit, true);
  assert.equal(got.fresh, false);
  assert.deepEqual(got.entry.data, { n: 7 });
  assert.equal(got.entry.ttlMs, 1000);
});

/* ---------------------------------------------------------------- ETag 与 apply 收口 */

test("T07 etagOf：返回写入时的 etag；无 etag/无条目/非法输入 → null", () => {
  const c = createCommunityCache({ now: () => 1000 });
  c.set(ID, "topic:7", 1, { etag: '"abc123"' });
  c.set(ID, "topic:8", 2);
  assert.equal(c.etagOf(ID, "topic:7"), '"abc123"');
  assert.equal(c.etagOf(ID, "topic:8"), null);
  assert.equal(c.etagOf(ID, "missing"), null);
  assert.equal(c.etagOf(null, "topic:7"), null);
  assert.equal(c.etagOf(ID, 42), null);
});

test("T08 304 收口：data 与 etag 不变、fetchedAt 刷新、lastError 清除；无缓存可续 → not_cached", () => {
  const clock = fakeClock(1000000);
  const c = createCommunityCache({ now: clock.now });
  c.set(ID, "topic:7", { n: 7 }, { etag: '"v1"', ttlMs: 500 });
  clock.advance(100);
  c.apply(ID, "topic:7", { ok: false, error: "rate_limited", resetAt: "1970-01-01T00:16:40.000Z" });
  clock.advance(1000);
  const before = c.get(ID, "topic:7").entry;
  assert.equal(before.lastError.error, "rate_limited");
  assert.deepEqual(c.apply(ID, "topic:7", { notModified: true }), { ok: true, notModified: true });
  const got = c.get(ID, "topic:7");
  assert.deepEqual(got.entry.data, { n: 7 });
  assert.equal(got.entry.etag, '"v1"');
  assert.ok(got.entry.fetchedAt > before.fetchedAt);
  assert.equal(got.entry.lastError, undefined);
  assert.equal(got.fresh, true);
  assert.deepEqual(c.apply(ID, "topic:404", { notModified: true }), { ok: false, error: "not_cached" });
});

test("T09 apply 200：request 形状取 data/headers.etag；listIssues 形状取 items/顶层 etag；其余形状 invalid_input", () => {
  const clock = fakeClock(1000000);
  const c = createCommunityCache({ now: clock.now });
  assert.deepEqual(c.apply(ID, "topic:7", { ok: true, status: 200, data: { n: 7 }, headers: { etag: '"v2"' } }), { ok: true });
  assert.deepEqual(c.get(ID, "topic:7").entry.data, { n: 7 });
  assert.equal(c.etagOf(ID, "topic:7"), '"v2"');
  assert.deepEqual(c.apply(ID, "list:all:updated:1", { ok: true, status: 200, items: [{ number: 1 }], etag: '"L1"', headers: {} }), { ok: true });
  assert.deepEqual(c.get(ID, "list:all:updated:1").entry.data, [{ number: 1 }]);
  assert.equal(c.etagOf(ID, "list:all:updated:1"), '"L1"');
  assert.deepEqual(c.apply(ID, "topic:9", { ok: true, topic: { n: 9 } }), { ok: false, error: "invalid_input" });
  assert.deepEqual(c.apply(ID, "topic:9", "boom"), { ok: false, error: "invalid_input" });
  assert.equal(c.get(ID, "topic:9").hit, false);
});

/* ---------------------------------------------------------------- 限流 / 断网不改写 */

test("T10 rate_limited：不改写数据、记 lastError/retryAt、entries 不变、stats().lastError 可见", () => {
  const clock = fakeClock(1000000);
  const c = createCommunityCache({ now: clock.now });
  c.set(ID, "topic:7", { n: 7 }, { etag: '"v1"' });
  clock.advance(5000);
  const r = c.apply(ID, "topic:7", { ok: false, error: "rate_limited", status: 429, resetAt: "1970-01-01T00:16:40.000Z" });
  assert.deepEqual(r, { ok: true, recorded: true, error: "rate_limited" });
  const got = c.get(ID, "topic:7");
  assert.deepEqual(got.entry.data, { n: 7 });
  assert.equal(got.entry.etag, '"v1"');
  assert.equal(got.entry.lastError.error, "rate_limited");
  assert.equal(got.entry.lastError.retryAt, "1970-01-01T00:16:40.000Z");
  assert.equal(got.entry.lastError.at, 1005000);
  assert.equal(c.stats().entries, 1);
  assert.equal(c.stats().lastError.error, "rate_limited");
  assert.equal(c.stats(ID).lastError.retryAt, "1970-01-01T00:16:40.000Z");
});

test("T11 network/timeout 等一切 ok:false：保留数据、记 lastError（无 resetAt → retryAt null）；无既有条目 → not_cached", () => {
  const clock = fakeClock(1000000);
  const c = createCommunityCache({ now: clock.now });
  c.set(ID, "topic:7", { n: 7 });
  c.apply(ID, "topic:7", { ok: false, error: "network" });
  let got = c.get(ID, "topic:7");
  assert.deepEqual(got.entry.data, { n: 7 });
  assert.equal(got.entry.lastError.error, "network");
  assert.equal(got.entry.lastError.retryAt, null);
  c.apply(ID, "topic:7", { ok: false, error: "timeout" });
  assert.equal(c.get(ID, "topic:7").entry.lastError.error, "timeout");
  assert.deepEqual(c.apply(ID, "topic:9", { ok: false, error: "network" }), { ok: false, error: "not_cached" });
  assert.equal(c.get(ID, "topic:9").hit, false);
  assert.equal(c.stats().entries, 1);
});

/* ---------------------------------------------------------------- 磁盘快照 */

test("T12 原子写：wx 临时文件 + rename、无残留、0600、快照形状 { v, ns }", async () => {
  const dir = tempDir();
  const cfs = countingFs(fs);
  const c = createCommunityCache({ dataPath: dir, fs: cfs, now: () => 1000 });
  c.set(ID, "topic:7", { n: 7 }, { etag: '"v1"' });
  const r = c.flush();
  assert.equal(r.ok, true);
  assert.ok(r.bytes > 0);
  assert.equal(cfs.calls.writeFileSync, 1);
  assert.equal(cfs.calls.renameSync, 1);
  const communityDir = path.join(dir, "community");
  assert.deepEqual(fs.readdirSync(communityDir), ["cache.json"]);
  /* win32：node 的 chmod 只影响写位，可写文件的 st.mode 恒为 0o666，0600 位断言只在 POSIX 成立（同 tests/theme-store.test.cjs 的惯例） */
  if (process.platform !== "win32") assert.equal(fs.statSync(c.cachePath).mode & 0o777, 0o600);
  const raw = JSON.parse(fs.readFileSync(c.cachePath, "utf8"));
  assert.equal(raw.v, CONSTANTS.schemaVersion);
  assert.equal(raw.ns[ID]["topic:7"].etag, '"v1"');
  cleanup(dir);
});

test("T13 同 tick 多次 set 只落一次盘：显式 flush 合并；微任务路径同样只写一次", async () => {
  const dir = tempDir();
  const cfs = countingFs(fs);
  const c = createCommunityCache({ dataPath: dir, fs: cfs, now: () => 1000 });
  c.set(ID, "topic:1", 1);
  c.set(ID, "topic:2", 2);
  c.set(ID, "topic:3", 3);
  assert.equal(c.flush().ok, true);
  assert.equal(cfs.calls.writeFileSync, 1);   // 三次 set 合并为一次落盘
  await new Promise((resolve) => setImmediate(resolve));   // 微任务已排空，不再补写
  assert.equal(cfs.calls.writeFileSync, 1);
  cleanup(dir);
});

test("T14 写合并（微任务路径）：不调 flush，等一拍后恰好落盘一次", async () => {
  const dir = tempDir();
  const cfs = countingFs(fs);
  const c = createCommunityCache({ dataPath: dir, fs: cfs, now: () => 1000 });
  c.set(ID, "topic:1", 1);
  c.set(ID, "topic:2", 2);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cfs.calls.writeFileSync, 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cfs.calls.writeFileSync, 1);   // 不定时、不重复落盘
  cleanup(dir);
});

test("T15 重启保留：新实例读回 data/etag/ttl 与新鲜度一致", async () => {
  const dir = tempDir();
  const clock = fakeClock(1000);
  const c1 = createCommunityCache({ dataPath: dir, now: clock.now });
  c1.set(ID, "topic:7", { n: 7 }, { etag: '"e1"', ttlMs: 60000 });
  c1.set(ALICE, "topic:7", { n: 77 });
  assert.equal(c1.flush().ok, true);
  clock.advance(60001);
  const c2 = createCommunityCache({ dataPath: dir, now: clock.now });
  const g = c2.get(ID, "topic:7");
  assert.equal(g.hit, true);
  assert.equal(g.fresh, false);   // ttl 已过，数据仍在
  assert.deepEqual(g.entry.data, { n: 7 });
  assert.equal(g.entry.etag, '"e1"');
  assert.equal(c2.get(ALICE, "topic:7").entry.data.n, 77);
  cleanup(dir);
});

test("T16 损坏恢复：坏 JSON / v 不符 / 结构错 → 空缓存且下一次写入覆盖为合法文件；单条目坏形状丢弃不抛", async () => {
  const dir = tempDir();
  const cachePath = path.join(dir, "community", "cache.json");
  // 坏 JSON → 空缓存；写入后覆盖为合法文件
  fs.mkdirSync(path.join(dir, "community"), { recursive: true });
  fs.writeFileSync(cachePath, "{not json", "utf8");
  let c = createCommunityCache({ dataPath: dir, now: () => 1000 });
  assert.equal(c.stats().entries, 0);
  c.set(ID, "topic:1", 1);
  assert.equal(c.flush().ok, true);
  let raw = JSON.parse(fs.readFileSync(cachePath, "utf8"));
  assert.equal(raw.v, CONSTANTS.schemaVersion);
  assert.equal(raw.ns[ID]["topic:1"].data, 1);
  // v 不符 → 空缓存；写入后 v 回到当前 schema
  fs.writeFileSync(cachePath, JSON.stringify({ v: 999, ns: { guest: {} } }), "utf8");
  c = createCommunityCache({ dataPath: dir, now: () => 1000 });
  assert.equal(c.stats().entries, 0);
  c.set(ID, "topic:2", 2);
  assert.equal(c.flush().ok, true);
  raw = JSON.parse(fs.readFileSync(cachePath, "utf8"));
  assert.equal(raw.v, CONSTANTS.schemaVersion);
  // ns 非对象 / 缺 ns → 空缓存
  fs.writeFileSync(cachePath, JSON.stringify({ v: 1, ns: 42 }), "utf8");
  assert.equal(createCommunityCache({ dataPath: dir, now: () => 1000 }).stats().entries, 0);
  fs.writeFileSync(cachePath, JSON.stringify({ v: 1 }), "utf8");
  assert.equal(createCommunityCache({ dataPath: dir, now: () => 1000 }).stats().entries, 0);
  // 单条目形状不符 → 仅丢弃该条，好条目照常加载；写入后坏条目不再出现
  fs.writeFileSync(cachePath, JSON.stringify({ v: 1, ns: { [ID]: {
    "topic:1": { ns: NS_GUEST, key: "topic:1", etag: null, data: 1, fetchedAt: 0, ttlMs: -5 },
    "topic:2": { ns: "wrong-ns", key: "topic:2", etag: null, data: 2, fetchedAt: 0, ttlMs: 100 },
    "topic:3": { ns: NS_GUEST, key: "topic:3", etag: null, data: 3, fetchedAt: 0, ttlMs: 100 },
    "topic:4": "not-an-object",
  } } }), "utf8");
  c = createCommunityCache({ dataPath: dir, now: () => 1000 });
  assert.equal(c.get(ID, "topic:1").hit, false);
  assert.equal(c.get(ID, "topic:2").hit, false);
  assert.equal(c.get(ID, "topic:3").hit, true);
  assert.equal(c.get(ID, "topic:4").hit, false);
  c.set(ID, "topic:5", 5);
  assert.equal(c.flush().ok, true);
  raw = JSON.parse(fs.readFileSync(cachePath, "utf8"));
  assert.equal(raw.ns[ID]["topic:3"].data, 3);
  assert.equal(raw.ns[ID]["topic:5"].data, 5);
  assert.equal(raw.ns[ID]["topic:1"], undefined);
  cleanup(dir);
});

test("T17 字节上限：超限 → 丢最旧直到达标；stats().bytes 不超上限；最新数据幸存", async () => {
  const dir = tempDir();
  const c = createCommunityCache({ dataPath: dir, now: () => 1000, maxBytes: 800 });
  c.set(ID, "topic:1", "x".repeat(200));
  c.set(ID, "topic:2", "y".repeat(200));
  c.set(ID, "topic:3", "z".repeat(200));
  const r = c.flush();
  assert.equal(r.ok, true);
  assert.ok(c.stats().bytes <= 800, "bytes=" + c.stats().bytes);
  assert.equal(c.get(ID, "topic:1").hit, false);   // 最旧者先丢
  assert.equal(c.get(ID, "topic:3").hit, true);    // 最新者幸存
  await c.flush();
  assert.ok(c.stats().bytes <= 800);
  cleanup(dir);
});

/* ---------------------------------------------------------------- invalidate / clearAll */

test("T18 invalidate 只清当前身份的桶（可按类别）；clearAll 清全部", async () => {
  const dir = tempDir();
  const c = createCommunityCache({ dataPath: dir, now: () => 1000 });
  c.set(ID, "list:all:updated:1", "g-list");
  c.set(ID, "topic:7", "g-topic");
  c.set(ALICE, "list:all:updated:1", "a-list");
  c.set(ALICE, "topic:7", "a-topic");
  assert.deepEqual(c.invalidate(ID, "list"), { ok: true, removed: 1 });
  assert.equal(c.get(ID, "list:all:updated:1").hit, false);
  assert.equal(c.get(ID, "topic:7").hit, true);
  assert.equal(c.get(ALICE, "list:all:updated:1").entry.data, "a-list");   // 另一身份不受影响
  assert.deepEqual(c.invalidate(ID, "reactions"), { ok: false, error: "invalid_input" });
  assert.deepEqual(c.invalidate(ID), { ok: true, removed: 1 });
  assert.equal(c.get(ID, "topic:7").hit, false);
  assert.equal(c.get(ALICE, "topic:7").hit, true);
  assert.deepEqual(c.clearAll(), { ok: true });
  assert.equal(c.stats().entries, 0);
  assert.equal(c.get(ALICE, "list:all:updated:1").hit, false);
  assert.equal(c.flush().ok, true);
  const raw = JSON.parse(fs.readFileSync(c.cachePath, "utf8"));
  assert.deepEqual(raw.ns, {});
  cleanup(dir);
});

/* ---------------------------------------------------------------- T069 写后失效（按键前缀） */

test("T069 invalidatePrefix：按键前缀定向失效（本身份桶）；其它身份不动；前缀非法 invalid_input；scope() 同绑、disposed 拒为 cancelled", async () => {
  const dir = tempDir();
  const clock = fakeClock(1000);
  const c = createCommunityCache({ dataPath: dir, now: clock.now });
  c.set(ID, "list:all:updated:1:50", "L1");
  c.set(ID, "list:open:created:1:50", "L2");
  c.set(ID, "topic:7", "T7");
  c.set(ID, "topic:70", "T70");
  c.set(ID, "comments:7:1:50:0", "C7");
  c.set(ID, "counts", "K");
  c.set(ALICE, "topic:7", "A7");
  /* 前缀 "topic:7" 同时命中 topic:7 与 topic:70（键名互为前缀时一并失效＝过量失效，无正确性影响）。 */
  assert.deepEqual(c.invalidatePrefix(ID, "topic:7"), { ok: true, removed: 2 });
  assert.equal(c.get(ID, "topic:7").hit, false);
  assert.equal(c.get(ID, "topic:70").hit, false);
  assert.equal(c.get(ID, "comments:7:1:50:0").entry.data, "C7", "非匹配前缀不动");
  assert.equal(c.get(ID, "list:all:updated:1:50").entry.data, "L1");
  assert.equal(c.get(ALICE, "topic:7").entry.data, "A7", "其它身份的桶不动");
  /* list: 前缀清两张列表页；counts 精确失效（前缀＝全名）；空集也回 ok、removed:0。 */
  assert.deepEqual(c.invalidatePrefix(ID, "list:"), { ok: true, removed: 2 });
  assert.deepEqual(c.invalidatePrefix(ID, "counts"), { ok: true, removed: 1 });
  assert.deepEqual(c.invalidatePrefix(ID, "list:"), { ok: true, removed: 0 });
  /* 非法前缀／非法身份结构化拒绝。 */
  for (const bad of [null, 42, "", "a\nb", "k".repeat(257), "__proto__"]) {
    assert.deepEqual(c.invalidatePrefix(ID, bad), { ok: false, error: "invalid_input" }, "prefix=" + JSON.stringify(bad));
  }
  assert.deepEqual(c.invalidatePrefix("bad id\n", "topic:"), { ok: false, error: "invalid_input" });
  /* 落盘生效：重建实例后已失效键不再出现、未失效键保留。 */
  assert.equal(c.flush().ok, true);
  const c2 = createCommunityCache({ dataPath: dir, now: clock.now });
  assert.equal(c2.get(ID, "topic:7").hit, false);
  assert.equal(c2.get(ID, "comments:7:1:50:0").entry.data, "C7");
  /* scope() 视图同绑；dispose 后写通道（含 invalidatePrefix）拒为 cancelled。 */
  const view = c2.scope(ID);
  assert.deepEqual(view.set("topic:8", "T8"), { ok: true });
  assert.deepEqual(view.invalidatePrefix("topic:"), { ok: true, removed: 1 });
  view.dispose();
  assert.deepEqual(view.invalidatePrefix("topic:"), { ok: false, error: "cancelled" });
  cleanup(dir);
});

/* ---------------------------------------------------------------- 输入合法性（结构化不抛、不改磁盘） */

test("T19 身份键/缓存键/meta 非法：结构化 invalid_input、不抛、零磁盘写入", async () => {
  const dir = tempDir();
  const cfs = countingFs(fs);
  const c = createCommunityCache({ dataPath: dir, fs: cfs, now: () => 1000 });
  c.set(ID, "topic:1", 1);
  assert.equal(c.flush().ok, true);
  const before = fs.readFileSync(c.cachePath, "utf8");
  const writesBefore = cfs.calls.writeFileSync;
  const badIds = [null, 42, "", "a\nb", "x\u0000y", "k".repeat(129), "__proto__", "constructor"];
  for (const id of badIds) {
    assert.deepEqual(c.set(id, "topic:1", 1), { ok: false, error: "invalid_input" }, "set id=" + JSON.stringify(id));
    assert.deepEqual(c.get(id, "topic:1"), { hit: false, error: "invalid_input" }, "get id=" + JSON.stringify(id));
    assert.deepEqual(c.apply(id, "topic:1", { ok: true, data: 1 }), { ok: false, error: "invalid_input" }, "apply id=" + JSON.stringify(id));
    assert.equal(c.etagOf(id, "topic:1"), null, "etagOf id=" + JSON.stringify(id));
    assert.deepEqual(c.invalidate(id), { ok: false, error: "invalid_input" }, "invalidate id=" + JSON.stringify(id));
    assert.deepEqual(c.stats(id), { ok: false, error: "invalid_input" }, "stats id=" + JSON.stringify(id));
    assert.deepEqual(c.scope(id), { ok: false, error: "invalid_input" }, "scope id=" + JSON.stringify(id));
  }
  const badKeys = [null, 42, "", "a\nb", "\u001f", "k".repeat(257), "__proto__"];
  for (const key of badKeys) {
    assert.deepEqual(c.set(ID, key, 1), { ok: false, error: "invalid_input" }, "set key=" + JSON.stringify(key));
    assert.deepEqual(c.get(ID, key), { hit: false, error: "invalid_input" }, "get key=" + JSON.stringify(key));
  }
  assert.deepEqual(c.set(ID, "topic:2", 1, { etag: 42 }), { ok: false, error: "invalid_input" });
  assert.deepEqual(c.set(ID, "topic:2", 1, { ttlMs: -1 }), { ok: false, error: "invalid_input" });
  assert.deepEqual(c.set(ID, "topic:2", 1, { unknown: 1 }), { ok: false, error: "invalid_input" });
  assert.deepEqual(c.set(ID, "topic:2", 1, "meta"), { ok: false, error: "invalid_input" });
  assert.deepEqual(c.flush(), { ok: true, clean: true });   // 全程未产生脏数据
  assert.equal(cfs.calls.writeFileSync, writesBefore);      // 磁盘零写入
  assert.equal(fs.readFileSync(c.cachePath, "utf8"), before);
  cleanup(dir);
});

test("T20 工厂选项校验：非法 options 抛 Error（编程错误）；未知键拒绝", () => {
  assert.throws(() => createCommunityCache("x"), Error);
  assert.throws(() => createCommunityCache({ dataPath: "" }), Error);
  assert.throws(() => createCommunityCache({ dataPath: "  " }), Error);
  assert.throws(() => createCommunityCache({ now: 42 }), Error);
  assert.throws(() => createCommunityCache({ maxBytes: -1 }), Error);
  assert.throws(() => createCommunityCache({ maxEntries: 1.5 }), Error);
  assert.throws(() => createCommunityCache({ version: "1" }), Error);
  assert.throws(() => createCommunityCache({ unknown: 1 }), Error);
});

/* ---------------------------------------------------------------- scope 视图 */

test("T21 scope()：绑定身份的视图与主接口行为一致；非法身份结构化拒绝", async () => {
  const dir = tempDir();
  const c = createCommunityCache({ dataPath: dir, now: () => 1000 });
  const view = c.scope(ALICE);
  assert.equal(view.ok, true);
  assert.equal(view.identityKey, ALICE);
  assert.deepEqual(view.set("topic:5", { v: 5 }, { etag: '"s1"' }), { ok: true });
  assert.deepEqual(c.set(ALICE, "topic:6", { v: 6 }), { ok: true });
  assert.equal(view.get("topic:6").entry.data.v, 6);       // 视图读到主接口写入的同桶数据
  assert.equal(c.get(ALICE, "topic:5").entry.data.v, 5);   // 主接口读到视图写入
  assert.equal(view.get("topic:5").fresh, true);
  assert.equal(view.etagOf("topic:5"), '"s1"');
  assert.deepEqual(view.apply("topic:5", { notModified: true }), { ok: true, notModified: true });
  assert.deepEqual(view.invalidate("topic"), { ok: true, removed: 2 });
  assert.equal(c.get(ALICE, "topic:5").hit, false);
  c.set(ID, "topic:5", "g");
  assert.equal(c.get(ID, "topic:5").entry.data, "g");      // 其它身份不受视图 invalidate 影响
  assert.equal(c.flush().ok, true);
  cleanup(dir);
});

/* ---------------------------------------------------------------- 与 GitHub 客户端协作（首开缓存后同步） */

test("T22 与 GitHub 客户端协作：首次 200 写入；第二次带 If-None-Match、304 保留；第三次断网仍可离线读", async () => {
  const dir = tempDir();
  const clock = fakeClock(1700000000000);
  const calls = [];
  const transport = (req) => {
    calls.push({ path: req.path, headers: req.headers });
    if (calls.length === 3) return Promise.reject(new Error("offline"));
    if (calls.length === 2) return Promise.resolve({ status: 304, headers: {}, body: Buffer.alloc(0) });
    return Promise.resolve({
      status: 200,
      headers: { etag: '"v1"' },
      body: Buffer.from(JSON.stringify({ number: 7, title: "话题7" })),
    });
  };
  const client = gh.createGithubClient({ transport: transport, now: clock.now });
  const c = createCommunityCache({ dataPath: dir, now: clock.now });
  const view = c.scope(ID);
  const key = "topic:7";
  // 首开：200 → 写入 data 与 etag
  const r1 = await client.request({ endpoint: "issue", number: 7 });
  assert.equal(r1.ok, true);
  assert.equal(r1.notModified, undefined);
  assert.deepEqual(view.apply(key, r1), { ok: true });
  assert.equal(calls[0].headers["If-None-Match"], undefined);
  const first = view.get(key);
  assert.equal(first.fresh, true);
  assert.deepEqual(first.entry.data, { number: 7, title: "话题7" });
  assert.equal(first.entry.etag, '"v1"');
  // 同步：条件请求 → 304 → 数据保留、fetchedAt 刷新
  clock.advance(60000);
  const before = view.get(key).entry;
  const r2 = await client.request({ endpoint: "issue", number: 7, etag: view.etagOf(key) });
  assert.equal(calls[1].headers["If-None-Match"], '"v1"');
  assert.equal(r2.notModified, true);
  assert.deepEqual(view.apply(key, r2), { ok: true, notModified: true });
  const after = view.get(key).entry;
  assert.deepEqual(after.data, before.data);
  assert.equal(after.etag, '"v1"');
  assert.ok(after.fetchedAt > before.fetchedAt);
  // 断网：transport 抛错 → 数据未被改写，仍可离线回退读取
  clock.advance(60000);
  const r3 = await client.request({ endpoint: "issue", number: 7, etag: view.etagOf(key) });
  assert.equal(r3.ok, false);
  assert.equal(r3.error, "network");
  assert.deepEqual(view.apply(key, r3), { ok: true, recorded: true, error: "network" });
  const offline = view.get(key);
  assert.equal(offline.hit, true);
  assert.deepEqual(offline.entry.data, { number: 7, title: "话题7" });
  assert.equal(offline.entry.etag, '"v1"');
  assert.equal(offline.entry.lastError.error, "network");
  assert.equal(offline.entry.lastError.retryAt, null);
  assert.equal(c.stats(ID).entries, 1);
  assert.equal(c.stats().lastError.error, "network");
  assert.equal(c.flush().ok, true);
  cleanup(dir);
});

/* ---------------------------------------------------------------- 内存模式与 stats */

test("T24 纯内存模式：零磁盘 IO，flush 返回 memory；byKind 三类计数正确", () => {
  const cfs = countingFs(fs);
  const c = createCommunityCache({ fs: cfs, now: () => 1000 });
  c.set(ID, "list:all:updated:1", []);
  c.set(ID, "list:all:updated:2", []);
  c.set(ID, "topic:7", {});
  c.set(ALICE, "comments:7:1", []);
  assert.deepEqual(c.flush(), { ok: true, memory: true });
  assert.equal(cfs.calls.writeFileSync, 0);
  assert.equal(c.cachePath, null);
  const all = c.stats();
  assert.equal(all.entries, 4);
  assert.equal(all.byKind.list, 2);
  assert.equal(all.byKind.topic, 1);
  assert.equal(all.byKind.comments, 1);
  assert.equal(all.lastError, null);
});

/* ---------------------------------------------------------------- 静态守卫 */

test("T25 静态守卫：无仓库字面量（仓库段取自 CONSTANTS）、无定时器/eval/子进程/env/参考仓库痕迹", () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  for (const banned of ["ByteRax", "zcode-token-usage-statusbar", "github.com", "#161", "antigravity",
    "setInterval(", "setTimeout(", "eval(", "new Function(", "child_process", "process.env",
    'require("http")', "shell: true", "fetch("]) {
    assert.ok(!source.includes(banned), "community-cache.cjs 不得出现: " + banned);
  }
  assert.ok(source.includes('require("./community-github.cjs")'), "命名空间仓库段必须取自 community-github 的 CONSTANTS");
  assert.ok(source.includes("ghConstants.repoOwner") && source.includes("ghConstants.repoName"));
  assert.equal(CONSTANTS.schemaVersion, 1);
  assert.equal(CONSTANTS.defaultMaxBytes, 10 * 1024 * 1024);
  assert.equal(CONSTANTS.defaultMaxEntries, 300);
  assert.deepEqual(CONSTANTS.kindLimits, { list: 20, topic: 30, comments: 200 });
});

/* T036 追加（A10 复核 T035 的 F1 回归，归属本文件）：isRepoUrl 必须拒绝点段路径穿越——
 * 原始点段、百分号编码点（单双编码、任意大小写）、编码斜杠变体一律 false；正常仓内路径
 * 与查询/片段不受影响。F1 修复在 community-github.cjs 的 isRepoUrl，本租约 own 范围。 */
test("T26 F1 回归：isRepoUrl 点段穿越拒绝矩阵；正常仓内路径仍通过", () => {
  const WEB_PREFIX = "https://github.com/" + gh.CONSTANTS.repoOwner + "/" + gh.CONSTANTS.repoName + "/";
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "issues/7"), true);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "issues/7#comment-1"), true);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "issues/7?page=2#comments"), true);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "pulls/9"), true);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "../../other/repo"), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "%2e%2e/x"), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "%2E%2E/"), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "a/..%2fb"), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "./issues/7"), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "%2e/x"), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + ".%2e/other"), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "%252e%252e/other"), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "x/../issues/7"), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "x/./y"), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "issues/7/.."), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "issues/7/."), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + ".."), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "..%2fother"), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "..%2F..%2Fother"), false);
});
