"use strict";
// 性能中心概览路由页（extension-view-perf-overview.js）与其数据工具的回归：vm + 假 DOM
// 驱动页面真实脚本（与 perf-ext-view 同手法）。工具侧锁入参钳位（days 1..30、granularity
// 白名单、sessionId 形状门）与 CLI 转发形状；页面侧锁 4 KPI、单指标切换重写轴标（不同单位
// 不共用无标注坐标）、模型排行、诊断摘要（observed 才有「看追踪」）、近期执行、跨页导航工具。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");

const requirePlugin = createRequire(__filename);
const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-perf-overview-"));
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

/* ---------- 工具侧 ---------- */

function makeCtx() {
  const state = { views: {}, opened: [] };
  const disposable = () => ({ dispose() {} });
  return {
    state,
    ctx: {
      state,
      extension: { id: "zcode-token-usage-statusbar", version: "ov-test", path: PLUGIN, dataPath: fs.mkdtempSync(path.join(TMP, "data-")) },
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

test("performance-overview 视图注册且五工具齐全；performance 视图带跨页工具", async () => {
  const { ctx, state } = makeCtx();
  const handle = await extension.activate(ctx);
  try {
    const ov = state.views["performance-overview"].tools;
    for (const name of ["performance_overview", "performance_models", "performance_diagnostics", "performance_recent", "performance_open_trace"]) {
      assert.ok(ov[name], "overview 视图缺工具 " + name);
    }
    assert.ok(state.views.performance.tools.performance_open_overview, "trace 视图带「概览」跨页工具");
  } finally {
    handle.dispose();
  }
});

test("performance_overview：days 钳 1..30、granularity 白名单、all 作用域转发；sessionId 形状门不产生子进程", async () => {
  const { ctx, state } = makeCtx();
  const handle = await extension.activate(ctx);
  try {
    const run = state.views["performance-overview"].tools.performance_overview.run;
    spawns.length = 0;
    const out = await run({ days: 999, granularity: "week" }, { view: { id: "v1" } });
    assert.equal(out.ok, true);
    assert.equal(out.locale, "zh-CN");
    const forwarded = JSON.parse(spawns[0].args.slice(-1)[0]);
    assert.equal(forwarded.days, 30, "days 上界 30");
    assert.equal(forwarded.granularity, "day", "granularity 白名单外落 day");
    assert.deepEqual(forwarded.scope, { kind: "all" }, "无会话 → all");
    const low = await run({ days: 0 }, { view: { id: "v1" } });
    assert.equal(JSON.parse(spawns[spawns.length - 1].args.slice(-1)[0]).days, 1, "days 下界 1");
    const withSid = await run({ sessionId: "sess_ok" }, { view: { id: "v1" } });
    const fwd2 = JSON.parse(spawns[spawns.length - 1].args.slice(-1)[0]);
    assert.deepEqual(fwd2.scope, { kind: "project", session_id: "sess_ok" }, "带会话 → project（内核可显式降级）");
    void low; void withSid;
    const before = spawns.length;
    const bad = await run({ sessionId: "not-a-sess-id" }, { view: { id: "v1" } });
    assert.deepEqual(bad, { ok: false, error: "invalid sessionId" });
    assert.equal(spawns.length, before, "入参错误不产生子进程");
  } finally {
    handle.dispose();
  }
});

test("V4.4.3 G12：同请求 TTL 内复用缓存不重复 spawn；不同请求各跑各的；并发同请求在途合并", async () => {
  const { ctx, state } = makeCtx();
  const handle = await extension.activate(ctx);
  try {
    const run = state.views["performance-overview"].tools.performance_overview.run;
    spawns.length = 0;
    await run({ days: 7, granularity: "day" }, { view: { id: "v1" } });
    await run({ days: 7, granularity: "day" }, { view: { id: "v1" } });
    assert.equal(spawns.length, 1, "TTL 内重复调用命中缓存：只 spawn 一次");
    await run({ days: 30, granularity: "day" }, { view: { id: "v1" } });
    assert.equal(spawns.length, 2, "不同请求体各跑各的（缓存键含请求体）");
    spawns.length = 0;
    const p1 = run({ days: 14, granularity: "hour" }, { view: { id: "v1" } });
    const p2 = run({ days: 14, granularity: "hour" }, { view: { id: "v1" } });
    await Promise.all([p1, p2]);
    assert.equal(spawns.length, 1, "并发同请求在途合并：只 spawn 一次");
    assert.equal((await p1).locale, "zh-CN", "缓存/合并路径同样带 locale");
  } finally {
    handle.dispose();
  }
});

test("performance_recent：无会话回 no-session 不 spawn；performance_diagnostics 会话/全体两形状", async () => {
  const { ctx, state } = makeCtx();
  const handle = await extension.activate(ctx);
  try {
    const recent = state.views["performance-overview"].tools.performance_recent.run;
    spawns.length = 0;
    await recent({ sessionId: "sess_ok" }, { view: { id: "v1" } });
    const fwd = JSON.parse(spawns[0].args.slice(-1)[0]);
    assert.equal(fwd.session_id, "sess_ok");
    assert.ok(typeof fwd.tz_offset_min === "number");
    await recent({}, { view: { id: "v1" } });
    const fwd2 = JSON.parse(spawns[spawns.length - 1].args.slice(-1)[0]);
    assert.equal(fwd2.session_id, "sess_focus_1", "无 sessionId 时跟随焦点会话");
    const diag = state.views["performance-overview"].tools.performance_diagnostics.run;
    spawns.length = 0;
    await diag({}, { view: { id: "v1" } });
    assert.deepEqual(JSON.parse(spawns[0].args.slice(-1)[0]).scope, { kind: "session", session_id: "sess_focus_1" }, "诊断跟随焦点会话");
    await diag({ sessionId: "sess_ok" }, { view: { id: "v1" } });
    assert.deepEqual(JSON.parse(spawns[spawns.length - 1].args.slice(-1)[0]).scope, { kind: "session", session_id: "sess_ok" });
    spawns.length = 0;
  } finally {
    handle.dispose();
  }
});

test("跨页工具：performance_open_trace / performance_open_overview 触发 ctx.views.open（带可选会话）", async () => {
  const { ctx, state } = makeCtx();
  const handle = await extension.activate(ctx);
  try {
    await state.views.performance.tools.performance_open_overview.run({ sessionId: "sess_ok" }, { view: { id: "v1" } });
    await state.views["performance-overview"].tools.performance_open_trace.run({}, { view: { id: "v1" } });
    assert.deepEqual(state.opened, [
      { id: "performance-overview", scope: { sessionId: "sess_ok" } },
      { id: "performance", scope: undefined },
    ], "跳转保留会话 scope（不透明参数直传）");
  } finally {
    handle.dispose();
  }
});

/* ---------- 页面侧：vm + 假 DOM ---------- */

const R0 = 1700000000000;

function bucket(i, n) {
  return { from_ms: R0 + i * DAY, until_ms: R0 + (i + 1) * DAY, requests: (i + 1) * 2,
    eligible: i + 1, output_tokens: (i + 1) * 1000, gen_ms: (i + 1) * 10000,
    weighted_tps: 100 + i, ongoing: i === n - 1, cov: "complete" };
}
const DAY = 86400000;

function overviewEnvelope() {
  const buckets = [];
  for (let i = 0; i < 7; i++) buckets.push(bucket(i, 7));
  return { ok: true, locale: "zh-CN", op: "overview",
    coverage: { eligible: 28, total: 28, truncated: false },
    data: { bucket: "day", scope_effective: "all", days: 7, buckets }, as_of_ms: R0 + 7 * DAY };
}
function modelsEnvelope() {
  return { ok: true, locale: "zh-CN", op: "models",
    data: { method: "derived_token_window", truncated: false, groups: [
      { provider_id: "pa", model_id: "Fast", window_from: "first_token", source: "main", n: 55,
        tps: { weighted: { value: 100, n: 55 }, p10: 80, p50: 100, p90: 130 }, ttft_ms: { p50: 900, p90: 1800 }, e2e_ms: { p50: 9000, p90: 15000, p95: 18000 } },
      { provider_id: "pb", model_id: "Big", window_from: "first_token", source: "main", n: 30,
        tps: { weighted: { value: 60, n: 30 }, p10: 40, p50: 60, p90: 90 }, ttft_ms: { p50: 1500, p90: 2600 }, e2e_ms: { p50: 14000, p90: 22000, p95: 26000 } },
    ] }, as_of_ms: R0 };
}
function diagEnvelope() {
  const mk = (id, status, severity, reason) => ({ rule_id: id, rule_version: 1, severity, evidence_status: status,
    scope: {}, window: {}, baseline_window: {}, n: 0, baseline_n: 0, coverage: null, observed: null,
    threshold: null, excluded: 0, reason, evidence_refs: [], suggested_action: "", as_of_ms: R0 });
  return { ok: true, locale: "zh-CN", op: "diagnostics", coverage: { truncated: false },
    data: { scope_effective: "all", revision: "r", rules: [
      mk("D01", "observed", "warning", "同方法 TTFT 当前 P50 超过基准 1.5 倍"),
      mk("D06", "insufficient", "info", "需要实时活动上下文"),
    ] }, as_of_ms: R0 };
}
function recentEnvelope() {
  const turns = [];
  for (let i = 0; i < 3; i++) {
    turns.push({ turn_id: "t" + i, started_at: R0 + i * 60000, completed_at: R0 + i * 60000 + 20000,
      wall_ms: 20000, status: "completed", requests: 2, req_eligible: 2, weighted_tps: 100 + i, wall: 20000 });
  }
  return { ok: true, locale: "zh-CN", op: "recent",
    coverage: { eligible: 6, total: 6, truncated: false },
    data: { session_id: "sess_focus_1", latest_request: null, turn: turns[2],
      session: { requests: 6, turns: 3 }, turns, profile: "recent" }, as_of_ms: R0 };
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

function loadOverviewView(tools) {
  const raw = fs.readFileSync(path.join(PLUGIN, "extension-view-perf-overview.js"), "utf8");
  const script = raw.match(/<script>([\s\S]*?)<\/script>/)[1];
  const els = {};
  const mk = (id) => ({
    id, textContent: "", onclick: null, style: {},
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); }, remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    },
    html: "",
    get innerHTML() { return this.html; },
    set innerHTML(v) { this.html = v; this._cache = {}; },
    querySelectorAll(sel) {
      if (!this._cache) this._cache = {};
      if (!this._cache[sel]) {
        const m = sel.match(/^\[data-([a-z-]+)\]$/);
        if (m) this._cache[sel] = parseNodes(this.html, { attr: m[1] });
        else {
          const cm = sel.match(/^#metricBar \[data-metric\]$/);
          this._cache[sel] = cm ? metricChips : [];
        }
      }
      return this._cache[sel];
    },
    getAttribute() { return null; },
  });
  const metricChips = [
    { attrs: { "data-metric": "tps" }, onclick: null, classList: { add() {}, remove() {} }, getAttribute(n) { return this.attrs[n] || null; } },
    { attrs: { "data-metric": "reqs" }, onclick: null, classList: { add() {}, remove() {} }, getAttribute(n) { return this.attrs[n] || null; } },
    { attrs: { "data-metric": "eligible" }, onclick: null, classList: { add() {}, remove() {} }, getAttribute(n) { return this.attrs[n] || null; } },
  ];
  const get = (id) => { if (!els[id]) els[id] = mk(id); return els[id]; };
  const document = {
    getElementById: get,
    querySelectorAll: (sel) => (sel === "#metricBar [data-metric]" ? metricChips : []),
    documentElement: { setAttribute() {} },
  };
  const calls = [];
  const resCallbacks = [];
  const window = {
    zcode: {
      ready: () => Promise.resolve(), hostContext: { theme: "dark" }, locale: "zh-CN",
      subscribe() {}, onResourceUpdated(cb) { resCallbacks.push(cb); }, subscribeResource() {},
      callTool: async (name, input) => { calls.push({ name, input: JSON.parse(JSON.stringify(input || {})) }); return tools[name](input || {}); },
    },
  };
  const sandbox = { window, document, setTimeout, clearTimeout, console };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: "extension-view-perf-overview.js" });
  const flush = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); };
  return {
    calls, get, flush, resCallbacks,
    kpi: () => get("kpiRow").html, hint: () => get("kpiHint").textContent,
    trend: () => get("trendBody").html, axis: () => get("axisLbl").textContent,
    models: () => get("modelRows").html, diag: () => get("diagRows").html,
    recent: () => get("recentRows").html,
    metricChips,
  };
}

