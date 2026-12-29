"use strict";
// T034 评论分页回归：issueComments/pullComments 双端点路径逐字符、includeReview 仅对 pull 话题取第二路、
// normalizeComment 字段集与 review 行评论映射（已删除作者安全）、头像与 htmlUrl 白名单、正文 20000 截断、
// mergeCommentPages 跨页去重（重叠/同 id 后页覆盖/200 上限/缺 id 跳过）、locateComment 逐页定位（命中页号、
// index、总请求数、not_found、maxPages、invalid_input 零请求）、lastCommentAnchor（Link last 直达、逐页走、
// 零评论）、与 T033 kind 判定协作、源码静态守卫（端点白名单恰 7 项）。
// 全部走注入的假 transport，零真实网络；不修改 T031/T032/T033 的既有测试文件。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-github.cjs");
const gh = require(MODULE_PATH);

const REPO_BASE = "/repos/ByteRax/zcode-token-usage-statusbar";
const HTML_PREFIX = "https://github.com/ByteRax/zcode-token-usage-statusbar/";

/* ---------------------------------------------------------------- Mock 工具 */

// 假 transport：按脚本逐次应答；calls 记录每次收到的 { method, path, headers }。
function mockTransport(script) {
  const calls = [];
  const fn = (req) => {
    calls.push({ method: req.method, path: req.path, headers: req.headers });
    const step = script.shift();
    if (!step) throw new Error("mock transport: 脚本耗尽");
    if (step.reject) return Promise.reject(step.reject);
    const body = Buffer.isBuffer(step.body) ? step.body : Buffer.from(JSON.stringify(step.body === undefined ? {} : step.body));
    return Promise.resolve({ status: step.status === undefined ? 200 : step.status, headers: step.headers || {}, body: body });
  };
  fn.calls = calls;
  return fn;
}

// 普通帖评论原始记录（GET /issues/<n>/comments 的 data 元素）。
function issueCommentRaw(id, extra) {
  return Object.assign({
    id: id,
    html_url: HTML_PREFIX + "issues/9#issuecomment-" + id,
    body: "comment " + id,
    user: { login: "user" + id, avatar_url: "https://avatars.githubusercontent.com/u/" + id + "?v=4" },
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    author_association: "NONE",
  }, extra || {});
}

// review 行评论原始记录（GET /pulls/<n>/comments 的 data 元素）。
function reviewCommentRaw(id, extra) {
  return Object.assign({
    id: id,
    html_url: HTML_PREFIX + "pull/7#discussion_r" + id,
    body: "review " + id,
    user: { login: "reviewer" + id, avatar_url: "https://github.com/reviewer" + id + ".png" },
    created_at: "2026-02-01T00:00:00Z",
    updated_at: "2026-02-01T00:00:00Z",
    pull_request_review_id: 900 + id,
    path: "src/a.js",
    line: id,
    original_line: id,
    in_reply_to_id: id > 1 ? id - 1 : null,
  }, extra || {});
}

// 归一评论形状（normalizeComment 产物），用于纯合并用例。
function norm(id, createdAt, extra) {
  return Object.assign({
    id: id, type: "issue", author: "user" + id, authorAvatar: null,
    body: "b" + id, bodyTruncated: false,
    createdAt: createdAt, updatedAt: createdAt, htmlUrl: null, review: null,
  }, extra || {});
}

function ts(index) {
  const minute = Math.floor(index / 60);
  const second = index % 60;
  return "2026-01-01T00:" + String(minute).padStart(2, "0") + ":" + String(second).padStart(2, "0") + "Z";
}

/* ---------------------------------------------------------------- 请求路径与双路分流 */

