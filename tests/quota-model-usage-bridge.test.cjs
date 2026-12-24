"use strict";
// 模型用量周期查询桥（quota-detail-usage · RaxBox Period Sync P3）回归。
// 整份加载 domain-quota-detail.cjs（假 __zusageBind 提供域绑定服务与可控时钟），验：请求校验与判定顺序
// （SEC-01/CACHE-03）、单飞缓存与新鲜窗（CACHE-01）、代际守卫（ID-04）、回执整形（协议 §3.2）、失败隔离
// （timeout / spawn_failed / bad_output / too_large / Python ok:false 透传）与生命周期（forgetWindow /
// dispose / quiesce / health 自检）。内核级域实例协议（排水时限、换代交接、登记表路由、绑定行）照旧由
// tests/inject-main-runtime.test.cjs 与 tests/inject-quota-detail.test.cjs 验，这里不重测。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { EventEmitter } = require("events");
// 端到端用例的真实解释器按平台解析（与 tests/domain-performance.test.cjs 同款）：Windows 上没有 python3
const PY = process.env.ZUSAGE_TEST_PYTHON || process.env.PYTHON_E2E || (process.platform === "win32" ? "python" : "python3");

const DOMAIN_PATH = path.join(__dirname, "..", "domain-quota-detail.cjs");
const DOMAIN_SRC = fs.readFileSync(DOMAIN_PATH, "utf8");
const plain = (x) => JSON.parse(JSON.stringify(x));

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = 0;
  child.kill = () => { child.killed += 1; };
  return child;
}

/* 周期帧夹具（A03 周期引擎 entry.modelUsage 的形状；instanceId 规则同 §2.4） */
function muPeriod({ id = "fiveHour", startAtMs = 1000, endAtMs = 2000, instanceId, available = true, models } = {}) {
  return { id, instanceId: instanceId || (id + ":" + (startAtMs === null ? String(endAtMs) : startAtMs + "-" + endAtMs)),
    kind: "fixedWindow", startAtMs, endAtMs, available, exactness: "confirmed", evidence: { method: "test", authority: "test", observedAtMs: 0 }, models };
}
function muView({ generation = "g7", statsAvailable = true, statsUnavailableReason = null, periods } = {}) {
  return { v: 1, asOfMs: 2000, generation, statsAvailable, statsUnavailableReason, defaultId: null, periods: periods || [] };
}
/* Python quota-usage 出参夹具（A04 §3.1 合同） */
function pyRange(over = {}) {
  return Object.assign({ status: "ok", requests: 2, total: 100, input: 80, output: 20, cacheRead: 40, cacheWrite: 10,
    reasoning: 0, ratedRequests: 2, ratedOutput: 20, ratedGenMs: 10000, observedFromMs: 10, observedToMs: 2000, anomalyRows: 0, cost: [] }, over);
}
function pyOk(over = {}) {
  return Object.assign({ v: 1, ok: true, asOfMs: 5000, providerRows: 3, providerFirstAt: 10, providerLastAt: 2000,
    ranges: { fiveHour: pyRange() } }, over);
}
function fakeClient(over = {}) {
  return Object.assign({
    detailRequest: async () => ({ ok: true }),
    modelUsageView: () => muView({ periods: [muPeriod()] }),
    resolveModelUsageSource: () => ({ sourceId: "src-1" }),
    modelUsageGenerationOf: () => "g7",
  }, over);
}

const USAGE_REQ = { action: "quota-detail-usage", requestId: "u1", providerId: "bigmodel:main", generation: "g7", remote: false };

function runHandlers({ quotaClient, cfg, spawnImpl, manualTimers, source, zusage, pythonArgv: pythonArgvImpl } = {}) {
  const deliveries = [], spawns = [], timers = [], targets = [], released = [];
  let clock = 100000;
  const spawned = [];
  const client = quotaClient === undefined ? fakeClient() : quotaClient;
  const stubPrefs = () => {   // 镜像内核 quotaDetailPrefs（inject-main.cjs:709）的 config 键 → 偏好键映射
    const c = Object.assign({ quota_detail_tool: true, quota_detail_mcp: true, quota_detail_local: true, quota_detail_compare: true, quota_detail_snapshot: false, quota_detail_retention_days: 90, quota_detail_cache_min: 10 }, cfg || {});
    return { tool: c.quota_detail_tool !== false, mcp: c.quota_detail_mcp !== false, local: c.quota_detail_local !== false,
      compare: c.quota_detail_compare !== false, snapshot: c.quota_detail_snapshot === true,
      retentionDays: c.quota_detail_retention_days === 30 || c.quota_detail_retention_days === 180 ? c.quota_detail_retention_days : 90,
      cacheMinutes: c.quota_detail_cache_min === 5 || c.quota_detail_cache_min === 30 ? c.quota_detail_cache_min : 10 };
  };
  const sandbox = {
    Buffer, Map, JSON, Object, String, Math, Promise, Set, fs, path, process, console, setImmediate,
    Date: { now: () => clock },   // 可控时钟（域内只取 Date.now）：新鲜窗与过期重建
    setTimeout: manualTimers ? (fn, ms) => { timers.push({ fn, ms }); return timers.length; } : setTimeout,
    clearTimeout,
    LOG: () => {},
    scope: { releaseChild: (child) => { released.push(child); }, idle: () => Promise.resolve() },
    deliverPluginRequest: (w, requestId, result) => { targets.push([w && w.id, requestId]); deliveries.push({ requestId, result: { ...result } }); return Promise.resolve(true); },
    broadcastPluginState: () => {},
    quotaClientNow: () => client,   // 额度客户端归内核持有：域每次现读
    spawn: (py, args, opts) => { const c = spawnImpl ? spawnImpl(py, args, opts) : fakeChild(); spawns.push({ py, args, opts, child: c }); spawned.push(c); return c; },
    pythonArgv: pythonArgvImpl || (() => ({ exe: "py-fixture", pre: [], source: "stub", epoch: 0 })),
    invalidateCfgCache: () => {},
    HERE: "/fixture-runtime", ZUSAGE: zusage || "/fixture-runtime/zusage.py",
    pluginUpdaterModule: () => ({ updateConfig: async () => ({}) }),
    module: { exports: {} },
  };
  sandbox.__zusageBind = () => ({ LOG: sandbox.LOG, fs, path, spawn: sandbox.spawn, opTimeout: sandbox.setTimeout, clearTimeout: sandbox.clearTimeout, scope: sandbox.scope,
    deps: { HERE: sandbox.HERE, ZUSAGE: sandbox.ZUSAGE, pythonArgv: sandbox.pythonArgv, deliverPluginRequest: sandbox.deliverPluginRequest,
      broadcastPluginState: sandbox.broadcastPluginState, quotaDetailPrefs: stubPrefs, quotaClientNow: sandbox.quotaClientNow,
      pluginUpdaterModule: sandbox.pluginUpdaterModule, invalidateCfgCache: sandbox.invalidateCfgCache } });
  vm.createContext(sandbox);
  vm.runInContext(source || DOMAIN_SRC, sandbox);
  const instance = sandbox.module.exports.create();
  const target = { isDestroyed: () => false, id: 7 };
  const call = (req) => sandbox.handleQuotaDetailRequest(req, target);
  const callAs = (w, req) => sandbox.handleQuotaDetailRequest(req, w);
  const settle = () => new Promise((r) => setTimeout(r, 30));
  const reg = (expr) => vm.runInContext(expr, sandbox);
  return { sandbox, instance, call, callAs, settle, reg, deliveries, targets, spawns, spawned, timers, released, target,
    tick: (ms) => { clock += ms; }, clock: () => clock };
}

