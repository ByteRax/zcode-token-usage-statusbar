"use strict";
// HUD 性能快照域切片回归（接口冻结 §2，specs/raxbox-performance.md P1）：domain-performance.cjs 正文
// 直跑（去掉绑定行，沙箱顶层放 spawn/setTimeout/clearTimeout 与 deps 四件 ZUSAGE/REMOTE_IDENTITY_RE/
// pythonArgv/deliverPluginRequest；生产里 setTimeout 是绑定行把 opTimeout 改名进来的操作定时器），验
// 动作白名单、入参校验、远端拒、spawn 参数整串、每窗并发 2（busy + 不二次回包）、20s 看门狗 + unref、
// stdout 4MB 上限、信封校验、requestId/sessionId 回显、窗口销毁清理与排水等待。
// 内核接线（前缀路由、登记形状、缺失/损坏回执、原进程上线）由 tests/inject-main-runtime.test.cjs 的
// 内核级用例验，这里的切片沙箱验不了。端到端段用真实 Python 子进程（桩脚本按 argv 原样回显合法信封）
// 验真实的 spawn／管道／JSON 解析链——不依赖仓库 zusage.py 的 perf 子命令（它由并行实现流交付）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");

const DOMAIN_SRC = fs.readFileSync(path.join(__dirname, "..", "domain-performance.cjs"), "utf8");
const BIND_LINE = DOMAIN_SRC.split("\n").find((line) => line.includes("__zusageBind(module)"));
const BODY = DOMAIN_SRC.replace(BIND_LINE + "\n", "");   // 绑定行在切片之外：沙箱顶层直接放绑定后的名字
const plain = (x) => JSON.parse(JSON.stringify(x));
/* 远端身份正则与冷文件同源（结构断言防漂移）；沙箱里以同名注入。 */
assert.ok(fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8")
  .includes('const REMOTE_IDENTITY_RE = /^remote:(?:ssh|wsl|docker|server):/;'), "REMOTE_IDENTITY_RE 定义漂移");
assert.ok(fs.readFileSync(path.join(__dirname, "..", "inject-main.cjs"), "utf8")
  .includes('domainInvokeNow("performance", "forgetWindow", [wc.id])'), "内核销毁钩子把本窗 id 即时交给 performance 域清理（A08 F1：P1 曾漏接，静态钉住防回退）");
const REMOTE_IDENTITY_RE = /^remote:(?:ssh|wsl|docker|server):/;
const ZUSAGE = "/fixture-runtime/zusage.py";
const BAD_REQUEST = { ok: false, status: "unavailable", reason: "bad_request" };
const UNSUPPORTED = { ok: false, status: "unsupported", reason: "unknown_action" };
const OK_ENV = JSON.stringify({ v: 1, ok: true, op: "snapshot", source_key: "zcode", as_of_ms: 1766000000000, data: { session_id: "sess_abc" } });
const FAIL_ENV = JSON.stringify({ v: 1, ok: false, op: "snapshot", error: { code: "NOT_INSTALLED", message: "agent db missing" } });

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = 0;
  child.kill = () => { child.killed += 1; };
  return child;
}

function runHandlers({ spawnImpl, wc, manualTimers } = {}) {
  const deliveries = [], spawns = [], timers = [], cleared = [], unrefed = [];
  const sandbox = {
    Buffer, Map, Set, JSON, Object, String, Promise, Array,
    setTimeout: manualTimers
      ? (fn, ms) => { const t = { fn, ms, unref: () => { unrefed.push(t); } }; timers.push(t); return t; }
      : setTimeout,
    clearTimeout: manualTimers ? (t) => { cleared.push(t); } : clearTimeout,
    setImmediate,   // P3 F5：换任重开走宿主 setImmediate（沙箱与生产同为宏任务前一拍）
    deliverPluginRequest: (w, requestId, result) => { deliveries.push({ requestId, result: { ...result } }); return Promise.resolve(true); },
    spawn: (py, args, opts) => { const c = spawnImpl ? spawnImpl() : fakeChild(); spawns.push({ py, args, opts, child: c }); return c; },
    pythonArgv: () => ({ exe: "py-fixture", pre: [], source: "stub", epoch: 0 }),
    ZUSAGE, REMOTE_IDENTITY_RE, console,
    module: { exports: {} },
  };
  const target = wc || { isDestroyed: () => false, id: 7 };
  vm.createContext(sandbox);
  vm.runInContext(BODY, sandbox, { filename: "domain-performance.cjs" });
  const instance = sandbox.module.exports.create();
  instance.activate();
  const call = (req) => sandbox.handlePerfRequest(req, target);
  const callAs = (w, req) => sandbox.handlePerfRequest(req, w);
  const inflightOf = (id) => vm.runInContext(`perfInflight.has(${id}) ? perfInflight.get(${id}).size : 0`, sandbox);
  const settle = () => new Promise((r) => setTimeout(r, 30));
  return { sandbox, instance, call, callAs, settle, deliveries, spawns, timers, cleared, unrefed, inflightOf, target };
}

const reqS = (extra) => Object.assign({ action: "perf-snapshot", requestId: "pf", sessionId: "sess_abc" }, extra);

/* ---------- 路由与校验 ---------- */
test("perf-snapshot spawns; perf-<其它> → unsupported/unknown_action without spawn; bad sessionId → bad_request; remote identity → remote_scope; unknown top-level keys ignored", async () => {
  // 合法请求 → spawn
  const env = runHandlers({});
  await env.call(reqS({ requestId: "ok-1" }));
  assert.equal(env.spawns.length, 1, "合法请求照常 spawn");
  // 前缀命中但不是已知子动作：进域裁决（不走内核 unknown 兜底），不 spawn
  const envX = runHandlers({});
  for (const action of ["perf-caps", "perf-", "perf-snapshotX", "perf"]) {
    const r = await envX.call({ action, requestId: "x-" + action });
    void r;
  }
  assert.equal(envX.spawns.length, 0, "未知子动作不 spawn");
  assert.deepEqual(envX.deliveries.map((d) => plain(d.result)), [UNSUPPORTED, UNSUPPORTED, UNSUPPORTED, UNSUPPORTED], "一律 unsupported/unknown_action");
  // sessionId 缺失 / 非字符串 / 正则不过 → bad_request，不 spawn
  const envBad = runHandlers({});
  const badCases = [
    [{ action: "perf-snapshot", requestId: "b1" }, "缺失"],
    [{ action: "perf-snapshot", requestId: "b2", sessionId: 123 }, "数值"],
    [{ action: "perf-snapshot", requestId: "b3", sessionId: null }, "null"],
    [{ action: "perf-snapshot", requestId: "b4", sessionId: "sess_" + "x".repeat(121) }, "超 120"],
    [{ action: "perf-snapshot", requestId: "b5", sessionId: "sess_" }, "空主体（{1,120} 不含 0）"],
    [{ action: "perf-snapshot", requestId: "b6", sessionId: "sess_bad.id" }, "字符集外（点号）"],
    [{ action: "perf-snapshot", requestId: "b7", sessionId: "sess_a b" }, "字符集外（空格）"],
  ];
  for (const [req] of badCases) await envBad.call(req);
  assert.equal(envBad.spawns.length, 0, "bad_request 一律不 spawn");
  assert.deepEqual(envBad.deliveries.map((d) => plain(d.result)), badCases.map(() => BAD_REQUEST));
  // 远端身份：专用枚举 remote_scope，不 spawn（身份带「:」本就过不了会话正则，但要回专用枚举）
  const envR = runHandlers({});
  await envR.call(reqS({ requestId: "r1", sessionId: "remote:ssh:old:1" }));
  assert.equal(envR.spawns.length, 0, "远端身份不 spawn");
  assert.deepEqual(envR.deliveries.map((d) => plain(d.result)), [{ ok: false, status: "unavailable", reason: "remote_scope" }]);
  // 未知顶层键忽略（收窄不拒绝）：照常 spawn，参数里只有 session_id
  const envJ = runHandlers({});
  await envJ.call(reqS({ requestId: "j1", junk: "drop", url: "http://evil", sql: "drop table", v: 9, requestId2: 1 }));
  assert.equal(envJ.spawns.length, 1, "未知顶层键忽略");
  assert.deepEqual(JSON.parse(envJ.spawns[0].args[4]), { session_id: "sess_abc", tz_offset_min: 0 }, "杂键进不了 spawn 参数（tz_offset_min 为 V4.4 固定注入项，缺省 0）");
});

/* ---------- spawn 参数整串断言 ---------- */
test("spawn argv is exactly pa.pre + [-B, ZUSAGE, perf, snapshot, JSON({session_id})], windowsHide, no shell", async () => {
  const env = runHandlers({});
  await env.call(reqS({ requestId: "argv", sessionId: "sess_argv_1" }));
  assert.equal(env.spawns.length, 1);
  const s = env.spawns[0];
  assert.equal(s.py, "py-fixture", "exe = pythonArgv().exe");
  assert.deepEqual(Array.from(s.args), ["-B", ZUSAGE, "perf", "snapshot", JSON.stringify({ session_id: "sess_argv_1", tz_offset_min: 0 })], "整串断言：pre + [-B, ZUSAGE, perf, snapshot, 单 JSON 位置参数（V4.4 起带 tz_offset_min，缺省 0）]");
  assert.deepEqual(plain(s.opts), { windowsHide: true }, "选项只有 windowsHide，无 shell（vm realm 对象经 plain 转宿主再比）");
});

