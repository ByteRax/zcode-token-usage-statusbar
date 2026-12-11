"use strict";
/* Market V4.0 红测回归套件（R01–R26 & V4 核心不变量）
 * 先在当前 HEAD (5366c4f2) 上运行捕获真实行为级红灯证据，待 V4 实施完成后全部转绿。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const ROOT = path.resolve(__dirname, "..");
const PLUGIN_DIR = path.join(ROOT, "plugins", "zcode-token-usage-statusbar");
const VIEW_PATH = path.join(PLUGIN_DIR, "extension-view-market.js");
const EXT_PATH = path.join(PLUGIN_DIR, "extension-market.cjs");
const ENGINE_PATH = path.join(PLUGIN_DIR, "market-engine.cjs");

const { createMarketMount } = require(EXT_PATH);
const { createCtx, createFakeEngine, flush } = require("./helpers/extension-market-harness.cjs");
const { loadMarket } = require("./helpers/market-slices.cjs");

function unwrapToolRes(r) {
  return (r && r.structuredContent) || r;
}

test("[V4-RED-R01] 市场视图必须支持点击切换资产并同步更新详情资产 ID", () => {
  const html = fs.readFileSync(VIEW_PATH, "utf8");
  assert.match(html, /data-asset-select|selectAsset\(/, "视图源码缺少可点击资产选择链路 (R01)");
});

test("[V4-RED-R02] quote.batch 投影必须透传逐资产独立 source 与 timing，不借用整批值", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const eng = createFakeEngine({
    query: async (q) => {
      if (q.capability === "instrument.search") {
        return {
          data: [
            { instrumentId: "commodity:spot:XAUUSD", symbol: "XAUUSD", name: { zh: "现货黄金", en: "Spot Gold" } },
            { instrumentId: "index:US:SPX", symbol: "SPX", name: { zh: "标普500", en: "S&P 500" } },
          ],
          source: { providerId: null, fallbackFrom: [] },
          timing: { fetchedAt: 1000, providerTimestamp: null, tradingDate: null },
          quality: { status: "ok", freshness: "unknown", marketStatus: "unknown", missingFields: [], warnings: [] },
          error: null,
          generation: 1,
        };
      }
      if (q.capability === "quote.batch") {
        return {
          data: [
            {
              instrumentId: "commodity:spot:XAUUSD",
              quote: { instrumentId: "commodity:spot:XAUUSD", price: 3786.25, change: 10, changePercent: 0.26, currency: "USD", quoteUnit: "USD/oz" },
              error: null,
              source: { providerId: "sina", fallbackFrom: [] },
              timing: { fetchedAt: 1000, providerTimestamp: 950, tradingDate: "2026-12-09" },
              quality: { status: "ok", freshness: "live", marketStatus: "open", missingFields: [], warnings: [] },
            },
            {
              instrumentId: "index:US:SPX",
              quote: { instrumentId: "index:US:SPX", price: 6821.45, change: -5, changePercent: -0.07, currency: "USD", quoteUnit: "点" },
              error: null,
              source: { providerId: "tencent", fallbackFrom: ["sina"] },
              timing: { fetchedAt: 2000, providerTimestamp: 1500, tradingDate: "2026-12-08" },
              quality: { status: "partial", freshness: "delayed", marketStatus: "closed", missingFields: ["volume"], warnings: [] },
            },
          ],
          source: { providerId: "batch-mixed", fallbackFrom: [] },
          timing: { fetchedAt: 2000, providerTimestamp: 1500, tradingDate: "2026-12-09" },
          quality: { status: "partial", freshness: "delayed", marketStatus: "unknown", missingFields: [], warnings: [] },
          error: null,
          generation: 1,
        };
      }
      return { data: null, source: { providerId: null, fallbackFrom: [] }, timing: {}, quality: { status: "unavailable", freshness: "unknown" }, error: { code: "unavailable" }, generation: 1 };
    },
  });
  const m = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir, loadEngine: () => eng.mod });
  try {
    await m.activate();
    await flush();
    const view = h.registeredViews.market;
    assert.ok(view && view.tools && view.tools.market_action && view.tools.market_snapshot);
    await view.tools.market_action.handler({ action: "settings.update", values: { market_enabled: true } });
    await view.tools.market_action.handler({ action: "watch.add", instrumentId: "commodity:spot:XAUUSD" });
    await view.tools.market_action.handler({ action: "watch.add", instrumentId: "index:US:SPX" });
    const snap = unwrapToolRes(await view.tools.market_snapshot.handler({ section: "watchlist", params: {} }));
    const xau = snap.data.items.find((x) => x.instrumentId === "commodity:spot:XAUUSD");
    const spx = snap.data.items.find((x) => x.instrumentId === "index:US:SPX");
    assert.ok(xau && spx);
    assert.equal(xau.source && xau.source.providerId, "sina", "XAU 必须保留逐项 source=sina，而非批次级 batch-mixed (R02)");
    assert.equal(spx.source && spx.source.providerId, "tencent", "SPX 必须保留逐项 source=tencent (R02)");
    assert.equal(xau.timing && xau.timing.providerTimestamp, 950, "XAU 必须透传逐项 timing (R02)");
    assert.equal(xau.quality && xau.quality.freshness, "live", "XAU 必须保留逐项 freshness=live (R02)");
    assert.equal(spx.quality && spx.quality.freshness, "delayed", "SPX 必须保留逐项 freshness=delayed (R02)");
  } finally {
    m.deactivate();
    h.cleanup();
  }
});

test("[V4-RED-R03] 详情投影在 quote.latest 返回 data+error (last-good) 时必须保留保底报价", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const eng = createFakeEngine({
    query: async (q) => {
      if (q.capability === "quote.latest") {
        return {
          data: { instrumentId: "commodity:spot:XAUUSD", price: 3786.25, change: 12.5, changePercent: 0.33, currency: "USD", quoteUnit: "USD/oz" },
          source: { providerId: "sina", fallbackFrom: ["tencent"] },
          timing: { fetchedAt: 1000, providerTimestamp: 900, tradingDate: "2026-12-09" },
          quality: { status: "partial", freshness: "stale", marketStatus: "unknown", missingFields: [], warnings: ["last-good"] },
          error: { code: "network", message: "offline" },
          generation: 1,
        };
      }
      return { data: [], source: { providerId: null, fallbackFrom: [] }, timing: {}, quality: { status: "ok", freshness: "unknown" }, error: null, generation: 1 };
    },
  });
  const m = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir, loadEngine: () => eng.mod });
  try {
    await m.activate();
    await flush();
    const view = h.registeredViews.market;
    await view.tools.market_action.handler({ action: "settings.update", values: { market_enabled: true } });
    const snap = unwrapToolRes(await view.tools.market_snapshot.handler({ section: "quotes", params: { instrumentId: "commodity:spot:XAUUSD", range: "1d" } }));
    assert.ok(snap.data && snap.data.quote && snap.data.quote.price === 3786.25, "data+error 并存时不得丢弃保底报价 (R03)");
    assert.equal(snap.data.quality && snap.data.quality.freshness, "stale", "保底报价须保留 stale 质量标示 (R03)");
    assert.equal(snap.error && snap.error.code, "network", "保底报价须同时携带失败错误码 (R03)");
  } finally {
    m.deactivate();
    h.cleanup();
  }
});

// S8 加固：原断言只认 `localStorage.getItem/setItem(CACHE_KEY` 这一种写法——换成中括号取接口、换个键名、写进
// sessionStorage / indexedDB 都拦不住。改为「视图代码里不得出现这三种存储接口的名字」（契约 §7 规则 2）；注释里提到不算。
test("[V4-RED-R04] 视图不得使用 localStorage / sessionStorage / indexedDB 跨会话持久化未授权行情数据", () => {
  const html = fs.readFileSync(VIEW_PATH, "utf8");
  const code = html.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");   // 去块注释；去行注释（不动 https:// 里的 //）
  for (const name of ["localStorage", "sessionStorage", "indexedDB"]) {
    assert.equal(new RegExp("\\b" + name + "\\b").test(code), false, "视图代码不得出现 " + name + "（不跨会话持久化行情数据，R04／契约 §7 规则 2）");
  }
});

/* R08/R09 的假源按路由器真实契约写（2026-12-09 主代理更正）：`declares(capability, instrumentId)` +
   `execute(request, call)` 回能力负载（quote.latest → {quotes:[…]}、chart.ohlc → {bars:[…]}、chart.intraday →
   {points:[…]}、quote.batch → {quotes:[…]}）。原夹具用的是臆造接口（supports()、回 {data}），与引擎对不上，
   断言意图不变：日 K 刷新只发 K 线不发分时；36 个资产的排程拆成 ≤32 的分片。 */