/* 发一条 usage 请求；feed=false 时子进程挂着不回（在途态手工驱动） */
async function exchange(env, req, { output = pyOk(), code = 0, feed = true } = {}) {
  const before = env.spawned.length;
  const p = env.call(Object.assign({}, USAGE_REQ, req));
  if (feed && env.spawned.length > before) {
    const child = env.spawned[env.spawned.length - 1];
    if (output !== null) child.stdout.emit("data", Buffer.from(typeof output === "string" ? output : JSON.stringify(output)));
    child.emit("close", code);
  }
  await env.settle();
  return p;
}

test("usage: request shape whitelisted; bad keys and shapes never spawn python (SEC-01/CACHE-03)", async () => {
  const env = runHandlers({});
  const bad = [   // 自包含完整请求对象（防基底补键）
    { action: "quota-detail-usage", requestId: "b1", generation: "g7", remote: false },                                  // 缺 providerId
    { action: "quota-detail-usage", requestId: "b2", providerId: "bigmodel:main", remote: false },                       // 缺 generation
    { action: "quota-detail-usage", requestId: "b3", providerId: "bigmodel:main", generation: "g7" },                    // 缺 remote
    { action: "quota-detail-usage", requestId: "b4", sid: "bad_id", providerId: "bigmodel:main", generation: "g7", remote: false },
    { action: "quota-detail-usage", requestId: "b5", sid: "../sess_abc", providerId: "bigmodel:main", generation: "g7", remote: false },
    { action: "quota-detail-usage", requestId: "b6", sid: "sess_" + "a".repeat(121), providerId: "bigmodel:main", generation: "g7", remote: false },
    { action: "quota-detail-usage", requestId: "b7", sid: 123, providerId: "bigmodel:main", generation: "g7", remote: false },
    { action: "quota-detail-usage", requestId: "b8", providerId: "", generation: "g7", remote: false },
    { action: "quota-detail-usage", requestId: "b9", providerId: "bad id", generation: "g7", remote: false },
    { action: "quota-detail-usage", requestId: "b10", providerId: "p".repeat(121), generation: "g7", remote: false },
    { action: "quota-detail-usage", requestId: "b11", providerId: "x'; drop table--", generation: "g7", remote: false },
    { action: "quota-detail-usage", requestId: "b12", providerId: "bigmodel:main", generation: "", remote: false },
    { action: "quota-detail-usage", requestId: "b13", providerId: "bigmodel:main", generation: "g/1", remote: false },
    { action: "quota-detail-usage", requestId: "b14", providerId: "bigmodel:main", generation: "g".repeat(33), remote: false },
    { action: "quota-detail-usage", requestId: "b15", providerId: "bigmodel:main", generation: "g7", remote: "yes" },
    { action: "quota-detail-usage", requestId: "b16", providerId: "bigmodel:main", generation: "g7", remote: 1 },
    { action: "quota-detail-usage", requestId: "b17", providerId: "bigmodel:main", generation: "g7", remote: false, url: "http://evil", sql: "drop table", dbPath: "/etc/passwd", headers: { authorization: "x" } },
  ];
  for (const req of bad) await env.call(req);
  assert.equal(env.spawns.length, 0, "坏请求一律不起子进程");
  assert.deepEqual(env.deliveries.map((d) => plain(d.result)), bad.map(() => ({ ok: false, v: 1, status: "bad_request", reason: "bad_request" })));
  // sid 是可选键：整键缺席放行（新会话/草稿），给了合法形状也放行
  await exchange(env, { requestId: "ok-nosid" });
  assert.equal(env.deliveries.at(-1).result.ok, true);
  await exchange(env, { requestId: "ok-sid", sid: "sess_abc-123" });
  assert.equal(env.deliveries.at(-1).result.ok, true);
  await exchange(env, { requestId: "ok-draft", sid: "draft" });
  assert.equal(env.deliveries.at(-1).result.ok, true);
});

test("usage: gate order — local_disabled, remote_ledger, restart_required, unknown_provider, source_not_ready, stats unavailable (CACHE-03)", async () => {
  const off = runHandlers({ cfg: { quota_detail_local: false } });
  await off.call(Object.assign({}, USAGE_REQ, { requestId: "o1", providerId: "!!", generation: "", remote: "yes" }));
  assert.deepEqual(plain(off.deliveries[0].result), { ok: false, v: 1, status: "unavailable", reason: "local_disabled" }, "local 偏好关优先于一切");
  const remote = runHandlers({});
  await remote.call(Object.assign({}, USAGE_REQ, { requestId: "o2", providerId: "!!", generation: "", remote: true }));
  assert.deepEqual(plain(remote.deliveries[0].result), { ok: false, v: 1, status: "unavailable", reason: "remote_ledger" }, "remote fail-closed 优先于形状");
  const oldModule = runHandlers({ quotaClient: {} });
  await oldModule.call(Object.assign({}, USAGE_REQ, { requestId: "o3" }));
  assert.equal(oldModule.deliveries[0].result.reason, "restart_required", "旧热模块缺周期查询面");
  const noClient = runHandlers({ quotaClient: null });
  await noClient.call(Object.assign({}, USAGE_REQ, { requestId: "o4" }));
  assert.equal(noClient.deliveries[0].result.reason, "restart_required");
  const unknown = runHandlers({ quotaClient: fakeClient({ resolveModelUsageSource: () => null }) });
  await unknown.call(Object.assign({}, USAGE_REQ, { requestId: "o5" }));
  assert.equal(unknown.deliveries[0].result.reason, "unknown_provider", "provider 未知先于源帧判定");
  const notReady = runHandlers({ quotaClient: fakeClient({ modelUsageView: () => null }) });
  await notReady.call(Object.assign({}, USAGE_REQ, { requestId: "o6" }));
  assert.equal(notReady.deliveries[0].result.reason, "source_not_ready", "源无 modelUsage 先于源级统计判定");
  const team = runHandlers({ quotaClient: fakeClient({ modelUsageView: () => muView({ statsAvailable: false, statsUnavailableReason: "team", periods: [] }) }) });
  await team.call(Object.assign({}, USAGE_REQ, { requestId: "o7" }));
  assert.deepEqual(plain(team.deliveries[0].result), { ok: false, v: 1, status: "unavailable", reason: "stats_disabled", statsUnavailableReason: "team" });
  for (const e of [off, remote, oldModule, noClient, unknown, notReady, team]) assert.equal(e.spawns.length, 0, "各不可用判定都不起子进程");
});