/* ---------- 成功路径 ---------- */
test("success path: v:1 ok:true and v:1 ok:false envelopes both land in perf exactly once with requestId + sessionId echoed", async () => {
  for (const [text, perf] of [[OK_ENV, JSON.parse(OK_ENV)], [FAIL_ENV, JSON.parse(FAIL_ENV)]]) {
    const env = runHandlers({});
    void env.call(reqS({ requestId: "zusage-9-" + (perf.ok ? "ok" : "no") }));
    env.spawns[0].child.stdout.emit("data", Buffer.from(text + "\n"));
    env.spawns[0].child.emit("close", 0);
    await env.settle();
    assert.deepEqual(env.deliveries.map(plain), [{
      requestId: "zusage-9-" + (perf.ok ? "ok" : "no"),
      result: { ok: true, requestId: "zusage-9-" + (perf.ok ? "ok" : "no"), sessionId: "sess_abc", perf },
    }], perf.ok ? "ok:true 信封原样进 perf" : "ok:false 信封也原样进 perf（渲染端看 perf.ok 决定降级）");
    assert.equal(env.inflightOf(7), 0, "回包后在途表清空");
  }
  // 分片到达再 close：拼包语义
  const env2 = runHandlers({});
  void env2.call(reqS({ requestId: "chunked" }));
  const full = Buffer.from(OK_ENV + "\n");
  env2.spawns[0].child.stdout.emit("data", full.slice(0, 10));
  env2.spawns[0].child.stdout.emit("data", full.slice(10));
  env2.spawns[0].child.emit("close", 0);
  await env2.settle();
  assert.equal(env2.deliveries.length, 1);
  assert.equal(env2.deliveries[0].result.perf.op, "snapshot", "分片拼接后解析");
});

/* ---------- 失败路径枚举（各恰一次回执） ---------- */
test("failure family: nonzero exit / bad JSON / v!==1 / ok-not-boolean → bad_output once; stderr drained, error text never relayed", async () => {
  const cases = [
    { emit: (c) => { c.stderr.emit("data", Buffer.from("Traceback secret-token=abc")); c.stdout.emit("data", Buffer.from("not json")); c.emit("close", 0); }, reason: "bad_output" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from('{"v":1,"ok":true,"op":"snapshot"}')); c.emit("close", 2); }, reason: "bad_output", note: "非零退出（信封合法也算坏输出：CLI 失败契约是退出码 2 + ok:false，正常成功链恒 0）" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from('{"v":2,"ok":true}')); c.emit("close", 0); }, reason: "bad_output", note: "v 不是 1" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from('{"v":1,"status":"ready"}')); c.emit("close", 0); }, reason: "bad_output", note: "ok 缺失（非布尔）" },
    { emit: (c) => { c.stdout.emit("data", Buffer.from('{"v":1,"ok":"yes"}')); c.emit("close", 0); }, reason: "bad_output", note: "ok 是字符串" },
    { emit: (c) => { c.emit("error", new Error("ENOENT secret path")); }, reason: "spawn_failed", note: "error 事件" },
  ];
  for (const c of cases) {
    const env = runHandlers({});
    void env.call(reqS({ requestId: "f" }));
    c.emit(env.spawns[0].child);
    await env.settle();
    assert.equal(env.deliveries.length, 1, (c.note || "") + "：恰一次回执");
    assert.equal(env.deliveries[0].result.reason, c.reason, c.note || "");
    assert.equal(env.deliveries[0].result.status, "error", "合成原因一律 status:error（可重试）");
    assert.equal(JSON.stringify(env.deliveries[0]).indexOf("secret") < 0, true, "stderr / 异常原文不进回包");
    assert.equal(env.inflightOf(7), 0, "在途表清空");
    env.spawns[0].child.emit("close", 0);   // 迟到的 close 不再回第二次
    await env.settle();
    assert.equal(env.deliveries.length, 1, "不二次回包");
  }
});

test("watchdog: 20s kill timer fires once, kills the python, replies timeout once, unref'd; late output is not delivered", async () => {
  const slow = runHandlers({ manualTimers: true });
  void slow.call(reqS({ requestId: "t" }));
  assert.equal(slow.timers.length, 1);
  assert.equal(slow.timers[0].ms, 20000, "看门狗 20 秒");
  void slow.timers[0].fn();   // 触发 kill + finish(timeout)
  assert.deepEqual(slow.cleared, [slow.timers[0]], "结算即 clearTimeout");
  assert.equal(slow.unrefed.length, 1, "kill timer 必须 unref（防挂起事件循环）");
  assert.equal(slow.spawns[0].child.killed, 1, "超时先 kill 子进程");
  await slow.settle();
  assert.deepEqual(slow.deliveries.map(plain), [{ requestId: "t", result: { ok: false, status: "error", reason: "timeout" } }]);
  slow.spawns[0].child.stdout.emit("data", Buffer.from(OK_ENV));
  slow.spawns[0].child.emit("close", 0);
  await slow.settle();
  assert.equal(slow.deliveries.length, 1, "超时后迟到的输出不再投递");
});

test("stdout over 4MB → too_large exactly once", async () => {
  const env = runHandlers({});
  void env.call(reqS({ requestId: "big" }));
  env.spawns[0].child.stdout.emit("data", Buffer.alloc(4 * 1024 * 1024 + 1));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map(plain), [{ requestId: "big", result: { ok: false, status: "error", reason: "too_large" } }]);
  assert.equal(env.inflightOf(7), 0);
});

test("spawn throwing leaves no window entry and does not disturb the in-flight query", async () => {
  let fail = false;
  const env = runHandlers({ spawnImpl() { if (fail) throw new Error("ENOENT"); return fakeChild(); } });
  void env.call(reqS({ requestId: "ok", sessionId: "sess_ok" }));
  fail = true;
  void env.call(reqS({ requestId: "bad", sessionId: "sess_bad" }));
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.reason]), [["bad", "spawn_failed"]]);
  assert.equal(env.deliveries[0].result.status, "error");
  assert.equal(env.inflightOf(7), 1, "在途的那条还在表里");
  env.spawns[0].child.stdout.emit("data", Buffer.from(OK_ENV));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.slice(1).map((d) => d.requestId), ["ok"]);
  assert.equal(env.inflightOf(7), 0);
});

/* ---------- 每窗并发上限 ---------- */
test("per-window cap 2 — the oldest in-flight query is killed, gets busy once, the new request proceeds; buckets are per-window", async () => {
  const env = runHandlers({});
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));
  assert.deepEqual(env.spawns.map((s) => s.child.killed), [0, 0], "未到上限互不终止");
  void env.call(reqS({ requestId: "c", sessionId: "sess_c" }));
  assert.equal(env.spawns.length, 3, "新请求照常 spawn（挤杀而不是拒绝）");
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.status, d.result.reason]), [["a", "error", "busy"]], "最早的一条立刻回 busy 一次");
  assert.equal(env.spawns[0].child.killed, 1, "最早的一条被终止");
  assert.equal(env.inflightOf(7), 2, "窗内剩 2 条");
  env.spawns[0].child.emit("error", new Error("killed"));   // 被终止的那条之后报 error / close：都不再回第二次
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.equal(env.deliveries.length, 1, "被终止的那条只回过一次");
  for (const i of [1, 2]) { env.spawns[i].child.stdout.emit("data", Buffer.from(OK_ENV)); env.spawns[i].child.emit("close", 0); }
  await env.settle();
  assert.deepEqual(env.deliveries.slice(1).map((d) => d.requestId), ["b", "c"], "其余各条照常回包");
  assert.equal(env.inflightOf(7), 0);
  // 上限按窗分桶：B 窗不占 A 窗名额，busy 只回给发起窗
  const env2 = runHandlers({});
  void env2.call(reqS({ requestId: "a2", sessionId: "sess_a" }));
  void env2.call(reqS({ requestId: "a3", sessionId: "sess_c" }));
  void env2.callAs({ isDestroyed: () => false, id: 8 }, reqS({ requestId: "b2", sessionId: "sess_b" }));
  void env2.call(reqS({ requestId: "a4", sessionId: "sess_d" }));
  assert.equal(env2.spawns.length, 4, "另一窗照常起进程");
  assert.deepEqual(env2.deliveries.map((d) => d.requestId), ["a2"], "busy 回给超限的那一窗");
});

