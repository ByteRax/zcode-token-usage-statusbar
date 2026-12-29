"use strict";
// T031 GitHub 只读客户端回归：全部走注入的假 transport／假 https 模块，零真实网络、零真实定时等待。
// 覆盖：路径与请求头构造（逐字符）、令牌惰性附加、客户端惰性（未调用前零请求）、输入拒绝矩阵、
// 状态码与限流三态（403 限流 vs forbidden）、条件请求 304、超时／超大响应／重定向白名单（两层）、
// 令牌不泄漏（console 与注入 log 全量拦截）、源码静态守卫（固定仓库字面量与禁用模式）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-github.cjs");
const gh = require(MODULE_PATH);

const API_ORIGIN = "https://api.github.com";
const REPO_BASE = "/repos/ByteRax/zcode-token-usage-statusbar";
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const TICK = () => new Promise((resolve) => setImmediate(resolve));

/* ---------------------------------------------------------------- Mock 工具 */

// 假 transport：按脚本逐次应答；calls 记录每次收到的 { method, path, headers }。
function mockTransport(script) {
  const calls = [];
  const fn = (req) => {
    calls.push({ method: req.method, path: req.path, headers: req.headers });
    const step = script.shift();
    if (!step) throw new Error("mock transport: 脚本耗尽");
    if (step.reject) return Promise.reject(step.reject);
    if (step.throw) throw step.throw;
    if (step.resolve !== undefined) return Promise.resolve(step.resolve);
    const body = Buffer.isBuffer(step.body) ? step.body
      : Buffer.from(JSON.stringify(step.body === undefined ? [] : step.body));
    return Promise.resolve({
      status: step.status === undefined ? 200 : step.status,
      headers: step.headers || {},
      body: body,
      aborted: step.aborted === true,
    });
  };
  fn.calls = calls;
  return fn;
}

// 假 https 模块：脚本驱动的 request/response EventEmitter，用于直测缺省 transport（无网络）。
// kind: json（自动回 200 正文）/ redirect（只发 3xx 头）/ timeout|error（测试显式触发）/
//       manual（测试手动驱动 data/end/aborted）。
function makeFakeHttps(scripts) {
  const requests = [];
  let index = 0;
  class FakeResponse extends EventEmitter {
    constructor(script) {
      super();
      this.statusCode = script.status;
      this.headers = script.headers || {};
      this.complete = false;
      this.destroyed = false;
      this.resumed = false;
    }
    resume() { this.resumed = true; }
    destroy() { this.destroyed = true; }
    finish(chunks) {
      this.complete = true;
      for (const chunk of chunks || []) this.emit("data", chunk);
      this.emit("end");
    }
  }
  class FakeRequest extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts || {};
      this.destroyed = false;
      this.onTimeout = null;
      this.response = null;
    }
    setTimeout(ms, cb) { this.onTimeout = cb; return this; }
    destroy() { this.destroyed = true; return this; }
    end() {
      const script = scripts[index++];
      requests.push({ url: this.url, headers: this.opts.headers, req: this, script: script || null });
      if (!script) return;
      if (script.kind === "timeout" || script.kind === "error") return;   // 由测试显式触发
      setImmediate(() => {
        if (this.destroyed) return;
        const res = new FakeResponse(script);
        this.response = res;
        this.emit("response", res);
        if (script.kind === "manual" || script.kind === "redirect") return;
        setImmediate(() => res.finish([Buffer.from(script.body || "")]));
      });
    }
  }
  const lib = {
    request(url, opts) {
      const req = new FakeRequest(opts);
      req.url = String(url);
      return req;
    },
  };
  return { lib: lib, requests: requests };
}

function clientWithFakeHttps(scripts) {
  const fake = makeFakeHttps(scripts);
  const client = gh.createGithubClient({ transport: gh.createDefaultTransport({ https: fake.lib }) });
  return { fake: fake, client: client };
}

/* ---------------------------------------------------------------- 常量与导出形状 */

test("T01 导出与常量冻结：固定源、固定仓库、上限与白名单原样暴露", () => {
  assert.equal(typeof gh.createGithubClient, "function");
  assert.equal(typeof gh.getGithubClient, "function");
  assert.equal(typeof gh.createDefaultTransport, "function");
  assert.equal(gh.CONSTANTS.apiOrigin, API_ORIGIN);
  assert.equal(gh.CONSTANTS.repoOwner, "ByteRax");
  assert.equal(gh.CONSTANTS.repoName, "zcode-token-usage-statusbar");
  assert.equal(gh.CONSTANTS.repoBase, REPO_BASE);
  assert.equal(gh.CONSTANTS.apiVersion, "2022-11-28");
  assert.equal(gh.CONSTANTS.defaultTimeoutMs, 15000);
  assert.equal(gh.CONSTANTS.maxBodyBytes, MAX_BODY_BYTES);
  assert.equal(gh.CONSTANTS.maxRedirects, 4);
  assert.deepEqual([...gh.CONSTANTS.endpoints], ["issues", "issue", "comments", "pulls", "pull"]);
  assert.deepEqual([...gh.CONSTANTS.perPageValues], [25, 50, 100]);
  assert.throws(() => { "use strict"; gh.CONSTANTS.apiOrigin = "https://evil.example.com"; }, TypeError);
  const client = gh.createGithubClient({ transport: mockTransport([]) });
  assert.equal(typeof client.request, "function");
  assert.equal(typeof client.listIssues, "function");
});

