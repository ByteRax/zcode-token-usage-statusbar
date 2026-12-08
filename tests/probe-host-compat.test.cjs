"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluateSnapshotHtml } = require("../scripts/probe_host_compat.cjs");

test("evaluateSnapshotHtml detects ok, fallback, and broken contracts", () => {
  const okHtml = '<div data-testid="v4-session-pane-workspace-main"><div data-testid="v4-timeline"></div><div data-testid="v4-composer"></div></div>';
  assert.equal(evaluateSnapshotHtml(okHtml).brokenCritical, 0);

  const fallbackHtml = '<div data-session-id="s1"><div data-workspace-conversation-frame="true"></div><textarea></textarea></div>';
  const fb = evaluateSnapshotHtml(fallbackHtml);
  assert.equal(fb.brokenCritical, 0);
  assert.ok(fb.results.every((r) => r.status === "fallback"));

  const broken = evaluateSnapshotHtml("<div>empty</div>");
  assert.equal(broken.brokenCritical, 3);
});
