"use strict";
/* tests/extension-community-tools.test.cjs —— 社区讨论扩展侧工具层（T020；plugins/zcode-token-usage-statusbar/
 * extension-community.cjs 的视图工具接线，契约 §6／§6.1／§6.2）。
 * 夹具：可编程假 transport（community-github 的注入点）＋可编程假 execFile（community-auth／community-write 的
 * 注入点）＋假时钟；缓存与草稿用临时目录真写真读；宿主 ctx 为假注册表。零真实网络、零真实 gh。
 * 锁定：入参严格化与 confirmed 门、读链三态（缓存新鲜即回／过期即回不发网络／refresh 发网络）、同键在途共享、
 * 切帖换代丢弃、翻页不换代、车道互不误伤、跨实例共享不误伤、实例关闭的在途处置、失败回退缓存并带恢复提示、
 * 断网与限流只按 kind 区分、读写预算分开、分类归一互斥、登录／写入／核对／Reaction／草稿／状态／偏好 CAS 的
 * 透传形状、身份隔离、停用后的服务重建、以及页面分片调用的工具名必须在工具集内。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const SRC = path.resolve(__dirname, "..", "src", "community-view");
const { createCommunityMount } = require(path.join(PLUGIN, "extension-community.cjs"));

const BASE = "/repos/ByteRax/zcode-token-usage-statusbar";
const T0 = 1766800000000;
const WEB = "https://github.com/ByteRax/zcode-token-usage-statusbar/";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-tools-"));
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

const settle = async (n) => { for (let i = 0; i < (n || 6); i += 1) await new Promise((r) => setImmediate(r)); };
const json = (body, headers, status) => ({ status: status === undefined ? 200 : status, headers: headers || {}, body: Buffer.from(JSON.stringify(body)) });
const linkHeader = (last) => ({ link: "<https://api.github.com" + BASE + "/issues?state=all&sort=updated&direction=desc&page=2&per_page=50>; rel=\"next\", <https://api.github.com" + BASE + "/issues?state=all&sort=updated&direction=desc&page=" + last + "&per_page=50>; rel=\"last\"" });

function rawIssue(number, over) {
  return Object.assign({
    id: number * 10, number, title: "post " + number, state: "open",
    user: { login: "u" + number, avatar_url: "https://avatars.githubusercontent.com/u/" + number + "?v=4" },
    labels: [{ name: "bug" }], comments: 0, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
    closed_at: null, body: "body " + number, draft: false,
  }, over || {});
}
const rawPR = (number, over) => rawIssue(number, Object.assign({ pull_request: { merged_at: null, url: "https://api.github.com/repos/ByteRax/x/pulls/" + number } }, over || {}));
const API_ISSUE_URL = "https://api." + "github.com/repos/ByteRax/zcode-token-usage-statusbar/issues/";
const rawComment = (id, login, body, issue) => ({
  id, user: { login, avatar_url: null }, body, created_at: "2026-01-03T00:00:00Z", updated_at: "2026-01-03T00:00:00Z",
  html_url: WEB + "issues/" + issue + "#issuecomment-" + id,
  issue_url: issue === undefined ? undefined : API_ISSUE_URL + issue,
});
const ghError = (code, extra) => Object.assign(new Error("gh exited " + code), { code }, extra || {});

/* 可编程假 transport：handler(req, index) → 响应／Promise；calls 记录 { method, path, headers }。 */
function fakeTransport() {
  const calls = [];
  let handler = null;
  const fn = (req) => {
    /* T061：增记 url／body（community-oauth 的传输契约带绝对 URL 与表单体）；github 链字段不变 */
    calls.push({ method: req.method, path: req.path, headers: req.headers, url: req.url, body: req.body });
    return Promise.resolve().then(() => handler(req, calls.length));
  };
  fn.calls = calls;
  fn.setHandler = (h) => { handler = h; };
  return fn;
}
/* 可编程假 execFile：responder(call, index) → { stdout, stderr, error } 或 { hang: true }（手工放行）。 */
function fakeGh() {
  const calls = [];
  const pending = [];
  let responder = null;
  const fn = (cmd, args, opts, cb) => {
    const call = { cmd, args: args.slice(), opts: Object.assign({}, opts) };
    calls.push(call);
    const outcome = responder ? responder(call, calls.length) || {} : {};
    if (outcome.hang === true) { pending.push({ call, cb }); return; }
    setImmediate(() => cb(outcome.error || null, outcome.stdout == null ? "" : outcome.stdout, outcome.stderr == null ? "" : outcome.stderr));
  };
  fn.calls = calls;
  fn.pending = pending;
  fn.setResponder = (r) => { responder = r; };
  fn.release = (i, outcome) => {
    const item = pending.splice(i === undefined ? 0 : i, 1)[0];
    const out = outcome || {};
    item.cb(out.error || null, out.stdout == null ? "" : out.stdout, out.stderr == null ? "" : out.stderr);
  };
  return fn;
}

function makeEnv(opts) {
  const o = opts || {};
  const dataPath = o.noData ? "" : fs.mkdtempSync(path.join(TMP, "data-"));
  const tmpDir = fs.mkdtempSync(path.join(TMP, "gh-"));
  const clock = { t: T0 };
  const net = fakeTransport();
  const gh = fakeGh();
  const state = { changed: [], def: null, registrations: 0, disposed: 0 };
  const ctx = {
    extension: { id: "p", path: PLUGIN, dataPath },
    log: { info() {}, warn() {}, error() {} },
    views: {
      register(id, def) { state.def = def; state.registrations += 1; return { dispose() { state.disposed += 1; } }; },
      async open() {},
    },
  };
  const oauthNet = fakeTransport();   // T061：community-oauth 的注入点（缺省 transport 契约同款假件）
  const deps = {
    transport: net, execFile: gh, now: () => clock.t, tmpDir,
    /* gh 可执行文件解析器（community-auth 的 createGhResolver）的确定性注入：空 PATH＋stat 恒落空
     * → 解析不到，子进程首参保持字面量 gh（既有断言不变）；解析命中场景见专项用例。 */
    env: { PATH: "" },
    platform: "darwin",   /* 夹具的假 fs 登记的是 POSIX 路径（/usr/local/bin/gh）：解析器按 darwin 求值，Windows 上不去找 gh.exe */
    fs: { statSync() { const e = new Error("fixture: fs 探针恒落空"); e.code = "ENOENT"; throw e; } },
    oauthTransport: oauthNet,
    onPreferencesChanged(projection) { state.changed.push(projection); },
  };
  if (o.search) { deps.githubClient = fakeSearchClient(net, () => clock.t); state.searchClient = deps.githubClient; }
  if (o.noSearchEndpoint) { deps.githubClient = searchlessClient(net, () => clock.t); }
  if (o.ghFs) { deps.fs = o.ghFs; deps.env = o.ghEnv || { PATH: "" }; }   // gh 路径解析器专项：注入命中/落空可编程的假 fs
  const mount = createCommunityMount(ctx, deps);
  const view = () => ({ onDidClose(fn) { this.close = fn; } });
  const call = (v) => ({ view: v });
  const openView = async (v) => { await mount.activate(); state.def.onDidOpen(v); return v; };
  return { mount, tools: mount.tools, clock, net, gh, oauthNet, state, ctx, dataPath, tmpDir, view, call, openView };
}

/* 已连接身份（gh api user → alice）。 */
function connectEnv(env, login) {
  env.gh.setResponder((call) => {
    if (call.args.join(" ") === "api user") return { stdout: JSON.stringify({ login: login || "alice", id: 7, avatar_url: "https://avatars.githubusercontent.com/u/7?v=4" }) };
    return {};
  });
  return env.tools.community_login.run({ action: "connect", confirmed: true });
}

const keysOf = (obj) => Object.keys(obj).sort();

/* ======================================================================
 * 一、入参严格化与 confirmed 门
 * ====================================================================== */
test("读工具入参：多余键／错类型／越界一律 invalid_input 且零请求", async () => {
  const env = makeEnv();
  const cases = [
    ["community_list", { extra: 1 }], ["community_list", { state: "draft" }], ["community_list", { sort: "id" }], ["community_list", { page: 0 }],
    ["community_list", { page: 501 }], ["community_list", { perPage: 30 }], ["community_list", { refresh: "yes" }], ["community_list", "all"], ["community_list", null],
    ["community_detail", {}], ["community_detail", { issue: 0 }], ["community_detail", { issue: "7" }], ["community_detail", { issue: 7, url: "https://evil" }],
    ["community_detail", { issue: 7, withComments: "true" }], ["community_detail", { issue: 7, commentsPage: 501 }],
    ["community_comments", { issue: 7, perPage: 100.5 }], ["community_comments", { page: 2 }],
    ["community_activity", { limit: 0 }], ["community_activity", { limit: 101 }], ["community_activity", { limit: 10, issue: 7 }],
    ["community_counts", { extra: 1 }], ["community_counts", { refresh: true }],
    ["community_comment_verify", { issue: 7, body: "x", since: "2026-01-01T00:00:00Z", confirmed: true }],
    ["community_reaction_list", {}], ["community_reaction_list", { issue: 7, commentId: 8 }], ["community_reaction_list", { issue: 7, content: "+1" }],
    ["community_reaction_add", { issue: 7, content: "+1" }],
    ["community_reaction_drop", { reactionId: 8 }],
    ["community_status", { busy: true }], ["community_status", "x"],
    ["community_draft_get", {}], ["community_draft_get", { key: "new", identityKey: "user:bob" }], ["community_draft_get", { key: "../x" }],
    ["community_draft_set", { key: "new", title: "t" }], ["community_draft_set", { key: "new", title: "t", body: "b", identityKey: "user:bob" }],
    ["community_draft_drop", { key: "new", identityKey: "guest" }],
  ];
  for (const [name, input] of cases) {
    const out = await env.tools[name].run(input, env.call(env.view()));
    assert.deepEqual(out, { ok: false, error: "invalid_input" }, name + " " + JSON.stringify(input));
  }
  assert.equal(env.net.calls.length, 0, "零网络请求");
  assert.equal(env.gh.calls.length, 0, "零 gh 调用");
});

test("写工具 confirmed 门：缺省或非 true 一律 invalid_input，零 gh 调用、零写预算消耗", async () => {
  const env = makeEnv();
  await connectEnv(env);
  const before = env.gh.calls.length;
  for (const [name, input] of [
    ["community_topic", { title: "t" }], ["community_topic", { title: "t", confirmed: false }], ["community_topic", { title: "t", confirmed: 1 }],
    ["community_comment", { issue: 7, body: "b" }], ["community_comment", { issue: 7, body: "b", confirmed: "true" }],
    ["community_reaction_add", { issue: 7, content: "+1", confirmed: 0 }], ["community_reaction", { issue: 7, content: "+1" }],
    ["community_reaction_drop", { reactionId: 9, confirmed: null }],
    ["community_login", { action: "connect" }], ["community_login", { action: "login", confirmed: true }], ["community_login", { action: 42, confirmed: true }],
    ["community_settings", { expectedRevision: 0, sidebarVisible: true }], ["community_settings", { expectedRevision: 0, sidebarVisible: "true", confirmed: true }],
  ]) {
    const out = await env.tools[name].run(input);
    assert.deepEqual(out, { ok: false, error: "invalid_input" }, name + " " + JSON.stringify(input));
  }
  assert.equal(env.gh.calls.length, before, "一次 gh 都不调");
  /* C51：connect／oauth start 不占写预算——连发 11 次全部放行（无预算闸），写预算保持满额供发布用 */
  for (let i = 0; i < 10; i += 1) {
    const out = await env.tools.community_login.run({ action: "connect", confirmed: true });
    assert.equal(out.ok, true, "第 " + (i + 2) + " 次 connect 放行（连接不占写预算）");
  }
});

/* ======================================================================
 * 二、读链形态与缓存
 * ====================================================================== */
test("列表首次取数：路径逐字符固定、条目带 kind／status／merged 归一字段、顶层形状与 Link 头分页", async () => {
  const env = makeEnv();
  env.net.setHandler(() => json([rawIssue(1), rawPR(2, { state: "closed", pull_request: { merged_at: "2026-01-05T00:00:00Z" } })], linkHeader(3)));
  const out = await env.tools.community_list.run({}, env.call(env.view()));
  assert.equal(env.net.calls.length, 1);
  assert.equal(env.net.calls[0].path, BASE + "/issues?state=all&sort=updated&direction=desc&page=1&per_page=50");
  assert.equal(out.ok, true);
  assert.equal(out.source, "network");
  assert.equal(out.fresh, true);
  assert.equal(out.fetchedAt, new Date(T0).toISOString(), "fetchedAt 取注入时钟");
  assert.deepEqual({ page: out.page, perPage: out.perPage, hasNext: out.hasNext, totalPages: out.totalPages, stoppedEarly: out.stoppedEarly, truncated: out.truncated, prLookupsTruncated: out.prLookupsTruncated },
    { page: 1, perPage: 50, hasNext: true, totalPages: 3, stoppedEarly: false, truncated: false, prLookupsTruncated: false });
  assert.deepEqual(out.items.map((i) => [i.number, i.kind, i.status, i.merged]), [[1, "issue", "open", null], [2, "pull", "merged", true]]);
  assert.deepEqual(keysOf(out.items[0]), ["authorAssociation", "closed_at", "comments", "created_at", "draft", "kind", "labelColors", "labels", "merged", "number", "pull_request", "state", "status", "title", "updated_at", "user", "userAvatar"]);
  assert.equal(out.items[0].user, "u1");
  assert.equal(out.rateLimit, null, "无响应头时为 null");
  /* 显式入参映射到查询串 */
  await env.clockAdvance;
  env.clock.t += 2000;
  env.net.setHandler(() => json([]));
  await env.tools.community_list.run({ state: "closed", sort: "created", page: 2, perPage: 25 }, env.call(env.view()));
  assert.equal(env.net.calls[1].path, BASE + "/issues?state=closed&sort=created&direction=desc&page=2&per_page=25");
});

test("缓存三态（A1 重验证）：新鲜命中零网络；过期条目非 refresh 读也走条件请求重验证；失败回退缓存带 degraded；304 续新鲜窗", async () => {
  const env = makeEnv();
  env.net.setHandler(() => json([rawIssue(1)], { etag: '"v1"' }));
  const view = env.view();
  const first = await env.tools.community_list.run({}, env.call(view));
  assert.equal(first.source, "network");
  const hit = await env.tools.community_list.run({}, env.call(view));
  assert.equal(env.net.calls.length, 1, "新鲜命中零网络");
  assert.equal(hit.source, "cache");
  assert.equal(hit.fresh, true);
  assert.equal(hit.fetchedAt, new Date(T0).toISOString());
  assert.equal(hit.degraded, undefined);
  assert.deepEqual(hit.items, first.items, "缓存数据与网络结果同款");
  env.clock.t += 11 * 60 * 1000;                                  // 过 TTL（10 分钟）
  /* A1：过期条目的非 refresh 读＝条件重验证（If-None-Match 锚），200 覆盖 */
  env.net.setHandler((req, i) => {
    assert.equal(req.headers["If-None-Match"], '"v1"', "过期重验证带条件请求锚");
    return json([rawIssue(1), rawIssue(2)]);
  });
  const stale = await env.tools.community_list.run({}, env.call(view));
  assert.equal(env.net.calls.length, 2, "过期条目非 refresh 读发一次条件请求");
  assert.equal(stale.source, "network", "200 覆盖");
  assert.equal(stale.fresh, true);
  assert.equal(stale.items.length, 2);
  const again = await env.tools.community_list.run({}, env.call(view));
  assert.equal(env.net.calls.length, 2, "重验证后新鲜命中零网络");
  assert.equal(again.source, "cache");
  assert.equal(again.fresh, true);
  assert.equal(again.items.length, 2, "重验证后的缓存已更新");

  /* 过期＋304：续新鲜窗计 unchanged，数据不覆盖 */
  env.clock.t += 11 * 60 * 1000;
  env.net.setHandler(() => ({ status: 304, headers: {}, body: Buffer.from("") }));
  const notMod = await env.tools.community_list.run({}, env.call(view));
  assert.equal(env.net.calls.length, 3, "过期条目重验证第二笔");
  assert.equal(notMod.ok, true);
  assert.equal(notMod.unchanged, true, "304 回包带 unchanged 标记");
  assert.equal(notMod.source, "cache");
  assert.equal(notMod.fresh, true, "304 续新鲜窗");
  assert.equal(notMod.items.length, 2, "304 不覆盖数据");

  /* 过期＋失败：回退缓存并带 degraded（保留数据与恢复提示） */
  env.clock.t += 11 * 60 * 1000;
  env.net.setHandler(() => ({ status: 500, headers: {}, body: Buffer.from("{}") }));
  const degraded = await env.tools.community_list.run({}, env.call(view));
  assert.equal(env.net.calls.length, 4, "过期条目重验证第三笔");
  assert.equal(degraded.ok, true, "失败回退缓存仍 ok:true");
  assert.equal(degraded.source, "cache");
  assert.equal(degraded.fresh, false);
  assert.equal(degraded.items.length, 2, "失败不覆盖缓存数据");
  assert.deepEqual({ error: degraded.degraded.error, kind: degraded.degraded.kind }, { error: "server_error", kind: "server" }, "degraded 带分类失败负载");
});

test("A1 退避窗口：上次刷新失败的 retryAt 未到时，过期条目的非 refresh 读零请求直回缓存降级", async () => {
  const env = makeEnv();
  env.net.setHandler(() => json([rawIssue(1)], { etag: '"v1"' }));
  const view = env.view();
  await env.tools.community_list.run({}, env.call(view));
  env.clock.t += 11 * 60 * 1000;
  env.net.setHandler(() => ({ status: 429, headers: { "retry-after": "120" }, body: Buffer.from("{}") }));
  const failed = await env.tools.community_list.run({}, env.call(view));
  assert.equal(failed.ok, true, "限流失败回退缓存");
  assert.equal(failed.degraded.kind, "limited");
  const backoff = await env.tools.community_list.run({}, env.call(view));
  assert.equal(env.net.calls.length, 2, "退避窗口内零请求（首笔限流 + 本笔零新增）");
  assert.equal(backoff.source, "cache");
  assert.equal(backoff.fresh, false);
  assert.equal(backoff.degraded.kind, "limited", "降级负载带限流恢复提示");
});

