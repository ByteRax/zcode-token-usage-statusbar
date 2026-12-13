"use strict";
// 套餐额度消耗明细：主桥接线回归。
// pollPluginRequests 的前缀转发 + 内核的 quotaDetailPrefs 切片 + domain-quota-detail.cjs 正文直跑
// （handleQuotaDetailRequest / quotaDetailLocal / setQuotaDetailPrefs / 定位与授权握手 / 窗口销毁清理）：
// 信封校验、白名单键、只读 Python 起停、偏好事务、能力标记。域实例协议（排水时限、健康检查、换代交接）
// 由 tests/inject-main-runtime.test.cjs 的内核级用例验，这里的切片沙箱验不了。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const { EventEmitter } = require("events");
const { pathToFileURL } = require("url");

const { getInjectSlice, sliceInject } = require("./helpers/overlay-extract.cjs");
const SOURCE = fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8");

/* 宿主页夹具：窗口 URL 与 resourcesPath 必须同盘、带盘符（同 tests/inject-git-status.test.cjs 的 FX 写法）——
 * 页门按 path.relative(resourcesPath, fileURLToPath(url)) 判内外，win32 下无盘符的 file:///client/… 解析成 UNC 路径。 */
const FX = process.platform === "win32" ? path.resolve(path.sep, "client") : "/client";
const HOST_PAGE = pathToFileURL(path.join(FX, "resources", "app", "out", "renderer", "index.html")).href;
/* 同盘、同样是 file: 页面，但落在 resourcesPath 之外：页门按 path.relative 判「越出」，必须不读请求 */
const OUTSIDE_PAGE = pathToFileURL(path.join(FX, "elsewhere", "index.html")).href;

const DOMAIN_SRC = fs.readFileSync(path.join(__dirname, "..", "domain-quota-detail.cjs"), "utf8");
const HANDLERS = sliceInject("const QUOTA_DETAIL_LOCAL_KEYS", "\nmodule.exports = { id:", { file: "domain-quota-detail.cjs" });   // 域正文（不含绑定行与模块导出）
const PREFS_FN = sliceInject("function quotaDetailPrefs() {", "\nfunction syncQuotaProviders() {");   // 结束锚原是 clearRemoteRecovery（已随常驻查询泵迁入 domain-stats-pump.cjs）
const plain = (x) => JSON.parse(JSON.stringify(x));   // 沙箱 realm 对象转宿主 realm 再 deepEqual
const LOCAL_KEYS = ["kind", "view", "fromMs", "toMs", "q", "category", "status", "agent", "session", "project", "official", "limit", "cursor", "dim", "merge", "offset", "rankLimit"];

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = 0;
  child.kill = () => { child.killed += 1; };
  return child;
}

function runHandlers({ quotaClient, cfg, spawnImpl, updateConfig, wc, manualTimers, here } = {}) {
  const deliveries = [], spawns = [], patches = [], timers = [], targets = [], released = [];
  let broadcasts = 0, invalidations = 0;
  const spawned = [];
  /* 沙箱给的是域经绑定拿到的东西：服务（LOG / fs / path / spawn / 操作定时器 / clearTimeout / scope）与内核登记的依赖
   * （HERE / ZUSAGE / pythonArgv / deliverPluginRequest / broadcastPluginState / quotaDetailPrefs / quotaClientNow /
   * pluginUpdaterModule / invalidateCfgCache）。域文件的绑定行在切片之外，由内核级用例验。 */
  const sandbox = {
    Buffer, Map, JSON, Object, String, Math, Promise, fs, path, process,
    setTimeout: manualTimers ? (fn, ms) => { timers.push({ fn, ms }); return timers.length; } : setTimeout,   // 作用域的操作定时器（域内把 opTimeout 绑定成 setTimeout）：20s 看门狗与握手轮询
    clearTimeout,
    LOG: () => {},
    scope: { releaseChild: (child) => { released.push(child); } },   // 域自己终止的子进程出册（监督核作用域的接口）
    deliverPluginRequest: (w, requestId, result) => { targets.push([w && w.id, requestId]); deliveries.push({ requestId, result: { ...result } }); return Promise.resolve(true); },
    broadcastPluginState: () => { broadcasts += 1; },
    quotaClientNow: () => (quotaClient === undefined ? { detailRequest: async (req) => ({ ok: true, echoed: req.action, epoch: 7 }) } : quotaClient),   // 额度客户端归内核持有：域每次现读
    spawn: (py, args, opts) => { const c = spawnImpl ? spawnImpl() : fakeChild(); spawns.push({ py, args, opts, child: c }); spawned.push(c); return c; },
    readCfgCached: () => Object.assign({ python_path: "py-fixture" }, cfg || {}),
    pythonArgv: () => ({ exe: "py-fixture", pre: [], source: "stub", epoch: 0 }),
    invalidateCfgCache: () => { invalidations += 1; },   // 内核的配置缓存失效（写后的双保险）
    HERE: here || "/fixture-runtime", ZUSAGE: "/fixture-runtime/zusage.py",
    pluginUpdaterModule: () => ({ updateConfig: async (dir, patch) => { patches.push({ dir, patch: { ...patch } }); if (updateConfig) await updateConfig(); } }),   // 配置事务模块（热模块）：每次取当前的
    setImmediate, console,
  };
  const target = wc || { isDestroyed: () => false, getURL: () => HOST_PAGE, id: 7 };
  vm.createContext(sandbox);
  vm.runInContext(PREFS_FN + "\n" + HANDLERS, sandbox);
  const call = (req) => sandbox.handleQuotaDetailRequest(req, target);
  const callAs = (w, req) => sandbox.handleQuotaDetailRequest(req, w);   // 同一沙箱里换一个窗口发请求
  const settle = () => new Promise((r) => setTimeout(r, 30));
  return { sandbox, call, callAs, settle, deliveries, targets, spawns, patches, spawned, timers, released, broadcasts: () => broadcasts, invalidations: () => invalidations, target };
}

