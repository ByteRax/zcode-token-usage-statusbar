const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const path = require("path");
const { spawnSync } = require("node:child_process");

const Q = require(path.join(__dirname, "..", "quota-client.cjs"));

/* 周期引擎（A03 P1）：CAP-01~05 能力矩阵、PER-01~06 周期语义、默认选中/排序、代际令牌。
 * 夹具形状均取自 p0/A01-adapter-matrix 登记的测试位置；全部离线纯驱动，零网络。 */

const H = 3600 * 1000, D = 86400 * 1000;
const T0 = Date.parse("2026-12-09T04:00:00Z");   // 周三 12:00（UTC+8 本地）：固定观测锚

function build(adapterId, entry, now, extra) {
  return Q.buildModelUsagePeriods(Object.assign(
    { sourceId: adapterId, adapterId: adapterId, entry: entry, now: now == null ? T0 : now }, extra || {}));
}
function wrap(normalized) { return Object.assign({ status: "ok" }, normalized); }
function byId(mu, id) { return mu.periods.find((p) => p.id === id) || null; }
function ids(mu) { return mu.periods.map((p) => p.id); }

/* ---------- 夹具：23 个 adapter id 的归一化条目（形状对回 A01 矩阵 fixture 列） ---------- */
const CAP = {};
function reg(id, entry) { CAP[id] = entry; }

reg("bigmodel", wrap(Q.normalizeQuotaBody({ code: 200, success: true, data: { level: "max", limits: [
  { type: "TIME_LIMIT", unit: 5, usage: 4000, currentValue: 0, percentage: 0, nextResetTime: (T0 + 18 * D) / 1000 },   // tools：永不产 Tab
  { type: "TOKENS_LIMIT", unit: 3, percentage: 3, nextResetTime: (T0 + 2 * H) / 1000 },
  { type: "TOKENS_LIMIT", unit: 6, percentage: 40, nextResetTime: (T0 + 3 * D) / 1000 },
] } })));
reg("zai", wrap(Q.normalizeQuotaBody({ code: 200, success: true, data: { level: "max", limits: [
  { type: "TOKENS_LIMIT", unit: 3, percentage: 5, nextResetTime: (T0 + 2 * H) / 1000 },
  { type: "TOKENS_LIMIT", unit: 6, percentage: 50, nextResetTime: (T0 + 3 * D) / 1000 },
] } })));
reg("bigmodel-team", CAP.bigmodel);
reg("zai-team", CAP.zai);
reg("zcode-start", wrap(Q.normalizeZcodeStartBalance({ code: 0, success: true, data: {
  server_time: T0 / 1000,
  plans: [{ plan_id: "p1", name: "ZCode 1024 Dev Day", priority: 101, status: "active",
    starts_at: (T0 - 10 * D) / 1000, ends_at: (T0 + 20 * D) / 1000 }],
  balances: [{ bucket_id: "b1", plan_id: "p1", show_name: "GLM-5.3-Flash", meter: "model_usage",
    total_units: 300000000, used_units: 41486791, expires_at: (T0 + 20 * D) / 1000 },
    { bucket_id: "b2", plan_id: "p1", show_name: "GLM-5.3", meter: "model_usage",
    total_units: 200000000, used_units: 4974987, expires_at: (T0 + 5 * D) / 1000 }],
} }, T0)));
function resetsOnly(windows) { return wrap({ windows: windows }); }
reg("minimax", resetsOnly({
  fiveHour: { percent: 12.5, resetsAt: (T0 + 2 * H) / 1000 },
  weekly: { percent: 3.4, resetsAt: (T0 + 3 * D) / 1000 },
}));
reg("kimi", wrap({ windows: {
  fiveHour: { percent: 21.3, resetsAt: (T0 + 2 * H) / 1000, durationMs: 300 * 60000 },
  weekly: { percent: 8.1, resetsAt: (T0 + 3 * D) / 1000, durationMs: 10080 * 60000 },
  monthly: { percent: 44.0, resetsAt: null },   // usages 占比窗：月窗未定长且无起点
} }));
reg("commandcode", resetsOnly({
  fiveHour: { percent: 9, resetsAt: (T0 + 2 * H) / 1000 },
  weekly: { percent: 15, resetsAt: (T0 + 3 * D) / 1000 },
  monthly: { percent: 60, resetsAt: (T0 + 20 * D) / 1000 },
}));
reg("cline", resetsOnly({ fiveHour: { percent: 2, resetsAt: (T0 + 2 * H) / 1000 },
  weekly: { percent: 7, resetsAt: (T0 + 3 * D) / 1000 }, monthly: { percent: 12, resetsAt: (T0 + 20 * D) / 1000 } }));
reg("anthropic", resetsOnly({ fiveHour: { percent: 33, resetsAt: (T0 + 2 * H) / 1000 },
  weekly: { percent: 66, resetsAt: (T0 + 3 * D) / 1000 } }));
reg("qianwen", resetsOnly({ daily: { percent: 4, resetsAt: (T0 + 20 * H) / 1000 },
  weekly: { percent: 18, resetsAt: (T0 + 3 * D) / 1000 }, monthly: { percent: 27, resetsAt: (T0 + 20 * D) / 1000 } }));
function balanceEntry(currency) { return wrap({ kind: "balance", balance: { amount: 12.5, currency: currency || "CNY" } }); }
reg("deepseek", balanceEntry("CNY"));
reg("openrouter", balanceEntry("USD"));
reg("siliconflow", balanceEntry("USD"));
reg("mimo", resetsOnly({ monthly: { percent: 55.5, resetsAt: "2026-12-31 23:00:00 +08:00" },
  compensation: { percent: 10, resetsAt: null } }));   // compensation 非额度窗键，引擎天然忽略
reg("volcano", resetsOnly({ fiveHour: { percent: 31, resetsAt: (T0 + 2 * H) / 1000 },
  weekly: { percent: 8, resetsAt: (T0 + 3 * D) / 1000 }, monthly: { percent: 22, resetsAt: (T0 + 20 * D) / 1000 } }));
