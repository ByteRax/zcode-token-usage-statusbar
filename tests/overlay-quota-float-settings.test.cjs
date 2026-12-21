const assert = require('node:assert/strict');
const test = require('node:test');
const { harness, Element, pinRowOf } = require('./helpers/quota-chip-harness.cjs');

function openQuotaSettings(prefs = {}) {
  const h = harness({ prefs: { 'zusage3.sec': 'quota', ...prefs } });
  h.buildComposer('workspace-main', 'sid_main');
  h.inject();
  h.boot();
  h.tick();
  /* 面板关闭态不在文档：经齿轮公开打开路径拿到面板——真实打开带 .open 且已回填控件，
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
  /* issue 982：固定来源多选列表的勾选 / 取消走 change 委托（原生复选框语义） */
  const pin = (id, checked) => {
    const control = new Element('input');
    control.type = 'checkbox';
    control.classList.add('zu-pin-check');
    control.setAttribute('data-zu-pin-check', id);
    control.checked = checked;
    panel.listeners.get('change')[0]({ target: control });
  };
  const pinList = () => panel.querySelector('.zu-quota-pinned-list');
  const lastProviders = () => h.window.__zusagePluginRequests.filter(request => request.action === 'quota-providers').at(-1);
  return { ...h, state, panel, change, pin, pinList, lastProviders };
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
  assert.equal('quotaFloatSource' in h.state, false, 'the legacy single-source key is no longer runtime state');
  assert.equal(h.state.quotaFloatOffset, null);
  assert.equal(h.panel.querySelector('.zu-quota-float-style').disabled, true);
  /* issue 982：旧单选「浮窗额度来源」下拉退役——来源改由「额度来源」下拉＋固定多选列表管理；
     跟随当前时固定列表整块隐藏 */
  assert.equal(h.state.quotaSourceMode, 'current');
  assert.deepEqual(Array.from(h.state.quotaPinnedSources), []);
  assert.equal(h.panel.querySelector('.zu-quota-pinned-wrap').hidden, true);
  assert.equal(h.panel.querySelector('.zu-quota-remain').disabled, false);

  h.change('zu-quota-display', 'floating');
  h.change('zu-quota-float-style', 'segments');
  assert.equal(h.panel.querySelector('.zu-quota-float-style').disabled, false);
  assert.equal(h.panel.querySelector('.zu-quota-src-mode').value, 'current');
  assert.equal(h.panel.querySelector('.zu-quota-remain').disabled, true);
  assert.equal(h.lsStore.get('zusage3.quotaDisplay'), 'floating');
  assert.equal(h.lsStore.get('zusage3.quotaFloatStyle'), 'segments');
  assert.equal(h.window.__zusagePluginRequests.some(request => request.action === 'quota'), false);

  const reopened = openQuotaSettings({ ...Object.fromEntries(h.lsStore), 'zusage3.quotaFloatOffset': '{"x":-24,"y":18}' });
  assert.equal(reopened.state.quotaDisplay, 'floating');
  assert.equal(reopened.state.quotaFloatStyle, 'segments');
  assert.deepEqual({ ...reopened.state.quotaFloatOffset }, { x: -24, y: 18 });
});

test('pinned source list keeps exact source identity, escapes names, and reports the set', () => {
  const h = openQuotaSettings({ 'zusage3.quotaSourceMode': 'pinned' });
  const list = h.pinList();
  assert.equal(h.panel.querySelector('.zu-quota-pinned-wrap').hidden, false);
  const id = 'minimax:relay<&west';
  const entry = { status: 'ok', label: 'MiniMax <West>', windows: { weekly: { percent: 32 } } };
  h.window.__zusageUpdate(h.payload({ quota: { sources: {
    [id]: entry,
    'minimax:relay-east': { ...entry, label: 'MiniMax East' },
    'unconfigured': { status: 'not_configured' },
  } } }));
  /* 候选＝已发现的可用来源；名称与实例后段走 textContent（节点级写入，不经 HTML 串），未出数据的来源不进候选。
   * Quota Monitor 1.1 R2：行是按稳定 id 登记的真实节点——断言读节点，不读 innerHTML 串。 */
  const rowIds = () => h.pinList().children.map(row => row.getAttribute('data-zu-pin'));
  assert.ok(rowIds().includes(id), 'the exact id is a candidate');
  assert.ok(rowIds().includes('minimax:relay-east'));
  assert.equal(rowIds().includes('unconfigured'), false);
  const west = pinRowOf(list, id);
  assert.equal(west.check.getAttribute('data-zu-pin-check'), id);
  assert.equal(west.name.textContent, 'MiniMax <West>', 'the name is written as text, never as HTML');
  assert.equal(west.inst.textContent, 'relay<&west', 'the instance tail keeps the exact id characters');
  assert.equal(west.check.checked, false);

  h.pin(id, true);
  assert.deepEqual(Array.from(h.state.quotaPinnedSources), [id]);
  assert.equal(h.lsStore.get('zusage3.quotaPinnedSources'), JSON.stringify([id]));
  assert.deepEqual(Array.from(h.lastProviders().fixedSourceIds), [id]);
  assert.equal(h.lastProviders().fixedSourceId, id);
  assert.equal(h.pinList().children[0], west.row, 'the pinned row moves to the front as the same node');

  /* 来源失效：仍在列表里、标「暂不可用」、保持勾选，可取消；绝不回退成别的来源 */
  h.window.__zusageUpdate(h.payload({ quota: { sources: { 'minimax:relay-east': entry } } }));
  assert.equal(pinRowOf(list, id).check, west.check, 'the checkbox node survives the data update');
  assert.equal(west.check.checked, true);
  assert.match(west.state.innerHTML, /暂不可用/);
  assert.deepEqual(Array.from(h.state.quotaPinnedSources), [id]);

  h.pin(id, false);
  assert.deepEqual(Array.from(h.state.quotaPinnedSources), []);
  assert.equal(h.lsStore.get('zusage3.quotaPinnedSources'), '[]');
  assert.deepEqual(Array.from(h.lastProviders().fixedSourceIds), []);
  assert.equal(h.lastProviders().fixedSourceId, '');
});

test('the pinned list can select an independently configured plan before its first result', () => {
  const h = openQuotaSettings({ 'zusage3.quotaSourceMode': 'pinned' });
  h.window.__zusagePluginUpdate({ quotaEnabled: true, quotaSources: [
    { id: 'zcode-start', label: 'Start Plan', enabled: true, status: 'idle' },
    { id: 'kimi', label: 'Kimi', enabled: true, keyConfigured: true, keySource: 'secrets', status: 'idle' },
    { id: 'minimax', label: 'MiniMax', enabled: true, keyConfigured: true, keySource: 'provider_config', status: 'idle' },
  ] });
  const rowIds = h.pinList().children.map(row => row.getAttribute('data-zu-pin'));
  assert.ok(rowIds.includes('zcode-start'), 'a known plan family is selectable before its first result');
  assert.ok(rowIds.includes('kimi'), 'an enabled source with its own key is selectable');
  assert.equal(rowIds.includes('minimax'), false, 'a source whose key comes from provider config is not offered until a result arrives');
  assert.equal(pinRowOf(h.pinList(), 'zcode-start').name.textContent, 'Start Plan');
});
