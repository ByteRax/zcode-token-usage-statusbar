"use strict";
/* 主题常驻代码收敛守卫（规格 §3.4／§0 不变量 6）：
 * Core（overlay 残留分片）不再携带引擎/渲染/宿主几何/雪物理——它们整体随 SnowTale 包分发。
 * 本文件原先测 Canvas2D 后端生命周期；后端实现迁入包内（T20 由 theme-pack 测试接管），
 * 这里改为静态断言：拼装后的 overlay.js 与 Core 分片不出现任何被迁走的内部标识符，
 * 防止旧链路（theme-engine.js 交付链、主世界执行链）回流。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

test("converged core: assembled overlay ships no engine/render/geometry internals", () => {
  const overlay = fs.readFileSync(path.join(ROOT, "overlay.js"), "utf8");
  const moved = [
    "zuThemeCreateRenderer", "zuThemeSnowProvider", "zuThemeCreateHostReader", "zuThemeCreateHostWatch",
    "zuThemeRuntime", "zuThemeCreateCoordinator", "zuThemeRegistry", "zuThemeConfigContract",
    "zuThemeConnectDocument", "zuThemeRecovery", "zuThemeReadHostSnapshot", "zuThemeEngine",
    "theme-engine-load", "zuSnowCreateSimulation", "zuThemeWinterShapes", "zuThemeLeaseBroker",
    "zuThemeProductionBroker", "zuThemeEnvSetCovered",
    /* 宿主几何网关只属于包：Core 不调用它，常驻体积不白带（2026-12-17 勘误）。 */
    "zuThemeReadWorkspaceGate",
  ];
  for (const name of moved) {
    assert.ok(!overlay.includes(name), `overlay.js 不得再携带已迁往包内的标识符: ${name}`);
  }
});

test("converged core: resident shards expose exactly the frozen entry surface", () => {
  const shards = fs.readdirSync(path.join(ROOT, "src/overlay")).filter((name) => name.startsWith("05-theme-")).sort();
  assert.deepEqual(shards, ["05-theme-catalog.js", "05-theme-center.js", "05-theme-client.js", "05-theme-draft.js",
    "05-theme-env-lease.js", "05-theme-external.js", "05-theme-session.js", "05-theme-stats.js", "05-theme-thumbnail.js"]);
  const source = shards.map((name) => fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8")).join("\n");
  for (const entry of ["zuThemeCreateClient", "zuThemeCreateSession", "zuThemeCreateCenter", "zuThemeCreateDraft",
    "zuThemeStatsQueue", "zuThemeExternalState", "ZU_THEME_CATALOG",
    "ZU_THEME_THUMBNAIL_SNOWTALE", "zuThemeEnvOwnsSlot", "zuThemeEnvAcquire", "zuThemeEnvRelease",
    "zuThemeEnvDispose", "zuThemeBoot", "zuThemeStop", "zuThemeClientRef", "zuThemeNotifyCapability",
    "zuThemeCenterHtml", "zuThemeTokensPayload"]) {
    assert.ok(source.includes(entry), `Core 分片必须保留对外入口: ${entry}`);
  }
  /* §0 不变量 7：宿主几何读取与判定网关整体随包分发，Core 只留外部冲突探测（§3.4 勘误）。 */
  for (const gone of ["getComputedStyle", "MutationObserver", "ResizeObserver", "requestAnimationFrame"]) {
    assert.ok(!source.includes(gone), `Core 分片不得再读宿主几何/开观察器: ${gone}`);
  }
});
