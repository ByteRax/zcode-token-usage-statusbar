'use strict';
/* 种子序列 runner 的纯逻辑契约：同 seed 同序列（可复现）、不同 seed 不同序列、计划只含已登记动作、
 * ddmin 最小化有界收敛（QA-05）、生命周期动作与不变量检查（QA-02/QA-03）。全部纯逻辑，不拉 Chrome。 */
const assert = require('node:assert');
const test = require('node:test');
const seq = require('../scripts/aqe_blackbox_seq.cjs');

const ACTIONS = [{ kind: 'click', selector: '#toggle' }, { kind: 'click', selector: '.setting-row' },
                 { kind: 'resize' }, { kind: 'reload' }, { kind: 'key', key: 'Tab' }];

const LIFECYCLE_KINDS = ['dblclick', 'focus_blur', 'narrow_wide'];
const LIFECYCLE_ACTIONS = ACTIONS.concat([
  { kind: 'dblclick', selector: '#toggle' }, { kind: 'focus_blur' }, { kind: 'narrow_wide' }]);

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

test('buildPlan 支持生命周期动作 dblclick/focus_blur/narrow_wide（QA-02/QA-03）', () => {
  const plan = seq.buildPlan(424242, 90, LIFECYCLE_ACTIONS);
  assert.equal(plan.length, 90, '步数受 steps 上限约束');
  for (const act of plan) {
    assert.ok(LIFECYCLE_ACTIONS.some((x) => x.kind === act.kind), '动作必须来自动作池：' + JSON.stringify(act));
    if (act.kind === 'dblclick') assert.equal(act.selector, '#toggle');
    if (act.kind === 'narrow_wide') {
      assert.equal(act.w1, 320, '窄视口 320');
      assert.equal(act.w2, 460, '宽视口 460');
    }
  }
  const kinds = new Set(plan.map((a) => a.kind));
  for (const k of LIFECYCLE_KINDS) assert.ok(kinds.has(k), '90 步里应出现动作 ' + k);
  // 单动作池：同一 seed 两次生成 deep-equal（确定性随新动作保持）
  for (const k of LIFECYCLE_KINDS) {
    const lone = LIFECYCLE_ACTIONS.filter((x) => x.kind === k);
    const p1 = seq.buildPlan(9, 5, lone);
    const p2 = seq.buildPlan(9, 5, lone);
    assert.deepStrictEqual(p1, p2, k + ' 单池同样确定');
    assert.ok(p1.every((a) => a.kind === k));
  }
  // 向后兼容：旧动作池在新代码下的计划与纯旧逻辑一致（同 seed 同前缀形状）
  const old = seq.buildPlan(20261208, 40, ACTIONS);
  assert.equal(old.length, 40);
  assert.ok(old.every((a) => ACTIONS.some((x) => x.kind === a.kind)));
});

test('minimizeSequence：10 步失败序列里藏着 2 步缺陷，ddmin 缩到 ≤2 步且仍复现（QA-05）', async () => {
  const plan = Array.from({ length: 10 }, (_, i) =>
    ({ kind: 'click', selector: i === 3 ? '#a' : i === 7 ? '#b' : '#ok' + i }));
  const bug = (steps) => steps.some((s) => s.selector === '#a') && steps.some((s) => s.selector === '#b');
  const r = await seq.minimizeSequence(plan, bug);
  assert.equal(r.originalLength, 10);
  assert.ok(r.minimizedLength <= 2, '应缩到 ≤2 步，实际 ' + r.minimizedLength + '：' + JSON.stringify(r.steps));
  assert.equal(r.steps.length, r.minimizedLength);
  assert.equal(bug(r.steps), true, '最小化结果必须仍是失败序列');
  assert.equal(r.trials <= 25, true, '默认预算 25 次内收敛');
});

test('minimizeSequence：trials 硬上限不悬挂，截断时返回的仍是失败序列', async () => {
  const plan = Array.from({ length: 12 }, (_, i) => ({ kind: 'click', selector: '#s' + i }));
  const bug = (steps) => steps.length >= 4;   // 去掉到只剩 3 步才不复现
  const r = await seq.minimizeSequence(plan, bug, 10);
  assert.ok(r.trials <= 10, 'trials 不超预算：' + r.trials);
  assert.equal(bug(r.steps), true);
  assert.ok(r.minimizedLength < 12, '有进展：' + r.minimizedLength);
  const r0 = await seq.minimizeSequence(plan, bug, 0);
  assert.deepEqual(r0.steps, plan, '零预算不动原序列');
  assert.equal(r0.trials, 0);
});

