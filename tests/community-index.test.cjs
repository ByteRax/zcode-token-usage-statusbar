"use strict";
/* tests/community-index.test.cjs —— B-A 全仓索引工具 community_index（specs/community-bridge-contract.md §2.1
 * ／§6.2；plugins/zcode-token-usage-statusbar/extension-community.cjs 的索引状态机）。
 * 锁定：入参严格化、首建分页取全（issues ≤25 页＋pulls ≤15 页、路径逐字符、PR 元数据由 pulls 车道
 * 并进且形状同 enrichPullStates 产物）、ETag 条件刷新（force 逐页 If-None-Match、全 304 回 unchanged、
 * 只重取变更页）、增量 sync（就地更新／插入、触顶 5 页取满整库重建回 reloaded、游标丢失重建）、
 * since 稳定（无变更时两次 sync 的 URL 逐字相同 → 304 零额度）、写后标脏（下一次非 force load 先
 * 同步）、cache 快照回 source:"cache"（重启路径）、truncated（25 页触顶）、身份字段、refreshUnread
 * 被调（未读投影联动）、令牌不进日志与回包。
 * 夹具：可编程假 transport＋可编程假 execFile＋假时钟；缓存用临时目录真写真读。零真实网络、零真实 gh。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const { createCommunityMount } = require(path.join(PLUGIN, "extension-community.cjs"));

const BASE = "/repos/ByteRax/zcode-token-usage-statusbar";
const T0 = 1766800000000;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-index-"));
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

const settle = async (n) => { for (let i = 0; i < (n || 8); i += 1) await new Promise((r) => setImmediate(r)); };
const json = (body, headers, status) => ({ status: status === undefined ? 200 : status, headers: headers || {}, body: Buffer.from(JSON.stringify(body)) });
const notModified = () => ({ status: 304, headers: {}, body: Buffer.alloc(0) });
const isoAt = (ms) => new Date(ms).toISOString();
/* 与实现同口径的 since 锚推导（索引内最大 updated_at 前推 30 秒、截整秒）。 */
const expectedCursor = (maxMs) => new Date(Math.max(0, Math.floor((maxMs - 30 * 1000) / 1000) * 1000)).toISOString().slice(0, 19) + "Z";

function rawIssue(number, updatedAt, over) {
  return Object.assign({
    id: number * 10, number, title: "post " + number, state: "open",
    user: { login: "u" + number, avatar_url: null },
    labels: [{ name: "bug" }], comments: 0,
    created_at: "2026-01-01T00:00:00Z", updated_at: updatedAt || isoAt(T0 - number * 1000),
    closed_at: null, draft: false,
  }, over || {});
}
const rawPR = (number, updatedAt, over) => rawIssue(number, updatedAt, Object.assign({
  pull_request: { merged_at: null, url: "https://api.github.com/repos/ByteRax/x/pulls/" + number },
}, over || {}));
/* /pulls 列表端点的原始记录（无 pull_request 包装字段，自带 draft／merged／merged_at／head／base）。 */
function rawPull(number, over) {
  return Object.assign({
    id: number * 10, number, title: "pr " + number, state: "open",
    user: { login: "u" + number }, labels: [], comments: 0,
    created_at: "2026-01-01T00:00:00Z", updated_at: isoAt(T0 - number * 1000),
    closed_at: null, draft: false, merged: false, merged_at: null,
    head: { ref: "feature-" + number }, base: { ref: "main" },
  }, over || {});
}

function fakeTransport() {
  const calls = [];
  let handler = null;
  const fn = (req) => {
    calls.push({ method: req.method, path: req.path, headers: req.headers });
    return Promise.resolve().then(() => handler(req, calls.length));
  };
  fn.calls = calls;
  fn.setHandler = (h) => { handler = h; };
  return fn;
}
function fakeGh() {
  const calls = [];
  let responder = null;
  const fn = (cmd, args, opts, cb) => {
    const call = { cmd, args: args.slice(), opts: Object.assign({}, opts) };
    calls.push(call);
    const outcome = responder ? responder(call, calls.length) || {} : {};
    setImmediate(() => cb(outcome.error || null, outcome.stdout == null ? "" : outcome.stdout, outcome.stderr == null ? "" : outcome.stderr));
  };
  fn.calls = calls;
  fn.setResponder = (r) => { responder = r; };
  return fn;
}

