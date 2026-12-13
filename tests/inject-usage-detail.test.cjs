"use strict";
// 统计详情中心（usage-detail-query.md（git 历史） §1.2/§6/§7 + 规格修订 v2，Issue #574 P3）：主桥冷接线回归。
// handleUsageDetailRequest / usageDetailLocal 真实函数切片直跑（仿 tests/inject-quota-detail.test.cjs 的
// stub env 夹具）：后缀精确白名单、view 同步校验、键白名单、逐键校验、远端 fail-closed、4KB/4MB 上限、
// 每窗并发 2（busy + 不二次回包）、20s kill timer + unref、信封校验与 requestId/scopeKey 回显、
// 不附账号 epoch、窗口销毁清理、能力帧与分发。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { EventEmitter } = require("events");
const { pathToFileURL } = require("url");

const { sliceInject, getInjectSlice } = require("./helpers/overlay-extract.cjs");
const SOURCE = fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8");

/* 宿主页夹具：窗口 URL 与 resourcesPath 必须同盘、带盘符（同 tests/inject-quota-detail.test.cjs 的 FX 写法）。 */
const FX = process.platform === "win32" ? path.resolve(path.sep, "client") : "/client";
const HOST_PAGE = pathToFileURL(path.join(FX, "resources", "app", "out", "renderer", "index.html")).href;

/* 实现在 domain-usage-detail.cjs（主进程业务域）：一段切片取全部常量、在途表、窗口清理与两个处理器 */
const UD_SOURCE = sliceInject("const USAGE_DETAIL_KEYS", "\nmodule.exports = {", { file: "domain-usage-detail.cjs" });
const plain = (x) => JSON.parse(JSON.stringify(x));
const BAD_REQUEST = { ok: false, status: "bad_request", reason: "bad_request" };

/* 远端身份正则与冷文件 :407 同源（结构断言防漂移）；切片里引用的是冷文件全名，沙箱里以同名注入。 */
assert.ok(SOURCE.includes('const REMOTE_IDENTITY_RE = /^remote:(?:ssh|wsl|docker|server):/;'), "REMOTE_IDENTITY_RE 定义漂移");
const REMOTE_IDENTITY_RE = /^remote:(?:ssh|wsl|docker|server):/;

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = 0;
  child.kill = () => { child.killed += 1; };
  return child;
}

function runHandlers({ spawnImpl, wc, manualTimers } = {}) {
  const deliveries = [], spawns = [], timers = [], cleared = [], unrefed = [], targets = [];
  const sandbox = {
    Buffer, Map, JSON, Object, String, Math, Promise, Array,
    setTimeout: manualTimers
      ? (fn, ms) => { const t = { fn, ms, unref: () => { unrefed.push(t); } }; timers.push(t); return t; }
      : setTimeout,
    clearTimeout: manualTimers ? (t) => { cleared.push(t); } : clearTimeout,
    deliverPluginRequest: (w, requestId, result) => { targets.push([w && w.id, requestId]); deliveries.push({ requestId, result: { ...result } }); return Promise.resolve(true); },
    spawn: (py, args, opts) => { const c = spawnImpl ? spawnImpl() : fakeChild(); spawns.push({ py, args, opts, child: c }); return c; },
    pythonArgv: () => ({ exe: "py-fixture", pre: [], source: "stub", epoch: 0 }),
    HERE: "/fixture-runtime", ZUSAGE: "/fixture-runtime/zusage.py",
    REMOTE_IDENTITY_RE,
    quotaClient: { detailEpoch: () => 42 },   // 有 epoch 可取也不许盖章：usage-detail 不附账号 epoch（DEC-12）
    setImmediate, console,
  };
  const target = wc || { isDestroyed: () => false, getURL: () => HOST_PAGE, id: 7 };
  vm.createContext(sandbox);
  vm.runInContext(UD_SOURCE, sandbox);
  const call = (req) => sandbox.handleUsageDetailRequest(req, target);
  const callAs = (w, req) => sandbox.handleUsageDetailRequest(req, w);
  const inflightOf = (id) => vm.runInContext(`usageDetailInflight.has(${id}) ? usageDetailInflight.get(${id}).size : 0`, sandbox);
  const settle = () => new Promise((r) => setTimeout(r, 30));
  return { sandbox, call, callAs, settle, deliveries, targets, spawns, timers, cleared, unrefed, inflightOf, target };
}

const GOOD_ENV = '{"v":1,"ok":true,"status":"ready","items":[],"nextCursor":null,"asOfMs":123}';
const req7 = (extra) => Object.assign({ action: "usage-detail-requests", requestId: "r", view: "requests", scope: { kind: "session", sessionId: "s1" } }, extra);

test("usage-detail: view in body, whitelisted payload, single JSON argv, envelope relayed with requestId + scopeKey, never an account epoch (D06/S01)", async () => {
  const env = runHandlers({});
  const p = env.call({
    action: "usage-detail-requests", requestId: "zusage-9-1", view: "requests", limit: 50, cursor: "cur1",
    scope: { kind: "session", sessionId: "sess_abc", junk: "drop" },
    filters: { q: "glm", model: "", sort: "token_desc", evil: "x" },
    url: "http://evil", sql: "drop table model_usage", headers: { authorization: "x" },
  });
  assert.equal(env.spawns.length, 1);
  const s = env.spawns[0];
  assert.equal(s.py, "py-fixture");
  assert.equal(s.opts.windowsHide, true);
  assert.deepEqual(Array.from(s.args).slice(0, 4), ["-B", "-m", "zusage", "usage-detail"], "模块方式启动内核（读部署时生成的字节码缓存）");
  assert.equal(s.opts.cwd, "/fixture-runtime", "工作目录＝内核所在目录");
  const arg = JSON.parse(s.args[4]);
  assert.deepEqual(Object.keys(arg).sort(), ["cursor", "filters", "limit", "scope", "view"], "action / requestId / v / URL / SQL / 请求头进不了参数；view 原样带上");
  assert.equal(arg.view, "requests");
  assert.deepEqual(Object.keys(arg.scope).sort(), ["kind", "sessionId"], "scope 内部未知键丢弃");
  assert.deepEqual(Object.keys(arg.filters).sort(), ["q", "sort"], "空串与未知 filters 键丢弃");
  assert.equal(s.args.length, 5, "单个 JSON 位置参数，无 shell");
  s.child.stdout.emit("data", Buffer.from(GOOD_ENV + "\n"));
  s.child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map(plain), [{
    requestId: "zusage-9-1",
    result: { v: 1, ok: true, status: "ready", items: [], nextCursor: null, asOfMs: 123, requestId: "zusage-9-1", scopeKey: "local:session:sess_abc" },
  }], "requestId / 主进程规范化 scopeKey 回显");
  assert.equal(Object.prototype.hasOwnProperty.call(env.deliveries[0].result, "epoch"), false, "不附账号 epoch（DEC-12）");
  assert.equal(env.inflightOf(7), 0, "回包后在途表清空");
  void p;
});

