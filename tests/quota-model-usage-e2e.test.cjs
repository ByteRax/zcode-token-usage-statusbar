"use strict";
// A08 · P5 集成端到端（真实拼接，尽量少用替身）：
//   真实 createQuotaClient（夹具凭据 + HTTP 桩，写法照 tests/quota-client.test.cjs）
//   → 真实 domain-quota-detail.cjs 处理器（沙箱切片，写法照 tests/inject-quota-detail.test.cjs，
//     但 spawn 用真实解释器跑 `-B zusage.py quota-usage <json>`）
//   → 临时合成账本（用完即删，绝不读真实宿主库）
//   → 回执 → tests/helpers/quota-chip-harness.cjs 喂回渲染端 → 断言浮层 HTML 数值/范围/归属/Tab/行高亮。
process.env.TZ = "Asia/Shanghai";   // 文案确定性（与 A07 基线口径一致；node --test 每文件独立进程）
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { spawn: realSpawn } = require("node:child_process");
// 真实解释器按平台解析（与 tests/domain-performance.test.cjs 同款）：Windows 上 PATH 上只有 python、没有 python3
const PY = process.env.ZUSAGE_TEST_PYTHON || process.env.PYTHON_E2E || (process.platform === "win32" ? "python" : "python3");

const W = path.join(__dirname, "..");
const Q = require(path.join(W, "quota-client.cjs"));
const DOMAIN_SRC = fs.readFileSync(path.join(W, "domain-quota-detail.cjs"), "utf8");
const { harness } = require("./helpers/quota-chip-harness.cjs");

/* ---------- 客户端夹具（quota-client.test.cjs 同款） ---------- */
const ENV = { ZCODE_CREDENTIAL_SECRET: "a08-e2e-secret" };
const KEY = Q.deriveCipherKey(ENV);
function encryptValue(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return "enc:v1:" + iv.toString("base64url") + "." + c.getAuthTag().toString("base64url") + "." + ct.toString("base64url");
}
function deferred() {
  let resolve, reject;
  const p = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise: p, resolve, reject };
}
function fakeRes(status, body) {
  return { status, headers: { get: () => null }, text: async () => body };
}
const flush = () => new Promise((r) => setTimeout(r, 5));
const CRED_FILE = (token) => ({ "oauth:bigmodel:access_token": encryptValue(token) });

/* ---------- 冻结时钟与合成账本行（JS 单一事实源，镜像进 Python 建库脚本） ---------- */
const T0 = 1793176000000;
const FIVE_H = 5 * 3600e3;
const PROVIDER = "account:bigmodel-individual-coding-plan";
// [id, sess, turn, source, provider, model, status, started, first, completed, dur, ttft, inp, out, reas, cr, cw, total, retry]
const ROWS = [
  ["r1", "s1", "t1", "main_turn", PROVIDER, "glm-5.3", "completed", T0 - 3600e3, T0 - 3600e3 + 500, T0 - 3600e3 + 5000, 5000, 500, 1000, 200, 0, 100, 50, 1200, 0],
  ["r2", "s2", "t2", "main_turn", PROVIDER, "glm-4.7", "completed", T0 - 1800e3, T0 - 1800e3 + 500, T0 - 1800e3 + 4000, 4000, 400, 1000, 200, 0, 100, 50, 1200, 0],
  ["r3", "s3", "t3", "main_turn", "other:prov", "glm-5.3", "completed", T0 - 3600e3, T0 - 3600e3 + 500, T0 - 3600e3 + 5000, 5000, 500, 1000, 200, 0, 100, 50, 1200, 0],
  ["r4", "s4", "t4", "main_turn", PROVIDER, "glm-5.3", "failed", T0 - 3600e3, T0 - 3600e3 + 500, T0 - 3600e3 + 5000, 5000, 500, 1000, 200, 0, 100, 50, 1200, 0],
];
const EXPECT = { requests: 2, total: 2400, input: 2000, output: 400, cacheRead: 200 };
const SCHEMA_SQL = "CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, turn_id TEXT, query_source TEXT, provider_id TEXT, model_id TEXT, status TEXT, started_at INTEGER, first_token_at INTEGER, completed_at INTEGER, duration_ms INTEGER, time_to_first_token_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER, cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER, computed_total_tokens INTEGER, retry_count INTEGER); CREATE INDEX model_usage_started_model_idx ON model_usage(started_at, provider_id, model_id);";

/* bigmodel 额度帧：unit=3 五小时活跃窗（percent>0 → recent5h 近似回退，BigModel 5h 不可 confirmed）+
 * unit=6 周窗（reset 在未来 → docs.z.ai 7 天 confirmed weekly）。 */
const MU_BODY = JSON.stringify({ success: true, data: { level: "max", limits: [
  { type: "TOKENS_LIMIT", unit: 3, percentage: 26, nextResetTime: T0 + 2 * 3600e3 },
  { type: "TOKENS_LIMIT", unit: 6, percentage: 42, nextResetTime: T0 + 4 * 86400e3 },
] } });
const SUB_OK = JSON.stringify({ code: 200, success: true, data: [] });

