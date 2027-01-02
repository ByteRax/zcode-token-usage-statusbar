"use strict";
/* tests/extension-community.test.cjs —— 社区讨论扩展挂载模块（plugins/zcode-token-usage-statusbar/extension-community.cjs）
 * 与它在扩展入口里的挂钩（extension-main.cjs：惰性 require、激活、dispose 停用）。
 * 锁定：views.register("community") 全插件只出现一次且在该模块里；重复激活不重复注册；实例打开／关闭登记；
 * community_ready 与 community_preferences 工具严格校验输入、任何路径不抛；状态资源可读且只含布尔／计数／时间戳；
 * 未打开视图、未取数前不加载任何 GitHub 模块（惰性）；旧宿主（无 views.register）时模块禁用而不抛；
 * deactivate 同步幂等；模块内无定时器。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const { createCommunityMount, VIEW_ID, VIEW_ENTRY } = require(path.join(PLUGIN, "extension-community.cjs"));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-ext-community-"));
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

function makeCtx(opts) {
  const dataPath = fs.mkdtempSync(path.join(TMP, "data-"));
  const state = { registrations: [], disposed: [], errors: [], opened: [] };
  const ctx = {
    extension: { id: "zcode-token-usage-statusbar", version: "community-test", path: PLUGIN, dataPath },
    log: { info() {}, warn() {}, error(...args) { state.errors.push(args); } },
    views: {
      register(id, def) {
        const rec = { id, def, disposeCount: 0 };
        state.registrations.push(rec);
        return { dispose() { rec.disposeCount += 1; state.disposed.push(id); } };
      },
      async open(id, scope) { state.opened.push(scope === undefined ? { id } : { id, scope }); },
    },
  };
  if (opts && opts.noViews) delete ctx.views;
  return { ctx, state, dataPath };
}

function githubModulesLoaded() {
  return Object.keys(require.cache).filter((k) => /community-(github|cache|auth|write)/i.test(k));
}
/* 视图工具白名单全集（契约 §6／§6.1／§6.2；B-A 增 community_index／community_pr → 35 键；RaxBox 改名 R2 增 community_topic_verify → 36 键）；多一个少一个都要在这里过明。 */
const TOOL_NAMES = [
  "community_activity", "community_comment", "community_comment_delete", "community_comment_edit", "community_comment_lookup", "community_comment_verify", "community_comments", "community_counts", "community_detail",
  "community_draft_drop", "community_draft_get", "community_draft_set", "community_index", "community_list", "community_local", "community_login", "community_oauth",
  "community_participation", "community_pr", "community_preferences", "community_pull_entry", "community_quick_issue", "community_reaction", "community_reaction_add", "community_reaction_drop", "community_reaction_list", "community_ready",
  "community_search", "community_settings", "community_status", "community_ticker_prefs", "community_topic", "community_topic_verify", "community_ui_prefs",
  "community_upload", "community_upload_target",
];

test("注册：id community、入口页在位、工具恰为契约白名单全集、状态资源可读", async () => {
  const githubBefore = githubModulesLoaded().length;
  const { ctx, state } = makeCtx();
  const mount = createCommunityMount(ctx, {});
  await mount.activate();
  assert.equal(state.registrations.length, 1);
  const rec = state.registrations[0];
  assert.equal(rec.id, "community");
  assert.equal(rec.def.entry, VIEW_ENTRY);
  assert.equal(fs.existsSync(path.join(PLUGIN, VIEW_ENTRY)), true, "视图页面在位");
  assert.deepEqual(Object.keys(rec.def.tools).sort(), TOOL_NAMES);
  for (const name of TOOL_NAMES) {
    const tool = rec.def.tools[name];
    assert.equal(typeof tool.run, "function", name + " 有 run");
    assert.equal(tool.inputSchema.additionalProperties, false, name + " 的 schema 不收多余键");
  }
  assert.equal(typeof rec.def.onDidOpen, "function");
  const uris = Object.keys(rec.def.resources);
  assert.equal(uris.length, 1);
  assert.equal(uris[0], "ui://zcode-token-usage-statusbar/community/state");
  assert.equal(rec.def.resources[uris[0]].mimeType, "application/json");
  const raw = await rec.def.resources[uris[0]].read();
  const parsed = JSON.parse(raw);
  assert.deepEqual(Object.keys(parsed).sort(), ["community", "deepLink", "openViews", "ts"]);   // T073：投影带深链目标
  assert.deepEqual(parsed.community, { sidebarVisible: false, revision: 0, leftCollapsed: false });   // T071：投影带 leftCollapsed
  assert.equal(parsed.openViews, 0);
  assert.equal(githubModulesLoaded().length, githubBefore, "激活不加载任何 GitHub 模块");
  assert.equal(mount.status().state, "active");
});

