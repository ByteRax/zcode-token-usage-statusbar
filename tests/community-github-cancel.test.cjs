"use strict";
// T038 去重与取消回归（specs/community.md §8「同键共享在途请求；切帖用 generation 丢弃过期结果；
// 关闭实例注销引用并取消无订阅请求」、§10「所有监听器／请求必须支持释放」、契约 §4.4/§6）：
// createRequestPool 同键共享在途（transport 只发一次、失败不缓存、settle 清键零泄漏）、
// createGeneration 代次令牌（next/isCurrent/guard——A 慢 B 快不覆盖、迟到结果不写缓存）、
// createReadScope 实例读会话（track/subscribe/unsubscribe/dispose——无订阅取消、有订阅不取消、
// status 归零、dispose 后新请求不受影响）、缓存协作（set/apply 的 generation 守卫过期不落盘、
// scope().dispose() 数据保留、离线退避本地拒绝的 gateState/offline 映射与网络文案）、
// formatReset 时区偏移（缺省 UTC 不变）、客户端读方法 generation 集成、静态守卫。
// 全部注入可挂起/脚本化 transport 与假时钟，零真实网络、零真实定时等待。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PLUGIN_DIR = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const GH_PATH = path.join(PLUGIN_DIR, "community-github.cjs");
const CACHE_PATH = path.join(PLUGIN_DIR, "community-cache.cjs");
const gh = require(GH_PATH);
const { createRequestPool, createGeneration, createReadScope, createGithubClient,
  createRateGate, classifyFailure, formatReset } = gh;
const { createCommunityCache } = require(CACHE_PATH);

/* ---------------------------------------------------------------- 测试工具 */

const T0 = 1000000;   // 假时钟起点（epoch ms）；1e6+5min → UTC 00:21:40，HH:MM 断言用
const ID = "guest";

// 可手工放行的挂起 transport：每个请求的 settle 由测试显式控制（A 慢 B 快用）。
function hangingTransport() {
  const calls = [];
  const pending = [];
  const transport = (req) => {
    calls.push({ path: req.path, headers: req.headers });
    return new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
    });
  };
  transport.calls = calls;
  transport.pending = pending;
  return transport;
}

// 立即按脚本回放的 transport：handler(req, 第几次调用) 返回 Promise（本地拒绝零调用用）。
function scriptedTransport(handler) {
  const calls = [];
  const transport = (req) => {
    calls.push({ path: req.path, headers: req.headers });
    return handler(req, calls.length);
  };
  transport.calls = calls;
  return transport;
}

function okIssues() {
  return { status: 200, headers: {}, body: Buffer.from("[]") };
}

function issueBody(number) {
  return Buffer.from(JSON.stringify({ number: number, title: "t" + number, state: "open" }));
}

function networkError() {
  return Promise.reject(Object.assign(new Error("offline"), { code: "network" }));
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "t038-cancel-"));
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* 尽力清理 */ }
}

/* ---------------------------------------------------------------- 同键共享在途请求（卡面①②③） */

test("T01 pool 同键并发 5 次：transport 只调 1 次、5 个结果引用相等；settle 后 size 归零", async () => {
  const pool = createRequestPool();
  let calls = 0;
  const shared = { items: [1, 2, 3] };
  const fns = [];
  for (let i = 0; i < 5; i += 1) {
    fns.push(pool.run("list:all:updated:1", () => {
      calls += 1;
      return Promise.resolve(i === 0 ? shared : { items: "不应被采用" });
    }));
  }
  assert.equal(calls, 0);          // fn 在微任务里执行，未 flush 前零调用
  assert.equal(pool.has("list:all:updated:1"), true);
  const values = await Promise.all(fns);
  assert.equal(calls, 1);          // 后来者全部挂到同一个 Promise
  assert.ok(values.every((v) => v === shared), "5 个等待者拿到同一引用");
  assert.equal(pool.size(), 0);    // settle 后在途表清键（无泄漏）
  assert.equal(pool.has("list:all:updated:1"), false);
});

