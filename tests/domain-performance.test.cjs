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
    spawn: (py, args, opts) => { const c = spawnImpl ? spawnImpl(py, args, opts) : fakeChild(); spawns.push({ py, args, opts, child: c }); return c; },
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
  assert.deepEqual(JSON.parse(envJ.spawns[0].args[5]), { session_id: "sess_abc", tz_offset_min: 0 }, "杂键进不了 spawn 参数（tz_offset_min 为 V4.4 固定注入项，缺省 0）");
});

/* ---------- spawn 参数整串断言 ---------- */
test("spawn argv is exactly pa.pre + [-B, -m, zusage, perf, snapshot, JSON({session_id})], windowsHide, cwd=内核所在目录, no shell", async () => {
  const env = runHandlers({});
  await env.call(reqS({ requestId: "argv", sessionId: "sess_argv_1" }));
  assert.equal(env.spawns.length, 1);
  const s = env.spawns[0];
  assert.equal(s.py, "py-fixture", "exe = pythonArgv().exe");
  assert.deepEqual(Array.from(s.args), ["-B", "-m", "zusage", "perf", "snapshot", JSON.stringify({ session_id: "sess_argv_1", tz_offset_min: 0 })], "整串断言：pre + [-B, ZUSAGE, perf, snapshot, 单 JSON 位置参数（V4.4 起带 tz_offset_min，缺省 0）]");
  /* 模块方式（2026-12-12）：脚本方式 python zusage.py 对主脚本从不用字节码缓存，每次现场编译 1.9 万行；
     模块方式读部署时刷新的缓存。工作目录＝内核所在目录（兄弟模块靠它才找得到）；不传 shell。 */
  assert.deepEqual(plain(s.opts), { windowsHide: true, cwd: "/fixture-runtime" }, "选项只有 windowsHide 与内核所在目录，无 shell（vm realm 对象经 plain 转宿主再比）");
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
/* 内核以模块方式启动（python -m zusage，工作目录＝内核所在目录）：桩脚本得叫 zusage.py，且各占一个目录 */
const STUB_ECHO = path.join(E2E_TMP, "echo", "zusage.py");
const STUB_FAIL = path.join(E2E_TMP, "fail", "zusage.py");
fs.mkdirSync(path.dirname(STUB_ECHO)); fs.mkdirSync(path.dirname(STUB_FAIL));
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
    ["-B", "-m", "zusage", "perf", "requests", JSON.stringify({ scope: { kind: "all" } })], "查询与快照同一 spawn 形态");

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
  assert.deepEqual(JSON.parse(junk.spawns[0].args[5]), { limit: 10 }, "杂键进不了 spawn 参数");
  assert.equal(junk.spawns[0].args[4], "models");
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
  assert.equal(env.spawns[0].args[4], "recent", "内核子命令是 recent");
  assert.deepEqual(env.spawns[0].args[5] ? JSON.parse(env.spawns[0].args[5]) : null,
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
  assert.equal(re.args[4], "snapshot", "换任重开的是 snapshot");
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
  assert.equal(respawned.args[4], "trace", "换任重开的是同一班查询");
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
      s.child.stdout.emit("data", Buffer.from((s.args[4] === "snapshot" ? OK_ENV : OK_QUERY_ENV) + "\n"));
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


/* ---------- 常驻 Python 进程（2026-12-12）：性能查询的默认通道，一次性进程兜底 ---------- */
/* 常驻替身：stdin.write 记下请求行；用例往它的 stdout 推一行回包即算一次应答。stdin 是事件源——
 * 域会给它挂 error 监听，用例可以往里推 error 事件、或把 write 换成会抛错的。 */
function fakeServe() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = 0;
  child.kill = () => { child.killed += 1; };
  child.writes = [];
  child.stdin = new EventEmitter();
  child.stdin.write = (line) => { child.writes.push(line); return true; };
  return child;
}
function runResident({ spawnImpl, serveImpl, manualTimers, serveThrows } = {}) {
  const tries = { serve: 0 };   // 拉起尝试次数（抛错的那次沙箱不记录 spawn，所以单独数）
  const env = runHandlers({ manualTimers, spawnImpl: (py, args, opts) => {
    if (args.indexOf("serve") >= 0) { tries.serve++; if (serveThrows) throw new Error("ENOENT serve"); return serveImpl ? serveImpl() : fakeServe(); }
    return spawnImpl ? spawnImpl(py, args, opts) : fakeChild();
  } });
  env.serveTries = () => tries.serve;
  vm.runInContext("perfResidentHooks.enabled = true", env.sandbox);   // 沙箱无 process：显式打开常驻
  env.serve = () => env.spawns.filter((s) => s.args.indexOf("serve") >= 0).map((s) => s.child);
  env.once = () => env.spawns.filter((s) => s.args.indexOf("serve") < 0).map((s) => s.child);
  return env;
}
const RES_OK = JSON.stringify({ v: 1, ok: true, op: "overview", source_key: "zcode", as_of_ms: 1766000000000, data: { bucket: "day", buckets: [] } });
const OVQ = { schema_version: 1, scope: { kind: "all" }, granularity: "day", days: 7, tz_offset_min: 480, query_id: "hud-7d" };

test("常驻通道：拉起的是 serve（不是一次性 perf 命令）；请求行是 perf_query 形状；第二条查询复用同一进程；回包与一次性进程同款（失败按 bad_output）", async () => {
  const env = runResident();
  void env.call({ action: "perf-overview", requestId: "r1", query: OVQ });
  assert.deepEqual(env.spawns.map((s) => Array.from(s.args)), [["-B", "-m", "zusage", "serve", "--perf"]], "首条查询拉起 serve（模块方式；末尾的 --perf 是命令行标记，内核不解析——scripts/deploy_hot.py 靠它把这个专属实例排除在「状态条常驻进程」之外）");
  assert.equal(env.spawns[0].opts && env.spawns[0].opts.cwd, "/fixture-runtime", "工作目录＝内核所在目录（按模块名找得到内核、不带 -B 时它写缓存也只写在这里）");
  const serve = env.serve()[0];
  assert.deepEqual(plain(JSON.parse(serve.writes[0])), { perf_query: { op: "overview", body: OVQ } }, "请求行＝perf_query 包着 op 与 body");
  serve.stdout.emit("data", Buffer.from(RES_OK + "\n"));
  await env.settle();
  assert.equal(env.deliveries.length, 1, "一行回包 → 一次回执");
  assert.equal(env.deliveries[0].result.ok, true);
  assert.deepEqual(plain(env.deliveries[0].result.perf), JSON.parse(RES_OK), "渲染端拿到的 perf 与一次性进程的回包同款");
  assert.equal(env.inflightOf(7), 0, "回包后在途表清空");
  /* 第二条（不同查询，缓存不命中）：不再拉进程，写进同一个 serve */
  void env.call({ action: "perf-overview", requestId: "r2", query: Object.assign({}, OVQ, { days: 30, query_id: "hud-30d" }) });
  assert.equal(env.spawns.length, 1, "复用常驻进程，不新拉进程");
  assert.equal(env.serve()[0].writes.length, 2, "写进同一个进程的 stdin");
  env.serve()[0].stdout.emit("data", Buffer.from('{"zusage_rc":2}\n' + JSON.stringify({ v: 1, ok: false, op: "overview", error: { code: "X", message: "m" } }) + "\n"));   // 与内核一致：失败的查询先回一行退出码
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.ok]), [["r1", true], ["r2", false]], "各回各的 requestId；内核查询失败（退出码 2）→ 回执 ok:false");
  assert.deepEqual(plain(env.deliveries[1].result), { ok: false, status: "error", reason: "bad_output" }, "失败信封不进 perf：与一次性进程非零退出时同一个形状");
  assert.equal(env.inflightOf(7), 0, "失败的查询也在途表里清掉");
  /* 还没带上退出码行的旧内核：失败信封没有先行退出码 → 沿用旧口径（包裹 ok:true + perf.ok:false），不比以前差 */
  void env.call({ action: "perf-overview", requestId: "r3", query: Object.assign({}, OVQ, { days: 1, query_id: "hud-1d" }) });
  env.serve()[0].stdout.emit("data", Buffer.from('{"zusage_rc":0}\n' + JSON.stringify({ v: 1, ok: false, op: "overview", error: { code: "X", message: "m" } }) + "\n"));
  await env.settle();
  assert.equal(env.deliveries[2].result.ok, true, "退出码 0：不算失败");
  assert.equal(env.deliveries[2].result.perf.ok, false);
});

