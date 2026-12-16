"use strict";
// 市场行情设置的跨层用例：主进程桥（domain-market-settings.cjs 的 market settings 区块，经 inject-main 具名切片直跑）、
// 行情扩展（plugins/…/extension-market.cjs）与浮层分区（05-market-settings.js + 01 分片的推送消费段）三方
// 对真实产物互咬。每条都是「真生产方 → 真消费方」，不用手写回包：主进程写的文件扩展读、扩展写的文件主进程读、
// 主进程真实推出的那一帧喂浮层真实的消费段（2026-12-05：两层各自单测全绿，推送通道却对不上）。
//
// V3 → V4 迁移（2026-12-09，Market V4.0，契约 B specs/market-v4-bridge-contract.md §8；用例顺序与主题不变）：
//  文件名   market-config.json / market-status.json → market-v4-config.json / market-v4-status.json（留证名随文件名）；
//           V3 文件互不相干（不读、不写、不删除）——各用例顺带锁
//  version  1 → 4（schema raxbox.market.config/4；version 不对的文件整份按默认）
//  数据源   4 个（三源准入 + 金十）→ 16 个（14 APPROVED，其中 tickflow / finnhub / jin10 / hithink 需凭据且默认关，金十
//           2026-12-12 解禁回 APPROVED、同花顺同日接入；2 个 BLOCKED）
//  自选     {items, highFreq, groups} → {version, revision, items, highFreq, groups, memberships}，缺失时落精选预设
//  字符串   三个对象键的 JSON 字符串形态 V4 起不再接受（V3 用例「两侧都读得出来」→「两侧都按默认读出、口径一致」）
//  状态行   「金十 Token：未设置」→「已设凭据 n/4」；准入数分母是 14 个已准入源；原因带人话 + 原始代码
//           （V3 的「引擎加载失败 / Windows 上暂不支持」两句在 V4 域改造时曾退回成只显代码，本文件锁定已恢复）
//  revision 自选修订号随 V4 自选形状；扩展侧 reorder 改走真实挂载动作（视图走的就是它）验 stale expectedRevision
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const { getInjectSlice, readOverlayPart } = require("./helpers/overlay-extract.cjs");
const { createScope } = require("../main-supervisor.cjs");
const { registerLostUpdateContract, registerRevisionContract, registerRevisionOnlyIncrementsContract } = require("./helpers/market-config-lock-contract.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "zu-market-rt-"));
const cfgPath = (dir) => path.join(dir, "market-v4-config.json");
const statusPath = (dir) => path.join(dir, "market-v4-status.json");
const v3CfgPath = (dir) => path.join(dir, "market-config.json");
const SCHEMA = "raxbox.market.config/4";
const CORRUPT_RE = /^market-v4-config\.json\.corrupt-\d+$/;
const j = (x) => JSON.parse(JSON.stringify(x));   // VM 域里的对象先落到宿主域再比
const XAU = "commodity:spot:XAUUSD";

const PRODUCT_IDS = ["sina", "tencent", "eastmoney", "coingecko", "coinbase", "frankfurter", "ustreasury", "fred", "fednews", "builtin-calendar",
  "tickflow", "finnhub", "bls", "twelvedata", "jin10", "hithink", "tiantian", "sina-boards", "eastmoney-data", "eastmoney-emdatah5"];   // 2026-12-16 LeekFund 线：三新源（默认关；顺序=登记表数组序）；加固轮：+eastmoney-emdatah5
const ADMISSION = {
  sina: "APPROVED", tencent: "APPROVED", eastmoney: "APPROVED", coingecko: "APPROVED", coinbase: "APPROVED", frankfurter: "APPROVED",
  ustreasury: "APPROVED", fred: "APPROVED", fednews: "APPROVED", "builtin-calendar": "APPROVED", tickflow: "APPROVED", finnhub: "APPROVED",
  bls: "BLOCKED", twelvedata: "BLOCKED", jin10: "APPROVED", hithink: "APPROVED",
  tiantian: "APPROVED", "eastmoney-data": "APPROVED",   // 2026-12-16：条款已审、冒烟后转正
  "sina-boards": "APPROVED",   // P2 波
  "eastmoney-emdatah5": "APPROVED",   // 加固轮 P3 波
};
// 需凭据的已准入源（2026-12-12 金十解禁进这一组，同花顺接入同组）；缺省启用：免 key 的 10 个源开，需凭据与 BLOCKED 的关
const NEEDS_CREDENTIAL = new Set(["tickflow", "finnhub", "jin10", "hithink"]);
const DEFAULT_ENABLED = Object.fromEntries(PRODUCT_IDS.map((id) => [id, ADMISSION[id] === "APPROVED" && !NEEDS_CREDENTIAL.has(id)]));
const DEFAULT_OFF = new Set(["tiantian", "eastmoney-data", "sina-boards", "eastmoney-emdatah5"]);   // 冒烟后转正（域 MARKET_PROVIDER_DEFAULT_OFF 同口径）
for (const id of DEFAULT_OFF) DEFAULT_ENABLED[id] = false;
const providersOf = (overrides) => j(Object.fromEntries(PRODUCT_IDS.map((id) => [id, { enabled: overrides && overrides[id] !== undefined ? overrides[id] : DEFAULT_ENABLED[id] }])));
const ALL_OFF = () => Object.fromEntries(PRODUCT_IDS.map((id) => [id, { enabled: false }]));
const PRESET = {
  version: 4, revision: 0,
  items: [XAU, "commodity:spot:XAGUSD", "index:SSE:000001", "index:HKEX:HSI", "index:US:SPX", "fx:USD:JPY", "crypto:spot:BTCUSD", "macro:US:DGS10"],
  highFreq: [XAU],
  groups: [{ id: "indices", name: "指数", builtin: true }, { id: "metals", name: "贵金属", builtin: true }, { id: "crypto", name: "加密", builtin: true }],
  memberships: { indices: ["index:SSE:000001", "index:HKEX:HSI", "index:US:SPX"], metals: [XAU, "commodity:spot:XAGUSD"], crypto: ["crypto:spot:BTCUSD"] },
};
const EMPTY_WATCHLIST = { version: 4, revision: 0, items: [], highFreq: [], groups: [], memberships: {} };
// 两侧共有的配置键（扩展另管预警 / 书签 / 自定义资产；主进程域不回显它们）
// M3：market_chip_template 入共有集（两侧同口径：string ≤120，非法回空）。
// market_chip_portfolio_summary 不入共有集：它与 market_privacy_mode 的联动（true+privacy→按 false 生效）
// 只有挂载深度归一做（域不镜像 privacy 键），privacy:on 的文件两侧读出不同属预期——专项用例钉这个差异。
const SHARED_KEYS = ["market_enabled", "market_nav_enabled", "market_chip_enabled", "market_chip_instrument", "market_chip_mode", "market_color_mode",
  "market_chip_template",
  "market_refresh_base_seconds", "market_providers", "market_provider_consents", "market_routes", "market_watchlist"];

/* 行情扩展：运行目录指到临时目录后再加载（隔离，绝不碰 ~/.zcode） */
process.env.ZUSAGE_PLUGIN_RUNTIME = tmp();
const ext = require("../plugins/zcode-token-usage-statusbar/extension-market.cjs");

/* 主进程桥：market settings 区块整段切片直跑（真 fs / path / 真作用域）。沙箱里故意不放 pushOnce——推帧若走错通道会
 * 直接抛 ReferenceError。 */
const openedScope = () => { const scope = createScope(1, { fs, timers: { setTimeout, clearTimeout, setInterval, clearInterval } }); scope._open(); return scope; };
function makeMain(dir, stubs = {}) {
  const sandbox = Object.assign({
    JSON, Object, Array, String, Number, Math, Promise, Date, fs, path, process, setTimeout, clearTimeout, opTimeout: setTimeout,
    randomBytes: (n) => require("node:crypto").randomBytes(n),   // 配置锁 token（ADR D25）与主进程同款
    scope: openedScope(),
    HERE: dir, LOG: () => { },
    pushPluginState: () => { },
    webContents: { getAllWebContents: () => [{ id: 1, isDestroyed: () => false }] },
    isMainWindowState: () => true, isLocalHostPage: () => true,
    deliverPluginRequest: () => Promise.resolve(true),
  }, stubs);
  vm.createContext(sandbox);
  vm.runInContext(getInjectSlice("marketSettings"), sandbox);
  sandbox.zuMarketWatchStop();   // 域的 activate 才建目录监听，切片直跑不经过它；这里照例收一次（无监听时为空转）
  return sandbox;
}

test("主进程写 → 行情扩展读；行情扩展写 → 主进程读：同一份 V4 文件、两边归一结果一致", { timeout: 10000 }, async () => {
  const dir = tmp();
  const main = makeMain(dir);
  const r = await main.zuMarketApplyPatch(dir, {
    market_enabled: true, market_color_mode: "intl", market_providers: { coinbase: { enabled: false } },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(j(fs.readdirSync(dir).filter((n) => n.startsWith("market-"))), ["market-v4-config.json"], "落的是 V4 文件名，V3 名字一个没有");
  const onDisk = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8"));
  assert.equal(onDisk.schema, SCHEMA, "写入方落 schema");
  assert.equal(onDisk.version, 4);
  const seen = ext.readMarketConfigFile(dir);
  assert.equal(seen.exists, true);
  assert.equal(seen.corrupt, false);
  assert.deepEqual(j(seen.diagnostics), [], "合法文件：扩展归一零诊断");
  assert.equal(seen.config.market_enabled, true, "扩展读到主进程写的总开关");
  assert.equal(seen.config.market_color_mode, "intl");
  assert.equal(seen.config.market_providers.coinbase.enabled, false);
  assert.equal(seen.config.market_providers.sina.enabled, true, "没带的免凭据已准入源保持默认开");
  assert.equal(seen.config.market_providers.finnhub.enabled, false, "需凭据的源默认关（设 key 后仍须显式开启）");
  assert.equal(seen.config.market_providers.jin10.enabled, false, "金十需凭据（2026-12-12 解禁回 APPROVED）：默认关");
  assert.deepEqual(j(seen.config.market_watchlist), PRESET, "自选键缺失：两侧都落精选预设");
  const back = main.zuMarketReadConfig(dir);
  assert.equal(back.config.market_enabled, seen.config.market_enabled);
  assert.equal(back.config.market_color_mode, seen.config.market_color_mode);
  for (const k of SHARED_KEYS) assert.deepEqual(j(back.config[k]), j(seen.config[k]), "两边对同一份文件给出相同的 " + k);
  assert.deepEqual(j(back.config.market_providers), providersOf({ coinbase: false }));

  // 显式关 → 开的源：主进程在同一写事务里落同意记录，扩展读出同一条
  const r2 = await main.zuMarketApplyPatch(dir, { market_providers: { finnhub: { enabled: true } } });
  assert.equal(r2.ok, true);
  const consent = ext.readMarketConfigFile(dir).config.market_provider_consents.finnhub;
  assert.equal(consent.admission, "APPROVED", "同意记录的 admission 取登记镜像的当前状态");
  assert.ok(Number.isFinite(consent.at) && consent.at > 0, "同意记录带时间戳");
  assert.deepEqual(j(main.zuMarketReadConfig(dir).config.market_provider_consents.finnhub), j(consent), "两侧读出同一条同意记录");

  const w = await ext.writeMarketConfigFile(dir, (c) => { c.market_chip_mode = "compact"; c.market_refresh_base_seconds = 45; c.market_providers.ustreasury = { enabled: false }; });
  assert.equal(w.ok, true);
  const got = main.zuMarketReadConfig(dir);
  assert.equal(got.config.market_chip_mode, "compact", "主进程读到扩展写的芯片样式");
  assert.equal(got.config.market_refresh_base_seconds, 45);
  assert.equal(got.config.market_enabled, true, "扩展的写入不冲掉主进程先前写的键");
  assert.equal(got.config.market_providers.coinbase.enabled, false, "主进程先前关的源不被扩展的写入冲掉");
  assert.equal(got.config.market_providers.ustreasury.enabled, false, "主进程读到扩展关的源");
  assert.equal(got.config.market_providers.finnhub.enabled, true, "扩展写入保留主进程开的需凭据源");
  assert.equal(JSON.stringify(got.config).includes("token"), false, "配置里没有凭据");
  assert.equal(fs.existsSync(path.join(dir, "market-v4-config.json.lock")), false, "两侧写完都放锁");
});

test("逐源合并在两侧都成立：主进程关一个源、扩展关另一个源，先后写入互不冲掉", { timeout: 10000 }, async () => {
  const dir = tmp();
  const main = makeMain(dir);
  await main.zuMarketApplyPatch(dir, { market_providers: { sina: { enabled: false } } });
  await ext.writeMarketConfigFile(dir, (c) => { c.market_providers.coinbase = { enabled: false }; });   // 与视图里关一个源同款：按源合并
  let c = ext.readMarketConfigFile(dir).config.market_providers;
  assert.equal(c.sina.enabled, false, "扩展写 market_providers 时带上主进程刚关掉的源");
  assert.equal(c.coinbase.enabled, false);
  await main.zuMarketApplyPatch(dir, { market_providers: { eastmoney: { enabled: false }, tickflow: { enabled: true } } });
  c = main.zuMarketReadConfig(dir).config.market_providers;
  assert.deepEqual(j(c), providersOf({ sina: false, coinbase: false, eastmoney: false, tickflow: true }), "20 个源：两侧的三次写入都在，其余取缺省");
  assert.deepEqual(j(ext.readMarketConfigFile(dir).config.market_providers), j(c), "扩展读出同一份逐源结果");
  // 关到 false 不删同意记录（保留历史）；重新开启覆盖刷新
  await main.zuMarketApplyPatch(dir, { market_providers: { tickflow: { enabled: false } } });
  const kept = main.zuMarketReadConfig(dir).config.market_provider_consents.tickflow;
  assert.equal(kept.admission, "APPROVED", "关掉后同意记录保留");
  assert.deepEqual(j(ext.readMarketConfigFile(dir).config.market_provider_consents.tickflow), j(kept));
});

test("三个对象键的 JSON 字符串形态（V3 兼容写法）V4 起不再接受：两侧都按默认读出、口径一致；对象形态两侧都读得出", { timeout: 10000 }, async () => {
  const dir = tmp();
  const str = (o) => JSON.stringify(o);
  fs.writeFileSync(cfgPath(dir), JSON.stringify({
    schema: SCHEMA, version: 4,
    market_providers: str({ coinbase: { enabled: false } }),
    market_routes: str({ "quote.latest": ["tencent"] }),
    market_watchlist: str({ items: [XAU], highFreq: [], groups: {} }),
  }));
  const m = makeMain(dir).zuMarketReadConfig(dir).config;
  const e = ext.readMarketConfigFile(dir);
  assert.deepEqual(j(m.market_providers), providersOf(), "字符串形态的 providers 不生效：主进程按缺省读出");
  assert.deepEqual(j(e.config.market_providers), providersOf(), "扩展同口径");
  assert.deepEqual(j([m.market_routes, e.config.market_routes]), [{}, {}], "字符串形态的路由两侧都不认");
  assert.deepEqual(j([m.market_watchlist, e.config.market_watchlist]), [EMPTY_WATCHLIST, EMPTY_WATCHLIST],
    "自选键在但不是对象：两侧都按空自选读出（键存在就不落预设，绝不静默换成预设覆盖用户数据）");
  const issues = e.diagnostics.map((d) => d.key + ":" + d.issue);
  for (const want of ["market_providers:type", "market_watchlist:shape"]) assert.ok(issues.includes(want), "扩展记诊断 " + want + "：" + JSON.stringify(issues));
  // 对照组：对象形态两侧都读得出
  fs.writeFileSync(cfgPath(dir), JSON.stringify({
    schema: SCHEMA, version: 4,
    market_providers: { coinbase: { enabled: false } },
    market_routes: { "quote.latest": ["tencent"] },
    market_watchlist: { items: [XAU], highFreq: [], groups: [] },
  }));
  const m2 = makeMain(dir).zuMarketReadConfig(dir).config;
  const e2 = ext.readMarketConfigFile(dir);
  assert.deepEqual(j(m2.market_providers), providersOf({ coinbase: false }));
  assert.deepEqual(j(e2.config.market_providers), j(m2.market_providers));
  assert.deepEqual(j([m2.market_routes, e2.config.market_routes]), [{ "quote.latest": ["tencent"] }, { "quote.latest": ["tencent"] }]);
  assert.deepEqual(j(m2.market_watchlist), j(Object.assign({}, EMPTY_WATCHLIST, { items: [XAU] })));
  assert.deepEqual(j(e2.config.market_watchlist), j(m2.market_watchlist), "扩展读出自选里的品种，与主进程一致");
  assert.deepEqual(j(e2.diagnostics), []);
  // V3 的 version:1 文件：整份按默认（不沿用旧键）
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ version: 1, market_enabled: true, market_color_mode: "intl" }));
  const m3 = makeMain(dir).zuMarketReadConfig(dir);
  const e3 = ext.readMarketConfigFile(dir);
  assert.equal(m3.config.market_enabled, false, "version 不是 4：主进程整份按默认");
  assert.equal(e3.config.market_enabled, false, "扩展同口径");
  assert.equal(e3.config.market_color_mode, "cn");
  assert.deepEqual(j(e3.diagnostics), [{ key: "version", issue: "unsupported" }]);
});

