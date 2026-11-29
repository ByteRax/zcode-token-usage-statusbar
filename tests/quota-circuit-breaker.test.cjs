const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const Q = require(path.join(__dirname, "..", "quota-client.cjs"));

/* 额度分级与单源熔断（specs/quota-tier-circuit-breaker.md）：调度器行为级回归。
 * 夹具与 quota-client.test.cjs 的 adapterClient 同款：注入 now / fetchImpl / readFile，不联网。 */
const T0 = Date.parse("2026-11-29T10:00:00Z");
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DS_OK = JSON.stringify({ balance_infos: [
  { currency: "CNY", total_balance: "12.50", granted_balance: "0", topped_up_balance: "12.50" },
] });
const SF_OK = JSON.stringify({ data: { totalBalance: "30.25", currency: "CNY" } });

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, ko) => { resolve = ok; reject = ko; });
  return { promise, resolve, reject };
}
function fakeRes(status, body, headers) {
  return { status, headers: { get: (k) => ((headers || {})[String(k).toLowerCase()]) || null }, text: async () => body };
}
const flush = () => new Promise((r) => setTimeout(r, 5));
function customCfgFile(entries) {
  return { config: { providerConfigRules: { providerRules: entries.map(([id, baseUrl, apiKey, name]) => (
    { providerId: id, providerName: name || id, config: { api: { type: "openai-chat-completions", baseUrl }, access: { type: "api-key", apiKey } } }
  )) } } };
}
function mk({ cfgEntries, secrets, env, notify } = {}) {
  const clock = { t: T0 }, calls = [], counter = { updates: 0 };
  const client = Q.createQuotaClient({
    env: Object.assign({ ZCODE_CREDENTIAL_SECRET: "test-secret" }, env || {}),
    now: () => clock.t,
    credsPath: "/virtual/credentials.json",
    secretsPath: "/virtual/quota-secrets.json",
    readFile: (p) => {
      if (p.endsWith("credentials.json")) throw new Error("ENOENT");
      if (p.endsWith("quota-secrets.json")) return secrets || { sources: {} };
      return customCfgFile(cfgEntries || []);
    },
    customCfgPath: "/virtual/provider_config.json",
    onUpdate: notify ? () => { counter.updates += 1; } : undefined,
    fetchImpl: (url, opts) => {
      const d = deferred();
      calls.push({ url: String(url), d, auth: opts && opts.headers && (opts.headers.authorization || opts.headers.Authorization) });
      return d.promise;
    },
  });
  return { client, clock, calls, counter, secrets };
}
const stOf = (x, id) => x.client._states.get(id);
const adapterOf = (x, id) => x.client._adapters.find((a) => a.id === id);
const netFail = (c) => c.d.reject(new Error("ECONNRESET"));
const badJson = (c) => c.d.resolve(fakeRes(200, "not json"));
const okDs = (c) => c.d.resolve(fakeRes(200, DS_OK));
const okSf = (c) => c.d.resolve(fakeRes(200, SF_OK));
/* 推进一轮：tick 恰好发起一个请求 → 对它回包 → 等结算 */
async function round(x, respond) {
  const before = x.calls.length;
  assert.equal(x.client.tick(), 1, "本轮应恰好发起一个请求");
  assert.equal(x.calls.length, before + 1);
  const c = x.calls[x.calls.length - 1];
  respond(c);
  await flush();
  return c;
}

/* ---------- §1 适配器等级 ---------- */

test("every adapter carries a tier; the verified set and the defaultOn flips match the spec table", () => {
  const { client } = mk();
  const byId = new Map(client._adapters.map((a) => [a.id, a]));
  for (const a of client._adapters) assert.ok(a.tier === "verified" || a.tier === "experimental", a.id + " tier 取值");
  const ids = (tier) => client._adapters.filter((a) => a.tier === tier).map((a) => a.id).sort();
  assert.deepEqual(ids("verified"), ["bigmodel", "custom", "opencode", "r4", "stepfun", "zcode-start"]);
  assert.deepEqual(ids("experimental"), ["anthropic", "bigmodel-team", "cline", "commandcode", "deepseek", "kimi", "mimo",
    "minimax", "ollama", "openrouter", "qianwen", "scnet", "siliconflow", "volcano", "zai", "zai-team"]);
  for (const id of ["minimax", "kimi", "commandcode", "qianwen", "ollama"]) {
    assert.equal(byId.get(id).defaultOn, false, id + " defaultOn 改 false");
    assert.equal(byId.get(id).unverified, true, id + " 既有 unverified 标记保留");
  }
  for (const id of ["deepseek", "openrouter", "siliconflow"]) assert.equal(byId.get(id).defaultOn, true, id + " defaultOn 不变");
  assert.equal(byId.get("bigmodel").tier, "verified");   // bigmodel / zai 在同一循环里生成，等级不同
  assert.equal(byId.get("zai").tier, "experimental");
  assert.equal(Q.CIRCUIT_THRESHOLD, 3);
  assert.deepEqual(Q.CIRCUIT_MS, [15 * MIN, HOUR, 6 * HOUR]);
});