test("T26 create 期选项校验：非函数的 transport/now/tokenGetter/log 立即 TypeError", () => {
  assert.throws(() => gh.createGithubClient({ transport: "x" }), TypeError);
  assert.throws(() => gh.createGithubClient({ now: 1 }), TypeError);
  assert.throws(() => gh.createGithubClient({ tokenGetter: true }), TypeError);
  assert.throws(() => gh.createGithubClient({ log: "no" }), TypeError);
  assert.doesNotThrow(() => gh.createGithubClient({ transport: mockTransport([]) }));
});

/* ---------------------------------------------------------------- 请求构造 */

test("T02 游客请求：完整查询的路径逐字符精确，头含 UA/Accept/API 版本且无 Authorization", async () => {
  const transport = mockTransport([{ body: [] }]);
  const client = gh.createGithubClient({ transport });
  const result = await client.request({
    endpoint: "issues",
    query: { state: "all", sort: "updated", direction: "desc", page: 2, per_page: 50, since: "2026-01-01T00:00:00Z" },
  });
  assert.equal(result.ok, true);
  assert.equal(transport.calls.length, 1);
  const call = transport.calls[0];
  assert.equal(call.method, "GET");
  assert.equal(call.path,
    REPO_BASE + "/issues?state=all&sort=updated&direction=desc&page=2&per_page=50&since=2026-01-01T00%3A00%3A00Z");
  assert.equal(call.headers["User-Agent"], "zcode-token-usage-statusbar-community");
  assert.equal(call.headers["Accept"], "application/vnd.github+json");
  assert.equal(call.headers["X-GitHub-Api-Version"], "2022-11-28");
  assert.equal(Object.prototype.hasOwnProperty.call(call.headers, "Authorization"), false);
});

test("T03 最小请求：无 query 时不带问号", async () => {
  const transport = mockTransport([{ body: [] }]);
  const client = gh.createGithubClient({ transport });
  await client.request({ endpoint: "issues" });
  assert.equal(transport.calls[0].path, REPO_BASE + "/issues");
});

test("T04 各端点路径：issue/pull/commissions 由模块拼装，number 恰好出现一次", async () => {
  const paths = [
    ["issue", 5, null, REPO_BASE + "/issues/5"],
    ["pull", 7, null, REPO_BASE + "/pulls/7"],
    ["comments", 9, null, REPO_BASE + "/issues/9/comments"],
    ["pulls", undefined, null, REPO_BASE + "/pulls"],
    ["comments", 1, { per_page: 100 }, REPO_BASE + "/issues/1/comments?per_page=100"],
    ["issues", undefined, { state: "open", per_page: 25 }, REPO_BASE + "/issues?state=open&per_page=25"],
  ];
  for (const [endpoint, number, query, expected] of paths) {
    const transport = mockTransport([{ body: [] }]);
    const client = gh.createGithubClient({ transport });
    const result = await client.request({ endpoint, number, query });
    assert.equal(result.ok, true, endpoint);
    assert.equal(transport.calls[0].path, expected, endpoint);
  }
});

test("T05 令牌：tokenGetter 给串才带 Bearer；空串/非串/抛错都按游客", async () => {
  const TOKEN = "ghp_fake-token-for-tests-only";
  const seen = [];
  const cases = [
    [() => TOKEN, true],
    [() => "", false],
    [() => 42, false],
    [() => null, false],
    [() => { throw new Error("no token"); }, false],
    [undefined, false],
  ];
  for (const [getter, expectAuth] of cases) {
    const transport = mockTransport([{ body: [] }]);
    const client = gh.createGithubClient({ transport, tokenGetter: getter });
    await client.request({ endpoint: "issues" });
    const headers = transport.calls[0].headers;
    if (expectAuth) {
      assert.equal(headers["Authorization"], "Bearer " + TOKEN);
      seen.push("auth");
    } else {
      assert.equal(Object.prototype.hasOwnProperty.call(headers, "Authorization"), false);
      seen.push("guest");
    }
  }
  assert.deepEqual(seen, ["auth", "guest", "guest", "guest", "guest", "guest"]);
});

test("T06 条件请求：etag 进 If-None-Match，304 回 notModified", async () => {
  const transport = mockTransport([{ status: 304, headers: { etag: '"abc123"' }, body: Buffer.alloc(0) }]);
  const client = gh.createGithubClient({ transport });
  const result = await client.request({ endpoint: "issues", etag: '"abc123"' });
  assert.equal(transport.calls[0].headers["If-None-Match"], '"abc123"');
  assert.deepEqual({ ok: result.ok, notModified: result.notModified, status: result.status },
    { ok: true, notModified: true, status: 304 });
  assert.equal(result.items, undefined);
});

