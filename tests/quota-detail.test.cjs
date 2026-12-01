const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const Q = require(path.join(__dirname, "..", "quota-client.cjs"));

/* 套餐额度消耗明细（specs/quota-usage-details.md）：TIME_LIMIT 精确选择、官方 MCP 日额度信封、
   服务端历史、退避 / 冻结 / 代际隔离、观测快照。凭据夹具与 quota-client.test.cjs 同源（enc:v1）。 */

const ENV = { ZCODE_CREDENTIAL_SECRET: "test-secret" };
const KEY = Q.deriveCipherKey(ENV);
function encryptValue(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return "enc:v1:" + iv.toString("base64url") + "." + c.getAuthTag().toString("base64url") + "." + ct.toString("base64url");
}
const b64 = (o) => Buffer.from(JSON.stringify(o), "utf8").toString("base64url");
const MaaS = "h." + b64({ customer_id: "c-9", exp: 4102444800 }) + ".s";     // 业务令牌：带用户声明（快照归属用）
const ZJWT = "zh." + b64({ sub: "z-1", exp: 4102444800 }) + ".s";
const OPAQUE = "opaque-access-token-without-claims";
const CREDS = { "oauth:bigmodel:access_token": encryptValue(MaaS), zcodejwttoken: encryptValue(ZJWT) };
/* readFile 替身收到的是 resolveQuotaPaths 归一化（path.resolve）后的凭据路径：win32 上 /virtual/… 会变成 <盘符>:\virtual\…，
 * 按字面量比较恒不等 → 凭据读成 null → 一个请求都不发。比较前同样归一化（POSIX 上是恒等），见 rules/tests.md §1 ②。 */
const CREDS_PATH = path.resolve("/virtual/credentials.json");

const T0 = Date.parse("2026-11-30T03:06:12Z");            // 本机 11:06（UTC+8）
const MCP_URL = "https://zcode.z.ai/api/v1/mcp/usage";
const QUOTA_BODY = JSON.stringify({ code: 200, success: true, data: { level: "max", limits: [
  { type: "TIME_LIMIT", unit: 5, number: 1, usage: 4000, currentValue: 0, remaining: 4000, percentage: 0, nextResetTime: 1798446510,
    usageDetails: [{ modelCode: "search-prime", usage: 0 }, { modelCode: "web-reader", usage: 0 }, { modelCode: "zread", usage: 0 }] },
  { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 3, nextResetTime: 1796021651 },
] } });
const SUB_OK = JSON.stringify({ code: 200, success: true, data: [{
  productId: "product-7fd668", productName: "GLM Coding Max", version: "V1", status: "VALID", inCurrentPeriod: true,
  valid: "2026-02-28 16:28:31-2027-02-28 10:00:00", nextRenewTime: "2027-02-28", autoRenew: 0 }] });
const MCP_OK = JSON.stringify({ code: 0, msg: "success", data: { server_time: 1796007973, next_refresh_at: 1796054400, level: "max",
  total_usage: { used: 0, limit: 1000, remaining: 1000 } } });
const DAYS = Array.from({ length: 30 }, (_, i) => "2026-" + (i < 1 ? "11" : "11") + "-" + String(i + 1).padStart(2, "0"));
const SEARCH = [15, 0, 1, 0, 0, 2, 0, 0, 1, 1, 5, 8, 1, 0, 0, 13, 4, 0, 1, 0, 3, 1, 0, 11, 1, 3, 0, 0, 0, 0];
const READER = [8, 1, 6, 0, 1, 0, 1, 0, 0, 5, 1, 3, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 2, 2, 0, 4, 0, 0, 0, 0];
const HIST_OK = JSON.stringify({ code: 200, success: true, data: { mcpUsage: { xTime: DAYS, periodTypes: DAYS.map(() => "DAY"), mcpDataList: [
  { toolCode: "search-prime", toolName: "联网搜索 MCP", sortOrder: 1, totalCredits: 0, totalUsageCount: 71, creditsUsage: SEARCH.map(() => 0), usageCount: SEARCH },
  { toolCode: "web-reader", toolName: "网页读取 MCP", sortOrder: 2, totalCredits: 0, totalUsageCount: 35, creditsUsage: READER.map(() => 0), usageCount: READER },
] } } });

function deferred() { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { promise: p, resolve, reject }; }
function fakeRes(status, body, headers) {
  return { status, headers: { get: (k) => ((headers || {})[String(k).toLowerCase()]) || null }, text: async () => body };
}
const flush = () => new Promise((r) => setTimeout(r, 8));
const localDay = (ms) => { const d = new Date(ms); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };   // 本机日历日，与 qdDayKey 同形
const kindOf = (url) => url.indexOf("/api/biz/subscription/list") >= 0 ? "sub" : url.indexOf("/quota/limit") >= 0 ? "quota"
  : url === MCP_URL ? "mcp" : url.indexOf("/credit-usage/usage-detail") >= 0 ? "hist" : "other";

function capsEpochLater(client) { return client.detailRequest({ action: "quota-detail-caps" }).then((r) => r.epoch); }
function makeEnv(opts = {}) {
  const clock = { t: T0 }, calls = [], credsRef = { value: opts.creds === undefined ? CREDS : opts.creds };
  const prefRef = { value: Object.assign({ tool: true, mcp: true, local: true, compare: true, snapshot: false, retentionDays: 90 }, opts.prefs) };
  const quotaRef = { on: opts.quotaEnabled !== false };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-qd-"));
  const routes = Object.assign({ sub: SUB_OK, quota: QUOTA_BODY, mcp: MCP_OK, hist: HIST_OK }, opts.routes);
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV, opts.env || {}), now: () => clock.t, credsPath: "/virtual/credentials.json", runtimeDir: dir,
    quotaEnabled: () => quotaRef.on,
    quotaDetailPrefs: () => prefRef.value,
    readFile: (p) => { if (p === CREDS_PATH && credsRef.value) return credsRef.value; throw new Error("ENOENT"); },
    fetchImpl: (url, init) => {
      const rec = { url: String(url), headers: init.headers, redirect: init.redirect, kind: kindOf(String(url)), signal: init.signal };
      const h = routes[rec.kind];
      if (typeof h === "function") {
        try { const out = h(rec); if (out && typeof out.then !== "function") { calls.push(Object.assign(rec, { held: false })); return Promise.resolve(out); } calls.push(Object.assign(rec, { held: false })); return Promise.resolve(out); }
        catch (e) { return Promise.reject(e); }
      }
      const d = deferred(); rec.d = d; calls.push(Object.assign(rec, { held: true }));
      return d.promise;
    },
  });
  const answer = async (predicate, body, status, headers) => {
    const rec = calls.filter((c) => c.held && !c.done && predicate(c))[0];
    assert.ok(rec, "no pending request for " + predicate);
    rec.done = true; rec.d.resolve(fakeRes(status || 200, body));
    await flush(); await flush();
    return rec;
  };
  return { client, clock, calls, credsRef, prefRef, quotaRef, dir, answer };
}
const noSecret = (text) => {
  for (const secret of [MaaS, ZJWT, "c-9\",", "\"z-1", "customer_id"]) assert.equal(String(text).indexOf(secret) < 0, true, "泄露: " + secret.slice(0, 12));
};

