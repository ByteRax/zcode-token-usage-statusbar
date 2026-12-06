"use strict";
// 会话资源中心挂载模块测试公共夹具（只服务 tests/extension-assets.test.cjs；
// 不从其它测试文件 import，遵循 tests.md 单文件可独立运行的纪律）。
// ctx 桩照 tests/helpers/extension-market-harness.cjs 的写法；worker 用内存桩子进程
// （PassThrough 流 + EventEmitter），同一 JSON 行协议，无真实子进程、完全确定性。
// 真实子进程用例（assets_query.py serve）在测试文件内单独装配，不走这里的桩。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");

const MOD_PATH = path.join(__dirname, "..", "..", "plugins", "zcode-token-usage-statusbar", "extension-assets.cjs");

const flush = async () => {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function errCode(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

/* ---------- 视图实例桩：notify / onDidClose 可观测 ---------- */
function makeView(doc, instanceId) {
  const view = {
    id: instanceId,
    notifyCalls: [],
    closeCbs: [],
    notify(uri) { view.notifyCalls.push(uri); },
    onDidClose(cb) { view.closeCbs.push(cb); },
  };
  void doc;
  return view;
}

/* ---------- 门面桩：listProjects / listSessions / readSession 讲宿主事实 §5 的形状 ---------- */
function createFacade(opts = {}) {
  const calls = { listProjects: [], listSessions: [], readSession: [] };
  const state = {
    projects: opts.projects || [
      { project: { kind: "app", projectId: "proj-1", sourceServerId: "local" }, title: "Alpha" },
      { project: { kind: "app", projectId: "proj-2", sourceServerId: "local" }, title: "Beta" },
    ],
    // 每个项目的成员行（可含「反归属」的坏行，权威校验要剔除）
    sessionsByProject: opts.sessionsByProject || { "proj-1": [], "proj-2": [] },
    summaries: opts.summaries || {},
    pendingError: opts.pendingError || null,   // 置为 {code} 时下一次门面调用抛错（一次性）
    stickyError: opts.stickyError || null,     // 置为 {code} 后所有门面调用都抛错（not-granted / host-unavailable 用例）
  };
  const throwIf = () => {
    const e = state.pendingError || state.stickyError;
    state.pendingError = null;
    if (e) throw errCode(e.code);
  };
  return {
    calls, state,
    listProjects: async (input) => {
      calls.listProjects.push(input);
      throwIf();
      return { projects: state.projects.map((p) => ({ project: { ...p.project }, title: p.title })) };
    },
    listSessions: async (input) => {
      calls.listSessions.push({ ...input });
      throwIf();
      const key = input && input.project && input.project.projectId;
      let rows = state.sessionsByProject[key] || [];
      if (typeof state.pageHook === "function") rows = state.pageHook(rows, input, calls.listSessions.length);
      rows = rows.map((r) => JSON.parse(JSON.stringify(r)));
      // 简化的宿主分页（宿主事实 §5：会话列表带 nextCursor?）：cursor 是偏移量，limit 截断并给下一页游标。
      // 不给 limit 或 limit 覆盖全部行时与旧行为一致（一次性返回全部、无 nextCursor）。
      let offset = 0;
      if (typeof input.cursor === "string" && /^\d+$/.test(input.cursor)) offset = parseInt(input.cursor, 10);
      const limit = Number.isInteger(input.limit) && input.limit > 0 ? input.limit : null;
      const slice = rows.slice(offset, limit ? offset + limit : undefined);
      if (limit && offset + limit < rows.length) return { sessions: slice, nextCursor: String(offset + limit) };
      return { sessions: slice };
    },
    readSession: async (input) => {
      calls.readSession.push({ ...input });
      throwIf();
      const row = state.summaries[input && input.sessionId];
      if (!row) throw errCode("forbidden");
      return JSON.parse(JSON.stringify(row));
    },
  };
}

function sessionRow(sessionId, projectId, extra = {}) {
  const row = {
    session: {
      kind: "app",
      workspacePath: extra.workspacePath !== undefined ? extra.workspacePath : "/synthetic/ws",
      sourceServerId: extra.sourceServerId !== undefined ? extra.sourceServerId : "local",
      sessionId,
      project: extra.project !== undefined ? extra.project
        : { kind: "app", projectId, sourceServerId: "local" },
    },
    title: extra.title !== undefined ? extra.title : "Synthetic " + sessionId,
    status: extra.status !== undefined ? extra.status : "idle",
    updatedAt: extra.updatedAt !== undefined ? extra.updatedAt : 1790000000000,
    archived: extra.archived === true,
  };
  if (extra.omitSession) delete row.session;
  return row;
}

/* ---------- ctx 桩 ---------- */
function createCtx(opts = {}) {
  const dataPath = opts.dataPath || fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-assets-"));
  const runtimeDir = opts.runtimeDir || fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-assets-rt-"));
  const pluginDir = opts.pluginDir || fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-assets-plugin-"));
  writeManifest(pluginDir, opts.manifest === "undeclared" ? "undeclared" : "declared");
  if (opts.config !== undefined) writeConfigFile(runtimeDir, opts.config);
  // 默认预置主桥标记（非 Zero-Patch）；opts.zeroPatch 时保持没有（测试零补丁形态）
  if (!opts.zeroPatch) fs.writeFileSync(path.join(runtimeDir, "inject-main.cjs"), "// harness bridge stub\n", "utf8");

  const slotUpdates = [];
  const logLines = [];
  const openedViews = [];
  const registeredViews = {};
  const registrationDisposables = [];
  const track = () => {
    const handle = { disposed: false, dispose() { handle.disposed = true; } };
    registrationDisposables.push(handle);
    return handle;
  };
  const views = {
    register(id, def) {
      registeredViews[id] = def;
      return track();
    },
    async open(id, scope) {
      openedViews.push({ id, scope });
      if (views.openBehavior === "fail") throw errCode("host-unavailable");
      if (views.openBehavior === "deferred") {
        // 打开在途：宿主既不 resolve 也不触发 onDidOpen，由测试按真实时序手动推进
        return new Promise((resolve) => { views.deferred.push(resolve); });
      }
      const def = registeredViews[id];
      if (def && typeof def.onDidOpen === "function") {
        const view = makeView(doc, "inst-" + String(views.instanceSeq++));
        openInstances.set(view.id, view);
        await Promise.resolve();   // 宿主在 open resolve 后才触发 onDidOpen（宿主事实 §4 的时序）
        def.onDidOpen(view);
      }
    },
    instanceSeq: 1,
    openBehavior: opts.openBehavior || "ok",
    deferred: [],
  };
  const openInstances = new Map();   // instanceId → view 桩（测试经 closeView 关闭）
  const facade = createFacade(opts.facade);
  const ctx = {
    extension: { id: "zcode-token-usage-statusbar", version: "1.5.31", path: pluginDir, dataPath },
    log: {
      info: (...a) => logLines.push(["info", ...a]),
      warn: (...a) => logLines.push(["warn", ...a]),
      error: (...a) => logLines.push(["error", ...a]),
    },
    slots: { update(itemId, patch, scope) { slotUpdates.push({ itemId, patch, scope }); } },
    views,
    sessions: opts.noSessions ? undefined : facade,
    env: { async get() { return { locale: opts.locale || "zh-CN" }; }, onDidChange() { return { dispose() {} }; } },
  };
  const doc = {};   // 占位：视图桩不依赖 DOM
  const runtimeListeners = new Set();
  const harness = {
    ctx, facade, slotUpdates, logLines, openedViews, registeredViews, registrationDisposables,
    runtimeDir, dataPath, pluginDir, openInstances,
    onRuntimeDirEvent(listener) {
      runtimeListeners.add(listener);
      return () => runtimeListeners.delete(listener);
    },
    emitRuntimeEvent(filename) {
      for (const l of Array.from(runtimeListeners)) l(filename);
    },
    resolveOpens() {
      for (const resolve of views.deferred.splice(0)) resolve();
    },
    openManually(defId) {
      // 模拟宿主为已 resolve 的 open 补发 onDidOpen（或用户从启动器手动打开）
      const def = registeredViews[defId || "session-assets"];
      const view = makeView(doc, "inst-" + String(views.instanceSeq++));
      openInstances.set(view.id, view);
      if (def && typeof def.onDidOpen === "function") def.onDidOpen(view);
      return view;
    },
    async closeView(instanceId) {
      const view = openInstances.get(instanceId);
      if (!view) return;
      openInstances.delete(instanceId);
      for (const cb of view.closeCbs.splice(0)) {
        try { cb(); } catch { /* ignore */ }
      }
    },
    viewNotifyCalls(instanceId) {
      const view = openInstances.get(instanceId);
      return view ? view.notifyCalls : [];
    },
    writeConfig(values) { writeConfigFile(runtimeDir, values); },
    readConfig() {
      try { return JSON.parse(fs.readFileSync(path.join(runtimeDir, "config.json"), "utf8")); } catch { return null; }
    },
    reqPath(requestId, seq) { return path.join(runtimeDir, reqFileName(requestId, seq)); },
    ackPath(requestId) { return path.join(runtimeDir, "assets-ack-" + requestId + ".json"); },
    cleanup() {
      try { fs.rmSync(dataPath, { recursive: true, force: true }); } catch { /* ignore */ }
      try { fs.rmSync(runtimeDir, { recursive: true, force: true }); } catch { /* ignore */ }
      try { fs.rmSync(pluginDir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
  return harness;
}

function writeManifest(pluginDir, kind) {
  fs.mkdirSync(path.join(pluginDir, ".zcode-plugin"), { recursive: true });
  const contribution = kind === "undeclared"
    ? { views: [{ id: "insights" }], commands: [{ id: "open-insights" }] }
    : {
      views: [{ id: "session-assets", title: { "zh-CN": "会话资源中心", "en-US": "Session Assets" }, scope: "app" }],
      commands: [],
    };
  const slots = kind === "undeclared"
    ? { "nav.primary": [{ id: "insights", target: { view: "insights" } }] }
    : { "sidePane.launcher": [{ id: "session-assets", title: { "zh-CN": "会话资源中心" }, target: { view: "session-assets" } }] };
  fs.writeFileSync(path.join(pluginDir, ".zcode-plugin", "plugin.json"), JSON.stringify({
    name: "zcode-token-usage-statusbar",
    extension: { contributes: contribution },
    slots,
  }));
}

function writeConfigFile(runtimeDir, values) {
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.writeFileSync(path.join(runtimeDir, "config.json"), JSON.stringify(values), "utf8");
}

function reqFileName(requestId, seq) {
  return "assets-req-" + String(seq).padStart(12, "0") + "-" + requestId + ".json";
}

/* 主进程视角：原子写一条请求（内容与文件名按分册 §1 的形状）。
 * 调用方给 undefined 的键不能覆盖默认值（直接展开会把 createdAt/ttlMs 变成 undefined，
 * JSON 序列化后缺键、被读取方判畸形）。 */
function writeReq(runtimeDir, req) {
  const name = reqFileName(req.requestId, req.seq);
  const body = { v: 1, createdAt: Date.now(), ttlMs: 15000, scope: null };
  for (const [k, v] of Object.entries(req)) {
    if (v !== undefined) body[k] = v;
  }
  fs.writeFileSync(path.join(runtimeDir, name), JSON.stringify(body), "utf8");
  return name;
}

function readAck(runtimeDir, requestId) {
  try {
    return JSON.parse(fs.readFileSync(path.join(runtimeDir, "assets-ack-" + requestId + ".json"), "utf8"));
  } catch {
    return null;
  }
}

function listRuntimeFiles(runtimeDir, re) {
  try {
    return fs.readdirSync(runtimeDir).filter((n) => re.test(n)).sort();
  } catch {
    return [];
  }
}

/* ---------- worker 桩：讲 assets_query.py serve 的 JSON 行协议 ----------
 * opts.scanPlan = {ticks, step?, total?, assetCount?}：模拟数据分册 §5.2 的分片推进——
 * 每个取数请求（open_scope 之后的 snapshot / list / sessions）先推进一片，ticks 片后 complete，
 * discoveredAssets 随片增长。默认（无 scanPlan）照旧一次性 complete。 */
function stubProgress(state, opts) {
  if (!opts.scanPlan) {
    return { state: "complete", doneSessions: 1, totalSessions: 1, discoveredAssets: opts.assetCount || 0 };
  }
  const s = state.scan;
  const done = s.left <= 0;
  return {
    state: done ? "complete" : "scanning",
    doneSessions: done ? s.total : s.total - s.left,
    totalSessions: s.total,
    discoveredAssets: done ? s.total : s.revealed,
  };
}

function stubStatus(state, opts) {
  if (opts.status) return opts.status;
  return opts.scanPlan && state.scan.left > 0 ? "partial" : "ready";
}

function stubAdvanceScan(state, opts) {
  if (!opts.scanPlan) return;
  const s = state.scan;
  if (s.left > 0) {
    s.left -= 1;
    s.revealed = Math.min(s.total, s.revealed + (opts.scanPlan.step || 1));
  }
}

function createStubWorker(opts = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const child = new EventEmitter();
  child.stdin = stdin;
  child.stdout = stdout;
  child.stderr = stderr;
  child.spawnArgs = null;
  child.state = { pings: 0, requests: [], opens: [], killed: 0, exitEmitted: false };
  if (opts.scanPlan) {
    child.state.scan = { left: opts.scanPlan.ticks, total: opts.scanPlan.total || opts.scanPlan.ticks, revealed: 0 };
  }
  child.exitCode = null;
  child.unref = () => {};
  child.kill = () => {
    child.state.killed += 1;
    if (child.state.exitEmitted) return;
    child.state.exitEmitted = true;
    child.exitCode = 0;
    setImmediate(() => child.emit("exit", 0, null));
  };
  child.emitSpawnError = (code) => setImmediate(() => child.emit("error", errCode(code)));
  child.emitExit = () => {
    if (child.state.exitEmitted) return;
    child.state.exitEmitted = true;
    child.exitCode = 1;
    setImmediate(() => child.emit("exit", 1, null));
  };

  let buf = "";
  stdin.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      handle(line);
    }
  });
  function reply(obj) { stdout.write(JSON.stringify(obj) + "\n"); }
  function handle(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    child.state.requests.push(msg);
    if (msg.op === "ping") {
      child.state.pings += 1;
      if (opts.failPing) reply({ id: msg.id, ok: false, error: { code: "unavailable", reason: "ping_refused" } });
      else reply({ id: msg.id, ok: true, v: 1, py: opts.py || "3.12" });
      return;
    }
    if (opts.hangOps && opts.hangOps.includes(msg.op)) return;   // 永不应答（超时用例）
    if (typeof opts.respond === "function") {
      const r = opts.respond(msg, child.state);
      if (r !== undefined) { reply(Object.assign({ id: msg.id }, r)); return; }
    }
    if (msg.op === "open_scope") {
      child.state.opens.push(msg);
      const n = Array.isArray(msg.sessions) ? msg.sessions.length : 0;
      reply({
        id: msg.id, ok: true, status: stubStatus(child.state, opts),
        scope: { kind: msg.scope && msg.scope.kind },
        progress: stubProgress(child.state, opts),
        revision: 7, counts: { assets: opts.assetCount || 0, referenceRows: 0 },
        refreshing: false, diagnostics: {},
      });
      void n;
      return;
    }
    if (msg.op === "snapshot") {
      stubAdvanceScan(child.state, opts);   // 每个取数请求先推进一片（数据分册 §5.2）
      reply({
        id: msg.id, ok: true, status: stubStatus(child.state, opts), scope: { kind: "project" },
        progress: stubProgress(child.state, opts),
        revision: 7, counts: { assets: opts.assetCount || 0, referenceRows: 0 },
        refreshing: false, diagnostics: {},
      });
      return;
    }
    if (msg.op === "list" || msg.op === "sessions") {
      stubAdvanceScan(child.state, opts);
      const done = !opts.scanPlan || child.state.scan.left <= 0;
      reply({
        id: msg.id, ok: true, items: opts.items || [],
        complete: done, filteredCount: opts.items ? opts.items.length : 0,
        counts: { assets: opts.assetCount || 0 }, revision: 7,
        progress: stubProgress(child.state, opts),
      });
      return;
    }
    if (msg.op === "detail") { reply({ id: msg.id, ok: true, asset: { assetId: msg.assetId } }); return; }
    if (msg.op === "references") { reply({ id: msg.id, ok: true, items: [], nextCursor: null }); return; }
    reply({ id: msg.id, ok: false, error: { code: "invalid_input", reason: "unknown_op" } });
  }
  return child;
}

/* spawnWorker 注入面：记录 spawn 调用并按 plan 返回桩。plan 项：
 * "ok" → 讲协议的桩；"error" → 下一拍 emit error（候选让位）；函数 → 自定义桩。 */
function createSpawnRecorder(opts = {}) {
  const calls = [];
  const workers = [];
  const plan = opts.plan || ["ok"];
  const spawnWorker = (cmd, args, spawnOpts) => {
    calls.push({ cmd, args, opts: spawnOpts });
    const item = plan[Math.min(calls.length - 1, plan.length - 1)];
    let child;
    if (typeof item === "function") child = item(cmd, args);
    else if (item === "error") {
      child = createStubWorker(opts);
      child.emitSpawnError("ENOENT");
    } else child = createStubWorker(opts);
    workers.push(child);
    return child;
  };
  spawnWorker.calls = calls;
  spawnWorker.workers = workers;
  spawnWorker.last = () => workers[workers.length - 1] || null;
  return spawnWorker;
}

/* ---------- 视图页夹具（extension-view-assets.test.cjs 用）：极小 DOM + 假 window.zcode ---------- */
class FakeEl {
  constructor(doc, tag) {
    this.tagName = String(tag || "div").toUpperCase();
    this.children = [];
    this.attributes = {};
    this.className = "";
    this.textContent = "";
    Object.defineProperty(this, "doc", { value: doc, enumerable: false });
    Object.defineProperty(this, "parentElement", { value: null, writable: true, configurable: true, enumerable: false });
  }
  get classList() {
    const self = this;
    return {
      add(...cs) { cs.forEach((c) => { if (!self.className.includes(c)) self.className = (self.className + " " + c).trim(); }); },
      remove(...cs) { self.className = self.className.split(/\s+/).filter((x) => x && !cs.includes(x)).join(" "); },
      toggle(c, on) { if (on) self.classList.add(c); else self.classList.remove(c); },
    };
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; }
  appendChild(child) {
    if (!child || typeof child !== "object") return child;
    this.children.push(child);
    try { Object.defineProperty(child, "parentElement", { value: this, configurable: true, enumerable: false }); } catch { /* ignore */ }
    return child;
  }
  addEventListener(ev, fn) { this.handlers = this.handlers || {}; this.handlers[ev] = fn; }
  text() { return this.textContent + this.children.map((c) => c.text ? c.text() : "").join(" "); }
  all(sel) {
    const out = [];
    const walk = (n) => n.children.forEach((c) => { if (c.tagName && (!sel || c.tagName === sel.toUpperCase())) out.push(c); walk(c); });
    walk(this);
    return out;
  }
}

function mkDoc() {
  const doc = {
    createdTags: [],
    documentElement: { dataset: {} },
  };
  doc.createElement = (tag) => {
    doc.createdTags.push(String(tag).toLowerCase());
    return new FakeEl(doc, tag);
  };
  doc.getElementById = (id) => doc.registry[id] || null;
  doc.registry = {};
  return doc;
}

/* 载入视图页（内容是 HTML，取 <script> 段在 vm 里跑）。tools 是 assets_snapshot 等的桩。 */
function loadAssetsView(file, tools, opts = {}) {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "plugins", "zcode-token-usage-statusbar", file), "utf8");
  const script = src.match(/<script>([\s\S]*?)<\/script>/)[1];
  const doc = mkDoc();
  ["tTitle", "tBadge", "content"].forEach((id) => { doc.registry[id] = new FakeEl(doc, "div"); });
  const window = {
    zcode: {
      ready: () => Promise.resolve(),
      hostContext: { theme: opts.theme || "dark", locale: opts.locale || "zh-CN" },
      subscribe(fn) { window.zcode.__ctxSub = fn; },
      onResourceUpdated(fn) { window.zcode.__resUpdated = fn; },
      subscribeResource() {},
      callTool: async (name, input) => {
        window.__calls.push({ name, input: JSON.parse(JSON.stringify(input)) });
        const fn = tools[name];
        if (!fn) return { error: { code: "unavailable" } };
        return fn(input);
      },
    },
  };
  window.__calls = [];
  const sandbox = { window, document: doc, setTimeout, clearTimeout, console, URL };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: file });
  const flush = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); };
  return {
    doc, window,
    calls: () => window.__calls,
    get: (id) => doc.registry[id],
    fireResource: (uri) => window.zcode.__resUpdated && window.zcode.__resUpdated(uri || "ui://zusage/session-assets/state"),
    content: () => doc.registry.content,
    badge: () => doc.registry.tBadge,
    htmlText: () => doc.registry.content.text(),
    flush,
  };
}

const loadMount = () => require(MOD_PATH);

module.exports = {
  loadMount, createCtx, createFacade, sessionRow, makeView,
  writeReq, readAck, listRuntimeFiles, reqFileName, writeManifest, writeConfigFile,
  createStubWorker, createSpawnRecorder,
  loadAssetsView, errCode, flush, wait,
};
