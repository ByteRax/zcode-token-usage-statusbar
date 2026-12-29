"use strict";
// T037 限流与错误回归：createRateGate 读/写分开令牌桶（读 30 次/分钟突发 10、写 10 次/分钟、
// 预算耗尽本地拒绝零请求）、服务端 403/429 重试窗口（x-ratelimit-reset → retry-after（秒或
// HTTP 日期）→ 缺省 60 秒，limited 期间同一 retryAt、过期恢复）、network/5xx 指数退避
// （1s、2s、4s…上限 60s，成功一次清零，只记 retryAt 零定时器）、classifyFailure 七类矩阵
// （offline/limited/permission/server/client/not_found/bad_json，附 keepCache/retryable/文案键）、
// 客户端读路径集成（被拒零请求返回 {ok:false,error:"rate_limited",local:true,retryAt}、
// 收到 429 后下一次读本地拒绝）、缓存协作（限流/断网不改写数据、stats/get 的 retryAt 与
// retryText zh/en）、formatReset 档位与跨午夜、静态守卫。
// 全部注入 transport 与假时钟，零真实网络、零真实定时等待。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PLUGIN_DIR = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const GH_PATH = path.join(PLUGIN_DIR, "community-github.cjs");
const CACHE_PATH = path.join(PLUGIN_DIR, "community-cache.cjs");
const gh = require(GH_PATH);
const { createRateGate, classifyFailure, formatReset, RATE_CONSTANTS, FAILURE_TEXTS } = gh;
const { createCommunityCache } = require(CACHE_PATH);

/* ---------------------------------------------------------------- 测试工具 */

function fakeClock(start) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; }, set: (ms) => { t = ms; }, value: () => t };
}

const T0 = 1000000;   // 假时钟起点（epoch ms）；1e6+30000 → UTC 00:17:10，HH:MM 断言用

// 最小 200 响应：issues 端点回空数组（listIssues 视为合法整页）。
function okIssues() {
  return { status: 200, headers: { etag: '"v1"' }, body: Buffer.from("[]") };
}

function countingTransport(handler) {
  const calls = [];
  const transport = (req) => {
    calls.push({ path: req.path, headers: req.headers });
    return handler(req, calls.length);
  };
  transport.calls = calls;
  return transport;
}

// 用假时钟把缺省 gate 的读预算打满：突发 10 + 每 2s 滴灌 20 = 30 次；返回第 31 次（同刻重试，
// 令牌耗尽）的拒绝结果。突发 10＝2026-12-28 用户裁决：打开一个帖子的扇出（≤6 笔读）不许被本地预算挡住。
function saturateReads(gate, clock) {
  for (let i = 0; i < 10; i += 1) gate.tryAcquire("read");
  for (let i = 0; i < 20; i += 1) {
    clock.advance(2000);
    gate.tryAcquire("read");
  }
  return gate.tryAcquire("read");
}

/* ---------------------------------------------------------------- 读/写预算与窗口 */

test("T01 读预算：突发 10 + 滴灌至 30 次；第 31 次被本地拒绝并给出 retryAt（扇出 ≤6 笔永不触顶）", () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  /* 打开一个帖子的扇出（详情＋issue 评论＋review 评论＋表情＋PR 入口 ≤6 笔）全在突发 10 里 */
  for (let i = 0; i < 10; i += 1) assert.deepEqual(gate.tryAcquire("read"), { ok: true });   // 突发 10
  assert.equal(gate.tryAcquire("read").ok, false);   // 冻结时钟下第 11 次即等下一滴
  for (let i = 0; i < 20; i += 1) {
    clock.advance(2000);                              // 读节拍 60000/30 = 2000ms/个
    assert.deepEqual(gate.tryAcquire("read"), { ok: true });
  }
  const rejected = gate.tryAcquire("read");           // 已取满 30，第 31 次（同刻）
  assert.equal(rejected.ok, false);
  assert.equal(rejected.retryAt, T0 + 42000);          // 最后一滴在 t0+40000 取走（20 滴），下一滴 +2000ms
  assert.equal(rejected.reason, "budget");
  const st = gate.status();
  assert.equal(st.state, "ok");
  assert.deepEqual(st.remaining, { read: 0, write: 10 });   // 写预算毫发无损
  assert.equal(st.consecutiveFailures, 0);
});