function realContractFake(id, capabilities, execute) {
  const manifest = { id, version: "t", authType: "none", priority: 5, capabilities, rateLimit: null, cachePolicy: {}, attribution: id, admission: "APPROVED" };
  return {
    id, manifest, priority: 5,
    declares(capability, instrumentId) {
      for (const c of capabilities) {
        if (c.capability !== capability) continue;
        if (c.instrumentIds == null) return instrumentId == null;
        return instrumentId != null && c.instrumentIds.indexOf(instrumentId) >= 0;
      }
      return false;
    },
    symbolFor() { return null; },
    async execute(request, call) { return execute(request, call); },
  };
}
function serviceWithFake(fake, loaded) {
  const scope = loaded || loadMarket({ layers: ["core", "transport", "providers", "services"], expose: ["MKT_INSTRUMENTS", "mktCreateService"] });
  const routes = Object.create(null);
  for (const c of fake.manifest.capabilities) routes[c.capability] = [fake.id];
  const cfg = Object.create(null);
  cfg[fake.id] = { enabled: true };
  return {
    scope,
    svc: scope.mktCreateService({
      now: () => Date.UTC(2026, 11, 9, 8, 0, 0),
      jitter: () => 0,
      registry: { instruments: scope.MKT_INSTRUMENTS, providers: [fake], routes },
      admission: [{ id: fake.id, admission: "APPROVED", approvedAt: null, evidence: [], conditions: [], maintainerNeeds: [] }],
      config: { providers: cfg },
      transport: { fetch() { throw new Error("real network must not be used"); } },
    }),
  };
}