test("A2 写后失效：写成功按身份定向失效（评论→comments:<n>:*/topic:<n>/list/counts；建话题→list/counts；表情→定向+list）；失败写不失效；缓存缺席静默跳过", async () => {
  const env = makeEnv();
  const view = env.view();
  await connectEnv(env);
  env.net.setHandler((req) => {
    const p = req.path;
    if (p.indexOf(BASE + "/issues/7/comments") === 0) return json([rawComment(31, "bob", "early", 7)], { etag: '"cv1"' });
    if (p.indexOf(BASE + "/issues/7") === 0) return json(rawIssue(7), { etag: '"tv1"' });
    if (p.indexOf("/search/issues?") >= 0) return countsOk(3);
    return json([rawIssue(7)], { etag: '"lv1"' });
  });
  /* 预热四类缓存（list／topic:7／comments:7／counts），全部新鲜；随后同参读零网络。 */
  await env.tools.community_list.run({}, env.call(view));
  await env.tools.community_detail.run({ issue: 7 }, env.call(view));
  await env.tools.community_comments.run({ issue: 7 }, env.call(view));
  await env.tools.community_counts.run({}, env.call(view));
  const seeded = env.net.calls.length;
  await env.tools.community_list.run({}, env.call(view));
  await env.tools.community_detail.run({ issue: 7 }, env.call(view));
  await env.tools.community_comments.run({ issue: 7 }, env.call(view));
  await env.tools.community_counts.run({}, env.call(view));
  assert.equal(env.net.calls.length, seeded, "预热后新鲜命中零网络");

  env.gh.setResponder((call) => {
    const args = call.args;
    /* gh CLI 的 argv 无前导斜杠（BASE 是 transport 的 HTTP 路径，repo 参数常量为无斜杠形态）。 */
    if (args[1] === "repos/ByteRax/zcode-token-usage-statusbar/issues/7/comments" && args[2] === "-X") return { stdout: JSON.stringify({ id: 91, html_url: WEB + "issues/7#issuecomment-91" }) };
    if (args[1] === "repos/ByteRax/zcode-token-usage-statusbar/issues/7/reactions" && args[2] === "-X") return { stdout: JSON.stringify({ id: 555, content: "+1" }) };
    if (args[1] === "repos/ByteRax/zcode-token-usage-statusbar/issues" && args[2] === "-X") return { stdout: JSON.stringify({ number: 9, html_url: WEB + "issues/9" }) };
    return {};
  });

  /* 发评论成功 → comments:7:*／topic:7／list:*（＋mine:commented:*）失效（任务口径：counts 只在
   * 建话题时清——分段计数只由 issue/pr 的开合态决定，评论不改变它）；对齐参考
   * invalidateLoungeCachesAfterWrite：对帖 n 的写清该帖 thread 缓存与 index。 */
  const posted = await env.tools.community_comment.run({ issue: 7, body: "new reply body", confirmed: true });
  assert.equal(posted.ok, true, JSON.stringify(posted));
  const afterComment = env.net.calls.length;
  assert.equal((await env.tools.community_list.run({}, env.call(view))).source, "network", "list:* 已失效（对帖 n 的写清列表）");
  assert.equal((await env.tools.community_detail.run({ issue: 7 }, env.call(view))).source, "network", "topic:7 已失效");
  assert.equal((await env.tools.community_comments.run({ issue: 7 }, env.call(view))).source, "network", "comments:7:* 已失效");
  assert.equal((await env.tools.community_counts.run({}, env.call(view))).source, "cache", "counts 不在评论失效面（TTL 内零网络）");
  assert.equal(env.net.calls.length - afterComment, 1 + 1 + 1 + 0, "失效后恰回源三类（counts 零回源）");

  /* 失败写不失效：列表回新鲜缓存；gh 非零退出的写失败后零回源。 */
  await env.tools.community_list.run({}, env.call(view));
  const fresh = env.net.calls.length;
  env.gh.setResponder(() => ({ error: ghError(1), stderr: "HTTP 500 Internal Server Error" }));
  const failed = await env.tools.community_comment.run({ issue: 7, body: "another reply body", confirmed: true });
  assert.equal(failed.ok, false);
  assert.equal((await env.tools.community_list.run({}, env.call(view))).source, "cache", "失败写不失效缓存");
  assert.equal(env.net.calls.length, fresh, "失败写零回源");
  env.gh.setResponder((call) => {
    const args = call.args;
    if (args[1] === "repos/ByteRax/zcode-token-usage-statusbar/issues/7/comments" && args[2] === "-X") return { stdout: JSON.stringify({ id: 92, html_url: WEB + "issues/7#issuecomment-92" }) };
    if (args[1] === "repos/ByteRax/zcode-token-usage-statusbar/issues/7/reactions" && args[2] === "-X") return { stdout: JSON.stringify({ id: 556, content: "+1" }) };
    if (args[1] === "repos/ByteRax/zcode-token-usage-statusbar/issues" && args[2] === "-X") return { stdout: JSON.stringify({ number: 9, html_url: WEB + "issues/9" }) };
    return {};
  });

  /* 表情成功（已知帖号）→ 定向 comments:7/topic:7＋list 失效（本笔只观测列表回源一笔）。 */
  const reacted = await env.tools.community_reaction_add.run({ issue: 7, content: "+1", confirmed: true });
  assert.equal(reacted.ok, true);
  assert.equal((await env.tools.community_list.run({}, env.call(view))).source, "network", "表情写清 list:*");
  assert.equal(env.net.calls.length, fresh + 1, "表情写后仅列表回源一笔");

  /* 建话题成功 → list:*＋counts（＋mine:created:*）。 */
  const created = await env.tools.community_topic.run({ title: "brand new topic title", body: "brand new body text", confirmed: true });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal((await env.tools.community_list.run({}, env.call(view))).source, "network", "建话题清 list:*");
  assert.equal((await env.tools.community_counts.run({}, env.call(view))).source, "network", "建话题清 counts");
});

/* ======================================================================
 * 二b、分段计数（SPEC2 §5 community_counts）
 * 2026-12-28 真机口径：计数改读 4 笔 /search/issues 的 total_count（GitHub 的 issues 列表端点
 * 在结果集大时 Link 只给 rel="next"、不给 last，旧「末页页码＝总数」在真机落成 1），走 search 桶。
 * ====================================================================== */
const COUNTS_PATHS = ["type:issue", "type:issue is:open", "type:pr", "type:pr is:open"]
  .map((q) => "/search/issues?q=" + encodeURIComponent("repo:ByteRax/zcode-token-usage-statusbar " + q) + "&page=1&per_page=1");
const countsOk = (n) => json({ total_count: n, incomplete_results: false, items: [] });

test("分段计数：4 笔 /search/issues 常量路径逐字固定且串行；total_count 派生五段；回包形状 source=network", async () => {
  const env = makeEnv();
  env.net.setHandler((req) => {
    switch (req.path) {
      case COUNTS_PATHS[0]: return countsOk(590);
      case COUNTS_PATHS[1]: return countsOk(4);
      case COUNTS_PATHS[2]: return countsOk(349);
      case COUNTS_PATHS[3]: return countsOk(3);
      default: throw new Error("unexpected " + req.path);
    }
  });
  const out = await env.tools.community_counts.run({}, env.call(env.view()));
  assert.equal(env.net.calls.length, 4);
  assert.deepEqual(env.net.calls.map((c) => c.path), COUNTS_PATHS);
  assert.equal(env.net.calls[0].path,
    "/search/issues?q=repo%3AByteRax%2Fzcode-token-usage-statusbar%20type%3Aissue&page=1&per_page=1",
    "首笔逐字：仓库限定由常量前置并整体编码");
  assert.equal(out.ok, true);
  assert.equal(out.source, "network");
  assert.equal(out.fresh, true);
  assert.equal(out.fetchedAt, new Date(T0).toISOString());
  assert.deepEqual(out.counts, { all: 939, issues: 590, prs: 349, open: 7, closed: 932 },
    "all=issues+prs、open=issue open+pr open、closed=all−open");
  assert.deepEqual(Object.keys(out.counts).sort(), ["all", "closed", "issues", "open", "prs"]);
  assert.equal(out.rateLimit, null, "无响应头时为 null");
});

test("分段计数缓存：TTL 10 分钟内 source=cache 零网络；过期同调用自然重取并覆盖；身份切换不串桶", async () => {
  const env = makeEnv();
  env.net.setHandler((req) => {
    if (req.path === COUNTS_PATHS[0]) return countsOk(7);
    return countsOk(0);
  });
  const view = env.view();
  const first = await env.tools.community_counts.run({}, env.call(view));
  assert.equal(first.source, "network");
  assert.equal(first.counts.all, 7);
  const hit = await env.tools.community_counts.run({}, env.call(view));
  assert.equal(env.net.calls.length, 4, "TTL 内零网络（首笔 4 笔之后不再新增）");
  assert.equal(hit.source, "cache");
  assert.equal(hit.fresh, true);
  assert.deepEqual(hit.counts, first.counts);
  env.clock.t += 10 * 60 * 1000 + 1;   // 过 TTL（10 分钟）
  env.net.setHandler((req) => {
    if (req.path === COUNTS_PATHS[0]) return countsOk(9);
    return countsOk(0);
  });
  const refreshed = await env.tools.community_counts.run({}, env.call(view));
  assert.equal(env.net.calls.length, 8, "过期后同一无参调用自然重取（页面无需 refresh 语义）");
  assert.equal(refreshed.source, "network");
  assert.equal(refreshed.counts.all, 9);
  const hit2 = await env.tools.community_counts.run({}, env.call(view));
  assert.equal(hit2.source, "cache");
  assert.equal(hit2.counts.all, 9, "重取后缓存已覆盖");
  /* 身份分桶：guest 取过的数不串给登录身份（登录后同键回网络） */
  env.clock.t += 60 * 1000;
  env.gh.setResponder((call) => {
    if (call.args.join(" ") === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    return {};
  });
  const linked = await env.tools.community_login.run({ action: "connect", confirmed: true }, env.call(view));
  assert.equal(linked.ok, true);
  env.net.setHandler((req) => {
    if (req.path === COUNTS_PATHS[0]) return countsOk(11);
    return countsOk(0);
  });
  const asUser = await env.tools.community_counts.run({}, env.call(view));
  await settle();
  assert.equal(asUser.source, "network", "登录身份不命中 guest 桶");
  assert.equal(asUser.counts.all, 11);
});

test("分段计数失败：任一笔失败整体失败不半截；无缓存回失败负载；有缓存过期重取失败回 degraded 缓存", async () => {
  const env = makeEnv();
  env.net.setHandler((req) => {
    if (req.path === COUNTS_PATHS[2]) return json({ message: "boom" }, {}, 500);
    return countsOk(0);
  });
  const failed = await env.tools.community_counts.run({}, env.call(env.view()));
  assert.deepEqual({ ok: failed.ok, error: failed.error, kind: failed.kind, retryable: failed.retryable },
    { ok: false, error: "server_error", kind: "server", retryable: true });
  assert.equal(env.net.calls.length, 3, "第 3 笔失败即停（不半截）");
  assert.equal(failed.counts, undefined, "失败不造部分计数");
  assert.equal(failed.source, undefined);

  const env2 = makeEnv();
  env2.net.setHandler((req) => {
    if (req.path === COUNTS_PATHS[0]) return countsOk(5);
    return countsOk(0);
  });
  const okFirst = await env2.tools.community_counts.run({}, env2.call(env2.view()));
  assert.equal(okFirst.ok, true);
  env2.net.setHandler(() => { throw new Error("socket hang up"); });
  env2.clock.t += 11 * 60 * 1000;   // 过 TTL：过期重取路径，失败回退缓存
  const degraded = await env2.tools.community_counts.run({}, env2.call(env2.view()));
  assert.equal(degraded.ok, true, "失败且缓存有数据 → 缓存保留");
  assert.equal(degraded.source, "cache");
  assert.equal(degraded.fresh, false);
  assert.deepEqual(degraded.counts, okFirst.counts);
  assert.equal(degraded.degraded.kind, "offline");
  assert.equal(degraded.degraded.error, "network");
});

test("分段计数预算退回：search 桶（与全仓搜索共用，10 次/分钟）耗尽 → busy＋kind=limited＋retryAt/retryText，页面续等重发口径（游客；带身份免扣桶见下例）", async () => {
  const env = makeEnv();   /* 游客：桶只管匿名流量（2026-12-28 对齐参考）；带身份读不扣桶，抽干须发生在游客态 */
  env.net.setHandler((req) => {
    if (req.path === COUNTS_PATHS[0]) return countsOk(3);
    if (req.path === BASE + "/issues/1") return json(rawIssue(1));
    return countsOk(0);
  });
  /* 先用全仓搜索把 search 桶抽干（10 枚）；counts 有 TTL 缓存，先取会在第二次命中缓存绕过闸门 */
  for (let i = 0; i < 10; i += 1) {
    const found = await env.tools.community_search.run({ q: "q" + i }, env.call(env.view()));
    assert.equal(found.ok, true, "第 " + (i + 1) + " 次搜索在配额内");
  }
  await env.tools.community_detail.run({ issue: 1 }, env.call(env.view()));       // 读桶 1 枚（与 search 桶无关）
  /* 不推进时钟：search 桶零滴灌 → 首次取计数撞本地预算 */
  const busy = await env.tools.community_counts.run({}, env.call(env.view()));
  assert.deepEqual({ ok: busy.ok, error: busy.error, kind: busy.kind, retryable: busy.retryable },
    { ok: false, error: "busy", kind: "limited", retryable: true });
  assert.equal(typeof busy.retryAt, "string", "带下一次允许时刻（ISO）");
  assert.equal(typeof busy.retryText, "object");
  assert.equal(env.net.calls.length, 11, "预算拒绝零请求（10 搜索＋1 详情）");
});

test("分段计数自动鉴权：游客＋gh 已登录 → 首笔带 Bearer；community_status 仍零 gh；回包零令牌形态", async () => {
  const env = makeEnv();
  env.gh.setResponder(ghTokenResponder(GH_READ_TOKEN));
  env.net.setHandler((req) => {
    if (req.path === COUNTS_PATHS[0]) return countsOk(6);
    return countsOk(0);
  });
  const out = await env.tools.community_counts.run({}, env.call(env.view()));
  await settle();
  assert.equal(out.ok, true);
  assert.equal(env.net.calls[0].headers.Authorization, "Bearer " + GH_READ_TOKEN, "自动接入后计数读带账号令牌");
  const ghBeforeStatus = env.gh.calls.length;
  const snap = await env.tools.community_status.run({}, env.call(env.view()));
  assert.equal(snap.auth, "connected");
  assert.equal(snap.identityKey, "user:alice");
  assert.equal(env.gh.calls.length, ghBeforeStatus, "community_status 零 gh");
  assert.equal(JSON.stringify(out).includes(GH_READ_TOKEN), false, "回包零令牌形态");
  /* 身份桶：user:alice 桶缓存命中（首笔 4 笔之后零新增请求） */
  const cached = await env.tools.community_counts.run({}, env.call(env.view()));
  assert.equal(cached.source, "cache");
  assert.equal(env.net.calls.length, 4);
  assert.deepEqual(cached.counts, out.counts);
});

test("分类矩阵：混合 fixture 里开放／关闭／合并互斥不重复；closed 不等于 merged；分类零额外请求", async () => {
  const env = makeEnv();
  env.net.setHandler((req) => {
    if (req.path !== BASE + "/issues?state=all&sort=updated&direction=desc&page=1&per_page=50") throw new Error("unexpected " + req.path);
    return json([
      rawIssue(1),                                                         // issue 开放
      rawIssue(2, { state: "closed", closed_at: "2026-01-04T00:00:00Z" }), // issue 关闭
      rawPR(3),                                                            // PR 开放
      rawPR(4, { draft: true }),                                           // PR 草稿（开放）
      rawPR(5, { state: "closed", pull_request: { merged_at: "2026-01-05T00:00:00Z" } }),                 // PR 已合并
      rawPR(6, { state: "closed", pull_request: { url: "https://api.github.com/repos/ByteRax/x/pulls/6" } }), // 已关且缺 merged_at：摘要归一为 null → 关闭未合并
      rawIssue(7, { state: "closed" }),                                    // 另一条已关 issue
    ]);
  });
  const out = await env.tools.community_list.run({}, env.call(env.view()));
  const byNumber = new Map(out.items.map((i) => [i.number, i]));
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((n) => [byNumber.get(n).kind, byNumber.get(n).status]), [
    ["issue", "open"], ["issue", "closed"], ["pull", "open"], ["pull", "open"], ["pull", "merged"], ["pull", "closed"], ["issue", "closed"],
  ]);
  assert.equal(byNumber.get(4).draft, true, "草稿标记保留");
  assert.equal(byNumber.get(5).merged, true);
  assert.equal(byNumber.get(6).merged, false, "关闭不等于合并");
  const counts = { open: 0, closed: 0, merged: 0 };
  for (const item of out.items) {
    assert.ok(["open", "closed", "merged", "unknown"].indexOf(item.status) >= 0);
    if (item.status in counts) counts[item.status] += 1;   // 每条至多计入一类
  }
  assert.deepEqual(counts, { open: 3, closed: 3, merged: 1 }, "7 条可判定：开放＋关闭＋合并＝7，无一重复");
  assert.equal(out.prLookupsTruncated, false);
  assert.deepEqual(env.net.calls.map((c) => c.path), [BASE + "/issues?state=all&sort=updated&direction=desc&page=1&per_page=50"], "分类是纯函数：整页零额外请求（列表摘要恒带 merged_at 键，按需补详情路径不触发）");
});

test("失败回退缓存：refresh 失败仍回缓存并带 degraded；无缓存时回失败负载；断网与限流只按 kind 区分", async () => {
  const env = makeEnv();
  env.net.setHandler(() => json([rawIssue(1)]));
  const view = env.view();
  await env.tools.community_list.run({}, env.call(view));
  env.net.setHandler(() => { throw new Error("socket hang up"); });
  const degraded = await env.tools.community_list.run({ refresh: true }, env.call(view));
  assert.equal(degraded.ok, true);
  assert.equal(degraded.source, "cache");
  assert.equal(degraded.fresh, true, "刷新失败不改写条目时间");
  assert.deepEqual(keysOf(degraded.degraded), ["error", "kind", "ok", "retryText", "retryable"]);
  assert.deepEqual({ ok: degraded.degraded.ok, error: degraded.degraded.error, kind: degraded.degraded.kind, retryable: degraded.degraded.retryable }, { ok: false, error: "network", kind: "offline", retryable: true });
  assert.equal(degraded.degraded.retryText.zh, "网络不可用，稍后重试");
  assert.equal(degraded.degraded.retryText.en, "network unavailable, try again later");
  assert.equal(degraded.items.length, 1, "数据保留");
  /* 退避期内的本地拒绝：error 字段恒为 rate_limited，工具层必须按 kind 给出断网语义 */
  const local = await env.tools.community_detail.run({ issue: 9 }, env.call(view));
  assert.deepEqual({ ok: local.ok, error: local.error, kind: local.kind, retryable: local.retryable }, { ok: false, error: "network", kind: "offline", retryable: true });
  assert.equal(local.retryAt, new Date(T0 + 1000).toISOString(), "退避恢复时刻透出");
  assert.equal(local.retryText.zh, "网络不可用，稍后重试", "不把断网误报成限流");
  /* 无缓存的失败形状 */
  env.clock.t += 2000;
  const fresh = await env.tools.community_detail.run({ issue: 9 }, env.call(view));
  assert.deepEqual({ ok: fresh.ok, error: fresh.error, kind: fresh.kind, retryable: fresh.retryable }, { ok: false, error: "network", kind: "offline", retryable: true });
  assert.equal(fresh.retryAt, undefined, "真实网络失败没有确定的恢复时刻");
  assert.equal(fresh.source, undefined, "失败不带 source");
});

test("限流：服务端 403 限流头 → rate_limited＋恢复时刻＋中英文案；随后同窗内的读被本地拒绝，语义不变", async () => {
  const env = makeEnv();
  const resetAt = T0 + 5 * 60 * 1000;
  env.net.setHandler(() => json({ message: "rate limit" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(resetAt / 1000) }, 403));
  const view = env.view();
  const first = await env.tools.community_detail.run({ issue: 1 }, env.call(view));
  assert.deepEqual({ ok: first.ok, error: first.error, kind: first.kind, retryable: first.retryable, retryAt: first.retryAt }, { ok: false, error: "rate_limited", kind: "limited", retryable: true, retryAt: new Date(resetAt).toISOString() });
  assert.ok(/恢复/.test(first.retryText.zh), "中文恢复文案：" + first.retryText.zh);
  assert.ok(/^at \d\d:\d\d$/.test(first.retryText.en), "英文恢复文案：" + first.retryText.en);
  const second = await env.tools.community_detail.run({ issue: 2 }, env.call(view));
  assert.deepEqual({ ok: second.ok, error: second.error, kind: second.kind, retryAt: second.retryAt }, { ok: false, error: "rate_limited", kind: "limited", retryAt: new Date(resetAt).toISOString() }, "本地拒绝按同一语义透出");
  assert.equal(env.net.calls.length, 1, "限流窗内不再发请求");
});

test("失败分类：not_found／forbidden／server_error／bad_json／timeout／response_too_large 各自成码，retryable 按类", async () => {
  const env = makeEnv();
  const script = [
    () => json({ message: "Not Found" }, {}, 404),
    () => json({ message: "Resource not accessible" }, {}, 403),
    () => json({ message: "boom" }, {}, 500),
    () => ({ status: 200, headers: {}, body: Buffer.from("{not json") }),
    () => { throw Object.assign(new Error("deadline"), { code: "timeout" }); },
    () => ({ status: 200, headers: {}, body: Buffer.alloc(10 * 1024 * 1024 + 1) }),
  ];
  let i = -1;
  env.net.setHandler(() => script[i += 1]());
  const view = env.view();
  const expected = [
    ["not_found", "not_found", false], ["forbidden", "permission", false], ["server_error", "server", true],
    ["bad_json", "bad_json", true], ["timeout", "offline", true], ["response_too_large", "client", false],
  ];
  for (let n = 0; n < expected.length; n += 1) {
    env.clock.t += 2000;                                   // 每次推进 2 秒：读预算与退避窗口都恢复
    const out = await env.tools.community_detail.run({ issue: 10 + n }, env.call(view));
    assert.deepEqual([out.error, out.kind, out.retryable], expected[n], "第 " + (n + 1) + ' 种失败');
  }
});