test("图表时间上界不可用标记经主桥送达渲染端", async () => {
  const env = runHandlers({});
  const pending = env.call({ action: "usage-detail-chart", requestId: "chart-time", view: "chart",
    scope: { kind: "session", sessionId: "s1" }, filters: {}, limit: 50 });
  assert.equal(env.spawns.length, 1);
  const child = env.spawns[0].child;
  child.stdout.emit("data", Buffer.from(JSON.stringify({ v: 1, ok: false, status: "unavailable",
    reason: "scope_unsupported", view: "chart", meta: { chartTimeUnavailable: true }, items: [] }) + "\n"));
  child.emit("close", 0);
  await env.settle();
  assert.equal(env.deliveries[0].result.scopeKey, "local:session:s1");
  assert.equal(env.deliveries[0].result.meta.chartTimeUnavailable, true);
  assert.equal(env.deliveries[0].result.view, "chart");
  void pending;
});

test("usage-detail: unknown view suffix is ignored silently (no spawn, no reply, like any other unknown action; v2)", async () => {
  const env = runHandlers({});
  await env.call({ action: "usage-detail-trendX", requestId: "u1", view: "trendX", scope: { kind: "today" } });   // trend 已是合法视图（P4）：垃圾后缀用合法名+后缀探 M1
  await env.call({ action: "usage-detail-", requestId: "u2", view: "", scope: { kind: "today" } });
  await env.call({ action: "usage-detail-requestsX", requestId: "u3", view: "requestsX", scope: { kind: "today" } });
  assert.equal(env.spawns.length, 0, "后缀未命中（含视图名垃圾后缀）不 spawn");
  assert.deepEqual(env.deliveries, [], "后缀未命中不回执（与其它未知动作一致；堵变异 M1 前缀匹配）");
});

test("usage-detail: trend / percentiles views — per-view sort whitelist, cursor '' normalized away, turn×trend not pre-rejected (P4 sync A05 §4)", async () => {
  // 放行：trend+time_desc；percentiles 无 sort 且 cursor:"" 归一为缺席
  const env = runHandlers({});
  await env.call({ action: "usage-detail-trend", requestId: "t1", view: "trend", scope: { kind: "today" }, filters: { sort: "time_desc", q: "x" } });
  await env.call({ action: "usage-detail-percentiles", requestId: "p1", view: "percentiles", scope: { kind: "today" }, cursor: "" });
  assert.equal(env.spawns.length, 2);
  const argT = JSON.parse(env.spawns[0].args[4]);
  assert.equal(argT.view, "trend");
  assert.equal(argT.filters.sort, "time_desc", "trend 唯一合法 sort");
  assert.equal(argT.filters.q, "x", "trend 的 q 接受但忽略由 Python 侧承载（主进程照常透传）");
  const argP = JSON.parse(env.spawns[1].args[4]);
  assert.equal(argP.view, "percentiles");
  assert.equal(Object.prototype.hasOwnProperty.call(argP, "cursor"), false, "cursor:'' 归一为缺席（单发视图 Python 拒 cursor）");
  assert.equal(Object.prototype.hasOwnProperty.call(argP.filters || {}, "sort"), false, "percentiles 不带 sort");
  // 拒绝：trend 非 time_desc / percentiles 携带任何非空 sort → bad_request 不 spawn
  for (const req of [
    { action: "usage-detail-trend", requestId: "t2", view: "trend", scope: { kind: "today" }, filters: { sort: "token_desc" } },
    { action: "usage-detail-percentiles", requestId: "p2", view: "percentiles", scope: { kind: "today" }, filters: { sort: "time_desc" } },
  ]) {
    const e2 = runHandlers({});
    await e2.call(req);
    assert.equal(e2.spawns.length, 0, req.requestId + " 不 spawn");
    assert.deepEqual(e2.deliveries.map(plain), [{ requestId: req.requestId, result: BAD_REQUEST }], req.requestId + " bad_request");
  }
  // turn×trend：主进程不预判（A05 §4 明示 Python 回 unavailable/scope_unsupported），照常 spawn
  const e3 = runHandlers({});
  await e3.call({ action: "usage-detail-trend", requestId: "t3", view: "trend", scope: { kind: "turn", sessionId: "s1", turnEndedMs: 5 } });
  assert.equal(e3.spawns.length, 1, "turn×trend 主进程不拦，Python 兜底");
});

test("usage-detail: body.view missing or mismatched with the action suffix → bad_request (v2)", async () => {
  for (const [req, note] of [
    [{ action: "usage-detail-requests", requestId: "v1", scope: { kind: "session", sessionId: "s1" } }, "view 缺失"],
    [{ action: "usage-detail-requests", requestId: "v2", view: "overview", scope: { kind: "session", sessionId: "s1" } }, "view 与后缀不一致"],
    [{ action: "usage-detail-requests", requestId: "v3", view: 7, scope: { kind: "session", sessionId: "s1" } }, "view 非字符串"],
  ]) {
    const env = runHandlers({});
    await env.call(req);
    assert.equal(env.spawns.length, 0, note);
    assert.deepEqual(env.deliveries.map(plain), [{ requestId: req.requestId, result: BAD_REQUEST }], note);
  }
});

