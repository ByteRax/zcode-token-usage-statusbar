"use strict";
// T032 Issue 分页回归：listIssues 缺省规范化与返回形状、Link 头解析矩阵、摘要归一与标题截断、
// hasNext/totalPages（含空页与「有 next 但空页」防无限翻页）、页间去重与同号取较新、
// 删除记录跳过、2000 摘要上限、输入非法零请求、整页非数组 bad_json、源码静态守卫。
// 全部走注入的假 transport，零真实网络；不修改 T031 的 tests/community-github.test.cjs。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-github.cjs");
const gh = require(MODULE_PATH);

const REPO_BASE = "/repos/ByteRax/zcode-token-usage-statusbar";
const DEFAULT_PATH = REPO_BASE + "/issues?state=all&sort=updated&direction=desc&page=1&per_page=50";
const SUMMARY_KEYS = ["number", "title", "state", "user", "userAvatar", "labels", "labelColors", "comments",
  "created_at", "updated_at", "closed_at", "draft", "pull_request", "authorAssociation"];

/* ---------------------------------------------------------------- Mock 工具 */

// 假 transport：按脚本逐次应答；calls 记录每次收到的 { method, path, headers }。
function mockTransport(script) {
  const calls = [];
  const fn = (req) => {
    calls.push({ method: req.method, path: req.path, headers: req.headers });
    const step = script.shift();
    if (!step) throw new Error("mock transport: 脚本耗尽");
    const body = Buffer.isBuffer(step.body) ? step.body : Buffer.from(JSON.stringify(step.body === undefined ? [] : step.body));
    return Promise.resolve({ status: step.status === undefined ? 200 : step.status, headers: step.headers || {}, body: body });
  };
  fn.calls = calls;
  return fn;
}

function rawIssue(number, updatedAt, extra) {
  return Object.assign({
    id: number * 10, url: "https://api.github.com/repos/ByteRax/x/issues/" + number,
    number: number, title: "post " + number, state: "open", user: { login: "user" + number },
    labels: [{ name: "l" + number }], comments: number, created_at: "2026-01-01T00:00:00Z",
    updated_at: updatedAt, closed_at: null, body: "正文不留列表",
  }, extra || {});
}

function summary(number, updatedAt, extra) {
  return Object.assign({
    number: number, title: "post " + number, state: "open", user: "user" + number,
    labels: ["l" + number], comments: number, created_at: "2026-01-01T00:00:00Z",
    updated_at: updatedAt, closed_at: null, draft: false, pull_request: null,
  }, extra || {});
}

/* ---------------------------------------------------------------- 请求与摘要 */

test("T01 缺省与显式输入的查询串逐字符固定：state=all&sort=updated&direction=desc&page=1&per_page=50", async () => {
  const transport = mockTransport([{ body: [] }, { body: [] }]);
  const client = gh.createGithubClient({ transport });
  const byDefault = await client.listIssues();
  assert.equal(byDefault.ok, true);
  const explicit = await client.listIssues({ state: "closed", sort: "comments", direction: "asc", page: 2, perPage: 25 });
  assert.equal(explicit.ok, true);
  assert.deepEqual(transport.calls.map((c) => c.method), ["GET", "GET"]);
  assert.deepEqual(transport.calls.map((c) => c.path),
    [DEFAULT_PATH, REPO_BASE + "/issues?state=closed&sort=comments&direction=asc&page=2&per_page=25"]);
  assert.deepEqual([byDefault.page, byDefault.perPage], [1, 50]);
  assert.deepEqual([explicit.page, explicit.perPage], [2, 25]);
  assert.equal(gh.CONSTANTS.defaultPerPage, 50);
  assert.equal(gh.CONSTANTS.maxPage, 500);
});

