"use strict";
// 市场行情设置：主进程桥冷接线回归（Market V4.0，契约 B：specs/market-v4-bridge-contract.md §8/§8.1）。
// market settings 区块真实函数切片直跑（临时目录真写真读）+ 配置锁共享用例契约
// （tests/helpers/market-config-lock-contract.cjs，主进程桥侧实现；V4 锁名 market-v4-config.json.lock）
// + pollPluginRequests 分发分支 + 准入镜像与构建产物一致性（PROVIDER_ADMISSION / PROVIDER_DEFAULTS）
// + V3 文件隔离（互不相干：不读、不写、不删除）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const cp = require("node:child_process");
const { pathToFileURL, fileURLToPath } = require("node:url");

const { getInjectSlice } = require("./helpers/overlay-extract.cjs");
const { createScope } = require("../main-supervisor.cjs");
const { registerLockContract, registerLockWriteFailureContract } = require("./helpers/market-config-lock-contract.cjs");

/* 实现在 domain-market-settings.cjs（主进程业务域）：整段切片直跑，目录监听与监听器经真实作用域登记 */
const BLOCK = getInjectSlice("marketSettings");
/* 已放行的作用域（真实监督核实现）：域在 activate 里登记的 watcher / 监听 / 定时器都归它 */
const openedScope = (sandboxFs) => { const scope = createScope(1, { fs: sandboxFs, timers: { setTimeout, clearTimeout, setInterval, clearInterval } }); scope._open(); return scope; };

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "zu-market-test-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/* 宽限窗口：错误行为一现形立即 true（快速失败），到点仍无 false（断言原状） */
async function pollFlip(fn, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (fn()) return true;
    if (Date.now() > deadline) return false;
    await sleep(5);   // 步进
  }
}
async function until(fn, ms = 3000) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (fn()) return;
    if (Date.now() > deadline) throw new Error("until: 条件在时限内未满足");
    await sleep(15);
  }
}
const cfgPath = (dir) => path.join(dir, "market-v4-config.json");
const statusPath = (dir) => path.join(dir, "market-v4-status.json");
const SCHEMA = "raxbox.market.config/4";

/* 准入镜像（与 src/market/providers/01-admission.cjs 的 18 条登记同源；一致性另有专项用例对构建产物锁定） */
const APPROVED_FREE = ["sina", "tencent", "eastmoney", "coingecko", "coinbase", "frankfurter", "ustreasury", "fred", "fednews", "builtin-calendar",
  "tiantian", "eastmoney-data", "sina-boards", "eastmoney-emdatah5"];   // 2026-12-16 维护者决定：四新源默认开（免 key、冒烟留证通过）
const APPROVED_CRED = ["tickflow", "finnhub", "jin10", "hithink"];   // 2026-12-12 金十解禁进需凭据组；同日同花顺接入
const BLOCKED = [];   // bls/twelvedata 2026-12-17 按用户令退役出登记表（不是 BLOCKED，是整行不存在）
const DEFAULT_OFF = [];   // 机制保留给未来「APPROVED 但默认关」源（当前为空）

/* 回执里 config 的全默认形状（契约 §8.1：缺省 chip 档 detail；20 源按 PROVIDER_DEFAULTS；
 * 自选缺失 → 精选预设 8 项 + 内置组 indices/metals/crypto；2026-12-17 bls/twelvedata 退役出表 */
function defaultProviders() {
  const out = {};
  for (const id of APPROVED_FREE) out[id] = { enabled: true };
  for (const id of APPROVED_CRED.concat(BLOCKED)) out[id] = { enabled: false };
  for (const id of DEFAULT_OFF) out[id] = { enabled: false };
  return out;
}
function defaultWatchlist() {
  return {
    version: 4, revision: 0,
    groups: [
      { id: "indices", name: "指数", builtin: true },
      { id: "metals", name: "贵金属", builtin: true },
      { id: "crypto", name: "加密", builtin: true },
    ],
    items: ["commodity:spot:XAUUSD", "commodity:spot:XAGUSD", "index:SSE:000001", "index:HKEX:HSI",
      "index:US:SPX", "fx:USD:JPY", "crypto:spot:BTCUSD", "macro:US:DGS10"],
    highFreq: ["commodity:spot:XAUUSD"],
    memberships: {
      indices: ["index:SSE:000001", "index:HKEX:HSI", "index:US:SPX"],
      metals: ["commodity:spot:XAUUSD", "commodity:spot:XAGUSD"],
      crypto: ["crypto:spot:BTCUSD"],
    },
  };
}
function defaultConfig() {
  return {
    market_enabled: false,
    market_nav_enabled: true,
    market_chip_enabled: true,
    market_chip_instrument: "commodity:spot:XAUUSD",
    market_chip_mode: "detail",
    market_chip_template: "",          // M3（LF-101）：模板缺省空=内置文案
    market_chip_portfolio_summary: false,   // M3（LF-104）：盈亏摘要 opt-in 缺省关
    market_color_mode: "cn",
    market_refresh_base_seconds: 30,
    market_providers: defaultProviders(),
    market_provider_consents: {},
    market_routes: {},
    market_watchlist: defaultWatchlist(),
  };
}

/* 区块切片直跑：真 fs / 真 path，推送与回执用捕获桩。 */
function makeEnv({ dir, mainState = true, localPage = true, extra = {} } = {}) {
  const deliveries = [], frames = [];
  const sandbox = {
    JSON, Object, Array, String, Number, Math, Promise, Date,
    fs, path, process,
    randomBytes: (n) => require("node:crypto").randomBytes(n),   // 锁 token（ADR D25）与主进程同款
    setTimeout, clearTimeout, opTimeout: setTimeout,
    scope: openedScope(extra.fs || fs),
    HERE: dir || tmp(),
    LOG: () => { },
    deliverPluginRequest: (_wc, requestId, result) => { deliveries.push({ requestId, result: JSON.parse(JSON.stringify(result)) }); return Promise.resolve(true); },
    pushPluginState: (_wc, payload) => { frames.push(JSON.parse(JSON.stringify(payload))); },   // 插件状态通道（__zusagePluginUpdate），与浮层 01 分片的消费点同一条
    webContents: { getAllWebContents: () => [{ id: 1, isDestroyed: () => false }] },
    isMainWindowState: () => mainState,
    isLocalHostPage: () => localPage,
    ...extra,
  };
  vm.createContext(sandbox);
  vm.runInContext(BLOCK, sandbox);
  const wc = { isDestroyed: () => false, id: 7 };
  const call = (req) => sandbox.handleMarketSettingsRequest(req, wc);
  return { sandbox, deliveries, frames, wc, call };
}
const resultOf = (env) => env.deliveries.length ? env.deliveries[env.deliveries.length - 1].result : undefined;

test("准入镜像一致性：域内 18 条镜像 ↔ 构建产物 PROVIDER_ADMISSION / PROVIDER_DEFAULTS（同源锁定）", () => {
  const engine = require("../plugins/zcode-token-usage-statusbar/market-engine.cjs");
  const sb = { JSON, Object, Array, String, Number, Math, Promise, Date, fs, path, process, setTimeout, clearTimeout, opTimeout: setTimeout };
  vm.createContext(sb);
  vm.runInContext(BLOCK, sb);
  const mirror = sb.MARKET_PROVIDER_ADMISSION_MIRROR;
  const engineById = {};
  for (const rec of engine.PROVIDER_ADMISSION) engineById[rec.id] = rec.admission;
  assert.deepEqual(Object.keys(mirror).sort(), Object.keys(engineById).sort(), "镜像 id 集合 = 引擎登记表 id 集合（18 条）");
  for (const id of Object.keys(engineById)) assert.equal(mirror[id], engineById[id], "镜像准入状态与引擎登记一致: " + id);
  /* 「APPROVED 且需凭据」的源（market-credential-write 门）：与引擎 needsCredential 标记一致 */
  const credIds = Object.keys(sb.MARKET_PROVIDER_NEEDS_CREDENTIAL);
  const engineCred = engine.PROVIDER_ADMISSION.filter((r) => r.needsCredential === true && r.admission === "APPROVED").map((r) => r.id).sort();
  assert.deepEqual(credIds.sort(), engineCred, "需凭据源 = 引擎 APPROVED + needsCredential（tickflow/finnhub/jin10/hithink）");
  /* 默认启用表逐源等于 PROVIDER_DEFAULTS（经归一输出对照，覆盖「免 key APPROVED 开、其余关」口径） */
  const norm = sb.zuMarketNormalizeConfig(null);
  const gotDefaults = {};
  for (const id of Object.keys(mirror)) gotDefaults[id] = norm.market_providers[id].enabled;
  assert.deepEqual(gotDefaults, JSON.parse(JSON.stringify(engine.PROVIDER_DEFAULTS)), "逐源默认启用 = PROVIDER_DEFAULTS");
  /* 路由能力白名单 = 引擎 13 个能力（src/market/core/00-const.cjs 的 MKT_CAPABILITIES_STAGE_A） */
  const capSrc = fs.readFileSync(path.join(__dirname, "..", "src", "market", "core", "00-const.cjs"), "utf8");
  const m = /const MKT_CAPABILITIES_STAGE_A = \[([^\]]+)\];/.exec(capSrc);
  assert.ok(m, "能力清单锚点存在");
  const engineCaps = m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean).sort();
  /* VM 域数组与宿主域原型不同，deepEqual 过不去（tests.md §2）：join 成串再比 */
  assert.equal(sb.MARKET_CAPABILITIES.slice().sort().join(","), engineCaps.join(","), "路由能力白名单与引擎 13 能力一致");
});

