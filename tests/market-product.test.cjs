/* tests/market-product.test.cjs —— MC-PROD：直接打真实产物 market-engine.cjs 的集成用例。
 * 其余 market-*.test.cjs 各自装载自己那几层分片，别的层用桩；本文件 require 构建出来的
 * 整份产物：真实的 core → transport → providers → services → gateway → lifecycle 接在一起跑
 * （零桩），锁定的是「层与层的接缝」：导出形状、准入快照的内容与挂载层镜像的一致、
 * 不启用数据源时的 fail-closed、真本机套接字网关的握手 / 权限 / 认证、命令行退出码。
 * 全部离线：登记表里新浪 / 腾讯 / 东财已准入，但用例一律不启用任何数据源——登记表为空，
 * 任何查询都不碰传输层。别在产物用例里启用数据源：产物自建真实传输层，启用后会真的联网。
 * 产物由 scripts/build_market.py 从 src/market/ 生成；改了分片要先重建再跑本文件。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const PRODUCT = path.join(ROOT, "plugins", "zcode-token-usage-statusbar", "market-engine.cjs");
const SOURCE_IDS = ["eastmoney", "jin10", "sina", "tencent"];   // 排序后的四个候选源
const XAU = "commodity:spot:XAUUSD";

// 行情引擎本阶段只在 POSIX 上运行：Windows 上整份用例不适用，
// 显式跳过并写明原因（不留静默通过的空用例）。
// 标了 WIN_ONLY 的用例反过来只在 Windows 上跑（锁定「引擎不启动、零足迹」）。
const POSIX_ONLY = process.platform === "win32" && "行情引擎本阶段不在 Windows 上运行";
const WIN_ONLY = process.platform !== "win32" && "只在 Windows 上运行（验证引擎在 Windows 上不启动）";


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

function handleKinds() {
  if (typeof process.getActiveResourcesInfo !== "function") return null;
  const list = process.getActiveResourcesInfo();
  return ["Timeout", "ListenSocket", "TCPSocketWrap", "TCPSocket", "DNSCHANNEL"].map((k) => list.filter((x) => x === k).length);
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

test("[MC-PROD-01] 产物导出：五个键、整体冻结、准入快照是 4 条记录的数组且如实反映登记表；加载零副作用", { timeout: 15000, skip: POSIX_ONLY }, () => {
  const before = handleKinds();
  const mod = require(PRODUCT);
  const after = handleKinds();
  if (before) assert.deepStrictEqual(after, before, "只 require 产物不得留下定时器 / 句柄 / 监听");
  assert.deepStrictEqual(Object.keys(mod).sort(), ["PROTOCOL_VERSION", "PROVIDER_ADMISSION", "VERSION", "connectGateway", "createMarketLifecycle"]);
  assert.ok(Object.isFrozen(mod));
  assert.strictEqual(mod.PROTOCOL_VERSION, 1);
  assert.strictEqual(typeof mod.VERSION, "string");
  assert.ok(mod.VERSION.length > 0);
  assert.strictEqual(typeof mod.createMarketLifecycle, "function");
  assert.strictEqual(typeof mod.connectGateway, "function");
  const adm = mod.PROVIDER_ADMISSION;
  assert.ok(Array.isArray(adm), "准入快照是数组形状（挂载层按数组读）");
  assert.ok(Object.isFrozen(adm));
  assert.deepStrictEqual(adm.map((r) => r.id).sort(), SOURCE_IDS);
  assert.ok(adm.every((r) => Object.isFrozen(r)), "每一项也冻结");
  assert.deepStrictEqual(Object.fromEntries(adm.map((r) => [r.id, r.admission])), { sina: "APPROVED", tencent: "APPROVED", eastmoney: "APPROVED", jin10: "BLOCKED" },
    "准入快照如实反映登记表：三源已准入（维护者决定），金十未准入");
  for (const r of adm) {
    if (r.admission === "APPROVED") {
      assert.match(String(r.approvedAt), /^\d{4}-\d{2}-\d{2}$/, r.id + "：批准带日期");
      assert.ok(r.evidence.some((e) => e && e.kind === "maintainer-decision" && String(e.note).includes("没有供应方书面许可")),
        r.id + "：批准证据照实写「维护者决定、没有供应方书面许可」");
    } else {
      assert.strictEqual(r.approvedAt, null, r.id + "：未准入的源没有批准日期");
    }
  }
});

test("[MC-PROD-02] 真实生命周期 + 真实服务层：模块关闭零落盘；启用后选出 owner，不启用任何数据源时查询与探测全部拒绝、零上游请求", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("lifecycle");
  const dataPath = path.join(dir, "data");
  const mod = require(PRODUCT);
  const L = mod.createMarketLifecycle({ dataPath });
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

    // 不启用任何数据源（applyConfig 只开总开关）：登记表为空 → 任何查询 unavailable、data 为 null、不记 fallbackFrom（根本没尝试）
    for (const q of [
      { capability: "quote.latest", instrumentId: XAU },
      { capability: "quote.batch", params: { instrumentIds: [XAU, "fx:USD:JPY"] } },   // 批量 ids 在 params 里（契约分册 §1）
      { capability: "chart.intraday", instrumentId: XAU, params: { range: "1d" } },
      { capability: "calendar.economic", params: { range: "today" } },
      { capability: "news.feed", params: {} },
      { capability: "news.search", params: { keyword: "黄金" } },
    ]) {
      const r = await L.query(q);
      assert.strictEqual(r.error.code, "unavailable", q.capability);
      assert.strictEqual(r.data, null, q.capability);
      assert.deepStrictEqual(r.source.fallbackFrom, [], q.capability);
    }
    // 探测：没被登记的源（未准入，或已准入但用户没启用）→ unsupported（不是「发一次请求试试」）
    for (const id of SOURCE_IDS) {
      const pr = await L.probe(id, "quote.latest");
      assert.strictEqual(pr.error.code, "unsupported", id);
      assert.strictEqual(pr.data, null);
    }
    const refresh = await L.refresh("chip");
    assert.ok(Array.isArray(refresh) && refresh.length === 1 && refresh[0].error.code === "unavailable");
    assert.strictEqual(typeof L.clearCache(), "undefined");
    // 订阅 / 退订在 owner 上不抛（登记表为空时没有任何上游可拉，只登记需求）
    const demand = L.subscribe({ subscriberId: "p1", generation: 1, visibility: "visible", capabilities: ["quote.latest"], ids: [XAU], priority: 0, expiresAt: null });
    assert.ok(demand && typeof demand === "object");
    L.unsubscribe("p1");

    const h = await L.health();
    assert.strictEqual(h.role, "owner");
    assert.deepStrictEqual(h.providers, [], "health 只列已登记的源（引擎分册 §2.10）：没有启用的源 → 空；准入状态看 PROVIDER_ADMISSION");
    assert.ok(h.owner && typeof h.owner.instanceId === "string" && h.owner.instanceId.length > 0, "owner.instanceId 是本实例的身份");
    assert.strictEqual(typeof h.gateway, "object", "gateway 诊断块存在（快拒计数）");
    assert.strictEqual(h.counters.upstreamRequests, 0, "零上游请求");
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
});

test("[MC-PROD-03] 真实网关：错 token 拒绝；peer 握手 / 健康 / 查询透传；mcp 角色受能力白名单与第二道门约束；停用后不可达", { timeout: 15000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("gateway");
  const dataPath = path.join(dir, "data");
  const mod = require(PRODUCT);
  const L = mod.createMarketLifecycle({ dataPath });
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

    // mcp 角色：第二道门默认关闭 → disabled
    const mcpOff = await connect({ auth: token, role: "mcp", instanceId: "prod-mcp" })
      .request({ id: "m0", generation: desc.generation, action: "query", query: { capability: "quote.latest", instrumentId: XAU } });
    assert.strictEqual(mcpOff.error.code, "disabled");
    // 打开第二道门（仅引擎侧；宿主侧 .mcp.json 仍是 enabled:false）→ 能力白名单生效
    L.applyConfig({ mcpEnabled: true });
    const mcpDenied = await connect({ auth: token, role: "mcp", instanceId: "prod-mcp" })
      .request({ id: "m1", generation: desc.generation, action: "query", query: { capability: "instrument.detail", keyword: "x" } });
    assert.strictEqual(mcpDenied.error.code, "unsupported", "不在白名单的能力对 mcp 角色拒绝");
    const mcpOk = await connect({ auth: token, role: "mcp", instanceId: "prod-mcp" })
      .request({ id: "m2", generation: desc.generation, action: "query", query: { capability: "quote.latest", instrumentId: XAU }, leaseMs: 60000 });
    assert.strictEqual(mcpOk.error, null);
    assert.strictEqual(mcpOk.result.error.code, "unavailable", "白名单内的能力放行到服务层；没有已登记的源 → unavailable");
    L.applyConfig({ mcpEnabled: false });
    const mcpOffAgain = await connect({ auth: token, role: "mcp", instanceId: "prod-mcp" })
      .request({ id: "m3", generation: desc.generation, action: "query", query: { capability: "quote.latest", instrumentId: XAU } });
    assert.strictEqual(mcpOffAgain.error.code, "disabled");
    // mcp 角色照样能看健康
    const mcpHealth = await connect({ auth: token, role: "mcp", instanceId: "prod-mcp" })
      .request({ id: "mh", generation: desc.generation, action: "health" });
    assert.strictEqual(mcpHealth.result.role, "owner");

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
    assert.ok(!JSON.stringify(hs).includes(token));
  } finally {
    for (const c of clients) { try { c.close(); } catch (e) { /* 已关 */ } }
    L.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[MC-PROD-04] 命令行：--selftest 退出 0；--health 对活 owner 退出 0、无 owner 退出 3、错 token 退出 4、代际不符退出 5", { timeout: 30000, skip: POSIX_ONLY }, async () => {
  const dir = tmpdir("cli");
  const dataPath = path.join(dir, "data");
  const mod = require(PRODUCT);
  const st0 = await runNode([PRODUCT, "--selftest"]);
  assert.strictEqual(st0.status, 0, "selftest should pass: " + st0.stderr);
  assert.ok(st0.stdout.includes("selftest ok"));
  assert.strictEqual(st0.stderr, "", "自检通过时 stderr 必须为空（机器协议 stdout 不夹日志）");
  const st2 = await runNode([PRODUCT, "--health", "--dir", marketDirOf(dataPath)]);
  assert.strictEqual(st2.status, 3, "no owner must exit 3");
  const L = mod.createMarketLifecycle({ dataPath });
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