function makeClient({ token = "jwt.a08.token" } = {}) {
  const clock = { t: T0 };
  const credsRef = { value: CRED_FILE(token) };
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV),
    now: () => clock.t,
    credsPath: "/virtual/credentials.json",
    readFile: () => { if (credsRef.value === null) throw new Error("ENOENT"); return credsRef.value; },
    fetchImpl: (url, init) => {
      if (url.indexOf("/api/biz/subscription/list") >= 0) return Promise.resolve(fakeRes(200, SUB_OK));
      const d = deferred();
      calls.push({ url, auth: init && init.headers ? init.headers.authorization : "", d });
      return d.promise;
    },
  });
  return { client, clock, calls, credsRef };
}

/* ---------- 域沙箱（真实 spawn 真实 Python；Date 可控以便新鲜窗/桶位确定性） ---------- */
function makeDomain({ client, dir, exe = PY, clock = { t: T0 }, spawnImpl } = {}) {
  const spawns = [];
  const replies = new Map();   // requestId → 回执
  const sandbox = {
    Buffer, Map, JSON, Object, String, Math, Promise, Set, fs, path, process, console, setImmediate,
    Date: { now: () => clock.t },
    setTimeout, clearTimeout,
    LOG: () => {},
    scope: { releaseChild: () => {}, idle: () => Promise.resolve() },
    deliverPluginRequest: (w, requestId, result) => { replies.set(requestId, JSON.parse(JSON.stringify(result))); return Promise.resolve(true); },
    broadcastPluginState: () => {},
    quotaClientNow: () => client,
    spawn: (py, args, opts) => { const c = (spawnImpl || realSpawn)(py, Array.from(args), Object.assign({ windowsHide: true }, opts)); spawns.push(c); return c; },
    pythonArgv: () => ({ exe, pre: [], source: "stub", epoch: 0 }),
    invalidateCfgCache: () => {},
    HERE: dir, ZUSAGE: path.join(dir, "zusage.py"),
    pluginUpdaterModule: () => ({ updateConfig: async () => ({}) }),
    module: { exports: {} },
  };
  sandbox.__zusageBind = () => ({ LOG: sandbox.LOG, fs, path, spawn: sandbox.spawn, opTimeout: sandbox.setTimeout, clearTimeout: sandbox.clearTimeout, scope: sandbox.scope,
    deps: { HERE: sandbox.HERE, ZUSAGE: sandbox.ZUSAGE, pythonArgv: sandbox.pythonArgv, deliverPluginRequest: sandbox.deliverPluginRequest,
      broadcastPluginState: sandbox.broadcastPluginState,
      quotaDetailPrefs: () => ({ tool: true, mcp: true, local: true, compare: true, snapshot: false, retentionDays: 90, cacheMinutes: 10 }),
      quotaClientNow: sandbox.quotaClientNow, pluginUpdaterModule: sandbox.pluginUpdaterModule, invalidateCfgCache: sandbox.invalidateCfgCache } });
  vm.createContext(sandbox);
  vm.runInContext(DOMAIN_SRC, sandbox);
  const call = (req) => sandbox.handleQuotaDetailRequest(req, { isDestroyed: () => false, id: 7 });
  return { call, spawns, replies, clock, tick: (ms) => { clock.t += ms; }, reg: (e) => vm.runInContext(e, sandbox) };
}

/* ---------- 临时合成库（用完即删） ---------- */
async function buildLedger(t, dir, rows) {
  const py = rows.map((r) => "(" + r.map((v) => (typeof v === "string" ? JSON.stringify(v) : String(v))).join(",") + ")").join(",\n");
  fs.writeFileSync(path.join(dir, "build_ledger.py"),
    "import sqlite3\ncon = sqlite3.connect(" + JSON.stringify(path.join(dir, "ledger.sqlite")) + ")\n" +
    "con.executescript('''" + SCHEMA_SQL + "''')\nfor row in [\n" + py + "\n]:\n" +
    "    con.execute('insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', row)\n" +
    "con.commit(); con.close()\n");
  await new Promise((resolve, reject) => {
    const p = realSpawn(PY, ["-I", path.join(dir, "build_ledger.py")], { timeout: 20000 });
    p.on("close", (c) => (c === 0 ? resolve() : reject(new Error("ledger build failed " + c))));
    p.on("error", reject);
  });
}

