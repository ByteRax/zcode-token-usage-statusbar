"use strict";
// 市场挂载模块测试公共夹具：ctx 桩（照 tests/extension-phase1.test.cjs 的写法）+ 假引擎。
// 假引擎记录调用，但 setCredential 只记录 has/length，绝不保留 token 原文——
// sentinel 用例（[MC-EXT-11]）要扫描 harness 收集的一切出口，夹具自己也不能留原文。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const flush = async () => {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* 假引擎 subscribe 的可排程能力清单：与真引擎 src/market/services/05-facade.cjs 的 SVC_SCHEDULABLE
 * 同表镜像（手工复制漂移面）——一致性由 extension-market.test.cjs 的镜像棘轮用例锁定（改这处必须
 * 两处同步，棘轮会红）。导出供棘轮断言。 */
const SVC_SCHEDULABLE = ["quote.latest", "quote.batch", "chart.intraday", "calendar.economic", "news.feed", "news.search"];

const QUOTE = (instrumentId, price) => ({
  instrumentId, price, change: 1.2, changePercent: 0.42, open: price - 6, high: price + 3,
  low: price - 8, previousClose: price - 1.2, volume: 1234, currency: "USD", quoteUnit: "USD/oz",
});
const RESULT = (data, extra = {}) => Object.assign({
  data, source: { providerId: "sina", fallbackFrom: [] },
  timing: { fetchedAt: 1700000000000, providerTimestamp: 1700000000000, tradingDate: "2026-12-04" },
  quality: { status: "ok", freshness: "live", marketStatus: "unknown", missingFields: [], warnings: [] },
  error: null, generation: 3,
}, extra);

/* ctx 桩：记录 slots / commands / views / settings / log / workbench 全部调用。
 * opts.marketConfig：激活前预写进运行目录 market-config.json 的原始值（D07′ 配置源）；
 * 每个夹具都有独立的临时运行目录（opts.runtimeDir 可指定），绝不落个人运行目录。 */