test("T02 摘要归一：字段集白名单逐键固定、不透传 body、标题截 1024、PR 与普通帖两态", async () => {
  const longTitle = "长".repeat(1025);
  const transport = mockTransport([{
    body: [
      rawIssue(1, "2026-03-02T00:00:00Z", {
        title: longTitle, state: "closed", closed_at: "2026-03-03T00:00:00Z", draft: "yes",
        labels: [{ name: "a" }, { nope: 1 }, "bad", { name: "b" }], user: { id: 7 }, comments: "many",
        milestone: { title: "mile" }, reactions: { "+1": 1 },
      }),
      rawIssue(2, "2026-03-01T00:00:00Z", {
        pull_request: { merged_at: "2026-03-02T12:00:00Z", url: "https://api.github.com/repos/x/pulls/2", html_url: "x" },
        draft: true,
      }),
      rawIssue(3, "2026-02-28T00:00:00Z", { pull_request: {} }),
    ],
  }]);
  const result = await gh.createGithubClient({ transport }).listIssues({});
  assert.equal(result.items.length, 3);
  const issue = result.items[0];
  assert.deepEqual(Object.keys(issue), SUMMARY_KEYS);
  assert.equal(JSON.stringify(issue).includes("正文不留列表"), false);
  assert.equal(JSON.stringify(issue).includes("mile"), false);
  assert.equal(issue.title.length, 1024);
  assert.deepEqual([issue.state, issue.user, issue.labels, issue.comments], ["closed", null, ["a", "b"], 0]);
  assert.deepEqual([issue.draft, issue.closed_at], [false, "2026-03-03T00:00:00Z"]);
  assert.deepEqual([result.items[1].draft, result.items[1].pull_request],
    [true, { merged_at: "2026-03-02T12:00:00Z", url: "https://api.github.com/repos/x/pulls/2" }]);
  assert.deepEqual(result.items[2].pull_request, { merged_at: null, url: null });
});

/* SPEC2 §5 归一化补齐：列表摘要的 userAvatar／authorAssociation／labelColors（零额外请求）。 */
test("T02b 摘要补齐字段：userAvatar 走头像白名单、authorAssociation 六枚举外归 NONE、labelColors 只收 6 位 hex", async () => {
  const transport = mockTransport([{
    body: [
      rawIssue(1, "2026-03-02T00:00:00Z", {
        user: { login: "alice", avatar_url: "https://avatars.githubusercontent.com/u/1?v=4" },
        author_association: "OWNER",
        labels: [{ name: "bug", color: "fc2929" }, { name: "pi", color: "1D76DB" }],
      }),
      rawIssue(2, "2026-03-01T00:00:00Z", {
        user: { login: "evil", avatar_url: "https://evil.example/a.png" },
        author_association: "COLLABORATOR",
        labels: [{ name: "bad", color: "#fc2929" }, { name: "long", color: "fc2929f" }, { name: "nonstr", color: 42 }, "plain", { nope: 1 }],
      }),
      rawIssue(3, "2026-02-28T00:00:00Z", {}),
      rawIssue(4, "2026-02-27T00:00:00Z", {
        user: { login: "gh", avatar_url: "https://github.com/gh.png?size=64" },
        labels: [{ name: "__proto__", color: "fc2929" }, { name: "ok", color: "FC2929" }, { name: "ok", color: "000000" }],
      }),
    ],
  }]);
  const result = await gh.createGithubClient({ transport }).listIssues({});
  assert.equal(result.items.length, 4);
  const [normal, dirty, missing, proto] = result.items;
  /* 正常：白名单头像原样、OWNER 原样、两个合法色（大小写均可）进表 */
  assert.equal(normal.userAvatar, "https://avatars.githubusercontent.com/u/1?v=4");
  assert.equal(normal.authorAssociation, "OWNER");
  assert.deepEqual(normal.labelColors, { bug: "fc2929", pi: "1D76DB" });
  /* 畸形：白名单外头像归 null；枚举外（COLLABORATOR）归 NONE；#前缀／7 位／非串色不进表 */
  assert.deepEqual([dirty.userAvatar, dirty.authorAssociation, dirty.labelColors], [null, "NONE", {}]);
  /* 缺失：login 在而 avatar_url 缺失 → 头像 null；author_association 缺失归 NONE；无色标签给 {} */
  assert.deepEqual([missing.user, missing.userAvatar, missing.authorAssociation, missing.labelColors],
    ["user3", null, "NONE", {}]);
  /* 原型危险键不进表；同名后见覆盖；github.com/<login>.png 白名单放行 */
  assert.equal(proto.userAvatar, "https://github.com/gh.png?size=64");
  assert.deepEqual(proto.labelColors, { ok: "000000" });
  assert.equal(Object.keys(proto.labelColors).length, 1);
});

/* ---------------------------------------------------------------- Link 头解析 */

