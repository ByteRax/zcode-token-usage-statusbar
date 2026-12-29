"use strict";
/* tests/community-pr-entry.test.cjs —— T071 PR 入口的客户端回归（plugins/zcode-token-usage-statusbar/
 * community-github.cjs 新增面：getPullEntry 聚合、pullEntryMeta／pullEntryLinks／
 * summarizePullReviews／compareRefOk 纯函数、pullReviews 端点接线）。
 * 必须举证：禁止自动 fork／提交／建 PR（静态守卫零写动词字样）；链接严格固定目标——「查看变更」
 * 恒为常量＋正整数拼装的 …/pull/<n>/files，「比较页」仅同仓且双 ref 过白名单时给出，恶意 ref／
 * URL 反例（..、/ 与 - 与 . 开头、?、#、@、反斜杠、空白、控制字符、超长、跨仓）一律不出比较页；
 * API 回包里的任何 URL 字段绝不进入结果。全部走注入的假 transport，零真实网络。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-github.cjs");
const gh = require(MODULE_PATH);

const BASE = "/repos/ByteRax/zcode-token-usage-statusbar";
const WEB = "https://github.com/ByteRax/zcode-token-usage-statusbar/";

/* ---------------------------------------------------------------- Mock 工具 */

function mockTransport(script) {
  const calls = [];
  const fn = (req) => {
    calls.push({ method: req.method, path: req.path, headers: req.headers });
    const step = typeof script === "function" ? script(req, calls.length) : script.shift();
    if (!step) throw new Error("mock transport: 脚本耗尽");
    if (step.reject) return Promise.reject(step.reject);
    const body = Buffer.isBuffer(step.body) ? step.body : Buffer.from(JSON.stringify(step.body === undefined ? {} : step.body));
    return Promise.resolve({ status: step.status === undefined ? 200 : step.status, headers: step.headers || {}, body: body });
  };
  fn.calls = calls;
  return fn;
}

function pullDetail(number, over) {
  return Object.assign({
    number: number, state: "open", merged: false, merged_at: null, draft: false,
    base: { ref: "main", repo: { full_name: "ByteRax/zcode-token-usage-statusbar" } },
    head: { ref: "feat-" + number, repo: { full_name: "ByteRax/zcode-token-usage-statusbar" } },
    changed_files: 3, additions: 120, deletions: 40, commits: 5,
    html_url: WEB + "pull/" + number, diff_url: "https://api.github.com/repos/x/y/pulls/" + number + ".diff", patch_url: "https://api.github.com/repos/x/y/pulls/" + number + ".patch",
  }, over || {});
}

const review = (id, login, state) => ({ id: id, user: { login: login }, state: state, submitted_at: "2026-01-04T00:00:00Z" });

/* ---------------------------------------------------------------- 评审摘要 */

test("T01 评审摘要：每位评审者取最新一条未 DISMISSED 的评审；DISMISSED 跳过、后见覆盖前见；PENDING 与未知态不计", () => {
  assert.deepEqual(gh.summarizePullReviews([
    review(1, "ann", "COMMENTED"), review(2, "ann", "APPROVED"), review(3, "bob", "CHANGES_REQUESTED"),
  ]), { approved: 1, changesRequested: 1, commented: 0 }, "同人后见覆盖前见");
  assert.deepEqual(gh.summarizePullReviews([
    review(1, "ann", "APPROVED"), review(2, "ann", "DISMISSED"), review(3, "bob", "COMMENTED"),
  ]), { approved: 1, changesRequested: 0, commented: 1 }, "DISMISSED 跳过：取该评审者最新一条未 DISMISSED 的评审（ann 仍按 APPROVED 计）");
  assert.deepEqual(gh.summarizePullReviews([
    review(1, "ann", "COMMENTED"), review(2, "ann", "APPROVED"), review(3, "ann", "DISMISSED"),
  ]), { approved: 1, changesRequested: 0, commented: 0 }, "DISMISSED 前的最新未 dismissed 结论生效");
  assert.deepEqual(gh.summarizePullReviews([
    review(1, "ann", "PENDING"), review(2, "bob", "APPROVED"), review(3, null, "APPROVED"),
    review(4, "carl", "RESOLVED"), "脏条目", null, 42,
  ]), { approved: 1, changesRequested: 0, commented: 0 }, "PENDING／无主／未知态与脏条目跳过");
  assert.deepEqual(gh.summarizePullReviews([]), { approved: 0, changesRequested: 0, commented: 0 }, "空数组＝全零");
  for (const dirty of [undefined, null, 42, "x", {}]) {
    assert.deepEqual(gh.summarizePullReviews(dirty), { approved: 0, changesRequested: 0, commented: 0 }, "非数组按全零收口");
  }
});

