"use strict";
// tests/community-foreground-sync.test.cjs —— T068 前台同步的扩展侧刷新链（条件请求＋退避）。
// 覆盖（全部假 transport＋假时钟，零真实网络、零真实定时等待）：
//   · cache.refresh 条件刷新链（etagOf → send(etag) → apply）：304 续新鲜窗不覆盖数据（计 unchanged）、
//     200 覆盖、无锚退化为全量（send 收到 null）、退避窗口内零请求并带恢复时刻、窗口后恢复、
//     断网降级（数据保留、记 offline、retryText 网络文案）、cancelled（scope dispose／代次过期零 send）。
//   · listIssues 条件请求 plumbing：If-None-Match 头逐字符、304 原样透传（不造空 items）、
//     200 覆盖并投影 etag、非法 etag 零请求。
//   · refresh:true 与 ETag 合用（生产模块组合，非工具层）：cache + createRequestPool + client 链上
//     二次刷新走 If-None-Match/304；同键在途经请求池合流（前台同步与并发读共用一次 transport）。
//   · 403/429 的 retryAt 退避在刷新路径生效：服务端限流窗口内零 transport，窗口后恢复。
// 工具层（extension-community readThrough）的 refresh 接线属 lead 补丁（/tmp/t068/apply_lead_ext.py），
// 依赖工具层的用例在补丁脚本内，本文件只证本仓 two 个自有文件（community-github／community-cache）。
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const GH_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-github.cjs");
const gh = require(GH_PATH);
const { createCommunityCache } = require(path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-cache.cjs"));

const ID = "guest";
const KEY = "list:all:updated:1:50";
const BASE = Date.parse("2026-12-01T00:00:00Z");
const ETAG_V1 = '"abc123"';
const ETAG_V2 = '"def456"';
const ITEMS_V1 = [{ number: 1, title: "v1" }];
const ITEMS_V2 = [{ number: 2, title: "v2" }];

/* ---------------------------------------------------------------- 测试工具 */

function fakeClock() {
  let t = BASE;
  return {
    now: () => t,
    advance: (ms) => { t += ms; },
  };
}

// 假 transport：按脚本逐次应答；calls 记录 { path, headers }（If-None-Match 断言用）。
function mockTransport(script) {
  const calls = [];
  const fn = (req) => {
    calls.push({ path: req.path, headers: req.headers });
    const step = script.shift();
    if (!step) throw new Error("mock transport: 脚本耗尽");
    if (step.reject) return Promise.reject(step.reject);
    const body = Buffer.isBuffer(step.body) ? step.body : Buffer.from(JSON.stringify(step.body === undefined ? [] : step.body));
    return Promise.resolve({ status: step.status === undefined ? 200 : step.status, headers: step.headers || {}, body });
  };
  fn.calls = calls;
  return fn;
}

const okList = (items, etag) => ({
  status: 200, headers: { etag }, body: Buffer.from(JSON.stringify(items)),
});
const notModified = () => ({ status: 304, headers: { etag: ETAG_V1 }, body: Buffer.alloc(0) });

function makeCache(clock, options) {
  return createCommunityCache(Object.assign({ now: clock.now }, options || {}));
}

const TICK = () => new Promise((resolve) => setImmediate(resolve));

/* ---------------------------------------------------------------- cache.refresh 三态 */

test("T01 304 续新鲜窗: 保留 data 与 etag、fetchedAt 刷新、清 lastError，计 unchanged", async () => {
  const clock = fakeClock();
  const c = makeCache(clock);
  c.set(ID, KEY, ITEMS_V1, { etag: ETAG_V1 });
  c.apply(ID, KEY, { ok: false, error: "rate_limited", resetAt: new Date(BASE + 60000).toISOString() });
  assert.equal(c.get(ID, KEY).retryAt, new Date(BASE + 60000).toISOString(), "前置：条目带限流 lastError");
  clock.advance(11 * 60 * 1000);   // 越过缺省新鲜窗（fresh:false 仍可回退）
  assert.equal(c.get(ID, KEY).fresh, false, "前置：新鲜窗已过");

  const seen = [];
  const out = await c.refresh(ID, KEY, (etag) => { seen.push(etag); return { ok: true, notModified: true, status: 304, headers: { etag: ETAG_V1 } }; });
  assert.deepEqual(seen, [ETAG_V1], "send 收到缓存锚 etag");
  assert.deepEqual(out, { ok: true, unchanged: true }, "304 计 unchanged（未变更）");
  const hit = c.get(ID, KEY);
  assert.deepEqual(hit.entry.data, ITEMS_V1, "304 不覆盖数据");
  assert.equal(hit.entry.etag, ETAG_V1, "etag 保留");
  assert.equal(hit.fresh, true, "新鲜窗续期（fetchedAt 刷新）");
  assert.equal(hit.retryAt, null, "退避解除（retryAt 清空）");
  assert.equal(hit.entry.lastError, undefined, "lastError 清除（退避解除）");
});

test("T02 200 覆盖: 新 data 与新 etag 整组覆盖，计 changed；304 落在无锚键上回 not_cached", async () => {
  const clock = fakeClock();
  const c = makeCache(clock);
  c.set(ID, KEY, ITEMS_V1, { etag: ETAG_V1 });
  const out = await c.refresh(ID, KEY, (etag) => {
    assert.equal(etag, ETAG_V1, "send 收到旧锚");
    return { ok: true, status: 200, data: ITEMS_V2, headers: { etag: ETAG_V2 } };
  });
  assert.deepEqual(out, { ok: true, changed: true }, "200 计 changed（覆盖）");
  const hit = c.get(ID, KEY);
  assert.deepEqual(hit.entry.data, ITEMS_V2, "数据覆盖");
  assert.equal(hit.entry.etag, ETAG_V2, "etag 覆盖");
  assert.equal(hit.fresh, true, "新鲜新鲜");

  const stray = await c.refresh(ID, "list:open:updated:1:50", () => ({ ok: true, notModified: true }));
  assert.deepEqual(stray, { ok: false, error: "not_cached" }, "304 无处可续（无条目）→ not_cached");
});

test("T03 无锚全量: 条目缺失或 etag 为 null 时 send 收到 null（调用方退化全量），结果正常入桶", async () => {
  const clock = fakeClock();
  const c = makeCache(clock);
  const seen = [];
  const out = await c.refresh(ID, KEY, (etag) => { seen.push(etag); return { ok: true, status: 200, items: ITEMS_V1, etag: ETAG_V1 }; });
  assert.deepEqual(seen, [null], "无条目 → send(null)");
  assert.deepEqual(out, { ok: true, changed: true });
  assert.equal(c.etagOf(ID, KEY), ETAG_V1, "items 形状 + 顶层 etag 投影照常入桶");

  c.set(ID, "list:open:updated:1:50", ITEMS_V1, {});   // etag 为 null 的条目
  const seen2 = [];
  await c.refresh(ID, "list:open:updated:1:50", (etag) => { seen2.push(etag); return { ok: true, notModified: true }; });
  assert.deepEqual(seen2, [null], "条目在但无 etag → send(null)（无法条件请求）");
});

/* ---------------------------------------------------------------- 退避（403/429 retryAt） */

test("T04 退避窗口: 失败记 retryAt 后，窗口内 refresh 零请求跳过并携带恢复时刻；窗口后恢复，304/200 解除退避", async () => {
  const clock = fakeClock();
  const c = makeCache(clock);
  c.set(ID, KEY, ITEMS_V1, { etag: ETAG_V1 });
  let sends = 0;
  const first = await c.refresh(ID, KEY, () => {
    sends += 1;
    return { ok: false, error: "rate_limited", status: 403, resetAt: new Date(clock.now() + 3600000).toISOString() };
  });
  assert.equal(sends, 1, "第一次发出（学会退避）");
  assert.equal(first.ok, false);
  assert.equal(first.error, "rate_limited");
  assert.equal(first.recorded, true, "失败已记入条目");
  assert.equal(first.retryAt, new Date(BASE + 3600000).toISOString(), "回带恢复时刻");

  clock.advance(60 * 1000);
  const skipped = await c.refresh(ID, KEY, () => { sends += 1; return { ok: true, notModified: true }; });
  assert.equal(sends, 1, "退避窗口内零请求");
  assert.deepEqual(skipped, { ok: false, error: "rate_limited", local: true, skipped: true, retryAt: BASE + 3600000, resetAt: new Date(BASE + 3600000).toISOString() }, "跳过结果带下一次可同步时间");
  assert.deepEqual(c.get(ID, KEY).entry.data, ITEMS_V1, "退避跳过不动数据");

  clock.advance(3600 * 1000);   // 越过退避窗
  const second = await c.refresh(ID, KEY, () => { sends += 1; return { ok: true, notModified: true }; });
  assert.equal(sends, 2, "窗口后恢复请求");
  assert.deepEqual(second, { ok: true, unchanged: true }, "304 收口并解除退避");
  assert.equal(c.get(ID, KEY).entry.lastError, undefined, "lastError 清除");

  const third = await c.refresh(ID, KEY, () => { sends += 1; return { ok: true, notModified: true }; });
  assert.equal(sends, 3, "退避解除后不再跳过");
  assert.deepEqual(third, { ok: true, unchanged: true });
});

test("T05 断网降级: 网络失败记 offline（retryText 网络文案）、缓存数据原样保留；generation 过期与 scope dispose 都零 send 静默 cancelled", async () => {
  const clock = fakeClock();
  const c = makeCache(clock);
  c.set(ID, KEY, ITEMS_V1, { etag: ETAG_V1 });
  const out = await c.refresh(ID, KEY, () => ({ ok: false, error: "network", local: true, gateState: "offline" }));
  assert.equal(out.ok, false);
  assert.equal(out.error, "network");
  assert.equal(out.recorded, true);
  const hit = c.get(ID, KEY, { lang: "zh" });
  assert.deepEqual(hit.entry.data, ITEMS_V1, "断网保留缓存（离线回退）");
  assert.equal(hit.entry.lastError.error, "offline", "离线退避记 offline（不误报限流）");
  assert.ok(hit.retryText.indexOf("网络不可用") >= 0, "retryText 走网络文案：" + hit.retryText);

  // 代次过期：形状合法但已过期 → cancelled 零 send
  const gen = gh.createGeneration();
  const token = gen.next();
  gen.next();   // 令牌过期
  let sends = 0;
  const cancelledGen = await c.refresh(ID, KEY, () => { sends += 1; return { ok: true, notModified: true }; }, { generation: token });
  assert.deepEqual(cancelledGen, { ok: false, error: "cancelled" }, "过期代次 cancelled");
  assert.equal(sends, 0, "零 send");

  // scope dispose：写通道（含 refresh）cancelled 零 send
  const scope = c.scope(ID);
  let preSends = 0;
  const beforeDispose = await scope.refresh(KEY, () => { preSends += 1; return { ok: true, notModified: true }; });
  assert.equal(beforeDispose.ok, true, "dispose 前可用（刷新照常返回结果）");
  assert.equal(preSends, 1, "dispose 前照常发出一次 send");
  scope.dispose();
  const cancelledScope = await scope.refresh(KEY, () => { sends += 1; return { ok: true, notModified: true }; });
  assert.deepEqual(cancelledScope, { ok: false, error: "cancelled" }, "dispose 后 cancelled");
  assert.equal(sends, 0, "dispose 后零 send");

  // send 抛异常：按 network 收口不外抛；send 返回非对象 → invalid_input 零写入
  const thrown = await c.refresh(ID, KEY, () => { throw new Error("boom"); });
  assert.equal(thrown.ok, false);
  assert.equal(thrown.error, "network", "send 抛错按 network 收口");
  const bad = await c.refresh(ID, KEY, () => 42);
  assert.deepEqual(bad, { ok: false, error: "invalid_input" }, "send 返回非对象 invalid_input");
  assert.ok(c.get(ID, KEY).entry.data !== undefined, "全程未破坏既有条目");
});

/* ---------------------------------------------------------------- listIssues 条件请求 plumbing */

test("T06 listIssues etag: If-None-Match 逐字符、304 原样透传不造空 items、200 投影 etag、非法 etag 零请求", async () => {
  const transport = mockTransport([notModified(), okList([{ number: 2, title: "v2", state: "open" }], ETAG_V2)]);
  const client = gh.createGithubClient({ transport, now: () => BASE });
  const s304 = await client.listIssues({ etag: ETAG_V1 });
  assert.equal(transport.calls[0].headers["If-None-Match"], ETAG_V1, "条件请求头逐字符");
  assert.equal(transport.calls[0].path, "/repos/ByteRax/zcode-token-usage-statusbar/issues?state=all&sort=updated&direction=desc&page=1&per_page=50", "路径与无锚请求一致");
  assert.deepEqual(s304, { ok: true, notModified: true, status: 304, headers: { etag: ETAG_V1, link: null, rateLimit: null } }, "304 原样透传（ok+notModified）");
  assert.equal(s304.items, undefined, "304 不造空 items");

  const s200 = await client.listIssues({ state: "open", etag: ETAG_V1 });
  assert.equal(s200.ok, true, "200 归一覆盖");
  assert.equal(s200.items.length, 1, "200 归一覆盖");
  assert.equal(s200.items[0].number, 2, "200 归一覆盖（条目号）");
  assert.equal(s200.etag, ETAG_V2, "etag 投影给缓存 apply");

  const callsBefore = transport.calls.length;
  const bad = await client.listIssues({ etag: "bad//etag" });
  assert.equal(bad.error, "invalid_input", "脏 etag（含 //）invalid_input");
  assert.equal(transport.calls.length, callsBefore, "非法 etag 零请求");
  const etagNull = await client.listIssues({ etag: null });
  assert.notEqual(etagNull.error, "invalid_input", "etag:null 按缺席处理（etagOf 无锚的缺省值）");
});

/* ---------------------------------------------------------------- refresh:true 与 ETag 合用（生产链组合） */

test("T07 refresh:true 与 ETag 合用: cache+pool+client 生产链上二次刷新走 304；同键在途请求池合流只打一次", async () => {
  const clock = fakeClock();
  const c = makeCache(clock);
  const transport = mockTransport([okList(ITEMS_V1, ETAG_V1), notModified(), notModified()]);
  const client = gh.createGithubClient({ transport, now: clock.now });
  const pool = gh.createRequestPool();
  const scope = c.scope(ID);
  // 与工具层补丁同构的刷新闭包：send 里走请求池（同键在途合流），etag null 时全量
  const refreshShared = () => scope.refresh(KEY, (etag) => pool.run(KEY, () => {
    const input = { state: "all", sort: "updated", direction: "desc", page: 1, perPage: 50 };
    if (etag) input.etag = etag;
    return client.listIssues(input);
  }));

  const first = await refreshShared();
  assert.deepEqual(first, { ok: true, changed: true }, "首刷全量 200 入桶");
  assert.equal(transport.calls.length, 1, "首刷恰一次 transport");
  assert.equal(transport.calls[0].headers["If-None-Match"], undefined, "首刷无条件头");
  const stored = c.get(ID, KEY).entry.data;   // 200 路径存的是归一化条目（client 归一）
  assert.equal(stored.length, 1 && stored[0].number, "前置：条目已入桶");

  const second = await refreshShared();
  assert.deepEqual(second, { ok: true, unchanged: true }, "二刷 If-None-Match → 304 → unchanged 不覆盖");
  assert.equal(transport.calls[1].headers["If-None-Match"], ETAG_V1, "二刷带缓存锚");
  assert.equal(c.get(ID, KEY).entry.data, stored, "304 未覆盖数据（引用相等）");
  assert.equal(transport.calls.length, 2, "条件请求省额：二刷仅一次 transport");

  // 同键在途合流：前台同步刷新与并发手动读同键 → transport 只打一次，双方拿到同一结果
  const manual = pool.run(KEY, () => client.listIssues({ state: "all", sort: "updated", direction: "desc", page: 1, perPage: 50, etag: scope.etagOf(KEY) }));
  const fgSync = scope.refresh(KEY, (etag) => pool.run(KEY, () => client.listIssues({ state: "all", sort: "updated", direction: "desc", page: 1, perPage: 50, etag })));
  const manualOut = await manual;
  const fgOut = await fgSync;
  assert.equal(transport.calls.length, 3, "并发同键只补一次 transport（合流）");
  assert.equal(manualOut.notModified, true, "并发手动读拿到 304 结果");
  assert.deepEqual(fgOut, { ok: true, unchanged: true }, "前台同步侧收口为 unchanged（304 不覆盖）");
  assert.equal(c.get(ID, KEY).entry.data, stored, "并发 304 仍未覆盖数据");
});

/* ---------------------------------------------------------------- 服务端限流 → gate 退避 → 刷新路径 */

test("T08 403/429 退避在刷新路径生效: 服务端限流喂 gate 后，窗口内刷新零 transport（本地拒绝带 resetAt），窗口后恢复", async () => {
  const clock = fakeClock();
  const gate = gh.createRateGate({ now: clock.now, readPerMinute: 1000, writePerMinute: 1000, burst: 1000, searchPerMinute: 1000 });
  const limited = { status: 403, headers: { "retry-after": "1800", "x-ratelimit-remaining": "0" }, body: Buffer.from("{}") };
  const transport = mockTransport([limited, notModified()]);
  const client = gh.createGithubClient({ transport, now: clock.now, rateGate: gate });
  const c = makeCache(clock);
  const scope = c.scope(ID);
  const send = (etag) => {
    const input = { state: "all", sort: "updated", direction: "desc", page: 1, perPage: 50 };
    if (etag) input.etag = etag;
    return client.listIssues(input);
  };

  c.set(ID, KEY, ITEMS_V1, { etag: ETAG_V1 });
  const first = await scope.refresh(KEY, send);
  assert.equal(first.ok, false, "首刷撞 403 限流");
  assert.equal(first.error, "rate_limited");
  assert.ok(first.retryAt, "恢复时刻随缓存记录透出：" + JSON.stringify(first));
  const hit = c.get(ID, KEY);
  assert.deepEqual(hit.entry.data, ITEMS_V1, "限流保留缓存");
  assert.equal(hit.retryAt, first.retryAt, "条目 retryAt（服务端重试窗口）");

  const beforeCalls = transport.calls.length;
  clock.advance(60 * 1000);
  const skipped = await scope.refresh(KEY, send);
  assert.equal(transport.calls.length, beforeCalls, "gate 重试窗口内零 transport（本地拒绝）");
  assert.equal(skipped.ok, false);
  assert.equal(skipped.error, "rate_limited", "刷新路径透出限流");

  clock.advance(1800 * 1000);   // 越过服务端重试窗口
  const recovered = await scope.refresh(KEY, send);
  assert.equal(transport.calls.length, beforeCalls + 1, "窗口后恢复 transport");
  assert.deepEqual(recovered, { ok: true, unchanged: true }, "条件请求 304 收口");
});

/* ---------------------------------------------------------------- 静态守卫 */

test("T09 静态: 条件刷新链零定时器调用；listIssues 的 etag 键在白名单在册", () => {
  const fs = require("node:fs");
  const cacheSrc = fs.readFileSync(path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-cache.cjs"), "utf8");
  assert.equal((cacheSrc.match(/setInterval\(/g) || []).length, 0, "community-cache 零周期定时器调用");
  assert.equal((cacheSrc.match(/setTimeout\(/g) || []).length, 0, "community-cache 零一次性定时器调用（写合并走微任务）");
  const ghSrc = fs.readFileSync(GH_PATH, "utf8");
  assert.ok(/LIST_ISSUE_KEYS = Object\.freeze\(\{[^}]*etag: true/.test(ghSrc), "listIssues 输入白名单含 etag");
});