test("quotaDetailPrefs: defaults (entries on, snapshot off, 90 days, cache 10) and explicit values (U09)", () => {
  const a = runHandlers({});
  assert.deepEqual(JSON.parse(JSON.stringify(a.sandbox.quotaDetailPrefs())),
    { tool: true, mcp: true, local: true, compare: true, snapshot: false, retentionDays: 90, cacheMinutes: 10 });
  const b = runHandlers({ cfg: { quota_detail_tool: false, quota_detail_local: false, quota_detail_snapshot: true, quota_detail_retention_days: 180, quota_detail_cache_min: 30 } });
  assert.deepEqual(JSON.parse(JSON.stringify(b.sandbox.quotaDetailPrefs())),
    { tool: false, mcp: true, local: false, compare: true, snapshot: true, retentionDays: 180, cacheMinutes: 30 });
  const c = runHandlers({ cfg: { quota_detail_snapshot: "yes", quota_detail_retention_days: 7, quota_detail_cache_min: 7 } });
  assert.equal(c.sandbox.quotaDetailPrefs().snapshot, false, "非布尔真值不当开");
  assert.equal(c.sandbox.quotaDetailPrefs().retentionDays, 90, "非法保留期回落 90");
  assert.equal(c.sandbox.quotaDetailPrefs().cacheMinutes, 10, "非法缓存时长回落 10（= 现状）");
  assert.equal(runHandlers({ cfg: { quota_detail_cache_min: 5 } }).sandbox.quotaDetailPrefs().cacheMinutes, 5);
});

test("prefs action merges only supplied keys through the config transaction and replies with truth (U09)", async () => {
  const env = runHandlers({});
  await env.call({ action: "quota-detail-prefs", requestId: "r1", local: false, retentionDays: 30, cacheMinutes: 30 });
  assert.deepEqual(env.patches, [{ dir: "/fixture-runtime", patch: { quota_detail_local: false, quota_detail_retention_days: 30, quota_detail_cache_min: 30 } }]);
  assert.deepEqual(env.deliveries.map(plain), [{ requestId: "r1", result: { ok: true, prefs: { tool: true, mcp: true, local: true, compare: true, snapshot: false, retentionDays: 90, cacheMinutes: 10 } } }]);
  assert.equal(env.broadcasts(), 1, "写后即时广播，渲染端开关回填不等下一次会话");
  assert.equal(env.invalidations(), 1, "写后显式失效内核的配置缓存（mtime 判变的双保险）");
  const bad = runHandlers({});
  await bad.call({ action: "quota-detail-prefs", requestId: "r2", tool: "no" });
  await bad.call({ action: "quota-detail-prefs", requestId: "r3", retentionDays: 45 });
  await bad.call({ action: "quota-detail-prefs", requestId: "r3b", cacheMinutes: 1 });
  await bad.call({ action: "quota-detail-prefs", requestId: "r4", url: "http://evil" });
  assert.equal(bad.patches.length, 0, "非法输入不落盘；未知键被忽略");
  assert.deepEqual(bad.deliveries.map((d) => d.result.ok), [false, false, false, true]);
  const fail = runHandlers({ updateConfig: () => { throw new Error("boom secret"); } });
  await fail.call({ action: "quota-detail-prefs", requestId: "r5", mcp: false });
  assert.equal(fail.deliveries[0].result.error, "config write failed", "异常原文不回渲染端");
  assert.equal(fail.invalidations(), 0, "写失败不失效缓存");
});

