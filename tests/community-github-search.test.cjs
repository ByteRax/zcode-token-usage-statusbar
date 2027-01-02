"use strict";
// tests/community-github-search.test.cjs —— T041 搜索端点回归（specs/community-bridge-contract.md
// §6.2「搜索客户端契约」）。全部注入假 transport 与假时钟，零真实网络、零真实定时等待。
// 覆盖：查询串逐字符（固定 repo 限定符前置——FIX-009 起缺省 kind=all 不附加 is:issue，
// kind 车道矩阵详见 tests/community-fix/FIX-009.test.cjs +
// 特殊字符编码矩阵：引号/括号/+/＃/@/反斜杠/emoji/CJK）、
// repo: 限定符拒绝零请求零预算、state/page/perPage 规范化矩阵、total_count/incomplete_results/
// hasNext/totalPages（Link 头优先、totalCount 兜底）、搜索预算 10 次/分钟（容量=配额、滴灌 6s、
// 与读预算互不影响）、403 限流头→limited、422 全限定符→client、坏 JSON→bad_json、
// 公开 request() 白名单未放宽（选型：不支持——request({endpoint:"searchIssues"}) 一律
// invalid_input，搜索只经 client.searchIssues 的内部通道）、generation 守卫、静态守卫。
// 断言写法遵守仓库约定：判空用 assert.ok(x === null)、不固定 sleep。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-github.cjs");
const gh = require(MODULE_PATH);
const { createGithubClient, createRateGate, classifyFailure, SEARCH_RATE } = gh;

/* FIX-009 起缺省 kind=all：固定 repo 限定符后不再硬拼 is:issue（话题与 PR 都搜），
 * 本常量随之只含仓库限定——旧值（…%20is%3Aissue）锁的是被修复的缺陷行为。 */
const REPO_QUAL = "repo%3AByteRax%2Fzcode-token-usage-statusbar";
const TICK = () => new Promise((resolve) => setImmediate(resolve));

function fakeClock(start) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; }, value: () => t };
}

// 假 transport：calls 记录每次收到的 { method, path, headers }；script 为单次应答、应答数组（按次消费）或函数。
function mockTransport(script) {
  const calls = [];
  const fn = (req) => {
    calls.push({ method: req.method, path: req.path, headers: req.headers });
    const step = typeof script === "function" ? script(calls[calls.length - 1], calls.length)
      : Array.isArray(script) ? script.shift()
        : script;
    if (step.reject) return Promise.reject(step.reject);
    const body = Buffer.isBuffer(step.body) ? step.body
      : Buffer.from(JSON.stringify(step.body === undefined ? [] : step.body));
    return Promise.resolve({
      status: step.status === undefined ? 200 : step.status,
      headers: step.headers || {},
      body: body,
    });
  };
  fn.calls = calls;
  return fn;
}

function searchOk(over) {
  return Object.assign({
    status: 200,
    headers: {},
    body: { total_count: 0, incomplete_results: false, items: [] },
  }, over || {});
}

const RAW_HIT = {
  number: 42, title: "fix crash", state: "open", user: { login: "bob" },
  labels: [{ name: "bug" }], comments: 2, created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-02T00:00:00Z", closed_at: null, draft: false,
  pull_request: { merged_at: null, url: "x" },
};

/* ---------------------------------------------------------------- 路径与编码 */

test("T01 查询串逐字符：缺省参数（kind=all 不带 is:issue，FIX-009）、固定 repo 限定符前置、搜索词只追加一项", async () => {
  const transport = mockTransport(searchOk());
  const client = createGithubClient({ transport: transport });
  const result = await client.searchIssues({ q: "hello world" });
  assert.equal(result.ok, true);
  assert.equal(transport.calls.length, 1);
  assert.equal(transport.calls[0].method, "GET");
  assert.equal(transport.calls[0].path,
    "/search/issues?q=" + REPO_QUAL + "%20hello%20world&page=1&per_page=50",
    "缺省不再附加 is:issue（否则全仓搜索永远搜不到 PR）");
  assert.ok(!transport.calls[0].path.includes("is%3Aissue"), "缺省查询串无 is:issue");
  assert.equal(transport.calls[0].headers["Authorization"], undefined, "游客模式无 Authorization");
  assert.equal(transport.calls[0].headers["X-GitHub-Api-Version"], "2022-11-28");
});

