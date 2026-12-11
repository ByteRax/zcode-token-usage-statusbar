/* tests/market-service.test.cjs —— MC-SVC-01..29：SingleFlight、缓存与 last-good、
 * 三态熔断、并发与 deadline、预算、代际。全部离线：fake clock（deps.now）、假传输、
 * 虚构数据的 mock 数据源（只在 tests/ 下，D14）；调度器/熔断/缓存用独立实例直接驱动。
 * 假数据源行为统一由 state.hold / state.ok / state.failCode 开关驱动（不换 execute，
 * 保持路由链与调用计数稳定）；blockers 释放前先 settle（等微任务进入 execute）。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadMarket } = require("./helpers/market-slices.cjs");

const m = loadMarket({
  layers: ["core", "transport", "providers", "services"],
  expose: [
    "mktCreateService", "mktCreateBreaker", "mktCreateScheduler", "mktCreateCache", "mktCreateGates",
    "MKT_INSTRUMENTS", "MKT_LIMITS", "MKT_TTL", "MKT_DAILY_BUDGET", "mktCreateBudget", "mktErr", "mktBuildRegistry",
  ],
});

const XAU = "commodity:spot:XAUUSD";
const EUR = "fx:EUR:USD";
const HSI = "index:HKEX:HSI";
const DJI = "index:US:DJI";
const N225 = "index:JP:N225";
const SPX = "index:US:SPX";
const CNH = "fx:USD:CNH";
const T0 = Date.UTC(2026, 11, 4, 8, 0, 0);
const settle = () => new Promise((r) => setTimeout(r, 15));

/* ---------- 假数据源与登记表（仅测试） ---------- */

function makeProvider(id, opts) {
  const caps = opts.capabilities;
  const state = {
    calls: 0, active: 0, maxActive: 0, lastRequest: null, lastCall: null,
    hold: false, resolvers: [], ok: true, failCode: "network", credentialSeen: [],
  };
  const manifest = {
    id, version: "t", authType: opts.authType || "none", priority: opts.priority == null ? 5 : opts.priority,
    capabilities: caps, rateLimit: null, cachePolicy: {}, attribution: id, admission: "APPROVED",
  };
  const baseExecute = opts.execute;
  return {
    id, manifest, priority: manifest.priority, state,
    declares(capability, instrumentId) {
      for (const c of caps) {
        if (c.capability !== capability) continue;
        if (c.instrumentIds == null) return instrumentId == null;
        if (instrumentId != null && c.instrumentIds.indexOf(instrumentId) >= 0) return true;
      }
      return false;
    },
    symbolFor() { return null; },
    async execute(request, call) {
      state.calls++;
      state.active++;
      state.maxActive = Math.max(state.maxActive, state.active);
      state.lastRequest = request;
      state.lastCall = call;
      if (call && call.credential != null) state.credentialSeen.push(call.credential);
      try {
        if (!state.ok) throw m.mktErr(state.failCode, "injected failure");
        if (state.hold) await new Promise((r) => state.resolvers.push(r));
        return await baseExecute(request, call, state);
      } finally {
        state.active--;
      }
    },
    release() {
      const rs = state.resolvers.splice(0);
      for (const r of rs) r();
    },
  };
}

function quotePayload(id, price, ts) {
  return {
    quotes: [{ instrumentId: id, price, change: price != null ? 1 : null, changePercent: price != null ? 0.5 : null, open: price != null ? price - 1 : null, high: price != null ? price + 1 : null, low: price != null ? price - 2 : null, previousClose: price != null ? price - 1 : null, volume: 100, providerTimestamp: ts }],
    providerTimestamp: ts,
  };
}

function pointsPayload(ts) {
  return { points: [{ timestamp: ts, price: 1, volume: 1 }], providerTimestamp: ts, warnings: [] };
}

/* 构造服务：providers 为假数据源数组；now/jitter 可控。 */
function buildService(providers, opts) {
  const o = opts == null ? {} : opts;
  const routes = Object.create(null);
  const byPriority = providers.slice().sort((a, b) => a.priority - b.priority);
  for (const p of byPriority) {
    for (const c of p.manifest.capabilities) {
      const cap = c.capability;
      if (!routes[cap]) routes[cap] = [];
      if (routes[cap].indexOf(p.id) < 0) routes[cap].push(p.id);
    }
  }
  const registry = { instruments: m.MKT_INSTRUMENTS, providers, routes };
  const admission = providers.map((p) => ({ id: p.id, admission: "APPROVED", approvedAt: null, evidence: [], conditions: [], maintainerNeeds: [] }));
  const providersCfg = Object.create(null);
  for (const p of providers) providersCfg[p.id] = { enabled: true };
  const svc = m.mktCreateService({
    now: o.now || (() => T0),
    jitter: () => 0,
    registry,
    admission,
    config: { providers: providersCfg, refreshBaseSeconds: o.refreshBaseSeconds },
    transport: { fetch() { throw new Error("real network must not be used"); } },
    onEvent: o.onEvent || null,
    budgetStore: o.budgetStore || null,
    upstreamAllowed: o.upstreamAllowed || null,
  });
  svc.enable();
  return svc;
}

test("[MC-SVC-01] 同键并发合并 1 次上游；不同 params / qualityRequirement 不合并", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }, { capability: "chart.intraday", instrumentIds: [XAU] }],
    async execute(req) {
      if (req.capability === "chart.intraday") return pointsPayload(clock);
      return quotePayload(req.instrumentId, 100, clock - 5000);
    },
  });
  const svc = buildService([pa], { now: () => clock });
  // 阶段 1：同键合并
  pa.state.hold = true;
  const q1 = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "a1" });
  const q2 = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "a2" });
  await settle();
  assert.equal(pa.state.calls, 1, "同键并发合并 1 次上游");
  pa.release();
  const [r1] = await Promise.all([q1, q2]);
  assert.equal(r1.data.price, 100);
  // 阶段 2：不同 params（分时 range）不合并
  pa.state.hold = true;
  const i1 = svc.query({ capability: "chart.intraday", instrumentId: XAU, params: { range: "1h" }, requestId: "b1" });
  const i2 = svc.query({ capability: "chart.intraday", instrumentId: XAU, params: { range: "4h" }, requestId: "b2" });
  await settle();
  assert.equal(pa.state.calls, 3, "不同 range 各一次上游");
  pa.release();
  await Promise.all([i1, i2]);
  // 阶段 3：qualityRequirement=fresh 与普通 bypassTtl 不合并（TTL 内普通 query 走缓存不计）
  pa.state.hold = true;
  const cached = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "c1" });
  assert.equal(pa.state.calls, 3, "TTL 内命中零请求");
  const f1 = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "c2", qualityRequirement: "fresh" }, { bypassTtl: true });
  const f2 = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "c3" }, { bypassTtl: true });
  await settle();
  assert.equal(pa.state.calls, 5, "fresh 与普通 bypass 不合并");
  pa.release();
  await Promise.all([f1, f2]);
  assert.notEqual(cached, null);
  svc.dispose();
});

test("[MC-SVC-02] 旧代在途迟到结算不删新代合并键、不写新缓存", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, clock > T0 ? 200 : 100, clock); },
  });
  const events = [];
  const svc = buildService([pa], { now: () => clock, onEvent: (e) => events.push(e) });
  const dm = svc.subscribe({ subscriberId: "x", generation: 1, visibility: "visible", capabilities: ["quote.latest"], ids: [XAU], priority: 0, expiresAt: null });
  pa.state.hold = true;
  const q1 = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "g1" });
  await settle();
  clock = T0 + 1;
  svc.setCredential("anon", "k1");            // fence anon 档
  const q2 = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "g2" });
  await settle();
  assert.equal(pa.state.calls, 2, "旧代不服务新请求：q2 走了第二次上游");
  pa.release();                               // 两笔都结算
  const r1 = await q1;
  const r2 = await q2;
  assert.equal(r1.error, null);               // 请求方拿到自己那代的结果
  assert.equal(r2.data.price, 200);
  const internal = svc.__internals();
  assert.equal(internal.cache.sizes().quote, 1, "只有新代写缓存");
  assert.equal(internal.flights.size(), 0, "旧代结算只清自己的键，不误删新代");
  assert.ok(events.length >= 1);
  dm.unsubscribe();
  svc.dispose();
});

test("[MC-SVC-03] TTL 内命中零请求；fetchedAt 保留原始抓取时间", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, 100, clock); },
  });
  const svc = buildService([pa], { now: () => clock });
  const r1 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "t1" });
  assert.equal(pa.state.calls, 1);
  const fetchedAt1 = r1.timing.fetchedAt;
  clock += 60 * 1000;                          // TTL（watchlist 120s）内
  const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "t2" });
  assert.equal(pa.state.calls, 1, "TTL 内零请求");
  assert.equal(r2.timing.fetchedAt, fetchedAt1, "fetchedAt 保留原始抓取时间");
  clock += 121 * 1000;
  await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "t3" });
  assert.equal(pa.state.calls, 2);
  svc.dispose();
});

test("[MC-SVC-04] LRU 驱逐 + 字节记账 5MB：先淘汰 L2，再淘汰 last-good", { timeout: 10000 }, async () => {
  let clock = T0;
  const cache = m.mktCreateCache({ now: () => clock });
  const base = "x".repeat(2 * 1024 * 1024);    // 2MB 基串
  const mb = base.slice(0, 1024 * 1024);       // 1MB
  const mb15 = base.slice(0, 1536 * 1024);     // 1.5MB
  // last-good 2×1.5MB + L2 2×1MB = 5MB；再 +1MB 触发超限 → 先驱 L2 到回限，last-good 不动
  cache.setLastGood("quote.latest|" + XAU, { data: { blob: mb15 }, timing: { fetchedAt: clock }, generation: 1 });
  cache.setLastGood("quote.latest|" + EUR, { data: { blob: mb15 }, timing: { fetchedAt: clock }, generation: 1 });
  cache.set("quote", "q1", { blob: mb }, clock);
  cache.set("quote", "q2", { blob: mb }, clock);
  assert.equal(cache.sizes().lastGood, 2);
  cache.set("quote", "q3", { blob: mb }, clock);   // 6MB → 超限
  let sizes = cache.sizes();
  assert.equal(sizes.lastGood, 2, "预算超限时 last-good 不先动");
  assert.ok(sizes.quote <= 2, "L2 先淘汰到回限（6MB → ≤5MB）");
  // 继续加压：L2 清空后动 last-good（最久未触达先走）
  const cache2 = m.mktCreateCache({ now: () => clock });
  cache2.setLastGood("k|a", { data: { blob: mb15 }, timing: { fetchedAt: clock }, generation: 1 });
  cache2.setLastGood("k|b", { data: { blob: mb15 }, timing: { fetchedAt: clock }, generation: 1 });
  cache2.getLastGood("k|a");                   // 触达 a
  cache2.setLastGood("k|c", { data: { blob: mb15 }, timing: { fetchedAt: clock }, generation: 1 });   // 4.5MB
  cache2.set("quote", "big1", { blob: mb }, clock);   // 5.5MB → 先驱 L2
  cache2.set("quote", "big2", { blob: mb }, clock);   // 仍在涨：L2 清空后驱 last-good
  const sizes2 = cache2.sizes();
  assert.ok(sizes2.quote <= 1, "L2 先清空");
  assert.ok(sizes2.lastGood <= 3, "last-good 淘汰后 ≤3");
  assert.ok(cache2.getLastGood("k|a") != null, "触达过的 last-good 保留");
  // LRU（桶内条数上限）：读命中触达，驱逐最久未触达
  cache2.clear();
  for (let i = 0; i < 130; i++) cache2.set("quote", "k" + i, { v: i }, clock);
  assert.equal(cache2.sizes().quote, 128);     // 桶上限 128
  cache2.get("quote", "k5", 10 * 60 * 1000);   // 触达 k5
  clock += 2000;
  for (let i = 130; i < 133; i++) cache2.set("quote", "k" + i, { v: i }, clock);
  assert.equal(cache2.get("quote", "k5", 10 * 60 * 1000) != null, true, "触达过的条目不被 LRU 驱逐");
  assert.equal(cache2.get("quote", "k0", 10 * 60 * 1000), null, "最久未触达先被驱逐");
});

test("[MC-SVC-05] 全候选失败保留 last-good：时间戳不更新、partial/stale、错误不清数据", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, 100, clock); },
  });
  const svc = buildService([pa], { now: () => clock });
  const good = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "g0" });
  assert.equal(good.error, null);
  pa.state.ok = false;                         // 断源
  clock += 121 * 1000;                         // 过 TTL
  const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "g1" });
  assert.equal(r.data.price, 100, "last-good 数据保留");
  assert.equal(r.quality.status, "partial");
  assert.equal(r.quality.freshness, "stale");
  assert.notEqual(r.error, null, "带失败原因");
  assert.equal(r.timing.fetchedAt, T0, "时间戳不更新");
  clock += 121 * 1000;
  const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "g2" });
  assert.equal(r2.data.price, 100, "再失败一轮也不清 last-good");
  assert.equal(r2.timing.fetchedAt, T0);
  svc.dispose();
});

test("[MC-SVC-06] 全失败无 last-good → null+unavailable；unconfigured 源被跳过", { timeout: 10000 }, async () => {
  let clock = T0;
  const paid = makeProvider("paid", {
    priority: 1, authType: "bearer",
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { throw new Error("must not be called without credential"); },
  });
  const free = makeProvider("free", {
    priority: 2,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU, EUR] }],
    async execute(req) { return quotePayload(req.instrumentId, 42, clock); },
  });
  const svc = buildService([paid, free], { now: () => clock });
  const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "u1" });
  assert.equal(r.source.providerId, "free", "无凭据源被跳过");
  assert.deepEqual(r.source.fallbackFrom, ["paid"]);
  assert.equal(r.error, null);
  // 全失败且该资产无 last-good（free 对 EUR 返回 instrumentId 错位 → invalid_data）
  free.state.ok = false;
  const r2 = await svc.query({ capability: "quote.latest", instrumentId: EUR, params: {}, requestId: "u2" });
  assert.equal(r2.data, null);
  assert.notEqual(r2.error, null);
  assert.equal(r2.quality.status, "unavailable");
  svc.dispose();
});

test("[MC-SVC-07] 合法空 vs 失败 vs 无范围三分（总纲 §7 表逐行）", { timeout: 10000 }, async () => {
  let clock = T0;
  const cal = makeProvider("cal", {
    priority: 1,
    capabilities: [{ capability: "calendar.economic", instrumentIds: null }],
    async execute() { return { events: [], providerTimestamp: null }; },
  });
  const svc = buildService([cal], { now: () => clock });
  // 合法空：data=[]、error=null、ok/live
  const e = await svc.query({ capability: "calendar.economic", params: { range: "today" }, requestId: "s1" });
  assert.deepEqual(e.data, []);
  assert.equal(e.error, null);
  assert.equal(e.quality.status, "ok");
  assert.equal(e.quality.freshness, "live");
  // 失败（换 range：无该键的 last-good）→ error 带原因、data null
  cal.state.ok = false;
  const f = await svc.query({ capability: "calendar.economic", params: { range: "week" }, requestId: "s2" });
  assert.equal(f.data, null);
  assert.notEqual(f.error, null);
  assert.equal(f.quality.status, "unavailable");
  // 有 last-good 的键失败（过 6h TTL）→ 回 last-good（partial/stale），不是失败空
  clock += 6 * 3600 * 1000 + 1;
  const g = await svc.query({ capability: "calendar.economic", params: { range: "today" }, requestId: "s2b" });
  assert.deepEqual(g.data, []);
  assert.notEqual(g.error, null);
  assert.equal(g.quality.freshness, "stale");
  // 无对应范围：未登记资产 → unsupported 零请求
  // （V4 变更：equity:SZSE:000001 平安银行已入目录——反例样本换成确实未登记的 id，不变量不变）
  const before = cal.state.calls;
  const u = await svc.query({ capability: "quote.latest", instrumentId: "equity:SZSE:999999", params: {}, requestId: "s3" });
  assert.equal(u.data, null);
  assert.equal(u.error.code, "unsupported");
  assert.equal(cal.state.calls, before);
  svc.dispose();
});

test("[MC-SVC-08] 连续 3 次瞬败 → OPEN，冷却内零请求", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { throw m.mktErr("network", "down"); },
  });
  const svc = buildService([pa], { now: () => clock });
  for (let i = 0; i < 3; i++) {
    clock += 1000;
    const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "f" + i }, { bypassTtl: true });
    assert.notEqual(r.error, null);
  }
  assert.equal(pa.state.calls, 3);
  clock += 1000;
  const r4 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "f4" }, { bypassTtl: true });
  assert.equal(pa.state.calls, 3, "OPEN 期间零请求");
  assert.equal(r4.error.code, "unavailable");
  svc.dispose();
});

test("[MC-SVC-09] 冷却 60s 起 ×2 上限 30min；jitter=0 确定复现", { timeout: 10000 }, async () => {
  let clock = T0;
  const breaker = m.mktCreateBreaker({ now: () => clock, jitter: () => 0 });
  const key = "pa|quote.latest|OTC|anon";
  for (let i = 0; i < 3; i++) breaker.recordFailure(key, "network");
  assert.equal(breaker.gate(key).allowed, false);
  clock += 60 * 1000 - 1;
  assert.equal(breaker.gate(key).allowed, false, "60s 内不放行");
  clock += 1;
  assert.equal(breaker.gate(key).allowed, true, "60s 到期放行探针");
  breaker.recordFailure(key, "network");       // 探针失败 → ×2 = 120s
  clock += 119 * 1000;
  assert.equal(breaker.gate(key).allowed, false);
  clock += 1001;
  assert.equal(breaker.gate(key).allowed, true);
  let expected = 240 * 1000;
  for (let round = 0; round < 10; round++) {
    breaker.recordFailure(key, "network");
    clock += expected - 1;
    assert.equal(breaker.gate(key).allowed, false, "round " + round);
    clock += 1;
    assert.equal(breaker.gate(key).allowed, true);
    breaker.recordFailure(key, "network");
    expected = Math.min(30 * 60 * 1000, expected * 2);
  }
  // 30min 上限封顶
  clock += 30 * 60 * 1000;
  assert.equal(breaker.gate(key).allowed, true);
});

test("[MC-SVC-10] HALF_OPEN 单探针；并发请求不产生第二探针", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU, EUR] }],
    async execute(req) { return quotePayload(req.instrumentId, 100, clock); },
  });
  const svc = buildService([pa], { now: () => clock });
  pa.state.ok = false;                         // 连续 3 次瞬败 → OPEN
  for (let i = 0; i < 3; i++) {
    await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "d" + i }, { bypassTtl: true });
  }
  assert.equal(pa.state.calls, 3);
  clock += 60 * 1000;                          // 冷却到期 → HALF_OPEN
  pa.state.ok = true;
  pa.state.hold = true;                        // 探针挂起
  const q1 = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "h1" }, { bypassTtl: true });
  await settle();
  const q2 = svc.query({ capability: "quote.latest", instrumentId: EUR, params: {}, requestId: "h2" }, { bypassTtl: true });   // 不同键，不被 SingleFlight 并进探针
  await settle();
  assert.equal(pa.state.calls, 4, "并发请求不产生第二探针（3 失败 + 1 探针）");
  pa.release();
  const [r1, r2] = await Promise.all([q1, q2]);
  assert.equal(r1.error, null);
  assert.equal(r2.error.code, "unavailable", "探针期间其余请求不排队探测、直接失败回退");
  svc.dispose();
});

test("[MC-SVC-11] 探针成功后再 1 次有效结果（共 2 次）回 CLOSED；探针失败回 OPEN", { timeout: 10000 }, async () => {
  let clock = T0;
  const breaker = m.mktCreateBreaker({ now: () => clock, jitter: () => 0 });
  const key = "pb|quote.latest|OTC|anon";
  for (let i = 0; i < 3; i++) breaker.recordFailure(key, "network");
  clock += 60 * 1000;
  const g1 = breaker.gate(key);
  assert.deepEqual([g1.allowed, g1.probe], [true, true], "冷却到期放行单探针");
  breaker.recordSuccess(key);                  // 探针成功 = 第 1 次有效结果
  const g2 = breaker.gate(key);
  assert.equal(g2.allowed, true, "稳定期放行常规请求");
  assert.equal(g2.probe, undefined);
  breaker.recordSuccess(key);                  // 第 2 次 → CLOSED
  assert.equal(breaker.snapshotFor(key).state, "closed");
  // 探针失败 → 回 OPEN 且冷却阶梯 ×2
  const key2 = "pc|quote.latest|OTC|anon";
  for (let i = 0; i < 3; i++) breaker.recordFailure(key2, "network");
  clock += 60 * 1000;
  assert.equal(breaker.gate(key2).allowed, true);
  breaker.recordFailure(key2, "network");
  clock += 119 * 1000;
  assert.equal(breaker.gate(key2).allowed, false, "120s 内不开");
  clock += 1001;
  assert.equal(breaker.gate(key2).allowed, true);
  // 稳定期失败 → 回 OPEN
  breaker.recordSuccess(key2);
  breaker.recordFailure(key2, "network");
  clock += 119 * 1000;
  assert.equal(breaker.gate(key2).allowed, false, "PROBING 失败回 OPEN（剩余冷却内）");
});

test("[MC-SVC-12] auth 冻结到凭据变更；期间零请求、不自动重试、不清预算", { timeout: 10000 }, async () => {
  let clock = T0;
  const jn = makeProvider("jin10", {
    priority: 1, authType: "bearer",
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(request, call) {
      if (call.credential !== "good") throw m.mktErr("auth", "bad key");
      return quotePayload(XAU, 7, clock);
    },
  });
  const svc = buildService([jn], { now: () => clock });
  // V4 变更：金十移出凭据档表（MKT_CREDENTIAL_PROFILES）——夹具源 id 仍叫 jin10，但引擎解析的凭据档是
  // 兜底 "anon"；凭据冻结/解除的不变量不变，只是 setCredential 的档名改为 anon
  svc.setCredential("jin10", "bad");
  const r1 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "a1" }, { bypassTtl: true });
  assert.equal(r1.error.code, "auth");
  assert.equal(jn.state.calls, 1);
  clock += 60 * 1000;
  const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "a2" }, { bypassTtl: true });
  assert.equal(jn.state.calls, 1, "冻结期间零请求、不自动重试");
  assert.notEqual(r2.error, null);
  const usedBefore = svc.__internals().budget.usageOf("jin10").used;
  svc.setCredential("jin10", "good");           // 凭据变更解除冻结
  const r3 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "a3" }, { bypassTtl: true });
  assert.equal(r3.error, null);
  assert.equal(jn.state.calls, 2);
  assert.ok(svc.__internals().budget.usageOf("jin10").used >= usedBefore, "凭据变更不重置本地预算");
  svc.dispose();
});