reg("scnet", wrap({ windows: { monthly: { percent: 30, resetsAt: (T0 + 20 * D) / 1000 } },
  ledger: { used: 30, total: 100, source: "estimate" } }));
reg("opencode", wrap({ kind: "plan", windows: {   // console meters 形状（tests/opencode-quota.test.cjs:93 归一化后）
  fiveHour: { percent: 0.67, resetsAt: "2026-12-09T09:00:00.000Z", startsAt: "2026-12-09T04:00:00.000Z",
    used: 0.08, total: 12, remaining: 11.92, currency: "USD" },
  weekly: { percent: 2.27, resetsAt: "2026-12-16T00:00:00.000Z", startsAt: "2026-12-09T00:00:00.000Z",
    used: 0.68, total: 30, remaining: 29.32, currency: "USD" },
  monthly: { percent: 1.14, resetsAt: "2026-12-29T16:50:08.000Z", used: 0.68, total: 60, remaining: 59.32, currency: "USD" },
} }));
reg("r4", wrap(Q.normalizeR4({ limit_usd: "20", spent_usd: "5", held_usd: "1", remaining_usd: "14" },
  { plan: { package_name: "Pro", total_usd: "100", remaining_usd: "60", expires_at: (T0 + 20 * D) / 1000,
    limit_windows: [
      { duration_seconds: 18000, ceiling_usd: 10, consumed_usd: 2, resets_at: (T0 + 2 * H) / 1000 },
      { duration_seconds: 691200, ceiling_usd: 40, consumed_usd: 4, resets_at: (T0 + 5 * D) / 1000 },
    ] }, wallet: { balance_usd: "3" } })));
reg("ollama", resetsOnly({ fiveHour: { percent: 40, resetsAt: (T0 + 2 * H) / 1000 },
  weekly: { percent: 10, resetsAt: (T0 + 3 * D) / 1000 } }));
reg("magpie", wrap(Q.normalizeMagpie({ data: [{ provider: "r4coder", name: "R4 Coder", plan: "Code Pro +4",
  windows: [
    { name: "5 hours", used: 10, resetsAt: (T0 + 2 * H) / 1000 },
    { name: "7 days", used: 20, resetsAt: (T0 + 3 * D) / 1000 },
    { name: "30 days", used: 40, resetsAt: (T0 + 20 * D) / 1000 },
  ] }] }, "r4coder/deepseek-v4.1-flash")));
reg("stepfun", wrap({ windows: { monthly: { percent: 30, resetsAt: null } },   // resets_at_ms 缺失不拿到期冒充
  plan: { productName: "Pro", validEnd: "2026-12-20" } }));
reg("custom", wrap(Q.normalizeSub2api({ isValid: true, mode: "quota", unit: "USD",
  quota: { limit: 100, used: 20, remaining: 80, unit: "USD" },
  rate_limits: [
    { window: "5h", limit: 10, used: 1, remaining: 9, unit: "USD", reset_at: (T0 + 2 * H) / 1000 },
    { window: "1d", limit: 50, used: 5, remaining: 45, unit: "USD" },
  ] })));

/* ---------- CAP-01：23 个 adapter id 逐个能力/降级，未知/实验性不冒充 confirmed ---------- */
test("CAP-01: capability table covers 23 adapter ids and engine output matches declared capability", () => {
  const table = Q.modelUsageCapabilities();
  assert.equal(table.length, 23);
  assert.equal(new Set(table.map((c) => c.id)).size, 23, "adapter id 无重复");
  for (const c of table) {
    const entry = CAP[c.id];
    assert.ok(entry, c.id + " 缺夹具");
    const mu = build(c.id, entry);
    if (c.unavailable) {
      assert.equal(mu.statsAvailable, false, c.id + " 应不可用");
      assert.equal(mu.statsUnavailableReason, c.unavailable);
      assert.deepEqual(mu.periods, []);
      assert.equal(mu.defaultId, null);
      continue;
    }
    assert.equal(mu.statsAvailable, true, c.id + " 应可用");
    assert.equal(mu.statsUnavailableReason, null);
    assert.ok(mu.periods.length > 0, c.id + " 至少一个周期");
    for (const p of mu.periods) {
      assert.ok(c.ids.includes(p.id), c.id + " descriptor " + p.id + " 未登记于能力表");
      if (!c.confirmed.includes(p.id)) {
        assert.notEqual(p.exactness, "confirmed", c.id + " 的 " + p.id + " 不得冒充 confirmed");
        assert.notEqual(p.link, "confirmed", c.id + " 的 " + p.id + " 不得冒充 confirmed 关联");
      }
      assert.ok(p.evidence && typeof p.evidence.method === "string" && p.evidence.observedAtMs === mu.asOfMs,
        c.id + " 的 " + p.id + " 证据不完整");
    }
    if (mu.defaultId != null) assert.ok(c.ids.includes(mu.defaultId), c.id + " 默认选中未登记");
  }
});