test("T02 pool 失败不缓存：第一次 reject 后第二次 run 重新请求", async () => {
  const pool = createRequestPool();
  let calls = 0;
  const p1 = pool.run("topic:7", () => {
    calls += 1;
    return Promise.reject(new Error("boom"));
  });
  await assert.rejects(p1, /boom/);
  assert.equal(pool.size(), 0);    // 失败同样清键
  const p2 = pool.run("topic:7", () => {
    calls += 1;
    return Promise.resolve("second");
  });
  assert.equal(await p2, "second");
  assert.equal(calls, 2);
});

test("T03 pool.run 非法输入：rejected Promise（code=invalid_input），绝不同步抛", async () => {
  const pool = createRequestPool();
  await assert.rejects(pool.run("", () => {}), (e) => e.code === "invalid_input");
  await assert.rejects(pool.run(42, () => {}), (e) => e.code === "invalid_input");
  await assert.rejects(pool.run("k", "not-a-fn"), (e) => e.code === "invalid_input");
  assert.equal(pool.size(), 0);
});

/* ---------------------------------------------------------------- generation：A 慢 B 快不覆盖（卡面④⑤⑥） */

test("T04 A 慢 B 快：切帖 next() 后 B 结果生效、A 的迟到结果被丢弃为 cancelled", async () => {
  const gen = createGeneration();
  const tokenA = gen.next();
  const transport = hangingTransport();
  const client = createGithubClient({ transport });
  const promiseA = client.request({ endpoint: "issue", number: 7, generation: tokenA });
  gen.next();                       // 切帖
  const tokenB = gen.next();
  const promiseB = client.request({ endpoint: "issue", number: 7, generation: tokenB });
  assert.equal(transport.calls.length, 2);
  const response = { status: 200, headers: {}, body: issueBody(7) };
  transport.pending[0].resolve(response);
  transport.pending[1].resolve(response);
  const [ra, rb] = await Promise.all([promiseA, promiseB]);
  assert.equal(rb.ok, true);                       // B（当前代）生效
  assert.equal(rb.data.number, 7);
  assert.deepEqual(ra, { ok: false, error: "cancelled" });   // A（旧代）迟到即丢
});

test("T05 迟到的 A 不写入缓存：apply 带过期 generation 被拒、条目保持 B 之前的有效值", async () => {
  const gen = createGeneration();
  const tokenA = gen.next();
  const cache = createCommunityCache({ now: () => T0 });
  assert.deepEqual(cache.set(ID, "topic:7", { v: "b" }), { ok: true });   // B 之前的有效值
  gen.next();                       // A 的令牌过期
  const tokenB = gen.next();
  // 迟到的 A 结果带过期令牌 apply → 拒绝、不落盘、不改条目
  assert.deepEqual(
    cache.apply(ID, "topic:7", { ok: true, data: { v: "a" }, headers: { etag: '"a"' } }, { generation: tokenA }),
    { ok: false, error: "cancelled" });
  const got = cache.get(ID, "topic:7");
  assert.deepEqual(got.entry.data, { v: "b" });
  assert.equal(got.entry.etag, null);
  // 当前代次写入成功
  assert.deepEqual(
    cache.apply(ID, "topic:7", { ok: true, data: { v: "c" }, headers: { etag: '"c"' } }, { generation: tokenB }),
    { ok: true });
  assert.deepEqual(cache.get(ID, "topic:7").entry.data, { v: "c" });
  // set 同样受守卫：过期代次不落盘
  assert.deepEqual(cache.set(ID, "topic:7", { v: "stale" }, { generation: tokenA }), { ok: false, error: "cancelled" });
  assert.deepEqual(cache.get(ID, "topic:7").entry.data, { v: "c" });
});

