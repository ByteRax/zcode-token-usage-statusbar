'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { sliceOverlay } = require('./helpers/overlay-extract.cjs');

/* v659 统计卡 Inspector 交互「真机点击死」回归锁（2026-12-07 用户实报，四卡
 * 明细|排行|趋势 tab 与「更多统计」真机点击无响应）：
 * statInspectorActivate 此前动作只在 click 分支执行，而 pointerdown 记槽即返回、
 * 紧随的同位 click 又被「同按钮 <1s」幂等条款当重放吞掉——真实鼠标序列
 * pointerdown→click 永远到不了动作；合成 el.click()（无 pointerdown 前置）反而能通，
 * 历来 CDP 合成验收因此长期测不出。对齐 statDetailActivate/statChartActivate 模板：
 * 动作在 pointerdown 执行；click 只吞「同身份 <1s」重放；槽位比 identity 字符串
 * （视图切换整条重建 tip、按钮节点换新，比节点引用必失配）；键盘/测试合成的
 * __zuSyntheticClick 豁免重放吞噬——手势中断悬挂槽位后键盘首次按压即直达。
 * v711 适配：载体视图名 rank→models（分析区收敛，specs/stat-inspector-3.md §10.5）；
 * 沙箱补 statScopeActivate/statScopeKeydown 桩（范围说明弹层并入同一委托）与
 * statAnaPrevBodyH/statChartAvailable（v709 高度采样与 v711 trend 门控的新依赖）。 */

const SLICE = sliceOverlay(
  '    var lastInspectorId = "", lastInspectorDownAt = 0;',
  '    /* ---------- v202 预估费用（USD 快照原值 × 快照 fx 汇率）----------'
);

let now = 1000;
function mkHarness() {
  const calls = [];
  const ext = {
    hidden: true,
    _a: {},
    setAttribute(k, v) { this._a[k] = String(v); },
    getAttribute(k) { return k in this._a ? this._a[k] : null; },
  };
  const ctx = vm.createContext({
    Date: { now: () => now },
    tip: {
      querySelector(sel) { return sel === '#zu-ins-ext-turn' ? ext : null; },
      querySelectorAll() { return []; },
    },
    main: { querySelectorAll() { return []; } },
    tipFor: null,
    hideTip(...a) { calls.push(['hideTip'].concat(a)); },
    render() { calls.push(['render']); },
    projTipRebuildNow() { calls.push(['projTip']); },
    statAnaPrefSave(kind, patch) { calls.push(['pref', kind, patch && patch.view]); },
    statExtOpen: {},
    /* v711：范围说明弹层并入同一委托，本文件只测分析页签路径，桩放行 */
    statScopeActivate() { return false; },
    statScopeKeydown() { return false; },
    statAnaPrevBodyH: 0,
    statChartAvailable() { return false; },
    state: { data: { session: {}, last_turn: {}, today: {}, context_window: 0 } },
  });
  vm.runInContext(SLICE, ctx);
  return { ctx, calls, ext };
}

function node(attrs, up) {
  return {
    _a: attrs,
    _up: up || {},
    getAttribute(k) { return k in this._a ? this._a[k] : null; },
    hasAttribute(k) { return k in this._a; },
    setAttribute(k, v) { this._a[k] = String(v); },
    closest(sel) {
      if (sel === '[data-zu-ana-view]')   /* v709：main 已移除「更多统计」按钮，委托只认视图切换选择器 */
        return this._a['data-zu-ana-view'] != null ? this : null;
      return this._up[sel] || null;
    },
  };
}

/* 「本轮」卡分析壳里的排行 tab：btn → [data-zu-ana-kind=turn] → .zu-stat-tip--turn */
function rankTabInTurnCard() {   /* v711：载体视图名 rank→models（分析区收敛后旧名不再合法），行为锁不变 */
  const turnTip = node({});
  const ana = node({ 'data-zu-ana-kind': 'turn' }, { '.zu-stat-tip--turn': turnTip });
  return node({ 'data-zu-ana-view': 'models' }, { '[data-zu-ana-kind]': ana });
}
function ev(type, target, extra) {
  return Object.assign({ type, button: 0, target, stopPropagation() {}, preventDefault() {} }, extra);
}
const prefs = (h) => h.calls.filter((c) => c[0] === 'pref');

test('真实鼠标点击（pointerdown→click）切换分析视图恰好一次', () => {
  const h = mkHarness();
  const btn = rankTabInTurnCard();
  assert.equal(h.ctx.statInspectorActivate(ev('pointerdown', btn)), true, 'pointerdown 命中即认领');
  assert.equal(h.ctx.statInspectorActivate(ev('click', btn)), true, 'click 被认领（重放吞噬）');
  assert.deepEqual(prefs(h), [['pref', 'turn', 'models']], '真实点击必须到达动作——v642.4 槽位吞掉真实 click 即本用例红');
  assert.equal(h.calls.filter((c) => c[0] === 'render').length, 1, '整条重渲染恰好一次');
});

/* 「更多统计」开关用例退役（v709 归位适配）：该按钮已随扩展区重构（#758）从 main 移除，
 * 委托的 more 分支不复存在；本文件只覆盖 tab 切换路径。 */

test('合成 el.click()（无 pointerdown 前置）照常直达动作', () => {
  const h = mkHarness();
  assert.equal(h.ctx.statInspectorActivate(ev('click', rankTabInTurnCard())), true);
  assert.deepEqual(prefs(h), [['pref', 'turn', 'models']], 'v642.4 保障的合成点击通道不回退');
});

test('手势中断（pointerdown 后无 click）悬挂槽位不吞键盘激活', () => {
  const h = mkHarness();
  const btn = rankTabInTurnCard();
  h.ctx.statInspectorActivate(ev('pointerdown', btn));
  h.calls.length = 0;
  h.ctx.statInspectorKeydown({ key: 'Enter', target: btn, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(prefs(h), [['pref', 'turn', 'models']], '键盘合成 click（__zuSyntheticClick）豁免重放吞噬');
});

test('同身份 click 超过 1s 窗口不再视为重放，动作照常执行', () => {
  const h = mkHarness();
  const btn = rankTabInTurnCard();
  h.ctx.statInspectorActivate(ev('pointerdown', btn));
  h.calls.length = 0;
  now += 1500;
  h.ctx.statInspectorActivate(ev('click', btn));
  assert.deepEqual(prefs(h), [['pref', 'turn', 'models']], '超窗清槽放行');
});

test('非主键 pointerdown 不执行动作也不占槽', () => {
  const h = mkHarness();
  const btn = rankTabInTurnCard();
  assert.equal(h.ctx.statInspectorActivate(ev('pointerdown', btn, { button: 2 })), true);
  assert.equal(h.calls.length, 0, '右键零动作');
  h.ctx.statInspectorActivate(ev('click', btn));
  assert.equal(prefs(h).length, 1, '右键未占槽，随后的 click 照常执行');
});

test('未命中交互元素的 click 返回 false 且零动作', () => {
  const h = mkHarness();
  assert.equal(h.ctx.statInspectorActivate(ev('click', node({}))), false);
  assert.equal(h.calls.length, 0);
});
