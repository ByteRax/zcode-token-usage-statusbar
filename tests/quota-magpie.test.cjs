const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const Q = require(path.join(__dirname, "..", "quota-client.cjs"));

/* Magpie 网关适配器（ZCode providerId/providerName "magpie"，GET /v1/magpie/quotas）：
 * 夹具取自 2026-12-24 本机真实网关响应（字段原样，key/网关 key 脱敏）。 */
const ENV = { ZCODE_CREDENTIAL_SECRET: "test-secret" };
const T0 = 1700000000000;
const QUOTAS_URL = "http://127.0.0.1:3425/v1/magpie/quotas";

function deferred() {
  let resolve, reject;
  const p = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise: p, resolve, reject };
}
function fakeRes(status, body) {
  return { status, headers: { get: () => null }, text: async () => body };
}
const flush = () => new Promise((r) => setTimeout(r, 5));

function customCfgFile(entries) {
  return { config: { providerConfigRules: { providerRules: entries.map(([id, baseUrl, apiKey, name]) => (
    { providerId: id, providerName: name || id, config: { api: { type: "anthropic-messages", baseUrl }, access: { type: "api-key", apiKey } } }
  )) } } };
}
function magpieClient({ cfgEntries, secrets, env } = {}) {
  const clock = { t: T0 };
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV, env || {}),
    now: () => clock.t,
    credsPath: "/virtual/credentials.json",
    secretsPath: "/virtual/quota-secrets.json",
    readFile: (p) => {
      if (p.endsWith("credentials.json")) throw new Error("ENOENT");
      if (p.endsWith("quota-secrets.json")) return secrets || { sources: {} };
      return customCfgFile(cfgEntries || []);
    },
    customCfgPath: "/virtual/provider_config.json",
    fetchImpl: (url, opts) => {
      const d = deferred();
      calls.push({ url, headers: (opts && opts.headers) || {}, d });
      return d.promise;
    },
  });
  return { client, clock, calls };
}
function reply(calls, url, status, body) {
  const hit = calls.filter((c) => c.url === url).at(-1);   // 多次重查后回最新一发
  assert.ok(hit, "未发出请求：" + url);
  hit.d.resolve(fakeRes(status, JSON.stringify(body)));
}

const R4_ENTRY = {
  provider: "r4coder", name: "R4 Coder", kind: "subscription", plan: "Code Pro +4",
  user: "1824023734@qq.com",
  windows: [{
    name: "30 days", used: 60.85299714285715, remaining: 39.14700285714285,
    resetsAt: "2026-12-28T09:22:15.958Z", amount: 42.597098, limit: 70, unit: "USD",
  }],
  balance: "$2.50", readAt: "2026-12-24T16:56:03.2861264+08:00",
  until: "2026-12-28T09:22:15.958Z", lastServedAt: "2026-12-24T09:05:01.8306339Z",
  last: true, pin: "r4coder/17e32f38b8ce95a5",
};
const CODEX_BALANCE_ENTRY = {
  provider: "codexapis", name: "CodexApis", kind: "balance", windows: [], balance: "$0.08",
  readAt: "2026-12-24T17:00:37.2405282+08:00", lastServedAt: "2026-12-18T05:05:38.6779497Z",
  pin: "codexapis/d330695bd9",
};
const RESPONSE = { data: [R4_ENTRY, CODEX_BALANCE_ENTRY], object: "list" };
const MAGPIE_CFG = [["magpie", "http://127.0.0.1:3425", "gw-key"]];

test("magpie: provider magpie maps r4coder 30-day window from /v1/magpie/quotas", async () => {
  const { client, calls } = magpieClient({ cfgEntries: MAGPIE_CFG });
  client.setProviders(["magpie"], [], { magpie: "r4coder/deepseek-v4.1-flash" });
  client.tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, QUOTAS_URL);
  assert.equal(calls[0].headers.authorization, "Bearer gw-key");
  reply(calls, QUOTAS_URL, 200, RESPONSE);
  await flush();
  const v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.active, "magpie:magpie");
  assert.equal(v.byProvider.magpie, "magpie:magpie");
  assert.equal(v.label, "R4 Coder");
  assert.equal(v.kind, "plan");
  assert.deepEqual(v.plan, { productName: "Code Pro +4", validEnd: "2026-12-28" });
  assert.equal(v.balance, null, "有窗口时不把钱包余额推到顶层（否则余额卡挤掉窗口段）");
  assert.deepEqual(Object.keys(v.windows), ["monthly"]);
  const m = v.windows.monthly;
  assert.equal(m.percent, 60.9);
  assert.equal(m.resetsAt, "2026-12-28T09:22:15.958Z");
  assert.equal(m.used, 42.597098);
  assert.equal(m.total, 70);
  assert.equal(m.remaining, 27.402902);
  assert.equal(m.currency, "USD");
  const row = client.sourcesConfig().find((s) => s.id === "magpie");
  assert.ok(row, "⚙ 面板有 Magpie 适配器行");
  assert.equal(row.active, true);
  assert.equal(row.keySource, "provider_config");
  assert.equal(client.sourcesConfig().find((s) => s.id === "custom:magpie"), undefined, "被 magpie 适配器认领的宿主 provider 不另立 custom 重复行");
});