function createCtx(opts = {}) {
  // opts.dataPath：指定数据目录（验端点路径预算这类取决于路径长度的分支）；缺省建一个短路径的临时目录
  const dataPath = opts.dataPath || fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-market-"));
  const runtimeDir = opts.runtimeDir || fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-runtime-"));
  if (opts.marketConfig) writeConfigFile(opts.marketConfig);
  // 挂载模块有清单声明门（清单没有市场贡献就完全静默）：默认造一份已声明市场贡献的插件目录，
  // 模拟整合后的真实布局；opts.marketManifest === "undeclared" 时造一份**没有**市场贡献的插件目录
  // （旧缓存 / 未整合的形态——不能指向真实插件目录，那一份现在已声明市场贡献）。
  let pluginDir = null;
  if (opts.marketManifest === "undeclared") {
    pluginDir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-plugin-plain-"));
    fs.mkdirSync(path.join(pluginDir, ".zcode-plugin"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, ".zcode-plugin", "plugin.json"), JSON.stringify({
      name: "zcode-token-usage-statusbar",
      extension: { contributes: { views: [{ id: "insights" }, { id: "context" }], commands: [{ id: "open-insights" }] } },
      slots: { "nav.primary": [{ id: "insights", target: { view: "insights" } }] },
    }));
  } else {
    pluginDir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-plugin-"));
    fs.mkdirSync(path.join(pluginDir, ".zcode-plugin"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, ".zcode-plugin", "plugin.json"), JSON.stringify({
      name: "zcode-token-usage-statusbar",
      extension: { contributes: { views: [{ id: "market", title: { "zh-CN": "市场行情" } }], commands: [{ id: "open-market" }] } },
      slots: {
        "sidePane.launcher": [{ id: "market", title: { "zh-CN": "市场行情" }, target: { view: "market" } }],
        "composer.status": [{ id: "market-chip", title: { "zh-CN": "行情" }, target: { command: "open-market" } }],
      },
    }));
  }
  const store = { values: Object.assign({}, opts.settings) };
  const settingsListeners = [];
  const slotUpdates = [];
  const logLines = [];
  const openedViews = [];
  const registeredViews = {};
  const registeredCommands = {};
  const registrationDisposables = [];   // 每个注册句柄记录是否被 dispose
  const track = () => { const d = { disposed: false, dispose() { this.disposed = true; } }; registrationDisposables.push(d); return d; };
  const workbenchCalls = { visibleSessions: 0, startDraft: [], draftError: opts.draftError || null };
  const ctx = {
    extension: { id: "zcode-token-usage-statusbar", version: "1.5.30",
      path: pluginDir || path.resolve(__dirname, "..", "..", "plugins", "zcode-token-usage-statusbar"), dataPath },
    log: {
      info: (...a) => logLines.push(["info", ...a]),
      warn: (...a) => logLines.push(["warn", ...a]),
      error: (...a) => logLines.push(["error", ...a]),
    },
    slots: { update(itemId, patch, scope) { slotUpdates.push({ itemId, patch, scope }); if (opts.slotThrows) throw new Error("slot boom"); } },
    views: {
      register(id, def) { registeredViews[id] = def; return track(); },
      async open(id, scope) { openedViews.push({ id, scope }); },
    },
    commands: { register(id, run) { registeredCommands[id] = run; return track(); } },
    env: { async get() { return { locale: opts.locale || "zh-CN" }; }, onDidChange() { return { dispose() {} }; } },
    context: { async get() { return null; }, onDidChange() { return { dispose() {} }; } },
    workbench: {
      async visibleSessions() { workbenchCalls.visibleSessions += 1; return []; },
      onDidChange() { return { dispose() {} }; },
      async startDraft(input) {
        workbenchCalls.startDraft.push(input && input.text);
        if (workbenchCalls.draftError) { const e = new Error("no window"); e.code = workbenchCalls.draftError; throw e; }
      },
    },
    settings: {
      async get() { return { values: Object.assign({}, store.values) }; },
      async update(patch) {
        // 宿主语义：values ≤64 键、键须在 userConfig、成功后触发 onDidChange（同键不可既写又清）
        if (patch.clear) { for (const k of patch.clear) delete store.values[k]; }
        if (patch.values) {
          for (const [k, v] of Object.entries(patch.values)) {
            const t = typeof v;
            if (t !== "string" && t !== "number" && t !== "boolean") throw errCode("invalid-input");
            store.values[k] = v;
          }
        }
        const snapshot = Object.assign({}, store.values);
        for (const fn of settingsListeners.slice()) { try { fn({ values: snapshot }); } catch { /* ignore */ } }
      },
      onDidChange(fn) { settingsListeners.push(fn); return { dispose() { const i = settingsListeners.indexOf(fn); if (i >= 0) settingsListeners.splice(i, 1); } }; },
    },
  };
  function errCode(code) { const e = new Error(code); e.code = code; return e; }
  /* 运行目录 market-config.json 的直读写（模拟主进程 / 外部写入；setup 不走锁，单进程内没有竞争） */
  function writeConfigFile(values) {
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(path.join(runtimeDir, "market-config.json"),
      JSON.stringify(Object.assign({ version: 1 }, values)), "utf8");
  }
  function readConfigFile() {
    try { return JSON.parse(fs.readFileSync(path.join(runtimeDir, "market-config.json"), "utf8")); }
    catch { return null; }
  }
  function readStatusFile() {
    try { return JSON.parse(fs.readFileSync(path.join(runtimeDir, "market-status.json"), "utf8")); }
    catch { return null; }
  }
  return { ctx, store, settingsListeners, slotUpdates, logLines, openedViews, registeredViews, registeredCommands, registrationDisposables, workbenchCalls,
    runtimeDir, dataPath, writeConfigFile, readConfigFile, readStatusFile,
    credentialPath: path.join(dataPath, "market", "credential.json"),
    writeCredentialFile(token) {
      fs.mkdirSync(path.join(dataPath, "market"), { recursive: true });
      fs.writeFileSync(path.join(dataPath, "market", "credential.json"),
        JSON.stringify({ jin10_token: token }), { encoding: "utf8", mode: 0o600 });
    },
    cleanup() {
      try { fs.rmSync(dataPath, { recursive: true, force: true }); } catch { /* ignore */ }
      try { fs.rmSync(runtimeDir, { recursive: true, force: true }); } catch { /* ignore */ }
      if (pluginDir) { try { fs.rmSync(pluginDir, { recursive: true, force: true }); } catch { /* ignore */ } }
    } };
}

