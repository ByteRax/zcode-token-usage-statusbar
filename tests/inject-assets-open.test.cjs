"use strict";
// 会话资源中心 P2（specs/session-assets-invoke.md §4 + 总纲 §5）：主桥 assets-open 冷接线回归。
// assets 区块真实函数切片直跑（手动时钟 + 手动定时器 + 真 fs 临时目录）：入参校验矩阵、开关严格 true、
// SA-09 两道窗口计数（含投递前窗口变化补写撤销请求）、同批归并、同窗在途归并、容量只逐出已过期/已应答、
// 请求文件形状与原子写、应答校验（畸形忽略直到超时）与回执形状、定时器不泄漏、日志不记 scope、
// 启动清理四族文件、状态帧 sessionAssets、能力帧刷新点（hotTickBody 每拍调用）、pollPluginRequests 分发分支（含 .catch 兜底）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { pathToFileURL, fileURLToPath } = require("node:url");

const { sliceInject, getInjectSlice } = require("./helpers/overlay-extract.cjs");
const SOURCE = fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8");

const BLOCK = sliceInject("/* ---------- 会话资源中心", "\n/* ---------- 统计详情中心");
const POLL = sliceInject("async function pollPluginRequests() {", "setInterval(pollPluginRequests, 1000);");
const PUSH = getInjectSlice("pushPluginState");
const HOT = sliceInject("function hotTickBody() {", "setInterval(hotTickBody, hotTickMs);");

const UUID = "c3ee9b24-8c1d-4a72-9a49-1f0ea9c11d02";
const REQ_RE = /^assets-req-(\d{12})-([0-9a-f]{32})\.json$/;
const hex32 = (n) => Number(n).toString(16).padStart(32, "0");
const seq12 = (n) => String(n).padStart(12, "0");
const scopeProject = (projectId) => ({ kind: "project", host: "zcode", hostId: "local", projectId: projectId === undefined ? "proj-1" : projectId });
const scopeSession = () => ({ kind: "session", host: "zcode", hostId: "local", sessionId: "sess_abcDEF012", workspaceKey: "/work/demo" });
const reqOf = (requestId, scope) => ({ action: "assets-open", requestId, scope });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "zu-assets-test-"));
/* 宿主页夹具：窗口 URL 与 resourcesPath 必须同盘、带盘符（inject-usage-detail / inject-market-settings 同款 FX 写法），
 * pollPluginRequests 切片按 resourcesPath 内的 file: 页过滤发送方。 */
const FX = process.platform === "win32" ? path.resolve(path.sep, "client") : "/client";
const HOST_PAGE = pathToFileURL(path.join(FX, "resources", "app", "out", "index.html")).href;

/* 手动时钟 + 手动定时器夹具：等待应答用例全部毫秒级跑完；窗口列表可中途变化（SA-09 第二道）。
 * 时钟桩只暴露 now（区块只读 Date.now），IIFE 启动清理在 runInContext 时即执行。 */
function makeEnv(opts = {}) {
  const mkWc = (id, flags) => Object.assign({}, flags, { id, isDestroyed: () => !!(flags && flags.destroyed) });
  const state = { clock0: 1700000000000, clock: 1700000000000, created: [], pending: [], deliveries: [], logs: [], windows: [], dir: opts.dir || tmp() };
  for (const id of opts.windowIds || [7]) state.windows.push(mkWc(id));
  const sandbox = {
    JSON, Object, Array, String, Number, Math, Promise, Map, Set, Buffer,
    Date: { now: () => state.clock },
    fs, path, fileURLToPath, process: { pid: 424242, platform: process.platform, resourcesPath: path.join(FX, "resources") },
    randomBytes: (n) => crypto.randomBytes(n),
    setTimeout: (fn, ms) => { const t = { fn, ms, unrefed: false, cleared: false, unref() { t.unrefed = true; } }; state.created.push(t); state.pending.push(t); return t; },
    clearTimeout: (t) => { if (t) t.cleared = true; },
    HERE: state.dir,
    LOG: (...a) => { state.logs.push(a.map((x) => String(x)).join(" ")); },
    deliverPluginRequest: (wc, requestId, result) => {
      state.deliveries.push({ wcId: wc && wc.id, requestId, result: JSON.parse(JSON.stringify(result)) });
      return Promise.resolve(true);
    },
    webContents: { getAllWebContents: () => state.windows },
    isMainWindowState: (wc) => !wc || !wc.notMain,
    isLocalHostPage: (wc) => !wc || !wc.external,
    readCfgCached: () => (opts.cfg !== undefined ? opts.cfg : { session_assets_enabled: true }),
  };
  vm.createContext(sandbox);
  if (!opts.noBlock) vm.runInContext(BLOCK, sandbox);   // 分发测试用 noBlock：桩是 handleAssetsOpenRequest 的唯一定义
  const tick = async () => {
    const t = state.pending.shift();
    assert.ok(t, "无在途定时器可驱动");
    t.fn();
    await new Promise((r) => setImmediate(r));
  };
  return {
    state, sandbox, mkWc,
    wc: state.windows[0],
    call: (req, wc) => sandbox.handleAssetsOpenRequest(req, wc || state.windows[0]),
    tick,
    tickUntil: async (cond, max = 300) => { for (let i = 0; i < max && !cond(); i++) { state.clock += 50; await tick(); } },
    writeAck: (requestId, body) => fs.writeFileSync(path.join(state.dir, "assets-ack-" + requestId + ".json"), JSON.stringify(body)),
  };
}
const reqFiles = (dir) => fs.readdirSync(dir).filter((n) => REQ_RE.test(n)).sort();
const readReq = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
const brief = (env) => env.state.deliveries.map((d) => ({ requestId: d.requestId, result: d.result }));
const lastDelivery = (env) => env.state.deliveries[env.state.deliveries.length - 1];

