"use strict";
// T033 PR 状态回归：pull_request 标记区分 issue/pull、状态归一（open/closed/merged/unknown、closed ≠ merged、
// draft 覆盖）、列表缺 merged_at 时 needsPullLookup、resolvePull 按需查详情（路径逐字符、404 → not_pull）、
// mergePullMeta 按编号合并（查不到保持 unknown、脏条目跳过）、enrichPullStates 批量补全（上限 30 截断、
// 单条失败不扩散、零待查零请求、输入非法不抛）、与 T032 mergeIssuePages 去重协作、源码静态守卫。
// 全部走注入的假 transport，零真实网络；不修改 T031/T032 的既有测试文件。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const MODULE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", "community-github.cjs");
const gh = require(MODULE_PATH);

const REPO_BASE = "/repos/ByteRax/zcode-token-usage-statusbar";
const ENRICHED_KEYS = ["number", "title", "state", "user", "labels", "comments",
  "created_at", "updated_at", "closed_at", "draft", "pull_request", "kind", "pull"];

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

// 归一摘要形状的条目（T032 normalizeIssueSummary 产物形状）。prExtra 覆盖 pull_request 内层键。
function pullSummary(number, state, prExtra, extra) {
  return Object.assign({
    number: number, title: "pr " + number, state: state, user: "user" + number,
    labels: [], comments: 0, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
    closed_at: null, draft: false,
    pull_request: Object.assign({ merged_at: null, url: "https://api.github.com/repos/ByteRax/x/pulls/" + number }, prExtra || {}),
  }, extra || {});
}

// 列表常态（pull_request 整体替换、无 merged_at 键）的待查 PR 摘要：closed 且无法判定 merged 与否。
function pendingPullSummary(number, extra) {
  const base = pullSummary(number, "closed");
  base.pull_request = { url: "https://api.github.com/repos/ByteRax/x/pulls/" + number };
  return Object.assign(base, extra || {});
}

function issueSummary(number, state, extra) {
  return Object.assign({
    number: number, title: "post " + number, state: state, user: "u", labels: [], comments: 0,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z", closed_at: null,
    draft: false, pull_request: null,
  }, extra || {});
}

// PR 详情记录（GET /pulls/<n> 的 data）。
function pullDetail(number, extra) {
  return Object.assign({
    number: number, state: "open", merged: false, merged_at: null, draft: false,
    base: { ref: "main" }, head: { ref: "feat-" + number },
  }, extra || {});
}

/* ---------------------------------------------------------------- 状态归一 */

test("T01 普通帖归一：open/closed 原样、pull_request:null 归 issue、非法 state 与脏输入归 unknown", () => {
  assert.deepEqual(gh.normalizeState(issueSummary(1, "open")),
    { kind: "issue", state: "open", merged: null, draft: null, mergedAt: null, needsPullLookup: false });
  assert.deepEqual(gh.normalizeState(issueSummary(2, "closed")),
    { kind: "issue", state: "closed", merged: null, draft: null, mergedAt: null, needsPullLookup: false });
  assert.equal(gh.normalizeState({ number: 3, state: "open", pull_request: null }).kind, "issue");
  assert.equal(gh.normalizeState({ number: 4, state: "blocked" }).state, "unknown");
  assert.equal(gh.normalizeState({ number: 5 }).state, "unknown");
  for (const dirty of [null, undefined, 42, "x", []]) {
    assert.deepEqual(gh.normalizeState(dirty),
      { kind: "issue", state: "unknown", merged: null, draft: null, mergedAt: null, needsPullLookup: false });
  }
});

test("T02 PR 列表记录 merged_at 非空串 → merged（最高优先，state 矛盾也让位）", () => {
  const merged = gh.normalizeState(pullSummary(10, "closed", { merged_at: "2026-03-02T12:00:00Z" }));
  assert.deepEqual(merged,
    { kind: "pull", state: "merged", merged: true, draft: false, mergedAt: "2026-03-02T12:00:00Z", needsPullLookup: false });
  const contradictory = gh.normalizeState(pullSummary(11, "open", { merged_at: "2026-03-02T12:00:00Z" }, { draft: true }));
  assert.deepEqual([contradictory.state, contradictory.merged, contradictory.draft], ["merged", true, true]);
});

