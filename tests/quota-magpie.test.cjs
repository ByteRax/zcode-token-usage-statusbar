const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const Q = require(path.join(__dirname, "..", "quota-client.cjs"));

/* Magpie 网关适配器（ZCode providerId/providerName "magpie"，GET /v1/magpie/quotas）：
 * 夹具取自 2026-12-24 本机真实网关响应（字段原样，账号标识与 key 已脱敏）。 */
const ENV = { ZCODE_CREDENTIAL_SECRET: "test-secret" };
const T0 = 1700000000000;
const QUOTAS_URL = "http://127.0.0.1:3425/v1/magpie/quotas";
const MULTI = ["r4coder/deepseek-v4.1-flash", "codexapis/gpt-6-astra"];   // 同一网关的两个上游；首个为主源
const ok = (calls, body = RESPONSE) => calls.forEach((c) => c.d.resolve(fakeRes(200, JSON.stringify(body))));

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
function magpieClient({ cfgEntries, secrets, env, getCfg, onUpdate } = {}) {
  const clock = { t: T0 };
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV, env || {}),
    now: () => clock.t,
    onUpdate,
    credsPath: "/virtual/credentials.json",
    secretsPath: "/virtual/quota-secrets.json",
    readFile: (p) => {
      if (p.endsWith("credentials.json")) throw new Error("ENOENT");
      if (p.endsWith("quota-secrets.json")) return secrets || { sources: {} };
      return getCfg ? getCfg() : customCfgFile(cfgEntries || []);   // getCfg：用例中途改供应商配置（凭据轮换）
    },
    customCfgPath: "/virtual/provider_config.json",
    fetchImpl: (url, opts) => {
      const d = deferred();
      calls.push({ url, headers: (opts && opts.headers) || {}, signal: opts && opts.signal, d });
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
  user: "user@example.invalid",   // 真实响应里是账号邮箱：夹具用占位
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
  assert.equal(triple.client.view().label, "R4 Coder", "旧渲染端单源模式也按 noteProvider 带的模型选卡");

  const sec = magpieClient({ cfgEntries: MAGPIE_CFG, secrets: { sources: { magpie: { apiKey: "gw-sec" } } } });
  sec.client.noteProvider("magpie", "codexapis/gpt-6-astra");
  sec.client.tick();
  reply(sec.calls, QUOTAS_URL, 200, RESPONSE);
  await flush();
  sec.calls.forEach((c) => assert.equal(c.headers.authorization, "Bearer gw-sec"));
  assert.equal(sec.client.view().label, "CodexApis");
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
  assert.deepEqual(unread, { label: "P", kind: "plan", noReading: true }, "全部窗口在等重读：没有可展示读数，但不判 unsupported（null）、不造 0%");
  const noPct = (windows, extra) => Q.normalizeMagpie({ data: [Object.assign({ provider: "p", name: "P", windows }, extra || {})] }, "p/m");
  assert.deepEqual(noPct([{ name: "Prompt", text: true, display: "1.2k / 3k" }]), { label: "P", kind: "plan", noReading: true },
    "只有 text 窗（厂商只给文字读数）的卡同样是空卡，不判 unsupported");
  assert.deepEqual(noPct([{ name: "30 days", unlimited: true }]), { label: "P", kind: "plan", noReading: true }, "只有 unlimited 窗的卡同样是空卡");
  assert.deepEqual(noPct([{ name: "Credits", text: true }, { name: "30 days", unlimited: true }], { plan: "Free" }),
    { label: "P", plan: { productName: "Free" }, kind: "plan", noReading: true }, "混着 text 与 unlimited：空卡保留套餐名");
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
  /* 货币只认 ISO 4217 代码（外加 $ ¥ ￥ € £ 五个符号）：任意三位字母不是货币 */
  assert.deepEqual(win({ name: "30 days", used: 24, amount: 12, limit: 500, unit: "pts" }), { percent: 24, resetsAt: null }, "pts 不是货币码：不显示成「PTS 12.00」");
  assert.deepEqual(win({ name: "30 days", used: 24, amount: 5, limit: 10, unit: "RMB" }), { percent: 24, resetsAt: null }, "RMB 不是货币码（人民币是 CNY）");
  assert.equal(win({ name: "30 days", used: 1, amount: 1, limit: 10, unit: "EUR" }).currency, "EUR");
  assert.equal(win({ name: "30 days", used: 1, amount: 1, limit: 10, unit: "€" }).currency, "EUR");
  assert.equal(win({ name: "30 days", used: 1, amount: 1, limit: 10, unit: "£" }).currency, "GBP");
  assert.equal(win({ name: "30 days", used: 1, amount: 1, limit: 10, unit: "￥" }).currency, "CNY", "全角￥同款");
  /* amount 为 0 时被上游 omitempty 省略：有 limit 就按 0 计，金额明细不整段丢掉 */
  assert.deepEqual(win({ name: "30 days", used: 0, limit: 100, unit: "USD" }),
    { percent: 0, resetsAt: null, used: 0, total: 100, remaining: 100, currency: "USD" });
});