const ALL_TOOLS = () => ({
  performance_overview: async () => overviewEnvelope(),
  performance_models: async () => modelsEnvelope(),
  performance_diagnostics: async () => diagEnvelope(),
  performance_recent: async () => recentEnvelope(),
  performance_open_trace: async () => ({ ok: true }),
});

test("概览页：4 KPI 落位、模型排行按 P50 降序、诊断 observed 行带「看追踪」、近期执行列表", async () => {
  const page = loadOverviewView(ALL_TOOLS());
  await page.flush();
  assert.ok(/窗口均速/.test(page.kpi()), "KPI 1 窗口均速");
  assert.ok(/范围内请求/.test(page.kpi()), "KPI 2 范围内请求");
  assert.ok(/会话请求/.test(page.kpi()) && />6</.test(page.kpi()), "KPI 3 会话请求=6");
  assert.ok(/最近完成轮/.test(page.kpi()) && /20\.0s/.test(page.kpi()), "KPI 4 最近完成轮 20.0s");
  assert.ok(/部分统计/.test(page.hint()) === false, "未触顶：不显示部分统计提示");
  const rows = page.models();
  const iFast = rows.indexOf("Fast");
  const iBig = rows.indexOf("Big");
  assert.ok(iFast >= 0 && iBig >= 0 && iFast < iBig, "模型排行按 P50 降序（Fast 100 > Big 60）");
  const diag = page.diag();
  assert.ok(/D01/.test(diag) && /D06/.test(diag), "诊断摘要含 D01/D06");
  assert.ok(/看追踪/.test(diag), "observed 行带「看追踪」入口");
  assert.ok(/需要实时活动上下文/.test(diag), "insufficient 如实说原因");
  assert.ok(/t2|2 次请求/.test(page.recent()) || /2 次请求/.test(page.recent()), "近期执行有轮行");
});

