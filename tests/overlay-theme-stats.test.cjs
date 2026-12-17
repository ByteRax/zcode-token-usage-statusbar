"use strict";
/* 05-theme-stats.js（泛化版）：双阈值、跨日拆批、有界重试与回执看门狗。
 * 指标名不再固定三项：任意 /^[a-z][A-Za-z0-9]{0,31}$/ 皆可，record(metric, value) 支持聚合增量；
 * 高频指标只有 landedFlakes（包逐片报 +1，走惰性 30 秒 tick），其余事件即时落盘（2026-12-17 P5 复审：
 * 包永远只报 +1，「增量 >1 即批量」的自动判定在生产不可达，接通统计管线后会每片雪花拉起一次落盘）。
 * 旧「场景模拟批量落雪」用例随雪物理分片迁入 SnowTale 包（theme-pack 测试接管）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const sandbox = vm.createContext({});
for (const name of ["stats"]) vm.runInContext(fs.readFileSync(path.join(__dirname, `../src/overlay/05-theme-${name}.js`), "utf8"), sandbox);

test("a special event flushes immediately even without another record", () => {
  const calls = [];
  const queue = sandbox.zuThemeStatsQueue({ stats(action, batch, callback) { calls.push({ action, batch, callback }); } }, require("node:crypto").webcrypto);
  queue.record("cleansCompleted");
  assert.equal(calls.length, 1); assert.equal(calls[0].batch.delta.cleansCompleted, 1);
  calls[0].callback({ ok: true }); assert.equal(queue.unsaved(), false);
});

test("midnight splits batches even while the preceding write is outstanding", () => {
  const calls = [];
  let now = new Date(2026, 11, 11, 23, 59);
  const queue = sandbox.zuThemeStatsQueue({ stats(action, batch, callback) { calls.push({ batch, callback }); } }, require("node:crypto").webcrypto, () => now);
  queue.record("snowmenBuilt"); queue.flush(); queue.record("landedFlakes");
  now = new Date(2026, 11, 12, 0, 1); queue.record("cleansCompleted"); queue.flush();
  calls[0].callback({ ok: true });
  assert.equal(calls[1].batch.day, "2026-12-11"); assert.equal(calls[1].batch.delta.landedFlakes, 1);
  calls[1].callback({ ok: true });
  assert.equal(calls[2].batch.day, "2026-12-12"); assert.equal(calls[2].batch.delta.cleansCompleted, 1);
  calls[2].callback({ ok: true }); assert.equal(queue.unsaved(), false);
});

test("a stalled write preserves each local day through multiple midnights and a retry", () => {
  const calls = [];
  let now = new Date(2026, 11, 10);
  const queue = sandbox.zuThemeStatsQueue({ stats(action, batch, callback) { calls.push({ batch, callback }); } }, require("node:crypto").webcrypto, () => now);
  queue.record("snowmenBuilt"); queue.flush();
  for (let day = 10; day <= 13; day++) {
    now = new Date(2026, 11, day); queue.record("landedFlakes");
  }
  calls[0].callback({ ok: false });
  let saved;
  queue.flush((ok) => { saved = ok; });
  assert.deepEqual(calls[1].batch, calls[0].batch);
  for (let i = 1; i < calls.length; i++) calls[i].callback({ ok: true });
  assert.deepEqual(calls.slice(2).map(({ batch }) => [batch.day, batch.delta.landedFlakes]),
    [10, 11, 12, 13].map((day) => [`2026-12-${day}`, 1]));
  assert.equal(saved, true); assert.equal(queue.unsaved(), false);
});

test("generic metric names and aggregated deltas pass admission; junk is rejected", () => {
  const calls = [];
  const queue = sandbox.zuThemeStatsQueue({ stats(action, batch, callback) { calls.push({ action, batch, callback }); } }, require("node:crypto").webcrypto);
  queue.record("9bad", 3);
  queue.record("OK", 3);
  queue.record("petalsLanded", -1);
  assert.equal(calls.length, 0, "指标名与增量值不过准入时零出站");
  queue.record("petalsLanded", 192);
  assert.equal(calls.length, 1, "非高频指标即使增量很大也即时落盘");
  calls[0].callback({ ok: true });
  calls.length = 0;
  queue.record("landedFlakes", 192);
  assert.equal(calls.length, 0, "高频指标 landedFlakes 走惰性 tick 不即时落盘");
  queue.record("wreathsHung");
  assert.equal(calls.length, 1, "特殊事件即时落盘（连同此前聚合的批量增量一并成批）");
  assert.equal(calls[0].batch.delta.landedFlakes, 192);
  assert.equal(calls[0].batch.delta.wreathsHung, 1);
  calls[0].callback({ ok: true });
  assert.equal(queue.unsaved(), false, "整批落盘后队列清空");
});

test("dual threshold: aggregated landings arm the lazy tick and a drained queue disarms it", () => {
  const calls = [];
  let tick = null;
  const timers = {
    setTimeout(fn, ms) { tick = { fn, ms }; return 7; },
    clearTimeout(id) { if (tick && id === 7) tick = null; }
  };
  const queue = sandbox.zuThemeStatsQueue({ stats(action, batch, callback) { calls.push({ batch, callback }); } },
    require("node:crypto").webcrypto, null, timers);
  /* the package reports +1 per landed flake: below the count threshold they arm the 30s tick instead of flushing */
  queue.record("landedFlakes", 64);
  assert.equal(calls.length, 0);
  assert.ok(tick && tick.ms === 30000, "高频指标 arm 惰性 30 秒 tick");
  /* a special event still flushes at once */
  queue.record("figuresBuilt");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].batch.delta.figuresBuilt, 1);
  calls[0].callback({ ok: true });
  /* a fully drained queue disarms the tick */
  assert.equal(tick, null, "flushed queue disarms the lazy tick");
  /* a new aggregated landing re-arms; firing the tick flushes the unsaved count */
  queue.record("landedFlakes", 64);
  assert.ok(tick && tick.ms === 30000, "landing re-arms the lazy tick");
  const tickFn = tick.fn; tick = null; tickFn();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].batch.delta.landedFlakes, 64);
  calls[1].callback({ ok: true });
  assert.equal(tick, null);
});

test("package traffic (+1 per landed flake) never spawns a store transaction per flake; the count threshold still flushes", () => {
  /* 生产流量复刻：密度 340 时约十几片/秒。旧实现按「增量 >1」判定批量，包只报 +1 → 每片一次 theme-stats-add（每次拉起 Python worker）。 */
  const calls = [];
  let ticks = 0;
  const timers = { setTimeout(fn, ms) { if (ms === 30000) ticks++; return 7; }, clearTimeout() {} };
  const queue = sandbox.zuThemeStatsQueue({ stats(action, batch, callback) { calls.push({ action, batch, callback }); } },
    require("node:crypto").webcrypto, null, timers);
  for (let i = 0; i < 200; i++) queue.record("landedFlakes", 1);
  assert.equal(calls.length, 0, "200 片落地零落盘请求");
  assert.ok(ticks >= 1 && ticks <= 2, "至多一个在途 tick");
  for (let i = 0; i < 56; i++) queue.record("landedFlakes", 1);
  assert.equal(calls.length, 1, "达到计数阈值 256 才落盘，且合成一批");
  assert.equal(calls[0].batch.delta.landedFlakes, 256);
  calls[0].callback({ ok: true });
  assert.equal(queue.unsaved(), false);
});