test("magpie: window names — magnitudes are not durations; user-named groups and unknown names fall into the plan pool", () => {
  const key = (w) => Object.keys(Q.normalizeMagpie({ data: [{ provider: "p", name: "P", windows: [Object.assign({ used: 10 }, w)] }] }, "p/m").windows)[0];
  assert.equal(key({ name: "1M tokens" }), "plan", "「1M tokens」是数量，不是 1 分钟窗");
  assert.equal(key({ name: "200k credits per week" }), "weekly", "剔掉「数量级 + 计数单位」后仍按周期词归类");
  assert.equal(key({ name: "Team 30d", group: true }), "plan", "group 窗口名是用户自己起的，不当周期名解析");
  assert.equal(key({ name: "Today" }), "daily");
  assert.equal(key({ name: "5 hours" }), "fiveHour");
  assert.equal(key({ name: "7 days" }), "weekly");
  assert.equal(key({ name: "30 days" }), "monthly");
  assert.equal(key({ name: "MCP · Month" }), "monthly");
  assert.equal(key({ name: "Credits" }), "plan");
});

test("magpie: a card that carries error / readError shows its cached windows as a stale reading, not as fresh", async () => {
  const norm = (extra) => Q.normalizeMagpie({ data: [Object.assign({ provider: "p", name: "P", windows: [{ name: "30 days", used: 40 }] }, extra)] }, "p/m");
  assert.equal(norm({}).staleReading, undefined, "读数正常时不标");
  assert.deepEqual(norm({ error: "vendor timeout" }), { label: "P", kind: "plan", staleReading: true, windows: { monthly: { percent: 40, resetsAt: null } } },
    "带 error 的卡：窗口照常给，但标成旧读数");
  assert.equal(norm({ readError: "rate limited" }).staleReading, true, "带 readError（这份读数是之前失败时留下的）同样标");
  assert.equal(norm({ readDeferred: true }).staleReading, undefined, "readDeferred 只是这一次没发请求，读数本身没有失败标记");
  /* 调度器把它折成视图里的 stale（渲染端按「过期」显示） */
  const { client, calls } = magpieClient({ cfgEntries: MAGPIE_CFG });
  client.setProviders(["magpie"], [], { magpie: "p/m" });
  client.tick();
  ok(calls, { data: [{ provider: "p", name: "P", error: "vendor timeout", windows: [{ name: "30 days", used: 40 }] }], object: "list" });
  await flush();
  assert.equal(client.view().status, "ok");
  assert.equal(client.view().stale, true);
});