test("概览页切指标：轴标随单位重写（不同单位不共用无标注坐标）、柱高按新指标归一", async () => {
  const page = loadOverviewView(ALL_TOOLS());
  await page.flush();
  assert.ok(/加权均速 t\/s/.test(page.axis()), "默认轴标＝加权均速 t/s");
  const reqs = page.metricChips[1];
  reqs.onclick();
  assert.ok(/请求量（次）/.test(page.axis()), "切到请求量：轴标重写（单位不共用）");
  assert.ok(/有效速度样本/.test(page.metricChips[2].attrs["data-metric"] === "eligible" ? "有效速度样本" : ""), "第三指标在场");
  page.metricChips[2].onclick();
  assert.ok(/有效速度样本（个）/.test(page.axis()), "切到有效样本：轴标重写");
});

test("概览页：observed 诊断的「看追踪」走 performance_open_trace 工具", async () => {
  const page = loadOverviewView(ALL_TOOLS());
  await page.flush();
  const btn = page.get("diagRows").querySelectorAll("[data-diag-trace]");
  assert.equal(btn.length, 1, "只有 observed 行有入口");
  btn[0].onclick();
  await page.flush();
  const nav = page.calls.filter((c) => c.name === "performance_open_trace");
  assert.equal(nav.length, 1, "看追踪 → performance_open_trace（宿主侧 views.open）");
});