/* ---------- 整链夹具：真实客户端 + 真实域（真 Python）+ 合成库 ---------- */
const USAGE_REQ = (requestId, generation) => ({ action: "quota-detail-usage", requestId, providerId: PROVIDER, generation, remote: false });
async function makeChain(t, over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mu-e2e-"));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* 忽略清理错误 */ } });
  fs.copyFileSync(path.join(W, "zusage.py"), path.join(dir, "zusage.py"));
  fs.copyFileSync(path.join(W, "token_pricing.py"), path.join(dir, "token_pricing.py"));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ hosts: { zcode: { db_path: over.dbPath || path.join(dir, "ledger.sqlite") } } }));
  if (!over.noLedger) await buildLedger(t, dir, over.rows || ROWS);
  const cc = makeClient({});
  cc.client.noteProvider(PROVIDER);
  cc.client.tick();
  assert.equal(cc.calls.length, 1, "客户端首拍发起额度请求");
  cc.calls[0].d.resolve(fakeRes(200, MU_BODY));
  await flush(); await flush();
  const srcId = cc.client.resolveModelUsageSource(PROVIDER);
  assert.ok(srcId && srcId.sourceId, "provider 解析到周期源: " + JSON.stringify(srcId));
  const entry = cc.client.view().sources[srcId.sourceId];
  assert.ok(entry && entry.modelUsage && entry.modelUsage.v === 1, "真实客户端条目带 modelUsage v1");
  const gen1 = cc.client.modelUsageGenerationOf(srcId.sourceId);
  assert.match(gen1, /^g\d+$/, "代际令牌形态");
  const env = makeDomain(Object.assign({ client: cc.client, dir }, over.domain || {}));
  return { dir, cc, client: cc.client, env, srcId: srcId.sourceId, entry, gen1 };
}

/* ---------- 渲染端接线：quota-detail-usage 请求 → 真实域 → 回执喂回 ---------- */
function makePump(h, env) {
  const fed = new Set();
  const hold = new Set();   // 迟到回执演练：扣在桥上暂不投递渲染端
  async function pump() {
    const reqs = (h.window.__zusagePluginRequests || []).filter((r) => r.action === "quota-detail-usage" && !fed.has(r.requestId));
    for (const r of reqs) { fed.add(r.requestId); await env.call(Object.assign({}, r)); }
    for (const [reqId, res] of env.replies) {
      if (fed.has("d:" + reqId) || hold.has(reqId)) continue;
      fed.add("d:" + reqId);
      h.window.__zusagePluginResult(Object.assign({ id: reqId }, res));
    }
  }
  pump.hold = hold;
  return pump;
}
async function waitUntil(fn, pump, ms = 20000, step = 50) {
  const dl = Date.now() + ms;
  for (;;) {
    if (pump) await pump();
    if (fn()) return true;
    if (Date.now() > dl) return fn();
    await new Promise((r) => setTimeout(r, step));
  }
}
/* 域回执异步到达（真 Python 子进程数百 ms）：调用后按 requestId 有界等待回执 */
async function waitReply(env, id, ms = 30000) {
  const dl = Date.now() + ms;
  while (!env.replies.has(id)) {
    if (Date.now() > dl) return env.replies.get(id);
    await new Promise((r) => setTimeout(r, 50));
  }
  return env.replies.get(id);
}
function freshChip(h, entry) {
  h.inject(); h.boot(); h.tick();
  const p = h.payload({ quota: { active: "bigmodel", byProvider: { [PROVIDER]: "bigmodel" }, sources: { bigmodel: entry } } });
  p.recent[0].sid = "sess_main";   // 夹具 payload 硬编码 sid_main；域侧 sid 正则要求 sess_* 形
  h.window.__zusageUpdate(p);
  return h.chipOf(h._ui.wrap);
}
function tipOf(h) { return h.body.children.find((e) => e.classList.contains("zusage-quota-tip")); }
function openTip(h, chip) { chip.listeners.get("mouseenter")[0].call(chip); return tipOf(h); }
function muReqs(h) { return (h.window.__zusagePluginRequests || []).filter((r) => r.action === "quota-detail-usage"); }
function pokes(h) { return (h.window.__zusagePluginRequests || []).filter((r) => r.action === "quota-poke"); }

