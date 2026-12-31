"use strict";
// 扩展沙箱视图（view-insights.html / view-context.html）渲染回归：假 DOM + 假 window.zcode 驱动页面里的真实脚本。
// 锁定：实测环形图取代按比例推算的分段、估算八分类默认折叠、主/子代理切换、质量卡片、
// 浏览器最新在前 + 游标翻页 + 逐轮模式 + 筛选片、抓包开关。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

// 视图页面是插件顶层的 extension-view-*.js（内容是 HTML，宿主按文本读；放顶层是为了兼容在野旧版解包器）
const DIR = path.join(__dirname, "..", "plugins", "zcode-token-usage-statusbar");

function mkEl(id) {
  return {
    id, innerHTML: "", textContent: "", onclick: null, oninput: null, handlers: {},
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener(ev, fn) { this.handlers[ev] = fn; },
    getAttribute() { return null; }, focus() {}, setSelectionRange() {},
  };
}

function loadView(file, tools, opts = {}) {
  const script = fs.readFileSync(path.join(DIR, file), "utf8").match(/<script>([\s\S]*?)<\/script>/)[1];
  const els = {};
  const get = (id) => { if (!els[id]) els[id] = mkEl(id); return els[id]; };
  const hooks = {};   // content.querySelectorAll(sel) → 合成节点
  get("content").querySelectorAll = (sel) => (hooks[sel] ? hooks[sel]() : []);
  // 贴近真实 DOM 的两点语义：每次写 innerHTML 算一次重建——.timeline-wrap 变成新节点（横向滚动位置归零）；
  // 页面的纵向滚动容器（document.scrollingElement）则跨重绘是同一个节点
  let html = "", tlNode = { scrollLeft: 0 };
  Object.defineProperty(get("content"), "innerHTML", { get: () => html, set: (v) => { html = v; tlNode = { scrollLeft: 0 }; } });
  get("content").querySelector = (sel) => (sel === ".timeline-wrap" && html.includes("timeline-wrap") ? tlNode : null);
  const scroller = { scrollTop: 0 };
  const tabs = ["stats", "browser", "events"].map((t) => { const b = mkEl("tab-" + t); b.getAttribute = (n) => (n === "data-tab" ? t : null); return b; });
  const pills = ["all", "main", "sub"].map((m) => { const b = mkEl("split-" + m); b.getAttribute = (n) => (n === "data-split" ? m : null); return b; });
  const document = {
    getElementById: get,
    scrollingElement: scroller,
    querySelectorAll: (sel) => (sel === ".tab" ? tabs : sel === "[data-split]" ? pills : []),
    documentElement: { dataset: {} },
  };
  const calls = [];
  const noted = { toast: null, said: "" };
  const window = {
    zcode: {
      ready: () => Promise.resolve(), hostContext: { theme: "dark" },
      subscribe() {}, onResourceUpdated(fn) { noted.resUpdated = fn; }, subscribeResource() {},
      callTool: async (name, input) => { calls.push({ name, input }); return tools[name] ? tools[name](input) : { ok: false, error: "no tool" }; },
    },
  };
  const sandbox = { window, document, setTimeout, clearTimeout, console };
  sandbox.setTimeout = (fn) => { noted.toast = fn; return 0; };   // showToast 走 setTimeout：截下回调供断言
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: file });
  // 调用入参诞生在 vm 的 realm 里，deepEqual 会因原型不同判不等：按 JSON 归一后再比
  const plain = (x) => JSON.parse(JSON.stringify(x));
  const flush = async () => {
    await new Promise((r) => setImmediate(r));
    const t = get("toast");
    if (t && t.textContent) noted.said = t.textContent;
    if (opts.onToast && noted.said) opts.onToast(noted.said);
  };
  return { calls, hooks, get, tabs, pills, plain, scroller, sandbox, fireResource: () => noted.resUpdated && noted.resUpdated(), toast: () => noted.said, html: () => get("content").innerHTML, flush };
}

/* ---------- 样本快照（字段形状与 zusage.py 对齐）---------- */
const T0 = 1700000000000;
const bucket = (req, inp, out, genMs) => ({ requests: req, tokens: inp + out, inp, out, reas: 0, cr: Math.round(inp * 0.6), cw: 0, durMs: genMs + 1000, ttftMs: 1000, genMs,
  costUsd: 0.5, tps: Math.round(out / (genMs / 1000) * 10) / 10, cacheHitRate: 60, toolCalls: 3 });
const SPLIT = { all: { ...bucket(6, 4000, 800, 10000), sessions: 2 }, main: { ...bucket(4, 1500, 300, 2550), sessions: 1 }, sub: { ...bucket(1, 2400, 400, 4000), sessions: 1 } };
const ERRORS = { requests: 5, failedAttempts: 2, failed: 1, cancelled: 1, retries: 1, byType: { rate_limited: 1, cancelled: 1 } };
const TOOLQ = { total: 3, errorStatus: 1, nonZeroExit: 1, truncated: 1, readOnly: 1, destructive: 0, p50Ms: 120, p95Ms: 3000, avgMs: 1057 };
const COMP = { time: T0, auto: true, trigger: "auto", preTokens: 900000, postTokens: 50000, summarized: 40, kept: 1, willRetrigger: true, reason: "context_limit" };
const TOKEN_BREAKDOWN = [
  { id: "systemPrompt", tokens: 173 }, { id: "toolSchemas", tokens: 650 }, { id: "userMessages", tokens: 25 },
  { id: "injectedContext", tokens: 99 }, { id: "skillInjections", tokens: 50 }, { id: "toolCalls", tokens: 912 },
  { id: "reasoning", tokens: 150 }, { id: "answers", tokens: 650 },
];

