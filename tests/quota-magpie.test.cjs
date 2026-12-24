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

test("magpie: providerName magpie claims, other localhost provider is not claimed", async () => {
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

test("magpie: notReadSince and wallet spans are not readings — skipped, never shown as 0% used", () => {
  /* 上游 QuotaSpan.notReadSince：窗口已重置但没人重读，used=0 / remaining=100 只是路由占位；
   * 带 balance 的钱包型窗口：上游明说此时 used 与 remaining 不是份额。 */
  const mixed = Q.normalizeMagpie({ data: [{ provider: "r4coder", name: "R4 Coder", windows: [
    { name: "30 days", used: 0, remaining: 100, notReadSince: "2026-12-25T00:00:00Z" },
    { name: "5 hours", used: 42.5, remaining: 57.5, resetsAt: "2026-12-25T03:00:00Z" },
    { name: "Wallet", used: 0, remaining: 0, balance: 12.5, unit: "USD" } ] }] }, "r4coder/x");
  assert.deepEqual(Object.keys(mixed.windows), ["fiveHour"], "占位窗与钱包型窗不进窗口表，已读的照常显示");
  assert.equal(mixed.windows.fiveHour.percent, 42.5);
  const unread = Q.normalizeMagpie({ data: [{ provider: "p", name: "P", windows: [
    { name: "30 days", used: 0, remaining: 100, notReadSince: "2026-12-25T00:00:00Z" }] }] }, "p/m");
  assert.deepEqual(unread, { label: "P", kind: "plan" }, "全部窗口在等重读：没有可展示读数，但不判 unsupported（null）、不造 0%");
  const withWallet = Q.normalizeMagpie({ data: [{ provider: "p", name: "P", balance: "$0.08", windows: [
    { name: "30 days", used: 0, remaining: 100, notReadSince: "2026-12-25T00:00:00Z" }] }] }, "p/m");
  assert.deepEqual(withWallet.balance, { amount: 0.08, currency: "USD" }, "钱包余额是真实读数：窗口等重读时照常回落余额卡");
  const unreadError = () => Q.normalizeMagpie({ data: [{ provider: "p", name: "P", error: "vendor timeout", windows: [
    { name: "30 days", used: 0, remaining: 100, notReadSince: "2026-12-25T00:00:00Z" }] }] }, "p/m");
  assert.throws(unreadError, (e) => e && e.code === "network_error", "带 error 的卡照旧报错退避，不被「等重读」吞掉");
});

test("magpie: money detail only for currency units — credit / token counts and unit-less amounts are not shown as money", () => {
  const win = (w) => Q.normalizeMagpie({ data: [{ provider: "p", name: "P", windows: [w] }] }, "p/m").windows.monthly;
  assert.deepEqual(win({ name: "30 days", used: 24, amount: 1200, limit: 5000, unit: "credits" }),
    { percent: 24, resetsAt: null }, "credits 是计数不是钱：只有百分比，不拼「credits 1200.00」");
  assert.deepEqual(win({ name: "30 days", used: 24, amount: 5, limit: 10 }), { percent: 24, resetsAt: null }, "没给 unit 不猜币种");
  assert.deepEqual(win({ name: "30 days", used: 60.9, amount: 42.6, limit: 70, unit: "usd" }),
    { percent: 60.9, resetsAt: null, used: 42.6, total: 70, remaining: 27.4, currency: "USD" });
  assert.equal(win({ name: "30 days", used: 1, amount: 1, limit: 10, unit: "$" }).currency, "USD", "$ 按 parseCurrencyAmount 同款折成 USD");
  assert.equal(win({ name: "30 days", used: 1, amount: 1, limit: 10, unit: "¥" }).currency, "CNY", "¥ 同款折成 CNY");
});

test("magpie: switching models within the same upstream keeps the settled card; only an upstream change refetches", async () => {
  const { client, calls } = magpieClient({ cfgEntries: MAGPIE_CFG });
  client.setProviders(["magpie"], [], { magpie: "r4coder/deepseek-v4.1-flash" });
  client.tick();
  reply(calls, QUOTAS_URL, 200, RESPONSE);
  await flush();
  client.setProviders(["magpie"], [], { magpie: "r4coder/another-model" });
  client.tick();
  assert.equal(calls.length, 1, "同上游换模型：上下文只记上游前缀，不变，不重查");
  const v = client.view();
  assert.equal(v.status, "ok", "已结算的卡原样保留，chip 不空一下");
  assert.equal(v.windows.monthly.percent, 60.9);
});

test("magpie: two panes on one gateway with different upstreams each get their own source (byProviderModel); same-upstream panes share the primary", async () => {
  const { client, clock, calls } = magpieClient({ cfgEntries: MAGPIE_CFG });
  client.setProviders(["magpie"], [], { magpie: ["r4coder/deepseek-v4.1-flash", "codexapis/gpt-6-astra", "r4coder/other"] });
  client.tick();
  assert.equal(calls.length, 2, "主源（r4coder）与附属源（codexapis）各查一次；同上游的第三个模型不另立源");
  calls.forEach((c) => c.d.resolve(fakeRes(200, JSON.stringify(RESPONSE))));
  await flush();
  const v = client.view();
  const extra = v.byProviderModel["magpie\u001fcodexapis/gpt-6-astra"];
  assert.ok(extra && extra.startsWith("magpie:magpie@"), "附属源 id 挂在主源 id 下：" + extra);
  assert.equal(v.byProviderModel["magpie\u001fr4coder/deepseek-v4.1-flash"], "magpie:magpie", "主模型归主源");
  assert.equal(v.byProviderModel["magpie\u001fr4coder/other"], "magpie:magpie", "同上游的另一模型也归主源");
  assert.equal(v.byProvider.magpie, "magpie:magpie", "供应商级映射仍指主源（旧渲染端行为不变）");
  assert.equal(v.label, "R4 Coder", "主源是首个模型的上游卡");
  const codex = v.sources[extra];
  assert.equal(codex.status, "ok");
  assert.equal(codex.label, "CodexApis", "附属源是另一个上游的卡，不再显示人家的套餐");
  assert.deepEqual(codex.balance, { amount: 0.08, currency: "USD" });
  assert.equal(v.tier, "verified", "附属源沿用适配器等级");
  /* 那个 pane 关掉：只剩主模型，附属源退场（不再查询） */
  client.setProviders(["magpie"], [], { magpie: "r4coder/deepseek-v4.1-flash" });
  const after = client.view();
  assert.equal(after.byProviderModel, undefined, "只剩一个模型：不再需要按模型映射");
  clock.t += 6 * 60 * 1000;   // 过了 TTL：主源到期重查，退场的附属源不在活动集合里
  client.tick();
  reply(calls, QUOTAS_URL, 200, RESPONSE);
  await flush();
  assert.equal(calls.length, 3, "TTL 到点只有主源再查一次，退场的附属源不再查询");
});

test("model hints never split sources for adapters that ignore the model (r4 on its official domain)", () => {
  const { client, calls } = magpieClient({ cfgEntries: [["r4gw", "https://api.r4.codes/v1", "k"]] });
  client.setProviders(["r4gw"], [], { r4gw: ["m1", "m2"] });
  client.tick();
  assert.deepEqual([...client._states.keys()], ["r4:r4gw"], "上下文不随模型变：只立一个源（r4 适配器自己查两个端点，请求数不在这里断言）");
  assert.ok(calls.length >= 1, "那一个源照常发出查询");
  const v = client.view();
  assert.equal(v.byProvider["r4gw"], "r4:r4gw");
  assert.equal(v.byProviderModel, undefined, "没有另立源，也就没有按模型映射");
});