test("T06 guard：已过期令牌的同步结果也丢弃；当前令牌透传；完成时才过期同样丢弃；rejection 按代次收口", async () => {
  const gen = createGeneration();
  const stale = gen.next();
  gen.next();                                        // stale 已过期
  assert.equal(gen.isCurrent(stale), false);
  assert.deepEqual(await gen.guard(stale, Promise.resolve({ ok: true, v: "late" })),
    { ok: false, error: "cancelled" });              // 同步（已解决）结果同样丢弃
  const current = gen.next();
  assert.equal(gen.isCurrent(current), true);
  assert.deepEqual(await gen.guard(current, Promise.resolve({ ok: true, v: 1 })), { ok: true, v: 1 });
  // 完成时才过期：挂起 → 切代 → 放行
  const token = gen.next();
  let release;
  const gate = gen.guard(token, new Promise((r) => { release = r; }));
  gen.next();
  release({ ok: true, v: "late" });
  assert.deepEqual(await gate, { ok: false, error: "cancelled" });
  // 当前令牌：rejection 原样透传
  const cur = gen.next();
  await assert.rejects(gen.guard(cur, Promise.reject(new Error("real-failure"))), /real-failure/);
  // 过期令牌：rejection 被收口为 cancelled（不外抛）
  const stale2 = gen.next();
  const swallowed = gen.guard(stale2, Promise.reject(new Error("late-failure")));
  gen.next();
  assert.deepEqual(await swallowed, { ok: false, error: "cancelled" });
  // 令牌自证：token.isCurrent() 与 gen.isCurrent(token) 一致
  const t = gen.next();
  assert.equal(t.isCurrent(), true);
  gen.next();
  assert.equal(t.isCurrent(), false);
});

/* ---------------------------------------------------------------- 客户端读方法 generation 集成 */

test("T07 客户端集成：getTopic 聚合完成时过期整包丢弃；listIssues 发出前已过期零请求；守卫形状非法 invalid_input", async () => {
  const gen = createGeneration();
  const tokenA = gen.next();
  const transport = hangingTransport();
  const client = createGithubClient({ transport });
  const pending = client.getTopic({ issue: 7, generation: tokenA });
  gen.next();                        // 切帖后再放行 A 的响应
  transport.pending[0].resolve({ status: 200, headers: {}, body: issueBody(7) });
  assert.deepEqual(await pending, { ok: false, error: "cancelled" });
  assert.equal(transport.calls.length, 1);
  // 当前代次的 getTopic 正常生效
  const tokenB = gen.next();
  const okPending = client.getTopic({ issue: 7, generation: tokenB });
  transport.pending[1].resolve({ status: 200, headers: {}, body: issueBody(7) });
  const okResult = await okPending;
  assert.equal(okResult.ok, true);
  assert.equal(okResult.topic.number, 7);
  assert.equal(okResult.links.original.endsWith("/issues/7"), true);
  // 发出前已过期：零请求、零预算
  const staleToken = gen.next();
  gen.next();
  const zero = await client.listIssues({ generation: staleToken });
  assert.deepEqual(zero, { ok: false, error: "cancelled" });
  assert.equal(transport.calls.length, 2);
  // 守卫形状非法（非令牌/非 {isCurrent()}）→ invalid_input 且零请求
  assert.deepEqual(await client.request({ endpoint: "issues", generation: 42 }), { ok: false, error: "invalid_input" });
  assert.deepEqual(await client.listIssues({ generation: {} }), { ok: false, error: "invalid_input" });
  assert.deepEqual(await client.listComments({ issue: 7, kind: "issue", generation: "x" }), { ok: false, error: "invalid_input" });
  assert.deepEqual(await client.getTopic({ issue: 7, generation: 7 }), { ok: false, error: "invalid_input" });
  assert.equal(transport.calls.length, 2);
});

/* ---------------------------------------------------------------- 实例读会话（createReadScope，卡面⑦⑧⑨） */

test("T08 readScope dispose：无订阅的在途请求被取消（结果到达即丢弃）、有订阅的正常完成；引用表清空、status 归零", async () => {
  const scope = createReadScope();
  assert.deepEqual(scope.subscribe("topic:9"), { ok: true });
  let releaseA, releaseB;
  const subscribed = scope.track(new Promise((r) => { releaseA = r; }), { key: "topic:9" });
  const unsubscribed = scope.track(new Promise((r) => { releaseB = r; }));
  assert.deepEqual(scope.status(), { disposed: false, inFlight: 2, subscribers: 1 });
  const done = scope.dispose();
  assert.deepEqual(done, { ok: true, cancelled: 1, aborted: 0 });   // 只有无订阅者被取消
  assert.deepEqual(scope.status(), { disposed: true, inFlight: 0, subscribers: 0 });   // 引用表清空、归零
  releaseA({ ok: true, data: "A" });
  releaseB({ ok: true, data: "B" });
  assert.deepEqual(await subscribed, { ok: true, data: "A" });      // 有订阅：继续并正常完成
  assert.deepEqual(await unsubscribed, { ok: false, error: "cancelled" });   // 无订阅：结果被丢弃
});