test("usage: fresh-window hit skips spawn and keeps the original computedAt; expiry rebuilds (CACHE-01)", async () => {
  const env = runHandlers({});
  await exchange(env, { requestId: "u1" });
  assert.equal(env.spawned.length, 1);
  assert.equal(env.deliveries[0].result.cached, false);
  const first = plain(env.deliveries[0].result);
  env.tick(1000);
  await exchange(env, { requestId: "u2" }, { feed: false });
  assert.equal(env.spawned.length, 1, "新鲜窗内直接命中缓存，零 spawn");
  const second = env.deliveries[1].result;
  assert.equal(second.cached, true);
  assert.equal(second.computedAtMs, first.computedAtMs, "命中回执保留原计算时刻");
  assert.deepEqual(plain(second.periods), first.periods);
  env.tick(15001);   // 越过 FRESH_MS
  await exchange(env, { requestId: "u3" });
  assert.equal(env.spawned.length, 2, "过期后重新起进程重建");
  assert.equal(env.deliveries[2].result.cached, false);
});

test("usage: same-key concurrency shares one child and answers every request; other generations never cross (CACHE-01)", async () => {
  const wcA = { isDestroyed: () => false, id: 7 }, wcB = { isDestroyed: () => false, id: 8 };
  const env = runHandlers({});
  void env.call(Object.assign({}, USAGE_REQ, { requestId: "c1" }));
  void env.callAs(wcB, Object.assign({}, USAGE_REQ, { requestId: "c2" }));
  void env.call(Object.assign({}, USAGE_REQ, { requestId: "c3" }));
  assert.equal(env.spawned.length, 1, "同键并发只起一个子进程");
  env.spawned[0].stdout.emit("data", Buffer.from(JSON.stringify(pyOk())));
  env.spawned[0].emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId).sort(), ["c1", "c2", "c3"], "各请求都收到回执");
  assert.deepEqual(env.deliveries.map((d) => d.result.cached), [false, false, false]);
  assert.deepEqual(env.targets.filter(([, id]) => id === "c2"), [[8, "c2"]], "等待者的回执投给自己的窗口");
  // 不同 generation 是不同键：g8 另起进程；访问 g8 即清同源 g7 条目（不串代际）
  const env2 = runHandlers({});
  await exchange(env2, { requestId: "a" });
  env2.tick(1000);
  await exchange(env2, { requestId: "b", generation: "g8" });
  assert.equal(env2.spawned.length, 2, "不同 generation 不共用缓存");
  env2.tick(1000);
  await exchange(env2, { requestId: "c", generation: "g7" }, { feed: false });
  assert.equal(env2.spawned.length, 3, "同源旧代际条目访问即清，g7 走重建");
});

test("usage: generation flip or instance-set change mid-flight → stale_generation, not cached; closed source stops querying (ID-04)", async () => {
  let gen = "g7";
  const env = runHandlers({ quotaClient: fakeClient({ modelUsageView: () => muView({ generation: gen, periods: [muPeriod()] }), modelUsageGenerationOf: () => gen }) });
  void env.call(Object.assign({}, USAGE_REQ, { requestId: "s1" }));
  assert.equal(env.spawned.length, 1);
  gen = "g8";   // 子进程在途期间换代
  env.spawned[0].stdout.emit("data", Buffer.from(JSON.stringify(pyOk())));
  env.spawned[0].emit("close", 0);
  await env.settle();
  assert.deepEqual(plain(env.deliveries[0].result), { ok: false, v: 1, status: "unavailable", reason: "stale_generation" });
  assert.equal(env.reg("usageCache.size"), 0, "stale 结果不入缓存");
  // 实例集变了（5 分钟桶滚动换 instanceId）同样 stale
  let periods = [muPeriod()];
  const env2 = runHandlers({ quotaClient: fakeClient({ modelUsageView: () => muView({ periods }), modelUsageGenerationOf: () => "g7" }) });
  void env2.call(Object.assign({}, USAGE_REQ, { requestId: "s2" }));
  periods = [muPeriod({ instanceId: "fiveHour:999" })];
  env2.spawned[0].stdout.emit("data", Buffer.from(JSON.stringify(pyOk())));
  env2.spawned[0].emit("close", 0);
  await env2.settle();
  assert.equal(env2.deliveries[0].result.reason, "stale_period", "v1.3：实例集变化（generation 未变）回 stale_period，同样不缓存");
  // 源关闭（statsAvailable=false）后不再查询：判定顺序在缓存命中之前，新鲜缓存也不回
  let view = muView({ periods: [muPeriod()] });
  const env3 = runHandlers({ quotaClient: fakeClient({ modelUsageView: () => view }) });
  await exchange(env3, { requestId: "k1" });
  assert.equal(env3.deliveries[0].result.ok, true);
  view = muView({ statsAvailable: false, statsUnavailableReason: "disabled", periods: [] });
  env3.tick(1000);
  await exchange(env3, { requestId: "k2" }, { feed: false });
  assert.equal(env3.spawned.length, 1, "源关闭后不再起子进程");
  assert.deepEqual(plain(env3.deliveries[1].result), { ok: false, v: 1, status: "unavailable", reason: "stats_disabled", statsUnavailableReason: "disabled" });
});