test("server actions delegate to the hot quota client; old hot module gets restart_required (S01/U08)", async () => {
  const seen = [];
  const env = runHandlers({ quotaClient: { detailRequest: async (req) => { seen.push(req); return { ok: true, status: "ready", epoch: 3 }; } } });
  await env.call({ action: "quota-detail-summary", requestId: "a", kind: "tool" });
  await env.call({ action: "quota-detail-history", requestId: "b", range: "30d", force: true });
  await env.call({ action: "quota-detail-caps", requestId: "c" });
  assert.deepEqual(seen.map((r) => r.action), ["quota-detail-summary", "quota-detail-history", "quota-detail-caps"]);
  assert.deepEqual(env.deliveries.map((d) => plain(d.result)), [{ ok: true, status: "ready", epoch: 3 }, { ok: true, status: "ready", epoch: 3 }, { ok: true, status: "ready", epoch: 3 }]);
  assert.equal(env.spawns.length, 0, "服务端类动作不起 Python");
  const old = runHandlers({ quotaClient: {} });
  await old.call({ action: "quota-detail-caps", requestId: "d" });
  assert.deepEqual(old.deliveries, [{ requestId: "d", result: { ok: false, status: "unavailable", reason: "restart_required" } }]);
  const thrown = runHandlers({ quotaClient: { detailRequest: async () => { throw new Error("token leak"); } } });
  await thrown.call({ action: "quota-detail-summary", requestId: "e", kind: "mcp" });
  assert.deepEqual(thrown.deliveries, [{ requestId: "e", result: { ok: false, status: "unavailable", reason: "internal" } }]);
});

test("local reply carries the account epoch from the hot quota client (renderer drops replies of an old epoch)", async () => {
  const env = runHandlers({ quotaClient: { detailRequest: async () => ({ ok: true }), detailEpoch: () => 42 } });
  await env.call({ action: "quota-detail-local", requestId: "L9", kind: "tool", view: "capabilities" });
  env.spawned[0].stdout.emit("data", Buffer.from('{"v":1,"ok":true,"status":"ready","data":{}}'));
  env.spawned[0].emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map(plain), [{ requestId: "L9", result: { v: 1, ok: true, status: "ready", data: {}, epoch: 42 } }]);
  const noClient = runHandlers({ quotaClient: {} });   // 旧热模块：没有 detailEpoch 就不盖章（渲染端按无代际处理）
  await noClient.call({ action: "quota-detail-local", requestId: "L10", kind: "tool", view: "capabilities" });
  noClient.spawned[0].stdout.emit("data", Buffer.from('{"v":1,"ok":true,"status":"ready","data":{}}'));
  noClient.spawned[0].emit("close", 0);
  await noClient.settle();
  assert.equal(Object.prototype.hasOwnProperty.call(noClient.deliveries[0].result, "epoch"), false);
});

test("local action: whitelisted keys only, single JSON argv, read-only python, envelope relayed (D06/S01)", async () => {
  const env = runHandlers({});
  const p = env.call({ action: "quota-detail-local", requestId: "L1", kind: "tool", view: "records", fromMs: 1, toMs: 2, limit: 50,
    url: "http://evil", sql: "drop table tool_usage", dbPath: "/etc/passwd", headers: { authorization: "x" } });
  assert.equal(env.spawns.length, 1);
  const s = env.spawns[0];
  assert.equal(s.py, "py-fixture");
  assert.equal(s.opts.windowsHide, true);
  assert.deepEqual(Array.from(s.args).slice(0, 4), ["-B", "-m", "zusage", "tool-usage"], "模块方式启动内核（读部署时生成的字节码缓存）");
  assert.equal(s.opts.cwd, "/fixture-runtime", "工作目录＝内核所在目录");
  const arg = JSON.parse(s.args[4]);
  assert.deepEqual(Array.from(Object.keys(arg)).sort(), ["fromMs", "kind", "limit", "toMs", "v", "view"], "URL / SQL / 路径 / 请求头进不了参数");
  assert.equal(s.args.length, 5, "单个 JSON 位置参数，无 shell");
  assert.equal(arg.v, 1);
  assert.deepEqual(LOCAL_KEYS.slice().sort(), ["agent", "category", "cursor", "dim", "fromMs", "kind", "limit", "merge", "official", "offset", "project", "q", "rankLimit", "session", "status", "toMs", "view"]);
  s.child.stdout.emit("data", Buffer.from('{"v":1,"ok":true,"status":"ready","data":{"rows":[]}}\n'));
  s.child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map(plain), [{ requestId: "L1", result: { v: 1, ok: true, status: "ready", data: { rows: [] } } }]);
});

test("local action: pref off → disabled without spawning; oversized / unserializable → bad_request (U09/S01)", async () => {
  const off = runHandlers({ cfg: { quota_detail_local: false } });
  await off.call({ action: "quota-detail-local", requestId: "L2", kind: "tool", view: "summary" });
  assert.equal(off.spawns.length, 0, "本机统计关闭时不查库");
  assert.equal(off.deliveries[0].result.status, "disabled");
  const big = runHandlers({});
  await big.call({ action: "quota-detail-local", requestId: "L3", kind: "tool", view: "summary", q: "x".repeat(5000) });
  assert.equal(big.spawns.length, 0);
  assert.deepEqual(plain(big.deliveries[0].result), { ok: false, status: "bad_request", reason: "bad_request" });
  const cyc = {}; cyc.self = cyc;
  const bad = runHandlers({});
  await bad.call({ action: "quota-detail-local", requestId: "L4", cursor: cyc });
  assert.equal(bad.spawns.length, 0, "无法序列化的请求不发");
  assert.equal(bad.deliveries[0].result.ok, false);
});