/* opts.dataPath 共享（重启路径用例）；opts.connected 预连 gh 身份 alice（含 auth token 令牌注入）。 */
function makeEnv(opts) {
  const o = opts || {};
  const dataPath = o.dataPath || fs.mkdtempSync(path.join(TMP, "data-"));
  const clock = { t: T0 };
  const logLines = [];
  const net = fakeTransport();
  const gh = fakeGh();
  const ctx = {
    extension: { id: "p", path: PLUGIN, dataPath },
    log: { info(entry) { logLines.push(typeof entry === "string" ? entry : JSON.stringify(entry)); }, warn() {}, error() {} },
    views: { register(id, def) { this.last = { id, def }; return { dispose() {} }; }, async open() {} },
  };
  const mount = createCommunityMount(ctx, {
    transport: net, execFile: gh, now: () => clock.t,
    tmpDir: fs.mkdtempSync(path.join(TMP, "gh-")),
    env: { PATH: "" },
    fs: { statSync() { const e = new Error("fixture: fs 探针恒落空"); e.code = "ENOENT"; throw e; } },
    onPreferencesChanged() {},
  });
  const view = () => ({ notify() {}, onDidClose() {} });
  const call = () => ({ view: view() });
  return { mount, tools: mount.tools, clock, net, gh, logLines, dataPath, call: call() };
}

