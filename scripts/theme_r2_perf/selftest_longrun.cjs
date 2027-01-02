#!/usr/bin/env node
"use strict";
/* theme_r2_perf/selftest_longrun.cjs —— longrun_matrix.cjs 桩自测（W1；纯数据面，不占设备）。
 * 钉住：60 分钟分段、50 轮启停、100 次切场、八态 56 条有向切换（无自环、有向完整）、六挂载顺序。 */
const assert = require('node:assert/strict');
const m = require('./longrun_matrix.cjs');

const checks = [];
function check(name, fn) { checks.push([name, fn]); }

check('60 分钟三开：6 段×10 分钟，覆盖输入/雪量/轮播/流式/隐藏恢复/故障恢复', () => {
  const s = m.buildLongrunSchedule();
  assert.equal(s.totalMin, 60);
  assert.equal(s.segments.length, 6);
  for (const seg of s.segments) { assert.equal(seg.durationMin, 10); assert.ok(seg.cooldownSec > 0); assert.ok(seg.resourcesBefore && seg.resourcesAfter); }
  const names = s.segments.map((x) => x.name).join(',');
  for (const k of ['normal-input', 'max-snow-18', 'scene-rotation-14', 'streaming-tools', 'hide-restore', 'fault-recovery']) {
    assert.ok(names.includes(k), '缺段 ' + k);
  }
  assert.equal(s.segments.find((x) => x.name === 'max-snow-18').actions.includes('buddies-18'), true, '18 伙伴');
  assert.equal(s.segments.find((x) => x.name === 'hide-restore').discipline, 'countersOnly', '隐藏段只做计数快照');
});

check('50 轮启停：顺序按六挂载轮转，每轮带冷却与验证清单', () => {
  const p = m.startStopPlan();
  assert.equal(p.length, m.START_STOP_ROUNDS);
  assert.equal(p[0].mountOrder.join('>'), 'snowtale>frostrink>obsidian');
  assert.equal(p[5].mountOrder.join('>'), 'obsidian>frostrink>snowtale');
  for (const r of p) assert.ok(r.cooldownSec > 0 && r.verify.includes('no-uncaught'));
});

check('100 次切场：次数与节奏齐备', () => {
  const plan = m.sceneSwitchPlan();
  assert.equal(plan.length, 100);
  assert.equal(plan[99].index, 100);
  for (const s of plan) assert.ok(s.gapSec > 0);
});

check('八态 56 条有向切换：8×7、无自环、每对方向恰一条', () => {
  const t = m.directedTransitions();
  assert.equal(t.length, 56);
  const key = (a, b) => a + '>' + b;
  const seen = new Set(t.map((x) => key(x.from, x.to)));
  assert.equal(seen.size, 56, '无重复');
  for (const x of t) assert.notEqual(x.from, x.to, '禁自环');
  for (const x of t) assert.ok(seen.has(key(x.to, x.from)), '有向成对存在（反向也必须有条目）');
  assert.equal(t.filter((x) => x.from === 'off').length, 7, 'off 出发 7 条');
});

check('六挂载顺序：与夹具 MOUNT_ORDERS 同集且互异', () => {
  assert.equal(m.MOUNT_ORDERS.length, 6);
  assert.equal(new Set(m.MOUNT_ORDERS.map((o) => o.join('>'))).size, 6);
});

(async () => {
  let failed = 0;
  for (const [name, fn] of checks) {
    try { await fn(); console.log('✔ ' + name); }
    catch (e) { failed++; console.error('✖ ' + name + '\n  ' + (e && e.message || e)); }
  }
  console.log(`${checks.length - failed}/${checks.length} passed`);
  process.exit(failed ? 1 : 0);
})();