test("T09 dispose 后新请求不受影响：track 一律透传、不再登记", async () => {
  const scope = createReadScope();
  scope.dispose();
  assert.deepEqual(await scope.track(Promise.resolve({ ok: true, data: 1 })), { ok: true, data: 1 });
  assert.deepEqual(scope.status(), { disposed: true, inFlight: 0, subscribers: 0 });
  assert.deepEqual(await scope.track(Promise.reject(new Error("still-thrown"))).catch((e) => e.message),
    "still-thrown");   // 透传的失败也原样保留（未被 cancelled 改写）
});

test("T10 track 非 Promise 值不抛：原样收口为 resolved Promise", async () => {
  const scope = createReadScope();
  assert.equal(await scope.track(42), 42);
  assert.equal(await scope.track("x"), "x");
  assert.equal(await scope.track(null), null);
  assert.equal(await scope.track(undefined), undefined);
  assert.deepEqual(scope.status(), { disposed: false, inFlight: 0, subscribers: 0 });
});

test("T11 readScope 结构化收口：subscribe 键校验与 dispose 后拒绝；abort 钩子只对无订阅请求调用", async () => {
  const scope = createReadScope();
  assert.deepEqual(scope.subscribe(""), { ok: false, error: "invalid_input" });
  assert.deepEqual(scope.subscribe(42), { ok: false, error: "invalid_input" });
  assert.deepEqual(scope.unsubscribe("topic:1"), { ok: true });
  let aborts = 0;
  const never = new Promise(() => { });
  scope.track(never, { abort: () => { aborts += 1; } });   // 无 key → 无订阅
  assert.deepEqual(scope.dispose(), { ok: true, cancelled: 1, aborted: 1 });
  assert.equal(aborts, 1);                     // transport 级取消钩子被调用
  assert.deepEqual(scope.subscribe("topic:2"), { ok: false, error: "cancelled" });
  // 有订阅者不被 abort（共享请求继续）
  const scope2 = createReadScope();
  assert.deepEqual(scope2.subscribe("k"), { ok: true });
  let aborts2 = 0;
  let release;
  const protectedEntry = scope2.track(new Promise((r) => { release = r; }), { key: "k", abort: () => { aborts2 += 1; } });
  assert.deepEqual(scope2.dispose(), { ok: true, cancelled: 0, aborted: 0 });
  assert.equal(aborts2, 0);
  release({ ok: true });
  assert.deepEqual(await protectedEntry, { ok: true });
});

/* ---------------------------------------------------------------- pool × generation 协作（卡面⑪） */

test("T12 代次守卫与 pool 协作：同键共享请求在代次切换后，旧代订阅者拿到 cancelled、新代订阅者拿到真实结果", async () => {
  const pool = createRequestPool();
  const gen = createGeneration();
  const token1 = gen.next();
  let calls = 0;
  let release;
  const shared = pool.run("topic:7", () => {
    calls += 1;
    return new Promise((r) => { release = r; });
  });
  await flushMicrotasks();
  const oldSubscriber = gen.guard(token1, shared);
  const token2 = gen.next();          // 切帖
  const newSubscriber = gen.guard(token2, shared);   // 同键共享：新代订阅者挂同一个在途 Promise
  assert.ok(oldSubscriber !== shared && newSubscriber !== shared);
  release({ ok: true, data: { number: 7 } });
  assert.deepEqual(await oldSubscriber, { ok: false, error: "cancelled" });
  assert.deepEqual(await newSubscriber, { ok: true, data: { number: 7 } });
  assert.equal(calls, 1);             // transport 只发一次
  assert.equal(pool.size(), 0);
});

/* ---------------------------------------------------------------- 缓存协作（卡面⑩） */