/* ---------- 入参校验（分册 §4.2） ---------- */

test("入参校验矩阵：坏形状 / 多余键 / 控制字符 / 代理项 / 超长 → bad_request 且不落盘", async () => {
  const bad = [
    [reqOf("r1", null), "scope 缺失"],
    [reqOf("r2", "x"), "scope 非对象"],
    [reqOf("r3", []), "scope 数组"],
    [reqOf("r4", Object.assign(scopeProject(), { junk: 1 })), "scope 未知键"],
    [reqOf("r5", Object.assign(scopeProject(), { sessionId: "sess_x" })), "项目带 sessionId"],
    [reqOf("r6", Object.assign(scopeProject(), { workspaceKey: "/w" })), "项目带 workspaceKey"],
    [reqOf("r7", { kind: "project", host: "zcode", hostId: "local" }), "项目缺 projectId"],
    [reqOf("r8", scopeProject("")), "projectId 空串"],
    [reqOf("r9", scopeProject("p".repeat(201))), "projectId 超 200"],
    [reqOf("r10", Object.assign(scopeProject(), { projectId: 5 })), "projectId 非字符串"],
    [reqOf("r11", Object.assign(scopeProject(), { kind: "other" })), "kind 枚举外"],
    [reqOf("r12", Object.assign(scopeProject(), { host: "github" })), "host 非 zcode"],
    [reqOf("r13", Object.assign(scopeProject(), { hostId: "remote-1" })), "hostId 非 local"],
    [reqOf("r14", { kind: "project", host: "zcode", projectId: "p" }), "缺 hostId"],
    [reqOf("r15", Object.assign(scopeSession(), { projectId: "p" })), "会话带 projectId"],
    [reqOf("r16", { kind: "session", host: "zcode", hostId: "local", sessionId: "sess_ok" }), "会话缺 workspaceKey"],
    [reqOf("r17", { kind: "session", host: "zcode", hostId: "local", workspaceKey: "/w" }), "会话缺 sessionId"],
    [reqOf("r18", Object.assign(scopeSession(), { sessionId: "bad-id" })), "sessionId 形状外"],
    [reqOf("r19", Object.assign(scopeSession(), { sessionId: "sess_" + "a".repeat(121) })), "sessionId 超 120"],
    [reqOf("r20", Object.assign(scopeSession(), { workspaceKey: "w".repeat(4097) })), "workspaceKey 超 4096"],
    [reqOf("r21", Object.assign(scopeSession(), { workspaceKey: "" })), "workspaceKey 空串"],
    [reqOf("r22", scopeProject("a\u0000b")), "控制字符 NUL"],
    [reqOf("r23", scopeProject("a\u001fb")), "控制字符 U+001F"],
    [reqOf("r24", scopeProject("a\u007fb")), "控制字符 DEL"],
    [reqOf("r25", scopeProject("a\ud83db")), "孤立代理项"],
    [reqOf("r26", Object.assign(scopeSession(), { junk: "x" })), "会话未知键"],
    [Object.assign(reqOf("r27", scopeProject()), { enabled: true }), "请求对象多余顶层键"],
    [reqOf("r28", Object.assign(scopeSession(), { workspaceKey: "水".repeat(700) })), "workspaceKey 序列化超 2KiB"],
  ];
  for (const [req, note] of bad) {
    const env = makeEnv({});
    await env.call(req);
    assert.deepEqual(brief(env), [{ requestId: req.requestId, result: { ok: false, status: "bad_request", reason: "invalid_input" } }], note);
    assert.equal(reqFiles(env.state.dir).length, 0, note + "：不落盘");
  }
});

test("合法 project / session scope 落盘进入等待（对照组）", async () => {
  for (const [tag, scope] of [["p1", scopeProject()], ["p2", scopeSession()]]) {
    const env = makeEnv({});
    const pending = env.call(reqOf(tag, scope));
    await env.tick();
    assert.equal(reqFiles(env.state.dir).length, 1, tag + " 落盘");
    const [name] = reqFiles(env.state.dir);
    const body = readReq(env.state.dir, name);
    env.writeAck(body.requestId, { v: 1, requestId: body.requestId, state: "superseded", at: 1 });
    await env.tick();
    await pending;
    assert.deepEqual(lastDelivery(env).result, { ok: false, status: "superseded" }, tag + " 对照回执");
  }
});

/* ---------- 开关（总纲 SA-12 / 分册 §2.1） ---------- */