test('waitForStable：两帧+DOM 沉淀即返回；页面永不沉淀时也有界返回（不悬挂）', async () => {
  assert.equal(await seq.waitForStable({ evalIn: () => Promise.resolve(1) }, 400), true);
  const t0 = Date.now();
  const ok = await seq.waitForStable({ evalIn: () => new Promise(() => {}) }, 120);
  const dt = Date.now() - t0;
  assert.equal(ok, false, '未沉淀如实报 false');
  assert.ok(dt < 1000, '必须在预算内返回，实际 ' + dt + 'ms');
  // eval 抛错（导航中）同样不悬挂
  const boom = await seq.waitForStable({ evalIn: () => Promise.reject(new Error('nav')) }, 120);
  assert.equal(boom, false);
});

function lifecycleCtx(state) {
  /* 假 CDP 通道：按表达式形态分发。clicks 计数模拟「点击后状态是否复原」——
   * expandedAfterClicks !== expanded 即监听器累积/状态机漂移。 */
  let clicks = 0;
  return {
    clicks: () => clicks,
    async send() { return {}; },
    async evalIn(expr) {
      if (expr.includes('duplicateIds')) {
        return JSON.stringify({
          expanded: clicks === 0 ? state.expanded : state.expandedAfterClicks,
          previewVisible: clicks === 0 ? state.previewVisible : state.previewVisibleAfterClicks,
          duplicateIds: state.duplicateIds, overlayRoots: state.overlayRoots });
      }
      if (expr.includes('inconsistent')) return JSON.stringify({ inconsistent: state.ariaInconsistent || [] });
      if (expr.includes('getBoundingClientRect')) { clicks += 1; return JSON.stringify([5, 5]); }
      return '1';   // waitForStable 的 rAF Promise：立即视为沉淀
    },
    on() {}, close() {},
  };
}

const OK_STATE = { expanded: 'true', previewVisible: true, expandedAfterClicks: 'true',
                   previewVisibleAfterClicks: true, duplicateIds: [], overlayRoots: 1, ariaInconsistent: [] };

test('checkLifecycleInvariants：快速开关两次后 aria-expanded 与 preview 可见性精确复原（无监听器累积）', async () => {
  const ctx = lifecycleCtx({ ...OK_STATE });
  const r = await seq.checkLifecycleInvariants(ctx, {});
  assert.equal(r.toggleParity, true);
  assert.deepEqual(r.toggleBefore, { expanded: 'true', previewVisible: true });
  assert.deepEqual(r.toggleAfter, { expanded: 'true', previewVisible: true });
  assert.equal(r.ok, true);
  assert.equal(ctx.clicks(), 2, '恰好两次真实指针往返');
});

test('checkLifecycleInvariants：监听器累积/重复 ID/孤儿 overlay 泄漏/异常计数/aria 不一致都判失败', async () => {
  const drift = await seq.checkLifecycleInvariants(
    lifecycleCtx({ ...OK_STATE, expandedAfterClicks: 'false', previewVisibleAfterClicks: true }), {});
  assert.equal(drift.toggleParity, false, '双击后状态漂移＝监听器累积');
  assert.equal(drift.ok, false);

  const dup = await seq.checkLifecycleInvariants(
    lifecycleCtx({ ...OK_STATE, duplicateIds: ['#toggle'] }), {});
  assert.deepEqual(dup.duplicateIds, ['#toggle']);
  assert.equal(dup.ok, false, '重复 ID 不放行');

  const leak = await seq.checkLifecycleInvariants(
    lifecycleCtx({ ...OK_STATE, overlayRoots: 2 }), {});
  assert.equal(leak.overlayRoots, 2);
  assert.equal(leak.ok, false, '多次再注入后的孤儿 overlay 根不放行');

  const errs = await seq.checkLifecycleInvariants(lifecycleCtx({ ...OK_STATE }), { errors: 2 });
  assert.equal(errs.ok, false, 'console 错误/未捕获异常不为零不放行');

  const aria = await seq.checkLifecycleInvariants(
    lifecycleCtx({ ...OK_STATE, ariaInconsistent: ['#toggle'] }), {});
  assert.deepEqual(aria.ariaInconsistent, ['#toggle']);
  assert.equal(aria.ok, false, 'aria-expanded 与受控区可见性不一致不放行');
});

test('withTimeout 与 wrapBoundedClient：单次挂起 CDP 调用必按剩余预算硬超时（Q04 M3）', async () => {
  const never = new Promise(() => {});
  await assert.rejects(() => seq.withTimeout(never, 40, 'hang'), /deadline_timeout:hang/);
  const bounded = seq.wrapBoundedClient({
    send: () => new Promise(() => {}),
    evalIn: () => new Promise(() => {}),
    on() {}, close() {},
  }, () => 40);
  await assert.rejects(() => bounded.send('Page.navigate', {}), /deadline_timeout:send:Page\.navigate/);
  await assert.rejects(() => bounded.evalIn('1'), /deadline_timeout:evalIn/);
});
