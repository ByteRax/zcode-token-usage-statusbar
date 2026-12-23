"use strict";
/* F-01 主进程侧回归（specs/perf-lag-reduction.md 规则 26、27、28；规则 27 的 Python 侧见
 * tests/test_speed_history.py / tests/test_all_projects_usage.py / tests/test_serve_stdio.py）。
 * 整文件 vm 加载 inject-main.cjs（夹具写法同 inject-main-lifecycle / inject-remote-recovery）：
 * 窗口 URL 与 process.resourcesPath 同盘带盘符（win32 的 fileURLToPath 拒绝无盘符 URL，宿主页门
 * 会整窗判外部页）；BrowserWindow.fromWebContents 用可切换可见 / 最小化 / 焦点的替身；Date 用假
 * 时钟驱动节奏断言。全部断言行为（推送脚本、stdin 请求行、注入脚本、定时器档位、落盘），不做
 * 源码字符串匹配。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const mainRuntime = require("./helpers/main-runtime-fixture.cjs");

const source = fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8");
const FX = process.platform === "win32" ? path.resolve(path.sep, "fixture") : "/fixture";
const HOST_URL = require("node:url").pathToFileURL(path.join(FX, "resources", "index.html")).href;
const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); }

/* ~170KB 的合成桌面帧：speed_history 1500 轮 + all_projects 60 个项目明细 */
function bigFrame(shRev = "sh-1", apRev = "ap-1") {
  const turns = [];
  for (let i = 0; i < 1500; i++) {
    turns.push({ s: 0, t: i * 1000, b: i * 1000 - 900, o: 1234, ms: 900, n: 1, m: 0, v: 1200,
      ti: 500, to: 300, tk: 800, msl: [[0, 1234, 900, 1]] });
  }
  const projects = [];
  for (let i = 0; i < 60; i++) {
    projects.push({ id: "proj_" + i, name: "project-name-" + i, directory: "/work/dir-" + i, requests: 100 + i,
      input: 123456, output: 654321, cache_read: 111, cache_write: 222, total: 777777, reasoning: 999,
      sessions: 3, turns: 40, avg_tps: 45.6, avg_duration_ms: 1234, avg_ttft_ms: 234, duration_ms: 55555,
      models: [{ model: "glm-" + i, provider: "p", requests: 10, input: 1, output: 2, cache_read: 3,
        cache_write: 4, total: 10, reasoning: 0, cost_usd: 0.12 }] });
  }
  return {
    recent: [], session: { sid: "sA" }, today: { requests: 3 },
    speed_history: { source: "local", sids: ["sA"], snames: ["t"], pids: [["p", "n"]], mnames: ["glm"],
      mkeys: ["p\u001fglm"], turns, truncated: 0 },
    speed_history_rev: shRev,
    all_projects: { totals: { requests: 1 }, projects },
    all_projects_rev: apRev,
  };
}
const UPDATE_PREFIX = "window.__zusageUpdate && window.__zusageUpdate(";
const parseUpdate = (s) => {
  assert.ok(s.startsWith(UPDATE_PREFIX), "not a snapshot push: " + s.slice(0, 60));
  return JSON.parse(s.slice(UPDATE_PREFIX.length, s.lastIndexOf(")")));
};
const pushesOf = (wc) => wc.pushes.map(parseUpdate);
const isFull = (s) => s.includes('"turns"');

function harness(opts = {}) {
  const timers = new Map(), intervals = [], procs = [], lines = [], windows = [], writes = [], injected = [];
  let id = 0, now = 100000, dbStamp = 1, overlay = "window.revision=1;", overlayMtime = 1, quotaHooks = null;
  const cfg = Object.assign({}, opts.cfg || {});
  class Clock extends Date { static now() { return now; } }
  const app = new EventEmitter(); app.getPath = () => path.join(FX, "home");
  const ipc = new EventEmitter();
  const wins = new Map();
  const mockFs = {
    readFileSync: (p) => String(p).endsWith("config.json") ? JSON.stringify(cfg)
      : String(p).endsWith("overlay.js") ? overlay : mainRuntime.isRuntimeModule(p) ? mainRuntime.readRuntimeModule(p) : "",
    statSync: (p) => {
      const file = String(p);
      if (file.endsWith("overlay.js")) return { mtimeMs: overlayMtime, size: 1 };
      if (file.includes("db.sqlite")) return { mtimeMs: dbStamp, size: 1 };
      return { mtimeMs: 1, size: 1 };
    },
    existsSync: () => false,
    watch: () => ({ on() {}, close() {} }),
    writeFileSync: (file, data) => writes.push({ file: String(file), data }),
  };
  const spawn = (bin, args) => {
    const p = new EventEmitter(); p.bin = bin; p.args = args;
    p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.stdin = new EventEmitter();
    p.stdin.writable = true;
    p.stdin.write = (s, cb) => { lines.push(String(s)); if (cb) cb(); };
    p.kill = () => { p.killed = true; };
    procs.push(p); return p;
  };
  /* 窗口：webContents 替身（EventEmitter）+ BrowserWindow 替身（可见 / 最小化 / 焦点可切换）。
   * 创建时必须在 vm 上下文之外调用 hook 之前登记：装载前创建的窗口由模块自己的 hook 循环接管。 */
  function addWindow(state = {}) {
    const wc = new EventEmitter();
    const flags = Object.assign({ visible: true, minimized: false, focused: false }, state);
    const win = new EventEmitter();
    Object.assign(win, { isVisible: () => flags.visible, isMinimized: () => flags.minimized, isFocused: () => flags.focused });
    wc.win = win; wc.flags = flags;
    wc.pushes = []; wc.queue = []; wc.results = []; wc.states = [];
    wc.page = { s: ["sA"], w: {}, p: {} };
    wc.diagReply = "null";
    Object.assign(wc, { id: windows.length + 1, getType: () => "window", isDestroyed: () => false,
      getURL: () => HOST_URL, isLoading: () => false,
      executeJavaScript: async (s) => {
        injected.push(s);
        if (s.includes("var a=window.__zusageWantSids")) return JSON.stringify(wc.page);
        if (s.startsWith(UPDATE_PREFIX)) { wc.pushes.push(s); return null; }
        if (s.includes("__zusagePluginRequests")) return wc.queue.splice(0, 8);
        if (s.includes("window.__zusageDiag")) return wc.diagReply;
        if (s.includes("__zusagePluginUpdate")) { wc.states.push(s); return null; }
        if (s.includes("__zusagePluginResult")) { wc.results.push(s); return null; }
        return null;
      } });
    wins.set(wc.id, win); windows.push(wc);
    return wc;
  }
  for (let i = 0; i < (opts.windows || 1); i++) addWindow();
  const sandbox = vm.createContext({
    __dirname: path.join(FX, "runtime"), console: { error() {} }, Buffer, Date: Clock,
    process: { uptime: () => 1, platform: process.platform, resourcesPath: path.join(FX, "resources"),
      execPath: process.execPath, env: {} },
    module: { exports: {} },
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; },
    clearTimeout: (n) => timers.delete(n),
    setInterval: (fn, ms) => { const intervalId = ++id; intervals.push({ fn, ms, id: intervalId }); return intervalId; },
    clearInterval: (n) => { const i = intervals.findIndex((t) => t.id === n); if (i >= 0) intervals.splice(i, 1); },
    require(name) {
      if (name === "fs") return mockFs;
      if (["path", "url", "crypto"].includes(name)) return require(name);
      if (name === "electron") return { app, ipcMain: ipc, webContents: { getAllWebContents: () => windows },
        /* 真实 Electron 的 BrowserWindow 是类（typeof === "function"）：产品侧据此区分「有句柄」与「判不出」 */
        BrowserWindow: class { static fromWebContents(wc) { return wins.get(wc.id) || null; } } };
      if (name === "child_process") return { spawn, execFile() {} };
      if (name === "./plugin-updater.cjs") return { createUpdater: () => ({ status: () => ({}), tick: async () => {},
        request: async () => {}, noteRuntimeAcked() {} }), updateConfig: async () => {} };
      if (name === "./quota-client.cjs") return {
        resolveQuotaPaths: () => ({ credsPath: "", credsDir: "", customCfgPath: "", customCfgDir: "", builtinCfgPath: "", builtinCfgDir: "" }),
        decryptValue: () => null, deriveCipherKey: () => null,
        /* 额度客户端替身只保留 pushOnce 上游会用到的面；onUpdate 留给用例直调（规则 27 的第三条推送路径） */
        createQuotaClient: (o) => {
          quotaHooks = o;
          return { view: () => ({ v: 1 }), setProviders() {}, tick() {}, sourcesConfig: () => [], noteSnapshotExtras() {},
            credentialsChanged() {}, dispose() {}, refresh: () => false, refreshSource: () => false, pokeReset: () => 0 };
        },
      };
      if (name === "./main-supervisor.cjs") return mainRuntime.supervisor();   // 主进程代际监督核（真实模块）：常驻查询泵等域经它装配
      return {};   // 其余热模块（relay / sysmon / engine-patch / release / storage / model-puller）：装配失败按既有降级路径
    },
  });
  vm.runInContext(source, sandbox);
  const api = sandbox.module.exports.__zusageTest;
  const evalCode = (s) => vm.runInContext(s, sandbox);
  return { api, timers, intervals, procs, lines, windows, writes, injected, app, ipc, evalCode,
    addWindow, bind: (k, v) => { sandbox[k] = v; },
    hook: (wc) => { app.emit("web-contents-created", {}, wc); },
    now: () => now, advance: (ms) => { now += ms; }, bumpDb: () => { dbStamp++; },
    setCfg: (c) => { Object.assign(cfg, c); evalCode("cfgCache = null"); },
    setOverlay: (s, m) => { overlay = s; overlayMtime = m; },
    quotaHooks: () => quotaHooks,
    timerDelays: () => [...timers.values()].map((t) => t.ms),
    runTimer: (ms) => {
      const entry = [...timers].find(([, t]) => t.ms === ms);
      assert.ok(entry, "timer " + ms + " pending, have " + JSON.stringify([...timers.values()].map((t) => t.ms)));
      timers.delete(entry[0]); entry[1].fn();
    },
    /* 让在途的那一帧在 frameMs 后结算（规则 16 的 lastQueryMs 即取它） */
    settle: async (frameMs) => {
      now += frameMs;
      procs.at(-1).stdout.emit("data", Buffer.from(JSON.stringify({ recent: [] }) + "\n"));
      await flush();
    },
  };
}