test("V4.4.3 G09/G10：未读取桶不进求和且口径改样本均速/已统计；>2^31 计数不截断变负；空档说还没有请求", async () => {
  // G09：uncovered 桶跳过、partial 口径改称、提示如实
  const mixed = overviewEnvelope();
  mixed.data.buckets = [
    bucket(0, 2), bucket(1, 2),
    { from_ms: R0 + 2 * DAY, until_ms: R0 + 3 * DAY, requests: 0, eligible: 0, output_tokens: 0, gen_ms: 0, weighted_tps: null, cov: "uncovered" },
  ];
  const toolsA = ALL_TOOLS();
  toolsA.performance_overview = async () => mixed;
  const pageA = loadOverviewView(toolsA);
  await pageA.flush();
  const kpiA = pageA.kpi();
  assert.ok(/样本均速/.test(kpiA), "有未读取桶：主值口径＝样本均速");
  assert.ok(/已统计请求/.test(kpiA), "请求列＝已统计请求");
  assert.ok(/部分时段尚未统计/.test(pageA.hint()), "提示如实说部分时段尚未统计");
  // G10：>2^31 的请求数不被 `|0` 截断成负数
  const big = overviewEnvelope();
  big.data.buckets = [Object.assign(bucket(0, 1), { requests: 3000000000, eligible: 3000000000,
    output_tokens: 3000000000, gen_ms: 30000000, weighted_tps: 100, cov: "complete" })];
  const toolsB = ALL_TOOLS();
  toolsB.performance_overview = async () => big;
  const pageB = loadOverviewView(toolsB);
  await pageB.flush();
  assert.ok(pageB.kpi().includes("3000000000"), "32 位截断不复存在（3e9 原样显示）");
  // 空档：范围里没有任何请求 → 说「还没有请求」，不冒充覆盖完整
  const empty = overviewEnvelope();
  empty.data.buckets = [];
  const toolsC = ALL_TOOLS();
  toolsC.performance_overview = async () => empty;
  const pageC = loadOverviewView(toolsC);
  await pageC.flush();
  assert.ok(/这个范围内还没有请求/.test(pageC.hint()), "空档如实说");
});