test("V3 文件隔离：预置 market-config.json / market-status.json / market-credential-request.json，跑完 get/set/reset/credential-write 后逐字节不变、也未被读取", { timeout: 20000 }, async () => {
  const dir = tmp();
  const v3Cfg = path.join(dir, "market-config.json");
  const v3Status = path.join(dir, "market-status.json");
  const v3Req = path.join(dir, "market-credential-request.json");
  const v3Ack = path.join(dir, "market-credential-ack.json");
  /* V3 配置里 market_enabled:true——若域读了它，回显就不会是默认的 false（读路径隔离的可观察证据） */
  fs.writeFileSync(v3Cfg, JSON.stringify({ version: 1, market_enabled: true, market_providers: { jin10: { enabled: true } } }));
  fs.writeFileSync(v3Status, JSON.stringify({ version: 1, pid: process.pid, module: { enabled: true } }));
  fs.writeFileSync(v3Req, JSON.stringify({ id: "v3-req", action: "set", ts: 1, token: "v3-token-0001" }));
  fs.writeFileSync(v3Ack, JSON.stringify({ id: "v3-ack", ok: true }));
  const before = [v3Cfg, v3Status, v3Req, v3Ack].map((p) => fs.readFileSync(p));
  const env = makeEnv({ dir });
  await env.call({ action: "market-config-get", requestId: "i1" });
  const r1 = resultOf(env);
  assert.equal(r1.ok, true);
  assert.equal(r1.exists, false, "V4 配置不存在：V3 配置在场也不算 exists");
  assert.equal(r1.config.market_enabled, false, "V3 文件没被当配置源读取（回显全默认）");
  assert.equal(r1.status, null, "V3 状态文件没被读（status 三值 null）");
  await env.call({ action: "market-config-set", requestId: "i2", patch: { market_enabled: true } });
  assert.equal(resultOf(env).ok, true);
  await env.call({ action: "market-config-reset", requestId: "i3" });
  assert.equal(resultOf(env).ok, true);
  // credential-write：对 V4 请求文件回 ack（证明读写只落在 V4 名字上）
  const v4Req = path.join(dir, "market-v4-credential-request.json");
  const v4Ack = path.join(dir, "market-v4-credential-ack.json");
  ackNextCredentialRequest(v4Req, v4Ack, (reqBody) => ({ id: reqBody.id, ok: true }));   // 等不到落盘就不回 ack，由下面的超时断言兜底
  await env.call({ action: "market-credential-write", requestId: "i4", credential: { action: "set", providerId: "finnhub", token: "tok-v4-1234567890" } });
  assert.equal(resultOf(env).ok, true, "凭据事务走 V4 请求/回执文件");
  assert.equal(fs.existsSync(v4Ack), false, "V4 回执文件被域消费删除");
  [v3Cfg, v3Status, v3Req, v3Ack].forEach((p, i) => {
    assert.equal(fs.existsSync(p), true, "V3 文件未被删除: " + path.basename(p));
    assert.deepEqual(fs.readFileSync(p), before[i], "V3 文件逐字节不变: " + path.basename(p));
  });
  /* 请求文件留给挂载消费（测试桩只回 ack 不消费它），配置文件在；V3 名字一个都没多（上方逐字节断言） */
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.indexOf("market-v4") === 0).sort(),
    ["market-v4-config.json", "market-v4-credential-request.json"]);
});

test("market-config-get：空目录 → 全默认、exists:false、状态三值全 null；自选缺失 → 精选预设", { timeout: 5000 }, async () => {
  const env = makeEnv({ dir: tmp() });
  await env.call({ action: "market-config-get", requestId: "g1" });
  assert.deepEqual(resultOf(env), {
    ok: true, config: defaultConfig(), exists: false, corrupt: false, status: null, statusAt: null, statusAlive: null, mountError: null,
  });
});

test("market-config-get：ext-status.json 的 marketMountError 随回执透传（v661 三态自诊断）；形状不对按 null", { timeout: 5000 }, async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "ext-status.json"), JSON.stringify({ v: 1, sessionAssets: false, marketMountError: { missing: true, message: "Cannot find module './extension-market.cjs'" }, ts: Date.now() }));
  fs.writeFileSync(statusPath(dir), JSON.stringify({ schema: "raxbox.market.status/4", version: 4, pid: process.pid, module: { enabled: true, state: "active" }, chip: { text: "黄金 1.23", tooltip: "t", mode: "detail", enabled: true, at: 1, takeover: false } }));
  const env = makeEnv({ dir });
  await env.call({ action: "market-config-get", requestId: "gm1" });
  assert.deepEqual(resultOf(env).mountError, { missing: true, message: "Cannot find module './extension-market.cjs'" });
  assert.deepEqual(resultOf(env).status.chip, { text: "黄金 1.23", tooltip: "t", mode: "detail", enabled: true, at: 1, takeover: false }, "status.chip 整包透传（浮层形状门的输入源）");
  // 形状不对（缺 message / 非对象 / 坏 JSON）→ null
  fs.writeFileSync(path.join(dir, "ext-status.json"), JSON.stringify({ v: 1, marketMountError: "boom" }));
  await env.call({ action: "market-config-get", requestId: "gm2" });
  assert.equal(resultOf(env).mountError, null, "非对象形状 → null");
  fs.writeFileSync(path.join(dir, "ext-status.json"), "{broken");
  await env.call({ action: "market-config-get", requestId: "gm3" });
  assert.equal(resultOf(env).mountError, null, "坏 JSON → null");
});

test("market-config-get：文件值叠在默认值上；未知键不回显；单键非法回该键默认（chip 档 legacy 降级 / 路由能力白名单 / providers 未知源忽略）", { timeout: 5000 }, async () => {
  const dir = tmp();
  fs.writeFileSync(cfgPath(dir), JSON.stringify({
    schema: SCHEMA,
    version: 4,
    market_enabled: true,
    future_key: 123,                                   // 读取方不认识的键：不回显、也不删
    market_chip_mode: "events",                        // V3 档位：降级 fixed（契约 §8.1）
    market_routes: { "quote.latest": ["sina"], "bogus.cap": ["sina"], "quote.batch": "x" },   // 能力白名单外的键与非法值丢弃
    market_providers: { tencent: { enabled: true }, ghost: { enabled: true } },   // 未登记源不回显
  }));
  fs.writeFileSync(statusPath(dir), JSON.stringify({ schema: "raxbox.market.status/4", version: 4, pid: process.pid, module: { enabled: true, state: "active" } }));
  const env = makeEnv({ dir });
  await env.call({ action: "market-config-get", requestId: "g2" });
  const r = resultOf(env);
  assert.equal(r.ok, true);
  assert.equal(r.exists, true);
  assert.equal(r.corrupt, false);
  assert.equal(r.config.market_enabled, true);
  assert.equal(r.config.market_chip_mode, "fixed", "V3 芯片档 events 降级为 fixed");
  assert.deepEqual(r.config.market_routes, { "quote.latest": ["sina"] }, "路由能力白名单外的键与非法值不回显");
  assert.deepEqual(r.config.market_providers, Object.assign(defaultProviders(), { tencent: { enabled: true } }), "未登记源不回显，其余按默认");
  assert.equal("future_key" in r.config, false, "未知键不回显");
  assert.equal(r.status.version, 4);
  assert.equal(typeof r.statusAt, "number");
  assert.equal(r.statusAlive, true, "活 pid");
  // 不删的另一面：紧接着 set 一个无关键，future_key 仍在文件里
  await env.call({ action: "market-config-set", requestId: "g3", patch: { market_color_mode: "intl" } });
  const onDisk = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8"));
  assert.equal(onDisk.future_key, 123, "写入方保留文件里的未知键");
  assert.equal(onDisk.market_color_mode, "intl");
  assert.deepEqual(onDisk.market_providers.tencent, { enabled: true });
  assert.equal(onDisk.market_providers.ghost.enabled, true, "未登记源原样保留");
  assert.equal(onDisk.schema, SCHEMA, "写入方落 schema");
  assert.equal(onDisk.version, 4);
});

test("market-config-set：正常路径真写真读；第二次 set 合并不冲掉第一次", { timeout: 5000 }, async () => {
  const env = makeEnv({ dir: tmp() });
  await env.call({ action: "market-config-set", requestId: "s1", patch: { market_enabled: true, market_refresh_base_seconds: 45 } });
  const r1 = resultOf(env);
  assert.deepEqual(r1, { ok: true, config: Object.assign(defaultConfig(), { market_enabled: true, market_refresh_base_seconds: 45 }) });
  const onDisk = JSON.parse(fs.readFileSync(cfgPath(env.sandbox.HERE), "utf8"));
  assert.equal(onDisk.version, 4);
  assert.equal(onDisk.schema, SCHEMA);
  await env.call({ action: "market-config-set", requestId: "s2", patch: { market_color_mode: "intl" } });
  assert.equal(resultOf(env).config.market_enabled, true, "第一次写入保留");
  assert.equal(resultOf(env).config.market_color_mode, "intl");
});

