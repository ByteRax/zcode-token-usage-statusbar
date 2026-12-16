/* tests/market-product.test.cjs —— MC-PROD：直接打真实产物 market-engine.cjs 的集成用例。
 * 其余 market-*.test.cjs 各自装载自己那几层分片，别的层用桩；本文件 require 构建出来的
 * 整份产物：真实的 core → transport → providers → services → gateway → lifecycle 接在一起跑
 * （零桩），锁定的是「层与层的接缝」：导出形状、准入快照的内容与挂载层镜像的一致、
 * 不启用数据源时的 fail-closed、真本机套接字网关的握手 / 认证、命令行退出码。
 * 全部离线：登记表里 14 个源已准入，但用例一律不启用任何数据源——登记表为空，任何查询都不碰
 * 传输层。挂载层 + 真实引擎的用例必须显式把 16 个源全部关掉：挂载对缺失的源取缺省，10 个免凭据
 * 源缺省是开的，只开总开关接真实引擎会真的联网（MC-PROD-05/07/08 末尾都断言上游请求为 0）。
 * 别在产物用例里启用数据源：产物自建真实传输层，启用后会真的联网。
 * 产物由 scripts/build_market.py 从 src/market/ 生成；改了分片要先重建再跑本文件。
 *
 * V3 → V4 迁移（2026-12-09，Market V4.0 Native Market Workspace；用例编号不变，旧断言逐条对应如下）：
 *  PROD-01  五个键 / 协议 1 / 四源全准入 → 14 个键 / 协议 2 / 16 条准入记录（2026-12-09 迁移时 12 APPROVED，
 *           bls・twelvedata・jin10 BLOCKED；2026-12-12 jin10 解禁、同花顺接入 → 14 APPROVED，bls・twelvedata BLOCKED）
 *           ＋缺省启用表＋能力清单；新增 describeRegistry 的静态登记结论（纯计算，零联网）
 *  PROD-02  四源探测 → 15 源探测；查询清单补 chart.ohlc / chart.sparkline / macro.series；日历参数
 *           range:"today" → fromMs/toMs；clearCache「返回 undefined」→「是函数且返回 undefined」
 *  PROD-03  删「mcp 角色受能力白名单约束」两段（V4 NO_MCP：网关只有 peer，角色白名单随 MCP 一起退役）；
 *           换成线上握手帧 role:"mcp" 被快拒（握手层拒绝的单元锁在 MC-GW-04）＋本地能力经网关可达
 *  PROD-05  「总览 unavailable」→ V4 行投影（ok、quotable:false、quote:null、no-source）；自选目录 37 项 →
 *           目录 126 项（经 search.instruments 动作）；credential.set 无 providerId → finnhub 分桶，
 *           落 <dataPath>/market-v4/credentials.json；三处准入一致改为 15 源逐行
 *  PROD-06  jin10 → finnhub（jin10 已退役）；目录 37 → 126、缺省页 20
 *  PROD-07  「目录名称是字符串」→ name 是 {zh,en}（V4 契约），英文环境行名 / 组名 / 源名取英文
 *  PROD-08  诊断页 health.role/reason → data.module / data.engine（health 为 null）；分节按 no_owner＋原因降级
 * V4 平台项（2026-12-10，工作包 R13「长路径阻塞 → 短路径候选」）：数据目录放不下时引擎回退到系统临时目录下的私有短目录，
 *  所以「路径超长即不启动」的前提改成「数据目录与回退根都放不下」（PROD-08 注入一个放不下的回退根）；默认回退放得下时
 *  引擎照常启动、端点落在回退目录（PROD-09）。断言逐条不变，只是触发条件多了一层。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const PRODUCT = path.join(ROOT, "plugins", "zcode-token-usage-statusbar", "market-engine.cjs");
const MOUNT = path.join(ROOT, "plugins", "zcode-token-usage-statusbar", "extension-market.cjs");

// 登记表顺序（与挂载层 PROVIDER_MIRROR 同序）
const PRODUCT_IDS = ["sina", "tencent", "eastmoney", "coingecko", "coinbase", "frankfurter", "ustreasury", "fred", "fednews", "builtin-calendar",
  "tickflow", "finnhub", "bls", "twelvedata", "jin10", "hithink",
  "tiantian", "sina-boards", "eastmoney-data", "eastmoney-emdatah5"];   // 顺序=登记表数组序（sina-boards 行插在 eastmoney-data 前）   // 2026-12-16 LeekFund 线＋加固轮：+四源（2026-12-16 维护者决定默认开）
const ADMISSION = {
  sina: "APPROVED", tencent: "APPROVED", eastmoney: "APPROVED", coingecko: "APPROVED", coinbase: "APPROVED", frankfurter: "APPROVED",
  ustreasury: "APPROVED", fred: "APPROVED", fednews: "APPROVED", "builtin-calendar": "APPROVED", tickflow: "APPROVED", finnhub: "APPROVED",
  bls: "BLOCKED", twelvedata: "BLOCKED", jin10: "APPROVED",   // 2026-12-12 解禁：需凭据、默认关
  hithink: "APPROVED",   // 2026-12-12 接入：需凭据、默认关,
  tiantian: "APPROVED", "eastmoney-data": "APPROVED",   // 2026-12-16：条款已审、冒烟后转正
  "sina-boards": "APPROVED",   // 2026-12-16 P2 波：新浪板块族（SP-7/8 冒烟 PASS）
  "eastmoney-emdatah5": "APPROVED",   // 2026-12-16 加固轮 P3 波：牛熊风向标（涨跌家数/热点主题冒烟 PASS、无 robots）
};
// 缺省启用：免 key 且实测通过的源开（2026-12-16 维护者决定：四新源也默认开）；需凭据与 BLOCKED 的关（jin10 虽解禁仍默认关）
const DEFAULT_ENABLED = {
  sina: true, tencent: true, eastmoney: true, coingecko: true, coinbase: true, frankfurter: true, ustreasury: true, fred: true,
  fednews: true, "builtin-calendar": true, tickflow: false, finnhub: false, bls: false, twelvedata: false, jin10: false, hithink: false,
  tiantian: true, "eastmoney-data": true,   // 2026-12-16 LeekFund 线：冒烟后转正；同日维护者决定默认开（域同口径）
  "sina-boards": true,
  "eastmoney-emdatah5": true,   // 2026-12-16 加固轮：默认开（域同口径）
};
const CREDENTIAL_MODE = {
  sina: "none", tencent: "none", eastmoney: "none", coingecko: "optional", coinbase: "none", frankfurter: "none", ustreasury: "none",
  fred: "optional", fednews: "none", "builtin-calendar": "none", tickflow: "required", finnhub: "required", bls: "none", twelvedata: "none", jin10: "required", hithink: "required",
  tiantian: "none", "eastmoney-data": "none",   // 2026-12-16 LeekFund 线：免 key
  "sina-boards": "none",
  "eastmoney-emdatah5": "none",
};
const FREE_IDS = PRODUCT_IDS.filter((id) => DEFAULT_ENABLED[id]);           // 14 个免凭据源（2026-12-16 四新源默认开）
const CRED_IDS = ["tickflow", "finnhub"];   // 按官方规范准入、未做真实冒烟的两个需凭据源（jin10 同为 required，但有真实 Token 冒烟，PROD-01 单列）
const ALL_OFF = () => Object.fromEntries(PRODUCT_IDS.map((id) => [id, { enabled: false }]));   // 显式全关：接真实引擎的用例一律用它
const CATALOG_TOTAL = 126;                                                  // 目录全表（契约 §3.1）
const QUOTABLE_FREE = { commodity: 4, futures: 4, fx: 17, crypto: 15, index: 12, equity: 0, etf: 0, sector: 0, macro: 19 };   // 免凭据源全开：71（四新源不新增可报价目录：基金不在目录、板块/广度为聚合面）
const QUOTABLE_ALL = { commodity: 4, futures: 4, fx: 17, crypto: 15, index: 12, equity: 24, etf: 12, sector: 11, macro: 19 };   // 再加 tickflow + finnhub（带凭据）：118
const XAU = "commodity:spot:XAUUSD";

// 行情引擎在 POSIX 与 Windows 上都运行（Windows 端点是具名管道，00-owner mktEndpointForDir）。只有「端点路径放不下」
// 两条用例（PROD-08 / 09）是 UDS sun_path 预算专属的概念、管道名没有长度预算，Windows 上显式跳过并写明原因。
// POSIX 专属的断言（目录 / 文件 mode 位、socket 文件类型、端点种类字面量）在用例内按平台分叉。
const POSIX_ONLY = process.platform === "win32" && "端点路径长度预算是 POSIX socket 专属概念（Windows 具名管道名无长度限制）";
const ON_WINDOWS = process.platform === "win32";
// 本机端点种类与形态：POSIX＝数据目录里的 gw.sock socket 文件；Windows＝\\.\pipe\zusage-market-<hash> 具名管道
const ENDPOINT_KIND = ON_WINDOWS ? "pipe" : "unix";
function endpointOf(dataPath) {
  if (!ON_WINDOWS) return path.join(marketDirOf(dataPath), "gw.sock");
  return readDescriptor(dataPath).endpoint;
}


function tmpdir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mcprod-" + label + "-"));
}

function marketDirOf(dataPath) {
  return path.join(dataPath, "market");
}

function readDescriptor(dataPath) {
  return JSON.parse(fs.readFileSync(path.join(marketDirOf(dataPath), "owner.json"), "utf8"));
}

function readToken(dataPath) {
  return fs.readFileSync(path.join(marketDirOf(dataPath), "auth"), "utf8").trim();
}

function sockets() {
  if (typeof process.getActiveResourcesInfo !== "function") return null;
  // win32 上命名管道句柄叫 PipeWrap（2026-12-15 实测）——不数它，「停用后句柄归零」在 Windows 上就是空断言。
  // 只在 win32 上计入：POSIX 的 UDS 句柄也叫 PipeWrap、此前不在计数里，那边的断言口径不变
  const kinds = ["ListenSocket", "TCPSocketWrap", "TCPSocket"].concat(ON_WINDOWS ? ["PipeWrap"] : []);
  return process.getActiveResourcesInfo().filter((k) => kinds.indexOf(k) >= 0).length;
}

/* 句柄回到基线：win32 上 PipeWrap 的回收晚一两拍（刚关的监听实例 / 在途探测要先走完 close），有界等到回到基线再报；
 * POSIX 维持原同步断言。 */