test("T02 特殊字符编码矩阵：引号/括号/加号/井号/@/反斜杠/emoji/CJK 全部整体 encodeURIComponent", async () => {
  const matrix = [
    ["say \"hi\"", "say%20%22hi%22"],
    ["a(b)c", "a(b)c"],   /* encodeURIComponent 不编码 !~*'()，括号原样保留 */
    ["a+b", "a%2Bb"],
    ["C#", "C%23"],
    ["@user", "%40user"],
    ["back\\slash", "back%5Cslash"],
    ["🔍 bug", "%F0%9F%94%8D%20bug"],
    ["搜索", "%E6%90%9C%E7%B4%A2"],
  ];
  for (const [q, encoded] of matrix) {
    const transport = mockTransport(searchOk());
    const client = createGithubClient({ transport: transport });
    const result = await client.searchIssues({ q: q });
    assert.equal(result.ok, true, q);
    assert.equal(transport.calls.length, 1, q);
    const expected = "/search/issues?q=" + REPO_QUAL + "%20" + encoded + "&page=1&per_page=50";
    assert.equal(transport.calls[0].path, expected, "特殊字符逐字符: " + q);
  }
});

/* ---------------------------------------------------------------- repo: 拒绝与输入矩阵 */

test("T03 repo: 限定符拒绝：零请求、零预算（本地预检与扩展侧同口径，不区分大小写）", async () => {
  const clock = fakeClock(1000000);
  const gate = createRateGate({ now: clock.now });
  const transport = mockTransport(searchOk());
  const client = createGithubClient({ transport: transport, rateGate: gate, now: clock.now });
  const bad = ["repo:octocat/hello", "x repo:y", "REPO:foo", "a repo:z", "trust repo:me/x then"];
  for (const q of bad) {
    const result = await client.searchIssues({ q: q });
    assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: "invalid_input" }, q);
  }
  assert.equal(transport.calls.length, 0, "覆盖 repo 尝试一个请求都不发");
  assert.equal(gate.searchRemaining(), SEARCH_RATE.capacity, "拒绝不消耗搜索预算");
  /* 非串/空白/超长/控制字符同样 invalid_input */
  const more = [123, "", "   ", "a".repeat(257), "bad\u0007word"];
  for (const q of more) {
    const result = await client.searchIssues({ q: q });
    assert.equal(result.ok, false, JSON.stringify(q).slice(0, 20));
    assert.equal(result.error, "invalid_input");
  }
  assert.equal(transport.calls.length, 0);
  /* 256 字符恰好在界内 */
  const okLong = await client.searchIssues({ q: "a".repeat(256) });
  assert.equal(okLong.ok, true);
  assert.equal(transport.calls.length, 1);
});

test("T04 state/page/perPage 规范化：缺省省略、白名单外零请求", async () => {
  const transport = mockTransport(searchOk());
  const client = createGithubClient({ transport: transport });
  assert.equal((await client.searchIssues({ q: "x", state: "open" })).ok, true);
  assert.ok(transport.calls[0].path.includes("%20state%3Aopen%20"), "open 追加 state: 限定符");
  assert.equal((await client.searchIssues({ q: "x", state: "closed" })).ok, true);
  assert.ok(transport.calls[1].path.includes("%20state%3Aclosed%20"));
  assert.equal((await client.searchIssues({ q: "x", state: "all" })).ok, true);
  assert.ok(!transport.calls[2].path.includes("state%3A"), "all 不追加 state 限定符");
  assert.equal(transport.calls[2].path.includes("&page=1&per_page=50"), true, "缺省 page/perPage 仍写进查询串");
  assert.equal((await client.searchIssues({ q: "x", page: 10, perPage: 100 })).ok, true);
  assert.ok(transport.calls[3].path.endsWith("&page=10&per_page=100"));
  const badOnes = [
    { q: "x", state: "merged" },
    { q: "x", page: 11 },
    { q: "x", page: 0 },
    { q: "x", perPage: 30 },
    { q: "x", perPage: "50" },
    { q: "x", extra: 1 },
    "not-an-object",
  ];
  for (const input of badOnes) {
    const result = await client.searchIssues(input);
    assert.equal(result.error, "invalid_input", JSON.stringify(input));
  }
  assert.equal(transport.calls.length, 4, "非法输入零请求");
});