test("T02 写计数独立：写 10 次桶、节拍 6s；读满不影响写，写满不影响读的 retryAt", () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  for (let i = 0; i < 10; i += 1) assert.deepEqual(gate.tryAcquire("write"), { ok: true });
  const wReject = gate.tryAcquire("write");
  assert.equal(wReject.ok, false);
  assert.equal(wReject.retryAt, T0 + 6000);           // 写节拍 60000/10 = 6000ms
  assert.equal(wReject.reason, "budget");
  for (let i = 0; i < 10; i += 1) assert.equal(gate.tryAcquire("read").ok, true);   // 写满后读照常
  assert.deepEqual(gate.status().remaining, { read: 0, write: 0 });
});

test("T03 窗口滚动：预算打满后假时钟拨过 60 秒恢复（读桶回到突发 10）", () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  const rejected = saturateReads(gate, clock);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.retryAt, T0 + 42000);
  clock.advance(60000);
  for (let i = 0; i < 10; i += 1) assert.deepEqual(gate.tryAcquire("read"), { ok: true });   // 满血突发
  assert.equal(gate.tryAcquire("read").ok, false);
});

/* ---------------------------------------------------------------- 服务端重试窗口（403/429） */

test("T04 403 + x-ratelimit-reset（epoch 秒）：limited 到该毫秒；与 retry-after 同给时 reset 头优先", () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  const resetAt = gate.noteLimited({ headers: { "x-ratelimit-reset": "1700000060" } });
  assert.equal(resetAt.retryAt, 1700000060000);
  let v = gate.tryAcquire("read");
  assert.equal(v.ok, false);
  assert.equal(v.retryAt, 1700000060000);
  assert.equal(v.reason, "limited");
  assert.equal(gate.status().state, "limited");
  assert.equal(gate.status().retryAt, 1700000060000);
  clock.set(1700000060000);
  assert.deepEqual(gate.tryAcquire("read"), { ok: true });   // 拨过 resetAt 恢复
  // 两头同给：x-ratelimit-reset 优先于 retry-after
  const clock2 = fakeClock(T0);
  const gate2 = createRateGate({ now: clock2.now });
  const both = gate2.noteLimited({ headers: { "x-ratelimit-reset": "1700000060", "retry-after": "30" } });
  assert.equal(both.retryAt, 1700000060000);
});

test("T05 429 + retry-after: 30（相对秒）：30 秒后恢复", () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  assert.equal(gate.noteLimited({ headers: { "retry-after": "30" } }).retryAt, T0 + 30000);
  assert.equal(gate.tryAcquire("read").ok, false);
  clock.advance(29999);
  assert.equal(gate.tryAcquire("read").ok, false);
  clock.advance(1);
  assert.deepEqual(gate.tryAcquire("read"), { ok: true });
});

test("T06 retry-after 为 HTTP 日期：按绝对时刻解析", () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  const date = "Wed, 25 Nov 2026 10:00:00 GMT";
  assert.equal(gate.noteLimited({ headers: { "retry-after": date } }).retryAt, Date.parse(date));
  assert.equal(gate.tryAcquire("read").ok, false);
  clock.set(Date.parse(date));
  assert.deepEqual(gate.tryAcquire("read"), { ok: true });
});

test("T07 两者皆缺（429 无头 / resetAt 不可解析）：缺省 60 秒", () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  assert.equal(gate.noteLimited({ status: 429 }).retryAt, T0 + 60000);
  const gate2 = createRateGate({ now: clock.now });
  assert.equal(gate2.noteLimited({ headers: { "retry-after": "soon" } }).retryAt, T0 + 60000);
  const gate3 = createRateGate({ now: clock.now });
  assert.equal(gate3.noteLimited({ resetAt: "not-a-date" }).retryAt, T0 + 60000);
});