test("开关未开 → unavailable/disabled 且不落盘；严格 true 才放行", async () => {
  for (const [cfg, note] of [
    [{}, "缺省"],
    [{ session_assets_enabled: false }, "显式 false"],
    [{ session_assets_enabled: "yes" }, "非布尔真值"],
    [{ session_assets_enabled: 1 }, "数字 1"],
  ]) {
    const env = makeEnv({ cfg });
    await env.call(reqOf("d1", scopeProject()));
    assert.deepEqual(brief(env), [{ requestId: "d1", result: { ok: false, status: "unavailable", reason: "disabled" } }], note);
    assert.equal(reqFiles(env.state.dir).length, 0, note + "：不落盘");
  }
  /* 关闭态不清理运行目录（§2.2）：比手动时钟早 61 秒的过期应答，开关关着处理 assets-open 后原样留着，
   * 开关开着才在处理时顺带清掉（§4.5） */
  const old = new Date(1700000000000 - 61000);
  const off = makeEnv({ cfg: { session_assets_enabled: false } });
  const offAck = path.join(off.state.dir, "assets-ack-" + hex32(41) + ".json");
  fs.writeFileSync(offAck, "{}");
  fs.utimesSync(offAck, old, old);
  await off.call(reqOf("d1b", scopeProject()));
  assert.equal(fs.existsSync(offAck), true, "开关未开：不清理运行目录");
  const ok = makeEnv({ cfg: { session_assets_enabled: true } });
  const onAck = path.join(ok.state.dir, "assets-ack-" + hex32(42) + ".json");
  fs.writeFileSync(onAck, "{}");
  fs.utimesSync(onAck, old, old);
  const pending = ok.call(reqOf("d2", scopeProject()));
  assert.equal(fs.existsSync(onAck), false, "开关开着：处理 assets-open 时顺带清掉过期应答");
  await ok.tick();
  assert.equal(reqFiles(ok.state.dir).length, 1, "严格 true 放行并落盘");
  const [name] = reqFiles(ok.state.dir);
  ok.writeAck(readReq(ok.state.dir, name).requestId, { v: 1, requestId: readReq(ok.state.dir, name).requestId, state: "superseded", at: 1 });
  await ok.tick();
  await pending;
});

/* ---------- 窗口计数（总纲 SA-09） ---------- */

test("SA-09 第一道：受信主窗口多于 1 → multi_window 不落盘；非受信窗口不计入", async () => {
  const env = makeEnv({ windowIds: [7, 8] });
  await env.call(reqOf("w1", scopeProject()));
  assert.deepEqual(brief(env), [{ requestId: "w1", result: { ok: false, status: "multi_window" } }]);
  assert.equal(reqFiles(env.state.dir).length, 0, "multi_window 不落盘");
  // 非主窗口状态 / 外部页 / 已销毁的 webContents 不计入
  const env2 = makeEnv({});
  env2.state.windows = [env2.mkWc(7), env2.mkWc(8, { notMain: true }), env2.mkWc(9, { external: true }), env2.mkWc(10, { destroyed: true })];
  const pending = env2.call(reqOf("w2", scopeProject()));
  await env2.tick();
  assert.equal(reqFiles(env2.state.dir).length, 1, "只计受信窗口：恰好 1 个 → 正常落盘");
  const [name] = reqFiles(env2.state.dir);
  env2.writeAck(readReq(env2.state.dir, name).requestId, { v: 1, requestId: readReq(env2.state.dir, name).requestId, state: "superseded", at: 1 });
  await env2.tick();
  await pending;
});

test("SA-09 第二道：应答已就绪但投递前受信窗口变多 → 回 multi_window 并补写撤销请求（scope:null + revokeOf）", async () => {
  const env = makeEnv({});
  const pending = env.call(reqOf("w3", scopeProject()));
  await env.tick();
  const [name] = reqFiles(env.state.dir);
  const body = readReq(env.state.dir, name);
  env.writeAck(body.requestId, { v: 1, requestId: body.requestId, state: "bound", instanceId: UUID, at: env.state.clock });
  env.state.windows.push(env.mkWc(9));   // bound 应答已写出、投递前多开一个受信主窗口
  await env.tick();
  await pending;
  assert.deepEqual(brief(env), [{ requestId: "w3", result: { ok: false, status: "multi_window" } }], "不投递 bound");
  const files = reqFiles(env.state.dir);
  assert.equal(files.length, 2, "撤销请求已补写");
  const revoke = files.map((n) => readReq(env.state.dir, n)).find((b) => b.scope === null);
  assert.ok(revoke, "撤销请求 scope 为 null");
  assert.equal(revoke.revokeOf, body.requestId, "revokeOf 指向本次 requestId");
  assert.notEqual(revoke.requestId, body.requestId, "撤销请求是新的 requestId");
  assert.match(revoke.requestId, /^[0-9a-f]{32}$/);
  assert.ok(BigInt(revoke.seq) > BigInt(body.seq), "撤销请求 seq 单调递增");
  assert.ok(REQ_RE.test("assets-req-" + revoke.seq + "-" + revoke.requestId + ".json"), "撤销请求文件名形状与请求族一致");
  assert.equal(env.state.pending.length, 0, "结算后无在途定时器");
});

/* ---------- 同批归并与分发（分册 §4.1 / §4.3 第 3 步） ---------- */

/* pollPluginRequests 切片 + 真同批归并函数（单独切片，不跑 BLOCK）：分发链真跑。
 * handleAssetsOpenRequest 是注入桩的唯一定义；wc.executeJavaScript 直接回批次数组。 */
const MERGE_SLICE = sliceInject("function assetsMergeBatchRequests(wc, requests) {", "async function handleAssetsOpenRequest(req, wc) {");
function makePollEnv({ handlerStub, batch } = {}) {
  const env = makeEnv({ noBlock: true });
  const wc = {
    id: 7, isDestroyed: () => false,
    getURL: () => HOST_PAGE,
    executeJavaScript: async () => batch || [],
  };
  env.state.windows = [wc];
  env.sandbox.handleAssetsOpenRequest = handlerStub || (() => Promise.resolve());
  vm.runInContext(MERGE_SLICE, env.sandbox);   // 真同批归并函数
  env.sandbox.pluginRequestBusy = false;   // pollPluginRequests 切片的节拍 / 忙碌旗标（usage-detail 分发测试同款桩）
  env.sandbox.pluginUpdater = null;
  vm.runInContext(POLL + "\npollPluginRequests();", env.sandbox);
  return env;
}