test("local action: bad output / non-zero exit / spawn error / timeout / too large are enumerated, stderr never relayed (D06/S02)", async () => {
  const cases = [
    { emit: (c) => { c.stderr.emit("data", Buffer.from("Traceback: token=abc")); c.stdout.emit("data", Buffer.from("not json")); c.emit("close", 0); }, reason: "bad_output" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from('{"v":1,"ok":false,"status":"unavailable","reason":"db_locked"}')); c.emit("close", 2); }, reason: "bad_output" },
    { emit: (c) => { c.emit("error", new Error("ENOENT secret path")); }, reason: "spawn_failed" },
    { emit: (c) => { c.stdout.emit("data", Buffer.alloc(4 * 1024 * 1024 + 1)); c.emit("close", 0); }, reason: "too_large" },
  ];
  for (const c of cases) {
    const env = runHandlers({});
    void env.call({ action: "quota-detail-local", requestId: "x", kind: "tool", view: "summary" });
    c.emit(env.spawned[0]);
    await env.settle();
    assert.equal(env.deliveries.length, 1);
    assert.equal(env.deliveries[0].result.reason, c.reason);
    assert.equal(JSON.stringify(env.deliveries[0]).indexOf("secret") < 0, true, "异常 / stderr 原文不进回包");
  }
});

test("local action: 20s timeout kills the read-only python and replies timeout (D06)", async () => {
  const slow = runHandlers({ manualTimers: true });
  void slow.call({ action: "quota-detail-local", requestId: "t", kind: "tool", view: "summary" });
  assert.equal(slow.timers.length, 1);
  assert.equal(slow.timers[0].ms, 20000);
  assert.equal(slow.spawned[0].killed, 0);
  slow.timers[0].fn();
  await slow.settle();
  assert.equal(slow.spawned[0].killed, 1, "超时即终止子进程");
  assert.deepEqual(slow.deliveries, [{ requestId: "t", result: { ok: false, status: "unavailable", reason: "timeout" } }]);
  assert.deepEqual(slow.released, [slow.spawned[0]], "超时终止的子进程同步出册：作用域不再兜底重复杀");
  slow.spawned[0].stdout.emit("data", Buffer.from('{"v":1,"ok":true}'));
  slow.spawned[0].emit("close", 0);
  await slow.settle();
  assert.equal(slow.deliveries.length, 1, "超时后迟到的输出不再投递");
});

test("local action: concurrent queries from the same window each get their own reply (real-data regression: a page issues 2–3 local queries at once)", { timeout: 10000 }, async () => {
  const env = runHandlers({});
  const inflight = (e) => vm.runInContext("quotaDetailLocalInflight.size", e.sandbox);
  // 概览页同时发汇总 + 趋势、会话分析页同时发汇总 + 排行：原先「同窗只许一条在途」让先发的那条被顶掉、永远不回包
  void env.call({ action: "quota-detail-local", requestId: "sum", kind: "tool", view: "summary" });
  void env.call({ action: "quota-detail-local", requestId: "rank", kind: "tool", view: "ranking" });
  void env.call({ action: "quota-detail-local", requestId: "trend", kind: "tool", view: "trend" });
  assert.equal(env.spawned.length, 3);
  assert.deepEqual(env.spawned.map((c) => c.killed), [0, 0, 0], "并发的几条互不终止");
  assert.equal(inflight(env), 1, "同一窗口的在途归在一项里");
  for (const i of [2, 0, 1]) { env.spawned[i].stdout.emit("data", Buffer.from('{"v":1,"ok":true,"status":"empty","data":{}}')); env.spawned[i].emit("close", 0); }
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId).sort(), ["rank", "sum", "trend"], "三条各自回包");
  assert.equal(inflight(env), 0, "窗内没有在途后整窗摘掉");
});

test("local action: beyond the per-window cap the oldest in-flight query is terminated and gets an explicit busy reply; the rest are answered", { timeout: 10000 }, async () => {
  const env = runHandlers({});
  const inflight = (e) => vm.runInContext("quotaDetailLocalInflight.size", e.sandbox);
  const cap = vm.runInContext("QUOTA_DETAIL_LOCAL_MAX", env.sandbox);
  assert.equal(cap, 6);
  const ids = Array.from({ length: cap + 1 }, (_, i) => "q" + i);
  ids.forEach((requestId) => void env.call({ action: "quota-detail-local", requestId, kind: "tool", view: "summary" }));
  assert.equal(env.spawned.length, cap + 1);
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.status, d.result.reason]), [["q0", "unavailable", "busy"]], "最早的一条立刻回 busy，界面写明原因");
  assert.equal(env.spawned[0].killed, 1, "最早的一条被终止");
  assert.deepEqual(env.released, [env.spawned[0]], "被超限终止的那条同步出册");
  env.spawned[0].emit("error", new Error("killed"));            // 被终止的那条之后报 error / 才结束：都不再回第二次包
  env.spawned[0].emit("close", 0);
  await env.settle();
  assert.equal(env.deliveries.length, 1, "被终止的那条只回过一次");
  for (let i = 1; i <= cap; i++) { env.spawned[i].stdout.emit("data", Buffer.from('{"v":1,"ok":true,"status":"empty","data":{}}')); env.spawned[i].emit("close", 0); }
  await env.settle();
  assert.deepEqual(env.deliveries.slice(1).map((d) => d.requestId), ids.slice(1), "其余各条照常回包");
  assert.equal(inflight(env), 0, "在途表清空");
});