/* 已连接身份（gh api user → alice；gh auth token → 可断言的假令牌）。 */
function connectEnv(env) {
  env.gh.setResponder((call) => {
    if (call.args.join(" ") === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (call.args.join(" ") === "auth token") return { stdout: "ghp_SECRET0123456789ABCDEF" };
    return {};
  });
  return env.tools.community_login.run({ action: "connect", confirmed: true });
}

/* 路由器：issues 建索引页（无 since）、issues 同步页（带 since）、pulls 页。 */
function makeRouter(map) {
  return (req) => {
    const pathOnly = req.path.split("?")[0];
    const pageMatch = req.path.match(/[?&]page=(\d+)/);
    const page = pageMatch ? parseInt(pageMatch[1], 10) : 1;
    const hasSince = req.path.indexOf("since=") >= 0;
    const etag = req.headers["If-None-Match"] || null;
    if (pathOnly === BASE + "/issues") {
      const lane = hasSince ? "syncIssues" : "issues";
      const step = map[lane] && map[lane][page];
      if (!step) throw new Error("fixture: 未脚本化的 issues 请求 " + req.path);
      if (step.etag && etag === step.etag && step.notModified === true) return notModified();
      return json(step.body, { etag: step.etag || '"e' + lane + "-" + page + '"' });
    }
    if (pathOnly === BASE + "/pulls") {
      const step = map.pulls && map.pulls[page];
      if (!step) throw new Error("fixture: 未脚本化的 pulls 请求 " + req.path);
      if (step.etag && etag === step.etag && step.notModified === true) return notModified();
      return json(step.body, { etag: step.etag || '"e-pulls-' + page + '"' });
    }
    throw new Error("fixture: 未脚本化的请求 " + req.path);
  };
}

/* ====================================================================== */
test("入参严格化：多余键／坏 action／page 越界／force 非布尔一律 invalid_input 且零请求", async () => {
  const env = makeEnv();
  const cases = [
    { extra: 1 }, { action: "load", page: 1, extra: 1 }, { action: "bogus" }, {},
    { action: "load", page: 0 }, { action: "load", page: 201 }, { action: "load", page: 1.5 },
    { action: "load", force: "yes" }, { action: "sync", force: true }, { action: "sync", page: 2 }, null, "load",
  ];
  for (const input of cases) {
    const out = await env.tools.community_index.run(input, env.call);
    assert.deepEqual(out, { ok: false, error: "invalid_input" }, JSON.stringify(input));
  }
  assert.equal(env.net.calls.length, 0, "零网络请求");
  assert.equal(env.gh.calls.length, 0, "零 gh 调用");
});

test("首建分页取全：路径逐字符、条目形状与 community_list 一致（PR 元数据由 pulls 车道并入）、counts／cursor／身份字段", async () => {
  const env = makeEnv();
  await connectEnv(env);
  const page1 = [];
  for (let n = 1; n <= 100; n += 1) page1.push(n === 9 ? rawPR(9) : rawIssue(n));
  env.net.setHandler(makeRouter({
    issues: { 1: { body: page1, etag: '"i1"' }, 2: { body: [rawIssue(101), rawIssue(102)], etag: '"i2"' } },
    pulls: { 1: { body: [rawPull(9)], etag: '"p1"' } },
  }));
  const out = await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  assert.equal(out.ok, true);
  assert.equal(env.net.calls.length, 3, "issues 2 页＋pulls 1 页");
  assert.equal(env.net.calls[0].path, BASE + "/issues?state=all&sort=updated&direction=desc&page=1&per_page=100");
  assert.equal(env.net.calls[1].path, BASE + "/issues?state=all&sort=updated&direction=desc&page=2&per_page=100");
  assert.equal(env.net.calls[2].path, BASE + "/pulls?state=all&sort=updated&direction=desc&page=1&per_page=100");
  assert.deepEqual({ action: out.action, page: out.page, pageSize: out.pageSize, pageCount: out.pageCount, total: out.total },
    { action: "load", page: 1, pageSize: 200, pageCount: 1, total: 102 });
  assert.equal(out.items.length, 102);
  assert.equal(out.source, "network");
  assert.equal(out.fresh, true);
  assert.equal(out.truncated, false);
  assert.equal(out.complete, true);
  assert.equal(out.reloaded, undefined, "非 force 冷建不带 reloaded");
  /* 索引序：updated 降序（夹具里号小者新） */
  assert.deepEqual(out.items.slice(0, 3).map((i) => i.number), [1, 2, 3]);
  /* PR 条目：pull 元数据与 enrichPullStates 产物同形状；issue 条目 pull 恒 null */
  const prItem = out.items.find((i) => i.number === 9);
  assert.deepEqual(prItem.pull, { merged: false, draft: false, mergedAt: null, baseRef: "main", headRef: "feature-9" });
  assert.equal(prItem.kind, "pull");
  assert.equal(prItem.status, "open");
  assert.equal(prItem.merged, false);
  const issueItem = out.items.find((i) => i.number === 1);
  assert.equal(issueItem.kind, "issue");
  assert.deepEqual(issueItem.pull, null);
  /* 条目字段与 community_list 装饰产物同族（同一套 decorate／merge 函数） */
  for (const key of ["number", "title", "state", "user", "labels", "labelColors", "comments", "created_at", "updated_at", "closed_at", "draft", "pull_request", "authorAssociation", "kind", "status", "merged", "pull"]) {
    assert.ok(Object.prototype.hasOwnProperty.call(out.items[0], key), "条目带 " + key);
  }
  assert.deepEqual(out.counts, { all: 102, issues: 101, prs: 1, open: 102, closed: 0 });
  assert.equal(out.cursor, expectedCursor(T0 - 1000), "cursor＝最大 updated_at 前推 30 秒（截整秒）");
  assert.equal(out.fetchedAt, isoAt(T0));
  /* 身份投影与 community_list 同一处产出 */
  assert.equal(out.auth, "connected");
  assert.equal(out.identityKey, "user:alice");
  assert.deepEqual(out.identity, { login: "alice", id: 7, avatarUrl: null });
  /* 持久化：快照落 community-cache（index: 键） */
  await settle();
  const cacheFile = JSON.parse(fs.readFileSync(path.join(env.dataPath, "community", "cache.json"), "utf8"));
  const bucket = cacheFile.ns["user:alice"];   /* 快照按身份分桶（community-cache 的 ns.<身份>.<键> 布局） */
  assert.ok(bucket && bucket["index:snapshot"], "快照以独立键持久化");
  assert.equal(bucket["index:snapshot"].data.v, 1);
  /* 第二次非 force load：零网络回内存快照 */
  const before = env.net.calls.length;
  const again = await env.tools.community_index.run({ action: "load" }, env.call);
  assert.equal(env.net.calls.length, before, "内存快照零网络");
  assert.equal(again.source, "cache");
  assert.equal(again.fresh, true);
  assert.deepEqual(again.items, out.items);
});

test("ETag 条件刷新：force 逐页带 If-None-Match、全 304 回 unchanged＋source cache＋reloaded", async () => {
  const env = makeEnv();
  env.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(2), rawIssue(1)], etag: '"i1"' } },
    pulls: { 1: { body: [rawPull(3)], etag: '"p1"' } },
  }));
  await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  env.net.setHandler(makeRouter({
    issues: { 1: { body: [], etag: '"i1"', notModified: true } },
    pulls: { 1: { body: [], etag: '"p1"', notModified: true } },
  }));
  const before = env.net.calls.length;
  const out = await env.tools.community_index.run({ action: "load", page: 1, force: true }, env.call);
  assert.equal(out.ok, true);
  assert.equal(out.unchanged, true, "全部 304 → unchanged");
  assert.equal(out.source, "cache");
  assert.equal(out.reloaded, true, "force 后带 reloaded");
  assert.equal(out.fresh, true);
  assert.equal(env.net.calls.length - before, 2, "issues 1 页＋pulls 1 页（短页不探测）");
  assert.equal(env.net.calls[before].headers["If-None-Match"], '"i1"', "issues 页带既有 ETag");
  assert.equal(env.net.calls[before + 1].headers["If-None-Match"], '"p1"', "pulls 页带既有 ETag");
  assert.deepEqual(out.items.map((i) => i.number), [1, 2], "304 保留原数据（索引序：1 更新较新）");
});