const insightsSnap = () => ({
  ok: true, locale: "zh-CN",
  kpi: { sessions: 2, archivedSessions: 0, turns: 9, requests: 6, billedTokens: 4800, inputTokens: 4000, outputTokens: 800, cacheReadTokens: 2400,
    cacheHitRate: 60, costUsd: 0.5, fx: 7.1, toolCalls: 18, toolDurationMs: 3000, activeDurationMs: 20000, modelCalls: 6, tps: 61.5 },
  split: SPLIT,
  tokenSplit: [{ id: "cacheRead", tokens: 2400 }, { id: "cacheWrite", tokens: 0 }, { id: "bareInput", tokens: 1600 }, { id: "reasoning", tokens: 150 }, { id: "answers", tokens: 650 }],
  tokenBreakdown: TOKEN_BREAKDOWN, tokenBreakdownBasis: "ratio",
  timingBreakdown: { ttftMs: 6000, genMs: 13000, toolRunsMs: 3000, modelMs: 19000, avgTtftMs: 1500 },
  daily: Array.from({ length: 7 }, (_, i) => ({ date: "2026-11-" + String(21 + i), tokens: 600, costUsd: 0.07, requests: 1, sessions: 1,
    mainTokens: 400, subTokens: 200, mainCostUsd: 0.05, subCostUsd: 0.02, errors: i === 6 ? 2 : 0, rateLimited: i === 6 ? 1 : 0 })),
  heatmap: Array.from({ length: 56 }, (_, i) => ({ date: "2026-09-" + String((i % 28) + 1), tokens: 10, sessions: 1, avgTps: i % 3 ? 90 : 0 })),
  topSkills: [], topTools: [], topPrograms: [],
  topModels: [
    { modelId: "GLM-5.4", providerId: "p1", requests: 5, tokens: 2400, avgTps: 70, costUsd: 0.4, bySource: { all: { tokens: 2400, requests: 5, tps: 70, costUsd: 0.4 }, main: { tokens: 1500, requests: 4, tps: 117.6, costUsd: 0.3 } } },
    { modelId: "glm-flash", providerId: "p2", requests: 1, tokens: 2400, avgTps: 100, costUsd: 0.1, bySource: { all: { tokens: 2400, requests: 1, tps: 100, costUsd: 0.1 }, sub: { tokens: 2400, requests: 1, tps: 100, costUsd: 0.1 } } },
  ],
  sessions: [{ id: "sess_1", title: "T", directory: "/tmp/proj", archived: false, createdAt: T0, endTime: T0 + 3600000, updatedAt: T0 + 3600000,
    turns: 2, steps: 5, requests: 5, tokens: 1570, costUsd: 0.01, tps: 117.6, lastContext: 1000, models: ["GLM-5.4"] }],
  errors: ERRORS, toolQuality: TOOLQ, compactions: [COMP],
  compactionHealth: { count: 1, willRetrigger: 1, avgReductionPct: 94.4, latest: COMP },
  capture: null,
});

const stats = () => ({
  ok: true,
  session: { id: "sess_1", title: "T", directory: "/tmp/proj" },
  kpi: { turns: 2, steps: 5, skillLoads: 0, answers: 2, contextEvents: { inject: 0, compact: 1, prune: 0 }, inputTokens: 1570, outputTokens: 310,
    cacheReadTokens: 1000, cacheCreationTokens: 100, billedTokens: 1880, cacheHitRate: 63.7, tps: 117.6, costUsd: 0.01, fx: 7.1, toolCalls: 3, toolErrors: 1 },
  inputOutput: { user: 3, read: 1, write: 0, search: 0 }, tools: [{ name: "Read", count: 1, errors: 0 }], commandPrograms: [],
  fleet: { self: {}, subagents: [] },
  tokenBreakdown: TOKEN_BREAKDOWN, tokenBreakdownBasis: "ratio",
  tokenSplit: [{ id: "cacheRead", tokens: 1000 }, { id: "cacheWrite", tokens: 100 }, { id: "bareInput", tokens: 470 }, { id: "reasoning", tokens: 50 }, { id: "answers", tokens: 260 }],
  timing: { modelDurationMs: 3600, toolDurationMs: 3170, totalDurationMs: 6770, avgTtftMs: 237, tps: 117.6, ttftMs: 950, genMs: 2650, toolRunsMs: 3170 },
  split: { all: bucket(5, 1570, 310, 2550), main: bucket(4, 1500, 300, 2550), aux: bucket(1, 70, 10, 100) },
  errors: ERRORS, toolQuality: TOOLQ, compactions: [COMP],
  turns: [{ n: 1, turnId: "turn_1", status: "completed", startedAt: T0, completedAt: T0 + 9000, durationMs: 9000, requests: 2, retries: 0, toolCalls: 1, toolErrors: 0,
            inputTokens: 1000, outputTokens: 200, reasoningTokens: 50, cacheReadTokens: 600, cancelled: false, contextExceeded: false, errorType: "" },
          { n: 2, turnId: "turn_2", status: "completed", startedAt: T0 + 16000, completedAt: T0 + 17000, durationMs: 1000, requests: 2, retries: 1, toolCalls: 1, toolErrors: 0,
            inputTokens: 500, outputTokens: 100, reasoningTokens: 0, cacheReadTokens: 400, cancelled: false, contextExceeded: false, errorType: "" }],
  capture: { enabled: false },
  models: [{ model: "deepseek-chat", provider: "deepseek", tokens: 1570, requests: 4, avgTps: 117.6, costUsd: 0.01, bySource: { all: {}, main: {} } }],
});

const CURSOR = { s: 4, t: T0 + 5000, id: "m4" };
const msg = (id, seq, role, extra, parts) => ({ id, sequence: seq, role, modelId: role === "assistant" ? "deepseek-chat" : "", time: T0 + seq * 1000,
  tps: 0, durationMs: 0, ttftMs: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, ...extra, parts });
const PAGE0 = { ok: true, sessionId: "sess_1", order: "desc", turnId: "", totalMessages: 5, hasMore: true, offset: 0, limit: 80, cursor: CURSOR,
  messages: [msg("m5", 5, "user", {}, [{ type: "compaction", time: T0, compaction: COMP }]),
             msg("m4", 4, "assistant", {}, [{ type: "reasoning", text: "think", estTokens: 2 }])],
  fileActivity: [], commands: [], events: [{ kind: "context_compaction", status: "done", time: T0, compaction: COMP }], capturedRequests: [] };
