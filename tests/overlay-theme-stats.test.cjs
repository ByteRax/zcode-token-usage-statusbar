"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const sandbox = vm.createContext({});
for (const name of ["stats", "snow-physics"]) vm.runInContext(fs.readFileSync(path.join(__dirname, `../src/overlay/05-theme-${name}.js`), "utf8"), sandbox);

test("a completed plow flushes immediately even without another landing", () => {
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
  queue.flush(ok => { saved = ok; });
  assert.deepEqual(calls[1].batch, calls[0].batch);
  for (let i = 1; i < calls.length; i++) calls[i].callback({ ok: true });
  assert.deepEqual(calls.slice(2).map(({ batch }) => [batch.day, batch.delta.landedFlakes]),
    [10, 11, 12, 13].map(day => [`2026-12-${day}`, 1]));
  assert.equal(saved, true); assert.equal(queue.unsaved(), false);
});

test("scene batches only production landings and retries the same sequence before reading", () => {
  const calls = [];
  const queue = sandbox.zuThemeStatsQueue({ stats(action, batch, callback) { calls.push({ action, batch, callback }); } }, require("node:crypto").webcrypto);
  for (const preview of [true, false]) {
    const scene = sandbox.zuSnowCreateSimulation({ width: 200, height: 200, maxDepth: 24, preview, onMetric: queue.record,
      surfaces: [{ id: "floor", epoch: 0, x0: 0, x1: 200, baseY: 180, legal: true }] });
    /* 数量阈值 256（R14 双阈值）：64 个落雪不再触发落盘——高密度落雪下子进程频率必须受限。 */
    for (let index = 0; index < 64; index++) {
      scene.spawn({ x: 50, y: 150, vx: 0, vy: 2000, mass: 1, layer: 0, region: 0 }); scene.advance(1 / 60);
    }
    assert.equal(calls.length, 0);
    for (let index = 64; index < 256; index++) {
      scene.spawn({ x: 50, y: 150, vx: 0, vy: 2000, mass: 1, layer: 0, region: 0 }); scene.advance(1 / 60);
    }
    assert.equal(calls.length, preview ? 0 : 1);
  }
  assert.equal(calls[0].batch.delta.landedFlakes, 64 + 192);
  calls[0].callback({ ok: false }); assert.equal(queue.unsaved(), true);
  queue.record("snowmenBuilt"); queue.query(false, () => {});
  assert.deepEqual(calls[1].batch, calls[0].batch); calls[1].callback({ ok: true });
  assert.equal(calls[2].batch.seq, 2); assert.equal(calls[2].batch.delta.snowmenBuilt, 1);
  calls[2].callback({ ok: true }); assert.equal(calls[3].action, "get"); assert.equal(queue.unsaved(), false);
});

test("dual threshold: special events flush immediately and the lazy tick flushes unsaved counts", () => {
  const calls = [];
  let tick = null;
  const timers = {
    setTimeout(fn, ms) { tick = { fn, ms }; return 7; },
    clearTimeout(id) { if (tick && id === 7) tick = null; }
  };
  const queue = sandbox.zuThemeStatsQueue({ stats(action, batch, callback) { calls.push({ batch, callback }); } },
    require("node:crypto").webcrypto, null, timers);
  /* landings below the count threshold arm the 30s tick instead of flushing */
  queue.record("landedFlakes");
  assert.equal(calls.length, 0);
  assert.ok(tick && tick.ms === 30000, "landings arm the lazy 30s tick");
  /* a special event still flushes at once */
  queue.record("snowmenBuilt");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].batch.delta.snowmenBuilt, 1);
  calls[0].callback({ ok: true });
  /* a fully drained queue disarms the tick */
  assert.equal(tick, null, "flushed queue disarms the lazy tick");
  /* a new landing re-arms; firing the tick flushes the unsaved count */
  queue.record("landedFlakes");
  assert.ok(tick && tick.ms === 30000, "landing re-arms the lazy tick");
  const tickFn = tick.fn; tick = null; tickFn();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].batch.delta.landedFlakes, 1);
  calls[1].callback({ ok: true });
  assert.equal(tick, null);
});