test("force 只重取变更页：200 页覆盖并入、304 页数据保留、未变页不覆盖", async () => {
  const env = makeEnv();
  env.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(2), rawIssue(1)], etag: '"i1"' } },
    pulls: { 1: { body: [rawPull(3)], etag: '"p1"' } },
  }));
  await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  env.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(2), rawIssue(1), rawIssue(5, isoAt(T0 + 5000))], etag: '"i1b"' } },
    pulls: { 1: { body: [], etag: '"p1"', notModified: true } },
  }));
  const before = env.net.calls.length;
  const out = await env.tools.community_index.run({ action: "load", page: 1, force: true }, env.call);
  assert.equal(out.unchanged, undefined, "有页 200 → 不带 unchanged");
  assert.equal(out.source, "network");
  assert.equal(out.reloaded, true);
  assert.equal(env.net.calls.length - before, 2, "两车道各恰一笔（304 页也发条件请求但不重传数据）");
  assert.equal(env.net.calls[before].headers["If-None-Match"], '"i1"');
  assert.deepEqual(out.items.map((i) => i.number), [5, 1, 2], "新数据按号并入后按 updated 降序重排");
  assert.equal(out.total, 3);
});

test("增量 sync：变更条目就地更新／新条目插入后重排；removed 恒空；sync 后 load 零网络", async () => {
  const env = makeEnv();
  env.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(2), rawIssue(1)], etag: '"i1"' } },
    pulls: { 1: { body: [rawPull(3)], etag: '"p1"' } },
  }));
  await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  const cursor = expectedCursor(T0 - 1000);
  env.net.setHandler(makeRouter({
    syncIssues: { 1: { body: [rawIssue(1, isoAt(T0 + 60 * 1000)), rawIssue(9, isoAt(T0 + 30 * 1000))], etag: '"s1"' } },
    pulls: { 1: { body: [], etag: '"p1"', notModified: true } },
  }));
  const before = env.net.calls.length;
  const out = await env.tools.community_index.run({ action: "sync" }, env.call);
  assert.equal(out.ok, true);
  assert.equal(env.net.calls.length - before, 2, "sync issues 1 页＋pulls 1 页");
  assert.ok(env.net.calls[before].path.indexOf("since=" + encodeURIComponent(cursor)) > 0, "sync URL 携带 since 锚");
  assert.equal(env.net.calls[before].headers["If-None-Match"], undefined, "首笔 sync 无锚（建立 sync ETag）");
  assert.deepEqual({ action: out.action, removed: out.removed, unchanged: out.unchanged, reloaded: out.reloaded, source: out.source },
    { action: "sync", removed: [], unchanged: false, reloaded: false, source: "network" });
  assert.deepEqual(out.changed.map((i) => i.number), [1, 9], "变更条目（更新 1／插入 9）");
  assert.equal(out.changed[0].title, "post 1", "变更条目为装饰后形状");
  assert.equal(out.cursor, expectedCursor(T0 + 60 * 1000), "cursor 随新最大 updated_at 前移");
  assert.deepEqual(out.counts, { all: 3, issues: 3, prs: 0, open: 3, closed: 0 });
  assert.equal(out.identityKey, "guest");
  /* 页 1（force 外）回内存快照：已含新条目且零网络 */
  const before2 = env.net.calls.length;
  const load = await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  assert.equal(env.net.calls.length, before2, "sync 后 load 零网络");
  assert.deepEqual(load.items.map((i) => i.number), [1, 9, 2]);
});

test("增量 sync 的 since 稳定：无变更时两次 sync 的 URL 逐字相同、ETag 命中 304", async () => {
  const env = makeEnv();
  env.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(2), rawIssue(1)], etag: '"i1"' } },
    pulls: { 1: { body: [rawPull(3)], etag: '"p1"' } },
  }));
  await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  env.net.setHandler(makeRouter({
    syncIssues: { 1: { body: [], etag: '"s1"', notModified: true } },
    pulls: { 1: { body: [], etag: '"p1"', notModified: true } },
  }));
  const first = await env.tools.community_index.run({ action: "sync" }, env.call);
  assert.equal(env.net.calls.length, 4);
  const second = await env.tools.community_index.run({ action: "sync" }, env.call);
  assert.equal(env.net.calls.length, 6);
  const i1 = env.net.calls[2];
  const p1 = env.net.calls[3];
  const i2 = env.net.calls[4];
  const p2 = env.net.calls[5];
  assert.equal(i1.path, i2.path, "两次 sync 的 issues URL 逐字相同（游标稳定）");
  assert.equal(p1.path, p2.path, "两次 sync 的 pulls URL 逐字相同");
  assert.equal(i2.headers["If-None-Match"], '"s1"', "第二次 sync 复用首次建立的 sync ETag → 304");
  assert.equal(p2.headers["If-None-Match"], '"p1"');
  assert.deepEqual({ unchanged: first.unchanged, changed: first.changed }, { unchanged: false, changed: [] }, "首笔 sync（200 空）unchanged false");
  assert.deepEqual({ unchanged: second.unchanged, changed: second.changed }, { unchanged: true, changed: [] }, "第二笔 304 全命中");
  assert.equal(second.cursor, first.cursor, "cursor 不随取数时刻漂移");
});

