"use strict";
// tests/community-fix/FIX-009.test.cjs —— 全仓搜索覆盖 PR（FIX-009）回归。
// 缺陷：community-github searchIssues 缺省硬拼 " is:issue"，全仓搜索永远搜不到 PR。
// 修复：入参层新增 kind ∈ all|issue|pr（缺省 all 不附加任何类型限定符）；固定 repo 限定符
// 恒前置、范围不可被用户改变；结果按「仓库 slug＋帖号」去重；PR 状态归一沿用既有纯函数
// （merged_at 非空 → merged、closed 且明确 null → closed、字段缺失 → unknown 不猜、draft 照
// 携带）；类型冲突（用户 q 自带 is:issue／is:pr 与 kind 或彼此冲突）规则＝用户词原样透传、
// kind 限定符追加在后、冲突由 GitHub AND 语义得到空结果如实呈现，不剥改不改写。
// 全部注入假 transport／假桥，零真实网络；查询串一律 decodeURIComponent 后逐项断言。
// 断言写法遵守仓库约定：判空用 assert.ok(x === null)、不固定 sleep。
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const MODULE_PATH = path.join(__dirname, "..", "..", "plugins", "zcode-token-usage-statusbar", "community-github.cjs");
const gh = require(MODULE_PATH);
const { createGithubClient, createRateGate, normalizeState, SEARCH_RATE } = gh;
const H = require(path.join(__dirname, "..", "helpers", "community-view-harness.cjs"));

const REPO_QUAL = "repo:ByteRax/zcode-token-usage-statusbar";
const REPO_URL = "https://api.github.com/repos/ByteRax/zcode-token-usage-statusbar";
const TICK = () => new Promise((resolve) => setImmediate(resolve));

/* 从实际发出的路径取 q 参数并整体解码（逐字符断言的唯一步骤，编码细节由 encodeURIComponent 承担） */
function decodedQ(callPath) {
  const query = String(callPath).replace(/^\/search\/issues\?/, "");
  const qPart = query.split("&").filter((kv) => kv.indexOf("q=") === 0)[0] || "";
  return decodeURIComponent(qPart.slice(2));
}
function qOf(transport, index) {
  return decodedQ(transport.calls[index].path);
}

function fakeClock(start) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; }, value: () => t };
}

