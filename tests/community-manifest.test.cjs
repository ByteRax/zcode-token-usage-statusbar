'use strict';
/* tests/community-manifest.test.cjs —— 社区讨论视图的清单登记契约（T012）。
 * 锁定：两份清单内容相等；community 在 extension.contributes.views 中恰好登记一次，且只有
 * id／title／icon／scope 四个键（不声明任何 CSP 连接放宽——沙箱 connect-src 'none' 是宿主缺省，
 * 视图条目一旦多出连接类字段就会放宽它）；scope 固定 "app"、icon 固定 "message-square"、双语标题；
 * 不占用任何 slot（nav.primary 每插件只有一个、已被 insights 用掉；不得新增 Chip）；
 * grants 不因社区视图扩张；packageLayout 含视图产物。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const PLUGIN = path.join(ROOT, "plugins", "zcode-token-usage-statusbar");
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(PLUGIN, rel), "utf8"));
const ZCODE = readJson(".zcode-plugin/plugin.json");
const CLAUDE = readJson(".claude-plugin/plugin.json");
const PRE_EXISTING_VIEWS = ["insights", "context", "market", "session-assets", "performance", "performance-overview", "performance-models"];

test("两份插件清单内容相等（.zcode-plugin 与 .claude-plugin）", () => {
  assert.deepEqual(CLAUDE, ZCODE);
});

test("community 视图恰好登记一次：id／title／icon／scope 四键，scope app，icon message-square", () => {
  const views = ZCODE.extension.contributes.views;
  const hits = views.filter((v) => v && v.id === "community");
  assert.equal(hits.length, 1, "community 必须恰好一条");
  const view = hits[0];
  assert.deepEqual(Object.keys(view).sort(), ["icon", "id", "scope", "title"], "不得声明连接类或其他额外字段");
  assert.equal(view.scope, "app");
  assert.equal(view.icon, "message-square");
  assert.deepEqual(view.title, { "zh-CN": "社区讨论", "en-US": "Community" });
});

test("既有七个视图条目原样保留（顺序与 id 不变），community 追加在末尾", () => {
  const ids = ZCODE.extension.contributes.views.map((v) => v.id);
  assert.deepEqual(ids, [...PRE_EXISTING_VIEWS, "community"]);
});

test("不占用任何 slot：nav.primary 仍只有 insights，其余 slot 无 community", () => {
  const slots = ZCODE.slots;
  assert.equal(slots["nav.primary"].length, 1);
  assert.equal(slots["nav.primary"][0].id, "insights");
  assert.equal(slots["nav.primary"][0].target.view, "insights");
  for (const [slot, items] of Object.entries(slots)) {
    for (const item of items) {
      assert.notEqual(item.id, "community", slot + " 不得出现 community");
      assert.notEqual(JSON.stringify(item.target || {}).includes("community"), true, slot + " 的 target 不得指向 community");
    }
  }
  assert.equal(slots["composer.status"].length, 1, "不得新增状态栏 Chip");
});

test("grants 不因社区视图扩张", () => {
  assert.deepEqual(ZCODE.extension.grants, ["sessions.write"]);
});

test("packageLayout 含社区视图产物", () => {
  const files = ZCODE.packageLayout.files;
  assert.ok(files.includes("plugins/zcode-token-usage-statusbar/extension-view-community.js"));
});