async function assertSocketsSettled(before, msg) {
  if (!ON_WINDOWS) {
    assert.strictEqual(sockets(), before, msg);
    return;
  }
  const deadline = Date.now() + 1500;
  while (sockets() > before && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  assert.ok(sockets() <= before, msg + "（句柄 " + sockets() + " / 基线 " + before + "）");
}

function timers() {
  if (typeof process.getActiveResourcesInfo !== "function") return null;
  return process.getActiveResourcesInfo().filter((k) => k === "Timeout").length;
}

function handleKinds() {
  if (typeof process.getActiveResourcesInfo !== "function") return null;
  const list = process.getActiveResourcesInfo();
  return ["Timeout", "ListenSocket", "TCPSocketWrap", "TCPSocket", "DNSCHANNEL"].map((k) => list.filter((x) => x === k).length);
}

// 按类统计「有已登记数据源可报价」的目录项（quote.latest 或 quote.batch 任一有源）
function quotableByGroup(catalog, coverage) {
  const out = {};
  for (const ins of catalog) {
    const cov = coverage[ins.id] || {};
    const ok = ((cov["quote.latest"] || []).length + (cov["quote.batch"] || []).length) > 0;
    out[ins.group] = (out[ins.group] || 0) + (ok ? 1 : 0);
  }
  return out;
}

// 异步 spawn：等子进程退出并收集输出（同 market-lifecycle 的 runNode；--health 打的网关活在本进程）
function runNode(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      c.kill("SIGKILL");
      reject(new Error("child timeout: " + args.join(" ")));
    }, timeoutMs || 20000);
    c.stdout.on("data", (d) => { out += d; });
    c.stderr.on("data", (d) => { err += d; });
    c.on("error", (e) => { clearTimeout(timer); reject(e); });
    c.on("exit", (code) => { clearTimeout(timer); resolve({ status: code, stdout: out, stderr: err }); });
  });
}

test("[MC-PROD-01] 产物导出：14 个键、整体冻结、协议 2；准入快照 20 条如实反映登记表（18 准入 / 2 未准入，证据照实；2026-12-16 LeekFund 线 +sina-boards；加固轮 +eastmoney-emdatah5）；静态登记结论；加载零副作用", { timeout: 15000 }, () => {
  const before = handleKinds();
  const mod = require(PRODUCT);
  const after = handleKinds();
  if (before) assert.deepStrictEqual(after, before, "只 require 产物不得留下定时器 / 句柄 / 监听");
  assert.deepStrictEqual(Object.keys(mod).sort(), [
    "CAPABILITIES", "DEFAULT_CHIP_INSTRUMENT", "DEFAULT_WATCHLIST", "LIMITS", "LOCAL_CAPABILITIES", "PROTOCOL_VERSION", "PROVIDER_ADMISSION",
    "PROVIDER_DEFAULTS", "TTL", "VERSION", "connectGateway", "core", "createMarketLifecycle", "describeRegistry"]);
  assert.ok(Object.isFrozen(mod));
  assert.strictEqual(mod.PROTOCOL_VERSION, 2, "V4 协议版本 2（挂载层与网关按它对表）");
  assert.strictEqual(mod.VERSION, "4.0.0");
  for (const k of ["connectGateway", "createMarketLifecycle", "describeRegistry"]) assert.strictEqual(typeof mod[k], "function", k);
  assert.ok(mod.core && typeof mod.core === "object", "core 纯函数层随产物导出（挂载层的目录 / 指标直接用它，零请求）");
  for (const k of ["PROVIDER_ADMISSION", "PROVIDER_DEFAULTS", "CAPABILITIES", "LOCAL_CAPABILITIES", "TTL", "LIMITS", "DEFAULT_WATCHLIST", "DEFAULT_CHIP_INSTRUMENT"]) {
    assert.ok(Object.isFrozen(mod[k]), k + " 冻结");
  }
  assert.deepStrictEqual(mod.LOCAL_CAPABILITIES, ["trading.clock"], "不出网的能力只有交易时钟");
  for (const c of ["instrument.search", "quote.latest", "quote.batch", "chart.intraday", "chart.ohlc", "calendar.economic", "news.feed", "macro.series"]) {
    assert.ok(mod.CAPABILITIES.includes(c), "能力清单含 " + c);
  }
  assert.strictEqual(mod.DEFAULT_CHIP_INSTRUMENT, XAU);
  assert.strictEqual(mod.DEFAULT_WATCHLIST.length, 8, "缺省精选自选 8 项");
  assert.ok(mod.DEFAULT_WATCHLIST.includes(XAU));
  assert.strictEqual(mod.LIMITS.watchlistMax, 200, "自选上限 200（契约 §4）");
  assert.strictEqual(mod.LIMITS.batchMax, 32, "批量报价 32 一片（挂载层 fetchQuoteRows 同口径）");
  assert.strictEqual(mod.LIMITS.searchPageMax, 50, "目录检索一页最多 50");

  const adm = mod.PROVIDER_ADMISSION;
  assert.ok(Array.isArray(adm), "准入快照是数组形状（挂载层按数组读）");
  assert.ok(Object.isFrozen(adm));
  assert.deepStrictEqual(adm.map((r) => r.id), PRODUCT_IDS, "准入快照按登记表顺序列出 20 个源");
  assert.ok(adm.every((r) => Object.isFrozen(r)), "每一项也冻结");
  assert.deepStrictEqual(Object.fromEntries(adm.map((r) => [r.id, r.admission])), ADMISSION, "准入快照如实反映登记表");
  for (const r of adm) {
    assert.ok(Array.isArray(r.evidence) && r.evidence.length > 0, r.id + "：证据清单非空");
    for (const e of r.evidence) {
      assert.ok(typeof e.kind === "string" && e.kind, r.id + "：证据带类别");
      assert.match(String(e.date), /^\d{4}-\d{2}-\d{2}$/, r.id + "：证据带日期");
      assert.ok(typeof (e.ref || e.note) === "string" && (e.ref || e.note).length > 0, r.id + "：证据带出处或说明原文");
    }
    if (r.admission === "APPROVED") {
      assert.match(String(r.approvedAt), /^\d{4}-\d{2}-\d{2}$/, r.id + "：批准带日期");
      const kinds = r.evidence.map((e) => e.kind);
      assert.ok(kinds.includes("smoke") || kinds.includes("verify"), r.id + "：准入要有真实冒烟或官方页面核对，官方文档不是实测");
      if (kinds.includes("smoke-missing")) {
        assert.strictEqual(r.needsCredential, true, r.id + "：没做真实冒烟的源只能按「用户自备凭据」的客户端模式准入");
        assert.ok(kinds.includes("terms-missing"), r.id + "：条款原文未归档要照实写");
      }
      if (r.id !== "builtin-calendar") {
        assert.ok(kinds.includes("decision") || kinds.includes("maintainer-decision") || kinds.includes("rights"), r.id + "：准入依据写明是谁定的");
      }
    } else {
      assert.strictEqual(r.approvedAt, null, r.id + "：未准入的源没有批准日期");
    }
  }
  const recOf = (id) => adm.find((r) => r.id === id);
  const kindsOf = (id) => recOf(id).evidence.map((e) => e.kind);
  // 三家无书面许可的源：批准依据照实写「维护者决定、没有供应方书面许可」，条款缺失单列
  for (const id of ["sina", "tencent", "eastmoney"]) {
    assert.ok(recOf(id).evidence.some((e) => e.kind === "maintainer-decision" && String(e.note).includes("没有供应方书面许可")), id + "：维护者决定、没有供应方书面许可");
    assert.ok(kindsOf(id).includes("terms-missing"), id + "：条款原文缺失照实记录");
  }
  for (const id of ["ustreasury", "fednews"]) assert.ok(kindsOf(id).includes("rights"), id + "：官方数据的权利依据已归档");
  assert.ok(kindsOf("builtin-calendar").includes("verify") && recOf("builtin-calendar").evidence.some((e) => e.kind === "note" && String(e.note).includes("timeVerified:false")),
    "内置央行日程：官方页面核对 + 决议时刻未核实照实标注");
  // tickflow / finnhub：规范依据 + 无 key 401 + 未做真实冒烟（jin10 同为需凭据，但有真实 Token 冒烟，下面单列）
  for (const id of CRED_IDS) {
    assert.strictEqual(recOf(id).needsCredential, true, id + "：带 needsCredential，登记门按凭据在场与否放行");
    assert.ok(kindsOf(id).includes("spec") && kindsOf(id).includes("smoke-missing"), id + "：按官方规范登记，无合法 key 未做真实冒烟");
    assert.ok(recOf(id).evidence.some((e) => e.kind === "decision" && String(e.note).includes("没有供应方书面许可") && String(e.note).includes("默认关闭")), id + "：准入依据写明是维护者决定、无书面许可、默认关闭");
  }
  // 未准入的两个：原因各异，照实
  assert.ok(recOf("bls").evidence.some((e) => e.kind === "note" && String(e.note).includes("不靠伪装浏览器 UA")), "BLS：403 推翻早先的冒烟通过，不伪装 UA 绕访问控制");
  assert.ok(kindsOf("twelvedata").includes("spec-missing") && kindsOf("twelvedata").includes("smoke-missing"), "Twelve Data：无可取规范、未做冒烟");
  // jin10（2026-12-12 解禁）：APPROVED 且需凭据；真实 Token 冒烟在档（不是 smoke-missing 的候选模式），
  // 条款未归档 / 额度未查证照实入档；准入依据写明维护者决定、无书面许可、默认关闭
  assert.strictEqual(recOf("jin10").admission, "APPROVED", "jin10：解禁准入（17 准入 / 2 未准入）");
  assert.strictEqual(recOf("jin10").needsCredential, true, "jin10：用户自备 Token 的客户端模式");
  const jKinds = kindsOf("jin10");
  assert.ok(jKinds.includes("spec") && jKinds.includes("smoke") && !jKinds.includes("smoke-missing"), "jin10：官方接入页核对 + 真实 Token 冒烟在档");
  assert.ok(jKinds.includes("terms-missing") && jKinds.includes("quota-unknown"), "jin10：条款未归档、真实日额度未查证照实入档");
  assert.ok(recOf("jin10").evidence.some((e) => e.kind === "decision" && String(e.note).includes("没有供应方书面许可") && String(e.note).includes("默认关闭")), "jin10：准入依据写明是维护者决定、无书面许可、默认关闭");
  assert.deepStrictEqual(Object.fromEntries(adm.filter((r) => r.needsCredential === true).map((r) => [r.id, true])), { tickflow: true, finnhub: true, jin10: true, hithink: true });
  // hithink（2026-12-12 接入）：与 tickflow / finnhub 同档——官方契约 + 无 Key 探测 + 带 Key 数据路径未做真实冒烟；
  // 条款未归档 / 额度未查证照实入档；准入依据写明无书面许可、默认关闭，且挂「待维护者复核」
  assert.strictEqual(recOf("hithink").needsCredential, true, "hithink：带 needsCredential");
  const hKinds = kindsOf("hithink");
  for (const k of ["spec", "smoke", "smoke-missing", "terms-missing", "quota-unknown", "decision"]) assert.ok(hKinds.includes(k), "hithink：证据须含 " + k);
  assert.ok(recOf("hithink").evidence.some((e) => e.kind === "smoke" && /无 Key/.test(e.ref || "")), "hithink：smoke 只是无 Key 探测（端点可达 + 鉴权门控）");
  assert.ok(recOf("hithink").evidence.some((e) => e.kind === "decision" && String(e.note).includes("没有供应方书面许可") && String(e.note).includes("默认关闭")),
    "hithink：准入依据写明是维护者决定、无书面许可、默认关闭");
  assert.deepStrictEqual(mod.PROVIDER_DEFAULTS, DEFAULT_ENABLED, "缺省启用表：免 key 且实测通过的源开，需凭据与 BLOCKED 的关");

  // describeRegistry：纯计算（登记表 × 门），不建句柄——「目录可用 ≠ 报价可用」的唯一口径来源
  const sockets0 = sockets();
  const none = mod.describeRegistry({ providers: {}, credentials: {}, consents: {} });
  assert.deepStrictEqual(none.providers, [], "一个源都不启用：登记表为空（fail-closed）");
  assert.strictEqual(Object.keys(none.coverage).length, CATALOG_TOTAL, "覆盖表逐资产列出（全空）");
  assert.strictEqual(Object.values(quotableByGroup(mod.core.instruments.all(), none.coverage)).reduce((a, b) => a + b, 0), 0, "没有已登记的源：没有任何资产可报价");
  const free = mod.describeRegistry({ providers: Object.fromEntries(FREE_IDS.map((id) => [id, { enabled: true }])), credentials: {}, consents: {} });
  assert.deepStrictEqual(free.providers.map((p) => p.id).sort(), FREE_IDS.slice().sort(), "缺省 14 源全在册");
  assert.ok(free.providers.every((p) => Array.isArray(p.capabilities) && p.capabilities.length > 0 && typeof p.attribution === "string" && p.attribution.length > 0),
    "在册的源带能力清单与署名（设置页逐源展示）");
  assert.deepStrictEqual(quotableByGroup(mod.core.instruments.all(), free.coverage), QUOTABLE_FREE, "免凭据源：71 项可报价（四新源不新增可报价目录）；股票 / ETF / 板块没有免凭据源");
  const withCred = (credentials) => mod.describeRegistry({
    providers: Object.fromEntries(FREE_IDS.concat(CRED_IDS).map((id) => [id, { enabled: true }])), credentials, consents: {} });
  assert.deepStrictEqual(quotableByGroup(mod.core.instruments.all(), withCred({ finnhub: true, tickflow: true }).coverage), QUOTABLE_ALL,
    "再用上用户自备凭据的两个源：股票 / ETF / 板块可报价（118）");
  assert.deepStrictEqual(withCred({}).providers.map((p) => p.id).sort(), FREE_IDS.slice().sort(), "开了需凭据的源但没有凭据：不进登记表（凭据门）");
  assert.deepStrictEqual(mod.describeRegistry({ providers: { bls: { enabled: true }, twelvedata: { enabled: true } }, credentials: {}, consents: {} }).providers,
    [], "BLOCKED 的两个源即使配置里开了也不登记（准入门先于启用）");
  assert.deepStrictEqual(mod.describeRegistry({ providers: { jin10: { enabled: true } }, credentials: {}, consents: {} }).providers,
    [], "jin10 已准入但需凭据：无 Token 不登记（凭据门先于启用）");
  assert.deepStrictEqual(mod.describeRegistry({ providers: { jin10: { enabled: true } }, credentials: { jin10: true }, consents: {} }).providers.map((p) => p.id),
    ["jin10"], "jin10 设 Token 并显式开启：进登记表（默认关的源不随解禁自动开）");
  const all = withCred({ finnhub: true, tickflow: true });
  assert.deepStrictEqual(all.routes["fundamental.snapshot"], CRED_IDS, "基本面快照只有需凭据的源提供");
  assert.deepStrictEqual(all.routes["news.search"], ["finnhub"], "资讯检索只有 finnhub 提供（缺省关 → 检索块回 disabled）");
  assert.ok(all.routes["quote.latest"].length > free.routes["quote.latest"].length, "新源进路由：报价有更多回退");
  if (sockets0 != null) assert.strictEqual(sockets(), sockets0, "describeRegistry 不留监听 / 连接句柄");
});

