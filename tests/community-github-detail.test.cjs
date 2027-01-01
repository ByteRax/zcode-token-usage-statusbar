"use strict";
// T035 话题详情回归：getTopic 一次聚合（issue 正文元数据 + PR 再发 resolvePull 元数据 + withComments
// 另发 listComments 首页评论）、normalizeTopic 全字段归一（标题/标签/正文截断、locked、已删除作者、
// closed ≠ merged）、topicLinks 外链限本仓库、isRepoUrl 协议与目标双重校验矩阵、错误映射
// （404 → not_found、坏 JSON → bad_json、非法输入 invalid_input 零请求）、评论/PR 元数据路失败降级、
// 与 listIssues 摘要协作、源码静态守卫（仓库字面量仅在定义与注释处）。
// 全部走注入的假 transport，零真实网络；不修改 T031–T034 的四个既有测试文件。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-github.cjs");
const gh = require(MODULE_PATH);

const REPO_BASE = "/repos/ByteRax/zcode-token-usage-statusbar";
const WEB_PREFIX = "https://github.com/ByteRax/zcode-token-usage-statusbar/";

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

// GET /issues/<n> 的 data 形状（GitHub 帖子详情；PR 在此之上带 pull_request 标记）。
function issueDetail(number, extra) {
  return Object.assign({
    number: number,
    title: "话题 " + number,
    state: "open",
    locked: false,
    user: { login: "alice", avatar_url: "https://avatars.githubusercontent.com/u/1?v=4" },
    labels: [{ name: "bug" }, { name: "community" }],
    body: "正文内容",
    comments: 2,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    closed_at: null,
    draft: false,
  }, extra || {});
}

// issues 端点视角的 PR 记录（带 pull_request 标记；详情顶层无 merged 布尔）。
function prDetail(number, extra) {
  return issueDetail(number, Object.assign({
    state: "closed",
    pull_request: { merged_at: null, url: "https://api.github.com" + REPO_BASE + "/pulls/" + number },
  }, extra));
}

// GET /pulls/<n> 的 data 形状（resolvePull 底层数据，merged/merged_at/base/head 在顶层）。
function pullApiDetail(number, extra) {
  return Object.assign({
    number: number, state: "open", merged: false, merged_at: null, draft: false,
    base: { ref: "main" }, head: { ref: "feat-" + number },
  }, extra || {});
}

// GET /issues/<n>/comments 的条目（普通评论形状）。
function commentRaw(id, extra) {
  return Object.assign({
    id: id,
    user: { login: "bob", avatar_url: "https://avatars.githubusercontent.com/u/2?v=4" },
    body: "评论 " + id,
    created_at: "2026-02-01T00:00:00Z",
    updated_at: "2026-02-01T00:00:00Z",
    html_url: WEB_PREFIX + "issues/42#issuecomment-" + id,
  }, extra || {});
}

/* ---------------------------------------------------------------- getTopic 请求与聚合 */

test("T01 getTopic 请求路径逐字符：issue；PR 再发一次 pulls；withComments 另发 comments", async () => {
  const t1 = mockTransport([{ body: issueDetail(42) }]);
  const c1 = gh.createGithubClient({ transport: t1 });
  await c1.getTopic({ issue: 42 });
  assert.deepEqual(t1.calls.map((c) => c.path), [REPO_BASE + "/issues/42"]);
  assert.equal(t1.calls[0].method, "GET");

  const t2 = mockTransport([{ body: prDetail(42) }, { body: pullApiDetail(42) }]);
  const c2 = gh.createGithubClient({ transport: t2 });
  await c2.getTopic({ issue: 42 });
  assert.deepEqual(t2.calls.map((c) => c.path), [REPO_BASE + "/issues/42", REPO_BASE + "/pulls/42"]);

  const t3 = mockTransport([{ body: issueDetail(42) }, { body: [commentRaw(1)] }]);
  const c3 = gh.createGithubClient({ transport: t3 });
  await c3.getTopic({ issue: 42, withComments: true });
  assert.deepEqual(t3.calls.map((c) => c.path),
    [REPO_BASE + "/issues/42", REPO_BASE + "/issues/42/comments?page=1&per_page=50"]);

  const t4 = mockTransport([{ body: issueDetail(42) }, { body: [] }]);
  const c4 = gh.createGithubClient({ transport: t4 });
  await c4.getTopic({ issue: 42, withComments: true, commentsPage: 3 });
  assert.equal(t4.calls[1].path, REPO_BASE + "/issues/42/comments?page=3&per_page=50");
});