test("T01 issueComments 请求路径逐字符：含 page/per_page，缺省 page=1/perPage=50", async () => {
  const transport = mockTransport([{ body: [] }, { body: [] }]);
  const client = gh.createGithubClient({ transport });
  const result = await client.listComments({ issue: 9, kind: "issue", page: 3, perPage: 25 });
  assert.equal(result.ok, true);
  assert.equal(transport.calls.length, 1);
  assert.equal(transport.calls[0].method, "GET");
  assert.equal(transport.calls[0].path, REPO_BASE + "/issues/9/comments?page=3&per_page=25");
  const deflt = await client.listComments({ issue: 5, kind: "issue" });
  assert.equal(deflt.ok, true);
  assert.equal(transport.calls[1].path, REPO_BASE + "/issues/5/comments?page=1&per_page=50");
  assert.deepEqual([deflt.page, deflt.perPage], [1, 50]);
});

test("T02 pullComments 请求路径逐字符：review 行评论走 /pulls/<n>/comments，与普通评论各自带同一分页", async () => {
  const transport = mockTransport([{ body: [] }, { body: [] }]);
  const client = gh.createGithubClient({ transport });
  const result = await client.listComments({ issue: 7, kind: "pull", includeReview: true, page: 2, perPage: 100 });
  assert.equal(result.ok, true);
  assert.equal(transport.calls.length, 2);
  assert.equal(transport.calls[0].path, REPO_BASE + "/issues/7/comments?page=2&per_page=100");
  assert.equal(transport.calls[1].path, REPO_BASE + "/pulls/7/comments?page=2&per_page=100");
});

test("T03 includeReview 对 issue 话题忽略：零 pullComments 请求，review 恒 null", async () => {
  const transport = mockTransport([{ body: [issueCommentRaw(1), issueCommentRaw(2)] }]);
  const client = gh.createGithubClient({ transport });
  const result = await client.listComments({ issue: 3, kind: "issue", includeReview: true });
  assert.equal(result.ok, true);
  assert.equal(transport.calls.length, 1);   // 只有 issueComments 一路
  assert.equal(transport.calls[0].path, REPO_BASE + "/issues/3/comments?page=1&per_page=50");
  assert.equal(result.review, null);
  assert.deepEqual(result.items.map((c) => [c.id, c.type]), [[1, "issue"], [2, "issue"]]);
});

test("T04 pull 话题两路各一次请求：返回形状逐键、hasNext/totalPages 按 Link 推算、review 子形状", async () => {
  const mainLink = '<https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues/7/comments?page=2&per_page=50>; rel="next", ' +
    '<https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues/7/comments?page=5&per_page=50>; rel="last"';
  const transport = mockTransport([
    { body: [issueCommentRaw(1)], headers: { link: mainLink, etag: '"c-etag"' } },
    { body: [reviewCommentRaw(2)] },   // review 路无 Link
  ]);
  const client = gh.createGithubClient({ transport, now: () => 1760000000000 });
  const result = await client.listComments({ issue: 7, kind: "pull", includeReview: true });
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result).sort(),
    ["deduped", "etag", "fetchedAt", "hasNext", "items", "ok", "page", "perPage", "rateLimit",
      "review", "status", "stoppedEarly", "totalPages", "truncated"]);
  assert.deepEqual([result.hasNext, result.totalPages, result.stoppedEarly], [true, 5, false]);
  assert.equal(result.etag, '"c-etag"');   // 顶层头取普通评论路
  assert.equal(result.fetchedAt, new Date(1760000000000).toISOString());
  assert.deepEqual(result.review,
    { items: [gh.normalizeComment(reviewCommentRaw(2))], page: 1, hasNext: false });
  assert.deepEqual([result.deduped, result.truncated], [0, false]);
  assert.deepEqual(result.items.map((c) => c.type), ["issue"]);
  assert.deepEqual(result.review.items.map((c) => c.type), ["review"]);
});

/* ---------------------------------------------------------------- normalizeComment */