test("读预算：突发 10 次后第 11 次本地拒绝为 busy（带 retryAt）；令牌滴灌后恢复；读预算与写预算分开", async () => {
  const env = makeEnv();
  env.net.setHandler((req) => json(rawIssue(Number(req.path.split("/").pop()))));
  const view = env.view();
  for (let n = 1; n <= 10; n += 1) {
    const out = await env.tools.community_detail.run({ issue: n }, env.call(view));
    assert.equal(out.ok, true, "突发第 " + n + " 次放行");
  }
  const rejected = await env.tools.community_detail.run({ issue: 11 }, env.call(view));
  assert.deepEqual({ ok: rejected.ok, error: rejected.error }, { ok: false, error: "busy" });
  assert.equal(rejected.retryAt, new Date(T0 + 2000).toISOString(), "下一次令牌滴灌时刻");
  assert.equal(env.net.calls.length, 10, "被拒不发请求");
  env.clock.t += 2000;
  const again = await env.tools.community_detail.run({ issue: 11 }, env.call(view));
  assert.equal(again.ok, true, "滴灌一枚令牌后放行");
  /* 读预算耗尽不影响写预算：登录 connect（写）照常 */
  const login = await connectEnv(env);
  assert.equal(login.ok, true, "写预算独立");
});

/* ======================================================================
 * 三、详情／评论／动态
 * ====================================================================== */
test("详情：话题形状（含 PR 元数据与 links）；withComments 附带一页评论；404 → not_found", async () => {
  const env = makeEnv();
  env.net.setHandler((req) => {
    if (req.path === BASE + "/issues/7") return json(rawIssue(7, { body: "hello **world**", locked: true, comments: 2 }));
    if (req.path === BASE + "/issues/7/comments?page=1&per_page=50") return json([rawComment(11, "bob", "first", 7)], { link: "<https://api.github.com" + BASE + "/issues/7/comments?page=2&per_page=50>; rel=\"next\"" });
    if (req.path === BASE + "/issues/8") return json(rawPR(8, { state: "closed", pull_request: { merged_at: "2026-01-05T00:00:00Z" } }));
    if (req.path === BASE + "/pulls/8") return json({ number: 8, state: "closed", draft: false, merged: true, merged_at: "2026-01-05T00:00:00Z", base: { ref: "main" }, head: { ref: "feat" } });
    if (req.path === BASE + "/issues/404") return json({ message: "Not Found" }, {}, 404);
    throw new Error("unexpected " + req.path);
  });
  const view = env.view();
  const topic = await env.tools.community_detail.run({ issue: 7, withComments: true }, env.call(view));
  assert.equal(topic.ok, true);
  assert.deepEqual(keysOf(topic).filter((k) => k !== "rateLimit"), ["comments", "fetchedAt", "fresh", "links", "ok", "source", "topic"]);
  assert.deepEqual({ number: topic.topic.number, kind: topic.topic.kind, state: topic.topic.state, author: topic.topic.author, locked: topic.topic.locked, body: topic.topic.body, commentsCount: topic.topic.commentsCount, pull: topic.topic.pull },
    { number: 7, kind: "issue", state: "open", author: "u7", locked: true, body: "hello **world**", commentsCount: 2, pull: null });
  assert.deepEqual(topic.links, { original: WEB + "issues/7", commentsAnchor: WEB + "issues/7#comments" }, "外链只指向本仓库");
  assert.equal(topic.comments.ok, true);
  assert.equal(topic.comments.issue, 7);
  assert.deepEqual(keysOf(topic.comments.items[0]).sort(), ["author", "authorAssociation", "authorAvatar", "body", "bodyTruncated", "createdAt", "htmlUrl", "id", "review", "type", "updatedAt"]);
  assert.equal(topic.comments.items[0].type, "issue");
  assert.equal(topic.comments.hasNext, true);
  assert.equal(topic.comments.review, null);
  const pr = await env.tools.community_detail.run({ issue: 8 }, env.call(view));
  assert.deepEqual([pr.topic.kind, pr.topic.state, pr.topic.pull.merged, pr.topic.pull.baseRef], ["pull", "merged", true, "main"]);
  assert.equal(pr.comments, undefined, "不带 withComments 时没有 comments 键");
  env.clock.t += 2000;
  const missing = await env.tools.community_detail.run({ issue: 404 }, env.call(view));
  assert.deepEqual({ ok: missing.ok, error: missing.error, kind: missing.kind }, { ok: false, error: "not_found", kind: "not_found" });
});

test("评论：类型由扩展侧已知的帖子分类给出——PR 且 includeReview 走两路；未知类型按 issue 单路", async () => {
  const env = makeEnv();
  env.net.setHandler((req) => {
    if (req.path === BASE + "/issues/5") return json(rawPR(5));
    if (req.path === BASE + "/pulls/5") return json({ number: 5, state: "open", draft: false, merged: false, merged_at: null, base: { ref: "main" }, head: { ref: "x" } });
    if (req.path === BASE + "/issues/5/comments?page=1&per_page=50") return json([rawComment(21, "bob", "normal", 5)]);
    if (req.path === BASE + "/pulls/5/comments?page=1&per_page=50") return json([Object.assign(rawComment(22, "carol", "review line", 5), { path: "a.js", line: 3 })]);
    if (req.path === BASE + "/issues/6/comments?page=1&per_page=50") return json([]);
    throw new Error("unexpected " + req.path);
  });
  const view = env.view();
  const unknown = await env.tools.community_comments.run({ issue: 6, includeReview: true }, env.call(view));
  assert.equal(unknown.ok, true);
  assert.equal(unknown.review, null, "类型未知：includeReview 不生效，只发一路");
  assert.equal(env.net.calls.length, 1);
  await env.tools.community_detail.run({ issue: 5 }, env.call(view));          // 让扩展侧知道 5 是 PR
  const both = await env.tools.community_comments.run({ issue: 5, includeReview: true }, env.call(view));
  assert.equal(both.ok, true);
  assert.equal(both.items[0].type, "issue");
  assert.equal(both.review.items[0].type, "review", "review 行评论单独成路");
  assert.equal(both.review.items[0].review.path, "a.js");
  assert.ok(env.net.calls.some((c) => c.path === BASE + "/pulls/5/comments?page=1&per_page=50"));
  env.clock.t += 2000;
  const noReview = await env.tools.community_comments.run({ issue: 5 }, env.call(view));
  assert.equal(noReview.review, null, "不带 includeReview 只发普通评论一路");
});

test("动态（过渡实现）：按更新时间倒序取前 limit 条，limit 决定每页档位", async () => {
  const env = makeEnv();
  /* 2026-12-28 参考对齐：动态源＝全仓最新评论（每条各属一帖，issueNumber 从 issue_url 提取） */
  env.net.setHandler((req) => json([1, 2, 3, 4].map((n) => rawComment(n, 'alice', '评论 ' + n, 1100 + n))));
  const out = await env.tools.community_activity.run({ limit: 3 }, env.call(env.view()));
  assert.equal(out.ok, true);
  assert.deepEqual(out.items.map((i) => i.id), [1, 2, 3]);
  assert.deepEqual(out.items.map((i) => i.issueNumber), [1101, 1102, 1103], '逐条所属帖号');
  assert.equal(out.limit, 3);
  assert.equal(env.net.calls[0].path, BASE + "/issues/comments?sort=created&direction=desc&per_page=25");
  const dflt = await env.tools.community_activity.run({}, env.call(env.view()));
  assert.equal(dflt.limit, 30);
  assert.equal(env.net.calls[1].path.indexOf("per_page=50") >= 0, true);
});

/* ======================================================================
 * 四、在途共享、代次与实例会话
 * ====================================================================== */
test("同键在途共享：并发两次同键只发一次请求，结果同款；不同键各发各的", async () => {
  const env = makeEnv();
  const pending = new Map();
  env.net.setHandler((req) => new Promise((r) => pending.set(req.path, r)));
  const view = env.view();
  const a = env.tools.community_list.run({}, env.call(view));
  const b = env.tools.community_list.run({}, env.call(view));
  await settle();
  assert.equal(env.net.calls.length, 1, "同键在途只发一次");
  pending.get(env.net.calls[0].path)(json([rawIssue(1)]));
  const [ra, rb] = await Promise.all([a, b]);
  assert.deepEqual(ra, rb);
  assert.equal(ra.ok, true);
});

test("切帖换代：旧帖的迟到结果丢弃为 cancelled 且不落缓存；新帖正常；再取旧帖走网络", async () => {
  const env = makeEnv();
  const pending = new Map();
  env.net.setHandler((req) => new Promise((r) => pending.set(req.path, r)));
  const view = env.view();
  const p7 = env.tools.community_detail.run({ issue: 7 }, env.call(view));
  await settle();
  const p8 = env.tools.community_detail.run({ issue: 8 }, env.call(view));
  await settle();
  assert.ok(pending.has(BASE + "/issues/7") && pending.has(BASE + "/issues/8"));
  pending.get(BASE + "/issues/7")(json(rawIssue(7)));
  assert.deepEqual(await p7, { ok: false, error: "cancelled" }, "切走后迟到的旧帖结果不进页面");
  pending.get(BASE + "/issues/8")(json(rawIssue(8)));
  const r8 = await p8;
  assert.equal(r8.ok, true);
  assert.equal(r8.topic.number, 8);
  pending.clear();
  const again = env.tools.community_detail.run({ issue: 7 }, env.call(view));
  await settle();
  assert.ok(pending.has(BASE + "/issues/7"), "迟到结果没写缓存：再取 7 走网络");
  pending.get(BASE + "/issues/7")(json(rawIssue(7)));
  assert.equal((await again).ok, true);
});

test("翻页不换代；列表车道与话题车道互不误伤", async () => {
  const env = makeEnv();
  const pending = new Map();
  env.net.setHandler((req) => new Promise((r) => pending.set(req.path, r)));
  const view = env.view();
  const p1 = env.tools.community_list.run({ page: 1 }, env.call(view));
  const p2 = env.tools.community_list.run({ page: 2 }, env.call(view));
  const t7 = env.tools.community_detail.run({ issue: 7 }, env.call(view));
  await settle();
  const p3 = env.tools.community_list.run({ page: 3 }, env.call(view));      // 翻页：不换代
  const t8 = env.tools.community_detail.run({ issue: 8 }, env.call(view));    // 切帖：只换话题车道
  await settle();
  for (const [key, body] of [[BASE + "/issues/7", rawIssue(7)], [BASE + "/issues?state=all&sort=updated&direction=desc&page=1&per_page=50", []], [BASE + "/issues?state=all&sort=updated&direction=desc&page=2&per_page=50", []], [BASE + "/issues?state=all&sort=updated&direction=desc&page=3&per_page=50", []]]) {
    if (pending.has(key)) pending.get(key)(json(body));
  }
  assert.equal((await p1).ok, true, "翻页：第 1 页正常到达");
  assert.equal((await p2).ok, true, "翻页：第 2 页正常到达（不因翻页换代）");
  assert.equal((await p3).ok, true, "翻页：第 3 页正常到达");
  assert.deepEqual(await t7, { ok: false, error: "cancelled" }, "切帖只丢弃旧帖");
  pending.get(BASE + "/issues/8")(json(rawIssue(8)));
  assert.equal((await t8).ok, true);
});

test("切筛选换代：旧筛选的迟到列表丢弃为 cancelled；活动车道无焦点、不受列表换代影响", async () => {
  const env = makeEnv();
  const pending = new Map();
  env.net.setHandler((req) => new Promise((r) => pending.set(req.path, r)));
  const view = env.view();
  const open = env.tools.community_list.run({ state: "open" }, env.call(view));
  const act = env.tools.community_activity.run({ limit: 10 }, env.call(view));
  await settle();
  const closed = env.tools.community_list.run({ state: "closed" }, env.call(view));
  await settle();
  for (const key of [...pending.keys()]) pending.get(key)(json([]));
  assert.deepEqual(await open, { ok: false, error: "cancelled" }, "旧筛选的迟到结果丢弃");
  assert.equal((await closed).ok, true);
  assert.equal((await act).ok, true, "活动车道不受列表车道换代影响");
});

test("跨实例共享不误伤：A 切帖作废的是 A 自己的代次，同键共享的 B 照常拿到结果并落缓存", async () => {
  const env = makeEnv();
  await env.mount.activate();
  const viewA = env.view();
  const viewB = env.view();
  env.state.def.onDidOpen(viewA);
  env.state.def.onDidOpen(viewB);
  const pending = new Map();
  env.net.setHandler((req) => new Promise((r) => pending.set(req.path, r)));
  const a7 = env.tools.community_detail.run({ issue: 7 }, env.call(viewA));
  await settle();
  const b7 = env.tools.community_detail.run({ issue: 7 }, env.call(viewB));
  await settle();
  assert.equal(env.net.calls.length, 1, "两实例同键共享一次请求");
  const a8 = env.tools.community_detail.run({ issue: 8 }, env.call(viewA));
  await settle();
  pending.get(BASE + "/issues/7")(json(rawIssue(7)));
  assert.deepEqual(await a7, { ok: false, error: "cancelled" }, "A 已切走：A 的旧结果丢弃");
  const rb = await b7;
  assert.equal(rb.ok, true, "B 没切走：B 的结果照常");
  assert.equal(rb.topic.number, 7);
  pending.get(BASE + "/issues/8")(json(rawIssue(8)));
  assert.equal((await a8).ok, true);
  env.net.setHandler(() => { throw new Error("不应再发请求"); });
  const fromCache = await env.tools.community_detail.run({ issue: 7 }, env.call(env.view()));
  assert.equal(fromCache.source, "cache", "B 的有效结果已落缓存，跨实例可复用");
});

test("实例关闭：有焦点的在途读照常完成并落缓存（T038 语义）；activity 直读不随实例关闭取消", async () => {
  const env = makeEnv();
  await env.mount.activate();
  const view = env.view();
  env.state.def.onDidOpen(view);
  const pending = new Map();
  env.net.setHandler((req) => new Promise((r) => pending.set(req.path, r)));
  /* activity 已改直读（2026-12-28 参考对齐）：不走会话车道，实例关闭不取消（唯一的无焦点车道退役） */
  const act = env.tools.community_activity.run({ limit: 5 }, env.call(view));
  const topic = env.tools.community_detail.run({ issue: 7 }, env.call(view));
  await settle();
  assert.equal(env.mount.status().openViews, 1);
  view.close();
  assert.equal(env.mount.status().openViews, 0, "关闭后登记表移除");
  pending.get(BASE + "/issues/comments?sort=created&direction=desc&per_page=25")(json([]));
  const actOut = await act;
  assert.equal(actOut.ok, true, "直读照常完成（不随关闭取消）");
  pending.get(BASE + "/issues/7")(json(rawIssue(7)));
  assert.equal((await topic).ok, true, "有焦点的在途读照常完成");
  env.net.setHandler(() => { throw new Error("不应再发请求"); });
  const later = await env.tools.community_detail.run({ issue: 7 }, env.call(env.view()));
  assert.equal(later.source, "cache", "完成后写进了缓存");
});

/* ======================================================================
 * 四之二、全仓搜索（真实搜索端点已由 T041 落地：community-github searchIssues；
 * 本段用注入客户端隔离缓存／车道语义，或注入「端点未就绪」客户端复现 unsupported）
 * ====================================================================== */
/* 预置客户端：列表等读方法落到真实 community-github 客户端（走假 transport），只把 searchIssues 换成可编程假实现。 */
function fakeSearchClient(net, now) {
  const gh = require(path.join(PLUGIN, "community-github.cjs"));
  const calls = [];
  const client = Object.assign({}, gh.createGithubClient({ transport: net, now }));   // 真实客户端被冻结：浅拷贝出可追加的包装
  client.searchCalls = calls;
  client.searchIssues = async function searchIssues(input) {
    calls.push(input);
    const step = client.responder ? client.responder(input, calls.length) : { items: [], totalCount: 0 };
    return typeof step.then === "function" ? step : Object.assign({ ok: true, status: 200, totalCount: 0, incompleteResults: false, page: input.page, perPage: input.perPage, hasNext: false }, step);
  };
  return client;
}
/* 预置「端点未就绪」客户端（T041 适配）：真实客户端浅拷贝后剥掉 searchIssues——T020 写本用例时
 * 真实客户端尚无搜索端点（transitional 假设），T041 端点落地后「未就绪」改由注入制造。 */
function searchlessClient(net, now) {
  const gh = require(path.join(PLUGIN, "community-github.cjs"));
  const client = Object.assign({}, gh.createGithubClient({ transport: net, now }));
  delete client.searchIssues;
  return client;
}

