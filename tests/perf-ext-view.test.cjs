"use strict";
// 性能中心追踪路由页（extension-view-perf.js）与其数据工具 performance_trace 的回归：
// vm + 假 DOM 驱动页面里的真实脚本（与 extension-views 同手法），锁 P3 冻结 §5 的
// waterfall 真实时间尺度、10k 虚拟化节点帽、游标过期显式重查、迟到载荷丢弃、
// 选区/筛选的本地 KPI 镜像（P3 冻结 §3 手算案例）、esc 唯一防线；工具侧锁入参白名单钳位。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { EventEmitter } = require("node:events");

const requirePlugin = createRequire(__filename);
const PLUGIN = path.resolve(__dirname, "..", "plugins", "zcode-token-usage-statusbar");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-perf-ext-"));
process.env.ZUSAGE_PLUGIN_RUNTIME = path.join(TMP, "runtime");
process.env.HOME = path.join(TMP, "home");
fs.mkdirSync(process.env.HOME, { recursive: true });
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

/* 工具测试要先替身 execFile 再 require 扩展入口（与 extension-zero-patch 同纪律） */
const childProcess = require("node:child_process");
const spawns = [];
const realExecFile = childProcess.execFile;
childProcess.execFile = (file, args, opts, cb) => {
  spawns.push({ file, args, opts });
  const reply = { zcode: { code: "ENOENT" }, python3: { code: "ENOENT" }, python: { code: 9009 } }[path.basename(file)];
  const stdout = reply ? "" : JSON.stringify({ ok: true, echoed: args.slice(-1)[0] });
  setImmediate(() => cb(reply ? reply : null, stdout));
};
const extension = requirePlugin(path.join(PLUGIN, "extension-main.cjs"));
childProcess.execFile = realExecFile;

/* ---------- 工具侧：入参白名单钳位 ---------- */