test("[MC-PROD-05] 挂载层 + 真实引擎：启用 → owner 且文件落在隔离数据目录；诊断 / 设置快照自洽；总开关关闭同步停机；停用后句柄归零", { timeout: 20000, skip: POSIX_ONLY }, async () => {
  const { createCtx, flush, wait } = require("./helpers/extension-market-harness.cjs");
  const { createMarketMount } = require(path.join(ROOT, "plugins", "zcode-token-usage-statusbar", "extension-market.cjs"));
  const sockets = () => {
    if (typeof process.getActiveResourcesInfo !== "function") return null;
    const list = process.getActiveResourcesInfo();
    return list.filter((k) => k === "ListenSocket" || k === "TCPSocketWrap" || k === "TCPSocket").length;
  };
  const timers = () => {
    if (typeof process.getActiveResourcesInfo !== "function") return null;
    return process.getActiveResourcesInfo().filter((k) => k === "Timeout").length;
  };
  const idle = async () => { await flush(); await wait(60); await flush(); await wait(60); await flush(); };
  const baselineSockets = sockets();
  const baselineTimers = timers();
  const h = createCtx({ marketConfig: { market_enabled: true } });
  const mount = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir });   // 不注入 deps.marketEngine → 惰性 require 真实产物
  try {
    await mount.activate();
    await idle();
    const mdir = path.join(h.ctx.extension.dataPath, "market");
    const descriptorState = () => JSON.parse(fs.readFileSync(path.join(mdir, "owner.json"), "utf8")).state;
    assert.strictEqual(descriptorState(), "owner", "引擎文件落在宿主给的隔离数据目录");
    const run = (section) => h.registeredViews.market.tools.market_snapshot.run({ section });
    const diag = await run("diagnostics");
    assert.strictEqual(diag.error, null);
    assert.strictEqual(diag.data.health.role, "owner", "诊断页的健康快照来自真实引擎");
    assert.strictEqual(diag.data.health.counters.upstreamRequests, 0);
    assert.ok(diag.data.notes.some((n) => n.startsWith("module=active")), JSON.stringify(diag.data.notes));
    const settings = await run("settings");
    assert.deepStrictEqual(settings.data.providers.map((p) => p.id).sort(), SOURCE_IDS);
    const admissionOf = (list) => Object.fromEntries(list.map((p) => [p.id, p.admission]));
    assert.deepStrictEqual(admissionOf(settings.data.providers), { sina: "APPROVED", tencent: "APPROVED", eastmoney: "APPROVED", jin10: "BLOCKED" }, "设置页逐源给出准入状态（引擎已加载：以引擎导出为准）");
    assert.strictEqual(settings.sources.approved, 3, "已准入的源按登记表数：三个");
    assert.ok(settings.data.providers.every((p) => p.enabled === false), "数据源默认全关：准入不等于启用");
    // 模块关闭、引擎没加载时，设置页读的是挂载层里的准入镜像——必须与产物导出的登记表一致（第三处准入状态）
    const off = createCtx({ marketConfig: { market_enabled: false } });
    let mirror = null;
    try {
      const mountOff = createMarketMount(off.ctx, { runtimeDir: off.runtimeDir });
      await mountOff.activate();
      mirror = await off.registeredViews.market.tools.market_snapshot.run({ section: "settings" });
      mountOff.deactivate();
    } finally { off.cleanup(); }
    assert.deepStrictEqual(admissionOf(mirror.data.providers), admissionOf(require(PRODUCT).PROVIDER_ADMISSION),
      "挂载层镜像与产物导出的准入快照一致（模块关闭时设置页靠镜像）");
    assert.strictEqual(mirror.sources.approved, 3);
    const overview = await run("overview");
    assert.strictEqual(overview.error.code, "unavailable", "没有启用任何数据源：总览显式 unavailable，不造数据");
    assert.strictEqual(overview.module.enabled, true);
    // 自选「添加资产」的目录：挂载层不带关键字取全表（真机缺陷回归：此前被 required 校验拒绝，目录恒为空）
    const watch = await run("watchlist");
    assert.strictEqual(watch.error, null);
    assert.strictEqual(watch.data.catalog.length, 37, "目录是全表 37 项：" + JSON.stringify(watch.data).slice(0, 200));
    assert.ok(watch.data.catalog.every((x) => x.instrumentId && typeof x.name === "string" && x.name && x.symbol),
      "目录名称是字符串（引擎的 name 是 {zh,en}，直接交给页面会显示成 [object Object]）");
    const xauRow = watch.data.catalog.find((x) => x.instrumentId === XAU);
    assert.deepStrictEqual([xauRow.name, xauRow.symbol], ["现货黄金", "XAUUSD"]);
    // 诊断页的「代际」与描述符、state() 是同一个数（不是服务层自己的计数）
    assert.strictEqual(diag.data.health.generation, JSON.parse(fs.readFileSync(path.join(mdir, "owner.json"), "utf8")).generation);
    // 凭据只进引擎、不出现在任何出口（快照 / 诊断 / 日志）
    const SECRET = "SEKTOKEN-prod-7766";
    await h.registeredViews.market.tools.market_action.run({ action: "credential.set", token: SECRET });   // D07′：凭据落 <dataPath>/market/credential.json
    await idle();
    const all = JSON.stringify([await run("diagnostics"), await run("settings"), await run("overview")]);
    assert.ok(!all.includes(SECRET), "凭据原文不出现在任何快照");
    assert.ok(!h.logLines.some((l) => l.join(" ").includes(SECRET)), "凭据原文不进日志");
    // 总开关经宿主设置关闭 → 引擎同步停机、描述符 released、数据分节回 disabled
    await h.registeredViews.market.tools.market_action.run({ action: "settings.update", values: { market_enabled: false } });
    await idle();
    assert.strictEqual(descriptorState(), "released");
    assert.strictEqual((await run("overview")).error.code, "disabled");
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
  if (baselineSockets != null) assert.strictEqual(sockets(), baselineSockets, "停用后不留监听 / 连接句柄");
  if (baselineTimers != null) assert.ok(timers() <= baselineTimers, "停用后不留定时器：" + timers() + " > " + baselineTimers);
});