test("T13 cache scope().dispose()：磁盘数据保留、本视图写通道拒为 cancelled、读保留、幂等", async () => {
  const dir = tempDir();
  try {
    const cache = createCommunityCache({ dataPath: dir, now: () => T0 });
    const view = cache.scope("guest");
    assert.deepEqual(view.set("topic:5", { v: 5 }, { etag: '"e5"' }), { ok: true });
    const snapshotPath = path.join(dir, "community", "cache.json");
    assert.deepEqual(cache.flush(), { ok: true, bytes: Buffer.byteLength(fs.readFileSync(snapshotPath)) });
    const rawBefore = fs.readFileSync(snapshotPath);
    assert.deepEqual(view.dispose(), { ok: true, disposed: true });
    assert.deepEqual(view.dispose(), { ok: true, disposed: true });   // 幂等
    // 磁盘数据原样保留
    assert.deepEqual(fs.readFileSync(snapshotPath), rawBefore);
    // 读保留（离线回退），写通道与失效拒为 cancelled
    assert.equal(view.get("topic:5").hit, true);
    assert.deepEqual(view.get("topic:5").entry.data, { v: 5 });
    assert.equal(view.etagOf("topic:5"), '"e5"');
    assert.deepEqual(view.set("topic:6", { v: 6 }), { ok: false, error: "cancelled" });
    assert.deepEqual(view.apply("topic:5", { ok: true, data: { v: "x" } }), { ok: false, error: "cancelled" });
    assert.deepEqual(view.invalidate(), { ok: false, error: "cancelled" });
    assert.equal(view.get("topic:5").hit, true);   // 被拒的写没有 touching 数据
    // 主接口不受影响：同身份仍可读写
    assert.deepEqual(cache.set("guest", "topic:7", { v: 7 }), { ok: true });
    assert.equal(cache.get("guest", "topic:7").entry.data.v, 7);
    assert.deepEqual(cache.flush().ok, true);
  } finally {
    cleanup(dir);
  }
});

test("T14 cache scope：dispose 后主接口写入对视图可见；视图写通道之外的能力保持", async () => {
  const cache = createCommunityCache({ now: () => T0 });
  const view = cache.scope("user:alice");
  assert.deepEqual(view.set("topic:1", { v: 1 }), { ok: true });
  view.dispose();
  assert.deepEqual(cache.set("user:alice", "topic:2", { v: 2 }), { ok: true });
  assert.equal(view.get("topic:2").entry.data.v, 2);   // 视图读覆盖主接口新写
  assert.equal(view.etagOf("topic:1"), null);
  assert.deepEqual(cache.invalidate("user:alice"), { ok: true, removed: 2 });
  assert.deepEqual(view.get("topic:1"), { hit: false });   // 主接口整桶清除后视图读也 miss（数据层共享）
});

test("T15 缓存 set/apply 的 generation 守卫：形状非法 invalid_input；304 与错误三态过期全拒、不改条目", async () => {
  let t = T0;
  const clock = () => t;
  const cache = createCommunityCache({ now: clock });
  const gen = createGeneration();
  const stale = gen.next();
  assert.deepEqual(cache.set(ID, "topic:1", { n: 1 }), { ok: true });
  // 形状非法 → invalid_input（不落盘不抛）
  assert.deepEqual(cache.set(ID, "topic:2", { n: 2 }, { generation: 42 }), { ok: false, error: "invalid_input" });
  assert.deepEqual(cache.set(ID, "topic:2", { n: 2 }, { generation: { nope: 1 } }), { ok: false, error: "invalid_input" });
  assert.deepEqual(cache.apply(ID, "topic:1", { ok: true, data: { n: 9 } }, { generation: "x" }), { ok: false, error: "invalid_input" });
  assert.deepEqual(cache.get(ID, "topic:2"), { hit: false });   // 非法 meta 未写入
  gen.next();                        // stale 过期
  t = T0 + 5000;
  // 304：过期代次不刷新新鲜窗
  assert.deepEqual(cache.apply(ID, "topic:1", { notModified: true }, { generation: stale }), { ok: false, error: "cancelled" });
  assert.equal(cache.get(ID, "topic:1").entry.fetchedAt, T0);
  // 错误三态：过期代次不记 lastError
  assert.deepEqual(cache.apply(ID, "topic:1", { ok: false, error: "rate_limited", resetAt: new Date(T0 + 60000).toISOString() },
    { generation: stale }), { ok: false, error: "cancelled" });
  assert.equal(cache.get(ID, "topic:1").retryAt, null);
  // 覆盖写：过期代次不改数据
  assert.deepEqual(cache.apply(ID, "topic:1", { ok: true, data: { n: 9 } }, { generation: stale }), { ok: false, error: "cancelled" });
  assert.deepEqual(cache.get(ID, "topic:1").entry.data, { n: 1 });
  // 当前代次三态照常
  const current = gen.next();
  assert.deepEqual(cache.apply(ID, "topic:1", { notModified: true }, { generation: current }), { ok: true, notModified: true });
  assert.equal(cache.get(ID, "topic:1").entry.fetchedAt, T0 + 5000);
});

