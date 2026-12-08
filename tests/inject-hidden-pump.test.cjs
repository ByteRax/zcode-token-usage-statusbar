"use strict";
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
const UPDATE = "window.__zusageUpdate && window.__zusageUpdate(";
const WANTS = "var a=window.__zusageWantSids";
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const payloadOf = (script) => JSON.parse(script.slice(UPDATE.length, script.lastIndexOf(")")));

function harness({ windows = 1, legacyVisibility = false, quotaThrows = false } = {}) {
  const timers = new Map();
  const intervals = [];
  const procs = [];
  const lines = [];
  const wcs = [];
  const wins = new Map();
  const cfg = { quota_enabled: true, reset_badge_enabled: false };
  let nextId = 0;
  let now = 100000;
  let stamp = 1;
  let relayPumps = 0;
  let petEvents = 0;
  let quotaTicks = 0;
  const quotaExtras = [];
  const providerUpdates = [];
  const providerTicks = [];
  const app = new EventEmitter();
  app.getPath = () => path.join(FX, "home");
  app.getVersion = () => "fixture";
  const ipc = new EventEmitter();
  class Clock extends Date { static now() { return now; } }
  const mockFs = {
    readFileSync: (file) => String(file).endsWith("config.json") ? JSON.stringify(cfg)
      : mainRuntime.isRuntimeModule(file) ? mainRuntime.readRuntimeModule(file)
        : /(?:^|[\\/])(?:overlay|turn-stats)\.js$/.test(String(file)) ? "void 0;" : "",
    statSync: (file) => ({ mtimeMs: String(file).includes("db.sqlite") ? stamp : 1, size: 1 }),
    existsSync: () => false,
    watch: () => ({ on() {}, close() {} }),
    writeFileSync() {},
  };
  function spawn() {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = new EventEmitter();
    proc.stdin.writable = true;
    proc.stdin.write = (line, cb) => { lines.push(String(line)); if (cb) cb(); };
    proc.kill = () => { proc.killed = true; };
    procs.push(proc);
    return proc;
  }
  function addWindow() {
    const wc = new EventEmitter();
    const win = new EventEmitter();
    const flags = { visible: true, minimized: false, focused: false };
    Object.assign(win, {
      isVisible: () => flags.visible,
      isMinimized: () => flags.minimized,
      isFocused: () => flags.focused,
    });
    Object.assign(wc, {
      id: wcs.length + 1,
      win,
      flags,
      pushes: [],
      diagReads: 0,
      getType: () => "window",
      isDestroyed: () => false,
      isLoading: () => false,
      getURL: () => HOST_URL,
      executeJavaScript: (script) => {
        if (script.includes(WANTS)) return JSON.stringify({ s: ["sid"], w: {}, p: {} });
        if (String(script).slice(0, UPDATE.length) === UPDATE) wc.pushes.push(script);
        if (script.includes("window.__zusageDiag")) wc.diagReads++;
        return Promise.resolve(null);
      },
    });
    wcs.push(wc);
    wins.set(wc.id, win);
    return wc;
  }
  for (let i = 0; i < windows; i++) addWindow();
  const sandbox = vm.createContext({
    __dirname: path.join(FX, "runtime"),
    console: { error() {} },
    Buffer,
    Date: Clock,
    process: { uptime: () => 1, platform: process.platform, resourcesPath: path.join(FX, "resources"), execPath: process.execPath, env: {} },
    module: { exports: {} },
    setTimeout: (fn, ms) => { const id = ++nextId; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { const id = ++nextId; intervals.push({ fn, ms, id }); return id; },
    clearInterval: (id) => {
      const index = intervals.findIndex((item) => item.id === id);
      if (index >= 0) intervals.splice(index, 1);
    },
    require(name) {
      if (name === "fs") return mockFs;
      if (["path", "url", "crypto"].includes(name)) return require(name);
      if (name === "electron") return {
        app,
        ipcMain: ipc,
        webContents: { getAllWebContents: () => wcs },
        BrowserWindow: class { static fromWebContents(wc) { return wins.get(wc.id) || null; } },
      };
      if (name === "child_process") return { spawn, execFile() {} };
      if (name === "./main-supervisor.cjs") return mainRuntime.supervisor();
      if (name === "./plugin-updater.cjs") return { createUpdater: () => ({ status: () => ({}), tick: async () => {}, request: async () => {}, noteRuntimeAcked() {} }), updateConfig: async () => {} };
      if (name === "./quota-client.cjs") return {
        resolveQuotaPaths: () => ({}), decryptValue: () => null, deriveCipherKey: () => null,
        createQuotaClient: () => ({
          view: () => { if (quotaThrows) throw new Error("quota exploded"); return { remaining: 88 }; },
          setProviders(providers, sources) { providerUpdates.push({ providers, sources }); },
          tick() { quotaTicks++; providerTicks.push({ at: Date.now(), providers: providerUpdates.at(-1) || null }); },
          sourcesConfig: () => [],
          noteSnapshotExtras(extras) { quotaExtras.push(extras); }, credentialsChanged() {}, dispose() {}, refresh: () => false,
          refreshSource: () => false, pokeReset: () => 0,
        }),
      };
      return {};
    },
  });
  const kernel = legacyVisibility ? source.replace(
    /      visibility: \{[\s\S]*?      \},\n/, "") : source;
  assert.notEqual(kernel.includes("visibility: {"), legacyVisibility, "legacy loader anchor");
  vm.runInContext(kernel, sandbox);
  sandbox.__relayPump = () => { relayPumps++; };
  sandbox.__petEvent = () => { petEvents++; };
  sandbox.__wc = wcs[0];
  vm.runInContext("mobileRelay={pump:()=>__relayPump()};petLibrary={onDbEvent:()=>__petEvent()};", sandbox);
  const api = sandbox.module.exports.__zusageTest;
  return {
    api,
    wcs,
    lines,
    procs,
    timers,
    intervals,
    flush,
    replaceWindow(oldWc) {
      oldWc.emit("destroyed");
      const replacement = new EventEmitter();
      Object.setPrototypeOf(replacement, Object.getPrototypeOf(oldWc));
      Object.assign(replacement, oldWc, { pushes: [] });
      wcs[0] = replacement;
      wins.set(replacement.id, oldWc.win);
      app.emit("web-contents-created", {}, replacement);
      sandbox.__wc = replacement;
      return replacement;
    },
    counts: () => ({ relayPumps, petEvents, quotaTicks }),
    quotaExtras,
    providerUpdates,
    providerTicks,
    wantsReads: () => api ? sandbox.webContents : null,
    evalCode: (code) => vm.runInContext(code, sandbox),
    debugWindow() {
      const group = vm.runInContext("module.exports.__zusageTest.mainRuntimeEvidence().groups['stats-pump'].generation", sandbox);
      return { activity: vm.runInContext("windowActivity()", sandbox), paused: vm.runInContext("mainPausedNow", sandbox),
        hidden: vm.runInContext("[...hiddenWindows]", sandbox), group };
    },
    runTimer(ms) {
      const entry = [...timers].find(([, timer]) => timer.ms === ms);
      assert.ok(entry, `missing timer ${ms}; pending ${JSON.stringify([...timers.values()].map((t) => t.ms))}`);
      timers.delete(entry[0]);
      entry[1].fn();
    },
    runTimerId(id) {
      assert.ok(timers.has(id), `missing timer id ${id}`);
      const timer = timers.get(id);
      timers.delete(id);
      timer.fn();
    },
    bumpDb() { stamp++; },
    advance(ms) { now += ms; },
    async settle(frame = { recent: [], session: { sid: "sid" }, today: {}, marker: "live" }) {
      procs.at(-1).stdout.emit("data", Buffer.from(JSON.stringify(frame) + "\n"));
      await flush();
    },
  };
}

function revFrame(rev, marker) {
  return {
    recent: [], session: { sid: "sid" }, today: {}, marker,
    speed_history: { turns: [{ t: 1, marker }] }, speed_history_rev: rev,
  };
}

test("PUMP-04: hidden wants settlement forces a fresh visible reconciliation", async () => {
  const h = harness({ windows: 2 });
  await flush(); await h.settle();
  const [a, b] = h.wcs;
  let release;
  a.flags.visible = false;
  const realExec = b.executeJavaScript;
  b.executeJavaScript = (script) => {
    if (script.includes(WANTS)) return new Promise((resolve) => { release = () => resolve(JSON.stringify({ s: ["new-sid"], w: {}, p: {} })); });
    return realExec(script);
  };
  h.bumpDb(); h.advance(10000);
  h.api.maybeSpawn(); await flush();
  assert.equal(h.api.statsState().collectingWants, true);
  b.flags.visible = false;
  release(); await flush();
  assert.equal(h.api.statsState().collectingWants, false);
  b.flags.visible = true; b.win.emit("show"); await flush();
  await h.settle();
  const before = h.lines.length;
  h.api.hotTickBody(); await flush();
  assert.equal(h.lines.length, before, "recovered cached wants must not leave a second forced query");
});

test("PUMP-05: an older push acknowledgement cannot clear a failed restore debt", async () => {
  const h = harness();
  await flush(); await h.settle();
  const wc = h.wcs[0];
  const realExec = wc.executeJavaScript;
  let resolveOld;
  let restore = false;
  let resolveRestore;
  let rejectRestore = true;
  let resolveRetry;
  wc.executeJavaScript = (script) => {
    if (!script.startsWith(UPDATE)) return realExec(script);
    if (restore) {
      return new Promise((resolve, reject) => {
        if (rejectRestore) resolveRestore = () => reject(new Error("restore rejected"));
        else resolveRetry = resolve;
      });
    }
    return new Promise((resolve) => { resolveOld = resolve; });
  };
  h.api.handlePayload(revFrame("r1", "one"));
  wc.flags.visible = false;
  h.api.handlePayload(revFrame("r2", "two"));
  wc.flags.visible = true;
  restore = true;
  wc.win.emit("show");
  await flush();
  assert.equal(wc.pushes.length, 2, "the old push and restore push were attempted");
  assert.ok(resolveRestore, "restore push is pending");
  resolveOld(null); await flush();
  resolveRestore(); await flush();
  assert.equal(h.evalCode("hiddenWindows.has(__wc.id)"), true, "restore rejection preserves debt");
  rejectRestore = false;
  const before = wc.pushes.length;
  assert.equal(h.evalCode("hiddenWindows.has(__wc.id)"), true);
  h.evalCode("restoreHiddenWindow(__wc)"); await flush();
  assert.ok(resolveRetry, "the failed restore remains owed until its own success");
  resolveRetry(null); await flush();
  assert.equal(h.evalCode("hiddenWindows.has(__wc.id)"), false);
});

test("PUMP-05: every document lifecycle boundary invalidates a pending restore acknowledgement", async () => {
  for (const event of ["did-start-navigation", "did-navigate", "destroyed", "re-injection", "dead-window-sweep"]) {
    const h = harness();
    await flush(); await h.settle();
    const wc = h.wcs[0];
    const realExec = wc.executeJavaScript;
    let rejectRestore;
    wc.executeJavaScript = (script) => script.startsWith(UPDATE)
      ? new Promise((resolve, reject) => { rejectRestore = () => reject(new Error("stale restore")); })
      : realExec(script);
    h.api.handlePayload(revFrame("r1", "one"));
    wc.flags.visible = false;
    h.api.handlePayload(revFrame("r2", "two"));
    wc.flags.visible = true;
    wc.win.emit("show");
    await flush();
    assert.equal(h.evalCode("restorePushByWc.has(__wc.id)"), true);
    if (event === "did-start-navigation") wc.emit(event, {}, HOST_URL, false, true);
    else if (event === "re-injection") h.evalCode("injectOverlay(__wc, true)");
    else if (event === "dead-window-sweep") h.evalCode("pruneDeadWindows(new Set())");
    else wc.emit(event);
    assert.equal(h.evalCode("restorePushByWc.has(__wc.id)"), false, event);
    rejectRestore(); await flush();
    assert.equal(h.evalCode("hiddenWindows.has(__wc.id)"), false, event + " ignores the old rejection");
  }
});

test("PUMP-06: a restored old WebContents cannot clear the same-id replacement's debt", async () => {
  const h = harness();
  await flush(); await h.settle();
  const oldWc = h.wcs[0];
  const pending = [];
  const realExec = oldWc.executeJavaScript;
  oldWc.executeJavaScript = (script) => {
    if (!script.startsWith(UPDATE)) return realExec(script);
    let settle;
    const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    pending.push(settle);
    return promise;
  };
  oldWc.flags.visible = false;
  h.api.handlePayload(revFrame("old", "old"));
  oldWc.flags.visible = true;
  oldWc.win.emit("show");
  await flush();
  const oldRestore = pending[pending.length - 1];
  const wc = h.replaceWindow(oldWc);
  wc.flags.visible = false;
  h.api.handlePayload(revFrame("new", "new"));
  wc.flags.visible = true;
  wc.win.emit("show");
  await flush();
  assert.equal(h.evalCode("hiddenWindows.has(__wc.id)"), true);
  oldRestore.resolve(null); await flush();
  assert.equal(h.evalCode("hiddenWindows.has(__wc.id)"), true, "old success preserves replacement debt");
  pending[pending.length - 1].reject(new Error("replacement restore failed"));
  await flush();
  assert.equal(h.evalCode("hiddenWindows.has(__wc.id)"), true);
});

test("PUMP-01: stable hidden windows issue no wants/query/push/diag; DB fanout and quota stay independent", async () => {
  const h = harness();
  await flush(); await h.settle();
  const wc = h.wcs[0];
  wc.pushes.length = 0;
  wc.flags.visible = false;
  const before = h.lines.length;
  const quotaBefore = h.counts().quotaTicks;
  h.bumpDb();
  h.api.onDbEvent("rename", "db.sqlite-wal");
  h.runTimerId(h.api.statsState().timers.db);
  await flush();
  assert.equal(h.lines.length, before, "hidden DB event must not open a desktop query");
  assert.equal(wc.pushes.length, 0);
  assert.deepEqual([h.counts().relayPumps, h.counts().petEvents], [1, 1]);
  h.api.handlePayload(revFrame("hidden-1", "drained"));
  h.evalCode("collectDiag()");
  await flush();
  assert.equal(wc.pushes.length, 0, "in-flight results and diagnostics must not eval a hidden page");
  assert.equal(h.api.statsState().lastGoodPayload.marker, "drained", "the in-flight result still becomes the recovery baseline");
  assert.ok(h.counts().quotaTicks > quotaBefore, "independent quota tick was not paused");
});

test("PUMP-02/03: wants settling after hide cannot start a query or poison cached request state", async () => {
  const h = harness();
  await flush(); await h.settle();
  const wc = h.wcs[0];
  const realExec = wc.executeJavaScript;
  let blockWants = true;
  let release;
  wc.executeJavaScript = (script) => {
    if (script.includes(WANTS) && blockWants) return new Promise((resolve) => {
      release = () => { blockWants = false; resolve(JSON.stringify({ s: ["new-sid"], w: {}, p: {} })); };
    });
    return realExec(script);
  };
  h.bumpDb(); h.advance(10000);
  const before = h.lines.length;
  const oldWants = h.api.statsState().lastWants;
  h.api.maybeSpawn();
  await flush();
  assert.equal(h.api.statsState().collectingWants, true);
  wc.flags.visible = false;
  h.api.syncMainCadence();
  release();
  await flush();
  assert.equal(h.api.statsState().collectingWants, false);
  assert.equal(h.lines.length, before);
  assert.equal(h.api.statsState().lastWants, oldWants, "hidden settlement must not publish lastWants/lastStamp");
  wc.flags.visible = true;
  wc.win.emit("show");
  await flush();
  assert.equal(h.lines.length, before + 1, "visible recovery reconciles the discarded wants");
  await h.settle();
});

test("PUMP-05: only the restored window receives the latest complete frame; revs are not consumed while hidden", async () => {
  const h = harness({ windows: 2 });
  await flush(); await h.settle();
  const [a, b] = h.wcs;
  h.api.handlePayload(revFrame("r1", "one"));
  a.pushes.length = 0; b.pushes.length = 0;
  a.flags.visible = false; b.flags.visible = false;
  h.api.handlePayload(revFrame("r2", "two"));
  assert.equal(a.pushes.length + b.pushes.length, 0);
  b.flags.visible = true;
  b.win.emit("show");
  await flush();
  assert.equal(a.pushes.length, 0, "hidden A receives nothing");
  assert.equal(b.pushes.length, 1, "B receives one immediate recovery frame");
  const recovered = payloadOf(b.pushes[0]);
  assert.equal(recovered.marker, "two");
  assert.equal(recovered.quota.remaining, 88);
  assert.equal(recovered.speed_history.turns[0].marker, "two", "recovery cannot be a _ref to an unsent revision");
  await h.settle();
  b.flags.visible = false;
  const bCount = b.pushes.length;
  a.flags.visible = true;
  a.win.emit("restore");
  await flush();
  assert.equal(a.pushes.length, 1, "A receives its own full recovery frame");
  assert.equal(b.pushes.length, bCount, "B is not pushed again");
  assert.equal(payloadOf(a.pushes[0]).speed_history.turns[0].marker, "two");
  b.diagReads = 0;
  h.evalCode("collectDiag()");
  assert.equal(b.diagReads, 0, "visible A does not make hidden B run diagnostics");
  await h.settle();
});

test("PUMP-05: a rejected recovery push keeps a full-frame debt for the next sentinel", async () => {
  const h = harness();
  await flush(); await h.settle();
  const wc = h.wcs[0];
  h.api.handlePayload(revFrame("r1", "one"));
  wc.pushes.length = 0;
  wc.flags.visible = false;
  h.api.handlePayload(revFrame("r2", "two"));
  wc.flags.visible = true;
  const realExec = wc.executeJavaScript;
  let rejectNext = true;
  wc.executeJavaScript = (script) => {
    if (rejectNext && script.startsWith(UPDATE)) {
      rejectNext = false;
      return Promise.reject(new Error("renderer gone"));
    }
    return realExec(script);
  };
  wc.win.emit("show");
  await flush();
  assert.equal(wc.pushes.length, 0);
  h.api.hotTickBody();
  await flush();
  assert.equal(wc.pushes.length, 1, "the failed recovery is retried without a DB write");
  assert.equal(payloadOf(wc.pushes[0]).speed_history.turns[0].marker, "two");
  await h.settle();
});

test("PUMP-04: hot-tick sentinel reconciles a hidden same-stamp DB write without a show event", async () => {
  const h = harness();
  await flush(); await h.settle();
  const wc = h.wcs[0];
  wc.flags.visible = false;
  h.api.hotTickBody();
  const before = h.lines.length;
  h.api.onDbEvent("rename", "db.sqlite-wal");
  h.runTimerId(h.api.statsState().timers.db);
  await flush();
  assert.equal(h.lines.length, before);
  wc.flags.visible = true;
  h.api.hotTickBody();
  await flush();
  assert.equal(h.lines.length, before + 1, "dirty sentinel forces reconciliation even if mtime did not change");
  await h.settle();
});

test("PUMP-08: visible windows retain the resident process for 30 minutes; hidden idle may still reclaim", async () => {
  const h = harness();
  await flush(); await h.settle();
  const proc = h.api.statsState().pyRes.proc;
  assert.equal(h.api.statsState().timers.idle, 0, "visible resident has no idle-kill slot");
  h.advance(30 * 60 * 1000);
  h.api.hotTickBody();
  assert.equal(h.api.statsState().pyRes.proc, proc);
  assert.equal(proc.killed, undefined);
  h.wcs[0].flags.visible = false;
  h.api.hotTickBody();
  const idleTimer = h.api.statsState().timers.idle;
  h.advance(60000); h.api.hotTickBody();
  assert.equal(h.api.statsState().timers.idle, idleTimer, "repeated visibility notifications do not renew the idle deadline");
  h.runTimer(h.api.statsState().residentIdleMs);
  assert.equal(h.api.statsState().pyRes, null, "hidden idle remains bounded and does not restart");
});

test("PUMP-08/10: hidden crash recovery waits for visibility and starts only one resident", async () => {
  const h = harness();
  await flush(); await h.settle();
  const proc = h.api.statsState().pyRes.proc;
  h.wcs[0].flags.visible = false;
  h.api.hotTickBody();
  const spawned = h.procs.length;
  proc.emit("close", 1);
  assert.equal(h.api.statsState().pending.restart, false);
  assert.equal(h.procs.length, spawned, "hidden crash does not restart the desktop resident");
  h.advance(30000); h.api.hotTickBody();
  assert.equal(h.procs.length, spawned);
  h.wcs[0].flags.visible = true;
  h.wcs[0].win.emit("show");
  await flush();
  assert.equal(h.procs.length, spawned + 1, "visible recovery restarts exactly one resident");
  await h.settle();
});

test("PUMP-09: the old cold loader without visibility dependencies still assembles and queries", async () => {
  const h = harness({ legacyVisibility: true });
  await flush(); await h.settle();
  assert.equal(h.api.statsState().lastGoodPayload.marker, "live");
  assert.ok(h.lines.length > 0);
  h.wcs[0].flags.visible = false;
  h.bumpDb(); h.advance(10000);
  h.api.maybeSpawn(); await flush();
  assert.ok(h.api.statsState().pyRes, "missing optional capability falls back to legacy active behavior");
  await h.settle();
});

test("PUMP-07: quota.view failure cannot swallow the injection warm stats frame", async () => {
  const h = harness({ quotaThrows: true });
  for (let i = 0; i < 20 && !h.wcs[0].pushes.length; i++) await flush();
  const wc = h.wcs[0];
  assert.equal(wc.pushes.length, 1, "the initial quota shell reached the page");
  assert.deepEqual(payloadOf(wc.pushes[0]).session, {});
  assert.equal(payloadOf(wc.pushes[0]).quota, undefined);
  await h.settle(revFrame("warm-error", "stats-survives"));
  wc.pushes.length = 0;
  h.evalCode("injectOverlay(__wc, true)");
  await flush();
  assert.equal(wc.pushes.length, 1);
  assert.equal(payloadOf(wc.pushes[0]).marker, "stats-survives");
  assert.equal(payloadOf(wc.pushes[0]).quota, undefined);
  await h.settle();
});

test("PUMP-03/07: a hidden in-flight success or error remains owed until its window returns", async () => {
  for (const error of [false, true]) {
    const h = harness();
    await flush(); await h.settle(revFrame("r1", "one"));
    const wc = h.wcs[0];
    wc.pushes.length = 0;
    h.evalCode('runQuery({sids:["sid"],scopes:[]})');
    assert.equal(h.api.statsState().busy, true, "terminal result belongs to an accepted in-flight query");
    wc.flags.visible = false;
    h.api.hotTickBody();
    h.procs.at(-1).stdout.emit("data", Buffer.from(JSON.stringify(
      error ? { error: "hidden failed" } : revFrame("r2", "two")) + "\n"));
    await flush();
    assert.equal(wc.pushes.length, 0);
    wc.flags.visible = true;
    wc.win.emit("show");
    await flush();
    assert.equal(wc.pushes.length, 1, "restore delivers the hidden terminal result");
    assert.equal(payloadOf(wc.pushes[0]).stats_error && payloadOf(wc.pushes[0]).stats_error.message,
                 error ? "hidden failed" : undefined);
  }
});

test("PUMP-07: hidden SCNet/provider updates settle and restore with the current quota", async () => {
  const h = harness();
  await flush(); await h.settle();
  const wc = h.wcs[0];
  h.evalCode('runQuery({sids:["sid"],scopes:[]})');
  assert.equal(h.api.statsState().busy, true);
  wc.flags.visible = false;
  h.api.hotTickBody();
  wc.pushes.length = 0;
  const quotaBefore = h.counts().quotaTicks;
  h.advance(30000);
  h.procs.at(-1).stdout.emit("data", Buffer.from(JSON.stringify(Object.assign(revFrame("scnet", "hidden"), {
    session: { sid: "sid", last: { provider_id: "fresh-provider" } },
    scnet_estimate: { remaining: 42 },
  })) + "\n"));
  await flush();
  assert.equal(JSON.stringify(h.quotaExtras.at(-1)), JSON.stringify({ scnet: { remaining: 42 } }));
  assert.ok(h.providerUpdates.some((update) => update.providers.includes("fresh-provider")));
  assert.ok(h.providerTicks.some((tick) => tick.at >= 130000));
  assert.ok(h.counts().quotaTicks > quotaBefore, "provider freshness is refreshed while hidden");
  assert.equal(h.debugWindow().activity, "hidden");
  assert.equal(wc.pushes.length, 0);
  h.api.statsSet({ busy: false });
  wc.flags.visible = true;
  wc.win.emit("show");
  await flush();
  assert.equal(wc.pushes.length, 1);
  const restored = payloadOf(wc.pushes[0]);
  assert.equal(restored.marker, "hidden");
  assert.equal(restored.quota.remaining, 88);
});

test("PUMP-07: hidden success replaces an old failure before the next visible frame", async () => {
  const h = harness();
  await flush(); await h.settle(revFrame("r1", "one"));
  const wc = h.wcs[0];
  h.evalCode('runQuery({sids:["sid"],scopes:[]})');
  wc.flags.visible = false;
  h.api.hotTickBody();
  h.procs.at(-1).stdout.emit("data", Buffer.from('{"error":"temporary"}\n'));
  await flush();
  h.api.statsSet({ busy: false });
  wc.pushes.length = 0;
  wc.flags.visible = true;
  wc.win.emit("show");
  await flush();
  assert.equal(wc.pushes.at(-1) && payloadOf(wc.pushes.at(-1)).stats_error.message, "temporary");
  wc.pushes.length = 0;
  h.evalCode('runQuery({sids:["sid"],scopes:[]})');
  wc.flags.visible = false;
  h.api.hotTickBody();
  h.procs.at(-1).stdout.emit("data", Buffer.from(JSON.stringify(revFrame("r2", "recovered")) + "\n"));
  await flush();
  assert.equal(wc.pushes.length, 0);
  assert.equal(h.api.statsState().statsError, null);
  wc.flags.visible = true;
  wc.win.emit("show");
  await flush();
  const restored = payloadOf(wc.pushes[0]);
  assert.equal(restored.marker, "recovered");
  assert.equal(restored.stats_error, undefined);
  assert.equal(restored.quota.remaining, 88);
});

test("PUMP-07: a hidden success clears the failure before any visible recovery", async () => {
  const h = harness();
  await flush(); await h.settle(revFrame("r1", "one"));
  h.evalCode('runQuery({sids:["sid"],scopes:[]})');
  h.procs.at(-1).stdout.emit("data", Buffer.from('{"error":"temporary"}\n'));
  await flush();
  h.api.statsSet({ busy: false });
  h.wcs[0].pushes.length = 0;
  h.evalCode('runQuery({sids:["sid"],scopes:[]})');
  h.wcs[0].flags.visible = false;
  h.api.hotTickBody();
  h.procs.at(-1).stdout.emit("data", Buffer.from(JSON.stringify(revFrame("r2", "recovered")) + "\n"));
  await flush();
  assert.equal(h.api.statsState().statsError, null);
  assert.equal(h.wcs[0].pushes.length, 0);
  h.wcs[0].flags.visible = true;
  h.wcs[0].win.emit("show");
  await flush();
  const restored = payloadOf(h.wcs[0].pushes.at(-1));
  assert.equal(restored.marker, "recovered");
  assert.equal(restored.stats_error, undefined);
});

test("PUMP-09: direct query entry is hidden-gated; unknown window handles keep legacy behavior", async () => {
  const h = harness();
  await flush(); await h.settle();
  const before = h.lines.length;
  h.wcs[0].flags.visible = false;
  h.evalCode('runQuery({sids:["direct"],scopes:[]})');
  assert.equal(h.lines.length, before);
  h.wcs[0].flags.visible = true;
  h.wcs[0].win.emit("show");
  await flush();
  await h.settle();
  const detached = harness();
  detached.wcs[0].win = null;
  detached.evalCode("BrowserWindow.fromWebContents = () => null");
  detached.api.maybeSpawn();
  await flush();
  assert.ok(detached.lines.length > 0, "unknown visibility falls back to the old active path");
  await detached.settle();
});