test("usage-detail: per-view field gates reject before spawn with bad_request (v2 uniform shape)", async () => {
  const cases = [
    [{ scope: { kind: "everything" } }, "scope.kind 枚举外"],
    [{ scope: { kind: "session", sessionId: "remote:ssh:old:1" } }, "remote_scope"],   // 远端 fail-closed：专用枚举、不 spawn
    [{ scope: { kind: "today", sessionId: "sess_x" } }, "非 turn/session 带 sessionId"],
    [{ scope: { kind: "session" } }, "session 缺 sessionId"],
    [{ scope: { kind: "turn", sessionId: "a/b:c" } }, "sessionId 字符集外"],
    [{ scope: { kind: "project" } }, "project 缺 directory"],
    [{ scope: { kind: "session", sessionId: "s1", directory: "/x" } }, "非 project 带 directory"],
    [{ scope: { kind: "project", directory: "/d", projectId: "p/q" } }, "projectId 字符集外（同 sessionId）"],
    [{ scope: { kind: "project", directory: "/d", projectId: "p".repeat(121) } }, "projectId 超 120 字符"],
    [{ scope: { kind: "session", sessionId: "s1", turnEndedMs: 5 } }, "turnEndedMs 在非 turn scope 非空"],
    [{ scope: { kind: "turn", sessionId: "s1", turnEndedMs: 1.5 } }, "turnEndedMs 非整数"],
    [{ scope: { kind: "turn", sessionId: "s1", turnEndedMs: "x" } }, "turnEndedMs 类型错"],
    [{ scope: { kind: "session", sessionId: "s1" }, filters: { q: "x".repeat(121) } }, "q 超 120"],
    [{ scope: { kind: "session", sessionId: "s1" }, filters: { fromMs: 100, toMs: 100 } }, "from/to 倒置（含相等）"],
    [{ scope: { kind: "session", sessionId: "s1" }, filters: { fromMs: 1.5 } }, "fromMs 非整数"],
    [{ scope: { kind: "session", sessionId: "s1" }, filters: { toMs: -5 } }, "toMs ≤0"],
    [{ scope: { kind: "session", sessionId: "s1" }, filters: { sort: "last_desc" } }, "sort 不在 requests 白名单"],
    [{ action: "usage-detail-overview", view: "overview", scope: { kind: "session", sessionId: "s1" }, filters: { sort: "token_desc" } }, "overview 不接受 sort"],
    [{ limit: 30 }, "limit 非枚举"],
    [{ cursor: "c".repeat(257) }, "cursor 超 256"],
    [{ scope: "not-an-object" }, "scope 类型错"],
    [{ filters: 5 }, "filters 类型错"],
  ];
  for (const [extra, note] of cases) {
    const env = runHandlers({});
    await env.call(req7(extra));
    assert.equal(env.spawns.length, 0, note + ": 不 spawn");
    if (note === "remote_scope") {
      assert.deepEqual(plain(env.deliveries[0].result), { ok: false, status: "unavailable", reason: "remote_scope" }, note);
    } else {
      assert.deepEqual(env.deliveries.map(plain), [{ requestId: "r", result: BAD_REQUEST }], note);
    }
  }
  // directory 超 1024 字节（多字节字符按字节计）
  const env2 = runHandlers({});
  await env2.call(req7({ scope: { kind: "project", directory: "水".repeat(513) } }));   // 513×3=1539 bytes
  assert.deepEqual(env2.deliveries.map(plain), [{ requestId: "r", result: BAD_REQUEST }]);
  // turnEndedMs 合法路径：turn + 整数 >0 → 随 scope 透传；null 等同缺席
  const env3 = runHandlers({});
  void env3.call(req7({ action: "usage-detail-overview", view: "overview", scope: { kind: "turn", sessionId: "s1", turnEndedMs: 123, junk: 1 } }));
  const arg3 = JSON.parse(env3.spawns[0].args[4]);
  assert.equal(arg3.scope.turnEndedMs, 123, "合法 turnEndedMs 原样透传");
  assert.deepEqual(Object.keys(arg3.scope).sort(), ["kind", "sessionId", "turnEndedMs"]);
  void env3.call(req7({ action: "usage-detail-overview", view: "overview", scope: { kind: "today", turnEndedMs: null } }));
  assert.equal(env3.spawns.length, 2, "turnEndedMs:null 等同缺席，today 放行");
});

test("usage-detail: scopeKey derives from sid or directory; turns view accepted (v2)", async () => {
  for (const [scope, action, want] of [
    [{ kind: "today" }, "usage-detail-overview", "local:today:"],
    [{ kind: "all_projects" }, "usage-detail-projects", "local:all_projects:"],
    [{ kind: "project", directory: "/Users/x/Repo" }, "usage-detail-projects", "local:project:/Users/x/Repo"],
    [{ kind: "turn", sessionId: "sess_t1", turnEndedMs: 9 }, "usage-detail-turns", "local:turn:sess_t1"],
  ]) {
    const env = runHandlers({});
    void env.call({ action, requestId: "o", view: action.slice("usage-detail-".length), scope });
    env.spawns[0].child.stdout.emit("data", Buffer.from(GOOD_ENV));
    env.spawns[0].child.emit("close", 0);
    await env.settle();
    assert.equal(env.deliveries[0].result.scopeKey, want);
  }
});

test("chart project paths preserve spaces and exact identity across detail views", async () => {
  for (const [view, filters, marker] of [
    ["chart", {}, false], ["requests", { chartRange: true }, true], ["overview", {}, true],
  ]) {
    const env = runHandlers({});
    const scope = { kind: "project", projectId: "p1", directory: "/repo-😀 " };
    if (marker) scope.chartProjectExact = true;
    void env.call({ action: "usage-detail-" + view, requestId: "p", view, scope, filters });
    assert.equal(env.spawns.length, 1, view);
    const arg = JSON.parse(env.spawns[0].args[4]);
    assert.equal(arg.scope.directory, scope.directory, view);
    if (marker) assert.equal(arg.scope.chartProjectExact, true);
    env.spawns[0].child.stdout.emit("data", Buffer.from(GOOD_ENV));
    env.spawns[0].child.emit("close", 0);
    await env.settle();
    assert.equal(env.deliveries[0].result.scopeKey, "local:project:/repo-😀 ");
  }
  for (const scope of [
    { kind: "project", directory: "/repo ", projectId: "p1", chartProjectExact: null },
    { kind: "project", directory: "/repo ", chartProjectExact: true },
    { kind: "today", chartProjectExact: true },
    { kind: "project", directory: "/re\u0085po ", projectId: "p1", chartProjectExact: true },
    { kind: "project", directory: "/re\ud800po ", projectId: "p1", chartProjectExact: true },
  ]) {
    const env = runHandlers({});
    await env.call(req7({ scope }));
    assert.equal(env.spawns.length, 0);
    assert.deepEqual(env.deliveries.map(plain), [{ requestId: "r", result: BAD_REQUEST }]);
  }
});