function makeCtx() {
  const state = { views: {}, opened: [] };
  const disposable = () => ({ dispose() {} });
  return {
    state,
    ctx: {
      extension: { id: "zcode-token-usage-statusbar", version: "perf-test", path: PLUGIN, dataPath: fs.mkdtempSync(path.join(TMP, "data-")) },
      log: { info() {}, warn() {}, error() {} },
      slots: { update() {} },
      views: { register(id, def) { state.views[id] = def; return disposable(); }, async open(id) { state.opened.push(id); } },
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

test("performance_trace: clamps the page size to 200, passes the opaque cursor and forwards one JSON arg to perf trace", async () => {
  const { ctx, state } = makeCtx();
  const handle = await extension.activate(ctx);
  try {
    const run = state.views.performance.tools.performance_trace.run;
    spawns.length = 0;
    const out = await run({ limit: 5000, cursor: " CURSOR-1 ", sessionId: "sess_ok", turnId: "turn_9" }, { view: { id: "v1" } });
    assert.equal(out.ok, true, "替身回 ok 信封");
    assert.equal(out.locale, "zh-CN", "返回值带 locale（P0 审计坑 11）");
    assert.equal(spawns.length, 1);
    assert.deepEqual(spawns[0].args.slice(-3), ["perf", "trace",
      JSON.stringify({ scope: { kind: "turn", session_id: "sess_ok", turn_id: "turn_9" }, limit: 200, cursor: "CURSOR-1" })],
      "limit 钳成 200 小页、游标去空白透传、scope 按 turn 收窄");
  } finally {
    handle.dispose();
  }
});

test("performance_trace: follows the focused session without sessionId and rejects malformed ids without spawning", async () => {
  const { ctx, state } = makeCtx();
  const handle = await extension.activate(ctx);
  try {
    const run = state.views.performance.tools.performance_trace.run;
    spawns.length = 0;
    const out = await run({}, { view: { id: "v1" } });
    assert.equal(out.ok, true);
    assert.deepEqual(JSON.parse(spawns[0].args.slice(-1)[0]).scope, { kind: "session", session_id: "sess_focus_1" }, "不带 sessionId 时跟随焦点会话");
    assert.deepEqual(JSON.parse(spawns[0].args.slice(-1)[0]).limit, 200);
    const bad = await run({ sessionId: "not-a-sess-id" }, { view: { id: "v1" } });
    assert.deepEqual(bad, { ok: false, error: "invalid sessionId" }, "形状不对的 sessionId 是入参错误，不静默回退");
    const badTurn = await run({ sessionId: "sess_ok", turnId: "x".repeat(161) }, { view: { id: "v1" } });
    assert.deepEqual(badTurn, { ok: false, error: "invalid turnId" });
    assert.equal(spawns.length, 1, "入参错误不产生子进程");
  } finally {
    handle.dispose();
  }
});

test("perfTraceOptions: pure clamping without a host", () => {
  assert.deepEqual(extension.perfTraceOptions({ limit: 0 }).opts.limit, 1, "下界 1");
  assert.deepEqual(extension.perfTraceOptions({ limit: 1e9 }).opts.limit, 200, "上界 200（15s 超时下只取小页）");
  assert.deepEqual(extension.perfTraceOptions({ limit: "abc" }).opts.limit, 200, "非数字不透传");
  assert.equal(extension.perfTraceOptions({ cursor: "  c  " }).opts.cursor, "c");
  assert.equal("cursor" in extension.perfTraceOptions({ cursor: "x".repeat(1025) }).opts, false, "超长游标丢弃");
  assert.equal(extension.perfTraceOptions({ sessionId: "evil" }).ok, false);
  assert.equal(extension.perfTraceOptions({}).opts.turnId, undefined, "缺省不带 turn");
  assert.deepEqual(extension.perfTraceOptions({ turnId: "turn_1" }).opts.turnId, "turn_1");
});

/* ---------- 页面侧：vm + 假 DOM ---------- */

const R0 = 1700000000000;   // 合成 root 起点

function span(id, cat, st, en, extra) {
  return Object.assign({ id, parent_id: null, kind: cat === "turn" ? "turn" : "request", category: cat, leaf: cat !== "turn" && cat !== "agent",
    session_id: "sess_1", turn_id: "turn_1", status: "completed", start: R0 + st, end: en === null ? null : R0 + en,
    clipped: false, tool_class: null }, extra || {});
}

function envelope(spans, opts) {
  opts = opts || {};
  const env = {
    ok: true, locale: opts.locale || "zh-CN", op: "trace",
    coverage: { eligible: spans.length, total: spans.length, excluded_by_reason: {}, partial: false, truncated: !!opts.nextCursor },
    data: { scope: { kind: "session", session_id: "sess_1" }, window: { since_ms: null, until_ms: R0 + 15000 },
            revision: "r1", root: { session_id: "sess_1", turn_id: null, started_at: R0, completed_at: R0 + (opts.wall || 15000) },
            spans },
    next_cursor: opts.nextCursor || null, as_of_ms: R0 + 15000,
  };
  if (opts.kpi) env.data.kpi = opts.kpi;
  return env;
}

/* 假 DOM：静态壳的元素常驻；动态区域的 querySelectorAll 从当前 innerHTML 现解析（与真实
 * DOM 的 innerHTML 重建语义一致——每次重建后旧节点失效，测试须重新抓取）。 */
function mkChip(attr, val) {
  const set = new Set();
  return { attrs: { [attr]: val }, onclick: null, _set: set, style: {},
    classList: {
      add(c) { set.add(c); }, remove(c) { set.delete(c); },
      toggle(c, on) { if (on === undefined) on = !set.has(c); if (on) set.add(c); else set.delete(c); },
      contains(c) { return set.has(c); },
    },
    getAttribute(n) { return this.attrs[n] !== undefined ? this.attrs[n] : null; } };
}
function parseTagNodes(html, want) {
  // want: {cls:"prow"} 或 {attr:"act"}（选择器 [data-act] 里的裸名；属性表按完整键 "data-act" 存）
  const out = [];
  const re = /<([a-z]+)\s([^>]*)>/g;
  let m;
  const dataKey = want.attr !== undefined ? "data-" + want.attr : undefined;
  while ((m = re.exec(html))) {
    const attrs = {};
    const are = /([a-zA-Z-]+)="([^"]*)"/g;
    let am;
    while ((am = are.exec(m[2]))) attrs[am[1]] = am[2];
    if (want.cls !== undefined && (attrs.class || "").split(" ").indexOf(want.cls) < 0) continue;
    if (dataKey !== undefined && attrs[dataKey] === undefined) continue;
    out.push({ attrs, onclick: null, getAttribute(n) { return attrs[n] !== undefined ? attrs[n] : null; } });
  }
  return out;
}

function loadPerfView(tools) {
  const script = fs.readFileSync(path.join(PLUGIN, "extension-view-perf.js"), "utf8").match(/<script>([\s\S]*?)<\/script>/)[1];
  const els = {};
  const mk = (id) => ({
    id, textContent: "", onclick: null, onscroll: null, oninput: null, disabled: false, style: {},
    scrollTop: 0, clientHeight: 440,
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); }, remove(c) { this._set.delete(c); },
      toggle(c, on) { if (on === undefined) on = !this._set.has(c); if (on) this._set.add(c); else this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    },
    html: "",
    get innerHTML() { return this.html; },
    set innerHTML(v) { this.html = v; this._cache = {}; },
    querySelectorAll(sel) {
      // 同一版 innerHTML 内缓存解析出的节点：页面绑定与测试抓取拿到同一批对象（等价真实 DOM 的节点存续期）
      if (!this._cache) this._cache = {};
      if (!this._cache[sel]) {
        if (sel === ".prow") this._cache[sel] = parseTagNodes(this.html, { cls: "prow" });
        else {
          const m = sel.match(/^\[data-([a-z-]+)\]$/);
          this._cache[sel] = m ? parseTagNodes(this.html, { attr: m[1] }) : [];
        }
      }
      return this._cache[sel];
    },
    getAttribute() { return null; },
  });
  const get = (id) => { if (!els[id]) els[id] = mk(id); return els[id]; };
  const chips = {
    "[data-zoom]": ["in", "out", "reset"].map((z) => mkChip("data-zoom", z)),
    "[data-pan]": ["l", "r"].map((p) => mkChip("data-pan", p)),
    "[data-pcat]": ["generation", "waiting", "tool", "turn", "agent"].map((c) => mkChip("data-pcat", c)),
    "[data-act]": ["anomaly", "expandAll", "collapseAll", "replay", "selView", "selClear"].map((a) => mkChip("data-act", a)),
  };
  const document = {
    getElementById: get,
    querySelectorAll: (sel) => (chips[sel] ? chips[sel] : []),
    documentElement: { dataset: {} },
  };
  const calls = [];
  const window = {
    zcode: {
      ready: () => Promise.resolve(), hostContext: { theme: "dark" },
      subscribe() {}, onResourceUpdated(fn) { noted.resUpdated = fn; }, subscribeResource() {},
      callTool: async (name, input) => { calls.push({ name, input: JSON.parse(JSON.stringify(input)) }); return tools[name](input); },
    },
  };
  const noted = { resUpdated: null };
  const sandbox = { window, document, setTimeout, clearTimeout, console };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: "extension-view-perf.js" });
  const flush = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); };
  return {
    calls, chips, get, flush, noted,
    spacerHtml: () => get("treeSpacer").html,
    kpiHtml: () => get("kpiBox").html,
    detailHtml: () => get("detailBox").html,
    replayHtml: () => get("replayBox").html,
    rows: () => get("treeSpacer").querySelectorAll(".prow"),
    scroll: () => { get("treeScroll").onscroll(); },
    badge: () => get("tBadge").textContent,
    toast: () => get("toast").textContent,
  };
}

