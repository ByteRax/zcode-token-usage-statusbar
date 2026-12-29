"use strict";
/* tests/community-pref-sync.test.cjs —— 社区偏好跨进程同步的主进程／扩展侧（T025 主控 lead 部分；
 * specs/community-bridge-contract.md §5.3／§5.4）。不改受保护冷文件 inject-main.cjs：投影经扩展写进 ext-status.json，
 * 由 market-settings 业务域既有的运行目录监听在同一拍推分帧（零新定时器、零新监听），既有请求 market-config-get 的回包
 * 附带投影供浮层启动只读。
 * 两段：① 真实 extension-main.cjs 激活（运行目录指向临时目录）——ext-status.json 带 {sidebarVisible, revision}，
 * 偏好 CAS 写成功后文件重写、冲突不重写、零补丁模式不写；② 域切片直跑——读取形状严格、文件事件触发推帧、回包带投影。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");

const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const requirePlugin = createRequire(path.join(PLUGIN, "extension-main.cjs"));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zu-community-pref-sync-"));
const RUNTIME = path.join(TMP, "runtime");
process.env.ZUSAGE_PLUGIN_RUNTIME = RUNTIME;
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });
const EXT_STATUS = path.join(RUNTIME, "ext-status.json");
const extension = requirePlugin(path.join(PLUGIN, "extension-main.cjs"));
const { getInjectSlice } = require("./helpers/overlay-extract.cjs");
const { createScope } = require("../main-supervisor.cjs");
const BLOCK = getInjectSlice("marketSettings");

const readExt = () => JSON.parse(fs.readFileSync(EXT_STATUS, "utf8"));
function resetRuntime(bridge) {
  fs.rmSync(RUNTIME, { recursive: true, force: true });
  fs.mkdirSync(RUNTIME, { recursive: true });
  if (bridge) fs.writeFileSync(path.join(RUNTIME, "inject-main.cjs"), "// placeholder\n");
}
function makeCtx(name) {
  const dataPath = fs.mkdtempSync(path.join(TMP, name + "-data-"));
  const state = { views: {}, disposed: [] };
  const disposable = (what) => ({ dispose() { state.disposed.push(what); } });
  const ctx = {
    extension: { id: "zcode-token-usage-statusbar", version: "pref-sync-test", path: PLUGIN, dataPath },
    log: { info() {}, warn() {}, error() {} },
    slots: { update() {} },
    views: { register(id, def) { state.views[id] = def; return disposable("view:" + id); }, async open() {} },
    commands: { register() { return disposable("command"); } },
    env: { async get() { return { locale: "zh-CN" }; }, onDidChange() { return disposable("env"); } },
    workbench: { async visibleSessions() { return []; }, onDidChange() { return disposable("workbench"); } },
    context: { async get() { return { sessionId: "s", estimatedTokens: 1, categories: [] }; }, onDidChange() { return disposable("context"); } },
    sessions: { async openSession() {} },
  };
  return { ctx, state, dataPath };
}
const until = async (fn, ms = 4000) => { const deadline = Date.now() + ms; for (;;) { if (fn()) return; if (Date.now() > deadline) throw new Error("until: 条件在时限内未满足"); await new Promise((r) => setTimeout(r, 10)); } };

/* ---------- ① 扩展入口：投影并进 ext-status.json ---------- */
test("入口：激活后 ext-status.json 带 community 投影（缺省隐藏 revision 0）；偏好 CAS 写成功即重写，冲突不重写", async () => {
  resetRuntime(true);
  const { ctx, state } = makeCtx("a");
  const handle = await extension.activate(ctx);
  try {
    await until(() => fs.existsSync(EXT_STATUS));
    assert.deepEqual(readExt().community, { sidebarVisible: false, revision: 0, leftCollapsed: false });   // T071：投影带 leftCollapsed
    const before = fs.statSync(EXT_STATUS).mtimeMs;
    await new Promise((r) => setTimeout(r, 12));
    const tools = state.views.community.tools;
    const conflict = await tools.community_settings.run({ expectedRevision: 7, sidebarVisible: true, confirmed: true });
    assert.equal(conflict.error, "conflict");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(fs.statSync(EXT_STATUS).mtimeMs, before, "冲突不落盘也不重写状态文件");
    const on = await tools.community_settings.run({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
    assert.deepEqual(on, { ok: true, revision: 1, sidebarVisible: true, leftCollapsed: false });
    await until(() => readExt().community && readExt().community.revision === 1);
    assert.deepEqual(readExt().community, { sidebarVisible: true, revision: 1, leftCollapsed: false });
    const off = await tools.community_settings.run({ expectedRevision: 1, sidebarVisible: false, confirmed: true });
    assert.equal(off.ok, true, "恢复默认也递增 revision");
    await until(() => readExt().community.revision === 2);
    assert.deepEqual(readExt().community, { sidebarVisible: false, revision: 2, leftCollapsed: false });
  } finally { handle.dispose(); }
});

test("入口：零补丁（运行目录没有主桥）不写 ext-status.json；挂载模块缺席时投影为 null", async () => {
  resetRuntime(false);
  const { ctx } = makeCtx("b");
  const handle = await extension.activate(ctx);
  try {
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(fs.existsSync(EXT_STATUS), false, "零补丁模式零足迹");
  } finally { handle.dispose(); }
});

/* ---------- ② 业务域：读取、推帧、回包 ---------- */
function makeDomain() {
  const dir = fs.mkdtempSync(path.join(TMP, "here-"));
  const deliveries = [];
  const frames = [];
  const timers = [];
  let watcher = null;
  const scope = createScope(1, { fs, timers: { setTimeout, clearTimeout, setInterval, clearInterval } });
  /* 监听面换成纯桩：只捕获回调，不建真实 fs.watch（进程能自然退出）；error 订阅也桩掉 */
  scope.watch = (_target, _opt, cb) => { watcher = cb; return { communityFakeWatch: true }; };
  scope.on = () => {};
  scope.releaseWatchers = () => {};
  const sandbox = {
    JSON, Object, Array, String, Number, Math, Promise, Date, process, fs, path,
    randomBytes: (n) => require("node:crypto").randomBytes(n),
    setTimeout: (fn, ms) => { const id = { fn }; timers.push(id); return id; }, clearTimeout: (id) => { const i = timers.indexOf(id); if (i >= 0) timers.splice(i, 1); },
    opTimeout: (fn) => { const id = { fn }; timers.push(id); return id; },
    scope, HERE: dir, LOG: () => {},
    deliverPluginRequest: (_wc, requestId, result) => { deliveries.push({ requestId, result: JSON.parse(JSON.stringify(result)) }); return Promise.resolve(true); },
    pushPluginState: (_wc, frame) => { frames.push(JSON.parse(JSON.stringify(frame))); },
    pushPluginStateReal: null,
    webContents: { getAllWebContents: () => [{ id: 3 }, { id: 7 }] },
    isMainWindowState: () => true, isLocalHostPage: () => true,
  };
  vm.createContext(sandbox);
  vm.runInContext(BLOCK, sandbox, { filename: "domain-market-settings.slice.cjs" });
  return { dir, deliveries, frames, timers, sandbox, watcher: () => watcher };
}
const writeExt = (dir, community) => fs.writeFileSync(path.join(dir, "ext-status.json"), JSON.stringify({ v: 1, ts: Date.now(), community }), "utf8");

test("域：ext-status.json 的 community 形状严格才透出（坏形状、缺失、坏 JSON 一律不带键）", async () => {
  const d = makeDomain();
  const wc = { isDestroyed: () => false, id: 3 };
  const ask = () => { d.sandbox.handleMarketSettingsRequest({ action: "market-config-get", requestId: "r" + d.deliveries.length }, wc); return d.deliveries[d.deliveries.length - 1].result.community; };
  writeExt(d.dir, { sidebarVisible: true, revision: 4 });
  assert.deepEqual(await ask(), { sidebarVisible: true, revision: 4 });
  writeExt(d.dir, { sidebarVisible: "true", revision: 4 });
  assert.equal(await ask(), undefined, "字符串布尔不透出");
  writeExt(d.dir, { sidebarVisible: true, revision: -1 });
  assert.equal(await ask(), undefined, "负 revision 不透出");
  writeExt(d.dir, { sidebarVisible: true, revision: 1, token: "ghp_should_not_leak" });
  assert.deepEqual(await ask(), { sidebarVisible: true, revision: 1 }, "多余键不透出：只有布尔与 revision");
  /* T066（§5.3.1）：可选未读键只放行字面量 true；unread:false／字符串一律省略键。 */
  writeExt(d.dir, { sidebarVisible: true, revision: 2, unread: true });
  assert.deepEqual(await ask(), { sidebarVisible: true, revision: 2, unread: true }, "unread:true 随投影透出");
  writeExt(d.dir, { sidebarVisible: true, revision: 2, unread: false });
  assert.deepEqual(await ask(), { sidebarVisible: true, revision: 2 }, "unread:false 省略键");
  writeExt(d.dir, { sidebarVisible: true, revision: 2, unread: "yes", unreadRemind: 1 });
  assert.deepEqual(await ask(), { sidebarVisible: true, revision: 2 }, "非布尔 unread 与未放行键一律不透出");
  fs.writeFileSync(path.join(d.dir, "ext-status.json"), "{bad", "utf8");
  assert.equal(await ask(), undefined, "坏 JSON 回 null 不抛");
  fs.rmSync(path.join(d.dir, "ext-status.json"));
  assert.equal(await ask(), undefined, "文件缺失回 null 不抛");
});

test("T066 域：同 revision 的未读翻转照常推帧；投影没变不重复推；低 revision 有变化照推（revision 闸在 Overlay 槽合并）", () => {
  const d = makeDomain();
  d.sandbox.zuMarketWatchStart();
  writeExt(d.dir, { sidebarVisible: true, revision: 5, unread: true });
  d.watcher()("rename", "ext-status.json");
  d.timers[0].fn();
  assert.deepEqual(d.frames[0].community, { sidebarVisible: true, revision: 5, unread: true }, "开帧带未读");
  writeExt(d.dir, { sidebarVisible: true, revision: 5 });   // 同 revision、未读位消失（用户已读）
  d.watcher()("rename", "ext-status.json");
  d.timers[0].fn();
  assert.deepEqual(d.frames[2].community, { sidebarVisible: true, revision: 5 }, "同 revision 未读翻转照推（不被 revision 规则吞掉）");
  const count = d.frames.length;
  d.watcher()("rename", "ext-status.json");   // 投影没变：不推（零足迹）
  d.timers[0].fn();
  assert.equal(d.frames.length, count, "投影没变不重复推");
  writeExt(d.dir, { sidebarVisible: true, revision: 4, unread: true });   // 低 revision：域层没有 revision 闸
  d.watcher()("rename", "ext-status.json");
  d.timers[0].fn();
  assert.equal(d.frames.length, count + 2, "低 revision 有变化域层照推（推给全部受信窗口；「低 revision 整帧忽略」在 Overlay 槽合并，见 pref-overlay）");
  assert.deepEqual(d.frames[count].community, { sidebarVisible: true, revision: 4, unread: true }, "低 revision 帧原样推出，未读位一并带出");
});

test("域：ext-status.json 的文件事件经既有监听面触发推帧（零新定时器）；投影没变不推，行情文件事件照推", async () => {
  const d = makeDomain();
  assert.equal(d.watcher(), null, "未激活时没有监听");
  d.sandbox.zuMarketWatchStart();   // 既有 activate() 调用的同一个启动函数（切片不含 create()）
  assert.equal(typeof d.watcher(), "function", "激活后既有监听在位");
  assert.equal(d.frames.length, 0);
  writeExt(d.dir, { sidebarVisible: true, revision: 1 });
  d.watcher()("rename", "ext-status.json");
  assert.equal(d.timers.length, 1, "去抖沿用既有节拍（没有新增定时器种类）");
  d.timers[0].fn();
  assert.equal(d.frames.length, 2, "投影首次出现：推给全部受信窗口");
  assert.deepEqual(d.frames[0].community, { sidebarVisible: true, revision: 1 });
  assert.equal(JSON.stringify(d.frames[0]).indexOf("token"), -1);
  assert.ok(d.frames[0].marketSettings, "帧仍带既有 marketSettings 键（同一帧）");
  /* 同一投影再变一次文件（例如扩展因授权变化重写 ext-status.json）：不推（零足迹） */
  d.watcher()("rename", ".ext-status.json.tmp.4242.1700000000000");
  assert.equal(d.timers.length, 1, "临时文件名放行、仍走同一去抖");
  d.timers[0].fn();
  assert.equal(d.frames.length, 2, "投影没变：不推帧");
  /* 投影变化（恢复默认也递增 revision）：再推 */
  writeExt(d.dir, { sidebarVisible: false, revision: 2 });
  d.watcher()("rename", "ext-status.json");
  d.timers[0].fn();
  assert.equal(d.frames.length, 4, "投影变化：再推一帧");
  assert.deepEqual(d.frames[2].community, { sidebarVisible: false, revision: 2 });
  /* 行情文件事件照旧推（既有行为不变）；社区收件箱文件与无关文件名不触发 */
  d.watcher()("rename", "market-v4-config.json");
  assert.equal(d.timers.length, 1, "行情文件事件仍调度去抖");
  d.timers[0].fn();
  assert.equal(d.frames.length, 6);
  d.watcher()("rename", "community-ack-" + "a".repeat(32) + ".json");
  assert.equal(d.timers.length, 0, "社区收件箱文件不触发推帧");
  d.watcher()("rename", "ext-open-request.json");
  assert.equal(d.timers.length, 0, "无关文件名不触发推帧");
  /* 投影损坏（形状不对）：按缺席处理，不推、不抛 */
  writeExt(d.dir, { sidebarVisible: "yes", revision: 3 });
  d.watcher()("rename", "ext-status.json");
  d.timers[0].fn();
  assert.equal(d.frames.length, 6, "坏形状按缺席：不推");
});