/* ---------- 纯函数 ---------- */
test("normalizeQuotaBody keeps TIME_LIMIT entries as toolLimits; shape untouched when none (D01)", () => {
  const v = Q.normalizeQuotaBody(JSON.parse(QUOTA_BODY));
  assert.equal(v.toolLimits.length, 1);
  assert.deepEqual([v.toolLimits[0].unit, v.toolLimits[0].number, v.toolLimits[0].usage, v.toolLimits[0].currentValue], [5, 1, 4000, 0]);
  assert.deepEqual(v.toolLimits[0].details.map((d) => d.modelCode), ["search-prime", "web-reader", "zread"]);
  assert.equal(Object.prototype.hasOwnProperty.call(Q.normalizeQuotaBody({ data: { limits: [{ type: "TOKENS_LIMIT", unit: 3, percentage: 50 }] } }), "toolLimits"), false);
});

test("qdSelectToolLimit: exact unit 5 / number 1 only; other TIME_LIMIT never substitutes (D01)", () => {
  const weeklyTool = { type: "TIME_LIMIT", unit: 6, number: 1, usage: 999, currentValue: 1 };
  assert.equal(Q.qdSelectToolLimit([weeklyTool]).limit, null);
  assert.equal(Q.qdSelectToolLimit([weeklyTool]).others, 1);
  const hit = Q.qdSelectToolLimit([weeklyTool, { type: "TIME_LIMIT", unit: 5, number: 1, usage: 10 }, { type: "TIME_LIMIT", unit: 5, number: 1, usage: 20 }]);
  assert.equal(hit.limit.usage, 10);
  assert.equal(hit.ambiguous, true);
  assert.equal(Q.qdSelectToolLimit([{ type: "TIME_LIMIT", unit: 5, usage: 10 }]).limit, null, "缺 number 不命中");
});

test("qdToolSummary: 0/4000, complement only under confirmed invariant, over-quota keeps real numbers, reset s→ms (D01)", () => {
  const zero = Q.qdToolSummary(JSON.parse(QUOTA_BODY).data.limits[0]);
  assert.deepEqual([zero.used, zero.limit, zero.remaining, zero.usedPct, zero.over], [0, 4000, 4000, 0, false]);
  assert.equal(zero.resetAtMs, 1798446510000);
  assert.equal(zero.period, "month");
  const used = Q.qdToolSummary({ unit: 5, number: 1, usage: 4000, currentValue: 48, remaining: 3952, percentage: 1 });
  assert.deepEqual([used.used, used.limit, used.remaining, used.usedPct], [48, 4000, 3952, 1]);
  const noRem = Q.qdToolSummary({ unit: 5, number: 1, usage: 4000, currentValue: 48 });
  assert.deepEqual([noRem.limit, noRem.remaining], [null, null], "remaining 缺失且已用非 0：不变量未确认，不补数");
  const over = Q.qdToolSummary({ unit: 5, number: 1, usage: 100, currentValue: 120, remaining: -20, percentage: 120 });
  assert.deepEqual([over.used, over.limit, over.remaining, over.usedPct, over.over], [120, 100, -20, 120, true]);
  for (const bad of [NaN, Infinity, -1, "4000"]) {
    const s = Q.qdToolSummary({ unit: 5, number: 1, usage: bad, currentValue: 0 });
    assert.equal(s.limit, null, "非有限 / 负数 / 字符串总量 → null，不是 0");
  }
  const noRem2 = Q.qdToolSummary({ unit: 5, number: 1, usage: 1000, currentValue: 300 });
  assert.deepEqual([noRem2.limit, noRem2.remaining], [null, null], "缺 remaining 时无法确认 usage 是总量：不凭字段名当总量、不补数");
  const zeroNoRem = Q.qdToolSummary({ unit: 5, number: 1, usage: 1000, currentValue: 0 });
  assert.deepEqual([zeroNoRem.limit, zeroNoRem.remaining], [1000, 1000], "未用时 remaining === usage 可确认");
});

test("normalizeMcpUsageBody: success, 0/1000, no_quota, missing total_usage, business failure, auth, invalid numbers, s→ms (D01/D02)", () => {
  const ok = Q.normalizeMcpUsageBody(JSON.parse(MCP_OK));
  assert.deepEqual([ok.used, ok.limit, ok.remaining, ok.usedPct, ok.noQuota, ok.inconsistent], [0, 1000, 1000, 0, false, false]);
  assert.equal(ok.resetAtMs, 1796054400000);
  assert.equal(ok.serverTimeMs, 1796007973000);
  assert.equal(ok.period, "day");
  const half = Q.normalizeMcpUsageBody({ code: 0, data: { server_time: 1, next_refresh_at: 2, total_usage: { used: 250, limit: 1000, remaining: 750 } } });
  assert.equal(half.usedPct, 25, "percentage 是已用占比");
  assert.equal(Q.normalizeMcpUsageBody({ code: 0, data: { total_usage: { used: 0, limit: 0, remaining: 0 } } }).noQuota, true);
  assert.throws(() => Q.normalizeMcpUsageBody({ code: 0, data: { server_time: 1796000400 } }), (e) => e.code === "parse_error");
  assert.throws(() => Q.normalizeMcpUsageBody({ code: 1000, data: null }), (e) => e.code === "network_error");
  assert.throws(() => Q.normalizeMcpUsageBody({ code: 401, data: null }), (e) => e.code === "auth_failed");
  assert.throws(() => Q.normalizeMcpUsageBody({ code: 0, success: false }), (e) => e.code === "network_error");
  assert.throws(() => Q.normalizeMcpUsageBody({ code: 0, data: { total_usage: { used: "0", limit: 1000, remaining: 1000 } } }), (e) => e.code === "parse_error");
  assert.throws(() => Q.normalizeMcpUsageBody(null), (e) => e.code === "parse_error");
  assert.throws(() => Q.normalizeMcpUsageBody({ code: 0, data: { total_usage: { used: NaN, limit: 1000, remaining: 1000 } } }), (e) => e.code === "parse_error");
  assert.equal(Q.normalizeMcpUsageBody({ code: 200, data: { total_usage: { used: 1, limit: 10, remaining: 9 } } }).used, 1, "code 200 也算成功");
});

test("normalizeCreditUsageDetail: rows keep null gaps, counts and credits are separate, no_plan / auth envelopes (D04)", () => {
  const n = Q.normalizeCreditUsageDetail(JSON.parse(HIST_OK));
  assert.equal(n.xTime.length, 30);
  assert.deepEqual(n.rows.map((r) => r.toolCode), ["search-prime", "web-reader"]);
  const gappy = Q.normalizeCreditUsageDetail({ data: { mcpUsage: { xTime: ["2026-11-01", "2026-11-02", "2026-11-03"], mcpDataList: [
    { toolCode: "search-prime", usageCount: [15, null, 1], creditsUsage: [0, 0, 0] }] } } });
  assert.deepEqual(gappy.rows[0].usageCount, [15, null, 1], "缺失保留 null，不补 0");
  const short = Q.normalizeCreditUsageDetail({ data: { mcpUsage: { xTime: ["a", "b", "c"], mcpDataList: [{ toolCode: "x", usageCount: [1] }] } } });
  assert.deepEqual(short.rows[0].usageCount, [1], "长度不齐不伪造");
  assert.deepEqual(Q.normalizeCreditUsageDetail({ success: false, msg: "当前用户不存在coding plan" }), { noPlan: true });
  assert.throws(() => Q.normalizeCreditUsageDetail({ code: 403 }), (e) => e.code === "auth_failed");
  assert.throws(() => Q.normalizeCreditUsageDetail({ code: 200, data: {} }), (e) => e.code === "parse_error");
});