/* 假 transport：与 tests/community-github-search.test.cjs 同款夹具（script 单应答／数组／函数）。 */
function mockTransport(script) {
  const calls = [];
  const fn = (req) => {
    calls.push({ method: req.method, path: req.path, headers: req.headers });
    const step = typeof script === "function" ? script(calls[calls.length - 1], calls.length)
      : Array.isArray(script) ? script.shift()
        : script;
    const body = Buffer.from(JSON.stringify(step.body === undefined ? [] : step.body));
    return Promise.resolve({ status: step.status === undefined ? 200 : step.status, headers: step.headers || {}, body: body });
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

/* 原始搜索条目（/search/issues 记录形状：issue 无 pull_request、PR 带 pull_request 包装）。 */
function rawBase(number, over) {
  return Object.assign({
    number, title: "hit " + number, state: "open",
    user: { login: "u" + number }, labels: [{ name: "bug" }], comments: 0,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
    closed_at: null, draft: false, repository_url: REPO_URL,
  }, over || {});
}
const rawIssue = (number, over) => rawBase(number, over);
const rawPull = (number, over) => rawBase(number, Object.assign({
  pull_request: { merged_at: null, url: REPO_URL + "/pulls/" + number },
}, over));

/* ==================================================================
 * A. 客户端层（community-github searchIssues）：kind 车道、冲突、去重、归一、跨页
 * ================================================================== */

test("F01 缺省 kind=all：查询串无 is:issue/is:pr（被修复的缺陷锁在这里）、混合回包全归一、回显 kind 与 deduped", async () => {
  const clock = fakeClock(1000000);
  const gate = createRateGate({ now: clock.now });
  const transport = mockTransport(searchOk({
    body: {
      total_count: 6, incomplete_results: false,
      items: [
        rawIssue(1),
        rawPull(2),
        rawPull(3, { state: "closed", closed_at: "2026-01-03T00:00:00Z", pull_request: { merged_at: "2026-01-04T00:00:00Z", url: REPO_URL + "/pulls/3" } }),
        rawPull(4, { draft: true }),
        rawPull(5, { state: "closed", closed_at: "2026-01-03T00:00:00Z", pull_request: { merged_at: null, url: REPO_URL + "/pulls/5" } }),
        rawPull(6, { state: "closed", closed_at: "2026-01-03T00:00:00Z", pull_request: { url: REPO_URL + "/pulls/6" } }),   /* 缺 merged_at 字段 */
      ],
    },
  }));
  const client = createGithubClient({ transport: transport, rateGate: gate, now: clock.now });
  const result = await client.searchIssues({ q: "hello" });
  assert.equal(result.ok, true);
  assert.equal(transport.calls.length, 1);
  const q = qOf(transport, 0);
  assert.equal(q, REPO_QUAL + " hello", "缺省查询串＝固定仓库限定符＋搜索词（FIX-009 前是 repo:… is:issue hello）");
  assert.ok(q.indexOf("is:issue") < 0, "缺省不附加 is:issue");
  assert.ok(q.indexOf("is:pr") < 0, "缺省不附加 is:pr");
  assert.ok(q.indexOf("state:") < 0, "缺省 state=all 也不附加 state 限定符");
  assert.equal(result.kind, "all", "回显生效的 kind");
  assert.equal(result.deduped, 0);
  assert.equal(result.items.length, 6, "六种形态全归一（删除记录之外不丢条目）");
  assert.equal(result.totalCount, 6);
  assert.equal(result.incompleteResults, false);
  assert.equal(gate.searchRemaining(), SEARCH_RATE.capacity - 1, "缺省 all 照常走 search 预算桶");
  await TICK();
});

test("F02 kind 矩阵：issue→is:issue、pr→is:pr、all→无；与 state 组合；回显 kind", async () => {
  const transport = mockTransport(searchOk());
  const client = createGithubClient({ transport: transport });
  const r1 = await client.searchIssues({ q: "x", kind: "issue" });
  assert.equal(r1.ok, true);
  assert.equal(qOf(transport, 0), REPO_QUAL + " is:issue x");
  assert.ok(qOf(transport, 0).indexOf("is:pr") < 0);
  assert.equal(r1.kind, "issue");
  const r2 = await client.searchIssues({ q: "x", kind: "pr" });
  assert.equal(r2.ok, true);
  assert.equal(qOf(transport, 1), REPO_QUAL + " is:pr x");
  assert.ok(qOf(transport, 1).indexOf("is:issue") < 0);
  assert.equal(r2.kind, "pr");
  const r3 = await client.searchIssues({ q: "x", kind: "pr", state: "closed" });
  assert.equal(r3.ok, true);
  assert.equal(qOf(transport, 2), REPO_QUAL + " is:pr state:closed x", "kind 与 state 限定符按固定次序叠加");
  const r4 = await client.searchIssues({ q: "x", kind: "all" });
  assert.equal(r4.ok, true);
  assert.equal(qOf(transport, 3), REPO_QUAL + " x", "显式 all 与缺省一致：无类型限定符");
  assert.equal(r4.kind, "all");
  assert.equal(transport.calls.length, 4);
});

test("F03 非法 kind：大小写敏感、非枚举、非串一律 invalid_input 零请求零预算", async () => {
  const clock = fakeClock(1000000);
  const gate = createRateGate({ now: clock.now });
  const transport = mockTransport(searchOk());
  const client = createGithubClient({ transport: transport, rateGate: gate, now: clock.now });
  for (const kind of ["PR", "Issue", "issues", "pulls", "", 42, null, true]) {
    const result = await client.searchIssues({ q: "x", kind: kind });
    assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: "invalid_input" }, "kind=" + String(kind));
  }
  assert.equal(transport.calls.length, 0, "非法 kind 零请求");
  assert.equal(gate.searchRemaining(), SEARCH_RATE.capacity, "零预算消耗");
  /* 未知键照旧拒绝（kind 进了严格键集，但其它键仍进不来） */
  const extra = await client.searchIssues({ q: "x", kind: "all", sort: "created" });
  assert.equal(extra.error, "invalid_input");
  assert.equal(transport.calls.length, 0);
});

test("F04 固定仓库不可被 kind 改变：repo: 覆盖尝试在任何 kind 下都零请求", async () => {
  const transport = mockTransport(searchOk());
  const client = createGithubClient({ transport: transport });
  for (const kind of ["all", "issue", "pr"]) {
    const result = await client.searchIssues({ q: "repo:octocat/other", kind: kind });
    assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: "invalid_input" }, "kind=" + kind);
  }
  /* kind 也不接受伪装成输入的仓库限定：is:pr 拼进 qualifier 的来源只有常量 */
  const ok = await client.searchIssues({ q: "x", kind: "pr" });
  assert.equal(ok.ok, true);
  assert.ok(qOf(transport, 0).startsWith(REPO_QUAL + " is:pr "), "repo 限定恒由常量前置");
  assert.equal(transport.calls.length, 1, "三次拒绝 + 一次放行");
});