test("sync 触顶（5 页取满）→ 整库重建回 reloaded:true；游标丢失同样重建", async () => {
  const env = makeEnv();
  await connectEnv(env);   // 带身份豁免客户端本地读桶（本用例 >10 笔请求）
  env.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(1)], etag: '"i1"' } },
    pulls: { 1: { body: [], etag: '"p1"' } },
  }));
  await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  const fullPage = (seed) => { const arr = []; for (let n = 0; n < 100; n += 1) arr.push(rawIssue(seed + n, isoAt(T0 + (seed + n) * 1000))); return arr; };
  env.net.setHandler((req) => {
    const pathOnly = req.path.split("?")[0];
    const pageMatch = req.path.match(/[?&]page=(\d+)/);
    const page = pageMatch ? parseInt(pageMatch[1], 10) : 1;
    if (pathOnly === BASE + "/issues" && req.path.indexOf("since=") >= 0) {
      /* 5 页全满：1..5 页各 100 条（页号推进 seed） */
      return json(fullPage(page * 100), { etag: '"s' + page + '"' });
    }
    if (pathOnly === BASE + "/pulls") return json([], { etag: '"p1"' });
    if (pathOnly === BASE + "/issues") return json([rawIssue(page)], { etag: '"b' + page + '"' });
    throw new Error("fixture: 未脚本化 " + req.path);
  });
  const syncStartedAt = env.net.calls.length;
  const out = await env.tools.community_index.run({ action: "sync" }, env.call);
  assert.equal(out.ok, true);
  assert.equal(out.reloaded, true, "触顶 → 整库重建");
  assert.deepEqual(out.changed, []);
  /* 重建后：sync 5 页 + 重建 issues 页（短页即止）＋ pulls 页 */
  const rebuildIssues = env.net.calls.slice(syncStartedAt).filter((c) => c.path.split("?")[0] === BASE + "/issues" && c.path.indexOf("since=") < 0);
  assert.equal(rebuildIssues.length, 1, "重建 issues 首页即短页（不继续翻页）");
  const rebuilt = await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  assert.deepEqual(rebuilt.items.map((i) => i.number), [1], "重建后的干净索引（触顶期间的临时并入不残留）");
  /* 游标丢失（空索引无 cursor）→ sync 直接重建 */
  const env2 = makeEnv();
  env2.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(7)], etag: '"i1"' } },
    pulls: { 1: { body: [], etag: '"p1"' } },
  }));
  const out2 = await env2.tools.community_index.run({ action: "sync" }, env2.call);
  assert.equal(out2.ok, true);
  assert.equal(out2.reloaded, true, "无状态 sync＝整库重建");
  const built2 = await env2.tools.community_index.run({ action: "load", page: 1 }, env2.call);
  assert.deepEqual(built2.items.map((i) => i.number), [7]);
});

test("写后标脏：成功建话题后的下一次非 force load 先做一次增量同步（并带 since）", async () => {
  const env = makeEnv();
  await connectEnv(env);
  env.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(1)], etag: '"i1"' } },
    pulls: { 1: { body: [], etag: '"p1"' } },
    syncIssues: { 1: { body: [rawIssue(501, isoAt(T0 + 1000))], etag: '"s1"' } },
  }));
  await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  env.gh.setResponder((call) => {
    const joined = call.args.join(" ");
    if (joined === "api user") return { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) };
    if (joined.indexOf("repos/ByteRax/zcode-token-usage-statusbar/issues -X POST --input") >= 0) {
      return { stdout: JSON.stringify({ number: 501, html_url: "https://github.com/ByteRax/zcode-token-usage-statusbar/issues/501" }) };
    }
    return {};
  });
  const topic = await env.tools.community_topic.run({ title: "hello world", body: "body text", confirmed: true });
  assert.equal(topic.ok, true);
  const before = env.net.calls.length;
  const load = await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  assert.equal(env.net.calls.length - before, 2, "标脏后的 load 先做一次增量同步（issues since＋pulls）");
  assert.ok(env.net.calls[before].path.indexOf("since=") > 0, "同步请求带 since 锚");
  assert.equal(load.source, "network");
  assert.ok(load.items.some((i) => i.number === 501), "同步并入的新话题在索引里");
  /* 同步清脏：再 load 零网络 */
  const before2 = env.net.calls.length;
  await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  assert.equal(env.net.calls.length, before2, "脏位已清，零网络");
});

