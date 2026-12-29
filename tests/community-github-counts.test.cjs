"use strict";
// SPEC2 §5 分段计数回归（community_counts 的客户端底座）：4 笔 /search/issues 常量路径逐字固定
// 与串行次序、响应体 total_count → 总数（正常／空仓／畸形／incomplete 四态）、派生公式与 ≥0 钳制、
// 任一笔失败整体失败、走 search 预算桶（不占读桶）、输入严格键与 generation 守卫、令牌只进请求头、
// 公开 request() 白名单不放宽、导出纯函数矩阵。
// 2026-12-28 真机定案后的口径：GitHub 的 issues 列表端点在结果集大时 Link 只给 rel="next"
// （游标翻页）、不给 rel="last"，旧办法「末页页码＝总数」在真机回落成 1（筛选条显示
// 「全部 1／话题 0」）；改读搜索端点的 total_count（真值四段全部准确）。
// 全部走注入的假 transport，零真实网络；不动 T031–T041 的既有 github 测试文件。
const test = require("node:test");
const assert = require("node:assert/strict");

const MODULE_PATH = require("node:path").join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-github.cjs");
const gh = require(MODULE_PATH);

const REPO = "repo:ByteRax/zcode-token-usage-statusbar";
const legPath = (qualifier) => "/search/issues?q=" + encodeURIComponent(REPO + " " + qualifier) + "&page=1&per_page=1";
const LEG_PATHS = [
  legPath("type:issue"),
  legPath("type:issue is:open"),
  legPath("type:pr"),
  legPath("type:pr is:open"),
];
/* 真仓现状（2026-12-28 gh api 实测）：issue 170（开放 1）、PR 929（开放 0） */
const REAL = [170, 1, 929, 0];

function mockTransport(script) {
  const calls = [];
  const fn = (req) => {
    calls.push({ method: req.method, path: req.path, headers: req.headers });
    const step = script.shift();
    if (!step) throw new Error("mock transport: 脚本耗尽");
    if (typeof step === "function") return Promise.resolve().then(step);
    const body = Buffer.isBuffer(step.body) ? step.body : Buffer.from(JSON.stringify(step.body === undefined ? [] : step.body));
    return Promise.resolve({ status: step.status === undefined ? 200 : step.status, headers: step.headers || {}, body: body });
  };
  fn.calls = calls;
  return fn;
}

/* /search/issues 成功回包（total_count＋incomplete_results＋items 三键） */
const hit = (n, extra) => ({ body: Object.assign({ total_count: n, incomplete_results: false, items: [] }, extra || {}) });
const hits = (totals) => totals.map((n) => hit(n));
const fakeClock = (t) => { const c = { t }; c.now = () => c.t; return c; };

/* ---------------------------------------------------------------- 路径与派生 */

test("T01 4 笔 /search/issues 常量路径逐字固定、串行发出；total_count 派生五段计数（真仓现状）", async () => {
  const transport = mockTransport(hits(REAL));
  const client = gh.createGithubClient({ transport });
  const result = await client.getCounts();
  assert.equal(result.ok, true);
  assert.deepEqual(transport.calls.map((c) => c.method), ["GET", "GET", "GET", "GET"]);
  assert.deepEqual(transport.calls.map((c) => c.path), LEG_PATHS, "串行次序：issue all→open、pr all→open");
  assert.equal(transport.calls[0].path,
    "/search/issues?q=repo%3AByteRax%2Fzcode-token-usage-statusbar%20type%3Aissue&page=1&per_page=1",
    "首笔逐字：仓库限定由常量前置、冒号与空格整体编码");
  assert.deepEqual(result.counts, { all: 1099, issues: 170, prs: 929, open: 1, closed: 1098 },
    "all=issues+prs、open=issue open+pr open、closed=all−open");
  assert.equal(result.status, 200);
  assert.equal(typeof result.fetchedAt, "string");
  assert.ok(!Number.isNaN(Date.parse(result.fetchedAt)));
});