test("usage: shaping — quality tiers, amount merge, coverage, rates, status and warnings per §3.2", async () => {
  const mk = async (range, requestId) => {
    const env = runHandlers({});
    await exchange(env, { requestId }, { output: pyOk({ ranges: { fiveHour: range } }) });
    return env.deliveries[0].result.periods.fiveHour;
  };
  // exact：有 exact 组、无 default/fuzzy、coverage=1
  const exact = await mk(pyRange({ cost: [{ model: "glm-5.3", requests: 2, total: 100, input: 80, output: 20, cacheRead: 40, cacheWrite: 10, amount: 1.5, currency: "USD", tier: "exact" }] }), "m1");
  assert.deepEqual(plain(exact), { instanceId: "fiveHour:1000-2000", status: "ok",
    metrics: { requestCount: 2, totalTokens: 100, inputTokens: 80, outputTokens: 20, cacheReadTokens: 40, cacheWriteTokens: 10,
      cacheHitRate: 0.5, avgOutputTps: 2, ratedRequests: 2, unratedRequests: 0,
      equivalentApiCost: { amount: 1.5, currency: "USD", quality: "exact", pricedTokenCoverage: 1, partial: false } },
    observedFromMs: 10, observedToMs: 2000, warnings: [] });
  // partial：fuzzy 组并入金额；default 照给但不进金额与覆盖分子
  const partial = await mk(pyRange({ cost: [
    { model: "a", total: 60, amount: 0.9, currency: "USD", tier: "exact" },
    { model: "b", total: 40, amount: 0.2, currency: "USD", tier: "fuzzy" },
    { model: "c", total: 0, amount: 0.1, currency: "USD", tier: "default" }] }), "m2");
  assert.equal(partial.metrics.equivalentApiCost.amount, 1.1, "金额 = exact+fuzzy 组之和");
  assert.equal(partial.metrics.equivalentApiCost.quality, "partial");
  assert.equal(partial.metrics.equivalentApiCost.partial, true);
  assert.ok(Math.abs(partial.metrics.equivalentApiCost.pricedTokenCoverage - 0.6) < 1e-9, "coverage 分子只算 exact 档");
  // none：无 exact/fuzzy 组 → amount:null（default 裸金额绝不冒充）
  const none = await mk(pyRange({ cost: [{ model: "c", total: 100, amount: 0.5, currency: "USD", tier: "default" }] }), "m3");
  assert.deepEqual(plain(none.metrics.equivalentApiCost), { amount: null, currency: null, quality: "none", pricedTokenCoverage: 0, partial: false });
  // 多币种：不合并，amount:null + warning（A05 实证当前构造恒 USD；行为仍按协议守着）
  const multi = await mk(pyRange({ cost: [
    { model: "a", total: 50, amount: 1, currency: "USD", tier: "exact" },
    { model: "b", total: 50, amount: 2, currency: "EUR", tier: "exact" }] }), "m4");
  assert.equal(multi.metrics.equivalentApiCost.amount, null);
  assert.equal(multi.metrics.equivalentApiCost.currency, null);
  assert.deepEqual(plain(multi.warnings), ["multi_currency"]);
  // cacheHitRate 为 null 的三种条件
  const emptyP = await mk(pyRange({ status: "empty", requests: 0, total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ratedRequests: 0, ratedOutput: 0, ratedGenMs: 0, observedFromMs: null, observedToMs: null }), "m5");
  assert.equal(emptyP.status, "empty", "Python empty → empty");
  assert.equal(emptyP.metrics.cacheHitRate, null, "无请求 → null");
  const zeroInput = await mk(pyRange({ requests: 1, input: 0, total: 5, output: 5, ratedRequests: 1, ratedOutput: 5, ratedGenMs: 1000, cost: [{ model: "a", total: 5, amount: 0.1, currency: "USD", tier: "exact" }] }), "m6");
  assert.equal(zeroInput.metrics.cacheHitRate, null, "input=0 → null");
  assert.equal(zeroInput.status, "partial");
  assert.equal(zeroInput.metrics.equivalentApiCost.quality, "exact");
  const anom = await mk(pyRange({ anomalyRows: 1 }), "m7");
  assert.equal(anom.metrics.cacheHitRate, null, "anomalyRows>0 → null");
  assert.deepEqual(plain(anom.warnings), ["cache_fields_inconsistent"]);
  assert.equal(anom.status, "partial");
  // avgOutputTps：无样本 → null（partial）；加权保留 1 位小数
  const unrated = await mk(pyRange({ ratedRequests: 0, ratedOutput: 0, ratedGenMs: 0, cost: [{ model: "a", total: 100, amount: 1, currency: "USD", tier: "exact" }] }), "m8");
  assert.equal(unrated.metrics.avgOutputTps, null);
  assert.equal(unrated.status, "partial");
  const tps = await mk(pyRange({ ratedOutput: 1234, ratedGenMs: 5000 }), "m9");
  assert.equal(tps.metrics.avgOutputTps, 246.8, "加权 = ΣratedOutput ÷ ΣratedGenMs × 1000，1 位小数");
  // NaN/Infinity 不进回执：金额和溢出 → null
  const overflow = await mk(pyRange({ cost: [
    { model: "a", total: 50, amount: 1e308, currency: "USD", tier: "exact" },
    { model: "b", total: 50, amount: 1e308, currency: "USD", tier: "exact" }] }), "m10");
  assert.equal(overflow.metrics.equivalentApiCost.amount, null, "金额和溢出回 null");
});

test("usage: an optional modelId is handed to the client — a pane on a split provider (magpie per-upstream) gets its own source; the renderer never picks the source", async () => {
  const seen = [];
  const EXTRA = "magpie:magpie@0a1b2c3d4e5f";
  const client = fakeClient({
    resolveModelUsageSource: (providerId, modelId) => { seen.push([providerId, modelId]); return { sourceId: modelId === "codexapis/b" ? EXTRA : "src-1" }; },
    modelUsageView: (id) => (id === "src-1" || id === EXTRA ? muView({ periods: [muPeriod()] }) : null),
  });
  const env = runHandlers({ quotaClient: client });
  const delivered = async (req) => {   // 发一条请求并喂回 Python 输出；回执从投递记录里按 requestId 取
    env.call(Object.assign({}, USAGE_REQ, req));
    const child = env.spawned[env.spawned.length - 1];
    child.stdout.emit("data", Buffer.from(JSON.stringify(pyOk())));
    child.emit("close", 0);
    await env.settle();
    const hit = env.deliveries.filter((d) => d.requestId === req.requestId).pop();
    assert.ok(hit, "有回执：" + req.requestId);
    return hit.result;
  };
  const r = await delivered({ requestId: "s1", providerId: "magpie", modelId: "codexapis/b" });
  assert.deepEqual(seen, [["magpie", "codexapis/b"]], "模型 id 原样交给额度客户端按映射定源");
  assert.equal(r.ok, true);
  assert.equal(r.sourceId, EXTRA, "明细按附属源解析，不再落到主源");
  const legacy = await delivered({ requestId: "s2", providerId: "magpie", modelId: "模型-1" });
  assert.deepEqual(seen[seen.length - 1], ["magpie", "模型-1"], "模型 id 原样交给额度客户端（非 ASCII 的模型名也放行）");
  assert.equal(legacy.sourceId, "src-1", "模型不在映射里：按供应商解析");
  const bare = await delivered({ requestId: "s2b", providerId: "magpie" });
  assert.deepEqual(seen[seen.length - 1], ["magpie", undefined], "不带模型 id（旧渲染端、或未分源的供应商）时仍按供应商解析");
  assert.equal(bare.sourceId, "src-1");
  const before = env.spawned.length;
  for (const bad of [{ modelId: "" }, { modelId: 7 }, { modelId: "a\nb" }, { modelId: "a\u0085b" }, { modelId: "a\u2028b" }, { modelId: "a\u202eb" }, { modelId: "a\u200bb" }, { modelId: "   " }, { modelId: "m".repeat(161) }, { modelid: "x" }, { sourceId: EXTRA }, { ranges: [] }]) {
    await env.call(Object.assign({}, USAGE_REQ, { requestId: "s3", providerId: "magpie" }, bad));
    const res = env.deliveries.filter((d) => d.requestId === "s3").pop().result;   // 同步回执从投递记录里取
    assert.deepEqual(plain(res), { ok: false, v: 1, status: "bad_request", reason: "bad_request" }, "坏形状整包拒绝：" + JSON.stringify(bad));
  }
  assert.equal(env.spawned.length, before, "坏形状零 spawn");
});

