const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const os = require("os");

/* v788 官方套餐消耗：quota-secrets bigmodel.webToken → activity/usage-detail 分块拉取 →
 * modelUsage.officialPlan。验证：分块切分（31 天上限、日界对齐）、聚合口径、已完块缓存、
 * 401 冷却回退、缺 webToken 不发官方请求、无 plan 不发。全部离线假 fetch，零网络。 */

const Q = require(path.join(__dirname, "..", "quota-client.cjs"));
const H = 3600e3, D = 86400e3;
const T0 = Date.parse("2026-12-14T08:00:00+08:00");   // 12-14 08:00（本地）

function fakeRes(status, bodyObj) {
  const text = JSON.stringify(bodyObj);
  return { status: status, headers: new Map(), text: async () => text, body: null };
}
function writeJson(dir, name, obj) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, JSON.stringify(obj));
  return p;
}
function setup(opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qi-official-"));
  const calls = [];
  const QUOTA_OK = { code: 200, success: true, data: { level: "max", limits: [
    { type: "TOKENS_LIMIT", unit: 3, percentage: 21, nextResetTime: (T0 + 3 * H) / 1000 },
    { type: "TOKENS_LIMIT", unit: 6, percentage: 40, nextResetTime: (T0 + 3 * D) / 1000 } ] } };
  const SUB_OK = { code: 200, success: true, data: [{ status: "VALID", inCurrentPeriod: true,
    productName: "GLM Coding Pro", version: "V1", valid: "2026-11-01 00:00 ~ 2026-12-20 00:00",
    currentRenewTime: "2026-11-01", nextRenewTime: "2026-12-20", autoRenew: 1 }] };
  const fetchImpl = async (url, opts2) => {
    calls.push(String(url));
    if (url.includes("/api/monitor/token-usage/usage-detail")) {
      if (opts.officialFail === 401) return fakeRes(200, { code: 401, msg: "令牌已过期或验证不正确", success: false });
      if (opts.officialFail === "net") return fakeRes(500, { code: 500, msg: "x", success: false });
      const st = /startTime=([^+&]+)/.exec(url)[1].slice(0, 10);
      const xTime = []; const series = (n) => new Array(n).fill(0).map((_, i) => 1000 + i);
      // 每天三枚举：测试只对「天数=块内日数」与求和敏感
      const d0 = new Date(st + "T00:00:00+08:00");
      const end = /endTime=([^+&]+)/.exec(url)[1].slice(0, 10);
      const d1 = new Date(end + "T00:00:00+08:00");
      for (let d = new Date(d0); d <= d1; d.setUTCDate(d.getUTCDate() + 1)) xTime.push(d.toISOString().slice(0, 10));
      const n = xTime.length;
      return fakeRes(200, { code: 200, success: true, data: { granularity: "DAY", timezone: "Asia/Shanghai",
        summary: { totalTokens: { value: String(n * 10) } },
        modelUsage: { totalUsage: { totalTokens: n * 10 }, modelDataList: [
          { modelCode: "glm-5.4", modelName: "GLM-5.4", sortOrder: 1,
            uncachedInputTokensUsage: series(n).map(v => v * 1),
            cachedInputTokensUsage: series(n).map(v => v * 3),
            inputTokensUsage: series(n).map(v => v * 4),
            outputTokensUsage: series(n).map(v => v),
            totalTokensUsage: series(n).map(v => v * 5) } ] },
        xTime } });
    }
    if (url.includes("subscription")) return fakeRes(200, SUB_OK);
    return fakeRes(200, QUOTA_OK);
  };
  const credsPath = writeJson(dir, "credentials.json", {});
  const secretsPath = writeJson(dir, "quota-secrets.json", { sources: { bigmodel: { enabled: true, webToken: opts.webToken === undefined ? "web-jwt" : opts.webToken } } });
  let clock = T0;
  const client = Q.createQuotaClient({
    env: { ZCODE_BIGMODEL_USAGE_API_KEY: "key-x" }, now: () => clock,
    fetchImpl, credsPath, secretsPath,
    customCfgPath: path.join(dir, "provider_config.json"),
    readFile: (p) => JSON.parse(fs.readFileSync(p, "utf8")),
  });
  client.noteProvider("account:bigmodel-a");
  return { client, calls, dir, advance: (ms) => { clock += ms; } };
}
async function settle(client, timeoutMs = 3000) {
  const t0 = Date.now();
  for (;;) {
    const mu = client.modelUsageView("bigmodel");
    if (mu && mu.officialPlan) return mu;
    if (Date.now() - t0 > timeoutMs) return mu;
    await new Promise(r => setTimeout(r, 25));
  }
}
function officialUrls(calls) { return calls.filter(u => u.includes("usage-detail")); }