/* ---------- CAP-02：sub2api 五 mode → 真实 runtime kind；混合形态 ---------- */
test("CAP-02: sub2api five modes map to runtime kinds and the engine follows the window shape", () => {
  const bal = Q.normalizeSub2api({ isValid: true, mode: "balance", unit: "USD", remaining: 5 });
  assert.equal(bal.kind, "balance");
  const unb = Q.normalizeSub2api({ isValid: true, mode: "unrestricted", unit: "USD", balance: 7 });
  assert.equal(unb.kind, "balance");
  for (const b of [bal, unb]) {
    const mu = build("custom", wrap(b));
    assert.deepEqual(ids(mu).sort(), ["all", "thisMonth", "today"], "无窗口 → 纯本地 Tab");
    assert.equal(mu.defaultId, "thisMonth");
  }
  const sub = Q.normalizeSub2api({ isValid: true, mode: "subscription", unit: "USD",
    subscription: { daily_limit_usd: 100, daily_usage_usd: 33, weekly_limit_usd: 250, weekly_usage_usd: 46,
      monthly_limit_usd: 1000, monthly_usage_usd: 69 } });
  assert.equal(sub.kind, "plan");
  const subMu = build("custom", wrap(sub));
  assert.deepEqual(ids(subMu), ["recent24h", "recent7d", "recent30d"], "订阅三窗无 reset → 本地近似");
  const quota = Q.normalizeSub2api({ isValid: true, mode: "quota_limited",
    quota: { limit: 100, used: 20, remaining: 80 },
    rate_limits: [{ window: "7d", limit: 50, used: 5, remaining: 45 }] });
  assert.equal(quota.kind, "plan");
  const quotaMu = build("custom", wrap(quota));
  assert.deepEqual(ids(quotaMu), ["recent7d"], "quota_limited 只出 rate_limits 窗");
  const mixed = Q.normalizeSub2api({ isValid: true, mode: "unrestricted", unit: "USD", balance: 7,   // 混合形态：static balance ≠ runtime plan
    subscription: { daily_limit_usd: 100, daily_usage_usd: 33 } });
  assert.equal(mixed.kind, "plan", "unrestricted+subscription 运行时是 plan");
  assert.ok(build("custom", wrap(mixed)).periods.length > 0);
});

/* ---------- CAP-03：OpenCode console（startsAt → confirmed）与 public 回退（占位不造窗） ---------- */
test("CAP-03: opencode console startsAt gives confirmed windows; public placeholder reset never fabricates one", () => {
  const mu = build("opencode", CAP.opencode);
  const five = byId(mu, "fiveHour"), week = byId(mu, "weekly");
  assert.equal(five.exactness, "confirmed");
  assert.equal(five.startAtMs, Date.parse("2026-12-09T04:00:00.000Z"));
  assert.equal(five.endAtMs, Date.parse("2026-12-09T09:00:00.000Z"));
  assert.equal(five.evidence.method, "startsAt(response)");
  assert.equal(week.exactness, "confirmed");
  assert.equal(byId(mu, "recent30d").exactness, "approximate", "month 无 startsAt → 本地近似");
  const pub = build("opencode", wrap({ windows: {
    fiveHour: { percent: 0, resetsAt: null }, weekly: { percent: 62, resetsAt: "2026-12-16T00:00:00.000Z" } } }));
  const p5 = byId(pub, "recent5h");
  assert.ok(p5, "percent=0 占位 reset：保留行位但只给本地近似");
  assert.notEqual(p5.exactness, "confirmed");
  assert.equal(p5.startAtMs, pub.asOfMs - 5 * H);
  assert.equal(byId(pub, "recent7d").exactness, "approximate");
});

/* ---------- CAP-04：R4 durationMs → confirmed；DeepSeek → 本地 Tab；SCNet → 本地 Tab ---------- */
test("CAP-04: r4 durationMs confirms fixed windows; deepseek/scnet degrade to local tabs", () => {
  const mu = build("r4", CAP.r4);
  const five = byId(mu, "fiveHour");
  assert.equal(five.exactness, "confirmed");
  assert.equal(five.durationMs, 5 * H);
  assert.equal(five.startAtMs, (T0 + 2 * H) - 5 * H);
  assert.equal(byId(mu, "weekly").exactness, "confirmed");
  assert.equal(byId(mu, "localSince").link, "approximate", "plan 到期池 → 本地无界近似");
  assert.equal(byId(mu, "keyLifetime"), null, "keyLifetime 本轮不产出（§8 留位）");
  const ds = build("deepseek", CAP.deepseek);
  assert.deepEqual(ids(ds).sort(), ["all", "thisMonth", "today"]);
  assert.equal(ds.defaultId, "thisMonth");
  const sc = build("scnet", CAP.scnet);
  assert.deepEqual(ids(sc).sort(), ["all", "thisMonth", "today"], "本地估算不当官方账单");
  assert.equal(sc.periods.every((p) => !p.link), true, "SCNet 不出官方关联 Tab");
});

/* ---------- CAP-05：BigModel/Z.ai 周期语义；5 小时窗不得 confirmed ---------- */
test("CAP-05: bigmodel weekly confirmed via docs, fiveHour never confirmed; zcode-start/minimax degrade", () => {
  const bm = build("bigmodel", CAP.bigmodel);
  const wk = byId(bm, "weekly");
  assert.equal(wk.exactness, "confirmed");
  assert.equal(wk.evidence.method, "resetAt-7d(docs.z.ai/devpack/overview)");
  assert.equal(wk.startAtMs, (T0 + 3 * D) - 7 * D);
  assert.equal(byId(bm, "recent5h").exactness, "approximate", "5 小时按消耗量滚动恢复，不 confirmed");
  assert.equal(byId(bm, "fiveHour"), null, "bigmodel 不产 fiveHour confirmed Tab");
  assert.equal(byId(bm, "subscription"), null, "无订阅元数据不出订阅 Tab");
  const unclassifiedOnly = wrap(Q.normalizeQuotaBody({ code: 200, success: true, data: { level: "max", limits: [
    { type: "TOKENS_LIMIT", percentage: 9, nextResetTime: (T0 + 3 * D) / 1000 }] } }));
  assert.deepEqual(ids(build("zai", unclassifiedOnly)), ["recent5h"], "单个 unclassified 行只落 fiveHour 位");
  assert.equal(byId(build("zai", unclassifiedOnly), "recent5h").exactness, "approximate",
    "unclassified 兜底（classified=false）不冒充官方 7 天窗");
  const zs = build("zcode-start", CAP["zcode-start"]);
  assert.deepEqual(ids(zs), ["localSince"], "权益池只有到期 → 单个本地 Tab");
  assert.equal(byId(zs, "localSince").link, "approximate");
  assert.equal(byId(zs, "subscription"), null);
  const mm = build("minimax", CAP.minimax);
  assert.deepEqual(ids(mm), ["recent5h", "recent7d"]);
  const km = build("kimi", CAP.kimi);
  assert.equal(byId(km, "fiveHour").exactness, "confirmed", "kimi limits 链窗长协议确认（§2.2 A.2）");
  assert.equal(byId(km, "recent30d").exactness, "approximate", "kimi 月窗未定长 → 近似");
});