/* ---------- A07 legacy 逐字节基线（同帧同夹具，锁 mu 分流不泄漏进 legacy 路径） ---------- */
const LEGACY_NOW = 1765413130000;
const A07_QUOTA_OK = {
  status: "ok", providerId: "account:bigmodel-individual-coding-plan", fetchedAt: LEGACY_NOW, stale: false, error: "", level: "max",
  windows: { fiveHour: { percent: 73, resetsAt: LEGACY_NOW + 3 * 3600e3, used: 4.2, total: 12, remaining: 7.8, currency: "USD", details: [] }, weekly: { percent: 42, resetsAt: LEGACY_NOW + 3 * 86400e3, details: [] }, monthly: { percent: 10, resetsAt: LEGACY_NOW + 20 * 86400e3, details: [] } },
  tools: { used: 102, total: 4000, resetsAt: LEGACY_NOW + 17 * 86400e3 }, models: ["GLM-5.3-Flash"],
  plan: { version: "V1", productName: "GLM Coding Max", validStart: "2026-02-28", validEnd: "2027-02-28" },
};
const LEGACY_BASELINE = "<style>.zusage-quota-tip .qt-h{font-weight:600;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));margin:0 0 7px;overflow-wrap:anywhere}.zusage-quota-tip .rt-row{display:flex;gap:12px;margin:4px 0;align-items:flex-start}.zusage-quota-tip .rt-row b{flex:0 0 86px;min-width:0;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-weight:500}.zusage-quota-tip .rt-row span{min-width:0;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));overflow-wrap:anywhere}.zusage-quota-tip .qt-cur{color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));font-weight:600}.zusage-quota-tip .qt-warn{color:#f5b944}.zusage-quota-tip .qt-note{margin-top:8px;padding-top:7px;border-top:1px solid var(--color-popover-border,var(--color-border,transparent));color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));overflow-wrap:anywhere}</style><div class=\"qt-h\">套餐额度 · GLM Coding Max · V1 · 有效期至 2027-02-28</div><div class=\"rt-row\"><b>5小时窗口</b><span>已用 73% · $4.20 / $12.00 · 剩余 $7.80 · 重置 2025-12-11 11:32</span></div><div class=\"rt-row\"><b>本周窗口</b><span>已用 42% · 重置 2025-12-14 08:32</span></div><div class=\"rt-row\"><b>月度窗口</b><span>已用 10% · 重置 2025-12-31 08:32</span></div><div class=\"rt-row\"><b>内置工具</b><span>102 / 4000 次 · 重置 2025-12-28 08:32</span></div><div class=\"rt-row\"><b>覆盖范围</b><span><span class=\"qt-cur\">GLM-5.3-Flash</span></span></div><div class=\"qt-note\">更新于 2025-12-11 08:32<br>套餐池为账号级：同账号所有模型共用，不是单个模型独享。点击 chip 立即刷新。悬停即拉新（1 分钟一次）。</div>";
function a07Period(id, extra) {
  return Object.assign({
    id, instanceId: id + ":100-200", kind: "rollingWindow", quotaWindowKey: id === "weekly" ? "weekly" : id === "subscription" ? null : "fiveHour",
    link: id === "subscription" ? null : "confirmed",
    startAtMs: LEGACY_NOW - 2 * 3600e3, endAtMs: LEGACY_NOW + 3 * 3600e3, resetAtMs: LEGACY_NOW + 3 * 3600e3,
    exactness: "confirmed", available: true, evidence: { method: "fixture", authority: "fixture", observedAtMs: LEGACY_NOW },
  }, extra || {});
}
function a07Mu(periods, extra) {
  return Object.assign({ v: 1, asOfMs: LEGACY_NOW, generation: "g1", statsAvailable: true, statsUnavailableReason: null, defaultId: "fiveHour", periods }, extra || {});
}

/* =========================================================================== */