test("T07 惰性：创建客户端与 getGithubClient 都不发请求，计数为 0", () => {
  const counter1 = mockTransport([{ body: [] }]);
  gh.createGithubClient({ transport: counter1 });
  assert.equal(counter1.calls.length, 0);
  const counter2 = mockTransport([{ body: [] }]);
  const shared = gh.getGithubClient({ transport: counter2 });
  assert.equal(counter2.calls.length, 0);
  assert.equal(gh.getGithubClient(), shared);
  assert.equal(counter2.calls.length, 0);
});

/* ---------------------------------------------------------------- 输入拒绝矩阵 */

test("T08 端点拒绝：非白名单/URL/路径片段/空白/控制字符 → invalid_input 且零请求", async () => {
  const transport = mockTransport([{ body: [] }]);
  const client = gh.createGithubClient({ transport });
  const bad = [undefined, null, 42, "", "release", "issues2", "Issues", "../issues", "issues/../pulls",
    "https://evil.example.com/issues", "http://x/issues", "//issues", "iss ues", "issues\n", "issues\\", "/issues"];
  for (const endpoint of bad) {
    const result = await client.request({ endpoint });
    assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: "invalid_input" }, String(endpoint));
  }
  assert.equal(transport.calls.length, 0);
});

test("T09 帖号拒绝：非正整数不发请求；列表端点带 number 也拒绝；缺 number 拒绝", async () => {
  const transport = mockTransport([{ body: [] }]);
  const client = gh.createGithubClient({ transport });
  for (const number of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "3", null, Number.MAX_SAFE_INTEGER + 1]) {
    const result = await client.request({ endpoint: "issue", number });
    assert.equal(result.error, "invalid_input", String(number));
  }
  assert.equal((await client.request({ endpoint: "comments" })).error, "invalid_input");
  assert.equal((await client.request({ endpoint: "issues", number: 3 })).error, "invalid_input");
  assert.equal((await client.request({ endpoint: "pulls", number: 3 })).error, "invalid_input");
  assert.equal(transport.calls.length, 0);
});

test("T10 查询拒绝：未知键/坏枚举/坏分页/坏 since 全部 invalid_input 且零请求", async () => {
  const transport = mockTransport([{ body: [] }]);
  const client = gh.createGithubClient({ transport });
  const badQueries = [
    "x", [], { unknown: 1 }, { state: "ALL" }, { state: "open " }, { state: 1 },
    { sort: "hot" }, { direction: "up" },
    { page: 0 }, { page: -2 }, { page: "1" }, { page: 1.5 },
    { per_page: 10 }, { per_page: 47 }, { per_page: "50" }, { per_page: 25.5 },
    { since: "yesterday" }, { since: "2026-13-01T00:00:00Z" }, { since: "2026-01-01" }, { since: 123 },
    { since: "2026-01-01T00:00:00Z " }, { state: "all", bogus: "x" },
  ];
  for (const query of badQueries) {
    const result = await client.request({ endpoint: "issues", query });
    assert.equal(result.error, "invalid_input", JSON.stringify(query));
  }
  assert.equal(transport.calls.length, 0);
});

test("T11 输入对象拒绝：非严格对象/未知键/脏 etag → invalid_input；弱 ETag 合法", async () => {
  const transport = mockTransport([{ body: [] }, { body: [] }]);
  const client = gh.createGithubClient({ transport });
  for (const input of [null, "issues", [], 42, true, { endpoint: "issues", url: "https://x" }, { endpoint: "issues", etag: 42 },
    { endpoint: "issues", etag: '"a"//' }, { endpoint: "issues", etag: '"a"\r\nX: y' }, { endpoint: "issues", etag: "" }]) {
    const result = await client.request(input);
    assert.equal(result.error, "invalid_input", JSON.stringify(input));
  }
  assert.equal((await gh.createGithubClient({ transport: mockTransport([]) }).listIssues("x")).error, "invalid_input");
  assert.equal((await gh.createGithubClient({ transport: mockTransport([]) }).listIssues({ perPage: 50, bogus: 1 })).error, "invalid_input");
  const ok = await client.request({ endpoint: "issues", etag: 'W/"abc"' });
  assert.equal(ok.ok, true);
  assert.equal(transport.calls[0].headers["If-None-Match"], 'W/"abc"');
});

/* ---------------------------------------------------------------- 200/304 与响应头 */