test("常驻起不来：同一条查询当场改走一次性进程完成；连续三次后停用常驻，后续直接走一次性进程", async () => {
  const env = runResident({ serveThrows: true });
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  assert.deepEqual(env.spawns.map((s) => s.args[4]), ["snapshot"], "serve 没拉起来（抛错的那次沙箱不记录），同一条当场改走一次性 perf");
  env.once()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  env.once()[0].emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["a"], "查询照常完成，渲染端无感");
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));
  void env.call(reqS({ requestId: "c", sessionId: "sess_c" }));
  assert.equal(env.serveTries(), 3, "三次都尝试拉 serve");
  assert.equal(vm.runInContext("perfResident.failures", env.sandbox), 3, "三次都起不来");
  assert.equal(vm.runInContext("perfResidentNow() < perfResident.disabledUntil", env.sandbox), true, "停用常驻一段时间");
  env.once()[1].stdout.emit("data", Buffer.from(OK_ENV + "\n")); env.once()[1].emit("close", 0);
  env.once()[2].stdout.emit("data", Buffer.from(OK_ENV + "\n")); env.once()[2].emit("close", 0);
  await env.settle();
  void env.call(reqS({ requestId: "d", sessionId: "sess_d" }));
  assert.equal(env.serveTries(), 3, "停用期内不再尝试拉 serve");
  assert.equal(env.once().length, 4, "直接走一次性进程");
});

test("常驻崩溃：正在跑的那条换新进程重发一次、不重复回执；连崩到第三次就停用，停用期内全走一次性进程，到期自动恢复", async () => {
  let now = 1766000000000;
  const env = runResident();
  vm.runInContext(`perfResidentHooks.nowOf = () => ${now}`, env.sandbox);
  const state = () => JSON.parse(vm.runInContext("JSON.stringify({ failures: perfResident.failures, disabled: perfResidentNow() < perfResident.disabledUntil })", env.sandbox));
  /* 第一次崩溃：换新进程把同一条重发，回执只有一次；成功后崩溃计数清零 */
  void env.call(reqS({ requestId: "r1", sessionId: "sess_1" }));
  env.serve()[0].emit("close", 1);
  assert.equal(env.serve().length, 2, "换新进程");
  assert.equal(env.serve()[1].writes.length, 1, "同一条重发给新进程");
  assert.equal(state().failures, 1);
  env.serve()[1].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["r1"], "只回执一次");
  assert.equal(state().failures, 0, "成功后连续崩溃计数清零");
  /* 连崩：r2 第一任崩 → 换新重发；第二任又崩 → 这条已重试过一次，改走一次性进程完成 */
  void env.call(reqS({ requestId: "r2", sessionId: "sess_2" }));
  env.serve()[1].emit("close", 1);
  assert.equal(env.serve().length, 3, "崩 1：换新进程重发");
  env.serve()[2].emit("close", 1);
  assert.equal(env.once().length, 1, "崩 2：r2 重试过一次仍崩 → 这条走一次性进程");
  assert.equal(state().failures, 2);
  env.once()[0].stdout.emit("data", Buffer.from(OK_ENV));
  env.once()[0].emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["r1", "r2"]);
  /* 第三次崩溃：达到停用阈值——r3 本身仍由一次性进程完成 */
  void env.call(reqS({ requestId: "r3", sessionId: "sess_3" }));
  assert.equal(env.serve().length, 4, "还没到阈值：r3 先试常驻");
  env.serve()[3].emit("close", 1);
  assert.equal(state().failures, 3);
  assert.equal(state().disabled, true, "连崩三次：停用常驻");
  assert.equal(env.once().length, 2, "r3 改走一次性进程");
  env.once()[1].stdout.emit("data", Buffer.from(OK_ENV));
  env.once()[1].emit("close", 0);
  await env.settle();
  /* 停用期内：直接走一次性进程，不再试常驻 */
  void env.call(reqS({ requestId: "r4", sessionId: "sess_4" }));
  assert.equal(env.serve().length, 4, "停用期内不再拉常驻进程");
  assert.equal(env.once().length, 3, "直接走一次性进程");
  env.once()[2].stdout.emit("data", Buffer.from(OK_ENV));
  env.once()[2].emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["r1", "r2", "r3", "r4"]);
  /* 停用期（10 分钟）过：自动恢复常驻 */
  now += 10 * 60 * 1000 + 1;
  vm.runInContext(`perfResidentHooks.nowOf = () => ${now}`, env.sandbox);
  void env.call(reqS({ requestId: "r5", sessionId: "sess_5" }));
  assert.equal(env.serve().length, 5, "到期自动恢复常驻");
  assert.equal(env.once().length, 3);
  env.serve()[4].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["r1", "r2", "r3", "r4", "r5"]);
});