const PAGE1 = { ok: true, sessionId: "sess_1", order: "desc", turnId: "", totalMessages: 3, hasMore: false, offset: 0, limit: 80, cursor: { s: 2, t: T0 + 2000, id: "m2" },
  messages: [msg("m3", 3, "user", {}, [{ type: "text", text: "third" }]),
             msg("m2", 2, "assistant", { inputTokens: 1000, cacheReadTokens: 600, outputTokens: 200 }, [{ type: "tool", toolName: "Bash", status: "completed", cat: "command", input: "{}", output: "ok", estTokens: 3 }])],
  fileActivity: [], commands: [], events: [], capturedRequests: [] };
const TURN_PAGE = { ok: true, sessionId: "sess_1", order: "asc", turnId: "turn_1", totalMessages: 2, hasMore: false, offset: 0, limit: 300, cursor: null,
  messages: [msg("m1", 1, "user", {}, [{ type: "text", text: "first" }]),
             msg("m2", 2, "assistant", { inputTokens: 1000, cacheReadTokens: 600, outputTokens: 200 }, [{ type: "reasoning", text: "plan", estTokens: 4 }])],
  fileActivity: [], commands: [], events: [], capturedRequests: [] };

const contextTools = () => {
  let captureOn = false;
  return {
    context_snapshot: () => ({ status: "ready", sessionId: "sess_1", isDraft: false, locale: "zh-CN", composition: null, contextPaths: null,
      capture: { enabled: captureOn }, stats: stats() }),
    context_browser: (input) => (input.turnId ? TURN_PAGE : input.before ? PAGE1 : PAGE0),
    context_capture_set: (input) => { captureOn = Boolean(input.enabled); return { ok: true, enabled: captureOn }; },
  };
};

/* ---------- 洞察页 ---------- */
test("insights: measured donuts replace ratio-derived segments; estimated 8-category is collapsed and labelled", async () => {
  const v = loadView("extension-view-insights.js", { insights_snapshot: insightsSnap });
  await v.flush();
  const html = v.html();
  assert.ok(html.includes("Token 统计（实测）") && html.includes("耗时统计（实测）"));
  for (const label of ["缓存读取", "缓存写入", "未命中输入", "首字等待", "模型生成", "工具执行"]) assert.ok(html.includes(label), "实测图例：" + label);
  for (const gone of ["其他开销", "Overhead", "模型等待 TTFT"]) assert.ok(!html.includes(gone), "按比例推算的分段不得出现：" + gone);
  assert.ok(/<details class="est-box"><summary>8 分类构成（估算）/.test(html), "估算八分类存在");
  assert.ok(!/<details class="est-box" open/.test(html), "估算八分类默认折叠");
  assert.ok(html.includes("用量库不存各类别的 token，以下均为估算值"));
  assert.ok(html.includes("≈1,200") || html.includes("≈1200") || html.includes("≈"), "估算值带 ≈ 标记");
});

test("insights: main/sub switch drives KPI row, daily chart, token split and model table", async () => {
  const v = loadView("extension-view-insights.js", { insights_snapshot: insightsSnap });
  await v.flush();
  let html = v.html();
  assert.ok(html.includes("4800"), "全部请求：合计 token");
  assert.ok(html.includes("glm-flash") && html.includes("GLM-5.4"), "全部请求：两个模型都在表里");
  assert.ok(html.includes("已归档"), "全部请求的会话副标是归档数");
  assert.ok(html.includes("失败尝试"), "日图带每日失败条");
  assert.equal(typeof v.pills[1].onclick, "function", "切换胶囊已绑定");
  v.pills[1].onclick();
  html = v.html();
  assert.ok(html.includes("1800"), "主会话：1500+300");
  assert.ok(html.includes("117.6 tok/s"), "主会话：用主会话桶的均速");
  assert.ok(html.includes("该来源的会话数"));
  assert.ok(html.includes("GLM-5.4") && !html.includes("glm-flash"), "主会话：没有主会话请求的模型不进表");
  v.pills[2].onclick();
  html = v.html();
  assert.ok(html.includes("glm-flash") && !html.includes("GLM-5.4"));
  assert.ok(html.includes("2800"), "子会话：2400+400");
});

test("insights: quality cards render errors, compaction health and tool quality", async () => {
  let opened = null;
  const v = loadView("extension-view-insights.js", { insights_snapshot: insightsSnap, insights_open_session: (i) => { opened = i; return { ok: true }; } });
  await v.flush();
  const html = v.html();
  for (const label of ["错误与重试", "限流", "已取消", "压缩健康度", "94.4%", "下轮再压缩", "工具质量", "非零退出", "只读占比", "P50 / P95"]) {
    assert.ok(html.includes(label), "质量卡片：" + label);
  }
  assert.ok(html.includes("2 / 5"), "失败尝试 / 请求数");
  assert.ok(html.includes("err-strip"), "每日失败趋势条");
  assert.equal(v.calls.filter((c) => c.name === "insights_snapshot").length, 1);
  assert.equal(opened, null, "加载时不触发跳转");
});

/* ---------- Context 标签页 ---------- */
test("context stats tab: measured donuts, compaction log, quality and turn table", async () => {
  const v = loadView("extension-view-context.js", contextTools());
  await v.flush();
  const html = v.html();
  for (const label of ["Token Stats（实测）", "Timing Stats（实测）", "首字等待", "模型生成", "压缩记录", "下轮再压缩", "错误与重试", "工具质量", "逐轮", "点击一行看该轮消息"]) {
    assert.ok(html.includes(label), "Stats 分段：" + label);
  }
  assert.ok(/<span>Context Stats<\/span><\/div>/.test(html), "Context Stats 卡片头右侧不再显示会话标题（用户 11-27 要求删除）");
  for (const gone of ["Overhead", "其他</span>", "No compactions in this session"]) assert.ok(!html.includes(gone), "不得出现：" + gone);
  assert.ok(/<details class="est-box"><summary>8 分类构成（估算）/.test(html), "估算八分类存在且折叠");
  assert.ok(html.includes("data-turn=\"turn_1\"") && html.includes("data-turn=\"turn_2\""));
  assert.ok(html.indexOf("data-turn=\"turn_2\"") < html.indexOf("data-turn=\"turn_1\""), "逐轮表最新在上");
  assert.equal(v.calls.length, 1);
  assert.equal(v.calls[0].name, "context_snapshot");
});