test("T12 200 解析：items 拆出，ETag/Link/限流头以安全子集回传", async () => {
  const transport = mockTransport([{
    body: [{ number: 1, title: "a" }, { number: 2, title: "b" }],
    headers: {
      etag: '"abc123"',
      link: '<https://api.github.com/repositories/1/issues?page=2>; rel="next", <https://api.github.com/repositories/1/issues?page=9>; rel="last"',
      "x-ratelimit-limit": "60", "x-ratelimit-remaining": "59", "x-ratelimit-reset": "1800000000", "x-ratelimit-used": "1",
      "set-cookie": "should-not-leak=1",
    },
  }]);
  const client = gh.createGithubClient({ transport });
  const result = await client.listIssues({ state: "all", perPage: 50 });
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[1].number, 2);
  assert.equal(result.headers.etag, '"abc123"');
  assert.match(result.headers.link, /rel="next"/);
  assert.deepEqual(result.headers.rateLimit, { limit: 60, remaining: 59, reset: 1800000000, used: 1 });
  assert.equal(JSON.stringify(result.headers).includes("should-not-leak"), false);
});

test("T13 listIssues 透传 304 与失败结果，不造空 items", async () => {
  const transport = mockTransport([{ status: 304, body: Buffer.alloc(0) }]);
  const client = gh.createGithubClient({ transport });
  const result = await client.listIssues({ state: "open" });
  assert.deepEqual({ ok: result.ok, notModified: result.notModified, status: result.status },
    { ok: true, notModified: true, status: 304 });
  assert.equal(result.items, undefined);
  const failed = await gh.createGithubClient({ transport: mockTransport([{ status: 404, body: {} }]) }).listIssues({});
  assert.deepEqual({ ok: failed.ok, error: failed.error, status: failed.status }, { ok: false, error: "not_found", status: 404 });
});

/* ---------------------------------------------------------------- 重定向（注入 transport 层） */

test("T14 跨源重定向：任何非固定源目标都 redirect_rejected 且零跟随", async () => {
  const locations = ["https://evil.example.com/a", "//evil.example.com/a", "http://api.github.com/x",
    "https://api.github.com.evil.com/x", "https://user:pass@api.github.com/x"];
  for (const location of locations) {
    const transport = mockTransport([{ status: 302, headers: { location }, body: Buffer.alloc(0) }]);
    const client = gh.createGithubClient({ transport });
    const result = await client.request({ endpoint: "issues" });
    assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: "redirect_rejected" }, location);
    assert.equal(transport.calls.length, 1, location);
  }
});

test("T15 同源重定向：相对/绝对目标跟随；4 跳内成功，第 5 跳拒绝；缺 Location 拒绝", async () => {
  const follow = mockTransport([
    { status: 302, headers: { location: "/x?a=1" }, body: Buffer.alloc(0) },
    { body: ["ok"] },
  ]);
  const clientA = gh.createGithubClient({ transport: follow });
  const okA = await clientA.request({ endpoint: "issues" });
  assert.equal(okA.ok, true);
  assert.equal(follow.calls.length, 2);
  assert.equal(follow.calls[1].path, "/x?a=1");

  const abs = mockTransport([
    { status: 302, headers: { location: API_ORIGIN + "/y?b=2" }, body: Buffer.alloc(0) },
    { body: [] },
  ]);
  const okB = await gh.createGithubClient({ transport: abs }).request({ endpoint: "issues" });
  assert.equal(okB.ok, true);
  assert.equal(abs.calls[1].path, "/y?b=2");

  const four = mockTransport([
    { status: 302, headers: { location: "/1" }, body: Buffer.alloc(0) },
    { status: 302, headers: { location: "/2" }, body: Buffer.alloc(0) },
    { status: 302, headers: { location: "/3" }, body: Buffer.alloc(0) },
    { status: 302, headers: { location: "/4" }, body: Buffer.alloc(0) },
    { body: [] },
  ]);
  const okC = await gh.createGithubClient({ transport: four }).request({ endpoint: "issues" });
  assert.equal(okC.ok, true);
  assert.equal(four.calls.length, 5);
  assert.equal(four.calls[4].path, "/4");

  const five = mockTransport([
    { status: 302, headers: { location: "/1" }, body: Buffer.alloc(0) },
    { status: 302, headers: { location: "/2" }, body: Buffer.alloc(0) },
    { status: 302, headers: { location: "/3" }, body: Buffer.alloc(0) },
    { status: 302, headers: { location: "/4" }, body: Buffer.alloc(0) },
    { status: 302, headers: { location: "/5" }, body: Buffer.alloc(0) },
  ]);
  const rejected = await gh.createGithubClient({ transport: five }).request({ endpoint: "issues" });
  assert.equal(rejected.error, "redirect_rejected");
  assert.equal(five.calls.length, 5);

  const noLocation = mockTransport([{ status: 301, body: Buffer.alloc(0) }]);
  const missing = await gh.createGithubClient({ transport: noLocation }).request({ endpoint: "issues" });
  assert.equal(missing.error, "redirect_rejected");
  assert.equal(noLocation.calls.length, 1);
});

/* ---------------------------------------------------------------- 传输失败与超大响应 */

