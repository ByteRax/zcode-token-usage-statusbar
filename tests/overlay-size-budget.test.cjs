"use strict";
/* issue #926 T5：构建后的 overlay.js 体积预算。
 * overlay.js 从 11-30 的约 3.05MB 涨到 6.3MB 一直没有门禁提醒；这里钉一条上限，防止继续无声膨胀。
 * 上限 = 任务书立项时 main（c8ffe833）的 6,391,916 B 的 105%。确需增长时在同一改动里上调 BUDGET_BYTES 并说明原因。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const OVERLAY = path.join(__dirname, "..", "overlay.js");
const BUDGET_BYTES = 6711511;   // floor(6,391,916 × 1.05)

test("built overlay.js stays within its size budget", () => {
  const size = fs.statSync(OVERLAY).size;
  // 先自检再把关：读到的体积不合理（路径指错、构建出了空壳）时预算门等于被架空，不能静默放过
  assert.ok(size >= BUDGET_BYTES / 2, `overlay.js 只读到 ${size} B，不到上限的一半：先查路径和构建，再谈预算`);
  assert.ok(size <= BUDGET_BYTES,
    `overlay.js 当前 ${size} B，超过体积预算 ${BUDGET_BYTES} B。确需增长时在同一改动里上调 BUDGET_BYTES 并说明原因。`);
});