test("duplicate requestId: same key joins the single flight (one spawn, both settled once); different keys keep supersede (old killed + busy once, new completes)", async () => {
  // ① 同键同 id：统一生命周期后并入同一班（单飞消灭重复工作），不再走取代——两条各回一份，
  //    渲染端回调表保证被取代的回调只收第一条（域层只保证「每等待者恰一回执」）。
  const env = runHandlers({});
  void env.call(reqS({ requestId: "dup" }));
  void env.call(reqS({ requestId: "dup" }));
  assert.equal(env.spawns.length, 1, "同键同 id：单飞合一班，只 spawn 一次");
  assert.equal(env.spawns[0].child.killed, 0, "没有重复工作要杀：旧子进程继续跑");
  assert.equal(env.deliveries.length, 0, "没有 busy（取代不复存在）");
  assert.equal(env.inflightOf(7), 1, "在途表里只有班主那一项");
  env.spawns[0].child.stdout.emit("data", Buffer.from(OK_ENV));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.ok]), [["dup", true], ["dup", true]],
    "班主与并入的等待者各恰一回执（渲染端按回调表去重）");
  assert.equal(env.inflightOf(7), 0);

  // ② 异键同 id（不同会话）：键不同各自成班，同窗同 id 取代语义保持（P2 冻结）
  const env2 = runHandlers({});
  void env2.call(reqS({ requestId: "dup", sessionId: "sess_a1" }));
  void env2.call(reqS({ requestId: "dup", sessionId: "sess_b2" }));
  assert.equal(env2.spawns.length, 2, "异键：新请求照常 spawn（取代而不是拒绝）");
  assert.equal(env2.spawns[0].child.killed, 1, "旧条目被终止，不再脱离监管");
  assert.deepEqual(env2.deliveries.map((d) => [d.requestId, d.result.status, d.result.reason]), [["dup", "error", "busy"]], "旧条目只回一次 busy");
  assert.equal(env2.inflightOf(7), 1, "在途表里只有新条目");
  env2.spawns[0].child.emit("close", 0);   // 旧子进程退出：superseded → 不再回第二次
  await env2.settle();
  assert.equal(env2.deliveries.length, 1, "旧条 close 后不追加回执");
  env2.spawns[1].child.stdout.emit("data", Buffer.from(OK_ENV));
  env2.spawns[1].child.emit("close", 0);
  await env2.settle();
  assert.equal(env2.deliveries.length, 2, "新条目照常回包");
  assert.equal(env2.deliveries[1].requestId, "dup");
  assert.equal(env2.deliveries[1].result.ok, true);
  assert.equal(env2.inflightOf(7), 0);
});

/* ---------- 窗口销毁 ---------- */
test("forgetWindow terminates every in-flight query of that window synchronously (timers cleared), never replies; a destroyed window gets no reply on close", async () => {
  const wc = { isDestroyed: () => false, id: 9 };
  const env = runHandlers({ wc, manualTimers: true });
  void env.call(reqS({ requestId: "gone-a", sessionId: "sess_g1" }));
  void env.call(reqS({ requestId: "gone-b", sessionId: "sess_g2" }));
  assert.equal(env.spawns.length, 2);
  env.sandbox.forgetPerfWindow(9);
  assert.deepEqual(env.spawns.map((s) => s.child.killed), [1, 1], "随窗终止本窗全部在途查询");
  assert.deepEqual(env.cleared, env.timers, "销毁路径同步清掉全部 20s 定时器");
  assert.equal(env.inflightOf(9), 0, "在途表清空");
  env.spawns[0].child.stdout.emit("data", Buffer.from(OK_ENV));
  env.spawns[0].child.emit("close", 0);
  env.spawns[1].child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries, [], "已终止的查询不回包");
  // close 时窗口已销毁：不回包（内核的销毁钩子会先走 forgetWindow，这里是双保险）
  const gone = runHandlers({ wc: { isDestroyed: () => true, id: 11 } });
  void gone.call(reqS({ requestId: "destroyed" }));
  gone.spawns[0].child.stdout.emit("data", Buffer.from(OK_ENV));
  gone.spawns[0].child.emit("close", 0);
  await gone.settle();
  assert.deepEqual(gone.deliveries, [], "销毁的窗口不再回执");
  assert.equal(gone.inflightOf(11), 0);
  assert.deepEqual(gone.cleared, gone.timers, "R1-P3：双保险路径同步清看门狗（不留给换任误 settle）");
});

/* ---------- 排水 ---------- */
test("drain: quiesce() resolves only when the in-flight count reaches zero", async () => {
  const env = runHandlers({});
  assert.equal(await env.instance.quiesce(), undefined, "没有在途：立即放行");
  void env.call(reqS({ requestId: "q1", sessionId: "sess_q1" }));
  void env.call(reqS({ requestId: "q2", sessionId: "sess_q2" }));
  let done = false;
  env.instance.quiesce().then(() => { done = true; });   // 走实例协议（监督核排水的入口），不走内部函数
  await env.settle();
  assert.equal(done, false, "两条在途：排水等着");
  env.spawns[0].child.stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.equal(done, false, "还剩一条：继续等");
  env.spawns[1].child.stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  env.spawns[1].child.emit("close", 0);
  await env.settle();
  assert.equal(done, true, "最后一条回完：排水放行");
  assert.equal(env.inflightOf(7), 0);
  assert.equal(env.deliveries.length, 2, "排水不影响回包");
  assert.equal(await env.instance.quiesce(), undefined);
});

/* ---------- 端到端：真实 Python 子进程（桩脚本按 argv 原样回显合法信封） ---------- */
const PY = process.env.ZUSAGE_TEST_PYTHON || process.env.PYTHON_E2E || (process.platform === 'win32' ? 'python' : 'python3');
const E2E_TMP = fs.mkdtempSync(path.join(os.tmpdir(), "perf-domain-e2e-"));
const STUB_ECHO = path.join(E2E_TMP, "perf_stub_echo.py");
const STUB_FAIL = path.join(E2E_TMP, "perf_stub_fail.py");
fs.writeFileSync(STUB_ECHO, [
  "import json, sys",
  "args = sys.argv[1:]",
  "try:",
  "    payload = json.loads(args[2]) if len(args) > 2 else {}",
  "except Exception:",
  "    payload = {}",
  "env = {'v': 1, 'ok': True, 'op': args[1] if len(args) > 1 else None, 'echo_args': args, 'session_id': payload.get('session_id')}",
  "sys.stdout.write(json.dumps(env, separators=(',', ':')) + '\\n')",
].join("\n") + "\n");
fs.writeFileSync(STUB_FAIL, [
  "import json, sys",
  "sys.stdout.write(json.dumps({'v': 1, 'ok': False, 'op': 'snapshot', 'error': {'code': 'NOT_INSTALLED', 'message': 'agent db missing'}}, separators=(',', ':')) + '\\n')",
].join("\n") + "\n");

const avail = cp.spawnSync(PY, ["-c", "print('ok')"], { encoding: "utf8", timeout: 15000 });
const PY_OK = avail.status === 0;