test("magpie: gateway address keeps a reverse-proxy path prefix, drops a trailing /v1, and the panel-only source reads its own baseUrl", async () => {
  const proxied = magpieClient({ cfgEntries: [["magpie", "https://gw.example.com/magpie/v1/", "gw-key"]] });
  proxied.client.setProviders(["magpie"], [], { magpie: "r4coder/a" });
  proxied.client.tick();
  assert.equal(proxied.calls[0].url, "https://gw.example.com/magpie/v1/magpie/quotas", "路径前缀保留，结尾的 /v1 不重复");
  const upper = magpieClient({ cfgEntries: [["magpie", "https://gw.example.com/MAGPIE/V1/", "gw-key"]] });
  upper.client.setProviders(["magpie"], [], { magpie: "r4coder/a" });
  upper.client.tick();
  assert.equal(upper.calls[0].url, "https://gw.example.com/MAGPIE/v1/magpie/quotas", "结尾 /v1 的大小写不敏感（URL 路径其余部分保持原样）");
  const urlsOf = (opts) => { const h = magpieClient(opts); h.client.setProviders(["other"], [], {}); h.client.tick(); return h.calls.map((c) => c.url); };
  assert.deepEqual(urlsOf({ secrets: { sources: { magpie: { enabled: true, apiKey: "k", baseUrl: "https://panel.example.com/gw/" } } } }),
    ["https://panel.example.com/gw/v1/magpie/quotas"], "没有宿主供应商、只在 ⚙ 打开 magpie 行：用面板行自己的地址");
  assert.deepEqual(urlsOf({ env: { MAGPIE_API_KEY: "k", MAGPIE_ADDR: "https://env.example.com/prefix" }, secrets: { sources: { magpie: { enabled: true } } } }),
    ["https://env.example.com/prefix/v1/magpie/quotas"], "面板行没给地址时用 MAGPIE_ADDR");
  assert.deepEqual(urlsOf({ env: { MAGPIE_API_KEY: "k" }, secrets: { sources: { magpie: { enabled: true } } } }),
    ["http://127.0.0.1:3425/v1/magpie/quotas"], "都没有时回落本机默认端口");
  assert.deepEqual(urlsOf({ env: { MAGPIE_API_KEY: "k", MAGPIE_ADDR: "https://env.example.com/prefix" },
    secrets: { sources: { magpie: { enabled: true, baseUrl: "https://panel.example.com/gw/" } } } }),
    ["https://panel.example.com/gw/v1/magpie/quotas"], "面板行地址与 MAGPIE_ADDR 都有：面板行优先");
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
  assert.equal(codex.tier, "verified", "附属源沿用适配器等级（断在附属源自己的条目上）");
  assert.deepEqual(v.modelSplitProviders, ["magpie"], "视图标出已按模型分源的供应商");
  assert.ok(extra.startsWith("magpie:magpie@") && extra.length === "magpie:magpie@".length + 12, "附属源 id＝主源 id 加 12 位哈希：" + extra);
  /* 明细面板的取源：渲染端只报自己的模型 id；已分源的供应商按映射定源，其余按供应商解析到主源 */
  assert.deepEqual(client.resolveModelUsageSource("magpie", "codexapis/gpt-6-astra"), { sourceId: extra }, "映射里的模型：明细跟着附属源走");
  assert.deepEqual(client.resolveModelUsageSource("magpie", "r4coder/deepseek-v4.1-flash"), { sourceId: "magpie:magpie" }, "主模型的明细归主源");
  assert.deepEqual(client.resolveModelUsageSource("magpie", "third/z"), { sourceId: "magpie:magpie" }, "模型不在映射里：按供应商解析到主源");
  assert.deepEqual(client.resolveModelUsageSource("magpie"), { sourceId: "magpie:magpie" }, "不带模型 id（旧渲染端）：按供应商解析");
  /* 那个 pane 关掉：只剩主模型，附属源退场——状态表里删掉（不留旧凭据），视图与明细解析都不再认它，⚙ 行手动重试也不再查它 */
  client.setProviders(["magpie"], [], { magpie: "r4coder/deepseek-v4.1-flash" });
  const after = client.view();
  assert.equal(after.byProviderModel, undefined, "只剩一个模型：不再需要按模型映射");
  assert.equal(after.modelSplitProviders, undefined);
  assert.equal(client._states.has(extra), false, "退场的附属源从状态表删除");
  assert.equal(after.sources[extra], undefined, "视图里不再出现");
  assert.deepEqual(client.resolveModelUsageSource("magpie", "codexapis/gpt-6-astra"), { sourceId: "magpie:magpie" }, "映射已撤：明细回到按供应商解析");
  assert.equal(client.refreshSource("magpie"), true, "⚙ 行手动重试");
  reply(calls, QUOTAS_URL, 200, RESPONSE);
  await flush();
  assert.equal(calls.length, 3, "手动重试只重查主源一次");
  clock.t += 6 * 60 * 1000;   // 过了 TTL：主源到期重查，退场的附属源不在活动集合里
  client.tick();
  assert.equal(calls.length, 4, "TTL 到点只有主源再查一次，退场的附属源不再查询");
});