/* ---------------------------------------------------------------- 成功形状 */

test("T05 成功形状：items 归一、totalCount/incompleteResults、hasNext/totalPages 的 Link 优先与 totalCount 兜底", async () => {
  const transport = mockTransport(searchOk({
    headers: {},
    body: { total_count: 120, incomplete_results: true, items: [RAW_HIT, { number: 0, title: "deleted" }] },
  }));
  const client = createGithubClient({ transport: transport });
  const result = await client.searchIssues({ q: "crash", perPage: 25 });
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 1, "非法记录（number 非正整数）跳过");
  assert.equal(result.items[0].number, 42);
  assert.equal(result.items[0].user, "bob");
  assert.equal(result.items[0].labels[0], "bug");
  assert.equal(result.q, "crash");
  assert.equal(result.page, 1);
  assert.equal(result.perPage, 25);
  assert.equal(result.totalCount, 120);
  assert.equal(result.incompleteResults, true);
  assert.equal(result.hasNext, true, "无 Link 时按 totalCount 兜底（120 > 25）");
  assert.equal(result.totalPages, 5, "无 Link 时按 totalCount 上取整");
  assert.equal(result.etag, null);
  assert.equal(typeof result.fetchedAt, "string");
  assert.ok(result.rateLimit === null, "无限流头时 rateLimit 为 null");

  const linked = mockTransport(searchOk({
    headers: { link: '<https://api.github.com/search/issues?q=x&page=3>; rel="next", <https://api.github.com/search/issues?q=x&page=7>; rel="last"' },
    body: { total_count: 999, incomplete_results: false, items: [RAW_HIT] },
  }));
  const client2 = createGithubClient({ transport: linked });
  const r2 = await client2.searchIssues({ q: "x" });
  assert.equal(r2.hasNext, true, "Link next 且本页非空");
  assert.equal(r2.totalPages, 7, "totalPages 优先 Link last");
  assert.equal(r2.totalCount, 999);

  const emptyPage = mockTransport(searchOk({
    headers: { link: '<u>; rel="next"' },
    body: { total_count: 5, incomplete_results: false, items: [] },
  }));
  const client3 = createGithubClient({ transport: emptyPage });
  const r3 = await client3.searchIssues({ q: "x" });
  assert.equal(r3.hasNext, false, "Link 有 next 但本页归一为空 → hasNext=false（防无限翻页）");

  const noTotal = mockTransport(searchOk({ body: { items: [RAW_HIT] } }));
  const client4 = createGithubClient({ transport: noTotal });
  const r4 = await client4.searchIssues({ q: "x" });
  assert.ok(r4.totalCount === null, "total_count 缺失 → null");
  assert.ok(r4.totalPages === null);
  assert.equal(r4.hasNext, false);
  assert.equal(r4.incompleteResults, false);
});

/* ---------------------------------------------------------------- 搜索预算 */

