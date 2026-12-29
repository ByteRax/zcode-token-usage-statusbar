"use strict";
/* tests/community-participation.test.cjs —— T064「我的参与」（plugins/zcode-token-usage-statusbar/
 * community-github.cjs 的 client.searchParticipation + community-participation.cjs 服务）离线回归。
 * 全部注入假 transport／假 auth／假时钟与临时目录缓存，零真实网络、零真实 gh。
 * 覆盖：q 只由固定仓库限定符＋服务端登录名拼装（created/commented/mentioned 三类逐字符）、
 * 用户文本进不了 q、三类各自分页（page/perPage 逐字符与边界矩阵）、login 字符集白名单、
 * 未登录零 gh 零 HTTP 且回包 not_connected、账号切换的缓存身份隔离（A 的缓存键 B 读不到）、
 * 限流 403/429 退避（假时钟推进恢复）、搜索预算桶与读桶分账、generation 过期 cancelled（静默）、
 * 服务 spec 的缓存键／车道／焦点与 payload 不含登录名、payload 形状。
 * 断言写法遵守仓库约定：判空用 assert.ok(x === null)、不固定 sleep。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const gh = require(path.join(PLUGIN, "community-github.cjs"));
const { createCommunityParticipation } = require(path.join(PLUGIN, "community-participation.cjs"));
const { createCommunityCache } = require(path.join(PLUGIN, "community-cache.cjs"));

const REPO_QUAL = "repo:ByteRax/zcode-token-usage-statusbar";
const T0 = 1766800000000;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-participation-"));
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

function fakeClock(start) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; }, value: () => t };
}
/* 假 transport：calls 记录每次收到的 { method, path, headers }；script 为单次应答或函数。 */
function mockTransport(script) {
  const calls = [];
  const fn = (req) => {
    calls.push({ method: req.method, path: req.path, headers: req.headers });
    const step = typeof script === "function" ? script(calls[calls.length - 1], calls.length) : script;
    if (step.reject) return Promise.reject(step.reject);
    const body = Buffer.from(JSON.stringify(step.body === undefined ? [] : step.body));
    return Promise.resolve({
      status: step.status === undefined ? 200 : step.status,
      headers: step.headers || {},
      body: body,
    });
  };
  fn.calls = calls;
  return fn;
}
const searchOk = (over) => Object.assign({
  status: 200,
  headers: {},
  body: { total_count: 0, incomplete_results: false, items: [] },
}, over || {});
const decodedQ = (callPath) => decodeURIComponent(callPath.split("?q=")[1].split("&")[0]);

/* 假 auth：脚本化的 status/verify（记调用次数），供连接态闸门用例。 */
function fakeAuth(script) {
  const calls = { status: 0, verify: 0 };
  const out = {
    calls,
    status() { calls.status += 1; return script.status(); },
    verify() { calls.verify += 1; return Promise.resolve().then(script.verify); },
  };
  return out;
}
const connected = (login) => ({ state: "connected", identity: { login, id: 7, avatarUrl: null } });

function makeService(authScript, clientOver) {
  const client = Object.assign({
    searchParticipation(input) { return Promise.resolve(Object.assign({ ok: true, kind: input.kind, page: input.page || 1, perPage: input.perPage || 50, items: [], totalCount: 0, incompleteResults: false, hasNext: false, totalPages: null }, clientOver || {})); },
  }, {});
  const seen = [];
  client.searchParticipation = (input) => { seen.push(input); return Promise.resolve(Object.assign({ ok: true, kind: input.kind, page: input.page || 1, perPage: input.perPage || 50, items: [], totalCount: 0, incompleteResults: false, hasNext: false, totalPages: null }, clientOver || {})); };
  const auth = fakeAuth(authScript);
  const service = createCommunityParticipation({ auth, client });
  return { service, auth, client, seen };
}

/* ======================================================================
 * 一、客户端 searchParticipation：q 拼装与分页
 * ====================================================================== */