const PAGE0 = () => envelope([
  span("turn:1", "turn", 0, 15000),
  span("req:g1", "generation", 0, 8000, { parent_id: "turn:1", request: { model_id: "GLM-5.4", tps: 100, output_tokens: 800 } }),
  span("req:w1", "waiting", 0, 1000, { parent_id: "turn:1" }),
  span("tl:1", "tool", 5000, 12000, { parent_id: "turn:1", kind: "tool", tool_class: "terminal" }),
], {});
/* 选区/筛选镜像的手算夹具：只有生成[0,8s)与工具[5s,12s)两个叶子（P3 冻结 §3 案例②的形状） */
const MIX2 = () => envelope([
  span("turn:1", "turn", 0, 15000),
  span("req:g1", "generation", 0, 8000, { parent_id: "turn:1" }),
  span("tl:1", "tool", 5000, 12000, { parent_id: "turn:1", kind: "tool" }),
], {});
const PAGE1 = () => envelope([
  span("turn:0", "turn", -100, -10),
  span("req:g0", "generation", -100, -50, { parent_id: "turn:0" }),
], { nextCursor: "CUR-1" });

const perfTools = (impl) => ({ performance_trace: impl });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/* 有界等待（与 extension-phase1 的 waitFor 同手法）：条件成立即返回，5 秒封顶——
 * 固定 sleep 后直接断言在全量并跑时是竞窗（CV-78），条件轮询不依赖时序 */
const waitFor = async (predicate, label) => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(10);
  }
  assert.ok(predicate(), "5 秒内没有等到：" + label);
};

/* ---------- 页面用例 ---------- */

test("perf view: waterfall uses the real time scale (x=(ts-root_start)/window), not event indexes", async () => {
  const v = loadPerfView(perfTools(() => PAGE0()));
  await v.flush();
  v.chips["[data-act]"].find((c) => c.attrs["data-act"] === "expandAll").onclick();
  const html = v.spacerHtml();
  // 视窗=墙钟 15000ms：生成 [0,8000) → left 0%、宽 53.33%；工具 [5000,12000) → left 33.33%、宽 46.67%
  assert.ok(html.includes('style="left:0.00%;width:53.33%"'), "生成条按真实时间比例落位: " + (html.match(/class="pw-bar c-generation"[^>]*/)[0] || ""));
  assert.ok(html.includes('style="left:33.33%;width:46.67%"'), "工具条按真实时间比例落位");
  assert.ok(html.indexOf('data-idx="0"') < html.indexOf('data-idx="1"'), "容器先于子行（树序）");
  // 轮容器 [0,15000) 覆盖全窗
  assert.ok(html.includes('class="pw-bar c-turn" style="left:0.00%;width:100.00%"'), "轮容器覆盖整窗");
});