test("T08 limited 态：重复 tryAcquire 给同一 retryAt、不消耗预算；二次 noteLimited 取更晚者", () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  gate.noteLimited({ headers: { "retry-after": "5" } });
  for (let i = 0; i < 3; i += 1) {
    const v = gate.tryAcquire("read");
    assert.equal(v.ok, false);
    assert.equal(v.retryAt, T0 + 5000);
  }
  assert.deepEqual(gate.status().remaining, { read: 10, write: 10 });   // 限流期不扣预算
  assert.equal(gate.noteLimited({ headers: { "retry-after": "2" } }).retryAt, T0 + 5000);   // 更早者不缩短
  assert.equal(gate.noteLimited({ headers: { "retry-after": "9" } }).retryAt, T0 + 9000);   // 更晚者顺延
  clock.advance(9000);
  assert.deepEqual(gate.tryAcquire("read"), { ok: true });
});

test("T09 403 无限流头是权限问题：forbidden/permission，不进 limited、不触发退避", async () => {
  const clock = fakeClock(T0);
  const transport = countingTransport(() => Promise.resolve({ status: 403, headers: {}, body: Buffer.from("{}") }));
  const gate = createRateGate({ now: clock.now });
  const client = gh.createGithubClient({ transport, now: clock.now, rateGate: gate });
  const r1 = await client.request({ endpoint: "issue", number: 7 });
  assert.equal(r1.ok, false);
  assert.equal(r1.error, "forbidden");
  assert.equal(r1.status, 403);
  assert.equal(classifyFailure(r1).kind, "permission");
  assert.equal(gate.status().state, "ok");            // 不进 limited
  assert.equal(gate.status().consecutiveFailures, 0); // 不进退避
  const r2 = await client.request({ endpoint: "issue", number: 7 });   // 立即重试仍放行（预算内）
  assert.equal(r2.error, "forbidden");
  assert.equal(transport.calls.length, 2);
});

test("T09b C01：403 正文 message 命中二级限流／反滥用特征（无任何限流头）也归 rate_limited，带缺省 60s 恢复窗", async () => {
  const variants = [
    "You have exceeded a secondary rate limit. Please wait a few minutes before you try again.",
    "Request was blocked due to abuse detection",
    "API rate limit exceeded for installation",
  ];
  for (const message of variants) {
    const clock = fakeClock(T0);
    const transport = countingTransport(() => Promise.resolve({
      status: 403, headers: {},
      body: Buffer.from(JSON.stringify({ message: message })),
    }));
    const gate = createRateGate({ now: clock.now });
    const client = gh.createGithubClient({ transport, now: clock.now, rateGate: gate });
    const r = await client.request({ endpoint: "issue", number: 7 });
    assert.equal(r.ok, false, message);
    assert.deepEqual({ error: r.error, status: r.status }, { error: "rate_limited", status: 403 }, message);
    assert.equal(r.resetAt, new Date(T0 + 60000).toISOString(), "无重试头 → 缺省恢复窗 60s（" + message + "）");
    assert.equal(classifyFailure(r).kind, "limited", message);
    assert.equal(gate.status().state, "limited", "gate 进入限流窗（" + message + "）");
    const refused = gate.tryAcquire("read");
    assert.deepEqual({ ok: refused.ok, retryAt: refused.retryAt }, { ok: false, retryAt: T0 + 60000 }, "限流窗内本地拒绝同一时刻");
  }
  // 非限流 403 正文（权限类 message）与无 message 正文：仍落 forbidden（T09 口径不变）。
  for (const body of [{ message: "Resource not accessible by integration" }, {}]) {
    const clock = fakeClock(T0);
    const transport = countingTransport(() => Promise.resolve({ status: 403, headers: {}, body: Buffer.from(JSON.stringify(body)) }));
    const client = gh.createGithubClient({ transport, now: clock.now, rateGate: createRateGate({ now: clock.now }) });
    const r = await client.request({ endpoint: "issue", number: 7 });
    assert.deepEqual({ error: r.error, resetAt: r.resetAt }, { error: "forbidden", resetAt: undefined });
  }
  // 坏 JSON 正文：解析不出 message → 仍 forbidden。
  {
    const clock = fakeClock(T0);
    const transport = countingTransport(() => Promise.resolve({ status: 403, headers: {}, body: Buffer.from("not-json") }));
    const client = gh.createGithubClient({ transport, now: clock.now, rateGate: createRateGate({ now: clock.now }) });
    const r = await client.request({ endpoint: "issue", number: 7 });
    assert.equal(r.error, "forbidden");
  }
});