/* ---------- PER-01：固定窗半开区间 [start,end) 四边界 ---------- */
test("PER-01: fixed window boundary instants follow the half-open interval", () => {
  const entry = CAP.bigmodel;
  const end = T0 + 3 * D, start = end - 7 * D;
  const before = build("bigmodel", entry, start - 1);
  assert.equal(byId(before, "weekly"), null, "start−1ms：7 天口径与观测不符 → 回退，无 weekly 固定窗");
  assert.equal(byId(before, "recent7d").exactness, "approximate");
  const atStart = build("bigmodel", entry, start);
  const w1 = byId(atStart, "weekly");
  assert.equal(w1.available, true);
  assert.equal(w1.instanceId, "weekly:" + start + "-" + end);
  const inside = build("bigmodel", entry, end - 1);
  const w2 = byId(inside, "weekly");
  assert.equal(w2.available, true);
  assert.equal(w2.startAtMs, start);
  assert.equal(w2.endAtMs, end);
  const atEnd = build("bigmodel", entry, end);
  const w3 = byId(atEnd, "weekly");
  assert.equal(w3.available, false, "end 时刻：半开右沿已过期");
  assert.equal(w3.reason, "awaiting_refresh");
  assert.equal(w3.instanceId, w1.instanceId, "保留 Tab 位，instance 不变");
});

/* ---------- PER-02：滚动回退跨 5 分钟桶换 instanceId（零新增请求） ---------- */
test("PER-02: rolling fallback instance rotates with the 5-minute bucket without any new request", () => {
  const entry = CAP.minimax;
  const b1 = build("minimax", entry, T0);
  const b2 = build("minimax", entry, T0 + 300000);
  const b3 = build("minimax", entry, T0 + 300000 - 1);
  const r1 = byId(b1, "recent5h"), r2 = byId(b2, "recent5h"), r3 = byId(b3, "recent5h");
  assert.notEqual(r1.instanceId, r2.instanceId, "跨桶即换");
  assert.equal(r1.instanceId, r3.instanceId, "桶内不换");
  assert.equal(r2.instanceId, "recent5h:" + Math.floor((T0 + 300000) / 300000));
  assert.equal(r1.startAtMs, T0 - 5 * H);
  assert.equal(r2.startAtMs, T0 + 300000 - 5 * H);
});

/* ---------- PER-03：5 小时 reset 只换短窗 instance，周窗不变 ---------- */
test("PER-03: a five-hour reset rotates only the short window instance, weekly stays", () => {
  const entryBefore = wrap({ windows: {
    fiveHour: { percent: 21.3, resetsAt: (T0 + 5 * H) / 1000, durationMs: 300 * 60000 },   // 旧窗 [T0, T0+5h)
    weekly: { percent: 8.1, resetsAt: (T0 + 3 * D) / 1000, durationMs: 10080 * 60000 },
  } });
  const entryAfter = wrap({ windows: {
    fiveHour: { percent: 2.0, resetsAt: (T0 + 10 * H) / 1000, durationMs: 300 * 60000 },   // 刷新后的新窗 [T0+5h, T0+10h)
    weekly: { percent: 8.1, resetsAt: (T0 + 3 * D) / 1000, durationMs: 10080 * 60000 },
  } });
  const b1 = build("kimi", entryBefore, T0 + H);
  const b2 = build("kimi", entryAfter, T0 + 6 * H);
  assert.notEqual(byId(b1, "fiveHour").instanceId, byId(b2, "fiveHour").instanceId, "5h reset 换短窗 instance");
  assert.equal(byId(b1, "weekly").instanceId, byId(b2, "weekly").instanceId, "周窗 instance 不变");
  assert.equal(byId(b1, "fiveHour").id, byId(b2, "fiveHour").id, "换 instance 不换类型 id");
});

/* ---------- PER-04：周/月/闰年/跨年/服务端时区不硬套本地 ---------- */
test("PER-04: server calendar (Asia/Shanghai), leap year and month boundaries are not hardcoded to local rules", () => {
  const NOW = Date.parse("2028-02-15T04:00:00Z");
  const plan = Q.normalizeSubscriptionPlan({ success: true, data: [{ status: "VALID", inCurrentPeriod: true,
    productName: "GLM Coding Pro", version: "V1",
    valid: "2028-02-01 10:00 ~ 2028-03-01 10:00",
    currentRenewTime: "2028-02-01", nextRenewTime: "2028-03-01", autoRenew: 1 }] }, NOW);
  const s = Date.parse("2028-02-01T00:00:00+08:00");
  const e = Date.parse("2028-03-02T00:00:00+08:00");   // 纯日期续费日覆盖整个服务端日：次日 00:00（Asia/Shanghai）才切换
  assert.equal(plan.validStartMs, s, "闰年前跨月账期起点=服务端日 00:00（Asia/Shanghai）");
  assert.equal(plan.renewBoundaryMs, e);
  const entry = Object.assign({ status: "ok" }, { plan: plan, windows: CAP.bigmodel.windows });   // 真实帧恒带窗口行
  const mu = build("bigmodel", entry, NOW);
  const sub = byId(mu, "subscription");
  assert.ok(sub, "两端俱备且含当前时刻 → 订阅 Tab");
  assert.equal(sub.kind, "subscription");
  assert.equal(sub.startAtMs, s);
  assert.equal(sub.endAtMs, e);
  assert.equal(sub.timeZone, "Asia/Shanghai");
  assert.equal(sub.instanceId, "subscription:" + s + "-" + e);
  assert.equal(sub.evidence.method, "subscription-plan");
  const futureSub = Object.assign({ status: "ok" }, { plan: Object.assign({}, plan, { validStartMs: NOW + D }), windows: CAP.bigmodel.windows });
  assert.equal(byId(build("bigmodel", futureSub, NOW), "subscription"), null, "未来起点不出订阅 Tab");
  const pastSub = Object.assign({ status: "ok" }, { plan: Object.assign({}, plan, { renewBoundaryMs: NOW - 1 }), windows: CAP.bigmodel.windows });
  assert.equal(byId(build("bigmodel", pastSub, NOW), "subscription"), null, "过期订阅不出 Tab");
  /* 本机时区自然日/月（含闰月边界），与 UTC 硬套无关 */
  const local = build("deepseek", CAP.deepseek, Date.parse("2028-02-29T12:34:56"));
  const d = new Date(Date.parse("2028-02-29T12:34:56"));
  const todayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const monthEnd = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  assert.equal(byId(local, "today").startAtMs, todayStart);
  assert.equal(byId(local, "thisMonth").endAtMs, monthEnd, "闰年 2 月末跨到 3 月 1 日本地零点");
  assert.equal(byId(local, "all").startAtMs, null);
  assert.equal(byId(local, "all").instanceId, "all:" + Math.floor(local.asOfMs / 300000));
  /* BigModel weekly 起点=reset−7d（不硬套本地周一） */
  const bm = build("bigmodel", CAP.bigmodel);
  assert.equal(byId(bm, "weekly").startAtMs, (T0 + 3 * D) - 7 * D, "起点是 reset−7d，不是本地周一");
});