/* ---------------------------------------------------------------- T037 观察①：离线退避本地拒绝不再误报限流（卡面⑫） */

test("T16 gateState：离线退避的本地拒绝带 gateState=offline 且 classify 映射 offline；限流/预算仍是 rate_limited 形态", async () => {
  const transport = scriptedTransport((req, n) => (n === 1
    ? networkError()
    : Promise.resolve(okIssues())));
  const gate = createRateGate({ now: () => T0 });
  const client = createGithubClient({ transport, now: () => T0, rateGate: gate });
  await client.listIssues();          // 真实网络失败 → 退避 1s（state=offline）
  const local = await client.listIssues();   // 退避期内：本地拒绝、零请求
  assert.equal(local.ok, false);
  assert.equal(local.error, "rate_limited");   // T037 T14 冻结口径：error 字段保持 rate_limited
  assert.equal(local.local, true);
  assert.equal(local.gateState, "offline");    // 新增：闸门态标明断网退避
  assert.equal(local.retryAt, T0 + 1000);
  assert.equal(transport.calls.length, 1);
  const verdict = classifyFailure(local);
  assert.deepEqual([verdict.kind, verdict.textKey, verdict.retryable, verdict.keepCache, verdict.gateState],
    ["offline", "offline", true, true, "offline"]);   // 分类与文案不再误报限流
  // 预算耗尽的本地拒绝：gateState=budget、分类仍 limited（T037 T13 冻结口径）
  const gate2 = createRateGate({ now: () => T0 });
  for (let i = 0; i < 10; i += 1) gate2.tryAcquire("read");
  const transport2 = scriptedTransport(() => Promise.resolve(okIssues()));
  const client2 = createGithubClient({ transport: transport2, now: () => T0, rateGate: gate2 });
  const budget = await client2.listIssues();
  assert.equal(budget.error, "rate_limited");
  assert.equal(budget.gateState, "budget");
  assert.equal(transport2.calls.length, 0);
  assert.equal(classifyFailure(budget).kind, "limited");
  assert.equal(classifyFailure(budget).gateState, "budget");
  // 服务端限流窗口的本地拒绝：gateState=limited
  const gate3 = createRateGate({ now: () => T0 });
  gate3.noteLimited({ headers: { "retry-after": "30" } });
  const transport3 = scriptedTransport(() => Promise.resolve(okIssues()));
  const client3 = createGithubClient({ transport: transport3, now: () => T0, rateGate: gate3 });
  const limited = await client3.listIssues();
  assert.equal(limited.error, "rate_limited");
  assert.equal(limited.gateState, "limited");
  assert.equal(transport3.calls.length, 0);
  assert.equal(classifyFailure(limited).kind, "limited");
  assert.equal(classifyFailure(limited).gateState, "limited");
  // 5xx 退避的本地拒绝：gateState=backoff
  const gate4 = createRateGate({ now: () => T0 });
  gate4.noteFailure("server");
  const transport4 = scriptedTransport(() => Promise.resolve(okIssues()));
  const client4 = createGithubClient({ transport: transport4, now: () => T0, rateGate: gate4 });
  const backoff = await client4.listIssues();
  assert.equal(backoff.gateState, "backoff");
  // 服务端真实 rate_limited 结果不带 gateState（T031 形状不变），分类 gateState 归 limited
  assert.equal(classifyFailure({ ok: false, error: "rate_limited", status: 429 }).gateState, "limited");
});