test("同批归并：一批多条 assets-open 只有最后一条进入处理，其余立即回 superseded；未知动作兜底不变", async () => {
  const routed = [];
  const env = makePollEnv({
    batch: [
      reqOf("a1", scopeProject()),
      { action: "time-travel", requestId: "u1" },
      reqOf("a2", scopeSession()),
      reqOf("a3", scopeProject("proj-last")),
    ],
    handlerStub: (req) => { routed.push(req.requestId); return Promise.resolve(); },
  });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(routed, ["a3"], "只有最后一条进入 handler");
  const sup = env.state.deliveries.filter((d) => ["a1", "a2"].includes(d.requestId));
  assert.deepEqual(sup.map((d) => d.result), [
    { ok: false, status: "superseded" }, { ok: false, status: "superseded" },
  ], "其余立即回 superseded");
  assert.deepEqual(env.state.deliveries.filter((d) => d.requestId === "u1").map((d) => d.result),
    [{ ok: false, error: "unknown action: time-travel" }], "未知动作兜底不受影响");
});

test("单条 assets-open 照常路由（同批归并的对照组）；分发分支带 .catch 兜底", async () => {
  const routed = [];
  const env = makePollEnv({
    batch: [reqOf("s1", scopeProject())],
    handlerStub: (req) => { routed.push(req.requestId); return Promise.resolve(); },
  });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(routed, ["s1"], "单条照常路由");
  assert.deepEqual(env.state.deliveries, [], "handler 不回执时主进程不代发");
  // handler 拒绝 → .catch 兜底回 unavailable/internal
  const env2 = makePollEnv({
    batch: [reqOf("s2", scopeProject())],
    handlerStub: () => Promise.reject(new Error("boom")),
  });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(env2.state.deliveries.map((d) => [d.requestId, d.result]),
    [["s2", { ok: false, status: "unavailable", reason: "internal" }]], "拒绝被兜底为 unavailable/internal");
});

/* ---------- 同窗在途归并（分册 §4.3 第 3 步） ---------- */

test("同窗在途归并：旧的立即回 superseded 并结束等待，新的继续处理直至 bound", async () => {
  const env = makeEnv({});
  const p1 = env.call(reqOf("m1", scopeProject()));
  await env.tick();
  assert.equal(reqFiles(env.state.dir).length, 1, "第一条已落盘进入等待");
  const p2 = env.call(reqOf("m2", scopeSession()));
  await env.tick();
  assert.deepEqual(brief(env), [{ requestId: "m1", result: { ok: false, status: "superseded" } }], "旧的立即回 superseded");
  assert.equal(reqFiles(env.state.dir).length, 2, "新的照常落盘");
  const second = reqFiles(env.state.dir).map((n) => readReq(env.state.dir, n)).find((b) => b.scope.kind === "session");
  env.writeAck(second.requestId, { v: 1, requestId: second.requestId, state: "bound", instanceId: UUID, at: 1 });
  await env.tick();
  await p1; await p2;
  assert.deepEqual(brief(env), [
    { requestId: "m1", result: { ok: false, status: "superseded" } },
    { requestId: "m2", result: { ok: true, status: "bound", instanceId: UUID } },
  ], "被归并的旧请求只回一次 superseded；新请求照常 bound");
  assert.equal(env.state.pending.length, 0, "两条等待循环都已结束");
});

/* ---------- 容量（分册 §4.3 第 4 步） ---------- */

function fillRequests(dir, count, env, { expired = 0, acked = 0 } = {}) {
  for (let i = 0; i < count; i++) {
    const stale = i < expired;
    const hasAck = i >= expired && i < expired + acked;
    fs.writeFileSync(path.join(dir, "assets-req-" + seq12(1000 + i) + "-" + hex32(i) + ".json"),
      JSON.stringify({ v: 1, requestId: hex32(i), seq: seq12(1000 + i), createdAt: stale ? env.state.clock - 20000 : env.state.clock, ttlMs: 15000 }));
    if (hasAck) fs.writeFileSync(path.join(dir, "assets-ack-" + hex32(i) + ".json"), JSON.stringify({ v: 1, requestId: hex32(i), state: "bound", instanceId: UUID }));
  }
}

test("容量满（32）且全部未过期无应答 → busy、无新文件、未过期的不逐出", async () => {
  const env = makeEnv({});
  fillRequests(env.state.dir, 32, env);
  await env.call(reqOf("c1", scopeProject()));
  assert.deepEqual(brief(env), [{ requestId: "c1", result: { ok: false, status: "busy" } }]);
  assert.equal(reqFiles(env.state.dir).length, 32, "未过期且无应答的请求不逐出");
});

test("容量满但有过期或已有应答的 → 只逐出这些，新请求照常落盘", async () => {
  const env = makeEnv({});
  fillRequests(env.state.dir, 32, env, { expired: 5, acked: 3 });
  const before = new Set(reqFiles(env.state.dir));
  const pending = env.call(reqOf("c2", scopeProject()));
  await env.tick();
  const left = reqFiles(env.state.dir);
  assert.equal(left.length, 25, "逐出 5 个过期 + 3 个已应答，剩 24 个旧 + 1 个新");
  const added = left.filter((n) => !before.has(n));
  assert.equal(added.length, 1, "恰好新增一个请求文件（新请求已落盘）");
  const newBody = readReq(env.state.dir, added[0]);
  assert.deepEqual(newBody.scope, scopeProject(), "新增的正是本次请求");
  env.writeAck(newBody.requestId, { v: 1, requestId: newBody.requestId, state: "superseded", at: 1 });
  await env.tick();
  await pending;
});

