"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function loadPerfDiag() {
  const src = fs.readFileSync(path.join(ROOT, "src", "overlay", "05-diag-perf.js"), "utf8");
  const sandbox = {
    window: {},
    console,
    setTimeout,
    clearTimeout,
    performance: { now: () => Date.now() },
  };
  vm.runInNewContext(src, sandbox, { filename: "05-perf-diag.js" });
  return sandbox.window.__zusagePerfDiag;
}

test("overlay.js ends with //# sourceURL=zusage-overlay.js", () => {
  const overlaySrc = fs.readFileSync(path.join(ROOT, "overlay.js"), "utf8");
  assert.ok(overlaySrc.includes("//# sourceURL=zusage-overlay.js"), "missing sourceURL marker");
});

test("perf-diag idle state has zero timers/observers and arm->onChatView->stop works", () => {
  const diag = loadPerfDiag();
  assert.equal(diag.getState().armed, false);
  assert.equal(diag.getState().running, false);
  assert.equal(diag.onChatView(), false);

  diag.arm();
  assert.equal(diag.getState().armed, true);
  assert.equal(diag.onChatView(), true);
  assert.equal(diag.getState().running, true);

  const res = diag.stop();
  assert.equal(diag.getState().running, false);
  assert.equal(res.verdict, "nodata", "v670：无帧样本不得谎报 ok（隐藏窗口 rAF 不派发）");
  assert.ok(diag.getSummary().includes("RaxBox Render-Perf Checkup"));
  assert.ok(!diag.getSummary().includes("jumps="), "v670：恒为 0 的 jumps 指标已移除");
});

test("perf-diag stop() clears timer, disconnects observer and cancels rAF (kills MN1/MN2 mutations)", () => {
  const src = fs.readFileSync(path.join(ROOT, "src", "overlay", "05-diag-perf.js"), "utf8");
  let observers = 0;
  let disconnects = 0;
  let pendingTimers = 0;
  let rafCancelled = 0;
  class CountingObserver {
    constructor() { observers++; }
    observe() {}
    disconnect() { disconnects++; }
  }
  const sandbox = {
    window: {},
    console,
    performance: { now: () => 1000 },
    setTimeout: () => { pendingTimers++; return { unref() {} }; },
    clearTimeout: () => { pendingTimers--; },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => { rafCancelled++; },
    PerformanceObserver: CountingObserver,
  };
  vm.runInNewContext(src, sandbox, { filename: "05-diag-perf.js" });
  const diag = sandbox.window.__zusagePerfDiag;
  diag.startBurst(5000);
  assert.equal(observers, 1);
  assert.equal(pendingTimers, 1);
  diag.stop();
  assert.equal(pendingTimers, 0, "stop 后不得残留兜底定时器（删 clearTimeout 的变异应在此变红）");
  assert.equal(disconnects, 1, "stop 后 LoAF 观察器恰 disconnect 一次（删 disconnect 的变异应在此变红）");
  assert.equal(rafCancelled, 1, "stop 后在途 rAF 应被取消");
  assert.equal(diag.getState().running, false);
});

test("perf-diag copySummary reports the real clipboard outcome (async reject → false)", async () => {
  const src = fs.readFileSync(path.join(ROOT, "src", "overlay", "05-diag-perf.js"), "utf8");
  const mk = (writeText) => {
    const sandbox = {
      window: {}, console,
      performance: { now: () => 1000 },
      setTimeout: () => ({ unref() {} }),
      clearTimeout: () => {},
      navigator: { clipboard: { writeText } },
    };
    vm.runInNewContext(src, sandbox, { filename: "05-diag-perf.js" });
    return sandbox.window.__zusagePerfDiag;
  };
  const noResult = mk(() => Promise.resolve());
  assert.equal(noResult.copySummary(), false, "尚无体检数据 → false");

  const diag = mk(() => Promise.reject(new Error("clipboard denied")));
  diag.startBurst(5000);
  diag.stop();
  const rv = diag.copySummary();
  assert.ok(rv && typeof rv.then === "function", "异步 writeText 时回 Promise");
  assert.equal(await rv, false, "writeText 拒绝 → false（不得回真值文本让调用方误报已复制）");

  const ok = mk(() => Promise.resolve());
  ok.startBurst(5000);
  ok.stop();
  assert.equal(await ok.copySummary(), true);
});

test("perf-diag cancelIfOwner only cancels its own armed/running sample (multi-instance pages)", () => {
  const diag = loadPerfDiag();
  diag.arm("pdA");
  assert.equal(diag.cancelIfOwner("pdB"), false, "非属主 dispose 不取消别人的武装");
  assert.equal(diag.getState().armed, true);
  assert.equal(diag.onChatView(), true, "属主令牌在 arm 时已记账，onChatView 无参也继承");
  assert.equal(diag.getState().running, true);
  assert.equal(diag.cancelIfOwner("pdB"), false, "非属主 dispose 不掐进行中的采样");
  assert.equal(diag.getState().running, true);
  assert.equal(diag.cancelIfOwner("pdA"), true);
  assert.equal(diag.getState().running, false);
});

test("perf-diag sourceURL classification and verdict thresholds", () => {
  const diag = loadPerfDiag();
  assert.equal(diag.classifySource("zusage-overlay.js"), "zusage");
  assert.equal(diag.classifySource("file:///app/workbench.js"), "host");
  assert.equal(diag.classifySource(""), "other");
  assert.equal(diag.verdict(16.7, 0), "ok");
  assert.equal(diag.verdict(45.0, 0), "warn");
  assert.equal(diag.verdict(120.0, 1), "bad");
});

test("perf-diag computes W3C LoAF styleAndLayoutMs and closeSettings triggers onChatView", () => {
  const src = fs.readFileSync(path.join(ROOT, "src", "overlay", "05-diag-perf.js"), "utf8");
  let obsCb = null;
  class FakePerformanceObserver {
    constructor(cb) { obsCb = cb; }
    observe() {}
    disconnect() {}
  }
  const sandbox = {
    window: {},
    console,
    setTimeout,
    clearTimeout,
    performance: { now: () => 1000 },
    PerformanceObserver: FakePerformanceObserver,
  };
  vm.runInNewContext(src, sandbox, { filename: "05-diag-perf.js" });
  const diag = sandbox.window.__zusagePerfDiag;
  diag.startBurst(5000);
  assert.ok(obsCb, "LoAF PerformanceObserver registered");
  obsCb({
    getEntries: () => [{
      startTime: 100,
      duration: 80,
      renderStart: 140,
      styleAndLayoutStart: 155,
      scripts: [{ duration: 30, sourceURL: "zusage-overlay.js" }],
    }],
  });
  const res = diag.stop();
  assert.equal(res.lafCount, 1);
  assert.equal(res.styleAndLayoutMs, 25);
  assert.equal(res.attribution.zusage, 30);

  const s06 = fs.readFileSync(path.join(ROOT, "src", "overlay", "06-instance-dom-and-styles.js"), "utf8");
  assert.ok(s06.includes("__perfDiag.onChatView()"), "closeSettings wires __perfDiag.onChatView()");
});

test("instance dispose wires cancelIfOwner with the instance owner token (R2 变异⑦源码锁)", () => {
  const s12 = fs.readFileSync(path.join(ROOT, "src", "overlay", "12-instance-mount-and-boot.js"), "utf8");
  assert.ok(s12.includes("__perfDiag.cancelIfOwner(typeof __perfDiagOwner"),
    "dispose 必须走属主校验的 cancelIfOwner，不得退回无条件 cancel（多实例页会互掐采样）");
});