test("T16 transport 失败映射：timeout/response_too_large 透传，其余归 network", async () => {
  const timeout = await gh.createGithubClient({ transport: mockTransport([
    { reject: Object.assign(new Error("t"), { code: "timeout" }) },
  ]) }).request({ endpoint: "issues" });
  assert.equal(timeout.error, "timeout");

  const tooLarge = await gh.createGithubClient({ transport: mockTransport([
    { reject: Object.assign(new Error("r"), { code: "response_too_large" }) },
  ]) }).request({ endpoint: "issues" });
  assert.equal(tooLarge.error, "response_too_large");

  for (const step of [
    { reject: Object.assign(new Error("w"), { code: "weird" }) },
    { reject: new Error("plain") },
    { throw: new Error("sync throw") },
    { resolve: null },
    { resolve: { status: 200, headers: {}, body: "not-a-buffer" } },
  ]) {
    const result = await gh.createGithubClient({ transport: mockTransport([step]) }).request({ endpoint: "issues" });
    assert.equal(result.error, "network", JSON.stringify(step).slice(0, 60));
  }
});

test("T17 超大响应：超出 10MB 上限即 response_too_large；aborted 标记同样收口", async () => {
  const big = await gh.createGithubClient({ transport: mockTransport([
    { body: Buffer.alloc(MAX_BODY_BYTES + 1) },
  ]) }).request({ endpoint: "issues" });
  assert.deepEqual({ ok: big.ok, error: big.error }, { ok: false, error: "response_too_large" });

  const aborted = await gh.createGithubClient({ transport: mockTransport([
    { body: Buffer.alloc(16), aborted: true },
  ]) }).request({ endpoint: "issues" });
  assert.equal(aborted.error, "response_too_large");

  const exact = await gh.createGithubClient({ transport: mockTransport([
    { body: Buffer.from("[" + " ".repeat(MAX_BODY_BYTES - 2) + "]") },   // 恰好 10MB 的合法 JSON
  ]) }).request({ endpoint: "issues" });
  assert.equal(exact.ok, true);   // 恰好等于上限不算超
});

/* ---------------------------------------------------------------- 状态码与限流三态 */

test("T18 状态码映射：401/403(无头)/404/500/422 各归其位", async () => {
  const cases = [
    [401, "auth_failed"], [403, "forbidden"], [404, "not_found"], [500, "http_error"], [422, "http_error"],
  ];
  for (const [status, expected] of cases) {
    const result = await gh.createGithubClient({ transport: mockTransport([{ status, body: {} }]) })
      .request({ endpoint: "issues" });
    assert.deepEqual({ ok: result.ok, error: result.error, status: result.status },
      { ok: false, error: expected, status });
  }
});