test("主链 e2e：真实客户端→真实域→真 Python→合成库→渲染浮层（数值/范围/归属/Tab/行高亮）", { timeout: 120000 }, async (t) => {
  const chain = await makeChain(t);
  const h = harness();
  h._ui = h.buildComposer("workspace-main", "sess_main");
  const chip = freshChip(h, chain.entry);
  const pump = makePump(h, chain.env);
  const tip = openTip(h, chip);
  assert.equal(tip.classList.contains("zu-mu"), true, "mu 壳类");
  assert.equal(tip.style.maxWidth, "min(450px,calc(100vw - 16px))", "450px 宽度帽");
  assert.equal(muReqs(h).length, 1, "打开即发一次 quota-detail-usage");
  const req = muReqs(h)[0];
  assert.equal(req.providerId, PROVIDER);
  assert.equal(req.generation, chain.gen1, "generation 取自真实客户端帧");
  assert.equal(req.remote, false);
  assert.equal(req.sid, "sess_main");
  assert.ok(!("ranges" in req) && !("sql" in req) && !("dbPath" in req), "渲染端不传范围/SQL/路径");
  const ok = await waitUntil(() => {
    const v = h.window.__zuMuTest && h.window.__zuMuTest.cur();
    return v && v.fields && v.fields.total !== "—";
  }, pump);
  assert.equal(ok, true, "真 Python 回执落地（loading → 数值）");
  assert.equal(chain.env.spawns.length, 1, "整链只起 1 个 Python 子进程");
  assert.equal(chain.env.replies.size, 1);
  const v = h.window.__zuMuTest.cur();
  // 数值：合成库两行命中（他 provider / failed 行不计入）——域整形 × 渲染端格式化全真拼接
  assert.equal(v.fields.total, String(EXPECT.total), "总 Token");
  assert.equal(v.fields.input, String(EXPECT.input), "输入");
  assert.equal(v.fields.output, String(EXPECT.output), "输出");
  assert.equal(v.fields.cache, String(EXPECT.cacheRead), "缓存读取");
  assert.match(v.fields.hit, /^命中率 10(\.\d)?%$/, "cacheHitRate = cacheRead÷input");
  assert.equal(v.fields.calls, String(EXPECT.requests) + " 次", "模型调用数");
  assert.match(v.fields.tps, /^\d+(\.\d+)? t\/s$/, "加权输出速度有值");
  assert.match(v.fields.price, /^≈ /, "折合 API 价格（真价表金额；微小金额显 < 前缀形态）");
  // 归属与说明（协议 §5.3）
  assert.equal(v.fields.scope, "供应商本机记录");
  assert.match(v.fields.priceDetail, /历史账号未确认/);
  assert.match(v.fields.note, /额度为官方账号池 · 消费来自本机记录/);
  // 默认选中 = 最短 confirmed（BigModel weekly；recent5h 是 approximate 回退）
  assert.equal(v.selected, "weekly");
  assert.equal(v.tabAttrs.weekly.selected, true);
  assert.equal(v.tabAttrs.weekly.tabindex, "0");
  assert.equal(v.tabAttrs.recent5h.tabindex, "-1", "roving tabindex");
  assert.equal(v.winByPeriod.weekly.pressed, "true", "confirmed 行随选中给 aria-pressed");
  h.window.__zuMuTest.select("recent5h");
  const v5h = h.window.__zuMuTest.cur();
  assert.equal(v5h.winByPeriod.recent5h.linked, "approximate", "recent5h 行中性描边（BigModel 5h 不冒充官方窗）");
  assert.equal(v5h.winByPeriod.recent5h.pressed, "true");
  h.window.__zuMuTest.select("weekly");
  // Tab 标签与范围行（TZ Asia/Shanghai：T0 = 2026-10-27 13:20 CST；weekly 起点 T0-3d）
  const html = tip.innerHTML;
  assert.match(html, /周额度/);
  assert.match(html, /近 5 小时/, "回退 Tab 带「近」");
  assert.match(v.fields.range, / 至今$/, "统计区间 endAtMs 未来边界 → 至今");
  assert.match(v.fields.range, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} 至今$/, "范围行日期带年份到分（v791 全格式、v793 到分）");
  // 官方额度行照常渲染（unit=3 26%、unit=6 42%）
  assert.match(html, /已用 26%/);
  assert.match(html, /已用 42%/);
  // 回执卫生：无路径/无临时目录/无凭据
  const wire = JSON.stringify(chain.env.replies.get(req.requestId));
  for (const banned of [chain.dir, "ledger.sqlite", "jwt.", "authorization"]) assert.ok(wire.indexOf(banned) < 0, "回执不含本地事实: " + banned);
  // 再次打开同键：渲染端新鲜快照命中，域零新 spawn
  chip.listeners.get("mouseleave")[0].call(chip);
  h.pumpTimers(300);
  openTip(h, chip);
  await pump();
  assert.equal(muReqs(h).length, 1, "重开同键零请求（CACHE-01）");
  assert.equal(chain.env.spawns.length, 1);
});

test("CACHE-01 快速切换：连切 10 次周期只发 1 次请求、只起 1 个 Python 进程", { timeout: 120000 }, async (t) => {
  const chain = await makeChain(t);
  const h = harness();
  h._ui = h.buildComposer("workspace-main", "sess_main");
  const chip = freshChip(h, chain.entry);
  const pump = makePump(h, chain.env);
  openTip(h, chip);
  await waitUntil(() => h.window.__zuMuTest && h.window.__zuMuTest.cur().fields.total !== "—", pump);
  const mu = h.window.__zuMuTest;
  const p0 = pokes(h).length;   // 打开浮层已有一次 hover poke；选择不得再增
  const seq = ["recent5h", "weekly", "recent5h", "weekly", "recent5h", "weekly", "recent5h", "weekly", "recent5h", "weekly"];
  for (const id of seq) mu.select(id);
  await pump();
  assert.equal(muReqs(h).length, 1, "Tab 快切不新增请求（选择只改本地）");
  assert.equal(chain.env.spawns.length, 1, "快切不新增 Python 进程");
  assert.equal(pokes(h).length, p0, "选择不触发 quota-poke");
  assert.equal((h.window.__zusagePluginRequests || []).filter((r) => r.action === "quota-refresh").length, 0, "选择不触发 quota-refresh");
  // 快切后选中态停在最后一次选择，数值仍在
  assert.equal(mu.cur().selected, "weekly");
  assert.equal(mu.cur().fields.total, String(EXPECT.total));
});