test("重启路径：内存索引缺席时采纳磁盘快照回 source:cache（零网络）；过期后 fresh:false 仍可用", async () => {
  const dataPath = fs.mkdtempSync(path.join(TMP, "shared-"));
  const envA = makeEnv({ dataPath });
  envA.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(4), rawPR(2)], etag: '"i1"' } },
    pulls: { 1: { body: [rawPull(2)], etag: '"p1"' } },
  }));
  const built = await envA.tools.community_index.run({ action: "load", page: 1 }, envA.call);
  assert.equal(built.source, "network");
  await settle();   /* 等缓存微任务落盘 */
  const envB = makeEnv({ dataPath });   /* 「重启」：同 dataPath 的新挂载（内存索引为空） */
  const before = envB.net.calls.length;
  const adopted = await envB.tools.community_index.run({ action: "load", page: 1 }, envB.call);
  assert.equal(envB.net.calls.length, before, "快照命中零网络");
  assert.deepEqual({ source: adopted.source, fresh: adopted.fresh, total: adopted.total, complete: adopted.complete },
    { source: "cache", fresh: true, total: 2, complete: true });
  assert.deepEqual(adopted.items.map((i) => i.number), [2, 4]);
  assert.deepEqual(adopted.items[0].pull, { merged: false, draft: false, mergedAt: null, baseRef: "main", headRef: "feature-2" },
    "快照条目的 PR 元数据随 items 一并持久化");
  /* TTL 过后仍回 cache 源（过期不删除）：新进程（内存索引为空）采纳过期快照 → fresh:false（页面侧会紧接 force 刷新） */
  const envC = makeEnv({ dataPath });
  envC.clock.t = envB.clock.t + 11 * 60 * 1000;   /* envC 用自己的假时钟（每个挂载独立） */
  const stale = await envC.tools.community_index.run({ action: "load", page: 1 }, envC.call);
  assert.deepEqual({ source: stale.source, fresh: stale.fresh, total: stale.total }, { source: "cache", fresh: false, total: 2 });
  assert.deepEqual(stale.items.map((i) => i.number), [2, 4]);
});

test("truncated：issues 25 页触顶 → truncated:true、complete:false、分页切片正确", async () => {
  const env = makeEnv();
  await connectEnv(env);   // 带身份豁免客户端本地读桶（26 笔请求不触发预算拒绝）
  env.net.setHandler((req) => {
    const pathOnly = req.path.split("?")[0];
    const pageMatch = req.path.match(/[?&]page=(\d+)/);
    const page = pageMatch ? parseInt(pageMatch[1], 10) : 1;
    if (pathOnly === BASE + "/pulls") return json([rawPull(1)], { etag: '"p1"' });
    if (pathOnly === BASE + "/issues") {
      const arr = [];
      for (let n = 0; n < 100; n += 1) {
        const number = (page - 1) * 100 + n + 1;
        arr.push(rawIssue(number, isoAt(T0 - number * 1000)));
      }
      return json(arr, { etag: '"i' + page + '"' });
    }
    throw new Error("fixture: 未脚本化 " + req.path);
  });
  const out = await env.tools.community_index.run({ action: "load", page: 2 }, env.call);
  assert.equal(out.ok, true);
  assert.deepEqual({ truncated: out.truncated, complete: out.complete, total: out.total, pageCount: out.pageCount, pageSize: out.pageSize },
    { truncated: true, complete: false, total: 2500, pageCount: 13, pageSize: 200 });
  assert.equal(out.items.length, 200);
  assert.deepEqual(out.items[0].number, 201, "第 2 页切片自索引序第 201 条起（降序）");
  assert.deepEqual(out.items[199].number, 400);
  const issueCalls = env.net.calls.filter((c) => c.path.split("?")[0] === BASE + "/issues");
  assert.equal(issueCalls.length, 25, "恰取 25 页（触顶即止，不探测第 26 页）");
});