test("T05 normalizeComment 字段集与 review 映射；已删除作者 user:null → author null 不抛；authorAssociation 六枚举外归 NONE", () => {
  const review = gh.normalizeComment(reviewCommentRaw(11, { line: null, original_line: 33 }));
  assert.deepEqual(Object.keys(review).sort(),
    ["author", "authorAssociation", "authorAvatar", "body", "bodyTruncated", "createdAt", "htmlUrl", "id", "review", "type", "updatedAt"]);
  assert.equal(review.type, "review");
  assert.deepEqual(review.review,
    { reviewId: 911, path: "src/a.js", line: null, originalLine: 33, inReplyToId: 10 });
  const plain = gh.normalizeComment(issueCommentRaw(12));
  assert.equal(plain.type, "issue");
  assert.deepEqual(plain.review, null);
  assert.equal(plain.author, "user12");
  assert.equal(plain.authorAssociation, "NONE", "fixture 未带 author_association → 缺失归 NONE");
  const deleted = gh.normalizeComment(issueCommentRaw(13, { user: null }));
  assert.deepEqual([deleted.author, deleted.authorAvatar], [null, null]);   // 已删除作者安全
  assert.equal(deleted.body, "comment 13");
  const noUser = gh.normalizeComment({ id: 14, body: "x" });
  assert.equal(noUser.author, null);
  const badLogin = gh.normalizeComment({ id: 15, user: { avatar_url: "https://avatars.githubusercontent.com/u/1?v=4" } });
  assert.deepEqual([badLogin.author, badLogin.authorAvatar], [null, "https://avatars.githubusercontent.com/u/1?v=4"]);
});

/* SPEC2 §5 归一化补齐：评论的 authorAssociation（正常／畸形／缺失三态）。 */
test("T05b 评论 authorAssociation：OWNER 原样、枚举外与非串归 NONE、缺失归 NONE", () => {
  assert.equal(gh.normalizeComment({ id: 50, body: "x", author_association: "MEMBER" }).authorAssociation, "MEMBER");
  assert.equal(gh.normalizeComment({ id: 51, body: "x", author_association: "FIRST_TIME_CONTRIBUTOR" }).authorAssociation, "FIRST_TIME_CONTRIBUTOR");
  assert.equal(gh.normalizeComment({ id: 52, body: "x", author_association: "COLLABORATOR" }).authorAssociation, "NONE");
  assert.equal(gh.normalizeComment({ id: 53, body: "x", author_association: null }).authorAssociation, "NONE");
  assert.equal(gh.normalizeComment({ id: 54, body: "x", author_association: 42 }).authorAssociation, "NONE");
  assert.equal(gh.normalizeComment({ id: 55, body: "x" }).authorAssociation, "NONE");
});

test("T06 头像与 htmlUrl 白名单外置 null：只收 avatars.githubusercontent.com 与 github.com/<login>.png、本仓库前缀", () => {
  const avatars = [
    ["https://avatars.githubusercontent.com/u/9?v=4", "https://avatars.githubusercontent.com/u/9?v=4"],
    ["https://github.com/alice.png", "https://github.com/alice.png"],
    ["https://github.com/alice.png?size=64", "https://github.com/alice.png?size=64"],
    ["https://evil.example.com/u/9.png", null],
    ["http://avatars.githubusercontent.com/u/9.png", null],
    ["https://github.com/alice.png/extra", null],
    ["https://github.com/alice/.png", null],
    ["//avatars.githubusercontent.com/u/9.png", null],
    ["", null],
    [42, null],
    [undefined, null],
  ];
  for (const [value, expected] of avatars) {
    const c = gh.normalizeComment({ id: 20, user: { login: "u", avatar_url: value } });
    assert.equal(c.authorAvatar, expected, JSON.stringify(value));
  }
  const urls = [
    [HTML_PREFIX + "issues/5#issuecomment-21", HTML_PREFIX + "issues/5#issuecomment-21"],
    [HTML_PREFIX + "pull/7#discussion_r22", HTML_PREFIX + "pull/7#discussion_r22"],
    ["https://github.com/ByteRax/other-repo/issues/1", null],
    ["https://github.com/ByteRax/zcode-token-usage-statusbar-other/issues/1", null],
    ["http://github.com/ByteRax/zcode-token-usage-statusbar/issues/1", null],
    ["https://example.com/issues/1", null],
    [undefined, null],
  ];
  for (const [value, expected] of urls) {
    const c = gh.normalizeComment({ id: 30, html_url: value });
    assert.equal(c.htmlUrl, expected, JSON.stringify(value));
  }
});