test("view() and sourcesConfig() expose tier and circuit fields; composite sources take the adapter tier", () => {
  const x = mk({ env: { DEEPSEEK_API_KEY: "ds" }, cfgEntries: [["ds", "https://api.deepseek.com/v1", "cfg-ds"]] });
  x.client.noteProvider("ds");
  x.client.tick();
  const v = x.client.view();
  assert.equal(v.active, "deepseek:ds");
  const prim = v.sources["deepseek:ds"];
  assert.equal(prim.tier, "experimental");
  assert.deepEqual([prim.circuitOpen, prim.circuitUntil, prim.consecutiveFails], [false, 0, 0]);
  for (const k of ["tier", "circuitOpen", "circuitUntil", "consecutiveFails"]) assert.equal(v[k], prim[k], "顶层镜像 " + k);
  const row = x.client.sourcesConfig().find((s) => s.id === "deepseek");
  assert.equal(row.tier, "experimental");
  assert.equal(row.active, true, "在活动集合里的源标 active（面板列表排序用：在用置顶）");
  assert.deepEqual([row.circuitOpen, row.circuitUntil, row.consecutiveFails], [false, 0, 0]);
  /* custom 复合源取 custom 适配器等级（verified）；未激活的源 active=false */
  const y = mk();
  y.client.noteProvider("relay-x");
  assert.equal(y.client.view().sources["custom:relay-x"].tier, "verified");
  const list = y.client.sourcesConfig();
  assert.ok(!list.some((s) => s.id === "custom"), "custom 不进面板列表");
  for (const s of list) {
    assert.ok(s.tier === "verified" || s.tier === "experimental", s.id);
    assert.equal(s.active, false, s.id + " 未激活");
  }
  /* 适配器缺 tier 按 experimental */
  const ad = adapterOf(x, "deepseek"), saved = ad.tier;
  try {
    ad.tier = undefined;
    assert.equal(x.client.view().sources["deepseek:ds"].tier, "experimental");
    assert.equal(x.client.sourcesConfig().find((s) => s.id === "deepseek").tier, "experimental");
  } finally { ad.tier = saved; }
});

/* ---------- §1 defaultOn 调整的边界 ---------- */