/* ---------- 规则 27：推送指纹去重 ---------- */

test("rule 27: unchanged revs collapse both fields to {_ref}; a changed rev is sent in full again", async () => {
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0]; wc.pushes.length = 0;
  const frame = bigFrame();
  h.api.handlePayload(frame);
  assert.ok(wc.pushes[0].length > 150 * 1024, "第 1 帧全量（合成 speed_history ~170KB）");
  assert.equal(pushesOf(wc)[0].speed_history.turns.length, 1500);
  assert.equal(pushesOf(wc)[0].all_projects.projects.length, 60);
  h.api.handlePayload(frame);
  assert.equal(wc.pushes.length, 2);
  assert.ok(wc.pushes[1].length < 20 * 1024, "第 2 帧 < 20KB，实测 " + wc.pushes[1].length);
  assert.deepEqual(pushesOf(wc)[1].speed_history, { _ref: "unchanged", rev: "sh-1" });
  assert.deepEqual(pushesOf(wc)[1].all_projects, { _ref: "unchanged", rev: "ap-1" });
  assert.ok(!isFull(wc.pushes[1]), "不含 speed_history 实体");
  assert.equal(pushesOf(wc)[1].speed_history_rev, "sh-1", "rev 字段本身保留");
  /* mine / scope_bindings / remote_evidence 仍在（本来就在 Object.assign 里合并） */
  assert.deepEqual(pushesOf(wc)[1].scope_bindings, {});
  assert.equal(typeof pushesOf(wc)[1].remote_evidence, "boolean");
  /* 只有 speed_history 的 rev 变了：仅该字段重新全量（换成另一张非空表） */
  h.api.handlePayload(Object.assign({}, frame, { speed_history: { turns: [{ v: 1 }] }, speed_history_rev: "sh-2" }));
  assert.deepEqual(pushesOf(wc)[2].speed_history, { turns: [{ v: 1 }] });
  assert.deepEqual(pushesOf(wc)[2].all_projects, { _ref: "unchanged", rev: "ap-1" });
  /* 回到已记录的 rev 之后继续省 */
  h.api.handlePayload(Object.assign({}, frame, { speed_history: { turns: [{ v: 1 }] }, speed_history_rev: "sh-2" }));
  assert.deepEqual(pushesOf(wc)[3].speed_history, { _ref: "unchanged", rev: "sh-2" });
  assert.equal(h.evalCode("sentRevByWc.size"), 1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.perfState().sent(wc.id))), { speed_history: "sh-2", all_projects: "ap-1" });
});

/* ---------- 规则 27（WP6 扩展）：speed_days 指纹去重 ----------
 * 待主控合入 inject-main.cjs 补丁（REV_FIELDS 扩展 + 空 days 不去重）后转绿；补丁前
 * 标有「（补丁后）」的断言会红——这是预期中的暂红，其余既有用例不受影响。 */
test("rule 27 (WP6): speed_days collapses to {_ref} like speed_history; empty days and missing rev never collapse", async () => {
  const h = harness({ windows: 2 }); await flush(); await h.settle(200);
  const [wc, wc2] = h.windows; wc.pushes.length = 0; wc2.pushes.length = 0;
  const days = [];
  for (let i = 0; i < 550; i++) days.push([1234, 5678, 3, 2, 0, [0, 1234, 5678, 2, 1], [100, 200, 300]]);
  const sd = { v: 1, source: "local", start: 1795968000000, days, mnames: ["glm"], mkeys: ["p\u001fglm"], truncated: 1 };
  const frame = { recent: [], session: { sid: "sA" }, today: { requests: 3 },
    speed_days: sd, speed_days_rev: "sd-1" };
  h.api.handlePayload(frame); h.api.handlePayload(frame);
  assert.equal(pushesOf(wc)[0].speed_days.days.length, 550, "首帧全量（补丁后）");
  assert.deepEqual(pushesOf(wc)[1].speed_days, { _ref: "unchanged", rev: "sd-1" }, "rev 未变折叠为 _ref（补丁后）");
  assert.ok(!wc.pushes[1].includes('"days"'), "第 2 帧不含日桶实体（补丁后）");
  assert.equal(frame.speed_days, sd, "共用原载荷对象未被改写");
  assert.equal(pushesOf(wc2)[0].speed_days.days.length, 550, "第二窗口首推全量（记录按窗口隔离，补丁后）");
  assert.deepEqual(pushesOf(wc2)[1].speed_days, { _ref: "unchanged", rev: "sd-1" }, "第二窗口第二帧同样折叠（补丁后）");
  /* rev 变化 → 该字段重新全量并更新记录 */
  h.api.handlePayload(Object.assign({}, frame, { speed_days_rev: "sd-2" }));
  assert.equal(pushesOf(wc)[2].speed_days.days.length, 550, "rev 变化重新全量（补丁后）");
  /* 缺 rev：原样发送并作废记录，之后同 rev 回来也全量（安全方向） */
  h.api.handlePayload({ recent: [], session: { sid: "sA" }, today: { requests: 3 }, speed_days: sd });
  assert.deepEqual(pushesOf(wc)[3].speed_days, sd, "缺 rev 原样发送（实体在推送里，未被折叠）");
  h.api.handlePayload(frame);
  assert.equal(pushesOf(wc)[4].speed_days.days.length, 550, "记录已作废：同 rev 再全量（补丁后）");
  /* 空 days：不去重不记录（渲染端粘性链对空帧不建缓存，折叠只会换来一次往返） */
  const empty = { recent: [], session: { sid: "sA" }, today: { requests: 3 },
    speed_days: { v: 1, days: [], start: 1 }, speed_days_rev: "sd-e" };
  h.api.handlePayload(empty); h.api.handlePayload(empty);
  assert.equal(pushesOf(wc)[5].speed_days.days.length, 0);
  assert.equal(pushesOf(wc)[6].speed_days.days.length, 0, "空 days 原样发送，不折叠（补丁后）");
  /* 空 days 之后的非空同 rev 帧：全量并登记 */
  h.api.handlePayload(frame); h.api.handlePayload(frame);
  assert.equal(pushesOf(wc)[7].speed_days.days.length, 550, "空帧之后非空同 rev 全量（补丁后）");
  assert.deepEqual(pushesOf(wc)[8].speed_days, { _ref: "unchanged", rev: "sd-1" }, "登记后照常折叠（补丁后）");
});

test("rule 27: an empty speed_history table is never collapsed to {_ref} and leaves no record behind", async () => {
  /* 渲染端的轮表粘性链对空表不建缓存：若这里把空表折叠成 _ref，渲染端只会回发 need-full-snapshot 换来
   * 又一次全量、再登记，新库用户每帧多一次往返（review 1 发现）。空表原样发送，另一字段照常去重。 */
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0]; wc.pushes.length = 0;
  const frame = bigFrame("sh-empty");
  frame.speed_history = { turns: [] };
  h.api.handlePayload(frame); h.api.handlePayload(frame);
  assert.equal(wc.pushes.length, 2);
  assert.deepEqual(pushesOf(wc)[0].speed_history, { turns: [] });
  assert.deepEqual(pushesOf(wc)[1].speed_history, { turns: [] }, "空轮表原样发送，不折叠");
  assert.deepEqual(pushesOf(wc)[1].all_projects, { _ref: "unchanged", rev: "ap-1" }, "另一字段照常去重");
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.perfState().sent(wc.id))), { all_projects: "ap-1" }, "空表不留 rev 记录");
  /* 空表之后来了非空表（同 rev 也算新值）：全量发送并开始记录 */
  frame.speed_history = { turns: [{ v: 2 }] };
  h.api.handlePayload(frame); h.api.handlePayload(frame);
  assert.deepEqual(pushesOf(wc)[2].speed_history, { turns: [{ v: 2 }] });
  assert.deepEqual(pushesOf(wc)[3].speed_history, { _ref: "unchanged", rev: "sh-empty" });
});