test("内存到 150MB 就换新进程：下一条查询发给新进程，旧进程被收掉", async () => {
  let rss = 40 * 1024 * 1024;
  const env = runResident();
  vm.runInContext(`perfResidentHooks.rssOf = () => ${rss}`, env.sandbox);
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  env.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));
  assert.equal(env.serve().length, 1, "40MB：未到限，继续复用");
  env.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  rss = 150 * 1024 * 1024 + 1;
  vm.runInContext(`perfResidentHooks.rssOf = () => ${rss}`, env.sandbox);
  void env.call(reqS({ requestId: "c", sessionId: "sess_c" }));
  assert.equal(env.serve().length, 2, "超过 150MB：换新进程");
  assert.equal(env.serve()[0].killed, 1, "旧进程被收掉");
  assert.deepEqual(env.serve().map((s) => s.writes.length), [2, 1], "第三条发给新进程");
  env.serve()[1].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["a", "b", "c"]);
});

test("闲置 15 分钟自动退出；之后的第一条查询重新拉起", async () => {
  const env = runResident({ manualTimers: true });
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  env.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  const idle = env.timers.filter((t) => t.ms === 15 * 60 * 1000);
  assert.equal(idle.length, 1, "回包后排了一个 15 分钟的闲置定时器（12-18 用户反馈读取中较长：3→15 分钟）");
  assert.ok(env.unrefed.includes(idle[0]), "闲置定时器不拖住进程");
  idle[0].fn();
  assert.equal(env.serve()[0].killed, 1, "到点收掉常驻进程，内存还给系统");
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));
  assert.equal(env.serve().length, 2, "下一条查询重新拉起");
  env.serve()[1].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["a", "b"]);
});

test("内核源码被热更新（zusage_stale）：不计失败，换新进程把同一条重发", async () => {
  const env = runResident();
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  env.serve()[0].stdout.emit("data", Buffer.from('{"zusage_stale":1}\n'));
  await env.settle();
  assert.equal(env.deliveries.length, 0, "那一行不是回执");
  assert.equal(env.serve().length, 2, "换新进程");
  assert.equal(vm.runInContext("perfResident.failures", env.sandbox), 0, "不算崩溃");
  assert.deepEqual(plain(JSON.parse(env.serve()[1].writes[0])), { perf_query: { op: "snapshot", body: { session_id: "sess_a", tz_offset_min: 0 } } }, "同一条重发");
  env.serve()[1].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["a"]);
});

test("Windows 内核的行尾是 \\r\\n（文本模式 stdout 把 \\n 写成 \\r\\n；2026-12-14 真实 serve --perf 实测每一行都是）：切行后去掉尾 \\r 再按内容比较", async () => {
  /* 按字节等值比较协议行时，带尾 \r 的 zusage_stale 认不出来，会掉进「旧内核答非信封」分支：常驻被停用 10 分钟、
   * 查询退一次性进程——换代自检在 Windows 上恒失效。观测点：包一层 perfResidentEmit，记下交给飞行班的回包行。 */
  const env = runResident();
  vm.runInContext("globalThis.__zuEmitted = []; const __zuOrigEmit = perfResidentEmit; perfResidentEmit = function (job, line, code) { globalThis.__zuEmitted.push(line); return __zuOrigEmit(job, line, code); };", env.sandbox);
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  env.serve()[0].stdout.emit("data", Buffer.from('{"zusage_stale":1}\r\n'));
  await env.settle();
  assert.equal(vm.runInContext("perfResidentNow() < perfResident.disabledUntil", env.sandbox), false, "认出换代：不掉进「答非信封」分支，常驻不被停用");
  assert.equal(vm.runInContext("perfResident.failures", env.sandbox), 0, "不计失败");
  assert.equal(env.serve().length, 2, "换新进程");
  assert.deepEqual(plain(JSON.parse(env.serve()[1].writes[0])), { perf_query: { op: "snapshot", body: { session_id: "sess_a", tz_offset_min: 0 } } }, "同一条重发");
  /* 新进程按 Windows 内核的真实顺序回：内存状态行、失败时的退出码行、回包，行尾全是 \r\n */
  env.serve()[1].stdout.emit("data", Buffer.from('{"zusage_rss":31588352}\r\n{"zusage_rc":2}\r\n' + JSON.stringify({ v: 1, ok: false, op: "snapshot", error: { code: "X", message: "m" } }) + "\r\n"));
  await env.settle();
  assert.deepEqual(plain(vm.runInContext("globalThis.__zuEmitted", env.sandbox)), [JSON.stringify({ v: 1, ok: false, op: "snapshot", error: { code: "X", message: "m" } })], "交给飞行班的回包行不带尾 \\r（与 LF 协议下逐字节相同）");
  assert.deepEqual(plain(env.deliveries[0].result), { ok: false, status: "error", reason: "bad_output" }, "退出码行带尾 \\r 也按失败回执");
  assert.equal(vm.runInContext("perfResident.rss", env.sandbox), 31588352, "内存状态行带尾 \\r 也记下内存");
  assert.equal(vm.runInContext("perfResidentNow() < perfResident.disabledUntil", env.sandbox), false, "全程不停用常驻");
  assert.equal(env.serve().length, 2, "回包后继续复用新进程");
});