test("[MC-PROD-02] 真实生命周期 + 真实服务层：模块关闭零落盘；启用后选出 owner，不启用任何数据源时全部数据能力 unavailable、探测 unsupported、零上游请求；本地能力照常", { timeout: 15000 }, async () => {
  const dir = tmpdir("lifecycle");
  const dataPath = path.join(dir, "data");
  const mod = require(PRODUCT);
  const sockets0 = sockets();
  const L = mod.createMarketLifecycle({ dataPath, log: { info() {}, warn() {}, error() {} } });
  try {
    // 模块关闭：不建目录、不监听、查询回 disabled
    const off = await L.query({ capability: "quote.latest", instrumentId: XAU });
    assert.strictEqual(off.error.code, "disabled");
    assert.strictEqual((await L.probe("sina", "quote.latest")).error.code, "disabled");
    assert.strictEqual(fs.existsSync(marketDirOf(dataPath)), false, "模块关闭不落任何文件");
    assert.strictEqual(L.state().role, "none");

    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const mdir = marketDirOf(dataPath);
    const desc = readDescriptor(dataPath);
    assert.strictEqual(desc.state, "owner");
    assert.ok(Number.isInteger(desc.generation) && desc.generation >= 1);
    assert.strictEqual(typeof desc.instanceId, "string");
    assert.ok(desc.instanceId.length > 0);
    assert.ok(typeof desc.endpoint === "string" && desc.endpoint.length > 0);
    if (process.platform !== "win32") {
      assert.strictEqual(fs.statSync(mdir).mode & 0o777, 0o700, "market 目录 0700");
      assert.strictEqual(fs.statSync(path.join(mdir, "owner.json")).mode & 0o777, 0o600, "描述符 0600");
      assert.strictEqual(fs.statSync(path.join(mdir, "auth")).mode & 0o777, 0o600, "认证材料 0600");
    }
    assert.match(readToken(dataPath), /^[0-9a-f]{64}$/, "认证材料是 32 字节随机数的 hex");

    // 不启用任何数据源（applyConfig 只开总开关）：登记表为空 → 任何数据能力 unavailable、data 为 null、不记 fallbackFrom（根本没尝试）
    const now = Date.now();
    for (const q of [
      { capability: "quote.latest", instrumentId: XAU },
      { capability: "quote.batch", params: { instrumentIds: [XAU, "fx:USD:JPY"] } },   // 批量 ids 在 params 里（契约分册 §1）
      { capability: "chart.intraday", instrumentId: XAU, params: { range: "1d" } },
      { capability: "chart.ohlc", instrumentId: XAU, params: { interval: "1d", limit: 120 } },
      { capability: "chart.sparkline", instrumentId: XAU, params: { buckets: 24 } },
      { capability: "calendar.economic", params: { fromMs: now - 86400000, toMs: now + 6 * 86400000 } },   // 窗口用毫秒时间戳（契约 §3.6）
      { capability: "news.feed", params: {} },
      { capability: "news.search", params: { keyword: "黄金" } },
      { capability: "macro.series", instrumentId: "macro:US:DGS10", params: { limit: 8 } },
    ]) {
      const r = await L.query(q);
      assert.strictEqual(r.error.code, "unavailable", q.capability);
      assert.strictEqual(r.data, null, q.capability);
      assert.deepStrictEqual(r.source.fallbackFrom, [], q.capability);
    }
    // 本地能力不依赖数据源：目录检索与交易时钟照常，且不出网
    const search = await L.query({ capability: "instrument.search", params: { limit: 50 } });
    assert.strictEqual(search.error, null);
    assert.strictEqual(search.data.length, 50);
    assert.deepStrictEqual(search.page, { total: CATALOG_TOTAL, offset: 0, limit: 50 });
    const clock = await L.query({ capability: "trading.clock" });
    assert.strictEqual(clock.error, null);
    assert.ok(Number.isFinite(clock.data.now), "交易时钟给出当前时刻");

    // 探测：没被登记的源（已准入但没启用 / 未准入 / 不存在）→ unsupported（不是「发一次请求试试」）
    for (const id of PRODUCT_IDS.concat(["nope"])) {
      const pr = await L.probe(id, "quote.latest");
      assert.strictEqual(pr.error.code, "unsupported", id);
      assert.strictEqual(pr.data, null);
    }
    // 手动刷新在登记表为空时零任务：每个品种一条 unavailable，不排定时器
    const refresh = await L.refresh("chip");
    assert.ok(Array.isArray(refresh) && refresh.length === 1 && refresh[0].error.code === "unavailable");
    const refreshQuotes = await L.refresh({ scope: "quotes", instrumentIds: [XAU, "fx:USD:JPY", "fx:USD:EUR"] });
    assert.ok(Array.isArray(refreshQuotes) && refreshQuotes.length === 1 && refreshQuotes[0].error.code === "unavailable", JSON.stringify(refreshQuotes));
    assert.strictEqual(L.clearCache(), undefined, "clearCache 是生命周期接口（返回 undefined）");

    // 订阅 / 退订在 owner 上不抛（登记表为空时没有任何上游可拉，只登记需求）
    const demand = L.subscribe({ visibility: "visible", capabilities: ["quote.latest"], ids: [XAU], priority: 0, expiresAt: null });
    assert.ok(demand && typeof demand.subscriberId === "string" && demand.generation >= 1);
    assert.deepStrictEqual(demand.filtered, []);
    L.unsubscribe(demand.subscriberId);

    const h = await L.health();
    assert.strictEqual(h.role, "owner");
    assert.deepStrictEqual(h.providers, [], "health 只列已登记的源（引擎分册 §2.10）：没有启用的源 → 空；准入状态看 PROVIDER_ADMISSION");
    assert.ok(h.owner && typeof h.owner.instanceId === "string" && h.owner.instanceId.length > 0, "owner.instanceId 是本实例的身份");
    assert.strictEqual(typeof h.gateway, "object", "gateway 诊断块存在（快拒计数）");
    assert.strictEqual(h.counters.upstreamRequests, 0, "零上游请求");
    assert.strictEqual(h.counters.providerExecutions, 0, "零数据源执行");
    assert.ok(h.counters.cacheHits === 0 && h.counters.failures === 0, "没发请求就没有命中与失败");

    // 关闭总开关 → 同步停止、描述符 released、查询回 disabled
    L.applyConfig({ enabled: false });
    assert.strictEqual(L.state().role, "none");
    assert.strictEqual(readDescriptor(dataPath).state, "released");
    assert.strictEqual((await L.query({ capability: "quote.latest", instrumentId: XAU })).error.code, "disabled");
    assert.strictEqual((await L.health()).role, "none");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (sockets0 != null) await assertSocketsSettled(sockets0, "释放后不留监听 / 连接句柄");
});

test("[MC-PROD-03] 真实网关：错 token 拒绝；只有 peer 一个角色（线上写 mcp 被快拒）；peer 握手 / 健康 / 查询透传；停用后不可达", { timeout: 15000 }, async () => {
  const dir = tmpdir("gateway");
  const dataPath = path.join(dir, "data");
  const mod = require(PRODUCT);
  const L = mod.createMarketLifecycle({ dataPath, log: { info() {}, warn() {}, error() {} } });
  const clients = [];
  const connect = (opts) => { const c = mod.connectGateway(readDescriptor(dataPath).endpoint, Object.assign({ timeoutMs: 5000 }, opts)); clients.push(c); return c; };
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    const desc = readDescriptor(dataPath);
    const token = readToken(dataPath);

    const bad = connect({ auth: "0".repeat(64), role: "peer", instanceId: "prod-bad" });
    await assert.rejects(bad.hello(), (e) => e.code === "unauthorized");

    const peer = connect({ auth: token, role: "peer", instanceId: "prod-peer" });
    const hs = await peer.hello();
    assert.deepStrictEqual(hs, { ok: true, generation: desc.generation, instanceId: desc.instanceId });
    const hr = await peer.request({ id: "h1", generation: desc.generation, action: "health" });
    assert.strictEqual(hr.id, "h1");
    assert.strictEqual(hr.generation, desc.generation);
    assert.strictEqual(hr.error, null);
    assert.strictEqual(hr.result.role, "owner", "网关应答的健康快照带 role=owner");
    assert.strictEqual(hr.result.owner.instanceId, desc.instanceId, "owner.instanceId 由网关补成描述符里的实例身份");
    assert.strictEqual(typeof hr.result.gateway, "object");
    assert.ok(hr.result.gateway.unauthorized >= 1, "快拒计数进 gateway 诊断块（上面那次错 token）");
    assert.strictEqual(hr.result.counters.upstreamRequests, 0);

    // peer 查询：登记表为空的 unavailable 原样透传（不变成成功、不造数据）
    const qr = await connect({ auth: token, role: "peer", instanceId: "prod-peer-2" })
      .request({ id: "q1", generation: desc.generation, action: "query", query: { capability: "quote.latest", instrumentId: XAU }, leaseMs: 0 });
    assert.strictEqual(qr.error, null);
    assert.strictEqual(qr.result.error.code, "unavailable");
    assert.strictEqual(qr.result.data, null);
    // 本地能力经网关可达（零上游）：目录检索带分页，交易时钟带时刻
    const sr = await connect({ auth: token, role: "peer", instanceId: "prod-peer-3" })
      .request({ id: "q2", generation: desc.generation, action: "query", query: { capability: "instrument.search", params: { limit: 50 } }, leaseMs: 0 });
    assert.strictEqual(sr.error, null);
    assert.strictEqual(sr.result.data.length, 50);
    assert.strictEqual(sr.result.page.total, CATALOG_TOTAL);
    const cr = await connect({ auth: token, role: "peer", instanceId: "prod-peer-4" })
      .request({ id: "q3", generation: desc.generation, action: "query", query: { capability: "trading.clock" }, leaseMs: 0 });
    assert.strictEqual(cr.error, null);
    assert.ok(Number.isFinite(cr.result.data.now));

    // V4（NO_MCP）：网关只有 peer 一个角色。握手帧里写 role:"mcp" 没有应答、直接断开（客户端封装一律按 peer 发，
    // 所以这里用裸套接字打线上帧）；握手层的单元锁在 MC-GW-04，这里锁的是「产物接起来后仍然如此」。
    const raw = await new Promise((resolve) => {
      const s = net.connect(desc.endpoint);
      let bytes = 0;
      let settled = false;
      const done = (o) => { if (!settled) { settled = true; resolve(o); } };
      const guard = setTimeout(() => { s.destroy(); done({ bytes, closed: false }); }, 3000);
      s.on("connect", () => { s.write(JSON.stringify({ v: mod.PROTOCOL_VERSION, auth: token, role: "mcp", instanceId: "prod-mcp" }) + "\n"); });
      s.on("data", (d) => { bytes += d.length; });
      s.on("error", () => { clearTimeout(guard); done({ bytes, closed: true }); });
      s.on("close", () => { clearTimeout(guard); done({ bytes, closed: true }); });
    });
    assert.deepStrictEqual(raw, { bytes: 0, closed: true }, "mcp 角色的握手帧：无应答直接断开");
    const hr2 = await connect({ auth: token, role: "peer", instanceId: "prod-peer-5" }).request({ id: "h2", generation: desc.generation, action: "health" });
    assert.ok(hr2.result.gateway.bad_frame >= 1, "快拒计入 gateway 诊断块的 bad_frame：" + JSON.stringify(hr2.result.gateway));

    // 代际不符 → stale_generation（协议层拒绝，不落到服务层）
    await assert.rejects(
      connect({ auth: token, role: "peer", instanceId: "prod-stale" }).request({ id: "s", generation: desc.generation + 5, action: "health" }),
      (e) => e.code === "stale_generation",
    );

    // 停用后：端点无监听，新连接 no_owner
    L.deactivate();
    assert.strictEqual(readDescriptor(dataPath).state, "released");
    const gone = connect({ auth: token, role: "peer", instanceId: "prod-gone" });
    await assert.rejects(gone.hello(), (e) => e.code === "no_owner");
    // 认证材料从不出现在任何应答里（上面所有应答都已断言字段；这里再核一次整段序列化文本）
    assert.ok(!JSON.stringify([hs, hr, qr, sr, cr, hr2]).includes(token));
  } finally {
    for (const c of clients) { try { c.close(); } catch (e) { /* 已关 */ } }
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-PROD-04] 命令行：--selftest 退出 0；--health 对活 owner 退出 0、无 owner 退出 3、错 token 退出 4、代际不符退出 5", { timeout: 30000 }, async () => {
  const dir = tmpdir("cli");
  const dataPath = path.join(dir, "data");
  const mod = require(PRODUCT);
  const st0 = await runNode([PRODUCT, "--selftest"]);
  assert.strictEqual(st0.status, 0, "selftest should pass: " + st0.stderr);
  assert.ok(st0.stdout.includes("selftest ok"));
  assert.strictEqual(st0.stderr, "", "自检通过时 stderr 必须为空（机器协议 stdout 不夹日志）");
  const st2 = await runNode([PRODUCT, "--health", "--dir", marketDirOf(dataPath)]);
  assert.strictEqual(st2.status, 3, "no owner must exit 3");
  const L = mod.createMarketLifecycle({ dataPath, log: { info() {}, warn() {}, error() {} } });
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    const st3 = await runNode([PRODUCT, "--health", "--dir", marketDirOf(dataPath)]);
    assert.strictEqual(st3.status, 0, "health should be 0: " + st3.stderr);
    const snap = JSON.parse(st3.stdout);
    assert.strictEqual(snap.role, "owner");
    assert.strictEqual(snap.counters.upstreamRequests, 0);
    assert.ok(st3.stdout.length > 200, "健康快照不被日志脱敏截到 200 字符（曾把输出截成坏 JSON）");
    assert.strictEqual(st3.stderr, "");
    const authPath = path.join(marketDirOf(dataPath), "auth");
    const realToken = fs.readFileSync(authPath, "utf8");
    fs.writeFileSync(authPath, "f".repeat(64) + "\n", { mode: 0o600 });
    const st4 = await runNode([PRODUCT, "--health", "--dir", marketDirOf(dataPath)]);
    assert.strictEqual(st4.status, 4, "wrong auth must exit 4");
    fs.writeFileSync(authPath, realToken, { mode: 0o600 });
    const descPath = path.join(marketDirOf(dataPath), "owner.json");
    const desc = JSON.parse(fs.readFileSync(descPath, "utf8"));
    desc.generation += 5;
    fs.writeFileSync(descPath, JSON.stringify(desc) + "\n", { mode: 0o600 });
    const st5 = await runNode([PRODUCT, "--health", "--dir", marketDirOf(dataPath)]);
    assert.strictEqual(st5.status, 5, "generation mismatch must exit 5");
  } finally {
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-PROD-05] 挂载层 + 真实引擎（数据源显式全关）：owner 且文件落在隔离数据目录；诊断 / 设置 / 行投影自洽；三处准入一致；凭据只进引擎；总开关关闭同步停机；停用后句柄归零；全程零上游请求", { timeout: 20000 }, async () => {
  const { createCtx, flush, wait } = require("./helpers/extension-market-harness.cjs");
  const { createMarketMount } = require(MOUNT);
  const idle = async () => { await flush(); await wait(60); await flush(); await wait(60); await flush(); };
  const waitStatus = async (pred) => {   // 状态文件节流 ≥1 秒（尾随写落最终态）：有界轮询
    let st = null;
    for (const deadline = Date.now() + 4000; ; await wait(50)) {
      st = h.readStatusFile();
      if ((st && pred(st)) || Date.now() > deadline) return st;
    }
  };
  const baselineSockets = sockets();
  const baselineTimers = timers();
  const admissionOf = (list) => Object.fromEntries(list.map((p) => [p.id, p.admission]));
  const byId = (list) => Object.fromEntries(list.map((p) => [p.id, p]));
  const h = createCtx({ marketConfig: { market_enabled: true, market_providers: ALL_OFF() } });   // 显式全关：本用例锁「启用模块但不启用任何数据源 → 零上游请求」；已准入源缺省开的口径在 MC-EXT-02/47 锁
  const mount = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir });   // 不注入 deps.marketEngine → 惰性 require 真实产物
  try {
    await mount.activate();
    await idle();
    const mdir = path.join(h.ctx.extension.dataPath, "market");
    const descriptorState = () => JSON.parse(fs.readFileSync(path.join(mdir, "owner.json"), "utf8")).state;
    assert.strictEqual(descriptorState(), "owner", "引擎文件落在宿主给的隔离数据目录");
    const run = (section, params) => h.registeredViews.market.tools.market_snapshot.run(params === undefined ? { section } : { section, params });
    const act = (input) => h.registeredViews.market.tools.market_action.run(input);

    // 诊断页：模块 / 引擎 / 真实健康快照自洽
    const diag = await run("diagnostics");
    assert.strictEqual(diag.error, null);
    assert.deepStrictEqual(diag.data.module, { enabled: true, state: "active", reason: "" });
    assert.strictEqual(diag.data.engine.role, "owner");
    assert.strictEqual(diag.data.engine.status, "active");
    assert.strictEqual(diag.data.health.role, "owner", "诊断页的健康快照来自真实引擎");
    assert.strictEqual(diag.data.health.counters.upstreamRequests, 0);
    assert.deepStrictEqual(diag.data.health.providers, [], "没有启用的源：登记表为空");
    assert.deepStrictEqual(diag.data.platform, { os: process.platform, endpointKind: ENDPOINT_KIND }, "端点种类按平台如实报（POSIX 本机套接字 / Windows 具名管道）");
    for (const n of ["market-mcp-removed", "local-only", "module=active", "engine=owner/active"]) assert.ok(diag.data.notes.includes(n), "诊断说明行含 " + n + "：" + JSON.stringify(diag.data.notes));

    // 设置页（引擎已加载：准入以引擎导出为准）：16 个源逐行给出准入 / 缺省 / 凭据模式 / 门结论
    const settings = await run("settings");
    assert.strictEqual(settings.error, null);
    assert.strictEqual(settings.meta.module.state, "active");
    assert.deepStrictEqual(settings.data.providers.map((p) => p.id).slice().sort(), PRODUCT_IDS.slice().sort(), "设置页逐源列出全部 16 个登记内的源");
    assert.deepStrictEqual(admissionOf(settings.data.providers), ADMISSION, "设置页逐源给出准入状态（引擎已加载：以引擎导出为准）");
    const sp = byId(settings.data.providers);
    assert.ok(settings.data.providers.every((p) => p.enabled === false), "数据源显式全关：准入不等于启用（缺省开的口径见 MC-EXT-02/47）");
    assert.deepStrictEqual(Object.fromEntries(settings.data.providers.map((p) => [p.id, p.defaultEnabled])), DEFAULT_ENABLED, "缺省启用与产物导出一致");
    assert.deepStrictEqual(Object.fromEntries(settings.data.providers.map((p) => [p.id, p.credentialMode])), CREDENTIAL_MODE, "凭据模式：coingecko / fred 可选，tickflow / finnhub / jin10 必需");
    assert.ok(settings.data.providers.every((p) => p.credentialSet === false && p.registered === false), "没启用就没登记、没凭据");
    assert.deepStrictEqual(Object.fromEntries(settings.data.providers.map((p) => [p.id, p.gateReason])),
      Object.fromEntries(PRODUCT_IDS.map((id) => [id, ADMISSION[id] === "APPROVED" ? "disabled" : "admission"])), "拦住每个源的那道门：已准入的卡在「未启用」，未准入的卡在准入");
    assert.ok(sp.sina.capabilities.includes("quote.latest") && sp.finnhub.capabilities.includes("news.search"), "逐源能力清单取自登记表（不随启用状态变）");
    assert.ok(settings.data.providers.every((p) => typeof p.attribution === "string" && p.attribution.length > 0), "逐源署名");
    assert.deepStrictEqual([sp.ustreasury.rights, sp.fednews.rights, sp.sina.rights, sp.coingecko.rights, sp.bls.rights, sp.jin10.rights],
      ["rights-recorded", "rights-recorded", "maintainer-decision", "maintainer-decision", "not-admitted", "maintainer-decision"], "权利依据按证据类别如实给（jin10 解禁后按 decision 证据归维护者决定）");
    assert.deepStrictEqual(settings.data.legacy, { configPresent: false, credentialPresent: false }, "V3 的旧配置 / 旧凭据文件不存在");
    assert.deepStrictEqual(settings.data.watchlist, { count: 8, max: 200, highFreq: 1, highFreqMax: 12, groups: 3, groupsMax: 24, revision: 0 }, "首次启动落缺省精选自选：" + JSON.stringify(settings.data.watchlist));

    // 模块关闭、引擎没加载时，设置页读的是挂载层里的准入镜像——必须与产物导出的登记表逐行一致（第二处准入状态）
    const product = require(PRODUCT);
    const off = createCtx({ marketConfig: { market_enabled: false } });
    let mirror = null;
    try {
      const mountOff = createMarketMount(off.ctx, { runtimeDir: off.runtimeDir });
      await mountOff.activate();
      mirror = await off.registeredViews.market.tools.market_snapshot.run({ section: "settings" });
      mountOff.deactivate();
    } finally { off.cleanup(); }
    assert.strictEqual(mirror.error, null);
    assert.strictEqual(mirror.meta.module.state, "disabled", "模块关闭时设置页照常可读");
    assert.deepStrictEqual(admissionOf(mirror.data.providers), ADMISSION, "挂载层镜像（引擎未加载）的准入与产物导出一致");
    assert.deepStrictEqual(Object.fromEntries(mirror.data.providers.map((p) => [p.id, p.defaultEnabled])), DEFAULT_ENABLED, "镜像的缺省启用与产物导出一致");
    assert.deepStrictEqual(Object.fromEntries(mirror.data.providers.map((p) => [p.id, p.credentialMode])), CREDENTIAL_MODE, "镜像的凭据模式");
    assert.deepStrictEqual(mirror.data.providers.filter((p) => p.credentialMode === "required").map((p) => p.id).sort(),
      product.PROVIDER_ADMISSION.filter((r) => r.needsCredential === true).map((r) => r.id).sort(), "镜像里「需凭据」的源与产物导出的 needsCredential 一致");
    // 第三处：状态文件里的逐源准入（面板读它）。状态文件写入节流 ≥1 秒：引擎转活跃后的终态靠节流窗口结束时的
    // 尾随写落盘，等到它为止（此刻读到的可能还是启动中那一拍）
    const status0 = await waitStatus((s) => s.module.state === "active");
    assert.deepStrictEqual(Object.fromEntries(status0.providers.map((p) => [p.id, p.admission])), ADMISSION, "状态文件的逐源准入与产物导出一致");
    assert.deepStrictEqual(status0.module, { enabled: true, state: "active", reason: "" });

    // 行情页（别名 overview）：没有启用任何数据源也给出完整目录投影——行明确「无数据源」，不造数据
    const overview = await run("overview");
    assert.strictEqual(overview.error, null);
    assert.strictEqual(overview.ok, true);
    assert.deepStrictEqual(overview.meta.module, { enabled: true, state: "active", reason: "" });
    assert.deepStrictEqual(overview.data.page, { offset: 0, limit: 50, total: CATALOG_TOTAL });
    assert.strictEqual(overview.data.items.length, 50);
    assert.deepStrictEqual(overview.data.categories[0], { id: "all", count: CATALOG_TOTAL, quotable: 0 });
    assert.ok(overview.data.items.every((x) => x.quotable === false && x.quote === null), "没有任何数据源：每行都标明不可报价、报价为空");
    assert.deepStrictEqual([overview.data.items[0].error, overview.data.items[0].source], [{ code: "unsupported", detail: "no-source" }, { providerId: null, fallbackFrom: [] }]);
    assert.strictEqual(overview.data.items[0].quality.status, "unavailable");
    assert.ok(overview.data.items.every((x) => x.name && typeof x.name.zh === "string" && typeof x.name.en === "string" && x.symbol), "行名是 {zh,en}（契约 §2）");
    assert.deepStrictEqual(overview.data.breadth, { total: 50, valid: 0, up: 0, down: 0, flat: 0, unavailable: 50, staleExcluded: 0 }, "广度：本页全部不可用");
    assert.deepStrictEqual(overview.data.items.slice(0, 8).map((x) => x.instrumentId), ["commodity:spot:XAUUSD", "commodity:spot:XAGUSD", "index:SSE:000001", "index:HKEX:HSI", "index:US:SPX", "index:US:NDX", "futures:NYMEX:CL:continuous", "fx:USD:JPY"], "缺省序：精选置顶（契约 §3.1）");
    const total = await run("market", { limit: 50, offset: 100 });
    assert.strictEqual(total.data.items.length, 26, "第三页补齐 126");

    // 自选：本地投影（缺省 8 项 + 内置三组），行内不造报价
    const watch = await run("watchlist");
    assert.strictEqual(watch.error, null);
    assert.deepStrictEqual(watch.data.items.map((x) => x.instrumentId), ["commodity:spot:XAUUSD", "commodity:spot:XAGUSD", "index:SSE:000001", "index:HKEX:HSI", "index:US:SPX", "fx:USD:JPY", "crypto:spot:BTCUSD", "macro:US:DGS10"]);
    assert.deepStrictEqual(watch.data.groups.map((g) => [g.id, g.name, g.count]), [["all", "全部", 8], ["indices", "指数", 3], ["metals", "贵金属", 2], ["crypto", "加密", 1]]);
    assert.ok(watch.data.items.every((x) => x.quote === null && x.watched === true), "自选行不造数据");
    assert.strictEqual(watch.data.items[0].highFreq, true);

    // 「添加资产」的目录检索动作：真机缺陷回归（此前目录恒为空）；分页与上限由引擎给
    const found = await act({ action: "search.instruments" });
    assert.strictEqual(found.ok, true);
    assert.deepStrictEqual([found.data.items.length, found.data.total, found.data.offset, found.data.limit], [20, CATALOG_TOTAL, 0, 20], "缺省一页 20");
    const found50 = await act({ action: "search.instruments", limit: 50 });
    assert.strictEqual(found50.data.items.length, 50);
    const foundXau = await act({ action: "search.instruments", keyword: "XAU" });
    assert.ok(foundXau.data.items.some((x) => x.instrumentId === XAU), "关键字命中现货黄金");
    assert.ok(foundXau.data.items.every((x) => x.name && typeof x.name.zh === "string"), "目录项名称是 {zh,en}（页面按 locale 取）");
    assert.deepStrictEqual(await act({ action: "search.instruments", limit: 51 }), { ok: false, error: { code: "invalid-input", detail: "limit" } }, "一页上限 50");

    // 凭据只进引擎、不出现在任何出口（快照 / 诊断 / 状态文件 / 日志）
    const SECRET = "SEKTOKEN-prod-7766";
    assert.deepStrictEqual(await act({ action: "credential.set", token: SECRET }), { ok: false, error: { code: "invalid-input", detail: "providerId" } }, "凭据按源分桶：缺 providerId 拒绝");
    const credFile = path.join(h.ctx.extension.dataPath, "market-v4", "credentials.json");
    assert.strictEqual(fs.existsSync(credFile), false, "被拒的请求不落凭据文件");
    assert.deepStrictEqual(await act({ action: "credential.set", providerId: "finnhub", token: SECRET }), { ok: true, data: { hasKey: true } });
    if (process.platform !== "win32") assert.strictEqual(fs.statSync(credFile).mode & 0o777, 0o600, "凭据文件 0600");
    assert.strictEqual(JSON.parse(fs.readFileSync(credFile, "utf8")).providers.finnhub, SECRET, "凭据落 <dataPath>/market-v4/credentials.json 的 finnhub 桶");
    await idle();
    const all = JSON.stringify([await run("diagnostics"), await run("settings"), await run("overview"), h.readStatusFile()]);
    assert.ok(!all.includes(SECRET), "凭据原文不出现在任何快照 / 状态文件");
    assert.ok(!h.logLines.some((l) => l.join(" ").includes(SECRET)), "凭据原文不进日志");
    const settings2 = (await run("settings")).data.providers;
    assert.strictEqual(byId(settings2).finnhub.credentialSet, true, "设置页只出「已设置」布尔");
    assert.strictEqual(byId(settings2).finnhub.registered, false, "有凭据但没启用：仍不登记");
    assert.strictEqual((await run("diagnostics")).data.credentialSet.finnhub, true);
    assert.strictEqual(fs.existsSync(path.join(h.ctx.extension.dataPath, "market", "credential.json")), false, "不落 V3 的旧凭据文件");

    // 零上游请求（行情页 / 自选 / 检索 / 凭据变更之后复核一次）
    assert.strictEqual((await run("diagnostics")).data.health.counters.upstreamRequests, 0, "全程零上游请求");

    // 总开关经宿主设置关闭 → 引擎同步停机、描述符 released、数据分节回 disabled、设置页仍可读
    await act({ action: "settings.update", values: { market_enabled: false } });
    await idle();
    assert.strictEqual(descriptorState(), "released");
    assert.strictEqual((await run("overview")).error.code, "disabled");
    assert.deepStrictEqual((await run("overview")).meta.module, { enabled: false, state: "disabled", reason: "" });
    assert.strictEqual((await run("settings")).data.config.market_enabled, false, "关闭后设置页照常可读");
    assert.strictEqual((await run("diagnostics")).data.module.state, "disabled");
    /* v661 起芯片不再走 composer.status 插槽（宿主 Radix tooltip 遇 scroll 即收，改浮层自绘）：载荷随 market-status.json
     * 的 chip 字段下发，总开关关闭时由 stopEngineSoft 清空（置空链本身的断言在 tests/extension-market.test.cjs）。
     * 真实引擎链上钉两件事：插槽全程零写入、关闭后状态文件里没有芯片载荷。
     * 每日巡检 WDA-125：这里原断言「插槽 patch.visible === false」是 v661 之前的契约，Linux / macOS CI 红了没人看见——
     * 本用例在 Windows 上整例跳过。 */
    assert.deepStrictEqual(h.slotUpdates.filter((s) => s.itemId === "market-chip"), [], "v661：芯片不走插槽，插槽零写入");
    /* stopEngineSoft 里的 writeStatusFile 受 1 秒节流：尾随写最迟一个节流窗口之后才落盘，等到载荷清空为止 */
    let statusChip;
    for (const deadline = Date.now() + 4000; ; await wait(50)) {
      statusChip = (h.readStatusFile() || {}).chip;
      if (statusChip === null || Date.now() > deadline) break;
    }
    assert.strictEqual(statusChip, null, "总开关关闭：状态文件的芯片载荷清空，浮层自绘据此摘除");
  } finally {
    mount.deactivate();
    await idle();
    h.cleanup();
  }
  await idle();
  if (baselineSockets != null) await assertSocketsSettled(baselineSockets, "停用后不留监听 / 连接句柄");
  if (baselineTimers != null) assert.ok(timers() <= baselineTimers, "停用后不留定时器：" + timers() + " > " + baselineTimers);
});