test("T07 正文超 20000 截断并标 bodyTruncated；恰 20000 与非串正文不标", () => {
  assert.equal(gh.CONSTANTS.maxCommentBodyLength, 20000);
  const long = gh.normalizeComment({ id: 40, body: "x".repeat(20001) });
  assert.equal(long.body.length, 20000);
  assert.equal(long.bodyTruncated, true);
  const exact = gh.normalizeComment({ id: 41, body: "y".repeat(20000) });
  assert.deepEqual([exact.body.length, exact.bodyTruncated], [20000, false]);
  const short = gh.normalizeComment({ id: 42, body: "hi" });
  assert.deepEqual([short.body, short.bodyTruncated], ["hi", false]);
  const nonString = gh.normalizeComment({ id: 43, body: 42 });
  assert.deepEqual([nonString.body, nonString.bodyTruncated], ["", false]);
  // listComments 整页也要带截断标记
  const transport = mockTransport([{ body: [issueCommentRaw(44, { body: "z".repeat(25000) })] }]);
  const client = gh.createGithubClient({ transport });
  return client.listComments({ issue: 5, kind: "issue" }).then((result) => {
    assert.equal(result.items[0].body.length, 20000);
    assert.equal(result.items[0].bodyTruncated, true);
  });
});

/* ---------------------------------------------------------------- mergeCommentPages */