test("损坏文件：两侧读取都报 corrupt 并给默认；任一侧写入都先把坏文件改名留证再重建；V3 的坏文件不动", { timeout: 10000 }, async () => {
  const dir = tmp();
  const corrupts = () => fs.readdirSync(dir).filter((n) => CORRUPT_RE.test(n)).length;
  fs.writeFileSync(v3CfgPath(dir), "{ v3 broken");
  const v3Before = fs.readFileSync(v3CfgPath(dir));
  fs.writeFileSync(cfgPath(dir), "{ broken");
  assert.equal(makeMain(dir).zuMarketReadConfig(dir).corrupt, true);
  const seen = ext.readMarketConfigFile(dir);
  assert.equal(seen.corrupt, true);
  assert.equal(seen.config.market_enabled, false, "损坏文件按默认（关闭）处理");
  await makeMain(dir).zuMarketApplyPatch(dir, { market_enabled: true });
  assert.equal(corrupts(), 1, "主进程把坏文件改名留证");
  const rebuilt = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8"));
  assert.equal(rebuilt.version, 4);
  assert.equal(rebuilt.schema, SCHEMA);
  fs.writeFileSync(cfgPath(dir), "]] also broken");
  const w = await ext.writeMarketConfigFile(dir, (c) => { c.market_color_mode = "intl"; });
  assert.equal(w.ok, true);
  assert.equal(corrupts(), 2, "扩展同样改名留证");
  assert.equal(ext.readMarketConfigFile(dir).config.market_color_mode, "intl");
  assert.equal(ext.readMarketConfigFile(dir).corrupt, false, "重建后不再报损坏");
  const kept = fs.readdirSync(dir).filter((n) => CORRUPT_RE.test(n)).map((n) => fs.readFileSync(path.join(dir, n), "utf8")).sort();
  assert.deepEqual(kept, ["]] also broken", "{ broken"], "两份留证都是当时的坏原文");
  assert.deepEqual(fs.readFileSync(v3CfgPath(dir)), v3Before, "V3 的坏文件逐字节不动（互不相干）");
  assert.deepEqual(fs.readdirSync(dir).filter((n) => /^market-config\.json\.corrupt-\d+$/.test(n)), [], "V3 名下没有新留证");
});