test("T19 限流三态：403 带限流头 → rate_limited + resetAt；retry-after 用注入时钟换算；429 直接限流", async () => {
  const byReset = await gh.createGithubClient({ transport: mockTransport([
    { status: 403, body: {}, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800000000" } },
  ]) }).request({ endpoint: "issues" });
  assert.equal(byReset.error, "rate_limited");
  assert.equal(byReset.resetAt, new Date(1800000000 * 1000).toISOString());
  assert.equal(byReset.headers.rateLimit.remaining, 0);

  const byRetryAfter = await gh.createGithubClient({
    now: () => 1000000,
    transport: mockTransport([{ status: 403, body: {}, headers: { "retry-after": "120" } }]),
  }).request({ endpoint: "issue", number: 7 });
  assert.equal(byRetryAfter.error, "rate_limited");
  assert.equal(byRetryAfter.resetAt, new Date(1000000 + 120 * 1000).toISOString());

  const fourTwentyNine = await gh.createGithubClient({ transport: mockTransport([
    { status: 429, body: {} },
  ]) }).request({ endpoint: "issues" });
  assert.equal(fourTwentyNine.error, "rate_limited");
  assert.equal(fourTwentyNine.resetAt, undefined);

  const bareForbidden = await gh.createGithubClient({ transport: mockTransport([
    { status: 403, body: {}, headers: { "x-ratelimit-remaining": "59" } },
  ]) }).request({ endpoint: "issues" });
  assert.equal(bareForbidden.error, "forbidden");   // 剩余额度未耗尽且无其它限流头 → 权限问题
});

/* ---------------------------------------------------------------- 令牌不泄漏 */

test("T20 令牌不泄漏：console 与注入 log 全量拦截，各种失败链路输出与结果对象都无令牌", async () => {
  const TOKEN = "LEAKMARK-zq7-9f3a-secret-token";
  const seen = [];
  const show = (value) => {
    if (typeof value === "string") return value;
    try { return JSON.stringify(value); } catch (e) { return String(value); }
  };
  const patched = ["log", "info", "warn", "error", "debug"];
  const originals = {};
  for (const key of patched) {
    originals[key] = console[key];
    console[key] = (...args) => seen.push(args.map(show).join(" "));
  }
  const results = [];
  try {
    const transport = mockTransport([
      { status: 500, body: {} },
      { body: Buffer.from("{oops") },
      { reject: Object.assign(new Error("t"), { code: "timeout" }) },
      { throw: new Error("socket down") },
      { status: 403, body: {}, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800000000" } },
      { body: [] },
    ]);
    const client = gh.createGithubClient({
      transport,
      tokenGetter: () => TOKEN,
      log: (...args) => seen.push("log " + args.map(show).join(" ")),
    });
    results.push(await client.request({ endpoint: "issues" }));
    results.push(await client.request({ endpoint: "issues" }));
    results.push(await client.request({ endpoint: "issues" }));
    results.push(await client.request({ endpoint: "issues" }));
    results.push(await client.request({ endpoint: "issues" }));
    results.push(await client.listIssues({ perPage: 100 }));
    assert.equal(transport.calls.length, 6);
    for (const call of transport.calls) {
      assert.equal(call.headers["Authorization"], "Bearer " + TOKEN);   // 令牌只存在于请求头
    }
  } finally {
    for (const key of patched) console[key] = originals[key];
  }
  const blob = seen.join("\n") + "\n" + JSON.stringify(results);
  assert.ok(!blob.includes("LEAKMARK"), "令牌特征串不得出现在任何日志或结果里");
  assert.ok(!blob.includes(TOKEN));
});

/* ---------------------------------------------------------------- 缺省 transport（假 https，直测真实实现） */

test("T21 缺省 transport 200：请求 URL 固定源，请求头透传，正文聚合", async () => {
  const { fake, client } = clientWithFakeHttps([{ kind: "json", status: 200, headers: { etag: '"e1"' }, body: '{"x":1}' }]);
  const result = await client.request({ endpoint: "issues" });
  assert.equal(fake.requests.length, 1);
  assert.equal(fake.requests[0].url, API_ORIGIN + REPO_BASE + "/issues");
  assert.equal(fake.requests[0].headers["User-Agent"], "zcode-token-usage-statusbar-community");
  assert.equal(fake.requests[0].headers["X-GitHub-Api-Version"], "2022-11-28");
  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { x: 1 });
  assert.equal(result.headers.etag, '"e1"');
});

test("T22 缺省 transport 超时：到点销毁请求并归 timeout", async () => {
  const { fake, client } = clientWithFakeHttps([{ kind: "timeout" }]);
  const promise = client.request({ endpoint: "issues" });
  assert.equal(typeof fake.requests[0].req.onTimeout, "function", "已挂超时回调");
  fake.requests[0].req.onTimeout();
  const result = await promise;
  assert.equal(result.error, "timeout");
  assert.equal(fake.requests[0].req.destroyed, true);
});

test("T23 缺省 transport 超大响应：声明超限先拒；流式超限中途截断中止", async () => {
  const declared = clientWithFakeHttps([
    { kind: "json", status: 200, headers: { "content-length": String(MAX_BODY_BYTES + 1) }, body: "x" },
  ]);
  const r1 = await declared.client.request({ endpoint: "issues" });
  assert.equal(r1.error, "response_too_large");
  assert.equal(declared.fake.requests[0].req.destroyed, true);

  const streamed = clientWithFakeHttps([{ kind: "manual", status: 200, headers: {} }]);
  const promise = streamed.client.request({ endpoint: "issues" });
  await TICK();
  const res = streamed.fake.requests[0].req.response;
  res.emit("data", Buffer.alloc(MAX_BODY_BYTES));
  res.emit("data", Buffer.alloc(2));
  const r2 = await promise;
  assert.equal(r2.error, "response_too_large");
  assert.equal(streamed.fake.requests[0].req.destroyed, true);
  assert.equal(res.destroyed, true);
});

test("T24 缺省 transport 重定向：同源逐跳跟随（请求头保持），4 跳内成功、第 5 跳拒绝、跨源零跟随", async () => {
  const redirect = (location) => ({ kind: "redirect", status: 302, headers: { location } });

  const chain = clientWithFakeHttps([redirect("/a"), redirect("/b"), { kind: "json", status: 200, body: "[]" }]);
  const ok = await chain.client.request({ endpoint: "issues" });
  assert.equal(ok.ok, true);
  assert.equal(chain.fake.requests.length, 3);
  assert.equal(chain.fake.requests[1].url, API_ORIGIN + "/a");
  assert.equal(chain.fake.requests[2].url, API_ORIGIN + "/b");

  const fourHops = clientWithFakeHttps([
    redirect("/1"), redirect("/2"), redirect("/3"), redirect("/4"), { kind: "json", status: 200, body: "[]" },
  ]);
  assert.equal((await fourHops.client.request({ endpoint: "issues" })).ok, true);
  assert.equal(fourHops.fake.requests.length, 5);

  const fiveHops = clientWithFakeHttps([redirect("/1"), redirect("/2"), redirect("/3"), redirect("/4"), redirect("/5")]);
  assert.equal((await fiveHops.client.request({ endpoint: "issues" })).error, "redirect_rejected");
  assert.equal(fiveHops.fake.requests.length, 5);

  const cross = clientWithFakeHttps([redirect("https://evil.example.com/")]);
  assert.equal((await cross.client.request({ endpoint: "issues" })).error, "redirect_rejected");
  assert.equal(cross.fake.requests.length, 1);

  // 同源跳保持全部请求头（含 Authorization）；跨源从未发生第二跳
  const tokenChain = clientWithFakeHttps([redirect("/a"), { kind: "json", status: 200, body: "[]" }]);
  const tokenClient = gh.createGithubClient({
    tokenGetter: () => "ghp_hop-test-token",
    transport: gh.createDefaultTransport({ https: tokenChain.fake.lib }),
  });
  const okToken = await tokenClient.request({ endpoint: "issues" });
  assert.equal(okToken.ok, true);
  assert.equal(tokenChain.fake.requests[0].headers["Authorization"], "Bearer ghp_hop-test-token");
  assert.equal(tokenChain.fake.requests[1].headers["Authorization"], "Bearer ghp_hop-test-token");
});

test("T25 缺省 transport 网络失败：error 事件、aborted、不完整响应都归 network", async () => {
  const errored = clientWithFakeHttps([{ kind: "error" }]);
  const p1 = errored.client.request({ endpoint: "issues" });
  errored.fake.requests[0].req.emit("error", new Error("ECONNRESET"));
  assert.equal((await p1).error, "network");

  const aborted = clientWithFakeHttps([{ kind: "manual", status: 200, headers: {} }]);
  const p2 = aborted.client.request({ endpoint: "issues" });
  await TICK();
  aborted.fake.requests[0].req.response.emit("aborted");
  assert.equal((await p2).error, "network");

  const incomplete = clientWithFakeHttps([{ kind: "manual", status: 200, headers: {} }]);
  const p3 = incomplete.client.request({ endpoint: "issues" });
  await TICK();
  incomplete.fake.requests[0].req.response.emit("end");   // complete 仍为 false
  assert.equal((await p3).error, "network");
});

/* ---------------------------------------------------------------- 源码静态守卫 */

test("T27 静态守卫：固定仓库与 API 源字面量在场，禁用模式与参考项目痕迹不在场", () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  for (const needle of ["ByteRax", "zcode-token-usage-statusbar", "https://api.github.com",
    "2022-11-28", "If-None-Match", "application/vnd.github+json"]) {
    assert.ok(source.includes(needle), "必须包含: " + needle);
  }
  for (const banned of ["child_process", "shell: true", "eval(", "new Function(", "process.env",
    "setInterval(", "#161", "antigravity", 'require("http")']) {
    assert.ok(!source.includes(banned), "不得出现: " + banned);
  }
  assert.doesNotMatch(source, /Iv1\.[0-9a-f]{16}/);   // OAuth 客户端 ID 形状
  assert.doesNotMatch(source, /\b[0-9a-f]{40}\b/);    // 客户端密钥形状
});