test("rule 27: every push path is deduplicated (pump frame, quota pane selections, quotaClient.onUpdate)", async () => {
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0];
  h.bind("__wc", wc);
  wc.pushes.length = 0;
  const frame = bigFrame("a", "b");
  h.api.handlePayload(frame);                                 // ① 泵帧（handlePayload）：全量
  h.evalCode("handleQuotaProviders(__wc, { panes: {} })");    // ② 额度分栏选择：同一帧重推
  assert.ok(h.quotaHooks(), "quota client instantiated");
  h.quotaHooks().onUpdate(); await flush();                   // ③ 额度结算 / 解冻补推
  assert.equal(wc.pushes.length, 3);
  assert.equal(wc.pushes.filter(isFull).length, 1, "只有第一帧携带实体");
  for (const s of wc.pushes.slice(1)) {
    assert.ok(s.length < 20 * 1024, "quota 路径重推不重传 speed_history，实测 " + s.length);
    assert.deepEqual(parseUpdate(s).speed_history, { _ref: "unchanged", rev: "a" });
    assert.deepEqual(parseUpdate(s).all_projects, { _ref: "unchanged", rev: "b" });
    assert.deepEqual(parseUpdate(s).quota, { v: 1 }, "额度视图照常随帧更新");
  }
});

test("rule 27: the shared payload object is never rewritten and each window keeps its own record", async () => {
  /* 关掉额度与重置卡：quotaDataEnabled() 为假时 handlePayload 递给 pushOnce 的就是原对象本身。两者开着时递过去的是
   * 合并了 quota 的副本，对原对象的断言恒真、是空的（合并前审查的变异实证）。 */
  const h = harness({ windows: 2, cfg: { quota_enabled: false, reset_badge_enabled: false } });
  await flush(); await h.settle(200);
  const [a, b] = h.windows;
  a.pushes.length = 0; b.pushes.length = 0;
  const frame = bigFrame();
  const sh = frame.speed_history, ap = frame.all_projects;
  h.api.handlePayload(frame); h.api.handlePayload(frame);
  assert.equal(frame.speed_history, sh, "原载荷对象的 speed_history 未被替换");
  assert.equal(frame.all_projects, ap);
  assert.equal(sh.turns.length, 1500, "实体仍在原对象上");
  for (const wc of [a, b]) assert.deepEqual(parseUpdate(wc.pushes[1]).speed_history, { _ref: "unchanged", rev: "sh-1" });
  /* 只让窗口 A 导航：A 的下一帧全量（带完整轮表，不是被改写过的 _ref），B 仍省（记录按窗口隔离） */
  a.pushes.length = 0; b.pushes.length = 0;
  a.emit("did-navigate");
  h.api.handlePayload(frame);
  assert.equal(parseUpdate(a.pushes[0]).speed_history.turns.length, 1500, "A 的全量帧带完整轮表");
  assert.equal(parseUpdate(b.pushes[0]).speed_history._ref, "unchanged");
  /* 销毁的窗口记录随之释放（常驻进程内不累积） */
  a.emit("destroyed");
  assert.deepEqual([...h.evalCode("sentRevByWc.keys()")], [b.id]);
});

test("rule 27: destroyed / did-navigate / did-finish-load / re-injection make the next frame full again", async () => {
  for (const event of ["destroyed", "did-navigate"]) {
    const h = harness(); await flush(); await h.settle(200);
    const wc = h.windows[0]; wc.pushes.length = 0;     // 启动帧不计
    h.api.handlePayload(bigFrame()); h.api.handlePayload(bigFrame());
    assert.equal(isFull(wc.pushes[1]), false, event + ": baseline is deduplicated");
    wc.pushes.length = 0;
    wc.emit(event);
    h.api.handlePayload(bigFrame());
    assert.equal(wc.pushes.length, 1);
    assert.equal(isFull(wc.pushes[0]), true, event + ": next frame is full");
  }
  for (const action of ["did-finish-load", "re-injection"]) {
    const h = harness(); await flush(); await h.settle(200);
    const wc = h.windows[0];
    h.bind("__wc", wc);
    wc.pushes.length = 0;                              // 启动帧不计
    const statesBefore = wc.states.length;
    h.api.handlePayload(bigFrame()); h.api.handlePayload(bigFrame());
    assert.equal(isFull(wc.pushes[1]), false, action + ": baseline is deduplicated");
    wc.pushes.length = 0;
    if (action === "did-finish-load") wc.emit("did-finish-load"); else h.evalCode("injectOverlay(__wc, true)");
    await flush();
    const updates = wc.pushes.filter((s) => s.startsWith(UPDATE_PREFIX));
    assert.equal(updates.length, 1, action + ": exactly one warm push after (re-)injection");
    assert.equal(isFull(updates[0]), true, action + ": the warm push is full");
    assert.equal(parseUpdate(updates[0]).speed_history.turns.length, 1500, action + ": the warm push carries the whole table, never a _ref");
    assert.equal(updates[0].includes("_ref"), false);
    assert.ok(wc.states.length > statesBefore, action + ": plugin state still pushed");
    h.api.handlePayload(bigFrame());
    assert.equal(isFull(wc.pushes.at(-1)), false, action + ": the record was rebuilt by the full warm push");
  }
});

test("rule 27: did-finish-load / dom-ready drop the rev record even when the injection itself is skipped", async () => {
  /* injectOverlay 对未就绪 / 外部页会早退；装载事件的失效点必须独立成立，不能只靠注入路径里的那次删除。 */
  for (const event of ["did-finish-load", "dom-ready"]) {
    const h = harness(); await flush(); await h.settle(200);
    const wc = h.windows[0]; wc.pushes.length = 0;     // 启动帧不计
    h.api.handlePayload(bigFrame()); h.api.handlePayload(bigFrame());
    assert.equal(isFull(wc.pushes[1]), false, event + ": baseline is deduplicated");
    h.evalCode('overlaySrc = ""');                     // 注入被跳过（未就绪 / 外部页同款早退）
    wc.pushes.length = 0;
    wc.emit(event); await flush();
    assert.equal(wc.pushes.length, 0, event + ": no injection happened");
    assert.equal(h.evalCode(`sentRevByWc.has(${JSON.stringify(wc.id)})`), false, event + ": rev record dropped");
    h.api.handlePayload(bigFrame());
    assert.equal(wc.pushes.length, 1);
    assert.equal(isFull(wc.pushes[0]), true, event + ": next frame is full");
  }
});

test("rule 28: a completed injection drops the window's cached wants again and schedules a retry", async () => {
  /* 合并前审查发现：wants 缓存原先只在注入前作废。注入前那一拍若早于浮层的首个有效 refreshWants，读到的是
   * 空回退串，却算「成功读」缓存 5s——新窗口/整页重载后分栏里的非聚焦会话与远端绑定要等下一个触发点才被看到。 */
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0];
  h.bind("__wc", wc);
  const reads = () => h.injected.filter((s) => s.includes("var a=window.__zusageWantSids")).length;
  h.runTimer(300);                                    // 兑现启动注入后的补拍（若在途），让缓存稳定下来
  await flush(); await h.settle(200);
  h.api.maybeSpawn(); await flush();                  // 缓存为空时重新求值并回填
  assert.ok(h.api.perfState().wantsCache.has(wc.id), "precondition: this window's wants are cached");
  const before = reads();
  h.evalCode("injectOverlay(__wc, true)"); await flush();
  assert.equal(h.api.perfState().wantsCache.has(wc.id), false, "injection completion drops the cached wants");
  assert.ok(h.timerDelays().includes(300), "a 300ms retry is scheduled after the injection completes");
  h.runTimer(300); await flush();
  assert.equal(reads(), before + 1, "the retry re-evaluates wants instead of reusing the pre-injection read");
  assert.ok(h.api.perfState().wantsCache.has(wc.id), "the fresh evaluation refills the cache");
});