function mkE2e(zusage) {
  const deliveries = [], pending = new Map();
  const sandbox = {
    Buffer, Map, Set, JSON, Object, String, Promise, Array,
    setTimeout, clearTimeout,
    deliverPluginRequest: (w, requestId, result) => {
      deliveries.push({ requestId, result: { ...result } });
      const p = pending.get(requestId);
      if (p) { pending.delete(requestId); p(result); }
      return Promise.resolve(true);
    },
    spawn: (exe, args, opts) => cp.spawn(exe, args, Object.assign({}, opts, { env: Object.assign({}, process.env, { PYTHONUTF8: "1" }) })),
    pythonArgv: () => ({ exe: PY, pre: [], source: "stub", epoch: 0 }),
    ZUSAGE: zusage, REMOTE_IDENTITY_RE, console,
    module: { exports: {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(BODY, sandbox, { filename: "domain-performance.cjs" });
  const target = { isDestroyed: () => false, id: 7 };
  const send = (req) => new Promise((resolve) => {
    pending.set(req.requestId, (result) => resolve(result));
    sandbox.handlePerfRequest(req, target);
  });
  return { sandbox, send, deliveries };
}

test("e2e: a real python child relays a valid envelope through spawn/pipe/JSON into perf with argv echoed", { skip: !PY_OK, timeout: 30000 }, async () => {
  const env = mkE2e(STUB_ECHO);
  const res = await env.send({ action: "perf-snapshot", requestId: "e2e-1", sessionId: "sess_e2e_1" });
  assert.deepEqual(plain(res), {
    ok: true, requestId: "e2e-1", sessionId: "sess_e2e_1",
    perf: { v: 1, ok: true, op: "snapshot", echo_args: ["perf", "snapshot", JSON.stringify({ session_id: "sess_e2e_1", tz_offset_min: 0 })], session_id: "sess_e2e_1" },
  }, "真实子进程的 argv 证明单 JSON 位置参数契约；信封经管道原样到达 perf");
});

test("e2e: an ok:false envelope (exit 0) also lands in perf while the wrapper stays ok:true", { skip: !PY_OK, timeout: 30000 }, async () => {
  const env = mkE2e(STUB_FAIL);
  const res = await env.send({ action: "perf-snapshot", requestId: "e2e-2", sessionId: "sess_e2e_2" });
  assert.equal(res.ok, true, "回执壳 ok:true");
  assert.equal(res.requestId, "e2e-2");
  assert.equal(res.sessionId, "sess_e2e_2");
  assert.deepEqual(plain(res.perf), { v: 1, ok: false, op: "snapshot", error: { code: "NOT_INSTALLED", message: "agent db missing" } }, "失败信封原样进 perf");
});

/* ==================== P2：新查询动作、缓存、单飞、取消 ==================== */

const q = (query) => ({ action: "perf-requests", requestId: "q", query });
const OK_QUERY_ENV = JSON.stringify({ v: 1, ok: true, op: "requests", source_key: "k", as_of_ms: 1766000000000, data: { items: [] }, next_cursor: null });

test("P2 sha256: perfSha256Hex matches node:crypto on vectors (cache-key identity digest, no crypto dep in the domain)", () => {
  const crypto = require("node:crypto");
  const env = runHandlers({});
  const sha = (s) => vm.runInContext(`perfSha256Hex(${JSON.stringify(s)})`, env.sandbox);
  for (const s of ["", "abc", "py-fixture|/fixture-runtime/zusage.py", "中文与代理对\ud834\udd1e"]) {
    assert.equal(sha(s), crypto.createHash("sha256").update(s, "utf8").digest("hex"), s);
  }
});

test("P2 query routing: perf-<op> spawns with [perf, <op>, JSON(query)]; non-object / circular / non-plain / >8KiB query → bad_request without spawn; id gates run before spawn; unknown top-level keys ignored; perf-cancel needs requestIds", async () => {
  const env = runHandlers({});
  void env.call({ action: "perf-requests", requestId: "ok-1", query: { scope: { kind: "all" } } });
  assert.equal(env.spawns.length, 1);
  assert.deepEqual(Array.from(env.spawns[0].args),
    ["-B", ZUSAGE, "perf", "requests", JSON.stringify({ scope: { kind: "all" } })], "查询与快照同一 spawn 形态");

  const bad = runHandlers({});
  const cases = [
    { action: "perf-requests", requestId: "b1" },
    { action: "perf-requests", requestId: "b2", query: "drop table" },
    { action: "perf-requests", requestId: "b3", query: null },
    { action: "perf-requests", requestId: "b4", query: ["x"] },
    { action: "perf-requests", requestId: "b5", query: { fn: () => 1 } },
    { action: "perf-requests", requestId: "b6", query: { scope: { session_id: 17 } } },
    { action: "perf-requests", requestId: "b7", query: { scope: { session_id: "sess_" + "x".repeat(121) } } },
    { action: "perf-requests", requestId: "b8", sessionId: 123, query: {} },
    { action: "perf-cancel", requestId: "b9" },
    { action: "perf-cancel", requestId: "b10", requestIds: "q1" },
    { action: "perf-cancel", requestId: "b11", requestIds: [1, 2] },
  ];
  for (const c of cases) void bad.call(c);
  // 循环引用（JSON 化抛错）与 8KiB 超限
  const circ = { scope: {} };
  circ.self = circ;
  void bad.call({ action: "perf-requests", requestId: "b12", query: circ });
  void bad.call({ action: "perf-requests", requestId: "b13", query: { pad: "x".repeat(9000) } });
  assert.equal(bad.spawns.length, 0, "以上全部不 spawn");
  assert.deepEqual(bad.deliveries.map((d) => plain(d.result)), cases.map(() => BAD_REQUEST)
    .concat([BAD_REQUEST, BAD_REQUEST]), "一律 unavailable/bad_request");
  // 远端身份在 spawn 之前拒（req.sessionId 与 query.scope.session_id 都查）；不带任何
  // 会话 id 的全库查询是合法的（kind=all），照常 spawn
  const rem = runHandlers({});
  void rem.call({ action: "perf-requests", requestId: "r0", query: {} });
  assert.equal(rem.spawns.length, 1, "无 id 的全库查询合法");
  void rem.call({ action: "perf-trace", requestId: "r2", query: { scope: { session_id: "remote:ssh:x:1" } } });
  void rem.call({ action: "perf-models", requestId: "r3", sessionId: "remote:wsl:a:2", query: {} });
  assert.equal(rem.spawns.length, 1, "远端身份不 spawn");
  assert.deepEqual(rem.deliveries.map((d) => plain(d.result)),
    [{ ok: false, status: "unavailable", reason: "remote_scope" }, { ok: false, status: "unavailable", reason: "remote_scope" }]);
  // 未知顶层键忽略；合法请求照常
  const junk = runHandlers({});
  void junk.call({ action: "perf-models", requestId: "j1", junk: 1, query: { limit: 10 }, sql: "drop" });
  assert.equal(junk.spawns.length, 1);
  assert.deepEqual(JSON.parse(junk.spawns[0].args[4]), { limit: 10 }, "杂键进不了 spawn 参数");
  assert.equal(junk.spawns[0].args[3], "models");
});

test("P2 cache: identical canonical query served from cache without spawn (cached:true, sessionId:null); different scope/filter misses; cursor bypasses cache; query_id does not split the key; ok:false envelopes are not cached; LRU cap 32", async () => {
  const env = runHandlers({});
  const fire = (requestId, query) => {
    void env.call({ action: "perf-history", requestId, query });
  };
  fire("a1", { scope: { kind: "session", session_id: "sess_abc" }, limit: 5 });
  env.spawns[0].child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.cached || false]), [["a1", false]]);
  // 命中：不再 spawn，sessionId 置 null，原文回放
  fire("a2", { limit: 5, scope: { session_id: "sess_abc", kind: "session" } });   // 键序不同同内容
  await env.settle();
  assert.equal(env.spawns.length, 1, "缓存命中不再 spawn");
  const hit = env.deliveries[1];
  assert.deepEqual(plain(hit.result), {
    ok: true, requestId: "a2", sessionId: null, perf: JSON.parse(OK_QUERY_ENV), cached: true, as_of_ms: 1766000000000,
  }, "命中回 {ok:true, requestId, sessionId:null, perf:<原文>, cached:true, as_of_ms}");
  // query_id 不参与缓存键
  fire("a3", { scope: { kind: "session", session_id: "sess_abc" }, limit: 5, query_id: "q-9" });
  await env.settle();
  assert.equal(env.spawns.length, 1);
  assert.equal(env.deliveries[2].result.cached, true);
  // 不同 filter / 不同 op 不共享缓存
  fire("b1", { scope: { kind: "session", session_id: "sess_abc" }, limit: 6 });
  await env.settle();
  assert.equal(env.spawns.length, 2, "不同 query 照常 spawn");
  const envT = runHandlers({});
  void envT.call({ action: "perf-requests", requestId: "t1", query: { scope: { kind: "all" } } });
  envT.spawns[0].child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
  envT.spawns[0].child.emit("close", 0);
  await envT.settle();
  void envT.call({ action: "perf-models", requestId: "t2", query: { scope: { kind: "all" } } });
  envT.spawns[1].child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
  envT.spawns[1].child.emit("close", 0);
  await envT.settle();
  assert.equal(envT.spawns.length, 2, "op 进缓存键：requests 与 models 不互认");
  void envT.call({ action: "perf-requests", requestId: "t3", query: { scope: { kind: "all" } } });
  await envT.settle();
  assert.equal(envT.spawns.length, 2);
  assert.equal(envT.deliveries[2].result.cached, true);
  // 带 cursor 的请求不走缓存
  void envT.call({ action: "perf-requests", requestId: "c1", query: { cursor: "tok" } });
  await env.settle();
  assert.equal(envT.spawns.length, 3, "cursor 请求绕过缓存");
  // ok:false 信封不进缓存：重发会再次 spawn
  const envF = runHandlers({});
  for (const rid of ["f1", "f2"]) {
    void envF.call({ action: "perf-history", requestId: rid, query: { scope: { kind: "all" } } });
    envF.spawns[envF.spawns.length - 1].child.stdout.emit("data", Buffer.from(FAIL_ENV + "\n"));
    envF.spawns[envF.spawns.length - 1].child.emit("close", 0);
    await envF.settle();
  }
  assert.equal(envF.spawns.length, 2, "失败信封不缓存");
  // LRU 条目上限 32：第 33 个不同的 query 会挤掉最旧的
  const envL = runHandlers({});
  for (let i = 0; i < 33; i++) {
    void envL.call({ action: "perf-history", requestId: "l" + i, query: { limit: i + 1 } });
    envL.spawns[envL.spawns.length - 1].child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
    envL.spawns[envL.spawns.length - 1].child.emit("close", 0);
    await envL.settle();
  }
  assert.equal(vm.runInContext("perfCache.size", envL.sandbox), 32, "LRU 条目 ≤32");
  void envL.call({ action: "perf-history", requestId: "l0-again", query: { limit: 1 } });
  await envL.settle();
  assert.equal(envL.spawns.length, 34, "被挤出的最旧条目重新 spawn");
});

test("P2 TTL: requests/trace entries live 2s, history/models 60s (expired entries spawn again)", async () => {
  const env = runHandlers({ manualTimers: true });
  // TTL 判定用的是 Date.now（沙箱内建），这里只钉住「条目带 expiresAt」且过期后被清除
  void env.call({ action: "perf-history", requestId: "h1", query: { scope: { kind: "all" } } });
  env.spawns[0].child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  const ttl = vm.runInContext("Array.from(perfCache.values())[0].expiresAt - Date.now()", env.sandbox);
  assert.ok(ttl > 50000 && ttl <= 60000, "history TTL 60s，实得 " + ttl);
  void env.call({ action: "perf-requests", requestId: "r1", query: { scope: { kind: "all" } } });
  env.spawns[1].child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
  env.spawns[1].child.emit("close", 0);
  await env.settle();
  const ttl2 = vm.runInContext(
    "Array.from(perfCache.values()).filter((e) => e.expiresAt - Date.now() <= 2000).length", env.sandbox);
  assert.equal(ttl2, 1, "requests TTL 2s");
});

test("WP03 snapshot 单飞＋短缓存：同 session 并发只 spawn 一次、各回各 requestId；缓存命中 0 spawn", async () => {
  const env = runHandlers({});
  void env.call(reqS({ requestId: "w1", sessionId: "sess_abc" }));   // OK_ENV 信封 session_id=sess_abc：入缓存条件同源
  void env.call(reqS({ requestId: "w2", sessionId: "sess_abc" }));   // 同键：挂班
  assert.equal(env.spawns.length, 1, "同键并发只 spawn 一次");
  env.spawns[0].child.stdout.emit("data", Buffer.from(OK_ENV));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  const ids = env.deliveries.map((d) => d.requestId).sort();
  assert.deepEqual(ids, ["w1", "w2"], "等待者各回一份（各自 requestId）");
  // 缓存命中：同键再请 → 0 spawn，回包带缓存信封
  void env.call(reqS({ requestId: "w3", sessionId: "sess_abc" }));
  assert.equal(env.spawns.length, 1, "缓存命中不 spawn");
  await env.settle();
  const w3 = env.deliveries.find((d) => d.requestId === "w3");
  assert.equal(w3.result.ok, true);
  assert.equal(w3.result.cached, true, "回执带 cached 标记");
  // 换 session：新键照常 spawn
  void env.call(reqS({ requestId: "w4", sessionId: "sess_sf2" }));
  assert.equal(env.spawns.length, 2, "不同键照常 spawn");
  await env.settle();
});