/* ---------------------------------------------------------------- 指数退避（network/5xx） */

test("T10 退避表：1s、2s、4s、8s、16s、32s、60s 封顶；期间拒绝、成功清零", () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  const expected = [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000];
  for (let i = 0; i < expected.length; i += 1) {
    const r = gate.noteFailure("network");
    assert.equal(r.consecutiveFailures, i + 1);
    assert.equal(r.retryAt, T0 + expected[i]);
    assert.equal(gate.status().state, "offline");
    assert.equal(gate.tryAcquire("read").retryAt, T0 + expected[i]);   // 期间拒绝同一时刻
  }
  gate.noteSuccess();
  assert.equal(gate.status().state, "ok");
  assert.equal(gate.status().consecutiveFailures, 0);
  const again = gate.noteFailure("network");   // 成功后从 1s 重来
  assert.equal(again.retryAt, T0 + 1000);
  clock.advance(1000);
  assert.deepEqual(gate.tryAcquire("read"), { ok: true });   // 退避到期放行
});

test("T11 5xx 归 server、network 归 offline；classifyFailure 区分 server/client", () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  gate.noteFailure("server");
  assert.equal(gate.status().state, "backoff");
  gate.noteSuccess();
  gate.noteFailure("network");
  assert.equal(gate.status().state, "offline");
  gate.noteSuccess();
  assert.equal(classifyFailure({ ok: false, error: "http_error", status: 502 }).kind, "server");
  assert.equal(classifyFailure({ ok: false, error: "http_error", status: 502 }).retryable, true);
  assert.equal(classifyFailure({ ok: false, error: "http_error", status: 418 }).kind, "client");
  assert.equal(classifyFailure({ ok: false, error: "http_error", status: 418 }).retryable, false);
});

test("T12 classifyFailure 全矩阵：七类各含 keepCache/retryable/textKey；成功与非对象为 null", () => {
  const limited = classifyFailure({
    ok: false, error: "rate_limited", status: 429, resetAt: "2026-01-01T00:00:00.000Z",
    headers: { rateLimit: { limit: 60, remaining: 0, reset: 1700000060, used: 60 } },
  });
  assert.deepEqual([limited.kind, limited.keepCache, limited.retryable, limited.textKey], ["limited", true, true, "limited"]);
  assert.equal(limited.resetAt, "2026-01-01T00:00:00.000Z");
  assert.equal(limited.remaining, 0);
  const limitedBare = classifyFailure({ ok: false, error: "rate_limited", status: 403 });
  assert.equal(limitedBare.resetAt, null);
  assert.equal(limitedBare.remaining, null);
  for (const error of ["network", "timeout"]) {
    const v = classifyFailure({ ok: false, error: error });
    assert.deepEqual([v.kind, v.keepCache, v.retryable, v.textKey], ["offline", true, true, "offline"]);
  }
  for (const error of ["forbidden", "auth_failed"]) {
    const v = classifyFailure({ ok: false, error: error, status: 403 });
    assert.deepEqual([v.kind, v.keepCache, v.retryable, v.textKey], ["permission", true, false, "permission"]);
  }
  for (const error of ["not_found"]) {
    const v = classifyFailure({ ok: false, error: error, status: 404 });
    assert.deepEqual([v.kind, v.keepCache, v.retryable, v.textKey], ["not_found", true, false, "not_found"]);
  }
  const badJson = classifyFailure({ ok: false, error: "bad_json", status: 200 });
  assert.deepEqual([badJson.kind, badJson.keepCache, badJson.retryable, badJson.textKey], ["bad_json", true, true, "bad_json"]);
  for (const error of ["response_too_large", "redirect_rejected", "invalid_input", "mystery"]) {
    const v = classifyFailure({ ok: false, error: error });
    assert.deepEqual([v.kind, v.keepCache, v.retryable, v.textKey], ["client", true, false, "client"]);
  }
  assert.equal(classifyFailure({ ok: true, status: 200, data: [] }), null);
  assert.equal(classifyFailure({ ok: true, notModified: true, status: 304 }), null);
  assert.equal(classifyFailure(null), null);
  assert.equal(classifyFailure("x"), null);
  assert.equal(FAILURE_TEXTS.offline.zh, "网络不可用，稍后重试");
  assert.equal(FAILURE_TEXTS.offline.en, "network unavailable, try again later");
  assert.equal(Object.keys(FAILURE_TEXTS).length, 7);
});