test("usage: reply carries only metrics and enums — no paths or secrets; argv contract is single JSON with whitelisted keys (SEC-01)", async () => {
  const env = runHandlers({});
  await exchange(env, { requestId: "w1" });
  const r = env.deliveries[0].result;
  assert.deepEqual(Object.keys(r).sort(), ["asOfMs", "cached", "computedAtMs", "generation", "ok", "periods", "providerFirstAt", "providerId", "providerLastAt", "providerRows", "scope", "sourceId", "v"]);
  assert.equal(r.scope, "provider-local");
  assert.equal(r.sourceId, "src-1");
  assert.equal(r.asOfMs, 5000, "asOf 取 Python 回显");
  const s = JSON.stringify(plain(r));
  for (const forbidden of ["fixture", "zusage", "secret", "password", "/etc/", "drop table"]) assert.ok(s.indexOf(forbidden) < 0, "回执不含: " + forbidden);
  const sp = env.spawns[0];
  assert.deepEqual(Array.from(sp.args).slice(0, 3), ["-B", "/fixture-runtime/zusage.py", "quota-usage"]);
  assert.equal(sp.args.length, 4, "单个 JSON 位置参数，无 shell");
  assert.equal(sp.opts.windowsHide, true);
  const arg = JSON.parse(sp.args[3]);
  assert.deepEqual(Object.keys(arg).sort(), ["asOfMs", "provider", "ranges", "v"], "Python 入参只允许 v/provider/asOfMs/ranges(/models)");
  assert.equal(arg.provider, "bigmodel:main", "provider 来自白名单校验后的请求值");
  assert.deepEqual(Object.keys(arg.ranges[0]).sort(), ["endMs", "id", "startMs"]);
  assert.equal(arg.ranges[0].startMs, 1000);
  assert.equal(arg.ranges[0].endMs, 2000);
});

test("usage: identical intervals are queried once and backfilled to every period id; range cap keeps python args ≤12; models scope handled per §3.1", async () => {
  // fiveHour 与 recent5h 同区间：只送一条、回填两个 id
  const env2 = runHandlers({ quotaClient: fakeClient({ modelUsageView: () => muView({ periods: [muPeriod(), muPeriod({ id: "recent5h" })] }) }) });
  await exchange(env2, { requestId: "bf2" }, { output: pyOk() });
  const arg = JSON.parse(env2.spawns[0].args[3]);
  assert.equal(arg.ranges.length, 1, "相同 [start,end) 只送一条区间");
  assert.equal(arg.ranges[0].id, "fiveHour");
  const r2 = env2.deliveries[0].result.periods;
  assert.deepEqual(Object.keys(r2).sort(), ["fiveHour", "recent5h"]);
  assert.equal(r2.recent5h.metrics.requestCount, r2.fiveHour.metrics.requestCount, "指标回填到各自 id");
  assert.equal(r2.recent5h.instanceId, "recent5h:1000-2000");
  assert.notEqual(r2.recent5h.instanceId, r2.fiveHour.instanceId);
  // >12 个不同区间：截断到 12，其余周期回 error + range_limit_exceeded
  const many = [];
  for (let i = 0; i < 15; i++) many.push(muPeriod({ id: "p" + i, startAtMs: i * 1000, endAtMs: i * 1000 + 500 }));
  const env3 = runHandlers({ quotaClient: fakeClient({ modelUsageView: () => muView({ periods: many }) }) });
  const sentRanges = {};
  for (let i = 0; i < 12; i++) sentRanges["p" + i] = pyRange();
  await exchange(env3, { requestId: "bf3" }, { output: pyOk({ ranges: sentRanges }) });
  const arg3 = JSON.parse(env3.spawns[0].args[3]);
  assert.equal(arg3.ranges.length, 12, "Python 入参 ≤12 条");
  const p3 = env3.deliveries[0].result.periods;
  assert.equal(p3.p12.status, "error");
  assert.deepEqual(plain(p3.p12.warnings), ["range_limit_exceeded"]);
  assert.equal(p3.p0.status, "ok");
  // models 签名不一致：无过滤组照常查，带过滤组不冒充（error + models_scope_mismatch），顶层无 models 键
  const env4 = runHandlers({ quotaClient: fakeClient({ modelUsageView: () => muView({ periods: [muPeriod(), muPeriod({ id: "daily", models: ["glm-5.3"] })] }) }) });
  await exchange(env4, { requestId: "bf4" }, { output: pyOk() });
  const arg4 = JSON.parse(env4.spawns[0].args[3]);
  assert.equal(arg4.ranges.length, 1);
  assert.deepEqual(Object.keys(arg4).sort(), ["asOfMs", "provider", "ranges", "v"]);
  const p4 = env4.deliveries[0].result.periods;
  assert.equal(p4.daily.status, "error");
  assert.deepEqual(plain(p4.daily.warnings), ["models_scope_mismatch"]);
  assert.equal(p4.fiveHour.status, "ok");
  // 全周期同一 models 签名：顶层带 models 键
  const env5 = runHandlers({ quotaClient: fakeClient({ modelUsageView: () => muView({ periods: [muPeriod({ models: ["b", "a"] }), muPeriod({ id: "daily", models: ["a", "b"] })] }) }) });
  await exchange(env5, { requestId: "bf5" }, { output: pyOk() });
  const arg5 = JSON.parse(env5.spawns[0].args[3]);
  assert.deepEqual(arg5.models, ["a", "b"]);
});