/* ---------- 请求文件形状与原子写（分册 §1 / §4.3 第 5 步） ---------- */

test("请求文件形状：requestId 高熵、seq 零填充 12 位单调、windowKey、原子写无临时残留", async () => {
  const env = makeEnv({});
  const p1 = env.call(reqOf("f1", scopeSession()));
  await env.tick();
  let files = reqFiles(env.state.dir);
  assert.equal(files.length, 1);
  assert.equal(files[0], "assets-req-000000000001-" + readReq(env.state.dir, files[0]).requestId + ".json", "文件名 = assets-req-<seq>-<requestId>.json");
  const body = readReq(env.state.dir, files[0]);
  assert.deepEqual(Object.keys(body), ["v", "requestId", "seq", "createdAt", "ttlMs", "windowKey", "scope"], "内容形状逐字照规格");
  assert.equal(body.v, 1);
  assert.match(body.requestId, /^[0-9a-f]{32}$/);
  assert.equal(body.seq, "000000000001");
  assert.equal(body.ttlMs, 15000);
  assert.equal(body.windowKey, "7", "windowKey = String(wc.id)");
  assert.deepEqual(body.scope, scopeSession());
  let all = fs.readdirSync(env.state.dir);
  assert.equal(all.filter((n) => n.indexOf(".assets-req.tmp") === 0).length, 0, "原子写完成无临时文件残留");
  assert.equal(all.filter((n) => n.startsWith("assets-req-") && !REQ_RE.test(n)).length, 0, "请求族文件全部匹配文件名正则");
  env.writeAck(body.requestId, { v: 1, requestId: body.requestId, state: "superseded", at: 1 });
  await env.tick();
  await p1;
  const p2 = env.call(reqOf("f2", scopeProject()));
  await env.tick();
  files = reqFiles(env.state.dir);
  const seqs = files.map((n) => readReq(env.state.dir, n).seq);
  assert.deepEqual(seqs.sort(), ["000000000001", "000000000002"], "seq 主进程内存单调递增、零填充 12 位");
  const ids = files.map((n) => readReq(env.state.dir, n).requestId);
  assert.notEqual(ids[0], ids[1], "requestId 不重复");
  const [n2] = files.slice(-1);
  env.writeAck(readReq(env.state.dir, n2).requestId, { v: 1, requestId: readReq(env.state.dir, n2).requestId, state: "superseded", at: 1 });
  await env.tick();
  await p2;
});

/* ---------- 应答校验与有界等待（分册 §4.3 第 6 步 / §4.4） ---------- */

test("bound / failed / superseded 应答 → 规范回执；应答读到即删", async () => {
  const cases = [
    [{ v: 1, requestId: "ECHO", state: "bound", instanceId: UUID, at: 1 }, { ok: true, status: "bound", instanceId: UUID }],
    [{ v: 1, requestId: "ECHO", state: "failed", error: "scope_mismatch", at: 1 }, { ok: false, status: "failed", reason: "scope_mismatch" }],
    [{ v: 1, requestId: "ECHO", state: "superseded", at: 1 }, { ok: false, status: "superseded" }],
  ];
  for (const [ackBody, expect] of cases) {
    const env = makeEnv({});
    const pending = env.call(reqOf("k1", scopeProject()));
    await env.tick();
    const [name] = reqFiles(env.state.dir);
    const rid = readReq(env.state.dir, name).requestId;
    env.writeAck(rid, JSON.parse(JSON.stringify(ackBody).replace('"ECHO"', JSON.stringify(rid))));
    await env.tick();
    await pending;
    assert.deepEqual(lastDelivery(env).result, expect, JSON.stringify(ackBody.state));
    const ackPath = path.join(env.state.dir, "assets-ack-" + rid + ".json");
    assert.throws(() => fs.statSync(ackPath), "应答读到即删");
    assert.equal(env.state.pending.length, 0);
  }
});

test("畸形应答按没有应答处理：忽略直到超时，不删、不把畸形内容回给渲染端", async () => {
  const badAcks = [
    { v: 2, requestId: "ECHO", state: "bound", instanceId: UUID },
    { v: 1, requestId: "other", state: "bound", instanceId: UUID },
    { v: 1, requestId: "ECHO", state: "pending" },
    { v: 1, requestId: "ECHO", state: "bound" },
    { v: 1, requestId: "ECHO", state: "bound", instanceId: "not-a-uuid" },
    { v: 1, requestId: "ECHO", state: "failed" },
    { v: 1, requestId: "ECHO", state: "failed", error: "made_up_error" },
    { v: 1, requestId: "ECHO", state: "failed", error: 42 },
    ["not", "an", "object"],
  ];
  for (const ackBody of badAcks) {
    const env = makeEnv({});
    const pending = env.call(reqOf("b1", scopeProject()));
    await env.tick();
    const [name] = reqFiles(env.state.dir);
    const rid = readReq(env.state.dir, name).requestId;
    const written = JSON.parse(JSON.stringify(ackBody).replace(/"ECHO"/g, JSON.stringify(rid)));
    env.writeAck(rid, written);
    await env.tickUntil(() => env.state.deliveries.length > 0);
    await pending;
    assert.deepEqual(lastDelivery(env).result, { ok: false, status: "timeout" }, "畸形应答 " + JSON.stringify(ackBody).slice(0, 40) + " → timeout");
    assert.ok(fs.existsSync(path.join(env.state.dir, "assets-ack-" + rid + ".json")), "畸形应答不删（由过期清理收口）");
    assert.deepEqual(env.state.deliveries.map((d) => d.result.status), ["timeout"], "畸形内容不回给渲染端");
    assert.equal(env.state.pending.length, 0);
  }
});