test("F05 类型冲突规则：用户词里的 is:issue／is:pr 原样透传不剥不改，与 kind 冲突由 AND 语义得空结果如实呈现", async () => {
  const transport = mockTransport([
    searchOk({ body: { total_count: 0, incomplete_results: false, items: [] } }),
    searchOk({ body: { total_count: 0, incomplete_results: false, items: [] } }),
  ]);
  const client = createGithubClient({ transport: transport });
  /* kind=pr 而 q 自带 is:issue：两边都不改写——GitHub AND 语义空结果，按普通空结果返回 */
  const conflict = await client.searchIssues({ q: "is:issue", kind: "pr" });
  assert.equal(conflict.ok, true);
  assert.equal(qOf(transport, 0), REPO_QUAL + " is:pr is:issue", "kind 限定符追加在用户词之后，用户词逐字保留");
  assert.deepEqual(conflict.items, []);
  assert.equal(conflict.totalCount, 0, "空结果不是错误");
  /* 用户词同时带 is:issue is:pr（缺省 all）：同样原样透传 */
  const both = await client.searchIssues({ q: "is:issue is:pr" });
  assert.equal(both.ok, true);
  assert.equal(qOf(transport, 1), REPO_QUAL + " is:issue is:pr");
  assert.deepEqual(both.items, []);
  assert.equal(transport.calls.length, 2, "冲突不改写＝仍按用户输入真实发请求");
});