test("pollPluginRequests routes the registered prefix table only with a requestId and only on local host pages (S01)", async () => {
  const slice = getInjectSlice("pollPluginRequests");
  assert.ok(slice.indexOf("domainActionRoute(req.action)") > 0, "表驱动分支必须在切片内");
  assert.match(SOURCE, /const DOMAIN_ACTION_PREFIXES = \[\n  \["quota-detail-", "quota-detail", \{ ok: false, status: "unavailable", reason: "restart_required" \}, \{ ok: false, status: "unavailable", reason: "internal" \}\],/, "内核登记表：前缀 → 域组与「域不可用 / 处理器抛错」两种回执形状（表可增行，quota-detail 行形状锁定）");
  for (const [req, url, expected] of [
    [{ action: "quota-detail-caps", requestId: "qd-1" }, HOST_PAGE, "routed"],
    [{ action: "quota-detail-caps" }, HOST_PAGE, "silent"],          // 无 requestId 无处投递
    [{ action: "quota-detail-x", requestId: "qd-3" }, "https://evil.example/", "skipped"],                        // 外部网页不读请求
    [{ action: "quota-detail-x", requestId: "qd-4" }, OUTSIDE_PAGE, "skipped"],                                   // file: 但越出 resourcesPath
  ]) {
    const routed = [], deliveries = [];
    const wc = { isDestroyed: () => false, getURL: () => url, executeJavaScript: async () => [req] };
    vm.runInNewContext(slice + "\npollPluginRequests();", {
      path, console: { log: () => {} }, process: { platform: process.platform, resourcesPath: path.join(FX, "resources") },
      fileURLToPath: require("url").fileURLToPath, webContents: { getAllWebContents: () => [wc] },
      isMainWindowState: () => true,
      domainActionRoute: (action) => (action.indexOf("quota-detail-") === 0 ? ["quota-detail-", "quota-detail", {}, {}] : null),   // 与内核登记表同形：命中才转发
      domainInvoke: (group, method, args) => { routed.push({ group, method, req: args[0] }); return Promise.resolve(); },
      deliverPluginRequest: (w, id, result) => { deliveries.push({ id, result }); },
      LOG: () => {}, pluginRequestBusy: false, pluginUpdater: null, setTimeout, clearTimeout, Promise, Array, String, JSON,
    });
    await new Promise((r) => setTimeout(r, 20));
    if (expected === "routed") {
      assert.equal(routed.length, 1);
      assert.deepEqual([routed[0].group, routed[0].method], ["quota-detail", "handleRequest"], "分发恒走登记表给的组与 handleRequest");
      assert.equal(routed[0].req.requestId, "qd-1");
    }
    else { assert.equal(routed.length, 0); assert.equal(deliveries.length, 0, expected); }
  }
  /* 白名单外动作兜底不变 */
  const deliveries = [];
  const wc = { isDestroyed: () => false, getURL: () => HOST_PAGE, executeJavaScript: async () => [{ action: "time-travel", requestId: "u" }] };
  vm.runInNewContext(slice + "\npollPluginRequests();", {
    path, console: { log: () => {} }, process: { platform: process.platform, resourcesPath: path.join(FX, "resources") },
    fileURLToPath: require("url").fileURLToPath, webContents: { getAllWebContents: () => [wc] }, isMainWindowState: () => true,
    domainActionRoute: () => null,
    domainInvoke: () => Promise.resolve(),
    deliverPluginRequest: (w, id, result) => { deliveries.push({ id, result }); },
    LOG: () => {}, pluginRequestBusy: false, pluginUpdater: null, setTimeout, clearTimeout, Promise, Array, String, JSON,
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(deliveries.map(plain), [{ id: "u", result: { ok: false, error: "unknown action: time-travel" } }]);
});

test("pushPluginState carries the quotaDetail capability flag + prefs (renderer gates the entries on it) (U01/U08)", () => {
  const psSlice = getInjectSlice("pushPluginState");
  const pushed = [];
  vm.runInNewContext(psSlice + "\npushPluginState(wc, { supported: true });", {
    wc: { isDestroyed: () => false, executeJavaScript: (js) => { pushed.push(js); return Promise.resolve(); } },
    isMainWindowState: () => true, isLocalHostPage: () => true,
    readCfgCached: () => ({}), pythonArgv: () => ({ exe: "python3", pre: [], source: "stub", epoch: 0 }), quotaEnabled: () => true, resetBadgeEnabled: () => true, enhanceEnabled: () => true,
    suggestEnabled: () => true,
    insightsEntryEnabled: () => true, healSecondJumpEnabled: () => false,   // 上游 PR #545 起该推送还读这个开关；沙箱要补桩（同 inject-relaunch.test.cjs）
    enhanceProviderView: () => ({ available: false, version: 1, revision: 0, mode: "default", keyConfigured: false }),
    enhanceContextView: () => ({ capability: 0, readable: true, enabled: false, turns: 3, maxChars: 12000, allowFallback: false, revision: "0000000000000000", grantCount: 0 }),   // 上游 PR #562（issue #553）起该推送还读会话上下文视图；沙箱要补桩（同 inject-relaunch.test.cjs）
    mobileEnabled: () => false, quotaClient: null, enginePatcher: null,
    quotaDetailPrefs: () => ({ tool: true, mcp: false, local: true, compare: true, snapshot: false, retentionDays: 90 }),
  });
  const payload = JSON.parse(pushed[0].slice(pushed[0].indexOf("(") + 1, -1));
  assert.deepEqual(plain(payload.quotaDetail), { v: 1, supported: true, tool: true, mcp: false, local: true, compare: true, snapshot: false, retentionDays: 90, locate: false, locateReason: "extension_unavailable", grantSupported: false, sessionsGranted: null });
  /* 沙箱里没有 quotaDetailPrefs（旧切片）：不抛、不带该键 = 渲染端按「旧主进程」处理 */
  const pushed2 = [];
  vm.runInNewContext(psSlice + "\npushPluginState(wc, {});", {
    wc: { isDestroyed: () => false, executeJavaScript: (js) => { pushed2.push(js); return Promise.resolve(); } },
    isMainWindowState: () => true, isLocalHostPage: () => true,
    readCfgCached: () => ({}), pythonArgv: () => ({ exe: "python3", pre: [], source: "stub", epoch: 0 }), quotaEnabled: () => true, resetBadgeEnabled: () => true, enhanceEnabled: () => true,
    suggestEnabled: () => true,
    insightsEntryEnabled: () => true, healSecondJumpEnabled: () => false,   // 上游 PR #545 起该推送还读这个开关；沙箱要补桩（同 inject-relaunch.test.cjs）
    enhanceProviderView: () => ({ available: false, version: 1, revision: 0, mode: "default", keyConfigured: false }),
    enhanceContextView: () => ({ capability: 0, readable: true, enabled: false, turns: 3, maxChars: 12000, allowFallback: false, revision: "0000000000000000", grantCount: 0 }),   // 上游 PR #562（issue #553）起该推送还读会话上下文视图；沙箱要补桩（同 inject-relaunch.test.cjs）
    mobileEnabled: () => false, quotaClient: null, enginePatcher: null,
  });
  assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(pushed2[0].slice(pushed2[0].indexOf("(") + 1, -1)), "quotaDetail"), false);
});

test("structural lock: the quota detail domain never logs or relays credentials, reaches the config transaction only through the kernel-provided module, and the bundled quota client still has no process/network modules (S02)", () => {
  assert.equal(/LOG\([^)]*(token|authorization|secret|headers)/i.test(HANDLERS), false, "日志不得带凭据字段");
  assert.doesNotMatch(DOMAIN_SRC, /require\s*\(/, "域模块不能自己 require：依赖一律取自 __zusageBind");
  assert.match(DOMAIN_SRC, /const \{ updateConfig \} = pluginUpdaterModule\(\);/, "配置事务只经内核给的 pluginUpdaterModule 取当前模块");
  assert.match(DOMAIN_SRC, /opTimeout: setTimeout, clearTimeout, scope,/, "定时器绑定作用域的操作定时器：看门狗与握手轮询排水期照常有效，释放时一并清除");
  const route = SOURCE.slice(SOURCE.indexOf("/* ---------- 请求路由登记"), SOURCE.indexOf("/* ---------- 会话资源中心 P2"));
  assert.doesNotMatch(route, /require\(/, "内核只剩表驱动的路由登记：不再自己碰配置事务模块");
  assert.doesNotMatch(route, /handleQuotaDetailRequest/, "内核不再按名引用域内处理器：分发走 handleRequest");
  const qdSrc = fs.readFileSync(path.join(__dirname, "..", "quota-client.cjs"), "utf8");
  for (const m of qdSrc.matchAll(/require\("([^"]+)"\)/g)) assert.ok(["crypto", "fs", "os", "path"].includes(m[1]), "额度客户端模块依赖: " + m[1]);
});

test("local action: spawn throwing leaves no empty window entry behind and does not disturb the query already in flight", { timeout: 10000 }, async () => {
  const env = runHandlers({ spawnImpl() { throw new Error("ENOENT"); } });
  const inflight = (e) => vm.runInContext("quotaDetailLocalInflight.size", e.sandbox);
  void env.call({ action: "quota-detail-local", requestId: "x", kind: "tool", view: "summary" });
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.reason]), [["x", "spawn_failed"]]);
  assert.equal(inflight(env), 0, "起不来 Python 时不留下空的窗项");
  // 已有一条在途时另一条起失败：在途的那条照常，窗项留着等它
  let fail = false;
  const env2 = runHandlers({ spawnImpl() { if (fail) throw new Error("ENOENT"); return fakeChild(); } });
  void env2.call({ action: "quota-detail-local", requestId: "ok", kind: "tool", view: "summary" });
  fail = true;
  void env2.call({ action: "quota-detail-local", requestId: "bad", kind: "tool", view: "summary" });
  assert.deepEqual(env2.deliveries.map((d) => [d.requestId, d.result.reason]), [["bad", "spawn_failed"]]);
  assert.equal(vm.runInContext("quotaDetailLocalInflight.get(7).size", env2.sandbox), 1, "在途的那条还在表里");
  env2.spawned[0].stdout.emit("data", Buffer.from('{"v":1,"ok":true,"status":"empty","data":{}}')); env2.spawned[0].emit("close", 0);
  await env2.settle();
  assert.deepEqual(env2.deliveries.slice(1).map((d) => d.requestId), ["ok"]);
  assert.equal(inflight(env2), 0);
});

test("local action: the in-flight cap is per window and the busy reply goes to the window that issued the terminated query", { timeout: 10000 }, async () => {
  const wcA = { isDestroyed: () => false, getURL: () => HOST_PAGE, id: 7 };
  const wcB = { isDestroyed: () => false, getURL: () => HOST_PAGE, id: 8 };
  const env = runHandlers({ wc: wcA });
  const reg = (expr) => vm.runInContext(expr, env.sandbox);
  const cap = reg("QUOTA_DETAIL_LOCAL_MAX");
  const idsA = Array.from({ length: cap + 1 }, (_, i) => "a" + i);
  idsA.forEach((requestId) => void env.call({ action: "quota-detail-local", requestId, kind: "tool", view: "summary" }));
  void env.callAs(wcB, { action: "quota-detail-local", requestId: "b1", kind: "tool", view: "summary" });
  assert.equal(env.spawned.length, cap + 2, "另一个窗口各有各的上限：照常起进程");
  assert.deepEqual(env.targets.filter(([, id]) => id === "a0"), [[7, "a0"]], "busy 只回给发这条查询的窗口");
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["a0"]);
  assert.equal(reg("quotaDetailLocalInflight.get(8).size"), 1, "B 窗的在途记在 B 窗自己那项里");
  assert.equal(reg("quotaDetailLocalInflight.get(7).size"), cap, "A 窗到上限、不占 B 窗的名额");
});