test("等不到应答 → timeout；到期判定前每拍都有同步读取兜底", async () => {
  const env = makeEnv({});
  const pending = env.call(reqOf("t0", scopeProject()));
  await env.tick();
  const [name] = reqFiles(env.state.dir);
  const createdAt = readReq(env.state.dir, name).createdAt;
  assert.equal(createdAt, env.state.clock, "createdAt 取落盘时刻");
  await env.tickUntil(() => env.state.deliveries.length > 0);
  await pending;
  assert.deepEqual(lastDelivery(env).result, { ok: false, status: "timeout" });
  assert.ok(env.state.clock >= createdAt + 5000, "等待不超过有界上限（沙箱时钟走过 ≥5s）");
});

/* ---------- 定时器不泄漏 ---------- */

test("定时器不泄漏：短轮询定时器全部 unref；两条结算路径（timeout / 应答）后均无在途残留", async () => {
  const env = makeEnv({});
  const pending = env.call(reqOf("z1", scopeProject()));
  await env.tick();
  assert.ok(env.state.created.length >= 1, "等待期间有短轮询定时器");
  assert.ok(env.state.created.every((t) => t.unrefed), "全部 unref");
  await env.tickUntil(() => env.state.deliveries.length > 0);
  await pending;
  assert.equal(env.state.pending.length, 0, "timeout 结算后无在途短轮询定时器");
  // 应答结算路径同样无残留
  const env2 = makeEnv({});
  const p2 = env2.call(reqOf("z2", scopeProject()));
  await env2.tick();
  const [name2] = reqFiles(env2.state.dir);
  env2.writeAck(readReq(env2.state.dir, name2).requestId, { v: 1, requestId: readReq(env2.state.dir, name2).requestId, state: "superseded", at: 1 });
  await env2.tick();
  await p2;
  assert.equal(env2.state.pending.length, 0, "应答结算后无在途短轮询定时器");
  assert.ok(env2.state.created.every((t) => t.unrefed));
});

/* ---------- 日志（分册 §4.5） ---------- */

test("日志只记 requestId 与状态码：scope 字段值（工作目录 / 会话 id / 项目 id）与 instanceId 不进日志", async () => {
  const env = makeEnv({});
  const scope = { kind: "session", host: "zcode", hostId: "local", sessionId: "sess_secret123", workspaceKey: "/Users/someone/secret-project" };
  const pending = env.call(reqOf("l1", scope));
  await env.tick();
  const [name] = reqFiles(env.state.dir);
  const body = readReq(env.state.dir, name);
  env.writeAck(body.requestId, { v: 1, requestId: body.requestId, state: "bound", instanceId: UUID, at: 1 });
  await env.tick();
  await pending;
  const joined = env.state.logs.join("\n");
  assert.ok(joined.length > 0, "有日志");
  assert.ok(joined.includes(body.requestId), "日志记主进程 requestId");
  assert.ok(!joined.includes("secret-project"), "workspaceKey（本机就是工作目录路径）不进日志");
  assert.ok(!joined.includes("sess_secret123"), "sessionId 不进日志");
  assert.ok(!joined.includes("proj-1") && !joined.includes(UUID), "projectId 与 instanceId 不进日志");
});

/* ---------- 启动清理（分册 §4.5） ---------- */

test("启动清理：上一代四族文件全部删除，其它文件不碰", () => {
  const dir = tmp();
  const families = [
    "assets-req-" + seq12(1) + "-" + hex32(1) + ".json",
    "assets-ack-" + hex32(2) + ".json",
    "assets-ticket-" + hex32(3) + ".json",
    "assets-result-" + hex32(4) + ".json",
  ];
  for (const n of families) fs.writeFileSync(path.join(dir, n), "{}");
  for (const n of ["ext-status.json", "market-config.json", ".assets-req.tmp.other"]) fs.writeFileSync(path.join(dir, n), "{}");
  makeEnv({ dir });   // 切片求值即执行启动清理 IIFE
  assert.deepEqual(fs.readdirSync(dir).sort(), [".assets-req.tmp.other", "ext-status.json", "market-config.json"], "四族删光、无关文件保留");
});

/* ---------- 状态帧 sessionAssets（分册 §2.3） ---------- */