test("perf view: zoom doubles the scale around the center and reset restores the full wall", async () => {
  const v = loadPerfView(perfTools(() => PAGE0()));
  await v.flush();
  assert.equal(v.get("axisLbl").textContent, "15.0s", "初始视窗=整轮墙钟");
  v.chips["[data-zoom]"].find((c) => c.attrs["data-zoom"] === "in").onclick();
  assert.equal(v.get("axisLbl").textContent, "7.50s", "放大一次窗口减半");
  v.chips["[data-zoom]"].find((c) => c.attrs["data-zoom"] === "out").onclick();
  assert.equal(v.get("axisLbl").textContent, "15.0s", "缩小一次回到整窗");
  v.chips["[data-zoom]"].find((c) => c.attrs["data-zoom"] === "in").onclick();
  v.chips["[data-zoom]"].find((c) => c.attrs["data-zoom"] === "reset").onclick();
  assert.equal(v.get("axisLbl").textContent, "15.0s", "1:1 复位");
});

test("perf view: 10k spans keep the rendered row nodes bounded at 300 across scrolls and huge viewports", async () => {
  const spans = [span("turn:big", "turn", 0, 300000)];
  for (let i = 0; i < 10000; i++) {
    spans.push(span("req:g" + i, "generation", i * 30, i * 30 + 25, { parent_id: "turn:big" }));
  }
  const v = loadPerfView(perfTools(() => envelope(spans, { wall: 300000 })));
  await v.flush();
  v.chips["[data-act]"].find((c) => c.attrs["data-act"] === "expandAll").onclick();
  const count = () => v.spacerHtml().split('class="prow').length - 1;
  assert.ok(count() <= 300, "视口顶部节点数 ≤300，实际 " + count());
  assert.ok(count() >= 20, "视口不是空的");
  const sc = v.get("treeScroll");
  sc.scrollTop = 5000 * 22;
  v.scroll();
  assert.ok(v.spacerHtml().includes('data-idx="5000"'), "滚动后渲染的是视口附近的行");
  assert.ok(count() <= 300, "滚动后节点数仍有界");
  sc.clientHeight = 200000;   // 视口异常大也不能把 1 万行全部画出来
  v.scroll();
  assert.ok(count() <= 300, "节点帽在超大视口下仍生效，实际 " + count());
  assert.ok(v.get("treeSpacer").style.height === (10001 * 22) + "px", "占位层撑出真实滚动高度");
});

test("perf view: an expired cursor on page 2 explicitly re-queries the first page and says so", async () => {
  let mode = 0;   // 0=首页1, 1=翻页失败, 2=重查首页
  const v = loadPerfView(perfTools((input) => {
    if (input.cursor) {
      mode = 1;
      return { ok: false, error: { code: "INVALID_REQUEST", message: "cursor expired: the windowed rows changed", reason: "cursor_expired" } };
    }
    mode = mode === 1 ? 2 : mode;
    return envelope([span("turn:1", "turn", 0, 15000), span("req:g1", "generation", 0, 8000, { parent_id: "turn:1" })], { nextCursor: "CUR-1" });
  }));
  await v.flush();
  assert.equal(v.calls.length, 1, "前置：首页已加载");
  v.get("bMore").onclick();
  await v.flush();
  const kinds = v.calls.map((c) => (c.input.cursor ? "cursor" : "first"));
  assert.deepEqual(kinds, ["first", "cursor", "first"], "翻页失败后显式重查首页");
  assert.ok(v.toast().includes("重新加载第一页"), "给出过期重查提示");
  assert.ok(v.spacerHtml().includes("turn:1"), "重查后的首页数据照常显示");
});

test("perf view: a first page that lands after a target switch is dropped (late payload)", async () => {
  let release1 = null, release2 = null;
  let n = 0;
  const v = loadPerfView(perfTools(() => {
    n += 1;
    if (n === 1) return new Promise((resolve) => { release1 = () => resolve(envelope([span("turn:old", "turn", 0, 100)], { locale: "zh-CN" })); });
    return new Promise((resolve) => { release2 = () => resolve(envelope([span("turn:new", "turn", 0, 100)], { locale: "zh-CN" })); });
  }));
  await v.flush();
  assert.equal(typeof release1, "function", "第一次请求在途");
  v.noted.resUpdated("ui://zcode-token-usage-statusbar/perf/state");   // 跟随中收到资源更新 → 第二次请求
  await v.flush();
  assert.equal(typeof release2, "function", "第二次请求也在途");
  release2();
  await v.flush();
  release1();   // 第一次的旧载荷这才迟到
  await v.flush();
  assert.ok(v.spacerHtml().includes("turn:new"), "新载荷在显示");
  assert.ok(!v.spacerHtml().includes("turn:old"), "迟到的旧载荷被丢弃（reqSeq 单调序号）");
});