/* ---------- 控制器：经 client ---------- */
test("toolDetail rides the same quota/limit response as the chip; steady ticks add no MCP request (D13/U03)", async () => {
  const env = makeEnv();
  const { client, calls } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  client.tick();
  assert.deepEqual(calls.map((c) => c.kind).sort(), ["quota", "sub"]);
  await env.answer((c) => c.kind === "quota", QUOTA_BODY);
  await env.answer((c) => c.kind === "sub", SUB_OK);
  const v = client.view();
  assert.equal(v.toolDetail.status, "ready");
  assert.deepEqual([v.toolDetail.summary.used, v.toolDetail.summary.limit, v.toolDetail.summary.remaining], [0, 4000, 4000]);
  assert.equal(v.toolDetail.fetchedAt, v.fetchedAt, "与 chip 同一次响应");
  assert.equal(v.toolDetail.plan.productName, "GLM Coding Max");
  assert.equal(v.mcpUsage.status, "idle", "未打开详情前不发 MCP 日额度请求");
  client.tick();
  assert.equal(calls.filter((c) => c.kind === "mcp").length, 0, "常规 tick 不新增请求");
  client.dispose();
});

test("MCP usage: host-shaped headers, TTL reuse, force bypasses only TTL, 429 retry-after honoured, no secret leaks (D01/D02/D03)", async () => {
  let mcpStatus = 200, mcpBody = MCP_OK, mcpHeaders = null;
  const env = makeEnv({ routes: { mcp: () => fakeRes(mcpStatus, mcpBody, mcpHeaders) } });
  const { client, clock, calls } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  const r1 = await client.detailRequest({ action: "quota-detail-summary", kind: "mcp" });
  const req = calls.filter((c) => c.kind === "mcp")[0];
  assert.equal(req.url, MCP_URL);
  assert.equal(req.redirect, "manual");
  assert.equal(req.headers.authorization, "Bearer " + ZJWT);
  assert.equal(req.headers["X-Bigmodel-Authorization"], "Bearer " + MaaS);
  assert.equal(req.headers["Bigmodel-Target-Type"], "PERSONAL");
  assert.equal(Object.keys(req.headers).some((k) => /organization|project/i.test(k)), false, "个人不带团队头");
  assert.equal(r1.ok, true);
  assert.equal(r1.status, "ready");
  assert.deepEqual([r1.summary.used, r1.summary.limit, r1.summary.remaining], [0, 1000, 1000]);
  assert.equal(r1.summary.resetAtMs, 1796054400000);
  noSecret(JSON.stringify(r1));
  noSecret(JSON.stringify(client.view()));
  await client.detailRequest({ action: "quota-detail-mcp-usage" });
  assert.equal(calls.filter((c) => c.kind === "mcp").length, 1, "TTL 内复用，不发请求");
  clock.t += Q.TTL_MS + 1000;
  await client.detailRequest({ action: "quota-detail-mcp-usage" });
  assert.equal(calls.filter((c) => c.kind === "mcp").length, 2, "TTL 过期后重取");
  mcpStatus = 429; mcpHeaders = { "retry-after": "120" };
  clock.t += Q.TTL_MS + 1000;
  const r429 = await client.detailRequest({ action: "quota-detail-mcp-usage", force: true });
  assert.equal(calls.filter((c) => c.kind === "mcp").length, 3);
  assert.equal(r429.mcpUsage.status, "stale", "失败保留最近成功值并标过期");
  assert.equal(r429.mcpUsage.summary.limit, 1000);
  noSecret(JSON.stringify(r429));
  clock.t += 30 * 1000;
  await client.detailRequest({ action: "quota-detail-mcp-usage", force: true });
  assert.equal(calls.filter((c) => c.kind === "mcp").length, 3, "retry-after 内显式刷新也不发请求");
  clock.t += 91 * 1000;
  mcpStatus = 200; mcpHeaders = null;
  const back = await client.detailRequest({ action: "quota-detail-mcp-usage", force: true });
  assert.equal(calls.filter((c) => c.kind === "mcp").length, 4);
  assert.equal(back.mcpUsage.status, "ready");
  client.dispose();
});

test("MCP usage: 401 freezes until credentials change; parse_error is fail-closed; HTTP 200 business failure degrades (D02)", async () => {
  let mcpStatus = 401, mcpBody = "", mcpHeaders = null;
  const env = makeEnv({ routes: { mcp: () => fakeRes(mcpStatus, mcpBody, mcpHeaders) } });
  const { client, clock, calls } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  const a = await client.detailRequest({ action: "quota-detail-summary", kind: "mcp" });
  assert.equal(a.status, "auth_failed");
  assert.equal(a.summary, null, "鉴权失败不显示 0%");
  clock.t += Q.TTL_MS * 10;
  await client.detailRequest({ action: "quota-detail-summary", kind: "mcp", force: true });
  assert.equal(calls.filter((c) => c.kind === "mcp").length, 1, "冻结：显式刷新不越过");
  client.credentialsChanged();
  mcpStatus = 200; mcpBody = MCP_OK;
  const b = await client.detailRequest({ action: "quota-detail-summary", kind: "mcp", force: true });
  assert.equal(b.status, "ready");
  assert.equal(calls.filter((c) => c.kind === "mcp").length, 2, "凭据变更后解冻");
  clock.t += Q.TTL_MS + 1000;
  mcpBody = JSON.stringify({ code: 0, data: { server_time: 1796007973 } });   // 缺 total_usage
  const c = await client.detailRequest({ action: "quota-detail-summary", kind: "mcp", force: true });
  assert.equal(c.status, "error");
  assert.equal(c.summary, null, "结构不符 fail-closed：不留旧值");
  assert.equal(c.reason, "parse_error");
  mcpBody = JSON.stringify({ code: 1000, data: null });                        // HTTP 200 业务失败
  clock.t += 31 * 60 * 1000;
  const d = await client.detailRequest({ action: "quota-detail-summary", kind: "mcp", force: true });
  assert.equal(d.status, "error");
  assert.equal(d.summary, null);
  assert.equal(d.reason, "network_error");
  client.dispose();
});

test("D03: account / credential switch bumps epoch and drops the late result of the old account", async () => {
  const env = makeEnv();
  const { client, calls, credsRef } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  const other = { "oauth:bigmodel:access_token": encryptValue("h." + b64({ customer_id: "c-OTHER" }) + ".s"), zcodejwttoken: encryptValue(ZJWT) };
  const p = client.detailRequest({ action: "quota-detail-summary", kind: "mcp" });
  const before = client.view();
  assert.equal(before.mcpUsage.pending, true);
  credsRef.value = other;                      // 期间换了账号
  client.credentialsChanged();
  const old = calls.filter((c) => c.kind === "mcp" && c.held)[0];
  old.d.resolve(fakeRes(200, JSON.stringify({ code: 0, data: { total_usage: { used: 777, limit: 1000, remaining: 223 } } })));
  const late = await p;
  assert.equal(late.summary, null, "旧账号的迟到结果不得进入当前视图");
  const capsEp = await capsEpochLater(client);
  assert.ok(late.epoch < capsEp, "回包带请求发起时的旧代际，当前代际已递增");
  assert.equal(client.view().mcpUsage.summary, null, "当前视图里没有旧账号的值");
  const caps = await client.detailRequest({ action: "quota-detail-caps" });
  assert.equal(caps.ok, true);
  assert.equal(caps.caps.snapshot, false, "快照记录缺省关");
  assert.equal(caps.caps.locate, false);
  client.dispose();
});