/* 假引擎：deps.marketEngine 注入。query 按 capability 分派（opts.respond 可覆盖）。 */
function createFakeEngine(opts = {}) {
  const calls = { activate: 0, deactivate: 0, applyConfig: [], query: [], refresh: [], probe: [],
    subscribe: [], unsubscribe: [], setCredential: [], onEventCbs: [], clearCache: 0 };
  const respond = opts.respond || ((q) => {
    if (q.capability === "instrument.search") {
      return RESULT([{ instrumentId: "commodity:spot:XAUUSD", symbol: "XAUUSD", name: "现货黄金" }]);
    }
    // 与真引擎同形：quote.batch 逐项是信封 {instrumentId, quote, error}（src/market/services/05-facade.cjs 的 out.push），
    // quote.latest 的 data 才是报价对象。12-05 实机：这里曾返回扁平报价，挂载层照着假引擎写，真引擎的报价在页面上全是「—」。
    if (q.capability === "quote.batch") return RESULT(q.params.instrumentIds.map((id) => ({ instrumentId: id, quote: QUOTE(id, 2391.5), error: null })));
    if (q.capability === "quote.latest") return RESULT(QUOTE(q.instrumentId, 2391.5));
    // 与真引擎同形（数据契约 §3）：chart.intraday / chart.sparkline 的 data 是 {instrumentId, range, points} 对象，
    // 不是点数组——旧夹具缺这个分支（落进末尾的 unavailable），D17/V3.1 起总览与行情页的分时投影要靠它贯通。
    if (q.capability === "chart.intraday" || q.capability === "chart.sparkline") {
      return RESULT({ instrumentId: q.instrumentId, range: (q.params && q.params.range) || "1d",
        points: [{ timestamp: 1700000000000, price: 2390.5, volume: 12 },
                 { timestamp: 1700000060000, price: 2391.5, volume: 8 }] });
    }
    if (q.capability === "calendar.economic") return RESULT([{ id: "ev1", title: "美国CPI", importance: 3, scheduledAt: 1700000000000, status: "scheduled" }]);
    // D17：data={items,hasMore,cursor,reset?}，cursor 是 ≤64 字符的不透明句柄字符串（不再是 {providerId,queryHash,opaque}
    // 结构对象——那种形状过不了挂载层的 CURSOR_RE，news.more 恒 invalid-input）；末页才是 hasMore:false 且不带 cursor。
    if (q.capability === "news.feed") {
      return RESULT({ items: [{ id: "n1", providerId: "jin10", publishedAt: 1700000000000,
        title: "美联储会议纪要发布", summary: "联储官员讨论利率路径", url: "https://example.com/a", importance: 3, tags: [] }],
        hasMore: true, cursor: "em-1700000000000-abcdef" });
    }
    return RESULT(null, { error: { code: "unavailable" } });
  });
  const L = {
    activate: async () => { calls.activate += 1; },
    deactivate: () => { calls.deactivate += 1; },
    dispose: () => {},
    state: () => ({ role: "owner", enabled: true, generation: 3, status: "active" }),
    applyConfig: (cfg) => calls.applyConfig.push(cfg),
    query: async (q) => { calls.query.push(q); return respond(q); },
    // D19：refresh 接受完整 spec {scope, instrumentId?, range?}；回包可经 opts.refreshResults 配置（缺省一帧，
    // 传 [] 走「0 个任务」的空数组路径），调用记录按 spec 原样保存。
    refresh: async (spec) => {
      calls.refresh.push(spec);
      const results = opts.refreshResults !== undefined ? opts.refreshResults : [RESULT(QUOTE("x", 1))];
      return Array.isArray(results) ? results.slice() : results;
    },
    subscribe: (demand) => {
      calls.subscribe.push(demand);
      // ADR D28（V3.1）：与真 facade（src/market/services/05-facade.cjs 的 subscribe）同语义——
      // SVC_SCHEDULABLE 之外的能力（如本地 instrument.search）过滤后接受，不再整体返回 null；
      // 回执带 filtered（被过滤掉的能力），过滤后为空才返回 null。
      const SCHED = SVC_SCHEDULABLE;
      const caps = Array.isArray(demand.capabilities) ? demand.capabilities : [];
      const schedulable = caps.filter((c) => SCHED.indexOf(c) >= 0);
      if (!schedulable.length) return null;
      return {
        subscriberId: demand.subscriberId, generation: demand.generation,
        filtered: caps.filter((c) => SCHED.indexOf(c) < 0),
        unsubscribe() { calls.unsubscribe.push(demand.subscriberId); },
      };
    },
    unsubscribe: (sid) => calls.unsubscribe.push(sid),
    health: async () => ({ generation: 3, owner: { instanceId: "fake", startedAt: 1, endpointKind: "unix" } }),
    probe: async (providerId, capability) => { calls.probe.push({ providerId, capability }); return RESULT({ ok: true }); },
    setCredential: (profileId, value) => calls.setCredential.push({ profileId, has: value !== null, length: value ? value.length : 0 }),
    onEvent: (cb) => { calls.onEventCbs.push(cb); return () => { const i = calls.onEventCbs.indexOf(cb); if (i >= 0) calls.onEventCbs.splice(i, 1); }; },
    clearCache: () => { calls.clearCache += 1; },
  };
  return { calls, module: { VERSION: "test", PROTOCOL_VERSION: 1, createMarketLifecycle: () => L, connectGateway: () => { throw new Error("not used"); } } };
}

module.exports = { createCtx, createFakeEngine, flush, wait, QUOTE, RESULT, SVC_SCHEDULABLE };