test("F06 按「仓库 slug＋帖号」去重：同仓同号留首见；异仓同号不误并；缺 repository_url 退化按帖号", async () => {
  const transport = mockTransport(searchOk({
    body: {
      total_count: 5, incomplete_results: false,
      items: [
        rawIssue(1, { title: "first" }),
        rawIssue(1, { title: "dup-same-repo" }),                                   // 同仓同号 → 丢弃
        rawIssue(1, { title: "other-repo", repository_url: "https://api.github.com/repos/other/repo" }),  // 异仓同号 → 保留
        rawIssue(2, { repository_url: undefined }),                                // 缺 slug → 键退化
        rawIssue(2, { title: "dup-no-slug", repository_url: undefined }),          // 同号缺 slug → 丢弃
      ],
    },
  }));
  const client = createGithubClient({ transport: transport });
  const result = await client.searchIssues({ q: "x" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.items.map((i) => i.title), ["first", "other-repo", "hit 2"], "首见保留、异仓不并");
  assert.equal(result.deduped, 2, "丢弃数如实计数");
  assert.equal(result.items.length, 3);
});

test("F07 PR 状态归一（normalizeState 消费回包条目）：merged／closed 未合并／关闭缺 merged_at 不猜／draft／open／缺 pull_request", async () => {
  const transport = mockTransport(searchOk({
    body: {
      total_count: 6, incomplete_results: false,
      items: [
        rawPull(3, { state: "closed", pull_request: { merged_at: "2026-01-04T00:00:00Z", url: REPO_URL + "/pulls/3" } }),
        rawPull(5, { state: "closed", pull_request: { merged_at: null, url: REPO_URL + "/pulls/5" } }),
        rawPull(4, { draft: true }),
        rawPull(2),
        rawIssue(1),
        { number: 0, title: "deleted" },                  // 非法记录照旧跳过
      ],
    },
  }));
  const client = createGithubClient({ transport: transport });
  const result = await client.searchIssues({ q: "x", kind: "all" });
  assert.equal(result.items.length, 5);
  const byNumber = new Map(result.items.map((i) => [i.number, i]));
  const merged = normalizeState(byNumber.get(3));
  assert.deepEqual([merged.kind, merged.state, merged.merged, merged.needsPullLookup], ["pull", "merged", true, false], "merged_at 非空 → merged");
  const closedNotMerged = normalizeState(byNumber.get(5));
  assert.deepEqual([closedNotMerged.kind, closedNotMerged.state, closedNotMerged.merged], ["pull", "closed", false], "closed 且 merged_at 明确 null ≠ merged");
  assert.ok(closedNotMerged.needsPullLookup === false);
  const draft = byNumber.get(4);
  assert.equal(draft.draft, true, "draft 原样携带");
  assert.deepEqual([normalizeState(draft).kind, normalizeState(draft).state], ["pull", "open"]);
  const open = normalizeState(byNumber.get(2));
  assert.deepEqual([open.kind, open.state, open.merged], ["pull", "open", false]);
  const issue = normalizeState(byNumber.get(1));
  assert.deepEqual([issue.kind, issue.state, issue.merged], ["issue", "open", null], "无 pull_request 包装 → 话题");
  assert.ok(byNumber.get(1).draft === false, "话题的 draft 恒 false（PR 专属语义不外溢）");
  /* 「关闭且 merged_at 字段整体缺失」的守卫在 raw 层（列表／详情 enrich 链同一入口）：
   * unknown + needsPullLookup，绝不猜成 merged——摘要归一会把字段缺失改写成显式 null
   * （normalizeIssueSummary 既有口径，与 community_list 相同，本卡不放宽），因此搜索摘要
   * 链里该形态按未合并 closed 呈现；raw 守卫确保任何直接消费原始记录的链路不会臆断。 */
  const rawMissing = { number: 6, title: "hit 6", state: "closed", repository_url: REPO_URL, pull_request: { url: REPO_URL + "/pulls/6" } };
  const verdict = normalizeState(rawMissing);
  assert.deepEqual([verdict.kind, verdict.state, verdict.merged], ["pull", "unknown", null], "raw 层缺 merged_at 不猜 merged");
  assert.equal(verdict.needsPullLookup, true, "交详情链补查，不在搜索层臆断");
});

test("F08 跨页：page/per_page 逐字符、Link 头 next/last 优先、各页独立去重不串页", async () => {
  const transport = mockTransport((req, n) => {
    if (n === 1) {
      return searchOk({
        headers: { link: '<https://api.github.com/search/issues?q=x&page=2>; rel="next", <https://api.github.com/search/issues?q=x&page=7>; rel="last"' },
        body: { total_count: 130, incomplete_results: false, items: [rawIssue(1), rawIssue(2)] },
      });
    }
    return searchOk({
      headers: { link: '<https://api.github.com/search/issues?q=x&page=3>; rel="next"' },
      body: { total_count: 130, incomplete_results: false, items: [rawIssue(2, { title: "again" }), rawIssue(2, { title: "dup-in-page" }), rawIssue(3)] },
    });
  });
  const client = createGithubClient({ transport: transport });
  const page1 = await client.searchIssues({ q: "x", page: 1, perPage: 25 });
  assert.equal(page1.ok, true);
  assert.ok(transport.calls[0].path.endsWith("&page=1&per_page=25"));
  assert.deepEqual(page1.items.map((i) => i.number), [1, 2]);
  assert.equal(page1.deduped, 0);
  assert.equal(page1.hasNext, true, "Link next 且本页非空");
  assert.equal(page1.totalPages, 7, "totalPages 优先 Link last");
  const page2 = await client.searchIssues({ q: "x", page: 2, perPage: 25 });
  assert.equal(page2.ok, true);
  assert.ok(transport.calls[1].path.endsWith("&page=2&per_page=25"), "第二页逐字符（kind=all 下跨页 URL 同构）");
  assert.equal(qOf(transport, 1), qOf(transport, 0), "两页查询串逐字一致（只有 page 变）");
  assert.deepEqual(page2.items.map((i) => i.number), [2, 3], "第 2 页与第 1 页的同号记录不跨页合并（每页独立呈现，去重只在本回包内）");
  assert.equal(page2.items[0].title, "again", "同号跨页以本页服务端记录为准");
  assert.equal(page2.deduped, 1, "第 2 页内部的重复仍被去掉");
  assert.equal(page2.hasNext, true);
  assert.equal(page2.totalPages, 6, "无 Link last 时按 totalCount 上取整兜底（130/25 → 6）");
  assert.equal(transport.calls.length, 2);
});

test("F09 generation 守卫与 kind 并存：形状非法 invalid_input、发出前已过期零请求", async () => {
  const transport = mockTransport(searchOk());
  const client = createGithubClient({ transport: transport });
  const badShape = await client.searchIssues({ q: "x", kind: "pr", generation: 7 });
  assert.equal(badShape.error, "invalid_input");
  const token = Object.freeze({ id: 1, isCurrent: () => false });
  const cancelled = await client.searchIssues({ q: "x", kind: "pr", generation: token });
  assert.deepEqual({ ok: cancelled.ok, error: cancelled.error }, { ok: false, error: "cancelled" }, "过期零请求");
  assert.equal(transport.calls.length, 0);
});

/* ==================================================================
 * B. 页面层（49-search 经假桥）：本地转远端、混合回包的话题／PR 分类展示
 * ================================================================== */

const INDEX_ITEMS = [
  { number: 7, title: "feat: 搜索框", state: "open", user: "alice", labels: ["gui"], comments: 0, kind: "issue", status: "open", merged: null, pull_request: null },
  { number: 12, title: "fix crash on search", state: "open", user: "bob", labels: ["bug"], comments: 1, kind: "pull", status: "open", merged: false, draft: false, pull_request: { merged_at: null } },
  { number: 5, title: "docs readme", state: "closed", user: "carol", labels: [], comments: 0, kind: "pull", status: "merged", merged: true, draft: false, pull_request: { merged_at: "2026-01-04T00:00:00Z" } },
];
const LIST_OK = { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0, items: INDEX_ITEMS };
const REMOTE_ITEMS = [
  { number: 11, title: "remote hit issue", state: "open", user: "dave", labels: [], comments: 0, kind: "issue", status: "open", merged: null, pull_request: null },
  { number: 13, title: "remote hit pr open", state: "open", user: "erin", labels: [], comments: 0, kind: "pull", status: "open", merged: false, draft: false, pull_request: { merged_at: null } },
  { number: 14, title: "remote hit pr merged", state: "closed", user: "frank", labels: [], comments: 0, kind: "pull", status: "merged", merged: true, draft: false, pull_request: { merged_at: "2026-01-05T00:00:00Z" } },
];
const TOOLS = {
  community_list: LIST_OK,
  community_ready: { ok: true },
};

const type = (view, text) => {
  const input = view.el("zc-search-input");
  input.value = text;
  input.fire("input", {});
  return input;
};

test("F10 本地转远端：输入即时本地命中（索引含 PR）、回车才发全仓；工具入参只有 q（缺省 all 在扩展侧）", async () => {
  const view = await H.boot(Object.assign({}, TOOLS, {
    community_search: (input) => ({
      ok: true, q: input && input.q, page: 1, perPage: 50, hasNext: false, totalPages: 1,
      totalCount: 3, incompleteResults: false, items: REMOTE_ITEMS,
    }),
  }));
  await H.flush();
  type(view, "crash");
  await H.flush();
  assert.equal(view.zc.filters.mode(), "local", "输入先落本地车道");
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => i.number)), [12], "本地命中含 PR 条目（索引本就混合）");
  assert.equal(H.callsOf(view, "community_search").length, 0, "打字不发全仓");
  view.click("#zc-search-repo");
  await H.flush();
  const calls = H.callsOf(view, "community_search");
  assert.equal(calls.length, 1, "按钮立即发全仓");
  assert.deepEqual(Object.assign({}, calls[0].input), { q: "crash" }, "页面不新增类型参数（kind 默认 all 落在扩展客户端）");
  assert.equal(view.zc.filters.mode(), "repo", "本地结果被全仓结果整组替换");
  assert.deepEqual(view.plain(view.zc.filters.rawItems().map((i) => [i.number, i.kind])), [[11, "issue"], [13, "pull"], [14, "pull"]], "混合回包进模型且 kind 可判");
  await H.flush();
});