test("local action: a destroyed window neither gets a reply nor keeps its in-flight entries; the destroy hook terminates every in-flight query of that window", { timeout: 10000 }, async () => {
  // 窗口在两条查询都在途时销毁：之后的 close 不回包，在途项不残留
  const wc = { isDestroyed: () => false, getURL: () => HOST_PAGE, id: 9 };
  const env = runHandlers({ wc });
  const inflight = (e) => vm.runInContext("quotaDetailLocalInflight.size", e.sandbox);
  void env.call({ action: "quota-detail-local", requestId: "gone-a", kind: "tool", view: "summary" });
  void env.call({ action: "quota-detail-local", requestId: "gone-b", kind: "tool", view: "trend" });
  assert.equal(env.spawned.length, 2);
  wc.isDestroyed = () => true;
  env.spawned[0].emit("close", 0); env.spawned[1].emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries, [], "窗口已销毁：不回包");
  assert.equal(inflight(env), 0, "在途表清空");
  // 窗口销毁钩子（内核）只剩一行即时转发：不等换代事务，交给 quota-detail 域的 forgetWindow
  const hook = SOURCE.slice(SOURCE.indexOf('wc.on("destroyed", () => {'), SOURCE.indexOf('wc.on("did-start-navigation"'));
  assert.ok(hook.indexOf('domainInvokeNow("quota-detail", "forgetWindow", [wc.id])') >= 0, "销毁钩子把本窗 id 即时交给域清理");
  assert.doesNotMatch(hook, /quotaDetailLocalInflight|qdChild/, "在途表归域所有：内核不再直接碰它");
});