test("T08 跨页去重：重叠 2 条 → 唯一、deduped=2、按 createdAt 升序稳定", () => {
  const page1 = [norm(1, ts(1)), norm(2, ts(2)), norm(3, ts(3)), norm(4, ts(4))];
  const page2 = [norm(3, ts(3)), norm(4, ts(4)), norm(5, ts(5))];
  const merged = gh.mergeCommentPages(page1, page2);
  assert.deepEqual([merged.deduped, merged.truncated], [2, false]);
  assert.deepEqual(merged.items.map((c) => c.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(merged.items.map((c) => c.createdAt), [ts(1), ts(2), ts(3), ts(4), ts(5)]);
  // 无效/缺失时间排末尾，同刻保持首见序
  const messy = gh.mergeCommentPages(
    [norm(6, "乱串"), norm(7, ts(7))],
    [norm(8, ts(8)), norm(9, undefined)]);
  assert.deepEqual(messy.items.map((c) => c.id), [7, 8, 6, 9]);
  assert.deepEqual([messy.deduped, messy.truncated], [0, false]);
  assert.deepEqual(Object.keys(gh.mergeCommentPages([], [])).sort(), ["deduped", "items", "truncated"]);
  assert.deepEqual(gh.mergeCommentPages("nope", 42), { items: [], deduped: 0, truncated: false });
});

test("T09 同 id 后页覆盖：正文被编辑以后页快照为准", () => {
  const page1 = [norm(7, ts(7), { body: "旧内容" })];
  const page2 = [norm(7, ts(7), { body: "新内容（已编辑）" })];
  const merged = gh.mergeCommentPages(page1, page2);
  assert.deepEqual([merged.deduped, merged.items.length], [1, 1]);
  assert.equal(merged.items[0].body, "新内容（已编辑）");
  // 跨真实页面链式累积同样覆盖：两次 listComments + mergeCommentPages
  const link = '<https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues/9/comments?page=2&per_page=50>; rel="next"';
  const transport = mockTransport([
    { body: [issueCommentRaw(50, { body: "旧" })], headers: { link: link } },
    { body: [issueCommentRaw(50, { body: "新" }), issueCommentRaw(51)] },
  ]);
  const client = gh.createGithubClient({ transport });
  return client.listComments({ issue: 9, kind: "issue" }).then(async (pageA) => {
    const pageB = await client.listComments({ issue: 9, kind: "issue", page: 2 });
    const acc = gh.mergeCommentPages(pageA.items, pageB.items);
    assert.deepEqual([acc.deduped, acc.items.map((c) => c.id)], [1, [50, 51]]);
    assert.equal(acc.items.find((c) => c.id === 50).body, "新");
  });
});

test("T10 200 条累计上限：超出丢弃并标 truncated，恰 200 不标", () => {
  assert.equal(gh.CONSTANTS.maxCommentItems, 200);
  const many = [];
  for (let i = 1; i <= 205; i += 1) many.push(norm(i, ts(i)));
  const over = gh.mergeCommentPages([], many);
  assert.deepEqual([over.items.length, over.truncated], [200, true]);
  assert.deepEqual(over.items[0].id, 1);
  assert.deepEqual(over.items[199].id, 200);
  const exact = gh.mergeCommentPages([], many.slice(0, 200));
  assert.deepEqual([exact.items.length, exact.truncated], [200, false]);
});

test("T11 缺 id／非对象整条跳过：normalizeComment 返回 null，页级 items 只收合法条目", () => {
  for (const dirty of [null, undefined, 42, "x", [], { body: "缺 id" }, { id: "5" }, { id: 1.5 }, { id: -3 }, { id: NaN }]) {
    assert.equal(gh.normalizeComment(dirty), null, JSON.stringify(dirty));
  }
  const transport = mockTransport([{
    body: [issueCommentRaw(60), null, 42, { body: "无 id" }, { id: 60.5 }, issueCommentRaw(61, { user: null })],
  }]);
  const client = gh.createGithubClient({ transport });
  return client.listComments({ issue: 5, kind: "issue" }).then((result) => {
    assert.deepEqual(result.items.map((c) => c.id), [60, 61]);
    assert.equal(result.items[1].author, null);   // 已删除作者在页级同样安全
  });
});

/* ---------------------------------------------------------------- locateComment / lastCommentAnchor */

test("T12 locateComment：第 3 页命中返回 page=3/index/总请求数 3；流尽 not_found；达 maxPages 带 scannedPages；非法 id invalid_input 零请求", async () => {
  const nextLink = (page) => '<https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues/9/comments?page=' + page + '&per_page=50>; rel="next"';
  // (a) 第 3 页命中
  const hitTransport = mockTransport([
    { body: [issueCommentRaw(1)], headers: { link: nextLink(2) } },
    { body: [issueCommentRaw(2)], headers: { link: nextLink(3) } },
    { body: [issueCommentRaw(30), issueCommentRaw(31)] },
  ]);
  const hitClient = gh.createGithubClient({ transport: hitTransport });
  const hit = await hitClient.locateComment({ issue: 9, commentId: 31, kind: "issue" });
  assert.deepEqual(hit, { ok: true, page: 3, index: 1, total: 3 });
  assert.equal(hitTransport.calls.length, 3);
  assert.deepEqual(hitTransport.calls.map((c) => c.path), [
    REPO_BASE + "/issues/9/comments?page=1&per_page=50",
    REPO_BASE + "/issues/9/comments?page=2&per_page=50",
    REPO_BASE + "/issues/9/comments?page=3&per_page=50",
  ]);
  // (b) 流提前走完仍未命中 → not_found（无 scannedPages）
  const endTransport = mockTransport([
    { body: [issueCommentRaw(1)], headers: { link: nextLink(2) } },
    { body: [issueCommentRaw(2)] },
  ]);
  const endClient = gh.createGithubClient({ transport: endTransport });
  const miss = await endClient.locateComment({ issue: 9, commentId: 999, kind: "issue" });
  assert.deepEqual(miss, { ok: false, error: "not_found" });
  assert.equal(endTransport.calls.length, 2);
  // (c) 扫满 maxPages 仍未命中 → not_found + scannedPages
  const capTransport = mockTransport([
    { body: [issueCommentRaw(1)], headers: { link: nextLink(2) } },
    { body: [issueCommentRaw(2)], headers: { link: nextLink(3) } },
  ]);
  const capClient = gh.createGithubClient({ transport: capTransport });
  const capped = await capClient.locateComment({ issue: 9, commentId: 999, kind: "issue", maxPages: 2 });
  assert.deepEqual(capped, { ok: false, error: "not_found", scannedPages: 2 });
  assert.equal(capTransport.calls.length, 2);
  // (d) 非法输入 → invalid_input 零请求
  const idleTransport = mockTransport([]);
  const idleClient = gh.createGithubClient({ transport: idleTransport });
  for (const commentId of [0, -1, 1.5, NaN, Infinity, "31", null]) {
    const bad = await idleClient.locateComment({ issue: 9, commentId: commentId, kind: "issue" });
    assert.deepEqual([bad.ok, bad.error], [false, "invalid_input"], String(commentId));
  }
  assert.equal((await idleClient.locateComment({ issue: 9, commentId: 31, kind: "pr" })).error, "invalid_input");
  assert.equal((await idleClient.locateComment({ issue: 9, commentId: 31, kind: "issue", maxPages: 0 })).error, "invalid_input");
  assert.equal((await idleClient.locateComment({ issue: 9, commentId: 31, kind: "issue", maxPages: 501 })).error, "invalid_input");
  assert.equal((await idleClient.locateComment({ issue: 9, commentId: 31, kind: "issue", bogus: 1 })).error, "invalid_input");
  assert.equal(idleTransport.calls.length, 0);
});

test("T13 lastCommentAnchor：Link last 直达末页末条；无 last 逐页走；零评论 comment null；maxPages 用尽 not_found", async () => {
  const nextLink = (page) => '<https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues/9/comments?page=' + page + '&per_page=50>; rel="next"';
  // (a) Link 有 last：直达末页，共 2 次请求
  const lastLink = '<https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues/9/comments?page=2&per_page=50>; rel="next", ' +
    '<https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues/9/comments?page=4&per_page=50>; rel="last"';
  const directTransport = mockTransport([
    { body: [issueCommentRaw(1)], headers: { link: lastLink } },
    { body: [issueCommentRaw(8), issueCommentRaw(9)] },
  ]);
  const directClient = gh.createGithubClient({ transport: directTransport });
  const direct = await directClient.lastCommentAnchor({ issue: 9, kind: "issue" });
  assert.equal(direct.ok, true);
  assert.deepEqual([direct.comment.id, direct.page, direct.index], [9, 4, 1]);
  assert.equal(directTransport.calls.length, 2);
  assert.equal(directTransport.calls[1].path, REPO_BASE + "/issues/9/comments?page=4&per_page=50");
  // (b) 无 last（只有 next）：逐页走到空页，取最后一个非空页的末条
  const walkTransport = mockTransport([
    { body: [issueCommentRaw(1)], headers: { link: nextLink(2) } },
    { body: [issueCommentRaw(2), issueCommentRaw(3)], headers: { link: nextLink(3) } },
    { body: [] },
  ]);
  const walkClient = gh.createGithubClient({ transport: walkTransport });
  const walked = await walkClient.lastCommentAnchor({ issue: 9, kind: "issue" });
  assert.equal(walked.ok, true);
  assert.deepEqual([walked.comment.id, walked.page, walked.index], [3, 2, 1]);
  assert.equal(walkTransport.calls.length, 3);
  // (c) 零评论：第 1 页即空 → comment null
  const emptyTransport = mockTransport([{ body: [] }]);
  const emptyClient = gh.createGithubClient({ transport: emptyTransport });
  const empty = await emptyClient.lastCommentAnchor({ issue: 9, kind: "issue" });
  assert.deepEqual(empty, { ok: true, comment: null });
  assert.equal(emptyTransport.calls.length, 1);
  // (d) 单页无 Link：第 1 页末条即锚点；maxPages 用尽仍有 next → not_found + scannedPages
  const singleTransport = mockTransport([{ body: [issueCommentRaw(5), issueCommentRaw(6)] }]);
  const singleClient = gh.createGithubClient({ transport: singleTransport });
  const single = await singleClient.lastCommentAnchor({ issue: 9, kind: "issue" });
  assert.deepEqual([single.comment.id, single.page, single.index], [6, 1, 1]);
  const capTransport = mockTransport([{ body: [issueCommentRaw(1)], headers: { link: nextLink(2) } }]);
  const capClient = gh.createGithubClient({ transport: capTransport });
  const capped = await capClient.lastCommentAnchor({ issue: 9, kind: "issue", maxPages: 1 });
  assert.deepEqual(capped, { ok: false, error: "not_found", scannedPages: 1 });
});

test("T14 输入非法 → invalid_input 零请求：issue 非正整数、perPage 101、kind 缺失、未知键、锚点非法", async () => {
  const transport = mockTransport([{ body: [] }]);   // 仅供末尾上界合法用例应答
  const client = gh.createGithubClient({ transport });
  for (const issue of [0, -1, 1.5, NaN, Infinity, "9", null]) {
    assert.equal((await client.listComments({ issue: issue, kind: "issue" })).error, "invalid_input", String(issue));
  }
  for (const perPage of [101, 0, -50, "50", 25.5, null]) {
    assert.equal((await client.listComments({ issue: 9, kind: "issue", perPage: perPage })).error, "invalid_input", String(perPage));
  }
  assert.equal((await client.listComments({ issue: 9 })).error, "invalid_input");                  // kind 缺失
  assert.equal((await client.listComments({ issue: 9, kind: "pull_request" })).error, "invalid_input");
  assert.equal((await client.listComments({ issue: 9, kind: 42 })).error, "invalid_input");
  assert.equal((await client.listComments({ issue: 9, kind: "issue", includeReview: "yes" })).error, "invalid_input");
  assert.equal((await client.listComments({ issue: 9, kind: "issue", page: 501 })).error, "invalid_input");
  assert.equal((await client.listComments({ issue: 9, kind: "issue", bogus: 1 })).error, "invalid_input");
  assert.equal((await client.listComments("nope")).error, "invalid_input");
  assert.equal((await client.lastCommentAnchor({ issue: -1, kind: "issue" })).error, "invalid_input");
  assert.equal((await client.lastCommentAnchor({ issue: 9, kind: "issue", maxPages: 1.5 })).error, "invalid_input");
  assert.equal((await client.lastCommentAnchor({ issue: 9, kind: "issue", extra: 1 })).error, "invalid_input");
  assert.equal((await client.lastCommentAnchor(null)).error, "invalid_input");
  assert.equal((await client.locateComment("nope")).error, "invalid_input");
  assert.equal(transport.calls.length, 0);   // 全部零请求
  const upper = await client.listComments({ issue: 9, kind: "issue", page: 500, perPage: 100 });   // 上界合法
  assert.equal(upper.ok, true);
  assert.equal(transport.calls.length, 1);
  assert.equal(transport.calls[0].path, REPO_BASE + "/issues/9/comments?page=500&per_page=100");
});

test("T15 与 PR 摘要协作：按 T033 normalizeState 的 kind 取评论，items 含 issue 与 review 两类且 type 正确", async () => {
  const pullSummary = {
    number: 7, title: "pr 7", state: "open", user: "user7", labels: [], comments: 2,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z", closed_at: null, draft: false,
    pull_request: { merged_at: null, url: "https://api.github.com/repos/ByteRax/x/pulls/7" },
  };
  assert.equal(gh.normalizeState(pullSummary).kind, "pull");
  const transport = mockTransport([
    { body: [issueCommentRaw(70), issueCommentRaw(71, { user: null })] },
    { body: [reviewCommentRaw(72), reviewCommentRaw(73)] },
  ]);
  const client = gh.createGithubClient({ transport });
  const result = await client.listComments({ issue: pullSummary.number, kind: gh.normalizeState(pullSummary).kind, includeReview: true });
  assert.equal(result.ok, true);
  assert.deepEqual(result.items.map((c) => [c.id, c.type]), [[70, "issue"], [71, "issue"]]);
  assert.deepEqual(result.review.items.map((c) => [c.id, c.type]), [[72, "review"], [73, "review"]]);
  assert.deepEqual(result.review.items[0].review,
    { reviewId: 972, path: "src/a.js", line: 72, originalLine: 72, inReplyToId: 71 });   // 回复链可追溯
  assert.deepEqual(result.review.items[1].review.inReplyToId, 72);
  // kind:"issue" 的普通话题不产生 review 类
  const issueTransport = mockTransport([{ body: [issueCommentRaw(80)] }, { body: [reviewCommentRaw(81)] }]);
  const issueClient = gh.createGithubClient({ transport: issueTransport });
  const issueResult = await issueClient.listComments({ issue: 5, kind: "issue", includeReview: true });
  assert.deepEqual(issueResult.items.map((c) => c.type), ["issue"]);
  assert.equal(issueResult.review, null);
});

/* ---------------------------------------------------------------- 静态守卫与导出 */

test("T16 静态守卫与导出：固定仓库与 API 源在场、端点白名单恰 7 项、禁用模式与参考项目痕迹不在场", () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  for (const needle of ["ByteRax", "zcode-token-usage-statusbar", "https://api.github.com",
    "listComments", "normalizeComment", "mergeCommentPages", "locateComment", "lastCommentAnchor",
    "maxCommentItems", "maxCommentBodyLength", "maxLocatePages", "commentEndpoints"]) {
    assert.ok(source.includes(needle), "必须包含: " + needle);
  }
  for (const banned of ["child_process", "shell: true", "eval(", "new Function(", "process.env", "setInterval(",
    "#161", "antigravity", 'require("http")']) {
    assert.ok(!source.includes(banned), "不得出现: " + banned);
  }
  // 端点白名单恰 7 项：既有五个原样 + 两个评论端点，两两不同
  assert.deepEqual([...gh.CONSTANTS.endpoints], ["issues", "issue", "comments", "pulls", "pull"]);
  assert.deepEqual([...gh.CONSTANTS.commentEndpoints], ["issueComments", "pullComments"]);
  const all = [...gh.CONSTANTS.endpoints, ...gh.CONSTANTS.commentEndpoints];
  assert.equal(all.length, 7);
  assert.equal(new Set(all).size, 7);
  assert.deepEqual(all.slice().sort(), ["comments", "issue", "issueComments", "issues", "pull", "pullComments", "pulls"]);
  assert.equal(gh.CONSTANTS.maxCommentItems, 200);
  assert.equal(gh.CONSTANTS.maxCommentBodyLength, 20000);
  assert.equal(gh.CONSTANTS.maxLocatePages, 10);
  assert.equal(typeof gh.normalizeComment, "function");
  assert.equal(typeof gh.mergeCommentPages, "function");
  const client = gh.createGithubClient({ transport: mockTransport([]) });
  assert.equal(typeof client.listComments, "function");
  assert.equal(typeof client.locateComment, "function");
  assert.equal(typeof client.lastCommentAnchor, "function");
});
