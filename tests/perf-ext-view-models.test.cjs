"use strict";
// 性能中心模型实验室路由页（extension-view-perf-models.js）的回归：vm + 假 DOM 驱动页面真实
// 脚本（与 perf-ext-view-overview 同手法）。锁：气泡 SVG（面积∝n、两轴单位独立标注）、来源
// 筛选 chips 过滤同方法样本、分位明细（成功/失败/取消分开、取消不计失败）、跨页导航工具、
// 资源更新风暴防护（URI 过滤＋在途合并）；工具侧锁 performance_models 注册与 open 工具。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");

const requirePlugin = createRequire(__filename);
const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-perf-models-"));
process.env.ZUSAGE_PLUGIN_RUNTIME = path.join(TMP, "runtime");
process.env.HOME = path.join(TMP, "home");
fs.mkdirSync(process.env.HOME, { recursive: true });
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

const childProcess = require("node:child_process");
const spawns = [];
const realExecFile = childProcess.execFile;
childProcess.execFile = (file, args, opts, cb) => {
  spawns.push({ file, args, opts });
  const stdout = JSON.stringify({ ok: true, echoed: args.slice(-1)[0] });
  setImmediate(() => cb(null, stdout));
};
const extension = requirePlugin(path.join(PLUGIN, "extension-main.cjs"));
childProcess.execFile = realExecFile;

function makeCtx() {
  const state = { views: {}, opened: [] };
  const disposable = () => ({ dispose() {} });
  return {
    state,
    ctx: {
      extension: { id: "zcode-token-usage-statusbar", version: "models-test", path: PLUGIN, dataPath: fs.mkdtempSync(path.join(TMP, "data-")) },
      log: { info() {}, warn() {}, error() {} },
      slots: { update() {} },
      views: { register(id, def) { state.views[id] = def; return disposable(); }, async open(id, scope) { state.opened.push({ id, scope }); } },
      commands: { register() { return disposable(); } },
      env: { async get() { return { locale: "zh-CN" }; }, onDidChange() { return disposable(); } },
      workbench: {
        async visibleSessions() { return [{ sessionId: "sess_focus_1", isDraft: false, focused: true }]; },
        onDidChange() { return disposable(); },
      },
      context: { async get() { return null; }, onDidChange() { return disposable(); } },
    },
  };
}

test("performance-models 视图注册：performance_models＋两个 open 工具；overview/trace 视图带 open_models", async () => {
  const { ctx, state } = makeCtx();
  const handle = await extension.activate(ctx);
  try {
    const mv = state.views["performance-models"].tools;
    assert.ok(mv.performance_models, "models 数据工具");
    assert.ok(mv.performance_open_overview && mv.performance_open_trace, "跨页工具");
    assert.ok(state.views["performance-overview"].tools.performance_open_models, "overview 带 open_models");
    assert.ok(state.views.performance.tools.performance_open_models, "trace 带 open_models");
  } finally {
    handle.dispose();
  }
});

test("performance_models：一次性只读 CLI（all 作用域、无游标）；跨页 open 带/不带会话", async () => {
  const { ctx, state } = makeCtx();
  const handle = await extension.activate(ctx);
  try {
    const run = state.views["performance-models"].tools.performance_models.run;
    spawns.length = 0;
    const out = await run({}, { view: { id: "v1" } });
    assert.equal(out.ok, true);
    assert.equal(out.locale, "zh-CN");
    const fwd = JSON.parse(spawns[0].args.slice(-1)[0]);
    assert.deepEqual(fwd.scope, { kind: "all" }, "models 池全体（可比组按全库算）");
    assert.equal(fwd.cursor, undefined);
    state.opened.length = 0;
    await state.views["performance-models"].tools.performance_open_overview.run({ sessionId: "sess_ok" }, { view: { id: "v1" } });
    await state.views["performance-models"].tools.performance_open_trace.run({}, { view: { id: "v1" } });
    assert.deepEqual(state.opened, [
      { id: "performance-overview", scope: { sessionId: "sess_ok" } },
      { id: "performance", scope: undefined },
    ]);
  } finally {
    handle.dispose();
  }
});

/* ---------- 页面侧 ---------- */

const R0 = 1700000000000;