test("搜索入参：空词／超长／控制字符／夹带 repo: 限定符／越界页号／多余键一律 invalid_input 且零请求", async () => {
  const env = makeEnv({ search: true });
  const client = env.state.searchClient;
  for (const input of [{}, { q: "   " }, { q: "x".repeat(257) }, { q: "a\u0000b" }, { q: "repo:other/proj" }, { q: "bug repo:other/proj" }, { q: "bug REPO:o/p" }, { q: "bug", page: 11 }, { q: "bug", page: 0 }, { q: "bug", state: "all" }, { q: "bug", perPage: 30 }, { q: "bug", sort: "created" }, { q: 42 }, "bug"]) {
    const out = await env.tools.community_search.run(input, env.call(env.view()));
    assert.deepEqual(out, { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(client.searchCalls.length, 0, "零搜索请求");
});

test("搜索：客户端尚无搜索端点时回 unsupported（不抛、不落 internal）；端点在场时透传归一结果并按摘要键缓存", async () => {
  /* T041 适配：真实客户端已有 searchIssues，「端点未就绪」改由注入不含该方法的预置客户端制造；
   * 不注入时走真实客户端＋假 transport，即下一条「搜索真实链路」用例。 */
  const plain = makeEnv({ noSearchEndpoint: true });
  const unsupported = await plain.tools.community_search.run({ q: "bug" }, plain.call(plain.view()));
  assert.deepEqual({ ok: unsupported.ok, error: unsupported.error }, { ok: false, error: "unsupported" });
  assert.equal(plain.net.calls.length, 0, "端点未就绪零网络请求");

  const env = makeEnv({ search: true });
  const client = env.state.searchClient;
  client.responder = () => ({ items: [rawIssue(1), rawPR(2, { state: "closed", pull_request: { merged_at: "2026-01-05T00:00:00Z" } })], totalCount: 41, incompleteResults: false, hasNext: true });
  const view = env.view();
  const out = await env.tools.community_search.run({ q: "  bug  ", state: "open", page: 2, perPage: 25 }, env.call(view));
  assert.equal(out.ok, true);
  assert.equal(out.source, "network");
  assert.equal(out.q, "bug", "搜索词去空白后原样带回");
  assert.deepEqual([out.totalCount, out.incompleteResults, out.page, out.perPage, out.hasNext, out.totalPages], [41, false, 2, 25, true, null]);
  assert.deepEqual(out.items.map((i) => [i.kind, i.status]), [["issue", "open"], ["pull", "merged"]], "结果条目与列表同款归一");
  assert.deepEqual(client.searchCalls, [{ q: "bug", state: "open", page: 2, perPage: 25 }], "客户端只收到搜索词与枚举入参，仓库限定由客户端常量前置");
  const again = await env.tools.community_search.run({ q: "bug", state: "open", page: 2, perPage: 25 }, env.call(view));
  assert.equal(again.source, "cache", "同词同页命中缓存");
  assert.equal(client.searchCalls.length, 1);
  const other = await env.tools.community_search.run({ q: "bug", state: "open", page: 3, perPage: 25 }, env.call(view));
  assert.equal(other.source, "network", "翻页是另一个键");
  assert.equal(client.searchCalls.length, 2);
});

test("搜索真实链路：默认环境走真实 community-github 客户端＋假 transport——路径逐字符、回包整形、repo: 零请求", async () => {
  const env = makeEnv();
  env.net.setHandler(() => json({
    total_count: 41, incomplete_results: false,
    items: [rawIssue(1), rawPR(2, { state: "closed", pull_request: { merged_at: "2026-01-05T00:00:00Z" } })],
  }));
  const view = env.view();
  const out = await env.tools.community_search.run({ q: "bug", state: "open", page: 2, perPage: 25 }, env.call(view));
  assert.equal(out.ok, true);
  assert.equal(env.net.calls.length, 1);
  /* 查询串顺序以 community-github searchIssues 的拼装为准：q（repo 限定 + state:open + 搜索词，
   * 整体 encodeURIComponent）→ page → per_page。FIX-009 起工具层未传 kind 时客户端缺省
   * kind=all——不再硬拼 is:issue（旧断言锁的正是全仓搜索搜不到 PR 的缺陷行为）。 */
  assert.equal(
    env.net.calls[0].path,
    "/search/issues?q=" + encodeURIComponent("repo:ByteRax/zcode-token-usage-statusbar state:open bug") + "&page=2&per_page=25",
    "搜索路径逐字符（仓库限定由客户端常量前置，缺省 all 无 is:issue）"
  );
  assert.equal(out.source, "network");
  assert.equal(out.q, "bug", "搜索词去空白后原样带回");
  assert.deepEqual(out.items.map((i) => [i.kind, i.status, i.merged]), [["issue", "open", null], ["pull", "merged", true]], "结果条目与列表同款归一（kind/status/merged）");
  assert.equal(out.totalCount, 41, "totalCount 如实透传");
  assert.equal(out.incompleteResults, false);
  /* 含 repo: 的搜索词：工具层入参校验先于客户端，零请求 */
  const blocked = await env.tools.community_search.run({ q: "bug repo:other/p" }, env.call(view));
  assert.deepEqual({ ok: blocked.ok, error: blocked.error }, { ok: false, error: "invalid_input" });
  assert.equal(env.net.calls.length, 1, "repo: 覆盖尝试零请求");
});

test("搜索车道：换词换代（旧词迟到结果丢弃）、翻页不换代、与列表车道互不误伤", async () => {
  const env = makeEnv({ search: true });
  const client = env.state.searchClient;
  const pending = new Map();
  client.responder = (input) => new Promise((r) => pending.set(input.q + ":" + input.page, r));
  const view = env.view();
  const pOld = env.tools.community_search.run({ q: "old" }, env.call(view));
  const pOld2 = env.tools.community_search.run({ q: "old", page: 2 }, env.call(view));
  env.net.setHandler(() => json([]));
  const list = env.tools.community_list.run({}, env.call(view));
  await settle();
  const pNew = env.tools.community_search.run({ q: "new" }, env.call(view));
  await settle();
  const done = (input, items) => ({ ok: true, status: 200, items, totalCount: items.length, incompleteResults: false, page: input.page, perPage: input.perPage, hasNext: false });
  pending.get("old:1")(done({ page: 1, perPage: 50 }, [rawIssue(1)]));
  pending.get("old:2")(done({ page: 2, perPage: 50 }, [rawIssue(2)]));
  pending.get("new:1")(done({ page: 1, perPage: 50 }, [rawIssue(3)]));
  assert.deepEqual(await pOld, { ok: false, error: "cancelled" }, "换词后旧词第一页迟到结果丢弃");
  assert.deepEqual(await pOld2, { ok: false, error: "cancelled" }, "旧词车道整体作废");
  assert.equal((await pNew).ok, true);
  assert.equal((await list).ok, true, "列表车道不受搜索换代影响");
});

/* ======================================================================
 * 五、登录、状态、写入、核对、Reaction、草稿、偏好
 * ====================================================================== */
test("登录：check 不改连接态；connect 置 connected 并给身份键；not_logged_in 透出；disconnect 回 guest", async () => {
  const env = makeEnv();
  env.gh.setResponder((call) => {
    if (call.args.join(" ") !== "api user") return {};
    if (call._fail) return { error: ghError(1), stderr: "gh auth login required" };
    return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: "https://avatars.githubusercontent.com/u/7?v=4" }) };
  });
  const check = await env.tools.community_login.run({ action: "check", confirmed: true });
  assert.deepEqual(check, { ok: true, identity: { login: "alice", id: 7, avatarUrl: "https://avatars.githubusercontent.com/u/7?v=4" }, auth: "unknown", identityKey: "guest" });
  const connect = await env.tools.community_login.run({ action: "connect", confirmed: true });
  assert.deepEqual({ ok: connect.ok, switched: connect.switched, auth: connect.auth, identityKey: connect.identityKey, login: connect.identity && connect.identity.login }, { ok: true, switched: false, auth: "connected", identityKey: "user:alice", login: "alice" });
  for (const call of env.gh.calls) {
    assert.equal(call.cmd, "gh");
    assert.deepEqual(call.args, ["api", "user"], "固定参数，不含任何用户输入");
    assert.deepEqual(keysOf(call.opts).sort(), ["encoding", "maxBuffer", "timeout", "windowsHide"], "选项只有这四项，没有 shell");
  }
  env.gh.setResponder(() => ({ error: ghError(1), stderr: "gh auth login required" }));
  const bad = await env.tools.community_login.run({ action: "connect", confirmed: true });
  assert.deepEqual({ ok: bad.ok, error: bad.error, auth: bad.auth, identityKey: bad.identityKey }, { ok: false, error: "not_logged_in", auth: "connected", identityKey: "user:alice" }, "失败的 connect 不改既有会话态（T046 口径：账号切换只由成功探测对账）");
  assert.equal(String(bad.stderr), "undefined", "stderr 原文不透出");
  const guestCheck = await (async () => {
    const fresh = makeEnv();
    fresh.gh.setResponder(() => ({ stdout: JSON.stringify({ login: "bob", id: 9, avatar_url: "https://evil.example/bob.png" }) }));
    return fresh.tools.community_login.run({ action: "check", confirmed: true });
  })();
  assert.deepEqual(guestCheck, { ok: true, identity: { login: "bob", id: 9, avatarUrl: null }, auth: "unknown", identityKey: "guest" }, "check 带回探测身份但不改会话；头像主机白名单外置 null");
  const off = await env.tools.community_login.run({ action: "disconnect", confirmed: true });
  assert.deepEqual({ ok: off.ok, auth: off.auth, identityKey: off.identityKey, identity: off.identity }, { ok: true, auth: "guest", identityKey: "guest", identity: null });
});

test("gh 路径解析（挂载层）：PATH 命中目录时探测以解析出的绝对路径启动；全落空回字面量 gh", async () => {
  /* 命中场景：空 PATH＋假 fs 里常见安装位置的 gh 是普通文件 → 兜底命中（Dock 启动宿主 PATH 缺
   * /opt/homebrew/bin 的真机问题），探测首参为该绝对路径、参数仍是字面量。常见安装位置随平台
   * 而变（Windows：ProgramFiles\GitHub CLI\gh.exe，可执行名与分隔符都不同）——夹具按真实平台登记，
   * 挂载层不转交 platform，Windows 上走的是解析器真实的 Windows 分支。 */
  const WIN = process.platform === "win32";
  const GH_HIT = WIN ? path.win32.join("C:\\Program Files", "GitHub CLI", "gh.exe") : "/usr/local/bin/gh";
  const mountFs = { statSync(p) { if (p === GH_HIT) return { isFile: () => true }; const e = new Error("fixture: fs 探针落空"); e.code = "ENOENT"; throw e; } };
  const env = makeEnv(WIN ? { ghFs: mountFs, ghEnv: { PATH: "", ProgramFiles: "C:\\Program Files" } } : { ghFs: mountFs });
  env.gh.setResponder((call) => {
    if (call.args.join(" ") !== "api user") return {};
    return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
  });
  const connect = await env.tools.community_login.run({ action: "connect", confirmed: true }, env.call(env.view()));
  assert.equal(connect.ok, true);
  assert.equal(env.gh.calls.length, 1);
  assert.equal(env.gh.calls[0].cmd, GH_HIT, "探测以解析出的绝对路径启动");
  assert.deepEqual(env.gh.calls[0].args, ["api", "user"], "参数数组不变");

  /* 落空场景（makeEnv 缺省注入）：解析不到 → 首参保持字面量 gh，ENOENT 照旧 gh_not_installed。 */
  const miss = makeEnv();
  miss.gh.setResponder((call) => {
    if (call.args.join(" ") === "api user") return { error: ghError("ENOENT") };
    return {};
  });
  const guest = await miss.tools.community_login.run({ action: "connect", confirmed: true }, miss.call(miss.view()));
  assert.deepEqual({ ok: guest.ok, error: guest.error }, { ok: false, error: "gh_not_installed" });
  assert.equal(miss.gh.calls[0].cmd, "gh", "解析不到回字面量 gh（ENOENT 语义不变）");
});

test("状态：在途闸与连接态快照、零 gh 调用；写入在途时 inFlight 与类型如实", async () => {
  const env = makeEnv();
  const idle = await env.tools.community_status.run({}, env.call(env.view()));
  assert.deepEqual(idle, { ok: true, inFlight: false, inFlightType: null, auth: "unknown", identityKey: "guest", identity: null });
  await connectEnv(env);
  env.gh.setResponder(() => ({ hang: true }));
  const topic = env.tools.community_topic.run({ title: "abc", body: "abcd", confirmed: true });
  await settle();
  const busy = await env.tools.community_status.run({});
  assert.deepEqual({ inFlight: busy.inFlight, inFlightType: busy.inFlightType, auth: busy.auth }, { inFlight: true, inFlightType: "topic", auth: "connected" });
  const dup = await env.tools.community_comment.run({ issue: 7, body: "xyz", confirmed: true });
  assert.equal(dup.error, "busy", "话题与评论共用一把在途闸");
  env.gh.release(0, { stdout: JSON.stringify({ number: 3, html_url: WEB + "issues/3" }) });
  assert.equal((await topic).ok, true);
  const done = await env.tools.community_status.run(undefined);
  assert.deepEqual({ inFlight: done.inFlight, inFlightType: done.inFlightType }, { inFlight: false, inFlightType: null });
});