/* 浮层消费段：按源码原文从 01 分片里切出来，并钉死它就在 window.__zusagePluginUpdate 这个函数里 */
function pushConsumerBlock() {
  const src01 = readOverlayPart("01-git-and-doc-tooltips.js");
  const fnAt = src01.indexOf("window.__zusagePluginUpdate = function (s) {");
  assert.ok(fnAt >= 0, "01 分片里有 __zusagePluginUpdate");
  const blockRe = /if \(s && s\.marketSettings && typeof s\.marketSettings === "object"\) \{\n\s+state\.marketSettings = s\.marketSettings;\n\s+if \(typeof zuMktOnPush === "function"\) \{ try \{ zuMktOnPush\(\); \} catch \(eMktPush\) \{ \} \}\n\s+\}/;
  const bm = blockRe.exec(src01);
  assert.ok(bm, "01 分片里有行情推送消费段");
  const nextFn = src01.slice(fnAt + 10).search(/\n  window\.__zusage[A-Za-z]+ = /);
  assert.ok(bm.index > fnAt && (nextFn < 0 || bm.index < fnAt + 10 + nextFn), "消费段在 __zusagePluginUpdate 函数体内");
  return bm[0];
}
const CONSUMER_BLOCK = pushConsumerBlock();

/* 浮层 05 分片真实求值：打开中的分区只挂一个状态行节点 */
function overlayPanel() {
  const statNode = { textContent: "" };
  const root = { querySelector: (sel) => (sel === ".zu-mkt-status" ? statNode : null) };
  const panel = { querySelector: (sel) => (sel === ".zu-mkt" ? root : null), querySelectorAll: () => [] };
  const section = { hidden: false, closest: (sel) => (sel === ".zusage-panel" ? panel : null) };
  const state = { marketSettings: null };
  const ctx = {
    state, L: (zh) => zh, window: {}, Date, Array, String, Number, Math, JSON, isFinite,
    document: { querySelectorAll: (sel) => (sel.indexOf('[data-sec="market"]') >= 0 ? [section] : []), activeElement: null },
  };
  vm.createContext(ctx);
  vm.runInContext(readOverlayPart("05-market-settings.js"), ctx);
  const feed = (frame) => vm.runInContext("(function (s) {" + CONSUMER_BLOCK + "})(this.frame)", Object.assign(ctx, { frame }));
  return { ctx, statNode, state, feed };
}