test("T02 空仓：四笔 total_count 全 0 → 五段全 0（不再有「回包数组长度」兜底）；计数只读 total_count，不要求 items", async () => {
  const transport = mockTransport(hits([0, 0, 0, 0]));
  const result = await gh.createGithubClient({ transport }).getCounts();
  assert.deepEqual(result.counts, { all: 0, issues: 0, prs: 0, open: 0, closed: 0 });
  assert.deepEqual(transport.calls.map((c) => c.path), LEG_PATHS);

  const noItems = mockTransport([{ body: { total_count: 5, incomplete_results: false } }, hit(1), hit(2), hit(0)]);
  const sparse = await gh.createGithubClient({ transport: noItems }).getCounts();
  assert.deepEqual(sparse.counts, { all: 7, issues: 5, prs: 2, open: 1, closed: 6 });
});

test("T03 畸形回包整体 bad_json 且即停：列表形状／缺 total_count／负数／字符串／小数／incomplete_results", async () => {
  const cases = [
    [[singlePost()], "旧列表端点形状（数组）"],
    [{ incomplete_results: false, items: [] }, "缺 total_count"],
    [hit(-1), "负数"],
    [hit("5"), "字符串"],
    [hit(1.5), "小数"],
    [hit(9, { incomplete_results: true }), "incomplete_results 为真（总数不可靠）"],
    [{ body: null }, "null 体"],
  ];
  for (const [body, label] of cases) {
    const transport = mockTransport([body, hit(1), hit(1), hit(1)]);
    const result = await gh.createGithubClient({ transport }).getCounts();
    assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: "bad_json" }, label);
    assert.equal(result.counts, undefined, label + "：失败不造部分计数");
    assert.equal(transport.calls.length, 1, label + "：首笔即停、后续笔不发");
  }
});

function singlePost() {
  return { id: 1, number: 1, title: "post", state: "open" };
}

test("T04 派生钳制：open 大于 all（索引瞬时不一致）时 closed 钳 0，绝不出负数；常规组合逐项", async () => {
  const lagged = mockTransport(hits([1, 3, 2, 3]));
  const lagResult = await gh.createGithubClient({ transport: lagged }).getCounts();
  assert.deepEqual(lagResult.counts, { all: 3, issues: 1, prs: 2, open: 6, closed: 0 }, "closed 钳 0");

  const transport = mockTransport(hits([2, 3, 5, 1]));
  const result = await gh.createGithubClient({ transport }).getCounts();
  assert.deepEqual(result.counts, { all: 7, issues: 2, prs: 5, open: 4, closed: 3 });
});

/* ---------------------------------------------------------------- 失败整体收口 */

test("T05 任一笔失败整体失败：第 3 笔 500 → http_error；第 2 笔 404 → not_found；在途即停（不半截）", async () => {
  const serverError = mockTransport([hit(9), hit(2), { body: { message: "boom" }, status: 500 }, hit(0)]);
  const first = await gh.createGithubClient({ transport: serverError }).getCounts();
  assert.deepEqual({ ok: first.ok, error: first.error, status: first.status }, { ok: false, error: "http_error", status: 500 });
  assert.equal(first.counts, undefined, "失败不造部分计数");
  assert.equal(serverError.calls.length, 3, "失败后不再发后续笔");

  const notFound = mockTransport([hit(0), { body: { message: "Not Found" }, status: 404 }]);
  const second = await gh.createGithubClient({ transport: notFound }).getCounts();
  assert.deepEqual({ ok: second.ok, error: second.error, status: second.status }, { ok: false, error: "not_found", status: 404 });
  assert.equal(notFound.calls.length, 2);
});

test("T06 坏 JSON 体 → bad_json；限流（403 带重试头）→ rate_limited 带 resetAt", async () => {
  const badJson = mockTransport([{ body: Buffer.from("not json") }]);
  const first = await gh.createGithubClient({ transport: badJson }).getCounts();
  assert.deepEqual({ ok: first.ok, error: first.error }, { ok: false, error: "bad_json" });

  const resetAt = 1900000000;
  const limited = mockTransport([{ body: { message: "rate limit" }, status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(resetAt) } }]);
  const second = await gh.createGithubClient({ transport: limited }).getCounts();
  assert.deepEqual({ ok: second.ok, error: second.error }, { ok: false, error: "rate_limited" });
  assert.equal(second.resetAt, new Date(resetAt * 1000).toISOString());
});