test("quota_enabled=false: no request, server views disabled; entry prefs off → disabled without request (U09/D13)", async () => {
  const env = makeEnv({ quotaEnabled: false });
  const { client, calls } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  const a = await client.detailRequest({ action: "quota-detail-summary", kind: "mcp" });
  assert.equal(a.status, "disabled");
  assert.equal(client.view().toolDetail, undefined, "额度总开关关闭：快照不带账号额度摘要（旧链字段原样）");
  assert.equal(calls.length, 0, "额度总开关关闭时不联网");
  const caps = await client.detailRequest({ action: "quota-detail-caps" });
  assert.equal(caps.caps.quotaEnabled, false);
  client.dispose();
  const env2 = makeEnv({ prefs: { mcp: false, tool: false } });
  const a2 = await env2.client.detailRequest({ action: "quota-detail-summary", kind: "mcp" });
  assert.equal(a2.status, "disabled");
  const h = await env2.client.detailRequest({ action: "quota-detail-history", range: "30d" });
  assert.equal(h.status, "disabled");
  assert.equal(env2.calls.length, 0);
  const bad = await env2.client.detailRequest({ action: "quota-detail-summary", kind: "wallet" });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "bad_kind");
  env2.client.dispose();
});

test("history: exact endpoint, personal headers, series with gaps, cache per range/day, backoff and auth freeze (D04/D05)", async () => {
  let histStatus = 200, histBody = HIST_OK, histHeaders = null;
  const env = makeEnv({ routes: { hist: () => fakeRes(histStatus, histBody, histHeaders) } });
  const { client, clock, calls } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  const r = await client.detailRequest({ action: "quota-detail-history", range: "30d" });
  const req = calls.filter((c) => c.kind === "hist")[0];
  assert.equal(req.url, "https://bigmodel.cn/api/monitor/credit-usage/usage-detail?type=1&startTime=2026-11-01%2000%3A00%3A00&endTime=2026-11-30%2023%3A59%3A59&usageType=MCP");
  assert.equal(req.headers.authorization, MaaS, "bigmodel 裸头");
  assert.equal(req.redirect, "manual");
  assert.equal(r.status, "ready");
  assert.equal(r.granularity, "day");
  assert.equal(r.coverage.fromMs, Date.parse("2026-10-31T16:00:00Z"), "本机自然日 11-01 零点");
  assert.equal(r.coverage.toMsExclusive, Date.parse("2026-11-30T16:00:00Z"));
  const search = r.series.find((s) => s.id === "search-prime");
  assert.equal(search.values.reduce((a, b) => a + b, 0), 71);
  assert.equal(search.values.filter((v) => v === 0).length, 14, "服务端明确给的 0 是 0");
  assert.deepEqual([search.zh, search.en], ["联网搜索", "Web search"]);
  assert.equal(r.xStartMs[0], Date.parse("2026-10-31T16:00:00Z"));
  await client.detailRequest({ action: "quota-detail-history", range: "30d" });
  assert.equal(calls.filter((c) => c.kind === "hist").length, 1, "10 分钟缓存");
  const today = await client.detailRequest({ action: "quota-detail-history", range: "today" });
  assert.equal(calls.filter((c) => c.kind === "hist").length, 2);
  assert.equal(today.granularity, "hour");
  assert.ok(calls.filter((c) => c.kind === "hist")[1].url.indexOf("startTime=2026-11-30%2000%3A00%3A00") > 0);
  const bad = await client.detailRequest({ action: "quota-detail-history", range: "90d" });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "bad_range", "超出 30 天上限的范围直接拒绝");
  histStatus = 429; histHeaders = { "retry-after": "60" }; clock.t += 11 * 60 * 1000;
  const s = await client.detailRequest({ action: "quota-detail-history", range: "30d", force: true });
  assert.equal(s.status, "stale", "失败保留最近成功值并标过期");
  histStatus = 401; histHeaders = null; clock.t += 11 * 60 * 1000;
  const f = await client.detailRequest({ action: "quota-detail-history", range: "30d", force: true });
  assert.equal(f.status, "auth_failed");
  assert.equal(f.series.length, 0, "鉴权失败不留旧序列");
  client.dispose();
});

test("snapshots: off by default (no file), records last observation per period, anomaly, isolation, clear, retention (D12/D13)", async () => {
  const off = makeEnv({ routes: { mcp: () => fakeRes(200, MCP_OK) } });
  off.client.noteProvider("account:bigmodel-individual-coding-plan");
  await off.client.detailRequest({ action: "quota-detail-summary", kind: "mcp" });
  assert.equal(fs.readdirSync(off.dir).length, 0, "快照记录缺省关：不落任何文件");
  off.client.dispose();

  let used = 0, limit = 1000, refresh = 1796054400;
  const env = makeEnv({ prefs: { snapshot: true }, routes: { mcp: () => fakeRes(200, JSON.stringify({ code: 0, data: { server_time: 1796007973, next_refresh_at: refresh, level: "max", total_usage: { used, limit, remaining: limit - used } } })) } });
  const { client, clock, credsRef } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  const snapFile = path.join(env.dir, "quota-mcp-snapshots.json");
  const req = async () => client.detailRequest({ action: "quota-detail-summary", kind: "mcp", force: true });
  const list = async () => (await client.detailRequest({ action: "quota-detail-snapshots", op: "list" })).days;
  await req();
  let days = await list();
  assert.equal(days.length, 1);
  assert.deepEqual([days[0].used, days[0].limit, days[0].samples, days[0].periodKey], [0, 1000, 1, localDay(refresh * 1000 - 1)]);   // 周期终点前 1ms 所在日
  clock.t += 60 * 1000; used = 5; await req();
  clock.t += 60 * 1000; used = 9; await req();
  clock.t += 60 * 1000; used = 9; await req();
  days = await list();
  assert.equal(days.length, 1, "同周期只有一条");
  assert.equal(days[0].used, 9, "取最后观测值 9，不是累计 23");
  assert.equal(days[0].samples, 4);
  clock.t += 60 * 1000; used = 4; await req();
  days = await list();
  assert.equal(days[0].used, 4);
  assert.equal(days[0].anomaly, true, "周期内下降标异常，不取最大值");
  clock.t += 24 * 3600 * 1000; refresh = 1796140800; used = 0; await req();
  days = await list();
  assert.equal(days.length, 2, "跨 reset 分段");
  const raw = fs.readFileSync(snapFile, "utf8");
  assert.equal(raw.indexOf(MaaS) < 0 && raw.indexOf(ZJWT) < 0 && raw.indexOf("customer_id") < 0, true, "落盘不含令牌与声明原文");
  assert.equal(JSON.parse(raw).v, 1);
  const exp = await client.detailRequest({ action: "quota-detail-snapshots", op: "export" });
  assert.equal(JSON.parse(exp.text).days.length, 2);
  /* 账号隔离：换成另一个账号后列表为空，清理也只动当前账号 */
  credsRef.value = { "oauth:bigmodel:access_token": encryptValue("h." + b64({ customer_id: "c-OTHER" }) + ".s"), zcodejwttoken: encryptValue(ZJWT) };
  client.credentialsChanged();
  assert.equal((await list()).length, 0, "另一账号看不到本账号的观测");
  const cleared = await client.detailRequest({ action: "quota-detail-snapshots", op: "clear" });
  assert.equal(cleared.removed, 0);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(snapFile, "utf8")).days).length, 2, "别的账号的快照不被误删");
  credsRef.value = CREDS; client.credentialsChanged();
  clock.t += 91 * 24 * 3600 * 1000;
  await req();
  days = await list();
  assert.ok(days.every((d) => clock.t - d.fetchedAtMs <= 90 * 24 * 3600 * 1000), "保留期外被清理");
  const before = Object.keys(JSON.parse(fs.readFileSync(snapFile, "utf8")).days).length;
  const done = await client.detailRequest({ action: "quota-detail-snapshots", op: "clear" });
  assert.equal(done.removed, before, "清理只移除当前账号的条目");
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(snapFile, "utf8")).days).length, 0);
  client.dispose();
  /* 令牌没有用户声明（不透明令牌）→ 无法稳定区分账号：只在内存，不落盘 */
  const opaque = makeEnv({ prefs: { snapshot: true }, routes: { mcp: () => fakeRes(200, MCP_OK) }, creds: { "oauth:bigmodel:access_token": encryptValue(OPAQUE), zcodejwttoken: encryptValue(ZJWT) } });
  opaque.client.noteProvider("account:bigmodel-individual-coding-plan");
  const o = await opaque.client.detailRequest({ action: "quota-detail-summary", kind: "mcp" });
  assert.equal(o.status, "ready");
  const l = await opaque.client.detailRequest({ action: "quota-detail-snapshots", op: "list" });
  assert.equal(l.persistent, false);
  assert.equal(l.days.length, 0);
  opaque.client.dispose();
});

