/* tests/market-breadth-service.test.cjs —— 加固轮：market.breadth / market.hotTheme 的 facade 装配路径。
 * 全离线：真登记表 × 假传输（P3 冒烟真样本形状）→ 真 facade（mktCreateService）——装配、L2 缓存 TTL
 * （breadthMs 60s / hotThemeMs 300s）、参数白名单、未启用 unavailable、模块关 disabled。零真实网络。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");

const { loadMarket } = require("./helpers/market-slices.cjs");

const m = loadMarket({
  layers: ["core", "transport", "providers", "services", "gateway", "lifecycle"],
  expose: ["mktCreateService", "mktErr", "MKT_TTL"],
});

/* 测试时钟：可拨。 */
let nowMs = Date.UTC(2026, 11, 16, 8, 12, 3);
const NOW = () => nowMs;

function ok(bytes) {
  return { statusCode: 200, headers: { "content-type": "text/html; charset=utf-8" }, bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes) };
}

/* P3 真样本形状（run-002/S3/wire-samples3；字段名一致、值合成）。 */
const UPDOWN_BODY = JSON.stringify([{ time: "2026-12-16 16:12:03", up: 1416, down: 3698, t: 34, tn: 32, b: 34, rn5: 93, rn1: 2273, rp1: 2458, rp5: 595, rp10: 87, rn01: 1298, r0: 479, rp01: 700 }]);
const HOTTHEME_BODY = JSON.stringify([{ Data: [
  { CategoryCode: "007003015", CategoryName: "锦江系", CZDF: "3.85627793584843", SecurityCode: "600650", SecurityName: "锦江在线", SZDF: "9.98" },
  { CategoryCode: "007003052", CategoryName: "航天科工集团", CZDF: "2.69602373333835", SecurityCode: "600501", SecurityName: "航天晨光", SZDF: "9.88" },
], TableName: "RptBullBearBellwhether", TotalPage: 2, ConsumeMSecond: 0, SplitSymbol: "|", FieldName: "CategoryCode,CategoryName,CZDF,SecurityCode,SecurityName,SZDF" }]);

/* 假传输：按先匹配的路由应答；不匹配 → network。 */
function fakeTransport(routes) {
  const calls = [];
  return {
    calls,
    async fetch(url) {
      calls.push({ url, at: nowMs });
      for (const r of routes) if (r.test(url)) return r.respond(url);
      throw m.mktErr("network", "no fixture route for url: " + url);
    },
  };
}

function emRoutes() {
  return [
    { test: (u) => u.indexOf("GetUpDownData") >= 0, respond: () => ok(UPDOWN_BODY) },
    { test: (u) => u.indexOf("GetHotTheme") >= 0, respond: () => ok(HOTTHEME_BODY) },
  ];
}

/* 全装配：真登记表 × 启用 emdatah5（eastmoney-data/tiantian 无关本波，不启用）→ 真 facade。 */
function buildService(transport, extraConfig, enabled) {
  const svc = m.mktCreateService({
    now: NOW,
    jitter: () => 0,
    config: Object.assign({ providers: { "eastmoney-emdatah5": { enabled: true } } }, extraConfig || {}),
    transport,
  });
  if (enabled !== false) svc.enable();
  return svc;
}

const EXPECTED_ASOF = Date.UTC(2026, 11, 16, 8, 12, 3);   // 2026-12-16 16:12:03 北京 → 08:12:03Z

test("[BR-SVC-01] 装配贯通：market.breadth 端到端出契约块形状（up/down + 冻结 null 位 + asOf epoch + coverage）；source 指向 emdatah5", async () => {
  const t = fakeTransport(emRoutes());
  const svc = buildService(t);
  try {
    const r = await svc.query({ capability: "market.breadth", params: { market: "CN" }, requestId: "t1" });
    assert.equal(r.error, null);
    assert.equal(r.quality.status, "ok");
    assert.equal(r.quality.freshness, "live", "asOf=当下观测：live");
    assert.equal(r.source.providerId, "eastmoney-emdatah5");
    assert.deepEqual(r.data, {
      up: 1416, down: 3698, flat: null, limitUp: null, limitDown: null, amountTotal: null,
      asOf: EXPECTED_ASOF, coverage: { note: r.data.coverage.note },
    });
    assert.ok(/不冒充涨跌停家数/.test(r.data.coverage.note), "coverage.note 语义未解说明随块下发");
    assert.equal(r.timing.providerTimestamp, EXPECTED_ASOF, "观察时刻 = 上游 time，不拿取数时刻冒充");
    assert.equal(t.calls.length, 1);
    assert.equal(t.calls[0].url, "https://emdatah5.eastmoney.com/dc/NXFXB/GetUpDownData");
  } finally {
    svc.dispose();
  }
});