/* V4 状态文件（挂载写出的形状，手写一份用于推帧；真实挂载写的见下方 realFrame） */
const fakeStatus = () => ({
  schema: "raxbox.market.status/4", version: 4, updatedAt: Date.now(), pid: process.pid, generation: 1, configRevision: 1,
  module: { enabled: true, state: "active", reason: "" }, engine: { role: "owner", status: "active", reason: "", generation: 1 },
  platform: process.platform,
  providers: PRODUCT_IDS.map((id) => ({ id, admission: ADMISSION[id], enabled: DEFAULT_ENABLED[id], registered: DEFAULT_ENABLED[id], gateReason: DEFAULT_ENABLED[id] ? null : (ADMISSION[id] === "APPROVED" ? "credential" : "admission") })),
  credentialSet: { tickflow: false, finnhub: true, jin10: false, hithink: false }, chip: null, limits: { watchlistMax: 200, highFreqMax: 12 },
});

test("主进程真实推帧 → 浮层 __zusagePluginUpdate 的真实消费段 → 05 分片真实回填", { timeout: 10000 }, async () => {
  const dir = tmp();
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_enabled: true, market_color_mode: "intl" }));
  fs.writeFileSync(statusPath(dir), JSON.stringify(fakeStatus()));
  const frames = [];
  makeMain(dir, { pushPluginState: (_wc, payload) => frames.push(j(payload)) }).zuMarketPushFrame();
  assert.equal(frames.length, 1);
  assert.equal(frames[0].marketSettings.config.market_color_mode, "intl", "主进程推的是插件状态通道，键在顶层 marketSettings");
  assert.equal(frames[0].marketSettings.config.version, undefined, "回显的是归一配置（不含文件 schema / version 键）");
  assert.equal(typeof frames[0].marketSettings.statusAt, "number", "状态文件 mtime 随帧下发");
  assert.deepEqual(Object.keys(frames[0].marketSettings).sort(), ["at", "config", "mountError", "status", "statusAt"], "帧的 marketSettings 五个键（浮层消费段与 zuMktGet 回填的形状一致）");

  const P = overlayPanel();
  assert.equal(P.statNode.textContent, "", "推送之前分区没有内容");
  P.feed(frames[0]);
  assert.equal(P.state.marketSettings.config.market_color_mode, "intl");
  assert.equal(P.state.marketSettings.status.pid, process.pid);
  const line = P.statNode.textContent;
  assert.match(line, /模块开/, "真实消费段 → 真实 zuMktOnPush → 真实回填：状态行显示主进程那一帧里的模块状态");
  assert.match(line, /引擎 运行中/);
  assert.match(line, /已准入数据源 18\/18/, "18 个已准入源（分母=面板列出的 APPROVED 源数，BLOCKED 的 2 个不计；P2 波 16→17；加固轮 17→18）");
  assert.match(line, /已设凭据 1\/4/, "按源凭据：finnhub 已设、tickflow / jin10 / hithink 未设");
  /* 不带 marketSettings 的普通插件状态帧不会抹掉已有数据 */
  P.feed({ rateLine: true, restartNotice: true });
  assert.equal(P.state.marketSettings.config.market_color_mode, "intl");
});

test("改名留证不覆盖：留证名已被占用时往后挪，既有留证原样保留（主进程与行情扩展两侧）", { timeout: 10000 }, async () => {
  const dir = tmp();
  const now = Date.now();
  const keep = [];
  for (let i = 0; i < 400; i++) {   // 把之后 400 毫秒的留证名全占掉：哪一侧在哪一毫秒改名都得往后挪
    const p = cfgPath(dir) + ".corrupt-" + (now + i);
    fs.writeFileSync(p, "keep-" + i);
    keep.push(p);
  }
  fs.writeFileSync(cfgPath(dir), "{ broken-1");
  await makeMain(dir).zuMarketApplyPatch(dir, { market_enabled: true });
  fs.writeFileSync(cfgPath(dir), "{ broken-2");
  const w = await ext.writeMarketConfigFile(dir, (c) => { c.market_color_mode = "intl"; });
  assert.equal(w.ok, true);
  const names = fs.readdirSync(dir).filter((n) => CORRUPT_RE.test(n));
  assert.equal(names.length, 402, "两份新留证都在，没有被同名覆盖");
  for (const p of keep) assert.ok(fs.readFileSync(p, "utf8").startsWith("keep-"), "既有留证没被覆盖：" + path.basename(p));
  const fresh = names.filter((n) => Number(n.slice("market-v4-config.json.corrupt-".length)) >= now + 400);
  assert.deepEqual(fresh.map((n) => fs.readFileSync(path.join(dir, n), "utf8")).sort(), ["{ broken-1", "{ broken-2"]);
});