/* ---------------------------------------------------------------- ref 白名单与链接固定目标 */

test("T02 比较页 ref 白名单：常规 ref 放行；..、前导 -/.、空白、控制字符、@、?、#、反斜杠、超长一律拒绝", () => {
  for (const ok of ["main", "feature/x", "v1.0.2", "a-b_c.d", "release/v2", "x".repeat(255)]) {
    assert.equal(gh.compareRefOk(ok), true, "放行 " + ok);
  }
  const bad = ["", "../evil", "a/../b", "x..y", "-flag", ".", ".hidden", "main extra", "main\t", "a\nb",
    "user@host", "a?b", "a#b", "a\\b", "%2e%2e", "分支", "x".repeat(256), 42, null, undefined, {}, [], true];
  for (const item of bad) {
    assert.equal(gh.compareRefOk(item), false, "拒绝 " + JSON.stringify(item));
  }
});

test("T03 链接固定目标：files 恒为常量＋正整数拼装；比较页仅同仓＋双 ref 合法；跨仓／脏 ref／脏输入不出比较页", () => {
  assert.equal(gh.pullEntryLinks(9, { sameRepo: true, baseRef: "main", headRef: "feat/x" }).files,
    WEB + "pull/9/files", "「查看变更」逐字等于常量拼装结果");
  assert.equal(gh.pullEntryLinks(1, { sameRepo: true, baseRef: "a", headRef: "b" }).files,
    WEB + "pull/1/files", "帖号直接进路径（正整数）");
  assert.equal(gh.pullEntryLinks(9, { sameRepo: true, baseRef: "main", headRef: "feat/x" }).compare,
    WEB + "compare/main...feat/x", "比较页＝常量＋过白名单 ref 拼装");
  /* 恶意 ref／URL 反例矩阵：比较页一律 null，「查看变更」仍逐字固定 */
  const hostile = [
    { sameRepo: true, baseRef: "..", headRef: "x" }, { sameRepo: true, baseRef: "x", headRef: "../y" },
    { sameRepo: true, baseRef: "-flag", headRef: "x" }, { sameRepo: true, baseRef: ".hidden", headRef: "x" },
    { sameRepo: true, baseRef: "a b", headRef: "x" }, { sameRepo: true, baseRef: "a?b", headRef: "x" },
    { sameRepo: true, baseRef: "a#b", headRef: "x" }, { sameRepo: true, baseRef: "a@b", headRef: "x" },
    { sameRepo: true, baseRef: "a\\b", headRef: "x" }, { sameRepo: true, baseRef: "x".repeat(256), headRef: "x" },
    { sameRepo: true, baseRef: null, headRef: "x" }, { sameRepo: true, baseRef: 42, headRef: "x" },
  ];
  for (const entry of hostile) {
    const links = gh.pullEntryLinks(9, entry);
    assert.equal(links.compare, null, "脏 ref 无比较页：" + JSON.stringify(entry.baseRef));
    assert.equal(links.files, WEB + "pull/9/files", "「查看变更」不受 ref 影响");
  }
  /* 跨仓 PR（含一侧仓库名不同／repo 缺失的等价形态——sameRepo 不为 true） */
  for (const entry of [{ sameRepo: false, baseRef: "main", headRef: "feat/x" }, { baseRef: "main", headRef: "feat/x" }]) {
    assert.equal(gh.pullEntryLinks(9, entry).compare, null, "跨仓 PR 无比较页");
    assert.equal(gh.pullEntryLinks(9, entry).files, WEB + "pull/9/files", "跨仓 PR 仍给「查看变更」");
  }
  for (const dirty of [null, undefined, 0, -3, 1.5, "9", "x", []]) {
    assert.equal(gh.pullEntryLinks(dirty, { sameRepo: true, baseRef: "a", headRef: "b" }), null, "脏 number 收口 null");
  }
  for (const dirty of [null, undefined, 42, "x", []]) {
    assert.equal(gh.pullEntryLinks(9, dirty), null, "脏 entry 收口 null");
  }
});