test("T03 parseLinkHeader 矩阵：标准四 rel／只有 next／rel 多值带空格／畸形与空输入返回空对象", () => {
  const four = gh.parseLinkHeader('<https://api.github.com/r/issues?page=2&per_page=50>; rel="next", ' +
    '<https://api.github.com/r/issues?page=1>; rel="prev", <https://api.github.com/r/issues?page=1>; rel="first", ' +
    '<https://api.github.com/r/issues?page=9>; rel="last"');
  assert.deepEqual(four, {
    next: "https://api.github.com/r/issues?page=2&per_page=50",
    prev: "https://api.github.com/r/issues?page=1",
    first: "https://api.github.com/r/issues?page=1",
    last: "https://api.github.com/r/issues?page=9",
  });
  assert.deepEqual(gh.parseLinkHeader('<https://api.github.com/r/issues?page=2>; rel="next"'),
    { next: "https://api.github.com/r/issues?page=2" });
  assert.deepEqual(gh.parseLinkHeader('<https://api.github.com/r/issues?page=2>; rel="next last"'),
    { next: "https://api.github.com/r/issues?page=2", last: "https://api.github.com/r/issues?page=2" });
  assert.deepEqual(gh.parseLinkHeader('<https://api.github.com/r/issues?page=2>;rel=next'),
    { next: "https://api.github.com/r/issues?page=2" });
  for (const malformed of ["garbage", "<>", "<https://api.github.com/r/issues?page=2>", '<u>; rel=""',
    '<u>; rel="bookmark"', "", null, undefined, 42, {}, "<u>; rel=; junk"]) {
    assert.deepEqual(gh.parseLinkHeader(malformed), {}, JSON.stringify(malformed));
  }
});

test("T04 totalPages：由 last 段 page= 推算；last 缺失或无 page 参数为 null（未完整总数）", async () => {
  const onePage = (headers) => gh.createGithubClient({ transport: mockTransport([{ body: [rawIssue(1, "2026-01-02T00:00:00Z")], headers: headers || {} }]) });
  const withLast = await onePage({ link: '<https://api.github.com/r/issues?page=2&per_page=50>; rel="next", <https://api.github.com/r/issues?page=9>; rel="last"' }).listIssues({});
  assert.deepEqual([withLast.totalPages, withLast.hasNext], [9, true]);
  const noLink = await onePage().listIssues({});
  assert.deepEqual([noLink.totalPages, noLink.hasNext], [null, false]);
  const onlyNext = await onePage({ link: '<https://api.github.com/r/issues?page=2>; rel="next"' }).listIssues({});
  assert.deepEqual([onlyNext.totalPages, onlyNext.hasNext], [null, true]);
  const lastBare = await onePage({ link: '<https://api.github.com/r/issues/last>; rel="last"' }).listIssues({});
  assert.equal(lastBare.totalPages, null);
});

test("T05 hasNext 三态：有 next／无 next（末页 prev+last）／无 Link 头", async () => {
  const client = gh.createGithubClient({ transport: mockTransport([
    { body: [rawIssue(1, "2026-01-02T00:00:00Z")], headers: { link: '<https://api.github.com/r/issues?page=2>; rel="next"' } },
    { body: [rawIssue(1, "2026-01-02T00:00:00Z")], headers: { link: '<https://api.github.com/r/issues?page=1>; rel="prev", <https://api.github.com/r/issues?page=1>; rel="last"' } },
    { body: [rawIssue(1, "2026-01-02T00:00:00Z")] },
  ]) });
  const hasNextTrue = await client.listIssues({});
  assert.deepEqual([hasNextTrue.hasNext, hasNextTrue.stoppedEarly], [true, false]);
  const lastPage = await client.listIssues({ page: 2 });
  assert.deepEqual([lastPage.hasNext, lastPage.totalPages, lastPage.page], [false, 1, 2]);
  const noHeader = await client.listIssues({ page: 3 });
  assert.equal(noHeader.hasNext, false);
});

test("T06 空页：items 空且无 next → hasNext=false、stoppedEarly=false", async () => {
  const result = await gh.createGithubClient({ transport: mockTransport([{ body: [] }]) }).listIssues({});
  assert.deepEqual({ ok: result.ok, items: result.items, hasNext: result.hasNext, totalPages: result.totalPages, stoppedEarly: result.stoppedEarly },
    { ok: true, items: [], hasNext: false, totalPages: null, stoppedEarly: false });
});

test("T07 有 next 但本页空：hasNext=false 且 stoppedEarly=true（防无限翻页）", async () => {
  const result = await gh.createGithubClient({ transport: mockTransport([{ body: [], headers: { link: '<https://api.github.com/r/issues?page=2>; rel="next"' } }]) }).listIssues({});
  assert.deepEqual({ ok: result.ok, hasNext: result.hasNext, stoppedEarly: result.stoppedEarly, totalPages: result.totalPages },
    { ok: true, hasNext: false, stoppedEarly: true, totalPages: null });
});

/* ---------------------------------------------------------------- 去重与上限 */