test("F11 混合回包状态行带话题／PR 分类计数；清空退出恢复且分类计数一并复位", async () => {
  const view = await H.boot(Object.assign({}, TOOLS, {
    community_search: (input) => ({
      ok: true, q: input && input.q, page: 1, perPage: 50, hasNext: false, totalPages: 1,
      totalCount: 3, incompleteResults: false, items: REMOTE_ITEMS,
    }),
  }));
  await H.flush();
  type(view, "remote hit");
  view.click("#zc-search-repo");
  await H.flush();
  const status = view.el("zc-search-status").textContent;
  assert.ok(status.includes("全仓结果 3 条"), "总数照旧在场");
  assert.ok(status.includes("话题 1 · PR 2"), "FIX-009：状态行分类计数（混合回包按 kind 归类）");
  view.click("#zc-search-clear");
  await H.flush();
  assert.equal(view.zc.filters.mode(), "list", "清空退出搜索");
  assert.ok(view.el("zc-search-status").textContent.indexOf("全仓结果") < 0, "退出后状态行不再显示全仓分类");
  /* 纯话题回包（0 PR）与纯 PR 回包（0 话题）计数不撒谎 */
  view.tool("community_search", () => ({
    ok: true, q: "x", page: 1, perPage: 50, hasNext: false, totalPages: 1,
    totalCount: 2, incompleteResults: false, items: [REMOTE_ITEMS[1], REMOTE_ITEMS[2]],
  }));
  type(view, "pulls only");
  view.click("#zc-search-repo");
  await H.flush();
  assert.ok(view.el("zc-search-status").textContent.includes("话题 0 · PR 2"), "纯 PR 回包如实计数");
});