test("snapshots: a failed rename removes its own temp file (Windows: target briefly held open by AV / indexer must not leave one .tmp.<pid>.<ms> per refresh)", async (t) => {
  const env = makeEnv({ prefs: { snapshot: true }, routes: { mcp: () => fakeRes(200, JSON.stringify({ code: 0, data: { server_time: 1796007973, next_refresh_at: 1796054400, level: "max", total_usage: { used: 3, limit: 1000, remaining: 997 } } })) } });
  const { client, clock } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  const snapFile = path.join(env.dir, "quota-mcp-snapshots.json");
  const leftovers = () => fs.readdirSync(env.dir).filter((n) => n.indexOf(".tmp.") >= 0);
  const req = async () => client.detailRequest({ action: "quota-detail-summary", kind: "mcp", force: true });
  const realRename = fs.renameSync;
  let held = true;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (held && String(to) === snapFile) throw Object.assign(new Error("EBUSY: resource temporarily unavailable"), { code: "EBUSY" });
    return realRename(from, to);
  });
  for (let i = 0; i < 3; i++) { clock.t += 60 * 1000; await req(); }   // 每次换名失败都换一个时间戳写新的临时文件
  assert.equal(fs.existsSync(snapFile), false, "目标没被换上");
  assert.deepEqual(leftovers(), [], "换名失败的临时文件全部清掉，不随刷新累积");
  held = false;
  clock.t += 60 * 1000; await req();
  assert.equal(fs.existsSync(snapFile), true, "占用解除后下一次刷新正常落盘");
  assert.deepEqual(leftovers(), []);
  const days = (await client.detailRequest({ action: "quota-detail-snapshots", op: "list" })).days;
  assert.equal(days.length, 1);
  client.dispose();
});

test("detailEpoch: same generation as the caps reply and bumps on account switch (cold bridge stamps local replies with it)", async () => {
  const env = makeEnv();
  const { client, credsRef } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  const caps = await client.detailRequest({ action: "quota-detail-caps" });
  assert.equal(typeof client.detailEpoch(), "number");
  assert.equal(client.detailEpoch(), caps.epoch, "本机查询回包盖的代际 = 服务端回包的代际");
  const before = client.detailEpoch();
  credsRef.value = { "oauth:bigmodel:access_token": encryptValue("h." + b64({ customer_id: "c-OTHER" }) + ".s"), zcodejwttoken: encryptValue(ZJWT) };
  client.credentialsChanged();
  assert.ok(client.detailEpoch() > before, "账号切换后代际递增：旧代际的本机回包被渲染端丢弃");
  client.dispose();
});

test("refresh() piggybacks one MCP usage fetch; apiKey / env credentials are unsupported for MCP (no MaaS token)", async () => {
  const env = makeEnv();
  env.client.noteProvider("account:bigmodel-individual-coding-plan");
  env.client.refresh();
  assert.equal(env.calls.filter((c) => c.kind === "mcp").length, 1, "chip 立即刷新顺带取一次官方 MCP 日额度");
  await env.answer((c) => c.kind === "mcp", MCP_OK);
  env.client.dispose();
  const keyed = makeEnv({ env: {}, creds: null });
  keyed.client.noteProvider("account:bigmodel-individual-coding-plan");
  const r = await keyed.client.detailRequest({ action: "quota-detail-summary", kind: "mcp" });
  assert.equal(r.status, "unavailable");
  assert.equal(keyed.calls.filter((c) => c.kind === "mcp").length, 0, "无凭据不发请求");
  keyed.client.dispose();
});

/* 跨端契约（独立审查第二轮 MAJOR）：生产端 snapshotsList 的输出直接喂渲染端 heatDays。
   此前生产端发 String(resetAtMs)，渲染端只认日期串——两侧单测各自绿，拼起来整月「无观测」。
   也不能只让渲染端把数字串当时间戳：resetAtMs 是周期终点（次日零点），会把今天的用量画到明天。 */
test("跨端契约：snapshots 的 periodKey 是观测所在日的本地日历日（不是重置日），直接进渲染端 heatDays 出今天的格子", async () => {
  const vm = require("node:vm");
  const { readOverlayPart } = require("./helpers/overlay-extract.cjs");
  const cctx = {};
  vm.runInNewContext(readOverlayPart("05-quota-detail-core.js"), cctx, { filename: "05-quota-detail-core.js" });
  const Core = cctx.ZuQuotaDetailCore;
  assert.equal(typeof Core.heatDays, "function", "渲染端核心分片应导出 heatDays");
  const base = new Date(2026, 10, 30, 13, 45, 0, 0);                 // 本机 2026-11-30 13:45
  const tomorrow = new Date(2026, 11, 1, 0, 0, 0, 0).getTime();     // next_refresh_at：次日零点（与线上同形）
  const env = makeEnv({ prefs: { snapshot: true }, routes: { mcp: () => fakeRes(200, JSON.stringify({ code: 0, data: { server_time: Math.floor(base.getTime() / 1000), next_refresh_at: Math.floor(tomorrow / 1000), level: "max", total_usage: { used: 7, limit: 1000, remaining: 993 } } })) } });
  env.clock.t = base.getTime();
  env.client.noteProvider("account:bigmodel-individual-coding-plan");
  assert.equal((await env.client.detailRequest({ action: "quota-detail-summary", kind: "mcp", force: true })).status, "ready");
  const days = (await env.client.detailRequest({ action: "quota-detail-snapshots", op: "list" })).days;
  env.client.dispose();
  assert.equal(days.length, 1, "落一条观测");
  assert.equal(days[0].resetAtMs, tomorrow, "行里保留周期终点");
  assert.equal(days[0].periodKey, localDay(base.getTime()), "periodKey = 观测所在日的本地日历日");
  assert.notEqual(days[0].periodKey, localDay(tomorrow), "不是重置日（明天）");
  const heat = Core.heatDays(days, base.getTime());
  assert.equal(heat.length, 1, "渲染端认下这一条");
  assert.equal(heat[0].key, localDay(base.getTime()), "落在今天的格子");
  assert.equal(heat[0].used, 7);
  assert.equal(heat[0].state, "value");
});