test("market-config-set：原子写的 rename 失败 → 回结构化错误、文件不变、不留临时文件与锁文件（对照组：rename 恢复后同一动作成功）", { timeout: 5000 }, async () => {
  const dir = tmp();
  const before = JSON.stringify({ schema: SCHEMA, version: 4, market_color_mode: "cn" });
  fs.writeFileSync(cfgPath(dir), before);
  // 继承真 fs，只让 rename 失败：杀软 / 索引器瞬时占用目标、Windows 只读属性都走到这一步（锁已取到、临时文件已写出）
  const fakeFs = Object.create(fs);
  let renames = 0;
  fakeFs.renameSync = () => { renames += 1; const e = new Error("EPERM: operation not permitted, rename"); e.code = "EPERM"; throw e; };
  const env = makeEnv({ dir, extra: { fs: fakeFs } });
  await env.call({ action: "market-config-set", requestId: "w1", patch: { market_color_mode: "intl" } });
  const r = resultOf(env);
  assert.equal(renames, 1, "走到了 rename");
  assert.equal(r.ok, false, "写失败回结构化错误");
  assert.equal(typeof r.error, "string");
  assert.equal(fs.readFileSync(cfgPath(dir), "utf8"), before, "失败的写入没有落盘");
  assert.deepEqual(fs.readdirSync(dir), ["market-v4-config.json"], "失败的写入不留临时文件与锁文件");
  // 对照组：rename 恢复后同一动作成功，目录里仍只有配置文件
  fakeFs.renameSync = fs.renameSync;
  await env.call({ action: "market-config-set", requestId: "w2", patch: { market_color_mode: "intl" } });
  assert.equal(resultOf(env).ok, true);
  assert.equal(JSON.parse(fs.readFileSync(cfgPath(dir), "utf8")).market_color_mode, "intl");
  assert.deepEqual(fs.readdirSync(dir), ["market-v4-config.json"]);
});

test("market-config-set：原子写的临时文件写失败（ENOSPC，半片已落盘）→ 回结构化错误、文件不变、半片被清掉、不留锁文件（对照组：写入恢复后同一动作成功）", { timeout: 5000 }, async () => {
  const dir = tmp();
  const before = JSON.stringify({ schema: SCHEMA, version: 4, market_color_mode: "cn" });
  fs.writeFileSync(cfgPath(dir), before);
  // 继承真 fs，只让临时文件的写入在半片落盘后失败：磁盘满时 writeFileSync 抛 ENOSPC，rename 根本走不到
  const fakeFs = Object.create(fs);
  let partialWrites = 0;
  fakeFs.writeFileSync = (p, data, enc) => {
    if (typeof p === "string" && /[\\/]\.market-v4-config\.tmp\./.test(p)) {
      partialWrites += 1;
      fs.writeFileSync(p, String(data).slice(0, 7), enc);
      const e = new Error("ENOSPC: no space left on device, write"); e.code = "ENOSPC"; throw e;
    }
    return fs.writeFileSync(p, data, enc);
  };
  const env = makeEnv({ dir, extra: { fs: fakeFs } });
  await env.call({ action: "market-config-set", requestId: "w3", patch: { market_color_mode: "intl" } });
  const r = resultOf(env);
  assert.equal(partialWrites, 1, "走到了临时文件写入");
  assert.equal(r.ok, false, "写失败回结构化错误");
  assert.equal(typeof r.error, "string");
  assert.equal(fs.readFileSync(cfgPath(dir), "utf8"), before, "失败的写入没有落盘");
  assert.deepEqual(fs.readdirSync(dir), ["market-v4-config.json"], "半片临时文件被清掉，锁照放");
  // 对照组：写入恢复后同一动作成功，目录里仍只有配置文件
  fakeFs.writeFileSync = fs.writeFileSync;
  await env.call({ action: "market-config-set", requestId: "w4", patch: { market_color_mode: "intl" } });
  assert.equal(resultOf(env).ok, true);
  assert.equal(JSON.parse(fs.readFileSync(cfgPath(dir), "utf8")).market_color_mode, "intl");
  assert.deepEqual(fs.readdirSync(dir), ["market-v4-config.json"]);
});

test("market-config-set：未知键列入 invalidKeys 整体拒绝、文件不变（对照组：合法补丁同路径会写）", { timeout: 5000 }, async () => {
  const dir = tmp();
  const before = JSON.stringify({ schema: SCHEMA, version: 4, market_enabled: false });
  fs.writeFileSync(cfgPath(dir), before);
  const env = makeEnv({ dir });
  await env.call({ action: "market-config-set", requestId: "u1", patch: { market_enabled: true, bogus_key: 1 } });
  const r = resultOf(env);
  assert.equal(r.ok, false);
  assert.equal(r.status, "invalid-input");
  assert.deepEqual(r.invalidKeys, ["bogus_key"]);
  assert.equal(fs.readFileSync(cfgPath(dir), "utf8"), before, "整体拒绝：文件不变");
  assert.equal(JSON.parse(before).market_enabled, false);
  // 对照组：同路径合法补丁正常写入
  await env.call({ action: "market-config-set", requestId: "u2", patch: { market_enabled: true } });
  assert.equal(resultOf(env).ok, true);
  assert.equal(JSON.parse(fs.readFileSync(cfgPath(dir), "utf8")).market_enabled, true);
});

test("market-config-set：白名单外的既有键（预警规则/书签/自定义资产/同意记录）出现即整体 invalid-input（契约 §8.1 收口）", { timeout: 5000 }, async () => {
  const dir = tmp();
  const before = JSON.stringify({ schema: SCHEMA, version: 4 });
  fs.writeFileSync(cfgPath(dir), before);
  for (const key of ["market_alerts", "market_bookmarks", "market_instruments_custom", "market_provider_consents"]) {
    const env = makeEnv({ dir });
    const patch = { market_enabled: true };
    patch[key] = key === "market_alerts" ? { enabled: true } : key === "market_bookmarks" ? { news: [] } : key === "market_instruments_custom" ? [] : {};
    await env.call({ action: "market-config-set", requestId: "f-" + key, patch });
    const r = resultOf(env);
    assert.equal(r.ok, false, key + " 应被整体拒绝");
    assert.equal(r.status, "invalid-input", key);
    assert.deepEqual(r.invalidKeys, [key], key + " 指名");
    assert.equal(fs.readFileSync(cfgPath(dir), "utf8"), before, key + "：文件不变（面板不能直写预警/书签/自定义资产/同意记录）");
  }
});

test("market-config-set：类型 / 枚举 / 范围 / ID 形状 / 路由能力白名单错误 → invalid-input 指名键、文件不变（对照组：合法值放行）", { timeout: 5000 }, async () => {
  const dir = tmp();
  const before = JSON.stringify({ schema: SCHEMA, version: 4 });
  fs.writeFileSync(cfgPath(dir), before);
  for (const [patch, key] of [
    [{ market_enabled: "yes" }, "market_enabled"],
    [{ market_nav_enabled: 1 }, "market_nav_enabled"],
    [{ market_chip_mode: "events" }, "market_chip_mode"],
    [{ market_color_mode: "us" }, "market_color_mode"],
    [{ market_refresh_base_seconds: 10 }, "market_refresh_base_seconds"],
    [{ market_refresh_base_seconds: "45" }, "market_refresh_base_seconds"],
    [{ market_refresh_base_seconds: Number.NaN }, "market_refresh_base_seconds"],
    [{ market_chip_instrument: 7 }, "market_chip_instrument"],
    [{ market_chip_instrument: "bad id!" }, "market_chip_instrument"],
    [{ market_providers: { renmin: { enabled: true } } }, "market_providers"],
    [{ market_providers: { sina: { enabled: "yes" } } }, "market_providers"],
    [{ market_providers: "sina" }, "market_providers"],
    [{ market_routes: ["sina"] }, "market_routes"],
    [{ market_routes: { bogus: ["sina"] } }, "market_routes"],
    [{ market_routes: { "quote.latest": ["a", "b", "c", "d", "e", "f", "g", "h", "i"] } }, "market_routes"],
    [{ market_routes: { "quote.latest": ["sina", 7] } }, "market_routes"],
    [{ market_watchlist: null }, "market_watchlist"],
  ]) {
    const env = makeEnv({ dir });
    await env.call({ action: "market-config-set", requestId: "e-" + key, patch });
    const r = resultOf(env);
    assert.equal(r.ok, false, key);
    assert.equal(r.status, "invalid-input", key);
    assert.ok((r.keys || []).includes(key), key + " 应被指名: " + JSON.stringify(r));
    assert.equal(fs.readFileSync(cfgPath(dir), "utf8"), before, key + "：文件不变");
  }
  // version/schema 顶层键归写入方管，不可经 patch 写；undefined 值的未知键同样是未知键
  for (const [patch, invalidKeys] of [
    [{ version: 5 }, ["version"]],
    [{ schema: "raxbox.market.config/9" }, ["schema"]],
    [{ bogus_absent: undefined }, ["bogus_absent"]],
  ]) {
    const env = makeEnv({ dir });
    await env.call({ action: "market-config-set", requestId: "v-" + invalidKeys[0], patch });
    const r = resultOf(env);
    assert.equal(r.ok, false, invalidKeys[0]);
    assert.deepEqual(r.invalidKeys, invalidKeys);
    assert.equal(fs.readFileSync(cfgPath(dir), "utf8"), before, invalidKeys[0] + "：文件不变");
  }
  // 对照组：同一路径合法补丁放行（含 ID 形状合法值与路由合法能力）
  const env = makeEnv({ dir });
  await env.call({ action: "market-config-set", requestId: "ok1", patch: { market_chip_mode: "compact", market_refresh_base_seconds: 120, market_providers: { coingecko: { enabled: true } } } });
  assert.equal(resultOf(env).ok, true);
  assert.equal(resultOf(env).config.market_chip_mode, "compact");
  await env.call({ action: "market-config-set", requestId: "ok1b", patch: { market_chip_mode: "detail" } });
  assert.equal(resultOf(env).config.market_chip_mode, "detail");
  await env.call({ action: "market-config-set", requestId: "ok1c", patch: { market_chip_instrument: "crypto:spot:BTCUSD", market_routes: { "quote.batch": ["sina", "tencent"] } } });
  assert.equal(resultOf(env).ok, true);
  assert.equal(resultOf(env).config.market_chip_instrument, "crypto:spot:BTCUSD");
  assert.deepEqual(resultOf(env).config.market_routes, { "quote.batch": ["sina", "tencent"] });
});