test("T02 Issue 话题归一全字段（topic 19 键冻结，含 SPEC2 的 authorAssociation／labelColors）与返回形状", async () => {
  const t = mockTransport([{ body: issueDetail(7, {
    title: "标题", state: "closed", closed_at: "2026-03-01T00:00:00Z", locked: true, comments: 5,
  }) }]);
  const c = gh.createGithubClient({ transport: t });
  const r = await c.getTopic({ issue: 7 });
  assert.ok(r.ok);
  assert.deepEqual(Object.keys(r.topic).sort(), ["author", "authorAssociation", "authorAvatar", "body", "bodyLength", "bodyTruncated",
    "closedAt", "commentsCount", "createdAt", "draft", "kind", "labelColors", "labels", "locked", "number", "pull",
    "state", "title", "updatedAt"]);
  assert.deepEqual(r.topic, {
    number: 7, title: "标题", state: "closed", kind: "issue", draft: false,
    author: "alice", authorAvatar: "https://avatars.githubusercontent.com/u/1?v=4",
    authorAssociation: "NONE",
    labels: ["bug", "community"], labelColors: {}, body: "正文内容", bodyTruncated: false, bodyLength: 4,
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z", closedAt: "2026-03-01T00:00:00Z",
    commentsCount: 5, locked: true, pull: null,
  });
  assert.deepEqual(Object.keys(r).sort(), ["etag", "fetchedAt", "links", "ok", "status", "topic"]);
  assert.equal("comments" in r, false);
  assert.deepEqual(r.links, { original: WEB_PREFIX + "issues/7", commentsAnchor: WEB_PREFIX + "issues/7#comments" });
  assert.deepEqual(gh.normalizeTopic(null), null);
  assert.deepEqual(gh.normalizeTopic(42), null);
  assert.deepEqual(gh.normalizeTopic("x"), null);
  assert.deepEqual(gh.normalizeTopic({ title: "缺 number" }), null);
});

/* SPEC2 §5 归一化补齐：话题的 authorAssociation 与 labelColors（正常／畸形／缺失）。 */
test("T02b 话题 authorAssociation／labelColors：OWNER 原样、色只收 6 位 hex、纯字符串标签与危险键不进表", () => {
  const normal = gh.normalizeTopic(issueDetail(11, {
    author_association: "OWNER",
    labels: [{ name: "bug", color: "fc2929" }, { name: "pi", color: "1D76DB" }, "plain", { name: "bad", color: "#fff" }],
  }));
  assert.equal(normal.authorAssociation, "OWNER");
  assert.deepEqual(normal.labelColors, { bug: "fc2929", pi: "1D76DB" });
  const dirty = gh.normalizeTopic(issueDetail(12, { author_association: "COLLABORATOR" }));
  assert.deepEqual([dirty.authorAssociation, dirty.labelColors], ["NONE", {}]);
  const missing = gh.normalizeTopic(issueDetail(13, { labels: "nope" }));
  assert.deepEqual([missing.authorAssociation, missing.labelColors], ["NONE", {}]);
  const proto = gh.normalizeTopic(issueDetail(14, {
    labels: [{ name: "__proto__", color: "fc2929" }, { name: "dup", color: "aaaaaa" }, { name: "dup", color: "bbbbbb" }],
  }));
  assert.deepEqual(proto.labelColors, { dup: "bbbbbb" });
  assert.equal(Object.prototype.hasOwnProperty.call(proto.labelColors, "__proto__"), false);
});

test("T03 PR 话题：pull 元数据合并（merged/mergedAt/baseRef/headRef）；resolvePull 404 → pull:null 不报错", async () => {
  const t = mockTransport([
    { body: prDetail(9, { pull_request: { merged_at: "2026-03-02T00:00:00Z" } }) },
    { body: pullApiDetail(9, { state: "closed", merged: true, merged_at: "2026-03-02T00:00:00Z" }) },
  ]);
  const c = gh.createGithubClient({ transport: t });
  const r = await c.getTopic({ issue: 9 });
  assert.ok(r.ok);
  assert.equal(r.topic.kind, "pull");
  assert.equal(r.topic.state, "merged");
  assert.deepEqual(r.topic.pull,
    { merged: true, mergedAt: "2026-03-02T00:00:00Z", baseRef: "main", headRef: "feat-9" });

  const t2 = mockTransport([
    { body: prDetail(9) },   // closed 且 pull_request.merged_at 显式 null
    { status: 404, body: { message: "Not Found" } },
  ]);
  const c2 = gh.createGithubClient({ transport: t2 });
  const r2 = await c2.getTopic({ issue: 9 });
  assert.ok(r2.ok);
  assert.equal(r2.topic.state, "closed");
  assert.notEqual(r2.topic.state, "merged");
  assert.equal(r2.topic.pull, null);
  assert.equal(t2.calls.length, 2);
  // 纯函数直呼：PR 记录无详情参数 → pull:null（详情缺失不编造元数据）
  assert.equal(gh.normalizeTopic(prDetail(9)).pull, null);
});