test("perf view: selection stats recompute the six buckets with the frozen sweep mirror (mixed case 5+4+3+3)", async () => {
  const v = loadPerfView(perfTools(() => MIX2()));
  await v.flush();
  v.chips["[data-act]"].find((c) => c.attrs["data-act"] === "selView").onclick();
  const html = v.kpiHtml();
  // P3 冻结 §3 案例②：生成[0,8s) ∪ 工具[5s,12s)，墙钟 15s → 生成独占 5s / 工具独占 4s / 重叠 3s / 未知（空档）3s
  assert.ok(html.includes("选区范围（本地重算）"), "选区卡标题标注本地重算");
  assert.ok(html.includes("生成 5.00s"), "生成独占 5s");
  assert.ok(html.includes("工具 4.00s"), "工具独占 4s");
  assert.ok(html.includes("重叠 3.00s"), "重叠 3s");
  assert.ok(html.includes("未知 3.00s"), "窗口内空档入未知桶，六桶和=墙钟");
  assert.ok(html.includes("15.0s"), "墙钟 15s");
  assert.ok(v.chips["[data-act]"].find((c) => c.attrs["data-act"] === "selClear").onclick !== null, "清除选区按钮已绑定");
  v.chips["[data-act]"].find((c) => c.attrs["data-act"] === "selClear").onclick();
  assert.ok(!v.kpiHtml().includes("选区范围"), "清除后选区卡消失");
});

test("perf view: the filter is labelled as a local recompute and never touches the whole-turn KPI", async () => {
  let served = 0;
  const kpiEnv = envelope(MIX2().data.spans,
    { kpi: { wall_ms: 15000, working_ms: 15000, active_ms: 12000, peak: 2, coverage: "complete",
             buckets: { gen_ms: 5000, wait_ms: 0, tool_ms: 4000, other_ms: 0, overlap_ms: 3000, unknown_ms: 3000 } } });
  const v = loadPerfView(perfTools(() => { served += 1; return kpiEnv; }));
  await v.flush();
  const before = v.kpiHtml();
  assert.ok(before.includes("整轮 KPI") && before.includes("生成 5.00s"), "前置：服务器整轮 KPI 卡在显示");
  // 只看生成类（工具被筛掉）：筛选卡=生成独占 8s + 空档 7s，整轮 KPI 卡原样不动
  v.chips["[data-pcat]"].find((c) => c.attrs["data-pcat"] === "tool").onclick();
  const after = v.kpiHtml();
  assert.ok(after.includes("筛选范围（本地重算）"), "筛选卡标题标注本地重算");
  assert.ok(after.includes("生成 8.00s"), "筛选范围内的生成独占（工具滤掉后生成不再与其重叠）");
  assert.ok(after.includes("未知 7.00s"), "被筛掉的时间如实成为空档");
  assert.ok(after.includes("整轮 KPI") && after.includes("工具 4.00s"), "整轮 KPI 不被筛选重算");
  assert.ok(after.includes("筛选只改显示与本地统计"), "筛选范围标注文案在卡上");
  assert.equal(served, 1, "本地筛选不发新查询");
});

test("perf view: replay walks recorded events along the timeline without re-execution", async () => {
  const v = loadPerfView(perfTools(() => PAGE0()));
  await v.flush();
  v.chips["[data-act]"].find((c) => c.attrs["data-act"] === "replay").onclick();
  let html = v.replayHtml();
  assert.ok(html.includes("不重新执行"), "回放语义标注：只重演事件");
  assert.ok(html.includes("3 活跃跨度"), "T=0 时 轮+生成+等待 活跃");
  assert.ok(html.includes('data-act="replayNext"'), "前进按钮在");
  const box = v.get("replayBox");
  const next = box.querySelectorAll("[data-act]").find((b) => b.attrs["data-act"] === "replayNext");
  next.onclick();
  html = box.html;
  assert.ok(html.includes("2 活跃跨度"), "T=1s 时等待已结束，剩轮容器+生成活跃");
  assert.ok(/1\.000/.test(html), "回放时刻随事件边界前进（R0+1s 的秒.毫秒尾部与时区无关）");
});

test("perf view: expand/collapse and the detail panel; anomaly focus filters the tree", async () => {
  const v = loadPerfView(perfTools(() => PAGE0()));
  await v.flush();
  assert.ok(!v.spacerHtml().includes("生成"), "默认折叠：子行不渲染");
  const expand = v.chips["[data-act]"].find((c) => c.attrs["data-act"] === "expandAll");
  expand.onclick();
  assert.ok(v.spacerHtml().includes("生成") && v.spacerHtml().includes("等待"), "全部展开后子行出现");
  // 点行开详情
  let rows = v.rows();
  const genRow = rows.find((r) => r.attrs["data-id"] === "req:g1");
  genRow.onclick({ target: null });
  let detail = v.detailHtml();
  assert.ok(detail.includes("详情") && detail.includes("GLM-5.4") && detail.includes("8.00s"), "详情面板含类别/模型/时长");
  assert.ok(detail.includes("100 tok/s"), "速度字段");
  // 点折叠钮：生成子树收起
  rows = v.rows();
  const turnRow = rows.find((r) => r.attrs["data-id"] === "turn:1");
  turnRow.onclick({ target: { getAttribute: (n) => (n === "data-tgl" ? "1" : null) } });
  assert.ok(!v.spacerHtml().includes("生成"), "折叠后子行消失");
  assert.ok(v.detailHtml().includes("详情"), "折叠不清详情（详情仍显示选中跨度）");
  // 仅异常：全部 completed 且有 end → 树清空
  v.chips["[data-act]"].find((c) => c.attrs["data-act"] === "anomaly").onclick();
  assert.ok(!v.spacerHtml().includes('class="prow'), "无异常时聚焦异常为空");
});

