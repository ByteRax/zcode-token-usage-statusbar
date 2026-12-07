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
  assert.equal(res.verdict, "ok");
  assert.ok(diag.getSummary().includes("RaxBox Render-Perf Checkup"));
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