/* 自定义日期范围（D05）：渲染端给的边界不可信，主进程按本机自然日重新对齐、夹到 30 天、按起止日分缓存桶。 */
test("history custom: 起止日进请求、按自然日重新对齐、1 天按小时、超 30 天夹到最近 30 天并回 clamped、非法回 bad_range 不发请求、缓存按起止日分桶", async () => {
  const env = makeEnv({ routes: { hist: () => fakeRes(200, HIST_OK) } });
  const { client, calls } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  const d = (y, m, dd, h = 0) => new Date(y, m, dd, h, 0, 0, 0).getTime();
  const histCalls = () => calls.filter((c) => c.kind === "hist");
  const one = await client.detailRequest({ action: "quota-detail-history", range: "custom", fromMs: d(2026, 10, 20, 9), toMs: d(2026, 10, 21) });
  assert.deepEqual([one.ok, one.range, one.clamped, one.granularity, one.status], [true, "custom", false, "hour", "ready"]);
  assert.equal(histCalls()[0].url, "https://bigmodel.cn/api/monitor/credit-usage/usage-detail?type=1&startTime=2026-11-20%2000%3A00%3A00&endTime=2026-11-20%2023%3A59%3A59&usageType=MCP");
  assert.deepEqual([one.coverage.fromMs, one.coverage.toMsExclusive], [d(2026, 10, 20), d(2026, 10, 21)], "非日界输入对齐到零点，末日计入");
  const tilt = await client.detailRequest({ action: "quota-detail-history", range: "custom", fromMs: d(2026, 10, 20, 9), toMs: d(2026, 10, 21, 7) });
  assert.deepEqual([tilt.granularity, tilt.coverage.toMsExclusive, tilt.clamped], ["day", d(2026, 10, 22), false], "排他界落在 21 日 07:00 就把 21 日整天算进去（2 天、按日），不丢数据");
  assert.ok(histCalls()[1].url.indexOf("endTime=2026-11-21%2023%3A59%3A59") > 0, histCalls()[1].url);
  const five = await client.detailRequest({ action: "quota-detail-history", range: "custom", fromMs: d(2026, 10, 28), toMs: d(2026, 11, 3) });
  assert.equal(five.granularity, "day", "跨月 5 天按日");
  assert.ok(histCalls()[2].url.indexOf("startTime=2026-11-28%2000%3A00%3A00") > 0 && histCalls()[2].url.indexOf("endTime=2026-12-02%2023%3A59%3A59") > 0, histCalls()[2].url);
  const long = await client.detailRequest({ action: "quota-detail-history", range: "custom", fromMs: d(2026, 9, 1), toMs: d(2026, 10, 11) });   // 10-01..11-10 共 41 天
  assert.deepEqual([long.clamped, long.coverage.fromMs, long.coverage.toMsExclusive], [true, d(2026, 9, 12), d(2026, 10, 11)], "保留最近 30 天：10-12..11-10");
  assert.ok(histCalls()[3].url.indexOf("startTime=2026-10-12%2000%3A00%3A00") > 0 && histCalls()[3].url.indexOf("endTime=2026-11-10%2023%3A59%3A59") > 0, histCalls()[3].url);
  for (const bad of [{}, { fromMs: d(2026, 10, 1) }, { fromMs: 5, toMs: 5 }, { fromMs: 9, toMs: 4 }, { fromMs: "1", toMs: "2" }, { fromMs: null, toMs: 999 }]) {
    const r = await client.detailRequest(Object.assign({ action: "quota-detail-history", range: "custom" }, bad));
    assert.deepEqual([r.ok, r.reason], [false, "bad_range"], "非法范围：" + JSON.stringify(bad));
  }
  assert.equal(histCalls().length, 4, "非法范围不发请求");
  await client.detailRequest({ action: "quota-detail-history", range: "custom", fromMs: d(2026, 10, 28), toMs: d(2026, 11, 3) });
  assert.equal(histCalls().length, 4, "同窗口 10 分钟内命中缓存");
  await client.detailRequest({ action: "quota-detail-history", range: "custom", fromMs: d(2026, 10, 27), toMs: d(2026, 11, 3) });
  assert.equal(histCalls().length, 5, "起点不同就是另一桶，不借别的窗口的数据");
  const pre = await client.detailRequest({ action: "quota-detail-history", range: "7d" });
  assert.deepEqual([pre.range, pre.clamped], ["7d", undefined], "预设范围不带 clamped");
  client.dispose();
});

/* 缓存时长设置（§8）：5 / 10 / 30 分钟按比例缩放两处 TTL；10 = 现状；只管新鲜度，退避与冻结不受影响。 */
test("cache duration setting scales history and MCP freshness TTLs; backoff and freeze are untouched", async () => {
  let histStatus = 200, histHeaders = null;
  const mk = (cacheMinutes) => makeEnv({ prefs: { cacheMinutes }, routes: { hist: () => fakeRes(histStatus, HIST_OK, histHeaders), mcp: () => fakeRes(200, MCP_OK) } });
  const histN = (e) => e.calls.filter((c) => c.kind === "hist").length;
  const mcpN = (e) => e.calls.filter((c) => c.kind === "mcp").length;
  const d = async (env, kind) => { await env.client.detailRequest({ action: "quota-detail-history", range: "30d" }); if (kind) await env.client.detailRequest({ action: "quota-detail-mcp-usage" }); };
  const MIN = 60 * 1000;
  // 缺省（不传）= 10 分钟：历史 11 分钟后重取
  const def = mk(undefined); def.client.noteProvider("account:bigmodel-individual-coding-plan");
  assert.equal((await def.client.detailRequest({ action: "quota-detail-caps" })).caps.cacheMinutes, 10, "caps 回缺省 10");
  await d(def); def.clock.t += 11 * MIN; await d(def);
  assert.equal(histN(def), 2, "缺省：历史 11 分钟后过期重取");
  // 30 分钟：11 分钟后仍命中；31 分钟后重取
  const long = mk(30); long.client.noteProvider("account:bigmodel-individual-coding-plan");
  assert.equal((await long.client.detailRequest({ action: "quota-detail-caps" })).caps.cacheMinutes, 30);
  await d(long, "mcp"); long.clock.t += 11 * MIN; await d(long, "mcp");
  assert.deepEqual([histN(long), mcpN(long)], [1, 1], "30 分钟：历史与 MCP 日额度 11 分钟后都还复用");
  long.clock.t += 20 * MIN; await d(long, "mcp");
  assert.deepEqual([histN(long), mcpN(long)], [2, 2], "31 分钟后各自重取一次");
  // 5 分钟：历史 6 分钟后就重取（MCP 日额度 2.5 分钟）
  const short = mk(5); short.client.noteProvider("account:bigmodel-individual-coding-plan");
  await d(short, "mcp"); short.clock.t += 6 * MIN; await d(short, "mcp");
  assert.deepEqual([histN(short), mcpN(short)], [2, 2], "5 分钟：更及时");
  // 设置不改变退避：30 分钟 + 429 后，即使缓存早已过期也要等 retry-after
  const bo = mk(30); bo.client.noteProvider("account:bigmodel-individual-coding-plan");
  await d(bo); histStatus = 429; histHeaders = { "retry-after": "60" }; bo.clock.t += 31 * MIN; await d(bo);
  assert.equal(histN(bo), 2, "过期后重取撞上 429");
  histStatus = 200; histHeaders = null; bo.clock.t += 5 * MIN; await d(bo);
  assert.equal(histN(bo), 3, "retry-after 60 秒已过，可以再取");
  const bo2 = mk(30); bo2.client.noteProvider("account:bigmodel-individual-coding-plan");
  await d(bo2); histStatus = 429; histHeaders = { "retry-after": "3600" }; bo2.clock.t += 31 * MIN; await d(bo2);
  histStatus = 200; histHeaders = null; bo2.clock.t += 5 * MIN; await d(bo2);
  assert.equal(histN(bo2), 2, "缓存过期不等于可以越过 retry-after（既有解析器把它夹在 30 秒–10 分钟，这里按 10 分钟等）；5 分钟后仍不发");
  for (const e of [def, long, short, bo, bo2]) e.client.dispose();
});