test("defaultOn boundary: env/secrets key alone no longer activates the five flipped sources; explicit enable, primary and explicit disable are unchanged", () => {
  const flipped = [
    ["minimax", "MINIMAX_API_KEY", "apiKey"], ["kimi", "KIMI_CODING_API_KEY", "apiKey"],
    ["commandcode", "COMMANDCODE_API_KEY", "apiKey"], ["qianwen", "ZCODE_QIANWEN_ACCESS_TOKEN", "token"],
    ["ollama", "OLLAMA_API_KEY", "apiKey"],
  ];
  for (const [id, key, field] of flipped) {
    const envOnly = mk({ env: { [key]: "k-" + id } }); envOnly.client.tick();
    assert.equal(envOnly.calls.length, 0, id + ": env key alone must not activate");
    const cfg = envOnly.client.sourcesConfig().find((s) => s.id === id);
    assert.equal(cfg.enabled, false, id + " switch shows off");
    assert.equal(cfg.active, false);
    envOnly.client.dispose();
    const keyOnly = mk({ secrets: { sources: { [id]: { [field]: "sk-" + id } } } }); keyOnly.client.tick();
    assert.equal(keyOnly.calls.length, 0, id + ": secrets key alone must not activate");
    assert.equal(keyOnly.client.sourcesConfig().find((s) => s.id === id).keyConfigured, true, id + " 已保存的 key 仍在（不丢配置）");
    keyOnly.client.dispose();
    /* 用户显式启用：env 凭据照常进集合（绝不覆盖用户的显式开关） */
    const on = mk({ env: { [key]: "k-" + id }, secrets: { sources: { [id]: { enabled: true } } } }); on.client.tick();
    assert.equal(on.calls.length, 1, id + ": explicit enable activates");
    const onCfg = on.client.sourcesConfig().find((s) => s.id === id);
    assert.equal(onCfg.enabled, true); assert.equal(onCfg.active, true);
    on.client.dispose();
    /* 显式启用 + secrets 凭据（无 env）同样激活 */
    const onKey = mk({ secrets: { sources: { [id]: { enabled: true, [field]: "sk-" + id } } } }); onKey.client.tick();
    assert.equal(onKey.calls.length, 1, id + ": explicit enable with a saved credential activates");
    onKey.client.dispose();
  }
  /* 作为本分栏 primary（会话模型归属）：与 defaultOn 无关，照常进集合并随模型主显 */
  const prim = mk({ cfgEntries: [["mm", "https://api.minimax.io/v1", "cfg-key"]] });
  prim.client.noteProvider("mm"); prim.client.tick();
  assert.equal(prim.calls.length, 1, "primary resolves regardless of defaultOn");
  assert.equal(prim.client.view().active, "minimax:mm");
  assert.equal(prim.client.view().tier, "experimental");
  prim.client.dispose();
  /* 显式关闭：primary 也不发请求，手动刷新同样被拦 */
  const off = mk({ cfgEntries: [["mm", "https://api.minimax.io/v1", "cfg-key"]], secrets: { sources: { minimax: { enabled: false } } } });
  off.client.noteProvider("mm"); off.client.tick(); off.client.refreshSource("minimax");
  assert.equal(off.calls.length, 0, "explicit disable still blocks");
  assert.equal(off.client.view().status, "disabled");
  off.client.dispose();
  /* 其余适配器激活条件不变 */
  for (const [id, key] of [["deepseek", "DEEPSEEK_API_KEY"], ["openrouter", "OPENROUTER_MANAGEMENT_KEY"], ["siliconflow", "SILICONFLOW_API_KEY"]]) {
    const x = mk({ env: { [key]: "k" } }); x.client.tick();
    assert.equal(x.calls.length, 1, id + " defaultOn unchanged");
    x.client.dispose();
  }
  const an = mk({ env: { ANTHROPIC_OAUTH_TOKEN: "t" } }); an.client.tick();
  assert.equal(an.calls.length, 0, "anthropic 仍只认显式开启");
  an.client.dispose();
});

/* ---------- §2 连续失败熔断 / 升档封顶 / 计数闭合 ---------- */

test("three consecutive network errors open the circuit for 15 minutes: zero requests while open, one probe after expiry", async () => {
  const x = mk({ env: { DEEPSEEK_API_KEY: "ds" } });
  const st = () => stOf(x, "deepseek");
  await round(x, netFail);
  assert.equal(st().consecutiveFails, 1);
  assert.equal(st().circuitUntil, 0);
  assert.equal(st().nextAt, T0 + 30 * 1000, "首次失败仍走原阶梯 30s");
  x.clock.t += 30 * 1000;
  await round(x, netFail);
  assert.equal(st().consecutiveFails, 2, "2 次失败不熔断");
  assert.equal(st().nextAt, x.clock.t + 2 * MIN, "第二次失败仍走原阶梯 2min");
  assert.equal(x.client.view().sources.deepseek.circuitOpen, false);
  x.clock.t += 2 * MIN;
  const tripAt = x.clock.t;
  await round(x, netFail);
  assert.equal(x.calls.length, 3);
  assert.equal(st().consecutiveFails, 3);
  assert.equal(st().circuitUntil, tripAt + 15 * MIN);
  assert.equal(st().nextAt, st().circuitUntil, "熔断后 nextAt 即到期时刻");
  const v = x.client.view().sources.deepseek;
  assert.deepEqual([v.circuitOpen, v.circuitUntil, v.consecutiveFails, v.status], [true, tripAt + 15 * MIN, 3, "network_error"]);
  for (const dt of [1000, 5 * MIN, 15 * MIN - 1000]) {
    x.clock.t = tripAt + dt;
    assert.equal(x.client.tick(), 0);
    x.client.view(); x.client.sourcesConfig();
    x.client.credentialsChanged();   // 同凭据的配置事件会把 nextAt 置 0：指纹未变，仍被熔断门拦回
    assert.equal(x.client.tick(), 0);
  }
  assert.equal(x.calls.length, 3, "熔断期内零请求");
  assert.equal(x.client.view().sources.deepseek.circuitOpen, true);
  assert.equal(x.client.sourcesConfig().find((s) => s.id === "deepseek").circuitOpen, true);
  x.clock.t = tripAt + 15 * MIN;
  assert.equal(x.client.view().sources.deepseek.circuitOpen, false, "到期后进入半开");
  assert.equal(x.client.tick(), 1, "到期放行一次探测");
  assert.equal(x.calls.length, 4);
  assert.equal(x.client.tick(), 0, "探测在途不重复发");
  assert.equal(x.calls.length, 4);
  okDs(x.calls[3]); await flush();
  assert.equal(st().status, "ok");
  assert.equal(st().consecutiveFails, 0);
  assert.equal(st().circuitUntil, 0);
  assert.equal(x.client.view().sources.deepseek.circuitOpen, false);
  assert.equal(x.client.sourcesConfig().find((s) => s.id === "deepseek").circuitOpen, false);
});