test("rule 28: a wants read issued while an injection is in flight is discarded when it settles after the injection", async () => {
  /* 合并前第二轮审查指出：作废缓存的那一刻可能正有一次求值在途。页面加载时渲染进程忙，求值排在注入脚本之后执行，
   * 读到的是新浮层尚未认领输入框时的空回退串；它若在「注入完成」那次作废之后才结算，会把空串当成功读写回缓存，
   * 300ms 补拍看到缓存新鲜就直接复用——状态条空等 5s。作废带代际：结算时对不上就丢弃。 */
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0];
  h.bind("__wc", wc);
  const reads = () => h.injected.filter((s) => s.includes("var a=window.__zusageWantSids")).length;
  h.runTimer(300); await flush(); await h.settle(200);
  h.api.maybeSpawn(); await flush(); await h.settle(200);
  assert.ok(h.api.perfState().wantsCache.has(wc.id), "precondition: wants are cached");
  /* 注入脚本挂起；注入在途期间发起的那次 wants 求值也挂起，读回的是空回退串 */
  const realExec = wc.executeJavaScript;
  let heldScript = null, heldRead = null;
  wc.executeJavaScript = (s) => {
    if (s.includes("window.revision") && !heldScript) {
      let release; heldScript = new Promise((r) => { release = r; }); heldScript.release = release; return heldScript;
    }
    if (s.includes("var a=window.__zusageWantSids") && !heldRead) {
      let release; heldRead = new Promise((r) => { release = () => r(JSON.stringify({ s: [], w: {}, p: {} })); });
      heldRead.release = release; h.injected.push(s); return heldRead;   // 挂起的求值不经原替身，手工计入 reads()
    }
    return realExec(s);
  };
  const before = reads();
  h.evalCode("injectOverlay(__wc, true)");                    // 入口：作废缓存并换代；脚本挂起，尚未完成
  assert.equal(h.api.perfState().wantsCache.has(wc.id), false);
  h.api.maybeSpawn(); await flush();                          // 注入在途期间的一拍：求值挂起
  assert.equal(reads(), before + 1, "the read was issued while the injection was in flight");
  heldScript.release(null); await flush(); await flush();     // 注入完成：再作废一次（换代）并安排 300ms 补拍
  assert.ok(h.timerDelays().includes(300), "a retry is scheduled when the injection completes");
  heldRead.release(); await flush();                          // 在途求值这才结算：读到的是空回退串
  assert.equal(h.api.perfState().wantsCache.has(wc.id), false, "a read that straddled the injection is discarded, not cached");
  const procs = h.procs.length;
  await h.settle(200);                                        // 那一拍若发了查询（请求集是旧的），让它结算
  void procs;
  /* 补拍定时器只有一个（后到的排程覆盖先到的）：那一拍若按限频顺延过，就取顺延后的那个。
   * 常驻 Python 的空闲停机定时器不是补拍——按常量排除（RESIDENT_IDLE_MS 随 snapshot-revision-delta.md（git 历史）
   * 调整过，写死 30s 会让这里误取停机定时器当成补拍） */
  const idleMs = h.api.statsState().residentIdleMs;   // 常驻查询泵域内的常量（实现在 domain-stats-pump.cjs）
  /* 常驻空闲保留时长按规格钉区间（snapshot-revision-delta.md（git 历史） §2：30s → 120s，冷启动 ~1.5–2s 不该落在
   * 读回答间隙之后）：不得回退到 30s，也不得无限占驻 */
  assert.ok(idleMs >= 120000 && idleMs <= 600000, "resident idle retention stays in the [120s, 10min] spec band, got " + idleMs);
  const delay = h.timerDelays().find((d) => d !== idleMs);
  assert.ok(delay > 0, "a retry is still scheduled");
  h.runTimer(delay); await flush();
  assert.equal(reads(), before + 2, "the retry re-evaluates instead of reusing the straddling read");
  assert.equal(h.api.perfState().wantsCache.get(wc.id), JSON.stringify(wc.page), "the fresh evaluation refills the cache");
});

test("rule 28: a read that was in flight across a whole-table invalidation is discarded, even for a window with no per-window generation", async () => {
  /* 整表作废（无参 invalidateWants，无窗分支）会清掉逐窗代际：若只比逐窗代际，一个从未被单独作废过的窗口
   * （代际 0）在途的求值会在整表作废之后照常进缓存。总代际就是为它准备的。 */
  const h = harness(); await flush(); await h.settle(200);
  const first = h.windows[0];
  h.runTimer(300); await flush(); await h.settle(200);
  h.api.maybeSpawn(); await flush(); await h.settle(200);
  assert.ok(h.api.perfState().wantsCache.has(first.id), "precondition: the first window's wants are cached");
  const added = h.addWindow();                                   // 从未注入、从未被逐窗作废：逐窗代际为 0
  const realExec = added.executeJavaScript;
  let held = null;
  added.executeJavaScript = (s) => {
    if (s.includes("var a=window.__zusageWantSids") && !held) {
      let release; held = new Promise((r) => { release = () => r(JSON.stringify(added.page)); });
      held.release = release; h.injected.push(s); return held;
    }
    return realExec(s);
  };
  h.api.maybeSpawn(); await flush();                             // 新窗口没有缓存项 → 两个窗口都重新求值，新窗口的挂起
  assert.ok(held, "the new window's read is in flight");
  h.evalCode("invalidateWants()");                               // 整表作废（无窗分支同款）
  held.release(); await flush();
  assert.equal(h.api.perfState().wantsCache.has(added.id), false, "the in-flight read of the never-invalidated window is not cached");
  assert.equal(h.api.perfState().wantsCache.has(first.id), false, "the whole in-flight batch is discarded");
});

test("rule 27: need-full-snapshot clears the window record and immediately re-pushes the last good frame in full", async () => {
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0]; wc.pushes.length = 0;     // 启动帧不计
  h.api.handlePayload(bigFrame()); h.api.handlePayload(bigFrame());
  assert.equal(isFull(wc.pushes[1]), false);
  wc.pushes.length = 0; wc.results.length = 0;
  wc.queue.push({ action: "need-full-snapshot", requestId: "nf-1" });
  await h.api.pollPluginRequests(); await flush();
  assert.deepEqual(wc.pushes.map(isFull), [true], "立即补推一帧全量");
  assert.ok(wc.results[0].includes('"id":"nf-1"') && wc.results[0].includes('"ok":true'), wc.results[0]);
  h.api.handlePayload(bigFrame());
  assert.equal(isFull(wc.pushes.at(-1)), false, "记录由补推的全量帧重建，后续继续省");
  /* 没有最近成功快照时如实回执，不推空帧 */
  const fresh = harness(); await flush();
  const w2 = fresh.windows[0];
  w2.pushes.length = 0;     // 启动暖推不计：没有成功快照时注入也会推一帧只带额度的空壳
  w2.queue.push({ action: "need-full-snapshot", requestId: "nf-2" });
  await fresh.api.pollPluginRequests(); await flush();
  assert.ok(w2.results[0].includes('"ok":false') && w2.results[0].includes("no snapshot"), w2.results[0]);
  assert.equal(w2.pushes.length, 0, "无快照不推空帧");
});

test("rule 27: a degraded frame that drops a field clears its record; payloads without rev are never collapsed", async () => {
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0]; wc.pushes.length = 0;     // 启动帧不计
  h.api.handlePayload(bigFrame()); h.api.handlePayload(bigFrame());
  assert.equal(isFull(wc.pushes[1]), false);
  const degraded = bigFrame();
  delete degraded.speed_history; delete degraded.speed_history_rev;
  h.api.handlePayload(degraded);
  assert.equal("speed_history" in pushesOf(wc)[2], false, "降级帧按字段缺失原样发送");
  assert.deepEqual(pushesOf(wc)[2].all_projects, { _ref: "unchanged", rev: "ap-1" });
  h.api.handlePayload(bigFrame());
  assert.equal(isFull(wc.pushes[3]), true, "缺失之后同一 rev 回来也必须全量（记录已作废）");
  /* 旧 zusage.py（无 rev 字段）或显式 null：永远不折叠 */
  const legacy = bigFrame();
  delete legacy.speed_history_rev; delete legacy.all_projects_rev;
  wc.pushes.length = 0;
  h.api.handlePayload(legacy); h.api.handlePayload(legacy);
  assert.deepEqual(wc.pushes.map(isFull), [true, true]);
  h.api.handlePayload({ recent: [], speed_history: null, speed_history_rev: "x" });
  assert.equal(pushesOf(wc)[2].speed_history, null);
  assert.equal(h.evalCode("sentRevByWc.size"), 0, "无可折叠字段时不留记录");
});

/* ---------- 规则 22 / 28：stats-wake ---------- */

