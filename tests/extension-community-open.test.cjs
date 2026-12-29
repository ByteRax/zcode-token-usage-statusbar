"use strict";
/* tests/extension-community-open.test.cjs —— 社区讨论打开链扩展侧（T019／T020）：extension-community.cjs 对 community-req-* 的消费
 * 与 community-ack-* 应答，以及 extension-main.cjs 的分派接线（`views.open("community", "app")` 字面直写、经 deps.openView 注入）。
 * 夹具：临时运行目录真写真读；假宿主 ctx；onRuntimeDirEvent 捕获订阅者；openView 可编程（成功／按错误码拒绝／挂起）。
 * 锁定：只认请求文件族、形状与有效期校验、成功失败都回 ACK、已就绪实例折叠 ready 位、单飞、有界去重表、
 * 退订与资源释放、入口侧 app 作用域且绝不落入 context／session／grant、零新增 fs.watch／周期定时器。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");

const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const { createCommunityMount } = require(path.join(PLUGIN, "extension-community.cjs"));
const REQ_RE = /^community-req-(\d{12})-([0-9a-f]{32})\.json$/;
const HEX32 = /^[0-9a-f]{32}$/;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-open-"));
const until = async (fn, ms = 15000) => {   /* 缺省时限放宽到请求 TTL（15s）：满载全量检查下 4s 曾不够（2026-12-29 第二轮全量 4037ms 超时），隔离恒绿；只多等不改语义 */ const deadline = Date.now() + ms; for (;;) { if (fn()) return; if (Date.now() > deadline) throw new Error("until: 条件在时限内未满足"); await new Promise((r) => setTimeout(r, 10)); } };

function rid(i) { return i.toString(16).padStart(32, "0"); }
function writeReq(dir, requestId, over) {
  const body = Object.assign({ v: 1, requestId, seq: "000000000001", createdAt: Date.now(), ttlMs: 15000, windowKey: "7", overlayRequestId: "ov-1", viewId: "community" }, over || {});
  const name = "community-req-000000000001-" + requestId + ".json";
  fs.writeFileSync(path.join(dir, name), JSON.stringify(body), "utf8");
  return name;
}
const acks = (dir) => fs.readdirSync(dir).filter((n) => /^community-ack-[0-9a-f]{32}\.json$/.test(n));
const reqs = (dir) => fs.readdirSync(dir).filter((n) => REQ_RE.test(n));