test("magpie: split-source lifecycle — cap, distinct ids and cards, key-independent ids, in-flight kept, credential rotation, legacy single-source mode", async () => {
  /* 上限与去重：一个供应商至多认 8 个模型（首个为主源 + 至多 7 个附属源）；重复模型不占位——重复项排在前 8 个之内，
   * 去重后第 8 个不同模型仍在名单里（只把重复项放在名单末尾的话，去重先后结果一样，守不住去重） */
  const capped = magpieClient({ cfgEntries: MAGPIE_CFG });
  const many = Array.from({ length: 10 }, (_, i) => "u" + i + "/m");
  capped.client.setProviders(["magpie"], [], { magpie: ["u0/m", "u0/m", "u3/m", ...many.slice(1)] });
  capped.client.tick();
  assert.equal(capped.calls.length, 8, "只立 8 个源");
  assert.ok("magpie\u001fu7/m" in capped.client.view().byProviderModel, "重复项不占位：第 8 个不同模型（u7）仍在名单里");
  /* 两个附属源：id 各不相同，各显示各的卡 */
  const { client, calls } = magpieClient({ cfgEntries: MAGPIE_CFG });
  client.setProviders(["magpie"], [], { magpie: [...MULTI, "third/c"] });
  client.tick();
  assert.equal(calls.length, 3);
  /* 同一组提示在途时重复上报（渲染端每次选择变化都会重报）：不打断附属源的在途请求 */
  client.setProviders(["magpie"], [], { magpie: [...MULTI, "third/c"] });
  client.tick();
  assert.equal(calls.length, 3, "重复上报不重查");
  ok(calls);
  await flush();
  const v = client.view();
  const e1 = v.byProviderModel["magpie\u001fcodexapis/gpt-6-astra"], e2 = v.byProviderModel["magpie\u001fthird/c"];
  assert.ok(e1 && e2 && e1 !== e2 && e1 !== "magpie:magpie" && e2 !== "magpie:magpie", "两个附属源 id 各不相同：" + e1 + " / " + e2);
  assert.equal(v.sources[e1].status, "ok", "附属源的在途请求照常结算");
  assert.deepEqual(v.sources[e1].balance, { amount: 0.08, currency: "USD" });
  assert.equal(v.sources[e2].status, "unsupported", "网关没有 third 的卡：如实报不支持，不借别家的数");
  /* 附属源 id 只由供应商与模型派生：换一把网关 key，id 不变 */
  const otherKey = magpieClient({ cfgEntries: [["magpie", "http://127.0.0.1:3425", "another-key"]] });
  otherKey.client.setProviders(["magpie"], [], { magpie: [...MULTI, "third/c"] });
  assert.equal(otherKey.client.view().byProviderModel["magpie\u001fcodexapis/gpt-6-astra"], e1, "id 与 key 无关");
  /* 凭据轮换：改了网关地址与 key 后 credentialsChanged()，主源与附属源都改打新地址、用新 key */
  let cfg = MAGPIE_CFG;
  const rotated = magpieClient({ getCfg: () => customCfgFile(cfg) });
  rotated.client.setProviders(["magpie"], [], { magpie: MULTI });
  rotated.client.tick();
  ok(rotated.calls);
  await flush();
  cfg = [["magpie", "http://127.0.0.1:9999", "gw-key-2"]];
  rotated.client.credentialsChanged();
  rotated.client.tick();
  const fresh = rotated.calls.slice(2);
  assert.equal(fresh.length, 2, "主源与附属源都重查：" + fresh.length);
  fresh.forEach((c) => {
    assert.equal(c.url, "http://127.0.0.1:9999/v1/magpie/quotas", "不再打旧地址");
    assert.equal(c.headers.authorization, "Bearer gw-key-2", "不再用旧 key");
  });
  /* 固定来源（用户把 magpie:magpie 钉在状态条）：旧渲染端的两参调用没有模型提示，固定来源沿用之前 noteProvider 记下的
   * 模型上下文——rememberFixedSources 必须把模型带进去，否则多卡网关下这个固定来源只会显示「暂不支持」。当前供应商
   * 故意换成别的（other），保证这条源只经「固定来源」这一条路径立起来，不会被当前供应商的重设盖住。 */
  const pinned = magpieClient({ cfgEntries: MAGPIE_CFG });
  pinned.client.noteProvider("magpie", "r4coder/deepseek-v4.1-flash");
  pinned.client.setProviders(["other"], ["magpie:magpie"]);
  pinned.client.tick();
  ok(pinned.calls);
  await flush();
  assert.equal(pinned.client.view().sources["magpie:magpie"].label, "R4 Coder", "固定来源带着记下的模型上下文");
  /* 旧渲染端单源模式：noteProvider 回单源后，按模型映射撤下、附属源退场（状态表里也删掉） */
  const legacy = magpieClient({ cfgEntries: MAGPIE_CFG });
  legacy.client.setProviders(["magpie"], [], { magpie: MULTI });
  legacy.client.tick();
  ok(legacy.calls);
  await flush();
  assert.ok(legacy.client.view().byProviderModel, "多 pane 时有按模型映射");
  const legacyExtra = [...legacy.client._states.keys()].find((id) => id.indexOf("@") > 0);
  assert.ok(legacyExtra, "分源时状态表里有附属源");
  legacy.client.noteProvider("magpie", "r4coder/deepseek-v4.1-flash");
  assert.equal(legacy.client.view().byProviderModel, undefined, "回到单源模式：按模型映射撤下");
  assert.equal(legacy.client._states.has(legacyExtra), false, "附属源从状态表删除");
  assert.equal(legacy.client.view().sources[legacyExtra], undefined, "视图里不再下发它");
  legacy.clock.t += 6 * 60 * 1000;
  legacy.client.tick();
  assert.equal(legacy.calls.length, 3, "TTL 到点只重查主源一次，退场的附属源不再查询");
});