test("状态帧 sessionAssets：三键形状、enabled 随开关、extension 随 ext-status 真值；缺 assetsExtensionCaps 的沙箱为 false", () => {
  const pushed = [];
  const base = {
    wc: { isDestroyed: () => false, executeJavaScript: (js) => { pushed.push(js); return Promise.resolve(); } },
    isMainWindowState: () => true, isLocalHostPage: () => true,
    readCfgCached: () => ({}), pythonArgv: () => ({ exe: "python3", pre: [], source: "stub", epoch: 0 }), quotaEnabled: () => true, resetBadgeEnabled: () => true, enhanceEnabled: () => true,
    suggestEnabled: () => true, insightsEntryEnabled: () => true, healSecondJumpEnabled: () => false,
    enhanceProviderView: () => ({ available: false, version: 1, revision: 0, mode: "default", keyConfigured: false }),
    enhanceContextView: () => ({ capability: 0, readable: true, enabled: false, turns: 3, maxChars: 12000, allowFallback: false, revision: "0000000000000000", grantCount: 0 }),
    mobileEnabled: () => false, quotaClient: null, enginePatcher: null,
    quotaDetailPrefs: () => ({ tool: true, mcp: false, local: true }),
    app: { getVersion: () => "4.1.2" },
  };
  const runPush = (extra) => {
    const before = pushed.length;
    vm.runInNewContext(PUSH + "\npushPluginState(wc, { supported: true });", Object.assign({}, base, extra));
    const js = pushed[pushed.length - 1];
    assert.ok(pushed.length > before, "状态帧已推送");
    return JSON.parse(js.slice(js.indexOf("(") + 1, -1));
  };
  const allOn = runPush({ readCfgCached: () => ({ session_assets_enabled: true }), assetsExtensionCaps: () => true });
  assert.deepEqual(Object.keys(allOn.sessionAssets).sort(), ["bridge", "enabled", "extension"], "三键形状固定");
  assert.deepEqual(allOn.sessionAssets, { enabled: true, bridge: true, extension: true }, "三者全真");
  assert.deepEqual(runPush({ assetsExtensionCaps: () => true }).sessionAssets, { enabled: false, bridge: true, extension: true }, "开关缺省按关闭");
  assert.deepEqual(runPush({ readCfgCached: () => ({ session_assets_enabled: true }), assetsExtensionCaps: () => false }).sessionAssets,
    { enabled: true, bridge: true, extension: false }, "extension 为 false 时不注入入口");
  const noCapsFn = runPush({ readCfgCached: () => ({ session_assets_enabled: true }) });
  assert.equal(noCapsFn.sessionAssets.extension, false, "沙箱没有 assetsExtensionCaps（typeof 守卫）→ false");
});

test("assetsExtensionCaps 真函数：sessionAssets 严格 true 且 ext-status.json 新鲜；过期 / 缺键 / 缺文件 / 非布尔为 false", () => {
  const env = makeEnv({});
  const stPath = () => path.join(env.state.dir, "ext-status.json");
  assert.equal(env.sandbox.assetsExtensionCaps(), false, "缺文件为 false");
  fs.writeFileSync(stPath(), JSON.stringify({ ts: env.state.clock0, sessionAssets: true, openSession: true }));
  assert.equal(env.sandbox.assetsExtensionCaps(), true, "新鲜且显式 true");
  fs.writeFileSync(stPath(), JSON.stringify({ ts: env.state.clock0 - 61000, sessionAssets: true }));
  assert.equal(env.sandbox.assetsExtensionCaps(), false, "早于启动 60 秒 → 过期");
  fs.writeFileSync(stPath(), JSON.stringify({ ts: env.state.clock0 - 59000, sessionAssets: true }));
  assert.equal(env.sandbox.assetsExtensionCaps(), true, "启动前 60 秒内的窗口仍算新鲜（quotaDetailLocateCaps 同款）");
  fs.writeFileSync(stPath(), JSON.stringify({ ts: env.state.clock0, openSession: true }));
  assert.equal(env.sandbox.assetsExtensionCaps(), false, "缺 sessionAssets 键");
  fs.writeFileSync(stPath(), JSON.stringify({ ts: env.state.clock0, sessionAssets: "yes" }));
  assert.equal(env.sandbox.assetsExtensionCaps(), false, "非严格 true");
});

/* ---------- 能力帧刷新点（分册 §2.3） ---------- */

/* hotTickBody + assets 区块真函数切片：手动节拍；ext-status.json 落在真临时目录；stat 与推帧记数 */
function makeHotEnv(cfg) {
  const dir = tmp();
  const state = { pushes: 0, stats: 0, hotCalls: 0, cfg };
  const realStat = fs.statSync;
  const sandbox = {
    fs: Object.assign({}, fs, {
      statSync: (p, ...rest) => { if (String(p).endsWith("ext-status.json")) state.stats += 1; return realStat(p, ...rest); },
    }),
    path,
    HERE: dir, ZUSAGE: path.join(dir, "zusage.py"),
    readCfgCached: () => state.cfg,
    residentAllowed: () => true, stopResident: () => {}, syncMainCadence: () => {}, mainPaused: () => false,
    pumpSync: () => {},   // zusage.py / token_pricing.py 热重启检查：实现在常驻查询泵域，本用例不涉及
    consumeAsarSwapRequest: () => {},   // v684：换名消费器挂进 hotTickBody，本用例不涉及（独立契约测试 inject-asar-swap）
    hotReloadIfChanged: () => { state.hotCalls += 1; }, hotReloadMainModules: () => {},
    LOG: () => {},
    broadcastPluginState: () => { state.pushes += 1; },
  };
  vm.createContext(sandbox);
  vm.runInContext(BLOCK + "\n" + HOT, sandbox);
  return {
    state, sandbox, dir,
    tick: () => sandbox.hotTickBody(),
    setStatus: (body) => fs.writeFileSync(path.join(dir, "ext-status.json"), JSON.stringify(body)),
  };
}