test("a failed half-open probe escalates 15min to 1h to 6h and stays capped at 6h", async () => {
  const x = mk({ env: { DEEPSEEK_API_KEY: "ds" } });
  const st = () => stOf(x, "deepseek");
  await round(x, netFail); x.clock.t = st().nextAt;
  await round(x, netFail); x.clock.t = st().nextAt;
  await round(x, netFail);
  assert.equal(st().circuitUntil, x.clock.t + 15 * MIN);
  const spans = [];
  for (let i = 0; i < 4; i++) {
    x.clock.t = st().circuitUntil;   // 到期：放行一次探测
    await round(x, netFail);         // 探测再失败：升档重开
    spans.push(st().circuitUntil - x.clock.t);
    assert.equal(st().nextAt, st().circuitUntil);
    assert.equal(x.client.view().sources.deepseek.circuitOpen, true);
    x.clock.t += 1000;
    assert.equal(x.client.tick(), 0, "重开期内不发请求");
  }
  assert.deepEqual(spans, [HOUR, 6 * HOUR, 6 * HOUR, 6 * HOUR]);
  assert.equal(st().consecutiveFails, 7);
  assert.equal(st().backoffIdx, 2, "熔断后不再推进原退避阶梯");
});

test("parse_error counts toward the circuit but keeps its 30-minute backoff below the threshold", async () => {
  const x = mk({ env: { DEEPSEEK_API_KEY: "ds" } });
  const st = () => stOf(x, "deepseek");
  await round(x, badJson);
  assert.equal(st().status, "parse_error");
  assert.equal(st().nextAt, T0 + 30 * MIN);
  assert.equal(st().consecutiveFails, 1);
  x.clock.t = st().nextAt;
  await round(x, badJson);
  assert.equal(st().consecutiveFails, 2);
  assert.equal(st().nextAt, x.clock.t + 30 * MIN);
  assert.equal(st().circuitUntil, 0);
  x.clock.t = st().nextAt;
  await round(x, netFail);   // 混合计数：network_error 与 parse_error 同一路连续累计
  assert.equal(st().consecutiveFails, 3);
  assert.equal(st().circuitUntil, x.clock.t + 15 * MIN);
  assert.equal(st().nextAt, st().circuitUntil, "熔断的 15 分钟取代 parse_error 的 30 分钟");
  x.clock.t += 1000;
  assert.equal(x.client.tick(), 0);
});