test("[BR-SVC-02] 装配贯通：market.hotTheme 行白名单重命名 + asOf null；limit 缺省 20 切片", async () => {
  const t = fakeTransport(emRoutes());
  const svc = buildService(t);
  try {
    const r = await svc.query({ capability: "market.hotTheme", params: {}, requestId: "t1" });
    assert.equal(r.error, null);
    assert.equal(r.quality.freshness, "live", "无机器可读时刻：沿披露先例 fetch 成功视为 live");
    assert.equal(r.data.asOf, null);
    assert.deepEqual(r.data.rows, [
      { categoryCode: "007003015", categoryName: "锦江系", changePercent: 3.85627793584843, securityCode: "600650", securityName: "锦江在线", szdf: 9.98 },
      { categoryCode: "007003052", categoryName: "航天科工集团", changePercent: 2.69602373333835, securityCode: "600501", securityName: "航天晨光", szdf: 9.88 },
    ]);
    assert.equal(t.calls[0].url, "https://emdatah5.eastmoney.com/dc/NXFXB/GetHotTheme");
  } finally {
    svc.dispose();
  }
});

test("[BR-SVC-03] 缓存 TTL：广度 60s——TTL 内零出网命中、过期重取；热点主题 300s——60s 时仍命中、过期才重取（两能力互不串键）", async () => {
  const t = fakeTransport(emRoutes());
  const svc = buildService(t);
  try {
    await svc.query({ capability: "market.breadth", params: {}, requestId: "t1" });
    await svc.query({ capability: "market.hotTheme", params: {}, requestId: "t1" });
    assert.equal(t.calls.length, 2);
    nowMs += 59 * 1000;
    await svc.query({ capability: "market.breadth", params: {}, requestId: "t2" });
    assert.equal(t.calls.length, 2, "59s：广度 TTL 内命中");
    nowMs += 60 * 1000;   // 累计 119s：广度过期、热点主题未过期
    await svc.query({ capability: "market.breadth", params: {}, requestId: "t3" });
    assert.equal(t.calls.length, 3, "119s：广度过期重取（breadthMs=60s）");
    await svc.query({ capability: "market.hotTheme", params: {}, requestId: "t3" });
    assert.equal(t.calls.length, 3, "119s < 300s：热点主题仍命中（hotThemeMs=300s）");
    nowMs += 181 * 1000;  // 累计 300s
    await svc.query({ capability: "market.hotTheme", params: {}, requestId: "t4" });
    assert.equal(t.calls.length, 4, "300s：热点主题过期重取");
    assert.equal(m.MKT_TTL.breadthMs, 60 * 1000);
    assert.equal(m.MKT_TTL.hotThemeMs, 300 * 1000);
  } finally {
    svc.dispose();
  }
});

test("[BR-SVC-04] 参数白名单：market 枚举外 / 未知键 / limit 越界 → invalid_data 零出网；hotTheme limit 钳制经白名单（1..50）", async () => {
  const t = fakeTransport(emRoutes());
  const svc = buildService(t);
  try {
    for (const q of [
      { capability: "market.breadth", params: { market: "US" } },
      { capability: "market.breadth", params: { bogus: 1 } },
      { capability: "market.hotTheme", params: { limit: 0 } },
      { capability: "market.hotTheme", params: { limit: 51 } },
      { capability: "market.hotTheme", params: { offset: 10 } },
    ]) {
      const r = await svc.query(Object.assign({ requestId: "t1" }, q));
      assert.equal(r.error && r.error.code, "invalid_data", JSON.stringify(q.params));
    }
    assert.equal(t.calls.length, 0, "参数拒绝零出网");
    const r = await svc.query({ capability: "market.hotTheme", params: { limit: 1 }, requestId: "t1" });
    assert.equal(r.error, null);
    assert.equal(r.data.rows.length, 1, "limit=1 白名单通过、切片 1 行");
  } finally {
    svc.dispose();
  }
});

test("[BR-SVC-05] 源未启用（默认态）→ unavailable（fail-closed 不出网）；模块关 → disabled", async () => {
  const t = fakeTransport(emRoutes());
  const svc = buildService(t, { providers: { "eastmoney-emdatah5": { enabled: false } } });
  try {
    const r = await svc.query({ capability: "market.breadth", params: {}, requestId: "t1" });
    assert.equal(r.data, null);
    assert.equal(r.error && r.error.code, "unavailable", "默认关：无候选 → unavailable");
    assert.equal(r.quality.status, "unavailable");
    assert.equal(t.calls.length, 0, "零出网");
  } finally {
    svc.dispose();
  }
  const t2 = fakeTransport(emRoutes());
  const svc2 = buildService(t2, null, false);   // 不 enable
  try {
    const r2 = await svc2.query({ capability: "market.hotTheme", params: {}, requestId: "t1" });
    assert.equal(r2.error && r2.error.code, "disabled", "模块关 → disabled");
    assert.equal(t2.calls.length, 0);
  } finally {
    svc2.dispose();
  }
});

test("[BR-SVC-06] 上游失败 → 原错误码透传（parse 不折算 network）；无 last-good 冒充", async () => {
  const t = fakeTransport([
    { test: (u) => u.indexOf("GetUpDownData") >= 0, respond: () => ok("<!DOCTYPE html><html><body>404</body></html>") },
  ]);
  const svc = buildService(t);
  try {
    const r = await svc.query({ capability: "market.breadth", params: {}, requestId: "t1" });
    assert.equal(r.data, null);
    assert.equal(r.error && r.error.code, "parse", "HTML 错误页 → parse（fail-closed）");
    assert.equal(r.quality.status, "unavailable");
  } finally {
    svc.dispose();
  }
});