test("[MC-PROD-06] 真实服务的事件经 L.onEvent 送达且带选举代际；health 的代际与描述符一致；不带关键字的目录搜索列出全表", { timeout: 15000, skip: POSIX_ONLY }, async () => {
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
    L.setCredential("jin10", "sentinel-token-123");
    assert.strictEqual(seen.length, 1, "真实服务发出的 auth 事件必须送达");
    assert.strictEqual(seen[0].type, "auth");
    assert.strictEqual(seen[0].generation, electionGen, "事件代际 = 选举代际");
    off();
    L.setCredential("jin10", null);
    assert.strictEqual(seen.length, 1, "退订后不再回调");
    const descriptorGen = JSON.parse(fs.readFileSync(path.join(work, "market", "owner.json"), "utf8")).generation;
    assert.strictEqual(descriptorGen, electionGen);
    assert.strictEqual((await L.health()).generation, electionGen, "health 的 generation 是选举代际，不是服务层自己的计数");
    // 网关 health 应答（peer 视角）与上面是同一个数
    const token = fs.readFileSync(path.join(work, "market", "auth"), "utf8").trim();
    const c = E.connectGateway(path.join(work, "market", "gw.sock"), { auth: token, role: "peer", instanceId: "prod6", timeoutMs: 3000 });
    try {
      const reply = await c.request({ id: "h", generation: electionGen, action: "health" });
      assert.ok(!reply.error, "peer health 成功：" + JSON.stringify(reply).slice(0, 200));
      assert.strictEqual(reply.result.generation, electionGen);
    } finally { c.close(); }
    const r = await L.query({ capability: "instrument.search", params: { limit: 50 } });
    assert.strictEqual(r.error, null);
    assert.strictEqual(r.data.length, 37, "目录全表 37 项（契约分册 §2）");
    assert.strictEqual((await L.query({ capability: "instrument.search", params: {} })).data.length, 20, "limit 缺省 20");
    assert.strictEqual((await L.health()).counters.upstreamRequests, 0, "本地目录不出网");
  } finally {
    L.dispose();
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("[MC-PROD-07] 英文语言环境下自选目录名称取英文名（引擎的 name 是 {zh,en}，页面只认字符串）", { timeout: 20000, skip: POSIX_ONLY }, async () => {
  const { createCtx, flush, wait } = require("./helpers/extension-market-harness.cjs");
  const { createMarketMount } = require(path.join(ROOT, "plugins", "zcode-token-usage-statusbar", "extension-market.cjs"));
  const idle = async () => { await flush(); await wait(60); await flush(); await wait(60); await flush(); };
  const h = createCtx({ marketConfig: { market_enabled: true }, locale: "en-US" });
  const mount = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir });
  try {
    await mount.activate();
    await idle();
    const watch = await h.registeredViews.market.tools.market_snapshot.run({ section: "watchlist" });
    assert.strictEqual(watch.locale, "en-US");
    assert.strictEqual(watch.data.catalog.length, 37);
    const xau = watch.data.catalog.find((x) => x.instrumentId === XAU);
    assert.strictEqual(xau.name, "Spot Gold", "英文环境取 name.en，不是 [object Object]");
  } finally {
    mount.deactivate();
    await idle();
    h.cleanup();
  }
});