test("T08 重叠页合并：两页重叠 3 条 → 唯一保留、deduped=3、按 updated_at 降序", () => {
  const page1 = [summary(1, "2026-03-05T00:00:00Z"), summary(2, "2026-03-04T00:00:00Z"),
    summary(3, "2026-03-03T00:00:00Z"), summary(4, "2026-03-02T00:00:00Z"), summary(5, "2026-03-01T00:00:00Z")];
  const page2 = [summary(3, "2026-03-04T12:00:00Z", { title: "3 被顶起" }), summary(4, "2026-03-02T00:00:00Z", { title: "4 同刻" }),
    summary(5, "2026-02-28T00:00:00Z", { title: "5 更旧" }), summary(6, "2026-03-03T06:00:00Z"), summary(7, "2026-03-04T18:00:00Z")];
  const merged = gh.mergeIssuePages(page1, page2);
  assert.deepEqual([merged.items.length, merged.deduped, merged.truncated], [7, 3, false]);
  assert.deepEqual(merged.items.map((i) => i.number), [1, 7, 3, 2, 6, 4, 5]);
  assert.equal(merged.items[2].title, "3 被顶起");
  assert.equal(merged.items[5].title, "4 同刻");   // 更新时间打平：后页快照胜
  for (let i = 1; i < merged.items.length; i++) {
    assert.ok(Date.parse(merged.items[i - 1].updated_at) >= Date.parse(merged.items[i].updated_at));
  }
});

test("T09 同号记录取较新 updated_at：任一方向都是新者胜，坏时间不覆盖好时间", () => {
  const newerPrev = gh.mergeIssuePages([summary(10, "2026-01-05T00:00:00Z", { title: "新在前页" })],
    [summary(10, "2026-01-01T00:00:00Z", { title: "旧在后页" })]);
  assert.deepEqual([newerPrev.items.length, newerPrev.deduped], [1, 1]);
  assert.equal(newerPrev.items[0].title, "新在前页");
  const newerNext = gh.mergeIssuePages([summary(10, "2026-01-01T00:00:00Z", { title: "旧在前页" })],
    [summary(10, "2026-01-05T00:00:00Z", { title: "新在后页" })]);
  assert.equal(newerNext.items[0].title, "新在后页");
  const noTime = gh.mergeIssuePages([summary(11, "2026-01-05T00:00:00Z")], [summary(11, null)]);
  assert.equal(noTime.items[0].updated_at, "2026-01-05T00:00:00Z");
});

test("T10 删除记录：缺 number／非法类型条目整条跳过（listIssues 与 mergeIssuePages 一致）", async () => {
  const transport = mockTransport([{ body: [null, 42, "x", { title: "缺号" }, { number: "5", title: "串号" },
    { number: 1.5, title: "半号" }, { number: 7, title: "幸存" }] }]);
  const result = await gh.createGithubClient({ transport }).listIssues({});
  assert.deepEqual(result.items.map((i) => i.number), [7]);
  const merged = gh.mergeIssuePages([summary(1, "2026-01-02T00:00:00Z"), { title: "坏" }, summary(2, "2026-01-01T00:00:00Z")],
    [null, { number: 3, title: "无时间也算号" }]);
  assert.deepEqual(merged.items.map((i) => i.number), [1, 2, 3]);
});

test("T11 摘要上限 2000：2050 条合并 → 2000 且 truncated；恰 2000 不标", () => {
  const many = [];
  for (let n = 1; n <= 2050; n++) {
    many.push(summary(n, new Date(Date.UTC(2030, 0, 1) - n * 1000).toISOString()));
  }
  const over = gh.mergeIssuePages([], many);
  assert.deepEqual([over.items.length, over.deduped, over.truncated], [2000, 0, true]);
  assert.equal(over.items[0].number, 1);          // 降序：新者在前
  assert.equal(over.items[1999].number, 2000);    // 超出的 50 条丢弃
  const exact = gh.mergeIssuePages([], many.slice(0, 2000));
  assert.deepEqual([exact.items.length, exact.truncated], [2000, false]);
  assert.equal(gh.CONSTANTS.maxSummaryItems, 2000);
});

/* ---------------------------------------------------------------- 输入与页级错误 */

test("T12 输入非法 → invalid_input 且零请求：page 0/501、perPage 30、sort foo 等", async () => {
  const transport = mockTransport([{ body: [] }]);
  const client = gh.createGithubClient({ transport });
  const badInputs = [{ page: 0 }, { page: -1 }, { page: 1.5 }, { page: "1" }, { page: 501 }, { page: NaN },
    { perPage: 30 }, { perPage: "50" }, { perPage: null }, { sort: "foo" }, { state: "ALL" }, { direction: "up" },
    { page: 2, bogus: 1 }];
  for (const input of badInputs) {
    const result = await client.listIssues(input);
    assert.equal(result.error, "invalid_input", JSON.stringify(input));
  }
  assert.equal(transport.calls.length, 0);
  const page500 = await client.listIssues({ page: 500 });   // 上界合法
  assert.deepEqual([page500.ok, page500.page, page500.perPage], [true, 500, 50]);
  assert.equal(transport.calls.length, 1);
  assert.equal(transport.calls[0].path, REPO_BASE + "/issues?state=all&sort=updated&direction=desc&page=500&per_page=50");
});