test("PER-04: DST — 本地日/月按真实时钟长度（23h/25h 切换日），固定服务端窗按绝对毫秒不受本地夏令时影响", () => {
  const kimi = wrap({ windows: {
    fiveHour: { percent: 21.3, resetsAt: Date.parse("2028-03-12T07:30:00Z") / 1000, durationMs: 300 * 60000 },   // 跨春令时切换瞬间 07:00Z
    weekly: { percent: 8.1, resetsAt: (Date.parse("2028-03-12T07:30:00Z") + 3 * D) / 1000, durationMs: 10080 * 60000 },
  } });
  const probes = [["spring", "2028-03-12T16:00:00Z"], ["fall", "2028-11-05T17:00:00Z"], ["norm", "2028-06-15T16:00:00Z"]];
  /* 子进程定 TZ：进程启动即生效（各平台一致），不改本测试进程的时区 */
  const script = `
    const Q = require(${JSON.stringify(path.join(__dirname, "..", "quota-client.cjs"))});
    const by = (m, id) => m.periods.find((p) => p.id === id) || null;
    const mu = (adapterId, entry, now) => Q.buildModelUsagePeriods({ sourceId: adapterId, adapterId, entry, now });
    const out = { offset: new Date(Date.parse("2028-03-12T16:00:00Z")).getTimezoneOffset(), local: {}, fixed: {} };
    for (const [k, iso] of ${JSON.stringify(probes)}) {
      const m = mu("deepseek", ${JSON.stringify(CAP.deepseek)}, Date.parse(iso));
      out.local[k] = {};
      for (const id of ["today", "thisMonth"]) { const p = by(m, id); out.local[k][id] = [p.startAtMs, p.endAtMs, p.instanceId]; }
    }
    const fx = mu("kimi", ${JSON.stringify(kimi)}, Date.parse("2028-03-12T06:00:00Z"));
    for (const id of ["fiveHour", "weekly"]) { const p = by(fx, id); out.fixed[id] = [p.startAtMs, p.endAtMs, p.durationMs, p.exactness]; }
    process.stdout.write(JSON.stringify(out));
  `;
  const child = spawnSync(process.execPath, ["-e", script], {
    env: Object.assign({}, process.env, { TZ: "America/New_York" }), encoding: "utf8", timeout: 60000 });
  assert.equal(child.status, 0, "子进程退出码 0：" + child.stderr);
  const out = JSON.parse(child.stdout);
  assert.equal(out.offset, 240, "前提自证：纽约 2028-03-12 中午为 UTC−4（时区未生效则此处红，不会空过）");
  const dur = (k, id) => out.local[k][id][1] - out.local[k][id][0];
  assert.equal(dur("spring", "today"), 23 * H, "春令时切换日的「今天」是 23 小时");
  assert.equal(dur("fall", "today"), 25 * H, "冬令时切换日的「今天」是 25 小时");
  assert.equal(dur("norm", "today"), 24 * H);
  assert.equal(dur("spring", "thisMonth"), 31 * D - H, "2028-03 = 31 天 − 1 小时");
  assert.equal(dur("fall", "thisMonth"), 30 * D + H, "2028-11 = 30 天 + 1 小时");
  assert.deepEqual(out.local.spring.today.slice(0, 2), [Date.parse("2028-03-12T05:00:00Z"), Date.parse("2028-03-13T04:00:00Z")], "本地零点：05:00Z(EST) → 次日 04:00Z(EDT)");
  assert.deepEqual(out.local.fall.today.slice(0, 2), [Date.parse("2028-11-05T04:00:00Z"), Date.parse("2028-11-06T05:00:00Z")], "本地零点：04:00Z(EDT) → 次日 05:00Z(EST)");
  assert.equal(out.local.spring.today[2], "today:" + Date.parse("2028-03-12T05:00:00Z") + "-" + Date.parse("2028-03-13T04:00:00Z"), "instanceId 随真实边界，不按 86400000 推");
  assert.deepEqual(out.fixed.fiveHour, [Date.parse("2028-03-12T02:30:00Z"), Date.parse("2028-03-12T07:30:00Z"), 300 * 60000, "confirmed"], "5h 固定窗跨切换瞬间：resetAt−durationMs 是绝对毫秒，窗长不伸缩");
  assert.deepEqual(out.fixed.weekly, [Date.parse("2028-03-08T07:30:00Z"), Date.parse("2028-03-15T07:30:00Z"), 10080 * 60000, "confirmed"], "周窗同理");
});