test("重复激活不重复注册", async () => {
  const { ctx, state } = makeCtx();
  const mount = createCommunityMount(ctx, {});
  await mount.activate();
  await mount.activate();
  await mount.activate();
  assert.equal(state.registrations.length, 1, "三次 activate 只注册一次");
  mount.deactivate();
});

test("实例打开／关闭登记；ready 记到实例上下文", async () => {
  const { ctx, state } = makeCtx();
  const mount = createCommunityMount(ctx, {});
  await mount.activate();
  const def = state.registrations[0].def;
  const view = { onDidClose(fn) { this.close = fn; } };
  def.onDidOpen(view);
  assert.equal(mount.status().openViews, 1);
  const ready = def.tools.community_ready;
  const okRes = await ready.run({ ready: true }, { view });
  assert.deepEqual(okRes, { ok: true, ready: true, viewId: "community", version: "community-test" }, "就绪回执顺带带回插件版本（环境签名用）");
  const raw = JSON.parse(await def.resources[Object.keys(def.resources)[0]].read());
  assert.equal(raw.openViews, 1);
  view.close();
  assert.equal(mount.status().openViews, 0, "关闭后从登记表移除");
});

test("community_ready 严格校验：非 true、多键、非对象、无调用上下文都不抛且结构化返回", async () => {
  const { ctx, state } = makeCtx();
  const mount = createCommunityMount(ctx, {});
  await mount.activate();
  const ready = state.registrations[0].def.tools.community_ready;
  assert.deepEqual(await ready.run({ ready: false }, { view: {} }), { ok: false, error: "invalid_input" });
  assert.deepEqual(await ready.run({ ready: true, extra: 1 }, { view: {} }), { ok: false, error: "invalid_input" });
  assert.deepEqual(await ready.run(null, {}), { ok: false, error: "invalid_input" });
  assert.deepEqual(await ready.run("ready", {}), { ok: false, error: "invalid_input" });
  const noView = await ready.run({ ready: true }, {});
  assert.equal(noView.ok, true, "没有调用上下文时仍回 ok（无法归属实例，只计数）");
  assert.deepEqual(await ready.run({ ready: true }, undefined), { ok: true, ready: true, viewId: "community", version: "community-test" });
});

test("community_preferences：默认隐藏；写入后的偏好如实投影；多余键与非对象拒绝；读失败回默认", async () => {
  const { ctx, state, dataPath } = makeCtx();
  const mount = createCommunityMount(ctx, {});
  await mount.activate();
  const prefs = state.registrations[0].def.tools.community_preferences;
  assert.deepEqual(await prefs.run({}), { ok: true, preferences: { sidebarVisible: false, revision: 0, leftCollapsed: false } });
  assert.deepEqual(await prefs.run(undefined), { ok: true, preferences: { sidebarVisible: false, revision: 0, leftCollapsed: false } });
  assert.deepEqual(await prefs.run({ x: 1 }), { ok: false, error: "invalid_input" });
  assert.deepEqual(await prefs.run("all"), { ok: false, error: "invalid_input" });
  fs.mkdirSync(path.join(dataPath, "community"), { recursive: true });
  fs.writeFileSync(path.join(dataPath, "community", "preferences.json"),
    JSON.stringify({ sidebarVisible: true, revision: 4 }), "utf8");
  assert.deepEqual(await prefs.run({}), { ok: true, preferences: { sidebarVisible: true, revision: 4, leftCollapsed: false } });
  const raw = JSON.parse(await state.registrations[0].def.resources[Object.keys(state.registrations[0].def.resources)[0]].read());
  assert.deepEqual(raw.community, { sidebarVisible: true, revision: 4, leftCollapsed: false });
  fs.writeFileSync(path.join(dataPath, "community", "preferences.json"), "{not json", "utf8");
  assert.deepEqual(await prefs.run({}), { ok: true, preferences: { sidebarVisible: false, revision: 0, leftCollapsed: false } }, "损坏文件回默认隐藏");
});

test("惰性：激活、就绪登记、读偏好都不加载任何社区数据模块（GitHub／缓存／认证／写入）", async () => {
  const before = githubModulesLoaded().length;
  const { ctx, state } = makeCtx();
  const mount = createCommunityMount(ctx, {});
  await mount.activate();
  const tools = state.registrations[0].def.tools;
  await tools.community_preferences.run({});
  await tools.community_ready.run({ ready: true }, { view: {} });
  await tools.community_settings.run({ expectedRevision: 0, sidebarVisible: true, confirmed: true });
  assert.equal(githubModulesLoaded().length, before, "四个数据模块一个都不加载");
});