test("T13 整页非数组 → bad_json（status 保留），不造空 items", async () => {
  const transport = mockTransport([{ body: {} }, { body: "not-a-list" }]);
  const client = gh.createGithubClient({ transport });
  const obj = await client.listIssues({});
  assert.deepEqual({ ok: obj.ok, error: obj.error, status: obj.status, items: obj.items }, { ok: false, error: "bad_json", status: 200, items: undefined });
  const str = await client.listIssues({});
  assert.equal(str.error, "bad_json");
});

test("T14 返回形状与 etag/rateLimit/fetchedAt 投影：注入时钟下字段逐一定值", async () => {
  const fixedNow = () => 1770000000000;
  const transport = mockTransport([{
    body: [rawIssue(1, "2026-01-02T00:00:00Z")],
    headers: { etag: '"e1"', link: '<https://api.github.com/r/issues?page=2>; rel="next"',
      "x-ratelimit-limit": "60", "x-ratelimit-remaining": "42", "x-ratelimit-reset": "1800000000" },
  }, { body: [] }]);
  const client = gh.createGithubClient({ transport, now: fixedNow });
  const result = await client.listIssues({});
  assert.deepEqual(Object.keys(result).sort(),
    ["etag", "fetchedAt", "hasNext", "headers", "items", "ok", "page", "perPage", "rateLimit", "status", "stoppedEarly", "totalPages"]);
  assert.equal(result.etag, '"e1"');
  assert.deepEqual(result.rateLimit, { remaining: 42, limit: 60, resetAt: new Date(1800000000 * 1000).toISOString() });
  assert.equal(result.fetchedAt, new Date(1770000000000).toISOString());
  assert.equal(result.headers.rateLimit.limit, 60);
  const bare = await client.listIssues({ page: 2 });
  assert.deepEqual([bare.etag, bare.rateLimit, bare.fetchedAt], [null, null, new Date(1770000000000).toISOString()]);
});

/* ---------------------------------------------------------------- 静态守卫与导出 */

test("T15 静态守卫与导出：固定仓库与 API 源在场，禁用模式与参考项目痕迹不在场", () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  for (const needle of ["ByteRax", "zcode-token-usage-statusbar", "https://api.github.com", "parseLinkHeader", "mergeIssuePages"]) {
    assert.ok(source.includes(needle), "必须包含: " + needle);
  }
  for (const banned of ["child_process", "shell: true", "eval(", "new Function(", "process.env", "setInterval(",
    "#161", "antigravity", 'require("http")']) {
    assert.ok(!source.includes(banned), "不得出现: " + banned);
  }
  assert.equal(typeof gh.parseLinkHeader, "function");
  assert.equal(typeof gh.mergeIssuePages, "function");
  assert.deepEqual(Object.keys(gh.mergeIssuePages([summary(1, "2026-01-01T00:00:00Z")], [])).sort(), ["deduped", "items", "truncated"]);
});

test("T16 三页手动累积：链式 merge 页间去重累计、跨页保持降序", () => {
  const page1 = [summary(1, "2026-03-05T00:00:00Z"), summary(2, "2026-03-04T00:00:00Z"), summary(3, "2026-03-03T00:00:00Z")];
  const page2 = [summary(2, "2026-03-06T00:00:00Z", { title: "2 顶到最前" }), summary(4, "2026-03-02T00:00:00Z")];
  const page3 = [summary(4, "2026-03-07T00:00:00Z", { title: "4 再顶" }), summary(5, "2026-03-01T00:00:00Z")];
  const first = gh.mergeIssuePages(page1, page2);
  assert.deepEqual([first.deduped, first.truncated], [1, false]);
  const second = gh.mergeIssuePages(first.items, page3);
  assert.deepEqual([second.deduped, second.truncated], [1, false]);
  assert.deepEqual(second.items.map((i) => i.number), [4, 2, 1, 3, 5]);
  assert.equal(second.items[0].title, "4 再顶");
  const emptyArgs = gh.mergeIssuePages(null, undefined);
  assert.deepEqual(emptyArgs, { items: [], deduped: 0, truncated: false });
});