test("T17 评论路与 PR 元数据路失败均不致命：ok:true + 详情照常 + 对应字段降级", async () => {
  const t = mockTransport([
    { body: issueDetail(61) },
    { reject: Object.assign(new Error("x"), { code: "timeout" }) },
  ]);
  const c = gh.createGithubClient({ transport: t });
  const r = await c.getTopic({ issue: 61, withComments: true });
  assert.ok(r.ok);
  assert.equal(r.topic.number, 61);
  assert.equal(r.comments, null);

  const t2 = mockTransport([
    { body: prDetail(62) },
    { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800000000" } },
  ]);
  const c2 = gh.createGithubClient({ transport: t2 });
  const r2 = await c2.getTopic({ issue: 62 });
  assert.ok(r2.ok);
  assert.equal(r2.topic.kind, "pull");
  assert.equal(r2.topic.pull, null);
  assert.equal(t2.calls.length, 2);
});

test("T11 withComments:true 挂 comments；issue 话题 includeReview 不触发 pulls 与第二路评论", async () => {
  const t = mockTransport([
    { body: issueDetail(31, { comments: 1 }) },
    { body: [commentRaw(101)] },
  ]);
  const c = gh.createGithubClient({ transport: t });
  const r = await c.getTopic({ issue: 31, withComments: true, includeReview: true });
  assert.ok(r.ok);
  assert.equal(t.calls.length, 2);
  assert.deepEqual(t.calls.map((x) => x.path),
    [REPO_BASE + "/issues/31", REPO_BASE + "/issues/31/comments?page=1&per_page=50"]);
  assert.equal(r.comments.items.length, 1);
  assert.equal(r.comments.items[0].id, 101);
  assert.equal(r.comments.review, null);

  const t2 = mockTransport([
    { body: prDetail(32) },
    { body: pullApiDetail(32) },
    { body: [commentRaw(201)] },
    { body: [commentRaw(202, { pull_request_review_id: 7, path: "a.js", line: 3 })] },
  ]);
  const c2 = gh.createGithubClient({ transport: t2 });
  const r2 = await c2.getTopic({ issue: 32, withComments: true, includeReview: true });
  assert.ok(r2.ok);
  assert.deepEqual(t2.calls.map((x) => x.path), [
    REPO_BASE + "/issues/32",
    REPO_BASE + "/pulls/32",
    REPO_BASE + "/issues/32/comments?page=1&per_page=50",
    REPO_BASE + "/pulls/32/comments?page=1&per_page=50",
  ]);
  assert.equal(r2.comments.review.items.length, 1);
  assert.equal(r2.comments.review.items[0].type, "review");
  assert.equal(r2.comments.items[0].type, "issue");
});

/* ---------------------------------------------------------------- normalizeTopic 归一 */

test("T04 已删除作者 user:null / user 缺失 → author 与 authorAvatar 双 null；白名单外头像归 null", () => {
  const deleted = gh.normalizeTopic(issueDetail(11, { user: null }));
  assert.deepEqual([deleted.author, deleted.authorAvatar], [null, null]);
  const raw = issueDetail(12);
  delete raw.user;
  const missing = gh.normalizeTopic(raw);
  assert.deepEqual([missing.author, missing.authorAvatar], [null, null]);
  const evil = gh.normalizeTopic(issueDetail(13, { user: { login: "x", avatar_url: "https://evil.example/a.png" } }));
  assert.deepEqual([evil.author, evil.authorAvatar], ["x", null]);
  const good = gh.normalizeTopic(issueDetail(14, { user: { login: "y", avatar_url: "https://github.com/y.png" } }));
  assert.deepEqual([good.author, good.authorAvatar], ["y", "https://github.com/y.png"]);
});

test("T05 标签：超过 20 个截断为前 20；单个超 64 字符截断；空串与非对象条目跳过、纯字符串标签接受", () => {
  const many = [];
  for (let i = 0; i < 25; i += 1) many.push({ name: "label-" + i });
  const long = "L".repeat(70);
  const topic = gh.normalizeTopic(issueDetail(5, { labels: many.concat([{ name: long }]) }));
  assert.equal(topic.labels.length, 20);
  assert.deepEqual(topic.labels.slice(0, 3), ["label-0", "label-1", "label-2"]);
  assert.deepEqual(gh.normalizeTopic(issueDetail(6, { labels: [{ name: long }] })).labels, ["L".repeat(64)]);
  assert.deepEqual(gh.normalizeTopic(issueDetail(6, { labels: [] })).labels, []);
  assert.deepEqual(gh.normalizeTopic(issueDetail(6, { labels: "nope" })).labels, []);
  const mixed = gh.normalizeTopic(issueDetail(8, { labels: ["plain", { name: "" }, 42, { nope: 1 }, { name: "obj" }] }));
  assert.deepEqual(mixed.labels, ["plain", "obj"]);
});

test("T06 正文 70000 字符 → 截断 65536、bodyTruncated:true、bodyLength 保留 70000；恰 65536 不标；非串按空串", () => {
  const topic = gh.normalizeTopic(issueDetail(1, { body: "x".repeat(70000) }));
  assert.equal(topic.body.length, 65536);
  assert.equal(topic.bodyTruncated, true);
  assert.equal(topic.bodyLength, 70000);
  assert.equal(gh.CONSTANTS.maxTopicBodyLength, 65536);
  const exact = gh.normalizeTopic(issueDetail(2, { body: "y".repeat(65536) }));
  assert.equal(exact.body.length, 65536);
  assert.equal(exact.bodyTruncated, false);
  assert.equal(exact.bodyLength, 65536);
  const dirty = gh.normalizeTopic(issueDetail(3, { body: 42 }));
  assert.deepEqual([dirty.body, dirty.bodyTruncated, dirty.bodyLength], ["", false, 0]);
});

test("T07 locked:true → topic.locked true 且整体 ok:true（详情对锁定帖可读）；缺失/非 true → false", async () => {
  const t = mockTransport([{ body: issueDetail(21, { locked: true }) }]);
  const c = gh.createGithubClient({ transport: t });
  const r = await c.getTopic({ issue: 21 });
  assert.ok(r.ok);
  assert.equal(r.topic.locked, true);
  assert.equal(gh.normalizeTopic(issueDetail(22)).locked, false);
  assert.equal(gh.normalizeTopic(issueDetail(23, { locked: "yes" })).locked, false);
});

test("T14 state 归一复用 normalizeState：merged/closed/open/unknown，closed ≠ merged", () => {
  assert.equal(gh.normalizeTopic(prDetail(1, { pull_request: { merged_at: "2026-03-02T00:00:00Z" } })).state, "merged");
  const closed = gh.normalizeTopic(prDetail(2));
  assert.equal(closed.state, "closed");
  assert.notEqual(closed.state, "merged");
  assert.equal(gh.normalizeTopic(issueDetail(3)).state, "open");
  assert.equal(gh.normalizeTopic(issueDetail(4, { state: "bogus" })).state, "unknown");
  assert.equal(gh.normalizeTopic(prDetail(5, { state: "merged" })).state, "unknown");
  const draft = gh.normalizeTopic(prDetail(6, { state: "open", draft: true }));
  assert.deepEqual([draft.kind, draft.state, draft.draft], ["pull", "open", true]);
  // 标题非串按空串收口（不整条丢弃）；comments 非负数归 0
  assert.equal(gh.normalizeTopic(issueDetail(7, { title: 42 })).title, "");
  assert.equal(gh.normalizeTopic(issueDetail(8, { comments: -3 })).commentsCount, 0);
});

/* ---------------------------------------------------------------- 错误映射与输入校验 */

test("T08 详情 404 → not_found（结构化透传，无 topic/links），不再发后续请求", async () => {
  const t = mockTransport([{ status: 404, body: { message: "Not Found" } }]);
  const c = gh.createGithubClient({ transport: t });
  const r = await c.getTopic({ issue: 404 });
  assert.deepEqual(r, { ok: false, error: "not_found", status: 404 });
  assert.equal(t.calls.length, 1);
});

test("T09 2xx 坏 JSON → bad_json；数据非对象（数组）同按 bad_json 收口", async () => {
  const t = mockTransport([{ body: Buffer.from("{not json"), status: 200 }]);
  const c = gh.createGithubClient({ transport: t });
  const r = await c.getTopic({ issue: 1 });
  assert.deepEqual(r, { ok: false, error: "bad_json", status: 200 });
  const t2 = mockTransport([{ body: [], status: 200 }]);
  const r2 = await gh.createGithubClient({ transport: t2 }).getTopic({ issue: 1 });
  assert.deepEqual(r2, { ok: false, error: "bad_json", status: 200 });
});

test("T10 非法输入 → invalid_input 零请求（number 0/负/小数/串/null/缺失；坏布尔/坏页/未知键/非对象）", async () => {
  const t = mockTransport([]);
  const c = gh.createGithubClient({ transport: t });
  for (const bad of [0, -1, 1.5, NaN, Infinity, "7", null, undefined]) {
    assert.deepEqual(await c.getTopic({ issue: bad }), { ok: false, error: "invalid_input" }, String(bad));
  }
  assert.deepEqual(await c.getTopic({}), { ok: false, error: "invalid_input" });
  assert.deepEqual(await c.getTopic(null), { ok: false, error: "invalid_input" });
  assert.deepEqual(await c.getTopic("42"), { ok: false, error: "invalid_input" });
  assert.deepEqual(await c.getTopic({ issue: 1, withComments: "yes" }), { ok: false, error: "invalid_input" });
  assert.deepEqual(await c.getTopic({ issue: 1, commentsPage: 0 }), { ok: false, error: "invalid_input" });
  assert.deepEqual(await c.getTopic({ issue: 1, commentsPage: 501 }), { ok: false, error: "invalid_input" });
  assert.deepEqual(await c.getTopic({ issue: 1, commentsPage: 2.5 }), { ok: false, error: "invalid_input" });
  assert.deepEqual(await c.getTopic({ issue: 1, includeReview: 1 }), { ok: false, error: "invalid_input" });
  assert.deepEqual(await c.getTopic({ issue: 1, bogus: true }), { ok: false, error: "invalid_input" });
  assert.equal(t.calls.length, 0);
  const t2 = mockTransport([{ body: issueDetail(2) }, { body: [] }]);
  const c2 = gh.createGithubClient({ transport: t2 });
  const r2 = await c2.getTopic({ issue: 2, withComments: true, commentsPage: 500 });
  assert.ok(r2.ok);
  assert.equal(t2.calls[1].path, REPO_BASE + "/issues/2/comments?page=500&per_page=50");
});

/* ---------------------------------------------------------------- 外链限本仓库 */

test("T12 topicLinks：只由常量与整数拼出 original 与 #comments；非法 number 返回 null（选定：结构化返回 null，不抛）", () => {
  assert.deepEqual(gh.topicLinks(42), {
    original: WEB_PREFIX + "issues/42",
    commentsAnchor: WEB_PREFIX + "issues/42#comments",
  });
  assert.equal(gh.topicLinks(1).original, WEB_PREFIX + "issues/1");
  for (const bad of [0, -3, 1.5, NaN, Infinity, "42", null, undefined]) {
    assert.equal(gh.topicLinks(bad), null, String(bad));
  }
  const links = gh.topicLinks(7);
  assert.equal(gh.isRepoUrl(links.original), true);
  assert.equal(gh.isRepoUrl(links.commentsAnchor), true);
});

test("T13 isRepoUrl 矩阵：https 本仓库 → true；协议/他仓/相似后缀/userinfo/反斜杠/控制字符/超长/大小写 → false", () => {
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "issues/42"), true);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "pulls/9#issuecomment-1"), true);
  assert.equal(gh.isRepoUrl("http://github.com/ByteRax/zcode-token-usage-statusbar/issues/42"), false);
  assert.equal(gh.isRepoUrl("https://github.com/other/repo/issues/42"), false);
  assert.equal(gh.isRepoUrl("https://github.com/ByteRax/zcode-token-usage-statusbar.evil.example/issues/1"), false);
  assert.equal(gh.isRepoUrl("https://user@github.com/ByteRax/zcode-token-usage-statusbar/issues/1"), false);
  assert.equal(gh.isRepoUrl("https://github.com/ByteRax/zcode-token-usage-statusbar/issues/1\\.."), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "issues/1\n"), false);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + "issues/" + "9".repeat(2100)), false);
  assert.equal(gh.isRepoUrl("https://github.com/bytexax/zcode-token-usage-statusbar/issues/1"), false);
  assert.equal(gh.isRepoUrl(""), false);
  assert.equal(gh.isRepoUrl(null), false);
  assert.equal(gh.isRepoUrl(42), false);
  const pad = "a".repeat(2048 - WEB_PREFIX.length);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + pad), true);
  assert.equal(gh.isRepoUrl(WEB_PREFIX + pad + "a"), false);
});