test("T17 离线退避的本地拒绝入缓存：lastError 记 offline、retryText 显示网络文案（zh/en）而非限流", async () => {
  const transport = scriptedTransport((req, n) => (n === 1
    ? networkError()
    : Promise.resolve(okIssues())));
  const gate = createRateGate({ now: () => T0 });
  const client = createGithubClient({ transport, now: () => T0, rateGate: gate });
  const cache = createCommunityCache({ now: () => T0 });
  const view = cache.scope(ID);
  view.set("topic:7", { n: 7 });
  await client.listIssues();          // 网络失败 → 退避（retryAt=T0+1000）
  const local = await client.listIssues();   // 退避期内本地拒绝（gateState=offline）
  assert.deepEqual(view.apply("topic:7", local), { ok: true, recorded: true, error: "offline" });
  const got = view.get("topic:7");
  assert.deepEqual(got.entry.data, { n: 7 });        // 数据保留
  assert.equal(got.retryAt, new Date(T0 + 1000).toISOString());
  assert.equal(got.retryText, "网络不可用，1 秒后恢复");   // 网络文案（不再误报「限流」）
  assert.equal(view.get("topic:7", { lang: "en" }).retryText, "network unavailable, retry in 1s");
  assert.equal(cache.stats().retryText, "网络不可用，1 秒后恢复");
  // 退避到期（把时钟拨到 retryAt）→ 真实请求成功 → 条目 lastError 清除
  const gate2 = createRateGate({ now: () => T0 + 1000 });
  const transport2 = scriptedTransport(() => Promise.resolve(okIssues()));
  const client2 = createGithubClient({ transport: transport2, now: () => T0 + 1000, rateGate: gate2 });
  const recovered = await client2.listIssues();
  assert.equal(recovered.ok, true);
  const cache2 = createCommunityCache({ now: () => T0 + 1000 });
  const view2 = cache2.scope(ID);
  view2.set("topic:7", { n: 7 });
  view2.apply("topic:7", local);      // 先记离线失败
  assert.deepEqual(view2.apply("topic:7", recovered), { ok: true });
  assert.equal(view2.get("topic:7").retryAt, null);
  assert.equal(view2.get("topic:7").retryText, null);
});

/* ---------------------------------------------------------------- T037 观察②：formatReset 时区偏移（卡面⑬） */