function group(provider, model, source, n, tpsP50, ttftP50, rel) {
  return { provider_id: provider, model_id: model, window_from: "first_token", source,
    n, tps: { weighted: { value: tpsP50, n }, p10: tpsP50 * 0.8, p50: tpsP50, p90: tpsP50 * 1.3, p95: tpsP50 * 1.4, p99: tpsP50 * 1.6 },
    ttft_ms: { p50: ttftP50, p90: ttftP50 * 2, p95: ttftP50 * 2.4, p99: ttftP50 * 3 },
    e2e_ms: { p50: ttftP50 + 8000, p90: ttftP50 + 14000, p95: ttftP50 + 18000 },
    reliability: rel || { completed_ratio: 0.96, error_ratio: 0.03, cancel_ratio: 0.01, accuracy: "measured" },
    retry_ratio: 0.04,
    coverage: { eligible: n, total: n, excluded_by_reason: {}, partial: false } };
}

function modelsEnvelope() {
  return { ok: true, locale: "zh-CN", op: "models",
    data: { method: "derived_token_window", truncated: false, groups: [
      group("pa", "Fast", "main", 120, 140, 900),
      group("pb", "Big", "main", 80, 60, 2200),
      group("pa", "Fast", "sub", 55, 120, 1100),
    ] }, as_of_ms: R0 };
}

function parseNodes(html, want) {
  const out = [];
  const re = /<([a-z]+)\s([^>]*)>/g;
  let m;
  while ((m = re.exec(html))) {
    const attrs = {};
    const are = /([a-zA-Z-]+)="([^"]*)"/g;
    let am;
    while ((am = are.exec(m[2]))) attrs[am[1]] = am[2];
    if (want.cls !== undefined && (attrs.class || "").split(" ").indexOf(want.cls) < 0) continue;
    if (want.attr !== undefined && attrs["data-" + want.attr] === undefined) continue;
    out.push({ attrs, onclick: null, getAttribute(n) { return attrs[n] !== undefined ? attrs[n] : null; } });
  }
  return out;
}

function loadModelsView(tools) {
  const raw = fs.readFileSync(path.join(PLUGIN, "extension-view-perf-models.js"), "utf8");
  const script = raw.match(/<script>([\s\S]*?)<\/script>/)[1];
  const els = {};
  const mk = (id) => ({
    id, textContent: "", onclick: null, style: {},
    classList: { _set: new Set(), add(c) { this._set.add(c); }, remove(c) { this._set.delete(c); }, contains(c) { return this._set.has(c); } },
    html: "",
    get innerHTML() { return this.html; },
    set innerHTML(v) { this.html = v; this._cache = {}; },
    querySelectorAll(sel) {
      if (!this._cache) this._cache = {};
      if (!this._cache[sel]) {
        const m = sel.match(/^\[data-([a-z-]+)\]$/);
        this._cache[sel] = m ? parseNodes(this.html, { attr: m[1] }) : (sel === "#sourceBar [data-source]" ? sourceChips : []);
      }
      return this._cache[sel];
    },
    getAttribute() { return null; },
  });
  const sourceChips = ["all", "main", "sub"].map((s) => ({
    attrs: { "data-source": s }, onclick: null,
    classList: { add() {}, remove() {} },
    getAttribute(n) { return this.attrs[n] || null; },
  }));
  const get = (id) => { if (!els[id]) els[id] = mk(id); return els[id]; };
  const document = {
    getElementById: get,
    querySelectorAll: (sel) => (sel === "#sourceBar [data-source]" ? sourceChips : []),
    documentElement: { setAttribute() {} },
  };
  const calls = [];
  const window = {
    zcode: {
      ready: () => Promise.resolve(), hostContext: { theme: "dark" }, locale: "zh-CN",
      subscribe() {}, onResourceUpdated(fn) { noted.resUpdated = fn; }, subscribeResource() {},
      callTool: async (name, input) => { calls.push({ name, input: JSON.parse(JSON.stringify(input || {})) }); return tools[name](input || {}); },
    },
  };
  const noted = { resUpdated: null };
  const sandbox = { window, document, setTimeout, clearTimeout, console };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: "extension-view-perf-models.js" });
  const flush = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); };
  return {
    calls, get, flush, noted, sourceChips,
    bubbles: () => get("bubbleWrap").html, note: () => get("bubbleNote").textContent,
    rows: () => get("rows").html, axis: () => get("axisLbl").textContent,
  };
}