test("芯片档位枚举：rotate 是合法档——原样落盘、读回不变（⚙ 设置页经主进程写入，挂载读文件进轮播档）；主进程域 ↔ 挂载两个归一器逐档同口径，events 两边都降级 fixed", { timeout: 5000 }, async () => {
  const dir = tmp();
  const env = makeEnv({ dir });
  await env.call({ action: "market-config-set", requestId: "rot1", patch: { market_chip_mode: "rotate" } });
  assert.equal(resultOf(env).ok, true);
  assert.equal(resultOf(env).config.market_chip_mode, "rotate", "回执原样");
  assert.equal(JSON.parse(fs.readFileSync(cfgPath(dir), "utf8")).market_chip_mode, "rotate", "落盘原样（降级会让 ⚙ 里的选择静默失效）");
  const env2 = makeEnv({ dir });
  await env2.call({ action: "market-config-get", requestId: "rot2" });
  assert.equal(resultOf(env2).config.market_chip_mode, "rotate", "读回不变");
  // 同源锁定：两个归一器对每个候选值的结论逐个相等（变异体实测：枚举表里删掉 rotate 此前无用例会红）
  const sb = { JSON, Object, Array, String, Number, Math, Promise, Date, fs, path, process, setTimeout, clearTimeout, opTimeout: setTimeout };
  vm.createContext(sb);
  vm.runInContext(BLOCK, sb);
  const mount = require("../plugins/zcode-token-usage-statusbar/extension-market.cjs");
  for (const mode of ["fixed", "compact", "detail", "rotate", "hidden", "events", "bogus", "", undefined, 7]) {
    const viaDomain = sb.zuMarketNormalizeConfig({ version: 4, market_chip_mode: mode }).market_chip_mode;
    const viaMount = mount.normalizeMarketConfig({ market_chip_mode: mode }).cfg.market_chip_mode;
    assert.equal(viaDomain, viaMount, "档位 " + String(mode) + "：主进程域与挂载归一不同口径");
  }
  assert.equal(sb.zuMarketNormalizeConfig({ version: 4, market_chip_mode: "events" }).market_chip_mode, "fixed", "events 仍降级");
});

test("market-config-set：market_providers 只带一个源按源合并，不冲掉别处刚改的源（对照组：点名 false 会翻；需凭据源与 BLOCKED 源默认关）", { timeout: 5000 }, async () => {
  const dir = tmp();
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_providers: { sina: { enabled: false }, tencent: { enabled: true } } }));
  const env = makeEnv({ dir });
  await env.call({ action: "market-config-set", requestId: "p1", patch: { market_providers: { sina: { enabled: true } } } });
  const prov = resultOf(env).config.market_providers;
  assert.equal(prov.sina.enabled, true, "补丁源生效");
  assert.equal(prov.tencent.enabled, true, "逐源合并：tencent 保持");
  assert.equal(prov.eastmoney.enabled, true, "文件没写显式值的免 key APPROVED 源 → 默认开");
  assert.equal(prov.coingecko.enabled, true, "V4 新增免 key 源默认开");
  assert.equal(prov["builtin-calendar"].enabled, true);
  assert.equal(prov.tickflow.enabled, false, "需凭据源默认关");
  assert.equal(prov.finnhub.enabled, false);
  assert.equal(prov.jin10.enabled, false, "需凭据源 jin10 默认关（2026-12-12 解禁进需凭据组）");
  assert.equal(prov.bls, undefined, "已退役源（bls）不在 providers 配置里");
  // 对照组：同一路径点名 tencent:false → 只有它翻
  await env.call({ action: "market-config-set", requestId: "p2", patch: { market_providers: { tencent: { enabled: false } } } });
  const cfg = resultOf(env).config.market_providers;
  assert.equal(cfg.tencent.enabled, false);
  assert.equal(cfg.sina.enabled, true, "sina 不受影响");
});

test("market-config-set / reset：锁被占 → busy、文件不变（对照组：锁删掉后同补丁成功；reset 落 schema+version 最小文件）", { timeout: 20000 }, async () => {
  const dir = tmp();
  const before = JSON.stringify({ schema: SCHEMA, version: 4 });
  fs.writeFileSync(cfgPath(dir), before);
  fs.writeFileSync(path.join(dir, "market-v4-config.json.lock"), "999999");
  const env = makeEnv({ dir });
  await env.call({ action: "market-config-set", requestId: "b1", patch: { market_enabled: true } });
  assert.deepEqual(resultOf(env), { ok: false, error: { code: "busy" } });
  await env.call({ action: "market-config-reset", requestId: "b2" });
  assert.deepEqual(resultOf(env), { ok: false, error: { code: "busy" } });
  assert.equal(fs.readFileSync(cfgPath(dir), "utf8"), before, "busy 期间文件不变");
  // 对照组：锁删掉后同一路径两个动作都成功
  fs.unlinkSync(path.join(dir, "market-v4-config.json.lock"));
  await env.call({ action: "market-config-set", requestId: "b3", patch: { market_enabled: true } });
  assert.equal(resultOf(env).ok, true);
  await env.call({ action: "market-config-reset", requestId: "b4" });
  assert.equal(resultOf(env).ok, true);
  assert.equal(fs.readFileSync(cfgPath(dir), "utf8"), '{"schema":"' + SCHEMA + '","version":4}');
});

test("损坏文件：get 回 corrupt:true；set/reset 先改名 market-v4-config.json.corrupt-<ts> 再重建（对照组：好文件不改名）", { timeout: 5000 }, async () => {
  const dir = tmp();
  fs.writeFileSync(cfgPath(dir), "{{{not json");
  const env = makeEnv({ dir });
  await env.call({ action: "market-config-get", requestId: "c1" });
  assert.equal(resultOf(env).corrupt, true);
  assert.equal(resultOf(env).exists, true);
  assert.deepEqual(resultOf(env).config, defaultConfig());
  await env.call({ action: "market-config-set", requestId: "c2", patch: { market_enabled: true } });
  const renamed = fs.readdirSync(dir).filter((n) => /^market-v4-config\.json\.corrupt-\d+$/.test(n));
  assert.equal(renamed.length, 1, "坏文件改名留证");
  assert.equal(fs.readFileSync(path.join(dir, renamed[0]), "utf8"), "{{{not json");
  assert.equal(JSON.parse(fs.readFileSync(cfgPath(dir), "utf8")).market_enabled, true, "从默认+补丁重建");
  await env.call({ action: "market-config-get", requestId: "c3" });
  assert.equal(resultOf(env).corrupt, false, "重建后不再 corrupt");
  // reset 对坏文件同样先改名再写 {schema,version:4}
  fs.writeFileSync(cfgPath(dir), "oops");
  await env.call({ action: "market-config-reset", requestId: "c4" });
  assert.equal(fs.readdirSync(dir).filter((n) => /^market-v4-config\.json\.corrupt-\d+$/.test(n)).length, 2);
  assert.equal(fs.readFileSync(cfgPath(dir), "utf8"), '{"schema":"' + SCHEMA + '","version":4}');
  // 对照组：好文件 set 不产生新的 corrupt 改名
  const n = fs.readdirSync(dir).filter((x) => x.includes("corrupt")).length;
  await env.call({ action: "market-config-set", requestId: "c5", patch: { market_color_mode: "intl" } });
  assert.equal(fs.readdirSync(dir).filter((x) => x.includes("corrupt")).length, n);
  assert.equal(resultOf(env).ok, true);
});

test("market-config-reset：只写配置文件本身——目录里其它文件与目录外的凭据文件一律不动", { timeout: 5000 }, async () => {
  const dir = tmp();
  const credsDir = tmp();   // 凭据在扩展数据目录 <dataPath>/market-v4/，不在运行目录
  fs.writeFileSync(path.join(credsDir, "credentials.json"), '{"version":4,"providers":{"finnhub":"s3cret"}}');
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_enabled: true, market_color_mode: "intl" }));
  fs.writeFileSync(path.join(dir, "ext-open-request.json"), '{"id":"keep"}');
  const env = makeEnv({ dir });
  await env.call({ action: "market-config-reset", requestId: "r1" });
  assert.deepEqual(resultOf(env), { ok: true, config: defaultConfig() });
  assert.equal(fs.readFileSync(cfgPath(dir), "utf8"), '{"schema":"' + SCHEMA + '","version":4}');
  assert.deepEqual(fs.readdirSync(dir).sort(), ["ext-open-request.json", "market-v4-config.json"], "同目录只动了配置文件");
  assert.equal(fs.readFileSync(path.join(credsDir, "credentials.json"), "utf8"), '{"version":4,"providers":{"finnhub":"s3cret"}}', "凭据文件不动");
});

