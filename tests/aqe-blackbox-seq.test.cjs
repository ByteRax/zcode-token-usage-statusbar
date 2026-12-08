'use strict';
/* 种子序列 runner 的纯逻辑契约：同 seed 同序列（可复现）、不同 seed 不同序列、计划只含已登记动作。 */
const assert = require('node:assert');
const test = require('node:test');
const seq = require('../scripts/aqe_blackbox_seq.cjs');

const ACTIONS = [{ kind: 'click', selector: '#toggle' }, { kind: 'click', selector: '.setting-row' },
                 { kind: 'resize' }, { kind: 'reload' }, { kind: 'key', key: 'Tab' }];

test('同一 seed 生成同一序列：失败可用 seed+步数精确复现（QA-05）', () => {
  const a = seq.buildPlan(20261208, 40, ACTIONS);
  const b = seq.buildPlan(20261208, 40, ACTIONS);
  assert.deepStrictEqual(a, b);
});

test('不同 seed 产生不同序列；序列长度受 steps 上限约束（有界执行）', () => {
  const a = seq.buildPlan(1, 40, ACTIONS);
  const b = seq.buildPlan(2, 40, ACTIONS);
  assert.notDeepStrictEqual(a, b);
  assert.equal(seq.buildPlan(7, 13, ACTIONS).length, 13);
  for (const act of a.concat(b)) {
    assert.ok(ACTIONS.some((x) => x.kind === act.kind), '计划里的动作必须来自动作池：' + JSON.stringify(act));
    if (act.kind === 'resize') {
      assert.ok(act.w >= 320 && act.w < 580, 'resize 宽度有界（窄屏覆盖 320，不超夹具范围）');
    }
    if (act.kind === 'key') assert.equal(act.key, 'Tab');
  }
});