test("[MC-SVC-13] 429 → rate_limit，冻结到 Retry-After、retryAt 回传、不计瞬败", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { throw m.mktErr("rate_limit", "rate limited", { retryAfterMs: 5000 }); },
  });
  const svc = buildService([pa], { now: () => clock });
  const r1 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "r1" }, { bypassTtl: true });
  assert.equal(r1.error.code, "rate_limit");
  assert.ok(r1.error.retryAt != null && r1.error.retryAt >= clock + 4900 && r1.error.retryAt <= clock + 5100, "retryAt 回传");
  clock += 1000;
  await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "r2" }, { bypassTtl: true });
  assert.equal(pa.state.calls, 1, "Retry-After 内零请求");
  clock += 4200;                               // 越过 retryAt
  const r3 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "r3" }, { bypassTtl: true });
  assert.equal(pa.state.calls, 2, "到期自动恢复 CLOSED");
  assert.equal(r3.error.code, "rate_limit");
  svc.dispose();
});

test("[MC-SVC-14] quota 暂停到明确恢复（凭据变更）；无自动换日解锁", { timeout: 10000 }, async () => {
  let clock = T0;
  const jn = makeProvider("jin10", {
    priority: 1, authType: "bearer",
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(request, call) {
      if (call.credential !== "good") throw m.mktErr("quota", "额度用尽");
      return quotePayload(XAU, 9, clock);
    },
  });
  const svc = buildService([jn], { now: () => clock });
  svc.setCredential("jin10", "bad");            // 2026-12-12 金十解禁：夹具源 jin10 有自己的凭据档
  const r1 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "q1" }, { bypassTtl: true });
  assert.equal(r1.error.code, "quota");
  assert.equal(jn.state.calls, 1);
  clock += 24 * 3600 * 1000;                   // 跨日也不自动解锁（旧「北京 0 点自动解除」已删除）
  const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "q2" }, { bypassTtl: true });
  assert.equal(jn.state.calls, 1, "quota 暂停无自动解锁");
  svc.setCredential("jin10", "good");           // 凭据变更 → 明确恢复
  const r3 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "q3" }, { bypassTtl: true });
  assert.equal(r3.error, null);
  assert.equal(jn.state.calls, 2);
  svc.dispose();
});

test("[MC-SVC-15] unsupported 不计全源故障、不触发熔断", { timeout: 10000 }, async () => {
  let clock = T0;
  const na = makeProvider("na", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [HSI] }],   // 不覆盖 XAU
    async execute() { throw new Error("must not be called"); },
  });
  const nb = makeProvider("nb", {
    priority: 2,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, 3, clock); },
  });
  const svc = buildService([na, nb], { now: () => clock });
  const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "s15" });
  assert.equal(na.state.calls, 0, "未声明 (capability, 资产) 不路由");
  assert.equal(r.source.providerId, "nb");
  assert.deepEqual(r.source.fallbackFrom, []);
  svc.dispose();
});

test("[MC-SVC-16] 候选上限 3 截断；截断顺序稳定", { timeout: 10000 }, async () => {
  let clock = T0;
  const mk = (id, priority) => makeProvider(id, {
    priority,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { throw m.mktErr("network", "down"); },
  });
  const ps = [mk("p5", 5), mk("p1", 1), mk("p3", 3), mk("p2", 2), mk("p4", 4)];
  const svc = buildService(ps, { now: () => clock });
  const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "c1" }, { bypassTtl: true });
  assert.deepEqual(r.source.fallbackFrom, ["p1", "p2", "p3"]);   // 按 priority 排序截断到 3
  for (const p of ps) {
    const expectedCalls = ["p1", "p2", "p3"].indexOf(p.id) >= 0 ? 1 : 0;
    assert.equal(p.state.calls, expectedCalls, p.id + " 调用次数");
  }
  const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "c2" }, { bypassTtl: true });
  assert.deepEqual(r2.source.fallbackFrom, ["p1", "p2", "p3"], "截断顺序稳定");
  svc.dispose();
});

test("[MC-SVC-17] 总 deadline 10s 含排队（注入排队延迟后拒绝超发）", { timeout: 10000 }, async () => {
  let clock = T0;
  const slow = makeProvider("slow", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU, EUR, HSI, DJI] }],
    async execute(req) { return quotePayload(req.instrumentId, 1, clock); },
  });
  const svc = buildService([slow], { now: () => clock });
  slow.state.hold = true;
  const qs = [];
  for (const id of [XAU, EUR, HSI, DJI]) {     // 单源并发 2：两个在途、两个排队
    qs.push(svc.query({ capability: "quote.latest", instrumentId: id, params: {}, requestId: "w" + qs.length }, { bypassTtl: true }));
  }
  await settle();
  assert.equal(slow.state.calls, 2, "单源并发 2 在途，其余排队");
  clock = T0 + 8000;
  const r5p = svc.query({ capability: "quote.latest", instrumentId: HSI, params: {}, requestId: "w5" }, { bypassTtl: true });   // 排队（deadline 至 18s）
  await settle();
  clock = T0 + 17600;                          // r5 剩余 400ms < 最小请求 500ms
  slow.release();                              // 闸释放：排队者按 afterWait 检查
  const results = await Promise.all(qs);
  const r5 = await r5p;
  assert.equal(r5.error.code, "unavailable", "剩余预算不足以完成一个最小请求");
  assert.equal(results.filter((r) => r.error != null).length, 2, "T0 发起的两个排队者 deadline 已耗尽");
  assert.equal(slow.state.calls, 2, "不超发");
  svc.dispose();
});

test("[MC-SVC-18] 全局 4 / 单源 2 并发闸；手动 refresh 同样受限", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU, EUR, HSI, DJI] }],
    async execute() { return quotePayload("pa", 1, clock); },
  });
  const svc = buildService([pa], { now: () => clock });
  pa.state.hold = true;
  const qs = [];
  for (const id of [XAU, EUR, HSI, DJI, XAU, EUR]) {   // 后两个与前面同键 → 合并，不占新闸位
    qs.push(svc.query({ capability: "quote.latest", instrumentId: id, params: {}, requestId: "g" + qs.length }, { bypassTtl: true }));
  }
  await settle();
  assert.equal(pa.state.maxActive, 2, "单源并发 ≤2");
  assert.equal(svc.__internals().gates.stats().global, 2);
  let refreshDone = false;
  const rf = svc.refresh({ scope: "quote", instrumentId: XAU }).then((rs) => { refreshDone = true; return rs; });
  await settle();
  assert.equal(refreshDone, false, "refresh 在并发闸满时排队（不绕过并发闸）");
  pa.state.hold = false;                       // 排队者进 execute 后直接放行
  pa.release();
  await Promise.all(qs);
  await rf;
  assert.equal(refreshDone, true);
  // 双源时全局 ≤4
  const pb = makeProvider("pb", {
    priority: 2,
    capabilities: [{ capability: "quote.latest", instrumentIds: [HSI, DJI] }],
    async execute() { return quotePayload("pb", 1, clock); },
  });
  const svc2 = buildService([pa, pb], { now: () => clock });
  pa.state.maxActive = 0;
  pb.state.maxActive = 0;
  pa.state.hold = true;
  pb.state.hold = true;
  const qs2 = [];
  for (const id of [XAU, EUR, XAU, EUR]) qs2.push(svc2.query({ capability: "quote.latest", instrumentId: id, params: {}, requestId: "h" + qs2.length }, { bypassTtl: true }));
  for (const id of [HSI, DJI, HSI, DJI]) qs2.push(svc2.query({ capability: "quote.latest", instrumentId: id, params: {}, requestId: "i" + qs2.length }, { bypassTtl: true }));
  await settle();
  const g = svc2.__internals().gates.stats().global;
  assert.ok(g <= 4, "全局并发 ≤4，实际 " + g);
  pa.state.hold = false;
  pb.state.hold = false;
  pa.release();
  pb.release();
  await Promise.all(qs2);
  svc.dispose();
  svc2.dispose();
});

test("[MC-SVC-19] 32 品种按源×市场分组打包（D20），在并发闸下排队完成、不超总 deadline", { timeout: 10000 }, async () => {
  let clock = T0;
  const slow = makeProvider("slow", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU, EUR] }],
    async execute() { return quotePayload("slow", 1, clock); },
  });
  const ids = m.MKT_INSTRUMENTS.slice(0, 32).map((i) => i.id);
  const batch = makeProvider("batch", {
    priority: 2,
    capabilities: [{ capability: "quote.batch", instrumentIds: ids }],
    async execute(request) {
      return { quotes: request.instrumentIds.map((id) => ({ instrumentId: id, price: 5, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: clock })), providerTimestamp: clock };
    },
  });
  const svc = buildService([slow, batch], { now: () => clock });
  slow.state.hold = true;
  const qs = [];
  for (const id of [XAU, EUR]) {
    qs.push(svc.query({ capability: "quote.latest", instrumentId: id, params: {}, requestId: "b" + qs.length }, { bypassTtl: true }));
  }
  await settle();
  const batchQuery = svc.query({ capability: "quote.batch", params: { instrumentIds: ids }, requestId: "b32" }, { bypassTtl: true });
  await settle();
  assert.equal(slow.state.maxActive, 2, "闸满时 batch 排队");
  slow.state.hold = false;
  slow.release();                              // 释放慢请求 → batch 得到闸位
  const rb = await batchQuery;
  assert.equal(rb.error, null);
  assert.equal(rb.data.length, 32);
  /* D20 分组按（源×市场）：同市场内 ≤ 上限一次打包，跨市场不并组（熔断逐市场记分）——
   * 请求数 = 覆盖到的不同市场数，不再是「同源恒 1 次」。 */
  const marketCount = new Set(m.MKT_INSTRUMENTS.slice(0, 32).map((i) => i.exchange)).size;
  assert.equal(batch.state.calls, marketCount, "32 品种同一声明源按（源×市场）分组：每个市场一组一次批量请求（跨市场不并组）");
  await Promise.all(qs);
  svc.dispose();
});

test("[MC-SVC-20] 多订阅者重复 query 只 1 次上游、各收一次事件", { timeout: 10000 }, async () => {
  let clock = T0;
  const events = [];
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, 66, clock); },
  });
  const svc = buildService([pa], { now: () => clock, onEvent: (e) => events.push(e) });
  const d1 = svc.subscribe({ subscriberId: "s1", generation: 1, visibility: "visible", capabilities: ["quote.latest"], ids: [XAU], priority: 0, expiresAt: null });
  const d2 = svc.subscribe({ subscriberId: "s2", generation: 1, visibility: "visible", capabilities: ["quote.latest"], ids: [XAU], priority: 0, expiresAt: null });
  pa.state.hold = true;
  const q1 = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "m1" });
  const q2 = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "m2" });
  await settle();
  assert.equal(pa.state.calls, 1, "SingleFlight 合并：只 1 次上游");
  pa.release();
  await Promise.all([q1, q2]);
  const subs = events.map((e) => e.subscriberId).sort();
  assert.deepEqual(subs, ["s1", "s2"], "每个订阅者各收一次事件");
  d1.unsubscribe();
  d2.unsubscribe();
  svc.dispose();
});

test("[MC-SVC-21] 断网（transport 全 fail）保 last-good，恢复后自动回 live", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(req, call, state) { return quotePayload(XAU, state.ok ? 105 : 100, clock); },
  });
  const svc = buildService([pa], { now: () => clock });
  const g = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "n0" });
  assert.equal(g.quality.freshness, "live");
  pa.state.ok = false;                         // 断网
  clock += 121 * 1000;
  const bad = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "n1" });
  assert.equal(bad.quality.freshness, "stale", "断网期间保 last-good");
  pa.state.ok = true;                          // 恢复
  clock += 121 * 1000;
  const back = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "n2" });
  assert.equal(back.error, null);
  assert.equal(back.data.price, 105);
  assert.equal(back.quality.freshness, "live", "恢复后自动回 live");
  svc.dispose();
});

test("[MC-SVC-22] 换凭据代际 fence：旧 Key 迟到成功/失败结算不写新态、不发新事件", { timeout: 10000 }, async () => {
  let clock = T0;
  const events = [];
  const jn = makeProvider("jin10", {
    priority: 1, authType: "bearer",
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(request, call) { return quotePayload(XAU, call.credential === "old" ? 111 : 222, clock); },
  });
  const svc = buildService([jn], { now: () => clock, onEvent: (e) => events.push(e) });
  svc.setCredential("jin10", "old");            // 2026-12-12 金十解禁：夹具源 jin10 有自己的凭据档
  const dm = svc.subscribe({ subscriberId: "s", generation: 1, visibility: "visible", capabilities: ["quote.latest"], ids: [XAU], priority: 0, expiresAt: null });
  jn.state.hold = true;
  const q1 = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "k1" });
  await settle();
  svc.setCredential("jin10", "new");            // 旧 Key 迟到前的 fence
  const eventsBefore = events.length;
  jn.release();                                // 旧 Key 迟到结算（成功）
  await q1;
  assert.equal(svc.__internals().cache.sizes().quote, 0, "旧代迟到成功不写缓存");
  assert.equal(events.length, eventsBefore, "旧代迟到成功不发事件");
  const q2 = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "k2" });
  await settle();
  assert.equal(jn.state.credentialSeen[jn.state.credentialSeen.length - 1], "new", "新查询用新凭据");
  jn.release();
  const r2 = await q2;
  assert.equal(r2.data.price, 222);
  assert.equal(svc.__internals().cache.sizes().quote, 1);
  dm.unsubscribe();
  svc.dispose();
});

test("[MC-SVC-23] disable()/dispose() 同步中止在途、清定时器、零残留句柄、幂等", { timeout: 10000 }, async () => {
  let clock = T0;
  const events = [];
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(request, call, st) {
      if (call.signal) {
        await new Promise((resolve, reject) => {
          const onAbort = () => reject(m.mktErr("cancelled"));
          if (call.signal.aborted) return onAbort();
          call.signal.addEventListener("abort", onAbort, { once: true });
          st.resolvers.push(() => { call.signal.removeEventListener("abort", onAbort); resolve(); });
        });
      }
      return quotePayload(XAU, 1, clock);
    },
  });
  const svc = buildService([pa], { now: () => clock, onEvent: (e) => events.push(e) });
  const dm = svc.subscribe({ subscriberId: "s", generation: 1, visibility: "visible", capabilities: ["quote.latest"], ids: [XAU], priority: 0, expiresAt: null });
  const q = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "z1" });   // 夹具挂在 signal 等待，disable() 的 abort 会中止
  await settle();
  svc.disable();                               // 同步中止：abort → execute 收 cancelled
  const r = await q;
  assert.equal(r.error.code, "cancelled", "在途被中止");
  const internal = svc.__internals();
  assert.equal(internal.gates.stats().global, 0, "零在途句柄");
  assert.equal(internal.flights.size(), 0);
  assert.equal(internal.scheduler.nextDueAt(), null, "排程清空");
  assert.equal(internal.scheduler.demandCount(), 0, "需求清空");
  svc.disable();                               // 幂等
  const q2 = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "z2" });
  assert.equal((await q2).error.code, "disabled");
  const eventsBefore = events.length;
  svc.dispose();
  svc.dispose();                               // dispose 幂等
  assert.equal(events.length, eventsBefore, "dispose 后零事件");
  assert.equal(svc.subscribe({ subscriberId: "s2", generation: 1, visibility: "visible", capabilities: ["quote.latest"], ids: [XAU], priority: 0, expiresAt: null }), null, "dispose 后订阅拒绝");
  void dm;
});

test("[MC-SVC-24] 预算发起即计、失败也计；换凭据不清零；超预算静默让位", { timeout: 10000 }, async () => {
  let clock = T0;
  const jn = makeProvider("jin10", {
    priority: 1, authType: "bearer",
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(request, call) {
      if (call.credential !== "k") throw m.mktErr("network", "fail");
      /* D22：预算按真实 HTTP 计——夹具经 beforeHttp 模拟一次出网（真实源在 transport 层触发）。 */
      if (typeof call.beforeHttp === "function" && !call.beforeHttp()) throw m.mktErr("budget", "over budget");
      return quotePayload(XAU, 1, clock);
    },
  });
  const free = makeProvider("free", {
    priority: 2,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, 2, clock); },
  });
  const svc = buildService([jn, free], { now: () => clock });
  svc.setCredential("jin10", "k");              // 2026-12-12 金十解禁：夹具源 jin10 有自己的凭据档
  let attempts = 0;
  for (;;) {
    clock += 121 * 1000;                       // 每轮过 TTL，强制走上游
    const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "bt" + attempts }, { bypassTtl: true });
    attempts++;
    if (r.source.providerId === "free") break; // jin10 预算耗尽让位
    assert.ok(attempts <= 60, "预算在 50 次后应让位");
  }
  assert.equal(attempts, 51, "金十 quote 预算 50/日（MKT_DAILY_BUDGET.jin10 旧表保留供离线参考用例）：第 51 次让位");
  assert.equal(svc.__internals().budget.usageOf("jin10").used, 50, "发起即计、失败也计");
  svc.setCredential("anon", "k2");             // 换凭据不清零
  assert.equal(svc.__internals().budget.usageOf("jin10").used, 50);
  const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "after" });
  assert.equal(r2.source.providerId, "free", "超预算静默让位（不报错）");
  assert.equal(r2.error, null);
  svc.dispose();
});

test("[MC-SVC-25] 事件只推当前代、按订阅者能力过滤；dispose 后零事件", { timeout: 10000 }, async () => {
  let clock = T0;
  const events = [];
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU, EUR] }, { capability: "chart.intraday", instrumentIds: [XAU] }],
    async execute(request) {
      if (request.capability === "chart.intraday") return pointsPayload(clock);
      return quotePayload(request.instrumentId, 10, clock);
    },
  });
  const svc = buildService([pa], { now: () => clock, onEvent: (e) => events.push(e) });
  const dm = svc.subscribe({ subscriberId: "s", generation: 1, visibility: "visible", capabilities: ["quote.latest"], ids: [XAU], priority: 0, expiresAt: null });
  await svc.query({ capability: "chart.intraday", instrumentId: XAU, params: { range: "1d" }, requestId: "e0" });
  assert.equal(events.length, 0, "能力不符不投递");
  await svc.query({ capability: "quote.latest", instrumentId: EUR, params: {}, requestId: "e1" });
  assert.equal(events.length, 0, "id 不符不投递");
  await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "e2" });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "update");
  assert.equal(events[0].generation, dm.generation);
  const eventsBefore = events.length;
  svc.dispose();
  await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "e3" });   // disabled，不触达
  assert.equal(events.length, eventsBefore, "dispose 后零事件");
  void dm;
});

test("[MC-SVC-26] health P50/P95 有界 256 样本；零样本 → null 非 0", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, 1, clock); },
  });
  const svc = buildService([pa], { now: () => clock });
  let h = svc.health();
  assert.equal(h.latency.p50Ms, null, "零样本 → null");
  assert.equal(h.latency.p95Ms, null);
  assert.equal(h.counters.queries, 0);
  for (let i = 0; i < 3; i++) {
    clock += 121 * 1000;
    await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "lat" + i });
  }
  h = svc.health();
  assert.notEqual(h.latency.p50Ms, null);
  assert.notEqual(h.latency.p95Ms, null);
  assert.equal(h.counters.upstreamRequests, 3);
  // 有界环形：写入 300 个样本不膨胀，旧样本被覆盖
  const internal = svc.__internals();
  for (let i = 0; i < 300; i++) internal.metrics.recordLatency(i + 1);
  h = svc.health();
  assert.ok(h.latency.p50Ms >= 45 && h.latency.p50Ms <= 300, "环形覆盖旧样本，p50=" + h.latency.p50Ms);
  // providers 投影：admission/circuit/budget/usage 全脱敏
  assert.equal(h.providers[0].id, "pa");
  assert.equal(h.providers[0].admission, "APPROVED");
  assert.equal(h.providers[0].circuit.state, "closed");
  assert.ok(h.providers[0].budget.limit != null);
  assert.equal(JSON.stringify(h).indexOf("credential"), -1);
  svc.dispose();
});

test("[MC-SVC-27] 降频：hidden 暂停 / background TTL×4 / 时间戳停滞 ×2 上限 15min", { timeout: 10000 }, async () => {
  let clock = T0;
  const dueLog = [];
  const sched = m.mktCreateScheduler({
    now: () => clock,
    intervalFor: () => 1000,
    collectDue(due) { dueLog.push({ at: clock, items: due.map((d) => d.demand.subscriberId + ":" + d.demand.visibility) }); },
  });
  const demands = new Map();
  demands.set("bg", { subscriberId: "bg", generation: 1, visibility: "background", capabilities: ["quote.latest"], ids: [XAU], priority: 1, expiresAt: null });
  demands.set("hid", { subscriberId: "hid", generation: 1, visibility: "hidden", capabilities: ["quote.latest"], ids: [EUR], priority: 0, expiresAt: null });
  sched.setDemands(demands);
  sched.tick();
  assert.equal(dueLog.length, 1);
  assert.equal(dueLog[0].items.length, 1, "hidden 不排程");
  assert.deepEqual(dueLog[0].items, ["bg:background"]);
  clock += 1000;
  sched.tick();
  assert.equal(dueLog.length, 1, "background 间隔 ×4：1s 后不到期");
  clock += 3000;
  sched.tick();
  assert.equal(dueLog.length, 2, "background 第 4s 到期");
  // 时间戳停滞：连续 3 次无前进 → 间隔 ×2（1s→2s）
  const demands2 = new Map();
  demands2.set("fg", { subscriberId: "fg", generation: 1, visibility: "visible", capabilities: ["quote.latest"], ids: [XAU], priority: 0, expiresAt: null });
  sched.setDemands(demands2);
  clock += 4000;
  sched.tick();                                // 新订阅首拍
  sched.noteResult("quote.latest", XAU, 1000);
  clock += 1000;
  sched.tick();                                // due
  for (let i = 0; i < 3; i++) sched.noteResult("quote.latest", XAU, 1000);   // 停滞 ×3
  clock += 1000;
  sched.tick();
  const lastAt = dueLog[dueLog.length - 1].at;
  clock += 1000;
  sched.tick();
  assert.equal(dueLog[dueLog.length - 1].at, lastAt, "间隔 ×2：1s 后不再到期");
  clock += 1000;                               // 共 2s
  sched.tick();
  assert.equal(dueLog[dueLog.length - 1].at, lastAt + 2000, "2s 后到期（间隔 ×2）");
  // 恢复前进 → 立即还原
  sched.noteResult("quote.latest", XAU, 2000);
  clock += 2000;
  sched.tick();
  const afterAt = dueLog[dueLog.length - 1].at;
  clock += 1000;
  sched.tick();
  assert.equal(dueLog[dueLog.length - 1].at, afterAt + 1000, "时间戳恢复前进立即还原为 1s");
  sched.dispose();
});