/* ---------- PER-05：未知起点/续费日/未来/过期/占位 → 不冒充当前官方窗 ---------- */
test("PER-05: unknown start, stale frames and placeholder resets degrade instead of impersonating official windows", () => {
  const noReset = build("minimax", resetsOnly({ fiveHour: { percent: 12.5, resetsAt: null } }));
  assert.equal(byId(noReset, "recent5h").instanceId.indexOf("recent5h:"), 0, "未知终点 → 本地近似");
  assert.equal(byId(noReset, "fiveHour"), null);
  const stale = build("r4", wrap(Q.normalizeR4(null, { plan: { package_name: "Pro", total_usd: "10", remaining_usd: "5",
    limit_windows: [{ duration_seconds: 18000, ceiling_usd: 10, consumed_usd: 2, resets_at: (T0 - D) / 1000 }] },
    wallet: { balance_usd: "0" } })));
  const sw = byId(stale, "fiveHour");
  assert.equal(sw.available, false);
  assert.equal(sw.reason, "awaiting_refresh", "reset 已过、帧未刷新：保留 Tab 位等刷新");
  const futureStart = build("kimi", wrap({ windows: {
    fiveHour: { percent: 1, resetsAt: (T0 + 20 * H) / 1000, durationMs: 300 * 60000 } } }));   // reset−5h=T0+15h 在未来
  assert.equal(byId(futureStart, "fiveHour"), null, "未来起点不冒充当前窗");
  assert.equal(byId(futureStart, "recent5h").exactness, "approximate");
  const step = build("stepfun", CAP.stepfun);
  assert.deepEqual(ids(step), ["recent30d"], "到期 validEnd 不冒充重置，也不出订阅 Tab");
  const badSub = Object.assign({ status: "ok", windows: {} },
    { plan: { validStartMs: Date.parse("2028-03-01T00:00:00+08:00"), renewBoundaryMs: Date.parse("2028-02-01T00:00:00+08:00") } });
  assert.equal(byId(build("bigmodel", badSub, T0), "subscription"), null, "end<=start 的订阅区间不采信");
});

/* ---------- PER-06：合成多模型独享 models scope；工具永不产 Tab；真实注册表空集 ---------- */
test("PER-06: models scope passes through for synthetic rows; tools never produce tabs; real registry is empty-set", () => {
  const synthetic = build("kimi", wrap({ windows: {
    fiveHour: { percent: 5, resetsAt: (T0 + 2 * H) / 1000, durationMs: 300 * 60000, models: ["glm-4.6", "glm-4.5-air", 42] } } }));
  const five = byId(synthetic, "fiveHour");
  assert.deepEqual(five.models, ["glm-4.6", "glm-4.5-air"], "合成独享窗 models 透传（非字符串过滤）");
  const bm = build("bigmodel", CAP.bigmodel);
  assert.deepEqual(ids(bm), ["recent5h", "weekly"], "tools/TIME_LIMIT 永不生成 Tab");
  const realScopes = [];
  for (const c of Q.modelUsageCapabilities()) {
    if (c.unavailable) continue;
    for (const p of build(c.id, CAP[c.id]).periods) if (p.models) realScopes.push(c.id + ":" + p.id);
  }
  assert.deepEqual(realScopes, [], "真实注册表 23 个适配器都不产出带 models 的窗口条目（空集实证）");
});

/* ---------- 默认选中与排序（§2.3） ---------- */
test("selection: shortest confirmed wins, order is short-to-long, pure local defaults to thisMonth", () => {
  const bm = build("bigmodel", CAP.bigmodel);
  assert.deepEqual(ids(bm), ["recent5h", "weekly"], "fiveHour 位(100) → weekly 位(200)");
  assert.equal(bm.defaultId, "weekly", "confirmed 优先于更短的近似");
  const km = build("kimi", CAP.kimi);
  assert.deepEqual(ids(km), ["fiveHour", "weekly", "recent30d"]);
  assert.equal(km.defaultId, "fiveHour", "最短 confirmed");
  const approxOnly = build("commandcode", CAP.commandcode);
  assert.deepEqual(ids(approxOnly), ["recent5h", "recent7d", "recent30d"]);
  assert.equal(approxOnly.defaultId, "recent5h", "无 confirmed → 最短可用");
  const staleOnly = build("bigmodel", CAP.bigmodel, T0 + 3 * D);
  assert.equal(staleOnly.defaultId, "recent5h", "confirmed 全部过期 → 可用的近似");
  const single = build("mimo", CAP.mimo);
  assert.equal(single.periods.length, 1);
  assert.equal(single.defaultId, "recent30d");
  const none = build("bigmodel-team", CAP["bigmodel-team"]);
  assert.equal(none.periods.length, 0);
  assert.equal(none.defaultId, null);
  assert.equal(none.statsAvailable, false);
});

/* ---------- 代际令牌与 entryView.modelUsage 接线（§4.2/§4.4） ---------- */
const ENV = { ZCODE_CREDENTIAL_SECRET: "test-secret" };
const KEY = Q.deriveCipherKey(ENV);
function encryptValue(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return "enc:v1:" + iv.toString("base64url") + "." + c.getAuthTag().toString("base64url") + "." + ct.toString("base64url");
}
const b64url = (o) => Buffer.from(JSON.stringify(o), "utf8").toString("base64url");
const jwtWith = (claims) => "h." + b64url(claims) + ".s";
function deferred() {
  let resolve, reject;
  const p = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise: p, resolve, reject };
}
const flush = () => new Promise((r) => setTimeout(r, 5));
function fakeRes(status, body) {
  return { status, headers: { get: () => null }, text: async () => body };
}
const QUOTA_OK = JSON.stringify({ code: 200, success: true, data: { level: "max", limits: [
  { type: "TOKENS_LIMIT", unit: 3, percentage: 3, nextResetTime: (T0 + 2 * H) / 1000 },
  { type: "TOKENS_LIMIT", unit: 6, percentage: 40, nextResetTime: (T0 + 3 * D) / 1000 },
] } });
const SUB_OK = JSON.stringify({ code: 200, success: true, data: [{ status: "VALID", inCurrentPeriod: true,
  productName: "GLM Coding Max", version: "V1", valid: "2026-11-20 10:00 ~ 2027-01-20 10:00",
  currentRenewTime: "2026-11-20", nextRenewTime: "2027-01-20", autoRenew: 0 }] });