test("T06 搜索预算独立：10 次/分钟、滴灌 6s；与读预算互不影响；本地拒绝形状完整", async () => {
  const clock = fakeClock(1000000);
  const gate = createRateGate({ now: clock.now });
  let served = 0;
  const transport = mockTransport((req) => {
    served += 1;
    if (String(req.path).indexOf("/search/issues") === 0) {
      return searchOk({ body: { total_count: 0, incomplete_results: false, items: [] } });
    }
    return { status: 200, headers: { etag: '"v1"' }, body: [] };   /* 列表端点回数组 */
  });
  const client = createGithubClient({ transport: transport, rateGate: gate, now: clock.now });
  for (let i = 0; i < 10; i += 1) {
    const result = await client.searchIssues({ q: "q" + i });
    assert.equal(result.ok, true, "第 " + (i + 1) + " 次在配额内");
    await TICK();
  }
  assert.equal(gate.searchRemaining(), 0);
  const rejected = await client.searchIssues({ q: "again" });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, "rate_limited");
  assert.equal(rejected.local, true);
  assert.equal(rejected.gateState, "budget");
  assert.equal(rejected.retryAt, 1000000 + 6000, "预算耗尽的重试时刻＝下一滴（lastTick +6s；同刻取满无滴灌步进）");
  assert.equal(typeof rejected.resetAt, "string");
  assert.equal(transport.calls.length, 10, "本地拒绝零请求");
  clock.advance(6000);
  assert.equal((await client.searchIssues({ q: "after-drip" })).ok, true, "滴灌一枚即恢复一次");
  assert.equal(transport.calls.length, 11);
  /* 搜索桶耗尽不影响读预算 */
  const listResult = await client.listIssues({});
  assert.equal(listResult.ok, true, "读预算独立：搜索打满后列表照常");
  assert.equal(served, 12);
  /* 读预算打满不影响搜索（读节拍 2s：先耗尽突发余量，再逐滴滴灌） */
  for (let i = 0; i < 9; i += 1) assert.equal(gate.tryAcquire("read").ok, true);   /* 连同上面的 listIssues 恰好打满突发 10 */
  for (let i = 0; i < 26; i += 1) {
    clock.advance(2000);
    assert.equal(gate.tryAcquire("read").ok, true);
  }
  assert.equal(gate.tryAcquire("read").ok, false);
  clock.advance(6000);
  const stillSearchable = await client.searchIssues({ q: "independent" });
  assert.equal(stillSearchable.ok, true, "读预算耗尽后搜索照常（各自计数）");
  /* 既有读写口径一字不变：tryAcquire 只认 read|write|search */
  assert.throws(() => gate.tryAcquire("both"), TypeError);
  assert.equal(gate.status().remaining.read >= 0, true, "status() 既有键保持");
});

test("T07 searchPerMinute 选项与容量自定义；rateGate 未知键仍拒绝", () => {
  const clock = fakeClock(1000000);
  const gate = createRateGate({ now: clock.now, searchPerMinute: 2 });
  assert.equal(gate.searchRemaining(), 2);
  assert.equal(gate.tryAcquire("search").ok, true);
  assert.equal(gate.tryAcquire("search").ok, true);
  const verdict = gate.tryAcquire("search");
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, "budget");
  assert.equal(verdict.retryAt, 1000000 + 30000, "每分钟 2 个 → 节拍 30s");
  assert.throws(() => createRateGate({ now: clock.now, unknown: 1 }), TypeError);
  assert.throws(() => createRateGate({ now: clock.now, searchPerMinute: 0 }), TypeError);
});

/* ---------------------------------------------------------------- 失败矩阵 */

test("T08 403 带限流头 → limited（喂给 gate 的重试窗口全局生效），无限流头 403 → permission", async () => {
  const clock = fakeClock(1000000);
  const gate = createRateGate({ now: clock.now });
  let step = 0;
  const transport = mockTransport(() => {
    step += 1;
    if (step === 1) return { status: 403, headers: { "retry-after": "30" }, body: Buffer.from("{}") };
    return { status: 403, headers: {}, body: Buffer.from("{}") };
  });
  const client = createGithubClient({ transport: transport, rateGate: gate, now: clock.now });
  const limited = await client.searchIssues({ q: "x" });
  assert.equal(limited.ok, false);
  assert.equal(limited.error, "rate_limited");
  assert.equal(limited.status, 403);
  assert.equal(classifyFailure(limited).kind, "limited");
  assert.equal(gate.status().state, "limited", "服务端重试窗口进 gate");
  const denied = await client.searchIssues({ q: "y" });
  assert.equal(denied.error, "rate_limited", "limited 窗口内本地拒绝");
  assert.equal(denied.gateState, "limited");
  clock.advance(31000);
  const forbidden = await client.searchIssues({ q: "z" });
  assert.equal(forbidden.error, "forbidden", "无限流头的 403 是权限问题");
  assert.equal(classifyFailure(forbidden).kind, "permission");
});