test("T04 元数据抽取：白名单数值与两侧仓库名；html_url／diff_url／patch_url 等 URL 字段绝不进入结果", () => {
  const meta = gh.pullEntryMeta(pullDetail(9), { kind: "pull", state: "open", merged: false, draft: false, baseRef: "main", headRef: "feat-9" });
  assert.deepEqual(meta, {
    state: "open", merged: false, draft: false, baseRef: "main", headRef: "feat-9",
    baseRepo: "ByteRax/zcode-token-usage-statusbar", headRepo: "ByteRax/zcode-token-usage-statusbar",
    sameRepo: true, changedFiles: 3, additions: 120, deletions: 40, commits: 5,
  }, "恰为白名单字段（没有任何 URL 字段）");
  assert.deepEqual(Object.keys(meta).filter((k) => /url/i.test(k)), [], "键面零 URL 字段");
  const cross = gh.pullEntryMeta(pullDetail(10, {
    base: { ref: "main", repo: { full_name: "ByteRax/zcode-token-usage-statusbar" } },
    head: { ref: "wip", repo: null },
  }), null);
  assert.equal(cross.headRepo, null, "head.repo 缺失按 null 收口");
  assert.equal(cross.sameRepo, false, "跨仓／缺失侧不同仓");
  const dirty = gh.pullEntryMeta(pullDetail(11, { changed_files: 2.9, additions: -5, deletions: "x", commits: NaN }), undefined);
  assert.equal(dirty.changedFiles, 2, "正小数向下取整");
  assert.equal(dirty.additions, null, "负数不收");
  assert.equal(dirty.deletions, null, "非数值不收");
  assert.equal(dirty.commits, null, "NaN 不收");
  assert.equal(gh.pullEntryMeta(null, null).changedFiles, null, "脏 raw 按全 null 收口不抛");
});

/* ---------------------------------------------------------------- getPullEntry 聚合 */

test("T05 getPullEntry：恰两笔 GET 逐字符（pulls/<n> 与 pulls/<n>/reviews?per_page=100）；entry 白名单＋links 常量拼装", async () => {
  const transport = mockTransport((req) => {
    if (req.path === BASE + "/pulls/9") return { body: pullDetail(9) };
    if (req.path === BASE + "/pulls/9/reviews?per_page=100") {
      return { body: [review(1, "ann", "APPROVED"), review(2, "bob", "COMMENTED")] };
    }
    return { status: 404, body: {} };
  });
  const client = gh.createGithubClient({ transport: transport });
  const out = await client.getPullEntry({ issue: 9 });
  assert.equal(out.ok, true);
  assert.equal(transport.calls.length, 2, "恰两笔请求（PR 详情＋reviews 一页）");
  assert.deepEqual(transport.calls.map((c) => c.method), ["GET", "GET"], "全部 GET（零写端点）");
  assert.equal(transport.calls[0].path, BASE + "/pulls/9", "PR 详情路径逐字符");
  assert.equal(transport.calls[1].path, BASE + "/pulls/9/reviews?per_page=100", "评审路径逐字符（单页 100）");
  assert.equal(out.number, 9);
  assert.equal(out.entry.sameRepo, true);
  assert.deepEqual(out.entry.reviews, { approved: 1, changesRequested: 0, commented: 1 });
  assert.equal(out.links.files, WEB + "pull/9/files");
  assert.equal(out.links.compare, WEB + "compare/main...feat-9");
  assert.ok(typeof out.etag === "string" || out.etag === null, "etag 透传给缓存通道");
});

