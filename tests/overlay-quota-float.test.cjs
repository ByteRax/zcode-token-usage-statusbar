const assert = require('node:assert/strict');
const test = require('node:test');
const { harness } = require('./helpers/quota-chip-harness.cjs');

const sourceId = 'custom:other';
const sources = {
  bigmodel: { status: 'ok', label: 'Current subscription', windows: { daily: { percent: 10 } } },
  [sourceId]: { status: 'ok', label: 'Other subscription', windows: {
    daily: { percent: -5 }, fiveHour: { percent: 60.3 }, weekly: { percent: 125 }, monthly: { percent: Infinity },
  } },
};

function setup(prefs = {}, quotaOn = true) {
  const h = harness({ prefs: { 'zusage3.quotaDisplay': 'floating', ...prefs }, quotaOn });
  const ui = h.buildComposer('workspace-main', 'sid_main');
  h.inject();
  h.boot();
  h.tick();
  const update = (next = sources) => h.window.__zusageUpdate(h.payload({ quota: { active: 'bigmodel', sources: next } }));
  update();
  return { h, ui, update, floating: () => h.body.children.find(el => el.classList.contains('zu-quota-float')) };
}

test('floating meters use remaining quota and keep following the current plan, never the retired fixed-source key', () => {
  /* 旧版单选「浮窗额度来源」的值启动时仍迁进供应商列表（留给排序卡「套餐额度」开关用），但浮窗恒为跟随当前：
   * 供应商列表只在显示位置＝状态栏时生效（zuQuotaActiveMode） */
  const { h, ui, update, floating } = setup({ 'zusage3.quotaFloatSource': sourceId });
  assert.deepEqual(Array.from(h.window.quotaTest.state().quotaPinnedSources), [sourceId], 'the legacy key still migrates into the list');
  const el = floating();
  assert.ok(el);
  assert.equal(h.chipOf(ui.wrap), undefined);
  assert.equal(el.getAttribute('data-zusage-qstyle'), 'battery');
  assert.match(el.__zuFloat.title.textContent, /Current subscription/);
  assert.doesNotMatch(el.__zuFloat.contents.innerHTML, /Other subscription/, 'the floating panel does not show the retired fixed source');

  const exotic = { status: 'ok', label: 'Current subscription', windows: {
    daily: { percent: -5 }, fiveHour: { percent: 60.3 }, weekly: { percent: 125 }, monthly: { percent: Infinity },
  } };
  update({ ...sources, bigmodel: exotic });
  assert.deepEqual([...el.__zuFloat.contents.innerHTML.matchAll(/aria-valuenow="([\d.]+)"/g)].map(m => m[1]), ['100', '39.7', '0']);
  assert.match(el.__zuFloat.contents.innerHTML, /zu-qb-exc/);
  el.listeners.get('mouseenter')[0]();
  h.pumpTimers(500);
  assert.match(h.tipEl().innerHTML, /剩余 39.7%/);
  el.__zuFloat.refresh.listeners.get('click')[0]();
  const req = h.window.__zusagePluginRequests.findLast(request => request.action === 'quota-refresh');
  assert.equal(req.sourceId, 'bigmodel');

  /* 当前来源的数据没到：不回退别的来源——旧单选键里的 custom:other 数据还在，也不借 */
  update({ [sourceId]: sources[sourceId] });
  assert.doesNotMatch(el.__zuFloat.contents.innerHTML, /Other subscription/);
  assert.equal(el.__zuFloat.refresh.disabled, true);
});

test('switching modes and disposing a pane remove its floating card', () => {
  const { h, ui, update, floating } = setup();
  assert.match(floating().__zuFloat.contents.innerHTML, /90%/);
  const state = h.window.quotaTest.state();
  state.quotaFloatStyle = 'segments';
  update();
  assert.equal(floating().getAttribute('data-zusage-qstyle'), 'segments');

  state.quotaDisplay = 'inline';
  update();
  assert.equal(floating(), undefined);
  assert.match(h.chipOf(ui.wrap).innerHTML, /10%/);

  state.quotaDisplay = 'floating';
  update();
  assert.ok(floating());
  h.window.quotaTest.instances()[0].dispose();
  assert.equal(floating(), undefined);

  const off = setup({}, false);
  assert.equal(off.floating(), undefined);
});