/* ---------- 行情扩展真实写出的状态文件 → 主进程真实推帧 → 浮层真实的状态行（2026-12-05：首版照另一套取值翻译，引擎在跑也显示「已关闭」） ---------- */
const { createCtx, createFakeEngine, flush, wait } = require("./helpers/extension-market-harness.cjs");

/* 起真实挂载（缺省假引擎；opts.realEngine 时不注入 → 惰性 require 真实产物，数据源显式全关，零上游请求），
 * 把它写到运行目录的状态文件经主进程真实推帧取回，再原样读回一份。 */
async function realFrame(marketConfig, openView, opts = {}) {
  const h = createCtx({ marketConfig, dataPath: opts.dataPath });
  // opts.shortRoot：端点目录回退根的测试注入（真实引擎专用；V4 起数据目录放不下会回退到它下面，缺省是系统临时目录）
  const mount = ext.createMarketMount(h.ctx, opts.realEngine
    ? Object.assign({ runtimeDir: h.runtimeDir }, opts.shortRoot === undefined ? {} : { shortRoot: opts.shortRoot })
    : { marketEngine: createFakeEngine().module, runtimeDir: h.runtimeDir });
  try {
    await mount.activate();
    if (openView) h.registeredViews.market.onDidOpen({ id: "rt-v1", notify() { }, onDidClose: () => ({ dispose() { } }) });
    await flush(); await wait(30); await flush(); await wait(30);
    /* 状态文件节流 ≥1 秒：引擎转活跃 / 起不来那一拍的终态由尾随写落下，有界轮询等到模块状态不再变化 */
    let status = null;
    for (const deadline = Date.now() + 4000; ; await wait(50)) {
      const cur = h.readStatusFile();
      const settled = cur && (opts.until ? opts.until(cur) : cur.module && (openView ? cur.module.state === "active" : cur.module.state !== "loading"));
      if (settled) { status = cur; break; }
      if (Date.now() > deadline) { status = cur; break; }
    }
    const frames = [];
    const main = makeMain(h.runtimeDir, { pushPluginState: (_wc, payload) => frames.push(j(payload)) });
    main.zuMarketPushFrame();
    const line = statusLine(status);
    return { status, frame: frames[0], line };   // 整帧：浮层消费段读的是 s.marketSettings
  } finally {
    try { mount.deactivate(); } catch (e) { /* 已停用就算了 */ }
    h.cleanup();
  }
}

/* 浮层 05 分片真实求值后调 zuMktStatusLine()：状态行文案只认状态文件 */
function statusLine(status) {
  const ctx = {
    state: { marketSettings: { config: null, status, statusAt: 1, at: 1 } },
    L: (zh) => zh, window: {}, Date, Array, String, Number, Math, JSON, isFinite,
    document: { querySelectorAll: () => [] },
  };
  vm.createContext(ctx);
  vm.runInContext(readOverlayPart("05-market-settings.js"), ctx);
  vm.runInContext("zuMktAlive = true;", ctx);
  return vm.runInContext("zuMktStatusLine()", ctx);
}

test("真实状态 → 真实状态行：引擎在跑显示「运行中」；开关开着但引擎还没被用到显示「启动中」；开关关着显示「模块关 · 引擎 已关闭」", { timeout: 20000 }, async () => {
  const running = await realFrame({ market_enabled: true }, true);
  assert.match(running.line, /模块开/, "状态文件：" + JSON.stringify(running.status.module));
  assert.match(running.line, /引擎 运行中/, "状态文件：" + JSON.stringify(running.status.module) + " " + JSON.stringify(running.status.engine));
  assert.doesNotMatch(running.line, /已关闭|未启动|启动中/);
  /* V4 激活即按需启动：总开关开着且（芯片开着或自选非空）就直接起引擎——上面 idle 那一路说明不了「还没被用到」；
   * 芯片关 + 自选空才是没有需求的形态（契约 §1 的 loading 态，reason=not_started） */
  const idle = await realFrame({ market_enabled: true, market_chip_enabled: false, market_watchlist: { items: [], highFreq: [], groups: [], memberships: {} } }, false);
  assert.deepEqual(j(idle.status.module), { enabled: true, state: "loading", reason: "not_started" }, "没有需求：引擎不启动，模块状态是 loading（契约 §1 四态之一）");
  assert.match(idle.line, /模块开 · 引擎 未启动/, "开关开着、引擎还没被用到：如实说「未启动」，不说「启动中」");
  assert.doesNotMatch(idle.line, /已关闭|运行中|启动中/);
  assert.match(idle.line, /已准入数据源 18\/18/, "引擎没启动，准入数照状态文件（登记镜像）");
  const off = await realFrame({ market_enabled: false }, false);
  assert.match(off.line, /模块关 · 引擎 已关闭/, "状态文件：" + JSON.stringify(off.status.module));
  /* 准入数与凭据照状态文件原样显示 */
  assert.match(off.line, /已准入数据源 18\/18/, "18 个已准入源（真实状态文件里的 admission，BLOCKED 的 2 个不计；2026-12-16 14→16、P2 波 17、加固轮 18）");
  assert.match(off.line, /已设凭据 0\/4/, "四个需凭据的源都没设");
  /* 主进程真实推帧带的就是这份状态：喂浮层真实消费段，得到同一行文案 */
  const P = overlayPanel();
  P.feed(off.frame);
  assert.equal(P.statNode.textContent, off.line, "主进程推帧 → 浮层消费段 → 状态行：与直接读状态文件的文案一致");
});