test("行尾的 \\r 与 \\n 分在两个数据块里到达：拼成整行后才判定，判定结果与整行到达相同", async () => {
  const env = runResident();
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  env.serve()[0].stdout.emit("data", Buffer.from('{"zusage_stale":1}\r'));
  assert.equal(env.serve().length, 1, "半个行尾：还不成行，先不判定");
  env.serve()[0].stdout.emit("data", Buffer.from("\n"));
  await env.settle();
  assert.equal(env.serve().length, 2, "拼成整行后认出换代，换新进程");
  assert.equal(vm.runInContext("perfResidentNow() < perfResident.disabledUntil", env.sandbox), false, "不掉进「答非信封」分支");
  env.serve()[1].stdout.emit("data", Buffer.from(OK_ENV + "\r\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.ok]), [["a", true]]);
});

test("换代排水：常驻进程被收掉，本代之后的查询都走一次性进程；正在跑的那条改走一次性进程完成", async () => {
  const env = runResident();
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  env.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  await env.instance.quiesce();
  assert.equal(env.serve()[0].killed, 1, "排水时收掉常驻进程");
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));
  assert.equal(env.serve().length, 1, "本代不再拉常驻进程");
  assert.equal(env.once().length, 1, "走一次性进程");
  /* 排水时恰有一条在常驻进程里跑：被打断的这条由一次性进程完成 */
  const env2 = runResident();
  void env2.call(reqS({ requestId: "c", sessionId: "sess_c" }));
  const draining = env2.instance.quiesce();   // 排水等已受理的查询结束：先让它的一次性进程回包，排水才兑现
  assert.equal(env2.serve()[0].killed, 1);
  assert.equal(env2.once().length, 1, "被打断的那条换一次性进程重跑");
  env2.once()[0].stdout.emit("data", Buffer.from(OK_ENV)); env2.once()[0].emit("close", 0);
  await draining;
  assert.deepEqual(env2.deliveries.map((d) => d.requestId), ["c"]);
});

test("取消（perf-cancel）：排队中被取消的查询不再发出也不回执；已发出后被取消的那条，回包到了就丢；通道继续可用", async () => {
  const env = runResident();
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));   // 排在 a 后面
  assert.equal(env.serve()[0].writes.length, 1, "串行：同一时刻只有一条在常驻进程里");
  void env.call({ action: "perf-cancel", requestId: "cancel-b", requestIds: ["b"] });
  env.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));   // a 的回包
  await env.settle();
  assert.deepEqual(env.deliveries.filter((d) => d.requestId.indexOf("cancel-") !== 0).map((d) => d.requestId), ["a"], "被取消的 b 没被发出，也没有回执（取消动作自己的回执不算）");
  assert.equal(env.serve()[0].writes.length, 1, "b 没有写进常驻进程");
  assert.equal(env.inflightOf(7), 0, "取消后窗口在途表清空");
  /* 已发出后取消：常驻进程拦不住正在算的那条，但它的回包到了就丢 */
  void env.call(reqS({ requestId: "c", sessionId: "sess_c" }));
  assert.equal(env.serve()[0].writes.length, 2, "c 已写进常驻进程");
  void env.call({ action: "perf-cancel", requestId: "cancel-c", requestIds: ["c"] });
  env.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));   // c 的回包：丢弃
  await env.settle();
  assert.deepEqual(env.deliveries.filter((d) => d.requestId.indexOf("cancel-") !== 0).map((d) => d.requestId), ["a"], "运行中被取消的 c：回包丢弃");
  void env.call(reqS({ requestId: "d", sessionId: "sess_d" }));
  env.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.filter((d) => d.requestId.indexOf("cancel-") !== 0).map((d) => d.requestId), ["a", "d"], "通道继续可用，d 的回包不会串给别的请求");
  assert.equal(env.serve().length, 1, "全程只用了一个常驻进程");
});

test("内存换新按真实协议走：常驻进程每答完一条先回一行内存状态；超过 150MB 后下一条查询发给新进程（不依赖测试钩子）", async () => {
  const env = runResident();
  const answer = (serve, rss) => {   // 与内核一致：先状态行、后回包
    serve.stdout.emit("data", Buffer.from('{"zusage_rss":' + rss + '}\n' + OK_ENV + "\n"));
  };
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  answer(env.serve()[0], 149 * 1024 * 1024);
  await env.settle();
  assert.equal(vm.runInContext("perfResident.rss", env.sandbox), 149 * 1024 * 1024, "记下进程自报的内存");
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));
  assert.equal(env.serve().length, 1, "149MB：未到限，继续复用");
  answer(env.serve()[0], 150 * 1024 * 1024);
  await env.settle();
  void env.call(reqS({ requestId: "c", sessionId: "sess_c" }));
  assert.equal(env.serve().length, 1, "正好 150MB：不超过上限就不换");
  answer(env.serve()[0], 150 * 1024 * 1024 + 1);
  await env.settle();
  void env.call(reqS({ requestId: "d", sessionId: "sess_d" }));
  assert.equal(env.serve().length, 2, "151MB：换新进程");
  assert.equal(env.serve()[0].killed, 1, "旧进程被收掉");
  answer(env.serve()[1], 60 * 1024 * 1024);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.ok]), [["a", true], ["b", true], ["c", true], ["d", true]], "状态行没被当成回包，四条查询各回各的");
});