test("usage-detail: ua 统一范围能力键 — true 透传 spawn body，false/null 归一缺席，非布尔 bad_request（Issue #862 P2）", async () => {
  for (const [raw, want] of [[true, true], [false, undefined], [null, undefined]]) {
    const env = runHandlers({});
    void env.call({ action: "usage-detail-requests", requestId: "u", view: "requests",
                    scope: { kind: "session", sessionId: "s1" }, ua: raw });
    assert.equal(env.spawns.length, 1, String(raw));
    const arg = JSON.parse(env.spawns[0].args[4]);
    assert.equal(arg.ua, want, String(raw));
    assert.equal("ua" in arg, want === true, String(raw) + "：legacy 请求 body 不带 ua 键");
    env.spawns[0].child.stdout.emit("data", Buffer.from(GOOD_ENV));
    env.spawns[0].child.emit("close", 0);
    await env.settle();
  }
  for (const ua of ["true", 1, 0, {}, []]) {
    const env = runHandlers({});
    void env.call({ action: "usage-detail-overview", requestId: "ub", view: "overview",
                    scope: { kind: "session", sessionId: "s1" }, ua });
    assert.equal(env.spawns.length, 0, String(ua));
    assert.deepEqual(env.deliveries.map(plain), [{ requestId: "ub", result: BAD_REQUEST }]);
  }
});

test("usage-detail: payload over 4KB → bad_request without spawn (gate on usageDetailLocal, defense in depth)", async () => {
  const env = runHandlers({});
  await env.sandbox.usageDetailLocal({ requestId: "big" }, env.target, '{"view":"requests","pad":"' + "x".repeat(5000) + '"}', "local:session:s");
  assert.equal(env.spawns.length, 0);
  assert.deepEqual(env.deliveries.map(plain), [{ requestId: "big", result: BAD_REQUEST }]);
  // 4KB 按 UTF-8 字节计（A09-F1）：1400 个三字节字符的 UTF-16 长度约 1420（<4096）但字节 4200（>4096），必须拒
  const env2 = runHandlers({});
  const cjkArg = '{"view":"requests","pad":"' + "水".repeat(1400) + '"}';
  assert.ok(cjkArg.length < 4096 && Buffer.byteLength(cjkArg, "utf8") > 4096, "前置：字符数口径不超、字节口径超（防用例失效）");
  await env2.sandbox.usageDetailLocal({ requestId: "bigcjk" }, env2.target, cjkArg, "local:session:s");
  assert.equal(env2.spawns.length, 0);
  assert.deepEqual(env2.deliveries.map(plain), [{ requestId: "bigcjk", result: BAD_REQUEST }]);
});

test("usage-detail: per-window cap 2 — the oldest in-flight query is killed, gets busy once, the rest are answered", { timeout: 10000 }, async () => {
  const env = runHandlers({});
  void env.call({ action: "usage-detail-overview", requestId: "a", view: "overview", scope: { kind: "today" } });
  void env.call({ action: "usage-detail-requests", requestId: "b", view: "requests", scope: { kind: "today" } });
  assert.deepEqual(env.spawns.map((s) => s.child.killed), [0, 0], "未到上限互不终止");
  void env.call({ action: "usage-detail-models", requestId: "c", view: "models", scope: { kind: "today" } });
  assert.equal(env.spawns.length, 3);
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.status, d.result.reason]), [["a", "error", "busy"]], "最早的一条立刻回 busy（status:error，§7 可重试态）");
  assert.equal(env.spawns[0].child.killed, 1, "最早的一条被终止");
  assert.equal(env.inflightOf(7), 2, "窗内剩 2 条");
  env.spawns[0].child.emit("error", new Error("killed"));   // 被终止的那条之后报 error / close：都不再回第二次
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.equal(env.deliveries.length, 1, "被终止的那条只回过一次");
  for (const i of [1, 2]) { env.spawns[i].child.stdout.emit("data", Buffer.from(GOOD_ENV)); env.spawns[i].child.emit("close", 0); }
  await env.settle();
  assert.deepEqual(env.deliveries.slice(1).map((d) => d.requestId), ["b", "c"], "其余各条照常回包");
  assert.equal(env.inflightOf(7), 0);
  // 上限按窗分桶：B 窗不占 A 窗名额，busy 只回给发起窗
  const env2 = runHandlers({});
  void env2.call({ action: "usage-detail-overview", requestId: "a2", view: "overview", scope: { kind: "today" } });
  void env2.call({ action: "usage-detail-overview", requestId: "a3", view: "overview", scope: { kind: "today" } });
  void env2.callAs({ isDestroyed: () => false, getURL: () => HOST_PAGE, id: 8 }, { action: "usage-detail-overview", requestId: "b2", view: "overview", scope: { kind: "today" } });
  void env2.call({ action: "usage-detail-overview", requestId: "a4", view: "overview", scope: { kind: "today" } });
  assert.equal(env2.spawns.length, 4, "另一窗照常起进程");
  assert.deepEqual(env2.targets.filter(([, id]) => id === "a2"), [[7, "a2"]], "busy 回给发这条查询的窗口");
});