test("usage: timeout kills the child once, replies once; the existing local action stays intact in the same sandbox", async () => {
  const slow = runHandlers({ manualTimers: true });
  void slow.call(Object.assign({}, USAGE_REQ, { requestId: "t1" }));
  assert.equal(slow.timers.length, 1);
  assert.equal(slow.timers[0].ms, 20000);
  slow.timers[0].fn();
  await slow.settle();
  assert.equal(slow.spawned[0].killed, 1, "超时即终止子进程");
  assert.deepEqual(slow.released, [slow.spawned[0]], "超时终止的子进程同步出册");
  assert.deepEqual(plain(slow.deliveries[0].result), { ok: false, v: 1, status: "unavailable", reason: "timeout" });
  slow.spawned[0].stdout.emit("data", Buffer.from(JSON.stringify(pyOk())));
  slow.spawned[0].emit("close", 0);
  await slow.settle();
  assert.equal(slow.deliveries.length, 1, "超时后迟到的输出不再投递");
  // 同沙箱既有 local 动作照常（失败隔离）
  void slow.call({ action: "quota-detail-local", requestId: "L1", kind: "tool", view: "summary" });
  assert.equal(slow.spawned.length, 2);
  slow.spawned[1].stdout.emit("data", Buffer.from('{"v":1,"ok":true,"status":"empty","data":{}}'));
  slow.spawned[1].emit("close", 0);
  await slow.settle();
  assert.deepEqual(plain(slow.deliveries[1].result), { v: 1, ok: true, status: "empty", data: {} }, "local 不受 usage 失败影响");
});

test("usage: spawn failure / bad output / too large / python ok:false passthrough are enumerated; failures are not cached; local unaffected", async () => {
  const cases = [
    { emit: (c) => { c.emit("error", new Error("ENOENT secret path")); }, reason: "spawn_failed" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from("not json")); c.emit("close", 0); }, reason: "bad_output" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from(JSON.stringify({ v: 2, ok: true }))); c.emit("close", 0); }, reason: "bad_output" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from(JSON.stringify(pyOk()))); c.emit("close", 1); }, reason: "bad_output" },
    { emit: (c) => { c.stdout.emit("data", Buffer.alloc(4 * 1024 * 1024 + 1)); c.emit("close", 0); }, reason: "too_large" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from(JSON.stringify({ v: 1, ok: false, status: "unavailable", reason: "db_unavailable" }))); c.emit("close", 0); }, reason: "db_unavailable" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from(JSON.stringify({ v: 1, ok: false, status: "bad_request", reason: "bad_request" }))); c.emit("close", 0); }, reason: "bad_request", status: "bad_request" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from(JSON.stringify({ v: 1, ok: false, status: "error", reason: "internal" }))); c.emit("close", 0); }, reason: "internal" },
  ];
  for (const c of cases) {
    const env = runHandlers({});
    await exchange(env, { requestId: "x" }, { feed: false });
    c.emit(env.spawned[0]);
    await env.settle();
    assert.equal(env.deliveries.length, 1);
    assert.equal(env.deliveries[0].result.status, c.status || "unavailable");
    assert.equal(env.deliveries[0].result.reason, c.reason);
    assert.equal(JSON.stringify(env.deliveries[0]).indexOf("secret") < 0, true, "异常 / stderr 原文不进回包");
    await exchange(env, { requestId: "y" });
    assert.equal(env.spawned.length, 2, "失败结果不入缓存：再发重新起进程");
    void env.call({ action: "quota-detail-local", requestId: "L9", kind: "tool", view: "summary" });
    assert.equal(env.spawned.length, 3);
    env.spawned[2].stdout.emit("data", Buffer.from('{"v":1,"ok":true,"status":"ready","data":{}}'));
    env.spawned[2].emit("close", 0);
    await env.settle();
    assert.equal(env.deliveries[2].result.ok, true, "失败隔离：local 照常回包");
  }
});

test("usage: spawn throwing replies spawn_failed and leaves no dangling job or window entry", async () => {
  const boom = runHandlers({ spawnImpl() { throw new Error("ENOENT"); } });
  await boom.call(Object.assign({}, USAGE_REQ, { requestId: "sp1" }));
  assert.deepEqual(plain(boom.deliveries[0].result), { ok: false, v: 1, status: "unavailable", reason: "spawn_failed" });
  assert.equal(boom.reg("usageJobs.size"), 0, "不留悬挂作业");
  assert.equal(boom.reg("quotaDetailLocalInflight.size"), 0, "不留空窗项");
});

test("usage: the per-window cap terminates the oldest child with busy whether it is a local or a usage child; no double replies", async () => {
  const env = runHandlers({});
  const cap = env.reg("QUOTA_DETAIL_LOCAL_MAX");
  assert.equal(cap, 6);
  for (let i = 0; i < cap; i++) void env.call({ action: "quota-detail-local", requestId: "L" + i, kind: "tool", view: "summary" });
  void env.call(Object.assign({}, USAGE_REQ, { requestId: "u1" }));   // 触发超限：最早的 local 被终止
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.reason]), [["L0", "busy"]]);
  assert.equal(env.spawned[0].killed, 1);
  assert.equal(env.spawned.length, cap + 1, "usage 子进程照常起");
  env.spawned[cap].stdout.emit("data", Buffer.from(JSON.stringify(pyOk())));
  env.spawned[cap].emit("close", 0);
  await env.settle();
  assert.equal(env.deliveries[1].result.cached, false, "usage 照常回包");
  // 反向：usage 属主在途被 local 新请求顶掉 → 属主只回一次 busy，共享作业不给等待者重复回
  const env2 = runHandlers({});
  void env2.call(Object.assign({}, USAGE_REQ, { requestId: "u1" }));   // usage 属主（最老）
  void env2.call(Object.assign({}, USAGE_REQ, { requestId: "u2" }));   // 同键等待者
  for (let i = 1; i < cap; i++) void env2.call({ action: "quota-detail-local", requestId: "L" + i, kind: "tool", view: "summary" });
  assert.equal(env2.spawned.length, cap, "等待者不占子进程名额");
  void env2.call({ action: "quota-detail-local", requestId: "L9", kind: "tool", view: "summary" });   // 第 7 条：顶掉最老的 usage 属主
  assert.equal(env2.spawned.length, cap + 1);
  assert.deepEqual(env2.deliveries.map((d) => [d.requestId, d.result.reason]), [["u1", "busy"]], "被顶掉的 usage 属主立刻回 busy");
  assert.equal(env2.spawned[0].killed, 1);
  env2.spawned[0].emit("close", 0);
  await env2.settle();
  assert.deepEqual(env2.deliveries.map((d) => d.requestId), ["u1", "u2"], "属主只回一次；等待者随后收到 busy");
  assert.equal(env2.deliveries[1].result.reason, "busy");
});