/* ---------------------------------------------------------------- 输入与守卫 */

test("T07 输入严格键与 generation 守卫：未知键 invalid_input 零请求；过期代次 cancelled 零请求；当前代次照常", async () => {
  const transport = mockTransport([hit(0)]);
  const client = gh.createGithubClient({ transport });
  assert.deepEqual({ ok: (await client.getCounts({ foo: 1 })).ok, error: (await client.getCounts({ foo: 1 })).error },
    { ok: false, error: "invalid_input" });
  assert.deepEqual({ ok: (await client.getCounts("x")).ok, error: (await client.getCounts("x")).error },
    { ok: false, error: "invalid_input" });
  assert.equal(transport.calls.length, 0, "非法输入零请求");

  const gen = gh.createGeneration();
  const expired = gen.next();
  gen.next();   // 推进一代：expired 失 current
  const stale = await client.getCounts({ generation: expired });
  assert.deepEqual({ ok: stale.ok, error: stale.error }, { ok: false, error: "cancelled" });
  assert.equal(transport.calls.length, 0, "发出前已过期零请求");

  const live = mockTransport(hits([7, 0, 0, 0]));
  const okResult = await gh.createGithubClient({ transport: live }).getCounts({ generation: gen.next() });
  assert.equal(okResult.ok, true);
  assert.equal(okResult.counts.all, 7);
});

/* ---------------------------------------------------------------- 令牌与白名单边界 */

test("T08 tokenGetter 串 → 4 笔都带 Bearer；回包与日志零令牌形态", async () => {
  const TOKEN = "ghp_fake-token-for-counts-tests-only";
  const seen = [];
  const log = (entry) => { seen.push(JSON.stringify(entry)); };
  const transport = mockTransport(hits([3, 0, 0, 0]));
  const client = gh.createGithubClient({ transport, tokenGetter: () => TOKEN, log });
  const result = await client.getCounts();
  assert.equal(result.ok, true);
  for (const call of transport.calls) {
    assert.equal(call.headers.Authorization, "Bearer " + TOKEN);
  }
  assert.equal(JSON.stringify(result).includes(TOKEN), false, "回包零令牌");
  assert.equal(seen.join("").includes(TOKEN), false, "日志零令牌");
});

test("T09 公开 request() 白名单不放宽：per_page=1 与 searchIssues 仍 invalid_input 零请求（计数只走内部通道）", async () => {
  const transport = mockTransport([hit(0)]);
  const client = gh.createGithubClient({ transport });
  const perPage = await client.request({ endpoint: "issues", query: { state: "all", per_page: 1 } });
  assert.deepEqual({ ok: perPage.ok, error: perPage.error }, { ok: false, error: "invalid_input" });
  const search = await client.request({ endpoint: "searchIssues", query: { q: "type:issue" } });
  assert.deepEqual({ ok: search.ok, error: search.error }, { ok: false, error: "invalid_input" });
  assert.equal(transport.calls.length, 0);
});

/* ---------------------------------------------------------------- 预算桶 */