test("stats-wake starts a frame immediately (no activity_min_ms wait), still honours the cooldown and ignores an in-flight query", async () => {
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0];
  wc.flags.focused = true;                                    // 聚焦：请求通道每拍执行，直调不受 5s 档限制
  assert.equal(h.lines.length, 1);
  h.bumpDb(); h.advance(300);                               // 越过 200ms 帧的冷却，仍在其 activity_min_ms 内
  h.api.maybeSpawn(); await flush();                        // db 已写但未满 activity_min_ms
  assert.equal(h.lines.length, 1, "基线：db 已写但未满 activity_min_ms(1500) → 不发（只排了限频补拉）");
  wc.queue.push({ action: "stats-wake", requestId: "w1" });
  await h.api.pollPluginRequests(); await flush();
  assert.equal(h.lines.length, 2, "不等 activity_min_ms：立即发起一帧");
  assert.ok(wc.results.at(-1).includes('"id":"w1"') && wc.results.at(-1).includes('"ok":true'), wc.results.at(-1));
  wc.queue.push({ action: "stats-wake", requestId: "w2" });
  await h.api.pollPluginRequests(); await flush();
  assert.equal(h.lines.length, 2, "在途查询未结算时忽略");
  assert.ok(wc.results.at(-1).includes('"id":"w2"') && wc.results.at(-1).includes('"ok":false'), wc.results.at(-1));
  await h.settle(6000);                                      // 慢帧 6s：规则 16 修订后本地帧冷却 16.5s
  wc.queue.push({ action: "stats-wake", requestId: "w3" });
  await h.api.pollPluginRequests(); await flush();
  assert.equal(h.lines.length, 2, "冷却期内不立即发起（仍受规则 16 约束）");
  h.advance(16600); h.runTimer(16550); await flush();         // 冷却到点的补拍就是唤醒帧
  assert.equal(h.lines.length, 3, "冷却满后放行，且不再受 activity_min_ms 约束");
  assert.equal(h.api.perfState().wakePending, false, "唤醒请求消费后清零");
});

/* ---------- 规则 26：诊断落盘门控 ---------- */

function diagFiles(h) { return h.writes.filter((w) => /[\\/]diag-\d+\.json$/.test(w.file)); }
function diagReads(h) { return h.injected.filter((s) => s.includes("window.__zusageDiag")).length; }

test("rule 26: the first frame always writes diag; later frames only while config.diag === true", async () => {
  for (const cfg of [{}, { diag: false }, { diag: 0 }, { diag: "true" }, { diag: null }]) {
    const h = harness({ cfg }); await flush();
    h.windows[0].diagReply = '{"mount":{"anchorRect":[1,2,3,4]}}';
    await h.settle(200);                                     // 启动首帧：pushCount === 1
    assert.equal(diagFiles(h).length, 1, "首帧恒写 diag-0.json: " + JSON.stringify(cfg));
    assert.equal(diagFiles(h)[0].file, path.join(FX, "runtime", "diag-0.json"));
    const written = JSON.parse(diagFiles(h)[0].data);
    assert.deepEqual(written.mount, { anchorRect: [1, 2, 3, 4] }, "渲染端 diag 原样落盘");
    assert.equal(written.pump.resident, true, "泵侧证据照旧附加");
    for (let i = 0; i < 29; i++) h.api.handlePayload({ recent: [] });
    await flush();
    assert.equal(diagFiles(h).length, cfg.diag === true ? 3 : 1,
      (cfg.diag === true ? "diag:true 恢复每 15 次收集（第 16、31 帧）" : "diag !== true 后续不写") + ": " + JSON.stringify(cfg));
  }
});

test("rule 26: a missing renderer diag keeps probing (at once after injection, then at the 15-frame cadence) until the boot diag lands", async () => {
  const h = harness(); await flush();                        // 注入成功：首份 diag 未落盘，立即补探一次（读回 null，不落盘）
  const wc = h.windows[0];
  assert.equal(diagReads(h), 1, "injectOverlay 成功后补探一次");
  assert.equal(diagFiles(h).length, 0);
  await h.settle(200);                                       // 首帧：恒收集
  assert.equal(diagReads(h), 2, "首帧恒探测");
  assert.equal(diagFiles(h).length, 0);
  for (let i = 0; i < 14; i++) h.api.handlePayload({ recent: [] });
  assert.equal(diagReads(h), 2, "第 2..15 帧不收集");
  wc.diagReply = '{"mount":{}}';
  h.api.handlePayload({ recent: [] }); await flush();        // 第 16 帧：续探并写成交付
  assert.equal(diagReads(h), 3);
  assert.equal(diagFiles(h).length, 1, "install_monitor.py 等到的注入证据终于落盘");
  for (let i = 0; i < 45; i++) h.api.handlePayload({ recent: [] });
  await flush();
  assert.equal(diagFiles(h).length, 1, "首帧交付完成后，缺省关不再写");
  assert.equal(diagReads(h), 3, "第 31、46 帧不再探测");
  h.setCfg({ diag: true });                                  // 排障时显式开启：恢复原节奏
  for (let i = 0; i < 14; i++) h.api.handlePayload({ recent: [] });
  assert.equal(diagReads(h), 3, "开启后也要等到下一个 15 次采集点");
  h.api.handlePayload({ recent: [] }); await flush();        // 第 76 帧
  assert.equal(diagReads(h), 4, "diag === true 后恢复每 15 次收集");
  assert.equal(diagFiles(h).length, 2);
});

test("rule 26: a (re)injection collects the still-missing boot diag at once, without waiting for a frame", async () => {
  /* 首帧可能早于注入（读回 null），空闲会话的下一帧要等到第 16 次推送——注入成功即补探，
   * install_monitor 才能及时拿到注入证据。夹具建 harness 时注入已完成（那次补探读回 null），
   * 所以用重注入路径钉「渲染端已有 diag」的场景。 */
  const h = harness(); await flush();
  const wc = h.windows[0];
  assert.equal(diagFiles(h).length, 0, "首帧之前没有任何落盘");
  wc.diagReply = '{"mount":{}}';
  wc.emit("did-finish-load"); await flush();                 // 重注入：渲染端已有 __zusageDiag
  assert.equal(diagFiles(h).length, 1, "注入成功即补探并落盘，不等下一帧");
  assert.equal(diagReads(h), 2, "建 harness 的首次注入补探一次 + 重注入补探一次");
  for (let i = 0; i < 16; i++) h.api.handlePayload({ recent: [] });
  await flush();
  assert.equal(diagFiles(h).length, 2, "首份落盘后回到门控：这 16 帧里只有首帧恒收集那一次");
});

test("rule 26: plugin state carries the diag boolean (only explicit true is true)", async () => {
  for (const cfg of [{}, { diag: true }, { diag: "true" }, { diag: 1 }]) {
    const h = harness({ cfg }); await flush();
    const s = h.windows[0].states.find((x) => x.includes("__zusagePluginUpdate("));
    assert.ok(s, "plugin state pushed at injection");
    const payload = JSON.parse(s.slice(s.indexOf("__zusagePluginUpdate(") + "__zusagePluginUpdate(".length, s.lastIndexOf(")")));
    assert.equal(payload.diag, cfg.diag === true, JSON.stringify(cfg));
    assert.equal(typeof payload.diag, "boolean");
  }
});

/* ---------- 规则 28：主进程后台节奏 ---------- */

function pollReads(h) { return h.injected.filter((s) => s.includes("__zusagePluginRequests")).length; }
function intervalOf(h, ms, name) {
  const hit = h.intervals.find((t) => t.ms === ms && (!name || t.fn.name === name));
  assert.ok(hit, "interval " + ms + (name ? " " + name : "") + " registered");
  return hit;
}

test("rule 28: pollPluginRequests runs every tick while focused, every 5s while unfocused-but-visible, never while hidden", async () => {
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0];
  const tick = intervalOf(h, 1000, "pollPluginRequests");
  assert.equal(typeof tick.fn, "function");
  wc.flags.focused = true;
  await h.api.pollPluginRequests(); await h.api.pollPluginRequests();
  assert.equal(pollReads(h), 2, "有窗口聚焦：每拍执行（节拍即 1000ms）");
  wc.flags.focused = false;                                  // 全部失焦但仍可见
  await h.api.pollPluginRequests();
  assert.equal(pollReads(h), 2, "失焦可见：5s 内不重复");
  h.advance(4900); await h.api.pollPluginRequests();
  assert.equal(pollReads(h), 2);
  h.advance(200); await h.api.pollPluginRequests();
  assert.equal(pollReads(h), 3, "满 5s 执行一次");
  wc.flags.visible = false;                                  // 全部隐藏
  h.advance(60000);
  tick.fn(); await tick.fn(); await h.api.pollPluginRequests();
  assert.equal(pollReads(h), 3, "全部隐藏：节拍的任务回调不执行（零 executeJavaScript）");
  /* 恢复可见：窗口事件立即补一拍，并取走排队的请求 */
  wc.queue.push({ action: "quota-poke", requestId: "pk1" });
  wc.flags.visible = true;
  wc.win.emit("show"); await flush();
  assert.equal(pollReads(h), 4, "恢复可见立即恢复");
  assert.equal(wc.queue.length, 0);
  assert.ok(wc.results.some((s) => s.includes('"id":"pk1"') && s.includes('"poked"')), "排队的请求被处理并回执");
  /* 哨兵：窗口事件全部丢失时，隐藏态的 1s 节拍零页面求值；窗口重新可见后自行恢复（失焦可见按 5s 档） */
  wc.flags.visible = false;
  tick.fn(); await tick.fn();
  assert.equal(pollReads(h), 4);
  wc.flags.visible = true;
  tick.fn(); await tick.fn();
  assert.equal(pollReads(h), 4, "刚恢复可见时距上一拍不足 5s：按失焦可见档不重复");
  h.advance(5000);
  await tick.fn();
  assert.equal(pollReads(h), 5, "事件丢失也不会永久暂停：满 5s 自行恢复");
  wc.flags.focused = true;
  await tick.fn(); await tick.fn();
  assert.equal(pollReads(h), 7, "回到聚焦：每拍执行");
  /* 失焦但仍可见的窗口判为 visible（5s 档） */
  wc.flags.focused = false;
  assert.equal(h.evalCode("windowActivity()"), "visible");
  wc.flags.focused = true;
  assert.equal(h.evalCode("windowActivity()"), "focused");
});