test("usage: forgetWindow terminates the shared child exactly once; the dead window gets nothing, alive co-waiters get busy", async () => {
  const wcA = { isDestroyed: () => false, id: 11 }, wcB = { isDestroyed: () => false, id: 12 };
  const env = runHandlers({});
  void env.callAs(wcA, Object.assign({}, USAGE_REQ, { requestId: "f1" }));
  void env.callAs(wcB, Object.assign({}, USAGE_REQ, { requestId: "f2" }));   // 同键并发：B 挂等待
  assert.equal(env.spawned.length, 1);
  wcA.isDestroyed = () => true;   // 真实链路里 forgetWindow 只由销毁钩子调用
  env.reg("forgetQuotaDetailWindow(11)");
  assert.deepEqual(env.spawned.map((c) => c.killed), [1], "本动作在途一并终止且只终止一次");
  assert.deepEqual(env.released, [env.spawned[0]], "域自己终止的子进程同步出册");
  env.spawned[0].emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.reason]), [["f2", "busy"]], "销毁的窗口不回执；活着的等待者回 busy");
});

test("usage: dispose clears the usage cache and state counters move; quiesce drains the shared job", async () => {
  const env = runHandlers({});
  const st0 = env.instance.api.state();
  assert.equal(st0.usageCache, 0);
  assert.equal(st0.usageInflight, 0);
  void env.call(Object.assign({}, USAGE_REQ, { requestId: "q1" }));
  assert.equal(env.instance.api.state().usageInflight, 1, "在途作业计数");
  let drained = false;
  const q = env.instance.quiesce().then(() => { drained = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(drained, false, "在途未清：排水等待不兑现");
  env.spawned[0].stdout.emit("data", Buffer.from(JSON.stringify(pyOk())));
  env.spawned[0].emit("close", 0);
  await Promise.race([q, new Promise((r) => setTimeout(r, 2000))]);
  assert.equal(drained, true, "在途清零即兑现");
  assert.equal(env.instance.api.state().usageCache, 1, "成功结果入缓存");
  env.instance.dispose();
  assert.equal(env.instance.api.state().usageCache, 0, "dispose 清空缓存");
});

test("usage: LRU keeps at most 16 entries; evicted keys rebuild, fresh keys hit", async () => {
  const env = runHandlers({});
  for (let i = 0; i < 18; i++) await exchange(env, { requestId: "l" + i, providerId: "prov:" + i });   // 不同 provider = 不同键
  assert.equal(env.reg("usageCache.size"), 16, "LRU 上限 16");
  await exchange(env, { requestId: "z0", providerId: "prov:0" });
  assert.equal(env.spawned.length, 19, "最老的已被逐出：重建");
  await exchange(env, { requestId: "z17", providerId: "prov:17" }, { feed: false });
  assert.equal(env.spawned.length, 19, "仍新鲜的条目直接命中");
});

test("usage: health self-check goes unhealthy when a whitelist regex is broken (candidates never ship)", () => {
  const good = runHandlers({});
  assert.deepEqual(plain(good.instance.health()), { ok: true });
  const anchor = "const QUOTA_DETAIL_USAGE_SID_RE = /^(?:sess|session)_[A-Za-z0-9._-]{1,120}$|^draft$/;";
  const brokenSrc = DOMAIN_SRC.replace(anchor, "const QUOTA_DETAIL_USAGE_SID_RE = /^sess_[A-Za-z0-9._-]{1,120}$/;");
  assert.notEqual(brokenSrc, DOMAIN_SRC, "夹具锚点：正则替换命中");
  const bad = runHandlers({ source: brokenSrc });
  assert.deepEqual(plain(bad.instance.health()), { ok: false, detail: "usage session id shape out of order" });
});

test("usage: end-to-end — real `python3 -B zusage.py quota-usage <json>` over a synthetic temp ledger, shaped into the reply (SEC-01)", { timeout: 60000 }, async () => {
  const os = require("os");
  const { spawn: realSpawn } = require("child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-quota-usage-e2e-"));
  try {
    fs.copyFileSync(path.join(__dirname, "..", "zusage.py"), path.join(dir, "zusage.py"));
    fs.copyFileSync(path.join(__dirname, "..", "token_pricing.py"), path.join(dir, "token_pricing.py"));
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ hosts: { zcode: { db_path: path.join(dir, "ledger.sqlite") } } }));
    // 合成账本：1 行命中 fiveHour（completed，可评分），1 行他 provider、1 行 failed（都不计入）
    fs.writeFileSync(path.join(dir, "build_ledger.py"), [
      "import sqlite3, sys",
      "con = sqlite3.connect(sys.argv[1])",
      "con.executescript('''",
      "CREATE TABLE model_usage (",
      "    id TEXT PRIMARY KEY, session_id TEXT, turn_id TEXT, query_source TEXT,",
      "    provider_id TEXT, model_id TEXT, status TEXT,",
      "    started_at INTEGER, first_token_at INTEGER, completed_at INTEGER,",
      "    duration_ms INTEGER, time_to_first_token_ms INTEGER,",
      "    input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,",
      "    cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER,",
      "    computed_total_tokens INTEGER, retry_count INTEGER",
      ");",
      "CREATE INDEX model_usage_started_model_idx ON model_usage(started_at, provider_id, model_id);",
      "''')",
      "rows = [",
      "  ('r1', 'sess_x', 't1', 'main_turn', 'bigmodel:main', 'glm-5.3', 'completed', 1000000, 1000500, 1005000, 5000, 500, 1000, 200, 0, 100, 50, 1200, 0),",
      "  ('r2', 'sess_y', 't2', 'main_turn', 'other:provider', 'glm-5.3', 'completed', 1000000, 1000500, 1005000, 5000, 500, 1000, 200, 0, 100, 50, 1200, 0),",
      "  ('r3', 'sess_x', 't3', 'main_turn', 'bigmodel:main', 'glm-5.3', 'failed', 1000000, 1000500, 1005000, 5000, 500, 1000, 200, 0, 100, 50, 1200, 0),",
      "]",
      "con.executemany('insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)",
      "con.commit(); con.close()",
    ].join("\n"));
    fs.writeFileSync(path.join(dir, "probe.py"), "import sys; sys.path.insert(0, " + JSON.stringify(dir) + "); import zusage; print(zusage.zcode_db_path())");
    const dbBuild = realSpawn(PY, ["-I", path.join(dir, "build_ledger.py"), path.join(dir, "ledger.sqlite")]);
    await new Promise((resolve, reject) => { dbBuild.on("close", (c) => (c === 0 ? resolve() : reject(new Error("ledger build failed " + c)))); setTimeout(() => resolve(), 5000); });
    const dbProbe = realSpawn(PY, ["-I", path.join(dir, "probe.py")]);
    let dbPathEcho = "";
    dbProbe.stdout.on("data", (d) => { dbPathEcho += d; });
    await new Promise((resolve, reject) => { dbProbe.on("close", (c) => (c === 0 ? resolve() : reject(new Error("db probe failed " + c)))); setTimeout(resolve, 5000); });
    assert.equal(dbPathEcho.trim(), path.join(dir, "ledger.sqlite"), "zusage 读到合成库路径（config.hosts.zcode.db_path 生效）");
    const env = runHandlers({
      zusage: path.join(dir, "zusage.py"),
      pythonArgv: () => ({ exe: PY, pre: [], source: "stub", epoch: 0 }),
      spawnImpl: (py, args, opts) => realSpawn(py, Array.from(args), Object.assign({ windowsHide: true }, opts)),
      quotaClient: fakeClient({ modelUsageView: () => muView({ periods: [muPeriod({ startAtMs: 900000, endAtMs: 1100000 })] }) }),
    });
    env.tick(2000000);   // 沙箱时钟推进到账本时刻之后：开区间端点钳到当前时刻才不会把窗口钳没
    await env.call(Object.assign({}, USAGE_REQ, { requestId: "e2e", providerId: "bigmodel:main", generation: "g7" }));
    const deadline = Date.now() + 30000;
    while (env.deliveries.length < 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));   // 有界轮询，不固定 sleep
    assert.equal(env.deliveries.length, 1, "真子进程照常回执");
    const r = env.deliveries[0].result;
    assert.equal(r.ok, true);
    assert.equal(r.providerId, "bigmodel:main");
    assert.equal(r.providerRows, 1, "他 provider 与 failed 行不计入 provider 总数");
    const p = r.periods.fiveHour;
    assert.equal(p.status, "ok");
    assert.equal(p.metrics.requestCount, 1);
    assert.equal(p.metrics.totalTokens, 1200);
    assert.equal(p.metrics.cacheHitRate, 0.1);
    assert.equal(p.metrics.avgOutputTps, 44.4);
    assert.equal(p.metrics.unratedRequests, 0);
    assert.equal(plain(p.metrics.equivalentApiCost).currency, "USD");
    assert.ok(typeof plain(p.metrics.equivalentApiCost).amount === "number" && plain(p.metrics.equivalentApiCost).amount > 0, "真价表给出正数金额");
    const s = JSON.stringify(plain(r));
    for (const forbidden of [dir, "ledger.sqlite", "secret"]) assert.ok(s.indexOf(forbidden) < 0, "回执不含库路径/临时目录等本地事实: " + forbidden);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("usage: rolling instance recalc mid-flight → stale_period (v1.3), not cached; generation flip still stale_generation (QUI-C-05)", async () => {
  // 滚动实例的 instanceId 由周期引擎按 asOf 派生（muInstanceRolling，entryView 跨 5 分钟桶重算）：
  // 回包复核用当前视图——请求发出后把视图里滚动周期的 instanceId 改掉（模拟跨桶重算）→ 必须判 stale_period 且不入缓存
  let periods = [muPeriod({ id: "recent5h", instanceId: "recent5h:1000" })];
  const env = runHandlers({ quotaClient: fakeClient({ modelUsageView: () => muView({ periods }), modelUsageGenerationOf: () => "g7" }) });
  void env.call(Object.assign({}, USAGE_REQ, { requestId: "sp1" }));
  periods = [muPeriod({ id: "recent5h", instanceId: "recent5h:1001" })];   // 跨桶重算：实例变了（generation 未变）
  env.spawned[0].stdout.emit("data", Buffer.from(JSON.stringify(pyOk())));
  env.spawned[0].emit("close", 0);
  await env.settle();
  assert.deepEqual(plain(env.deliveries[0].result), { ok: false, v: 1, status: "unavailable", reason: "stale_period" });
  assert.equal(env.reg("usageCache.size"), 0, "stale_period 不入缓存");
});