test("[MC-SVC-28] 睡眠恢复（时钟大步进）合并排程、不补发积压", { timeout: 10000 }, async () => {
  let clock = T0;
  const dueLog = [];
  const sched = m.mktCreateScheduler({
    now: () => clock,
    intervalFor: () => 1000,
    collectDue(due) { dueLog.push({ at: clock, n: due.length }); },
  });
  const demands = new Map();
  demands.set("s", { subscriberId: "s", generation: 1, visibility: "visible", capabilities: ["quote.latest"], ids: [XAU], priority: 0, expiresAt: null });
  sched.setDemands(demands);
  sched.tick();                                // 首拍
  clock += 10 * 60 * 1000;                     // 睡眠 10 分钟（>60s 跳变）
  sched.tick();                                // 恢复：合并到期排程为一次
  assert.equal(dueLog.length, 2);
  assert.equal(dueLog[1].n, 1, "只补一次，不按积压周期重复");
  const next = sched.nextDueAt();
  assert.ok(next != null && next >= clock, "下一拍从恢复时刻起算");
  sched.dispose();
});

test("[MC-SVC-29] 需求租约 expiresAt 过期回收；unsubscribe 立即生效", { timeout: 10000 }, async () => {
  let clock = T0;
  const dueLog = [];
  const sched = m.mktCreateScheduler({
    now: () => clock,
    intervalFor: () => 1000,
    collectDue(due) { dueLog.push({ at: clock, n: due.length }); },
  });
  const demands = new Map();
  demands.set("s", { subscriberId: "s", generation: 1, visibility: "visible", capabilities: ["quote.latest"], ids: [XAU], priority: 0, expiresAt: clock + 500 });
  sched.setDemands(demands);
  sched.tick();                                // 到期前：正常排程
  assert.equal(dueLog.length, 1);
  clock += 1000;                               // 租约已过期
  sched.tick();
  assert.equal(sched.demandCount(), 0, "过期租约回收");
  assert.equal(dueLog.length, 1, "过期后不再排程");
  // service 层：unsubscribe 立即生效
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, 1, clock); },
  });
  const svc = buildService([pa], { now: () => clock });
  const dm = svc.subscribe({ subscriberId: "svc1", generation: 1, visibility: "visible", capabilities: ["quote.latest"], ids: [XAU], priority: 0, expiresAt: null });
  assert.equal(svc.__internals().scheduler.demandCount(), 1);
  dm.unsubscribe();
  assert.equal(svc.__internals().scheduler.demandCount(), 0, "unsubscribe 立即回收");
  svc.dispose();
  sched.dispose();
});

/* ---------- 诊断 probe 与 clearCache（MC-SVC-30..33） ---------- */

test("[MC-SVC-30] probe：绕过熔断 OPEN 发出请求并回到 CLOSED；冷却 60s 内再点回 rate_limit 且零请求", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(req) { return quotePayload(req.instrumentId, 11, clock); },
  });
  const svc = buildService([pa], { now: () => clock });
  pa.state.ok = false;
  pa.state.failCode = "network";
  for (let i = 0; i < 3; i++) await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "o" + i }, { bypassTtl: true });
  assert.equal(svc.health().providers[0].circuit.state, "open", "3 次瞬败后 health 应报 OPEN");
  await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "o4" }, { bypassTtl: true });
  assert.equal(pa.state.calls, 3, "OPEN 冷却内普通查询零请求");
  pa.state.ok = true;
  const pr = await svc.probe("pa", "quote.latest");
  assert.equal(pr.error, null);
  assert.equal(pr.source.providerId, "pa");
  assert.equal(pr.data.instrumentId, XAU);
  assert.equal(pa.state.calls, 4, "probe 在 OPEN 期间照样发出");
  assert.equal(pa.state.lastRequest.capability, "quote.latest");
  assert.equal(svc.health().providers[0].circuit.state, "closed", "探测成功回到 CLOSED");
  const after = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "o5" }, { bypassTtl: true });
  assert.equal(after.error, null, "熔断解除后普通查询恢复");
  assert.equal(pa.state.calls, 5);
  const cool = await svc.probe("pa", "quote.latest");
  assert.equal(cool.error.code, "rate_limit");
  assert.equal(cool.error.retryAt, clock + 60 * 1000, "retryAt = 冷却到期时刻");
  assert.equal(pa.state.calls, 5, "冷却内零请求");
  clock += 60 * 1000;
  const again = await svc.probe("pa", "quote.latest");
  assert.equal(again.error, null, "冷却到期可再探");
  svc.dispose();
});

test("[MC-SVC-31] probe：quota 暂停的第二条恢复路径——上游恢复后 probe 成功即解除，无需换凭据", { timeout: 10000 }, async () => {
  let clock = T0;
  let upstreamOk = false;
  const jn = makeProvider("jin10", {
    priority: 1, authType: "bearer",
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(request, call) {
      if (call.credential !== "k") throw m.mktErr("auth", "bad key");
      if (!upstreamOk) throw m.mktErr("quota", "额度用尽");
      return quotePayload(XAU, 9, clock);
    },
  });
  const svc = buildService([jn], { now: () => clock });
  svc.setCredential("jin10", "k");              // 2026-12-12 金十解禁：夹具源 jin10 有自己的凭据档
  const r1 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "q1" }, { bypassTtl: true });
  assert.equal(r1.error.code, "quota");
  assert.equal(svc.health().providers[0].circuit.state, "frozen-quota");
  clock += 24 * 3600 * 1000;
  await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "q2" }, { bypassTtl: true });
  assert.equal(jn.state.calls, 1, "暂停期间普通查询零请求（换日不解锁）");
  const still = await svc.probe("jin10", "quote.latest");
  assert.equal(still.error.code, "quota", "探测失败不拿 last-good 顶替，照实回报");
  assert.equal(still.data, null);
  assert.equal(jn.state.calls, 2, "probe 绕过 quota 暂停发出请求");
  assert.equal(svc.health().providers[0].circuit.state, "frozen-quota", "probe 失败：暂停保持");
  upstreamOk = true;                             // 上游额度恢复（凭据没变，不会触发凭据变更恢复）
  clock += 60 * 1000;
  const ok = await svc.probe("jin10", "quote.latest");
  assert.equal(ok.error, null);
  assert.equal(jn.state.calls, 3);
  assert.equal(svc.health().providers[0].circuit.state, "closed", "probe 成功：解除 quota 暂停");
  const r3 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "q3" }, { bypassTtl: true });
  assert.equal(r3.error, null, "解除后普通查询恢复");
  svc.dispose();
});

test("[MC-SVC-32] probe 的边界：不绕过 auth 冻结 / 限流冻结 / 预算；未登记、未启用、不可探测与模块关闭各自回码", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("jin10", {
    priority: 1, authType: "bearer",
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }, { capability: "quote.batch", instrumentIds: [XAU] }],
    async execute(request, call) {
      if (call.credential !== "good") throw m.mktErr("auth", "bad key");
      if (pa.state.failCode === "rate_limit") throw m.mktErr("rate_limit", "rate limited", { retryAfterMs: 5000 });
      return quotePayload(request.instrumentId || XAU, 5, clock);
    },
  });
  // 预算用尽的形态由持久化快照灌入：全局日预算已到 5000（当日）
  const budgetStore = { loaded: null, load() { return this.loaded; }, save() {} };
  const svc = buildService([pa], { now: () => clock, budgetStore });
  // 凭据型数据源夹具沿用真实 id jin10（退役源，凭据档走兜底 anon——V4 变更）；未登记的源 / 不可探测的能力
  assert.equal((await svc.probe("nope", "quote.latest")).error.code, "unsupported");
  assert.equal((await svc.probe("jin10", "quote.batch")).error.code, "unsupported");
  // auth 冻结不绕过：零额外请求
  svc.setCredential("jin10", "bad");
  const r1 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "a1" }, { bypassTtl: true });
  assert.equal(r1.error.code, "auth");
  assert.equal(svc.health().providers[0].circuit.state, "frozen-auth");
  const p1 = await svc.probe("jin10", "quote.latest");
  assert.equal(p1.error.code, "unavailable");
  assert.equal(pa.state.calls, 1, "auth 冻结期间 probe 零请求");
  assert.equal(svc.health().providers[0].circuit.state, "frozen-auth");
  // 换凭据解除后：429 冻结同样不绕过
  svc.setCredential("jin10", "good");
  clock += 60 * 1000;
  pa.state.failCode = "rate_limit";
  const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "a2" }, { bypassTtl: true });
  assert.equal(r2.error.code, "rate_limit");
  const p2 = await svc.probe("jin10", "quote.latest");
  assert.equal(p2.error.code, "unavailable");
  assert.equal(pa.state.calls, 2, "Retry-After 内 probe 零请求");
  // 预算不绕过：全局日预算用尽。形态由持久化快照灌入（只在启动时读一次），另起一个服务实例
  clock += 60 * 1000;
  pa.state.failCode = "";
  budgetStore.loaded = { day: new Date(clock + 8 * 3600e3).toISOString().slice(0, 10), global: 5000, providers: {} };
  svc.dispose();
  const svc2 = buildService([pa], { now: () => clock, budgetStore });
  svc2.setCredential("jin10", "good");
  assert.equal(svc2.__internals().budget.totalUsed(), 5000);
  const p3 = await svc2.probe("jin10", "quote.latest");
  assert.equal(p3.error.code, "unavailable");
  assert.equal(pa.state.calls, 2, "预算用尽 probe 零请求");
  // 源被配置关闭 / 模块关闭
  svc2.applyConfig({ providers: { pa: { enabled: false } } });
  assert.equal((await svc2.probe("jin10", "quote.latest")).error.code, "disabled");
  svc2.applyConfig({ providers: { pa: { enabled: true } } });
  svc2.disable();
  assert.equal((await svc2.probe("jin10", "quote.latest")).error.code, "disabled");
  assert.equal(pa.state.calls, 2);
  svc2.dispose();
});

test("[MC-SVC-33] clearCache：同步清空 L2 与 last-good；不动预算与熔断；零请求；幂等", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(request, call) {
      /* D22：夹具经 beforeHttp 模拟一次出网，让预算计数有值可观察。 */
      if (typeof call.beforeHttp === "function" && !call.beforeHttp()) throw m.mktErr("budget", "over budget");
      return quotePayload(XAU, 21, clock);
    },
  });
  const svc = buildService([pa], { now: () => clock });
  const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "c1" }, { bypassTtl: true });
  assert.equal(r.error, null);
  const cache = svc.__internals().cache;
  const lgKey = "quote.latest|" + XAU;
  assert.ok(cache.get("quote", XAU, 60 * 1000), "L2 有缓存");
  assert.ok(cache.getLastGood(lgKey), "last-good 有缓存");
  const usedBefore = svc.__internals().budget.totalUsed();
  assert.equal(usedBefore, 1);
  const out = svc.clearCache();                  // 同步
  assert.equal(out, undefined);
  svc.clearCache();                              // 幂等
  assert.equal(cache.get("quote", XAU, 60 * 1000), null, "L2 已清空");
  assert.equal(cache.getLastGood(lgKey), null, "last-good 已清空");
  assert.equal(svc.__internals().budget.totalUsed(), 1, "本地日预算计数不动");
  assert.equal(pa.state.calls, 1, "clearCache 零请求");
  // 清空后下一次查询重新取数（不拿已清掉的 last-good 顶替）
  pa.state.ok = false;
  pa.state.failCode = "network";
  const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "c2" }, { bypassTtl: true });
  assert.equal(r2.error.code, "network");
  assert.equal(r2.data, null, "last-good 已清空，失败不回旧数据");
  svc.dispose();
});

/* ---------- 探针槽位（A-02）与所有权自证钩子（A-03） ---------- */

test("[MC-SVC-34] 探针租期：gate 放行探针后一直不回写，租期（30s）内其余请求 probeBusy；超期重新放行探针且冷却不升级", { timeout: 10000 }, async () => {
  let clock = T0;
  const br = m.mktCreateBreaker({ now: () => clock, jitter: () => 0 });
  const k = "pa|quote.latest|global|anon";
  for (let i = 0; i < 3; i++) br.recordFailure(k, "network");
  assert.equal(br.gate(k).allowed, false, "OPEN 冷却内不放行");
  clock += 60 * 1000;
  assert.deepEqual(pick(br.gate(k), ["allowed", "probe"]), { allowed: true, probe: true }, "冷却到期放行单探针");
  assert.equal(br.gate(k).probeBusy, true, "探针未回写：其余请求 probeBusy");
  clock += 29 * 1000;
  assert.equal(br.gate(k).probeBusy, true, "租期内仍 probeBusy（不并发探测）");
  clock += 2 * 1000;                           // 距探针放行 31s ≥ 租期
  assert.deepEqual(pick(br.gate(k), ["allowed", "probe", "probeLost"]), { allowed: true, probe: true, probeLost: true }, "丢失的探针超期后重新放行");
  clock += 29 * 1000;
  assert.equal(br.gate(k).probeBusy, true, "重新放行会刷新租期起点：之后的 29s 内仍 probeBusy");
  clock += 2 * 1000;
  assert.deepEqual(pick(br.gate(k), ["allowed", "probe", "probeLost"]), { allowed: true, probe: true, probeLost: true }, "新租期到期再放行");
  br.recordFailure(k, "network");              // 新探针失败 → OPEN，这是第一次升级：60s × 2
  assert.equal(br.snapshotFor(k).openUntil - clock, 120 * 1000, "丢失的探针不计失败：冷却按 60s×2，而不是 ×4");
  br.recordSuccess(k);                         // 冷却到期后的探针成功路径不受影响
  assert.equal(br.gate(k).allowed, true, "探针成功后稳定期放行常规请求");
});

function pick(o, keys) {
  const out = {};
  for (const k of keys) out[k] = o[k];
  return out;
}

test("[MC-SVC-35] 所有权自证钩子：不通过时零上游、按 cancelled 结算、不计预算；gate 之后退出的探针槽位立即归还", { timeout: 10000 }, async () => {
  let clock = T0;
  let allowed = true;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(req) { return quotePayload(req.instrumentId, 100, clock); },
  });
  const svc = buildService([pa], { now: () => clock, upstreamAllowed: () => allowed });
  pa.state.ok = false;
  for (let i = 0; i < 3; i++) {
    await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "g-open" + i }, { bypassTtl: true });
  }
  assert.equal(pa.state.calls, 3);
  clock += 60 * 1000;                          // 冷却到期：下一次 gate 会放行半开探针
  allowed = false;
  const usedBefore = svc.__internals().budget.usageOf("pa").used;
  const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "g1" }, { bypassTtl: true });
  assert.equal(r.error && r.error.code, "cancelled", "自证不过按 cancelled 结算");
  assert.equal(pa.state.calls, 3, "自证不过：零上游调用");
  assert.equal(svc.__internals().budget.usageOf("pa").used, usedBefore, "自证不过：不计预算");
  allowed = true;
  pa.state.ok = true;
  const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "g2" }, { bypassTtl: true });
  assert.equal(r2.error, null);
  assert.equal(pa.state.calls, 4, "探针槽位已归还：下一次请求立即作为探针发出，不必等 30s 租期");
  clock += 121 * 1000;
  const r3 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "g3" }, { bypassTtl: true });
  assert.equal(r3.error, null);
  assert.equal(pa.state.calls, 5, "稳定期第 2 次有效结果 → CLOSED（探针语义未被破坏）");
  svc.dispose();
});

test("[MC-SVC-36] 探针槽位归还——凭据缺失这条提前退出路径：清掉凭据的请求不占探针位，恢复凭据后立即能探测", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1, authType: "bearer",
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(req) { return quotePayload(req.instrumentId, 100, clock); },
  });
  const svc = buildService([pa], { now: () => clock });
  svc.setCredential("anon", "k");             // 未登记的源走 anon 凭据档
  pa.state.ok = false;
  for (let i = 0; i < 3; i++) {
    await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "c-open" + i }, { bypassTtl: true });
  }
  clock += 60 * 1000;                          // 冷却到期
  svc.setCredential("anon", null);             // 凭据缺失：gate 放行探针之后、发起之前退出
  const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "c1" }, { bypassTtl: true });
  assert.equal(r.error.code, "unconfigured");
  assert.equal(pa.state.calls, 3);
  svc.setCredential("anon", "k2");
  pa.state.ok = true;
  const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "c2" }, { bypassTtl: true });
  assert.equal(r2.error, null);
  assert.equal(pa.state.calls, 4, "探针槽位已归还：恢复凭据后立即作为探针发出");
  svc.dispose();
});

test("[MC-SVC-37] 探针槽位归还——预算用尽这条提前退出路径：被预算挡下的请求不占探针位（键回到 OPEN），换日后在租期内立即能探测", { timeout: 10000 }, async () => {
  let clock = T0;
  const jn = makeProvider("jin10", {            // 预算按 providerId 判：金十报价 50/日
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, 100, clock); },
  });
  const svc = buildService([jn], { now: () => clock });
  const key = "jin10|quote.latest|OTC|jin10";      // 凭据档按 providerId 查 MKT_CREDENTIAL_PROFILES（2026-12-12 金十解禁后 jin10 档恢复），market 维取资产的 exchange
  const internal = svc.__internals();
  jn.state.ok = false;
  for (let i = 0; i < 3; i++) {
    await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "b-open" + i }, { bypassTtl: true });
  }
  assert.equal(internal.breaker.snapshotFor(key).state, "open");
  // 挪到 UTC+8 自然日结束前 20 秒：冷却早已到期，又能用「换日」腾出预算，不必等探针租期过去
  const bj = new Date(clock + 8 * 3600e3);
  clock = Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate() + 1) - 8 * 3600e3 - 20 * 1000;
  for (let i = 0; i < 50; i++) internal.budget.count("jin10", "quote.latest");   // 当日预算占满
  const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "b1" }, { bypassTtl: true });
  assert.equal(r.error && r.error.code, "unavailable", "唯一候选被预算挡下：并入 unavailable");
  assert.equal(jn.state.calls, 3, "预算用尽：零上游调用");
  assert.deepEqual(pick(internal.breaker.snapshotFor(key), ["state", "halfOpenProbe"]), { state: "open", halfOpenProbe: false },
    "被预算挡下的请求归还探针槽位：键回到 OPEN，不挂在半开探测上");
  clock += 25 * 1000;                          // 换日（预算清零）；距探针放行 25s，仍在 30s 租期内
  jn.state.ok = true;
  const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "b2" }, { bypassTtl: true });
  assert.equal(r2.error, null);
  assert.equal(jn.state.calls, 4, "租期内的下一次请求立即作为探针发出（槽位没被上一次占住）");
  svc.dispose();
});

test("[MC-SVC-38] calendar.economic 的缓存键带 minImportance：不同最低重要性的查询互不串结果，同键仍命中", { timeout: 10000 }, async () => {
  const clock = T0;                            // 北京时间 2026-12-04 16:00；三条事件都排在当天
  const events = [1, 3, 5].map((imp, i) => ({ id: "e" + imp, importance: imp, scheduledAt: Date.UTC(2026, 11, 4, 10 + i), title: "ev" + imp }));
  const cal = makeProvider("cal", {
    priority: 1,
    capabilities: [{ capability: "calendar.economic", instrumentIds: null }],
    async execute() { return { events: events.slice(), providerTimestamp: null }; },
  });
  const svc = buildService([cal], { now: () => clock });
  const run = (params, id) => svc.query({ capability: "calendar.economic", params, requestId: id });
  const ids = (r) => r.data.map((e) => e.id);
  // 先查「重要性≥5」：过滤后的子集进缓存。此前不带过滤的查询命中同一个键，只拿到 e5
  assert.deepEqual(ids(await run({ range: "today", minImportance: 5 }, "k1")), ["e5"]);
  assert.deepEqual(ids(await run({ range: "today" }, "k2")), ["e1", "e3", "e5"]);
  assert.deepEqual(ids(await run({ range: "today", minImportance: 3 }, "k3")), ["e3", "e5"]);
  assert.equal(cal.state.calls, 3, "三个键各取一次上游");
  await run({ range: "today", minImportance: 5 }, "k4");
  assert.equal(cal.state.calls, 3, "同键第二次命中缓存");
  // 反向顺序同样正确
  await run({ range: "tomorrow" }, "k5");
  assert.deepEqual(ids(await run({ range: "tomorrow", minImportance: 1 }, "k6")), []);
  assert.equal(cal.state.calls, 5);
  svc.dispose();
});

test("[MC-SVC-38b] calendar.economic 的缓存键在关键词含「|」时仍不串结果（键＝range|keyword|minImportance|窗口：重要性是 1 位整数、空位补「|」，从右往左可唯一拆回）", { timeout: 10000 }, async () => {
  // 锁定性用例：审计怀疑「keyword "a|3"」与「keyword "a" + 重要性 3」拼出同一个键——实测键分别是 today|a|3| 与 today|a|3，并不相同；
  // 这里把几种易混组合钉死，日后若改键的拼法（或放开重要性/窗口取值）而引入歧义，本例变红。
  const clock = T0;
  const events = [
    { id: "x", importance: 1, scheduledAt: Date.UTC(2026, 11, 4, 10), title: "a|3" },
    { id: "y", importance: 3, scheduledAt: Date.UTC(2026, 11, 4, 11), title: "a" },
  ];
  const cal = makeProvider("cal", {
    priority: 1,
    capabilities: [{ capability: "calendar.economic", instrumentIds: null }],
    async execute() { return { events: events.slice(), providerTimestamp: null }; },
  });
  const svc = buildService([cal], { now: () => clock });
  const run = (params, id) => svc.query({ capability: "calendar.economic", params, requestId: id });
  const ids = (r) => r.data.map((e) => e.id);
  const win = { fromMs: Date.UTC(2026, 11, 4), toMs: Date.UTC(2026, 11, 5) };
  assert.deepEqual(ids(await run({ range: "today", keyword: "a|3" }, "c1")), ["x"]);
  assert.deepEqual(ids(await run({ range: "today", keyword: "a", minImportance: 3 }, "c2")), ["y"]);
  assert.deepEqual(ids(await run({ range: "today", keyword: "a", minImportance: 3 }, "c4")), ["y"]);
  assert.equal(cal.state.calls, 2, "同键第二次命中缓存（紧跟首查：日历桶条目数有界，晚复核会因淘汰而重取）");
  assert.deepEqual(ids(await run({ range: "today", keyword: "a|3", minImportance: 3 }, "c3")), []);   // x 的重要性是 1，被过滤
  assert.deepEqual(ids(await run(Object.assign({ range: "today", keyword: "a" }, win), "c5")), ["x", "y"]);
  assert.deepEqual(ids(await run(Object.assign({ range: "today", keyword: "a", minImportance: 3 }, win), "c6")), ["y"]);
  assert.deepEqual(ids(await run(Object.assign({ range: "today", keyword: "a|3" }, win), "c7")), ["x"]);
  assert.equal(cal.state.calls, 6, "六个互不相同的键各取一次上游，没有一个命中别的键的缓存");
  svc.dispose();
});