test("rule 28: hot reload may refresh hidden pages, but stats heartbeat stays paused; the resident guard keeps running", async () => {
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0];
  const hot = intervalOf(h, 5000), heartbeat = intervalOf(h, 30000);
  assert.equal(h.intervals.filter((t) => t.ms === 2000).length, 0, "非开发档没有 2s 节拍");
  wc.flags.visible = false;
  hot.fn();                                                  // 节拍内对账：进入全隐藏暂停态
  assert.equal(h.evalCode("mainPausedNow"), true);
  const lines0 = h.lines.length;
  h.bumpDb(); h.advance(100000);
  heartbeat.fn(); await flush();
  assert.equal(h.lines.length, lines0, "隐藏时兜底心跳不查询");
  h.setOverlay("window.revision=2;", 2);
  hot.fn(); await flush();
  assert.equal(h.injected.some((s) => s.includes("window.revision=2;")), false, "隐藏时热更节拍不重注入（mtime 轮询暂停）");
  /* 常驻 Python 的启停守卫不受暂停影响 */
  assert.notEqual(h.api.statsState().pyRes, null);
  h.setCfg({ resident: false });
  hot.fn();
  assert.equal(h.api.statsState().pyRes, null, "隐藏态下 resident:false 仍被即时回收");
  h.setCfg({ resident: true });
  /* 恢复可见：立即补一拍（热更 + 心跳） */
  wc.flags.visible = true;
  wc.win.emit("restore"); await flush();
  assert.equal(h.evalCode("mainPausedNow"), false);
  assert.equal(h.injected.some((s) => s.includes("window.revision=2;")), true, "恢复可见立即执行一拍热更");
  assert.equal(h.lines.length, lines0 + 1, "恢复可见立即补一拍心跳查询");
  /* 开发档允许页面热更，但统计心跳仍遵守全隐藏零查询 */
  const dev = harness({ cfg: { hot_reload: true } }); await flush(); await dev.settle(200);
  const dwc = dev.windows[0];
  dwc.flags.visible = false;
  dev.setOverlay("window.revision=2;", 2);
  intervalOf(dev, 2000).fn(); await flush();
  assert.equal(dev.injected.some((s) => s.includes("window.revision=2;")), true, "hot_reload === true：隐藏态照常热更");
  const dl = dev.lines.length;
  dev.bumpDb(); dev.advance(100000);
  intervalOf(dev, 30000).fn(); await flush();
  assert.equal(dev.lines.length, dl, "hot_reload === true：隐藏态统计心跳仍暂停");
});

test("rule 28: db events are throttled by the previous frame cost (300 / 800 / 1500ms) and a burst never postpones the check", async () => {
  const h = harness(); await flush(); await h.settle(200);   // 上一帧 200ms
  /* 只看 onDbEvent 刚新增的定时器（泵自己的限频补拉 / 冷却定时器会以 300 等档位出现在同一张表里） */
  const added = (file) => {
    const before = new Set(h.timers.keys());
    h.api.onDbEvent("change", file);
    return [...h.timers].filter(([k]) => !before.has(k)).map(([, t]) => t.ms);
  };
  assert.deepEqual(added("db.sqlite"), [300], "快帧（<300ms）→ 300ms 档");
  assert.deepEqual(added("db.sqlite-wal"), []);
  assert.deepEqual(added("db.sqlite-shm"), []);
  /* 按 onDbEvent 新增的定时器计数，不看整张表：夹具里还有别的 300ms 定时器（泵的限频补拉、注入完成后的 wants
   * 补拍），它们与去抖无关。原断言「全表恰一个 300ms」是这同一性质的近似写法。 */
  assert.deepEqual(added("db.sqlite"), [], "突发内后到事件不顺延、不叠加（节流而非尾随去抖）");
  assert.ok(h.api.statsState().timers.db, "那一个节流定时器仍在排程中");
  assert.deepEqual(added("other.sqlite"), [], "非本库文件忽略");
  /* 触发排程中的那一个节流定时器（按 id 不按档位：泵自己的限频补拉也是 300ms），并让由此发出的帧立即结算 */
  const fireDebounce = async () => {
    const id = h.api.statsState().timers.db;   // db 事件节流定时器的句柄（泵域内经作用域门控的定时器）
    assert.ok(id, "a db-event timer is pending");
    const timer = h.timers.get(id);
    assert.ok(timer, "the pending db-event timer is registered");
    h.timers.delete(id);
    timer.fn();
    await flush();
    await h.settle(1);
    assert.equal(h.api.statsState().timers.db, 0, "触发后不留悬空定时器");
  };
  h.bumpDb(); h.advance(5000);                               // 越过限频与冷却，让对账真的发查询
  const lines0 = h.lines.length;
  await fireDebounce();
  assert.equal(h.lines.length, lines0 + 1, "突发首事件起 300ms 必对账");
  h.api.statsSet({ lastQueryMs: 500 });
  assert.deepEqual(added("db.sqlite"), [800], "500ms 帧 → 800ms 档");
  await fireDebounce();
  h.api.statsSet({ lastQueryMs: 800 });
  assert.deepEqual(added("db.sqlite"), [1500], "≥800ms 帧 → 1500ms 档");
  await fireDebounce();
  h.api.statsSet({ lastQueryMs: 15000 });
  assert.deepEqual(added("db.sqlite"), [1500], "封顶 1500ms");
  await fireDebounce();
  h.api.statsSet({ lastQueryMs: 0 });
  assert.deepEqual(added("db.sqlite"), [300], "无耗时数据回到 300ms");
  await fireDebounce();
  /* 端到端：真实慢帧之后事件触发间隔落在 1500 档，且对账仍受规则 16 冷却 */
  h.advance(100000); h.bumpDb(); h.api.maybeSpawn(); await flush();
  await h.settle(6000);
  h.bumpDb();
  assert.deepEqual(added("db.sqlite"), [1500], "6s 慢帧 → 1500ms 档");
  h.advance(1500);                                          // 节流档位走完，对账发起
  const cooldownId = h.api.statsState().timers.db;
  h.timers.get(cooldownId).fn(); h.timers.delete(cooldownId); await flush();
  const cooldown = h.timerDelays().filter((ms) => ms > 15000 && ms < 15100);
  assert.equal(cooldown.length, 1, "1500ms 后的对账撞上冷却（修订后 16.5s 里剩 ~15s）→ 顺延而不是硬发");
});