test("usage-detail: v639 调度优先级 — 在途 chart 档先于显式查询被挤杀（显式查询保护）", { timeout: 10000 }, async () => {
  const env = runHandlers({});
  void env.call({ action: "usage-detail-chart", requestId: "chart1", view: "chart", scope: { kind: "today" } });
  void env.call({ action: "usage-detail-overview", requestId: "expl1", view: "overview", scope: { kind: "today" } });
  assert.deepEqual(env.spawns.map((s) => s.child.killed), [0, 0], "未到上限互不终止");
  void env.call({ action: "usage-detail-models", requestId: "expl2", view: "models", scope: { kind: "today" } });
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.status, d.result.reason]),
    [["chart1", "error", "busy"]], "在途 chart 档被新请求挤杀，先到的显式 overview 不动");
  assert.equal(env.spawns[0].child.killed, 1, "被挤杀的是 chart 进程");
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.equal(env.deliveries.length, 1, "被挤杀的那条只回过一次");
  for (const i of [1, 2]) { env.spawns[i].child.stdout.emit("data", Buffer.from(GOOD_ENV)); env.spawns[i].child.emit("close", 0); }
  await env.settle();
  assert.deepEqual(env.deliveries.slice(1).map((d) => d.requestId), ["expl1", "expl2"], "显式查询全部照常回包");
  // 全显式在途时维持最早优先：chart 新请求挤杀最早显式（同旧行为，显式不因 chart 在场而豁免他人）
  const env3 = runHandlers({});
  void env3.call({ action: "usage-detail-overview", requestId: "e1", view: "overview", scope: { kind: "today" } });
  void env3.call({ action: "usage-detail-requests", requestId: "e2", view: "requests", scope: { kind: "today" } });
  void env3.call({ action: "usage-detail-chart", requestId: "c1", view: "chart", scope: { kind: "today" } });
  assert.deepEqual(env3.deliveries.map((d) => d.requestId), ["e1"], "无 chart 在途：维持最早优先");
  assert.equal(env3.spawns[0].child.killed, 1);
});

test("usage-detail: 20s kill timer fires, kills the python, replies timeout once, unref'd; late output is not delivered", async () => {
  const slow = runHandlers({ manualTimers: true });
  void slow.call({ action: "usage-detail-overview", requestId: "t", view: "overview", scope: { kind: "today" } });
  assert.equal(slow.timers.length, 1);
  assert.equal(slow.timers[0].ms, 20000);
  void slow.timers[0].fn();   // 触发 kill + finish(timeout)
  assert.deepEqual(slow.cleared, [slow.timers[0]], "结算即 clearTimeout（manualTimers 桩记录）");
  assert.equal(slow.unrefed.length, 1, "kill timer 必须 unref（防挂起事件循环）");
  await slow.settle();
  assert.deepEqual(slow.deliveries.map(plain), [{ requestId: "t", result: { ok: false, status: "error", reason: "timeout" } }], "timeout 归 status:error（§7）");
  slow.spawns[0].child.stdout.emit("data", Buffer.from(GOOD_ENV));
  slow.spawns[0].child.emit("close", 0);
  await slow.settle();
  assert.equal(slow.deliveries.length, 1, "超时后迟到的输出不再投递");
});

test("usage-detail: bad output / spawn error / too large / stderr drained are enumerated, secrets never relayed (S02)", async () => {
  const cases = [
    { emit: (c) => { c.stderr.emit("data", Buffer.from("Traceback token=abc")); c.stdout.emit("data", Buffer.from("not json")); c.emit("close", 0); }, reason: "bad_output" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from('{"v":2,"ok":true}')); c.emit("close", 0); }, reason: "bad_output" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from('{"v":1,"status":"ready"}')); c.emit("close", 0); }, reason: "bad_output", note: "ok 缺失" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from(GOOD_ENV)); c.emit("close", 2); }, reason: "bad_output" },
    { emit: (c) => { c.emit("error", new Error("ENOENT secret path")); }, reason: "spawn_failed" },
    { emit: (c) => { c.stdout.emit("data", Buffer.alloc(4 * 1024 * 1024 + 1)); c.emit("close", 0); }, reason: "too_large" },
  ];
  for (const c of cases) {
    const env = runHandlers({});
    void env.call({ action: "usage-detail-overview", requestId: "x", view: "overview", scope: { kind: "today" } });
    c.emit(env.spawns[0].child);
    await env.settle();
    assert.equal(env.deliveries.length, 1);
    assert.equal(env.deliveries[0].result.reason, c.reason, c.note || "");
    assert.equal(env.deliveries[0].result.status, "error", "合成原因（bad_output/spawn_failed/too_large）一律 status:error（§7，A09-F2）");
    assert.equal(JSON.stringify(env.deliveries[0]).indexOf("secret") < 0 && JSON.stringify(env.deliveries[0]).indexOf("token=abc") < 0, true, "异常 / stderr 原文不进回包");
    assert.equal(env.inflightOf(7), 0);
  }
});

test("usage-detail: python unavailable envelope (ok:false) still gets requestId + scopeKey echoed, no epoch", async () => {
  const env = runHandlers({});
  void env.call({ action: "usage-detail-projects", requestId: "zusage-3-8", view: "projects", scope: { kind: "project", directory: "/r" } });
  env.spawns[0].child.stdout.emit("data", Buffer.from('{"v":1,"ok":false,"status":"unavailable","reason":"db_missing","items":[],"nextCursor":null,"asOfMs":9}'));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  const r = env.deliveries[0].result;
  assert.equal(r.ok, false);
  assert.equal(r.reason, "db_missing");
  assert.equal(r.requestId, "zusage-3-8");
  assert.equal(r.scopeKey, "local:project:/r");
  assert.equal(Object.prototype.hasOwnProperty.call(r, "epoch"), false);
});

test("usage-detail: duplicate requestId supersedes the older child — old killed + busy once, the new one completes (A09-F6)", async () => {
  const env = runHandlers({});
  void env.call({ action: "usage-detail-overview", requestId: "dup", view: "overview", scope: { kind: "today" } });
  void env.call({ action: "usage-detail-overview", requestId: "dup", view: "overview", scope: { kind: "today" } });
  assert.equal(env.spawns.length, 2, "新请求照常 spawn（取代而不是拒绝）");
  assert.equal(env.spawns[0].child.killed, 1, "旧条目被终止，不再脱离监管");
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.status, d.result.reason]), [["dup", "error", "busy"]], "旧条目只回一次 busy");
  assert.equal(env.inflightOf(7), 1, "在途表里只有新条目");
  env.spawns[0].child.emit("close", 0);   // 旧子进程退出：superseded → 不再回第二次
  await env.settle();
  assert.equal(env.deliveries.length, 1, "旧条目 close 后不追加回执");
  env.spawns[1].child.stdout.emit("data", Buffer.from(GOOD_ENV));
  env.spawns[1].child.emit("close", 0);
  await env.settle();
  assert.equal(env.deliveries.length, 2, "新条目照常回包");
  assert.equal(env.deliveries[1].requestId, "dup");
  assert.equal(env.deliveries[1].result.ok, true);
  assert.equal(env.inflightOf(7), 0);
});