test("context browser: newest first, cursor paging appends older pages, filters extended", async () => {
  const v = loadView("extension-view-context.js", contextTools());
  await v.flush();
  v.tabs[1].handlers.click();
  await v.flush();
  let html = v.html();
  const call = v.calls.find((c) => c.name === "context_browser");
  assert.deepEqual(v.plain(call.input), { limit: 80, offset: 0 });
  assert.ok(html.indexOf("#5") < html.indexOf("#4"), "最新在前");
  for (const chip of ["全部", "Thinking", "Tools", "Answer", "用户", "文件", "命令", "事件"]) assert.ok(html.includes(">" + chip + "</button>"), "筛选片：" + chip);
  assert.ok(html.includes("加载更早的消息") && html.includes("id=\"bMore\""));
  assert.ok(html.includes("启用抓包") && html.includes("请求抓包未启用"), "抓包关闭时给出开关与说明");
  assert.ok(html.includes("(≈2 tok)"), "字符估算带 ≈");
  assert.ok(html.includes("90.00万") && html.includes("5.00万"), "压缩 part 在消息流里可见（压缩前 → 压缩后）");
  assert.ok(!html.includes("回到最新"), "还没翻页时不出现回到最新");

  v.get("bMore").onclick();
  await v.flush();
  const more = v.calls.filter((c) => c.name === "context_browser").pop();
  assert.deepEqual(v.plain(more.input), { limit: 80, offset: 0, before: CURSOR }, "带上一页最老一条的游标");
  html = v.html();
  assert.ok(html.indexOf("#5") < html.indexOf("#4") && html.indexOf("#4") < html.indexOf("#3") && html.indexOf("#3") < html.indexOf("#2"), "更老的一页接在后面");
  assert.ok(html.includes("in 1000") && html.includes("(cache 60.0%)") && html.includes("out 200"), "消息头显示实测 token");
  assert.ok(html.includes("回到最新") && !html.includes("id=\"bMore\""), "翻到底后不再有加载更多");
  v.get("bLatest").onclick();
  assert.ok(!v.html().includes("回到最新"), "回到最新清掉更老页");
});

test("context browser: turn mode opens that turn oldest-first and can exit", async () => {
  const v = loadView("extension-view-context.js", contextTools());
  await v.flush();
  const row = mkEl("row");
  row.getAttribute = (n) => (n === "data-turn" ? "turn_1" : null);   // 同一个节点反复返回：绑定后才能取到 onclick
  v.hooks["[data-turn]"] = () => [row];
  v.tabs[0].handlers.click();
  assert.equal(typeof row.onclick, "function", "逐轮行已绑定点击");
  row.onclick();
  await v.flush();
  const call = v.calls.filter((c) => c.name === "context_browser").pop();
  assert.deepEqual(v.plain(call.input), { limit: 300, offset: 0, turnId: "turn_1" });
  const html = v.html();
  assert.ok(html.includes("逐轮消息") && html.includes("退出逐轮"));
  assert.ok(html.indexOf("#1") < html.indexOf("#2"), "逐轮模式时间正序");
  v.get("bExitTurn").onclick();
  await v.flush();
  assert.deepEqual(v.plain(v.calls.filter((c) => c.name === "context_browser").pop().input), { limit: 80, offset: 0 }, "退出逐轮回到最新");
});

test("context events tab lists compaction with before/after tokens; capture toggle calls the tool and refreshes", async () => {
  const v = loadView("extension-view-context.js", contextTools());
  await v.flush();
  v.tabs[1].handlers.click();
  await v.flush();
  v.get("bCapture").onclick();
  await v.flush();
  const set = v.calls.find((c) => c.name === "context_capture_set");
  assert.deepEqual(v.plain(set.input), { enabled: true }, "关闭状态下点击=开启");
  assert.ok(v.calls.filter((c) => c.name === "context_snapshot").length >= 2, "切换后重新取快照");
  const html = v.html();
  assert.ok(html.includes("关闭抓包"), "开关状态随快照更新");
  assert.ok(html.includes("抓包已开启，还没有本会话的记录"));
  v.tabs[2].handlers.click();
  const ev = v.html();
  assert.ok(ev.includes("context_compaction") && ev.includes("90.00万 → 5.00万"), "事件页显示压缩前后 token");
});

test("context browser: an extension process still on the old version degrades to a hint instead of wrong data", async () => {
  // 旧版 extension.mjs：不认 turnId / before（永远回首页），也没有 context_capture_set
  let noted = "";
  const v = loadView("extension-view-context.js", {
    context_snapshot: () => ({ status: "ready", sessionId: "sess_1", isDraft: false, locale: "zh-CN", composition: null, contextPaths: null, capture: { enabled: false }, stats: stats() }),
    context_browser: () => PAGE0,
  }, { onToast: (m) => { noted = m; } });
  await v.flush();
  v.tabs[1].handlers.click();
  await v.flush();
  v.get("bMore").onclick();
  await v.flush();
  const html = v.html();
  assert.ok(html.includes("翻页暂不可用") && html.includes("重启 ZCode 后生效"), "翻页给出提示");
  assert.equal(html.split("#5").length - 1, 1, "同一页不重复追加");
  assert.ok(!html.includes("id=\"bMore\""), "不再提供加载更多");
  const row = mkEl("row");
  row.getAttribute = (n) => (n === "data-turn" ? "turn_1" : null);
  v.hooks["[data-turn]"] = () => [row];
  v.get("bExitTurn").onclick();
  await v.flush();
  v.tabs[0].handlers.click();
  v.get("content").querySelectorAll("[data-turn]")[0].onclick();
  await v.flush();
  const stale = v.html();
  assert.ok(stale.includes("逐轮视图暂不可用") && !stale.includes("#5"), "逐轮模式不拿普通页冒充");
  v.get("bExitTurn").onclick();
  await v.flush();
  v.get("bCapture").onclick();
  await v.flush();
  assert.ok(noted.includes("抓包开关暂不可用"), "开关缺失时给出提示，不静默");
  assert.ok(!v.html().includes("抓包已开启"), "状态没有被误标成已开启");
});