/* ---------------------------------------------------------------- 本轮追加：Promise 令牌与 401 拒绝钩子 */

const GH_FAKE_TOKEN = "gho_" + "y".repeat(36);   // 伪造样例（非真实凭据）

test("T27 令牌为 Promise：每笔请求前 await 取值并带 Bearer；拒绝／解出非串都按游客；无 getter 时不碰 getter", async () => {
  let calls = 0;
  // Promise getter：同步阶段不发车，await 后发车并带头。
  const transport1 = mockTransport([{ body: [] }, { body: [] }]);
  const client1 = gh.createGithubClient({ transport: transport1, tokenGetter: () => { calls += 1; return Promise.resolve(GH_FAKE_TOKEN); } });
  const p = client1.request({ endpoint: "issues" });
  assert.equal(transport1.calls.length, 0, "Promise 令牌在发车前等待（同步阶段零请求）");
  await p;
  assert.equal(transport1.calls[0].headers["Authorization"], "Bearer " + GH_FAKE_TOKEN);
  assert.equal(calls, 1, "每笔请求恰取一次令牌");

  // 第二笔请求再次取值（每笔都等）。
  await client1.request({ endpoint: "issues" });
  assert.equal(calls, 2);
  assert.equal(transport1.calls[1].headers["Authorization"], "Bearer " + GH_FAKE_TOKEN);

  // Promise 拒绝／解出非串：按游客匿名，绝不让 getter 异常打断请求链。
  const transport2 = mockTransport([{ body: [] }, { body: [] }]);
  let i = 0;
  const client2 = gh.createGithubClient({
    transport: transport2,
    tokenGetter: () => (i++ === 0 ? Promise.reject(new Error("injected getter failure")) : Promise.resolve(42)),
  });
  await client2.request({ endpoint: "issues" });
  await client2.request({ endpoint: "issues" });
  assert.equal(Object.prototype.hasOwnProperty.call(transport2.calls[0].headers, "Authorization"), false, "拒绝→匿名");
  assert.equal(Object.prototype.hasOwnProperty.call(transport2.calls[1].headers, "Authorization"), false, "非串→匿名");

  // 同步回值路径不发微任务（既有同步发车语义不变，缺省 transport 用例依赖）。
  const transport3 = mockTransport([{ body: [] }]);
  const client3 = gh.createGithubClient({ transport: transport3, tokenGetter: () => GH_FAKE_TOKEN });
  const p3 = client3.request({ endpoint: "issues" });
  assert.equal(transport3.calls.length, 1, "同步令牌：transport 同步发车");
  await p3;
  assert.equal(transport3.calls[0].headers["Authorization"], "Bearer " + GH_FAKE_TOKEN);
});