test("success closes the circuit; rate_limited, auth_failed, no_plan and unsupported reset the counter and keep their own rules", async () => {
  /* 两次失败一次成功交替：永不熔断 */
  const x = mk({ env: { DEEPSEEK_API_KEY: "ds" } });
  const st = () => stOf(x, "deepseek");
  for (let i = 0; i < 3; i++) {
    await round(x, netFail); x.clock.t = st().nextAt;
    await round(x, netFail); x.clock.t = st().nextAt;
    assert.equal(st().consecutiveFails, 2);
    assert.equal(x.client.view().sources.deepseek.circuitOpen, false);
    await round(x, okDs);
    assert.equal(st().consecutiveFails, 0);
    assert.equal(st().circuitUntil, 0);
    assert.equal(st().status, "ok");
    x.clock.t = st().nextAt;   // TTL 到期再来
  }
  assert.equal(x.calls.length, 9);

  /* 429：计数清零，维持 Retry-After，到点照常重试 */
  const r = mk({ env: { DEEPSEEK_API_KEY: "ds" } });
  const rs = () => stOf(r, "deepseek");
  await round(r, netFail); r.clock.t = rs().nextAt;
  await round(r, netFail); r.clock.t = rs().nextAt;
  assert.equal(rs().consecutiveFails, 2);
  await round(r, (c) => c.d.resolve(fakeRes(429, "{}", { "retry-after": "120" })));
  assert.equal(rs().consecutiveFails, 0);
  assert.equal(rs().circuitUntil, 0);
  assert.equal(rs().status, "rate_limited");
  assert.equal(rs().nextAt, r.clock.t + 120 * 1000);
  r.clock.t += 119 * 1000; assert.equal(r.client.tick(), 0);
  r.clock.t += 1000; assert.equal(r.client.tick(), 1);
  r.client.dispose();

  /* 401：计数清零，冻结到凭据指纹变化，永不触发熔断 */
  const a = mk({ env: { DEEPSEEK_API_KEY: "ds" } });
  const as = () => stOf(a, "deepseek");
  await round(a, netFail); a.clock.t = as().nextAt;
  await round(a, netFail); a.clock.t = as().nextAt;
  await round(a, (c) => c.d.resolve(fakeRes(401, "{}")));
  assert.equal(as().consecutiveFails, 0);
  assert.equal(as().status, "auth_failed");
  assert.equal(as().nextAt, Infinity);
  assert.equal(a.client.view().sources.deepseek.circuitOpen, false);
  a.clock.t += 6 * HOUR;
  assert.equal(a.client.tick(), 0, "冻结到凭据指纹变化");
  a.client.dispose();

  /* no_plan / unsupported：计数清零，各自既有规则不变 */
  for (const [stub, status, nextAfter] of [
    [async () => ({ noPlan: true }), "no_plan", () => Infinity],
    [async () => null, "unsupported", (z) => z.clock.t + 30 * MIN],
  ]) {
    const z = mk({ env: { DEEPSEEK_API_KEY: "ds" } });
    const zs = () => stOf(z, "deepseek");
    const ad = adapterOf(z, "deepseek"), orig = ad.fetchOne;
    try {
      await round(z, netFail); z.clock.t = zs().nextAt;
      await round(z, netFail); z.clock.t = zs().nextAt;
      assert.equal(zs().consecutiveFails, 2);
      ad.fetchOne = stub;
      assert.equal(z.client.tick(), 1);
      await flush();
      assert.equal(zs().consecutiveFails, 0);
      assert.equal(zs().circuitUntil, 0);
      assert.equal(zs().status, status);
      assert.equal(zs().nextAt, nextAfter(z));
    } finally { ad.fetchOne = orig; z.client.dispose(); }
  }
});

test("manual refresh and a credential fingerprint change clear the circuit and query immediately", async () => {
  const secrets = { sources: { minimax: { enabled: true, apiKey: "k1" } } };
  const x = mk({ secrets });
  const st = () => stOf(x, "minimax");
  const mm = () => x.client.view().sources.minimax;
  const failUntilOpen = async () => {
    for (let i = 0; i < 6 && mm().circuitOpen !== true; i++) {
      x.clock.t = Math.max(x.clock.t, st().nextAt);
      await round(x, netFail);
    }
    assert.equal(mm().circuitOpen, true, "连续失败后应熔断");
  };
  await failUntilOpen();
  /* refreshSource（⚙ 面板「立即重试」/chip 单源刷新）：清零后立即发请求 */
  assert.equal(x.client.refreshSource("minimax"), true);
  assert.equal(st().consecutiveFails, 0);
  assert.equal(st().circuitUntil, 0);
  assert.equal(mm().circuitOpen, false);
  assert.equal(x.calls[x.calls.length - 1].auth, "Bearer k1", "请求已立刻发出");
  netFail(x.calls[x.calls.length - 1]); await flush();
  assert.equal(st().consecutiveFails, 1, "手动重试仍失败：从 1 次重新计数，不延续熔断档位");
  assert.equal(st().circuitUntil, 0);
  await failUntilOpen();
  /* refresh()（tick(true)）：全部活动源强制刷新，同样绕过熔断 */
  const beforeRefresh = x.calls.length;
  assert.equal(x.client.refresh(), true);
  assert.equal(x.calls.length, beforeRefresh + 1);
  assert.equal(st().consecutiveFails, 0);
  assert.equal(st().circuitUntil, 0);
  netFail(x.calls[x.calls.length - 1]); await flush();
  await failUntilOpen();
  /* 凭据事件但 key 未变：仍熔断、零请求 */
  const before = x.calls.length;
  x.client.credentialsChanged(); x.client.tick();
  assert.equal(x.calls.length, before);
  assert.equal(mm().circuitOpen, true, "指纹未变不解冻");
  /* 换 key：指纹变化立即清零并发请求 */
  secrets.sources.minimax.apiKey = "k2";
  x.client.credentialsChanged();
  assert.equal(x.client.tick(), 1);
  assert.equal(x.calls.length, before + 1, "换 key 立即解冻并发请求");
  assert.equal(x.calls[before].auth, "Bearer k2");
  assert.equal(st().consecutiveFails, 0);
  assert.equal(st().circuitUntil, 0);
  assert.equal(mm().circuitOpen, false);
});