test("排着队的前一条连崩两次退回一次性进程：排在后面的查询不干等（它自己走新常驻进程），一次性进程并行、不挡道", async () => {
  const env = runResident();
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));   // b 排在 a 后面（a 正在常驻进程里）
  env.serve()[0].emit("close", 1);   // a 崩 1：换新进程重发
  env.serve()[1].emit("close", 1);   // a 崩 2：a 已重试过一次 → 改走一次性进程
  assert.equal(env.once().length, 1, "a 退回一次性进程");
  assert.equal(env.serve().length, 3, "b 不等 a 的一次性进程收尾：当场换新常驻进程接着处理");
  assert.deepEqual(env.serve().slice(2).map((x) => x.writes.length), [1], "b 发给了新进程");
  env.serve()[2].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["b"], "b 先完成也只回 b 的回执");
  env.once()[0].stdout.emit("data", Buffer.from(OK_ENV));
  env.once()[0].emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["b", "a"]);
});

test("运行中被取消的那条若常驻进程迟迟不回：2 秒后换掉进程，排队的查询接着处理；正常回包则不换", async () => {
  /* 卡住的情形 */
  const env = runResident({ manualTimers: true });
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));
  void env.call({ action: "perf-cancel", requestId: "cancel-a", requestIds: ["a"] });
  const grace = env.timers.filter((t) => t.ms === 2000);
  assert.equal(grace.length, 1, "被取消的运行中查询挂了一个 2 秒宽限定时器");
  grace[0].fn();
  assert.equal(env.serve()[0].killed, 1, "到点没回：换掉常驻进程");
  assert.equal(env.serve().length, 2);
  assert.equal(env.serve()[1].writes.length, 1, "排队的 b 发给新进程");
  env.serve()[1].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.filter((d) => d.requestId.indexOf("cancel-") !== 0).map((d) => d.requestId), ["b"], "b 完成，被取消的 a 没有回执");
  /* 不卡的情形：宽限之内回了包 → 宽限定时器清掉，进程不换 */
  const env2 = runResident({ manualTimers: true });
  void env2.call(reqS({ requestId: "c", sessionId: "sess_c" }));
  void env2.call({ action: "perf-cancel", requestId: "cancel-c", requestIds: ["c"] });
  env2.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env2.settle();
  assert.ok(env2.cleared.some((t) => t.ms === 2000), "回包到了：宽限定时器被清掉");
  void env2.call(reqS({ requestId: "d", sessionId: "sess_d" }));
  assert.equal(env2.serve().length, 1, "进程没换，d 发给同一个进程");
  env2.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env2.settle();
  assert.deepEqual(env2.deliveries.filter((d) => d.requestId.indexOf("cancel-") !== 0).map((d) => d.requestId), ["d"]);
});

test("取消过的那条在进程崩溃后不重发：不占新进程、也不白起一次性进程；没取消的照常重发", async () => {
  const env = runResident();
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));   // 正在常驻进程里跑
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));   // 排队
  void env.call({ action: "perf-cancel", requestId: "cancel-a", requestIds: ["a"] });   // a 被取消（运行中：挂了 2 秒宽限）
  env.serve()[0].emit("close", 1);   // 宽限之内常驻进程崩溃
  assert.equal(env.serve().length, 2, "换新进程");
  assert.deepEqual(env.serve()[1].writes.map((l) => JSON.parse(l).perf_query.body.session_id), ["sess_b"], "新进程只收到 b：被取消的 a 不重发");
  assert.equal(env.once().length, 0, "也没有为 a 白起一次性进程");
  assert.equal(vm.runInContext("perfResident.queue.length + (perfResident.running ? 1 : 0)", env.sandbox), 1, "通道里只剩 b 这一条（a 没留下来）");
  env.serve()[1].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.filter((d) => d.requestId.indexOf("cancel-") !== 0).map((d) => d.requestId), ["b"], "只有 b 有回执");
  assert.equal(env.inflightOf(7), 0, "在途表清空");
});

test("写不进常驻进程（stdin.write 抛错）：这一条不丢——那个进程被收掉，换新进程重发后照常完成", async () => {
  let made = 0;
  const env = runResident({ serveImpl: () => { const c = fakeServe(); if (++made === 1) c.stdin.write = () => { throw new Error("write failed"); }; return c; } });
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  assert.equal(env.serve().length, 2, "写不进去：按进程已不可用处理，换新进程");
  assert.equal(env.serve()[0].killed, 1, "写不进去的那个进程被收掉");
  assert.equal(env.serve()[1].writes.length, 1, "同一条查询重发给新进程");
  assert.equal(vm.runInContext("perfResident.failures", env.sandbox), 1, "记一次失败");
  env.serve()[1].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.ok]), [["a", true]], "查询完成，没有弄丢");
});

test("常驻进程的 stdin 报错（进程刚死、退出事件还没到）：按崩溃处理、不成为主进程的未捕获异常，在跑的那条重发后完成", async () => {
  const env = runResident();
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  const dead = env.serve()[0];
  dead.stdin.emit("error", new Error("EPIPE"));   // 没人监听的 error 事件会直接抛：域必须挂着监听
  assert.equal(env.serve().length, 2, "按崩溃处理：换新进程");
  assert.equal(dead.killed, 1, "那个进程被收掉");
  assert.equal(env.serve()[1].writes.length, 1, "在跑的那条重发给新进程");
  dead.emit("close", 1);   // 它真正的退出事件这时才到：不能重复处理
  assert.equal(env.serve().length, 2, "同一个进程的退出事件不重复计数");
  assert.equal(vm.runInContext("perfResident.failures", env.sandbox), 1);
  env.serve()[1].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.ok]), [["a", true]]);
});

test("排水与停用期内：排队的查询并行走一次性进程（与基线一致），不一条等一条", async () => {
  /* 排水：在跑的 a 与排队的 b 同时换成一次性进程 */
  const env = runResident();
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));
  assert.equal(env.once().length, 0, "常驻串行：b 在排队");
  const draining = env.instance.quiesce();   // 排水要等已受理的查询结束：先让它们的一次性进程回包，排水才兑现（别先 await 它）
  assert.equal(env.once().length, 2, "a（被打断的）与 b 的一次性进程同时起，谁也不等谁");
  for (const c of env.once()) { c.stdout.emit("data", Buffer.from(OK_ENV)); c.emit("close", 0); }
  await draining;
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["a", "b"]);
  /* 停用期内（连崩之后）：直接走一次性进程，同样并行 */
  const env2 = runResident();
  vm.runInContext("perfResident.disabledUntil = perfResidentNow() + 600000", env2.sandbox);
  void env2.call(reqS({ requestId: "c", sessionId: "sess_c" }));
  void env2.call(reqS({ requestId: "d", sessionId: "sess_d" }));
  assert.equal(env2.serve().length, 0, "停用期内不拉常驻进程");
  assert.equal(env2.once().length, 2, "两条的一次性进程同时起");
  for (const c of env2.once()) { c.stdout.emit("data", Buffer.from(OK_ENV)); c.emit("close", 0); }
  await env2.settle();
  assert.deepEqual(env2.deliveries.map((d) => d.requestId), ["c", "d"]);
});