test("[MC-SVC-39] sparkline 与分时图共享缓存，但缓存与 last-good 里始终是完整的点：降采样只在出口，两个方向的形状都对", { timeout: 10000 }, async () => {
  let clock = T0;
  const full = () => ({ points: Array.from({ length: 240 }, (_, i) => ({ timestamp: clock - (239 - i) * 60000, price: i, volume: 1 })), providerTimestamp: clock, warnings: [] });
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "chart.intraday", instrumentIds: [XAU, EUR] }],
    async execute() { return full(); },
  });
  const svc = buildService([pa], { now: () => clock });
  const intra = (id, rid, opts) => svc.query({ capability: "chart.intraday", instrumentId: id, params: { range: "1d" }, requestId: rid }, opts);
  const spark = (id, buckets, rid, opts) => svc.query({ capability: "chart.sparkline", instrumentId: id, params: { range: "1d", buckets }, requestId: rid }, opts);
  // (a) 分时图先取：sparkline 命中同一份缓存，在出口降采样，零上游
  const i1 = await intra(XAU, "i1");
  assert.equal(i1.data.points.length, 240);
  const s1 = await spark(XAU, 24, "s1");
  assert.equal(pa.state.calls, 1, "sparkline 复用分时图的缓存");
  assert.equal(s1.data.buckets, 24);
  assert.equal(s1.data.points.length, 24, "降采样后的点数等于桶数");
  // (b) 反向：sparkline 先取。此前它把降采样后的点写进共享键，随后的分时图在 TTL 内只拿到 12 个点
  const s2 = await spark(EUR, 12, "s2");
  assert.equal(s2.data.points.length, 12);
  const i2 = await intra(EUR, "i2");
  assert.equal(pa.state.calls, 2, "分时图命中 sparkline 取回的那份缓存");
  assert.equal(i2.data.points.length, 240, "分时图拿到的是完整的点");
  assert.equal(i2.data.buckets, undefined, "分时图的结果不带 buckets");
  // (c) last-good 同理：上游失败后分时图回 240 点，sparkline 回降采样后的点
  pa.state.ok = false;
  const lgIntra = await intra(XAU, "i3", { bypassTtl: true });
  assert.equal(lgIntra.quality.freshness, "stale");
  assert.equal(lgIntra.data.points.length, 240);
  const lgSpark = await spark(XAU, 24, "s3", { bypassTtl: true });
  assert.equal(lgSpark.quality.freshness, "stale");
  assert.equal(lgSpark.data.points.length, 24);
  svc.dispose();
});

test("[MC-SVC-40] L2 命中回放入缓存时的状态：partial 报价命中后仍是 partial，missingFields 不丢", { timeout: 10000 }, async () => {
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() {
      return { quotes: [{ instrumentId: XAU, price: null, change: 1, changePercent: 0.5, open: 1, high: 2, low: 0, previousClose: 1, volume: 100, providerTimestamp: T0 }], providerTimestamp: T0 };
    },
  });
  const svc = buildService([pa], { now: () => T0 });
  const r1 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "p1" });
  assert.equal(r1.quality.status, "partial");
  assert.deepEqual(r1.quality.missingFields, ["price"]);
  const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "p2" });
  assert.equal(pa.state.calls, 1, "第二次命中缓存");
  assert.equal(r2.quality.status, "partial", "此前命中恒报 ok");
  assert.deepEqual(r2.quality.missingFields, ["price"]);
  svc.dispose();
});

test("[MC-SVC-41] 预算边界：全局计数恰好到上限即无余量；恢复昨日快照作废；系统时钟回拨不清零", { timeout: 10000 }, () => {
  let clock = T0;
  const G = m.MKT_DAILY_BUDGET.global;
  const b = m.mktCreateBudget({ now: () => clock });
  for (let i = 0; i < G; i++) b.count("sina", "quote.latest");
  assert.equal(b.hasHeadroom("sina", "quote.latest"), false, "恰好等于上限：多一个都不放行");
  assert.equal(b.hasHeadroom("jin10", "calendar.economic"), false, "全局预算对不设单项预算的能力同样生效");
  assert.equal(b.count("sina", "quote.latest").day, "2026-12-04", "超预算仍可记账（让位由调用方执行）");
  // 恢复：当日快照生效
  // 恢复只经 load()（store.load 同步返回快照）：当日快照生效
  const snap = b.snapshot();
  const b2 = m.mktCreateBudget({ now: () => clock, budgetStore: { load: () => snap, save() {} } });
  b2.load();
  assert.equal(b2.totalUsed(), G + 1);
  // 时钟回拨到前一天：继续按已记的那一天计数
  clock = Date.UTC(2026, 11, 3, 8, 0, 0);
  assert.equal(b2.totalUsed(), G + 1, "回拨不重置当日计数");
  assert.equal(b2.usageOf("sina").day, "2026-12-04");
  assert.equal(b2.hasHeadroom("sina", "quote.latest"), false);
  clock = Date.UTC(2026, 11, 5, 8, 0, 0);
  assert.equal(b2.totalUsed(), 0, "真正换日才清零");
  // 恢复非今日的快照：一律作废，不让旧计数复活
  const stale = { day: "2026-12-04", global: 900, providers: { "sina|quote.latest|2026-12-04": 900 } };
  const b3 = m.mktCreateBudget({ now: () => clock, budgetStore: { load: () => stale, save() {} } });
  b3.load();
  assert.equal(b3.totalUsed(), 0, "昨日快照作废");
  assert.equal(b3.usageOf("sina").used, 0);
  const today = { day: "2026-12-05", global: 7, providers: { "sina|quote.latest|2026-12-05": 7 } };
  const b4 = m.mktCreateBudget({ now: () => clock, budgetStore: { load: () => today, save() {} } });
  b4.load();
  assert.equal(b4.totalUsed(), 7, "对照：当日快照生效");
  assert.equal(b4.usageOf("sina").used, 7);
});

test("[MC-SVC-42] 熔断器：parse 连续 3 次也开闸；resumeProfile 只解冻指定的凭据档", { timeout: 10000 }, () => {
  let clock = T0;
  const br = m.mktCreateBreaker({ now: () => clock, jitter: () => 0 });
  const k = "sina|quote.latest|OTC|anon";
  for (let i = 0; i < 2; i++) br.recordFailure(k, "parse");
  assert.equal(br.gate(k).allowed, true, "两次瞬败还不开闸");
  br.recordFailure(k, "parse");
  assert.deepEqual(pick(br.snapshotFor(k), ["state"]), { state: "open" }, "parse 是瞬败：第三次开闸");
  // 凭据档隔离：jin10 与 anon 各自冻结在 auth；解除 jin10 不动 anon
  const kj = "jin10|quote.latest|OTC|jin10";
  const ka = "sina|quote.latest|SSE|anon";
  br.recordFailure(kj, "auth");
  br.recordFailure(ka, "auth");
  br.resumeProfile("jin10");
  assert.equal(br.gate(kj).allowed, true, "jin10 档解冻");
  assert.deepEqual(pick(br.gate(ka), ["allowed", "detail"]), { allowed: false, detail: "auth-frozen" }, "anon 档不受影响");
  br.resumeProfile("anon");
  assert.equal(br.gate(ka).allowed, true);
});

test("[MC-SVC-43] 缓存惰性过期归还字节记账；TTL 边界：t == fetchedAt + ttl 即过期", { timeout: 10000 }, () => {
  let clock = T0;
  const cache = m.mktCreateCache({ now: () => clock });
  cache.set("quote", "q1", { blob: "x".repeat(1000) }, clock);
  const used = cache.bytesUsed();
  assert.ok(used > 1000);
  clock += 999;
  assert.ok(cache.get("quote", "q1", 1000), "差 1ms 仍命中");
  clock += 1;
  assert.equal(cache.get("quote", "q1", 1000), null, "恰好到期：已过期");
  assert.equal(cache.sizes().quote, 0);
  assert.equal(cache.bytesUsed(), 0, "过期条目的字节归还记账（此前只测驱逐，不测过期）");
});

test("[MC-SVC-44] qualityRequirement=fresh 且全部候选失败：即使有 last-good 也拒绝回退（stale）", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, 100, clock); },
  });
  const svc = buildService([pa], { now: () => clock });
  assert.equal((await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "f1" })).error, null);
  pa.state.ok = false;
  const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "f2", qualityRequirement: "fresh" }, { bypassTtl: true });
  assert.equal(r.data, null, "fresh 要求下不回 last-good");
  assert.equal(r.quality.status, "unavailable");
  assert.equal(r.error.code, "stale");
  // 对照：不带 fresh 的同一查询回到 last-good
  const g = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "f3" }, { bypassTtl: true });
  assert.equal(g.quality.freshness, "stale");
  assert.equal(g.data.price, 100);
  svc.dispose();
});

test("[MC-SVC-45] 熔断键带 market 维（资产的 exchange）：一个市场连败开闸不牵连同一数据源的其它市场；健康快照跨市场取最差", { timeout: 10000 }, async () => {
  let clock = T0;
  const seen = [];
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU, HSI] }],
    async execute(req) {
      seen.push(req.instrumentId);
      if (req.instrumentId === XAU) throw m.mktErr("network", "hf_ 系被反爬");
      return quotePayload(HSI, 100, clock);
    },
  });
  const svc = buildService([pa], { now: () => clock });
  for (let i = 0; i < 3; i++) {
    const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "m" + i }, { bypassTtl: true });
    assert.equal(r.error.code, "network");
  }
  const br = svc.__internals().breaker;
  assert.deepEqual(pick(br.snapshotFor("pa|quote.latest|OTC|anon"), ["state"]), { state: "open" }, "现货黄金所在的市场（OTC）开闸");
  assert.deepEqual(pick(br.snapshotFor("pa|quote.latest|HKEX|anon"), ["state"]), { state: "closed" }, "恒生所在的市场（HKEX）没有状态");
  clock += 1000;
  const hsi = await svc.query({ capability: "quote.latest", instrumentId: HSI, params: {}, requestId: "mh" }, { bypassTtl: true });
  assert.equal(hsi.error, null, "另一个市场照常请求并成功（此前 market 维恒为 global，这里被连带挡下）");
  assert.deepEqual(seen, [XAU, XAU, XAU, HSI]);
  assert.equal(svc.health().providers.find((p) => p.id === "pa").circuit.state, "open", "健康快照：同一能力跨市场取最差");
  svc.dispose();
});

test("[MC-SVC-46] applyConfig 的 routes / 启用状态即刻生效：不注入登记表时按当前启用状态重建；不带 routes 保持；只能排已登记的源；经 query() 的真实候选链跟着变", { timeout: 10000 }, async () => {
  const admission = ["sina", "tencent"].map((id) => ({ id, admission: "APPROVED", approvedAt: null, evidence: [], conditions: [], maintainerNeeds: [] }));
  const svc = m.mktCreateService({
    now: () => T0, jitter: () => 0, admission,
    config: { providers: { sina: { enabled: true }, tencent: { enabled: true } } },
    transport: { fetch() { throw new Error("must not fetch"); } },
  });
  try {
    const route = () => svc.__internals().registry.routes["quote.latest"];
    const reg0 = svc.__internals().registry;
    assert.deepEqual(route().slice().sort(), ["sina", "tencent"], "缺省：两个源都声明报价");
    svc.applyConfig({ routes: { "quote.latest": ["tencent", "sina"] } });
    assert.deepEqual(route(), ["tencent", "sina"], "运行期改路由即刻生效（此前 routes 只写不读，要等下次启动）");
    assert.notStrictEqual(svc.__internals().registry, reg0, "改了路由：登记表重建过（不是只改了 routes 这个视图）");
    const reg1 = svc.__internals().registry;
    svc.applyConfig({ refreshBaseSeconds: 60 });
    assert.deepEqual(route(), ["tencent", "sina"], "不带 routes 的补丁保持现状");
    assert.strictEqual(svc.__internals().registry, reg1, "路由和启用状态都没变：不重建（每次改设置都重建会让在途请求白白换一版适配器）");
    svc.applyConfig({ routes: { "quote.latest": ["nonexistent", "sina"] } });
    assert.deepEqual(route(), ["sina", "tencent"], "只能重排已登记的源，未登记的名字被忽略");
  } finally {
    svc.dispose(); // 断言失败也要收掉真实服务的定时器，不漏进同进程后面的用例
  }

  // 注入了登记表的夹具不重建：那是调用方自己的替身，服务不动它
  const own = m.mktBuildRegistry({ config: { providers: { sina: { enabled: true }, tencent: { enabled: true } } }, admission });
  const svcInj = m.mktCreateService({ now: () => T0, jitter: () => 0, admission, registry: own, transport: { fetch() { throw new Error("must not fetch"); } } });
  try {
    svcInj.applyConfig({ providers: { sina: { enabled: false } }, routes: { "quote.latest": ["tencent", "sina"] } });
    assert.strictEqual(svcInj.__internals().registry, own, "注入的登记表原样保留");
  } finally {
    svcInj.dispose();
  }

  // 真实适配器 + 每次都失败的传输：fallbackFrom 就是这一问实际走过的候选顺序（只看登记表会漏掉
  // 「登记表没重建」「服务不知道哪些源启用」两种生产链上的断法）
  let clock = T0; // 每问之间手动前进 10 分钟：同一问内部时钟不动（否则逐次读取会把 deadline 直接推爆）；
                  // 也让连败跳闸的源每问都过了冷却期、放行一个探针——每一问都真的走到候选链里的每个源
  const svc2 = m.mktCreateService({
    now: () => clock, jitter: () => 0, admission,
    config: { providers: { sina: { enabled: false }, tencent: { enabled: true } } },
    transport: { fetch() { throw m.mktErr("network", "injected transport down"); } },
  });
  try {
    svc2.enable();
    const tried = async (id) => {
      clock += 600000;
      const r = await svc2.query({ capability: "quote.latest", instrumentId: HSI, params: {}, requestId: id });
      assert.equal(r.error && r.error.code, "network", id + "：走到候选链里的源并失败（不是无已准入源）");
      return r.source.fallbackFrom.slice();
    };
    assert.deepEqual(await tried("q1"), ["tencent"], "启动时只启用腾讯：只走腾讯");
    svc2.applyConfig({ routes: { "quote.latest": ["tencent", "sina"] } });
    assert.deepEqual(await tried("q2"), ["tencent"], "路由里排了未启用的源也不走它：启用状态是登记表之外的第二道门");
    svc2.applyConfig({ providers: { sina: { enabled: true }, tencent: { enabled: true } } });
    assert.deepEqual(await tried("q3"), ["tencent", "sina"], "运行期启用新浪：登记表重建，新启用的源进入候选链（此前登记表停在启动时的样子，要等下次启动）");
    svc2.applyConfig({ routes: { "quote.latest": ["sina", "tencent"] } });
    assert.deepEqual(await tried("q4"), ["sina", "tencent"], "运行期改路由：候选顺序即刻跟着变");
    svc2.applyConfig({ providers: { sina: { enabled: false }, tencent: { enabled: true } } });
    assert.deepEqual(await tried("q5"), ["tencent"], "运行期停用新浪：不再进入候选链");
  } finally {
    svc2.dispose();
  }
});

test("[MC-SVC-47] news.search 的 range 是本地过滤：24h / week 只留窗口内的条目，没有发布时间的条目保留；不带 range 不过滤", { timeout: 10000 }, async () => {
  const clock = T0;
  const H = 3600e3;
  const rows = [{ id: "fresh", publishedAt: clock - 2 * H }, { id: "day", publishedAt: clock - 30 * H }, { id: "old", publishedAt: clock - 10 * 24 * H }, { id: "notime", publishedAt: null }];
  const jn = makeProvider("jin10", {
    priority: 1,
    capabilities: [{ capability: "news.search", instrumentIds: null }],
    async execute() {
      return { items: rows.map((r) => Object.assign({ providerId: "jin10", title: "t " + r.id, summary: "s", url: null, importance: null, tags: [] }, r)), cursor: null, hasMore: false, providerTimestamp: null };
    },
  });
  const svc = buildService([jn], { now: () => clock });
  const search = (params, id) => svc.query({ capability: "news.search", params, requestId: id });
  const ids = (r) => r.data.items.map((it) => it.id);
  assert.deepEqual(ids(await search({ keyword: "美联储" }, "n0")), ["fresh", "day", "old", "notime"], "不带 range：不过滤");
  assert.deepEqual(ids(await search({ keyword: "美联储", range: "24h" }, "n1")), ["fresh", "notime"]);
  assert.deepEqual(ids(await search({ keyword: "美联储", range: "week" }, "n2")), ["fresh", "day", "notime"]);
  assert.equal(jn.state.calls, 3, "三个键各取一次；过滤在本地做，不因此多打上游");
  svc.dispose();
});

test("[MC-SVC-48] news.feed 的 limit 兜底：源多给了才裁到 limit，裁过就不再续页（hasMore=false、游标不记、带 limit-trimmed 警告）；不带 limit 原样透出", { timeout: 10000 }, async () => {
  const admission = ["eastmoney"].map((id) => ({ id, admission: "APPROVED", approvedAt: null, evidence: [], conditions: [], maintainerNeeds: [] }));
  // 上游无视 pageSize、照回 8 条（现实里东财按 pageSize 给；这里模拟一个不认 limit 的源，走服务层兜底）
  const body = { code: "1", data: { fastNewsList: Array.from({ length: 8 }, (_, i) => ({ code: "c" + i, title: "t" + i, showTime: "2026-12-04 15:00" })), sortEnd: "1796317030053210" } };
  let fetches = 0;
  const svc = m.mktCreateService({
    now: () => T0, jitter: () => 0, admission,
    config: { providers: { eastmoney: { enabled: true } } },
    transport: { fetch() { fetches++; return Promise.resolve({ statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify(body), "utf8") }); } },
  });
  try {
    svc.enable();
    const r = await svc.query({ capability: "news.feed", params: { limit: 5 }, requestId: "n1" });
    assert.equal(r.error, null, "查询成功");
    assert.equal(r.data.items.length, 5, "源回了 8 条，limit=5 → 只给 5 条");
    assert.equal(r.data.hasMore, false, "裁过就按没有更多处理");
    assert.deepEqual(r.quality.warnings, ["limit-trimmed"]);
    assert.equal(svc.__internals().newsHandles.size, 0, "裁过的页不记游标：拿它续页会跳过被裁掉的条目");
    // 条数不超过 limit：不裁、不带警告，hasMore 由源决定
    const body5 = { code: "1", data: { fastNewsList: body.data.fastNewsList.slice(0, 5), sortEnd: "1796317030053210" } };
    const svc2 = m.mktCreateService({
      now: () => T0, jitter: () => 0, admission,
      config: { providers: { eastmoney: { enabled: true } } },
      transport: { fetch() { return Promise.resolve({ statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify(body5), "utf8") }); } },
    });
    try {
      svc2.enable();
      const r2 = await svc2.query({ capability: "news.feed", params: { limit: 5 }, requestId: "n2" });
      assert.equal(r2.error, null);
      assert.equal(r2.data.items.length, 5);
      assert.equal(r2.data.hasMore, true, "正好取满 limit → 源说还有更多");
      assert.deepEqual(r2.quality.warnings, []);
    } finally { svc2.dispose(); }
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-49] chart.ohlc 引擎可答：腾讯失败回退新浪；缓存键含 limit；limit 越界零请求拒绝", { timeout: 10000 }, async () => {
  const admission = ["sina", "tencent"].map((id) => ({ id, admission: "APPROVED", approvedAt: null, evidence: [], conditions: [], maintainerNeeds: [] }));
  const urls = [];
  const svc = m.mktCreateService({
    now: () => T0, jitter: () => 0, admission,
    config: { providers: { sina: { enabled: true }, tencent: { enabled: true } }, routes: { "chart.ohlc": ["tencent", "sina"] } },
    transport: {
      fetch(url) {
        urls.push(url);
        if (url.indexOf("fqkline") >= 0) return Promise.reject(new Error("tencent down"));
        return Promise.resolve({ statusCode: 200, headers: {}, bytes: Buffer.from(JSON.stringify([
          { day: "2026-12-03", open: "3600", high: "3620", low: "3590", close: "3610", volume: "10000" },
          { day: "2026-12-04", open: "3685.62", high: "3685.62", low: "3607.62", close: "3618.69", volume: "53889076000" },
        ]), "utf8") });
      },
    },
  });
  try {
    svc.enable();
    const r = await svc.query({ capability: "chart.ohlc", instrumentId: "index:SSE:000001", params: {}, requestId: "k1" });
    assert.equal(r.error, null, "查询成功");
    assert.equal(r.source.providerId, "sina", "腾讯挂了 → 回退新浪");
    assert.deepEqual(r.source.fallbackFrom, ["tencent"]);
    assert.equal(r.data.interval, "1d");
    assert.equal(r.data.bars.length, 2);
    assert.equal(r.data.bars[1].close, 3618.69);
    assert.equal(r.data.bars[1].adjustment, "none");
    assert.equal(r.timing.tradingDate, "2026-12-04", "按市场时区取交易日（日线戳是 UTC 零点，加 12 小时后取日）：" + JSON.stringify(r.timing));
    assert.equal(r.quality.freshness, "live");
    assert.deepEqual(urls.filter((u) => u.indexOf("datalen=120") >= 0).length, 1, "缺省 120 根；第一次取过之后命中缓存");
    // 换 limit = 换缓存键 → 重新取；仍是腾讯先、新浪兜底
    const r5 = await svc.query({ capability: "chart.ohlc", instrumentId: "index:SSE:000001", params: { limit: 5 }, requestId: "k2" });
    assert.equal(r5.error, null);
    assert.ok(urls.some((u) => u.indexOf("datalen=5") >= 0), "limit 透传给新浪");
    assert.ok(urls.filter((u) => u.indexOf("%2C5%2C") >= 0 || u.indexOf(",5,") >= 0).length >= 1, "也透传给腾讯");
    // 越界 limit：参数校验拒绝，零请求
    const before = urls.length;
    const bad = await svc.query({ capability: "chart.ohlc", instrumentId: "index:SSE:000001", params: { limit: 321 }, requestId: "k3" });
    assert.equal(bad.error.code, "invalid_data");
    assert.ok(/range:limit/.test(bad.error.message), "原因在 message 里：" + bad.error.message);
    assert.equal(urls.length, before);
    // 两家都没有的品种：零请求回 unavailable（黄金的日K 两家都不给）
    const gold = await svc.query({ capability: "chart.ohlc", instrumentId: "commodity:spot:XAUUSD", params: {}, requestId: "k4" });
    assert.equal(gold.error.code, "unavailable");
    assert.equal(urls.length, before);
  } finally {
    svc.dispose();
  }
});