test("[MC-PROD-06] 真实服务的事件经 L.onEvent 送达且带选举代际；health 的代际与描述符一致；目录搜索分页列出全表", { timeout: 15000 }, async () => {
  // 真机缺陷回归（零桩）：服务层代际（enable / applyConfig 自增）与选举代际不是同一个数，旧的事件出口
  // 拿两者比较，把真实服务的事件全部丢掉——桩服务总是发选举代际，桩测试盖不住。
  const E = require(PRODUCT);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "mkprod6-"));
  const L = E.createMarketLifecycle({ dataPath: work, log: { info() {}, warn() {}, error() {} } });
  try {
    L.applyConfig({ enabled: true });
    await L.activate();
    assert.strictEqual(L.state().role, "owner");
    L.applyConfig({ refreshBaseSeconds: 60 }); // 挂载层启动后会下发完整配置：服务层代际由此与选举代际错开
    const electionGen = L.state().generation;
    const seen = [];
    const off = L.onEvent((e) => seen.push(e));
    L.setCredential("finnhub", "sentinel-token-123");   // finnhub 没启用：只发 auth 事件，不登记、不出网
    assert.strictEqual(seen.length, 1, "真实服务发出的 auth 事件必须送达");
    assert.strictEqual(seen[0].type, "auth");
    assert.strictEqual(seen[0].generation, electionGen, "事件代际 = 选举代际");
    assert.ok(!JSON.stringify(seen).includes("sentinel-token-123"), "事件里不带凭据原文");
    off();
    L.setCredential("finnhub", null);
    assert.strictEqual(seen.length, 1, "退订后不再回调");
    const descriptorGen = JSON.parse(fs.readFileSync(path.join(work, "market", "owner.json"), "utf8")).generation;
    assert.strictEqual(descriptorGen, electionGen);
    assert.strictEqual((await L.health()).generation, electionGen, "health 的 generation 是选举代际，不是服务层自己的计数");
    // 网关 health 应答（peer 视角）与上面是同一个数
    const token = fs.readFileSync(path.join(work, "market", "auth"), "utf8").trim();
    const c = E.connectGateway(endpointOf(work), { auth: token, role: "peer", instanceId: "prod6", timeoutMs: 3000 });
    try {
      const reply = await c.request({ id: "h", generation: electionGen, action: "health" });
      assert.ok(!reply.error, "peer health 成功：" + JSON.stringify(reply).slice(0, 200));
      assert.strictEqual(reply.result.generation, electionGen);
    } finally { c.close(); }
    const r = await L.query({ capability: "instrument.search", params: { limit: 50 } });
    assert.strictEqual(r.error, null);
    assert.strictEqual(r.data.length, 50, "一页上限 50");
    assert.strictEqual(r.page.total, CATALOG_TOTAL, "目录全表 126 项（契约分册 §3.1）");
    assert.strictEqual((await L.query({ capability: "instrument.search", params: {} })).data.length, 20, "limit 缺省 20");
    const p3 = await L.query({ capability: "instrument.search", params: { limit: 50, offset: 100 } });
    assert.deepStrictEqual([p3.data.length, p3.page.offset, p3.page.total], [26, 100, CATALOG_TOTAL], "末页补齐");
    assert.strictEqual((await L.health()).counters.upstreamRequests, 0, "本地目录不出网");
  } finally {
    L.dispose();
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("[MC-PROD-07] 英文语言环境下（数据源显式全关）：行名 / 组名 / 源名取英文；name 是 {zh,en}，行投影两语都给", { timeout: 20000 }, async () => {
  const { createCtx, flush, wait } = require("./helpers/extension-market-harness.cjs");
  const { createMarketMount } = require(MOUNT);
  const idle = async () => { await flush(); await wait(60); await flush(); await wait(60); await flush(); };
  const h = createCtx({ marketConfig: { market_enabled: true, market_providers: ALL_OFF() }, locale: "en-US" });
  const mount = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir });
  try {
    await mount.activate();
    await idle();
    const run = (section, params) => h.registeredViews.market.tools.market_snapshot.run(params === undefined ? { section } : { section, params });
    const watch = await run("watchlist");
    assert.strictEqual(watch.meta.locale, "en-US");
    assert.strictEqual(watch.data.items.length, 8);
    const xau = watch.data.items.find((x) => x.instrumentId === XAU);
    assert.deepStrictEqual(xau.name, { zh: "现货黄金", en: "Spot Gold" }, "行名两语都给（不是 [object Object]），英文环境取 name.en");
    assert.deepStrictEqual(watch.data.groups.map((g) => g.name), ["All", "Indices", "Metals", "Crypto"], "内置组名取英文");
    const market = await run("market", { limit: 50 });
    assert.ok(market.data.items.every((x) => typeof x.name.en === "string" && x.name.en.length > 0), "目录全页英文名非空");
    assert.deepStrictEqual(market.data.items.find((x) => x.instrumentId === "equity:US:NVDA").name, { zh: "英伟达", en: "NVIDIA" });
    const settings = await run("settings");
    const sp = Object.fromEntries(settings.data.providers.map((p) => [p.id, p]));
    assert.deepStrictEqual(sp.sina.name, { zh: "新浪财经", en: "Sina Finance" });
    assert.deepStrictEqual([sp.ustreasury.name.en, sp.fednews.name.en, sp["builtin-calendar"].name.en], ["U.S. Treasury", "Fed Press", "Builtin central-bank calendar"]);
    assert.deepStrictEqual([settings.meta.sourceNames.sina, settings.meta.sourceNames.eastmoney, settings.meta.sourceNames.jin10], ["Sina Finance", "Eastmoney", "Jin10"], "源名表按语言给（与 ⚙ 面板同一个名字）");
    assert.strictEqual((await run("diagnostics")).data.health.counters.upstreamRequests, 0, "零上游请求");
  } finally {
    mount.deactivate();
    await idle();
    h.cleanup();
  }
});