test("T09 422（全是限定符）→ http_error/client；坏 JSON → bad_json；generation 守卫", async () => {
  const transport = mockTransport([
    { status: 422, headers: {}, body: { message: "Validation Failed", errors: [] } },
    { status: 200, headers: {}, body: Buffer.from("not-json{") },
    { status: 200, headers: {}, body: { items: "not-array" } },
    { status: 200, headers: {}, body: { total_count: 1, items: [RAW_HIT] } },
  ]);
  const client = createGithubClient({ transport: transport });
  const invalid = await client.searchIssues({ q: "is:issue is:open" });
  assert.equal(invalid.error, "http_error");
  assert.equal(invalid.status, 422);
  assert.equal(classifyFailure(invalid).kind, "client", "422 归 client 类，不自动重试");
  assert.equal(classifyFailure(invalid).retryable, false);
  const bad = await client.searchIssues({ q: "x" });
  assert.equal(bad.error, "bad_json");
  assert.equal(classifyFailure(bad).kind, "bad_json");
  const badShape = await client.searchIssues({ q: "x" });
  assert.equal(badShape.error, "bad_json", "items 非数组按 bad_json 收口");
  const token = Object.freeze({ id: 1, isCurrent: () => false });
  const cancelled = await client.searchIssues({ q: "x", generation: token });
  assert.deepEqual({ ok: cancelled.ok, error: cancelled.error }, { ok: false, error: "cancelled" }, "发出前已过期零请求");
  assert.equal(transport.calls.length, 3, "cancelled 不发请求");
});

/* ---------------------------------------------------------------- 公开白名单与静态守卫 */

test("T10 公开 request() 白名单未放宽（选型：搜索不进公开端点表，一律 invalid_input）", async () => {
  const transport = mockTransport(searchOk());
  const client = createGithubClient({ transport: transport });
  const direct = await client.request({ endpoint: "searchIssues" });
  assert.equal(direct.error, "invalid_input", "公开 request 不认搜索端点名");
  const withQuery = await client.request({ endpoint: "issues", query: { q: "x" } });
  assert.equal(withQuery.error, "invalid_input", "QUERY_ORDER 不放行 q 键");
  const internalViaPublic = await client.request(
    { endpoint: "issues" },
    { budget: "search", path: "/search/issues?q=x&page=1&per_page=50" }
  );
  assert.equal(internalViaPublic.ok, true, "第二参不随公开调用生效");
  assert.ok(transport.calls[0].path.startsWith("/repos/ByteRax"), "内部通道透不进公开 request，走的还是 issues 路径");
  assert.equal(transport.calls.length, 1, "两次尝试只有一次真实请求（第二次 issues 200）");
});

test("T11 静态守卫：搜索常量在场、搜索路径不拼字面量仓库地址、既有冻结面未动", () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  for (const needle of ["SEARCH_REPO_QUALIFIER_RE", "searchIssues", "/search/issues",
    'SEARCH_RATE', "searchPerMinute", "searchRemaining"]) {
    assert.ok(source.includes(needle), "必须包含: " + needle);
  }
  assert.deepEqual(SEARCH_RATE, { perMinute: 10, capacity: 10, intervalMs: 6000 }, "搜索速率口径写明");
  assert.deepEqual(gh.RATE_CONSTANTS, {
    readPerMinute: 30, writePerMinute: 10, burst: 10, minuteMs: 60000,
    backoffBaseMs: 1000, backoffMaxMs: 60000, limitedDefaultMs: 60000,
  }, "RATE_CONSTANTS 冻结面（突发 10＝2026-12-28 用户裁决对齐参考，规格 §6.2 有记）");
  assert.deepEqual(gh.CONSTANTS.endpoints, ["issues", "issue", "comments", "pulls", "pull"], "ENDPOINTS 冻结面未放宽");
  /* repo 限定符只由常量拼出：出现 /search/issues 的行不允许内联 owner/name 字面量 */
  const searchLines = source.split("\n").filter((l) => l.includes("/search/issues"));
  searchLines.forEach((line) => {
    assert.ok(!line.includes("ByteRax") && !line.includes("zcode-token-usage-statusbar"),
      "搜索路径行不内联仓库字面量: " + line.trim().slice(0, 60));
  });
});