const OHLC_SSE = "index:SSE:000001";
const ohlcBar = (day, open) => ({ timestamp: Date.UTC(2026, 11, day), open, high: open + 1, low: open - 1, close: open + 0.5, volume: 1, adjustment: "none", interval: "1d", session: "regular" });
const ohlcProvider = (id, bars) => makeProvider(id, {
  priority: 1,
  capabilities: [{ capability: "chart.ohlc", instrumentIds: [OHLC_SSE], quality: "live" }],
  execute: async () => ({ bars }),
});

test("[MC-SVC-50] chart.ohlc 服务层校验：源回的 bars 不是升序或价格非正 → invalid_data、不进缓存；providerTimestamp 取末根交易日的日期，不拿取数时刻冒充", { timeout: 10000 }, async () => {
  const run = async (p, rid) => {
    const svc = buildService([p]);
    try { return await svc.query({ capability: "chart.ohlc", instrumentId: OHLC_SSE, params: {}, requestId: rid }); } finally { svc.dispose(); }
  };
  const disordered = ohlcProvider("pa", [ohlcBar(3, 10), ohlcBar(2, 11)]);
  const r1 = await run(disordered, "v1");
  assert.equal(r1.data, null, "坏数据不给出去");
  assert.equal(r1.error.code, "invalid_data");
  assert.equal(r1.error.message, "bars not ascending");
  assert.equal(r1.quality.status, "unavailable");
  assert.equal(disordered.state.calls, 1);
  assert.equal((await run(disordered, "v2")).error.code, "invalid_data");
  assert.equal(disordered.state.calls, 2, "坏结果没进缓存：再问又走了一次源");
  const badPrice = ohlcProvider("pb", [ohlcBar(3, 10), ohlcBar(4, -5)]);
  const r2 = await run(badPrice, "v3");
  assert.equal(r2.error.code, "invalid_data");
  assert.equal(r2.error.message, "bar prices invalid");
  // 对照：合法序列照常成功；上游时间 = 末根交易日的日期（UTC 零点），不是取数时刻
  const ok = ohlcProvider("pc", [ohlcBar(3, 10), ohlcBar(4, 11)]);
  const r3 = await run(ok, "v4");
  assert.equal(r3.error, null);
  assert.equal(r3.quality.freshness, "live");
  assert.equal(r3.timing.providerTimestamp, Date.UTC(2026, 11, 4), "末根 2026-12-04 的日期");
  assert.notEqual(r3.timing.providerTimestamp, r3.timing.fetchedAt);
  assert.equal(r3.timing.tradingDate, "2026-12-04");
});

test("[MC-SVC-51] chart.ohlc 缓存 10 分钟：5 分钟内再问不走源，过了 10 分钟重取；日 K 与分时各用各的缓存桶（33 个不同的 limit 挤不掉分时）", { timeout: 10000 }, async () => {
  let clock = T0;
  const ohlc = ohlcProvider("pa", [ohlcBar(4, 10)]);
  const intraday = makeProvider("pb", {
    priority: 2,
    capabilities: [{ capability: "chart.intraday", instrumentIds: [OHLC_SSE], quality: "live" }],
    execute: async () => pointsPayload(T0 - 60e3),
  });
  const svc = buildService([ohlc, intraday], { now: () => clock });
  const q = (capability, params, rid) => svc.query({ capability, instrumentId: OHLC_SSE, params, requestId: rid });
  try {
    assert.equal((await q("chart.ohlc", {}, "o1")).error, null);
    assert.equal(ohlc.state.calls, 1);
    clock = T0 + 5 * 60e3;
    assert.equal((await q("chart.ohlc", {}, "o2")).error, null);
    assert.equal(ohlc.state.calls, 1, "5 分钟内命中缓存");
    clock = T0 + 10 * 60e3 + 1;
    assert.equal((await q("chart.ohlc", {}, "o3")).error, null);
    assert.equal(ohlc.state.calls, 2, "过了 10 分钟重新取");
    assert.equal((await q("chart.intraday", {}, "i1")).error, null);
    assert.equal(intraday.state.calls, 1);
    for (let i = 1; i <= 33; i++) assert.equal((await q("chart.ohlc", { limit: i }, "x" + i)).error, null, "limit=" + i);
    assert.equal(ohlc.state.calls, 2 + 33);
    assert.equal((await q("chart.intraday", {}, "i2")).error, null);
    assert.equal(intraday.state.calls, 1, "分时没有被日 K 的缓存项挤掉（独立桶，各 32 条）");
    // 日 K 桶自己的容量是 32：33 项只挤掉最早的那一项（limit=1），limit=2 起都还在
    assert.equal((await q("chart.ohlc", { limit: 2 }, "again")).error, null);
    assert.equal(ohlc.state.calls, 2 + 33, "limit=2 仍命中缓存");
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-52] chart.ohlc 的 tradingDate 按市场时区取：美东时区的日线（日期戳是 UTC 零点）落在交易日当天，不是前一天", { timeout: 10000 }, async () => {
  const us = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "chart.ohlc", instrumentIds: [DJI], quality: "live" }],
    execute: async () => ({ bars: [ohlcBar(4, 51143)] }),
  });
  const svc = buildService([us]);
  try {
    const r = await svc.query({ capability: "chart.ohlc", instrumentId: DJI, params: {}, requestId: "tz1" });
    assert.equal(r.error, null);
    assert.equal(r.data.bars[0].timestamp, Date.UTC(2026, 11, 4), "日期戳是 UTC 零点");
    assert.equal(r.timing.tradingDate, "2026-12-04", "2026-12-04 的日线在纽约时间也是 12-04（直接按 UTC 零点换算会算成 12-03）：" + JSON.stringify(r.timing));
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-53] 缓存命中回放取数时的新鲜度，不重新算：日 K 与快讯首次是 live、命中也是 live；报价（3 分钟前的数据）两次都是 delayed", { timeout: 10000 }, async () => {
  const probe = async (label, p, q) => {
    const svc = buildService([p]);
    try {
      const first = await svc.query(Object.assign({ requestId: "f" }, q));
      const hit = await svc.query(Object.assign({ requestId: "h" }, q));
      assert.equal(first.error, null, label);
      assert.equal(hit.error, null, label);
      assert.equal(p.state.calls, 1, label + "：第二次命中缓存");
      return [first.quality.freshness, hit.quality.freshness];
    } finally {
      svc.dispose();
    }
  };
  // 日 K：数据时间是末根交易日的日期（离取数时刻好几个小时），不能因此把命中结果算成 delayed
  assert.deepEqual(await probe("日 K", ohlcProvider("pa", [ohlcBar(4, 10)]), { capability: "chart.ohlc", instrumentId: OHLC_SSE, params: {} }), ["live", "live"]);
  // 快讯：最新一条是 1 小时前发布的，取数成功即 live；命中也回放 live
  const news = makeProvider("pb", {
    priority: 1,
    capabilities: [{ capability: "news.feed", instrumentIds: null, quality: "live" }],
    execute: async () => ({ items: [{ id: "pb:1", providerId: "pb", publishedAt: T0 - 3600e3, title: "t", importance: null, tags: [] }], cursor: null, hasMore: false, providerTimestamp: T0 - 3600e3 }),
  });
  assert.deepEqual(await probe("快讯", news, { capability: "news.feed", params: {} }), ["live", "live"]);
  // 对照：报价的新鲜度本来就按「数据时间 − 取数时刻」算，3 分钟前的报价两次都是 delayed
  const quoteP = makeProvider("pc", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [OHLC_SSE], quality: "live" }],
    execute: async () => quotePayload(OHLC_SSE, 3618.69, T0 - 180e3),
  });
  assert.deepEqual(await probe("报价", quoteP, { capability: "quote.latest", instrumentId: OHLC_SSE, params: {} }), ["delayed", "delayed"]);
});

test("[MC-SVC-54] 准入表入参 fail-closed：没传才用受审登记表；空数组 / 字符串 / null 一个都不登记——查询 unavailable、零传输调用（与登记门同口径）", { timeout: 10000 }, async () => {
  // V4 变更：金十退役改判 BLOCKED——显式启用也不登记、health 不再列 consentOk 条目；
  // 「登记门挡下的源 health 仍可见」不变量改由凭据门源 tickflow（APPROVED+needsCredential）体现
  const allOn = { providers: { sina: { enabled: true }, tencent: { enabled: true }, eastmoney: { enabled: true }, tickflow: { enabled: true } } };
  const mk = (admission) => {
    let fetches = 0;
    const deps = { now: () => T0, jitter: () => 0, config: allOn, transport: { fetch() { fetches++; throw new Error("must not fetch"); } } };
    if (admission !== undefined) deps.admission = admission;
    const svc = m.mktCreateService(deps);
    svc.enable();
    return { svc, fetches: () => fetches };
  };
  // 畸形入参：登记表为空 → 任何查询 unavailable、零传输调用；health 不列任何源
  for (const badTable of [[], "APPROVED", null]) {
    const { svc, fetches } = mk(badTable);
    try {
      const r = await svc.query({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD" });
      assert.equal(r.error.code, "unavailable", "admission=" + JSON.stringify(badTable));
      assert.equal(r.data, null);
      const h = await svc.health();
      assert.deepEqual(h.providers, [], "admission=" + JSON.stringify(badTable) + "：没有已登记的源");
      assert.equal(fetches(), 0, "零传输调用");
    } finally { svc.disable(); }
  }
  // 没传 admission：才用受审登记表——三源已登记；tickflow APPROVED+needsCredential 无凭据不登记，
  // health 补 consentOk:false 条目保持可见（V4 凭据门：原金十自备 Token 模式的后继）
  const { svc, fetches } = mk(undefined);
  try {
    const h = await svc.health();
    assert.deepEqual(h.providers.map((p) => p.id).sort(), ["eastmoney", "sina", "tencent", "tickflow"], "受审登记表：三源已登记；tickflow 凭据门挡下，health 可见");
    assert.equal(h.providers.find((p) => p.id === "tickflow").consentOk, false, "tickflow 未登记（needsCredential 无凭据）：health 条目 consentOk:false");
    assert.equal(h.providers.find((p) => p.id === "tickflow").gateReason, "credential", "gateReason 照实说：拦它的是凭据门（填 key 即解，重开无效）");
    assert.equal(h.providers.find((p) => p.id === "sina").consentOk, true, "已登记源 consentOk:true");
    assert.equal(h.providers.find((p) => p.id === "jin10"), undefined, "金十退役（BLOCKED）：显式启用也不登记、health 不列");
    assert.equal(fetches(), 0, "登记本身不联网");
  } finally { svc.disable(); }
});

test("[MC-SVC-84] needsCredential 凭据门（V4 tickflow 自备 API key 模式）：无 key 不登记不进路由链；setCredential 后按指纹变化即刻重建入册；清 key 出册", { timeout: 10000 }, async () => {
  // V4 变更：金十退役（BLOCKED，准入+凭据也不再入册），凭据门用例改用在册后继 tickflow
  //（APPROVED + needsCredential：官方规范已核、用户自备 x-api-key、默认关闭）
  const cfg = { providers: { tickflow: { enabled: true } } };
  const mk2 = () => {
    let fetches = 0;
    const svc = m.mktCreateService({ now: () => T0, jitter: () => 0, config: cfg, transport: { fetch() { fetches++; throw new Error("must not fetch"); } } });
    svc.enable();
    return { svc, ids: () => svc.__internals().registry.providers.map((p) => p.id), fetches: () => fetches };
  };
  // 无 key：不登记（查询直接落空，不在 tickflow 上空转）
  {
    const { svc, ids, fetches } = mk2();
    try { assert.deepEqual(ids(), [], "无 key：tickflow 不登记"); assert.equal(fetches(), 0); } finally { svc.disable(); }
  }
  // 设 key → setCredential 触发重建，立即入册；清 key → 出册
  {
    const { svc, ids } = mk2();
    try {
      svc.setCredential("tickflow", "tok-tickflow-0001");
      assert.deepEqual(ids(), ["tickflow"], "setCredential 后即刻重建入册");
      svc.setCredential("tickflow", null);
      assert.deepEqual(ids(), [], "清 key 后出册");
    } finally { svc.disable(); }
  }
  // 有 consent 记录（与登记状态相符）但无 key → 照旧不登记：consent 门放行只解决「记录相符」，
  // 凭据门独立判定
  {
    const svc = m.mktCreateService({ now: () => T0, jitter: () => 0, config: { providers: { tickflow: { enabled: true } }, market_provider_consents: { tickflow: { admission: "APPROVED", at: 1 } } }, transport: { fetch() { throw new Error("x"); } } });
    svc.enable();
    try { assert.deepEqual(svc.__internals().registry.providers.map((p) => p.id), [], "记录相符+无 key：凭据门独立拦下"); } finally { svc.disable(); }
  }
});

/* ---------- 手动刷新完整 spec 透传（D19/E03）与快讯游标句柄（D17/P1-03/M12）、分时逐点校验（P1-01） ---------- */

function refreshFixture() {
  let clock = T0;
  const seen = [];
  const p = makeProvider("pa", {
    priority: 1,
    capabilities: [
      { capability: "quote.latest", instrumentIds: [XAU, EUR] },
      { capability: "quote.batch", instrumentIds: [XAU, EUR] },
      { capability: "chart.intraday", instrumentIds: [XAU] },
    ],
    async execute(req) {
      seen.push(req);
      if (req.capability === "chart.intraday") return pointsPayload(clock);
      if (req.capability === "quote.batch") {
        return { quotes: (req.params ? req.params.instrumentIds : req.instrumentIds || []).map((id) => ({ instrumentId: id, price: 5, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: clock })), providerTimestamp: clock };
      }
      return quotePayload(req.instrumentId, 100, clock - 5000);
    },
  });
  const svc = buildService([p], { now: () => clock });
  return { svc, p, seen, clockRef: () => clock };
}

test("[MC-SVC-55] 手动刷新以完整 spec 透传（D19/E03）：watchlist 的 instrumentIds 进 params 且等于传入列表；空自选 → [] 零请求；quote 缺 instrumentId → invalid_data 零请求，带 id 同刷 quote.latest + chart.intraday（range 透传、缺省 1d）；chip 刷新指定品种（缺省默认芯片）", { timeout: 10000 }, async () => {
  const { svc, p, seen } = refreshFixture();
  try {
    // watchlist：instrumentIds 必须在 params 里（查询顶层会被参数白名单拒绝）
    const rw = await svc.refresh({ scope: "watchlist", instrumentIds: [XAU, EUR] });
    assert.equal(rw.length, 1);
    assert.equal(rw[0].error, null, "自选批量刷新成功");
    const batchReq = seen.find((r) => r.capability === "quote.batch");
    assert.ok(batchReq, "到达 provider");
    assert.deepEqual(batchReq.params.instrumentIds, [XAU, EUR].sort(), "instrumentIds 在 params 里且等于传入列表（校验器排序后）");
    assert.deepEqual(batchReq.instrumentIds, [XAU, EUR].sort(), "路由层拿到的也是同一份列表");
    // 空自选 / 缺字段：零任务零请求
    const callsBefore = p.state.calls;
    assert.deepEqual(await svc.refresh({ scope: "watchlist", instrumentIds: [] }), []);
    assert.deepEqual(await svc.refresh({ scope: "watchlist" }), []);
    assert.equal(p.state.calls, callsBefore, "空自选不出网");
    // quote：缺 instrumentId → invalid_data，零请求
    const rq0 = await svc.refresh({ scope: "quote" });
    assert.equal(rq0.length, 1);
    assert.equal(rq0[0].error.code, "invalid_data");
    assert.equal(p.state.calls, callsBefore, "缺 instrumentId 不出网");
    // quote：带 id（+range）→ 同时刷 quote.latest 与 chart.intraday，range 透传
    seen.length = 0;
    const rq = await svc.refresh({ scope: "quote", instrumentId: XAU, range: "4h" });
    assert.equal(rq.length, 2);
    assert.equal(rq[0].error, null);
    assert.equal(rq[0].data.instrumentId, XAU, "第一笔是 quote.latest");
    assert.equal(rq[1].error, null);
    assert.deepEqual(rq[1].data, { instrumentId: XAU, range: "4h", points: [{ timestamp: T0, price: 1, volume: 1 }] }, "第二笔是 chart.intraday，range 透传");
    assert.deepEqual(seen.map((r) => r.capability), ["quote.latest", "chart.intraday"]);
    assert.deepEqual(seen[1].params, { range: "4h" });
    // range 缺省 1d
    const rq2 = await svc.refresh({ scope: "quote", instrumentId: XAU });
    assert.equal(rq2.length, 2);
    assert.equal(rq2[1].data.range, "1d", "range 缺省 1d");
    // chip：指定品种；缺省默认芯片
    const rc = await svc.refresh({ scope: "chip", instrumentId: EUR });
    assert.equal(rc.length, 1);
    assert.equal(rc[0].data.instrumentId, EUR, "chip 刷新引擎指定的芯片品种");
    const rc2 = await svc.refresh({ scope: "chip" });
    assert.equal(rc2[0].data.instrumentId, XAU, "缺省默认芯片品种");
    // 未知 scope：invalid_data（V4 scope 扩为 chip/watchlist/quote/calendar/news/macro；未知 scope 仍拒绝——
    // 评审 2026-12-09：引擎接入时误删了拒绝分支、曾静默回 []，已修，本断言保持原样）
    assert.equal((await svc.refresh({ scope: "nope" }))[0].error.code, "invalid_data");
  } finally {
    svc.dispose();
  }
});

function newsPage(n, cursor, hasMore) {
  return {
    items: [{ id: "p" + n, providerId: "pn", publishedAt: T0, title: "t" + n, summary: "s", url: null, importance: null, tags: [] }],
    cursor, hasMore, providerTimestamp: T0,
  };
}

/* D17/P1-03/M12 快讯游标句柄化：对外只交付服务层铸造的不透明句柄（≤64 字符、[0-9A-Za-z._:-]），
 * 上游真实游标（sortEnd 等）只存在服务端绑定里；result.data = {items, hasMore, cursor, reset?}。 */
function newsFixture(nowFn) {
  const pages = { "": newsPage(1, "raw-1", true), "raw-1": newsPage(2, "raw-2", true), "raw-2": newsPage(3, null, false) };
  const pn = makeProvider("pn", {
    priority: 1,
    capabilities: [{ capability: "news.feed", instrumentIds: null }],
    async execute(req) {
      const cur = req.params && req.params.cursor != null ? String(req.params.cursor) : "";
      return pages[cur] || pages[""];
    },
  });
  const svc = buildService([pn], { now: nowFn || (() => T0) });
  return { svc, pn };
}

test("[MC-SVC-56] 快讯游标句柄化（D17）：三页翻页每页拿到不同合法句柄、末页 cursor=null；句柄不含上游 token；上游真实游标只在服务端换入；陌生句柄不报错、回首屏 + reset:true", { timeout: 10000 }, async () => {
  const { svc, pn } = newsFixture();
  try {
    const q = (params, id) => svc.query({ capability: "news.feed", params, requestId: id });
    const r1 = await q({}, "n1");
    assert.equal(r1.error, null);
    assert.equal(r1.data.items[0].id, "p1");
    assert.equal(r1.data.hasMore, true);
    const H1 = r1.data.cursor;
    assert.equal(typeof H1, "string", "首页交付句柄");
    assert.notEqual(H1, "raw-1", "句柄不是上游 token");
    assert.ok(H1.indexOf("raw") < 0, "句柄不外泄上游游标原文");
    assert.match(H1, /^[0-9A-Za-z._:-]{1,64}$/, "句柄 ≤64 字符、字符集 [0-9A-Za-z._:-]：" + H1);
    // 第二页：句柄换入上游真实游标（服务端绑定），新句柄不同
    const r2 = await q({ cursor: H1 }, "n2");
    assert.equal(r2.error, null);
    assert.equal(r2.data.items[0].id, "p2", "句柄续页成功");
    assert.equal(pn.state.lastRequest.params.cursor, "raw-1", "到达 provider 的是上游真实游标，不是句柄");
    const H2 = r2.data.cursor;
    assert.ok(H2 && H2 !== H1 && /^[0-9A-Za-z._:-]{1,64}$/.test(H2), "每页句柄不同且合法");
    // 末页：hasMore:false → cursor:null
    const r3 = await q({ cursor: H2 }, "n3");
    assert.equal(r3.error, null);
    assert.equal(r3.data.items[0].id, "p3");
    assert.equal(r3.data.hasMore, false);
    assert.equal(r3.data.cursor, null, "末页不交付句柄");
    assert.equal(r3.data.reset, undefined);
    assert.equal(pn.state.lastRequest.params.cursor, "raw-2");
    // 陌生句柄：不报错，回新首屏 + reset:true；provider 收不到游标
    const r4 = await q({ cursor: "mkn.unknown-handle" }, "n4");
    assert.equal(r4.error, null);
    assert.equal(r4.data.items[0].id, "p1", "陌生句柄回首屏");
    assert.equal(r4.data.reset, true, "陌生句柄带 reset:true");
    assert.equal(pn.state.lastRequest.params.cursor, null, "provider 收到的是首屏请求");
    assert.ok(r4.data.cursor && r4.data.cursor !== H1 && /^[0-9A-Za-z._:-]{1,64}$/.test(r4.data.cursor), "重置后的首屏照常交付新句柄");
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-57] 句柄注册表有界且可失效（D17）：31 分钟后旧句柄回首屏 + reset:true；第 129 个句柄挤掉最老的；clearCache 同步清空；换代际（凭据更替）旧句柄失效", { timeout: 10000 }, async () => {
  // 假时钟：TTL 30 分钟，取用时惰性检查
  let clock = T0;
  {
    const { svc, pn } = newsFixture(() => clock);
    try {
      const r1 = await svc.query({ capability: "news.feed", params: {}, requestId: "t1" });
      const H1 = r1.data.cursor;
      clock = T0 + 31 * 60 * 1000;
      const r2 = await svc.query({ capability: "news.feed", params: { cursor: H1 }, requestId: "t2" });
      assert.equal(r2.error, null, "过期句柄不报错");
      assert.equal(r2.data.items[0].id, "p1", "31 分钟后旧句柄回首屏");
      assert.equal(r2.data.reset, true);
      assert.equal(pn.state.lastRequest.params.cursor, null, "过期句柄不出续页请求");
    } finally { svc.dispose(); }
  }
  // LRU ≤128：插入第 129 个句柄后最老的失效，其余仍可用
  {
    const { svc, pn } = newsFixture();
    try {
      const handles = [];
      for (let i = 0; i < 129; i++) {
        const r = await svc.query({ capability: "news.feed", params: {}, requestId: "e" + i }, { bypassTtl: true });
        handles.push(r.data.cursor);
      }
      assert.equal(svc.__internals().newsHandles.size, 128, "注册表 ≤128 条");
      const rOld = await svc.query({ capability: "news.feed", params: { cursor: handles[0] }, requestId: "old" });
      assert.equal(rOld.data.reset, true, "被挤掉的最老句柄回首屏 + reset:true");
      const rNew = await svc.query({ capability: "news.feed", params: { cursor: handles[127] }, requestId: "new" });
      assert.equal(rNew.error, null);
      assert.equal(rNew.data.items[0].id, "p2", "仍在注册表里的句柄照常续页");
      assert.equal(pn.state.lastRequest.params.cursor, "raw-1", "续页换入上游游标");
    } finally { svc.dispose(); }
  }
  // clearCache 同步清空注册表；换代际（凭据更替）旧句柄失效
  {
    const { svc } = newsFixture();
    try {
      const r1 = await svc.query({ capability: "news.feed", params: {}, requestId: "c1" });
      const H1 = r1.data.cursor;
      svc.clearCache();
      assert.equal(svc.__internals().newsHandles.size, 0, "clearCache 同步清空注册表");
      const r2 = await svc.query({ capability: "news.feed", params: { cursor: H1 }, requestId: "c2" });
      assert.equal(r2.data.reset, true, "clearCache 后旧句柄回首屏 + reset:true");
      const r3 = await svc.query({ capability: "news.feed", params: {}, requestId: "c3" }, { bypassTtl: true });
      const H3 = r3.data.cursor;
      svc.setCredential("anon", "k1");            // 代际更替
      const r4 = await svc.query({ capability: "news.feed", params: { cursor: H3 }, requestId: "c4" });
      assert.equal(r4.data.reset, true, "换代际后旧句柄回首屏 + reset:true");
    } finally { svc.dispose(); }
  }
});

test("[MC-SVC-59] CLOSED 态真实上游超时按瞬败计数（D21）：连续 3 次 timeout → OPEN、第 4 次零请求 circuit-open；排队取消与 deadline 耗尽这类「没到上游」的结算不推进熔断", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { throw m.mktErr("timeout", "upstream deadline"); },
  });
  const svc = buildService([pa], { now: () => clock });
  const key = "pa|quote.latest|OTC|anon";
  for (let i = 0; i < 3; i++) {
    const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "t" + i }, { bypassTtl: true });
    assert.equal(r.error.code, "timeout", "第 " + (i + 1) + " 次真实超时");
  }
  assert.equal(pa.state.calls, 3);
  assert.equal(svc.__internals().breaker.snapshotFor(key).state, "open", "连续 3 次真实超时开闸（此前 timeout 走 recordInconclusive 永不 OPEN）");
  clock += 1000;
  const r4 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "t4" }, { bypassTtl: true });
  assert.equal(pa.state.calls, 3, "OPEN 期间零请求");
  assert.equal(r4.error.code, "unavailable");
  assert.deepEqual(svc.__internals().breaker.gate(key), { allowed: false, detail: "circuit-open", openUntil: svc.__internals().breaker.snapshotFor(key).openUntil }, "unavailable/circuit-open");
  svc.dispose();

  // 对照：排队取消与 deadline 耗尽是「没到上游」的本地结算，不推进熔断计数
  let clock2 = T0;
  const pb = makeProvider("pb", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU, EUR, HSI, DJI, N225] }],
    async execute(req) { return quotePayload(req.instrumentId, 1, clock2); },
  });
  const svc2 = buildService([pb], { now: () => clock2 });
  const key2 = "pb|quote.latest|OTC|anon";
  pb.state.hold = true;
  const qs = [];
  for (const id of [XAU, EUR]) qs.push(svc2.query({ capability: "quote.latest", instrumentId: id, params: {}, requestId: "q" + qs.length }, { bypassTtl: true }));   // 占满单源 2 闸位
  await settle();
  for (const id of [HSI, DJI, N225]) qs.push(svc2.query({ capability: "quote.latest", instrumentId: id, params: {}, requestId: "q" + qs.length }, { bypassTtl: true }));   // 排队
  await settle();
  assert.equal(svc2.__internals().gates.waiting(), 3, "三个排队者");
  clock2 = T0 + 11 * 1000;                     // 排队者的 10s 总 deadline 已过
  pb.release();                                // 闸位腾出：排队者按 deadline-exhausted 结算（没到上游）
  const rs = await Promise.all(qs);
  assert.equal(pb.state.calls, 2, "排队者从未到上游（只计两笔在途）");
  assert.equal(rs.filter((r) => r.error && r.error.code === "unavailable" && /deadline/.test(r.error.message)).length, 3, "排队者按没到上游结算");
  assert.equal(svc2.__internals().breaker.snapshotFor(key2).state, "closed", "没到上游的结算不推进熔断（若按瞬败计 3 次这里已是 OPEN）");
  clock2 += 121 * 1000;
  pb.state.hold = false;
  const r5 = await svc2.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "after" }, { bypassTtl: true });
  assert.equal(r5.error, null, "后续请求照常发出（熔断未被本地结算推开）");
  svc2.dispose();
});