test("market-config-set 的 consent 记录：源 false→true 同一次写事务内写 {admission,at}（取 16 条登记镜像）；关到 false 保留；白名单键直写被拒", { timeout: 5000 }, async () => {
  const dir = tmp();
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_providers: { sina: { enabled: false }, tencent: { enabled: true } } }));
  const env = makeEnv({ dir });
  await env.call({ action: "market-config-set", requestId: "cs1", patch: { market_providers: { sina: { enabled: true } } } });
  const r = resultOf(env);
  assert.equal(r.ok, true);
  const onDisk = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8"));
  assert.deepEqual(onDisk.market_provider_consents.sina, { admission: "APPROVED", at: onDisk.market_provider_consents.sina.at },
    "启用即写同意记录（同一次写事务）");
  assert.equal(typeof onDisk.market_provider_consents.sina.at, "number");
  assert.equal(onDisk.market_provider_consents.tencent, undefined, "先前已启用的源不再重复写");
  // 关到 false：记录保留（历史）；重新开启覆盖刷新
  await env.call({ action: "market-config-set", requestId: "cs2", patch: { market_providers: { sina: { enabled: false } } } });
  let after = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8"));
  assert.equal(after.market_provider_consents.sina.admission, "APPROVED", "关到 false 记录不删");
  await env.call({ action: "market-config-set", requestId: "cs3", patch: { market_providers: { sina: { enabled: true } } } });
  after = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8"));
  assert.equal(after.market_provider_consents.sina.admission, "APPROVED");
  // 已启用再次 patch enabled:true → 记录不重写（只在 false→true 时写；与挂载侧同一规则）
  await env.call({ action: "market-config-set", requestId: "cs3b", patch: { market_providers: { sina: { enabled: true } } } });
  const again = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8"));
  assert.equal(again.market_provider_consents.sina.at, after.market_provider_consents.sina.at, "已启用源不重复写记录");
  // 需凭据源 finnhub（默认关）：false→true（默认视为已启用即首次显式启用）写同意记录——
  // 拦住它的不再是同意门而是登记门的 needsCredential（无 Token 不登记）
  await env.call({ action: "market-config-set", requestId: "cs4", patch: { market_providers: { finnhub: { enabled: true } } } });
  after = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8"));
  assert.deepEqual(after.market_provider_consents.finnhub, { admission: "APPROVED", at: after.market_provider_consents.finnhub.at },
    "记录如实写当前登记镜像（finnhub APPROVED）");
  // 回显归一带 consents（与挂载同口径）
  await env.call({ action: "market-config-get", requestId: "cs5" });
  assert.equal(resultOf(env).config.market_provider_consents.sina.admission, "APPROVED");
  // patch 里直写 market_provider_consents → 未知键整体拒绝（写入方维护的元数据，页面不能伪造确认）
  const before = fs.readFileSync(cfgPath(dir), "utf8");
  await env.call({ action: "market-config-set", requestId: "cs6", patch: { market_provider_consents: { sina: { admission: "BLOCKED", at: 1 } } } });
  const rej = resultOf(env);
  assert.equal(rej.ok, false);
  assert.deepEqual(rej.invalidKeys, ["market_provider_consents"]);
  assert.equal(fs.readFileSync(cfgPath(dir), "utf8"), before, "整体拒绝：文件不变");
  // 非法记录（值形状坏）在归一时丢弃、不回显
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_provider_consents: { sina: { admission: 7 }, tencent: "x", eastmoney: { admission: "APPROVED", at: 5 } } }));
  await env.call({ action: "market-config-get", requestId: "cs7" });
  assert.deepEqual(resultOf(env).config.market_provider_consents, { eastmoney: { admission: "APPROVED", at: 5 } }, "非法键忽略，合法键保留");
});

test("market_watchlist（V4 浅投影）：patch 整键替换走结构归一、丢弃客户端 revision、落盘 current+1；groups 数组/悬空丢弃/上限；revision 不当未知键拒绝", { timeout: 5000 }, async () => {
  const dir = tmp();
  // 文件预置 revision 5 的自选（面板 JSON 文本框路径，整键替换、无 CAS——revision 由写入方维护）
  fs.writeFileSync(cfgPath(dir), JSON.stringify({
    schema: SCHEMA, version: 4,
    market_watchlist: { version: 4, items: ["commodity:spot:XAUUSD"], highFreq: [], groups: [], memberships: {}, revision: 5 },
  }));
  const env = makeEnv({ dir });
  // 伪造 revision=9999 → 丢弃；结构归一：非字符串/形状不符条目剔除、highFreq ⊂ items、
  // groups 数组条目（保留字/重名/空名丢弃）、悬空 memberships 丢弃；落盘 5→6
  await env.call({ action: "market-config-set", requestId: "rv1", patch: { market_watchlist: {
    version: 4,
    items: ["commodity:spot:XAUUSD", "fx:USD:JPY", 42, "bad id!"],
    highFreq: ["commodity:spot:XAUUSD", "fx:USD:JPY", "ghost:not-in-items"],
    groups: [{ id: "metals", name: " 贵金属 ", builtin: true }, { id: "all", name: "系统组" }, { id: "constructor", name: "原型" }, { id: "metals", name: "重名" }, { id: "ok2", name: "" }, { id: "ok3", name: "x".repeat(33) }],
    memberships: { metals: ["commodity:spot:XAUUSD", "fx:NOPE:NOPE"], ghost: ["fx:USD:JPY"] },
    revision: 9999,
  } } });
  const r = resultOf(env);
  assert.equal(r.ok, true, "revision 键不被当未知键整体拒绝");
  assert.equal(r.config.market_watchlist.revision, 6, "回显写入方维护的 current+1");
  const onDisk = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8")).market_watchlist;
  assert.deepEqual(onDisk, {
    version: 4,
    items: ["commodity:spot:XAUUSD", "fx:USD:JPY"],
    highFreq: ["commodity:spot:XAUUSD", "fx:USD:JPY"],
    groups: [{ id: "metals", name: "贵金属", builtin: true }],
    memberships: { metals: ["commodity:spot:XAUUSD"] },
    revision: 6,
  }, "结构归一 + 伪造 revision 丢弃 + current+1 落盘（组名去空白、保留字/重名/空名/超长丢弃、悬空 memberships 丢弃）");
  // 不带 revision 的整键替换同样 current+1（只增不清，不清零也不透传缺失）
  await env.call({ action: "market-config-set", requestId: "rv2", patch: { market_watchlist: { version: 4, items: [], highFreq: [], groups: [], memberships: {} } } });
  const after = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8")).market_watchlist;
  assert.deepEqual(after, { version: 4, items: [], highFreq: [], groups: [], memberships: {}, revision: 7 }, "无 revision 的整键替换 → 6→7");
  assert.equal(resultOf(env).config.market_watchlist.revision, 7);
  // 结构非法（items 不是数组）按空自选落盘，revision 同样 current+1（不静默换成预设）
  await env.call({ action: "market-config-set", requestId: "rv2b", patch: { market_watchlist: { version: 4, items: "sina", highFreq: null, groups: 3 } } });
  assert.deepEqual(JSON.parse(fs.readFileSync(cfgPath(dir), "utf8")).market_watchlist,
    { version: 4, items: [], highFreq: [], groups: [], memberships: {}, revision: 8 }, "非法结构回空自选 + current+1");
  // 文件里 revision 非法：读归一容忍 → 0；整键替换从 0 起算 +1
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_watchlist: { version: 4, items: [], highFreq: [], groups: [], memberships: {}, revision: "x" } }));
  await env.call({ action: "market-config-get", requestId: "rv3" });
  assert.equal(resultOf(env).config.market_watchlist.revision, 0, "非法 revision → 0");
  await env.call({ action: "market-config-set", requestId: "rv3b", patch: { market_watchlist: { version: 4, items: [], highFreq: [], groups: [], memberships: {} } } });
  assert.equal(JSON.parse(fs.readFileSync(cfgPath(dir), "utf8")).market_watchlist.revision, 1, "非法现值按 0 起算 → 1");
  // 空目录：默认自选=精选预设带 revision 0（get 不写盘）
  const dir2 = tmp();
  const env2 = makeEnv({ dir: dir2 });
  await env2.call({ action: "market-config-get", requestId: "rv4" });
  assert.deepEqual(resultOf(env2).config.market_watchlist, defaultWatchlist());
  // 空目录首次整键替换：从缺省 0 起算 → 1
  await env2.call({ action: "market-config-set", requestId: "rv5", patch: { market_watchlist: { version: 4, items: ["commodity:spot:XAUUSD"], highFreq: [], groups: [], memberships: {} } } });
  assert.equal(JSON.parse(fs.readFileSync(cfgPath(dir2), "utf8")).market_watchlist.revision, 1, "首写 0→1");
});

test("market_watchlist：键存在但结构非法 → 空自选（绝不静默换成预设覆盖用户数据）；其余键不受影响（契约 §8.1）", { timeout: 5000 }, async () => {
  const dir = tmp();
  for (const bad of ["junk", 7, ["commodity:spot:XAUUSD"]]) {
    fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_enabled: true, market_watchlist: bad }));
    const env = makeEnv({ dir });
    await env.call({ action: "market-config-get", requestId: "wl-bad" });
    const r = resultOf(env);
    assert.deepEqual(r.config.market_watchlist, { version: 4, revision: 0, items: [], highFreq: [], groups: [], memberships: {} },
      "结构非法 → 空自选（" + JSON.stringify(bad) + "）");
    assert.equal(r.config.market_enabled, true, "单键非法只影响该键");
    assert.notDeepEqual(r.config.market_watchlist, defaultWatchlist(), "不是预设");
  }
  // 键缺失（首次启动）→ 精选预设（对照面）
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_enabled: true }));
  const env2 = makeEnv({ dir });
  await env2.call({ action: "market-config-get", requestId: "wl-missing" });
  assert.deepEqual(resultOf(env2).config.market_watchlist, defaultWatchlist(), "键缺失 → 精选预设");
});