test("usage-detail: spawn throwing leaves no window entry and does not disturb the in-flight query", { timeout: 10000 }, async () => {
  let fail = false;
  const env = runHandlers({ spawnImpl() { if (fail) throw new Error("ENOENT"); return fakeChild(); } });
  void env.call({ action: "usage-detail-overview", requestId: "ok", view: "overview", scope: { kind: "today" } });
  fail = true;
  void env.call({ action: "usage-detail-overview", requestId: "bad", view: "overview", scope: { kind: "today" } });
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.reason]), [["bad", "spawn_failed"]]);
  assert.equal(env.inflightOf(7), 1, "在途的那条还在表里");
  env.spawns[0].child.stdout.emit("data", Buffer.from(GOOD_ENV));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.slice(1).map((d) => d.requestId), ["ok"]);
  assert.equal(env.inflightOf(7), 0);
});

test("usage-detail: window destroy hook terminates every in-flight query; closed window never gets a reply", { timeout: 10000 }, async () => {
  const wc = { isDestroyed: () => false, getURL: () => HOST_PAGE, id: 9 };
  const env = runHandlers({ wc });
  void env.call({ action: "usage-detail-overview", requestId: "gone-a", view: "overview", scope: { kind: "today" } });
  void env.call({ action: "usage-detail-overview", requestId: "gone-b", view: "overview", scope: { kind: "today" } });
  assert.equal(env.spawns.length, 2);
  wc.isDestroyed = () => true;
  env.spawns[0].child.emit("close", 0);
  env.spawns[1].child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries, [], "窗口已销毁：不回包");
  assert.equal(env.inflightOf(9), 0, "在途表清空");
  // 窗口销毁钩子本身（不在本切片里）只把清理立即转发给 usage-detail 域的在用代（不等换代事务）；在途终止与清空在域的 forgetWindow 里做
  const hook = SOURCE.slice(SOURCE.indexOf('wc.on("destroyed", () => {'), SOURCE.indexOf('wc.on("did-start-navigation'));
  assert.ok(hook.indexOf('domainInvokeNow("usage-detail", "forgetWindow", [wc.id])') >= 0, "销毁钩子立即转发给 usage-detail 域的在用代，不等换代事务");
  const gone = runHandlers({ wc: { isDestroyed: () => true, getURL: () => HOST_PAGE, id: 11 } });
  void gone.call({ action: "usage-detail-overview", requestId: "kill-a", view: "overview", scope: { kind: "today" } });
  void gone.call({ action: "usage-detail-overview", requestId: "kill-b", view: "overview", scope: { kind: "today" } });
  assert.deepEqual(gone.spawns.map((s) => s.child.killed), [0, 0]);
  gone.sandbox.forgetUsageDetailWindow(11);
  assert.deepEqual(gone.spawns.map((s) => s.child.killed), [1, 1], "随窗终止本窗全部在途查询");
  assert.equal(gone.inflightOf(11), 0, "在途表清空");
  await gone.settle();
  assert.deepEqual(gone.deliveries, [], "已终止的查询不回包");
});

test("usage-detail: pushPluginState carries usageDetail capability flag (renderer gates the entry on it; §1.2)", () => {
  const psSlice = getInjectSlice("pushPluginState");
  const pushed = [];
  vm.runInNewContext(psSlice + "\npushPluginState(wc, { supported: true });", {
    wc: { isDestroyed: () => false, executeJavaScript: (js) => { pushed.push(js); return Promise.resolve(); } },
    isMainWindowState: () => true, isLocalHostPage: () => true,
    readCfgCached: () => ({}), pythonArgv: () => ({ exe: "python3", pre: [], source: "stub", epoch: 0 }), quotaEnabled: () => true, resetBadgeEnabled: () => true, enhanceEnabled: () => true,
    suggestEnabled: () => true,
    insightsEntryEnabled: () => true, healSecondJumpEnabled: () => false,
    enhanceProviderView: () => ({ available: false, version: 1, revision: 0, mode: "default", keyConfigured: false }),
    enhanceContextView: () => ({ capability: 0, readable: true, enabled: false, turns: 3, maxChars: 12000, allowFallback: false, revision: "0000000000000000", grantCount: 0 }),
    mobileEnabled: () => false, quotaClient: null, enginePatcher: null,
    quotaDetailPrefs: () => ({ tool: true, mcp: false, local: true }),
  });
  const payload = JSON.parse(pushed[0].slice(pushed[0].indexOf("(") + 1, -1));
  assert.equal(payload.usageDetail, true, "能力帧必须带 usageDetail:true；缺标记 = 旧主进程");
  assert.equal(payload.usageChart, true, "图表与查询接线同时存在时才声明图表能力");
  assert.equal(payload.quotaDetail.supported, true);
});