test("generation & wiring: stable per identity, rotates on account change, token carries no identity", async () => {
  let creds = { "oauth:bigmodel:access_token": encryptValue(jwtWith({ customer_id: "c-a03" })),
    zcodejwttoken: encryptValue(jwtWith({ sub: "z-a03" })) };
  const clock = { t: T0 };
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t,
    credsPath: "/virtual/credentials.json", secretsPath: "/virtual/quota-secrets.json",
    readFile: (p) => {
      if (String(p).endsWith("credentials.json")) return creds;
      if (String(p).endsWith("quota-secrets.json")) return { sources: {} };
      throw new Error("ENOENT");
    },
    customCfgPath: "/virtual/provider_config.json",
    fetchImpl: (url) => { const d = deferred(); calls.push({ url, d }); return d.promise; },
  });
  client.noteProvider("account:bigmodel-a03");
  clock.t = T0;
  client.tick();
  assert.equal(calls.length, 2, "额度+订阅并行");
  for (const c of calls) c.d.resolve(fakeRes(200, c.url.includes("subscription") ? SUB_OK : QUOTA_OK));
  await flush();
  const g1 = client.modelUsageGenerationOf("bigmodel");
  assert.match(g1, /^g\d+$/, "令牌是进程内递增 g<N>，不含身份内容");
  assert.equal(client.modelUsageGenerationOf("bigmodel"), g1, "同身份稳定");
  assert.equal(client.resolveModelUsageSource("account:bigmodel-a03").sourceId, "bigmodel");
  assert.equal(client.resolveModelUsageSource("account:nonsense-family"), null, "未知 account 前缀回 null");
  const v1 = client.view();
  const mu1 = v1.sources.bigmodel.modelUsage;
  assert.ok(mu1 && mu1.v === 1, "entryView 源有值时带 modelUsage");
  assert.equal(mu1.generation, g1);
  assert.equal(mu1.defaultId, "weekly", "BigModel 最短 confirmed 是文档周窗");
  assert.ok(byId(mu1, "subscription"), "订阅元数据两端俱备 → 订阅 Tab");
  assert.equal(client.modelUsageView("bigmodel"), mu1, "modelUsageView 复用同一缓存对象");
  const muSame = client.view().sources.bigmodel.modelUsage;
  assert.equal(muSame, mu1, "同桶同值：缓存复用（热路径零重算）");
  clock.t = T0 + 300000 + 1;
  const muNext = client.view().sources.bigmodel.modelUsage;
  assert.notEqual(muNext, mu1, "跨 5 分钟桶重算");
  assert.equal(muNext.generation, g1, "桶推进不换代");
  /* OAuth 续期（同账号 token 刷新）：身份戳不变 → 令牌不变 */
  creds = { "oauth:bigmodel:access_token": encryptValue(jwtWith({ customer_id: "c-a03", exp: 4102444800 })),
    zcodejwttoken: encryptValue(jwtWith({ sub: "z-a03" })) };
  client.credentialsChanged();
  clock.t = T0 + 600000;
  client.tick();
  for (const c of calls.slice(2)) c.d.resolve(fakeRes(200, c.url.includes("subscription") ? SUB_OK : QUOTA_OK));
  await flush();
  assert.equal(client.modelUsageGenerationOf("bigmodel"), g1, "OAuth 续期（同 customer_id）不换代");
  /* 换账号：customer_id 变 → 身份戳变 → 新令牌，且令牌不回吐身份 */
  creds = { "oauth:bigmodel:access_token": encryptValue(jwtWith({ customer_id: "c-other" })),
    zcodejwttoken: encryptValue(jwtWith({ sub: "z-other" })) };
  client.credentialsChanged();
  clock.t = T0 + 900000;
  client.tick();
  for (const c of calls.slice(4)) c.d.resolve(fakeRes(200, c.url.includes("subscription") ? SUB_OK : QUOTA_OK));
  await flush();
  const g2 = client.modelUsageGenerationOf("bigmodel");
  assert.notEqual(g2, g1, "换账号才换代");
  assert.match(g2, /^g\d+$/);
  assert.equal(JSON.stringify(g2).includes("c-other"), false, "令牌不含凭据派生值");
  client.dispose();
});

/* ---------- v1.2 增量：守卫一（活跃窗）、守卫二（时长合理）、accessPeriod、commandcode startsAt ---------- */
test("v1.2 guard1: zero-usage windows never become confirmed, expired ones skip awaiting_refresh", () => {
  const idleOc = build("opencode", wrap({ windows: {
    fiveHour: { percent: 0, resetsAt: "2026-12-09T09:00:00.000Z", startsAt: "2026-12-09T04:00:00.000Z", used: 0, total: 12 } } }));
  assert.equal(byId(idleOc, "fiveHour"), null, "空闲占位 reset/startsAt 不制造周期");
  assert.equal(byId(idleOc, "recent5h").exactness, "approximate");
  const idleR4 = build("r4", wrap(Q.normalizeR4(null, { plan: { package_name: "Pro", total_usd: "10", remaining_usd: "5",
    limit_windows: [{ duration_seconds: 18000, ceiling_usd: 10, consumed_usd: 0, resets_at: (T0 + 2 * H) / 1000 }] },
    wallet: { balance_usd: "0" } })));
  assert.equal(byId(idleR4, "fiveHour"), null, "consumed=0 的窗回退本地近似");
  assert.equal(byId(idleR4, "recent5h").exactness, "approximate");
  const idleExpired = build("r4", wrap(Q.normalizeR4(null, { plan: { package_name: "Pro", total_usd: "10", remaining_usd: "5",
    limit_windows: [{ duration_seconds: 18000, ceiling_usd: 10, consumed_usd: 0, resets_at: (T0 - H) / 1000 }] },
    wallet: { balance_usd: "0" } })));
  assert.equal(byId(idleExpired, "fiveHour"), null, "零用量过期窗不给 awaiting_refresh 位");
});