test("forgetWindow: terminates every in-flight query of the destroyed window exactly once and unregisters each child; other windows are untouched; nothing is answered", { timeout: 10000 }, async () => {
  const env = runHandlers({});
  const wcLive = { isDestroyed: () => false, getURL: () => HOST_PAGE, id: 11 }, wcOther = { isDestroyed: () => false, getURL: () => HOST_PAGE, id: 12 };
  void env.callAs(wcLive, { action: "quota-detail-local", requestId: "a1", kind: "tool", view: "summary" });
  void env.callAs(wcLive, { action: "quota-detail-local", requestId: "a2", kind: "tool", view: "trend" });
  void env.callAs(wcOther, { action: "quota-detail-local", requestId: "b1", kind: "tool", view: "summary" });
  const reg = (expr) => vm.runInContext(expr, env.sandbox);
  assert.equal(reg("quotaDetailLocalInflight.get(11).size"), 2);
  vm.runInContext("forgetQuotaDetailWindow(11)", env.sandbox);
  assert.deepEqual(env.spawned.map((c) => c.killed), [1, 1, 0], "本窗两条各终止一次，另一窗的不动");
  assert.deepEqual(env.released, [env.spawned[0], env.spawned[1]], "域自己终止的子进程同步出册：作用域不再兜底重复杀");
  assert.equal(reg("quotaDetailLocalInflight.has(11)"), false, "本窗的窗桶摘掉");
  assert.equal(reg("quotaDetailLocalInflight.get(12).size"), 1, "别的窗口的在途照旧");
  env.spawned[0].emit("close", null); env.spawned[1].emit("close", 0);   // 被杀的子进程此刻才关闭
  await env.settle();
  assert.deepEqual(env.deliveries, [], "窗口已销毁：被终止的查询不回包（连 busy 也不回）");
  assert.equal(reg("quotaDetailLocalInflight.size"), 1, "另一窗的窗桶还在");
});

