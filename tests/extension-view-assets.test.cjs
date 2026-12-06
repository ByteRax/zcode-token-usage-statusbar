"use strict";
// 会话资源中心 · P2 最小视图页的离线回归（specs/session-assets-invoke.md §6）。
// 页面内容是自包含 HTML（.js 后缀只为旧版解包器放行规则），测试取 <script> 段在 vm 里跑，
// 配极小 DOM 与假 window.zcode（照 tests/helpers/market-view-harness.cjs 的做法）。
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const H = require("./helpers/extension-assets-harness.cjs");

const VIEW_FILE = "extension-view-assets.js";
const PAGE_PATH = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar", VIEW_FILE);

const READY_SNAP = {
  status: "ready",
  scope: { kind: "project", label: "Alpha" },
  generation: 7,
  capabilities: { actions: false, preview: false, manualScope: false },
  progress: { state: "complete", doneSessions: 2, totalSessions: 2, discoveredAssets: 12 },
  counts: { assets: 12, referenceRows: 3 },
};

function setupView(opts = {}, snap = READY_SNAP) {
  const calls = [];
  const tools = {
    assets_snapshot: async () => {
      calls.push("assets_snapshot");
      return snap;
    },
  };
  const view = H.loadAssetsView(VIEW_FILE, tools, opts);
  return { view, calls };
}

test("初始渲染：中文标题与未绑定遮罩（快照缺失时）", async () => {
  const { view } = setupView({}, { error: { code: "scope_unbound" } });
  await view.flush();
  assert.strictEqual(view.get("tTitle").textContent, "会话资源中心");
  assert.ok(view.htmlText().includes("尚未绑定范围"), "未绑定遮罩文案");
  assert.ok(view.htmlText().includes("右键菜单"), "遮罩说明从菜单打开");
  assert.strictEqual(view.badge().textContent, "未绑定");
});

test("绑定后：scope 标签、generation、状态与计数（assets_snapshot）", async () => {
  const { view, calls } = setupView();
  await view.flush();
  const text = view.htmlText();
  assert.ok(text.includes("项目"), "scope kind 标签");
  assert.ok(text.includes("Alpha"), "展示标签");
  assert.ok(text.includes("7"), "generation");
  assert.ok(text.includes("12"), "计数");
  assert.ok(text.includes("2/2"), "扫描进度");
  assert.strictEqual(view.badge().textContent, "就绪");
  assert.strictEqual(view.badge().className, "badge ok");
  assert.ok(calls.includes("assets_snapshot"), "经 assets_snapshot 取数");
});

test("permission-denied / unsupported-version 照实显示", async () => {
  {
    const { view } = setupView({}, {
      status: "permission-denied", scope: { kind: "project", label: "" }, generation: 3,
      capabilities: { actions: false, preview: false, manualScope: false }, progress: null, counts: null,
    });
    await view.flush();
    assert.ok(view.badge().className.includes("err"), "错误色徽标");
    assert.ok(view.htmlText().includes("授权"), "授权提示文案");
  }
  {
    const { view } = setupView({}, {
      status: "unsupported-version", scope: { kind: "", label: "" }, generation: 0,
      capabilities: { actions: false, preview: false, manualScope: false }, progress: null, counts: null,
    });
    await view.flush();
    assert.ok(view.htmlText().includes("不支持此版本"), "不支持此版本文案");
  }
});

test("订阅通知后重取（view.notify → onResourceUpdated → assets_snapshot）", async () => {
  const { view, calls } = setupView();
  await view.flush();
  assert.strictEqual(calls.length, 1);
  view.fireResource("ui://zusage/session-assets/state");
  await view.flush();
  assert.strictEqual(calls.length, 2, "状态通知触发重取");
  view.fireResource("ui://other/uri");
  await view.flush();
  assert.strictEqual(calls.length, 2, "其它 uri 不触发");
});

test("跟随 hostContext：主题与语言（en-US）", async () => {
  const { view } = setupView({ locale: "en-US", theme: "dark" });
  await view.flush();
  assert.strictEqual(view.doc.documentElement.dataset.theme, "dark");
  assert.strictEqual(view.get("tTitle").textContent, "Session Assets");
  assert.strictEqual(view.badge().textContent, "Ready");
});

test("subscribe 回调更新主题", async () => {
  const { view } = setupView({ theme: "light" });
  await view.flush();
  assert.strictEqual(view.doc.documentElement.dataset.theme, "light");
  view.window.zcode.__ctxSub({ theme: "dark", locale: "zh-CN" });
  assert.strictEqual(view.doc.documentElement.dataset.theme, "dark");
});

test("安全不变量：动态文本只经 textContent，无 innerHTML / 外链 / 外部资源", () => {
  const src = fs.readFileSync(PAGE_PATH, "utf8");
  assert.ok(!src.includes(".innerHTML"), "页面没有 innerHTML 拼接");
  assert.ok(!src.includes("http://") && !src.includes("https://"), "页面没有外链");
  assert.ok(!src.includes("<img"), "不加载外部图片");
  assert.ok(!src.includes("src="), "不加载任何外部资源");
  const { view } = setupView({}, READY_SNAP);
  return view.flush().then(() => {
    const bad = view.doc.createdTags.filter((t) => ["script", "img", "iframe", "link", "style"].includes(t));
    assert.deepStrictEqual(bad, [], "渲染不创建 script/img/iframe/link/style 节点");
    assert.ok(view.doc.createdTags.every((t) => ["div", "span"].includes(t)), "只用 div/span");
  });
});

test("scope_unbound 错误按未绑定遮罩渲染，不显示成空数据", async () => {
  const { view } = setupView({}, { error: { code: "scope_unbound" } });
  await view.flush();
  const text = view.htmlText();
  assert.ok(text.includes("尚未绑定范围"));
  assert.ok(!text.includes("— generation"), "未绑定不显示 generation 行");
});
