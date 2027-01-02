#!/usr/bin/env node
"use strict";
/* theme_r2_perf/longrun_matrix.cjs —— 长时稳定性编排数据（04 最后一条；A06 独占，W1 只写工具＋桩自测）。
 *
 * 内容：
 * - 60 分钟三开：每 10 分钟切换——正常输入／最大雪量 18 伙伴／14 场轮播／流式与工具／隐藏恢复／故障恢复；
 *   记录每段前后资源、固定冷却期与保留链。
 * - 50 轮启停；100 次切场；八态 56 条有向切换；六挂载顺序。
 * - 验收语义（编排只生成计划，判读在 W3 执行后）：无输入丢失、重复发送、二次计分、无旧代写入、
 *   无未捕获异常；资源回基线，缓存有上限；内存持续增长必须定位，不能靠强制 GC 抹平。
 *
 * 隐藏期纪律同 run_abcd.cjs：段表中的 hidden 段只做计数快照，禁截图轮询／Runtime.evaluate 轮询／
 * 监视页签／保持前台模拟标志（buildLongrunSchedule 产出的段自带 discipline:'countersOnly'）。
 *
 * 驱动接口与 run_abcd.cjs 一致（launch／applyState／sampleWindow／counters／terminate；W3 接 theme_r2_iso）。
 */

const SEGMENTS_60MIN = [
  { name: 'normal-input', durationMin: 10, desc: '正常输入', actions: ['type-normal', 'send-verbatim-check'] },
  { name: 'max-snow-18', durationMin: 10, desc: '最大雪量 18 伙伴', actions: ['buddies-18', 'snow-max'] },
  { name: 'scene-rotation-14', durationMin: 10, desc: '14 场轮播', actions: ['scene-cycle-14'] },
  { name: 'streaming-tools', durationMin: 10, desc: '流式与工具', actions: ['stream-on', 'tool-expand'] },
  { name: 'hide-restore', durationMin: 10, desc: '隐藏恢复', actions: ['hide', 'counters-only', 'restore'] },
  { name: 'fault-recovery', durationMin: 10, desc: '故障恢复', actions: ['inject-fault', 'recover', 'verify-no-old-gen-write'] },
].map((s) => Object.assign(s, {
  cooldownSec: 30,                  // 固定冷却期
  retentionChain: 'segment-resources', // 保留链标记：每段前后资源快照链
  discipline: 'countersOnly',       // 隐藏恢复段：段内只做计数快照（其余段正常运行）
  resourcesBefore: true,
  resourcesAfter: true,
}));

const START_STOP_ROUNDS = 50;
const SCENE_SWITCHES = 100;
const MOUNT_ORDERS = [
  ['snowtale', 'frostrink', 'obsidian'],
  ['snowtale', 'obsidian', 'frostrink'],
  ['frostrink', 'snowtale', 'obsidian'],
  ['frostrink', 'obsidian', 'snowtale'],
  ['obsidian', 'snowtale', 'frostrink'],
  ['obsidian', 'frostrink', 'snowtale'],
];

/* 八态（与三开组合同型）：8×7=56 条有向切换（禁止自环）。 */
const EIGHT_STATES = ['off', 'S', 'F', 'O', 'SF', 'SO', 'FO', 'SFO'];
function directedTransitions() {
  const out = [];
  for (const from of EIGHT_STATES) for (const to of EIGHT_STATES) if (from !== to) out.push({ from, to });
  return out;
}

/* 100 次切场计划：在场序列上等步长推进（scene 名由驱动落地；本编排只定次数与节奏）。 */
function sceneSwitchPlan(count = SCENE_SWITCHES, { gapSec = 6 } = {}) {
  const out = [];
  for (let i = 0; i < count; i++) out.push({ index: i + 1, gapSec });
  return out;
}

/* 50 轮启停计划：每轮 冷却→挂载（按六顺序轮转）→验证→卸载。 */
function startStopPlan(rounds = START_STOP_ROUNDS) {
  const out = [];
  for (let i = 0; i < rounds; i++) {
    out.push({
      round: i + 1,
      mountOrder: MOUNT_ORDERS[i % MOUNT_ORDERS.length],
      cooldownSec: 20,
      verify: ['ready', 'firstFrame', 'no-uncaught'],
    });
  }
  return out;
}

function buildLongrunSchedule() {
  return {
    totalMin: SEGMENTS_60MIN.reduce((a, s) => a + s.durationMin, 0),
    segments: SEGMENTS_60MIN,
    startStop: startStopPlan(),
    sceneSwitches: sceneSwitchPlan(),
    transitions: directedTransitions(),
    mountOrders: MOUNT_ORDERS,
    acceptance: ['no-input-loss', 'no-duplicate-send', 'no-double-scoring', 'no-old-gen-write', 'no-uncaught',
      'resources-back-to-baseline', 'cache-bounded', 'memory-growth-must-be-root-caused'],
  };
}

module.exports = { SEGMENTS_60MIN, START_STOP_ROUNDS, SCENE_SWITCHES, MOUNT_ORDERS, EIGHT_STATES, directedTransitions, sceneSwitchPlan, startStopPlan, buildLongrunSchedule };
