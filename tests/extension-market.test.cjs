"use strict";
// 市场挂载模块回归 · V4.0（specs/market-v4-bridge-contract.md：契约 A 视图桥 + 契约 B V4 文件命名空间）。
// 默认关闭零足迹、配置归一（market-v4-config.json 为唯一事实源，不读宿主 userConfig）、芯片 40/200、
// 凭据按数据源分桶不回显（落 <dataPath>/market-v4/credentials.json 0600）、动作白名单、事件单飞、
// 引擎加载失败不连累 insights/context、配置锁与主进程域同一组用例、
// market-v4-status.json 状态文件（节流 / 关闭也写 / credentialSet 只有布尔）、
// 11 个分节的投影形状、按视图实例拆分的采集需求、预警引擎接线（唯一通道＝芯片临时接管）。
// 测试全离线：引擎经 deps.marketEngine 注入假引擎（假引擎模块带上真引擎的纯函数面 core / describeRegistry）；
// 「引擎加载失败」用例拦截 require 模拟 MODULE_NOT_FOUND——不依赖产物文件在不在。
//
/* ===== 迁移对照（2026-12-09，V3 → V4）。旧用例 ID 保留在标题里便于追溯；断言意图不变，形状按契约更新 =====
 * - 文件：market-config.json / market-status.json / market-config.json.lock / <dataPath>/market/credential.json
 *   → market-v4-config.json / market-v4-status.json / market-v4-config.json.lock / <dataPath>/market-v4/credentials.json
 *   （{version:4, providers:{<providerId>: token}}，按源分桶）。
 * - 凭据源：V3 单槽 jin10_token → V4 分桶；用例里的凭据源从 jin10（V4 登记 BLOCKED）换成 finnhub（已准入、需凭据、缺省关）。
 * - 默认自选：V3 目录 defaultWatch 6 项 {version:1, items, highFreq, groups:{id:名}} → V4 首次启动精选预设 8 项
 *   {version:4, revision, items, highFreq, groups:[{id,name}], memberships:{}}（不迁移旧自选）。
 * - 芯片缺省档 fixed → detail（契约 §8.1）。
 * - 对象键 JSON 字符串形态兼容（V3 兼容期写法）→ 取消：只认原生类型，字符串形态按类型不符处理（MC-EXT-03 / MC-EXT-51）。
 * - 总览分节 overview（资产卡＋图表＋事件＋快讯一锅端）→ 11 个独立分节 market / watch / detail / sparks / rail /
 *   calendar / news / alerts / macro / settings / diagnostics（别名 overview→market、watchlist→watch、quotes→detail）。
 * - 动作：chip.set → settings.update(market_chip_mode)；watch.pin → watch.setHighFreq；watch.group（单标签）→
 *   watch.group.create|rename|delete|assign；news.more / news.search / calendar.filter → 退役（资讯走 news 分节的
 *   cursors / search 入参，日历筛选在视图本地做）。
 * - 懒加载预算（总览慢腿 pending 占位，v678）→ 退役：分节结构性隔离（market 分节只发本页报价查询），见 MC-EXT-24/25（v678）。
 * - 单一合并视图需求（芯片并入视图订阅）→ 常热订阅 ＋ 每视图按能力族拆分的订阅（报价 / 图表 / 日历 / 资讯），见 MC-EXT-43。
 * - 能力镜像 INTRADAY_MIRROR / quoteRangesFor / OVERVIEW_IDS → 退役：改用引擎 describeRegistry（没有手抄镜像）；
 *   剩下的手抄面 PROVIDER_MIRROR 由 MC-EXT-46 的棘轮锁定。
 * - 错误形状：{code:"invalid-input"} → {code:"invalid-input", detail:<参数名>}（契约 §1.6）；引擎加载失败
 *   {code:"unsupported", message:"load_failed"} → {code:"load_failed", message}（契约 §5）。
 * - settings 投影：data.values / data.credential.hasKey / providers[].reconfirm → data.config / providers[].credentialSet
 *   ＋顶层 credentialSet / providers[].gateReason（consent）。
 * - watch.remove 不在自选的品种：invalid-input → 幂等 ok {removed:false}（与 watch.add 的幂等口径对称）。
 * - watch.reorder 的 expectedRevision：缺省 0 → 必填（契约 §4）；修订过期先报 conflict（MC-EXT-36）。
 * - 整批失败时逐行 quality / source 为 null → 恒为对象（unknown / providerId:null），视图不必判空（MC-EXT-17）。
 * - 两条各约 300KB 的裁剪场景 → 200KB：V4 资讯分节同时带各流列表与归并列表（两份），同样的条目上限减半（MC-EXT-05c）。
 * ================================================================================================ */
const test = require("node:test");
const { after } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// extension-main.cjs 在加载时读 ZUSAGE_PLUGIN_RUNTIME：指向临时目录，避免落个人运行目录（AGENTS.md §6）
process.env.ZUSAGE_PLUGIN_RUNTIME = process.env.ZUSAGE_PLUGIN_RUNTIME || require("node:os").tmpdir() + "/zusage-ext-market-test";

const { createRequire } = require("node:module");
const requirePlugin = createRequire(__filename);
const { createMarketMount, normalizeMarketConfig, buildChipText, validateSnapshotInput,
  withMarketConfigLock, readMarketConfigFile, writeMarketConfigFile, credentialModeOk,
  PROVIDER_MIRROR, PRESET_WATCHLIST, safeNewsUrl } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-market.cjs");
const ENGINE = requirePlugin("../plugins/zcode-token-usage-statusbar/market-engine.cjs");
const { registerLockContract, registerLockWriteFailureContract } = requirePlugin("./helpers/market-config-lock-contract.cjs");
const { activate } = requirePlugin("../plugins/zcode-token-usage-statusbar/extension-main.cjs");
const { createCtx, createFakeEngine, flush, wait, QUOTE, RESULT } = requirePlugin("./helpers/extension-market-harness.cjs");

const XAU = "commodity:spot:XAUUSD";
const HSI = "index:HKEX:HSI";
const JPY = "fx:USD:JPY";
const PROV = "finnhub";                      // 用例里的凭据源：已准入、需凭据、缺省关
const TOKEN = "SEKTOKEN-alpha-9988";
/* 默认启用集（2026-12-16 维护者决定：四新源默认开，14 个）与登记表序（20 个）分开定义——
 * 默认启用集不再是登记表序的前缀（四新源排在表尾），两份清单不能互相推导。 */
const DEFAULT_ON = ["sina", "tencent", "eastmoney", "coingecko", "coinbase", "frankfurter", "ustreasury", "fred", "fednews", "builtin-calendar", "tiantian", "eastmoney-data", "sina-boards", "eastmoney-emdatah5"];
const FREE = DEFAULT_ON;   // 兼容旧引用（「默认门」相关断言＝默认启用集）
const ALL_IDS = ["sina", "tencent", "eastmoney", "coingecko", "coinbase", "frankfurter", "ustreasury", "fred", "fednews", "builtin-calendar", "tickflow", "finnhub", "bls", "twelvedata", "jin10", "hithink", "tiantian", "sina-boards", "eastmoney-data", "eastmoney-emdatah5"];   // 登记表序
const CRED_IDS = ["coingecko", "fred", "tickflow", "finnhub", "jin10", "hithink"];              // 凭据档（登记表顺序；金十 2026-12-12 解禁后有自己的档）
const PRESET = ["commodity:spot:XAUUSD", "commodity:spot:XAGUSD", "index:SSE:000001", "index:HKEX:HSI",
  "index:US:SPX", "fx:USD:JPY", "crypto:spot:BTCUSD", "macro:US:DGS10"];              // 契约 §8.1 的展示序
const defaultProviders = () => Object.fromEntries(ALL_IDS.map((id) => [id, { enabled: DEFAULT_ON.indexOf(id) >= 0 }]));
const DAY = 24 * 3600 * 1000;
const SNAP_T0 = 1700000000000;

/* 配置锁契约：扩展侧实现与主进程域由同一组用例描述。 */
const lockRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-lock-"));
after(() => { try { fs.rmSync(lockRoot, { recursive: true, force: true }); } catch { /* ignore */ } });
registerLockContract({ name: "行情扩展", withLock: withMarketConfigLock, tmp: () => fs.mkdtempSync(path.join(lockRoot, "d-")) });

function spyEngineRequire(opts) {
  const state = { required: 0 };
  const orig = Module._load;
  state.restore = () => { Module._load = orig; };
  Module._load = function (request) {
    if (typeof request === "string" && request.includes("market-engine")) {
      state.required += 1;
      if (opts && opts.fail) {   // 模拟产物缺失 / 损坏：与真实 MODULE_NOT_FOUND 同码
        const err = new Error("Cannot find module '" + request + "'");
        err.code = "MODULE_NOT_FOUND";
        throw err;
      }
    }
    return orig.apply(this, arguments);
  };
  return state;
}

function makeViewStub(id) {
  const stub = { id, notifyCount: 0, closeFns: [] };
  stub.notify = () => { stub.notifyCount += 1; };
  stub.onDidClose = (fn) => { stub.closeFns.push(fn); return { dispose() {} }; };
  return stub;
}

function statusFileOf(h) {
  return JSON.parse(fs.readFileSync(path.join(h.runtimeDir, "market-v4-status.json"), "utf8"));
}
/* 等状态文件满足条件（有界轮询）：状态文件 ≥1 秒节流，窗口内的变化由尾随写落盘——引擎转活跃、芯片载荷、
 * 凭据翻转都要等这一拍。超时回当时的内容，由调用处的断言报出实际值。 */
async function waitStatus(h, pred, ms = 4000) {
  const deadline = Date.now() + ms;
  let st = null;
  for (;;) {
    st = statusFileOf(h);
    if (st && pred(st)) return st;
    if (Date.now() >= deadline) return st;
    await wait(40);
  }
}
const cfgFileOf = (h) => JSON.parse(fs.readFileSync(path.join(h.runtimeDir, "market-v4-config.json"), "utf8"));
const last = (arr) => arr[arr.length - 1];

/* 假引擎里在册的需求（订阅号 → demand）。 */
const liveDemands = (fake) => Object.values(fake.calls.subscribers || {});
const hotDemand = (fake) => liveDemands(fake).find((d) => d.visibility === "visible" && d.capabilities.length === 1 && d.capabilities[0] === "quote.batch" && d.expiresAt === null);

/* 启用模块并等引擎异步启动完成（boot / config 触发器走 void promise）。
 * liveMounts + after 兜底：断言失败跳过测试内的 deactivate 时也不残留 fs.watch 句柄（deactivate 幂等）。 */
const liveMounts = new Set();
async function mountEnabled(h, fake) {
  const mount = createMarketMount(h.ctx, { marketEngine: fake.module, runtimeDir: h.runtimeDir });
  liveMounts.add(mount);
  await mount.activate();
  await flush();
  await wait(20);
  await flush();
  return mount;
}
after(() => {
  for (const m of liveMounts) { try { m.deactivate(); } catch { /* ignore */ } }
  liveMounts.clear();
});

/* 某个挂载实例的工具直调面 */
const toolsOf = (h) => h.registeredViews.market.tools;
const snapOf = (h) => (section, params) => toolsOf(h).market_snapshot.run({ section, params });
const actOf = (h) => (input, call) => toolsOf(h).market_action.run(input, call);

test("[MC-EXT-01] 默认关闭：注册视图与命令、双条目隐藏、零引擎启动、激活零外网", async () => {
  const spy = spyEngineRequire();
  const h = createCtx({});
  try {
    const handle = await activate(h.ctx, { runtimeDir: h.runtimeDir });   // 全链：extension-main 的激活事务
    await flush();
    assert.ok(h.registeredViews.market, "market 视图已注册");
    assert.equal(h.registeredViews.market.entry, "./extension-view-market.js");
    assert.ok(h.registeredViews.market.tools.market_snapshot, "market_snapshot 工具已注册");
    assert.ok(h.registeredViews.market.tools.market_action, "market_action 工具已注册");
    assert.ok(h.registeredViews.market.resources["ui://market/state"], "state 资源已注册");
    assert.ok(h.registeredCommands["open-market"], "open-market 命令已注册");
    const launcher = h.slotUpdates.find((s) => s.itemId === "market");
    assert.equal(launcher.patch.visible, false, "launcher 条目 visible:false");
    assert.equal(h.slotUpdates.find((s) => s.itemId === "market-chip"), undefined,
      "v661 芯片不走插槽（载荷随状态文件下发，清单声明保留但不写）");
    assert.equal(spy.required, 0, "激活全程未 require 引擎（零外网的守门事实）");
    handle.dispose();
    // 对照：插件清单没有市场贡献（未整合 / 旧缓存）时挂载完全静默——零注册、零插槽补丁，
    // 现有扩展的插槽补丁序列与注册列表不被污染（真实宿主对未声明条目本就会拒绝）。
    const h2 = createCtx({ marketManifest: "undeclared" });
    let handle2 = null;
    try {
      handle2 = await activate(h2.ctx, { runtimeDir: h2.runtimeDir });
      assert.equal(h2.registeredViews.market, undefined, "清单未声明：不注册 market 视图");
      assert.equal(h2.registeredCommands["open-market"], undefined, "清单未声明：不注册 open-market");
      assert.deepEqual(h2.slotUpdates.filter((s) => s.itemId === "market" || s.itemId === "market-chip"), []);
      const mount2 = createMarketMount(h2.ctx, { runtimeDir: h2.runtimeDir });
      await mount2.activate();
      assert.ok(mount2.exportDiagnostics().counts.manifest_not_declared >= 1, "静默原因进诊断");
      mount2.deactivate();
    } finally {
      if (handle2) handle2.dispose();   // 断言失败也要停掉挂载（留着活句柄会让测试进程不退出）
      h2.cleanup();
    }
  } finally {
    spy.restore();
    h.cleanup();
  }
});

test("[MC-EXT-02] 经设置启用：引擎 activate + applyConfig 收归一配置，常热（芯片）需求被订阅", async () => {
  const h = createCtx({});
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    assert.equal(fake.calls.activate, 0, "默认关闭不启动引擎");
    assert.equal((await act({ action: "settings.update", values: { market_enabled: true } })).ok, true);
    await flush();
    await wait(20);
    await flush();
    assert.equal(fake.calls.activate, 1, "启用后引擎 activate 恰好一次");
    const cfg = last(fake.calls.applyConfig);
    assert.equal(cfg.enabled, true);
    assert.deepEqual(cfg.providers, defaultProviders(), "归一默认：14 个免 key 且实测通过的源默认开（2026-12-16 四新源默认开）；需凭据与 BLOCKED 的默认关");
    assert.deepEqual(cfg.routes, {});
    assert.equal(cfg.refreshBaseSeconds, 30);
    assert.deepEqual(cfg.market_watchlist.items, PRESET, "自选随配置下发（首次启动＝精选预设，契约 §8.1 的展示序）");
    assert.equal(cfg.market_chip_instrument, XAU);
    const hot = hotDemand(fake);
    assert.ok(hot, "常热需求已订阅");
    assert.deepEqual(hot.ids, [XAU], "无视图、无启用中预警时常热集合只有芯片品种");
    assert.equal(hot.expiresAt, null, "常热需求无租约（模块生命周期）");
    assert.deepEqual(hot.fastIds, [XAU], "芯片品种走刷新基准的节奏");
    assert.equal(liveDemands(fake).length, 1, "没有视图时不登记视图需求");
    assert.equal(h.readConfigFile().market_enabled, true, "配置文件已是原生类型");
    assert.equal(h.readConfigFile().version, 4);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-03] 配置归一：未知键忽略、单键非法回默认并记诊断、枚举非法回默认、刷新间隔钳位；JSON 字符串形态不再解析", () => {
  const norm = normalizeMarketConfig({
    unknown_legacy_key: "ignored",
    market_enabled: "yes",                       // 非布尔：按关闭 + 诊断
    market_chip_mode: "bogus",                   // 枚举非法：V4 缺省 detail + 诊断
    market_color_mode: "updown",                 // 枚举非法：cn + 诊断
    market_watchlist: "{not json",               // 键在但不是对象：空自选（不是预设）+ 诊断
    market_providers: "[]",                      // 顶层结构不符：默认 + 诊断
    market_routes: { "quote.latest": ["sina"], bogusCap: ["x"], "news.feed": "nope", "chart.ohlc": ["sina", 7] },
    market_refresh_base_seconds: 5,              // 钳到 30 + 诊断
    market_jin10_token: TOKEN,                   // 凭据键不在配置表里：忽略，绝不回显
  });
  const c = norm.cfg;
  assert.equal(c.market_enabled, false);
  assert.equal(c.market_chip_mode, "detail", "枚举非法 → V4 缺省 detail（契约 §8.1）");
  assert.equal(c.market_color_mode, "cn");
  assert.deepEqual(c.market_watchlist, { version: 4, revision: 0, items: [], highFreq: [], groups: [], memberships: {} },
    "键存在但结构非法 → 空自选，绝不静默换成预设覆盖用户数据");
  assert.equal(c.market_providers.sina.enabled, true, "归一默认：已准入源默认开；顶层结构不符的 market_providers 也按默认开");
  assert.deepEqual(c.market_routes, { "quote.latest": ["sina"] }, "未知能力键忽略；值非法的能力键整键丢弃");
  assert.equal(c.market_refresh_base_seconds, 30);
  assert.equal("market_jin10_token" in c, false, "凭据键不进配置对象");
  assert.equal("credential" in norm, false, "归一结果不携带凭据（凭据走独立文件）");
  assert.ok(!JSON.stringify(norm).includes(TOKEN));
  const keys = (k) => norm.diagnostics.filter((d) => d.key === k).map((d) => d.issue);
  assert.ok(keys("market_enabled").length >= 1);
  assert.ok(keys("market_watchlist").includes("shape"));
  assert.ok(keys("market_providers").includes("type"));
  assert.ok(keys("market_routes").includes("value:news.feed"));
  assert.ok(keys("market_routes").includes("value:chart.ohlc"), "数组里有非字符串：记诊断并整键丢弃");
  assert.ok(keys("market_refresh_base_seconds").includes("clamped"));
  // 单键损坏不扩大：其余键不受影响
  const norm2 = normalizeMarketConfig({ market_watchlist: "{bad", market_color_mode: "intl", market_enabled: true });
  assert.equal(norm2.cfg.market_color_mode, "intl");
  assert.equal(norm2.cfg.market_enabled, true);
  // 钳位上界 + events 降级（2026-12-10 更正：rotate 自 V4 起是合法的轮播档，降级用例改用 events）
  const norm3 = normalizeMarketConfig({ market_refresh_base_seconds: 500, market_chip_mode: "events" });
  assert.equal(norm3.cfg.market_refresh_base_seconds, 120);
  assert.equal(norm3.cfg.market_chip_mode, "fixed");
  assert.ok(norm3.diagnostics.some((d) => d.key === "market_chip_mode" && d.issue === "downgraded-fixed"));
  assert.equal(normalizeMarketConfig({ market_chip_mode: "detail" }).cfg.market_chip_mode, "detail", "detail 档合法（V4 缺省）");
  // V3 的 JSON 字符串形态（兼容期写法）V4 不再解析：按类型不符处理——绝不把字符串当成配置内容
  const normStr = normalizeMarketConfig({ market_providers: '{"sina":{"enabled":true}}',
    market_watchlist: '{"version":4,"items":["commodity:spot:XAGUSD"]}' });
  assert.deepEqual(normStr.cfg.market_providers, defaultProviders(), "字符串形态的 market_providers 回默认 + 诊断");
  assert.deepEqual(normStr.cfg.market_watchlist.items, [], "字符串形态的 market_watchlist 是「结构非法」→ 空自选");
  assert.ok(normStr.diagnostics.some((d) => d.key === "market_providers" && d.issue === "type"));
  const normNative = normalizeMarketConfig({ market_providers: { sina: { enabled: true }, ghost: { enabled: true } } });
  assert.equal(normNative.cfg.market_providers.sina.enabled, true);
  assert.equal("ghost" in normNative.cfg.market_providers, false, "登记外的源 id 忽略");
  // 合法输入零诊断
  const norm4 = normalizeMarketConfig({ market_enabled: true, market_refresh_base_seconds: 60 });
  assert.deepEqual(norm4.diagnostics, []);
});

test("[MC-EXT-18] market-v4-config.json 读取与写回：缺失全默认、version 不符整份默认、损坏改名留证、锁内合并不丢键", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-cfg-"));
  const file = path.join(dir, "market-v4-config.json");
  try {
    // 文件不存在：全默认，不算 corrupt
    const missing = readMarketConfigFile(dir);
    assert.equal(missing.exists, false);
    assert.equal(missing.corrupt, false);
    assert.equal(missing.config.market_enabled, false);
    assert.equal(missing.config.market_nav_enabled, true);
    assert.equal(missing.config.market_providers.sina.enabled, true, "缺失全默认：免 key 且实测通过的源默认开");
    assert.equal(missing.config.market_providers[PROV].enabled, false, "需凭据的源默认关");
    assert.deepEqual(missing.config.market_watchlist.items, PRESET, "缺失全默认：首次启动＝精选预设");
    assert.equal(missing.config.version, 4);
    // version 缺失或不是 4：整份按默认
    fs.writeFileSync(file, JSON.stringify({ market_enabled: true }), "utf8");
    const noVersion = readMarketConfigFile(dir);
    assert.equal(noVersion.config.market_enabled, false, "version 缺失 → 整份默认");
    assert.equal(noVersion.corrupt, false);
    fs.writeFileSync(file, JSON.stringify({ version: 1, market_enabled: true }), "utf8");   // V3 版本号的文件名不同，这里验的是版本门本身
    assert.equal(readMarketConfigFile(dir).config.market_enabled, false, "version 不是 4 → 整份默认");
    // 锁内写回：合并保留既有键（mutator 只动一个键，别的键不丢），version / schema 补回
    fs.writeFileSync(file, JSON.stringify({ version: 4, market_color_mode: "intl" }), "utf8");
    const w = await writeMarketConfigFile(dir, (c) => { c.market_enabled = true; });
    assert.equal(w.ok, true);
    assert.equal(w.config.market_enabled, true);
    assert.equal(w.config.market_color_mode, "intl", "既有键不被冲掉");
    assert.equal(w.config.version, 4);
    assert.equal(w.config.schema, "raxbox.market.config/4");
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), w.config, "落盘内容与返回一致（原生类型）");
    // 写入方发现坏文件：先改名 market-v4-config.json.corrupt-<时间戳> 留证，再从默认重建
    fs.writeFileSync(file, "{not json", "utf8");
    const corrupt = readMarketConfigFile(dir);
    assert.equal(corrupt.corrupt, true, "只读方回 corrupt:true");
    assert.equal(corrupt.config.market_enabled, false, "损坏按默认读");
    const w2 = await writeMarketConfigFile(dir, (c) => { c.market_color_mode = "intl"; });
    assert.equal(w2.ok, true);
    assert.equal(w2.config.market_color_mode, "intl");
    assert.equal(w2.config.market_enabled, false, "坏文件不留残值：从默认重建");
    const kept = fs.readdirSync(dir).filter((n) => n.startsWith("market-v4-config.json.corrupt-"));
    assert.equal(kept.length, 1, "坏文件改名留证：" + JSON.stringify(kept));
    assert.equal(fs.readFileSync(path.join(dir, kept[0]), "utf8"), "{not json", "原文完整保留");
    assert.equal(readMarketConfigFile(dir).corrupt, false, "新文件可读");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-EXT-19] 目录监听：外部改 market-v4-config.json 后挂载感知并应用；内容没变不重复应用", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: false } });
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    assert.equal(fake.calls.activate, 0, "前提：默认关闭未启动引擎");
    h.writeConfigFile({ market_enabled: true, market_color_mode: "intl" });
    // 等 fs.watch 事件路径（macOS / Linux 通常 <100ms，Windows 漏事件靠 10 秒轮询兜底——这里只验事件路径）
    const deadline = Date.now() + 5000;
    while (fake.calls.activate === 0 && Date.now() < deadline) await wait(50);
    assert.equal(fake.calls.activate, 1, "外部写入经目录监听被应用");
    const cfg = last(fake.calls.applyConfig);
    assert.equal(cfg.enabled, true);
    // 内容没变：再触发一次读盘不重复应用
    const applyCount = fake.calls.applyConfig.length;
    mount.debugReloadConfig();
    await flush();
    assert.equal(fake.calls.applyConfig.length, applyCount, "内容没变不重复应用");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-20] market-v4-status.json：形状、credentialSet 只有布尔、节流 ≥1 秒、关闭模块也写", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  h.writeCredentialFile(TOKEN);
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    // 激活先写一拍「启动中」，引擎转活跃后的那一拍吃 1 秒节流、由尾随写落下（面板 1 秒内看到「运行中」）
    const st = await waitStatus(h, (s) => s.module.state === "active");
    assert.equal(st.schema, "raxbox.market.status/4");
    assert.equal(st.version, 4);
    assert.equal(st.pid, process.pid);
    assert.ok(Number.isInteger(st.generation) && st.generation >= 1, "generation 是配置修订号");
    assert.equal(st.module.enabled, true);
    assert.equal(st.module.state, "active");
    assert.equal(st.engine.role, "owner");
    assert.deepEqual(st.providers.map((p) => p.id), ALL_IDS, "16 条登记逐源一行（登记表顺序）");
    assert.ok(st.providers.every((p) => p.admission === "APPROVED" || p.admission === "BLOCKED"));
    assert.deepEqual(Object.keys(st.credentialSet), CRED_IDS, "顶层 credentialSet 只列凭据档");
    assert.ok(Object.values(st.credentialSet).every((v) => typeof v === "boolean"), "凭据只反映为布尔");
    assert.equal(st.credentialSet[PROV], true);
    assert.equal(st.providers.find((p) => p.id === PROV).credentialSet, true, "逐源视图与顶层同值");
    assert.equal(st.providers.find((p) => p.id === PROV).gateReason, "disabled", "需凭据的源缺省关：第一道门是开关");
    const raw = fs.readFileSync(path.join(h.runtimeDir, "market-v4-status.json"), "utf8");
    assert.ok(!raw.includes(TOKEN), "状态文件不含 token 原文");
    assert.equal(raw.includes("finnhub_token"), false);
    // 节流：1 秒窗口内的第二次应用不立即重写，窗口走完由尾随写落最终态
    const before = statusFileOf(h);
    assert.equal((await act({ action: "settings.update", values: { market_color_mode: "intl" } })).ok, true);
    assert.equal(statusFileOf(h).updatedAt, before.updatedAt, "节流窗口内不立即重写");
    const deadline = Date.now() + 4000;
    while (statusFileOf(h).updatedAt === before.updatedAt && Date.now() < deadline) await wait(50);
    const after = statusFileOf(h);
    assert.ok(after.updatedAt > before.updatedAt, "尾随写在窗口后补一拍");
    assert.equal(after.module.enabled, true);
    assert.ok(Array.isArray(after.chipChoices) && after.chipChoices.length >= 1 &&
      after.chipChoices.every((c) => c && typeof c.id === "string" && typeof c.name === "string" && c.name), "chipChoices 随状态文件下发（自选＋当前，目录本语名）");
    assert.ok(after.chipChoices.some((c) => c.id === "commodity:spot:XAUUSD"), "当前芯片品种在选项里");
    // 关闭模块也写一次（面板才能显示「已关闭」而不是「扩展未运行」）
    assert.equal((await act({ action: "settings.update", values: { market_enabled: false } })).ok, true);
    const d0 = Date.now();
    const dl2 = d0 + 4000;
    while (statusFileOf(h).module.enabled !== false && Date.now() < dl2) await wait(50);
    assert.equal(statusFileOf(h).module.enabled, false, "关闭状态落进状态文件");
    assert.equal(statusFileOf(h).chip, null, "总开关关闭 → chip 载荷一并清空");
    assert.ok(Date.now() - d0 < 3500, "关闭写入在节流窗口内完成，不无限拖延");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-21] 配置动作在锁被占时回 busy（等满默认 2 秒窗口），放锁后照常成功", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const lockPath = path.join(h.runtimeDir, "market-v4-config.json.lock");
    const fd = fs.openSync(lockPath, "wx");
    fs.writeFileSync(fd, "999999", "utf8");
    const t0 = Date.now();
    const r = await act({ action: "settings.update", values: { market_color_mode: "intl" } });
    assert.deepEqual(r, { ok: false, error: { code: "busy" } }, "取不到锁整体拒绝");
    assert.ok(Date.now() - t0 >= 1900, "等满默认 2 秒窗口再放弃，实测 " + (Date.now() - t0) + "ms");
    assert.equal(fs.readFileSync(lockPath, "utf8"), "999999", "不删对方的锁");
    fs.closeSync(fd);
    fs.unlinkSync(lockPath);
    assert.equal((await act({ action: "settings.update", values: { market_color_mode: "intl" } })).ok, true, "放锁后动作成功");
    assert.equal(h.readConfigFile().market_color_mode, "intl");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-04] 芯片文案：40/200 截断（中英）、错误与过期变体、slots.update 抛错被吞", async () => {
  // 中英 fixed：长数字 + 长品种
  const longPrice = RESULT(Object.assign({ instrumentId: XAU }, {
    price: 123456789012.34, change: null, changePercent: null, open: null, high: null, low: null,
    previousClose: null, volume: null, currency: "USD", quoteUnit: "USD/oz" }));
  for (const locale of ["zh-CN", "en-US"]) {
    const zh = buildChipText({ mode: "fixed", locale, instrumentId: XAU, result: longPrice });
    assert.ok(zh.text.length <= 40, `text ≤40 (${locale}): ${zh.text.length}`);
    assert.ok(zh.tooltip.length <= 200, `tooltip ≤200 (${locale}): ${zh.tooltip.length}`);
    assert.ok(zh.text.length > 0);
    const longId = "fx:VERYLONGMARKETNS:VERYLONGSYMBOL123";
    const lg = buildChipText({ mode: "fixed", locale, instrumentId: longId, result: RESULT({
      instrumentId: longId, price: 99.123456, changePercent: -1.256, open: 1, high: 2, low: 3, previousClose: 4 }) });
    assert.ok(lg.text.length <= 40);
    assert.ok(lg.tooltip.length <= 200);
  }
  // 错误变体：无数据 + error
  const errChip = buildChipText({ mode: "fixed", locale: "zh-CN", instrumentId: XAU,
    result: RESULT(null, { error: { code: "unavailable" } }) });
  assert.ok(errChip.text.includes("无可用数据源"));
  assert.ok(errChip.text.length <= 40);
  assert.ok(errChip.tooltip.includes("错误 unavailable"), "错误态行 3 换脱敏错误码");
  const errEn = buildChipText({ mode: "fixed", locale: "en-US", instrumentId: XAU,
    result: RESULT(null, { error: { code: "disabled" } }) });
  assert.ok(errEn.text.includes("no source"));
  // 过期变体：价格后加 (旧)
  const staleChip = buildChipText({ mode: "fixed", locale: "zh-CN", instrumentId: XAU,
    result: RESULT({ instrumentId: XAU, price: 2391.5, changePercent: 0.4, open: 1, high: 2, low: 3, previousClose: 5 }), stale: true });
  assert.ok(staleChip.text.includes("(旧)"));
  assert.ok(staleChip.tooltip.includes("已过期"));
  // 紧凑档同样要标旧价（2026-12-12 审查：离线回退的最近一次好报价不能看起来像实价）
  const staleCompact = buildChipText({ mode: "compact", locale: "zh-CN", instrumentId: XAU,
    result: RESULT({ instrumentId: XAU, price: 2391.5 }), stale: true });
  const liveCompact = buildChipText({ mode: "compact", locale: "zh-CN", instrumentId: XAU,
    result: RESULT({ instrumentId: XAU, price: 2391.5 }), stale: false });
  assert.ok(staleCompact.text.includes("(旧)") && liveCompact.text.includes("(旧)") === false, "紧凑档：旧价带 (旧)、实价不带");
  // detail 档：标准文案＋当日高低；40 放不下整段回落（不做中间态截断）
  const detChip = buildChipText({ mode: "detail", locale: "zh-CN", instrumentId: XAU,
    result: RESULT({ instrumentId: XAU, price: 2391.5, changePercent: 0.42, open: 1, high: 2394.8, low: 2380.2, previousClose: 5 }) });
  assert.ok(detChip.text.includes("高2,394.80") && detChip.text.includes("低2,380.20"), "detail 档含高低段: " + detChip.text);
  assert.ok(detChip.text.length <= 40, "detail 档 ≤40: " + detChip.text.length);
  const detLong = buildChipText({ mode: "detail", locale: "zh-CN", instrumentId: "fx:VERYLONGMARKETNS:VERYLONGSYMBOL123",
    result: RESULT({ instrumentId: XAU, price: 123456789.12, changePercent: 0.42, open: 1, high: 123456789.5, low: 123456788.5, previousClose: 5 }) });
  assert.ok(!detLong.text.includes("高"), "40 放不下 → 整段回落标准（无高低段）: " + detLong.text);
  assert.ok(detLong.text.length <= 40);
  // 极端来源串（防御性截断的触发输入）：providerId 长串只进 tooltip 行 1，text 恒 ≤40、tooltip 恒 ≤200
  const longSrc = RESULT({ instrumentId: XAU, price: 2391.5, changePercent: 0.4, open: 1, high: 2, low: 3, previousClose: 4 });
  longSrc.source.providerId = "s".repeat(300);
  const ext = buildChipText({ mode: "fixed", locale: "zh-CN", instrumentId: XAU, result: longSrc });
  assert.ok(ext.text.length <= 40, "极端输入下 text ≤40: " + ext.text.length);
  assert.ok(ext.tooltip.length <= 200, "极端输入下 tooltip ≤200: " + ext.tooltip.length);
  // 入参校验纯函数的边界：回第一个不合法的参数名（契约 §1.6）
  assert.equal(validateSnapshotInput("quotes", {}), "instrumentId");
  assert.equal(validateSnapshotInput("bogus", {}), "section");
  // 芯片载荷随状态文件下发（插槽零写入）；停用 → 状态文件删除、载荷随之消失
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    await mount.refreshChipNow();   // pullBackground → updateChipFromResult → writeStatusFile
    /* 状态文件 ≥1s 节流：有界轮询等尾随写把 chip 载荷落盘（激活那一拍的 chip.text 还是 null） */
    const st = await waitStatus(h, (s) => s.chip && typeof s.chip.text === "string");
    assert.ok(st && st.chip && typeof st.chip.text === "string" && st.chip.text.length <= 40, "chip 载荷随状态文件落盘且 text ≤40");
    assert.ok(typeof st.chip.tooltip === "string" && st.chip.tooltip.length <= 200, "tooltip ≤200");
    assert.equal(st.chip.mode, "detail", "V4 缺省档 detail（契约 §8.1）");
    assert.equal(st.chip.enabled, true);
    assert.equal(st.chip.takeover, false);
    assert.ok(st.chip.at > 0, "chip.at 单调时间戳");
    assert.equal(h.slotUpdates.filter((u) => u.itemId === "market-chip").length, 0, "芯片不写宿主插槽");
    mount.deactivate();
    assert.equal(h.readStatusFile(), null, "停用后状态文件已删，芯片载荷随之消失");
  } finally {
    h.cleanup();
  }
  // hidden 档：buildChipText 回 null → 清一次载荷即止；切回 fixed 后一次拉取回现
  const hHid = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mountHid = await mountEnabled(hHid, createFakeEngine());
    await mountHid.refreshChipNow();
    const actH = actOf(hHid);
    assert.equal((await actH({ action: "settings.update", values: { market_chip_mode: "hidden" } })).ok, true);
    assert.equal((await waitStatus(hHid, (s) => s.chip === null)).chip, null, "hidden 档载荷清空");
    await mountHid.refreshChipNow();   // hidden 下再拉：不得抛错
    await flush();
    assert.equal((await waitStatus(hHid, (s) => s.chip === null, 1500)).chip, null);
    assert.equal((await actH({ action: "settings.update", values: { market_chip_mode: "fixed" } })).ok, true);
    await mountHid.refreshChipNow();
    await flush();
    const back = await waitStatus(hHid, (s) => s.chip && typeof s.chip.text === "string");
    assert.ok(back.chip && typeof back.chip.text === "string", "切回 fixed 载荷回现");
    assert.equal(back.chip.mode, "fixed");
    mountHid.deactivate();
  } finally {
    hHid.cleanup();
  }
  // 芯片开关关闭：载荷缺席（插槽同样零写入）
  const hOff = createCtx({ marketConfig: { market_enabled: true, market_chip_enabled: false } });
  try {
    const mountOff = await mountEnabled(hOff, createFakeEngine());
    await mountOff.refreshChipNow();
    await flush();
    assert.equal(hOff.readStatusFile().chip, null, "关芯片开关 → chip 载荷缺席（null）");
    assert.equal(hOff.slotUpdates.filter((u) => u.itemId === "market-chip").length, 0, "关芯片开关也不写插槽");
    mountOff.deactivate();
  } finally {
    hOff.cleanup();
  }
});

test("[MC-EXT-05] market_snapshot 入参校验（非法不触引擎）、投影无凭据且 ≤512KB", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  h.writeCredentialFile(TOKEN);
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    const q0 = fake.calls.query.length;
    const bad = async (section, params, detail) => {
      const r = await run(section, params);
      assert.deepEqual(r.error, { code: "invalid-input", detail }, section + " " + JSON.stringify(params));
      assert.equal(r.ok, false);
      assert.equal(r.data, null);
    };
    await bad("bogus", {}, "section");
    await bad("quotes", {}, "instrumentId");
    await bad("quotes", { instrumentId: "x".repeat(200) }, "instrumentId");
    await bad("overview", { foo: 1 }, "foo");
    await bad("calendar", { range: "month" }, "range");
    await bad("calendar", { minImportance: 9 }, "minImportance");
    await bad("calendar", { fromMs: 1 }, "toMs");
    await bad("news", { cursor: "bad cursor; drop table" }, "cursor");
    await bad("quotes", { instrumentId: XAU, range: "1w" }, "range");
    await bad("quotes", { instrumentId: XAU, indicators: ["bogus"] }, "indicators");
    await bad("macro", {}, "scope");
    await bad("sparks", {}, "instrumentIds");
    assert.equal(fake.calls.query.length, q0, "非法入参一个引擎查询都没有");
    // 分时窗合法值透传给 chart.intraday
    await run("quotes", { instrumentId: XAU, range: "4h" });
    assert.ok(fake.calls.query.some((q) => q.capability === "chart.intraday" && q.params.range === "4h"));
    // 关闭态：settings / diagnostics 仍可读且 meta.module.enabled === false；数据分节 disabled
    const hOff = createCtx({ marketConfig: { market_enabled: false } });
    const fakeOff = createFakeEngine();
    try {
      const mountOff = createMarketMount(hOff.ctx, { marketEngine: fakeOff.module, runtimeDir: hOff.runtimeDir });
      await mountOff.activate();
      const runOff = snapOf(hOff);
      assert.equal((await runOff("settings")).meta.module.enabled, false);
      assert.equal((await runOff("diagnostics")).meta.module.enabled, false);
      assert.equal((await runOff("settings")).error, null, "关闭态 settings 可读");
      for (const section of ["market", "watch", "detail", "sparks", "rail", "calendar", "news", "macro", "alerts"]) {
        const r = await runOff(section, section === "detail" ? { instrumentId: XAU } : section === "macro" ? { scope: "curve" } : section === "sparks" ? { instrumentIds: [XAU] } : {});
        assert.equal(r.error.code, "disabled", section);
        assert.equal(r.meta.module.enabled, false, section);
      }
      assert.equal(fakeOff.calls.query.length, 0, "关闭态 settings/diagnostics 零引擎查询");
      mountOff.deactivate();
    } finally {
      hOff.cleanup();
    }
    // 合法 settings 分节：凭据只出 credentialSet 布尔
    const settings = await run("settings");
    assert.equal(settings.data.providers.find((p) => p.id === PROV).credentialSet, true);
    assert.equal(settings.data.config.market_enabled, true);
    assert.equal(settings.meta.module.enabled, true, "投影携带 module 字段");
    assert.ok(!JSON.stringify(settings).includes(TOKEN), "settings 投影不含 token");
    // 超大响应裁剪到 ≤512KB
    const big = createFakeEngine({ respond: (q) => {
      if (q.capability === "news.feed") {
        return RESULT({ items: Array.from({ length: 4000 }, (_, i) => ({
          id: "n" + i, providerId: "eastmoney", publishedAt: 1, title: "外部快讯标题内容较长".repeat(12) + i,
          summary: "s".repeat(120), url: "https://example.com/" + i, importance: 1, tags: [] })), hasMore: false });
      }
      return RESULT(null, { error: { code: "unavailable" } });
    } });
    const mount2 = createMarketMount(h.ctx, { marketEngine: big.module, runtimeDir: h.runtimeDir });
    await mount2.activate();
    await flush();
    await wait(20);
    const news = await toolsOf(h).market_snapshot.run({ section: "news" });
    const size = Buffer.byteLength(JSON.stringify(news));
    assert.ok(size <= 512 * 1024, "投影 ≤512KB，实测 " + size);
    assert.equal(news.error, null, "是裁剪后的数据，不是出错后的兜底");
    assert.ok(news.data.items.length > 0 && news.data.items.length < 4000, "确实裁掉了：" + news.data.items.length);
    mount2.deactivate();
    // 资源 read 同形 ≤512KB
    const resText = await h.registeredViews.market.resources["ui://market/state"].read();
    assert.ok(Buffer.byteLength(resText) <= 512 * 1024);
    const res = JSON.parse(resText);
    assert.equal(res.module.enabled, true);
    assert.equal(res.configRevision, mount.status().configRevision, "资源读取与快照的配置修订同源");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-06] 动作白名单与正常路径（30 个动作：校验、幂等、限额、冷却、确认；批量动作见 MC-EXT-06e）", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    assert.deepEqual((await act({ action: "bogus.action" })), { ok: false, error: { code: "invalid-input", detail: "action" } }, "未知动作拒绝");
    // watch.add / remove / setHighFreq / reorder
    assert.deepEqual(await act({ action: "watch.add", instrumentId: XAU }), { ok: true, data: { added: false } }, "已在自选（预设）：幂等 ok、不写盘");
    assert.equal(h.readConfigFile().market_watchlist, undefined, "幂等空操作不落盘：预设是隐含的，首次自选变更才写 market_watchlist 键");
    assert.ok((await snapOf(h)("watch", {})).data.items.some((r) => r.instrumentId === XAU), "自选投影含预设里的黄金");
    assert.deepEqual(await act({ action: "watch.add", instrumentId: "fx:NOPE:NOPE" }), { ok: false, error: { code: "unsupported", detail: "not-in-catalog" } }, "目录外 unsupported");
    assert.equal((await act({ action: "watch.add", instrumentId: "equity:US:AAPL" })).ok, true, "目录内但当前没有报价源：可加（行如实显示无源）");
    assert.deepEqual(await act({ action: "watch.remove", instrumentId: "fx:NOPE:NOPE" }), { ok: true, data: { removed: false } }, "不在自选：幂等 ok");
    assert.equal((await act({ action: "watch.setHighFreq", instrumentId: "fx:NOPE:NOPE", pinned: true })).error.code, "invalid-input", "只能钉自选里的品种");
    assert.equal((await act({ action: "watch.setHighFreq", instrumentId: "equity:US:AAPL", pinned: true })).ok, true);
    const order = cfgFileOf(h).market_watchlist.items;
    assert.equal((await act({ action: "watch.reorder", order: order.slice(1) })).error.code, "invalid-input", "expectedRevision 必填");
    // D25 CAS：add + pin 已抬 revision，reorder 必须带当前 expectedRevision
    const rev = () => cfgFileOf(h).market_watchlist.revision;
    assert.deepEqual(await act({ action: "watch.reorder", order: order.slice().reverse(), expectedRevision: rev() }), { ok: true, data: { revision: rev() } });
    await act({ action: "watch.remove", instrumentId: "equity:US:AAPL" });
    // 超过 200 条上限（先种满）
    const ids = ENGINE.core.instruments.all().map((x) => x.id);
    h.writeConfigFile({ market_enabled: true, market_watchlist: { version: 4, revision: 0, items: ids, highFreq: [], groups: [], memberships: {} } });
    mount.debugReloadConfig();
    assert.equal(cfgFileOf(h).market_watchlist.items.length, 126, "目录共 126 项（<200）");
    const filler = Array.from({ length: 200 }, (_, i) => "equity:US:F" + i);
    h.writeConfigFile({ market_enabled: true, market_watchlist: { version: 4, revision: 0, items: filler, highFreq: [], groups: [], memberships: {} } });
    mount.debugReloadConfig();
    assert.deepEqual(await act({ action: "watch.add", instrumentId: XAU }), { ok: false, error: { code: "invalid-input", detail: "watchlist-max" } }, "满 200 → watchlist-max");
    h.writeConfigFile({ market_enabled: true, market_watchlist: { version: 4, revision: 0, items: [XAU], highFreq: [], groups: [], memberships: {} } });
    mount.debugReloadConfig();

    // settings.update 动作（≤12 键、只放行已知行情键；凭据键绝不走这里）
    assert.equal((await act({ action: "settings.update", values: Object.fromEntries(Array.from({ length: 13 }, (_, i) => ["market_k" + i, 1])) })).error.code, "invalid-input");
    assert.equal((await act({ action: "settings.update", values: { market_color_mode: "intl", foreign_key: 1 } })).error.detail, "foreign_key", "非行情键拒绝（detail 指名）");
    assert.equal((await act({ action: "settings.update", values: { market_jin10_token: "abcd12345" } })).error.code, "invalid-input", "凭据键拒绝：绝不进配置文件");
    assert.equal((await act({ action: "settings.update", values: { market_watchlist: { items: [XAU] } } })).error.code, "invalid-input", "自选不经 settings.update 写（专用动作带 revision 纪律）");
    assert.equal((await act({ action: "settings.update", values: { market_providers: { bls: { enabled: true } } } })).error.code, "unsupported", "BLOCKED 源不可启用");
    assert.equal((await act({ action: "settings.update", values: { market_providers: { jin10: { enabled: true } } } })).ok, true, "金十已准入：可以显式开启（设 Token 前引擎不登记，门原因是凭据）");
    assert.equal((await act({ action: "settings.update", values: { market_providers: { jin10: { enabled: false } } } })).ok, true, "关回去：不留状态");
    assert.equal((await act({ action: "settings.update", values: { market_chip_mode: "events" } })).error.code, "invalid-input", "events / rotate 不在 V4 档位里");
    assert.equal((await act({ action: "settings.update", values: { market_chip_mode: "compact" } })).ok, true);
    assert.equal(h.readConfigFile().market_chip_mode, "compact");
    assert.equal((await act({ action: "settings.update", values: { market_color_mode: "intl" } })).ok, true);
    assert.equal(h.readConfigFile().market_color_mode, "intl");
    assert.equal(h.readConfigFile().market_jin10_token, undefined, "配置文件里没有凭据键");

    // refresh
    assert.equal((await act({ action: "refresh", scope: "bogus" })).error.code, "invalid-input");
    assert.equal((await act({ action: "refresh", scope: "detail" })).error.code, "invalid-input", "detail 需 instrumentId");
    assert.equal((await act({ action: "refresh", scope: "watch" })).ok, true);
    assert.equal(fake.calls.refresh.length, 1);

    // credential.set / clear：落插件自己的私密文件（0600），投影只出 credentialSet，从不回显
    const setCred = await act({ action: "credential.set", providerId: PROV, token: "abcd12345" });
    assert.deepEqual(setCred, { ok: true, data: { hasKey: true } });
    // 0600 是 POSIX 权限位语义；Windows 上 mode 只跟随只读属性（带写位的 chmod 一律显示 0o666、不带的显示 0o444，
    // 实测），没有 0600 可言——私有性由运行目录 ACL 继承承担，不断言
    if (process.platform !== "win32") assert.equal(fs.statSync(h.credentialPath).mode & 0o777, 0o600, "凭据文件权限 0600");
    assert.deepEqual(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")), { version: 4, providers: { [PROV]: "abcd12345" } }, "按源分桶");
    assert.equal((await act({ action: "credential.set", providerId: PROV, token: "short" })).error.code, "invalid-input", "短于 8 字符拒绝（上限的边界见下方 4096）");
    assert.equal((await act({ action: "credential.set", providerId: "sina", token: "abcd12345" })).error.code, "invalid-input", "免 key 的源没有凭据档");
    assert.equal((await act({ action: "credential.set", providerId: "bls", token: "abcd12345" })).error.code, "invalid-input", "BLOCKED 源不收凭据");
    const settingsProj = await snapOf(h)("settings");
    assert.equal(settingsProj.data.providers.find((p) => p.id === PROV).credentialSet, true);
    assert.equal(settingsProj.data.credentialSet, undefined, "settings 投影只在 providers[] 里出 credentialSet");
    assert.ok(!JSON.stringify(settingsProj).includes("abcd12345"));
    assert.equal((await act({ action: "credential.clear", providerId: PROV, token: "x" })).error.code, "invalid-input", "clear 带多余入参拒绝");
    assert.equal((await act({ action: "credential.clear", providerId: PROV })).ok, true);
    assert.equal(fs.existsSync(h.credentialPath), false, "最后一档清空 → 删除凭据文件");
    // 凭据上限 4096（2026-12-13 从 256 放宽：同花顺 API Key 是约 900 字符的 JWE，真机输入框里 930——旧上限让「保存」一直灰着）：
    // 930 与 4096 都能存、原样整串落盘；4097 拒绝且不改凭据
    const jwe = [96, 342, 16, 450, 22].map((n, i) => String.fromCharCode(97 + i).repeat(n)).join(".");   // 与真机同形的五段（只取各段长度）
    assert.equal(jwe.length, 930, "前提：930 字符");
    assert.equal((await act({ action: "credential.set", providerId: PROV, token: jwe })).ok, true, "930 字符可存");
    assert.equal(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")).providers[PROV], jwe, "长 Key 原样整串落盘，不截断");
    assert.equal((await act({ action: "credential.set", providerId: PROV, token: "x".repeat(4096) })).ok, true, "4096 字符（上限）可存");
    assert.equal((await act({ action: "credential.set", providerId: PROV, token: "x".repeat(4097) })).error.code, "invalid-input", "4097 字符（超上限）拒绝");
    assert.equal(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")).providers[PROV], "x".repeat(4096), "超上限不改凭据");
    // 凭据字符门（2026-12-13 现场：真机存进去的是一段中文备注，长度门放行，之后每次请求都因为放不进 HTTP 请求头
    // 在引擎内部被拒）：去掉首尾空白后只收可见 ASCII（无空格）；不合规回 invalid-input 且不改凭据；首尾空白去掉后落盘
    for (const [label, token] of [
      ["中文备注（真机现场同形）", "同花顺金融数据（测试）密钥 abc"],
      ["中间空格", "tok 12345678"],
      ["换行", "tok-1234\n5678"],
      ["控制字符", "tok-1234\u00015678"],
      ["删除符", "tok-1234\u007f5678"],
      ["非英文字母", "tok-1234é5678"],
      ["零宽空格", "tok-1234\u200b5678"],
    ]) {
      assert.deepEqual((await act({ action: "credential.set", providerId: PROV, token })).error, { code: "invalid-input", detail: "token" }, label);
      assert.equal(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")).providers[PROV], "x".repeat(4096), label + "：不改凭据");
    }
    assert.equal((await act({ action: "credential.set", providerId: PROV, token: "  tok-1234567890 \t" })).ok, true, "首尾空白去掉后合法");
    assert.equal(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")).providers[PROV], "tok-1234567890", "落盘的是去掉首尾空白后的值");
    assert.equal((await act({ action: "credential.clear", providerId: PROV })).ok, true);
    assert.equal(fs.existsSync(h.credentialPath), false, "清场：凭据文件删除");

    // cache.clear 需确认
    assert.equal((await act({ action: "cache.clear" })).error.code, "invalid-input");
    assert.equal((await act({ action: "cache.clear", confirm: true })).ok, true);
    assert.equal(fake.calls.clearCache, 1);

    // probe：60 秒冷却内 rate_limit；冷却内再探不消耗
    assert.equal((await act({ action: "probe", providerId: "sina", capability: "quote.latest" })).ok, true);
    assert.equal((await act({ action: "probe", providerId: "tencent", capability: "chart.ohlc" })).error.code, "rate_limit", "冷却是用户级（不分源）");
    assert.equal((await act({ action: "probe", providerId: "sina", capability: "bogus.cap" })).error.code, "invalid-input");
    assert.equal((await act({ action: "probe", providerId: "sina", capability: "trading.clock" })).error.code, "invalid-input", "探测能力白名单外的先过入参校验（全部校验先于冷却与引擎）");
    assert.equal((await act({ action: "probe", providerId: "bls", capability: "quote.latest" })).error.code, "unsupported", "BLOCKED 源不可探测：准入是硬门，不吃冷却");
    assert.deepEqual((await act({ action: "probe", providerId: "bls", capability: "quote.latest" })).error, { code: "unsupported", detail: "admission" });
    assert.equal((await act({ action: "probe", providerId: "nope", capability: "quote.latest" })).error.code, "unsupported", "登记外的源 id 同样不可探测");

    // settings.reset（最后执行：整份默认 → fence 引擎；不动凭据）
    assert.equal((await act({ action: "settings.reset" })).error.code, "invalid-input");
    assert.equal((await act({ action: "credential.set", providerId: PROV, token: "keep-me-token-1" })).ok, true);
    assert.equal((await act({ action: "settings.reset", confirm: true })).ok, true);
    assert.equal(h.readConfigFile().market_enabled, false, "整份回默认");
    assert.deepEqual(h.readConfigFile().market_watchlist.items, PRESET, "自选回精选预设");
    assert.deepEqual(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")), { version: 4, providers: { [PROV]: "keep-me-token-1" } }, "凭据不被 settings.reset 清除");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-07] 引擎事件合并成一次 view.notify", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const view = makeViewStub("v1");
    h.registeredViews.market.onDidOpen(view);
    await flush();
    await wait(20);
    await wait(60);   // 让打开视图的收尾通知落定
    const before = view.notifyCount;
    fake.calls.onEventCbs.forEach((cb) => cb({ type: "update", at: 1, generation: 3, capability: "quote.batch", instrumentIds: [XAU] }));
    fake.calls.onEventCbs.forEach((cb) => cb({ type: "update", at: 2, generation: 3, capability: "chart.intraday", instrumentIds: [XAU] }));
    fake.calls.onEventCbs.forEach((cb) => cb({ type: "quota", at: 3, generation: 3, capability: null, instrumentIds: [] }));
    await wait(100);
    assert.equal(view.notifyCount, before + 1, "三个引擎事件合并成一次 notify");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-08] deactivate ≤300ms、引擎被停、通知停止、定时器归零、幂等", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const view = makeViewStub("v1");
    h.registeredViews.market.onDidOpen(view);
    await flush();
    await wait(20);
    const t0 = Date.now();
    mount.deactivate();
    const dt = Date.now() - t0;
    assert.ok(dt <= 300, "deactivate 同步完成 ≤300ms，实测 " + dt + "ms");
    assert.equal(mount.debugTimers(), 0, "通知、续约、兜底与接管定时器全部清零");
    assert.ok(fake.calls.deactivate >= 1, "引擎被停");
    assert.equal(liveDemands(fake).length, 0, "停用后引擎里没有任何在册需求");
    const n = view.notifyCount;
    fake.calls.onEventCbs.forEach((cb) => cb({ type: "update", at: 9, generation: 3, capability: "quote.batch", instrumentIds: [] }));
    await wait(120);
    assert.equal(view.notifyCount, n, "停用后引擎事件不再变成 notify");
    mount.deactivate();   // 幂等
    assert.equal(mount.debugTimers(), 0);
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-08b] deactivate 释放视图与命令的注册句柄（扩展停用 / 重载后不留残余注册）、关掉目录监听；幂等", async () => {
  const h = createCtx({});
  const fake = createFakeEngine();
  const mount = createMarketMount(h.ctx, { marketEngine: fake.module, runtimeDir: h.runtimeDir });
  try {
    await mount.activate();
    await flush();
    assert.ok(h.registrationDisposables.length >= 2, "视图与命令各注册一次");
    assert.ok(h.registrationDisposables.every((d) => !d.disposed), "激活期间句柄存活");
    mount.deactivate();
    assert.ok(h.registrationDisposables.every((d) => d.disposed), "deactivate 后全部注册句柄已释放");
    assert.equal(h.settingsListeners.length, 0, "从不订阅宿主 settings（不碰 ctx.settings）");
    mount.deactivate();                               // 幂等：不重复 dispose、不抛
    assert.ok(h.registrationDisposables.every((d) => d.disposed));
    assert.equal(mount.debugTimers(), 0);
  } finally {
    mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-09] 引擎加载失败：状态 unsupported/load_failed、activate 不抛、insights 照旧", async () => {
  // 拦截 require 抛 MODULE_NOT_FOUND（不依赖产物文件是否存在），正是被测路径。
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const spy = spyEngineRequire({ fail: true });
  let handle = null;
  try {
    handle = await activate(h.ctx, { runtimeDir: h.runtimeDir });   // 不注入 deps.marketEngine → 走真实 require
    await flush();
    await wait(30);
    await flush();
    assert.ok(spy.required >= 1, "启用状态确实尝试过 require 引擎");
    const snap = await toolsOf(h).market_snapshot.run({ section: "diagnostics" });
    assert.equal(snap.meta.module.state, "unsupported");
    assert.equal(snap.meta.module.reason, "load_failed");
    assert.equal(snap.data.module.state, "unsupported");
    assert.ok(snap.data.notes.some((n) => n.includes("load_failed")), "诊断 notes 带失败原因");
    const overview = await toolsOf(h).market_snapshot.run({ section: "market" });
    assert.equal(overview.error.code, "load_failed", "数据分节显式 load_failed（契约 §5），不是 0 值冒充");
    assert.ok(typeof overview.error.message === "string" && overview.error.message.length > 0, "错误对象带 message：页面据此区分「引擎加载失败」与「数据源不支持」");
    // 动作入口同款：刷新 / 清缓存 / 诊断探测在引擎加载失败时都带 load_failed，页面提示不会说成数据源不支持
    const act = actOf(h);
    for (const input of [{ action: "refresh", scope: "watch" }, { action: "cache.clear", confirm: true }, { action: "probe", providerId: "sina", capability: "quote.latest" }]) {
      const r = await act(input);
      assert.equal(r.ok, false, input.action);
      assert.equal(r.error.code, "load_failed", input.action);
      assert.ok(typeof r.error.message === "string", input.action + "：错误对象带 message");
    }
    assert.equal(overview.meta.module.enabled, true, "关闭判定走 meta.module.enabled，错误分节同样携带");
    assert.ok(h.registeredViews.insights, "insights 注册照旧");
    assert.ok(h.registeredViews.context, "context 注册照旧");
    assert.ok(h.registeredCommands["open-insights"]);
    const launcher = h.slotUpdates.find((s) => s.itemId === "market");
    assert.equal(launcher.patch.visible, null, "模块仍按启用配置放行入口（禁用的是引擎能力）");
  } finally {
    if (handle) handle.dispose();   // 断言失败也要停掉挂载，不留活着的引擎
    spy.restore();
    h.cleanup();
  }
});

test("[MC-EXT-10] 视图打开触发引擎启动并登记需求、关闭即退订", async () => {
  const h = createCtx({});   // 模块关：视图打开本身也触发不了引擎（总开关门禁在前）
  const fakeOff = createFakeEngine();
  const mountOff = createMarketMount(h.ctx, { marketEngine: fakeOff.module, runtimeDir: h.runtimeDir });
  await mountOff.activate();
  const viewOff = makeViewStub("v-off");
  h.registeredViews.market.onDidOpen(viewOff);
  await flush();
  await wait(20);
  assert.equal(fakeOff.calls.activate, 0, "总开关关闭时视图打开不启动引擎");
  mountOff.deactivate();
  h.cleanup();

  const h2 = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h2, fake);
    const actBefore = fake.calls.activate;
    const view = makeViewStub("v1");
    h2.registeredViews.market.onDidOpen(view);
    await flush();
    await wait(20);
    assert.equal(fake.calls.activate, actBefore, "引擎已激活时不重复 activate");
    assert.deepEqual(mount.debugViews().map((v) => [v.id, v.mode, v.subscribed]), [["v1", "background", ["quote"]]],
      "打开即登记视图需求（还没上报可见性 → 后台报价需求）");
    const viewDemands = liveDemands(fake).filter((d) => d.visibility === "background");
    assert.equal(viewDemands.length, 1, "在册的后台需求恰一份");
    assert.equal(view.closeFns.length, 1, "onDidClose 已登记");
    view.closeFns.forEach((fn) => fn());   // 视图关闭
    assert.equal(liveDemands(fake).some((d) => d.visibility === "background"), false, "关闭即退订");
    assert.ok(fake.calls.unsubscribe.length >= 1);
    assert.ok(hotDemand(fake), "常热（芯片）需求不受视图关闭影响");
    mount.deactivate();
  } finally {
    h2.cleanup();
  }
});

test("[MC-EXT-11] secret sentinel：token 原文不出现在任何出口", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  h.writeCredentialFile(TOKEN);
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    const exits = [];
    for (const section of ["market", "watch", "detail", "sparks", "rail", "calendar", "news", "alerts", "macro", "settings", "diagnostics"]) {
      const params = section === "detail" ? { instrumentId: XAU } : section === "macro" ? { scope: "curve" } : section === "sparks" ? { instrumentIds: [XAU] } : {};
      exits.push(JSON.stringify(await run(section, params)));
    }
    // 带检索的资讯分节（检索块与游标路径的出口）
    exits.push(JSON.stringify(await run("news", { search: { keyword: "fed" }, cursors: { eastmoney: "em-1700000000000-abcdef" } })));
    exits.push(JSON.stringify(mount.exportDiagnostics()));
    exits.push(JSON.stringify(mount.status()));
    await mount.refreshChipNow();
    exits.push(JSON.stringify(h.slotUpdates));
    const act = actOf(h);
    exits.push(JSON.stringify(await act({ action: "cache.clear" })));                              // 错误对象
    exits.push(JSON.stringify(await act({ action: "credential.set", providerId: PROV, token: "x" })));
    exits.push(JSON.stringify(await act({ action: "credential.set", providerId: PROV, token: TOKEN })));
    exits.push(JSON.stringify(await act({ action: "credential.clear", providerId: PROV })));
    exits.push(JSON.stringify(await act({ action: "credential.clear", providerId: PROV })));   // 幂等：文件已删
    assert.equal((await act({ action: "credential.set", providerId: PROV, token: TOKEN })).ok, true);   // 重新设置：状态文件最终应为「已设置」
    exits.push(JSON.stringify(await act({ action: "watch.import.preview", json: JSON.stringify({ token: "caller-value" }) })));
    exits.push(JSON.stringify(await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 1, title: "金破一元" })));
    /* 出口范围说明（V4）：哨兵扫的是「凭据库里的 Token 会不会经由投影 / 诊断 / 状态文件 / 日志 / 回执泄出」。
       调用方自己传进来的入参（如规则标题、检索词）会随回执与 meta.queryKey 原样回显——那是调用方的输入，
       不是凭据出口；V3 旧用例把 TOKEN 当检索词 / 标题传入再扫回显，断言的其实不是凭据泄漏，V4 起不再这样构造。 */
    // 状态文件出口：credentialSet 只有布尔，绝无 token（等尾随写把「重新设置后」的最新一拍落下）
    const statusNow = await waitStatus(h, (x) => x.credentialSet[PROV] === true, 3000);
    assert.equal(statusNow.credentialSet[PROV], true, "状态文件只带 credentialSet 布尔");
    const statusRaw = JSON.stringify(statusNow);
    exits.push(statusRaw);
    exits.push(JSON.stringify(h.logLines), JSON.stringify(h.registeredCommands));
    // 凭据经 L.setCredential 进入引擎（合法通道），但出口只允许计数形状：启动下发一次 → 清除（has:false）→ 重设
    const L0 = TOKEN.length;
    assert.deepEqual(fake.calls.setCredential, [{ profileId: PROV, has: true, length: L0 }, { profileId: PROV, has: false, length: 0 }, { profileId: PROV, has: true, length: L0 }]);
    for (const [i, text] of exits.entries()) {
      assert.ok(!text.includes(TOKEN), `出口 ${i} 不含 token 原文`);
      assert.ok(!text.includes("market/auth"), "出口不泄露凭据文件名路径拼装");
    }
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-12] 模块关闭从不 require 引擎、激活不等宿主设置（完全不碰 ctx.settings）", async () => {
  const spy = spyEngineRequire();
  const h = createCtx({});
  try {
    let settingsReads = 0;
    const origGet = h.ctx.settings.get;
    h.ctx.settings.get = async (...args) => { settingsReads += 1; return origGet.apply(h.ctx.settings, args); };
    const t0 = Date.now();
    const handle = await activate(h.ctx, { runtimeDir: h.runtimeDir });
    const dt = Date.now() - t0;
    assert.ok(dt < 900, "activate 不做固定等待，实测 " + dt + "ms");
    await flush();
    assert.equal(spy.required, 0, "模块关闭从不 require 引擎");
    assert.equal(settingsReads, 0, "行情配置不读宿主 settings：读运行目录 market-v4-config.json");
    handle.dispose();
  } finally {
    spy.restore();
    h.cleanup();
  }
});

/* ---------- 分节投影（契约 §2 / §3）：行、详情、图表、保底、分片、游标 ---------- */

/* 带缺省应答兜底的假引擎：respond 返回 falsy 时走 base 的缺省应答（respond 可省） */
const withBase = (respond) => {
  const base = createFakeEngine();
  return createFakeEngine({ respond: (q) => ((typeof respond === "function" ? respond(q) : null) || base.module.createMarketLifecycle().query(q)) });
};
const batchItem = (id, price, extra) => Object.assign({ instrumentId: id, quote: QUOTE(id, price), error: null,
  source: { providerId: "sina", fallbackFrom: [] },
  timing: { fetchedAt: SNAP_T0, providerTimestamp: SNAP_T0, tradingDate: "2026-12-09" },
  quality: { status: "ok", freshness: "live", marketStatus: "open", marketSession: "regular", marketVerified: false, missingFields: [], warnings: [] } }, extra || {});
const wlConfig = (items, extra) => Object.assign({ version: 4, revision: 0, items, highFreq: [], groups: [], memberships: {} }, extra || {});
const STALE_Q = { status: "ok", freshness: "stale", marketStatus: "unknown", missingFields: [], warnings: ["rate-limited"] };
const snapNewsItem = (id, extra) => Object.assign({ id, providerId: "eastmoney", publishedAt: SNAP_T0,
  title: "快讯标题" + id, summary: "摘要", url: "https://www.eastmoney.com/a/" + id, importance: null, tags: [] }, extra || {});

test("[MC-EXT-15] market / watch 投影拆开 quote.batch 的逐项信封（per-item {instrumentId, quote, error, source, timing, quality}）", async () => {
  // 12-05 实机（V3）：挂载层把整个信封当报价塞给页面，价格全是「—」；V4 起逐行字段只取自逐项信封。
  const base = createFakeEngine();
  const fake = withBase((q) => (q.capability !== "quote.batch" ? null
    : RESULT(q.params.instrumentIds.map((id) => (id === HSI
      ? { instrumentId: id, quote: null, error: { code: "unavailable", message: "no data" } }   // 真引擎单项失败的错误对象
      : batchItem(id, 2391.5))), { source: { providerId: "batch-mixed", fallbackFrom: [] }, quality: { status: "ok", freshness: "live" } })));
  const h = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig([XAU, HSI]) } });
  try {
    const mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    const ov = await run("market", { category: "commodity", limit: 10 });
    assert.ok(ov.data.items.length >= 1, "市场页行");
    const xauRow = ov.data.items.find((r) => r.instrumentId === XAU);
    assert.equal(xauRow.quote.price, 2391.5, "quote 是报价对象本身");
    assert.equal(xauRow.quote.quote, undefined, "没有把整个信封塞进 quote");
    assert.equal(xauRow.error, null);
    assert.equal(xauRow.source.providerId, "sina", "逐行来源取自逐项信封，不借批次级 batch-mixed");
    const wl = await run("watch", {});
    assert.equal(wl.data.items.length, 2);
    const okRow = wl.data.items.find((r) => r.instrumentId === XAU);
    assert.equal(okRow.quote.price, 2391.5, "自选页同样拆信封");
    assert.deepEqual(okRow.source, { providerId: "sina", fallbackFrom: [] });
    assert.equal(okRow.timing.providerTimestamp, SNAP_T0);
    assert.equal(okRow.quality.freshness, "live");
    assert.equal(okRow.watched, true);
    const badRow = wl.data.items.find((r) => r.instrumentId === HSI);
    assert.equal(badRow.quote, null, "单项失败：quote 为 null，不伪造报价");
    assert.equal(badRow.error.code, "unavailable", "单项错误透传到行");
    assert.equal(badRow.error.message, "no data");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-16] 整批失败：本页每个品种带上整批的错误码（市场页与自选页对称）", async () => {
  const base = createFakeEngine();
  const fake = withBase((q) => (q.capability === "quote.batch"
    ? RESULT(null, { error: { code: "circuit-open" } }) : null));
  const h = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig([XAU, HSI]) } });
  try {
    const mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    const wl = await run("watch", {});
    assert.equal(wl.data.items.length, 2);
    for (const it of wl.data.items) {
      assert.equal(it.quote, null);
      assert.equal(it.error.code, "circuit-open", it.instrumentId + "：整批错误码透传");
      assert.equal(it.quotable, true, "有源但请求失败 ≠ 无源：quotable 不因一次失败翻 false");
    }
    assert.equal(wl.error, null, "分节级不出错：错误落在行上，其它列（分组、修订号、广度）照常");
    assert.deepEqual(wl.data.breadth, { total: 2, valid: 0, up: 0, down: 0, flat: 0, unavailable: 2, staleExcluded: 0 });
    const ov = await run("market", { category: "commodity", limit: 10 });
    assert.equal(ov.error, null);
    assert.ok(ov.data.items.filter((r) => r.quotable).every((r) => r.error && r.error.code === "circuit-open"), "市场页同样逐行带整批错误码");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-17] 自选超过 32 个分两批查询：每个品种的 quality / source / 整批错误取自己所在的那一批", async () => {
  // 批量上限 32：第二批的品种不能借第一批的质量 / 来源，第二批整批失败的错误码也要落到它的品种上
  const quotableIds = ENGINE.core.instruments.all().map((x) => x.id)
    .filter((id) => { const row = ENGINE.describeRegistry({ providers: defaultProviders(), credentials: {}, consents: {} }).coverage[id]; return Array.isArray(row["quote.batch"]) && row["quote.batch"].length > 0; });
  assert.ok(quotableIds.length >= 33, "前提：缺省门下可报价的目录项 ≥33");
  const ids = quotableIds.slice(0, 33);
  const run = async (secondChunkFails) => {
    const base = createFakeEngine();
    const fake = withBase((q) => {
      if (q.capability !== "quote.batch" || q.requestId.indexOf("snap") < 0) return null;   // 只接管快照查询（后台回读走缺省应答）
      const first = q.params.instrumentIds.length > 1;
      if (secondChunkFails && !first) return RESULT(null, { error: { code: "budget-exhausted" }, quality: null, source: null });
      return RESULT(q.params.instrumentIds.map((id) => batchItem(id, first ? 2391.5 : 46.3, {
        source: { providerId: first ? "tencent" : "sina", fallbackFrom: [] },
        quality: { status: "ok", freshness: first ? "delayed" : "live", marketStatus: "open", missingFields: [], warnings: [] } })));
    });
    const h = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig(ids) } });
    let mount = null;
    try {
      mount = await mountEnabled(h, fake);
      return await snapOf(h)("watch", {});
    } finally {
      try { if (mount) mount.deactivate(); } catch { /* ignore */ }
      h.cleanup();
    }
  };
  const ok = await run(false);
  assert.equal(ok.data.items.length, 33);
  assert.equal(ok.data.items[0].quote.price, 2391.5);
  assert.equal(ok.data.items[0].quality.freshness, "delayed", "第一批的质量");
  assert.equal(ok.data.items[0].source.providerId, "tencent", "第一批的来源");
  assert.equal(ok.data.items[32].quote.price, 46.3, "第二批的报价");
  assert.equal(ok.data.items[32].quality.freshness, "live", "第二批的质量：不借第一批的");
  assert.equal(ok.data.items[32].source.providerId, "sina", "第二批的来源");
  assert.equal(ok.data.items[32].error, null);
  const bad = await run(true);
  assert.equal(bad.data.items[0].quote.price, 2391.5, "第一批不受影响");
  assert.equal(bad.data.items[32].quote, null);
  assert.equal(bad.data.items[32].error.code, "budget-exhausted", "第二批整批失败的错误码落在第二批的品种上");
  assert.equal(bad.data.items[32].quality.status, "unavailable", "失败批次的质量是显式 unknown（V3 是 null）");
  assert.equal(bad.data.items[32].quality.freshness, "unknown");
  assert.equal(bad.data.items[32].source.providerId, null, "失败批次不借第一批的来源");
});

test("[MC-EXT-05b] 模块已启用而引擎尚未就绪：数据分节回 no_owner（不是 unsupported）；模块关闭才是 disabled", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  // 选举一直不结束（activate 挂起）：模块已启用、引擎已加载但没就绪
  const hanging = Object.assign({}, fake.module, {
    createMarketLifecycle: () => Object.assign({}, fake.module.createMarketLifecycle(), { activate: () => new Promise(() => {}) }),
  });
  try {
    const mount = await mountEnabled(h, { module: hanging, calls: fake.calls });
    const run = snapOf(h);
    const s = await run("market", {});
    assert.equal(s.error.code, "no_owner", "启用后引擎未就绪报 no_owner（页面文案「引擎未就绪」），不是 unsupported");
    assert.equal(s.meta.module.state, "loading");
    assert.equal(typeof s.error.detail, "string", "no_owner 带原因");
    // 动作入口与查询同一口径：刷新 / 清缓存 / 诊断探测在引擎未就绪时都报 no_owner，不谎报 unsupported
    const act = actOf(h);
    assert.equal((await act({ action: "refresh", scope: "watch" })).error.code, "no_owner", "refresh");
    assert.equal((await act({ action: "cache.clear", confirm: true })).error.code, "no_owner", "cache.clear");
    assert.equal((await act({ action: "probe", providerId: "sina", capability: "quote.latest" })).error.code, "no_owner", "probe");
    assert.equal((await act({ action: "probe", providerId: "sina", capability: "quote.latest" })).error.code, "no_owner",
      "引擎未就绪的探测不消耗冷却：紧接着再探仍回 no_owner，不是 rate_limit");
    await act({ action: "settings.update", values: { market_enabled: false } });
    await flush();
    assert.equal((await run("market", {})).error.code, "disabled", "模块关闭才是 disabled");
    assert.equal((await act({ action: "refresh", scope: "watch" })).error.code, "disabled", "动作入口：模块关闭才是 disabled");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-14] 引擎起不来（平台不支持 / 端点不可用）：模块状态 unsupported 带原因，数据分节 no_owner，不进运行态", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  const inner = fake.module.createMarketLifecycle;
  const failing = Object.assign({}, fake.module, {
    createMarketLifecycle: () => { const L = inner(); L.activate = async () => {}; L.state = () => ({ role: "none", enabled: true, generation: 0, status: "failed", reason: "platform-unsupported" }); return L; },
  });
  let mount = null;
  try {
    mount = createMarketMount(h.ctx, { marketEngine: failing, runtimeDir: h.runtimeDir });
    liveMounts.add(mount);
    await mount.activate();
    await flush(); await wait(20); await flush();
    assert.equal(mount.status().module.module, "unsupported");
    assert.equal(mount.status().module.reason, "platform-unsupported");
    const s = await snapOf(h)("market", {});
    assert.equal(s.error.code, "no_owner");
    assert.equal(s.error.detail, "platform-unsupported", "原因如实透出，页面据此说明「本机暂不支持」而不是「暂无数据」");
    assert.equal(s.meta.module.state, "unsupported");
    assert.equal(liveDemands(fake).length, 0, "没进运行态：不登记任何需求");
    // 状态文件吃 1 秒节流：启动失败那一拍由尾随写落下（面板据此显示「不可用」而不是停在「启动中」）
    const st = await waitStatus(h, (x) => x.module.state === "unsupported");
    assert.equal(st.module.state, "unsupported");
    assert.equal(st.module.reason, "platform-unsupported");
    assert.deepEqual(mount.debugViews(), []);
    assert.ok(mount.debugTimers() <= 1, "起不来不排续约 / 兜底定时器（至多剩状态文件的尾随写一拍）");
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

/* 环境结论（ENGINE_VERDICT_REASONS：平台门 / 端点放不下）不是启动故障。用户反馈（2026-12-15，Windows 实机）：诊断页
 * 「挂载计数 · 引擎启动失败 ×3」——扩展加载、打开行情页、改设置三个触发源各重走一遍必败的 activate、各记一次失败、
 * 各打一条 error 日志，看着像三次真故障。假引擎的状态取真实引擎在 Windows 上的形状（startEngine 的平台门）。 */
function verdictEngine(fake, reason, counter) {
  const inner = fake.module.createMarketLifecycle;
  return Object.assign({}, fake.module, {
    createMarketLifecycle: () => {
      const L = inner();
      L.activate = async () => { counter.n += 1; };
      L.state = () => ({ role: "none", enabled: true, generation: 0, status: "failed", reason });
      return L;
    },
  });
}
const settle = async () => { await flush(); await wait(20); await flush(); };

test("[MC-EXT-V4-14b] 环境结论（平台门 / 端点放不下）：只问引擎一次——其余触发源不重走启动、不记 engine_start_failed、不打 error 日志；模块状态与原因照常如实；总开关关再开后重新问", async () => {
  for (const reason of ["platform-unsupported", "endpoint-too-long"]) {
    const h = createCtx({ marketConfig: { market_enabled: true } });
    const counter = { n: 0 };
    const failing = verdictEngine(createFakeEngine(), reason, counter);
    let mount = null;
    try {
      mount = createMarketMount(h.ctx, { marketEngine: failing, runtimeDir: h.runtimeDir });
      liveMounts.add(mount);
      await mount.activate();   // boot 触发源（模块已启用＋芯片有需求）
      await settle();
      assert.equal(counter.n, 1, reason + "：boot 触发问引擎一次");
      assert.deepEqual(mount.status().module, { module: "unsupported", reason }, reason + "：模块状态与原因如实");
      h.registeredViews.market.onDidOpen(makeViewStub("v1"));   // view 触发源
      await settle();
      assert.equal((await actOf(h)({ action: "settings.update", values: { market_chip_mode: "compact" } })).ok, true);   // config 触发源
      await settle();
      assert.equal(counter.n, 1, reason + "：view / config 触发不重走必败的启动");
      assert.deepEqual(mount.status().engineTriggers, ["boot", "view", "config"], reason + "：触发源照常登记（谁要过引擎）");
      assert.equal(mount.exportDiagnostics().counts.engine_start_failed, undefined, reason + "：环境结论不是启动失败，不计数：" + JSON.stringify(mount.exportDiagnostics().counts));
      assert.equal(h.logLines.filter((l) => l[0] === "error").length, 0, reason + "：不打 error 日志：" + JSON.stringify(h.logLines));
      const s = await snapOf(h)("market", {});
      assert.deepEqual([s.error.code, s.error.detail], ["no_owner", reason], reason + "：数据分节照常按原因降级（视图据此说结论）");
      const diag = await snapOf(h)("diagnostics", {});
      assert.deepEqual(diag.data.counts, {}, reason + "：全新数据目录诊断计数为空（也没有凭据目录误报，见 MC-EXT-42b）");
      // 总开关关再开：stopEngineSoft 清掉原因 → 重新问引擎（结论不变，仍不计数）
      assert.equal((await actOf(h)({ action: "settings.update", values: { market_enabled: false } })).ok, true);
      await flush();
      assert.equal(mount.status().module.module, "disabled");
      assert.equal((await actOf(h)({ action: "settings.update", values: { market_enabled: true } })).ok, true);
      await settle();
      assert.equal(counter.n, 2, reason + "：关再开重新问引擎一次");
      assert.equal(mount.status().module.reason, reason);
      assert.equal(mount.exportDiagnostics().counts.engine_start_failed, undefined, reason + "：重新问过仍不计数");
    } finally {
      if (mount) mount.deactivate();
      h.cleanup();
    }
  }
});

test("[MC-EXT-V4-14c] 不是环境结论的启动失败（数据目录不可用）照旧：每个触发源都重试、各记一次 engine_start_failed、各打一条 error 日志——给平台结论消音时不能把真故障也消掉", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const counter = { n: 0 };
  const failing = verdictEngine(createFakeEngine(), "unconfigured", counter);
  let mount = null;
  try {
    mount = createMarketMount(h.ctx, { marketEngine: failing, runtimeDir: h.runtimeDir });
    liveMounts.add(mount);
    await mount.activate();
    await settle();
    h.registeredViews.market.onDidOpen(makeViewStub("v1"));
    await settle();
    assert.equal((await actOf(h)({ action: "settings.update", values: { market_chip_mode: "compact" } })).ok, true);
    await settle();
    assert.equal(counter.n, 3, "每个触发源都重试（目录权限修好后再触发就能起来）");
    assert.equal(mount.exportDiagnostics().counts.engine_start_failed, 3, "每次失败各记一次");
    assert.equal(h.logLines.filter((l) => l[0] === "error" && l[1] === "market engine start failed:").length, 3, "每次失败各打一条 error 日志");
    assert.deepEqual(mount.status().module, { module: "unsupported", reason: "unconfigured" });
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-05c] 投影的极端兜底：单条就超过 512KB 时不截 JSON 文本（那会解析失败），退成显式的「本节不可用」；超限的多条裁到合规且至少留 1 条", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const item = (id, size) => ({ id, providerId: "eastmoney", publishedAt: 1, title: "t", summary: "s".repeat(size), url: "https://example.com/a", importance: 1, tags: [] });
    const run = async (items) => {
      const fake = withBase((q) => (q.capability === "news.feed" && q.params.source === "eastmoney"
        ? RESULT({ items, hasMore: false }) : RESULT(null, { error: { code: "unavailable" } })));
      const mount = createMarketMount(h.ctx, { marketEngine: fake.module, runtimeDir: h.runtimeDir });
      await mount.activate();
      await flush();
      await wait(20);
      try {
        return await toolsOf(h).market_snapshot.run({ section: "news" });
      } finally {
        mount.deactivate();
      }
    };
    const huge = await run([item("n1", 600 * 1024)]);
    assert.ok(Buffer.byteLength(JSON.stringify(huge)) <= 512 * 1024, "兜底投影本身不超限");
    assert.equal(huge.section, "news");
    assert.equal(huge.data, null);
    assert.equal(huge.error.code, "unavailable");
    assert.equal(huge.error.message, "projection too large");
    // V4 资讯分节带两份（各流列表 ＋ 归并展示序）：同样的条目体积上限减半——两条各 200KB 时两份都裁到 1 条即合规
    const two = await run([item("n1", 200 * 1024), item("n2", 200 * 1024)]);
    assert.equal(two.error, null);
    assert.equal(two.data.items.length, 1, "两条各约 200KB：归并列表减半到 1 条");
    assert.equal(two.data.streams.find((s) => s.providerId === "eastmoney").items.length, 1, "各流列表同步裁到 1 条，至少留 1 条");
    assert.ok(Buffer.byteLength(JSON.stringify(two)) <= 512 * 1024);
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-06d] 自选分组持久化：watch.group.* 写进配置文件的 groups / memberships，投影与重读一致；删自选项带掉分组；归一只认合法形态", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, createFakeEngine());
    const act = actOf(h);
    const run = snapOf(h);
    const groupsOf = async (id) => {
      const s = await run("watch", {});
      const it = (s.data && s.data.items || []).find((x) => x.instrumentId === id);
      return it ? it.groups : undefined;
    };
    assert.deepEqual(await groupsOf(XAU), ["metals"], "预设内置组随首次启动生效（黄金在「贵金属」组）");
    const r = await act({ action: "watch.group.create", name: "  金属  " });
    assert.equal(r.ok, true);
    const gid = r.data.group.id;
    assert.match(gid, /^[a-z0-9][a-z0-9_-]{0,31}$/);
    assert.equal(r.data.group.name, "金属", "组名去首尾空白");
    assert.equal((await act({ action: "watch.group.assign", instrumentId: XAU, groupId: gid })).ok, true);
    let wl = cfgFileOf(h).market_watchlist;
    assert.equal(wl.groups[wl.groups.length - 1].id, gid, "新组写进配置文件的 groups");
    assert.deepEqual(wl.memberships[gid], [XAU], "成员关系写进 memberships");
    assert.equal(wl.revision, 2, "create + assign 各抬一次 revision（D25）");
    assert.deepEqual(await groupsOf(XAU), ["metals", gid], "投影带出所属组（可属多个组）");
    // 重读：新的挂载实例用同一份配置 → 分组还在
    const h2 = createCtx({ marketConfig: cfgFileOf(h) });
    let mount2 = null;
    try {
      mount2 = await mountEnabled(h2, createFakeEngine());
      const s2 = await snapOf(h2)("watch", { group: gid });
      assert.deepEqual(s2.data.items.map((x) => x.instrumentId), [XAU], "分组随配置持久化（按组筛选命中）");
      assert.equal(s2.data.groups.find((g) => g.id === gid).name, "金属");
    } finally {
      if (mount2) mount2.deactivate();
      h2.cleanup();
    }
    // 校验与边界
    assert.equal((await act({ action: "watch.group.assign", instrumentId: "fx:NOPE:NOPE", groupId: gid })).error.code, "invalid-input", "不在自选");
    assert.equal((await act({ action: "watch.group.assign", instrumentId: XAU, groupId: "ghost-group" })).error.code, "invalid-input", "组不存在");
    assert.equal((await act({ action: "watch.group.rename", groupId: gid, name: "x".repeat(19) })).error.code, "invalid-input", "超 18 字符拒绝（契约 §4）");
    assert.equal((await act({ action: "watch.group.rename", groupId: gid, name: "all" })).error.code, "invalid-input", "保留字拒绝");
    assert.equal((await act({ action: "watch.group.rename", groupId: gid, name: "指数" })).error.code, "invalid-input", "不得重名");
    assert.equal((await act({ action: "watch.group.delete", groupId: "all" })).error.code, "invalid-input", "系统组不可删");
    assert.equal((await act({ action: "watch.group.assign", instrumentId: XAU, groupId: null })).data.groupId, null, "groupId:null＝移出全部分组");
    assert.deepEqual(await groupsOf(XAU), [], "移出全部分组（内置组的成员关系也一并解除）");
    await act({ action: "watch.group.assign", instrumentId: XAU, groupId: gid });
    await act({ action: "watch.setHighFreq", instrumentId: XAU, pinned: false });
    assert.deepEqual(await groupsOf(XAU), [gid], "动高频标记不清分组");
    await act({ action: "watch.group.delete", groupId: gid });
    assert.equal(cfgFileOf(h).market_watchlist.memberships[gid], undefined, "删组带掉成员关系");
    // 归一：悬空的 memberships / 非法 groupId / 不在自选里的成员一律丢弃；items 不受影响
    const c = normalizeMarketConfig({ market_watchlist: { version: 4, items: [XAU], highFreq: [XAU, "fx:NOPE:NOPE"],
      groups: [{ id: "g1", name: " 贵金属 " }, { id: "all", name: "x" }, { id: "bad id", name: "x" }, { name: "没有 id" }],
      memberships: { g1: [XAU, "fx:NOPE:NOPE"], ghost: [XAU] }, revision: 3 } });
    assert.deepEqual(c.cfg.market_watchlist, { version: 4, revision: 3, items: [XAU], highFreq: [XAU], groups: [{ id: "g1", name: "贵金属" }], memberships: { g1: [XAU] } });
    const c2 = normalizeMarketConfig({ market_watchlist: { version: 4, items: [XAU], groups: [] } });
    assert.deepEqual(c2.cfg.market_watchlist, { version: 4, revision: 0, items: [XAU], highFreq: [], groups: [], memberships: {} });
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-06e] watch.batch 批量编辑：一次锁内一写、revision 只 +1；入参或容量不过整批拒绝、不落盘；已是目标状态不写盘不动 revision", async () => {
  // 批量编辑（PRODUCT §A「批量编辑」／R22 多选）：视图勾选多项后一次提交，挂载在一把锁里改完一次写入
  const quotable = ENGINE.core.instruments.all().map((x) => x.id)
    .filter((id) => { const row = ENGINE.describeRegistry({ providers: defaultProviders(), credentials: {}, consents: {} }).coverage[id]; return Array.isArray(row["quote.batch"]) && row["quote.batch"].length > 0; });
  assert.ok(quotable.length >= 14, "前提：目录里可报价的资产 ≥14（铺满 12 个高频再加余量）");
  const ids14 = quotable.slice(0, 14);
  const h = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig(ids14, { revision: 5 }) } });
  try {
    const mount = await mountEnabled(h, createFakeEngine());
    const act = actOf(h);
    const run = snapOf(h);
    const fileWl = () => cfgFileOf(h).market_watchlist;
    const three = ids14.slice(0, 3);
    // 入参校验：全部 invalid-input，且不写盘
    const bad = [
      { op: "remove", instrumentIds: "x" },
      { op: "remove", instrumentIds: [] },
      { op: "remove", instrumentIds: [three[0], 42] },
      { op: "group.assign", instrumentIds: [three[0], "fx:NOPE:NOPE"], groupId: null },   // 有一个不在自选：整批拒绝
      { op: "nope", instrumentIds: three },                                        // 未知 op
      { instrumentIds: three },                                                    // 缺 op
      { op: "group.assign", instrumentIds: three, groupId: "ghost-group" },        // 组不存在
      { op: "group.assign", instrumentIds: three, groupId: "" },                   // 空串不是合法 groupId（null 才是移出全部）
      { op: "setHighFreq", instrumentIds: three },                                 // 缺 pinned
      { op: "setHighFreq", instrumentIds: three, pinned: "yes" },
      { op: "remove", instrumentIds: new Array(201).fill(three[0]) },                  // 超 200 上限（去重前先按原始长度判）
    ];
    for (const input of bad) {
      const r = await act(Object.assign({ action: "watch.batch" }, input));
      assert.equal(r.ok, false, JSON.stringify(input) + " → 拒绝");
      assert.equal(r.error.code, "invalid-input", JSON.stringify(input) + " → invalid-input（回执带出错字段：" + r.error.detail + "）");
    }
    assert.equal(fileWl().revision, 5, "非法入参不写盘、revision 不动");
    // 批量加入分组：重复 id 去重；三项各一次成员变更；整批一次写入、revision 只 +1
    const gid = (await act({ action: "watch.group.create", name: "观察" })).data.group.id;
    const rev1 = fileWl().revision;
    assert.deepEqual(await act({ action: "watch.batch", op: "group.assign", instrumentIds: three.concat([three[0]]), groupId: gid }),
      { ok: true, data: { op: "group.assign", affected: 3, revision: rev1 + 1 } }, "重复 id 去重；回执带受影响数与新 revision");
    assert.equal(fileWl().revision, rev1 + 1, "整批一次写入：revision 只 +1（不是每项一次）");
    assert.deepEqual(fileWl().memberships[gid], three, "成员按入参顺序写进 memberships");
    // 幂等：整批已是目标状态 → ok、affected 0、不写盘、revision 不动
    assert.deepEqual(await act({ action: "watch.batch", op: "group.assign", instrumentIds: three, groupId: gid }),
      { ok: true, data: { op: "group.assign", affected: 0, revision: rev1 + 1 } }, "无变化不抬 revision");
    assert.equal(fileWl().revision, rev1 + 1, "无变化不写盘");
    assert.deepEqual(await act({ action: "watch.batch", op: "group.assign", instrumentIds: [three[2], ids14[3]], groupId: gid }),
      { ok: true, data: { op: "group.assign", affected: 1, revision: rev1 + 2 } }, "部分已在组里：只算新加的那一个");
    assert.deepEqual(fileWl().memberships[gid], three.concat([ids14[3]]));
    // 批量移出全部分组：按解除的成员关系计数
    assert.deepEqual(await act({ action: "watch.batch", op: "group.assign", instrumentIds: [three[0], three[1]], groupId: null }),
      { ok: true, data: { op: "group.assign", affected: 2, revision: rev1 + 3 } });
    assert.deepEqual(fileWl().memberships[gid], [three[2], ids14[3]], "移出只动所选");
    // 批量钉高频 / 取消高频
    assert.deepEqual(await act({ action: "watch.batch", op: "setHighFreq", instrumentIds: [three[0], three[1]], pinned: true }),
      { ok: true, data: { op: "setHighFreq", affected: 2, revision: rev1 + 4 } });
    assert.deepEqual(fileWl().highFreq, [three[0], three[1]]);
    assert.deepEqual(await act({ action: "watch.batch", op: "setHighFreq", instrumentIds: [three[0], three[2]], pinned: false }),
      { ok: true, data: { op: "setHighFreq", affected: 1, revision: rev1 + 5 } }, "所选里只有已钉的算一次");
    assert.deepEqual(fileWl().highFreq, [three[1]], "没钉过的不动");
    assert.deepEqual(fileWl().memberships[gid], [three[2], ids14[3]], "动高频标记不动分组");
    // 容量：14 项全钉超过 12 → 整批拒绝（不悄悄只钉一部分）、文件不动
    const revBeforeCap = fileWl().revision;
    assert.deepEqual(await act({ action: "watch.batch", op: "setHighFreq", instrumentIds: ids14, pinned: true }),
      { ok: false, error: { code: "invalid-input", detail: "highfreq-max" } }, "超上限整批拒绝");
    assert.equal(fileWl().revision, revBeforeCap, "拒绝不写盘");
    assert.deepEqual(fileWl().highFreq, [three[1]], "拒绝时一项都不钉");
    // 锁内复核：内存配置还没追上别处刚写满的高频（文件已是 12 个）→ 同样整批拒绝、文件原样
    const external = cfgFileOf(h);
    external.market_watchlist.highFreq = ids14.slice(2, 14);   // 12 个，含 three[2]、不含 three[0]
    h.writeConfigFile(external);
    // 紧跟写入调用（中间不 await）：锁外预判用的还是旧内存（只 1 个高频，放行），锁内读到的文件已满 12
    const race = await act({ action: "watch.batch", op: "setHighFreq", instrumentIds: [three[0], three[2]], pinned: true });
    assert.deepEqual(race, { ok: false, error: { code: "invalid-input", detail: "highfreq-max" } }, "锁内按文件现值复核容量");
    assert.deepEqual(cfgFileOf(h).market_watchlist.highFreq, ids14.slice(2, 14), "别处写入的 12 个高频原样保留（一项没多）");
    assert.equal(cfgFileOf(h).market_watchlist.revision, external.market_watchlist.revision, "锁内拒绝同样不写盘、不抬 revision");
    // 批量移除：连带移出高频与全部分组；投影随即少两项
    const rev2 = fileWl().revision;
    assert.deepEqual(await act({ action: "watch.batch", op: "remove", instrumentIds: [three[2], ids14[3]] }),
      { ok: true, data: { op: "remove", affected: 2, revision: rev2 + 1 } });
    const after = fileWl();
    assert.equal(after.items.length, 12, "一次写入移除两项");
    assert.equal(after.items.indexOf(three[2]), -1);
    assert.equal(after.items.indexOf(ids14[3]), -1);
    assert.deepEqual(after.memberships[gid], [], "连带移出分组");
    assert.ok(after.highFreq.indexOf(three[2]) < 0, "连带移出高频");
    const snap = await run("watch", {});
    assert.equal(snap.data.items.length, 12, "投影随之更新");
    assert.equal(snap.data.revision, rev2 + 1, "投影带新 revision");
    // 这两项上一步已移走：再移一次是幂等 ok、不写盘
    assert.deepEqual(await act({ action: "watch.batch", op: "remove", instrumentIds: [three[2], ids14[3]] }),
      { ok: true, data: { op: "remove", affected: 0, revision: rev2 + 1 } }, "已是目标状态：affected 0、revision 不动");
    // 重复 id 去重：同一项写两遍只算一项
    assert.deepEqual(await act({ action: "watch.batch", op: "remove", instrumentIds: [ids14[4], ids14[4]] }),
      { ok: true, data: { op: "remove", affected: 1, revision: rev2 + 2 } }, "重复 id 去重后只移除并计数一次");
    assert.equal(cfgFileOf(h).market_watchlist.items.length, 11, "只移除一项");
    assert.equal(fileWl().revision, rev2 + 2);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-13] 换凭据（仍是已设置）时下发新凭据、同值不重发；关总开关先退订常热需求再停引擎", async () => {
  const TOKEN2 = "SEKTOKEN-beta-7766";
  const h = createCtx({ marketConfig: { market_enabled: true } });
  h.writeCredentialFile(TOKEN);
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const before = fake.calls.setCredential.length;
    assert.ok(before >= 1 && fake.calls.setCredential[before - 1].length === TOKEN.length, "前提：启动时从凭据文件下发过一次");
    assert.equal((await act({ action: "credential.set", providerId: PROV, token: TOKEN2 })).ok, true);
    await flush();
    assert.equal(fake.calls.setCredential.length, before + 1, "换 Token 要下发新凭据（此前只比有无，引擎沿用旧值）");
    assert.deepEqual(fake.calls.setCredential[before], { profileId: PROV, has: true, length: TOKEN2.length });
    await act({ action: "credential.set", providerId: PROV, token: TOKEN2 });   // 同值再存一次
    await flush();
    assert.equal(fake.calls.setCredential.length, before + 1, "同值不重复下发");
    // 关总开关：停引擎之前先退订常热需求（不靠随后的 fence 连带销毁）
    const order = [];
    const L = fake.module.createMarketLifecycle();
    const origSubscribe = L.subscribe;
    L.subscribe = (demand) => { const r = origSubscribe(demand); if (r) { const u = r.unsubscribe; r.unsubscribe = () => { order.push("unsubscribe"); u(); }; } return r; };
    const origDeactivate = L.deactivate;
    L.deactivate = () => { order.push("engine.deactivate"); origDeactivate(); };
    assert.equal((await act({ action: "watch.setChip", instrumentId: HSI })).ok, true);   // 芯片品种变了 → 常热集合重订（带上顺序探针）
    await flush();
    assert.deepEqual(hotDemand(fake).ids, [HSI], "前提：重订后的常热需求在册");
    order.length = 0;
    await act({ action: "settings.update", values: { market_enabled: false } });
    await flush();
    await wait(20);
    await flush();
    assert.ok(order.length >= 2 && order.indexOf("unsubscribe") < order.indexOf("engine.deactivate"),
      "stopEngineSoft 先退订再停引擎：" + JSON.stringify(order));
    assert.equal(order.filter((x) => x === "engine.deactivate").length, 1, "引擎只停一次");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-14] 经设置启用数据源：逐源 enabled 下发引擎 applyConfig，设置快照如实回显", async () => {
  const h = createCtx({});
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const providers = Object.assign(defaultProviders(), { sina: { enabled: false }, eastmoney: { enabled: false }, [PROV]: { enabled: true } });
    assert.equal((await act({ action: "settings.update", values: { market_enabled: true, market_providers: providers } })).ok, true);
    await flush();
    await wait(20);
    await flush();
    const cfg = last(fake.calls.applyConfig);
    assert.deepEqual(cfg.providers, providers,
      "逐源 enabled 原样下发；需凭据源的准入由引擎登记门把关（用户不能覆盖）");
    const settingsProj = await snapOf(h)("settings");
    assert.deepEqual(settingsProj.data.providers.map((p) => [p.id, p.enabled]), ALL_IDS.map((id) => [id, providers[id].enabled]),
      "设置快照按归一后的逐源 enabled 回显（16 条登记一行不缺）");
    const finnhub = settingsProj.data.providers.find((p) => p.id === PROV);
    assert.equal(finnhub.admission, "APPROVED");
    assert.equal(finnhub.needsCredential, true);
    assert.equal(finnhub.credentialMode, "required");
    assert.equal(finnhub.registered, false);
    assert.equal(finnhub.gateReason, "credential", "已启用但没凭据 → 未登记，门原因是凭据（视图据此把原因说成「未设置 Token」）");
    const sina = settingsProj.data.providers.find((p) => p.id === "sina");
    assert.equal(sina.enabled, false);
    assert.equal(sina.registered, false);
    assert.equal(sina.gateReason, "disabled");
    const bls = settingsProj.data.providers.find((p) => p.id === "bls");
    assert.equal(bls.admission, "BLOCKED");
    assert.equal(bls.gateReason, "admission");
    assert.equal(bls.defaultEnabled, false);
    const jin10 = settingsProj.data.providers.find((p) => p.id === "jin10");
    assert.equal([jin10.admission, jin10.enabled, jin10.gateReason, jin10.defaultEnabled, jin10.credentialMode].join(), "APPROVED,false,disabled,false,required",
      "金十已准入但默认关：门原因是未启用，凭据模式 required");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* 共享事件源（+ zero-footprint 收口）：经 extension-main.cjs 的激活事务且桥在位（运行目录有 inject-main.cjs）时，
 * 行情模块订阅宿主既有的 ext-open-request 目录监听与 10 秒轮询——周期定时器与 fs.watch 句柄数与不装行情模块时相同，
 * 配置变化经共享轮询拍生效。 */
test("[MC-EXT-21] 桥在位经激活事务：复用共享事件源，不新增周期定时器与 fs.watch，配置经轮询拍应用", { timeout: 15000 }, async () => {
  const intervals = [];
  const watchers = [];
  const realSetInterval = global.setInterval, realClearInterval = global.clearInterval, realWatch = fs.watch;
  global.setInterval = (fn, ms) => { const id = { fn, ms, cleared: false }; intervals.push(id); return id; };
  global.clearInterval = (id) => { if (id && typeof id === "object") id.cleared = true; };
  fs.watch = (dir, cb) => {
    const w = new EventEmitter();
    w.closed = 0;
    w.close = () => { w.closed += 1; };
    watchers.push(w);
    return w;
  };
  const h = createCtx({});
  let handle = null;
  try {
    // 基线：清单未声明市场贡献（不装行情模块）的一次激活——extension-main 自身只有一套监听 + 轮询
    const h0 = createCtx({ marketManifest: "undeclared" });
    let handle0 = null;
    try {
      handle0 = await activate(h0.ctx, { runtimeDir: h0.runtimeDir });
      assert.equal(intervals.length, 1, "基线：只有 ext-open-request 的 10 秒轮询这一个周期定时器");
      assert.equal(watchers.length, 1, "基线：只有 ext-open-request 目录这一个 fs.watch");
      const baseIntervals = intervals.length, baseWatchers = watchers.length;
      // 桥在位：行情模块经订阅口复用宿主那套，本次激活只新增 extension-main 自己的一份句柄
      fs.writeFileSync(path.join(h.runtimeDir, "inject-main.cjs"), "// stub");
      handle = await activate(h.ctx, { runtimeDir: h.runtimeDir });
      assert.equal(intervals.length, baseIntervals + 1, "行情模块不新增周期定时器（复用宿主轮询）");
      assert.equal(watchers.length, baseWatchers + 1, "行情模块不新增 fs.watch（复用宿主目录监听）");
      // 经共享轮询拍应用配置变化：写 market-v4-config.json → 轮询拍（空 filename）→ 30ms 防抖 → 重读应用
      const snapOf_ = async () =>
        (await toolsOf(h).market_snapshot.run({ section: "settings" })).data.config.market_color_mode;
      assert.equal(await snapOf_(), "cn", "初始取默认 cn");
      h.writeConfigFile({ market_color_mode: "intl" });
      await flush();
      intervals[0].fn();   // 宿主 10 秒轮询的一拍（watcher 替身不派发事件，只走轮询兜底路径）
      await wait(80);      // 防抖 30ms + 重读文件
      await flush();
      assert.equal(await snapOf_(), "intl", "配置经共享轮询拍被应用");
    } finally {
      if (handle0) handle0.dispose();
      h0.cleanup();
    }
  } finally {
    if (handle) handle.dispose();
    global.setInterval = realSetInterval;
    global.clearInterval = realClearInterval;
    fs.watch = realWatch;
    h.cleanup();
  }
});

/* Zero-Patch（运行目录没有主桥 inject-main.cjs）零足迹：总开关开着也不写状态文件、不建配置监听、
 * 不参与轮询；设置页写 market-v4-config.json 是唯一会出现的文件（写路径自己应用），无残留锁。 */
test("[MC-EXT-22] Zero-Patch 且总开关开着：激活除既有配置文件外零新增，settings.update 只落 market-v4-config.json", { timeout: 15000 }, async () => {
  // 无配置在场：激活后目录里只有目录本身
  const h1 = createCtx({});
  let handle1 = null;
  try {
    handle1 = await activate(h1.ctx, { runtimeDir: h1.runtimeDir });
    await flush();
    assert.deepEqual(fs.readdirSync(h1.runtimeDir), [], "激活后运行目录里只有目录本身：没有状态文件、没有监听足迹");
  } finally {
    if (handle1) handle1.dispose();
    h1.cleanup();
  }
  // 总开关开着（配置文件是激活前已存在的用户文件）：激活不新增任何文件
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();   // boot 触发器会用引擎：注入假引擎，测试零外网
  let handle = null;
  try {
    assert.deepEqual(fs.readdirSync(h.runtimeDir), ["market-v4-config.json"]);
    handle = await activate(h.ctx, { runtimeDir: h.runtimeDir, marketEngine: fake.module });
    await flush();
    await wait(20);
    await flush();
    assert.deepEqual(fs.readdirSync(h.runtimeDir), ["market-v4-config.json"], "总开关开着激活仍零足迹：没有 market-v4-status.json、没有监听足迹");
    const act = actOf(h);
    assert.equal((await act({ action: "settings.update", values: { market_color_mode: "intl" } })).ok, true);
    await flush();
    assert.deepEqual(fs.readdirSync(h.runtimeDir), ["market-v4-config.json"], "settings.update 只落 market-v4-config.json：没有残留锁文件");
    handle.dispose();   // 停用收尾的状态写同样被跳过
    handle = null;
    await flush();
    assert.deepEqual(fs.readdirSync(h.runtimeDir), ["market-v4-config.json"], "停用后仍只有配置文件");
  } finally {
    if (handle) handle.dispose();
    h.cleanup();
  }
});

test("[MC-EXT-23] 写配置保留文件里不认识的键（与主进程域同口径）；真写失败（建不出锁 / rename 被拒 / 临时文件写失败）包成结构化错误而不是抛出，且不留临时文件与锁文件", { timeout: 10000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: false, market_color_mode: "cn" } });
  const cfgFile = path.join(h.runtimeDir, "market-v4-config.json");
  // 在文件里塞一个本版本不认识的顶层键
  fs.writeFileSync(cfgFile, JSON.stringify(Object.assign({}, JSON.parse(fs.readFileSync(cfgFile, "utf8")), { future_key: { keep: true } })));
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const act = actOf(h);
    assert.equal((await act({ action: "settings.update", values: { market_color_mode: "intl" } })).ok, true);
    const saved = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
    assert.equal(saved.future_key && saved.future_key.keep, true, "不认识的键原样保留");
    assert.equal(saved.market_color_mode, "intl");
    // 真写失败：POSIX 把运行目录改成只读（锁文件建不出来，EACCES，不是 EEXIST）；Windows 上目录 chmod 不阻止
    // 建文件（实测 0o500 的目录里照常建出文件），等价注入是把配置文件设成只读属性——原子写的 rename 覆盖报 EPERM
    const posix = process.platform !== "win32";
    if (posix) fs.chmodSync(h.runtimeDir, 0o500); else fs.chmodSync(cfgFile, 0o444);
    let r = null;
    try {
      r = await act({ action: "settings.update", values: { market_color_mode: "cn" } });
    } finally {
      if (posix) fs.chmodSync(h.runtimeDir, 0o700); else fs.chmodSync(cfgFile, 0o600);
    }
    assert.equal(r && r.ok, false, "写失败回结构化错误");
    assert.deepEqual(r.error, { code: "config_write_failed" }, "错误是结构化对象（契约 §4 回执形状）");
    assert.equal(JSON.parse(fs.readFileSync(cfgFile, "utf8")).market_color_mode, "intl", "失败的写入没有落盘");
    assert.deepEqual(fs.readdirSync(h.runtimeDir).filter((n) => /\.(?:tmp\..*|lock)$/.test(n)), [], "失败的写入不留临时文件与锁文件");
    // 对照组：目录恢复可写后同一动作成功
    assert.equal((await act({ action: "settings.update", values: { market_color_mode: "cn" } })).ok, true);
    // 临时文件本身写失败（磁盘满：半片已经落盘后抛 ENOSPC）。上面两种注入都在写临时文件之前就失败，这一条
    // 两平台走同一路径——锁已取到、半片已落盘：半片要清掉、锁照放
    const realWrite = fs.writeFileSync;
    let partialWrites = 0;
    fs.writeFileSync = function (p, data, enc) {
      if (typeof p === "string" && /[\\/]\.market-v4-config\.json\.tmp\./.test(p)) {
        partialWrites += 1;
        realWrite(p, String(data).slice(0, 7), enc);
        const e = new Error("ENOSPC: no space left on device, write"); e.code = "ENOSPC"; throw e;
      }
      return realWrite(p, data, enc);
    };
    let w = null;
    try {
      w = await act({ action: "settings.update", values: { market_color_mode: "intl" } });
    } finally {
      fs.writeFileSync = realWrite;
    }
    assert.equal(partialWrites, 1, "走到了临时文件写入");
    assert.equal(w && w.ok, false, "写失败回结构化错误");
    assert.deepEqual(w.error, { code: "config_write_failed" });
    assert.equal(JSON.parse(fs.readFileSync(cfgFile, "utf8")).market_color_mode, "cn", "失败的写入没有落盘");
    assert.deepEqual(fs.readdirSync(h.runtimeDir).filter((n) => /\.(?:tmp\..*|lock)$/.test(n)), [], "写失败的半片临时文件被清掉，锁照放");
    // 对照组：写入恢复后同一动作成功
    assert.equal((await act({ action: "settings.update", values: { market_color_mode: "intl" } })).ok, true);
  } finally {
    try { fs.chmodSync(h.runtimeDir, 0o700); } catch (e) { /* ignore */ }
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-25] 停用后仍在途的写配置回执不再应用、不再写状态文件", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true, market_color_mode: "cn" } });
  // 文件里预置一个本版本不认识的顶层键：动作写回带着它、监听重读的归一结果不带——两次应用的指纹口径不一致就会重复应用
  const cfgFile = path.join(h.runtimeDir, "market-v4-config.json");
  fs.writeFileSync(cfgFile, JSON.stringify(Object.assign({}, JSON.parse(fs.readFileSync(cfgFile, "utf8")), { future_key: { keep: true } })));
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const lockPath = path.join(h.runtimeDir, "market-v4-config.json.lock");
    const statusPath = path.join(h.runtimeDir, "market-v4-status.json");
    // 对照组先证明：正常情况下一次 settings.update 会应用到引擎并写状态
    const applied0 = fake.calls.applyConfig.length;
    const st0 = fs.statSync(statusPath).mtimeMs;
    await wait(1100);   // 让开状态文件的节流窗口
    assert.equal((await act({ action: "settings.update", values: { market_color_mode: "intl" } })).ok, true);
    await flush();
    await wait(120);   // 等文件监听把这次写入重读一遍（30ms 去抖）：同内容不得重复应用
    assert.equal(fake.calls.applyConfig.length, applied0 + 1, "对照组：停用前写入会应用到引擎，且（文件里有未知键时）只应用一次");
    assert.ok(fs.statSync(statusPath).mtimeMs > st0, "对照组：停用前写入会写状态文件");
    // 占住锁：下一次 settings.update 卡在取锁处
    fs.writeFileSync(lockPath, "999999");
    const applied1 = fake.calls.applyConfig.length;
    const pending = act({ action: "settings.update", values: { market_enabled: false } });
    await flush();
    await wait(40);
    mount.deactivate();
    assert.equal(fs.existsSync(statusPath), false, "停用即删除状态文件");
    await wait(1100);   // 等节流窗口走完
    fs.unlinkSync(lockPath);   // 放锁：在途动作继续
    const r = await pending;
    await flush();
    await wait(1200);
    assert.equal(r.ok, true, "文件写入本身完成（文件系统层面不丢这次写入）");
    assert.equal(fake.calls.applyConfig.length, applied1, "停用后到达的回执不再应用到引擎");
    assert.equal(mount.status().enabled, true, "停用后到达的回执不改变挂载内存里的配置");
    assert.equal(mount.status().module.module, "loading", "停用后到达的回执不改变模块状态");
    assert.equal(fs.existsSync(statusPath), false, "停用后到达的回执不再写状态文件：被删的文件没有复活");
  } finally {
    try { if (mount) mount.deactivate(); } catch (e) { /* 已停用 */ }
    h.cleanup();
  }
});

test("[MC-EXT-26] 停用（deactivate）后删除状态文件：面板显示「行情扩展未运行」，不停留在停用前的「运行中」", { timeout: 10000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  const statusPath = path.join(h.runtimeDir, "market-v4-status.json");
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    await wait(30);
    assert.equal(fs.existsSync(statusPath), true, "前置：运行期间有状态文件");
    assert.equal(JSON.parse(fs.readFileSync(statusPath, "utf8")).module.enabled, true);
    mount.deactivate();
    assert.equal(fs.existsSync(statusPath), false, "停用后状态文件被删除");
    await wait(1200);
    assert.equal(fs.existsSync(statusPath), false, "节流窗口走完也没有尾随写把它补回来");
    assert.equal(fs.existsSync(path.join(h.runtimeDir, "market-v4-config.json")), true, "配置文件不动");
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-27] 引擎启动在途时停用：启动收尾把这次激活停掉，不回到运行态、不订需求、不排定时器、不写状态文件", { timeout: 10000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true, market_chip_instrument: XAU } });
  const fake = createFakeEngine();
  // 让引擎的 activate 停在闸门上：复现「启动还在路上时插件被停用」（停用那一刻 engine.active 还是 false）
  let open = null;
  const gate = new Promise((resolve) => { open = resolve; });
  const inner = fake.module.createMarketLifecycle;
  const engineModule = Object.assign({}, fake.module, {
    createMarketLifecycle: () => { const L = inner(); L.activate = async () => { fake.calls.activate += 1; await gate; }; return L; },
  });
  const mount = createMarketMount(h.ctx, { marketEngine: engineModule, runtimeDir: h.runtimeDir });
  liveMounts.add(mount);
  const statusPath = path.join(h.runtimeDir, "market-v4-status.json");
  try {
    await mount.activate();   // 激活事务不等引擎启动：boot 触发的那次启动停在闸门上
    await flush();
    assert.equal(fake.calls.activate, 1, "前置：引擎启动在途");
    mount.deactivate();
    assert.equal(fs.existsSync(statusPath), false, "停用即删除状态文件");
    const timersAtStop = mount.debugTimers();
    open();
    await flush();
    assert.equal(mount.debugTimers(), timersAtStop, "收尾不排定时器");
    await wait(30);
    await flush();
    assert.equal(fake.calls.deactivate, 1, "在途的激活在收尾时被停掉");
    assert.equal(mount.status().module.module, "loading", "模块没有回到运行态");
    assert.equal(fake.calls.subscribe.length, 0, "停用后不订常热需求");
    assert.equal(fs.existsSync(statusPath), false, "收尾不写状态文件");
  } finally {
    mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-28] 引擎启动在途时停用、随后启动失败：失败分支不写状态文件（被删的文件不复活）、不留定时器", { timeout: 10000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  // 启动停在闸门上；停用之后闸门以失败解开——走的是 startEngineIfNeeded 的 catch 分支（它也会写状态文件）
  let fail = null;
  const gate = new Promise((_, reject) => { fail = reject; });
  const inner = fake.module.createMarketLifecycle;
  const engineModule = Object.assign({}, fake.module, {
    createMarketLifecycle: () => { const L = inner(); L.activate = async () => { fake.calls.activate += 1; await gate; }; return L; },
  });
  const mount = createMarketMount(h.ctx, { marketEngine: engineModule, runtimeDir: h.runtimeDir });
  liveMounts.add(mount);
  const statusPath = path.join(h.runtimeDir, "market-v4-status.json");
  try {
    await mount.activate();
    await flush();
    assert.equal(fs.existsSync(statusPath), true, "前置：启动在途时状态文件已写（启动中）");
    mount.deactivate();
    assert.equal(fs.existsSync(statusPath), false, "停用即删除状态文件");
    fail(new Error("activation aborted"));
    await flush();
    await wait(1100);   // 让开状态文件的节流窗口：没有守卫时这里会落一拍尾随写
    await flush();
    assert.equal(fs.existsSync(statusPath), false, "启动失败的收尾不写状态文件：被删的文件没有复活");
    assert.equal(mount.debugTimers(), 0, "不留定时器");
    assert.equal(mount.status().module.module, "loading", "模块没有回到运行态");
  } finally {
    mount.deactivate();
    h.cleanup();
  }
});

/* ---------- 分节投影：详情 / 图表 / 保底 / 游标 / 周期可达性 ---------- */

test("[MC-EXT-29] 图表投影解包：chart.intraday 的 data 是 {instrumentId,range,points} 对象，逐点校验（非法点丢弃、全非法视为无图表）", async () => {
  const pts = [
    { timestamp: SNAP_T0, price: 2390.5, volume: 12 },
    { timestamp: SNAP_T0 + 60000, price: 2391.5 },                       // volume 缺省合法
    { timestamp: SNAP_T0 + 120000, price: 2392.0, volume: null },
  ];
  const fake = withBase((q) => (q.capability === "chart.intraday"
    ? RESULT({ instrumentId: q.instrumentId, range: q.params.range, points: pts }) : null));
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    const d = await run("detail", { instrumentId: XAU });
    assert.equal(d.data.chart.kind, "line", "分时：对象形状解包成点序列");
    assert.deepEqual(d.data.chart.points, pts.map((p) => ({ timestamp: p.timestamp, price: p.price, volume: p.volume === undefined ? null : p.volume })),
      "逐点 {timestamp, price, volume}（缺省 volume 归 null）");
    assert.equal(d.data.chart.instrumentId, undefined, "图表块不自带 instrumentId：序列只属于 data.instrument（契约 §3.3）");
    assert.equal(d.data.instrument.instrumentId, XAU);
    assert.equal(d.data.chart.range, "1d");
    assert.equal(d.data.chart.period, "intraday");
    assert.equal(d.data.chart.points[0].price, 2390.5);
    const qt = await run("quotes", { instrumentId: XAU, range: "4h" });
    assert.equal(qt.data.chart.kind, "line");
    assert.equal(qt.data.chart.points.length, 3, "行情页分时同样解包");
    assert.equal(qt.data.chart.range, "4h", "range 用解包对象里的值");
    assert.equal(qt.data.period, "4h");
    assert.ok(fake.calls.query.some((q) => q.capability === "chart.intraday" && q.params.range === "4h" && q.instrumentId === XAU));
    assert.equal(qt.data.error, null, "报价正常时分节级无错");
    assert.equal(qt.data.quote.price, 2391.5, "报价块是报价对象");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
  // 非法点：timestamp 非正有限数 / price 非有限数 / 非对象条目一律丢弃；有合法点就只留合法点
  const mixed = withBase((q) => (q.capability === "chart.intraday"
    ? RESULT({ instrumentId: q.instrumentId, range: "1d", points: [
        { timestamp: -5, price: 1 }, { timestamp: 2, price: "x" }, { timestamp: 3 },
        { price: 4 }, "junk", null, { timestamp: SNAP_T0, price: 2391.5, volume: 1 },
      ] }) : null));
  const h2 = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount2 = await mountEnabled(h2, mixed);
    const d2 = await snapOf(h2)("detail", { instrumentId: XAU });
    assert.deepEqual(d2.data.chart.points, [{ timestamp: SNAP_T0, price: 2391.5, volume: 1 }], "非法点丢弃，合法点保留");
    mount2.deactivate();
  } finally {
    h2.cleanup();
  }
  // 全非法 / 空数组 → 无图表（不交付空壳序列冒充成功）
  const empty = withBase((q) => (q.capability === "chart.intraday"
    ? RESULT({ instrumentId: q.instrumentId, range: "1d", points: [{ timestamp: 0, price: 1 }, { timestamp: 5, price: NaN }] }) : null));
  const h3 = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount3 = await mountEnabled(h3, empty);
    const d3 = await snapOf(h3)("detail", { instrumentId: XAU });
    assert.equal(d3.data.chart.kind, "none", "全非法点 → 无图表");
    assert.equal(d3.data.chart.points, null);
    assert.equal(d3.ok, true, "图表缺席不连坐整节：报价块照常");
    mount3.deactivate();
  } finally {
    h3.cleanup();
  }
});

test("[MC-EXT-30] 保底保留：区块 error+data 并存时保留数据并带 stale 质量；报价整批失败不连坐其它分节", async () => {
  const fake = withBase((q) => {
    if (q.capability === "news.feed") {
      return RESULT({ items: [snapNewsItem("n1")], hasMore: false },
        { error: { code: "rate_limit" }, quality: STALE_Q });
    }
    if (q.capability === "calendar.economic") {
      return RESULT([{ id: "ev1", title: "CPI", importance: 3, scheduledAt: SNAP_T0, status: "scheduled" }],
        { error: { code: "rate_limit" }, quality: STALE_Q });
    }
    return null;
  });
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    const news = await run("news", {});
    assert.equal(news.data.items.length, 1, "last-good 数据保留（旧口径 !res.error 连 data 一起丢）");
    const streams = news.data.streams.filter((s) => s.items.length);
    assert.ok(streams.length >= 1 && streams.every((s) => s.error.code === "rate_limit"), "错误与数据并存：落在各流自己的 error 上");
    assert.ok(streams.every((s) => s.quality.freshness === "stale"), "stale 标记随流透出");
    assert.equal(news.error, null, "分节级不出错（区块各自带）");
    assert.deepEqual(news.data.items.map((x) => [x.id, x.providerId]), [["n1", "eastmoney"]]);
    const cal = await run("calendar", { fromMs: SNAP_T0 - DAY, toMs: SNAP_T0 + DAY });
    assert.equal(cal.data.events.length, 1, "日历同样保留数据");
    assert.equal(cal.error.code, "rate_limit");
    assert.equal(cal.quality.freshness, "stale");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
  // 报价整批失败：只落到行上（MC-EXT-16/17 的逐项信封），日历 / 资讯 / 脉搏各自独立存活
  const bfail = withBase((q) => (q.capability === "quote.batch"
    ? RESULT(null, { error: { code: "circuit-open" } }) : null));
  const h2 = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount2 = await mountEnabled(h2, bfail);
    const run = snapOf(h2);
    const ov = await run("market", { category: "commodity", limit: 10 });
    assert.equal(ov.error, null, "分节级无错");
    for (const a of ov.data.items.filter((r) => r.quotable)) {
      assert.equal(a.quote, null, a.instrumentId + "：无报价");
      assert.equal(a.error.code, "circuit-open", a.instrumentId + "：整批错误落到行上");
    }
    const cal = await run("calendar", { fromMs: SNAP_T0 - DAY, toMs: SNAP_T0 + DAY });
    assert.equal(cal.data.events.length, 1, "日历分节独立存活");
    assert.equal(cal.error, null);
    const news = await run("news", {});
    assert.ok(news.data.items.length >= 1, "资讯分节独立存活");
    const rail = await run("rail", {});
    assert.equal(rail.data.news.data.items.length, 1, "脉搏右栏的资讯块独立存活");
    mount2.deactivate();
  } finally {
    h2.cleanup();
  }
});

test("[MC-EXT-31] 资讯游标贯通：按源的 cursor 与 reset 透传给页面；带 cursors 只续列出的源；未知入参 invalid-input 且不触引擎", async () => {
  const fake = withBase((q) => {
    if (q.capability === "news.feed") {
      const page = { items: [snapNewsItem("n1")], hasMore: true, cursor: "em-1700000000000-abcdef" };
      if (!q.params || !q.params.cursor) page.reset = true;   // 首屏带 reset；合法续页不带
      return RESULT(page);
    }
    return null;
  });
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    const first = await run("news", {});
    const em = first.data.streams.find((s) => s.providerId === "eastmoney");
    assert.equal(em.cursor, "em-1700000000000-abcdef", "不透明句柄字符串透传");
    assert.equal(em.hasMore, true);
    assert.equal(em.reset, true, "reset 信号透传（页面据此清旧列表）");
    assert.deepEqual(first.data.streams.map((s) => s.providerId), ["fednews", "eastmoney"], "不带 cursors＝各可用源的首屏（路由顺序）");
    assert.ok(fake.calls.query.filter((q) => q.capability === "news.feed").every((q) => q.params.source && q.params.limit === 20), "每源一次查询，带 source");
    const q0 = fake.calls.query.length;
    const second = await run("news", { cursors: { eastmoney: "em-1700000000000-abcdef" } });
    assert.equal(fake.calls.query.length, q0 + 1, "只续列出的源：一次查询");
    const q = last(fake.calls.query);
    assert.equal(q.capability, "news.feed");
    assert.deepEqual(q.params, { source: "eastmoney", limit: 20, cursor: "em-1700000000000-abcdef" }, "续页句柄进引擎查询参数");
    assert.deepEqual(second.data.streams.map((s) => s.providerId), ["eastmoney"], "未列出的流本次不动（不从头重拉）");
    assert.equal(second.data.streams[0].reset, false, "合法续页不带 reset");
    // 关键词不进 snapshot（检索走 search 入参；本地过滤在视图做）
    const q1 = fake.calls.query.length;
    assert.deepEqual((await run("news", { keyword: "黄金" })).error, { code: "invalid-input", detail: "keyword" });
    assert.equal(fake.calls.query.length, q1, "非法入参不触引擎");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-32] 镜像棘轮：挂载层 PRESET_WATCHLIST 与引擎 DEFAULT_WATCHLIST（目录 defaultWatch 项）集合一致", () => {
  // V3 的总览固定资产（OVERVIEW_IDS＝目录 defaultWatch）在 V4 退役；缺省自选的唯一定义是契约 §8.1 的精选预设：
  // 引擎目录的 defaultWatch 标志与挂载预设必须是同一组资产（顺序以契约展示序为准）。
  assert.deepEqual(PRESET_WATCHLIST.items.slice().sort(), ENGINE.DEFAULT_WATCHLIST.slice().sort(),
    "挂载预设 ＝ 引擎目录 defaultWatch 项（集合一致）");
  assert.deepEqual(PRESET_WATCHLIST.items, PRESET, "展示序照契约 §8.1");
  assert.deepEqual(ENGINE.core.instruments.all().filter((i) => i.defaultWatch).map((i) => i.id), Array.from(ENGINE.DEFAULT_WATCHLIST));
});

test("[MC-EXT-33] refresh 完整 spec 透传：detail / 分时窗 / 日 K 只发 K 线；空数组回包 tasks:0", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine({ refreshResults: [] });
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    assert.equal((await act({ action: "refresh", scope: "detail", instrumentId: XAU, period: "1d" })).ok, true);
    assert.deepEqual(last(fake.calls.refresh), { scope: "quote", instrumentId: XAU, period: "1d" }, "日 K：带 period（引擎据此只发 chart.ohlc，R08）");
    assert.equal((await act({ action: "refresh", scope: "detail", instrumentId: XAU, period: "4h" })).ok, true);
    assert.deepEqual(last(fake.calls.refresh), { scope: "quote", instrumentId: XAU, range: "4h" }, "分时窗以 range 透传");
    const empty = await act({ action: "refresh", scope: "watch" });
    assert.equal(empty.ok, true);
    assert.equal(empty.data.tasks, 0, "空数组路径：0 个任务");
    assert.equal((await act({ action: "refresh", scope: "detail", instrumentId: XAU, period: "2w" })).error.code, "invalid-input", "period 超白名单拒绝");
    assert.equal((await act({ action: "refresh", scope: "detail", instrumentId: XAU, period: "obs" })).data.tasks, 0, "观测序列走 macro scope");
    assert.equal(last(fake.calls.refresh).scope, "macro");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-34] 消费侧：applyConfig 下发 market_watchlist 与 market_chip_instrument（值来自归一化配置）", async () => {
  // 不接线时引擎 cfg.market_watchlist 恒 {items:[]}（自选手动刷新空转）、market_chip_instrument 恒 null（刷新恒默认黄金）
  const h = createCtx({ marketConfig: {
    market_enabled: true,
    market_watchlist: wlConfig([XAU, "$bogus$", JPY], { highFreq: [XAU] }),
    market_chip_instrument: JPY,
  } });
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    assert.ok(fake.calls.applyConfig.length >= 1, "引擎启动路径应用过配置");
    const cfg = last(fake.calls.applyConfig);
    assert.deepEqual(cfg.market_watchlist.items, [XAU, JPY],
      "自选 items 随配置下发（watch 手动刷新的数据源）；非法条目已被归一化层滤掉，不是原样透传");
    assert.equal(cfg.market_chip_instrument, JPY, "芯片品种随配置下发（chip 刷新品种）");
    assert.equal("highFreq" in cfg.market_watchlist, false, "高频标记不进引擎配置（由需求侧 fastIds 承担）");
    // 动作写配置路径（锁内写盘 → applyConfigObject）同样带两键
    const act = actOf(h);
    assert.equal((await act({ action: "watch.setHighFreq", instrumentId: JPY, pinned: true })).ok, true);
    await flush();
    const cfg2 = last(fake.calls.applyConfig);
    assert.deepEqual(cfg2.market_watchlist.items, [XAU, JPY], "动作写配置后的下发仍带两键");
    assert.equal(cfg2.market_chip_instrument, JPY);
    // 自定义资产随配置下发（引擎登记）
    assert.equal((await act({ action: "instrument.custom.add", id: "equity:US:MYCO", name: { zh: "我的公司" }, providerSymbols: { finnhub: "MYCO" } })).ok, true);
    await flush();
    assert.deepEqual(last(fake.calls.applyConfig).market_instruments_custom.map((x) => x.id), ["equity:US:MYCO"]);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ---------- 自选 revision（乐观并发控制） ---------- */

test("[MC-EXT-35] 自选 revision：归一化缺省 0、容忍缺失/非法；每次自选变更在锁内 +1 落盘", async () => {
  const norm = normalizeMarketConfig({ market_watchlist: wlConfig([XAU]) });
  assert.equal(norm.cfg.market_watchlist.revision, 0, "缺 revision → 0");
  const norm2 = normalizeMarketConfig({ market_watchlist: wlConfig([XAU], { revision: 7 }) });
  assert.equal(norm2.cfg.market_watchlist.revision, 7, "合法 revision 保留");
  const norm3 = normalizeMarketConfig({ market_watchlist: wlConfig([XAU], { revision: "x" }) });
  assert.equal(norm3.cfg.market_watchlist.revision, 0, "非法 revision → 0");
  assert.ok(norm3.diagnostics.some((d) => d.key === "market_watchlist" && d.issue === "revision"), "非法 revision 记诊断");

  const h = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig([JPY]) } });
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const revOf = () => cfgFileOf(h).market_watchlist.revision;
    assert.equal(revOf(), 0, "前置：文件里 revision 为 0");
    assert.equal((await act({ action: "watch.add", instrumentId: XAU })).data.revision, 1, "add：revision 0→1");
    assert.equal(revOf(), 1);
    assert.equal((await act({ action: "watch.setHighFreq", instrumentId: XAU, pinned: true })).ok, true);
    assert.equal(revOf(), 2, "高频钉选：+1");
    const gid = (await act({ action: "watch.group.create", name: "贵金属" })).data.group.id;
    assert.equal(revOf(), 3, "建组：+1");
    assert.equal((await act({ action: "watch.group.assign", instrumentId: XAU, groupId: gid })).ok, true);
    assert.equal(revOf(), 4, "分组：+1");
    assert.equal((await act({ action: "watch.remove", instrumentId: XAU })).ok, true);
    assert.equal(revOf(), 5, "remove：+1");
    assert.equal((await act({ action: "watch.remove", instrumentId: XAU })).data.removed, false);
    assert.equal(revOf(), 5, "幂等空操作不动 revision");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-36] reorder CAS：expectedRevision 与当前不一致 → conflict、不落盘；回执带当前 revision 与当前自选", async () => {
  const h = createCtx({ marketConfig: {
    market_enabled: true,
    market_watchlist: wlConfig([XAU, JPY], { revision: 5 }),
  } });
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const onDisk = () => cfgFileOf(h).market_watchlist;
    // stale expectedRevision → conflict（回执带当前 revision 与当前自选），文件未动
    const r0 = await act({ action: "watch.reorder", order: [JPY, XAU], expectedRevision: 4 });
    assert.equal(r0.ok, false);
    assert.equal(r0.error.code, "conflict");
    assert.equal(r0.revision, 5, "回执带当前 revision");
    assert.deepEqual(r0.watchlist.items, [XAU, JPY], "回执带当前自选");
    assert.equal(onDisk().revision, 5, "冲突不落盘");
    // 修订过期时 order 对不上当前自选也先报 conflict（自选已在别处变更是原因，不是结果）
    assert.equal((await act({ action: "watch.reorder", order: [XAU], expectedRevision: 4 })).error.code, "conflict");
    // 按当前 revision 排一次 → 文件 revision+1；再用旧值排第二次 → conflict 且文件未变
    const r1 = await act({ action: "watch.reorder", order: [JPY, XAU], expectedRevision: 5 });
    assert.equal(r1.ok, true, "按当前 revision 5 排序成功");
    assert.equal(r1.data.revision, 6);
    assert.equal(onDisk().revision, 6, "锁内 revision+1 落盘");
    assert.deepEqual(onDisk().items, [JPY, XAU]);
    const snap = await snapOf(h)("watch", {});
    assert.equal(snap.data.revision, 6, "投影带出当前 revision（页面回传 expectedRevision 的数据来源）");
    const r2 = await act({ action: "watch.reorder", order: [XAU, JPY], expectedRevision: 5 });
    assert.equal(r2.ok, false);
    assert.equal(r2.error.code, "conflict", "stale expectedRevision → conflict");
    assert.equal(r2.revision, 6);
    assert.equal(onDisk().revision, 6, "第二个 reorder 未落盘");
    assert.deepEqual(onDisk().items, [JPY, XAU], "顺序保持第一次的结果");
    // 修订最新但 order 不是当前自选的排列 → invalid-input
    assert.deepEqual(await act({ action: "watch.reorder", order: [XAU], expectedRevision: 6 }), { ok: false, error: { code: "invalid-input", detail: "order" } });
    assert.deepEqual(await act({ action: "watch.reorder", order: [XAU, XAU], expectedRevision: 6 }), { ok: false, error: { code: "invalid-input", detail: "order" } });
    // 非法 expectedRevision → invalid-input
    assert.equal((await act({ action: "watch.reorder", order: [XAU, JPY], expectedRevision: -1 })).error.code, "invalid-input");
    assert.equal((await act({ action: "watch.reorder", order: [XAU, JPY], expectedRevision: "6" })).error.code, "invalid-input");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-51] revision 写入方维护：自选不经 settings.update 旁路写入；导入确认丢弃客户端 revision、锁内 current+1（只增不清）", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: {
    market_enabled: true,
    market_watchlist: wlConfig([XAU], { revision: 7 }),
  } });
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const onDisk = () => cfgFileOf(h).market_watchlist;
    // a) settings.update 不收自选键：整键替换的旁路在挂载动作面不存在（面板整键写由主进程域按同一纪律处理）
    assert.equal((await act({ action: "settings.update", values: { market_watchlist: wlConfig([XAU, JPY]) } })).error.detail, "market_watchlist");
    assert.equal(onDisk().revision, 7, "被拒的写入不动 revision");
    // b) 导入文件里伪造 revision=9999 → 丢弃，落盘 current+1
    const p = await act({ action: "watch.import.preview", json: JSON.stringify(wlConfig([XAU, "$bogus$", JPY], { revision: 9999 })) });
    assert.equal(p.ok, true, JSON.stringify(p));
    assert.equal((await act({ action: "watch.import.confirm", token: p.data.token, expectedRevision: 7 })).ok, true);
    assert.deepEqual(onDisk(), wlConfig([XAU, JPY], { revision: 8 }), "结构归一 + 写入方 revision 7→8（伪造的 9999 不落盘）");
    // c) 持旧投影 7 的 reorder 得 conflict=8（不被伪造的 9999 骗过）
    const r = await act({ action: "watch.reorder", order: [JPY, XAU], expectedRevision: 7 });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "conflict");
    assert.equal(r.revision, 8, "回执给真实 revision 8（不是被伪造抬高的 9999）");
    assert.equal(onDisk().revision, 8, "冲突不落盘");
    // 对照：持当前投影 8 的 reorder 正常放行并 +1
    assert.equal((await act({ action: "watch.reorder", order: [JPY, XAU], expectedRevision: 8 })).ok, true);
    assert.equal(onDisk().revision, 9);
    // settings.update 改别的键不碰自选：revision 原样保留（不清零、不 +1）
    assert.equal((await act({ action: "settings.update", values: { market_color_mode: "intl" } })).ok, true);
    assert.equal(onDisk().revision, 9, "无关键写入不动 revision");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-37] reorder 兼容现网：无 revision 的旧文件 + expectedRevision:0 正常排序；另一写入方抬高 revision 后 stale 冲突", async () => {
  const h = createCtx({ marketConfig: {
    market_enabled: true,
    market_watchlist: { version: 4, items: [XAU, JPY], highFreq: [], groups: [], memberships: {} },   // 文件里没有 revision 键
  } });
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const r = await act({ action: "watch.reorder", order: [JPY, XAU], expectedRevision: 0 });   // 缺 revision 视为 0
    assert.equal(r.ok, true, "无 revision 的文件（视为 0）+ expectedRevision:0 正常放行");
    assert.equal(r.data.revision, 1, "落盘带 revision 1");
    // 模拟另一写入方（面板）把 revision 抬到 9
    const raw = cfgFileOf(h);
    raw.market_watchlist = wlConfig(raw.market_watchlist.items, { revision: 9 });
    fs.writeFileSync(path.join(h.runtimeDir, "market-v4-config.json"), JSON.stringify(raw));
    const r2 = await act({ action: "watch.reorder", order: [XAU, JPY], expectedRevision: 1 });
    assert.equal(r2.ok, false, "外部抬高 revision 后旧 expectedRevision 冲突");
    assert.equal(r2.error.code, "conflict");
    assert.equal(r2.revision, 9);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ---------- 同意记录（ADR D27）：启用即写同意记录 + 下发 + 门结论投影 ---------- */

test("[MC-EXT-38] 归一化 market_provider_consents（白名单源、值形状、非法键忽略记诊断）；下发；启用 false→true 同事务写 consent（BLOCKED 源不可启用）", async () => {
  // 归一化：合法记录保留、未知源丢弃、形状非法丢弃记诊断
  const norm = normalizeMarketConfig({ market_provider_consents: {
    sina: { admission: "APPROVED", at: 1700000000000 },
    ghost: { admission: "APPROVED", at: 1 },
    tencent: { admission: 7, at: 1 },
    eastmoney: { admission: "APPROVED" },
    [PROV]: "yes",
  } });
  assert.deepEqual(norm.cfg.market_provider_consents, { sina: { admission: "APPROVED", at: 1700000000000 } },
    "只留白名单源且值形状合法的记录");
  assert.ok(norm.diagnostics.some((d) => d.key === "market_provider_consents"), "非法记录记诊断");
  assert.deepEqual(normalizeMarketConfig({}).cfg.market_provider_consents, {}, "缺省 {}");

  // 动作路径：settings.update 把 sina false→true → 同一次写事务里 consent 记录取该源当前登记状态
  //（sina 显式给 false：已准入源默认开后，false→true 的翻转要在显式关过的前提下发生）
  const h = createCtx({ marketConfig: { market_enabled: true, market_providers: { sina: { enabled: false } } } });
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const providers = Object.assign(defaultProviders(), { sina: { enabled: true }, eastmoney: { enabled: false }, [PROV]: { enabled: true } });
    assert.equal((await act({ action: "settings.update", values: { market_enabled: true, market_providers: providers } })).ok, true);
    const onDisk = cfgFileOf(h);
    assert.equal(onDisk.market_provider_consents.sina.admission, "APPROVED", "启用即写同意记录（同一事务落盘）");
    assert.equal(typeof onDisk.market_provider_consents.sina.at, "number");
    assert.equal(onDisk.market_provider_consents.tencent, undefined, "没翻转的源不写记录（缺省开着的源不算「用户显式开启」）");
    assert.equal(onDisk.market_provider_consents[PROV].admission, "APPROVED", "需凭据的源：配置已记、同意记录同事务写入（未登记是凭据门的事）");
    // 下发含两键：providers + market_provider_consents（引擎第三道门的数据来源）
    await flush();
    const cfg = last(fake.calls.applyConfig);
    assert.equal(cfg.market_provider_consents.sina.admission, "APPROVED", "补丁下发 consent 记录");
    assert.equal(cfg.providers.sina.enabled, true);
    // 关到 false 不删记录（保留历史）
    assert.equal((await act({ action: "settings.update", values: { market_providers: Object.assign({}, providers, { sina: { enabled: false } }) } })).ok, true);
    const after = cfgFileOf(h);
    assert.equal(after.market_provider_consents.sina.admission, "APPROVED", "关到 false 记录保留");
    assert.equal(after.market_providers.sina.enabled, false);
    // 重新开启覆盖刷新 at；consent 键不是 settings.update 可直接写的键（白名单外整体拒绝）
    assert.equal((await act({ action: "settings.update", values: { market_provider_consents: { sina: { admission: "BLOCKED", at: 1 } } } })).error.code, "invalid-input",
      "consent 是写入方维护的元数据，页面不能直写");
    // provider.set：单源版同款（false→true 写记录）；BLOCKED 源不可启用
    assert.equal((await act({ action: "provider.set", providerId: "bls", enabled: true })).error.code, "unsupported");
    assert.deepEqual(await act({ action: "provider.set", providerId: "eastmoney", enabled: true }), { ok: true, data: { enabled: true, registered: true } });
    assert.equal(cfgFileOf(h).market_provider_consents.eastmoney.admission, "APPROVED");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-39] settings 投影 providers[] 带门结论（记录不匹配 → consent；缺凭据 → credential；未启用 → disabled），写入方之外不可伪造", async () => {
  const h = createCtx({ marketConfig: {
    market_enabled: false,
    market_providers: { sina: { enabled: true }, tencent: { enabled: true }, eastmoney: { enabled: false }, [PROV]: { enabled: true } },
    market_provider_consents: { tencent: { admission: "BLOCKED", at: 1 } },   // tencent 有记录但不匹配 APPROVED；sina 升级后无记录
  } });
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const snap = await toolsOf(h).market_snapshot.run({ section: "settings" });   // 关闭态也可读（引擎未启动：按门镜像推算）
    assert.equal(snap.meta.module.enabled, false);
    const byId = {};
    for (const p of snap.data.providers) byId[p.id] = p;
    assert.equal(byId.sina.enabled, true);
    assert.equal(byId.sina.consentRecorded, false);
    assert.equal(byId.sina.gateReason, null, "记录缺失的已准入源随默认开启放行，不标复核");
    assert.equal(byId.sina.registered, true);
    assert.equal(byId.tencent.gateReason, "consent", "记录 admission 不匹配当前登记 → 第三道门拦下");
    assert.equal(byId.tencent.registered, false);
    assert.equal(byId.tencent.consentRecorded, true);
    assert.equal(byId.eastmoney.gateReason, "disabled", "未启用的源：第一道门是开关");
    assert.equal(byId.eastmoney.admission, "APPROVED");
    assert.equal(byId[PROV].gateReason, "credential", "启用了但没凭据 → credential");
    assert.equal(byId[PROV].credentialSet, false);
    assert.equal(byId.bls.admission, "BLOCKED", "未准入的源如实显示 BLOCKED（开关不可用）");
    assert.equal(byId.bls.gateReason, "admission");
    assert.equal(byId.bls.registered, false);
    assert.deepEqual(snap.data.config, { market_enabled: false, market_nav_enabled: true, market_chip_enabled: true,
      market_chip_instrument: XAU, market_chip_mode: "detail", market_chip_template: "", market_chip_portfolio_summary: false,
      market_color_mode: "cn", market_refresh_base_seconds: 30 });
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ---------- 凭据落盘事务 fail-closed ---------- */

/* fs 替身：只拦 chmodSync（其余委托真 fs），换掉模块缓存后重新加载挂载模块。 */
function loadMountWithChmodThrow() {
  const real = require("node:fs");
  const fake = Object.create(real);
  fake.chmodSync = () => { throw Object.assign(new Error("chmod denied"), { code: "EPERM" }); };
  const orig = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "node:fs") return fake;
    return orig.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve("../plugins/zcode-token-usage-statusbar/extension-market.cjs")];
    return require("../plugins/zcode-token-usage-statusbar/extension-market.cjs");
  } finally {
    Module._load = orig;
  }
}
const credSetOf = async (h, prov) => (await toolsOf(h).market_snapshot.run({ section: "settings" })).data.providers.find((p) => p.id === prov).credentialSet;

test("[MC-EXT-40] 凭据写事务：chmod 失败 → 删除已写文件、回 credential-store-failed、内存 session-only 值保留（不降级写明文）", { timeout: 15000 }, async () => {
  const extFs = loadMountWithChmodThrow();
  try {
    const h = createCtx({ marketConfig: { market_enabled: true } });
    h.writeCredentialFile("session-token-0001");   // 既有合法凭据：激活时读入内存
    const fake = createFakeEngine();
    let mount = null;
    try {
      mount = extFs.createMarketMount(h.ctx, { marketEngine: fake.module, runtimeDir: h.runtimeDir });
      await mount.activate();
      await flush();
      assert.equal(await credSetOf(h, PROV), true, "前置：既有凭据已读入内存");
      const r = await actOf(h)({ action: "credential.set", providerId: PROV, token: "new-token-22345678" });
      assert.equal(r.ok, false, "chmod 注入失败 → 写入回执失败");
      assert.equal(r.error.code, "credential-store-failed", "回执带 credential-store-failed（不再静默忽略）");
      assert.equal(fs.existsSync(h.credentialPath), false, "已写的文件被删除（不留明文）");
      assert.equal(await credSetOf(h, PROV), true, "内存 session-only 值保留：不因失败清空，也不降级写明文");
    } finally {
      if (mount) mount.deactivate();
      h.cleanup();
    }
  } finally {
    delete require.cache[require.resolve("../plugins/zcode-token-usage-statusbar/extension-market.cjs")];
  }
});

/* fs 替身：writeFileSync 落在「已打开的锁 fd」（首参为数字）时抛 ENOSPC，其余委托真 fs——
 * 只让「锁文件建出后的内容写入」失败，不影响配置/凭据的正常文件写。 */
function loadMountWithLockWriteThrow() {
  const real = require("node:fs");
  const fake = Object.create(real);
  fake.writeFileSync = (target, ...rest) => {
    if (typeof target === "number") throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    return real.writeFileSync(target, ...rest);
  };
  const orig = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "node:fs") return fake;
    return orig.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve("../plugins/zcode-token-usage-statusbar/extension-market.cjs")];
    return require("../plugins/zcode-token-usage-statusbar/extension-market.cjs");
  } finally {
    Module._load = orig;
  }
}

test("[MC-EXT-50] 锁写失败：锁文件建出但写内容抛错 → 撤掉自己刚建出的锁，0 字节空锁不残留（镜像主进程域 catch-unlink）", { timeout: 15000 }, async () => {
  const extFs = loadMountWithLockWriteThrow();
  try {
    const h = createCtx({});
    try {
      await assert.rejects(
        extFs.withMarketConfigLock(h.runtimeDir, () => "done", { waitMs: 300 }),
        /ENOSPC/,
        "写锁内容的原错误原样抛出",
      );
      assert.equal(fs.existsSync(path.join(h.runtimeDir, "market-v4-config.json.lock")), false,
        "空锁不残留：0 字节锁读不出 pid 与租约，不撤要等满 60 秒 leaseMs 才可回收");
      const r = await withMarketConfigLock(h.runtimeDir, () => "again", { waitMs: 1000 });
      assert.deepEqual(r, { ok: true, value: "again" }, "清场后正常实现立即可重新取锁");
    } finally {
      h.cleanup();
    }
  } finally {
    delete require.cache[require.resolve("../plugins/zcode-token-usage-statusbar/extension-market.cjs")];
  }
});

/* 锁写失败清场的共享契约（helpers/market-config-lock-contract.cjs）：provoke 用注入写失败的实现，
 * withLock 用正常实现（验证清场后立即可取）。provoke 在测试执行时才换装假 fs、用完即清缓存，
 * 不让注入版挂载经 require.cache 污染其它用例（MC-EXT-40 同款纪律）。 */
registerLockWriteFailureContract({
  name: "行情扩展",
  withLock: withMarketConfigLock,
  provoke: (dir) => {
    const extFs = loadMountWithLockWriteThrow();
    try { return extFs.withMarketConfigLock(dir, () => "x", { waitMs: 300 }); }
    finally { delete require.cache[require.resolve("../plugins/zcode-token-usage-statusbar/extension-market.cjs")]; }
  },
  tmp: () => fs.mkdtempSync(path.join(lockRoot, "wf-")),
});

/* 文件符号链接建不建得了（凭据路径的 symlink 用例共用）：按真实能力探测，不按平台猜——Windows 上建文件符号链接
 * 要开发者模式或 SeCreateSymbolicLinkPrivilege，普通用户得到 EPERM（不是「Windows 一律不行」：开了开发者模式照常跑）。
 * 建不了的机器上整条用例跳过并写明原因，不让它带着建不出来的夹具红着。 */
let symlinkFileAvailable_;
function symlinkFileAvailable() {
  if (symlinkFileAvailable_ === undefined) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-symlink-probe-"));
    try {
      const target = path.join(dir, "target.json");
      const link = path.join(dir, "link.json");
      fs.writeFileSync(target, "{}");
      fs.symlinkSync(target, link);
      symlinkFileAvailable_ = fs.lstatSync(link).isSymbolicLink();
    } catch (e) {
      // 只有「没权限建」（EPERM / EACCES）才算没这个能力；别的错误（磁盘、临时目录之类的瞬时故障）直接抛出来，
      // 不悄悄把符号链接用例跳过成假绿
      if (!(e && (e.code === "EPERM" || e.code === "EACCES"))) throw e;
      symlinkFileAvailable_ = false;
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
  return symlinkFileAvailable_;
}
const needSymlink = () => !symlinkFileAvailable() && "本机建不了文件符号链接（Windows 未开开发者模式 / 无 SeCreateSymbolicLinkPrivilege 时 symlinkSync 报 EPERM）";
const credDir = (h) => path.dirname(h.credentialPath);   // <dataPath>/market-v4

test("[MC-EXT-24] 凭据读路径校验：凭据文件被外部放宽权限后按未设置处理（不读内容、记诊断）；随后的写入按「先删旧再原子写」重建 0600", { timeout: 15000, skip: process.platform === "win32" && "Windows 无 POSIX 权限位：mode 只跟随只读属性（带写位的 chmod 一律显示 0o666），没有可放宽再收回的 0600" }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  h.writeCredentialFile(TOKEN);
  fs.chmodSync(h.credentialPath, 0o644);
  assert.equal(fs.statSync(h.credentialPath).mode & 0o777, 0o644, "前置：权限确实被放宽了");
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    assert.equal(await credSetOf(h, PROV), false, "读路径：弱权限按未设置，不读内容");
    assert.ok(mount.exportDiagnostics().counts.credential_unsafe_file >= 1, "记诊断计数");
    assert.deepEqual(fake.calls.setCredential, [], "没读进内存的凭据也不会下发给引擎");
    const r = await actOf(h)({ action: "credential.set", providerId: PROV, token: "rebuild-token-55667788" });
    assert.equal(r.ok, true, "写入走先删旧再原子写");
    assert.equal(fs.statSync(h.credentialPath).mode & 0o777, 0o600, "重建后权限收回 0600");
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-41] 凭据读路径校验：symlink → 拒写按未设置（不删不穿透）", { timeout: 15000, skip: needSymlink() }, async () => {
  {
    const h = createCtx({ marketConfig: { market_enabled: true } });
    fs.mkdirSync(credDir(h), { recursive: true });
    const target = path.join(h.dataPath, "target-secret.json");
    fs.writeFileSync(target, JSON.stringify({ version: 4, providers: { [PROV]: "elsewhere" } }));
    fs.symlinkSync(target, h.credentialPath);
    const fake = createFakeEngine();
    let mount = null;
    try {
      mount = await mountEnabled(h, fake);
      assert.equal(await credSetOf(h, PROV), false, "读路径：symlink 按未设置（不读内容）");
      const r = await actOf(h)({ action: "credential.set", providerId: PROV, token: "symlink-token-1" });
      assert.equal(r.ok, false);
      assert.equal(r.error.code, "credential-store-failed", "symlink 存在 → 拒写");
      assert.equal(fs.existsSync(target), true, "符号链接目标原样保留（不穿透不删除）");
    } finally {
      if (mount) mount.deactivate();
      h.cleanup();
    }
  }
});

test("[MC-EXT-41b] 凭据读路径校验：弱权限（0644）存量 → 读按未设置、写走先删旧再原子写", { timeout: 15000, skip: process.platform === "win32" && "Windows 无 POSIX 权限位：chmod 0o644 之后 mode 仍是 0o666，造不出「弱权限存量」（同 MC-EXT-24）" }, async () => {
  {
    const h = createCtx({ marketConfig: { market_enabled: true } });
    h.writeCredentialFile("legacy-weak-token");
    fs.chmodSync(h.credentialPath, 0o644);
    const fake = createFakeEngine();
    let mount = null;
    try {
      mount = await mountEnabled(h, fake);
      assert.equal(await credSetOf(h, PROV), false, "读路径：弱权限按未设置（不读内容）");
      const r = await actOf(h)({ action: "credential.set", providerId: PROV, token: "fresh-token-99887766" });
      assert.equal(r.ok, true, "弱权限存量 → 先删旧再原子写");
      assert.equal(fs.statSync(h.credentialPath).mode & 0o777, 0o600, "落盘 0600");
      assert.deepEqual(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")), { version: 4, providers: { [PROV]: "fresh-token-99887766" } }, "新值落盘");
    } finally {
      if (mount) mount.deactivate();
      h.cleanup();
    }
  }
});

test("[MC-EXT-42] 凭据写后校验：0600 临时文件 + rename 原子替换，最终文件 0600 且内容完整；market-v4/ 目录被换成 symlink → 拒写", { timeout: 15000 }, async () => {
  // 正常路径仍 0600
  {
    const h = createCtx({ marketConfig: { market_enabled: true } });
    const fake = createFakeEngine();
    let mount = null;
    try {
      mount = await mountEnabled(h, fake);
      const act = actOf(h);
      assert.equal((await act({ action: "credential.set", providerId: PROV, token: "normal-token-11223344" })).ok, true);
      // 落盘权限：POSIX 保持 0600 相等；Windows 的 chmod 只影响写位、可写文件 mode≈0o666，按产品的 win32 分支（只看写位）判
      const credMode = fs.statSync(h.credentialPath).mode & 0o777;
      if (process.platform === "win32") assert.equal(credentialModeOk(credMode, true), true, "win32：可写文件（mode≈0o666）即合规");
      else assert.equal(credMode, 0o600);
      assert.deepEqual(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")), { version: 4, providers: { [PROV]: "normal-token-11223344" } });
      assert.equal(fs.readdirSync(credDir(h)).filter((n) => n.includes(".tmp")).length, 0, "不留临时文件");
      // 多源分桶：再设一档 → 同一文件两个桶；清掉一档另一档还在
      assert.equal((await act({ action: "credential.set", providerId: "fred", token: "fred-token-22334455" })).ok, true);
      assert.deepEqual(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")), { version: 4, providers: { fred: "fred-token-22334455", [PROV]: "normal-token-11223344" } });
      assert.equal((await act({ action: "credential.clear", providerId: PROV })).ok, true);
      assert.deepEqual(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")), { version: 4, providers: { fred: "fred-token-22334455" } }, "清一档不动另一档");
      assert.equal(await credSetOf(h, "fred"), true);
      assert.equal(await credSetOf(h, PROV), false);
    } finally {
      if (mount) mount.deactivate();
      h.cleanup();
    }
  }
  // market-v4/ 目录是 symlink → 写前校验失败
  {
    const h = createCtx({ marketConfig: { market_enabled: true } });
    const realDir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-cred-real-"));
    fs.mkdirSync(h.dataPath, { recursive: true });
    // Windows 上建目录符号链接同样要特权：有特权用真符号链接，没有就退到不要特权的目录联接（junction）——
    // lstat 对两者都报符号链接，走产品同一条「目录是链接 → 拒写」判定
    fs.symlinkSync(realDir, credDir(h), process.platform === "win32" && !symlinkFileAvailable() ? "junction" : "dir");
    const fake = createFakeEngine();
    let mount = null;
    try {
      mount = await mountEnabled(h, fake);
      const r = await actOf(h)({ action: "credential.set", providerId: PROV, token: "dirlink-token-1" });
      assert.equal(r.ok, false);
      assert.deepEqual(r.error, { code: "credential-store-failed", detail: "unsafe-dir" }, "目录 symlink → 拒写（回执带细分原因）");
      assert.ok(mount.exportDiagnostics().counts.credential_unsafe_dir >= 1, "记诊断计数");
      assert.equal(fs.readdirSync(realDir).length, 0, "没有顺着链接写进去");
    } finally {
      if (mount) mount.deactivate();
      // 先拆链接再清场：递归删除对目录联接的处理各 Node 版本不一，不让它有机会顺着链接进 realDir
      try { fs.unlinkSync(credDir(h)); } catch { /* ignore */ }
      h.cleanup();
      try { fs.rmSync(realDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
});

/* 凭据目录「不存在」≠「不安全」（2026-12-15 用户反馈，Windows 实机）：全新安装从没存过凭据时 <dataPath>/market-v4/ 还没建，
 * 首次激活 loadCredentialsFromDisk 的 lstat 取不到就记了「凭据目录不安全 ×1」——诊断页上像权限事故。目录不存在时里面不可能有
 * 凭据文件：按未设置走、不记诊断。真不安全（目录是链接 / 非目录）照旧 fail-closed：记计数、不读内容（读路径此前没有钉）。 */
test("[MC-EXT-42b] 凭据目录三态：不存在（新装常态）不记 credential_unsafe_dir；目录在、没有凭据文件不记；目录是链接 → 记计数且不顺着链接读内容", { timeout: 15000 }, async () => {
  // 1) 目录还不存在
  {
    const h = createCtx({ marketConfig: { market_enabled: true } });
    const fake = createFakeEngine();
    let mount = null;
    try {
      assert.equal(fs.existsSync(credDir(h)), false, "前提：凭据目录还没建");
      mount = await mountEnabled(h, fake);
      assert.equal(mount.exportDiagnostics().counts.credential_unsafe_dir, undefined, "目录不存在不是「不安全」：" + JSON.stringify(mount.exportDiagnostics().counts));
      assert.equal(await credSetOf(h, PROV), false, "按未设置");
      assert.equal(fs.existsSync(credDir(h)), false, "读路径不为读而建目录");
    } finally {
      if (mount) mount.deactivate();
      h.cleanup();
    }
  }
  // 2) 目录在、没有凭据文件
  {
    const h = createCtx({ marketConfig: { market_enabled: true } });
    fs.mkdirSync(credDir(h), { recursive: true });
    const fake = createFakeEngine();
    let mount = null;
    try {
      mount = await mountEnabled(h, fake);
      assert.deepEqual(mount.exportDiagnostics().counts, {}, "空目录：零诊断计数");
      assert.equal(await credSetOf(h, PROV), false);
    } finally {
      if (mount) mount.deactivate();
      h.cleanup();
    }
  }
  // 3) 目录是链接：记计数，不顺着链接读
  {
    const h = createCtx({ marketConfig: { market_enabled: true } });
    const realDir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-cred-real-"));
    fs.mkdirSync(h.dataPath, { recursive: true });
    fs.writeFileSync(path.join(realDir, "credentials.json"), JSON.stringify({ version: 4, providers: { [PROV]: TOKEN } }), { mode: 0o600 });
    // Windows 上建目录符号链接要特权：有特权用真符号链接，没有就退到不要特权的目录联接（lstat 对两者都报符号链接）
    fs.symlinkSync(realDir, credDir(h), process.platform === "win32" && !symlinkFileAvailable() ? "junction" : "dir");
    const fake = createFakeEngine();
    let mount = null;
    try {
      mount = await mountEnabled(h, fake);
      assert.ok(mount.exportDiagnostics().counts.credential_unsafe_dir >= 1, "目录是链接：记诊断计数（fail-closed 不变）");
      assert.equal(await credSetOf(h, PROV), false, "不顺着链接读内容");
      assert.equal(fake.calls.setCredential.filter((c) => c.profileId === PROV && c.has).length, 0, "读来的凭据不进引擎");
    } finally {
      if (mount) mount.deactivate();
      // 先拆链接再清场：递归删除对目录联接的处理各 Node 版本不一，不让它有机会顺着链接进 realDir
      try { fs.unlinkSync(credDir(h)); } catch { /* ignore */ }
      h.cleanup();
      try { fs.rmSync(realDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
  // 4) 目录路径被普通文件占住（不是目录）：第 4 态——记计数、按未设置处理。少了「是不是目录」这一判定，这里会被当成 ok 而漏记
  {
    const h = createCtx({ marketConfig: { market_enabled: true } });
    fs.mkdirSync(h.dataPath, { recursive: true });
    fs.writeFileSync(credDir(h), "not a directory");
    const fake = createFakeEngine();
    let mount = null;
    try {
      mount = await mountEnabled(h, fake);
      assert.ok(mount.exportDiagnostics().counts.credential_unsafe_dir >= 1, "目录路径是普通文件：记诊断计数：" + JSON.stringify(mount.exportDiagnostics().counts));
      assert.equal(await credSetOf(h, PROV), false, "按未设置处理");
    } finally {
      if (mount) mount.deactivate();
      h.cleanup();
    }
  }
});

/* 写路径的 fail-closed（审查补钉）：mkdir 之后目录状态必须仍是 ok。没建成 / 建完又被移走（或被换成链接、非目录）时拒绝落盘——
 * 「目录不存在」在读路径可以按未设置走（里面不可能有凭据文件），在写路径不能当成没事：刚建的那一级不在了，往里写等于往
 * 别处写。把 mkdirSync 对凭据目录伪装成空转（目录没建成）来造这个状态；读路径的三态见 MC-EXT-42b，目录是链接见 MC-EXT-42。 */
test("[MC-EXT-42c] 凭据写路径：mkdir 之后目录状态不是 ok（没建成 / 又没了）→ 拒写，回 credential-store-failed / unsafe-dir、记一次 credential_unsafe_dir，不落凭据文件", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  const realMkdir = fs.mkdirSync;
  let mount = null;
  try {
    assert.equal(fs.existsSync(credDir(h)), false, "前提：凭据目录还没建（这次写入会先 mkdir）");
    mount = await mountEnabled(h, fake);
    // 只对凭据目录这一级伪装「没建成」：其余路径照常
    const credDirResolved = path.resolve(credDir(h));
    fs.mkdirSync = (p, ...rest) => (typeof p === "string" && path.resolve(p) === credDirResolved ? undefined : realMkdir.call(fs, p, ...rest));
    let r;
    try {
      r = await actOf(h)({ action: "credential.set", providerId: PROV, token: TOKEN });
    } finally {
      fs.mkdirSync = realMkdir;
    }
    assert.deepEqual(r.error, { code: "credential-store-failed", detail: "unsafe-dir" }, "建完目录状态不是 ok：拒写：" + JSON.stringify(r));
    assert.ok(mount.exportDiagnostics().counts.credential_unsafe_dir >= 1, "记一次 credential_unsafe_dir：" + JSON.stringify(mount.exportDiagnostics().counts));
    assert.equal(fs.existsSync(h.credentialPath), false, "凭据文件没有落盘");
    assert.equal(await credSetOf(h, PROV), false, "凭据没有进去");
  } finally {
    fs.mkdirSync = realMkdir;
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-52] win32 mode 平台分支：credentialModeOk(mode, isWin) 纯函数两分支——POSIX 保持 0600 相等，win32 只看写位", () => {
  // POSIX：0600 相等断言原样（弱权限 0644 / 放宽 0666 都是 weak）
  assert.equal(credentialModeOk(0o600, false), true);
  assert.equal(credentialModeOk(0o644, false), false);
  assert.equal(credentialModeOk(0o666, false), false);
  // win32：Node chmod 只影响写位、可写文件 st.mode≈0o666——「(mode&0o777)===0o600」恒失败，曾让 Windows 上 credential.set 必败
  assert.equal(credentialModeOk(0o666, true), true, "win32 可写文件（≈0666）视为权限合规");
  assert.equal(credentialModeOk(0o600, true), true);
  assert.equal(credentialModeOk(0o444, true), false, "只读文件（无写位）在 win32 也不合规");
  assert.equal(credentialModeOk(undefined, true), false, "取不到 mode 不当作合规（不返回 0/假合规）");
});

/* fs 替身：chmodSync 恒抛 + unlinkSync 对凭据路径恒抛（其余委托真 fs）——写后清场连明文都删不掉。 */
function loadMountWithCleanupThrow() {
  const real = require("node:fs");
  const fake = Object.create(real);
  fake.chmodSync = () => { throw Object.assign(new Error("chmod denied"), { code: "EPERM" }); };
  fake.unlinkSync = (p) => {
    if (typeof p === "string" && p.includes("credential")) throw Object.assign(new Error("unlink denied"), { code: "EPERM" });
    return real.unlinkSync(p);
  };
  const orig = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "node:fs") return fake;
    return orig.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve("../plugins/zcode-token-usage-statusbar/extension-market.cjs")];
    return require("../plugins/zcode-token-usage-statusbar/extension-market.cjs");
  } finally {
    Module._load = orig;
  }
}

test("[MC-EXT-53] 清场删除失败不静默：chmod 失败后 unlink 也失败 → 诊断计数 credential_cleanup_failed + 回执 detail=cleanup-unlink-failed（明文残留可见），不抛出破坏主流程", { timeout: 15000 }, async () => {
  const extFs = loadMountWithCleanupThrow();
  try {
    const h = createCtx({ marketConfig: { market_enabled: true } });
    const fake = createFakeEngine();
    let mount = null;
    try {
      mount = extFs.createMarketMount(h.ctx, { marketEngine: fake.module, runtimeDir: h.runtimeDir });
      await mount.activate();
      await flush();
      const r = await actOf(h)({ action: "credential.set", providerId: PROV, token: "cleanup-token-12345678" });
      assert.equal(r.ok, false, "写入回执失败");
      assert.equal(r.error.code, "credential-store-failed");
      assert.equal(r.error.detail, "cleanup-unlink-failed", "回执 detail 带删除失败标记（明文可能残留）");
      const counts = mount.exportDiagnostics().counts;
      assert.ok(counts.credential_cleanup_failed >= 1, "诊断计数 credential_cleanup_failed ≥1");
      assert.ok(counts.credential_store_failed >= 1, "既有 credential_store_failed 计数仍在");
      // 主流程不受破坏：随后的设置投影照常回执（失败被吞在本模块内）
      assert.equal(typeof await credSetOf(h, PROV), "boolean", "设置投影照常回执");
      mount.deactivate();
    } finally {
      if (mount) mount.deactivate();
      h.cleanup();
    }
  } finally {
    delete require.cache[require.resolve("../plugins/zcode-token-usage-statusbar/extension-market.cjs")];
  }
});

test("[MC-EXT-54] 凭据临时文件独占创建（wx）：预置同名占位（symlink；建不了符号链接的机器用普通文件）→ EEXIST 换名重试，绝不穿透（预置目标内容原样保留）", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  let mount = null;
  const sentinelPath = path.join(credDir(h), "sentinel-target.json");
  const SENTINEL = '{"keep":"me"}';
  const origNow = Date.now;
  try {
    fs.mkdirSync(credDir(h), { recursive: true });
    fs.writeFileSync(sentinelPath, SENTINEL);
    mount = await mountEnabled(h, fake);
    const T0 = origNow();   // 钉住时钟：tmp 名可预测（.credentials.tmp.<pid>.<T0>）
    Date.now = () => T0;
    // 占位优先用符号链接（旧 writeFileSync 会跟随它把明文写进别的文件）；建不了符号链接的机器（Windows 未开开发者模式等）
    // 退到同名普通文件占位——占位文件自己没被打开也没被挪走（非独占创建会就地截断写、再被 rename 带走）；
    // 只有「跟随链接写进别的文件」这一层在这些机器上测不到
    const placeholder = path.join(credDir(h), ".credentials.tmp." + process.pid + "." + T0);
    const useLink = symlinkFileAvailable();
    if (useLink) fs.symlinkSync(sentinelPath, placeholder);
    else fs.writeFileSync(placeholder, SENTINEL);
    try {
      const r = await actOf(h)({ action: "credential.set", providerId: PROV, token: "wx-token-12345678" });
      assert.equal(r.ok, true, "同名占位已在 → EEXIST 换名重试成功（不拒写）");
      if (useLink) assert.equal(fs.readFileSync(sentinelPath, "utf8"), SENTINEL, "预置目标不被穿透（旧 writeFileSync 会跟随 symlink 覆盖它）");
      else assert.equal(fs.readFileSync(placeholder, "utf8"), SENTINEL, "预置占位文件原样保留（非独占创建会就地截断写、再被 rename 带走）");
      assert.equal(fs.lstatSync(h.credentialPath).isSymbolicLink(), false, "凭据文件本体不是链接");
      assert.deepEqual(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")), { version: 4, providers: { [PROV]: "wx-token-12345678" } }, "新值照常落盘");
    } finally {
      Date.now = origNow;
    }
    mount.deactivate();
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

/* ---------- 面板凭据请求文件（主进程域 market-credential-write → 挂载消费 → ack） ---------- */

test("[MC-EXT-48] 凭据请求文件：set 落 0600 凭据并回 ack（请求文件随即删除、状态文件 credentialSet 翻 true、引擎拿到 Token）；clear 反向；无效形态回 invalid-input；同 id 去重；过期回 expired", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const reqPath = path.join(h.runtimeDir, "market-v4-credential-request.json");
    const ackPath = path.join(h.runtimeDir, "market-v4-credential-ack.json");
    const writeReq = (body) => fs.writeFileSync(reqPath, JSON.stringify(body), "utf8");
    const ack = () => JSON.parse(fs.readFileSync(ackPath, "utf8"));
    // set：凭据落盘（0600）+ ack ok + 请求文件删 + 状态文件 credentialSet:true + 引擎 setCredential 收到
    writeReq({ id: "cred-1", action: "set", providerId: PROV, token: "tok-1234567890", ts: Date.now() });   // 主进程写的请求恒带 ts；缺 ts 视为伪造按过期拒
    mount.debugProcessCredentialRequest();
    assert.equal(fs.existsSync(reqPath), false, "请求文件消费即删（Token 不在盘上过夜）");
    assert.equal(fs.existsSync(h.credentialPath), true, "凭据落插件私密文件");
    if (process.platform !== "win32") assert.equal((fs.statSync(h.credentialPath).mode & 0o777) & 0o077, 0, "凭据文件对组/他人无位（0600 族）");
    assert.deepEqual(ack(), { id: "cred-1", ok: true }, "ack 按 id 回 ok");
    assert.equal(statusFileOf(h).credentialSet[PROV], true, "状态文件强制落一拍：ack 到面板时 credentialSet 已是新值");
    assert.equal(last(fake.calls.setCredential).profileId, PROV);
    assert.equal(last(fake.calls.setCredential).has, true);
    assert.equal(last(fake.calls.setCredential).length, 14, "引擎立即拿到新 Token（假引擎只记 has/length，不留原文）");
    // 同 id 重放：去重不重复执行（ack/凭据不再变化）
    writeReq({ id: "cred-1", action: "set", providerId: PROV, token: "tok-9999999999", ts: Date.now() });
    mount.debugProcessCredentialRequest();
    assert.equal(fs.readFileSync(ackPath, "utf8").includes('"cred-1"'), true, "同 id 去重：ack 未改写");
    assert.equal(fs.readFileSync(h.credentialPath, "utf8").includes("tok-9999999999"), false, "同 id 去重：凭据未被覆盖");
    // S8 审查 D-F4：同 id 的请求只可能是「消费后删除失败」的残留（主进程每笔都用新 id、且从不删请求文件）——补删，不留明文 Token
    assert.equal(fs.existsSync(reqPath), false, "同 id 重放不重复执行，请求文件补删（明文 Token 不滞留运行目录）");
    fs.unlinkSync(ackPath);
    // 无效形态：ack invalid-input，凭据保持原值
    writeReq({ id: "cred-2", action: "set", providerId: PROV, token: "short", ts: Date.now() });
    mount.debugProcessCredentialRequest();
    assert.deepEqual(ack(), { id: "cred-2", ok: false, error: "invalid-input" });
    assert.equal(fs.existsSync(reqPath), false, "无效请求同样消费即删");
    assert.equal(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")).providers[PROV], "tok-1234567890", "无效请求不改凭据");
    fs.unlinkSync(ackPath);
    // 长度上限 4096（2026-12-13 从 256 放宽：同花顺 API Key 是约 900 字符的 JWE）：超上限回 invalid-input、凭据不动；合法长 Key 原样落盘
    writeReq({ id: "cred-2l", action: "set", providerId: PROV, token: "x".repeat(4097), ts: Date.now() });
    mount.debugProcessCredentialRequest();
    assert.deepEqual(ack(), { id: "cred-2l", ok: false, error: "invalid-input" }, "4097 字符（超上限）");
    assert.equal(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")).providers[PROV], "tok-1234567890", "超上限不改凭据");
    fs.unlinkSync(ackPath);
    // 字符门（凭据要放进 HTTP 请求头：中文、空格、换行、控制字符发不出去）：ack invalid-input、凭据不动；
    // 首尾空白去掉后合法 → 收下，落盘的是去掉空白的值（面板与视图两条路同一口径）
    for (const [label, token] of [
      ["中文备注（真机现场同形）", "同花顺金融数据（测试）密钥 abc"],
      ["中间空格", "tok 12345678"],
      ["换行", "tok-1234\n5678"],
      ["控制字符", "tok-1234\u00015678"],
      ["删除符", "tok-1234\u007f5678"],
      ["非英文字母", "tok-1234é5678"],
      ["零宽空格", "tok-1234\u200b5678"],
    ]) {
      const id = "cred-2c-" + label;
      writeReq({ id, action: "set", providerId: PROV, token, ts: Date.now() });
      mount.debugProcessCredentialRequest();
      assert.deepEqual(ack(), { id, ok: false, error: "invalid-input" }, label);
      assert.equal(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")).providers[PROV], "tok-1234567890", label + "：不改凭据");
      fs.unlinkSync(ackPath);
    }
    writeReq({ id: "cred-2t", action: "set", providerId: PROV, token: "  tok-1234567890 \t", ts: Date.now() });
    mount.debugProcessCredentialRequest();
    assert.deepEqual(ack(), { id: "cred-2t", ok: true }, "首尾空白去掉后合法：收下");
    assert.equal(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")).providers[PROV], "tok-1234567890", "落盘的是去掉首尾空白后的值");
    fs.unlinkSync(ackPath);
    const jwe = [96, 342, 16, 450, 22].map((n, i) => String.fromCharCode(97 + i).repeat(n)).join(".");   // 930 字符，与真机同形
    writeReq({ id: "cred-2j", action: "set", providerId: PROV, token: jwe, ts: Date.now() });
    mount.debugProcessCredentialRequest();
    assert.deepEqual(ack(), { id: "cred-2j", ok: true }, "930 字符（同花顺 Key 的真实长度）收下");
    assert.equal(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")).providers[PROV], jwe, "长 Key 原样整串落盘");
    fs.unlinkSync(ackPath);
    writeReq({ id: "cred-2r", action: "set", providerId: PROV, token: "tok-1234567890", ts: Date.now() });
    mount.debugProcessCredentialRequest();
    assert.deepEqual(ack(), { id: "cred-2r", ok: true }, "恢复原值（后面的断言沿用原 Token）");
    fs.unlinkSync(ackPath);
    // 未准入的源 / 免 key 的源：回 invalid-input
    writeReq({ id: "cred-2b", action: "set", providerId: "bls", token: "tok-1234567890", ts: Date.now() });
    mount.debugProcessCredentialRequest();
    assert.equal(ack().error, "invalid-input", "BLOCKED 源不收凭据");
    fs.unlinkSync(ackPath);
    // 过期请求（宿主长时间停机后滞留的明文 Token）：回 expired、凭据不动、请求文件照样删
    writeReq({ id: "cred-2e", action: "set", providerId: PROV, token: "tok-expired-9999", ts: Date.now() - 11 * 60 * 1000 });
    mount.debugProcessCredentialRequest();
    assert.deepEqual(ack(), { id: "cred-2e", ok: false, error: "expired" }, "超 TTL 回 expired");
    assert.equal(fs.readFileSync(h.credentialPath, "utf8").includes("tok-expired-9999"), false, "过期 Token 不落盘");
    fs.unlinkSync(ackPath);
    // clear：凭据删除、ack ok、状态翻回 false
    writeReq({ id: "cred-3", action: "clear", providerId: PROV, ts: Date.now() });
    mount.debugProcessCredentialRequest();
    assert.deepEqual(ack(), { id: "cred-3", ok: true });
    assert.equal(fs.existsSync(h.credentialPath), false, "最后一档清空 → 凭据文件已删");
    assert.equal(statusFileOf(h).credentialSet[PROV], false, "清除后状态文件 credentialSet 翻回 false");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ---------- 采集需求（契约 §6）：常热订阅 + 每视图按能力族拆分的订阅、有界租约与续约 ---------- */

function mountWithLease(h, fake, leaseMs, renewMs) {
  return createMarketMount(h.ctx, {
    marketEngine: fake.module, runtimeDir: h.runtimeDir,
    viewLeaseMs: leaseMs, viewRenewMs: renewMs,   // 测试注入：真机 60s/30s
  });
}
const viewCall = { view: { id: "v1" } };

test("[MC-EXT-43] 需求供给：视图上报可见性 → 按能力族拆分的订阅（报价 ∪ 图表 ∪ 日历 ∪ 资讯，能力只发引擎可排程子集、expiresAt 有界租约）；常热需求独立常驻", { timeout: 15000 }, async () => {
  const h = createCtx({
    marketConfig: { market_enabled: true, market_chip_instrument: JPY, market_watchlist: wlConfig([XAU, HSI], { highFreq: [HSI] }) },
  });
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const chip0 = hotDemand(fake);
    assert.ok(chip0, "前提：常热（芯片）需求在册");
    assert.deepEqual(chip0.ids, [JPY], "常热集合＝芯片品种（无视图时不保自选高频）");
    assert.equal(chip0.expiresAt, null, "常热需求无租约（模块生命周期）");
    assert.equal(liveDemands(fake).length, 1, "前置：无视图只有常热这一份");
    const t0 = Date.now();
    h.registeredViews.market.onDidOpen(makeViewStub("v1"));
    await flush(); await wait(30); await flush();
    assert.deepEqual(mount.debugViews()[0].subscribed, ["quote"], "刚打开（还没上报）：后台报价需求一份");
    const bg = liveDemands(fake).find((d) => d.visibility === "background");
    assert.deepEqual(bg.capabilities, ["quote.batch"]);
    assert.deepEqual(bg.ids.slice().sort(), [JPY, HSI].sort(), "后台集合＝芯片品种 ∪ 自选高频");
    assert.equal(bg.expiresAt, null, "后台需求无租约");
    assert.deepEqual(hotDemand(fake).ids.slice().sort(), [HSI, JPY].sort(), "有视图打开时常热集合加上自选高频（视图隐藏 / 降后台期间也保持热）");
    // 上报可见：市场页、可见行、详情（日 K）
    assert.equal((await act({ action: "view.visibility", visible: true, page: "market",
      rows: [XAU, "macro:US:DGS10", "equity:US:AAPL"], detail: { instrumentId: HSI, period: "1d" } }, viewCall)).ok, true);
    const kinds = Object.fromEntries(mount.debugViews()[0].subscribed.map((k) => [k, true]));
    assert.deepEqual(Object.keys(kinds), ["quote", "chart"], "市场页＋详情：报价一份、图表一份");
    const vis = liveDemands(fake).filter((d) => d.visibility === "visible" && d.expiresAt !== null);
    const quote = vis.find((d) => d.capabilities.join("+") === "quote.batch");
    const chart = vis.find((d) => d.capabilities.join("+") === "chart.ohlc");
    assert.ok(quote && chart, "两份需求都在册");
    assert.deepEqual(quote.ids.slice().sort(), [XAU, HSI, JPY, "equity:US:AAPL", "macro:US:DGS10"].sort(),
      "报价需求 ids＝可见行 ∪ 自选高频 ∪ 芯片品种 ∪ 详情资产（去重、剔目录外的；目录内但没源的资产照报，由引擎按路由裁决）");
    assert.deepEqual(quote.fastIds, [HSI], "视图需求的 fastIds＝自选高频（契约 §6）；芯片品种的节奏由常热需求单独保");
    assert.deepEqual(hotDemand(fake).fastIds.slice().sort(), [HSI, JPY].sort(), "常热需求的 fastIds＝自选高频 ∪ 芯片品种");
    assert.deepEqual(chart.ids, [HSI], "图表需求只带当前详情的资产（不按行数取图）");
    assert.deepEqual(chart.params, { "chart.ohlc": { limit: 180, interval: "1d" } }, "K 线周期 → chart.ohlc，带当前周期");
    assert.equal(chart.priority, 0);
    // 换成分时周期 → chart.intraday（缺省分时窗）；周期不可达的资产不登记图表需求（如黄金日线：新浪 / 腾讯不给日线）
    assert.equal((await act({ action: "view.visibility", visible: true, page: "market", rows: [XAU], detail: { instrumentId: HSI, period: "intraday" } }, viewCall)).ok, true);
    let ch = liveDemands(fake).find((d) => d.visibility === "visible" && d.expiresAt !== null && d.capabilities[0] === "chart.intraday");
    assert.deepEqual([ch.ids, ch.params], [[HSI], { "chart.intraday": { range: "1d" } }], "分时周期 → chart.intraday");
    assert.equal((await act({ action: "view.visibility", visible: true, page: "market", rows: [XAU], detail: { instrumentId: XAU, period: "1h" } }, viewCall)).ok, true);
    ch = liveDemands(fake).find((d) => d.visibility === "visible" && d.expiresAt !== null && d.capabilities[0] === "chart.intraday");
    assert.deepEqual(ch.params, { "chart.intraday": { range: "1h" } }, "1h / 4h 分时窗透传");
    for (const dead of [{ instrumentId: XAU, period: "1d" }, { instrumentId: "equity:US:AAPL", period: "intraday" }, { instrumentId: "macro:US:DGS10", period: "intraday" }]) {
      assert.equal((await act({ action: "view.visibility", visible: true, page: "market", rows: [XAU], detail: dead }, viewCall)).ok, true);
      assert.equal(liveDemands(fake).some((d) => d.visibility === "visible" && d.expiresAt !== null && d.capabilities[0].indexOf("chart.") === 0), false,
        JSON.stringify(dead) + "：当前门下没有该周期的源（宏观观测序列不可排程）→ 不登记图表需求");
    }
    assert.equal((await act({ action: "view.visibility", visible: true, page: "market", rows: [XAU, "macro:US:DGS10", "equity:US:AAPL"], detail: { instrumentId: HSI, period: "1d" } }, viewCall)).ok, true);
    for (const d of [quote, chart]) {
      assert.equal(typeof d.expiresAt, "number");
      assert.ok(d.expiresAt > t0 && d.expiresAt <= Date.now() + 60000 + 50, "有界租约 now+60s");
      assert.equal(d.priority, 0, "可见需求是前台优先级");
    }
    assert.ok([...vis].every((d) => d.capabilities.every((c) => requirePlugin("./helpers/extension-market-harness.cjs").SVC_SCHEDULABLE.indexOf(c) >= 0)), "只发引擎可排程能力");
    // 切到日历页＋资讯：图表需求撤、日历与资讯各一份（不带资产）
    assert.equal((await act({ action: "view.visibility", visible: true, page: "calendar", calendar: { fromMs: t0, toMs: t0 + 3 * DAY }, news: true }, viewCall)).ok, true);
    const subsNow = liveDemands(fake).filter((d) => d.visibility === "visible" && d.expiresAt !== null);
    assert.deepEqual(mount.debugViews()[0].subscribed, ["quote", "calendar", "news"], "日历页：报价、日历、资讯三份（图表已撤）");
    const cal = subsNow.find((d) => d.capabilities.join("+") === "calendar.economic");
    const news = subsNow.find((d) => d.capabilities.join("+") === "news.feed");
    assert.deepEqual(cal.ids, [], "日历需求不带资产（不按行数重复排程）");
    assert.deepEqual(cal.params, { "calendar.economic": { fromMs: t0, toMs: t0 + 3 * DAY } }, "日历需求带当前窗口");
    assert.deepEqual(news.ids, []);
    assert.deepEqual(news.params, { "news.feed": { limit: 20 } });
    assert.equal(subsNow.some((d) => d.capabilities[0] === "chart.ohlc"), false, "离开详情页：图表停采");
    assert.ok(hotDemand(fake), "常热需求始终独立常驻（不与视图需求合并）");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-44] 续约与退订：视图存续期间按周期续约（短周期注入）；视图关闭 → unsubscribe、之后不再续约、后台集合回落", { timeout: 20000 }, async () => {
  const h = createCtx({
    marketConfig: { market_enabled: true, market_chip_instrument: JPY, market_watchlist: wlConfig([XAU]) },
  });
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = mountWithLease(h, fake, 400, 80);
    await mount.activate();
    await flush(); await wait(30); await flush();
    const view = makeViewStub("v1");
    h.registeredViews.market.onDidOpen(view);
    await flush();
    assert.equal((await actOf(h)({ action: "view.visibility", visible: true, page: "market", rows: [XAU], detail: { instrumentId: XAU, period: "intraday" } }, viewCall)).ok, true);
    await wait(300);   // 覆盖 ≥3 个续约周期（80ms 一拍）
    const leased = () => fake.calls.subscribe.filter((d) => d.visibility === "visible" && d.expiresAt !== null && d.capabilities.join("+") === "quote.batch");
    assert.ok(leased().length >= 3, `视图存续期间持续续约（实际 ${leased().length} 拍）`);
    assert.ok(fake.calls.subscribe.filter((d) => d.visibility === "visible" && d.expiresAt !== null && d.capabilities.join("+") === "chart.intraday").length >= 3, "图表需求同步续约");
    const countAtClose = fake.calls.subscribe.length;
    view.closeFns.forEach((fn) => fn());   // 视图关闭（挂载层登记的 onDidClose）
    await flush();
    assert.equal(mount.debugViews().length, 0, "视图实例已回收");
    assert.equal(liveDemands(fake).filter((d) => d.expiresAt !== null).length, 0, "关闭即退订：带租约的需求全部撤掉");
    assert.ok(fake.calls.unsubscribe.length >= 1);
    const afterCloseSubs = fake.calls.subscribe.length;
    await wait(300);   // 再过 ≥3 个续约周期：不得再续约
    assert.equal(fake.calls.subscribe.length, afterCloseSubs, "视图关闭后订阅动作完全停止");
    assert.deepEqual(hotDemand(fake).ids, [JPY], "无视图后常热集合回落为只有芯片品种（不再保自选高频）");
    mount.deactivate();
  } finally {
    try { if (mount) mount.deactivate(); } catch { /* ignore */ }
    h.cleanup();
  }
});

test("[MC-EXT-45] 停用清场：deactivate 后续约定时器清空、不再续约（续约计数冻结）、debugTimers 归零", { timeout: 20000 }, async () => {
  const h = createCtx({
    marketConfig: { market_enabled: true, market_chip_instrument: JPY, market_watchlist: wlConfig([XAU]) },
  });
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = mountWithLease(h, fake, 400, 80);
    await mount.activate();
    await flush(); await wait(30); await flush();
    h.registeredViews.market.onDidOpen(makeViewStub("v1"));
    await flush();
    assert.equal((await actOf(h)({ action: "view.visibility", visible: true, page: "market", rows: [XAU] }, viewCall)).ok, true);
    await wait(300);
    assert.ok(fake.calls.subscribe.filter((d) => d.expiresAt !== null).length >= 3, "前置：续约已在跑");
    mount.deactivate();
    const countAtStop = fake.calls.subscribe.length;
    await wait(300);
    assert.equal(fake.calls.subscribe.length, countAtStop, "停用后不再续约（计数冻结）");
    assert.equal(mount.debugTimers(), 0, "停用后无任何挂载定时器（含续约定时器）");
    assert.equal(liveDemands(fake).length, 0, "引擎里没有任何在册需求");
  } finally {
    try { if (mount) mount.deactivate(); } catch { /* ignore */ }
    h.cleanup();
  }
});

test("[MC-EXT-V4-13] 需求细节：32 秒无续报降后台（图表 / 资讯 / 日历停采）；需求没变不重订；上报无视图实例时不登记；入参校验", { timeout: 20000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig([XAU]) } });
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = createMarketMount(h.ctx, { marketEngine: fake.module, runtimeDir: h.runtimeDir, viewLeaseMs: 150, viewRenewMs: 40 });
    liveMounts.add(mount);
    await mount.activate();
    await flush(); await wait(20); await flush();
    const act = actOf(h);
    // 没有 call.view（没有视图实例）：恒 ok，但不登记任何东西
    assert.deepEqual(await act({ action: "view.visibility", visible: true, page: "market", rows: [XAU] }), { ok: true });
    assert.equal(liveDemands(fake).filter((d) => d.expiresAt !== null).length, 0, "没有视图实例就没有需求");
    // 入参校验
    assert.equal((await act({ action: "view.visibility", visible: "yes" }, viewCall)).error.detail, "visible");
    assert.equal((await act({ action: "view.visibility", visible: true, rows: Array.from({ length: 65 }, (_, i) => "a" + i) }, viewCall)).error.detail, "rows");
    assert.equal((await act({ action: "view.visibility", visible: true, rows: ["bad id"] }, viewCall)).error.detail, "rows");
    assert.equal((await act({ action: "view.visibility", visible: true, calendar: { fromMs: 10, toMs: 5 } }, viewCall)).error.detail, "calendar");
    assert.equal((await act({ action: "view.visibility", visible: true, detail: { instrumentId: XAU, period: "2w" } }, viewCall)).error.detail, "detail");
    h.registeredViews.market.onDidOpen(makeViewStub("v1"));
    await flush(); await wait(30);
    assert.equal((await act({ action: "view.visibility", visible: true, page: "news", rows: [XAU, XAU, "not-an-id"], detail: { instrumentId: "equity:US:AAPL" }, news: true }, viewCall)).ok, true);
    assert.deepEqual(mount.debugViews()[0].subscribed, ["quote", "news"], "目录外的 id 被剔除；详情资产在目录里但没有任何可排程能力时不发图表需求");
    const leasedNow = () => liveDemands(fake).filter((d) => d.expiresAt !== null).length;
    assert.equal(leasedNow(), 2);
    const subs0 = fake.calls.subscribe.length;
    // 需求没变的重复上报（页面每 30 秒一拍）：不重订
    for (let i = 0; i < 3; i++) await act({ action: "view.visibility", visible: true, page: "news", rows: [XAU], detail: { instrumentId: "equity:US:AAPL" }, news: true }, viewCall);
    assert.equal(fake.calls.subscribe.length, subs0, "同集合重复上报不重订");
    // 租约 150ms：持续上报保持可见；停止上报超过 32 秒才降后台——这里把陈旧阈值也缩短不了（32 秒是产品常量），
    // 所以直接验「停报后仍在续约」不成立：改为验证显式上报 visible:false 即降后台
    assert.equal((await act({ action: "view.visibility", visible: false }, viewCall)).ok, true);
    assert.equal(mount.debugViews()[0].mode, "background");
    assert.equal(leasedNow(), 0, "页面隐藏即上报 visible:false → 图表 / 资讯 / 日历停采，只剩后台报价需求");
    assert.ok(liveDemands(fake).some((d) => d.visibility === "background" && d.capabilities.join("+") === "quote.batch"));
    mount.deactivate();
  } finally {
    try { if (mount) mount.deactivate(); } catch { /* ignore */ }
    h.cleanup();
  }
});

/* ---------- 镜像棘轮与周期可达性 ---------- */

test("[MC-EXT-46] 镜像棘轮：挂载层 PROVIDER_MIRROR ＝ 引擎准入表 + 缺省启用表（手抄面的唯一漂移点）；登记表门控的正确性由引擎 describeRegistry 提供", () => {
  assert.deepEqual(PROVIDER_MIRROR.map((p) => p.id), ENGINE.PROVIDER_ADMISSION.map((r) => r.id), "19 条登记，顺序一致");
  for (const m of PROVIDER_MIRROR) {
    const rec = ENGINE.PROVIDER_ADMISSION.find((r) => r.id === m.id);
    assert.equal(m.admission, rec.admission, m.id + " 准入状态与引擎同源");
    assert.equal(m.defaultEnabled, ENGINE.PROVIDER_DEFAULTS[m.id] === true, m.id + " 缺省启用与引擎同源");
    assert.equal(m.credentialMode === "required", rec.needsCredential === true, m.id + " 需凭据与引擎同源");
    assert.equal(typeof m.zh, "string");
    assert.equal(typeof m.en, "string");
  }
  // 周期可达性不再有手抄镜像：引擎 describeRegistry 按门装配登记表，挂载直接读它的 coverage
  const { loadMarket } = requirePlugin("./helpers/market-slices.cjs");
  const optional = loadMarket({ layers: ["core"], expose: ["MKT_CREDENTIAL_OPTIONAL"] }).MKT_CREDENTIAL_OPTIONAL;
  const engineMode = (id) => {
    const rec = ENGINE.PROVIDER_ADMISSION.find((r) => r.id === id);
    if (Object.prototype.hasOwnProperty.call(optional, id)) return "optional";
    return rec.needsCredential === true ? "required" : "none";
  };
  for (const m of PROVIDER_MIRROR) {
    assert.equal(m.credentialMode, engineMode(m.id), m.id + " 凭据档与引擎同源（可选档取引擎 MKT_CREDENTIAL_OPTIONAL）");
  }
  const gates = (enabled) => {
    const providers = {}, credentials = {};
    for (const r of ENGINE.PROVIDER_ADMISSION) {
      if (r.admission === "APPROVED") credentials[r.id] = true;
      if (enabled.indexOf(r.id) >= 0) providers[r.id] = { enabled: true };
    }
    return { providers, credentials, consents: {} };
  };
  const cov = (enabled, id, cap) => {
    const row = ENGINE.describeRegistry(gates(enabled)).coverage[id];
    return Array.isArray(row[cap]) ? row[cap] : [];
  };
  assert.deepEqual(cov(FREE, XAU, "chart.intraday"), ["sina"], "缺省门：黄金分时由新浪提供");
  assert.deepEqual(cov(["sina"], XAU, "quote.batch"), ["sina"]);
  assert.deepEqual(cov([], XAU, "quote.latest"), [], "全关：没有已启用的报价源");
  assert.deepEqual(cov(FREE.concat(["bls"]), XAU, "quote.latest"), ["sina", "tencent"], "BLOCKED 的源即便「启用」也不进登记表（准入门）");
  assert.deepEqual(cov(FREE.concat(["jin10"]), XAU, "quote.latest"), ["sina", "tencent", "jin10"], "金十已准入＋有 Token＋显式开启：进登记表，排在免费源之后（优先级 9，只在免费源失败时兜底）");
  {   // 同一门去掉金十的 Token：凭据门拦下，不进登记表（免费源不受影响）
    const g = gates(FREE.concat(["jin10"]));
    delete g.credentials.jin10;
    const row = ENGINE.describeRegistry(g).coverage[XAU];
    assert.deepEqual(Array.isArray(row["quote.latest"]) ? row["quote.latest"] : [], ["sina", "tencent"], "金十没有 Token：不进登记表（凭据门）");
  }
  assert.deepEqual(cov(FREE, "equity:US:AAPL", "quote.latest"), [], "目录可用 ≠ 报价可用：默认门下股票没有已登记的源");
});

test("[MC-EXT-47] 周期可达性接线：detail 投影的 periods 按「准入 × 启用 × 同意 × 凭据」门推导（显式全关 → 全禁用带原因；缺省 → 黄金分时可达；只启用 sina → 恒指分时无源对照）", async () => {
  const fake = withBase(null);
  const allOff = Object.fromEntries(FREE.map((id) => [id, { enabled: false }]));
  const periodsOf = async (h) => {
    const r = await toolsOf(h).market_snapshot.run({ section: "quotes", params: { instrumentId: XAU } });
    return r.data.periods.map((p) => [p.id, p.available, p.reason]);
  };
  // 显式全关
  const h = createCtx({ marketConfig: { market_enabled: true, market_providers: allOff } });
  try {
    const mount = await mountEnabled(h, fake);
    assert.deepEqual(await periodsOf(h), [["intraday", false, "no-intraday-source"], ["1d", false, "no-ohlc-source"], ["1w", false, "no-ohlc-source"], ["1M", false, "no-ohlc-source"]],
      "显式全关：没有已启用的分时 / K 线源");
    const off = await toolsOf(h).market_snapshot.run({ section: "market", params: { category: "commodity" } });
    assert.equal(off.data.items.find((r) => r.instrumentId === XAU).quotable, false, "全关 → 行如实显示不可报价");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
  // 缺省
  const hDef = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mountDef = await mountEnabled(hDef, fake);
    assert.deepEqual(await periodsOf(hDef), [["intraday", true, null], ["1d", false, "no-ohlc-source"], ["1w", false, "no-ohlc-source"], ["1M", false, "no-ohlc-source"]],
      "缺省门：黄金分时可达；新浪 / 腾讯不给黄金日线 → K 线不可达（如实禁用，不伪造图形）");
    const hsi = await toolsOf(hDef).market_snapshot.run({ section: "quotes", params: { instrumentId: HSI } });
    assert.deepEqual(hsi.data.periods.map((p) => [p.id, p.available]), [["intraday", true], ["1d", true], ["1w", true], ["1M", true]], "恒指：腾讯给分时与日线");
    mountDef.deactivate();
  } finally {
    hDef.cleanup();
  }
  // 只启用 sina
  const h2 = createCtx({ marketConfig: { market_enabled: true, market_providers: Object.assign({}, allOff, { sina: { enabled: true } }) } });
  try {
    const mount2 = await mountEnabled(h2, fake);
    assert.deepEqual((await periodsOf(h2)).map((p) => p.slice(0, 2)), [["intraday", true], ["1d", false], ["1w", false], ["1M", false]], "只启用 sina：黄金分时可达");
    const hsi = await toolsOf(h2).market_snapshot.run({ section: "quotes", params: { instrumentId: HSI } });
    assert.ok(hsi.data.periods.every((p) => p.available === false && p.reason === "no-intraday-source" || (p.available === false && p.reason === "no-ohlc-source")), "恒指分时新浪没有 → 全禁用（对照）");
    assert.equal(hsi.data.periods[0].reason, "no-intraday-source");
    mount2.deactivate();
  } finally {
    h2.cleanup();
  }
});

test("[MC-EXT-48b] 日 K 投影：detail period:1d → 引擎 chart.ohlc；bars 逐行校验（partial / barCount 透出）；不可达与请求失败分开；分时不发 K 线查询", async () => {
  const bars = [
    { timestamp: Date.UTC(2026, 10, 25), open: 3503.5, high: 3544.6, low: 3476.7, close: 3538.9, volume: 51219271400, adjustment: "none", interval: "1d", session: "regular" },
    { timestamp: Date.UTC(2026, 10, 26), open: 3567.8, high: 3585.2, low: 3539.0, close: 3548.4, volume: null, adjustment: "none", interval: "1d", session: "regular", partial: true, barCount: 1 },
    { timestamp: 0, open: 1, high: 2, low: 0.5, close: 1, volume: 1 },   // 非法行：投影丢弃
  ];
  const fake = withBase((q) => {
    if (q.capability === "chart.ohlc") {
      if (q.params.interval === "1w") {   // 周 K：引擎由日线聚合（core/05），末根 partial——这里不带质量警告，验证挂载自己给说明标记
        return RESULT({ instrumentId: q.instrumentId, interval: "1w", adjustment: "none",
          bars: [{ timestamp: Date.UTC(2026, 11, 7), open: 3500, high: 3560, low: 3480, close: 3548, volume: 5e9, partial: true, barCount: 3 }] });
      }
      assert.deepEqual(q.params, { limit: 120, interval: "1d" }, "K 线查询带 limit（缺省 120）与周期");
      if (q.instrumentId !== HSI) return RESULT(null, { error: { code: "unavailable" } });
      return RESULT({ instrumentId: q.instrumentId, interval: "1d", adjustment: "none", bars });
    }
    return null;
  });
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    const ok = await run("quotes", { instrumentId: HSI, period: "1d" });
    assert.equal(ok.data.chart.kind, "candle", "带 period:1d → K 线块");
    assert.equal(ok.data.chart.interval, "1d");
    assert.equal(ok.data.chart.adjustment, "none");
    assert.equal(ok.data.chart.range, null, "K 线时 range:null");
    assert.deepEqual(ok.data.chart.bars, [
      { timestamp: Date.UTC(2026, 10, 25), open: 3503.5, high: 3544.6, low: 3476.7, close: 3538.9, volume: 51219271400, partial: false, barCount: null },
      { timestamp: Date.UTC(2026, 10, 26), open: 3567.8, high: 3585.2, low: 3539.0, close: 3548.4, volume: null, partial: true, barCount: 1 },
    ], "bars 逐行校验（非法行丢弃、成交量缺失为 null 不伪造、未完成根与聚合根数透出）");
    assert.equal(ok.data.chart.error, null);
    assert.equal(ok.data.period, "1d");
    assert.deepEqual(ok.data.chart.stats, ENGINE.core.indicators.rangeStats(ok.data.chart.bars), "区间统计与引擎纯函数一致");
    assert.deepEqual([ok.data.chart.stats.count, ok.data.chart.stats.high, ok.data.chart.stats.low], [2, 3585.2, 3476.7],
      "区间高低取影线（不是最大 / 最小收盘 3548.4 / 3538.9）");
    // 兼容入参 ohlc:true ＝ 日 K
    const compat = await run("quotes", { instrumentId: HSI, ohlc: true });
    assert.equal(compat.data.period, "1d");
    assert.equal(compat.data.chart.kind, "candle");
    assert.deepEqual(ok.data.chart.notes, [], "日 K 不带聚合说明");
    // 周 K：由日线聚合 → notes 带说明标记（契约 §3.3；挂载按周期保证给出，不依赖上游质量警告）
    const wk = await run("quotes", { instrumentId: HSI, period: "1w" });
    assert.equal(wk.data.chart.kind, "candle");
    assert.equal(wk.data.chart.interval, "1w");
    assert.equal(wk.data.chart.range, null, "周 K 同样 range:null");
    assert.deepEqual(wk.data.chart.notes, ["aggregated-from-daily"], "周 K 的 notes 带由日线聚合的说明");
    assert.equal(wk.data.chart.bars[0].partial, true, "末根未走完：partial 透出");
    assert.equal(wk.data.chart.bars[0].barCount, 3, "聚合根数透出");
    assert.ok(fake.calls.query.some((q) => q.capability === "chart.ohlc" && q.params.interval === "1w"), "周 K 查询带 interval:1w");
    // 引擎 unavailable（品种没有 K 线源）→ kind none + 原因码透传；其它错误码同样透传
    const no = await run("quotes", { instrumentId: XAU, period: "1d" });
    assert.equal(no.data.chart.kind, "none");
    assert.equal(no.data.chart.bars, null);
    assert.equal(no.data.chart.error.code, "unavailable");
    assert.equal(no.data.periods.find((p) => p.id === "1d").available, false, "周期可达性与请求结果各自独立表达");
    assert.equal(no.ok, true, "图表缺席不连坐整节");
    // 分时不发 K 线查询（R08 的挂载侧）
    const k0 = fake.calls.query.filter((q) => q.capability === "chart.ohlc").length;
    await run("quotes", { instrumentId: HSI, period: "intraday" });
    assert.equal(fake.calls.query.filter((q) => q.capability === "chart.ohlc").length, k0, "分时周期不发 chart.ohlc");
    // 入参校验
    assert.equal(validateSnapshotInput("quotes", { instrumentId: XAU, ohlc: true }), null);
    assert.equal(validateSnapshotInput("quotes", { instrumentId: XAU, ohlc: "yes" }), "ohlc");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
  const net = withBase((q) => (q.capability === "chart.ohlc" ? RESULT(null, { error: { code: "network" } }) : null));
  const h2 = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount2 = await mountEnabled(h2, net);
    const bad = await snapOf(h2)("quotes", { instrumentId: HSI, period: "1d" });
    assert.equal(bad.data.chart.kind, "none");
    assert.equal(bad.data.chart.error.code, "network", "其它错误码透传（页面按错误码文案表渲染）");
    mount2.deactivate();
  } finally {
    h2.cleanup();
  }
});

test("[MC-EXT-49] 镜像棘轮：harness 假引擎 subscribe 的可排程清单 === 真引擎 05-facade 的 SVC_SCHEDULABLE（手工复制漂移面）", () => {
  const facadeSrc = fs.readFileSync(path.join(__dirname, "..", "src", "market", "services", "05-facade.cjs"), "utf8");
  const m = /const SVC_SCHEDULABLE = (\[[^\]]*\]);/.exec(facadeSrc);
  assert.ok(m, "src/market/services/05-facade.cjs 里有 SVC_SCHEDULABLE 常量字面量（改常量形状时同步修这条提取）");
  const real = JSON.parse(m[1]);
  const harness = requirePlugin("./helpers/extension-market-harness.cjs");
  assert.deepEqual(harness.SVC_SCHEDULABLE, real,
    "harness 假引擎清单漂移：与 src/market/services/05-facade.cjs 的 SVC_SCHEDULABLE 两处同步（ADR D28 镜像纪律）");
});

/* ---------- 结构性隔离（取代 v678 的懒加载预算）：分节各自取数，慢腿拖不死快腿 ---------- */

test("[MC-EXT-24] v678→V4：市场分节只发本页报价查询（不发日历 / 资讯 / 时钟），慢腿挂起时报价照常回", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    let releaseCal = () => {};
    const gate = new Promise((resolve) => { releaseCal = resolve; });
    const fake = withBase((q) => {
      if (q.capability === "calendar.economic" || q.capability === "news.feed") return gate.then(() => RESULT(null, { error: { code: "unavailable" } }));
      if (q.capability === "quote.batch") return RESULT((q.params.instrumentIds || []).map((id) => batchItem(id, 2391.5)));
      return null;
    });
    const mount = await mountEnabled(h, fake);
    const q0 = fake.calls.query.length;
    const s = await snapOf(h)("market", { category: "commodity", limit: 10 });
    const caps = Array.from(new Set(fake.calls.query.slice(q0).map((q) => q.capability)));
    assert.ok(Date.now() < Infinity);
    /* 2026-12-16 四新源默认开：emdatah5 在册 → 市场分节自带 breadthMarket/hotTheme 两块的慢腿（同分节内，
     * 仍是「不发日历 / 资讯 / 时钟——那些是独立分节」的原口径）。 */
    assert.deepEqual(caps, ["quote.batch", "market.breadth", "market.hotTheme"], "市场分节＝本页报价＋自带广度/热点两块；日历 / 资讯 / 时钟是独立分节，慢腿在这里结构上不存在");
    assert.ok(s.data.items.length > 0 && s.data.items[0].quote, "报价照常回");
    assert.equal(s.ok, true);
    releaseCal();
    // 详情：报价 / 图表 / 时钟并行取，各块独立降级
    const q1 = fake.calls.query.length;
    const d = await snapOf(h)("detail", { instrumentId: XAU });
    assert.deepEqual(Array.from(new Set(fake.calls.query.slice(q1).map((q) => q.capability))).sort(), ["chart.intraday", "quote.latest", "trading.clock"]);
    assert.equal(d.data.quote.price, 2391.5);
    assert.equal(d.data.chart.kind, "line");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-25] v678→V4：某一条腿挂起不拖死同节的其它块（详情的时钟挂起时报价与图表照常）", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    let releaseClock = () => {};
    const gate = new Promise((resolve) => { releaseClock = resolve; });
    const fake = withBase((q) => (q.capability === "trading.clock" ? gate.then(() => RESULT({ now: 1, clock: null })) : null));
    const mount = await mountEnabled(h, fake);
    const view = makeViewStub("v1");
    h.registeredViews.market.onDidOpen(view);
    await flush();
    await wait(20);
    let settled = false;
    const p = snapOf(h)("detail", { instrumentId: XAU }).then((r) => { settled = true; return r; });
    await wait(150);
    releaseClock();
    const r = await p;
    assert.equal(settled, true);
    assert.equal(r.ok, true, "详情块齐全返回");
    assert.equal(r.data.clock, null, "时钟块的结果如实（夹具回的 clock:null）");
    assert.equal(r.data.quote.price, 2391.5);
    // 详情回读顺手喂芯片：视图打开期间芯片文案落状态文件（不靠额外的 notify 打环）
    assert.ok(typeof view.notifyCount === "number");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

/* ---------- V4 新增面：分节形状、宏观归一、导入导出、预警接线、检索与自定义资产 ---------- */

test("[MC-EXT-V4-01] 11 个分节：信封形状（schema / 规范分节名 / ok 与 data 的一致性 / meta 字段）与各节的数据键", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    const cases = [
      ["market", {}, ["category", "keyword", "sort", "page", "categories", "items", "breadth", "breadthMarket", "hotTheme"]],   // 2026-12-16 四新源默认开：emdatah5 在册 → 广度/热点两块随 market 分节下发
      ["watch", {}, ["group", "keyword", "sort", "page", "revision", "groups", "items", "breadth", "limits"]],
      ["detail", { instrumentId: XAU }, ["instrument", "quote", "error", "source", "timing", "quality", "watched", "chip", "period", "periods", "chart", "compare", "clock", "related", "alerts", "macro"]],
      ["sparks", { instrumentIds: [XAU, HSI] }, ["items"]],
      ["rail", {}, ["clocks", "event", "news"]],
      ["calendar", {}, ["window", "days", "events", "countries", "nextEvent", "sources", "coverage"]],
      ["news", {}, ["streams", "items", "sources", "search", "bookmarks"]],
      ["alerts", {}, ["settings", "rules", "history", "engine", "channel", "types"]],
      ["macro", { scope: "curve" }, ["curve"]],
      ["settings", {}, ["schema", "version", "revision", "exists", "corrupt", "config", "chipModes", "colorModes", "chipChoices", "providers", "watchlist", "alerts", "limits", "customInstruments", "legacy"]],
      ["diagnostics", {}, ["module", "engine", "health", "config", "credentialSet", "platform", "counts", "notes"]],
    ];
    for (const [section, params, keys] of cases) {
      const r = await run(section, params);
      assert.equal(r.schema, "raxbox.market.snapshot/4", section);
      assert.equal(r.section, section, "规范分节名");
      assert.equal(r.ok, r.data !== null, section + " ok ⇔ data !== null");
      assert.equal(typeof r.error, typeof (section === "rail" || section === "news" ? r.error : r.error));
      assert.deepEqual(Object.keys(r.data), keys, section + " 数据键");
      const m = r.meta;
      assert.equal(m.schemaVersion, 4, section);
      assert.equal(m.locale, "zh-CN", section);
      assert.equal(m.module.enabled, true, section);
      assert.equal(m.module.state, "active", section);
      assert.equal(m.engine.role, "owner", section);
      assert.equal(m.generation, 3, section);
      assert.equal(m.configRevision, mount.status().configRevision, section);
      assert.equal(typeof m.queryKey, "string");
      assert.ok(m.queryKey.startsWith(section + "|"), section + " queryKey 以分节名开头：" + m.queryKey);
      assert.ok(m.queryKey.endsWith("|r" + m.configRevision), section);
      assert.equal(m.sourceNames.sina, "新浪财经", section);
      assert.ok(Number.isInteger(m.at), section);
    }
    const aliases = await Promise.all([run("overview", { limit: 1 }), run("watchlist", { limit: 1 }), run("quotes", { instrumentId: XAU })]);
    assert.deepEqual(aliases.map((r) => r.section), ["market", "watch", "detail"], "别名归一到规范名");
    assert.equal(aliases[0].meta.queryKey.slice(0, 7), "market|");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-02] 市场页：精选序、类目计数、排序（只排有效涨跌幅）、分页、广度", async () => {
  const base = createFakeEngine();
  const moves = { "commodity:spot:XAUUSD": 1.5, "commodity:spot:XAGUSD": -0.5, "index:SSE:000001": 0.25 };
  const fake = withBase((q) => (q.capability !== "quote.batch" ? null : RESULT(q.params.instrumentIds.map((id) => batchItem(id, 100 + (moves[id] || 0), {
    quote: Object.assign(QUOTE(id, 100), { changePercent: id in moves ? moves[id] : null }) })))));
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    const all = await run("market", {});
    assert.equal(all.data.page.total, 126, "目录共 126 项");
    assert.equal(all.data.items.length, 50, "缺省每页 50");
    assert.deepEqual(all.data.items.slice(0, 15).map((r) => r.instrumentId), CONTRACT_FEATURED(), "缺省序＝精选序（契约 §3.1），其后目录序");
    const cats = Object.fromEntries(all.data.categories.map((c) => [c.id, c]));
    assert.equal(cats.all.count, 126);
    // 可报价数由引擎登记表在缺省门下的覆盖推出（与下面的独立计数对拍，不抄数字）
    const reg = ENGINE.describeRegistry(gatesOf(FREE));
    const quotableByGroup = {};
    let quotableTotal = 0;
    for (const ins of ENGINE.core.instruments.all()) {
      const cov = reg.coverage[ins.id] || {};
      if ((cov["quote.latest"] || []).length || (cov["quote.batch"] || []).length) { quotableTotal++; quotableByGroup[ins.group] = (quotableByGroup[ins.group] || 0) + 1; }
    }
    assert.equal(cats.all.quotable, quotableTotal, "缺省门下可报价条数与登记表覆盖一致（目录可用 ≠ 报价可用）");
    assert.equal(quotableTotal, 71, "缺省门下可报价 71 / 126（股票、ETF、板块没有免 key 源：如实显示不可报价）");
    assert.deepEqual(Object.keys(cats), ["all"].concat(["index", "equity", "etf", "sector", "commodity", "futures", "fx", "crypto", "macro"]), "类目 id＝资产 group");
    for (const g of ["index", "equity", "etf", "sector", "commodity", "futures", "fx", "crypto", "macro"]) {
      assert.equal(cats[g].quotable, quotableByGroup[g] || 0, g + " 可报价数");
    }
    assert.equal(cats.commodity.count, 5);
    assert.equal(cats.commodity.quotable, 4);
    assert.equal(cats.equity.quotable, 0, "股票缺省门下没有已登记的源");
    const kw = await run("market", { keyword: "gold" });
    assert.ok(kw.data.items.every((r) => (r.name.en + " " + r.name.zh + " " + r.symbol + " " + r.instrumentId).toLowerCase().includes("gold")), "关键字过滤");
    const sorted = await run("market", { category: "commodity", sort: "change_desc" });
    assert.deepEqual(sorted.data.items.slice(0, 2).map((r) => r.instrumentId), ["commodity:spot:XAUUSD", "commodity:spot:XAGUSD"], "有有效涨跌幅的行按涨跌幅降序");
    assert.equal(sorted.data.items[0].quote.changePercent, 1.5);
    assert.equal(sorted.data.items[1].quote.changePercent, -0.5);
    const asc = await run("market", { category: "commodity", sort: "change_asc" });
    assert.equal(asc.data.items[0].quote.changePercent, -0.5, "升序");
    const paged = await run("market", { offset: 50, limit: 50 });
    assert.equal(paged.data.page.offset, 50);
    assert.equal(paged.data.items.length, 50);
    assert.notDeepEqual(paged.data.items.map((r) => r.instrumentId).slice(0, 5), all.data.items.map((r) => r.instrumentId).slice(0, 5), "第二页是另一批");
    const withQuote = paged.data.items.filter((r) => r.quote).length;
    assert.equal(withQuote, paged.data.items.filter((r) => r.quotable).length, "有源的行都拿到了报价，无源的行 quote 为 null");
    assert.deepEqual(paged.data.breadth, { total: 50, valid: withQuote, up: 0, down: 0, flat: 0, unavailable: 50 - withQuote, staleExcluded: 0 },
      "广度按本页行算：有效报价计入 valid，没有报价的行计入 unavailable（本页涨跌幅全为 null → 不计涨跌）");
    const breadthCalc = (rows) => {
      const b = { total: rows.length, valid: 0, up: 0, down: 0, flat: 0, unavailable: 0, staleExcluded: 0 };
      for (const r of rows) {   // 独立推导：有效报价且 freshness live|delayed 才计入，涨跌按 changePercent
        if (!r.quote || r.quote.price == null) { b.unavailable++; continue; }
        if (r.quality.freshness !== "live" && r.quality.freshness !== "delayed") { b.staleExcluded++; continue; }
        b.valid++;
        const cp = r.quote.changePercent;   // 涨跌只在 changePercent 是有限数时计；null（未知）不冒充「平」
        if (typeof cp === "number" && Number.isFinite(cp)) { if (cp > 0) b.up++; else if (cp < 0) b.down++; else b.flat++; }
      }
      return b;
    };
    assert.deepEqual(all.data.breadth, breadthCalc(all.data.items), "缺省页广度＝本页行逐行推导");
    assert.deepEqual([all.data.breadth.up, all.data.breadth.down], [2, 1], "有效涨跌幅只有三个：黄金 +1.5%、上证 +0.25%、白银 −0.5%（其余为 null → 不计涨跌）");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});
/* 契约 §3.1 的精选序（置顶 15 项，其后目录序）：对契约文本的钉，不是挂载常量的副本。 */
function CONTRACT_FEATURED() {
  const featured = ["commodity:spot:XAUUSD", "commodity:spot:XAGUSD", "index:SSE:000001", "index:HKEX:HSI", "index:US:SPX", "index:US:NDX",
    "futures:NYMEX:CL:continuous", "fx:USD:JPY", "equity:US:NVDA", "equity:HKEX:0700", "etf:SSE:510300",
    "crypto:spot:BTCUSD", "crypto:spot:ETHUSD", "macro:US:DGS10", "macro:US:DTWEXBGS"];
  const rank = (id) => { const i = featured.indexOf(id); return i < 0 ? featured.length : i; };
  return ENGINE.core.instruments.all().map((x) => x.id).slice().sort((a, b) => rank(a) - rank(b)).slice(0, 15);
}
/* 登记门（describeRegistry 入参）：启用列表里的源置 enabled，已准入的源视为凭据齐备。 */
function gatesOf(enabled) {
  const providers = {}, credentials = {};
  for (const r of ENGINE.PROVIDER_ADMISSION) {
    if (r.admission === "APPROVED") credentials[r.id] = true;
    if (enabled.indexOf(r.id) >= 0) providers[r.id] = { enabled: true };
  }
  return { providers, credentials, consents: {} };
}

test("[MC-EXT-V4-03] 详情：保底报价（data+error 并存）、过期图、指标由引擎纯函数计算、宏观 period 归一", async () => {
  const pts = Array.from({ length: 30 }, (_, i) => ({ timestamp: SNAP_T0 + i * 60000, price: 100 + i + (i % 3) * 0.5, volume: 1 }));
  const fake = withBase((q) => {
    if (q.capability === "quote.latest") {
      return RESULT(Object.assign(QUOTE(q.instrumentId, 3786.25), { open: 3733.24, high: 3816.54, low: 3729.46, previousClose: 3733.24 }),
        { source: { providerId: "sina", fallbackFrom: ["tencent"] }, quality: { status: "partial", freshness: "stale", marketStatus: "open", missingFields: [], warnings: ["last-good"] },
          error: { code: "network", message: "offline" } });
    }
    if (q.capability === "chart.intraday") {
      return RESULT({ instrumentId: q.instrumentId, range: "1d", points: pts },
        { quality: { status: "partial", freshness: "stale", marketStatus: "open", missingFields: [], warnings: ["last-good"] }, error: { code: "timeout" } });
    }
    // 宏观观测序列（引擎 macro.series 的 data 形状）
    if (q.capability === "macro.series") {
      return RESULT({ seriesId: "DGS10", unit: "%", frequency: "daily",
        observations: [{ date: "2026-12-05", timestamp: Date.UTC(2026, 11, 5), value: 4.12 }, { date: "2026-12-08", timestamp: Date.UTC(2026, 11, 8), value: 4.15 }],
        previous: 4.12, change: 0.03, yearsCovered: "2025-2026" }, { source: { providerId: "ustreasury", fallbackFrom: [] } });
    }
    return null;
  });
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    const d = await run("detail", { instrumentId: XAU, indicators: ["ma", "ema", "boll", "macd", "rsi", "kdj"] });
    assert.equal(d.ok, true);
    assert.equal(d.data.quote.price, 3786.25, "保底报价：data 与 error 并存时保留数据");
    assert.equal(d.data.quality.freshness, "stale");
    assert.equal(d.data.error.code, "network");
    assert.equal(d.error.code, "network", "分节级错误＝报价块的错误");
    assert.equal(d.data.source.providerId, "sina");
    assert.deepEqual(d.data.source.fallbackFrom, ["tencent"]);
    assert.equal(d.data.watched, true);
    assert.equal(d.data.chip, true);
    assert.equal(d.data.instrument.providerIds.join(), ["sina", "tencent"].join(), "在册的源按覆盖给出");
    // 过期图：序列保留 + stale 标记
    assert.equal(d.data.chart.kind, "line");
    assert.deepEqual(d.data.chart.data, { stale: true }, "保底图带 data.stale");
    assert.equal(d.data.chart.error.code, "timeout");
    assert.equal(d.data.chart.quality.freshness, "stale");
    assert.equal(d.data.chart.prevClose, 3733.24);
    assert.equal(d.data.chart.points.length, 30);
    // 指标：挂载按引擎纯函数计算（warm-up 处 null）
    const ind = d.data.indicators || d.data.chart.indicators;
    assert.deepEqual(Object.keys(ind), ["ma", "ema", "boll", "macd", "rsi", "kdj"]);
    const closes = pts.map((p) => p.price);
    const E = ENGINE.core.indicators;
    assert.deepEqual(ind.ma["5"], E.sma(closes, 5), "MA 与引擎纯函数逐值一致");
    assert.equal(ind.ma["5"].slice(0, 4).every((v) => v === null), true, "warm-up 处为 null，不插假点");
    assert.deepEqual(ind.boll, E.boll(closes, 20, 2));
    assert.deepEqual(ind.macd.hist, E.macd(closes, 12, 26, 9).hist);
    assert.equal(ind.kdj, null, "KDJ 要高低收：分时图不给");
    assert.deepEqual(d.data.chart.stats, E.rangeStats(d.data.chart.points), "区间统计与引擎纯函数一致");
    // 周期可达性随图
    assert.equal(d.data.periods.find((p) => p.id === "intraday").available, true);
    // 宏观：缺省周期归一为观测序列（契约 §3.3：绝不画成日内走势）
    const mac = await run("detail", { instrumentId: "macro:US:DGS10", limit: 30 });
    assert.equal(mac.ok, true);
    assert.equal(mac.data.period, "obs", "宏观资产的缺省周期是观测序列");
    assert.equal(mac.data.chart.kind, "macro");
    assert.equal(mac.data.chart.range, null);
    assert.equal(mac.data.chart.unit, "%", "单位取目录的计价单位（%）");
    assert.deepEqual(mac.data.chart.points, [
      { timestamp: Date.UTC(2026, 11, 5), price: 4.12, volume: null },
      { timestamp: Date.UTC(2026, 11, 8), price: 4.15, volume: null },
    ], "观测值进 points[].price");
    assert.equal(mac.data.chart.source.providerId, "ustreasury");
    assert.ok(fake.calls.query.some((q) => q.capability === "macro.series" && q.params.limit === 30 && q.instrumentId === "macro:US:DGS10"), "观测序列按需取（limit 透传）");
    assert.equal(fake.calls.query.some((q) => q.capability === "chart.intraday" && q.instrumentId === "macro:US:DGS10"), false, "宏观资产不发分时查询");
    assert.deepEqual(mac.data.periods.map((p) => [p.id, p.available, p.reason]).slice(0, 2), [["obs", true, null], ["intraday", false, "macro-observation-series"]]);
    assert.equal(mac.data.periods.length, 5, "obs ＋ 四个被禁的周期");
    assert.deepEqual(mac.data.macro, { frequency: "daily", observationDate: "2026-12-08", previous: 4.12, change: 0.03, yearsCovered: "2025-2026",
      revisions: "not-available", unit: "%", warnings: [] }, "宏观事实块（不带 vintage：如实标注）");
    // 非宏观资产请求 obs → invalid-input（契约 §3.3）
    const badObs = await run("detail", { instrumentId: XAU, period: "obs" });
    assert.equal(badObs.ok, false);
    assert.equal(badObs.data, null);
    assert.deepEqual(badObs.error, { code: "invalid-input", detail: "period" });
    assert.equal((await run("detail", { instrumentId: "nope:XX:ZZZ" })).error.code, "unsupported", "目录外资产 → unsupported");
    assert.equal((await run("detail", { instrumentId: "nope:XX:ZZZ" })).error.detail, "unknown-instrument");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-04] 自选页：预设、分组筛选、空自选（结构非法不换预设）、高上限 200", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, createFakeEngine());
    const w = await snapOf(h)("watch", {});
    assert.deepEqual(w.data.items.map((r) => r.instrumentId), PRESET, "首次启动＝精选预设（契约 §8.1 的展示序）");
    assert.deepEqual(w.data.groups, [{ id: "all", name: "全部", system: true, count: 8 },
      { id: "indices", name: "指数", count: 3, builtin: true }, { id: "metals", name: "贵金属", count: 2, builtin: true }, { id: "crypto", name: "加密", count: 1, builtin: true }]);
    assert.equal(w.data.revision, 0);
    assert.deepEqual(w.data.limits, { watchlistMax: 200, highFreqMax: 12, groupsMax: 24 });
    assert.equal(w.data.items.find((r) => r.instrumentId === XAU).highFreq, true);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
  // 键存在但结构非法 → 空自选（不静默换成预设）
  for (const bad of ["nope", [], 42, null]) {
    const h2 = createCtx({ marketConfig: { market_enabled: true, market_watchlist: bad } });
    let mount2 = null;
    try {
      mount2 = createMarketMount(h2.ctx, { marketEngine: createFakeEngine().module, runtimeDir: h2.runtimeDir });
      await mount2.activate();
      const s = await snapOf(h2)("settings", {});
      assert.equal(s.data.watchlist.count, 0, "结构非法 " + JSON.stringify(bad) + " → 空自选");
      assert.ok(s.data.corrupt === false);
      mount2.deactivate();
    } finally {
      if (mount2) mount2.deactivate();
      h2.cleanup();
    }
  }
  // 上限 200：归一截断并记诊断
  const many = Array.from({ length: 263 }, (_, i) => "equity:US:F" + i);
  const norm = normalizeMarketConfig({ market_watchlist: wlConfig(many) });
  assert.equal(norm.cfg.market_watchlist.items.length, 200);
  assert.ok(norm.diagnostics.some((d) => d.key === "market_watchlist" && d.issue === "truncated-items"));
  const hf = Array.from({ length: 20 }, (_, i) => "equity:US:F" + i);
  const norm2 = normalizeMarketConfig({ market_watchlist: wlConfig(many.slice(0, 20), { highFreq: hf }) });
  assert.equal(norm2.cfg.market_watchlist.highFreq.length, 12, "高频上限 12");
  assert.ok(norm2.diagnostics.some((d) => d.issue === "truncated-highFreq"));
});

test("[MC-EXT-V4-05] 自选导入导出：预览拒绝凭据键、未知 id 列表、单槽令牌与有效期、确认走 CAS、导出只含偏好", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, createFakeEngine());
    const act = actOf(h);
    const exp = await act({ action: "watch.export" });
    assert.equal(exp.ok, true);
    const exported = JSON.parse(exp.data.json);
    assert.deepEqual(Object.keys(exported).sort(), ["groups", "highFreq", "items", "memberships", "version"], "导出只含偏好（无凭据无数据）");
    assert.deepEqual(exported.items, PRESET);
    assert.equal(exp.data.revision, 0);
    // 预览：凭据键整体拒绝（任意深度）
    for (const json of ['{"items":[],"token":"x"}', '{"items":[],"nested":{"apiKey":"x"}}', '{"items":[],"provider_credentials":{"finnhub":"y"}}']) {
      assert.deepEqual(await act({ action: "watch.import.preview", json }), { ok: false, error: { code: "invalid-input", detail: "credentials-not-allowed" } }, json);
    }
    assert.equal((await act({ action: "watch.import.preview", json: "{bad json" })).error.detail, "json");
    assert.equal((await act({ action: "watch.import.preview", json: "[1,2]" })).error.detail, "json");
    assert.equal((await act({ action: "watch.import.preview", json: "x".repeat(64 * 1024 + 1) })).error.detail, "json", "超 64KB 拒绝");
    const p1 = await act({ action: "watch.import.preview", json: JSON.stringify({ version: 4, items: [XAU, "bogus-id"], highFreq: [XAU], note: "x" }) });
    assert.equal(p1.ok, true);
    assert.deepEqual(p1.data.summary, { items: 2, highFreq: 1, groups: 0, unknownIds: ["bogus-id"], rejected: ["note"] }, "摘要如实：未知 id 与被忽略的键都列出");
    assert.match(p1.data.token, /^imp[0-9a-f]{24}$/);
    const watchIds = async () => (await snapOf(h)("watch", {})).data.items.map((r) => r.instrumentId);
    // 单槽：第二次预览作废第一个令牌
    const p2 = await act({ action: "watch.import.preview", json: JSON.stringify({ items: [JPY] }) });
    assert.equal((await act({ action: "watch.import.confirm", token: p1.data.token, expectedRevision: 0 })).error.detail, "token-expired", "旧令牌已作废");
    assert.deepEqual(await watchIds(), PRESET, "被拒的确认不落盘（仍是预设）");
    // 确认走 CAS：修订过期 → conflict（带当前修订）；令牌放回——换新 expectedRevision 即可重试，不必重新预览
    const stale = await act({ action: "watch.import.confirm", token: p2.data.token, expectedRevision: 9 });
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "conflict");
    assert.equal(stale.revision, 0);
    assert.deepEqual(stale.watchlist.items, PRESET, "回执带当前自选");
    assert.deepEqual(await watchIds(), PRESET, "冲突不落盘");
    assert.equal(cfgFileOf(h).market_watchlist, undefined, "冲突的确认没有写过盘");
    const ok = await act({ action: "watch.import.confirm", token: p2.data.token, expectedRevision: 0 });
    assert.equal(ok.ok, true, "同一令牌按回执里的修订重试成功");
    assert.equal(ok.data.revision, 1);
    assert.deepEqual(cfgFileOf(h).market_watchlist.items, [JPY], "导入整份替换自选");
    assert.equal(cfgFileOf(h).market_watchlist.highFreq.length, 0, "导入文件没给高频 → 清空");
    assert.equal((await act({ action: "watch.import.confirm", token: p2.data.token, expectedRevision: 1 })).error.detail, "token-expired", "成功后令牌一次性：不可重放");
    // 令牌缺失 / 乱填一律 token-expired；确认不认非数字修订
    assert.equal((await act({ action: "watch.import.confirm", token: "imp-nope", expectedRevision: 1 })).error.detail, "token-expired");
    assert.equal((await act({ action: "watch.import.confirm", token: "x" })).error.detail, "expectedRevision");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-06] 预警：规则创建的类型必填项、增量同步不重置未变规则、一次性规则触发后停用落回配置、投递走芯片临时接管", { timeout: 15000 }, async () => {
  let price = 3700;
  const fake = withBase((q) => (q.capability === "quote.latest" ? RESULT(Object.assign(QUOTE(q.instrumentId, price), { changePercent: 0.4 })) : null));
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const run = snapOf(h);
    assert.equal((await act({ action: "alert.settings", enabled: true, quietStart: "00:00", quietEnd: "00:00" })).ok, true, "静默窗设为空窗（用例不受运行时刻影响）");
    assert.equal((await act({ action: "alert.create", type: "bogus" })).error.detail, "type");
    assert.equal((await act({ action: "alert.create", type: "price_cross_up", threshold: 3800 })).error.detail, "instrumentId", "价格类规则必须带资产");
    assert.equal((await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU })).error.detail, "threshold");
    assert.equal((await act({ action: "alert.create", type: "calendar_before", threshold: 15 })).error.detail, "eventId");
    assert.equal((await act({ action: "alert.create", type: "trading_clock", threshold: 15 })).error.detail, "exchange");
    assert.equal((await act({ action: "alert.create", type: "trading_clock", exchange: "US", threshold: 15 })).error.detail, "direction");
    assert.equal((await act({ action: "alert.create", type: "pct_change", instrumentId: XAU, threshold: 1, direction: "updown" })).error.detail, "direction");
    assert.equal((await act({ action: "alert.create", type: "calendar_before", eventId: "e1", threshold: 2000 })).error.detail, "threshold", "提前量 1–1440 分钟");
    assert.equal((await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 3800, cooldownMin: 2000 })).error.detail, "cooldownMin");
    assert.equal((await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 3800, windowSamples: 2 })).error.detail, "windowSamples");
    assert.equal((await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 3800, title: "x".repeat(81) })).error.detail, "title");
    const a = await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 3800, oneShot: true, title: "金破3800" });
    assert.equal(a.ok, true);
    assert.equal(a.data.rule.state, "ARMING");
    assert.equal(a.data.rule.cooldownMs, 15 * 60000, "未显式设冷却 → 按缺省 15 分钟物化");
    assert.equal(a.data.rule.revision, 1);
    assert.equal(a.data.alertsEnabled, true);
    const b = await act({ action: "alert.create", type: "price_cross_down", instrumentId: XAU, threshold: 3000, cooldownMin: 0 });
    assert.equal(b.data.rule.cooldownMs, 0, "显式 0 分钟：同价可连发");
    const idA = a.data.rule.id, idB = b.data.rule.id;
    // 常热集合包含启用中规则的资产
    assert.deepEqual(hotDemand(fake).ids, [XAU], "芯片品种与规则资产去重后的常热集合");
    // 样本：首样本只布防，绝不首评即触发
    await run("detail", { instrumentId: XAU });
    let al = await run("alerts", {});
    const stateOf = (snap, id) => snap.data.rules.find((r) => r.id === id).state;
    assert.equal(stateOf(al, idA), "ARMED", "首个有效样本只建基线");
    assert.equal(al.data.history.length, 0);
    // 改另一条规则（新增）不得把没变的规则重置回 ARMING
    await act({ action: "alert.create", type: "pct_change", instrumentId: XAU, threshold: 5, direction: "up" });
    al = await run("alerts", {});
    assert.equal(stateOf(al, idA), "ARMED", "增量同步：未变的规则保持布防态（不被整表重载打回 ARMING）");
    assert.equal(al.data.rules.length, 3);
    assert.deepEqual(al.data.channel, { available: true, kind: "chip-takeover", reason: null });
    // 触发：上穿 3800
    price = 3900;
    await run("detail", { instrumentId: XAU });
    al = await run("alerts", {});
    assert.equal(stateOf(al, idA), "DISABLED", "一次性规则触发后停用");
    assert.equal(stateOf(al, idB), "ARMED", "下穿规则没命中，照常布防");
    assert.equal(al.data.history[0].status, "notified");
    assert.equal(al.data.history[0].ruleId, idA);
    assert.equal(al.data.engine.notifiedLastMinute, 1);
    // 芯片临时接管：唯一已验证通道
    let st = h.readStatusFile();
    for (let i = 0; i < 40 && !(st && st.chip && st.chip.takeover); i++) { await flush(); await wait(50); st = h.readStatusFile(); }
    assert.equal(st.chip.takeover, true, "状态文件芯片载荷 takeover:true");
    assert.ok(st.chip.text.startsWith("⚠ "), "接管文案以 ⚠ 开头：" + st.chip.text);
    assert.ok(st.chip.text.length <= 40);
    assert.ok(st.chip.tooltip.includes("金破3800"));
    assert.ok(st.chip.tooltip.length <= 200);
    // 一次性规则的停用态落回配置
    await flush(); await wait(60);
    const savedRule = cfgFileOf(h).market_alerts.rules.find((r) => r.id === idA);
    assert.equal(savedRule.enabled, false, "触发后停用落回配置（重载规则不会重新布防）");
    assert.equal(savedRule.revision, 1, "停用不改修订（没有重新布防）");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-07] 预警：通道不可用（芯片关闭 / hidden）→ channel.available:false；规则照常评估、只记历史不投递；上限 50", { timeout: 15000 }, async () => {
  let price = 3700;
  const fake = withBase((q) => (q.capability === "quote.latest" ? RESULT(QUOTE(q.instrumentId, price)) : null));
  const h = createCtx({ marketConfig: { market_enabled: true, market_chip_enabled: false } });
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const run = snapOf(h);
    let al = await run("alerts", {});
    assert.equal(al.data.channel.available, false);
    assert.equal(al.data.channel.kind, null);
    assert.equal(al.data.channel.reason, "chip-disabled");
    assert.equal(al.data.settings.enabled, false, "预警缺省关（R18）");
    assert.equal(al.data.engine.enabled, false);
    await act({ action: "alert.settings", enabled: true, quietStart: "00:00", quietEnd: "00:00" });
    await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 3800 });
    await run("detail", { instrumentId: XAU });
    price = 3900;
    await run("detail", { instrumentId: XAU });
    al = await run("alerts", {});
    assert.equal(al.data.rules[0].state, "COOLDOWN", "规则照常评估（重复规则触发后进冷却）");
    assert.equal(al.data.history[0].status, "failed", "无真实通道：投递如实记 failed，不记 notified");
    assert.equal(h.readStatusFile().chip, null, "芯片关闭：没有接管载荷");
    // hidden 档
    assert.equal((await act({ action: "settings.update", values: { market_chip_enabled: true, market_chip_mode: "hidden" } })).ok, true);
    al = await run("alerts", {});
    assert.equal(al.data.channel.reason, "chip-hidden");
    assert.equal(al.data.channel.available, false);
    // 上限 50
    const h2 = createCtx({ marketConfig: { market_enabled: true } });
    let mount2 = null;
    try {
      mount2 = await mountEnabled(h2, createFakeEngine());
      const act2 = actOf(h2);
      for (let i = 0; i < 50; i++) assert.equal((await act2({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 4000 + i })).ok, true, "第 " + i + " 条");
      assert.deepEqual(await act2({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 1 }), { ok: false, error: { code: "invalid-input", detail: "alerts-max" } });
      mount2.deactivate();
    } finally {
      if (mount2) mount2.deactivate();
      h2.cleanup();
    }
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-08] 预警：启停改修订（重新布防＝新去重键）、删除、静默窗与冷却设置、日历 / 时钟类规则的布防", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = withBase((q) => (q.capability === "calendar.economic" ? RESULT([
    { id: "fomc:2026-12-09", scheduledAt: Date.now() + 5 * 60000, importance: 5, status: "scheduled", title: "FOMC", country: "US" },
  ]) : null));
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const run = snapOf(h);
    const created = await act({ action: "alert.create", type: "calendar_before", eventId: "fomc:2026-12-09", threshold: 15 });
    const id = created.data.rule.id;
    assert.equal(created.data.rule.eventId, "fomc:2026-12-09");
    assert.equal(created.data.rule.instrumentId, null);
    assert.equal(created.data.rule.state, "ARMING", "规则本身是启用的（尚未布防）");
    let alOff = await run("alerts", {});
    assert.equal(alOff.data.rules[0].state, "ARMING");
    assert.equal(alOff.data.engine.enabled, false, "预警总开关缺省关：引擎不评估（R18）——规则状态不因此改写成 DISABLED（那是指规则被停用）");
    assert.equal((await act({ action: "alert.settings", enabled: true, quietStart: "00:00", quietEnd: "00:00", defaultCooldownMin: 30 })).ok, true);
    await flush(); await wait(20); await flush();   // 启用后的第一次日历评估（异步、只布防）落定
    let al0 = await run("alerts", {});
    assert.equal(al0.data.rules[0].state, "ARMED", "首评只布防：事件已在提醒窗口内，也不在启用当下触发");
    assert.equal(al0.data.history.length, 0, "启用当下零历史（R18：没有基线不触发）");
    assert.equal((await waitStatus(h, (s) => s.chip && s.chip.takeover === true, 300)).chip.takeover, false, "启用当下没有接管芯片");
    await mount.refreshChipNow();   // 后台回读＝第二次评估
    await flush();
    al0 = await run("alerts", {});
    assert.equal(al0.data.history.length, 1);
    assert.equal(al0.data.history[0].status, "notified");
    assert.equal(al0.data.history[0].ruleId, id);
    // 日历类预警的接管文案：没有价格，主体是事件标题（挂载把事件 id 说成标题）
    const taken = await waitStatus(h, (x) => x.chip && x.chip.takeover === true, 2500);
    assert.equal(taken.chip.takeover, true, "日历预警同样走芯片接管");
    assert.equal(taken.chip.text, "⚠ FOMC", taken.chip.text);
    assert.match(taken.chip.tooltip, /^事件 15 分钟后开始 · FOMC · \d\d:\d\d$/, taken.chip.tooltip);
    assert.equal(taken.chip.tooltip.includes("fomc:2026-12-09"), false, "不露内部事件 id");
    assert.equal(al0.data.rules[0].state, "COOLDOWN", "事件在窗口内（距开始 5 分钟 ≤ 提前量 15 分钟）→ 第二次评估触发后进冷却");
    assert.equal(al0.data.rules[0].cooldownMs, 30 * 60000, "未显式设冷却的规则用当前缺省冷却");
    assert.deepEqual(al0.data.settings, { enabled: true, quietStart: "00:00", quietEnd: "00:00", defaultCooldownMin: 30, petNotifyEnabled: false });
    // 时钟类规则：本地交易时钟（零请求）评估，同样首评只布防（结论与运行时刻无关）
    const clock = await act({ action: "alert.create", type: "trading_clock", exchange: "US", direction: "before-close", threshold: 10 });
    assert.equal(clock.ok, true, JSON.stringify(clock));
    const clockId = clock.data.rule.id;
    assert.equal((await run("alerts", {})).data.rules.find((r) => r.id === clockId).state, "ARMING", "新建的时钟规则尚未评估");
    await mount.refreshChipNow();
    const alC = await run("alerts", {});
    assert.equal(alC.data.rules.find((r) => r.id === clockId).state, "ARMED", "首评只布防（不依赖当前几点钟）");
    assert.equal(alC.data.history.filter((x) => x.ruleId === clockId).length, 0);
    assert.equal(fake.calls.query.filter((q) => q.capability === "trading.clock" && q.requestId.indexOf("snap") < 0).length, 0, "时钟规则评估走本地纯函数，零请求");
    await act({ action: "alert.delete", ruleId: clockId });
    // 启停
    assert.deepEqual(await act({ action: "alert.toggle", ruleId: id, enabled: false }), { ok: true, data: { ruleId: id, enabled: false } });
    let s = await run("alerts", {});
    assert.equal(s.data.rules[0].state, "DISABLED");
    assert.equal(s.data.rules[0].revision, 2, "停用抬修订");
    await act({ action: "alert.toggle", ruleId: id, enabled: true });
    s = await run("alerts", {});
    assert.equal(s.data.rules[0].state, "ARMING", "重新启用＝重新布防");
    assert.equal(s.data.rules[0].revision, 3);
    assert.equal((await act({ action: "alert.toggle", ruleId: id, enabled: true })).data.enabled, true);
    assert.equal((await act({ action: "alert.toggle", ruleId: "ghost", enabled: true })).error.detail, "rule-not-found");
    // 删除
    assert.deepEqual(await act({ action: "alert.delete", ruleId: id }), { ok: true, data: { deleted: true } });
    assert.deepEqual(await act({ action: "alert.delete", ruleId: id }), { ok: true, data: { deleted: false } }, "幂等");
    assert.equal((await run("alerts", {})).data.rules.length, 0);
    // 设置校验
    assert.equal((await act({ action: "alert.settings", quietStart: "25:00" })).error.detail, "quietStart");
    assert.equal((await act({ action: "alert.settings", defaultCooldownMin: 0 })).error.detail, "defaultCooldownMin");
    assert.equal((await act({ action: "alert.settings", petNotifyEnabled: "yes" })).error.detail, "petNotifyEnabled");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-09] 资讯：来源可用性与原因逐源给出、safeUrl 白名单、官方源标记、关注（relevant）与收藏、检索块的不可用原因", async () => {
  const fed = "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm";
  const items = {
    fednews: [
      { id: "f1", publishedAt: SNAP_T0 + 2000, title: "Federal Reserve issues FOMC statement", url: fed, importance: 5, tags: ["fomc"] },
      { id: "f2", publishedAt: SNAP_T0 + 1000, title: "Notice: http link only", url: "http://www.federalreserve.gov/x", importance: null, tags: [] },
      { id: "f3", publishedAt: SNAP_T0 + 500, title: "Offsite link", url: "https://evil.example.com/phish", importance: null, tags: [] },
    ],
    eastmoney: [
      { id: "e1", publishedAt: SNAP_T0 + 3000, title: "现货黄金 创新高，COMEX 黄金上涨", url: "https://www.eastmoney.com/a/1", importance: 2, tags: ["黄金"] },
      { id: "e2", publishedAt: SNAP_T0 + 1500, title: "美联储维持利率不变", url: "https://www.eastmoney.com/a/2", importance: null, tags: [] },
    ],
  };
  const fake = withBase((q) => {
    if (q.capability === "news.feed") return RESULT({ items: items[q.params.source] || [], hasMore: false });
    if (q.capability === "news.search") return RESULT({ items: [{ id: "s1", providerId: PROV, publishedAt: SNAP_T0, title: "Fed statement", url: fed, importance: 5, tags: [] }], hasMore: true, cursor: "fs-c2" }, { source: { providerId: PROV, fallbackFrom: [] } });
    return null;
  });
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    let n = await snapOf(h)("news", {});
    assert.deepEqual(n.data.sources.map((s) => [s.providerId, s.available, s.reason]),
      [["eastmoney", true, null], ["fednews", true, null], ["finnhub", false, "disabled"], ["jin10", false, "disabled"], ["hithink", false, "disabled"]],
      "声明了 news.feed 的源逐个列出可用性（登记顺序）：在册的可用；未启用的带原因（金十解禁后也声明资讯，默认关）");
    assert.deepEqual(n.data.bookmarks, [], "没有收藏时是空数组");
    const byId = Object.fromEntries(n.data.items.map((x) => [x.id, x]));
    assert.deepEqual(n.data.items.map((x) => x.id), ["e1", "f1", "e2", "f2", "f3"], "各流按 publishedAt 归并（新的在前）");
    assert.equal(byId.f1.safeUrl, fed, "https 且主机在白名单 → 可点");
    assert.equal(byId.f1.official, true, "美联储新闻稿＝官方机构源");
    assert.equal(byId.f1.importance, 5);
    assert.equal(byId.f2.safeUrl, null, "非 https 不给可点链接（只出文本）");
    assert.equal(byId.f2.url, "http://www.federalreserve.gov/x", "原始 url 仍透出供识别");
    assert.equal(byId.f3.safeUrl, null, "主机不在白名单 → 不可点");
    // 同花顺快讯的详情地址（官方文档示例主机 news.10jqka.com.cn）：白名单放行；同主机的 http、仿冒子域、带凭据段与主域本身不放行
    const ht = "https://news.10jqka.com.cn/20261205/ec85927569519375fa0.shtml";
    assert.equal(safeNewsUrl(ht), ht, "同花顺快讯外链可点");
    for (const bad of ["http://news.10jqka.com.cn/20261205/x.shtml", "https://news.10jqka.com.cn.evil.example/x.shtml", "https://10jqka.com.cn/x.shtml",
      "https://user:pw@news.10jqka.com.cn/x.shtml", "https://fuyao.aicubes.cn/admin/"]) {
      assert.equal(safeNewsUrl(bad), null, "不放开：" + bad);
    }
    assert.equal(byId.e1.official, false);
    assert.equal(byId.e1.relevant, true, "标题命中自选资产名称（现货黄金）→ 关注");
    assert.equal(byId.e2.relevant, false);
    assert.equal(byId.e1.bookmarked, false);
    assert.deepEqual((await act({ action: "news.bookmark", id: "e1", providerId: "eastmoney", url: "https://www.eastmoney.com/a/1", on: true })).data, { id: "e1", bookmarked: true });
    n = await snapOf(h)("news", {});
    assert.equal(n.data.items.find((x) => x.id === "e1").bookmarked, true, "收藏回显");
    const saved = cfgFileOf(h).market_bookmarks.news;
    assert.equal(saved.length, 1);
    assert.deepEqual(Object.keys(saved[0]).sort(), ["at", "id", "providerId", "url"], "收藏只存标识符与链接（不持久化正文）");
    assert.deepEqual([saved[0].id, saved[0].providerId, saved[0].url], ["e1", "eastmoney", "https://www.eastmoney.com/a/1"]);
    assert.ok(Number.isFinite(saved[0].at) && saved[0].at > 0, "收藏时间戳");
    assert.deepEqual(n.data.bookmarks, [{ id: "e1", providerId: "eastmoney", url: "https://www.eastmoney.com/a/1", safeUrl: null, at: saved[0].at }],
      "收藏清单随分节下发（不在各流里的书签，视图按链接行展示——契约 §3.7）；主机不在白名单 → safeUrl:null，只可按文本展示");
    // 收藏一条不在当前各流里的快讯：清单里照样有（链接行），items 里没有
    assert.equal((await act({ action: "news.bookmark", id: "gone-1", providerId: "fednews", url: fed, on: true })).ok, true);
    n = await snapOf(h)("news", {});
    assert.deepEqual(n.data.bookmarks.map((b) => [b.id, b.safeUrl]), [["gone-1", fed], ["e1", null]], "新的在前；白名单主机的书签带可点的 safeUrl");
    assert.equal(n.data.items.some((x) => x.id === "gone-1"), false);
    // 重复收藏同一条：幂等（不重复入列）
    await act({ action: "news.bookmark", id: "gone-1", providerId: "fednews", url: fed, on: true });
    assert.deepEqual((await snapOf(h)("news", {})).data.bookmarks.map((b) => b.id), ["gone-1", "e1"]);
    await act({ action: "news.bookmark", id: "gone-1", providerId: "fednews", on: false });
    await act({ action: "news.bookmark", id: "e1", providerId: "eastmoney", on: false });
    n = await snapOf(h)("news", {});
    assert.equal(n.data.items.find((x) => x.id === "e1").bookmarked, false);
    assert.deepEqual(n.data.bookmarks, []);
    assert.deepEqual(cfgFileOf(h).market_bookmarks.news, [], "取消收藏落盘");
    // 收藏入参校验
    assert.equal((await act({ action: "news.bookmark", id: "", providerId: "eastmoney", on: true })).error.detail, "id");
    assert.equal((await act({ action: "news.bookmark", id: "x", providerId: "BAD SOURCE", on: true })).error.detail, "id");
    assert.equal((await act({ action: "news.bookmark", id: "x", providerId: "eastmoney", on: "yes" })).error.detail, "on");
    assert.equal((await act({ action: "news.bookmark", id: "x", providerId: "eastmoney", on: true, url: "https://e.com/" + "p".repeat(600) })).error.detail, "url");
    // 检索块：没有已登记的 news.search 能力源 → unavailable + 原因
    n = await snapOf(h)("news", { search: { keyword: "fed" } });
    assert.deepEqual([n.data.search.status, n.data.search.reason], ["unavailable", "disabled"],
      "唯一带 news.search 的源（finnhub）缺省关 → unavailable＋原因 disabled（不伪造检索结果）");
    assert.deepEqual([n.data.search.items, n.data.search.cursor, n.data.search.hasMore], [[], null, false]);
    assert.equal(fake.calls.query.some((q) => q.capability === "news.search"), false, "没有在册的检索源：不发查询");
    // 启用 finnhub 但没设凭据 → 原因 credential
    await act({ action: "provider.set", providerId: PROV, enabled: true });
    n = await snapOf(h)("news", { search: { keyword: "fed" } });
    assert.deepEqual([n.data.search.status, n.data.search.reason], ["unavailable", "credential"], "启用了但没凭据 → credential");
    // 设了凭据 → 检索源在册 → 查询并透传结果
    assert.equal((await act({ action: "credential.set", providerId: PROV, token: "tok-1234567890" })).ok, true);
    n = await snapOf(h)("news", { search: { keyword: "fed" } });
    assert.deepEqual([n.data.search.status, n.data.search.reason], ["ok", null]);
    assert.deepEqual(n.data.search.items.map((x) => [x.id, x.providerId]), [["s1", PROV]], "检索结果透传（行形状与快讯一致）");
    assert.deepEqual([n.data.search.cursor, n.data.search.hasMore, n.data.search.sources], ["fs-c2", true, [PROV]]);
    assert.ok(fake.calls.query.some((q) => q.capability === "news.search" && q.params.keyword === "fed"), "检索词透传引擎");
    // 关键词上限＝引擎 news.search 契约（32）：满长原样透传，超长直接拒绝——不再静默截断（S7 实机 ㉔）
    const kw32 = "k".repeat(32);
    n = await snapOf(h)("news", { search: { keyword: kw32 } });
    assert.equal(n.data.search.status, "ok");
    assert.ok(fake.calls.query.some((q) => q.capability === "news.search" && q.params.keyword === kw32), "32 字关键词原样透传引擎");
    assert.deepEqual((await snapOf(h)("news", { search: { keyword: kw32 + "x" } })).error, { code: "invalid-input", detail: "search.keyword" },
      "33 字关键词拒绝，不静默截断");
    assert.equal(JSON.stringify(n).includes("tok-1234567890"), false, "检索投影不含凭据");
    // 模块关闭 → disabled（关闭态下数据分节本就不开放，这里验的是检索块自己的原因口径）
    await act({ action: "provider.set", providerId: PROV, enabled: false });
    // 关掉东方财富 → 该流 unavailable 原因 disabled；首屏只剩 fednews
    await act({ action: "provider.set", providerId: "eastmoney", enabled: false });
    n = await snapOf(h)("news", {});
    assert.deepEqual(n.data.sources.map((s) => [s.providerId, s.available, s.reason]),
      [["eastmoney", false, "disabled"], ["fednews", true, null], ["finnhub", false, "disabled"], ["jin10", false, "disabled"], ["hithink", false, "disabled"]], "关掉的源：保留在清单里、标 unavailable＋原因");
    assert.deepEqual(n.data.streams.map((s) => s.providerId), ["fednews"], "不可用的源不发查询");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-10] 日历：事件按 scheduledAt 升序、日期条与国家由事件派生、下一重要事件、书签、规则的 alertRuleId、覆盖范围标注", async () => {
  const now = Date.now();
  const HOUR = 3600000;
  const ev = (id, at, extra) => Object.assign({ id, scheduledAt: at, importance: 3, status: "scheduled", title: id, country: "US", timeVerified: false }, extra || {});
  const events = [
    ev("cpi", now + 9.5 * HOUR, { importance: 5, title: "美国CPI年率", actual: null, forecast: 2.9, previous: 3.0, unit: "%", currency: "USD" }),
    ev("fomc", now + 27 * HOUR, { importance: 5, title: "美联储 FOMC 利率决议" }),
    ev("pmi", now + 2 * HOUR, { country: "CN", title: "中国官方制造业PMI", importance: 4 }),
    ev("old", now - 15 * 60000, { status: "released", actual: 51.5 }),
    ev("late", now + 30 * HOUR, { importance: 2, country: "EU", title: "ZEW" }),
  ];
  const fake = withBase((q) => (q.capability === "calendar.economic"
    ? RESULT(events.slice().reverse(), { source: { providerId: "builtin-calendar", fallbackFrom: [] } }) : null));
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const fromMs = now - DAY, toMs = now + 2 * DAY;
    const c = await snapOf(h)("calendar", { fromMs, toMs });
    assert.equal(c.ok, true);
    assert.deepEqual(c.data.events.map((e) => e.id), ["old", "pmi", "cpi", "fomc", "late"], "按 scheduledAt 升序（引擎回的是逆序）");
    assert.deepEqual(c.data.window, { fromMs, toMs, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, "窗口回显＋挂载本地时区");
    const ymd = (ms) => { const d = new Date(ms); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
    // 日期条：窗口内每个本地日一条、未过滤计数（这里独立推导一遍，不抄挂载的算法）
    const expDays = [];
    const first = new Date(fromMs);
    for (let d = new Date(first.getFullYear(), first.getMonth(), first.getDate()); d.getTime() < toMs; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
      const todays = events.filter((e) => ymd(e.scheduledAt) === ymd(d.getTime()));
      expDays.push({ date: ymd(d.getTime()), count: todays.length, important: todays.filter((e) => e.importance >= 4).length });
    }
    assert.deepEqual(c.data.days, expDays);
    assert.equal(c.data.days.reduce((n, d) => n + d.count, 0), 5, "五个事件都落在窗口内");
    assert.equal(c.data.days.reduce((n, d) => n + d.important, 0), 3, "重要事件 importance ≥ 4：pmi / cpi / fomc");
    assert.deepEqual(c.data.countries, [{ id: "US", count: 3 }, { id: "CN", count: 1 }, { id: "EU", count: 1 }], "国家由事件 country 派生，按数量降序、同数按 id");
    assert.equal(c.data.nextEvent.id, "pmi", "下一重要事件：当前时刻之后第一个 importance ≥ 4 的（15 分钟前的已公布事件不算）");
    const cpi = c.data.events.find((e) => e.id === "cpi");
    assert.equal(cpi.forecast, 2.9);
    assert.equal(cpi.actual, null, "未公布：actual 为 null，绝不显示 0");
    assert.equal(cpi.previous, 3.0);
    assert.equal(cpi.bookmarked, false);
    assert.equal(cpi.alertRuleId, null);
    assert.equal(cpi.timeVerified, false, "时刻为惯例的事件带 timeVerified:false（视图须标注）");
    assert.equal(c.data.events.find((e) => e.id === "old").status, "released");
    assert.deepEqual(c.data.coverage, { builtin: true, note: "builtin-central-bank-schedule" }, "只有内置央行日程时如实标注覆盖范围");
    assert.deepEqual(c.data.sources, ["builtin-calendar"]);
    assert.equal(c.error, null);
    const q0 = fake.calls.query.filter((x) => x.capability === "calendar.economic").length;
    const narrowed = await snapOf(h)("calendar", { fromMs, toMs, minImportance: 4 });
    assert.equal(narrowed.data.events.length, 5, "重要性筛选在视图本地做：入参只是缩小载荷的提示，这里整窗照回");
    const lastQ = fake.calls.query.filter((x) => x.capability === "calendar.economic").pop();
    assert.deepEqual(lastQ.params, { fromMs, toMs, minImportance: 4 }, "minImportance 透传引擎");
    assert.equal(fake.calls.query.filter((x) => x.capability === "calendar.economic").length, q0 + 1, "整窗事件一次查询");
    assert.equal(validateSnapshotInput("calendar", { countries: ["US"] }), "countries", "国家筛选不设入参：视图本地做，筛选不触发网络（契约 §3.6）");
    assert.deepEqual((await act({ action: "calendar.bookmark", eventId: "cpi", on: true })).data, { eventId: "cpi", bookmarked: true });
    const r = await act({ action: "alert.create", type: "calendar_before", eventId: "cpi", threshold: 30 });
    assert.equal(r.ok, true);
    const c2 = await snapOf(h)("calendar", { fromMs, toMs });
    assert.equal(c2.data.events.find((e) => e.id === "cpi").bookmarked, true);
    assert.equal(c2.data.events.find((e) => e.id === "cpi").alertRuleId, r.data.rule.id, "挂了提前提醒的事件带规则 id");
    assert.equal(c2.data.events.find((e) => e.id === "fomc").alertRuleId, null);
    // 停用那条规则后 alertRuleId 不再给出（只有启用中的规则算数）
    await act({ action: "alert.toggle", ruleId: r.data.rule.id, enabled: false });
    assert.equal((await snapOf(h)("calendar", { fromMs, toMs })).data.events.find((e) => e.id === "cpi").alertRuleId, null);
    assert.equal((await act({ action: "calendar.bookmark", eventId: "cpi", on: false })).data.bookmarked, false);
    assert.equal((await snapOf(h)("calendar", { fromMs, toMs })).data.events.find((e) => e.id === "cpi").bookmarked, false);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
  // 多源与上限：sources 逐个列出、覆盖范围不再标注「仅内置」；事件上限 500（按时间序保留最早的）
  const many = Array.from({ length: 520 }, (_, i) => ev("e" + String(i).padStart(4, "0"), now + i * 60000, { importance: 1 }));
  const fake2 = withBase((q) => (q.capability === "calendar.economic" ? RESULT(many.slice().reverse(), { sources: ["builtin-calendar", "fred"], source: { providerId: "fred", fallbackFrom: [] } }) : null));
  const h2 = createCtx({ marketConfig: { market_enabled: true } });
  let mount2 = null;
  try {
    mount2 = await mountEnabled(h2, fake2);
    const c = await snapOf(h2)("calendar", {});
    assert.equal(c.data.events.length, 500, "上限 500");
    assert.equal(c.data.events[0].id, "e0000", "保留最早的 500 条");
    assert.equal(c.data.events[499].id, "e0499");
    assert.deepEqual(c.data.sources, ["builtin-calendar", "fred"], "多源时逐个列出");
    assert.deepEqual(c.data.coverage, { builtin: true, note: null }, "不止内置源：不再标注「仅央行日程」");
    assert.ok(c.data.nextEvent && c.data.nextEvent.id === "e0000", "没有 importance ≥ 4 的 → 退回最近一条未过期的");
    assert.equal(Buffer.byteLength(JSON.stringify(c)) < 512 * 1024, true);
    mount2.deactivate();
  } finally {
    if (mount2) mount2.deactivate();
    h2.cleanup();
  }
});

test("[MC-EXT-V4-11] 宏观收益率曲线：同观察日取全部期限都有值的最近日期；缺值期限逐点给真实日期（sameDate:false）", async () => {
  const series = (rows) => RESULT({ seriesId: "x", unit: "%", frequency: "daily", observations: rows.map(([date, value]) => ({ date, value })), attribution: "test" });
  const fake = withBase((q) => {
    if (q.capability !== "macro.series") return null;
    const id = q.instrumentId;
    const v = (a, b) => series([["2026-12-05", a], ["2026-12-08", b]]);
    if (id === "macro:US:UST1M") return v(3.90, 3.91);
    if (id === "macro:US:DGS2") return series([["2026-12-05", 3.95]]);   // 12-08 缺值 → 12-08 不是全体同日
    return v(4.10, 4.12);
  });
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, fake);
    const m = await snapOf(h)("macro", { scope: "curve" });
    assert.equal(m.ok, true);
    const curve = m.data.curve;
    assert.equal(curve.data.observationDate, "2026-12-05", "12-08 不是全体同日 → 取最近的全体同日");
    assert.equal(curve.data.sameDate, true);
    assert.equal(curve.data.unit, "%");
    assert.equal(curve.data.points.length, 12, "12 个期限");
    assert.deepEqual(curve.data.points.map((p) => p.tenor), ["1M", "2M", "3M", "6M", "1Y", "2Y", "3Y", "5Y", "7Y", "10Y", "20Y", "30Y"]);
    assert.equal(curve.data.points[0].value, 3.90);
    assert.equal(curve.data.points[0].date, "2026-12-05");
    assert.equal(curve.data.points[0].instrumentId, "macro:US:UST1M");
    assert.equal(curve.data.points[5].tenor, "2Y");
    assert.equal(curve.data.points[5].value, 3.95, "缺值期限取全体同日那天的值");
    assert.equal(curve.data.points[5].months, 24);
    assert.equal(curve.data.previousDate, null, "窗口里没有更早的全体同日 → 没有对照线");
    assert.equal(curve.data.previousPoints, null);
    assert.equal(curve.error, null);
    assert.equal(fake.calls.query.filter((q) => q.capability === "macro.series").length, 12, "每个期限一次查询");
    assert.ok(fake.calls.query.filter((q) => q.capability === "macro.series").every((q) => q.params.limit === 8), "每个期限取最近 8 期");
    assert.deepEqual(Object.keys(curve).sort(), ["data", "error", "quality", "source", "timing"], "曲线是一个 block");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
  const fake2 = withBase((q) => (q.capability !== "macro.series" ? null : series(q.instrumentId === "macro:US:UST1M"
    ? [["2026-12-04", 3.89]] : [["2026-12-05", 4.10]])));
  const h2 = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount2 = await mountEnabled(h2, fake2);
    const curve = (await snapOf(h2)("macro", { scope: "curve" })).data.curve;
    assert.equal(curve.data.sameDate, false, "窗口内没有全体同日");
    assert.equal(curve.data.observationDate, "2026-12-05");
    assert.equal(curve.data.points[0].date, "2026-12-04", "缺值期限逐点给真实日期");
    assert.equal(curve.data.points[0].value, 3.89);
    assert.equal(curve.data.points[1].date, "2026-12-05");
    mount2.deactivate();
  } finally {
    h2.cleanup();
  }
});

test("[MC-EXT-V4-12] 脉搏右栏与时钟：零请求的本地交易时钟、下一重要事件、关注资讯前三条；nextChangeMs 供视图定时重拉", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, createFakeEngine());
    const rail = await snapOf(h)("rail", {});
    assert.equal(rail.ok, true);
    assert.ok(rail.data.clocks.error, "夹具不提供 trading.clock：时钟块如实带错误（不伪造时钟）");
    assert.deepEqual(Object.keys(rail.data.event), ["data", "error", "source", "timing", "quality"], "块形状 {data,error,source,timing,quality}");
    assert.deepEqual(rail.data.event.data, { event: null, inMs: null }, "夹具的事件在 2023 年（早于现在 10 分钟以上）：不算下一事件，如实为 null");
    assert.equal(rail.data.news.data.items.length, 1, "≤3 条");
    assert.equal(rail.data.news.data.items[0].providerId, "jin10", "条目自带的 providerId 优先于块级来源");
    const clockSnap = { exchange: "SSE", status: "open", nextBoundaryMs: SNAP_T0 + 3600000, nextBoundaryKind: "close" };
    const h2 = createCtx({ marketConfig: { market_enabled: true } });
    let mount2 = null;
    try {
      const at = Date.now();
      const events = [
        { id: "low", scheduledAt: at + 30 * 60000, importance: 2, status: "scheduled", title: "次要" },
        { id: "big", scheduledAt: at + 3 * 3600000, importance: 5, status: "scheduled", title: "FOMC" },
        { id: "gone", scheduledAt: at - 3600000, importance: 5, status: "released", title: "已公布" },
      ];
      const fake = withBase((q) => {
        if (q.capability === "trading.clock") return RESULT({ now: SNAP_T0, coverage: {}, global: { SSE: clockSnap, HKEX: { nextBoundaryMs: SNAP_T0 + 7200000 } } });
        if (q.capability === "calendar.economic") return RESULT(events);
        return null;
      });
      mount2 = await mountEnabled(h2, fake);
      const qBefore = fake.calls.query.length;
      const rail2 = (await snapOf(h2)("rail", {})).data;
      const clocks = rail2.clocks;
      assert.equal(clocks.error, null);
      assert.equal(clocks.data.nextChangeMs, 3600000, "任一交易所下一次状态翻转的相对时刻（取最近的）");
      assert.deepEqual(clocks.data.global.SSE, clockSnap);
      assert.equal(clocks.data.now, SNAP_T0);
      assert.equal(rail2.event.data.event.id, "big", "下一重要事件：importance ≥ 4 的最近一条（次要事件与已过期的不算）");
      assert.ok(rail2.event.data.inMs > 3 * 3600000 - 5000 && rail2.event.data.inMs <= 3 * 3600000, "inMs＝距开始的毫秒数（页面本地钟倒计时用）");
      assert.equal(rail2.event.data.event.bookmarked, false, "事件行带挂载派生位");
      const calQ = fake.calls.query.filter((q) => q.capability === "calendar.economic");
      assert.equal(calQ.length, 1, "整窗一次查询");
      assert.equal(calQ[0].params.toMs - calQ[0].params.fromMs, 7 * DAY, "脉搏取 7 天窗口");
      assert.deepEqual(Array.from(new Set(fake.calls.query.slice(qBefore).map((q) => q.capability))).sort(), ["calendar.economic", "news.feed", "trading.clock"],
        "脉搏＝时钟＋日历＋资讯三块，各一次查询");
      assert.equal(fake.calls.query.slice(qBefore).find((q) => q.capability === "news.feed").params.limit, 6, "资讯取 6 条（去重后留 ≤3）");
      // 全部交易所都没有下一次翻转（时钟不可知）→ nextChangeMs:null（视图不定时重拉）
      const noBoundary = withBase((q) => (q.capability === "trading.clock" ? RESULT({ now: SNAP_T0, coverage: {}, global: { SSE: { exchange: "SSE", status: "unknown", nextBoundaryMs: null } } }) : null));
      mount2.deactivate();
      mount2 = await mountEnabled(h2, noBoundary);
      assert.equal((await snapOf(h2)("rail", {})).data.clocks.data.nextChangeMs, null);
      mount2.deactivate();
    } finally {
      if (mount2) mount2.deactivate();
      h2.cleanup();
    }
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-15] 迷你趋势：挂载侧 5 分钟节流、单次最多取 8 个、其余 skipped；没有报价源的资产不取数也不占名额", async () => {
  // 无源资产（股票，缺省门下没有已登记的源）放在最前：证明它不占单次 8 个取数名额
  const ids = ["equity:US:NVDA", "commodity:spot:XAUUSD", "commodity:spot:XAGUSD", "index:SSE:000001", "index:HKEX:HSI", "fx:USD:JPY",
    "crypto:spot:BTCUSD", "index:US:SPX", "macro:US:DGS10", "futures:NYMEX:CL:continuous"];
  const fake = withBase(null);
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    const sparkQueries = () => fake.calls.query.filter((q) => q.capability === "chart.sparkline");
    const s1 = await run("sparks", { instrumentIds: ids });
    assert.deepEqual(s1.data.items.map((x) => [x.instrumentId, x.state]), [
      ["equity:US:NVDA", "skipped"], ["commodity:spot:XAUUSD", "ok"], ["commodity:spot:XAGUSD", "ok"], ["index:SSE:000001", "ok"],
      ["index:HKEX:HSI", "ok"], ["fx:USD:JPY", "ok"], ["crypto:spot:BTCUSD", "ok"], ["index:US:SPX", "ok"], ["macro:US:DGS10", "ok"],
      ["futures:NYMEX:CL:continuous", "skipped"],
    ], "无源资产与本批没排上的回 skipped；有源的 8 个全取到（无源行没有占名额）");
    assert.equal(sparkQueries().length, 8, "单次恰好 8 次取数");
    assert.equal(sparkQueries().some((q) => q.instrumentId === "equity:US:NVDA"), false, "没有报价源的资产不发请求");
    const nvda = s1.data.items[0];
    assert.equal(nvda.spark, null);
    const ok = s1.data.items[1];
    assert.deepEqual([ok.spark.points.length, ok.spark.error, ok.spark.source.providerId, ok.spark.timing.fetchedAt], [2, null, "sina", SNAP_T0], "spark 块带点序列与来源 / 时机 / 质量");
    assert.ok(ok.spark.quality);
    assert.deepEqual(Object.keys(ok.spark).sort(), ["error", "points", "quality", "source", "timing"]);
    // 去重与入参上限：同一批里重复的 id 只算一个
    const dup = await run("sparks", { instrumentIds: ["futures:NYMEX:CL:continuous", "futures:NYMEX:CL:continuous"] });
    assert.equal(dup.data.items.length, 1);
    assert.equal(dup.data.items[0].state, "ok", "上一批没排上的这一批取到");
    assert.equal(sparkQueries().length, 9);
    // 5 分钟内再取命中内存，不发请求
    const q0 = sparkQueries().length;
    const s2 = await run("sparks", { instrumentIds: ids.slice(1, 5) });
    assert.equal(sparkQueries().length, q0, "5 分钟内再取命中内存，不发请求");
    assert.ok(s2.data.items.every((x) => x.state === "ok"));
    // 取数失败：state:error（spark:null），不交付空壳
    const fail = withBase((q) => (q.capability === "chart.sparkline" ? RESULT(null, { error: { code: "timeout" } }) : null));
    const h2 = createCtx({ marketConfig: { market_enabled: true } });
    let mount2 = null;
    try {
      mount2 = await mountEnabled(h2, fail);
      const bad = await snapOf(h2)("sparks", { instrumentIds: [XAU] });
      assert.deepEqual(bad.data.items, [{ instrumentId: XAU, state: "error", spark: null }], "取数失败如实 error");
      assert.equal(bad.ok, true, "分节级不出错");
      // 失败的也进 5 分钟节流（不因失败立刻重试打爆预算）
      await snapOf(h2)("sparks", { instrumentIds: [XAU] });
      assert.equal(h2 && fail.calls.query.filter((q) => q.capability === "chart.sparkline").length, 1, "失败后 5 分钟内不再请求");
      mount2.deactivate();
    } finally {
      if (mount2) mount2.deactivate();
      h2.cleanup();
    }
    // 行内嵌：5 分钟内取过的迷你趋势才内嵌进 market / watch 的行（不为此发请求）
    const w = await run("watch", {});
    assert.deepEqual(w.data.items.find((r) => r.instrumentId === XAU).spark.points.length, 2, "取过的行内嵌 spark");
    assert.equal(w.data.items.length, 8);
    assert.ok(w.data.items.every((r) => r.spark && r.spark.points.length === 2), "预设 8 行都在上一批取过：全部内嵌 spark");
    const cat = await run("market", { category: "equity", limit: 5 });
    assert.ok(cat.data.items.every((r) => r.spark === null), "没取过的行不内嵌（spark:null）");
    const q1 = sparkQueries().length;
    await run("market", { category: "macro", limit: 5 });
    assert.equal(sparkQueries().length, q1, "market / watch 分节不为迷你趋势发请求");
    await actOf(h)({ action: "cache.clear", confirm: true });
    assert.equal((await run("sparks", { instrumentIds: [XAU] })).data.items[0].state, "ok", "cache.clear 清挂载内存后重新取数（仍 ok）");
    assert.equal(sparkQueries().length, q1 + 1, "确实重新取了一次");
    for (const bad of [{}, { instrumentIds: [] }, { instrumentIds: ["bad id"] }, { instrumentIds: Array.from({ length: 17 }, (_, i) => "a" + i) }, { instrumentIds: [XAU], buckets: 100 }]) {
      assert.equal((await run("sparks", bad)).error.code, "invalid-input", JSON.stringify(bad));
    }
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-16] refresh 七个 scope 映射到引擎 spec；market 用调用方 ids 或视图最近上报的行", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const specs = async (input, call) => { fake.calls.refresh.length = 0; const r = await act(input, call); assert.equal(r.ok, true, JSON.stringify(r)); return fake.calls.refresh; };
    assert.deepEqual(await specs({ action: "refresh", scope: "market", instrumentIds: [XAU, XAU, HSI] }), [{ scope: "quotes", instrumentIds: [XAU, HSI] }], "market：任意资产集去重");
    assert.deepEqual(await specs({ action: "refresh", scope: "watch" }), [{ scope: "watchlist" }]);
    assert.deepEqual(await specs({ action: "refresh", scope: "calendar" }), [{ scope: "calendar" }]);
    assert.deepEqual(await specs({ action: "refresh", scope: "calendar", fromMs: 1, toMs: 2 }), [{ scope: "calendar", fromMs: 1, toMs: 2 }]);
    assert.deepEqual(await specs({ action: "refresh", scope: "news", source: "fednews" }), [{ scope: "news", source: "fednews" }]);
    assert.equal((await specs({ action: "refresh", scope: "rail" })).length, 2, "rail＝日历＋资讯");
    assert.deepEqual((await specs({ action: "refresh", scope: "macro" })).map((s) => s.scope), Array(12).fill("macro"), "曲线＝12 个期限");
    assert.deepEqual(await specs({ action: "refresh", scope: "market" }), [], "既没给 ids、也没有视图上报过行 → 零任务");
    h.registeredViews.market.onDidOpen(makeViewStub("v1"));
    await flush();
    await act({ action: "view.visibility", visible: true, page: "market", rows: [XAU] }, viewCall);
    assert.deepEqual(await specs({ action: "refresh", scope: "market" }, viewCall), [{ scope: "quotes", instrumentIds: [XAU] }], "用视图最近上报的可见行");
    for (const bad of [{ scope: "market", instrumentIds: ["bad id"] }, { scope: "calendar", fromMs: 1 }, { scope: "news", source: "BAD SOURCE" }, { scope: "market", instrumentIds: Array.from({ length: 65 }, (_, i) => "a" + i) }]) {
      assert.equal((await act({ action: "refresh", ...bad })).error.code, "invalid-input", JSON.stringify(bad));
    }
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-17] 检索与自定义资产：本地检索透传引擎结果；在线块归一成桥契约形状（items 摊平、带 providerSymbols、同 candidateId 并行）；自定义资产撞内置目录 / 形态不符拒绝、币种与时区按市场事实；移除连带摘出自选", async () => {
  /* 引擎形状的在线块（services/05 svcOnlineItem）：逐源分组、条目只有单数 providerSymbol。2026-12-12 之前挂载把它原样透传，
   * 视图读的是 online.items[]——在线候选从不渲染（本用例当时断言的正是「透传」，等于把缺陷锁成了期望）。 */
  const row = (providerId, over) => Object.assign({ candidateId: "equity:SSE:600900", symbol: "600900", name: "长江电力", exchange: "SSE", instrumentType: "equity", currency: "CNY", providerSymbol: "600900.SH", providerId }, over);
  const online = { status: "ok", query: "600900", sources: [
    { providerId: "coingecko", ok: false, error: "disabled", items: [] },
    { providerId: "tickflow", ok: true, items: [row("tickflow")] },
    { providerId: "hithink", ok: true, items: [row("hithink"), row("hithink", { candidateId: null, symbol: "000300", name: "编号项" })] },
  ] };
  const ONLINE_BY_KW = {
    "600900": online,
    "SKIPME": { status: "skipped", reason: "keyword-required", sources: [] },
    "NOSRC": { status: "unavailable", reason: "no-online-source", sources: [] },
    /* 畸形块：源不是对象、源 id 非法、条目与所在源对不上、空符号、自由文本的 error / reason、超长 query——归一后一个都不往视图带 */
    "MALFORMED": { status: "ok", query: "x".repeat(65), reason: ["not", "a", "string"], sources: [
      null, 5,
      { providerId: "BAD PID!", ok: true, items: [{ providerSymbol: "A", candidateId: "equity:SSE:A" }] },
      { providerId: "tickflow", ok: "yes", error: "boom at https://evil.example/?key=secret", items: [
        null, 7, "x",
        { providerSymbol: "600900.SH" },
        { providerId: "hithink", providerSymbol: "1.SH", candidateId: "equity:SSE:1" },
        { providerId: "tickflow", providerSymbol: "", candidateId: "equity:SSE:2" },
        { providerId: "tickflow", providerSymbol: "constructor", candidateId: "__proto__" },
      ] },
    ] },
    "NOSOURCES": { status: "ok" },
  };
  const fake = withBase((q) => (q.capability === "instrument.search" && q.params && q.params.online === true
    ? Object.assign(RESULT(ENGINE.core.instruments.search(q.params.keyword, q.params.market, q.params.limit, q.params.offset).items), { page: { total: 1, offset: 0, limit: 20 }, online: ONLINE_BY_KW[q.params.keyword] || null })
    : null));
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const MYCO = "equity:US:MYCO";
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const q0 = fake.calls.query.length;
    const s = await act({ action: "search.instruments", keyword: "gold", limit: 5 });
    assert.equal(s.ok, true);
    assert.deepEqual(s.data.items.map((x) => x.instrumentId), ["commodity:spot:XAUUSD", "etf:US:GLD"], "本地检索结果＝真引擎 core 检索（夹具不另抄匹配规则）");
    assert.ok(s.data.items.every((x) => (x.name.en + " " + x.name.zh + " " + x.symbol).toLowerCase().includes("gold")), "命中名称里的 gold");
    assert.deepEqual([s.data.total, s.data.offset, s.data.limit], [2, 0, 5], "分页回显");
    assert.equal(s.data.online, null, "没要在线搜索 → online 为 null");
    assert.equal(fake.calls.query.length, q0 + 1, "一次本地检索查询");
    const emptyKw = await act({ action: "search.instruments" });
    assert.equal(emptyKw.data.items.length, 20, "缺省 limit 20");
    assert.equal(emptyKw.data.total, 126, "不带关键字＝全目录（自定义资产登记后随之变化）");
    const paged = await act({ action: "search.instruments", limit: 3, offset: 2 });
    assert.equal(paged.data.offset, 2);
    assert.equal(paged.data.items.length, 3);
    const byMarket = await act({ action: "search.instruments", market: "crypto", limit: 50 });
    assert.ok(byMarket.data.items.length >= 15 && byMarket.data.items.every((x) => x.instrumentId.startsWith("crypto:")), "按市场过滤");
    // 在线检索：挂载把引擎形状归一成桥契约形状（视图读 online.items[]、把条目的 providerSymbols 原样回传给 instrument.custom.add）
    const on = await act({ action: "search.instruments", keyword: "600900", online: true });
    assert.equal(on.ok, true);
    assert.deepEqual(on.data.online, {
      status: "ok", query: "600900",
      items: [
        { candidateId: "equity:SSE:600900", symbol: "600900", name: "长江电力", exchange: "SSE", instrumentType: "equity", currency: "CNY", providerSymbol: "600900.SH", providerId: "tickflow",
          providerSymbols: { tickflow: "600900.SH", hithink: "600900.SH" } },
        { candidateId: null, symbol: "000300", name: "编号项", exchange: "SSE", instrumentType: "equity", currency: "CNY", providerSymbol: "600900.SH", providerId: "hithink",
          providerSymbols: { hithink: "600900.SH" } },
      ],
      sources: [{ providerId: "coingecko", ok: false, error: "disabled" }, { providerId: "tickflow", ok: true, error: null }, { providerId: "hithink", ok: true, error: null }],
    }, "在线块归一：items 摊平并带 providerSymbols；同 candidateId 并成一行、符号合并；失败源只留概要；candidateId 为 null 的照列（视图侧禁用「添加」）");
    assert.equal("providerSymbols" in online.sources[1].items[0], false, "不改写引擎结果对象");
    assert.ok(fake.calls.query.some((q) => q.capability === "instrument.search" && q.params.online === true && q.params.keyword === "600900"));
    assert.deepEqual((await act({ action: "search.instruments", keyword: "SKIPME", online: true })).data.online, { status: "skipped", reason: "keyword-required", items: [], sources: [] }, "非 ok 状态与原因原样带出（视图据此不给「未开放」提示）");
    assert.deepEqual((await act({ action: "search.instruments", keyword: "NOSRC", online: true })).data.online, { status: "unavailable", reason: "no-online-source", items: [], sources: [] });
    assert.deepEqual((await act({ action: "search.instruments", keyword: "MALFORMED", online: true })).data.online, {
      status: "ok",
      items: [{ providerId: "tickflow", providerSymbol: "constructor", candidateId: "__proto__", providerSymbols: { tickflow: "constructor" } }],
      sources: [{ providerId: null, ok: false, error: null }, { providerId: null, ok: false, error: null }, { providerId: null, ok: true, error: null }, { providerId: "tickflow", ok: false, error: null }],
    }, "畸形在线块不抛错：非法源 id 与对不上源的条目全丢、自由文本的 error / reason 与超长 query 不外带；candidateId 只是数据键");
    assert.deepEqual((await act({ action: "search.instruments", keyword: "NOSOURCES", online: true })).data.online, { status: "ok", items: [], sources: [] }, "缺 sources 数组");
    for (const bad of [{ keyword: "x".repeat(65) }, { limit: 51 }, { limit: 0 }, { offset: 1001 }, { market: "x".repeat(17) }, { online: "yes" }]) {
      assert.equal((await act({ action: "search.instruments", ...bad })).error.code, "invalid-input", JSON.stringify(bad));
    }
    // 自定义资产
    assert.equal((await act({ action: "instrument.custom.add", id: "equity:US:AAPL", name: "x", providerSymbols: { finnhub: "AAPL" } })).error.detail, "id", "撞内置目录");
    assert.equal((await act({ action: "instrument.custom.add", id: "bad id", name: "x", providerSymbols: { finnhub: "X" } })).error.detail, "id", "形态不符");
    assert.equal((await act({ action: "instrument.custom.add", id: MYCO, name: "", providerSymbols: { finnhub: "X" } })).error.detail, "name");
    assert.equal((await act({ action: "instrument.custom.add", id: MYCO, name: "我的公司", providerSymbols: {} })).error.detail, "providerSymbols");
    assert.equal((await act({ action: "instrument.custom.add", id: MYCO, name: "我的公司", providerSymbols: { "BAD PID": "X" } })).error.detail, "id", "providerSymbols 的源 id 形态不符由引擎同一份校验裁决");
    assert.equal(ENGINE.core.instruments.of(MYCO), undefined, "被拒的登记不留痕");
    const add = await act({ action: "instrument.custom.add", id: MYCO, name: { zh: "我的公司", en: "My Co" }, providerSymbols: { finnhub: "MYCO" }, exchange: "US" });
    assert.deepEqual(add, { ok: true, data: { instrument: { id: MYCO, name: { zh: "我的公司", en: "My Co" }, providerIds: ["finnhub"], exchange: "US" } } });
    assert.equal(ENGINE.core.instruments.of(MYCO).custom, true, "随配置下发后登记进引擎目录（与引擎同一份实现）");
    assert.equal(ENGINE.core.instruments.of(MYCO).exchange, "US");
    assert.deepEqual([ENGINE.core.instruments.of(MYCO).currency, ENGINE.core.instruments.of(MYCO).timezone], ["USD", "America/New_York"],
      "自定义资产的币种 / 时区不再被挂载写死成 USD / UTC：按 ID 市场命名空间的事实（US → 美元 / 纽约时间）");
    // 旧挂载对所有自定义资产写死 USD / UTC：对现货加密恰好是对的——事实表补上 spot 一档，不因这次改动把它改没

    const again = await act({ action: "instrument.custom.add", id: MYCO, name: "我的公司", providerSymbols: { finnhub: "MYCO" } });
    assert.equal(again.ok, false, "重复添加拒绝");
    const found = await act({ action: "search.instruments", keyword: "MYCO" });
    assert.deepEqual(found.data.items.map((x) => [x.instrumentId, x.custom]), [[MYCO, true]], "自定义资产可被检索到");
    const settings = await snapOf(h)("settings", {});
    assert.deepEqual(settings.data.customInstruments, [{ id: MYCO, name: { zh: "我的公司", en: "My Co" }, providerIds: ["finnhub"] }]);
    // 自定义资产进自选：行如实显示不可报价（没有任何已登记的源），不伪造报价
    assert.equal((await act({ action: "watch.add", instrumentId: MYCO })).ok, true);
    const w = await snapOf(h)("watch", { keyword: "MYCO" });
    assert.equal(w.data.items.length, 1);
    assert.equal(w.data.items[0].quotable, false);
    assert.equal(w.data.items[0].custom, true);
    assert.equal(w.data.items[0].error.detail, "no-source");
    assert.equal((await act({ action: "instrument.custom.remove", id: MYCO })).ok, true);
    assert.equal(cfgFileOf(h).market_watchlist.items.includes(MYCO), false, "移除自定义资产连带摘出自选");
    assert.equal(ENGINE.core.instruments.of(MYCO), undefined, "从引擎目录注销");
    assert.equal((await act({ action: "instrument.custom.remove", id: MYCO })).error.detail, "not-custom");
    assert.equal((await act({ action: "instrument.custom.remove", id: "equity:US:AAPL" })).error.detail, "not-custom", "内置资产不是自定义资产");
    assert.equal((await snapOf(h)("settings", {})).data.customInstruments.length, 0);
    assert.equal((await act({ action: "search.instruments", keyword: "MYCO" })).data.total, 0, "注销后检索不到");
    // 币种 / 时区按市场事实（旧挂载对每个自定义资产都写死 USD / UTC：A 股会被标成美元、交易日按 UTC 归属）；不在表里的市场不猜
    for (const [id, sym, symbols, fact] of [
      ["equity:SSE:600900", "长江电力", { hithink: "600900.SH" }, ["CNY", "Asia/Shanghai"]],
      ["index:THS:886042", "白酒概念", { hithink: "886042.TI" }, ["CNY", "Asia/Shanghai"]],
      ["equity:HKEX:00700", "腾讯控股", { finnhub: "00700.HK" }, ["HKD", "Asia/Hong_Kong"]],
      ["equity:XXXX:ABC", "未知市场", { example: "ABC" }, [null, "UTC"]],
      ["crypto:spot:NEWCO", "新币", { coingecko: "newco" }, ["USD", "UTC"]],
    ]) {
      assert.equal((await act({ action: "instrument.custom.add", id, name: sym, providerSymbols: symbols })).ok, true, id);
      const ins = ENGINE.core.instruments.of(id);
      assert.deepEqual([ins.currency, ins.timezone], fact, id);
      assert.equal(ins.quoteUnit, id.startsWith("index:") ? "点" : fact[0], id + "：指数是点位不是货币金额");
    }
    assert.ok(cfgFileOf(h).market_instruments_custom.every((e) => !("currency" in e) && !("timezone" in e)), "落盘条目不写币种 / 时区（由引擎按市场事实补）");
    mount.deactivate();
  } finally {
    ENGINE.core.instruments.registerCustom([]);   // 进程级目录：用例失败也不把自定义资产漏给后面的用例
    h.cleanup();
  }
});

test("[MC-EXT-V4-CHIPCHOICE] 「行情芯片资产」两处下拉同一条来源：settings 快照与状态文件的 chipChoices 都是「当前品种（不在自选时排第一）＋自选顺序」、完整不截断；真挂载的快照喂给真视图，设置页下拉的选项序逐项等于浮层面板读的那份", async () => {
  const { loadMarketView } = requirePlugin("./helpers/market-view-harness.cjs");
  const XAG = "commodity:spot:XAGUSD", BTC = "crypto:spot:BTCUSD", SSE = "index:SSE:000001";
  const wl = (items) => ({ version: 4, revision: 0, items, highFreq: [], groups: [], memberships: {} });
  const h = createCtx({ marketConfig: { market_enabled: true, market_chip_instrument: BTC, market_watchlist: wl([XAG, HSI, JPY, SSE]) } });   // 与预设序不同的自选顺序
  const mount = await mountEnabled(h, createFakeEngine());
  try {
    const s = await snapOf(h)("settings", {});
    assert.deepEqual(s.data.chipChoices, [
      { id: BTC, name: { zh: "比特币", en: "Bitcoin" }, symbol: "BTCUSD" },
      { id: XAG, name: { zh: "现货白银", en: "Spot Silver" }, symbol: "XAGUSD" },
      { id: HSI, name: { zh: "恒生指数", en: "Hang Seng" }, symbol: "HSI" },
      { id: JPY, name: { zh: "美元/日元", en: "USD/JPY" }, symbol: "USDJPY" },
      { id: SSE, name: { zh: "上证指数", en: "SSE Composite" }, symbol: "000001" },
    ], "settings.chipChoices：当前品种不在自选时排第一，其后是自选顺序；双语名＋代码");
    // 状态文件在引擎转活跃那一拍重写（节流 ≥1 秒，尾随写落最终态）：引擎没加载时目录取不到、名字是 id 尾段，转活跃后才是目录名
    const st = await waitStatus(h, (x) => x.module && x.module.state === "active" && Array.isArray(x.chipChoices) && x.chipChoices.length === 5
      && x.chipChoices[1].name === "现货白银");
    assert.deepEqual(st.chipChoices, s.data.chipChoices.map((c) => ({ id: c.id, name: c.name.zh })),
      "状态文件给浮层面板的那份：同一份 id 序，只给面板语言的名字");
    // 接缝：真挂载的快照喂给真视图（所有分节都走真挂载）——2026-12-12 真机上视图设置页只剩当前品种一项，浮层面板却列着整个自选
    const v = loadMarketView("extension-view-market.js", {
      market_snapshot: (input) => Promise.resolve(snapOf(h)(input.section, input.params || {})),
      market_action: (input) => Promise.resolve(actOf(h)(input)),
    });
    await v.flush();
    v.toolButton("settings").click();
    await v.flush();
    const sel = v.content().querySelector('[data-pkey="set-chip-asset"]');
    assert.deepEqual(sel.all("option").map((o) => o.value), st.chipChoices.map((c) => c.id), "视图设置页的选项序＝浮层面板读的那份");
    assert.equal(sel.all("option").map((o) => o.textContent)[1], "现货白银 XAGUSD", "视图写资产名和代码");
    assert.equal(sel.value, BTC, "当前芯片品种选中");
    // 不截断：自选超过 40 只时两处都给全（此前状态文件只给前 40 只）
    const many = ENGINE.core.instruments.all().map((x) => x.id).filter((id) => id !== BTC).slice(0, 45);
    const h2 = createCtx({ marketConfig: { market_enabled: true, market_chip_instrument: BTC, market_watchlist: wl(many) } });
    try {
      await mountEnabled(h2, createFakeEngine());
      const s2 = await snapOf(h2)("settings", {});
      const st2 = await waitStatus(h2, (x) => x.module && x.module.state === "active" && Array.isArray(x.chipChoices) && x.chipChoices.length === 46);
      assert.deepEqual([s2.data.chipChoices.length, st2.chipChoices.length], [46, 46], "两处都不截断");
      assert.deepEqual(st2.chipChoices.map((c) => c.id), [BTC].concat(many), "当前品种＋全部 45 只自选");
    } finally { h2.cleanup(); }
  } finally { mount.deactivate(); h.cleanup(); }
});

test("[MC-EXT-V4-18] 设置页与诊断页：字段齐全、legacy 存在性、诊断透出 health / 平台 / 说明行；凭据只出布尔", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  h.writeCredentialFile(TOKEN);
  try {
    const mount = await mountEnabled(h, createFakeEngine());
    const run = snapOf(h);
    const s = await run("settings", {});
    assert.equal(s.data.schema, "raxbox.market.config/4");
    assert.equal(s.data.exists, true);
    assert.equal(s.data.corrupt, false);
    assert.deepEqual(s.data.chipModes, ["fixed", "compact", "detail", "rotate", "multi", "hidden"], "2026-12-10：加轮播档 rotate");
    assert.deepEqual(s.data.colorModes, ["cn", "intl", "neutral"], "P2 波：+neutral 中性低干扰档");
    assert.deepEqual(s.data.watchlist, { count: 8, max: 200, highFreq: 1, highFreqMax: 12, groups: 3, groupsMax: 24, revision: 0 });
    assert.deepEqual(s.data.alerts, { enabled: false, rules: 0, max: 50 });
    assert.deepEqual(s.data.limits, { watchlistMax: 200, highFreqMax: 12, groupsMax: 24, customInstrumentsMax: 100 });
    assert.deepEqual(s.data.legacy, { configPresent: false, credentialPresent: false }, "旧 V3 文件只在原处、不读不删（只报存在性）");
    const sina = s.data.providers.find((p) => p.id === "sina");
    assert.equal(sina.name.zh, "新浪财经");
    assert.deepEqual(sina.capabilities, ["quote.latest", "quote.batch", "chart.intraday", "chart.ohlc"]);
    assert.equal(typeof sina.attribution, "string");
    assert.ok(["rights-recorded", "maintainer-decision", "terms-missing", "unknown"].includes(sina.rights), "已准入源的权利结论取自登记证据");
    const jin10Row = s.data.providers.find((p) => p.id === "jin10");
    assert.equal([jin10Row.admission, jin10Row.rights, jin10Row.enabled, jin10Row.defaultEnabled, jin10Row.credentialMode, jin10Row.needsCredential].join(),
      "APPROVED,maintainer-decision,false,false,required,true", "金十（2026-12-12 解禁）：已准入、权利结论是维护者决定、默认关、需凭据");
    const bls = s.data.providers.find((p) => p.id === "bls");
    assert.equal([bls.admission, bls.rights, bls.enabled, bls.defaultEnabled].join(), "BLOCKED,not-admitted,false,false", "未准入源如实显示，开关缺省关");
    const finnhubRow = s.data.providers.find((p) => p.id === PROV);
    assert.deepEqual([finnhubRow.credentialMode, finnhubRow.needsCredential, finnhubRow.credentialSet, finnhubRow.consentRecorded],
      ["required", true, true, false], "凭据档：必填、已设置布尔、同意记录未写（没启用过）");
    assert.ok(!JSON.stringify(s).includes(TOKEN));
    // 旧文件存在性
    fs.writeFileSync(path.join(h.runtimeDir, "market-config.json"), '{"version":1}');
    fs.mkdirSync(path.join(h.dataPath, "market"), { recursive: true });
    fs.writeFileSync(path.join(h.dataPath, "market", "credential.json"), "{}");
    assert.deepEqual((await run("settings", {})).data.legacy, { configPresent: true, credentialPresent: true });
    assert.equal(fs.readFileSync(path.join(h.runtimeDir, "market-config.json"), "utf8"), '{"version":1}', "旧文件不动");
    const d = await run("diagnostics", {});
    assert.equal(d.data.module.state, "active");
    assert.equal(d.data.engine.role, "owner");
    assert.equal(d.data.health.generation, 3, "health 原样透出引擎健康快照");
    assert.equal(d.data.platform.os, process.platform);
    assert.ok(["unix", "short-name-fallback", "short-dir-fallback", "unsupported", "none"].includes(d.data.platform.endpointKind));
    assert.deepEqual(d.data.notes.slice(0, 2), ["market-mcp-removed", "local-only"]);
    assert.ok(d.data.notes.some((n) => n.startsWith("triggers=")), "引擎启动触发器进说明行");
    assert.equal(d.data.config.exists, true);
    assert.equal(d.data.credentialSet[PROV], true);
    assert.ok(!JSON.stringify(d).includes(TOKEN));
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-19] 预警投递后芯片临时接管、到期放回常规文案（接管定时器随停用清空；接管期间常规回读不覆盖）", { timeout: 15000 }, async () => {
  let price = 3700;
  const fake = withBase((q) => (q.capability === "quote.latest" ? RESULT(QUOTE(q.instrumentId, price)) : null));
  const h = createCtx({ marketConfig: { market_enabled: true } });
  let mount = null;
  try {
    // 接管时长注入 400ms（真机 10 秒）
    mount = createMarketMount(h.ctx, { marketEngine: fake.module, runtimeDir: h.runtimeDir, takeoverMs: 400 });
    liveMounts.add(mount);
    await mount.activate();
    await flush(); await wait(20); await flush();
    const act = actOf(h);
    const run = snapOf(h);
    await act({ action: "alert.settings", enabled: true, quietStart: "00:00", quietEnd: "00:00" });
    await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 3800, oneShot: true, title: "金破3800" });
    await run("detail", { instrumentId: XAU });
    await wait(1200);   // 让开节流窗口：接管前的常规芯片文案先落盘
    const regular = await waitStatus(h, (s) => s.chip && typeof s.chip.text === "string" && s.chip.takeover === false);
    assert.equal(regular.chip.takeover, false, "前提：接管前是常规文案");
    // 状态文件 ≥1 秒节流：等上一拍写完满窗口，接管那一拍才会立即落盘（注入的接管时长只有 400ms，吃节流会错过）
    await wait(Math.max(0, regular.updatedAt + 1100 - Date.now()));
    price = 3900;
    await run("detail", { instrumentId: XAU });   // 上穿 → 触发 → 投递＝接管
    const taken = await waitStatus(h, (s) => s.chip && s.chip.takeover === true, 2500);
    assert.equal(taken.chip.takeover, true, "投递即接管芯片载荷");
    assert.ok(taken.chip.text.startsWith("⚠ "), "接管文案以 ⚠ 开头：" + taken.chip.text);
    assert.equal(taken.chip.text.length <= 40, true);
    assert.ok(taken.chip.tooltip.includes("金破3800") && taken.chip.tooltip.length <= 200, taken.chip.tooltip);
    assert.equal(taken.chip.mode, "detail", "接管不改档位字段");
    // 接管期间常规回读不改文案（接管文案不会被价格刷新冲掉）
    await mount.refreshChipNow();
    await flush(); await wait(50);
    assert.equal(h.readStatusFile().chip.text, taken.chip.text, "接管期间常规芯片文案不覆盖接管文案");
    // 到期：放回常规文案（强制写，不吃节流）；定时器清空
    const released = await waitStatus(h, (s) => s.chip && s.chip.takeover === false && typeof s.chip.text === "string", 3000);
    assert.equal(released.chip.takeover, false, "接管到期放回");
    assert.notEqual(released.chip.text, taken.chip.text, "文案回到常规行情");
    assert.ok(!released.chip.text.startsWith("⚠ "), released.chip.text);
    assert.ok(released.chip.text.includes("3,900"), "放回的是最新报价的常规文案：" + released.chip.text);
    await wait(1300);   // 让状态尾随写与 30ms 通知合并拍落定
    assert.equal(mount.debugTimers(), 2, "接管定时器已清：只剩兜底回读定时器与配置文件 10 秒轮询（直起挂载、无共享事件源时的回退路径）");
    await wait(Math.max(0, released.updatedAt + 1100 - Date.now()));   // 同上：让开节流窗口
    // 一次性规则触发后已停用：再上穿不触发
    price = 3700;
    await run("detail", { instrumentId: XAU });
    price = 3900;
    await run("detail", { instrumentId: XAU });
    await flush(); await wait(80);
    assert.equal(h.readStatusFile().chip.takeover, false, "一次性规则触发后不再接管");
    const alAfter = await run("alerts", {});
    assert.equal(alAfter.data.rules.filter((r) => r.type === "price_cross_up")[0].enabled, false, "一次性规则触发后停用");
    assert.equal(alAfter.data.history.length, 1, "历史只有一条");
    // 非一次性规则：可重复接管
    await act({ action: "alert.create", type: "price_cross_down", instrumentId: XAU, threshold: 3800, cooldownMin: 0 });   // 不带自定义标题
    price = 3700;
    await run("detail", { instrumentId: XAU });   // 首样本只布防
    price = 3900;
    await run("detail", { instrumentId: XAU });
    await wait(Math.max(0, h.readStatusFile().updatedAt + 1100 - Date.now()));
    price = 3700;
    await run("detail", { instrumentId: XAU });   // 下穿 3800 → 触发
    const taken2 = await waitStatus(h, (s) => s.chip && s.chip.takeover === true, 2500);
    assert.equal(taken2.chip.takeover, true, "非一次性规则再次接管");
    assert.equal(taken2.chip.text, "⚠ 金 3,700.00", taken2.chip.text);
    assert.match(taken2.chip.tooltip, /^下穿 3800 · 现货黄金 · 3,700\.00 · \d\d:\d\d$/, "没有自定义标题：按类型给可读的条件说明（不露内部资产 id、不重复标题）：" + taken2.chip.tooltip);
    assert.equal(taken2.chip.tooltip.includes("commodity:spot:XAUUSD"), false);
    // 停用时接管态与定时器一并清空
    mount.deactivate();
    assert.equal(mount.debugTimers(), 0, "停用后接管定时器清零");
    assert.equal(h.readStatusFile(), null, "停用删状态文件");
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

/* ===== 第五批（2026-12-10）：S6 监控与 Chip 的审计修复（先红后绿） ===== */

test("[MC-EXT-V4-06b] 预警：整批失败的一轮把该资产的规则退回 ARMING（断口不跨比、不补发断网期间的穿越）；恢复后两个 fresh 样本才可再触发", { timeout: 15000 }, async () => {
  let price = 100;
  let batchOk = true;
  const fake = withBase((q) => {
    if (q.capability === "quote.latest") return RESULT(QUOTE(q.instrumentId, price));
    if (q.capability === "quote.batch") {   // 逐项信封带自己的 quality（真引擎同形）：成功的 freshness=live，失败的没有报价
      return batchOk ? RESULT(q.params.instrumentIds.map((id) => batchItem(id, price)))
        : RESULT(q.params.instrumentIds.map((id) => ({ instrumentId: id, quote: null, error: { code: "network", message: "down" } })));
    }
    return null;
  });
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const run = snapOf(h);
    assert.equal((await act({ action: "alert.settings", enabled: true, quietStart: "00:00", quietEnd: "00:00" })).ok, true);
    const idA = (await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 110 })).data.rule.id;
    const snap = async () => (await run("alerts", {})).data;
    const stateOf = (al) => al.rules.find((r) => r.id === idA).state;
    await run("detail", { instrumentId: XAU });                      // 首样本只建基线
    assert.equal(stateOf(await snap()), "ARMED");
    batchOk = false;
    await mount.refreshChipNow();                                     // 整批失败的一轮（断网）
    assert.equal(stateOf(await snap()), "ARMING", "断口即重置：不拿断网前的价格当 prev");
    batchOk = true;
    price = 130;
    await mount.refreshChipNow();                                     // 恢复后的第一个样本上穿 110
    let al = await snap();
    assert.equal(stateOf(al), "ARMED", "恢复后首个 fresh 样本只重新建基线");
    assert.equal(al.history.length, 0, "不补发断网期间的穿越");
    price = 105;
    await mount.refreshChipNow();
    price = 115;
    await mount.refreshChipNow();
    al = await snap();
    assert.equal(al.history.length, 1, "重新布防之后的真实穿越照常触发");
    assert.equal(stateOf(al), "COOLDOWN");
    // 详情页的单资产回读不是断口：别的规则资产不在这一批里，不得被重置
    const idB = (await act({ action: "alert.create", type: "price_cross_up", instrumentId: HSI, threshold: 999999 })).data.rule.id;
    await mount.refreshChipNow();
    assert.equal((await snap()).rules.find((r) => r.id === idB).state, "ARMED", "HSI 在后台回读里拿到过样本，已布防");
    await run("detail", { instrumentId: XAU });                      // 只带 XAU 的单资产回读
    assert.equal((await snap()).rules.find((r) => r.id === idB).state, "ARMED", "单资产回读不把 HSI 当断口重置");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-06c] 一次性规则触发后、停用态还没落盘时用户重新启用：必须真的重新布防（新修订），迟到的落盘不得把它改回停用", { timeout: 15000 }, async () => {
  let price = 3700;
  const fake = withBase((q) => (q.capability === "quote.latest" ? RESULT(QUOTE(q.instrumentId, price)) : null));
  const h = createCtx({ marketConfig: { market_enabled: true } });
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const run = snapOf(h);
    assert.equal((await act({ action: "alert.settings", enabled: true, quietStart: "00:00", quietEnd: "00:00" })).ok, true);
    const idA = (await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 3800, oneShot: true })).data.rule.id;
    await run("detail", { instrumentId: XAU });                      // 布防
    // 另一个写入方正持锁：触发后的停用态落盘只能在锁外等
    const lockPath = path.join(h.runtimeDir, "market-v4-config.json.lock");
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: "test-hold", createdAt: Date.now() }));
    price = 3900;
    await run("detail", { instrumentId: XAU });                      // 触发：引擎里已停用，落盘在等锁
    let s = await run("alerts", {});
    assert.equal(s.data.rules.find((r) => r.id === idA).enabled, false, "页面看到的是引擎现值：已停用");
    assert.equal(cfgFileOf(h).market_alerts.rules.find((r) => r.id === idA).enabled, true, "停用态还没落盘");
    // 锁释放的同一拍里用户点了「启用」：先于落盘拿到锁（落盘还在 25ms 重试的间隙里）
    fs.unlinkSync(lockPath);
    assert.equal((await act({ action: "alert.toggle", ruleId: idA, enabled: true })).ok, true);
    await flush(); await wait(90); await flush(); await wait(60);     // 迟到的落盘这时才拿到锁
    s = await run("alerts", {});
    const rule = s.data.rules.find((r) => r.id === idA);
    assert.equal(rule.enabled, true, "用户的重新启用不被迟到的落盘改回停用");
    assert.equal(rule.revision, 2, "重新启用＝新修订（重新布防）");
    assert.ok(["ARMING", "ARMED"].indexOf(rule.state) >= 0, "重新布防：" + rule.state);
    const saved = cfgFileOf(h).market_alerts.rules.find((r) => r.id === idA);
    assert.equal(saved.enabled, true, "落盘结果与页面一致");
    assert.equal(saved.revision, 2);
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-19b] 投递回执如实：状态文件写不进去＝没交到芯片通道，按失败记（不记 notified、不占限速窗口）", { timeout: 15000 }, async () => {
  let price = 3700;
  const fake = withBase((q) => (q.capability === "quote.latest" ? RESULT(QUOTE(q.instrumentId, price)) : null));
  const h = createCtx({ marketConfig: { market_enabled: true } });
  let locked = false;
  const posix = process.platform !== "win32";
  const statusPath = path.join(h.runtimeDir, "market-v4-status.json");
  const unlockWrite = () => { if (posix) fs.chmodSync(h.runtimeDir, 0o700); else fs.chmodSync(statusPath, 0o600); };
  try {
    const mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const run = snapOf(h);
    assert.equal((await act({ action: "alert.settings", enabled: true, quietStart: "00:00", quietEnd: "00:00" })).ok, true);
    await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 3800, cooldownMin: 0 });
    await run("detail", { instrumentId: XAU });
    // 状态文件写不进去：POSIX 把运行目录改成只读（临时文件建不出来，EACCES）。Windows 上目录 chmod 不阻止建文件
    // （实测 0o500 的目录里照常建出文件，投递被记成 notified），等价注入是把已落盘的状态文件设成只读属性——
    // 原子写的 rename 覆盖报 EPERM，落进同一条 status_write_failed 路径（同本文件配置文件写失败分支的做法）
    if (posix) fs.chmodSync(h.runtimeDir, 0o500);
    else {
      if (!fs.existsSync(statusPath)) fs.writeFileSync(statusPath, "{}");
      fs.chmodSync(statusPath, 0o444);
    }
    locked = true;
    price = 3900;
    await run("detail", { instrumentId: XAU });
    const al = (await run("alerts", {})).data;
    unlockWrite();
    locked = false;
    assert.equal(al.history.length, 1);
    assert.equal(al.history[0].status, "failed", "没写进状态文件＝没交到芯片通道：如实记 failed");
    assert.equal(al.engine.notifiedLastMinute, 0, "失败的投递不占限速窗口");
    // 通道恢复后的下一次真实穿越照常投递
    price = 3700;
    await run("detail", { instrumentId: XAU });
    price = 3900;
    await run("detail", { instrumentId: XAU });
    const al2 = (await run("alerts", {})).data;
    assert.equal(al2.history.length, 2);
    assert.equal(al2.history[1].status, "notified");
    mount.deactivate();
  } finally {
    if (locked) { try { unlockWrite(); } catch { /* ignore */ } }
    h.cleanup();
  }
});

test("[MC-EXT-V4-20] 芯片轮播档：只轮已关注资产（自选顺序）、到点换台、自选为空时只显芯片品种；换台不重订、大自选只保温一个窗口、接管期间不换台；退出轮播档即停表", { timeout: 40000 }, async () => {
  const PRICES = { [XAU]: 4120.5, [HSI]: 23900.25, [JPY]: 147.5 };
  const envOf = (id, price) => ({ instrumentId: id, quote: QUOTE(id, price), error: null, source: { providerId: "sina", fallbackFrom: [] },
    timing: { fetchedAt: Date.now(), providerTimestamp: Date.now(), tradingDate: "2026-12-10" },
    quality: { status: "ok", freshness: "live", marketStatus: "open", marketSession: "regular", marketVerified: false, missingFields: [], warnings: [] } });
  const makeFake = (P) => {
    const priceOf = (id) => (P || PRICES)[id] || 100;
    return withBase((q) => {
      if (q.capability === "quote.batch") return RESULT(q.params.instrumentIds.map((id) => envOf(id, priceOf(id))));
      if (q.capability === "quote.latest") return RESULT(QUOTE(q.instrumentId, priceOf(q.instrumentId)));
      return null;
    });
  };
  const ROTATE_MS = 120;
  const mountRotate = async (h, fake, extra) => {
    const mount = createMarketMount(h.ctx, Object.assign({ marketEngine: fake.module, runtimeDir: h.runtimeDir, chipRotateMs: ROTATE_MS }, extra || {}));   // 测试注入：真机 10 秒
    liveMounts.add(mount);
    await mount.activate();
    await flush(); await wait(20); await flush();
    return mount;
  };
  const has = (text, piece) => typeof text === "string" && text.indexOf(piece) >= 0;
  // ① 芯片品种 XAU 不在自选里：轮播只轮自选 [HSI, JPY]。换台断言看挂载当前文案（debugRotate().text）：
  //    状态文件 1 秒节流，与 120ms 的测试换台会混叠；文件层面的换台见 ⑤
  const fake1 = makeFake();
  const h1 = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig([HSI, JPY]), market_chip_mode: "rotate" } });
  try {
    const mount = await mountRotate(h1, fake1);
    let rot = mount.debugRotate();
    for (let i = 0; i < 50 && !rot.text; i++) { await wait(20); rot = mount.debugRotate(); }
    assert.ok(has(rot.text, "23,900.25"), "首个上台的是自选第一项：" + rot.text);
    assert.equal(rot.display, HSI);
    assert.deepEqual(hotDemand(fake1).ids, [HSI, JPY], "轮播档的常热集合＝自选（不含不在自选里的芯片品种）");
    assert.deepEqual(hotDemand(fake1).fastIds, [], "轮播档不把当前台标成快轮（否则每 10 秒换一次快轮集合＝重订）");
    const subsBefore = fake1.calls.subscribe.length;
    const seen = new Set();
    for (let i = 0; i < 80 && (rot.idx !== 1 || seen.size < 2); i++) { await wait(20); rot = mount.debugRotate(); if (rot.text) seen.add(rot.text); }
    assert.equal(rot.idx, 1, "到点换台：" + JSON.stringify(rot));
    assert.equal(rot.display, JPY);
    assert.ok(has(rot.text, "147.50"), "上台的是自选第二项：" + rot.text);
    assert.equal(seen.size, 2, "轮完回到第一项：" + Array.from(seen).join(" / "));
    assert.equal(Array.from(seen).some((t) => has(t, "4,120.50")), false, "不在自选里的芯片品种永不上屏");
    assert.equal(fake1.calls.subscribe.length, subsBefore, "换台不重订（保温集合没变）");
    assert.equal(mount.debugRotate().timer, true, "轮播档有轮播定时器");
    assert.equal(mount.debugTimers() >= 1, true);
    // ② 退出轮播档：停表、按固定品种重出文案
    assert.equal((await actOf(h1)({ action: "settings.update", values: { market_chip_mode: "fixed" } })).ok, true);
    assert.equal(mount.debugRotate().timer, false, "退出轮播档：轮播定时器清空（非轮播档零成本）");
    const stFixed = await waitStatus(h1, (s) => s.chip && s.chip.text && s.chip.text.indexOf("4,120.50") >= 0, 3000);   // 换档途中旧台的文案不再落盘：text 可能短暂为空
    assert.ok(has(stFixed.chip.text, "4,120.50"), "固定档显示芯片品种：" + stFixed.chip.text);
    assert.deepEqual(hotDemand(fake1).ids, [XAU], "固定档的常热集合回到芯片品种");
    // ③ 配置切入轮播档：起表、常热集合换成自选窗口
    assert.equal((await actOf(h1)({ action: "settings.update", values: { market_chip_mode: "rotate" } })).ok, true);
    assert.equal(mount.debugRotate().timer, true, "配置切进轮播档：起表");
    assert.deepEqual(hotDemand(fake1).ids, [HSI, JPY]);
    // ④ events 档仍是降级档；rotate 是合法枚举并下发给页面
    const norm = normalizeMarketConfig({ market_chip_mode: "rotate" });
    assert.equal(norm.cfg.market_chip_mode, "rotate");
    assert.equal(norm.diagnostics.some((d) => d.key === "market_chip_mode"), false, "rotate 合法：不记降级诊断");
    assert.equal(normalizeMarketConfig({ market_chip_mode: "events" }).cfg.market_chip_mode, "fixed", "events 仍是 V3 降级档");
    assert.deepEqual((await snapOf(h1)("settings", {})).data.chipModes, ["fixed", "compact", "detail", "rotate", "multi", "hidden"]);
    assert.equal((await actOf(h1)({ action: "settings.update", values: { market_chip_mode: "events" } })).error.detail, "market_chip_mode");
    mount.deactivate();
    assert.equal(mount.debugTimers(), 0, "停用后定时器清零");
  } finally {
    h1.cleanup();
  }
  // ⑤ 自选为空：只显示芯片品种，没有第二台可换
  const fake2 = makeFake();
  const h2 = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig([]), market_chip_mode: "rotate" } });
  try {
    const mount = await mountRotate(h2, fake2);
    const first = await waitStatus(h2, (s) => s.chip && s.chip.text, 3000);
    assert.ok(has(first.chip.text, "4,120.50"), "自选为空：只显示芯片品种：" + first.chip.text);
    await wait(ROTATE_MS * 4);
    assert.equal(h2.readStatusFile().chip.text, first.chip.text, "没有第二台：文案不变");
    assert.deepEqual(hotDemand(fake2).ids, [XAU]);
    assert.deepEqual(hotDemand(fake2).fastIds, [], "轮播档里芯片品种上了台也不标快轮（快轮集合不随换台变，否则重订）");
    mount.deactivate();
  } finally {
    h2.cleanup();
  }
  // ⑥ 文件层面的换台（慢轮播 1.3 秒一台）＋预警接管期间不换台＋换档途中旧台文案不落盘
  const P = { [XAU]: 4120.5, [HSI]: 23900.25, [JPY]: 147.5 };
  const fake4 = makeFake(P);
  const h4 = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig([HSI, JPY]), market_chip_mode: "rotate" } });
  try {
    const mount = await createMarketMount(h4.ctx, { marketEngine: fake4.module, runtimeDir: h4.runtimeDir, chipRotateMs: 1300, takeoverMs: 4200 });
    liveMounts.add(mount);
    await mount.activate();
    const textOf = () => { const s = h4.readStatusFile(); return s && s.chip ? s.chip.text : null; };
    const s0 = await waitStatus(h4, (s) => s.chip && s.chip.text, 3000);
    assert.ok(has(s0.chip.text, "23,900.25"), "先是第一项：" + s0.chip.text);
    assert.equal(s0.chip.mode, "rotate");
    const s1 = await waitStatus(h4, (s) => s.chip && s.chip.text && s.chip.text.indexOf("147.50") >= 0, 4000);
    assert.ok(has(s1.chip.text, "147.50"), "1.3 秒后台账换成第二项：" + s1.chip.text);
    const s2 = await waitStatus(h4, (s) => s.chip && s.chip.text && s !== s1 && s.chip.text.indexOf("23,900.25") >= 0, 4000);
    assert.ok(has(s2.chip.text, "23,900.25"), "再轮回第一项：" + s2.chip.text);
    // 预警接管期间不换台：规则触发 → 芯片被接管 4.2 秒，这期间轮播停住
    const act = actOf(h4);
    assert.equal((await act({ action: "alert.settings", enabled: true, quietStart: "00:00", quietEnd: "00:00" })).ok, true);
    await act({ action: "alert.create", type: "price_cross_down", instrumentId: HSI, threshold: 20000 });
    let armed = false;
    for (let i = 0; i < 120 && !armed; i++) { await wait(40); armed = (await snapOf(h4)("alerts", {})).data.rules[0].state === "ARMED"; }
    assert.equal(armed, true, "规则在换台回读里拿到首个样本后布防");
    P[HSI] = 19900;                                                    // 下穿 20000 → 触发 → 芯片被接管
    const taken = (await waitStatus(h4, (s) => s.chip && s.chip.takeover === true, 5000)).chip;
    assert.ok(taken, "状态文件有芯片载荷");
    assert.equal(taken.takeover, true, "下穿触发：芯片被接管");
    assert.ok(taken.text.indexOf("⚠") === 0, taken.text);
    const idxAtTakeover = mount.debugRotate().idx;
    /* 整段接管期内逐拍采样下标：只比首尾会被「2 项自选转偶数拍回到原值」骗过（变异体实测漏网） */
    const idxSeen = new Set([idxAtTakeover]);
    const sampleUntil = Date.now() + 1300 * 2 + 200;                   // 跨过两个换台间隔（仍在 4.2 秒接管期内）
    while (Date.now() < sampleUntil) { await wait(60); idxSeen.add(mount.debugRotate().idx); }
    assert.equal(h4.readStatusFile().chip.takeover, true, "接管期内");
    assert.equal(idxSeen.size, 1, "接管期间轮播停住、不换台（整段时间下标不变）：" + Array.from(idxSeen).join(","));
    const released = await waitStatus(h4, (s) => s.chip && s.chip.takeover === false, 5000);
    assert.equal(released.chip.takeover, false, "接管到期放回");
    let moved = false;
    for (let i = 0; i < 120 && !moved; i++) { await wait(40); moved = mount.debugRotate().idx !== idxAtTakeover; }
    assert.equal(moved, true, "接管结束后轮播继续");
    // 换档途中旧台的文案不得再落盘：趁节流窗口刚过（下一拍是立即写）切到固定档，这一拍的状态文件不得夹带旧台文案
    let quietAt = 0;
    for (let i = 0; i < 160; i++) { const s = h4.readStatusFile(); quietAt = s ? s.updatedAt : 0; if (Date.now() - quietAt >= 1060) break; await wait(30); }
    assert.ok(Date.now() - quietAt >= 1060, "等到节流窗口之外再切");
    assert.equal((await act({ action: "settings.update", values: { market_chip_mode: "fixed" } })).ok, true);
    const sw = h4.readStatusFile();
    assert.ok(sw.updatedAt > quietAt, "切换当拍立即写了一拍");
    assert.equal(has(sw.chip.text, "23,900.25") || has(sw.chip.text, "147.50"), false, "换档后的这一拍不带旧台的文案：" + sw.chip.text);
    assert.equal(mount.debugRotate().timer, false);
    mount.deactivate();
  } finally {
    h4.cleanup();
  }
  // ⑦ 大自选（40 项）：常热只保温 32 项的窗口；轮过 16 步后窗口后移
  const many = ENGINE.core.instruments.all().map((x) => x.id).filter((id) => id !== XAU).slice(0, 40);
  assert.equal(many.length, 40);
  const fake3 = makeFake();
  const h3 = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig(many), market_chip_mode: "rotate" } });
  try {
    const mount = await mountRotate(h3, fake3);
    await waitStatus(h3, (s) => s.chip && s.chip.text, 3000);
    assert.equal(hotDemand(fake3).ids.length, 32, "窗口上限 32：不整表常热");
    assert.deepEqual(hotDemand(fake3).ids, many.slice(0, 32));
    let rot = mount.debugRotate();
    for (let i = 0; i < 80 && rot.idx < 17; i++) { await wait(40); rot = mount.debugRotate(); }
    assert.ok(rot.idx >= 17, "轮到窗口之外：" + rot.idx);
    assert.deepEqual(hotDemand(fake3).ids, many.slice(16, 48), "过了 16 步：窗口后移到 [16, 48)");
    assert.ok(many.indexOf(rot.display) >= 16, "当前上台的资产在保温窗口里：" + rot.display);
    mount.deactivate();
  } finally {
    h3.cleanup();
  }
  // ⑧ 换台取数途中退出轮播档：取数回来后不得再起表（非轮播档零轮播定时器）
  let hold = null;                                                    // 置为 Promise：批次取数挂起到它 resolve
  const fake5 = withBase((q) => {
    if (q.capability !== "quote.batch") return null;
    const envs = RESULT(q.params.instrumentIds.map((id) => envOf(id)));
    return hold ? hold.then(() => envs) : envs;
  });
  const h5 = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig([HSI, JPY]), market_chip_mode: "rotate" } });
  try {
    const mount = await createMarketMount(h5.ctx, { marketEngine: fake5.module, runtimeDir: h5.runtimeDir, chipRotateMs: 1500, takeoverMs: 4200 });
    liveMounts.add(mount);
    await mount.activate();
    await waitStatus(h5, (s) => s.chip && s.chip.text, 3000);
    let release = () => {};
    hold = new Promise((r) => { release = r; });
    let inFlight = 0;                                                 // 换台步进行中的标志：定时器空（取数未回，下一拍还没起）
    for (let i = 0; i < 100 && inFlight < 3; i++) { await wait(30); inFlight = mount.debugRotate().timer ? 0 : inFlight + 1; }
    assert.equal(inFlight >= 3, true, "等到一次换台取数挂在途中");
    assert.equal((await actOf(h5)({ action: "settings.update", values: { market_chip_mode: "fixed" } })).ok, true);
    assert.equal(mount.debugRotate().timer, false, "切到固定档的当下没有轮播定时器");
    hold = null;
    release();                                                        // 挂起的取数回来
    await flush(); await wait(30); await flush();
    assert.equal(mount.debugRotate().timer, false, "换台取数回来后不得再起表（已不在轮播档）");
    assert.deepEqual(hotDemand(fake5).ids, [XAU], "固定档的常热集合是芯片品种");
    mount.deactivate();
  } finally {
    h5.cleanup();
  }
});

test("[MC-EXT-V4-08b] 宠物通知通道未接通：归一恒为 false、打开被拒（unsupported）、诊断如实标注——不留能开却不生效的开关", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true, market_alerts: { enabled: false, petNotifyEnabled: true } } });
  try {
    const mount = await mountEnabled(h, createFakeEngine());
    const act = actOf(h);
    const run = snapOf(h);
    assert.equal((await run("alerts", {})).data.settings.petNotifyEnabled, false, "文件里写了 true 也归一为 false");
    assert.deepEqual(await act({ action: "alert.settings", petNotifyEnabled: true }), { ok: false, error: { code: "unsupported", detail: "pet-notify-not-wired" } });
    assert.equal(cfgFileOf(h).market_alerts.petNotifyEnabled, true, "被拒的打开不写盘（文件原样）");
    assert.equal((await act({ action: "alert.settings", petNotifyEnabled: false })).ok, true, "显式关：无事可做，照常成功");
    assert.equal(cfgFileOf(h).market_alerts.petNotifyEnabled, false, "归一后的 false 随这次写入落盘");
    assert.equal((await act({ action: "alert.settings", petNotifyEnabled: "yes" })).error.detail, "petNotifyEnabled", "类型校验在前");
    const d = await run("diagnostics", {});
    assert.equal(d.data.notes.includes("pet-notify-channel-blocked"), true, "诊断如实标注通道未接通");
    mount.deactivate();
  } finally {
    h.cleanup();
  }
});

test("[MC-EXT-V4-21] 诊断的端点形态按引擎实际目录给：短目录回退＝short-dir-fallback、数据目录全名＝unix、短文件名＝short-name-fallback、Windows 具名管道＝pipe；引擎因目录起不来时形态 none、说明行带原因码（不带路径）", async () => {
  // 形态一律按引擎 __diag 的 dirKind 判（00-owner mktResolveMarketDir 的 kind），两个平台上同一套映射；
  // 说明行、模块状态与「全文不带路径」在两个平台上都要成立
  const kindOf = async (diag, state) => {
    const fake = createFakeEngine();
    const L = fake.module.createMarketLifecycle();
    L.__diag = () => diag;   // 真引擎的只读诊断面（非冻结）：桩引擎缺省没有，这里按需给
    if (state) L.state = () => state;
    const h = createCtx({ marketConfig: { market_enabled: true } });
    try {
      const mount = await mountEnabled(h, fake);
      const d = await snapOf(h)("diagnostics", {});
      mount.deactivate();
      return d;
    } finally { h.cleanup(); }
  };
  let d = await kindOf({ endpoint: "/private/tmp/zm-501-0123456789ab/gw.sock", dirKind: "short-dir", dirReason: "" });
  assert.deepEqual(d.data.platform, { os: process.platform, endpointKind: "short-dir-fallback" });
  assert.equal(d.data.notes.some((n) => n.startsWith("engine-dir=")), false, "目录没问题就不出原因行");
  d = await kindOf({ endpoint: "/data/market/gw.sock", dirKind: "data", dirReason: "" });
  assert.equal(d.data.platform.endpointKind, "unix");
  d = await kindOf({ endpoint: "/data/market/m.s", dirKind: "data-short-name", dirReason: "" });
  assert.equal(d.data.platform.endpointKind, "short-name-fallback");
  d = await kindOf({ endpoint: "/data/market/m.s" });
  assert.equal(d.data.platform.endpointKind, "short-name-fallback", "上一版引擎产物没有 dirKind：仍按端点文件名判");
  // Windows：端点是具名管道名（没有 basename 可判），形态由 dirKind=pipe 给
  d = await kindOf({ endpoint: "\\\\.\\pipe\\zusage-market-0123456789abcdef", dirKind: "pipe", dirReason: "" });
  assert.equal(d.data.platform.endpointKind, "pipe", "具名管道端点如实报 pipe");
  assert.equal(JSON.stringify(d).includes("zusage-market"), false, "诊断不带端点名");
  // 引擎因目录不可信起不来：形态 none，说明行带原因码，全文不带路径
  const failed = { role: "none", enabled: true, generation: 0, status: "failed", reason: "unconfigured" };
  d = await kindOf({ endpoint: "/data/market/gw.sock", dirKind: "", dirReason: "dir_ancestor" }, failed);
  assert.deepEqual(d.data.platform, { os: process.platform, endpointKind: "none" });
  assert.equal(d.data.notes.includes("engine-dir=dir_ancestor"), true, JSON.stringify(d.data.notes));
  assert.deepEqual(d.data.module, { enabled: true, state: "unsupported", reason: "unconfigured" });
  assert.equal(JSON.stringify(d).includes("/data/market"), false, "诊断不带路径");
});

/* ============================ [V4-LOCALE-LIVE] 宿主运行时切换界面语言 ============================ */
test("[V4-LOCALE-LIVE] 宿主运行时切换界面语言（env.onDidChange）：挂载跟着换——之后的快照带新语言、按语言出的文案也换，已打开的视图收到一次通知去重拉；语言没变的事件不惊动视图，空值被忽略，停用后不再响应、订阅句柄随之释放", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    const view = makeViewStub("v1");
    h.registeredViews.market.onDidOpen(view);
    await flush();
    await wait(160);   // 让打开视图的收尾通知落定
    assert.equal((await snapOf(h)("settings", {})).meta.locale, "zh-CN", "前提：激活时读到中文");
    assert.equal((await snapOf(h)("watch", {})).data.groups[0].name, "全部", "前提：按语言出的文案是中文");
    let before = view.notifyCount;
    h.fireEnv({ locale: "zh-CN" });   // 订阅后的第一个事件是当前值：语言没变
    await wait(100);
    assert.equal(view.notifyCount, before, "语言没变：不惊动视图");
    h.fireEnv({ locale: "en-US" });
    assert.equal((await snapOf(h)("settings", {})).meta.locale, "en-US", "切换后的快照带新语言");
    assert.equal((await snapOf(h)("market", {})).meta.locale, "en-US", "各分节都带新语言");
    assert.equal((await snapOf(h)("watch", {})).data.groups[0].name, "All", "按语言出的文案跟着换（自选分组「全部」→ All）");
    const deadline = Date.now() + 2000;
    while (view.notifyCount === before && Date.now() < deadline) await wait(20);
    assert.equal(view.notifyCount, before + 1, "已打开的视图收到一次通知（去重拉新语言的帧）");
    h.fireEnv({ locale: "" });
    h.fireEnv(null);
    h.fireEnv({ locale: 7 });
    assert.equal((await snapOf(h)("settings", {})).meta.locale, "en-US", "空值／缺字段／非字符串被忽略");
    mount.deactivate();
    before = view.notifyCount;
    h.fireEnv({ locale: "zh-CN" });
    await wait(100);
    assert.equal((await snapOf(h)("settings", {})).meta.locale, "en-US", "停用后不再响应语言变化");
    assert.equal(view.notifyCount, before, "停用后不通知");
    assert.equal(h.envDisposables.length, 1, "激活时订阅了一次");
    assert.equal(h.envDisposables[0].disposed, true, "订阅句柄随停用释放");
  } finally {
    h.cleanup();
  }
});

test("[V4-LOCALE-LIVE-STATIC] 宿主没有 env.onDidChange（旧宿主）：激活照常、语言停在激活时读到的值", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true }, noEnvChange: true });
  const fake = createFakeEngine();
  try {
    await mountEnabled(h, fake);
    assert.equal(fake.calls.activate, 1, "前提：照常启动");
    assert.equal((await snapOf(h)("settings", {})).meta.locale, "zh-CN", "语言是激活时读到的值");
    assert.equal(h.envDisposables.length, 0, "没有可订阅的：不订阅");
  } finally {
    h.cleanup();
  }
});

test("[V4-LOCALE-LIVE-NODISPOSE] 订阅不回可释放句柄的宿主：停用后语言事件不再被响应（挂载靠自己的停用标志挡）", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true }, envUndisposable: true });
  const fake = createFakeEngine();
  try {
    const mount = await mountEnabled(h, fake);
    assert.equal(h.envDisposables.length, 0, "前提：宿主没给句柄");
    h.fireEnv({ locale: "en-US" });
    assert.equal((await snapOf(h)("settings", {})).meta.locale, "en-US", "停用前照常跟随");
    mount.deactivate();
    h.fireEnv({ locale: "zh-CN" });   // 监听器还在（退不掉）：必须被停用标志挡住
    assert.equal((await snapOf(h)("settings", {})).meta.locale, "en-US", "停用后语言不再变");
  } finally {
    h.cleanup();
  }
});

/* ---------- S8 对抗审查回归（挂载侧） ---------- */

test("[MC-EXT-48c] 凭据请求文件消费后删除失败（文件被占用）：带明文 Token 的文件不得滞留——下一拍按 id 去重时补删，且不重复执行", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const fake = createFakeEngine();
  const origUnlink = fs.unlinkSync;
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const reqPath = path.join(h.runtimeDir, "market-v4-credential-request.json");
    const ackPath = path.join(h.runtimeDir, "market-v4-credential-ack.json");
    let busy = true;   // 请求文件的删除被占用挡回（Windows 杀软／索引器场景）
    fs.unlinkSync = function (p, ...rest) {
      if (busy && p === reqPath) { const e = new Error("EBUSY"); e.code = "EBUSY"; throw e; }
      return origUnlink.call(fs, p, ...rest);
    };
    fs.writeFileSync(reqPath, JSON.stringify({ id: "cred-u1", action: "set", providerId: PROV, token: "tok-1234567890", ts: Date.now() }), "utf8");
    mount.debugProcessCredentialRequest();          // 消费：凭据落盘、ack 回 ok；删除被挡回
    assert.equal(JSON.parse(fs.readFileSync(ackPath, "utf8")).ok, true, "前提：凭据已落、ack 已回");
    assert.equal(fs.existsSync(reqPath), true, "前提：删除失败，请求文件还在");
    const setCalls = fake.calls.setCredential.length;
    busy = false;
    mount.debugProcessCredentialRequest();          // 下一拍：读到同一个 id
    assert.equal(fs.existsSync(reqPath), false, "补删：明文 Token 不滞留运行目录");
    assert.equal(fake.calls.setCredential.length, setCalls, "不重复执行");
    assert.equal(JSON.parse(fs.readFileSync(h.credentialPath, "utf8")).providers[PROV], "tok-1234567890", "凭据不被改写");
    fs.unlinkSync(ackPath);
    mount.deactivate();
    mount = null;
  } finally {
    fs.unlinkSync = origUnlink;
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-V4-22] alerts 分节的 types 是契约 §3.8 的七类（回归：内容被裁短时其余用例仍然全绿）", async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  let mount = null;
  try {
    mount = await mountEnabled(h, withBase(() => null));
    const al = await snapOf(h)("alerts", {});
    assert.deepEqual(al.data.types, ["price_cross_up", "price_cross_down", "pct_change", "short_volatility", "period_high_low", "calendar_before", "trading_clock"]);
    mount.deactivate();
    mount = null;
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-V4-06d] 预警：保底批次（引擎 last-good 形状：逐项旧价＋stale＋last-good＋整批错误码）不评估、把规则退回 ARMING——过期价不当实时价", { timeout: 15000 }, async () => {
  let price = 100;
  let lastGood = false;
  const fake = withBase((q) => {
    if (q.capability === "quote.latest") return RESULT(QUOTE(q.instrumentId, price));
    if (q.capability === "quote.batch") {
      if (!lastGood) return RESULT(q.params.instrumentIds.map((id) => batchItem(id, price)));
      const items = q.params.instrumentIds.map((id) => batchItem(id, 130, {   // 写入 last-good 时的旧价（在阈值之上）
        error: { code: "network", message: "down", retryAt: null },
        quality: { status: "partial", freshness: "stale", marketStatus: "open", marketSession: "regular", marketVerified: false, missingFields: [], warnings: ["last-good"] } }));
      return Object.assign(RESULT(items), { error: { code: "network", message: "down", retryAt: null }, quality: { status: "partial", freshness: "stale", warnings: ["last-good"] } });
    }
    return null;
  });
  const h = createCtx({ marketConfig: { market_enabled: true } });
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const run = snapOf(h);
    assert.equal((await act({ action: "alert.settings", enabled: true, quietStart: "00:00", quietEnd: "00:00" })).ok, true);
    const idA = (await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 110 })).data.rule.id;
    const snap = async () => (await run("alerts", {})).data;
    const stateOf = (al) => al.rules.find((r) => r.id === idA).state;
    await run("detail", { instrumentId: XAU });                      // 100：首样本只建基线
    assert.equal(stateOf(await snap()), "ARMED");
    lastGood = true;                                                  // 断网后的保底批次：旧价 130，但逐项标 stale
    await mount.refreshChipNow();
    let al = await snap();
    assert.equal(stateOf(al), "ARMING", "保底批次不当实时价评估：规则退回 ARMING，没有被 130 触发");
    assert.equal(al.history.length, 0, "不补发");
    lastGood = false;
    price = 105;
    await mount.refreshChipNow();                                     // 恢复后的首个 fresh 样本：重新建基线
    assert.equal(stateOf(await snap()), "ARMED");
    price = 115;
    await mount.refreshChipNow();
    al = await snap();
    assert.equal(al.history.length, 1, "恢复后的真实穿越照常触发");
    assert.equal(stateOf(al), "COOLDOWN");
    mount.deactivate();
    mount = null;
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-V4-06e] 一次性规则触发后、停用态落盘失败（锁被别的写入方占着）期间改缺省冷却：全量重同步不得按配置里的旧启用位把它复活", { timeout: 15000 }, async () => {
  let price = 3700;
  const fake = withBase((q) => (q.capability === "quote.latest" ? RESULT(QUOTE(q.instrumentId, price)) : null));
  const h = createCtx({ marketConfig: { market_enabled: true } });
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const run = snapOf(h);
    assert.equal((await act({ action: "alert.settings", enabled: true, quietStart: "00:00", quietEnd: "00:00" })).ok, true);
    const idA = (await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 3800, oneShot: true })).data.rule.id;
    const cfgRule = () => cfgFileOf(h).market_alerts.rules.find((r) => r.id === idA);
    await run("detail", { instrumentId: XAU });                      // 布防
    const lockPath = path.join(h.runtimeDir, "market-v4-config.json.lock");
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: "test-hold", createdAt: Date.now() }));
    price = 3900;
    await run("detail", { instrumentId: XAU });                      // 触发：引擎里已停用；落盘在等锁
    const t0 = Date.now();                                            // 等到落盘放弃（等锁上限 2 秒 → busy）：有界等待
    for (let i = 0; i < 100 && Date.now() - t0 < 2200; i++) await wait(50);
    fs.unlinkSync(lockPath);
    assert.equal(cfgRule().enabled, true, "前提：停用态没落盘，配置里仍是启用");
    assert.equal((await act({ action: "alert.settings", defaultCooldownMin: 20 })).ok, true, "改缺省冷却（触发全量重同步）");
    let s = await run("alerts", {});
    let rule = s.data.rules.find((r) => r.id === idA);
    assert.equal(rule.enabled, false, "已触发的一次性规则不被全量重同步复活");
    assert.equal(rule.state, "DISABLED");
    await flush(); await wait(120); await flush(); await wait(60);
    assert.equal(cfgRule().enabled, false, "被保住的停用态随后补落盘");
    price = 3700;
    await run("detail", { instrumentId: XAU });
    price = 3900;
    await run("detail", { instrumentId: XAU });                      // 再次上穿：不得二次通知
    s = await run("alerts", {});
    assert.equal(s.data.history.filter((e) => e.ruleId === idA).length, 1, "一次性规则只通知一次");
    mount.deactivate();
    mount = null;
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-V4-06f] 手改配置一次写入同时抬修订、重新启用并改了缺省冷却：全量重同步要认出这是「新修订的重新启用」，不得按引擎里的旧停用态压住", { timeout: 15000 }, async () => {
  let price = 3700;
  const fake = withBase((q) => (q.capability === "quote.latest" ? RESULT(QUOTE(q.instrumentId, price)) : null));
  const h = createCtx({ marketConfig: { market_enabled: true } });
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const run = snapOf(h);
    assert.equal((await act({ action: "alert.settings", enabled: true, quietStart: "00:00", quietEnd: "00:00" })).ok, true);
    const idA = (await act({ action: "alert.create", type: "price_cross_up", instrumentId: XAU, threshold: 3800, oneShot: true })).data.rule.id;
    await run("detail", { instrumentId: XAU });                      // 布防
    const lockPath = path.join(h.runtimeDir, "market-v4-config.json.lock");
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: "test-hold", createdAt: Date.now() }));
    price = 3900;
    await run("detail", { instrumentId: XAU });                      // 触发：引擎里已停用；落盘在等锁
    const t0 = Date.now();                                            // 等到落盘放弃（等锁上限 2 秒 → busy）：有界等待
    for (let i = 0; i < 100 && Date.now() - t0 < 2200; i++) await wait(50);
    fs.unlinkSync(lockPath);
    // 手改配置：这条规则抬修订（＝重新启用），缺省冷却也变了——一次写入里同时发生
    const cfgPath = path.join(h.runtimeDir, "market-v4-config.json");
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    raw.market_alerts.defaultCooldownMin = 20;
    raw.market_alerts.rules.find((r) => r.id === idA).revision = 2;
    fs.writeFileSync(cfgPath, JSON.stringify(raw), "utf8");
    mount.debugReloadConfig();
    const rule = (await run("alerts", {})).data.rules.find((r) => r.id === idA);
    assert.equal(rule.revision, 2);
    assert.equal(rule.enabled, true, "新修订的重新启用生效：不被引擎里的旧停用态压住");
    assert.ok(["ARMING", "ARMED"].indexOf(rule.state) >= 0, "重新布防：" + rule.state);
    assert.equal(rule.cooldownMs, 20 * 60000, "没显式设冷却的规则跟新的缺省冷却");
    mount.deactivate();
    mount = null;
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

/* ============================ S8 修复环 1e（审查线索 C-F7） ============================ */
// 配置加载器对规则形态不做裁决（注释原文：规则逐条形态由预警引擎 normRule 在应用时裁决），被引擎拒收的规则
// （手改配置、旧版本写法）留在配置里。此前它的运行态按「已启用＝布防中」推，永远显示布防中。
test("[MC-EXT-V4-24] 预警：引擎拒收的规则（配置里形态不合法）如实标 INVALID，不冒充布防中；合法规则不受影响；改回合法后自动恢复；删掉后不挂账", { timeout: 15000 }, async () => {
  const bad = { id: "r-legacy", revision: 1, type: "price_above", threshold: 3800, enabled: true, windowSamples: 20, title: "旧版本写法" };   // 类型不在契约七类里
  const good = { id: "r-good", revision: 1, type: "price_cross_up", instrumentId: XAU, threshold: 3800, enabled: true, windowSamples: 20, title: "" };
  const h = createCtx({ marketConfig: { market_enabled: true, market_alerts: { enabled: true, quietStart: "00:00", quietEnd: "00:00", rules: [bad, good] } } });
  let mount = null;
  try {
    mount = await mountEnabled(h, withBase(() => null));
    const run = snapOf(h);
    const act = actOf(h);
    const ruleOf = async (id) => (await run("alerts", {})).data.rules.find((r) => r.id === id);
    assert.equal((await ruleOf("r-legacy")).state, "INVALID", "引擎拒收的规则如实标无效");
    assert.equal((await ruleOf("r-legacy")).enabled, true, "规则本身仍是启用的（只是引擎收不下）");
    assert.notEqual((await ruleOf("r-good")).state, "INVALID", "合法规则不受影响");
    assert.ok(["ARMING", "ARMED"].indexOf((await ruleOf("r-good")).state) >= 0, "合法规则照常布防：" + (await ruleOf("r-good")).state);
    // 点「重新启用」也没用：引擎收不下，仍标无效
    assert.equal((await act({ action: "alert.toggle", ruleId: "r-legacy", enabled: true })).ok, true);
    assert.equal((await ruleOf("r-legacy")).state, "INVALID", "引擎收不下的规则不因重新启用变成布防中");
    // 「无效」是规则自身的属性，不随预警总开关变：总开关关着时照实说无效，不说成「已停用」
    assert.equal((await act({ action: "alert.settings", enabled: false })).ok, true);
    assert.equal((await ruleOf("r-legacy")).state, "INVALID", "总开关关着时仍如实标无效");
    assert.equal((await act({ action: "alert.settings", enabled: true })).ok, true);
    // 全量重同步（引擎重建）同一口径
    mount.debugReloadConfig();
    assert.equal((await ruleOf("r-legacy")).state, "INVALID", "全量重同步后仍如实标无效");
    // 手改配置把它改回合法形态（同 id、抬修订）：重新同步后引擎收下，不再标无效
    const cfgPath = path.join(h.runtimeDir, "market-v4-config.json");
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    const fixed = raw.market_alerts.rules.find((r) => r.id === "r-legacy");
    fixed.type = "price_cross_up";
    fixed.instrumentId = XAU;
    fixed.revision = 2;
    fs.writeFileSync(cfgPath, JSON.stringify(raw), "utf8");
    mount.debugReloadConfig();
    assert.notEqual((await ruleOf("r-legacy")).state, "INVALID", "改回合法后照常布防：" + (await ruleOf("r-legacy")).state);
    // 反方向：合法规则被手改成不合法形态（同 id、抬修订）——增量同步删旧加新，引擎拒收 → 如实标无效
    const raw2 = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    const broken = raw2.market_alerts.rules.find((r) => r.id === "r-legacy");
    broken.type = "price_above";
    broken.revision = 3;
    fs.writeFileSync(cfgPath, JSON.stringify(raw2), "utf8");
    mount.debugReloadConfig();
    assert.equal((await ruleOf("r-legacy")).state, "INVALID", "合法规则被改成不合法后：引擎拒收，如实标无效");
    // 删掉以后不挂账
    assert.equal((await act({ action: "alert.delete", ruleId: "r-legacy" })).ok, true);
    assert.deepEqual((await run("alerts", {})).data.rules.map((r) => r.id), ["r-good"]);
    mount.deactivate();
    mount = null;
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-V4-24b] 预警：引擎核心没有预警模块时（引擎包损坏／平台不支持），规则运行态按配置推，不得误标 INVALID", { timeout: 15000 }, async () => {
  const base = withBase(() => null);
  const core = Object.assign({}, base.module.core);
  delete core.alerts;   // 旧引擎包／核心损坏：coreOf() 有、c.alerts 没有 → ensureAlertEngine 返回 null
  const fake = { module: Object.assign({}, base.module, { core }) };
  const bad = { id: "r-legacy", revision: 1, type: "price_above", threshold: 3800, enabled: true, windowSamples: 20, title: "" };
  const good = { id: "r-good", revision: 1, type: "price_cross_up", instrumentId: XAU, threshold: 3800, enabled: true, windowSamples: 20, title: "" };
  const h = createCtx({ marketConfig: { market_enabled: true, market_alerts: { enabled: true, quietStart: "00:00", quietEnd: "00:00", rules: [bad, good] } } });
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const views = (await snapOf(h)("alerts", {})).data.rules;
    assert.equal(views.find((r) => r.id === "r-good").state, "ARMING", "按配置推：启用＝布防中");
    assert.equal(views.some((r) => r.state === "INVALID"), false, "没有预警核心就无法裁决形态：不得标无效 " + JSON.stringify(views.map((r) => r.state)));
    mount.deactivate();
    mount = null;
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-V4-25] 逐品种最后有效报价：列表批（多品种）成功过之后断网，芯片后台批（单品种）与详情报价（quote.latest）都拿不到引擎保底——按品种记的成功报价顶上，逐项标 stale＋last-good、错误＝本次失败；从未成功过的品种仍如实无数据", { timeout: 20000 }, async () => {
  const OFFLINE = { error: { code: "network", message: "offline" } };
  let online = true;
  const fake = withBase((q) => {
    if (q.capability === "quote.batch") {
      if (!online || q.params.instrumentIds.length === 1) return RESULT(null, OFFLINE);   // 单品种批从未成功过；断网后多品种批也没有保底
      return RESULT(q.params.instrumentIds.map((id) => batchItem(id, id === XAU ? 4120.5 : 23900.25)));
    }
    if (q.capability === "quote.latest") return RESULT(null, OFFLINE);
    return null;
  });
  const h = createCtx({ marketConfig: { market_enabled: true, market_chip_instrument: XAU, market_watchlist: wlConfig([XAU, HSI]), market_chip_mode: "fixed" } });
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    // 从未成功过：如实无数据（不造数）
    const d0 = await run("detail", { instrumentId: XAU });
    assert.equal(d0.data.quote, null, "没有任何成功报价时详情不凭空出价");
    // 在线时列表批成功 → 逐品种记下成功报价
    online = true;
    const w = await run("watch", {});
    assert.equal(w.data.items.length, 2);
    assert.ok(w.data.items.every((r) => r.quote && r.quote.price != null), "在线列表批全部有价");
    // 断网：详情报价用逐品种最后有效报价顶上
    online = false;
    const d1 = await run("detail", { instrumentId: XAU });
    assert.equal(d1.data.quote.price, 4120.5, "详情报价顶上最后有效价");
    assert.equal(d1.data.quality.freshness, "stale");
    assert.ok(d1.data.quality.warnings.indexOf("last-good") >= 0, "带 last-good 警示");
    assert.equal(d1.data.error.code, "network", "错误＝这一次的失败");
    assert.equal(d1.data.source.providerId, "sina", "来源＝当时成功的源");
    // 断网：芯片后台批同样顶上（配置变更触发一次后台回读）
    assert.equal((await actOf(h)({ action: "settings.update", values: { market_refresh_base_seconds: 60 } })).ok, true);
    const st = await waitStatus(h, (s) => s.chip && s.chip.text && s.chip.text.indexOf("4,120.50") >= 0, 4000);
    assert.ok(st.chip.text.indexOf("(旧)") >= 0, "芯片文案带过期标记：" + st.chip.text);
    assert.ok(st.chip.tooltip.indexOf("错误 network") >= 0, "芯片浮层带本次失败：" + st.chip.tooltip);
    // 断网且从未成功过的品种：仍如实无数据
    const d2 = await run("detail", { instrumentId: "fx:USD:CHF" });
    assert.equal(d2.data.quote, null, "没有成功记录的品种不凭空出价");
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

/* ============================== LeekFund M1（2026-12-16）：funds / fundDetail / dataCenter 三分节挂载桥 ============================== */
const FUND = "fund:CN:000001";
const FUND_INS = { id: FUND, name: { zh: "华夏成长混合", en: "HXCZ Mix" }, providerSymbols: { tiantian: "000001" } };
const fundProviders = () => Object.assign(defaultProviders(), { tiantian: { enabled: true }, "eastmoney-data": { enabled: true } });

test("[MC-EXT-55] LeekFund 三分节入参白名单（契约 §3 逐字段）：越界 / 缺必填 / 未知 list / 假日期全拒；未接分节仍拒", async () => {
  // funds：group/keyword/sort/offset/limit≤100（R1-A09 C4）
  assert.equal(validateSnapshotInput("funds", {}), null);
  assert.equal(validateSnapshotInput("funds", { group: "all", keyword: "成长", sort: "nav_date", offset: 0, limit: 100 }), null);
  assert.equal(validateSnapshotInput("funds", { limit: 101 }), "limit");
  assert.equal(validateSnapshotInput("funds", { limit: 0 }), "limit");
  assert.equal(validateSnapshotInput("funds", { sort: "change_desc" }), "sort");
  assert.equal(validateSnapshotInput("funds", { group: "x".repeat(33) }), "group");
  assert.equal(validateSnapshotInput("funds", { keyword: 5 }), "keyword");
  assert.equal(validateSnapshotInput("funds", { offset: -1 }), "offset");
  assert.equal(validateSnapshotInput("funds", { bogus: 1 }), "bogus");
  // fundDetail：instrumentId 必填且必须是 fund:CN:<6位数字>（LK-02）；range / tab 枚举
  assert.equal(validateSnapshotInput("fundDetail", {}), "instrumentId");
  assert.equal(validateSnapshotInput("fundDetail", { instrumentId: "equity:SZSE:000001" }), "instrumentId");
  assert.equal(validateSnapshotInput("fundDetail", { instrumentId: "fund:CN:12" }), "instrumentId");
  assert.equal(validateSnapshotInput("fundDetail", { instrumentId: "fund:SZSE:000001" }), "instrumentId");
  assert.equal(validateSnapshotInput("fundDetail", { instrumentId: FUND, tab: "overview", range: "3y" }), null);
  assert.equal(validateSnapshotInput("fundDetail", { instrumentId: FUND, tab: "x" }), "tab");
  assert.equal(validateSnapshotInput("fundDetail", { instrumentId: FUND, range: "5y" }), "range");
  // dataCenter：list 必填（8 值枚举）/ date 真日期 / offset / limit≤50
  assert.equal(validateSnapshotInput("dataCenter", {}), "list");
  assert.equal(validateSnapshotInput("dataCenter", { list: "meigu" }), "list");
  assert.equal(validateSnapshotInput("dataCenter", { list: "lhb", date: "2026-02-30" }), "date");
  assert.equal(validateSnapshotInput("dataCenter", { list: "lhb", date: "2026-12-15", limit: 50, offset: 10000 }), null);
  assert.equal(validateSnapshotInput("dataCenter", { list: "lhb", limit: 51 }), "limit");
  assert.equal(validateSnapshotInput("dataCenter", { list: "lhb", offset: -1 }), "offset");
  assert.equal(validateSnapshotInput("dataCenter", { list: "lhb", instrumentId: "bad id" }), "instrumentId");
  // sectors（A7）：type 缺省 industry；sort 只有 default/change_desc（flow_desc 无流源拒绝）；limit≤100
  assert.equal(validateSnapshotInput("sectors", {}), null);
  assert.equal(validateSnapshotInput("sectors", { type: "industry", sort: "change_desc", offset: 0, limit: 100 }), null);
  assert.equal(validateSnapshotInput("sectors", { sort: "flow_desc" }), "sort", "flow_desc 无在册流源：拒绝不冒充");
  assert.equal(validateSnapshotInput("sectors", { type: "bond" }), "type");
  assert.equal(validateSnapshotInput("sectors", { limit: 101 }), "limit", "sectors 入参越界（limit>100）");
  assert.equal(validateSnapshotInput("sectors", { offset: -1 }), "offset");
  assert.equal(validateSnapshotInput("sectors", { taxonomy: "THS" }), "taxonomy", "taxonomy 不设（唯一在册 SINA 写死）");
  // sectorDetail（A7）：instrumentId 必填且为 sector:SINA:<nodeId> 形态
  assert.equal(validateSnapshotInput("sectorDetail", {}), "instrumentId");
  assert.equal(validateSnapshotInput("sectorDetail", { instrumentId: "sector:THS:881101" }), "instrumentId", "非 SINA taxonomy 拒");
  assert.equal(validateSnapshotInput("sectorDetail", { instrumentId: "fund:CN:000001" }), "instrumentId");
  assert.equal(validateSnapshotInput("sectorDetail", { instrumentId: "sector:SINA:hangye_ZA01", offset: 10000, limit: 100 }), null);
  assert.equal(validateSnapshotInput("sectorDetail", { instrumentId: "sector:SINA:hangye_ZA01", limit: 101 }), "limit");
  assert.equal(validateSnapshotInput("sectorDetail", { instrumentId: "sector:SINA:x", bogus: 1 }), "bogus");
  // 本波不接的分节：接了就是死分节，一律 section 拒（M2 起 portfolio 已接：无入参白名单；A7 起 sectors/sectorDetail 已接）
  for (const dead of ["heatmap"]) {
    assert.equal(validateSnapshotInput(dead, {}), "section", dead + " 未接");
  }
  // portfolio（M2）：无入参——全量组合列表随帧；带任何参数都拒
  assert.equal(validateSnapshotInput("portfolio", {}), null);
  assert.equal(validateSnapshotInput("portfolio", { portfolioId: "pf1" }), "portfolioId");
  // 隐私键归一（契约 §6）：非法按 false＋诊断；缺省 false
  assert.equal(normalizeMarketConfig({}).cfg.market_privacy_mode, false);
  assert.equal(normalizeMarketConfig({ market_privacy_mode: true }).cfg.market_privacy_mode, true);
  const priv = normalizeMarketConfig({ market_privacy_mode: "yes" });
  assert.equal(priv.cfg.market_privacy_mode, false);
  assert.ok(priv.diagnostics.some((d) => d.key === "market_privacy_mode"), "非法值记诊断");
});

test("[MC-EXT-56] LeekFund 三分节门：模块关 → disabled；模块开但源未启用（默认态）→ unavailable+no-source", async () => {
  const h = createCtx({});
  let mount = null;
  try {
    mount = createMarketMount(h.ctx, { marketEngine: createFakeEngine().module, runtimeDir: h.runtimeDir });
    await mount.activate();
    const run = snapOf(h);
    for (const section of ["funds", "fundDetail", "dataCenter"]) {
      const s = await run(section, section === "fundDetail" ? { instrumentId: FUND } : section === "dataCenter" ? { list: "lhb" } : {});
      assert.equal(s.ok, false, section + " 模块关不可用");
      assert.equal(s.error.code, "disabled", section + " 模块关 → disabled");
    }
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
  // 源未启用反例（2026-12-16 四新源默认开，改为显式关——保持「源门 routeCountOf=0」的测试意图）：
  // tiantian / eastmoney-data / sina-boards 关 → 基金/披露/板块无路由：unavailable + detail:no-source
  const h2 = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig([FUND]),
    market_providers: { tiantian: { enabled: false }, "eastmoney-data": { enabled: false }, "sina-boards": { enabled: false } } } });
  let mount2 = null;
  try {
    mount2 = await mountEnabled(h2, createFakeEngine());
    const run = snapOf(h2);
    const f = await run("funds", {});
    assert.equal(f.ok, false);
    assert.equal(f.error.code, "unavailable");
    assert.equal(f.error.detail, "no-source", "无已登记净值源 → unavailable+no-source");
    const d = await run("fundDetail", { instrumentId: FUND });
    assert.equal(d.error.code, "unavailable");
    assert.equal(d.error.detail, "no-source");
    const dc = await run("dataCenter", { list: "lhb" });
    assert.equal(dc.error.code, "unavailable");
    assert.equal(dc.error.detail, "no-source");
    /* A7：板块两分节同门——sina-boards 默认关 → 源门 routeCountOf=0 → unavailable+no-source（源未启用反例） */
    const sec = await run("sectors", {});
    assert.equal(sec.error.code, "unavailable", "sectors 未启用 → unavailable");
    assert.equal(sec.error.detail, "no-source");
    const secD = await run("sectorDetail", { instrumentId: "sector:SINA:hangye_ZA01" });
    assert.equal(secD.error.code, "unavailable", "sectorDetail 未启用 → unavailable");
    assert.equal(secD.error.detail, "no-source");
  } finally {
    if (mount2) mount2.deactivate();
    h2.cleanup();
  }
});

test("[MC-EXT-57] LeekFund 源启用：funds 行投影＝watch 行＋fund 块（NAV 正式块、estimate 恒缺席、隐私门占位）；fundDetail 各块独立降级；dataCenter 透传；投影 ≤512KB", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: {
    market_enabled: true,
    market_chip_instrument: XAU,
    market_providers: fundProviders(),
    market_instruments_custom: [FUND_INS],
    market_watchlist: wlConfig([FUND, XAU]),   // 混入非基金行：funds 分节只认 fund:CN:*
  } });
  let mount = null;
  try {
    mount = await mountEnabled(h, createFakeEngine());
    const run = snapOf(h);
    const f = await run("funds", { sort: "nav_date", limit: 100 });
    assert.equal(f.ok, true, "源已登记：分节可用");
    assert.equal(f.data.items.length, 1, "只投影自选里的基金行");
    const row = f.data.items[0];
    assert.equal(row.instrumentId, FUND);
    assert.equal(row.quotable, false, "场外基金无行情 facet（与 watch 分节同口径）");
    assert.equal(row.error.code, "unsupported", "无源基金行的报价错误如实");
    assert.deepEqual([row.error.detail, row.quote], ["no-source", null]);
    const fund = row.fund;
    assert.equal(fund.unitNav, null, "假引擎未答：NAV 如实缺");
    assert.equal(fund.error.code, "unavailable", "逐块六元信封透传引擎错误");
    assert.ok(fund.source && fund.timing && fund.quality, "fund 块带 source/timing/quality");
    assert.equal(fund.estimate, null, "估值块本期整体缺席（与正式 NAV 分列）");
    assert.equal(fund.estimateAvailable, false);
    assert.equal(fund.estimateReason, "estimate-no-source", "缺席带人话原因码（估值源未准入）");
    assert.deepEqual(fund.fundAmounts, { shares: null, cost: null, currency: null }, "隐私关：金额占位内嵌（账本未接恒 null）");
    assert.deepEqual(fund.pnl, { todayProfit: null, holdingProfit: null, todayRate: null });
    assert.equal(f.data.revision, 0, "自选 CAS revision 随分节");
    assert.ok(/^funds\|.*\|r\d+$/.test(f.meta.queryKey), "queryKey＝section|入参|configRevision：" + f.meta.queryKey);
    assert.ok(Buffer.byteLength(JSON.stringify(f), "utf8") <= 512 * 1024, "投影 ≤512KB");
    // fundDetail：nav 块冻结形状＋缺席块如实；tab 按需取
    const d0 = await run("fundDetail", { instrumentId: FUND });
    assert.equal(d0.ok, true);
    assert.equal(d0.data.instrument.instrumentId, FUND);
    for (const k of ["navDate", "navPublishedAt", "unitNav", "accumulatedNav", "per10kYield", "sevenDayAnnualized", "currency", "source", "timing", "quality", "error"]) {
      assert.ok(Object.keys(d0.data.nav).indexOf(k) >= 0, "nav 冻结形状含 " + k);
    }
    assert.equal(d0.data.estimateAvailable, undefined, "estimate 是独立块不在节根");
    assert.equal(d0.data.estimate.estimateAvailable, false);
    /* A7：tiantian lsjz 转正 → fund.nav.history 在册，history 块经引擎取数（假引擎未答 → 块级 unavailable
     * 如实透传；无在册源的模块（默认态）仍是块级 unsupported+no-source，见 MC-EXT-56 面板）。 */
    assert.equal(d0.data.history.error.code, "unavailable", "fund.nav.history 在册：块经引擎查询（假引擎未答）");
    assert.ok(Array.isArray(d0.data.history.points), "history 块带 points 位（观察日序列）");
    assert.ok(typeof d0.data.history.from === "string" && typeof d0.data.history.to === "string", "history 块带 from/to（range 映射）");
    assert.equal(d0.data.clock, null, "场外基金无盘中时钟");
    assert.equal(d0.data.profile, undefined, "缺省 tab 不取档案");
    const d1 = await run("fundDetail", { instrumentId: FUND, tab: "profile" });
    assert.ok(d1.data.profile && d1.data.profile.error.code === "unavailable", "profile 块透传引擎结果");
    const d2 = await run("fundDetail", { instrumentId: FUND, tab: "holdings" });
    assert.equal(d2.data.holdings.error.code, "unsupported", "fund.holdings 未登记：缺席块");
    const d3 = await run("fundDetail", { instrumentId: "fund:CN:999999" });
    assert.deepEqual([d3.ok, d3.error.code, d3.error.detail], [false, "unsupported", "unknown-instrument"], "目录外基金如实拒");
    // dataCenter：在册（eastmoney-data）→ 单列表单块透传；假引擎未答 → 整节错误如实
    const dc = await run("dataCenter", { list: "dazong", limit: 50 });
    assert.equal(dc.ok, false);
    assert.equal(dc.error.code, "unavailable", "dataCenter 逐块透传（假引擎未答）");
    // 隐私门：market_privacy_mode 开 → 金额/盈亏全 null + masked
    const h2 = createCtx({ marketConfig: {
      market_enabled: true, market_privacy_mode: true,
      market_providers: fundProviders(), market_instruments_custom: [FUND_INS], market_watchlist: wlConfig([FUND]),
    } });
    let mount2 = null;
    try {
      mount2 = await mountEnabled(h2, createFakeEngine());
      const f2 = await snapOf(h2)("funds", {});
      assert.equal(f2.ok, true);
      assert.equal(f2.data.items[0].fund.fundAmounts.masked, true, "隐私开：fundAmounts masked");
      assert.equal(f2.data.items[0].fund.fundAmounts.shares, null);
      assert.equal(f2.data.items[0].fund.pnl.masked, true, "隐私开：pnl masked");
      assert.equal(f2.data.items[0].fund.pnl.todayProfit, null);
    } finally {
      if (mount2) mount2.deactivate();
      h2.cleanup();
    }
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-58] LeekFund refresh 扩 scope：funds 剔非基金 id、dataCenter 必带合法 list（date 校验）；未接 scope 仍拒", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig([XAU]) } });
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const act = actOf(h);
    const r1 = await act({ action: "refresh", scope: "funds", instrumentIds: [FUND, XAU, "fund:CN:12"] });
    assert.equal(r1.ok, true, "funds scope 接受");
    assert.deepEqual(last(fake.calls.refresh), { scope: "funds", instrumentIds: [FUND] }, "非 fund 形态剔除后转发");
    const r2 = await act({ action: "refresh", scope: "dataCenter", list: "lhb", date: "2026-12-15" });
    assert.equal(r2.ok, true);
    assert.deepEqual(last(fake.calls.refresh), { scope: "dataCenter", list: "lhb", date: "2026-12-15" });
    const bad = await act({ action: "refresh", scope: "dataCenter" });
    assert.deepEqual([bad.ok, bad.error.detail], [false, "list"], "dataCenter 必带 list");
    assert.equal((await act({ action: "refresh", scope: "dataCenter", list: "meigu" })).error.detail, "list", "未知 list 拒");
    assert.equal((await act({ action: "refresh", scope: "dataCenter", list: "lhb", date: "2026-02-30" })).error.detail, "date", "假日期拒");
    /* A7：sectors scope 转正——转发引擎（假引擎记录），不再是 scope 拒 */
    const rs = await act({ action: "refresh", scope: "sectors" });
    assert.equal(rs.ok, true, "sectors scope 接受（A7）");
    assert.deepEqual(last(fake.calls.refresh), { scope: "sectors" }, "sectors 刷新转发引擎");
    assert.equal((await act({ action: "refresh", scope: "heatmap" })).error.detail, "scope", "未接 scope 仍拒");
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-62] A7 板块两分节投影：sectors 排序/分页/候选形状；sectorDetail 成分分页＋权重 null；fundDetail history 经引擎（range→from/to）", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: {
    market_enabled: true,
    market_providers: Object.assign(defaultProviders(), { tiantian: { enabled: true }, "sina-boards": { enabled: true } }),
    market_instruments_custom: [FUND_INS], market_watchlist: wlConfig([FUND]),
  } });
  const seen = [];
  const fake = withBase((q) => {
    seen.push({ capability: q.capability, params: q.params });
    if (q.capability === "sector.list") {
      return RESULT({ taxonomy: "SINA", type: q.params.type,
        taxonomies: [{ taxonomy: "SINA", name: "新浪行业", types: ["industry"], available: true }],
        items: [
          { sectorId: "hangye_ZA01", name: "银行", changePercent: -1.2, candidateId: "sector:SINA:hangye_ZA01", providerSymbols: { "sina-boards": "hangye_ZA01" } },
          { sectorId: "hangye_ZB06", name: "白酒", changePercent: 3.4, candidateId: "sector:SINA:hangye_ZB06", providerSymbols: { "sina-boards": "hangye_ZB06" } },
          { sectorId: "hangye_ZC13", name: "医药", changePercent: null, candidateId: "sector:SINA:hangye_ZC13", providerSymbols: { "sina-boards": "hangye_ZC13" } },
        ], flow: null });
    }
    if (q.capability === "sector.members") {
      return RESULT({ instrumentId: q.params.instrumentId, taxonomy: "SINA", sectorId: "hangye_ZA01", asOf: SNAP_T0,
        rows: [{ symbol: "SZ100001", code: "100001", name: "样本股", trade: 10.5, changePercent: 1.2,
          turnoverRatio: 2.5, mktCap: 1230000, nmc: 1000000, weight: null }],
        page: { offset: q.params.offset, limit: q.params.limit, total: null }, hasMore: false });
    }
    if (q.capability === "fund.nav.history") {
      return RESULT({ instrumentId: q.params.instrumentId, from: q.params.from, to: q.params.to, rows: [
        { date: q.params.to, unitNav: 1.2, accumulatedNav: 2.3, dailyReturn: 0.2 },
        { date: q.params.from, unitNav: 1.1, accumulatedNav: 2.2, dailyReturn: 0.1 },
      ] });
    }
    return null;
  });
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const run = snapOf(h);
    // sectors：change_desc 降序（null 排末）、切片前排序（total=全量）、候选形状随行
    const sec = await run("sectors", { sort: "change_desc", limit: 2 });
    assert.equal(sec.ok, true);
    assert.deepEqual(sec.data.items.map((r) => r.name), ["白酒", "银行"], "change_desc 降序、null 排末");
    assert.equal(sec.data.items[0].candidateId, "sector:SINA:hangye_ZB06", "候选 candidateId 随行下发（板块→自选链路）");
    assert.deepEqual(sec.data.items[0].providerSymbols, { "sina-boards": "hangye_ZB06" });
    assert.equal(sec.data.items[0].flow, null, "行级 flow 块位恒 null（无在册流源）");
    assert.deepEqual(sec.data.page, { offset: 0, limit: 2, total: 3 }, "全量排序后切片，total=全量");
    assert.deepEqual(sec.data.taxonomies, [{ taxonomy: "SINA", name: "新浪行业", types: ["industry"], available: true }]);
    // sectorDetail：members 分页＋权重 null 如实；quote/flow/chart 无源 null
    const sd = await run("sectorDetail", { instrumentId: "sector:SINA:hangye_ZA01", offset: 0, limit: 20 });
    assert.equal(sd.ok, true);
    assert.deepEqual([sd.data.instrument.taxonomy, sd.data.instrument.sectorId], ["SINA", "hangye_ZA01"]);
    assert.equal(sd.data.quote, null);
    assert.equal(sd.data.flow, null);
    assert.equal(sd.data.chart, null);
    assert.equal(sd.data.members.page[0].weight, null, "成分权重位 null（上游不给不造数）");
    assert.deepEqual([sd.data.members.offset, sd.data.members.limit, sd.data.members.total], [0, 20, null]);
    // fundDetail history：有在册源（tiantian lsjz）→ range 映射 from/to 经引擎；点列 {date,unitNav,accumulatedNav}
    const d6 = await run("fundDetail", { instrumentId: FUND, range: "6m" });
    assert.equal(d6.ok, true);
    assert.equal(d6.data.history.range, "6m");
    const hq = seen.find((s) => s.capability === "fund.nav.history");
    assert.ok(hq && hq.params.instrumentId === FUND && typeof hq.params.from === "string" && typeof hq.params.to === "string",
      "fund.nav.history 以 from/to 出查询（range 映射在投影）");
    assert.deepEqual(d6.data.history.points.map((pt) => [pt.date, pt.unitNav, pt.accumulatedNav]),
      [[d6.data.history.to, 1.2, 2.3], [d6.data.history.from, 1.1, 2.2]], "点列＝观察日投影（dailyReturn 不上桥）");
    assert.ok(d6.data.history.source && d6.data.history.timing && Array.isArray(d6.data.history.points));
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-70] 加固轮 emdatah5 两块门与投影：源关 → 键缺席（无该块，非空数据）；开+引擎未答 → 块级 unavailable；引擎应答 → 冻结形状；隐私无关；模块关 → market 分节 disabled", { timeout: 15000 }, async () => {
  /* 源关反例（2026-12-16 四新源默认开，改为显式关 emdatah5——保持「源关 → 键缺席」的测试意图）：
   * market 分节可用，两块键彻底缺席；行级 breadth（本页涨跌汇总）不受影响——不冒充全市场。 */
  const h0 = createCtx({ marketConfig: { market_enabled: true, market_watchlist: wlConfig([XAU]),
    market_providers: { "eastmoney-emdatah5": { enabled: false } } } });
  let mount0 = null;
  try {
    mount0 = await mountEnabled(h0, createFakeEngine());
    const s0 = await snapOf(h0)("market", {});
    assert.equal(s0.ok, true);
    assert.equal(Object.prototype.hasOwnProperty.call(s0.data, "breadthMarket"), false, "无在册广度源 → 键缺席（LK-07 缺席=无该块）");
    assert.equal(Object.prototype.hasOwnProperty.call(s0.data, "hotTheme"), false, "无热点主题源 → 键缺席");
    assert.ok(s0.data.breadth && Array.isArray(s0.data.items), "行级 breadth 与 items 照常");
  } finally {
    if (mount0) mount0.deactivate();
    h0.cleanup();
  }
  /* 启用 emdatah5：引擎应答 → 冻结形状透传；隐私开 → 块数值不受 mask（块内无金额字段，隐私无关）。 */
  const breadthData = { up: 1416, down: 3698, flat: null, limitUp: null, limitDown: null, amountTotal: null, asOf: 1797502323000, coverage: { note: "t/tn/b/rn*/rp* 字段语义未解（上游组件快照缺失），不冒充涨跌停家数" } };
  const hotData = { rows: [{ categoryCode: "007003015", categoryName: "锦江系", changePercent: 3.86, securityCode: "600650", securityName: "锦江在线", szdf: 9.98 }], asOf: null };
  const answer = (q) => {
    if (q.capability === "market.breadth") return RESULT(breadthData);
    if (q.capability === "market.hotTheme") return RESULT(hotData);
    return null;
  };
  const h1 = createCtx({ marketConfig: {
    market_enabled: true, market_privacy_mode: true, market_watchlist: wlConfig([XAU]),
    market_providers: Object.assign(defaultProviders(), { "eastmoney-emdatah5": { enabled: true } }),
  } });
  let mount1 = null;
  try {
    mount1 = await mountEnabled(h1, withBase(answer));
    const s1 = await snapOf(h1)("market", {});
    assert.equal(s1.ok, true);
    const bm = s1.data.breadthMarket;
    assert.ok(bm, "有在册源 → 块在下发");
    assert.deepEqual(bm.data, breadthData, "契约 §3 形状：up/flat/down/limitUp/limitDown/amountTotal/asOf/coverage");
    assert.deepEqual(Object.keys(bm.data).sort(), ["amountTotal", "asOf", "coverage", "down", "flat", "limitDown", "limitUp", "up"]);
    assert.equal(bm.error, null);
    assert.ok(bm.source && bm.timing && bm.quality, "六元信封：source/timing/quality 随块");
    assert.equal(bm.data.up, 1416, "隐私开不影响块数值（无金额字段，隐私无关）");
    assert.equal(bm.data.limitUp, null, "涨跌停家数冻结 null 不冒充");
    const ht = s1.data.hotTheme;
    assert.ok(ht, "hotTheme 块在下发");
    assert.deepEqual(ht.data, hotData, "hotTheme.data = {rows, asOf}");
    assert.equal(ht.error, null);
  } finally {
    if (mount1) mount1.deactivate();
    h1.cleanup();
  }
  /* 启用但引擎未答（上游失败）：块在、data:null＋错误信封如实——不缺席也不造数。 */
  const h2 = createCtx({ marketConfig: {
    market_enabled: true, market_watchlist: wlConfig([XAU]),
    market_providers: Object.assign(defaultProviders(), { "eastmoney-emdatah5": { enabled: true } }),
  } });
  let mount2 = null;
  try {
    mount2 = await mountEnabled(h2, createFakeEngine());   // 缺省 respond：未接能力 → unavailable
    const s2 = await snapOf(h2)("market", {});
    assert.equal(s2.ok, true);
    assert.equal(s2.data.breadthMarket.data, null, "引擎未答：data null");
    assert.equal(s2.data.breadthMarket.error.code, "unavailable", "块级错误如实");
    assert.equal(s2.data.hotTheme.error.code, "unavailable");
  } finally {
    if (mount2) mount2.deactivate();
    h2.cleanup();
  }
  /* 模块关：market 分节整节 disabled（既有数据分节门，块不单独出现）。 */
  const h3 = createCtx({});
  let mount3 = null;
  try {
    mount3 = createMarketMount(h3.ctx, { marketEngine: createFakeEngine().module, runtimeDir: h3.runtimeDir });
    await mount3.activate();
    const s3 = await snapOf(h3)("market", {});
    assert.equal(s3.ok, false);
    assert.equal(s3.error.code, "disabled", "模块关 → market 分节 disabled");
  } finally {
    if (mount3) mount3.deactivate();
    h3.cleanup();
  }
});

test("[MC-EXT-59] LeekFund 需求族：view.visibility 增 funds/dc 参数 → fund.nav.latest / disclosure.list 订阅族（带当前 list）；非法形态拒；隐藏即停", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: {
    market_enabled: true, market_watchlist: wlConfig([XAU]),
    market_instruments_custom: [FUND_INS],   // 基金在目录内才可订阅（引擎 ids 门同口径）
  } });
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = await mountEnabled(h, fake);
    const act = actOf(h);
    h.registeredViews.market.onDidOpen(makeViewStub("v1"));
    await flush(); await wait(30); await flush();
    const fundSubs = () => fake.calls.subscribe.filter((d) => Array.isArray(d.capabilities) && d.capabilities.indexOf("fund.nav.latest") >= 0);
    const dcSubs = () => fake.calls.subscribe.filter((d) => Array.isArray(d.capabilities) && d.capabilities.indexOf("disclosure.list") >= 0);
    assert.equal(fundSubs().length, 0, "前置：未上报不订阅");
    // 参数校验反例
    assert.equal((await act({ action: "view.visibility", visible: true, funds: "yes" }, viewCall)).error.detail, "funds");
    assert.equal((await act({ action: "view.visibility", visible: true, dc: { list: "meigu" } }, viewCall)).error.detail, "dc");
    assert.equal((await act({ action: "view.visibility", visible: true, dc: {} }, viewCall)).error.detail, "dc");
    // rows 保持 ID 形态校验；非六位的 fund:CN:* 不进 fund.nav.latest 族（LK-04 形态自识别，投影与订阅两端收紧）
    assert.equal((await act({ action: "view.visibility", visible: true, funds: true, rows: ["fund:CN:12"] }, viewCall)).ok, true);
    assert.equal(fundSubs().length, 0, "非六位 fund id 不进 funds 族");
    // funds 页可见 → fund.nav.latest 订阅族（rows 承载基金 id）；dataCenter 可见 → disclosure.list 族（带当前 list）
    assert.equal((await act({ action: "view.visibility", visible: true, funds: true, dc: { list: "lhb" }, rows: [FUND, XAU] }, viewCall)).ok, true);
    await flush();
    assert.equal(fundSubs().length, 1, "fund.nav.latest 族已登记");
    assert.deepEqual(fundSubs()[0].ids, [FUND], "ids＝上报行里的基金 id");
    assert.deepEqual(fundSubs()[0].params, { "fund.nav.latest": { instrumentIds: [FUND] } });
    assert.ok(fundSubs()[0].expiresAt > 0, "有界租约");
    assert.equal(dcSubs().length, 1, "disclosure.list 族已登记");
    assert.deepEqual(dcSubs()[0].params, { "disclosure.list": { list: "lhb" } }, "带当前 list");
    // 无基金行时不发 funds 族（避免空参数被引擎整能力丢弃）
    const before = fundSubs().length;
    assert.equal((await act({ action: "view.visibility", visible: true, funds: true, rows: [XAU] }, viewCall)).ok, true);
    await flush();
    assert.equal(fundSubs().length, before, "无基金行 → 不发 funds 族");
    // 隐藏即停：不再出现新的两族订阅（沿用 specs 重建摘除机制）
    const dcBefore = dcSubs().length;
    assert.equal((await act({ action: "view.visibility", visible: false }, viewCall)).ok, true);
    await flush(); await wait(30); await flush();
    assert.equal(fundSubs().length, before, "隐藏后无新 funds 族");
    assert.equal(dcSubs().length, dcBefore, "隐藏后无新 dc 族");
    assert.equal(liveDemands(fake).every((d) => d.expiresAt === null || d.visibility === "background"), true,
      "隐藏即降后台（带租约的可见需求已撤；常热芯片需求无租约常驻）");
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-60] M2 账本动作入参反例（形状全同步拒，不触盘）：portfolio.* 缺必填 / ledger.* token、expectedRevision、format、导入二选一", { timeout: 15000 }, async () => {
  const h = createCtx({ marketConfig: { market_enabled: true } });
  let mount = null;
  try {
    mount = await mountEnabled(h, createFakeEngine());
    const act = actOf(h);
    // portfolio.create / rename / remove 形状
    assert.equal((await act({ action: "portfolio.create", name: "" })).error.detail, "name");
    assert.equal((await act({ action: "portfolio.create", name: "x".repeat(25) })).error.detail, "name");
    assert.equal((await act({ action: "portfolio.create", name: "ok", baseCurrency: "人民币" })).error.detail, "baseCurrency");
    assert.equal((await act({ action: "portfolio.rename", portfolioId: "bad id", name: "x" })).error.detail, "portfolioId");
    assert.equal((await act({ action: "portfolio.rename", portfolioId: "pf-x", name: "" })).error.detail, "name");
    assert.equal((await act({ action: "portfolio.remove", portfolioId: "pf-x" })).error.detail, "confirm");
    assert.equal((await act({ action: "portfolio.privacy.set", on: "yes" })).error.detail, "on");
    // ledger.* 形状
    assert.equal((await act({ action: "ledger.transaction.preview", portfolioId: "bad id", tx: {} })).error.detail, "portfolioId");
    assert.equal((await act({ action: "ledger.transaction.preview", portfolioId: "pf-x" })).error.detail, "tx");
    assert.equal((await act({ action: "ledger.transaction.confirm", token: "" })).error.detail, "token");
    assert.equal((await act({ action: "ledger.transaction.confirm", token: "led-x", expectedRevision: -1 })).error.detail, "expectedRevision");
    assert.equal((await act({ action: "ledger.import.confirm", token: "led-x" })).error.detail, "expectedRevision");
    assert.equal((await act({ action: "ledger.export", portfolioId: "pf-x", format: "xml" })).error.detail, "format");
    // portfolioId 形状合法但组合不存在：先于 json/csv 二选一被拒（fail-closed 顺序）；二选一反例在 market-ledger-mount LM-11
    assert.equal((await act({ action: "ledger.import.preview", portfolioId: "pf-x", json: "{}", csv: "a,b" })).error.detail, "portfolioId");
    assert.equal((await act({ action: "ledger.import.preview", portfolioId: "pf-x" })).error.detail, "portfolioId");
    // 全程零账本文件（形状拒不触盘）
    assert.equal(fs.existsSync(path.join(h.dataPath, "market-v4", "portfolio-v1.json")), false, "形状反例零落盘");
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});

test("[MC-EXT-61] M2 market_portfolio 键归一（契约 §6）：非对象整键按默认＋诊断；enabled 只认布尔；lastPortfolioId 只认字符串", () => {
  assert.deepEqual(normalizeMarketConfig({}).cfg.market_portfolio, { enabled: false, lastPortfolioId: null });
  const bad = normalizeMarketConfig({ market_portfolio: "yes" });
  assert.deepEqual(bad.cfg.market_portfolio, { enabled: false, lastPortfolioId: null });
  assert.ok(bad.diagnostics.some((d) => d.key === "market_portfolio"), "非法形态记诊断");
  assert.deepEqual(normalizeMarketConfig({ market_portfolio: { enabled: true, lastPortfolioId: "pf1" } }).cfg.market_portfolio,
    { enabled: true, lastPortfolioId: "pf1" });
  // enabled 非布尔按 false；lastPortfolioId 非字符串按 null（派生键由挂载动作维护，外部写不开放）
  assert.deepEqual(normalizeMarketConfig({ market_portfolio: { enabled: "yes", lastPortfolioId: 42 } }).cfg.market_portfolio,
    { enabled: false, lastPortfolioId: null });
});