test("statusAlive 三态：活 pid / 死 pid / 无状态文件；statusAt 缺失为 null", { timeout: 10000 }, async () => {
  const dead = await new Promise((resolve, reject) => {
    const child = cp.spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
    child.on("close", () => resolve(child.pid));
    child.on("error", reject);
  });
  const write = (dir, pid) => fs.writeFileSync(statusPath(dir), JSON.stringify({ schema: "raxbox.market.status/4", version: 4, pid }));
  const dirLive = tmp(); write(dirLive, process.pid);
  const envLive = makeEnv({ dir: dirLive });
  await envLive.call({ action: "market-config-get", requestId: "a1" });
  assert.equal(resultOf(envLive).statusAlive, true);
  assert.equal(typeof resultOf(envLive).statusAt, "number");
  const dirDead = tmp(); write(dirDead, dead);
  const envDead = makeEnv({ dir: dirDead });
  await envDead.call({ action: "market-config-get", requestId: "a2" });
  assert.equal(resultOf(envDead).statusAlive, false);
  const dirNone = tmp();
  const envNone = makeEnv({ dir: dirNone });
  await envNone.call({ action: "market-config-get", requestId: "a3" });
  assert.equal(resultOf(envNone).statusAlive, null);
  assert.equal(resultOf(envNone).status, null);
  assert.equal(resultOf(envNone).statusAt, null);
});

test("目录监听：config / status 任一变化推一帧 marketSettings；无关文件（含 V3 名字）不推；去抖窗口内合并；stop 后不再推", { timeout: 15000 }, async () => {
  const dir = tmp();
  const env = makeEnv({ dir });
  env.sandbox.zuMarketWatchStart();
  try {
    await sleep(100);   // 让 fs.watch 的 FSEvents 流先就位（刚建的目录首事件偶发迟到）
    fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_enabled: true }));
    await until(() => env.frames.length >= 1, 8000);
    assert.equal(env.frames[0].marketSettings.config.market_enabled, true);
    assert.equal(typeof env.frames[0].marketSettings.at, "number");
    assert.equal(env.frames[0].marketSettings.status, null);
    const n1 = env.frames.length;
    assert.equal(await pollFlip(() => env.frames.length !== n1, 400), false, "稳定后不多推");   // 跨过整个去抖窗口
    fs.writeFileSync(statusPath(dir), JSON.stringify({ schema: "raxbox.market.status/4", version: 4, pid: process.pid }));
    await until(() => env.frames.length >= n1 + 1);
    assert.deepEqual(env.frames[env.frames.length - 1].marketSettings.status.pid, process.pid);
    // 对照组：同目录无关文件变化不推；V3 名字（market-config.json / market-status.json）同样不推（契约 B 互不相干）
    const n2 = env.frames.length;
    fs.writeFileSync(path.join(dir, "other.txt"), "x");
    fs.writeFileSync(path.join(dir, "market-config.json"), '{"version":1,"market_enabled":true}');
    fs.writeFileSync(path.join(dir, "market-status.json"), '{"version":1,"pid":1}');
    assert.equal(await pollFlip(() => env.frames.length !== n2, 450), false, "无关文件与 V3 名字不推");
    // 去抖：窗口内连续两次写合并成一帧
    fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_enabled: false }));
    await sleep(40);
    fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_enabled: true, market_color_mode: "intl" }));
    await until(() => env.frames.length >= n2 + 1);
    assert.equal(await pollFlip(() => env.frames.length !== n2 + 1, 400), false, "去抖合并：只推一帧");
    assert.equal(env.frames[env.frames.length - 1].marketSettings.config.market_color_mode, "intl", "推的是合并后的新值");
  } finally {
    env.sandbox.zuMarketWatchStop();
  }
  const n = env.frames.length;
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 4, market_nav_enabled: false }));
  assert.equal(await pollFlip(() => env.frames.length !== n, 450), false, "stop 后不再推、测试不留句柄");
});

test("信任门：非主窗或非本地页的动作静默丢弃（对照组：可信窗口正常回执）", { timeout: 5000 }, async () => {
  const dir = tmp();
  const denied = makeEnv({ dir, mainState: false });
  await denied.call({ action: "market-config-get", requestId: "t1" });
  assert.deepEqual(denied.deliveries, [], "非主窗不回执不执行");
  const denied2 = makeEnv({ dir, localPage: false });
  await denied2.call({ action: "market-config-set", requestId: "t2", patch: { market_enabled: true } });
  assert.deepEqual(denied2.deliveries, [], "非本地页不回执不执行");
  assert.equal(fs.existsSync(cfgPath(dir)), false, "被拒动作不落盘");
  const allowed = makeEnv({ dir });
  await allowed.call({ action: "market-config-get", requestId: "t3" });
  assert.equal(resultOf(allowed).ok, true, "对照组：可信窗口正常回执");
});

/* pollPluginRequests 分发分支（行为桩，同 tests/inject-subagent-turn-text.test.cjs 夹具）：
   market-* 前缀进 handleMarketSettingsRequest；白名单外动作落 v180 兜底回执——那正是旧主进程
   对 market-config-* 的回执形状（主进程不认识这些动作时 {ok:false,error:"unknown action: …"}）。 */
test("分发：market-* 动作进 handleMarketSettingsRequest；白名单外动作走未知动作兜底", { timeout: 10000 }, async () => {
  const HOST_URL = pathToFileURL(path.join(path.sep, "client", "resources", "app", "out", "main", "index.js")).href;
  const dispatch = (request) => {
    const wc = { isDestroyed: () => false, getURL: () => HOST_URL, executeJavaScript: async () => [request] };
    const calls = [], fallbacks = [];
    vm.runInNewContext(getInjectSlice("pollPluginRequests") + "\npollPluginRequests();", {
      path, fileURLToPath,
      process: { platform: process.platform, resourcesPath: path.join(path.sep, "client", "resources") },
      webContents: { getAllWebContents: () => [wc] },
      isMainWindowState: () => true, isLocalHostPage: () => true,
      pluginRequestBusy: false,
      pluginUpdater: null, quotaClient: null, enginePatcher: null, modelPuller: null, gitTick: async () => { },
      setAnswerRateLine: () => { }, setRestartNotice: () => { }, setQuotaEnabled: () => { }, setResetBadgeEnabled: () => { },
      handleQuotaProviders: () => { }, handleQuotaSourceRequest: () => { }, handleModelPullRequest: () => { },
      queryTurnText: () => { }, quotaEnabled: () => true, enhanceEnabled: () => true,
      deliverPluginRequest: (_w, id, result) => { fallbacks.push({ id, result: JSON.parse(JSON.stringify(result)) }); return Promise.resolve(true); },
      handleMarketSettingsRequest: (req, w) => { calls.push({ action: req.action, wc: w === wc }); return Promise.resolve(); },
      LOG: () => { }, setTimeout, clearTimeout, Promise,
    });
    return { calls, fallbacks, wc };
  };
  const settled = async (probe, n) => {
    for (const deadline = Date.now() + 3000; probe.calls.length + probe.fallbacks.length < n && Date.now() < deadline;) await sleep(5);
  };
  const mk = dispatch({ action: "market-config-get", requestId: "m1" });
  await settled(mk, 1);
  assert.deepEqual(mk.calls, [{ action: "market-config-get", wc: true }], "market-config-get 进主进程桥 handler");
  assert.deepEqual(mk.fallbacks, [], "不走未知动作兜底");
  const ms = dispatch({ action: "market-config-set", requestId: "m2", patch: {} });
  await settled(ms, 1);
  assert.deepEqual(ms.calls, [{ action: "market-config-set", wc: true }]);
  // 对照组：market- 前缀外的新动作走兜底——旧主进程对 market-config-* 回的就是这一行的形状
  const fb = dispatch({ action: "brand-new-action", requestId: "m3" });
  await settled(fb, 1);
  assert.deepEqual(fb.calls, [], "非 market- 动作不进本 handler");
  assert.deepEqual(fb.fallbacks, [{ id: "m3", result: { ok: false, error: "unknown action: brand-new-action" } }]);
});

test("version 门：version 不是 4（含缺失）→ 整份回默认，写入也不沿用旧键（对照组：version 为 4 照常读；schema 只写不强制读）", { timeout: 5000 }, async () => {
  const dir = tmp();
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 3, market_enabled: true, market_chip_mode: "compact", market_providers: { sina: { enabled: true } } }));
  let env = makeEnv({ dir });
  await env.call({ action: "market-config-get" });
  let r = resultOf(env);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.config.market_enabled, false, "version 不是 4 → 整份按默认");
  assert.strictEqual(r.config.market_chip_mode, "detail");
  assert.strictEqual(r.config.market_providers.sina.enabled, true, "version 门回默认：sina 默认开");
  assert.strictEqual(r.config.market_refresh_base_seconds, 30);
  // 对照组：同一份值只要 version 是 4 就照常读出；schema 缺失/不对不强制读
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ version: 4, market_enabled: true, market_chip_mode: "compact", market_providers: { sina: { enabled: true } } }));
  env = makeEnv({ dir });
  await env.call({ action: "market-config-get" });
  assert.strictEqual(resultOf(env).config.market_enabled, true, "schema 键缺失不强制读（契约 §8：只写不强制读）");
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: "bogus/9", version: 4, market_enabled: true }));
  env = makeEnv({ dir });
  await env.call({ action: "market-config-get" });
  assert.strictEqual(resultOf(env).config.market_enabled, true, "schema 值不对也不强制读");
  // 缺失 version 同样整份默认
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ market_enabled: true }));
  env = makeEnv({ dir });
  await env.call({ action: "market-config-get" });
  assert.strictEqual(resultOf(env).config.market_enabled, false);
  // 写入：version 不对的文件不沿用旧键，只落补丁，并把 version/schema 写成 V4
  fs.writeFileSync(cfgPath(dir), JSON.stringify({ schema: SCHEMA, version: 3, market_enabled: true, market_chip_mode: "compact" }));
  env = makeEnv({ dir });
  await env.call({ action: "market-config-set", patch: { market_color_mode: "intl" } });
  const saved = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8"));
  assert.strictEqual(saved.version, 4);
  assert.strictEqual(saved.schema, SCHEMA);
  assert.strictEqual(saved.market_color_mode, "intl");
  assert.strictEqual(saved.market_enabled, undefined, "version 不对的旧键不沿用");
  assert.strictEqual(saved.market_chip_mode, undefined);
});