test("usage-detail: pollPluginRequests routes the usage-detail- prefix without disturbing existing actions (sampling)", async () => {
  const slice = getInjectSlice("pollPluginRequests");
  assert.ok(slice.indexOf('req.action.indexOf("usage-detail-") === 0') > 0, "usage-detail- 前缀分支必须在切片内");
  assert.ok(slice.indexOf("domainActionRoute(req.action)") > 0, "quota-detail- 已并入内核的前缀登记表：表驱动分支保持在场（既有动作抽样）");
  const routed = [], quotaRouted = [], deliveries = [];
  const wc = { isDestroyed: () => false, getURL: () => HOST_PAGE, executeJavaScript: async () => [
    { action: "usage-detail-requests", requestId: "ud-1" },
    { action: "quota-detail-caps", requestId: "qd-1" },
    { action: "usage-detail-trend", requestId: "ud-3" },       // P4 起 trend 是合法视图：handler 桩照常记录路由（前缀分支不变），桩不回执
    { action: "usage-detail-requests" },                       // 无 requestId 无处投递
    { action: "usage-detail-requests", requestId: "ud-2", extra: 1 },
  ] };
  vm.runInNewContext(slice + "\npollPluginRequests();", {
    path, console: { log: () => {} }, process: { platform: process.platform, resourcesPath: path.join(FX, "resources") },
    fileURLToPath: require("url").fileURLToPath, webContents: { getAllWebContents: () => [wc] },
    isMainWindowState: () => true,
    handleUsageDetailRequest: (r) => { routed.push(r); return Promise.resolve(); },
    domainActionRoute: (action) => (action.indexOf("quota-detail-") === 0 ? ["quota-detail-", "quota-detail", {}, {}] : null),   // 域动作改走登记表：桩与内核同形
    domainInvoke: (group, method, args) => { quotaRouted.push(args[0]); return Promise.resolve(); },
    deliverPluginRequest: (w, id, result) => { deliveries.push({ id, result }); },
    LOG: () => {}, pluginRequestBusy: false, pluginUpdater: null, setTimeout, clearTimeout, Promise, Array, String, JSON,
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(routed.map((r) => r.requestId), ["ud-1", "ud-3", "ud-2"], "usage-detail- 前缀按 requestId 路由（后缀过滤在 handler 内）");
  assert.deepEqual(quotaRouted.map((r) => r.requestId), ["qd-1"], "quota-detail- 前缀路由不回归");
  assert.deepEqual(deliveries, [], "未知后缀不产生任何回执");
  // 白名单外动作兜底不变
  const fallback = [];
  const wc2 = { isDestroyed: () => false, getURL: () => HOST_PAGE, executeJavaScript: async () => [{ action: "time-travel", requestId: "u" }] };
  vm.runInNewContext(slice + "\npollPluginRequests();", {
    path, console: { log: () => {} }, process: { platform: process.platform, resourcesPath: path.join(FX, "resources") },
    fileURLToPath: require("url").fileURLToPath, webContents: { getAllWebContents: () => [wc2] }, isMainWindowState: () => true,
    handleUsageDetailRequest: () => Promise.resolve(), domainActionRoute: () => null, domainInvoke: () => Promise.resolve(),
    deliverPluginRequest: (w, id, result) => { fallback.push({ id, result }); },
    LOG: () => {}, pluginRequestBusy: false, pluginUpdater: null, setTimeout, clearTimeout, Promise, Array, String, JSON,
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(fallback.map(plain), [{ id: "u", result: { ok: false, error: "unknown action: time-travel" } }]);
});

test("usage-detail: structural lock — the cold wiring requires nothing new and never logs credential-ish fields (S02)", () => {
  const block = UD_SOURCE;   // 统计详情的实现整体在 usage-detail 域
  assert.equal(/LOG\([^)]*(token|authorization|secret|headers)/i.test(block), false, "日志不得带凭据字段");
  const required = new Set([...block.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]));
  assert.deepEqual([...required], [], "统计详情冷接线零新增依赖（一次性子进程，无热模块）");
});

test("usage-detail: strict type check rejects non-string text fields and falsy non-string cursor without spawn (R4-B)", async () => {
  const badCases = [
    [{ scope: { kind: "today" }, filters: { q: 123 } }, "q 数值"],
    [{ scope: { kind: "today" }, filters: { q: false } }, "q 布尔"],
    [{ scope: { kind: "today" }, filters: { q: new String("x") } }, "q String 包装对象"],
    [{ scope: { kind: "today" }, filters: { model: 0 } }, "model 数值 0"],
    [{ scope: { kind: "today" }, filters: { model: false } }, "model 布尔"],
    [{ scope: { kind: "today", sessionId: 123 } }, "today 带非字符串 sessionId"],
    [{ scope: { kind: "today", sessionId: false } }, "today 带布尔 sessionId"],
    [{ scope: { kind: "today", directory: 0 } }, "today 带数值 directory"],
    [{ scope: { kind: "today", projectId: false } }, "today 带布尔 projectId"],
    [{ scope: { kind: "project", directory: "/d", projectId: 0 } }, "project 带数值 projectId"],
    [{ scope: { kind: "today" }, cursor: false }, "cursor 假值 false"],
    [{ scope: { kind: "today" }, cursor: 0 }, "cursor 假值 0"],
    [{ scope: { kind: "today" }, cursor: 123 }, "cursor 数值"],
    [{ scope: { kind: "today" }, filters: [] }, "filters 数组"],
    [{ scope: { kind: "today" }, filters: false }, "filters 布尔"],
    [{ scope: { kind: "today" }, limit: false }, "limit 布尔"],
  ];
  for (const [extra, note] of badCases) {
    const env = runHandlers({});
    await env.call(req7(extra));
    assert.equal(env.spawns.length, 0, note + ": 不 spawn");
    assert.deepEqual(env.deliveries.map(plain), [{ requestId: "r", result: BAD_REQUEST }], note);
  }
  // 合法 null / 缺键仍等于缺省
  const okEnv = runHandlers({});
  await okEnv.call(req7({
    scope: { kind: "today", sessionId: null, directory: null, projectId: null },
    filters: { q: null, model: null, sort: null },
    limit: null, cursor: null,
  }));
  assert.equal(okEnv.spawns.length, 1, "null 字段等同缺省，正常 spawn");
});

test("usage-detail: ms fields reject unsafe integers (> MAX_SAFE_INTEGER) without spawn (R4-C)", async () => {
  const unsafe = [
    [{ scope: { kind: "today" }, filters: { fromMs: 1e20 } }, "fromMs 1e20"],
    [{ scope: { kind: "today" }, filters: { toMs: 1e20 } }, "toMs 1e20"],
    [{ scope: { kind: "today" }, filters: { fromMs: 1e20, toMs: 1.00001e20 } }, "fromMs+toMs 1e20"],
    [{ scope: { kind: "today" }, filters: { fromMs: Number.MAX_SAFE_INTEGER + 1 } }, "fromMs MAX_SAFE_INTEGER+1"],
    [{ scope: { kind: "turn", sessionId: "s1", turnEndedMs: 1e20 } }, "turnEndedMs 1e20"],
    [{ scope: { kind: "turn", sessionId: "s1", turnEndedMs: Number.MAX_SAFE_INTEGER + 1 } }, "turnEndedMs MAX_SAFE_INTEGER+1"],
  ];
  for (const [extra, note] of unsafe) {
    const env = runHandlers({});
    await env.call(req7(extra));
    assert.equal(env.spawns.length, 0, note + ": 不 spawn");
    assert.deepEqual(env.deliveries.map(plain), [{ requestId: "r", result: BAD_REQUEST }], note);
  }
  const okEnv = runHandlers({});
  await okEnv.call(req7({ scope: { kind: "turn", sessionId: "s1", turnEndedMs: 1796151731677 } }));
  assert.equal(okEnv.spawns.length, 1, "合法毫秒时间戳正常放行");
  assert.equal(JSON.parse(okEnv.spawns[0].args[4]).scope.turnEndedMs, 1796151731677);
});

test("usage-detail: turns view rejects sort:\"time_desc\" (aligned with Python empty sort enum; R4-D)", async () => {
  const env = runHandlers({});
  await env.call({ action: "usage-detail-turns", requestId: "tr-sort", view: "turns", scope: { kind: "session", sessionId: "s1" }, filters: { sort: "time_desc" } });
  assert.equal(env.spawns.length, 0, "turns 携带 sort:\"time_desc\" 不 spawn");
  assert.deepEqual(env.deliveries.map(plain), [{ requestId: "tr-sort", result: BAD_REQUEST }]);
  const okEnv = runHandlers({});
  await okEnv.call({ action: "usage-detail-turns", requestId: "tr-ok", view: "turns", scope: { kind: "session", sessionId: "s1" }, filters: { sort: "" } });
  assert.equal(okEnv.spawns.length, 1, "turns 传空串 sort 归一为缺席，正常 spawn");
  assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(okEnv.spawns[0].args[4]).filters, "sort"), false);
});

test("usage-detail: eviction, duplicate requestId, and window destroy clear 20s killTimer synchronously (R4-G)", async () => {
  // 1. 每窗并发 2 超限挤杀：未收到 close 前就已同步 clearTimeout
  const env = runHandlers({ manualTimers: true });
  void env.call({ action: "usage-detail-overview", requestId: "a", view: "overview", scope: { kind: "today" } });
  void env.call({ action: "usage-detail-requests", requestId: "b", view: "requests", scope: { kind: "today" } });
  assert.equal(env.timers.length, 2);
  assert.equal(env.cleared.length, 0);
  void env.call({ action: "usage-detail-models", requestId: "c", view: "models", scope: { kind: "today" } });
  assert.deepEqual(env.cleared, [env.timers[0]], "超限挤杀必须同步 clearTimeout 最早一条的 20s 定时器");
  assert.equal(env.spawns[0].child.killed, 1);
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.status, d.result.reason]), [["a", "error", "busy"]]);
  assert.equal(env.inflightOf(7), 2);
  // 2. 同 requestId 挤杀（窗内仅 1 条时）：同步清旧定时器且不误删当前窗桶
  const env2 = runHandlers({ manualTimers: true });
  void env2.call({ action: "usage-detail-overview", requestId: "dup", view: "overview", scope: { kind: "today" } });
  void env2.call({ action: "usage-detail-overview", requestId: "dup", view: "overview", scope: { kind: "today" } });
  assert.deepEqual(env2.cleared, [env2.timers[0]], "同 requestId 挤杀必须同步 clearTimeout 旧定时器");
  assert.equal(env2.inflightOf(7), 1, "同 id 挤杀后新条目仍在 usageDetailInflight 桶内");
  env2.spawns[0].child.emit("close", 0);
  env2.spawns[1].child.stdout.emit("data", Buffer.from(GOOD_ENV));
  env2.spawns[1].child.emit("close", 0);
  await env2.settle();
  assert.equal(env2.deliveries.length, 2, "旧条只回一次 busy，新条照常回包");
  assert.equal(env2.inflightOf(7), 0);
  // 3. 窗口 destroyed：域的 forgetWindow 同步调 __zuUdAbandon()，运行时调用立即清定时器
  assert.ok(UD_SOURCE.indexOf("udChild.__zuUdAbandon()") >= 0, "窗口销毁清理必须同步调用 __zuUdAbandon() 清定时器");
  const env3 = runHandlers({ manualTimers: true });
  void env3.call({ action: "usage-detail-overview", requestId: "d1", view: "overview", scope: { kind: "today" } });
  env3.sandbox.forgetUsageDetailWindow(7);
  assert.deepEqual(env3.cleared, [env3.timers[0]], "毁窗路径调用 __zuUdAbandon 同步清 20s 定时器");
  assert.equal(env3.inflightOf(7), 0);
});

test("usage-detail: drain waits for accepted queries and releases the moment the last one finishes", async () => {
  const env = runHandlers({});
  assert.equal(await env.sandbox.usageDetailIdle(), undefined, "没有在途：立即放行");
  void env.call(req7({ requestId: "q1" }));
  void env.call(req7({ requestId: "q2" }));
  let done = false;
  env.sandbox.usageDetailIdle().then(() => { done = true; });
  await env.settle();
  assert.equal(done, false, "两条在途：排水等着");
  env.spawns[0].child.stdout.emit("data", Buffer.from(GOOD_ENV + "\n"));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.equal(done, false, "还剩一条：继续等");
  env.spawns[1].child.stdout.emit("data", Buffer.from(GOOD_ENV + "\n"));
  env.spawns[1].child.emit("close", 0);
  await env.settle();
  assert.equal(done, true, "最后一条回完：排水放行（通知发生在窗桶摘掉之后）");
  assert.equal(env.inflightOf(7), 0);
  assert.equal(env.deliveries.length, 2, "排水不影响回包");
  assert.equal(await env.sandbox.usageDetailIdle(), undefined);
});