test("refreshUnread 被调：索引取数成功后喂未读投影并触发事件点重算", async () => {
  const changed = [];
  const dataPath = fs.mkdtempSync(path.join(TMP, "unread-"));
  const clock = { t: T0 };
  const net = fakeTransport();
  const gh = fakeGh();
  const ctx = {
    extension: { id: "p", path: PLUGIN, dataPath },
    log: { info() {}, warn() {}, error() {} },
    views: { register(id, def) { this.last = { id, def }; return { dispose() {} }; }, async open() {} },
  };
  const mount = createCommunityMount(ctx, {
    transport: net, execFile: gh, now: () => clock.t,
    tmpDir: fs.mkdtempSync(path.join(TMP, "gh-")),
    env: { PATH: "" },
    fs: { statSync() { const e = new Error("fixture: fs 探针恒落空"); e.code = "ENOENT"; throw e; } },
    onPreferencesChanged(projection) { changed.push(projection); },
  });
  const call = { view: { notify() {}, onDidClose() {} } };
  await mount.activate();   /* refreshUnread 的投影推送只在激活期发生 */
  gh.setResponder((c) => (c.args.join(" ") === "api user" ? { stdout: JSON.stringify({ login: "alice", id: 7, avatar_url: null }) } : {}));
  await mount.tools.community_login.run({ action: "connect", confirmed: true });   /* 先钉死身份（index 的 autoConnect 不再换桶） */
  /* 先用本地工具创建 local 服务并打开未读开关（事件点重算的前置） */
  const local = await mount.tools.community_local.run({ action: "unreadRemind", enabled: true });
  assert.equal(local.ok, true);
  net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(12)], etag: '"i1"' } },
    pulls: { 1: { body: [], etag: '"p1"' } },
  }));
  const out = await mount.tools.community_index.run({ action: "load", page: 1 }, call);
  assert.equal(out.ok, true);
  assert.ok(changed.length >= 1, "refreshUnread 经 onPreferencesChanged 推投影（事件点被调）");
  /* 未读值经挂载模块的偏好投影读取（onPreferencesChanged 只收空对象做「值变化」信号） */
  assert.deepEqual(mount.preferencesProjection(),
    { sidebarVisible: false, revision: 0, leftCollapsed: false, unreadRemind: true, unread: true },
    "索引条目进入未读投影（帖 12 未读）");
});

test("令牌不进日志与回包：带令牌请求后，日志与全部回包零令牌痕迹", async () => {
  const env = makeEnv();
  await connectEnv(env);   // auth token → ghp_SECRET0123456789ABCDEF_token_value_1234567890
  env.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(1)], etag: '"i1"' } },
    pulls: { 1: { body: [], etag: '"p1"' } },
  }));
  const out = await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  const tokenSeen = env.net.calls.some((c) => String(c.headers.Authorization || "").indexOf("ghp_SECRET0123456789ABCDEF") >= 0);
  assert.equal(tokenSeen, true, "夹具自检：请求头确实带过令牌");
  const replyText = JSON.stringify(out);
  assert.ok(replyText.indexOf("ghp_SECRET0123456789ABCDEF") < 0, "回包零令牌");
  assert.ok(replyText.indexOf("Authorization") < 0, "回包不带 Authorization 头");
  const syncOut = await env.tools.community_index.run({ action: "sync" }, env.call);
  assert.ok(JSON.stringify(syncOut).indexOf("ghp_SECRET0123456789ABCDEF") < 0, "sync 回包零令牌");
  assert.ok(env.logLines.join("\n").indexOf("ghp_SECRET0123456789ABCDEF") < 0, "日志零令牌");
});

test("身份隔离：连接身份建索引后断开 → guest 侧独立重建（不串状态）", async () => {
  const env = makeEnv();
  await connectEnv(env);
  env.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(1)], etag: '"i1"' } },
    pulls: { 1: { body: [], etag: '"p1"' } },
  }));
  const built = await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  assert.equal(built.identityKey, "user:alice");
  await env.tools.community_login.run({ action: "disconnect", confirmed: true });
  const before = env.net.calls.length;
  const guest = await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  assert.equal(guest.identityKey, "guest");
  assert.ok(env.net.calls.length > before, "guest 侧无快照 → 冷建（身份隔离不串状态）");
  assert.equal(guest.total, 1);
});

test("冷建失败：任一页失败整体失败并按读链口径收口（无快照可保）；有快照时失败保留缓存带 degraded", async () => {
  const envA = makeEnv();
  envA.net.setHandler((req) => {
    if (req.path.split("?")[0] === BASE + "/issues") return json({ message: "Server Error" }, {}, 500);
    throw new Error("fixture: 未脚本化 " + req.path);
  });
  const out = await envA.tools.community_index.run({ action: "load", page: 1 }, envA.call);
  assert.equal(out.ok, false);
  assert.deepEqual({ error: out.error, kind: out.kind, retryable: out.retryable }, { error: "server_error", kind: "server", retryable: true });
  /* 有快照后 force 失败 → 保留快照并带 degraded */
  const envB = makeEnv();
  envB.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(1)], etag: '"i1"' } },
    pulls: { 1: { body: [], etag: '"p1"' } },
  }));
  await envB.tools.community_index.run({ action: "load", page: 1 }, envB.call);
  envB.net.setHandler(() => ({ status: 502, headers: {}, body: Buffer.from("bad gateway") }));
  const degraded = await envB.tools.community_index.run({ action: "load", page: 1, force: true }, envB.call);
  assert.equal(degraded.ok, true);
  assert.equal(degraded.source, "cache");
  assert.deepEqual(degraded.items.map((i) => i.number), [1], "失败保留既有快照");
  assert.equal(degraded.degraded.ok, false);
  assert.equal(degraded.degraded.kind, "server");
  /* sync 失败整包失败（不部分并入） */
  const envC = makeEnv();
  envC.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(1), rawIssue(2)], etag: '"i1"' } },
    pulls: { 1: { body: [], etag: '"p1"' } },
  }));
  await envC.tools.community_index.run({ action: "load", page: 1 }, envC.call);
  const cursor = expectedCursor(T0 - 1000);
  envC.net.setHandler((req) => {
    if (req.path.indexOf("since=" + encodeURIComponent(cursor)) > 0) return { status: 500, headers: {}, body: Buffer.from("x") };
    if (req.path.split("?")[0] === BASE + "/pulls") return json([], { etag: '"p1"' });
    throw new Error("fixture: 未脚本化 " + req.path);
  });
  const failedSync = await envC.tools.community_index.run({ action: "sync" }, envC.call);
  assert.equal(failedSync.ok, false);
  assert.equal(failedSync.error, "server_error");
});