test("真实状态（引擎起不来）→ 状态行显示「不可用」＋人话原因＋原始代码；主进程推帧透传", { timeout: 20000 }, async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "zu-market-rt-lp-"));
  // Windows：2026-12-15 起引擎在 win32 上照常启动（端点是命名管道、没有路径预算，架构分册 §5.8），「放不下」的构造在那边
  // 走不到；用「market/ 本身被预置成目录联接」造真实的起不来（引擎不跟随链接 → unconfigured）。状态行契约
  //（不可用＋人话原因＋原始代码）按该平台的真实原因核
  const onWindows = process.platform === "win32";
  const wantReason = onWindows ? "unconfigured" : "endpoint-too-long";
  const wantLine = onWindows ? /模块开 · 引擎 不可用（数据目录不可用或不受信任 · unconfigured）/
    : /模块开 · 引擎 不可用（套接字路径超长 · endpoint-too-long）/;
  try {
    let real;
    if (onWindows) {
      const dp = path.join(work, "data");
      fs.mkdirSync(dp, { recursive: true });
      fs.symlinkSync(path.join(work, "elsewhere"), path.join(dp, "market"), "junction");   // 目录联接：建它不要特权，lstat 报符号链接
      real = { realEngine: true, dataPath: dp, until: (s) => s.module.state === "unsupported" };
    } else {
      // <dataPath>/market/m.s 恰好超上限 1 字节 → 数据目录下的 gw.sock 与 m.s 都放不下（与 lifecycle / product 用例同一构造法）。
      // V4 起数据目录放不下会回退到 <回退根>/zm-<uid>-<哈希>/：把回退根也注入成放不下的长度，才是「两边都放不下」的起不来
      const k = (process.platform === "darwin" ? 103 : 107) + 1 - (Buffer.byteLength(path.join(work, "market", "m.s")) + 1);
      real = { realEngine: true, dataPath: path.join(work, "x".repeat(k)), shortRoot: path.join(work, "r".repeat(128)), until: (s) => s.module.state === "unsupported" };
    }
    const bad = await realFrame({ market_enabled: true, market_providers: ALL_OFF() }, false, real);
    assert.equal(bad.status.module.state, "unsupported", "状态文件：" + JSON.stringify(bad.status.module));
    assert.match(bad.line, wantLine, "人话原因 + 原始代码：" + bad.line);
    assert.equal(bad.frame.marketSettings.status.module.reason, wantReason, "主进程推帧原样透传状态文件");
    const P = overlayPanel();
    P.feed(bad.frame);
    assert.equal(P.statNode.textContent, bad.line, "浮层消费段回填出同一行");
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("状态行覆盖 moduleState() 的其余真实取值：loading / unsupported（引擎加载失败、Windows 平台结论、未知原因原样透出）", { timeout: 5000 }, () => {
  const mk = (module, engine) => statusLine(Object.assign(fakeStatus(), { module, engine, providers: [] }));
  assert.match(mk({ enabled: true, state: "loading", reason: "not_started" }, { role: "none", status: "", reason: "" }), /引擎 未启动/, "loading + not_started（已启用、没有需求）→ 未启动");
  assert.match(mk({ enabled: true, state: "loading", reason: "starting" }, { role: "none", status: "starting", reason: "" }), /引擎 启动中/, "其它 loading 原因 → 启动中");
  assert.doesNotMatch(mk({ enabled: true, state: "loading", reason: "starting" }, { role: "none", status: "starting", reason: "" }), /starting/, "loading 不显原因代码");
  assert.match(mk({ enabled: true, state: "unsupported", reason: "load_failed" }, { role: "none", status: "failed", reason: "load_failed" }),
    /引擎 不可用（引擎加载失败 · load_failed）/, "V3 的人话文案保留，原始代码跟在后面");
  assert.match(mk({ enabled: true, state: "unsupported", reason: "platform-unsupported" }, { role: "none", status: "failed", reason: "platform-unsupported" }),
    /引擎 不可用（Windows 上暂不支持 · platform-unsupported）/, "平台门结论经 module.reason 下发");
  assert.match(mk({ enabled: true, state: "unsupported", reason: "some_new_reason" }, { role: "none", status: "failed", reason: "some_new_reason" }),
    /引擎 不可用（some_new_reason）/, "表外原因原样透出，不吞不猜");
  // 异形状态文件（没有 module.state）：按引擎自身状态退一步判
  const st = fakeStatus();
  st.module = { enabled: true };   // 没有 state
  st.engine = { role: "owner", status: "active", reason: "", generation: 1 };
  assert.match(statusLine(st), /模块开 · 引擎 运行中/, "没有 module.state 时引擎 role/status 有值即判运行中");
});

test("运行目录还没建（全新安装）：两侧写入都先自动建目录再落盘", { timeout: 10000 }, async () => {
  const base = tmp();
  const w = await ext.writeMarketConfigFile(path.join(base, "not-yet", "rt"), (c) => { c.market_enabled = true; });
  assert.equal(w.ok, true);
  const dir1 = path.join(base, "not-yet", "rt");
  assert.equal(JSON.parse(fs.readFileSync(cfgPath(dir1), "utf8")).market_enabled, true, "行情扩展：目录自动建出、V4 文件落盘");
  assert.equal(fs.existsSync(v3CfgPath(dir1)), false, "不落 V3 文件名");
  const dir2 = path.join(base, "not-yet-2", "rt");
  const m = await makeMain(dir2).zuMarketApplyPatch(dir2, { market_color_mode: "intl" });
  assert.equal(m.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(cfgPath(dir2), "utf8")).market_color_mode, "intl", "主进程桥：同口径");
  assert.equal(fs.existsSync(v3CfgPath(dir2)), false);
});

test("market_routes / market_watchlist 有大小上限：超过 64KB 的对象整体拒绝并指名键（对照组：同形状的小对象放行）", { timeout: 10000 }, async () => {
  const dir = tmp();
  const deliveries = [];
  const env = makeMain(dir, { deliverPluginRequest: (_wc, _id, result) => { deliveries.push(j(result)); return Promise.resolve(true); } });
  const wc = { isDestroyed: () => false, id: 1 };
  const call = (patch) => env.handleMarketSettingsRequest({ action: "market-config-set", requestId: "r1", patch }, wc);
  await call({ market_routes: { "quote.latest": ["tencent".repeat(12000)] } });   // 约 86KB
  assert.deepEqual(deliveries[deliveries.length - 1].keys, ["market_routes"], "超大对象整体拒绝并指名键");
  assert.equal(deliveries[deliveries.length - 1].status, "invalid-input");
  assert.equal(fs.existsSync(cfgPath(dir)), false, "没有落盘");
  await call({ market_watchlist: { items: Array.from({ length: 1500 }, (_, i) => "commodity:spot:X" + i), highFreq: [], groups: [] } });   // 约 52KB，低于上限
  assert.equal(deliveries[deliveries.length - 1].ok, true, "对照组：低于上限的同形状对象放行（深度校验归行情扩展）");
  assert.equal(deliveries[deliveries.length - 1].config.market_watchlist.items.length, 200, "自选上限 200：浅投影截到上限");
  // 面板直写不开放的键：出现即整体拒绝、不落盘（预警 / 书签 / 自定义资产 / 同意记录归工作区与写入方）
  await call({ market_alerts: { enabled: true } });
  assert.equal(deliveries[deliveries.length - 1].status, "invalid-input", "白名单外的键整体拒绝");
  assert.deepEqual(j(deliveries[deliveries.length - 1].invalidKeys), ["market_alerts"]);
});