test("原型键安全：文件里的 __proto__ 自有键不改读取结果，写入后的回执也不受污染（对照组：普通键照常）", { timeout: 5000 }, async () => {
  const dir = tmp();
  // 对象字面量造不出自有的 __proto__ 数据键，只有 JSON.parse 会——与读文件的路径同款
  fs.writeFileSync(cfgPath(dir), JSON.stringify(JSON.parse('{"schema":"' + SCHEMA + '","version":4,"__proto__":{"market_enabled":true,"market_color_mode":"intl"},"market_chip_mode":"compact"}')));
  let env = makeEnv({ dir });
  await env.call({ action: "market-config-get" });
  let r = resultOf(env);
  assert.strictEqual(r.config.market_enabled, false, "原型上的值不算数");
  assert.strictEqual(r.config.market_color_mode, "cn");
  assert.strictEqual(r.config.market_chip_mode, "compact", "对照组：普通键照常读出");
  env = makeEnv({ dir });
  await env.call({ action: "market-config-set", patch: { market_nav_enabled: false } });
  r = resultOf(env);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.config.market_enabled, false, "写后回执不受原型键影响");
  assert.strictEqual(r.config.market_color_mode, "cn");
  const saved = JSON.parse(fs.readFileSync(cfgPath(dir), "utf8"));
  assert.strictEqual(saved.market_nav_enabled, false);
  assert.strictEqual(saved.market_enabled, undefined, "落盘内容里没有这个键");
});

test("statusAlive：无权限向它发信号的进程（EPERM）算活着", { timeout: 5000 }, async () => {
  const dir = tmp();
  // 「恒存在但普通用户无权向它发信号」的进程：POSIX 是 pid 1，process.kill(pid, 0) 得 EPERM（root 下直接成功，
  // 两种情况都该判「活着」）。Windows 上 pid 1 不存在（ESRCH），等价物是 System 进程 pid 4（OpenProcess 被拒 → EPERM）。
  const protectedPid = process.platform === "win32" ? 4 : 1;
  fs.writeFileSync(statusPath(dir), JSON.stringify({ schema: "raxbox.market.status/4", version: 4, pid: protectedPid, module: { enabled: false, state: "disabled" }, engine: { role: "none", status: "disabled", reason: "" }, providers: [], credentialSet: {} }));
  const env = makeEnv({ dir });
  await env.call({ action: "market-config-get" });
  assert.equal(resultOf(env).statusAlive, true);
});

test("监听出错后的 5 秒慢重试随 stop 一并停掉：stop 之后不会再重建监听（假定时器）", { timeout: 5000 }, () => {
  const timers = new Map();
  let seq = 1;
  const fakeFs = Object.create(fs);   // 继承真 fs，只换 watch
  let watcher = null;
  let closed = 0;
  fakeFs.watch = () => {
    watcher = { handlers: {}, on(ev, fn) { this.handlers[ev] = fn; }, close() { closed += 1; } };
    return watcher;
  };
  const env = makeEnv({
    dir: tmp(),
    extra: {
      fs: fakeFs,
      setTimeout: (fn, ms) => { const id = seq++; timers.set(id, { fn, ms }); return id; },
      clearTimeout: (id) => { timers.delete(id); },
    },
  });
  env.sandbox.zuMarketWatchStart();   // 区块切片到 end 标记为止：启动那一行在切片之外，这里显式起监听
  assert.ok(watcher && typeof watcher.handlers.error === "function", "监听已建、error 处理器已挂");
  watcher.handlers.error(new Error("boom"));   // 监听报错：关掉并排一次 5 秒后的慢重试
  assert.equal(closed, 1);
  assert.deepEqual([...timers.values()].map((t) => t.ms), [5000], "排了一个 5 秒的慢重试");
  env.sandbox.zuMarketWatchStop();
  assert.equal(timers.size, 0, "stop 之后慢重试也清掉：退出后不会重建监听");
});

test("对照组：不调 stop，慢重试到点会重建监听", { timeout: 5000 }, () => {
  const timers = new Map();
  let seq = 1;
  const fakeFs = Object.create(fs);
  let watchers = [];
  fakeFs.watch = () => {
    const w = { handlers: {}, on(ev, fn) { this.handlers[ev] = fn; }, close() { } };
    watchers.push(w);
    return w;
  };
  const env = makeEnv({
    dir: tmp(),
    extra: {
      fs: fakeFs,
      setTimeout: (fn, ms) => { const id = seq++; timers.set(id, { fn, ms }); return id; },
      clearTimeout: (id) => { timers.delete(id); },
    },
  });
  env.sandbox.zuMarketWatchStart();
  assert.equal(watchers.length, 1);
  watchers[0].handlers.error(new Error("boom"));
  const retry = [...timers.values()].find((t) => t.ms === 5000);
  assert.ok(retry, "排了慢重试");
  retry.fn();   // 假定时器到点
  assert.equal(watchers.length, 2, "慢重试到点确实重建了监听（证明上一条断言的 stop 不是空转）");
});

/* 配置锁共享用例契约（§2.2）：主进程桥侧实现与行情扩展共用同一组用例描述。
 * 回执对象在 VM 域里创建、原型与宿主不同，deepStrictEqual 过不去——按既有切片测试的做法
 * 在适配器里原样重建到宿主域（value 是宿主 fn 的返回值，本就来自宿主域）。 */
{
  const sandbox = { JSON, Object, Array, String, Number, Math, Promise, Date, fs, path, process, setTimeout, clearTimeout, opTimeout: setTimeout,
    randomBytes: (n) => require("node:crypto").randomBytes(n) };
  vm.createContext(sandbox);
  vm.runInContext(BLOCK, sandbox);
  const rehome = (r) => r.ok ? { ok: true, value: r.value } : { ok: false, error: { code: r.error && r.error.code } };
  registerLockContract({
    name: "主进程桥",
    withLock: async (dir, fn, opts) => rehome(await sandbox.zuMarketWithLock(dir, fn, opts)),
    tmp,
  });
}

/* 锁写失败清场契约（与行情扩展同一组用例）：桥侧用自己的 fs 注入——writeSync 落在已打开的锁 fd
 * （首参为数字）时抛 ENOSPC，其余委托真 fs。provoke 用注入沙箱，withLock 用未注入的正常沙箱
 * （两个独立实例：同一沙箱换 fs 会让契约的「随后立即可取」也失败）。 */
{
  const mkSandbox = (fake) => {
    const s = { JSON, Object, Array, String, Number, Math, Promise, Date, fs: fake || fs, path, process, setTimeout, clearTimeout,
      randomBytes: (n) => require("node:crypto").randomBytes(n) };
    vm.createContext(s);
    vm.runInContext(BLOCK, s);
    return s;
  };
  const fakeFs = Object.create(fs);
  fakeFs.writeSync = (fd, str, ...rest) => {
    if (typeof fd === "number") throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    return fs.writeSync(fd, str, ...rest);
  };
  const rehome = (r) => r.ok ? { ok: true, value: r.value } : { ok: false, error: { code: r.error && r.error.code } };
  const normal = mkSandbox();
  const injected = mkSandbox(fakeFs);
  registerLockWriteFailureContract({
    name: "主进程桥",
    withLock: async (dir, fn, opts) => rehome(await normal.zuMarketWithLock(dir, fn, opts)),
    provoke: (dir) => injected.zuMarketWithLock(dir, () => "x", { waitMs: 300 }),
    tmp,
  });
}

test("open-ext-view：viewId 白名单落进 ext-open-request.json（Phase 1 原行为不变）", { timeout: 5000 }, async () => {
  const dir = tmp();
  const env = makeEnv({ dir });
  await env.sandbox.handleOpenExtViewRequest({ action: "open-ext-view", requestId: "ov1", viewId: "market" }, env.wc);
  const req = JSON.parse(fs.readFileSync(path.join(dir, "ext-open-request.json"), "utf8"));
  assert.equal(req.viewId, "market");
  assert.equal(req.page, undefined, "请求文件不带 page 字段（深链已拆除）");
  await env.sandbox.handleOpenExtViewRequest({ action: "open-ext-view", requestId: "ov2", viewId: "bogus" }, env.wc);
  assert.deepEqual(resultOf(env), { ok: false, error: "invalid viewId" }, "白名单外视图拒绝");
});

/* 模拟挂载侧回执：等「这一笔」请求文件真的落盘（内容相对调用前变了）再按 id 回 ack。
 * 原先固定等 150ms：慢盘 / 杀软实时扫描下新请求可能还没写完——读到的还是上一笔（ack 的 id 对不上，
 * 本笔干等到超时）或文件还不存在（ENOENT 未捕获，整文件报错）。仓库规则：等异步效果用有界等待，
 * 不用固定 sleep。reply 抛错（含断言失败）照旧冒成未捕获异常；等不到落盘就不回 ack，由被测的超时路径报错。
 * 轮询上限 4 秒：域侧等 ack 的上限是 5 秒（MARKET_CRED_ACK_WAIT_MS），留一秒余量，免得两边的期限贴在一起。 */