/* ---------- §2 强隔离 ---------- */

test("strong isolation: a source that throws synchronously fails alone; other sources keep their rounds; nothing propagates", async () => {
  const x = mk({ env: { DEEPSEEK_API_KEY: "ds", SILICONFLOW_API_KEY: "sf" }, notify: true });
  const A = adapterOf(x, "deepseek");
  const sa = () => stOf(x, "deepseek"), sb = () => stOf(x, "siliconflow");
  const callsOf = (part) => x.calls.filter((c) => c.url.includes(part));
  const origResolve = A.resolveCred;
  A.resolveCred = () => { throw new Error("boom sk-secret-123"); };
  try {
    assert.doesNotThrow(() => x.client.tick());
    const updatesAfterFirst = x.counter.updates;
    assert.equal(callsOf("siliconflow.cn").length, 1, "源 B 同一轮照常发起请求");
    assert.equal(callsOf("deepseek.com").length, 0);
    assert.equal(sa().status, "network_error");
    assert.equal(sa().consecutiveFails, 1, "记一次 network_error");
    assert.equal(sa().lastError, "internal error", "异常原文不进状态");
    assert.equal(x.client.view().sources.deepseek.tier, "experimental");
    /* 未到期的重评（view / sourcesConfig / tick）：不外抛、不累加、不通知 */
    for (let i = 0; i < 5; i++) {
      x.client.view(); x.client.sourcesConfig();
      assert.equal(x.client.tick(), 0);
    }
    assert.equal(sa().consecutiveFails, 1);
    assert.equal(x.counter.updates, updatesAfterFirst);
    assert.ok(!JSON.stringify([x.client.view(), x.client.sourcesConfig()]).includes("sk-secret-123"), "异常原文不出现在任何输出");
    /* 到期的那次尝试才再计一次，且 tick 循环后补一次通知；三次后熔断 */
    for (let i = 0; i < 2; i++) {
      x.clock.t = sa().nextAt;
      const updates = x.counter.updates;
      assert.equal(x.client.tick(), 0);
      assert.equal(sa().consecutiveFails, 2 + i);
      assert.equal(x.counter.updates, updates + 1, "隔离结算补一次通知");
    }
    assert.equal(x.client.view().sources.deepseek.circuitOpen, true);
    /* A 熔断期间 B 的轮次不受影响：B 的 TTL 到期照常重查 */
    okSf(callsOf("siliconflow.cn")[0]); await flush();
    assert.equal(sb().status, "ok");
    x.clock.t = sb().nextAt;
    assert.equal(x.client.tick(), 1);
    assert.equal(callsOf("siliconflow.cn").length, 2, "A 熔断不拖慢 B");
    assert.equal(callsOf("deepseek.com").length, 0, "A 熔断期内零请求");
    /* 手动刷新抛错源：不外抛；强制刷新先清零，再把本次抛错记为一次失败 */
    assert.doesNotThrow(() => x.client.refreshSource("deepseek"));
    assert.equal(sa().consecutiveFails, 1);
    assert.equal(sa().circuitUntil, 0);
    assert.equal(x.client.refreshSource("nosuch"), false);
    assert.doesNotThrow(() => x.client.tick(true));
    assert.equal(sa().consecutiveFails, 1);
    assert.equal(sa().circuitUntil, 0);
  } finally { A.resolveCred = origResolve; }

  /* fetchOne 同步抛错：经 startFetch 的 catch 结算为 network_error，只记到该源 */
  const y = mk({ env: { DEEPSEEK_API_KEY: "ds", SILICONFLOW_API_KEY: "sf" } });
  const origFetch = A.fetchOne;
  A.fetchOne = () => { throw new Error("boom in fetchOne"); };
  try {
    assert.doesNotThrow(() => y.client.tick());
    await flush();
    assert.equal(stOf(y, "deepseek").status, "network_error");
    assert.equal(stOf(y, "deepseek").consecutiveFails, 1);
    assert.equal(y.calls.filter((c) => c.url.includes("siliconflow.cn")).length, 1, "源 B 同一轮照常发起请求");
    assert.equal(y.calls.filter((c) => c.url.includes("deepseek.com")).length, 0);
  } finally { A.fetchOne = origFetch; }
});