test("T11 预算走 search 桶：search 配额耗尽即本地 rate_limited（零请求、读桶不动）；读突发耗尽不影响计数", async () => {
  const clock = fakeClock(1000000);
  const narrow = gh.createRateGate({ now: clock.now, searchPerMinute: 3 });
  const transport = mockTransport(hits(REAL));
  const client = gh.createGithubClient({ transport, rateGate: narrow, now: clock.now });
  const denied = await client.getCounts();
  assert.deepEqual({ ok: denied.ok, error: denied.error, local: denied.local, gateState: denied.gateState },
    { ok: false, error: "rate_limited", local: true, gateState: "budget" }, "第 4 笔撞 search 桶");
  assert.equal(typeof denied.retryAt, "number");
  assert.equal(transport.calls.length, 3, "本地拒绝零请求");
  assert.equal(narrow.status().remaining.read, 10, "读桶零消耗");

  const gate = gh.createRateGate({ now: clock.now });
  const transport2 = mockTransport(Array.from({ length: 10 }, () => ({ body: [] })).concat(hits(REAL)));
  const client2 = gh.createGithubClient({ transport: transport2, rateGate: gate, now: clock.now });
  for (let i = 0; i < 10; i += 1) {
    const listed = await client2.request({ endpoint: "issues", query: { state: "all" } });
    assert.equal(listed.ok, true, "读突发第 " + (i + 1) + " 枚");
  }
  assert.equal(gate.status().remaining.read, 0, "读突发已耗尽");
  const counted = await client2.getCounts();
  assert.equal(counted.ok, true, "计数不吃读桶");
  assert.deepEqual(counted.counts, { all: 1099, issues: 170, prs: 929, open: 1, closed: 1098 });
  assert.equal(transport2.calls.length, 14);
  assert.equal(gate.searchRemaining(), 6, "search 桶消耗 4 枚");
});

/* ---------------------------------------------------------------- 导出与纯函数矩阵 */

test("T10 导出面与纯函数：countsTotalFromBody／normalizeAuthorAssociation／normalizeLabelColors 矩阵", () => {
  assert.equal(typeof gh.createGithubClient({ transport: mockTransport([]) }).getCounts, "function");
  assert.equal(gh.countsTotalFromBody({ total_count: 1099, incomplete_results: false, items: [] }), 1099);
  assert.equal(gh.countsTotalFromBody({ total_count: 0 }), 0, "0 是合法总数");
  assert.equal(gh.countsTotalFromBody({ total_count: 9, incomplete_results: true }), null, "incomplete → null");
  assert.equal(gh.countsTotalFromBody({ incomplete_results: false, items: [] }), null, "缺 total_count → null");
  assert.equal(gh.countsTotalFromBody({ total_count: -1 }), null, "负数 → null");
  assert.equal(gh.countsTotalFromBody({ total_count: "9" }), null, "字符串 → null");
  assert.equal(gh.countsTotalFromBody({ total_count: 1.5 }), null, "小数 → null");
  assert.equal(gh.countsTotalFromBody({ total_count: Number.MAX_SAFE_INTEGER + 2 }), null, "超安全整数 → null");
  assert.equal(gh.countsTotalFromBody([{ number: 1 }]), null, "列表端点形状 → null");
  assert.equal(gh.countsTotalFromBody(null), null);
  assert.equal(gh.countsTotalFromBody(undefined), null);
  assert.equal(gh.countsTotalFromBody("9"), null);
  assert.equal(gh.countsTotalFromLink, undefined, "旧的 Link 末页取数函数已随改法移除");

  for (const value of ["OWNER", "MEMBER", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER", "NONE"]) {
    assert.equal(gh.normalizeAuthorAssociation(value), value);
  }
  for (const bad of [null, undefined, "", "owner", "COLLABORATOR", 42, {}]) {
    assert.equal(gh.normalizeAuthorAssociation(bad), "NONE", JSON.stringify(bad));
  }

  assert.deepEqual(gh.normalizeLabelColors([{ name: "a", color: "fc2929" }, { name: "b", color: "1D76DB" }]), { a: "fc2929", b: "1D76DB" });
  assert.deepEqual(gh.normalizeLabelColors([]), {});
  assert.deepEqual(gh.normalizeLabelColors("nope"), {});
  assert.deepEqual(gh.normalizeLabelColors(undefined), {});
  assert.deepEqual(gh.normalizeLabelColors([{ name: "x" }, { name: "y", color: "#fff" }, { name: "z", color: "12345" }, 42]), {});
  assert.deepEqual(gh.normalizeLabelColors([{ name: "dup", color: "aaaaaa" }, { name: "dup", color: "bbbbbb" }]), { dup: "bbbbbb" });
  const proto = gh.normalizeLabelColors([{ name: "__proto__", color: "fc2929" }]);
  assert.deepEqual(proto, {});
});
