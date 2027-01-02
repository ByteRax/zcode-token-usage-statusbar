"use strict";
/* A06 · perf_cdp_probe.cjs 契约钉（04「修正测量」第二条／01-REVIEW「P1 探针」）。
 *
 * 钉住的契约：
 * - 独占隔离目标：必须显式 --port 与 --target（id 或 URL 特征）且恰好 1 个匹配；缺失/多目标非零退出；禁止回退 pages[0]。
 * - RPC 超时 ≥ 采样时长＋15s（握手/排空余量）；采样时长上限 50s；超时必须清理（断开、清定时器、不挂进程）。
 * - 默认 --passive：不往页面注入任何 rAF/定时器（仅 marker 校验一次 evaluate）；主动排 rAF 的模式改名 --active-raf（默认关）。
 * - 外部时钟（Node 侧）与页面采样隔离；目标断开必须快速失败，不得悬挂。
 *
 * 负向变异纪律：A06_CDP_MODULE 指向临时变异副本时本文件必须转红。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const MODULE_PATH = process.env.A06_CDP_MODULE ||
  path.join(__dirname, "..", "scripts", "perf_cdp_probe.cjs");
const SRC = fs.readFileSync(MODULE_PATH, "utf8");
const probe = () => {
  delete require.cache[require.resolve(MODULE_PATH)];
  return require(MODULE_PATH);
};

test("parseCliArgs clamps sec to 50s cap, requires explicit port/target, defaults passive", () => {
  const { parseCliArgs } = probe();
  const opts = parseCliArgs(["--port", "9335", "--sec", "120", "--json", "--out", "dist/p.json", "--target", "APP-ASAR-UUID"]);
  assert.equal(opts.port, 9335);
  assert.equal(opts.sec, 50, "采样时长上限 50s（60s 采样配 15s RPC 超时是历史缺陷）");
  assert.equal(opts.json, true);
  assert.equal(opts.out, "dist/p.json");
  assert.equal(opts.target, "APP-ASAR-UUID");
  assert.equal(opts.mode, "passive", "默认被动模式：不往页面注入 rAF");
  const minimal = parseCliArgs([]);
  assert.equal(minimal.port, null, "不显式给 --port 必须解析为空（main 非零退出）");
  assert.equal(minimal.target, null, "不显式给 --target 必须解析为空（禁止回退 pages[0]）");
  assert.equal(minimal.mode, "passive");
  const active = parseCliArgs(["--active-raf"]);
  assert.equal(active.mode, "active-raf", "主动排 rAF 模式必须显式 opt-in");
  assert.equal(parseCliArgs(["--sec", "0"]).sec, 1);
});

test("diffMetrics computes ms durations and JSHeapUsedMB", () => {
  const { diffMetrics } = probe();
  const d = diffMetrics(
    { LayoutCount: 10, LayoutDuration: 0.005, ScriptDuration: 0.01 },
    { LayoutCount: 15, LayoutDuration: 0.025, ScriptDuration: 0.05, JSHeapUsedSize: 10 * 1024 * 1024 }
  );
  assert.equal(d.LayoutCount, 5);
  assert.equal(d.LayoutDuration, 20);
  assert.equal(d.ScriptDuration, 40);
  assert.equal(d.JSHeapUsedMB, 10);
});

test("isTrustedMainFrameContext rejects non-default and cross-frame contexts", () => {
  const { isTrustedMainFrameContext } = probe();
  const frames = new Map([
    [1, { frameId: "main", isDefault: true, contextType: "default" }],
    [2, { frameId: "sub", isDefault: true, contextType: "default" }],
    [3, { frameId: "main", isDefault: false, contextType: "isolated" }],
  ]);
  assert.equal(isTrustedMainFrameContext({ executionContextId: 1 }, frames, "main"), true);
  assert.equal(isTrustedMainFrameContext({ executionContextId: 2 }, frames, "main"), false);
  assert.equal(isTrustedMainFrameContext({ executionContextId: 3 }, frames, "main"), false);
  assert.equal(isTrustedMainFrameContext({ executionContextId: 99 }, frames, "main"), false);
});

test("rpcTimeoutMs: RPC 超时 ≥ 采样时长＋15s（握手/排空余量），全定义域成立", () => {
  const { rpcTimeoutMs, parseCliArgs } = probe();
  assert.equal(rpcTimeoutMs(5), 20000, "5s 采样 → RPC 超时 20s（采样＋15s 余量）");
  assert.equal(rpcTimeoutMs(50), 65000, "50s 采样上限 → RPC 超时 65s");
  for (let s = 1; s <= 50; s++) {
    assert.ok(rpcTimeoutMs(s) >= s * 1000 + 15000, `sec=${s} 的 RPC 超时必须 ≥ 采样＋15s`);
  }
  const capped = parseCliArgs(["--sec", "999"]);
  assert.ok(rpcTimeoutMs(capped.sec) >= capped.sec * 1000 + 15000);
});

test("selectTarget: 独占目标——恰 1 匹配；0/多匹配拒绝；永不回退 pages[0]", () => {
  const { selectTarget } = probe();
  const pages = [
    { id: "dev1", url: "devtools://devtools/bundled", title: "devtools" },
    { id: "TGT-1", url: "file:///opt/ZCode/app.asar/out/renderer/index.html", title: "ZCode" },
  ];
  assert.equal(selectTarget(pages, "TGT-1").id, "TGT-1", "按 id 精确匹配");
  assert.equal(selectTarget(pages, "app.asar/out/renderer").id, "TGT-1", "按 URL 特征匹配");
  assert.throws(() => selectTarget(pages.filter((p) => p.id !== "TGT-1"), "app.asar"),
    /0 个匹配|pages\[0\]/, "0 匹配必须拒绝（历史缺陷：回退 pages[0]）");
  const two = [
    { id: "a", url: "file:///x/app.asar/out/renderer/index.html" },
    { id: "b", url: "file:///y/app.asar/out/renderer/index.html" },
  ];
  assert.throws(() => selectTarget(two, "app.asar"), /2 个匹配|唯一/, "多匹配必须拒绝（无法证明独占）");
  assert.throws(() => selectTarget(pages, ""), /--target/, "空 spec 拒绝");
});

test("runProbe: 缺 --port/--target 用法级拒绝（非零退出路径）", async () => {
  const { runProbe } = probe();
  await assert.rejects(runProbe({}), /--port 与 --target|usage/i);
  await assert.rejects(runProbe({ port: 9229 }), /--target/);
  await assert.rejects(runProbe({ target: "x" }), /--port/);
});

test("runProbe: 0 匹配 / 多匹配目标拒绝（桩 /json/list），不回退首页面", async () => {
  const { runProbe } = probe();
  const oneUnrelated = [{ type: "page", id: "e1", url: "chrome-extension://ext/bg.html", webSocketDebuggerUrl: "ws://x/1" }];
  await assert.rejects(
    runProbe({ port: 9405, sec: 1, target: "app.asar" }, { listTargets: async () => oneUnrelated, delay: async () => { } }),
    /0 个匹配/,
    "有其他页面但无匹配时必须拒绝（回退 pages[0] 的历史缺陷被此用例拦截）");
  const twoMatches = [
    { type: "page", id: "a", url: "file:///x/app.asar/out/renderer/index.html", webSocketDebuggerUrl: "ws://x/1" },
    { type: "page", id: "b", url: "file:///y/app.asar/out/renderer/index.html", webSocketDebuggerUrl: "ws://x/2" },
  ];
  await assert.rejects(
    runProbe({ port: 9405, sec: 1, target: "app.asar" }, { listTargets: async () => twoMatches, delay: async () => { } }),
    /2 个匹配|唯一/);
});

test("runProbe passive: 唯一 evaluate 是 marker 校验；表达式无 rAF/定时器；指标前后两端", async () => {
  const { runProbe, rpcTimeoutMs } = probe();
  const stub = makeStubCdp();
  const report = await runProbe(
    { port: 9405, sec: 1, target: "app.asar", mode: "passive" },
    { listTargets: async () => [stub.target], CdpImpl: stub.CdpImpl, delay: async () => { } });
  const evaluates = stub.sent.filter((s) => s.method === "Runtime.evaluate");
  assert.equal(evaluates.length, 1, "被动模式除 marker 校验外不得有任何页面注入");
  for (const ev of evaluates) {
    const expr = String(ev.params.expression || "");
    assert.ok(!expr.includes("requestAnimationFrame"), "被动模式表达式不得含 requestAnimationFrame");
    assert.ok(!/setTimeout|setInterval/.test(expr), "被动模式表达式不得注入定时器");
  }
  const metricCalls = stub.sent.filter((s) => s.method === "Performance.getMetrics").length;
  assert.ok(metricCalls >= 2, "Performance.getMetrics 前后两端各一次");
  assert.equal(report.mode, "passive");
  assert.equal(report.target.url.includes("app.asar"), true);
  assert.equal(stub.instances[0].opts.timeoutMs, rpcTimeoutMs(1), "RPC 超时必须 ≥ 采样＋15s 并传入连接");
});

test("runProbe --active-raf: 显式 opt-in 时才排 rAF（同一驱动口径）", async () => {
  const { runProbe } = probe();
  const stub = makeStubCdp();
  const report = await runProbe(
    { port: 9405, sec: 1, target: "app.asar", mode: "active-raf" },
    { listTargets: async () => [stub.target], CdpImpl: stub.CdpImpl, delay: async () => { } });
  const rafEval = stub.sent.filter((s) => s.method === "Runtime.evaluate" && String(s.params.expression || "").includes("requestAnimationFrame"));
  assert.equal(rafEval.length, 1, "active-raf 模式恰好一个 rAF 采样 evaluate");
  assert.equal(report.mode, "active-raf");
});

test("runProbe: 目标断开快速失败，不悬挂", async () => {
  const { runProbe } = probe();
  const stub = makeStubCdp({ disconnectOn: 2 });
  const attempt = runProbe(
    { port: 9405, sec: 1, target: "app.asar", mode: "passive" },
    { listTargets: async () => [stub.target], CdpImpl: stub.CdpImpl, delay: async () => { } });
  const verdict = await Promise.race([
    attempt.then(() => "resolved", (e) => "rejected:" + e.message),
    new Promise((ok) => setTimeout(() => ok("hung"), 3000)),
  ]);
  assert.ok(verdict.startsWith("rejected"), "目标断开必须快速失败（实际：" + verdict + "）");
  assert.match(verdict, /disconnected|断开/);
});

test("Cdp: RPC 超时清理——pending 清空、定时器清空、连接断开、进程不挂", async () => {
  const { Cdp } = probe();
  const cdp = new Cdp("ws://stub/never-replies", { timeoutMs: 40, WebSocketImpl: makeStubWs() });
  await cdp.ready;
  await assert.rejects(cdp.send("Never.Reply"), /cdp timeout/);
  assert.equal(cdp.pendingCount, 0, "超时后 pending 必须清空");
  assert.equal(cdp.activeTimers, 0, "超时后 RPC 定时器必须清空");
  assert.equal(cdp.closeCalled, true, "超时必须断开连接（fail-fast，不留半开探针）");
  await assert.rejects(cdp.send("After.Close"), /closed|断开/, "断开后再 send 必须立即拒绝");
});

test("Cdp: 正常应答路径不残留定时器与 pending", async () => {
  const { Cdp } = probe();
  const cdp = new Cdp("ws://stub/echo", { timeoutMs: 5000, WebSocketImpl: makeStubWs({ echo: true }) });
  await cdp.ready;
  const res = await cdp.send("Echo.Thing");
  assert.deepEqual(res, { ok: 1 });
  assert.equal(cdp.pendingCount, 0);
  assert.equal(cdp.activeTimers, 0);
  cdp.close();
});

test("source: marker 门、可信主帧采样、fail-closed、active-raf 警示语必须留痕", () => {
  assert.ok(SRC.includes("window.__zusageGen || window.__zusageDiag"), "marker 门缺失：非插件页面可能被采样");
  assert.ok(/expression: expr,[\s\S]{0,160}contextId: trustedCtxId/.test(SRC),
    "采样 evaluate（expression: expr）必须钉在可信主帧上下文上");
  assert.ok(/非插件主帧|marker[\s\S]{0,80}throw|throw[\s\S]{0,80}非插件主帧/.test(SRC),
    "marker 未通过必须 fail-closed 报错退出（不得落到默认首目标采样）");
  assert.ok(SRC.includes("--active-raf") && /零唤醒/.test(SRC), "主动排 rAF 模式必须在文件内写明禁止用于零唤醒测量");
  assert.ok(!/\|\|\s*pages\[0\]/.test(SRC) && !/candidates\[0\]/.test(SRC), "禁止回退首页面目标");
});

/* —— CDP 桩：可编程应答的目标连接（记录全部 send，marker 恒过，可选第 N 次 send 起模拟断开）。 */
function makeStubCdp({ disconnectOn } = {}) {
  const sent = [];
  const instances = [];
  const target = { type: "page", id: "TGT-1", url: "file:///opt/ZCode/app.asar/out/renderer/index.html", title: "ZCode", webSocketDebuggerUrl: "ws://stub/tgt1" };
  class StubCdpImpl {
    constructor(url, opts = {}) {
      this.url = url; this.opts = opts; this.ready = Promise.resolve(); this.closed = false;
      this.handlers = new Map();
      instances.push(this);
      /* 慢一拍派发主帧上下文事件（runProbe 在 ready 后才登记监听） */
      setTimeout(() => this.dispatch("Runtime.executionContextCreated", { context: { id: 1, auxData: { isDefault: true, frameId: "main" } } }), 5);
    }
    on(method, handler) {
      if (!this.handlers.has(method)) this.handlers.set(method, []);
      this.handlers.get(method).push(handler);
    }
    dispatch(method, params) { for (const h of this.handlers.get(method) || []) h(params); }
    async send(method, params = {}) {
      sent.push({ method, params });
      if (disconnectOn && sent.length >= disconnectOn) throw new Error("cdp disconnected: " + method);
      if (method === "Runtime.evaluate") return { result: { value: true } };
      if (method === "Performance.getMetrics") return { metrics: [{ name: "ScriptDuration", value: 1 }] };
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
      return {};
    }
    close() { this.closed = true; }
  }
  return { target, sent, instances, CdpImpl: StubCdpImpl };
}

/* —— WebSocket 桩：最小组件面（addEventListener／send／close），不持任何事件循环句柄。 */
function makeStubWs({ echo = false } = {}) {
  return class StubWs {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      this.closeCalled = false;
      setTimeout(() => this._fire("open", {}), 0);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    _fire(type, ev) { for (const fn of this.listeners.get(type) || []) fn(ev); }
    send(text) {
      if (!echo) return;
      const msg = JSON.parse(text);
      setTimeout(() => this._fire("message", { data: JSON.stringify({ id: msg.id, result: { ok: 1 } }) }), 0);
    }
    close() { this.closeCalled = true; this._fire("close", {}); }
  };
}