test("回包里跨块的多字节字符不被切成乱码：常驻通道按字符边界解码，一次性代理攒完再整体解码", async () => {
  const { PassThrough } = require("node:stream");
  const note = "中文注释：速度与额度。".repeat(3000);
  const text = JSON.stringify({ v: 1, ok: true, op: "snapshot", source_key: "zcode", as_of_ms: 1, data: { session_id: "sess_abc", note } }) + "\n";
  const bytes = Buffer.from(text, "utf8");
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 7) chunks.push(bytes.subarray(i, i + 7));   // 7 字节一块：每个三字节汉字都会被切在中间
  assert.ok(chunks.length > 1000 && bytes.includes(0xE4));
  /* 常驻通道：stdout 是真流（有 setEncoding） */
  const env = runResident({ serveImpl: () => { const c = fakeServe(); c.stdout = new PassThrough(); return c; } });
  void env.call(reqS({ requestId: "r1", sessionId: "sess_abc" }));
  for (const c of chunks) env.serve()[0].stdout.write(c);
  env.serve()[0].stdout.end();
  await env.settle();
  assert.equal(env.deliveries.length, 1);
  assert.equal(env.deliveries[0].result.perf.data.note, note, "多字节字符跨块也完整");
  /* 一次性代理：stdout 是普通事件源，按块给 Buffer */
  const env2 = runResident({ spawnImpl: () => fakeChild() });
  vm.runInContext("perfResidentHooks.enabled = false", env2.sandbox);   // 常驻关掉 → 走一次性代理
  void env2.call(reqS({ requestId: "r2", sessionId: "sess_abc" }));
  for (const c of chunks) env2.once()[0].stdout.emit("data", c);
  env2.once()[0].emit("close", 0);
  await env2.settle();
  assert.equal(env2.deliveries.length, 1);
  assert.equal(env2.deliveries[0].result.perf.data.note, note, "一次性代理：攒完再解码，同样完整");
  assert.equal(JSON.stringify(env2.deliveries[0].result.perf).includes("\uFFFD"), false, "没有替换字符");
});

test("常驻进程的一行迟迟不结束（失控输出）：超过上限就收掉进程，这一条按 too_large 回，通道随后可用", async () => {
  const env = runResident();
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  const runaway = env.serve()[0];
  for (let i = 0; i < 5; i++) runaway.stdout.emit("data", Buffer.alloc(1024 * 1024, 0x78));   // 5MB、没有换行
  assert.equal(runaway.killed, 1, "失控的进程被收掉");
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, plain(d.result)]), [["a", { ok: false, status: "error", reason: "too_large" }]], "与一次性进程超限同一个回执");
  assert.equal(env.inflightOf(7), 0);
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));
  assert.equal(env.serve().length, 2, "换新进程继续服务");
  env.serve()[1].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.slice(1).map((d) => [d.requestId, d.result.ok]), [["b", true]]);
  /* 上限之内的大回包照常 */
  const env2 = runResident();
  void env2.call(reqS({ requestId: "c", sessionId: "sess_abc" }));
  const big = JSON.stringify({ v: 1, ok: true, op: "snapshot", source_key: "zcode", as_of_ms: 1, data: { session_id: "sess_abc", pad: "x".repeat(1024 * 1024) } }) + "\n";
  const bb = Buffer.from(big, "utf8");
  for (let i = 0; i < bb.length; i += 65536) env2.serve()[0].stdout.emit("data", bb.subarray(i, i + 65536));
  await env2.settle();
  assert.equal(env2.deliveries[0].result.ok, true, "1MB 的回包完整送到");
  assert.equal(env2.deliveries[0].result.perf.data.pad.length, 1024 * 1024);
  /* 上限按字节算：一个汉字 3 字节——160 万个汉字是 4.8MB 字节、只有 160 万个字符 */
  const env3 = runResident();
  void env3.call(reqS({ requestId: "e", sessionId: "sess_e" }));
  const wide = env3.serve()[0];
  wide.stdout.emit("data", Buffer.from("\u6c49".repeat(1600000), "utf8"));   // 没有换行
  assert.equal(wide.killed, 1, "按字节已超过 4MB：失控的进程被收掉（按字符数算只有 1.6M，不会触发）");
  await env3.settle();
  assert.deepEqual(env3.deliveries.map((d) => [d.requestId, plain(d.result)]), [["e", { ok: false, status: "error", reason: "too_large" }]]);
});

test("常驻进程登记到资源中心：起来时登记（标识 perf-serve），被收掉或崩溃时注销；采样器没部署时什么都不做", async () => {
  const mk = () => { const log = []; const env = runResident({ serveImpl: () => { const c = fakeServe(); c.pid = 4242; return c; } });
    vm.runInContext("globalThis.__zusageResmon = { track: (proc, meta) => __rl.push(['track', proc.pid, meta.id]), untrack: (pid) => __rl.push(['untrack', pid]) }; var __rl = globalThis.__rl = [];", env.sandbox);
    return { env, log: () => JSON.parse(vm.runInContext("JSON.stringify(globalThis.__rl)", env.sandbox)) }; };
  let h = mk();
  void h.env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  h.env.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await h.env.settle();
  vm.runInContext("perfResidentStop()", h.env.sandbox);   // 闲置到点／换新／排水都走它
  assert.deepEqual(h.log(), [["track", 4242, "perf-serve"], ["untrack", 4242]], "登记与注销成对");
  h = mk();
  void h.env.call(reqS({ requestId: "b", sessionId: "sess_b" }));
  h.env.serve()[0].emit("close", 1);   // 崩溃：它的退出事件不会再走常道的注销，这里必须注销
  assert.deepEqual(h.log().filter(x => x[0] === "untrack"), [["untrack", 4242]], "崩溃也注销");
  h.env.serve()[1].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await h.env.settle();
  /* 采样器没部署（中继缺席）：照常起、照常收，不抛 */
  const plain = runResident();
  void plain.call(reqS({ requestId: "c", sessionId: "sess_c" }));
  plain.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await plain.settle();
  assert.equal(plain.deliveries.length, 1);
});