// 端点放不下 / 平台不支持：同一条降级链（模块开着、引擎起不来 → 设置页与诊断页照常可用、数据分节回 no_owner＋原因、零足迹）
// endpointKind：端点放不下时引擎没起来＝none；Windows 是平台门先落（引擎不启动）＝unsupported（桥契约 §诊断的枚举）
async function assertEngineNotStarted(h, dataPath, reason, endpointKind = "none") {
  const run = (section, params) => h.registeredViews.market.tools.market_snapshot.run(params === undefined ? { section } : { section, params });
  const act = (input) => h.registeredViews.market.tools.market_action.run(input);
  const diag = await run("diagnostics");
  assert.strictEqual(diag.error, null);
  assert.strictEqual(fs.existsSync(marketDirOf(dataPath)), false, "连 market/ 目录都不建");
  assert.deepStrictEqual(diag.meta.module, { enabled: true, state: "unsupported", reason });
  assert.deepStrictEqual(diag.data.module, { enabled: true, state: "unsupported", reason });
  assert.deepStrictEqual({ role: diag.data.engine.role, status: diag.data.engine.status, reason: diag.data.engine.reason }, { role: "none", status: "failed", reason });
  assert.strictEqual(diag.data.health, null, "引擎没起来：没有健康快照（不是造一份 role:none 的假快照）");
  assert.deepStrictEqual(diag.data.platform, { os: process.platform, endpointKind });
  assert.ok(diag.data.notes.includes("module=unsupported reason=" + reason), JSON.stringify(diag.data.notes));
  assert.ok(diag.data.notes.includes("engine=not-running"), JSON.stringify(diag.data.notes));
  assert.ok(!diag.data.notes.some((n) => n.startsWith("engine-load-failed")), "引擎文件完好，只是起不来：" + JSON.stringify(diag.data.notes));
  for (const section of ["overview", "market", "watchlist", "detail", "sparks", "rail", "calendar", "news", "macro"]) {
    const params = section === "detail" ? { instrumentId: XAU } : section === "sparks" ? { instrumentIds: [XAU] } : section === "macro" ? { scope: "curve" } : undefined;
    const r = await run(section, params);
    assert.strictEqual(r.ok, false, section + " 按错误降级，不造数据：" + JSON.stringify(r).slice(0, 120));
    assert.strictEqual(r.data, null, section);
    assert.deepStrictEqual([r.error.code, r.error.detail], ["no_owner", reason], section + " 的原因逐字透出");
  }
  assert.deepStrictEqual(await act({ action: "search.instruments", keyword: "XAU" }), { ok: false, error: { code: "no_owner", detail: reason } }, "检索动作同样拒绝");
  // 设置页 / 预警页是本地投影：照常可读
  const settings = await run("settings");
  assert.strictEqual(settings.error, null);
  assert.strictEqual(settings.data.providers.length, PRODUCT_IDS.length, "模块开着、只是引擎起不来：设置页照常可用");
  assert.strictEqual(settings.data.providers.every((p) => p.registered === false), true);
  const alerts = await run("alerts");
  assert.strictEqual(alerts.error, null, "预警页（本地规则）照常可读");
  // 状态文件（面板读它）：模块 unsupported＋原因。状态文件写入节流 ≥1 秒：起不来那一拍的终态靠尾随写落盘，等到它为止
  let status = null;
  for (const deadline = Date.now() + 4000; ; await new Promise((r) => setTimeout(r, 50))) {
    status = h.readStatusFile();
    if ((status && status.module.state === "unsupported") || Date.now() > deadline) break;
  }
  assert.deepStrictEqual(status.module, { enabled: true, state: "unsupported", reason });
  assert.deepStrictEqual({ role: status.engine.role, status: status.engine.status, reason: status.engine.reason }, { role: "none", status: "failed", reason });
}