/* 两侧锁实现放到同一把锁上对撞（§2.2 / §7 场景 4） */
{
  const main = makeMain(tmp());
  const rehome = (r) => (r.ok ? { ok: true, value: r.value } : { ok: false, error: { code: r.error && r.error.code } });
  registerLostUpdateContract({
    a: async (dir, fn, opts) => rehome(await main.zuMarketWithLock(dir, fn, opts)),
    b: ext.withMarketConfigLock,
    tmp,
  });
  /* revision 递增契约（D25 / §2.2）：两侧在同一把锁下并发 revision+1 一次不丢 */
  registerRevisionContract({
    a: async (dir, fn, opts) => rehome(await main.zuMarketWithLock(dir, fn, opts)),
    b: ext.withMarketConfigLock,
    tmp,
  });
}

/* ---------- V3.1 A5：D27 consent 三道门（引擎登记装配的单一执行点在 facade，E06 / 设置面板分册 §3） ----------
 * facade 纯函数层用例放这里（跨层文件）：cfg 带 consents → 三道门（记录存在且 admission 匹配当前登记状态才登记）；
 * cfg 不带 consents 键 → 旧行为（登记 × 启用两道门，旧调用方/测试兼容）。 */
test("D27 consent 门：consent.admission 与登记状态不符 → 不登记（候选链空）；匹配 → 登记；cfg 不带 consents 键 → 现行为", { timeout: 10000 }, () => {
  const { loadMarket } = require("./helpers/market-slices.cjs");
  const m = loadMarket({ layers: ["core", "transport", "providers", "services"], expose: ["mktCreateService"] });
  const enabledSina = { providers: { sina: { enabled: true } } };
  const regIds = (cfg) => {
    const svc = m.mktCreateService({ config: cfg });
    svc.enable();
    const ids = svc.__internals().registry.providers.map((p) => p.id);
    svc.dispose();
    return ids;
  };
  // 三道门：记录存在但 admission 不匹配（伪造 BLOCKED 记录）→ fail-closed 不登记
  assert.deepEqual(regIds({ ...enabledSina, market_provider_consents: { sina: { admission: "BLOCKED", at: 1 } } }), [],
    "consent.admission ≠ 当前登记状态 → 不登记");
  // 记录缺失（consents 键存在但无 sina）→ 放行：已准入源默认开启，默认启用不经显式开关没有记录；
  // 显式开关照旧写记录，准入改判后旧记录不再联网的 fail-closed 语义不变
  assert.deepEqual(regIds({ ...enabledSina, market_provider_consents: {} }), ["sina"], "记录缺失的 APPROVED 源放行（默认开启）");
  // 记录匹配 → 登记（三条链正常：sina 在登记表里，路由有 quote.latest）
  const ok = regIds({ ...enabledSina, market_provider_consents: { sina: { admission: "APPROVED", at: 1 } } });
  assert.deepEqual(ok, ["sina"], "consent 匹配 → 登记");
  // cfg 不带 consents 键 → 现行为（两道门）：sina enabled 即登记（旧调用方 / 既有测试兼容）
  assert.deepEqual(regIds(enabledSina), ["sina"], "无 consents 键 → 两道门旧行为");
  // health：被 consent 拦下的已启用源有 consentOk:false 条目；登记的源 consentOk:true
  const blocked = m.mktCreateService({ config: { ...enabledSina, market_provider_consents: { sina: { admission: "BLOCKED", at: 1 } } } });
  blocked.enable();
  const h = blocked.health();
  const hit = h.providers.find((p) => p.id === "sina");
  assert.ok(hit, "health 带 sina 条目（consent 拦下也要可见，脱敏）");
  assert.equal(hit.consentOk, false, "consent 拦下的源条目 consentOk:false");
  assert.equal(hit.enabled, true);
  const okSvc = m.mktCreateService({ config: { ...enabledSina, market_provider_consents: { sina: { admission: "APPROVED", at: 1 } } } });
  okSvc.enable();
  assert.equal(okSvc.health().providers.find((p) => p.id === "sina").consentOk, true, "登记源 consentOk:true");
  okSvc.dispose();
  blocked.dispose();
  // 运行期 applyConfig 改 consent → 登记表随配置重建（与 routes / 启用状态同款，MC-SVC-46 前例）
  const svc = m.mktCreateService({ config: { ...enabledSina, market_provider_consents: { sina: { admission: "BLOCKED", at: 1 } } } });
  svc.enable();
  assert.deepEqual(svc.__internals().registry.providers.map((p) => p.id), [], "初始不登记");
  svc.applyConfig({ ...enabledSina, market_provider_consents: { sina: { admission: "APPROVED", at: 2 } } });
  assert.deepEqual(svc.__internals().registry.providers.map((p) => p.id), ["sina"], "applyConfig 补上匹配的 consent → 重建后登记");
  svc.dispose();
});

/* ---------- V3.1 A5：revision 两侧行为一致（D25，§2.2「两个写入方的行为一致并由共享用例契约锁定」） ---------- */