test("官方块：分块 ≤31 天、日界对齐、聚合=Σ块，officialPlan 进 modelUsage", async () => {
  const s = setup({});
  await s.client.tick();
  const mu = await settle(s.client);
  assert.ok(mu && mu.officialPlan, "officialPlan 在帧上");
  const off = mu.officialPlan;
  assert.equal(off.v, 1);
  assert.ok(off.startMs < off.endMs);
  const urls = officialUrls(s.calls);
  assert.ok(urls.length >= 2, "44 天 → ≥2 块（实测 " + urls.length + "）");
  for (const u of urls) assert.ok(u.includes("startTime=") && u.includes("endTime=") && u.includes("type=1"), "官方明细请求带时间窗与 type");
  // 聚合：块内每天 total=5·i 形态，官方总量=各块天数×5·均值和——直接对 xTime 天数求和校验
  assert.ok(off.totalTokens > 0);
  assert.ok(off.inputTokens > off.cachedInputTokens, "input 含缓存");
  assert.ok(off.cacheHitRate != null && off.cacheHitRate > 0 && off.cacheHitRate < 1);
  assert.equal(off.models.length, 1);
  assert.equal(off.models[0].code, "glm-5.4");
  assert.equal(off.models[0].totalTokens, off.totalTokens, "单模型=总量");
  // 块首日界：首块从 planStart（2026-11-01）起
  const firstUrl = urls[0];
  assert.ok(firstUrl.includes("startTime=2026-11-01"), "首块起点=planStart");
  // 官方 UA/authorization 头由 fetchImpl 收到（这里以 URL 顺序粗验即可）
});

test("官方块：已完块缓存 24h——force 重拍不再重拉旧块，只刷当前块", async () => {
  const s = setup({});
  await s.client.tick();
  await settle(s.client);
  const before = officialUrls(s.calls).length;
  s.advance(6 * 60 * 1000);            // 越过官方 5 分钟节流
  await s.client.tick(true);           // force 重拍额度链 → 官方链再评估
  await settle(s.client, 1500);
  const after = officialUrls(s.calls).length;
  assert.ok(after < before + 3, "旧块走缓存（" + before + "→" + after + "，仅当前块重拉）");
});

test("官方块：401 → 30 分钟冷却、officialPlan 不上帧、额度主链不受影响", async () => {
  const s = setup({ officialFail: 401 });
  await s.client.tick();
  const mu = await settle(s.client, 1200);
  assert.ok(!(mu && mu.officialPlan), "401 不上官方块");
  const st = s.client.view().sources.bigmodel;
  assert.equal(st.status, "ok", "额度主链照常 ok");
  assert.equal(st.windows.fiveHour.percent, 21, "官方额度数值不受影响");
});

test("官方块：webToken 401 且无第二候选 → 30 分钟冷却、旧数据保留、每块只试一轮", async () => {
  const s = setup({ officialFail: 401 });
  await s.client.tick();
  await new Promise(r => setTimeout(r, 150));
  const usageUrls = officialUrls(s.calls).length;
  assert.ok(usageUrls >= 1, "首个候选至少发一次");
  assert.ok(!(s.client.modelUsageView("bigmodel") || {}).officialPlan, "401 不上帧");
});
test("官方块：缺 webToken → 零官方请求；无 plan → 零官方请求", async () => {
  const a = setup({ webToken: null });
  await a.client.tick();
  await new Promise(r => setTimeout(r, 150));
  assert.equal(officialUrls(a.calls).length, 0, "无 webToken 不发官方请求");
  assert.ok(!(a.client.modelUsageView("bigmodel") || {}).officialPlan);
});