test("rule 28: wants are reused for 5s (no per-cycle page eval) until a window signal invalidates them", async () => {
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0];
  const reads = () => h.injected.filter((s) => s.includes("var a=window.__zusageWantSids")).length;
  assert.equal(reads(), 1, "启动首拍求值一次");
  /* 启动首拍横跨注入完成：按作废代际丢弃（它读到的是注入完成之前的页面状态），注入完成的 300ms 补拍重读一次 */
  assert.equal(h.api.perfState().wantsCache.has(wc.id), false, "启动首拍的结果不进缓存");
  const procs0 = h.procs.length;
  h.runTimer(300); await flush();
  if (h.procs.length > procs0) await h.settle(200);
  const base = reads();
  assert.equal(base, 2, "注入完成的补拍重读一次");
  assert.equal(h.api.perfState().wantsCache.get(wc.id), JSON.stringify(wc.page), "重读的结果进缓存");
  h.bumpDb(); h.advance(4000); h.api.maybeSpawn(); await flush();
  assert.equal(reads(), base, "5s 内复用：不再逐拍求值");
  assert.equal(h.lines.length, 2, "查询照常发出（复用的是求值结果，不是查询）");
  await h.settle(200);
  h.bumpDb(); h.advance(1600); h.api.maybeSpawn(); await flush();   // 距上次求值 5800ms，且已过限频
  assert.equal(reads(), base + 1, "超过 5s 重新求值");
  assert.equal(h.lines.length, 3, "求值刷新后照常发查询");
  await h.settle(200);                                       // T2：这次求值进缓存
  /* 请求集未变不重算：db 未写、wants 未变 → 短路 */
  const lines0 = h.lines.length;
  h.advance(300); h.api.maybeSpawn(); await flush();
  assert.equal(h.lines.length, lines0, "请求集未变不重算");
  /* 渲染端自发的 pane 级换会话（无 IPC）：5s 内仍按旧 wants 查询 */
  wc.page.s.push("sB");
  h.bumpDb(); h.advance(1500); h.api.maybeSpawn(); await flush();   // 距 T2 2000ms：缓存仍新鲜
  assert.equal(reads(), base + 1);
  assert.equal(h.lines.length, lines0 + 1, "查询照常发出");
  assert.equal(h.lines.at(-1).includes('"sB"'), false, "最晚 5s 被看到");
  await h.settle(200);
  /* 窗口 IPC（焦点会话）使该窗 wants 缓存即时作废 */
  h.ipc.emit("zcode:sync-active-task-session", { sender: wc }, "sB");
  await flush();
  h.advance(1600);
  h.runTimer(800); await flush();                            // IPC 的 scheduleRetry(800)
  assert.equal(reads(), base + 2, "IPC 使缓存即时作废");
  assert.equal(h.lines.at(-1).includes('"sB"'), true, "新会话进入请求");
  /* 导航同样作废（T3 = 这次求值） */
  await h.settle(200);
  h.bumpDb(); h.advance(1600); h.api.maybeSpawn(); await flush();   // 距 T3 1800ms：复用，不重读
  const before = reads();
  assert.equal(before, base + 2);
  await h.settle(200);
  wc.emit("did-navigate");
  h.bumpDb(); h.advance(1600); h.api.maybeSpawn(); await flush();   // 距 T3 3400ms：本可复用，但导航已作废
  assert.equal(reads(), before + 1, "导航后重新求值");
  assert.equal(h.api.perfState().wantsCache.get(wc.id), JSON.stringify(wc.page), "重新求值的结果回填缓存");
});

/* ---------- issue #1049：会话重块（sub / agentUsage）按修订下发 ---------- */

/* 合成桌面帧：完整行带 heavy_rev 与两个重块；withBlocks=false 模拟 Python 对修订号未变的行省略重块。
 * 顶层 session 与 recent[0] 给两份独立对象（真实链路上线后就是两份拷贝）。 */
const heavyRow = (sid, rev, withBlocks = true) => Object.assign({ sid, title: sid, requests: 3, total: 30 },
  rev ? { heavy_rev: rev } : {},
  withBlocks ? { sub: { requests: 1, total: 11, active: false, list: [{ sid: sid + "_c1", active: false, last: 0 }] },
    agentUsage: { v: 1, session: { status: "complete", childrenCount: 1 } } } : {});
const heavyFrame = (rows) => ({ recent: rows, session: Object.assign({}, rows[0]), today: { requests: 3 } });
const heavyRowOf = (p) => p.session;
/* 让窗口声明「会还原 heavy_ref」的能力：页面 wants 串带 h:1，经一次真实的 wants 读回进泵 */
async function declareHeavy(h, wc) {
  /* 只作废 wants 缓存、不导航：导航会连带重注入链再作废一次代际（能力随代际作废是另一条规则） */
  await h.settle(0);                // 查询在途时 maybeSpawn 只排 300ms 补拍、不读 wants：先结算
  wc.page.h = 1;
  h.evalCode("invalidateWants(" + wc.id + ")");
  h.bumpDb(); h.api.maybeSpawn(); await flush();
  await h.settle(0);                // 结算这次对账可能发起的查询（没有在途查询时这一行被丢弃）
}

test("issue #1049: without a declared window the protocol stays off (no heavy in requests, rows pushed untouched)", async () => {
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0]; wc.pushes.length = 0;
  const frame = heavyFrame([heavyRow("sA", "H1"), heavyRow("sB", "H1b")]);
  h.api.handlePayload(frame); h.api.handlePayload(frame);
  for (const p of pushesOf(wc)) {
    assert.deepEqual(p.session.sub, frame.session.sub, "未声明能力的窗口两次都是整帧（旧浮层不认 heavy_ref）");
    assert.equal("heavy_ref" in p.session, false);
    assert.equal(p.recent[1].heavy_rev, "H1b", "修订号原样透传，其余键不动");
  }
  /* 经泵的响应路径：主进程照样记住重块，但没有声明能力的窗口就不带 heavy、不折 _ref */
  h.evalCode('runQuery({ sids: ["sA"], scopes: [] })');
  assert.deepEqual(JSON.parse(h.lines.at(-1)), { sids: ["sA"], scopes: [] }, "请求行不带 heavy：与改前逐字节同形");
  h.procs.at(-1).stdout.emit("data", Buffer.from(JSON.stringify(frame) + "\n")); await flush();
  assert.equal(h.api.statsState().heavyCache.size, 2, "主进程照样记住各会话的重块（能力到了即可用）");
  assert.equal("heavy_ref" in pushesOf(wc).at(-1).session, false);
  h.evalCode('runQuery({ sids: ["sA"], scopes: [] })');
  assert.equal("heavy" in JSON.parse(h.lines.at(-1)), false, "没有声明能力的窗口：请求行不带 heavy");
  await h.settle(0);
});

test("issue #1049: a declared window gets {_ref} for unchanged heavy blocks; omitted rows are refilled before they are stored or pushed", async () => {
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0];
  await declareHeavy(h, wc);
  wc.pushes.length = 0;
  const full = heavyFrame([heavyRow("sA", "H1"), heavyRow("sB", "H1b")]);
  /* ① 首帧：主进程还没有任何重块，请求也带空表开启协议——Python 只在请求带 heavy 键时才登记修订号，
   *   不带就永远拿不到第一个修订号（启动死锁，端到端探针实证）；响应全量，登记「已向本窗下发 H1 / H1b」 */
  h.evalCode('runQuery({ sids: ["sA"], scopes: [] })');
  assert.deepEqual(JSON.parse(h.lines.at(-1)).heavy, {}, "缓存为空也带 heavy: {} 开启协议");
  h.procs.at(-1).stdout.emit("data", Buffer.from(JSON.stringify(full) + "\n")); await flush();
  let p = pushesOf(wc)[0];
  assert.deepEqual(p.session.sub, full.session.sub, "首推全量");
  assert.equal("heavy_ref" in p.session, false);
  /* ② 之后的常驻请求行带上主进程已持有的修订号 */
  h.evalCode('runQuery({ sids: ["sA"], scopes: [] })');
  assert.deepEqual(JSON.parse(h.lines.at(-1)).heavy, { sA: "H1", sB: "H1b" });
  /* ③ Python 省略修订号未变的重块：先回填再存再推 */
  const omitted = { recent: [heavyRow("sA", "H1", false), heavyRow("sB", "H1b", false)],
    session: heavyRow("sA", "H1", false), today: { requests: 4 } };
  h.procs.at(-1).stdout.emit("data", Buffer.from(JSON.stringify(omitted) + "\n")); await flush();
  p = pushesOf(wc).at(-1);
  assert.deepEqual(p.session.heavy_ref, { _ref: "unchanged", rev: "H1" }, "已下发且修订号未变：折成 _ref");
  assert.equal("sub" in p.session, false, "推送里不带重块实体");
  assert.equal("agentUsage" in p.session, false);
  assert.deepEqual(p.recent[1].heavy_ref, { _ref: "unchanged", rev: "H1b" });
  assert.equal(p.today.requests, 4, "行外字段是新帧的值");
  const last = JSON.parse(JSON.stringify(h.api.statsState().lastGoodPayload));
  assert.deepEqual(last.session.sub, full.session.sub, "lastGoodPayload 存的是回填后的完整行（暖推 / need-full-snapshot 不缺块）");
  assert.deepEqual(last.recent[1].agentUsage, full.recent[1].agentUsage);
  assert.equal("heavy_ref" in last.session, false, "回填帧上没有 _ref 标记");
  /* ④ 修订号变了：全量下发、记录更新、下一帧请求带新修订号 */
  const changed = heavyFrame([heavyRow("sA", "H2"), heavyRow("sB", "H1b", false)]);
  h.evalCode('runQuery({ sids: ["sA"], scopes: [] })');
  h.procs.at(-1).stdout.emit("data", Buffer.from(JSON.stringify(changed) + "\n")); await flush();
  p = pushesOf(wc).at(-1);
  assert.deepEqual(p.session.sub, changed.session.sub, "修订号变化：重块全量");
  assert.equal("heavy_ref" in p.session, false);
  assert.deepEqual(p.recent[1].heavy_ref, { _ref: "unchanged", rev: "H1b" }, "同帧里未变的会话照常省");
  h.evalCode('runQuery({ sids: ["sA"], scopes: [] })');
  assert.deepEqual(JSON.parse(h.lines.at(-1)).heavy, { sA: "H2", sB: "H1b" }, "请求带新修订号");
  /* ⑤ 省略行的修订号主进程没有（缓存被清 / 常驻重启交错）：不回填、不折 _ref、不污染缓存 */
  h.procs.at(-1).stdout.emit("data", Buffer.from(JSON.stringify(
    { recent: [heavyRow("sA", "H9", false)], session: heavyRow("sA", "H9", false) }) + "\n")); await flush();
  p = pushesOf(wc).at(-1);
  assert.equal("sub" in p.session, false, "对不上的省略行按缺块降级，不拿旧缓存冒充");
  assert.equal("heavy_ref" in p.session, false);
  assert.equal(h.api.statsState().heavyCache.get("sA").rev, "H2", "缓存没被未知修订号覆盖");
  h.evalCode('runQuery({ sids: ["sA"], scopes: [] })');
  assert.deepEqual(JSON.parse(h.lines.at(-1)).heavy, { sA: "H2", sB: "H1b" }, "Python 回全量后自愈");
  await h.settle(0);
});