test("T06 getPullEntry 失败路径：404 透传 not_found；reviews 腿失败原样透传；腿二非数组与腿一非对象按 bad_json 收口；非法输入零请求", async () => {
  const notFound = gh.createGithubClient({ transport: mockTransport(() => ({ status: 404, body: {} })) });
  const miss = await notFound.getPullEntry({ issue: 9 });
  assert.deepEqual({ ok: miss.ok, error: miss.error }, { ok: false, error: "not_found" }, "404 → not_found");

  const reviewFail = gh.createGithubClient({ transport: mockTransport((req) => (
    req.path === BASE + "/pulls/9" ? { body: pullDetail(9) } : { status: 403, headers: { "retry-after": "60" }, body: {} }
  )) });
  const denied = await reviewFail.getPullEntry({ issue: 9 });
  assert.deepEqual({ ok: denied.ok, error: denied.error }, { ok: false, error: "rate_limited" }, "reviews 腿失败整块透传（不降级半截结果）");

  const badShape = gh.createGithubClient({ transport: mockTransport((req) => (
    req.path === BASE + "/pulls/9" ? { body: pullDetail(9) } : { body: { nope: true } }
  )) });
  const badReviews = await badShape.getPullEntry({ issue: 9 });
  assert.deepEqual({ ok: badReviews.ok, error: badReviews.error }, { ok: false, error: "bad_json" }, "reviews 非数组按 bad_json");

  const badPull = gh.createGithubClient({ transport: mockTransport(() => ({ body: "not-an-object" })) });
  const badDetail = await badPull.getPullEntry({ issue: 9 });
  assert.deepEqual({ ok: badDetail.ok, error: badDetail.error }, { ok: false, error: "bad_json" }, "PR 详情非对象按 bad_json");

  const idle = mockTransport(() => { throw new Error("不应发请求"); });
  const strict = gh.createGithubClient({ transport: idle });
  for (const input of [undefined, null, "x", 42, {}, { issue: 0 }, { issue: "9" }, { issue: 9, extra: 1 }, { issue: 9, refresh: true }]) {
    const out = await strict.getPullEntry(input);
    assert.deepEqual({ ok: out.ok, error: out.error }, { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(idle.calls.length, 0, "非法矩阵零请求");
});

test("T07 getPullEntry generation 守卫：发出前已过期零请求；完成时过期整包丢弃为 cancelled", async () => {
  const generation = gh.createGeneration();
  const token = generation.next();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const paths = [];
  const json = (body) => ({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(body)) });
  const transport = (req) => {
    paths.push(req.path);
    if (req.path === BASE + "/pulls/9") return gate.then(() => json(pullDetail(9)));   /* 挂起：手工放行 */
    return Promise.resolve(json([]));
  };
  const client = gh.createGithubClient({ transport: transport });
  const pending = client.getPullEntry({ issue: 9, generation: token });
  await new Promise((r) => setImmediate(r));
  assert.equal(paths.length, 1, "已发出（在途）");
  generation.next();   /* 切帖：旧代作废 */
  release();
  const late = await pending;
  assert.deepEqual(late, { ok: false, error: "cancelled" }, "完成时过期整包丢弃");
  const gen2 = gh.createGeneration();
  const stale = gen2.next();
  gen2.next();   /* 同一发生器里被新代作废（守卫按令牌自证的 isCurrent 判过期） */
  const idle = mockTransport(() => { throw new Error("不应发请求"); });
  const early = await gh.createGithubClient({ transport: idle }).getPullEntry({ issue: 9, generation: stale });
  assert.deepEqual(early, { ok: false, error: "cancelled" }, "发出前已过期零请求");
  assert.equal(idle.calls.length, 0, "零请求");
});

/* ---------------------------------------------------------------- 静态守卫 */

test("T08 静态守卫：客户端零写动词字样（fork／POST／PUT／PATCH／DELETE／-X）；读链仅 GET 由 request 管线统一收口", () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  for (const banned of ["fork", '"POST"', "'POST'", '"PUT"', "'PUT'", '"PATCH"', "'PATCH'", '"DELETE"', "'DELETE'", "-X ", "method: \"POST\""]) {
    assert.ok(!source.includes(banned), "community-github.cjs 不得出现 " + banned);
  }
  assert.equal((source.match(/method: "GET"/g) || []).length >= 1, true, "transport 请求恒为 GET 字面量");
  assert.equal(typeof gh.createGithubClient({ transport: mockTransport(() => ({ body: {} })) }).getPullEntry, "function", "client.getPullEntry 在场");
  assert.equal(typeof gh.pullEntryMeta, "function");
  assert.equal(typeof gh.pullEntryLinks, "function");
  assert.equal(typeof gh.summarizePullReviews, "function");
  assert.equal(typeof gh.compareRefOk, "function");
});