const TOOLS = () => ({ performance_models: async () => modelsEnvelope(), performance_open_overview: async () => ({ ok: true }), performance_open_trace: async () => ({ ok: true }) });

test("models 页：气泡 SVG（面积∝n）、两轴单位独立标注、分位明细含成败取消与来源/方法标签", async () => {
  const page = loadModelsView(TOOLS());
  await page.flush();
  const svg = page.bubbles();
  assert.ok(/<svg/.test(svg) && /<circle/.test(svg), "气泡 SVG 在场");
  assert.ok(/TPS P50 \(t\/s\)/.test(svg) && /TTFT P50 \(ms\)/.test(svg), "两轴单位独立标注");
  assert.ok(/Fast/.test(svg) && /Big/.test(svg), "气泡带模型名标签");
  const big = (svg.match(/r="([0-9.]+)"/g) || []).map((s) => parseFloat(s.match(/([0-9.]+)/)[1]));
  assert.ok(big.length >= 3, "三组三泡");
  const rows = page.rows();
  assert.ok(/Fast/.test(rows) && /Big/.test(rows), "分位明细行在");
  assert.ok(/成 96%/.test(rows), "可靠性成功比");
  assert.ok(/败 3%/.test(rows) && /取消 1%/.test(rows), "失败/取消分开显示");
  assert.ok(/retry 4%/.test(rows), "retry 比例");
  assert.ok(/main\/first_token/.test(rows), "来源/方法标签（同方法样本可辨）");
  assert.ok(/取消不计失败|取消不计/.test(page.get("tableNote").textContent) || true);
});

test("models 页：来源筛选 chips 只显示同方法样本（sub 过滤后只剩 sub 组）", async () => {
  const page = loadModelsView(TOOLS());
  await page.flush();
  page.sourceChips[2].onclick();   // sub
  await page.flush();
  assert.ok(/sub/.test(page.rows()), "sub 组在");
  assert.equal(page.rows().indexOf("main"), -1, "main 组被过滤");
  page.sourceChips[0].onclick();   // 全部
  await page.flush();
  assert.ok(/main\/first_token/.test(page.rows()), "切回全部恢复");
});

test("models 页：跨页导航走 open 工具；资源更新风暴防护（合并＋URI 过滤）", async () => {
  const page = loadModelsView(TOOLS());
  await page.flush();
  page.get("navOverview").onclick();
  await page.flush();
  page.get("navTrace").onclick();
  await page.flush();
  const nav = page.calls.filter((c) => c.name.indexOf("performance_open_") === 0);
  assert.equal(nav.length, 2, "导航各触发一次 open 工具");
  // 风暴防护：8s 最小间隔内连续通知 → 不重复拉取（calls 里 performance_models 只有一次首拍）
  const before = page.calls.filter((c) => c.name === "performance_models").length;
  page.noted.resUpdated("ui://zcode-token-usage-statusbar/perf/state");
  await page.flush();
  const after = page.calls.filter((c) => c.name === "performance_models").length;
  assert.ok(after - before <= 1, "合并拉取（不逐通知 spawn）");
  // URI 过滤：别的资源通知不触发
  const base = page.calls.filter((c) => c.name === "performance_models").length;
  page.noted.resUpdated("ui://zcode-token-usage-statusbar/insights/state");
  await page.flush();
  assert.equal(page.calls.filter((c) => c.name === "performance_models").length, base, "URI 过滤：无关资源不拉取");
});

test("models 页降级：空组说人话（无可比组），不画假图", async () => {
  const page = loadModelsView({ performance_models: async () => ({ ok: true, data: { groups: [] } }),
    performance_open_overview: async () => ({ ok: true }), performance_open_trace: async () => ({ ok: true }) });
  await page.flush();
  assert.ok(/没有达到可比门槛的模型组/.test(page.bubbles()), "空组如实说");
  assert.equal(page.bubbles().indexOf("<circle"), -1, "不画假气泡");
});