test("perf view: anomaly focus keeps error spans and their containers", async () => {
  const env = envelope([
    span("turn:1", "turn", 0, 15000),
    span("req:ok", "generation", 0, 8000, { parent_id: "turn:1" }),
    span("req:bad", "generation", 9000, 12000, { parent_id: "turn:1", status: "error" }),
  ], {});
  const v = loadPerfView(perfTools(() => env));
  await v.flush();
  v.chips["[data-act]"].find((c) => c.attrs["data-act"] === "anomaly").onclick();
  const html = v.spacerHtml();
  assert.ok(html.includes('data-id="req:bad"'), "异常跨度保留");
  assert.ok(!html.includes('data-id="req:ok"'), "正常跨度被聚焦掉");
  assert.ok(html.includes('data-id="turn:1"'), "异常跨度的容器保留（导航结构不塌）");
});

test("perf view: every interpolation is escaped (esc is the only XSS line)", async () => {
  const evil = envelope([
    span("turn:1", "turn", 0, 15000),
    span('req:g"><img src=x onerror=alert(1)>', "generation", 0, 8000, { parent_id: "turn:1", request: { model_id: '<script>alert("m")</script>' } }),
  ], {});
  const v = loadPerfView(perfTools(() => evil));
  await v.flush();
  v.chips["[data-act]"].find((c) => c.attrs["data-act"] === "expandAll").onclick();
  const html = v.spacerHtml() + v.detailHtml();
  assert.ok(!html.includes("<img src=x"), "span id 注入被转义");
  assert.ok(!html.includes("<script>alert"), "模型名注入被转义");
  assert.ok(html.includes("&lt;script&gt;"), "转义后可见");
  const rows = v.rows();
  const bad = rows.find((r) => (r.attrs["data-id"] || "").indexOf("img") >= 0);
  bad.onclick({ target: null });
  assert.ok(!v.detailHtml().includes("<img src=x"), "详情面板同样转义");
});

test("perf view: drill into a child session switches the target and back restores follow", async () => {
  const seen = [];
  const v = loadPerfView(perfTools((input) => {
    seen.push(JSON.parse(JSON.stringify(input)));
    if (input.sessionId === "sess_kid") return envelope([span("turn:kid", "turn", 0, 5000)], {});
    return envelope([
      span("turn:1", "turn", 0, 15000),
      span("ag:c1", "agent", 0, 9000, { kind: "agent", leaf: false, child_session_id: "sess_kid" }),
    ]);
  }));
  await v.flush();
  v.chips["[data-act]"].find((c) => c.attrs["data-act"] === "expandAll").onclick();
  const rows = v.rows();
  const agRow = rows.find((r) => r.attrs["data-id"] === "ag:c1");
  agRow.onclick({ target: null });
  const drill = v.get("detailBox").querySelectorAll("[data-drill]")[0];
  assert.equal(drill.attrs["data-drill"], "sess_kid", "详情面板给子会话下钻按钮");
  drill.onclick();
  await v.flush();
  assert.deepEqual(seen[seen.length - 1], { limit: 200, sessionId: "sess_kid" }, "下钻显式指定子会话");
  assert.ok(v.spacerHtml().includes("turn:kid"), "子会话跨度在显示");
  v.get("bBack").onclick();
  await v.flush();
  assert.deepEqual(seen[seen.length - 1], { limit: 200 }, "返回后回到跟随模式");
  assert.ok(v.spacerHtml().includes("turn:1"), "父会话数据回来了");
});

test("perf view: follow pauses while browsing and a stale badge waits instead of clobbering the view", async () => {
  const v = loadPerfView(perfTools(() => PAGE0()));
  await v.flush();
  assert.ok(v.get("followChip").style.display === "none", "跟随中不显示暂停芯片");
  v.chips["[data-zoom]"].find((c) => c.attrs["data-zoom"] === "in").onclick();   // 浏览动作 → 暂停
  assert.ok(v.get("followChip").style.display !== "none", "浏览后显示已暂停");
  v.noted.resUpdated("ui://zcode-token-usage-statusbar/perf/state");
  await v.flush();
  assert.equal(v.calls.length, 1, "暂停期间资源更新不重查");
  assert.ok(v.get("followChip").textContent.includes("新数据"), "只标新数据");
  v.get("followChip").onclick();
  await v.flush();
  assert.equal(v.calls.length, 2, "恢复跟随立即重查");
  assert.ok(v.get("followChip").style.display === "none", "恢复后芯片隐藏");
});