test("[V4-RED-R08] 处于日K模式手动刷新不得发出隐藏分时 chart.intraday 请求", async () => {
  const TS = Date.UTC(2026, 11, 9, 7, 59, 0);
  const seenCaps = [];
  const ID = "index:SSE:000001";
  const fake = realContractFake("fake", [
    { capability: "quote.latest", instrumentIds: [ID] },
    { capability: "chart.intraday", instrumentIds: [ID] },
    { capability: "chart.ohlc", instrumentIds: [ID] },
  ], async (q) => {
    seenCaps.push(q.capability);
    if (q.capability === "quote.latest") {
      return { quotes: [{ instrumentId: ID, price: 3400, change: 10, changePercent: 0.3, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: TS }], providerTimestamp: TS };
    }
    if (q.capability === "chart.ohlc") {
      return { bars: [{ timestamp: Date.UTC(2026, 11, 8), open: 3380, high: 3410, low: 3370, close: 3400, volume: 1000, adjustment: "none", interval: "1d", session: "regular" }] };
    }
    return { points: [{ timestamp: TS, price: 3400, volume: 10 }], providerTimestamp: TS };
  });
  const { svc } = serviceWithFake(fake);
  svc.enable();
  const out = await svc.refresh({ scope: "quote", instrumentId: ID, period: "1d" });
  assert.ok(out.every((r) => !r.error), "日K刷新两项都应成功：" + JSON.stringify(out.map((r) => r.error)));
  assert.ok(seenCaps.includes("chart.ohlc"), "日K刷新应请求 chart.ohlc (R08)");
  assert.equal(seenCaps.includes("chart.intraday"), false, "日K刷新不得发出隐藏分时请求 (R08)");
  seenCaps.length = 0;
  await svc.refresh({ scope: "quote", instrumentId: ID, period: "1w" });
  assert.ok(seenCaps.includes("chart.ohlc") && !seenCaps.includes("chart.intraday"), "周K同样只发 K 线 (R08)");
  svc.dispose();
});