test("[MC-PROD-08] 端点路径超长（挂载层 + 真实引擎）：不建 market/ 目录、不监听，诊断页给出 endpoint-too-long，数据分节按错误降级", { timeout: 20000, skip: POSIX_ONLY }, async () => {
  const { createCtx, flush, wait } = require("./helpers/extension-market-harness.cjs");
  const { createMarketMount } = require(path.join(ROOT, "plugins", "zcode-token-usage-statusbar", "extension-market.cjs"));
  const idle = async () => { await flush(); await wait(60); await flush(); await wait(60); await flush(); };
  const sockets = () => (typeof process.getActiveResourcesInfo === "function"
    ? process.getActiveResourcesInfo().filter((k) => k === "ListenSocket" || k === "TCPSocketWrap" || k === "TCPSocket").length : null);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "mkprod8-"));
  // <dataPath>/market/m.s 恰好超上限 1 字节 → gw.sock 与 m.s 都放不下（与 lifecycle 测试同一构造法）
  const k = (process.platform === "darwin" ? 103 : 107) + 1 - (Buffer.byteLength(path.join(work, "market", "m.s")) + 1);
  const dataPath = path.join(work, "x".repeat(k));
  const sockets0 = sockets();
  const h = createCtx({ marketConfig: { market_enabled: true }, dataPath });
  const mount = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir });
  try {
    await mount.activate();
    await idle();
    const run = (section) => h.registeredViews.market.tools.market_snapshot.run({ section });
    const diag = await run("diagnostics");
    assert.strictEqual(diag.error, null);
    assert.strictEqual(fs.existsSync(dataPath), false, "连 market/ 目录都不建");
    assert.strictEqual(diag.data.health.role, "none");
    assert.strictEqual(diag.data.health.reason, "endpoint-too-long");
    assert.ok(diag.data.notes.some((n) => n.includes("reason=endpoint-too-long")), JSON.stringify(diag.data.notes));
    assert.strictEqual(diag.module.enabled, true, "模块开着、只是网关起不来：设置页与诊断页照常可用");
    for (const section of ["overview", "quotes", "calendar", "news"]) {
      const r = await run(section);
      assert.ok(r.error && r.error.code, section + " 按错误降级，不抛不造假数据：" + JSON.stringify(r).slice(0, 120));
    }
    // 自选页本身是本地投影：不带错误码，但目录为空、行内不造报价
    const w = await run("watchlist");
    assert.strictEqual(w.error, null);
    assert.strictEqual(w.data.catalog.length, 0);
    assert.ok(w.data.items.every((it) => it.quote === null), "自选行不造数据");
    if (sockets0 != null) assert.strictEqual(sockets(), sockets0, "没有新增监听句柄");
  } finally {
    mount.deactivate();
    await idle();
    h.cleanup();
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("[MC-PROD-W1] Windows：行情引擎不启动（挂载层 + 真实引擎）——不建 market/ 目录、不监听，诊断页给出 platform-unsupported，数据分节按错误降级", { timeout: 20000, skip: WIN_ONLY }, async () => {
  // 与 PROD-08 同一条链路（设置页 / 诊断页照常可用、数据分节按错误降级、不造数据），区别是平台门先于端点预算判定
  const { createCtx, flush, wait } = require("./helpers/extension-market-harness.cjs");
  const { createMarketMount } = require(path.join(ROOT, "plugins", "zcode-token-usage-statusbar", "extension-market.cjs"));
  const idle = async () => { await flush(); await wait(60); await flush(); await wait(60); await flush(); };
  const sockets = () => (typeof process.getActiveResourcesInfo === "function"
    ? process.getActiveResourcesInfo().filter((k) => k === "ListenSocket" || k === "TCPSocketWrap" || k === "TCPSocket").length : null);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "mkprodw1-"));
  const dataPath = path.join(work, "data");
  const sockets0 = sockets();
  const h = createCtx({ marketConfig: { market_enabled: true }, dataPath });
  const mount = createMarketMount(h.ctx, { runtimeDir: h.runtimeDir });
  try {
    await mount.activate();
    await idle();
    const run = (section) => h.registeredViews.market.tools.market_snapshot.run({ section });
    const diag = await run("diagnostics");
    assert.strictEqual(diag.error, null);
    assert.strictEqual(fs.existsSync(path.join(dataPath, "market")), false, "连 market/ 目录都不建");
    assert.strictEqual(diag.data.health.role, "none");
    assert.strictEqual(diag.data.health.reason, "platform-unsupported");
    assert.ok(diag.data.notes.some((n) => n.includes("reason=platform-unsupported")), JSON.stringify(diag.data.notes));
    assert.strictEqual(diag.module.enabled, true, "模块开着、只是引擎不启动：设置页与诊断页照常可用");
    for (const section of ["overview", "quotes", "calendar", "news"]) {
      const r = await run(section);
      assert.ok(r.error && r.error.code, section + " 按错误降级，不抛不造假数据：" + JSON.stringify(r).slice(0, 120));
    }
    const w = await run("watchlist");
    assert.strictEqual(w.error, null);
    assert.strictEqual(w.data.catalog.length, 0);
    assert.ok(w.data.items.every((it) => it.quote === null), "自选行不造数据");
    if (sockets0 != null) assert.strictEqual(sockets(), sockets0, "没有新增监听句柄");
  } finally {
    mount.deactivate();
    await idle();
    h.cleanup();
    fs.rmSync(work, { recursive: true, force: true });
  }
});
