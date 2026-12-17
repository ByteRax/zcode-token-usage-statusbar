"use strict";
/* 2.1 A06-01/A06-02 统计楔死回归（渲染端管线层）：
 * 场景 A：seq>1 批首投瞬时失败（io_error）后清空 → expired_source 必须触发队列重置
 *         （sequence 归零重 Pin），批次以新 generation 重新入账（旧实现 firstAttempt 门闩死）。
 * 场景 B：seq=1 批首投失败后清空 → client admission 必须在 expired 时删除重 Pin
 *         （旧实现已钉路径不删除，seq=1 永久楔死）。
 * 全链渲染端真实：zuThemeCreateClient＋zuThemeStatsQueue（vm 沙箱真分片）＋实现 §6.3 stats
 * 语义的桩服务端（generation 随 clear 递增、代际不符回 expired_source、可注入 io_error）。
 * 主进程 CAS 存储（真 python worker）的端到端用例随 theme-store v2 由存储侧测试接管。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const core = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-client.js"), "utf8"), core);
vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay/05-theme-stats.js"), "utf8"), core);

function makeWorld() {
  const server = { generation: 0, totals: {}, wire: [], failNext: false, lastSeq: {} };
  function view() {
    return { ok: true, generation: server.generation, today: { ...server.totals }, total: { ...server.totals } };
  }
  let tickFn = null;
  const client = core.zuThemeCreateClient({
    target: {}, isAvailable: () => true, setTimeout: null, clearTimeout: null,
    request(action, payload, done) {
      setImmediate(() => {
        if (action === "theme-stats-get") { server.wire.push(["get"]); done(view()); }
        else if (action === "theme-stats-add") {
          const batch = payload.batch;
          server.wire.push(["add", batch.seq, batch.generation]);
          if (server.failNext) { server.failNext = false; done({ ok: false, error: "io_error" }); return; }
          if (batch.generation !== server.generation) { done({ ok: false, error: "expired_source" }); return; }
          /* 幂等：同 source 的 seq<=last 是重发 no-op（§6.3 沿用），不重复计数 */
          if ((server.lastSeq[batch.source] || 0) >= batch.seq) { done({ ok: true, changed: false }); return; }
          server.lastSeq[batch.source] = batch.seq;
          for (const [metric, value] of Object.entries(batch.delta)) server.totals[metric] = (server.totals[metric] || 0) + value;
          done({ ok: true });
        }
        else if (action === "theme-stats-clear") { server.generation++; done({ ok: true }); }
        else done({ ok: false, error: "invalid_request" });
      });
      return "req";
    },
  });
  client.start();
  const queue = core.zuThemeStatsQueue(client, require("node:crypto").webcrypto, null, {
    setTimeout(fn) { tickFn = fn; return 1; },
    clearTimeout() { tickFn = null; },
  });
  const tick = async (n = 1) => { for (let i = 0; i < n; i++) { const f = tickFn; tickFn = null; if (f) f(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); } };
  return { server, queue, wire: server.wire, clear: () => new Promise((res) => client.stats("clear", true, res)), tick };
}

/* CV-78：等异步效果用带上限的轮询，不固定 sleep 后直接断言。 */
async function waitFor(fn, ms = 3000) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (fn()) return true;
    if (Date.now() > deadline) return fn();
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function driveTicks(w, ms = 5000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    await w.tick(1);
    if (w.queue.unsaved() === false) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return w.queue.unsaved() === false;
}