test("T28 401 拒绝钩子与匿名重发（C02）：带令牌 401 → onTokenRejected 恰调一次且无参 → 当次匿名重发恰一次；匿名 401 与其它状态不调", async () => {
  // 带令牌 401：钩子恰一次，随后当次匿名重发一次；匿名成功 → 结果照常返回并带 authExpired:true。
  let rejected = 0;
  const t1 = mockTransport([
    { status: 401, headers: {}, body: { message: "Bad credentials" } },
    { status: 200, headers: {}, body: [{ number: 7 }] },
  ]);
  const c1 = gh.createGithubClient({
    transport: t1,
    tokenGetter: () => GH_FAKE_TOKEN,
    onTokenRejected: () => { rejected += 1; },
  });
  const r1 = await c1.request({ endpoint: "issues" });
  assert.equal(rejected, 1, "带令牌 401 恰调一次钩子");
  assert.equal(t1.calls.length, 2, "当次匿名重发恰一次（共两笔 transport 调用）");
  assert.equal(t1.calls[0].headers["Authorization"], "Bearer " + GH_FAKE_TOKEN, "首笔带令牌");
  assert.equal(Object.prototype.hasOwnProperty.call(t1.calls[1].headers, "Authorization"), false, "重发笔逐字节匿名（无 Authorization 头）");
  assert.equal(r1.ok, true, "匿名重发成功照常返回数据");
  assert.equal(r1.authExpired, true, "成功结果带 authExpired:true 标记");
  assert.equal(Array.isArray(r1.data) && r1.data[0].number, 7, "数据为匿名重发结果");

  // 带令牌 401 后匿名也 401：才落 auth_failed（钩子仍只调一次）。
  let rejected1b = 0;
  const t1b = mockTransport([
    { status: 401, headers: {}, body: {} },
    { status: 401, headers: {}, body: {} },
  ]);
  const c1b = gh.createGithubClient({ transport: t1b, tokenGetter: () => GH_FAKE_TOKEN, onTokenRejected: () => { rejected1b += 1; } });
  const r1b = await c1b.request({ endpoint: "issues" });
  assert.deepEqual({ ok: r1b.ok, error: r1b.error, status: r1b.status }, { ok: false, error: "auth_failed", status: 401 });
  assert.equal(rejected1b, 1, "钩子仍恰一次");
  assert.equal(t1b.calls.length, 2, "匿名重发后仍 401 才失败");
  assert.equal(r1b.authExpired, undefined, "失败结果不带 authExpired");

  // 匿名 401：不调钩子、零重发。
  let rejected2 = 0;
  const t2 = mockTransport([{ status: 401, headers: {}, body: {} }]);
  const c2 = gh.createGithubClient({ transport: t2, onTokenRejected: () => { rejected2 += 1; } });
  await c2.request({ endpoint: "issues" });
  assert.equal(rejected2, 0, "匿名 401 不调钩子");
  assert.equal(t2.calls.length, 1, "匿名 401 不重发");

  // 空串令牌（按游客）401：不调钩子；带令牌但回 403：不调钩子。
  let rejected3 = 0;
  const t3 = mockTransport([
    { status: 401, headers: {}, body: {} },
    { status: 403, headers: { "x-ratelimit-remaining": "0", "retry-after": "60" }, body: {} },
  ]);
  const c3 = gh.createGithubClient({ transport: t3, tokenGetter: () => "", onTokenRejected: () => { rejected3 += 1; } });
  await c3.request({ endpoint: "issues" });
  await c3.request({ endpoint: "issues" });
  assert.equal(rejected3, 0, "空串令牌视为游客；403 也不是令牌拒绝");

  // 钩子抛异常：不影响匿名重发收口。
  const t4 = mockTransport([{ status: 401, headers: {}, body: {} }, { status: 200, headers: {}, body: [] }]);
  const c4 = gh.createGithubClient({ transport: t4, tokenGetter: () => GH_FAKE_TOKEN, onTokenRejected: () => { throw new Error("injected hook failure"); } });
  const r4 = await c4.request({ endpoint: "issues" });
  assert.equal(r4.ok, true, "钩子异常不影响匿名重发成功");
  assert.equal(t4.calls.length, 2);

  // 创建期校验：非函数的 onTokenRejected 立即 TypeError。
  assert.throws(() => gh.createGithubClient({ transport: mockTransport([]), onTokenRejected: true }), TypeError);
});