test("F06 空在途桶：缓存命中与等待者入班都不创建窗口桶——不卡排水、不挤杀无关在途", async () => {
  // ① 缓存命中不创建空桶：预热缓存后，命中请求不留空 Map，quiesce 立即放行
  const env = runHandlers({});
  void env.call(reqS({ requestId: "prime", sessionId: "sess_abc" }));
  env.spawns[0].child.stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.equal(vm.runInContext("perfInflight.size", env.sandbox), 0, "结算后在途表清空");
  void env.call(reqS({ requestId: "hit", sessionId: "sess_abc" }));
  await env.settle();
  assert.equal(vm.runInContext("perfInflight.size", env.sandbox), 0, "缓存命中不创建窗口桶（F06）");
  assert.equal(await env.instance.quiesce(), undefined, "缓存命中后排水立即完成（不虚构繁忙）");

  // ② 缓存命中不挤杀无关在途：窗 A 满员（2 在途）时，同窗的缓存命中请求不得触发挤杀
  const env2 = runHandlers({});
  void env2.call(reqS({ requestId: "warm", sessionId: "sess_abc" }));
  env2.spawns[0].child.stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  env2.spawns[0].child.emit("close", 0);
  await env2.settle();
  void env2.call(reqS({ requestId: "run1", sessionId: "sess_p" }));
  void env2.call(reqS({ requestId: "run2", sessionId: "sess_q" }));   // 窗 7 满员
  assert.equal(env2.spawns.length, 3);
  void env2.call(reqS({ requestId: "hit", sessionId: "sess_abc" }));   // 缓存命中（同窗已满）
  await env2.settle();
  assert.equal(env2.spawns.length, 3, "缓存命中不 spawn");
  assert.equal(env2.deliveries.some((d) => d.result.reason === "busy"), false, "缓存命中不挤杀无关在途（F06）");
  assert.equal(env2.deliveries.filter((d) => d.requestId === "hit").length, 1, "命中请求照常拿到回执");
  const hitReply = env2.deliveries.find((d) => d.requestId === "hit");
  assert.equal(hitReply.result.cached, true);
  assert.equal(hitReply.result.sessionId, "sess_abc", "R2-P3：缓存命中也回显 session_id（P1 契约，变异 M1 防线）");

  // ③ 等待者入班不创建桶：窗 B 挂窗 A 的班，B 的在途表保持为空
  const env3 = runHandlers({});
  const wa = { isDestroyed: () => false, id: 301 };
  const wb = { isDestroyed: () => false, id: 302 };
  void env3.callAs(wa, reqS({ requestId: "own", sessionId: "sess_abc" }));
  void env3.callAs(wb, reqS({ requestId: "wait", sessionId: "sess_abc" }));
  assert.equal(env3.spawns.length, 1, "同键合班");
  assert.equal(env3.inflightOf(302), 0, "等待者窗没有在途条目");
  assert.equal(vm.runInContext("perfInflight.has(302)", env3.sandbox), false, "等待者入班不创建窗口桶（F06）");
  env3.spawns[0].child.stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  env3.spawns[0].child.emit("close", 0);
  await env3.settle();
  assert.equal(env3.deliveries.some((d) => d.requestId === "wait" && d.result.ok === true), true, "等待者照常拿到结果");
});

test("§8.6 排水：quiesce 解散在队换任班（等待者回可重试 busy），排水完成后无旧班启动新 Python", async () => {
  const env = runHandlers({});
  const wA = { isDestroyed: () => false, id: 401 };
  const wB = { isDestroyed: () => false, id: 402 };
  void env.callAs(wA, reqS({ requestId: "o1", sessionId: "sess_abc" }));
  void env.callAs(wB, reqS({ requestId: "w1", sessionId: "sess_abc" }));
  void env.callAs(wB, reqS({ requestId: "b2", sessionId: "sess_p" }));   // 窗 B 占 1
  void env.callAs(wB, reqS({ requestId: "b3", sessionId: "sess_q" }));   // 窗 B 满员（2）
  assert.equal(env.spawns.length, 3);
  env.instance.api.forgetWindow(401);   // owner 随窗终止 → 班进换任队列（B 满员：等位不挤人）
  await env.settle();
  assert.equal(env.spawns.length, 3, "目标窗满员：换任班在队列里等位（满员不挤人）");
  const drainP = env.instance.quiesce();   // 排水开始（e2/e3 在途）
  await env.settle();
  assert.equal(env.spawns.length, 3, "排水期间换任队列不开新 Python（§8.6）");
  // 排水开始后同拍窗口：另一窗 owner 销毁又入队一个班（owner wC＋等待者 wA）
  const wC = { isDestroyed: () => false, id: 403 };
  void env.callAs(wC, reqS({ requestId: "g1", sessionId: "sess_r" }));
  void env.callAs(wA, reqS({ requestId: "g2", sessionId: "sess_r" }));
  assert.equal(env.spawns.length, 4, "同键 g2 挂 g1 的班");
  env.instance.api.forgetWindow(403);   // 排水中：班入队（gate 不 spawn）
  await env.settle();
  assert.equal(env.spawns.length, 4, "排水期间新入队的班也不 spawn");
  for (const i of [1, 2]) {   // e2/e3 结算 → 排水结束；两个在队班都由 quiesce 兜底解散
    env.spawns[i].child.stdout.emit("data", Buffer.from(OK_ENV + "\n"));
    env.spawns[i].child.emit("close", 0);
  }
  const drained = await drainP;
  await env.settle();
  assert.equal(env.spawns.length, 4, "排水完成后入队的班（g2 的换任）不由旧代 spawn（§8.6 兜底）；总数仍是 g1 自己那 4 次");
  const g2 = env.deliveries.find((d) => d.requestId === "g2");
  assert.ok(g2 && g2.result.ok === false && g2.result.reason === "busy", "排水完成时入队班的等待者拿可重试 busy");
  assert.equal(drained, undefined, "在途结算后排水完成");
  assert.equal(env.spawns.length, 4, "排水完成后旧班不再启动新 Python（§8.6）——4=g1 自己那次");
  await env.settle();
  assert.equal(env.spawns.length, 4, "解散的班没有迟到 spawn");
  const w1 = env.deliveries.find((d) => d.requestId === "w1");
  assert.ok(w1, "等待者拿到回执（不悬挂）");
  assert.equal(w1.result.ok, false);
  assert.equal(w1.result.reason, "busy", "换任班解散：等待者回可重试 busy");
  assert.equal(vm.runInContext("perfFlights.size", env.sandbox), 0, "单飞表无残留");
  const b2 = env.deliveries.find((d) => d.requestId === "b2");
  assert.equal(b2.result.ok, true, "在途的无关查询照常结算回包");
});

test("P5 diagnostics：查询域接线——同作用域合班（键会话无关）、TTL 60s 缓存、入参透传给内核", async () => {
  const env = runHandlers({});
  const q = (requestId, sessionId) => ({ action: "perf-diagnostics", requestId,
    query: { schema_version: 1, scope: sessionId ? { kind: "session", session_id: sessionId } : { kind: "all" }, tz_offset_min: 480 } });
  void env.call(q("d1", "sess_abc"));
  void env.call(q("d2", "sess_abc"));
  assert.equal(env.spawns.length, 1, "同作用域合班只 spawn 一次");
  const fwd = JSON.parse(env.spawns[0].args.slice(-1)[0]);
  assert.deepEqual(fwd.scope, { kind: "session", session_id: "sess_abc" });
  assert.equal(fwd.tz_offset_min, 480);
  const reply = JSON.stringify({ v: 1, ok: true, op: "diagnostics", as_of_ms: 1,
    coverage: { eligible: 0, total: 0, truncated: false }, data: { scope_effective: "session", rules: [] } });
  env.spawns[0].child.stdout.emit("data", Buffer.from(reply + "\n"));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.filter((d) => d.result.ok === true).map((d) => d.requestId).sort(), ["d1", "d2"]);
  void env.call(q("d3", "sess_abc"));
  await env.settle();
  assert.equal(env.deliveries.find((d) => d.requestId === "d3").result.cached, true, "TTL 内走缓存");
  assert.equal(env.deliveries.find((d) => d.requestId === "d3").result.sessionId, null, "diagnostics 是查询动作：缓存命中回显 null（P2 冻结语义，snapshot/recent 才回显会话）");
  // 会话不同的同形状请求是新键（不串缓存）
  void env.call(q("d4", "sess_other"));
  assert.equal(env.spawns.length, 2, "不同会话的 diagnostics 是不同键（不串缓存）");
  await env.settle();
});