test("[V4-RED-R09] 排程 quote.batch 超过 32 个资产时必须分片而不报 invalid_data", async () => {
  /* 批量路径上适配器收到两个层次：params.instrumentIds = 服务层发出的整片（本用例的被测对象），
     instrumentIds = 批量规划器按「源 × 市场」切出的本次子组（ADR D20）。整片必须 ≤32、合起来恰好覆盖 36 个资产。 */
  const scope = loadMarket({ layers: ["core", "transport", "providers", "services"], expose: ["MKT_INSTRUMENTS", "mktCreateService"] });
  const allIds = scope.MKT_INSTRUMENTS.slice(0, 36).map((x) => x.id);
  const TS = Date.UTC(2026, 11, 9, 7, 59, 0);
  const chunks = new Map();   // 片键 → ids
  const fake = realContractFake("fake", [{ capability: "quote.batch", instrumentIds: allIds }], async (q) => {
    const chunk = q.params.instrumentIds;
    const group = q.instrumentIds;
    assert.ok(Array.isArray(group) && group.length > 0 && group.every((id) => chunk.indexOf(id) >= 0), "子组必须是整片的子集");
    chunks.set(chunk.join(","), chunk);
    return { quotes: group.map((id) => ({ instrumentId: id, price: 100, change: 1, changePercent: 1, open: null, high: null, low: null, previousClose: null, volume: null, providerTimestamp: TS })), providerTimestamp: TS };
  });
  const { svc } = serviceWithFake(fake, scope);
  svc.enable();
  const h = svc.subscribe({ visibility: "visible", capabilities: ["quote.batch"], ids: allIds, priority: 0, expiresAt: Date.UTC(2026, 11, 9, 9, 0, 0) });
  assert.ok(h, "订阅 36 个资产应成功");
  await new Promise((r) => setTimeout(r, 120));
  const list = Array.from(chunks.values());
  assert.ok(list.length >= 2, `36 资产应拆成 >=2 个 ≤32 分片，实际片数=${list.length} (R09)`);
  assert.ok(list.every((c) => c.length <= 32), `所有分片必须 ≤32，实际=${JSON.stringify(list.map((c) => c.length))} (R09)`);
  const seen = new Set();
  for (const c of list) for (const id of c) seen.add(id);
  assert.deepEqual(Array.from(seen).sort(), allIds.slice().sort(), "分片恰好覆盖全部 36 个资产");
  assert.equal(list.reduce((n, c) => n + c.length, 0), 36, "不重不漏");
  svc.dispose();
});

test("[V4-RED-R11/R12/R21/G25/G26] V4 核心能力：动态日历 TTL、交易时钟、100+目录、新增合规源与无网关 mcp 角色", () => {
  const scope = loadMarket({
    layers: ["core", "transport", "providers"],
    expose: ["MKT_INSTRUMENTS", "MARKET_PROVIDER_ADMISSION", "mktGetTradingClock", "mktCalcRSI", "mktCreateAlertEngine"],
  });
  assert.ok(scope.MKT_INSTRUMENTS.length >= 100, `精选资产目录应扩充至 >=100，当前=${scope.MKT_INSTRUMENTS.length} (R21/G27)`);
  assert.equal(typeof scope.mktGetTradingClock, "function", "必须提供经验证交易时钟 mktGetTradingClock (R12)");
  assert.equal(typeof scope.mktCalcRSI, "function", "必须提供纯函数指标库 (S4/G06)");
  assert.equal(typeof scope.mktCreateAlertEngine, "function", "必须提供预警状态机 (S6/G10)");
  const admIds = scope.MARKET_PROVIDER_ADMISSION.map((x) => x.id);
  assert.ok(admIds.includes("coingecko") && admIds.includes("fred") && admIds.includes("frankfurter"), `必须包含新增合规数据源适配器，当前=${admIds.join(",")} (G25)`);
  const jin10 = scope.MARKET_PROVIDER_ADMISSION.find((x) => x.id === "jin10");
  assert.ok(jin10 && jin10.admission === "APPROVED" && jin10.needsCredential === true,
    "金十 2026-12-12 解禁：jin10 为 APPROVED 且 needsCredential（无 Token 不登记）");
  const engMod = require(ENGINE_PATH);
  assert.equal(engMod.PROTOCOL_VERSION, 2, "V4 网关协议应升级至 v2 并移除 mcp 角色 (G12)");
});