test("revision 两侧一致（写入方维护）：主进程整键替换丢弃伪造 revision、落盘 current+1；扩展 reorder 的 stale expectedRevision 立即冲突；两侧对同一文件读出同一 revision", { timeout: 10000 }, async () => {
  const dir = tmp();
  const main = makeMain(dir);
  // 缺失/非法 revision：两侧归一都回 0
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_watchlist: Object.assign({}, EMPTY_WATCHLIST, { items: [XAU], revision: "bogus" }) }));
  assert.equal(main.zuMarketReadConfig(dir).config.market_watchlist.revision, 0, "主进程归一：非法 → 0");
  const e0 = ext.readMarketConfigFile(dir);
  assert.equal(e0.config.market_watchlist.revision, 0, "扩展归一：非法 → 0");
  assert.deepEqual(j(e0.diagnostics), [{ key: "market_watchlist", issue: "revision" }], "扩展记诊断");
  // 主进程整键替换（面板路径）：伪造 revision 9 丢弃，写入方从非法现值 0 起算 +1 → 1
  const m = await main.zuMarketApplyPatch(dir, {
    market_watchlist: { items: [XAU, "fx:USD:JPY"], highFreq: [], groups: [], revision: 9 },
  });
  assert.equal(m.ok, true);
  assert.equal(main.zuMarketReadConfig(dir).config.market_watchlist.revision, 1, "主进程写入方维护 0→1（伪造 9 丢弃）");
  assert.equal(ext.readMarketConfigFile(dir).config.market_watchlist.revision, 1, "扩展读到同一 revision");
  // 扩展侧 reorder（真实挂载动作，视图走的就是它）带旧投影 0 → conflict，回执给当前值；文件未被触碰
  const h = createCtx();   // 夹具自己的运行目录另建（cleanup 会删它）；挂载指向主进程刚写过的 dir
  const mount = ext.createMarketMount(h.ctx, { marketEngine: createFakeEngine().module, runtimeDir: dir });
  const act = (input) => h.registeredViews.market.tools.market_action.run(input);
  try {
    await mount.activate();
    const before = fs.readFileSync(cfgPath(dir), "utf8");
    const stale = await act({ action: "watch.reorder", order: ["fx:USD:JPY", XAU], expectedRevision: 0 });
    assert.equal(stale.ok, false, "修订过期：扩展拒绝落盘");
    assert.equal(stale.error.code, "conflict");
    assert.equal(stale.revision, 1, "回执给当前修订");
    assert.deepEqual(j(stale.watchlist.items), [XAU, "fx:USD:JPY"], "回执带当前自选（视图据此重投影）");
    assert.equal(fs.readFileSync(cfgPath(dir), "utf8"), before, "冲突不写文件");
    assert.deepEqual(await act({ action: "watch.reorder", order: ["fx:USD:JPY", XAU], expectedRevision: 1 }), { ok: true, data: { revision: 2 } }, "expectedRevision 匹配时扩展在锁内递增落盘");
  } finally {
    mount.deactivate();
    h.cleanup();
  }
  const saved = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8")).market_watchlist;
  assert.equal(saved.version, 4);
  assert.equal(saved.revision, 2);
  assert.deepEqual(saved.items, ["fx:USD:JPY", XAU]);
  // 主进程归一读到同一份递增后的值
  const final = main.zuMarketReadConfig(dir).config.market_watchlist;
  assert.equal(final.revision, 2, "两侧对同一文件读出同一 revision");
  assert.deepEqual(j(final), j(ext.readMarketConfigFile(dir).config.market_watchlist), "两侧读出同一份自选");
});

test("M3 chip 三键 roundtrip：模板/摘要走主进程 patch 白名单落盘、两侧归一一致；multi<2 回退两侧同口径；privacy 联动归挂载（域浅镜像差异钉住）", { timeout: 10000 }, async () => {
  const dir = tmp();
  const main = makeMain(dir);
  // ① patch 白名单收口：新两键可直写，超长模板整键 invalid-input，未知键仍拒
  const bad = main.zuMarketValidatePatch({ market_chip_template: "x".repeat(121) });
  assert.equal(bad.status, "invalid-input", "超长模板 patch 被浅校验拒");
  assert.deepEqual(j(bad.keys), ["market_chip_template"]);
  assert.equal(main.zuMarketValidatePatch({ market_chip_template: "{name} {price}" }), null, "≤120 合法");
  const unknown = main.zuMarketValidatePatch({ market_chip_summary: true });
  assert.equal(unknown.status, "invalid-input", "白名单外键整体拒绝");
  const r = await main.zuMarketApplyPatch(dir, { market_chip_mode: "multi", market_chip_template: "{name} {price}", market_chip_portfolio_summary: true });
  assert.equal(r.ok, true);
  const seen = ext.readMarketConfigFile(dir);
  assert.equal(seen.config.market_chip_template, "{name} {price}", "扩展读到主进程写的模板");
  assert.equal(seen.config.market_chip_portfolio_summary, true, "privacy 缺席（off）：摘要开关照常生效");
  assert.deepEqual(j(seen.diagnostics), [], "合法 patch：扩展归一零诊断");
  // ② multi<2 回退两侧同口径：预设 8 项 → multi 都生效；写一份自选只有 1 项的文件 → 两侧都按 detail
  assert.equal(main.zuMarketReadConfig(dir).config.market_chip_mode, "multi");
  assert.equal(seen.config.market_chip_mode, "multi");
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4,
    market_chip_mode: "multi", market_chip_template: "{code}",
    market_watchlist: { version: 4, revision: 0, items: [XAU], highFreq: [], groups: [], memberships: {} } }));
  const m2 = main.zuMarketReadConfig(dir).config;
  const e2 = ext.readMarketConfigFile(dir);
  assert.equal(m2.market_chip_mode, "detail", "主进程归一：multi 自选<2 按 detail 生效");
  assert.equal(e2.config.market_chip_mode, "detail", "扩展同口径");
  assert.deepEqual(j(e2.diagnostics).map((d) => d.key + ":" + d.issue), ["market_chip_mode:multi-fallback-detail"], "回退诊断归挂载");
  for (const k of SHARED_KEYS) assert.deepEqual(j(m2[k]), j(e2.config[k]), "multi 回退后共有键仍一致：" + k);
  // ③ privacy 联动：true+privacy:on → 挂载按 false 生效＋诊断；域浅镜像照读 true（行为权威在挂载）
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_chip_portfolio_summary: true, market_privacy_mode: true }));
  const e3 = ext.readMarketConfigFile(dir);
  assert.equal(e3.config.market_chip_portfolio_summary, false, "挂载：privacy:on → 按 false 生效");
  assert.deepEqual(j(e3.diagnostics).map((d) => d.key + ":" + d.issue), ["market_chip_portfolio_summary:privacy-locked"]);
  assert.equal(main.zuMarketReadConfig(dir).config.market_chip_portfolio_summary, true, "域浅镜像不读 privacy：照回显 true（文档化差异，非缺陷）");
});

/* revision 只增不清（写入方纪律）的共享契约：两个写入方在各自锁实现下做「整键替换写」（不带 revision，
 * 写入方自己读当前值 +1 落盘），预置 5 起并发 16 次一次不丢——整键替换不把 revision 清掉或写回客户端值。 */
{
  const main = makeMain(tmp());
  const rehome = (r) => (r.ok ? { ok: true, value: r.value } : { ok: false, error: { code: r.error && r.error.code } });
  registerRevisionOnlyIncrementsContract({
    a: async (dir, fn, opts) => rehome(await main.zuMarketWithLock(dir, fn, opts)),
    b: ext.withMarketConfigLock,
    tmp,
  });
}