test("perf view: en locale renders English labels and the initial failure shows a retryable error card", async () => {
  const v = loadPerfView(perfTools(() => envelope([span("turn:1", "turn", 0, 15000)], { locale: "en-US" })));
  await v.flush();
  assert.equal(v.get("tTitle").textContent, "Performance Trace");
  assert.ok(v.kpiHtml().includes("Whole-turn KPI") || v.spacerHtml().includes("Turn turn_1"), "英文标签");
  let fails = 0;
  const v2 = loadPerfView(perfTools(() => {
    fails += 1;
    return fails <= 1 ? { ok: false, error: "python not found" } : envelope([span("turn:1", "turn", 0, 15000)], {});
  }));
  await v2.flush();
  assert.ok(v2.kpiHtml().includes("python not found"), "错误卡显示原始错误");
  const retry = v2.get("kpiBox").querySelectorAll("[data-retry]")[0];
  assert.equal(typeof retry.onclick, "function", "错误卡带重试按钮");
  retry.onclick();
  await v2.flush();
  assert.ok(v2.spacerHtml().includes("turn:1"), "重试成功后数据照常显示");
});

test("perf view: server KPI card renders as-is with coverage; cursor paging appends and loads all", async () => {
  let page = 0;
  const pages = [
    envelope([span("turn:1", "turn", 0, 15000), span("req:a", "generation", 0, 1000, { parent_id: "turn:1" })], { nextCursor: "C1" }),
    envelope([span("req:b", "generation", 2000, 3000, { parent_id: "turn:1" })], {}),
  ];
  const v = loadPerfView(perfTools(() => pages[Math.min(page, 1)] || pages[1]));
  await v.flush();
  v.chips["[data-act]"].find((c) => c.attrs["data-act"] === "expandAll").onclick();
  assert.ok(v.spacerHtml().includes("req:a") && !v.spacerHtml().includes("req:b"), "首页只有第一页的行");
  assert.ok(v.get("bMore").textContent.includes("加载更早"), "有下一页时显示加载更多");
  page = 1;
  v.get("bMore").onclick();
  await v.flush();
  assert.ok(v.spacerHtml().includes("req:a") && v.spacerHtml().includes("req:b"), "翻页追加，不丢首页");
  assert.ok(v.get("bMore").textContent.includes("已加载全部"), "没有下一页时如实说明");
});

/* ---------- 唤起链：两道 viewId 白名单（P0 审计坑 3）---------- */

test("open-request bridge: viewId performance passes the extension whitelist and opens the view", async () => {
  const realWatch = fs.watch;
  const watchers = [];
  fs.watch = (_dir, cb) => {
    const w = new EventEmitter();
    w.cb = cb;   // 与 extension-phase1 同款：测试直接派发回调
    watchers.push(w);
    return w;
  };
  const intervals = [];
  const realSetInterval = global.setInterval, realClearInterval = global.clearInterval;
  global.setInterval = (fn, ms) => { const id = { fn, ms, cleared: false, unref() {} }; intervals.push(id); return id; };
  global.clearInterval = (id) => { if (id && typeof id === "object") id.cleared = true; };
  const { ctx, state } = makeCtx();
  let handle = null;
  try {
    handle = await extension.activate(ctx);
    const reqPath = path.join(process.env.ZUSAGE_PLUGIN_RUNTIME, "ext-open-request.json");
    fs.writeFileSync(reqPath, JSON.stringify({ id: "req-perf-1", viewId: "performance", ts: Date.now() }));
    watchers[0].cb("rename", "ext-open-request.json");
    await waitFor(() => state.opened.includes("performance"), "performance 放行并打开视图");
    fs.writeFileSync(reqPath, JSON.stringify({ id: "req-perf-2", viewId: "bogus", ts: Date.now() }));
    watchers[watchers.length - 1].cb("rename", "ext-open-request.json");
    // 白名单外的 viewId 没有可等的正信号（扩展端静默忽略）：给处理管道一个上限窗口，
    // 窗口内每一拍都断言 bogus 未被打开——比固定 sleep 后断言一次更严，也不赌时序
    const quietDeadline = Date.now() + 500;
    while (Date.now() < quietDeadline) {
      assert.ok(!state.opened.includes("bogus"), "白名单外的 viewId 仍拒绝");
      await sleep(20);
    }
  } finally {
    if (handle) handle.dispose();
    global.setInterval = realSetInterval;
    global.clearInterval = realClearInterval;
    fs.watch = realWatch;
  }
});