test("CACHE-02 历史修订与删除：新鲜窗过后重建反映 UPDATE/DELETE（真 Python）", { timeout: 120000 }, async (t) => {
  const chain = await makeChain(t);
  const gen = chain.gen1;
  const q = async (id) => { await chain.env.call(USAGE_REQ(id, gen)); return waitReply(chain.env, id); };
  const first = await q("c1");
  assert.equal(first.periods.weekly.metrics.requestCount, 2);
  assert.equal(first.periods.weekly.metrics.totalTokens, EXPECT.total);
  // 修订：改一条已聚合行的 token → tick 越过 FRESH_MS(15s) → 重建反映修订
  await new Promise((resolve, reject) => {
    const p = realSpawn(PY, ["-I", "-c",
      "import sqlite3; con = sqlite3.connect(" + JSON.stringify(path.join(chain.dir, "ledger.sqlite")) + "); " +
      "con.execute('UPDATE model_usage SET computed_total_tokens = 9999, output_tokens = 8888 WHERE id = ?', ('r1',)); con.commit(); con.close()"], { timeout: 20000 });
    p.on("close", (c) => (c === 0 ? resolve() : reject(new Error("update failed " + c))));
    p.on("error", reject);
  });
  chain.env.tick(16000);
  const second = await q("c2");
  assert.equal(second.periods.weekly.metrics.totalTokens, 9999 + 1200, "修订后的 token 进聚合");
  assert.equal(second.periods.weekly.metrics.outputTokens, 8888 + 200, "修订后的输出进聚合");
  // 删除：删一条行 → 同理反映
  await new Promise((resolve, reject) => {
    const p = realSpawn(PY, ["-I", "-c",
      "import sqlite3; con = sqlite3.connect(" + JSON.stringify(path.join(chain.dir, "ledger.sqlite")) + "); " +
      "con.execute('DELETE FROM model_usage WHERE id = ?', ('r2',)); con.commit(); con.close()"], { timeout: 20000 });
    p.on("close", (c) => (c === 0 ? resolve() : reject(new Error("delete failed " + c))));
    p.on("error", reject);
  });
  chain.env.tick(16000);
  const third = await q("c3");
  assert.equal(third.periods.weekly.metrics.requestCount, 1, "删除后的行数");
  assert.equal(third.periods.weekly.metrics.totalTokens, 9999, "删除后只剩修订行");
});

test("PER-02 滚动窗口：未跨 5 分钟桶命中缓存；跨桶 instanceId 变化重新查询（真 Python）", { timeout: 120000 }, async (t) => {
  const chain = await makeChain(t);
  // 周期集合取域时钟驱动的滚动回退（§2.4：instanceId = id:floor(asOf/300000)）
  const rollView = () => ({
    v: 1, asOfMs: chain.env.clock.t, generation: "g7", statsAvailable: true, statsUnavailableReason: null, defaultId: "recent5h",
    periods: [{ id: "recent5h", instanceId: "recent5h:" + Math.floor(chain.env.clock.t / 300000), kind: "localRange",
      startAtMs: chain.env.clock.t - FIVE_H, endAtMs: chain.env.clock.t, link: "approximate", exactness: "approximate", available: true,
      evidence: { method: "t", authority: "t", observedAtMs: 0 } }],
  });
  const stub = { modelUsageView: rollView, resolveModelUsageSource: () => ({ sourceId: chain.srcId }), modelUsageGenerationOf: () => "g7" };
  const env = makeDomain({ client: stub, dir: chain.dir });
  const q = async (id) => { await env.call(USAGE_REQ(id, "g7")); return waitReply(env, id); };
  const r1 = await q("p1");
  assert.equal(r1.ok, true);
  assert.equal(env.spawns.length, 1);
  env.tick(1000);   // 未跨桶
  const r2 = await q("p2");
  assert.equal(r2.cached, true, "同桶命中缓存");
  assert.equal(env.spawns.length, 1, "零新进程");
  assert.equal(r2.periods.recent5h.metrics.requestCount, r1.periods.recent5h.metrics.requestCount);
  env.tick(300001);   // 跨过 5 分钟桶
  const r3 = await q("p3");
  assert.equal(r3.cached, false, "跨桶 instanceId 变化 → 重新查询");
  assert.equal(env.spawns.length, 2);
  assert.equal(r3.ok, true, "官方回执照常");
});