/* ---------- ADR D22（P1-06）：队列硬上限 / waiter 可取消到期 / 预算按真实 HTTP 计 ---------- */

test("[MC-SVC-60] 排队中取消即时结算，不等闸位（D22）：AbortSignal 触发后 waiter 立即出队并按 cancelled 结算，在途请求与闸位不受影响", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU, EUR, HSI] }],
    async execute(req) { return quotePayload(req.instrumentId, 1, clock); },
  });
  const svc = buildService([pa], { now: () => clock });
  pa.state.hold = true;
  const c1 = new AbortController();
  const c2 = new AbortController();
  const c3 = new AbortController();
  const q1 = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "c1" }, { bypassTtl: true, signal: c1.signal });
  const q2 = svc.query({ capability: "quote.latest", instrumentId: EUR, params: {}, requestId: "c2" }, { bypassTtl: true, signal: c2.signal });
  await settle();
  assert.equal(pa.state.calls, 2, "单源并发 2：两笔在途");
  const q3 = svc.query({ capability: "quote.latest", instrumentId: HSI, params: {}, requestId: "c3" }, { bypassTtl: true, signal: c3.signal });
  await settle();
  assert.equal(svc.__internals().gates.waiting(), 1, "第三笔排队");
  let settled = null;
  q3.then((v) => { settled = v; });
  c3.abort();                                  // 排队中取消：立即结算，不等闸位
  await settle();
  assert.notEqual(settled, null, "排队取消即时结算（在途仍挂着，闸位没腾出）");
  assert.equal(settled.error.code, "cancelled");
  assert.equal(svc.__internals().gates.waiting(), 0, "waiter 已从队列移除");
  assert.equal(svc.__internals().gates.stats().global, 2, "在途闸位不受影响");
  assert.equal(pa.state.calls, 2, "取消不触发上游调用");
  pa.release();
  await Promise.all([q1, q2]);
  const internal = svc.__internals();
  assert.equal(internal.gates.stats().global, 0, "结算后闸位归零（取消的 waiter 没有占坑也没有误放闸位）");
  assert.ok(Object.values(internal.gates.stats().providers).every((v) => v >= 0), "单源计数无负数");
  svc.dispose();
});

test("[MC-SVC-61] 队列硬上限 64（D22）：4 在途 + 64 排队之后，第 69 笔即时 queue-full 拒绝并计诊断，不入队无限等", { timeout: 10000 }, async () => {
  let clock = T0;
  const mk = (id, priority) => makeProvider(id, {
    priority,
    capabilities: [
      { capability: "quote.latest", instrumentIds: m.MKT_INSTRUMENTS.map((i) => i.id) },
      { capability: "chart.intraday", instrumentIds: m.MKT_INSTRUMENTS.map((i) => i.id) },
    ],
    async execute(req) {
      if (req.capability === "chart.intraday") return pointsPayload(clock);
      return quotePayload(req.instrumentId, 1, clock);
    },
  });
  const pa = mk("pa", 1);
  const pb = mk("pb", 2);
  const svc = buildService([pa, pb], { now: () => clock });
  const internals = svc.__internals();
  // 候选链串行：pa（首选）占满单源 2 闸位，其余在 pa 的队列排队 → 2 在途 + 64 排队，第 67 笔起 queue-full
  pa.state.hold = true;
  pb.state.hold = true;
  const ids = m.MKT_INSTRUMENTS.map((i) => i.id);
  const qs = [];
  for (let i = 0; i < 69; i++) {
    const id = ids[i % ids.length];
    const cap = i < ids.length ? "quote.latest" : "chart.intraday";
    qs.push(svc.query({ capability: cap, instrumentId: id, params: cap === "chart.intraday" ? { range: "1d" } : {}, requestId: "s" + i }, { bypassTtl: true }));
  }
  await settle();
  assert.equal(internals.gates.stats().global, 2, "单源 2 在途（pa 是每条链的首选）");
  assert.equal(internals.gates.waiting(), 64, "排队恰好 64 个（硬上限）");
  pa.state.hold = false;
  pb.state.hold = false;
  pa.release();
  pb.release();
  const full = await Promise.all(qs);
  const rejected = full.filter((r) => r.error && r.error.code === "unavailable" && /queue/.test(r.error.message));
  assert.equal(rejected.length, 3, "队列满之后的 3 笔被 queue-full 即时拒绝（69 = 2 在途 + 64 排队 + 3 拒绝）");
  assert.equal(svc.health().counters.queueFull, 3, "queue-full 计入诊断");
  assert.equal(internals.gates.stats().global, 0, "结算后闸位归零");
  svc.dispose();
});

test("[MC-SVC-62] 预算按真实出网 HTTP 计（D22）：一次 execute 内两次翻页计 2 次；预算只剩 1 时第二次 HTTP 被拒（budget）且 execute 已计 providerExecutions", { timeout: 10000 }, async () => {
  let clock = T0;
  const day = new Date(clock + 8 * 3600e3).toISOString().slice(0, 10);
  const pages = (request, call) => ({
    quotes: [{ instrumentId: request.instrumentId, price: 1, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: clock }],
    providerTimestamp: clock,
  });
  const mkJin = () => makeProvider("jin10", {
    priority: 1, authType: "bearer",
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(request, call) {
      // 数据源内部翻页：每页一次真实 HTTP，发起前过预算回调（同步临界区）；被拒则该 HTTP 不发起
      if (typeof call.beforeHttp === "function" && !call.beforeHttp()) throw m.mktErr("budget", "page 1 over budget");
      if (typeof call.beforeHttp === "function" && !call.beforeHttp()) throw m.mktErr("budget", "page 2 over budget");
      return pages(request, call);
    },
  });
  // ① 两次 HTTP 计 2 次；execute 计 providerExecutions
  const svc1 = m.mktCreateService({
    now: () => clock, jitter: () => 0,
    registry: (() => {
      const p = mkJin();
      const routes = Object.create(null);
      routes["quote.latest"] = ["jin10"];
      return { instruments: m.MKT_INSTRUMENTS, providers: [p], routes };
    })(),
    admission: [{ id: "jin10", admission: "APPROVED", approvedAt: null, evidence: [], conditions: [], maintainerNeeds: [] }],
    config: { providers: { jin10: { enabled: true } } },
    transport: { fetch() { throw new Error("no real network"); } },
  });
  svc1.setCredential("jin10", "k");             // 2026-12-12 金十解禁：夹具源 jin10 有自己的凭据档
  svc1.enable();
  const r1 = await svc1.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "h1" });
  assert.equal(r1.error, null);
  assert.equal(svc1.__internals().budget.usageOf("jin10").used, 2, "两次翻页 HTTP 各计一次（此前按 execute 算 1 次）");
  assert.equal(svc1.health().counters.httpAttempts, 2, "health 暴露 httpAttempts 维度");
  assert.equal(svc1.health().counters.providerExecutions, 1, "providerExecutions 只按 execute 计，只进诊断");
  svc1.dispose();
  // ② 预算只剩 1：第一次 HTTP 占掉最后一格，第二次 HTTP 被拒（budget）——超额不再漏计
  const budgetStore = { loaded: { day, global: 4999, providers: {} }, load() { return this.loaded; }, save() {} };
  const svc2 = m.mktCreateService({
    now: () => clock, jitter: () => 0, budgetStore,
    registry: (() => {
      const p = mkJin();
      const routes = Object.create(null);
      routes["quote.latest"] = ["jin10"];
      return { instruments: m.MKT_INSTRUMENTS, providers: [p], routes };
    })(),
    admission: [{ id: "jin10", admission: "APPROVED", approvedAt: null, evidence: [], conditions: [], maintainerNeeds: [] }],
    config: { providers: { jin10: { enabled: true } } },
    transport: { fetch() { throw new Error("no real network"); } },
  });
  svc2.setCredential("jin10", "k");
  svc2.enable();
  const r2 = await svc2.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "h2" });
  assert.notEqual(r2.error, null, "第二次 HTTP 被预算拒 → 链尾 unavailable");
  assert.equal(svc2.__internals().budget.totalUsed(), 5000, "预算恰好用满，不超发");
  assert.equal(svc2.health().counters.providerExecutions, 1, "execute 已计 providerExecutions");
  assert.equal(svc2.health().counters.httpAttempts, 1, "被拒的第二次 HTTP 不计 httpAttempts（没发起）");
  svc2.dispose();
});

test("[MC-SVC-63] 闸位+计数同临界区（D22）：并发 hammer 后预算恰好用满（used ≤ 限额且无超发无负数），闸位全部归还", { timeout: 10000 }, async () => {
  let clock = T0;
  const day = new Date(clock + 8 * 3600e3).toISOString().slice(0, 10);
  const budgetStore = { loaded: { day, global: 5000 - 20, providers: {} }, load() { return this.loaded; }, save() {} };
  const pa = makeProvider("jin10", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: m.MKT_INSTRUMENTS.map((i) => i.id) }],
    async execute(request, call) {
      if (typeof call.beforeHttp === "function" && !call.beforeHttp()) throw m.mktErr("budget", "over budget");
      return quotePayload(request.instrumentId, 1, clock);
    },
  });
  const svc = m.mktCreateService({
    now: () => clock, jitter: () => 0, budgetStore,
    registry: (() => {
      const routes = Object.create(null);
      routes["quote.latest"] = ["jin10"];
      return { instruments: m.MKT_INSTRUMENTS, providers: [pa], routes };
    })(),
    admission: [{ id: "jin10", admission: "APPROVED", approvedAt: null, evidence: [], conditions: [], maintainerNeeds: [] }],
    config: { providers: { jin10: { enabled: true } } },
    transport: { fetch() { throw new Error("no real network"); } },
  });
  svc.enable();
  const ids = m.MKT_INSTRUMENTS.map((i) => i.id);
  assert.ok(ids.length >= 30, "需要至少 30 个品种做 hammer：" + ids.length);
  const qs = ids.slice(0, 30).map((id, i) =>
    svc.query({ capability: "quote.latest", instrumentId: id, params: {}, requestId: "h" + i }, { bypassTtl: true }));
  const rs = await Promise.all(qs);
  assert.equal(svc.__internals().budget.totalUsed(), 5000, "并发 hammer 后恰好用满 20 格预算（余量 20，30 笔并发不超发）");
  assert.equal(rs.filter((r) => r.error == null).length, 20, "20 笔拿到数据");
  assert.equal(rs.filter((r) => r.error != null && r.error.code === "unavailable").length, 10, "其余 10 笔预算静默让位（链尾 unavailable）");
  const gs = svc.__internals().gates.stats();
  assert.equal(gs.global, 0, "闸位全部归还");
  assert.ok(Object.values(gs.providers).every((v) => v >= 0 && v <= 2), "单源计数落在 [0,2]，无负数");
  svc.dispose();
});

test("[MC-SVC-64] gates 单元（D22）：waiter 携带绝对到期与取消信号——到点即从队列移除并即时结算，不等闸位", { timeout: 10000 }, async () => {
  const gates = m.mktCreateGates({ now: () => Date.now() });
  const g1 = gates.acquire("p", 0);
  const g2 = gates.acquire("p", 0);
  await settle();
  assert.deepEqual([gates.stats().global, gates.stats().providers.p], [2, 2], "两个闸位在途");
  // 到点：deadlineAt 120ms 后仍未放行 → 即时 deadline 结算（真实时钟）
  const g3 = gates.acquire("p", 0, { deadlineAt: Date.now() + 120 });
  let deadlineResult = null;
  g3.then((v) => { deadlineResult = v; });
  await new Promise((r) => setTimeout(r, 350));
  assert.notEqual(deadlineResult, null, "到点即时结算，不等闸位");
  assert.deepEqual(deadlineResult, { ok: false, reason: "deadline" });
  assert.equal(gates.waiting(), 0, "到期 waiter 已出队");
  // 取消：AbortSignal 立即结算
  const ac = new AbortController();
  const g4 = gates.acquire("p", 0, { signal: ac.signal });
  let cancelResult = null;
  g4.then((v) => { cancelResult = v; });
  await settle();
  ac.abort();
  await settle();
  assert.deepEqual(cancelResult, { ok: false, reason: "cancelled" }, "取消即时结算");
  assert.equal(gates.waiting(), 0);
  // 已取消的 signal 进入 acquire：立即返回 cancelled，不入队
  ac.abort();
  assert.deepEqual(await gates.acquire("p", 0, { signal: ac.signal }), { ok: false, reason: "cancelled" });
  // 队列满：单元级 4 全局闸位里 2 个被 q0/q1 占走、64 个排队后，第 67 个 acquire queue-full
  const fillers = [];
  for (let i = 0; i < 66; i++) fillers.push(gates.acquire("q" + (i % 4), i % 2));
  await settle();
  assert.equal(gates.waiting(), 64, "排队硬上限 64（2 个 filler 已在途）");
  assert.deepEqual(await gates.acquire("q0", 0), { ok: false, reason: "queue-full" });
  gates.cancelAll();
  let cancelledCount = 0;
  let grantedCount = 0;
  for (const f of fillers) {
    const v = await f;
    if (v.reason === "cancelled") cancelledCount++;
    else if (v.ok === true) grantedCount++;
  }
  assert.equal(cancelledCount, 64, "cancelAll 放行全部 64 个排队者");
  assert.equal(grantedCount, 2, "已放行的在途 filler 不受影响");
  gates.release("p");
  gates.release("p");
  gates.release("q0");                          // 在途 filler 的闸位归还
  gates.release("q1");
  assert.deepEqual([await g1, await g2], [{ ok: true }, { ok: true }]);
  assert.deepEqual(gates.stats(), { global: 0, providers: {} });
});

/* ---------- ADR D20（P1-04）：BatchPlanner 按源拆批 ---------- */

function batchFixture(providers, nowFn) {
  let clock = T0;
  const svc = buildService(providers, { now: nowFn || (() => clock) });
  return { svc, clockRef: () => clock };
}

test("[MC-SVC-65] BatchPlanner 混合三资产（D20）：XAU+USDCNH+SPX 按声明分组——新浪批 2 项、腾讯批 1 项共 2 次 HTTP（不是 1 源拒绝也不是 3 次单请求），输出按输入首次出现顺序，逐项 source/timing/quality/error", { timeout: 10000 }, async () => {
  const sina = makeProvider("sina", {
    priority: 1,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU, CNH] }],   // 新浪无 SPX
    async execute(request) {
      return { quotes: (request.instrumentIds || []).map((id) => ({ instrumentId: id, price: 1, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: T0 })), providerTimestamp: T0 };
    },
  });
  const tencent = makeProvider("tencent", {
    priority: 2,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU, SPX] }],   // 腾讯无 USDCNH
    async execute(request) {
      return { quotes: (request.instrumentIds || []).map((id) => ({ instrumentId: id, price: 2, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: T0 })), providerTimestamp: T0 };
    },
  });
  const { svc } = batchFixture([sina, tencent]);
  try {
    const ids = [XAU, CNH, SPX];               // 校验器排序后仍是这个顺序（字典序）
    const r = await svc.query({ capability: "quote.batch", params: { instrumentIds: ids }, requestId: "bp1" });
    assert.equal(r.error, null, "整批成功（旧实现：无单源覆盖全部 ids → no-approved-provider）");
    assert.equal(sina.state.calls, 1, "新浪组 1 次批量请求");
    assert.equal(tencent.state.calls, 1, "腾讯组 1 次批量请求");
    assert.deepEqual(r.data.map((it) => it.instrumentId), ids, "输出按输入首次出现顺序");
    assert.deepEqual(r.data.map((it) => it.source.providerId), ["sina", "sina", "tencent"], "逐项 source 归属各自分组");
    assert.deepEqual(r.data.map((it) => it.quote.price), [1, 1, 2], "逐项报价来自各自数据源");
    for (const it of r.data) {
      assert.equal(it.error, null);
      assert.notEqual(it.timing, undefined, "逐项 timing");
      assert.notEqual(it.quality, undefined, "逐项 quality");
      assert.equal(it.quote.instrumentId, it.instrumentId);
    }
    assert.equal(r.source.providerId, null, "多源批次整级没有单一 providerId");
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-66] BatchPlanner 单项回退（D20）：新浪对 XAU 缺失（单项失败）→ 只有 XAU 走腾讯下一候选，USDCNH/SPX 不动", { timeout: 10000 }, async () => {
  const sina = makeProvider("sina", {
    priority: 1,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU, CNH] }],
    async execute(request) {
      // 新浪响应里缺 XAU（单项失败）：只有 CNH 返回
      return { quotes: (request.instrumentIds || []).filter((id) => id !== XAU).map((id) => ({ instrumentId: id, price: 1, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: T0 })), providerTimestamp: T0 };
    },
  });
  const tencent = makeProvider("tencent", {
    priority: 2,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU, SPX] }],
    async execute(request) {
      return { quotes: (request.instrumentIds || []).map((id) => ({ instrumentId: id, price: 2, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: T0 })), providerTimestamp: T0 };
    },
  });
  const { svc } = batchFixture([sina, tencent]);
  try {
    const r = await svc.query({ capability: "quote.batch", params: { instrumentIds: [XAU, CNH, SPX] }, requestId: "bp2" });
    assert.equal(r.error, null);
    const byId = new Map(r.data.map((it) => [it.instrumentId, it]));
    assert.equal(byId.get(XAU).quote.price, 2, "XAU 单项失败后走腾讯下一候选");
    assert.equal(byId.get(XAU).source.providerId, "tencent");
    assert.equal(byId.get(CNH).source.providerId, "sina", "USDCNH 不受影响");
    assert.equal(byId.get(SPX).source.providerId, "tencent", "SPX 不受影响");
    assert.equal(sina.state.calls, 1, "新浪只在第一轮请求一次");
    assert.equal(tencent.state.calls, 2, "腾讯两轮：SPX 组 + XAU 单项回退组");
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-67] BatchPlanner 未知 id 与非法输入（D20）：未知 id 只该项 unsupported、合法 id 照常；>32 或非数组仍整批 invalid_data 零请求", { timeout: 10000 }, async () => {
  const sina = makeProvider("sina", {
    priority: 1,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU] }],
    async execute(request) {
      return { quotes: (request.instrumentIds || []).map((id) => ({ instrumentId: id, price: 1, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: T0 })), providerTimestamp: T0 };
    },
  });
  const { svc } = batchFixture([sina]);
  try {
    const r = await svc.query({ capability: "quote.batch", params: { instrumentIds: [XAU, "bogus:id:xyz"] }, requestId: "bp3" });
    assert.equal(r.error, null, "未知 id 不整批拒绝（旧实现整批 unsupported）");
    const byId = new Map(r.data.map((it) => [it.instrumentId, it]));
    assert.equal(byId.get(XAU).error, null, "合法 id 照常");
    assert.equal(byId.get(XAU).quote.price, 1);
    const badItem = byId.get("bogus:id:xyz");
    assert.deepEqual({ code: badItem.error.code, message: badItem.error.message }, { code: "unsupported", message: "unknown instrument: bogus:id:xyz" }, "未知 id 只该项 unsupported");
    assert.equal(byId.get("bogus:id:xyz").quote, null);
    assert.equal(sina.state.calls, 1, "未知 id 不进路由（不发无谓请求）");
    // 整批 schema 非法仍整批拒绝：>32
    const big = Array.from({ length: 33 }, (_, i) => "index:US:I" + i);
    const bad = await svc.query({ capability: "quote.batch", params: { instrumentIds: big }, requestId: "bp4" });
    assert.equal(bad.error.code, "invalid_data");
    assert.equal(sina.state.calls, 1, "零请求");
  } finally {
    svc.dispose();
  }
});