test("magpie: model prefix picks codexapis balance; switching model hint refetches; same hint stays cached", async () => {
  const { client, calls } = magpieClient({ cfgEntries: MAGPIE_CFG });
  client.setProviders(["magpie"], [], { magpie: "codexapis/gpt-6-astra" });
  client.tick();
  assert.equal(calls.length, 1);
  reply(calls, QUOTAS_URL, 200, RESPONSE);
  await flush();
  let v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.label, "CodexApis");
  assert.equal(v.kind, "balance");
  assert.deepEqual(v.balance, { amount: 0.08, currency: "USD" });
  assert.equal(v.windows, undefined);
  client.setProviders(["magpie"], [], { magpie: "r4coder/deepseek-v4.1-flash" });
  client.tick();
  assert.equal(calls.length, 2, "模型前缀变化（ctx 换代）立即重查");
  reply(calls, QUOTAS_URL, 200, RESPONSE);
  await flush();
  v = client.view();
  assert.equal(v.label, "R4 Coder");
  assert.equal(v.windows.monthly.percent, 60.9);
  client.setProviders(["magpie"], [], { magpie: "r4coder/deepseek-v4.1-flash" });
  client.tick();
  assert.equal(calls.length, 2, "同一模型提示重复上报不触重查");
});

test("magpie: routing group auto and unknown provider do not borrow another provider's card", async () => {
  const { client, calls } = magpieClient({ cfgEntries: MAGPIE_CFG });
  client.setProviders(["magpie"], [], { magpie: "auto/gpt-6-astra" });
  client.tick();
  reply(calls, QUOTAS_URL, 200, RESPONSE);
  await flush();
  let v = client.view();
  assert.equal(v.status, "unsupported");
  assert.equal(v.windows, undefined);
  assert.equal(v.balance == null, true);
  client.setProviders(["magpie"], [], { magpie: "code4ai/gpt-6-astra" });
  client.tick();
  assert.equal(calls.length, 2);
  reply(calls, QUOTAS_URL, 200, RESPONSE);
  await flush();
  v = client.view();
  assert.equal(v.status, "unsupported", "无额度卡的 provider 不冒充 r4coder/codexapis");
  assert.equal(v.windows, undefined);
});

test("magpie: legacy two-arg setProviders (no model hint) with multiple cards stays unsupported", async () => {
  const { client, calls } = magpieClient({ cfgEntries: MAGPIE_CFG });
  client.setProviders(["magpie"]);   // 旧引导层路径：不传第三参模型提示
  client.tick();
  reply(calls, QUOTAS_URL, 200, RESPONSE);
  await flush();
  const v = client.view();
  assert.equal(v.status, "unsupported");
  assert.equal(v.windows, undefined);
  assert.equal(v.label, undefined, "多卡无模型上下文不回退 last:true，不显示 r4coder/code4ai 错配套餐");
});