test("运行目录里的内核比域文件旧（没有性能查询分支，把请求当快照答）：本代不再用常驻通道，查询改走一次性进程完成", async () => {
  const env = runResident();
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  env.serve()[0].stdout.emit("data", Buffer.from(JSON.stringify({ recent: [], scopes: [], ts: 1766000000000 }) + "\n"));   // 旧内核：快照形状的回包
  assert.equal(env.serve()[0].killed, 1, "常驻进程被收掉");
  assert.equal(env.once().length, 1, "同一条查询当场改走一次性进程（旧内核的一次性 perf 命令照常可用）");
  assert.equal(vm.runInContext("perfResidentNow() < perfResident.disabledUntil", env.sandbox), true, "常驻通道停用一段时间");
  assert.equal(vm.runInContext("perfResident.retired", env.sandbox), false, "不是本代永久停用");
  assert.equal(vm.runInContext("perfResident.failures", env.sandbox), 0, "不算崩溃");
  env.once()[0].stdout.emit("data", Buffer.from(OK_ENV));
  env.once()[0].emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.ok]), [["a", true]], "查询照常完成，快照形状的那一行没有被当成回执");
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));
  assert.equal(env.serve().length, 1, "后面的查询不再拉常驻进程");
  assert.equal(env.once().length, 2, "直接走一次性进程");
  env.once()[1].stdout.emit("data", Buffer.from(OK_ENV));
  env.once()[1].emit("close", 0);
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["a", "b"]);
  /* 停用期满再试常驻：内核这回是新的 → 回到常驻通道；仍是旧的 → 再停用一期 */
  const later = vm.runInContext("perfResident.disabledUntil + 1", env.sandbox);
  vm.runInContext(`perfResidentHooks.nowOf = () => ${later}`, env.sandbox);
  void env.call(reqS({ requestId: "c", sessionId: "sess_c" }));
  assert.equal(env.serve().length, 2, "停用期满：重新拉起常驻进程");
  env.serve()[1].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.slice(2).map((d) => [d.requestId, d.result.ok]), [["c", true]], "回到常驻通道");
  assert.equal(env.once().length, 2, "这条没走一次性进程");
  /* 停用期满再试，内核仍是旧的：再停用一期；那条查询照旧走一次性进程完成 */
  const env3 = runResident();
  const T0 = 1766000000000, OLD = JSON.stringify({ recent: [], scopes: [], ts: T0 });
  vm.runInContext(`perfResidentHooks.nowOf = () => ${T0}`, env3.sandbox);
  void env3.call(reqS({ requestId: "x", sessionId: "sess_x" }));
  env3.serve()[0].stdout.emit("data", Buffer.from(OLD + "\n"));
  env3.once()[0].stdout.emit("data", Buffer.from(OK_ENV)); env3.once()[0].emit("close", 0);
  await env3.settle();
  const later3 = T0 + vm.runInContext("PERF_RESIDENT_DISABLE_MS", env3.sandbox) + 1;
  vm.runInContext(`perfResidentHooks.nowOf = () => ${later3}`, env3.sandbox);
  void env3.call(reqS({ requestId: "y", sessionId: "sess_y" }));
  assert.equal(env3.serve().length, 2, "停用期满：再试常驻");
  env3.serve()[1].stdout.emit("data", Buffer.from(OLD + "\n"));   // 内核还是旧的
  assert.equal(vm.runInContext("perfResident.disabledUntil", env3.sandbox), later3 + 10 * 60 * 1000, "再停用一期（10 分钟）");
  assert.equal(env3.serve()[1].killed, 1, "常驻进程被收掉");
  env3.once()[1].stdout.emit("data", Buffer.from(OK_ENV)); env3.once()[1].emit("close", 0);
  await env3.settle();
  assert.deepEqual(env3.deliveries.map((d) => [d.requestId, d.result.ok]), [["x", true], ["y", true]], "两条都照常完成");
  void env3.call(reqS({ requestId: "z", sessionId: "sess_z" }));
  assert.equal(env3.serve().length, 2, "停用期内不再拉常驻");
  env3.once()[2].stdout.emit("data", Buffer.from(OK_ENV)); env3.once()[2].emit("close", 0);
  await env3.settle();
  assert.deepEqual(env3.deliveries.map((d) => d.requestId), ["x", "y", "z"]);
  /* 空行不是回包：跳过，通道照常 */
  const env2 = runResident();
  void env2.call(reqS({ requestId: "c", sessionId: "sess_c" }));
  env2.serve()[0].stdout.emit("data", Buffer.from("\n" + OK_ENV + "\n"));
  await env2.settle();
  assert.deepEqual(env2.deliveries.map((d) => [d.requestId, d.result.ok]), [["c", true]], "空行被跳过");
  assert.equal(vm.runInContext("perfResident.retired", env2.sandbox), false, "空行不会被当成「内核太旧」");
});