test("main bridge: the open-ext-view whitelist in domain-market-settings lets performance through", () => {
  // 静态契约（与 tests/overlay-market-chip.test.cjs 同手法）：漏掉这道白名单 = 面板点击静默无效。
  // 插件副本由 sync 派生、正本在仓库根：两份都要钉（M9b 变异改副本不政正本时，靠这条抓漂移）。
  const src = fs.readFileSync(path.join(PLUGIN, "domain-market-settings.cjs"), "utf8");
  assert.match(src, /req\.viewId === "performance" \? "performance"/, "market-settings 域 open-ext-view 白名单含 performance（插件副本）");
  const rootSrc = fs.readFileSync(path.join(__dirname, "..", "domain-market-settings.cjs"), "utf8");
  assert.match(rootSrc, /req\.viewId === "performance" \? "performance"/, "market-settings 域 open-ext-view 白名单含 performance（仓库根正本）");
});

/* ---------- R1-F2 / R2-F2 / R1-F5 修复批回归 ---------- */

test("perf view: partial loads label local recompute cards with loaded N/eligible; the badge denominator is eligible; missing kpi/peak never render undefined", async () => {
  // 未到尾页：coverage.eligible=5、total=99（扫描行含坏行），已加载 2 跨
  const env = { ok: true, locale: "zh-CN",
    coverage: { eligible: 5, total: 99, excluded_by_reason: {}, partial: false, truncated: true },
    data: { scope: { session_id: "sess_1" }, window: { since_ms: null, until_ms: R0 + 15000 }, revision: "r1",
            root: { session_id: "sess_1", turn_id: null, started_at: R0, completed_at: R0 + 15000 },
            spans: [span("turn:1", "turn", 0, 15000), span("req:g1", "generation", 0, 8000, { parent_id: "turn:1" })] },
    next_cursor: "C1" };
  const v = loadPerfView(perfTools(() => env));
  await v.flush();
  // R2-F2：徽标「N/M」分母与分子同单位（eligible），不用 total——否则全翻完会出现 20200/10200
  assert.ok(v.badge().includes("跨度 2/5"), "徽标分母=eligible: " + v.badge());
  assert.ok(!v.badge().includes("/99"), "徽标分母不得用 total（扫描行数）");
  // R1-F2：未到尾页时本地重算卡必须标注已加载 N/M
  v.chips["[data-act]"].find((c) => c.attrs["data-act"] === "selView").onclick();
  const html = v.kpiHtml();
  assert.ok(html.includes("已加载 2/5"), "未到尾页：本地重算卡标注已加载 N/eligible");
  assert.ok(!html.includes("已加载 2/99"), "标注分母同 eligible，不用 total");
  assert.ok(!html.includes("undefined"), "peak/kpi 字段缺失不出现 undefined");

  // 翻到尾页（next_cursor 没了）：本地重算即全量，标注消失
  const tail = JSON.parse(JSON.stringify(env));
  tail.next_cursor = null;
  tail.data.spans = [span("req:b", "generation", 9000, 12000, { parent_id: "turn:1" })];   // 尾页带来一条新跨度
  let flip = false;
  const v2 = loadPerfView(perfTools(() => { flip = !flip; return flip ? env : tail; }));   // 首页=env、翻页=tail
  await v2.flush();
  v2.chips["[data-act]"].find((c) => c.attrs["data-act"] === "selView").onclick();
  assert.ok(v2.kpiHtml().includes("已加载 2/5"), "前置：第一页时标注在");
  v2.get("bMore").onclick();
  await v2.flush();
  assert.ok(!v2.kpiHtml().includes("已加载"), "尾页后标注消失（本地重算=全量）");
  assert.ok(v2.badge().includes("跨度 3/5"), "尾页徽标分母仍是 eligible");
});

test("perf view: a missing server KPI renders the placeholder card; a KPI without peak renders an em dash", async () => {
  let n = 0;
  const withKpi = envelope([span("turn:1", "turn", 0, 15000)],
    { kpi: { wall_ms: 15000, working_ms: 15000, active_ms: 15000,
             buckets: { gen_ms: 8000, wait_ms: 0, tool_ms: 0, other_ms: 0, overlap_ms: 0, unknown_ms: 7000 } } });   // 无 peak 键
  const v = loadPerfView(perfTools(() => {
    n += 1;
    return n === 1 ? envelope([span("turn:1", "turn", 0, 15000)], {}) : withKpi;   // 第一页无 kpi 键
  }));
  await v.flush();
  // R1-F5（渲染优先）：kpi 缺席时 kpiNone 文案真渲染，不再是不被消费的死文案
  assert.ok(v.kpiHtml().includes("整轮 KPI") && v.kpiHtml().includes("数据源暂未提供整轮 KPI"), "无 kpi 时渲染占位卡");
  assert.ok(!v.kpiHtml().includes("undefined"), "不出现 undefined");
  v.noted.resUpdated("ui://zcode-token-usage-statusbar/perf/state");   // 跟随中收到更新 → 重查
  await v.flush();
  assert.ok(v.kpiHtml().includes("峰值并发"), "kpi 卡在（前置）");
  assert.ok(!v.kpiHtml().includes("undefined"), "peak 缺键显示 — 而不是 undefined");
});