test("magpie: an extra source retired while its request is in flight is aborted, and its late reply is dropped without reviving it", async () => {
  let pushes = 0;
  const { client, calls } = magpieClient({ cfgEntries: MAGPIE_CFG, onUpdate: () => { pushes += 1; } });
  client.setProviders(["magpie"], [], { magpie: MULTI });
  client.tick();
  assert.equal(calls.length, 2, "主源与附属源各有一发在途");
  client.setProviders(["magpie"], [], { magpie: MULTI[0] });   // 用附属源的那个 pane 关掉：附属源退场
  assert.equal(calls[1].signal.aborted, true, "附属源那发的 AbortSignal 已中止（夹具的 fetch 不看信号，用来模拟中止之后响应才到）");
  assert.equal(calls[0].signal.aborted, false, "主源那发不受影响");
  const before = pushes;
  ok(calls);                                                     // 两发在途此刻才回来
  await flush();
  const v = client.view();
  assert.equal(v.sources["magpie:magpie"].status, "ok", "主源照常结算");
  assert.equal(Object.keys(v.sources).some((id) => id.indexOf("@") > 0), false, "迟到的附属源响应没有把它复活");
  assert.equal(client._states.size, 1, "状态表里只剩主源");
  /* 对照组：从一开始就只有主源、同样只有主源那一发结算。两者推送次数应当相同——附属源那发迟到的响应一次推送都不该触发
   * （被退场时的代际推进挡掉）。不把「结算一次、在途清空一次」的次数写死，调度器改推送节奏也不会误红。 */
  let ctrlPushes = 0;
  const ctrl = magpieClient({ cfgEntries: MAGPIE_CFG, onUpdate: () => { ctrlPushes += 1; } });
  ctrl.client.setProviders(["magpie"], [], { magpie: MULTI });
  ctrl.client.tick();
  ctrl.client.setProviders(["magpie"], [], { magpie: MULTI[0] });
  const ctrlBefore = ctrlPushes;
  ctrl.calls[0].d.resolve(fakeRes(200, JSON.stringify(RESPONSE)));   // 只让主源那一发回来（附属源那发已被退场，永不回来）
  await flush();
  ctrl.client.view();
  assert.equal(pushes - before, ctrlPushes - ctrlBefore, "迟到的附属源响应不触发任何推送：与「只有主源结算」的对照组推送次数相同");
});

test("magpie: an empty card reaches the view marked noReading — the tooltip shows — instead of ✓", async () => {
  const { client, calls } = magpieClient({ cfgEntries: MAGPIE_CFG });
  client.setProviders(["magpie"], [], { magpie: "p/m" });
  client.tick();
  ok(calls, { data: [{ provider: "p", name: "P", kind: "subscription", windows: [{ name: "Prompt", text: true }] }], object: "list" });
  await flush();
  const src = client.view().sources["magpie:magpie"];
  assert.equal(src.status, "ok");
  assert.equal(src.windows, undefined, "没有可展示的窗口");
  assert.equal(src.noReading, true, "空卡标记透传到视图（渲染端据此在「其他源」行显示「—」）");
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
  assert.deepEqual(client.resolveModelUsageSource("r4gw", "m1"), { sourceId: "r4:r4gw" }, "没分源的供应商：明细取源与升版前一致");
});