test("issue #1049: records are per window; the shared payload is never rewritten; navigation drops both the capability and the sent record", async () => {
  const h = harness({ windows: 2, cfg: { quota_enabled: false, reset_badge_enabled: false } });
  await flush(); await h.settle(200);
  const [a, b] = h.windows;
  await declareHeavy(h, a);
  a.pushes.length = 0; b.pushes.length = 0;
  const frame = heavyFrame([heavyRow("sA", "H1")]);
  const subObj = frame.session.sub;
  h.api.handlePayload(frame); h.api.handlePayload(frame);
  assert.equal(frame.session.sub, subObj, "共用原载荷对象未被改写");
  assert.deepEqual(parseUpdate(a.pushes[0]).session.sub, subObj, "声明了能力的窗口首推全量");
  assert.deepEqual(parseUpdate(a.pushes[1]).session.heavy_ref, { _ref: "unchanged", rev: "H1" });
  for (const s of b.pushes) assert.deepEqual(parseUpdate(s).session.sub, subObj, "未声明能力的窗口两帧都是整帧");
  /* A 导航：渲染端的粘性缓存与 pane 集合都换了——下发记录作废、能力随 wants 代际作废，先整帧 */
  a.pushes.length = 0;
  a.emit("did-navigate"); await flush();
  h.api.handlePayload(frame);
  assert.deepEqual(parseUpdate(a.pushes[0]).session.sub, subObj, "导航后第一帧全量");
  h.api.handlePayload(frame);
  assert.deepEqual(parseUpdate(a.pushes[1]).session.sub, subObj, "能力尚未重新声明：仍整帧");
  h.evalCode('runQuery({ sids: ["sA"], scopes: [] })');
  assert.equal("heavy" in JSON.parse(h.lines.at(-1)), false, "没有声明能力的窗口时请求行不带 heavy");
  /* 再次读到 h:1：能力恢复，下发记录从新代际重新累计 */
  await declareHeavy(h, a);
  a.pushes.length = 0;
  h.api.handlePayload(frame); h.api.handlePayload(frame);
  assert.deepEqual(parseUpdate(a.pushes[0]).session.sub, subObj);
  assert.deepEqual(parseUpdate(a.pushes[1]).session.heavy_ref, { _ref: "unchanged", rev: "H1" });
  /* 窗口销毁：能力与下发记录随活窗口集合释放（真实 Electron 里已销毁的 webContents 不再出现在
   * getAllWebContents；夹具窗口要自己报 isDestroyed） */
  a.emit("destroyed");
  a.isDestroyed = () => true;
  h.api.maybeSpawn(); await flush(); await h.settle(0);
  assert.equal(h.api.statsState().heavyCapByWc.has(a.id), false);
  assert.equal(h.api.statsState().heavySentByWc.has(a.id), false);
});

test("issue #1049: a row without a revision (one-shot process frame) is pushed in full and drops the window's record", async () => {
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0];
  await declareHeavy(h, wc);
  wc.pushes.length = 0;
  const frame = heavyFrame([heavyRow("sA", "H1")]);
  h.api.handlePayload(frame); h.api.handlePayload(frame);
  assert.deepEqual(parseUpdate(wc.pushes[1]).session.heavy_ref, { _ref: "unchanged", rev: "H1" });
  /* 一次性进程的帧：行没有 heavy_rev，渲染端拿到的是无修订号的全量——记录作废 */
  h.api.handlePayload(heavyFrame([heavyRow("sA", null)]));
  assert.deepEqual(parseUpdate(wc.pushes[2]).session.sub, frame.session.sub, "无修订号的行原样全量");
  assert.equal("heavy_rev" in parseUpdate(wc.pushes[2]).session, false);
  h.api.handlePayload(frame);
  assert.deepEqual(parseUpdate(wc.pushes[3]).session.sub, frame.session.sub, "记录已作废：同修订号先全量一次");
  h.api.handlePayload(frame);
  assert.deepEqual(parseUpdate(wc.pushes[4]).session.heavy_ref, { _ref: "unchanged", rev: "H1" }, "重新登记后照常省");
});

test("issue #1049: the pump diag block carries the last query cost, response size and heavy cache size", async () => {
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0];
  await declareHeavy(h, wc);
  h.evalCode('runQuery({ sids: ["sA"], scopes: [] })');
  h.advance(37);
  const line = JSON.stringify(heavyFrame([heavyRow("sA", "H1")])) + "\n";
  h.procs.at(-1).stdout.emit("data", Buffer.from(line)); await flush();
  wc.diagReply = '{"mount":{}}';
  h.evalCode("collectDiag()"); await flush();
  const written = diagFiles(h).map((f) => JSON.parse(f.data)).at(-1);
  assert.equal(written.pump.version, 11);
  assert.equal(written.pump.queryMs, 37, "上一帧查询墙钟耗时");
  assert.equal(written.pump.frameBytes, line.length - 1, "上一条常驻响应行的字节数（不含换行）");
  assert.equal(written.pump.heavyCached, 1, "已持有重块的会话数");
  assert.equal(written.pump.resident, true, "既有字段照旧");
});

test("issue #1049: a hidden window does not consume the sent record; the first frame after it is shown is full again", async () => {
  /* 规则 27 同款纪律（可见性门之后登记）：pushOnce 对隐藏窗口不推送。隐藏期间若照样记「已下发」，
   * 恢复可见后同修订号的帧会被折成 _ref，而渲染端没收到过那份全量。 */
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0];
  await declareHeavy(h, wc);
  wc.pushes.length = 0;
  h.api.handlePayload(heavyFrame([heavyRow("sA", "H1")]));
  assert.equal("heavy_ref" in parseUpdate(wc.pushes[0]).session, false, "可见时首推全量并登记");
  wc.flags.visible = false;                       // 全部隐藏
  const h2 = heavyFrame([heavyRow("sA", "H2")]);
  h.api.handlePayload(h2);
  assert.equal(wc.pushes.length, 1, "隐藏窗口不推送");
  wc.flags.visible = true; wc.win.emit("show"); await flush();   // 恢复可见：内核补推暖帧
  wc.pushes.length = 0;
  h.api.handlePayload(heavyFrame([heavyRow("sA", "H2")]));        // 同修订号：H2 没被记成已下发
  const first = parseUpdate(wc.pushes[0]).session;
  assert.equal("heavy_ref" in first, false, "恢复可见后的第一帧全量");
  assert.deepEqual(first.sub, h2.session.sub);
  h.api.handlePayload(heavyFrame([heavyRow("sA", "H2")]));
  assert.deepEqual(parseUpdate(wc.pushes[1]).session.heavy_ref, { _ref: "unchanged", rev: "H2" }, "登记之后照常省");
  await h.settle(0);
});

test("issue #1049: a row that carries a revision but no blocks (refill failed) is never recorded as sent", async () => {
  const h = harness(); await flush(); await h.settle(200);
  const wc = h.windows[0];
  await declareHeavy(h, wc);
  wc.pushes.length = 0;
  /* 回填失败的行（主进程缓存被清 / 常驻重启交错）：有修订号、没有块 */
  h.api.handlePayload({ recent: [heavyRow("sA", "H7", false)], session: heavyRow("sA", "H7", false), today: { requests: 3 } });
  const bare = parseUpdate(wc.pushes[0]).session;
  assert.equal("sub" in bare, false, "按缺块原样下发（不伪造）");
  assert.equal("heavy_ref" in bare, false, "没有块就没有可省的东西");
  const full = heavyFrame([heavyRow("sA", "H7")]);
  h.api.handlePayload(full);
  assert.deepEqual(parseUpdate(wc.pushes[1]).session.sub, full.session.sub, "没被登记：同修订号的第一份带块行全量");
  assert.equal("heavy_ref" in parseUpdate(wc.pushes[1]).session, false, "渲染端这时才学到缓存，之前不能折");
  h.api.handlePayload(full);
  assert.deepEqual(parseUpdate(wc.pushes[2]).session.heavy_ref, { _ref: "unchanged", rev: "H7" }, "之后照常省");
  await h.settle(0);
});
