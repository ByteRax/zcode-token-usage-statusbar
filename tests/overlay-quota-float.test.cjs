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

test('floating meters use remaining quota and preserve exact fixed-source refresh and detail', () => {
  const { h, ui, update, floating } = setup({ 'zusage3.quotaFloatSource': sourceId });
  const el = floating();
  assert.ok(el);
  assert.equal(h.chipOf(ui.wrap), undefined);
  assert.equal(el.getAttribute('data-zusage-qstyle'), 'battery');
  assert.match(el.__zuFloat.title.textContent, /Other subscription/);
  assert.deepEqual([...el.__zuFloat.contents.innerHTML.matchAll(/aria-valuenow="([\d.]+)"/g)].map(m => m[1]), ['100', '39.7', '0']);
  assert.match(el.__zuFloat.contents.innerHTML, /zu-qb-exc/);
  el.listeners.get('mouseenter')[0]();
  h.pumpTimers(500);
  assert.match(h.tipEl().innerHTML, /剩余 39.7%/);
  el.__zuFloat.refresh.listeners.get('click')[0]();
  const req = h.window.__zusagePluginRequests.findLast(request => request.action === 'quota-refresh');
  assert.equal(req.sourceId, sourceId);

  update({ bigmodel: sources.bigmodel });
  assert.match(el.__zuFloat.contents.innerHTML, /所选额度源暂不可用/);
  assert.doesNotMatch(el.__zuFloat.contents.innerHTML, /90%/);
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

function drag(head, from, to) {
  const fire = (type, e) => (head.listeners.get(type) || []).forEach(fn => fn({ ...e, type }));
  const base = { pointerId: 1, button: 0, target: head, preventDefault() {} };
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