test("insights: a source bucket with no requests in the window shows explicit zeros, not global numbers", async () => {
  // 审查第 1 轮 MINOR：切到「子代理」而窗口内没有子代理请求时，此前回退显示全局数字
  const snap = insightsSnap();
  snap.split = { all: SPLIT.all, main: SPLIT.main };
  const v = loadView("extension-view-insights.js", { insights_snapshot: () => snap });
  await v.flush();
  assert.ok(v.html().includes("4800"), "前置：全部请求显示合计");
  v.pills[2].onclick();
  const html = v.html();
  assert.ok(!html.includes("4800"), "子代理档不显示全局 token");
  assert.ok(!html.includes("6,923") && !html.includes("61.5 tok/s"), "子代理档不显示全局均速");
  assert.ok(html.includes("0 次请求") && html.includes("该来源的会话数"), "显式的 0");
});

test("context browser: clicking a timeline bar or a snapshot refresh keeps scroll positions; switching tabs returns to top", async () => {
  // 用户 11-27 实机报告：点柱子后时间线横向滚动条回到起点。原因是整段 innerHTML 重建换了滚动容器节点。
  const steps = Array.from({ length: 40 }, (_, i) => ({ step: i + 1, inputTokens: 1000 + i * 100, outputTokens: 50, tps: 90, modelId: "m", durationMs: 1000, ttftMs: 100, cacheReadTokens: 0 }));
  const tools = contextTools();
  let sid = "sess_1";
  tools.context_snapshot = () => ({ status: "ready", sessionId: sid, isDraft: false, locale: "zh-CN", composition: null, contextPaths: null,
    capture: { enabled: false }, stats: Object.assign(stats(), { steps }) });
  const v = loadView("extension-view-context.js", tools);
  await v.flush();
  v.tabs[1].handlers.click();
  await v.flush();
  const content = v.get("content");
  assert.ok(content.querySelector(".timeline-wrap"), "前置：浏览器分段有时间线");
  const bar = mkEl("bar");
  bar.getAttribute = (n) => (n === "data-step" ? "37" : null);
  v.hooks["[data-step]"] = () => [bar];
  v.tabs[1].handlers.click();
  await v.flush();
  assert.equal(typeof bar.onclick, "function", "前置：柱子已绑定点击");
  content.querySelector(".timeline-wrap").scrollLeft = 480;   // 用户把时间线横向滚到靠后
  v.scroller.scrollTop = 260;                                  // 页面也往下滚了
  bar.onclick();
  assert.ok(v.html().includes("Step #37"), "选中详情出现");
  assert.equal(content.querySelector(".timeline-wrap").scrollLeft, 480, "点柱子后时间线横向滚动位置保留（选中的柱子还在视野里）");
  assert.equal(v.scroller.scrollTop, 260, "点柱子后页面纵向滚动位置保留");
  content.querySelector(".timeline-wrap").scrollLeft = 300;
  await v.fireResource();
  await v.flush();
  assert.equal(content.querySelector(".timeline-wrap").scrollLeft, 300, "快照刷新（流式期间会反复发生）不重置横向滚动");
  assert.equal(v.scroller.scrollTop, 260, "快照刷新不重置页面滚动");
  v.tabs[2].handlers.click();
  assert.equal(v.scroller.scrollTop, 0, "切换分段回到顶部");
  // 换了会话（焦点切到别的会话）：内容整体换成另一份，纵向滚动不能停在原来的像素位置
  v.tabs[1].handlers.click();
  v.scroller.scrollTop = 150;
  content.querySelector(".timeline-wrap").scrollLeft = 200;
  await v.fireResource();
  await v.flush();
  assert.equal(v.scroller.scrollTop, 150, "同一会话的刷新保留");
  sid = "sess_2";
  await v.fireResource();
  await v.flush();
  assert.equal(v.scroller.scrollTop, 0, "换会话后回到顶部");
  assert.equal(content.querySelector(".timeline-wrap").scrollLeft, 0, "换会话后时间线也回到起点（是另一份步骤）");
});

test("context browser: an older page that lands after a session switch is dropped", async () => {
  let current = "sess_1";
  let release = null;
  const first = (sid) => ({ ok: true, sessionId: sid, order: "desc", turnId: "", totalMessages: 3, hasMore: true, offset: 0, limit: 80,
    cursor: { s: 9, t: T0 + 9000, id: sid + "-m1" },
    messages: [msg(sid + "-m2", 2, "user", {}, [{ type: "text", text: sid + " newest" }])], fileActivity: [], commands: [], events: [], capturedRequests: [] });
  const tools = {
    context_snapshot: () => ({ status: "ready", sessionId: current, isDraft: false, locale: "zh-CN", composition: null, contextPaths: null,
      capture: { enabled: false }, stats: stats() }),
    // 带游标的请求只有 sess_1 那一次「加载更早」：捏在手里，等用例放行
    context_browser: (input) => (input.before
      ? new Promise((resolve) => { release = () => resolve({ ...PAGE1, sessionId: "sess_1" }); })
      : Promise.resolve(first(current))),
    context_capture_set: () => ({ ok: true, enabled: false }),
  };
  const v = loadView("extension-view-context.js", tools);
  await v.flush();
  v.tabs[1].handlers.click();
  await v.flush();
  v.get("bMore").onclick();   // sess_1 的「加载更早」挂在途
  await v.flush();
  assert.equal(typeof release, "function", "带游标的请求已发出、还没回来");
  current = "sess_2";
  await v.fireResource();     // 请求在途时焦点会话切到 sess_2
  await v.flush(); await v.flush();
  assert.ok(v.html().includes("sess_2 newest") && !v.html().includes("sess_1 newest"), "列表已换成 sess_2");
  release();                  // sess_1 的旧页这才迟到
  await v.flush(); await v.flush();
  const html = v.html();
  assert.ok(html.includes("sess_2 newest"), "新会话的列表还在");
  assert.ok(!html.includes("third"), "迟到的旧会话页不能并进新会话的列表");
});