test("客户端：三类各自的 q 只由固定仓库限定符＋服务端登录名拼装，无 is:issue、无用户文本", async () => {
  for (const [kind, qualifier] of [["created", "author:"], ["commented", "commenter:"], ["mentioned", "mentions:"]]) {
    const transport = mockTransport(searchOk());
    const client = gh.createGithubClient({ transport });
    const result = await client.searchParticipation({ kind, login: "alice" });
    assert.equal(result.ok, true, kind);
    assert.equal(transport.calls.length, 1, kind);
    assert.equal(transport.calls[0].method, "GET");
    assert.equal(decodedQ(transport.calls[0].path), REPO_QUAL + " " + qualifier + "alice", kind + " 的 q 逐字符");
    assert.equal(transport.calls[0].path.indexOf("/search/issues?") === 0, true, "走搜索端点");
    assert.ok(transport.calls[0].path.indexOf("is%3Aissue") < 0, "参与三类不排 PR（无 is:issue）");
    assert.equal(transport.calls[0].path.endsWith("&page=1&per_page=50"), true, "缺省分页");
    assert.equal(transport.calls[0].headers.Authorization, undefined, "无令牌时不带 Authorization");
  }
});

test("客户端：分页逐字符（page/perPage）与 state 限定符；越界一律 invalid_input 零请求", async () => {
  const transport = mockTransport(searchOk());
  const client = gh.createGithubClient({ transport });
  await client.searchParticipation({ kind: "created", login: "bob", page: 3, perPage: 25 });
  assert.equal(decodedQ(transport.calls[0].path), REPO_QUAL + " author:bob");
  assert.ok(transport.calls[0].path.endsWith("&page=3&per_page=25"));
  await client.searchParticipation({ kind: "mentioned", login: "bob", state: "closed", page: 10, perPage: 100 });
  assert.equal(decodedQ(transport.calls[1].path), REPO_QUAL + " mentions:bob state:closed");
  assert.ok(transport.calls[1].path.endsWith("&page=10&per_page=100"));
  const bad = [
    {}, { kind: "created" }, { kind: "made", login: "bob" },
    { kind: "created", login: "b ob" }, { kind: "created", login: "bob_x" }, { kind: "created", login: "bob/x" },
    { kind: "created", login: "bob", extra: 1 }, { kind: "created", login: "bob", page: 0 },
    { kind: "created", login: "bob", page: 11 }, { kind: "created", login: "bob", page: 1.5 },
    { kind: "created", login: "bob", perPage: 30 }, { kind: "created", login: "bob", perPage: "50" },
    { kind: "created", login: "bob", state: "draft" }, "created", null,
  ];
  for (const input of bad) {
    const out = await client.searchParticipation(input);
    assert.deepEqual({ ok: out.ok, error: out.error }, { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(transport.calls.length, 2, "非法矩阵零请求");
});

test("客户端：响应 shaping（items 归一／totalCount／incompleteResults／hasNext／totalPages 的 Link 优先与 totalCount 兜底）", async () => {
  const raw = { number: 42, title: "fix", state: "closed", user: { login: "alice" }, labels: [], comments: 1, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z", closed_at: null, draft: false, pull_request: { merged_at: "2026-12-03T00:00:00Z", url: "x" } };
  const link = { link: '<https://api.github.com/search/issues?q=x&page=2&per_page=50>; rel="next", <https://api.github.com/search/issues?q=x&page=5&per_page=50>; rel="last"' };
  const transport = mockTransport(searchOk({ headers: link, body: { total_count: 241, incomplete_results: true, items: [raw, { number: 0 }] } }));
  const client = gh.createGithubClient({ transport });
  const out = await client.searchParticipation({ kind: "created", login: "alice" });
  assert.equal(out.ok, true);
  assert.equal(out.items.length, 1, "非法条目跳过");
  assert.equal(out.items[0].number, 42);
  assert.equal(out.kind, "created", "回显服务端已校验的 kind");
  assert.deepEqual({ totalCount: out.totalCount, incompleteResults: out.incompleteResults, hasNext: out.hasNext, totalPages: out.totalPages },
    { totalCount: 241, incompleteResults: true, hasNext: true, totalPages: 5 }, "Link 头优先");
  const noLink = mockTransport(searchOk({ body: { total_count: 101, incomplete_results: false, items: [] } }));
  const client2 = gh.createGithubClient({ transport: noLink });
  const out2 = await client2.searchParticipation({ kind: "commented", login: "alice", page: 2, perPage: 50 });
  assert.equal(out2.hasNext, true, "无 Link 时按 totalCount 兜底（2*50<101）");
  assert.equal(out2.totalPages, 3, "无 Link 时向上取整");
  const badShape = mockTransport(searchOk({ body: { message: "nope" } }));
  const client3 = gh.createGithubClient({ transport: badShape });
  assert.deepEqual({ ok: (await client3.searchParticipation({ kind: "created", login: "alice" })).ok ? true : false, error: (await client3.searchParticipation({ kind: "created", login: "alice" })).error },
    { ok: false, error: "bad_json" }, "整页形状不符按 bad_json");
});

/* ======================================================================
 * 二、限流退避与预算（假时钟）
 * ====================================================================== */
test("限流：429 带服务端重试窗进入 limited；窗口内本地拒绝零请求；假时钟推进到恢复时刻后成功清零", async () => {
  const clock = fakeClock(T0);
  const gate = gh.createRateGate({ now: clock.now });
  let status = 429;
  const headers = () => ({ "retry-after": "30", "x-ratelimit-remaining": "0" });
  const transport = mockTransport((req) => (status === 429 ? { status, headers: headers() } : searchOk({ body: { total_count: 0, incomplete_results: false, items: [] } })));
  const client = gh.createGithubClient({ transport, rateGate: gate, now: clock.now });
  const limited = await client.searchParticipation({ kind: "created", login: "alice" });
  assert.deepEqual({ ok: limited.ok, error: limited.error, status: limited.status }, { ok: false, error: "rate_limited", status: 429 });
  assert.equal(limited.resetAt, new Date(T0 + 30000).toISOString(), "retry-after 换算恢复时刻");
  const localReject = await client.searchParticipation({ kind: "created", login: "alice" });
  assert.deepEqual({ ok: localReject.ok, error: localReject.error, local: localReject.local, gateState: localReject.gateState },
    { ok: false, error: "rate_limited", local: true, gateState: "limited" }, "服务端重试窗口内的本地拒绝");
  assert.equal(transport.calls.length, 1, "窗口内零请求");
  clock.advance(30001);
  status = 200;
  const ok = await client.searchParticipation({ kind: "created", login: "alice" });
  assert.equal(ok.ok, true, "推进过恢复时刻后放行");
  assert.equal(transport.calls.length, 2);
  const again = await client.searchParticipation({ kind: "created", login: "alice" });
  assert.equal(again.ok, true, "成功清零退避与限流态");
  assert.equal(transport.calls.length, 3);
});

test("预算：搜索桶容量＝10 次/分钟、滴灌 6s；耗尽本地拒绝 gateState=budget，与读桶互不占用", async () => {
  const clock = fakeClock(T0);
  const gate = gh.createRateGate({ now: clock.now });
  const transport = mockTransport(searchOk());
  const client = gh.createGithubClient({ transport, rateGate: gate, now: clock.now });
  for (let i = 0; i < 10; i += 1) {
    const out = await client.searchParticipation({ kind: "created", login: "alice" });
    assert.equal(out.ok, true, "第 " + (i + 1) + " 次在预算内");
  }
  const exhausted = await client.searchParticipation({ kind: "created", login: "alice" });
  assert.deepEqual({ ok: exhausted.ok, error: exhausted.error, local: exhausted.local, gateState: exhausted.gateState },
    { ok: false, error: "rate_limited", local: true, gateState: "budget" });
  assert.equal(transport.calls.length, 10, "超预算零请求");
  clock.advance(6001);
  assert.equal((await client.searchParticipation({ kind: "created", login: "alice" })).ok, true, "滴灌一枚后放行");
  assert.equal(gate.status().remaining.read, gh.RATE_CONSTANTS.burst, "搜索桶不占读预算");
});

test("generation 守卫：发出前已过期零请求；完成时过期整包丢弃为 cancelled（页面静默忽略）", async () => {
  const transport = mockTransport(searchOk());
  const client = gh.createGithubClient({ transport });
  const gen = gh.createGeneration();
  const stale = gen.next();
  gen.next();   /* 切分页签：旧代作废 */
  const pre = await client.searchParticipation({ kind: "created", login: "alice", generation: stale });
  assert.deepEqual({ ok: pre.ok, error: pre.error }, { ok: false, error: "cancelled" });
  assert.equal(transport.calls.length, 0, "发出前已过期零请求");
  const token = gen.next();
  const pending = client.searchParticipation({ kind: "created", login: "alice", generation: token });
  gen.next();
  const late = await pending;
  assert.deepEqual({ ok: late.ok, error: late.error }, { ok: false, error: "cancelled" }, "迟到结果丢弃为 cancelled");
  const badShape = await client.searchParticipation({ kind: "created", login: "alice", generation: "nope" });
  assert.equal(badShape.error, "invalid_input", "守卫形状非法 invalid_input");
});

test("search 端点不可达：transport 抛错按 network 收口；服务端 403 无限流头按 forbidden（permission）", async () => {
  const boom = mockTransport({ reject: new Error("down") });
  const client = gh.createGithubClient({ transport: boom });
  const down = await client.searchParticipation({ kind: "created", login: "alice" });
  assert.deepEqual({ ok: down.ok, error: down.error }, { ok: false, error: "network" });
  const verdict = gh.classifyFailure(down);
  assert.equal(verdict.kind, "offline");
  const forbidden = mockTransport({ status: 403, headers: {}, body: { message: "forbidden" } });
  const client2 = gh.createGithubClient({ transport: forbidden });
  const denied = await client2.searchParticipation({ kind: "created", login: "alice" });
  assert.deepEqual({ ok: denied.ok, error: denied.error, status: denied.status }, { ok: false, error: "forbidden", status: 403 });
  assert.equal(gh.classifyFailure(denied).kind, "permission", "无限流头的 403 是权限问题");
});

/* ======================================================================
 * 三、服务模块：连接态闸门与读链规格
 * ====================================================================== */
test("session：未连接零 gh 零 HTTP 回 not_connected；已连接回服务端登录名；verify 失败但会话仍在按会话放行", async () => {
  const guest = makeService({ status: () => ({ state: "guest", identity: null }), verify: () => ({ ok: false, error: "not_logged_in" }) });
  const g = await guest.service.session();
  assert.deepEqual(g, { ok: false, error: "not_connected" });
  assert.equal(guest.auth.calls.verify, 0, "未连接不拉起 gh 探测");

  const unknown = makeService({ status: () => ({ state: "unknown", identity: null }), verify: () => ({ ok: false, error: "not_logged_in" }) });
  assert.deepEqual(await unknown.service.session(), { ok: false, error: "not_connected" });

  let snap = connected("alice");
  const live = makeService({
    status: () => snap,
    verify: () => ({ ok: true, switched: false, identity: { login: "alice", id: 7, avatarUrl: null } }),
  });
  assert.deepEqual(await live.service.session(), { ok: true, login: "alice" });
  assert.equal(live.auth.calls.verify, 1, "已连接会走一次新鲜核对（账号切换对账）");

  const flaky = makeService({
    status: () => connected("alice"),
    verify: () => ({ ok: false, error: "network" }),   /* 探测抖动：会话仍 connected */
  });
  assert.deepEqual(await flaky.service.session(), { ok: true, login: "alice" }, "gh 探测失败不断已连接用户的读链");

  snap = { state: "guest", identity: { login: "bob", id: 9, avatarUrl: null } };
  const switched = makeService({
    status: () => snap,
    verify: () => { snap = { state: "guest", identity: { login: "bob", id: 9, avatarUrl: null } }; return { ok: true, switched: true, identity: snap.identity }; },
  });
  const sw = await switched.service.session();
  assert.deepEqual(sw, { ok: false, error: "not_connected" }, "切换对账把会话降 guest 后明确拒绝，不回退匿名");
});

test("session：身份登录名字符集白名单外（防旁路）按 not_connected 收口；工厂缺依赖抛 TypeError", () => {
  const weird = makeService({ status: () => ({ state: "connected", identity: { login: "bad_login!", id: 1, avatarUrl: null } }), verify: () => ({ ok: true }) });
  return weird.service.session().then((out) => {
    assert.deepEqual(out, { ok: false, error: "not_connected" }, "login 不进 q，除非过字符集白名单");
    assert.throws(() => createCommunityParticipation({ client: { searchParticipation() {} } }), TypeError);
    assert.throws(() => createCommunityParticipation({ auth: fakeAuth({ status: () => null, verify: () => null }) }), TypeError);
  });
});

test("spec：非法输入 invalid_input；合法给出缓存键／独立车道／焦点（翻页不换代）；run 只带 kind＋服务端 login；payload 不含登录名", async () => {
  const svc = makeService({ status: () => connected("alice"), verify: () => ({ ok: true }) });
  for (const input of [null, "x", {}, { kind: "made", login: "alice" }, { kind: "created", login: "a b" }, { kind: "created", login: "alice", page: 0 }, { kind: "created", login: "alice", page: 11 }, { kind: "created", login: "alice", perPage: 30 }, { kind: "created", login: "alice", extra: 1 }]) {
    const built = svc.service.spec(input);
    assert.deepEqual({ ok: built.ok, error: built.error }, { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  const session = { readScope: {} };
  const built = svc.service.spec({ kind: "commented", login: "alice", page: 2, perPage: 25, refresh: true, session });
  assert.equal(built.ok, true);
  const s = built.spec;
  assert.equal(s.key, "mine:commented:2:25", "缓存键 mine:<kind>:<page>:<perPage>");
  assert.equal(s.lane, "participation", "独立车道");
  assert.equal(s.focus, "mine:commented", "焦点只含 kind：翻页不换代、切页签才换代");
  assert.equal(s.refresh, true);
  assert.ok(s.session === session, "实例读会话原样透传");
  const payload = s.payload({ ok: true, page: 2, perPage: 25, items: [{ number: 1 }], totalCount: 7, incompleteResults: true, hasNext: true, totalPages: 1, rateLimit: { remaining: 3 }, login: "alice" });
  assert.deepEqual(payload, {
    kind: "commented", page: 2, perPage: 25, items: [{ number: 1 }],
    totalCount: 7, incompleteResults: true, hasNext: true, totalPages: 1,
  }, "缓存负载：公共话题数据＋分页元数据");
  assert.ok(Object.keys(payload).indexOf("login") < 0, "登录名等身份数据不落缓存 JSON");
  const runResult = await s.run();
  assert.equal(runResult.ok, true);
  assert.deepEqual(svc.seen, [{ kind: "commented", login: "alice", state: "all", page: 2, perPage: 25 }], "run 只交 kind 与服务端 login");
});

/* ======================================================================
 * 四、缓存身份隔离：A 的缓存键 B 读不到（community-cache 按 cacheKey 分桶）
 * ====================================================================== */
test("账号隔离：alice 写入的 mine:* 缓存，bob 与 guest 都读不到；alice 重连原样命中；磁盘快照按身份分桶", async () => {
  const dataPath = fs.mkdtempSync(path.join(TMP, "cache-"));
  const clock = fakeClock(T0);
  const cache = createCommunityCache({ dataPath, now: clock.now });
  const alice = cache.scope("user:alice");
  const saved = alice.set("mine:created:1:50", { kind: "created", page: 1, items: [{ number: 1 }], hasNext: false, totalPages: null });
  assert.deepEqual(saved, { ok: true });
  assert.equal(cache.flush().ok, true);
  assert.deepEqual(alice.get("mine:created:1:50").entry.data.items, [{ number: 1 }], "本人命中");
  assert.equal(alice.get("mine:created:1:50").hit, true);
  const bob = cache.scope("user:bob");
  assert.equal(bob.get("mine:created:1:50").hit, false, "B 的缓存键读不到 A 的数据");
  const guestScope = cache.scope("guest");
  assert.equal(guestScope.get("mine:created:1:50").hit, false, "游客桶同样隔离");
  assert.equal(bob.set("mine:created:1:50", { kind: "created", page: 1, items: [{ number: 2 }] }).ok, true);
  assert.equal(cache.flush().ok, true, "bob 的写入也落盘");
  assert.notDeepEqual(bob.get("mine:created:1:50").entry.data.items, alice.get("mine:created:1:50").entry.data.items, "同键互不覆盖");
  /* 重开缓存（模拟新一代）：磁盘快照按身份分桶读回，账号切换后各自的 mine:* 互不可见 */
  const reopened = createCommunityCache({ dataPath, now: clock.now });
  assert.equal(reopened.scope("user:alice").get("mine:created:1:50").hit, true);
  assert.equal(reopened.scope("user:bob").get("mine:created:1:50").hit, true);
  assert.equal(reopened.scope("guest").get("mine:created:1:50").hit, false);
  const snapshot = JSON.parse(fs.readFileSync(path.join(dataPath, "community", "cache.json"), "utf8"));
  assert.deepEqual(Object.keys(snapshot.ns).sort(), ["user:alice", "user:bob"], "桶键就是身份键（不含登录名以外的数据）");
});