test('floating current team plan uses its own balance and never falls back to the personal plan', () => {
  const { h, floating } = setup();
  const provider = 'account:bigmodel-team-coding-plan';
  const teamId = 'bigmodel-team';
  const team = { status: 'ok', label: 'Team subscription', windows: { daily: { percent: 37 } } };
  const updateTeam = (sources) => h.window.__zusageUpdate(h.payload({ provider, quota: { sources } }));
  updateTeam({ ...sources });
  const el = floating();
  assert.equal(el.__zuFloat.refresh.disabled, true);
  assert.doesNotMatch(el.__zuFloat.contents.innerHTML, /90%/);

  updateTeam({ ...sources, [teamId]: team });
  assert.equal(el.__zuFloat.title.textContent, team.label);
  assert.match(el.__zuFloat.contents.innerHTML, /63%/);
  el.__zuFloat.refresh.listeners.get('click')[0]();
  const request = h.window.__zusagePluginRequests.findLast(request => request.action === 'quota-refresh');
  assert.equal(request.sourceId, teamId);
  assert.equal(request.exact, true);
});

function drag(head, from, to, spy) {
  const fire = (type, e) => (head.listeners.get(type) || []).forEach(fn => fn({ ...e, type }));
  const base = { pointerId: 1, button: 0, target: head,
    preventDefault() { if (spy) spy.prevented++; }, stopPropagation() { if (spy) spy.stopped++; } };
  fire('pointerdown', { ...base, clientX: from.x, clientY: from.y });
  fire('pointermove', { ...base, clientX: to.x, clientY: to.y });
  fire('pointerup', { ...base, clientX: to.x, clientY: to.y });
}

test('dragging the floating card clamps to the viewport and persists its offset', () => {
  const { h, floating } = setup({ 'zusage3.quotaFloatOffset': JSON.stringify({ x: 20, y: -20 }) });
  const el = floating();
  el.offsetWidth = 204; el.offsetHeight = 120;
  h.frame();   // 重定位应用种子偏移：base(316,472) + (20,-20) = (336,452)
  assert.equal(el.style.top, '452px');   // 种子偏移尚未越界，直接应用

  const head = el.children.find(c => c.classList.contains('zu-qfloat-head'));
  el.getBoundingClientRect = () => ({ left: 300, top: 100, width: 204, height: 120, right: 504, bottom: 220 });
  // 锚点（段落输入卡）矩形 top=600，卡片高 120 → 默认 y=472；拖到 (-1000,-1000) 后钳到 (8,8)
  drag(head, { x: 400, y: 150 }, { x: -1000, y: -1000 });
  assert.equal(el.style.left, '8px');
  assert.equal(el.style.top, '8px');
  const state = h.window.quotaTest.state();
  assert.equal(state.quotaFloatOffset.x, 8 - 316);
  assert.equal(state.quotaFloatOffset.y, 8 - 472);
  assert.equal(h.lsStore.get('zusage3.quotaFloatOffset'), JSON.stringify(state.quotaFloatOffset));

  // 小于 3px 的移动不落盘（阈值防误触）
  const before = JSON.stringify(state.quotaFloatOffset);
  drag(head, { x: 400, y: 150 }, { x: 401, y: 151 });
  assert.equal(JSON.stringify(state.quotaFloatOffset), before);
});

