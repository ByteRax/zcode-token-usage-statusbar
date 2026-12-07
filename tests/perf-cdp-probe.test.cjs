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

test("probeOne samples only plugin-marked trusted main frames (source contract, R2 变异⑦⑧)", () => {
  const src = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "..", "scripts", "perf_cdp_probe.cjs"), "utf8");
  assert.ok(src.includes("window.__zusageGen || window.__zusageDiag"),
    "marker 门缺失：非插件页面可能被采样");
  assert.ok(/expression: expr,[\s\S]{0,160}contextId: trustedCtxId/.test(src),
    "采样 evaluate（expression: expr）必须钉在可信主帧上下文上（R3：带顺序的断言，marker 调用不顶数）");
  assert.ok(/marker\.result\.value === true\)\) return null/.test(src),
    "marker 未通过必须放弃该目标（不得落到默认首目标采样）");
});