test("insights: the day filter uses local calendar days, survives bad timestamps and names Windows projects by their folder", async (t) => {
  const pad = (n) => (n < 10 ? "0" : "") + n;
  const now = new Date();
  const dayKey = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate());
  // 取今天里一个「本地日 ≠ UTC 日」的时刻（东八区是 00:30、负时区是 23:30）：日筛选改回 toISOString 时
  // 只有这种时刻能揭穿它。全天两者相同（UTC+0 的机器与 CI 容器）时本用例没有区分力，带因跳过而不是假绿
  let edge = null;
  for (let hour = 0; hour < 24 && edge === null; hour++) {
    const cand = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 30);
    if (cand.getUTCDate() !== cand.getDate()) edge = cand.getTime();
  }
  if (edge === null) return t.skip("本地日与 UTC 日全天相同（UTC+0）：这条断言在本机没有区分力");
  const cell = { getAttribute: (n) => (n === "data-hday" ? dayKey : null), onclick: null };
  const snap = insightsSnap();
  // 前一天本地正午：一定不属于 dayKey 那一天（不能拿 edge 减 24 小时凑——夏令时切换日会差一小时）
  const otherDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12).getTime();
  snap.sessions = [
    { id: "sess_1", title: "夜里的会话", directory: "C:\\Users\\me\\项目 alpha", updatedAt: edge, tokens: 5 },
    { id: "sess_2", title: "坏时间戳的会话", directory: "/tmp/proj", updatedAt: "not-a-date", tokens: 5 },
    { id: "sess_3", title: "前一天的会话", directory: "/tmp/proj", updatedAt: otherDay, tokens: 5 },
  ];
  const v = loadView("extension-view-insights.js", { insights_snapshot: () => snap });
  v.hooks["[data-hday]"] = () => [cell];
  await v.flush();
  assert.equal(typeof cell.onclick, "function", "热力图格子已绑定点击");
  cell.onclick();
  const html = v.html();
  assert.ok(html.includes("夜里的会话"), "按本地自然日筛：与热力图格子同一天");
  assert.ok(!html.includes("前一天的会话"), "不属于所选日的会话被筛掉（日筛选不只是放行）");
  assert.ok(!html.includes("bad-ts-title") && !html.includes("坏时间戳的会话"), "时间戳非法的会话不匹配日筛选，也不打断渲染");
  assert.match(html, /<span class="sess-proj">项目 alpha<\/span>/, "Windows 路径按反斜杠取目录名做项目名");
});

/* ---------- 出处标注：两视图页脚 ---------- */
const CREDIT_URL = "https://github.com/bowenliang123/dsh-context";

test("credit footer: both views carry the dsh-context attribution link outside the content area", () => {
  for (const file of ["extension-view-insights.js", "extension-view-context.js"]) {
    const src = fs.readFileSync(path.join(DIR, file), "utf8");
    const foot = src.match(/<div class="credit" id="credit">([\s\S]*?)<\/div>/);
    assert.ok(foot, file + "：缺少出处页脚");
    assert.ok(src.indexOf('<div class="credit"') > src.indexOf('<div id="content"'), file + "：页脚在内容区之后");
    assert.ok(foot[1].includes('<a id="creditLink" href="' + CREDIT_URL + '"'), file + "：链接指向 dsh-context 仓库");
    assert.ok(foot[1].includes('rel="noopener noreferrer"') && foot[1].includes('target="_blank"'), file + "：链接兜底属性齐全");
    assert.ok(foot[1].includes(">dsh-context</a>") && foot[1].includes("(Apache-2.0)"), file + "：写明项目名与许可证");
  }
});

test("credit footer: the label follows the snapshot locale on both views", async () => {
  const zhView = loadView("extension-view-insights.js", { insights_snapshot: insightsSnap });
  await zhView.flush();
  assert.equal(zhView.get("creditLabel").textContent, "界面移植自开源项目");
  const enSnap = { ...insightsSnap(), locale: "en" };
  const enView = loadView("extension-view-insights.js", { insights_snapshot: () => enSnap });
  await enView.flush();
  assert.equal(enView.get("creditLabel").textContent, "Ported from the open-source project");
  assert.equal(enView.get("tTitle").textContent, "Context Insights", "对照：标题随 locale 切换，页脚与之同源");
  const ctx = loadView("extension-view-context.js", contextTools());
  await ctx.flush();
  assert.equal(ctx.get("creditLabel").textContent, "界面移植自开源项目", "上下文组成视图同样标注");
});

/* ---------- 缓存骤降诊断 / 命中率档 / 构成差分（思路借鉴官方 z-devtools） ---------- */
const HIT_STEPS = [
  { step: 1, inputTokens: 10000, cacheReadTokens: 9000, outputTokens: 200, durationMs: 2000, ttftMs: 500, tps: 100, modelId: "m" },
  { step: 2, inputTokens: 10000, cacheReadTokens: 9500, outputTokens: 200, durationMs: 2000, ttftMs: 500, tps: 100, modelId: "m" },
  { step: 3, inputTokens: 0, cacheReadTokens: 0, outputTokens: 10, durationMs: 200, ttftMs: 100, tps: 50, modelId: "m" },
  { step: 4, inputTokens: 10000, cacheReadTokens: 5000, outputTokens: 200, durationMs: 2000, ttftMs: 500, tps: 100, modelId: "m" },
];
const DIAG = [   // 后端按时间升序产出；视图最新在前
  { step: 1, turnId: "turn_0", startedAt: T0, prevRate: 90, rate: 5, idleMs: 0, reasons: [{ kind: "unknown" }] },
  { step: 2, turnId: "turn_1", startedAt: T0 + 20000, prevRate: 95, rate: 10, idleMs: 0, reasons: [{ kind: "noCapture" }] },
  { step: 4, turnId: "turn_2", startedAt: T0 + 400000, prevRate: 95, rate: 50, idleMs: 379000,
    reasons: [{ kind: "compaction" }, { kind: "idle", minutes: 6 }, { kind: "provider", before: "p", after: "q" }, { kind: "definitions", changed: ["tools"] }] },
];