function ackNextCredentialRequest(reqPath, ackPath, reply, waitMs = 4000) {
  let before = null;
  try { before = fs.readFileSync(reqPath, "utf8"); } catch (e) { before = null; }
  const deadline = Date.now() + waitMs;
  const poll = () => {
    let text = null;
    try { text = fs.readFileSync(reqPath, "utf8"); } catch (e) { text = null; }
    if (text === null || text === before) {
      if (Date.now() < deadline) setTimeout(poll, 20);
      return;
    }
    let body;
    try { body = JSON.parse(text); } catch (e) {
      if (Date.now() < deadline) { setTimeout(poll, 20); return; }   // 读到了半写文件：再等一拍
      throw e;
    }
    fs.writeFileSync(ackPath, JSON.stringify(reply(body)), "utf8");
  };
  setTimeout(poll, 0);
}

test("market-credential-write：set 落 0600 请求文件并等 ack 回执（ack 按 id 匹配、消费后删）；providerId 必须是需凭据源；载荷形状校验；超时回错", { timeout: 20000 }, async () => {
  const dir = tmp();
  const env = makeEnv({ dir });
  const reqPath = path.join(dir, "market-v4-credential-request.json");
  const ackPath = path.join(dir, "market-v4-credential-ack.json");
  // providerId 门（契约 §8 动作 5）：非「APPROVED 且需凭据」的源 → invalid-input，请求文件不落
  for (const [label, credential] of [
    ["免 key 源 sina", { action: "set", providerId: "sina", token: "tok-1234567890" }],
    ["已退役源 bls", { action: "set", providerId: "bls", token: "tok-1234567890" }],
    ["未登记源 ghost", { action: "set", providerId: "ghost", token: "tok-1234567890" }],
    ["缺 providerId", { action: "set", token: "tok-1234567890" }],
    ["短 token", { action: "set", providerId: "finnhub", token: "short" }],
    ["4097 字符 token（超上限）", { action: "set", providerId: "finnhub", token: "x".repeat(4097) }],
    ["非字符串 token", { action: "set", providerId: "finnhub", token: 12345678 }],
    // 字符门（2026-12-13 现场：真机存进去的是一段中文备注，长度门放行，之后每次请求都因为放不进 HTTP 请求头
    // 在引擎内部被拒）：去掉首尾空白后只收可见 ASCII（无空格），与视图、面板分片、挂载同一口径
    ["含中文的 token", { action: "set", providerId: "finnhub", token: "同花顺金融数据（测试）密钥 abc" }],
    ["中间带空格的 token", { action: "set", providerId: "finnhub", token: "tok 12345678" }],
    ["带换行的 token", { action: "set", providerId: "finnhub", token: "tok-1234\n5678" }],
    ["带控制字符的 token", { action: "set", providerId: "finnhub", token: "tok-1234\u00015678" }],
    ["带非英文字母的 token", { action: "set", providerId: "finnhub", token: "tok-1234é5678" }],
    ["去掉首尾空白后不足 8 字符", { action: "set", providerId: "finnhub", token: "  short  " }],
  ]) {
    await env.call({ action: "market-credential-write", requestId: "cw0-" + label, credential });
    assert.deepEqual(resultOf(env), { ok: false, status: "invalid-input", keys: ["credential"] }, label);
    assert.equal(fs.existsSync(reqPath), false, label + "：形状不对不落请求文件");
  }
  // 正向：2026-12-12 金十解禁（BLOCKED → APPROVED 且需凭据），providerId 为 jin10、token 形态合法的 set
  // 不再被门拒——与 finnhub/tickflow 同走请求/回执事务
  ackNextCredentialRequest(reqPath, ackPath, (reqBody) => {
    assert.equal(reqBody.providerId, "jin10");
    assert.equal(reqBody.token, "tok-1234567890", "jin10 的 set 请求带 token 原文（仅此一处短暂落盘）");
    return { id: reqBody.id, ok: true };
  });
  await env.call({ action: "market-credential-write", requestId: "cw0-jin10-set", credential: { action: "set", providerId: "jin10", token: "tok-1234567890" } });
  assert.deepEqual(resultOf(env), { ok: true }, "jin10 已准入：合法 set 请求正常落请求文件并拿到挂载 ack，不再 invalid-input");
  assert.equal(fs.existsSync(ackPath), false, "jin10 的 ack 消费后删除");
  // 同花顺（2026-12-12 接入，APPROVED 且需凭据）：与 jin10 同走请求/回执事务，不被门拒
  ackNextCredentialRequest(reqPath, ackPath, (reqBody) => {
    assert.equal(reqBody.providerId, "hithink");
    return { id: reqBody.id, ok: true };
  });
  await env.call({ action: "market-credential-write", requestId: "cw0-hithink-set", credential: { action: "set", providerId: "hithink", token: "tok-1234567890" } });
  assert.deepEqual(resultOf(env), { ok: true }, "hithink 已准入且需凭据：合法 set 正常落请求文件并拿到挂载 ack");
  assert.equal(fs.existsSync(ackPath), false, "hithink 的 ack 消费后删除");
  // 长度上限 4096（2026-12-13 从 256 放宽：同花顺 API Key 是约 900 字符的 JWE，真机输入框里 930）：长 Key 原样整串落请求文件
  const jwe = [96, 342, 16, 450, 22].map((n, i) => String.fromCharCode(97 + i).repeat(n)).join(".");   // 与真机同形的五段（只取各段长度）
  ackNextCredentialRequest(reqPath, ackPath, (reqBody) => {
    assert.equal(reqBody.providerId, "hithink");
    assert.equal(reqBody.token, jwe, "930 字符的 Key 原样整串进请求文件，不截断");
    return { id: reqBody.id, ok: true };
  });
  await env.call({ action: "market-credential-write", requestId: "cw0-hithink-long", credential: { action: "set", providerId: "hithink", token: jwe } });
  assert.deepEqual(resultOf(env), { ok: true }, "930 字符（同花顺 Key 的真实长度）过门");
  ackNextCredentialRequest(reqPath, ackPath, (reqBody) => ({ id: reqBody.id, ok: true }));
  await env.call({ action: "market-credential-write", requestId: "cw0-finnhub-4096", credential: { action: "set", providerId: "finnhub", token: "x".repeat(4096) } });
  assert.deepEqual(resultOf(env), { ok: true }, "4096 字符（上限）过门");
  assert.equal(fs.existsSync(ackPath), false, "长 Key 的 ack 消费后删除");
  // 首尾空白先去掉再判（粘贴常带首尾空格）：去掉后合法就过门；请求文件里是原文，落盘前挂载再去一次空白
  ackNextCredentialRequest(reqPath, ackPath, (reqBody) => {
    assert.equal(reqBody.token, "  tok-1234567890 ", "请求文件里是用户贴的原文（仅此一处短暂落盘）");
    return { id: reqBody.id, ok: true };
  });
  await env.call({ action: "market-credential-write", requestId: "cw0-finnhub-trim", credential: { action: "set", providerId: "finnhub", token: "  tok-1234567890 " } });
  assert.deepEqual(resultOf(env), { ok: true }, "首尾空白去掉后合法：过门");
  assert.equal(fs.existsSync(ackPath), false, "ack 消费后删除");
  // 清除：请求文件 {action:'clear', providerId}（无 token），ack 立即回 ok
  ackNextCredentialRequest(reqPath, ackPath, (reqBody) => ({ id: reqBody.id, ok: true }));
  await env.call({ action: "market-credential-write", requestId: "cw1", credential: { action: "clear", providerId: "finnhub" } });
  assert.deepEqual(resultOf(env), { ok: true }, "清除路径拿到挂载 ack");
  const clearReq = JSON.parse(fs.readFileSync(reqPath, "utf8"));
  assert.equal(clearReq.action, "clear");
  assert.equal(clearReq.providerId, "finnhub", "请求体带 providerId（契约 B 请求文件形状）");
  assert.equal(clearReq.token, undefined, "清除请求不带 token");
  assert.equal(typeof clearReq.id, "string", "请求体带 id");
  assert.ok(clearReq.id.length > 0, "请求体 id 非空");
  assert.equal(typeof clearReq.ts, "number", "请求体带 ts");
  assert.equal(fs.existsSync(ackPath), false, "ack 消费后删除");
  if (process.platform !== "win32") assert.equal((fs.statSync(reqPath).mode & 0o777) & 0o077, 0, "请求文件对组/他人无位（0600 族，Token 短暂落盘）");
  // set：请求文件带 token；回执失败原样透传
  ackNextCredentialRequest(reqPath, ackPath, (reqBody) => {
    assert.equal(reqBody.providerId, "tickflow");
    assert.equal(reqBody.token, "tok-1234567890", "set 请求带 token 原文（仅此一处短暂落盘）");
    return { id: reqBody.id, ok: false, error: "credential-store-failed" };
  });
  await env.call({ action: "market-credential-write", requestId: "cw2", credential: { action: "set", providerId: "tickflow", token: "tok-1234567890" } });
  assert.deepEqual(resultOf(env), { ok: false, error: "credential-store-failed" }, "挂载侧失败码原样回面板（无前缀，文案归面板专句）");
  // 超时：挂载不在（无 ack）→ 有界等待后回错；更早的旧 ack（id 不匹配）不冒充本笔回执
  fs.writeFileSync(ackPath, JSON.stringify({ id: "stale-ack", ok: true }), "utf8");
  await env.call({ action: "market-credential-write", requestId: "cw3", credential: { action: "set", providerId: "tickflow", token: "tok-1234567890" } });
  assert.deepEqual(resultOf(env), { ok: false, error: "credential request timeout" });
  assert.equal(JSON.parse(fs.readFileSync(ackPath, "utf8")).id, "stale-ack", "别人的旧 ack 不被消费");
});