/* ---------- ADR D24（M14）：逐候选 epoch fence 与单源禁用中止 ---------- */

function mixedChainFixture(onEvent) {
  let clock = T0;
  const sina = makeProvider("sina", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { throw m.mktErr("network", "sina down"); },
  });
  const tencent = makeProvider("tencent", {
    priority: 2,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { throw m.mktErr("network", "tencent down"); },
  });
  const jn = makeProvider("jin10", {
    priority: 3, authType: "bearer",
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(request, call) { return quotePayload(XAU, call.credential === "old" ? 111 : 222, clock); },
  });
  const svc = buildService([sina, tencent, jn], { now: () => clock, onEvent: onEvent || null });
  svc.setCredential("jin10", "old");              // 2026-12-12 金十解禁：夹具源 jin10 有自己的凭据档
  return { svc, sina, tencent, jn, clockRef: () => clock };
}

test("[MC-SVC-68] 混档链逐候选 fence（D24）：sina+tencent+jin10 在途时 setCredential——jin10 迟到成功不写缓存不发事件不记熔断成功，anon 候选照常结算", { timeout: 10000 }, async () => {
  const events = [];
  const { svc, sina, tencent, jn } = mixedChainFixture((e) => events.push(e));
  try {
    jn.state.hold = true;                        // jin10 真正在途
    const q = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "f1" }, { bypassTtl: true });
    await settle();
    assert.equal(jn.state.calls, 1, "sina/tencent 失败后轮到 jin10 在途");
    svc.setCredential("jin10", "new");            // fence：混档链下逐候选记代际（旧实现按链坍缩成 anon 查不到）
    const updatesBefore = events.filter((e) => e.type === "update").length;
    jn.state.hold = false;
    jn.release();                                // jin10 迟到成功（旧 Key）
    const r = await q;
    assert.equal(r.error, null, "旧调用方拿到自己那代的结果（MC-SVC-02 语义保持）");
    assert.equal(svc.__internals().cache.sizes().quote, 0, "jin10 迟到成功不写缓存（旧实现按链坍缩成 anon → 照写）");
    assert.equal(events.filter((e) => e.type === "update").length, updatesBefore, "jin10 迟到成功不发事件");
    const key = "jin10|quote.latest|OTC|jin10";   // 凭据档按 MKT_CREDENTIAL_PROFILES（2026-12-12 金十解禁后 jin10 档恢复）
    assert.deepEqual(svc.__internals().breaker.snapshotFor(key), { state: "closed", openUntil: null, halfOpenProbe: false, freeze: null }, "不记熔断成功");
    assert.ok(svc.__internals().metrics.counters.failures >= 2, "anon 候选照常结算（sina/tencent 失败计瞬败）");
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-69] 旧代失败不推进熔断（D24）：连续三轮「在途时换凭据 → 迟到超时失败」熔断键保持 CLOSED，新代请求照常", { timeout: 10000 }, async () => {
  let clock = T0;
  const jn = makeProvider("jin10", {
    priority: 1, authType: "bearer",
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute(request, call) {
      if (call.credential !== "good") throw m.mktErr("timeout", "stale upstream timeout");
      return quotePayload(XAU, 5, clock);
    },
  });
  const svc = buildService([jn], { now: () => clock });
  try {
    svc.setCredential("jin10", "k0");                 // 2026-12-12 金十解禁：夹具源 jin10 有自己的凭据档
    const key = "jin10|quote.latest|OTC|jin10";
    for (let round = 0; round < 3; round++) {
      jn.state.hold = true;                          // 真正在途
      const q = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "sf" + round }, { bypassTtl: true });
      await settle();
      assert.equal(jn.state.calls, round + 1);
      svc.setCredential("jin10", "k" + (round + 1));    // 在途时 fence：这次失败属于旧代
      jn.state.hold = false;
      jn.release();                                     // 迟到超时失败（若撤快照校验会 recordFailure 计瞬败）
      await q;
    }
    assert.deepEqual(svc.__internals().breaker.snapshotFor(key), { state: "closed", openUntil: null, halfOpenProbe: false, freeze: null },
      "旧代失败不推进熔断：3 次迟到超时后仍是 CLOSED（旧实现已 OPEN）");
    svc.setCredential("jin10", "good");
    const r = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "ok" }, { bypassTtl: true });
    assert.equal(r.error, null, "新代请求照常发出并成功");
    assert.equal(jn.state.calls, 4);
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-70] applyConfig 禁用单源（D24）：该源在途立即中止（排队一并放行），其它源在途不受影响、照常结算写缓存", { timeout: 10000 }, async () => {
  let clock = T0;
  const sina = makeProvider("sina", {
    priority: 1,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU, CNH] }],
    async execute(request) {
      return { quotes: (request.instrumentIds || []).map((id) => ({ instrumentId: id, price: 1, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: T0 })), providerTimestamp: T0 };
    },
  });
  const tencent = makeProvider("tencent", {
    priority: 2,
    capabilities: [{ capability: "quote.batch", instrumentIds: [SPX] }],
    async execute(request, call, st) {
      if (call.signal) {
        await new Promise((resolve, reject) => {
          const onAbort = () => reject(m.mktErr("cancelled"));
          if (call.signal.aborted) return onAbort();
          call.signal.addEventListener("abort", onAbort, { once: true });
          st.resolvers.push(() => { call.signal.removeEventListener("abort", onAbort); resolve(); });
        });
      }
      return { quotes: (request.instrumentIds || []).map((id) => ({ instrumentId: id, price: 2, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: T0 })), providerTimestamp: T0 };
    },
  });
  const { svc } = batchFixture([sina, tencent], () => clock);
  try {
    sina.state.hold = true;
    tencent.state.hold = true;
    const q = svc.query({ capability: "quote.batch", params: { instrumentIds: [XAU, CNH, SPX] }, requestId: "d1" });
    await settle();
    assert.equal(sina.state.calls, 1, "sina 组在途");
    assert.equal(tencent.state.calls, 1, "tencent 组在途");
    /* applyConfig 的 providers 是全量语义（不带的源视为禁用）：禁用 tencent 必须带上 sina。 */
    svc.applyConfig({ providers: { sina: { enabled: true }, tencent: { enabled: false } } });   // 单源禁用：只中止 tencent
    await settle();
    tencent.state.hold = false;
    tencent.release();
    sina.state.hold = false;
    sina.release();
    const r = await q;
    const byId = new Map(r.data.map((it) => [it.instrumentId, it]));
    assert.equal(byId.get(XAU).error, null, "sina 组不受影响：XAU 照常成功");
    assert.equal(byId.get(XAU).source.providerId, "sina");
    assert.equal(byId.get(CNH).error, null, "sina 组不受影响：CNH 照常成功");
    assert.equal(byId.get(SPX).quote, null, "tencent 组被中止：SPX 无数据");
    assert.equal(byId.get(SPX).error.code, "cancelled", "SPX 按中止结算（旧实现：tencent 在途不受单源禁用影响，会照常返回）");
    const cacheKey = "batch|" + [XAU, CNH, SPX].sort().join(",");
    assert.notEqual(svc.__internals().cache.get("quote", cacheKey, 120 * 1000), null, "sina 的成功项照常写缓存");
    assert.equal(svc.health().providers.find((p) => p.id === "tencent").enabled, false, "tencent 已禁用");
  } finally {
    svc.dispose();
  }
});

/* ---------- ADR D23（P1-07）：分时缓存键含 points / fresh 命中判定 / 批量逐项时效 ---------- */

test("[MC-SVC-71] 分时缓存键含 points（D23）：points=480 的缓存不被 points=60 命中（反之亦然），缺省另有键；sparkline 仍与不带 points 的分时共享", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "chart.intraday", instrumentIds: [XAU] }],
    async execute(req) {
      const n = req.params && req.params.points != null ? req.params.points : 120;
      return { points: Array.from({ length: n }, (_, i) => ({ timestamp: clock - (n - 1 - i) * 60000, price: i + 1, volume: 1 })), providerTimestamp: clock, warnings: [] };
    },
  });
  const svc = buildService([pa], { now: () => clock });
  try {
    const r480 = await svc.query({ capability: "chart.intraday", instrumentId: XAU, params: { range: "1d", points: 480 }, requestId: "p480" });
    assert.equal(r480.data.points.length, 480);
    const r60 = await svc.query({ capability: "chart.intraday", instrumentId: XAU, params: { range: "1d", points: 60 }, requestId: "p60" });
    assert.equal(pa.state.calls, 2, "points=60 不命中 points=480 的缓存（旧实现键漏 points → 只 1 次上游）");
    assert.equal(r60.data.points.length, 60, "不会把 480 点序列当 60 点结果返回");
    const r480b = await svc.query({ capability: "chart.intraday", instrumentId: XAU, params: { range: "1d", points: 480 }, requestId: "p480b" });
    assert.equal(pa.state.calls, 2, "同键第二次命中缓存");
    assert.equal(r480b.data.points.length, 480);
    const rd = await svc.query({ capability: "chart.intraday", instrumentId: XAU, params: { range: "1d" }, requestId: "pdef" });
    assert.equal(pa.state.calls, 3, "缺省 points 另有键");
    assert.equal(rd.data.points.length, 120);
    const rs = await svc.query({ capability: "chart.sparkline", instrumentId: XAU, params: { range: "1d", buckets: 24 }, requestId: "spk" });
    assert.equal(pa.state.calls, 3, "sparkline 仍与缺省分时共享同一份缓存");
    assert.equal(rs.data.points.length, 24);
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-72] fresh 命中判定（D23）：缓存是 delayed 时 fresh 查询视同未命中出网取新；缓存是 live 且未过阈值时 fresh 仍命中零请求", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, 100, clock - 180 * 1000); },   // 3 分钟前的数据：恒 delayed
  });
  const svc = buildService([pa], { now: () => clock });
  try {
    const r1 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "f0" });
    assert.equal(r1.quality.freshness, "delayed");
    assert.equal(pa.state.calls, 1);
    const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "f1", qualityRequirement: "fresh" });
    assert.equal(pa.state.calls, 2, "delayed 缓存对 fresh 查询视同未命中（旧实现 TTL 内照命中 → 只 1 次）");
    assert.equal(r2.error, null);
    // 对照：live 缓存且未过 live 阈值 → fresh 照常命中零请求
    clock += 30 * 1000;
    pa.state.ok = false;                         // 断源：若 fresh 误出网这里会失败而非命中
    pa.state.failCode = "network";
    const cached = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "n0" });
    assert.equal(cached.error, null, "普通查询 TTL 内命中（缓存仍有效）");
    const liveP = makeProvider("pb", {
      priority: 1,
      capabilities: [{ capability: "quote.latest", instrumentIds: [EUR] }],
      async execute() { return quotePayload(EUR, 50, clock); },
    });
    const svc2 = buildService([liveP], { now: () => clock });
    try {
      await svc2.query({ capability: "quote.latest", instrumentId: EUR, params: {}, requestId: "l0" });
      clock += 30 * 1000;                        // Δ=30s ≤ 120s：仍 live
      const fr = await svc2.query({ capability: "quote.latest", instrumentId: EUR, params: {}, requestId: "l1", qualityRequirement: "fresh" });
      assert.equal(liveP.state.calls, 1, "live 缓存未过阈值：fresh 照常命中零请求");
      assert.equal(fr.quality.freshness, "live");
    } finally {
      svc2.dispose();
    }
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-73] 批量逐项时效（D23）：批内一项 live 一项 delayed → 逐项 freshness 各自正确、批次汇总取最差", { timeout: 10000 }, async () => {
  const sina = makeProvider("sina", {
    priority: 1,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU, CNH] }],
    async execute(request) {
      return {
        quotes: (request.instrumentIds || []).map((id) => ({
          instrumentId: id,
          price: 1,
          change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null,
          providerTimestamp: id === XAU ? T0 : T0 - 300 * 1000,   // XAU live、CNH 5 分钟前 delayed
        })),
        providerTimestamp: T0,
      };
    },
  });
  const { svc } = batchFixture([sina]);
  try {
    const r = await svc.query({ capability: "quote.batch", params: { instrumentIds: [XAU, CNH] }, requestId: "bq1" });
    assert.equal(r.error, null);
    const byId = new Map(r.data.map((it) => [it.instrumentId, it]));
    assert.equal(byId.get(XAU).quality.freshness, "live", "逐项 freshness 按该项自己的 providerTimestamp（旧实现按批内最新代表全体 → 两项都 live）");
    assert.equal(byId.get(CNH).quality.freshness, "delayed", "delayed 项不冒充 live");
    assert.equal(r.quality.freshness, "delayed", "批次汇总 = 逐项最差");
    assert.equal(r.timing.providerTimestamp, T0, "批次 providerTimestamp = 批内最新（整级展示用）");
  } finally {
    svc.dispose();
  }
});

/* ---------- ADR D28（P1-08/E01 facade 侧）：subscribe 过滤不可排程能力 / 排程的 quote.batch 带 instrumentIds ---------- */

test("[MC-SVC-74] subscribe 对不可排程能力过滤后接受（D28）：七能力 demand（含 instrument.search）返回有效句柄并注明过滤项，全被过滤才 null；排程 tick 对 quote.batch 发 params.instrumentIds 且路由正常出数（旧实现整批 unavailable）", { timeout: 10000 }, async () => {
  let clock = T0;
  const events = [];
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [
      { capability: "quote.latest", instrumentIds: [XAU, EUR] },
      { capability: "quote.batch", instrumentIds: [XAU, EUR] },
      { capability: "chart.intraday", instrumentIds: [XAU] },
    ],
    async execute(req) {
      if (req.capability === "chart.intraday") return pointsPayload(clock);
      if (req.capability === "quote.batch") {
        return { quotes: (req.params ? req.params.instrumentIds : req.instrumentIds || []).map((id) => ({ instrumentId: id, price: 5, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: clock })), providerTimestamp: clock };
      }
      return quotePayload(req.instrumentId, 100, clock - 5000);
    },
  });
  const svc = buildService([pa], { now: () => clock, onEvent: (e) => events.push(e) });
  try {
    // ① 七能力 demand：过滤后接受（旧实现整体返回 null——视图需求对真引擎从未成功）
    const dm = svc.subscribe({
      subscriberId: "view", generation: 1, visibility: "visible",
      capabilities: ["quote.latest", "quote.batch", "chart.intraday", "calendar.economic", "news.feed", "news.search", "instrument.search"],
      ids: [XAU, EUR], priority: 0, expiresAt: null,
    });
    assert.notEqual(dm, null, "七能力 demand 过滤后接受");
    assert.equal(typeof dm.unsubscribe, "function", "返回有效句柄");
    assert.deepEqual(dm.filtered, ["instrument.search"], "回执注明过滤项");
    const stored = svc.__internals().demands.get(dm.subscriberId);
    assert.notEqual(stored, null);
    assert.deepEqual(stored.capabilities.slice().sort(), ["calendar.economic", "news.feed", "news.search", "quote.batch", "quote.latest", "chart.intraday"].sort(), "需求只含可排程能力");
    dm.unsubscribe();
    // ② 全被过滤 → null
    assert.equal(svc.subscribe({ subscriberId: "x", generation: 1, visibility: "visible", capabilities: ["instrument.search"], ids: [], priority: 0, expiresAt: null }), null, "过滤后为空才 null");
    // ③ 排程的 quote.batch：组装 params.instrumentIds（旧实现 params:{} → invalid_data → unavailable + 停滞降频）
    const dm2 = svc.subscribe({ subscriberId: "chip", generation: 1, visibility: "visible", capabilities: ["quote.batch"], ids: [XAU, EUR], priority: 0, expiresAt: null });
    svc.__internals().scheduler.tick();
    await settle();
    assert.equal(pa.state.calls, 1, "排程发出一次批量查询");
    assert.equal(pa.state.lastRequest.capability, "quote.batch");
    assert.deepEqual(pa.state.lastRequest.params.instrumentIds, [XAU, EUR].sort(), "params.instrumentIds 是数组（旧实现 params:{} 被参数白名单整批拒绝）");
    const cacheKey = "batch|" + [XAU, EUR].sort().join(",");
    assert.notEqual(svc.__internals().cache.get("quote", cacheKey, 120 * 1000), null, "路由正常处理：结果进缓存（旧实现整批 unavailable）");
    dm2.unsubscribe();
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-58] 分时出口逐点有限性校验（P1-01）：price 非有限的点在出口被丢弃、升序保持、volume 非有限归 null；全无合法点的序列按 invalid_data 失败（不交付空壳）", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "chart.intraday", instrumentIds: [XAU] }],
    async execute(req) {
      if (req.params && req.params.range === "bad") {
        return { points: [{ timestamp: clock, price: NaN, volume: 1 }, { timestamp: clock + 60000, price: Infinity, volume: null }], providerTimestamp: clock, warnings: [] };
      }
      return {
        points: [
          { timestamp: clock, price: 1, volume: 1 },
          { timestamp: clock + 60000, price: NaN, volume: 2 },          // 非有限 price：整点丢弃
          { timestamp: clock + 120000, price: 3, volume: Infinity },    // 非有限 volume → null
          { timestamp: clock + 180000, price: 4, volume: null },        // null volume 合法
        ],
        providerTimestamp: clock + 180000, warnings: [],
      };
    },
  });
  const svc = buildService([pa], { now: () => clock });
  try {
    const r = await svc.query({ capability: "chart.intraday", instrumentId: XAU, params: { range: "1h" }, requestId: "p1" });
    assert.equal(r.error, null);
    assert.deepEqual(r.data.points, [
      { timestamp: clock, price: 1, volume: 1 },
      { timestamp: clock + 120000, price: 3, volume: null },
      { timestamp: clock + 180000, price: 4, volume: null },
    ], "非有限 price 的点不进 points，时间升序保持，volume 只认 null 或有限数");
    // 全无合法点 → invalid_data（瞬败，不出空壳序列冒充成功）
    const bad = await svc.query({ capability: "chart.intraday", instrumentId: XAU, params: { range: "bad" }, requestId: "p2" });
    assert.equal(bad.error.code, "invalid_data");
    assert.equal(bad.data, null);
  } finally {
    svc.dispose();
  }
});

/* ---------- 审查裁决 FIX-A：排队禁用按候选跳过 / 批量停滞按项回填 / fence 结算面 / 批量保序 / 批量熔断 market 维 / stale 快讯 cursor ---------- */

/* 批量夹具同款响应：按请求 ids 逐行造 quote。 */
function batchRows(ids, price, ts) {
  return { quotes: (ids || []).map((id) => ({ instrumentId: id, price, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: ts })), providerTimestamp: ts };
}

/* 占满全局 4 闸位：两个假源各持 2 笔在途（不同 instrumentId 防合并），批量组只能排队。 */
function makeHogs(clockRef) {
  const hog1 = makeProvider("hog1", {
    priority: 3,
    capabilities: [{ capability: "quote.latest", instrumentIds: [HSI, N225] }],
    async execute(req) { return quotePayload(req.instrumentId, 9, clockRef()); },
  });
  const hog2 = makeProvider("hog2", {
    priority: 3,
    capabilities: [{ capability: "quote.latest", instrumentIds: [DJI, EUR] }],
    async execute(req) { return quotePayload(req.instrumentId, 9, clockRef()); },
  });
  return { hog1, hog2 };
}

async function occupyAllSlots(svc, hogs) {
  hogs.hog1.state.hold = true;
  hogs.hog2.state.hold = true;
  svc.query({ capability: "quote.latest", instrumentId: HSI, params: {}, requestId: "hog-a" }, { bypassTtl: true });
  svc.query({ capability: "quote.latest", instrumentId: N225, params: {}, requestId: "hog-b" }, { bypassTtl: true });
  svc.query({ capability: "quote.latest", instrumentId: DJI, params: {}, requestId: "hog-c" }, { bypassTtl: true });
  svc.query({ capability: "quote.latest", instrumentId: EUR, params: {}, requestId: "hog-d" }, { bypassTtl: true });
  await settle();
  assert.equal(hogs.hog1.state.calls, 2, "占闸：hog1 两笔在途");
  assert.equal(hogs.hog2.state.calls, 2, "占闸：hog2 两笔在途");
  assert.equal(svc.__internals().gates.stats().global, 4, "全局 4 闸位占满");
}