/* ---------------------------------------------------------------- 客户端集成 */

test("T13 客户端读路径：预算外本地拒绝零请求；服务端 429 后下一次读本地拒绝、窗口过后恢复", async () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  saturateReads(gate, clock);
  const transport = countingTransport(() => Promise.resolve(okIssues()));
  const client = gh.createGithubClient({ transport, now: clock.now, rateGate: gate });
  const local = await client.listIssues();
  assert.equal(local.ok, false);
  assert.equal(local.error, "rate_limited");
  assert.equal(local.local, true);
  assert.equal(local.retryAt, T0 + 42000);   // 第 31 次同刻重试：下一滴在 t0+42000（最后一滴 t0+40000）
  assert.equal(local.resetAt, new Date(T0 + 42000).toISOString());
  assert.equal(classifyFailure(local).kind, "limited");   // 本地拒绝同样可被分类为 limited
  assert.equal(transport.calls.length, 0);                 // 零请求
  // 服务端 429（retry-after: 30）→ 结果保留 T031 形状；紧接的下一次读被本地拒绝、零请求
  const clock2 = fakeClock(T0);
  const gate2 = createRateGate({ now: clock2.now });
  const transport2 = countingTransport((req, n) => n === 1
    ? Promise.resolve({ status: 429, headers: { "retry-after": "30" }, body: Buffer.from("{}") })
    : Promise.resolve(okIssues()));
  const client2 = gh.createGithubClient({ transport: transport2, now: clock2.now, rateGate: gate2 });
  const served = await client2.listIssues();
  assert.equal(served.ok, false);
  assert.equal(served.error, "rate_limited");
  assert.equal(served.status, 429);
  assert.equal(served.local, undefined);
  assert.equal(served.resetAt, new Date(T0 + 30000).toISOString());
  assert.equal(transport2.calls.length, 1);
  const local2 = await client2.listIssues();
  assert.equal(local2.ok, false);
  assert.equal(local2.local, true);
  assert.equal(local2.retryAt, T0 + 30000);
  assert.equal(transport2.calls.length, 1);   // limited 期间零请求
  clock2.advance(30000);
  const recovered = await client2.listIssues();
  assert.equal(recovered.ok, true);
  assert.equal(transport2.calls.length, 2);
});