/* ====================================================================== */
test("落盘节流：无变更的 sync 不重写磁盘快照（5 分钟内 fetchedAt 不动）；满 5 分钟才续写一次；有变更立即落盘", async () => {
  const env = makeEnv();
  env.net.setHandler(makeRouter({
    issues: { 1: { body: [rawIssue(2), rawIssue(1)], etag: '"i1"' } },
    pulls: { 1: { body: [rawPull(3)], etag: '"p1"' } },
  }));
  const built = await env.tools.community_index.run({ action: "load", page: 1 }, env.call);
  assert.equal(built.ok, true);
  const cacheFile = path.join(env.dataPath, "community", "cache.json");
  const diskFetchedAt = () => {
    let found = null;
    const walk = (o) => {
      if (found !== null || !o || typeof o !== "object") return;
      if (o.key === "index:snapshot") { found = o; return; }
      Object.values(o).forEach(walk);
    };
    walk(JSON.parse(fs.readFileSync(cacheFile, "utf8")));
    return found === null ? null : found.fetchedAt;
  };
  assert.equal(diskFetchedAt(), T0, "前置：首建即落盘（fetchedAt＝建索引时刻）");
  const quiet = () => makeRouter({
    syncIssues: { 1: { body: [], etag: '"s1"', notModified: true } },
    pulls: { 1: { body: [], etag: '"p1"', notModified: true } },
  });
  env.net.setHandler(quiet());
  env.clock.t = T0 + 30 * 1000;
  const a = await env.tools.community_index.run({ action: "sync" }, env.call);
  assert.deepEqual({ ok: a.ok, unchanged: a.unchanged, changed: a.changed.length }, { ok: true, unchanged: false, changed: 0 }, "首笔 sync（200 空）");
  env.clock.t = T0 + 60 * 1000;
  const b = await env.tools.community_index.run({ action: "sync" }, env.call);
  assert.equal(b.unchanged, true, "第二笔 304 全命中");
  assert.equal(diskFetchedAt(), T0, "5 分钟内无变更：磁盘快照不被重写（fetchedAt 仍是首建时刻）");
  assert.equal(b.fetchedAt, isoAt(T0 + 60 * 1000), "内存态照常前进（回包 fetchedAt＝本次取数时刻）");
  env.clock.t = T0 + 4 * 60 * 1000;
  const c = await env.tools.community_index.run({ action: "sync" }, env.call);
  assert.equal(c.unchanged, true);
  assert.equal(diskFetchedAt(), T0, "未满 5 分钟仍不落盘");
  env.clock.t = T0 + 5 * 60 * 1000;
  const d = await env.tools.community_index.run({ action: "sync" }, env.call);
  assert.equal(d.unchanged, true);
  assert.equal(diskFetchedAt(), T0 + 5 * 60 * 1000, "满 5 分钟：无变更也续写一次（只为续快照新鲜窗）");
  /* 有变更：立即落盘 */
  env.clock.t = T0 + 5 * 60 * 1000 + 30 * 1000;
  env.net.setHandler(makeRouter({
    syncIssues: { 1: { body: [rawIssue(9, isoAt(env.clock.t))], etag: '"s2"' } },
    pulls: { 1: { body: [], etag: '"p1"', notModified: true } },
  }));
  const e = await env.tools.community_index.run({ action: "sync" }, env.call);
  assert.deepEqual({ changed: e.changed.map((x) => x.number), unchanged: e.unchanged }, { changed: [9], unchanged: false }, "新帖并入");
  assert.equal(diskFetchedAt(), T0 + 5 * 60 * 1000 + 30 * 1000, "有变更：本次 sync 立即落盘");
});