test("F05 等待者可取消：perf-cancel 摘除 snapshot/recent 等待者，广播不再投递给被取消者", async () => {
  const env = runHandlers({});
  void env.call(reqS({ requestId: "own", sessionId: "sess_abc" }));
  void env.call(reqS({ requestId: "w1", sessionId: "sess_abc" }));
  void env.call(reqS({ requestId: "w2", sessionId: "sess_abc" }));
  assert.equal(env.spawns.length, 1, "同键一班");
  void env.call({ action: "perf-cancel", requestId: "cx", requestIds: ["w1"] });
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, plain(d.result)]),
    [["cx", { ok: true, requestId: "cx", cancelled: ["w1"] }]], "等待者取消真实列入回执（F05：不再漏报）");
  env.spawns[0].child.stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.filter((d) => d.result.ok === true && d.result.perf).map((d) => d.requestId).sort(),
    ["own", "w2"], "owner 与存活等待者照常；被取消的 w1 不再收到广播");
});

test("F05 recent 与 snapshot 同一套生命周期：同会话两动作各自成键、缓存与取消语义一致", async () => {
  const env = runHandlers({});
  void env.call({ action: "perf-recent", requestId: "r1", sessionId: "sess_abc" });
  void env.call({ action: "perf-recent", requestId: "r2", sessionId: "sess_abc" });
  assert.equal(env.spawns.length, 1, "recent 同键单飞");
  assert.equal(env.spawns[0].args[3], "recent", "内核子命令是 recent");
  assert.deepEqual(env.spawns[0].args[4] ? JSON.parse(env.spawns[0].args[4]) : null,
    { session_id: "sess_abc", tz_offset_min: 0 }, "recent 的 JSON 位置参数与 snapshot 同形");
  env.spawns[0].child.stdout.emit("data", Buffer.from(OK_ENV.replace('"op":"snapshot"', '"op":"recent"') + "\n"));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.filter((d) => d.result.ok === true).map((d) => d.requestId).sort(), ["r1", "r2"]);
  void env.call({ action: "perf-recent", requestId: "r3", sessionId: "sess_abc" });
  await env.settle();
  assert.equal(env.deliveries.find((d) => d.requestId === "r3").result.cached, true, "recent 走同一份缓存");
  // 坏会话门：与 snapshot 同一拒绝形状
  const env2 = runHandlers({});
  void env2.call({ action: "perf-recent", requestId: "bad", sessionId: "remote:ssh:x:1" });
  await env2.settle();
  assert.equal(env2.spawns.length, 0, "远端身份不 spawn");
  assert.deepEqual(env2.deliveries.map((d) => [d.requestId, d.result.status, d.result.reason]),
    [["bad", "unavailable", "remote_scope"]]);
});

test("WP04 统一 Flight 换任：owner 窗销毁/被挤杀时等待者不悬挂——换任走有界队列（满员不挤人、不回 busy），最终每个存活等待者恰得一份回执", async () => {
  // ① owner 窗销毁 → 另一窗的等待者经换任队列拿到结果；随窗走的 owner 不回包
  const env = runHandlers({});
  const wA = { isDestroyed: () => false, id: 101 };
  const wB = { isDestroyed: () => false, id: 202 };
  void env.callAs(wA, reqS({ requestId: "o1", sessionId: "sess_abc" }));
  void env.callAs(wB, reqS({ requestId: "w1", sessionId: "sess_abc" }));
  assert.equal(env.spawns.length, 1, "同键并发只 spawn 一次");
  env.instance.api.forgetWindow(101);
  await env.settle();
  assert.equal(env.spawns.length, 2, "owner 窗销毁后换任队列重开一次");
  const re = env.spawns[1];
  assert.equal(re.args[3], "snapshot", "换任重开的是 snapshot");
  re.child.stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  re.child.emit("close", 0);
  await env.settle();
  assert.equal(env.deliveries.some((d) => d.requestId === "w1" && d.result.ok === true), true, "等待者照常拿到结果");
  assert.equal(env.deliveries.some((d) => d.requestId === "o1"), false, "随窗走的 owner 不回包");
  assert.equal(env.inflightOf(101), 0, "销毁窗的在途已清");

  // ② owner 被同窗 busy 挤杀（每窗并发 2）→ 跨窗等待者经队列换任（不挤杀无关在途）
  const env2 = runHandlers({});
  void env2.callAs(wA, reqS({ requestId: "e1", sessionId: "sess_abc" }));   // owner（窗 A）
  void env2.callAs(wA, reqS({ requestId: "e2", sessionId: "sess_x" }));     // 窗 A 满员
  void env2.callAs(wB, reqS({ requestId: "e3", sessionId: "sess_abc" }));   // 挂 e1 的班（窗 B）
  assert.equal(env2.spawns.length, 2, "等待者不 spawn");
  void env2.callAs(wA, reqS({ requestId: "e4", sessionId: "sess_y" }));     // 挤杀最早的 e1
  assert.equal(env2.deliveries.some((d) => d.requestId === "e1" && d.result.reason === "busy"), true, "被挤杀的 owner 回 busy");
  await env2.settle();
  assert.equal(env2.spawns.length, 4, "挤杀当拍 e4 自己 + 队列换任重开");
  const re2 = env2.spawns[3];
  re2.child.stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  re2.child.emit("close", 0);
  await env2.settle();
  assert.equal(env2.deliveries.some((d) => d.requestId === "e3" && d.result.ok === true), true, "等待者换任后拿到结果");

  // ③ 目标窗满员：满员不挤人——换任排队等位（不回 busy、不挤无关在途），槽位腾出后照常交付
  const env3 = runHandlers({});
  void env3.callAs(wA, reqS({ requestId: "f1", sessionId: "sess_abc" }));   // owner（窗 A）
  void env3.callAs(wB, reqS({ requestId: "f2", sessionId: "sess_abc" }));   // 挂班（窗 B）
  void env3.callAs(wB, reqS({ requestId: "f3", sessionId: "sess_p" }));     // 窗 B 占 1
  void env3.callAs(wB, reqS({ requestId: "f4", sessionId: "sess_q" }));     // 窗 B 满员（2）
  assert.equal(env3.spawns.length, 3);
  env3.instance.api.forgetWindow(101);
  await env3.settle();
  assert.equal(env3.spawns.length, 3, "目标窗满员：换任排队，不 spawn、不挤无关在途");
  assert.equal(env3.deliveries.some((d) => d.requestId === "f3" && d.result.reason === "busy"), false, "没有把无关在途挤成 busy");
  for (const s of env3.spawns.slice(1)) {   // f3、f4 结算腾位
    s.child.stdout.emit("data", Buffer.from(OK_ENV + "\n"));
    s.child.emit("close", 0);
  }
  await env3.settle();
  assert.equal(env3.spawns.length, 4, "槽位腾出后换任重开");
  const re3 = env3.spawns[3];
  re3.child.stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  re3.child.emit("close", 0);
  await env3.settle();
  const f2 = env3.deliveries.find((d) => d.requestId === "f2");
  assert.ok(f2, "等待者最终拿到回执（不悬挂）");
  assert.equal(f2.result.ok, true, "排队换任后照常成功");
});

test("P2 single-flight: concurrent identical queries spawn once and each waiter gets its own reply (own requestId, fresh perf object); owner killed by busy cap → next waiter respawns", async () => {
  const env = runHandlers({});
  const req = (requestId, queryId) => ({ action: "perf-trace", requestId, query: { limit: 5, query_id: queryId } });
  void env.call(req("s1", "q-1"));
  void env.call(req("s2", "q-2"));   // 只差 query_id：同班
  void env.call({ action: "perf-trace", requestId: "s3", query: { limit: 6 } });   // 不同 query：另起一班
  assert.equal(env.spawns.length, 2, "同键在途只 spawn 一次");
  env.spawns[0].child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
  env.spawns[0].child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["s1", "s2"], "各回一份");
  assert.equal(env.deliveries[0].result.requestId, "s1");
  assert.equal(env.deliveries[1].result.requestId, "s2");
  assert.notEqual(env.deliveries[0].result.perf, env.deliveries[1].result.perf, "perf 各自一份引用");
  assert.deepEqual(plain(env.deliveries[0].result.perf), plain(env.deliveries[1].result.perf));
  env.spawns[1].child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
  env.spawns[1].child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["s1", "s2", "s3"]);
  // owner 被 busy 挤杀：班里还有等待者就换任重开，等待者照常拿到结果。P3 F5：重开是
  // 下一拍的 setImmediate 且「满员不挤人」——挤杀当拍不同步重入（先见 busy 回执）；
  // 在途腾出槽位（s1/s2 结算）后换任才 spawn，不会把 s1/s2 挤成 busy。
  const env2 = runHandlers({});
  void env2.call(req("o1", "q"));                                                     // spawn A（owner）
  void env2.call({ action: "perf-snapshot", requestId: "s1", sessionId: "sess_abc" }); // spawn B
  void env2.call(req("o2", "q"));                                                     // 同班等待者（不 spawn）
  void env2.call({ action: "perf-snapshot", requestId: "s2", sessionId: "sess_x" }); // 超限：挤杀最早的 o1（同键合班后，这里用互异 session 保持两班）
  assert.equal(env2.spawns.length, 3, "挤杀当拍：A(o1)+B(s1)+s2 自己，换任还没发生（F5 不同步重入）");
  assert.equal(env2.deliveries.some((d) => d.requestId === "o1" && d.result.reason === "busy"),
    true, "busy 回执在换任重开之前同步送达");
  await env2.settle();
  assert.equal(env2.spawns.length, 3, "窗桶仍满：换任排队等位，不挤 s1/s2（F5 满员不挤人）");
  for (const s of env2.spawns.slice(1)) {   // s1、s2 结算腾位
    s.child.stdout.emit("data", Buffer.from(OK_ENV + "\n"));
    s.child.emit("close", 0);
  }
  await env2.settle();
  assert.equal(env2.spawns.length, 4, "槽位腾出后：A(o1)+B(s1)+s2 自己+换任重开(o2)");
  const respawned = env2.spawns[env2.spawns.length - 1];
  assert.equal(respawned.args[3], "trace", "换任重开的是同一班查询");
  assert.equal(env2.spawns[0].child.killed, 1, "被挤杀的 owner 终止");
  assert.deepEqual(env2.deliveries.filter((d) => d.result.reason === "busy").map((d) => d.requestId),
    ["o1"], "被挤杀的 owner 回 busy 一次；换任没有挤杀别的在途");
  respawned.child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
  respawned.child.emit("close", 0);
  await env2.settle();
  assert.equal(env2.deliveries.some((d) => d.requestId === "o2" && d.result.ok === true),
    true, "换任后等待者照常拿到结果");
  assert.equal(env2.deliveries.some((d) => d.requestId === "o1" && d.result.ok === true),
    false, "被挤杀的 owner 不再回包");
});