test("旧宿主（无 views.register）：模块禁用、不抛、不注册", async () => {
  const { ctx, state } = makeCtx({ noViews: true });
  const mount = createCommunityMount(ctx, {});
  await mount.activate();
  assert.equal(state.registrations.length, 0);
  assert.equal(mount.status().state, "disabled");
  assert.equal(mount.status().lastError, "views_unsupported");
  mount.deactivate();
  assert.equal(mount.status().state, "disabled", "deactivate 后保留禁用原因供诊断");
});

test("register 抛错：吞掉并记原因，不向外抛", async () => {
  const { ctx } = makeCtx();
  ctx.views.register = () => { throw new Error("host says no"); };
  const mount = createCommunityMount(ctx, {});
  await mount.activate();
  assert.equal(mount.status().state, "disabled");
  assert.equal(mount.status().lastError, "host says no");
});

test("deactivate 同步幂等：dispose 一次、清空实例登记、重复调用无副作用", async () => {
  const { ctx, state } = makeCtx();
  const mount = createCommunityMount(ctx, {});
  await mount.activate();
  const def = state.registrations[0].def;
  const view = { onDidClose(fn) { this.close = fn; } };
  def.onDidOpen(view);
  mount.deactivate();
  assert.equal(state.disposed.filter((id) => id === "community").length, 1);
  assert.equal(mount.status().openViews, 0);
  assert.equal(mount.status().state, "inactive");
  mount.deactivate();
  mount.deactivate();
  assert.equal(state.disposed.filter((id) => id === "community").length, 1, "重复 deactivate 不重复 dispose");
});

test("停用后可再次激活（热重载式重启）", async () => {
  const { ctx, state } = makeCtx();
  const mount = createCommunityMount(ctx, {});
  await mount.activate();
  mount.deactivate();
  await mount.activate();
  assert.equal(state.registrations.length, 2, "重新激活重新注册一次");
  assert.equal(state.registrations[1].id, "community");
  mount.deactivate();
});

test("无 dataPath 时仍能注册，偏好回默认", async () => {
  const dataPath = fs.mkdtempSync(path.join(TMP, "nodata-"));
  const ctx = { extension: { id: "p", path: PLUGIN }, log: { info() {}, warn() {}, error() {} }, views: { register(id, def) { this.last = { id, def }; return { dispose() {} }; } } };
  void dataPath;
  const mount = createCommunityMount(ctx, {});
  await mount.activate();
  assert.equal(ctx.views.last.id, "community");
  assert.deepEqual(await ctx.views.last.def.tools.community_preferences.run({}), { ok: true, preferences: { sidebarVisible: false, revision: 0, leftCollapsed: false } });
  assert.deepEqual(await ctx.views.last.def.tools.community_ready.run({ ready: true }, {}), { ok: true, ready: true, viewId: "community" }, "宿主没给 ctx.extension.version 时回执不带 version 键（形状不变）");
  mount.deactivate();
});

test("静态守卫：register 全插件恰一处且在挂载模块内；入口惰性 require 并在 dispose 停用；模块无定时器", () => {
  const main = fs.readFileSync(path.join(PLUGIN, "extension-main.cjs"), "utf8");
  const mod = fs.readFileSync(path.join(PLUGIN, "extension-community.cjs"), "utf8");
  const count = (src) => (src.match(/views\.register\(\s*["']community["']/g) || []).length;
  assert.equal(count(mod), 1);
  assert.equal(count(main), 0, "extension-main.cjs 不得直接注册 community");
  assert.equal(count(main + mod), 1);
  assert.ok(/require\(["']\.\/extension-community\.cjs["']\)/.test(main), "入口引入挂载模块");
  assert.ok(/communityMount\.deactivate\(\)/.test(main), "dispose 停用挂载模块");
  assert.ok(main.indexOf("communityMount.deactivate()") < main.indexOf("assetsMount.deactivate()"), "社区挂载先于会话资源中心停用");
  for (const bad of ["setInterval(", "setTimeout(", "fs.watch(", "eval(", "new Function(", "shell: true", "process.env."]) {
    assert.equal(mod.includes(bad), false, "挂载模块不得出现 " + bad);
  }
  assert.equal(/elvisc06\/antigravity-context-viewer|#161\b/.test(mod), false);
});