/* ---------------------------------------------------------------- 与既有层协作与守卫 */

test("T15 与 listIssues 摘要协作：同一编号的 title/state/kind 详情与摘要一致（issue 与 open PR）", async () => {
  const transport = mockTransport([
    { body: [issueDetail(51, { title: "共同标题", state: "open" }), prDetail(52, { title: "PR 标题", state: "open" })] },
    { body: issueDetail(51, { title: "共同标题", state: "open" }) },
    { body: prDetail(52, { title: "PR 标题", state: "open" }) },
    { body: pullApiDetail(52) },
  ]);
  const c = gh.createGithubClient({ transport });
  const list = await c.listIssues({});
  assert.ok(list.ok);
  const enriched = gh.mergePullMeta(list.items, []).items;
  const byNumber = new Map(enriched.map((x) => [x.number, x]));
  const d1 = await c.getTopic({ issue: 51 });
  assert.equal(d1.topic.title, byNumber.get(51).title);
  assert.equal(d1.topic.state, byNumber.get(51).state);
  assert.equal(d1.topic.kind, byNumber.get(51).kind);
  assert.equal(byNumber.get(51).kind, "issue");
  const d2 = await c.getTopic({ issue: 52 });
  assert.equal(d2.topic.title, byNumber.get(52).title);
  assert.equal(d2.topic.state, byNumber.get(52).state);
  assert.equal(d2.topic.kind, byNumber.get(52).kind);
  assert.equal(byNumber.get(52).kind, "pull");
});