test("usage: oversized models payload is a registered protocol limit — whole request bad_request, zero spawn (QUI-C-04, v1.3 更正)", async () => {
  // 钉住现状：§3.1 上限组合（12 区间 × 32 模型 × 128 字符）可超 4KB；选组规则「无过滤组优先」下
  // payload 带 models 时必然没有无 models 的周期，不存在可降级空间——任何形态超限都整包 bad_request
  const XL = Array.from({ length: 32 }, () => "m".repeat(128));
  const env = runHandlers({ quotaClient: fakeClient({ modelUsageView: () => muView({ periods: [
    muPeriod({ id: "fiveHour", models: XL }), muPeriod({ id: "daily", startAtMs: 3000, endAtMs: 4000, models: XL }),
  ] }) }) });
  await env.call(Object.assign({}, USAGE_REQ, { requestId: "x2" }));
  assert.equal(env.spawned.length, 0, "超限零 spawn");
  assert.deepEqual(plain(env.deliveries[0].result), { ok: false, v: 1, status: "bad_request", reason: "bad_request" });
  assert.equal(env.reg("usageJobs.size"), 0, "不建作业");
  assert.equal(env.instance.api.state().usageInflight, 0, "在途计数为 0");
});

test("usage: quiesce gate counts usage jobs — idle stays pending until the shared job drains (QUI-P-01)", async () => {
  const env = runHandlers({});
  assert.equal(env.reg("quotaDetailIdle()"), undefined, "没有在途：立即放行");
  void env.call(Object.assign({}, USAGE_REQ, { requestId: "g1" }));   // 假子进程不回包：作业在途
  assert.equal(env.instance.api.state().usageInflight, 1, "在途作业计数");
  let drained = false;
  const p = env.reg("quotaDetailIdle()");
  assert.ok(p && typeof p.then === "function", "有 usage 在途：idle 返回 Promise 而不是立即放行");
  p.then(() => { drained = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(drained, false, "作业没回完：排水等待不兑现");
  // 关窗形态：在途桶已清空、子进程已标记终止但 close 未发——共享作业仍在 usageJobs 里，idle 必须继续等它（判据的独立价值）
  env.reg("forgetQuotaDetailWindow(7)");
  assert.equal(env.instance.api.state().usageInflight, 1, "作业要等 close 才出册");
  const q2 = env.reg("quotaDetailIdle()");
  assert.ok(q2 && typeof q2.then === "function", "桶已清空但作业未出册：idle 仍返回 Promise");
  let drained2 = false;
  q2.then(() => { drained2 = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(drained2, false, "作业未出册：等待仍不兑现");
  env.spawned[0].stdout.emit("data", Buffer.from(JSON.stringify(pyOk())));
  env.spawned[0].emit("close", 0);
  await env.settle();
  assert.equal(drained, true, "在途清零即兑现");
  assert.equal(drained2, true, "close 后作业出册：等待兑现");
  assert.equal(env.instance.api.state().usageInflight, 0, "计数归零");
});
