const assert = require('node:assert/strict');
const test = require('node:test');
const { harness } = require('./helpers/quota-chip-harness.cjs');

function openQuotaSettings(prefs = {}) {
  const h = harness({ prefs: { 'zusage3.sec': 'quota', ...prefs } });
  h.buildComposer('workspace-main', 'sid_main');
  h.inject();
  h.boot();
  h.tick();
  /* 面板关闭态不在文档（specs/settings-center-v2.md §4）：经齿轮公开打开路径拿到面板——真实打开带 .open 且已回填控件，
   * 不再手工给一个关闭态面板加类 */
  const bars = [];
  (function walk(e) { (e.children || []).forEach(c => { if (/zusage-root/.test(c.className || '')) bars.push(c); walk(c); }); })(h.body);
  const gear = bars.length ? bars[0].queries.get('.zu-gear') : null;
  assert.ok(gear && gear.listeners.get('click'), 'settings gear mounted');
  for (const fn of gear.listeners.get('click')) fn({ stopPropagation() {} });
  const panel = h.body.children.find(el => el.classList.contains('zu-settings'));
  assert.ok(panel && panel.classList.contains('open'), 'settings opened via gear');
  const state = h.window.quotaTest.state();
  const change = (selector, value, options) => {
    const control = panel.querySelector(`.${selector}`);
    control.classList.add('zu-quota-select');
    control.classList.add(selector);
    control.value = value;
    if (options) {
      control.options = options;
      control.selectedIndex = options.findIndex(option => option.value === value);
    }
    panel.listeners.get('change')[0]({ target: control });
  };
  return { ...h, state, panel, change };
}

test('quota display defaults remain backward-compatible and floating preferences persist', () => {
  const h = openQuotaSettings({
    'zusage3.quotaDisplay': 'obsolete',
    'zusage3.quotaFloatStyle': 'unknown',
    'zusage3.quotaFloatSource': 'invalid\nsource',
    'zusage3.quotaFloatOffset': '{"x":"4","y":8}',
  });
  assert.equal(h.state.quotaDisplay, 'inline');
  assert.equal(h.state.quotaFloatStyle, 'battery');
  assert.equal(h.state.quotaFloatSource, '');
  assert.equal(h.state.quotaFloatOffset, null);
  assert.equal(h.panel.querySelector('.zu-quota-float-style').disabled, true);
  assert.equal(h.panel.querySelector('.zu-quota-float-source').disabled, true);
  assert.equal(h.panel.querySelector('.zu-quota-remain').disabled, false);

  h.change('zu-quota-display', 'floating');
  h.change('zu-quota-float-style', 'segments');
  assert.equal(h.panel.querySelector('.zu-quota-float-style').disabled, false);
  assert.equal(h.panel.querySelector('.zu-quota-float-source').disabled, false);
  assert.equal(h.panel.querySelector('.zu-quota-remain').disabled, true);
  assert.equal(h.lsStore.get('zusage3.quotaDisplay'), 'floating');
  assert.equal(h.lsStore.get('zusage3.quotaFloatStyle'), 'segments');
  assert.equal(h.window.__zusagePluginRequests.some(request => request.action === 'quota'), false);

  const reopened = openQuotaSettings({ ...Object.fromEntries(h.lsStore), 'zusage3.quotaFloatOffset': '{"x":-24,"y":18}' });
  assert.equal(reopened.state.quotaDisplay, 'floating');
  assert.equal(reopened.state.quotaFloatStyle, 'segments');
  assert.deepEqual({ ...reopened.state.quotaFloatOffset }, { x: -24, y: 18 });
});

test('fixed quota dropdown preserves exact source identity and shows lost access', () => {
  const h = openQuotaSettings({ 'zusage3.quotaDisplay': 'floating' });
  const select = h.panel.querySelector('.zu-quota-float-source');
  const id = 'minimax:relay<&west';
  const entry = { status: 'ok', label: 'MiniMax <West>', windows: { weekly: { percent: 32 } } };
  h.window.__zusageUpdate(h.payload({ quota: { sources: {
    [id]: entry,
    'minimax:relay-east': { ...entry, label: 'MiniMax East' },
    'unconfigured': { status: 'not_configured' },
  } } }));
  assert.match(select.innerHTML, /value="minimax:relay&lt;&amp;west">MiniMax &lt;West&gt; · relay&lt;&amp;west/);
  assert.match(select.innerHTML, /value="minimax:relay-east"/);
  assert.doesNotMatch(select.innerHTML, /value="unconfigured"/);
  assert.equal(select.value, '');

  h.change('zu-quota-float-source', id, [{ value: '' }, { value: id }]);
  assert.equal(h.state.quotaFloatSource, id);
  assert.equal(h.lsStore.get('zusage3.quotaFloatSource'), id);
  assert.equal(h.window.__zusagePluginRequests.filter(request => request.action === 'quota-providers').at(-1).fixedSourceId, id);
  h.window.__zusageUpdate(h.payload({ quota: { sources: { [id]: { status: 'disabled' } } } }));
  assert.match(select.innerHTML, /<option disabled value="minimax:relay&lt;&amp;west">/);
  assert.equal(select.value, id);
  assert.equal(h.state.quotaFloatSource, id);

  h.change('zu-quota-float-source', '', [{ value: '' }, { value: id, disabled: true }]);
  assert.equal(h.state.quotaFloatSource, '');
  assert.equal(h.lsStore.get('zusage3.quotaFloatSource'), '');
  assert.equal(h.window.__zusagePluginRequests.filter(request => request.action === 'quota-providers').at(-1).fixedSourceId, '');
});

test('the dropdown can select an independently configured plan before its first result', () => {
  const h = openQuotaSettings({ 'zusage3.quotaDisplay': 'floating' });
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'zcode-start', label: 'Start Plan', enabled: true, status: 'idle' },
    { id: 'kimi', label: 'Kimi', enabled: true, keyConfigured: true, keySource: 'secrets', status: 'idle' },
    { id: 'minimax', label: 'MiniMax', enabled: true, keyConfigured: true, keySource: 'provider_config', status: 'idle' },
  ] });
  const html = h.panel.querySelector('.zu-quota-float-source').innerHTML;
  assert.match(html, /value="zcode-start">Start Plan/);
  assert.match(html, /value="kimi">Kimi/);
  assert.doesNotMatch(html, /value="minimax"/);
});