test('UI-03: 周期联动浮层开着时拖拽浮动卡——拖拽照常生效、开始即收浮层、之后无残留延迟关闭', () => {
  const NOW = 1765413130000;
  const { h, floating } = setup();
  const el = floating();
  el.offsetWidth = 204; el.offsetHeight = 120;
  h.frame();
  const period = { id: 'daily', instanceId: 'daily:100-200', kind: 'fixedWindow', quotaWindowKey: 'daily', link: 'confirmed',
    startAtMs: NOW - 2 * 3600e3, endAtMs: NOW + 3 * 3600e3, resetAtMs: NOW + 3 * 3600e3, exactness: 'confirmed', available: true,
    evidence: { method: 'fixture', authority: 'fixture', observedAtMs: NOW } };
  const mu = { v: 1, asOfMs: NOW, generation: 'g1', statsAvailable: true, statsUnavailableReason: null, defaultId: 'daily', periods: [period] };
  h.window.__zusageUpdate(h.payload({ quota: { active: 'bigmodel', byProvider: { 'account:bigmodel-individual-coding-plan': 'bigmodel' },
    sources: { bigmodel: { ...sources.bigmodel, modelUsage: mu } } } }));
  el.listeners.get('mouseenter')[0]();
  h.pumpTimers(500);
  assert.ok(h.tipEl().classList.contains('zu-mu'), '周期联动浮层已打开（可交互保活态）');
  const head = el.children.find(c => c.classList.contains('zu-qfloat-head'));
  el.getBoundingClientRect = () => ({ left: 316, top: 472, width: 204, height: 120, right: 520, bottom: 592 });
  const spy = { prevented: 0, stopped: 0 };
  drag(head, { x: 400, y: 500 }, { x: 500, y: 560 }, spy);
  assert.equal(el.style.left, '416px');
  assert.equal(el.style.top, '532px');
  assert.deepEqual({ ...h.window.quotaTest.state().quotaFloatOffset }, { x: 100, y: 60 }, '拖拽照常生效');
  assert.equal(spy.prevented, 1, '只有拖拽自己的 pointerdown preventDefault（既有行为）；mu 挂钩零新增');
  assert.equal(spy.stopped, 0, '卡片上没有 stopPropagation 拦截');
  assert.equal(h.tipEl().style.display, 'none', '拖拽开始即收浮层（与 legacy 同）');
  assert.equal(h.window.__zusagePluginRequests.filter(r => r.action === 'quota-detail-usage').length, 1, '拖拽不触发额外统计请求');
  // 拖后重开：保活定时器已清，不被上一次的残留延迟关闭
  h.pumpTimers(2000);
  el.listeners.get('mouseenter')[0]();
  h.pumpTimers(500);
  assert.equal(h.tipEl().style.display, 'block', '重开照常');
  h.pumpTimers(2000);
  assert.equal(h.tipEl().style.display, 'block', '无残留延迟关闭');
});

test('QUI-P-04: 浮动卡 mouseleave 清掉悬停门槛定时器——路过不弹（武装后立即离开，定时器到期也不开浮层）', () => {
  const { h, floating } = setup();
  h.window.quotaTest.state().tipHoverMs = 500;   // 生产默认档（夹具缺省 0=即时直通，测不到门槛定时器）
  const el = floating();
  el.listeners.get('mouseenter')[0]();   // 武装悬停门槛
  el.listeners.get('mouseleave')[0]();   // 立即离开＝路过
  h.pumpTimers(2000);
  assert.notEqual(h.tipEl().style.display, 'block', '路过不弹：离开即解除武装，门槛定时器到期也不开浮层');
});

test('floating card stays inside the viewport when the window shrinks', () => {
  const { h, floating } = setup();
  const el = floating();
  el.offsetWidth = 204; el.offsetHeight = 120;
  h.frame();
  assert.equal(el.style.visibility, 'visible');
  // 窗口缩到比卡片还窄：拖动时按实际卡片尺寸钳位到左边距，卡片仍可见
  h.setViewport(100, 100);
  el.getBoundingClientRect = () => ({ left: 300, top: 100, width: 204, height: 120, right: 504, bottom: 220 });
  const head = el.children.find(c => c.classList.contains('zu-qfloat-head'));
  drag(head, { x: 400, y: 150 }, { x: 500, y: 200 });
  assert.equal(el.style.left, '8px');
  assert.equal(el.style.visibility, 'visible');
});
