"use strict";
// 市场行情设置的跨层用例：主进程桥（inject-main.cjs 的 market settings 区块）、
// 行情扩展（plugins/…/extension-market.cjs）与浮层分区（05-market-settings.js + 01 分片的推送消费段）三方
// 对真实产物互咬。每条都是「真生产方 → 真消费方」，不用手写回包：主进程写的文件扩展读、扩展写的文件主进程读、
// 主进程真实推出的那一帧喂浮层真实的消费段（2026-12-05：两层各自单测全绿，推送通道却对不上）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const { getInjectSlice, readOverlayPart } = require("./helpers/overlay-extract.cjs");
const { registerLostUpdateContract, registerRevisionContract, registerRevisionOnlyIncrementsContract } = require("./helpers/market-config-lock-contract.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "zu-market-rt-"));
const cfgPath = (dir) => path.join(dir, "market-config.json");
const j = (x) => JSON.parse(JSON.stringify(x));   // VM 域里的对象先落到宿主域再比

/* 行情扩展：运行目录指到临时目录后再加载（隔离，绝不碰 ~/.zcode） */
process.env.ZUSAGE_PLUGIN_RUNTIME = tmp();
const ext = require("../plugins/zcode-token-usage-statusbar/extension-market.cjs");

/* 主进程桥：真实区块切片直跑（真 fs / path）。沙箱里故意不放 pushOnce——推帧若走错通道会直接抛 ReferenceError。 */
function makeMain(dir, stubs = {}) {
  const sandbox = Object.assign({
    JSON, Object, Array, String, Number, Math, Promise, Date, fs, path, process, setTimeout, clearTimeout, opTimeout: setTimeout,
    randomBytes: (n) => require("node:crypto").randomBytes(n),   // 配置锁 token（ADR D25）与主进程同款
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

test("主进程写 → 行情扩展读；行情扩展写 → 主进程读：同一份文件、两边归一结果一致", { timeout: 10000 }, async () => {
  const dir = tmp();
  const main = makeMain(dir);
  const r = await main.zuMarketApplyPatch(dir, {
    market_enabled: true, market_color_mode: "intl", market_providers: { sina: { enabled: true } },
  });
  assert.equal(r.ok, true);
  const seen = ext.readMarketConfigFile(dir);
  assert.equal(seen.exists, true);
  assert.equal(seen.corrupt, false);
  assert.equal(seen.config.market_enabled, true, "扩展读到主进程写的总开关");
  assert.equal(seen.config.market_color_mode, "intl");
  assert.equal(seen.config.market_providers.sina.enabled, true);
  assert.equal(seen.config.market_providers.tencent.enabled, true, "没带的已准入源保持默认开（2026-12-07）");
  assert.equal(seen.config.market_providers.jin10.enabled, false, "金十默认关（needsCredential）");
  const back = main.zuMarketReadConfig(dir);
  assert.equal(back.config.market_enabled, seen.config.market_enabled);
  assert.equal(back.config.market_color_mode, seen.config.market_color_mode);
  assert.deepEqual(j(back.config.market_providers), j(seen.config.market_providers), "两边对同一份文件给出相同的逐源结果");

  const w = await ext.writeMarketConfigFile(dir, (c) => { c.market_chip_mode = "compact"; c.market_refresh_base_seconds = 45; });
  assert.equal(w.ok, true);
  const got = main.zuMarketReadConfig(dir);
  assert.equal(got.config.market_chip_mode, "compact", "主进程读到扩展写的芯片样式");
  assert.equal(got.config.market_refresh_base_seconds, 45);
  assert.equal(got.config.market_enabled, true, "扩展的写入不冲掉主进程先前写的键");
  assert.equal(got.config.market_providers.sina.enabled, true);
});

test("逐源合并在两侧都成立：主进程点开一个源、扩展点开另一个源，先后写入互不冲掉", { timeout: 10000 }, async () => {
  const dir = tmp();
  const main = makeMain(dir);
  await main.zuMarketApplyPatch(dir, { market_providers: { sina: { enabled: true } } });
  await ext.writeMarketConfigFile(dir, (c) => { c.market_providers.tencent = { enabled: true }; });   // 与视图里点开一个源同款：按源合并
  let c = ext.readMarketConfigFile(dir).config.market_providers;
  assert.equal(c.sina.enabled, true, "扩展写 market_providers 时带上主进程刚点开的源");
  assert.equal(c.tencent.enabled, true);
  await main.zuMarketApplyPatch(dir, { market_providers: { eastmoney: { enabled: true } } });
  c = main.zuMarketReadConfig(dir).config.market_providers;
  assert.deepEqual(j(c), { sina: { enabled: true }, tencent: { enabled: true }, eastmoney: { enabled: true }, jin10: { enabled: false } });
});

test("三个对象键的 JSON 字符串形态：两侧都读得出来", { timeout: 10000 }, async () => {
  const dir = tmp();
  fs.writeFileSync(cfgPath(dir), JSON.stringify({
    version: 1,
    market_providers: '{"tencent":{"enabled":true}}',
    market_routes: '{"quote.latest":["tencent"]}',   // 能力键要用真实登记的（扩展侧会按登记表过滤）
    market_watchlist: '{"version":1,"items":["commodity:spot:XAUUSD"],"highFreq":[],"groups":{}}',
  }));
  const m = makeMain(dir).zuMarketReadConfig(dir).config;
  const e = ext.readMarketConfigFile(dir).config;
  assert.equal(m.market_providers.tencent.enabled, true);
  assert.equal(e.market_providers.tencent.enabled, true);
  assert.deepEqual(j(m.market_routes), { "quote.latest": ["tencent"] });
  assert.deepEqual(j(e.market_routes), { "quote.latest": ["tencent"] });
  assert.ok(JSON.stringify(e.market_watchlist).includes("commodity:spot:XAUUSD"), "扩展读出自选里的品种");
});

test("损坏文件：两侧读取都报 corrupt 并给默认；任一侧写入都先把坏文件改名留证再重建", { timeout: 10000 }, async () => {
  const dir = tmp();
  const corrupts = () => fs.readdirSync(dir).filter((n) => /^market-config\.json\.corrupt-\d+$/.test(n)).length;
  fs.writeFileSync(cfgPath(dir), "{ broken");
  assert.equal(makeMain(dir).zuMarketReadConfig(dir).corrupt, true);
  const seen = ext.readMarketConfigFile(dir);
  assert.equal(seen.corrupt, true);
  assert.equal(seen.config.market_enabled, false, "损坏文件按默认（关闭）处理");
  await makeMain(dir).zuMarketApplyPatch(dir, { market_enabled: true });
  assert.equal(corrupts(), 1, "主进程把坏文件改名留证");
  assert.equal(JSON.parse(fs.readFileSync(cfgPath(dir), "utf8")).version, 1);
  fs.writeFileSync(cfgPath(dir), "]] also broken");
  const w = await ext.writeMarketConfigFile(dir, (c) => { c.market_color_mode = "intl"; });
  assert.equal(w.ok, true);
  assert.equal(corrupts(), 2, "扩展同样改名留证");
  assert.equal(ext.readMarketConfigFile(dir).config.market_color_mode, "intl");
});

test("主进程真实推帧 → 浮层 __zusagePluginUpdate 的真实消费段 → 05 分片真实回填", { timeout: 10000 }, async () => {
  const dir = tmp();
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ version: 1, market_enabled: true, market_color_mode: "intl" }));
  fs.writeFileSync(path.join(dir, "market-status.json"), JSON.stringify({
    version: 1, updatedAt: Date.now(), pid: process.pid, generation: 1,
    module: { enabled: true, state: "active" }, engine: { state: "active", reason: null, platform: process.platform },
    providers: [{ id: "sina", admission: "APPROVED", enabled: true }, { id: "jin10", admission: "BLOCKED", enabled: false }],
    credentialSet: false,
  }));
  const frames = [];
  makeMain(dir, { pushPluginState: (_wc, payload) => frames.push(j(payload)) }).zuMarketPushFrame();
  assert.equal(frames.length, 1);
  assert.equal(frames[0].marketSettings.config.market_color_mode, "intl", "主进程推的是插件状态通道，键在顶层 marketSettings");

  /* 浮层消费段：按源码原文从 01 分片里切出来，并钉死它就在 window.__zusagePluginUpdate 这个函数里 */
  const src01 = readOverlayPart("01-git-and-doc-tooltips.js");
  const fnAt = src01.indexOf("window.__zusagePluginUpdate = function (s) {");
  assert.ok(fnAt >= 0, "01 分片里有 __zusagePluginUpdate");
  const blockRe = /if \(s && s\.marketSettings && typeof s\.marketSettings === "object"\) \{\n\s+state\.marketSettings = s\.marketSettings;\n\s+if \(typeof zuMktOnPush === "function"\) \{ try \{ zuMktOnPush\(\); \} catch \(eMktPush\) \{ \} \}\n\s+\}/;
  const bm = blockRe.exec(src01);
  assert.ok(bm, "01 分片里有行情推送消费段");
  const nextFn = src01.slice(fnAt + 10).search(/\n  window\.__zusage[A-Za-z]+ = /);
  assert.ok(bm.index > fnAt && (nextFn < 0 || bm.index < fnAt + 10 + nextFn), "消费段在 __zusagePluginUpdate 函数体内");

  /* 05 分片真实求值：打开中的分区只挂一个状态行节点，回填后它应显示主进程那一帧里的状态 */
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
  assert.equal(statNode.textContent, "", "推送之前分区没有内容");
  vm.runInContext("(function (s) {" + bm[0] + "})(this.frame)", Object.assign(ctx, { frame: frames[0] }));
  assert.equal(state.marketSettings.config.market_color_mode, "intl");
  assert.equal(state.marketSettings.status.pid, process.pid);
  assert.match(statNode.textContent, /模块开/, "真实消费段 → 真实 zuMktOnPush → 真实回填：状态行显示主进程那一帧里的模块状态");
  assert.match(statNode.textContent, /运行中/);
  assert.match(statNode.textContent, /已准入数据源 1\/4/);
  /* 不带 marketSettings 的普通插件状态帧不会抹掉已有数据 */
  vm.runInContext("(function (s) {" + bm[0] + "})(this.frame)", Object.assign(ctx, { frame: { rateLine: true, restartNotice: true } }));
  assert.equal(state.marketSettings.config.market_color_mode, "intl");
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
  const names = fs.readdirSync(dir).filter((n) => /^market-config\.json\.corrupt-\d+$/.test(n));
  assert.equal(names.length, 402, "两份新留证都在，没有被同名覆盖");
  for (const p of keep) assert.ok(fs.readFileSync(p, "utf8").startsWith("keep-"), "既有留证没被覆盖：" + path.basename(p));
  const fresh = names.filter((n) => Number(n.slice("market-config.json.corrupt-".length)) >= now + 400);
  assert.deepEqual(fresh.map((n) => fs.readFileSync(path.join(dir, n), "utf8")).sort(), ["{ broken-1", "{ broken-2"]);
});

/* ---------- 行情扩展真实写出的状态文件 → 浮层真实的状态行（2026-12-05：首版照另一套取值翻译，引擎在跑也显示「已关闭」） ---------- */
const { createCtx, createFakeEngine, flush, wait } = require("./helpers/extension-market-harness.cjs");

/* 起真实挂载（假引擎），把它写到运行目录的状态文件原样读回来 */
async function realStatus(marketConfig, openView) {
  const h = createCtx({ marketConfig });
  const fake = createFakeEngine();
  let mount = null;
  try {
    mount = ext.createMarketMount(h.ctx, { marketEngine: fake.module, runtimeDir: h.runtimeDir });
    await mount.activate();
    if (openView) h.registeredViews.market.onDidOpen({ id: "rt-v1", notify() { }, onDidClose: () => ({ dispose() { } }) });
    await flush(); await wait(30); await flush(); await wait(30);
    if (openView) await wait(1300);   // 状态文件节流 ≥1 秒：引擎转活跃后的那一拍由尾随写落下，要等窗口走完
    return JSON.parse(fs.readFileSync(path.join(h.runtimeDir, "market-status.json"), "utf8"));
  } finally {
    try { if (mount) mount.deactivate(); } catch (e) { /* 已停用就算了 */ }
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

test("真实状态 → 真实状态行：引擎在跑显示「运行中」；开关开着但引擎还没被用到显示「未启动」；开关关着显示「模块关 · 引擎 已关闭」", { timeout: 20000 }, async () => {
  const running = await realStatus({ market_enabled: true }, true);
  const runningLine = statusLine(running);
  assert.match(runningLine, /模块开/, "状态文件：" + JSON.stringify(running.module));
  assert.match(runningLine, /引擎 运行中/, "状态文件：" + JSON.stringify(running.module) + " " + JSON.stringify(running.engine));
  assert.doesNotMatch(runningLine, /已关闭|未启动/);
  const idle = await realStatus({ market_enabled: true }, false);
  const idleLine = statusLine(idle);
  assert.match(idleLine, /模块开 · 引擎 未启动/, "状态文件：" + JSON.stringify(idle.module));
  const off = await realStatus({ market_enabled: false }, false);
  const offLine = statusLine(off);
  assert.match(offLine, /模块关 · 引擎 已关闭/, "状态文件：" + JSON.stringify(off.module));
  /* 凭据与准入照状态文件原样显示 */
  assert.match(offLine, /金十 Token：未设置/);
  assert.match(offLine, /已准入数据源 3\/4/, "三个数据源已准入、金十未准入（真实状态文件里的 admission）");
});

test("状态行覆盖 moduleState() 的其余真实取值：loading / unsupported（含 Windows 平台结论）", { timeout: 5000 }, () => {
  const mk = (module, engine) => statusLine({ version: 1, module, engine, providers: [], credentialSet: false });
  assert.match(mk({ enabled: true, state: "loading" }, { state: "", reason: null, platform: "supported" }), /引擎 启动中/);
  assert.match(mk({ enabled: true, state: "unsupported", reason: "load_failed" }, { state: "", reason: "load_failed", platform: "supported" }), /引擎 不可用（引擎加载失败）/);
  assert.match(mk({ enabled: true, state: "unsupported", reason: "load_failed" }, { state: "", reason: "load_failed", platform: "platform-unsupported" }), /引擎 不可用（Windows 上暂不支持）/);
});

test("运行目录还没建（全新安装）：两侧写入都先自动建目录再落盘", { timeout: 10000 }, async () => {
  const base = tmp();
  const w = await ext.writeMarketConfigFile(path.join(base, "not-yet", "rt"), (c) => { c.market_enabled = true; });
  assert.equal(w.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(base, "not-yet", "rt", "market-config.json"), "utf8")).market_enabled, true, "行情扩展：目录自动建出、文件落盘");
  const dir2 = path.join(base, "not-yet-2", "rt");
  const m = await makeMain(dir2).zuMarketApplyPatch(dir2, { market_color_mode: "intl" });
  assert.equal(m.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir2, "market-config.json"), "utf8")).market_color_mode, "intl", "主进程桥：同口径");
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
  await call({ market_watchlist: { version: 1, items: Array.from({ length: 1500 }, (_, i) => "commodity:spot:X" + i), highFreq: [], groups: {} } });   // 约 52KB，低于上限
  assert.equal(deliveries[deliveries.length - 1].ok, true, "对照组：低于上限的同形状对象放行（深度校验归行情扩展）");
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
  // 记录缺失（consents 键存在但无 sina）→ 放行：2026-12-07 已准入源默认开启，默认启用不经显式开关没有记录；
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
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ version: 1, market_watchlist: { version: 1, items: ["commodity:spot:XAUUSD"], highFreq: [], groups: {}, revision: "bogus" } }));
  assert.equal(main.zuMarketReadConfig(dir).config.market_watchlist.revision, 0, "主进程归一：非法 → 0");
  assert.equal(ext.readMarketConfigFile(dir).config.market_watchlist.revision, 0, "扩展归一：非法 → 0");
  // 主进程整键替换（面板 JSON 文本框路径）：伪造 revision 9 丢弃，写入方从非法现值 0 起算 +1 → 1
  const m = await main.zuMarketApplyPatch(dir, {
    market_watchlist: { version: 1, items: ["commodity:spot:XAUUSD", "fx:USD:JPY"], highFreq: [], groups: {}, revision: 9 },
  });
  assert.equal(m.ok, true);
  assert.equal(main.zuMarketReadConfig(dir).config.market_watchlist.revision, 1, "主进程写入方维护 0→1（伪造 9 丢弃）");
  assert.equal(ext.readMarketConfigFile(dir).config.market_watchlist.revision, 1, "扩展读到同一 revision");
  // 扩展侧 reorder 带旧投影 0 → conflict，回执给当前值；文件未被触碰
  const w = await ext.writeMarketConfigFile(dir, (c) => {
    if (c.market_watchlist.revision !== 1) {
      const e = new Error("conflict");
      e.marketRevisionConflict = { revision: c.market_watchlist.revision, watchlist: c.market_watchlist };
      throw e;
    }
    c.market_watchlist = { version: 1, items: ["fx:USD:JPY", "commodity:spot:XAUUSD"], highFreq: [], groups: {}, revision: 2 };
  });
  assert.equal(w.ok, true, "expectedRevision 匹配时扩展在锁内递增落盘");
  const saved = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8")).market_watchlist;
  assert.equal(saved.revision, 2);
  assert.deepEqual(saved.items, ["fx:USD:JPY", "commodity:spot:XAUUSD"]);
  // 主进程归一读到同一份递增后的值
  assert.equal(main.zuMarketReadConfig(dir).config.market_watchlist.revision, 2, "两侧对同一份文件读出同一 revision");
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