function makeMount(opts) {
  const o = opts || {};
  const dir = o.dir || tmp();
  const listeners = new Set();
  const state = { opens: 0, registrations: 0, disposed: 0 };
  const ctx = {
    extension: { id: "p", path: PLUGIN, dataPath: fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-open-data-")) },
    log: { info() {}, warn() {}, error() {} },
    views: { register(id, def) { state.def = def; state.registrations += 1; return { dispose() { state.disposed += 1; } }; }, async open() {} },
  };
  const deps = {
    runtimeDir: dir,
    onRuntimeDirEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    openView: Object.prototype.hasOwnProperty.call(o, "openView") ? o.openView : (async () => { state.opens += 1; }),
  };
  const mount = createCommunityMount(ctx, deps);
  return { mount, dir, listeners, state, deps, emit: (name) => { for (const l of [...listeners]) l(name); } };
}

test("合规请求：openView 恰一次（无参数）→ ACK ok:true ready:false → 请求文件删除", async () => {
  const env = makeMount();
  await env.mount.activate();
  assert.equal(env.listeners.size, 1, "激活订阅一次");
  writeReq(env.dir, rid(1));
  env.emit("community-req-000000000001-" + rid(1) + ".json");
  await until(() => acks(env.dir).length === 1);
  const ack = JSON.parse(fs.readFileSync(path.join(env.dir, "community-ack-" + rid(1) + ".json"), "utf8"));
  assert.equal(ack.v, 1);
  assert.equal(ack.requestId, rid(1));
  assert.equal(ack.ok, true);
  assert.equal(ack.ready, false, "新实例：ready 尚未报告");
  assert.equal(typeof ack.ts, "number");
  assert.equal(env.state.opens, 1);
  assert.equal(reqs(env.dir).length, 0, "请求文件删除");
  assert.equal(fs.readdirSync(env.dir).some((n) => n.indexOf(".community-ack.tmp.") === 0), false, "无临时文件残留");
  env.mount.deactivate();
});

test("已就绪活实例：ACK 折叠 ready:true（ready 早于 opened）", async () => {
  const env = makeMount();
  await env.mount.activate();
  const view = { onDidClose() {} };
  env.state.def.onDidOpen(view);
  await env.state.def.tools.community_ready.run({ ready: true }, { view });
  writeReq(env.dir, rid(2));
  env.emit("");
  await until(() => acks(env.dir).length === 1);
  const ack = JSON.parse(fs.readFileSync(path.join(env.dir, "community-ack-" + rid(2) + ".json"), "utf8"));
  assert.deepEqual({ ok: ack.ok, ready: ack.ready }, { ok: true, ready: true });
});

test("打开失败：宿主错误码原样回 ACK；无码异常 → open_failed；模块未激活／无 openView → disposed", async () => {
  const env = makeMount({ openView: async () => { const e = new Error("no window"); e.code = "host-unavailable"; throw e; } });
  await env.mount.activate();
  writeReq(env.dir, rid(3));
  env.emit("");
  await until(() => acks(env.dir).length === 1);
  let ack = JSON.parse(fs.readFileSync(path.join(env.dir, "community-ack-" + rid(3) + ".json"), "utf8"));
  assert.deepEqual({ ok: ack.ok, error: ack.error, ready: ack.ready }, { ok: false, error: "host-unavailable", ready: false });

  const env2 = makeMount({ openView: async () => { throw new Error("boom"); } });
  await env2.mount.activate();
  writeReq(env2.dir, rid(4));
  env2.emit("");
  await until(() => acks(env2.dir).length === 1);
  ack = JSON.parse(fs.readFileSync(path.join(env2.dir, "community-ack-" + rid(4) + ".json"), "utf8"));
  assert.deepEqual({ ok: ack.ok, error: ack.error }, { ok: false, error: "open_failed" });
  assert.equal(String(ack.message), "undefined", "异常原文不进应答");

  const env3 = makeMount({ openView: undefined });
  await env3.mount.activate();
  writeReq(env3.dir, rid(5));
  env3.emit("");
  await until(() => acks(env3.dir).length === 1);
  ack = JSON.parse(fs.readFileSync(path.join(env3.dir, "community-ack-" + rid(5) + ".json"), "utf8"));
  assert.deepEqual({ ok: ack.ok, error: ack.error }, { ok: false, error: "disposed" });
});

test("过期／畸形／错 ID／错 viewId 的请求：不派发、不回执、文件删除", async () => {
  const env = makeMount();
  await env.mount.activate();
  const now = Date.now();
  writeReq(env.dir, rid(6), { createdAt: now - 16000 });                                      // 过期
  const bad = "community-req-000000000002-" + rid(7) + ".json";
  fs.writeFileSync(path.join(env.dir, bad), "{not json", "utf8");                              // 坏 JSON
  writeReq(env.dir, rid(8), { requestId: rid(99) });                                           // requestId 与文件名不符
  writeReq(env.dir, rid(9), { viewId: "context" });                                            // viewId 不是 community
  writeReq(env.dir, rid(10), { ttlMs: 999999 });                                               // ttl 超上限
  env.emit("");
  await until(() => reqs(env.dir).length === 0);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(env.state.opens, 0, "一个都不派发");
  assert.equal(acks(env.dir).length, 0, "一个都不回执");
});

test("有效期边界（T019 复核变异 a 的缺口）：恰好 ttlMs 仍派发、多 1ms 过期；ttlMs 上限 16000（含）合规、16001 不合规", async () => {
  /* 冻结 Date.now 让边界可判定：模块按 Date.now() - createdAt <= ttlMs 判新鲜，ttl 上限按 ttlMs <= 15000＋1000 余量。 */
  const env = makeMount();
  await env.mount.activate();
  const T = 1766800000000;
  const realNow = Date.now;
  Date.now = () => T;
  try {
    writeReq(env.dir, rid(61), { createdAt: T - 15000 });                 // 恰好 ttlMs：仍有效
    writeReq(env.dir, rid(62), { createdAt: T - 15001 });                 // 多 1ms：过期
    writeReq(env.dir, rid(63), { createdAt: T - 15900, ttlMs: 16000 });   // ttl 上限（含余量）：合规
    writeReq(env.dir, rid(64), { createdAt: T - 100, ttlMs: 16001 });     // 超上限 1：不合规
    env.emit("");
    await until(() => reqs(env.dir).length === 0);
    await new Promise((r) => setTimeout(r, 30));
    const names = acks(env.dir).map((n) => n.slice("community-ack-".length, -5)).sort();
    assert.deepEqual(names, [rid(61), rid(63)], "恰好有效期的与上限内的各回一次 ACK；过期与超上限的不回执");
    assert.equal(env.state.opens, 2);
  } finally {
    Date.now = realNow;
    env.mount.deactivate();
  }
});

test("单飞：处理中再次触发不重复打开；同一 requestId 文件重现不重放", async () => {
  let release = null;
  const env = makeMount({ openView: () => new Promise((r) => { release = r; }) });
  await env.mount.activate();
  const name = writeReq(env.dir, rid(11));
  env.emit(name);
  env.emit(name);
  env.emit("");
  await until(() => typeof release === "function");
  /* 请求文件在派发前就被删除并记入去重表：把同名文件再放回去，触发轮询拍也不会第二次打开 */
  fs.writeFileSync(path.join(env.dir, name), JSON.stringify({ v: 1, requestId: rid(11), createdAt: Date.now(), ttlMs: 15000, viewId: "community" }), "utf8");
  env.emit("");
  release();
  await until(() => acks(env.dir).length === 1);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(acks(env.dir).length, 1, "只回一次 ACK");
  assert.equal(reqs(env.dir).length, 1, "重现的文件按去重表跳过（留给主进程容量清扫）");
});

test("无关文件名事件不触发扫描；退订后事件不再到达；再激活重新订阅", async () => {
  const env = makeMount();
  await env.mount.activate();
  writeReq(env.dir, rid(12));
  env.emit("ext-open-request.json");
  env.emit("community-ack-" + rid(1) + ".json");
  env.emit(".community-req.tmp.1.2");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(env.state.opens, 0, "非请求文件名被忽略");
  env.mount.deactivate();
  assert.equal(env.listeners.size, 0, "已退订");
  env.emit("");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(env.state.opens, 0, "停用后事件不生效");
  await env.mount.activate();
  assert.equal(env.listeners.size, 1, "再激活订阅一次");
  await until(() => acks(env.dir).length === 1);
  assert.equal(env.state.opens, 1, "激活即扫一次：停用期间落下的有效请求被处理");
  env.mount.deactivate();
});

test("激活即扫：激活前已在运行目录的有效请求会被处理", async () => {
  const env = makeMount();
  writeReq(env.dir, rid(13));
  await env.mount.activate();
  await until(() => acks(env.dir).length === 1);
  assert.equal(env.state.opens, 1);
});

test("静态守卫：模块不新建 fs.watch／周期定时器；字面 views.open 不在本模块（在入口）", () => {
  const src = fs.readFileSync(path.join(PLUGIN, "extension-community.cjs"), "utf8");
  for (const bad of ["fs.watch(", "setInterval(", "setTimeout(", "eval(", "new Function(", "shell: true", "process.env."]) {
    assert.equal(src.includes(bad), false, "挂载模块不得出现 " + bad);
  }
  assert.equal(/ctx\.views\.open\(/.test(src), false, "打开调用经 deps.openView 注入");
});

/* ---------- T073 深链目标（issue 定位经保留投影与 notify 递给页面；页面 51-deep-link 消费） ---------- */
const STATE_URI_T073 = "ui://zcode-token-usage-statusbar/community/state";
async function stateProj(env) {
  return JSON.parse(await env.state.def.resources[STATE_URI_T073].read());
}
function mountOn(dir, openView) {
  const listeners2 = new Set();
  const state2 = { opens: 0, def: null };
  const ctx2 = {
    extension: { id: "p", path: PLUGIN, dataPath: fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-open-data-")) },
    log: { info() {}, warn() {}, error() {} },
    views: { register(id, def) { state2.def = def; return { dispose() {} }; }, async open() {} },
  };
  const mount2 = createCommunityMount(ctx2, {
    runtimeDir: dir,
    onRuntimeDirEvent(fn) { listeners2.add(fn); return () => listeners2.delete(fn); },
    openView: openView || (async () => { state2.opens += 1; }),
  });
  return { mount: mount2, state: state2, emit: (name) => { for (const l of [...listeners2]) l(name); } };
}

test("T073：请求带合法 issue → openView 后投影带 deepLink 且 notify 活页面恰一次；无 issue 清空目标", async () => {
  const env = makeMount();
  const notified = [];
  const view = { onDidClose() {}, notify(uri) { notified.push(uri); } };
  await env.mount.activate();
  env.state.def.onDidOpen(view);
  writeReq(env.dir, rid(21), { issue: 1234 });
  env.emit("community-req-000000000001-" + rid(21) + ".json");
  await until(() => acks(env.dir).length === 1);
  let raw = await stateProj(env);
  assert.deepEqual({ v: raw.deepLink.v, issue: raw.deepLink.issue, requestId: raw.deepLink.requestId, ts: typeof raw.deepLink.ts },
    { v: 1, issue: 1234, requestId: rid(21), ts: "number" }, "保留投影带 {v:1, issue, requestId, ts}（导航元数据）");
  assert.deepEqual(notified, [STATE_URI_T073], "notify 活页面恰一次且只发状态 uri");

  writeReq(env.dir, rid(22));
  env.emit("community-req-000000000001-" + rid(22) + ".json");
  await until(() => acks(env.dir).length === 2);
  raw = await stateProj(env);
  assert.equal(raw.deepLink, null, "无 issue 的普通打开清空目标（不复活上一次定位）");
  env.mount.deactivate();
});

test("T073：非法 issue（0／负数／小数／字符串／超上限）不进投影且零异常；打开失败也清空；实例无 notify 方法吞错", async () => {
  const env = makeMount();
  await env.mount.activate();
  const silentView = { onDidClose() {} };   // 无 notify：宿主旧形状实例，notify 循环须吞错
  env.state.def.onDidOpen(silentView);
  const bad = [0, -3, 1.5, "9", 2147483648];
  for (let i = 0; i < bad.length; i += 1) {
    /* 逐请求等待：单飞扫描会把扫描期间到达的文件事件交给 10s 轮询兜底（既有设计），连发不等会漏消费 */
    writeReq(env.dir, rid(31 + i), { issue: bad[i] });
    env.emit("community-req-000000000001-" + rid(31 + i) + ".json");
    await until(() => acks(env.dir).length === i + 1);
  }
  const raw = await stateProj(env);
  assert.equal(raw.deepLink, null, "非法 issue 一律不带定位且零异常");

  const dir2 = tmp();
  const env2 = mountOn(dir2, async () => { throw new Error("boom"); });
  await env2.mount.activate();
  writeReq(dir2, rid(40), { issue: 55 });
  env2.emit("community-req-000000000001-" + rid(40) + ".json");
  await until(() => acks(dir2).length === 1);
  const def2 = env2.state.def;
  const raw2 = JSON.parse(await def2.resources[STATE_URI_T073].read());
  assert.equal(raw2.deepLink, null, "打开失败同样不留下定位目标");
  def2.resources[STATE_URI_T073].read().catch(() => {});
  env2.mount.deactivate();
});

/* ---------- 入口侧接线（extension-main.cjs） ---------- */
const requirePlugin = createRequire(path.join(PLUGIN, "extension-main.cjs"));
const RUNTIME = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-open-runtime-"));
process.env.ZUSAGE_PLUGIN_RUNTIME = RUNTIME;
process.on("exit", () => { try { fs.rmSync(RUNTIME, { recursive: true, force: true }); } catch { /* ignore */ } });
const extension = requirePlugin(path.join(PLUGIN, "extension-main.cjs"));

test("入口分派：请求文件 → ctx.views.open('community','app') 恰一次 → ACK 落盘；dispose 后不再消费", { timeout: 15000 }, async () => {
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-open-main-"));
  const opened = [];
  const disposable = () => ({ dispose() {} });
  const ctx = {
    extension: { id: "zcode-token-usage-statusbar", version: "open-test", path: PLUGIN, dataPath },
    log: { info() {}, warn() {}, error() {} },
    slots: { update() {} },
    views: {
      register(id, def) { this[id] = def; return disposable(); },
      async open(id, scope) { opened.push(scope === undefined ? { id } : { id, scope }); },
    },
    commands: { register() { return disposable(); } },
    env: { async get() { return { locale: "zh-CN" }; }, onDidChange() { return disposable(); } },
    workbench: { async visibleSessions() { return []; }, onDidChange() { return disposable(); } },
    context: { async get() { return {}; }, onDidChange() { return disposable(); } },
    sessions: { async openSession() {} },
  };
  let handle = null;
  try {
    handle = await extension.activate(ctx);
    const requestId = "ab".repeat(16);
    fs.writeFileSync(path.join(RUNTIME, "community-req-000000000007-" + requestId + ".json"),
      JSON.stringify({ v: 1, requestId, seq: "000000000007", createdAt: Date.now(), ttlMs: 15000, windowKey: "1", overlayRequestId: "zusage-1-1", viewId: "community" }), "utf8");
    await until(() => fs.existsSync(path.join(RUNTIME, "community-ack-" + requestId + ".json")));
    const ack = JSON.parse(fs.readFileSync(path.join(RUNTIME, "community-ack-" + requestId + ".json"), "utf8"));
    assert.equal(ack.ok, true);
    assert.deepEqual(opened.filter((o) => o.id === "community"), [{ id: "community", scope: "app" }], "app 作用域、恰一次");
    assert.equal(opened.some((o) => o.id === "context" || o.id === "session" || o.id === "grant"), false, "绝不落入 context／session／grant");
    assert.equal(fs.existsSync(path.join(RUNTIME, "community-req-000000000007-" + requestId + ".json")), false);
  } finally {
    if (handle) handle.dispose();
  }
  const late = "cd".repeat(16);
  fs.writeFileSync(path.join(RUNTIME, "community-req-000000000008-" + late + ".json"),
    JSON.stringify({ v: 1, requestId: late, createdAt: Date.now(), ttlMs: 15000, viewId: "community" }), "utf8");
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(fs.existsSync(path.join(RUNTIME, "community-ack-" + late + ".json")), false, "停用后不再消费");
});

test("静态守卫：入口里 views.open('community','app') 字面恰一处；单槽分派白名单不含 community（社区只走专有收件箱）", () => {
  const main = fs.readFileSync(path.join(PLUGIN, "extension-main.cjs"), "utf8");
  assert.equal((main.match(/views\.open\(\s*["']community["']\s*,\s*["']app["']/g) || []).length, 1);
  assert.ok(/createCommunityMount\(ctx, \{ \.\.\.deps, onRuntimeDirEvent, runtimeDir: RUNTIME_DIR, openView: openCommunityView, onPreferencesChanged: communityPreferencesChanged \}\)/.test(main), "入口注入事件流、运行目录、openView 与偏好变化回调（T025：投影重写）");
  const chain = main.match(/const viewId = req\.viewId === "insights"[\s\S]{0,600}?:\s*"";/);
  assert.ok(chain, "找到单槽分派的白名单链");
  assert.equal(chain[0].includes('"community"'), false, "单槽 ext-open-request.json 的分派链不含 community");
});