test("A06-01 场景 B：seq=1 首投失败＋clear 后重 Pin 恢复入账（旧实现永久楔死）", async () => {
  const w = makeWorld();
  w.server.failNext = true;                 // get 成功钉 gen0，add 注入 io_error
  w.queue.record("figuresBuilt");           // seq=1
  /* 等首次 add 已带钉死的 gen0 发出（保证钉 0 落地）——否则 get 跨越 clear 时会直接 Pin 到
   * 新 generation 一次入账（合法时序，但那样本用例就测不到 expired→重 Pin 路径）。 */
  assert.ok(await waitFor(() => w.wire.some((e) => e[0] === "add" && e[1] === 1 && e[2] === 0)), "首次 add 携带 gen0 已发出");
  assert.equal((await w.clear()).ok, true); // 另一窗口清空 → generation 1
  assert.ok(await driveTicks(w), "管线恢复（旧实现 unsaved 永驻）");
  assert.equal(w.server.totals.figuresBuilt, 1, "批次经重 Pin 以新 generation 入账（不再停 0）");
  const gets = w.wire.filter((entry) => entry[0] === "get").length;
  assert.ok(gets >= 2, `expired 后重新 get 准入（线序实测 ${gets} 次 get）`);
});

test("A06-02 场景 A：seq>1 首投失败＋clear 后队列重置重新准入（旧实现 firstAttempt 门闩死）", async () => {
  const w = makeWorld();
  w.queue.record("figuresBuilt");           // seq=1 正常入账
  assert.ok(await waitFor(() => w.queue.unsaved() === false), "seq=1 正常入账");
  w.server.failNext = true;                 // seq=2 首投 io_error
  w.queue.record("figuresBuilt");
  assert.ok(await waitFor(() => w.queue.unsaved() === true), "首投失败后 unsaved");
  assert.equal((await w.clear()).ok, true);
  assert.ok(await driveTicks(w), "管线恢复");
  /* 总数不重复入账由存储的 per-source seq 幂等负责（§6.3，theme-store v2 侧测试接管）；
   * 本用例断言渲染端管线：队列重置后以新 source＋seq=1＋新 generation 重新准入并恢复 unsaved=false。 */
  assert.equal(w.queue.unsaved(), false, "管线恢复");
  const resets = w.wire.filter((entry) => entry[0] === "add" && entry[1] === 1 && entry[2] === 1).length;
  assert.ok(resets >= 1, `sequence 归零后以 generation 1 重新准入（实测 ${resets} 次）`);
});

test("A06-03：60 秒回执看门狗按 io_error 语义上浮，队列保留重发机会（楔死第三形态）", async () => {
  const requests = [];
  const client = core.zuThemeCreateClient({ target: {}, isAvailable: () => true, setTimeout: null, clearTimeout: null,
    request(action, payload, done) { requests.push({ action, payload, done }); return "r" + requests.length; } });
  client.start();
  const timers = { setTimeout(fn) { const id = { fn }; requests.push({ timer: id }); return id; }, clearTimeout() { } };
  const queue = core.zuThemeStatsQueue(client, require("node:crypto").webcrypto, null, timers);
  queue.record("figuresBuilt");             // seq=1：先 get 准入，add 在途且回执丢失（桩不回执）
  const get = requests.find((t) => t.action === "theme-stats-get");
  assert.ok(get, "get 已发出");
  get.done({ ok: true, generation: 5 });    // admission 钉 gen5
  await new Promise((r) => setImmediate(r));
  const add = requests.filter((t) => t.action === "theme-stats-add").pop();
  assert.ok(add, "add 已发出且无回执");
  const watchdog = requests.find((t) => t.timer);
  assert.ok(watchdog, "看门狗已武装");
  watchdog.timer.fn();                       // 60 秒到期
  assert.equal(queue.unsaved(), true, "看门狗裁决后 unsaved 保持（批次可重发）");
  queue.flush();                             // 重发同一批（seq=1 携带钉住的 gen5）
  const resend = requests.filter((t) => t.action === "theme-stats-add").pop();
  assert.ok(resend && resend !== add, "看门狗裁决后允许重发");
  resend.done({ ok: true });
  assert.equal(queue.unsaved(), false, "重发入账后管线恢复");
  add.done({ ok: true });                    // 迟到真回执被 answered/settled 门短路
  assert.equal(queue.unsaved(), false, "迟到回执不二次进状态机");
});