test("T14 客户端网络失败退避：失败即记 retryAt、退避期内零请求、成功清零后回 1s", async () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  let failing = true;
  const transport = countingTransport(() => failing
    ? Promise.reject(Object.assign(new Error("offline"), { code: "network" }))
    : Promise.resolve(okIssues()));
  const client = gh.createGithubClient({ transport, now: clock.now, rateGate: gate });
  const r1 = await client.listIssues();
  assert.equal(r1.error, "network");
  assert.equal(classifyFailure(r1).kind, "offline");
  assert.equal(gate.status().state, "offline");
  assert.equal(gate.status().retryAt, T0 + 1000);
  const r2 = await client.listIssues();   // 退避期内：本地拒绝、零请求
  assert.equal(r2.error, "rate_limited");
  assert.equal(r2.local, true);
  assert.equal(r2.retryAt, T0 + 1000);
  assert.equal(transport.calls.length, 1);
  clock.advance(1000);
  failing = false;
  const r3 = await client.listIssues();   // 退避到期放行，成功清零
  assert.equal(r3.ok, true);
  assert.equal(gate.status().consecutiveFailures, 0);
  failing = true;
  const r4 = await client.listIssues();   // 此刻时钟 T0+1000；清零后的首次失败退避回 1s
  assert.equal(r4.error, "network");
  assert.equal(gate.status().retryAt, T0 + 2000);
  assert.equal(gate.status().consecutiveFailures, 1);   // 清零后从 1s 重新起算（不是累计到 2s）
});

/* ---------------------------------------------------------------- 缓存协作（保留缓存并显示恢复时间） */

test("T15 限流/断网后缓存保留：get/stats 的 retryAt 与 retryText（zh/en）；本地拒绝结果可直接 apply", async () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  const transport = countingTransport((req, n) => n === 1
    ? Promise.resolve({ status: 429, headers: { "retry-after": "30" }, body: Buffer.from("{}") })
    : Promise.reject(Object.assign(new Error("offline"), { code: "network" })));
  const client = gh.createGithubClient({ transport, now: clock.now, rateGate: gate });
  const cache = createCommunityCache({ now: clock.now });
  const view = cache.scope("guest");
  view.set("topic:7", { n: 7 });
  // 服务端 429（30 秒窗口）：数据不改写，retryAt/retryText 出现在 get 与 stats
  const r1 = await client.request({ endpoint: "issue", number: 7 });
  assert.equal(r1.error, "rate_limited");
  assert.deepEqual(view.apply("topic:7", r1), { ok: true, recorded: true, error: "rate_limited" });
  const got = view.get("topic:7");
  assert.equal(got.hit, true);
  assert.equal(got.fresh, true);   // fresh 依 ttl，限流不清零
  assert.deepEqual(got.entry.data, { n: 7 });
  assert.equal(got.retryAt, "1970-01-01T00:17:10.000Z");
  assert.equal(got.retryText, "限流，30 秒后恢复");   // 剩余 <1 分钟显示秒
  assert.equal(view.get("topic:7", { lang: "en" }).retryText, "rate limited, retry in 30s");
  assert.equal(cache.stats().retryAt, "1970-01-01T00:17:10.000Z");
  assert.equal(cache.stats().retryText, "限流，30 秒后恢复");
  assert.equal(cache.stats("guest", { lang: "en" }).retryText, "rate limited, retry in 30s");
  // 本地拒绝结果（local:true，带 resetAt ISO）：60 秒窗口 → HH:MM 档，同样可入桶记录恢复时刻
  const localGate = createRateGate({ now: clock.now });
  localGate.noteLimited({ headers: { "retry-after": "60" } });
  const gatedTransport = countingTransport(() => Promise.resolve(okIssues()));
  const gatedClient = gh.createGithubClient({ transport: gatedTransport, now: clock.now, rateGate: localGate });
  const local = await gatedClient.listIssues();
  assert.equal(local.local, true);
  assert.equal(gatedTransport.calls.length, 0);   // 本地拒绝零请求
  view.set("list:all:updated:1", []);
  assert.deepEqual(view.apply("list:all:updated:1", local), { ok: true, recorded: true, error: "rate_limited" });
  assert.equal(view.get("list:all:updated:1").retryAt, "1970-01-01T00:17:40.000Z");   // t0+60s 的 ISO
  assert.equal(view.get("list:all:updated:1").retryText, "限流，将在 00:17 恢复");   // 1–10 分钟显示 HH:MM
  assert.equal(view.get("list:all:updated:1", { lang: "en" }).retryText, "rate limited, retry at 00:17");
  // 断网（限流窗口过后才发得出请求）：retryAt 为 null → 「网络不可用，稍后重试」
  clock.advance(30000);
  const r2 = await client.request({ endpoint: "issue", number: 7 });
  assert.equal(r2.error, "network");
  view.apply("topic:7", r2);
  const offline = view.get("topic:7");
  assert.deepEqual(offline.entry.data, { n: 7 });
  assert.equal(offline.retryAt, null);
  assert.equal(offline.retryText, "网络不可用，稍后重试");
  assert.equal(view.get("topic:7", { lang: "en" }).retryText, "network unavailable, try again later");
  assert.equal(cache.stats().retryAt, null);       // 最近一次失败是断网（at 更晚）
  assert.equal(cache.stats().lastError.error, "network");
});

