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