test("[MC-PROD-08] 端点路径超长（挂载层 + 真实引擎；数据目录与短目录回退根都放不下）：不建 market/ 目录、不监听，诊断给出 endpoint-too-long，数据分节按 no_owner 降级；设置页 / 诊断页照常可用", { timeout: 20000, skip: POSIX_ONLY }, async () => {
  const { createCtx, flush, wait } = require("./helpers/extension-market-harness.cjs");
  const { createMarketMount } = require(MOUNT);
  const idle = async () => { await flush(); await wait(60); await flush(); await wait(60); await flush(); };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "mkprod8-"));
  // <dataPath>/market/m.s 恰好超上限 1 字节 → 数据目录下的 gw.sock 与 m.s 都放不下（与 lifecycle 测试同一构造法）
  const k = (process.platform === "darwin" ? 103 : 107) + 1 - (Buffer.byteLength(path.join(work, "market", "m.s")) + 1);
  const dataPath = path.join(work, "x".repeat(k));
  // V4：数据目录放不下时引擎回退到 <回退根>/zm-<uid>-<哈希>/（默认回退放得下 → 引擎照常启动，见 MC-PROD-09）。
  // 这里把回退根也注入成放不下的长度，锁的是「两边都放不下」的零足迹
  const shortRoot = path.join(work, "r".repeat(128));
  const sockets0 = sockets();
  const h = createCtx({ marketConfig: { market_enabled: true, market_providers: ALL_OFF() }, dataPath });
  const mount = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir, shortRoot });
  try {
    await mount.activate();
    await idle();
    await assertEngineNotStarted(h, dataPath, "endpoint-too-long");
    assert.strictEqual(fs.existsSync(dataPath), false, "连数据目录都不建");
    assert.strictEqual(fs.existsSync(shortRoot), false, "回退根目录也不建");
    if (sockets0 != null) assert.strictEqual(sockets(), sockets0, "没有新增监听句柄");
  } finally {
    mount.deactivate();
    await idle();
    h.cleanup();
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("[MC-PROD-09] 数据目录放不下、短目录回退放得下（挂载层 + 真实引擎，数据源显式全关）：引擎照常成为 owner、端点落在回退目录（0700），数据目录不建；诊断 endpointKind=short-dir-fallback、不出目录原因行；零上游请求；停用后摘掉端点", { timeout: 20000, skip: POSIX_ONLY }, async () => {
  const { createCtx, flush, wait } = require("./helpers/extension-market-harness.cjs");
  const { createMarketMount } = require(MOUNT);
  const idle = async () => { await flush(); await wait(60); await flush(); await wait(60); await flush(); };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "mkprod9-"));
  const k = (process.platform === "darwin" ? 103 : 107) + 1 - (Buffer.byteLength(path.join(work, "market", "m.s")) + 1);
  const dataPath = path.join(work, "x".repeat(k));
  const shortRoot = path.join(work, "s"); // 注入回退根（默认是系统临时目录，挂载层不传就用它）
  const sockets0 = sockets();
  const h = createCtx({ marketConfig: { market_enabled: true, market_providers: ALL_OFF() }, dataPath });
  const mount = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir, shortRoot });
  try {
    await mount.activate();
    await idle();
    const run = (section, params) => h.registeredViews.market.tools.market_snapshot.run(params === undefined ? { section } : { section, params });
    const diag = await run("diagnostics");
    assert.strictEqual(diag.error, null);
    assert.deepStrictEqual(diag.data.module, { enabled: true, state: "active", reason: "" }, JSON.stringify(diag.data.notes));
    assert.strictEqual(diag.data.engine.role, "owner", "回退目录里照常成为 owner：" + JSON.stringify(diag.data.notes));
    assert.deepStrictEqual(diag.data.platform, { os: process.platform, endpointKind: "short-dir-fallback" });
    assert.strictEqual(diag.data.notes.some((n) => n.startsWith("engine-dir=")), false, "目录没问题就不出原因行");
    assert.strictEqual(fs.existsSync(path.join(dataPath, "market")), false, "数据目录放不下：不在那里建 market/");
    assert.strictEqual(fs.existsSync(dataPath), false, "连数据目录都不建");
    const names = fs.readdirSync(shortRoot);
    assert.strictEqual(names.length, 1, "回退根下只有这一个目录：" + JSON.stringify(names));
    const alt = path.join(shortRoot, names[0]);
    assert.match(names[0], typeof process.getuid === "function" ? /^zm-\d+-[0-9a-f]{12}$/ : /^zm-[0-9a-f]{12}$/);
    assert.strictEqual(fs.lstatSync(alt).isSymbolicLink(), false);
    assert.strictEqual(fs.statSync(alt).mode & 0o777, 0o700, "回退目录本人私有");
    assert.ok(fs.lstatSync(path.join(alt, "gw.sock")).isSocket(), "端点文件在回退目录里");
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(alt, "owner.json"), "utf8")).state, "owner");
    assert.strictEqual(fs.statSync(path.join(alt, "auth")).mode & 0o777, 0o600);
    // 数据分节照常（数据源全关：目录投影可读、不造报价）
    const overview = await run("overview");
    assert.strictEqual(overview.ok, true, JSON.stringify(overview.error));
    assert.strictEqual(overview.data.items.length, 50);
    assert.ok(overview.data.items.every((x) => x.quotable === false && x.quote === null), "没启用数据源：每行标明不可报价");
    assert.strictEqual((await run("diagnostics")).data.health.counters.upstreamRequests, 0, "全程零上游请求");
  } finally {
    mount.deactivate();
    await idle();
    h.cleanup();
    fs.rmSync(work, { recursive: true, force: true });
  }
  await idle();
  if (sockets0 != null) await assertSocketsSettled(sockets0, "停用后不留监听 / 连接句柄");
});