test("T03 PR open 且 draft:true → open 且 draft:true", () => {
  const draft = gh.normalizeState(pullSummary(20, "open", {}, { draft: true }));
  assert.deepEqual(draft,
    { kind: "pull", state: "open", merged: false, draft: true, mergedAt: null, needsPullLookup: false });
});

test("T04 PR open（无 draft 字段）→ open 且 draft:false", () => {
  const plain = gh.normalizeState({ number: 21, state: "open", pull_request: { url: "https://api.github.com/x" } });
  assert.deepEqual(plain,
    { kind: "pull", state: "open", merged: false, draft: false, mergedAt: null, needsPullLookup: false });
});

test("T05 PR closed 且 merged_at 显式 null（字段存在）→ closed，merged:false（closed 不等于 merged）", () => {
  const closed = gh.normalizeState(pullSummary(30, "closed", { merged_at: null }, { closed_at: "2026-03-03T00:00:00Z" }));
  assert.deepEqual(closed,
    { kind: "pull", state: "closed", merged: false, draft: false, mergedAt: null, needsPullLookup: false });
  assert.notEqual(closed.state, "merged");   // 规格 §8：closed ≠ merged
});

test("T06 PR closed 且 merged_at 字段缺失（列表常态）→ unknown + needsPullLookup", () => {
  const unknown = gh.normalizeState(pendingPullSummary(31));
  assert.deepEqual(unknown,
    { kind: "pull", state: "unknown", merged: null, draft: false, mergedAt: null, needsPullLookup: true });
});

test("T07 非法 state → unknown（PR 与普通帖同规），不标 needsPullLookup", () => {
  for (const state of ["merged", "MERGED", "", 42, undefined]) {
    const pr = gh.normalizeState(pullSummary(40, state));
    assert.deepEqual([pr.kind, pr.state, pr.merged, pr.needsPullLookup], ["pull", "unknown", null, false], String(state));
    const issue = gh.normalizeState(issueSummary(41, state));
    assert.deepEqual([issue.kind, issue.state], ["issue", "unknown"], String(state));
  }
});

/* ---------------------------------------------------------------- 按需查详情 */

test("T08 resolvePull：请求路径逐字符 /repos/ByteRax/zcode-token-usage-statusbar/pulls/42，详情归一含 base/head ref", async () => {
  const transport = mockTransport([
    { body: pullDetail(42, { state: "closed", merged_at: null }) },
    { body: pullDetail(43, { state: "closed", merged: true, merged_at: "2026-03-05T08:00:00Z", draft: false }) },
    { body: pullDetail(44, { state: "open", draft: true }) },
  ]);
  const client = gh.createGithubClient({ transport });
  const closed = await client.resolvePull(42);
  assert.equal(transport.calls[0].method, "GET");
  assert.equal(transport.calls[0].path, "/repos/ByteRax/zcode-token-usage-statusbar/pulls/42");
  assert.deepEqual(closed,
    { ok: true, status: 200, number: 42, kind: "pull", state: "closed", merged: false, draft: false,
      mergedAt: null, baseRef: "main", headRef: "feat-42", needsPullLookup: false });
  const merged = await client.resolvePull(43);
  assert.equal(transport.calls[1].path, REPO_BASE + "/pulls/43");
  assert.deepEqual([merged.state, merged.merged, merged.mergedAt, merged.baseRef, merged.headRef],
    ["merged", true, "2026-03-05T08:00:00Z", "main", "feat-43"]);
  const draft = await client.resolvePull(44);
  assert.deepEqual([draft.state, draft.kind, draft.draft, draft.merged, draft.headRef],
    ["open", "pull", true, false, "feat-44"]);
});