/* ---------------------------------------------------------------- formatReset */

test("T16 formatReset：<1 分钟秒、<10 分钟 HH:MM、≥10 分钟约 N 分钟、跨午夜不出现负数", () => {
  assert.equal(formatReset(T0 + 45000, T0, "zh"), "45 秒后恢复");
  assert.equal(formatReset(T0 + 45000, T0, "en"), "in 45s");
  assert.equal(formatReset(T0 + 30000, T0, "zh"), "30 秒后恢复");   // 剩余 <1 分钟：秒档
  assert.equal(formatReset(T0 + 5 * 60000, T0, "zh"), "将在 00:21 恢复");   // 1e6+5min → 00:21:40 UTC
  assert.equal(formatReset(T0 + 5 * 60000, T0, "en"), "at 00:21");
  assert.equal(formatReset(T0 + 10 * 60000, T0, "zh"), "约 10 分钟后恢复");
  assert.equal(formatReset(T0 + 12 * 60000, T0, "en"), "in ~12 min");
  assert.equal(formatReset(T0, T0 + 1, "zh"), "现在");
  assert.equal(formatReset(T0, T0 + 1, "en"), "now");
  assert.equal(formatReset("x", T0, "zh"), "稍后");
  assert.equal(formatReset(T0, "x", "en"), "later");
  // 跨午夜：23:59 → 00:01，钟面直接取 UTC 绝对时刻，无负数
  const beforeMidnight = Date.UTC(2026, 0, 1, 23, 59, 0);
  assert.equal(formatReset(beforeMidnight + 2 * 60000, beforeMidnight, "zh"), "将在 00:01 恢复");
  const text = formatReset(beforeMidnight + 2 * 60000, beforeMidnight, "en");
  assert.equal(text, "at 00:01");
  assert.ok(!text.includes("-"));
});

/* ---------------------------------------------------------------- 选项校验与常量 */

test("T18 exempt 扣币豁免：带身份请求不消耗桶；服务端 limited／断网退避窗口对豁免请求照常拒绝", () => {
  /* 2026-12-28 对齐参考项目：读链无本地自限流，桶只管游客匿名流量；服务端窗口对谁都在。 */
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  assert.deepEqual(gate.tryAcquire("read", { exempt: true }), { ok: true });
  assert.deepEqual(gate.status().remaining, { read: 10, write: 10 }, "豁免取币不动桶");
  gate.noteLimited({ headers: { "retry-after": "5" } });
  const limited = gate.tryAcquire("read", { exempt: true });
  assert.equal(limited.ok, false);
  assert.equal(limited.reason, "limited");
  assert.equal(limited.retryAt, T0 + 5000, "服务端 limited 窗口对豁免请求照常生效");
  clock.advance(5000);
  assert.deepEqual(gate.tryAcquire("read", { exempt: true }), { ok: true }, "窗口过后豁免放行且仍不扣币");
  assert.deepEqual(gate.status().remaining, { read: 10, write: 10 });
  gate.noteFailure("network");
  const backoff = gate.tryAcquire("read", { exempt: true });
  assert.equal(backoff.ok, false);
  assert.equal(backoff.reason, "backoff", "断网退避对豁免请求照常生效");
  assert.deepEqual(gate.noteSuccess(), { ok: true });
});