test("写入：未连接 → not_connected 带回草稿；成功透传；gh 参数为字面量、标题正文只经临时文件且用后即删；失败带回草稿；超时 → unknown_outcome", async () => {
  const env = makeEnv();
  const view = env.view();
  const guest = await env.tools.community_topic.run({ title: "hello", body: "world", confirmed: true });
  assert.deepEqual(guest, { ok: false, error: "not_connected", draft: { title: "hello", body: "world" } });
  await connectEnv(env);
  let inputFile = null;
  env.gh.setResponder((call) => {
    if (call.args[1] === "repos/ByteRax/zcode-token-usage-statusbar/issues" && call.args[2] === "-X") {
      inputFile = call.args[call.args.length - 1];
      return { stdout: JSON.stringify({ number: 123, html_url: WEB + "issues/123" }) };
    }
    return {};
  });
  const created = await env.tools.community_topic.run({ title: "秘密标题 secret-title", body: "秘密正文 secret-body", confirmed: true });
  assert.deepEqual(created, { ok: true, number: 123, html_url: WEB + "issues/123", title: "[Feedback] 秘密标题 secret-title", category: "feedback" },
    "T070：回执带加前缀后的最终 title 与 category（缺省 feedback）");
  const call = env.gh.calls[env.gh.calls.length - 1];
  assert.equal(call.cmd, "gh");
  assert.deepEqual(call.args.slice(0, 5), ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues", "-X", "POST", "--input"]);
  assert.equal(call.args.join(" ").indexOf("秘密"), -1, "用户内容绝不进命令行");
  assert.ok(inputFile.indexOf(env.tmpDir) === 0, "请求体经临时目录下的文件传递");
  assert.equal(fs.existsSync(inputFile), false, "用后即删");
  env.gh.setResponder(() => ({ error: ghError(1), stderr: "HTTP 500 Internal Server Error" }));
  const failed = await env.tools.community_topic.run({ title: "失败标题话题 abc", body: "失败正文内容 abcdef", confirmed: true });
  assert.deepEqual({ ok: failed.ok, error: failed.error, draft: failed.draft }, { ok: false, error: "write_failed", draft: { title: "失败标题话题 abc", body: "失败正文内容 abcdef" } }, "失败带回草稿且不自动重试");
  assert.equal(env.gh.calls.length, 3, "一次失败只调一次 gh（api user ×1＋话题 ×2）");
  env.gh.setResponder(() => ({ error: ghError(null, { killed: true }) }));
  const killed = await env.tools.community_comment.run({ issue: 7, body: "maybe", confirmed: true });
  assert.equal(killed.error, "unknown_outcome", "超时按未知结果：页面须先查再重试");
  const commentCall = env.gh.calls[env.gh.calls.length - 1];
  assert.deepEqual(commentCall.args.slice(0, 5), ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues/7/comments", "-X", "POST", "--input"], "帖号只在路径段");
});

test("先查再重试与 Reaction：只读核对不占写闸；add／drop／list 透传且 content 走字面量 -f", async () => {
  const env = makeEnv();
  await connectEnv(env);
  env.gh.setResponder((call) => {
    const args = call.args;
    if (args[1].indexOf("?since=") >= 0) return { stdout: JSON.stringify([{ id: 31, user: { login: "alice" }, body: "already", created_at: "2026-01-01T00:00:00Z", html_url: WEB + "issues/7#issuecomment-31" }]) };
    if (args[1] === "repos/ByteRax/zcode-token-usage-statusbar/issues/7/reactions" && args[2] === "-X") return { stdout: JSON.stringify({ id: 555, content: "+1" }) };
    if (args[1] === "repos/ByteRax/zcode-token-usage-statusbar/issues/comments/31/reactions" && args[2] === "-X") return { stdout: JSON.stringify({ id: 556, content: "heart" }) };
    if (args[1].indexOf("repos/ByteRax/zcode-token-usage-statusbar/issues/comments/31/reactions") === 0 && args[2] !== "-X") return { stdout: JSON.stringify([{ id: 9, content: "heart", user: { login: "bob" } }, { id: 10, content: "+1", user: null }]) };
    if (args[1] === "repos/ByteRax/zcode-token-usage-statusbar/reactions/555" && args[2] === "-X" && args[3] === "DELETE") return {};
    return {};
  });
  const verified = await env.tools.community_comment_verify.run({ issue: 7, body: "already", since: new Date(T0 - 60000).toISOString() });
  assert.equal(verified.ok, true);
  assert.equal(verified.posted, true, "核对命中已发出的评论");
  assert.equal(verified.comment.id, 31);
  const add = await env.tools.community_reaction_add.run({ issue: 7, content: "+1", confirmed: true });
  assert.deepEqual(add, { ok: true, reaction: { id: 555, content: "+1", html_url: null } });
  const addAlias = await env.tools.community_reaction.run({ commentId: 31, content: "heart", confirmed: true });
  assert.deepEqual(addAlias, { ok: true, reaction: { id: 556, content: "heart", html_url: null } }, "community_reaction 是 add 的别名");
  const drop = await env.tools.community_reaction_drop.run({ reactionId: 555, confirmed: true });
  assert.deepEqual(drop, { ok: true, removed: true });
  const list = await env.tools.community_reaction_list.run({ commentId: 31 });
  assert.deepEqual(list, { ok: true, items: [{ id: 9, content: "heart", login: "bob" }, { id: 10, content: "+1", login: null }] });
  const addCall = env.gh.calls.find((c) => c.args[1] === "repos/ByteRax/zcode-token-usage-statusbar/issues/7/reactions");
  assert.deepEqual(addCall.args.slice(2), ["-X", "POST", "-f", "content=+1"]);
  const invalid = await env.tools.community_reaction_add.run({ issue: 7, content: "<script>", confirmed: true });
  assert.equal(invalid.error, "invalid_input", "content 白名单外一律拒绝且零 gh 调用");
  assert.equal((await env.tools.community_reaction_drop.run({ reactionId: 0, confirmed: true })).error, "invalid_input", "非正整数 id 拒绝");
});

test("草稿：身份键只取扩展侧 auth.cacheKey()（页面不传）；guest 与 user 互不可见；重连同一账号可恢复", async () => {
  const env = makeEnv();
  const saved = await env.tools.community_draft_set.run({ key: "new", title: "草稿标题", body: "草稿正文" });
  assert.equal(saved.ok, true);
  assert.ok(Number.isFinite(saved.savedAt));
  const guestRead = await env.tools.community_draft_get.run({ key: "new" });
  assert.deepEqual(guestRead.draft, { title: "草稿标题", body: "草稿正文", savedAt: guestRead.draft.savedAt });
  await connectEnv(env);
  const aliceRead = await env.tools.community_draft_get.run({ key: "new" });
  assert.equal(aliceRead.draft, null, "连接后看不到 guest 的草稿");
  assert.equal((await env.tools.community_draft_set.run({ key: "new", title: "alice 的", body: "x" })).ok, true);
  await env.tools.community_login.run({ action: "disconnect", confirmed: true });
  assert.equal((await env.tools.community_draft_get.run({ key: "new" })).draft.title, "草稿标题", "断开后回到 guest 草稿");
  await env.tools.community_login.run({ action: "connect", confirmed: true });
  assert.equal((await env.tools.community_draft_get.run({ key: "new" })).draft.title, "alice 的", "重连同账号恢复自己的草稿");
  const dropped = await env.tools.community_draft_drop.run({ key: "new" });
  assert.deepEqual(dropped, { ok: true, removed: true });
  assert.equal((await env.tools.community_draft_get.run({ key: "new" })).draft, null);
  const draftsRoot = path.join(env.dataPath, "community", "drafts");
  const dirs = fs.readdirSync(draftsRoot);
  assert.equal(dirs.length, 2, "两个身份各占一个目录");
  for (const dir of dirs) assert.ok(/^(guest|user[:_][A-Za-z0-9-]{1,39})$/.test(dir), "目录名来自白名单身份键：" + dir);
});

test("偏好 CAS：成功回新 revision 并通知投影；冲突回 current；confirmed 门；文件 0600 落盘", async () => {
  const env = makeEnv();
  const on = await env.tools.community_settings.run({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
  assert.deepEqual(on, { ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false }, "T071：回执带 leftCollapsed（缺省 false）");
  assert.deepEqual(env.state.changed, [{ sidebarVisible: true, revision: 1, leftCollapsed: false }], "写成功后通知投影（T025 接 ext-status；T071 负载带 leftCollapsed）");
  const conflict = await env.tools.community_settings.run({ expectedRevision: 0, sidebarVisible: false, confirmed: true });
  assert.deepEqual(conflict, { ok: false, error: "conflict", current: { sidebarVisible: true, revision: 1, leftCollapsed: false } });
  assert.equal(env.state.changed.length, 1, "冲突不通知投影");
  const file = path.join(env.dataPath, "community", "preferences.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { sidebarVisible: true, revision: 1, leftCollapsed: false });
  /* win32：node 的 chmod 只影响写位，可写文件的 st.mode 恒为 0o666，0600 位断言只在 POSIX 成立（同 tests/theme-store.test.cjs 的惯例） */
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(await env.tools.community_preferences.run({}), { ok: true, preferences: { sidebarVisible: true, revision: 1, leftCollapsed: false } });
  /* T071：leftCollapsed 可选——显式写入、缺省保持原值、非布尔拒绝。 */
  const collapsed = await env.tools.community_settings.run({ expectedRevision: 1, sidebarVisible: false, leftCollapsed: true, confirmed: true });
  assert.deepEqual(collapsed, { ok: true, revision: 2, sidebarVisible: false, leftCollapsed: true }, "显式 leftCollapsed:true 落盘");
  const kept = await env.tools.community_settings.run({ expectedRevision: 2, sidebarVisible: false, confirmed: true });
  assert.deepEqual(kept, { ok: true, revision: 3, sidebarVisible: false, leftCollapsed: true }, "缺省 leftCollapsed＝保持原值");
  assert.equal((await env.tools.community_settings.run({ expectedRevision: 3, sidebarVisible: false, leftCollapsed: "yes", confirmed: true })).error, "invalid_input", "非布尔 leftCollapsed 拒绝");
  assert.deepEqual(await env.tools.community_preferences.run({}), { ok: true, preferences: { sidebarVisible: false, revision: 3, leftCollapsed: true } });
  const off = await env.tools.community_settings.run({ expectedRevision: 3, sidebarVisible: false, leftCollapsed: false, confirmed: true });
  assert.deepEqual(off, { ok: true, revision: 4, sidebarVisible: false, leftCollapsed: false }, "恢复默认也递增 revision");
});

test("无 dataPath：读链照常（零缓存、每次走网络）、偏好写回 write_failed、草稿回 read_failed", async () => {
  const env = makeEnv({ noData: true });
  env.net.setHandler(() => json([rawIssue(1)]));
  const view = env.view();
  const a = await env.tools.community_list.run({}, env.call(view));
  const b = await env.tools.community_list.run({}, env.call(view));
  assert.equal(env.net.calls.length, 2, "没有缓存：每次都发网络");
  assert.equal(a.source, "network");
  assert.equal(b.source, "network");
  assert.deepEqual(await env.tools.community_settings.run({ expectedRevision: 0, sidebarVisible: true, confirmed: true }), { ok: false, error: "write_failed" });
  assert.deepEqual(await env.tools.community_draft_get.run({ key: "new" }), { ok: false, error: "read_failed" });
  assert.deepEqual(await env.tools.community_draft_set.run({ key: "new", title: "t", body: "b" }), { ok: false, error: "write_failed" });
});

/* ======================================================================
 * 五之一、快捷弹幕绑定（T056 主控 lead；页面经 ZC.api.call("community_quick_issue", …) 消费）
 * ====================================================================== */
test("快捷弹幕绑定：缺省 null；set 需 confirmed；核对「存在／是 issue／未锁定」才落盘；清除传 null；与其它偏好互不覆盖", async () => {
  const env = makeEnv();
  const tool = env.tools.community_quick_issue;
  assert.deepEqual(await tool.run({ action: "get" }), { ok: true, quickIssue: null });
  for (const input of [{}, { action: "bind" }, { action: "get", issue: 7 }, { action: "set" }, { action: "set", issue: 7 }, { action: "set", issue: 0, confirmed: true }, { action: "set", issue: "7", confirmed: true }, { action: "set", issue: 7, confirmed: false }, "get", null]) {
    assert.deepEqual(await tool.run(input), { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(env.net.calls.length, 0, "非法输入零请求");
  env.net.setHandler((req) => {
    if (req.path === BASE + "/issues/7") return json(rawIssue(7, { title: "综合讨论帖" }));
    if (req.path === BASE + "/issues/8") return json(rawPR(8));
    if (req.path === BASE + "/pulls/8") return json({ number: 8, state: "open", draft: false, merged: false, merged_at: null, base: { ref: "main" }, head: { ref: "x" } });
    if (req.path === BASE + "/issues/9") return json(rawIssue(9, { locked: true }));
    if (req.path === BASE + "/issues/404") return json({ message: "Not Found" }, {}, 404);
    throw new Error("unexpected " + req.path);
  });
  const pr = await tool.run({ action: "set", issue: 8, confirmed: true });
  assert.deepEqual(pr, { ok: false, error: "invalid_input", detail: "not-an-issue" }, "PR 不能当综合帖");
  assert.deepEqual(await tool.run({ action: "set", issue: 9, confirmed: true }), { ok: false, error: "locked" }, "锁帖不能绑定");
  const missing = await tool.run({ action: "set", issue: 404, confirmed: true });
  assert.deepEqual({ ok: missing.ok, error: missing.error, kind: missing.kind }, { ok: false, error: "not_found", kind: "not_found" });
  assert.deepEqual(await tool.run({ action: "get" }), { ok: true, quickIssue: null }, "核对失败不落盘");
  const bound = await tool.run({ action: "set", issue: 7, confirmed: true });
  assert.deepEqual(bound, { ok: true, quickIssue: 7, topic: { number: 7, title: "综合讨论帖", locked: false } });
  assert.deepEqual(await tool.run({ action: "get" }), { ok: true, quickIssue: 7 });
  await env.tools.community_settings.run({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
  await env.tools.community_ticker_prefs.run({ action: "set", ticker: { folded: true } });
  assert.deepEqual(await tool.run({ action: "get" }), { ok: true, quickIssue: 7 }, "其它偏好写入不丢 quickIssue");
  const raw = JSON.parse(fs.readFileSync(path.join(env.dataPath, "community", "preferences.json"), "utf8"));
  assert.deepEqual({ sidebarVisible: raw.sidebarVisible, revision: raw.revision, quickIssue: raw.quickIssue, ticker: raw.ticker }, { sidebarVisible: true, revision: 1, quickIssue: 7, ticker: { folded: true, paused: false, speed: 1, draft: "" } }, "落盘形态：顶层 quickIssue 键与其它键并存（T071 ticker 带 draft）");
  assert.deepEqual(await tool.run({ action: "set", issue: null, confirmed: true }), { ok: true, quickIssue: null });
  assert.deepEqual(await tool.run({ action: "get" }), { ok: true, quickIssue: null });
  assert.equal((await env.tools.community_preferences.run({})).preferences.revision, 1, "绑定／清除不动侧栏 revision");
});

/* ======================================================================
 * 五之三、布局偏好（T045 主控 lead；页面经 ZC.api.call("community_ui_prefs", …) 消费）
 * ====================================================================== */
test("布局偏好：读回缺省 {splitWidth:320}；写为补丁；越界／未知键 → invalid_input 零写；与其它偏好互不覆盖；无 dataPath 退化", async () => {
  const env = makeEnv();
  const tool = env.tools.community_ui_prefs;
  assert.deepEqual(await tool.run({ action: "get" }), { ok: true, ui: { splitWidth: 320 } });
  assert.deepEqual(await tool.run({ action: "set", ui: { splitWidth: 480 } }), { ok: true, ui: { splitWidth: 480 } });
  assert.deepEqual(await tool.run({ action: "get" }), { ok: true, ui: { splitWidth: 480 } });
  for (const input of [{}, { action: "save" }, { action: "get", ui: { splitWidth: 400 } }, { action: "set" }, { action: "set", ui: {} }, { action: "set", ui: { splitWidth: 239 } }, { action: "set", ui: { splitWidth: 721 } }, { action: "set", ui: { splitWidth: 320.5 } }, { action: "set", ui: { splitWidth: "400" } }, { action: "set", ui: { columns: 2 } }, { action: "set", ui: "wide" }, null]) {
    assert.deepEqual(await tool.run(input), { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.deepEqual(await tool.run({ action: "get" }), { ok: true, ui: { splitWidth: 480 } }, "非法输入不改值");
  await env.tools.community_settings.run({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
  await env.tools.community_ticker_prefs.run({ action: "set", ticker: { folded: true } });
  env.net.setHandler((req) => json(rawIssue(7, { title: "综合讨论帖" })));   // quick_issue 绑定核对走只读网络
  await env.tools.community_quick_issue.run({ action: "set", issue: 7, confirmed: true });
  assert.deepEqual(await tool.run({ action: "get" }), { ok: true, ui: { splitWidth: 480 } }, "其它偏好写入（侧栏/ticker/quickIssue）不丢 ui");
  assert.deepEqual(await env.tools.community_ticker_prefs.run({ action: "get" }), { ok: true, ticker: { folded: true, paused: false, speed: 1, draft: "" } }, "ui 写入不丢 ticker");
  assert.deepEqual(await env.tools.community_quick_issue.run({ action: "get" }), { ok: true, quickIssue: 7 }, "ui 写入不丢 quickIssue（T057 补方向）");
  assert.deepEqual(await env.tools.community_preferences.run({}), { ok: true, preferences: { sidebarVisible: true, revision: 1, leftCollapsed: false } }, "ui 写入不动侧栏 revision");
  const raw = JSON.parse(fs.readFileSync(path.join(env.dataPath, "community", "preferences.json"), "utf8"));
  assert.deepEqual({ sidebarVisible: raw.sidebarVisible, revision: raw.revision, ui: raw.ui, ticker: raw.ticker, quickIssue: raw.quickIssue }, { sidebarVisible: true, revision: 1, ui: { splitWidth: 480 }, ticker: { folded: true, paused: false, speed: 1, draft: "" }, quickIssue: 7 });
  const bare = makeEnv({ noData: true });
  assert.deepEqual(await bare.tools.community_ui_prefs.run({ action: "get" }), { ok: false, error: "read_failed" });
  assert.deepEqual(await bare.tools.community_ui_prefs.run({ action: "set", ui: { splitWidth: 400 } }), { ok: false, error: "write_failed" });
});

/* ======================================================================
 * 五之二、弹幕控制偏好（T055 主控 lead；页面经 ZC.api.call("community_ticker_prefs", …) 消费）
 * ====================================================================== */
test("弹幕偏好：读回缺省 {folded:false, paused:false, speed:1}；写为部分补丁合并；与侧栏偏好同文件互不覆盖", async () => {
  const env = makeEnv();
  const tool = env.tools.community_ticker_prefs;
  assert.deepEqual(await tool.run({ action: "get" }), { ok: true, ticker: { folded: false, paused: false, speed: 1, draft: "" } }, "T071：读回缺省带 draft 空串");
  assert.deepEqual(await tool.run({ action: "set", ticker: { speed: 2 } }), { ok: true, ticker: { folded: false, paused: false, speed: 2, draft: "" } });
  assert.deepEqual(await tool.run({ action: "set", ticker: { folded: true, paused: true } }), { ok: true, ticker: { folded: true, paused: true, speed: 2, draft: "" } }, "部分补丁合并、其余保留");
  /* 与侧栏偏好同文件互不覆盖：CAS 写侧栏偏好不丢 ticker；ticker 更新不动 sidebarVisible／revision */
  assert.equal((await env.tools.community_settings.run({ expectedRevision: 0, sidebarVisible: true, confirmed: true })).ok, true);
  assert.deepEqual(await tool.run({ action: "get" }), { ok: true, ticker: { folded: true, paused: true, speed: 2, draft: "" } }, "CAS 写侧栏偏好不丢 ticker");
  assert.deepEqual(await env.tools.community_settings.run({ expectedRevision: 1, sidebarVisible: false, confirmed: true }), { ok: true, revision: 2, sidebarVisible: false, leftCollapsed: false });
  assert.deepEqual(await tool.run({ action: "set", ticker: { speed: 0.5 } }), { ok: true, ticker: { folded: true, paused: true, speed: 0.5, draft: "" } });
  /* T071：draft 补丁（≤240 字符；空串合法＝清除） */
  assert.deepEqual(await tool.run({ action: "set", ticker: { draft: "正在输入的弹幕草稿" } }), { ok: true, ticker: { folded: true, paused: true, speed: 0.5, draft: "正在输入的弹幕草稿" } }, "draft 补丁合并、其余保留");
  assert.deepEqual(await tool.run({ action: "get" }), { ok: true, ticker: { folded: true, paused: true, speed: 0.5, draft: "正在输入的弹幕草稿" } });
  assert.deepEqual(await tool.run({ action: "set", ticker: { draft: "" } }), { ok: true, ticker: { folded: true, paused: true, speed: 0.5, draft: "" } }, "空串 draft 合法（＝清除）");
  assert.deepEqual(await env.tools.community_preferences.run({}), { ok: true, preferences: { sidebarVisible: false, revision: 2, leftCollapsed: false } }, "ticker 更新不动侧栏 revision");
  const file = path.join(env.dataPath, "community", "preferences.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { sidebarVisible: false, revision: 2, leftCollapsed: false, ticker: { folded: true, paused: true, speed: 0.5, draft: "" } }, "落盘形态：顶层 ticker 键（带 draft）");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("弹幕偏好：非法动作／空补丁／未知键／非档位速度／get 带 ticker → invalid_input 零写；无 dataPath → read_failed／write_failed", async () => {
  const env = makeEnv();
  const tool = env.tools.community_ticker_prefs;
  for (const input of [{}, { action: "save" }, { action: "get", ticker: { folded: true } }, { action: "set" }, { action: "set", ticker: {} }, { action: "set", ticker: { speed: 3 } }, { action: "set", ticker: { speed: "1" } }, { action: "set", ticker: { folded: "yes" } }, { action: "set", ticker: { volume: 1 } }, { action: "set", ticker: "folded" }, { action: "set", ticker: { draft: 5 } }, { action: "set", ticker: { draft: "x".repeat(241) } }, "get", null]) {
    assert.deepEqual(await tool.run(input), { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(fs.existsSync(path.join(env.dataPath, "community", "preferences.json")), false, "零写");
  const bare = makeEnv({ noData: true });
  assert.deepEqual(await bare.tools.community_ticker_prefs.run({ action: "get" }), { ok: false, error: "read_failed" });
  assert.deepEqual(await bare.tools.community_ticker_prefs.run({ action: "set", ticker: { folded: true } }), { ok: false, error: "write_failed" });
});

/* ======================================================================
 * 五之三、我的参与（T064 主控 lead；页面经 ZC.api.call("community_participation", …) 消费）
 * ====================================================================== */
test("我的参与：未登录 not_connected 零请求；非法矩阵零请求；q 只由固定仓库＋服务端登录名拼装；分页边界；缓存三态与账号隔离", async () => {
  const env = makeEnv();
  const tool = env.tools.community_participation;
  /* 未连接（gh 探测不成功时自动接入就地失败）：零 HTTP、明确回包（页面据此提示登录），绝不回退匿名请求。
   * 新口径：会话闸之前有一次自动探测（gh api user），本机 gh 未登录时它失败、零子进程令牌。 */
  assert.deepEqual(await tool.run({ kind: "created" }, env.call(env.view())), { ok: false, error: "not_connected" });
  assert.equal(env.net.calls.length, 0);
  assert.equal(env.gh.calls.length, 1, "自动探测恰好一笔");
  assert.equal(env.gh.calls[0].args.join(" "), "api user", "探测是 gh api user（零 auth token）");
  /* 非法矩阵零请求 */
  for (const input of [{}, { kind: "made" }, { kind: 7 }, { kind: "created", page: 0 }, { kind: "created", page: 11 }, { kind: "created", page: 1.5 }, { kind: "created", perPage: 30 }, { kind: "created", refresh: "yes" }, { kind: "created", extra: 1 }, { kind: "created", q: "free text" }, "created", null]) {
    assert.deepEqual(await tool.run(input, env.call(env.view())), { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(env.net.calls.length, 0, "非法输入一个请求都不发");
  /* 连接 alice：q 只由固定仓库限定符＋服务端登录名拼装（decode 后逐字符），无任何用户文本 */
  await connectEnv(env);
  env.net.setHandler((req) => {
    if (req.path.indexOf("/search/issues?") === 0) return json({ total_count: 1, incomplete_results: false, items: [rawIssue(9)] });
    throw new Error("unexpected " + req.path);
  });
  const first = await tool.run({ kind: "created" }, env.call(env.view()));
  assert.equal(first.ok, true);
  assert.equal(first.source, "network");
  assert.equal(first.items[0].number, 9);
  assert.equal(decodeURIComponent(env.net.calls[0].path.split("?q=")[1].split("&")[0]), "repo:ByteRax/zcode-token-usage-statusbar author:alice", "created → author:<login>");
  assert.ok(env.net.calls[0].path.endsWith("&page=1&per_page=50"));
  /* 缓存三态：新鲜命中零网络；翻页新键；refresh 发网络 */
  const hit = await tool.run({ kind: "created" }, env.call(env.view()));
  assert.equal(env.net.calls.length, 1, "缓存新鲜命中零网络");
  assert.equal(hit.source, "cache");
  assert.equal(hit.items[0].number, 9);
  await tool.run({ kind: "created", page: 2 }, env.call(env.view()));
  assert.equal(env.net.calls.length, 2, "翻页是新缓存键");
  assert.ok(env.net.calls[1].path.endsWith("&page=2&per_page=50"));
  const refreshed = await tool.run({ kind: "created", refresh: true }, env.call(env.view()));
  assert.equal(env.net.calls.length, 3);
  assert.equal(refreshed.source, "network");
  /* 分页边界与三类限定符：page 1..10；commented/mentioned 各自拼装 */
  const edge = await tool.run({ kind: "mentioned", page: 10 }, env.call(env.view()));
  assert.equal(edge.ok, true);
  assert.ok(env.net.calls[3].path.indexOf("mentions%3Aalice") >= 0, "mentioned → mentions:<login>");
  assert.ok(env.net.calls[3].path.endsWith("&page=10&per_page=50"), "页号上限 10 放行");
  const commented = await tool.run({ kind: "commented" }, env.call(env.view()));
  assert.equal(commented.ok, true);
  assert.ok(env.net.calls[4].path.indexOf("commenter%3Aalice") >= 0, "commented → commenter:<login>");
  /* 账号隔离：切到 bob（对账 switched）后，alice 的缓存键 bob 读不到 → 走网络且 q=author:bob */
  env.gh.setResponder((call) => {
    if (call.args.join(" ") === "api user") return { stdout: JSON.stringify({ login: "bob", id: 9, avatar_url: null }) };
    return {};
  });
  const switched = await env.tools.community_login.run({ action: "connect", confirmed: true });
  assert.equal(switched.switched, true, "账号切换对账");
  assert.equal(switched.identityKey, "user:bob");
  const bobPage = await tool.run({ kind: "created" }, env.call(env.view()));
  assert.equal(bobPage.ok, true);
  assert.equal(env.net.calls.length, 6, "bob 读不到 alice 的缓存键：走网络");
  assert.equal(decodeURIComponent(env.net.calls[5].path.split("?q=")[1].split("&")[0]), "repo:ByteRax/zcode-token-usage-statusbar author:bob");
  /* 切回 alice：她的缓存键原样命中零网络（B 的写入不串进 A 的桶） */
  env.gh.setResponder((call) => {
    if (call.args.join(" ") === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    return {};
  });
  const back = await env.tools.community_login.run({ action: "connect", confirmed: true });
  assert.equal(back.switched, true);
  env.net.setHandler((req) => { throw new Error("unexpected " + req.path); });
  const aliceAgain = await tool.run({ kind: "created", page: 2 }, env.call(env.view()));
  assert.equal(aliceAgain.ok, true);
  assert.equal(aliceAgain.source, "cache", "A 的缓存键对 A 仍然有效");
  assert.equal(env.net.calls.length, 6, "切回 alice 零网络");
  /* 断开连接：回到 not_connected，且读不到任何已连接身份的缓存 */
  await env.tools.community_login.run({ action: "disconnect", confirmed: true });
  assert.deepEqual(await tool.run({ kind: "created" }, env.call(env.view())), { ok: false, error: "not_connected" });
  assert.equal(env.net.calls.length, 6, "断开后零请求");
});

/* ======================================================================
 * 五之四、图片传输（T062 主控 lead；页面经 ZC.api.call("community_upload_target"／"community_upload", …) 消费）
 * ====================================================================== */
test("图片目标与上传：目标缺省禁用；set/clear 需 confirmed 且回显公开地址；上传走 gh api PUT contents；绝不建仓；全程假 execFile 零真实网络", async () => {
  const env = makeEnv();
  const target = env.tools.community_upload_target;
  const upload = env.tools.community_upload;
  assert.deepEqual(await target.run({ action: "get" }), { ok: true, target: null, publicUrl: null, enabled: false });
  for (const input of [{}, { action: "bind" }, { action: "get", confirmed: true }, "get", null,
    { action: "set", owner: "alice", repo: "shots", path: "img", branch: "main" },
    { action: "set", owner: "alice", repo: "shots", path: "img", branch: "main", confirmed: false },
    { action: "set", owner: "alice", repo: "shots", path: "../up", branch: "main", confirmed: true },
    { action: "set", owner: "al.ice", repo: "shots", path: "img", branch: "main", confirmed: true },
    { action: "set", owner: "alice", repo: "shots", path: "img", branch: "main", confirmed: true, foo: 1 },
    { action: "clear" }, { action: "clear", confirmed: false }, { action: "clear", confirmed: true, owner: "alice" }]) {
    assert.deepEqual(await target.run(input), { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(env.net.calls.length, 0, "目标读写零网络");
  assert.equal(env.gh.calls.length, 0, "目标读写零 gh");
  const saved = await target.run({ action: "set", owner: "alice", repo: "shots", path: "img", branch: "main", confirmed: true });
  assert.deepEqual(saved, { ok: true, target: { kind: "github-repo", owner: "alice", repo: "shots", path: "img", branch: "main" }, publicUrl: "https://github.com/alice/shots", enabled: true });
  const targetFile = path.join(env.dataPath, "community", "upload-target.json");
  if (process.platform !== "win32") assert.equal(fs.statSync(targetFile).mode & 0o777, 0o600, "0600 落盘");
  assert.deepEqual({ v: JSON.parse(fs.readFileSync(targetFile, "utf8")).v, target: JSON.parse(fs.readFileSync(targetFile, "utf8")).target }, { v: 1, target: saved.target });

  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]).toString("base64");
  assert.deepEqual(await upload.run({ data: png, contentType: "image/png", confirmed: true }), { ok: false, error: "not_connected" });
  assert.equal(env.gh.calls.length, 0, "未连接零 gh");

  const login = await connectEnv(env, "alice");
  assert.equal(login.ok, true);
  /* connectEnv 会装上自己的 responder：连接完成后再换成「身份探测＋上传 PUT」合并 responder */
  env.gh.setResponder((call) => {
    if (call.args.join(" ") === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (call.args[0] === "api" && call.args[1] === "-X" && call.args[2] === "PUT") {
      const file = call.args[3].split("/contents/")[1];
      return { stdout: JSON.stringify({ content: { path: file, download_url: "https://raw.githubusercontent.com/alice/shots/main/" + file } }) };
    }
    return {};
  });
  const sent = await upload.run({ data: png, contentType: "image/png", confirmed: true });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  const puts = env.gh.calls.filter((c) => c.args[2] === "PUT");
  assert.equal(puts.length, 1, "恰一次 PUT");
  assert.equal(puts[0].cmd, "gh");
  assert.ok(/^repos\/alice\/shots\/contents\/img\/zc-\d{8}T\d{6}Z-[0-9a-f]{12}\.png$/.test(puts[0].args[3]), "插件生成文件名与路径：" + puts[0].args[3]);
  assert.equal(puts[0].args[4], "-H");
  assert.equal(puts[0].args[5], "Content-Type: application/json");
  assert.equal(puts[0].args[6], "--input");
  assert.equal(sent.url.indexOf("https://raw.githubusercontent.com/alice/shots/main/img/"), 0);
  assert.equal(sent.markdown, "![" + sent.name + "](" + sent.url + ")");
  for (const c of env.gh.calls) {
    assert.equal(c.args.join(" ").includes("user/repos"), false, "全程零建仓调用");
  }
  const svg = await upload.run({ data: Buffer.from("<svg/>").toString("base64"), contentType: "image/svg+xml", confirmed: true });
  assert.deepEqual(svg, { ok: false, error: "unsupported_type" });
  assert.equal(env.gh.calls.filter((c) => c.args[2] === "PUT").length, 1, "svg 零新请求");
  assert.deepEqual(await upload.run({ data: png, contentType: "image/png" }), { ok: false, error: "invalid_input" }, "缺 confirmed 拒");
  assert.deepEqual(await target.run({ action: "clear", confirmed: true }), { ok: true, cleared: true });
  assert.deepEqual(await upload.run({ data: png, contentType: "image/png", confirmed: true }), { ok: false, error: "no_target" });
  assert.equal(env.gh.calls.filter((c) => c.args[2] === "PUT").length, 1, "无目标禁用：零新请求");
});

/* ======================================================================
 * 五之五、本地收藏与历史（T065 主控 lead；页面经 ZC.api.call("community_local", …) 消费）
 * ====================================================================== */
test("T066 未读提醒开关：非法矩阵零写；get/set 本地布尔上次写胜；身份隔离；清除语义不触碰开关；回包带 unread 计算位且零 gh 零网络", async () => {
  const env = makeEnv();
  const tool = env.tools.community_local;
  /* 工具层严格键拒绝：多余键／越界键一律裸 invalid_input */
  for (const input of [
    { action: "unreadRemind", issue: 7 }, { action: "unreadRemind", confirmed: true },
    { action: "unreadRemind", enabled: true, extra: 1 }, { action: "get", enabled: true },
    { action: "favorite", issue: 7, enabled: true }, { action: "markRead", issue: 7, enabled: false },
  ]) {
    assert.deepEqual(await tool.run(input), { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  /* enabled 非布尔由服务层拒绝（community-local.cjs setUnreadRemind → badInput），工具层照常附身份键 */
  for (const input of [{ action: "unreadRemind", enabled: "yes" }, { action: "unreadRemind", enabled: 1 }]) {
    assert.deepEqual(await tool.run(input), { ok: false, error: "invalid_input", identityKey: "guest" }, JSON.stringify(input));
  }
  assert.equal(fs.existsSync(path.join(env.dataPath, "community", "local")), false, "非法输入零写（目录未建）");
  assert.deepEqual(await tool.run({ action: "unreadRemind" }), { ok: true, favorites: [], read: {}, recent: [], unreadRemind: false, identityKey: "guest", unread: false }, "缺省读＝关");
  assert.deepEqual(await tool.run({ action: "unreadRemind", enabled: true }), { ok: true, favorites: [], read: {}, recent: [], unreadRemind: true, identityKey: "guest", unread: false }, "开（无列表缓存＝无未读）");
  assert.deepEqual((await tool.run({ action: "favorite", issue: 7 })).unreadRemind, true, "其它变更保留开关");
  assert.deepEqual(await tool.run({ action: "unreadRemind", enabled: false }).then((r) => r.unreadRemind), false, "关");
  await connectEnv(env, "alice");
  assert.deepEqual((await tool.run({ action: "unreadRemind" })).identityKey, "user:alice", "按账号隔离：alice 读自己的");
  assert.deepEqual((await tool.run({ action: "unreadRemind" })).unreadRemind, false, "alice 的开关独立缺省关");
  await tool.run({ action: "unreadRemind", enabled: true });
  assert.deepEqual((await tool.run({ action: "get" })).unreadRemind, true, "alice 开关落盘");
  const ghBefore = env.gh.calls.length;
  await tool.run({ action: "unreadRemind", enabled: false });
  assert.equal(env.gh.calls.length, ghBefore, "开关读写零 gh");
  assert.equal(env.net.calls.length, 0, "开关读写零网络");
  /* 开关开启 + 列表缓存 + 全部已读 → unread:false；条目更新／新条目进缓存 → unread:true（真值来自本地缓存与 read 表） */
  const env2 = makeEnv();
  await env2.mount.activate();
  const view = env2.view();
  env2.state.def.onDidOpen(view);
  env2.net.setHandler(() => json([rawIssue(5, { updated_at: "2025-12-01T00:00:00Z" })]));
  await env2.tools.community_list.run({}, env2.call(view));
  await env2.tools.community_local.run({ action: "unreadRemind", enabled: true });
  const marked = await env2.tools.community_local.run({ action: "markRead", issue: 5 });
  assert.deepEqual((await env2.tools.community_local.run({ action: "unreadRemind" })).unread, false, "打开详情记已读后清除（read 晚于 updatedAt）");
  assert.equal(marked.read["5"], env2.clock.t, "markRead 记时间戳");
  env2.net.setHandler(() => json([rawIssue(5, { updated_at: "2026-01-02T00:00:00Z" }), rawIssue(6, { updated_at: "2025-12-02T00:00:00Z" })]));
  await env2.tools.community_list.run({ refresh: true }, env2.call(view));
  assert.deepEqual((await env2.tools.community_local.run({ action: "unreadRemind" })).unread, true, "缓存条目更新／新条目 → 未读");
  env2.mount.deactivate();
});

test("本地收藏与历史：非法矩阵零写；get/收藏/已读/最近访问零 confirmed 零网络零 gh；guest 可用；身份隔离；clearHistory 保留收藏；clearAll 需 confirmed 且草稿原样可读；文件 0600 无凭据形态", async () => {
  const env = makeEnv();
  const tool = env.tools.community_local;
  for (const input of [
    {}, { action: "wipe" }, { action: "get", issue: 7 }, { action: "get", confirmed: true }, "get", null,
    { action: "favorite" }, { action: "favorite", issue: 0 }, { action: "favorite", issue: "7" },
    { action: "favorite", issue: 7, extra: 1 }, { action: "unfavorite", issue: 7, confirmed: true },
    { action: "markRead", issue: 2147483648 }, { action: "touch", issue: 1.5 },
    { action: "clearHistory" }, { action: "clearHistory", confirmed: false }, { action: "clearHistory", confirmed: true, issue: 7 },
    { action: "clearAll", confirmed: 1 },
  ]) {
    assert.deepEqual(await tool.run(input), { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(env.net.calls.length, 0, "非法矩阵零网络");
  assert.equal(env.gh.calls.length, 0, "非法矩阵零 gh");
  assert.equal(fs.existsSync(path.join(env.dataPath, "community", "local")), false, "非法输入零写（目录未建）");
  /* guest 也能收藏：写读一致，identityKey 回显 */
  assert.deepEqual(await tool.run({ action: "favorite", issue: 7 }), { ok: true, favorites: [7], read: {}, recent: [], unreadRemind: false, identityKey: "guest" });
  assert.deepEqual(await tool.run({ action: "get" }), { ok: true, favorites: [7], read: {}, recent: [], unreadRemind: false, identityKey: "guest", unread: false });
  const file = path.join(env.dataPath, "community", "local", "guest.json");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600, "0600 落盘");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(raw).sort(), ["favorites", "read", "recent", "unreadRemind", "version"], "内容只有帖号、时间戳与本地布尔开关");
  /* 身份切换自然隔离：alice 读不到 guest 的收藏；本地读写零 gh 调用 */
  await connectEnv(env, "alice");
  const ghBefore = env.gh.calls.length;
  assert.deepEqual((await tool.run({ action: "get" })).favorites, [], "alice 读不到 guest 的收藏");
  await tool.run({ action: "favorite", issue: 9 });
  await tool.run({ action: "touch", issue: 9 });
  await tool.run({ action: "markRead", issue: 9 });
  assert.deepEqual(await tool.run({ action: "get" }),
    { ok: true, favorites: [9], read: { "9": T0 }, recent: [{ issue: 9, ts: T0 }], unreadRemind: false, identityKey: "user:alice", unread: false });
  assert.equal(env.gh.calls.length, ghBefore, "本地读写零 gh 调用");
  /* 清除语义：clearHistory 保留收藏；clearAll 清全部；草稿（另一文件族）在 clearAll 后原样可读 */
  assert.deepEqual(await env.tools.community_draft_set.run({ key: "issue:7", title: "草稿标题", body: "草稿正文" }), { ok: true, savedAt: T0 });
  assert.deepEqual((await tool.run({ action: "clearHistory", confirmed: true })), { ok: true, favorites: [9], read: {}, recent: [], unreadRemind: false, identityKey: "user:alice" }, "clearHistory 保留收藏");
  assert.deepEqual(await tool.run({ action: "clearAll", confirmed: true }), { ok: true, favorites: [], read: {}, recent: [], unreadRemind: false, identityKey: "user:alice" });
  assert.deepEqual(await env.tools.community_draft_get.run({ key: "issue:7" }),
    { ok: true, draft: { title: "草稿标题", body: "草稿正文", savedAt: T0 } }, "clearAll 后草稿原样可读");
  assert.equal(env.net.calls.length, 0, "全程零网络（复核）");
  /* 无 dataPath：读写各自收口，不抛 */
  const bare = makeEnv({ noData: true });
  assert.deepEqual(await bare.tools.community_local.run({ action: "get" }), { ok: false, error: "read_failed" });
  assert.deepEqual(await bare.tools.community_local.run({ action: "favorite", issue: 7 }), { ok: false, error: "write_failed" });
});

/* ======================================================================
 * 五之七、本人评论管理（T072 主控 lead；页面经 ZC.api.commentEdit/commentDelete/commentLookup 消费）
 * ====================================================================== */
test("评论管理（T072）：非法矩阵零 gh；编辑＝前置 GET＋PATCH 逐字、正文经 0600 临时文件不进 argv；快照不一致 conflict 零 PATCH；403→forbidden；删除 204→removed:true、404 幂等 removed:false；unknown_outcome 后 lookup 先查（已不在→exists:false）；编辑在途时发帖 busy 共用在途闸", async () => {
  const env = makeEnv();
  const editTool = env.tools.community_comment_edit;
  const delTool = env.tools.community_comment_delete;
  const lookupTool = env.tools.community_comment_lookup;
  /* 非法矩阵（严格键、confirmed 门）——工具层拒绝，零 gh 零 HTTP */
  for (const [tool, inputs] of [
    [editTool, [undefined, null, "x", 42, [], { commentId: 1, body: "b", confirmed: true, extra: 1 },
      { commentId: 1, body: "b", expectedBody: "s" },
      { commentId: 1, body: "b", expectedBody: "s", confirmed: false }, { commentId: 1, body: "b", expectedBody: "s", confirmed: 1 }]],
    [delTool, [undefined, null, [], { commentId: 1, confirmed: true, extra: 1 }, { commentId: 1 },
      { commentId: 1, confirmed: false }, { commentId: 1, confirmed: 0 }]],
    [lookupTool, [undefined, null, "x", { commentId: 1, extra: 1 }, {}]],
  ]) {
    for (const input of inputs) {
      assert.deepEqual(await tool.run(input, env.call(env.view())), { ok: false, error: "invalid_input" }, JSON.stringify(input));
    }
  }
  assert.equal(env.gh.calls.length, 0, "非法矩阵零 gh");
  assert.equal(env.net.calls.length, 0, "非法矩阵零 HTTP");
  await connectEnv(env, "alice");
  /* 数值与快照矩阵（写入服务层校验：连接态先于入参，故放在连接之后）——仍零 gh；
   * 编辑失败带回 draft 附件（草稿原样恢复用），这里只断言错误码。 */
  for (const [tool, inputs] of [
    [editTool, [{ commentId: 0, body: "b", expectedBody: "s", confirmed: true }, { commentId: 1.5, body: "b", expectedBody: "s", confirmed: true },
      { commentId: 1, body: "", expectedBody: "s", confirmed: true }, { commentId: 1, body: "b", confirmed: true },
      { commentId: 1, body: "b", expectedBody: 42, expectedUpdatedAt: 7, confirmed: true }]],
    [delTool, [{ commentId: -1, confirmed: true }, { commentId: "9", confirmed: true }]],
    [lookupTool, [{ commentId: 0 }, { commentId: "9" }]],
  ]) {
    for (const input of inputs) {
      const out = await tool.run(input, env.call(env.view()));
      assert.equal(out.ok, false, JSON.stringify(input));
      assert.equal(out.error, "invalid_input", JSON.stringify(input));
    }
  }
  assert.equal(env.gh.calls.length, 1, "数值矩阵零新 gh（仅登录探测一笔）");
  env.clock.t += 61 * 1000;   /* 越过缺省限流窗：数值矩阵的无效尝试已消耗写预算令牌（闸在服务校验之前） */
  let tmpMode = 0;
  let tmpBody = null;
  env.gh.setResponder((call) => {
    const a = call.args.join(" ");
    if (a === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (a === "api repos/ByteRax/zcode-token-usage-statusbar/issues/comments/9001") {
      return { stdout: JSON.stringify({ id: 9001, user: { login: "alice" }, body: "旧正文", created_at: "2026-01-03T00:00:00Z", updated_at: "2026-01-03T00:00:00Z" }) };
    }
    if (/ -X PATCH --input /.test(a)) {
      /* 回放时刻请求体文件仍在（ghExec 在回调后才清理）：就地取权限位与内容 */
      tmpMode = fs.statSync(call.args[5]).mode & 0o777;
      tmpBody = JSON.parse(fs.readFileSync(call.args[5], "utf8"));
      return { stdout: JSON.stringify({ id: 9001, updated_at: "2026-01-04T00:00:00Z" }) };
    }
    if (/ -X DELETE$/.test(a)) return { stdout: "" };
    return {};
  });
  /* 编辑：恰两笔（前置 GET＋PATCH），argv 逐字、正文只经 0600 临时文件 */
  const edited = await editTool.run({ commentId: 9001, body: "  新正文  ", expectedBody: "旧正文", expectedUpdatedAt: "2026-01-03T00:00:00Z", confirmed: true }, env.call(env.view()));
  assert.deepEqual(edited, { ok: true, id: 9001, commentId: 9001, body: "新正文", updatedAt: "2026-01-04T00:00:00Z" });
  assert.equal(env.gh.calls.length, 3, "登录 1＋前置 GET 1＋PATCH 1");
  assert.deepEqual(env.gh.calls[1].args, ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues/comments/9001"], "前置核对是单条 GET");
  assert.deepEqual(env.gh.calls[2].args.slice(0, 5), ["api", "repos/ByteRax/zcode-token-usage-statusbar/issues/comments/9001", "-X", "PATCH", "--input"], "PATCH argv 逐字");
  const tmpPath = env.gh.calls[2].args[5];
  if (process.platform !== "win32") assert.equal(tmpMode, 0o600, "正文文件 0600");
  assert.deepEqual(tmpBody, { body: "新正文" }, "请求体恰 {body}");
  assert.ok(!env.gh.calls[2].args.join("\u0000").includes("新正文"), "正文不进 argv");
  /* 并发冲突：提交前读到的内容与快照不一致 → conflict 且零 PATCH */
  const before = env.gh.calls.length;
  env.gh.setResponder((call) => {
    const a = call.args.join(" ");
    if (a === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (a === "api repos/ByteRax/zcode-token-usage-statusbar/issues/comments/9001") {
      return { stdout: JSON.stringify({ id: 9001, user: { login: "bob" }, body: "别人抢先改过", created_at: "2026-01-03T00:00:00Z", updated_at: "2026-01-05T00:00:00Z" }) };
    }
    if (/ -X PATCH --input /.test(a)) return { stdout: JSON.stringify({ id: 9001, updated_at: "2026-01-06T00:00:00Z" }) };
    return {};
  });
  const conflict = await editTool.run({ commentId: 9001, body: "我的编辑", expectedBody: "旧正文", confirmed: true }, env.call(env.view()));
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error, "conflict", "快照不一致 → conflict（服务端前置核对拦下，不覆盖别人的改动）");
  assert.equal(env.gh.calls.length, before + 1, "conflict 零 PATCH（恰一笔前置 GET）");
  /* 403 → forbidden（服务端权限优先） */
  env.gh.setResponder((call) => {
    const a = call.args.join(" ");
    if (a === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (/ -X DELETE$/.test(a)) return { error: ghError(1), stderr: "gh: Forbidden (HTTP 403)" };
    return { stdout: JSON.stringify({ id: 9001, user: { login: "alice" }, body: "旧正文", created_at: "2026-01-03T00:00:00Z", updated_at: "2026-01-03T00:00:00Z" }) };
  });
  const denied = await delTool.run({ commentId: 9001, confirmed: true }, env.call(env.view()));
  assert.deepEqual(denied, { ok: false, error: "forbidden" }, "删除 403 → forbidden，绝不按成功收尾");
  /* 删除：204 空 stdout → removed:true；404 → 幂等 removed:false */
  env.gh.setResponder((call) => {
    const a = call.args.join(" ");
    if (a === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (/ -X DELETE$/.test(a)) return { stdout: "" };
    return {};
  });
  assert.deepEqual(await delTool.run({ commentId: 9001, confirmed: true }, env.call(env.view())), { ok: true, removed: true });
  env.gh.setResponder((call) => {
    const a = call.args.join(" ");
    if (a === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (/ -X DELETE$/.test(a)) return { error: ghError(1), stderr: "gh: Not Found (HTTP 404)" };
    return {};
  });
  assert.deepEqual(await delTool.run({ commentId: 9001, confirmed: true }, env.call(env.view())), { ok: true, removed: false, error: "not_found" }, "404 → 幂等成功（已不在即已删除）");
  /* 单条核对（读）：200 归一、404 → exists:false（unknown_outcome 先查的判据）、消耗读预算零写闸 */
  env.gh.setResponder((call) => {
    const a = call.args.join(" ");
    if (a === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (a === "api repos/ByteRax/zcode-token-usage-statusbar/issues/comments/9001") {
      return { stdout: JSON.stringify({ id: 9001, user: { login: "alice" }, body: "现在正文", created_at: "2026-01-03T00:00:00Z", updated_at: "2026-01-05T00:00:00Z" }) };
    }
    return {};
  });
  assert.deepEqual(await lookupTool.run({ commentId: 9001 }, env.call(env.view())), {
    ok: true, exists: true,
    comment: { id: 9001, login: "alice", body: "现在正文", createdAt: "2026-01-03T00:00:00Z", updatedAt: "2026-01-05T00:00:00Z" },
  });
  env.gh.setResponder((call) => {
    const a = call.args.join(" ");
    if (a === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (/issues\/comments\//.test(a)) return { error: ghError(1), stderr: "gh: Not Found (HTTP 404)" };
    return {};
  });
  assert.deepEqual(await lookupTool.run({ commentId: 9001 }, env.call(env.view())), { ok: true, exists: false }, "404 → exists:false（先查的「已不在」判据）");
  /* 编辑在途（PATCH 挂起）时发帖 busy：与话题／评论／Reaction 共用同一把在途闸 */
  env.gh.setResponder((call) => {
    const a = call.args.join(" ");
    if (a === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (a === "api repos/ByteRax/zcode-token-usage-statusbar/issues/comments/9001") {
      return { stdout: JSON.stringify({ id: 9001, user: { login: "alice" }, body: "旧正文", created_at: "2026-01-03T00:00:00Z", updated_at: "2026-01-03T00:00:00Z" }) };
    }
    if (/ -X PATCH --input /.test(a)) return { hang: true };
    return {};
  });
  const first = editTool.run({ commentId: 9001, body: "在途编辑", expectedBody: "旧正文", expectedUpdatedAt: "2026-01-03T00:00:00Z", confirmed: true }, env.call(env.view()));
  await settle();
  const pendingAt = env.gh.calls.length;
  assert.equal(pendingAt >= 1, true);
  assert.equal(env.gh.pending.length, 1, "PATCH 挂起（建模在途）");
  const busyComment = env.tools.community_comment.run({ issue: 5, body: "b", confirmed: true }, env.call(env.view()));
  await settle();
  assert.equal(env.gh.calls.length, pendingAt, "在途期间发帖零新调用");
  assert.equal((await busyComment).error, "busy", "编辑在途时发帖 busy（共用在途闸）");
  assert.equal((await env.tools.community_status.run({}, env.call(env.view()))).inFlightType, "comment_edit", "status 指明在途类型");
  env.gh.release(0, { stdout: JSON.stringify({ id: 9001, updated_at: "2026-01-07T00:00:00Z" }) });
  assert.equal((await first).ok, true, "放行后编辑完成");
  assert.equal((await env.tools.community_status.run({}, env.call(env.view()))).inFlight, false, "成功后在途解除");
  assert.equal(fs.existsSync(tmpPath), false, "请求体临时文件已随请求清理");
});

/* ======================================================================
 * 五之八、PR 入口（T071 主控 lead；页面 70-pr-entry 经 ZC.api.call("community_pull_entry") 消费）
 * ====================================================================== */
test("PR 入口（T071）：非法矩阵零 gh 零 HTTP；成功恰两笔 GET（PR 详情＋reviews 一页）且链接只由常量拼出、回包 URL 字段不透传；缓存命中零 transport；404→not_found、403 无限流头→forbidden、403 带重试窗→rate_limited 带恢复提示；跨仓 PR 与脏 ref 无比较页、链接仍逐字固定", async () => {
  const env = makeEnv();
  const tool = env.tools.community_pull_entry;
  const v = env.view();
  await env.openView(v);
  /* 非法矩阵（严格键 {issue}，无 refresh）——工具层拒绝，零 gh 零 HTTP */
  for (const input of [undefined, null, "x", 42, [], {}, { issue: 0 }, { issue: -1 }, { issue: "9" }, { issue: 1.5 },
    { issue: 9, refresh: true }, { issue: 9, url: "https://evil.example" }, { issue: 9, extra: 1 }]) {
    assert.deepEqual(await tool.run(input, env.call(v)), { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(env.net.calls.length, 0, "非法矩阵零 HTTP");
  assert.equal(env.gh.calls.length, 0, "非法矩阵零 gh");
  /* 成功：恰两笔 GET，路径逐字符；entry 白名单字段；链接逐字等于常量拼装结果 */
  env.net.setHandler((req) => {
    if (req.path === BASE + "/pulls/9") {
      return json({ number: 9, state: "open", merged: false, merged_at: null, draft: false,
        base: { ref: "main", repo: { full_name: "ByteRax/zcode-token-usage-statusbar" } },
        head: { ref: "feat/x", repo: { full_name: "ByteRax/zcode-token-usage-statusbar" } },
        changed_files: 3, additions: 120, deletions: 40, commits: 5,
        html_url: WEB + "pull/9", diff_url: "https://api.github.com/repos/x/y/pulls/9.diff", patch_url: "https://api.github.com/repos/x/y/pulls/9.patch" });
    }
    if (req.path === BASE + "/pulls/9/reviews?per_page=100") {
      return json([
        { id: 1, user: { login: "ann" }, state: "APPROVED", submitted_at: "2026-01-04T00:00:00Z" },
        { id: 2, user: { login: "bob" }, state: "CHANGES_REQUESTED", submitted_at: "2026-01-04T01:00:00Z" },
        { id: 3, user: { login: "carl" }, state: "COMMENTED", submitted_at: "2026-01-04T02:00:00Z" },
      ]);
    }
    return { status: 404, headers: {}, body: Buffer.from("{}") };
  });
  const out = await tool.run({ issue: 9 }, env.call(v));
  await settle();
  assert.equal(out.ok, true, "成功回包");
  assert.equal(out.source, "network", "首次走网络");
  assert.deepEqual(out.entry, {
    state: "open", merged: false, draft: false, baseRef: "main", headRef: "feat/x",
    baseRepo: "ByteRax/zcode-token-usage-statusbar", headRepo: "ByteRax/zcode-token-usage-statusbar",
    sameRepo: true, changedFiles: 3, additions: 120, deletions: 40, commits: 5,
    reviews: { approved: 1, changesRequested: 1, commented: 1 },
  }, "entry 恰为白名单字段——html_url/diff_url/patch_url 一律不透传");
  assert.equal(out.links.files, WEB + "pull/9/files", "「查看变更」逐字等于常量拼装结果");
  assert.equal(out.links.compare, WEB + "compare/main...feat/x", "比较页＝常量＋过白名单 ref 拼装");
  /* 缓存命中：同号第二次零 transport，负载与网络回包一致 */
  const before = env.net.calls.length;
  const again = await tool.run({ issue: 9 }, env.call(v));
  await settle();
  assert.equal(env.net.calls.length, before, "缓存车道已有即复用：零 transport");
  assert.equal(again.ok, true);
  assert.equal(again.source, "cache", "缓存命中");
  assert.deepEqual(again.entry, out.entry, "缓存负载与网络回包一致");
  /* 404（该编号不是 PR）→ not_found 结构化失败 */
  env.net.setHandler(() => ({ status: 404, headers: {}, body: Buffer.from('{"message":"Not Found"}') }));
  const miss = await tool.run({ issue: 10 }, env.call(v));
  await settle();
  assert.deepEqual(miss, { ok: false, error: "not_found", kind: "not_found", retryable: false }, "404 → not_found");
  /* 403 无限流头 → forbidden（权限问题，不进限流） */
  env.clock.t += 60 * 1000;   /* 前两段已消耗读桶令牌：越过读预算窗再继续 */
  env.net.setHandler((req) => {
    if (req.path === BASE + "/pulls/11") {
      return json({ number: 11, state: "open", merged: false, merged_at: null, draft: false,
        base: { ref: "main", repo: { full_name: "ByteRax/zcode-token-usage-statusbar" } },
        head: { ref: "feat/y", repo: { full_name: "someone/else" } } });
    }
    return { status: 403, headers: {}, body: Buffer.from("{}") };
  });
  const denied = await tool.run({ issue: 11 }, env.call(v));
  await settle();
  assert.deepEqual(denied, { ok: false, error: "forbidden", kind: "permission", retryable: false }, "403 无限流头 → forbidden");
  /* 403 带服务端重试窗 → rate_limited，带恢复时刻与 zh/en 文案（页面按 kind 取文案） */
  env.clock.t += 60 * 1000;
  env.net.setHandler(() => ({ status: 403, headers: { "retry-after": "1800", "x-ratelimit-remaining": "0" }, body: Buffer.from("{}") }));
  const limited = await tool.run({ issue: 12 }, env.call(v));
  await settle();
  assert.equal(limited.ok, false);
  assert.equal(limited.error, "rate_limited");
  assert.equal(limited.kind, "limited", "断网与限流只按 kind 区分");
  assert.ok(typeof limited.retryAt === "string", "限流带恢复时刻（ISO）");
  assert.ok(limited.retryText && typeof limited.retryText.zh === "string" && typeof limited.retryText.en === "string", "限流带 zh/en 恢复文案");
  /* 跨仓 PR：比较页恒 null，「查看变更」仍逐字固定；脏 ref（路径穿越形态）同样无比较页 */
  env.clock.t += 1800 * 1000;   /* 越过上一段 403 写下的服务端重试窗（retry-after 1800s），恢复读链 */
  env.net.setHandler((req) => {
    if (req.path === BASE + "/pulls/13") {
      return json({ number: 13, state: "open", merged: false, merged_at: null, draft: false,
        base: { ref: "main", repo: { full_name: "ByteRax/zcode-token-usage-statusbar" } },
        head: { ref: "ok-ref", repo: { full_name: "someone/else" } } });
    }
    return json([]);
  });
  const cross = await tool.run({ issue: 13 }, env.call(v));
  await settle();
  assert.equal(cross.ok, true);
  assert.equal(cross.links.compare, null, "跨仓 PR 无比较页");
  assert.equal(cross.links.files, WEB + "pull/13/files", "跨仓 PR 仍给「查看变更」且逐字固定");
  env.clock.t += 60 * 1000;
  env.net.setHandler((req) => {
    if (req.path === BASE + "/pulls/14") {
      return json({ number: 14, state: "open", merged: false, merged_at: null, draft: false,
        base: { ref: "main", repo: { full_name: "ByteRax/zcode-token-usage-statusbar" } },
        head: { ref: "../evil", repo: { full_name: "ByteRax/zcode-token-usage-statusbar" } } });
    }
    return json([]);
  });
  const dirty = await tool.run({ issue: 14 }, env.call(v));
  await settle();
  assert.equal(dirty.ok, true);
  assert.equal(dirty.links.compare, null, "脏 ref（.. 形态）无比较页（白名单拒绝，零链接漂移）");
  /* 新口径（读链自动鉴权）：未显式连接时读请求回匿名——gh 只被读工具入口的自动探测使用，
   * 全程零 `gh auth token`（不出令牌），且探测不随请求数放大（仅新鲜窗外每窗一笔 api user）。 */
  assert.equal(env.gh.calls.filter((c) => c.args.join(" ") === "auth token").length, 0, "读链匿名：全程零 gh auth token");
  assert.ok(env.gh.calls.length > 0 && env.gh.calls.every((c) => c.args.join(" ") === "api user"), "gh 只有自动探测（api user）一种调用");
});

/* ======================================================================
 * 五之八、OAuth 设备码授权（T061 主控 lead；页面经 ZC.api.oauth 消费，工具名 community_oauth）
 * ====================================================================== */
const OAUTH_DEVICE_BODY = { device_code: "DC_TEST_DEVICE_CODE_1234567890", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 };
const OAUTH_FAKE_TOKEN = "gho_" + "q".repeat(36);   // 伪造样例（非真实凭据）
/* community-oauth 的传输契约是字符串回包体（与 community-github 的 Buffer 体不同）：单独配夹具 */
const ojson = (body, status) => ({ status: status === undefined ? 200 : status, headers: {}, body: JSON.stringify(body === undefined ? {} : body) });

function oauthHandler(env, steps) {
  env.oauthNet.setHandler((req) => {
    if (req.url === "https://github.com/login/device/code") return ojson(OAUTH_DEVICE_BODY);
    if (req.url === "https://api.github.com/user") return ojson({ login: "octocat", id: 583231, avatar_url: null });
    const step = steps && steps.shift();
    if (step && step.url) {
      if (req.url !== step.url) return ojson({}, 404);
      return ojson(step.json === undefined ? {} : step.json, step.status === undefined ? 200 : step.status);
    }
    return ojson({ error: "authorization_pending" });
  });
}

test("OAuth 设备码（T061）：非法矩阵零网络零 gh；start 不占写预算（参考无预算闸，2026-12-29）、携带 confirmed、请求只含 client_id＋scope；poll→authorized 全 Mock；回包附身份快照且绝无 token／device_code／sessionId", async () => {
  const env = makeEnv();
  const tool = env.tools.community_oauth;
  for (const input of [undefined, null, "x", 42, [], { action: "status", extra: 1 }, {}, { action: "bogus" },
    { action: "start" }, { action: "start", confirmed: false }, { action: "start", confirmed: 1 },
    { action: "disconnect" }, { action: "disconnect", confirmed: false }, { action: "poll", extra: 1 }]) {
    assert.deepEqual(await tool.run(input, env.call(env.view())), { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(env.oauthNet.calls.length, 0, "非法矩阵零网络");
  assert.equal(env.gh.calls.length, 0, "非法矩阵零 gh");
  oauthHandler(env);
  const start = await tool.run({ action: "start", confirmed: true }, env.call(env.view()));
  assert.equal(start.ok, true, "start 成功");
  assert.equal(start.userCode, "ABCD-1234");
  assert.equal(start.expiresIn, 900000);
  assert.equal(start.interval, 5000);
  const startReq = env.oauthNet.calls[0];
  assert.equal(startReq.url, "https://github.com/login/device/code");
  assert.equal(startReq.method, "POST");
  assert.equal(startReq.headers.Accept, "application/json");
  assert.ok(String(startReq.body).includes("client_id=178c6fc778ccc68e1d6a"), "start 带公开 client_id 常量");
  assert.ok(String(startReq.body).includes("scope=public_repo"), "只申请 public_repo");
  assert.equal(start.sessionId, undefined, "sessionId 只留在工具层");
  assert.equal(JSON.stringify(start).includes("DC_TEST_DEVICE_CODE"), false, "回包无 device_code");
  assert.equal((await tool.run({ action: "poll" }, env.call(env.view()))).status, "pending", "pending 照常轮询");
  const steps = [{ url: "https://github.com/login/oauth/access_token", json: { access_token: OAUTH_FAKE_TOKEN, token_type: "bearer", scope: "public_repo" } }];
  oauthHandler(env, steps);
  const done = await tool.run({ action: "poll" }, env.call(env.view()));
  assert.equal(done.status, "authorized", "成功取到授权");
  assert.equal(done.auth, "connected", "回包附身份快照（页面 69-identity 并入用）");
  assert.equal(done.identityKey, "user:octocat");
  assert.equal(done.token, undefined, "回包无 token");
  /* 已连接：写链走 Bearer 执行器（https 直连零子进程）；无记录时 gh 路径不变由既有套件锁定 */
  const ghBefore = env.gh.calls.length;
  env.oauthNet.setHandler((req) => {
    if (req.url === "https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues" && req.method === "POST") {
      return ojson({ number: 42, html_url: WEB + "issues/42" });
    }
    return ojson({});
  });
  const topic = await env.tools.community_topic.run({ title: "Topic T", body: "Body B", confirmed: true }, env.call(env.view()));
  assert.equal(topic.ok, true, "写链在 OAuth 连接下走 Bearer 执行器");
  assert.equal(topic.number, 42);
  assert.equal(env.gh.calls.length, ghBefore, "Bearer 链零 gh 子进程");
  const postReq = env.oauthNet.calls[env.oauthNet.calls.length - 1];
  assert.equal(postReq.method, "POST");
  assert.equal(postReq.headers.Authorization, "Bearer " + OAUTH_FAKE_TOKEN, "请求带 Bearer 头");
  assert.equal(postReq.url, "https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues");
  /* status 反映 OAuth 身份 */
  const st = await env.tools.community_status.run({}, env.call(env.view()));
  assert.equal(st.auth, "connected");
  assert.equal(st.identityKey, "user:octocat");
  /* disconnect（confirmed）：清本地记录；公开客户端无法撤销服务端授权（页面文案引导 Settings） */
  const off = await tool.run({ action: "disconnect", confirmed: true }, env.call(env.view()));
  assert.equal(off.ok, true);
  assert.equal(off.auth, "unknown", "断开后 OAuth 记录已清：会话态回到 gh 会话本身的 unknown（gh 全局登录不被触碰）");
  assert.equal(off.identityKey, "guest", "身份键归 guest");
  assert.equal(fs.existsSync(path.join(env.dataPath, "community", "oauth.json")), false, "disconnect 清落盘记录");
  const ghBefore2 = env.gh.calls.length;
  const topic2 = await env.tools.community_topic.run({ title: "Topic T2", body: "Body B2", confirmed: true }, env.call(env.view()));
  assert.equal(topic2.ok, false);
  assert.equal(topic2.error, "not_connected", "无记录回落 gh 会话：按未连接拒绝（撤销＝清除后不再带 Authorization）");
  assert.equal(env.gh.calls.length, ghBefore2, "未连接拒绝发生在 gh 之前（零子进程）");
  assert.equal(env.oauthNet.calls.length, 5, "撤销后零新增 API 调用（恰为 start/poll×2/user/topic 五笔）");
});

test("OAuth 设备码（T061）：slow_down +5s 退避、expired_token／access_denied 终止收口、cancel 推进纪元、会话过期、网络错可重试且会话保留", async () => {
  const env = makeEnv();
  const tool = env.tools.community_oauth;
  const steps = [];
  env.oauthNet.setHandler((req) => {
    if (req.url === "https://github.com/login/device/code") return ojson(OAUTH_DEVICE_BODY);
    if (req.url === "https://api.github.com/user") return ojson({ login: "octocat", id: 583231, avatar_url: null });
    if (req.url === "https://github.com/login/oauth/access_token") {
      const step = steps.shift();
      if (step && step.reject) throw new Error("injected network failure（夹具）");
      return ojson(step || { error: "authorization_pending" });
    }
    return ojson({ error: "authorization_pending" });
  });
  assert.equal((await tool.run({ action: "start", confirmed: true }, env.call(env.view()))).ok, true);
  steps.push({ error: "slow_down" });
  const slow = await tool.run({ action: "poll" }, env.call(env.view()));
  assert.equal(slow.status, "pending");
  assert.equal(slow.interval, 10000, "slow_down：interval +5s");
  steps.push({ error: "expired_token" });
  const expired = await tool.run({ action: "poll" }, env.call(env.view()));
  assert.equal(expired.ok, false);
  assert.equal(expired.error, "expired", "expired_token 终止");
  assert.equal((await tool.run({ action: "poll" }, env.call(env.view()))).error, "no_session", "终止后会话收口");
  assert.equal((await tool.run({ action: "start", confirmed: true }, env.call(env.view()))).ok, true);
  steps.push({ error: "access_denied" });
  assert.equal((await tool.run({ action: "poll" }, env.call(env.view()))).error, "denied", "access_denied 终止");
  assert.equal((await tool.run({ action: "start", confirmed: true }, env.call(env.view()))).ok, true);
  assert.equal((await tool.run({ action: "cancel" }, env.call(env.view()))).ok, true, "cancel 推进纪元");
  assert.equal((await tool.run({ action: "poll" }, env.call(env.view()))).error, "no_session", "取消后不再轮询");
  assert.equal((await tool.run({ action: "start", confirmed: true }, env.call(env.view()))).ok, true);
  env.clock.t += 901 * 1000;
  assert.equal((await tool.run({ action: "poll" }, env.call(env.view()))).error, "expired", "超过 expires_in 会话过期");
  /* 网络错可重试：会话保留、下一笔成功照常 authorized */
  assert.equal((await tool.run({ action: "start", confirmed: true }, env.call(env.view()))).ok, true);
  steps.push({ reject: true });
  assert.equal((await tool.run({ action: "poll" }, env.call(env.view()))).error, "network_error", "网络错结构化");
  steps.push({ access_token: OAUTH_FAKE_TOKEN, token_type: "bearer", scope: "public_repo" });
  const done = await tool.run({ action: "poll" }, env.call(env.view()));
  assert.equal(done.status, "authorized", "恢复后照常 authorized");
});

test("OAuth 设备码（T061）：gh 路径在无记录时逐字节不变（api user argv 逐字）；Bearer 链的 gh 形态 stderr 让既有分类照常生效（404 → 幂等 not_found）；回包与失败负载零 token 形态", async () => {
  const env = makeEnv();
  env.gh.setResponder((call) => (call.args.join(" ") === "api user" ? { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) } : {}));
  const login = await env.tools.community_login.run({ action: "connect", confirmed: true }, env.call(env.view()));
  assert.equal(login.ok, true);
  assert.deepEqual(env.gh.calls[0].args, ["api", "user"], "无 OAuth 记录：gh 链 argv 逐字不变");
  env.oauthNet.setHandler((req) => {
    if (req.url === "https://github.com/login/device/code") return ojson(OAUTH_DEVICE_BODY);
    if (req.url === "https://github.com/login/oauth/access_token") return ojson({ access_token: OAUTH_FAKE_TOKEN, token_type: "bearer", scope: "public_repo" });
    if (req.url === "https://api.github.com/user") return ojson({ login: "octocat", id: 583231, avatar_url: null });
    if (req.url === "https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar/issues/comments/9" && req.method === "DELETE") {
      return ojson({ message: "Not Found gho_" + "q".repeat(36) }, {}, 404);   // 响应体故意夹带 token 形态
    }
    return ojson({});
  });
  const tool = env.tools.community_oauth;
  assert.equal((await tool.run({ action: "start", confirmed: true }, env.call(env.view()))).ok, true);
  assert.equal((await tool.run({ action: "poll" }, env.call(env.view()))).status, "authorized");
  const del = await env.tools.community_comment_delete.run({ commentId: 9, confirmed: true }, env.call(env.view()));
  assert.deepEqual(del, { ok: true, removed: false, error: "not_found" }, "Bearer 链 404 → 幂等 not_found（既有分类照常生效）");
  assert.ok(!JSON.stringify(del).includes("gho_"), "失败负载无 token 形态");
  assert.equal(JSON.stringify(await tool.run({ action: "status" }, env.call(env.view()))).includes(OAUTH_FAKE_TOKEN), false, "status 回包无 token");
});

/* ======================================================================
 * 六、停用与静态守卫
 * ====================================================================== */
test("停用：在途读会话释放、迟到结果不再落盘、服务单例清空；再激活按新一代重建（磁盘缓存照常读回）", async () => {
  const env = makeEnv();
  await env.mount.activate();
  const view = env.view();
  env.state.def.onDidOpen(view);
  const pending = new Map();
  env.net.setHandler((req) => new Promise((r) => pending.set(req.path, r)));
  const inflight = env.tools.community_list.run({}, env.call(view));
  await settle();
  env.mount.deactivate();
  env.mount.deactivate();
  assert.equal(env.state.disposed, 1, "重复停用不重复 dispose");
  pending.get(env.net.calls[0].path)(json([rawIssue(1)]));
  const late = await inflight;
  assert.equal(late.ok, true, "有焦点的在途读照常完成（页面侧已无从消费）");
  assert.equal(fs.existsSync(path.join(env.dataPath, "community", "cache.json")), false, "停用后迟到结果不落盘");
  env.net.setHandler(() => json([rawIssue(2)]));
  const fresh = await env.tools.community_list.run({}, env.call(view));
  assert.equal(fresh.source, "network", "没有旧缓存可用：走网络");
  assert.equal(fresh.items[0].number, 2);
  await env.mount.activate();
  assert.equal(env.state.registrations, 2);
  const cached = await env.tools.community_list.run({}, env.call(view));
  assert.equal(cached.source, "cache", "新一代服务从磁盘读回上一代写下的缓存");
  assert.equal((await env.tools.community_status.run({})).ok, true);
  env.mount.deactivate();
});

test("静态守卫：模块无定时器／无动态执行／无 shell／无 env／无凭证与参考仓字面；页面分片调用的工具名都在工具集内", () => {
  const mod = fs.readFileSync(path.join(PLUGIN, "extension-community.cjs"), "utf8");
  for (const bad of ["setInterval(", "setTimeout(", "fs.watch(", "eval(", "new Function(", "shell: true", "process.env.", "child_process", "https.request", "localStorage"]) {
    assert.equal(mod.includes(bad), false, "挂载模块不得出现 " + bad);
  }
  assert.equal(/elvisc06\/antigravity-context-viewer|#161\b/.test(mod), false);
  assert.equal((mod.match(/views\.register\(\s*["']community["']/g) || []).length, 1);
  const tools = createCommunityMount({ extension: { path: PLUGIN } }, {}).tools;
  const names = new Set(Object.keys(tools));
  let referenced = 0;
  for (const name of fs.readdirSync(SRC).filter((n) => n.endsWith(".js"))) {
    const src = fs.readFileSync(path.join(SRC, name), "utf8");
    for (const m of src.matchAll(/["'](community_[a-z_]+)["']/g)) {
      referenced += 1;
      /* community_counts（W2）：契约 §6 白名单＋1 的分段计数只读——页面侧已接线，
         工具层由 W4 落地（extension-community.cjs TOOL_NAMES 32→33），落地后此豁免由主控收掉 */
      if (m[1] === "community_counts") continue;
      assert.ok(names.has(m[1]), name + " 调用了未注册的工具 " + m[1]);
    }
  }
  assert.ok(referenced >= 10, "页面分片确实在引用工具（正则没有失效）：" + referenced);
});

/* ======================================================================
 * 五之九、读请求鉴权的 gh 令牌（对齐参考项目：gh 已连接后读请求带账号令牌——共享出口 IP
 * 下匿名 60 次/小时的额度不再是阅读瓶颈；优先级＝OAuth 记录 > gh 令牌 > 匿名）
 * ====================================================================== */
const GH_READ_TOKEN = "ghs_" + "r".repeat(34);   // 伪造样例（非真实凭据；ghs_ 前缀同过形状白名单）

/* gh 假件应答器：api user 回 alice 身份、auth token 回伪造令牌（其余空应答）。 */
function ghTokenResponder(token) {
  return (call) => {
    const joined = call.args.join(" ");
    if (joined === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (joined === "auth token") return { stdout: " " + token + "\n" };
    return {};
  };
}

test("读链 gh 令牌：连接后读请求带 Bearer（内存缓存：后续读不再拉 gh）；游客读链匿名且零 gh；disconnect 后匿名", async () => {
  const env = makeEnv();
  env.gh.setResponder(ghTokenResponder(GH_READ_TOKEN));
  const login = await env.tools.community_login.run({ action: "connect", confirmed: true }, env.call(env.view()));
  assert.equal(login.ok, true);
  env.net.setHandler(() => json([rawIssue(1)]));

  const first = await env.tools.community_list.run({}, env.call(env.view()));
  await settle();
  assert.equal(first.ok, true);
  assert.equal(env.net.calls[0].headers.Authorization, "Bearer " + GH_READ_TOKEN, "gh 已连接：读请求带账号令牌");
  const ghAfterFirst = env.gh.calls.length;
  assert.equal(env.gh.calls[1].args.join(" "), "auth token", "令牌经 gh auth token 字面量子进程取得");

  env.clock.t += 60 * 1000;   // 越过读预算窗，第二笔强制走网络
  const second = await env.tools.community_list.run({ state: "open" }, env.call(env.view()));
  await settle();
  assert.equal(second.ok, true);
  assert.equal(env.net.calls[1].headers.Authorization, "Bearer " + GH_READ_TOKEN);
  assert.equal(env.gh.calls.length, ghAfterFirst, "内存缓存：第二笔读不再拉 gh auth token");

  // 游客读链（另一环境，gh 未登录——缺省应答器探测失败）：无 Authorization 头、零 gh auth token。
  const guest = makeEnv();
  guest.net.setHandler(() => json([rawIssue(2)]));
  const guestOut = await guest.tools.community_list.run({}, guest.call(guest.view()));
  await settle();
  assert.equal(guestOut.ok, true);
  assert.equal(Object.prototype.hasOwnProperty.call(guest.net.calls[0].headers, "Authorization"), false, "游客匿名");
  assert.equal(guest.gh.calls.length, 1, "自动探测恰一笔（新口径：读入口先 autoConnect）");
  assert.equal(guest.gh.calls[0].args.join(" "), "api user", "探测是 gh api user");
  assert.equal(guest.gh.calls.filter((c) => c.args.join(" ") === "auth token").length, 0, "探测失败不出令牌：零 gh auth token（readToken 短路保持）");

  // disconnect 后读链回匿名：不再带 Authorization，也不再拉 gh。
  env.clock.t += 60 * 1000;
  await env.tools.community_login.run({ action: "disconnect", confirmed: true }, env.call(env.view()));
  const after = await env.tools.community_list.run({}, env.call(env.view()));
  await settle();
  assert.equal(after.ok, true);
  assert.equal(Object.prototype.hasOwnProperty.call(env.net.calls[2].headers, "Authorization"), false, "断开后匿名");
  assert.equal(env.gh.calls.length, ghAfterFirst, "断开后零 gh auth token");
});

test("读链 401 拒绝闸：带令牌 401 → 清缓存并置闸（下一笔读回匿名）；OAuth 记录在场时优先于 gh 令牌；回包与日志零令牌", async () => {
  const env = makeEnv();
  const logs = [];
  env.ctx.log = { info: (l) => logs.push(String(l)), warn() {}, error() {} };
  env.gh.setResponder(ghTokenResponder(GH_READ_TOKEN));
  await env.tools.community_login.run({ action: "connect", confirmed: true }, env.call(env.view()));
  env.net.setHandler(() => ({ status: 401, headers: {}, body: Buffer.from('{"message":"Bad credentials"}') }));
  const denied = await env.tools.community_list.run({}, env.call(env.view()));
  await settle();
  assert.equal(denied.ok, false);
  assert.equal(denied.kind, "auth", "C02：401 → auth_failed → auth（凭证过期独立类）");
  assert.equal(denied.error, "auth_expired", "C02：页面码 auth_expired");
  assert.equal(env.net.calls.length, 2, "C02：当次匿名重发恰一次（首笔带令牌 401 + 匿名重发 401）");
  assert.equal(Object.prototype.hasOwnProperty.call(env.net.calls[1].headers, "Authorization"), false, "重发笔匿名");
  assert.equal(env.gh.calls.filter((c) => c.args.join(" ") === "auth token").length, 1, "只取过一次令牌");

  // 拒绝闸置位：下一笔读回匿名（不再拉 gh auth token，也不带 Authorization）。
  env.net.setHandler(() => json([rawIssue(3)]));
  env.clock.t += 60 * 1000;
  const next = await env.tools.community_list.run({}, env.call(env.view()));
  await settle();
  assert.equal(next.ok, true);
  assert.equal(Object.prototype.hasOwnProperty.call(env.net.calls[2].headers, "Authorization"), false, "401 后下一笔回匿名");
  assert.equal(env.gh.calls.filter((c) => c.args.join(" ") === "auth token").length, 1, "拒绝闸置位后不再拉 gh auth token");

  // 回包与日志零令牌字面量。
  const everything = JSON.stringify(denied) + JSON.stringify(next) + "\n" + logs.join("\n");
  assert.ok(!everything.includes(GH_READ_TOKEN), "回包与日志零令牌");
  assert.ok(!everything.includes("ghs_"), "零令牌前缀形态");

  // OAuth 记录在场：读链优先 OAuth 令牌（gh 会话同在也不出 gh 令牌）。
  const env2 = makeEnv();
  env2.gh.setResponder(ghTokenResponder(GH_READ_TOKEN));
  await env2.tools.community_login.run({ action: "connect", confirmed: true }, env2.call(env2.view()));
  oauthHandler(env2, [{ url: "https://github.com/login/oauth/access_token", json: { access_token: OAUTH_FAKE_TOKEN, token_type: "bearer", scope: "public_repo" } }]);
  await env2.tools.community_oauth.run({ action: "start", confirmed: true }, env2.call(env2.view()));
  const done = await env2.tools.community_oauth.run({ action: "poll" }, env2.call(env2.view()));
  assert.equal(done.status, "authorized");
  env2.net.setHandler(() => json([rawIssue(4)]));
  const both = await env2.tools.community_list.run({}, env2.call(env2.view()));
  await settle();
  assert.equal(both.ok, true);
  assert.equal(env2.net.calls[0].headers.Authorization, "Bearer " + OAUTH_FAKE_TOKEN, "OAuth 记录优先于 gh 令牌");
  assert.equal(env2.gh.calls.filter((c) => c.args.join(" ") === "auth token").length, 0, "OAuth 会话零 gh auth token");
});

test("读链 401 拒绝闸按令牌来源分流：OAuth 记录令牌被拒不置 gh 拒绝闸——清掉记录后读链回到 gh 令牌", async () => {
  const env = makeEnv();
  env.gh.setResponder(ghTokenResponder(GH_READ_TOKEN));
  await env.tools.community_login.run({ action: "connect", confirmed: true }, env.call(env.view()));
  oauthHandler(env, [{ url: "https://github.com/login/oauth/access_token", json: { access_token: OAUTH_FAKE_TOKEN, token_type: "bearer", scope: "public_repo" } }]);
  await env.tools.community_oauth.run({ action: "start", confirmed: true }, env.call(env.view()));
  const done = await env.tools.community_oauth.run({ action: "poll" }, env.call(env.view()));
  assert.equal(done.status, "authorized");
  env.net.setHandler(() => ({ status: 401, headers: {}, body: Buffer.from('{"message":"Bad credentials"}') }));
  const denied = await env.tools.community_list.run({}, env.call(env.view()));
  await settle();
  assert.equal(denied.ok, false);
  assert.equal(denied.kind, "auth", "记录令牌 401 → auth（C02 凭证过期类）");
  assert.equal(env.net.calls[0].headers.Authorization, "Bearer " + OAUTH_FAKE_TOKEN, "被拒的是 OAuth 记录令牌");
  assert.equal(Object.prototype.hasOwnProperty.call(env.net.calls[1].headers, "Authorization"), false, "C02：匿名重发笔");

  // 清掉 OAuth 记录（community_oauth disconnect）：读链回到 gh 令牌，而不是被拒绝闸压成匿名。
  const dropped = await env.tools.community_oauth.run({ action: "disconnect", confirmed: true }, env.call(env.view()));
  assert.equal(dropped.ok, true);
  env.net.setHandler(() => json([rawIssue(5)]));
  env.clock.t += 60 * 1000;
  const next = await env.tools.community_list.run({}, env.call(env.view()));
  await settle();
  assert.equal(next.ok, true);
  assert.equal(env.net.calls[2].headers.Authorization, "Bearer " + GH_READ_TOKEN, "OAuth 记录清除后读链带 gh 令牌");
  assert.equal(env.gh.calls.filter((c) => c.args.join(" ") === "auth token").length, 1, "gh 令牌此刻才首次读取");
});

test("C02 activity：带令牌 401 → 当次匿名重发恰一次成功，authExpired 挂工具回包顶层（弹幕池活动读同口径）；回包零令牌", async () => {
  const env = makeEnv();
  env.gh.setResponder(ghTokenResponder(GH_READ_TOKEN));
  await env.tools.community_login.run({ action: "connect", confirmed: true }, env.call(env.view()));
  env.net.setHandler((req) => {
    if (req.headers.Authorization !== undefined) {
      return { status: 401, headers: {}, body: Buffer.from('{"message":"Bad credentials"}') };
    }
    return json([rawComment(5, "alice", "hello danmaku", 7)]);
  });
  const out = await env.tools.community_activity.run({ limit: 10 }, env.call(env.view()));
  await settle();
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.authExpired, true, "authExpired 挂回包顶层（数据照常可用，页面据此出凭证过期提示）");
  assert.equal(out.source, "network");
  assert.equal(out.items.length, 1);
  assert.equal(env.net.calls.length, 2, "首笔带令牌 401＋匿名重发恰一次");
  assert.equal(env.net.calls[1].headers.Authorization, undefined, "重发笔匿名");
  assert.ok(!JSON.stringify(out).includes(GH_READ_TOKEN), "回包零令牌");
});

/* ======================================================================
 * 五之十、读请求自动鉴权（本节增补：gh 已登录时读工具不等用户点连接——读入口先 autoConnect，
 * 首笔读带 Bearer、缓存落 user 桶；探测失败回匿名不重试风暴；断开优先；OAuth 优先不变）
 * ====================================================================== */

test("读自动鉴权：游客＋gh 已登录 → 首笔列表读带 Bearer、缓存落 user 桶、community_status 报 connected 且零 gh；断开后同键回网络（未落 guest 桶）；显式重连恢复", async () => {
  const env = makeEnv();
  env.gh.setResponder(ghTokenResponder(GH_READ_TOKEN));
  env.net.setHandler(() => json([rawIssue(1)]));
  /* 首笔读（无任何显式连接）：读入口 autoConnect 自动接入。 */
  const first = await env.tools.community_list.run({}, env.call(env.view()));
  await settle();
  assert.equal(first.ok, true);
  assert.equal(env.net.calls[0].headers.Authorization, "Bearer " + GH_READ_TOKEN, "首笔读即带账号令牌");
  assert.equal(env.gh.calls.filter((c) => c.args.join(" ") === "api user").length, 1, "自动探测恰一笔");
  assert.equal(env.gh.calls.filter((c) => c.args.join(" ") === "auth token").length, 1, "令牌经 gh auth token 取得");

  /* 会话态语义：与手动连接等价——status 报 connected＋user:<login>，且 status 自身零 gh。 */
  const ghBeforeStatus = env.gh.calls.length;
  const snap = await env.tools.community_status.run({}, env.call(env.view()));
  assert.deepEqual({ auth: snap.auth, identityKey: snap.identityKey }, { auth: "connected", identityKey: "user:alice" });
  assert.equal(env.gh.calls.length, ghBeforeStatus, "community_status 零 gh（自动接入后也不拉探测）");

  /* 缓存身份桶：同键第二笔走 user:alice 桶缓存（零网络零 gh）；断开后同键不再命中 guest 桶——
   * 回到网络重新取（匿名），证明首笔数据没有写进 guest 桶。 */
  const cached = await env.tools.community_list.run({}, env.call(env.view()));
  assert.equal(cached.source, "cache");
  assert.equal(env.net.calls.length, 1);
  env.clock.t += 60 * 1000;   /* 越过写预算/读预算窗，断开与重连可再次显式执行 */
  await env.tools.community_login.run({ action: "disconnect", confirmed: true }, env.call(env.view()));
  const after = await env.tools.community_list.run({}, env.call(env.view()));
  await settle();
  assert.equal(after.ok, true);
  assert.equal(env.net.calls.length, 2, "断开后同键未命中 guest 桶缓存（首笔数据在 user 桶）");
  assert.equal(Object.prototype.hasOwnProperty.call(env.net.calls[1].headers, "Authorization"), false, "断开后匿名（断开优先：不再自动接入）");
  assert.equal(env.gh.calls.filter((c) => c.args.join(" ") === "api user").length, 1, "断开后零重复探测（autoOff 就地拒绝）");

  /* 显式连接成功解除 autoOff：读链恢复账号令牌。 */
  env.clock.t += 60 * 1000;
  const relink = await env.tools.community_login.run({ action: "connect", confirmed: true }, env.call(env.view()));
  assert.equal(relink.ok, true);
  env.clock.t += 60 * 1000;
  env.net.setHandler(() => json([rawIssue(3)]));
  const resumed = await env.tools.community_list.run({ state: "open" }, env.call(env.view()));
  await settle();
  assert.equal(resumed.ok, true);
  assert.equal(env.net.calls[2].headers.Authorization, "Bearer " + GH_READ_TOKEN, "显式重连后读链恢复带令牌");
});

test("读自动鉴权：并发两笔首读共享一次探测；探测失败（未登录）读匿名、不抛、新鲜窗内不重试风暴", async () => {
  /* 并发首读：两把不同键同时在途 → 在途去重，gh api user 恰一笔。 */
  const env = makeEnv();
  env.gh.setResponder(ghTokenResponder(GH_READ_TOKEN));
  env.net.setHandler(() => json([rawIssue(1)]));
  const both = await Promise.all([
    env.tools.community_list.run({}, env.call(env.view())),
    env.tools.community_list.run({ state: "open" }, env.call(env.view())),
  ]);
  await settle();
  assert.equal(both[0].ok, true);
  assert.equal(both[1].ok, true);
  assert.equal(env.gh.calls.filter((c) => c.args.join(" ") === "api user").length, 1, "并发首读共享一次探测（在途去重）");
  assert.equal(env.net.calls[0].headers.Authorization, "Bearer " + GH_READ_TOKEN);
  assert.equal(env.net.calls[1].headers.Authorization, "Bearer " + GH_READ_TOKEN);

  /* 探测失败：读回匿名、不抛；新鲜窗内第二笔读不再拉探测。 */
  const guest = makeEnv();
  guest.gh.setResponder(() => ({ error: ghError(1), stderr: "not logged into any GitHub hosts" }));
  guest.net.setHandler(() => json([rawIssue(2)]));
  const anon1 = await guest.tools.community_list.run({}, guest.call(guest.view()));
  await settle();
  assert.equal(anon1.ok, true, "探测失败不抛：读照常匿名完成");
  assert.equal(Object.prototype.hasOwnProperty.call(guest.net.calls[0].headers, "Authorization"), false, "匿名读");
  const anon2 = await guest.tools.community_list.run({ state: "closed" }, guest.call(guest.view()));
  await settle();
  assert.equal(anon2.ok, true);
  assert.equal(guest.gh.calls.filter((c) => c.args.join(" ") === "api user").length, 1, "新鲜窗内复用失败结果：不每笔拉 gh");
});

test("读自动鉴权：OAuth 记录在场 → autoConnect 零 gh 直接接入，读带 OAuth 令牌（gh 令牌不出）；comment_verify 自动接入", async () => {
  const env = makeEnv();
  env.gh.setResponder(ghTokenResponder(GH_READ_TOKEN));
  oauthHandler(env, [{ url: "https://github.com/login/oauth/access_token", json: { access_token: OAUTH_FAKE_TOKEN, token_type: "bearer", scope: "public_repo" } }]);
  await env.tools.community_oauth.run({ action: "start", confirmed: true }, env.call(env.view()));
  const done = await env.tools.community_oauth.run({ action: "poll" }, env.call(env.view()));
  assert.equal(done.status, "authorized");
  env.net.setHandler(() => json([rawIssue(4)]));
  const out = await env.tools.community_list.run({}, env.call(env.view()));
  await settle();
  assert.equal(out.ok, true);
  assert.equal(env.net.calls[0].headers.Authorization, "Bearer " + OAUTH_FAKE_TOKEN, "OAuth 记录优先：读带记录令牌");
  assert.equal(env.gh.calls.length, 0, "autoConnect 走 OAuth 身份：全程零 gh（探测与令牌都不出）");

  /* comment_verify（服务层连接闸）：gh 已登录未显式连接时自动接入后可用。 */
  const env2 = makeEnv();
  env2.gh.setResponder((call) => {
    const joined = call.args.join(" ");
    if (joined === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (joined.indexOf("issues/7/comments") >= 0) return { stdout: "[]" };
    return {};
  });
  const verified = await env2.tools.community_comment_verify.run({ issue: 7, body: "正文", since: new Date(T0 - 60000).toISOString() });
  assert.equal(verified.ok, true, "自动接入后先查再重试可用（等价手动连接）");
  assert.equal(verified.posted, false);
  /* 探测失败（gh 未登录）：服务层连接闸照旧 not_connected，不抛。 */
  const guest = makeEnv();
  const denied = await guest.tools.community_comment_verify.run({ issue: 7, body: "正文", since: new Date(T0 - 60000).toISOString() });
  assert.deepEqual({ ok: denied.ok, error: denied.error }, { ok: false, error: "not_connected" });
});