test("[MC-SVC-75] 排队中单源禁用按候选跳过（D24 结算面）：批量两组排队时禁一组源——该组按项结算不整批 cancelled、兄弟组照常完成、被禁源零新增调用", { timeout: 10000 }, async () => {
  let clock = T0;
  const sina = makeProvider("sina", {
    priority: 1,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU, CNH] }],
    async execute(request) { return batchRows(request.instrumentIds, 1, T0); },
  });
  const tx = makeProvider("tx", {
    priority: 2,
    capabilities: [{ capability: "quote.batch", instrumentIds: [SPX] }],
    async execute(request) { return batchRows(request.instrumentIds, 2, T0); },
  });
  const hogs = makeHogs(() => clock);
  const svc = buildService([sina, tx, hogs.hog1, hogs.hog2], { now: () => clock });
  try {
    await occupyAllSlots(svc, hogs);
    const q = svc.query({ capability: "quote.batch", params: { instrumentIds: [XAU, CNH, SPX] }, requestId: "qd" });
    await settle();
    assert.equal(svc.__internals().gates.waiting(), 2, "批量两组都在排队");
    assert.equal(sina.state.calls + tx.state.calls, 0, "排队中未出网");
    /* applyConfig 的 providers 是全量语义：禁 sina 必须显式带上其余源。 */
    svc.applyConfig({ providers: { sina: { enabled: false }, tx: { enabled: true }, hog1: { enabled: true }, hog2: { enabled: true } } });
    await settle();
    assert.equal(svc.__internals().gates.waiting(), 1, "被禁源的排队 waiter 即时放行，兄弟组仍在队");
    hogs.hog1.state.hold = false;
    hogs.hog2.state.hold = false;
    hogs.hog1.release();
    hogs.hog2.release();
    const r = await q;
    assert.ok(Array.isArray(r.data), "整批不按 cancelled 收场（旧实现整批 cancelled、data=null）");
    assert.equal(r.error, null, "有成功组时整批成功收口");
    const byId = new Map(r.data.map((it) => [it.instrumentId, it]));
    assert.equal(byId.get(SPX).error, null, "兄弟组照常完成");
    assert.equal(byId.get(SPX).source.providerId, "tx");
    assert.equal(byId.get(SPX).quote.price, 2);
    assert.equal(byId.get(XAU).quote, null, "被禁组按项结算：XAU 无数据");
    assert.equal(byId.get(XAU).error.code, "cancelled", "被禁组按项结算，外部码仍 cancelled（16 码表「停用中止」）");
    assert.equal(byId.get(CNH).error.code, "cancelled", "CNH 同组按项结算");
    assert.equal(sina.state.calls, 0, "被禁源零新增 transport 调用（放行后也不出网）");
    assert.equal(tx.state.calls, 1, "兄弟组恰好一次批量请求");
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-76] 单链同景：排队中被禁的源跳过走下一候选（链尾 last-good 语义），不整链 cancelled", { timeout: 10000 }, async () => {
  let clock = T0;
  const s1 = makeProvider("s1", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, 1, T0); },
  });
  const s2 = makeProvider("s2", {
    priority: 2,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, 2, T0); },
  });
  const hogs = makeHogs(() => clock);
  const svc = buildService([s1, s2, hogs.hog1, hogs.hog2], { now: () => clock });
  try {
    await occupyAllSlots(svc, hogs);
    const q = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "qs" }, { bypassTtl: true });
    await settle();
    assert.equal(svc.__internals().gates.waiting(), 1, "首候选排队");
    svc.applyConfig({ providers: { s1: { enabled: false }, s2: { enabled: true }, hog1: { enabled: true }, hog2: { enabled: true } } });
    await settle();
    hogs.hog1.state.hold = false;
    hogs.hog2.state.hold = false;
    hogs.hog1.release();
    hogs.hog2.release();
    const r = await q;
    assert.equal(r.error, null, "整链不按 cancelled 收场（旧实现整链 cancelled）");
    assert.equal(r.data.price, 2, "下一候选的数据");
    assert.equal(r.source.providerId, "s2", "链上换到下一候选");
    assert.deepEqual(r.source.fallbackFrom, ["s1"], "被禁源记入 fallbackFrom");
    assert.equal(s1.state.calls, 0, "被禁源零新增 transport 调用");
    assert.equal(s2.state.calls, 1, "下一候选照常出网");
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-77] quote.batch 排程停滞按项回填（D23）：批内 A 停滞 B 前进——A 的 missed 逐轮推进（旧实现被批次级最新值重置恒 0）；整批失败才逐 id 记 null", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU, CNH] }],
    async execute(req) {
      const ids = req.params && req.params.instrumentIds ? req.params.instrumentIds : req.instrumentIds;
      return { quotes: ids.map((id) => ({ instrumentId: id, price: 5, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: id === XAU ? T0 : clock })), providerTimestamp: clock };
    },
  });
  const svc = buildService([pa], { now: () => clock });
  try {
    const dm = svc.subscribe({ subscriberId: "chip", generation: 1, visibility: "visible", capabilities: ["quote.batch"], ids: [XAU, CNH], priority: 0, expiresAt: null });
    const sched = svc.__internals().scheduler;
    sched.tick();                                // 首拍
    await settle();
    assert.equal(pa.state.calls, 1, "排程发出批量查询");
    assert.deepEqual(sched.stallOf("quote.batch", XAU), { lastTs: T0, missed: 0 }, "首拍记账（逐项 providerTimestamp）");
    clock += 120000;                             // 越过 120s TTL：下一拍真出网
    sched.tick();
    await settle();
    assert.equal(pa.state.calls, 2);
    assert.equal(sched.stallOf("quote.batch", XAU).missed, 1, "A 停滞 missed=1（旧实现被同批 B 的最新值重置恒 0）");
    assert.equal(sched.stallOf("quote.batch", CNH).missed, 0, "B 前进不记停滞");
    clock += 120000;
    sched.tick();
    await settle();
    assert.equal(sched.stallOf("quote.batch", XAU).missed, 2, "A 连续停滞 missed=2（退避依据）");
    // 整批失败（无 data）→ 逐 id 置 null：全部 id 停滞推进
    pa.state.ok = false;
    pa.state.failCode = "network";
    clock += 120000;
    sched.tick();
    await settle();
    assert.equal(sched.stallOf("quote.batch", XAU).missed, 3, "整批失败：停滞 id 继续推进");
    assert.equal(sched.stallOf("quote.batch", CNH).missed, 1, "整批失败：前进 id 也按 null 记停滞");
    dm.unsubscribe();
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-78] 旧代 quota 失败不发系统事件（D24 结算面）：失败结算前候选代际失效——事件属状态写，旧代失败只归旧调用方；新代失败照常发", { timeout: 10000 }, async () => {
  let clock = T0;
  const events = [];
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { throw m.mktErr("quota", "quota exhausted"); },
  });
  const svc = buildService([pa], { now: () => clock, onEvent: (e) => events.push(e) });
  try {
    pa.state.hold = true;
    const q = svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "qe1" }, { bypassTtl: true });
    await settle();
    svc.setCredential("anon", "k2");             // fence：这次失败结算前该候选代际已失效
    pa.state.hold = false;
    pa.release();
    const r = await q;
    assert.equal(r.error.code, "quota", "失败如实回传调用方");
    assert.equal(events.filter((e) => e.type === "quota").length, 0, "旧代 quota 失败不发系统事件（旧实现照发）");
    const r2 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "qe2" }, { bypassTtl: true });
    assert.equal(r2.error.code, "quota", "新代失败照常回传");
    assert.equal(events.filter((e) => e.type === "quota" && e.providerId === "pa").length, 1, "新代 quota 失败照常发系统事件（守卫不过度）");
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-79] 旧代 probe 成功不解冻新代（D24 结算面）：探测成功结算前代际失效——resumeProfile 只认当前代的成功", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [XAU] }],
    async execute() { return quotePayload(XAU, 1, clock); },
  });
  const svc = buildService([pa], { now: () => clock });
  try {
    const key = "pa|quote.latest|OTC|anon";
    // 探测在途（此时无冻结，闸正常放行）
    pa.state.hold = true;
    const p1 = svc.probe("pa", "quote.latest");
    await settle();
    assert.equal(pa.state.calls, 1, "探测真实出网");
    svc.setCredential("anon", "k3");             // fence：探测代际失效（凭据变更本身也解冻——此刻无冻结可解）
    // 探测仍在途：新代普通请求 quota 失败 → 建立冻结（这次失败的代际有效，照常记账）
    pa.state.ok = false;
    pa.state.failCode = "quota";
    const r1 = await svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "pz0" }, { bypassTtl: true });
    assert.equal(r1.error.code, "quota");
    assert.equal(svc.__internals().breaker.snapshotFor(key).freeze, "quota", "前置：新代 quota 失败建立冻结");
    pa.state.ok = true;
    pa.state.hold = false;
    pa.release();
    const pr = await p1;
    assert.equal(pr.error, null, "旧代探测成功照常回报这次请求本身");
    assert.equal(svc.__internals().breaker.snapshotFor(key).freeze, "quota", "旧代探测成功不解冻新代（旧实现 resumeProfile 把冻结清了）");
    svc.setCredential("anon", "k4");             // 正常恢复路径仍可用
    assert.equal(svc.__internals().breaker.snapshotFor(key).freeze, null, "凭据变更照常解冻");
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-80] 批量输出保输入序（D20）：非字母序输入逐项交付顺序===输入顺序，去重保首现位", { timeout: 10000 }, async () => {
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU, CNH, SPX, DJI] }],
    async execute(req) {
      return batchRows(req.instrumentIds, 5, T0);   // 每组只回自己组内的 ids（跨市场按（源×市场）分组）
    },
  });
  const svc = buildService([pa], { now: () => T0 });
  try {
    const r = await svc.query({ capability: "quote.batch", params: { instrumentIds: [SPX, XAU, CNH] }, requestId: "ord1" });
    assert.ok(Array.isArray(r.data) && r.data.length === 3);
    assert.deepEqual(r.data.map((x) => x.instrumentId), [SPX, XAU, CNH], "输出逐项顺序===输入顺序（旧实现规一化 sort 后交付排序序）");
    const r2 = await svc.query({ capability: "quote.batch", params: { instrumentIds: [SPX, CNH, SPX] }, requestId: "ord2" }, { bypassTtl: true });
    assert.deepEqual(r2.data.map((x) => x.instrumentId), [SPX, CNH], "去重保首现位（不是排序序）");
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-81] 批量熔断键带 market 维（D20）：同源跨市场资产不并组——A 市场连败 OPEN 不牵连 B 市场组", { timeout: 10000 }, async () => {
  const mix = makeProvider("mix", {
    priority: 1,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU, SPX] }],   // 同源两市场：XAU=OTC、SPX=US
    async execute(req) {
      if ((req.instrumentIds || []).indexOf(XAU) >= 0) throw m.mktErr("network", "OTC upstream down");
      return batchRows(req.instrumentIds, 2, T0);
    },
  });
  const svc = buildService([mix], { now: () => T0 });
  try {
    for (let i = 1; i <= 3; i++) {
      const r = await svc.query({ capability: "quote.batch", params: { instrumentIds: [XAU, SPX] }, requestId: "mk" + i }, { bypassTtl: true });
      assert.ok(Array.isArray(r.data), "第 " + i + " 轮批量有逐项交付");
      const byId = new Map(r.data.map((x) => [x.instrumentId, x]));
      assert.equal(byId.get(XAU).error.code, "network", "第 " + i + " 轮 XAU 真实失败");
      assert.equal(byId.get(SPX).error, null, "第 " + i + " 轮 SPX 照常成功（不并组，不被 XAU 拖累）");
      assert.equal(mix.state.calls, 2 * i, "每轮两组各一次批量请求（旧实现单组一次）");
    }
    const r4 = await svc.query({ capability: "quote.batch", params: { instrumentIds: [XAU, SPX] }, requestId: "mk4" }, { bypassTtl: true });
    const byId4 = new Map(r4.data.map((x) => [x.instrumentId, x]));
    assert.equal(mix.state.calls, 7, "第 4 轮 XAU 组熔断 OPEN 零调用，只剩 SPX 组 1 次");
    assert.equal(byId4.get(XAU).error.code, "unavailable", "XAU 按熔断跳过结算");
    assert.deepEqual(byId4.get(XAU).source.fallbackFrom, ["mix"], "熔断跳过记入逐项 fallbackFrom");
    assert.equal(byId4.get(SPX).error, null, "A 市场连败 OPEN 不牵连 B 市场组（旧实现 global 键整组开闸，SPX 也 circuit-open）");
    assert.equal(svc.__internals().breaker.snapshotFor("mix|quote.batch|OTC|anon").state, "open", "OTC 市场键开闸");
    assert.equal(svc.__internals().breaker.snapshotFor("mix|quote.batch|US|anon").state, "closed", "US 市场键保持 CLOSED");
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-82] 旧代 stale 快讯交付携带可用 cursor（D17/D24 结算面）：hasMore:true 的 stale 页必带续页句柄且句柄可续页", { timeout: 10000 }, async () => {
  let clock = T0;
  const pn = makeProvider("pn", {
    priority: 1,
    capabilities: [{ capability: "news.feed", instrumentIds: null }],
    async execute(req) {
      const cur = req.params && req.params.cursor != null ? String(req.params.cursor) : "";
      if (cur === "") {
        return { items: [{ id: "n1", providerId: "pn", publishedAt: T0 - 60000, title: "t1", summary: "s", url: "https://e/1", importance: null, tags: [] }], cursor: "raw-1", hasMore: true, providerTimestamp: T0 };
      }
      return { items: [{ id: "n2", providerId: "pn", publishedAt: T0 - 120000, title: "t2", summary: "s", url: "https://e/2", importance: null, tags: [] }], cursor: null, hasMore: false, providerTimestamp: T0 };
    },
  });
  const svc = buildService([pn], { now: () => clock });
  try {
    pn.state.hold = true;
    const q1 = svc.query({ capability: "news.feed", params: { limit: 5 }, requestId: "n1" });
    await settle();
    svc.setCredential("anon", "k2");             // 代际失效：这一页成功属旧代
    pn.state.hold = false;
    pn.release();
    const r1 = await q1;
    assert.equal(r1.error, null, "旧代成功照常交付调用方（MC-SVC-02）");
    assert.equal(r1.data.hasMore, true, "还有下一页");
    assert.equal(typeof r1.data.cursor, "string", "stale 交付携带续页句柄（旧实现 cursor===undefined，hasMore:true 却无法续页）");
    assert.ok(r1.data.cursor.startsWith("mkn."), "句柄形态（上游游标不外泄）");
    const r2 = await svc.query({ capability: "news.feed", params: { limit: 5, cursor: r1.data.cursor }, requestId: "n2" });
    assert.equal(pn.state.lastRequest.params.cursor, "raw-1", "句柄可正常续页（服务端换入上游游标）");
    assert.equal(r2.error, null, "续页成功");
    assert.equal(r2.data.items[0].id, "n2", "续页拿到第二页条目");
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-83] quote.batch 交付按本请求输入序回映射（Round-2 N1）：缓存命中与飞行合并两条路径都不把首请求者的存储序带给后续请求", { timeout: 10000 }, async () => {
  const sina = makeProvider("sina", {
    priority: 1,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU, CNH] }],
    async execute(request) {
      return { quotes: (request.instrumentIds || []).map((id) => ({ instrumentId: id, price: 1, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: T0 })), providerTimestamp: T0 };
    },
  });
  const tencent = makeProvider("tencent", {
    priority: 2,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU, SPX] }],
    async execute(request) {
      return { quotes: (request.instrumentIds || []).map((id) => ({ instrumentId: id, price: 2, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: T0 })), providerTimestamp: T0 };
    },
  });
  const { svc } = batchFixture([sina, tencent]);
  try {
    const r1 = await svc.query({ capability: "quote.batch", params: { instrumentIds: [SPX, XAU, CNH] }, requestId: "o1" });
    assert.deepEqual(r1.data.map((e) => e.instrumentId), [SPX, XAU, CNH], "首次交付按输入序（非字母序输入）");
    const r2 = await svc.query({ capability: "quote.batch", params: { instrumentIds: [CNH, XAU, SPX] }, requestId: "o2" });
    assert.deepEqual(r2.data.map((e) => e.instrumentId), [CNH, XAU, SPX], "缓存命中路径：交付序=本请求序（非存储序）");
    const p3 = svc.query({ capability: "quote.batch", params: { instrumentIds: [XAU, CNH, SPX] }, requestId: "o3" });
    const p4 = svc.query({ capability: "quote.batch", params: { instrumentIds: [SPX, CNH, XAU] }, requestId: "o4" });
    const [r3, r4] = await Promise.all([p3, p4]);
    assert.deepEqual(r3.data.map((e) => e.instrumentId), [XAU, CNH, SPX], "并发合并路径：r3 得自己的序");
    assert.deepEqual(r4.data.map((e) => e.instrumentId), [SPX, CNH, XAU], "并发合并路径：r4 得自己的序");
    assert.deepEqual(r3.data.map((e) => e.quote.price), r4.data.map((e) => e.quote.price).slice().reverse(), "交付内容一致，仅顺序按各自请求");
    svc.dispose();
  } catch (e) { svc.dispose(); throw e; }
});


/* ---------- S8 对抗审查回归（引擎服务层） ---------- */

// 批量报价假数据源：三个资产都声明，整批一次请求全回（同价 5）
function batchQuoteProvider(id, clockRef, ids) {
  return makeProvider(id, {
    priority: 1,
    capabilities: [{ capability: "quote.batch", instrumentIds: ids }],
    async execute(request) {
      const clock = clockRef();
      return { quotes: request.instrumentIds.map((id) => ({ instrumentId: id, price: 5, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: clock })), providerTimestamp: clock };
    },
  });
}

test("[MC-SVC-85] quote.batch 多资产批量的 update 事件逐个资产投递给带 ids 的需求（回归：事件把整批拼成一个逗号串，多资产批量的推送一个都到不了订阅方）", { timeout: 10000 }, async () => {
  let clock = T0;
  const pa = batchQuoteProvider("pa", () => clock, [XAU, EUR, HSI]);
  const events = [];
  const svc = buildService([pa], { now: () => clock, onEvent: (e) => events.push(e) });
  const both = svc.subscribe({ visibility: "visible", capabilities: ["quote.batch"], ids: [XAU, EUR], priority: 0, expiresAt: null });
  const one = svc.subscribe({ visibility: "background", capabilities: ["quote.batch"], ids: [XAU], priority: 0, expiresAt: null });
  const other = svc.subscribe({ visibility: "visible", capabilities: ["quote.batch"], ids: [HSI], priority: 0, expiresAt: null });
  assert.ok(both && one && other, "三份需求都登记成功");
  const ids = [XAU, EUR];
  const r = await svc.query({ capability: "quote.batch", params: { instrumentIds: ids }, requestId: "ev-batch" });
  assert.equal(r.error, null);
  const got = (sub) => events.filter((e) => e.type === "update" && e.capability === "quote.batch" && e.subscriberId === sub.subscriberId);
  const gBoth = got(both), gOne = got(one), gOther = got(other);
  assert.ok(gBoth.length >= 1, "覆盖这批资产的需求（两项）收到推送");
  assert.ok(gOne.length >= 1, "只订了其中一个资产的需求也收到推送");
  for (const e of gBoth.concat(gOne)) {
    assert.deepEqual(e.instrumentIds.slice().sort(), ids.slice().sort(), "事件带逐个资产 id，不是拼起来的串");
  }
  assert.equal(gOther.length, 0, "别处资产的需求不收这批的推送");
  both.unsubscribe();
  one.unsubscribe();
  other.unsubscribe();
  svc.dispose();
});

test("[MC-SVC-86] quote.batch 走 last-good 保底时逐项信封重标 stale＋last-good 并带整批错误码（回归：逐项仍是写入时的 live，挂载与预警引擎会把过期价当实时价）", { timeout: 10000 }, async () => {
  let clock = T0;
  // 三个资产都声明，但 HSI 那一项上游不给数据（逐项 unavailable）：保底重标不得动「本来就没数据」的项
  const pa = makeProvider("pa", {
    priority: 1,
    capabilities: [{ capability: "quote.batch", instrumentIds: [XAU, EUR, HSI] }],
    async execute(request) {
      return { quotes: request.instrumentIds.filter((id) => id !== HSI).map((id) => ({ instrumentId: id, price: 5, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: clock })), providerTimestamp: clock };
    },
  });
  const svc = buildService([pa], { now: () => clock });
  try {
    const ids = [XAU, EUR, HSI];
    const good = await svc.query({ capability: "quote.batch", params: { instrumentIds: ids }, requestId: "lg-good" });
    assert.equal(good.error, null, "前提：首批成功（其中一项缺数据）");
    assert.deepEqual(good.data.map((it) => it.quality.freshness), ["live", "live", "unknown"], "前提：有数据的项 live、缺数据的项 unknown");
    pa.state.ok = false;                         // 断源
    clock += 121 * 1000;                         // 过 TTL
    const r = await svc.query({ capability: "quote.batch", params: { instrumentIds: ids }, requestId: "lg-down" });
    assert.equal(r.quality.freshness, "stale", "结果级：保底");
    assert.notEqual(r.error, null, "结果级：带失败原因");
    assert.deepEqual(r.data.map((it) => (it.quote ? it.quote.price : null)), [5, 5, null], "保底数据保留；缺数据的项仍无数据");
    for (const it of r.data.slice(0, 2)) {
      assert.equal(it.quality.freshness, "stale", "逐项 freshness 重标为 stale");
      assert.equal(it.quality.status, "partial", "逐项 status");
      assert.ok(Array.isArray(it.quality.warnings) && it.quality.warnings.indexOf("last-good") >= 0, "逐项 warnings 含 last-good");
      assert.equal(it.error && it.error.code, r.error.code, "逐项带整批的错误码");
      assert.equal(it.timing.fetchedAt, T0, "逐项时间戳不更新");
    }
    assert.equal(good.data[0].quality.freshness, "live", "原成功结果对象不被改写");
    const none = r.data[2];
    assert.equal(none.quote, null, "缺数据的项不会被补上数据");
    assert.equal(none.error && none.error.code, good.data[2].error.code, "缺数据的项保留自己的错误，不被改写成整批的失败码");
    assert.equal(none.quality.freshness, "unknown", "缺数据的项质量仍是 unknown：没被标成保底");
  } finally {
    svc.dispose();
  }
});

test("[MC-SVC-87] health 预算读数同口径：used 是该源各能力当日合计，limit 也是各能力限额之和（回归：limit 只取首个能力的单桶值，几个能力都用上就读出 used>limit）", { timeout: 10000 }, async () => {
  let clock = T0;
  const ff = makeProvider("frankfurter", {
    priority: 1,
    capabilities: [{ capability: "quote.latest", instrumentIds: [EUR] }, { capability: "quote.batch", instrumentIds: [EUR] }],
    async execute(req) {
      const clockNow = clock;
      if (req.capability === "quote.batch") {
        return { quotes: req.instrumentIds.map((id) => ({ instrumentId: id, price: 1, change: null, changePercent: null, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: clockNow })), providerTimestamp: clockNow };
      }
      return quotePayload(EUR, 1, clockNow);
    },
  });
  const svc = buildService([ff], { now: () => clock });
  try {
    const per = m.MKT_DAILY_BUDGET.perProvider.frankfurter;
    /* 预算只在「真实 HTTP 发起前」由传输层记账；本用例的假数据源不走传输层，所以直接对预算记两次
       （两个能力各一次）——测的是 health 的读数口径，不是记账本身。 */
    const internal = svc.__internals();
    assert.equal(internal.budget.charge("frankfurter", "quote.latest"), true);
    assert.equal(internal.budget.charge("frankfurter", "quote.batch"), true);
    const row = svc.health().providers.find((p) => p.id === "frankfurter");
    assert.deepEqual(Object.keys(row.usage.counts).sort(), ["quote.batch", "quote.latest"], "前提：两个能力各用了一次");
    assert.equal(row.budget.used, 2, "used＝各能力合计");
    assert.equal(row.budget.limit, per * 2, "limit＝两个能力的限额之和，与 used 同口径");
    assert.ok(row.budget.used <= row.budget.limit, "读数不自相矛盾");
  } finally {
    svc.dispose();
  }
});