test("context stats tab: cache drop diagnosis is labelled inferred with its rule; a row click opens the hit-rate timeline on that step", async () => {
  const tools = contextTools();
  const base = tools.context_snapshot;
  tools.context_snapshot = () => ({ ...base(), stats: { ...stats(), steps: HIT_STEPS, cacheDiagnosis: DIAG } });
  const v = loadView("extension-view-context.js", tools);
  await v.flush();
  let html = v.html();
  for (const s of ["缓存骤降诊断", ">推断<", "判定：上一步命中率 ≥ 50%、这一步低了 30 个百分点以上且缓存读量确实下降", "95.0% →", ">50.0%<",
                   "压缩之后", "距上一步结束 6 分钟", "换了供应商 p → q", "工具定义变了",
                   "原因不明（未开抓包，工具定义与提示词是否变化判断不了）",   // noCapture：长文案，说明为什么判断不了
                   '<span class="mini-pill">原因不明</span>',                 // unknown：有抓包记录仍查不到，短文案
                   'data-cd-step="4"', 'data-cd-step="2"', 'data-cd-step="1"']) {
    assert.ok(html.includes(s), "诊断卡：" + s);
  }
  assert.deepEqual([...html.matchAll(/<div class="qrow cd-row" data-cd-step="(\d+)"/g)].map((m) => Number(m[1])), [4, 2, 1], "最新在前");
  // 文案按行绑定：noCapture 的长文案只在第 2 步那一行，unknown 的短文案只在第 1 步那一行（两种兜底对调会红）
  const rowOf = (step, nextStep) => html.slice(html.indexOf(`data-cd-step="${step}"`), nextStep ? html.indexOf(`data-cd-step="${nextStep}"`) : html.indexOf("模型明细"));
  assert.ok(rowOf(2, 1).includes("原因不明（未开抓包，工具定义与提示词是否变化判断不了）") && !rowOf(2, 1).includes('<span class="mini-pill">原因不明</span>'), "第 2 步：noCapture 长文案");
  assert.ok(rowOf(1).includes('<span class="mini-pill">原因不明</span>') && !rowOf(1).includes("未开抓包"), "第 1 步：unknown 短文案");
  assert.ok(html.indexOf("缓存骤降诊断") < html.indexOf("模型明细"), "诊断卡紧跟 Token Stats（命中率所在）");
  assert.ok(html.indexOf("Token Stats（实测）") < html.indexOf("缓存骤降诊断"));
  /* 命中率档的两处真实布局几何（假 DOM 里用桩模拟容器度量）：50% 参考线按实测滚动条高度校正
     （92 − 76 = 下边框 1 + 滚动条 15，再加内边距 2、半高 40、减自身 1px 上边框 → 57）；选中的骤降步滚到正中，且只在首次选中时滚 */
  const refEl = { style: {} };
  const wrapEl = { offsetHeight: 92, clientHeight: 76, clientWidth: 708, scrollLeft: 0,
    querySelector: (sel) => (sel === '[data-step="4"]' ? { offsetLeft: 9000, offsetWidth: 13 } : null) };
  v.get("content").querySelector = (sel) => (sel === ".tl-ref" ? refEl : sel === ".timeline-wrap" ? wrapEl : null);
  v.sandbox.getComputedStyle = () => ({ paddingBottom: "2px", borderBottomWidth: "1px" });
  const row = mkEl("cd-row");
  row.getAttribute = (n) => (n === "data-cd-step" ? "4" : null);
  v.hooks["[data-cd-step]"] = () => [row];
  v.tabs[0].handlers.click();
  assert.equal(typeof row.onclick, "function", "诊断行已绑定点击");
  row.onclick();
  await v.flush();
  html = v.html();
  assert.equal(refEl.style.bottom, "57px", "参考线：下边框 1 + 滚动条 15 + 内边距 2 + 半高 40 − 自身上边框 1");
  assert.equal(wrapEl.scrollLeft, 9000 - (708 - 13) / 2, "选中步滚到正中");
  wrapEl.scrollLeft = 100;   // 用户手动滚走
  v.fireResource();          // 同一选中步的流式刷新
  await v.flush();
  assert.equal(wrapEl.scrollLeft, 100, "同一选中步不再拽回");
  // 取消选中（再点一次柱子）后重新点同一条诊断行：照旧滚到正中
  const bar = mkEl("tbar");
  bar.getAttribute = (n) => (n === "data-step" ? "4" : null);
  v.hooks["[data-step]"] = () => [bar];
  v.tabs[1].handlers.click();
  assert.equal(typeof bar.onclick, "function", "柱子已绑定点击");
  bar.onclick();
  await v.flush();
  assert.ok(!/tbar drop sel/.test(v.html()), "再点一次取消选中");
  v.tabs[0].handlers.click();
  row.onclick();
  await v.flush();
  assert.equal(wrapEl.scrollLeft, 9000 - (708 - 13) / 2, "再次选中同一步：重新居中");
  html = v.html();
  assert.ok(html.includes('class="chip on" data-tmode="hit"'), "切到命中率档");
  assert.ok(html.includes('<i class="tl-ref"><span class="donut-k">50%</span></i>'), "50% 参考线（字号沿用 .donut-k，不新写字号字面量）");
  assert.ok(/class="tbar drop sel" style="height:40px" data-step="4"/.test(html), "骤降步标红并选中（50% → 40px）");
  assert.ok(/class="tbar drop" style="height:72px" data-step="1"/.test(html), "骤降步标红（90% → 72px）");
  assert.ok(/class="tbar drop" style="height:76px" data-step="2"/.test(html), "95% → 76px");
  assert.ok(/class="tbar" style="height:4px" data-step="3"/.test(html), "没有输入的步画最矮柱，不标红");
  assert.equal((html.match(/class="tbar drop/g) || []).length, 3, "红柱数＝诊断条数");
  assert.ok(html.includes("命中 50.0%") && html.includes("工具定义变了"), "选中步的详情带命中率与原因");

  const old = loadView("extension-view-context.js", contextTools());
  await old.flush();
  assert.ok(!old.html().includes("缓存骤降诊断"), "旧后端（无 cacheDiagnosis 字段）：整卡不渲染");
});

test("context stats tab: composition diff shows the step delta, per-category deltas, item tags and removed items; no diff yet gives a hint", async () => {
  const composition = { model: { modelId: "GLM-5.4" }, providerContextTokens: 1400, estimatedTokens: 999, categories: [
    { id: "messages", tokens: 800, items: [{ name: "u", tokens: 100 }, { name: "tool", tokens: 400 }, { name: "new", tokens: 300 }] },
    { id: "mcp_tool_schemas", tokens: 600, items: [{ name: "srv/x", tokens: 400 }, { name: "srv/y", tokens: 200 }] },
    { id: "reminders", tokens: 100, items: [] },            // 仍在、只是变少：走正常行，不补「→ 0」行
    { id: "agent_transcripts", tokens: 50, items: [] },     // 颜色表里没有的分类：兜底灰色
  ] };
  const diff = { totalBefore: 1100, totalAfter: 1400, total: 300, beforeAt: T0, afterAt: T0 + 1000, model: null,
    categories: [{ id: "messages", before: 600, after: 800, delta: 200 }, { id: "mcp_tool_schemas", before: 300, after: 600, delta: 300 },
                 { id: "skills", before: 100, after: 0, delta: -100 },   // 整类消失：当前构成里没有这一行
                 { id: "reminders", before: 300, after: 100, delta: -200 }],
    items: {
      messages: { added: [{ name: "new", tokens: 300 }], removed: [{ name: "gone", tokens: 20 }], changed: [{ name: "tool", before: 500, after: 400 }] },
      mcp_tool_schemas: { added: [{ name: "srv/y", tokens: 200 }], removed: [], changed: [] },
      skills: { added: [], removed: [{ name: "zcode-github-release", tokens: 100 }], changed: [] },
    },
    definitions: ["mcp_tool_schemas", "skills"] };
  const tools = contextTools();
  const base = tools.context_snapshot;
  tools.context_snapshot = () => ({ ...base(), composition, contextDiff: diff });
  const v = loadView("extension-view-context.js", tools);
  await v.flush();
  const html = v.html();
  for (const s of ["较上一步", "<b>+300</b> tok", "提示词前缀变了：MCP 工具定义、技能注入（缓存可能失效）",
                   '<span class="cd-delta warn">+300</span>', '<span class="cd-delta">+200</span>',
                   '<span class="mini-pill cd-tag warn">新</span>', '<span class="mini-pill cd-tag">变 -100</span>', "已移除 −20", "sub-item cd-rem"]) {
    assert.ok(html.includes(s), "差分：" + s);
  }
  // 整类消失的类目补在末尾、默认展开：能看到它的减少量与被移除的条目
  const gone = html.slice(html.indexOf('<details data-cat="skills" open>'));
  assert.ok(gone.length > 0 && gone.indexOf("技能注入") < 200 && gone.includes("100 → 0") && gone.includes('<span class="cd-delta warn">-100</span>') && gone.includes("已移除 −100"), "消失的类目有行、有减量、有被移除条目");
  assert.ok(html.indexOf('<details data-cat="skills" open>') > html.indexOf('<details data-cat="mcp_tool_schemas"'), "排在现存类目之后");
  assert.equal((html.match(/data-cat="reminders"/g) || []).length, 1, "仍在、只是变少的类目只有正常行，不重复补「→ 0」行");
  assert.ok(!/data-cat="reminders"[\s\S]{0,400}→ 0/.test(html), "reminders 行不写「→ 0」");
  assert.ok(/data-cat="agent_transcripts"[\s\S]{0,160}background:#64748b/.test(html), "颜色表里没有的分类用兜底灰色");
  // 用户折叠消失类目后，刷新不再强行展开（与现存类目同一套 openCats）
  const det = mkEl("det");
  det.open = false;
  det.getAttribute = (n) => (n === "data-cat" ? "skills" : null);
  v.hooks["details[data-cat]"] = () => [det];
  v.fireResource();
  await v.flush();
  assert.equal(typeof det.handlers.toggle, "function", "折叠监听已绑定");
  det.handlers.toggle();
  v.fireResource();
  await v.flush();
  assert.ok(v.html().includes('<details data-cat="skills">') && !v.html().includes('<details data-cat="skills" open>'), "折叠后保持折叠");
  // 新样式复用既有类（.cap-note / .donut-k / .mini-pill），视图里不新增裸字号字面量（UI 一致性棘轮）
  const src = fs.readFileSync(path.join(DIR, "extension-view-context.js"), "utf8");
  for (const rule of [".cd-sum {", ".cd-tag {", ".tl-ref > span {"]) assert.ok(!/font-size:\s*[\d.]+px/.test(src.slice(src.indexOf(rule), src.indexOf("}", src.indexOf(rule)))), rule + " 不写字号");
  // 还没有第二份：只给一句提示，不伪造 0
  const toolsNone = contextTools();
  const baseNone = toolsNone.context_snapshot;
  toolsNone.context_snapshot = () => ({ ...baseNone(), composition, contextDiff: null });
  const none = loadView("extension-view-context.js", toolsNone);
  await none.flush();
  assert.ok(none.html().includes("下一步后这里显示与上一步相比的变化"));
  assert.ok(!none.html().includes("较上一步"));
  // 英文界面
  const toolsEn = contextTools();
  const baseEn = toolsEn.context_snapshot;
  toolsEn.context_snapshot = () => ({ ...baseEn(), locale: "en", composition, contextDiff: diff });
  const en = loadView("extension-view-context.js", toolsEn);
  await en.flush();
  assert.ok(en.html().includes("vs previous step") && en.html().includes("prompt prefix changed: MCP tools"));
});