test("T09 resolvePull 404 → not_pull（该编号不是 PR）；网络/限流错误原样透传", async () => {
  const transport = mockTransport([
    { status: 404, body: { message: "Not Found" } },
    { reject: Object.assign(new Error("down"), { code: "timeout" }) },
    { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800000000" }, body: {} },
  ]);
  const client = gh.createGithubClient({ transport });
  const notPull = await client.resolvePull(50);
  assert.deepEqual(notPull, { ok: false, error: "not_pull" });
  const network = await client.resolvePull(51);
  assert.deepEqual([network.ok, network.error], [false, "timeout"]);
  const limited = await client.resolvePull(52);
  assert.deepEqual([limited.ok, limited.error, limited.status], [false, "rate_limited", 403]);
  assert.equal(typeof limited.resetAt, "string");
});

/* ---------------------------------------------------------------- 合并与批量补全 */

test("T10 mergePullMeta：详情按 number 合并、查不到保持 unknown、普通帖 pull:null、脏条目跳过不丢", () => {
  const issue = issueSummary(1, "open");
  const prUnknown = pendingPullSummary(60);
  const prMergedFromList = pullSummary(61, "closed", { merged_at: "2026-03-02T12:00:00Z" });
  const prNoDetail = pullSummary(62, "open");
  const items = [issue, prUnknown, prMergedFromList, prNoDetail, null, { title: "缺号" }];
  const pulls = [
    { ok: true, number: 60, kind: "pull", state: "closed", merged: false, draft: false,
      mergedAt: null, baseRef: "main", headRef: "feat-60", needsPullLookup: false },
    { ok: false, error: "not_pull" },                        // 脏条目：缺 number，忽略
    "junk",                                                  // 脏条目：非对象，忽略
  ];
  const merged = gh.mergePullMeta(items, pulls);
  assert.deepEqual([merged.applied, merged.skipped], [1, 2]);
  assert.deepEqual(merged.items.slice(0, 4).map((i) => i.number), [1, 60, 61, 62]);
  assert.equal(merged.items[4], null);                        // 脏条目原样保留、不丢
  assert.equal(merged.items[5].title, "缺号");
  assert.deepEqual(merged.items[0], Object.assign({}, issue, { kind: "issue", pull: null }));
  assert.deepEqual(merged.items[1].pull,
    { merged: false, draft: false, mergedAt: null, baseRef: "main", headRef: "feat-60" });
  assert.deepEqual(merged.items[2].pull,
    { merged: true, draft: false, mergedAt: "2026-03-02T12:00:00Z", baseRef: null, headRef: null });
  assert.deepEqual(merged.items[3].pull,
    { merged: false, draft: false, mergedAt: null, baseRef: null, headRef: null });
  const noDetailAtAll = gh.mergePullMeta([prUnknown], undefined);   // 查不到 → 保持 unknown
  assert.deepEqual([noDetailAtAll.applied, noDetailAtAll.skipped], [0, 0]);
  assert.equal(noDetailAtAll.items[0].kind, "pull");
  assert.equal(noDetailAtAll.items[0].pull.merged, null);
  assert.deepEqual(gh.mergePullMeta("nope", pulls), { items: [], applied: 0, skipped: 0 });
  assert.equal(prUnknown.pull, undefined);                    // 入参不被改写
  assert.equal(issue.kind, undefined);
});

test("T11 enrichPullStates：3 条待查全合并；超上限截断标记；单条失败不扩散；零待查零请求；待查号去重", async () => {
  // (a) 3 条待查 → 3 次请求全部合并
  const transportA = mockTransport([
    { body: pullDetail(70, { state: "closed" }) },
    { body: pullDetail(71, { state: "closed", merged: true, merged_at: "2026-03-06T00:00:00Z" }) },
    { body: pullDetail(72, { state: "closed" }) },
  ]);
  const clientA = gh.createGithubClient({ transport: transportA });
  const all = await clientA.enrichPullStates([pendingPullSummary(70), pendingPullSummary(71), pendingPullSummary(72)]);
  assert.deepEqual([all.ok, all.lookedUp, all.lookupsTruncated], [true, 3, false]);
  assert.deepEqual(transportA.calls.map((c) => c.path),
    [REPO_BASE + "/pulls/70", REPO_BASE + "/pulls/71", REPO_BASE + "/pulls/72"]);
  assert.deepEqual(all.items.map((i) => i.kind), ["pull", "pull", "pull"]);
  assert.deepEqual(all.items.map((i) => i.pull.merged), [false, true, false]);
  assert.deepEqual(all.items.map((i) => i.pull.headRef), ["feat-70", "feat-71", "feat-72"]);
  // (b) 5 条待查、上限 2 → 只发 2 次、截断标记、未查者保持 unknown
  const transportB = mockTransport([{ body: pullDetail(80) }, { body: pullDetail(81) }]);
  const clientB = gh.createGithubClient({ transport: transportB });
  const truncated = await clientB.enrichPullStates(
    [pendingPullSummary(80), pendingPullSummary(81), pendingPullSummary(82), pendingPullSummary(83), pendingPullSummary(84)],
    { maxLookups: 2 });
  assert.deepEqual([truncated.lookedUp, truncated.lookupsTruncated], [2, true]);
  assert.equal(transportB.calls.length, 2);
  assert.deepEqual(truncated.items.map((i) => i.pull.merged), [false, false, null, null, null]);
  // (c) 中间一条 404（不是 PR）→ 该条保持 unknown，其余照常合并
  const transportC = mockTransport([
    { body: pullDetail(90) }, { status: 404, body: {} }, { body: pullDetail(92) },
  ]);
  const clientC = gh.createGithubClient({ transport: transportC });
  const partial = await clientC.enrichPullStates([pendingPullSummary(90), pendingPullSummary(91), pendingPullSummary(92)]);
  assert.deepEqual([partial.lookedUp, partial.lookupsTruncated], [2, false]);
  assert.deepEqual(partial.items.map((i) => i.pull.merged), [false, null, false]);
  // (d) 零待查（普通帖 / open / merged 已可判）→ 零请求
  const transportD = mockTransport([]);
  const clientD = gh.createGithubClient({ transport: transportD });
  const idle = await clientD.enrichPullStates([issueSummary(1, "open"), pullSummary(2, "open"),
    pullSummary(3, "closed", { merged_at: "2026-03-02T12:00:00Z" })]);
  assert.deepEqual([idle.ok, idle.lookedUp, idle.lookupsTruncated], [true, 0, false]);
  assert.equal(transportD.calls.length, 0);
  assert.deepEqual(idle.items.map((i) => i.kind), ["issue", "pull", "pull"]);
  // (e) 同号重复只查一次
  const transportE = mockTransport([{ body: pullDetail(95, { state: "closed" }) }]);
  const clientE = gh.createGithubClient({ transport: transportE });
  const deduped = await clientE.enrichPullStates([pendingPullSummary(95), pendingPullSummary(95), pendingPullSummary(95)]);
  assert.deepEqual([deduped.lookedUp, deduped.lookupsTruncated], [1, false]);
  assert.equal(transportE.calls.length, 1);
  assert.equal(gh.CONSTANTS.maxPullLookups, 30);   // 规格 §8 详情上限 30
});

test("T12 输入非法 → 结构化 invalid_input 不抛、零请求：resolvePull 号非正整数、enrichPullStates 非数组与坏选项", async () => {
  const transport = mockTransport([]);
  const client = gh.createGithubClient({ transport });
  for (const bad of [0, -1, 1.5, NaN, Infinity, "42", null]) {
    const result = await client.resolvePull(bad);
    assert.equal(result.ok, false);
    assert.equal(result.error, "invalid_input", JSON.stringify(bad));
  }
  assert.equal((await client.enrichPullStates("nope")).error, "invalid_input");
  assert.equal((await client.enrichPullStates(null)).error, "invalid_input");
  assert.equal((await client.enrichPullStates([], { maxLookups: 0 })).error, "invalid_input");
  assert.equal((await client.enrichPullStates([], { maxLookups: -3 })).error, "invalid_input");
  assert.equal((await client.enrichPullStates([], { maxLookups: 1.5 })).error, "invalid_input");
  assert.equal((await client.enrichPullStates([], { maxLookups: "30" })).error, "invalid_input");
  assert.equal((await client.enrichPullStates([], { bogus: 1 })).error, "invalid_input");
  const valid = await client.enrichPullStates([pendingPullSummary(5)], { maxLookups: 30 });   // 上界合法（条目会查一次）
  assert.deepEqual([valid.ok, valid.lookedUp, valid.lookupsTruncated], [true, 0, false]);     // transport 空脚本 → 查询失败 → 保持 unknown
  assert.equal(valid.items[0].pull.merged, null);
  assert.equal(transport.calls.length, 1);   // 仅上界用例发出的那一次
  assert.equal(transport.calls[0].path, REPO_BASE + "/pulls/5");
});

test("T13 与 T032 mergeIssuePages 协作：跨页去重后的 PR 摘要补全 kind/pull 且原字段保留", async () => {
  const page1 = [
    pullSummary(1, "closed", { merged_at: "2026-03-05T00:00:00Z" }, { title: "pr 1", updated_at: "2026-03-05T00:00:00Z" }),
    issueSummary(2, "open"),
  ];
  const page2 = [
    pendingPullSummary(1, { title: "pr 1 新快照", updated_at: "2026-03-06T00:00:00Z" }),   // 新快照反而缺 merged_at
    issueSummary(3, "closed"),
  ];
  const acc = gh.mergeIssuePages(page1, page2);
  assert.deepEqual([acc.deduped, acc.items.map((i) => i.number)], [1, [1, 2, 3]]);   // 去重、新快照胜
  const transport = mockTransport([{ body: pullDetail(1, { state: "closed" }) }]);
  const client = gh.createGithubClient({ transport });
  const enriched = await client.enrichPullStates(acc.items);
  assert.deepEqual(enriched.items.map((i) => i.number), [1, 2, 3]);
  assert.deepEqual(enriched.items.map((i) => i.kind), ["pull", "issue", "issue"]);
  assert.equal(transport.calls.length, 1);   // 只有缺 merged_at 的新快照需要查详情
  assert.equal(transport.calls[0].path, REPO_BASE + "/pulls/1");
  const pr = enriched.items[0];
  assert.deepEqual(Object.keys(pr).sort(), ENRICHED_KEYS.slice().sort());   // 原摘要 11 键 + kind + pull
  assert.deepEqual([pr.title, pr.updated_at, pr.state, pr.user, pr.labels, pr.draft],
    ["pr 1 新快照", "2026-03-06T00:00:00Z", "closed", "user1", [], false]);
  assert.deepEqual(pr.pull, { merged: false, draft: false, mergedAt: null, baseRef: "main", headRef: "feat-1" });
  // 列表数据已能判定的记录 mergePullMeta 纯本地打标、不需要详情
  const mergedFromList = pullSummary(9, "closed", { merged_at: "2026-03-07T00:00:00Z" });
  const tagged = gh.mergePullMeta([mergedFromList, issueSummary(10, "open")], []);
  assert.deepEqual([tagged.applied, tagged.skipped], [0, 0]);
  assert.deepEqual(tagged.items.map((i) => i.kind), ["pull", "issue"]);
  assert.deepEqual(tagged.items[0].pull,
    { merged: true, draft: false, mergedAt: "2026-03-07T00:00:00Z", baseRef: null, headRef: null });
});

/* ---------------------------------------------------------------- 静态守卫与导出 */

test("T14 静态守卫与导出：固定仓库与 API 源在场、新符号在场，禁用模式与参考项目痕迹不在场", () => {
  const source = fs.readFileSync(MODULE_PATH, "utf8");
  for (const needle of ["ByteRax", "zcode-token-usage-statusbar", "https://api.github.com",
    "normalizeState", "mergePullMeta", "resolvePull", "enrichPullStates", "maxPullLookups"]) {
    assert.ok(source.includes(needle), "必须包含: " + needle);
  }
  for (const banned of ["child_process", "shell: true", "eval(", "new Function(", "process.env", "setInterval(",
    "#161", "antigravity", 'require("http")']) {
    assert.ok(!source.includes(banned), "不得出现: " + banned);
  }
  assert.equal(typeof gh.normalizeState, "function");
  assert.equal(typeof gh.mergePullMeta, "function");
  assert.equal(gh.CONSTANTS.maxPullLookups, 30);
  const client = gh.createGithubClient({ transport: mockTransport([]) });
  assert.equal(typeof client.resolvePull, "function");
  assert.equal(typeof client.enrichPullStates, "function");
  assert.deepEqual(Object.keys(gh.mergePullMeta([], [])).sort(), ["applied", "items", "skipped"]);
});