test("能力帧刷新点：开关关着零足迹；打开即推一帧；ext-status.json 变化才再推；关闭再推一帧后归零", () => {
  const env = makeHotEnv({});
  for (let i = 0; i < 5; i++) env.tick();
  assert.equal(env.state.stats, 0, "开关关闭且从未打开：不 stat ext-status.json");
  assert.equal(env.state.pushes, 0, "也不推帧");
  // 运行期打开开关：下一拍即推一帧（此刻扩展进程可能还没写状态文件）
  env.state.cfg = { session_assets_enabled: true };
  env.tick();
  assert.equal(env.state.pushes, 1, "开关打开 → 补推一帧");
  env.tick();
  env.tick();
  assert.equal(env.state.pushes, 1, "没有变化不重复推");
  assert.equal(env.state.stats, 3, "开着的每一拍 stat 一次");
  env.setStatus({ v: 1, sessionAssets: false, ts: 1 });
  env.tick();
  assert.equal(env.state.pushes, 2, "扩展进程写出状态文件 → 推一帧");
  env.tick();
  assert.equal(env.state.pushes, 2);
  env.setStatus({ v: 1, sessionAssets: true, ts: 2, openSession: true });   // mtime 与大小都变
  env.tick();
  assert.equal(env.state.pushes, 3, "扩展激活（sessionAssets 变真）→ 推一帧，渲染端据此注入入口");
  env.tick();
  assert.equal(env.state.pushes, 3);
  // 运行期关闭：补推一帧让渲染端摘掉入口，此后不再 stat
  env.state.cfg = { session_assets_enabled: false };
  const statsBefore = env.state.stats;
  env.tick();
  assert.equal(env.state.pushes, 4, "开关关闭 → 推一帧");
  env.tick();
  env.tick();
  assert.equal(env.state.pushes, 4);
  assert.equal(env.state.stats, statsBefore + 1, "关闭后只再 stat 这一次，随后零足迹");
  // 再打开：文件没变也推（开关本身变了）
  env.state.cfg = { session_assets_enabled: true };
  env.tick();
  assert.equal(env.state.pushes, 5, "再次打开 → 推一帧");
  // 状态文件被删（例如换了运行目录）再出现：各推一帧
  fs.unlinkSync(path.join(env.dir, "ext-status.json"));
  env.tick();
  assert.equal(env.state.pushes, 6, "状态文件消失 → 推一帧");
  env.setStatus({ v: 1, sessionAssets: true, ts: 3 });
  env.tick();
  assert.equal(env.state.pushes, 7, "状态文件重新出现 → 推一帧");
});

test("能力帧刷新点：hot_reload:false 或全部窗口隐藏时照样刷新；非布尔真值与缺席 cfg 都不算打开", () => {
  const env = makeHotEnv({ session_assets_enabled: true, hot_reload: false });
  env.tick();
  assert.equal(env.state.pushes, 1, "hot_reload:false 不影响刷新点");
  assert.equal(env.state.hotCalls, 0, "热更本身仍被门控");
  env.sandbox.mainPaused = () => true;
  env.setStatus({ v: 1, sessionAssets: true, ts: 9 });
  env.tick();
  assert.equal(env.state.pushes, 2, "窗口全部隐藏时照样刷新（变化才推）");
  const truthy = makeHotEnv({ session_assets_enabled: "yes" });
  truthy.tick();
  truthy.tick();
  assert.equal(truthy.state.pushes, 0, "非布尔真值按关闭");
  assert.equal(truthy.state.stats, 0);
  // readCfgCached() 在真实代码里恒返回对象（缺文件给默认壳），hotTickBody 不会拿到 null；
  // 刷新点自身对缺席 / 非对象 cfg 也按关闭处理（不 stat、不推、不抛）
  const none = makeHotEnv({});
  assert.doesNotThrow(() => none.sandbox.assetsFrameRefresh(null));
  assert.doesNotThrow(() => none.sandbox.assetsFrameRefresh("yes"));
  assert.equal(none.state.pushes, 0, "cfg 缺席按关闭");
  assert.equal(none.state.stats, 0);
});

test("冷接线静态守卫：刷新点挂在 hotTickBody 里、带 typeof 守卫、早于热更门控；assets 区块不新增定时器", () => {
  const at = HOT.indexOf("assetsFrameRefresh(cfg)");
  assert.ok(at > 0, "hotTickBody 调用刷新点");
  assert.ok(HOT.indexOf('typeof assetsFrameRefresh === "function"') > 0, "typeof 守卫（切片测试沙箱里没有它）");
  assert.ok(at < HOT.indexOf("cfg.hot_reload === false || mainPaused(cfg)"), "早于热更 / 隐藏门控");
  assert.equal(/setInterval\(/.test(BLOCK), false, "assets 区块不新增定时器");
  assert.ok(BLOCK.indexOf("function assetsFrameRefresh(cfg) {") > 0);
});

/* ---------- 静态结构守卫 ---------- */

test("冷接线静态守卫：无新增 require 依赖；日志不带凭据样式字段；常量与文件名族逐字在场", () => {
  assert.equal(/LOG\([^)]*(token|authorization|secret|password)/i.test(BLOCK), false, "日志不得带凭据样式字段");
  const required = [...BLOCK.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]);
  assert.deepEqual(required, [], "assets 冷接线零新增依赖（同进程纯文件协议）");
  for (const literal of [
    "assets-req-", "assets-ack-", "assets-ticket-", "assets-result-",
    "/^assets-req-(\\d{12})-([0-9a-f]{32})\\.json$/",
    'session_assets_enabled !== true', "revokeOf",
  ]) {
    assert.ok(BLOCK.includes(literal), "区块含字面量: " + literal);
  }
  assert.ok(POLL.includes('req.action === "assets-open" && typeof req.requestId === "string"'), "分发分支精确匹配 action 与 requestId");
  assert.ok(POLL.includes("handleAssetsOpenRequest(req, wc).catch"), "分发分支带 .catch 兜底");
});