test("strong isolation x circuit: a synchronous throw while the circuit is open is not an attempt (no escalation); the probe at expiry and a manual retry each count once", async () => {
  const x = mk({ env: { DEEPSEEK_API_KEY: "ds" }, notify: true });
  const A = adapterOf(x, "deepseek");
  const sa = () => stOf(x, "deepseek");
  const ds = () => x.client.view().sources.deepseek;
  const dsCalls = () => x.calls.filter((c) => c.url.includes("deepseek.com")).length;
  /* 先以真实请求失败熔断（15 分钟） */
  for (let i = 0; i < 3; i++) {
    if (i) x.clock.t = sa().nextAt;
    await round(x, netFail);
  }
  assert.equal(ds().circuitOpen, true);
  const until = sa().circuitUntil;
  /* 此后 resolveCred 同步抛错：凭据/配置事件把熔断中的源 nextAt 置 0，重评与 tick 两条路径都先撞上抛错 */
  const origResolve = A.resolveCred;
  A.resolveCred = () => { throw new Error("boom sk-secret-123"); };
  try {
    for (const dt of [10 * MIN, MIN, 1000]) {
      x.clock.t = until - dt;
      x.client.credentialsChanged();
      assert.equal(sa().nextAt, 0, "凭据事件唤醒熔断中的源");
      assert.doesNotThrow(() => { x.client.view(); x.client.sourcesConfig(); });   // 重评路径
      assert.equal(x.client.tick(), 0);                                            // tick 路径
      assert.equal(sa().consecutiveFails, 3, "熔断期内的同步抛错不结算、不升档");
      assert.equal(sa().circuitUntil, until, "到期时刻不变");
      assert.equal(sa().nextAt, until, "按熔断门同款拦回");
      assert.equal(ds().circuitOpen, true);
    }
    assert.equal(dsCalls(), 3, "熔断期内零请求");
    /* 到期后的那次探测才算尝试：结算一次并升档重开（15 分 → 1 小时），文案固定、异常原文不外泄 */
    x.clock.t = until;
    assert.equal(x.client.tick(), 0);
    assert.equal(sa().consecutiveFails, 4);
    assert.equal(sa().circuitUntil, until + HOUR);
    assert.equal(sa().lastError, "internal error");
    assert.ok(!JSON.stringify([x.client.view(), x.client.sourcesConfig()]).includes("sk-secret-123"));
    /* 手动重试（⚙「立即重试」）：先清零熔断，抛错记一次失败，不延续档位 */
    assert.doesNotThrow(() => x.client.refreshSource("deepseek"));
    assert.deepEqual([sa().consecutiveFails, sa().circuitUntil, ds().circuitOpen], [1, 0, false]);
    /* 再次熔断后的无参 refresh()（tick(true)）：重评路径不抢跑，整轮只记一次 */
    for (let i = 0; i < 2; i++) {
      x.clock.t = sa().nextAt;
      assert.equal(x.client.tick(), 0);
    }
    assert.equal(sa().consecutiveFails, 3);
    assert.equal(ds().circuitOpen, true);
    x.client.credentialsChanged();
    assert.equal(x.client.refresh(), false);
    assert.deepEqual([sa().consecutiveFails, sa().circuitUntil, ds().circuitOpen], [1, 0, false]);
    assert.equal(dsCalls(), 3, "全程对抛错源零请求");
  } finally { A.resolveCred = origResolve; x.client.dispose(); }
});