test("ID-04 身份轮换：凭据指纹变化→代际变化→旧缓存清除；迟到旧回执不改屏（真客户端）", { timeout: 120000 }, async (t) => {
  const chain = await makeChain(t);
  const h = harness();
  h._ui = h.buildComposer("workspace-main", "sess_main");
  const chip = freshChip(h, chain.entry);
  const pump = makePump(h, chain.env);
  openTip(h, chip);
  await waitUntil(() => h.window.__zuMuTest && h.window.__zuMuTest.cur().fields.total !== "—", pump);
  const gen1Reply = JSON.parse(JSON.stringify(await waitReply(chain.env, muReqs(h)[0].requestId)));
  assert.equal(chain.env.spawns.length, 1);
  assert.equal(chain.env.reg("usageCache.size"), 1, "g1 结果入缓存");
  // 轮换凭据：换 token → 时钟越过额度 TTL → 刷新 → 新指纹 → 新代际令牌
  chain.cc.credsRef.value = CRED_FILE("jwt.b08.other.token");
  chain.cc.clock.t += 10 * 60e3;
  for (let i = 0; i < 4 && chain.cc.calls.length < 2; i++) { chain.cc.client.tick(); await flush(); }
  assert.ok(chain.cc.calls.length >= 2, "凭据轮换后触发刷新（实际 " + chain.cc.calls.length + " 拍）");
  chain.cc.calls[chain.cc.calls.length - 1].d.resolve(fakeRes(200, MU_BODY));
  await flush(); await flush();
  const gen2 = chain.client.modelUsageGenerationOf(chain.srcId);
  assert.notEqual(gen2, chain.gen1, "指纹变化 → 代际令牌变化");
  // 渲染端帧换代（原位改 chip 帧的 generation，A07 同款）→ 关开浮层 → 新缓存键 → 旧代际条目被清
  const entry2 = chain.client.view().sources[chain.srcId];
  assert.equal(entry2.modelUsage.generation, gen2);
  chip.listeners.get("mouseleave")[0].call(chip);
  h.pumpTimers(300);
  chip.__zuQ.q.modelUsage = entry2.modelUsage;   // 整块换新帧：轮换跨了 5 分钟桶，instanceId 随 asOf 换代（§2.4）
  openTip(h, chip);
  await waitUntil(() => muReqs(h).length >= 2 && h.window.__zuMuTest.cur().fields.total !== "—", pump);
  assert.equal(chain.env.spawns.length, 2, "新代际重新起进程");
  assert.equal(chain.env.reg("usageCache.size"), 1, "旧代际缓存条目被清，只剩 g2");
  // 迟到的 g1 回执（篡改数值做标记，落在当前请求 id 上）：回调已随 g2 消费 + 代际不符双保险，不改屏
  const late = JSON.parse(JSON.stringify(gen1Reply));
  late.generation = chain.gen1;
  late.periods.weekly.metrics.totalTokens = 999999;
  h.window.__zusagePluginResult(Object.assign({ id: muReqs(h)[muReqs(h).length - 1].requestId }, late));
  assert.notEqual(h.window.__zuMuTest.cur().fields.total, "999999", "旧代际回执被丢弃");
  assert.equal(h.window.__zuMuTest.cur().fields.total, String(EXPECT.total), "屏上显示当前代数值");
});

test("ID-03 三种降级：remote_ledger / spawn_failed / db_unavailable，官方额度行照常渲染", { timeout: 120000 }, async (t) => {
  // (a) remote:true → remote_ledger，零 spawn
  const chain = await makeChain(t);
  await chain.env.call(Object.assign({}, USAGE_REQ("r1", chain.gen1), { remote: true }));
  const rep = await waitReply(chain.env, "r1");
  assert.deepEqual(rep, { ok: false, v: 1, status: "unavailable", reason: "remote_ledger" });
  assert.equal(chain.env.spawns.length, 0);
  // 渲染端 remote chip：不出 Tab、原因行、官方额度完整
  const h = harness();
  h._ui = h.buildComposer("workspace-main", "sess_main");
  const chip = freshChip(h, chain.entry);
  chip.__zuQ.remote = true;
  const tip = openTip(h, chip);
  assert.equal(h.window.__zuMuTest.cur().noData, "本机消费不可用 · 远端会话账本不在本机");
  assert.match(tip.innerHTML, /已用 26%/, "官方额度行照常");
  assert.equal(muReqs(h).length, 0, "remote 不发请求");
  // (b) Python 解释器路径不存在 → spawn_failed
  const chain2 = await makeChain(t, { domain: { exe: "/nonexistent/a08-python" } });
  await chain2.env.call(USAGE_REQ("r2", chain2.gen1));
  assert.deepEqual(await waitReply(chain2.env, "r2"), { ok: false, v: 1, status: "unavailable", reason: "spawn_failed" });
  assert.equal(chain2.env.spawns.length, 1, "真 spawn 出子进程对象随后报 ENOENT（域如实回 spawn_failed）");
  // (c) 库文件不存在 → 真 Python 回 db_unavailable → 域透传
  const chain3 = await makeChain(t, { dbPath: path.join(chain.dir, "missing-ledger.sqlite") });
  await chain3.env.call(USAGE_REQ("r3", chain3.gen1));
  assert.deepEqual(await waitReply(chain3.env, "r3"), { ok: false, v: 1, status: "unavailable", reason: "db_unavailable" });
  assert.equal(chain3.env.spawns.length, 1, "真 Python 起了进程");
  // 三种失败的渲染端形态：整包失败 → error 态原因行，官方额度行完整，不停在加载中
  const h2 = harness();
  h2._ui = h2.buildComposer("workspace-main", "sess_main");
  const chip2 = freshChip(h2, chain2.entry);
  openTip(h2, chip2);
  const req2 = muReqs(h2)[0];
  h2.window.__zusagePluginResult(Object.assign({ id: req2.requestId }, chain2.env.replies.get("r2")));
  const v2 = h2.window.__zuMuTest.cur();
  assert.equal(v2.fields.total, "—", "失败数值位 —");
  assert.equal(v2.fields.scope, "本机消费暂不可用");
  assert.match(v2.fields.note, /本机消费查询未完成 · 本机用量库不可用 · 官方额度不受影响/);
  assert.match(tipOf(h2).innerHTML, /已用 26%/, "官方额度行照常渲染");
  const h3 = harness();
  h3._ui = h3.buildComposer("workspace-main", "sess_main");
  const chip3 = freshChip(h3, chain3.entry);
  openTip(h3, chip3);
  const req3 = muReqs(h3)[0];
  h3.window.__zusagePluginResult(Object.assign({ id: req3.requestId }, chain3.env.replies.get("r3")));
  assert.match(h3.window.__zuMuTest.cur().fields.note, /本机用量库不可用/, "db_unavailable 同文案表");
});