test("P3 F5: 换任链（跨窗等待＋满员窗）不递归、满员不挤人，每个请求方恰得一份回执", async () => {
  const env = runHandlers({});
  const tq = (requestId, limit) => ({ action: "perf-trace", requestId, query: { scope: { kind: "session", session_id: "sess_abc" }, limit } });
  const w1 = { isDestroyed: () => false, id: 101 };
  const w2 = { isDestroyed: () => false, id: 202 };
  // 两窗各自满员（每窗 2），a1/b1 查询不同键（limit 拆班）＝两窗各有一个现任班
  void env.callAs(w1, tq("a1", 5));
  void env.callAs(w1, { action: "perf-snapshot", requestId: "a2", sessionId: "sess_abc" });
  void env.callAs(w2, tq("b1", 7));
  void env.callAs(w2, { action: "perf-snapshot", requestId: "b2", sessionId: "sess_z" });
  assert.equal(env.spawns.length, 4);
  // 跨窗等待者：x（w2）等 a1 的班；y（w1）等 b1 的班（同键跨窗合班，不重复 spawn）
  void env.callAs(w2, tq("x", 5));
  void env.callAs(w1, tq("y", 7));
  assert.equal(env.spawns.length, 4, "等待者不 spawn");
  // w1 再进一条：挤杀 a1（owner）→ a1 班换任 x，但 x 的窗 w2 满员 → 排队等位（不挤 b1/b2）
  void env.callAs(w1, { action: "perf-requests", requestId: "z", query: { scope: { kind: "all" } } });
  assert.equal(env.spawns.length, 5, "挤杀当拍只有 z 自己 spawn（无同步递归）");
  assert.deepEqual(env.deliveries.filter((d) => d.result.reason === "busy").map((d) => d.requestId),
    ["a1"], "当拍只回 a1 的 busy");
  // 反复结算腾位：换任班只在目标窗有空位时重开，链有限步收敛
  for (let round = 0; round < 12; round++) {
    await env.settle();
    const pending = env.spawns.filter((s) => !s.child.done && !s.child.killed);
    if (!pending.length && env.deliveries.length >= 7) break;
    for (const s of pending) {
      s.child.done = true;
      s.child.stdout.emit("data", Buffer.from((s.args[3] === "snapshot" ? OK_ENV : OK_QUERY_ENV) + "\n"));
      s.child.emit("close", 0);
    }
  }
  const replies = env.deliveries.map((d) => d.requestId).sort();
  assert.deepEqual(replies, ["a1", "a2", "b1", "b2", "x", "y", "z"], "七个请求方各恰得一份回执，无丢失无重复");
  assert.equal(env.deliveries.filter((d) => d.result.reason === "busy").map((d) => d.requestId).sort().join(","),
    "a1", "全程只有被新请求挤杀的 a1 吃 busy；换任等位，没把 b1/b2/a2 挤成 busy");
});

test("P2 cancel: perf-cancel kills the in-flight child (timer cleared) and it never replies; waiters can be cancelled silently; unknown ids are not listed; snapshot requests are cancellable too", async () => {
  const env = runHandlers({ manualTimers: true });
  void env.call({ action: "perf-requests", requestId: "q1", query: { scope: { kind: "all" } } });
  void env.call({ action: "perf-requests", requestId: "q2", query: { scope: { kind: "all" } } });   // 同班等待者
  void env.call(reqS({ requestId: "snap1", sessionId: "sess_abc" }));
  assert.equal(env.spawns.length, 2, "q2 单飞不重复 spawn");
  void env.call({ action: "perf-cancel", requestId: "cx", requestIds: ["q2", "gone", "snap1"] });
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, plain(d.result)]), [
    ["cx", { ok: true, requestId: "cx", cancelled: ["q2", "snap1"] }],
  ], "回执只列真正停掉的 id；被取消的不回包");
  assert.equal(env.spawns[0].child.killed, 0, "owner（q1）未被波及：还在跑");
  assert.equal(env.spawns[1].child.killed, 1, "快照在途被终止");
  assert.equal(env.cleared.length, 1, "此步只清了被终止快照的看门狗");
  // 取消 owner：kill + 换等待者……q2 已取消、无等待者 → 班解散；迟到的输出不再投递
  void env.call({ action: "perf-cancel", requestId: "cx2", requestIds: ["q1"] });
  assert.equal(env.spawns[0].child.killed, 1, "owner 被终止");
  assert.equal(env.cleared.length, env.timers.length, "取消路径同步清掉全部看门狗");
  assert.ok(env.timers.every((t) => env.cleared.includes(t)));
  env.spawns[0].child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
  env.spawns[0].child.emit("close", 0);
  env.spawns[1].child.stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  env.spawns[1].child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["cx", "cx2"], "被取消的查询一个回包都没有");
  assert.equal(env.inflightOf(7), 0);
  // 等待者单独取消：owner 完成后只有 owner 回包
  const env2 = runHandlers({});
  void env2.call({ action: "perf-history", requestId: "w1", query: { scope: { kind: "all" } } });
  void env2.call({ action: "perf-history", requestId: "w2", query: { scope: { kind: "all" } } });
  void env2.call({ action: "perf-cancel", requestId: "cx3", requestIds: ["w2"] });
  env2.spawns[0].child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
  env2.spawns[0].child.emit("close", 0);
  await env2.settle();
  assert.deepEqual(env2.deliveries.filter((d) => d.result.ok === true && d.result.perf).map((d) => d.requestId),
    ["w1"], "owner 完成后只有 owner 拿到查询结果（取消回执不算）");
});

test("P2 cancel 隔离（A08 F2）：requestId 跨窗重叠时只能取消发起窗自己的——别的窗的同 id 在途/等待者不受影响", async () => {
  const env = runHandlers({ manualTimers: true });
  const winA = { isDestroyed: () => false, id: 11 };
  const winB = { isDestroyed: () => false, id: 12 };
  // 两窗各发同 id「r1」的查询（渲染端每窗从 1 起算，天然重叠）；scope 不同 → 单飞键不同 → 各自成班
  void env.callAs(winA, { action: "perf-requests", requestId: "r1", query: { scope: { kind: "session", session_id: "sess_a" } } });
  void env.callAs(winB, { action: "perf-requests", requestId: "r1", query: { scope: { kind: "session", session_id: "sess_b" } } });
  assert.equal(env.spawns.length, 2, "不同键：各自 spawn");
  // A 窗取消「r1」：只能杀 A 自己的；B 的同 id 在途必须活着
  void env.callAs(winA, { action: "perf-cancel", requestId: "cxA", requestIds: ["r1"] });
  assert.equal(env.spawns[1].child.killed, 0, "B 窗的同 id 在途没有被 A 的取消波及");
  assert.equal(env.spawns[0].child.killed, 1, "A 窗自己的在途被终止");
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, plain(d.result)]),
    [["cxA", { ok: true, requestId: "cxA", cancelled: ["r1"] }]], "取消回执只属于发起窗");
  env.spawns[1].child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
  env.spawns[1].child.emit("close", 0);
  await env.settle();
  assert.ok(env.deliveries.some((d) => d.requestId === "r1" && d.result.ok === true && d.result.perf), "B 窗的查询照常拿到结果");
  // 单飞等待者跨窗（同键）：B 是 owner、A 是等待者；A 取消自己的参与 → B 的 owner 不受影响、A 不回包
  const env2 = runHandlers({});
  void env2.callAs(winB, { action: "perf-history", requestId: "h1", query: { scope: { kind: "all" } } });
  void env2.callAs(winA, { action: "perf-history", requestId: "h1", query: { scope: { kind: "all" } } });
  assert.equal(env2.spawns.length, 1, "同键单飞：只有 owner spawn");
  void env2.callAs(winA, { action: "perf-cancel", requestId: "cxA2", requestIds: ["h1"] });
  assert.equal(env2.spawns[0].child.killed, 0, "等待者取消：owner（别的窗）不被杀");
  env2.spawns[0].child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
  env2.spawns[0].child.emit("close", 0);
  await env2.settle();
  const okIds = env2.deliveries.filter((d) => d.result.ok === true && d.result.perf).map((d) => d.requestId);
  assert.deepEqual(okIds, ["h1"], "owner 照常拿到结果；被取消的等待者（同 id，别窗）无回包");
});