test("snapshots carry a validation version: rows written now expose vv=1; rows with an unknown version are skipped, not shown as 0", async () => {
  const refresh = 1796054400;
  const env = makeEnv({ prefs: { snapshot: true }, routes: { mcp: () => fakeRes(200, JSON.stringify({ code: 0, data: { server_time: 1796007973, next_refresh_at: refresh, level: "max", total_usage: { used: 4, limit: 1000, remaining: 996 } } })) } });
  env.client.noteProvider("account:bigmodel-individual-coding-plan");
  await env.client.detailRequest({ action: "quota-detail-summary", kind: "mcp", force: true });
  const days0 = (await env.client.detailRequest({ action: "quota-detail-snapshots", op: "list" })).days;
  assert.deepEqual([days0.length, days0[0].vv, days0[0].used], [1, 1, 4], "线上行带校验版本");
  const file = path.join(env.dir, "quota-mcp-snapshots.json");
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  const firstKey = Object.keys(data.days)[0];
  data.days[firstKey].vv = 99;                                   // 模拟未来版本写入的行
  const secondKey = firstKey.replace(/\|.*$/, "|day:2026-11-29");
  data.days[secondKey] = Object.assign({}, data.days[firstKey], { vv: 1, used: 7, resetAtMs: null, fetchedAtMs: data.days[firstKey].fetchedAtMs - 1000 });   // 现版本的另一周期（无终点）
  fs.writeFileSync(file, JSON.stringify(data));
  env.client.dispose();
  const reread = Q.createQuotaClient({ env: Object.assign({}, ENV), now: () => T0, credsPath: "/virtual/credentials.json", runtimeDir: env.dir, quotaEnabled: () => true,
    quotaDetailPrefs: () => ({ snapshot: true, retentionDays: 90 }),
    readFile: (p) => { if (p === CREDS_PATH) return CREDS; throw new Error("ENOENT"); },
    fetchImpl: () => new Promise(() => { }) });                   // 同一运行目录、全新控制器：只读盘，不联网
  reread.noteProvider("account:bigmodel-individual-coding-plan");
  const list = (await reread.detailRequest({ action: "quota-detail-snapshots", op: "list" })).days;
  reread.dispose();
  assert.deepEqual(list.map((d) => [d.periodKey, d.used, d.vv]), [["2026-11-29", 7, 1]], "只列当前版本的行；未知版本跳过，不当成 0；无终点时用 day: 键的日期");
});

/* 今日累计曲线的数据面（§7）：每周期行记日内观测点，升序、有上限、满了删第二个点；线上以 [{t, used}] 暴露；旧行按空数组。 */
test("snapshots keep bounded intra-day observations per period: ordered, capped at 48 keeping the first point, exposed as [{t, used}]", async () => {
  const refresh = 1796054400;
  let used = 0;
  const env = makeEnv({ prefs: { snapshot: true }, routes: { mcp: () => fakeRes(200, JSON.stringify({ code: 0, data: { server_time: 1796007973, next_refresh_at: refresh, level: "max", total_usage: { used, limit: 1000, remaining: 1000 - used } } })) } });
  env.client.noteProvider("account:bigmodel-individual-coding-plan");
  const req = async () => env.client.detailRequest({ action: "quota-detail-summary", kind: "mcp", force: true });
  const list = async () => (await env.client.detailRequest({ action: "quota-detail-snapshots", op: "list" })).days;
  const stamps = [];
  for (const u of [0, 5, 9, 9]) { env.clock.t += 60 * 1000; used = u; await req(); stamps.push(env.clock.t); }
  let days = await list();
  assert.equal(days.length, 1, "同一周期仍只有一行");
  assert.deepEqual(days[0].obs, stamps.map((t, i) => ({ t, used: [0, 5, 9, 9][i] })), "日内四个观测点按时间升序保留（含重复值）");
  assert.equal(days[0].used, 9, "日格仍是最后观测");
  // 上限：再记 60 点 → 48 点；第一个点（周期起点）保留，最后一点是最新观测
  for (let i = 0; i < 60; i++) { env.clock.t += 30 * 1000; used = 10 + i; await req(); }
  days = await list();
  assert.equal(days[0].obs.length, 48, "封顶 48 点");
  assert.equal(days[0].obs[0].t, stamps[0], "周期起点的第一个观测保留");
  assert.equal(days[0].obs[47].used, 69, "最后一点是最新观测");
  assert.ok(days[0].obs.every((p, i) => i === 0 || p.t >= days[0].obs[i - 1].t), "保持升序");
  assert.ok(days[0].obs.every((p, i) => i === 0 || p.used >= days[0].obs[i - 1].used), "累计值单调不降（曲线形状没被抽坏）");
  // 换周期：新行从空 obs 开始
  env.clock.t += 24 * 3600 * 1000;
  const env2 = makeEnv({ prefs: { snapshot: true }, routes: { mcp: () => fakeRes(200, JSON.stringify({ code: 0, data: { server_time: 1796090373, next_refresh_at: refresh + 86400, level: "max", total_usage: { used: 2, limit: 1000, remaining: 998 } } })) }, });
  env2.clock.t = env.clock.t;
  env2.client.noteProvider("account:bigmodel-individual-coding-plan");
  await env2.client.detailRequest({ action: "quota-detail-summary", kind: "mcp", force: true });
  assert.deepEqual((await env2.client.detailRequest({ action: "quota-detail-snapshots", op: "list" })).days.map((d) => [d.used, d.obs.length]), [[2, 1]], "新周期一行一点");
  env.client.dispose(); env2.client.dispose();
  // 旧文件：行里没有 obs（按空数组）、或 obs 里有脏点（读侧过滤）
  const written = JSON.parse(fs.readFileSync(path.join(env.dir, "quota-mcp-snapshots.json"), "utf8"));
  const prefix = Object.keys(written.days)[0].split("|")[0];
  const oldDir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-qd-old-"));
  fs.writeFileSync(path.join(oldDir, "quota-mcp-snapshots.json"), JSON.stringify({ v: 1, days: {
    [prefix + "|day:2026-11-20"]: { used: 3, limit: 1000, fetchedAtMs: T0, samples: 1, vv: 1 },
    [prefix + "|day:2026-11-21"]: { used: 4, limit: 1000, fetchedAtMs: T0 + 1000, samples: 1, vv: 1, obs: [[T0, 1], ["x", 2], [T0 + 5, "9"], [T0 + 10, 4]] } } }));
  const reread = Q.createQuotaClient({ env: Object.assign({}, ENV), now: () => T0 + 3600 * 1000, credsPath: "/virtual/credentials.json", runtimeDir: oldDir, quotaEnabled: () => true,
    quotaDetailPrefs: () => ({ snapshot: true, retentionDays: 90 }),
    readFile: (p) => { if (p === CREDS_PATH) return CREDS; throw new Error("ENOENT"); }, fetchImpl: () => new Promise(() => { }) });
  reread.noteProvider("account:bigmodel-individual-coding-plan");
  const d = (await reread.detailRequest({ action: "quota-detail-snapshots", op: "list" })).days;
  reread.dispose(); fs.rmSync(oldDir, { recursive: true, force: true });
  assert.deepEqual(d.map((x) => [x.periodKey, x.obs]), [["2026-11-20", []], ["2026-11-21", [{ t: T0, used: 1 }, { t: T0 + 10, used: 4 }]]], "旧行没有 obs → 空数组；脏点被过滤");
});