test("v1.2 guard2: derived duration beyond twice the nominal length falls back", () => {
  const absurd = build("opencode", wrap({ windows: {
    weekly: { percent: 5, resetsAt: "2027-01-21T00:00:00.000Z", startsAt: "2026-10-30T00:00:00.000Z", used: 1, total: 30 } } }));
  assert.equal(byId(absurd, "weekly"), null, "startsAt 早得离谱（约 83 天 >> 14 天上限）：字段错配");
  assert.equal(byId(absurd, "recent7d").exactness, "approximate");
  const kimiLong = build("kimi", wrap({ windows: {
    fiveHour: { percent: 3, resetsAt: (T0 + 30 * H) / 1000, durationMs: 300 * 60000 * 5 } } }));   // 25h > 2×5h
  assert.equal(byId(kimiLong, "fiveHour"), null, "durationMs 与行名义时长错配同样回退");
});

test("v1.2: opencode accessPeriod gives the subscription tab; BigModel source wins when both exist", () => {
  const ap = { startsAt: "2026-12-01T00:00:00.000Z", endsAt: "2027-01-05T00:00:00.000Z" };   // 包含 T0
  const mu = build("opencode", wrap({ kind: "plan", accessPeriod: ap, windows: {
    fiveHour: { percent: 0.67, resetsAt: "2026-12-09T09:00:00.000Z", startsAt: "2026-12-09T04:00:00.000Z", used: 0.1, total: 12 } } }));
  const sub = byId(mu, "subscription");
  assert.ok(sub, "两端俱备且包含 asOf → 订阅 Tab");
  assert.equal(sub.kind, "subscription");
  assert.equal(sub.exactness, "confirmed");
  assert.equal(sub.link, "confirmed");
  assert.equal("timeZone" in sub, false, "console 来源不给 timeZone");
  assert.equal(sub.startAtMs, Date.parse(ap.startsAt));
  assert.equal(sub.endAtMs, Date.parse(ap.endsAt));
  assert.equal(sub.evidence.authority, "console access window");
  assert.equal(byId(build("opencode", wrap({ windows: {}, accessPeriod: { startsAt: ap.startsAt } })), "subscription"), null,
    "端点不全不出 Tab");
  const notCovering = build("opencode", wrap({ windows: {}, accessPeriod: {
    startsAt: "2026-01-01T00:00:00.000Z", endsAt: "2026-06-01T00:00:00.000Z" } }));
  assert.equal(byId(notCovering, "subscription"), null, "不包含 asOf 不出 Tab");
  const both = build("bigmodel", wrap({ windows: CAP.bigmodel.windows,
    plan: { validStartMs: T0 - D, renewBoundaryMs: T0 + 20 * D }, accessPeriod: ap }));
  assert.equal(byId(both, "subscription").evidence.authority.indexOf("Asia/Shanghai") >= 0, true, "并存时 BigModel 来源优先");
});

test("v1.2: commandcode monthly currentPeriodStart gives a confirmed billing-period window", () => {
  const startIso = "2026-12-01T00:00:00.000Z", endMs = T0 + 20 * D;
  const cc = build("commandcode", wrap({ windows: {
    monthly: { percent: 60, resetsAt: endMs, startsAt: startIso } } }));
  const m = byId(cc, "monthly");
  assert.ok(m, "账期起点 + 可信终点 → confirmed 账期窗");
  assert.equal(m.exactness, "confirmed");
  assert.equal(m.startAtMs, Date.parse(startIso));
  assert.equal(m.endAtMs, endMs);
  assert.equal(m.evidence.method, "startsAt(response)");
  const dateOnly = build("commandcode", wrap({ windows: {
    monthly: { percent: 60, resetsAt: endMs, startsAt: "2026-12-01" } } }));
  assert.equal(byId(dateOnly, "monthly"), null, "date-only 起点不冒充账期（引擎拒绝）");
});

/* ---------- v1.3 增量（QUI-C-01/07） ---------- */
test("QUI-C-07: BigModel weekly with rounded 0% but real amount stays confirmed", () => {
  const entry = wrap(Q.normalizeQuotaBody({ code: 200, success: true, data: { level: "max", limits: [
    { type: "TOKENS_LIMIT", unit: 6, percentage: 0, nextResetTime: (T0 + 3 * D) / 1000 }] } }));
  entry.windows.weekly.used = 1.5;   // 带金额的窗：占比舍入为 0 但确有消耗
  const mu = build("bigmodel", entry);
  const wk = byId(mu, "weekly");
  assert.ok(wk, "活跃窗守卫按析取：used>0 即活跃");
  assert.equal(wk.exactness, "confirmed");
  assert.equal(wk.startAtMs, (T0 + 3 * D) - 7 * D);
});

test("QUI-C-01: unclassified fallback row in the weekly slot must not pass as the docs-backed weekly window", () => {
  const entry = wrap(Q.normalizeQuotaBody({ code: 200, success: true, data: { level: "max", limits: [
    { type: "TOKENS_LIMIT", unit: 3, percentage: 3, nextResetTime: (T0 + 2 * H) / 1000 },
    { type: "TOKENS_LIMIT", percentage: 42, nextResetTime: (T0 + 3 * D) / 1000 }] } }));   // 五小时位被 unit=3 占用：无 unit 行兜底塞进 weekly
  assert.equal(entry.windows.weekly.classified, false);
  assert.equal(entry.windows.weekly.unit, null);
  const mu = build("bigmodel", entry);
  assert.equal(byId(mu, "weekly"), null, "classified/unit 门：unclassified 不冒充官方 7 天窗");
  const fb = byId(mu, "recent7d");
  assert.ok(fb);
  assert.equal(fb.exactness, "approximate");
});