test("旧协议：帧无 modelUsage 浮层与 legacy 逐字节一致；旧域失败回执→「本机消费不可用」不报错", () => {
  // 旧主进程帧（无 modelUsage）：输出与 v755 逐字节一致（A07 记录的黄金基线）
  const h = harness();
  h._ui = h.buildComposer("workspace-main", "sess_main");
  h.inject(); h.boot(); h.tick();
  const lp = h.payload({ quota: { active: "bigmodel", byProvider: { [PROVIDER]: "bigmodel" }, sources: { bigmodel: A07_QUOTA_OK } } });
  lp.recent[0].sid = "sess_main";
  h.window.__zusageUpdate(lp);
  const chip = h.chipOf(h._ui.wrap);
  const tip = openTip(h, chip);
  assert.equal(tip.innerHTML, LEGACY_BASELINE, "legacy 逐字节基线");
  assert.equal(tip.classList.contains("zu-mu"), false);
  // 旧域不认 usage 子动作：失败回执（bad_request）→ error 态原因行，不报错、官方行完整
  const h2 = harness();
  h2._ui = h2.buildComposer("workspace-main", "sess_main");
  h2.inject(); h2.boot(); h2.tick();
  const mu = a07Mu([a07Period("fiveHour"), a07Period("weekly")]);
  const mp = h2.payload({ quota: { active: "bigmodel", byProvider: { [PROVIDER]: "bigmodel" }, sources: { bigmodel: Object.assign({}, A07_QUOTA_OK, { modelUsage: mu }) } } });
  mp.recent[0].sid = "sess_main";
  h2.window.__zusageUpdate(mp);
  const chip2 = h2.chipOf(h2._ui.wrap);
  const tip2 = openTip(h2, chip2);
  const req = muReqs(h2)[0];
  h2.window.__zusagePluginResult(Object.assign({ id: req.requestId }, { ok: false, v: 1, status: "bad_request", reason: "bad_request" }));
  const v = h2.window.__zuMuTest.cur();
  assert.equal(v.fields.total, "—");
  assert.match(v.fields.note, /本机消费查询未完成 · 请求无效 · 官方额度不受影响/, "reason 过文案表，不露内部码");
  assert.match(tip2.innerHTML, /已用 73%/, "官方额度行照常");
});

test("REG-01：usage 查询失败不影响官方额度出数与 quota-poke 刷新", { timeout: 120000 }, async (t) => {
  const chain = await makeChain(t, { domain: { exe: "/nonexistent/a08-python" } });   // 统计查询必败
  const h = harness();
  h._ui = h.buildComposer("workspace-main", "sess_main");
  const chip = freshChip(h, chain.entry);
  assert.ok(chip.classList.contains("zu-quota"), "chip 照常挂载");
  const tip = openTip(h, chip);
  const req = muReqs(h)[0];
  h.window.__zusagePluginResult(Object.assign({ id: req.requestId }, { ok: false, v: 1, status: "unavailable", reason: "spawn_failed" }));
  const v = h.window.__zuMuTest.cur();
  assert.match(v.fields.note, /本机消费查询未完成/, "失败原因行");
  assert.match(tip.innerHTML, /已用 26%/, "官方额度 chip/浮层照常出数");
  assert.match(tip.innerHTML, /已用 42%/);
  // 刷新链路不受影响：点击 chip 照发 quota-refresh；悬停拉新照发 quota-poke
  assert.equal(pokes(h).length, 1, "hover poke 照发（打开浮层即拉新）");
  assert.equal(pokes(h)[0].reason, "hover");
  chip.listeners.get("click")[0].call(chip, { preventDefault() {}, stopPropagation() {} });
  assert.equal((h.window.__zusagePluginRequests || []).filter((r) => r.action === "quota-refresh").length, 1, "点击 chip 照发 quota-refresh（额度链与统计链互不阻塞）");
});