test("T18 formatReset 时区偏移：UTC+8 钟面正确、缺省仍为 UTC、跨午夜无负数、非法偏移回 UTC；缓存 retryText 透传", () => {
  const reset = T0 + 5 * 60000;      // UTC 00:21:40 → HH:MM 档
  assert.equal(formatReset(reset, T0, "zh"), "将在 00:21 恢复");        // 缺省：UTC（既有行为不变）
  assert.equal(formatReset(reset, T0, "zh", 0), "将在 00:21 恢复");
  // UTC+8 钟面：取 2026-01-01 12:00 UTC 基准（避开 T0 靠近 epoch 起点导致的 1969 回拨）
  const noon = Date.UTC(2026, 0, 1, 12, 0, 0);
  const noonReset = noon + 5 * 60000;   // UTC 12:05
  assert.equal(formatReset(noonReset, noon, "zh"), "将在 12:05 恢复");   // 缺省 UTC
  assert.equal(formatReset(noonReset, noon, "zh", -480), "将在 20:05 恢复");  // UTC+8
  assert.equal(formatReset(noonReset, noon, "en", -480), "at 20:05");
  assert.equal(formatReset(noonReset, noon, "zh", 330), "将在 06:35 恢复");   // UTC-5:30（12:05−5:30）
  assert.equal(formatReset(noonReset, noon, "zh", 780), "将在 23:05 恢复");   // 偏移 +780（前一日 23:05，跨日回退）
  // 跨午夜：UTC 23:55 + 5min 档（reset 落在 00:00 整）；+8 → 次日 08:00；UTC-2 → 前一日 22:00；无负数
  const beforeMidnight = Date.UTC(2026, 0, 1, 23, 55, 0);
  const zhTz = formatReset(beforeMidnight + 5 * 60000, beforeMidnight, "zh", -480);
  assert.equal(zhTz, "将在 08:00 恢复");
  assert.ok(!zhTz.includes("-"));
  assert.equal(formatReset(beforeMidnight + 5 * 60000, beforeMidnight, "zh", 120), "将在 22:00 恢复");
  // 反向跨午夜：UTC 00:05 → UTC+8 为当日 08:05；UTC-2（偏移 +120）为前一日 22:05，均无负数
  assert.equal(formatReset(Date.UTC(2026, 0, 2, 0, 5, 0), Date.UTC(2026, 0, 1, 23, 59, 0), "zh", -480),
    "将在 08:05 恢复");
  const backward = formatReset(Date.UTC(2026, 0, 2, 0, 5, 0), Date.UTC(2026, 0, 1, 23, 59, 0), "zh", 120);
  assert.equal(backward, "将在 22:05 恢复");
  assert.ok(!backward.includes("-"));
  // 非法偏移（非有限数）回 UTC
  assert.equal(formatReset(reset, T0, "zh", "x"), "将在 00:21 恢复");
  assert.equal(formatReset(reset, T0, "zh", NaN), "将在 00:21 恢复");
  // 秒/分钟档不受时区影响（epoch 差值）
  assert.equal(formatReset(T0 + 45000, T0, "zh", -480), "45 秒后恢复");
  assert.equal(formatReset(T0 + 12 * 60000, T0, "zh", -480), "约 12 分钟后恢复");
  // 缓存 retryText 透传 tzOffsetMinutes（noon 基准：UTC 12:05 → UTC+8 20:05）
  const cache = createCommunityCache({ now: () => noon });
  cache.set(ID, "topic:1", { n: 1 });
  cache.apply(ID, "topic:1", { ok: false, error: "rate_limited", resetAt: new Date(noonReset).toISOString() });
  assert.equal(cache.get(ID, "topic:1").retryText, "限流，将在 12:05 恢复");
  assert.equal(cache.get(ID, "topic:1", { tzOffsetMinutes: -480 }).retryText, "限流，将在 20:05 恢复");
  assert.equal(cache.stats(ID, { tzOffsetMinutes: -480, lang: "en" }).retryText, "rate limited, retry at 20:05");
});

/* ---------------------------------------------------------------- 静态守卫（卡面⑭） */

test("T19 静态守卫：两个 cjs 无调度定时器/eval/子进程/env/参考仓库痕迹；T038 三原语已导出", () => {
  const ghSource = fs.readFileSync(GH_PATH, "utf8");
  const cacheSource = fs.readFileSync(CACHE_PATH, "utf8");
  // community-github.cjs 基线（T031 缺省 transport）恰有一处 request.setTimeout —— socket 级超时参数，
  // 不是调度定时器；剥离该处后不得再出现任何 setTimeout(/setInterval(（T037 T18 同口径）。
  const stripped = ghSource.split("request.setTimeout(").join("");
  assert.equal(ghSource.split("request.setTimeout(").length - 1, 1);
  assert.ok(!stripped.includes("setTimeout("), "community-github.cjs 除 request.setTimeout 外不得出现 setTimeout");
  assert.ok(!stripped.includes("setInterval("), "community-github.cjs 不得出现 setInterval");
  for (const banned of ["eval(", "new Function(", "child_process", "process.env", "#161", "antigravity",
    'require("http")', "shell: true", "fetch("]) {
    assert.ok(!ghSource.includes(banned), "community-github.cjs 不得出现: " + banned);
  }
  for (const banned of ["setTimeout(", "setInterval(", "eval(", "new Function(", "child_process",
    "process.env", "ByteRax", "zcode-token-usage-statusbar", "github.com", "#161", "antigravity",
    'require("http")', "shell: true", "fetch("]) {
    assert.ok(!cacheSource.includes(banned), "community-cache.cjs 不得出现: " + banned);
  }
  assert.ok(ghSource.includes("createRequestPool") && ghSource.includes("createGeneration") &&
    ghSource.includes("createReadScope"));
  assert.equal(typeof createRequestPool, "function");
  assert.equal(typeof createGeneration, "function");
  assert.equal(typeof createReadScope, "function");
  assert.ok(cacheSource.includes("dispose") && cacheSource.includes("generation"));
});