// Windows 专属：端点是具名管道 \\.\pipe\zusage-market-<sha256(目录)[0:16]>（POSIX 上没有这个概念，显式跳过）。
// 锁定修复后的行为：引擎照常成为 owner（不再是 platform-unsupported）、描述符与认证材料落在数据目录、
// 端点名字稳定可复算、peer 客户端能连上同一个管道、诊断 endpointKind=pipe、退场后描述符 released 且管道消失。
const WIN_ONLY = process.platform !== "win32" && "具名管道端点只在 Windows 上存在";
test("[MC-PROD-W1] Windows：行情引擎在具名管道上照常运行（挂载层 + 真实引擎）——成为 owner、描述符 / 认证材料落盘、端点为 \\.\\pipe\\ 名、peer 可连、诊断 endpointKind=pipe；停用后描述符 released、管道消失、句柄归零", { timeout: 20000, skip: WIN_ONLY }, async () => {
  const { createCtx, flush, wait } = require("./helpers/extension-market-harness.cjs");
  const { createMarketMount } = require(MOUNT);
  const E = require(PRODUCT);
  const idle = async () => { await flush(); await wait(60); await flush(); await wait(60); await flush(); };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "mkprodw1-"));
  const dataPath = path.join(work, "data");
  const sockets0 = sockets();
  const h = createCtx({ marketConfig: { market_enabled: true, market_providers: ALL_OFF() }, dataPath });
  const mount = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir });
  let desc = null; // 描述符（try 内读出；finally 的退场断言用它的管道名）
  try {
    await mount.activate();
    await idle();
    const run = (section) => h.registeredViews.market.tools.market_snapshot.run({ section });
    const diag = await run("diagnostics");
    assert.strictEqual(diag.error, null);
    assert.deepStrictEqual(diag.data.module, { enabled: true, state: "active", reason: "" }, JSON.stringify(diag.data.notes));
    assert.strictEqual(diag.data.engine.role, "owner", "Windows 上照常成为 owner：" + JSON.stringify(diag.data.notes));
    assert.strictEqual(diag.data.health.role, "owner", "健康快照来自真实引擎");
    assert.deepStrictEqual(diag.data.platform, { os: "win32", endpointKind: "pipe" }, "诊断如实报具名管道端点");
    assert.ok(!diag.data.notes.some((n) => /platform-unsupported|engine-dir=/.test(n)), "不再有平台门 / 目录原因行：" + JSON.stringify(diag.data.notes));

    // 描述符与认证材料落在数据目录；端点是管道名且可由目录路径复算（同一目录的各实例算出同一个名字）
    const mdir = marketDirOf(dataPath);
    assert.strictEqual(fs.existsSync(mdir), true, "Windows 上建 market/ 目录放描述符与认证材料");
    desc = readDescriptor(dataPath);
    assert.strictEqual(desc.state, "owner");
    assert.match(desc.endpoint, /^\\\\\.\\pipe\\zusage-market-[0-9a-f]{16}$/, "端点是具名管道名：" + desc.endpoint);
    // 管道名由 market 目录的**规范形式**（真实路径小写：8.3 短名展开、大小写归一）哈希得出——同一目录的不同写法算出同一个名字
    const expectHash = require("node:crypto").createHash("sha256").update(fs.realpathSync.native(mdir).toLowerCase(), "utf8").digest("hex").slice(0, 16);
    assert.strictEqual(desc.endpoint, "\\\\.\\pipe\\zusage-market-" + expectHash, "管道名由 market 目录规范形式哈希得出、各实例一致");
    assert.strictEqual(fs.existsSync(path.join(mdir, "gw.sock")), false, "端点不再是数据目录里的 socket 文件");
    assert.match(readToken(dataPath), /^[0-9a-f]{64}$/);

    // 数据分节：数据源显式全关 → 目录投影照常可读、不造报价（引擎可达，不再是 no_owner）
    const overview = await run("overview");
    assert.strictEqual(overview.ok, true, JSON.stringify(overview.error));
    assert.strictEqual(diag.data.health.counters.upstreamRequests, 0, "全程零上游请求");

    // peer 客户端：照描述符里的管道名 + 认证材料握手、健康查询透传
    const peer = E.connectGateway(desc.endpoint, { auth: readToken(dataPath), role: "peer", instanceId: "prodw1-peer", timeoutMs: 3000 });
    try {
      const hello = await peer.hello();
      assert.strictEqual(hello.ok, true, "peer 经具名管道握手成功：" + JSON.stringify(hello));
      assert.strictEqual(hello.instanceId, desc.instanceId, "应答的 instanceId 与描述符一致");
      const rep = await peer.request({ id: "h", generation: hello.generation, action: "health" });
      assert.strictEqual(rep.error, null, JSON.stringify(rep));
      assert.strictEqual(rep.result.role, "owner");
    } finally { peer.close(); }
    // 先核身再交认证材料（win32 管道名字空间全机共享；HMAC 质询–应答）：认证材料对得上照常握手；对不上以 no_owner 结算
    const verified = E.connectGateway(desc.endpoint, { auth: readToken(dataPath), role: "peer", instanceId: "prodw1-verified", timeoutMs: 3000, verifyOwner: true });
    try {
      assert.strictEqual((await verified.hello()).ok, true, "质询–应答对得上：照常握手");
    } finally { verified.close(); }
    const unverified = E.connectGateway(desc.endpoint, { auth: "f".repeat(64), role: "peer", instanceId: "prodw1-unverified", timeoutMs: 3000, verifyOwner: true });
    const unverifiedHello = await unverified.hello().catch((e) => ({ ok: false, code: e && e.code }));
    assert.deepStrictEqual(unverifiedHello, { ok: false, code: "no_owner" }, "质询–应答对不上：不发认证材料，按网关不可达结算");
    unverified.close();
    // 错 token 被拒（管道上的认证语义与 UDS 一致）
    const bad = E.connectGateway(desc.endpoint, { auth: "f".repeat(64), role: "peer", instanceId: "prodw1-bad", timeoutMs: 3000 });
    const badHello = await bad.hello().catch((e) => ({ ok: false, code: e && e.code }));
    assert.strictEqual(badHello.ok, false, "错 token 必须被拒");
    bad.close();
  } finally {
    mount.deactivate();
    await idle();
    // 退场（目录清理前读）：描述符 released；管道随关停序消失——再连得 ENOENT。
    // try 在读到描述符之前就失败时 desc 还是 null：退场断言不做了（让原始失败原样冒出来），别用 TypeError 盖掉它
    if (desc) {
      assert.strictEqual(readDescriptor(dataPath).state, "released", "停用后描述符 released");
      const gone = await new Promise((res) => { const c = require("node:net").connect(desc.endpoint); c.once("connect", () => { c.destroy(); res("connected(!)"); }); c.once("error", (e) => res(e.code)); });
      assert.strictEqual(gone, "ENOENT", "管道随关停序消失（在途连接销毁后），不留 stale 端点");
    }
    h.cleanup();
    fs.rmSync(work, { recursive: true, force: true });
  }
  await idle();
  if (sockets0 != null) await assertSocketsSettled(sockets0, "停用后不留监听 / 连接句柄");
});