test("sourcesConfig() reports the circuit when any account of the adapter is open, not only the representative state", async () => {
  /* 两个 provider_config 供应商都命中 deepseek：账户复合源 deepseek:ds1 / deepseek:ds2 各持独立状态 */
  const x = mk({ cfgEntries: [["ds1", "https://api.deepseek.com/v1", "k1"], ["ds2", "https://api.deepseek.com/v1", "k2"],
    ["ds3", "https://api.deepseek.com/v1", "k3"]] });
  const row = () => x.client.sourcesConfig().find((s) => s.id === "deepseek");
  const src = (id) => x.client.view().sources[id];
  x.client.noteProvider("ds1");
  for (let i = 0; i < 3; i++) {
    if (i) x.clock.t = stOf(x, "deepseek:ds1").nextAt;
    await round(x, netFail);
  }
  assert.equal(src("deepseek:ds1").circuitOpen, true);
  const until = stOf(x, "deepseek:ds1").circuitUntil;
  assert.deepEqual([row().circuitOpen, row().circuitUntil, row().consecutiveFails], [true, until, 3]);
  /* 切到第二个账户并成功：代表状态换成 ok 的 ds2，ds1 的熔断不能被它盖住 */
  x.client.noteProvider("ds2");
  await round(x, okDs);
  assert.equal(x.client.view().active, "deepseek:ds2");
  assert.deepEqual([src("deepseek:ds2").status, src("deepseek:ds2").circuitOpen], ["ok", false]);
  assert.equal(src("deepseek:ds1").circuitOpen, true, "离开活动集合的账户源保留 TTL 内的缓存与熔断状态");
  assert.equal(row().status, "ok", "状态区仍取代表状态");
  assert.deepEqual([row().circuitOpen, row().circuitUntil, row().consecutiveFails], [true, until, 3], "面板这一行照常出熔断提示");
  /* 第三个账户随后也熔断（到期更晚）：取到期最晚的那个，提示写的是全部恢复的时间 */
  x.client.noteProvider("ds3");
  for (let i = 0; i < 3; i++) {
    if (i) x.clock.t = stOf(x, "deepseek:ds3").nextAt;
    await round(x, netFail);
  }
  assert.ok(stOf(x, "deepseek:ds3").circuitUntil > until);
  assert.deepEqual([row().circuitOpen, row().circuitUntil], [true, stOf(x, "deepseek:ds3").circuitUntil], "多个账户同时熔断时取到期最晚的");
  /* 「立即重试」刷新该厂商各账户：熔断的两个与 ok 的那个都被清零并发请求 */
  const before = x.calls.length;
  assert.equal(x.client.refreshSource("deepseek"), true);
  assert.equal(x.calls.length, before + 3);
  assert.deepEqual([stOf(x, "deepseek:ds1").consecutiveFails, stOf(x, "deepseek:ds1").circuitUntil], [0, 0]);
  assert.deepEqual([row().circuitOpen, row().circuitUntil, row().consecutiveFails], [false, 0, 0]);
  x.calls.slice(before).forEach(okDs);
  await flush();
  assert.deepEqual([src("deepseek:ds1").status, src("deepseek:ds2").status, src("deepseek:ds3").status], ["ok", "ok", "ok"]);
  x.client.dispose();
});

test("circuit state resets when the source is revoked or its context changes", async () => {
  const secrets = { sources: { minimax: { enabled: true, apiKey: "k1" } } };
  const x = mk({ secrets });
  const st = () => stOf(x, "minimax");
  const mm = () => x.client.view().sources.minimax;
  for (let i = 0; i < 3; i++) {
    if (i) x.clock.t = st().nextAt;
    await round(x, netFail);
  }
  assert.equal(mm().circuitOpen, true);
  /* 显式关闭 → deactivateSource 清零 */
  secrets.sources.minimax.enabled = false;
  x.client.credentialsChanged();
  assert.deepEqual([mm().status, mm().circuitOpen, mm().consecutiveFails, mm().circuitUntil], ["disabled", false, 0, 0]);
  /* 重新打开：立即查询，不延续熔断 */
  secrets.sources.minimax.enabled = true;
  x.client.credentialsChanged();
  assert.equal(x.client.tick(), 1);
  assert.equal(st().consecutiveFails, 0);
  assert.equal(st().circuitUntil, 0);

  /* 身份切换（rememberProvider 的 context 变化）清零：同一 providerId 换 key */
  const entries = [["mm", "https://api.minimax.io/v1", "k1"]];
  const y = mk({ cfgEntries: entries });
  y.client.noteProvider("mm");
  const ys = () => stOf(y, "minimax:mm");
  for (let i = 0; i < 3; i++) {
    if (i) y.clock.t = ys().nextAt;
    await round(y, netFail);
  }
  assert.equal(y.client.view().sources["minimax:mm"].circuitOpen, true);
  entries[0][2] = "k2";
  y.client.credentialsChanged();
  assert.equal(ys().consecutiveFails, 0, "context 变化即清零（尚未 tick）");
  assert.equal(ys().circuitUntil, 0);
  assert.equal(ys().nextAt, 0);
  assert.equal(y.client.tick(), 1);
  assert.equal(y.calls[y.calls.length - 1].auth, "Bearer k2");
});