test("magpie: normalizer picks model provider, last-served account, window names and fallbacks", () => {
  assert.equal(Q.normalizeMagpie(RESPONSE, "r4coder/deepseek-v4.1-flash").label, "R4 Coder");
  assert.equal(Q.normalizeMagpie(RESPONSE, "codexapis/gpt-6-astra").label, "CodexApis");
  assert.equal(Q.normalizeMagpie(RESPONSE, ""), null, "无模型提示且多卡不猜 last，防错配别的套餐");
  assert.equal(Q.normalizeMagpie({ data: [R4_ENTRY] }, "").label, "R4 Coder", "全局唯一卡无歧义可展示");
  assert.equal(Q.normalizeMagpie(RESPONSE, "auto/x"), null);
  assert.equal(Q.normalizeMagpie({ data: [] }, "r4coder/x"), null);

  const multi = [
    { provider: "r4coder", name: "A", windows: [{ name: "30 days", used: 10 }] },
    { provider: "r4coder", name: "B", windows: [{ name: "30 days", used: 20 }], last: true },
  ];
  assert.equal(Q.normalizeMagpie({ data: multi }, "r4coder/x").label, "B", "同 provider 多账号取 last:true");
  const timed = [
    { provider: "r4coder", name: "A", windows: [{ name: "30 days", used: 10 }], lastServedAt: "2026-12-20T00:00:00Z" },
    { provider: "r4coder", name: "B", windows: [{ name: "30 days", used: 20 }], lastServedAt: "2026-12-24T00:00:00Z" },
  ];
  assert.equal(Q.normalizeMagpie({ data: timed }, "r4coder/x").label, "B", "无 last 标记取最近 lastServedAt");

  const windows = Q.normalizeMagpie({ data: [{ provider: "p", name: "P", windows: [
    { name: "5 hours", used: 70, amount: 2, limit: 10, unit: "usd", resetsAt: "2026-12-24T12:00:00Z" },
    { name: "5 hours", used: 10 },
    { name: "Daily", used: 20 },
    { name: "7 days", used: 30 },
    { name: "30 days", used: 40 },
    { name: "Mystery Credits", used: 50 },
    { name: "Unlimited", used: 99, unlimited: true },
    { name: "Text only", used: 99, text: true },
  ] }] }, "p/m");
  assert.deepEqual(Object.keys(windows.windows).sort(), ["daily", "fiveHour", "monthly", "plan", "weekly"]);
  assert.equal(windows.windows.fiveHour.percent, 70, "同名窗取已用更高者");
  assert.deepEqual(windows.windows.fiveHour, { percent: 70, resetsAt: "2026-12-24T12:00:00Z",
    used: 2, total: 10, remaining: 8, currency: "USD" });
  assert.equal(windows.windows.daily.percent, 20);
  assert.equal(windows.windows.weekly.percent, 30);
  assert.equal(windows.windows.monthly.percent, 40);
  assert.equal(windows.windows.plan.percent, 50, "非周期命名归普通套餐池");

  const fromRemaining = Q.normalizeMagpie({ data: [{ provider: "p", windows: [{ name: "30 days", remaining: 25 }] }] }, "p/m");
  assert.equal(fromRemaining.windows.monthly.percent, 75, "used 缺失时用 remaining 补数");
  const zero = Q.normalizeMagpie({ data: [{ provider: "p", kind: "balance", windows: [], balance: "$0.00" }] }, "p/m");
  assert.deepEqual(zero.balance, { amount: 0, currency: "USD" }, "合法零余额保留");
  const badShape = () => Q.normalizeMagpie(null, "p/m");
  assert.throws(badShape, (e) => e && e.code === "parse_error");
  const entryError = () => Q.normalizeMagpie({ data: [{ provider: "p", error: "vendor timeout" }] }, "p/m");
  assert.throws(entryError, (e) => e && e.code === "network_error");
});

test("magpie: credential precedence env > secrets > provider_config", async () => {
  const triple = magpieClient({
    cfgEntries: MAGPIE_CFG, secrets: { sources: { magpie: { apiKey: "gw-sec" } } }, env: { MAGPIE_API_KEY: "gw-env" },
  });
  triple.client.noteProvider("magpie", "r4coder/deepseek-v4.1-flash");
  triple.client.tick();
  reply(triple.calls, QUOTAS_URL, 200, RESPONSE);
  await flush();
  triple.calls.forEach((c) => assert.equal(c.headers.authorization, "Bearer gw-env"));
  assert.equal(triple.client.sourcesConfig().find((s) => s.id === "magpie").keySource, "env");

  const sec = magpieClient({ cfgEntries: MAGPIE_CFG, secrets: { sources: { magpie: { apiKey: "gw-sec" } } } });
  sec.client.noteProvider("magpie", "r4coder/deepseek-v4.1-flash");
  sec.client.tick();
  reply(sec.calls, QUOTAS_URL, 200, RESPONSE);
  await flush();
  sec.calls.forEach((c) => assert.equal(c.headers.authorization, "Bearer gw-sec"));
});

test("magpie: providerName magpie claims, other localhost provider is not claimed; 401 freezes as auth_failed", async () => {
  const named = magpieClient({ cfgEntries: [["local-gw", "http://127.0.0.1:3425", "gw-key", "magpie"]] });
  named.client.setProviders(["local-gw"], [], { "local-gw": "r4coder/deepseek-v4.1-flash" });
  named.client.tick();
  assert.equal(named.calls[0].url, QUOTAS_URL, "providerName=magpie 的本地供应商也按 magpie 适配器查询");
  reply(named.calls, QUOTAS_URL, 200, RESPONSE);
  await flush();
  assert.equal(named.client.view().status, "ok");

  const other = magpieClient({ cfgEntries: [["local-gw", "http://127.0.0.1:3425", "gw-key", "other-gateway"]] });
  other.client.setProviders(["local-gw"], [], { "local-gw": "r4coder/deepseek-v4.1-flash" });
  assert.equal(other.client.view().byProvider["local-gw"], "custom:local-gw", "非 magpie 的本地 provider 不被认领");
});

test("magpie: 401 is auth_failed and stays frozen until the credential changes", async () => {
  const { client, clock, calls } = magpieClient({ cfgEntries: MAGPIE_CFG });
  client.setProviders(["magpie"], [], { magpie: "r4coder/deepseek-v4.1-flash" });
  client.tick();
  calls[0].d.resolve(fakeRes(401, JSON.stringify({ error: { message: "bad key" } })));
  await flush();
  assert.equal(client.view().status, "auth_failed");
  clock.t += 60 * 60 * 1000;
  client.tick();
  assert.equal(calls.length, 1, "auth_failed 冻结到凭据指纹变化");
});