test("[MC-PROD-GEN-FLOOR] 引擎代际地板：owner 描述符丢失（被清／写盘失败回读不到）后重选，同一数据目录的代际从地板续、不从 1 重来——视图的 generation 水位线不被锁死", { timeout: 30000 }, async () => {
  const { createCtx, flush, wait } = require("./helpers/extension-market-harness.cjs");
  const { createMarketMount } = require(MOUNT);
  const idle = async () => { await flush(); await wait(60); await flush(); await wait(60); await flush(); };
  const h = createCtx({ marketConfig: { market_enabled: true, market_providers: ALL_OFF() } });
  const mdir = path.join(h.ctx.extension.dataPath, "market");
  const genOf = () => JSON.parse(fs.readFileSync(path.join(mdir, "owner.json"), "utf8")).generation;
  let mount = null;
  try {
    mount = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir });
    await mount.activate();
    await idle();
    const g1 = genOf();
    mount.deactivate();
    mount = null;
    await idle();
    mount = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir });
    await mount.activate();
    await idle();
    const g2 = genOf();
    assert.ok(g2 > g1, "描述符链完好时重开：代际严格递增 " + g1 + "→" + g2);
    mount.deactivate();
    mount = null;
    await idle();
    fs.rmSync(path.join(mdir, "owner.json"));   // 模拟描述符丢失（owner.json 被清／损坏回读不到）
    mount = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir });
    await mount.activate();
    await idle();
    const g3 = genOf();
    assert.ok(g3 > g2, "描述符丢后重选：代际从地板续仍严格递增 " + g2 + "→" + g3 + "（修前会从 1 重来，视图从此拒收一切新帧）");
    mount.deactivate();
    mount = null;
  } finally {
    if (mount) mount.deactivate();
    h.cleanup();
  }
});