test("T19 客户端带身份读：桶打空也放行且不扣币；服务端 limited 窗口内带身份读被本地拒绝（零请求）", async () => {
  const clock = fakeClock(T0);
  const gate = createRateGate({ now: clock.now });
  saturateReads(gate, clock);
  const transport = countingTransport(() => Promise.resolve(okIssues()));
  const client = gh.createGithubClient({
    transport, now: clock.now, rateGate: gate,
    tokenGetter: () => "gh-token-placeholder",
  });
  const before = gate.status().remaining.read;
  const authed = await client.listIssues();
  assert.equal(authed.ok, true, "桶打空，带身份读照常放行");
  assert.equal(transport.calls.length, 1, "真实发出了请求");
  assert.equal(gate.status().remaining.read, before, "不扣本地币");
  /* 服务端 429 → limited 窗口；窗口内带身份读被本地拒绝（零请求、retryAt 给窗口） */
  const transport2 = countingTransport((req, n) => n === 1
    ? Promise.resolve({ status: 429, headers: { "retry-after": "30" }, body: Buffer.from("{}") })
    : Promise.resolve(okIssues()));
  const client2 = gh.createGithubClient({
    transport: transport2, now: clock.now, rateGate: gate,
    tokenGetter: () => "gh-token-placeholder",
  });
  const served = await client2.listIssues();
  assert.equal(served.ok, false);
  assert.equal(served.error, "rate_limited");
  assert.equal(served.status, 429, "服务端 429 原样透出");
  const localRefused = await client2.listIssues();
  assert.equal(localRefused.ok, false);
  assert.equal(localRefused.local, true, "limited 窗口内带身份读也是本地拒绝");
  assert.equal(localRefused.gateState, "limited");
  assert.equal(localRefused.retryAt, T0 + 70000, "窗口＝服务端 retry-after 30s，从 429 时刻（饱和已拨 40s）起算");
  assert.equal(transport2.calls.length, 1, "窗口内零请求");
});

test("T17 gate 选项校验：未知键/非法值抛 TypeError；tryAcquire/noteFailure 只认白名单 kind", () => {
  const clock = fakeClock(T0);
  assert.throws(() => createRateGate({ now: clock.now, unknown: 1 }), TypeError);
  assert.throws(() => createRateGate({ now: 42 }), TypeError);
  assert.throws(() => createRateGate({ readPerMinute: 0 }), TypeError);
  assert.throws(() => createRateGate({ writePerMinute: -1 }), TypeError);
  assert.throws(() => createRateGate({ burst: 0 }), TypeError);
  const gate = createRateGate({ now: clock.now });
  assert.throws(() => gate.tryAcquire("both"), TypeError);
  assert.throws(() => gate.noteFailure("forbidden"), TypeError);
  assert.equal(gate.noteSuccess().ok, true);
  assert.deepEqual(RATE_CONSTANTS, {
    readPerMinute: 30, writePerMinute: 10, burst: 10, minuteMs: 60000,
    backoffBaseMs: 1000, backoffMaxMs: 60000, limitedDefaultMs: 60000,
  });
});

/* ---------------------------------------------------------------- 静态守卫 */

test("T18 静态守卫：两个 cjs 零调度定时器/eval/子进程/env/参考仓库痕迹；唯一 request.setTimeout 为 T031 socket 超时", () => {
  const ghSource = fs.readFileSync(GH_PATH, "utf8");
  const cacheSource = fs.readFileSync(CACHE_PATH, "utf8");
  // community-github.cjs 基线（T031 缺省 transport）恰有一处 request.setTimeout —— socket 级超时参数，
  // 不是调度定时器；剥离该处后不得再出现任何 setTimeout(/setInterval(。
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
  assert.ok(ghSource.includes("createRateGate") && ghSource.includes("classifyFailure") && ghSource.includes("formatReset"));
  assert.ok(cacheSource.includes('require("./community-github.cjs")'));
  assert.ok(cacheSource.includes("ghFormatReset"), "恢复时间文案必须复用 community-github 的 formatReset");
});