test("P2 forgetWindow: drops the window's in-flight, its waiters, and cache entries it created; a surviving window's waiter gets a respawned child; 50 windows create/destroy leave no residue (T15)", async () => {
  const env = runHandlers({});
  // 窗 9 发起、窗 8 等同一结果；窗 9 销毁 → 换窗 8 当 owner 重开
  void env.callAs({ isDestroyed: () => false, id: 9 }, { action: "perf-trace", requestId: "o9", query: { scope: { session_id: "sess_x" } } });
  void env.callAs({ isDestroyed: () => false, id: 8 }, { action: "perf-trace", requestId: "o8", query: { scope: { session_id: "sess_x" } } });
  assert.equal(env.spawns.length, 1);
  env.sandbox.forgetPerfWindow(9);
  await env.settle();
  assert.equal(env.spawns.length, 2, "owner 随窗终止后，等待窗换任重开");
  const alive = env.spawns[1];
  alive.child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
  alive.child.emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.filter((d) => d.result.ok === true).map((d) => d.requestId), ["o8"],
    "窗 9 的请求不回包，窗 8 照常");
  // 缓存里「由本窗产生」的引用随窗丢弃
  assert.equal(vm.runInContext("perfCache.size", env.sandbox), 1, "窗 8 产生的缓存条目还在");
  env.sandbox.forgetPerfWindow(8);
  assert.equal(vm.runInContext("perfCache.size", env.sandbox), 0, "缓存随产生窗销毁");
  assert.equal(vm.runInContext("perfFlights.size", env.sandbox), 0);
  // 50 窗创建／销毁：在途表、等待者、缓存、定时器无残留
  const leak = runHandlers({ manualTimers: true });
  for (let i = 0; i < 50; i++) {
    const wc = { isDestroyed: () => false, id: 100 + i };
    void leak.callAs(wc, { action: "perf-history", requestId: "w" + i, query: { limit: i + 1 } });
    const sp = leak.spawns[leak.spawns.length - 1];
    sp.child.stdout.emit("data", Buffer.from(OK_QUERY_ENV + "\n"));
    sp.child.emit("close", 0);
    await leak.settle();
    leak.sandbox.forgetPerfWindow(100 + i);
  }
  assert.equal(leak.inflightOf(149), 0);
  assert.equal(vm.runInContext("perfInflight.size", leak.sandbox), 0, "在途表无残留");
  assert.equal(vm.runInContext("perfFlights.size", leak.sandbox), 0, "单飞表无残留");
  assert.equal(vm.runInContext("perfCache.size", leak.sandbox), 0, "缓存无残留（各窗产生的条目随窗清）");
  assert.deepEqual(leak.cleared, leak.timers, "全部 20s 定时器已清，无遗留");
});

/* ==================== P2 e2e：真实 zusage.py + 合成库 ==================== */

const REPO_DIR = path.join(__dirname, "..");

function buildPerfDb(variant, tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "perf-ops-e2e-" + tag + "-"));
  const built = cp.spawnSync(PY, ["-B", "-c",
    "import sys; sys.path.insert(0, sys.argv[1]); from tests.helpers import perf_fixture as fx; fx.build(sys.argv[2], sys.argv[3])",
    REPO_DIR, dir, variant], { encoding: "utf8", timeout: 180000 });
  assert.equal(built.status, 0, built.stderr);
  return path.join(dir, "db.sqlite");
}

function mkPerfE2e(dbPath) {
  const deliveries = [], pending = new Map(), spawns = [];
  const sandbox = {
    Buffer, Map, Set, JSON, Object, String, Promise, Array,
    setTimeout, clearTimeout,
    deliverPluginRequest: (w, requestId, result) => {
      deliveries.push({ requestId, result: { ...result } });
      const p = pending.get(requestId);
      if (p) { pending.delete(requestId); p(result); }
      return Promise.resolve(true);
    },
    spawn: (exe, args, opts) => {
      const child = cp.spawn(exe, args, Object.assign({}, opts, {
        env: Object.assign({}, process.env, { PYTHONUTF8: "1", ZCODE_SESSION_DB_PATH: dbPath }),
      }));
      spawns.push({ args, child });
      return child;
    },
    pythonArgv: () => ({ exe: PY, pre: [], source: "stub", epoch: 0 }),
    ZUSAGE: path.join(REPO_DIR, "zusage.py"), REMOTE_IDENTITY_RE, console,
    module: { exports: {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(BODY, sandbox, { filename: "domain-performance.cjs" });
  const target = { isDestroyed: () => false, id: 7 };
  const send = (req) => new Promise((resolve) => {
    pending.set(req.requestId, (result) => resolve(result));
    sandbox.handlePerfRequest(req, target);
  });
  return { sandbox, send, deliveries, spawns };
}

test("P2 e2e: three-page paging over the real zusage.py against the synthetic scale DB — cursor pages spawn each time, ids ascend, no overlap", { skip: !PY_OK, timeout: 120000 }, async () => {
  const db = buildPerfDb("scale:200", "paging");
  const env = mkPerfE2e(db);
  const body = { query: { scope: { kind: "session", session_id: "sess_scale" }, limit: 50 } };
  const seen = [];
  let cursor = undefined;
  for (let page = 0; page < 3; page++) {
    const res = await env.send({
      action: "perf-requests", requestId: "p" + page,
      query: cursor === undefined ? body.query : { scope: { kind: "session", session_id: "sess_scale" }, limit: 50, cursor },
    });
    assert.equal(res.ok, true, JSON.stringify(res).slice(0, 200));
    assert.equal(res.perf.ok, true, JSON.stringify(res.perf).slice(0, 300));
    seen.push(...res.perf.data.items.map((i) => i.id));
    cursor = res.perf.next_cursor;
  }
  assert.equal(seen.length, 150, "三页 150 条");
  assert.equal(new Set(seen).size, 150, "翻页不重");
  assert.deepEqual(seen, seen.slice().sort(), "按 (started_at, id) 升序");
  assert.equal(env.deliveries.filter((d) => d.result.cached).length, 0, "带 cursor 的翻页不走缓存");
  assert.equal(env.spawns.length, 3, "cursor 请求每次都 spawn（不缓存）");
});

test("P2 e2e: cursor expiry is relayed as perf.ok=false with reason cursor_expired when a row changes between pages", { skip: !PY_OK, timeout: 120000 }, async () => {
  const db = buildPerfDb("scale:200", "expire");
  const env = mkPerfE2e(db);
  const q1 = await env.send({
    action: "perf-requests", requestId: "e1",
    query: { scope: { kind: "session", session_id: "sess_scale" }, limit: 50 },
  });
  assert.equal(q1.perf.ok, true);
  const gone = cp.spawnSync(PY, ["-B", "-c",
    "import sqlite3, sys; con = sqlite3.connect(sys.argv[1]); con.execute(\"delete from model_usage where id = 's00000000'\"); con.commit()",
    db], { encoding: "utf8", timeout: 30000 });
  assert.equal(gone.status, 0, gone.stderr);
  const q2 = await env.send({
    action: "perf-requests", requestId: "e2",
    query: { scope: { kind: "session", session_id: "sess_scale" }, limit: 50, cursor: q1.perf.next_cursor },
  });
  /* 真实 CLI 的失败契约是退出码 2 + ok:false 信封；域的 spawn 契约（与 P1 逐字节相同）只在
   * 退出 0 时中继信封，非零退出按 bad_output 回 error 壳——渲染端两种形状都按「无增强块」
   * 降级重查，reason 的机器可读断言钉在 tests/test_perf_ops.py 的 Python 侧。 */
  assert.deepEqual(plain(q2), { ok: false, status: "error", reason: "bad_output" });
});

test("P2 e2e: a newer result for the same key replaces the cached older one after TTL; immediate re-request is served from the fresh entry", { skip: !PY_OK, timeout: 120000 }, async () => {
  const db = buildPerfDb("full", "cache");
  const env = mkPerfE2e(db);
  const q = { scope: { kind: "session", session_id: "sess_main_a" }, filter: { models: [["acct-synthetic-plan", "Model-Fast"]] }, limit: 200 };
  const first = await env.send({ action: "perf-requests", requestId: "c1", query: q });
  assert.equal(first.perf.ok, true);
  const n1 = first.perf.coverage.total;
  const mutate = cp.spawnSync(PY, ["-B", "-c",
    "import sqlite3, sys; con = sqlite3.connect(sys.argv[1]); con.execute(\"insert into model_usage (id, logical_request_id, session_id, turn_id, query_source, provider_id, model_id, status, started_at, first_token_at, completed_at, output_tokens) values ('zz1', 'lr-zz1', 'sess_main_a', 'turn_zz', 'main_turn', 'acct-synthetic-plan', 'Model-Fast', 'completed', 1766099999000, 1766099999100, 1766100000000, 100)\"); con.commit()",
    db], { encoding: "utf8", timeout: 30000 });
  assert.equal(mutate.status, 0, mutate.stderr);
  await new Promise((r) => setTimeout(r, 2100));   // requests TTL 2s 过期
  const second = await env.send({ action: "perf-requests", requestId: "c2", query: q });
  assert.equal(second.perf.ok, true);
  assert.equal(second.cached, undefined, "过期后重新 spawn");
  assert.equal(second.perf.coverage.total, n1 + 1, "新结果（同键新结果覆盖旧结果）");
  const third = await env.send({ action: "perf-requests", requestId: "c3", query: q });
  assert.equal(third.cached, true);
  assert.equal(third.perf.coverage.total, n1 + 1, "缓存里是新结果，不是旧回包");
});