/* ---------- 收口审查补锁（2026-12-01） ---------- */
test("review: qdToolSummary keeps the details already extracted on a normalized limit entry", { timeout: 10000 }, () => {
  const v = Q.normalizeQuotaBody(JSON.parse(QUOTA_BODY));
  const s = Q.qdToolSummary(v.toolLimits[0]);
  assert.deepEqual(s.details.map((d) => d.modelCode), ["search-prime", "web-reader", "zread"], "归一化条目的明细不丢");
  assert.deepEqual(Q.qdToolSummary(JSON.parse(QUOTA_BODY).data.limits[0]).details.map((d) => d.modelCode), ["search-prime", "web-reader", "zread"], "原始条目现算，结果相同");
});

test("review: closing an entry stops its direct requests — summary(tool) and mcp-usage honour the prefs", { timeout: 10000 }, async () => {
  const env = makeEnv({ prefs: { tool: false, mcp: false } });
  const { client, calls } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  const r1 = await client.detailRequest({ action: "quota-detail-summary", kind: "tool" });
  assert.deepEqual([r1.ok, r1.status, r1.reason, r1.summary], [true, "disabled", "entry_disabled", null]);
  const r2 = await client.detailRequest({ action: "quota-detail-mcp-usage" });
  assert.deepEqual([r2.ok, r2.mcpUsage.status, r2.mcpUsage.reason, r2.mcpUsage.summary], [true, "disabled", "entry_disabled", null]);
  assert.equal(calls.filter((c) => c.kind === "mcp").length, 0, "不发 MCP 日额度请求");
  client.dispose();
});

test("review: history with no resolved credential answers not_configured, not internal", { timeout: 10000 }, async () => {
  const env = makeEnv({ creds: null });
  const { client, calls } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  const r = await client.detailRequest({ action: "quota-detail-history", range: "30d" });
  assert.deepEqual([r.ok, r.status, r.reason], [true, "unavailable", "not_configured"]);
  assert.equal(calls.filter((c) => c.kind === "hist").length, 0, "不发历史请求");
  client.dispose();
});

test("review: duplicate toolCode rows in usage-detail are a parse_error — never doubled or misaligned", { timeout: 10000 }, async () => {
  const dup = JSON.stringify({ code: 200, success: true, data: { mcpUsage: { xTime: ["2026-11-29", "2026-11-30"], mcpDataList: [
    { toolCode: "search-prime", usageCount: [3, 4], totalUsageCount: 7 }, { toolCode: "search-prime", usageCount: [5, 6], totalUsageCount: 11 }] } } });
  const env = makeEnv({ routes: { hist: () => fakeRes(200, dup) } });
  const { client, calls } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  const r = await client.detailRequest({ action: "quota-detail-history", range: "30d" });
  assert.equal(calls.filter((c) => c.kind === "hist").length, 1);
  assert.deepEqual([r.ok, r.status, r.reason], [true, "error", "parse_error"]);
  assert.deepEqual(r.series, []);
  client.dispose();
});

test("review: dispose aborts in-flight requests and bumps the epoch so a late reply is dropped", { timeout: 10000 }, async () => {
  const env = makeEnv();                                      // 默认路由：请求被挂起，等测试应答
  const { client, calls } = env;
  client.noteProvider("account:bigmodel-individual-coding-plan");
  const ep0 = client.detailEpoch();
  const pending = client.detailRequest({ action: "quota-detail-mcp-usage" });
  const rec = calls.filter((c) => c.kind === "mcp")[0];
  assert.ok(rec && rec.held, "MCP 请求在途");
  assert.equal(rec.signal.aborted, false);
  client.dispose();
  assert.equal(rec.signal.aborted, true, "dispose 立即中止在途请求，不等超时");
  assert.equal(client.detailEpoch() > ep0, true, "代际递增：旧实例的迟到结果按代际丢弃");
  rec.d.resolve(fakeRes(200, MCP_OK));
  await pending; await flush();
  assert.equal(client.view().mcpUsage.status === "ready", false, "中止后的迟到回包不写入");
});

test("review: noteSettle only acts for the plan source the details attach to — a second settled source adds no MCP request", { timeout: 10000 }, () => {
  const BIG = "bigmodel", ZAI = "zai";                      // 源 id 形态（适配器名[:账号]），不是 provider id
  const states = new Map([
    [BIG, { id: BIG, status: "ok", ctx: {}, cred: { source: "host", token: "plan.tok", fingerprint: "fp-b" } }],
    [ZAI, { id: ZAI, status: "ok", ctx: {}, cred: { source: "host", token: "zai.tok", fingerprint: "fp-z" } }],
  ]);
  const reqs = [];
  const ctl = Q.createQuotaDetailController({
    j: { env: ENV, credsPath: "/virtual/credentials.json", readFile: () => CREDS,
      http: { getJson: (url, headers, c) => { reqs.push({ url: String(url), ctl: c }); return new Promise(() => {}); } } },
    states, now: () => T0, quotaOn: () => true, prefs: () => ({ snapshot: true }), primaryId: () => BIG,
    runtimeDir: () => "", fetchTimeoutMs: 1000, tick: () => 0,
  });
  ctl.noteSettle(states.get(ZAI));
  assert.equal(reqs.length, 0, "不是详情依附的那个源：不触发");
  ctl.noteSettle(states.get(BIG));
  assert.equal(reqs.length, 1, "当前源结算：取一次");
  ctl.dispose();
  assert.equal(reqs[0].ctl.signal.aborted, true, "dispose 中止在途请求");
});
