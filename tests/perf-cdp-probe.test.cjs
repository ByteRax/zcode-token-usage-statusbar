"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseCliArgs, diffMetrics, isTrustedMainFrameContext } = require("../scripts/perf_cdp_probe.cjs");

test("parseCliArgs clamps sec and parses port/json/out", () => {
  const opts = parseCliArgs(["--port", "9335", "--sec", "120", "--json", "--out", "dist/p.json"]);
  assert.equal(opts.port, 9335);
  assert.equal(opts.sec, 60);
  assert.equal(opts.json, true);
  assert.equal(opts.out, "dist/p.json");
});

test("diffMetrics computes ms durations and JSHeapUsedMB", () => {
  const d = diffMetrics(
    { LayoutCount: 10, LayoutDuration: 0.005, ScriptDuration: 0.01 },
    { LayoutCount: 15, LayoutDuration: 0.025, ScriptDuration: 0.05, JSHeapUsedSize: 10 * 1024 * 1024 }
  );
  assert.equal(d.LayoutCount, 5);
  assert.equal(d.LayoutDuration, 20);
  assert.equal(d.ScriptDuration, 40);
  assert.equal(d.JSHeapUsedMB, 10);
});

test("isTrustedMainFrameContext rejects non-default and cross-frame contexts", () => {
  const frames = new Map([
    [1, { frameId: "main", isDefault: true, contextType: "default" }],
    [2, { frameId: "sub", isDefault: true, contextType: "default" }],
    [3, { frameId: "main", isDefault: false, contextType: "isolated" }],
  ]);
  assert.equal(isTrustedMainFrameContext({ executionContextId: 1 }, frames, "main"), true);
  assert.equal(isTrustedMainFrameContext({ executionContextId: 2 }, frames, "main"), false);
  assert.equal(isTrustedMainFrameContext({ executionContextId: 3 }, frames, "main"), false);
  assert.equal(isTrustedMainFrameContext({ executionContextId: 99 }, frames, "main"), false);
});