test("drain: with a query in flight the idle promise stays pending and settles once the last in-flight query is answered", { timeout: 10000 }, async () => {
  const env = runHandlers({});
  assert.equal(vm.runInContext("quotaDetailIdle()", env.sandbox), undefined, "没有在途：立即放行");
  void env.call({ action: "quota-detail-local", requestId: "d1", kind: "tool", view: "summary" });
  let drained = 0;
  const waiting = vm.runInContext("quotaDetailIdle()", env.sandbox).then(() => { drained += 1; });
  await new Promise((r) => setImmediate(r));
  assert.equal(drained, 0, "查询没回完：排水等待不兑现");
  env.spawned[0].stdout.emit("data", Buffer.from('{"v":1,"ok":true,"status":"ready","data":{}}'));
  env.spawned[0].emit("close", 0);
  await Promise.race([waiting, new Promise((r) => setTimeout(r, 2000))]);   // 等待者不兑现时 2 秒后照样往下断言（不让用例挂到超时）
  assert.equal(drained, 1, "在途清零即兑现一次");
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["d1"], "已受理的查询照常回执一次");
});

test("locate action: checks ext-status.json, validates sessionId, writes ext-open-request.json and reads ext-open-ack.json", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-qd-locate-"));
  try {
    const env = runHandlers({
      here: dir,
      quotaClient: {
        async detailRequest(req) {
          if (req.action === "quota-detail-caps") return { ok: true, v: 1, caps: { locate: false, locateReason: "no_verified_navigation" } };
          return { ok: false };
        },
      },
    });
    // 1. 无 ext-status.json → unavailable
    await env.call({ action: "quota-detail-locate", requestId: "loc-1", sessionId: "sess_abc" });
    assert.deepEqual(plain(env.deliveries.pop()), { requestId: "loc-1", result: { ok: false, status: "unavailable", reason: "extension_unavailable" } });
    // 2. 写入 ext-status.json → caps.locate 变为 true
    fs.writeFileSync(path.join(dir, "ext-status.json"), JSON.stringify({ v: 1, openSession: true, ts: Date.now() }));
    await env.call({ action: "quota-detail-caps", requestId: "caps-1" });
    const capsRes = plain(env.deliveries.pop());
    assert.equal(capsRes.result.caps.locate, true);
    assert.equal(capsRes.result.caps.locateReason, null);
    // 3. 非法 sessionId → bad_request
    await env.call({ action: "quota-detail-locate", requestId: "loc-2", sessionId: "bad_id" });
    assert.deepEqual(plain(env.deliveries.pop()), { requestId: "loc-2", result: { ok: false, status: "bad_request", reason: "invalid_session_id" } });
    // 4. 合法 sessionId → 写 ext-open-request.json，并等 ext-open-ack.json 回执
    const p = env.call({ action: "quota-detail-locate", requestId: "loc-3", sessionId: "sess_real_1" });
    await new Promise((r) => setTimeout(r, 20));
    const reqJson = JSON.parse(fs.readFileSync(path.join(dir, "ext-open-request.json"), "utf8"));
    assert.equal(reqJson.viewId, "session");
    assert.equal(reqJson.sessionId, "sess_real_1");
    fs.writeFileSync(path.join(dir, "ext-open-ack.json"), JSON.stringify({ id: reqJson.id, ok: true, ts: Date.now() }));
    await p;
    assert.deepEqual(plain(env.deliveries.pop()), { requestId: "loc-3", result: { ok: true, sessionId: "sess_real_1" } });
    // 5. quota-detail-grant: 缺 grantRequest 时返回 grant_unsupported；开启后写 viewId=grant 并等待 ack
    await env.call({ action: "quota-detail-grant", requestId: "g-1" });
    assert.deepEqual(plain(env.deliveries.pop()), { requestId: "g-1", result: { ok: false, status: "unavailable", reason: "grant_unsupported" } });
    fs.writeFileSync(path.join(dir, "ext-status.json"), JSON.stringify({ v: 1, openSession: true, grantRequest: true, sessionsGranted: false, ts: Date.now() }));
    const pg = env.call({ action: "quota-detail-grant", requestId: "g-2" });
    await new Promise((r) => setTimeout(r, 20));
    const gReq = JSON.parse(fs.readFileSync(path.join(dir, "ext-open-request.json"), "utf8"));
    assert.equal(gReq.viewId, "grant");
    fs.writeFileSync(path.join(dir, "ext-open-ack.json"), JSON.stringify({ id: gReq.id, ok: true, granted: true, ts: Date.now() }));
    await pg;
    assert.deepEqual(plain(env.deliveries.pop()), { requestId: "g-2", result: { ok: true, granted: true } });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