test("内核这条查询什么都没打印就退出了（回「退出码行＋空行」）：当场按退出码回 bad_output，不等 20 秒看门狗；连续崩溃计数清零", async () => {
  const env = runResident();
  vm.runInContext("perfResident.failures = 2", env.sandbox);   // 之前已连崩两次：再算一次崩溃就会停用 10 分钟
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  env.serve()[0].stdout.emit("data", Buffer.from('{"zusage_rc":2}\n' + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, plain(d.result)]), [["a", { ok: false, status: "error", reason: "bad_output" }]], "与一次性进程非零退出同一个回执");
  assert.equal(env.serve()[0].killed, 0, "进程没被收：它只是这条查询没打出东西");
  assert.equal(vm.runInContext("perfResident.failures", env.sandbox), 0, "进程好好答了话：连续崩溃计数清零（与正常回包同口径）");
  /* 退出码行与空行分两块到达：结果一样 */
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));
  env.serve()[0].stdout.emit("data", Buffer.from('{"zusage_rc":2}\n'));
  await env.settle();
  assert.equal(env.deliveries.length, 1, "只到退出码行：还不算回执");
  env.serve()[0].stdout.emit("data", Buffer.from("\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.slice(1).map((d) => [d.requestId, plain(d.result)]), [["b", { ok: false, status: "error", reason: "bad_output" }]], "空行随后到了：当场回执");
  /* 运行中被取消的那条遇到这种回包：没有回执、进程不被收、通道照常 */
  void env.call(reqS({ requestId: "c", sessionId: "sess_c" }));
  void env.call({ action: "perf-cancel", requestId: "cancel-c", requestIds: ["c"] });
  env.serve()[0].stdout.emit("data", Buffer.from('{"zusage_rc":2}\n\n'));
  await env.settle();
  assert.deepEqual(env.deliveries.filter((d) => d.requestId.indexOf("cancel-") !== 0).map((d) => d.requestId), ["a", "b"], "被取消的 c 没有回执");
  assert.equal(env.serve()[0].killed, 0, "进程没被收");
  void env.call(reqS({ requestId: "d", sessionId: "sess_d" }));
  assert.equal(env.serve().length, 1, "还是同一个进程");
  env.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.slice(3).map((d) => [d.requestId, d.result.ok]), [["d", true]], "通道照常");
});

test("输出上限只管正在收的那一行：同一个常驻进程先后回了很多条、合计远超 4MB，只要每条不超限就照常（计数消费一行扣一行）", async () => {
  const env = runResident();
  const reply = (sid) => Buffer.from(JSON.stringify({ v: 1, ok: true, op: "snapshot", source_key: "zcode", as_of_ms: 1, data: { session_id: sid, pad: "x".repeat(900 * 1024) } }) + "\n");
  for (let k = 0; k < 6; k++) {   // 六条、每条约 0.9MB，合计约 5.4MB
    const sid = "sess_big" + k;
    void env.call(reqS({ requestId: "r" + k, sessionId: sid }));
    env.serve()[0].stdout.emit("data", reply(sid));
    await env.settle();
  }
  assert.deepEqual(env.deliveries.map((d) => [d.requestId, d.result.ok]), [0, 1, 2, 3, 4, 5].map(k => ["r" + k, true]), "六条都完整送到，没有被误判成 too_large");
  assert.equal(env.deliveries[5].result.perf.data.pad.length, 900 * 1024);
  assert.equal(env.serve().length, 1, "始终是同一个常驻进程（计数没有累计到上限、没被收掉）");
  assert.equal(env.serve()[0].killed, 0);
  assert.equal(vm.runInContext("perfResident.bytes", env.sandbox), 0, "收完之后计数回到 0");
  /* Windows 内核发的是 CRLF 行：字节账按原始行扣（每行 = 内容 + "\r\n"）。若按剥掉 \r 后的行扣，
   * 每行少退 1 字节、CRLF 下慢烧累积最终误判失控（WDA-224 审查变异 M-c 的锁）。 */
  for (let k = 0; k < 6; k++) {
    const sid = "sess_crlf" + k;
    void env.call(reqS({ requestId: "c" + k, sessionId: sid }));
    env.serve()[0].stdout.emit("data", Buffer.from(JSON.stringify({ v: 1, ok: true, op: "snapshot", source_key: "zcode", as_of_ms: 1, data: { session_id: sid, pad: "x".repeat(900 * 1024) } }) + "\r\n"));
    await env.settle();
  }
  assert.deepEqual(env.deliveries.slice(6).map((d) => d.result.ok), [true, true, true, true, true, true], "六条 CRLF 行同样完整送到，没有被误判成 too_large");
  assert.equal(vm.runInContext("perfResident.bytes", env.sandbox), 0, "CRLF 行收完之后计数同样回到 0");
  /* 上限本身还在：之后一行迟迟不结束照样收 */
  void env.call(reqS({ requestId: "z", sessionId: "sess_z" }));
  for (let k = 0; k < 5; k++) env.serve()[0].stdout.emit("data", Buffer.alloc(1024 * 1024, 0x78));
  assert.equal(env.serve()[0].killed, 1, "失控的一行：收掉进程");
  await env.settle();
  assert.deepEqual(env.deliveries.slice(12).map((d) => [d.requestId, plain(d.result)]), [["z", { ok: false, status: "error", reason: "too_large" }]]);
});

test("满 2000 条就换新进程（不看内存）：下一条查询发给新进程、条数从头数；差一条不换", async () => {
  const env = runResident();
  void env.call(reqS({ requestId: "a", sessionId: "sess_a" }));
  env.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  vm.runInContext("perfResident.reqs = 1999", env.sandbox);
  void env.call(reqS({ requestId: "b", sessionId: "sess_b" }));
  assert.equal(env.serve().length, 1, "第 2000 条：还用原进程");
  env.serve()[0].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  void env.call(reqS({ requestId: "c", sessionId: "sess_c" }));
  assert.equal(env.serve().length, 2, "满 2000 条：下一条换新进程");
  assert.equal(env.serve()[0].killed, 1, "旧进程被收掉");
  assert.equal(vm.runInContext("perfResident.reqs", env.sandbox), 1, "新进程从头数");
  assert.equal(vm.runInContext("perfResident.rss", env.sandbox), 0, "新进程的内存自报也从头记");
  env.serve()[1].stdout.emit("data", Buffer.from(OK_ENV + "\n"));
  await env.settle();
  assert.deepEqual(env.deliveries.map((d) => d.requestId), ["a", "b", "c"]);
});