test("T16 静态守卫：仓库字面量仅在常量定义与注释处、新符号在场、端点白名单不变、禁用模式不在场", () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  /* R2-A（2027-01-01）：文件头新增改名工程注释（含 ByteRax 三行），字面量仍只在常量定义与注释处。 */
  const byteRaxLines = source.split("\n").filter((line) => line.includes("ByteRax"));
  assert.equal(byteRaxLines.length, 5);
  const repoNameLines = source.split("\n").filter((line) => line.includes("zcode-token-usage-statusbar"));
  assert.equal(repoNameLines.length, 4);
  for (const line of byteRaxLines.concat(repoNameLines)) {
    const t = line.trim();
    assert.ok(t.startsWith("const ") || t.startsWith("*") || t.startsWith("/*"),
      "仓库字面量出现在非定义/注释行: " + t.slice(0, 60));
  }
  for (const needle of ["getTopic", "normalizeTopic", "topicLinks", "isRepoUrl", "TOPIC_KEYS",
    "maxTopicBodyLength", "maxTopicLabels", "maxLabelLength",
    "REPO_NAME_ALT", "repoSlugMatches", "hasRepoWebPrefix"]) {
    assert.ok(source.includes(needle), "必须包含: " + needle);
  }
  assert.deepEqual([...gh.CONSTANTS.endpoints], ["issues", "issue", "comments", "pulls", "pull"]);
  assert.deepEqual([...gh.CONSTANTS.commentEndpoints], ["issueComments", "pullComments"]);
  assert.equal(gh.CONSTANTS.maxTopicBodyLength, 65536);
  assert.equal(gh.CONSTANTS.maxTopicLabels, 20);
  assert.equal(gh.CONSTANTS.maxLabelLength, 64);
  assert.equal(gh.CONSTANTS.repoOwner, "ByteRax");
  assert.equal(gh.CONSTANTS.repoName, "zcode-token-usage-statusbar");
  const client = gh.createGithubClient({ transport: mockTransport([]) });
  assert.equal(typeof client.getTopic, "function");
  assert.equal(typeof gh.normalizeTopic, "function");
  assert.equal(typeof gh.topicLinks, "function");
  assert.equal(typeof gh.isRepoUrl, "function");
  for (const banned of ["child_process", "shell: true", "eval(", "new Function(", "process.env", "setInterval(",
    "#161", "antigravity", 'require("http")']) {
    assert.ok(!source.includes(banned), "不得出现: " + banned);
  }
});