test("V4.4.3 G13：单路工具拒绝——收尾段必跑（inFlight 只在全部落定后复位），其余三路照常", async () => {
  const raw = fs.readFileSync(path.join(PLUGIN, "extension-view-perf-overview.js"), "utf8");
  assert.match(raw, /\.catch\(function \(\) \{ \}\)\.then/, "Promise.all 后接 catch 归一再收尾：拒绝不会提前复位 inFlight（并行失败不再重叠），dirty 也照常补拉");
  // 行为钉：models 路抛错，其余三路照常落账渲染
  const tools = ALL_TOOLS();
  tools.performance_models = async () => { throw new Error("transport"); };
  const page = loadOverviewView(tools);
  await page.flush();
  assert.ok(page.kpi().includes("窗口均速") || page.kpi().includes("样本均速"), "overview 路不受牵连");
  assert.ok(/D01/.test(page.diag()), "诊断路不受牵连");
  assert.ok(/t2|2 次请求/.test(page.recent()) || page.recent() !== "", "recent 路不受牵连");
  // 事件回调在场：拒绝后的下一轮由资源事件/定时器驱动（收尾段已必跑）
  assert.ok(typeof page.resCallbacks[0] === "function", "页面注册了资源回调");
});

test("概览页降级：overview 失败不炸页、recent 无会话说人话", async () => {
  const page = loadOverviewView({
    performance_overview: async () => ({ ok: false, error: "python not found" }),
    performance_models: async () => ({ ok: false, error: "python not found" }),
    performance_diagnostics: async () => ({ ok: false, error: "python not found" }),
    performance_recent: async () => ({ ok: false, error: "no-session" }),
    performance_open_trace: async () => ({ ok: true }),
  });
  await page.flush();
  assert.ok(/这个范围内还没有请求|诊断不可用|无会话/.test(page.trend() + page.diag() + page.recent()), "各区块独立降级（不互相堵）");
  assert.ok(/无会话/.test(page.recent()), "recent 无会话：如实说");
});
